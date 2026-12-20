import { useEffect, useState } from 'react';
import { HoverTip } from '../HoverTip';
import { FACET_LABEL, type FacetKind } from '@/library/filters';

/**
 * A chosen filter whose artist, genre, playlist or folder is not in the library any more (2026-12-20: "any missing data
 * should just appear red with hover ... allow user to keep it or remove, red filters are ignored"). Red with a "!", never
 * a colour alone; hover, focus or a tap says why and offers Keep or Remove.
 */
const WHY: Partial<Record<FacetKind, string>> = {
  artist: 'No song in your library is by this artist now.',
  genre: 'No song in your library has this genre now.',
  playlist: 'This playlist was deleted.',
  folder: 'This folder is not linked any more, or it has no songs.',
};
const whyMissing = (kind: FacetKind) => WHY[kind] ?? 'This choice does not exist any more.';

export function MissingFilter({ kind, label, className, onRemove }: { kind: FacetKind; label: string; className: string; onRemove: () => void }) {
  return (
    <HoverTip
      className={`${className} is-missing`}
      actions
      label={`${FACET_LABEL[kind]}: ${label}. Not in your library, skipped. Keep or remove`}
      trigger={
        <>
          <span className="fx-missing-i" aria-hidden>
            !
          </span>
          <span className="fx-token-l">{label}</span>
        </>
      }
    >
      {(close) => (
        <>
          <span className="tg-tip-p">
            <b>
              {FACET_LABEL[kind]}: {label}
            </b>
          </span>
          <span className="tg-tip-p">{whyMissing(kind)} This filter is skipped. If you keep it, it works again once it is back.</span>
          <span className="fx-missing-keys">
            <button type="button" className="fs-key" onClick={close}>
              Keep
            </button>
            <button type="button" className="fs-key is-ink" onClick={() => (close(), onRemove())}>
              Remove
            </button>
          </span>
        </>
      )}
    </HoverTip>
  );
}

/** True once `ready` has held for a moment: a library still loading must not flash red. */
export function useSettled(ready: boolean, ms = 400): boolean {
  const [on, setOn] = useState(false);
  useEffect(() => {
    if (!ready) return void setOn(false);
    const t = setTimeout(() => setOn(true), ms);
    return () => clearTimeout(t);
  }, [ready, ms]);
  return on;
}
