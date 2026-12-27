import type { Sound } from '@/player/sound';
import type { Track } from '@/library/model';
import type { ListOrigin } from '@/player/queue';
import type { Panel } from './schema';

/**
 * M8: everything the chat touches, as one interface, so the tool layer and the approval gate are unit-tested with a
 * fake (src/__tests__/chat-*.test.ts) and the app passes the real player, library and collections (browserDeps.ts).
 * Playback changes go ONLY through the player's public API (same code paths as the UI buttons).
 */
export type PlayerView = { current: Track | null; position: number; duration: number; playing: boolean; upNext: Pick<Track, 'title' | 'artist'>[]; listLabel: string; shuffle: boolean; /** This device is on Remote: what plays is the session's. */ remote?: boolean };
export type ChatControl = 'next' | 'previous' | 'pause' | 'resume';
/** The screen parts `panel` opens and closes (not `all`: that is closeAll). */
export type ScreenPanel = Exclude<Panel, 'all'>;

/** `asked`: on Remote the session's own question is open, nothing has started yet. `remote`: it goes to the remote mix
 *  (which may still ask, or refuse: nothing is promised). */
export type Asked = { asked?: boolean; remote?: boolean } | void;

export type ChatDeps = {
  /* reading (never changes playback) */
  tracks(): readonly Track[];
  search(q: string, limit: number): Track[];
  playlists(): { id: string; name: string; items: string[] }[];
  /** M11 WP5: each linked folder's generated playlist (songs in folder order). Optional: absent = no folder playlists. */
  folders?(): { id: string; name: string; items: string[] }[];
  likes(): ReadonlySet<string>;
  vibesOf(t: Track): readonly string[];
  /** Songs that sound like a song (M5); empty while nothing is measured. */
  similar(trackKey: string, n: number): Promise<Track[]>;
  /** Songs matching a description by sound (CLAP text); null when that switch is off or its model is missing. */
  describe(text: string, n: number): Promise<Track[] | null>;
  /** The measured auto playlists (High energy, Calm, tempo bands). */
  autoLists(): Promise<{ name: string; keys: string[] }[]>;
  /** The song's sections (M9), or null until it has been analysed. */
  /** Where the part that stays in the head begins; null: not found, or not sure. */
  hook?(trackKey: string): Promise<number | null>;
  sections(trackKey: string): Promise<{ label: string; start: number }[] | null>;
  player(): PlayerView;

  /* playback changes (only after approval) */
  playList(ids: string[], o: { label: string; origin: ListOrigin; shuffle: boolean }): Promise<Asked>;
  /** Play one song now, keeping the List (everything that waits stays). */
  playOne(id: string): Promise<Asked>;
  queue(ids: string[], next: boolean): void;
  /** Everything coming up becomes `ids`; the playing song keeps playing. */
  replaceUpcoming(ids: string[], o: { label: string; origin: ListOrigin }): Promise<Asked>;
  seek(sec: number): void;
  radio(trackKey: string): Promise<{ label: string; songs: number } & Exclude<Asked, void>>;
  control(a: ChatControl): Promise<void>;

  /* undo */
  /** Null: this change cannot be taken back here (on Remote it is everybody's). */
  snapshot(): unknown;
  /** False: not possible (any more). */
  restore(s: unknown): Promise<void | boolean>;

  /* data, navigation, the log */
  openPlaylist(id: string, name: string): void;
  savePlaylist(name: string, keys: string[]): Promise<{ id: string; name: string }>;
  /** M11 WP1: save the queue as a playlist ('rest' = the playing song and after; 'session' = this listening session's
   * songs, then the rest), under `name` or the default "Queue, 19 Dec". Null = nothing to save. Optional: absent = the
   * chat says it can't. */
  saveQueue?(scope: 'rest' | 'session', name?: string): Promise<{ id: string; name: string; count: number } | null>;
  /** M11 WP3: the user's saved filters (filter presets), and applying one on the Songs screen (filters + search words).
   * Optional: absent = the chat says it can't. */
  filterPresets?(): { id: string; name: string }[];
  applyPreset?(id: string): void;

  /* the screen (no approval: nothing in the music changes) */
  /** Is it showing? (sections: are song sections on the seek bar) */
  panelOpen(p: ScreenPanel): boolean;
  /** Open or close it (sections: show or hide them). One popover at a time, as when the buttons are used. */
  setPanel(p: ScreenPanel, open: boolean): void;
  /** Close every popover: queue, sound, lyrics, Now Playing, menus, an open playlist page. */
  closeAll(): void;

  /* sound effects (no approval, undoable) */
  effect(): { on: boolean; preset: string };
  /** A preset by id (`sound.preset`, the panel's tiles), or effects on/off keeping the preset (the panel's switch). */
  setEffect(e: { preset: string } | { on: boolean }): void;
  /** The Sound sliders as they stand, and moving them (tune.ts). */
  /** What is heard is a song somebody else added: it plays with that person's sound, which nobody here can change. */
  soundIsOthers?(): boolean;
  soundNow(): Sound;
  tuneSound(s: Sound): void;
  /** The whole sound state before a change, and putting it back (Undo). */
  soundSnapshot(): unknown;
  restoreSound(s: unknown): void;
  /** Mute (the player's own mute: gain 0, the volume setting kept). No approval, undoable like an effect. */
  muted(): boolean;
  volume(): number;
  setMuted(m: boolean): void;

  /** Every chat action, written to the listening log's `events` with src = chat. */
  log(tool: string, detail: string): void;
  trackId(t: Track): string;
  now(): number;
};
