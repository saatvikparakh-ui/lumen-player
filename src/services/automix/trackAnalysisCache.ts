import type { Track } from '../../types/music';
import type { TrackAnalysis } from './autoMixTypes';
import { AUTOMIX_ANALYSIS_VERSION } from './audioDspAnalyzerLogic';
import { SupabaseService } from '../supabaseService';

const LOCAL_CACHE_KEY = 'lumen_automix_analysis_cache_v4';
const MAX_LOCAL_ENTRIES = 260;

/**
 * Generates a stable cross-device track fingerprint from normalized (artist, title, duration)
 * so the exact same song played on Desktop or Android shares one ~2 KB JSON track map.
 */
export function buildTrackFingerprint(track: Pick<Track, 'id' | 'title' | 'artist' | 'duration' | 'actualMediaDuration'>): string {
  const norm = (s: string | undefined) =>
    (s || '')
      .toLowerCase()
      .normalize('NFKD')
      .replace(/\([^)]*\)|\[[^\]]*\]/g, ' ')
      .replace(/[^a-z0-9]+/g, ' ')
      .trim()
      .slice(0, 64);

  const artist = norm(track.artist);
  const title = norm(track.title);
  const durBucket = Math.round((track.actualMediaDuration || track.duration || 0) / 3) * 3;
  if (!title) return `id:${track.id}`;
  return `${artist || 'unknown'}::${title}::${durBucket}`;
}

/**
 * Compacts a TrackAnalysis to ~1.5–2.5 KB for fast localStorage & Supabase cloud persistence
 * while keeping all musical timing anchors (BPM, downbeats, intro drop, outro start, vocal regions, key).
 */
export function compactTrackAnalysisForStorage(analysis: TrackAnalysis): TrackAnalysis {
  return {
    ...analysis,
    // Keep downbeats + sampled beats (~60 timestamps max) so storage stays tiny
    beats: analysis.beats.length > 96
      ? [...analysis.beats.slice(0, 48), ...analysis.beats.slice(-48)]
      : analysis.beats,
    downbeats: analysis.downbeats.length > 96
      ? [...analysis.downbeats.slice(0, 48), ...analysis.downbeats.slice(-48)]
      : analysis.downbeats,
    energyProfile: analysis.energyProfile.length > 64
      ? analysis.energyProfile.filter((_, i) => i % Math.ceil(analysis.energyProfile.length / 64) === 0)
      : analysis.energyProfile,
    loudnessProfile: analysis.loudnessProfile.length > 32
      ? analysis.loudnessProfile.filter((_, i) => i % Math.ceil(analysis.loudnessProfile.length / 32) === 0)
      : analysis.loudnessProfile,
    vocalRegions: analysis.vocalRegions.slice(0, 24),
    phrases: analysis.phrases.slice(0, 24),
    sections: analysis.sections.slice(0, 12),
    candidateExitPoints: analysis.candidateExitPoints.slice(0, 10),
    candidateEntryPoints: analysis.candidateEntryPoints.slice(0, 8)
  };
}

class TrackAnalysisCacheClass {
  private byTrackId = new Map<string, TrackAnalysis>();
  private byFingerprint = new Map<string, TrackAnalysis>();
  private loaded = false;

  private ensureLoaded(): void {
    if (this.loaded) return;
    this.loaded = true;
    if (typeof localStorage === 'undefined') return;
    try {
      const raw = localStorage.getItem(LOCAL_CACHE_KEY);
      if (!raw) return;
      const parsed = JSON.parse(raw) as Array<{ fp: string; analysis: TrackAnalysis }>;
      if (!Array.isArray(parsed)) return;
      for (const row of parsed) {
        if (row?.analysis?.analysisVersion === AUTOMIX_ANALYSIS_VERSION) {
          if (row.analysis.trackId) this.byTrackId.set(row.analysis.trackId, row.analysis);
          if (row.fp) this.byFingerprint.set(row.fp, row.analysis);
        }
      }
    } catch {
      // Ignore corrupt cache entries
    }
  }

  private persistLocal(): void {
    if (typeof localStorage === 'undefined') return;
    try {
      const dedup = new Map<string, { fp: string; analysis: TrackAnalysis }>();
      for (const [fp, analysis] of this.byFingerprint.entries()) {
        dedup.set(fp, { fp, analysis: compactTrackAnalysisForStorage(analysis) });
      }
      const ordered = Array.from(dedup.values())
        .sort((a, b) => (b.analysis.analyzedAt || 0) - (a.analysis.analyzedAt || 0))
        .slice(0, MAX_LOCAL_ENTRIES);
      localStorage.setItem(LOCAL_CACHE_KEY, JSON.stringify(ordered));
    } catch {
      // Ignore storage quota errors
    }
  }

  getLocal(track: Pick<Track, 'id' | 'title' | 'artist' | 'duration' | 'actualMediaDuration'>): TrackAnalysis | null {
    this.ensureLoaded();
    const byId = this.byTrackId.get(track.id);
    if (byId && byId.analysisVersion === AUTOMIX_ANALYSIS_VERSION) return byId;
    const fp = buildTrackFingerprint(track);
    const byFp = this.byFingerprint.get(fp);
    if (byFp && byFp.analysisVersion === AUTOMIX_ANALYSIS_VERSION) {
      return { ...byFp, trackId: track.id };
    }
    return null;
  }

  /**
   * Checks local cache first (0ms), then optionally checks shared Supabase cloud map (~2 KB, 650ms cap)
   * so already-analyzed songs require 0 bytes of audio download on any device!
   */
  async getLocalOrCloud(
    track: Pick<Track, 'id' | 'title' | 'artist' | 'duration' | 'actualMediaDuration'>
  ): Promise<TrackAnalysis | null> {
    const local = this.getLocal(track);
    if (local && local.capability !== 'metadata_only') return local;

    const fp = buildTrackFingerprint(track);
    try {
      const cloudMap = await SupabaseService.getTrackAnalysisMap(fp, AUTOMIX_ANALYSIS_VERSION);
      if (cloudMap && cloudMap.analysisVersion === AUTOMIX_ANALYSIS_VERSION && cloudMap.capability !== 'metadata_only') {
        const adapted: TrackAnalysis = { ...cloudMap, trackId: track.id };
        this.byTrackId.set(track.id, adapted);
        this.byFingerprint.set(fp, adapted);
        this.persistLocal();
        return adapted;
      }
    } catch {
      // Cloud lookup is strictly optional
    }

    return local;
  }

  save(
    track: Pick<Track, 'id' | 'title' | 'artist' | 'duration' | 'actualMediaDuration'>,
    analysis: TrackAnalysis
  ): TrackAnalysis {
    this.ensureLoaded();
    const fp = buildTrackFingerprint(track);
    this.byTrackId.set(track.id, analysis);
    this.byFingerprint.set(fp, analysis);
    this.persistLocal();

    // Asynchronously share verified full/outro-analyzed maps (~2 KB JSON) to cloud cache (fire-and-forget)
    if (
      analysis.capability === 'full_pcm' &&
      analysis.bpm &&
      analysis.tempoConfidence >= 0.42
    ) {
      const compact = compactTrackAnalysisForStorage(analysis);
      void SupabaseService.upsertTrackAnalysisMap(fp, AUTOMIX_ANALYSIS_VERSION, compact).catch(() => {});
    }

    return analysis;
  }
}

export const TrackAnalysisCache = new TrackAnalysisCacheClass();
