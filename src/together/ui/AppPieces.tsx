import { TogetherEngine } from './parts';
import { SharedStrip, TogetherSeal, TogetherSealPopover } from './VariantSeal';

/**
 * M10 Listen together in the app (picked m10r1-c, 2026-12-13, with notes; see App.tsx). A LAZY chunk: the app
 * loads it through inApp.tsx, so the entry chunk does not grow and the peer library stays in its own chunk until a
 * Together surface opens.
 *   card  the engine (invite code pick-up, a session to resume after a reload), the seal and the ink strip
 *   root  the seal's popover (opens like the Lyrics popover)
 */
export function TogetherCardPieces() {
  return (
    <>
      <TogetherEngine />
      <TogetherSeal />
      <SharedStrip />
    </>
  );
}

export function TogetherRootPieces() {
  return <TogetherSealPopover />;
}
