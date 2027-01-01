import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { createHashRouter, RouterProvider } from 'react-router';
import '@fontsource-variable/cinzel/wght.css';
import '@fontsource/cormorant-garamond/latin-500.css';
import '@fontsource/cormorant-garamond/latin-600.css';
import '@fontsource/cormorant-sc/latin-600.css';
import '@fontsource/barlow-condensed/latin-500.css';
import '@fontsource/barlow-condensed/latin-600.css';
import '@fontsource/barlow-condensed/latin-800.css';
import '@fontsource/shippori-mincho-b1/latin-800.css';
import { routes } from './routes';
import './index.css';
// M14 leftovers: touch targets + short-screen room (two switches in app/phoneFit.ts)
import './app/phoneFit';
import './app/install';
import { startOffline } from './app/installWorker';
import { toast } from './proto/kit';

// Hash routing: GitHub Pages has no SPA fallback, so a deep link must live in the #fragment.
const router = createHashRouter(routes);

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <RouterProvider router={router} />
  </StrictMode>,
);

// Opens without internet after one visit (public/session-sw.js). Not in the dev server.
if (import.meta.env.PROD) startOffline(toast);
