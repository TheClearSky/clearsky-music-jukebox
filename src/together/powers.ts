/**
 * M12 WP4 + WP5: guest powers over the host's queue and playback (M12-decisions D2, D3, D4, D6 C; ANSWERS-2026-12-19).
 * Pure (no DOM, no network, no clock): unit-tested in src/__tests__/m12-powers.test.ts.
 *
 *   P1 play / pause / seek          P4 play next (top of Added)      P7 remove songs
 *   P2 skip / previous              P5 play now                      P8 reorder upcoming songs
 *   P3 add one song to the end      P6 add many at once              P9 replace / clear the upcoming list
 *
 * Presets (D2, "seems fine"): Listen only (none) · Suggest (P3) · DJ together (P1 P2 P3 P4 P7, the default) ·
 * Everything (P1-P9). Ticking a power by hand makes the rule "Custom". An optional cap on how many of ONE guest's songs
 * may wait in Added at once (off by default).
 *
 * Tiers (D4): the SESSION rule applies to every guest; the host can open one guest and set an EXCEPTION per power
 * (allow / block), and the exception wins.
 *
 * Requests (D3 + note): a guest without a power sees the control dimmed; tapping it asks for the LEAST power that
 * would enable that action. The host allows it for that guest (an exception) or says "Not now". After a "Not now",
 * later identical requests (same guest, same power) arrive MINIMISED and can be cleared in one click.
 *
 * Extensible for M13 (the session library): powers are strings in the protocol, so P10 (add songs from your own
 * device) and P11 (change the sound) can join without a new message; an unknown power in a message is dropped.
 * 2027-01-02: what people do with each other (talk, react, sing) is one table of its own, PEOPLE_INFO at the end.
 */

export const POWERS = ['P1', 'P2', 'P3', 'P4', 'P5', 'P6', 'P7', 'P8', 'P9'] as const;
export type Power = (typeof POWERS)[number];
export const isPower = (x: unknown): x is Power => typeof x === 'string' && (POWERS as readonly string[]).includes(x);

/** The words for each power: a short name for keys and chips, and the line under it on the host's panel. */
export const POWER_INFO: Record<Power, { name: string; hint: string }> = {
  P1: { name: 'Play / pause / seek', hint: 'Pause, play and move through the song' },
  P2: { name: 'Skip / previous', hint: 'Change the playing song to the next or the one before, shuffle, repeat and Catchy mode' },
  P3: { name: 'Add to the end', hint: 'One song at a time, at the end of Added' },
  P4: { name: 'Play next', hint: 'One song at a time, at the top of Added' },
  P5: { name: 'Play now', hint: 'Stops the playing song for theirs' },
  P6: { name: 'Add many', hint: 'A whole search result at once' },
  P7: { name: 'Remove', hint: 'Take songs out of Added and the List' },
  P8: { name: 'Reorder', hint: 'Move upcoming songs up or down' },
  P9: { name: 'Replace or clear', hint: 'Swap or empty everything after the playing song' },
};

export const PRESETS = ['listen', 'suggest', 'dj', 'all'] as const;
export type PresetId = (typeof PRESETS)[number];
export const PRESET_POWERS: Record<PresetId, readonly Power[]> = {
  listen: [],
  suggest: ['P3'],
  dj: ['P1', 'P2', 'P3', 'P4', 'P7'],
  all: POWERS,
};
export const PRESET_INFO: Record<PresetId | 'custom', { name: string; line: string }> = {
  listen: { name: 'Listen only', line: 'They hear your music; only you change it.' },
  suggest: { name: 'Suggest', line: 'They can add one song at a time to the end.' },
  dj: { name: 'DJ together', line: 'Play, pause, skip, add, play next and remove. No bulk adds, no reorder, no replace.' },
  all: { name: 'Everything', line: 'Every power, the whole queue included.' },
  custom: { name: 'Custom', line: 'Your own mix of powers.' },
};
/** D2: a new session starts as DJ together (closest to the old default "Let guests control" ON). */
export const DEFAULT_PRESET: PresetId = 'dj';

export type SessionRule = { preset: PresetId | 'custom'; powers: readonly Power[]; /** null = no cap (default) */ cap: number | null };
export const CAP_CHOICES = [null, 1, 2, 3, 5, 10] as const;

export const ruleOf = (preset: PresetId, cap: number | null = null): SessionRule => ({ preset, powers: [...PRESET_POWERS[preset]], cap });
export const DEFAULT_RULE: SessionRule = ruleOf(DEFAULT_PRESET);

const sorted = (ps: Iterable<Power>) => POWERS.filter((p) => new Set(ps).has(p));
/** Which preset a set of powers is (or 'custom'). */
export function presetOf(powers: Iterable<Power>): PresetId | 'custom' {
  const key = sorted(powers).join(',');
  return PRESETS.find((p) => PRESET_POWERS[p].join(',') === key) ?? 'custom';
}
/** Tick or untick one power: the rule becomes the preset it now equals, or Custom. */
export function togglePower(rule: SessionRule, p: Power, on: boolean): SessionRule {
  const set = new Set(rule.powers);
  if (on) set.add(p);
  else set.delete(p);
  const powers = sorted(set);
  return { ...rule, powers, preset: presetOf(powers) };
}

/** A per-guest exception: per power, allow (true) or block (false); a power not named follows the session rule. */
export type Exception = Partial<Record<HeldPower, boolean>>;
export const hasException = (e: Exception | undefined) => !!e && Object.keys(e).some((k) => isPower(k) || isPeoplePower(k));

/** The powers a guest has: the session rule, then the guest's exception on top (the exception wins, D4). */
export function effectivePowers(rule: SessionRule, exception?: Exception): Set<Power> {
  const out = new Set(rule.powers);
  if (exception) for (const p of POWERS) if (exception[p] === true) out.add(p);
  else if (exception[p] === false) out.delete(p);
  return out;
}
/** Set one power of an exception: 'session' drops it (back to the session rule). */
export function setException(e: Exception | undefined, p: HeldPower, v: boolean | 'session'): Exception {
  const out: Exception = { ...(e ?? {}) };
  if (v === 'session') delete out[p];
  else out[p] = v;
  return out;
}

/* ---------------- actions and the least power ---------------- */

/** Everything a guest can ask the host to do. Playback (P1/P2) arrives as jb.ctl; the queue as jb.edit. */
export const EDIT_OPS = ['add', 'next', 'now', 'many', 'remove', 'move', 'replace', 'clear'] as const;
export type EditOp = (typeof EDIT_OPS)[number];
export type GuestAction = 'play' | 'pause' | 'toggle' | 'seek' | 'next-song' | 'prev' | 'shuffle' | 'repeat' | 'catchy' | EditOp;
/** The controls' playback names (protocol ControlAction) as guest actions. */
export const actionOfControl = (a: 'play' | 'pause' | 'toggle' | 'next' | 'prev' | 'seek' | 'shuffle' | 'repeat'): GuestAction => (a === 'next' ? 'next-song' : a);

/**
 * The powers that allow an action, LEAST first (the one a request asks for, D3). Adding one song to the end is also
 * allowed by "Add many" (a batch of one).
 */
export const ENABLES: Record<GuestAction, readonly Power[]> = {
  play: ['P1'],
  pause: ['P1'],
  toggle: ['P1'],
  seek: ['P1'],
  'next-song': ['P2'],
  prev: ['P2'],
  shuffle: ['P2'],
  repeat: ['P2'],
  catchy: ['P2'],
  add: ['P3', 'P6'],
  next: ['P4'],
  now: ['P5'],
  many: ['P6'],
  remove: ['P7'],
  move: ['P8'],
  replace: ['P9'],
  clear: ['P9'],
};
export const allows = (powers: ReadonlySet<HeldPower>, action: GuestAction) => ENABLES[action].some((p) => powers.has(p));
/** The least power that would enable `action` (what a dimmed control asks for). */
export const leastPower = (action: GuestAction): Power => ENABLES[action][0];
/** Guests with an add power may search the host's whole library (D1b). */
export const ADD_POWERS: readonly Power[] = ['P3', 'P4', 'P5', 'P6'];
export const canSearch = (powers: ReadonlySet<HeldPower>) => ADD_POWERS.some((p) => powers.has(p));
/** Actions that put songs into Added (the cap counts these). */
export const ADDS: ReadonlySet<GuestAction> = new Set(['add', 'next', 'many']);

/* ---------------- the host's decision on a queue edit ---------------- */

export type EditRequest = { op: EditOp; keys: readonly string[]; by?: number };
export type EditContext = {
  from: string;
  host: string;
  members: readonly string[];
  powers: ReadonlySet<Power>;
  /** The cap on one guest's waiting songs (null: none). */
  cap: number | null;
  /** How many of this guest's songs wait in Added right now. */
  waiting: number;
  /** How many of `keys` would be NEW in Added (not already waiting there: a second add only moves it, D6 C). */
  newInAdded: number;
  /** Every key is a song the host has (unknown keys: 'not-found'). */
  known: boolean;
};
export type EditDecision = { ok: true } | { ok: false; reason: 'not-allowed' | 'cap' | 'not-found' | 'bad-request'; need?: Power };

/** Max songs in one batch (P6 add many, P9 replace): a search result is at most 30, a page 40; 200 leaves room. */
export const MAX_BATCH = 200;

/** May this queue edit from a guest run on the host? Only admitted guests, only with the power, within the cap. */
export function editDecision(m: EditRequest, ctx: EditContext): EditDecision {
  if (ctx.from === ctx.host || !ctx.members.includes(ctx.from)) return { ok: false, reason: 'not-allowed' };
  const one = m.op === 'add' || m.op === 'next' || m.op === 'now' || m.op === 'remove' || m.op === 'move';
  if (one && m.keys.length !== 1) return { ok: false, reason: 'bad-request' };
  if ((m.op === 'many' || m.op === 'replace') && (m.keys.length < 1 || m.keys.length > MAX_BATCH)) return { ok: false, reason: 'bad-request' };
  if (m.op === 'clear' && m.keys.length) return { ok: false, reason: 'bad-request' };
  if (m.op === 'move' && (!Number.isInteger(m.by) || !m.by)) return { ok: false, reason: 'bad-request' };
  if (!allows(ctx.powers, m.op)) return { ok: false, reason: 'not-allowed', need: leastPower(m.op) };
  if (!ctx.known) return { ok: false, reason: 'not-found' };
  if (ADDS.has(m.op) && ctx.cap !== null && ctx.waiting + ctx.newInAdded > ctx.cap) return { ok: false, reason: 'cap' };
  return { ok: true };
}

/* ---------------- requests (D3 + note) ---------------- */

export type PowerRequest = {
  /** `${member}|${power}`: one card per guest and power. */
  key: string;
  member: string;
  name: string;
  power: AnyPower;
  /** What the guest tried, in words ("play “X” now"), for the card. No song titles go to the debug log. */
  what: string;
  /** How many times it was asked (a repeat updates the card). */
  n: number;
  at: number;
  /** After a "Not now" for the same guest and power: shown minimised. */
  minimised: boolean;
  /** The guest's request id (the answer names it). */
  id: number;
};
export type RequestBook = { open: readonly PowerRequest[]; /** `${member}|${power}` the host said "Not now" to */ denied: readonly string[] };
export const emptyBook = (): RequestBook => ({ open: [], denied: [] });
export const requestKey = (member: string, power: AnyPower) => `${member}|${power}`;
/** At most this many cards wait (oldest dropped). */
export const MAX_OPEN = 20;

/** A request arrives: a new card, or the same card again (count up). After a "Not now" for this guest + power it is
 *  minimised (D3 note: "further exact requests from exact person show up minimized"). */
export function addRequest(book: RequestBook, r: { member: string; name: string; power: AnyPower; what: string; at: number; id: number }): RequestBook {
  const key = requestKey(r.member, r.power);
  const minimised = book.denied.includes(key);
  const old = book.open.find((x) => x.key === key);
  const card: PowerRequest = { key, member: r.member, name: r.name, power: r.power, what: r.what, n: (old?.n ?? 0) + 1, at: r.at, minimised: minimised || (old?.minimised ?? false), id: r.id };
  const open = [...book.open.filter((x) => x.key !== key), card].slice(-MAX_OPEN);
  return { ...book, open };
}
/** "Not now": the card goes; later identical requests arrive minimised. */
export function denyRequest(book: RequestBook, key: string): RequestBook {
  return { open: book.open.filter((x) => x.key !== key), denied: book.denied.includes(key) ? book.denied : [...book.denied, key] };
}
/** "Allow for this guest": the card goes and the "Not now" memory for it is forgotten. */
export function allowRequest(book: RequestBook, key: string): RequestBook {
  return { open: book.open.filter((x) => x.key !== key), denied: book.denied.filter((k) => k !== key) };
}
/** One click: every minimised card goes (they stay denied). */
export const clearMinimised = (book: RequestBook): RequestBook => ({ ...book, open: book.open.filter((x) => !x.minimised) });
/** A guest left for good: its cards go (its "Not now" memory stays for this session). */
export const dropMember = (book: RequestBook, member: string): RequestBook => ({ ...book, open: book.open.filter((x) => x.member !== member) });
export const fullCards = (book: RequestBook) => book.open.filter((x) => !x.minimised);
export const minimisedCards = (book: RequestBook) => book.open.filter((x) => x.minimised);

/* ---------------- saved rule ---------------- */

/** The rule as stored (localStorage, "the last choice is remembered"): anything malformed is the default. */
export function parseRule(raw: unknown, fallback: SessionRule = DEFAULT_RULE): SessionRule {
  if (!raw || typeof raw !== 'object') return fallback;
  const r = raw as Record<string, unknown>;
  const powers = Array.isArray(r.powers) ? sorted(r.powers.filter(isPower)) : null;
  if (!powers) return fallback;
  const cap = typeof r.cap === 'number' && Number.isInteger(r.cap) && r.cap >= 1 && r.cap <= 50 ? r.cap : null;
  return { preset: presetOf(powers), powers, cap };
}

/* ---------------- M13 WP-C: P10 "add songs from your device" (session-library flag only) ---------------- */
/*
 * P10 sits NEXT TO P1-P9, not in POWERS: with the session-library flag off nothing changes (the host's panel, jb.rules
 * and the presets stay exactly as they are); WP-H (a picker round) puts it on the panel. The host enforces it on every
 * share (src/together/library/attach.ts). Default (GAPS Q2 A): on in DJ together and Everything, off in Listen only,
 * Suggest and Custom. Tiers as D4: a per-guest exception (allow / block) wins over the session default, which wins
 * over the preset. Caps (Q2): 50 MB per song, 3 songs waiting per guest, both OFF by default (knobs, one switch away).
 * The host's own shares are never refused.
 */
export const P10 = 'P10' as const;
export const P10_INFO = { name: 'Add songs from their device', hint: 'Share songs from their own device into the session' };
export const P10_PRESETS: readonly (PresetId | 'custom')[] = ['dj', 'all'];
/** The Q2 cap values (used when the host turns the caps on). */
export const SHARE_CAPS_Q2 = { songMaxBytes: 50 * 1024 * 1024, waitingMax: 3 } as const;
/** p10: null = follow the preset; caps: null = off. */
export type ShareRule = { p10: boolean | null; songMaxBytes: number | null; waitingMax: number | null };
export const DEFAULT_SHARE_RULE: ShareRule = { p10: null, songMaxBytes: null, waitingMax: null };

/** Does a guest have P10? Its exception first, then the session's P10 switch, then the preset (Q2 A). */
export function hasP10(rule: Pick<SessionRule, 'preset'>, share: ShareRule = DEFAULT_SHARE_RULE, exception?: boolean): boolean {
  if (exception !== undefined) return exception;
  if (share.p10 !== null) return share.p10;
  return P10_PRESETS.includes(rule.preset);
}

export type ShareContext = {
  from: string;
  host: string;
  members: readonly string[];
  p10: boolean;
  songMaxBytes: number | null;
  waitingMax: number | null;
  /** This member's shared songs not played yet. */
  waiting: number;
};
export type ShareDecision = { ok: false; reason: 'not-allowed'; need?: typeof P10 } | { ok: true; /** per row: null = take it */ refuse: ('too-big' | 'cap' | null)[] };

/** May these songs (their sizes, in order) be shared into the session by `from`? Decided on the HOST. */
export function shareDecision(sizes: readonly number[], ctx: ShareContext): ShareDecision {
  if (ctx.from === ctx.host) return { ok: true, refuse: sizes.map(() => null) };
  if (!ctx.members.includes(ctx.from)) return { ok: false, reason: 'not-allowed' };
  if (!ctx.p10) return { ok: false, reason: 'not-allowed', need: P10 };
  let waiting = ctx.waiting;
  const refuse = sizes.map((size) => {
    if (ctx.songMaxBytes !== null && size > ctx.songMaxBytes) return 'too-big' as const;
    if (ctx.waitingMax !== null && waiting >= ctx.waitingMax) return 'cap' as const;
    waiting++;
    return null;
  });
  return { ok: true, refuse };
}

/* ---------------- M13 WP-D: P11 "change the sound" (session-library flag only) ---------------- */
/*
 * Q1/Q3 (binding): a song plays on every device with its OWNER's sound (effects, speed, pitch). "If someone wants to
 * change it, use permissions and it changes it for that original device": P11 lets a guest change a song's sound, and
 * the change is made to the OWNER's settings on the owner's device (its version bump then reaches every device).
 * Like P10 it sits NEXT TO P1-P9, not in POWERS (the panel, presets and jb.rules stay as they are with the flag off).
 * Kept OUT of every preset for now (default = the host only); one switch away: the session switch (knob `p11`) or a
 * per-guest exception, which wins (D4 tiers). Enforced on the host for every edit (src/together/library/attach.ts).
 */
export const P11 = 'P11' as const;
export const P11_INFO = { name: 'Change the sound', hint: 'Change the effects, speed and pitch of whoever added the song. It changes that person’s own settings' };
/** WP-H: the two session-library powers, asked for and allowed through the same requests as P1-P9 (D3). */
export const LIB_POWERS = [P10, P11] as const;
/** 2026-12-20: "The person who added it decides effects ... the remote effects are read only": nobody edits another's
 *  sound. 2026-12-28: guests may, when the host allows it (off until then), so P11 is offered like the others. */
export type LibPower = (typeof LIB_POWERS)[number];
export type AnyPower = Power | LibPower | PeoplePower;
export const isLibPower = (x: unknown): x is LibPower => x === P10 || x === P11;
export const isAnyPower = (x: unknown): x is AnyPower => isPower(x) || isLibPower(x) || isPeoplePower(x);
export const powerInfo = (p: AnyPower): { name: string; hint: string } => (p === P10 ? P10_INFO : p === P11 ? P11_INFO : isPeoplePower(p) ? PEOPLE_INFO[p] : POWER_INFO[p]);
/** The power's name inside a sentence ("has not allowed ..."), said to the guest itself. */
export const powerWords = (p: AnyPower): string => (p === P10 ? 'adding songs from your device' : p === P11 ? 'changing the sound' : isPeoplePower(p) ? PEOPLE_INFO[p].words : POWER_INFO[p].name.toLowerCase());
/** In no preset yet: the host only, until it allows it (session switch or per guest). */
export const P11_PRESETS: readonly (PresetId | 'custom')[] = [];

/** Does a guest have P11? Its exception first, then the session switch (null = off: the host only). */
export function hasP11(session: boolean | null = null, exception?: boolean): boolean {
  if (exception !== undefined) return exception;
  return session ?? false;
}

export type SoundEditContext = {
  from: string;
  host: string;
  members: readonly string[];
  p11: boolean;
  /** The owner is in the session and the ref is its sound (one of its shared songs, or the host's own). */
  ownerKnown: boolean;
};
export type SoundEditDecision = { ok: true } | { ok: false; reason: 'not-allowed' | 'not-found'; need?: typeof P11 };

/** May `from` change the sound of an owner's songs? Decided on the HOST. The host always may. */
export function soundEditDecision(ctx: SoundEditContext): SoundEditDecision {
  if (ctx.from !== ctx.host && !ctx.members.includes(ctx.from)) return { ok: false, reason: 'not-allowed' };
  if (ctx.from !== ctx.host && !ctx.p11) return { ok: false, reason: 'not-allowed', need: P11 };
  if (!ctx.ownerKnown) return { ok: false, reason: 'not-found' };
  return { ok: true };
}

/* ---------------- 2027-01-02: people powers (P12 talk, P13 react, P14 sing) ---------------- */
/*
 * What people do with each other, not with the music. Like P10 / P11 they stand NEXT TO P1-P9, never in POWERS or in a
 * preset's list. Everybody has them unless the preset is named in `not`; the host's switch for everybody wins over that,
 * and a guest's exception over both (D4). They travel in jb.rules like the others: an older app drops them.
 * A power exists only while the part of the session that needs it is there (`powers` in its part file, parts/part.ts):
 * before that it has no row, is not sent and cannot be asked for.
 */
export type PeopleInfo = {
  name: string;
  hint: string;
  /** Inside a sentence ("has not allowed ..."). */
  words: string;
  /** Presets that come without it. */
  not: readonly PresetId[];
  /** The first PROTO whose host decides about it (wire.ts: it follows the order of the releases). */
  since: number;
  /** With a host older than that, which says nothing about it: may a guest? */
  olderHost: boolean;
};
export const PEOPLE_INFO = {
  P12: { name: 'Talk in voice', hint: 'Speak to everybody through their microphone. Listening needs no power', words: 'talking in voice', not: [], since: 17, olderHost: true },
  P13: { name: 'Send reactions', hint: 'Send small pictures that everybody sees', words: 'sending reactions', not: [], since: 16, olderHost: true },
  P14: { name: 'Sing', hint: 'Sing a song for everybody', words: 'singing', not: ['listen'], since: 18, olderHost: false },
} as const satisfies Record<string, PeopleInfo>;
export type PeoplePower = keyof typeof PEOPLE_INFO;
/** The powers that come from the host's rule and its exceptions (P10 / P11: from the session library). */
export type HeldPower = Power | PeoplePower;
export const isPeoplePower = (x: unknown): x is PeoplePower => typeof x === 'string' && Object.hasOwn(PEOPLE_INFO, x);

let here: readonly PeoplePower[] = [];
/** The people powers this app has a feature for, in the table's order. */
export const peoplePowers = (): readonly PeoplePower[] => here;
/** Said once by the list of parts (parts/list.ts). */
export const setPeoplePowers = (ps: readonly PeoplePower[]) => void (here = (Object.keys(PEOPLE_INFO) as PeoplePower[]).filter((p) => ps.includes(p)));

/** The host's switches for everybody: a power not named follows the preset. */
export type PeopleRule = Partial<Record<PeoplePower, boolean>>;
export const presetHasPeople = (p: PeoplePower, preset: PresetId | 'custom'): boolean => !(PEOPLE_INFO[p].not as readonly string[]).includes(preset);
export const hasPeople = (p: PeoplePower, preset: PresetId | 'custom', session?: boolean, exception?: boolean): boolean => exception ?? session ?? presetHasPeople(p, preset);
/** Everything a guest holds by the host's rule: P1-P9 and the people powers that exist here. */
export function heldPowers(r: { rule: SessionRule; people: PeopleRule }, exception?: Exception): Set<HeldPower> {
  const out = new Set<HeldPower>(effectivePowers(r.rule, exception));
  for (const p of here) if (hasPeople(p, r.rule.preset, r.people[p], exception?.[p])) out.add(p);
  return out;
}
/** On the guest: may I? `held`: what the host said; `hostProto`: the version its app speaks (null: not said yet). */
export const guestHasPeople = (p: PeoplePower, held: ReadonlySet<HeldPower>, hostProto: number | null): boolean => held.has(p) || (hostProto !== null && hostProto < PEOPLE_INFO[p].since && PEOPLE_INFO[p].olderHost);
