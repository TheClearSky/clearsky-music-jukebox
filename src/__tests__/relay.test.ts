/** From watch-together (MIT, same author), src/connection/__tests__/relay.test.ts: the fields and the form (2026-12-22). */
import { describe, expect, it, vi } from 'vitest';
import { createRelaySettings, validateRelay } from '@theclearsky/easy-peer-room';
import type { RelaySetting } from '@theclearsky/easy-peer-room';
import { createRelayForm } from '@/together/relay/relayDraft';
import { addressProblem, checkWords, printable, relayProblems } from '@/together/relay/relayModel';

const GOOD: RelaySetting = { url: 'turns:relay.example.net:443', username: 'asha', credential: 'open-sesame' };

function setup(saved: RelaySetting | null = null, keeps = true) {
  const store = new Map<string, unknown>(saved ? [['relay', saved]] : []);
  const settings = createRelaySettings({ read: (key) => store.get(key) ?? null, write: (key, value) => void (keeps && store.set(key, value)) });
  const answers: ((result: { ok: boolean; detail: string }) => void)[] = [];
  const check = vi.fn(() => new Promise<{ ok: boolean; detail: string }>((resolve) => answers.push(resolve)));
  const form = createRelayForm({ settings, check });
  const type = (setting: Partial<RelaySetting>) => (Object.keys(setting) as (keyof RelaySetting)[]).forEach((field) => form.edit(field, setting[field]!));
  return { store, settings, form, check, answers, type };
}

describe('a relay server’s fields', () => {
  it('takes every address the browser takes', () => {
    for (const url of ['turn:relay.example.com', 'TURN:relay.example.com:3478', 'turns:relay.example.com:443?transport=tcp', 'turn:10.0.0.1:3478?transport=udp', 'turn:[2001:db8::1]:3478', 'turn:a.example:1 turns:a.example:443', 'turn:a.example:1,turns:a.example:443']) {
      expect(addressProblem(url), url).toBeNull();
      expect(validateRelay({ ...GOOD, url }), url).toBeNull();
    }
  });
  it('says what is wrong with the others', () => {
    expect(addressProblem(' ')).toBe('Add the relay server’s address.');
    expect(addressProblem('relay.example.com')).toContain('starts with turn: or turns:');
    expect(addressProblem('turn://relay.example.com')).toContain('Leave the // out');
    expect(addressProblem('turn:me:pw@relay.example.com')).toContain('their own fields');
    for (const url of ['turn:', 'turn:relay.example.com:99999', 'turn:relay.example.com:', 'turn:relay.example.com/x', 'turn:ok.example bad']) expect(addressProblem(url), url).not.toBeNull();
    expect(Object.keys(relayProblems({ url: GOOD.url, username: '', credential: '' }))).toEqual(['username', 'credential']);
  });
  it('never prints what stands before an @', () => {
    expect(printable('turn:me:pw@relay.example.com:3478 turns:b.example')).toBe('turn:relay.example.com:3478, turns:b.example');
  });
  it('puts the browser’s error numbers into words', () => {
    expect(checkWords({ ok: true, detail: 'The relay works from this network.' }).text).toBe('Relay answered');
    expect(checkWords({ ok: false, detail: 'The relay refused: 401 Unauthorized' }).text).toContain('username or the password');
    expect(checkWords({ ok: false, detail: 'The relay refused: 701 TURN host lookup received error.' }).text).toBe('No answer from the relay');
    expect(checkWords({ ok: false, detail: 'The relay refused: 486 Allocation Quota Reached' })).toEqual({ text: 'The relay refused', detail: '486 Allocation Quota Reached' });
    expect(checkWords({ ok: false, detail: 'The relay did not answer.' }).text).toBe('No answer from the relay');
    expect(checkWords({ ok: false, detail: 'boom' })).toEqual({ text: 'The check did not work', detail: 'boom' });
  });
});

describe('the relay form', () => {
  it('complains about a field only once somebody has left it, or pressed', () => {
    const { form, type } = setup();
    form.leave('url');
    expect(form.getSnapshot().problems).toEqual({});
    type({ url: 'relay' });
    expect(form.getSnapshot().problems).toEqual({});
    form.leave('url');
    expect(Object.keys(form.getSnapshot().problems)).toEqual(['url']);
    type({ url: GOOD.url });
    expect(form.save()).toBe('username');
    expect(Object.keys(form.getSnapshot().problems)).toEqual(['username', 'credential']);
  });
  it('writes nothing until Save, in the format of before', () => {
    const { form, type, store } = setup();
    type({ ...GOOD, url: ` ${GOOD.url} ` });
    expect(form.getSnapshot().dirty).toBe(true);
    expect(store.size).toBe(0);
    expect(form.save()).toBeNull();
    expect(store.get('relay')).toEqual(GOOD);
    expect(form.getSnapshot()).toMatchObject({ dirty: false, done: 'saved', saved: GOOD });
  });
  it('says so when the browser keeps nothing', () => {
    const { form, type } = setup(null, false);
    type(GOOD);
    form.save();
    expect(form.getSnapshot()).toMatchObject({ done: 'not-kept', dirty: true });
  });
  it('undoes, removes and puts back', () => {
    const { form, type, settings } = setup(GOOD);
    type({ username: 'ravi' });
    form.undo();
    expect(form.getSnapshot()).toMatchObject({ draft: GOOD, dirty: false });
    form.remove();
    expect(settings.savedRelay()).toBeNull();
    expect(form.getSnapshot()).toMatchObject({ draft: { url: '' }, dirty: false, done: 'removed', problems: {} });
    form.putBack();
    expect(settings.savedRelay()).toEqual(GOOD);
  });
  it('asks nobody before a check is asked for, and drops an answer that came too late', async () => {
    const { form, type, check, answers } = setup(GOOD);
    expect(check).not.toHaveBeenCalled();
    const first = form.check();
    expect(form.getSnapshot().check.kind).toBe('busy');
    type({ credential: 'other' });
    expect(form.getSnapshot().check.kind).toBe('idle');
    answers[0]({ ok: true, detail: '' });
    await first;
    expect(form.getSnapshot().check.kind).toBe('idle');
    const second = form.check();
    answers[1]({ ok: false, detail: 'The relay refused: 401 Unauthorized' });
    await second;
    expect(form.getSnapshot().check).toMatchObject({ kind: 'bad', detail: '401 Unauthorized' });
  });
  it('does not check what cannot work', async () => {
    const { form, type, check } = setup();
    type({ url: GOOD.url });
    expect(await form.check()).toBe('username');
    expect(check).not.toHaveBeenCalled();
  });
  it('takes over what another window saved, but never over something typed', () => {
    const { form, type, settings } = setup();
    settings.saveRelay(GOOD);
    form.refresh();
    expect(form.getSnapshot().draft).toEqual(GOOD);
    type({ username: 'ravi' });
    settings.saveRelay(null);
    form.refresh();
    expect(form.getSnapshot()).toMatchObject({ saved: null, dirty: true, draft: { username: 'ravi' } });
  });
});

import { createLocalPreferences } from '@theclearsky/easy-peer-room';
import { redact, togetherLog } from '@/together/debugLog';
import { commitRelay, relayChangedElsewhere, relayInUse, relayOn, relaySecrets, relayServersFor, relaySettingsOf, relayStale, resetRelayForTests, setRelayForm, setRelayOn, subscribeRelay } from '@/together/relay/relay';
import { relayFormOf } from '@/together/relay/relayForm';

describe('the relay server a session uses (jukebox)', () => {
  it('is the one saved when the connections were made', () => {
    resetRelayForTests();
    const { settings } = setup(GOOD);
    const lib = { createRelaySettings: () => settings, createLocalPreferences };
    const servers = relayServersFor(lib);
    expect(relayInUse()).toBeNull();
    expect(servers()).toEqual([{ urls: [GOOD.url], username: GOOD.username, credential: GOOD.credential }]);
    expect(relayInUse()).toEqual(GOOD);
    settings.saveRelay(null);
    expect(relayInUse()).toEqual(GOOD); // (until the next connections)
    expect(servers()).toEqual([]);
    expect(relayInUse()).toBeNull();
  });
  it('the copied log never shows a username or password, however it was written', () => {
    resetRelayForTests();
    const password = 'p"w\\ ü%1';
    setRelayForm({ secrets: () => ['asha-relay', password, ''], commit: () => null, refresh: () => {} });
    const text = redact(['{"username":"asha-relay","credential":' + JSON.stringify(password) + '}', `turn:asha-relay:${encodeURIComponent(password)}@relay about ab`].join('\n'), relaySecrets());
    expect(text).not.toContain('asha-relay');
    expect(text).not.toContain(password);
    expect(text).not.toContain(JSON.stringify(password).slice(1, -1));
    expect(text).not.toContain(encodeURIComponent(password));
    expect(text).toContain('about ab');
  });
});

describe('a relay setting never stops a session', () => {
  it('a library or storage that cannot give the setting means no relay, not an error', () => {
    resetRelayForTests();
    const broken = { createRelaySettings: () => { throw new Error('storage blocked'); }, createLocalPreferences };
    const servers = relayServersFor(broken as never);
    expect(servers()).toEqual([]);
    expect(relayInUse()).toBeNull();
    resetRelayForTests();
    expect(relayServersFor({} as never)()).toEqual([]);
  });
});

describe('one relay setting, shown in Settings and in the Listen together popup', () => {
  const kept = new Map<string, string>();
  const start = (saved: RelaySetting | null) => {
    kept.clear();
    vi.stubGlobal('localStorage', { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v), removeItem: (k: string) => void kept.delete(k) });
    resetRelayForTests();
    const lib = { createRelaySettings, createLocalPreferences, checkRelay: async () => ({ ok: true, detail: '' }) };
    relaySettingsOf(lib).saveRelay(saved);
    return { lib, form: relayFormOf(lib), servers: relayServersFor(lib) };
  };
  it('the debug log says when it was switched, and nothing of what is saved', () => {
    start(GOOD);
    const add = vi.spyOn(togetherLog, 'add');
    setRelayOn(false);
    setRelayOn(true);
    expect(add.mock.calls).toEqual([['app', 'relay server switched', { on: false, saved: true }], ['app', 'relay server switched', { on: true, saved: true }]]);
    add.mockRestore();
  });
  it('both places get the same form and the same switch', () => {
    const { lib, form } = start(null);
    expect(relayFormOf(lib)).toBe(form);
    expect(relayOn()).toBe(false);
    setRelayOn(true);
    expect(relayOn()).toBe(true);
  });
  it('a relay saved before the switch existed is on', () => {
    const { servers } = start(GOOD);
    expect(relayOn()).toBe(true);
    expect(servers()).toHaveLength(1);
  });
  it('off: the relay is kept and not used; on again: used', () => {
    const { form, servers } = start(GOOD);
    setRelayOn(false);
    expect(servers()).toEqual([]);
    expect(relayInUse()).toBeNull();
    expect(form.getSnapshot().saved).toEqual(GOOD);
    setRelayOn(true);
    expect(servers()).toHaveLength(1);
  });
  it('a session is told to reconnect when what is set is not what it uses', () => {
    const { form, servers } = start(GOOD);
    servers();
    expect(relayStale()).toBe(false);
    setRelayOn(false);
    expect(relayStale()).toBe(true);
    servers();
    expect(relayStale()).toBe(false);
    setRelayOn(true);
    expect(relayStale()).toBe(true);
    servers();
    form.remove();
    expect(relayStale()).toBe(true);
  });
  it('Start saves what was typed, and stops at a mistake', () => {
    const { form, servers } = start(null);
    expect(commitRelay()).toBeNull(); // off: nothing to save
    setRelayOn(true);
    expect(commitRelay()).toBe('url');
    form.edit('url', GOOD.url);
    form.edit('username', GOOD.username);
    expect(commitRelay()).toBe('credential');
    form.edit('credential', GOOD.credential);
    expect(commitRelay()).toBeNull();
    expect(servers()).toHaveLength(1);
  });
  it('off: a half-typed relay never stops Start and is not saved', () => {
    const { form } = start(null);
    setRelayOn(true);
    form.edit('url', 'nonsense');
    setRelayOn(false);
    expect(commitRelay()).toBeNull();
    expect(form.getSnapshot().saved).toBeNull();
  });
  it('removed and then Start: no relay, not a complaint about empty fields', () => {
    const { form, servers } = start(GOOD);
    form.remove();
    expect(relayOn()).toBe(true); // ("Put it back" stays in view)
    expect(commitRelay()).toBeNull();
    expect(relayOn()).toBe(false);
    expect(servers()).toEqual([]);
  });
  it('another tab switched it or saved one: this tab follows', () => {
    const { form } = start(GOOD);
    const seen = vi.fn();
    const stop = subscribeRelay(seen);
    kept.set('clearsky-jukebox.relay-off', '1');
    relayChangedElsewhere();
    expect(seen).toHaveBeenCalled();
    expect(relayOn()).toBe(false);
    kept.delete('clearsky-jukebox.relay-off');
    kept.set('clearsky-jukebox.relay', kept.get('clearsky-jukebox.relay')!.replace('asha', 'ravi'));
    relayChangedElsewhere();
    expect(relayOn()).toBe(true);
    expect(form.getSnapshot().draft.username).toBe('ravi');
    stop();
    vi.unstubAllGlobals();
  });
});
