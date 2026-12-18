export type ReleaseActionType =
  | 'enable-intelligent-automix'
  | 'toggle-data-saver'
  | 'open-settings-playback'
  | 'open-audio-lab'
  | 'open-friends'
  | 'open-search'
  | 'open-library';

export interface GuideFeatureCard {
  id: string;
  badge: string;
  title: string;
  description: string;
  whereToFind: string;
  howToEnable?: string;
  actionLabel?: string;
  actionType?: ReleaseActionType;
  accent: string;
}

export interface ReleaseNoteEntry {
  version: string;
  headline: string;
  subtitle: string;
  dateLabel: string;
  highlights: GuideFeatureCard[];
}

export const STORAGE_KEY_LAST_SEEN_VERSION = 'lumen_whats_new_dismissed_version_v1';
export const STORAGE_KEY_WELCOME_SEEN = 'lumen_first_time_guide_dismissed_v1';

export const APP_RELEASE_NOTES: Record<string, ReleaseNoteEntry> = {
  '2.6.4': {
    version: '2.6.4',
    headline: 'Mini-Player Dock & Glass Layering Fix',
    subtitle: 'Fixed a z-index stacking issue where controls inside the bottom desktop transport bar sat behind the Liquid Glass backdrop until hovered.',
    dateLabel: 'Version 2.6.4',
    highlights: [
      {
        id: 'transport-dock-zindex-fix',
        badge: 'BUG FIX',
        title: 'All Transport Controls Always Visible',
        description:
          'Play/Pause, Skip, Heart, Volume, Lyrics, Share, and Queue icons inside the bottom transport dock and floating player now render strictly above the blurred glass backdrop.',
        whereToFind: 'Desktop & Web Mini-Player Bar',
        accent: '#06b6d4'
      }
    ]
  },
  '2.6.3': {
    version: '2.6.3',
    headline: 'Crisp Curved Glass Corners Across Desktop, Mobile & Web',
    subtitle: 'Removed sharp rectangular corner seams and shadow clipping around curved glass icons, playlists, mini-players, and navigation bars on Electron, Android, and Web.',
    dateLabel: 'Version 2.6.3',
    highlights: [
      {
        id: 'crisp-curved-liquid-glass',
        badge: 'VISUAL POLISH',
        title: 'Clean Rounded Liquid Glass Without Square Edge Seams',
        description:
          'Separated outer elevation shadows from radial-masked backdrop blur layers across Playlists, Mini-Players, Bottom Navigation, Dynamic Island, and profile buttons.',
        whereToFind: 'Active across Desktop, Mobile & Web',
        accent: '#06b6d4'
      }
    ]
  },
  '2.6.2': {
    version: '2.6.2',
    headline: 'Pass the Aux Live Sync Fixed & Hosted Web Clean Startup',
    subtitle: 'Friends now join the exact host Aux room ID, cloud snapshots strip oversized avatar blobs so 50-track playlists sync instantaneously, and playlumen.vercel.app no longer triggers browser local-device permission popups.',
    dateLabel: 'Version 2.6.2',
    highlights: [
      {
        id: 'aux-sync-room-id-payload-fix',
        badge: 'PASS THE AUX',
        title: 'True Room-ID & Sub-25 KB Sync for Playlists & Playback',
        description:
          'Resolved room ID mismatches on invite acceptance, stripped inline base64 photo blobs that overflowed Supabase Realtime & Firestore limits, and added queue merge protection.',
        whereToFind: 'Friends Hub → Pass the Aux',
        accent: '#06b6d4'
      },
      {
        id: 'hosted-web-no-lna-popup',
        badge: 'WEB SECURITY',
        title: 'Zero Local-Device Permission Prompt on Web',
        description:
          'Hosted HTTPS sessions on playlumen.vercel.app now route directly to cloud APIs without probing loopback addresses at startup.',
        whereToFind: 'playlumen.vercel.app',
        accent: '#22c55e'
      }
    ]
  },
  '2.6.1': {
    version: '2.6.1',
    headline: 'Guest Mode Polish, Create Account First & Adaptive Phone UI',
    subtitle: 'Guest sessions cleanly display Guest, Create Account appears first on the auth screen, starter playlists begin as New Playlist, and mobile layouts auto-calibrate to every phone model.',
    dateLabel: 'Version 2.6.1',
    highlights: [
      {
        id: 'guest-and-auth-polish',
        badge: 'ONBOARDING',
        title: 'Guest Display & Create Account First',
        description:
          'Guest sessions now always appear as Guest across menus, Create Account sits on the left as the primary sign-up option, and new libraries start with a clean New Playlist.',
        whereToFind: 'Sign In & Library',
        accent: '#06b6d4'
      },
      {
        id: 'adaptive-phone-scaling',
        badge: 'MOBILE UI',
        title: 'Automatic Phone-Model Scaling & Safe Areas',
        description:
          'Headers, cards, mini-player clearance, and full player framing automatically calibrate to compact phones, tall screens, notches, and 3-button or gesture navigation bars.',
        whereToFind: 'Active automatically on Mobile',
        accent: '#a855f7'
      }
    ]
  },
  '2.6.0': {
    version: '2.6.0',
    headline: 'Region Taste Onboarding, Crisp Artwork & Live Aux Jam Sync',
    subtitle: 'First-sign-in artist selection in Native + National + English, 3x sharper WebP album covers with zero extra data, and instant multi-device Pass the Aux queue, shuffle, and play/pause sync.',
    dateLabel: 'Version 2.6.0',
    highlights: [
      {
        id: 'aux-jam-live-sync',
        badge: 'FRIENDS SYNC',
        title: 'Instant Pass the Aux Sync, Shuffle & Shared Play',
        description:
          'Queued songs, playlists, Shuffle order, and Play/Pause state now persist to Supabase & Firestore and sync live across Desktop, Mobile, and Web.',
        whereToFind: 'Friends Hub → Pass the Aux',
        actionLabel: 'Open Friends Hub',
        actionType: 'open-friends',
        accent: '#06b6d4'
      },
      {
        id: 'crisp-webp-artwork',
        badge: 'VISUAL UPGRADE',
        title: 'Crisp Retina Album Covers Without Extra Data',
        description:
          'Smart 2-tier WebP caching reuses already-loaded covers across MiniPlayer, Queue, and Playlists so every artwork stays sharp while saving mobile data.',
        whereToFind: 'Active automatically everywhere',
        accent: '#22c55e'
      },
      {
        id: 'region-taste-setup',
        badge: 'PERSONALIZED',
        title: 'Region-Configured Artist Selection',
        description:
          'Discover and configure top Native, National, and English artists for your country & state scene during sign-in or inside Settings → Taste.',
        whereToFind: 'Settings → Taste Profile',
        accent: '#a855f7'
      }
    ]
  },
  '2.3.0': {
    version: '2.3.0',
    headline: 'Introducing Lumen Mix Studio',
    subtitle: 'Pick any two songs, choose the exact drop moment, build a custom DJ transition, save it to My Mixes, and share it with friends.',
    dateLabel: 'Version 2.3.0',
    highlights: [
      {
        id: 'mix-studio-build-to-cue',
        badge: 'NEW WORKSPACE',
        title: 'Build-to-Cue Mixing (Simple & DJ Mode)',
        description:
          'Choose Deck A and Deck B, slide to the exact moment you want the next song to land, preview the buildup, and hit Build & Mix — or switch to DJ Mode for live EQ, filter, crossfader, loops, and hot cues.',
        whereToFind: 'Bottom Bar → Mix (or Desktop Top Bar → Mix)',
        accent: '#06b6d4'
      },
      {
        id: 'my-mixes-library',
        badge: 'SAVE & SHARE',
        title: 'My Mixes Playlist in Library & Shareable Mixes',
        description:
          'Every mix you save appears in your dedicated My Mixes playlist in Library. Tap Share Mix to copy a recipe code friends can import and play live.',
        whereToFind: 'Library → My Mixes',
        actionLabel: 'Open Library',
        actionType: 'open-library',
        accent: '#22c55e'
      }
    ]
  },
  '2.2.4': {
    version: '2.2.4',
    headline: 'Albums Fixed, Live Aux Sync & Desktop Stability',
    subtitle: 'Fixed Desktop auto-closing updater loop, artist albums loading, Pass the Aux live sync, DJ bass-swap mixing, and mobile mini player calibration.',
    dateLabel: 'Version 2.2.4',
    highlights: [
      {
        id: 'albums-and-aux-sync',
        badge: 'FIXED',
        title: 'Artist Albums & Live Pass the Aux Sync',
        description:
          'Artist pages now load full albums and singles reliably, and songs you add to a Pass the Aux room sync across every friend’s phone in real time.',
        whereToFind: 'Any Artist Page & Friends Hub → Pass the Aux',
        actionLabel: 'Open Friends Hub',
        actionType: 'open-friends',
        accent: '#06b6d4'
      },
      {
        id: 'mobile-miniplayer-ui',
        badge: 'MOBILE POLISH',
        title: 'Smarter Mini Player & Cleaner Modals',
        description:
          'The mini player automatically adjusts to every phone screen and hides whenever you open Add to Aux, Start Room, Queue, or Guess the Song so no button is ever blocked.',
        whereToFind: 'Active automatically on all phones',
        accent: '#22c55e'
      },
      {
        id: 'dj-bass-swap-mix',
        badge: 'DJ MIXING',
        title: 'True Bass-Swap DJ Transitions',
        description:
          'DJ Transition mode now smoothly swaps basslines and blends tracks cleanly instead of falling back to an echo fade-out.',
        whereToFind: 'Settings → Playback → AutoMix → DJ Transition',
        actionLabel: 'Open Playback Settings',
        actionType: 'open-settings-playback',
        accent: '#a855f7'
      }
    ]
  },
  '2.2.1': {
    version: '2.2.1',
    headline: 'Smoother DJ Mixing, Smart Data Saver & Live Jam Sync',
    subtitle: 'Better song transitions, lower mobile data usage, live listening with friends, and quicker queue search.',
    dateLabel: 'Version 2.2.1',
    highlights: [
      {
        id: 'smoother-dj-mixing',
        badge: 'DJ MIXING',
        title: 'Smoother, Beat-Matched Transitions',
        description:
          'Songs blend cleanly on the beat with natural bass-swap fades, and your Mix Duration slider now uses the exact time you pick (like 6s, 8s, or 10s).',
        whereToFind: 'Settings → Playback → AutoMix',
        actionLabel: 'Open Playback Settings',
        actionType: 'open-settings-playback',
        accent: '#06b6d4'
      },
      {
        id: 'smart-data-saver',
        badge: 'DATA SAVER',
        title: 'Smart Mobile Data Saver',
        description:
          'Choose separate audio quality for Wi-Fi and mobile data, save data on album covers, keep offline downloads on Wi-Fi only, and check your live data usage.',
        whereToFind: 'Settings → Playback → Smart Data Saver',
        actionLabel: 'Open Data Saver',
        actionType: 'open-settings-playback',
        accent: '#22c55e'
      },
      {
        id: 'pass-the-aux-jam',
        badge: 'LISTEN TOGETHER',
        title: 'Pass the Aux Live Sync',
        description:
          'Playlists you add now appear for everyone in the room, and Play, Pause, and Shuffle stay synced together in real time.',
        whereToFind: 'Friends Hub → Pass the Aux',
        actionLabel: 'Open Friends Hub',
        actionType: 'open-friends',
        accent: '#ec4899'
      },
      {
        id: 'queue-search-artists',
        badge: 'QUEUE & ARTISTS',
        title: 'Queue Search & Tappable Artist Names',
        description:
          'Search for songs right inside the Add-to-Queue carousel, and tap any individual artist on collaborations to open their page.',
        whereToFind: 'Queue → Add Songs, Mini Player & Playlists',
        accent: '#a855f7'
      }
    ]
  },
  '2.1.1': {
    version: '2.1.1',
    headline: '320 kbps Studio Audio, DJ Mode & Private Offline Vault',
    subtitle: 'Restored 320 kbps default sound, 3 AutoMix styles, Spotify-style private offline vault, and smarter search.',
    dateLabel: 'Version 2.1.1',
    highlights: [
      {
        id: 'three-automix-modes',
        badge: 'DJ ENGINE',
        title: '3 Transition Styles: Smooth, DJ Transition & Intelligent',
        description:
          'Choose between Smooth Crossfade, forced DJ Transition (always runs bass-swap EQ, ±12% beat sync, swept HPF & dub echo), or Intelligent Mixing — plus fixed outgoing track caching so the DJ AudioWorklet engages reliably.',
        whereToFind: 'Settings → Playback → AutoMix → Transition Style',
        howToEnable: 'Pick Smooth Crossfade, DJ Transition, or Intelligent Mixing.',
        actionLabel: 'Open Playback Settings',
        actionType: 'open-settings-playback',
        accent: '#06b6d4'
      },
      {
        id: 'private-offline-vault',
        badge: 'OFFLINE VAULT',
        title: 'App-Private Offline Vault (Hidden From Device Files)',
        description:
          'Save authorized local audio or tracks from your personal Navidrome/Subsonic server privately inside Lumen — invisible to device Files/Music apps, deduplicated across playlists, and zero interruption to AutoMix.',
        whereToFind: 'Search track menu → Save Offline, or Settings → Private Offline Vault',
        howToEnable: 'Import audio or connect a personal server in Settings → Private Offline Vault.',
        actionLabel: 'Open Offline Vault',
        actionType: 'open-settings-playback',
        accent: '#22c55e'
      },
      {
        id: 'studio-320-search',
        badge: 'AUDIO & SEARCH',
        title: '320 kbps Default Audio, Smarter Search & Playlist Fixes',
        description:
          'Restored 320 kbps AAC default streaming quality, blocked A Cappella/Live mismatches on studio songs, fixed Add-to-Playlist sync, fixed mobile bottom-sheet layering, added sent dates on friend shares, and upgraded "<song> by <artist>" search ranking.',
        whereToFind: 'Active automatically everywhere in Lumen',
        accent: '#a855f7'
      }
    ]
  },
  '2.1.0': {
    version: '2.1.0',
    headline: 'Lumen AutoMix DJ Engine',
    subtitle: 'Sample-accurate beat-locked transitions, dual-deck tempo ramping, and zero-waste audio caching.',
    dateLabel: 'Version 2.1.0',
    highlights: [
      {
        id: 'dj-worklet',
        badge: 'NEW ENGINE',
        title: 'Sample-Accurate DJ AudioWorklet (< 1 ms Beat Lock)',
        description:
          'Desktop transitions now run on the real-time audio thread with pitch-preserving WSOLA time-stretching, dual-deck ±10% tempo ramping, 3-band Linkwitz-Riley bass-swap EQ, and vocal midrange carving.',
        whereToFind: 'Mini Player, Full Player & Widget → Mix Next',
        howToEnable: 'Enabled automatically when Intelligent Mode is active in Settings → Playback → AutoMix.',
        actionLabel: 'Enable Intelligent AutoMix',
        actionType: 'enable-intelligent-automix',
        accent: '#06b6d4'
      },
      {
        id: 'outro-loop-echo',
        badge: 'DJ TRANSITION',
        title: 'Outro Beat-Looping & Dub Echo-Out',
        description:
          'When a song has a short outro tail, Lumen can automatically loop a clean 2-bar or 4-bar beat section with a beat-synced dub echo so the next track blends in smoothly without abrupt cuts.',
        whereToFind: 'Automatic near song endings or tap Mix Next anytime',
        howToEnable: 'Turn on AutoMix in Settings → Playback → AutoMix → Transition Style: Intelligent.',
        actionLabel: 'Open Playback Settings',
        actionType: 'open-settings-playback',
        accent: '#a855f7'
      },
      {
        id: 'android-exact-sync',
        badge: 'ANDROID',
        title: 'Android Exact-Sync & ±10% Sonic Tempo Match',
        description:
          'Upgraded Android native ExoPlayer AutoMix from keyframe seeking to exact-frame seeking (eliminating 100–500 ms drift) and expanded pitch-preserving tempo matching to ±10%.',
        whereToFind: 'Android Mini Player, Now Playing & Home Screen Widget',
        howToEnable: 'Active automatically on Android v2.1.0+.',
        accent: '#22c55e'
      },
      {
        id: 'zero-waste-cache',
        badge: 'DATA SAVER',
        title: 'Zero-Waste Audio Reuse & Cloud Track-Map Cache',
        description:
          'Desktop playback reuses the exact same downloaded bytes for analysis and Deck B (0 MB duplicate downloads), and repeat plays load a tiny ~2 KB track map instead of re-analyzing audio.',
        whereToFind: 'Settings → Playback → Audio Quality & Data Saver',
        howToEnable: 'Balanced 160 kbps is default; toggle Data Saver (96 kbps) to minimize mobile data even further.',
        actionLabel: 'Toggle Data Saver',
        actionType: 'toggle-data-saver',
        accent: '#f59e0b'
      }
    ]
  }
};

export const FIRST_TIME_WELCOME_GUIDE: GuideFeatureCard[] = [
  {
    id: 'guide-automix',
    badge: 'SIGNATURE FEATURE',
    title: 'Intelligent AutoMix & Mix Next',
    description:
      'Blend songs like a live DJ with beat matching, bass-swap EQ, dual-deck tempo ramping, and smart outro-to-intro cueing — or switch to Smooth Mode for classic crossfading.',
    whereToFind: 'Tap "Mix Next" on the Mini Player, Full Player, or Android Widget. Customize in Settings → Playback → AutoMix.',
    actionLabel: 'Enable AutoMix',
    actionType: 'enable-intelligent-automix',
    accent: '#06b6d4'
  },
  {
    id: 'guide-audiolab',
    badge: 'STUDIO SOUND',
    title: '10-Band EQ, Studio Clarity & Karaoke Mode',
    description:
      'Shape your sound with a 10-band parametric equalizer, Studio Clarity enhancer, Loudness Normalization, and real-time Vocal Cancellation (Karaoke Mode).',
    whereToFind: 'Sidebar / Navigation → Audio Lab (or Settings → Playback for Clarity & Normalization).',
    actionLabel: 'Open Audio Lab',
    actionType: 'open-audio-lab',
    accent: '#8b5cf6'
  },
  {
    id: 'guide-discovery',
    badge: 'EXPLORE & PLAY',
    title: 'Instant Search, AI Playlists & Smart Queue',
    description:
      'Search millions of tracks, albums, and artists with crisp studio artwork, build vibe-based AI playlists in seconds, and let Personalized Autoplay keep your queue going.',
    whereToFind: 'Top Search Bar or Mobile Search tab → Search songs, or Library → Create AI Playlist.',
    actionLabel: 'Open Search',
    actionType: 'open-search',
    accent: '#3b82f6'
  },
  {
    id: 'guide-friends',
    badge: 'SOCIAL · SIGN UP FIRST',
    title: 'Friends Hub, Pass the Aux (Listen Together) & Music Games',
    description:
      'First sign up with your email (Profile → Sign Up) to claim a unique @username. Once signed in, you can send & accept friend requests, share songs with dates, listen together in real-time Pass the Aux Jam rooms, join Circle Radio, and play Guess the Song.',
    whereToFind: '1) Profile icon → Sign Up with Email  2) Top-right Friends button → Add Friends / Pass the Aux.',
    howToEnable: 'Create a free Lumen account with your email to unlock friend requests, shared songs, and live Jam sync.',
    actionLabel: 'Open Friends Hub',
    actionType: 'open-friends',
    accent: '#ec4899'
  },
  {
    id: 'guide-import-playlists',
    badge: 'IMPORT PLAYLISTS',
    title: 'Import Your Spotify & YouTube Music Playlists',
    description:
      'Already have playlists on Spotify or YouTube Music? Paste your playlist link in Library to bring all your songs straight into Lumen in seconds.',
    whereToFind: 'Navigation → Library → Import Playlist (Spotify / YouTube Music).',
    actionLabel: 'Open Library',
    actionType: 'open-library',
    accent: '#22c55e'
  },
  {
    id: 'guide-library-data',
    badge: 'PERSONALIZE',
    title: 'Ratings, Themes & Smart Data Saver',
    description:
      'Rate tracks out of 5 stars, switch between Pure Dark and Liquid Glass themes, and save mobile data with Smart Data Saver.',
    whereToFind: 'Navigation → Library and Profile / Gear icon → Settings.',
    actionLabel: 'Open Settings',
    actionType: 'open-settings-playback',
    accent: '#f59e0b'
  }
];

export function getReleaseNotesForVersion(version: string): ReleaseNoteEntry {
  const clean = (version || '').replace(/^v/i, '').trim();
  if (APP_RELEASE_NOTES[clean]) {
    return APP_RELEASE_NOTES[clean];
  }
  const latestKey = Object.keys(APP_RELEASE_NOTES)[0];
  return APP_RELEASE_NOTES[latestKey];
}

export interface LaunchGuideStorage {
  getItem: (key: string) => string | null;
  setItem: (key: string, value: string) => void;
}

export type LaunchGuideMode = 'welcome' | 'whats-new' | null;

/**
 * Smart split launch check:
 * - Fresh install (no prior version dismissed and no existing saved session/welcome flag) -> 'welcome'
 * - Existing user who upgraded to a newer version than their dismissed version -> 'whats-new'
 * - Already dismissed current version -> null (never shown again until the next update!)
 */
export function determineLaunchGuideMode(
  currentVersion: string,
  storage: LaunchGuideStorage | null = typeof localStorage !== 'undefined' ? localStorage : null
): LaunchGuideMode {
  if (!storage) return null;
  const cleanVer = (currentVersion || '').replace(/^v/i, '').trim();
  if (!cleanVer) return null;

  try {
    const dismissedVersion = (storage.getItem(STORAGE_KEY_LAST_SEEN_VERSION) || '').trim();
    const welcomeDismissed = storage.getItem(STORAGE_KEY_WELCOME_SEEN) === '1';

    // Already dismissed this exact version -> never show again until next update
    if (dismissedVersion === cleanVer) {
      return null;
    }

    // Existing user who either saw welcome before OR has an existing Lumen session/settings
    const hasPriorUserFootprint =
      welcomeDismissed ||
      Boolean(dismissedVersion) ||
      Boolean(storage.getItem('lumen_audio_settings_v1')) ||
      Boolean(storage.getItem('lumen_saved_track'));

    if (!hasPriorUserFootprint) {
      return 'welcome';
    }

    return 'whats-new';
  } catch {
    return null;
  }
}

/**
 * Permanently dismisses the launch popup for currentVersion so clicking X
 * ensures it will never reappear until a newer version is installed.
 */
export function dismissLaunchGuidePermanently(
  currentVersion: string,
  storage: LaunchGuideStorage | null = typeof localStorage !== 'undefined' ? localStorage : null
): void {
  if (!storage) return;
  const cleanVer = (currentVersion || '').replace(/^v/i, '').trim();
  try {
    storage.setItem(STORAGE_KEY_WELCOME_SEEN, '1');
    if (cleanVer) {
      storage.setItem(STORAGE_KEY_LAST_SEEN_VERSION, cleanVer);
    }
  } catch {
    // ignore storage quota errors
  }
}
