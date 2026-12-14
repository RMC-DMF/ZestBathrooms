import type { CollectionEntry } from 'astro:content';

type Study = CollectionEntry<'caseStudies'>;

const RANGES = ['slx', 'slc', 'sc45', 's2', 'pure', 'urban', 'classic', 'mondial'];
const HOUSE = ['georgian', 'farmhouse', 'apartment', 'coastal', 'sea view', 'extension', 'open-plan', 'open plan', 'period', 'townhouse', 'family'];

const text = (e: Study) => [e.data.title, e.data.kind, e.data.summary, e.body, e.data.style.join(' ')].join(' ').toLowerCase();
const ranges = (e: Study) => new Set(RANGES.filter((r) => new RegExp(`\\b${r}\\b`).test(text(e))));
const house = (e: Study) => new Set(HOUSE.filter((h) => text(e).includes(h)));
const overlap = (a: Set<string>, b: Set<string>) => [...a].filter((x) => b.has(x)).length;

/**
 * Related kitchen case studies, scored in the order Zest asked for:
 * same area first, then same brand or SieMatic range, then similar house type. Newest wins a tie.
 */
export function relatedStudies(entry: Study, all: Study[], n = 3): Study[] {
  const r0 = ranges(entry), h0 = house(entry), b0 = new Set(entry.data.brands);
  return all
    .filter((e) => e.id !== entry.id)
    .map((e) => ({
      e,
      score:
        (entry.data.area && e.data.area === entry.data.area ? 1000 : 0) +
        (entry.data.location && e.data.location === entry.data.location ? 200 : 0) +
        overlap(r0, ranges(e)) * 60 +
        overlap(b0, new Set(e.data.brands)) * 40 +
        overlap(h0, house(e)) * 10,
    }))
    .sort((a, b) => b.score - a.score || b.e.data.date.valueOf() - a.e.data.date.valueOf())
    .slice(0, n)
    .map((x) => x.e);
}
