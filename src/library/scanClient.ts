import type { Track } from './model';
import type { ScanProgress } from './scan';
import type { ScanMessage, ScanRequest } from './scanner.worker';

export type ScanHandle = {
  cancel(): void;
  done: Promise<{ progress: ScanProgress & { unreadable: number }; trackCount: number }>;
};

/** Start a scan in a fresh worker. `onProgress` fires at most every 200 ms; `onBatch` after each saved batch of new or
 * changed tracks (about 25 at a time). */
export function startScan(
  source: { folderId: string; handle?: FileSystemDirectoryHandle; files?: File[] },
  onProgress: (p: ScanProgress) => void,
  onBatch?: (tracks: Track[]) => void,
): ScanHandle {
  const worker = new Worker(new URL('./scanner.worker.ts', import.meta.url), { type: 'module', name: 'library-scan' });
  const done = new Promise<{ progress: ScanProgress & { unreadable: number }; trackCount: number }>((resolve, reject) => {
    worker.onmessage = (e: MessageEvent<ScanMessage>) => {
      const m = e.data;
      if (m.type === 'progress') onProgress(m.progress);
      else if (m.type === 'batch') onBatch?.(m.tracks);
      else if (m.type === 'done') {
        resolve({ progress: m.progress, trackCount: m.trackCount });
        worker.terminate();
      } else {
        reject(new Error(m.message));
        worker.terminate();
      }
    };
    worker.onerror = (e) => {
      reject(new Error(e.message || 'The scanner stopped unexpectedly.'));
      worker.terminate();
    };
  });
  const req: ScanRequest = { type: 'scan', ...source };
  worker.postMessage(req);
  return { cancel: () => worker.postMessage({ type: 'cancel' } satisfies ScanRequest), done };
}
