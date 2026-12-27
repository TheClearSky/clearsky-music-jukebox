import { fold } from '@/ui/motion';
import { use, useEffect, useId, useRef, useSyncExternalStore, type InputHTMLAttributes } from 'react';
import { loadTogetherLib, useTogether } from '../session';
import { relayFormOf } from './relayForm';
import { EXAMPLE, printable, type RelayField } from './relayModel';

/**
 * The relay (TURN) server's fields for Listen together, the same as watch-together's form (Check relay, Save, Undo,
 * Remove, Put back). One form in three places: Settings, the popup before a session ("start") and in one ("popup").
 * Loaded only when it is shown; the library chunk comes from this site, and nothing else is contacted until "Check
 * relay" is pressed or a session connects.
 */
const formReady = loadTogetherLib().then(relayFormOf);

const PLAIN: InputHTMLAttributes<HTMLInputElement> = { autoCapitalize: 'none', autoCorrect: 'off', spellCheck: false };
const DARK = {
  field: 'grid gap-1',
  label: 'text-xs text-lilac',
  input: 'w-full min-w-0 rounded-md border border-violet-300/30 bg-night-950 px-3 py-1.5 text-sm text-paper',
  key: 'px-pill shrink-0 !px-3 !py-1 text-xs',
  note: 'text-xs leading-snug text-lilac',
  bad: 'text-xs leading-snug text-rose-300',
  ok: 'text-paper',
  link: 'underline',
};
const PAPER: typeof DARK = { field: 'tg-field', label: '', input: '', key: 'tg-btn', note: 'tg-note', bad: 'tg-note is-err', ok: 'tg-relay-ok', link: 'tg-link-btn' };

export default function RelaySection({ look = 'settings' }: { look?: 'settings' | 'start' | 'popup' }) {
  const form = use(formReady);
  const { draft, saved, dirty, problems, check, done } = useSyncExternalStore(form.subscribe, form.getSnapshot);
  const s = useTogether();
  const id = useId();
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => form.refresh(), [form]);
  const inSession = s.role !== 'none';
  const c = look === 'settings' ? DARK : PAPER;
  const start = look === 'start';

  const goTo = (field: RelayField | null) => {
    if (field) box.current?.querySelector<HTMLInputElement>(`[name="${field}"]`)?.focus();
  };
  const field = (name: RelayField, label: string, rest: InputHTMLAttributes<HTMLInputElement>) => {
    const problem = problems[name];
    return (
      <div className={c.field}>
        <label htmlFor={id + name} className={c.label}>
          <span>{label}</span>
        </label>
        <input
          {...PLAIN}
          {...rest}
          id={id + name}
          name={name}
          value={draft[name]}
          className={c.input}
          aria-invalid={problem ? true : undefined}
          aria-describedby={problem ? `${id + name}-why` : undefined}
          onChange={(e) => form.edit(name, e.currentTarget.value)}
          onBlur={() => form.leave(name)}
          onKeyDown={(e) => {
            // (Before a session, Enter is Start or Join, which saves.)
            if (!start && e.key === 'Enter' && !e.nativeEvent.isComposing) goTo(form.save());
          }}
        />
        {problem && (
          <p ref={fold} id={`${id + name}-why`} className={c.bad}>
            {problem}
          </p>
        )}
      </div>
    );
  };
  return (
    <div ref={box} role="group" aria-label="Your relay server" className={look === 'settings' ? 'grid gap-2' : 'tg-relay-f'} data-jb="relay-form">
      {field('url', 'Relay server address', { placeholder: EXAMPLE, inputMode: 'url', autoComplete: 'off' })}
      <div className={look === 'settings' ? 'grid gap-2 sm:grid-cols-2' : 'tg-relay-2'}>
        {field('username', 'Username', { autoComplete: 'off' })}
        {field('credential', 'Password', { type: 'password', autoComplete: 'new-password' })}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <button type="button" className={c.key} data-jb="relay-check" aria-busy={check.kind === 'busy'} onClick={() => check.kind !== 'busy' && void form.check().then(goTo)}>
          {check.kind === 'busy' ? 'Checking…' : 'Check relay'}
        </button>
        {!start && (
          <button type="button" className={c.key} data-jb="relay-save" onClick={() => goTo(form.save())}>
            Save
          </button>
        )}
        {dirty && (
          <button type="button" className={c.key} data-jb="relay-undo" onClick={form.undo}>
            Undo changes
          </button>
        )}
        {saved && (
          <button type="button" className={c.key} data-jb="relay-remove" onClick={form.remove}>
            Remove
          </button>
        )}
      </div>
      {(check.kind === 'ok' || check.kind === 'bad') && (
        <p ref={fold} role="status" className={c.note} data-jb="relay-said" data-kind={check.kind}>
          <span className={check.kind === 'ok' ? c.ok : c.bad}>{check.text}.</span>
          {check.detail && <span> {check.detail}</span>}
        </p>
      )}
      <p role="status" className={c.note} data-jb="relay-saved">
        {dirty && (start ? 'Saved when you start or join. ' : 'Not saved yet. ')}
        {done === 'saved' && `Saved in this browser${saved ? ` (${printable(saved.url)})` : ''}. ${inSession ? '' : 'Used from the next session.'}`}
        {done === 'not-kept' && 'This browser did not keep it: it blocks what sites store.'}
        {done === 'removed' && (
          <>
            Relay server removed.{' '}
            <button type="button" className={c.link} data-jb="relay-put-back" onClick={form.putBack}>
              Put it back
            </button>
          </>
        )}
      </p>
    </div>
  );
}
