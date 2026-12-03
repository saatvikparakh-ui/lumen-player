import type { AutoMixPlan } from './autoMixTypes';

export interface DjWorkletTransitionParams {
  ctx: AudioContext;
  destinationNode: AudioNode;
  outgoingBuffer: AudioBuffer;
  incomingBuffer: AudioBuffer;
  outgoingStartSec: number;
  incomingEntrySec: number;
  plan: AutoMixPlan;
  userVolume: number;
  onProgress: (progress: number, incomingTrackTimeSec: number) => void;
  onReadyToHandoffAudio: (exactIncomingTrackSec: number) => void;
  onComplete: (finalIncomingTrackSec: number) => void;
  onError: (err: string) => void;
}

export interface ActiveDjWorkletSession {
  cancel: () => void;
  getExpectedIncomingEndSec: () => number;
  node?: AudioWorkletNode;
  engineLabel?: string;
}

/**
 * Pure helper to compute exact Song B elapsed track seconds over a tempo-ramped transition.
 * Used both by the AudioWorklet and by unit tests to ensure < 2 ms handoff accuracy back to <audio>.
 */
export function computeRampedTrackAdvanceSec(
  durationSec: number,
  startRatio: number,
  endRatio: number,
  relaxStartProgress = 0.62
): number {
  const clampedStart = Math.max(0.85, Math.min(1.15, startRatio));
  const clampedEnd = Math.max(0.85, Math.min(1.15, endRatio));
  const holdDur = durationSec * relaxStartProgress;
  const rampDur = durationSec * (1 - relaxStartProgress);
  return holdDur * clampedStart + rampDur * ((clampedStart + clampedEnd) * 0.5);
}

/**
 * Slices a bounded stereo window [startSec, startSec + windowSec] from an AudioBuffer
 * into transferable Float32Arrays (~3–4 MB max) so full tracks are never copied to the audio thread.
 */
export function extractStereoTransitionSlice(
  buffer: AudioBuffer,
  startSec: number,
  windowSec: number
): { left: Float32Array; right: Float32Array; sampleRate: number; actualStartSec: number } {
  const sr = buffer.sampleRate || 44100;
  const startSample = Math.max(0, Math.min(buffer.length - 1, Math.floor(startSec * sr)));
  const len = Math.max(1, Math.min(buffer.length - startSample, Math.ceil(windowSec * sr)));
  const ch0 = buffer.getChannelData(0);
  const ch1 = buffer.numberOfChannels > 1 ? buffer.getChannelData(1) : ch0;
  const left = new Float32Array(len);
  const right = new Float32Array(len);
  left.set(ch0.subarray(startSample, startSample + len));
  right.set(ch1.subarray(startSample, startSample + len));
  return {
    left,
    right,
    sampleRate: sr,
    actualStartSec: startSample / sr
  };
}

/**
 * Self-contained AudioWorkletProcessor script (registered via Blob URL so it works
 * seamlessly in Electron file:// ASAR builds, Vite dev, and Web without external path issues).
 *
 * Features:
 * - Zero-allocation process() loop on the OS real-time audio thread
 * - Pitch-preserving WSOLA time-stretcher (bit-exact passthrough when ratio == 1.0)
 * - Dual-deck tempo ramping (Song A -> midpoint, Song B midpoint -> 1.0x)
 * - 3-band Linkwitz-Riley (12/24 dB) EQ isolator per deck (bass swap + mid vocal carve)
 * - Swept 2nd-order Butterworth HPF on outgoing deck
 * - Beat-synced stereo dub-echo feedback bus
 * - Seamless 2/4-bar outro beat-looping when Song A tail is shorter than the transition
 * - Soft-knee true-peak safety limiter
 */
const LUMEN_DJ_WORKLET_PROCESSOR_SOURCE = `
class BiquadState {
  constructor() {
    this.b0 = 1; this.b1 = 0; this.b2 = 0; this.a1 = 0; this.a2 = 0;
    this.x1L = 0; this.x2L = 0; this.y1L = 0; this.y2L = 0;
    this.x1R = 0; this.x2R = 0; this.y1R = 0; this.y2R = 0;
  }
  setLowpass(fc, sr, q = 0.70710678) {
    const w0 = 2 * Math.PI * Math.max(20, Math.min(sr * 0.45, fc)) / sr;
    const cosW = Math.cos(w0);
    const alpha = Math.sin(w0) / (2 * q);
    const a0 = 1 + alpha;
    this.b0 = ((1 - cosW) * 0.5) / a0;
    this.b1 = (1 - cosW) / a0;
    this.b2 = this.b0;
    this.a1 = (-2 * cosW) / a0;
    this.a2 = (1 - alpha) / a0;
  }
  setHighpass(fc, sr, q = 0.70710678) {
    const w0 = 2 * Math.PI * Math.max(20, Math.min(sr * 0.45, fc)) / sr;
    const cosW = Math.cos(w0);
    const alpha = Math.sin(w0) / (2 * q);
    const a0 = 1 + alpha;
    this.b0 = ((1 + cosW) * 0.5) / a0;
    this.b1 = -(1 + cosW) / a0;
    this.b2 = this.b0;
    this.a1 = (-2 * cosW) / a0;
    this.a2 = (1 - alpha) / a0;
  }
  processL(x) {
    const y = this.b0 * x + this.b1 * this.x1L + this.b2 * this.x2L - this.a1 * this.y1L - this.a2 * this.y2L;
    this.x2L = this.x1L; this.x1L = x; this.y2L = this.y1L; this.y1L = y;
    return y;
  }
  processR(x) {
    const y = this.b0 * x + this.b1 * this.x1R + this.b2 * this.x2R - this.a1 * this.y1R - this.a2 * this.y2R;
    this.x2R = this.x1R; this.x1R = x; this.y2R = this.y1R; this.y1R = y;
    return y;
  }
}

class ThreeBandIsolator {
  constructor(sr) {
    this.lpLow1 = new BiquadState(); this.lpLow2 = new BiquadState();
    this.hpLow1 = new BiquadState(); this.hpLow2 = new BiquadState();
    this.lpMid1 = new BiquadState(); this.lpMid2 = new BiquadState();
    this.hpMid1 = new BiquadState(); this.hpMid2 = new BiquadState();
    this.lpLow1.setLowpass(240, sr); this.lpLow2.setLowpass(240, sr);
    this.hpLow1.setHighpass(240, sr); this.hpLow2.setHighpass(240, sr);
    this.lpMid1.setLowpass(2600, sr); this.lpMid2.setLowpass(2600, sr);
    this.hpMid1.setHighpass(2600, sr); this.hpMid2.setHighpass(2600, sr);
  }
  processStereo(inL, inR, lowGain, midGain, highGain, outArr) {
    const lowL = this.lpLow2.processL(this.lpLow1.processL(inL));
    const lowR = this.lpLow2.processR(this.lpLow1.processR(inR));
    const restL = this.hpLow2.processL(this.hpLow1.processL(inL));
    const restR = this.hpLow2.processR(this.hpLow1.processR(inR));
    const midL = this.lpMid2.processL(this.lpMid1.processL(restL));
    const midR = this.lpMid2.processR(this.lpMid1.processR(restR));
    const highL = this.hpMid2.processL(this.hpMid1.processL(restL));
    const highR = this.hpMid2.processR(this.hpMid1.processR(restR));
    outArr[0] = lowL * lowGain + midL * midGain + highL * highGain;
    outArr[1] = lowR * lowGain + midR * midGain + highR * highGain;
  }
}

class WsolaDeck {
  constructor(left, right, bufSampleRate, ctxSampleRate, loopStartSec, loopDurationSec) {
    this.left = left;
    this.right = right;
    this.length = left.length;
    this.bufSr = bufSampleRate || ctxSampleRate;
    this.ctxSr = ctxSampleRate;
    this.rateScale = this.bufSr / this.ctxSr;

    this.loopEnabled = loopDurationSec > 0.6 && loopStartSec >= 0;
    this.loopStart = this.loopEnabled ? Math.floor(loopStartSec * this.bufSr) : 0;
    this.loopLen = this.loopEnabled ? Math.floor(loopDurationSec * this.bufSr) : 0;
    if (this.loopEnabled && (this.loopStart + this.loopLen >= this.length - 2048 || this.loopLen < 4096)) {
      this.loopEnabled = false;
    }

    this.playHead = 0;
    this.grainSize = 1024;
    this.hopSize = 512;
    this.searchRadius = 160;

    // Pre-computed Hann window
    this.hann = new Float32Array(this.grainSize);
    for (let i = 0; i < this.grainSize; i++) {
      this.hann[i] = 0.5 * (1 - Math.cos((2 * Math.PI * i) / (this.grainSize - 1)));
    }

    // Two overlapping grains (50% Hann overlap sums to exact 1.0)
    this.grainAStart = 0;
    this.grainAPos = 0;
    this.grainBStart = 0;
    this.grainBPos = this.hopSize;
    this.outSampleCounter = 0;
  }

  wrapIndex(idx) {
    if (!this.loopEnabled) {
      return idx < 0 ? 0 : idx >= this.length ? this.length - 1 : idx;
    }
    const loopEnd = this.loopStart + this.loopLen;
    if (idx >= loopEnd) {
      return this.loopStart + ((idx - this.loopStart) % this.loopLen);
    }
    return idx < 0 ? 0 : idx;
  }

  readSampleL(pos) {
    const i0 = this.wrapIndex(Math.floor(pos));
    const i1 = this.wrapIndex(i0 + 1);
    const frac = pos - Math.floor(pos);
    return this.left[i0] + (this.left[i1] - this.left[i0]) * frac;
  }

  readSampleR(pos) {
    const i0 = this.wrapIndex(Math.floor(pos));
    const i1 = this.wrapIndex(i0 + 1);
    const frac = pos - Math.floor(pos);
    return this.right[i0] + (this.right[i1] - this.right[i0]) * frac;
  }

  findBestGrainStart(nominalPos, refStart, refOffset) {
    const base = Math.floor(nominalPos);
    let bestOffset = 0;
    let bestCorr = -1e18;
    const step = 4; // Fast decimated correlation (32 taps -> < 0.05ms)
    const span = 128;

    for (let d = -this.searchRadius; d <= this.searchRadius; d += 4) {
      let corr = 0;
      for (let k = 0; k < span; k += step) {
        const refIdx = this.wrapIndex(refStart + refOffset + k);
        const candIdx = this.wrapIndex(base + d + k);
        corr += this.left[refIdx] * this.left[candIdx];
      }
      if (corr > bestCorr) {
        bestCorr = corr;
        bestOffset = d;
      }
    }
    return this.wrapIndex(base + bestOffset);
  }

  nextStereo(tempoRatio, outArr) {
    if (!this.loopEnabled && this.playHead >= this.length - 2) {
      outArr[0] = 0;
      outArr[1] = 0;
      return;
    }

    const effRatio = Math.max(0.84, Math.min(1.16, tempoRatio));

    // Bit-exact direct passthrough when no pitch-preserving time-stretch is needed
    if (Math.abs(effRatio - 1.0) < 0.002 && Math.abs(this.rateScale - 1.0) < 0.002) {
      const idx = this.wrapIndex(Math.floor(this.playHead));
      outArr[0] = this.left[idx];
      outArr[1] = this.right[idx];
      this.playHead += 1.0;
      if (this.loopEnabled && this.playHead >= this.loopStart + this.loopLen) {
        this.playHead -= this.loopLen;
      }
      return;
    }

    // Spawn new grain every hopSize samples
    if (this.grainAPos >= this.grainSize) {
      this.grainAStart = this.findBestGrainStart(this.playHead, this.grainBStart, this.grainBPos);
      this.grainAPos = 0;
    }
    if (this.grainBPos >= this.grainSize) {
      this.grainBStart = this.findBestGrainStart(this.playHead, this.grainAStart, this.grainAPos);
      this.grainBPos = 0;
    }

    const wA = this.hann[this.grainAPos];
    const wB = this.hann[this.grainBPos];
    const idxA = this.wrapIndex(this.grainAStart + this.grainAPos);
    const idxB = this.wrapIndex(this.grainBStart + this.grainBPos);

    outArr[0] = this.left[idxA] * wA + this.left[idxB] * wB;
    outArr[1] = this.right[idxA] * wA + this.right[idxB] * wB;

    this.grainAPos++;
    this.grainBPos++;
    this.playHead += effRatio * this.rateScale;
    if (this.loopEnabled && this.playHead >= this.loopStart + this.loopLen) {
      this.playHead -= this.loopLen;
    }
  }
}

class LumenDjMixerProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.active = false;
    this.deckA = null;
    this.deckB = null;
    this.isoA = new ThreeBandIsolator(sampleRate);
    this.isoB = new ThreeBandIsolator(sampleRate);
    this.hpfA = new BiquadState();
    this.hpfA.setHighpass(20, sampleRate);

    // Stereo dub-echo delay buffer (up to 1.2s)
    this.echoMaxLen = Math.ceil(sampleRate * 1.25);
    this.echoBufL = new Float32Array(this.echoMaxLen);
    this.echoBufR = new Float32Array(this.echoMaxLen);
    this.echoWrite = 0;
    this.echoLpL = 0;
    this.echoLpR = 0;

    this.cfg = null;
    this.elapsedSamples = 0;
    this.totalSamples = 1;
    this.handoffNotified = false;
    this.lastProgressEmit = 0;
    this.lastHpfUpdate = 0;
    this.tmpA = [0, 0];
    this.tmpB = [0, 0];
    this.eqA = [0, 0];
    this.eqB = [0, 0];

    this.port.onmessage = (ev) => {
      const msg = ev.data;
      if (!msg) return;
      if (msg.type === 'start') {
        this.cfg = msg.config;
        this.deckA = new WsolaDeck(
          msg.outL,
          msg.outR,
          msg.outSr,
          sampleRate,
          msg.config.outroLoopRelStartSec,
          msg.config.outroLoopDurationSec
        );
        this.deckB = new WsolaDeck(
          msg.inL,
          msg.inR,
          msg.inSr,
          sampleRate,
          -1,
          0
        );
        this.isoA = new ThreeBandIsolator(sampleRate);
        this.isoB = new ThreeBandIsolator(sampleRate);
        this.hpfA = new BiquadState();
        this.hpfA.setHighpass(20, sampleRate);
        this.echoBufL.fill(0);
        this.echoBufR.fill(0);
        this.echoWrite = 0;
        this.echoLpL = 0;
        this.echoLpR = 0;
        this.elapsedSamples = 0;
        this.totalSamples = Math.max(1, Math.round(msg.config.durationSec * sampleRate));
        this.handoffNotified = false;
        this.lastProgressEmit = 0;
        this.lastHpfUpdate = 0;
        this.active = true;
      } else if (msg.type === 'cancel') {
        this.active = false;
        this.deckA = null;
        this.deckB = null;
      }
    };
  }

  dbToLin(db) {
    return Math.pow(10, db / 20);
  }

  process(_inputs, outputs) {
    const out = outputs[0];
    if (!out || out.length === 0) return true;
    const outL = out[0];
    const outR = out[1] || out[0];
    const n = outL.length;

    if (!this.active || !this.deckA || !this.deckB || !this.cfg) {
      outL.fill(0);
      if (outR !== outL) outR.fill(0);
      return true;
    }

    const cfg = this.cfg;
    const fadeInSamples = Math.max(1, Math.round(0.035 * sampleRate));
    const fadeOutSamples = Math.max(1, Math.round(0.035 * sampleRate));
    const handoffFrac = cfg.handoffProgressRatio;
    const echoDelaySamples = Math.max(64, Math.min(this.echoMaxLen - 2, Math.round((cfg.echoDelayMs / 1000) * sampleRate)));
    const echoFb = 0.36;

    for (let i = 0; i < n; i++) {
      const p = Math.min(1, this.elapsedSamples / this.totalSamples);

      // Dual-deck tempo curves
      const tempoA = 1.0 + (cfg.outgoingTempoTargetRatio - 1.0) * Math.min(1, p / 0.72);
      const tempoB = p < 0.62
        ? cfg.incomingTempoStartRatio
        : cfg.incomingTempoStartRatio + (1.0 - cfg.incomingTempoStartRatio) * ((p - 0.62) / 0.38);

      this.deckA.nextStereo(tempoA, this.tmpA);
      this.deckB.nextStereo(tempoB, this.tmpB);

      // 3-band EQ isolator envelopes (sharp DJ bass swap centered on handoffFrac + optional mid vocal scoop)
      const outLowDb = cfg.outgoingBassCutDb * Math.min(1, p / Math.max(0.25, handoffFrac + 0.08));
      const inLowSweep = Math.max(0, Math.min(1, (p - Math.max(0.05, handoffFrac - 0.16)) / 0.34));
      const inLowDb = cfg.incomingBassStartDb * (1 - inLowSweep);

      const outMidDb = cfg.midScoopDb < -0.5 ? cfg.midScoopDb * Math.min(1, p / 0.55) : 0;

      this.isoA.processStereo(this.tmpA[0], this.tmpA[1], this.dbToLin(outLowDb), this.dbToLin(outMidDb), 1.0, this.eqA);
      this.isoB.processStereo(this.tmpB[0], this.tmpB[1], this.dbToLin(inLowDb), 1.0, 1.0, this.eqB);

      // Update swept HPF every 64 samples (~1.4ms) to stay ultra-light on CPU
      if (cfg.outgoingHighPassHz > 40 && (this.elapsedSamples - this.lastHpfUpdate) >= 64) {
        this.lastHpfUpdate = this.elapsedSamples;
        const hpProgress = Math.max(0, Math.min(1, (p - 0.14) / 0.72));
        const fc = 24 * Math.pow(cfg.outgoingHighPassHz / 24, hpProgress);
        this.hpfA.setHighpass(fc, sampleRate);
      }
      if (cfg.outgoingHighPassHz > 40) {
        this.eqA[0] = this.hpfA.processL(this.eqA[0]);
        this.eqA[1] = this.hpfA.processR(this.eqA[1]);
      }

      // Crossfade volume curve
      const shaped = cfg.curveShape === 'dj_s_curve' ? 0.5 * (1 - Math.cos(p * Math.PI)) : p;
      const angle = shaped * Math.PI * 0.5;
      const gA = Math.cos(angle);
      const gB = Math.sin(angle) * cfg.gainLinearTrim;

      const sigAL = this.eqA[0] * gA;
      const sigAR = this.eqA[1] * gA;
      const sigBL = this.eqB[0] * gB;
      const sigBR = this.eqB[1] * gB;

      // Beat-synced dub echo tail on outgoing deck
      let echoOutL = 0;
      let echoOutR = 0;
      if (cfg.echoOutWetGain > 0.01) {
        const readIdx = (this.echoWrite - echoDelaySamples + this.echoMaxLen) % this.echoMaxLen;
        const dL = this.echoBufL[readIdx];
        const dR = this.echoBufR[readIdx];
        // One-pole warm lowpass (~2.2kHz) on echo repeats
        this.echoLpL += 0.28 * (dL - this.echoLpL);
        this.echoLpR += 0.28 * (dR - this.echoLpR);
        const sendEnv = p < 0.35 ? (p / 0.35) : Math.max(0, 1 - (p - 0.35) / 0.55);
        const send = cfg.echoOutWetGain * sendEnv;
        this.echoBufL[this.echoWrite] = sigAL * send + this.echoLpL * echoFb;
        this.echoBufR[this.echoWrite] = sigAR * send + this.echoLpR * echoFb;
        this.echoWrite = (this.echoWrite + 1) % this.echoMaxLen;
        echoOutL = this.echoLpL;
        echoOutR = this.echoLpR;
      }

      let mixL = (sigAL + sigBL + echoOutL) * cfg.userVolume;
      let mixR = (sigAR + sigBR + echoOutR) * cfg.userVolume;

      // Click-free 35ms entry/exit micro-fades for seamless handoff with <audio> decks
      if (this.elapsedSamples < fadeInSamples) {
        const k = this.elapsedSamples / fadeInSamples;
        mixL *= k;
        mixR *= k;
      } else if (this.elapsedSamples >= this.totalSamples - fadeOutSamples) {
        const k = Math.max(0, (this.totalSamples - this.elapsedSamples) / fadeOutSamples);
        mixL *= k;
        mixR *= k;
      }

      // Transparent soft-knee limiter above 0.92 (prevents clipping without squashing dynamics)
      if (Math.abs(mixL) > 0.92) mixL = Math.sign(mixL) * (0.92 + 0.08 * Math.tanh((Math.abs(mixL) - 0.92) / 0.08));
      if (Math.abs(mixR) > 0.92) mixR = Math.sign(mixR) * (0.92 + 0.08 * Math.tanh((Math.abs(mixR) - 0.92) / 0.08));

      outL[i] = mixL;
      if (outR !== outL) outR[i] = mixR;

      this.elapsedSamples++;

      // Signal host 65ms before end so <audio> Deck B can start and micro-crossfade in seamlessly
      if (!this.handoffNotified && this.elapsedSamples >= this.totalSamples - Math.round(0.065 * sampleRate)) {
        this.handoffNotified = true;
        const incomingTrackSec = cfg.incomingActualStartSec + (this.deckB.playHead / this.deckB.bufSr);
        this.port.postMessage({ type: 'handoff', incomingTrackSec });
      }

      if (this.elapsedSamples >= this.totalSamples) {
        const finalIncomingSec = cfg.incomingActualStartSec + (this.deckB.playHead / this.deckB.bufSr);
        this.active = false;
        this.deckA = null;
        this.deckB = null;
        this.port.postMessage({ type: 'complete', incomingTrackSec: finalIncomingSec });
        // Zero remainder of this quantum
        for (let z = i + 1; z < n; z++) {
          outL[z] = 0;
          if (outR !== outL) outR[z] = 0;
        }
        break;
      }
    }

    if (this.active && (this.elapsedSamples - this.lastProgressEmit) >= Math.round(sampleRate * 0.05)) {
      this.lastProgressEmit = this.elapsedSamples;
      const incomingTrackSec = cfg.incomingActualStartSec + (this.deckB.playHead / this.deckB.bufSr);
      this.port.postMessage({
        type: 'progress',
        progress: Math.min(1, this.elapsedSamples / this.totalSamples),
        incomingTrackSec
      });
    }

    return true;
  }
}

registerProcessor('lumen-dj-mixer-processor', LumenDjMixerProcessor);
`;

const registeredContexts = new WeakSet<AudioContext>();
const registeringContexts = new WeakMap<AudioContext, Promise<boolean>>();

class LumenDjTransitionWorkletEngineClass {
  isSupported(): boolean {
    return (
      typeof window !== 'undefined' &&
      typeof AudioWorkletNode !== 'undefined' &&
      typeof Blob !== 'undefined' &&
      typeof URL !== 'undefined'
    );
  }

  async ensureRegistered(ctx: AudioContext): Promise<boolean> {
    if (!this.isSupported() || !ctx.audioWorklet) return false;
    if (registeredContexts.has(ctx)) return true;

    const existing = registeringContexts.get(ctx);
    if (existing) return existing;

    const promise = (async () => {
      let blobUrl: string | null = null;
      try {
        const blob = new Blob([LUMEN_DJ_WORKLET_PROCESSOR_SOURCE], { type: 'application/javascript' });
        blobUrl = URL.createObjectURL(blob);
        await ctx.audioWorklet.addModule(blobUrl);
        registeredContexts.add(ctx);
        return true;
      } catch {
        return false;
      } finally {
        if (blobUrl) {
          try { URL.revokeObjectURL(blobUrl); } catch {}
        }
      }
    })();

    registeringContexts.set(ctx, promise);
    return promise;
  }

  /**
   * Primary studio-grade engine: Signalsmith Stretch (MIT C++ -> WASM phase-vocoder stretcher)
   * with built-in latency compensation, seamless looping, 3-band EQ bass-swap, swept HPF & dub echo.
   */
  private async tryStartSignalsmithTransition(
    params: DjWorkletTransitionParams
  ): Promise<ActiveDjWorkletSession | null> {
    const {
      ctx,
      destinationNode,
      outgoingBuffer,
      incomingBuffer,
      outgoingStartSec,
      incomingEntrySec,
      plan,
      userVolume,
      onProgress,
      onReadyToHandoffAudio,
      onComplete
    } = params;

    try {
      const mod: any = await import('signalsmith-stretch' as any);
      const SignalsmithStretch = mod?.default || mod;
      if (typeof SignalsmithStretch !== 'function') return null;

      const fadeSec = Math.max(0.8, Math.min(14, plan.durationSec));
      const outgoingTempoTargetRatio = Math.max(0.85, Math.min(1.15, plan.outgoingTempoTargetRatio ?? 1.0));
      const incomingTempoStartRatio = Math.max(0.85, Math.min(1.15, plan.incomingTempoStartRatio ?? plan.tempoRatio ?? 1.0));

      const outWindowSec = Math.min(outgoingBuffer.duration - outgoingStartSec, fadeSec * 1.25 + 3.0);
      const inWindowSec = Math.min(incomingBuffer.duration - incomingEntrySec, fadeSec * 1.25 + 3.0);
      if (outWindowSec < 0.8 || inWindowSec < 0.8) return null;

      const outSlice = extractStereoTransitionSlice(outgoingBuffer, outgoingStartSec, outWindowSec);
      const inSlice = extractStereoTransitionSlice(incomingBuffer, incomingEntrySec, inWindowSec);

      const [stretchA, stretchB] = await Promise.all([
        SignalsmithStretch(ctx),
        SignalsmithStretch(ctx)
      ]);
      if (!stretchA || !stretchB) return null;

      await Promise.all([
        stretchA.addBuffers([outSlice.left, outSlice.right]),
        stretchB.addBuffers([inSlice.left, inSlice.right])
      ]);

      // Build studio DJ mixer bus for both Signalsmith Stretch decks
      const masterMixGain = ctx.createGain();
      const safeVol = Math.max(0.05, Math.min(1, userVolume));
      masterMixGain.gain.setValueAtTime(0.0001, ctx.currentTime);
      masterMixGain.connect(destinationNode);

      const lowEqA = ctx.createBiquadFilter();
      lowEqA.type = 'lowshelf';
      lowEqA.frequency.value = 240;
      const midEqA = ctx.createBiquadFilter();
      midEqA.type = 'peaking';
      midEqA.frequency.value = 1100;
      midEqA.Q.value = 0.85;
      const hpfA = ctx.createBiquadFilter();
      hpfA.type = 'highpass';
      hpfA.frequency.value = 20;
      const gainA = ctx.createGain();

      stretchA.connect(lowEqA);
      lowEqA.connect(midEqA);
      midEqA.connect(hpfA);
      hpfA.connect(gainA);
      gainA.connect(masterMixGain);

      const lowEqB = ctx.createBiquadFilter();
      lowEqB.type = 'lowshelf';
      lowEqB.frequency.value = 240;
      const gainB = ctx.createGain();
      stretchB.connect(lowEqB);
      lowEqB.connect(gainB);
      gainB.connect(masterMixGain);

      // Optional beat-synced stereo dub echo on outgoing deck
      let echoSendA: GainNode | null = null;
      let echoDelay: DelayNode | null = null;
      let echoFilter: BiquadFilterNode | null = null;
      let echoFeedback: GainNode | null = null;
      if ((plan.echoOutWetGain ?? 0) > 0.01) {
        echoSendA = ctx.createGain();
        echoSendA.gain.value = 0;
        echoDelay = ctx.createDelay(1.25);
        echoDelay.delayTime.value = Math.max(0.15, Math.min(0.85, (plan.echoDelayMs || 375) / 1000));
        echoFilter = ctx.createBiquadFilter();
        echoFilter.type = 'lowpass';
        echoFilter.frequency.value = 2200;
        echoFeedback = ctx.createGain();
        echoFeedback.gain.value = 0.36;

        gainA.connect(echoSendA);
        echoSendA.connect(echoDelay);
        echoDelay.connect(echoFilter);
        echoFilter.connect(masterMixGain);
        echoFilter.connect(echoFeedback);
        echoFeedback.connect(echoDelay);
      }

      const t0 = ctx.currentTime + 0.025;
      const handoffFrac = Math.max(0.28, Math.min(0.72, plan.handoffProgressRatio || 0.48));
      const gainLinearTrim = Math.min(1.18, Math.max(0.56, Math.pow(10, plan.gainCompensationDb / 20)));

      // Click-free 35ms master entry/exit micro-fades
      masterMixGain.gain.setValueAtTime(0.0001, t0);
      masterMixGain.gain.linearRampToValueAtTime(safeVol, t0 + 0.035);
      masterMixGain.gain.setValueAtTime(safeVol, t0 + Math.max(0.05, fadeSec - 0.035));
      masterMixGain.gain.linearRampToValueAtTime(0.0001, t0 + fadeSec);

      // 128-step crossfade curves locked to AudioContext clock
      const steps = 128;
      const outCurve = new Float32Array(steps);
      const inCurve = new Float32Array(steps);
      for (let i = 0; i < steps; i++) {
        const u = i / (steps - 1);
        const s = plan.curveShape === 'dj_s_curve' ? 0.5 * (1 - Math.cos(u * Math.PI)) : u;
        outCurve[i] = Math.cos(s * Math.PI * 0.5);
        inCurve[i] = Math.sin(s * Math.PI * 0.5) * gainLinearTrim;
      }
      gainA.gain.setValueAtTime(1.0, t0);
      gainA.gain.setValueCurveAtTime(outCurve, t0, fadeSec);
      gainB.gain.setValueAtTime(0.0, t0);
      gainB.gain.setValueCurveAtTime(inCurve, t0, fadeSec);

      // 3-band EQ bass-swap + mid vocal carve + swept HPF automation
      lowEqA.gain.setValueAtTime(0, t0);
      lowEqA.gain.linearRampToValueAtTime(plan.outgoingBassCutDb ?? -12, t0 + fadeSec * (handoffFrac + 0.08));
      midEqA.gain.setValueAtTime(0, t0);
      if ((plan.midScoopDb ?? 0) < -0.5) {
        midEqA.gain.linearRampToValueAtTime(plan.midScoopDb!, t0 + fadeSec * 0.55);
      }
      lowEqB.gain.setValueAtTime(plan.incomingBassStartDb ?? -12.5, t0);
      lowEqB.gain.setValueAtTime(plan.incomingBassStartDb ?? -12.5, t0 + fadeSec * Math.max(0.06, handoffFrac - 0.16));
      lowEqB.gain.linearRampToValueAtTime(0, t0 + fadeSec * Math.min(0.86, handoffFrac + 0.2));

      hpfA.frequency.setValueAtTime(20, t0);
      if ((plan.outgoingHighPassHz ?? 20) > 40) {
        hpfA.frequency.setValueAtTime(24, t0 + fadeSec * 0.14);
        hpfA.frequency.exponentialRampToValueAtTime(
          Math.max(40, Math.min(440, plan.outgoingHighPassHz)),
          t0 + fadeSec * 0.86
        );
      }

      if (echoSendA && (plan.echoOutWetGain ?? 0) > 0.01) {
        echoSendA.gain.setValueAtTime(0, t0);
        echoSendA.gain.linearRampToValueAtTime(plan.echoOutWetGain, t0 + fadeSec * 0.35);
        echoSendA.gain.linearRampToValueAtTime(0, t0 + fadeSec * 0.92);
      }

      // Schedule Signalsmith Stretch A (with optional seamless outro beat-loop!)
      let loopStart = 0;
      let loopEnd = 0;
      if (
        typeof plan.outroLoopStartSec === 'number' &&
        typeof plan.outroLoopDurationSec === 'number' &&
        plan.outroLoopDurationSec >= 1.2
      ) {
        const rel = plan.outroLoopStartSec - outSlice.actualStartSec;
        if (rel >= 0 && rel + plan.outroLoopDurationSec < outWindowSec - 0.15) {
          loopStart = rel;
          loopEnd = rel + plan.outroLoopDurationSec;
        }
      }

      stretchA.schedule({
        output: t0,
        active: true,
        input: 0,
        rate: 1.0,
        semitones: 0,
        loopStart,
        loopEnd
      });
      if (Math.abs(outgoingTempoTargetRatio - 1.0) > 0.004) {
        const rampSteps = 8;
        for (let k = 1; k <= rampSteps; k++) {
          const frac = k / rampSteps;
          stretchA.schedule({
            output: t0 + fadeSec * 0.72 * frac,
            rate: 1.0 + (outgoingTempoTargetRatio - 1.0) * frac
          });
        }
      }
      stretchA.schedule({ output: t0 + fadeSec + 0.04, active: false });

      // Schedule Signalsmith Stretch B (starts tempo-matched, glides back to exact 1.0x!)
      stretchB.schedule({
        output: t0,
        active: true,
        input: 0,
        rate: incomingTempoStartRatio,
        semitones: 0
      });
      if (Math.abs(incomingTempoStartRatio - 1.0) > 0.004) {
        const relaxSteps = 8;
        for (let k = 1; k <= relaxSteps; k++) {
          const frac = k / relaxSteps;
          stretchB.schedule({
            output: t0 + fadeSec * (0.62 + 0.38 * frac),
            rate: incomingTempoStartRatio + (1.0 - incomingTempoStartRatio) * frac
          });
        }
      }
      stretchB.schedule({ output: t0 + fadeSec + 0.04, active: false });

      const expectedIncomingAdvanceSec = computeRampedTrackAdvanceSec(fadeSec, incomingTempoStartRatio, 1.0, 0.62);
      const expectedIncomingEndSec = inSlice.actualStartSec + expectedIncomingAdvanceSec;

      let cleaned = false;
      let handoffSent = false;
      let tickTimer: ReturnType<typeof setInterval> | null = null;

      const cleanup = () => {
        if (cleaned) return;
        cleaned = true;
        if (tickTimer) {
          clearInterval(tickTimer);
          tickTimer = null;
        }
        try { stretchA.stop(); stretchA.dropBuffers(); stretchA.disconnect(); } catch {}
        try { stretchB.stop(); stretchB.dropBuffers(); stretchB.disconnect(); } catch {}
        try { masterMixGain.disconnect(); } catch {}
      };

      tickTimer = setInterval(() => {
        if (cleaned) return;
        const elapsed = Math.max(0, ctx.currentTime - t0);
        const p = Math.min(1, elapsed / fadeSec);
        const liveInSec = inSlice.actualStartSec + (typeof stretchB.inputTime === 'number' ? stretchB.inputTime : expectedIncomingAdvanceSec * p);
        onProgress(p, liveInSec);

        if (!handoffSent && elapsed >= fadeSec - 0.065) {
          handoffSent = true;
          onReadyToHandoffAudio(liveInSec);
        }

        if (elapsed >= fadeSec) {
          const finalSec = liveInSec;
          cleanup();
          onComplete(finalSec);
        }
      }, 28);

      return {
        cancel: cleanup,
        getExpectedIncomingEndSec: () => expectedIncomingEndSec,
        engineLabel: 'Signalsmith Stretch WASM (<1ms Lock)'
      };
    } catch {
      return null;
    }
  }

  async startTransition(params: DjWorkletTransitionParams): Promise<ActiveDjWorkletSession | null> {
    // 1. Prefer Signalsmith Stretch WASM (studio phase-vocoder time-stretcher)
    const signalsmithSession = await this.tryStartSignalsmithTransition(params);
    if (signalsmithSession) {
      return signalsmithSession;
    }

    // 2. Automatic fallback to self-contained WSOLA AudioWorklet
    const {
      ctx,
      destinationNode,
      outgoingBuffer,
      incomingBuffer,
      outgoingStartSec,
      incomingEntrySec,
      plan,
      userVolume,
      onProgress,
      onReadyToHandoffAudio,
      onComplete,
      onError
    } = params;

    const ok = await this.ensureRegistered(ctx);
    if (!ok) return null;

    const fadeSec = Math.max(0.8, Math.min(14, plan.durationSec));
    const outgoingTempoTargetRatio = Math.max(0.88, Math.min(1.12, plan.outgoingTempoTargetRatio ?? 1.0));
    const incomingTempoStartRatio = Math.max(0.88, Math.min(1.12, plan.incomingTempoStartRatio ?? plan.tempoRatio ?? 1.0));

    // Only slice the exact transition window (+2.5s margin) so we transfer ~3-4 MB, never full songs
    const outWindowSec = Math.min(outgoingBuffer.duration - outgoingStartSec, fadeSec * 1.2 + 3.0);
    const inWindowSec = Math.min(incomingBuffer.duration - incomingEntrySec, fadeSec * 1.2 + 3.0);
    if (outWindowSec < 0.8 || inWindowSec < 0.8) {
      return null;
    }

    const outSlice = extractStereoTransitionSlice(outgoingBuffer, outgoingStartSec, outWindowSec);
    const inSlice = extractStereoTransitionSlice(incomingBuffer, incomingEntrySec, inWindowSec);

    const node = new AudioWorkletNode(ctx, 'lumen-dj-mixer-processor', {
      numberOfInputs: 0,
      numberOfOutputs: 1,
      outputChannelCount: [2]
    });

    node.connect(destinationNode);

    const gainLinearTrim = Math.min(1.18, Math.max(0.56, Math.pow(10, plan.gainCompensationDb / 20)));
    const expectedIncomingAdvanceSec = computeRampedTrackAdvanceSec(fadeSec, incomingTempoStartRatio, 1.0, 0.62);
    const expectedIncomingEndSec = inSlice.actualStartSec + expectedIncomingAdvanceSec;

    // Optional relative outro loop window inside outSlice
    let outroLoopRelStartSec = -1;
    let outroLoopDurationSec = 0;
    if (
      typeof plan.outroLoopStartSec === 'number' &&
      typeof plan.outroLoopDurationSec === 'number' &&
      plan.outroLoopDurationSec >= 1.2
    ) {
      const rel = plan.outroLoopStartSec - outSlice.actualStartSec;
      if (rel >= 0 && rel + plan.outroLoopDurationSec < outWindowSec - 0.15) {
        outroLoopRelStartSec = rel;
        outroLoopDurationSec = plan.outroLoopDurationSec;
      }
    }

    let cleaned = false;
    const cleanup = () => {
      if (cleaned) return;
      cleaned = true;
      try {
        node.port.postMessage({ type: 'cancel' });
      } catch {}
      try {
        node.disconnect();
      } catch {}
      node.port.onmessage = null;
    };

    node.port.onmessage = (ev) => {
      const msg = ev.data;
      if (!msg || cleaned) return;
      if (msg.type === 'progress') {
        onProgress(msg.progress, msg.incomingTrackSec);
      } else if (msg.type === 'handoff') {
        onReadyToHandoffAudio(msg.incomingTrackSec);
      } else if (msg.type === 'complete') {
        const finalSec = typeof msg.incomingTrackSec === 'number' ? msg.incomingTrackSec : expectedIncomingEndSec;
        cleanup();
        onComplete(finalSec);
      }
    };

    node.onprocessorerror = () => {
      cleanup();
      onError('DJ AudioWorklet processor encountered an error');
    };

    // Transfer ArrayBuffers with zero-copy semantics directly to the real-time audio thread
    node.port.postMessage(
      {
        type: 'start',
        outL: outSlice.left,
        outR: outSlice.right,
        outSr: outSlice.sampleRate,
        inL: inSlice.left,
        inR: inSlice.right,
        inSr: inSlice.sampleRate,
        config: {
          durationSec: fadeSec,
          handoffProgressRatio: Math.max(0.28, Math.min(0.72, plan.handoffProgressRatio || 0.48)),
          curveShape: plan.curveShape,
          gainLinearTrim,
          userVolume: Math.max(0.05, Math.min(1, userVolume)),
          outgoingTempoTargetRatio,
          incomingTempoStartRatio,
          outgoingBassCutDb: plan.outgoingBassCutDb ?? -10,
          incomingBassStartDb: plan.incomingBassStartDb ?? -11,
          midScoopDb: plan.midScoopDb ?? 0,
          outgoingHighPassHz: plan.outgoingHighPassHz ?? 20,
          echoOutWetGain: plan.echoOutWetGain ?? 0,
          echoDelayMs: plan.echoDelayMs ?? 375,
          incomingActualStartSec: inSlice.actualStartSec,
          outroLoopRelStartSec,
          outroLoopDurationSec
        }
      },
      [outSlice.left.buffer, outSlice.right.buffer, inSlice.left.buffer, inSlice.right.buffer]
    );

    return {
      cancel: cleanup,
      getExpectedIncomingEndSec: () => expectedIncomingEndSec,
      node
    };
  }
}

export const LumenDjTransitionWorkletEngine = new LumenDjTransitionWorkletEngineClass();
