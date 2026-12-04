# Lumen Mix Studio — Architecture, Compatibility & Build-to-Cue Reference

## 1. Architectural Isolation & Existing-App Protection

Lumen Mix Studio (`src/services/mixstudio/*`, `src/components/views/mixstudio/*`) is completely isolated from Lumen's ordinary playback queue, playlists, AutoMix, and social sessions:

- **Dedicated Route:** `currentView === 'mixstudio'`, accessible from the center **Mix** tab in `MobileBottomNav.tsx` and the **Mix** tab in Desktop `TopDynamicIsland.tsx`.
- **Authoritative Audio Ownership (`MixStudioAudioEngine`):**
  - Opening Mix Studio does **not** interrupt ordinary playback or modify the main playback queue.
  - Starting a **Preview**, **Build & Mix**, or single-deck audition cleanly pauses main `AudioEngine` (preserving its queue and position) and acquires audio ownership so two players never overlap.
  - Leaving Mix Studio releases audio ownership and stops both studio decks cleanly.
- **Reused Infrastructure:** Reuses `PlaybackResolver`, `AudioAnalyzerService` (Essentia/DSP BPM, beat grids, Camelot keys), `CoverImage`, `ArtistService`, and `PlaylistService` without duplicating catalogs or creating competing Android services.

## 2. Build-to-Cue Engine (`buildToCuePlanner.ts`)

- Calculates exact bar durations from detected BPM (`barSec = (60 / bpm) * 4`).
- Snaps the requested Deck B **Landing Cue** gently to the nearest downbeat/beat (clamped within half a bar) or preserves the exact timestamp.
- Schedules **Deck B's buildup start** before the landing cue (`buildupStartSec = resolvedLandingCueSec - buildupDurationSec`), preferring natural musical passages and offering quantized 1/2/4/8-bar loop extensions when enabled.
- Drives both **Preview** and **Build & Mix** with the same deterministic `BuildToCuePlan` (equal-power/S-curve crossfade, 3-band bass-swap EQ, high-pass exit sweep, conservative pitch-preserving tempo sync).

## 3. Simple Mode vs. DJ Mode

- **Simple Mode (Default):** Compact Deck A & Deck B pickers, dominant touch-safe Landing Cue Waveform Editor, Buildup Length (`Auto / Short / Medium / Long`), Transition Style, **Preview**, **Build & Mix**, and **Save to My Mixes / Share Mix**.
- **DJ Mode:** Adds single-deck auditioning plus an expandable single-panel tool strip (**Mix** crossfader/sync/tempo · **EQ** 3-band + HPF/LPF filter · **Loop** 1/2/4/8 bars · **FX** echo/sweep · **Cues** hot cues).

## 4. "My Mixes" Library Playlist, Sharing & Authorized Export

- **My Mixes Playlist:** Every saved mix is stored in `MixProjectStore` (`formatVersion: 1`) and automatically surfaced as the dedicated **"My Mixes"** playlist inside the **Library** tab (`App.tsx`). Tapping any mix in **My Mixes** opens it directly in Mix Studio.
- **Shareable Mix Recipes:** `encodeSharePayload` / `decodeSharePayload` serialize lightweight `~1–2 KB` Mix Recipes that can be shared with friends and imported in 1 click without copying or hosting copyrighted audio files.
- **Authorized Local WAV Export:** `detectTrackCapabilities()` enforces that raw 16-bit stereo `.wav` rendering (`OfflineAudioContext`) is enabled strictly for local or personal-server audio files and transparently disabled for streamed catalog tracks.
