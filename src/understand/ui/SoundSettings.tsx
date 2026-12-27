import { fold } from '@/ui/motion';
import { useState } from 'react';
import { useLibrary } from '@/library/store';
import { models, useModelStatus } from '@/models/manager';
import { bytesOf, CLAP_AUDIO, CLAP_TEXT, formatBytes, getModel } from '@/models/registry';
import { prefs, usePrefs, type Prefs } from '@/prefs/prefs';
import { useClapQueue } from '../clap/clapService';
import { useSignalQueue } from '../signalService';
import { useSoundIndex } from '../soundIndex';
import './sound.css';

/**
 * M5 Settings, "Recommendations": the three switches, made real. Same look as every other switch (px-pref /
 * px-switch). The model switches follow the standing rule: turning one on first shows what downloads and how big;
 * nothing downloads until "Download" is pressed; turning it off offers to delete the files.
 */
type ModelPref = 'clapAudio' | 'clapText';

function Switch({ label, hint, value, onChange, children }: { label: string; hint: string; value: boolean; onChange: (v: boolean) => void; children?: React.ReactNode }) {
  return (
    <div className="snd-set">
      <label className="px-pref">
        <span className="min-w-0 flex-1">
          <span className="block text-sm text-paper">{label}</span>
          <span className="snd-hint block text-xs leading-snug">{hint}</span>
        </span>
        <input type="checkbox" role="switch" checked={value} onChange={(e) => onChange(e.target.checked)} className="px-switch" />
      </label>
      {children}
    </div>
  );
}

function Bar({ value, label }: { value: number; label: string }) {
  return (
    <div className="snd-bar" role="progressbar" aria-label={label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(value * 100)}>
      <span style={{ width: `${Math.max(2, Math.min(100, value * 100))}%` }} />
    </div>
  );
}

function usePlayableCount(): number {
  const lib = useLibrary();
  let n = 0;
  const seen = new Set<string>();
  for (const t of lib.tracks) if (!t.unplayable && !seen.has(t.trackKey)) (seen.add(t.trackKey), n++);
  return n;
}

function Coverage({ done, total, running, what }: { done: number; total: number; running: boolean; what: string }) {
  if (!total) return null;
  return (
    <p className="snd-note" aria-live="polite">
      {done >= total ? `All ${total} songs ${what}.` : `${done} of ${total} songs ${what}${running ? ' · working in the background' : ' · waits for the music folder (play a song or press Reconnect)'}.`}
    </p>
  );
}

/** The models a switch needs, and which other switches must come on with it. */
const NEEDS: Record<ModelPref, { models: string[]; also: Partial<Prefs> }> = {
  clapAudio: { models: [CLAP_AUDIO.id], also: {} },
  clapText: { models: [CLAP_TEXT.id, CLAP_AUDIO.id], also: { clapAudio: true } },
};

function ModelSwitch({ pref, label, hint }: { pref: ModelPref; label: string; hint: string }) {
  const p = usePrefs();
  const on = p[pref];
  const own = pref === 'clapAudio' ? CLAP_AUDIO.id : CLAP_TEXT.id;
  const audio = useModelStatus(CLAP_AUDIO.id);
  const text = useModelStatus(CLAP_TEXT.id);
  const st = (id: string) => (id === CLAP_AUDIO.id ? audio : text);
  const need = NEEDS[pref].models;
  const missing = need.filter((id) => st(id).state !== 'ready');
  const missingBytes = models().progress(missing).missing;
  const ownMissing = missing.reduce((n, id) => n + bytesOf(getModel(id)?.files ?? []), 0);
  const downloading = need.some((id) => st(id).state === 'downloading');
  const error = need.map((id) => st(id).error).find(Boolean) ?? null;
  const [ask, setAsk] = useState(false);
  const [offerDelete, setOfferDelete] = useState<string[] | null>(null);
  // What this download covers, fixed when it starts (a model that finishes stays counted in the bar).
  const [dl, setDl] = useState<string[]>([]);

  const download = async () => {
    setAsk(false);
    prefs.set({ [pref]: true, ...NEEDS[pref].also });
    setDl(need.filter((id) => models().status(id).state !== 'ready'));
    for (const id of need) if (models().status(id).state !== 'ready') if (!(await models().download(id))) return;
  };
  const turnOn = () => (missing.length ? setAsk(true) : prefs.set({ [pref]: true, ...NEEDS[pref].also }));
  const turnOff = () => {
    setAsk(false);
    for (const id of need) models().cancel(id);
    // Search by description needs the sound model's vectors: it goes off with it.
    const patch: Partial<Prefs> = pref === 'clapAudio' ? { clapAudio: false, clapText: false } : { clapText: false };
    prefs.set(patch);
    const mine = pref === 'clapAudio' ? [CLAP_AUDIO.id, CLAP_TEXT.id] : [CLAP_TEXT.id];
    const here = mine.filter((id) => st(id).loaded > 0);
    if (here.length) setOfferDelete(here);
  };
  const delBytes = offerDelete ? models().freeable(offerDelete) : 0;
  const names = (ids: string[]) => ids.map((id) => getModel(id)?.name ?? id).join(' and ');
  const { got, total } = models().progress(dl.length ? dl : need);
  const spec = getModel(own)!;

  return (
    <Switch label={label} hint={`${hint} About ${formatBytes(bytesOf(spec.files))}, downloaded only when you turn it on.`} value={on || ask} onChange={(v) => (v ? turnOn() : on ? turnOff() : setAsk(false))}>
      {ask && (
        <div ref={fold} className="snd-box" role="group" aria-label={`Download ${spec.name}`}>
          <p>
            Downloads <b>{formatBytes(missingBytes)}</b>: {names(missing)}
            {missingBytes > ownMissing ? ', with the model engine from this site' : ''}. From huggingface.co, licence {spec.licence}. It stays in this browser and
            works offline after.
          </p>
          {spec.licenceNote && <p className="snd-fine">{spec.licenceNote}</p>}
          <div className="snd-btns">
            <button type="button" className="px-pill is-gold" onClick={() => void download()} autoFocus>
              Download {formatBytes(missingBytes)}
            </button>
            <button type="button" className="px-pill" onClick={() => setAsk(false)}>
              Not now
            </button>
          </div>
        </div>
      )}
      {on && downloading && (
        <div ref={fold} className="snd-box">
          <p>
            Downloading {formatBytes(got)} of {formatBytes(total)}
          </p>
          <Bar value={total ? got / total : 0} label={`Downloading ${spec.name}`} />
          <div className="snd-btns">
            <button type="button" className="px-pill" onClick={turnOff}>
              Cancel
            </button>
          </div>
        </div>
      )}
      {on && !downloading && missing.length > 0 && (
        <div ref={fold} className="snd-box" role="status">
          <p>{error ? `The download stopped: ${error}` : `${names(missing)} not downloaded yet.`}</p>
          <div className="snd-btns">
            <button type="button" className="px-pill is-gold" onClick={() => void download()}>
              {error ? 'Try again' : `Download ${formatBytes(missingBytes)}`}
            </button>
            <button type="button" className="px-pill" onClick={turnOff}>
              Turn off
            </button>
          </div>
        </div>
      )}
      {offerDelete && !on && (
        <div ref={fold} className="snd-box" role="group" aria-label="Delete the downloaded model">
          <p>
            Delete {names(offerDelete)} ({formatBytes(delBytes)}) from this browser? Keep {offerDelete.length > 1 ? 'them' : 'it'} to turn this back on without downloading again.
          </p>
          <div className="snd-btns">
            <button type="button" className="px-pill" onClick={() => void (async () => {
                // One after the other: the second sees the first gone and frees the engine they shared.
                for (const id of offerDelete) await models().remove(id);
                setOfferDelete(null);
              })()} autoFocus>
              Delete {formatBytes(delBytes)}
            </button>
            <button type="button" className="px-pill" onClick={() => setOfferDelete(null)}>
              Keep
            </button>
          </div>
        </div>
      )}
    </Switch>
  );
}

export function SoundSettings() {
  const p = usePrefs();
  const total = usePlayableCount();
  const ix = useSoundIndex();
  const sq = useSignalQueue();
  const cq = useClapQueue();
  const audioReady = useModelStatus(CLAP_AUDIO.id).state === 'ready';
  return (
    <>
      <Switch
        label="Sound analysis (signal maths)"
        hint="Tempo, loudness, brightness and timbre measured from the audio, on this device. Powers More like this and Song radio. No download."
        value={p.signalMaths}
        onChange={(v) => prefs.set({ signalMaths: v })}
      >
        {p.signalMaths && <Coverage done={Math.min(ix.profiles.size, total)} total={total} running={sq.running && sq.pending + (sq.current ? 1 : 0) > 0} what="measured" />}
      </Switch>
      <ModelSwitch pref="clapAudio" label="Listen with an AI model (CLAP audio)" hint="Hears how songs sound (mood, instruments, voice) to find songs that sound alike." />
      {p.clapAudio && audioReady && <Coverage done={Math.min(ix.vecs.size, total)} total={total} running={cq.running && cq.pending + (cq.current ? 1 : 0) > 0} what="listened to" />}
      <ModelSwitch pref="clapText" label="Search by description (CLAP text)" hint="Type “rainy night piano” in the search to find songs that sound like it. Needs the sound model too." />
    </>
  );
}
