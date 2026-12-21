import React, { useState, useEffect } from 'react';
import { X, Send, Check, Sliders, Sparkles } from 'lucide-react';
import { FriendProfileData } from './friendsTypes';
import { MixProjectStore } from '../../../services/mixstudio/mixProjectStore';
import type { SavedMixProject } from '../../../services/mixstudio/mixStudioTypes';
import { SupabaseService } from '../../../services/supabaseService';
import { FirestoreService } from '../../../services/firestoreService';
import { WatchSoundService } from '../../../services/watchSoundService';
import { CoverImage } from '../../common/CoverImage';
import { InitialAvatar } from '../../common/InitialAvatar';

import { AppUser } from '../../../services/firebaseAuthService';

interface Props {
  isOpen: boolean;
  onClose: () => void;
  friends: FriendProfileData[];
  currentUser: AppUser | null;
  dominantColor: string;
  onShareSent?: (msg: string) => void;
}

export const ShareMixModal: React.FC<Props> = ({
  isOpen,
  onClose,
  friends,
  currentUser,
  dominantColor,
  onShareSent
}) => {
  const [mixes, setMixes] = useState<SavedMixProject[]>([]);
  const [selectedMixId, setSelectedMixId] = useState<string | null>(null);
  const [selectedFriendIds, setSelectedFriendIds] = useState<string[]>([]);
  const [message, setMessage] = useState('');
  const [isSending, setIsSending] = useState(false);

  useEffect(() => {
    if (!isOpen) return;
    const list = MixProjectStore.listProjects();
    setMixes(list);
    setSelectedMixId((prev) => (prev && list.some((m) => m.id === prev) ? prev : list[0]?.id || null));
    setSelectedFriendIds([]);
    setMessage('');
  }, [isOpen]);

  if (!isOpen) return null;

  const selectedMix = mixes.find((m) => m.id === selectedMixId) || null;

  const toggleFriend = (uid: string) => {
    WatchSoundService.playTick(1.0);
    setSelectedFriendIds((prev) =>
      prev.includes(uid) ? prev.filter((id) => id !== uid) : [...prev, uid]
    );
  };

  const handleSend = async () => {
    if (!selectedMix || selectedFriendIds.length === 0 || isSending) return;
    setIsSending(true);
    WatchSoundService.playTick(1.25);

    const senderUid = currentUser?.uid || localStorage.getItem('lumen_persistent_uid') || 'local_user';
    const senderUsername = (currentUser?.username || localStorage.getItem('lumen_user_handle') || 'listener').replace(/^@/, '');
    const senderDisplayName = currentUser?.displayName || senderUsername;
    const fromUser: AppUser = currentUser || {
      uid: senderUid,
      username: senderUsername,
      displayName: senderDisplayName,
      email: null,
      emailVerified: false,
      photoURL: null,
      isGuest: false,
      hasCompletedOnboarding: true
    };

    const mixWithAuthor: SavedMixProject = {
      ...selectedMix,
      sharedByUsername: senderUsername
    };
    const mixTrack = MixProjectStore.buildTrackForProject(mixWithAuthor);
    const note = message.trim() || `Check out my mix: ${selectedMix.deckA.title} → ${selectedMix.deckB.title}`;

    try {
      await Promise.all(
        selectedFriendIds.map(async (targetUid) => {
          const friend = friends.find((f) => f.userId === targetUid);
          if (!friend) return;
          const shareId = `mixshare_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;

          await Promise.allSettled([
            SupabaseService.sendSongShare({
              id: shareId,
              sender_id: senderUid,
              sender_username: senderUsername,
              sender_display_name: senderDisplayName,
              recipient_id: friend.userId,
              recipient_username: friend.username,
              type: 'song',
              song: mixTrack,
              message: note
            }),
            FirestoreService.sendSongShare(
              fromUser,
              friend.userId,
              mixTrack,
              note,
              friend.username
            )
          ]);
        })
      );

      onShareSent?.(
        `Shared mix "${selectedMix.name}" with ${selectedFriendIds.length} ${selectedFriendIds.length === 1 ? 'friend' : 'friends'}!`
      );
      onClose();
    } catch {
      onShareSent?.('Could not share mix right now. Please try again.');
    } finally {
      setIsSending(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-[130] bg-black/80 backdrop-blur-2xl flex items-center justify-center p-4 animate-fadeIn"
      onClick={onClose}
    >
      <div
        className="w-full max-w-lg max-h-[85vh] flex flex-col rounded-3xl bg-gradient-to-br from-[#121622] via-[#0c0f18] to-black border border-white/15 shadow-2xl overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="px-5 py-4 border-b border-white/10 flex items-center justify-between gap-2">
          <div className="flex items-center gap-2.5">
            <div className="w-9 h-9 rounded-xl bg-cyan-500/15 border border-cyan-400/30 flex items-center justify-center text-cyan-300">
              <Sliders className="w-4 h-4" />
            </div>
            <div>
              <h3 className="text-sm sm:text-base font-black text-white">Share a Mix</h3>
              <p className="text-[11px] text-white/50">Sends both songs with your exact transition intact</p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close Share Mix modal"
            className="w-8 h-8 rounded-full bg-white/10 hover:bg-white/20 flex items-center justify-center text-white/70 hover:text-white cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-5 space-y-5">
          {/* Step 1: Select Saved Mix */}
          <div className="space-y-2">
            <div className="text-[11px] font-bold uppercase tracking-wider text-white/60">
              1. Choose Your Mix ({mixes.length})
            </div>

            {mixes.length === 0 ? (
              <div className="p-6 rounded-2xl bg-white/[0.03] border border-white/10 text-center space-y-1.5">
                <Sparkles className="w-5 h-5 text-cyan-400 mx-auto" />
                <p className="text-xs font-bold text-white">No saved mixes yet</p>
                <p className="text-[11px] text-white/50">
                  Open the Mix tab, blend two songs, and save to My Mixes to share them here.
                </p>
              </div>
            ) : (
              <div className="space-y-2 max-h-48 overflow-y-auto pr-1">
                {mixes.map((mix) => {
                  const isSelected = mix.id === selectedMixId;
                  return (
                    <button
                      key={mix.id}
                      type="button"
                      onClick={() => {
                        WatchSoundService.playTick(1.0);
                        setSelectedMixId(mix.id);
                      }}
                      className={`w-full p-2.5 rounded-2xl border flex items-center gap-3 text-left transition-all cursor-pointer ${
                        isSelected
                          ? 'bg-cyan-500/15 border-cyan-400/50 shadow-[0_0_16px_rgba(6,182,212,0.2)]'
                          : 'bg-white/[0.03] border-white/10 hover:bg-white/[0.07]'
                      }`}
                    >
                      <div className="w-11 h-11 rounded-xl overflow-hidden bg-black/60 border border-white/15 flex-shrink-0">
                        <CoverImage
                          src={mix.deckB.artworkUrl || mix.deckA.artworkUrl || null}
                          alt={mix.name}
                          title={mix.name}
                          artist={mix.deckB.artist}
                          size={100}
                          className="w-full h-full object-cover"
                        />
                      </div>
                      <div className="min-w-0 flex-1">
                        <div className="text-xs font-bold text-white truncate">{mix.name}</div>
                        <div className="text-[11px] text-white/55 truncate">
                          {mix.deckA.title} → {mix.deckB.title}
                        </div>
                      </div>
                      {isSelected && (
                        <div className="w-6 h-6 rounded-full bg-cyan-400 text-black flex items-center justify-center flex-shrink-0">
                          <Check className="w-3.5 h-3.5 stroke-[3]" />
                        </div>
                      )}
                    </button>
                  );
                })}
              </div>
            )}
          </div>

          {/* Step 2: Select Friends */}
          {mixes.length > 0 && (
            <div className="space-y-2">
              <div className="text-[11px] font-bold uppercase tracking-wider text-white/60">
                2. Send To Friends ({selectedFriendIds.length} selected)
              </div>
              {friends.length === 0 ? (
                <div className="p-4 rounded-2xl bg-white/[0.03] border border-white/10 text-center text-xs text-white/50">
                  Add friends first to share your mixes directly.
                </div>
              ) : (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 max-h-40 overflow-y-auto pr-1">
                  {friends.map((friend) => {
                    const selected = selectedFriendIds.includes(friend.userId);
                    return (
                      <button
                        key={friend.userId}
                        type="button"
                        onClick={() => toggleFriend(friend.userId)}
                        className={`p-2.5 rounded-2xl border flex items-center gap-2.5 text-left transition-all cursor-pointer ${
                          selected
                            ? 'bg-white/15 border-cyan-400/50 text-white'
                            : 'bg-white/[0.03] border-white/10 text-white/75 hover:bg-white/[0.07]'
                        }`}
                      >
                        <InitialAvatar name={friend.displayName || friend.username} size="xs" isOnline={friend.isOnline} />
                        <div className="min-w-0 flex-1">
                          <div className="text-xs font-bold truncate">{friend.displayName || friend.username}</div>
                          <div className="text-[10px] text-white/45 truncate">@{friend.username}</div>
                        </div>
                        {selected && <Check className="w-4 h-4 text-cyan-300 flex-shrink-0" />}
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          )}

          {/* Optional Note */}
          {mixes.length > 0 && friends.length > 0 && (
            <div className="space-y-1.5">
              <label className="text-[11px] font-bold uppercase tracking-wider text-white/60 block">
                Note (optional)
              </label>
              <input
                type="text"
                value={message}
                onChange={(e) => setMessage(e.target.value)}
                placeholder="Wait for the drop on this transition..."
                maxLength={140}
                className="w-full px-3.5 py-2.5 rounded-xl bg-white/[0.05] border border-white/15 text-xs text-white placeholder-white/35 focus:outline-none focus:border-cyan-400/60"
              />
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="px-5 py-4 border-t border-white/10 flex items-center justify-end gap-2">
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-2 rounded-full bg-white/10 hover:bg-white/15 text-xs font-semibold text-white/80 cursor-pointer"
          >
            Cancel
          </button>
          <button
            type="button"
            disabled={!selectedMix || selectedFriendIds.length === 0 || isSending}
            onClick={handleSend}
            className="px-5 py-2 rounded-full text-black font-bold text-xs flex items-center gap-1.5 disabled:opacity-40 cursor-pointer transition-transform active:scale-95"
            style={{ backgroundColor: dominantColor || '#06b6d4' }}
          >
            <Send className="w-3.5 h-3.5" />
            <span>{isSending ? 'Sharing...' : 'Share Mix'}</span>
          </button>
        </div>
      </div>
    </div>
  );
};
