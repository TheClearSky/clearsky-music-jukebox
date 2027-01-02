/** Hold to talk with the key T, outside of text fields (Space is the player's). A key that is held when the page loses the
 *  focus is let go of: its end would never be heard. */
export function talkKey(d: { on: () => boolean; hold: (yes: boolean) => void }): () => void {
  let down = false;
  const set = (yes: boolean) => yes !== down && ((down = yes), d.hold(yes));
  const press = (e: KeyboardEvent) => {
    if (e.code !== 'KeyT' || e.ctrlKey || e.metaKey || e.altKey || !d.on()) return;
    const el = e.target as HTMLElement | null;
    if (el?.isContentEditable || /^(TEXTAREA|SELECT)$/.test(el?.tagName ?? '') || (el?.tagName === 'INPUT' && !/^(range|checkbox|radio|button)$/.test((el as HTMLInputElement).type))) return;
    e.preventDefault();
    set(true);
  };
  const up = (e: KeyboardEvent) => e.code === 'KeyT' && set(false);
  const away = () => set(false), hidden = () => document.hidden && set(false);
  window.addEventListener('keydown', press);
  window.addEventListener('keyup', up);
  window.addEventListener('blur', away);
  document.addEventListener('visibilitychange', hidden);
  return () => {
    set(false);
    window.removeEventListener('keydown', press);
    window.removeEventListener('keyup', up);
    window.removeEventListener('blur', away);
    document.removeEventListener('visibilitychange', hidden);
  };
}
