import { lazy, Suspense } from 'react';

// (the same key as in a session; its code comes only when Settings is open)
const CopyLogButton = lazy(() => import('@/together/ui/parts').then((m) => ({ default: m.CopyLogButton })));

/** Settings: the debug log without a session too (2027-01-01 "no way to copy debug log" when alone). */
export function DebugLogRow() {
  return (
    <section>
      <h3 className="px-cap">Something went wrong?</h3>
      <p className="text-sm text-lilac">The debug log says what the player did since this page opened. It has no song names, and it goes nowhere until you paste it.</p>
      <div className="mt-2 min-h-10">
        <Suspense fallback={null}>
          <CopyLogButton look="px-pill" />
        </Suspense>
      </div>
    </section>
  );
}
