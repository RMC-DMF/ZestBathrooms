// Fails the build if editor notes in square brackets ("[Area copy …]", "[confirm …]", "[X]") reach a public page.
// Pages listed in KNOWN are reported as warnings instead, so a deploy isn't blocked by a gap already logged.
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

// Named editor notes, plus any long bracketed sentence (a rendered page has no markdown links left in it)
const PLACEHOLDER = /\[(?:area copy|confirm|tbc|tbd|todo|placeholder|replace|insert|x)\b[^\]]*\]|\[[A-Z][^\]]{40,}\]/gi;
const KNOWN = new Set([]); // pages with a placeholder already logged with Zest (none at present)

async function* html(dir, base = dir) {
  for (const e of await readdir(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) yield* html(p, base);
    else if (e.name.endsWith('.html')) yield p.slice(base.length + 1);
  }
}

export default function noPlaceholders() {
  return {
    name: 'no-placeholders',
    hooks: {
      'astro:build:done': async ({ dir, logger }) => {
        const root = fileURLToPath(dir).replace(/\/$/, '');
        const hits = [];
        for await (const rel of html(root)) {
          const text = (await readFile(join(root, rel), 'utf8'))
            .replace(/<(script|style)[\s\S]*?<\/\1>/gi, '')
            .replace(/<[^>]+>/g, ' ');
          const found = [...new Set(text.match(PLACEHOLDER) ?? [])];
          if (found.length) hits.push({ rel, found });
        }
        for (const h of hits.filter((h) => KNOWN.has(h.rel))) logger.warn(`placeholder still on ${h.rel}: ${h.found.map((f) => f.slice(0, 60)).join(' | ')}`);
        const fail = hits.filter((h) => !KNOWN.has(h.rel));
        if (fail.length) throw new Error('Placeholder text would be published:\n' + fail.map((h) => `  ${h.rel}: ${h.found.map((f) => f.slice(0, 80)).join(' | ')}`).join('\n'));
      },
    },
  };
}
