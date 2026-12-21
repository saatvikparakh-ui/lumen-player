import type { CustomPlaylist, Track } from '../../types/music.ts';
import {
  DEFAULT_DJ_CONTROLS,
  MIX_PROJECT_FORMAT_VERSION,
  MY_MIXES_PLAYLIST_ID,
  type SavedMixProject
} from './mixStudioTypes.ts';

const STORAGE_KEY = 'lumen_mix_studio_projects_v1';

const listeners = new Set<() => void>();

function emitChange(): void {
  listeners.forEach((fn) => {
    try {
      fn();
    } catch {
      // ignore
    }
  });
}

function compactTrackRef(track: Track): Track {
  const rawUrl = track.streamUrl ? String(track.streamUrl) : '';
  const rawPath = track.path ? String(track.path) : '';
  // Never persist ephemeral remote streaming URLs (they expire in hours and cause Deck B 403/410 failures!)
  const isPersistentLocalUrl =
    rawUrl.startsWith('file://') ||
    rawUrl.startsWith('http://127.0.0.1:3847') ||
    rawUrl.startsWith('http://localhost:3847');
  return {
    id: String(track.id || `trk_${Date.now()}`),
    path: rawPath,
    filename: String(track.filename || ''),
    title: String(track.title || 'Unknown Title'),
    artist: String(track.artist || 'Unknown Artist'),
    album: String(track.album || ''),
    duration: Number(track.duration) || 180,
    artworkUrl: track.artworkUrl ? String(track.artworkUrl) : null,
    hasArtwork: Boolean(track.artworkUrl),
    streamUrl: isPersistentLocalUrl ? rawUrl : '',
    isStream: !isPersistentLocalUrl,
    ...(track.videoId ? { videoId: String(track.videoId) } : {}),
    ...(track.source ? { source: track.source } : {}),
    addedAt: Number(track.addedAt) || Date.now()
  };
}

export function migrateMixProject(raw: any): SavedMixProject | null {
  if (!raw || typeof raw !== 'object' || !raw.deckA || !raw.deckB) return null;
  return {
    id: String(raw.id || `mix_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`),
    formatVersion: MIX_PROJECT_FORMAT_VERSION,
    name: String(raw.name || `${raw.deckA.title} → ${raw.deckB.title}`).trim(),
    createdAt: Number(raw.createdAt) || Date.now(),
    updatedAt: Number(raw.updatedAt) || Date.now(),
    deckA: compactTrackRef(raw.deckA),
    deckB: compactTrackRef(raw.deckB),
    landingCueSec: Number.isFinite(Number(raw.landingCueSec)) ? Number(raw.landingCueSec) : 45,
    exitCueSec: typeof raw.exitCueSec === 'number' && Number.isFinite(raw.exitCueSec) ? raw.exitCueSec : null,
    buildupPreset: raw.buildupPreset || 'auto',
    customBuildupBars: Number(raw.customBuildupBars) || 4,
    cueSnapMode: raw.cueSnapMode || 'downbeat',
    style: raw.style || 'intelligent',
    djControls: {
      ...DEFAULT_DJ_CONTROLS,
      ...(raw.djControls || {}),
      eqA: { ...DEFAULT_DJ_CONTROLS.eqA, ...(raw.djControls?.eqA || {}) },
      eqB: { ...DEFAULT_DJ_CONTROLS.eqB, ...(raw.djControls?.eqB || {}) }
    },
    lastPlan: raw.lastPlan || null,
    sharedByUsername: raw.sharedByUsername || null
  };
}

class MixProjectStoreClass {
  listProjects(): SavedMixProject[] {
    try {
      if (typeof localStorage === 'undefined') return [];
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return [];
      const parsed = JSON.parse(raw);
      if (!Array.isArray(parsed)) return [];
      return parsed
        .map(migrateMixProject)
        .filter((p): p is SavedMixProject => Boolean(p))
        .sort((a, b) => b.updatedAt - a.updatedAt);
    } catch {
      return [];
    }
  }

  private writeProjects(projects: SavedMixProject[]): void {
    try {
      if (typeof localStorage === 'undefined') return;
      localStorage.setItem(STORAGE_KEY, JSON.stringify(projects));
    } catch {
      // ignore storage quota errors
    }
    emitChange();
  }

  getProject(id: string): SavedMixProject | null {
    return this.listProjects().find((p) => p.id === id) || null;
  }

  saveProject(
    project: Omit<SavedMixProject, 'id' | 'formatVersion' | 'createdAt' | 'updatedAt'> & {
      id?: string;
      createdAt?: number;
    }
  ): SavedMixProject {
    const existing = this.listProjects();
    const now = Date.now();
    const id = project.id || `mix_${now.toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
    const prev = existing.find((p) => p.id === id);

    const saved: SavedMixProject = {
      id,
      formatVersion: MIX_PROJECT_FORMAT_VERSION,
      name: (project.name || `${project.deckA.title} → ${project.deckB.title}`).trim(),
      createdAt: prev?.createdAt || project.createdAt || now,
      updatedAt: now,
      deckA: compactTrackRef(project.deckA),
      deckB: compactTrackRef(project.deckB),
      landingCueSec: project.landingCueSec,
      exitCueSec: project.exitCueSec,
      buildupPreset: project.buildupPreset,
      customBuildupBars: project.customBuildupBars,
      cueSnapMode: project.cueSnapMode,
      style: project.style,
      djControls: {
        ...DEFAULT_DJ_CONTROLS,
        ...project.djControls,
        eqA: { ...DEFAULT_DJ_CONTROLS.eqA, ...project.djControls?.eqA },
        eqB: { ...DEFAULT_DJ_CONTROLS.eqB, ...project.djControls?.eqB }
      },
      lastPlan: project.lastPlan,
      sharedByUsername: project.sharedByUsername || null
    };

    this.writeProjects([saved, ...existing.filter((p) => p.id !== id)]);
    return saved;
  }

  renameProject(id: string, newName: string): SavedMixProject | null {
    const all = this.listProjects();
    const target = all.find((p) => p.id === id);
    if (!target || !newName.trim()) return null;
    const updated = { ...target, name: newName.trim(), updatedAt: Date.now() };
    this.writeProjects([updated, ...all.filter((p) => p.id !== id)]);
    return updated;
  }

  duplicateProject(id: string): SavedMixProject | null {
    const target = this.getProject(id);
    if (!target) return null;
    return this.saveProject({
      ...target,
      id: undefined,
      name: `${target.name} (Copy)`
    });
  }

  deleteProject(id: string): void {
    const all = this.listProjects();
    this.writeProjects(all.filter((p) => p.id !== id));
  }

  /**
   * Builds a compact shareable code (JSON -> URL-safe Base64) containing the FULL
   * Mix Recipe (tracks, cues, buildup, style, DJ controls, and resolved plan)
   * so friends can open, play, and save the exact intact transition in Lumen.
   */
  encodeSharePayload(project: SavedMixProject): string {
    const compact = {
      v: MIX_PROJECT_FORMAT_VERSION,
      n: project.name,
      a: compactTrackRef(project.deckA),
      b: compactTrackRef(project.deckB),
      lc: project.landingCueSec,
      ec: project.exitCueSec,
      bp: project.buildupPreset,
      cb: project.customBuildupBars,
      sm: project.cueSnapMode,
      st: project.style,
      dj: project.djControls || DEFAULT_DJ_CONTROLS,
      pl: project.lastPlan || undefined,
      by: project.sharedByUsername || null
    };
    const json = JSON.stringify(compact);
    if (typeof btoa === 'function') {
      return btoa(unescape(encodeURIComponent(json)))
        .replace(/\+/g, '-')
        .replace(/\//g, '_')
        .replace(/=+$/, '');
    }
    return Buffer.from(json, 'utf8').toString('base64url');
  }

  decodeSharePayload(token: string): SavedMixProject | null {
    try {
      const clean = token.trim().replace(/^.*mix=/, '').trim();
      let json: string;
      if (typeof atob === 'function') {
        const padded = clean.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((clean.length + 3) % 4);
        json = decodeURIComponent(escape(atob(padded)));
      } else {
        json = Buffer.from(clean, 'base64url').toString('utf8');
      }
      const data = JSON.parse(json);
      if (!data?.a || !data?.b) return null;
      return migrateMixProject({
        name: data.n || `${data.a.title} → ${data.b.title}`,
        deckA: data.a,
        deckB: data.b,
        landingCueSec: data.lc,
        exitCueSec: data.ec,
        buildupPreset: data.bp,
        customBuildupBars: data.cb,
        cueSnapMode: data.sm,
        style: data.st,
        djControls: data.dj || DEFAULT_DJ_CONTROLS,
        lastPlan: data.pl || undefined,
        sharedByUsername: data.by
      });
    } catch {
      return null;
    }
  }

  /**
   * Builds a playable Track representation for any SavedMixProject with its full
   * mixShareCode embedded, so it stays intact inside My Mixes, any custom playlist,
   * or a friend's public profile playlists.
   */
  buildTrackForProject(p: SavedMixProject): Track & { mixProjectId: string; mixShareCode: string } {
    const fmtCue = (sec: number) => `${Math.floor(sec / 60)}:${String(Math.floor(sec % 60)).padStart(2, '0')}`;
    const exitSec = p.lastPlan?.exitCueSec ?? p.exitCueSec ?? Math.max(10, (p.deckA.duration || 180) - 20);
    const buildupSec = p.lastPlan?.buildupDurationSec ?? 12;
    const landingSec = p.lastPlan?.resolvedLandingCueSec ?? p.landingCueSec;
    const remainingB = Math.max(15, (p.deckB.duration || 180) - landingSec);
    const combinedDuration = Math.round(exitSec + buildupSec + remainingB);
    return {
      ...compactTrackRef(p.deckB),
      id: `mixtrack_${p.id}`,
      title: p.name,
      artist: `${p.deckA.title} → ${p.deckB.title}`,
      album: `Combined Mix · ${fmtCue(exitSec)} → ${fmtCue(landingSec)}`,
      duration: combinedDuration,
      artworkUrl: p.deckB.artworkUrl || p.deckA.artworkUrl || null,
      hasArtwork: Boolean(p.deckB.artworkUrl || p.deckA.artworkUrl),
      addedAt: p.updatedAt,
      mixProjectId: p.id,
      mixShareCode: this.encodeSharePayload(p)
    } as Track & { mixProjectId: string; mixShareCode: string };
  }

  /**
   * Exposes all saved Mix Studio creations as a dedicated "My Mixes" playlist
   * for the Library tab and public Friend Profile sharing.
   */
  buildMyMixesLibraryPlaylist(): CustomPlaylist {
    const projects = this.listProjects();
    const tracks: Track[] = projects.map((p) => this.buildTrackForProject(p));

    return {
      id: MY_MIXES_PLAYLIST_ID,
      name: 'My Mixes',
      description: 'Your saved Build-to-Cue transitions from Lumen Mix Studio (playable & shareable)',
      coverUrl: projects[0]?.deckB.artworkUrl || projects[0]?.deckA.artworkUrl || null,
      coverColor: '#06b6d4',
      tracks,
      isPublic: true,
      createdAt: projects[projects.length - 1]?.createdAt || Date.now(),
      updatedAt: projects[0]?.updatedAt || Date.now()
    };
  }

  subscribe(fn: () => void): () => void {
    listeners.add(fn);
    return () => {
      listeners.delete(fn);
    };
  }
}

export const MixProjectStore = new MixProjectStoreClass();
