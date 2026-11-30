# Lumen AutoMix — Mix Next UI, Floating HUD & Navigation Integration

---

## 1. The Mix Next Control ([`MixNextButton.tsx`](file:///c:/Users/kenis/OneDrive/Desktop/saatvik/project%201/lumen/src/components/common/MixNextButton.tsx)) & Floating HUD ([`MixNextStatusHud.tsx`](file:///c:/Users/kenis/OneDrive/Desktop/saatvik/project%201/lumen/src/components/common/MixNextStatusHud.tsx))

- **Mix Next Liquid Glass Pill:** Features the custom dual overlapping-waveform vector glyph (`AutoMixWavesIcon`) distinct from standard Next and Shuffle icons, synced in real time to `LumenAutoMixService`.
- **Floating Smoked Obsidian Liquid Glass HUD Above Mini-Player:**
  - Mounted unclipped directly above both the Desktop dock ([`BottomTransportDock.tsx`](file:///c:/Users/kenis/OneDrive/Desktop/saatvik/project%201/lumen/src/components/layout/BottomTransportDock.tsx)) and Mobile mini-player ([`MobileMiniPlayer.tsx`](file:///c:/Users/kenis/OneDrive/Desktop/saatvik/project%201/lumen/src/components/layout/MobileMiniPlayer.tsx)), styled identically to the floating Rating card (`bg-[#090c14]/88 backdrop-blur-2xl border-white/20`).
  - Displays incoming artwork thumbnail, clear phase heading (`Preparing Mix`, `Locking Downbeat`, `Mixing Next`, `Transition Complete`, `Mix Cancelled`, `Mix Notice`), strategy pill (`Beat-Matched Blend`, `Phrase S-Curve`, `Smooth Crossfade`, `Clean Cut`), live detected BPM / Camelot key / tempo delta telemetry, real-time accent progress bar, and an inline **Cancel** button during active mixing.

---

## 2. Placements Beside the Rate Button

1. **Mobile Mini-Player** ([`MobileMiniPlayer.tsx`](file:///c:/Users/kenis/OneDrive/Desktop/saatvik/project%201/lumen/src/components/layout/MobileMiniPlayer.tsx)): `[Rate] [Mix Next] [Play/Pause] [Next]` with floating `MixNextStatusHud` anchored above.
2. **Desktop Bottom Transport Dock** ([`BottomTransportDock.tsx`](file:///c:/Users/kenis/OneDrive/Desktop/saatvik/project%201/lumen/src/components/layout/BottomTransportDock.tsx)): Outer flex wrapper lifts `MixNextStatusHud` cleanly above `.liquid-glass-slab` so the popup is never clipped.
3. **Desktop Legacy PlayerBar** ([`PlayerBar.tsx`](file:///c:/Users/kenis/OneDrive/Desktop/saatvik/project%201/lumen/src/components/layout/PlayerBar.tsx)): Mounted directly beside `<SongRatingWidget />`.
4. **Desktop Right-Pane Mini-Player Card** ([`PlaylistView.tsx`](file:///c:/Users/kenis/OneDrive/Desktop/saatvik/project%201/lumen/src/components/views/PlaylistView.tsx#L4255-L4260)): Compact `[Rate] [Mix Next]` utility pill pair under album info.

---

## 3. Redesigned Crisp Desktop Top Dock ([`TopDynamicIsland.tsx`](file:///c:/Users/kenis/OneDrive/Desktop/saatvik/project%201/lumen/src/components/layout/TopDynamicIsland.tsx)) & Settings

- **Sharp Smoked Obsidian Liquid Glass:** Eliminates subpixel `-translate-x-1/2` / `scale-95` resampling blur via `inset-x-0 flex justify-center` centering, switching to dark `bg-[#090c13]/88 backdrop-blur-md` with a crisp `1px` specular edge so **Home**, **Player**, **Playlists**, and **Search** text/icons stay razor-sharp over vibrant album backdrops.
- **Context-Aware Visibility:** Always visible cleanly on **Home** / **Playlists** / **Search**; hides unobtrusively on **Player** until cursor moves near the top.
- **Visual Accent Interpolation & Settings:** [`App.tsx`](file:///c:/Users/kenis/OneDrive/Desktop/saatvik/project%201/lumen/src/App.tsx) blends `visualDominantColor` and `visualColorPalette` during mixes; [`SettingsHubModal.tsx`](file:///c:/Users/kenis/OneDrive/Desktop/saatvik/project%201/lumen/src/components/views/SettingsHubModal.tsx) exposes Automatic AutoMix, Transition Style, Beat Matching, Tempo Match (`±3%`), Crossfade Fallback, Gapless Album Flow, and Fallback Fade slider.
