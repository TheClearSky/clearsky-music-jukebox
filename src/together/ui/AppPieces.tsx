import { TogetherEngine } from './parts';
import { DeckLink } from './deckLink';
import { SharedStrip, TogetherSeal, TogetherSealPopover } from './VariantSeal';
import { TalkRoot } from './session/TalkRoot';
import { ReactRoot } from './session/ReactRoot';
import { VoiceRoot } from './session/VoiceRoot';
import { GuestToasts, HostToasts } from './PowersPanel';

/**
 * M10 Listen together in the app (picked m10r1-c, 2026-12-13, with notes; see App.tsx). A LAZY chunk: the app
 * loads it through inApp.tsx, so the entry chunk does not grow and the peer library stays in its own chunk until a
 * Together surface opens.
 *   card  the engine (invite code pick-up, a session to resume after a reload) and the ink strip
 *   corner  the seal
 *   root  the seal's popover (opens like the Lyrics popover)
 */
export function TogetherCardPieces() {
  return (
    <>
      <TogetherEngine />
      <DeckLink />
      {/* M12 D5: the host's toast per guest change (Undo); the guest's answers and "Ask" offers */}
      <HostToasts />
      <GuestToasts />
      <SharedStrip />
    </>
  );
}

export const TogetherCornerPieces = TogetherSeal;

export function TogetherRootPieces() {
  return (
    <>
      <TogetherSealPopover />
      <TalkRoot />
      <ReactRoot />
      <VoiceRoot />
    </>
  );
}
