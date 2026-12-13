import type { LibraryDb } from '@/library/db';
import { EMBED_RECIPE, type StoredEmbedding } from './embedding';
import { PROFILE_VERSION, type SoundProfile } from './profile';

/** M5 persistence: sound profiles and CLAP embeddings in the library database, keyed by trackKey (survive rescans). */
export async function getProfile(db: LibraryDb, trackKey: string): Promise<SoundProfile | null> {
  const p = await db.get('profiles', trackKey);
  return p && p.v === PROFILE_VERSION ? p : null;
}
export const putProfile = (db: LibraryDb, p: SoundProfile) => db.put('profiles', p).then(() => undefined);
export async function allProfiles(db: LibraryDb): Promise<SoundProfile[]> {
  return (await db.getAll('profiles')).filter((p) => p.v === PROFILE_VERSION);
}

/** The current embedding of a song for `model` (another model's or an old recipe's is ignored). */
export async function getEmbedding(db: LibraryDb, trackKey: string, model: string): Promise<StoredEmbedding | null> {
  const e = await db.get('embeddings', trackKey);
  return e && e.model === model && e.recipe === EMBED_RECIPE ? e : null;
}
export const putEmbedding = (db: LibraryDb, e: StoredEmbedding) => db.put('embeddings', e).then(() => undefined);
export async function allEmbeddings(db: LibraryDb, model: string): Promise<StoredEmbedding[]> {
  return (await db.getAll('embeddings')).filter((e) => e.model === model && e.recipe === EMBED_RECIPE);
}
/** Drop every stored embedding (when the user deletes the sound model, its vectors go too). */
export const clearEmbeddings = (db: LibraryDb) => db.clear('embeddings');
