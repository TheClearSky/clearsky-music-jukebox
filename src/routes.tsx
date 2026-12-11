import type { RouteObject } from 'react-router';
import { App } from './app/App';
import { Home } from './home/Home';
import { LibraryPage } from './library/ui/LibraryPage';
import { PickerPage } from './picker/PickerPage';
import { ProtoPage } from './proto/ProtoPage';

export const routes: RouteObject[] = [
  // The app, built from the M3 picks (R4).
  { path: '/', element: <App /> },
  // The M1 library screen, kept for comparison.
  { path: '/classic', element: <LibraryPage /> },
  // M3 design picker (live designs on the real library; picks saved in this browser).
  { path: '/picker', element: <PickerPage /> },
  // M3 R3 app-shell prototypes at full size.
  { path: '/proto/:id', element: <ProtoPage /> },
  // The M0 placeholder card, kept for reference until M3 replaces the look.
  { path: '/welcome', element: <Home /> },
];
