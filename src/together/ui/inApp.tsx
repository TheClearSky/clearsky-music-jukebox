import { lazy, Suspense } from 'react';

/** The app's Together pieces (m10r1-c, amended), loaded lazily: one small chunk, fetched after the shell renders. */
const pieces = () => import('./AppPieces');
const Card = lazy(() => pieces().then((m) => ({ default: m.TogetherCardPieces })));
const Root = lazy(() => pieces().then((m) => ({ default: m.TogetherRootPieces })));

/** In the title card (ProtoA3 `cardAddon`): the seal and, in a session, the ink strip under the search. */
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
