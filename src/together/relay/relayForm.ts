import { relaySettingsOf, setRelayForm, setRelayOn } from './relay';
import { createRelayForm, type RelayForm } from './relayDraft';
import { isEmpty } from './relayModel';

type Lib = Parameters<typeof relaySettingsOf>[0] & Pick<typeof import('@theclearsky/easy-peer-room'), 'checkRelay'>;
const forms = new WeakMap<object, RelayForm>();

/** The one relay form: Settings and the session popup show the same one, so they are always in step (2026-12-23). */
export function relayFormOf(lib: Lib): RelayForm {
  const settings = relaySettingsOf(lib);
  const known = forms.get(settings);
  if (known) return known;
  const form = createRelayForm({
    settings: {
      savedRelay: settings.savedRelay,
      saveRelay: (r) => {
        settings.saveRelay(r);
        // Saved: used. Removed: the switch stays on, so "Put it back" stays in view.
        setRelayOn(true);
      },
    },
    check: (s) => lib.checkRelay(s),
  });
  forms.set(settings, form);
  setRelayForm({
    secrets: form.secrets,
    refresh: form.refresh,
    commit: () => {
      const { draft, saved, dirty, done } = form.getSnapshot();
      if (saved && !dirty) return null;
      if (done === 'removed' && isEmpty(draft)) {
        setRelayOn(false);
        return null;
      }
      return form.save();
    },
  });
  return form;
}
