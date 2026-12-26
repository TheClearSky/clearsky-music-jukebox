import { useSyncExternalStore } from 'react';

/** Songs that go into the remote mix one after another: how far it is. */
let seed: { done: number; total: number } | null = null;
const listeners = new Set<() => void>();
const put = (s: typeof seed) => ((seed = s), listeners.forEach((l) => l()));
export const putSeed = put;
export const useMixSeed = () => useSyncExternalStore((l) => (listeners.add(l), () => void listeners.delete(l)), () => seed);

export const mb = (n: number) => (n < 1e5 ? '0 MB' : n < 1e7 ? `${(n / 1e6).toFixed(1)} MB` : n < 1e9 ? `${Math.round(n / 1e6)} MB` : `${(n / 1e9).toFixed(2)} GB`);
