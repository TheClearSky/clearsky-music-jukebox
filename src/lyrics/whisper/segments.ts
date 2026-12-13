import { lrcTime } from '../lrc';

/**
 * Whisper's timestamped segments to LRC (pure; unit-tested). Whisper on music has known failure modes
 * (research/browser-ml.md §1b): hallucinated captions in instrumental parts ("[Music]", "♪", "Thanks for watching"),
 * and repetition loops. Those are dropped here, so what is left is at least plausible text at plausible times.
 */
export type Segment = { timestamp: [number, number | null]; text: string };

const CAPTION = /^[\s[(♪♫*~-]*(music|instrumental|applause|laughs?|silence|inaudible|singing|no audio|blank_audio|upbeat music|outro|intro)?[\s\])♪♫*~.-]*$/i;
const BOILERPLATE = /(thanks? (you )?for watching|subscribe|subtitles? by|amara\.org|transcribed by|www\.|\.com\b)/i;

export function cleanSegments(segs: readonly Segment[], durationSec: number): Segment[] {
  const out: Segment[] = [];
  let repeat = 0;
  for (const s of segs) {
    const text = s.text.replace(/\s+/g, ' ').trim();
    const [a, b] = s.timestamp;
    if (!text || CAPTION.test(text) || BOILERPLATE.test(text)) continue;
    if (!Number.isFinite(a) || a < 0 || a > durationSec + 1) continue;
    const prev = out[out.length - 1];
    if (prev && prev.text.toLowerCase() === text.toLowerCase()) {
      // A chorus repeats a line a few times; four or more in a row is the classic loop.
      if (++repeat >= 3) continue;
    } else repeat = 0;
    out.push({ timestamp: [a, b !== null && Number.isFinite(b) ? b : null], text });
  }
  // A segment longer than ~12 s that is one short phrase is usually a hallucination stretched over a break: keep it,
  // but start it near its end so the line does not sit on screen through the whole break.
  return out.map((s) => {
    const [a, b] = s.timestamp;
    if (b !== null && b - a > 12 && s.text.split(' ').length <= 6) return { ...s, timestamp: [Math.max(a, b - 4), b] as [number, number] };
    return s;
  });
}

/** Segments to LRC lines; a pause line is added where the singer stops for more than 4 s. */
export function segmentsToLrc(segs: readonly Segment[], durationSec: number): string {
  const clean = cleanSegments(segs, durationSec);
  const lines: string[] = [];
  clean.forEach((s, i) => {
    lines.push(`[${lrcTime(s.timestamp[0])}]${s.text}`);
    const end = s.timestamp[1];
    const next = clean[i + 1]?.timestamp[0] ?? null;
    if (end !== null && (next === null ? durationSec - end > 4 : next - end > 4)) lines.push(`[${lrcTime(end)}]`);
  });
  return lines.join('\n');
}
