import { useEffect, useMemo, useState } from 'react';
import { useLibrary } from '@/library/store';
import { player, useOwnQueue } from '@/player/player';
import { restOfQueue } from '@/player/queue';
import { listeningSession, sessionRules, useListeningSession } from '@/player/session';
import { I, toast } from '@/proto/kit';
import { MenuList, PopMenu, usePopup } from '@/proto/phone/PhoneMenu';
import { collections, useCollections } from './collections';
import { playlistsView } from './playlistsView';
import { appSaveQueueDeps, queueSaveCounts, queueSaveName, saveQueueWith, type SaveScope } from './saveQueue';
import './queueSave.css';

/**
 * M11 WP1 + M11a in the Queue card: "Save queue as playlist" with its choice (Rest of the queue / Everything this
 * listening session), "Clear queue" and "Start new session". Built from the existing paper pieces (the ⋯ menu's
 * PopMenu + MenuList, the paper card's ink). Every action answers with a toast + Undo, never a modal.
 *
 * Placement (picker round m11r2, ids FROZEN): APP_QUEUE_SAVE is the app's default, one switch.
 *   menu  a · Save, Clear and ⋯ in the card's header: both act at once; ⋯ holds what Save keeps / New session
 *   strip b · A strip pinned under the list: the two choices as a paper switch, Save, then Clear queue · Start new session
 *   slip  c · A session slip at the top of the list: "Listening since 21:04 · 7 played", two direct save keys, two links
 */
export type QueueSaveLook = 'menu' | 'strip' | 'slip';
export const APP_QUEUE_SAVE: QueueSaveLook = 'menu';

const CHOICE_KEY = 'clearsky-music-jukebox-queue-save-v1';
const readChoice = (): SaveScope => {
  try {
    return localStorage.getItem(CHOICE_KEY) === 'session' ? 'session' : 'rest';
  } catch {
    return 'rest';
  }
};

const songs = (n: number) => (n === 1 ? '1 song' : `${n} songs`);
/** "21:04" today, "18 Dec, 21:04" on another day. */
export function sinceLabel(t: number, now = Date.now()): string {
  const d = new Date(t);
  const time = new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit' }).format(d);
  return new Date(now).toDateString() === d.toDateString() ? time : `${new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'short' }).format(d)}, ${time}`;
}

/* ---------------- actions (shared by every look and the tests' browser check) ---------------- */

let saving = false;
/** Save now under the default name; a toast with Undo (deletes it again). `onOpen`: also open it (the picker's boards). */
export async function saveQueueNow(scope: SaveScope, onOpen?: () => void): Promise<void> {
  if (saving) return; // (a double click is one save)
  saving = true;
  try {
    const saved = await saveQueueWith(await appSaveQueueDeps(), scope);
    if (!saved) return void toast('Nothing in the queue to save yet');
    const open = () => playlistsView.open({ kind: 'saved', id: saved.id });
    if (saved.already) return void toast(`Already saved as “${saved.name}”`, playlistsView.canOpen() ? { label: 'Open', run: open } : undefined);
    if (onOpen && playlistsView.canOpen()) (open(), onOpen());
    toast(`Saved “${saved.name}” in Playlists · ${songs(saved.count)}`, {
      label: 'Undo',
      run: () => {
        const v = playlistsView.get().open;
        if (v?.kind === 'saved' && v.id === saved.id) playlistsView.close();
        void collections().deletePlaylist(saved.id);
      },
    });
  } catch (e) {
    toast(e instanceof Error ? e.message : String(e));
  } finally {
    saving = false;
  }
}

/** "Clear queue": the playing song keeps playing, everything after it goes, and (sessionRules.clearStartsNew) a new
 * listening session begins. One Undo puts both back. */
export function clearQueueNow(): void {
  const before = player.clearQueue();
  const session = sessionRules.clearStartsNew ? listeningSession.startNew() : undefined;
  const text = before ? (session !== undefined ? 'Queue cleared · new session' : 'Queue cleared') : session !== undefined ? 'Queue already empty · new session' : 'The queue is already empty';
  toast(text, {
    label: 'Undo',
    run: () => {
      if (before && !player.undoClear(before)) toast('Another song is playing now: the queue stays cleared');
      if (session !== undefined) listeningSession.restore(session);
    },
  });
}

/** "Start new session": the queue stays as it is; songs played from now on make up the session. */
export function startNewSessionNow(): void {
  const before = listeningSession.startNew();
  toast('New listening session started', { label: 'Undo', run: () => listeningSession.restore(before) });
}

/* ---------------- state for the looks ---------------- */

function useQueueSave() {
  const q = useOwnQueue();
  const lib = useLibrary();
  const s = useListeningSession();
  const { playlists } = useCollections();
  const [choice, setChoiceRaw] = useState<SaveScope>(readChoice);
  const [counts, setCounts] = useState<{ rest: number; session: number; played: number } | null>(null);
  useEffect(() => {
    let live = true;
    void appSaveQueueDeps()
      .then(queueSaveCounts)
      .then((c) => live && setCounts(c))
      .catch(() => {});
    return () => void (live = false);
  }, [q, lib.tracks, s]);
  const setChoice = (c: SaveScope) => {
    setChoiceRaw(c);
    try {
      localStorage.setItem(CHOICE_KEY, c);
    } catch {
      // kept for this visit only
    }
  };
  const name = useMemo(() => queueSaveName(new Date(), new Set(playlists.map((p) => p.name))), [playlists]);
  const since = s ? sinceLabel(s.startedAt) : null;
  return { choice, setChoice, counts, name, since, canSave: (counts?.rest ?? 0) > 0 || (counts?.session ?? 0) > 0 };
}

const restHint = 'The playing song and everything after it';
const sessionHint = (since: string | null, played: number) => (since ? `${played} played since ${since} + the rest` : 'Nothing played yet this session');

/** The two choices as radio rows (menu look) */
function ChoiceRows({ st }: { st: ReturnType<typeof useQueueSave> }) {
  const row = (id: SaveScope, label: string, hint: string, n: number | undefined) => (
    <button key={id} type="button" role="menuitemradio" aria-checked={st.choice === id} className="ph-mi qs-mi" onClick={() => st.setChoice(id)}>
      <span className={`qs-radio ${st.choice === id ? 'is-on' : ''}`} aria-hidden />
      <span className="ph-mi-t">
        {label}
        <small>{hint}</small>
      </span>
      <span className="qs-n">{n ?? '…'}</span>
    </button>
  );
  return (
    <>
      {row('rest', 'Rest of the queue', restHint, st.counts?.rest)}
      {row('session', 'Everything this session', sessionHint(st.since, st.counts?.played ?? 0), st.counts?.session)}
    </>
  );
}

/* ---------------- a · menu: Save, Clear, ⋯ in the header ---------------- */

/** Save and Clear act at once (each with Undo); what Save keeps is chosen in the three dots. */
export function QueueSaveHeader() {
  const st = useQueueSave();
  const left = useOwnQueue();
  const more = usePopup();
  const n = st.counts?.[st.choice];
  const what = st.choice === 'rest' ? 'the rest of the queue' : 'everything this session';
  return (
    <span className="qs-keys">
      <button type="button" className="qs-key" disabled={!n} title={`Save ${what} as a playlist${n ? ` (${songs(n)})` : ''}`} onClick={() => void saveQueueNow(st.choice)}>
        <SaveIcon /> Save
      </button>
      <button type="button" className="qs-key" disabled={restOfQueue(left).length < 2} title="Clear the queue; the playing song goes on" onClick={clearQueueNow}>
        Clear
      </button>
      <button ref={more.btn} type="button" className="qs-key is-icon" aria-haspopup="menu" aria-expanded={more.open} aria-label="More: what Save keeps, start new session" onClick={() => more.setOpen((v) => !v)}>
        <I.more size={18} />
      </button>
      {more.open && (
        <PopMenu p={more} dir="down" label="Queue" className="qs-pop">
          <p className="ph-paper-h">Save keeps</p>
          <ChoiceRows st={st} />
          <p className="ph-paper-h">Listening session</p>
          <MenuList
            close={more.close}
            items={[
              { id: 'new', label: 'Start new session', hint: st.since ? `This one: since ${st.since} · ${st.counts?.played ?? 0} played` : 'Nothing played yet', icon: <NewIcon />, run: startNewSessionNow },
            ]}
          />
        </PopMenu>
      )}
    </span>
  );
}

/* ---------------- b · strip: pinned under the list ---------------- */

export function QueueSaveStrip({ onClose }: { onClose: () => void }) {
  const st = useQueueSave();
  const n = st.counts?.[st.choice];
  const opt = (id: SaveScope, label: string, k: number | undefined) => (
    <button type="button" role="radio" aria-checked={st.choice === id} className={`qs-seg ${st.choice === id ? 'is-on' : ''}`} onClick={() => st.setChoice(id)}>
      {label} <span className="qs-n">{k ?? '…'}</span>
    </button>
  );
  return (
    <div className="qs-strip">
      <div className="qs-strip-row">
        <span role="radiogroup" aria-label="What to save" className="qs-segs">
          {opt('rest', 'Rest of queue', st.counts?.rest)}
          {opt('session', 'This session', st.counts?.session)}
        </span>
        <button type="button" className="qs-key is-ink" disabled={!n} onClick={() => void saveQueueNow(st.choice, onClose)}>
          <SaveIcon /> Save as playlist
        </button>
      </div>
      <p className="qs-strip-foot">
        <span>{st.since ? `Session since ${st.since}` : 'No session yet'}</span>
        <button type="button" className="qs-link" onClick={clearQueueNow}>
          Clear queue
        </button>
        <button type="button" className="qs-link" onClick={startNewSessionNow}>
          Start new session
        </button>
      </p>
    </div>
  );
}

/* ---------------- c · slip: the session at the top of the list ---------------- */

export function QueueSaveSlip({ onClose }: { onClose: () => void }) {
  const st = useQueueSave();
  return (
    <div className="qs-slip">
      <p className="qs-slip-h">
        <b>Listening session</b>
        <span>{st.since ? `since ${st.since} · ${songs(st.counts?.played ?? 0)} played` : 'nothing played yet'}</span>
      </p>
      <div className="qs-slip-keys">
        <button type="button" className="qs-key" disabled={!st.counts?.rest} onClick={() => void saveQueueNow('rest', onClose)}>
          <SaveIcon /> Save rest of queue{st.counts ? ` · ${st.counts.rest}` : ''}
        </button>
        <button type="button" className="qs-key" disabled={!st.counts?.session} onClick={() => void saveQueueNow('session', onClose)}>
          <SaveIcon /> Save whole session{st.counts ? ` · ${st.counts.session}` : ''}
        </button>
      </div>
      <p className="qs-slip-foot">
        <button type="button" className="qs-link" onClick={clearQueueNow}>
          Clear queue
        </button>
        <button type="button" className="qs-link" onClick={startNewSessionNow}>
          Start new session
        </button>
      </p>
    </div>
  );
}

function SaveIcon() {
  return (
    <svg width={15} height={15} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.9} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d="M6 3.5h12v17l-6-4-6 4z" />
    </svg>
  );
}
function NewIcon() {
  return (
    <svg width={18} height={18} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" aria-hidden>
      <path d="M12 5v14M5 12h14" />
    </svg>
  );
}
