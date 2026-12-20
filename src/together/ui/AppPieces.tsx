import { TogetherEngine } from './parts';
import { DeckLink } from './deckLink';
import { MixSeed } from './session/seed';
import { SharedStrip, TogetherSeal, TogetherSealPopover } from './VariantSeal';
import { GuestToasts, HostToasts } from './PowersPanel';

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
      <DeckLink />
      <MixSeed />
      {/* M12 D5: the host's toast per guest change (Undo); the guest's answers and "Ask" offers */}
      <HostToasts />
      <GuestToasts />
      <TogetherSeal />
      <SharedStrip />
    </>
  );
}

export function TogetherRootPieces() {
  return <TogetherSealPopover />;
}
