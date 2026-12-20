import { SESSION_COVER } from '@/player/sessionTrack';

/**
 * Pictures of songs that live on somebody else's device (a listening session). Such a song's `coverId` is
 * `session-cover:<what>`; store.ts `coverUrl` hands it to whoever serves the open session
 * (src/together/library/covers.ts), so every place that draws a cover works for these songs too. No session: no picture.
 */
type Serve = (what: string) => Promise<string | null>;
let serve: Serve | null = null;
export const setSessionCovers = (s: Serve | null) => void (serve = s);
/** A song of the remote mix, by its source. */
export { sessionCover } from '@/player/sessionTrack';
/** A song `member` has (its own playlist, its library), by its trackKey. */
export const memberCover = (member: string, key: string) => `${SESSION_COVER}${member}|${key}`;
export const isSessionCover = (coverId: string) => coverId.startsWith(SESSION_COVER);
export const sessionCoverUrl = (coverId: string): Promise<string | null> => serve?.(coverId.slice(SESSION_COVER.length)) ?? Promise.resolve(null);
