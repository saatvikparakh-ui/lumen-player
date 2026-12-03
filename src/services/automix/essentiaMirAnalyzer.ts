import type { KeyEstimate, TrackAnalysis } from './autoMixTypes';

const KEY_TO_ROOT: Record<string, number> = {
  C: 0,
  'C#': 1,
  Db: 1,
  D: 2,
  'D#': 3,
  Eb: 3,
  E: 4,
  F: 5,
  'F#': 6,
  Gb: 6,
  G: 7,
  'G#': 8,
  Ab: 8,
  A: 9,
  'A#': 10,
  Bb: 10,
  B: 11
};

const CAMELOT_MAJOR = ['8B', '3B', '10B', '5B', '12B', '7B', '2B', '9B', '4B', '11B', '6B', '1B'];
const CAMELOT_MINOR = ['5A', '12A', '7A', '2A', '9A', '4A', '11A', '6A', '1A', '8A', '3A', '10A'];

export function mapEssentiaKeyToEstimate(
  keyName: string,
  scale: string,
  strength: number
): KeyEstimate | null {
  const root = KEY_TO_ROOT[(keyName || '').trim()];
  if (typeof root !== 'number') return null;
  const mode: 'major' | 'minor' = (scale || '').toLowerCase().includes('minor') ? 'minor' : 'major';
  const camelot = mode === 'minor' ? CAMELOT_MINOR[root] : CAMELOT_MAJOR[root];
  const confidence = Math.max(0, Math.min(1, Number(strength) || 0));
  return {
    root,
    name: `${keyName.trim()} ${mode}`,
    mode,
    camelot,
    confidence: Number(confidence.toFixed(3))
  };
}

let essentiaInstancePromise: Promise<any | null> | null = null;

async function getEssentiaInstance(): Promise<any | null> {
  if (typeof window === 'undefined') return null;
  if (essentiaInstancePromise) return essentiaInstancePromise;

  essentiaInstancePromise = (async () => {
    try {
      const [{ default: EssentiaWASM }, { default: Essentia }] = await Promise.all([
        import('essentia.js/dist/essentia-wasm.es.js' as any),
        import('essentia.js/dist/essentia.js-core.es.js' as any)
      ]);
      const wasmModule = typeof EssentiaWASM === 'function' ? await EssentiaWASM() : EssentiaWASM;
      if (!wasmModule) return null;
      return new Essentia(wasmModule);
    } catch {
      return null;
    }
  })();

  return essentiaInstancePromise;
}

/**
 * Enhances a TrackAnalysis using Essentia.js WASM MIR algorithms:
 * - PercivalBpmEstimator for multi-feature rhythmic BPM verification
 * - KeyExtractor (HPCP chroma) for studio-grade harmonic Camelot wheel matching
 * Runs 100% locally on-device ($0/month) and feeds the ~2 KB Supabase JSON cache for Android!
 */
export async function enhanceAnalysisWithEssentiaWasm(
  pcmMono: Float32Array,
  sampleRate: number,
  base: TrackAnalysis
): Promise<TrackAnalysis> {
  if (!pcmMono || pcmMono.length < sampleRate * 5) return base;

  try {
    const essentia = await Promise.race([
      getEssentiaInstance(),
      new Promise<null>((res) => setTimeout(() => res(null), 1200))
    ]);
    if (!essentia || typeof essentia.arrayToVector !== 'function') {
      return base;
    }

    // Use up to 24s of audio to keep WASM analysis fast (< 60ms)
    const maxLen = Math.min(pcmMono.length, Math.floor(sampleRate * 24));
    const slice = pcmMono.length > maxLen ? pcmMono.subarray(0, maxLen) : pcmMono;
    const vec = essentia.arrayToVector(slice);

    let nextBpm = base.bpm;
    let nextTempoConf = base.tempoConfidence;
    let nextKey = base.key;

    try {
      if (typeof essentia.PercivalBpmEstimator === 'function') {
        const res = essentia.PercivalBpmEstimator(vec, 1024, 2048, 128, 128, 210, 50, sampleRate);
        const estBpm = Number(res?.bpm);
        if (Number.isFinite(estBpm) && estBpm >= 55 && estBpm <= 205) {
          if (!nextBpm || nextTempoConf < 0.55) {
            nextBpm = Number(estBpm.toFixed(1));
            nextTempoConf = Math.max(nextTempoConf, 0.72);
          } else {
            // Cross-check agreement between v4 DSP comb-filter and Essentia Percival estimator
            const relDiff = Math.abs(estBpm - nextBpm) / Math.max(60, nextBpm);
            if (relDiff < 0.03) {
              // Strong agreement -> boost confidence!
              nextTempoConf = Math.min(0.98, Math.max(nextTempoConf, 0.88));
            }
          }
        }
      }

      if (typeof essentia.KeyExtractor === 'function') {
        const keyRes = essentia.KeyExtractor(
          vec,
          true,
          4096,
          4096,
          12,
          3500,
          60,
          25,
          0.2,
          'bgate',
          sampleRate
        );
        const mapped = mapEssentiaKeyToEstimate(keyRes?.key, keyRes?.scale, keyRes?.strength);
        if (mapped && mapped.confidence >= 0.45 && (!nextKey || mapped.confidence >= nextKey.confidence)) {
          nextKey = mapped;
        }
      }
    } finally {
      try {
        vec?.delete?.();
      } catch {
        // ignore
      }
    }

    return {
      ...base,
      bpm: nextBpm,
      tempoConfidence: Number(nextTempoConf.toFixed(3)),
      key: nextKey
    };
  } catch {
    return base;
  }
}
