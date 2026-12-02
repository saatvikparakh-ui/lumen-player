import type { Track } from '../../types/music';
import { resolveApiUrl } from '../apiConfig';
import { LumenAudio, isNativeAndroid } from '../nativeAudioBridge';
import {
  AUTOMIX_ANALYSIS_VERSION,
  buildLiveWindowAnalysis,
  buildTrackAnalysisFromPcm,
  extractSpectralFeatures,
  estimateBpmAndBeatGrid,
  mergeOutroAnalysis
} from './audioDspAnalyzerLogic';
import type { TrackAnalysis } from './autoMixTypes';

const CACHE_STORAGE_KEY = 'lumen_automix_analysis_cache_v2';
const MAX_CACHED_ENTRIES = 120;
const MAX_CONCURRENT_ANALYSES = 2;

class AudioAnalyzerServiceClass {
  private memoryCache = new Map<string, TrackAnalysis>();
  private transientPcmCache = new Map<string, { pcm: Float32Array; sampleRate: number }>();
  private inFlight = new Map<string, Promise<TrackAnalysis>>();
  private activeCount = 0;
  private decodeCtx: AudioContext | null = null;
  private cacheLoaded = false;

  getTransientPcm(trackId: string): { pcm: Float32Array; sampleRate: number } | null {
    return this.transientPcmCache.get(trackId) ?? null;
  }

  private saveTransientPcm(trackId: string, pcm: Float32Array, sampleRate: number): void {
    // Keep at most 4 short PCM buffers in volatile RAM only (never written to disk)
    if (this.transientPcmCache.size >= 4) {
      const oldest = this.transientPcmCache.keys().next().value;
      if (oldest) this.transientPcmCache.delete(oldest);
    }
    this.transientPcmCache.set(trackId, { pcm, sampleRate });
  }

  private ensureCacheLoaded(): void {
    if (this.cacheLoaded) return;
    this.cacheLoaded = true;
    if (typeof localStorage === 'undefined') return;
    try {
      const raw = localStorage.getItem(CACHE_STORAGE_KEY);
      if (!raw) return;
      const entries = JSON.parse(raw) as TrackAnalysis[];
      if (Array.isArray(entries)) {
        for (const item of entries) {
          if (item?.trackId && item.analysisVersion === AUTOMIX_ANALYSIS_VERSION) {
            this.memoryCache.set(item.trackId, item);
          }
        }
      }
    } catch {
      // Ignore corrupt storage
    }
  }

  private persistCache(): void {
    if (typeof localStorage === 'undefined') return;
    try {
      const ordered = Array.from(this.memoryCache.values())
        .sort((a, b) => b.analyzedAt - a.analyzedAt)
        .slice(0, MAX_CACHED_ENTRIES);
      localStorage.setItem(CACHE_STORAGE_KEY, JSON.stringify(ordered));
    } catch {
      // Ignore quota errors
    }
  }

  getCachedAnalysis(trackId: string): TrackAnalysis | null {
    this.ensureCacheLoaded();
    return this.memoryCache.get(trackId) ?? null;
  }

  private saveAnalysis(result: TrackAnalysis): TrackAnalysis {
    this.ensureCacheLoaded();
    this.memoryCache.set(result.trackId, result);
    if (this.memoryCache.size > MAX_CACHED_ENTRIES + 20) {
      const oldestKey = this.memoryCache.keys().next().value;
      if (oldestKey) this.memoryCache.delete(oldestKey);
    }
    this.persistCache();
    return result;
  }

  /**
   * Builds a live-position-anchored musical analysis from contiguous Web Audio ring PCM
   * captured while the song is actively playing (0 extra network bytes).
   */
  analyzeLiveTimeDomainSnapshot(
    track: Track,
    timeDomainSamples: Float32Array,
    sampleRate: number,
    durationSec: number,
    captureEndPosSec?: number
  ): TrackAnalysis {
    const dur = durationSec || track.actualMediaDuration || track.duration || 180;
    if (timeDomainSamples.length >= sampleRate * 4.2 && typeof captureEndPosSec === 'number') {
      this.saveTransientPcm(track.id, timeDomainSamples, sampleRate);
      return buildLiveWindowAnalysis({
        trackId: track.id,
        livePcm: timeDomainSamples,
        sampleRate,
        captureEndPosSec,
        knownDurationSec: dur
      });
    }
    if (timeDomainSamples.length >= 4096) {
      return buildTrackAnalysisFromPcm({
        trackId: track.id,
        pcmMono: timeDomainSamples,
        sampleRate,
        knownDurationSec: dur,
        capability: 'live_realtime'
      });
    }
    return this.createNeutralMetadataFallback(track, durationSec);
  }

  createNeutralMetadataFallback(track: Track, durationSec?: number): TrackAnalysis {
    const dur = durationSec || track.actualMediaDuration || track.duration || 180;
    return {
      trackId: track.id,
      analysisVersion: AUTOMIX_ANALYSIS_VERSION,
      durationSec: dur,
      bpm: null,
      tempoConfidence: 0,
      tempoStability: 0,
      meter: 'unknown',
      beats: [],
      downbeats: [],
      phrases: [{ timeSec: Math.max(0, dur - 18), label: 'outro_start', confidence: 0.3 }],
      sections: [],
      vocalRegions: [],
      key: null,
      vocalRatioIntro: 0.35,
      vocalRatioOutro: 0.35,
      loudnessLufs: -14,
      peakLinear: 0.85,
      loudnessProfile: [-14],
      energyProfile: [0.5],
      spectralCentroidAvg: 1200,
      bassRatioAvg: 0.34,
      midRatioAvg: 0.44,
      highRatioAvg: 0.22,
      introEndSec: Math.min(10, dur * 0.08),
      outroStartSec: Math.max(0, dur - 18),
      silenceStartSec: 0,
      silenceEndSec: dur,
      energyIntro: 0.5,
      energyOutro: 0.45,
      candidateExitPoints: [],
      candidateEntryPoints: [],
      capability: 'metadata_only',
      analyzedAt: Date.now()
    };
  }

  /**
   * Analyzes permitted track audio using bounded range fetches or native Android PCM extraction.
   * Never retains full audio files in storage and gracefully returns a safe neutral profile if restricted.
   */
  async analyzeTrack(
    track: Track,
    options: {
      resolvedStreamUrl?: string;
      durationSec?: number;
      timeoutMs?: number;
      includeOutroTail?: boolean;
    } = {}
  ): Promise<TrackAnalysis> {
    if (!track?.id) {
      throw new Error('Track ID required for AutoMix analysis');
    }
    const existing = this.getCachedAnalysis(track.id);
    const hasTailMerged = existing && typeof existing.tailAnchorBeatSec === 'number';
    if (
      existing &&
      (existing.capability !== 'metadata_only' || !options.resolvedStreamUrl) &&
      (!options.includeOutroTail || hasTailMerged)
    ) {
      return existing;
    }

    const active = this.inFlight.get(track.id);
    if (active) return active;

    if (this.activeCount >= MAX_CONCURRENT_ANALYSES) {
      return existing || this.createNeutralMetadataFallback(track, options.durationSec);
    }

    const promise = (async () => {
      this.activeCount++;
      try {
        const streamUrl = options.resolvedStreamUrl || track.streamUrl || '';
        const knownDur = options.durationSec || track.actualMediaDuration || track.duration || 180;

        if (!streamUrl || streamUrl.startsWith('/api/search')) {
          return this.createNeutralMetadataFallback(track, knownDur);
        }

        const fullUrl = resolveApiUrl(streamUrl);

        if (isNativeAndroid()) {
          try {
            let analysis = existing && existing.capability !== 'metadata_only' ? existing : null;
            if (!analysis) {
              const nativeRes = await Promise.race([
                LumenAudio.analyzeTrackAudio({ url: fullUrl, maxSeconds: 8, startOffsetSec: 0 }),
                new Promise<null>((res) => setTimeout(() => res(null), options.timeoutMs ?? 4000))
              ]);
              if (nativeRes && Array.isArray(nativeRes.samples) && nativeRes.samples.length >= 8192) {
                const pcmArr = new Float32Array(nativeRes.samples);
                const sRate = nativeRes.sampleRate || 11025;
                this.saveTransientPcm(track.id, pcmArr, sRate);
                analysis = buildTrackAnalysisFromPcm({
                  trackId: track.id,
                  pcmMono: pcmArr,
                  sampleRate: sRate,
                  knownDurationSec: knownDur,
                  capability: knownDur <= 12 ? 'full_pcm' : 'partial_stream'
                });
              }
            }

            // Only perform secondary outro-tail decode for local files (saves 100% extra remote network data)
            const isLocalNative = fullUrl.startsWith('file://') || fullUrl.startsWith('content://');
            if (isLocalNative && analysis && options.includeOutroTail && knownDur > 42 && typeof analysis.tailAnchorBeatSec !== 'number') {
              const tailOffsetSec = Math.max(16, Math.floor(knownDur - 18));
              const tailRes = await Promise.race([
                LumenAudio.analyzeTrackAudio({ url: fullUrl, maxSeconds: 8, startOffsetSec: tailOffsetSec }),
                new Promise<null>((res) => setTimeout(() => res(null), 2200))
              ]);
              if (tailRes && Array.isArray(tailRes.samples) && tailRes.samples.length >= 8192) {
                analysis = mergeOutroAnalysis({
                  baseAnalysis: analysis,
                  tailPcm: new Float32Array(tailRes.samples),
                  sampleRate: tailRes.sampleRate || 11025,
                  outroStartOffsetSec: tailOffsetSec,
                  knownDurationSec: knownDur
                });
              }
            }

            if (analysis) {
              return this.saveAnalysis(analysis);
            }
          } catch {
            // Restricted or slow native stream -> fall back cleanly
          }
          return existing || this.createNeutralMetadataFallback(track, knownDur);
        }

        // Desktop / Web: bounded Range fetch (~320 KB intro window) decoded through Web Audio API
        if (typeof window !== 'undefined' && typeof AudioContext !== 'undefined') {
          const controller = new AbortController();
          const timer = setTimeout(() => controller.abort(), options.timeoutMs ?? 2400);
          try {
            const isLocalOrBlob =
              fullUrl.startsWith('blob:') ||
              fullUrl.startsWith('file://') ||
              fullUrl.includes('127.0.0.1') ||
              fullUrl.includes('localhost');

            const res = await fetch(fullUrl, {
              method: 'GET',
              headers: isLocalOrBlob ? undefined : { Range: 'bytes=0-262143' },
              mode: 'cors',
              signal: controller.signal
            });
            clearTimeout(timer);

            if (res.ok || res.status === 206) {
              const buf = await res.arrayBuffer();
              if (buf.byteLength >= 16384 && buf.byteLength <= 18 * 1024 * 1024) {
                if (!this.decodeCtx || this.decodeCtx.state === 'closed') {
                  const Ctx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
                  this.decodeCtx = new Ctx();
                }
                const decoded = await this.decodeCtx.decodeAudioData(buf);
                const maxSamples = Math.min(decoded.length, Math.round(decoded.sampleRate * 18));
                const mono = new Float32Array(maxSamples);
                const channels = Math.min(2, decoded.numberOfChannels);
                for (let ch = 0; ch < channels; ch++) {
                  const data = decoded.getChannelData(ch);
                  const inv = 1 / channels;
                  for (let i = 0; i < maxSamples; i++) {
                    mono[i] += data[i] * inv;
                  }
                }
                const isFullBuffer = decoded.duration >= knownDur * 0.85;
                this.saveTransientPcm(track.id, mono, decoded.sampleRate);
                let analysis = buildTrackAnalysisFromPcm({
                  trackId: track.id,
                  pcmMono: mono,
                  sampleRate: decoded.sampleRate,
                  knownDurationSec: knownDur || decoded.duration,
                  capability: isFullBuffer ? 'full_pcm' : 'partial_stream'
                });

                // When the full track is decoded (e.g., local file or small full response), also run true outro tail extraction!
                if (isFullBuffer && decoded.length > decoded.sampleRate * 42) {
                  const tailWindowSamples = Math.min(decoded.length, Math.round(decoded.sampleRate * 24));
                  const tailStartIdx = decoded.length - tailWindowSamples;
                  const tailMono = new Float32Array(tailWindowSamples);
                  for (let ch = 0; ch < channels; ch++) {
                    const data = decoded.getChannelData(ch);
                    const inv = 1 / channels;
                    for (let i = 0; i < tailWindowSamples; i++) {
                      tailMono[i] += data[tailStartIdx + i] * inv;
                    }
                  }
                  analysis = mergeOutroAnalysis({
                    baseAnalysis: analysis,
                    tailPcm: tailMono,
                    sampleRate: decoded.sampleRate,
                    outroStartOffsetSec: tailStartIdx / decoded.sampleRate,
                    knownDurationSec: knownDur || decoded.duration
                  });
                }
                return this.saveAnalysis(analysis);
              }
            }
          } catch {
            clearTimeout(timer);
            // CORS-restricted remote host or slow stream -> fallback cleanly
          }
        }

        return existing || this.createNeutralMetadataFallback(track, knownDur);
      } finally {
        this.activeCount = Math.max(0, this.activeCount - 1);
        this.inFlight.delete(track.id);
      }
    })();

    this.inFlight.set(track.id, promise);
    return promise;
  }

  /**
   * Computes quick instantaneous beat period from a short mono PCM slice for real-time phase alignment.
   */
  quickEstimateTempo(pcmMono: Float32Array, sampleRate: number, durationSec: number) {
    const feat = extractSpectralFeatures(pcmMono, sampleRate, 1024, 512);
    return estimateBpmAndBeatGrid(feat.bassFlux, feat.totalFlux, feat.hopSec, durationSec);
  }
}

export const AudioAnalyzerService = new AudioAnalyzerServiceClass();
