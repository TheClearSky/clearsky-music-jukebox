import { useEffect, useMemo, useRef, useState } from 'react';
import { formatDuration } from '@/lib/format';
import type { Track } from '@/library/model';
import { Cover } from '@/library/ui/Cover';
import { byTitle, groupArtists, type ArtistGroup } from '@/library/ui/groups';
import { VirtualList } from '@/library/ui/VirtualList';
import './variants.css';

export type VariantProps = { tracks: readonly Track[] };

const hours = (tracks: readonly Track[]) => Math.round(tracks.reduce((s, t) => s + t.durationMs, 0) / 3_600_000);

/* ===================== A. Title Card Deck ===================== */
export function TitleCardDeck({ tracks }: VariantProps) {
  const [tab, setTab] = useState<'artists' | 'songs'>('artists');
  const artists = useMemo(() => groupArtists(tracks).slice(0, 60), [tracks]);
  const songs = useMemo(() => [...tracks].sort(byTitle).slice(0, 60), [tracks]);
  return (
    <div className="v-root va">
      <div className="v-scroll v-gilt-scroll">
        <header className="va-titlecard">
          <p className="va-kicker">Library · {tracks.length} songs · {hours(tracks)} hours</p>
          <h1 className="va-title">Your Music</h1>
          <span className="va-rank" aria-hidden>{tracks.length}</span>
          <span className="va-strap" aria-hidden />
        </header>
        <nav className="va-tabs">
          {(['artists', 'songs'] as const).map((t) => (
            <button key={t} type="button" className="va-tab" aria-current={tab === t} onClick={() => setTab(t)}>
              {t}
            </button>
          ))}
        </nav>
        <div className="va-deck" key={tab}>
          {tab === 'artists'
            ? artists.map((a, i) => (
                <article key={a.key} className="va-card" style={{ ['--i' as string]: i }}>
                  <span className="va-index">{a.tracks.length}</span>
                  <div className="va-window"><Cover coverId={a.coverId} size={160} label={a.artist} fill /></div>
                  <h3 className="va-name">{a.artist}</h3>
                  <p className="va-foot"><span>{a.tracks.length === 1 ? '1 song' : `${a.tracks.length} songs`}</span><span>✦</span></p>
                </article>
              ))
            : songs.map((t, i) => (
                <article key={t.fileKey} className="va-card" style={{ ['--i' as string]: i }}>
                  <span className="va-index">{formatDuration(t.durationMs)}</span>
                  <div className="va-window"><Cover coverId={t.coverId} size={160} label={t.title} fill /></div>
                  <h3 className="va-name">{t.title}</h3>
                  <p className="va-foot"><span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{t.artist}</span><span>✦</span></p>
                </article>
              ))}
        </div>
      </div>
    </div>
  );
}

/* ===================== B. Crystal Line ===================== */
export function CrystalLine({ tracks }: VariantProps) {
  const stations = useMemo(() => groupArtists(tracks).slice(0, 40), [tracks]);
  return (
    <div className="v-root vb">
      <div className="v-scroll v-gilt-scroll">
        <header className="vb-head">
          <p className="vb-kicker">The line of your library</p>
          <h1 className="vb-title">{stations.length} artists, {tracks.length} songs</h1>
        </header>
        <div className="vb-line">
          <div className="vb-path" aria-hidden />
          {stations.map((a, i) => (
            <section key={a.key} className="vb-station" style={{ ['--i' as string]: i }}>
              <button type="button" aria-label={`Play ${a.artist}`} className={`vb-node${i === 0 ? ' is-next' : ''}`} />
              <div className="vb-artist">
                <h3>{a.artist}</h3>
                <span className="vb-count">{a.tracks.length} {a.tracks.length === 1 ? 'song' : 'songs'}</span>
              </div>
              <div className="vb-songs">
                {a.tracks.slice(0, 6).map((t) => (
                  <span key={t.fileKey} className="vb-song">
                    <Cover coverId={t.coverId} size={26} label={t.title} className="rounded-full" />
                    <span>{t.title}</span>
                  </span>
                ))}
              </div>
            </section>
          ))}
        </div>
      </div>
    </div>
  );
}

/* ===================== C. Night Codex ===================== */
export function NightCodex({ tracks }: VariantProps) {
  const songs = useMemo(() => [...tracks].sort(byTitle), [tracks]);
  return (
    <div className="v-root vc">
      <div className="vc-sheet" style={{ display: 'flex', flexDirection: 'column' }}>
        <span className="vc-nib" style={{ left: 14, top: 14 }} />
        <span className="vc-nib" style={{ right: 14, top: 14 }} />
        <span className="vc-nib" style={{ left: 14, bottom: 14 }} />
        <span className="vc-nib" style={{ right: 14, bottom: 14 }} />
        <header className="vc-head">
          <span className="vc-num">{tracks.length}</span>
          <div>
            <p className="vc-caps">The codex of songs</p>
            <p className="vc-title">Every song, in order</p>
          </div>
        </header>
        <div className="vc-cols vc-th"><span style={{ textAlign: 'right' }}>No.</span><span>Title</span><span className="vc-artist-col">Artist</span><span style={{ textAlign: 'right' }}>Time</span></div>
        <VirtualList
          items={songs}
          rowHeight={55}
          className="v-gilt-scroll min-h-0 flex-1"
          render={(t, i) => (
            <div className="vc-cols vc-row">
              <span className="vc-idx">{String(i + 1).padStart(3, '0')}</span>
              <span className="vc-cell" style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
                <Cover coverId={t.coverId} size={36} label={t.title} />
                <span className="vc-cell" style={{ minWidth: 0 }}>
                  <span className="vc-cell" style={{ display: 'block' }}>{t.title}</span>
                  <span className="vc-sub">{t.artist}</span>
                </span>
              </span>
              <span className="vc-cell vc-artist-col" style={{ color: '#b399cb', fontSize: 13 }}>{t.artist}{t.featuring.length ? ` · feat. ${t.featuring.join(', ')}` : ''}</span>
              <span className="vc-dur">{formatDuration(t.durationMs)}</span>
            </div>
          )}
        />
      </div>
    </div>
  );
}

/* ===================== D. Constellation ===================== */
function hash(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return h >>> 0;
}

type Star = { a: ArtistGroup; x: number; y: number; r: number };

export function Constellation({ tracks }: VariantProps) {
  const ref = useRef<HTMLCanvasElement>(null);
  const [picked, setPicked] = useState<ArtistGroup | null>(null);
  const artists = useMemo(() => groupArtists(tracks), [tracks]);
  // Edges: real collaborations (main artist <-> featured artist), weighted by songs together.
  const edges = useMemo(() => {
    const m = new Map<string, { a: string; b: string; n: number }>();
    for (const t of tracks)
      for (const f of t.featuring) {
        const [a, b] = [t.artist.toLowerCase(), f.toLowerCase()].sort();
        const k = `${a}\u0000${b}`;
        const e = m.get(k) ?? { a, b, n: 0 };
        e.n++;
        m.set(k, e);
      }
    return [...m.values()];
  }, [tracks]);
  const starsRef = useRef<Star[]>([]);

  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d')!;
    let raf = 0;
    const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
    const bg = Array.from({ length: 260 }, (_, i) => ({ x: (hash(`bg${i}`) % 10000) / 10000, y: (hash(`by${i}`) % 10000) / 10000, p: (hash(`bp${i}`) % 1000) / 1000 }));
    const layout = () => {
      const dpr = Math.min(devicePixelRatio, 2);
      const w = canvas.clientWidth, h = canvas.clientHeight;
      canvas.width = w * dpr;
      canvas.height = h * dpr;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      // Wide: the sky fills the left 62 % (the panel is on the right). Narrow: the full width, top 60 % (panel at the bottom).
      const area = w <= 640 ? { x: 16, y: 70, w: w - 32, h: h * 0.6 - 80 } : { x: 40, y: 90, w: Math.max(200, w * 0.62 - 40), h: h - 140 };
      // Golden-angle spiral by song count: the biggest artists sit in the middle, each angle jittered by name.
      starsRef.current = artists.slice(0, 220).map((a, i) => {
        const t = Math.sqrt((i + 0.5) / Math.min(artists.length, 220));
        const ang = i * 2.39996 + ((hash(a.key) % 1000) / 1000) * 0.6;
        return { a, x: area.x + area.w / 2 + Math.cos(ang) * t * area.w * 0.5, y: area.y + area.h / 2 + Math.sin(ang) * t * area.h * 0.5, r: 1.6 + Math.sqrt(a.tracks.length) * 1.9 };
      });
    };
    const draw = (time: number) => {
      const w = canvas.clientWidth, h = canvas.clientHeight;
      ctx.clearRect(0, 0, w, h);
      for (const s of bg) {
        // Slow breathing (0.08-0.15 Hz), never a twinkle strobe.
        const a = 0.25 + 0.2 * Math.sin(time / 1000 * (0.5 + s.p * 0.45) + s.p * 6.28);
        ctx.fillStyle = `rgba(190,196,249,${reduced ? 0.3 : a})`;
        ctx.beginPath();
        ctx.arc(s.x * w, s.y * h, 1.1, 0, Math.PI * 2);
        ctx.fill();
      }
      const byKey = new Map(starsRef.current.map((s) => [s.a.key, s]));
      ctx.lineWidth = 1;
      for (const e of edges) {
        const a = byKey.get(e.a), b = byKey.get(e.b);
        if (!a || !b) continue;
        const hot = picked && (picked.key === e.a || picked.key === e.b);
        ctx.strokeStyle = hot ? 'rgba(111,227,255,.85)' : `rgba(111,227,255,${0.18 + Math.min(e.n, 3) * 0.08})`;
        ctx.beginPath();
        ctx.moveTo(a.x, a.y);
        ctx.lineTo(b.x, b.y);
        ctx.stroke();
      }
      for (const s of starsRef.current) {
        const isPicked = picked?.key === s.a.key;
        const g = ctx.createRadialGradient(s.x, s.y, 0, s.x, s.y, s.r * 3.2);
        g.addColorStop(0, isPicked ? 'rgba(111,227,255,.9)' : 'rgba(244,226,166,.95)');
        g.addColorStop(0.35, isPicked ? 'rgba(111,227,255,.35)' : 'rgba(217,169,60,.35)');
        g.addColorStop(1, 'rgba(217,169,60,0)');
        ctx.fillStyle = g;
        ctx.beginPath();
        ctx.arc(s.x, s.y, s.r * 3.2, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = isPicked ? '#e8fbff' : '#fff6d6';
        ctx.beginPath();
        ctx.arc(s.x, s.y, Math.max(1.2, s.r * 0.55), 0, Math.PI * 2);
        ctx.fill();
      }
      // Labels: biggest stars first; a label that would overlap one already placed is skipped
      // (the selected star always gets its label).
      ctx.font = '600 12px system-ui, sans-serif';
      ctx.textBaseline = 'middle';
      const placed: { x: number; y: number; w: number; h: number }[] = [];
      const order = [...starsRef.current.slice(0, 60)];
      const sel = picked ? starsRef.current.find((s) => s.a.key === picked.key) : undefined;
      if (sel) order.unshift(sel);
      for (const s of order) {
        const w = ctx.measureText(s.a.artist).width;
        const box = { x: s.x + s.r * 1.4 + 4, y: s.y - 9, w: w + 6, h: 18 };
        if (placed.some((p) => box.x < p.x + p.w && p.x < box.x + box.w && box.y < p.y + p.h && p.y < box.y + box.h)) continue;
        placed.push(box);
        ctx.fillStyle = sel === s ? '#e8fbff' : 'rgba(244,241,232,.82)';
        ctx.fillText(s.a.artist, s.x + s.r * 1.4 + 6, s.y);
      }
      if (!reduced) raf = requestAnimationFrame(draw);
    };
    layout();
    raf = requestAnimationFrame(draw);
    const ro = new ResizeObserver(layout);
    ro.observe(canvas);
    return () => {
      cancelAnimationFrame(raf);
      ro.disconnect();
    };
  }, [artists, edges, picked]);

  const onClick = (e: React.MouseEvent<HTMLCanvasElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    const x = e.clientX - r.left, y = e.clientY - r.top;
    let best: Star | null = null, bestD = 22;
    for (const s of starsRef.current) {
      const d = Math.hypot(s.x - x, s.y - y) - s.r * 2;
      if (d < bestD) (best = s), (bestD = d);
    }
    setPicked(best?.a ?? null);
  };

  const show = picked ?? artists[0] ?? null;
  return (
    <div className="v-root vd">
      <canvas ref={ref} onClick={onClick} style={{ cursor: 'pointer' }} aria-label="Artists as a star map" />
      <div className="vd-titlebar">
        <p style={{ font: "600 12px/1 'Cinzel Variable', serif", letterSpacing: '.3em', color: '#826ab7', textTransform: 'uppercase' }}>Your sky</p>
        <h1 style={{ font: "600 30px/1.2 'Cormorant Garamond', serif", color: '#f4e2a6', marginTop: 6 }}>{artists.length} artists · {edges.length} collaborations</h1>
      </div>
      {show && (
        <aside className="vd-panel v-gilt-scroll" key={show.key} style={{ animation: 'v-fade-up .3s cubic-bezier(.2,.8,.2,1) both' }}>
          <p style={{ font: "600 11px/1 'Cinzel Variable', serif", letterSpacing: '.3em', color: '#6fe3ff', textTransform: 'uppercase' }}>{picked ? 'Selected star' : 'Brightest star'}</p>
          <h2 style={{ font: "600 26px/1.15 'Cormorant Garamond', serif", color: '#f4f1e8', marginTop: 8 }}>{show.artist}</h2>
          <p style={{ fontSize: 12, color: '#9c8fbf', marginTop: 2 }}>{show.tracks.length} songs</p>
          <div style={{ marginTop: 14, display: 'grid', gap: 10 }}>
            {show.tracks.slice(0, 30).map((t) => (
              <div key={t.fileKey} style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 0 }}>
                <Cover coverId={t.coverId} size={36} label={t.title} />
                <div style={{ minWidth: 0 }}>
                  <p style={{ fontSize: 13, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{t.title}</p>
                  <p style={{ fontSize: 11, color: '#9c8fbf' }}>{formatDuration(t.durationMs)}</p>
                </div>
              </div>
            ))}
          </div>
        </aside>
      )}
      <p className="vd-hint">Tap a star · lines are songs made together</p>
    </div>
  );
}

/* ===================== E. Gallery ===================== */
export function Gallery({ tracks }: VariantProps) {
  const recent = useMemo(() => [...tracks].sort((a, b) => b.lastModified - a.lastModified).slice(0, 24), [tracks]);
  const top = useMemo(() => groupArtists(tracks).slice(0, 18), [tracks]);
  const lyrics = useMemo(() => tracks.filter((t) => t.plainLyrics).slice(0, 24), [tracks]);
  const Item = ({ coverId, title, sub }: { coverId: string | null; title: string; sub: string }) => (
    <div className="ve-item">
      <div className="ve-frame"><div><Cover coverId={coverId} size={166} label={title} fill /></div></div>
      <p className="ve-t">{title}</p>
      <p className="ve-a">{sub}</p>
    </div>
  );
  return (
    <div className="v-root ve">
      <div className="v-scroll v-gilt-scroll">
        <section className="ve-row">
          <h2>Recently added</h2>
          <p>The newest files in your folder</p>
          <div className="ve-shelf">{recent.map((t) => <Item key={t.fileKey} coverId={t.coverId} title={t.title} sub={t.artist} />)}</div>
        </section>
        <section className="ve-row">
          <h2>Artists you keep the most of</h2>
          <p>Most songs in your library</p>
          <div className="ve-shelf">{top.map((a) => <Item key={a.key} coverId={a.coverId} title={a.artist} sub={`${a.tracks.length} songs`} />)}</div>
        </section>
        <section className="ve-row">
          <h2>Songs with lyrics</h2>
          <p>Lyrics found inside the files: {tracks.filter((t) => t.plainLyrics).length} songs</p>
          <div className="ve-shelf">{lyrics.map((t) => <Item key={t.fileKey} coverId={t.coverId} title={t.title} sub={t.artist} />)}</div>
        </section>
      </div>
    </div>
  );
}
