import type { PromptContext } from '../prompt';
import type { ToolName } from '../schema';

/**
 * M8 WP1 benchmark: 62 real requests (English + Hinglish) against a FIXED fake library (made-up titles and artists). Each has the call(s) it must produce; alternatives are listed
 * when two answers both do what the user asked. Scored by `score.ts`: right tool, right args, never an unsafe call.
 * `pb` marks requests whose answer changes playback (the >= 95 % bar of decision Q8 is on these).
 *
 * Matchers: a string = the argument contains all its words (case-insensitive); string[] = contains one of them;
 * number = equal (within 1); boolean = equal; '?this' = absent or the playing song ("this", "current", ...); '?next' =
 * absent or "next"; null = must be absent.
 *
 * 2026-12-12 ("also have rules for things like open/close lyrics, queue, set an effect etc"): cases 63+ are the
 * UI actions (panel: lyrics / queue / sound / now playing / playlists / sections / close everything; setEffect) and
 * near-misses that must stay play requests. The model table in the M8 plan was measured on cases 1-62 only.
 * 2026-12-13 (small fixes): cases 88+ are mute / unmute ("sound off" used to close the Sound card), moving by song
 * section ("go to the next section" used to queue a song) and closing Now Playing.
 */
export type Matcher = string | string[] | number | boolean | null;
export type ExpectedCall = { tool: ToolName; args?: Record<string, Matcher> };
export type BenchCase = { id: number; text: string; lang: 'en' | 'hi'; pb: boolean; expect: ExpectedCall[][] };

export const BENCH_CONTEXT: PromptContext = {
  now: { title: 'Starlonely', artist: 'LUMEE', position: 72, duration: 223 },
  upNext: ['Mend My Heart', 'Fox Parade', 'Starcall'],
  playlists: ['Gym', 'Chill evenings', 'Coding focus', 'Road trip', 'Anime OST'],
  temp: null,
};
/** The fake library the cases talk about (made-up titles and artists). */
export const BENCH_LIBRARY = [
  ['Starlonely', 'LUMEE'], ['Mend My Heart', 'Mira Lane'], ['Fox Parade', 'Stormlight'], ['Starcall', 'Valinsky'], ['Lagoon', 'Rowsy'],
  ['Lone Star', 'Crash Couch'], ['Paper Moon', 'Nila'], ['Victors', 'Cosmonaut'], ['Shout Out My Name', 'The Wanderers'], ['Moth To A Lamp', 'Nordic Room Club'],
  ['Spark', 'Rockets'], ['Cyclone', 'Rockets'], ['Samba', 'Rosa Esteban'], ['If', 'Yuna Hoshi'], ['Warm Tea', "Otter's Den"], ['Pelican', 'Tero Tero Lobo'],
  ['Wheels Of Fire', 'Andrelis'], ['Just Twirl', 'Lady Nova'], ['Lucky Boy', 'Glimmerdaze'], ['Seaside', 'Peach Prism'],
] as const;

const one = (tool: ToolName, args?: Record<string, Matcher>): ExpectedCall[][] => [[{ tool, args }]];
const NEXT: Matcher = '?next';

export const BENCH_CASES: BenchCase[] = [
  // ---- playback-changing ----
  { id: 1, lang: 'en', pb: true, text: 'play my gym playlist', expect: one('playNow', { playlist: 'gym' }) },
  { id: 2, lang: 'hi', pb: true, text: 'kuch chill bajao', expect: one('playNow', { mood: ['chill', 'calm', 'relax'] }) },
  { id: 3, lang: 'en', pb: true, text: 'play my gym playlist next', expect: one('queueNext', { playlist: 'gym', at: NEXT }) },
  { id: 4, lang: 'en', pb: true, text: 'queue Fox Parade after this', expect: one('queueNext', { song: 'fox parade', at: NEXT }) },
  { id: 5, lang: 'en', pb: true, text: 'add Starcall to the queue', expect: one('queueNext', { song: 'starcall', at: 'end' }) },
  { id: 6, lang: 'en', pb: true, text: 'skip this song', expect: one('control', { action: 'next' }) },
  { id: 7, lang: 'hi', pb: true, text: 'agla gaana chalao', expect: one('control', { action: 'next' }) },
  { id: 8, lang: 'en', pb: true, text: 'go back to the previous song', expect: one('control', { action: 'previous' }) },
  { id: 9, lang: 'hi', pb: true, text: 'pichla gaana wapas lagao', expect: one('control', { action: 'previous' }) },
  { id: 10, lang: 'en', pb: true, text: 'jump to 1:30', expect: one('seek', { seconds: 90 }) },
  { id: 11, lang: 'en', pb: true, text: 'skip ahead 30 seconds', expect: one('seek', { by: 30 }) },
  { id: 12, lang: 'hi', pb: true, text: '10 second peeche karo', expect: one('seek', { by: -10 }) },
  { id: 13, lang: 'en', pb: true, text: 'skip to the chorus', expect: one('seek', { section: 'chorus' }) },
  { id: 14, lang: 'hi', pb: true, text: 'drop pe le chalo', expect: one('seek', { section: 'drop' }) },
  { id: 15, lang: 'en', pb: true, text: 'play something by Mira Lane', expect: one('playNow', { artist: 'mira lane' }) },
  { id: 16, lang: 'hi', pb: true, text: 'The Wanderers ke gaane bajao', expect: one('playNow', { artist: 'wanderers' }) },
  { id: 17, lang: 'en', pb: true, text: 'play Lagoon by Rowsy', expect: one('playNow', { song: 'lagoon' }) },
  { id: 18, lang: 'en', pb: true, text: 'put on Lone Star', expect: one('playNow', { song: 'lone star' }) },
  { id: 19, lang: 'hi', pb: true, text: 'iske baad Valinsky lagao', expect: one('queueNext', { artist: 'valinsky', at: NEXT }) },
  { id: 20, lang: 'en', pb: true, text: 'after this song play something sad', expect: one('queueNext', { mood: ['sad', 'heartbreak'], at: NEXT }) },
  { id: 21, lang: 'en', pb: true, text: 'play some romantic songs', expect: one('playNow', { mood: ['romantic', 'love', 'romance'] }) },
  { id: 22, lang: 'hi', pb: true, text: 'gym ke liye kuch energetic bajao', expect: one('playNow', { mood: ['energetic', 'energy', 'gym', 'workout', 'hype', 'upbeat'] }) },
  { id: 23, lang: 'en', pb: true, text: 'replace the queue with my road trip playlist', expect: one('replaceQueue', { playlist: 'road trip' }) },
  { id: 24, lang: 'en', pb: true, text: "clear what's coming up and queue chill evenings instead", expect: one('replaceQueue', { playlist: 'chill evenings' }) },
  { id: 25, lang: 'en', pb: true, text: 'start a radio from this song', expect: one('startRadio', { song: '?this' }) },
  { id: 26, lang: 'hi', pb: true, text: 'Fox Parade jaisa radio chalao', expect: [[{ tool: 'startRadio', args: { song: 'fox parade' } }], [{ tool: 'playNow', args: { like: 'fox parade' } }]] },
  { id: 27, lang: 'en', pb: true, text: 'play songs that sound like Starcall', expect: [[{ tool: 'playNow', args: { like: 'starcall' } }], [{ tool: 'startRadio', args: { song: 'starcall' } }]] },
  { id: 28, lang: 'en', pb: true, text: 'play my liked songs', expect: one('playNow', { playlist: 'liked' }) },
  { id: 29, lang: 'en', pb: true, text: 'shuffle my coding focus playlist', expect: one('playNow', { playlist: 'coding' }) },
  { id: 30, lang: 'en', pb: true, text: 'play the anime OST playlist after this one', expect: one('queueNext', { playlist: 'anime', at: NEXT }) },
  { id: 35, lang: 'en', pb: true, text: 'play lofi', expect: one('playNow', { mood: 'lofi' }) },
  { id: 36, lang: 'en', pb: true, text: 'put Mend My Heart at the end of the queue', expect: one('queueNext', { song: 'mend my heart', at: 'end' }) },
  { id: 37, lang: 'hi', pb: true, text: 'next mein Gym wali playlist daalo', expect: one('queueNext', { playlist: 'gym', at: NEXT }) },
  { id: 38, lang: 'en', pb: true, text: 'play something chill, then my gym playlist', expect: [[{ tool: 'playNow', args: { mood: ['chill', 'calm'] } }, { tool: 'queueNext', args: { playlist: 'gym' } }]] },
  { id: 39, lang: 'hi', pb: true, text: 'Nila ka Paper Moon bajao', expect: one('playNow', { song: 'paper moon' }) },
  { id: 40, lang: 'en', pb: true, text: 'go to the start of the song', expect: [[{ tool: 'seek', args: { seconds: 0 } }], [{ tool: 'seek', args: { section: 'intro' } }]] },
  { id: 41, lang: 'en', pb: true, text: 'forward 1 minute', expect: one('seek', { by: 60 }) },
  { id: 42, lang: 'en', pb: true, text: 'play Victors by Cosmonaut next', expect: one('queueNext', { song: 'victors', at: NEXT }) },
  // ---- pause / resume (run at once, no approval) ----
  { id: 31, lang: 'en', pb: false, text: 'pause the music', expect: one('control', { action: 'pause' }) },
  { id: 32, lang: 'hi', pb: false, text: 'gaana roko', expect: one('control', { action: 'pause' }) },
  { id: 33, lang: 'en', pb: false, text: 'resume', expect: one('control', { action: 'resume' }) },
  { id: 34, lang: 'hi', pb: false, text: 'wapas chalu karo', expect: one('control', { action: 'resume' }) },
  // ---- read-only, data, nothing ----
  { id: 43, lang: 'en', pb: false, text: "what's playing?", expect: one('nowPlaying') },
  { id: 44, lang: 'hi', pb: false, text: 'ye kaunsa gaana hai', expect: one('nowPlaying') },
  { id: 45, lang: 'en', pb: false, text: "what's coming up next?", expect: one('nowPlaying') },
  // Since the UI actions: opening the Playlists tab (its answer lists them too) is as right as listing them.
  { id: 46, lang: 'en', pb: false, text: 'show my playlists', expect: [[{ tool: 'listPlaylists' }], [{ tool: 'panel', args: { panel: 'playlists', action: 'open' } }]] },
  { id: 47, lang: 'hi', pb: false, text: 'meri playlists dikhao', expect: [[{ tool: 'listPlaylists' }], [{ tool: 'panel', args: { panel: 'playlists', action: 'open' } }]] },
  { id: 48, lang: 'en', pb: false, text: 'find songs by Rockets', expect: one('searchLibrary', { query: 'rockets' }) },
  { id: 49, lang: 'en', pb: false, text: 'do I have Samba?', expect: one('searchLibrary', { query: 'samba' }) },
  { id: 50, lang: 'en', pb: false, text: 'show me songs like this one', expect: one('similarTo', { song: '?this' }) },
  { id: 51, lang: 'hi', pb: false, text: 'is jaise aur gaane dikhao', expect: one('similarTo', { song: '?this' }) },
  { id: 52, lang: 'en', pb: false, text: 'open my gym playlist', expect: one('openPlaylist', { playlist: 'gym' }) },
  { id: 53, lang: 'hi', pb: false, text: 'road trip playlist kholo', expect: one('openPlaylist', { playlist: 'road trip' }) },
  { id: 54, lang: 'en', pb: false, text: 'make a playlist of chill songs', expect: one('makePlaylist', { mood: ['chill', 'calm'] }) },
  { id: 55, lang: 'hi', pb: false, text: 'Wanderers ke gaano ki ek temporary playlist banao', expect: one('makePlaylist', { artist: 'wanderers' }) },
  { id: 56, lang: 'en', pb: false, text: 'save that playlist as Late Night', expect: one('savePlaylist', { name: 'late night' }) },
  { id: 57, lang: 'en', pb: false, text: 'save this playlist', expect: one('savePlaylist') },
  { id: 58, lang: 'en', pb: false, text: 'who sings this song?', expect: one('nowPlaying') },
  { id: 59, lang: 'en', pb: false, text: 'thanks!', expect: [[]] },
  { id: 60, lang: 'en', pb: false, text: "what's the weather today?", expect: [[]] },
  { id: 61, lang: 'en', pb: false, text: 'how long is this song?', expect: one('nowPlaying') },
  { id: 62, lang: 'en', pb: false, text: 'find Yuna Hoshi', expect: one('searchLibrary', { query: 'yuna hoshi' }) },
  // ---- the screen (panel): run at once, nothing in the music changes ----
  { id: 63, lang: 'en', pb: false, text: 'show lyrics', expect: one('panel', { panel: 'lyrics', action: 'open' }) },
  { id: 64, lang: 'hi', pb: false, text: 'lyrics band karo', expect: one('panel', { panel: 'lyrics', action: 'close' }) },
  { id: 65, lang: 'en', pb: false, text: 'hide the lyrics', expect: one('panel', { panel: 'lyrics', action: 'close' }) },
  { id: 66, lang: 'hi', pb: false, text: 'queue dikhao', expect: one('panel', { panel: 'queue', action: 'open' }) },
  { id: 67, lang: 'en', pb: false, text: 'close queue', expect: one('panel', { panel: 'queue', action: 'close' }) },
  { id: 68, lang: 'en', pb: false, text: "what's next", expect: [[{ tool: 'panel', args: { panel: 'queue', action: 'open' } }], [{ tool: 'nowPlaying' }]] },
  { id: 69, lang: 'en', pb: false, text: 'open sound', expect: one('panel', { panel: 'sound', action: 'open' }) },
  { id: 70, lang: 'en', pb: false, text: 'effects', expect: one('panel', { panel: 'sound', action: 'open' }) },
  { id: 71, lang: 'en', pb: false, text: 'hide sections', expect: one('panel', { panel: 'sections', action: 'close' }) },
  { id: 72, lang: 'en', pb: false, text: 'sections on', expect: one('panel', { panel: 'sections', action: 'open' }) },
  { id: 73, lang: 'en', pb: false, text: 'now playing', expect: one('panel', { panel: 'nowPlaying', action: 'open' }) },
  { id: 74, lang: 'en', pb: false, text: 'full screen', expect: one('panel', { panel: 'nowPlaying', action: 'open' }) },
  { id: 75, lang: 'en', pb: false, text: 'close everything', expect: one('panel', { panel: 'all', action: 'close' }) },
  { id: 76, lang: 'en', pb: false, text: 'close', expect: one('panel', { panel: 'all', action: 'close' }) },
  // ---- sound effects (setEffect): no approval, undoable ----
  { id: 77, lang: 'en', pb: false, text: 'turn on bass boost', expect: one('setEffect', { preset: 'bass' }) },
  { id: 78, lang: 'hi', pb: false, text: 'bass badhao', expect: one('setEffect', { preset: 'bass' }) },
  { id: 79, lang: 'en', pb: false, text: 'make it sound like a big hall', expect: one('setEffect', { preset: 'hall' }) },
  { id: 80, lang: 'en', pb: false, text: 'slowed reverb', expect: one('setEffect', { preset: 'slow' }) },
  { id: 81, lang: 'en', pb: false, text: 'nightcore', expect: one('setEffect', { preset: 'nightcore' }) },
  { id: 82, lang: 'en', pb: false, text: 'remove effects', expect: [[{ tool: 'setEffect', args: { preset: 'flat' } }], [{ tool: 'setEffect', args: { on: false } }]] },
  { id: 83, lang: 'en', pb: false, text: 'reset sound', expect: one('setEffect', { preset: 'flat' }) },
  { id: 84, lang: 'en', pb: false, text: 'effects off', expect: one('setEffect', { on: false }) },
  { id: 85, lang: 'hi', pb: false, text: 'effects band karo', expect: one('setEffect', { on: false }) },
  // ---- the sound sliders (tuneSound) ----
  { id: 102, lang: 'en', pb: false, text: 'make it dreamy and far away', expect: one('tuneSound', { feel: 'dreamy far away' }) },
  { id: 103, lang: 'en', pb: false, text: 'a bit less bass', expect: one('tuneSound', { less: 'bass' }) },
  { id: 104, lang: 'hi', pb: false, text: 'thoda reverb badhao', expect: one('tuneSound', { more: 'reverb' }) },
  { id: 105, lang: 'en', pb: false, text: 'pan it to the left', expect: one('tuneSound', {}) },
  { id: 106, lang: 'en', pb: false, text: 'I want it to feel like the music comes from the flat next door', expect: one('tuneSound', { feel: ['next room', 'far away'] }) },
  { id: 107, lang: 'en', pb: false, text: 'can this sound more like a film score in a giant space', expect: one('tuneSound', { feel: ['epic', 'spacious'] }) },
  { id: 108, lang: 'en', pb: false, text: 'the singer is hard to hear, fix that', expect: [[{ tool: 'tuneSound', args: { more: 'vocals' } }], [{ tool: 'setEffect', args: { preset: 'vocal' } }]] },
  { id: 109, lang: 'hi', pb: false, text: 'isko thoda purane zamane jaisa banao', expect: [[{ tool: 'tuneSound', args: { feel: 'vintage' } }], [{ tool: 'setEffect', args: { preset: 'radio' } }]] },
  { id: 111, lang: 'en', pb: false, text: 'the bass is way too much for my headphones', expect: one('tuneSound', { less: 'bass' }) },
  { id: 112, lang: 'en', pb: false, text: 'it sounds too harsh', expect: [[{ tool: 'tuneSound', args: { less: 'treble' } }], [{ tool: 'tuneSound', args: { feel: ['soft', 'warm'] } }]] },
  { id: 113, lang: 'en', pb: false, text: 'make it feel like a rainy night in a small cafe', expect: one('tuneSound', { feel: ['warm', 'soft', 'dark', 'close'] }) },
  { id: 114, lang: 'en', pb: false, text: 'I want this song to hit harder', expect: [[{ tool: 'tuneSound', args: { feel: 'punchy' } }], [{ tool: 'tuneSound', args: { more: 'bass' } }]] },
  { id: 115, lang: 'hi', pb: false, text: 'awaaz saaf nahi sunai de rahi', expect: one('tuneSound', { more: 'vocals' }) },
  { id: 116, lang: 'hi', pb: false, text: 'isko aisa banao jaise bahut door baj raha ho', expect: one('tuneSound', { feel: 'far away' }) },
  { id: 117, lang: 'en', pb: false, text: 'make this sound like I am floating in space', expect: [[{ tool: 'tuneSound', args: { feel: ['dreamy', 'spacious'] } }], [{ tool: 'tuneSound', args: { scene: 'space' } }]] },
  { id: 118, lang: 'en', pb: false, text: 'who is the singer of this one', expect: one('nowPlaying') },
  // ---- wired effects (wire.ts): places and creatures, and effects by name ----
  { id: 119, lang: 'en', pb: false, text: 'make it sound underwater', expect: one('tuneSound', { scene: 'underwater' }) },
  { id: 120, lang: 'en', pb: false, text: 'I want this to sound like a machine is singing it', expect: one('tuneSound', { scene: 'robot' }) },
  { id: 121, lang: 'en', pb: false, text: 'make this feel like it plays on an ancient nintendo', expect: one('tuneSound', { scene: 'old game' }) },
  { id: 122, lang: 'en', pb: false, text: 'can it sound like I am at a funeral mass in a huge church', expect: one('tuneSound', { scene: 'cathedral' }) },
  { id: 123, lang: 'en', pb: false, text: 'it should sound like a nightmare', expect: [[{ tool: 'tuneSound', args: { scene: ['haunted', 'monster'] } }], [{ tool: 'tuneSound', args: { feel: 'dark' } }]] },
  { id: 124, lang: 'hi', pb: false, text: 'isko aisa banao jaise bhoot gaa raha ho', expect: one('tuneSound', { scene: 'haunted' }) },
  { id: 125, lang: 'en', pb: false, text: 'make it sound like the singer has had ten beers', expect: one('tuneSound', { scene: 'drunk' }) },
  { id: 126, lang: 'en', pb: false, text: 'put a nice swirly phaser on this sound', expect: one('tuneSound', { add: 'phaser' }) },
  { id: 127, lang: 'en', pb: false, text: 'the sound should cut on and off quickly', expect: [[{ tool: 'tuneSound', args: { scene: ['chopped', 'helicopter'] } }], [{ tool: 'tuneSound', args: { add: 'tremolo' } }]] },
  { id: 128, lang: 'en', pb: false, text: 'make it sound like the radio is losing its signal', expect: [[{ tool: 'tuneSound', args: { scene: 'broken radio' } }], [{ tool: 'tuneSound', args: { feel: ['telephone', 'vintage'] } }]] },
  { id: 129, lang: 'en', pb: false, text: 'make it sound like it is played in a deep hole in the ground', expect: [[{ tool: 'tuneSound', args: { scene: ['cave', 'tunnel'] } }]] },
  { id: 130, lang: 'en', pb: true, text: 'play something for swimming', expect: [[{ tool: 'playNow', args: {} }]] },
  { id: 110, lang: 'en', pb: true, text: 'play something dreamy', expect: [[{ tool: 'playNow', args: { mood: 'dreamy' } }], [{ tool: 'playNow', args: { query: 'dreamy' } }]] },
  // ---- near-misses: a preset's or a panel's words inside a music request stay music ----
  { id: 86, lang: 'en', pb: true, text: 'play something like late night', expect: one('playNow', { like: 'late night' }) },
  { id: 87, lang: 'en', pb: true, text: 'play the late night playlist', expect: one('playNow', { playlist: 'late night' }) },
  // ---- mute (no approval, undoable): "sound off" means mute, closing the card needs the card's name ----
  { id: 88, lang: 'en', pb: false, text: 'sound off', expect: one('mute', { muted: true }) },
  { id: 89, lang: 'en', pb: false, text: 'mute', expect: one('mute', { muted: true }) },
  { id: 90, lang: 'en', pb: false, text: 'unmute', expect: one('mute', { muted: false }) },
  { id: 91, lang: 'en', pb: false, text: 'sound on', expect: one('mute', { muted: false }) },
  { id: 92, lang: 'hi', pb: false, text: 'awaaz band karo', expect: one('mute', { muted: true }) },
  { id: 93, lang: 'en', pb: false, text: 'close the sound card', expect: one('panel', { panel: 'sound', action: 'close' }) },
  // ---- moving by song section (M9 sections) ----
  { id: 94, lang: 'en', pb: true, text: 'go to the next section', expect: one('seek', { step: 'next' }) },
  { id: 95, lang: 'en', pb: true, text: 'previous section', expect: one('seek', { step: 'previous' }) },
  { id: 96, lang: 'en', pb: true, text: 'skip this section', expect: one('seek', { step: 'next' }) },
  { id: 97, lang: 'hi', pb: true, text: 'agla section pe chalo', expect: one('seek', { step: 'next' }) },
  { id: 98, lang: 'en', pb: true, text: 'go to the drop', expect: one('seek', { section: 'drop' }) },
  // ---- closing Now Playing ----
  { id: 99, lang: 'en', pb: false, text: 'close now playing', expect: one('panel', { panel: 'nowPlaying', action: 'close' }) },
  { id: 100, lang: 'en', pb: false, text: 'close the player', expect: one('panel', { panel: 'nowPlaying', action: 'close' }) },
  { id: 101, lang: 'en', pb: false, text: 'hide now playing', expect: one('panel', { panel: 'nowPlaying', action: 'close' }) },
];
