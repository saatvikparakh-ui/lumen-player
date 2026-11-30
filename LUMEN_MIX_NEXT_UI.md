# Lumen AutoMix — Mix Next UI & Settings Integration

---

## 1. The Mix Next Control ([`MixNextButton.tsx`](file:///c:/Users/kenis/OneDrive/Desktop/saatvik/project%201/lumen/src/components/common/MixNextButton.tsx))

- **Visual Design:** Liquid Glass pill matching Lumen's translucent glass surfaces (`backdrop-blur-xl`, inset specular highlight, dynamic album glow border) with a custom dual overlapping-waveform vector glyph (`AutoMixWavesIcon`) distinct from standard Skip Next and Shuffle icons.
- **State Machine Feedback:**
  - `IDLE`: Glass surface with subtle `Mix Next` label (where space permits) and ambient accent glow.
  - `PREPARING`: Gently pulsing waveform (`Prep...` / `Preparing mix to <Title>...`).
  - `WAITING_FOR_BEAT`: Beat-lock sync indication (`Sync...` / `Locking beat (<T>s mix)...`).
  - `MIXING`: Highlighted border + accent glow; hovering exposes an `X` glyph so clicking cancels gracefully.
  - `COMPLETED`: Brief emerald checkmark confirmation (`Mixed into <Title>`), then resets cleanly to `IDLE`.
  - `UNAVAILABLE` / `ERROR`: Brief amber indicator explaining why (`No next song in queue`, stream error), then resets to `IDLE`.
- **Desktop Tooltip:** Hovering opens a translucent tooltip showing live transition strategy status or `"Beat-match and transition to the next song."`.

---

## 2. Placements Beside the Rate Button

The button is mounted directly adjacent to `<SongRatingWidget />` across both Desktop and Mobile mini-players without altering album art, play/pause/skip controls, or mini-player expansion hitboxes:

1. **Mobile Mini-Player** ([`MobileMiniPlayer.tsx`](file:///c:/Users/kenis/OneDrive/Desktop/saatvik/project%201/lumen/src/components/layout/MobileMiniPlayer.tsx)): Positioned in the right-side control group as `[Rate] [Mix Next] [Play/Pause] [Next]` with `e.stopPropagation()` on click and touch events so tapping Mix Next never opens the full player sheet.
2. **Desktop Bottom Transport Dock** ([`BottomTransportDock.tsx`](file:///c:/Users/kenis/OneDrive/Desktop/saatvik/project%201/lumen/src/components/layout/BottomTransportDock.tsx)): Positioned right after Heart and `<SongRatingWidget />`.
3. **Desktop Legacy PlayerBar** ([`PlayerBar.tsx`](file:///c:/Users/kenis/OneDrive/Desktop/saatvik/project%201/lumen/src/components/layout/PlayerBar.tsx)): Positioned right after Heart and `<SongRatingWidget />`.
4. **Desktop Right-Pane Mini-Player Card** ([`PlaylistView.tsx`](file:///c:/Users/kenis/OneDrive/Desktop/saatvik/project%201/lumen/src/components/views/PlaylistView.tsx#L4255-L4260)): Mounted as a compact utility pill pair (`<SongRatingWidget ... compact />` + `<MixNextButton ... compact showLabel />`) directly under album info.

---

## 3. Smooth Visual Transition Sync & Settings ([`App.tsx`](file:///c:/Users/kenis/OneDrive/Desktop/saatvik/project%201/lumen/src/App.tsx), [`SettingsHubModal.tsx`](file:///c:/Users/kenis/OneDrive/Desktop/saatvik/project%201/lumen/src/components/views/SettingsHubModal.tsx))

- During `state === 'MIXING'`, [`App.tsx`](file:///c:/Users/kenis/OneDrive/Desktop/saatvik/project%201/lumen/src/App.tsx) pre-samples `mixSnap.incomingArtworkUrl` via `sampleArtColors` and interpolates `visualDominantColor` and `visualColorPalette` smoothly via `interpolateColor` and `interpolatePalette` ([`colorBlend.ts`](file:///c:/Users/kenis/OneDrive/Desktop/saatvik/project%201/lumen/src/services/automix/colorBlend.ts)) — feeding `PerimeterLedFrame`, `Ambient` background radial glow, `TopDynamicIsland`, `CenterStageView`, `BottomTransportDock`, and `MobileMiniPlayer`. Users with `prefers-reduced-motion: reduce` receive clean static transitions.
- **Settings Hub (`Transition & AutoMix`):**
  - `Automatic AutoMix` (`AudioEngine.setAutomix`)
  - `Transition Style`: `Intelligent`, `Smooth`, `Energetic` (`AudioEngine.setAutomixStyle`)
  - `Beat Matching` (`AudioEngine.setAutomixBeatMatch`)
  - `Tempo Match (±3%)` (`AudioEngine.setAutomixTempoAdjust`)
  - `Crossfade Fallback` (`AudioEngine.setAutomixCrossfadeFallback`) + `Fallback Fade` duration slider (`1s–10s`)
  - `Gapless Album Flow` (`AudioEngine.setGapless`)
