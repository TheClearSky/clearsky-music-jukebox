import { useEffect, useMemo, useRef, useState } from 'react';
import { filtersName, isEmptyPreset, PRESET_SHOW_DEFAULT, savedAs, uniqueName, useFilterPresets } from './filterPresets';
import { savePresetNow, songsWord, type FilterSaveCtx } from './FilterSave';

// The "Save these filters" form (M11 WP3), in its own LAZY chunk since M14 item 13 (2026-12-19): it opens only from a
// Save key, so the app's main chunk does not carry it. FilterSaveHost (FilterSave.tsx) mounts it inside its PaperPop.

export default function PresetForm({ ctx, onDone }: { ctx: FilterSaveCtx; onDone: () => void }) {
  const st = useFilterPresets();
  const suggested = useMemo(() => uniqueName(filtersName(ctx.filters, ctx.label, ctx.query), st.presets.map((p) => p.name)), [ctx.filters, ctx.label, ctx.query, st.presets]);
  const [name, setName] = useState(suggested);
  const [show, setShow] = useState(PRESET_SHOW_DEFAULT);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => input.current?.select(), []);
  const empty = isEmptyPreset(ctx.filters, ctx.query);
  // (read once, as the form opens: saving must not turn it into "already saved" while it closes)
  const [same] = useState(() => savedAs(st.presets, ctx.filters, ctx.query));
  const submit = async () => {
    if (empty || same) return;
    await savePresetNow(ctx, name, show);
    onDone();
  };
  return (
    <form
      className="fs-form"
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
    >
      <p className="ph-paper-h">Save these filters</p>
      <label className="fs-field">
        <span>Name</span>
        <input ref={input} className="fs-input" value={name} maxLength={80} onChange={(e) => setName(e.target.value)} aria-label="Name of these filters" />
      </label>
      <label className="fs-check">
        <input type="checkbox" checked={show} onChange={(e) => setShow(e.target.checked)} />
        <span className="fs-box" aria-hidden>
          {show ? '✓' : ''}
        </span>
        <span>
          Also show in Playlists
          <small>A live playlist: its songs are found again from these filters each time</small>
        </span>
      </label>
      <p className="fs-form-note">{empty ? 'No filters are on yet.' : same ? `These filters are already saved as “${same.name}”.` : `${songsWord(ctx.shown.length)} match now. Apply them again in one tap from Your filters.`}</p>
      <div className="fs-form-keys">
        <button type="button" className="fs-key" onClick={onDone}>
          Cancel
        </button>
        <button type="submit" className="fs-key is-ink" disabled={empty || !!same}>
          Save filters
        </button>
      </div>
    </form>
  );
}
