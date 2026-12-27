import pitchWorkletUrl from './pitch.worklet.ts?worker&url';

/** addModule once per context (Nodestra lesson: a second addModule of the same file re-registers and throws). */
const pitchModules = new WeakMap<BaseAudioContext, Promise<void>>();
export function loadPitch(ctx: BaseAudioContext): Promise<void> {
  if (!ctx.audioWorklet) return Promise.reject(new Error('AudioWorklet unavailable'));
  let p = pitchModules.get(ctx);
  if (!p) pitchModules.set(ctx, (p = ctx.audioWorklet.addModule(pitchWorkletUrl)));
  return p;
}
