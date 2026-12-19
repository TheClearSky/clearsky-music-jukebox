import type { NowMessage } from './protocol';

/**
 * M12 WP3: the guest's Media Session. The guest hears the host through an <audio> element playing a WebRTC stream;
 * without Media Session data a phone shows no media controls for it (and on Android the media notification is also
 * what tells the system that this tab is playing something). From `jb.now`: title / artist / album / the small cover,
 * `playbackState`, and handlers that ask the host (when the host lets guests control) or else pause / play this device.
 * Kept apart from session.ts so the solo player's own Media Session (player.ts) can take over again when the session
 * ends or the guest's own music plays.
 */
export type GuestMediaActions = {
  play: () => void;
  pause: () => void;
  next: (() => void) | null;
  prev: (() => void) | null;
};

const has = () => typeof navigator !== 'undefined' && 'mediaSession' in navigator;

let lastKey = '';
export function updateGuestMediaSession(now: NowMessage | null, cover: string | null, actions: GuestMediaActions): void {
  if (!has()) return;
  const ms = navigator.mediaSession;
  const t = now?.track ?? null;
  const key = t ? `${t.id}|${t.title}|${t.artist}|${t.album ?? ''}|${cover ? cover.length : 0}` : 'none';
  if (key !== lastKey) {
    lastKey = key;
    try {
      ms.metadata = t
        ? new MediaMetadata({ title: t.title, artist: t.artist, album: t.album ?? `Listening with ${now?.host ?? 'the host'}`, artwork: cover ? [{ src: cover, sizes: '112x112', type: 'image/jpeg' }] : [] })
        : new MediaMetadata({ title: 'Listen together', artist: now?.host ?? '' });
    } catch {
      // MediaMetadata missing: the controls stay generic
    }
  }
  try {
    ms.playbackState = now?.playing ? 'playing' : 'paused';
  } catch {
    // older browsers: no playbackState
  }
  const set = (a: MediaSessionAction, h: (() => void) | null) => {
    try {
      ms.setActionHandler(a, h);
    } catch {
      // an action this browser does not know
    }
  };
  set('play', actions.play);
  set('pause', actions.pause);
  set('nexttrack', actions.next);
  set('previoustrack', actions.prev);
  // A live stream cannot be seeked from this device's controls.
  set('seekto', null);
  set('seekbackward', null);
  set('seekforward', null);
}

/** The session is over (or the guest's own music plays): forget ours. The solo player sets its own again. */
export function clearGuestMediaSession(): void {
  if (!has()) return;
  lastKey = '';
  const ms = navigator.mediaSession;
  try {
    ms.metadata = null;
    ms.playbackState = 'none';
    for (const a of ['play', 'pause', 'nexttrack', 'previoustrack'] as MediaSessionAction[]) ms.setActionHandler(a, null);
  } catch {
    // ignore
  }
}

/* ---------------- the anchor element (Android Chrome background audio) ---------------- */

/**
 * Why: Chrome treats an <audio> playing a MediaStream (`srcObject`, our WebRTC stream) as a "one-shot" player
 * (Chromium web_media_player_ms.cc: MediaContentType::kOneShot), and MediaSessionImpl says one-shot players are "not
 * related to media control UIs": no media notification and no lock-screen controls, whatever Media Session data is set
 * (Chromium bug 1181214, WontFix). On Android that notification's foreground service is what keeps Chrome running once
 * it is minimised or the screen locks; without it the process is frozen, the audio stops and the direct path times out.
 * An element with a REAL `src` (a normal player, playing more than 5 s) gets the notification. So the guest also plays
 * a looping, practically silent WAV (dither at about -84 dBFS, unmuted: a muted / volume-0 player does not count) while
 * the session's stream plays. It carries nothing; the music still comes through the stream element.
 * Needs a real phone to confirm (see M12 WP3).
 */
let anchorUrl: string | null = null;
function silentWav(seconds = 10, rate = 8000): Blob {
  const n = seconds * rate;
  const buf = new ArrayBuffer(44 + n * 2);
  const v = new DataView(buf);
  const w = (o: number, s: string) => [...s].forEach((c, i) => v.setUint8(o + i, c.charCodeAt(0)));
  w(0, 'RIFF');
  v.setUint32(4, 36 + n * 2, true);
  w(8, 'WAVEfmt ');
  v.setUint32(16, 16, true);
  v.setUint16(20, 1, true); // PCM
  v.setUint16(22, 1, true); // mono
  v.setUint32(24, rate, true);
  v.setUint32(28, rate * 2, true);
  v.setUint16(32, 2, true);
  v.setUint16(34, 16, true);
  w(36, 'data');
  v.setUint32(40, n * 2, true);
  let x = 1;
  for (let i = 0; i < n; i++) {
    x = (Math.imul(x, 1103515245) + 12345) >>> 0;
    v.setInt16(44 + i * 2, ((x >>> 16) % 5) - 2, true); // -2..2 of 32767: inaudible, not digital silence
  }
  return new Blob([buf], { type: 'audio/wav' });
}

export type Anchor = { el: HTMLAudioElement; play: () => Promise<boolean>; pause: () => void; stop: () => void };

export function createAnchor(log: (event: string, data?: Record<string, unknown>) => void): Anchor | null {
  if (typeof Audio === 'undefined' || typeof URL === 'undefined' || !URL.createObjectURL) return null;
  anchorUrl ??= URL.createObjectURL(silentWav());
  const el = new Audio();
  el.loop = true;
  el.preload = 'auto';
  el.src = anchorUrl;
  el.volume = 1;
  // Only real changes (a looping element fires 'playing' again at every loop).
  let wasPlaying = false;
  el.addEventListener('playing', () => !wasPlaying && ((wasPlaying = true), log('anchor playing')));
  el.addEventListener('pause', () => wasPlaying && ((wasPlaying = false), log('anchor paused')));
  return {
    el,
    play: () =>
      el.paused
        ? el.play().then(
            () => true,
            (e: unknown) => (log('anchor play refused', { error: e instanceof Error ? e.name : String(e) }), false),
          )
        : Promise.resolve(true),
    pause: () => el.pause(),
    stop() {
      el.pause();
      el.removeAttribute('src');
      el.load();
    },
  };
}

/** The phone's progress line follows the host's song, not the anchor's 10 s loop. */
export function setGuestPosition(now: NowMessage | null, position: number): void {
  if (!has() || !now?.track) return;
  const d = now.track.durationSec;
  if (!(d > 0)) return;
  try {
    navigator.mediaSession.setPositionState({ duration: d, position: Math.max(0, Math.min(position, d)), playbackRate: now.playing ? now.rate || 1 : 1 });
  } catch {
    // a position a hair past the end
  }
}
