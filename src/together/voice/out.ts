/**
 * Plays the voices: one element for each person, beside the player, so no effect, no stage and no download ever gets
 * them. An iPhone does not let a page set the volume of an element: there each voice goes through a small graph.
 */
export function createOut(d: { /** The browser wants a press first. */ blocked: (yes: boolean) => void }) {
  type One = { stream: MediaStream; el: HTMLAudioElement; gain: GainNode | null; from: AudioNode | null };
  const on = new Map<string, One>();
  let sink = '', ctx: AudioContext | null = null, stuck = false;
  const own = (() => {
    const el = new Audio();
    el.volume = 0.5;
    return el.volume !== 0.5;
  })();
  const tell = (yes: boolean) => stuck !== yes && ((stuck = yes), d.blocked(yes));
  const start = (o: One) => o.el.play().then(() => tell(false), (e: { name?: string }) => e?.name === 'NotAllowedError' && tell(true));
  const drop = (id: string) => {
    const o = on.get(id);
    if (!o) return;
    on.delete(id);
    o.from?.disconnect();
    o.gain?.disconnect();
    o.el.pause();
    o.el.srcObject = null;
  };
  const put = async (el: HTMLAudioElement) => {
    if ('setSinkId' in el) await (el as HTMLAudioElement & { setSinkId(id: string): Promise<void> }).setSinkId(sink);
  };
  return {
    /** Inside the press that joins: the sound may start later by itself. */
    press() {
      if (own) void (ctx ??= new AudioContext()).resume().catch(() => {});
      for (const o of on.values()) void start(o);
    },
    /** `vol` 0 to 1. The same stream again changes only that. */
    play(id: string, stream: MediaStream, vol: number) {
      let o = on.get(id);
      if (o && o.stream !== stream) (drop(id), (o = undefined));
      if (!o) {
        const el = new Audio();
        el.srcObject = stream;
        o = { stream, el, gain: null, from: null };
        if (own && ctx) {
          // (a browser only takes the sound of a call from its element: that one stays silent)
          el.muted = true;
          o.gain = ctx.createGain();
          o.from = ctx.createMediaStreamSource(stream);
          o.from.connect(o.gain).connect(ctx.destination);
        } else if (sink) void put(el).catch(() => {});
        on.set(id, o);
        void start(o);
      }
      if (o.gain) o.gain.gain.value = vol;
      else (o.el.volume = vol), (o.el.muted = vol === 0);
    },
    drop,
    playing: () => [...on.keys()],
    /** '' = the system's. False: refused, and all stay where they were. */
    async sink(id: string): Promise<boolean> {
      const was = sink;
      sink = id;
      try {
        await Promise.all([...on.values()].map((o) => put(o.el)));
        return true;
      } catch {
        sink = was;
        await Promise.all([...on.values()].map((o) => put(o.el).catch(() => {})));
        return false;
      }
    },
    end() {
      for (const id of [...on.keys()]) drop(id);
      tell(false);
      void ctx?.close().catch(() => {});
      ctx = null;
    },
  };
}
export type VoiceOut = ReturnType<typeof createOut>;
