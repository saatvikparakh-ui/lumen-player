import React, { useState, useEffect, useMemo, useRef } from 'react';
import {
  Play,
  Square,
  Sliders,
  Sparkles,
  ArrowLeftRight,
  Save,
  Share2,
  Download,
  FolderOpen,
  Plus,
  Trash2,
  Copy,
  Check,
  Repeat,
  Bookmark,
  Wand2,
  AlertCircle,
  Loader2,
  Radio,
  Music2
} from 'lucide-react';
import type { CustomPlaylist, Track } from '../../../types/music';
import type { TrackAnalysis } from '../../../services/automix/autoMixTypes';
import {
  DEFAULT_DJ_CONTROLS,
  type BuildupLengthPreset,
  type CueSnapMode,
  type DjControlState,
  type MixStudioMode,
  type MixStudioStyleChoice,
  type SavedMixProject
} from '../../../services/mixstudio/mixStudioTypes';
import {
  detectTrackCapabilities,
  planBuildToCueTransition
} from '../../../services/mixstudio/buildToCuePlanner';
import { MixProjectStore } from '../../../services/mixstudio/mixProjectStore';
import {
  MixStudioAudioEngine,
  type MixStudioPlaybackSnapshot
} from '../../../services/mixstudio/mixStudioAudioEngine';
import { CoverImage } from '../../common/CoverImage';
import { WatchSoundService } from '../../../services/watchSoundService';
import { MixStudioTrackPickerModal } from './MixStudioTrackPickerModal';

interface Props {
  playlists: CustomPlaylist[];
  suggestedTracks: Track[];
  currentTrack: Track | null;
  dominantColor: string;
  initialProjectId?: string | null;
  onClearInitialProject?: () => void;
  onShareMixProject?: (project: SavedMixProject) => void;
}

function fmtTime(sec: number): string {
  if (!Number.isFinite(sec) || sec < 0) return '0:00';
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  return `${m}:${s < 10 ? '0' : ''}${s}`;
}

// Deterministic visual waveform bars seeded from track ID + energy profile (zero extra audio download!)
function buildVisualWaveformBars(trackId: string, analysis: TrackAnalysis | null, count = 64): number[] {
  let hash = 2166136261;
  for (let i = 0; i < trackId.length; i++) {
    hash ^= trackId.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  const bars: number[] = [];
  for (let i = 0; i < count; i++) {
    hash = Math.imul(hash ^ (i * 37), 16777619);
    const n = ((hash >>> 0) % 1000) / 1000;
    const pos = i / Math.max(1, count - 1);
    // Natural song envelope: softer intro/outro, stronger chorus middle
    const env = pos < 0.12 ? 0.45 + pos * 3 : pos > 0.88 ? 0.45 + (1 - pos) * 3 : 0.72 + Math.sin(pos * Math.PI * 3) * 0.22;
    const energyBias = analysis?.energyProfile?.[Math.floor(pos * (analysis.energyProfile.length || 1))] ?? env;
    bars.push(Math.max(0.16, Math.min(1, 0.25 + n * 0.55 * energyBias + env * 0.25)));
  }
  return bars;
}

const MIX_DRAFT_STORAGE_KEY = 'lumen_mix_studio_draft_v1';

interface MixStudioDraft {
  mode: MixStudioMode;
  activeProjectId: string | null;
  projectName: string;
  deckA: Track | null;
  deckB: Track | null;
  landingCueSec: number;
  exitCueSec: number | null;
  buildupPreset: BuildupLengthPreset;
  customBuildupBars: number;
  cueSnapMode: CueSnapMode;
  style: MixStudioStyleChoice;
  djControls: DjControlState;
}

function loadMixStudioDraft(): Partial<MixStudioDraft> | null {
  try {
    const raw = localStorage.getItem(MIX_DRAFT_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
}

export const MixStudioView: React.FC<Props> = ({
  playlists,
  suggestedTracks,
  currentTrack,
  dominantColor,
  initialProjectId,
  onClearInitialProject,
  onShareMixProject
}) => {
  const initialDraft = useMemo(() => (initialProjectId ? null : loadMixStudioDraft()), []);

  const [mode, setMode] = useState<MixStudioMode>(() => initialDraft?.mode || 'simple');
  const [activeDjTool, setActiveDjTool] = useState<'mix' | 'eq' | 'loop' | 'fx' | 'cues'>('mix');
  const [activeProjectId, setActiveProjectId] = useState<string | null>(() => initialDraft?.activeProjectId ?? null);
  const [projectName, setProjectName] = useState<string>(() => initialDraft?.projectName || '');

  // Decks (independent of main player queue; Deck B starts EMPTY until user picks a song!)
  const [deckA, setDeckA] = useState<Track | null>(() => initialDraft?.deckA ?? currentTrack ?? null);
  const [deckB, setDeckB] = useState<Track | null>(() => initialDraft?.deckB ?? null);
  const [analysisA, setAnalysisA] = useState<TrackAnalysis | null>(null);
  const [analysisB, setAnalysisB] = useState<TrackAnalysis | null>(null);
  const [isAnalyzing, setIsAnalyzing] = useState(false);
  const [hasManualEdits, setHasManualEdits] = useState(false);
  const [analysisNotice, setAnalysisNotice] = useState<string | null>(null);
  const prevPlanSummaryRef = useRef<{ landing: number; exit: number; strategy: string } | null>(null);

  // Build-to-Cue controls (restored from draft across tab switches)
  const [landingCueSec, setLandingCueSec] = useState<number>(() =>
    typeof initialDraft?.landingCueSec === 'number' ? initialDraft.landingCueSec : 48
  );
  const [exitCueSec, setExitCueSec] = useState<number | null>(() =>
    typeof initialDraft?.exitCueSec === 'number' ? initialDraft.exitCueSec : null
  );
  const [buildupPreset, setBuildupPreset] = useState<BuildupLengthPreset>(() => initialDraft?.buildupPreset || 'auto');
  const [customBuildupBars, setCustomBuildupBars] = useState<number>(() =>
    typeof initialDraft?.customBuildupBars === 'number' ? initialDraft.customBuildupBars : 8
  );
  const [cueSnapMode, setCueSnapMode] = useState<CueSnapMode>(() => initialDraft?.cueSnapMode || 'downbeat');
  const [style, setStyle] = useState<MixStudioStyleChoice>(() => initialDraft?.style || 'intelligent');
  const [djControls, setDjControls] = useState<DjControlState>(() =>
    initialDraft?.djControls
      ? {
          ...DEFAULT_DJ_CONTROLS,
          ...initialDraft.djControls,
          eqA: { ...DEFAULT_DJ_CONTROLS.eqA, ...(initialDraft.djControls.eqA || {}) },
          eqB: { ...DEFAULT_DJ_CONTROLS.eqB, ...(initialDraft.djControls.eqB || {}) }
        }
      : { ...DEFAULT_DJ_CONTROLS }
  );

  // Auto-persist active Mix Studio draft so switching tabs or listening to another song never loses work
  useEffect(() => {
    try {
      const draft: MixStudioDraft = {
        mode,
        activeProjectId,
        projectName,
        deckA,
        deckB,
        landingCueSec,
        exitCueSec,
        buildupPreset,
        customBuildupBars,
        cueSnapMode,
        style,
        djControls
      };
      localStorage.setItem(MIX_DRAFT_STORAGE_KEY, JSON.stringify(draft));
    } catch {}
  }, [mode, activeProjectId, projectName, deckA, deckB, landingCueSec, exitCueSec, buildupPreset, customBuildupBars, cueSnapMode, style, djControls]);

  // Playback snapshot from isolated MixStudioAudioEngine
  const [engineSnap, setEngineSnap] = useState<MixStudioPlaybackSnapshot>(() => MixStudioAudioEngine.getSnapshot());

  // Modals / Drawers
  const [pickerDeck, setPickerDeck] = useState<'A' | 'B' | null>(null);
  const [savedProjects, setSavedProjects] = useState<SavedMixProject[]>(() => MixProjectStore.listProjects());
  const [showSavedDrawer, setShowSavedDrawer] = useState(false);
  const [importCodeInput, setImportCodeInput] = useState('');
  const [toast, setToast] = useState<string | null>(null);
  const [isExportingWav, setIsExportingWav] = useState(false);

  const waveformARef = useRef<HTMLDivElement | null>(null);
  const waveformRef = useRef<HTMLDivElement | null>(null);

  const showToast = (msg: string) => {
    setToast(msg);
    window.setTimeout(() => setToast((prev) => (prev === msg ? null : prev)), 2800);
  };

  // Subscribe to MixStudioAudioEngine + release audio ownership cleanly on unmount
  useEffect(() => {
    const unsubAudio = MixStudioAudioEngine.subscribe(setEngineSnap);
    const unsubStore = MixProjectStore.subscribe(() => setSavedProjects(MixProjectStore.listProjects()));
    return () => {
      unsubAudio();
      unsubStore();
      MixStudioAudioEngine.releaseAudioOwnership(false);
    };
  }, []);

  // Load project if opened from "My Mixes" playlist in Library!
  useEffect(() => {
    if (!initialProjectId) return;
    const proj = MixProjectStore.getProject(initialProjectId);
    if (proj) {
      loadProjectIntoStudio(proj);
      showToast(`Loaded "${proj.name}" from My Mixes`);
    }
    onClearInitialProject?.();
  }, [initialProjectId]);

  // Background musical analysis when Deck A or Deck B changes
  useEffect(() => {
    let cancelled = false;
    setAnalysisA(null);
    setAnalysisB(null);
    setAnalysisNotice(null);
    const run = async () => {
      if (!deckA && !deckB) return;
      setIsAnalyzing(true);
      const [aRes, bRes] = await Promise.all([
        deckA ? MixStudioAudioEngine.analyzeTrackForStudio(deckA) : Promise.resolve(null),
        deckB ? MixStudioAudioEngine.analyzeTrackForStudio(deckB) : Promise.resolve(null)
      ]);
      if (!cancelled) {
        setAnalysisA(aRes);
        setAnalysisB(bRes);
        setIsAnalyzing(false);
      }
    };
    void run();
    return () => {
      cancelled = true;
    };
  }, [deckA?.id, deckB?.id]);

  // Compute deterministic Build-to-Cue plan
  const plan = useMemo(() => {
    if (!deckA || !deckB) return null;
    return planBuildToCueTransition({
      deckA,
      deckB,
      analysisA,
      analysisB,
      requestedLandingCueSec: landingCueSec,
      requestedExitCueSec: exitCueSec,
      buildupPreset,
      customBuildupBars,
      cueSnapMode,
      style,
      mode,
      djControls
    });
  }, [deckA, deckB, analysisA, analysisB, landingCueSec, exitCueSec, buildupPreset, customBuildupBars, cueSnapMode, style, mode, djControls]);

  const analysisState: 'analyzing' | 'analyzed' | 'provisional' | 'fallback' = useMemo(() => {
    if (isAnalyzing) return 'analyzing';
    if (plan?.strategy === 'clean-fallback') return 'fallback';
    if (analysisA && analysisB) return 'analyzed';
    return 'provisional';
  }, [isAnalyzing, analysisA, analysisB, plan?.strategy]);

  // Surface a clear notice whenever background analysis updates a provisional plan
  useEffect(() => {
    if (!plan) return;
    const current = {
      landing: Math.round(plan.resolvedLandingCueSec),
      exit: Math.round(plan.exitCueSec),
      strategy: plan.strategy
    };
    const prev = prevPlanSummaryRef.current;
    if (prev && (analysisA || analysisB) && !isAnalyzing && !hasManualEdits) {
      const diffs: string[] = [];
      if (prev.exit !== current.exit) diffs.push(`Deck A ${fmtTime(prev.exit)} → ${fmtTime(current.exit)}`);
      if (prev.landing !== current.landing) diffs.push(`Deck B ${fmtTime(prev.landing)} → ${fmtTime(current.landing)}`);
      if (prev.strategy !== current.strategy) diffs.push(`Style: ${prev.strategy.replace('-', ' ')} → ${current.strategy.replace('-', ' ')}`);
      if (diffs.length > 0) {
        setAnalysisNotice(`Plan updated after beat analysis: ${diffs.join(' • ')}`);
      }
    }
    prevPlanSummaryRef.current = current;
  }, [plan?.resolvedLandingCueSec, plan?.exitCueSec, plan?.strategy, analysisA, analysisB, isAnalyzing, hasManualEdits]);

  const deckADuration = Math.max(20, analysisA?.durationSec || deckA?.duration || 180);
  const deckBDuration = Math.max(20, analysisB?.durationSec || deckB?.duration || 180);
  const waveformBarsA = useMemo(
    () => buildVisualWaveformBars(deckA?.id || 'emptyA', analysisA, 64),
    [deckA?.id, analysisA]
  );
  const waveformBars = useMemo(
    () => buildVisualWaveformBars(deckB?.id || 'empty', analysisB, 64),
    [deckB?.id, analysisB]
  );

  const canExportWav = useMemo(() => {
    if (!deckA || !deckB) return false;
    return detectTrackCapabilities(deckA).canExportAudio && detectTrackCapabilities(deckB).canExportAudio;
  }, [deckA, deckB]);

  const loadProjectIntoStudio = (proj: SavedMixProject) => {
    setActiveProjectId(proj.id);
    setProjectName(proj.name);
    setDeckA(proj.deckA);
    setDeckB(proj.deckB);
    setLandingCueSec(proj.landingCueSec);
    setExitCueSec(proj.exitCueSec);
    setBuildupPreset(proj.buildupPreset);
    setCustomBuildupBars(proj.customBuildupBars);
    setCueSnapMode(proj.cueSnapMode);
    setStyle(proj.style);
    setDjControls(proj.djControls);
    setShowSavedDrawer(false);
  };

  const handleSwapDecks = () => {
    WatchSoundService.playTick(1.1);
    const prevA = deckA;
    setDeckA(deckB);
    setDeckB(prevA);
  };

  const handleWaveformAPointer = (clientX: number) => {
    const el = waveformARef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const ratio = Math.max(0.03, Math.min(0.95, (clientX - rect.left) / Math.max(1, rect.width)));
    setHasManualEdits(true);
    setAnalysisNotice(null);
    setExitCueSec(Number((ratio * deckADuration).toFixed(1)));
  };

  const handleWaveformPointer = (clientX: number) => {
    const el = waveformRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const ratio = Math.max(0.05, Math.min(0.95, (clientX - rect.left) / Math.max(1, rect.width)));
    setHasManualEdits(true);
    setAnalysisNotice(null);
    setLandingCueSec(Number((ratio * deckBDuration).toFixed(1)));
  };

  const handleUpdateDj = (patch: Partial<DjControlState>) => {
    setDjControls((prev) => {
      const next: DjControlState = {
        ...prev,
        ...patch,
        eqA: { ...prev.eqA, ...(patch.eqA || {}) },
        eqB: { ...prev.eqB, ...(patch.eqB || {}) }
      };
      MixStudioAudioEngine.updateDjControls(next);
      return next;
    });
  };

  const handlePreviewMix = () => {
    if (!deckA || !deckB || !plan) return;
    WatchSoundService.playTick(1.15);
    if (engineSnap.status === 'previewing') {
      MixStudioAudioEngine.stop();
      return;
    }
    void MixStudioAudioEngine.executeBuildToCue(deckA, deckB, plan, true);
  };

  const handleBuildAndMix = () => {
    if (!deckA || !deckB || !plan) return;
    WatchSoundService.playTick(1.3);
    if (engineSnap.status === 'mixing') {
      MixStudioAudioEngine.stop();
      return;
    }
    void MixStudioAudioEngine.executeBuildToCue(deckA, deckB, plan, false);
  };

  const handleSaveToMyMixes = (): SavedMixProject | null => {
    if (!deckA || !deckB) return null;
    WatchSoundService.playTick(1.2);
    const saved = MixProjectStore.saveProject({
      id: activeProjectId || undefined,
      name: projectName.trim() || `${deckA.title} → ${deckB.title}`,
      deckA,
      deckB,
      landingCueSec: plan?.resolvedLandingCueSec ?? landingCueSec,
      exitCueSec,
      buildupPreset,
      customBuildupBars,
      cueSnapMode,
      style,
      djControls,
      lastPlan: plan
    });
    setActiveProjectId(saved.id);
    setProjectName(saved.name);
    showToast(`Saved "${saved.name}" to Library → My Mixes!`);
    return saved;
  };

  const handleShareMix = async () => {
    const saved = handleSaveToMyMixes();
    if (!saved) return;
    if (onShareMixProject) {
      onShareMixProject(saved);
    } else {
      showToast('Mix saved to My Mixes!');
    }
  };

  const handleImportSharedMix = () => {
    if (!importCodeInput.trim()) return;
    const decoded = MixProjectStore.decodeSharePayload(importCodeInput);
    if (!decoded) {
      showToast('Invalid Lumen Mix code.');
      return;
    }
    const saved = MixProjectStore.saveProject({ ...decoded, id: undefined });
    loadProjectIntoStudio(saved);
    setImportCodeInput('');
    showToast(`Imported "${saved.name}" into My Mixes!`);
  };

  const handleExportLocalWav = async () => {
    if (!deckA || !deckB || !plan) return;
    if (!canExportWav) {
      showToast('WAV export is only enabled for local audio files. Save & Share Recipe works for all songs!');
      return;
    }
    const saved = handleSaveToMyMixes();
    if (!saved) return;
    setIsExportingWav(true);
    try {
      const blob = await MixStudioAudioEngine.exportAuthorizedLocalMixToWav(saved, plan);
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `${saved.name.replace(/[^a-z0-9\-_ ]/gi, '_')}.wav`;
      a.click();
      window.setTimeout(() => URL.revokeObjectURL(url), 4000);
      showToast('Exported 16-bit stereo WAV mix!');
    } catch (err: any) {
      showToast(err?.message || 'WAV export failed.');
    } finally {
      setIsExportingWav(false);
    }
  };

  const resolvedExitSec = plan?.exitCueSec ?? exitCueSec ?? Math.max(10, deckADuration - 24);
  const resolvedExitEndSec = Math.min(deckADuration, resolvedExitSec + (plan?.buildupDurationSec ?? 12));
  const exitStartPct = Math.max(0, Math.min(100, (resolvedExitSec / deckADuration) * 100));
  const exitEndPct = Math.max(exitStartPct, Math.min(100, (resolvedExitEndSec / deckADuration) * 100));

  const landingPct = Math.max(0, Math.min(100, ((plan?.resolvedLandingCueSec ?? landingCueSec) / deckBDuration) * 100));
  const buildupStartPct = Math.max(0, Math.min(landingPct, ((plan?.buildupStartSec ?? Math.max(0, landingCueSec - 12)) / deckBDuration) * 100));

  return (
    <div className="fixed inset-0 z-10 overflow-y-auto overscroll-y-contain scrollbar-thin">
      <div className="w-full max-w-5xl mx-auto px-3.5 sm:px-6 pt-[78px] sm:pt-24 pb-52 sm:pb-36 space-y-3.5 sm:space-y-4 select-none animate-fadeIn">
      {/* Compact Top Control Bar: Simple | DJ Segmented Pill + Saved Mixes Drawer Button */}
      <div className="flex items-center justify-between gap-2">
        <div className="inline-flex p-1 rounded-full bg-[#0B0E17]/80 border border-white/15 backdrop-blur-2xl shadow-lg">
          {(['simple', 'dj'] as const).map((m) => (
            <button
              key={m}
              type="button"
              onClick={() => {
                WatchSoundService.playTick(1.0);
                setMode(m);
              }}
              className={`px-4 py-1.5 rounded-full text-xs font-bold transition-all cursor-pointer ${
                mode === m
                  ? 'bg-white text-black shadow-md'
                  : 'text-white/70 hover:text-white'
              }`}
            >
              {m === 'simple' ? 'Simple' : 'DJ'}
            </button>
          ))}
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => setShowSavedDrawer((prev) => !prev)}
            className="px-3.5 py-1.5 rounded-full bg-[#0B0E17]/80 hover:bg-white/15 border border-white/15 backdrop-blur-2xl text-xs font-semibold text-white/90 flex items-center gap-1.5 cursor-pointer shadow-lg"
          >
            <FolderOpen className="w-3.5 h-3.5 text-lumen-cyan" />
            <span>My Mixes ({savedProjects.length})</span>
          </button>
        </div>
      </div>

      {/* Toast Feedback */}
      {toast && (
        <div className="px-3.5 py-2 rounded-2xl bg-black/80 border border-lumen-cyan/40 text-xs text-cyan-200 flex items-center gap-2">
          <Sparkles className="w-3.5 h-3.5 text-lumen-cyan shrink-0" />
          <span>{toast}</span>
        </div>
      )}

      {/* Saved Mixes & Share Code Importer Drawer */}
      {showSavedDrawer && (
        <div className="p-4 rounded-3xl bg-[#0B0F1A]/95 border border-white/15 space-y-3 shadow-2xl">
          <div className="flex items-center justify-between">
            <div className="text-xs font-bold text-white">Saved Mixes (Synced to Library → My Mixes)</div>
            <button
              type="button"
              onClick={() => setShowSavedDrawer(false)}
              className="text-[11px] text-white/55 hover:text-white cursor-pointer"
            >
              Close
            </button>
          </div>

          <div className="flex gap-2">
            <input
              type="text"
              value={importCodeInput}
              onChange={(e) => setImportCodeInput(e.target.value)}
              placeholder="Paste a friend's Lumen Mix code..."
              className="flex-1 px-3 py-2 rounded-xl bg-black/50 border border-white/15 text-xs text-white placeholder-white/40 focus:outline-none focus:border-lumen-cyan"
            />
            <button
              type="button"
              onClick={handleImportSharedMix}
              className="px-3.5 py-2 rounded-xl bg-lumen-cyan text-black text-xs font-extrabold cursor-pointer shrink-0"
            >
              Import
            </button>
          </div>

          {savedProjects.length === 0 ? (
            <div className="py-4 text-center text-xs text-white/45">
              No saved mixes yet. Create a Build-to-Cue transition and tap Save!
            </div>
          ) : (
            <div className="space-y-1.5 max-h-56 overflow-y-auto no-scrollbar">
              {savedProjects.map((p) => (
                <div
                  key={p.id}
                  className="p-2.5 rounded-2xl bg-white/[0.04] border border-white/10 flex items-center justify-between gap-2"
                >
                  <button
                    type="button"
                    onClick={() => loadProjectIntoStudio(p)}
                    className="flex items-center gap-2.5 min-w-0 flex-1 text-left cursor-pointer"
                  >
                    <div className="w-9 h-9 rounded-lg overflow-hidden shrink-0">
                      <CoverImage src={p.deckB.artworkUrl} title={p.deckB.title} artist={p.deckB.artist} size={100} className="w-full h-full object-cover" />
                    </div>
                    <div className="min-w-0">
                      <div className="text-xs font-bold text-white truncate">{p.name}</div>
                      <div className="text-[10.5px] text-white/55 truncate">
                        Cue {fmtTime(p.landingCueSec)} · {p.style}
                      </div>
                    </div>
                  </button>
                  <div className="flex items-center gap-1 shrink-0">
                    <button
                      type="button"
                      onClick={() => {
                        const copy = MixProjectStore.duplicateProject(p.id);
                        if (copy) showToast(`Duplicated "${copy.name}"`);
                      }}
                      title="Duplicate"
                      className="p-1.5 rounded-lg bg-white/5 hover:bg-white/15 text-white/65 hover:text-white cursor-pointer"
                    >
                      <Copy className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        MixProjectStore.deleteProject(p.id);
                        showToast('Deleted mix');
                      }}
                      title="Delete"
                      className="p-1.5 rounded-lg bg-white/5 hover:bg-rose-500/20 text-white/65 hover:text-rose-300 cursor-pointer"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* DECK A & DECK B SELECTORS (Compact on Mobile, Dual-Deck Left/Right on Desktop) */}
      <div className="grid grid-cols-1 md:grid-cols-[1fr_auto_1fr] gap-2.5 items-center">
        {/* Deck A */}
        <div
          onClick={() => setPickerDeck('A')}
          role="button"
          tabIndex={0}
          className="p-3 rounded-2xl bg-black/55 hover:bg-black/65 border border-cyan-400/25 backdrop-blur-xl flex items-center gap-3 cursor-pointer transition-all"
        >
          <div className="w-12 h-12 rounded-xl overflow-hidden bg-black/50 border border-white/15 shrink-0">
            {deckA ? (
              <CoverImage src={deckA.artworkUrl} title={deckA.title} artist={deckA.artist} size={140} className="w-full h-full object-cover" />
            ) : (
              <div className="w-full h-full flex items-center justify-center text-white/30"><Music2 className="w-5 h-5" /></div>
            )}
          </div>
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-1.5">
              <span className="text-[9.5px] font-mono font-bold px-1.5 py-0.5 rounded bg-cyan-500/20 text-cyan-300">DECK A</span>
              {analysisA?.bpm && <span className="text-[10px] font-mono text-white/60">{Math.round(analysisA.bpm)} BPM</span>}
              {analysisA?.key?.camelot && <span className="text-[10px] font-mono text-cyan-300/80">{analysisA.key.camelot}</span>}
            </div>
            <div className="text-xs sm:text-sm font-bold text-white truncate mt-0.5">{deckA?.title || 'Choose Outgoing Song'}</div>
            <div className="text-[11px] text-white/60 truncate">{deckA?.artist || 'Tap to pick from library or search'}</div>
          </div>
          {mode === 'dj' && deckA && (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                void MixStudioAudioEngine.toggleLiveDeck(
                  'A',
                  deckA,
                  engineSnap.deckAPlaying ? undefined : Math.max(0, resolvedExitSec - 6),
                  analysisA?.bpm,
                  analysisB?.bpm,
                  analysisA?.beats
                );
              }}
              aria-label="Play or Pause Deck A Live"
              className={`w-9 h-9 rounded-full border flex items-center justify-center shrink-0 cursor-pointer transition-all ${
                engineSnap.deckAPlaying
                  ? 'bg-cyan-400 text-black border-cyan-300 shadow-[0_0_16px_rgba(34,211,238,0.65)]'
                  : 'bg-cyan-400/20 border-cyan-400/40 text-cyan-200 hover:bg-cyan-400/30'
              }`}
            >
              {engineSnap.deckAPlaying ? <Square className="w-3.5 h-3.5 fill-current" /> : <Play className="w-3.5 h-3.5 fill-current ml-0.5" />}
            </button>
          )}
        </div>

        {/* Swap Decks Button */}
        <button
          type="button"
          onClick={handleSwapDecks}
          aria-label="Swap Deck A and Deck B"
          className="mx-auto w-9 h-9 rounded-full bg-white/10 hover:bg-white/20 border border-white/15 flex items-center justify-center text-white/80 hover:text-white active:scale-95 transition-all cursor-pointer"
        >
          <ArrowLeftRight className="w-4 h-4" />
        </button>

        {/* Deck B */}
        <div
          onClick={() => setPickerDeck('B')}
          role="button"
          tabIndex={0}
          className="p-3 rounded-2xl bg-black/55 hover:bg-black/65 border border-pink-400/25 backdrop-blur-xl flex items-center gap-3 cursor-pointer transition-all"
        >
          <div className="w-12 h-12 rounded-xl overflow-hidden bg-black/50 border border-white/15 shrink-0">
            {deckB ? (
              <CoverImage src={deckB.artworkUrl} title={deckB.title} artist={deckB.artist} size={140} className="w-full h-full object-cover" />
            ) : (
              <div className="w-full h-full flex items-center justify-center text-white/30"><Music2 className="w-5 h-5" /></div>
            )}
          </div>
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-1.5">
              <span className="text-[9.5px] font-mono font-bold px-1.5 py-0.5 rounded bg-pink-500/20 text-pink-300">DECK B</span>
              {analysisB?.bpm && <span className="text-[10px] font-mono text-white/60">{Math.round(analysisB.bpm)} BPM</span>}
              {analysisB?.key?.camelot && <span className="text-[10px] font-mono text-pink-300/80">{analysisB.key.camelot}</span>}
            </div>
            <div className="text-xs sm:text-sm font-bold text-white truncate mt-0.5">{deckB?.title || 'Choose Incoming Song'}</div>
            <div className="text-[11px] text-white/60 truncate">{deckB?.artist || 'Tap to pick landing cue target'}</div>
          </div>
          {mode === 'dj' && deckB && (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                void MixStudioAudioEngine.toggleLiveDeck(
                  'B',
                  deckB,
                  engineSnap.deckBPlaying ? undefined : Math.max(0, plan?.buildupStartSec ?? landingCueSec),
                  analysisA?.bpm,
                  analysisB?.bpm,
                  analysisB?.beats
                );
              }}
              aria-label="Play or Pause Deck B Live"
              className={`w-9 h-9 rounded-full border flex items-center justify-center shrink-0 cursor-pointer transition-all ${
                engineSnap.deckBPlaying
                  ? 'bg-pink-400 text-black border-pink-300 shadow-[0_0_16px_rgba(236,72,153,0.65)]'
                  : 'bg-pink-400/20 border-pink-400/40 text-pink-200 hover:bg-pink-400/30'
              }`}
            >
              {engineSnap.deckBPlaying ? <Square className="w-3.5 h-3.5 fill-current" /> : <Play className="w-3.5 h-3.5 fill-current ml-0.5" />}
            </button>
          )}
        </div>
      </div>

      {/* DOMINANT INTERACTIVE DUAL-DECK WAVEFORM EDITOR (Deck A Start -> Deck B Landing) */}
      <div className="p-4 sm:p-5 rounded-3xl bg-black/60 border border-white/15 backdrop-blur-2xl space-y-3.5 shadow-2xl">
        {/* Shared Snap Controls + Deck A Transition Start Header */}
        <div className="flex items-center justify-between gap-2 flex-wrap">
          <div className="flex items-center gap-2 flex-wrap">
            <span className="text-xs font-bold text-white">Deck A Transition Start</span>
            <span className="px-2.5 py-0.5 rounded-full bg-cyan-500/20 border border-cyan-400/40 text-cyan-200 font-mono text-xs font-bold">
              {fmtTime(resolvedExitSec)}
            </span>
            <button
              type="button"
              onClick={() => setExitCueSec(null)}
              title="Reset Deck A to automatic outro detection"
              className={`px-2 py-0.5 rounded-full text-[10px] font-bold border cursor-pointer transition-colors ${
                exitCueSec === null
                  ? 'bg-cyan-500/20 border-cyan-400/50 text-cyan-200'
                  : 'bg-white/5 border-white/15 text-white/65 hover:text-white'
              }`}
            >
              {exitCueSec === null ? 'Auto Outro' : 'Reset Auto'}
            </button>
            {plan && (
              <span className="text-[10.5px] font-mono text-white/60">
                Blend out {fmtTime(resolvedExitSec)} → {fmtTime(resolvedExitEndSec)}
              </span>
            )}
          </div>

          <div className="flex items-center gap-1.5 flex-wrap">
            {analysisState === 'analyzing' && (
              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold bg-cyan-500/15 border border-cyan-400/40 text-cyan-200">
                <Loader2 className="w-3 h-3 animate-spin" />
                Analyzing…
              </span>
            )}
            {analysisState === 'analyzed' && (
              <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-emerald-500/15 border border-emerald-400/40 text-emerald-300" title="Beat and phrase analysis complete">
                Analyzed
              </span>
            )}
            {analysisState === 'provisional' && (
              <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-amber-500/15 border border-amber-400/40 text-amber-200" title="Estimated from track metadata while analysis runs">
                Provisional
              </span>
            )}
            {analysisState === 'fallback' && (
              <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-white/10 border border-white/20 text-white/75" title="Using safe clean crossfade fallback">
                Fallback
              </span>
            )}
            {hasManualEdits && (
              <button
                type="button"
                onClick={() => {
                  setHasManualEdits(false);
                  setExitCueSec(null);
                  setAnalysisNotice(null);
                }}
                title="Manual edits are locked. Click to unlock auto-planning."
                className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-pink-500/20 border border-pink-400/45 text-pink-200 cursor-pointer"
              >
                Locked
              </button>
            )}
            {(['downbeat', 'beat', 'exact'] as const).map((snap) => (
              <button
                key={snap}
                type="button"
                onClick={() => setCueSnapMode(snap)}
                className={`px-2 py-0.5 rounded-lg text-[10px] font-bold border cursor-pointer ${
                  cueSnapMode === snap
                    ? 'bg-lumen-cyan/20 border-lumen-cyan/50 text-lumen-cyan'
                    : 'bg-white/5 border-white/10 text-white/55 hover:text-white'
                }`}
              >
                {snap === 'downbeat' ? 'Bar Snap' : snap === 'beat' ? 'Beat' : 'Exact'}
              </button>
            ))}
          </div>
        </div>

        {/* Deck A Touch-safe Waveform Scrubbing Canvas */}
        {analysisNotice && (
          <div className="mb-2 px-3 py-1.5 rounded-xl bg-amber-500/15 border border-amber-400/35 text-[11px] text-amber-100 flex items-center justify-between gap-2">
            <span>{analysisNotice}</span>
            <button
              type="button"
              onClick={() => setAnalysisNotice(null)}
              aria-label="Dismiss analysis update notice"
              className="text-amber-200/80 hover:text-white font-bold px-1 cursor-pointer"
            >
              ×
            </button>
          </div>
        )}
        <div
          ref={waveformARef}
          onPointerDown={(e) => {
            (e.currentTarget as HTMLDivElement).setPointerCapture(e.pointerId);
            handleWaveformAPointer(e.clientX);
          }}
          onPointerMove={(e) => {
            if (e.buttons === 1) handleWaveformAPointer(e.clientX);
          }}
          className="relative h-20 sm:h-24 rounded-2xl bg-black/55 border border-cyan-400/20 px-2 py-2.5 flex items-center gap-[2px] cursor-ew-resize touch-none overflow-hidden"
          aria-label="Deck A Waveform Transition Start Editor"
        >
          {/* Planned Transition-Out Highlight Region */}
          <div
            className="absolute top-0 bottom-0 bg-gradient-to-r from-cyan-400/30 via-cyan-400/20 to-pink-500/20 border-r border-pink-400/40 pointer-events-none"
            style={{
              left: `${exitStartPct}%`,
              width: `${Math.max(1.5, exitEndPct - exitStartPct)}%`
            }}
          />

          {/* Waveform Bars A */}
          {waveformBarsA.map((h, i) => {
            const barPct = (i / waveformBarsA.length) * 100;
            const beforeExit = barPct < exitStartPct;
            const inBlendOut = barPct >= exitStartPct && barPct <= exitEndPct;
            return (
              <div
                key={i}
                className="flex-1 rounded-full transition-colors"
                style={{
                  height: `${Math.round(h * 100)}%`,
                  background: inBlendOut
                    ? 'linear-gradient(180deg, #22d3ee, #ec4899)'
                    : beforeExit
                      ? 'rgba(34, 211, 238, 0.55)'
                      : 'rgba(255, 255, 255, 0.20)'
                }}
              />
            );
          })}

          {/* Active DJ Loop Region Highlight on Deck A */}
          {djControls.loopDeckA?.active && (
            <div
              className="absolute top-0 bottom-0 bg-amber-400/25 border-x-2 border-amber-400/90 pointer-events-none z-10"
              style={{
                left: `${Math.max(0, Math.min(100, (djControls.loopDeckA.startSec / deckADuration) * 100))}%`,
                width: `${Math.max(1.5, ((djControls.loopDeckA.endSec - djControls.loopDeckA.startSec) / deckADuration) * 100)}%`
              }}
            >
              <div className="absolute bottom-0.5 left-1 px-1 rounded bg-amber-400 text-[8px] font-black text-black">
                LOOP
              </div>
            </div>
          )}

          {/* Live Moving Playhead A */}
          {engineSnap.deckAPlaying && engineSnap.deckATimeSec > 0 && (
            <div
              className="absolute top-0 bottom-0 w-0.5 bg-white shadow-[0_0_8px_rgba(255,255,255,0.95)] pointer-events-none z-20"
              style={{ left: `${Math.max(0, Math.min(100, (engineSnap.deckATimeSec / deckADuration) * 100))}%` }}
            />
          )}

          {/* Exact Transition Start Pin on Deck A */}
          <div
            className="absolute top-0 bottom-0 w-0.5 bg-cyan-400 shadow-[0_0_12px_rgba(34,211,238,0.9)] pointer-events-none"
            style={{ left: `${exitStartPct}%` }}
          >
            <div className="absolute -top-0.5 -translate-x-1/2 px-1.5 py-0.5 rounded bg-cyan-400 text-[9px] font-black text-black">
              START
            </div>
          </div>
        </div>

        {/* Deck A Fine Slider + Audition Cue */}
        <div className="flex items-center gap-3 pb-1 border-b border-white/10">
          <span className="text-[10px] font-mono text-white/50">0:00</span>
          <input
            type="range"
            min={5}
            max={Math.max(10, Math.floor(deckADuration - 5))}
            step={0.5}
            value={resolvedExitSec}
            onChange={(e) => setExitCueSec(parseFloat(e.target.value))}
            aria-label="Deck A Transition Start Timestamp"
            className="flex-1 accent-cyan-400 h-1.5 bg-white/15 rounded-full cursor-pointer"
          />
          <span className="text-[10px] font-mono text-white/50">{fmtTime(deckADuration)}</span>
          {deckA && (
            <button
              type="button"
              onClick={() => {
                if (engineSnap.status === 'playing_deck_a') MixStudioAudioEngine.stop();
                else void MixStudioAudioEngine.playSingleDeckAt('A', deckA, Math.max(0, resolvedExitSec - 2));
              }}
              className="px-2.5 py-1 rounded-lg bg-cyan-500/15 hover:bg-cyan-500/25 border border-cyan-400/30 text-[10.5px] font-bold text-cyan-200 cursor-pointer shrink-0"
            >
              {engineSnap.status === 'playing_deck_a' ? 'Stop Cue' : 'Hear Cue'}
            </button>
          )}
        </div>

        {/* Deck B Landing Cue Header */}
        <div className="flex items-center justify-between gap-2 flex-wrap">
          <div className="flex items-center gap-2 flex-wrap">
            <span className="text-xs font-bold text-white">Deck B Landing Cue</span>
            <span className="px-2.5 py-0.5 rounded-full bg-pink-500/20 border border-pink-400/40 text-pink-200 font-mono text-xs font-bold">
              {fmtTime(plan?.resolvedLandingCueSec ?? landingCueSec)}
            </span>
            {plan && (
              <span className="text-[10.5px] font-mono text-cyan-300/90">
                Buildup {fmtTime(plan.buildupStartSec)} → {fmtTime(plan.resolvedLandingCueSec)} ({plan.buildupBars} bars)
              </span>
            )}
          </div>
        </div>

        {/* Deck B Touch-safe Waveform Scrubbing Canvas */}
        <div
          ref={waveformRef}
          onPointerDown={(e) => {
            (e.currentTarget as HTMLDivElement).setPointerCapture(e.pointerId);
            handleWaveformPointer(e.clientX);
          }}
          onPointerMove={(e) => {
            if (e.buttons === 1) handleWaveformPointer(e.clientX);
          }}
          className="relative h-20 sm:h-24 rounded-2xl bg-black/55 border border-pink-400/20 px-2 py-2.5 flex items-center gap-[2px] cursor-ew-resize touch-none overflow-hidden"
          aria-label="Deck B Waveform Landing Cue Editor"
        >
          {/* Planned Buildup Highlight Region */}
          <div
            className="absolute top-0 bottom-0 bg-gradient-to-r from-cyan-400/15 via-cyan-400/25 to-pink-500/30 border-l border-cyan-300/50 pointer-events-none"
            style={{
              left: `${buildupStartPct}%`,
              width: `${Math.max(1.5, landingPct - buildupStartPct)}%`
            }}
          />

          {/* Waveform Bars */}
          {waveformBars.map((h, i) => {
            const barPct = (i / waveformBars.length) * 100;
            const inBuildup = barPct >= buildupStartPct && barPct <= landingPct;
            const afterCue = barPct > landingPct;
            return (
              <div
                key={i}
                className="flex-1 rounded-full transition-colors"
                style={{
                  height: `${Math.round(h * 100)}%`,
                  background: inBuildup
                    ? 'linear-gradient(180deg, #22d3ee, #ec4899)'
                    : afterCue
                      ? 'rgba(236, 72, 153, 0.55)'
                      : 'rgba(255, 255, 255, 0.24)'
                }}
              />
            );
          })}

          {/* Live Moving Playhead B */}
          {engineSnap.deckBPlaying && engineSnap.deckBTimeSec > 0 && (
            <div
              className="absolute top-0 bottom-0 w-0.5 bg-white shadow-[0_0_8px_rgba(255,255,255,0.95)] pointer-events-none z-20"
              style={{ left: `${Math.max(0, Math.min(100, (engineSnap.deckBTimeSec / deckBDuration) * 100))}%` }}
            />
          )}

          {/* Exact Landing Cue Pin */}
          <div
            className="absolute top-0 bottom-0 w-0.5 bg-pink-400 shadow-[0_0_12px_rgba(236,72,153,0.9)] pointer-events-none"
            style={{ left: `${landingPct}%` }}
          >
            <div className="absolute -top-0.5 -translate-x-1/2 px-1.5 py-0.5 rounded bg-pink-500 text-[9px] font-black text-black">
              CUE
            </div>
          </div>
        </div>

        {/* Fine Cue Slider + Audition Cue */}
        <div className="flex items-center gap-3">
          <span className="text-[10px] font-mono text-white/50">0:00</span>
          <input
            type="range"
            min={5}
            max={Math.max(10, Math.floor(deckBDuration - 5))}
            step={0.5}
            value={landingCueSec}
            onChange={(e) => setLandingCueSec(parseFloat(e.target.value))}
            aria-label="Landing Cue Timestamp"
            className="flex-1 accent-pink-400 h-1.5 bg-white/15 rounded-full cursor-pointer"
          />
          <span className="text-[10px] font-mono text-white/50">{fmtTime(deckBDuration)}</span>
          {deckB && (
            <button
              type="button"
              onClick={() => {
                if (engineSnap.status === 'playing_deck_b') MixStudioAudioEngine.stop();
                else void MixStudioAudioEngine.playSingleDeckAt('B', deckB, plan?.resolvedLandingCueSec ?? landingCueSec);
              }}
              className="px-2.5 py-1 rounded-lg bg-white/10 hover:bg-white/20 text-[10.5px] font-bold text-white cursor-pointer shrink-0"
            >
              {engineSnap.status === 'playing_deck_b' ? 'Stop Cue' : 'Hear Cue'}
            </button>
          )}
        </div>

        {/* Buildup Length & Transition Style (Clean in Simple Mode, shared with DJ Mode) */}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
          <div className="space-y-1.5">
            <div className="text-[11px] font-semibold text-white/70">Buildup Length</div>
            <div className="flex flex-wrap gap-1.5">
              {(['auto', 'short', 'medium', 'long'] as const).map((preset) => (
                <button
                  key={preset}
                  type="button"
                  onClick={() => setBuildupPreset(preset)}
                  className={`px-2.5 py-1.5 rounded-xl text-[11px] font-bold border capitalize cursor-pointer ${
                    buildupPreset === preset
                      ? 'bg-lumen-cyan/20 border-lumen-cyan text-lumen-cyan'
                      : 'bg-white/5 border-white/10 text-white/65 hover:text-white'
                  }`}
                >
                  {preset}
                </button>
              ))}
              {mode === 'dj' && (
                <button
                  type="button"
                  onClick={() => setBuildupPreset('custom')}
                  className={`px-2.5 py-1.5 rounded-xl text-[11px] font-bold border cursor-pointer ${
                    buildupPreset === 'custom'
                      ? 'bg-pink-500/20 border-pink-400 text-pink-300'
                      : 'bg-white/5 border-white/10 text-white/65 hover:text-white'
                  }`}
                >
                  {customBuildupBars} Bars
                </button>
              )}
            </div>
          </div>

          <div className="space-y-1.5">
            <div className="text-[11px] font-semibold text-white/70">Transition Style</div>
            <div className="flex flex-wrap gap-1.5">
              {(
                [
                  { id: 'intelligent', label: 'Intelligent' },
                  { id: 'bass-swap', label: 'Bass Swap' },
                  { id: 'energy-buildup', label: 'Buildup' },
                  { id: 'filter-sweep', label: 'Filter' },
                  { id: 'echo-out', label: 'Echo Out' }
                ] as Array<{ id: MixStudioStyleChoice; label: string }>
              ).map((st) => (
                <button
                  key={st.id}
                  type="button"
                  onClick={() => setStyle(st.id)}
                  className={`px-2.5 py-1.5 rounded-xl text-[11px] font-bold border cursor-pointer ${
                    style === st.id
                      ? 'bg-white text-black border-white'
                      : 'bg-white/5 border-white/10 text-white/65 hover:text-white'
                  }`}
                >
                  {st.label}
                </button>
              ))}
            </div>
          </div>
        </div>

        {/* Plan Summary Line */}
        {plan && (
          <div className="px-3 py-2 rounded-xl bg-white/[0.04] border border-white/10 text-[11px] text-white/75 flex items-center justify-between gap-2 flex-wrap">
            <span>{plan.reason}</span>
            <span className="font-mono text-[10px] text-lumen-cyan uppercase">{plan.strategy}</span>
          </div>
        )}

        {/* Active Playback / Error Banner */}
        {engineSnap.errorMessage && (
          <div className="px-3 py-2 rounded-xl bg-rose-500/20 border border-rose-500/40 text-xs text-rose-200 flex items-center gap-2">
            <AlertCircle className="w-4 h-4 shrink-0" />
            <span>{engineSnap.errorMessage}</span>
          </div>
        )}

        {(engineSnap.status === 'previewing' || engineSnap.status === 'mixing' || engineSnap.status === 'preparing') && (
          <div className="space-y-1.5">
            <div className="flex items-center justify-between text-[11px] text-cyan-200 font-semibold">
              <span>{engineSnap.activeLabel}</span>
              <span className="font-mono">{Math.round(engineSnap.progress * 100)}%</span>
            </div>
            <div className="h-1.5 rounded-full bg-white/10 overflow-hidden">
              <div
                className="h-full bg-gradient-to-r from-cyan-400 to-pink-400 transition-all duration-150"
                style={{ width: `${Math.round(engineSnap.progress * 100)}%` }}
              />
            </div>
          </div>
        )}

        {/* PRIMARY ACTION ROW: Preview + Build & Mix */}
        <div className="grid grid-cols-2 gap-2.5 pt-1">
          <button
            type="button"
            disabled={!deckA || !deckB}
            onClick={handlePreviewMix}
            className="py-3 px-4 rounded-2xl bg-white/10 hover:bg-white/15 border border-white/20 text-white font-bold text-xs sm:text-sm flex items-center justify-center gap-2 active:scale-[0.98] transition-all cursor-pointer disabled:opacity-40"
          >
            {engineSnap.status === 'previewing' ? <Square className="w-4 h-4 fill-current" /> : <Play className="w-4 h-4 fill-current" />}
            <span>{engineSnap.status === 'previewing' ? 'Stop Preview' : 'Preview'}</span>
          </button>

          <button
            type="button"
            disabled={!deckA || !deckB}
            onClick={handleBuildAndMix}
            className="py-3 px-4 rounded-2xl text-black font-black text-xs sm:text-sm flex items-center justify-center gap-2 active:scale-[0.98] transition-all cursor-pointer disabled:opacity-40 shadow-lg"
            style={{
              background: `linear-gradient(135deg, ${dominantColor || '#22d3ee'}, #34d399)`
            }}
          >
            {engineSnap.status === 'mixing' ? <Square className="w-4 h-4 fill-current" /> : <Wand2 className="w-4 h-4" />}
            <span>{engineSnap.status === 'mixing' ? 'Stop Mix' : 'Build & Mix'}</span>
          </button>
        </div>

        {/* Save to My Mixes + Share Mix + Authorized Local WAV Export */}
        <div className="flex flex-wrap items-center gap-2 pt-2 border-t border-white/10">
          <input
            type="text"
            value={projectName}
            onChange={(e) => setProjectName(e.target.value)}
            placeholder={deckA && deckB ? `${deckA.title} → ${deckB.title}` : 'Mix name...'}
            className="flex-1 min-w-[160px] px-3 py-2 rounded-xl bg-black/45 border border-white/10 text-xs text-white placeholder-white/40 focus:outline-none focus:border-lumen-cyan"
          />
          <button
            type="button"
            disabled={!deckA || !deckB}
            onClick={handleSaveToMyMixes}
            className="px-3.5 py-2 rounded-xl bg-white/10 hover:bg-white/20 border border-white/15 text-xs font-bold text-white flex items-center gap-1.5 cursor-pointer disabled:opacity-40"
          >
            <Save className="w-3.5 h-3.5 text-lumen-cyan" />
            <span>Save to My Mixes</span>
          </button>
          <button
            type="button"
            disabled={!deckA || !deckB}
            onClick={handleShareMix}
            className="px-3.5 py-2 rounded-xl bg-lumen-cyan/15 hover:bg-lumen-cyan/25 border border-lumen-cyan/40 text-xs font-bold text-cyan-200 flex items-center gap-1.5 cursor-pointer disabled:opacity-40"
          >
            <Share2 className="w-3.5 h-3.5" />
            <span>Share Mix</span>
          </button>
          <button
            type="button"
            disabled={!deckA || !deckB || isExportingWav}
            onClick={handleExportLocalWav}
            title={
              canExportWav
                ? 'Render and download uncompressed 16-bit stereo WAV'
                : 'WAV export is only enabled for local / personal-server audio files'
            }
            className={`px-3 py-2 rounded-xl border text-xs font-bold flex items-center gap-1.5 cursor-pointer ${
              canExportWav
                ? 'bg-emerald-500/20 border-emerald-400/40 text-emerald-200 hover:bg-emerald-500/30'
                : 'bg-white/[0.03] border-white/10 text-white/40'
            }`}
          >
            {isExportingWav ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Download className="w-3.5 h-3.5" />}
            <span>WAV</span>
          </button>
        </div>
      </div>

      {/* DJ MODE EXPANDABLE TOOL PANELS (Hidden in Simple Mode; single expanded panel on Mobile & Desktop) */}
      {mode === 'dj' && (
        <div className="p-4 rounded-3xl bg-black/60 border border-white/15 backdrop-blur-2xl space-y-4">
          <div className="grid grid-cols-5 gap-1.5">
            {(
              [
                { id: 'mix', label: 'Mix', icon: Sliders },
                { id: 'eq', label: 'EQ', icon: Radio },
                { id: 'loop', label: 'Loop', icon: Repeat },
                { id: 'fx', label: 'FX', icon: Sparkles },
                { id: 'cues', label: 'Cues', icon: Bookmark }
              ] as const
            ).map((tool) => {
              const Icon = tool.icon;
              const active = activeDjTool === tool.id;
              return (
                <button
                  key={tool.id}
                  type="button"
                  onClick={() => setActiveDjTool(tool.id)}
                  className={`py-2 px-2 rounded-xl text-[11px] font-bold flex items-center justify-center gap-1 border cursor-pointer ${
                    active
                      ? 'bg-lumen-cyan/20 border-lumen-cyan/60 text-lumen-cyan'
                      : 'bg-white/[0.04] border-white/10 text-white/65 hover:text-white'
                  }`}
                >
                  <Icon className="w-3.5 h-3.5 shrink-0" />
                  <span>{tool.label}</span>
                </button>
              );
            })}
          </div>

          {/* MIX PANEL: Crossfader, Sync, Tempo, Quantize */}
          {activeDjTool === 'mix' && (
            <div className="space-y-3">
              <div className="space-y-1">
                <div className="flex justify-between text-[11px] font-mono text-white/70">
                  <span className="text-cyan-300 font-bold">DECK A</span>
                  <span>Crossfader ({Math.round(djControls.crossfader * 100)}%)</span>
                  <span className="text-pink-300 font-bold">DECK B</span>
                </div>
                <input
                  type="range"
                  min={0}
                  max={1}
                  step={0.01}
                  value={djControls.crossfader}
                  onChange={(e) => handleUpdateDj({ crossfader: parseFloat(e.target.value) })}
                  className="w-full accent-lumen-cyan h-2 bg-white/15 rounded-full cursor-pointer"
                />
              </div>

              <div className="space-y-1">
                <div className="flex justify-between text-[11px] font-mono text-white/70">
                  <span>Deck B Tempo Offset</span>
                  <span>{djControls.tempoOffsetPct >= 0 ? `+${djControls.tempoOffsetPct}%` : `${djControls.tempoOffsetPct}%`}</span>
                </div>
                <input
                  type="range"
                  min={-12}
                  max={12}
                  step={0.5}
                  value={djControls.tempoOffsetPct}
                  onChange={(e) => handleUpdateDj({ tempoOffsetPct: parseFloat(e.target.value) })}
                  className="w-full accent-pink-400 h-2 bg-white/15 rounded-full cursor-pointer"
                />
              </div>

              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={() => handleUpdateDj({ syncEnabled: !djControls.syncEnabled })}
                  className={`px-3 py-1.5 rounded-xl text-xs font-bold border cursor-pointer ${
                    djControls.syncEnabled ? 'bg-lumen-cyan/20 border-lumen-cyan text-lumen-cyan' : 'bg-white/5 border-white/10 text-white/60'
                  }`}
                >
                  BPM Sync: {djControls.syncEnabled ? 'ON' : 'OFF'}
                </button>
                <button
                  type="button"
                  onClick={() => handleUpdateDj({ quantizeEnabled: !djControls.quantizeEnabled })}
                  className={`px-3 py-1.5 rounded-xl text-xs font-bold border cursor-pointer ${
                    djControls.quantizeEnabled ? 'bg-emerald-500/20 border-emerald-400 text-emerald-300' : 'bg-white/5 border-white/10 text-white/60'
                  }`}
                >
                  Quantize: {djControls.quantizeEnabled ? 'ON' : 'OFF'}
                </button>
              </div>
            </div>
          )}

          {/* EQ PANEL: 3-Band EQ + Filter for Deck A & Deck B */}
          {activeDjTool === 'eq' && (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              {(['A', 'B'] as const).map((which) => {
                const eq = which === 'A' ? djControls.eqA : djControls.eqB;
                const updateEq = (patch: Partial<typeof eq>) =>
                  handleUpdateDj(which === 'A' ? { eqA: { ...eq, ...patch } } : { eqB: { ...eq, ...patch } });
                return (
                  <div key={which} className="p-3 rounded-2xl bg-white/[0.03] border border-white/10 space-y-2.5">
                    <div className={`text-xs font-bold ${which === 'A' ? 'text-cyan-300' : 'text-pink-300'}`}>
                      Deck {which} 3-Band EQ &amp; Filter
                    </div>
                    {(
                      [
                        { k: 'lowDb', label: 'Low', min: -18, max: 6, step: 0.5, val: eq.lowDb, fmt: `${eq.lowDb} dB` },
                        { k: 'midDb', label: 'Mid', min: -18, max: 6, step: 0.5, val: eq.midDb, fmt: `${eq.midDb} dB` },
                        { k: 'highDb', label: 'High', min: -18, max: 6, step: 0.5, val: eq.highDb, fmt: `${eq.highDb} dB` },
                        { k: 'filterValue', label: 'Filter', min: -1, max: 1, step: 0.05, val: eq.filterValue, fmt: eq.filterValue === 0 ? 'Off' : eq.filterValue > 0 ? `HPF ${Math.round(eq.filterValue * 100)}%` : `LPF ${Math.round(Math.abs(eq.filterValue) * 100)}%` }
                      ] as const
                    ).map((s) => (
                      <div key={s.k} className="flex items-center gap-2 text-[11px]">
                        <span className="w-10 text-white/65 font-semibold">{s.label}</span>
                        <input
                          type="range"
                          min={s.min}
                          max={s.max}
                          step={s.step}
                          value={s.val}
                          onChange={(e) => updateEq({ [s.k]: parseFloat(e.target.value) })}
                          className="flex-1 accent-lumen-cyan h-1.5 bg-white/15 rounded-full cursor-pointer"
                        />
                        <span className="w-16 text-right font-mono text-white/75">{s.fmt}</span>
                      </div>
                    ))}
                  </div>
                );
              })}
            </div>
          )}

          {/* LOOP PANEL: Real Beat-Locked Section Repeat & Blend */}
          {activeDjTool === 'loop' && (
            <div className="space-y-3">
              <div className="flex items-center justify-between gap-2 flex-wrap">
                <div>
                  <div className="text-xs font-bold text-white">Deck A Section Loop (Repeat &amp; Blend)</div>
                  <div className="text-[10.5px] text-white/55">
                    {djControls.loopDeckA?.active
                      ? `Repeating ${fmtTime(djControls.loopDeckA.startSec)} → ${fmtTime(djControls.loopDeckA.endSec)} (${djControls.loopDeckA.bars} bar${djControls.loopDeckA.bars > 1 ? 's' : ''}) seamlessly`
                      : 'Repeats a timestamp region on Deck A continuously while you blend Deck B in'}
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    if (djControls.loopDeckA?.active) {
                      handleUpdateDj({ loopEnabled: false, loopDeckA: null });
                    } else {
                      const bpm = analysisA?.bpm || 120;
                      const barSec = (60 / bpm) * 4;
                      const anchor = engineSnap.deckAPlaying && engineSnap.deckATimeSec > 1 ? engineSnap.deckATimeSec : resolvedExitSec;
                      const len = Math.max(1.5, Math.min(24, barSec * djControls.loopBars));
                      const endSec = Math.min(deckADuration - 0.5, anchor + len);
                      handleUpdateDj({
                        loopEnabled: true,
                        loopDeckA: { active: true, startSec: Number(anchor.toFixed(2)), endSec: Number(endSec.toFixed(2)), bars: djControls.loopBars }
                      });
                    }
                  }}
                  className={`px-3.5 py-1.5 rounded-full text-xs font-bold cursor-pointer transition-all ${
                    djControls.loopDeckA?.active
                      ? 'bg-amber-400 text-black shadow-[0_0_12px_rgba(251,191,36,0.5)]'
                      : 'bg-white/10 hover:bg-white/20 text-white/80'
                  }`}
                >
                  {djControls.loopDeckA?.active ? 'Exit Loop' : 'Activate Loop'}
                </button>
              </div>

              {/* 1 / 2 / 4 / 8 Bar Auto-Loop Buttons */}
              <div className="grid grid-cols-4 gap-2">
                {([1, 2, 4, 8] as const).map((bars) => (
                  <button
                    key={bars}
                    type="button"
                    onClick={() => {
                      const bpm = analysisA?.bpm || 120;
                      const barSec = (60 / bpm) * 4;
                      const anchor =
                        djControls.loopDeckA?.startSec ??
                        (engineSnap.deckAPlaying && engineSnap.deckATimeSec > 1 ? engineSnap.deckATimeSec : resolvedExitSec);
                      const len = Math.max(1.2, Math.min(28, barSec * bars));
                      const endSec = Math.min(deckADuration - 0.5, anchor + len);
                      handleUpdateDj({
                        loopBars: bars,
                        loopEnabled: true,
                        loopDeckA: { active: true, startSec: Number(anchor.toFixed(2)), endSec: Number(endSec.toFixed(2)), bars }
                      });
                      setCustomBuildupBars(bars);
                    }}
                    className={`py-2 rounded-xl text-xs font-bold border cursor-pointer transition-all ${
                      djControls.loopDeckA?.active && djControls.loopBars === bars
                        ? 'bg-amber-400/20 border-amber-400 text-amber-200'
                        : 'bg-white/5 border-white/10 text-white/65 hover:text-white'
                    }`}
                  >
                    {bars} Bar{bars > 1 ? 's' : ''}
                  </button>
                ))}
              </div>

              {/* Manual Loop In / Loop Out Timestamp Markers */}
              <div className="grid grid-cols-2 gap-2 pt-1">
                <button
                  type="button"
                  onClick={() => {
                    const nowA = engineSnap.deckAPlaying && engineSnap.deckATimeSec > 0 ? engineSnap.deckATimeSec : resolvedExitSec;
                    const bpm = analysisA?.bpm || 120;
                    const defaultLen = Math.max(2, (60 / bpm) * 4 * djControls.loopBars);
                    const nextEnd = Math.min(deckADuration - 0.5, nowA + defaultLen);
                    handleUpdateDj({
                      loopEnabled: true,
                      loopDeckA: {
                        active: true,
                        startSec: Number(nowA.toFixed(2)),
                        endSec: Number(Math.max(nowA + 1.2, djControls.loopDeckA?.endSec && djControls.loopDeckA.endSec > nowA + 1 ? djControls.loopDeckA.endSec : nextEnd).toFixed(2)),
                        bars: djControls.loopBars
                      }
                    });
                    showToast(`Loop IN set at ${fmtTime(nowA)}`);
                  }}
                  className="py-2 px-3 rounded-xl bg-cyan-500/15 hover:bg-cyan-500/25 border border-cyan-400/35 text-xs font-bold text-cyan-200 cursor-pointer"
                >
                  Set Loop IN ({fmtTime(djControls.loopDeckA?.startSec ?? resolvedExitSec)})
                </button>
                <button
                  type="button"
                  onClick={() => {
                    const start = djControls.loopDeckA?.startSec ?? resolvedExitSec;
                    const nowA = engineSnap.deckAPlaying && engineSnap.deckATimeSec > start + 0.8 ? engineSnap.deckATimeSec : Math.min(deckADuration - 0.5, start + 6);
                    handleUpdateDj({
                      loopEnabled: true,
                      loopDeckA: {
                        active: true,
                        startSec: Number(start.toFixed(2)),
                        endSec: Number(Math.max(start + 1.0, nowA).toFixed(2)),
                        bars: djControls.loopBars
                      }
                    });
                    showToast(`Loop OUT set at ${fmtTime(nowA)}`);
                  }}
                  className="py-2 px-3 rounded-xl bg-amber-500/15 hover:bg-amber-500/25 border border-amber-400/35 text-xs font-bold text-amber-200 cursor-pointer"
                >
                  Set Loop OUT ({fmtTime(djControls.loopDeckA?.endSec ?? Math.min(deckADuration - 0.5, resolvedExitSec + 6))})
                </button>
              </div>
            </div>
          )}

          {/* FX PANEL */}
          {activeDjTool === 'fx' && (
            <div className="space-y-3">
              <div className="flex items-center gap-3 text-xs">
                <span className="text-white/70 w-24">Echo-Out Tail</span>
                <input
                  type="range"
                  min={0}
                  max={0.45}
                  step={0.05}
                  value={djControls.fxEchoWet}
                  onChange={(e) => handleUpdateDj({ fxEchoWet: parseFloat(e.target.value) })}
                  className="flex-1 accent-lumen-cyan h-1.5 bg-white/15 rounded-full cursor-pointer"
                />
                <span className="font-mono text-white/80 w-10 text-right">{Math.round(djControls.fxEchoWet * 100)}%</span>
              </div>
              <button
                type="button"
                onClick={() => handleUpdateDj({ fxFilterSweep: !djControls.fxFilterSweep })}
                className={`px-3.5 py-2 rounded-xl text-xs font-bold border cursor-pointer ${
                  djControls.fxFilterSweep ? 'bg-lumen-cyan/20 border-lumen-cyan text-lumen-cyan' : 'bg-white/5 border-white/10 text-white/60'
                }`}
              >
                High-Pass Sweep on Exit: {djControls.fxFilterSweep ? 'ON' : 'OFF'}
              </button>
            </div>
          )}

          {/* CUES PANEL */}
          {activeDjTool === 'cues' && (
            <div className="space-y-2.5">
              <div className="flex items-center justify-between">
                <span className="text-xs font-bold text-white">Deck B Hot Cues</span>
                <button
                  type="button"
                  onClick={() => {
                    const nextCue = {
                      id: `cue_${Date.now()}`,
                      label: `Cue ${djControls.hotCuesB.length + 1}`,
                      timeSec: landingCueSec,
                      color: '#ec4899'
                    };
                    handleUpdateDj({ hotCuesB: [...djControls.hotCuesB, nextCue].slice(0, 6) });
                  }}
                  className="px-3 py-1 rounded-xl bg-pink-500/20 border border-pink-400/40 text-pink-200 text-xs font-bold flex items-center gap-1 cursor-pointer"
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span>Save {fmtTime(landingCueSec)}</span>
                </button>
              </div>
              {djControls.hotCuesB.length === 0 ? (
                <div className="text-[11px] text-white/50">No hot cues saved yet. Tap Save to mark the current landing cue.</div>
              ) : (
                <div className="flex flex-wrap gap-2">
                  {djControls.hotCuesB.map((cue) => (
                    <div key={cue.id} className="inline-flex items-center rounded-xl bg-white/10 border border-white/15 overflow-hidden">
                      <button
                        type="button"
                        onClick={() => setLandingCueSec(cue.timeSec)}
                        className="px-3 py-1.5 text-xs font-bold text-white hover:bg-white/10 cursor-pointer"
                      >
                        {cue.label} · {fmtTime(cue.timeSec)}
                      </button>
                      <button
                        type="button"
                        onClick={() => handleUpdateDj({ hotCuesB: djControls.hotCuesB.filter((c) => c.id !== cue.id) })}
                        className="px-2 py-1.5 text-white/50 hover:text-rose-300 cursor-pointer"
                      >
                        <Trash2 className="w-3 h-3" />
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {/* Track Picker Modal */}
      <MixStudioTrackPickerModal
        isOpen={pickerDeck !== null}
        deckLabel={pickerDeck || 'A'}
        playlists={playlists}
        suggestedTracks={suggestedTracks}
        selectedTrackId={pickerDeck === 'A' ? deckA?.id : deckB?.id}
        onSelectTrack={(track) => {
          if (pickerDeck === 'A') setDeckA(track);
          else if (pickerDeck === 'B') setDeckB(track);
        }}
        onClose={() => setPickerDeck(null)}
      />
      </div>
    </div>
  );
};
