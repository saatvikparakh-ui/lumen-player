import { registerPlugin, Capacitor } from '@capacitor/core';

export interface LumenAudioPluginInterface {
  play(options: {
    trackId: string;
    url: string;
    title: string;
    artist: string;
    album: string;
    artworkUrl: string;
    duration: number;
    position: number;
  }): Promise<void>;
  pause(): Promise<void>;
  resume(): Promise<void>;
  seek(options: { position: number }): Promise<void>;
  setVolume(options: { volume: number }): Promise<void>;
  setQueue(options: {
    items: Array<{
      trackId: string;
      url: string;
      title: string;
      artist: string;
      album: string;
      artworkUrl: string;
    }>;
    startIndex: number;
    position?: number;
    autoPlay?: boolean;
  }): Promise<void>;
  getState(): Promise<{ isPlaying: boolean; positionMs: number; durationMs: number }>;
  setRepeatMode(options: { mode: 'off' | 'all' | 'one' }): Promise<void>;
  setStudioClarity(options: { enabled: boolean }): Promise<void>;
  updateArtwork(options: { artworkUrl: string }): Promise<void>;
  isIgnoringBatteryOptimizations(): Promise<{ isIgnoring: boolean }>;
  requestBackgroundPermission(): Promise<{ requested: boolean }>;
  enterPip(): Promise<{ success: boolean }>;
  updateLibraryWidget(options: {
    playlists: Array<{
      id: string;
      name: string;
      coverUrl: string;
      coverColor: string;
      trackCovers: string[];
    }>;
  }): Promise<void>;
  clearAppCache(): Promise<{ cleared: boolean; freedMb: number }>;
  getNetworkAndTrafficStats(): Promise<{
    networkType: 'wifi' | 'cellular' | 'ethernet' | 'offline' | 'unknown';
    isMetered: boolean;
    androidDataSaver: boolean;
    downlinkKbps: number;
    uidRxBytes: number;
    uidTxBytes: number;
  }>;

  // Lumen AutoMix Native Bridge Methods
  prepareAutoMixDeck(options: {
    trackId: string;
    url: string;
    title: string;
    artist: string;
    album: string;
    artworkUrl: string;
    entryPositionMs: number;
    tempoRatio: number;
    preservePitch: boolean;
  }): Promise<{ prepared: boolean }>;
  executeAutoMixTransition(options: {
    trackId: string;
    url: string;
    title: string;
    artist: string;
    album: string;
    artworkUrl: string;
    entryPositionMs: number;
    durationMs: number;
    tempoRatio: number;
    preservePitch: boolean;
    gainCompensationLinear: number;
    enableBassSwapEq?: boolean;
    curveShape?: 'dj_s_curve' | 'equal_power' | 'short_clean' | 'build_to_cue';
  }): Promise<{ started: boolean }>;
  scheduleBackgroundAutoMix?(options: {
    outgoingTrackId: string;
    exitPositionMs: number;
    trackId: string;
    url: string;
    title: string;
    artist: string;
    album?: string;
    artworkUrl?: string;
    entryPositionMs: number;
    durationMs: number;
    tempoRatio?: number;
    preservePitch?: boolean;
    gainCompensationLinear?: number;
    enableBassSwapEq?: boolean;
    curveShape?: 'dj_s_curve' | 'equal_power' | 'short_clean' | 'build_to_cue';
  }): Promise<{ scheduled: boolean }>;
  clearBackgroundAutoMix?(): Promise<{ cleared: boolean }>;
  cancelAutoMixTransition(): Promise<{ cancelled: boolean }>;
  analyzeTrackAudio(options: {
    url: string;
    maxSeconds?: number;
    startOffsetSec?: number;
  }): Promise<{ sampleRate: number; samples: number[] }>;

  addListener(
    eventName: 'onPlaybackStateChange',
    listenerFunc: (data: { isPlaying: boolean; positionMs: number; durationMs: number }) => void
  ): Promise<any>;
  addListener(eventName: 'onTrackEnded', listenerFunc: () => void): Promise<any>;
  addListener(eventName: 'onNextTrack', listenerFunc: () => void): Promise<any>;
  addListener(eventName: 'onPrevTrack', listenerFunc: () => void): Promise<any>;
  addListener(
    eventName: 'onTrackTransition',
    listenerFunc: (data: { trackId: string; title: string; artist: string; album: string; artworkUrl: string }) => void
  ): Promise<any>;
  addListener(
    eventName: 'onAudioSpectrum',
    listenerFunc: (data: { bass: number; mid: number; treble: number; left: number; right: number }) => void
  ): Promise<any>;
  addListener(
    eventName: 'onAutoMixEvent',
    listenerFunc: (data: {
      stage: 'mixing' | 'completed' | 'cancelled' | 'error';
      progress?: number;
      trackId?: string;
      message?: string;
    }) => void
  ): Promise<any>;
  addListener(
    eventName: 'onAutoMixRequested',
    listenerFunc: () => void
  ): Promise<any>;
}

export const LumenAudio = registerPlugin<LumenAudioPluginInterface>('LumenAudio');

export function isNativeAndroid(): boolean {
  return Capacitor.isNativePlatform() && Capacitor.getPlatform() === 'android';
}
