import type { Track } from '../../types/music';
import { resolveApiUrl } from '../apiConfig';
import { LumenAudio, isNativeAndroid } from '../nativeAudioBridge';
import {
  AUTOMIX_ANALYSIS_VERSION,
  buildFullTrackMultiWindowAnalysis,
  buildLiveWindowAnalysis,
  buildTrackAnalysisFromPcm,
  extractSpectralFeatures,
  estimateBpmAndBeatGrid,
  mergeOutroAnalysis
} from './audioDspAnalyzerLogic';
import { AudioStreamBufferCache } from './audioStreamBufferCache';
import { TrackAnalysisCache } from './trackAnalysisCache';
import { enhanceAnalysisWithEssentiaWasm } from './essentiaMirAnalyzer';
import type { TrackAnalysis } from './autoMixTypes';

const MAX_CONCURRENT_ANALYSES = 2;

function extractDownsampledMonoSlice(
  decoded: AudioBuffer,
  startSec: number,
  windowSec: number,
  targetRate = 11025
): { pcm: Float32Array; sampleRate: number; actualStartSec: number } {
  const sr = decoded.sampleRate || 44100;
  const decim = Math.max(1, Math.round(sr / targetRate));
  const effRate = Math.max(8000, Math.round(sr / decim));
  const startSample = Math.max(0, Math.min(decoded.length - 1, Math.floor(startSec * sr)));
  const maxSrcSamples = Math.min(decoded.length - startSample, Math.floor(windowSec * sr));
  const outLen = Math.floor(maxSrcSamples / decim);
  const mono = new Float32Array(Math.max(0, outLen));
  if (outLen <= 0) {
    return { pcm: mono, sampleRate: effRate, actualStartSec: startSample / sr };
  }

  const chCount = Math.min(2, decoded.numberOfChannels);
  const inv = 1 / chCount;
  for (let ch = 0; ch < chCount; ch++) {
    const data = decoded.getChannelData(ch);
    for (let o = 0; o < outLen; o++) {
      mono[o] += data[startSample + o * decim] * inv;
    }
  }
  return { pcm: mono, sampleRate: effRate, actualStartSec: startSample / sr };
}

class AudioAnalyzerServiceClass {
  private transientPcmCache = new Map<string, { pcm: Float32Array; sampleRate: number }>();
  private inFlight = new Map<string, Promise<TrackAnalysis>>();
  private activeCount = 0;
  private decodeCtx: AudioContext | null = null;

  getTransientPcm(trackId: string): { pcm: Float32Array; sampleRate: number } | null {
    return this.transientPcmCache.get(trackId) ?? null;
  }

  private saveTransientPcm(trackId: string, pcm: Float32Array, sampleRate: number): void {
    // Keep at most 4 tiny mono PCM buffers in volatile RAM only (never written to disk)
    if (this.transientPcmCache.size >= 4) {
      const oldest = this.transientPcmCache.keys().next().value;
      if (oldest) this.transientPcmCache.delete(oldest);
    }
    this.transientPcmCache.set(trackId, { pcm, sampleRate });
  }

  getCachedAnalysis(trackOrId: string | Track): TrackAnalysis | null {
    if (typeof trackOrId === 'string') {
      return TrackAnalysisCache.getLocal({ id: trackOrId, title: '', artist: '', duration: 0 });
    }
    return TrackAnalysisCache.getLocal(trackOrId);
  }

  private getOrCreateDecodeContext(): AudioContext | null {
    if (typeof window === 'undefined' || typeof AudioContext === 'undefined') return null;
    if (!this.decodeCtx || this.decodeCtx.state === 'closed') {
      const Ctx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      this.decodeCtx = new Ctx();
    }
    return this.decodeCtx;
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
   * Analyzes track audio with zero wasted Wi-Fi/data:
   * 1. Checks local + shared cloud (~2 KB JSON) cache FIRST (0 extra audio bytes!).
   * 2. On Desktop/Web: fetches the track ONCE via AudioStreamBufferCache (reused for Deck B playback
   *    AND sample-accurate DJ Worklet decoding -> 0.0 MB duplicate downloads!), then runs fast
   *    multi-window Intro + Mid-Groove + Outro analysis at ~11 kHz mono.
   * 3. Strictly respects dataSaver (never pre-downloads remote audio in Data Saver mode).
   */
  async analyzeTrack(
    track: Track,
    options: {
      resolvedStreamUrl?: string;
      durationSec?: number;
      timeoutMs?: number;
      includeOutroTail?: boolean;
      dataSaver?: boolean;
      reuseForPlayback?: boolean;
    } = {}
  ): Promise<TrackAnalysis> {
    if (!track?.id) {
      throw new Error('Track ID required for AutoMix analysis');
    }

    const knownDur = options.durationSec || track.actualMediaDuration || track.duration || 180;

    // 1. Check local + shared cloud ~2 KB JSON map FIRST (zero audio bytes!)
    const cached = await TrackAnalysisCache.getLocalOrCloud(track);
    const hasTailMerged = Boolean(cached && (typeof cached.tailAnchorBeatSec === 'number' || cached.capability === 'full_pcm'));
    if (
      cached &&
      cached.capability !== 'metadata_only' &&
      (!options.includeOutroTail || hasTailMerged)
    ) {
      return cached;
    }

    const active = this.inFlight.get(track.id);
    if (active) return active;

    if (this.activeCount >= MAX_CONCURRENT_ANALYSES) {
      return cached || this.createNeutralMetadataFallback(track, knownDur);
    }

    const promise = (async () => {
      this.activeCount++;
      try {
        const streamUrl = options.resolvedStreamUrl || track.streamUrl || '';
        if (!streamUrl || streamUrl.startsWith('/api/search')) {
          return cached || this.createNeutralMetadataFallback(track, knownDur);
        }

        const fullUrl = resolveApiUrl(streamUrl);
        const isLocal =
          fullUrl.startsWith('blob:') ||
          fullUrl.startsWith('file://') ||
          fullUrl.startsWith('content://') ||
          fullUrl.includes('127.0.0.1') ||
          fullUrl.includes('localhost');

        // Strictly respect Data Saver on remote streams: never trigger extra downloads
        if (options.dataSaver && !isLocal) {
          return cached || this.createNeutralMetadataFallback(track, knownDur);
        }

        if (isNativeAndroid()) {
          try {
            let analysis = cached && cached.capability !== 'metadata_only' ? cached : null;
            if (!analysis) {
              const nativeRes = await Promise.race([
                LumenAudio.analyzeTrackAudio({ url: fullUrl, maxSeconds: 14, startOffsetSec: 0 }),
                new Promise<null>((res) => setTimeout(() => res(null), options.timeoutMs ?? 4800))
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
                  capability: knownDur <= 18 ? 'full_pcm' : 'partial_stream'
                });
              }
            }

            // Native MediaExtractor supports HTTP byte-range seeking without downloading the full song!
            if (analysis && options.includeOutroTail && knownDur > 42 && typeof analysis.tailAnchorBeatSec !== 'number') {
              const tailOffsetSec = Math.max(18, Math.floor(knownDur - 24));
              const tailRes = await Promise.race([
                LumenAudio.analyzeTrackAudio({ url: fullUrl, maxSeconds: 16, startOffsetSec: tailOffsetSec }),
                new Promise<null>((res) => setTimeout(() => res(null), 3200))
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
              return TrackAnalysisCache.save(track, analysis);
            }
          } catch {
            // Fall back cleanly
          }
          return cached || this.createNeutralMetadataFallback(track, knownDur);
        }

        // Desktop / Web: Fetch ONCE into AudioStreamBufferCache so the exact same bytes power
        // full multi-window analysis, sample-accurate DJ Worklet decoding, AND Deck B playback!
        const ctx = this.getOrCreateDecodeContext();
        if (ctx) {
          const media = await AudioStreamBufferCache.fetchOnceForPlaybackAndAnalysis(track.id, streamUrl, {
            timeoutMs: options.timeoutMs ?? 8500,
            allowRemote: !options.dataSaver
          });

          if (media) {
            const decoded = await AudioStreamBufferCache.decodeCachedAudio(track.id, ctx);
            if (decoded && decoded.duration >= 4) {
              const effectiveDur = decoded.duration || knownDur;
              const introSlice = extractDownsampledMonoSlice(decoded, 0, Math.min(30, effectiveDur), 11025);
              this.saveTransientPcm(track.id, introSlice.pcm, introSlice.sampleRate);

              let midSlice: { pcm: Float32Array; sampleRate: number; actualStartSec: number } | undefined;
              let outroSlice: { pcm: Float32Array; sampleRate: number; actualStartSec: number } | undefined;

              if (effectiveDur >= 55) {
                const midStart = Math.max(20, effectiveDur * 0.36);
                midSlice = extractDownsampledMonoSlice(decoded, midStart, Math.min(28, effectiveDur - midStart - 10), 11025);
              }
              if (effectiveDur >= 42) {
                const outroStart = Math.max(12, effectiveDur - 38);
                outroSlice = extractDownsampledMonoSlice(decoded, outroStart, effectiveDur - outroStart, 11025);
              }

              const baseAnalysis = buildFullTrackMultiWindowAnalysis({
                trackId: track.id,
                introPcm: introSlice.pcm,
                midGroovePcm: midSlice?.pcm,
                midOffsetSec: midSlice?.actualStartSec,
                outroPcm: outroSlice?.pcm,
                outroOffsetSec: outroSlice?.actualStartSec,
                sampleRate: introSlice.sampleRate,
                knownDurationSec: effectiveDur
              });

              const essentiaTargetPcm = midSlice?.pcm && midSlice.pcm.length >= introSlice.sampleRate * 8
                ? midSlice.pcm
                : introSlice.pcm;
              const analysis = await enhanceAnalysisWithEssentiaWasm(
                essentiaTargetPcm,
                introSlice.sampleRate,
                baseAnalysis
              );

              return TrackAnalysisCache.save(track, analysis);
            }
          }
        }

        return cached || this.createNeutralMetadataFallback(track, knownDur);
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
