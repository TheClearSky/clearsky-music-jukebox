import { sessionLib } from '@/together/sessionLib';
import { tempWhenHere } from '@/collections/tempWhenHere';
import { tempPlaylists } from '@/collections/tempPlaylists';
import { getAnalysis } from '@/analysis/cache';
import { withCatchy } from '@/analysis/catchy/pick';
import { collections } from '@/collections/collections';
import { applyPreset, filterPresets } from '@/collections/filterPresets';
import { playlistsView } from '@/collections/playlistsView';
import { folderPlaylists } from '@/library/copies';
import { vibesOf } from '@/library/filters';
import type { Track } from '@/library/model';
import { searchTracks, trackId } from '@/library/search';
import { lyricsUi, requestNowPlaying } from '@/lyrics/ui';
import { libraryDb, libraryStore } from '@/library/store';
import { models } from '@/models/manager';
import { CLAP_AUDIO, CLAP_TEXT } from '@/models/registry';
import type { ListOrigin } from '@/player/queue';
import { player, playerStore, type PlayerSnapshot } from '@/player/player';
import { sound, type Sound } from '@/player/sound';
import { prefs } from '@/prefs/prefs';
import { MENU_EVENT, TAB_EVENT } from '@/proto/menuSkin';
import { displaySections } from '@/sections/sections';
import { understanding } from '@/understand/api';
import type { ChatDeps, ScreenPanel } from './deps';

/**
 * M8: the chat's real world. Every playback change is a call on the player's public API (the same code paths the
 * buttons use); songs started by the chat are logged with src = chat, and every chat action is also written to the
 * listening log's `events` as { type: 'chat:<tool>', a: 'chat', b: what it did }.
 * The screen: the shell's own events (ProtoA3 owns the Queue / Sound / Now Playing state; MENU_EVENT opens one popover
 * and closes the rest, exactly as the m4r3 boards' "Open:" row does), `lyricsUi` for the lyrics popover, the seekSections
 * pref for song sections. Whether a popover is open is read from the page (the shell does not publish its state).
 */
const byId = () => new Map(libraryStore.get().tracks.map((t) => [trackId(t), t]));
const byKey = () => new Map(libraryStore.get().tracks.map((t) => [t.trackKey, t]));
const keysToTracks = (keys: string[]) => {
  const m = byKey();
  return keys.map((k) => m.get(k)).filter((t): t is Track => !!t);
};

type ListHow = { label: string; origin: ListOrigin };
/** A list the chat found is a temporary playlist, like one made on the More like this page (your own playlists stay themselves). */
function asTemp(ids: readonly string[], o: ListHow) {
  if (o.origin === 'playlist' || ids.length < 2 || player.ownQueue().label !== o.label) return;
  const m = byId();
  tempPlaylists().start({ name: o.label, label: o.label, origin: o.origin, kind: 'chat', items: ids.flatMap((id) => m.get(id)?.trackKey ?? []) });
}
const later = (ids: readonly string[], o: ListHow) => tempWhenHere(playerStore.get().sessionMode ? { ...o, make: () => asTemp(ids, o) } : null);
/** Playing something now opens the session's question first. */
const willAsk = () => {
  const lib = playerStore.get().sessionMode ? sessionLib.get() : null;
  return !!lib && (!!lib.line() || lib.list().total > 0);
};
/** What waits: on Remote the session's songs (they need not be in this library). */
function comingUp(n: number) {
  if (!playerStore.get().sessionMode) {
    const m = byId();
    return player.upcoming(n).map((id) => m.get(id)).filter((t): t is Track => !!t);
  }
  const lib = sessionLib.get();
  const q = lib?.queue();
  const rows = new Map(lib?.list().rows.flatMap((r) => r.src.map((x) => [x.sid, r] as const)));
  return (q?.ord ?? []).slice((q?.i ?? -1) + 1).flatMap((sid) => rows.get(sid) ?? []).slice(0, n);
}

export const browserDeps: ChatDeps = {
  tracks: () => libraryStore.get().tracks.filter((t) => !t.unplayable),
  search(q, limit) {
    const lib = libraryStore.get();
    if (!lib.index) return [];
    const m = byId();
    return searchTracks(lib.index, q, limit)
      .map((r) => m.get(String(r.id)))
      .filter((t): t is Track => !!t && !t.unplayable);
  },
  playlists: () => collections().get().playlists.map((p) => ({ id: p.id, name: p.name, items: p.items })),
  folders: () => folderPlaylists(libraryStore.get().folders, libraryStore.get().copies),
  likes: () => collections().get().likes,
  vibesOf,
  async similar(trackKey, n) {
    return keysToTracks((await understanding.similarTo(trackKey, n)).map((s) => s.trackKey));
  },
  async describe(text, n) {
    const p = prefs.get();
    if (!p.clapText || !p.clapAudio || !models().isReady(CLAP_TEXT.id) || !models().isReady(CLAP_AUDIO.id)) return null;
    return keysToTracks((await understanding.searchByDescription(text, n)).map((s) => s.trackKey));
  },
  async autoLists() {
    if (!prefs.get().signalMaths) return [];
    return (await understanding.autoPlaylists()).map((l) => ({ name: l.name, keys: l.songs.map((s) => s.trackKey) }));
  },
  async hook(trackKey) {
    const t = libraryStore.get().tracks.find((x) => x.trackKey === trackKey), a = await getAnalysis(await libraryDb(), trackKey);
    const h = (t ? withCatchy(a, t) : a)?.hook;
    return h && h.conf >= 0.5 ? h.start : null;
  },
  async sections(trackKey) {
    const a = await getAnalysis(await libraryDb(), trackKey);
    return a ? displaySections(a).map((s) => ({ label: s.label, start: s.start })) : null;
  },
  player() {
    const s = playerStore.get();
    return {
      current: s.track,
      position: s.position,
      duration: s.duration,
      playing: s.playing,
      upNext: comingUp(5),
      remote: s.sessionMode,
      listLabel: s.queue.label,
      shuffle: s.queue.shuffle,
    };
  },
  async playList(ids, o) {
    const asked = willAsk();
    const remote = playerStore.get().sessionMode;
    later(ids, o);
    await player.playAll(ids, o.shuffle, 'chat', { label: o.label, origin: o.origin });
    if (!remote) asTemp(ids, o);
    return { asked, remote };
  },
  async playOne(id) {
    // The queue holds a song once (D6 C): asking for the song that is playing starts it again instead of skipping it.
    tempWhenHere(null);
    const asked = willAsk();
    const remote = playerStore.get().sessionMode;
    if (remote) await player.playAll([id], false, 'chat'); // (on Remote: the session asks)
    else if (playerStore.get().queue.current === id && !playerStore.get().queue.ended) player.seek(0);
    else await player.playNowHere(id);
    return { asked, remote };
  },
  queue: (ids, next) => void player.addUpNext(ids, next),
  async replaceUpcoming(ids, o) {
    if (playerStore.get().sessionMode) return player.addUpNext(ids, false), { remote: true }; // (they join the remote queue)
    tempWhenHere(null);
    if (!player.replaceUpcoming(ids, o)) await player.playAll(ids, false, 'chat', o);
    asTemp(ids, o);
  },
  seek: (sec) => player.seek(sec),
  async radio(trackKey) {
    const asked = willAsk();
    const remote = playerStore.get().sessionMode;
    return { ...(await understanding.startRadio(trackKey)), asked, remote };
  },
  async control(a) {
    if (a === 'next') return player.next();
    if (a === 'previous') return player.prev();
    const playing = playerStore.get().playing;
    if ((a === 'pause' && playing) || (a === 'resume' && !playing)) await player.toggle();
  },
  snapshot: () => (playerStore.get().sessionMode ? null : player.snapshot()),
  // (changed on Local, and on Remote since: its own queue is set aside, the remote mix is not touched)
  restore: async (s) => (!s || playerStore.get().sessionMode ? false : player.restore(s as PlayerSnapshot)),
  panelOpen: (p) => panelOpen(p),
  setPanel(p, open) {
    if (p === 'lyrics') {
      // As the bar's lyrics button does outside Now Playing: Now Playing closes, the popover opens (and closes the cards).
      if (open) requestNowPlaying(false);
      lyricsUi.set(open);
    } else if (p === 'queue' || p === 'sound') {
      if (open) window.dispatchEvent(new CustomEvent(MENU_EVENT, { detail: { id: p } }));
      else if (panelOpen(p)) window.dispatchEvent(new CustomEvent(MENU_EVENT, { detail: { id: 'none' } }));
    } else if (p === 'nowPlaying') requestNowPlaying(open);
    else if (p === 'playlists') {
      // The list of playlists (not a playlist page left open), or back to Songs.
      if (open) playlistsView.close();
      window.dispatchEvent(new CustomEvent(TAB_EVENT, { detail: { tab: open ? 'playlists' : 'songs' } }));
    } else if (prefs.get().seekSections !== open) prefs.set({ seekSections: open });
  },
  closeAll() {
    lyricsUi.set(false);
    playlistsView.close();
    window.dispatchEvent(new CustomEvent(MENU_EVENT, { detail: { id: 'none' } }));
  },
  effect: () => ({ on: sound.get().on, preset: sound.get().preset }),
  setEffect(e) {
    // The panel's own calls: a tile = sound.preset(id); the power switch = on/off keeping the preset.
    if ('preset' in e) sound.preset(e.preset);
    else sound.set({ on: e.on, preset: sound.get().preset });
  },
  soundIsOthers() {
    return !!playerStore.get().ownerSound;
  },
  soundNow: () => sound.get(),
  tuneSound: (s) => sound.set(s),
  soundSnapshot: () => structuredClone(sound.get()),
  restoreSound: (s) => sound.set({ graph: undefined, ...(s as Sound) }), // (none was wired before: none after)
  muted: () => playerStore.get().muted,
  volume: () => playerStore.get().volume,
  setMuted: (m) => player.setMuted(m),
  openPlaylist(id, name) {
    // The app has a Playlists tab (M5-R4): show the playlist's own page there; older shells keep the Songs-tab filter.
    // M11 WP5: "folder:<id>" is a linked folder's playlist.
    if (id.startsWith('folder:')) return void (playlistsView.canOpen() && playlistsView.open({ kind: 'folder', id: id.slice(7) }));
    if (playlistsView.canOpen()) return void playlistsView.open({ kind: 'saved', id });
    window.dispatchEvent(new CustomEvent('jukebox:open-playlist', { detail: { id, name } }));
  },
  async savePlaylist(name, keys) {
    // The same songs as the list it is playing: that one becomes the playlist, not a second one beside it.
    const { current, recent } = tempPlaylists().get();
    const same = [current, ...recent].find((t) => t && t.kind === 'chat' && !t.savedAs && t.items.length === keys.length && keys.every((k) => t.items.includes(k)));
    const as = same ? await tempPlaylists().save(same.id, name) : null;
    if (as) return as;
    const p = await collections().createPlaylist(name, keys);
    return { id: p.id, name: p.name };
  },
  // M11 WP1: the same save as the Queue card's (each song once, first-played order; default "Queue, 19 Dec").
  async saveQueue(scope, name) {
    const { appSaveQueueDeps, saveQueueWith } = await import('@/collections/saveQueue');
    return saveQueueWith(await appSaveQueueDeps(), scope, name);
  },
  // M11 WP3: the saved filters, applied the way the preset keys apply them (the Songs screen listens).
  filterPresets: () => filterPresets().get().presets.map((p) => ({ id: p.id, name: p.name })),
  applyPreset(id) {
    const p = filterPresets().get().presets.find((x) => x.id === id);
    if (p) applyPreset(p);
  },
  log(tool, detail) {
    void libraryDb()
      .then((d) => d.add('events', { t: Date.now(), type: `chat:${tool}`, a: 'chat', b: detail.slice(0, 200) }))
      .catch(() => {});
  },
  trackId,
  now: () => Date.now(),
};

function panelOpen(p: ScreenPanel): boolean {
  if (typeof document === 'undefined') return false;
  switch (p) {
    case 'lyrics':
      return lyricsUi.get();
    case 'queue':
      return !!document.querySelector('section.pb-qcard:not(.pb-scard)');
    case 'sound':
      return !!document.querySelector('section.pb-scard');
    case 'nowPlaying':
      return !!document.querySelector('.px-np');
    case 'playlists':
      return document.querySelector('.va-tab[aria-current="true"]')?.textContent?.trim() === 'Playlists';
    case 'sections':
      return prefs.get().seekSections;
  }
}
