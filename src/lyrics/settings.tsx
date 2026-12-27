import { fold } from '@/ui/motion';
import { useState } from 'react';
import { useModelStatus } from '@/models/manager';
import { formatBytes } from '@/models/registry';
import { prefs, usePrefs } from '@/prefs/prefs';
import { deleteWhisper, whisperDownloaded, whisperSupport } from './whisper/client';
import { WHISPER } from './whisper/model';

/**
 * Settings switch "Make lyrics with an AI model" (M4 WP3, Q3 standing rule): the hint says the real download size
 * before anything downloads; nothing downloads when the switch turns on (only at the first "Transcribe this song");
 * turning it off offers to delete the downloaded model. Same markup as the panel's other switches.
 */
export function LyricsModelSwitch() {
  const p = usePrefs();
  const st = useModelStatus(WHISPER.id);
  const [offer, setOffer] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const support = whisperSupport();
  const size = formatBytes(st.total);
  const hint = `Whisper writes the words of a song that has none, on this PC’s graphics chip (WebGPU). ${size} download the first time you press “Transcribe this song”; nothing downloads while this is off. Often wrong on sung words.${
    st.state === 'ready' ? ` Downloaded (${size}).` : ''
  }${!support.ok && support.reason ? ` On this device: ${support.reason}.` : ''}`;
  const change = (v: boolean) => {
    prefs.set({ lyricsModel: v });
    if (v) setOffer(null);
    else void whisperDownloaded().then((b) => b > 0 && setOffer(b));
  };
  return (
    <>
      <label className="px-pref">
        <span className="min-w-0 flex-1">
          <span className="block text-sm text-paper">Make lyrics with an AI model</span>
          <span className="block text-xs leading-snug text-lilac">{hint}</span>
        </span>
        <input type="checkbox" role="switch" checked={p.lyricsModel} onChange={(e) => change(e.target.checked)} className="px-switch" />
      </label>
      {offer !== null && !p.lyricsModel && (
        <div ref={fold} className="flex flex-wrap items-center gap-2 pb-2 text-xs text-lilac" role="group" aria-label="Downloaded lyrics model">
          <span className="text-paper">Delete the downloaded Whisper model ({formatBytes(offer)})?</span>
          <button type="button" disabled={busy} className="px-pill !px-3 !py-1 text-xs" onClick={() => (setBusy(true), void deleteWhisper().finally(() => (setBusy(false), setOffer(null))))}>
            {busy ? 'Deleting…' : 'Delete'}
          </button>
          <button type="button" className="px-pill !px-3 !py-1 text-xs" onClick={() => setOffer(null)}>
            Keep
          </button>
        </div>
      )}
    </>
  );
}
