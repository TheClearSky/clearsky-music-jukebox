import { expect, it } from 'vitest';
import { queueFind } from '@/proto/queueFind';

it('the queue search: every word, title or artist, no matter the case or accents; blank searches nothing', () => {
  const f = queueFind(' moth  KESTREL ')!;
  expect(f('Moth Lantern', 'Kestrel Vane')).toBe(true);
  expect(f('Moth Lantern', 'Someone')).toBe(false);
  expect(queueFind('elan')!('Élan', 'x')).toBe(true);
  expect(queueFind('   ')).toBeNull();
});
