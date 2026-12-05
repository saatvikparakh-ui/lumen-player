import type { Track } from '../../types/music.ts';
import { AudioEngine } from '../audioEngine.ts';
import { PlaybackResolver } from '../playbackAdapter.ts';
import { AudioAnalyzerService } from '../automix/audioAnalyzerService.ts';
import {
  DEFAULT_DJ_CONTROLS,
  type BuildToCuePlan,
  type DeckEqState,
  type DjControlState,
  type SavedMixProject
} from './mixStudioTypes.ts';
import { detectTrackCapabilities } from './buildToCuePlanner.ts';

export type MixEngineStatus =
  | 'idle'
  | 'preparing'
  | 'previewing'
  | 'mixing'
  | 'live_dj'
  | 'playing_deck_a'
  | 'playing_deck_b'
  | 'completed'
  | 'error';

export interface MixStudioPlaybackSnapshot {
  status: MixEngineStatus;
  progress: number; // 0..1
  deckATimeSec: number;
  deckBTimeSec: number;
  deckADurationSec: number;
  deckBDurationSec: number;
  deckAPlaying: boolean;
  deckBPlaying: boolean;
  activeLabel: string;
  errorMessage: string | null;
  ownsAudio: boolean;
}

interface DeckAudioGraph {
  el: HTMLAudioElement;
  source: MediaElementAudioSourceNode | null;
  lowEq: BiquadFilterNode | null;
  midEq: BiquadFilterNode | null;
  highEq: BiquadFilterNode | null;
  filter: BiquadFilterNode | null;
  gain: GainNode | null;
  loadedTrackId: string | null;
  resolvedUrl: string | null;
}

function encodeWav16Stereo(buffer: AudioBuffer): Blob {
  const numChannels = Math.min(2, buffer.numberOfChannels);
  const length = buffer.length;
  const sampleRate = buffer.sampleRate;
  const dataSize = length * 4; // 16-bit stereo
  const out = new ArrayBuffer(44 + dataSize);
  const view = new DataView(out);

  const writeStr = (offset: number, s: string) => {
    for (let i = 0; i < s.length; i++) view.setUint8(offset + i, s.charCodeAt(i));
  };
  writeStr(0, 'RIFF');
  view.setUint32(4, 36 + dataSize, true);
  writeStr(8, 'WAVE');
  writeStr(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 2, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 4, true);
  view.setUint16(32, 4, true);
  view.setUint16(34, 16, true);
  writeStr(36, 'data');
  view.setUint32(40, dataSize, true);

  const ch0 = buffer.getChannelData(0);
  const ch1 = numChannels > 1 ? buffer.getChannelData(1) : ch0;
  let offset = 44;
  for (let i = 0; i < length; i++) {
    const l = Math.max(-1, Math.min(1, ch0[i]));
    const r = Math.max(-1, Math.min(1, ch1[i]));
    view.setInt16(offset, Math.round(l * 32767), true);
    view.setInt16(offset + 2, Math.round(r * 32767), true);
    offset += 4;
  }
  return new Blob([out], { type: 'audio/wav' });
}

class MixStudioAudioEngineClass {
  private ctx: AudioContext | null = null;
  private deckA: DeckAudioGraph | null = null;
  private deckB: DeckAudioGraph | null = null;
  private rafId: number | null = null;
  private activeTimerIds: number[] = [];
  private ownsAudio = false;
  private mainPlayerWasPlaying = false;
  private djControls: DjControlState = { ...DEFAULT_DJ_CONTROLS };
  private state: MixStudioPlaybackSnapshot = {
    status: 'idle',
    progress: 0,
    deckATimeSec: 0,
    deckBTimeSec: 0,
    deckADurationSec: 0,
    deckBDurationSec: 0,
    deckAPlaying: false,
    deckBPlaying: false,
    activeLabel: 'Ready',
    errorMessage: null,
    ownsAudio: false
  };
  private lastKnownBpmA: number | null = null;
  private lastKnownBpmB: number | null = null;
  private listeners = new Set<(snap: MixStudioPlaybackSnapshot) => void>();

  private emit(): void {
    const snap = { ...this.state };
    this.listeners.forEach((fn) => {
      try {
        fn(snap);
      } catch {
        // ignore
      }
    });
  }

  private setState(patch: Partial<MixStudioPlaybackSnapshot>): void {
    this.state = { ...this.state, ...patch };
    this.emit();
  }

  getSnapshot(): MixStudioPlaybackSnapshot {
    return { ...this.state };
  }

  subscribe(fn: (snap: MixStudioPlaybackSnapshot) => void): () => void {
    this.listeners.add(fn);
    fn(this.getSnapshot());
    return () => {
      this.listeners.delete(fn);
    };
  }

  private ensureAudioContext(): AudioContext {
    if (!this.ctx) {
      const AC = window.AudioContext || (window as any).webkitAudioContext;
      this.ctx = new AC();
    }
    if (this.ctx.state === 'suspended') {
      this.ctx.resume().catch(() => {});
    }
    return this.ctx;
  }

  private ensureDeck(which: 'A' | 'B'): DeckAudioGraph {
    const existing = which === 'A' ? this.deckA : this.deckB;
    if (existing) return existing;

    const el = new Audio();
    el.crossOrigin = 'anonymous';
    el.preload = 'auto';

    let source: MediaElementAudioSourceNode | null = null;
    let lowEq: BiquadFilterNode | null = null;
    let midEq: BiquadFilterNode | null = null;
    let highEq: BiquadFilterNode | null = null;
    let filter: BiquadFilterNode | null = null;
    let gain: GainNode | null = null;

    try {
      const ctx = this.ensureAudioContext();
      source = ctx.createMediaElementSource(el);
      lowEq = ctx.createBiquadFilter();
      lowEq.type = 'lowshelf';
      lowEq.frequency.value = 180;

      midEq = ctx.createBiquadFilter();
      midEq.type = 'peaking';
      midEq.frequency.value = 1000;
      midEq.Q.value = 1.0;

      highEq = ctx.createBiquadFilter();
      highEq.type = 'highshelf';
      highEq.frequency.value = 5500;

      filter = ctx.createBiquadFilter();
      filter.type = 'allpass';
      filter.frequency.value = 1000;

      gain = ctx.createGain();
      gain.gain.value = which === 'A' ? 1 : 0;

      source.connect(lowEq);
      lowEq.connect(midEq);
      midEq.connect(highEq);
      highEq.connect(filter);
      filter.connect(gain);
      gain.connect(ctx.destination);
    } catch {
      // Fallback: plain HTMLAudioElement volume control if MediaElementSource fails
    }

    const graph: DeckAudioGraph = {
      el,
      source,
      lowEq,
      midEq,
      highEq,
      filter,
      gain,
      loadedTrackId: null,
      resolvedUrl: null
    };
    if (which === 'A') this.deckA = graph;
    else this.deckB = graph;
    return graph;
  }

  /**
   * Authoritative Audio Ownership: pauses main Lumen AudioEngine (without altering its queue)
   * when Mix Studio starts live audio, so two audio engines NEVER play over each other.
   */
  private acquireAudioOwnership(): void {
    if (this.ownsAudio) return;
    this.ownsAudio = true;
    try {
      const playing = Boolean((AudioEngine as any).getIsPlaying?.());
      this.mainPlayerWasPlaying = playing;
      if (playing) {
        AudioEngine.pause();
      }
    } catch {
      this.mainPlayerWasPlaying = false;
    }
    this.setState({ ownsAudio: true });
  }

  releaseAudioOwnership(restoreMainPlayer = false): void {
    this.stop();
    if (!this.ownsAudio) return;
    this.ownsAudio = false;
    if (restoreMainPlayer && this.mainPlayerWasPlaying) {
      try {
        (AudioEngine as any).resume?.();
      } catch {
        // ignore
      }
    }
    this.mainPlayerWasPlaying = false;
    this.setState({ ownsAudio: false });
  }

  private clearTimers(): void {
    if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
    for (const id of this.activeTimerIds) {
      window.clearTimeout(id);
    }
    this.activeTimerIds = [];
  }

  stop(): void {
    this.clearTimers();
    try {
      this.deckA?.el.pause();
    } catch {}
    try {
      this.deckB?.el.pause();
    } catch {}
    this.setState({
      status: 'idle',
      progress: 0,
      deckAPlaying: false,
      deckBPlaying: false,
      activeLabel: 'Stopped',
      errorMessage: null
    });
  }

  async resolveAndLoadDeck(which: 'A' | 'B', track: Track): Promise<DeckAudioGraph> {
    const deck = this.ensureDeck(which);
    if (deck.loadedTrackId === track.id && deck.resolvedUrl && deck.el.src) {
      return deck;
    }

    const resolved = await PlaybackResolver.resolvePlayback(track);
    const audioUrl =
      resolved?.streamUrl ||
      (resolved as any)?.url ||
      (resolved as any)?.src ||
      track.streamUrl ||
      '';
    if (!audioUrl) {
      throw new Error(`Could not resolve playable audio for "${track.title}".`);
    }

    deck.loadedTrackId = track.id;
    deck.resolvedUrl = audioUrl;
    deck.el.src = audioUrl;
    deck.el.load();

    await new Promise<void>((resolve, reject) => {
      const timeout = window.setTimeout(() => {
        cleanup();
        resolve();
      }, 6500);
      const onReady = () => {
        cleanup();
        resolve();
      };
      const onErr = () => {
        cleanup();
        reject(new Error(`Audio failed to load for "${track.title}".`));
      };
      const cleanup = () => {
        window.clearTimeout(timeout);
        deck.el.removeEventListener('canplay', onReady);
        deck.el.removeEventListener('loadedmetadata', onReady);
        deck.el.removeEventListener('error', onErr);
      };
      if (deck.el.readyState >= 1) {
        cleanup();
        resolve();
        return;
      }
      deck.el.addEventListener('canplay', onReady, { once: true });
      deck.el.addEventListener('loadedmetadata', onReady, { once: true });
      deck.el.addEventListener('error', onErr, { once: true });
    });

    return deck;
  }

  async analyzeTrackForStudio(track: Track) {
    try {
      const resolved = await PlaybackResolver.resolvePlayback(track);
      const audioUrl =
        resolved?.streamUrl ||
        (resolved as any)?.url ||
        (resolved as any)?.src ||
        track.streamUrl ||
        '';
      if (!audioUrl) return null;
      return await AudioAnalyzerService.analyzeTrack(track, {
        resolvedStreamUrl: audioUrl,
        durationSec: resolved?.duration || track.duration,
        timeoutMs: 3500
      });
    } catch {
      return null;
    }
  }

  private applyDeckEq(deck: DeckAudioGraph | null, eq: DeckEqState): void {
    if (!deck || !this.ctx) return;
    const now = this.ctx.currentTime;
    if (deck.lowEq) deck.lowEq.gain.setTargetAtTime(eq.lowDb, now, 0.03);
    if (deck.midEq) deck.midEq.gain.setTargetAtTime(eq.midDb, now, 0.03);
    if (deck.highEq) deck.highEq.gain.setTargetAtTime(eq.highDb, now, 0.03);
    if (deck.filter) {
      if (Math.abs(eq.filterValue) < 0.04) {
        deck.filter.type = 'allpass';
      } else if (eq.filterValue > 0) {
        deck.filter.type = 'highpass';
        const freq = 60 + Math.pow(eq.filterValue, 2) * 3800;
        deck.filter.frequency.setTargetAtTime(freq, now, 0.04);
      } else {
        deck.filter.type = 'lowpass';
        const freq = 18000 * Math.pow(1 - Math.abs(eq.filterValue) * 0.92, 2) + 280;
        deck.filter.frequency.setTargetAtTime(freq, now, 0.04);
      }
    }
  }

  updateDjControls(patch: Partial<DjControlState>): void {
    this.djControls = {
      ...this.djControls,
      ...patch,
      eqA: { ...this.djControls.eqA, ...(patch.eqA || {}) },
      eqB: { ...this.djControls.eqB, ...(patch.eqB || {}) }
    };

    this.applyDeckEq(this.deckA, this.djControls.eqA);
    this.applyDeckEq(this.deckB, this.djControls.eqB);

    // Live Equal-Power Crossfader
    const xf = Math.max(0, Math.min(1, this.djControls.crossfader));
    const gainA = Math.cos(xf * Math.PI * 0.5);
    const gainB = Math.sin(xf * Math.PI * 0.5);
    if (this.deckA?.gain && this.ctx) {
      this.deckA.gain.gain.setTargetAtTime(gainA, this.ctx.currentTime, 0.02);
    } else if (this.deckA) {
      this.deckA.el.volume = gainA;
    }
    if (this.deckB?.gain && this.ctx) {
      this.deckB.gain.gain.setTargetAtTime(gainB, this.ctx.currentTime, 0.02);
    } else if (this.deckB) {
      this.deckB.el.volume = gainB;
    }

    // Live Tempo Control on Deck B (combines BPM Sync + manual Tempo Offset!)
    if (this.deckB) {
      let baseRate = 1.0;
      if (this.djControls.syncEnabled && this.lastKnownBpmA && this.lastKnownBpmB) {
        let ratio = this.lastKnownBpmA / this.lastKnownBpmB;
        if (ratio > 1.75) ratio /= 2;
        else if (ratio < 0.62) ratio *= 2;
        if (Math.abs(ratio - 1) <= 0.14) baseRate = ratio;
      }
      const offsetMult = 1 + (this.djControls.tempoOffsetPct || 0) / 100;
      const rate = Math.max(0.85, Math.min(1.15, baseRate * offsetMult));
      this.deckB.el.playbackRate = rate;
      (this.deckB.el as any).preservesPitch = true;
    }
  }

  private snapToNearestBeat(targetSec: number, beats?: number[]): number {
    if (!this.djControls.quantizeEnabled || !beats || beats.length === 0) return targetSec;
    let best = targetSec;
    let bestDiff = 0.6;
    for (const b of beats) {
      const d = Math.abs(b - targetSec);
      if (d < bestDiff) {
        bestDiff = d;
        best = b;
      }
    }
    return best;
  }

  private ensureLiveMonitorLoop(): void {
    if (this.rafId !== null) return;
    let lastUiEmitMs = 0;
    const tick = () => {
      const aPlaying = Boolean(this.deckA && !this.deckA.el.paused && !this.deckA.el.ended);
      const bPlaying = Boolean(this.deckB && !this.deckB.el.paused && !this.deckB.el.ended);

      // Seamless DJ Section Looping on Deck A (repeats startSec -> endSec while blending!)
      const loopA = this.djControls.loopDeckA;
      if (
        aPlaying &&
        this.deckA &&
        loopA &&
        loopA.active &&
        loopA.endSec > loopA.startSec + 0.35 &&
        this.deckA.el.currentTime >= loopA.endSec - 0.045
      ) {
        this.deckA.el.currentTime = loopA.startSec;
      }

      // Throttle React UI emits to ~8 FPS (every 120ms) so Android WebView never hits ANR!
      const nowMs = performance.now();
      if (nowMs - lastUiEmitMs >= 120 || (!aPlaying && !bPlaying)) {
        lastUiEmitMs = nowMs;
        this.setState({
          deckATimeSec: this.deckA?.el.currentTime || 0,
          deckBTimeSec: this.deckB?.el.currentTime || 0,
          deckADurationSec: this.deckA?.el.duration || 0,
          deckBDurationSec: this.deckB?.el.duration || 0,
          deckAPlaying: aPlaying,
          deckBPlaying: bPlaying,
          status: aPlaying && bPlaying ? 'live_dj' : aPlaying ? 'playing_deck_a' : bPlaying ? 'playing_deck_b' : 'idle'
        });
      }

      if (aPlaying || bPlaying) {
        this.rafId = requestAnimationFrame(tick);
      } else {
        this.rafId = null;
      }
    };
    this.rafId = requestAnimationFrame(tick);
  }

  /**
   * True Simultaneous Dual-Deck Live DJ Transport:
   * Plays or pauses Deck A or Deck B WITHOUT stopping the other deck, honoring live
   * Crossfader, 3-Band EQ, Filter, BPM Sync, Tempo Offset, Quantize, and Section Looping!
   */
  async toggleLiveDeck(
    which: 'A' | 'B',
    track: Track,
    startSec?: number,
    bpmA?: number | null,
    bpmB?: number | null,
    beats?: number[]
  ): Promise<void> {
    if (typeof bpmA === 'number') this.lastKnownBpmA = bpmA;
    if (typeof bpmB === 'number') this.lastKnownBpmB = bpmB;

    const existing = which === 'A' ? this.deckA : this.deckB;
    if (existing && existing.loadedTrackId === track.id && !existing.el.paused) {
      existing.el.pause();
      const other = which === 'A' ? this.deckB : this.deckA;
      const otherPlaying = Boolean(other && !other.el.paused && !other.el.ended);
      this.setState({
        deckAPlaying: which === 'A' ? false : otherPlaying,
        deckBPlaying: which === 'B' ? false : otherPlaying,
        status: otherPlaying ? (which === 'A' ? 'playing_deck_b' : 'playing_deck_a') : 'idle',
        activeLabel: otherPlaying ? `Live DJ: Deck ${which === 'A' ? 'B' : 'A'} playing` : 'Paused'
      });
      return;
    }

    this.acquireAudioOwnership();
    this.setState({ activeLabel: `Loading Deck ${which}...`, errorMessage: null });

    try {
      const deck = await this.resolveAndLoadDeck(which, track);
      const ctx = this.ensureAudioContext();
      if (ctx.state === 'suspended') {
        await ctx.resume().catch(() => {});
      }

      if (typeof startSec === 'number' && Number.isFinite(startSec)) {
        const snapped = this.snapToNearestBeat(startSec, beats);
        deck.el.currentTime = Math.max(0, Math.min(snapped, (deck.el.duration || track.duration || 180) - 1));
      }

      // Apply live Crossfader, EQ, Filter, and BPM Sync + Tempo Offset right before play!
      this.updateDjControls({});
      await deck.el.play();

      const aPlaying = Boolean(this.deckA && !this.deckA.el.paused);
      const bPlaying = Boolean(this.deckB && !this.deckB.el.paused);
      this.setState({
        deckAPlaying: aPlaying,
        deckBPlaying: bPlaying,
        status: aPlaying && bPlaying ? 'live_dj' : which === 'A' ? 'playing_deck_a' : 'playing_deck_b',
        activeLabel: aPlaying && bPlaying ? 'Live DJ: Both Decks Active' : `Live Deck ${which}: ${track.title}`
      });
      this.ensureLiveMonitorLoop();
    } catch (err: any) {
      this.setState({
        status: 'error',
        errorMessage: err?.message || `Unable to play Deck ${which}.`
      });
    }
  }

  jumpDeckTo(which: 'A' | 'B', targetSec: number, beats?: number[]): void {
    const deck = which === 'A' ? this.deckA : this.deckB;
    if (!deck) return;
    const snapped = this.snapToNearestBeat(targetSec, beats);
    try {
      deck.el.currentTime = Math.max(0, Math.min(snapped, (deck.el.duration || 180) - 0.5));
    } catch {}
  }

  async playSingleDeckAt(which: 'A' | 'B', track: Track, startSec: number): Promise<void> {
    this.stop();
    this.acquireAudioOwnership();
    this.setState({ status: 'preparing', activeLabel: `Loading Deck ${which}...`, errorMessage: null });
    try {
      const deck = await this.resolveAndLoadDeck(which, track);
      const other = which === 'A' ? this.deckB : this.deckA;
      if (other) other.el.pause();

      if (deck.gain && this.ctx) deck.gain.gain.setValueAtTime(1, this.ctx.currentTime);
      else deck.el.volume = 1;

      deck.el.currentTime = Math.max(0, Math.min(startSec, (deck.el.duration || track.duration || 180) - 1));
      await deck.el.play();

      this.setState({
        status: which === 'A' ? 'playing_deck_a' : 'playing_deck_b',
        activeLabel: `Auditioning Deck ${which}: ${track.title}`
      });

      const tick = () => {
        if (deck.el.paused || deck.el.ended) return;
        this.setState({
          deckATimeSec: this.deckA?.el.currentTime || 0,
          deckBTimeSec: this.deckB?.el.currentTime || 0,
          deckADurationSec: this.deckA?.el.duration || 0,
          deckBDurationSec: this.deckB?.el.duration || 0
        });
        this.rafId = requestAnimationFrame(tick);
      };
      this.rafId = requestAnimationFrame(tick);
    } catch (err: any) {
      this.setState({
        status: 'error',
        errorMessage: err?.message || `Unable to play Deck ${which}.`
      });
    }
  }

  /**
   * Executes either a short focused Preview OR a full live Build & Mix transition
   * using the exact same BuildToCuePlan (EQ, bass-swap, filter sweep, tempo ratio, and landing cue).
   */
  async executeBuildToCue(
    deckATrack: Track,
    deckBTrack: Track,
    plan: BuildToCuePlan,
    isPreview: boolean
  ): Promise<void> {
    this.stop();
    this.acquireAudioOwnership();
    this.setState({
      status: 'preparing',
      progress: 0,
      activeLabel: isPreview ? 'Preparing Build-to-Cue preview...' : 'Preparing Build & Mix...',
      errorMessage: null
    });

    try {
      const [dA, dB] = await Promise.all([
        this.resolveAndLoadDeck('A', deckATrack),
        this.resolveAndLoadDeck('B', deckBTrack)
      ]);

      const ctx = this.ensureAudioContext();
      const leadInSec = isPreview ? 3.5 : 4.0;
      const startASec = Math.max(0, plan.exitCueSec - leadInSec);
      const buildupSec = Math.max(1.5, plan.buildupDurationSec);
      const totalRunSec = leadInSec + buildupSec + (isPreview ? 5.5 : 0);

      // Prepare Deck A
      dA.el.playbackRate = 1.0;
      dA.el.currentTime = startASec;
      if (dA.gain) {
        dA.gain.gain.cancelScheduledValues(ctx.currentTime);
        dA.gain.gain.setValueAtTime(1.0, ctx.currentTime);
      } else {
        dA.el.volume = 1.0;
      }
      if (dA.lowEq) dA.lowEq.gain.setValueAtTime(0, ctx.currentTime);
      if (dA.filter) dA.filter.type = 'allpass';

      // Prepare Deck B right at buildupStartSec (lands at resolvedLandingCueSec after buildupSec!)
      const djTempoMult = 1 + (this.djControls.tempoOffsetPct || 0) / 100;
      const effectiveTempoB = Math.max(0.85, Math.min(1.15, (plan.tempoRatio || 1.0) * djTempoMult));
      dB.el.playbackRate = effectiveTempoB;
      (dB.el as any).preservesPitch = plan.preservePitch !== false;
      dB.el.currentTime = Math.max(0, plan.buildupStartSec);
      if (dB.gain) {
        dB.gain.gain.cancelScheduledValues(ctx.currentTime);
        dB.gain.gain.setValueAtTime(0.0001, ctx.currentTime);
      } else {
        dB.el.volume = 0;
      }
      if (dB.lowEq) dB.lowEq.gain.setValueAtTime(plan.incomingBassStartDb, ctx.currentTime);
      if (dB.filter) dB.filter.type = 'allpass';

      await dA.el.play();

      const startedWallMs = performance.now();
      this.setState({
        status: isPreview ? 'previewing' : 'mixing',
        activeLabel: isPreview
          ? `Preview: Leading into ${plan.strategy} buildup...`
          : `Playing Deck A → Building to ${plan.resolvedLandingCueSec.toFixed(1)}s cue...`
      });

      // Schedule Deck B entry + bass-swap EQ + equal-power crossfade after leadInSec
      const enterTimer = window.setTimeout(async () => {
        try {
          await dB.el.play();
          const t0 = ctx.currentTime;
          const tMid = t0 + buildupSec * 0.55;
          const tLand = t0 + buildupSec;

          // Equal-power / DJ S-curve gain automation
          if (dA.gain && dB.gain) {
            dA.gain.gain.setValueAtTime(1.0, t0);
            dA.gain.gain.linearRampToValueAtTime(0.75, tMid);
            dA.gain.gain.linearRampToValueAtTime(0.0001, tLand);

            const targetB = Math.pow(10, (plan.gainCompensationDb || 0) / 20);
            const clampedTargetB = Math.max(0.65, Math.min(1.25, targetB));
            dB.gain.gain.setValueAtTime(0.0001, t0);
            dB.gain.gain.linearRampToValueAtTime(clampedTargetB * 0.72, tMid);
            dB.gain.gain.linearRampToValueAtTime(clampedTargetB, tLand);
          }

          // 3-band Bass-Swap EQ & High-Pass Sweep right into the Landing Cue
          if (dA.lowEq && dB.lowEq) {
            dA.lowEq.gain.setValueAtTime(0, t0);
            dA.lowEq.gain.linearRampToValueAtTime(plan.outgoingBassCutDb, tMid);

            dB.lowEq.gain.setValueAtTime(plan.incomingBassStartDb, t0);
            dB.lowEq.gain.linearRampToValueAtTime(plan.incomingBassStartDb * 0.4, tMid);
            dB.lowEq.gain.linearRampToValueAtTime(0, tLand);
          }

          if (dA.filter && plan.outgoingHighPassHz > 100) {
            dA.filter.type = 'highpass';
            dA.filter.frequency.setValueAtTime(40, t0);
            dA.filter.frequency.exponentialRampToValueAtTime(plan.outgoingHighPassHz, tLand);
          }

          this.setState({
            activeLabel: `Building (${plan.buildupBars} bars · ${plan.strategy}) → Landing at ${plan.resolvedLandingCueSec.toFixed(1)}s`
          });

          // At exact Landing Cue: Deck A stops cleanly, Deck B returns to 1.0x natural tempo & full clarity
          const landTimer = window.setTimeout(() => {
            try {
              dA.el.pause();
            } catch {}
            dB.el.playbackRate = 1.0;
            if (dB.lowEq) dB.lowEq.gain.setTargetAtTime(0, ctx.currentTime, 0.04);
            this.setState({
              activeLabel: `Landed on Cue (${plan.resolvedLandingCueSec.toFixed(1)}s) — Playing ${deckBTrack.title}`
            });

            if (isPreview) {
              const endPreviewTimer = window.setTimeout(() => {
                try {
                  dB.el.pause();
                } catch {}
                this.clearTimers();
                this.setState({
                  status: 'completed',
                  progress: 1,
                  activeLabel: 'Preview complete — Ready to Build & Mix or Save'
                });
              }, 5500);
              this.activeTimerIds.push(endPreviewTimer);
            }
          }, Math.round(buildupSec * 1000));
          this.activeTimerIds.push(landTimer);
        } catch (err: any) {
          this.setState({
            status: 'error',
            errorMessage: err?.message || 'Deck B failed to start during buildup.'
          });
        }
      }, Math.round(leadInSec * 1000));
      this.activeTimerIds.push(enterTimer);

      let lastMixUiEmitMs = 0;
      const tick = () => {
        if (this.state.status !== 'previewing' && this.state.status !== 'mixing') return;
        // Honor active Deck A section loop during Preview / Build & Mix too!
        const loopA = this.djControls.loopDeckA;
        if (
          loopA &&
          loopA.active &&
          !dA.el.paused &&
          loopA.endSec > loopA.startSec + 0.35 &&
          dA.el.currentTime >= loopA.endSec - 0.045
        ) {
          dA.el.currentTime = loopA.startSec;
        }
        const nowMs = performance.now();
        if (nowMs - lastMixUiEmitMs >= 120) {
          lastMixUiEmitMs = nowMs;
          const elapsed = (nowMs - startedWallMs) / 1000;
          const pct = isPreview
            ? Math.min(1, elapsed / Math.max(1, totalRunSec))
            : Math.min(1, elapsed / Math.max(1, leadInSec + buildupSec));
          this.setState({
            progress: pct,
            deckATimeSec: dA.el.currentTime || 0,
            deckBTimeSec: dB.el.currentTime || 0,
            deckADurationSec: dA.el.duration || deckATrack.duration || 0,
            deckBDurationSec: dB.el.duration || deckBTrack.duration || 0,
            deckAPlaying: !dA.el.paused && !dA.el.ended,
            deckBPlaying: !dB.el.paused && !dB.el.ended
          });
        }
        this.rafId = requestAnimationFrame(tick);
      };
      this.rafId = requestAnimationFrame(tick);
    } catch (err: any) {
      this.setState({
        status: 'error',
        errorMessage: err?.message || 'Mix execution failed.'
      });
    }
  }

  /**
   * Authorized Offline WAV Export — strictly enforced for local / personal-server audio only.
   */
  async exportAuthorizedLocalMixToWav(project: SavedMixProject, plan: BuildToCuePlan): Promise<Blob> {
    const capA = detectTrackCapabilities(project.deckA);
    const capB = detectTrackCapabilities(project.deckB);
    if (!capA.canExportAudio || !capB.canExportAudio) {
      throw new Error(
        capA.exportBlockedReason ||
          capB.exportBlockedReason ||
          'Audio export is only permitted for local or personal-server audio files.'
      );
    }

    const [resA, resB] = await Promise.all([
      PlaybackResolver.resolvePlayback(project.deckA),
      PlaybackResolver.resolvePlayback(project.deckB)
    ]);
    const urlA = resA?.streamUrl || (resA as any)?.url || (resA as any)?.src || project.deckA.streamUrl || '';
    const urlB = resB?.streamUrl || (resB as any)?.url || (resB as any)?.src || project.deckB.streamUrl || '';
    if (!urlA || !urlB) {
      throw new Error('Could not resolve local audio files for export.');
    }

    const [bufRawA, bufRawB] = await Promise.all([
      fetch(urlA).then((r) => r.arrayBuffer()),
      fetch(urlB).then((r) => r.arrayBuffer())
    ]);

    const decodeCtx = this.ensureAudioContext();
    const [audioBufA, audioBufB] = await Promise.all([
      decodeCtx.decodeAudioData(bufRawA.slice(0)),
      decodeCtx.decodeAudioData(bufRawB.slice(0))
    ]);

    const sampleRate = 44100;
    const preRollSec = 8;
    const postRollSec = 16;
    const startA = Math.max(0, plan.exitCueSec - preRollSec);
    const buildupSec = Math.max(1.5, plan.buildupDurationSec);
    const totalOutSec = preRollSec + buildupSec + postRollSec;

    const offline = new OfflineAudioContext(2, Math.ceil(totalOutSec * sampleRate), sampleRate);

    const srcA = offline.createBufferSource();
    srcA.buffer = audioBufA;
    const lowA = offline.createBiquadFilter();
    lowA.type = 'lowshelf';
    lowA.frequency.value = 180;
    const gainA = offline.createGain();
    srcA.connect(lowA);
    lowA.connect(gainA);
    gainA.connect(offline.destination);

    const srcB = offline.createBufferSource();
    srcB.buffer = audioBufB;
    srcB.playbackRate.value = plan.tempoRatio || 1.0;
    const lowB = offline.createBiquadFilter();
    lowB.type = 'lowshelf';
    lowB.frequency.value = 180;
    const gainB = offline.createGain();
    srcB.connect(lowB);
    lowB.connect(gainB);
    gainB.connect(offline.destination);

    // Schedule Deck A
    gainA.gain.setValueAtTime(1, 0);
    gainA.gain.setValueAtTime(1, preRollSec);
    gainA.gain.linearRampToValueAtTime(0.0001, preRollSec + buildupSec);
    lowA.gain.setValueAtTime(0, preRollSec);
    lowA.gain.linearRampToValueAtTime(plan.outgoingBassCutDb, preRollSec + buildupSec * 0.55);
    srcA.start(0, startA, preRollSec + buildupSec + 0.5);

    // Schedule Deck B
    gainB.gain.setValueAtTime(0.0001, preRollSec);
    gainB.gain.linearRampToValueAtTime(1.0, preRollSec + buildupSec);
    lowB.gain.setValueAtTime(plan.incomingBassStartDb, preRollSec);
    lowB.gain.linearRampToValueAtTime(0, preRollSec + buildupSec);
    srcB.start(preRollSec, Math.max(0, plan.buildupStartSec), buildupSec + postRollSec);

    const rendered = await offline.startRendering();
    return encodeWav16Stereo(rendered);
  }
}

export const MixStudioAudioEngine = new MixStudioAudioEngineClass();
