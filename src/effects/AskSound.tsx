import { useState } from 'react';
import { appChat, useChat } from '@/chat/session';
import { toast } from '@/proto/kit';

/** "Describe a sound": the chat's own way from words to effects (chat/engine.ts askSound), here where they are wired. */
export function AskSound() {
  const [text, setText] = useState('');
  const [said, setSaid] = useState<string | null>(null);
  const busy = useChat().busy;
  const go = async () => {
    const words = text.trim();
    if (!words || busy) return;
    setSaid(null);
    const r = await appChat().askSound(words);
    if (r.id === undefined) return setSaid(r.text);
    setText('');
    toast(r.text.replace(/ Open Advanced Effects.*$/, ''), { label: 'Undo', run: () => void appChat().undo(r.id!) });
  };
  return (
    <form className="ae-ask" onSubmit={(e) => (e.preventDefault(), void go())}>
      <input type="text" value={text} maxLength={160} placeholder="Describe a sound: underwater, robot in a church…" aria-label="Describe a sound" onChange={(e) => (setText(e.target.value), setSaid(null))} />
      <button type="submit" disabled={!text.trim() || busy}>{busy ? 'Building…' : 'Build'}</button>
      {said && <p role="status">{said}</p>}
    </form>
  );
}
