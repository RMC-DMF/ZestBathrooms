import type { CollectionEntry } from 'astro:content';

/** Anything in square brackets that reads like a note to the editor: never public. */
export const PLACEHOLDER = /\[(?:area copy|confirm|tbc|tbd|todo|placeholder|replace|insert|x)\b[^\]]*\]|\[[A-Z][^\]]{40,}\](?!\()/i;

/** An area page is built only when it is marked published AND has real copy with no editor notes. */
export function isPublishable(a: CollectionEntry<'areas'>): boolean {
  const body = (a.body ?? '').trim();
  return a.data.published && body.length > 200 && !PLACEHOLDER.test(body);
}
