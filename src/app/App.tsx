import { ProtoA3 } from '@/proto/ProtoA3';

/**
 * The app as Deepak picked it in M3 (R4, 2026-12-12):
 *   shell   R3b A x E hybrid with the `glow` bar (cover-coloured)
 *   filters R3d a: tokens in the search + "+ Filter" sentence with paper menus
 *   sound   R3x a + caption ("SoundFinal")
 *   stage   R3u2 b Balanced (profile j: R3t B's Pressed Vinyl, smoke all round, layered drive)
 *   cards   square-ish (R3w note "too rounded")
 * The prototypes stay at #/proto/<id> and #/picker; the old M1 library screen is at #/classic.
 */
export function App() {
  return (
    <div className="h-full">
      <ProtoA3 mode="tokens" sentence="paper" soundVariant="final" square stageVariant="j" />
    </div>
  );
}
