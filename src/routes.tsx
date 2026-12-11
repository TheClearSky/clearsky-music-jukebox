import type { RouteObject } from 'react-router';
import { Home } from './home/Home';
import { LibraryPage } from './library/ui/LibraryPage';
import { PickerPage } from './picker/PickerPage';
import { ProtoPage } from './proto/ProtoPage';

export const routes: RouteObject[] = [
  { path: '/', element: <LibraryPage /> },
  // M3 design picker (live designs on the real library; picks saved in this browser).
  { path: '/picker', element: <PickerPage /> },
  // M3 R3 app-shell prototypes at full size.
  { path: '/proto/:id', element: <ProtoPage /> },
  // The M0 placeholder card, kept for reference until M3 replaces the look.
  { path: '/welcome', element: <Home /> },
];
