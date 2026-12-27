import { pop } from '@/ui/motion';
import { useBack } from '@/lib/back';
import { useEffect, useRef, useState } from 'react';
import { prefs, usePrefs } from '@/prefs/prefs';
import { toast } from '@/proto/kit';

/**
 * M9-R3 (2026-12-12: "can we have the sections toggle somewhere more accessible? is bottom bar too crowded? can
 * you come up with ideas"). Where the "sections on the seek bar" switch lives besides Settings. Every design also gets
 * the S key (with a toast), so the switch is one key away on a PC whatever is picked.
 *   a Bar button   - a "Sections" button beside Sound in the bar (PC widths; the phone bar stays as it is)
 *   b Line chip    - a small chip at the right end of the seek line, shown while the pointer is on the bar
 *   c Line menu    - right-click or long-press the seek line: a small paper menu "Hide sections" / "Show sections"
 *   d Now Playing  - a "Sections" switch in the Now Playing view, next to its seek bar
 */
export function flipSections(): void {
  const on = !prefs.get().seekSections;
  prefs.set({ seekSections: on });
  toast(on ? 'Sections on the seek bar' : 'Sections hidden (press S to bring them back)');
}

/** The S key (not while typing, not with Ctrl/Alt/Meta). */
export function SectionsKey() {
  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      if (e.key !== 's' && e.key !== 'S') return;
      if (e.ctrlKey || e.metaKey || e.altKey || e.repeat || e.defaultPrevented) return;
      const el = e.target as HTMLElement | null;
      if (el && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName))) return;
      e.preventDefault();
      flipSections();
    };
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, []);
  return null;
}

/** The sections glyph: a line in three coloured-looking pieces (drawn in currentColor). */
export const SectionsIcon = ({ size = 20 }: { size?: number }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden fill="currentColor">
    <rect x="2" y="10" width="5" height="4" rx="1" />
    <rect x="8.5" y="10" width="8" height="4" rx="1" />
    <rect x="18" y="10" width="4" height="4" rx="1" />
    <rect x="11.5" y="6" width="1.6" height="12" rx=".8" />
  </svg>
);

/** a: beside Sound in the bar (hidden on the narrow phone bar). */
export function BarSectionsButton() {
  const { seekSections } = usePrefs();
  return (
    <button type="button" onClick={flipSections} aria-pressed={seekSections} className={`pb-snd sx-tg-bar ${seekSections ? 'is-active' : ''}`} aria-label="Song sections on the seek bar (S)" title="Song sections (S)">
      <SectionsIcon />
      <span>Sections</span>
    </button>
  );
}

/** b: a chip at the right end of the seek line, shown while the pointer is on the bar (always on touch screens). */
export function LineChip() {
  const { seekSections } = usePrefs();
  return (
    <button type="button" onClick={flipSections} aria-pressed={seekSections} className={`sx-tg-chip ${seekSections ? 'is-on' : ''}`} aria-label="Song sections on the seek bar (S)">
      <SectionsIcon size={14} />
      {seekSections ? 'Sections' : 'Sections off'}
    </button>
  );
}

/** c: right-click or long-press (0.5 s) the seek line for a small menu. */
export function LineMenu() {
  const { seekSections } = usePrefs();
  const [at, setAt] = useState<{ x: number; y: number } | null>(null);
  const hold = useRef<{ t: ReturnType<typeof setTimeout>; x: number; y: number } | null>(null);
  useEffect(() => {
    const onLine = (el: EventTarget | null) => el instanceof Element && !!el.closest('.pb-seek, .sx-a');
    const ctx = (e: MouseEvent) => {
      if (!onLine(e.target)) return;
      e.preventDefault();
      setAt({ x: e.clientX, y: e.clientY });
    };
    const down = (e: PointerEvent) => {
      if (e.pointerType === 'mouse' || !onLine(e.target)) return;
      hold.current = { x: e.clientX, y: e.clientY, t: setTimeout(() => setAt({ x: e.clientX, y: e.clientY }), 500) };
    };
    const cancel = (e: PointerEvent) => {
      const h = hold.current;
      if (h && (e.type !== 'pointermove' || Math.hypot(e.clientX - h.x, e.clientY - h.y) > 8)) (clearTimeout(h.t), (hold.current = null));
    };
    document.addEventListener('contextmenu', ctx);
    document.addEventListener('pointerdown', down);
    document.addEventListener('pointermove', cancel);
    document.addEventListener('pointerup', cancel);
    return () => {
      document.removeEventListener('contextmenu', ctx);
      document.removeEventListener('pointerdown', down);
      document.removeEventListener('pointermove', cancel);
      document.removeEventListener('pointerup', cancel);
    };
  }, []);
  useBack(!!at, () => setAt(null));
  useEffect(() => {
    if (!at) return;
    const close = (e: Event) => !(e.target instanceof Element && e.target.closest('.sx-tg-menu')) && setAt(null);
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && setAt(null);
    document.addEventListener('pointerdown', close);
    document.addEventListener('keydown', esc);
    return () => (document.removeEventListener('pointerdown', close), document.removeEventListener('keydown', esc));
  }, [at]);
  if (!at) return null;
  return (
    <div ref={pop} className="sx-tg-menu" role="menu" style={{ left: Math.min(at.x, window.innerWidth - 200), top: at.y - 8 }}>
      <button type="button" role="menuitem" autoFocus onClick={() => (flipSections(), setAt(null))}>
        <SectionsIcon size={14} />
        {seekSections ? 'Hide sections' : 'Show sections'}
        <kbd>S</kbd>
      </button>
    </div>
  );
}

/** d: a switch in the Now Playing view. */
export function NowPlayingSwitch() {
  const { seekSections } = usePrefs();
  return (
    <div className="sx-tg-np">
      <button type="button" role="switch" aria-checked={seekSections} onClick={flipSections} className={seekSections ? 'is-on' : ''}>
        <SectionsIcon size={15} />
        Sections on the seek bar
        <span className="sx-tg-knob" aria-hidden />
      </button>
    </div>
  );
}
