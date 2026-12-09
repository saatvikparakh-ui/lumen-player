import type { Track } from '../../types/music';
import { AudioEngine } from '../audioEngine';
import { resolveApiUrl } from '../apiConfig';
import { LumenAudio, isNativeAndroid } from '../nativeAudioBridge';
import { AudioAnalyzerService } from './audioAnalyzerService';
import { AudioStreamBufferCache } from './audioStreamBufferCache';
import { estimateLiveNextBeatSec } from './audioDspAnalyzerLogic';
import { planAutoMixTransition } from './autoMixTransitionPlanner';
import { LumenDjTransitionWorkletEngine } from './djTransitionWorkletEngine';
import { planBuildToCueTransition } from '../mixstudio/buildToCuePlanner';
import type { BuildToCuePlan, SavedMixProject } from '../mixstudio/mixStudioTypes';
import type {
  AutoMixCapabilities,
  AutoMixPlan,
  AutoMixSnapshot,
  MixResult,
  MixState,
  TrackAnalysis,
  TransitionDiagnosticsRecord,
  TransitionStyle
} from './autoMixTypes';

class LumenAutoMixController {
  private initialized = false;
  private listeners = new Set<(snap: AutoMixSnapshot) => void>();
  private diagnosticsListeners = new Set<(history: TransitionDiagnosticsRecord[]) => void>();
  private diagnosticsHistory: TransitionDiagnosticsRecord[] = [];
  private activeDiagId: string | null = null;
  private operationId = 0;
  private waitTimer: ReturnType<typeof setInterval> | null = null;
  private autoPrepareTrackId: string | null = null;
  private autoTriggeredForTrackId: string | null = null;
  private statusResetTimer: ReturnType<typeof setTimeout> | null = null;
  private lastKnownTrackId: string | null = null;
  private lastKnownPositionSec = 0;
  private isPaused = false;
  private activeSavedMix: {
    project: SavedMixProject;
    plan: BuildToCuePlan;
    prewarmed: boolean;
    triggered: boolean;
    resolvedIncomingUrl: string | null;
  } | null = null;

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
      if (this.activeSavedMix) {
        const isDeckA = track?.id === this.activeSavedMix.project.deckA.id;
        if (!isDeckA) {
          this.activeSavedMix = null;
          if (isNativeAndroid()) {
            void LumenAudio.clearBackgroundAutoMix?.().catch(() => {});
          }
        }
      }
      this.autoPrepareTrackId = null;
      this.autoTriggeredForTrackId = null;
      this.lastKnownTrackId = track?.id ?? null;
      this.lastKnownPositionSec = 0;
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

      if (this.isPaused || !durSec || durSec < 10) return;
      const track = AudioEngine.getCurrentTrack();
      if (!track || track.id !== this.lastKnownTrackId) return;

      // Saved Mix Studio Combined Playback: Song A (0:00 -> exitCueSec) -> exact transition -> Song B (to end)
      if (this.activeSavedMix && track.id === this.activeSavedMix.project.deckA.id) {
        const sm = this.activeSavedMix;
        const fadeDur = Math.max(1.5, Math.min(28, sm.plan.buildupDurationSec || 8));
        // If user left Deck A in Auto mode (exitCueSec === null), anchor cleanly to real durSec
        const rawExitSec =
          typeof sm.project.exitCueSec === 'number' && Number.isFinite(sm.project.exitCueSec)
            ? sm.project.exitCueSec
            : Math.max(4, durSec - fadeDur - 4);
        const exitSec = Math.max(2, Math.min(durSec - Math.min(fadeDur + 0.5, durSec * 0.45), rawExitSec));

        // Pre-warm 25s ahead (or immediately if exitSec <= 25s) with a FRESH stream URL so Deck B never hits 403/410!
        if (!sm.prewarmed && posSec >= Math.max(0, exitSec - 25)) {
          sm.prewarmed = true;
          void AudioEngine.resolveTrackStreamForAutoMix(sm.project.deckB, true).then((res) => {
            if (!res?.streamUrl || this.activeSavedMix !== sm) return;
            sm.resolvedIncomingUrl = res.streamUrl;
            const fullUrl = resolveApiUrl(res.streamUrl);
            const djTempo =
              sm.project.djControls?.tempoOffsetPct && Math.abs(sm.project.djControls.tempoOffsetPct) > 0.1
                ? Math.max(0.88, Math.min(1.12, 1 + sm.project.djControls.tempoOffsetPct / 100))
                : sm.plan.tempoRatio || 1.0;
            if (isNativeAndroid()) {
              const gainLinear = Math.min(1.15, Math.max(0.58, Math.pow(10, (sm.plan.gainCompensationDb || 0) / 20)));
              // Also arm native foreground service scheduler so the mix fires even if phone is locked!
              void LumenAudio.scheduleBackgroundAutoMix?.({
                outgoingTrackId: sm.project.deckA.id,
                exitPositionMs: Math.round(exitSec * 1000),
                trackId: sm.project.deckB.id,
                url: fullUrl,
                title: sm.project.deckB.title || 'Unknown Title',
                artist: sm.project.deckB.artist || 'Unknown Artist',
                album: sm.project.deckB.album || 'Lumen Mix',
                artworkUrl: sm.project.deckB.artworkUrl ? resolveApiUrl(sm.project.deckB.artworkUrl) : '',
                entryPositionMs: Math.round(Math.max(0, sm.plan.buildupStartSec) * 1000),
                durationMs: Math.round(fadeDur * 1000),
                tempoRatio: djTempo,
                preservePitch: sm.plan.preservePitch !== false,
                gainCompensationLinear: gainLinear,
                enableBassSwapEq: (sm.plan.outgoingBassCutDb ?? -12) < -1,
                curveShape: 'build_to_cue'
              }).catch(() => {});
              void LumenAudio.prepareAutoMixDeck({
                trackId: sm.project.deckB.id,
                url: fullUrl,
                title: sm.project.deckB.title || 'Unknown Title',
                artist: sm.project.deckB.artist || 'Unknown Artist',
                album: sm.project.deckB.album || 'Lumen Mix',
                artworkUrl: sm.project.deckB.artworkUrl ? resolveApiUrl(sm.project.deckB.artworkUrl) : '',
                entryPositionMs: Math.round(Math.max(0, sm.plan.buildupStartSec) * 1000),
                tempoRatio: djTempo,
                preservePitch: sm.plan.preservePitch !== false
              }).catch(() => {});
            } else {
              AudioEngine.prewarmDesktopNextDeck(
                res.streamUrl,
                Math.max(0, sm.plan.buildupStartSec),
                djTempo,
                sm.plan.preservePitch !== false,
                sm.project.deckB.id
              );
            }
          });
        }
        if (!sm.triggered && !this.isBusyState(this.snap.state) && posSec >= exitSec - 0.12) {
          sm.triggered = true;
          void this.executeSavedMixTransition(sm);
        }
        return;
      }

      if (durSec < 18) return;

      // Mode B: Optional Automatic AutoMix near track ending
      if (!AudioEngine.getAutomix() || AudioEngine.getRepeatMode() === 'one') return;
      if (this.isBusyState(this.snap.state)) return;

      const remaining = durSec - posSec;
      const userMixDurSec = Math.max(2, Math.min(12, AudioEngine.getCrossfade() || 6));
      const cachedOut = AudioAnalyzerService.getCachedAnalysis(track);
      const outroRemaining =
        cachedOut && cachedOut.capability !== 'metadata_only' && cachedOut.outroStartSec > 0
          ? durSec - cachedOut.outroStartSec
          : 0;
      // Guarantee enough remaining runway for the user's full chosen mix duration (e.g. 6s, 8s, 10s)
      const minTriggerForUserDur = Math.min(20, userMixDurSec + 2.0);
      const autoTriggerWindow =
        outroRemaining >= minTriggerForUserDur && outroRemaining <= 24
          ? outroRemaining
          : Math.max(7.5, minTriggerForUserDur);
      const prewarmWindow = Math.min(30, Math.max(16, autoTriggerWindow + 9));

      // Pre-warm incoming track once (reuses AudioStreamBufferCache blob URL -> 0.0 MB duplicate data)
      if (
        remaining <= prewarmWindow &&
        remaining > autoTriggerWindow + 1.5 &&
        this.autoPrepareTrackId !== track.id &&
        !AudioEngine.getDataSaver()
      ) {
        this.autoPrepareTrackId = track.id;
        const upcoming = AudioEngine.peekNextTrack();
        if (upcoming) {
          void AudioEngine.resolveTrackStreamForAutoMix(upcoming).then((resolved) => {
            if (resolved?.streamUrl) {
              void AudioAnalyzerService.analyzeTrack(upcoming, {
                resolvedStreamUrl: resolved.streamUrl,
                durationSec: resolved.duration,
                dataSaver: AudioEngine.getDataSaver()
              })
                .then(() => {
                  if (!isNativeAndroid()) {
                    AudioEngine.prewarmDesktopNextDeck(resolved.streamUrl, 0, 1.0, true, upcoming.id);
                  }
                })
                .catch(() => {});
            }
          });
        }
      }

      // Engage Automatic AutoMix right at detected outro boundary (or 10.5s before end)
      if (remaining <= autoTriggerWindow && remaining >= 1.2 && this.autoTriggeredForTrackId !== track.id) {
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
          this.clearMixingWatchdog();
          const target = this.pendingNativeIncomingTrack;
          const targetUrl = this.pendingNativeIncomingUrl || undefined;
          if (target) {
            AudioEngine.handleNativeAutoMixCompleted(target, targetUrl);
            this.pendingNativeIncomingTrack = null;
            this.pendingNativeIncomingUrl = null;
          }
          this.patchActiveDiagnostic({
            queueHandoffStatus: 'Committed Once (Native Media3)',
            completionStatus: 'Completed Cleanly'
          });
          this.finishMixSuccess();
        } else if (ev.stage === 'cancelled') {
          this.clearMixingWatchdog();
          this.pendingNativeIncomingTrack = null;
          this.pendingNativeIncomingUrl = null;
          this.patchActiveDiagnostic({ completionStatus: 'Cancelled (Native)' });
          this.setTransientState('CANCELLED', 'Mix cancelled');
        } else if (ev.stage === 'error') {
          this.clearMixingWatchdog();
          const fallbackTarget = this.pendingNativeIncomingTrack;
          this.pendingNativeIncomingTrack = null;
          this.pendingNativeIncomingUrl = null;
          this.patchActiveDiagnostic({ completionStatus: `Error: ${ev.message || 'Native Transition failed'}` });
          if (fallbackTarget) {
            void AudioEngine.next();
            this.setTransientState('COMPLETED', `Switched to ${fallbackTarget.title}`, 1400);
          } else {
            this.setTransientState('ERROR', ev.message || 'Transition failed');
          }
        }
      }).catch(() => {});

      LumenAudio.addListener('onAutoMixRequested', () => {
        void this.mixNext();
      }).catch(() => {});
    }
  }

  private pendingNativeIncomingTrack: Track | null = null;
  private pendingNativeIncomingUrl: string | null = null;
  private mixingWatchdogTimer: ReturnType<typeof setTimeout> | null = null;

  private clearMixingWatchdog(): void {
    if (this.mixingWatchdogTimer) {
      clearTimeout(this.mixingWatchdogTimer);
      this.mixingWatchdogTimer = null;
    }
  }

  private armMixingWatchdog(opId: number, incoming: Track, expectedDurationSec: number): void {
    this.clearMixingWatchdog();
    const timeoutMs = Math.max(8500, Math.round((expectedDurationSec + 6.5) * 1000));
    this.mixingWatchdogTimer = setTimeout(() => {
      if (opId !== this.operationId || this.snap.state !== 'MIXING') return;
      this.mixingWatchdogTimer = null;
      this.pendingNativeIncomingTrack = null;
      this.pendingNativeIncomingUrl = null;
      if (isNativeAndroid()) {
        void LumenAudio.cancelAutoMixTransition().catch(() => {});
      } else {
        AudioEngine.cancelDesktopAutoMixTransition();
      }
      // Guarantee forward progress to the incoming track so Mix Next can never hang on song B -> C
      const current = AudioEngine.getCurrentTrack();
      if (!current || current.id !== incoming.id) {
        void AudioEngine.next();
      }
      this.patchActiveDiagnostic({
        completionStatus: 'Watchdog Recovered -> Switched Cleanly',
        queueHandoffStatus: 'Recovered'
      });
      this.setTransientState('COMPLETED', `Switched to ${incoming.title}`, 1400);
    }, timeoutMs);
  }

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

  getDiagnosticsHistory(): TransitionDiagnosticsRecord[] {
    return [...this.diagnosticsHistory];
  }

  subscribeDiagnostics(fn: (history: TransitionDiagnosticsRecord[]) => void): () => void {
    this.init();
    this.diagnosticsListeners.add(fn);
    fn(this.getDiagnosticsHistory());
    return () => this.diagnosticsListeners.delete(fn);
  }

  private recordDiagnostic(entry: TransitionDiagnosticsRecord): void {
    this.diagnosticsHistory = [entry, ...this.diagnosticsHistory].slice(0, 15);
    this.activeDiagId = entry.id;
    const copy = this.getDiagnosticsHistory();
    this.diagnosticsListeners.forEach((fn) => {
      try { fn(copy); } catch {}
    });
  }

  private patchActiveDiagnostic(patch: Partial<TransitionDiagnosticsRecord>): void {
    if (!this.activeDiagId) return;
    const idx = this.diagnosticsHistory.findIndex((d) => d.id === this.activeDiagId);
    if (idx === -1) return;
    this.diagnosticsHistory[idx] = { ...this.diagnosticsHistory[idx], ...patch };
    const copy = this.getDiagnosticsHistory();
    this.diagnosticsListeners.forEach((fn) => {
      try { fn(copy); } catch {}
    });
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
    this.clearMixingWatchdog();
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
        supportsAutomaticMode: true,
        djWorkletSupported: false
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
      supportsAutomaticMode: true,
      djWorkletSupported: hasWebAudio && LumenDjTransitionWorkletEngine.isSupported()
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
   * Plays a saved Mix Studio creation as a full continuous song right inside the normal Lumen player:
   * plays Deck A from 0:00 -> executes the exact saved Build-to-Cue transition at Deck A's exit cue
   * -> lands on Deck B's landing cue and plays Deck B all the way to the end.
   */
  async playSavedMixProject(project: SavedMixProject): Promise<void> {
    this.init();
    await this.cancelPendingMix();

    const plan =
      project.lastPlan ||
      planBuildToCueTransition({
        deckA: project.deckA,
        deckB: project.deckB,
        requestedLandingCueSec: project.landingCueSec,
        requestedExitCueSec: project.exitCueSec,
        buildupPreset: project.buildupPreset,
        customBuildupBars: project.customBuildupBars,
        cueSnapMode: project.cueSnapMode,
        style: project.style,
        mode: 'simple',
        djControls: project.djControls
      });

    this.activeSavedMix = {
      project,
      plan,
      prewarmed: false,
      triggered: false,
      resolvedIncomingUrl: null
    };

    // Strip any stale/expired streamUrl on Deck A before playing so Song A always resolves fresh too!
    const freshDeckA: Track = {
      ...project.deckA,
      streamUrl:
        project.deckA.streamUrl &&
        (project.deckA.streamUrl.startsWith('file://') || project.deckA.streamUrl.startsWith('http://127.0.0.1:3847'))
          ? project.deckA.streamUrl
          : ''
    };
    AudioEngine.playTrack(freshDeckA, [freshDeckA, project.deckB]);

    // On Android native, immediately resolve Deck B fresh & arm the foreground background scheduler
    // so the mix STILL fires even if the user locks their phone right after tapping Play!
    if (isNativeAndroid()) {
      const smRef = this.activeSavedMix;
      const fadeDur = Math.max(1.5, Math.min(28, plan.buildupDurationSec || 8));
      const exitSec = Math.max(2, plan.exitCueSec);
      const djTempo =
        project.djControls?.tempoOffsetPct && Math.abs(project.djControls.tempoOffsetPct) > 0.1
          ? Math.max(0.88, Math.min(1.12, 1 + project.djControls.tempoOffsetPct / 100))
          : plan.tempoRatio || 1.0;
      const gainLinear = Math.min(1.15, Math.max(0.58, Math.pow(10, (plan.gainCompensationDb || 0) / 20)));
      void AudioEngine.resolveTrackStreamForAutoMix(project.deckB, true).then((res) => {
        if (!res?.streamUrl || this.activeSavedMix !== smRef) return;
        smRef.resolvedIncomingUrl = res.streamUrl;
        void LumenAudio.scheduleBackgroundAutoMix?.({
          outgoingTrackId: project.deckA.id,
          exitPositionMs: Math.round(exitSec * 1000),
          trackId: project.deckB.id,
          url: resolveApiUrl(res.streamUrl),
          title: project.deckB.title || 'Unknown Title',
          artist: project.deckB.artist || 'Unknown Artist',
          album: project.deckB.album || 'Lumen Mix',
          artworkUrl: project.deckB.artworkUrl ? resolveApiUrl(project.deckB.artworkUrl) : '',
          entryPositionMs: Math.round(Math.max(0, plan.buildupStartSec) * 1000),
          durationMs: Math.round(fadeDur * 1000),
          tempoRatio: djTempo,
          preservePitch: plan.preservePitch !== false,
          gainCompensationLinear: gainLinear,
          enableBassSwapEq: (plan.outgoingBassCutDb ?? -12) < -1,
          curveShape: 'build_to_cue'
        }).catch(() => {});
      });
    }
  }

  private async executeSavedMixTransition(sm: {
    project: SavedMixProject;
    plan: BuildToCuePlan;
    resolvedIncomingUrl: string | null;
  }): Promise<void> {
    const opId = ++this.operationId;
    this.clearTimers();

    const incoming = sm.project.deckB;
    const outgoing = sm.project.deckA;
    const bp = sm.plan;

    this.emit({
      state: 'PREPARING',
      mode: 'automatic',
      outgoingTrackId: outgoing.id,
      incomingTrackId: incoming.id,
      incomingTrackTitle: incoming.title,
      incomingTrackArtist: incoming.artist,
      incomingArtworkUrl: incoming.artworkUrl || null,
      progress: 0,
      statusMessage: `Mixing ${sm.project.name}...`,
      reason: bp.reason,
      error: null
    });

    try {
      const resolvedUrl =
        sm.resolvedIncomingUrl ||
        (await AudioEngine.resolveTrackStreamForAutoMix(incoming, true))?.streamUrl ||
        '';
      if (opId !== this.operationId) return;
      if (!resolvedUrl) {
        void AudioEngine.next();
        this.setTransientState('COMPLETED', `Switched to ${incoming.title}`, 1400);
        return;
      }

      const { positionSec } = AudioEngine.getActivePositionAndDuration();
      const fadeSec = Math.max(1.5, Math.min(28, bp.buildupDurationSec || 8));
      const dj = sm.project.djControls;
      const effectiveTempoRatio =
        dj?.tempoOffsetPct && Math.abs(dj.tempoOffsetPct) > 0.1
          ? Math.max(0.88, Math.min(1.12, 1 + dj.tempoOffsetPct / 100))
          : bp.tempoRatio || 1.0;
      const effectiveEchoWet =
        typeof dj?.fxEchoWet === 'number' && dj.fxEchoWet > 0.01
          ? dj.fxEchoWet
          : bp.echoOutWetGain ?? 0;
      const effectiveHpfHz =
        dj?.fxFilterSweep === false
          ? 20
          : bp.outgoingHighPassHz ?? 180;
      const mappedPlan: AutoMixPlan = {
        id: `savedmix_${sm.project.id}_${Date.now()}`,
        strategy: bp.strategy === 'echo-out' || effectiveEchoWet > 0.12 ? 'short-echo' : bp.strategy === 'filter-sweep' ? 'phrase-cut' : 'bass-swap',
        triggerAtOutgoingSec: positionSec,
        handoffOutgoingSec: positionSec + fadeSec * 0.55,
        outgoingEndSec: positionSec + fadeSec,
        incomingEntrySec: Math.max(0, bp.buildupStartSec),
        durationSec: fadeSec,
        handoffProgressRatio: 0.55,
        tempoRatio: effectiveTempoRatio,
        preservePitch: bp.preservePitch !== false,
        gainCompensationDb: bp.gainCompensationDb || 0,
        curveShape: 'build_to_cue',
        outgoingBassCutDb: dj?.eqA?.lowDb ? Math.min(bp.outgoingBassCutDb ?? -12, dj.eqA.lowDb) : bp.outgoingBassCutDb ?? -12,
        incomingBassStartDb: bp.incomingBassStartDb ?? -12,
        outgoingHighPassHz: effectiveHpfHz,
        echoOutWetGain: effectiveEchoWet,
        echoDelayMs: 375,
        bpmA: bp.bpmA,
        bpmB: bp.bpmB,
        keyA: bp.keyA,
        keyB: bp.keyB,
        beatAligned: bp.beatAligned,
        beatAlignmentConfidence: bp.analysisConfidence,
        phraseConfidence: bp.analysisConfidence,
        harmonicConfidence: bp.analysisConfidence,
        qualityScore: 0.9,
        estimatedRisk: 0.1,
        scores: {
          rhythmCompatibility: bp.analysisConfidence,
          phraseCompatibility: bp.analysisConfidence,
          harmonicCompatibility: bp.analysisConfidence,
          energyCompatibility: 0.85,
          audioReadiness: 1.0,
          vocalCollisionPenalty: 0,
          excessiveTempoPenalty: 0,
          lowConfidencePenalty: 0,
          contentSkipPenalty: 0,
          totalScore: 0.9
        },
        reason: bp.reason || `Saved Mix: ${sm.project.name}`,
        fallbackReason: undefined
      };

      const landMin = Math.floor((bp.resolvedLandingCueSec || 0) / 60);
      const landSec = String(Math.floor((bp.resolvedLandingCueSec || 0) % 60)).padStart(2, '0');
      this.emit({
        state: 'MIXING',
        progress: 0.02,
        strategy: mappedPlan.strategy,
        lastPlan: mappedPlan,
        statusMessage: `Mixing → ${incoming.title} (Cue ${landMin}:${landSec})`
      });
      this.armMixingWatchdog(opId, incoming, fadeSec);

      if (isNativeAndroid()) {
        this.pendingNativeIncomingTrack = incoming;
        this.pendingNativeIncomingUrl = resolvedUrl;
        const gainLinear = Math.min(1.15, Math.max(0.58, Math.pow(10, mappedPlan.gainCompensationDb / 20)));
        const started = await LumenAudio.executeAutoMixTransition({
          trackId: incoming.id,
          url: resolveApiUrl(resolvedUrl),
          title: incoming.title || 'Unknown Title',
          artist: incoming.artist || 'Unknown Artist',
          album: incoming.album || 'Lumen Mix',
          artworkUrl: incoming.artworkUrl ? resolveApiUrl(incoming.artworkUrl) : '',
          entryPositionMs: Math.round(mappedPlan.incomingEntrySec * 1000),
          durationMs: Math.round(fadeSec * 1000),
          tempoRatio: mappedPlan.tempoRatio,
          preservePitch: mappedPlan.preservePitch,
          gainCompensationLinear: gainLinear,
          enableBassSwapEq: mappedPlan.outgoingBassCutDb < -1,
          curveShape: mappedPlan.curveShape
        });
        if (!started?.started) {
          this.clearMixingWatchdog();
          this.pendingNativeIncomingTrack = null;
          this.pendingNativeIncomingUrl = null;
          void AudioEngine.next();
          this.setTransientState('COMPLETED', `Switched to ${incoming.title}`, 1400);
        }
        return;
      }

      const loopRegionA =
        dj?.loopDeckA?.active && dj.loopDeckA.endSec > dj.loopDeckA.startSec + 0.35
          ? { startSec: dj.loopDeckA.startSec, endSec: dj.loopDeckA.endSec }
          : null;

      await AudioEngine.executeDesktopAutoMixTransition({
        incomingTrack: incoming,
        resolvedUrl,
        plan: mappedPlan,
        scheduleDelaySec: 0.03,
        outgoingLoopRegion: loopRegionA,
        onProgress: (p) => {
          if (opId === this.operationId) this.emit({ progress: p });
        },
        onMetadataHandoff: () => {},
        onComplete: () => {
          if (opId === this.operationId) {
            this.clearMixingWatchdog();
            this.finishMixSuccess();
          }
        },
        onCancelOrError: () => {
          if (opId === this.operationId) {
            this.clearMixingWatchdog();
            void AudioEngine.next();
            // Even in worst-case fallback, jump to the saved Deck B landing cue instead of 0:00!
            if (bp.resolvedLandingCueSec > 1) {
              setTimeout(() => {
                try { AudioEngine.seek(bp.resolvedLandingCueSec); } catch (_) {}
              }, 350);
            }
            this.setTransientState('COMPLETED', `Switched to ${incoming.title}`, 1400);
          }
        }
      });
    } catch {
      if (opId === this.operationId) {
        this.clearMixingWatchdog();
        void AudioEngine.next();
        this.setTransientState('COMPLETED', `Switched to ${incoming.title}`, 1400);
      }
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
    // Sync lastKnownPositionSec right at mix start so stale 0s after a previous mix
    // never triggers a false seek-cancellation mid-song (fixes B -> C 2nd Mix Next!)
    const initialTiming = AudioEngine.getActivePositionAndDuration();
    if (initialTiming.positionSec > 0) {
      this.lastKnownPositionSec = initialTiming.positionSec;
    }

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

      const style = AudioEngine.getAutomixStyle();
      const caps = await this.getCapabilities();
      const { positionSec, durationSec } = AudioEngine.getActivePositionAndDuration();

      // Mode B (Smooth Mode): Execute reliable crossfade immediately without unnecessary DSP analysis waits
      let outAnalysisRaw: TrackAnalysis = AudioAnalyzerService.createNeutralMetadataFallback(outgoing, durationSec);
      let inAnalysis: TrackAnalysis = AudioAnalyzerService.createNeutralMetadataFallback(incoming, resolvedIncoming.duration);
      let outgoingPcmTail: Float32Array | undefined;
      let incomingPcmIntro: Float32Array | undefined;
      let pcmSampleRate = 11025;

      if (style !== 'smooth') {
        const isOutgoingLocal =
          outgoing.streamUrl?.startsWith('blob:') ||
          outgoing.streamUrl?.startsWith('file://') ||
          outgoing.playbackType === 'local';

        const [resolvedOut, resolvedIn] = await Promise.all([
          (async (): Promise<TrackAnalysis> => {
            const cached = AudioAnalyzerService.getCachedAnalysis(outgoing);
            if (cached && cached.capability === 'full_pcm') {
              return cached;
            }
            // 1. Prefer live contiguous 14s PCM ring captured at exact current playback clock (0 network bytes!)
            const liveRing = AudioEngine.getContiguousLiveAudioCapture(outgoing.id);
            if (liveRing) {
              const liveAnalysis = AudioAnalyzerService.analyzeLiveTimeDomainSnapshot(
                outgoing,
                liveRing.samples,
                liveRing.sampleRate,
                durationSec,
                liveRing.captureEndPosSec
              );
              if (liveAnalysis.bpm && liveAnalysis.tempoConfidence >= 0.34) {
                return liveAnalysis;
              }
            }
            if (cached && cached.capability !== 'metadata_only') {
              return cached;
            }
            // Avoid starting a competing full-file remote download for outgoing during manual Mix Next
            // (keeps Wi-Fi free for instant Deck B playback & saves data!)
            if (mode === 'manual' && !isOutgoingLocal && !AudioStreamBufferCache.getCachedMedia(outgoing.id)) {
              return cached || AudioAnalyzerService.createNeutralMetadataFallback(outgoing, durationSec);
            }
            return AudioAnalyzerService.analyzeTrack(outgoing, {
              resolvedStreamUrl: outgoing.streamUrl,
              durationSec,
              timeoutMs: isNativeAndroid() ? 2400 : mode === 'manual' ? 1600 : 2800,
              includeOutroTail: isOutgoingLocal,
              dataSaver: AudioEngine.getDataSaver()
            });
          })(),
          AudioAnalyzerService.analyzeTrack(incoming, {
            resolvedStreamUrl: resolvedIncoming.streamUrl,
            durationSec: resolvedIncoming.duration,
            timeoutMs: isNativeAndroid() ? 2400 : mode === 'manual' ? 1800 : 3000,
            dataSaver: AudioEngine.getDataSaver()
          })
        ]);

        outAnalysisRaw = resolvedOut;
        inAnalysis = resolvedIn;
        const tOut = AudioAnalyzerService.getTransientPcm(outgoing.id);
        const tIn = AudioAnalyzerService.getTransientPcm(incoming.id);
        if (tOut && tIn) {
          outgoingPcmTail = tOut.pcm;
          incomingPcmIntro = tIn.pcm;
          pcmSampleRate = tOut.sampleRate;
        }
      }

      if (opId !== this.operationId) {
        return { ok: false, state: 'CANCELLED', reason: 'Cancelled' };
      }

      // Re-read fresh playback clock after async resolution/analysis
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
          style,
          beatMatching: AudioEngine.getAutomixBeatMatch(),
          tempoAdjustment: AudioEngine.getAutomixTempoAdjust(),
          maxTempoPercent:
            style === 'dj'
              ? 12.0
              : caps.djWorkletSupported || isNativeAndroid()
                ? 10.0
                : 3.0,
          crossfadeFallbackSec: AudioEngine.getCrossfade() || 4.5,
          maxWaitWindowSec: 12
        },
        capabilities: caps,
        outgoingPcmTail,
        incomingPcmIntro,
        sampleRate: pcmSampleRate
      });

      // Live real-time phase lock refinement on Desktop right before waiting
      if (!isNativeAndroid() && (plan.strategy === 'beat-blend' || plan.strategy === 'bass-swap')) {
        const liveRing = AudioEngine.getContiguousLiveAudioCapture(outgoing.id);
        const nowTiming = AudioEngine.getActivePositionAndDuration();
        if (liveRing && nowTiming.positionSec > 0) {
          const snappedLiveBeat = estimateLiveNextBeatSec({
            livePcm: liveRing.samples,
            sampleRate: liveRing.sampleRate,
            captureEndPosSec: liveRing.captureEndPosSec,
            knownBpm: outAnalysisRaw.bpm,
            minTargetSec: nowTiming.positionSec + 0.2,
            maxTargetSec: Math.min(effectiveDur - plan.durationSec - 0.15, nowTiming.positionSec + 6.0)
          });
          if (snappedLiveBeat !== null) {
            plan.triggerAtOutgoingSec = snappedLiveBeat;
            plan.handoffOutgoingSec = Number((snappedLiveBeat + plan.durationSec * plan.handoffProgressRatio).toFixed(3));
            plan.outgoingEndSec = Number(Math.min(effectiveDur, snappedLiveBeat + plan.durationSec).toFixed(3));
            plan.beatAligned = true;
          }
        }
      }

      const tempoMatchPct = plan.tempoRatio !== 1 ? Number(((plan.tempoRatio - 1) * 100).toFixed(1)) : 0;

      this.recordDiagnostic({
        id: plan.id,
        timestamp: Date.now(),
        mode,
        requestedStyle: style,
        outgoingTrackTitle: outgoing.title,
        outgoingTrackId: outgoing.id,
        incomingTrackTitle: incoming.title,
        incomingTrackId: incoming.id,
        outgoingBpm: plan.bpmA ?? null,
        incomingBpm: plan.bpmB ?? null,
        outgoingKey: plan.keyA ?? null,
        incomingKey: plan.keyB ?? null,
        outgoingCapability: outAnalysisRaw.capability,
        incomingCapability: inAnalysis.capability,
        beatConfidence: outAnalysisRaw.bpm && inAnalysis.bpm ? Number(plan.beatAlignmentConfidence.toFixed(2)) : null,
        phraseConfidence: outAnalysisRaw.capability !== 'metadata_only' ? Number(plan.phraseConfidence.toFixed(2)) : null,
        chosenExitSec: plan.triggerAtOutgoingSec,
        chosenEntrySec: plan.incomingEntrySec,
        blendStartSec: plan.triggerAtOutgoingSec,
        handoffSec: plan.handoffOutgoingSec,
        blendEndSec: plan.outgoingEndSec,
        strategy: plan.strategy,
        tempoAdjustmentPct: tempoMatchPct,
        plannedWaitSec: Number(Math.max(0, plan.triggerAtOutgoingSec - currentPos).toFixed(2)),
        scheduledStartMs: null,
        actualStartMs: null,
        timingErrorMs: null,
        transitionDurationSec: plan.durationSec,
        peakEstimateLinear: outAnalysisRaw.peakLinear,
        bufferStatus: 'Pre-warming deck B',
        qualityScore: plan.qualityScore,
        fallbackReason: plan.fallbackReason ?? null,
        queueHandoffStatus: 'Pending',
        completionStatus: 'Scheduled'
      });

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
      if (mode === 'automatic' && plan.strategy === 'gapless') {
        this.patchActiveDiagnostic({ completionStatus: 'Gapless Handled by Player', queueHandoffStatus: 'Native Gapless' });
        this.emit({ state: 'IDLE', mode: null });
        return { ok: true, state: 'IDLE', plan, reason: plan.reason };
      }

      // Immediately pre-buffer and pre-seek Deck B while waiting for phrase/beat alignment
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
          plan.preservePitch,
          incoming.id
        );
      }

      const latestTiming = AudioEngine.getActivePositionAndDuration();
      const latestPos = latestTiming.positionSec || currentPos;
      const leadWaitSec = Math.max(0, plan.triggerAtOutgoingSec - latestPos);

      // Wait calmly inside the intelligent phrase window (up to 15.5s max)
      const desktopLookaheadSec = isNativeAndroid() ? 0.03 : 0.16;
      if (leadWaitSec > desktopLookaheadSec + 0.06) {
        this.emit({
          state: 'WAITING_FOR_BEAT',
          statusMessage:
            plan.beatAligned
              ? `Waiting for beat (${leadWaitSec.toFixed(1)}s)...`
              : mode === 'manual'
                ? `Mix queued (${leadWaitSec.toFixed(1)}s)...`
                : null
        });

        const waitedOk = await this.waitForTargetPosition(
          opId,
          Math.max(latestPos, plan.triggerAtOutgoingSec - desktopLookaheadSec),
          mode === 'manual' ? 15.5 : 16.5
        );
        if (!waitedOk || opId !== this.operationId) {
          this.patchActiveDiagnostic({ completionStatus: 'Cancelled while waiting' });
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
      this.patchActiveDiagnostic({ completionStatus: 'Mixing Active' });
      this.armMixingWatchdog(opId, incoming, plan.durationSec);

      if (isNativeAndroid()) {
        this.pendingNativeIncomingTrack = incoming;
        this.pendingNativeIncomingUrl = resolvedIncoming.streamUrl;
        const gainLinear = Math.min(1.15, Math.max(0.58, Math.pow(10, plan.gainCompensationDb / 20)));
        const fullArtworkUrl = incoming.artworkUrl ? resolveApiUrl(incoming.artworkUrl) : '';
        const schedMs = Date.now();
        this.patchActiveDiagnostic({ scheduledStartMs: schedMs, bufferStatus: 'ExoPlayer Secondary Deck' });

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

        if (started?.started) {
          this.patchActiveDiagnostic({
            actualStartMs: Date.now(),
            timingErrorMs: Date.now() - schedMs
          });
        } else {
          this.clearMixingWatchdog();
          this.pendingNativeIncomingTrack = null;
          this.pendingNativeIncomingUrl = null;
          this.patchActiveDiagnostic({ completionStatus: 'Native Fallback Next', queueHandoffStatus: 'Committed' });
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
        onExecutionMetrics: (m) => {
          this.patchActiveDiagnostic({
            scheduledStartMs: m.scheduledStartMs,
            actualStartMs: m.actualStartMs,
            timingErrorMs: m.timingErrorMs,
            bufferStatus: m.bufferStatus
          });
        },
        onProgress: (p) => {
          if (opId === this.operationId) {
            this.emit({ progress: p });
          }
        },
        onMetadataHandoff: () => {
          this.patchActiveDiagnostic({ queueHandoffStatus: 'Committed Once (45% midpoint)' });
        },
        onComplete: () => {
          if (opId === this.operationId) {
            this.clearMixingWatchdog();
            this.patchActiveDiagnostic({ completionStatus: 'Completed Cleanly' });
            this.finishMixSuccess();
          }
        },
        onCancelOrError: (errMsg) => {
          if (opId === this.operationId) {
            this.clearMixingWatchdog();
            this.patchActiveDiagnostic({ completionStatus: `Error: ${errMsg || 'Mix failed'}` });
            // If manual Mix Next hits a deck playback hiccup, gracefully advance instead of stalling
            if (mode === 'manual' && errMsg && !errMsg.toLowerCase().includes('cancel')) {
              void AudioEngine.next();
              this.setTransientState('COMPLETED', `Switched to ${incoming.title}`, 1400);
            } else {
              this.setTransientState('ERROR', errMsg || 'Mix failed');
            }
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
