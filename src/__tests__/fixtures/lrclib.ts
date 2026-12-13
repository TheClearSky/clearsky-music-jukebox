/**
 * LRCLIB answers recorded 2026-12-12 (GET /api/get for a word-synced record, GET /api/search for a Hindi film song, and
 * the documented 404), with the field names, types, ordering and header/edge cases kept exactly, and the LYRIC TEXT
 * REPLACED by original placeholder lines (no copyrighted lyrics in the repo).
 */
import type { LrclibRecord } from '@/lyrics/lrclib';

export const GET_WORD_SYNCED: LrclibRecord & { name: string } = {
  id: 390,
  name: 'Paper Boats',
  trackName: 'Paper Boats',
  artistName: 'The Demo Choir',
  albumName: 'Night Market',
  duration: 200.0,
  instrumental: false,
  hasWordSync: true,
  plainLyrics: 'Fold it once \nSend it down the river \n',
  syncedLyrics: '[00:27.39]Fold it once \n[00:30.18]Send it down the river \n[00:33.00]',
  lyricsfile:
    'version: "1.0"\nmetadata:\n  title: Paper Boats\n  artist: The Demo Choir\n  album: Night Market\n  duration_ms: 200040\nlines:\n- text: "Fold it once "\n  start_ms: 27395\n  end_ms: 28960\n  words:\n  - text: "Fold "\n    start_ms: 27395\n    end_ms: 27549\n  - text: "it "\n    start_ms: 27549\n    end_ms: 27740\n  - text: "once "\n    start_ms: 27740\n    end_ms: 28960\n- text: "Send it down the river "\n  start_ms: 30189\n  end_ms: 32529\n  words:\n  - text: "Send "\n    start_ms: 30189\n    end_ms: 30396\n  - text: "it "\n    start_ms: 30396\n    end_ms: 30642\n  - text: down\n    start_ms: 30642\n    end_ms: 30799\n  - text: " the river "\n    start_ms: 30799\n    end_ms: 32529\n',
};

const rec = (id: number, trackName: string, artistName: string, albumName: string, duration: number, extra: Partial<LrclibRecord> = {}): LrclibRecord => ({
  id,
  trackName,
  artistName,
  albumName,
  duration,
  instrumental: false,
  hasWordSync: false,
  plainLyrics: 'Saffron line one\nSaffron line two',
  syncedLyrics: '[00:10.00]Saffron line one\n[00:14.00]Saffron line two',
  lyricsfile: null,
  ...extra,
});

/** Same shape and spread of credits/durations as the real "Saffronia Arjun" search (20 hits; first 8 kept). */
export const SEARCH_HINDI: LrclibRecord[] = [
  rec(36901201, 'Saffronia', 'Arjun Sen', 'Saffronia', 269.0),
  rec(12380769, 'Saffronia', 'Pranav, Arjun Sen, Anirban Bhowmik', 'Saffronia', 268.0),
  rec(11950167, 'Saffronia', 'Arjun Sen', 'Saffronia (From "Astraveda")', 268.0),
  rec(25260022, 'Saffronia (From "Astraveda")', 'Arjun Sen', 'Saffronia', 268.0),
  rec(6607414, 'Saffronia', 'VYBEE, Arjun Sen, Pranav', 'Saffronia (Lofi Flip)', 240.0),
  rec(6135288, 'Saffronia', 'Pranav, Arjun Sen, Anirban Bhowmik', 'Saffronia (From "Astraveda")', 268.0, { syncedLyrics: null }),
  rec(3500134, 'Saffronia (From "Astraveda")', 'Pranav/Arjun Sen/Anirban Bhowmik', 'Saffronia', 268.0, { hasWordSync: true }),
  rec(38973448, 'Saffronia (From "Astraveda")', 'Pranav, Arjun Sen & Anirban Bhowmik', 'Saffronia', 265.0),
];

export const NOT_FOUND = { message: 'Failed to find specified track', name: 'TrackNotFound', statusCode: 404 };
