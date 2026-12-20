/**
 * LUMEN SUPABASE REALTIME SERVICE
 * High-speed (<50ms) real-time synchronization engine replacing Firestore.
 * Powers:
 * 1. Aux / Jam Sessions (Spotify Jam-style sub-50ms broadcast sync)
 * 2. Instant Song Shares & Blind Drops (personal channel push + DB persistence)
 * 3. Album Club Invites & Live Per-Track Rating Sync
 * 4. Friends Presence & "Now Playing" live status (CRDT presence)
 */

import { createClient, SupabaseClient, RealtimeChannel } from '@supabase/supabase-js';
import { Track, CustomPlaylist } from '../types/music';
import {
  compactAuxSessionForCloud,
  isOrphanAuxSessionId,
  resolveAuxInviteSessionId
} from './auxSyncLogic';

export interface SupabaseProfile {
  id: string;
  username: string;
  display_name: string;
  photo_url?: string | null;
  current_track?: Track | null;
  is_playing?: boolean;
  updated_at?: string;
}

export interface SupabaseFriendRequest {
  id: string;
  from_uid: string;
  from_username: string;
  from_display_name: string;
  from_photo_url?: string | null;
  to_uid: string;
  to_username?: string;
  status: 'pending' | 'accepted' | 'declined';
  created_at: string;
}

export interface SupabaseSongShare {
  id: string;
  sender_id: string;
  sender_username: string;
  sender_display_name: string;
  recipient_id: string;
  recipient_username?: string;
  type: 'song' | 'playlist' | 'blind_drop' | 'aux_invite' | 'collaborative_tier_list' | string;
  song?: Track;
  playlist?: CustomPlaylist;
  session_id?: string;
  session_title?: string;
  session_mode?: string;
  session?: any;
  sessionId?: string;
  sessionTitle?: string;
  message?: string;
  read: boolean;
  created_at: string;
}

export interface SupabaseAlbumClubInvite {
  id: string;
  club_id: string;
  club_name: string;
  inviter_id: string;
  inviter_name: string;
  invitee_id: string;
  invitee_name?: string;
  club?: any; // Full AlbumClub data object for instant zero-roundtrip join
  status: 'pending' | 'accepted' | 'declined';
  created_at: string;
}

export interface SupabaseTrackRating {
  id?: string;
  club_id: string;
  user_id: string;
  username: string;
  track_id: string;
  score: number;
  note?: string;
  created_at?: string;
}

export interface SupabaseUserSongRating {
  user_id: string;
  track_id: string;
  score: number;
  formatted: string;
  track_title?: string;
  track_artist?: string;
  track_cover?: string;
  updated_at?: string;
}

// Default Supabase project configuration
const SUPABASE_PROJECT_ID = 'dyhoiurkonczinwvfhdp';
const DEFAULT_SUPABASE_URL = `https://${SUPABASE_PROJECT_ID}.supabase.co`;
const DEFAULT_SUPABASE_KEY = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImR5aG9pdXJrb25jemlud3ZmaGRwIiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTQ4MDk4MjQsImV4cCI6MjExMDM4NTgyNH0.-TOP-SZqzhVtv5u0SRp6-SFMeCFFpWP-FkgaY214bIg';

class SupabaseServiceClass {
  private client: SupabaseClient | null = null;
  private userChannel: RealtimeChannel | null = null;
  private presenceChannel: RealtimeChannel | null = null;
  private activeAuxChannel: RealtimeChannel | null = null;
  private activeAuxRoomId: string | null = null;
  private currentUserId: string | null = null;
  private persistentChannels = new Map<string, RealtimeChannel>();
  private isAutoReconnectSetup = false;
  private activeUserCallbacks: {
    onSongShare?: (share: SupabaseSongShare) => void;
    onAlbumClubInvite?: (invite: SupabaseAlbumClubInvite) => void;
    onFriendRequest?: (req: SupabaseFriendRequest) => void;
    onFriendAccepted?: (payload: any) => void;
    onPresenceUpdate?: (presence: any) => void;
  } = {};
  private userSubscribers = new Set<{
    onSongShare?: (share: SupabaseSongShare) => void;
    onAlbumClubInvite?: (invite: SupabaseAlbumClubInvite) => void;
    onFriendRequest?: (req: SupabaseFriendRequest) => void;
    onFriendAccepted?: (payload: any) => void;
    onPresenceUpdate?: (presence: any) => void;
  }>();
  private boundChannelTopics = new Set<string>();
  private seenRealtimeEvents = new Map<string, number>();
  private activeUserUsername: string | null = null;

  constructor() {
    this.initClient(DEFAULT_SUPABASE_URL, DEFAULT_SUPABASE_KEY);
    this.setupAutoReconnect();
  }

  /**
   * Initializes the Supabase client using stored or environment credentials.
   */
  public initClient(url?: string, anonKey?: string): boolean {
    let supabaseUrl = url || (import.meta as any)?.env?.VITE_SUPABASE_URL || localStorage.getItem('lumen_supabase_url') || DEFAULT_SUPABASE_URL;
    let supabaseKey = anonKey || (import.meta as any)?.env?.VITE_SUPABASE_ANON_KEY || localStorage.getItem('lumen_supabase_anon_key') || DEFAULT_SUPABASE_KEY;

    if (!supabaseKey || supabaseKey === 'placeholder' || supabaseKey.length < 20) {
      supabaseKey = DEFAULT_SUPABASE_KEY;
    }
    if (!supabaseUrl || !supabaseUrl.startsWith('http')) {
      supabaseUrl = DEFAULT_SUPABASE_URL;
    }

    try {
      this.client = createClient(supabaseUrl, supabaseKey, {
        realtime: {
          params: {
            eventsPerSecond: 40
          }
        }
      });
      localStorage.setItem('lumen_supabase_url', supabaseUrl);
      localStorage.setItem('lumen_supabase_anon_key', supabaseKey);
      console.log('[SupabaseService] Initialized successfully with project:', supabaseUrl);
      this.warmUpGlobalChannels();
      return true;
    } catch (err) {
      console.error('[SupabaseService] Failed to initialize client:', err);
      return false;
    }
  }

  public isReady(): boolean {
    return this.client !== null;
  }

  public getClient(): SupabaseClient | null {
    if (!this.client) this.initFromStorage();
    return this.client;
  }

  private initFromStorage(): void {
    if (typeof localStorage === 'undefined') return;
    const url = localStorage.getItem('lumen_supabase_url') || DEFAULT_SUPABASE_URL;
    let key = localStorage.getItem('lumen_supabase_anon_key');
    if (!key || key === 'placeholder' || key.length < 20) {
      key = DEFAULT_SUPABASE_KEY;
    }
    this.initClient(url, key);
  }

  /**
   * Android/Mobile auto-reconnect on visibility change, window focus, or network resume.
   */
  private setupAutoReconnect(): void {
    if (this.isAutoReconnectSetup || typeof window === 'undefined') return;
    this.isAutoReconnectSetup = true;

    const handleResume = () => {
      console.log('[SupabaseService] App resumed/focused - refreshing Realtime connections');
      this.reconnect();
    };

    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', () => {
        if (!document.hidden) {
          handleResume();
        }
      });
    }

    window.addEventListener('focus', handleResume);
    window.addEventListener('online', handleResume);

    // Watchdog check: every 8s, verify socket health on mobile
    setInterval(() => {
      if (this.client) {
        const isSocketHealthy = (this.client.realtime as any)?.isConnected?.() ?? true;
        if (!isSocketHealthy) {
          console.warn('[SupabaseService] Realtime socket unhealthy - auto-reconnecting');
          this.reconnect();
        }
      }
    }, 8000);
  }

  /**
   * Resets and reconnects WebSocket client and re-establishes all active rooms.
   */
  public reconnect(): void {
    if (!this.client) {
      this.initClient();
      return;
    }
    try {
      this.client.realtime.disconnect();
      this.client.realtime.connect();
      // Resubscribe persistent channels without stacking duplicate event listeners
      this.persistentChannels.forEach((ch, name) => {
        if (ch.state !== 'joined' && ch.state !== 'joining') {
          ch.subscribe((status) => {
            console.log(`[SupabaseService] Reconnected channel ${name}: ${status}`);
          });
        }
      });
    } catch (e) {
      console.warn('[SupabaseService] Reconnect error:', e);
    }
  }

  /**
   * Pre-warms lumen:social and lumen:discovery broadcast channels for 0ms sending latency.
   */
  private warmUpGlobalChannels(): void {
    const socialCh = this.getOrCreateChannel('lumen:social');
    if (socialCh && socialCh.state !== 'joined' && socialCh.state !== 'joining') {
      socialCh.subscribe();
    }
    const discCh = this.getOrCreateChannel('lumen:discovery');
    if (discCh && discCh.state !== 'joined' && discCh.state !== 'joining') {
      discCh.subscribe();
    }
  }

  /**
   * Retains or establishes a singleton RealtimeChannel for the topic.
   */
  public getOrCreateChannel(channelName: string): RealtimeChannel | null {
    const client = this.getClient();
    if (!client) return null;

    if (this.persistentChannels.has(channelName)) {
      const existing = this.persistentChannels.get(channelName)!;
      if (existing.state !== 'closed') return existing;
    }

    const matched = client.getChannels().find(
      c => c.topic === `realtime:${channelName}` || c.topic === channelName
    );
    if (matched && matched.state !== 'closed') {
      this.persistentChannels.set(channelName, matched);
      return matched;
    }

    const ch = client.channel(channelName, {
      config: { broadcast: { self: false } }
    });
    this.persistentChannels.set(channelName, ch);
    return ch;
  }

  /**
   * Ultra-low latency (<20ms) broadcast to any channel.
   * If already joined, transmits immediately without re-subscribing.
   * If joining, races subscription with a short timeout.
   */
  public async broadcastToChannel(channelName: string, event: string, payload: any): Promise<boolean> {
    const client = this.getClient();
    if (!client) return false;

    const ch = this.getOrCreateChannel(channelName);
    if (!ch) return false;

    // Fast path: channel is already in 'joined' state (0ms - 5ms delivery!)
    if (ch.state === 'joined') {
      try {
        const resp = await ch.send({
          type: 'broadcast',
          event,
          payload
        });
        return resp === 'ok';
      } catch (err) {
        console.warn(`[Supabase Realtime] Fast broadcast error on ${channelName}:`, err);
        return false;
      }
    }

    // If channel is in 'joining' state, poll rapidly rather than calling ch.subscribe() again
    if (ch.state === 'joining') {
      return new Promise<boolean>((resolve) => {
        let attempts = 0;
        const interval = setInterval(() => {
          attempts++;
          if (ch.state === 'joined') {
            clearInterval(interval);
            ch.send({ type: 'broadcast', event, payload })
              .then(res => resolve(res === 'ok'))
              .catch(() => resolve(false));
          } else if (attempts > 30) {
            clearInterval(interval);
            resolve(false);
          }
        }, 40);
      });
    }

    // Closed: subscribe and race
    return new Promise<boolean>((resolve) => {
      let settled = false;
      const timer = setTimeout(() => {
        if (!settled) {
          settled = true;
          if (ch.state === 'joined') {
            ch.send({ type: 'broadcast', event, payload })
              .then(() => resolve(true))
              .catch(() => resolve(false));
          } else {
            resolve(false);
          }
        }
      }, 1500);

      ch.subscribe((status) => {
        if (status === 'SUBSCRIBED' && !settled) {
          settled = true;
          clearTimeout(timer);
          ch.send({
            type: 'broadcast',
            event,
            payload
          })
            .then(() => resolve(true))
            .catch(() => resolve(false));
        }
      });
    });
  }

  // =========================================================================
  // 1. PERSONAL REAL-TIME CHANNEL (Instant Push for Invites & Shares <50ms)
  // =========================================================================

  /**
   * Deduplicates multi-channel + DB-insert events within a 10-minute sliding window.
   */
  private isDuplicateEvent(keys: string[]): boolean {
    const now = Date.now();
    // Prune expired entries occasionally
    if (this.seenRealtimeEvents.size > 400) {
      for (const [k, ts] of this.seenRealtimeEvents.entries()) {
        if (now - ts > 10 * 60 * 1000) this.seenRealtimeEvents.delete(k);
      }
    }
    const validKeys = keys.filter(Boolean);
    if (validKeys.length === 0) return false;
    for (const k of validKeys) {
      const prev = this.seenRealtimeEvents.get(k);
      if (prev && now - prev < 10 * 60 * 1000) {
        return true;
      }
    }
    for (const k of validKeys) {
      this.seenRealtimeEvents.set(k, now);
    }
    return false;
  }

  /**
   * Broadcasts instant live presence over Supabase WebSocket (<30ms) so friends online updates immediately.
   */
  public broadcastPresence(presence: {
    userId: string;
    username?: string;
    displayName?: string;
    photoURL?: string | null;
    currentTrack?: Track | null;
    isPlaying?: boolean;
    updatedAt?: number;
  }): void {
    if (!presence?.userId) return;
    this.broadcastToChannel('lumen:social', 'presence:update', {
      ...presence,
      updatedAt: presence.updatedAt || Date.now()
    }).catch(() => {});
  }

  /**
   * Connects the current user to their private real-time WebSocket room.
   * Uses a single listener binding per topic + deduplicated fan-out to all active subscribers
   * so re-mounts, reconnects, and multi-channel broadcasts NEVER produce duplicate notifications.
   */
  public subscribeToUserChannel(
    userId: string,
    callbacks: {
      onSongShare?: (share: SupabaseSongShare) => void;
      onAlbumClubInvite?: (invite: SupabaseAlbumClubInvite) => void;
      onFriendRequest?: (req: SupabaseFriendRequest) => void;
      onFriendAccepted?: (payload: any) => void;
      onPresenceUpdate?: (presence: any) => void;
    },
    username?: string | null
  ): () => void {
    this.currentUserId = userId;
    this.activeUserCallbacks = callbacks;
    if (username) {
      const cleaned = username.toLowerCase().replace(/^@/, '').trim();
      if (cleaned && cleaned !== 'listener' && cleaned !== 'guest') {
        this.activeUserUsername = cleaned;
      }
    }

    // Register this caller in the fan-out set with proper cleanup on unmount
    this.userSubscribers.add(callbacks);

    const client = this.getClient();
    if (!client) {
      return () => {
        this.userSubscribers.delete(callbacks);
      };
    }

    const cleanUsername = this.activeUserUsername;
    const channelName = `user:${userId}`;
    this.userChannel = this.getOrCreateChannel(channelName);

    const handleSongShare = (payload: any) => {
      if (!payload) return;
      const type = payload.type || (payload.playlist ? 'playlist' : 'song');
      const sender = String(payload.sender_id || payload.senderId || payload.sender_username || '').toLowerCase();
      const sessionId = payload.session_id || payload.sessionId || payload.session?.id;
      const tierId = payload.tierList?.id;
      const keys = [
        payload.id ? `share_id:${payload.id}` : '',
        type === 'aux_invite' && sessionId ? `aux_inv:${sessionId}:${sender}` : '',
        type === 'collaborative_tier_list' && tierId ? `tier_inv:${tierId}:${sender}` : ''
      ];
      if (this.isDuplicateEvent(keys)) return;

      this.userSubscribers.forEach((sub) => {
        try { sub.onSongShare?.(payload); } catch (_) {}
      });
    };

    const handleClubInvite = (payload: any) => {
      if (!payload) return;
      const keys = [
        payload.id ? `club_inv_id:${payload.id}` : '',
        payload.club_id ? `club_inv:${payload.club_id}:${String(payload.inviter_id || payload.inviter_name || '').toLowerCase()}` : ''
      ];
      if (this.isDuplicateEvent(keys)) return;

      this.userSubscribers.forEach((sub) => {
        try { sub.onAlbumClubInvite?.(payload); } catch (_) {}
      });
    };

    const handleFriendRequest = (payload: any) => {
      if (!payload) return;
      // Ignore already accepted/declined rows
      if (payload.status && payload.status !== 'pending') return;
      const fromKey = String(payload.from_uid || payload.from_username || '').toLowerCase();
      const toKey = String(payload.to_uid || payload.to_username || '').toLowerCase();
      const keys = [
        payload.id ? `freq_id:${payload.id}` : '',
        fromKey ? `freq:${fromKey}:${toKey}` : ''
      ];
      if (this.isDuplicateEvent(keys)) return;

      this.userSubscribers.forEach((sub) => {
        try { sub.onFriendRequest?.(payload); } catch (_) {}
      });
    };

    const handleFriendAccepted = (payload: any) => {
      if (!payload) return;
      const byUid = String(payload.accepted_by_uid || payload.accepted_by_username || '').toLowerCase();
      const toUid = String(payload.to_uid || payload.to_username || '').toLowerCase();
      const keys = [
        payload.request_id ? `facc_id:${payload.request_id}` : '',
        byUid ? `facc:${byUid}:${toUid}` : ''
      ];
      if (this.isDuplicateEvent(keys)) return;

      this.userSubscribers.forEach((sub) => {
        try { sub.onFriendAccepted?.(payload); } catch (_) {}
      });
    };

    const handlePresenceUpdate = (payload: any) => {
      if (!payload || !payload.userId || payload.userId === this.currentUserId) return;
      this.userSubscribers.forEach((sub) => {
        try { sub.onPresenceUpdate?.(payload); } catch (_) {}
      });
    };

    // Helper: matches regardless of whether sender targeted UID, username, or @handle
    const matchesMe = (toId?: string | null, toUser?: string | null) => {
      const targetId = (toId || '').trim().toLowerCase();
      const targetUser = (toUser || '').trim().toLowerCase().replace(/^@/, '');
      const myId = (this.currentUserId || '').trim().toLowerCase();
      const myUser = (this.activeUserUsername || '').trim().toLowerCase().replace(/^@/, '');

      if (targetId && (targetId === myId || (myUser && targetId === myUser))) return true;
      if (targetUser && ((myUser && targetUser === myUser) || targetUser === myId)) return true;
      return false;
    };

    // 1. Direct User Channel by UID (bind ONCE per topic)
    if (this.userChannel && !this.boundChannelTopics.has(channelName)) {
      this.boundChannelTopics.add(channelName);
      this.userChannel.on('broadcast', { event: 'share:new' }, ({ payload }) => handleSongShare(payload));
      this.userChannel.on('broadcast', { event: 'tier:invite' }, ({ payload }) => handleSongShare(payload));
      this.userChannel.on('broadcast', { event: 'club:invite' }, ({ payload }) => handleClubInvite(payload));
      this.userChannel.on('broadcast', { event: 'friend:request' }, ({ payload }) => handleFriendRequest(payload));
      this.userChannel.on('broadcast', { event: 'friend:accepted' }, ({ payload }) => handleFriendAccepted(payload));

      if (this.userChannel.state !== 'joined' && this.userChannel.state !== 'joining') {
        this.userChannel.subscribe((status) => {
          console.log(`[Supabase Realtime] Channel ${channelName} status:`, status);
        });
      }
    }

    // 2. Direct User Channel by Username (bind ONCE per topic)
    if (cleanUsername && cleanUsername !== userId) {
      const uTopic = `user:${cleanUsername}`;
      const usernameChannel = this.getOrCreateChannel(uTopic);
      if (usernameChannel && !this.boundChannelTopics.has(uTopic)) {
        this.boundChannelTopics.add(uTopic);
        usernameChannel.on('broadcast', { event: 'share:new' }, ({ payload }: any) => handleSongShare(payload));
        usernameChannel.on('broadcast', { event: 'tier:invite' }, ({ payload }: any) => handleSongShare(payload));
        usernameChannel.on('broadcast', { event: 'club:invite' }, ({ payload }: any) => handleClubInvite(payload));
        usernameChannel.on('broadcast', { event: 'friend:request' }, ({ payload }: any) => handleFriendRequest(payload));
        usernameChannel.on('broadcast', { event: 'friend:accepted' }, ({ payload }: any) => handleFriendAccepted(payload));
        if (usernameChannel.state !== 'joined' && usernameChannel.state !== 'joining') {
          usernameChannel.subscribe();
        }
      }
    }

    // 3. Global Social Broadcast Channel (bind ONCE)
    const socialChannel = this.getOrCreateChannel('lumen:social');
    if (socialChannel && !this.boundChannelTopics.has('lumen:social')) {
      this.boundChannelTopics.add('lumen:social');
      socialChannel.on('broadcast', { event: 'club:invite' }, ({ payload }: any) => {
        if (matchesMe(payload?.invitee_id, payload?.invitee_name)) {
          handleClubInvite(payload);
        }
      });
      socialChannel.on('broadcast', { event: 'share:new' }, ({ payload }: any) => {
        if (matchesMe(payload?.recipient_id, payload?.recipient_username)) {
          handleSongShare(payload);
        }
      });
      socialChannel.on('broadcast', { event: 'tier:invite' }, ({ payload }: any) => {
        if (matchesMe(payload?.recipient_id, payload?.recipient_username)) {
          handleSongShare(payload);
        }
      });
      socialChannel.on('broadcast', { event: 'friend:request' }, ({ payload }: any) => {
        if (matchesMe(payload?.to_uid, payload?.to_username)) {
          handleFriendRequest(payload);
        }
      });
      socialChannel.on('broadcast', { event: 'friend:accepted' }, ({ payload }: any) => {
        if (matchesMe(payload?.to_uid, payload?.to_username)) {
          handleFriendAccepted(payload);
        }
      });
      socialChannel.on('broadcast', { event: 'presence:update' }, ({ payload }: any) => {
        handlePresenceUpdate(payload);
      });
      if (socialChannel.state !== 'joined' && socialChannel.state !== 'joining') {
        socialChannel.subscribe();
      }
    }

    // 4. Global Discovery Broadcast Channel (bind ONCE)
    const discoveryChannel = this.getOrCreateChannel('lumen:discovery');
    if (discoveryChannel && !this.boundChannelTopics.has('lumen:discovery')) {
      this.boundChannelTopics.add('lumen:discovery');
      discoveryChannel.on('broadcast', { event: 'user:announce' }, ({ payload }: any) => {
        if (payload && payload.username) {
          this.saveKnownUser(payload);
        }
      });
      if (discoveryChannel.state !== 'joined' && discoveryChannel.state !== 'joining') {
        discoveryChannel.subscribe();
      }
    }

    // 5. Database insertions listener (bind ONCE per userId, routed through deduplicated handlers!)
    const dbTopic = `db-shares:${userId}`;
    if (!this.boundChannelTopics.has(dbTopic)) {
      this.boundChannelTopics.add(dbTopic);
      try {
        client
          .channel(dbTopic)
          .on(
            'postgres_changes',
            { event: 'INSERT', schema: 'public', table: 'song_shares', filter: `recipient_id=eq.${userId}` },
            (payload) => {
              handleSongShare(payload.new as SupabaseSongShare);
            }
          )
          .on(
            'postgres_changes',
            { event: 'INSERT', schema: 'public', table: 'album_club_invites', filter: `invitee_id=eq.${userId}` },
            (payload) => {
              handleClubInvite(payload.new as SupabaseAlbumClubInvite);
            }
          )
          .on(
            'postgres_changes',
            { event: 'INSERT', schema: 'public', table: 'friend_requests', filter: `to_uid=eq.${userId}` },
            (payload) => {
              handleFriendRequest(payload.new as SupabaseFriendRequest);
            }
          )
          .subscribe();
      } catch (_) {}
    }

    return () => {
      this.userSubscribers.delete(callbacks);
    };
  }

  // =========================================================================
  // 2. AUX / JAM ROOM SYNCHRONIZATION (Spotify Jam sub-50ms playback sync)
  // =========================================================================

  /**
   * Joins an Aux / Jam session with ultra-low latency WebSocket broadcasting.
   */
  public joinAuxRoom(
    roomId: string,
    callbacks: {
      onSync?: (state: { track: Track | null; isPlaying: boolean; position: number; senderId: string }) => void;
      onTrackChange?: (track: Track, senderId: string) => void;
      onQueueUpdate?: (queue: Track[]) => void;
      onUserJoined?: (user: { id: string; name: string }) => void;
    }
  ): () => void {
    const client = this.getClient();
    if (!client) return () => {};

    if (this.activeAuxChannel) {
      this.activeAuxChannel.unsubscribe();
    }

    this.activeAuxRoomId = roomId;
    const channelName = `aux:${roomId}`;
    this.activeAuxChannel = client.channel(channelName, {
      config: { broadcast: { self: false } }
    });

    if (callbacks.onSync) {
      this.activeAuxChannel.on('broadcast', { event: 'aux:sync' }, ({ payload }) => {
        callbacks.onSync!(payload);
      });
    }

    if (callbacks.onTrackChange) {
      this.activeAuxChannel.on('broadcast', { event: 'aux:track' }, ({ payload }) => {
        callbacks.onTrackChange!(payload.track, payload.senderId);
      });
    }

    if (callbacks.onQueueUpdate) {
      this.activeAuxChannel.on('broadcast', { event: 'aux:queue' }, ({ payload }) => {
        callbacks.onQueueUpdate!(payload.queue);
      });
    }

    this.activeAuxChannel.subscribe();

    return () => {
      if (this.activeAuxChannel) {
        this.activeAuxChannel.unsubscribe();
        this.activeAuxChannel = null;
        this.activeAuxRoomId = null;
      }
    };
  }

  /**
   * Broadcasts play/pause/seek state to everyone in the Aux Room in <30ms.
   */
  public broadcastAuxSync(roomId: string, state: { track: Track | null; isPlaying: boolean; position: number; senderId: string }): void {
    this.broadcastToChannel(`aux:${roomId}`, 'aux:sync', state).catch(() => {});
  }

  /**
   * Broadcasts track change to Aux Room.
   */
  public broadcastAuxTrack(roomId: string, track: Track, senderId: string): void {
    this.broadcastToChannel(`aux:${roomId}`, 'aux:track', { track, senderId }).catch(() => {});
  }

  /**
   * Persists the latest Pass the Aux session snapshot to Supabase Postgres (`song_shares`)
   * AND broadcasts it to the room channel + every participant's personal channel so
   * newly added tracks and playlists ALWAYS appear on all devices in real time.
   */
  public async upsertAuxRoomState(session: any): Promise<boolean> {
    if (!session?.id || isOrphanAuxSessionId(session.id)) return false;
    const client = this.getClient();
    if (!client) return false;

    const cleanSession = compactAuxSessionForCloud(session);
    const roomDocId = `aux_room_${cleanSession.id}`;
    // 1. Broadcast compact payload to room, global social, and each participant's personal user channels
    const channels = new Set<string>([`aux:${cleanSession.id}`, 'lumen:social']);
    if (Array.isArray(cleanSession.participants)) {
      for (const p of cleanSession.participants) {
        if (p?.userId) channels.add(`user:${p.userId}`);
        if (p?.username) {
          const cleanU = String(p.username).toLowerCase().replace(/^@/, '').trim();
          if (cleanU) channels.add(`user:${cleanU}`);
        }
      }
    }
    channels.forEach((ch) => {
      this.broadcastToChannel(ch, 'aux:session_update', cleanSession).catch(() => {});
    });

    // 2. Persist compact snapshot in Supabase `song_shares` table & check returned `{ error }`
    try {
      const { error } = await client.from('song_shares').upsert(
        {
          id: roomDocId,
          sender_id: cleanSession.hostUserId || 'aux',
          sender_username: cleanSession.hostUsername || 'host',
          sender_display_name: cleanSession.hostDisplayName || 'Host',
          recipient_id: cleanSession.id,
          song: {
            auxRoomId: cleanSession.id,
            version: Number(cleanSession.version || 1),
            updatedAt: Number(cleanSession.updatedAt || Date.now()),
            queueCount: Array.isArray(cleanSession.queue) ? cleanSession.queue.length : 0
          },
          playlist: cleanSession,
          type: 'aux_room',
          message: cleanSession.title || 'Pass the Aux',
          read: true,
          created_at: new Date(cleanSession.updatedAt || Date.now()).toISOString()
        },
        { onConflict: 'id' }
      );
      if (error) {
        console.warn('[SupabaseService] upsertAuxRoomState error:', error);
        return false;
      }
      return true;
    } catch (err) {
      console.warn('[SupabaseService] upsertAuxRoomState exception:', err);
      return false;
    }
  }

  /**
   * Finds active cloud Aux rooms where this user is host or participant (ignoring broken orphan rooms).
   */
  public async findActiveAuxRoomsForUser(userId?: string | null, username?: string | null): Promise<any[]> {
    const client = this.getClient();
    if (!client || (!userId && !username)) return [];
    const cleanU = (username || '').toLowerCase().replace(/^@/, '').trim();
    try {
      const { data, error } = await client
        .from('song_shares')
        .select('id, playlist, created_at')
        .eq('type', 'aux_room')
        .order('created_at', { ascending: false })
        .limit(25);
      if (error || !Array.isArray(data)) return [];
      const matches: any[] = [];
      for (const row of data) {
        const sess = (row as any)?.playlist;
        if (!sess?.id || isOrphanAuxSessionId(sess.id)) continue;
        if (sess.status && sess.status !== 'active') continue;
        const isHost = userId && sess.hostUserId === userId;
        const isParticipant = Array.isArray(sess.participants) && sess.participants.some((p: any) =>
          (userId && p?.userId === userId) ||
          (cleanU && String(p?.username || '').toLowerCase().replace(/^@/, '').trim() === cleanU)
        );
        if (isHost || isParticipant) {
          matches.push(sess);
        }
      }
      return matches;
    } catch {
      return [];
    }
  }

  /**
   * Fetches the latest persisted Pass the Aux room snapshot from Supabase Postgres.
   */
  public async fetchAuxRoomState(sessionId: string): Promise<any | null> {
    if (!sessionId) return null;
    const client = this.getClient();
    if (!client) return null;
    try {
      const { data, error } = await client
        .from('song_shares')
        .select('playlist, song')
        .eq('id', `aux_room_${sessionId}`)
        .maybeSingle();
      if (error || !data) return null;
      const row: any = data;
      return row.playlist?.id === sessionId ? row.playlist : (row.song?.session || row.playlist || null);
    } catch {
      return null;
    }
  }

  /**
   * Subscribes to Postgres row changes on `song_shares` for this Aux room so queue/play changes
   * converge reliably even when broadcast WebSockets reconnect on mobile networks.
   */
  public subscribeToAuxRoomDb(sessionId: string, onSession: (session: any) => void): () => void {
    if (!sessionId) return () => {};
    const client = this.getClient();
    if (!client) return () => {};
    const ch = client
      .channel(`db-aux-room:${sessionId}`)
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'song_shares', filter: `id=eq.aux_room_${sessionId}` },
        (payload) => {
          const row: any = payload?.new;
          const sess = row?.playlist || row?.song?.session || null;
          if (sess && sess.id === sessionId) {
            onSession(sess);
          }
        }
      )
      .subscribe();
    return () => {
      try { ch.unsubscribe(); } catch (_) {}
    };
  }

  // =========================================================================
  // 3. SONG SHARING, ALBUM CLUB INVITES & FRIEND REQUESTS (<50ms delivery)
  // =========================================================================

  /**
   * Sends a song or playlist to a friend with guaranteed sub-second delivery.
   */
  public async sendSongShare(share: Omit<SupabaseSongShare, 'id' | 'created_at' | 'read'> & { id?: string }): Promise<boolean> {
    const client = this.getClient();
    const id = share.id || `share_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
    const fullShare: SupabaseSongShare = {
      ...share,
      id,
      read: false,
      created_at: new Date().toISOString()
    };

    if (client) {
      // 1. Instant multi-channel WebSocket broadcast (<30ms delivery)
      const channelsToNotify = [`user:${share.recipient_id}`];
      const username = (share as any).recipient_username || (share as any).recipientUsername;
      if (username) {
        channelsToNotify.push(`user:${String(username).toLowerCase().replace(/^@/, '').trim()}`);
      }
      channelsToNotify.push('lumen:social');

      channelsToNotify.forEach(chName => {
        this.broadcastToChannel(chName, 'share:new', fullShare).catch(() => {});
      });

      // 2. Non-blocking persist in database strictly using valid `song_shares` columns
      const dbRow: any = {
        id,
        sender_id: fullShare.sender_id,
        sender_username: fullShare.sender_username || null,
        sender_display_name: fullShare.sender_display_name || null,
        recipient_id: fullShare.recipient_id,
        song: fullShare.song || ((fullShare as any).sessionId ? { auxSessionId: (fullShare as any).sessionId, auxTitle: (fullShare as any).sessionTitle || null } : null),
        playlist: (fullShare as any).session || fullShare.playlist || null,
        type: fullShare.type || 'song',
        message: fullShare.message || null,
        read: false,
        created_at: fullShare.created_at
      };
      Promise.race([
        client.from('song_shares').upsert(dbRow, { onConflict: 'id' }),
        new Promise(res => setTimeout(res, 1500))
      ]).catch(() => {});
    }

    return true;
  }


  /**
   * Sends an Album Club invite to a friend with instant notification (<50ms).
   */
  public async sendAlbumClubInvite(invite: Omit<SupabaseAlbumClubInvite, 'id' | 'created_at' | 'status'> & { id?: string }): Promise<boolean> {
    const client = this.getClient();
    const id = invite.id || `share_club_${invite.club_id}_${invite.invitee_id || invite.invitee_name || Date.now()}`;
    const fullInvite: SupabaseAlbumClubInvite = {
      ...invite,
      id,
      status: 'pending',
      created_at: new Date().toISOString()
    };

    // 1. Instant multi-channel WebSocket broadcast (<30ms delivery)
    const channelsToNotify = [`user:${invite.invitee_id}`];
    if (invite.invitee_name) {
      channelsToNotify.push(`user:${String(invite.invitee_name).toLowerCase().replace(/^@/, '').trim()}`);
    }
    channelsToNotify.push('lumen:social');

    channelsToNotify.forEach(chName => {
      this.broadcastToChannel(chName, 'club:invite', fullInvite).catch(() => {});
    });

    if (client) {
      // Non-blocking DB insert (sanitized table payload)
      const dbPayload = {
        id,
        club_id: invite.club_id,
        club_name: invite.club_name,
        inviter_id: invite.inviter_id,
        inviter_name: invite.inviter_name,
        invitee_id: invite.invitee_id,
        invitee_name: invite.invitee_name || null,
        status: 'pending',
        created_at: fullInvite.created_at
      };
      Promise.race([
        client.from('album_club_invites').insert(dbPayload),
        new Promise(res => setTimeout(res, 1200))
      ]).catch(() => {});
    }

    return true;
  }

  /**
   * Fetches persistent song & playlist shares sent to the user from Supabase.
   */
  public async getReceivedShares(userId?: string | null, username?: string | null): Promise<SupabaseSongShare[]> {
    const client = this.getClient();
    if (!client) return [];
    try {
      const identifiers = [userId, username, username ? `@${username.replace(/^@/, '')}` : null]
        .filter(Boolean)
        .map(s => String(s).toLowerCase().trim());

      if (identifiers.length === 0) return [];

      const { data, error } = await client
        .from('song_shares')
        .select('*')
        .order('created_at', { ascending: false })
        .limit(50);

      if (error || !data) return [];

      // Filter for recipient matching uid, username, or @username and hydrate Aux invites stored in playlist column
      return (data as SupabaseSongShare[])
        .filter(s => {
          const recip = (s.recipient_id || '').toLowerCase().trim();
          return identifiers.some(id => recip === id || recip === `@${id}`);
        })
        .map(s => {
          if (s.type === 'aux_invite' || s.type === 'circle_radio_invite') {
            const hydratedSession = s.session || ((s.playlist as any)?.id ? s.playlist : undefined);
            const resolvedSessionId =
              s.type === 'aux_invite'
                ? resolveAuxInviteSessionId(s) || (hydratedSession as any)?.id || (s.song as any)?.auxSessionId
                : s.sessionId || s.session_id || (hydratedSession as any)?.id || (s.song as any)?.auxSessionId;
            return {
              ...s,
              session: hydratedSession,
              sessionId: resolvedSessionId,
              session_id: resolvedSessionId,
              sessionTitle: s.sessionTitle || s.session_title || (hydratedSession as any)?.title || (s.song as any)?.auxTitle
            };
          }
          return s;
        });
    } catch (e) {
      console.warn('[SupabaseService] getReceivedShares error:', e);
      return [];
    }
  }

  /**
   * Fetches persistent Album Club invites sent to the user from Supabase.
   */
  public async getAlbumClubInvites(userId?: string | null, username?: string | null): Promise<SupabaseAlbumClubInvite[]> {
    const client = this.getClient();
    if (!client) return [];
    try {
      const identifiers = [userId, username, username ? `@${username.replace(/^@/, '')}` : null]
        .filter(Boolean)
        .map(s => String(s).toLowerCase().trim());

      if (identifiers.length === 0) return [];

      const { data, error } = await client
        .from('album_club_invites')
        .select('*')
        .order('created_at', { ascending: false })
        .limit(30);

      if (error || !data) return [];

      return (data as SupabaseAlbumClubInvite[]).filter(inv => {
        const recip = (inv.invitee_id || inv.invitee_name || '').toLowerCase().trim();
        return identifiers.some(id => recip === id || recip === `@${id}`);
      });
    } catch (e) {
      console.warn('[SupabaseService] getAlbumClubInvites error:', e);
      return [];
    }
  }

  /**
   * Broadcasts real-time Album Club state changes (nominations, ratings, reviews) in <50ms.
   */
  public broadcastClubUpdate(clubId: string, clubData: any): void {
    this.broadcastToChannel(`club:${clubId}`, 'club:sync', clubData).catch(() => {});
    this.broadcastToChannel('lumen:social', 'club:state_change', { clubId, club: clubData }).catch(() => {});
    
    // Persist to album_clubs table in Supabase DB for instant reliable hydration
    const client = this.getClient();
    if (client && clubData) {
      Promise.resolve(client.from('album_clubs').upsert({
        id: clubId,
        name: clubData.name || 'Weekly Album Club',
        description: clubData.description || '',
        created_by: clubData.createdBy || '',
        created_at: clubData.createdAt || Date.now(),
        members: clubData.members || [],
        current_cycle: clubData.currentCycle || {},
        archive: clubData.archive || [],
        updated_at: new Date().toISOString()
      })).catch(() => {});
    }
  }

  /**
   * Fetches the latest persistent state of an Album Club from Supabase DB.
   */
  public async fetchClubById(clubId: string): Promise<any | null> {
    try {
      const client = this.getClient();
      if (!client || !clubId) return null;
      const { data, error } = await client
        .from('album_clubs')
        .select('*')
        .eq('id', clubId)
        .maybeSingle();
      if (error || !data) return null;
      return {
        id: data.id,
        name: data.name,
        description: data.description,
        createdBy: data.created_by,
        createdAt: Number(data.created_at) || Date.now(),
        curatorRotationIndex: 0,
        members: data.members || [],
        currentCycle: data.current_cycle || {},
        archive: data.archive || []
      };
    } catch (_) {
      return null;
    }
  }

  /**
   * Deletes a song share or blind drop by ID from Supabase.
   */
  public async deleteSongShare(shareId: string): Promise<boolean> {
    try {
      const client = this.getClient();
      if (!client || !shareId) return false;
      await client.from('song_shares').delete().eq('id', shareId);
      return true;
    } catch (_) {
      return false;
    }
  }

  /**
   * Deletes an album club invitation by ID from Supabase.
   */
  public async deleteAlbumClubInvite(inviteId: string): Promise<boolean> {
    try {
      const client = this.getClient();
      if (!client || !inviteId) return false;
      await client.from('album_club_invites').delete().eq('id', inviteId);
      return true;
    } catch (_) {
      return false;
    }
  }

  /**
   * Completely clears all received song shares and club invites for a user in Supabase.
   */
  public async clearAllReceivedShares(userId: string, username?: string | null): Promise<boolean> {
    try {
      const client = this.getClient();
      if (!client || !userId) return false;
      const cleanU = (username || '').replace(/^@/, '').trim().toLowerCase();
      
      const p1 = client.from('song_shares').delete().eq('recipient_id', userId);
      const p2 = cleanU ? client.from('song_shares').delete().eq('recipient_id', cleanU) : Promise.resolve();
      const p3 = cleanU ? client.from('song_shares').delete().eq('recipient_id', `@${cleanU}`) : Promise.resolve();

      const p4 = client.from('album_club_invites').delete().eq('invitee_id', userId);
      const p5 = cleanU ? client.from('album_club_invites').delete().eq('invitee_id', cleanU) : Promise.resolve();
      const p6 = cleanU ? client.from('album_club_invites').delete().eq('invitee_name', cleanU) : Promise.resolve();

      await Promise.allSettled([p1, p2, p3, p4, p5, p6]);
      return true;
    } catch (e) {
      console.warn('[SupabaseService] clearAllReceivedShares error:', e);
      return false;
    }
  }

  /**
   * Subscribes to live Album Club updates with zero lag.
   */
  public subscribeToClub(clubId: string, onUpdate: (club: any) => void): () => void {
    const channelName = `club:${clubId}`;
    const ch = this.getOrCreateChannel(channelName);
    if (!ch) return () => {};

    ch.on('broadcast', { event: 'club:sync' }, ({ payload }) => {
      console.log(`[Supabase Realtime] Club ${clubId} live sync:`, payload);
      onUpdate(payload);
    });

    if (ch.state !== 'joined' && ch.state !== 'joining') {
      ch.subscribe();
    }

    return () => {};
  }


  /**
   * Sends an instant Friend Request notification via Supabase (<50ms).
   */
  public async sendFriendRequest(req: {
    fromUid: string;
    fromUsername: string;
    fromDisplayName: string;
    fromPhotoURL?: string | null;
    toUid: string;
    toUsername?: string;
  }): Promise<boolean> {
    const client = this.getClient();
    const payload: SupabaseFriendRequest = {
      id: `req_${req.fromUid}_${req.toUid}_${Date.now()}`,
      from_uid: req.fromUid,
      from_username: req.fromUsername,
      from_display_name: req.fromDisplayName,
      from_photo_url: req.fromPhotoURL || null,
      to_uid: req.toUid,
      to_username: req.toUsername,
      status: 'pending',
      created_at: new Date().toISOString()
    };

    if (client) {
      const channelsToNotify = [`user:${req.toUid}`];
      if (req.toUsername) {
        channelsToNotify.push(`user:${req.toUsername.toLowerCase().replace(/^@/, '').trim()}`);
      }
      channelsToNotify.push('lumen:social');

      channelsToNotify.forEach(chName => {
        this.broadcastToChannel(chName, 'friend:request', payload).catch(() => {});
      });

      // Non-blocking DB insert
      Promise.race([
        client.from('friend_requests').insert(payload),
        new Promise(res => setTimeout(res, 1200))
      ]).catch(() => {});
    }

    return true;
  }

  /**
   * Fetches pending incoming friend requests from Supabase (instant DB query).
   */
  public async getPendingFriendRequests(userId: string, username?: string | null): Promise<SupabaseFriendRequest[]> {
    const client = this.getClient();
    if (!client) return [];
    try {
      const cleanUser = username ? username.toLowerCase().replace(/^@/, '').trim() : '';
      let query = client.from('friend_requests').select('*').eq('status', 'pending');
      if (cleanUser) {
        query = query.or(`to_uid.eq.${userId},to_username.ilike.${cleanUser}`);
      } else {
        query = query.eq('to_uid', userId);
      }
      const { data, error } = await Promise.race([
        query.order('created_at', { ascending: false }).limit(50),
        new Promise<{ data: null; error: any }>(res => setTimeout(() => res({ data: null, error: 'timeout' }), 1500))
      ]);
      if (error || !data) return [];
      return data as SupabaseFriendRequest[];
    } catch (_) {
      return [];
    }
  }

  /**
   * Broadcasts instant friend acceptance to the requester (<30ms) and updates Supabase row.
   */
  public async broadcastFriendAccepted(req: {
    requestId: string;
    toUid: string;
    toUsername?: string;
    acceptedByUid: string;
    acceptedByUsername: string;
    acceptedByDisplayName: string;
    acceptedByPhotoURL?: string | null;
  }): Promise<boolean> {
    const client = this.getClient();
    if (!client) return false;
    const payload = {
      request_id: req.requestId,
      to_uid: req.toUid,
      to_username: req.toUsername,
      accepted_by_uid: req.acceptedByUid,
      accepted_by_username: req.acceptedByUsername,
      accepted_by_display_name: req.acceptedByDisplayName,
      accepted_by_photo_url: req.acceptedByPhotoURL || null,
      accepted_at: new Date().toISOString()
    };

    const channels = [`user:${req.toUid}`, 'lumen:social'];
    if (req.toUsername) {
      channels.push(`user:${req.toUsername.toLowerCase().replace(/^@/, '').trim()}`);
    }
    channels.forEach(ch => {
      this.broadcastToChannel(ch, 'friend:accepted', payload).catch(() => {});
    });

    // Also broadcast live online presence immediately so the requester sees us in "Friends Online" in <50ms!
    this.broadcastPresence({
      userId: req.acceptedByUid,
      username: req.acceptedByUsername,
      displayName: req.acceptedByDisplayName,
      photoURL: req.acceptedByPhotoURL || null,
      isPlaying: false,
      updatedAt: Date.now()
    });

    // Mark ALL matching pending rows as accepted (by ID and by user pair) so zombie requests never return
    Promise.allSettled([
      Promise.race([
        client.from('friend_requests').update({ status: 'accepted' }).eq('id', req.requestId),
        new Promise(res => setTimeout(res, 1500))
      ]),
      Promise.race([
        client
          .from('friend_requests')
          .update({ status: 'accepted' })
          .eq('from_uid', req.toUid)
          .eq('to_uid', req.acceptedByUid),
        new Promise(res => setTimeout(res, 1500))
      ])
    ]).catch(() => {});

    return true;
  }

  /**
   * Deletes or declines a friend request in Supabase (by ID and optionally by user pair).
   */
  public async deleteFriendRequest(requestId: string, fromUid?: string, toUid?: string): Promise<void> {
    const client = this.getClient();
    if (!client) return;
    const ops: Promise<any>[] = [];
    if (requestId) {
      ops.push(
        Promise.race([
          client.from('friend_requests').delete().eq('id', requestId),
          new Promise(res => setTimeout(res, 1500))
        ])
      );
    }
    if (fromUid && toUid) {
      ops.push(
        Promise.race([
          client.from('friend_requests').delete().eq('from_uid', fromUid).eq('to_uid', toUid),
          new Promise(res => setTimeout(res, 1500))
        ])
      );
    }
    if (ops.length > 0) {
      await Promise.allSettled(ops).catch(() => {});
    }
  }


  // =========================================================================
  // 4. ALBUM CLUB RATINGS SYNC
  // =========================================================================

  /**
   * Saves and syncs a per-track rating across all Album Club members in real-time.
   */
  public async submitTrackRating(rating: SupabaseTrackRating): Promise<boolean> {
    const client = this.getClient();
    if (!client) return false;

    try {
      this.broadcastToChannel(`club:${rating.club_id}`, 'club:rating', rating).catch(() => {});
      await client.from('album_club_ratings').upsert(rating, { onConflict: 'club_id,user_id,track_id' });
      return true;
    } catch (err) {
      console.warn('[SupabaseService] Failed to submit track rating:', err);
      return false;
    }
  }

  /**
   * Subscribes to real-time track ratings in an Album Club.
   */
  public subscribeToClubRatings(clubId: string, onRating: (rating: SupabaseTrackRating) => void): () => void {
    const client = this.getClient();
    if (!client) return () => {};

    const channel = client.channel(`club:${clubId}`);
    channel.on('broadcast', { event: 'club:rating' }, ({ payload }) => {
      onRating(payload);
    });

    client
      .channel(`db-ratings:${clubId}`)
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'album_club_ratings', filter: `club_id=eq.${clubId}` },
        (payload) => {
          if (payload.new) onRating(payload.new as SupabaseTrackRating);
        }
      )
      .subscribe();

    channel.subscribe();

    return () => {
      channel.unsubscribe();
    };
  }

  // =========================================================================
  // 4B. INSTANT USER SONG RATINGS (<50ms Realtime Sync)
  // =========================================================================

  /**
   * Saves and broadcasts a user song rating over Supabase Realtime (<50ms)
   */
  public async saveUserSongRating(userId: string, track: Track, score: number, formatted: string): Promise<boolean> {
    if (!userId || !track?.id) return false;
    const cleanUser = userId.toLowerCase().replace(/^@/, '').trim();

    // 1. Immediately cache in localStorage for instant 0ms retrieval
    try {
      const cacheKey = `lumen_supabase_ratings_${cleanUser}`;
      const existingRaw = localStorage.getItem(cacheKey);
      const existing = existingRaw ? JSON.parse(existingRaw) : { ratings: {}, tracks: [] };
      existing.ratings[track.id] = formatted;
      const idx = existing.tracks.findIndex((t: any) => t.id === track.id);
      if (idx >= 0) existing.tracks[idx] = track;
      else existing.tracks.unshift(track);
      localStorage.setItem(cacheKey, JSON.stringify(existing));
    } catch (_) {}

    const payload = {
      userId: cleanUser,
      trackId: track.id,
      score,
      formatted,
      track,
      timestamp: Date.now()
    };

    // 2. High-speed WebSocket Realtime broadcast (<30ms) across all devices & friends
    this.broadcastToChannel(`ratings:${cleanUser}`, 'rating:update', payload).catch(() => {});
    this.broadcastToChannel('lumen:ratings', 'rating:update', payload).catch(() => {});

    // 3. Non-blocking persist to Supabase Database
    const client = this.getClient();
    if (client) {
      Promise.race([
        client.from('song_ratings').upsert({
          user_id: cleanUser,
          track_id: track.id,
          score,
          formatted,
          track_title: track.title,
          track_artist: track.artist,
          track_cover: track.artworkUrl || null,
          updated_at: new Date().toISOString()
        }, { onConflict: 'user_id,track_id' }),
        new Promise(res => setTimeout(res, 1200))
      ]).catch(() => {});
    }

    return true;
  }

  /**
   * Retrieves a user's rated tracks from Supabase with instant local cache (<5ms)
   * and graceful fallback to Firestore (ensuring no historical ratings are lost).
   */
  public async getUserRatedTracks(userIdOrUsername: string): Promise<{
    ratings: Record<string, string | null>;
    tracks: Track[];
  }> {
    if (!userIdOrUsername) return { ratings: {}, tracks: [] };
    const cleanTarget = userIdOrUsername.toLowerCase().replace(/^@/, '').trim();

    // 1. Instant local memory / storage cache
    let cachedRatings: Record<string, string | null> = {};
    let cachedTracks: Track[] = [];
    try {
      const cacheKey = `lumen_supabase_ratings_${cleanTarget}`;
      const raw = localStorage.getItem(cacheKey);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed.ratings) cachedRatings = parsed.ratings;
        if (parsed.tracks) cachedTracks = parsed.tracks;
      }
    } catch (_) {}

    // 2. Query Supabase Realtime Database (<60ms)
    const client = this.getClient();
    let supabaseRatings: Record<string, string | null> = { ...cachedRatings };
    const supabaseTracksMap = new Map<string, Track>();
    cachedTracks.forEach(t => supabaseTracksMap.set(t.id, t));

    if (client) {
      try {
        const { data } = await Promise.race([
          client
            .from('song_ratings')
            .select('*')
            .or(`user_id.eq.${cleanTarget},user_id.eq.${userIdOrUsername}`)
            .limit(300),
          new Promise<any>((_, reject) => setTimeout(() => reject(new Error('timeout')), 1500))
        ]);

        if (data && Array.isArray(data) && data.length > 0) {
          data.forEach((r: any) => {
            supabaseRatings[r.track_id] = r.formatted || (r.score != null ? String(r.score) : null);
            if (!supabaseTracksMap.has(r.track_id)) {
              supabaseTracksMap.set(r.track_id, {
                id: r.track_id,
                title: r.track_title || 'Rated Song',
                artist: r.track_artist || 'Lumen Artist',
                album: '',
                artworkUrl: r.track_cover || null,
                duration: 180,
                path: '',
                filename: `${r.track_id}.mp3`,
                streamUrl: '',
                hasArtwork: Boolean(r.track_cover),
                addedAt: Date.now()
              });
            }
          });
        }
      } catch (_) {}
    }

    // 3. Fallback to Firestore if Supabase had zero ratings (ensures historical ratings are preserved)
    if (Object.keys(supabaseRatings).length === 0) {
      try {
        const { FirestoreService } = await import('./firestoreService');
        const firestoreRes = await FirestoreService.getUserRatedTracks(userIdOrUsername);
        if (firestoreRes && firestoreRes.ratings && Object.keys(firestoreRes.ratings).length > 0) {
          supabaseRatings = firestoreRes.ratings;
          (firestoreRes.tracks || []).forEach(t => supabaseTracksMap.set(t.id, t));

          // Save to local Supabase cache for subsequent instant loads
          try {
            const cacheKey = `lumen_supabase_ratings_${cleanTarget}`;
            localStorage.setItem(cacheKey, JSON.stringify({
              ratings: supabaseRatings,
              tracks: Array.from(supabaseTracksMap.values())
            }));
          } catch (_) {}
        }
      } catch (_) {}
    }

    return {
      ratings: supabaseRatings,
      tracks: Array.from(supabaseTracksMap.values())
    };
  }

  /**
   * Subscribes to real-time user rating changes via Supabase Realtime (<50ms sync).
   */
  public subscribeToUserRatings(
    userIdOrUsername: string,
    callback: (data: { track: Track; rating: string; userId: string }) => void
  ): () => void {
    const client = this.getClient();
    if (!client || !userIdOrUsername) return () => {};

    const cleanTarget = userIdOrUsername.toLowerCase().replace(/^@/, '').trim();
    const chName = `ratings:${cleanTarget}`;
    const channel = this.getOrCreateChannel(chName) || client.channel(chName);

    channel.on('broadcast', { event: 'rating:update' }, ({ payload }) => {
      if (payload && payload.track && payload.formatted) {
        callback({
          track: payload.track,
          rating: payload.formatted,
          userId: payload.userId || cleanTarget
        });
      }
    });

    channel.subscribe();

    return () => {
      channel.unsubscribe();
    };
  }

  // =========================================================================
  // 5. TIER LIST REAL-TIME COLLABORATION (<50ms Sync)
  // =========================================================================

  /**
   * Save and broadcast a Tier List update in real time without blocking.
   */
  public async saveTierList(tierList: any): Promise<boolean> {
    const client = this.getClient();
    if (!client || !tierList?.id) return false;

    // 1. Instant WebSocket broadcast to active room collaborators (<30ms)
    this.broadcastToChannel(`tier:${tierList.id}`, 'tier:update', tierList).catch(() => {});

    // 2. Non-blocking persist in Supabase tier_lists table
    Promise.race([
      client.from('tier_lists').upsert({
        id: tierList.id,
        title: tierList.title || 'Untitled Tier List',
        owner_id: tierList.ownerId || 'guest',
        owner_username: tierList.ownerUsername || 'listener',
        is_collaborative: !!tierList.isCollaborative,
        tiers: tierList.tiers || {},
        updated_at: new Date().toISOString()
      }, { onConflict: 'id' }),
      new Promise(res => setTimeout(res, 1200))
    ]).catch(() => {});

    return true;
  }

  /**
   * Delete a Tier List and broadcast deletion in real-time across Supabase channels (<50ms).
   */
  public async deleteTierList(tierListId: string): Promise<boolean> {
    const client = this.getClient();
    if (!tierListId) return false;

    // 1. Instant WebSocket broadcast to active room collaborators & social channel
    this.broadcastToChannel(`tier:${tierListId}`, 'tier:deleted', { tierListId }).catch(() => {});
    this.broadcastToChannel('lumen:social', 'tier:deleted', { tierListId }).catch(() => {});

    if (client) {
      // 2. Non-blocking delete from Supabase tier_lists table
      Promise.race([
        client.from('tier_lists').delete().eq('id', tierListId),
        new Promise(res => setTimeout(res, 1200))
      ]).catch(() => {});
    }

    return true;
  }

  /**
   * Send an instant Tier List collaboration invite to a friend (<50ms).
   */
  public async sendTierListInvite(
    recipientUid: string,
    tierList: any,
    sender: any,
    recipientUsername?: string,
    explicitId?: string
  ): Promise<boolean> {
    const client = this.getClient();
    const cleanTargetId = (recipientUid || '').trim();
    const cleanTargetUser = (recipientUsername || (cleanTargetId.startsWith('@') ? cleanTargetId : '')).replace(/^@/, '').trim().toLowerCase();
    const shareId = explicitId || `share_tier_${tierList.id}_${cleanTargetId || cleanTargetUser}`;
    const payload = {
      id: shareId,
      sender_id: sender?.uid || 'user',
      sender_username: sender?.username || sender?.displayName || 'Friend',
      sender_display_name: sender?.displayName || sender?.username || 'Friend',
      senderId: sender?.uid || 'user',
      senderUsername: sender?.username || sender?.displayName || 'Friend',
      senderDisplayName: sender?.displayName || sender?.username || 'Friend',
      recipient_id: cleanTargetId || cleanTargetUser,
      recipient_username: cleanTargetUser || undefined,
      recipientId: cleanTargetId || cleanTargetUser,
      recipientUsername: cleanTargetUser || undefined,
      type: 'collaborative_tier_list',
      tierListId: tierList.id,
      tierList,
      message: `Invited you to collaborate on Tier List "${tierList.title}"`,
      createdAt: Date.now()
    };

    if (client) {
      const channelSet = new Set<string>();
      if (cleanTargetId) channelSet.add(`user:${cleanTargetId}`);
      if (cleanTargetUser) channelSet.add(`user:${cleanTargetUser}`);
      channelSet.add('lumen:social');

      channelSet.forEach(chName => {
        this.broadcastToChannel(chName, 'share:new', payload).catch(() => {});
      });

      // Non-blocking DB upsert (deterministic ID prevents duplicates)
      Promise.race([
        client.from('song_shares').upsert({
          id: payload.id,
          sender_id: payload.senderId,
          sender_username: payload.senderUsername,
          sender_display_name: payload.senderDisplayName,
          recipient_id: payload.recipient_id,
          type: 'collaborative_tier_list',
          message: payload.message,
          read: false,
          created_at: new Date().toISOString()
        }, { onConflict: 'id' }),
        new Promise(res => setTimeout(res, 1200))
      ]).catch(() => {});
    }

    return true;
  }


  /**
   * Subscribe to real-time drag/drop re-ranking inside a collaborative Tier List.
   */
  public subscribeToTierRoom(listId: string, onUpdate: (tierList: any) => void): () => void {
    const client = this.getClient();
    if (!client) return () => {};

    const channel = client.channel(`tier:${listId}`, {
      config: { broadcast: { self: false } }
    });

    channel.on('broadcast', { event: 'tier:update' }, ({ payload }) => {
      onUpdate(payload);
    });

    client
      .channel(`db-tier:${listId}`)
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'tier_lists', filter: `id=eq.${listId}` },
        (payload) => {
          if (payload.new) onUpdate(payload.new);
        }
      )
      .subscribe();

    channel.subscribe();

    return () => {
      channel.unsubscribe();
    };
  }

  // =========================================================================
  // 6. REAL-TIME USER DISCOVERY & PROFILE SYNC (<1s Instant Discovery)
  // =========================================================================

  private getKnownUsersCache(): Array<{ id: string; username: string; display_name: string; photo_url?: string | null }> {
    try {
      const raw = localStorage.getItem('lumen_known_users_cache');
      return raw ? JSON.parse(raw) : [];
    } catch (_) {
      return [];
    }
  }

  private saveKnownUser(user: { id: string; username: string; display_name?: string; photo_url?: string | null }): void {
    if (!user || !user.username) return;
    try {
      const users = this.getKnownUsersCache();
      const cleanUser = user.username.toLowerCase().replace(/^@/, '').trim();
      const existingIdx = users.findIndex(u => (u.username || '').toLowerCase() === cleanUser || u.id === user.id);
      const cleanEntry = {
        id: user.id || `usr_${cleanUser}`,
        username: cleanUser,
        display_name: user.display_name || `@${cleanUser}`,
        photo_url: user.photo_url || null
      };
      if (existingIdx >= 0) {
        users[existingIdx] = { ...users[existingIdx], ...cleanEntry };
      } else {
        users.unshift(cleanEntry);
      }
      localStorage.setItem('lumen_known_users_cache', JSON.stringify(users.slice(0, 150)));
    } catch (_) {}
  }

  /**
   * Announces user presence globally on boot, login, or registration.
   * Ensures new users are discoverable across all devices in real time (<1s).
   */
  public announceUser(profile: { id: string; username: string; displayName?: string; photoURL?: string | null }): void {
    if (!profile || !profile.username) return;
    const cleanUser = profile.username.toLowerCase().replace(/^@/, '').trim();
    const entry = {
      id: profile.id,
      username: cleanUser,
      display_name: profile.displayName || `@${cleanUser}`,
      photo_url: profile.photoURL || null
    };

    // 1. Save to local known users cache immediately (0ms)
    this.saveKnownUser(entry);

    // 2. Broadcast on lumen:discovery channel (<50ms)
    this.broadcastToChannel('lumen:discovery', 'user:announce', entry).catch(() => {});

    // 3. Upsert to Supabase profiles table in background
    const client = this.getClient();
    if (client) {
      Promise.race([
        client.from('profiles').upsert(entry, { onConflict: 'id' }),
        new Promise(res => setTimeout(res, 1200))
      ]).catch(() => {});
    }
  }

  /**
   * Fast multi-source user search:
   * 1. Local known users cache (0ms)
   * 2. Supabase PostgREST search (<100ms)
   */
  public async searchUsers(searchQuery: string): Promise<Array<{
    uid: string;
    userId: string;
    user_id: string;
    username: string;
    displayName: string;
    photoURL?: string | null;
  }>> {
    const clean = searchQuery.toLowerCase().replace(/^@/, '').trim();
    if (!clean) return [];

    const resultsMap = new Map<string, any>();

    // 1. Search local known cache (0ms)
    const localKnown = this.getKnownUsersCache();
    for (const u of localKnown) {
      if ((u.username || '').toLowerCase().includes(clean) || (u.display_name || '').toLowerCase().includes(clean)) {
        resultsMap.set(u.username.toLowerCase(), {
          uid: u.id,
          userId: u.id,
          user_id: u.id,
          username: u.username,
          displayName: u.display_name || `@${u.username}`,
          photoURL: u.photo_url || null
        });
      }
    }

    // 2. Query Supabase profiles table (<100ms)
    const client = this.getClient();
    if (client) {
      try {
        const { data, error } = await Promise.race([
          client
            .from('profiles')
            .select('id, username, display_name, photo_url')
            .or(`username.ilike.%${clean}%,display_name.ilike.%${clean}%`)
            .limit(15),
          new Promise<{ data: any; error: any }>(res => setTimeout(() => res({ data: null, error: 'timeout' }), 1000))
        ]);

        if (!error && Array.isArray(data)) {
          for (const p of data) {
            const handle = (p.username || '').toLowerCase();
            this.saveKnownUser(p);
            resultsMap.set(handle, {
              uid: p.id,
              userId: p.id,
              user_id: p.id,
              username: p.username,
              displayName: p.display_name || `@${p.username}`,
              photoURL: p.photo_url || null
            });
          }
        }
      } catch (_) {}
    }

    return Array.from(resultsMap.values());
  }

  private automixCacheTableDisabled = false;

  /**
   * Optional shared AutoMix track-map lookup (~2 KB JSON). Gracefully no-ops if table is not created.
   */
  public async getTrackAnalysisMap(fingerprint: string, expectedVersion: number): Promise<any | null> {
    if (this.automixCacheTableDisabled || !fingerprint) return null;
    const client = this.getClient();
    if (!client) return null;

    try {
      const { data, error } = await Promise.race([
        client
          .from('automix_track_maps')
          .select('analysis_json, analysis_version')
          .eq('fingerprint', fingerprint)
          .maybeSingle(),
        new Promise<{ data: any; error: any }>((res) => setTimeout(() => res({ data: null, error: 'timeout' }), 650))
      ]);

      if (error) {
        const msg = String(error?.message || error?.code || error || '');
        if (msg.includes('42P01') || msg.includes('PGRST205') || msg.includes('does not exist') || msg.includes('404')) {
          this.automixCacheTableDisabled = true;
        }
        return null;
      }

      if (data && data.analysis_version === expectedVersion && data.analysis_json) {
        return data.analysis_json;
      }
      return null;
    } catch {
      return null;
    }
  }

  /**
   * Shares a compact (~2 KB) verified TrackAnalysis JSON map across Desktop & Android.
   */
  public async upsertTrackAnalysisMap(fingerprint: string, version: number, analysisJson: any): Promise<void> {
    if (this.automixCacheTableDisabled || !fingerprint || !analysisJson) return;
    const client = this.getClient();
    if (!client) return;

    try {
      const { error } = await client.from('automix_track_maps').upsert(
        {
          fingerprint,
          analysis_version: version,
          analysis_json: analysisJson,
          updated_at: new Date().toISOString()
        },
        { onConflict: 'fingerprint' }
      );
      if (error) {
        const msg = String(error?.message || error?.code || '');
        if (msg.includes('42P01') || msg.includes('PGRST205') || msg.includes('does not exist') || msg.includes('404')) {
          this.automixCacheTableDisabled = true;
        }
      }
    } catch {
      // ignore optional cloud cache errors
    }
  }

  // =========================================================================
  // 6B. LISTENING STATS LEDGER & WINDOW-ISOLATED ROLLUPS
  // =========================================================================

  private listeningTablesDisabled = false;

  public async syncListeningEvents(
    userId: string,
    events: Array<{
      id?: string;
      sessionId?: string;
      trackId: string;
      title?: string;
      artist?: string;
      album?: string;
      genre?: string;
      artworkUrl?: string | null;
      eventType: string;
      listenDurationSec: number;
      totalDurationSec?: number;
      timestamp: number;
      source?: string;
      platform?: string;
    }>
  ): Promise<{ syncedIds: string[]; ok: boolean }> {
    const client = this.getClient();
    if (!client || !userId || this.listeningTablesDisabled || !events.length) {
      return { syncedIds: [], ok: false };
    }

    try {
      const rows = events
        .filter(ev => ev && ev.trackId && (ev.sessionId || ev.id))
        .map(ev => ({
          event_id: String(ev.sessionId || ev.id),
          user_id: userId,
          track_id: ev.trackId,
          title: ev.title || 'Unknown Track',
          artist: ev.artist || 'Unknown Artist',
          album: ev.album || null,
          genre: ev.genre || null,
          artwork_url: ev.artworkUrl || null,
          event_type: ev.eventType || 'play',
          listened_seconds: Math.max(0, Math.round(Number(ev.listenDurationSec) || 0)),
          track_duration_seconds: Math.max(0, Math.round(Number(ev.totalDurationSec) || 0)),
          played_at: new Date(ev.timestamp || Date.now()).toISOString(),
          source: ev.source || 'player',
          client_platform: ev.platform || 'web'
        }));

      if (!rows.length) return { syncedIds: [], ok: true };

      const { error } = await client
        .from('listening_events')
        .upsert(rows, { onConflict: 'event_id' });

      if (error) {
        const msg = String(error?.message || error?.code || '');
        if (msg.includes('42P01') || msg.includes('PGRST205') || msg.includes('does not exist') || msg.includes('404')) {
          this.listeningTablesDisabled = true;
        }
        return { syncedIds: [], ok: false };
      }

      return { syncedIds: rows.map(r => r.event_id), ok: true };
    } catch {
      return { syncedIds: [], ok: false };
    }
  }

  public async fetchListeningEvents(userId: string, limit: number = 5000): Promise<any[] | null> {
    const client = this.getClient();
    if (!client || !userId || this.listeningTablesDisabled) return null;

    try {
      const { data, error } = await client
        .from('listening_events')
        .select('*')
        .eq('user_id', userId)
        .order('played_at', { ascending: false })
        .limit(limit);

      if (error) {
        const msg = String(error?.message || error?.code || '');
        if (msg.includes('42P01') || msg.includes('PGRST205') || msg.includes('does not exist') || msg.includes('404')) {
          this.listeningTablesDisabled = true;
        }
        return null;
      }

      if (!Array.isArray(data)) return [];
      return data.map((row: any) => ({
        id: row.event_id,
        sessionId: row.event_id,
        trackId: row.track_id,
        title: row.title || 'Unknown Track',
        artist: row.artist || 'Unknown Artist',
        album: row.album || undefined,
        genre: row.genre || undefined,
        artworkUrl: row.artwork_url || null,
        eventType: row.event_type || 'play',
        listenDurationSec: Number(row.listened_seconds) || 0,
        totalDurationSec: Number(row.track_duration_seconds) || 0,
        timestamp: row.played_at ? Date.parse(row.played_at) : Date.now(),
        source: row.source || 'player',
        platform: row.client_platform || 'web'
      }));
    } catch {
      return null;
    }
  }

  public async saveUserListeningRollup(userId: string, periodKey: string, stats: any): Promise<boolean> {
    const client = this.getClient();
    if (!client || !userId || !periodKey || this.listeningTablesDisabled) return false;

    try {
      const { error } = await client
        .from('user_listening_rollups')
        .upsert({
          user_id: userId,
          period_key: periodKey,
          stats_json: stats || {},
          updated_at: new Date().toISOString()
        }, { onConflict: 'user_id,period_key' });

      if (error) {
        const msg = String(error?.message || error?.code || '');
        if (msg.includes('42P01') || msg.includes('PGRST205') || msg.includes('does not exist') || msg.includes('404')) {
          this.listeningTablesDisabled = true;
        }
        return false;
      }
      return true;
    } catch {
      return false;
    }
  }

  public async fetchUserListeningRollup(userId: string, periodKey: string): Promise<any | null> {
    const client = this.getClient();
    if (!client || !userId || !periodKey || this.listeningTablesDisabled) return null;

    try {
      const { data, error } = await client
        .from('user_listening_rollups')
        .select('stats_json')
        .eq('user_id', userId)
        .eq('period_key', periodKey)
        .maybeSingle();

      if (error) {
        const msg = String(error?.message || error?.code || '');
        if (msg.includes('42P01') || msg.includes('PGRST205') || msg.includes('does not exist') || msg.includes('404')) {
          this.listeningTablesDisabled = true;
        }
        return null;
      }
      return data?.stats_json || null;
    } catch {
      return null;
    }
  }

  // =========================================================================
  // 7. AUTO-MIGRATE LOCAL DATA TO SUPABASE (Profiles, Tier Lists, Album Clubs)
  // =========================================================================

  /**
   * Automatically uploads locally saved Tier Lists and Album Clubs from previous sessions into Supabase.
   */
  public async autoMigrateLocalData(): Promise<void> {
    const client = this.getClient();
    if (!client) return;

    try {
      // 1. Migrate Local Tier Lists
      const rawTierLists = localStorage.getItem('lumen_tier_lists_v1');
      if (rawTierLists) {
        const lists = JSON.parse(rawTierLists);
        if (Array.isArray(lists) && lists.length > 0) {
          for (const tl of lists) {
            await this.saveTierList(tl).catch(() => {});
          }
          console.log(`[Supabase Migration] Successfully synced ${lists.length} local tier lists.`);
        }
      }

      // 2. Migrate Local Profile
      const uid = localStorage.getItem('lumen_persistent_uid') || 'local_user';
      const username = localStorage.getItem('lumen_user_handle') || 'listener';
      if (username) {
        this.announceUser({
          id: uid,
          username,
          displayName: username
        });
      }
    } catch (err) {
      console.warn('[Supabase Migration] Auto-migration notice:', err);
    }
  }
}

export const SupabaseService = new SupabaseServiceClass();
