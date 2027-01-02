/** How loud a microphone is now. It is only looked at: nothing of it goes to the speaker. */
export function createMeter(s: MediaStream): { level(): number; end(): void } {
  const c = new AudioContext(), look = c.createAnalyser(), from = c.createMediaStreamSource(s);
  look.fftSize = 1024;
  from.connect(look);
  const b = new Float32Array(look.fftSize);
  return {
    level() {
      if (c.state === 'suspended') void c.resume().catch(() => {});
      look.getFloatTimeDomainData(b);
      let sum = 0;
      for (const x of b) sum += x * x;
      return 10 * Math.log10(sum / b.length + 1e-10);
    },
    end: () => (from.disconnect(), void c.close().catch(() => {})),
  };
}
