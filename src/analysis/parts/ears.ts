import type { NumberFile } from './hearing';
import { openNumbers } from './hearing';
import url from './parts.bin?url';
import { ask, loadQuick } from '../quick/quick';
import { makeTimes, type Times } from './times';

/** Everything the song model has learned (5 MB, one file of this site, loaded only where songs are listened to). */
export type Ears = { net: NumberFile; times: Times };
export function earsOf(file: ArrayBuffer): Ears {
  ask((q) => q.model(file));
  return { net: openNumbers(file), times: makeTimes() };
}
/** (its name changes with its content, so the browser's own copy is always right) */
export async function loadEars(): Promise<Ears> {
  await loadQuick();
  const r = await fetch(url, { cache: 'force-cache' });
  if (!r.ok) throw new Error(`The song model could not be loaded (${r.status}).`);
  return earsOf(await r.arrayBuffer());
}
