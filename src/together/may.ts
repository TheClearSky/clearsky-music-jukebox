import { usePlayerSel } from '@/player/player';
import { allows, isPeoplePower, type GuestAction, type PeoplePower } from './powers';
import { mayPeople, useRemote } from './remote';

/** Keys that drive what everyone hears, and keys to talk, react or sing (the same on Local and Remote): why this guest may not use one (it is dim; pressing it offers to ask), or nothing. */
export function useRefusal(/** Also while this device is on Local (the remote mix's own page). */ always = false): (a: GuestAction | PeoplePower) => string | undefined {
  const r = useRemote();
  const inSession = usePlayerSel((s) => s.sessionMode);
  const may = (a: GuestAction | PeoplePower) => (isPeoplePower(a) ? mayPeople(a, r) : !(always || inSession) || allows(r.rules!.powers, a));
  return (a) => (r.active && r.rules && !may(a) ? `${r.host || 'The host'} hasn’t allowed this: press to ask` : undefined);
}
