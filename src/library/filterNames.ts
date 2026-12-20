import type { FacetKind, Filters, Option, StoredValue } from './filters';

/**
 * The names behind filter values, remembered for this visit: a deleted playlist or an unlinked folder leaves only an id
 * behind, and the red filter must still say which one it was. Saved filters carry their own names (`labels`).
 */
const names = new Map<StoredValue, string>();
export const valueKey = (kind: string, value: string): StoredValue => `${kind}:${value}`;
export function rememberNames(opts: readonly Pick<Option, 'kind' | 'value' | 'label'>[]): void {
  for (const o of opts) if (o.kind === 'playlist' || o.kind === 'folder' || o.kind === 'artist' || o.kind === 'genre') names.set(valueKey(o.kind, o.value), o.label);
}
export function rememberLabels(labels: Readonly<Record<string, string>> | undefined): void {
  for (const [k, v] of Object.entries(labels ?? {})) if (!names.has(k as StoredValue)) names.set(k as StoredValue, v);
}
/** What to call a value the library does not have (any more). */
export function missingName(kind: FacetKind, value: string): string {
  const known = names.get(valueKey(kind, value));
  if (known) return known;
  if (kind === 'folder') return value.includes('/') ? value.split('/').slice(1).join(' › ') : 'A folder';
  return kind === 'playlist' ? 'A playlist' : value;
}
/** The names of these filters' values, to store with them. */
export function labelsOf(f: Filters, label: (k: FacetKind, v: string) => string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, vs] of Object.entries(f)) for (const v of vs) if (label(k as FacetKind, v) !== v) out[valueKey(k, v)] = label(k as FacetKind, v);
  return out;
}
