/** The microphones and speakers of this device. Their names stay here: they are never logged or sent. */
export type Dev = { id: string; name: string };

export const isPhone = (): boolean => {
  const n = navigator as Navigator & { userAgentData?: { mobile?: boolean } };
  return n.userAgentData?.mobile ?? (/Android|iPhone|iPad|Mobile/i.test(n.userAgent) || (/Mac/.test(n.platform ?? '') && n.maxTouchPoints > 1)); // (an iPad says it is a Mac)
};

/** Without a permission the browser gives no names, and often only one of each: then there is nothing to choose. */
export async function devices(): Promise<{ ins: Dev[]; outs: Dev[] }> {
  const all = (await navigator.mediaDevices?.enumerateDevices?.().catch(() => null)) ?? [];
  const of = (kind: string) => all.filter((d) => d.kind === kind && d.deviceId && d.label && !/^(default|communications)$/.test(d.deviceId)).map((d) => ({ id: d.deviceId, name: d.label }));
  return { ins: of('audioinput'), outs: of('audiooutput') };
}
export function onDevices(f: () => void): () => void {
  const m = navigator.mediaDevices;
  m?.addEventListener?.('devicechange', f);
  return () => m?.removeEventListener?.('devicechange', f);
}
/** The browser's own list of speakers (Firefox), also for who only listens. */
export const canAskSpeaker = (): boolean => typeof (navigator.mediaDevices as { selectAudioOutput?: unknown } | undefined)?.selectAudioOutput === 'function';
export const askSpeaker = async (): Promise<Dev | null> => {
  const d = await (navigator.mediaDevices as unknown as { selectAudioOutput(): Promise<MediaDeviceInfo> }).selectAudioOutput().catch(() => null);
  return d && { id: d.deviceId, name: d.label };
};
export const canSink = (): boolean => typeof HTMLMediaElement !== 'undefined' && 'setSinkId' in HTMLMediaElement.prototype;
export const canSinkMusic = (): boolean => typeof AudioContext !== 'undefined' && 'setSinkId' in AudioContext.prototype;
/** A headset whose microphone turns its music into call sound (classic Bluetooth), as far as a name can tell. */
export const isHeadset = (name: string): boolean => /bluetooth|hands-?free|airpods/i.test(name);
