import { lazy, Suspense } from 'react';

/** The app's Together pieces (m10r1-c, amended), loaded lazily: one small chunk, fetched after the shell renders. */
const pieces = () => import('./AppPieces');
const Card = lazy(() => pieces().then((m) => ({ default: m.TogetherCardPieces })));
const Corner = lazy(() => pieces().then((m) => ({ default: m.TogetherCornerPieces })));
const Root = lazy(() => pieces().then((m) => ({ default: m.TogetherRootPieces })));

/** In the title card's corner (ProtoA3 `cornerAddon`): the seal. */
export const TogetherInCorner = () => (
  <Suspense fallback={null}>
    <Corner />
  </Suspense>
);
/** In the title card (ProtoA3 `cardAddon`): in a session, the ink strip under the search. */
export const TogetherInCard = () => (
  <Suspense fallback={null}>
    <Card />
  </Suspense>
);
/** At the shell's root (ProtoA3 `rootAddon`): the seal's popover. */
export const TogetherInRoot = () => (
  <Suspense fallback={null}>
    <Root />
  </Suspense>
);
