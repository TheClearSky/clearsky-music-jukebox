import { Disclosure } from '@/ui/Disclosure';
import { fold } from '@/ui/motion';
import { useEffect, useState } from 'react';
import { localKey } from '@/library/localKey';
import { library, libraryStore } from '@/library/store';
import { toast } from '@/proto/kit';
import { readLatencyMs, writeLatencyMs } from '../../bytes/flag';
import { QUALITIES, QUALITY_WORDS } from '../../light/level';
import { lightStore, useLight } from '../../light/store';
import type { AddAsk } from '../../library/attach';
import { SHARE_WHY } from '../../library/shareFlow';
import { useSessionLib } from '../../sessionLib';
import { POPOVER_EVENT } from '@/proto/menuSkin';
import { Avatar } from '../parts';
import { mb } from './seed';
import { openSession } from './shell';
import '../remote.css';
import './session.css';

/**
 * M13 WP-H: the session library in the Listen together popover, in the popover's own pieces: the way to the session's
 * songs and to sharing, the cards of members who ask about this device's library (Q10 B), one line for the data used
 * (Q7 B: no limits), and this device's own timing correction under a fold.
 */
export default function SessionSection() {
  const lib = useSessionLib();
  if (!lib) return null;
  const n = lib.list().total;
  const closePopover = () => window.dispatchEvent(new CustomEvent(POPOVER_EVENT, { detail: { id: 'session-page' } }));
  return (
    <>
      {(lib.wholeRequests().length > 0 || lib.addAsks().length > 0) && (
        <div className="tg-reqs" aria-label="Requests about your library">
          {lib.wholeRequests().map((r) => (
            <div ref={fold} key={r.from} className="tg-req" role="group" aria-label={`${r.name} asks to search your whole library`}>
              <Avatar id={r.from} name={r.name} size={30} />
              <p className="tg-req-t">
                <b>{r.name}</b> wants to search your <b>whole library</b>
                <small>They see the title, artist and length of what matches, nothing else. A song is shared only when you say so.</small>
              </p>
              <div className="tg-req-k">
                <button type="button" className="tg-btn is-main" onClick={() => lib.answerWhole(r.from, true)}>
                  Allow for this session
                </button>
                <button type="button" className="tg-btn" onClick={() => lib.answerWhole(r.from, false)}>
                  Not now
                </button>
              </div>
            </div>
          ))}
          {lib.addAsks().map((a) => (
            <AddCard key={`${a.from}:${a.key}`} a={a} />
          ))}
        </div>
      )}
      <button type="button" className="tg-btn is-main tg-wide" onClick={() => (closePopover(), openSession())}>
        Open the remote mix · {n === 1 ? '1 song' : `${n} songs`}
      </button>
    </>
  );
}

/** The quieter part, at the popover's foot: who may search this library, the data used, this device's timing. */
export function SessionFoot() {
  const lib = useSessionLib();
  if (!lib) return null;
  return (
    <>
      {lib.wholeAnswers().map((a) => (
        <p key={a.from} className="tg-note">
          {a.name || 'Someone'} {a.ok ? 'may search your whole library.' : 'may not search your whole library.'}{' '}
          <button type="button" className="tg-link-btn" onClick={() => lib.answerWhole(a.from, !a.ok)}>
            {a.ok ? 'Stop' : 'Allow it'}
          </button>
        </p>
      ))}
      <DataUsed />
      <SoundQuality />
      <Timing />
    </>
  );
}

/** "May I add this one?": a tap shares it (so a folder that waits for its permission can ask now). */
function AddCard({ a }: { a: AddAsk }) {
  const lib = useSessionLib();
  const [busy, setBusy] = useState(false);
  const share = async () => {
    if (!lib) return;
    setBusy(true);
    const t = libraryStore.get().tracks.find((x) => x.trackKey === localKey(a.key) && !x.unplayable);
    if (t && libraryStore.get().folders.find((f) => f.id === t.folderId)?.access === 'prompt') await library.reconnect(t.folderId).catch(() => false);
    const r = await lib.answerAdd(a, true);
    const why = r?.refused[0];
    toast(why ? `“${a.title}”: ${SHARE_WHY[why.why]}` : r ? `“${a.title}” is in the remote mix` : `“${a.title}” is not in your library any more`);
  };
  return (
    <div ref={fold} className="tg-req" role="group" aria-label={`${a.name} asks for ${a.title}`}>
      <Avatar id={a.from} name={a.name} size={30} />
      <p className="tg-req-t">
        <b>{a.name}</b> asks for <b>“{a.title}”</b> from your library
        <small>Sharing it puts it in the remote mix, where everyone can play it and keep a copy.</small>
      </p>
      <div className="tg-req-k">
        <button type="button" className="tg-btn is-main" disabled={busy} onClick={() => void share()}>
          {busy ? 'Sharing…' : 'Share it'}
        </button>
        <button type="button" className="tg-btn" disabled={busy} onClick={() => void lib?.answerAdd(a, false)}>
          Not now
        </button>
      </div>
    </div>
  );
}

/** What this device takes of the others' songs: as they are, or lighter on a slow connection (light/). */
function SoundQuality() {
  const { quality } = useLight();
  return (
    <Disclosure title="Sound quality in sessions" className="tg-more ss-quality">
      <div className="tg-pp-presets" role="group" aria-label="Sound quality in sessions">
        {QUALITIES.map((q) => (
          <button key={q} type="button" className="tg-pp-preset" aria-pressed={quality === q} onClick={() => lightStore.choose(q)}>
            {QUALITY_WORDS[q].name}
          </button>
        ))}
      </div>
      <p className="tg-note">{QUALITY_WORDS[quality].hint} For songs from other devices, from the next song on.</p>
    </Disclosure>
  );
}

function DataUsed() {
  const lib = useSessionLib();
  const { playing } = useLight();
  const [, tick] = useState(0);
  useEffect(() => {
    const t = setInterval(() => tick((x) => x + 1), 2000);
    return () => clearInterval(t);
  }, []);
  const d = lib?.traffic();
  return d ? (
    <p className="tg-note">
      Song data this session: {mb(d.in)} in · {mb(d.out)} out{playing ? ' · Lighter sound' : ''}
    </p>
  ) : null;
}

/** This device's speaker is late (Bluetooth): play that much earlier. The same slider as the volume above it. */
function Timing() {
  const [ms, setMs] = useState(readLatencyMs);
  const set = (v: number) => (setMs(v), writeLatencyMs(v));
  return (
    <Disclosure title="Timing on this device" className="tg-more ss-time">
      <p className="tg-note">If this device sounds later than the others (a Bluetooth speaker does), move this right until they match. It is kept on this device.</p>
      <label className="tg-vol ss-timing">
        <input type="range" min={-200} max={600} step={10} value={ms} onChange={(e) => set(Number(e.target.value))} aria-label="Play earlier on this device" aria-valuetext={timingWords(ms)} style={{ ['--pct' as string]: `${((ms + 200) / 800) * 100}%` }} className="tg-seek" />
      </label>
      <p className="tg-note">
        {timingWords(ms)}{' '}
        {ms !== 0 && (
          <button type="button" className="tg-link-btn" onClick={() => set(0)}>
            Back to 0
          </button>
        )}
      </p>
    </Disclosure>
  );
}
const timingWords = (ms: number) => (ms === 0 ? 'No correction' : `Plays ${Math.abs(ms)} ms ${ms > 0 ? 'earlier' : 'later'}`);
