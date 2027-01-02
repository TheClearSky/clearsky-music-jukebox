import { z } from 'zod';
import { featurePrefs } from '@/prefs/feature';

/** Voice on this device. */
export const voicePrefs = featurePrefs('voice', {
  headphones: z.boolean().default(false),
  /** Push to talk. */
  ptt: z.boolean().default(false),
  /** The music while somebody talks. */
  duck: z.enum(['off', 'little', 'lot']).default('little'),
  mic: z.string().default(''),
  speaker: z.string().default(''),
  musicToo: z.boolean().default(false),
  /** On a slow line: the voices stay, also when the music runs short. */
  keep: z.boolean().default(false),
});
