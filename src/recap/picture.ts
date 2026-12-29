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

/** The year on one picture (1080 x 1920), drawn here; nothing is sent anywhere. */
export async function recapPicture(r: Recap): Promise<Blob> {
  const W = 1080, HT = 1920, c = document.createElement('canvas');
  c.width = W;
  c.height = HT;
  const g = c.getContext('2d')!;
  const title = "'Shippori Mincho B1', Georgia, serif", kick = "'Barlow Condensed', 'Arial Narrow', sans-serif", ui = "system-ui, 'Segoe UI', Roboto, sans-serif";
  await Promise.all([document.fonts?.load(`800 60px ${title}`), document.fonts?.load(`800 30px ${kick}`)]).catch(() => {});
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
  say('YOUR YEAR IN MUSIC', 130, 190, `800 38px ${kick}`);
  say(String(r.year), 124, 350, `800 175px ${title}`);
  const top = r.songs[0], url = top?.coverId ? await coverUrl(top.coverId) : null, art = url ? await image(url) : null;
  if (art) {
    const side = Math.min(art.width, art.height);
    g.drawImage(art, (art.width - side) / 2, (art.height - side) / 2, side, side, 640, 150, 300, 300);
    g.strokeRect(640, 150, 300, 300);
  }
  g.fillRect(130, 490, W - 260, 4);
  g.fillRect(130, 500, W - 260, 2);
  say(count(minutes(r.heard)), 130, 640, `800 120px ${title}`, 560);
  say(minutes(r.heard) === 1 ? 'minute' : 'minutes', 130, 695, `600 36px ${ui}`);
  say(many(r.plays, 'play'), 690, 600, `700 42px ${ui}`, 260);
  say(`${count(r.days)} ${r.days === 1 ? 'day' : 'days'}`, 690, 660, `700 42px ${ui}`, 260);
  const list = (head: string, lines: string[], y: number) => {
    say(head, 130, y, `800 36px ${kick}`);
    lines.forEach((l, i) => {
      say(String(i + 1), 130, y + 66 + i * 62, `800 42px ${title}`);
      say(l, 190, y + 66 + i * 62, `600 38px ${ui}`, W - 330);
    });
  };
  list('TOP SONGS', r.songs.filter((s) => s.plays).slice(0, 5).map((s) => `${s.t} · ${s.a}`), 800);
  list('TOP ARTISTS', r.artists.slice(0, 5).map((a) => a.name), 1220);
  g.fillRect(130, 1600, W - 260, 2);
  say(r.type?.name ?? 'Your year in music', 130, 1680, `800 54px ${title}`);
  const line = [r.streak.days > 1 ? `${r.streak.days} days in a row` : '', r.genres[0] ? `most of all ${r.genres[0].name}` : '', r.library.size >= 10 ? `${partOf(r.library.played, r.library.size)} of the library` : ''].filter(Boolean).join(' · ');
  say(line, 130, 1740, `500 32px ${ui}`);
  say('CLEARSKY MUSIC JUKEBOX', 130, 1806, `800 28px ${kick}`);
  return new Promise((ok, no) => c.toBlob((b) => (b ? ok(b) : no(new Error('The picture could not be made.'))), 'image/png'));
}
