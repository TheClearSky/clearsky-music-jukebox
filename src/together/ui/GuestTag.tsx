import { useGuestTag } from '../hostRules';

/** M12 WP4 (D5): on the HOST's queue rows, the name of the guest who added the song ("added by Ravi ·"). Light: the
 *  Queue card imports it without the session engine; nothing shows outside a session. */
/** Whose song, in a colour of its own: gold = you, violet = the host, rust = another guest (2026-12-20: "hard to see whats
 * mine and whats not"). The words stay, so it never depends on the colour. Same look on the dark lists and the paper cards. */
export function ByTag({ parts }: { parts: readonly { text: string; who: 'you' | 'host' | 'guest' }[] }) {
  return (
    <>
      {parts.map((p, i) => (
        <span key={i} className={`by-tag is-${p.who}`}>
          {p.text}
        </span>
      ))}
    </>
  );
}

export function GuestTag({ id }: { id: string }) {
  const t = useGuestTag(id);
  return t ? <ByTag parts={[{ text: `added by ${t.name}`, who: 'guest' }]} /> : null;
}
