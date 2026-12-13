import { startClap } from './clap/clapService';
import { startSignalMaths } from './signalService';

/** M5: wire the background measuring to its Settings switches (idempotent; useBoot calls it once the library is in). */
export function startUnderstanding(): void {
  startSignalMaths();
  startClap();
}
