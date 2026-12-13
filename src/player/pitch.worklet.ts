/// <reference lib="es2022" />
import { PitchShifter } from './pitchCore';

/**
 * AudioWorklet wrapper around PitchShifter (see pitchCore.ts). Loaded once per AudioContext by fx.ts via
 * `?worker&url`. Parameter `ratio` (k-rate): 1 = untouched (the processor then only fills its buffer and outputs
 * silence; fx.ts routes the dry signal around it). A "stop" message ends the processor (Nodestra lesson: give every
 * worklet a way to stop).
 */
declare const sampleRate: number;
declare function registerProcessor(name: string, ctor: unknown): void;
declare class AudioWorkletProcessor {
  readonly port: MessagePort;
}

class PitchProcessor extends AudioWorkletProcessor {
  static get parameterDescriptors() {
    return [{ name: 'ratio', defaultValue: 1, minValue: 0.25, maxValue: 4, automationRate: 'k-rate' }];
  }
  private shifter = new PitchShifter(sampleRate);
  private alive = true;
  constructor() {
    super();
    this.port.onmessage = (e: MessageEvent) => {
      if (e.data === 'stop') this.alive = false;
    };
  }
  process(inputs: Float32Array[][], outputs: Float32Array[][], params: Record<string, Float32Array>): boolean {
    this.shifter.ratio = params.ratio[0];
    this.shifter.process(inputs[0] ?? [], outputs[0]);
    return this.alive;
  }
}

registerProcessor('clearsky-pitch', PitchProcessor);
