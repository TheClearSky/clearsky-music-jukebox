import { describe, expect, it } from 'vitest';
import { deriveView, earlier, guestLink, hereAs, guestsSummary, type GuestLink, type GuestState, type ViewInput } from '@/together/model';

/* The host's status with two or more guests (2026-12-20). */
const g = (id: string, link: GuestLink): GuestState => ({ id, name: id, online: link !== 'away' && link !== 'off', link });

describe('host: several guests', () => {
  it('one guest, or one here and old members not here: no summary (the line is about that guest)', () => {
    expect(guestsSummary([])).toBeNull();
    expect(guestsSummary([g('a', 'direct')])).toBeNull();
    expect(guestsSummary([g('a', 'direct'), g('b', 'off')])).toBeNull();
  });
  it('counts who is fine, without audio, and offline', () => {
    expect(guestsSummary([g('a', 'direct'), g('b', 'direct')])).toMatchObject({ direct: 2, trouble: '', glyph: 'live' });
    expect(guestsSummary([g('a', 'direct'), g('b', 'none'), g('c', 'trying'), g('d', 'away')])).toMatchObject({ direct: 1, trouble: '2 without audio, 1 offline', glyph: 'half' });
    expect(guestsSummary([g('a', 'away'), g('b', 'away')])).toMatchObject({ direct: 0, trouble: '2 offline', glyph: 'drop' });
  });
  it('the same person in a second browser: only a guest who is not here counts, by name', () => {
    const n = (id: string, name: string, link: GuestLink): GuestState => ({ ...g(id, link), name });
    const list = [n('app', 'Robin', 'away'), n('old', ' robin', 'off'), n('kim', 'Kim', 'away'), n('two', 'Robin', 'direct')];
    expect(earlier(list, { id: 'new', name: 'Robin' }).map((x) => x.id)).toEqual(['app', 'old']);
    expect(earlier(list, { id: 'new', name: 'Alex' })).toEqual([]);
    expect(hereAs(list, list[0])?.id).toBe('two');
    expect(hereAs(list, list[2])).toBeNull(); // nobody of that name is here
    expect(hereAs(list, list[3])).toBeNull(); // here itself
  });
  it('a guest’s link', () => {
    const o = { online: true, direct: false, seen: true, trying: false };
    expect([guestLink({ ...o, direct: true }), guestLink({ ...o, trying: true }), guestLink(o), guestLink({ ...o, online: false }), guestLink({ ...o, online: false, seen: false })]).toEqual(['direct', 'trying', 'none', 'away', 'off']);
  });
  it('the session is about the guest in trouble, whoever came first', () => {
    const input: ViewInput = { role: 'host', status: { kind: 'in-room' }, me: 'H', owner: 'H', members: ['H', 'A', 'B'].map((id) => ({ id, name: id })), online: new Set(['H', 'A', 'B']), requests: [], direct: new Set(['A']), hostId: null, seenHost: false, hostLeft: false, guestsSeen: new Set(['A', 'B']) };
    expect(deriveView(input)).toMatchObject({ kind: 'live', direct: false, peer: { id: 'B' } });
    expect(deriveView({ ...input, direct: new Set(['A', 'B']) })).toMatchObject({ direct: true, peer: { id: 'A' } });
  });
});
