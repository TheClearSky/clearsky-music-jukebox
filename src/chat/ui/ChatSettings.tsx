import { fold } from '@/ui/motion';
import { useEffect, useState, useSyncExternalStore } from 'react';
import { models, useModelStatus } from '@/models/manager';
import { formatBytes, ONNX_RUNTIME } from '@/models/registry';
import { prefs, usePrefs } from '@/prefs/prefs';
import { ACTION_NAME, policy } from '../gate';
import { chatModelSupport, onGpuKnown, releaseModel } from '../llm';
import { CHAT_MODEL } from '../model';
import '@/understand/ui/sound.css';

/**
 * M8 WP4 Settings, "Ask the jukebox". Standing rule (DECISIONS Q3/Q4): the switch says the download size before it is
 * turned on; turning it on shows the chat (typed commands and simple requests work at once) and OFFERS the model, which
 * downloads only when "Download" is pressed (progress, Cancel); turning it off offers to delete the files.
 */
export function ChatSettings() {
  const p = usePrefs();
  const st = useModelStatus(CHAT_MODEL.id);
  const pol = useSyncExternalStore(policy().subscribe, policy().get);
  const [, rerender] = useState(0);
  useEffect(() => onGpuKnown(() => rerender((n) => n + 1)), []);
  const sup = chatModelSupport();
  const [offerDelete, setOfferDelete] = useState(false);
  const [notNow, setNotNow] = useState(false);
  const { missing, got, total } = models().progress([CHAT_MODEL.id]);
  const size = formatBytes(models().sizeOf(CHAT_MODEL.id));
  const ready = st.state === 'ready';
  const downloading = st.state === 'downloading';

  const change = (on: boolean) => {
    prefs.set({ chat: on });
    if (on) return setOfferDelete(false), setNotNow(false);
    models().cancel(CHAT_MODEL.id);
    releaseModel();
    if (st.loaded > 0) setOfferDelete(true);
  };
  const always = [...pol.always].map((t) => ACTION_NAME[t] ?? t);

  return (
    <div className="snd-set">
      <label className="px-pref">
        <span className="min-w-0 flex-1">
          <span className="block text-sm text-paper">Chat</span>
          <span className="snd-hint block text-xs leading-snug">
            Ask for music in words (English or Hinglish): it can play, queue, seek and make playlists, and asks before changing what is playing. Simple requests and /commands work without a download; the
            chat model ({size}, offered when you turn this on) understands far more ways of asking, though it still guesses wrong sometimes (you approve every change).{ready ? ` Downloaded (${size}).` : ''}
          </span>
        </span>
        <input type="checkbox" role="switch" checked={p.chat} onChange={(e) => change(e.target.checked)} className="px-switch" />
      </label>

      {p.chat && !ready && !downloading && !sup.ok && sup.reason && <p ref={fold} className="snd-note">Chat model: {sup.reason}.</p>}
      {p.chat && !ready && !downloading && sup.ok && !notNow && (
        <div ref={fold} className="snd-box" role="group" aria-label={`Download ${CHAT_MODEL.name}`}>
          <p>
            {st.error ? `The download stopped: ${st.error}. ` : ''}Downloads <b>{formatBytes(missing)}</b>: {CHAT_MODEL.name}
            {models().progress([ONNX_RUNTIME.id]).missing > 0 ? ', with the model engine from this site' : ''}. From {CHAT_MODEL.host}, licence {CHAT_MODEL.licence}. It
            stays in this browser, runs on this PC’s graphics chip and works offline after.
          </p>
          {CHAT_MODEL.licenceNote && <p className="snd-fine">{CHAT_MODEL.licenceNote}</p>}
          <div className="snd-btns">
            <button type="button" className="px-pill is-gold" onClick={() => void models().download(CHAT_MODEL.id)}>
              {st.error ? 'Try again' : `Download ${formatBytes(missing)}`}
            </button>
            <button type="button" className="px-pill" onClick={() => setNotNow(true)}>
              Not now (commands only)
            </button>
          </div>
        </div>
      )}
      {p.chat && downloading && (
        <div ref={fold} className="snd-box">
          <p>
            Downloading {formatBytes(got)} of {formatBytes(total)}
          </p>
          <div className="snd-bar" role="progressbar" aria-label={`Downloading ${CHAT_MODEL.name}`} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round((got / Math.max(1, total)) * 100)}>
            <span style={{ width: `${Math.max(2, Math.min(100, (got / Math.max(1, total)) * 100))}%` }} />
          </div>
          <div className="snd-btns">
            <button type="button" className="px-pill" onClick={() => models().cancel(CHAT_MODEL.id)}>
              Cancel
            </button>
          </div>
        </div>
      )}
      {offerDelete && !p.chat && (
        <div ref={fold} className="snd-box" role="group" aria-label="Delete the downloaded chat model">
          <p>Delete the chat model ({formatBytes(models().freeable([CHAT_MODEL.id]))}) from this browser? Keep it to turn the chat back on without downloading again.</p>
          <div className="snd-btns">
            <button type="button" className="px-pill" autoFocus onClick={() => void models().remove(CHAT_MODEL.id).then(() => setOfferDelete(false))}>
              Delete {formatBytes(models().freeable([CHAT_MODEL.id]))}
            </button>
            <button type="button" className="px-pill" onClick={() => setOfferDelete(false)}>
              Keep
            </button>
          </div>
        </div>
      )}

      {p.chat && (
        <div ref={fold} className="px-pref">
          <span className="flex-1 text-sm text-paper">Changes to what is playing</span>
          <div className="px-seg" role="radiogroup" aria-label="Changes to what is playing">
            {(
              [
                { id: 'ask', label: 'Ask me' },
                { id: 'always', label: 'Always allow' },
              ] as const
            ).map((o) => (
              <button key={o.id} type="button" role="radio" aria-checked={p.chatApproval === o.id} onClick={() => prefs.set({ chatApproval: o.id })}>
                {o.label}
              </button>
            ))}
          </div>
        </div>
      )}
      {p.chat && p.chatApproval === 'ask' && always.length > 0 && (
        <p ref={fold} className="snd-note">
          Never asks for: {always.join(', ')}.{' '}
          <button type="button" className="underline decoration-gold-500/60 underline-offset-2 hover:text-paper" onClick={() => policy().reset()}>
            Ask again for all
          </button>
        </p>
      )}
    </div>
  );
}
