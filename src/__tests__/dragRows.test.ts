import { describe, expect, it } from 'vitest';
import { layout, moved } from '@/proto/dragRows';

/** 2026-12-24: dragging songs in the queue. Boxes: a heading (30 px), two songs, a heading, two songs (48 px each). */
const H = [30, 48, 48, 30, 48, 48];
const boxes = H.map((h, i) => ({ h, top: H.slice(0, i).reduce((a, b) => a + b, 0) }));

describe('where a dragged row lands', () => {
  it('stays in its place until it is half way over the next one', () => {
    for (let i = 1; i < H.length; i++) {
      if (H[i] === 30) continue;
      const l = layout(boxes, i, boxes[i].top, 1);
      expect([l.to, l.gap, l.shift.every((x) => x === 0)]).toEqual([i, boxes[i].top, true]);
    }
    expect(layout(boxes, 1, boxes[1].top + 23, 1).to).toBe(1);
    expect(layout(boxes, 1, boxes[1].top + 25, 1).to).toBe(2);
    expect(layout(boxes, 2, boxes[2].top - 23, 1).to).toBe(2);
    expect(layout(boxes, 2, boxes[2].top - 25, 1).to).toBe(1);
  });
  it('from the list over the heading into the part above it; the heading makes room too', () => {
    const l = layout(boxes, 4, boxes[2].top + 40, 1);
    expect(l.to).toBe(3);
    expect(l.shift).toEqual([0, 0, 0, 48, 0, 0]);
    expect(l.gap).toBe(boxes[3].top);
  });
  it('never above the first heading, and to the very end', () => {
    expect(layout(boxes, 4, -500, 1)).toMatchObject({ to: 1, gap: 30 });
    const end = layout(boxes, 1, 5000, 1);
    expect(end.to).toBe(5);
    expect(end.gap + 48).toBe(252); // the list keeps its height
  });
  it('for every place: nothing overlaps and nothing is left empty but the gap', () => {
    for (let i = 1; i < H.length; i++)
      for (let y = -40; y < 300; y += 7) {
        const l = layout(boxes, i, y, 1);
        const seen = boxes.map((b, k) => (k === i ? { top: l.gap, h: b.h } : { top: b.top + l.shift[k], h: b.h })).sort((a, b) => a.top - b.top);
        let at = 0;
        for (const s of seen) (expect(s.top).toBe(at), (at += s.h));
      }
  });
  it('moved: the order after a drop', () => {
    expect(moved(['a', 'b', 'c', 'd'], 0, 2)).toEqual(['b', 'c', 'a', 'd']);
    expect(moved(['a', 'b', 'c', 'd'], 3, 0)).toEqual(['d', 'a', 'b', 'c']);
  });
});
