import { coverUrl } from '@/library/store';
import type { Recap } from './recap';
import { count, many, minutes, partOf } from './words';

const image = (url: string) => new Promise<HTMLImageElement | null>((ok) => {
  const i = new Image();
  i.onload = () => ok(i);
  i.onerror = () => ok(null);
  i.src = url;
});
function fit(g: CanvasRenderingContext2D, text: string, width: number): string {
  if (g.measureText(text).width <= width) return text;
  let s = text;
  while (s && g.measureText(`${s}…`).width > width) s = [...s].slice(0, -1).join('');
  return `${s.trimEnd()}…`;
}

const W = 1080, HT = 1920;
export const TITLE = "'Shippori Mincho B1', Georgia, serif", KICK = "'Barlow Condensed', 'Arial Narrow', sans-serif", UI = "system-ui, 'Segoe UI', Roboto, sans-serif";

/** An empty paper (1080 x 1920) and what writes on it. Drawn here; nothing is sent anywhere. */
export async function sheet() {
  const c = document.createElement('canvas');
  c.width = W;
  c.height = HT;
  const g = c.getContext('2d')!;
  await Promise.all([document.fonts?.load(`800 60px ${TITLE}`), document.fonts?.load(`800 30px ${KICK}`)]).catch(() => {});
  const ground = g.createLinearGradient(0, 0, 0, HT);
  ground.addColorStop(0, '#1d0f45');
  ground.addColorStop(1, '#07031a');
  g.fillStyle = ground;
  g.fillRect(0, 0, W, HT);
  const paper = g.createLinearGradient(0, 60, 0, HT - 60);
  paper.addColorStop(0, '#f4f1e8');
  paper.addColorStop(1, '#ece3cf');
  g.fillStyle = paper;
  g.fillRect(60, 60, W - 120, HT - 120);
  g.strokeStyle = '#0b0a08';
  g.lineWidth = 5;
  g.strokeRect(78, 78, W - 156, HT - 156);
  g.fillStyle = '#0b0a08';
  const say = (text: string, x: number, y: number, font: string, width = W - 260) => ((g.font = font), g.fillText(fit(g, text, width), x, y));
  return {
    say,
    rule: (y: number, h = 2) => g.fillRect(130, y, W - 260, h),
    async cover(id: string | null, x: number, y: number, side: number) {
      const url = id ? await coverUrl(id) : null, art = url ? await image(url) : null;
      if (!art) return;
      const s = Math.min(art.width, art.height);
      g.drawImage(art, (art.width - s) / 2, (art.height - s) / 2, s, s, x, y, side, side);
      g.strokeRect(x, y, side, side);
    },
    list(head: string, lines: string[], y: number, step = 62) {
      say(head, 130, y, `800 36px ${KICK}`);
      lines.forEach((l, i) => {
        say(String(i + 1), 130, y + 66 + i * step, `800 42px ${TITLE}`);
        say(l, 190, y + 66 + i * step, `600 38px ${UI}`, W - 330);
      });
    },
    done(): Promise<Blob> {
      say('CLEARSKY MUSIC JUKEBOX', 130, 1806, `800 28px ${KICK}`);
      return new Promise((ok, no) => c.toBlob((b) => (b ? ok(b) : no(new Error('The picture could not be made.'))), 'image/png'));
    },
  };
}

/** To the phone's share sheet, or to the downloads. What to say about it; null: nothing. */
export async function givePicture(make: () => Promise<Blob>, name: string): Promise<string | null> {
  try {
    const file = new File([await make()], name, { type: 'image/png' });
    if (matchMedia('(pointer: coarse)').matches && navigator.canShare?.({ files: [file] })) return await navigator.share({ files: [file] }), null;
    const url = URL.createObjectURL(file), a = document.createElement('a');
    a.href = url;
    a.download = file.name;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
    return 'The picture is in your downloads.';
  } catch (e) {
    return e instanceof DOMException && e.name === 'AbortError' ? null : 'The picture could not be made.';
  }
}

/** The year on one picture. */
export async function recapPicture(r: Recap): Promise<Blob> {
  const p = await sheet(), { say } = p;
  say('YOUR YEAR IN MUSIC', 130, 190, `800 38px ${KICK}`);
  say(String(r.year), 124, 350, `800 175px ${TITLE}`);
  await p.cover(r.songs[0]?.coverId ?? null, 640, 150, 300);
  p.rule(490, 4);
  p.rule(500);
  say(count(minutes(r.heard)), 130, 640, `800 120px ${TITLE}`, 560);
  say(minutes(r.heard) === 1 ? 'minute' : 'minutes', 130, 695, `600 36px ${UI}`);
  say(many(r.plays, 'play'), 690, 600, `700 42px ${UI}`, 260);
  say(`${count(r.days)} ${r.days === 1 ? 'day' : 'days'}`, 690, 660, `700 42px ${UI}`, 260);
  p.list('TOP SONGS', r.songs.filter((s) => s.plays).slice(0, 5).map((s) => `${s.t} · ${s.a}`), 800);
  p.list('TOP ARTISTS', r.artists.slice(0, 5).map((a) => a.name), 1220);
  p.rule(1600);
  say(r.type?.name ?? 'Your year in music', 130, 1680, `800 54px ${TITLE}`);
  const line = [r.streak.days > 1 ? `${r.streak.days} days in a row` : '', r.genres[0] ? `most of all ${r.genres[0].name}` : '', r.library.size >= 10 ? `${partOf(r.library.played, r.library.size)} of the library` : ''].filter(Boolean).join(' · ');
  say(line, 130, 1740, `500 32px ${UI}`);
  return p.done();
}
