import { describe, expect, it } from 'vitest';
import { controlDecision } from '@/together/model';
import {
  addRequest, allowRequest, allows, canSearch, clearMinimised, DEFAULT_RULE, denyRequest, dropMember, editDecision, effectivePowers, emptyBook, ENABLES, EDIT_OPS, fullCards, hasException, leastPower, minimisedCards, parseRule, presetOf, PRESET_POWERS, PRESETS,
  POWERS, ruleOf, setException, togglePower, type EditContext, type EditOp, type Exception, type Power, type PresetId,
} from '@/together/powers';
import { CONTROL_ACTIONS, type ControlAction } from '@/together/protocol';

const ctl = (action: ControlAction, sec?: number) => ({ id: 1, action, ...(sec === undefined ? {} : { sec }), ...(action === 'shuffle' ? { on: true } : action === 'repeat' ? { mode: 'all' as const } : {}) });
const base = { allowControl: false, from: 'g', host: 'h', members: ['h', 'g'], hasTrack: true };
const CTL_POWER: Record<ControlAction, Power> = { play: 'P1', pause: 'P1', toggle: 'P1', seek: 'P1', next: 'P2', prev: 'P2', shuffle: 'P2', repeat: 'P2' };
const OP_POWER: Record<EditOp, Power> = { add: 'P3', next: 'P4', now: 'P5', many: 'P6', remove: 'P7', move: 'P8', replace: 'P9', clear: 'P9' };
const keysFor = (op: EditOp) => (op === 'many' || op === 'replace' ? ['a', 'b'] : op === 'clear' ? [] : ['a']);
const ectx = (powers: Iterable<Power>, patch: Partial<EditContext> = {}): EditContext => ({ from: 'g', host: 'h', members: ['h', 'g'], powers: new Set(powers), cap: null, waiting: 0, newInAdded: 1, known: true, ...patch });

describe('M12 powers: presets', () => {
  it('the four presets (D2)', () => {
    expect(PRESET_POWERS.listen).toEqual([]);
    expect(PRESET_POWERS.suggest).toEqual(['P3']);
    expect(PRESET_POWERS.dj).toEqual(['P1', 'P2', 'P3', 'P4', 'P7']);
    expect(PRESET_POWERS.all).toEqual(POWERS);
    expect(DEFAULT_RULE).toEqual({ preset: 'dj', powers: ['P1', 'P2', 'P3', 'P4', 'P7'], cap: null });
  });
  it('a preset is recognised from its powers in any order; anything else is custom', () => {
    expect(presetOf(['P7', 'P1', 'P4', 'P3', 'P2'])).toBe('dj');
    expect(presetOf([])).toBe('listen');
    expect(presetOf(['P1'])).toBe('custom');
  });
  it('ticking a power by hand makes it custom, and back again', () => {
    const r = togglePower(ruleOf('dj'), 'P8', true);
    expect(r.preset).toBe('custom');
    expect(r.powers).toContain('P8');
    expect(togglePower(r, 'P8', false).preset).toBe('dj');
    expect(togglePower(ruleOf('suggest', 3), 'P3', false)).toEqual({ preset: 'listen', powers: [], cap: 3 });
  });
  it('a stored rule is read back; malformed is the default', () => {
    expect(parseRule({ powers: ['P3', 'bogus', 'P1'], cap: 3 })).toEqual({ preset: 'custom', powers: ['P1', 'P3'], cap: 3 });
    expect(parseRule({ powers: ['P3'], cap: 0 })).toEqual({ preset: 'suggest', powers: ['P3'], cap: null });
    expect(parseRule('x')).toEqual(DEFAULT_RULE);
    expect(parseRule({ cap: 2 })).toEqual(DEFAULT_RULE);
  });
});

describe('M12 powers: tiers (D4)', () => {
  it('the exception wins over the session rule, per power', () => {
    const e: Exception = { P5: true, P2: false };
    const p = effectivePowers(ruleOf('dj'), e);
    expect(p.has('P5')).toBe(true);
    expect(p.has('P2')).toBe(false);
    expect(p.has('P1')).toBe(true);
    expect(effectivePowers(ruleOf('listen'), { P8: true })).toEqual(new Set(['P8']));
    expect(effectivePowers(ruleOf('all'))).toEqual(new Set(POWERS));
  });
  it('setting back to "session" drops the override', () => {
    let e = setException(undefined, 'P5', true);
    expect(hasException(e)).toBe(true);
    e = setException(e, 'P5', 'session');
    expect(hasException(e)).toBe(false);
  });
});

describe('M12 controlDecision: every playback action x preset x exception', () => {
  for (const preset of PRESETS) {
    for (const action of CONTROL_ACTIONS) {
      const need = CTL_POWER[action];
      const has = PRESET_POWERS[preset].includes(need);
      it(`${preset} · ${action}: ${has ? 'allowed' : 'refused, needs ' + need}`, () => {
        const powers = effectivePowers(ruleOf(preset));
        const d = controlDecision(ctl(action, action === 'seek' ? 5 : undefined), { ...base, powers });
        expect(d).toEqual(has ? { ok: true } : { ok: false, reason: 'not-allowed', need });
        // An exception flips it, whichever way.
        const flipped = effectivePowers(ruleOf(preset), { [need]: !has });
        const d2 = controlDecision(ctl(action, action === 'seek' ? 5 : undefined), { ...base, powers: flipped });
        expect(d2.ok).toBe(!has);
      });
    }
  }
  it('still refuses strangers and the host itself, and a seek with no time', () => {
    const powers = new Set<Power>(POWERS);
    expect(controlDecision(ctl('play'), { ...base, powers, from: 'x' }).ok).toBe(false);
    expect(controlDecision(ctl('play'), { ...base, powers, from: 'h' }).ok).toBe(false);
    expect(controlDecision(ctl('seek'), { ...base, powers })).toEqual({ ok: false, reason: 'bad-request' });
  });
  it('without powers the old switch decides (guests of older hosts)', () => {
    expect(controlDecision(ctl('next'), { ...base, allowControl: true }).ok).toBe(true);
    expect(controlDecision(ctl('next'), { ...base, allowControl: false })).toEqual({ ok: false, reason: 'not-allowed' });
  });
});

describe('M12 editDecision: every queue edit x preset x exception', () => {
  for (const preset of PRESETS) {
    for (const op of EDIT_OPS) {
      const powers = effectivePowers(ruleOf(preset as PresetId));
      const has = allows(powers, op);
      it(`${preset} · ${op}: ${has ? 'allowed' : 'refused'}`, () => {
        const d = editDecision({ op, keys: keysFor(op), by: op === 'move' ? 1 : undefined }, ectx(powers));
        if (has) expect(d).toEqual({ ok: true });
        else expect(d).toEqual({ ok: false, reason: 'not-allowed', need: OP_POWER[op] });
        const flipped = effectivePowers(ruleOf(preset as PresetId), Object.fromEntries(ENABLES[op].map((p) => [p, !has])));
        expect(editDecision({ op, keys: keysFor(op), by: op === 'move' ? 1 : undefined }, ectx(flipped)).ok).toBe(!has);
      });
    }
  }
  it('Add many also allows adding one song (a batch of one); the least power asked for stays P3', () => {
    expect(editDecision({ op: 'add', keys: ['a'] }, ectx(['P6'])).ok).toBe(true);
    expect(leastPower('add')).toBe('P3');
  });
  it('the cap counts only songs NEW in Added (a second add only moves it, D6 C)', () => {
    expect(editDecision({ op: 'add', keys: ['a'] }, ectx(['P3'], { cap: 2, waiting: 2, newInAdded: 1 }))).toEqual({ ok: false, reason: 'cap' });
    expect(editDecision({ op: 'add', keys: ['a'] }, ectx(['P3'], { cap: 2, waiting: 2, newInAdded: 0 })).ok).toBe(true);
    expect(editDecision({ op: 'add', keys: ['a'] }, ectx(['P3'], { cap: 2, waiting: 1, newInAdded: 1 })).ok).toBe(true);
    expect(editDecision({ op: 'many', keys: ['a', 'b', 'c'] }, ectx(['P6'], { cap: 3, waiting: 1, newInAdded: 3 }))).toEqual({ ok: false, reason: 'cap' });
    expect(editDecision({ op: 'remove', keys: ['a'] }, ectx(['P7'], { cap: 1, waiting: 5 })).ok).toBe(true);
  });
  it('malformed edits are refused before the power check; unknown songs after it', () => {
    expect(editDecision({ op: 'next', keys: ['a', 'b'] }, ectx(POWERS))).toEqual({ ok: false, reason: 'bad-request' });
    expect(editDecision({ op: 'move', keys: ['a'], by: 0 }, ectx(POWERS))).toEqual({ ok: false, reason: 'bad-request' });
    expect(editDecision({ op: 'clear', keys: ['a'] }, ectx(POWERS))).toEqual({ ok: false, reason: 'bad-request' });
    expect(editDecision({ op: 'many', keys: [] }, ectx(POWERS))).toEqual({ ok: false, reason: 'bad-request' });
    expect(editDecision({ op: 'next', keys: ['a'] }, ectx(POWERS, { known: false }))).toEqual({ ok: false, reason: 'not-found' });
    expect(editDecision({ op: 'next', keys: ['a'] }, ectx(POWERS, { from: 'stranger' }))).toEqual({ ok: false, reason: 'not-allowed' });
  });
  it('search needs an add power (D1b)', () => {
    expect(canSearch(effectivePowers(ruleOf('listen')))).toBe(false);
    for (const p of ['P3', 'P4', 'P5', 'P6'] as Power[]) expect(canSearch(new Set([p]))).toBe(true);
    expect(canSearch(new Set<Power>(['P1', 'P2', 'P7', 'P8', 'P9']))).toBe(false);
  });
});

describe('M12 requests (D3 + note): least power, minimised repeats, one-click clear', () => {
  const r = (member: string, power: Power, at = 1) => ({ member, name: member.toUpperCase(), power, what: 'x', at, id: at });
  it('each action asks for the least power that enables it', () => {
    expect(leastPower('now')).toBe('P5');
    expect(leastPower('next-song')).toBe('P2');
    expect(leastPower('seek')).toBe('P1');
    expect(leastPower('clear')).toBe('P9');
  });
  it('a repeat updates the same card; after Not now, the same request arrives minimised', () => {
    let b = addRequest(emptyBook(), r('g', 'P5', 1));
    b = addRequest(b, r('g', 'P5', 2));
    expect(b.open).toHaveLength(1);
    expect(b.open[0].n).toBe(2);
    expect(fullCards(b)).toHaveLength(1);
    b = denyRequest(b, 'g|P5');
    expect(b.open).toHaveLength(0);
    b = addRequest(b, r('g', 'P5', 3));
    expect(minimisedCards(b)).toHaveLength(1);
    expect(fullCards(b)).toHaveLength(0);
    // Another power, or another guest, is a full card.
    b = addRequest(b, r('g', 'P8', 4));
    b = addRequest(b, r('k', 'P5', 5));
    expect(fullCards(b).map((x) => x.key)).toEqual(['g|P8', 'k|P5']);
    // One click clears every minimised card; they stay denied.
    b = clearMinimised(b);
    expect(minimisedCards(b)).toHaveLength(0);
    expect(b.open).toHaveLength(2);
    b = addRequest(b, r('g', 'P5', 6));
    expect(minimisedCards(b)).toHaveLength(1);
  });
  it('Allow forgets the Not now; a guest who leaves loses its cards', () => {
    let b = denyRequest(addRequest(emptyBook(), r('g', 'P5')), 'g|P5');
    b = addRequest(b, r('g', 'P5', 2));
    b = allowRequest(b, 'g|P5');
    expect(b.denied).toEqual([]);
    expect(addRequest(b, r('g', 'P5', 3)).open[0].minimised).toBe(false);
    expect(dropMember(addRequest(b, r('g', 'P1')), 'g').open).toEqual([]);
  });
});
