import { EQPresetName, Track } from '../types/music';
import { RatingAndStatsService } from './ratingAndStatsService';
import { TasteEngineService } from './tasteEngineService';
import { resolveApiUrl } from './apiConfig';
import { ApiClient } from './apiClient';
import { PlaybackResolver, ResolvedPlayback } from './playbackAdapter';
import { ClientStreamResolver } from './clientStreamResolver';
import { LumenAudio, isNativeAndroid } from './nativeAudioBridge';
import { KaraokeEngine } from './karaokeEngine';
import { AutoplayService } from './autoplayService';
import { AutoplayQueueItem, AutoplayTrackMeta, getCanonicalRecordingKey } from './autoplayEngine';
import {
  loadPersistedAudioSettings,
  savePersistedAudioSettings,
  type AudioQualityProfile
} from './audioSettingsStorage';
import { getVerifiedCanonicalCover, fetchItunesCover, isSuspectArtworkUrl } from '../utils/artwork';
import type { AutoMixPlan, TransitionStyle } from './automix/autoMixTypes';
import { AudioStreamBufferCache } from './automix/audioStreamBufferCache';
import {
  LumenDjTransitionWorkletEngine,
  type ActiveDjWorkletSession
} from './automix/djTransitionWorkletEngine';
import { OfflineDownloadService } from './offline/offlineDownloadService';

export const EQ_FREQUENCIES = [32, 64, 125, 250, 500, 1000, 2000, 4000, 8000, 16000];

export const EQ_PRESETS: Record<EQPresetName, number[]> = {
  'Flat': [0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  'Bass Boost': [5.5, 4.5, 3.5, 2.0, 0.5, 0, 0, 0, 0, 0],
  'Rock': [4.0, 3.0, 1.5, 0, -1.0, -0.5, 1.5, 3.0, 3.5, 4.0],
  'Jazz': [3.0, 2.0, 0, 1.5, 1.5, 1.5, 0, 1.5, 2.5, 3.0],
  'Electronic': [4.5, 4.0, 1.5, 0, -1.0, 1.0, 2.0, 3.0, 4.0, 4.5],
  'Vocal': [-1.5, -1.0, 0, 2.0, 3.5, 3.5, 2.5, 1.0, 0, -1.0]
};

export class AudioEngine {
  public static audio: HTMLAudioElement;
  private static audioA: HTMLAudioElement;
  private static audioB: HTMLAudioElement;
  private static activeDeck: 'A' | 'B' = 'A';
  private static ctx: AudioContext | null = null;
  private static sourceNodeA: MediaElementAudioSourceNode | null = null;
  private static sourceNodeB: MediaElementAudioSourceNode | null = null;
  private static gainA: GainNode | null = null;
  private static gainB: GainNode | null = null;
  private static mixEqA: BiquadFilterNode | null = null;
  private static mixEqB: BiquadFilterNode | null = null;
  private static mixHpfA: BiquadFilterNode | null = null;
  private static mixHpfB: BiquadFilterNode | null = null;
  private static mixEchoSendA: GainNode | null = null;
  private static mixEchoSendB: GainNode | null = null;
  private static echoDelayNode: DelayNode | null = null;
  private static echoFeedbackNode: GainNode | null = null;
  private static echoFilterNode: BiquadFilterNode | null = null;
  private static activeDjWorkletSession: ActiveDjWorkletSession | null = null;
  private static liveRingBuf = new Float32Array(11025 * 14);
  private static liveRingWritePos = 0;
  private static liveRingCount = 0;
  private static liveRingRate = 11025;
  private static liveRingTrackId: string | null = null;
  private static liveRingLastTrackPosSec = 0;
  private static liveRingAccum = 0;
  private static liveRingDecim = 4;
  private static clarityFilters: BiquadFilterNode[] = [];
  private static eqFilters: BiquadFilterNode[] = [];
  private static compressorNode: DynamicsCompressorNode | null = null;
  private static masterGainNode: GainNode | null = null;
  private static analyserNode: AnalyserNode | null = null;
  private static isInitialized = false;

  private static currentTrack: Track | null = null;
  private static queue: Track[] = []; // Current context sequence (e.g. active playlist or album)
  private static queueIndex = -1;
  private static priorityQueue: Track[] = []; // Explicitly queued tracks ("Play Next" / "Add to Queue")
  private static autoplayQueue: AutoplayQueueItem[] = []; // Personalized Autoplay tail (plays only after explicit queue runs out)
  private static currentTrackSource: 'user' | 'autoplay' = 'user';
  private static queueGenerationId = 0;
  private static autoplayConsecutiveFailures = 0;
  private static isShuffle = false;
  private static repeatMode: 'off' | 'all' | 'one' = 'off';

  // Playback & Transition Settings (hydrated from persistent localStorage on boot)
  private static readonly initialPersisted = loadPersistedAudioSettings();
  private static crossfadeSeconds = AudioEngine.initialPersisted.crossfadeSeconds;
  private static isGapless = AudioEngine.initialPersisted.isGapless;
  private static isAutomix = AudioEngine.initialPersisted.isAutomix;
  private static automixStyle: TransitionStyle = AudioEngine.initialPersisted.automixStyle;
  private static automixBeatMatch = AudioEngine.initialPersisted.automixBeatMatch;
  private static automixTempoAdjust = AudioEngine.initialPersisted.automixTempoAdjust;
  private static automixCrossfadeFallback = AudioEngine.initialPersisted.automixCrossfadeFallback;
  private static isNormalized = AudioEngine.initialPersisted.isNormalized;
  private static isHiFiMode = AudioEngine.initialPersisted.isHiFiMode;
  private static isStudioClarity = AudioEngine.initialPersisted.isStudioClarity;
  private static isDataSaver = AudioEngine.initialPersisted.isDataSaver;
  private static audioQuality: AudioQualityProfile = AudioEngine.initialPersisted.audioQuality;
  private static nativeSpectrum = { bass: 0, mid: 0, treble: 0, left: 0, right: 0, updatedAt: 0 };
  private static currentEqPreset: EQPresetName = AudioEngine.initialPersisted.eqPreset;
  private static currentEqGains: number[] = [...AudioEngine.initialPersisted.eqGains];
  private static userVolume = 1.0;
  private static isCrossfading = false;
  private static crossfadeTimer: any = null;
  private static crossfadeFinishTimer: any = null;

  // Sleep Timer
  private static sleepTimerTimeout: any = null;
  private static sleepTimerFadeTimeout: any = null;
  private static sleepTimerEndsAt: number | null = null;
  private static sleepTimerMode: 'off' | 'duration' | 'end_of_track' = 'off';
  private static sleepTimerListeners = new Set<(state: { mode: 'off' | 'duration' | 'end_of_track'; endsAt: number | null }) => void>();

  private static onTimeUpdateCallback: ((time: number, duration: number) => void) | null = null;
  private static onTrackChangeCallback: ((track: Track | null) => void) | null = null;
  private static onPlayStateChangeCallback: ((isPlaying: boolean) => void) | null = null;
  private static trackChangeListeners = new Set<(track: Track | null) => void>();
  private static playStateListeners = new Set<(isPlaying: boolean) => void>();
  private static timeUpdateListeners = new Set<(time: number, duration: number) => void>();
  private static queueListeners: (() => void)[] = [];
  private static nativeIsPlaying = false;
  private static nativeCurrentPositionSec = 0;
  private static nativeDurationSec = 0;

  // Playback Telemetry Tracking
  private static currentTrackAccumulatedSeconds = 0;
  private static lastPlayTime = 0;
  private static lastNativeTimeSampleMs = 0;
  private static lastSavedPosition = 0;
  private static currentTrackLogged = false;
  private static currentTrackSessionId: string | null = null;
  private static currentTrackSessionTrackId: string | null = null;

  private static getOrCreateTrackSessionId(trackId?: string): string {
    if (!this.currentTrackSessionId || (trackId && this.currentTrackSessionTrackId !== trackId)) {
      this.currentTrackSessionId = `sess_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
      this.currentTrackSessionTrackId = trackId || null;
    }
    return this.currentTrackSessionId;
  }
  private static hasInitializedNativeBridge = false;

  // Runaway skipping protection & zero-lag race guards
  private static recentSkipTimestamps: number[] = [];
  private static consecutiveImmediateEndCount = 0;
  private static lastSkipCallTime = 0;
  private static playGenerationId = 0;
  private static pausedAtGeneration = -1;
  private static lastManualPlayStateTime = 0;
  private static lastManualSeekTime = 0;
  private static lastSeekTargetSec = -1;
  private static nativeQueueSyncTimer: any = null;
  private static isResolvingTrack = false;
  private static lastNativeStartedTrackId: string | null = null;

  private static notifyTrackChange(track: Track | null): void {
    this.trackChangeListeners.forEach(cb => {
      try { cb(track); } catch (e) { console.error(e); }
    });
  }

  private static notifyPlayStateChange(isPlaying: boolean): void {
    this.playStateListeners.forEach(cb => {
      try { cb(isPlaying); } catch (e) { console.error(e); }
    });
  }

  private static notifyTimeUpdate(time: number, duration: number): void {
    this.timeUpdateListeners.forEach(cb => {
      try { cb(time, duration); } catch (e) { console.error(e); }
    });
  }

  private static initNativeBridge(): void {
    if (this.hasInitializedNativeBridge || !isNativeAndroid()) return;
    this.hasInitializedNativeBridge = true;

    try {
      LumenAudio.setStudioClarity({ enabled: this.isStudioClarity }).catch(() => {});
      LumenAudio.addListener('onTrackEnded', () => {
        AudioEngine.consecutiveImmediateEndCount = 0;
        AudioEngine.currentTrackAccumulatedSeconds = Math.max(AudioEngine.currentTrackAccumulatedSeconds, 10);
        AudioEngine.handleTrackEnded();
      });
      LumenAudio.addListener('onNextTrack', () => {
        AudioEngine.next();
      });
      LumenAudio.addListener('onPrevTrack', () => {
        AudioEngine.prev();
      });
      LumenAudio.addListener('onAudioSpectrum', (data: any) => {
        if (!data) return;
        AudioEngine.nativeSpectrum = {
          bass: Number(data.bass) || 0,
          mid: Number(data.mid) || 0,
          treble: Number(data.treble) || 0,
          left: Number(data.left) || 0,
          right: Number(data.right) || 0,
          updatedAt: Date.now()
        };
      });
      let nativeSyncDebounce: any = null;
      LumenAudio.addListener('onTrackTransition', (data: any) => {
        if (!data || !data.trackId) return;
        if (AudioEngine.currentTrack && AudioEngine.currentTrack.id === data.trackId) return;

        // Honor Sleep Timer "End of Song" mode on native Android gapless ExoPlayer transitions
        if (AudioEngine.sleepTimerMode === 'end_of_track') {
          AudioEngine.pause();
          AudioEngine.setSleepTimer(null);
          return;
        }

        // Log listening telemetry for the previous track BEFORE switching on native gapless transition!
        if (AudioEngine.currentTrack) {
          const prevDur = AudioEngine.nativeDurationSec || AudioEngine.currentTrack.actualMediaDuration || AudioEngine.currentTrack.duration || 180;
          const prevListened = Math.max(AudioEngine.currentTrackAccumulatedSeconds, AudioEngine.nativeCurrentPositionSec);
          AudioEngine.currentTrackAccumulatedSeconds = prevListened;
          const status: 'completed' | 'skipped' = (prevDur > 0 && prevListened >= prevDur * 0.75) ? 'completed' : 'skipped';
          AudioEngine.finishTrackTelemetry(AudioEngine.currentTrack, status);
        }
        AudioEngine.currentTrackAccumulatedSeconds = 0;
        AudioEngine.currentTrackLogged = false;
        AudioEngine.lastNativeTimeSampleMs = Date.now();
        AudioEngine.nativeCurrentPositionSec = 0;

        // 1. Check priorityQueue ("Next in Queue") first so queued tracks are consumed properly!
        const pIdx = AudioEngine.priorityQueue.findIndex(t => t.id === data.trackId);
        let matched: Track | undefined;
        if (pIdx !== -1) {
          matched = AudioEngine.priorityQueue.splice(pIdx, 1)[0];
        } else {
          const qIdx = AudioEngine.queue.findIndex(t => t.id === data.trackId);
          if (qIdx !== -1) {
            AudioEngine.queueIndex = qIdx;
            matched = AudioEngine.queue[qIdx];
          }
        }

        if (!matched) {
          matched = {
            id: data.trackId,
            title: data.title || 'Unknown Title',
            artist: data.artist || 'Unknown Artist',
            album: data.album || 'Lumen Hi-Fi',
            artworkUrl: data.artworkUrl || null,
            duration: 180,
            streamUrl: ''
          } as Track;
        }

        AudioEngine.currentTrack = matched;
        AudioEngine.saveQueueToStorage();
        AudioEngine.notifyTrackChange(AudioEngine.currentTrack);
        AudioEngine.queueListeners.forEach(cb => cb());
        if (nativeSyncDebounce) clearTimeout(nativeSyncDebounce);
        nativeSyncDebounce = setTimeout(() => {
          AudioEngine.syncNativeQueue();
        }, 600);
      });
      LumenAudio.addListener('onPlaybackStateChange', (data) => {
        const now = Date.now();
        // Respect optimistic manual pause/resume for 450ms so in-flight native polls never snap the button back
        if (now - AudioEngine.lastManualPlayStateTime > 450) {
          AudioEngine.nativeIsPlaying = data.isPlaying;
          AudioEngine.notifyPlayStateChange(data.isPlaying);
        }
        if (data.durationMs > 0) {
          AudioEngine.nativeDurationSec = data.durationMs / 1000;
        }
        // Hold optimistic seek position up to 1600ms while ExoPlayer settles, or release immediately once position reaches target
        const incomingSec = data.positionMs / 1000;
        const seekElapsed = now - AudioEngine.lastManualSeekTime;
        const reachedSeekTarget =
          AudioEngine.lastSeekTargetSec >= 0 && Math.abs(incomingSec - AudioEngine.lastSeekTargetSec) <= 2.5;
        if (reachedSeekTarget) {
          AudioEngine.lastSeekTargetSec = -1;
        }
        if (data.positionMs >= 0 && (seekElapsed > 1600 || AudioEngine.lastSeekTargetSec < 0)) {
          AudioEngine.nativeCurrentPositionSec = incomingSec;
          const effectiveDur = AudioEngine.nativeDurationSec || (AudioEngine.currentTrack?.actualMediaDuration || AudioEngine.currentTrack?.duration || 0);
          AudioEngine.notifyTimeUpdate(incomingSec, effectiveDur);
          if (data.isPlaying) {
            if (AudioEngine.lastNativeTimeSampleMs > 0) {
              const delta = (now - AudioEngine.lastNativeTimeSampleMs) / 1000;
              if (delta > 0 && delta < 5) {
                AudioEngine.currentTrackAccumulatedSeconds += delta;
              }
            }
            AudioEngine.lastNativeTimeSampleMs = now;
            if (data.positionMs >= 2000) {
              AudioEngine.consecutiveImmediateEndCount = 0;
            }
          } else {
            AudioEngine.lastNativeTimeSampleMs = 0;
          }
        }
      });
    } catch (e) {
      console.warn('[LumenAudio] Could not attach native bridge listeners:', e);
    }
  }

  private static initDeck(deckEl: HTMLAudioElement, deckId: 'A' | 'B', skipCrossOrigin = false): void {
    // Only set crossOrigin on desktop where Web Audio nodes connect to MediaElementSource
    // On native mobile/Android (or CORS fallback decks), omitting crossOrigin allows hardware audio to load CDN streams freely
    const isMobile = ApiClient.isCapacitor() || (typeof navigator !== 'undefined' && /android|iphone|ipad|ipod/i.test(navigator.userAgent));
    if (!isMobile && !skipCrossOrigin) {
      deckEl.crossOrigin = 'anonymous';
    }
    deckEl.preload = 'metadata';
    deckEl.playbackRate = 1.0;
    deckEl.defaultPlaybackRate = 1.0;
    (deckEl as any).preservesPitch = true;
    (deckEl as any).mozPreservesPitch = true;
    (deckEl as any).webkitPreservesPitch = true;

    deckEl.addEventListener('timeupdate', () => {
      if (this.activeDeck !== deckId) return;
      const current = deckEl.currentTime;
      const total = deckEl.duration || 0;
      this.notifyTimeUpdate(current, total);

      // Desktop background playback watchdog: ensure seamless track advance when window is unfocused or backgrounded
      if (!deckEl.paused && total > 0 && current >= total - 0.4 && !this.isCrossfading && !isNativeAndroid()) {
        this.handleTrackEnded();
        return;
      }
      if (!deckEl.paused && this.lastPlayTime > 0) {
        const delta = (Date.now() - this.lastPlayTime) / 1000;
        if (delta > 0 && delta < 2) {
          this.currentTrackAccumulatedSeconds += delta;
        }
      }
      this.lastPlayTime = Date.now();

      // Persist playback position every ~15s on web/desktop (native Android already persists in SharedPreferences)
      if (!isNativeAndroid() && this.currentTrack && Math.abs(current - this.lastSavedPosition) > 15) {
        this.lastSavedPosition = current;
        try {
          if (typeof localStorage !== 'undefined') {
            localStorage.setItem('lumen_saved_playback_time', String(Math.floor(current)));
          }
        } catch (_) {}
      }

      this.checkPrebuffer();
      this.checkCrossfade(current, total);
    });

    deckEl.addEventListener('play', () => {
      if (this.activeDeck !== deckId) return;
      this.lastPlayTime = Date.now();
      this.updateMediaSessionState();
      this.notifyPlayStateChange(true);
    });

    deckEl.addEventListener('pause', () => {
      if (this.activeDeck !== deckId) return;
      if (this.lastPlayTime > 0) {
        const delta = (Date.now() - this.lastPlayTime) / 1000;
        if (delta > 0 && delta < 2) {
          this.currentTrackAccumulatedSeconds += delta;
        }
      }
      this.lastPlayTime = 0;
      this.updateMediaSessionState();

      // On native Android, ExoPlayer in LumenPlaybackService is the authoritative audio engine.
      // Ignore background pause events from the muted WebView audio element when Android OS suspends web tasks!
      if (isNativeAndroid()) {
        return;
      }
      this.notifyPlayStateChange(false);
    });

    deckEl.addEventListener('waiting', () => {
      if (this.activeDeck === deckId && !isNativeAndroid() && !deckEl.paused) {
        // Auto-reconnect if network buffer stalled for over 1.5 seconds
        setTimeout(() => {
          if (deckEl.paused && this.currentTrack) {
            deckEl.play().catch(() => {});
          }
        }, 1500);
      }
    });

    deckEl.addEventListener('stalled', () => {
      if (this.activeDeck === deckId && !isNativeAndroid() && !deckEl.paused) {
        setTimeout(() => {
          if (deckEl.paused && this.currentTrack) {
            deckEl.play().catch(() => {});
          }
        }, 1500);
      }
    });

    deckEl.addEventListener('ended', () => {
      // On native Android, ExoPlayer is the authoritative audio engine.
      // Ignore ended events from the muted WebView audio element!
      if (isNativeAndroid()) return;
      if (this.activeDeck === deckId) {
        this.handleTrackEnded();
      }
    });

    deckEl.addEventListener('error', () => {
      if (this.activeDeck === deckId) {
        console.warn(`Deck ${deckId} audio stream error:`, deckEl.error);
        if (this.onPlayStateChangeCallback) this.onPlayStateChangeCallback(false);
      }
    });
  }

  static init(): void {
    if (this.isInitialized) return;

    this.audioA = new Audio();
    this.audioB = new Audio();
    this.activeDeck = 'A';
    this.audio = this.audioA;

    this.initDeck(this.audioA, 'A');
    this.initDeck(this.audioB, 'B');

    this.isInitialized = true;
    this.initNativeBridge();
  }

  // Build the Web Audio DSP Graph on first user interaction with dual-deck mixing
  private static setupAudioContext(): void {
    if (this.ctx) return;

    // On mobile / Android WebView, createMediaElementSource triggers a severe Chromium bug where 44.1kHz streams
    // are played against 48kHz hardware without resampling, causing songs to play sped-up (~9% faster) and high-pitched.
    // Furthermore, Web Audio compressor alters transient punch. On mobile devices, HTMLAudioElement plays directly
    // through Android's native hardware MediaPlayer/AudioTrack for 100% exact 1.000x studio tempo, zero pitch shift,
    // and full punchy dynamic range.
    const isMobile = ApiClient.isCapacitor() || (typeof navigator !== 'undefined' && /android|iphone|ipad|ipod/i.test(navigator.userAgent));
    if (isMobile) {
      console.info('[AudioEngine] Mobile environment detected: using native hardware audio pipeline for 100% pitch & speed fidelity');
      return;
    }

    try {
      const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      this.ctx = new AudioCtx();

      // Dual deck media sources
      this.sourceNodeA = this.ctx.createMediaElementSource(this.audioA);
      this.sourceNodeB = this.ctx.createMediaElementSource(this.audioB);

      // Dual deck crossfade gain nodes + independent low-shelf bass-swap EQ filters for AutoMix
      this.gainA = this.ctx.createGain();
      this.gainB = this.ctx.createGain();
      this.gainA.gain.value = 1.0;
      this.gainB.gain.value = 0.0;

      this.mixEqA = this.ctx.createBiquadFilter();
      this.mixEqA.type = 'lowshelf';
      this.mixEqA.frequency.value = 130;
      this.mixEqA.gain.value = 0;

      this.mixEqB = this.ctx.createBiquadFilter();
      this.mixEqB.type = 'lowshelf';
      this.mixEqB.frequency.value = 130;
      this.mixEqB.gain.value = 0;

      this.mixHpfA = this.ctx.createBiquadFilter();
      this.mixHpfA.type = 'highpass';
      this.mixHpfA.frequency.value = 20;
      this.mixHpfA.Q.value = 0.65;

      this.mixHpfB = this.ctx.createBiquadFilter();
      this.mixHpfB.type = 'highpass';
      this.mixHpfB.frequency.value = 20;
      this.mixHpfB.Q.value = 0.65;

      this.sourceNodeA.connect(this.gainA);
      this.sourceNodeB.connect(this.gainB);
      this.gainA.connect(this.mixEqA);
      this.gainB.connect(this.mixEqB);
      this.mixEqA.connect(this.mixHpfA);
      this.mixEqB.connect(this.mixHpfB);

      // 1a. Studio Clarity Mastering Stage (Spotify-Premium warm sub-bass, vocal presence & silky air)
      const clarityLow = this.ctx.createBiquadFilter();
      clarityLow.type = 'lowshelf';
      clarityLow.frequency.value = 65;
      clarityLow.gain.value = this.isStudioClarity ? 2.0 : 0;

      const clarityMid = this.ctx.createBiquadFilter();
      clarityMid.type = 'peaking';
      clarityMid.frequency.value = 3200;
      clarityMid.Q.value = 1.0;
      clarityMid.gain.value = this.isStudioClarity ? 1.2 : 0;

      const clarityHigh = this.ctx.createBiquadFilter();
      clarityHigh.type = 'highshelf';
      clarityHigh.frequency.value = 12000;
      clarityHigh.gain.value = this.isStudioClarity ? 1.8 : 0;

      this.clarityFilters = [clarityLow, clarityMid, clarityHigh];
      clarityLow.connect(clarityMid);
      clarityMid.connect(clarityHigh);

      // 1b. Create 10-band User EQ (stacks cleanly after Studio Clarity)
      this.eqFilters = EQ_FREQUENCIES.map((freq, idx) => {
        const filter = this.ctx!.createBiquadFilter();
        if (idx === 0) {
          filter.type = 'lowshelf';
        } else if (idx === EQ_FREQUENCIES.length - 1) {
          filter.type = 'highshelf';
        } else {
          filter.type = 'peaking';
          filter.Q.value = 1.4;
        }
        filter.frequency.value = freq;
        filter.gain.value = this.currentEqGains[idx] ?? 0;
        return filter;
      });

      // Connect both deck transition filter chains into Studio Clarity -> 10-Band EQ
      this.mixHpfA.connect(clarityLow);
      this.mixHpfB.connect(clarityLow);

      // Subtle DJ Echo-Out Delay Bus for Strategy 'short-echo' (transparent zero send when idle)
      this.mixEchoSendA = this.ctx.createGain();
      this.mixEchoSendB = this.ctx.createGain();
      this.mixEchoSendA.gain.value = 0;
      this.mixEchoSendB.gain.value = 0;
      this.echoDelayNode = this.ctx.createDelay(1.2);
      this.echoDelayNode.delayTime.value = 0.375;
      this.echoFeedbackNode = this.ctx.createGain();
      this.echoFeedbackNode.gain.value = 0.34;
      this.echoFilterNode = this.ctx.createBiquadFilter();
      this.echoFilterNode.type = 'lowpass';
      this.echoFilterNode.frequency.value = 2400;

      this.mixHpfA.connect(this.mixEchoSendA);
      this.mixHpfB.connect(this.mixEchoSendB);
      this.mixEchoSendA.connect(this.echoDelayNode);
      this.mixEchoSendB.connect(this.echoDelayNode);
      this.echoDelayNode.connect(this.echoFilterNode);
      this.echoFilterNode.connect(clarityLow);
      this.echoFilterNode.connect(this.echoFeedbackNode);
      this.echoFeedbackNode.connect(this.echoDelayNode);

      clarityHigh.connect(this.eqFilters[0]);

      for (let i = 0; i < this.eqFilters.length - 1; i++) {
        this.eqFilters[i].connect(this.eqFilters[i + 1]);
      }

      // 2. Dynamics Compressor (Spotify-Grade 'Studio Master' Normalisation & True-Peak Limiter)
      // Calibrated with -1.5dB True Peak threshold and soft knee so drum & bass transients retain full punch
      this.compressorNode = this.ctx.createDynamicsCompressor();
      this.compressorNode.threshold.value = -1.5;
      this.compressorNode.knee.value = 14;
      this.compressorNode.ratio.value = this.isNormalized ? 1.6 : 1.0;
      this.compressorNode.attack.value = 0.028;
      this.compressorNode.release.value = 0.20;

      // 3. Master Gain Node (Volume & Fade)
      this.masterGainNode = this.ctx.createGain();
      this.masterGainNode.gain.value = 1.0;

      // 4. Analyser Node (Visualizer)
      this.analyserNode = this.ctx.createAnalyser();
      this.analyserNode.fftSize = 256;
      this.analyserNode.smoothingTimeConstant = 0.82;

      this.eqFilters[this.eqFilters.length - 1].connect(this.compressorNode);
      this.compressorNode.connect(this.masterGainNode);
      this.masterGainNode.connect(this.analyserNode);

      // Route through Real-Time Karaoke Engine (vocal cancellation DSP node)
      KaraokeEngine.initInAudioGraph(this.ctx, this.analyserNode, this.ctx.destination);

      // Zero-network contiguous 14s PCM ring capture tap (~11,025 Hz mono) for real-time phase & beat DSP
      try {
        const sr = this.ctx.sampleRate || 44100;
        this.liveRingDecim = Math.max(1, Math.round(sr / 11025));
        this.liveRingRate = Math.max(8000, Math.round(sr / this.liveRingDecim));
        const maxCap = this.liveRingRate * 14;
        if (this.liveRingBuf.length !== maxCap) {
          this.liveRingBuf = new Float32Array(maxCap);
        }
        const tapNode = this.ctx.createScriptProcessor(2048, 1, 1);
        const silentTapSink = this.ctx.createGain();
        silentTapSink.gain.value = 0;
        tapNode.onaudioprocess = (ev) => {
          if (!this.currentTrack || this.isCrossfading || this.audio.paused) return;
          if (this.liveRingTrackId !== this.currentTrack.id) {
            this.liveRingTrackId = this.currentTrack.id;
            this.liveRingWritePos = 0;
            this.liveRingCount = 0;
            this.liveRingAccum = 0;
          }
          const ch = ev.inputBuffer.getChannelData(0);
          const decim = this.liveRingDecim;
          const cap = this.liveRingBuf.length;
          for (let i = 0; i < ch.length; i++) {
            this.liveRingAccum++;
            if (this.liveRingAccum >= decim) {
              this.liveRingAccum = 0;
              this.liveRingBuf[this.liveRingWritePos] = ch[i];
              this.liveRingWritePos = (this.liveRingWritePos + 1) % cap;
              if (this.liveRingCount < cap) this.liveRingCount++;
            }
          }
          this.liveRingLastTrackPosSec = this.audio.currentTime || 0;
        };
        this.masterGainNode.connect(tapNode);
        tapNode.connect(silentTapSink);
        silentTapSink.connect(this.ctx.destination);
      } catch (_) {}

      // Desktop & Web Audio Keep-Alive: prevents OS audio subsystem and Chromium background renderer suspension
      try {
        const keepAliveBuffer = this.ctx.createBuffer(1, 44100, 44100);
        const keepAliveSource = this.ctx.createBufferSource();
        keepAliveSource.buffer = keepAliveBuffer;
        keepAliveSource.loop = true;
        const keepAliveGain = this.ctx.createGain();
        keepAliveGain.gain.value = 0.00001; // Inaudible keep-alive to hold audio session open in background
        keepAliveSource.connect(keepAliveGain);
        keepAliveGain.connect(this.ctx.destination);
        keepAliveSource.start();
      } catch (_) {}
    } catch (e) {
      console.warn('Web Audio DSP graph could not connect to element directly:', e);
    }
  }

  static async playTrack(
    track: Track,
    newQueue?: Track[],
    playSource: 'user' | 'autoplay' | 'offline' = 'user'
  ): Promise<void> {
    this.init();
    this.setupAudioContext();

    // Monotonic generation token: guarantees stale async stream resolves NEVER hijack playback or queue
    const gen = ++this.playGenerationId;
    this.pausedAtGeneration = -1;

    if (this.ctx && this.ctx.state === 'suspended') {
      this.ctx.resume().catch(() => {});
    }

    // Full Spotify Queue Model:
    // - priorityQueue ("Next in Queue") is NEVER wiped on track/playlist switch
    // - newQueue (Playlist / Album / Artist) updates ONLY the background context queue
    // - Playing a single off-context track (no newQueue, e.g. Search tap) keeps your existing context queue & index intact!
    if (newQueue && newQueue.length > 0) {
      this.queue = [...newQueue];
      const found = this.queue.findIndex(t => t.id === track.id);
      this.queueIndex = found >= 0 ? found : 0;

      // Inform Autoplay session context whether user started an Album or Playlist
      const firstAlbum = newQueue[0]?.album?.trim();
      const sameAlbum = Boolean(firstAlbum) && newQueue.length >= 2 && newQueue.every(t => t.album?.trim() === firstAlbum);
      AutoplayService.setPlaybackContext({
        type: sameAlbum ? 'album' : 'playlist',
        name: sameAlbum ? firstAlbum : undefined,
        tracks: newQueue as AutoplayTrackMeta[]
      });
    } else if (this.queue.length === 0) {
      this.queue = [track];
      this.queueIndex = 0;
      if (playSource === 'user') {
        AutoplayService.setPlaybackContext({ type: 'single', tracks: [track as AutoplayTrackMeta] });
      }
    } else {
      const idx = this.queue.findIndex(t => t.id === track.id);
      if (idx !== -1) {
        this.queueIndex = idx;
      }
      // If not in current context queue, leave this.queue & this.queueIndex untouched (Spotify single-song behavior)
    }

    // If played track was queued in user priorityQueue, consume it immediately
    const pIdx = this.priorityQueue.findIndex(t => t.id === track.id);
    if (pIdx !== -1) {
      this.priorityQueue.splice(pIdx, 1);
    }

    // If user explicitly picked a track that was sitting in autoplayQueue, remove that duplicate from autoplayQueue
    const trackRecKey = getCanonicalRecordingKey(track as AutoplayTrackMeta);
    this.autoplayQueue = this.autoplayQueue.filter(item => item.recordingKey !== trackRecKey);

    if (this.currentTrack && !this.currentTrackLogged) {
      this.finishTrackTelemetry(this.currentTrack, 'skipped');
    }
    this.currentTrackSource = playSource === 'autoplay' ? 'autoplay' : 'user';
    if (playSource === 'user') {
      this.autoplayConsecutiveFailures = 0;
      this.queueGenerationId++;
      AutoplayService.recordEvent({
        track: track as AutoplayTrackMeta,
        eventType: 'deliberate_play',
        source: 'user',
        totalDurationSec: track.duration
      });
    }
    this.currentTrackAccumulatedSeconds = 0;
    this.currentTrackLogged = false;
    this.lastPlayTime = Date.now();
    this.nativeCurrentPositionSec = 0;
    this.nativeDurationSec = track.duration || 0;

    this.currentTrack = track;
    this.nativeIsPlaying = true;
    this.lastManualPlayStateTime = Date.now();

    // Instant 0ms UI update before any network resolution
    this.notifyTrackChange(track);
    this.notifyPlayStateChange(true);
    this.notifyTimeUpdate(0, track.duration || 0);
    this.saveQueueToStorage();
    this.queueListeners.forEach(cb => cb());

    TasteEngineService.recordPlaybackStart(track);

    // Asynchronously refresh/refill Personalized Autoplay tail WITHOUT delaying current playback!
    // Deliberate user track switch reconsiders the unplayed autoplay tail; autoplay step refills when <=3 remain.
    if (AutoplayService.isEnabled()) {
      if (playSource === 'user') {
        this.scheduleAutoplayRefill(track, true);
      } else if (this.autoplayQueue.length <= 3) {
        this.scheduleAutoplayRefill(track, false);
      }
    }
    this.cancelActiveCrossfade();
    if (this.masterGainNode && this.ctx) {
      this.masterGainNode.gain.cancelScheduledValues(this.ctx.currentTime);
      this.masterGainNode.gain.setValueAtTime(1.0, this.ctx.currentTime);
    }
    if (this.gainA && this.gainB && this.ctx) {
      this.gainA.gain.cancelScheduledValues(this.ctx.currentTime);
      this.gainB.gain.cancelScheduledValues(this.ctx.currentTime);
      this.gainA.gain.setValueAtTime(this.activeDeck === 'A' ? 1.0 : 0.0, this.ctx.currentTime);
      this.gainB.gain.setValueAtTime(this.activeDeck === 'B' ? 1.0 : 0.0, this.ctx.currentTime);
    }
    if (this.mixEqA && this.mixEqB && this.ctx) {
      this.mixEqA.gain.cancelScheduledValues(this.ctx.currentTime);
      this.mixEqB.gain.cancelScheduledValues(this.ctx.currentTime);
      this.mixEqA.gain.setValueAtTime(0, this.ctx.currentTime);
      this.mixEqB.gain.setValueAtTime(0, this.ctx.currentTime);
    }
    if (!isNativeAndroid() && this.audio) {
      this.audio.volume = this.userVolume;
    }

    // 1. Instant zero-lag stop of previous deck/native player so old song NEVER keeps playing while new song resolves!
    const prevTrackId = this.lastNativeStartedTrackId;
    if (!isNativeAndroid()) {
      try {
        if (this.audio && !this.audio.paused) this.audio.pause();
        const inactive = this.activeDeck === 'A' ? this.audioB : this.audioA;
        if (inactive && !inactive.paused) inactive.pause();
      } catch (_) {}
    } else if (prevTrackId && prevTrackId !== track.id) {
      LumenAudio.pause().catch(() => {});
    }
    this.isResolvingTrack = true;

    // 2. Resolve playback source:
    // - If playing explicitly from Offline Vault OR device is offline, play directly from app-private vault
    //   WITHOUT mutating track.streamUrl or calling network providers.
    // - Otherwise, ordinary Play makes the EXACT same provider requests in the exact same order as before,
    //   falling back to the private offline vault only if network resolution fails.
    const isDeviceOffline = typeof navigator !== 'undefined' && navigator.onLine === false;
    let resolved: ResolvedPlayback | null = null;
    let playedFromPrivateVault = false;

    if (playSource === 'offline' || isDeviceOffline) {
      const vaultHit = await OfflineDownloadService.resolveOfflinePlaybackUrl(track).catch(() => null);
      if (vaultHit) {
        playedFromPrivateVault = true;
        resolved = {
          streamUrl: vaultHit.url,
          duration: vaultHit.record.durationSec || track.duration || 180,
          playbackType: 'local',
          isExplicitPreview: false,
          providerName: 'Lumen Private Vault'
        };
      }
    }

    if (!resolved) {
      try {
        resolved = await PlaybackResolver.resolvePlayback(track);
      } catch (err: any) {
        console.warn('Playback resolution failed:', err);
        const vaultFallback = await OfflineDownloadService.resolveOfflinePlaybackUrl(track).catch(() => null);
        if (vaultFallback) {
          playedFromPrivateVault = true;
          resolved = {
            streamUrl: vaultFallback.url,
            duration: vaultFallback.record.durationSec || track.duration || 180,
            playbackType: 'local',
            isExplicitPreview: false,
            providerName: 'Lumen Private Vault'
          };
        } else {
          resolved = {
            streamUrl: track.streamUrl || track.previewUrl || '',
            duration: track.duration || 180,
            playbackType: 'full-stream',
            isExplicitPreview: false,
            providerName: 'Default',
            error: err.message
          };
        }
      } finally {
        if (gen === this.playGenerationId) {
          this.isResolvingTrack = false;
        }
      }
    } else if (gen === this.playGenerationId) {
      this.isResolvingTrack = false;
    }

    // Abort if user already switched to a newer track or explicitly paused while resolving!
    if (gen !== this.playGenerationId) {
      return;
    }
    if (this.pausedAtGeneration === gen) {
      return;
    }

    // Never overwrite catalog track.streamUrl when playing from the app-private offline vault!
    if (!playedFromPrivateVault) {
      track.streamUrl = resolved.streamUrl;
      // CRITICAL: On main player, never play 30s audio previews (e.g. apple.com snippets) unless explicitly flagged
      if (!track.isExplicitPreview && track.streamUrl && track.streamUrl.includes('apple.com')) {
        const title = encodeURIComponent(track.title || '');
        const artist = encodeURIComponent(track.artist || '');
        const durationParam = track.duration > 0 ? `&duration=${Math.round(track.duration)}` : '';
        track.streamUrl = ApiClient.resolveUrl(`/api/stream/resolve?title=${title}&artist=${artist}${durationParam}`);
      }
      track.playbackType = resolved.playbackType;
    }
    track.isExplicitPreview = resolved.isExplicitPreview;
    track.actualMediaDuration = resolved.duration;
    track.playbackError = resolved.error || null;

    if (!resolved.streamUrl) {
      if (!isNativeAndroid() && this.audio) {
        try { this.audio.pause(); } catch (_) {}
      } else if (isNativeAndroid()) {
        LumenAudio.pause().catch(() => {});
      }
      console.warn('No playable stream URL available for track:', track.title);
      track.playbackError = 'No playable source available';
      this.currentTrackLogged = true; // Never count a stream failure as a skip or dislike!

      // Bounded recovery for autoplay candidates: try next viable candidate up to 3 times
      if (playSource === 'autoplay' && this.autoplayConsecutiveFailures < 3 && this.autoplayQueue.length > 0) {
        this.autoplayConsecutiveFailures++;
        const fallbackItem = this.autoplayQueue.shift()!;
        this.notifyQueueChange();
        this.playTrack(fallbackItem.track, undefined, 'autoplay');
        return;
      }

      this.nativeIsPlaying = false;
      this.notifyTrackChange(track);
      this.notifyPlayStateChange(false);
      return;
    }

    if (playSource === 'autoplay') {
      this.autoplayConsecutiveFailures = 0;
    }

    const resolvedStreamUrl = resolveApiUrl(resolved.streamUrl);
    if (!isNativeAndroid()) {
      // Cleanly stop inactive deck to prevent dual-playback glitches
      const inactiveDeck = this.activeDeck === 'A' ? this.audioB : this.audioA;
      try { inactiveDeck.pause(); } catch (_) {}

      // Reset gain on active deck
      if (this.ctx && (this.gainA || this.gainB)) {
        const currentGain = this.activeDeck === 'A' ? this.gainA : this.gainB;
        if (currentGain) {
          currentGain.gain.cancelScheduledValues(this.ctx.currentTime);
          currentGain.gain.setValueAtTime(1.0, this.ctx.currentTime);
        }
      }

      this.audio.src = resolvedStreamUrl;
      this.audio.playbackRate = 1.0;
      this.audio.defaultPlaybackRate = 1.0;
      (this.audio as any).preservesPitch = true;
    }

    // High-fidelity auto-recovery: never drops full songs to 30s preview
    let hasAttemptedFallback = false;
    const onDeckError = async () => {
      this.audio.removeEventListener('error', onDeckError);
      if (hasAttemptedFallback || !this.currentTrack) return;
      hasAttemptedFallback = true;

      // 1. Autonomous on-device direct 320k recovery from global Akamai/Azure CDNs
      try {
        const direct = await ClientStreamResolver.resolveDirectStream(
          this.currentTrack.title,
          this.currentTrack.artist,
          this.currentTrack.duration,
          this.currentTrack.album
        );
        if (direct && direct.streamUrl && direct.streamUrl !== this.audio.src) {
          console.info('[Lumen Audio] Successfully recovered direct 320kbps CD-quality stream via autonomous resolver');
          this.currentTrack.streamUrl = direct.streamUrl;
          this.currentTrack.isExplicitPreview = false;
          this.currentTrack.playbackType = 'full-stream';
          this.currentTrack.actualMediaDuration = direct.duration || this.currentTrack.duration;
          if (isNativeAndroid()) {
            LumenAudio.play({
              trackId: this.currentTrack.id,
              url: direct.streamUrl,
              title: this.currentTrack.title,
              artist: this.currentTrack.artist,
              album: this.currentTrack.album || 'Lumen Hi-Fi',
              artworkUrl: this.currentTrack.artworkUrl || '',
              duration: Math.round((direct.duration || this.currentTrack.duration || 180) * 1000),
              position: 0
            }).catch(() => {});
          } else {
            this.audio.src = direct.streamUrl;
            this.audio.play().catch(() => {});
          }
          this.notifyTrackChange(this.currentTrack);
          return;
        }
      } catch (err) {
        console.warn('[Lumen Audio] Autonomous recovery error:', err);
      }

      // 2. Try recovering full 320kbps stream via multi-source cloud JSON resolver
      try {
        const jsonUrl = resolveApiUrl(`/api/stream/resolve?title=${encodeURIComponent(this.currentTrack.title)}&artist=${encodeURIComponent(this.currentTrack.artist)}&format=json`);
        const res = await fetch(jsonUrl, { signal: AbortSignal.timeout(10000) });
        if (res.ok) {
          const data = await res.json();
          if (data.streamUrl && data.streamUrl.startsWith('http') && data.streamUrl !== this.audio.src) {
            console.info('[Lumen Audio] Successfully recovered full 320kbps stream from cloud multi-source engine');
            this.currentTrack.streamUrl = data.streamUrl;
            this.currentTrack.isExplicitPreview = false;
            this.currentTrack.playbackType = 'full-stream';
            this.currentTrack.actualMediaDuration = data.duration || this.currentTrack.duration;
            if (isNativeAndroid()) {
              LumenAudio.play({
                trackId: this.currentTrack.id,
                url: data.streamUrl,
                title: this.currentTrack.title,
                artist: this.currentTrack.artist,
                album: this.currentTrack.album || 'Lumen Hi-Fi',
                artworkUrl: this.currentTrack.artworkUrl || '',
                duration: Math.round((data.duration || this.currentTrack.duration || 180) * 1000),
                position: 0
              }).catch(() => {});
            } else {
              this.audio.src = data.streamUrl;
              this.audio.play().catch(() => {});
            }
            this.notifyTrackChange(this.currentTrack);
            return;
          }
        }
      } catch (_) {}

      // 3. Multi-source full-stream recovery with cleaned title & artist (never truncate main player to 30s)
      try {
        const cleanTitle = (this.currentTrack.title || '').replace(/\s*\(feat\..+?\)/gi, '').replace(/\s*\[.+?\]/gi, '').trim();
        const primaryArtist = (this.currentTrack.artist || '').split(/[,&]/)[0].trim();
        if (cleanTitle !== this.currentTrack.title || primaryArtist !== this.currentTrack.artist) {
          const directClean = await ClientStreamResolver.resolveDirectStream(
            cleanTitle,
            primaryArtist,
            this.currentTrack.duration,
            this.currentTrack.album
          );
          if (directClean && directClean.streamUrl && directClean.streamUrl !== this.audio.src) {
            console.info('[Lumen Audio] Recovered direct stream with cleaned title/artist query');
            this.currentTrack.streamUrl = directClean.streamUrl;
            this.currentTrack.isExplicitPreview = false;
            this.currentTrack.playbackType = 'full-stream';
            this.currentTrack.actualMediaDuration = directClean.duration || this.currentTrack.duration;
            if (isNativeAndroid()) {
              LumenAudio.play({
                trackId: this.currentTrack.id,
                url: directClean.streamUrl,
                title: this.currentTrack.title,
                artist: this.currentTrack.artist,
                album: this.currentTrack.album || 'Lumen Hi-Fi',
                artworkUrl: this.currentTrack.artworkUrl || '',
                duration: Math.round((directClean.duration || this.currentTrack.duration || 180) * 1000),
                position: 0
              }).catch(() => {});
            } else {
              this.audio.src = directClean.streamUrl;
              this.audio.play().catch(() => {});
            }
            this.notifyTrackChange(this.currentTrack);
            return;
          }
        }
      } catch (_) {}

      console.warn('[Lumen Audio] Audio stream temporarily unreachable for:', this.currentTrack.title);
      this.currentTrack.playbackError = 'Connection error. Retrying...';
      this.notifyTrackChange(this.currentTrack);
      this.notifyPlayStateChange(false);
    };
    this.audio.addEventListener('error', onDeckError, { once: true });

    const canonicalCover = getVerifiedCanonicalCover(track.title, track.artist, track.album, 600);
    if (canonicalCover) {
      track.artworkUrl = canonicalCover;
    } else if (track.artworkUrl) {
      track.artworkUrl = resolveApiUrl(track.artworkUrl);
    }
    this.setupMediaSession(track);
    if ((!track.artworkUrl || isSuspectArtworkUrl(track.artworkUrl)) && track.title && track.title !== 'Unknown Title') {
      const expectedTrackId = track.id;
      fetchItunesCover(track.title, track.artist, track.album)
        .then((healed) => {
          if (healed && this.currentTrack && this.currentTrack.id === expectedTrackId && this.currentTrack.artworkUrl !== healed) {
            this.updateCurrentTrackArtwork(healed);
          }
        })
        .catch(() => {});
    }
    if (isNativeAndroid()) {
      // Pause & mute secondary WebView HTML5 audio so native ExoPlayer is the single source of truth
      try {
        this.audio.pause();
      } catch (_) {}
      this.audio.muted = true;
      this.nativeIsPlaying = true;

      // Construct native queue synchronously so all upcoming tracks are loaded into ExoPlayer immediately
      const nativeItems: Array<{
        trackId: string;
        url: string;
        title: string;
        artist: string;
        album: string;
        artworkUrl: string;
      }> = [];

      // 1. Current track with resolved direct stream URL
      nativeItems.push({
        trackId: track.id,
        url: resolveApiUrl(resolvedStreamUrl),
        title: track.title || 'Unknown Title',
        artist: track.artist || 'Unknown Artist',
        album: track.album || 'Lumen Hi-Fi',
        artworkUrl: track.artworkUrl || ''
      });

      // 2. Upcoming priority queue and playlist tracks
      const upcomingTracks: Track[] = [];
      if (this.priorityQueue.length > 0) {
        for (const pt of this.priorityQueue.slice(0, 5)) {
          if (pt.id !== track.id && !upcomingTracks.some(t => t.id === pt.id)) {
            upcomingTracks.push(pt);
          }
        }
      }
      const qLen = this.queue.length;
      if (qLen > 0) {
        for (let i = 1; i <= Math.min(30, qLen); i++) {
          const idx = (this.queueIndex + i) % qLen;
          const tr = this.queue[idx];
          if (tr && tr.id !== track.id && !upcomingTracks.some(t => t.id === tr.id)) {
            upcomingTracks.push(tr);
          }
        }
      }

      for (const t of upcomingTracks) {
        let stream = t.streamUrl;
        if (!stream || stream.startsWith('/api/search')) {
          const title = encodeURIComponent(t.title || '');
          const artist = encodeURIComponent(t.artist || '');
          const durationParam = t.duration > 0 ? `&duration=${Math.round(t.duration)}` : '';
          stream = `/api/stream/resolve?title=${title}&artist=${artist}${durationParam}`;
        }
        nativeItems.push({
          trackId: t.id,
          url: resolveApiUrl(stream),
          title: t.title || 'Unknown Title',
          artist: t.artist || 'Unknown Artist',
          album: t.album || 'Lumen Hi-Fi',
          artworkUrl: t.artworkUrl ? resolveApiUrl(t.artworkUrl) : ''
        });
      }

      // Immediately launch ExoPlayer with the FULL playlist loaded!
      this.lastNativeStartedTrackId = track.id;
      LumenAudio.setQueue({
        items: nativeItems,
        startIndex: 0,
        position: 0,
        autoPlay: true
      }).catch(err => {
        console.warn('[LumenAudio] setQueue failed, falling back to play:', err);
        LumenAudio.play({
          trackId: track.id,
          url: resolvedStreamUrl,
          title: track.title,
          artist: track.artist,
          album: track.album || 'Lumen Hi-Fi',
          artworkUrl: track.artworkUrl || '',
          duration: Math.round((track.duration || 180) * 1000),
          position: 0
        }).catch(() => {});
      });

      this.notifyPlayStateChange(true);
      LumenAudio.setRepeatMode({ mode: this.repeatMode }).catch(() => {});
    } else {
      this.audio.muted = false;
      if (this.ctx && this.ctx.state === 'suspended') {
        try {
          await this.ctx.resume();
        } catch (_) {}
      }
      try {
        await this.audio.play();
      } catch (err: any) {
        if (err && (err.name === 'AbortError' || err.name === 'NotAllowedError')) {
          console.info('[Lumen Audio] Background play gesture retry:', err.name);
          if (this.ctx && this.ctx.state === 'suspended') {
            try { await this.ctx.resume(); } catch (_) {}
          }
          try {
            await this.audio.play();
            this.notifyTrackChange(track);
            this.notifyQueueChange();
            return;
          } catch (retryErr) {
            console.warn('[Lumen Audio] Background retry play caught:', retryErr);
          }
        }
        console.warn('Primary stream playback error, checking honest preview fallback:', err);
        onDeckError();
      }
    }
    this.notifyTrackChange(track);
    this.notifyQueueChange();
  }

  static setInitialTrack(track: Track): void {
    this.init();
    this.currentTrack = track;
    if (this.queue.length === 0) {
      this.queue = [track];
      this.queueIndex = 0;
    }
    if (track.streamUrl && !isNativeAndroid()) {
      this.audio.src = resolveApiUrl(track.streamUrl);
    }
    const canonicalCover = getVerifiedCanonicalCover(track.title, track.artist, track.album, 600);
    if (canonicalCover) {
      track.artworkUrl = canonicalCover;
    } else if (track.artworkUrl) {
      track.artworkUrl = resolveApiUrl(track.artworkUrl);
    }
    this.setupMediaSession(track);
    if ((!track.artworkUrl || isSuspectArtworkUrl(track.artworkUrl)) && track.title && track.title !== 'Unknown Title') {
      const expectedTrackId = track.id;
      fetchItunesCover(track.title, track.artist, track.album)
        .then((healed) => {
          if (healed && this.currentTrack && this.currentTrack.id === expectedTrackId && this.currentTrack.artworkUrl !== healed) {
            this.updateCurrentTrackArtwork(healed);
          }
        })
        .catch(() => {});
    }
  }

  static updateCurrentTrackArtwork(url: string): void {
    if (this.currentTrack && url) {
      this.currentTrack = {
        ...this.currentTrack,
        artworkUrl: url,
        hasArtwork: true
      };
      this.setupMediaSession(this.currentTrack);
      if (isNativeAndroid()) {
        LumenAudio.updateArtwork({ artworkUrl: url }).catch(() => {});
      }
      this.notifyTrackChange(this.currentTrack);
    }
  }

  static togglePlay(fallbackTrack?: Track | null): void {
    this.init();

    if (!this.currentTrack) {
      const trackToPlay = fallbackTrack || (this.priorityQueue.length > 0 ? this.priorityQueue[0] : (this.queue.length > 0 ? this.queue[0] : null));
      if (trackToPlay) {
        this.playTrack(trackToPlay);
        return;
      }
    }

    if (isNativeAndroid()) {
      if (this.nativeIsPlaying) {
        this.pause();
      } else {
        this.resume();
      }
      return;
    }

    if ((!this.audio.src || this.audio.src === window.location.href) && this.currentTrack) {
      this.playTrack(this.currentTrack);
      return;
    }

    if (this.audio.paused) {
      this.resume();
    } else {
      this.pause();
    }
  }

  static resume(): void {
    this.lastManualPlayStateTime = Date.now();
    this.pausedAtGeneration = -1;
    if (isNativeAndroid()) {
      this.nativeIsPlaying = true;
      this.notifyPlayStateChange(true);
      LumenAudio.resume().catch(() => {});
      return;
    }
    if (this.ctx && this.ctx.state === 'suspended') {
      this.ctx.resume().catch(() => {});
    }
    if (this.audio) {
      if (!this.audio.src || this.audio.src === window.location.href) {
        if (this.currentTrack) {
          this.playTrack(this.currentTrack);
        }
        return;
      }
      this.notifyPlayStateChange(true);
      this.audio.play().catch(e => {
        console.warn('Play error on existing element, playing fresh:', e);
        if (this.currentTrack) {
          this.playTrack(this.currentTrack);
        }
      });
    }
  }

  static pause(): void {
    this.lastManualPlayStateTime = Date.now();
    this.pausedAtGeneration = this.playGenerationId;
    if (isNativeAndroid()) {
      this.nativeIsPlaying = false;
      this.notifyPlayStateChange(false);
      LumenAudio.pause().catch(() => {});
      return;
    }
    this.notifyPlayStateChange(false);
    if (this.audio && !this.audio.paused) {
      this.audio.pause();
    }
  }

  static isPlaying(): boolean {
    if (isNativeAndroid()) {
      return this.nativeIsPlaying;
    }
    return !!this.audio && !this.audio.paused;
  }

  static seek(time: number): void {
    this.lastManualSeekTime = Date.now();
    const effectiveDur = isNativeAndroid()
      ? (this.nativeDurationSec || this.currentTrack?.actualMediaDuration || this.currentTrack?.duration || 0)
      : (this.audio?.duration || this.currentTrack?.actualMediaDuration || this.currentTrack?.duration || 0);
    const clamped = Math.max(0, effectiveDur > 0 ? Math.min(time, effectiveDur) : Math.max(0, time));
    this.lastSeekTargetSec = clamped;

    // Immediate 0ms optimistic scrubber update so seeking feels instantaneous with zero lag
    if (isNativeAndroid()) {
      this.nativeCurrentPositionSec = clamped;
      this.notifyTimeUpdate(clamped, effectiveDur);
      LumenAudio.seek({ position: Math.round(clamped * 1000) }).catch(() => {});
      return;
    }
    if (this.audio) {
      this.notifyTimeUpdate(clamped, effectiveDur);
      try {
        this.audio.currentTime = clamped;
      } catch (_) {}
    }
  }

  static setVolume(volume: number): void {
    const clamped = Math.max(0, Math.min(1, volume));
    this.userVolume = clamped;
    if (isNativeAndroid()) {
      LumenAudio.setVolume({ volume: clamped }).catch(() => {});
    }
    if (this.audio) {
      this.audio.volume = clamped;
    }
  }

  static getVolume(): number {
    return this.audio ? this.audio.volume : this.userVolume;
  }

  // Real-time Karaoke Vocal Attenuation
  static toggleKaraoke(): boolean {
    return KaraokeEngine.toggle();
  }

  static isKaraokeEnabled(): boolean {
    return KaraokeEngine.getIsEnabled();
  }

  static setKaraokeEnabled(enabled: boolean): boolean {
    return KaraokeEngine.setEnabled(enabled);
  }

  static onKaraokeChange(callback: (enabled: boolean) => void): () => void {
    return KaraokeEngine.subscribe(callback);
  }

  // Next Track Resolution: checks priorityQueue (Play Next) first, then contextQueue
  static next(): void {
    const now = Date.now();
    // 1. Debounce rapid simultaneous event triggers (e.g. native ended + media button within 200ms)
    if (now - this.lastSkipCallTime < 200) {
      return;
    }
    this.lastSkipCallTime = now;

    // 2. Sliding window runaway skip protection (catches rapid skips even across network delays)
    this.recentSkipTimestamps = this.recentSkipTimestamps.filter(t => now - t < 5000);
    this.recentSkipTimestamps.push(now);
    if (this.recentSkipTimestamps.length >= 5) {
      console.warn('[AudioEngine] Rapid skipping runaway detected (>=5 skips within 5s). Pausing playback.');
      this.recentSkipTimestamps = [];
      this.pause();
      return;
    }

    // 1. User's explicit "Next in Queue" (priorityQueue) ALWAYS plays first in exact intended order!
    if (this.priorityQueue.length > 0) {
      const nextPriorityTrack = this.priorityQueue.shift()!;
      this.playTrack(nextPriorityTrack, undefined, 'user');
      this.notifyQueueChange();
      return;
    }

    // 2. Remaining tracks of the user's explicit context (Album / Playlist)
    if (this.queue.length > 0) {
      if (this.isShuffle) {
        if (this.queue.length > 1) {
          let randIdx = Math.floor(Math.random() * this.queue.length);
          if (randIdx === this.queueIndex) randIdx = (randIdx + 1) % this.queue.length;
          this.queueIndex = randIdx;
        }
        const nextTrack = this.queue[this.queueIndex];
        if (nextTrack) {
          this.playTrack(nextTrack, undefined, 'user');
          return;
        }
      } else if (this.queueIndex + 1 < this.queue.length) {
        this.queueIndex = this.queueIndex + 1;
        const nextTrack = this.queue[this.queueIndex];
        if (nextTrack) {
          this.playTrack(nextTrack, undefined, 'user');
          return;
        }
      } else if (this.repeatMode === 'all') {
        this.queueIndex = 0;
        const firstTrack = this.queue[0];
        if (firstTrack) {
          this.playTrack(firstTrack, undefined, 'user');
          return;
        }
      }
    }

    // 3. Explicit queue has finished & repeatMode is 'off':
    //    If Personalized Autoplay is enabled, play next generated track; otherwise STOP cleanly!
    if (AutoplayService.isEnabled()) {
      if (this.autoplayQueue.length > 0) {
        const nextAuto = this.autoplayQueue.shift()!;
        this.notifyQueueChange();
        this.playTrack(nextAuto.track, undefined, 'autoplay');
        return;
      }
      if (this.currentTrack) {
        const seed = this.currentTrack;
        const gen = this.queueGenerationId;
        AutoplayService.generateAutoplayBatch({
          seedTrack: seed as AutoplayTrackMeta,
          excludeTracks: [...this.priorityQueue, ...this.queue.slice(Math.max(0, this.queueIndex))],
          queueGeneration: gen,
          limit: 8
        }).then(res => {
          if (res.stale || gen !== this.queueGenerationId || !AutoplayService.isEnabled()) return;
          if (res.items.length > 0) {
            const [first, ...rest] = res.items;
            this.autoplayQueue = rest;
            this.notifyQueueChange();
            this.playTrack(first.track, undefined, 'autoplay');
          } else {
            this.pause();
          }
        }).catch(() => this.pause());
        return;
      }
    }

    // Autoplay disabled & repeat off: stop cleanly at the end of the explicit queue
    this.pause();
  }

  static prev(): void {
    const now = Date.now();
    if (now - this.lastSkipCallTime < 200) {
      return;
    }
    this.lastSkipCallTime = now;

    this.recentSkipTimestamps = this.recentSkipTimestamps.filter(t => now - t < 5000);
    this.recentSkipTimestamps.push(now);
    if (this.recentSkipTimestamps.length >= 5) {
      console.warn('[AudioEngine] Rapid skip runaway detected on prev. Pausing playback.');
      this.recentSkipTimestamps = [];
      this.pause();
      return;
    }

    if (this.queue.length === 0) return;

    // If played more than 3 seconds, restart current track (works on both Android & Desktop/Web)
    const currentPos = isNativeAndroid() ? this.nativeCurrentPositionSec : (this.audio ? this.audio.currentTime : 0);
    if (currentPos > 3) {
      this.seek(0);
      return;
    }

    this.queueIndex = (this.queueIndex - 1 + this.queue.length) % this.queue.length;
    const prevTrack = this.queue[this.queueIndex];
    if (prevTrack) {
      this.playTrack(prevTrack);
    }
  }

  private static lastEndedTimestamp = 0;
  private static handleTrackEnded(): void {
    const now = Date.now();
    if (now - this.lastEndedTimestamp < 1500) {
      console.warn('[AudioEngine] Duplicate/throttled track ended event ignored.');
      return;
    }
    this.lastEndedTimestamp = now;

    this.finishTrackTelemetry(this.currentTrack, 'completed');

    // Cascade failure detection: If track ended after < 2s of playback, track consecutive immediate ends
    if (this.currentTrackAccumulatedSeconds < 2) {
      this.consecutiveImmediateEndCount++;
      if (this.consecutiveImmediateEndCount >= 3) {
        console.warn('[AudioEngine] Stream resolution/playback failure cascade detected (3 consecutive tracks ended in <2s). Halting auto-skip.');
        this.consecutiveImmediateEndCount = 0;
        this.pause();
        return;
      }
    } else {
      this.consecutiveImmediateEndCount = 0;
    }

    // If repeat one is on, replay same track
    if (this.repeatMode === 'one' && this.currentTrack) {
      TasteEngineService.recordPlaybackReplay(this.currentTrack);
      AutoplayService.recordEvent({
        track: this.currentTrack as AutoplayTrackMeta,
        eventType: 'repeat',
        source: this.currentTrackSource,
        listenDurationSec: this.currentTrackAccumulatedSeconds,
        totalDurationSec: this.currentTrack.duration
      });
      this.currentTrackAccumulatedSeconds = 0;
      this.currentTrackLogged = false;
      this.lastPlayTime = Date.now();
      if (!isNativeAndroid()) {
        this.audio.currentTime = 0;
        this.audio.play().catch(console.error);
      } else {
        this.playTrack(this.currentTrack);
      }
      return;
    }

    // Check Sleep Timer "End of Track" mode
    if (this.sleepTimerMode === 'end_of_track') {
      this.pause();
      this.setSleepTimer(null);
      return;
    }

    this.next();
  }

  /**
   * Flushes any meaningful in-progress listen (>=5s) to RatingAndStatsService
   * when the user opens Listening Statistics, WITHOUT marking the track logged
   * so the remaining minutes continue accumulating and upsert cleanly on finish.
   */
  public static flushActiveListeningTelemetry(): void {
    if (!this.currentTrack || this.currentTrackLogged) return;
    const listened = Math.round(this.currentTrackAccumulatedSeconds);
    if (listened < 5) return;
    const totalDur = this.currentTrack.actualMediaDuration || this.currentTrack.duration || 180;
    const isNearlyDone = totalDur > 0 && listened >= totalDur * 0.8;
    const sessionId = this.getOrCreateTrackSessionId(this.currentTrack.id);
    RatingAndStatsService.reportPlaybackEvent(
      this.currentTrack,
      listened,
      isNearlyDone ? 'completed' : 'skipped',
      sessionId
    );
  }

  private static finishTrackTelemetry(track: Track | null, status: 'completed' | 'skipped'): void {
    if (!track || this.currentTrackLogged) return;
    this.currentTrackLogged = true;
    const listened = this.currentTrackAccumulatedSeconds;
    const totalDur = track.actualMediaDuration || track.duration || 180;
    const sessionId = this.getOrCreateTrackSessionId(track.id);
    this.currentTrackSessionId = null;
    this.currentTrackSessionTrackId = null;
    if (listened >= 1) {
      RatingAndStatsService.reportPlaybackEvent(track, listened, status, sessionId);
      if (status === 'completed') {
        TasteEngineService.recordPlaybackComplete(track);
        AutoplayService.recordEvent({
          track: track as AutoplayTrackMeta,
          eventType: this.currentTrackSource === 'autoplay' ? 'autoplay_complete' : 'complete',
          source: this.currentTrackSource,
          listenDurationSec: listened,
          totalDurationSec: totalDur
        });
      } else {
        TasteEngineService.recordPlaybackProgress(track, listened, totalDur);
        if (listened < 20 && listened < totalDur * 0.25) {
          AutoplayService.recordEvent({
            track: track as AutoplayTrackMeta,
            eventType: 'quick_skip',
            source: this.currentTrackSource,
            listenDurationSec: listened,
            totalDurationSec: totalDur
          });
        } else if (listened >= 30 || listened >= totalDur * 0.35) {
          AutoplayService.recordEvent({
            track: track as AutoplayTrackMeta,
            eventType: 'meaningful_listen',
            source: this.currentTrackSource,
            listenDurationSec: listened,
            totalDurationSec: totalDur
          });
        }
      }
    }
  }

  // Prebuffering for Gapless playback
  private static prebufferedTrackId: string | null = null;
  private static prebufferAudio: HTMLAudioElement | null = null;

  static peekNextTrack(): Track | null {
    if (this.priorityQueue.length > 0) {
      return this.priorityQueue[0];
    }
    if (this.queue.length > 0 && this.queueIndex + 1 < this.queue.length) {
      return this.queue[this.queueIndex + 1] || null;
    }
    if (this.repeatMode === 'all' && this.queue.length > 0) {
      return this.queue[0] || null;
    }
    if (AutoplayService.isEnabled() && this.autoplayQueue.length > 0) {
      return this.autoplayQueue[0].track;
    }
    return null;
  }

  private static checkPrebuffer(): void {
    if (!this.audio.duration) return;
    if (this.isDataSaver) {
      return;
    }
    const timeLeft = this.audio.duration - this.audio.currentTime;
    if (timeLeft > 8) return;

    const nextTrack = this.peekNextTrack();
    if (nextTrack && nextTrack.id !== this.prebufferedTrackId) {
      this.prebufferedTrackId = nextTrack.id;

      // Resolve only lightweight stream URL metadata (~2 KB JSON) instead of double-downloading audio bytes in a hidden element.
      // When Gapless is active without AutoMix, prewarm the idle deck itself (reused cleanly for playback).
      if (!nextTrack.streamUrl || nextTrack.streamUrl.startsWith('/api/search')) {
        PlaybackResolver.resolvePlayback(nextTrack).then(res => {
          if (res?.streamUrl) {
            nextTrack.streamUrl = res.streamUrl;
            nextTrack.playbackType = res.playbackType;
            nextTrack.actualMediaDuration = res.duration;
            if (this.isGapless && !this.isAutomix && !isNativeAndroid()) {
              this.prewarmDesktopNextDeck(res.streamUrl, 0, 1.0, true);
            }
          }
        }).catch(() => {});
      } else if (this.isGapless && !this.isAutomix && !isNativeAndroid()) {
        this.prewarmDesktopNextDeck(nextTrack.streamUrl, 0, 1.0, true);
      }
    }
  }

  /**
   * Pushes upcoming queue items into native ExoPlayer so screen-off playback never stops.
   */
  public static async syncNativeQueue(): Promise<void> {
    if (!isNativeAndroid() || this.isResolvingTrack) return;
    const syncGen = this.playGenerationId;
    try {
      const allTracksToSync: Track[] = [];
      // 1. Current track must ALWAYS be at index 0 so ExoPlayer keeps current playback uninterrupted!
      if (this.currentTrack) {
        allTracksToSync.push(this.currentTrack);
      }
      if (this.priorityQueue.length > 0) {
        for (const pt of this.priorityQueue.slice(0, 5)) {
          if (!allTracksToSync.some(t => t.id === pt.id)) {
            allTracksToSync.push(pt);
          }
        }
      }
      const qLen = this.queue.length;
      if (qLen > 0) {
        const remainingCount = this.repeatMode === 'all' ? Math.min(20, qLen) : Math.max(0, qLen - 1 - this.queueIndex);
        for (let i = 1; i <= Math.min(20, remainingCount); i++) {
          const idx = (this.queueIndex + i) % qLen;
          const tr = this.queue[idx];
          if (tr && !allTracksToSync.some(t => t.id === tr.id)) {
            allTracksToSync.push(tr);
          }
        }
      }
      if (AutoplayService.isEnabled() && this.repeatMode === 'off' && this.autoplayQueue.length > 0) {
        for (const autoItem of this.autoplayQueue.slice(0, 6)) {
          if (autoItem?.track && !allTracksToSync.some(t => t.id === autoItem.track.id)) {
            allTracksToSync.push(autoItem.track);
          }
        }
      }

      if (allTracksToSync.length === 0) return;

      const nativeItems: Array<{
        trackId: string;
        url: string;
        title: string;
        artist: string;
        album: string;
        artworkUrl: string;
      }> = [];

      for (const t of allTracksToSync) {
        let stream = t.streamUrl;
        if (!stream || stream.startsWith('/api/search')) {
          const title = encodeURIComponent(t.title || '');
          const artist = encodeURIComponent(t.artist || '');
          const durationParam = t.duration > 0 ? `&duration=${Math.round(t.duration)}` : '';
          stream = `/api/stream/resolve?title=${title}&artist=${artist}${durationParam}`;
        }
        nativeItems.push({
          trackId: t.id,
          url: resolveApiUrl(stream),
          title: t.title || 'Unknown Title',
          artist: t.artist || 'Unknown Artist',
          album: t.album || 'Lumen Hi-Fi',
          artworkUrl: t.artworkUrl ? resolveApiUrl(t.artworkUrl) : ''
        });
      }

      if (nativeItems.length > 0 && syncGen === this.playGenerationId && !this.isResolvingTrack) {
        await LumenAudio.setQueue({
          items: nativeItems,
          startIndex: 0,
          position: 0,
          autoPlay: false
        });
      }
    } catch (err) {
      console.warn('[AudioEngine] syncNativeQueue notice:', err);
    }
  }

  private static cancelActiveCrossfade(): void {
    this.isCrossfading = false;
    if (this.crossfadeTimer) {
      clearInterval(this.crossfadeTimer);
      this.crossfadeTimer = null;
    }
    if (this.crossfadeFinishTimer) {
      clearTimeout(this.crossfadeFinishTimer);
      this.crossfadeFinishTimer = null;
    }
  }

  private static consumeNextTrackForCrossfade(): { track: Track; source: 'user' | 'autoplay' } | null {
    if (this.priorityQueue.length > 0) {
      const nextTrack = this.priorityQueue.shift()!;
      return { track: nextTrack, source: 'user' };
    }
    if (this.queue.length > 0 && this.queueIndex + 1 < this.queue.length) {
      this.queueIndex += 1;
      const nextTrack = this.queue[this.queueIndex];
      return nextTrack ? { track: nextTrack, source: 'user' } : null;
    }
    if (this.repeatMode === 'all' && this.queue.length > 0) {
      this.queueIndex = 0;
      const nextTrack = this.queue[0];
      return nextTrack ? { track: nextTrack, source: 'user' } : null;
    }
    if (AutoplayService.isEnabled() && this.autoplayQueue.length > 0) {
      const nextAuto = this.autoplayQueue.shift()!;
      return { track: nextAuto.track, source: 'autoplay' };
    }
    return null;
  }

  private static checkCrossfade(currentTime: number, duration: number): void {
    if (isNativeAndroid()) return;
    // Intelligent AutoMix owns automatic end-of-track transitions when enabled
    if (this.isAutomix) return;
    if (this.crossfadeSeconds <= 0 || !duration || duration < 15 || this.isCrossfading) return;
    if (this.repeatMode === 'one' || this.sleepTimerMode === 'end_of_track') return;

    const timeLeft = duration - currentTime;
    if (timeLeft > this.crossfadeSeconds || timeLeft <= 0.35) return;

    const peeked = this.peekNextTrack();
    if (!peeked) return;

    // Ensure next track has a resolved playable stream URL before overlapping decks
    if (!peeked.streamUrl || peeked.streamUrl.startsWith('/api/search')) {
      return;
    }

    this.isCrossfading = true;
    const consumed = this.consumeNextTrackForCrossfade();
    if (!consumed) {
      this.isCrossfading = false;
      return;
    }

    const nextTrack = consumed.track;
    const fadeSec = Math.max(0.8, Math.min(this.crossfadeSeconds, timeLeft));
    const outgoingDeckId = this.activeDeck;
    const incomingDeckId: 'A' | 'B' = outgoingDeckId === 'A' ? 'B' : 'A';
    const outgoingAudio = outgoingDeckId === 'A' ? this.audioA : this.audioB;
    const incomingAudio = incomingDeckId === 'A' ? this.audioA : this.audioB;
    const outgoingGain = outgoingDeckId === 'A' ? this.gainA : this.gainB;
    const incomingGain = incomingDeckId === 'A' ? this.gainA : this.gainB;

    // Log completion for outgoing track before handing off UI state
    this.finishTrackTelemetry(this.currentTrack, 'completed');

    // Prepare incoming deck at 0 volume / gain
    const nextUrl = resolveApiUrl(nextTrack.streamUrl);
    if (incomingAudio.src !== nextUrl) {
      incomingAudio.src = nextUrl;
    }
    incomingAudio.currentTime = 0;

    if (this.ctx && outgoingGain && incomingGain) {
      if (this.ctx.state === 'suspended') {
        this.ctx.resume().catch(() => {});
      }
      const now = this.ctx.currentTime;
      if (this.masterGainNode) {
        this.masterGainNode.gain.cancelScheduledValues(now);
        this.masterGainNode.gain.setValueAtTime(1.0, now);
      }
      outgoingGain.gain.cancelScheduledValues(now);
      outgoingGain.gain.setValueAtTime(1.0, now);
      outgoingGain.gain.linearRampToValueAtTime(0.001, now + fadeSec);

      incomingGain.gain.cancelScheduledValues(now);
      incomingGain.gain.setValueAtTime(0.001, now);
      incomingGain.gain.linearRampToValueAtTime(1.0, now + fadeSec);
      incomingAudio.volume = this.userVolume;
    } else {
      // Pure HTML5 dual-deck volume crossfade fallback (equal-power curve)
      const baseVol = this.userVolume;
      incomingAudio.volume = 0.01;
      const startMs = Date.now();
      const durationMs = fadeSec * 1000;
      if (this.crossfadeTimer) clearInterval(this.crossfadeTimer);
      this.crossfadeTimer = setInterval(() => {
        const progress = Math.min(1, (Date.now() - startMs) / durationMs);
        const outVol = Math.cos(progress * Math.PI * 0.5) * baseVol;
        const inVol = Math.sin(progress * Math.PI * 0.5) * baseVol;
        try {
          outgoingAudio.volume = Math.max(0, Math.min(1, outVol));
          incomingAudio.volume = Math.max(0, Math.min(1, inVol));
        } catch (_) {}
        if (progress >= 1 && this.crossfadeTimer) {
          clearInterval(this.crossfadeTimer);
          this.crossfadeTimer = null;
        }
      }, 45);
    }

    // Switch active deck pointers and update UI immediately to incoming song
    this.activeDeck = incomingDeckId;
    this.audio = incomingAudio;
    this.currentTrack = nextTrack;
    this.currentTrackSource = consumed.source;
    this.currentTrackAccumulatedSeconds = 0;
    this.currentTrackLogged = false;
    this.lastPlayTime = Date.now();
    this.prebufferedTrackId = null;

    incomingAudio.play().then(() => {
      this.setupMediaSession(nextTrack);
      this.notifyTrackChange(nextTrack);
      this.notifyPlayStateChange(true);
      this.notifyQueueChange();
      this.saveQueueToStorage();
    }).catch((err) => {
      console.warn('[AudioEngine] Crossfade incoming deck play failed, falling back:', err);
      this.cancelActiveCrossfade();
      this.playTrack(nextTrack, undefined, consumed.source);
    });

    if (this.crossfadeFinishTimer) clearTimeout(this.crossfadeFinishTimer);
    this.crossfadeFinishTimer = setTimeout(() => {
      try {
        outgoingAudio.pause();
        outgoingAudio.currentTime = 0;
        outgoingAudio.volume = this.userVolume;
      } catch (_) {}
      if (this.ctx && outgoingGain && incomingGain) {
        const now = this.ctx.currentTime;
        outgoingGain.gain.cancelScheduledValues(now);
        outgoingGain.gain.setValueAtTime(0.0, now);
        incomingGain.gain.cancelScheduledValues(now);
        incomingGain.gain.setValueAtTime(1.0, now);
      }
      this.isCrossfading = false;
      this.crossfadeFinishTimer = null;
    }, Math.round(fadeSec * 1000) + 120);
  }

  // ==========================================
  // PLAY QUEUE MANAGEMENT (SPOTIFY GRADE)
  // ==========================================

  static playNext(track: Track | Track[]): void {
    const list = Array.isArray(track) ? track : [track];
    if (list.length === 0) return;

    if (!this.currentTrack) {
      const [first, ...rest] = list;
      this.playTrack(first);
      if (rest.length > 0) {
        this.priorityQueue.unshift(...rest);
      }
    } else {
      const incomingIds = new Set(list.map(t => t.id));
      this.priorityQueue = [...list, ...this.priorityQueue.filter(t => !incomingIds.has(t.id))];
    }
    this.notifyQueueChange();
  }

  static addToQueue(track: Track | Track[]): void {
    const list = Array.isArray(track) ? track : [track];
    if (list.length === 0) return;

    if (!this.currentTrack) {
      const [first, ...rest] = list;
      this.playTrack(first);
      if (rest.length > 0) {
        this.priorityQueue.push(...rest);
      }
    } else {
      this.priorityQueue.push(...list);
    }
    this.notifyQueueChange();
  }

  static addTracksToQueue(tracks: Track[], shuffle = false): void {
    if (!tracks || tracks.length === 0) return;
    const toAdd = [...tracks];
    if (shuffle) {
      for (let i = toAdd.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [toAdd[i], toAdd[j]] = [toAdd[j], toAdd[i]];
      }
    }
    this.addToQueue(toAdd);
  }

  static promoteToPriority(fromContextIndex: number): void {
    const actualIndex = this.queueIndex + 1 + fromContextIndex;
    if (actualIndex > this.queueIndex && actualIndex < this.queue.length) {
      const [track] = this.queue.splice(actualIndex, 1);
      if (track) {
        this.priorityQueue.unshift(track);
        this.notifyQueueChange();
      }
    }
  }

  static reorderPriorityQueue(fromIndex: number, toIndex: number): void {
    if (fromIndex < 0 || fromIndex >= this.priorityQueue.length || toIndex < 0 || toIndex >= this.priorityQueue.length) return;
    const [moved] = this.priorityQueue.splice(fromIndex, 1);
    this.priorityQueue.splice(toIndex, 0, moved);
    this.notifyQueueChange();
  }

  static reorderUpcomingContext(fromIndex: number, toIndex: number): void {
    const actualFrom = this.queueIndex + 1 + fromIndex;
    const actualTo = this.queueIndex + 1 + toIndex;
    if (
      actualFrom <= this.queueIndex || actualFrom >= this.queue.length ||
      actualTo <= this.queueIndex || actualTo >= this.queue.length
    ) return;
    const [moved] = this.queue.splice(actualFrom, 1);
    this.queue.splice(actualTo, 0, moved);
    this.notifyQueueChange();
  }

  static removeFromPriorityQueue(index: number): void {
    if (index >= 0 && index < this.priorityQueue.length) {
      this.priorityQueue.splice(index, 1);
      this.notifyQueueChange();
    }
  }

  static removeFromUpcomingContext(index: number): void {
    const actualIndex = this.queueIndex + 1 + index;
    if (actualIndex > this.queueIndex && actualIndex < this.queue.length) {
      this.queue.splice(actualIndex, 1);
      this.notifyQueueChange();
    }
  }

  static clearUpcomingQueue(): void {
    this.priorityQueue = [];
    this.autoplayQueue = [];
    this.queueGenerationId++;
    AutoplayService.cancelInFlight();
    if (this.queue.length > 0 && this.queueIndex >= 0) {
      this.queue = this.queue.slice(0, this.queueIndex + 1);
    }
    this.notifyQueueChange();
  }

  // ==========================================
  // PERSONALIZED AUTOPLAY QUEUE CONTROLS
  // ==========================================

  private static scheduleAutoplayRefill(seedTrack: Track, replaceUnplayed: boolean): void {
    if (!AutoplayService.isEnabled()) return;
    const gen = this.queueGenerationId;
    const activeUid = AutoplayService.getActiveUserId();
    const excludeTracks: Track[] = [
      seedTrack,
      ...this.priorityQueue,
      ...this.queue.slice(Math.max(0, this.queueIndex)),
      ...(replaceUnplayed ? [] : this.autoplayQueue.map(a => a.track))
    ];

    AutoplayService.generateAutoplayBatch({
      seedTrack: seedTrack as AutoplayTrackMeta,
      excludeTracks,
      queueGeneration: gen,
      limit: replaceUnplayed ? 10 : 8
    }).then(res => {
      // Discard stale refills if user switched tracks, cleared queue, disabled autoplay, or changed accounts!
      if (
        res.stale ||
        gen !== this.queueGenerationId ||
        res.userId !== AutoplayService.getActiveUserId() ||
        activeUid !== AutoplayService.getActiveUserId() ||
        !AutoplayService.isEnabled()
      ) {
        return;
      }

      // Merge against LATEST explicit queues so tracks manually added during refill ALWAYS keep their position!
      const liveExcluded = new Set<string>();
      if (this.currentTrack) liveExcluded.add(getCanonicalRecordingKey(this.currentTrack as AutoplayTrackMeta));
      for (const pt of this.priorityQueue) liveExcluded.add(getCanonicalRecordingKey(pt as AutoplayTrackMeta));
      for (const ct of this.queue.slice(Math.max(0, this.queueIndex))) {
        liveExcluded.add(getCanonicalRecordingKey(ct as AutoplayTrackMeta));
      }

      const fresh = res.items.filter(item => !liveExcluded.has(item.recordingKey));
      if (replaceUnplayed) {
        this.autoplayQueue = fresh;
      } else {
        const existingKeys = new Set(this.autoplayQueue.map(a => a.recordingKey));
        const appended = fresh.filter(item => !existingKeys.has(item.recordingKey));
        this.autoplayQueue = [...this.autoplayQueue, ...appended].slice(0, 16);
      }
      this.notifyQueueChange();
    }).catch(() => {});
  }

  static getAutoplayQueue(): AutoplayQueueItem[] {
    return [...this.autoplayQueue];
  }

  static isAutoplayEnabled(): boolean {
    return AutoplayService.isEnabled();
  }

  static setAutoplayEnabled(enabled: boolean): void {
    AutoplayService.setEnabled(enabled);
    if (!enabled) {
      this.autoplayQueue = [];
      this.queueGenerationId++;
    } else if (this.currentTrack && this.autoplayQueue.length === 0) {
      this.scheduleAutoplayRefill(this.currentTrack, true);
    }
    this.notifyQueueChange();
  }

  static removeFromAutoplayQueue(index: number): void {
    if (index >= 0 && index < this.autoplayQueue.length) {
      this.autoplayQueue.splice(index, 1);
      this.notifyQueueChange();
    }
  }

  static dismissAutoplayTrack(recordingKey: string, markNotInterested = true): void {
    const idx = this.autoplayQueue.findIndex(item => item.recordingKey === recordingKey);
    const removed = idx >= 0 ? this.autoplayQueue.splice(idx, 1)[0] : null;
    if (removed && markNotInterested) {
      AutoplayService.recordEvent({
        track: removed.track,
        eventType: 'dislike',
        source: 'autoplay'
      });
    }
    this.notifyQueueChange();
    if (this.currentTrack && this.autoplayQueue.length <= 2 && AutoplayService.isEnabled()) {
      this.scheduleAutoplayRefill(this.currentTrack, false);
    }
  }

  static setActiveUser(uid: string | null): void {
    AutoplayService.setActiveUser(uid);
    OfflineDownloadService.setActiveAccount(uid);
    this.autoplayQueue = [];
    this.queueGenerationId++;
    this.notifyQueueChange();
  }

  static getPriorityQueue(): Track[] {
    return [...this.priorityQueue];
  }

  static getUpcomingContextQueue(): Track[] {
    if (this.queueIndex < 0 || this.queueIndex >= this.queue.length - 1) return [];
    return this.queue.slice(this.queueIndex + 1);
  }

  static onQueueChange(callback: () => void): () => void {
    this.queueListeners.push(callback);
    return () => {
      this.queueListeners = this.queueListeners.filter(cb => cb !== callback);
    };
  }

  private static saveQueueTimer: any = null;

  private static compactTrackForStorage(t: Track): Track {
    return {
      id: t.id,
      title: t.title,
      artist: t.artist,
      album: t.album || '',
      duration: t.duration || 0,
      artworkUrl: t.artworkUrl || null,
      hasArtwork: Boolean(t.artworkUrl),
      streamUrl: t.streamUrl || ''
    } as Track;
  }

  public static saveQueueToStorage(): void {
    if (this.saveQueueTimer) clearTimeout(this.saveQueueTimer);
    this.saveQueueTimer = setTimeout(() => {
      this.saveQueueTimer = null;
      try {
        if (typeof localStorage === 'undefined') return;
        // Keep queue persistence compact & debounced to avoid Chromium LevelDB LocalStorage log bloat on rapid skips
        const start = Math.max(0, this.queueIndex - 5);
        const windowTracks = this.queue.slice(start, start + 35).map(t => this.compactTrackForStorage(t));
        const adjustedIdx = Math.max(0, this.queueIndex - start);
        localStorage.setItem('lumen_saved_queue', JSON.stringify(windowTracks));
        localStorage.setItem('lumen_saved_priority_queue', JSON.stringify(this.priorityQueue.slice(0, 20).map(t => this.compactTrackForStorage(t))));
        localStorage.setItem('lumen_saved_queue_index', String(adjustedIdx));
        if (this.currentTrack) {
          localStorage.setItem('lumen_saved_track', JSON.stringify(this.compactTrackForStorage(this.currentTrack)));
        }
      } catch (_) {}
    }, 800);
  }

  public static restoreSavedSession(): { track: Track | null; queue: Track[] } {
    this.init();
    try {
      if (typeof localStorage === 'undefined') return { track: null, queue: [] };
      const savedQueue = localStorage.getItem('lumen_saved_queue');
      const savedPriority = localStorage.getItem('lumen_saved_priority_queue');
      const savedIdx = localStorage.getItem('lumen_saved_queue_index');
      const savedTrack = localStorage.getItem('lumen_saved_track');
      const savedTime = localStorage.getItem('lumen_saved_playback_time');

      if (savedQueue) {
        this.queue = JSON.parse(savedQueue);
      }
      if (savedPriority) {
        this.priorityQueue = JSON.parse(savedPriority);
      }
      if (savedIdx) {
        this.queueIndex = Math.max(0, parseInt(savedIdx, 10) || 0);
      }

      let track: Track | null = null;
      if (savedTrack) {
        track = JSON.parse(savedTrack);
      } else if (this.queue.length > 0 && this.queue[this.queueIndex]) {
        track = this.queue[this.queueIndex];
      }

      if (track) {
        this.currentTrack = track;
        const targetSrc = track.streamUrl ? resolveApiUrl(track.streamUrl) : '';
        if (targetSrc && !isNativeAndroid()) {
          this.audio.src = targetSrc;
          this.audio.load();
        }
        if (savedTime) {
          const t = parseFloat(savedTime);
          if (!isNaN(t) && t > 0) {
            this.audio.currentTime = t;
          }
        }
        const canonicalCover = getVerifiedCanonicalCover(track.title, track.artist, track.album, 600);
    if (canonicalCover) {
      track.artworkUrl = canonicalCover;
    } else if (track.artworkUrl) {
      track.artworkUrl = resolveApiUrl(track.artworkUrl);
    }
    this.setupMediaSession(track);
    if ((!track.artworkUrl || isSuspectArtworkUrl(track.artworkUrl)) && track.title && track.title !== 'Unknown Title') {
      const expectedTrackId = track.id;
      fetchItunesCover(track.title, track.artist, track.album)
        .then((healed) => {
          if (healed && this.currentTrack && this.currentTrack.id === expectedTrackId && this.currentTrack.artworkUrl !== healed) {
            this.updateCurrentTrackArtwork(healed);
          }
        })
        .catch(() => {});
    }
        if (this.onTrackChangeCallback) {
          this.onTrackChangeCallback(track);
        }
      }
      this.notifyQueueChange();
      return { track, queue: this.queue };
    } catch (_) {
      return { track: null, queue: [] };
    }
  }

  private static notifyQueueChange(): void {
    this.saveQueueToStorage();
    this.queueListeners.forEach(cb => cb());

    // Debounced background sync to native ExoPlayer using unified [current, ...priorityQueue, ...upcomingContext]
    // Always uses autoPlay=false inside syncNativeQueue() so updating the queue NEVER resets or switches current playback!
    if (isNativeAndroid()) {
      if (this.nativeQueueSyncTimer) clearTimeout(this.nativeQueueSyncTimer);
      this.nativeQueueSyncTimer = setTimeout(() => {
        this.syncNativeQueue();
      }, 180);
    }
  }

  // ==========================================
  // TRANSITIONS & AUDIO TUNING SETTINGS
  // ==========================================

  static setCrossfade(seconds: number): void {
    this.crossfadeSeconds = Math.max(0, Math.min(12, Math.round(seconds)));
    savePersistedAudioSettings({ crossfadeSeconds: this.crossfadeSeconds });
  }

  static getCrossfade(): number {
    return this.crossfadeSeconds;
  }

  static setGapless(enabled: boolean): void {
    this.isGapless = enabled;
    savePersistedAudioSettings({ isGapless: enabled });
  }

  static getGapless(): boolean {
    return this.isGapless;
  }

  static setAutomix(enabled: boolean): void {
    this.isAutomix = enabled;
    savePersistedAudioSettings({ isAutomix: enabled });
  }

  static getAutomix(): boolean {
    return this.isAutomix;
  }

  static setAutomixStyle(style: TransitionStyle): void {
    this.automixStyle = style;
    savePersistedAudioSettings({ automixStyle: style });
  }

  static getAutomixStyle(): TransitionStyle {
    return this.automixStyle;
  }

  static setAutomixBeatMatch(enabled: boolean): void {
    this.automixBeatMatch = enabled;
    savePersistedAudioSettings({ automixBeatMatch: enabled });
  }

  static getAutomixBeatMatch(): boolean {
    return this.automixBeatMatch;
  }

  static setAutomixTempoAdjust(enabled: boolean): void {
    this.automixTempoAdjust = enabled;
    savePersistedAudioSettings({ automixTempoAdjust: enabled });
  }

  static getAutomixTempoAdjust(): boolean {
    return this.automixTempoAdjust;
  }

  static setAutomixCrossfadeFallback(enabled: boolean): void {
    this.automixCrossfadeFallback = enabled;
    savePersistedAudioSettings({ automixCrossfadeFallback: enabled });
  }

  static getAutomixCrossfadeFallback(): boolean {
    return this.automixCrossfadeFallback;
  }

  static setNormalisation(enabled: boolean): void {
    this.isNormalized = enabled;
    if (this.compressorNode) {
      this.compressorNode.ratio.value = enabled ? 1.6 : 1.0;
    }
    savePersistedAudioSettings({ isNormalized: enabled });
  }

  static getNormalisation(): boolean {
    return this.isNormalized;
  }

  static setStudioClarity(enabled: boolean): void {
    this.isStudioClarity = enabled;
    if (this.clarityFilters.length === 3) {
      const targetGains = enabled ? [2.0, 1.2, 1.8] : [0, 0, 0];
      const now = this.ctx?.currentTime ?? 0;
      this.clarityFilters.forEach((f, idx) => {
        try {
          if (this.ctx) {
            f.gain.cancelScheduledValues(now);
            f.gain.setTargetAtTime(targetGains[idx], now, 0.04);
          } else {
            f.gain.value = targetGains[idx];
          }
        } catch (_) {
          f.gain.value = targetGains[idx];
        }
      });
    }
    if (isNativeAndroid()) {
      LumenAudio.setStudioClarity({ enabled }).catch(() => {});
    }
    savePersistedAudioSettings({ isStudioClarity: enabled });
  }

  static getStudioClarity(): boolean {
    return this.isStudioClarity;
  }

  static setHiFiMode(enabled: boolean): void {
    this.isHiFiMode = enabled;
    savePersistedAudioSettings({ isHiFiMode: enabled });
  }

  static setDataSaver(enabled: boolean): void {
    this.isDataSaver = Boolean(enabled);
    savePersistedAudioSettings({ isDataSaver: Boolean(enabled) });
  }

  static getDataSaver(): boolean {
    return this.isDataSaver;
  }

  static getHiFiMode(): boolean {
    return this.isHiFiMode;
  }

  static isHiFiMasterActive(): boolean {
    return this.isHiFiMode;
  }

  static setAudioQuality(quality: AudioQualityProfile): void {
    this.audioQuality = quality;
    savePersistedAudioSettings({ audioQuality: quality });
  }

  static getAudioQuality(): AudioQualityProfile {
    return this.audioQuality;
  }

  static getEQPreset(): EQPresetName {
    return this.currentEqPreset;
  }

  static getEQGains(): number[] {
    return [...this.currentEqGains];
  }

  // ==========================================
  // SLEEP TIMER
  // ==========================================

  private static notifySleepTimerChange(): void {
    const snap = this.getSleepTimerState();
    this.sleepTimerListeners.forEach((cb) => {
      try { cb(snap); } catch (_) {}
    });
  }

  static onSleepTimerChange(callback: (state: { mode: 'off' | 'duration' | 'end_of_track'; endsAt: number | null }) => void): () => void {
    this.sleepTimerListeners.add(callback);
    callback(this.getSleepTimerState());
    return () => this.sleepTimerListeners.delete(callback);
  }

  static setSleepTimer(minutes: number | null): void {
    if (this.sleepTimerTimeout) {
      clearTimeout(this.sleepTimerTimeout);
      this.sleepTimerTimeout = null;
    }
    if (this.sleepTimerFadeTimeout) {
      clearTimeout(this.sleepTimerFadeTimeout);
      this.sleepTimerFadeTimeout = null;
    }

    if (minutes === null || minutes === 0) {
      this.sleepTimerMode = 'off';
      this.sleepTimerEndsAt = null;
      this.notifySleepTimerChange();
      return;
    }

    if (minutes === -1) {
      // End of song mode
      this.sleepTimerMode = 'end_of_track';
      this.sleepTimerEndsAt = null;
      this.notifySleepTimerChange();
      return;
    }

    this.sleepTimerMode = 'duration';
    const delayMs = Math.max(1000, Math.round(minutes * 60 * 1000));
    this.sleepTimerEndsAt = Date.now() + delayMs;
    this.notifySleepTimerChange();

    const fadeMs = Math.min(2500, Math.floor(delayMs * 0.25));
    const triggerDelay = Math.max(0, delayMs - fadeMs);

    this.sleepTimerTimeout = setTimeout(() => {
      this.sleepTimerTimeout = null;
      // Gentle fade out right before pausing
      if (!isNativeAndroid() && this.masterGainNode && this.ctx) {
        const now = this.ctx.currentTime;
        this.masterGainNode.gain.cancelScheduledValues(now);
        this.masterGainNode.gain.setValueAtTime(1.0, now);
        this.masterGainNode.gain.linearRampToValueAtTime(0.001, now + fadeMs / 1000);
      }
      this.sleepTimerFadeTimeout = setTimeout(() => {
        this.sleepTimerFadeTimeout = null;
        this.cancelActiveCrossfade();
        // Use unified pause() so BOTH native Android ExoPlayer AND Desktop HTML5 stop cleanly and notify UI!
        this.pause();
        // Immediately restore masterGainNode so the next manual play is never stuck muted!
        if (!isNativeAndroid() && this.masterGainNode && this.ctx) {
          const now = this.ctx.currentTime;
          this.masterGainNode.gain.cancelScheduledValues(now);
          this.masterGainNode.gain.setValueAtTime(1.0, now);
        }
        if (!isNativeAndroid() && this.audio) {
          this.audio.volume = this.userVolume;
        }
        this.sleepTimerMode = 'off';
        this.sleepTimerEndsAt = null;
        this.notifySleepTimerChange();
      }, fadeMs);
    }, triggerDelay);
  }

  static getSleepTimerState(): { mode: 'off' | 'duration' | 'end_of_track', endsAt: number | null } {
    return {
      mode: this.sleepTimerMode,
      endsAt: this.sleepTimerEndsAt
    };
  }

  // ==========================================
  // SHUFFLE & REPEAT
  // ==========================================

  static setShuffle(shuffle: boolean): void {
    this.isShuffle = shuffle;
  }

  static toggleShuffle(): boolean {
    this.isShuffle = !this.isShuffle;
    return this.isShuffle;
  }

  static toggleRepeat(): 'off' | 'all' | 'one' {
    if (this.repeatMode === 'off') this.repeatMode = 'all';
    else if (this.repeatMode === 'all') this.repeatMode = 'one';
    else this.repeatMode = 'off';
    if (isNativeAndroid()) {
      LumenAudio.setRepeatMode({ mode: this.repeatMode }).catch(() => {});
    }
    return this.repeatMode;
  }

  static setRepeatMode(mode: 'off' | 'all' | 'one'): void {
    this.repeatMode = mode;
    if (isNativeAndroid()) {
      LumenAudio.setRepeatMode({ mode: this.repeatMode }).catch(() => {});
    }
  }

  static getRepeatMode(): 'off' | 'all' | 'one' {
    return this.repeatMode;
  }

  static getQueue(): Track[] {
    return this.queue;
  }

  /**
   * Synchronizes the active context queue order (e.g. Pass the Aux Jam shuffle)
   * without restarting or interrupting the currently playing track.
   */
  static syncContextQueue(tracks: Track[], currentIndex = 0): void {
    if (!Array.isArray(tracks) || tracks.length === 0) return;
    this.queue = [...tracks];
    const activeId = this.currentTrack?.id;
    const foundIdx = activeId ? this.queue.findIndex((t) => t.id === activeId) : -1;
    this.queueIndex = foundIdx >= 0 ? foundIdx : Math.max(0, Math.min(currentIndex, this.queue.length - 1));
    this.notifyQueueChange();
  }

  static getCurrentTrack(): Track | null {
    return this.currentTrack;
  }

  // Equalizer Control
  static setEQGains(gains: number[], persist = true): void {
    const clamped = gains.slice(0, 10).map((g) => Math.max(-12, Math.min(12, Number(g) || 0)));
    while (clamped.length < 10) clamped.push(0);
    this.currentEqGains = clamped;
    if (this.eqFilters.length) {
      clamped.forEach((gain, index) => {
        if (this.eqFilters[index]) {
          this.eqFilters[index].gain.value = gain;
        }
      });
    }
    if (persist) {
      savePersistedAudioSettings({ eqGains: clamped });
    }
  }

  static setEQPreset(presetName: EQPresetName): number[] {
    const gains = EQ_PRESETS[presetName] || EQ_PRESETS.Flat;
    this.currentEqPreset = presetName;
    this.setEQGains(gains, false);
    savePersistedAudioSettings({ eqPreset: presetName, eqGains: [...gains] });
    return gains;
  }

  // Visualizer Data Access
  static getFrequencyData(array: Uint8Array): void {
    if (this.analyserNode) {
      this.analyserNode.getByteFrequencyData(array as any);
      let sum = 0;
      for (let i = 0; i < Math.min(array.length, 8); i++) sum += array[i];
      if (sum > 0) return;
    }

    // Real-time ExoPlayer PCM spectrum when playing on native Android
    if (this.nativeIsPlaying && Date.now() - this.nativeSpectrum.updatedAt < 450) {
      const { bass, mid, treble, left, right } = this.nativeSpectrum;
      for (let i = 0; i < array.length; i++) {
        if (i < 3) {
          array[i] = Math.min(255, Math.max(0, Math.round(i === 0 ? bass : left)));
        } else if (i < 8) {
          array[i] = Math.min(255, Math.max(0, Math.round(i < 6 ? mid : right)));
        } else {
          array[i] = Math.min(255, Math.max(0, Math.round(treble)));
        }
      }
      return;
    }

    // Smooth fallback rhythm pulse only if WebAudio/native PCM telemetry is temporarily idle
    const isPlayingAny = (this.audio && !this.audio.paused && this.audio.currentTime > 0) || this.nativeIsPlaying;
    if (isPlayingAny) {
      const t = (this.audio && this.audio.currentTime > 0)
        ? this.audio.currentTime
        : (this.nativeCurrentPositionSec > 0 ? this.nativeCurrentPositionSec : (Date.now() / 1000) % 10000);
      // Synthesize rhythmic kick and bass pulse (~120bpm cadence: 0.5s period)
      const beatProgress = (t % 0.5) / 0.5;
      const kickEnvelope = Math.pow(Math.max(0, 1 - beatProgress * 3.0), 2.5); // sharp kick attack + exponential decay
      const snarePhase = (t + 0.25) % 0.5;
      const snareEnvelope = snarePhase < 0.12 ? Math.pow(1 - (snarePhase / 0.12), 2) * 0.7 : 0.15;
      const bassEnergy = 130 + kickEnvelope * 125;

      for (let i = 0; i < array.length; i++) {
        if (i < 4) {
          // Sub-bass & Bass bins
          array[i] = Math.min(255, Math.floor(bassEnergy + Math.sin(t * 14 + i) * 15));
        } else if (i < 12) {
          // Mid-range & Vocals
          array[i] = Math.min(255, Math.floor(80 + snareEnvelope * 100 + Math.sin(t * 9 + i * 2) * 25));
        } else {
          // Treble & High-hats
          const hihat = (t % 0.25 < 0.06) ? 70 : 20;
          array[i] = Math.min(255, Math.floor(50 + hihat + Math.random() * 35));
        }
      }
    } else {
      array.fill(0);
    }
  }

  static getTimeDomainData(array: Uint8Array): void {
    if (this.analyserNode) {
      this.analyserNode.getByteTimeDomainData(array as any);
    }
  }

  static getCurrentTime(): number {
    return this.nativeCurrentPositionSec || (this.audio && this.audio.currentTime) || 0;
  }

  static getDuration(): number {
    return this.nativeDurationSec || (this.audio && this.audio.duration) || this.currentTrack?.actualMediaDuration || this.currentTrack?.duration || 0;
  }

  // Callbacks
  static onTimeUpdate(callback: (time: number, duration: number) => void): () => void {
    this.onTimeUpdateCallback = callback;
    this.timeUpdateListeners.add(callback);
    return () => {
      this.timeUpdateListeners.delete(callback);
      if (this.onTimeUpdateCallback === callback) {
        this.onTimeUpdateCallback = null;
      }
    };
  }

  static onTrackChange(callback: (track: Track | null) => void): () => void {
    this.onTrackChangeCallback = callback;
    this.trackChangeListeners.add(callback);
    return () => {
      this.trackChangeListeners.delete(callback);
      if (this.onTrackChangeCallback === callback) {
        this.onTrackChangeCallback = null;
      }
    };
  }

  static onPlayStateChange(callback: (isPlaying: boolean) => void): () => void {
    this.onPlayStateChangeCallback = callback;
    this.playStateListeners.add(callback);
    return () => {
      this.playStateListeners.delete(callback);
      if (this.onPlayStateChangeCallback === callback) {
        this.onPlayStateChangeCallback = null;
      }
    };
  }

  // MediaSession API
  private static setupMediaSession(track: Track): void {
    if (!('mediaSession' in navigator)) return;

    navigator.mediaSession.metadata = new MediaMetadata({
      title: track.title,
      artist: track.artist,
      album: track.album || 'LUMEN Hi-Fi',
      artwork: track.artworkUrl ? [
        { src: track.artworkUrl, sizes: '512x512', type: 'image/jpeg' },
        { src: track.artworkUrl, sizes: '1024x1024', type: 'image/jpeg' }
      ] : []
    });

    navigator.mediaSession.setActionHandler('play', () => this.togglePlay());
    navigator.mediaSession.setActionHandler('pause', () => this.togglePlay());
    navigator.mediaSession.setActionHandler('previoustrack', () => this.prev());
    navigator.mediaSession.setActionHandler('nexttrack', () => this.next());
    navigator.mediaSession.setActionHandler('seekto', (details) => {
      if (details.seekTime !== undefined) this.seek(details.seekTime);
    });
  }

  private static updateMediaSessionState(): void {
    if (!('mediaSession' in navigator)) return;
    const isPlaying = this.audio && !this.audio.paused;
    navigator.mediaSession.playbackState = isPlaying ? 'playing' : 'paused';
    try {
      if (this.audio && this.audio.duration && !isNaN(this.audio.duration) && isFinite(this.audio.duration)) {
        navigator.mediaSession.setPositionState({
          duration: Math.max(0, this.audio.duration),
          playbackRate: this.audio.playbackRate || 1.0,
          position: Math.min(Math.max(0, this.audio.currentTime || 0), this.audio.duration)
        });
      }
    } catch (_) {}
  }

  // ==========================================
  // LUMEN AUTOMIX ENGINE INTEGRATION
  // ==========================================
  private static activeAutoMixProgressTimer: ReturnType<typeof setInterval> | null = null;
  private static activeAutoMixCleanup: (() => void) | null = null;

  static isShuffleEnabled(): boolean {
    return this.isShuffle;
  }

  static hasWebAudioGraph(): boolean {
    return Boolean(this.ctx && this.gainA && this.gainB && this.mixEqA && this.mixEqB);
  }

  static getActivePositionAndDuration(): { positionSec: number; durationSec: number } {
    if (isNativeAndroid()) {
      return {
        positionSec: this.nativeCurrentPositionSec || 0,
        durationSec:
          this.nativeDurationSec ||
          this.currentTrack?.actualMediaDuration ||
          this.currentTrack?.duration ||
          0
      };
    }
    return {
      positionSec: this.audio?.currentTime || 0,
      durationSec:
        (this.audio?.duration && !isNaN(this.audio.duration) ? this.audio.duration : 0) ||
        this.currentTrack?.actualMediaDuration ||
        this.currentTrack?.duration ||
        0
    };
  }

  static async resolveTrackStreamForAutoMix(track: Track, forceFresh = false): Promise<ResolvedPlayback | null> {
    if (!track) return null;
    const isLocalUrl =
      Boolean(track.streamUrl) &&
      (track.streamUrl!.startsWith('blob:') ||
        track.streamUrl!.startsWith('file://') ||
        track.streamUrl!.startsWith('http://127.0.0.1:3847') ||
        track.streamUrl!.startsWith('http://localhost:3847'));
    if (
      !forceFresh &&
      track.streamUrl &&
      !track.streamUrl.startsWith('/api/search') &&
      !track.streamUrl.includes('apple.com')
    ) {
      return {
        streamUrl: track.streamUrl,
        duration: track.actualMediaDuration || track.duration || 180,
        playbackType: track.playbackType || 'full-stream',
        isExplicitPreview: Boolean(track.isExplicitPreview),
        providerName: 'Cached'
      };
    }
    if (forceFresh && isLocalUrl) {
      return {
        streamUrl: track.streamUrl!,
        duration: track.actualMediaDuration || track.duration || 180,
        playbackType: track.playbackType || 'local',
        isExplicitPreview: false,
        providerName: 'Local'
      };
    }
    try {
      const cleanTrack: Track = forceFresh ? { ...track, streamUrl: '' } : track;
      const res = await PlaybackResolver.resolvePlayback(cleanTrack);
      if (res?.streamUrl) {
        let finalUrl = res.streamUrl;
        if (!track.isExplicitPreview && finalUrl.includes('apple.com')) {
          const t = encodeURIComponent(track.title || '');
          const a = encodeURIComponent(track.artist || '');
          const d = track.duration > 0 ? `&duration=${Math.round(track.duration)}` : '';
          finalUrl = ApiClient.resolveUrl(`/api/stream/resolve?title=${t}&artist=${a}${d}`);
        }
        track.streamUrl = finalUrl;
        track.playbackType = res.playbackType;
        track.actualMediaDuration = res.duration;
        return { ...res, streamUrl: finalUrl };
      }
    } catch {
      // Fallback safely
    }
    return null;
  }

  /**
   * Returns contiguous downsampled mono PCM from the live Web Audio ring tap for expectedTrackId,
   * anchored strictly to the exact track timestamp captureEndPosSec (0 extra network bytes).
   */
  static getContiguousLiveAudioCapture(expectedTrackId: string): {
    samples: Float32Array;
    sampleRate: number;
    captureEndPosSec: number;
  } | null {
    if (
      isNativeAndroid() ||
      this.liveRingTrackId !== expectedTrackId ||
      this.liveRingCount < this.liveRingRate * 4.2
    ) {
      return null;
    }
    const len = this.liveRingCount;
    const cap = this.liveRingBuf.length;
    const out = new Float32Array(len);
    const startIdx = (this.liveRingWritePos - len + cap) % cap;
    if (startIdx + len <= cap) {
      out.set(this.liveRingBuf.subarray(startIdx, startIdx + len), 0);
    } else {
      const firstPart = cap - startIdx;
      out.set(this.liveRingBuf.subarray(startIdx, cap), 0);
      out.set(this.liveRingBuf.subarray(0, len - firstPart), firstPart);
    }
    return {
      samples: out,
      sampleRate: this.liveRingRate,
      captureEndPosSec: this.liveRingLastTrackPosSec || this.audio.currentTime || 0
    };
  }

  static sampleLiveTimeDomainBuffer(samplesTarget = 4096): Promise<{ samples: Float32Array; sampleRate: number } | null> {
    if (!this.analyserNode || !this.ctx || isNativeAndroid()) {
      return Promise.resolve(null);
    }
    return new Promise((resolve) => {
      const sampleRate = this.ctx!.sampleRate || 44100;
      const chunkLen = this.analyserNode!.fftSize;
      const floatBuf = new Float32Array(chunkLen);
      const collected = new Float32Array(samplesTarget);
      let written = 0;

      const timer = setInterval(() => {
        if (!this.analyserNode || written >= samplesTarget) {
          clearInterval(timer);
          resolve(written >= 1024 ? { samples: collected.subarray(0, written), sampleRate } : null);
          return;
        }
        try {
          if (typeof this.analyserNode.getFloatTimeDomainData === 'function') {
            this.analyserNode.getFloatTimeDomainData(floatBuf);
          } else {
            const u8 = new Uint8Array(chunkLen);
            this.analyserNode.getByteTimeDomainData(u8);
            for (let i = 0; i < chunkLen; i++) floatBuf[i] = (u8[i] - 128) / 128;
          }
          const take = Math.min(chunkLen, samplesTarget - written);
          collected.set(floatBuf.subarray(0, take), written);
          written += take;
        } catch {
          clearInterval(timer);
          resolve(null);
        }
      }, 22);

      setTimeout(() => {
        clearInterval(timer);
        resolve(written >= 1024 ? { samples: collected.subarray(0, written), sampleRate } : null);
      }, 520);
    });
  }

  /**
   * Advances queue state cleanly once when committing to the incoming track,
   * supporting Priority Queue, Shuffle/Normal Context Queue, Repeat All, and Autoplay.
   */
  static commitAutoMixQueueAdvance(expectedTrackId: string): { track: Track; source: 'user' | 'autoplay' } | null {
    if (this.priorityQueue.length > 0 && this.priorityQueue[0].id === expectedTrackId) {
      const nextTrack = this.priorityQueue.shift()!;
      return { track: nextTrack, source: 'user' };
    }
    if (this.queue.length > 0) {
      const nextIdx = this.queueIndex + 1;
      if (nextIdx < this.queue.length && this.queue[nextIdx]?.id === expectedTrackId) {
        this.queueIndex = nextIdx;
        return { track: this.queue[nextIdx], source: 'user' };
      }
      if (this.isShuffle) {
        const idx = this.queue.findIndex((t, i) => i !== this.queueIndex && t.id === expectedTrackId);
        if (idx !== -1) {
          this.queueIndex = idx;
          return { track: this.queue[idx], source: 'user' };
        }
      }
      if (this.repeatMode === 'all' && this.queue[0]?.id === expectedTrackId) {
        this.queueIndex = 0;
        return { track: this.queue[0], source: 'user' };
      }
    }
    if (AutoplayService.isEnabled() && this.autoplayQueue.length > 0 && this.autoplayQueue[0].track.id === expectedTrackId) {
      const nextAuto = this.autoplayQueue.shift()!;
      return { track: nextAuto.track, source: 'autoplay' };
    }
    // Generic fallback search if expected track sits in queue index
    const anyIdx = this.queue.findIndex((t) => t.id === expectedTrackId);
    if (anyIdx !== -1) {
      this.queueIndex = anyIdx;
      return { track: this.queue[anyIdx], source: 'user' };
    }
    return null;
  }

  static cancelDesktopAutoMixTransition(): void {
    if (this.activeDjWorkletSession) {
      try {
        this.activeDjWorkletSession.cancel();
      } catch {
        // ignore
      }
      this.activeDjWorkletSession = null;
    }
    if (this.activeAutoMixProgressTimer) {
      clearInterval(this.activeAutoMixProgressTimer);
      this.activeAutoMixProgressTimer = null;
    }
    if (this.activeAutoMixCleanup) {
      try {
        this.activeAutoMixCleanup();
      } catch {
        // ignore
      }
      this.activeAutoMixCleanup = null;
    }
    this.cancelActiveCrossfade();
  }

  /**
   * Pre-buffers and pre-seeks the idle HTML5 Audio deck ahead of an upcoming beat-locked transition
   * so clicking Mix Next or triggering Automatic AutoMix starts with near-zero buffering latency.
   * Reuses AudioStreamBufferCache blob URL when present (0.0 MB duplicate network download).
   */
  static prewarmDesktopNextDeck(
    resolvedUrl: string,
    entrySec = 0,
    tempoRatio = 1.0,
    preservePitch = true,
    trackId?: string
  ): void {
    if (isNativeAndroid() || !resolvedUrl) return;
    this.init();
    const incomingDeckId: 'A' | 'B' = this.activeDeck === 'A' ? 'B' : 'A';
    const incomingAudio = incomingDeckId === 'A' ? this.audioA : this.audioB;
    const cachedBlobUrl = trackId ? AudioStreamBufferCache.getReusablePlaybackUrl(trackId) : null;
    const fullUrl = cachedBlobUrl || resolveApiUrl(resolvedUrl);

    const applyPrewarmSeek = () => {
      if (entrySec <= 0) return;
      try {
        const dur = incomingAudio.duration;
        const safeTarget = Number.isFinite(dur) && dur > 2 ? Math.min(entrySec, dur - 1) : entrySec;
        if (Math.abs((incomingAudio.currentTime || 0) - safeTarget) > 0.35) {
          incomingAudio.currentTime = safeTarget;
        }
      } catch {
        // Ignore until metadata loads
      }
    };

    if (incomingAudio.src !== fullUrl) {
      incomingAudio.src = fullUrl;
      if (entrySec > 0) {
        incomingAudio.addEventListener('loadedmetadata', applyPrewarmSeek, { once: true });
      }
      try { incomingAudio.load(); } catch (_) {}
    } else if (entrySec > 0) {
      if (incomingAudio.readyState >= 1) {
        applyPrewarmSeek();
      } else {
        incomingAudio.addEventListener('loadedmetadata', applyPrewarmSeek, { once: true });
      }
    }
    incomingAudio.preload = 'auto';
    incomingAudio.playbackRate = preservePitch ? tempoRatio : 1.0;
    incomingAudio.defaultPlaybackRate = 1.0;
    (incomingAudio as any).preservesPitch = preservePitch;
    (incomingAudio as any).mozPreservesPitch = preservePitch;
    (incomingAudio as any).webkitPreservesPitch = preservePitch;
    applyPrewarmSeek();
  }

  /**
   * Executes a sample-accurate Web Audio dual-deck transition on Desktop:
   * - Uses LumenDjTransitionWorkletEngine (< 1 ms PCM beat lock, dual-deck WSOLA pitch-preserving
   *   tempo ramp up to +-12%, 3-band LR4 bass swap + vocal carve, swept HPF, dub echo, outro looping)
   *   whenever both tracks have decoded buffers in AudioStreamBufferCache.
   * - Automatically falls back to Web Audio HTML5 dual-deck curves when running in Data Saver
   *   or when decoded PCM is unavailable.
   */
  static async executeDesktopAutoMixTransition(params: {
    incomingTrack: Track;
    resolvedUrl: string;
    plan: AutoMixPlan;
    scheduleDelaySec?: number;
    outgoingLoopRegion?: { startSec: number; endSec: number } | null;
    onProgress: (progress: number) => void;
    onMetadataHandoff: (incoming: Track) => void;
    onComplete: () => void;
    onCancelOrError: (reason?: string) => void;
    onExecutionMetrics?: (metrics: {
      scheduledStartMs: number;
      actualStartMs: number;
      timingErrorMs: number;
      bufferStatus: string;
    }) => void;
  }): Promise<void> {
    this.init();
    this.setupAudioContext();
    this.cancelDesktopAutoMixTransition();

    const { incomingTrack, resolvedUrl, plan, scheduleDelaySec = 0.03, outgoingLoopRegion, onProgress, onMetadataHandoff, onComplete, onCancelOrError, onExecutionMetrics } = params;
    const gen = this.playGenerationId;

    const outgoingDeckId = this.activeDeck;
    const incomingDeckId: 'A' | 'B' = outgoingDeckId === 'A' ? 'B' : 'A';
    const outgoingAudio = outgoingDeckId === 'A' ? this.audioA : this.audioB;
    const incomingAudio = incomingDeckId === 'A' ? this.audioA : this.audioB;
    const outgoingGain = outgoingDeckId === 'A' ? this.gainA : this.gainB;
    const incomingGain = incomingDeckId === 'A' ? this.gainA : this.gainB;
    const outgoingMixEq = outgoingDeckId === 'A' ? this.mixEqA : this.mixEqB;
    const incomingMixEq = incomingDeckId === 'A' ? this.mixEqA : this.mixEqB;
    const outgoingMixHpf = outgoingDeckId === 'A' ? this.mixHpfA : this.mixHpfB;
    const incomingMixHpf = incomingDeckId === 'A' ? this.mixHpfA : this.mixHpfB;
    const outgoingEchoSend = outgoingDeckId === 'A' ? this.mixEchoSendA : this.mixEchoSendB;
    const incomingEchoSend = incomingDeckId === 'A' ? this.mixEchoSendA : this.mixEchoSendB;

    // Reuse cached blob: URL if AudioStreamBufferCache already fetched this track (0.0 MB duplicate download!)
    const cachedBlobUrl = AudioStreamBufferCache.getReusablePlaybackUrl(incomingTrack.id);
    const fullIncomingUrl = cachedBlobUrl || resolveApiUrl(resolvedUrl);
    if (incomingAudio.src !== fullIncomingUrl) {
      incomingAudio.src = fullIncomingUrl;
      try { incomingAudio.load(); } catch (_) {}
    } else if (incomingAudio.readyState === 0) {
      try { incomingAudio.load(); } catch (_) {}
    }
    incomingAudio.preload = 'auto';
    incomingAudio.playbackRate = plan.preservePitch ? plan.tempoRatio : 1.0;
    incomingAudio.defaultPlaybackRate = 1.0;
    (incomingAudio as any).preservesPitch = plan.preservePitch;
    (incomingAudio as any).mozPreservesPitch = plan.preservePitch;
    (incomingAudio as any).webkitPreservesPitch = plan.preservePitch;

    // =========================================================================
    // PATH A: SAMPLE-ACCURATE DJ AUDIOWORKLET ENGINE (< 1ms PCM BEAT LOCK)
    // =========================================================================
    const canTryWorklet =
      plan.strategy !== 'smooth-crossfade' &&
      plan.strategy !== 'gapless' &&
      Boolean(this.ctx && outgoingGain && incomingGain && this.clarityFilters[0]) &&
      LumenDjTransitionWorkletEngine.isSupported() &&
      Boolean(this.currentTrack);

    if (canTryWorklet && this.ctx && outgoingGain && incomingGain && this.currentTrack) {
      const [outBuf, inBuf] = await Promise.all([
        AudioStreamBufferCache.decodeCachedAudio(this.currentTrack.id, this.ctx),
        AudioStreamBufferCache.decodeCachedAudio(incomingTrack.id, this.ctx)
      ]);

      if (outBuf && inBuf && gen === this.playGenerationId) {
        if (this.ctx.state === 'suspended') {
          await this.ctx.resume().catch(() => {});
        }

        const startOffset = Math.max(0.02, Math.min(0.45, scheduleDelaySec));
        const scheduledStartMs = Date.now() + Math.round(startOffset * 1000);
        if (startOffset > 0.04) {
          await new Promise((res) => setTimeout(res, Math.round(startOffset * 1000)));
        }
        if (gen !== this.playGenerationId) {
          onCancelOrError('Transition cancelled');
          return;
        }

        let cancelled = false;
        let handedOffMetadata = false;
        let audioHandedOff = false;
        const exactOutStartSec = Math.max(0, outgoingAudio.currentTime || 0);
        this.isCrossfading = true;

        const commitMetadataOnce = () => {
          if (handedOffMetadata) return;
          handedOffMetadata = true;
          this.finishTrackTelemetry(this.currentTrack, 'completed');
          const committed = this.commitAutoMixQueueAdvance(incomingTrack.id);
          this.activeDeck = incomingDeckId;
          this.audio = incomingAudio;
          const promotedTrack = committed?.track || incomingTrack;
          this.currentTrack = promotedTrack.streamUrl
            ? promotedTrack
            : { ...promotedTrack, streamUrl: resolvedUrl };
          this.currentTrackSource = committed?.source || 'user';
          this.currentTrackAccumulatedSeconds = 0;
          this.currentTrackLogged = false;
          this.lastPlayTime = Date.now();
          this.prebufferedTrackId = null;

          this.setupMediaSession(this.currentTrack);
          this.notifyTrackChange(this.currentTrack);
          this.notifyPlayStateChange(true);
          this.notifyQueueChange();
          this.saveQueueToStorage();
          onMetadataHandoff(this.currentTrack);
        };

        const session = await LumenDjTransitionWorkletEngine.startTransition({
          ctx: this.ctx,
          destinationNode: this.clarityFilters[0],
          outgoingBuffer: outBuf,
          incomingBuffer: inBuf,
          outgoingStartSec: exactOutStartSec,
          incomingEntrySec: Math.max(0, plan.incomingEntrySec || 0),
          plan,
          userVolume: this.userVolume,
          onProgress: (p) => {
            if (cancelled || gen !== this.playGenerationId) return;
            onProgress(p);
            if (!handedOffMetadata && p >= 0.45) {
              commitMetadataOnce();
            }
          },
          onReadyToHandoffAudio: (exactIncomingTrackSec) => {
            if (cancelled || audioHandedOff || gen !== this.playGenerationId) return;
            audioHandedOff = true;
            try {
              incomingAudio.playbackRate = 1.0;
              incomingAudio.volume = this.userVolume;
              if (Math.abs((incomingAudio.currentTime || 0) - exactIncomingTrackSec) > 0.08) {
                incomingAudio.currentTime = Math.max(0, exactIncomingTrackSec);
              }
              if (this.ctx && incomingGain) {
                const now = this.ctx.currentTime;
                incomingGain.gain.cancelScheduledValues(now);
                incomingGain.gain.setValueAtTime(0.0, now);
                incomingGain.gain.linearRampToValueAtTime(1.0, now + 0.045);
              }
              incomingAudio.play().catch(() => {});
            } catch {}
          },
          onComplete: (finalIncomingTrackSec) => {
            if (cancelled || gen !== this.playGenerationId) return;
            commitMetadataOnce();
            if (!audioHandedOff) {
              audioHandedOff = true;
              try {
                incomingAudio.playbackRate = 1.0;
                incomingAudio.volume = this.userVolume;
                incomingAudio.currentTime = Math.max(0, finalIncomingTrackSec);
                incomingAudio.play().catch(() => {});
              } catch {}
            }
            try {
              outgoingAudio.pause();
              outgoingAudio.currentTime = 0;
              outgoingAudio.playbackRate = 1.0;
              outgoingAudio.volume = this.userVolume;
              incomingAudio.playbackRate = 1.0;
            } catch {}
            if (this.ctx && outgoingGain && incomingGain) {
              const now = this.ctx.currentTime;
              outgoingGain.gain.cancelScheduledValues(now);
              outgoingGain.gain.setValueAtTime(0.0, now);
              incomingGain.gain.cancelScheduledValues(now);
              incomingGain.gain.setValueAtTime(1.0, now);
            }
            this.activeDjWorkletSession = null;
            this.activeAutoMixCleanup = null;
            this.isCrossfading = false;
            onComplete();
          },
          onError: (errMsg) => {
            if (cancelled) return;
            this.cancelDesktopAutoMixTransition();
            onCancelOrError(errMsg);
          }
        });

        if (session) {
          this.activeDjWorkletSession = session;
          const actualStartMs = Date.now();
          onExecutionMetrics?.({
            scheduledStartMs,
            actualStartMs,
            timingErrorMs: actualStartMs - scheduledStartMs,
            bufferStatus: session.engineLabel || 'DJ AudioWorklet (<1ms PCM Lock)'
          });

          // Click-free 35ms handoff from outgoing <audio> into the Worklet
          const now = this.ctx.currentTime;
          outgoingGain.gain.cancelScheduledValues(now);
          outgoingGain.gain.setValueAtTime(1.0, now);
          outgoingGain.gain.linearRampToValueAtTime(0.0, now + 0.035);
          incomingGain.gain.cancelScheduledValues(now);
          incomingGain.gain.setValueAtTime(0.0, now);

          // Pause outgoing <audio> right after the 35ms handoff so it uses 0 CPU
          const pauseOutTimer = setTimeout(() => {
            if (!cancelled && gen === this.playGenerationId) {
              try { outgoingAudio.pause(); } catch {}
            }
          }, 55);

          // Pre-seek incoming <audio> to exact expected end position so exit handoff is instant
          try {
            incomingAudio.playbackRate = 1.0;
            incomingAudio.currentTime = Math.max(0, session.getExpectedIncomingEndSec());
          } catch {}

          this.activeAutoMixCleanup = () => {
            cancelled = true;
            clearTimeout(pauseOutTimer);
            if (this.activeDjWorkletSession === session) {
              session.cancel();
              this.activeDjWorkletSession = null;
            }
            if (this.ctx && outgoingGain && incomingGain) {
              const t = this.ctx.currentTime;
              outgoingGain.gain.cancelScheduledValues(t);
              incomingGain.gain.cancelScheduledValues(t);
              outgoingGain.gain.setValueAtTime(this.activeDeck === outgoingDeckId ? 1.0 : 0.0, t);
              incomingGain.gain.setValueAtTime(this.activeDeck === incomingDeckId ? 1.0 : 0.0, t);
            }
          };

          return;
        }
      }
    }

    // =========================================================================
    // PATH B: WEB AUDIO HTML5 DUAL-DECK FALLBACK (Data Saver / Uncached Streams)
    // =========================================================================

    // Only seek if not already pre-warmed near target entry cue (prevents 0.5s re-buffer hitch!)
    const targetEntrySec = Math.max(0, plan.incomingEntrySec || 0);
    if (Math.abs((incomingAudio.currentTime || 0) - targetEntrySec) > 0.45) {
      try {
        incomingAudio.currentTime = targetEntrySec;
      } catch {
        // Wait for metadata before seeking
      }
    }

    // Wait briefly ONLY if incoming deck isn't already buffered & ready
    if (incomingAudio.readyState < 3) {
      await new Promise<void>((resolve) => {
        let settled = false;
        const done = () => {
          if (settled) return;
          settled = true;
          incomingAudio.removeEventListener('canplay', done);
          incomingAudio.removeEventListener('loadeddata', done);
          if (targetEntrySec > 0 && Math.abs((incomingAudio.currentTime || 0) - targetEntrySec) > 0.5) {
            try { incomingAudio.currentTime = targetEntrySec; } catch (_) {}
          }
          resolve();
        };
        incomingAudio.addEventListener('canplay', done);
        incomingAudio.addEventListener('loadeddata', done);
        setTimeout(done, 1800);
      });
    }

    if (gen !== this.playGenerationId) {
      onCancelOrError('Superseded by newer track action');
      return;
    }

    const fadeSec = Math.max(0.8, plan.durationSec);
    const gainLinearTrim = Math.min(1.18, Math.max(0.56, Math.pow(10, plan.gainCompensationDb / 20)));
    let cancelled = false;
    let handedOffMetadata = false;

    this.isCrossfading = true;

    this.activeAutoMixCleanup = () => {
      cancelled = true;
      try {
        incomingAudio.playbackRate = 1.0;
      } catch (_) {}
      if (this.ctx && outgoingGain && incomingGain) {
        const now = this.ctx.currentTime;
        outgoingGain.gain.cancelScheduledValues(now);
        incomingGain.gain.cancelScheduledValues(now);
        outgoingGain.gain.setValueAtTime(this.activeDeck === outgoingDeckId ? 1.0 : 0.0, now);
        incomingGain.gain.setValueAtTime(this.activeDeck === incomingDeckId ? 1.0 : 0.0, now);
        if (outgoingMixEq && incomingMixEq) {
          outgoingMixEq.gain.cancelScheduledValues(now);
          incomingMixEq.gain.cancelScheduledValues(now);
          outgoingMixEq.gain.setValueAtTime(0, now);
          incomingMixEq.gain.setValueAtTime(0, now);
        }
        if (outgoingMixHpf && incomingMixHpf) {
          outgoingMixHpf.frequency.cancelScheduledValues(now);
          incomingMixHpf.frequency.cancelScheduledValues(now);
          outgoingMixHpf.frequency.setValueAtTime(20, now);
          incomingMixHpf.frequency.setValueAtTime(20, now);
        }
        if (outgoingEchoSend && incomingEchoSend) {
          outgoingEchoSend.gain.cancelScheduledValues(now);
          incomingEchoSend.gain.cancelScheduledValues(now);
          outgoingEchoSend.gain.setValueAtTime(0, now);
          incomingEchoSend.gain.setValueAtTime(0, now);
        }
      }
    };

    const bufferStatusLabel =
      incomingAudio.readyState >= 4
        ? 'HAVE_ENOUGH_DATA (Pre-buffered)'
        : incomingAudio.readyState >= 3
          ? 'HAVE_FUTURE_DATA (Ready)'
          : `readyState=${incomingAudio.readyState}`;

    const startOffset = Math.max(0.02, Math.min(0.45, scheduleDelaySec));

    if (this.ctx && outgoingGain && incomingGain) {
      if (this.ctx.state === 'suspended') {
        await this.ctx.resume().catch(() => {});
      }
      incomingGain.gain.cancelScheduledValues(this.ctx.currentTime);
      incomingGain.gain.setValueAtTime(0, this.ctx.currentTime);
      incomingAudio.volume = this.userVolume;
    } else {
      incomingAudio.volume = 0;
    }

    const scheduledStartMs = Date.now() + Math.round(startOffset * 1000);
    if (startOffset > 0.04) {
      await new Promise((res) => setTimeout(res, Math.round(startOffset * 1000)));
    }
    if (cancelled || gen !== this.playGenerationId) {
      onCancelOrError('Transition cancelled');
      return;
    }

    let activeIncomingEl: HTMLAudioElement = incomingAudio;
    let usedCorsHtml5Fallback = false;

    try {
      await incomingAudio.play();
    } catch (primaryErr: any) {
      // CORS & EXPIRED-URL RESILIENT FALLBACK:
      // 1) Try a clean non-CORS HTML5 deck with current URL (handles CDN CORS blocks)
      // 2) If that also fails (e.g., expired signed URL -> 403/410), force-resolve a FRESH URL and retry once!
      const tryNonCorsPlay = async (urlToTry: string): Promise<HTMLAudioElement> => {
        const fb = new Audio();
        fb.preload = 'auto';
        fb.src = urlToTry;
        fb.volume = 0;
        fb.playbackRate = plan.preservePitch ? plan.tempoRatio : 1.0;
        (fb as any).preservesPitch = plan.preservePitch;
        (fb as any).mozPreservesPitch = plan.preservePitch;
        (fb as any).webkitPreservesPitch = plan.preservePitch;

        await new Promise<void>((resolve) => {
          if (fb.readyState >= 2) {
            resolve();
            return;
          }
          let done = false;
          const finish = () => {
            if (done) return;
            done = true;
            fb.removeEventListener('canplay', finish);
            fb.removeEventListener('loadedmetadata', finish);
            fb.removeEventListener('error', finish);
            resolve();
          };
          fb.addEventListener('canplay', finish, { once: true });
          fb.addEventListener('loadedmetadata', finish, { once: true });
          fb.addEventListener('error', finish, { once: true });
          try { fb.load(); } catch (_) {}
          setTimeout(finish, 2200);
        });

        if (targetEntrySec > 0) {
          try {
            const d = fb.duration;
            fb.currentTime = Number.isFinite(d) && d > 2 ? Math.min(targetEntrySec, d - 1) : targetEntrySec;
          } catch (_) {}
        }

        await fb.play();
        return fb;
      };

      try {
        let fb: HTMLAudioElement;
        try {
          fb = await tryNonCorsPlay(fullIncomingUrl);
        } catch {
          // Force a brand-new stream URL in case the cached/saved URL expired!
          const fresh = await this.resolveTrackStreamForAutoMix(incomingTrack, true);
          if (!fresh?.streamUrl) throw primaryErr;
          fb = await tryNonCorsPlay(resolveApiUrl(fresh.streamUrl));
        }
        activeIncomingEl = fb;
        usedCorsHtml5Fallback = true;
        // Wire standard deck listeners WITHOUT setting crossOrigin='anonymous'
        this.initDeck(fb, incomingDeckId, true);
      } catch (fbErr: any) {
        this.cancelDesktopAutoMixTransition();
        onCancelOrError(fbErr?.message || primaryErr?.message || 'Incoming deck playback failed');
        return;
      }
    }

    if (cancelled || gen !== this.playGenerationId) {
      try { activeIncomingEl.pause(); } catch (_) {}
      onCancelOrError('Transition cancelled');
      return;
    }

    const actualStartMs = Date.now();
    const timingErrorMs = actualStartMs - scheduledStartMs;
    onExecutionMetrics?.({
      scheduledStartMs,
      actualStartMs,
      timingErrorMs,
      bufferStatus: usedCorsHtml5Fallback ? 'CORS-Safe HTML5 Dual-Deck' : bufferStatusLabel
    });

    // Start 128-step gain, handoff-centered EQ bass-swap, HPF, and Echo-Out curves locked strictly to ctx.currentTime!
    if (this.ctx && outgoingGain && incomingGain && !usedCorsHtml5Fallback) {
      const steps = 128;
      const outCurve = new Float32Array(steps);
      const inCurve = new Float32Array(steps);
      for (let i = 0; i < steps; i++) {
        const u = i / (steps - 1);
        if (plan.curveShape === 'build_to_cue') {
          // Exact unified Build-to-Cue curve (matches Mix Studio Preview 100%!)
          if (u <= 0.55) {
            const k = u / 0.55;
            outCurve[i] = 1.0 - 0.25 * k;
            inCurve[i] = 0.72 * k * gainLinearTrim;
          } else {
            const k = (u - 0.55) / 0.45;
            outCurve[i] = Math.max(0.0001, 0.75 * (1.0 - k));
            inCurve[i] = (0.72 + 0.28 * k) * gainLinearTrim;
          }
        } else if (plan.curveShape === 'dj_s_curve') {
          const s = 0.5 * (1 - Math.cos(u * Math.PI));
          outCurve[i] = Math.cos(s * Math.PI * 0.5);
          inCurve[i] = Math.sin(s * Math.PI * 0.5) * gainLinearTrim;
        } else {
          outCurve[i] = Math.cos(u * Math.PI * 0.5);
          inCurve[i] = Math.sin(u * Math.PI * 0.5) * gainLinearTrim;
        }
      }

      const startAudioTime = this.ctx.currentTime;
      const handoffFraction = Math.max(0.28, Math.min(0.72, plan.handoffProgressRatio || 0.48));
      outgoingGain.gain.cancelScheduledValues(startAudioTime);
      outgoingGain.gain.setValueAtTime(1.0, startAudioTime);
      outgoingGain.gain.setValueCurveAtTime(outCurve, startAudioTime, fadeSec);

      incomingGain.gain.cancelScheduledValues(startAudioTime);
      incomingGain.gain.setValueAtTime(0.0, startAudioTime);
      incomingGain.gain.setValueCurveAtTime(inCurve, startAudioTime, fadeSec);

      if (outgoingMixEq && incomingMixEq) {
        outgoingMixEq.gain.cancelScheduledValues(startAudioTime);
        outgoingMixEq.gain.setValueAtTime(0, startAudioTime);
        outgoingMixEq.gain.linearRampToValueAtTime(plan.outgoingBassCutDb, startAudioTime + fadeSec * (handoffFraction + 0.08));

        incomingMixEq.gain.cancelScheduledValues(startAudioTime);
        incomingMixEq.gain.setValueAtTime(plan.incomingBassStartDb, startAudioTime);
        incomingMixEq.gain.setValueAtTime(plan.incomingBassStartDb, startAudioTime + fadeSec * Math.max(0.08, handoffFraction - 0.18));
        incomingMixEq.gain.linearRampToValueAtTime(0, startAudioTime + fadeSec * Math.min(0.85, handoffFraction + 0.24));
      }

      if (outgoingMixHpf && incomingMixHpf) {
        incomingMixHpf.frequency.cancelScheduledValues(startAudioTime);
        incomingMixHpf.frequency.setValueAtTime(20, startAudioTime);

        outgoingMixHpf.frequency.cancelScheduledValues(startAudioTime);
        outgoingMixHpf.frequency.setValueAtTime(20, startAudioTime);
        if (plan.outgoingHighPassHz > 40) {
          outgoingMixHpf.frequency.setValueAtTime(28, startAudioTime + fadeSec * 0.16);
          outgoingMixHpf.frequency.exponentialRampToValueAtTime(
            Math.max(40, Math.min(420, plan.outgoingHighPassHz)),
            startAudioTime + fadeSec * 0.85
          );
        }
      }

      if (outgoingEchoSend && incomingEchoSend && this.echoDelayNode) {
        incomingEchoSend.gain.cancelScheduledValues(startAudioTime);
        incomingEchoSend.gain.setValueAtTime(0, startAudioTime);
        outgoingEchoSend.gain.cancelScheduledValues(startAudioTime);
        outgoingEchoSend.gain.setValueAtTime(0, startAudioTime);
        if (plan.echoOutWetGain > 0.01) {
          this.echoDelayNode.delayTime.setValueAtTime(Math.max(0.18, Math.min(0.65, (plan.echoDelayMs || 375) / 1000)), startAudioTime);
          outgoingEchoSend.gain.linearRampToValueAtTime(plan.echoOutWetGain, startAudioTime + fadeSec * 0.35);
          outgoingEchoSend.gain.linearRampToValueAtTime(0, startAudioTime + fadeSec * 0.95);
        }
      }
      incomingAudio.volume = this.userVolume;
    }

    const startMs = Date.now();
    const totalMs = fadeSec * 1000;

    this.activeAutoMixProgressTimer = setInterval(() => {
      if (cancelled || gen !== this.playGenerationId) {
        this.cancelDesktopAutoMixTransition();
        return;
      }
      const p = Math.min(1, (Date.now() - startMs) / totalMs);
      onProgress(p);

      // Honor saved Deck A Section Loop during the buildup if configured!
      if (
        outgoingLoopRegion &&
        !outgoingAudio.paused &&
        outgoingLoopRegion.endSec > outgoingLoopRegion.startSec + 0.35 &&
        outgoingAudio.currentTime >= outgoingLoopRegion.endSec - 0.05
      ) {
        try { outgoingAudio.currentTime = outgoingLoopRegion.startSec; } catch (_) {}
      }

      // HTML5 fallback volume curve if Web Audio context is unavailable OR CORS fallback deck is active
      if (!this.ctx || !outgoingGain || !incomingGain || usedCorsHtml5Fallback) {
        const baseVol = this.userVolume;
        const outLevel =
          plan.curveShape === 'build_to_cue'
            ? p <= 0.55
              ? 1.0 - 0.25 * (p / 0.55)
              : Math.max(0, 0.75 * (1.0 - (p - 0.55) / 0.45))
            : Math.cos(p * Math.PI * 0.5);
        const inLevel =
          plan.curveShape === 'build_to_cue'
            ? p <= 0.55
              ? 0.72 * (p / 0.55)
              : 0.72 + 0.28 * ((p - 0.55) / 0.45)
            : Math.sin(p * Math.PI * 0.5);

        if (this.ctx && outgoingGain && usedCorsHtml5Fallback) {
          outgoingGain.gain.setTargetAtTime(Math.max(0.0001, outLevel), this.ctx.currentTime, 0.02);
        } else {
          outgoingAudio.volume = Math.max(0, Math.min(1, outLevel * baseVol));
        }
        activeIncomingEl.volume = Math.max(0, Math.min(1, inLevel * baseVol * gainLinearTrim));
      }

      // Gently glide matched playbackRate back toward natural 1.000x during final 40% of blend
      if (plan.tempoRatio !== 1.0 && p >= 0.6) {
        const relax = (p - 0.6) / 0.4;
        activeIncomingEl.playbackRate = plan.tempoRatio + (1.0 - plan.tempoRatio) * relax;
      }

      // Commit track metadata & deck ownership at the musical midpoint (~45%)
      if (!handedOffMetadata && p >= 0.45) {
        handedOffMetadata = true;
        this.finishTrackTelemetry(this.currentTrack, 'completed');
        const committed = this.commitAutoMixQueueAdvance(incomingTrack.id);
        this.activeDeck = incomingDeckId;
        if (usedCorsHtml5Fallback) {
          if (incomingDeckId === 'A') this.audioA = activeIncomingEl;
          else this.audioB = activeIncomingEl;
        }
        this.audio = activeIncomingEl;
        const promotedTrack = committed?.track || incomingTrack;
        this.currentTrack = promotedTrack.streamUrl
          ? promotedTrack
          : { ...promotedTrack, streamUrl: resolvedUrl };
        this.currentTrackSource = committed?.source || 'user';
        this.currentTrackAccumulatedSeconds = 0;
        this.currentTrackLogged = false;
        this.lastPlayTime = Date.now();
        this.prebufferedTrackId = null;

        this.setupMediaSession(this.currentTrack);
        this.notifyTrackChange(this.currentTrack);
        this.notifyPlayStateChange(true);
        this.notifyQueueChange();
        this.saveQueueToStorage();
        onMetadataHandoff(this.currentTrack);
      }

      if (p >= 1) {
        if (this.activeAutoMixProgressTimer) {
          clearInterval(this.activeAutoMixProgressTimer);
          this.activeAutoMixProgressTimer = null;
        }
        try {
          outgoingAudio.pause();
          outgoingAudio.currentTime = 0;
          outgoingAudio.playbackRate = 1.0;
          outgoingAudio.volume = this.userVolume;
          activeIncomingEl.playbackRate = 1.0;
          activeIncomingEl.volume = this.userVolume;
        } catch (_) {}

        if (this.ctx && outgoingGain && incomingGain) {
          const now = this.ctx.currentTime;
          outgoingGain.gain.cancelScheduledValues(now);
          outgoingGain.gain.setValueAtTime(0.0, now);
          incomingGain.gain.cancelScheduledValues(now);
          incomingGain.gain.setValueAtTime(1.0, now);
          if (outgoingMixEq && incomingMixEq) {
            outgoingMixEq.gain.setValueAtTime(0, now);
            incomingMixEq.gain.setValueAtTime(0, now);
          }
          if (outgoingMixHpf && incomingMixHpf) {
            outgoingMixHpf.frequency.setValueAtTime(20, now);
            incomingMixHpf.frequency.setValueAtTime(20, now);
          }
          if (outgoingEchoSend && incomingEchoSend) {
            outgoingEchoSend.gain.setValueAtTime(0, now);
            incomingEchoSend.gain.setValueAtTime(0, now);
          }
        }
        this.activeAutoMixCleanup = null;
        this.isCrossfading = false;
        onComplete();
      }
    }, 35);
  }

  /**
   * Synchronizes frontend state & queue cleanly when Android native ExoPlayer executes an AutoMix transition.
   */
  static handleNativeAutoMixCompleted(incomingTrack: Track, resolvedStreamUrl?: string): void {
    if (!this.currentTrack || this.currentTrack.id !== incomingTrack.id) {
      this.finishTrackTelemetry(this.currentTrack, 'completed');
      const committed = this.commitAutoMixQueueAdvance(incomingTrack.id);
      const promotedTrack = committed?.track || incomingTrack;
      this.currentTrack = promotedTrack.streamUrl || !resolvedStreamUrl
        ? promotedTrack
        : { ...promotedTrack, streamUrl: resolvedStreamUrl };
      this.currentTrackSource = committed?.source || 'user';
      this.currentTrackAccumulatedSeconds = 0;
      this.currentTrackLogged = false;
      this.nativeCurrentPositionSec = 0;
      this.nativeIsPlaying = true;
      this.saveQueueToStorage();
      this.notifyTrackChange(this.currentTrack);
      this.notifyPlayStateChange(true);
      this.queueListeners.forEach(cb => cb());
    }
  }
}
