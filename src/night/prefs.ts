import { z } from 'zod';
import { featurePrefs } from '@/prefs/feature';

/** The choices of the last evening. */
export const sleepPrefs = featurePrefs('sleep', {
  fade: z.union([z.literal(30), z.literal(120), z.literal(300)]).default(120),
  calmer: z.boolean().default(false),
  dark: z.boolean().default(false),
  own: z.number().int().min(1).max(480).default(20),
});
