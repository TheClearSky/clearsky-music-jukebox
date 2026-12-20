/** The part of RTCDataChannel the byte transport uses (tests pass an in-memory pair). */
export interface ChannelLike {
  readonly readyState: RTCDataChannelState;
  readonly bufferedAmount: number;
  bufferedAmountLowThreshold: number;
  binaryType: BinaryType;
  send(data: ArrayBuffer | string): void;
  addEventListener(type: 'open' | 'close' | 'message' | 'bufferedamountlow' | 'error', listener: (event: Event) => void): void;
  removeEventListener(type: 'open' | 'close' | 'message' | 'bufferedamountlow' | 'error', listener: (event: Event) => void): void;
}

/** Send-queue water marks (watch-together R2: stop queueing above 4 MiB, resume at 1 MiB). */
export const HIGH_WATER = 4 * 1024 * 1024;
export const LOW_WATER = 1024 * 1024;
