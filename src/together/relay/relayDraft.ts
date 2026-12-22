/** From watch-together (MIT, same author), src/connection/relayDraft.ts, unchanged but for this line (2026-12-22). */
/**
 * The relay server's form. It lives here and not in the page, so what was
 * typed is still there after the tab or the whole card was closed. Only Save
 * writes anything, and what is not saved is gone with the page.
 */
import type { RelaySetting, RelaySettings } from '@theclearsky/easy-peer-room';
import { checkWords, EMPTY, FIELDS, isEmpty, relayProblems, sameRelay } from './relayModel';
import type { Problems, RelayField } from './relayModel';

type CheckState = { kind: 'idle' } | { kind: 'busy' } | { kind: 'ok' | 'bad'; text: string; detail?: string };

type RelayFormState = {
  draft: RelaySetting;
  saved: RelaySetting | null;
  /** Typed, and not saved. */
  dirty: boolean;
  /** What is wrong, for the fields somebody has been through. */
  problems: Problems;
  check: CheckState;
  /** What the last press did. */
  done: 'saved' | 'removed' | 'not-kept' | null;
};

type Deps = {
  settings: Pick<RelaySettings, 'savedRelay' | 'saveRelay'>;
  check(setting: RelaySetting): Promise<{ ok: boolean; detail: string }>;
};

function createRelayForm({ settings, check }: Deps) {
  const listeners = new Set<() => void>();
  const start = settings.savedRelay();
  let draft = start ?? EMPTY;
  let saved = start;
  let seen = new Set<RelayField>();
  let checked: CheckState = { kind: 'idle' };
  let done: RelayFormState['done'] = null;
  let removed: RelaySetting | null = null;
  /** Each check is numbered: after an edit, a late answer is about something else. */
  let run = 0;

  const build = (): RelayFormState => {
    const all = relayProblems(draft);
    const shown = isEmpty(draft) && seen.size < FIELDS.length ? {} : Object.fromEntries(FIELDS.filter((field) => seen.has(field) && all[field]).map((field) => [field, all[field]]));
    return { draft, saved, dirty: !sameRelay(draft, saved ?? EMPTY), problems: shown, check: checked, done };
  };
  let state = build();
  const changed = () => {
    state = build();
    for (const listener of listeners) listener();
  };
  const forgetCheck = () => {
    run += 1;
    checked = { kind: 'idle' };
  };
  /** Shows every mistake; the first field with one, or null where there is none. */
  const inspect = (): RelayField | null => {
    seen = new Set(FIELDS);
    const all = relayProblems(draft);
    return FIELDS.find((field) => all[field]) ?? null;
  };
  const write = (setting: RelaySetting) => {
    settings.saveRelay(setting);
    saved = settings.savedRelay();
    draft = setting;
    done = sameRelay(saved, setting) ? 'saved' : 'not-kept';
    removed = null;
  };

  return {
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    getSnapshot: () => state,
    /** Another window of the app may have saved one since. */
    refresh() {
      const now = settings.savedRelay();
      if (sameRelay(now, saved)) return;
      if (!state.dirty) draft = now ?? EMPTY;
      saved = now;
      changed();
    },
    edit(field: RelayField, value: string) {
      draft = { ...draft, [field]: value };
      done = null;
      forgetCheck();
      changed();
    },
    /** Somebody has been in a field and left it: now it may say what is wrong. */
    leave(field: RelayField) {
      if (seen.has(field) || draft[field].trim() === '') return;
      seen = new Set([...seen, field]);
      changed();
    },
    /** The field to go back to, or null when it is saved. */
    save(): RelayField | null {
      const wrong = inspect();
      if (wrong === null) write({ ...draft, url: draft.url.trim() });
      changed();
      return wrong;
    },
    remove() {
      removed = saved;
      settings.saveRelay(null);
      saved = settings.savedRelay();
      draft = EMPTY;
      seen = new Set();
      done = 'removed';
      forgetCheck();
      changed();
    },
    /** The one just removed, saved again. */
    putBack() {
      if (!removed) return;
      write(removed);
      changed();
    },
    /** What was typed goes; the saved one is in the fields again. */
    undo() {
      draft = saved ?? EMPTY;
      seen = new Set();
      done = null;
      forgetCheck();
      changed();
    },
    /** Asks the relay itself, with what is in the fields now. */
    async check(): Promise<RelayField | null> {
      const wrong = inspect();
      if (wrong !== null) {
        changed();
        return wrong;
      }
      const mine = ++run;
      checked = { kind: 'busy' };
      changed();
      const result = await check(draft).catch((error: unknown) => ({ ok: false, detail: error instanceof Error ? error.message : String(error) }));
      if (mine === run) {
        checked = { kind: result.ok ? 'ok' : 'bad', ...checkWords(result) };
        changed();
      }
      return null;
    },
    /** What must never be read out of a log. */
    secrets: (): string[] => [draft, saved, removed].flatMap((one) => (one ? [one.username, one.credential] : [])),
  };
}

type RelayForm = ReturnType<typeof createRelayForm>;

export { createRelayForm };
export type { CheckState, RelayForm, RelayFormState };
