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
 *
 * One copy can be lost (2026-12-22, a false "Desk runs an older version" in the browser tests: the host told a guest that
 * was still knocking, the guest forgot it on the way in, told the host again, and the host, which had sent its own
 * already, never answered). So a device sends its version again every VER_RESEND_MS while it has not heard the other's
 * (for VER_GIVE_UP_MS at most: a build from before the handshake never answers), and a member that says its version
 * AGAIN has not heard this page's: it gets an answer.
 */
export const PROTO = 17; // 17 (2027-01-02): voice chat (`jb.voice`: who is in voice and how much of it each can take, and the host's list of who may not talk); 16 (2027-01-02): reactions (`jb.react`: who pressed what, and the host's list of who may not); 15 (2027-01-01): a chat between the people (`jb.talk`), lighter copies of songs on a slow line (`lite`, `lited`, `pace` on the byte channel), the first time of a catchy part (`cat.f`); 14 (2027-01-01): a catchy part has all its choruses in a row (each device works it out itself), and the host waits 2 s, not 8, for a device that was late; 13 (2027-01-01): Catchy mode of the remote mix (`ca`, `out`, `ns`, the request `catchy`), a song's catchy part and bars, everyone's debug log (`jb.log`); 12 (2026-12-31): a section's newer name goes along in `as` (an older version reads `label`); 11 (2026-12-30): a song's manifest says where each second is (`ix`); 10 (2026-12-28): a guest may change the sound of whoever added the song (`set` says who, `by`; the ref can be "as it is now"); 9 (2026-12-27): a song's sound carries its own effects (`graph`, M15); 8 (2026-12-27): a song's sound carries pan and auto pan; 7 (2026-12-26): the whole remote queue in one message (`ql`: order and pointer), many songs moved or taken out at once
// 6 (2026-12-24): songs of the remote queue say whether they were queued by hand (`h`), and can be moved (`qmove`); who still loads (`wt`), songs on the screens (`see`), songs of members that left (`held`, `was`, `tidy`). 5 (2026-12-23): `soon`, the songs somebody is about to play (library/ahead.ts); the song channel's id is 1000 (bytes/attach.ts). 3 (2026-12-21): guest requests carry their page id `e` (once.ts). 4 (2026-12-22): the stream-only session's messages are gone (jb.env, jb.q, page, rows, find, found, edit; asks carry no edit); every state message carries a rising number (newest.ts)
export const VER_CHANNEL = 'jb.ver';
export const VER_WAIT_MS = 8000;
export const VER_RESEND_MS = 2000;
export const VER_GIVE_UP_MS = 30_000;
export const BUILD: string = (import.meta.env?.VITE_BUILD as string | undefined) ?? 'dev';
export const VerSchema = z.object({ proto: z.number().int().min(0).max(1e6), build: z.string().max(40) });
export type Ver = z.infer<typeof VerSchema>;

/** What a member said, or since when it was reachable without saying anything. */
export type VerHeard = { ver: Ver | null; since: number };
/** Send this page's version to a reachable member now? Never sent to it; or its version is still unheard VER_RESEND_MS
 *  after the last copy, until VER_GIVE_UP_MS after it became reachable. `sentAt`: when the last copy went. */
export function verDue(sentAt: number | undefined, h: VerHeard, now: number): boolean {
  if (sentAt === undefined) return true;
  return !h.ver && now - sentAt >= VER_RESEND_MS && now - h.since < VER_GIVE_UP_MS;
}

/** A member's version arrived: answer it? When this page has not sent its own yet, or when the member repeats itself
 *  (it sends again only while it has not heard this page's). `before`: what this page had heard from it until now. */
export const verAnswer = (sentAt: number | undefined, before: Ver | null | undefined): boolean => sentAt === undefined || !!before;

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
