import { z } from 'zod';

/**
 * Which version of the session's messages this page speaks (2026-12-21: "song is playing guest to host and guest has
 * sections but host doesnt": the song's owner ran an older build that did not know the question, and nothing said so).
 *
 * PROTO goes up by one whenever any message of a session changes shape or meaning. The shapes are checked by a test
 * (wire.test.ts: a fingerprint of every message schema, see wireSchemas.ts) that fails until PROTO is raised with the
 * new fingerprint; a change of meaning with the same shape must raise it by hand.
 *
 * Every device sends { proto, build } to each member once it reaches it, and answers one it has not told yet. A member
 * that stays reachable for VER_WAIT_MS without a word runs a build from before this message: older.
 */
export const PROTO = 3; // 3 (2026-12-21): guest requests carry their page id `e` (once.ts)
export const VER_CHANNEL = 'jb.ver';
export const VER_WAIT_MS = 8000;
export const BUILD: string = (import.meta.env?.VITE_BUILD as string | undefined) ?? 'dev';
export const VerSchema = z.object({ proto: z.number().int().min(0).max(1e6), build: z.string().max(40) });
export type Ver = z.infer<typeof VerSchema>;

/** What a member said, or since when it was reachable without saying anything. */
export type VerHeard = { ver: Ver | null; since: number };
/** One line per member that does not speak this page's version: who should reload. */
export type VersionNote = { id: string; name: string; reload: 'them' | 'me' };

export function versionNotes(members: readonly { id: string; name: string }[], heard: ReadonlyMap<string, VerHeard>, now: number, proto = PROTO): VersionNote[] {
  const out: VersionNote[] = [];
  for (const m of members) {
    const h = heard.get(m.id);
    if (!h) continue;
    if (h.ver) {
      if (h.ver.proto !== proto) out.push({ id: m.id, name: m.name, reload: h.ver.proto < proto ? 'them' : 'me' });
    } else if (now - h.since >= VER_WAIT_MS) out.push({ id: m.id, name: m.name, reload: 'them' });
  }
  return out;
}

/** The words: on the strip and in the session card. */
export function versionLine(notes: readonly VersionNote[]): string | null {
  if (!notes.length) return null;
  if (notes.some((n) => n.reload === 'me')) return 'This page runs an older version of the app: reload it';
  const names = notes.map((n) => n.name);
  return `${names.length === 1 ? names[0] : `${names.length} devices`} ${names.length === 1 ? 'runs' : 'run'} an older version of the app: reload ${names.length === 1 ? 'it' : 'them'}`;
}
