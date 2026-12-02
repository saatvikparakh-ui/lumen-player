import { resolveApiUrl } from '../apiConfig';

export interface CachedAudioMedia {
  trackId: string;
  sourceUrl: string;
  blobUrl: string;
  arrayBuffer: ArrayBuffer;
  contentType: string;
  byteLength: number;
  cachedAt: number;
}

const MAX_CACHED_TRACKS = 2; // Only keep current + next track in RAM (zero memory bloat)
const MAX_SINGLE_TRACK_BYTES = 14 * 1024 * 1024; // 14 MB cap (handles ~320kbps 5.5-min tracks)

/**
 * Zero-Extra-Data Single-Fetch Media Cache:
 * Downloads a track ONCE (via Electron CORS-free IPC on Desktop, or fetch() on Web),
 * stores its ArrayBuffer + reusable blob: URL so the EXACT SAME downloaded bytes power:
 *   1. Full-track intro + groove + outro DSP analysis (no 256KB truncation failures)
 *   2. Sample-accurate DJ AudioWorklet transition decoding
 *   3. Deck B's <audio> playback (0.0 MB wasted — Deck B was going to stream this song anyway!)
 */
class AudioStreamBufferCacheClass {
  private entries = new Map<string, CachedAudioMedia>();
  private inFlight = new Map<string, Promise<CachedAudioMedia | null>>();
  private decodedCache = new Map<string, AudioBuffer>();

  getCachedMedia(trackId: string): CachedAudioMedia | null {
    return this.entries.get(trackId) ?? null;
  }

  getReusablePlaybackUrl(trackId: string): string | null {
    return this.entries.get(trackId)?.blobUrl ?? null;
  }

  getCachedAudioBuffer(trackId: string): AudioBuffer | null {
    return this.decodedCache.get(trackId) ?? null;
  }

  setCachedAudioBuffer(trackId: string, buffer: AudioBuffer): void {
    this.decodedCache.set(trackId, buffer);
    if (this.decodedCache.size > MAX_CACHED_TRACKS) {
      const oldest = this.decodedCache.keys().next().value;
      if (oldest && oldest !== trackId) {
        this.decodedCache.delete(oldest);
      }
    }
  }

  private evictIfNeeded(keepTrackId?: string): void {
    while (this.entries.size > MAX_CACHED_TRACKS) {
      let oldestKey: string | null = null;
      let oldestTime = Infinity;
      for (const [key, val] of this.entries.entries()) {
        if (key === keepTrackId) continue;
        if (val.cachedAt < oldestTime) {
          oldestTime = val.cachedAt;
          oldestKey = key;
        }
      }
      if (!oldestKey) break;
      const evicted = this.entries.get(oldestKey);
      this.entries.delete(oldestKey);
      this.decodedCache.delete(oldestKey);
      if (evicted?.blobUrl && typeof URL !== 'undefined') {
        try {
          URL.revokeObjectURL(evicted.blobUrl);
        } catch {
          // ignore
        }
      }
    }
  }

  clearTrack(trackId: string): void {
    const existing = this.entries.get(trackId);
    if (existing?.blobUrl && typeof URL !== 'undefined') {
      try {
        URL.revokeObjectURL(existing.blobUrl);
      } catch {
        // ignore
      }
    }
    this.entries.delete(trackId);
    this.decodedCache.delete(trackId);
  }

  /**
   * Fetches track audio ONCE into memory and mints a reusable blob: URL so playback & DSP
   * share the exact same bytes (zero duplicate downloads).
   */
  async fetchOnceForPlaybackAndAnalysis(
    trackId: string,
    streamUrl: string,
    options: { timeoutMs?: number; maxBytes?: number; allowRemote?: boolean } = {}
  ): Promise<CachedAudioMedia | null> {
    if (!trackId || !streamUrl || streamUrl.startsWith('/api/search')) {
      return null;
    }

    const existing = this.entries.get(trackId);
    if (existing) {
      existing.cachedAt = Date.now();
      return existing;
    }

    const inflight = this.inFlight.get(trackId);
    if (inflight) return inflight;

    const fullUrl = resolveApiUrl(streamUrl);
    const isLocalOrBlob =
      fullUrl.startsWith('blob:') ||
      fullUrl.startsWith('file://') ||
      fullUrl.includes('127.0.0.1') ||
      fullUrl.includes('localhost');

    if (options.allowRemote === false && !isLocalOrBlob) {
      return null;
    }

    const maxBytes = Math.min(MAX_SINGLE_TRACK_BYTES, options.maxBytes ?? MAX_SINGLE_TRACK_BYTES);
    const timeoutMs = options.timeoutMs ?? 9000;

    const promise = (async (): Promise<CachedAudioMedia | null> => {
      try {
        let arrayBuffer: ArrayBuffer | null = null;
        let contentType = 'audio/mp4';

        // 1. On Electron Desktop: fetch via main process IPC (100% CORS-free, zero Render proxy load!)
        const electronApi = typeof window !== 'undefined' ? (window as any).lumenAPI : null;
        if (
          electronApi &&
          typeof electronApi.fetchAudioBuffer === 'function' &&
          (fullUrl.startsWith('http://') || fullUrl.startsWith('https://'))
        ) {
          const res = await electronApi.fetchAudioBuffer(fullUrl, { maxBytes, timeoutMs });
          if (res?.ok && res.bytes && res.byteLength >= 16384) {
            arrayBuffer =
              res.bytes instanceof ArrayBuffer
                ? res.bytes
                : res.bytes.buffer?.slice(res.bytes.byteOffset, res.bytes.byteOffset + res.bytes.byteLength) ?? null;
            if (typeof res.contentType === 'string' && res.contentType) {
              contentType = res.contentType;
            }
          }
        }

        // 2. Standard browser fetch fallback (works for local/blob URLs and CORS-enabled CDNs)
        if (!arrayBuffer && typeof fetch !== 'undefined') {
          const controller = new AbortController();
          const timer = setTimeout(() => controller.abort(), timeoutMs);
          try {
            const res = await fetch(fullUrl, {
              method: 'GET',
              mode: isLocalOrBlob ? undefined : 'cors',
              signal: controller.signal
            });
            clearTimeout(timer);
            if (res.ok) {
              const cl = parseInt(res.headers.get('content-length') || '0', 10) || 0;
              if (cl <= maxBytes) {
                const buf = await res.arrayBuffer();
                if (buf.byteLength >= 16384 && buf.byteLength <= maxBytes) {
                  arrayBuffer = buf;
                  contentType = res.headers.get('content-type') || contentType;
                }
              }
            }
          } catch {
            clearTimeout(timer);
          }
        }

        if (!arrayBuffer || typeof Blob === 'undefined' || typeof URL === 'undefined') {
          return null;
        }

        const blob = new Blob([arrayBuffer], { type: contentType });
        const blobUrl = URL.createObjectURL(blob);
        const media: CachedAudioMedia = {
          trackId,
          sourceUrl: fullUrl,
          blobUrl,
          arrayBuffer,
          contentType,
          byteLength: arrayBuffer.byteLength,
          cachedAt: Date.now()
        };

        this.entries.set(trackId, media);
        this.evictIfNeeded(trackId);
        return media;
      } catch {
        return null;
      } finally {
        this.inFlight.delete(trackId);
      }
    })();

    this.inFlight.set(trackId, promise);
    return promise;
  }

  /**
   * Decodes cached ArrayBuffer into a Web Audio AudioBuffer once (using a sliced copy so the
   * cached ArrayBuffer stays intact for blob playback and never detaches).
   */
  async decodeCachedAudio(trackId: string, ctx: AudioContext): Promise<AudioBuffer | null> {
    const already = this.decodedCache.get(trackId);
    if (already) return already;

    const media = this.entries.get(trackId);
    if (!media?.arrayBuffer) return null;

    try {
      // Slice creates a copy so decodeAudioData detaching the buffer never invalidates the cache
      const copy = media.arrayBuffer.slice(0);
      const decoded = await ctx.decodeAudioData(copy);
      this.setCachedAudioBuffer(trackId, decoded);
      return decoded;
    } catch {
      return null;
    }
  }
}

export const AudioStreamBufferCache = new AudioStreamBufferCacheClass();
