import { lazy } from 'react';
import { defineSlot } from '@/proto/slots/slot';

// A recap is kept for 30 days: old ones go also on a device that never opens Playlists. (Long after the start, and quietly.)
if (typeof window !== 'undefined') setTimeout(() => void import('./kept').then((m) => m.sweepNow()).catch(() => {}), 30_000);

export default defineSlot({ name: 'recap', settings: [{ at: 'year', View: lazy(() => import('./kept').then((m) => ({ default: m.RecapSettings }))) }] });
