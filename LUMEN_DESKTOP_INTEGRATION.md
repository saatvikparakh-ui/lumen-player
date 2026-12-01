# Lumen AutoMix — Desktop & Electron Integration

## Dual-Deck Web Audio Architecture (`src/services/audioEngine.ts`)

Desktop playback reuses Lumen's existing `audioA` and `audioB` HTML5 audio decks routed through the Web Audio graph:

- **Per-Deck Mixing Nodes**:
  - `mixEqA` / `mixEqB` (low-shelf bass swap)
  - `mixHpfA` / `mixHpfB` (swept high-pass exit filter)
  - `mixEchoSendA` / `mixEchoSendB` -> shared Echo-Out Delay Bus (`echoDelayNode` -> `echoFilterNode` -> `echoFeedbackNode` -> `clarityLow`)
  - Dedicated deck gain nodes feeding Lumen's existing EQ, Studio Clarity chain, dynamics compressor, and analyser.
- **Continuous Live Audio Capture**:
  - A `ScriptProcessorNode(2048, 1, 1)` records a continuous `14 s` (~11,025 Hz) ring buffer per active track (`getContiguousLiveAudioCapture(trackId)`), enabling `live_realtime` BPM/beat/energy analysis even on remote streams without re-downloading audio bytes.
- **Deck Prewarming & Scheduled Execution**:
  - `prewarmDesktopNextDeck` primes the standby deck at `plan.incomingEntrySec` with `plan.tempoRatio` and `preservesPitch = plan.preservePitch`.
  - `executeDesktopAutoMixTransition` renders 128-step handoff-centered curves (`plan.handoffProgressRatio`), commits queue/metadata handoff once at midpoint, relaxes `playbackRate` back to `1.0` smoothly, and reports real `onExecutionMetrics` (`scheduledStartMs`, `actualStartMs`, `timingErrorMs`, `bufferStatus`) back to `LumenAutoMixService`.

## Desktop UI Surfaces

- **Mix Next Button**: Placed beside Rate in the desktop bottom mini-player (`BottomTransportDock.tsx`) and main player views (`CenterStageView.tsx`, `FloatingHomePlayer.tsx`) without duplicating Intelligent vs Smooth buttons.
- **Status HUD (`MixNextStatusHud.tsx`)**: Portaled above the mini-player in Liquid Glass styling, showing live state (`Preparing...`, `Waiting for beat...`, active strategy label for all 8 AutoMix 3.0 strategies).
- **Settings & Dev Mix Inspector (`SettingsHubModal.tsx`)**:
  - **Settings → Playback → AutoMix → Transition Style** offers **Intelligent Mode** and **Smooth Mode**; switching takes effect immediately without interrupting playback.
  - Collapsible **DEV MIX INSPECTOR** subscribes to `LumenAutoMixService.subscribeDiagnostics` and displays measured BPM, key, cue timestamps, strategy, tempo adjustment, timing error, peak estimate, and queue handoff status (`"Unavailable"` when unmeasured).
