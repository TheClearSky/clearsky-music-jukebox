import { useEffect, useState } from 'react';
import { toast } from '@/proto/kit';
import { playlistsView } from '@/collections/playlistsView';
import { POPOVER_EVENT } from '@/proto/menuSkin';
import { CAP_CHOICES, effectivePowers, fullCards, hasException, isLibPower, minimisedCards, LIB_POWERS, LIB_POWERS_OFFERED, POWER_INFO, powerInfo, POWERS, PRESET_INFO, PRESET_POWERS, PRESETS, type Power, type PresetId } from '../powers';
import { hostEvents, hostRules, useHostEvent, useHostRules } from '../hostRules';
import { useSessionLib } from '../sessionLib';
import { guestNotices, remoteApi, useGuestNotice, useRemote, remoteName } from '../remote';
import { allowPowerRequest, denyPowerRequest, useTogether, type TogetherState } from '../session';
import { Avatar, RemoveGuest } from './parts';
import { useM12Look } from './m12Look';
import './remote.css';

/**
 * M12 WP5 (D2, D3, D4, D5) on the HOST, inside the Listen together popover:
 *   PowersPanel   the session rule (four presets, the nine powers, the optional cap) and, per guest, an exception that
 *                 wins over it. Three looks for picker round m12r1 (m12Look.ts): a fold, a ledger, preset cards.
 *   PowerRequests a guest asking for a power: "Allow for <guest>" (an exception) or "Not now"; repeats after a Not now
 *                 come in minimised, all cleared with one click.
 *   HostToasts    "<guest> added “X” · Play next [Undo]" for every guest change.
 * And on the GUEST: GuestToasts (answers, refusals with an "Ask" action) and RemoteOpenButton (the remote playlist).
 */

const Tick = () => (
  <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
    <path d="M2.5 6.2l2.3 2.3 4.7-5" />
  </svg>
);

function Presets() {
  const r = useHostRules().rule;
  return (
    <div className="tg-pp-presets" role="group" aria-label="Guest powers: presets">
      {PRESETS.map((p) => (
        <button key={p} type="button" className="tg-pp-preset" aria-pressed={r.preset === p} onClick={() => hostRules.setPreset(p)}>
          {PRESET_INFO[p].name}
        </button>
      ))}
      {r.preset === 'custom' && <span className="tg-pp-custom">Custom</span>}
    </div>
  );
}

function PowerChecks() {
  const r = useHostRules().rule;
  const lib = useSessionLib(); // M13: two more powers while the session library is open (it keeps them)
  return (
    <div className="tg-pp-powers">
      {POWERS.map((p) => (
        <label key={p} className="tg-pp-power">
          <input type="checkbox" checked={r.powers.includes(p)} onChange={(e) => hostRules.setPower(p, e.target.checked)} />
          <span className="tg-pp-box" aria-hidden>
            {r.powers.includes(p) && <Tick />}
          </span>
          <span>
            {POWER_INFO[p].name}
            <small>{POWER_INFO[p].hint}</small>
          </span>
        </label>
      ))}
      {lib &&
        LIB_POWERS_OFFERED.map((p) => (
          <label key={p} className="tg-pp-power">
            <input type="checkbox" checked={lib.sessionMay(p)} onChange={(e) => lib.setSession(p, e.target.checked)} />
            <span className="tg-pp-box" aria-hidden>
              {lib.sessionMay(p) && <Tick />}
            </span>
            <span>
              {powerInfo(p).name}
              <small>{powerInfo(p).hint}</small>
            </span>
          </label>
        ))}
    </div>
  );
}

function Cap() {
  const cap = useHostRules().rule.cap;
  return (
    <div className="tg-pp-cap" role="group" aria-label="Songs one guest may have waiting">
      <span>Songs one guest may have waiting:</span>
      {CAP_CHOICES.map((c) => (
        <button key={String(c)} type="button" aria-pressed={cap === c} onClick={() => hostRules.setCap(c)}>
          {c === null ? 'No limit' : c}
        </button>
      ))}
    </div>
  );
}

/** D4: one guest's exception: per power, follow the session rule, allow, or block. */
function GuestException({ id, name }: { id: string; name: string }) {
  const r = useHostRules();
  const e = r.exceptions[id] ?? {};
  const lib = useSessionLib();
  const libRule = lib?.guestRule(id) ?? {};
  const own = hasException(e) || LIB_POWERS.some((p) => libRule[p] !== undefined);
  return (
    <div className="tg-pp-ex" role="group" aria-label={`${name}’s own rule`}>
      {POWERS.map((p) => {
        const v = e[p];
        const session = r.rule.powers.includes(p);
        return (
          <div key={p} className="tg-pp-exrow">
            <span>{POWER_INFO[p].name}</span>
            <span className="tg-pp-tri" role="group" aria-label={`${POWER_INFO[p].name} for ${name}`}>
              <button type="button" aria-pressed={v === undefined} onClick={() => hostRules.setGuestPower(id, p, 'session')}>
                Session ({session ? 'on' : 'off'})
              </button>
              <button type="button" aria-pressed={v === true} onClick={() => hostRules.setGuestPower(id, p, true)}>
                Allow
              </button>
              <button type="button" aria-pressed={v === false} onClick={() => hostRules.setGuestPower(id, p, false)}>
                Block
              </button>
            </span>
          </div>
        );
      })}
      {lib &&
        LIB_POWERS_OFFERED.map((p) => (
          <div key={p} className="tg-pp-exrow">
            <span>{powerInfo(p).name}</span>
            <span className="tg-pp-tri" role="group" aria-label={`${powerInfo(p).name} for ${name}`}>
              <button type="button" aria-pressed={libRule[p] === undefined} onClick={() => lib.setGuest(id, p, 'session')}>
                Session ({lib.sessionMay(p) ? 'on' : 'off'})
              </button>
              <button type="button" aria-pressed={libRule[p] === true} onClick={() => lib.setGuest(id, p, true)}>
                Allow
              </button>
              <button type="button" aria-pressed={libRule[p] === false} onClick={() => lib.setGuest(id, p, false)}>
                Block
              </button>
            </span>
          </div>
        ))}
      {own && (
        <button type="button" className="tg-link-btn" onClick={() => (hostRules.clearGuest(id), LIB_POWERS.forEach((p) => lib?.setGuest(id, p, 'session')))}>
          Back to the session rule for {name}
        </button>
      )}
      <RemoveGuest id={id} name={name} />
    </div>
  );
}

function guestLine(id: string, lib: ReturnType<typeof useSessionLib>) {
  const r = hostRules.get();
  const p = effectivePowers(r.rule, r.exceptions[id]);
  const ex = hasException(r.exceptions[id]) || (!!lib && LIB_POWERS.some((x) => lib.guestRule(id)[x] !== undefined));
  const n = POWERS.filter((x) => p.has(x)).length + (lib ? LIB_POWERS_OFFERED.filter((x) => lib.guestMay(id, x)).length : 0);
  return `${ex ? 'Own rule' : 'Session rule'} · ${n === 0 ? 'listen only' : `${n} of ${lib ? 11 : 9} powers`}`;
}

function Guests({ s }: { s: TogetherState }) {
  useHostRules();
  const lib = useSessionLib();
  const [open, setOpen] = useState<string | null>(null);
  if (!s.guests.length) return null;
  return (
    <div className="tg-pp-guests">
      <p className="tg-label">Guests · an exception wins over the session rule</p>
      {s.guests.map((g) => (
        <div key={g.id} className="tg-pp-guest">
          <Avatar id={g.id} name={g.name} size={26} />
          <span className="tg-pp-guest-t">
            {g.name}
            <small>
              {guestLine(g.id, lib)}
              {g.online ? '' : ' · away'}
            </small>
          </span>
          <button type="button" className="tg-btn" aria-expanded={open === g.id} onClick={() => setOpen(open === g.id ? null : g.id)}>
            {open === g.id ? 'Done' : 'Exception…'}
          </button>
          {open === g.id && <GuestException id={g.id} name={g.name} />}
        </div>
      ))}
    </div>
  );
}

/** b: one table, a row per power: the session column toggles; a guest's cell cycles session -> allow -> block. */
function Ledger({ s }: { s: TogetherState }) {
  const r = useHostRules();
  const cycle = (id: string, p: Power) => {
    const v = r.exceptions[id]?.[p];
    // as everyone -> the opposite for this guest (an exception) -> as everyone again
    hostRules.setGuestPower(id, p, v === undefined ? !r.rule.powers.includes(p) : 'session');
  };
  return (
    <table className="tg-pp-ledger">
      <thead>
        <tr>
          <th scope="col">Power</th>
          <th scope="col">Everyone</th>
          {s.guests.map((g) => (
            <th key={g.id} scope="col">
              {g.name}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {POWERS.map((p) => {
          const on = r.rule.powers.includes(p);
          return (
            <tr key={p}>
              <td>{POWER_INFO[p].name}</td>
              <td>
                <button type="button" className={`tg-pp-cell${on ? ' is-on' : ''}`} aria-pressed={on} aria-label={`${POWER_INFO[p].name} for everyone`} onClick={() => hostRules.setPower(p, !on)}>
                  {on ? 'On' : 'Off'}
                </button>
              </td>
              {s.guests.map((g) => {
                const v = r.exceptions[g.id]?.[p];
                const eff = v ?? on;
                return (
                  <td key={g.id}>
                    <button type="button" className={`tg-pp-cell${eff ? ' is-on' : ''}${v !== undefined ? ' is-ex' : ''}`} aria-label={`${POWER_INFO[p].name} for ${g.name}: ${v === undefined ? 'as everyone' : v ? 'allowed (exception)' : 'blocked (exception)'}`} onClick={() => cycle(g.id, p)}>
                      {v === undefined ? (eff ? 'On' : 'Off') : v ? 'Allow' : 'Block'}
                    </button>
                  </td>
                );
              })}
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}

/** c: four big preset cards with their powers as chips; per guest, chips to flip (an exception). */
function Cards({ s }: { s: TogetherState }) {
  const r = useHostRules();
  return (
    <>
      <div className="tg-pp-cards" role="group" aria-label="Guest powers: presets">
        {PRESETS.map((p: PresetId) => (
          <button key={p} type="button" className="tg-pp-card" aria-pressed={r.rule.preset === p} onClick={() => hostRules.setPreset(p)}>
            <b>{PRESET_INFO[p].name}</b>
            <small>{PRESET_INFO[p].line}</small>
            <span className="tg-pp-chips" aria-hidden>
              {PRESET_POWERS[p].length ? PRESET_POWERS[p].map((x) => <i key={x}>{POWER_INFO[x].name}</i>) : <i>No powers</i>}
            </span>
          </button>
        ))}
      </div>
      {r.rule.preset === 'custom' && <p className="tg-pp-line">Custom: {POWERS.filter((p) => r.rule.powers.includes(p)).map((p) => POWER_INFO[p].name).join(', ') || 'no powers'}.</p>}
      {s.guests.map((g) => {
        const eff = effectivePowers(r.rule, r.exceptions[g.id]);
        return (
          <div key={g.id} className="tg-pp-guest">
            <Avatar id={g.id} name={g.name} size={26} />
            <span className="tg-pp-guest-t">
              {g.name}
              <small>Tap a power to flip it for {g.name} only (double frame = an exception)</small>
            </span>
            <span className="tg-pp-flip">
              {POWERS.map((p) => {
                const ex = r.exceptions[g.id]?.[p] !== undefined;
                return (
                  <button key={p} type="button" className={`${eff.has(p) ? 'is-on' : ''}${ex ? ' is-ex' : ''}`} aria-pressed={eff.has(p)} onClick={() => hostRules.setGuestPower(g.id, p, ex ? 'session' : !eff.has(p))}>
                    {POWER_INFO[p].name}
                  </button>
                );
              })}
            </span>
          </div>
        );
      })}
    </>
  );
}

/** The host's powers panel (replaces the old "Let guests control" switch). */
export function PowersPanel({ s }: { s: TogetherState }) {
  const look = useM12Look().panel;
  const r = useHostRules().rule;
  return (
    <section className={`tg-pp is-${look}`} aria-label="What guests may do">
      <div className="tg-pp-h">
        <p className="tg-label">What guests may do</p>
      </div>
      {look === 'c' ? (
        <Cards s={s} />
      ) : (
        <>
          <Presets />
          <p className="tg-pp-line">{PRESET_INFO[r.preset].line}</p>
          {look === 'b' ? (
            <Ledger s={s} />
          ) : (
            <details className="tg-more">
              <summary>One by one</summary>
              <PowerChecks />
            </details>
          )}
        </>
      )}
      <Cap />
      {look === 'a' && <Guests s={s} />}
    </section>
  );
}

/** D3: request cards (full), and minimised repeats in one quiet line with one-click Clear. */
export function PowerRequests() {
  const r = useHostRules();
  const full = fullCards(r.book);
  const min = minimisedCards(r.book);
  if (!full.length && !min.length) return null;
  return (
    <div className="tg-reqs" aria-label="Requests from guests">
      {full.map((c) => (
        <div key={c.key} className="tg-req" role="group" aria-label={`${c.name} asks for ${powerInfo(c.power).name}`}>
          <Avatar id={c.member} name={c.name} size={30} />
          <p className="tg-req-t">
            <b>{c.name}</b> asks for <b>{powerInfo(c.power).name}</b>
            {c.n > 1 ? ` (${c.n}×)` : ''}
            <small>To {c.what}. Allowing it gives {c.name} this power for the session (an exception){isLibPower(c.power) ? '' : ' and does it now'}.</small>
          </p>
          <div className="tg-req-k">
            <button type="button" className="tg-btn is-main" onClick={() => allowPowerRequest(c.key)}>
              Allow for {c.name}
            </button>
            <button type="button" className="tg-btn" onClick={() => denyPowerRequest(c.key)}>
              Not now
            </button>
          </div>
        </div>
      ))}
      {min.length > 0 && (
        <div className="tg-req-min" role="group" aria-label="Asked again after Not now">
          <span>
            Asked again after Not now:{' '}
            {min.map((c, i) => (
              <span key={c.key}>
                {i > 0 ? ', ' : ''}
                <b>{c.name}</b> · {powerInfo(c.power).name}
                {c.n > 1 ? ` ×${c.n}` : ''}
              </span>
            ))}
          </span>
          <button type="button" className="tg-link-btn" onClick={() => hostRules.clearMinimised()}>
            Clear
          </button>
        </div>
      )}
    </div>
  );
}

/** D5: every guest change as a toast, with Undo. */
export function HostToasts() {
  const e = useHostEvent();
  useEffect(() => {
    if (e) toast(e.text, e.undo ? { label: 'Undo', run: e.undo } : undefined);
  }, [e?.n]); // eslint-disable-line react-hooks/exhaustive-deps
  return null;
}

/** The guest's answers and refusals; a refusal offers "Ask" for the least power (D3). */
export function GuestToasts() {
  const n = useGuestNotice();
  useEffect(() => {
    if (!n) return;
    const a = n.ask;
    toast(n.text, a ? { label: 'Ask', run: () => void remoteApi().ask(a.power, a.what, a.edit) } : undefined);
  }, [n?.n]); // eslint-disable-line react-hooks/exhaustive-deps
  return null;
}

/** Guest: open the remote playlist (the popover and the strip). */
export function RemoteOpenButton({ className = 'tg-btn', onOpen, label }: { className?: string; onOpen?: () => void; label?: string }) {
  const r = useRemote();
  const s = useTogether();
  const lib = useSessionLib();
  if (s.role !== 'guest' || !r.active || lib) return null; // (M13 WP-H: the session page leads to the queue instead)
  return (
    <button type="button" className={className} onClick={() => (playlistsView.open({ kind: 'remote', id: 'host' }), window.dispatchEvent(new CustomEvent(POPOVER_EVENT, { detail: { id: 'remote-page' } })), onOpen?.())}>
      {label ?? `Open ${remoteName(r.host)}`}
    </button>
  );
}

/** Tests / boards: the events (re-exported so a board can fire samples). */
export const panelEvents = { host: hostEvents, guest: guestNotices };
