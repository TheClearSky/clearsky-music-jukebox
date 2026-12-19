import { Navigate, type RouteObject } from 'react-router';
import { App } from './app/App';
import { ListenRoute } from './together/ui/ListenRoute';

// Local-only routes (design rounds and tools) live in devRoutes.tsx, which is never published. The glob finds it when
// the file is here and finds nothing in the published copy, so this one file builds both ways and can ship.
const devModules = import.meta.glob<{ devRoutes: RouteObject[] }>('./devRoutes.tsx', { eager: true });
const devRoutes = Object.values(devModules)[0]?.devRoutes ?? [];

export const routes: RouteObject[] = [
  // The app, built from the M3 picks (R4).
  { path: '/', element: <App /> },
  // M10 Listen together: an invite link (keeps the code for the Join form; never joins by itself).
  { path: '/listen/:code', element: <ListenRoute /> },
  ...devRoutes,
  // Anything else (an old #/picker or #/proto link from before release 2) goes to the app, not the router's error page.
  { path: '*', element: <Navigate to="/" replace /> },
];
