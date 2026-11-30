import type { Track } from '../../types/music';
import { AudioEngine } from '../audioEngine';
import { resolveApiUrl } from '../apiConfig';
import { LumenAudio, isNativeAndroid } from '../nativeAudioBridge';
import { AudioAnalyzerService } from './audioAnalyzerService';
import { estimateLiveNextBeatSec } from './audioDspAnalyzerLogic';
import { planAutoMixTransition } from './autoMixTransitionPlanner';
import type {
  AutoMixCapabilities,
  AutoMixPlan,
  AutoMixSnapshot,
  MixResult,
  MixState,
  TrackAnalysis,
  TransitionStyle
} from './autoMixTypes';

class LumenAutoMixController {
  private initialized = false;
  private listeners = new Set<(snap: AutoMixSnapshot) => void>();
  private operationId = 0;
  private waitTimer: ReturnType<typeof setInterval> | null = null;
  private autoPrepareTrackId: string | null = null;
  private autoTriggeredForTrackId: string | null = null;
  private statusResetTimer: ReturnType<typeof setTimeout> | null = null;
  private lastKnownTrackId: string | null = null;
  private lastKnownPositionSec = 0;
  private isPaused = false;

  private snap: AutoMixSnapshot = {
    state: 'IDLE',
    mode: null,
    outgoingTrackId: null,
    incomingTrackId: null,
    incomingTrackTitle: null,
    incomingTrackArtist: null,
    incomingArtworkUrl: null,
    strategy: null,
    progress: 0,
    statusMessage: null,
    reason: null,
    error: null,
    lastPlan: null
  };

  init(): void {
    if (this.initialized) return;
    this.initialized = true;

    AudioEngine.onTrackChange((track) => {
      const incomingId = this.snap.incomingTrackId;
      const activelyMixingToThisTrack =
        this.snap.state === 'MIXING' && incomingId && track?.id === incomingId;

      if (!activelyMixingToThisTrack && this.isBusyState(this.snap.state)) {
        void this.cancelPendingMix();
      }
      this.autoPrepareTrackId = null;
      this.autoTriggeredForTrackId = null;
      this.lastKnownTrackId = track?.id ?? null;
      this.lastKnownPositionSec = 0;

      if (track && !AudioEngine.getDataSaver() && AudioEngine.getAutomix()) {
        setTimeout(() => {
          if (AudioEngine.getCurrentTrack()?.id === track.id) {
            void AudioAnalyzerService.analyzeTrack(track).catch(() => {});
          }
        }, 1200);
      }
    });

    AudioEngine.onPlayStateChange((playing) => {
      this.isPaused = !playing;
      if (!playing && (this.snap.state === 'PREPARING' || this.snap.state === 'WAITING_FOR_BEAT')) {
        void this.cancelPendingMix();
      }
    });

    AudioEngine.onQueueChange(() => {
      if (this.snap.state === 'PREPARING' || this.snap.state === 'WAITING_FOR_BEAT') {
        const currentNext = AudioEngine.peekNextTrack();
        if (!currentNext || currentNext.id !== this.snap.incomingTrackId) {
          void this.cancelPendingMix();
        }
      }
    });

    AudioEngine.onTimeUpdate((posSec, durSec) => {
      // Detect abrupt manual seek while waiting or preparing -> replan/cancel cleanly
      if (
        (this.snap.state === 'PREPARING' || this.snap.state === 'WAITING_FOR_BEAT') &&
        Math.abs(posSec - this.lastKnownPositionSec) > 3.5
      ) {
        void this.cancelPendingMix();
      }
      this.lastKnownPositionSec = posSec;

      if (this.isPaused || !durSec || durSec < 18) return;
      const track = AudioEngine.getCurrentTrack();
      if (!track || track.id !== this.lastKnownTrackId) return;

      // Mode B: Optional Automatic AutoMix near track ending
      if (!AudioEngine.getAutomix() || AudioEngine.getRepeatMode() === 'one') return;
      if (this.isBusyState(this.snap.state)) return;

      const remaining = durSec - posSec;
      // 18s before end: pre-warm incoming analysis + tail phase + idle deck buffer quietly
      if (remaining <= 18 && remaining > 9 && this.autoPrepareTrackId !== track.id && !AudioEngine.getDataSaver()) {
        this.autoPrepareTrackId = track.id;
        void AudioAnalyzerService.analyzeTrack(track, {
          resolvedStreamUrl: track.streamUrl,
          durationSec: durSec,
          includeOutroTail: true
        }).catch(() => {});
        const upcoming = AudioEngine.peekNextTrack();
        if (upcoming) {
          void AudioEngine.resolveTrackStreamForAutoMix(upcoming).then((resolved) => {
            if (resolved?.streamUrl) {
              void AudioAnalyzerService.analyzeTrack(upcoming, { resolvedStreamUrl: resolved.streamUrl }).catch(() => {});
              if (!isNativeAndroid()) {
                AudioEngine.prewarmDesktopNextDeck(resolved.streamUrl, 0, 1.0, true);
              }
            }
          });
        }
      }

      // 8.5s before natural end: engage Automatic AutoMix planner
      if (remaining <= 8.5 && remaining >= 1.2 && this.autoTriggeredForTrackId !== track.id) {
        this.autoTriggeredForTrackId = track.id;
        void this.runMixFlow('automatic');
      }
    });

    if (isNativeAndroid()) {
      LumenAudio.addListener('onAutoMixEvent', (ev) => {
        if (!ev) return;
        if (ev.stage === 'mixing') {
          this.emit({
            state: 'MIXING',
            progress: typeof ev.progress === 'number' ? Math.max(0, Math.min(1, ev.progress)) : this.snap.progress
          });
        } else if (ev.stage === 'completed') {
          const target = this.pendingNativeIncomingTrack;
          if (target) {
            AudioEngine.handleNativeAutoMixCompleted(target);
            this.pendingNativeIncomingTrack = null;
          }
          this.finishMixSuccess();
        } else if (ev.stage === 'cancelled') {
          this.pendingNativeIncomingTrack = null;
          this.setTransientState('CANCELLED', 'Mix cancelled');
        } else if (ev.stage === 'error') {
          this.pendingNativeIncomingTrack = null;
          this.setTransientState('ERROR', ev.message || 'Transition failed');
        }
      }).catch(() => {});
    }
  }

  private pendingNativeIncomingTrack: Track | null = null;

  private isBusyState(s: MixState): boolean {
    return s === 'PREPARING' || s === 'WAITING_FOR_BEAT' || s === 'MIXING';
  }

  getMixState(): MixState {
    return this.snap.state;
  }

  getMixSnapshot(): AutoMixSnapshot {
    return { ...this.snap };
  }

  subscribe(fn: (snap: AutoMixSnapshot) => void): () => void {
    this.init();
    this.listeners.add(fn);
    fn(this.getMixSnapshot());
    return () => this.listeners.delete(fn);
  }

  private emit(patch: Partial<AutoMixSnapshot>): void {
    this.snap = { ...this.snap, ...patch };
    const copy = this.getMixSnapshot();
    this.listeners.forEach((fn) => {
      try {
        fn(copy);
      } catch {
        // ignore listener errors
      }
    });
  }

  private clearTimers(): void {
    if (this.waitTimer) {
      clearInterval(this.waitTimer);
      this.waitTimer = null;
    }
    if (this.statusResetTimer) {
      clearTimeout(this.statusResetTimer);
      this.statusResetTimer = null;
    }
  }

  private setTransientState(state: MixState, message: string | null, durationMs = 2400): void {
    this.clearTimers();
    this.emit({
      state,
      progress: state === 'COMPLETED' ? 1 : 0,
      statusMessage: message,
      error: state === 'ERROR' ? message : null
    });
    this.statusResetTimer = setTimeout(() => {
        if (this.snap.state === state) {
        this.emit({
          state: 'IDLE',
          mode: null,
          outgoingTrackId: null,
          incomingTrackId: null,
          incomingTrackTitle: null,
          incomingTrackArtist: null,
          incomingArtworkUrl: null,
          strategy: null,
          progress: 0,
          statusMessage: null,
          error: null,
          outgoingBpm: null,
          incomingBpm: null,
          outgoingCamelot: null,
          incomingCamelot: null,
          tempoMatchPct: 0
        });
      }
    }, durationMs);
  }

  private finishMixSuccess(): void {
    const incomingTitle = this.snap.incomingTrackTitle;
    this.setTransientState(
      'COMPLETED',
      incomingTitle ? `Mixed into ${incomingTitle}` : 'Mix complete',
      1600
    );
  }

  async setAutomaticMixing(enabled: boolean): Promise<void> {
    AudioEngine.setAutomix(enabled);
    if (!enabled && this.snap.mode === 'automatic' && this.snap.state !== 'MIXING') {
      await this.cancelPendingMix();
    }
  }

  getStyle(): TransitionStyle {
    return AudioEngine.getAutomixStyle();
  }

  setStyle(style: TransitionStyle): void {
    AudioEngine.setAutomixStyle(style);
  }

  getBeatMatching(): boolean {
    return AudioEngine.getAutomixBeatMatch();
  }

  setBeatMatching(enabled: boolean): void {
    AudioEngine.setAutomixBeatMatch(enabled);
  }

  getTempoAdjustment(): boolean {
    return AudioEngine.getAutomixTempoAdjust();
  }

  setTempoAdjustment(enabled: boolean): void {
    AudioEngine.setAutomixTempoAdjust(enabled);
  }

  getCrossfadeFallback(): boolean {
    return AudioEngine.getAutomixCrossfadeFallback();
  }

  setCrossfadeFallback(enabled: boolean): void {
    AudioEngine.setAutomixCrossfadeFallback(enabled);
  }

  async getCapabilities(): Promise<AutoMixCapabilities> {
    if (isNativeAndroid()) {
      return {
        platform: 'android',
        dualDeckAudio: true,
        scheduledGainAutomation: true,
        dynamicEqCrossfade: true,
        pitchPreservingTempo: true,
        pcmAnalysisSupported: true,
        supportsAutomaticMode: true
      };
    }
    const hasWebAudio = AudioEngine.hasWebAudioGraph() || typeof AudioContext !== 'undefined';
    return {
      platform: typeof window !== 'undefined' && (window as any).lumenAPI ? 'desktop' : 'web',
      dualDeckAudio: true,
      scheduledGainAutomation: hasWebAudio,
      dynamicEqCrossfade: hasWebAudio,
      pitchPreservingTempo: true,
      pcmAnalysisSupported: hasWebAudio,
      supportsAutomaticMode: true
    };
  }

  async cancelPendingMix(): Promise<void> {
    this.operationId++;
    this.clearTimers();
    this.pendingNativeIncomingTrack = null;

    if (isNativeAndroid()) {
      await LumenAudio.cancelAutoMixTransition().catch(() => {});
    } else {
      AudioEngine.cancelDesktopAutoMixTransition();
    }

    if (this.isBusyState(this.snap.state)) {
      this.setTransientState('CANCELLED', 'Mix cancelled', 1200);
    }
  }

  /**
   * Primary user action: triggers intelligent transition from the current song to the next queued track.
   */
  async mixNext(): Promise<MixResult> {
    this.init();
    if (this.isBusyState(this.snap.state)) {
      return {
        ok: false,
        state: this.snap.state,
        reason: 'Transition already in progress'
      };
    }
    return this.runMixFlow('manual');
  }

  private async runMixFlow(mode: 'manual' | 'automatic'): Promise<MixResult> {
    const outgoing = AudioEngine.getCurrentTrack();
    if (!outgoing) {
      if (mode === 'manual') {
        this.setTransientState('UNAVAILABLE', 'No active track playing');
      }
      return { ok: false, state: 'UNAVAILABLE', reason: 'No active track playing' };
    }

    const incoming = AudioEngine.peekNextTrack();
    if (!incoming || (incoming.id === outgoing.id && AudioEngine.getRepeatMode() !== 'all')) {
      if (mode === 'manual') {
        this.setTransientState('UNAVAILABLE', 'No next song in queue');
      }
      return { ok: false, state: 'UNAVAILABLE', reason: 'No next song in queue' };
    }

    const opId = ++this.operationId;
    this.clearTimers();

    this.emit({
      state: 'PREPARING',
      mode,
      outgoingTrackId: outgoing.id,
      incomingTrackId: incoming.id,
      incomingTrackTitle: incoming.title,
      incomingTrackArtist: incoming.artist,
      incomingArtworkUrl: incoming.artworkUrl || null,
      progress: 0,
      statusMessage: mode === 'manual' ? `Preparing mix to ${incoming.title}...` : null,
      reason: null,
      error: null
    });

    try {
      // 1. Resolve incoming stream through existing PlaybackResolver
      const resolvedIncoming = await AudioEngine.resolveTrackStreamForAutoMix(incoming);
      if (opId !== this.operationId) {
        return { ok: false, state: 'CANCELLED', reason: 'Cancelled' };
      }

      if (!resolvedIncoming?.streamUrl) {
        if (mode === 'manual') {
          this.setTransientState('UNAVAILABLE', 'Could not resolve next track stream');
        } else {
          this.emit({ state: 'IDLE' });
        }
        return { ok: false, state: 'UNAVAILABLE', reason: 'Incoming track unavailable' };
      }

      const caps = await this.getCapabilities();
      const { positionSec, durationSec } = AudioEngine.getActivePositionAndDuration();

      // 2. Analyze outgoing (including tail phase/outro density) and incoming intro concurrently
      const [outAnalysisRaw, inAnalysis] = await Promise.all([
        (async (): Promise<TrackAnalysis> => {
          const cached = AudioAnalyzerService.getCachedAnalysis(outgoing.id);
          if (cached && cached.capability !== 'metadata_only' && typeof cached.tailAnchorBeatSec === 'number') {
            return cached;
          }
          const decoded = await AudioAnalyzerService.analyzeTrack(outgoing, {
            resolvedStreamUrl: outgoing.streamUrl,
            durationSec,
            timeoutMs: mode === 'manual' ? 1400 : 2500,
            includeOutroTail: true
          });
          if (decoded.capability !== 'metadata_only') return decoded;
          const live = await AudioEngine.sampleLiveTimeDomainBuffer(8192);
          if (live) {
            return AudioAnalyzerService.analyzeLiveTimeDomainSnapshot(outgoing, live.samples, live.sampleRate, durationSec);
          }
          return decoded;
        })(),
        AudioAnalyzerService.analyzeTrack(incoming, {
          resolvedStreamUrl: resolvedIncoming.streamUrl,
          durationSec: resolvedIncoming.duration,
          timeoutMs: mode === 'manual' ? 1800 : 2600
        })
      ]);

      if (opId !== this.operationId) {
        return { ok: false, state: 'CANCELLED', reason: 'Cancelled' };
      }

      // 3. Re-read fresh playback clock after async resolution/analysis
      const freshTiming = AudioEngine.getActivePositionAndDuration();
      const currentPos = freshTiming.positionSec || positionSec;
      const effectiveDur = freshTiming.durationSec || durationSec || outgoing.duration || 180;

      const plan = planAutoMixTransition({
        outgoingTrack: outgoing,
        incomingTrack: incoming,
        outgoingAnalysis: outAnalysisRaw,
        incomingAnalysis: inAnalysis,
        currentTimeSec: currentPos,
        outgoingDurationSec: effectiveDur,
        mode,
        isShuffle: AudioEngine.isShuffleEnabled(),
        config: {
          style: AudioEngine.getAutomixStyle(),
          beatMatching: AudioEngine.getAutomixBeatMatch(),
          tempoAdjustment: AudioEngine.getAutomixTempoAdjust(),
          maxTempoPercent: 3.0,
          crossfadeFallbackSec: AudioEngine.getCrossfade() || 4.8
        },
        capabilities: caps
      });

      // Live real-time phase lock on Desktop when partial/uncertain outro phase exists
      if (!isNativeAndroid() && plan.strategy === 'beat_matched_blend') {
        const liveBuf = await AudioEngine.sampleLiveTimeDomainBuffer(16384);
        const nowTiming = AudioEngine.getActivePositionAndDuration();
        if (liveBuf && nowTiming.positionSec > 0) {
          const snappedLiveBeat = estimateLiveNextBeatSec({
            livePcm: liveBuf.samples,
            sampleRate: liveBuf.sampleRate,
            captureEndPosSec: nowTiming.positionSec,
            knownBpm: outAnalysisRaw.bpm,
            minTargetSec: nowTiming.positionSec + 0.18,
            maxTargetSec: Math.min(effectiveDur - plan.durationSec - 0.15, nowTiming.positionSec + 2.5)
          });
          if (snappedLiveBeat !== null) {
            plan.triggerAtOutgoingSec = snappedLiveBeat;
            plan.outgoingEndSec = Number(Math.min(effectiveDur, snappedLiveBeat + plan.durationSec).toFixed(3));
            plan.beatAligned = true;
          }
        }
      }

      const tempoMatchPct = plan.tempoRatio !== 1 ? Number(((plan.tempoRatio - 1) * 100).toFixed(1)) : 0;

      this.emit({
        strategy: plan.strategy,
        lastPlan: plan,
        reason: plan.reason,
        outgoingBpm: plan.bpmA ?? outAnalysisRaw.bpm ?? null,
        incomingBpm: plan.bpmB ?? inAnalysis.bpm ?? null,
        outgoingCamelot: plan.keyA ?? outAnalysisRaw.key?.camelot ?? null,
        incomingCamelot: plan.keyB ?? inAnalysis.key?.camelot ?? null,
        tempoMatchPct
      });

      // Preserve gapless album flow in automatic mode -> let natural player gapless handle it cleanly
      if (mode === 'automatic' && plan.strategy === 'gapless_album_preserve') {
        this.emit({ state: 'IDLE', mode: null });
        return { ok: true, state: 'IDLE', plan, reason: plan.reason };
      }

      // Immediately pre-buffer and pre-seek Deck B while waiting for beat alignment
      const fullIncomingUrl = resolveApiUrl(resolvedIncoming.streamUrl);
      if (isNativeAndroid()) {
        void LumenAudio.prepareAutoMixDeck({
          trackId: incoming.id,
          url: fullIncomingUrl,
          title: incoming.title || 'Unknown Title',
          artist: incoming.artist || 'Unknown Artist',
          album: incoming.album || 'Lumen Hi-Fi',
          artworkUrl: incoming.artworkUrl ? resolveApiUrl(incoming.artworkUrl) : '',
          entryPositionMs: Math.round(plan.incomingEntrySec * 1000),
          tempoRatio: plan.tempoRatio,
          preservePitch: plan.preservePitch
        }).catch(() => {});
      } else {
        AudioEngine.prewarmDesktopNextDeck(
          resolvedIncoming.streamUrl,
          plan.incomingEntrySec,
          plan.tempoRatio,
          plan.preservePitch
        );
      }

      const latestTiming = AudioEngine.getActivePositionAndDuration();
      const latestPos = latestTiming.positionSec || currentPos;
      const leadWaitSec = Math.max(0, plan.triggerAtOutgoingSec - latestPos);

      // Hold slightly above exact trigger so Desktop AudioContext can schedule the remaining <= 180ms sample-accurately
      const desktopLookaheadSec = isNativeAndroid() ? 0.03 : 0.16;
      if (leadWaitSec > desktopLookaheadSec + 0.06) {
        this.emit({
          state: 'WAITING_FOR_BEAT',
          statusMessage:
            plan.beatAligned
              ? `Syncing downbeat (${plan.durationSec}s)...`
              : mode === 'manual'
                ? `Cuing mix (${plan.durationSec}s)...`
                : null
        });

        const waitedOk = await this.waitForTargetPosition(
          opId,
          Math.max(latestPos, plan.triggerAtOutgoingSec - desktopLookaheadSec),
          mode === 'manual' ? 3.2 : 10.5
        );
        if (!waitedOk || opId !== this.operationId) {
          return { ok: false, state: 'CANCELLED', reason: 'Cancelled while waiting for beat boundary' };
        }
      }

      if (!AudioEngine.isPlaying() && mode === 'automatic') {
        this.emit({ state: 'IDLE', mode: null });
        return { ok: false, state: 'CANCELLED', reason: 'Paused before automatic transition' };
      }

      // Begin active mixing!
      this.emit({
        state: 'MIXING',
        progress: 0.02,
        statusMessage: `${plan.reason}`
      });

      if (isNativeAndroid()) {
        this.pendingNativeIncomingTrack = incoming;
        const gainLinear = Math.min(1.15, Math.max(0.58, Math.pow(10, plan.gainCompensationDb / 20)));
        const fullArtworkUrl = incoming.artworkUrl ? resolveApiUrl(incoming.artworkUrl) : '';

        const started = await LumenAudio.executeAutoMixTransition({
          trackId: incoming.id,
          url: fullIncomingUrl,
          title: incoming.title || 'Unknown Title',
          artist: incoming.artist || 'Unknown Artist',
          album: incoming.album || 'Lumen Hi-Fi',
          artworkUrl: fullArtworkUrl,
          entryPositionMs: Math.round(plan.incomingEntrySec * 1000),
          durationMs: Math.round(plan.durationSec * 1000),
          tempoRatio: plan.tempoRatio,
          preservePitch: plan.preservePitch,
          gainCompensationLinear: gainLinear,
          enableBassSwapEq: plan.outgoingBassCutDb < -1,
          curveShape: plan.curveShape
        });

        if (!started?.started) {
          this.pendingNativeIncomingTrack = null;
          AudioEngine.next();
          this.setTransientState('COMPLETED', `Switched to ${incoming.title}`, 1400);
        }
        return { ok: true, state: 'MIXING', plan, reason: plan.reason };
      }

      const finalTiming = AudioEngine.getActivePositionAndDuration();
      const scheduleDelaySec = Math.max(0.025, Math.min(0.32, plan.triggerAtOutgoingSec - (finalTiming.positionSec || latestPos)));

      // Desktop / Web Dual-Deck Web Audio Scheduled Mix
      await AudioEngine.executeDesktopAutoMixTransition({
        incomingTrack: incoming,
        resolvedUrl: resolvedIncoming.streamUrl,
        plan,
        scheduleDelaySec,
        onProgress: (p) => {
          if (opId === this.operationId) {
            this.emit({ progress: p });
          }
        },
        onMetadataHandoff: () => {
          // AudioEngine already notified track & queue listeners once
        },
        onComplete: () => {
          if (opId === this.operationId) {
            this.finishMixSuccess();
          }
        },
        onCancelOrError: (errMsg) => {
          if (opId === this.operationId) {
            this.setTransientState('ERROR', errMsg || 'Mix failed');
          }
        }
      });

      return { ok: true, state: 'MIXING', plan, reason: plan.reason };
    } catch (err: any) {
      if (opId === this.operationId) {
        this.setTransientState('ERROR', err?.message || 'Transition failed');
      }
      return { ok: false, state: 'ERROR', error: err?.message || 'Transition failed' };
    }
  }

  private waitForTargetPosition(opId: number, targetSec: number, maxWaitSec: number): Promise<boolean> {
    return new Promise((resolve) => {
      const startMs = Date.now();
      const maxWaitMs = maxWaitSec * 1000;

      const check = () => {
        if (opId !== this.operationId) {
          if (this.waitTimer) clearInterval(this.waitTimer);
          this.waitTimer = null;
          resolve(false);
          return;
        }
        const { positionSec } = AudioEngine.getActivePositionAndDuration();
        if (positionSec >= targetSec - 0.015 || Date.now() - startMs >= maxWaitMs) {
          if (this.waitTimer) clearInterval(this.waitTimer);
          this.waitTimer = null;
          resolve(true);
        }
      };

      this.waitTimer = setInterval(check, 14);
      check();
    });
  }
}

export const LumenAutoMixService = new LumenAutoMixController();
