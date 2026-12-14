// Netlify runs this automatically after every verified (non-spam) Netlify Forms submission.
// It copies the enquiry into the Zest Mailchimp audience as a CRM record.
//
// Consent rules (UK GDPR / PECR):
//  - Only people who tick the newsletter box are subscribed to marketing.
//  - Everyone else is stored as a non-subscribed ("transactional") contact: on record, never mailed campaigns.
//  - An existing subscriber is never downgraded; an existing unsubscriber is never re-subscribed unless they tick the box.
//  - A note on the contact records the form, time and exact consent wording.
//
// Environment variables (Netlify → Project configuration → Environment variables):
//  MAILCHIMP_API_KEY       secret, required
//  MAILCHIMP_AUDIENCE_ID   optional, defaults to the Zest audience
//  MAILCHIMP_DOUBLE_OPTIN  optional, "true" sends a confirm-your-subscription email before subscribing

import { createHash } from 'node:crypto';

const AUDIENCE_ID = process.env.MAILCHIMP_AUDIENCE_ID || 'ffec29a37c';
const DOUBLE_OPTIN = process.env.MAILCHIMP_DOUBLE_OPTIN === 'true';

// Must match src/components/NewsletterOptIn.astro
const CONSENT_WORDING = 'Send me occasional news and offers from the Zest showroom. I can unsubscribe at any time.';

const FORMS = {
  'design-appointment': { tag: 'design-appointment', interest: null },
  'general-enquiry': { tag: 'general-enquiry', interest: null },
  'trade-enquiry': { tag: 'trade-enquiry', interest: 'trade' },
  'project-enquiry': { tag: 'project-enquiry', interest: 'trade' },
  'tile-samples': { tag: 'tile-samples', interest: 'bathrooms' },
  'kitchen-brochures': { tag: 'kitchen-brochure', interest: 'kitchens' },
  'bathroom-brochures': { tag: 'bathroom-brochure', interest: 'bathrooms' },
  'kitchen-plans': { tag: 'kitchen-plans', interest: 'kitchens' },
  'kitchen-callback': { tag: 'kitchen-callback', interest: 'kitchens' },
};

// Field labels for the enquiry note, in display order. Anything not listed is ignored.
const NOTE_FIELDS = [
  ['enquiry_type', 'About'], ['heard', 'Heard about us'], ['page', 'Sent from'],
  ['phone', 'Phone'], ['postcode', 'Postcode'], ['location', 'Location'], ['company', 'Company'], ['role', 'Role'],
  ['room', 'Room'], ['interest', 'Interested in'], ['project_type', 'Project type'], ['project', 'Project'],
  ['scope', 'Scope'], ['units', 'Units'], ['stage', 'Stage'], ['timescale', 'Timescale'], ['preferred', 'Preferred time'],
  ['brochures', 'Brochures'], ['houses', 'Tile houses'], ['delivery', 'Delivery'], ['looking', 'Looking for'],
  ['message', 'Message'], ['notes', 'Notes'],
];

const text = (v) => (Array.isArray(v) ? v.filter(Boolean).join(', ') : v == null ? '' : String(v)).trim();

function api(key) {
  const dc = key.split('-').pop();
  const base = `https://${dc}.api.mailchimp.com/3.0`;
  const auth = 'Basic ' + Buffer.from(`zest:${key}`).toString('base64');
  return async (method, path, body) => {
    const res = await fetch(base + path, {
      method,
      headers: { Authorization: auth, 'Content-Type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
    });
    const data = res.status === 204 ? {} : await res.json().catch(() => ({}));
    return { ok: res.ok, status: res.status, data };
  };
}

// Create the POSTCODE field once per cold start if the audience doesn't have it yet.
let fieldsReady = null;
async function ensureFields(mc) {
  const r = await mc('GET', `/lists/${AUDIENCE_ID}/merge-fields?count=100&fields=merge_fields.tag`);
  const tags = new Set((r.data.merge_fields || []).map((f) => f.tag));
  if (!tags.has('POSTCODE')) {
    await mc('POST', `/lists/${AUDIENCE_ID}/merge-fields`, { tag: 'POSTCODE', name: 'Postcode', type: 'text', public: false });
  }
}

export const handler = async (event) => {
  const key = process.env.MAILCHIMP_API_KEY;
  if (!key) return { statusCode: 200, body: 'Mailchimp not configured' };

  // Only the live site feeds the CRM; deploy previews and branch deploys don't.
  if (process.env.CONTEXT && process.env.CONTEXT !== 'production') return { statusCode: 200, body: 'Skipped: not production' };

  const { payload } = JSON.parse(event.body || '{}');
  const form = FORMS[payload?.form_name];
  const d = payload?.data || {};
  const email = text(d.email).toLowerCase();

  if (!form || !email) return { statusCode: 200, body: 'Skipped: unknown form or no email' };
  if (text(d.subject).startsWith('[Check:')) return { statusCode: 200, body: 'Skipped: flagged as possible sales pitch' };

  const mc = api(key);
  fieldsReady ??= ensureFields(mc).catch((e) => { fieldsReady = null; console.error('merge fields', e); });
  await fieldsReady;

  const hash = createHash('md5').update(email).digest('hex');
  const memberPath = `/lists/${AUDIENCE_ID}/members/${hash}`;
  const optedIn = text(d.newsletter) === 'yes';

  const [first, ...rest] = text(d.name).split(/\s+/);
  const merge = {};
  if (first) merge.FNAME = first;
  if (rest.length) merge.LNAME = rest.join(' '); // never blank out details already on file
  if (text(d.postcode)) merge.POSTCODE = text(d.postcode).toUpperCase();
  if (text(d.company)) merge.COMPANY = text(d.company);
  if (text(d.brochures)) merge.MMERGE7 = text(d.brochures);
  const phone = text(d.phone);
  if (phone) merge.PHONE = phone;

  // Work out the status without ever downgrading an existing subscriber.
  const existing = await mc('GET', `${memberPath}?fields=status`);
  const current = existing.ok ? existing.data.status : null;
  const body = { email_address: email, merge_fields: merge, status_if_new: 'transactional' };
  if (optedIn && current !== 'subscribed') {
    body.status = DOUBLE_OPTIN ? 'pending' : 'subscribed';
    body.status_if_new = body.status;
    if (d.ip) body.ip_signup = text(d.ip);
    body.timestamp_signup = new Date(payload.created_at || Date.now()).toISOString().replace(/\.\d+Z$/, '+00:00');
  }

  let put = await mc('PUT', `${memberPath}?skip_merge_validation=true`, body);
  // A phone number in a format the audience won't accept shouldn't lose the contact: retry without it (it's in the note).
  if (!put.ok && /phone/i.test(JSON.stringify(put.data)) && merge.PHONE) {
    delete merge.PHONE;
    put = await mc('PUT', `${memberPath}?skip_merge_validation=true`, body);
  }
  // Mailchimp won't let the API re-subscribe someone who previously unsubscribed: ask them to confirm instead.
  if (!put.ok && optedIn && body.status === 'subscribed' && /compliance/i.test(JSON.stringify(put.data))) {
    body.status = body.status_if_new = 'pending';
    put = await mc('PUT', `${memberPath}?skip_merge_validation=true`, body);
  }
  if (!put.ok) {
    console.error('Mailchimp upsert failed', put.status, JSON.stringify(put.data));
    return { statusCode: 200, body: 'Mailchimp upsert failed' }; // 200 so Netlify doesn't retry; the email notification still went out
  }

  const tags = [{ name: form.tag, status: 'active' }, { name: 'website-enquiry', status: 'active' }];
  if (form.interest) tags.push({ name: form.interest, status: 'active' });
  if (payload.form_name === 'design-appointment') {
    const room = text(d.room) + ' ' + text(d.interest);
    const both = /\bboth\b/i.test(text(d.room));
    if (both || /kitchen/i.test(room)) tags.push({ name: 'kitchens', status: 'active' });
    if (both || /bath|gessi/i.test(room)) tags.push({ name: 'bathrooms', status: 'active' });
  }
  // "What is it about?" on every form
  const about = text(d.enquiry_type);
  if (/^(kitchen|both)$/i.test(about)) tags.push({ name: 'kitchens', status: 'active' });
  if (/^(bathroom|both)$/i.test(about)) tags.push({ name: 'bathrooms', status: 'active' });
  if (/development|trade/i.test(about)) tags.push({ name: 'trade', status: 'active' });
  if (text(d.heard)) tags.push({ name: `heard: ${text(d.heard).toLowerCase()}`.slice(0, 100), status: 'active' });
  if (optedIn) tags.push({ name: 'newsletter-optin', status: 'active' });
  // Mailchimp rejects duplicate tag names in one call
  const uniq = [...new Map(tags.map((t) => [t.name, t])).values()];
  tags.length = 0; tags.push(...uniq);
  await mc('POST', `${memberPath}/tags`, { tags });

  const when = new Date(payload.created_at || Date.now()).toLocaleString('en-GB', { timeZone: 'Europe/London' });
  const lines = [`${payload.form_name} — ${when}`];
  for (const [k, label] of NOTE_FIELDS) if (text(d[k])) lines.push(`${label}: ${text(d[k])}`);
  if (d.plans) lines.push('Plans: uploaded (open the submission in Netlify Forms to download)');
  lines.push(optedIn ? `Marketing consent: ticked “${CONSENT_WORDING}” on ${text(d.referrer) || 'the website'}${DOUBLE_OPTIN ? ' (confirmation email sent)' : ''}` : 'Marketing consent: not given');
  await mc('POST', `${memberPath}/notes`, { note: lines.join('\n').slice(0, 1000) });

  return { statusCode: 200, body: 'ok' };
};
