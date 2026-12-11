/**
 * The stage engine's run state, kept pure so it can be unit-tested (engine.ts needs WebGL).
 *
 * Bug (R3u2, Deepak 2026-12-12: "sometimes while playing switching to constellation from vinyl just doesnt load it"):
 * switching scenes disposes the old stage, often while its shaders are still compiling. The old engine then finished
 * compiling AFTER dispose, saw "the host wanted it running" and started its frame loop on the dead stage - a zombie
 * loop that ran the analyser and the scene update forever (measured: two loops after a run of quick switches, one more
 * per racy switch). A compile that never reports (a lost context leaves three.js' program status null) or a first
 * frame that throws also left the new canvas invisible for good. The gate below never starts a loop after dispose, and
 * `settleWithin` stops waiting for a compile after a few seconds.
 */
export type RunGate = {
  /** Shaders are compiled. Returns true when the loop should start now. */
  compiled(): boolean;
  /** The host wants frames. Returns true when the loop should start now. */
  resume(): boolean;
  pause(): void;
  dispose(): void;
  readonly disposed: boolean;
  readonly running: boolean;
  readonly wantRun: boolean;
  readonly isCompiled: boolean;
};

export function runGate(): RunGate {
  let disposed = false, compiled = false, wantRun = false, running = false;
  return {
    compiled() {
      if (disposed) return false;
      compiled = true;
      if (!wantRun || running) return false;
      running = true;
      return true;
    },
    resume() {
      if (disposed) return false;
      wantRun = true;
      if (running || !compiled) return false;
      running = true;
      return true;
    },
    pause() {
      wantRun = false;
      running = false;
    },
    dispose() {
      disposed = true;
      wantRun = false;
      running = false;
    },
    get disposed() {
      return disposed;
    },
    get running() {
      return running;
    },
    get wantRun() {
      return wantRun;
    },
    get isCompiled() {
      return compiled;
    },
  };
}

/** Resolves when `p` settles (either way) or after `ms`, whichever is first. */
export function settleWithin(p: Promise<unknown>, ms: number): Promise<'done' | 'timeout'> {
  return new Promise((resolve) => {
    const t = setTimeout(() => resolve('timeout'), ms);
    const done = () => {
      clearTimeout(t);
      resolve('done');
    };
    p.then(done, done);
  });
}
