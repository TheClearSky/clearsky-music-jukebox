import { usePlayerSel } from '@/player/player';
import { allows, type GuestAction } from './powers';
import { useRemote } from './remote';

/** Keys that drive what everyone hears: why this guest may not use one (it is dim; pressing it offers to ask), or nothing. */
export function useRefusal(/** Also while this device is on Local (the remote mix's own page). */ always = false): (a: GuestAction) => string | undefined {
  const r = useRemote();
  const inSession = usePlayerSel((s) => s.sessionMode);
  return (a) => (r.active && r.rules && (always || inSession) && !allows(r.rules.powers, a) ? `${r.host || 'The host'} hasn’t allowed this: press to ask` : undefined);
}
