import type { Track } from '../../types/music.ts';
import type { TrackAnalysis } from '../automix/autoMixTypes.ts';
import {
  DEFAULT_DJ_CONTROLS,
  type BuildToCuePlan,
  type BuildupLengthPreset,
  type CueSnapMode,
  type DjControlState,
  type MixStudioMode,
  type MixStudioStrategy,
  type MixStudioStyleChoice,
  type TrackSourceCapabilities
} from './mixStudioTypes.ts';

/**
 * Explicit provider capability check.
 * Never assumes a playable stream URL authorizes raw audio file export.
 */
export function detectTrackCapabilities(track: Track | null | undefined): TrackSourceCapabilities {
  if (!track) {
    return {
      sourceKind: 'unknown',
      canStream: false,
      canDecode: false,
      canTransform: false,
      canTempBuffer: false,
      canExportAudio: false,
      exportBlockedReason: 'No track selected.'
    };
  }

  const rawPath = String(track.path || '').toLowerCase();
  const rawUrl = String(track.streamUrl || '').toLowerCase();
  const isLocal =
    rawPath.startsWith('local://') ||
    rawPath.startsWith('file://') ||
    /^[a-z]:[\\/]/.test(rawPath) ||
    rawUrl.startsWith('blob:') ||
    rawUrl.startsWith('http://127.0.0.1:3847') ||
    rawUrl.startsWith('http://localhost:3847');

  if (isLocal) {
    return {
      sourceKind: 'local',
      canStream: true,
      canDecode: true,
      canTransform: true,
      canTempBuffer: true,
      canExportAudio: true,
      exportBlockedReason: null
    };
  }

  const isPersonalServer = Boolean((track as any).provider === 'subsonic' || (track as any).provider === 'navidrome');
  if (isPersonalServer) {
    return {
      sourceKind: 'personal_server',
      canStream: true,
      canDecode: true,
      canTransform: true,
      canTempBuffer: true,
      canExportAudio: true,
      exportBlockedReason: null
    };
  }

  return {
    sourceKind: 'stream_catalog',
    canStream: true,
    canDecode: true,
    canTransform: true,
    canTempBuffer: true,
    canExportAudio: false,
    exportBlockedReason:
      'Streamed catalog tracks can be saved to My Mixes and shared as live Mix Recipes, but raw audio file export is only enabled for local or personal-server audio.'
  };
}

function findNearestTimestamp(timestamps: number[], targetSec: number, maxDeltaSec: number): number | null {
  if (!Array.isArray(timestamps) || timestamps.length === 0) return null;
  let best: number | null = null;
  let bestDiff = Infinity;
  for (const t of timestamps) {
    const diff = Math.abs(t - targetSec);
    if (diff < bestDiff) {
      bestDiff = diff;
      best = t;
    }
  }
  return best !== null && bestDiff <= maxDeltaSec ? best : null;
}

export function resolveBuildupBars(
  preset: BuildupLengthPreset,
  customBars: number,
  bpm: number
): number {
  if (preset === 'custom') {
    const allowed = [1, 2, 4, 8, 16, 32];
    let closest = 4;
    let best = Infinity;
    for (const b of allowed) {
      const d = Math.abs(b - customBars);
      if (d < best) {
        best = d;
        closest = b;
      }
    }
    return closest;
  }
  if (preset === 'short') return 2;
  if (preset === 'medium') return 4;
  if (preset === 'long') return 8;
  // Auto: 4 bars for slower tempos (<105 BPM), 8 bars for dance/electronic/upbeat tempos
  return bpm >= 108 ? 8 : 4;
}

export interface BuildToCueInput {
  deckA: Track;
  deckB: Track;
  analysisA?: TrackAnalysis | null;
  analysisB?: TrackAnalysis | null;
  requestedLandingCueSec: number;
  requestedExitCueSec?: number | null;
  buildupPreset: BuildupLengthPreset;
  customBuildupBars?: number;
  cueSnapMode: CueSnapMode;
  style: MixStudioStyleChoice;
  mode: MixStudioMode;
  djControls?: Partial<DjControlState>;
}

/**
 * Pure, deterministic Build-to-Cue Transition Planner.
 * Works identically in Simple Mode and DJ Mode, and drives both Preview and Build & Mix.
 */
export function planBuildToCueTransition(input: BuildToCueInput): BuildToCuePlan {
  const {
    deckA,
    deckB,
    analysisA,
    analysisB,
    buildupPreset,
    customBuildupBars = 4,
    cueSnapMode,
    style,
    mode
  } = input;

  const dj: DjControlState = { ...DEFAULT_DJ_CONTROLS, ...(input.djControls || {}) };
  const capabilitiesA = detectTrackCapabilities(deckA);
  const capabilitiesB = detectTrackCapabilities(deckB);

  const durA = Math.max(10, analysisA?.durationSec || deckA.duration || 180);
  const durB = Math.max(10, analysisB?.durationSec || deckB.duration || 180);

  const bpmA = analysisA?.bpm && analysisA.bpm > 40 ? analysisA.bpm : null;
  const bpmB = analysisB?.bpm && analysisB.bpm > 40 ? analysisB.bpm : null;
  const confA = analysisA?.tempoConfidence ?? 0;
  const confB = analysisB?.tempoConfidence ?? 0;
  const analysisConfidence = Number(Math.min(1, Math.max(0, (confA + confB) * 0.5)).toFixed(2));

  const effectiveBpm = bpmB || bpmA || 120;
  const beatSec = 60 / effectiveBpm;
  const barSec = beatSec * 4;

  // 1. Clamp requested landing cue inside Deck B
  const requestedLandingCueSec = Number(
    Math.max(0, Math.min(durB - 4, input.requestedLandingCueSec)).toFixed(3)
  );

  // 2. Snap landing cue gently (never silently shift more than half a bar / 1.5s)
  let resolvedLandingCueSec = requestedLandingCueSec;
  let beatAligned = false;
  const maxSnapSec = Math.min(barSec * 0.5, 1.5);

  if (cueSnapMode === 'downbeat' && analysisB?.downbeats?.length) {
    const snapped = findNearestTimestamp(analysisB.downbeats, requestedLandingCueSec, maxSnapSec);
    if (snapped !== null) {
      resolvedLandingCueSec = Number(snapped.toFixed(3));
      beatAligned = true;
    }
  } else if (cueSnapMode === 'beat' && analysisB?.beats?.length) {
    const snapped = findNearestTimestamp(analysisB.beats, requestedLandingCueSec, Math.min(beatSec * 0.6, 0.45));
    if (snapped !== null) {
      resolvedLandingCueSec = Number(snapped.toFixed(3));
      beatAligned = true;
    }
  }

  const snapDeltaSec = Number((resolvedLandingCueSec - requestedLandingCueSec).toFixed(3));

  // 3. Compute musical buildup length using actual detected tempo (bars -> seconds)
  const targetBars = resolveBuildupBars(buildupPreset, customBuildupBars, effectiveBpm);
  const idealBuildupSec = Number((targetBars * barSec).toFixed(2));
  const clampedIdealSec = Math.max(2.0, Math.min(28.0, idealBuildupSec));

  // Prefer natural passage before the selected landing cue
  let buildupStartSec = Number(Math.max(0, resolvedLandingCueSec - clampedIdealSec).toFixed(3));
  let buildupDurationSec = Number(Math.max(1.5, resolvedLandingCueSec - buildupStartSec).toFixed(2));
  let useLoopExtension = false;
  let loopRegion: { startSec: number; lengthSec: number; bars: number } | null = null;

  // If available passage before landing cue is shorter than target AND user enabled loop or loop-extension
  if (
    resolvedLandingCueSec < clampedIdealSec - 0.8 &&
    (dj.loopEnabled || style === 'loop-extension')
  ) {
    const loopBars = dj.loopEnabled ? dj.loopBars : Math.min(4, targetBars);
    const loopLenSec = Number(Math.min(Math.max(barSec * loopBars, 1.5), Math.max(2, durA * 0.15)).toFixed(2));
    useLoopExtension = true;
    loopRegion = {
      startSec: Number(Math.max(0, resolvedLandingCueSec - loopLenSec).toFixed(3)),
      lengthSec: loopLenSec,
      bars: loopBars
    };
    buildupDurationSec = Number(Math.min(16, Math.max(buildupDurationSec, loopLenSec * 2)).toFixed(2));
  }

  // 4. Choose Deck A exit cue (user override, or musical outro/phrase boundary with enough room)
  let exitCueSec: number;
  if (typeof input.requestedExitCueSec === 'number' && Number.isFinite(input.requestedExitCueSec)) {
    exitCueSec = Number(Math.max(0, Math.min(durA - buildupDurationSec - 0.5, input.requestedExitCueSec)).toFixed(3));
    if (cueSnapMode === 'downbeat' && analysisA?.downbeats?.length) {
      const snappedA = findNearestTimestamp(analysisA.downbeats, exitCueSec, maxSnapSec);
      if (snappedA !== null) exitCueSec = Number(Math.max(0, Math.min(durA - buildupDurationSec - 0.5, snappedA)).toFixed(3));
    } else if (cueSnapMode === 'beat' && analysisA?.beats?.length) {
      const snappedA = findNearestTimestamp(analysisA.beats, exitCueSec, Math.min(beatSec * 0.6, 0.45));
      if (snappedA !== null) exitCueSec = Number(Math.max(0, Math.min(durA - buildupDurationSec - 0.5, snappedA)).toFixed(3));
    }
  } else {
    const naturalOutro = analysisA?.outroStartSec ?? Math.max(10, durA - buildupDurationSec - 12);
    exitCueSec = Number(Math.max(4, Math.min(durA - buildupDurationSec - 1.5, naturalOutro)).toFixed(3));
    if (analysisA?.downbeats?.length) {
      const snappedA = findNearestTimestamp(analysisA.downbeats, exitCueSec, maxSnapSec);
      if (snappedA !== null) exitCueSec = Number(snappedA.toFixed(3));
    }
  }

  const handoffSec = Number((exitCueSec + buildupDurationSec).toFixed(3));

  // 5. Conservative pitch-preserving tempo alignment
  let tempoRatio = 1.0;
  const maxStretchPct = mode === 'dj' ? 0.12 : 0.08;
  if (dj.syncEnabled && bpmA && bpmB && confA >= 0.3 && confB >= 0.3) {
    let rawRatio = bpmA / bpmB;
    // Handle half-time / double-time gracefully
    if (rawRatio > 1.75) rawRatio /= 2;
    else if (rawRatio < 0.62) rawRatio *= 2;
    if (Math.abs(rawRatio - 1) <= maxStretchPct) {
      tempoRatio = Number(rawRatio.toFixed(4));
    }
  } else if (mode === 'dj' && Math.abs(dj.tempoOffsetPct) > 0.1) {
    tempoRatio = Number(Math.max(0.88, Math.min(1.12, 1 + dj.tempoOffsetPct / 100)).toFixed(4));
  }

  // 6. Strategy selection
  const vocalRisk = Math.max(analysisA?.vocalRatioOutro ?? 0.35, analysisB?.vocalRatioIntro ?? 0.35);
  let strategy: MixStudioStrategy;
  if (style !== 'intelligent') {
    strategy = style;
  } else if (useLoopExtension) {
    strategy = 'loop-extension';
  } else if (analysisConfidence < 0.25 && (!bpmA || !bpmB)) {
    strategy = 'clean-fallback';
  } else if (vocalRisk >= 0.65) {
    strategy = 'filter-sweep';
  } else if (bpmA && bpmB && Math.abs(bpmA - bpmB) / Math.max(bpmA, bpmB) <= 0.1) {
    strategy = 'bass-swap';
  } else {
    strategy = 'energy-buildup';
  }

  // 7. Loudness compensation
  const lufsA = analysisA?.loudnessLufs ?? -14;
  const lufsB = analysisB?.loudnessLufs ?? -14;
  const gainCompensationDb = Number(Math.max(-5, Math.min(4, lufsA - lufsB)).toFixed(2));

  const outgoingBassCutDb =
    strategy === 'bass-swap' || strategy === 'energy-buildup'
      ? -14
      : strategy === 'beat-blend'
        ? -10
        : strategy === 'filter-sweep'
          ? -12
          : -4;
  const incomingBassStartDb =
    strategy === 'bass-swap' || strategy === 'energy-buildup' ? -14 : strategy === 'beat-blend' ? -9 : -3;
  const outgoingHighPassHz =
    strategy === 'filter-sweep' ? 520 : strategy === 'bass-swap' || strategy === 'energy-buildup' ? 280 : 120;
  const echoOutWetGain =
    strategy === 'echo-out' ? Math.max(0.22, dj.fxEchoWet) : dj.fxEchoWet;

  const reasonParts: string[] = [];
  if (useLoopExtension) {
    reasonParts.push(`${loopRegion?.bars}-bar loop extension into landing cue`);
  } else {
    reasonParts.push(`${targetBars}-bar natural buildup (${buildupDurationSec.toFixed(1)}s) landing at ${resolvedLandingCueSec.toFixed(1)}s`);
  }
  if (tempoRatio !== 1.0 && bpmA && bpmB) {
    reasonParts.push(`tempo synced ${Math.round(bpmB)}→${Math.round(bpmA)} BPM`);
  }
  if (beatAligned) {
    reasonParts.push(`snapped to ${cueSnapMode}`);
  }

  return {
    id: `btc_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
    deckATrackId: deckA.id,
    deckBTrackId: deckB.id,
    capabilitiesA,
    capabilitiesB,
    requestedLandingCueSec,
    resolvedLandingCueSec,
    snapMode: cueSnapMode,
    snapDeltaSec,
    exitCueSec,
    buildupStartSec,
    buildupDurationSec,
    buildupBars: targetBars,
    handoffSec,
    strategy,
    tempoRatio,
    preservePitch: true,
    beatAligned,
    useLoopExtension,
    loopRegion,
    outgoingBassCutDb,
    incomingBassStartDb,
    outgoingHighPassHz,
    echoOutWetGain,
    gainCompensationDb,
    bpmA,
    bpmB,
    keyA: analysisA?.key?.camelot ?? null,
    keyB: analysisB?.key?.camelot ?? null,
    analysisConfidence,
    reason: reasonParts.join(' · ')
  };
}
