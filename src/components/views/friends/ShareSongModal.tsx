import React, { useState, useEffect } from 'react';
import { X, Send, Music2, Check, Loader2, Users } from 'lucide-react';
import { Track } from '../../../types/music';
import { FriendProfileData } from './friendsTypes';
import { FirestoreService } from '../../../services/firestoreService';
import { AppUser } from '../../../services/firebaseAuthService';
import { WatchSoundService } from '../../../services/watchSoundService';
import { CoverImage } from '../../common/CoverImage';

interface Props {
  isOpen: boolean;
  onClose: () => void;
  defaultTrack: Track | null;
  defaultNote?: string;
  headerTitle?: string;
  friends: FriendProfileData[];
  preselectedFriendUsername?: string;
  recentTracks: Track[];
  currentUser: AppUser | null;
  dominantColor: string;
  onShareSent: (message: string) => void;
}

export const ShareSongModal: React.FC<Props> = ({
  isOpen,
  onClose,
  defaultTrack,
  defaultNote = '',
  headerTitle,
  friends,
  preselectedFriendUsername = '',
  recentTracks,
  currentUser,
  onShareSent
}) => {
  const [selectedTrack, setSelectedTrack] = useState<Track | null>(defaultTrack || recentTracks[0] || null);
  const [selectedUsernames, setSelectedUsernames] = useState<string[]>(
    preselectedFriendUsername ? [preselectedFriendUsername] : []
  );
  const [loadedFriends, setLoadedFriends] = useState<FriendProfileData[]>(friends);
  const [note, setNote] = useState(defaultNote);
  const [isPickerOpen, setIsPickerOpen] = useState(false);
  const [isSending, setIsSending] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    if (!isOpen) return;
    setSelectedTrack(defaultTrack || recentTracks[0] || null);
    setNote(defaultNote || '');
    setSelectedUsernames(preselectedFriendUsername ? [preselectedFriendUsername] : []);
    setErrorMsg(null);
    setIsPickerOpen(false);
  }, [isOpen, defaultTrack?.id, defaultNote, preselectedFriendUsername]);

  useEffect(() => {
    if (friends.length > 0) {
      setLoadedFriends(friends);
      return;
    }
    if (!isOpen || !currentUser?.uid) return;
    let cancelled = false;
    FirestoreService.getFriends(currentUser.uid)
      .then((list: any[]) => {
        if (!cancelled && Array.isArray(list)) {
          setLoadedFriends(
            list.map((f: any) => ({
              userId: f.uid || f.userId || f.id,
              username: f.username || f.displayName || 'friend',
              displayName: f.displayName || f.username || 'Friend',
              photoURL: f.photoURL || null,
              bio: f.bio || '',
              isOnline: Boolean(f.isOnline),
              currentlyPlaying: f.currentlyPlaying || null
            }))
          );
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [isOpen, friends, currentUser?.uid]);

  if (!isOpen) return null;

  const allSelected = loadedFriends.length > 0 && selectedUsernames.length === loadedFriends.length;

  const toggleFriend = (username: string) => {
    setErrorMsg(null);
    setSelectedUsernames((prev) =>
      prev.includes(username) ? prev.filter((u) => u !== username) : [...prev, username]
    );
  };

  const toggleAllFriends = () => {
    setErrorMsg(null);
    if (allSelected) {
      setSelectedUsernames([]);
    } else {
      setSelectedUsernames(loadedFriends.map((f) => f.username));
    }
  };

  const handleSend = async () => {
    if (!selectedTrack) {
      setErrorMsg('Please select a song to share');
      return;
    }
    if (!currentUser) {
      setErrorMsg('Please sign in to share with friends');
      return;
    }
    const targets = loadedFriends.filter((f) => selectedUsernames.includes(f.username));
    if (targets.length === 0) {
      setErrorMsg('Please select at least one friend (or All Friends)');
      return;
    }

    setIsSending(true);
    WatchSoundService.playTick(1.2);
    const label =
      targets.length === loadedFriends.length && targets.length > 1
        ? `all ${targets.length} friends`
        : targets.length === 1
          ? `@${targets[0].username}`
          : `${targets.length} friends`;
    onShareSent(`"${selectedTrack.title}" shared with ${label}!`);
    setIsSending(false);
    onClose();

    // Background delivery to every selected friend without blocking the UI
    Promise.all(
      targets.map((targetFriend) =>
        FirestoreService.sendSongShare(
          currentUser,
          targetFriend.userId,
          selectedTrack,
          note.trim() || undefined,
          targetFriend.username
        ).catch((err: any) => {
          console.warn('[ShareSongModal] Background share error:', err);
        })
      )
    ).catch(() => {});
  };

  return (
    <div 
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/80 backdrop-blur-xl animate-fadeIn"
      onClick={onClose}
    >
      <div 
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-md rounded-3xl p-5 sm:p-6 bg-gradient-to-br from-white/[0.12] via-white/[0.04] to-black/85 backdrop-blur-3xl border border-white/20 shadow-[0_30px_90px_rgba(0,0,0,0.85)] space-y-4 relative"
        style={{
          boxShadow: '0 25px 60px rgba(0, 0, 0, 0.9), inset 0 1.5px 1.5px 0 rgba(255, 255, 255, 0.35)'
        }}
      >
        {/* Header */}
        <div className="flex items-center justify-between pb-1">
          <div className="flex items-center gap-2">
            <div className="w-8 h-8 rounded-full bg-cyan-500/10 border border-cyan-500/20 flex items-center justify-center text-cyan-400">
              <Send className="w-4 h-4" />
            </div>
            <h3 className="text-base font-bold text-white">{headerTitle || 'Share with Friends'}</h3>
          </div>

          <button
            onClick={onClose}
            className="p-1.5 text-white/50 hover:text-white transition-colors cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Error Alert */}
        {errorMsg && (
          <div className="p-2.5 rounded-xl bg-rose-500/15 border border-rose-500/30 text-rose-300 text-xs">
            {errorMsg}
          </div>
        )}

        {/* Selected Track Preview Card */}
        {selectedTrack ? (
          <div className="p-3 rounded-2xl bg-white/[0.04] border border-white/10 flex items-center justify-between gap-3">
            <div className="flex items-center gap-3 min-w-0">
              <div className="w-12 h-12 rounded-xl overflow-hidden bg-black/60 border border-white/15 flex-shrink-0">
                <CoverImage
                  src={selectedTrack.artworkUrl || null}
                  alt={selectedTrack.title}
                  title={selectedTrack.title}
                  artist={selectedTrack.artist}
                  size={100}
                  className="w-full h-full object-cover"
                />
              </div>
              <div className="min-w-0">
                <div className="text-xs font-bold text-white truncate">{selectedTrack.title}</div>
                <div className="text-[11px] text-white/60 truncate mt-0.5">{selectedTrack.artist}</div>
              </div>
            </div>

            <button
              type="button"
              onClick={() => setIsPickerOpen(prev => !prev)}
              className="px-2.5 py-1 rounded-full bg-white/10 hover:bg-white/20 text-[11px] font-semibold text-white/80 hover:text-white transition-colors flex-shrink-0"
            >
              Change
            </button>
          </div>
        ) : (
          <button
            type="button"
            onClick={() => setIsPickerOpen(true)}
            className="w-full p-4 rounded-2xl border border-dashed border-white/20 hover:border-white/40 text-center text-white/50 text-xs flex items-center justify-center gap-2"
          >
            <Music2 className="w-4 h-4" />
            <span>Select a song to share</span>
          </button>
        )}

        {/* Quick Song Picker Drawer (if changing song) */}
        {isPickerOpen && (
          <div className="p-3 rounded-2xl bg-black/80 border border-white/15 max-h-48 overflow-y-auto space-y-2 no-scrollbar">
            <div className="text-[10px] font-mono uppercase text-white/50">Recent & Library Tracks</div>
            {recentTracks.map((tr) => (
              <div
                key={tr.id}
                onClick={() => {
                  setSelectedTrack(tr);
                  setIsPickerOpen(false);
                }}
                className="flex items-center justify-between p-2 rounded-xl hover:bg-white/10 cursor-pointer text-xs transition-colors"
              >
                <div className="truncate mr-2">
                  <span className="font-semibold text-white">{tr.title}</span>
                  <span className="text-white/40 ml-1.5">• {tr.artist}</span>
                </div>
                {selectedTrack?.id === tr.id && <Check className="w-3.5 h-3.5 text-lumen-cyan" />}
              </div>
            ))}
          </div>
        )}

        {/* Recipient Selection: Multi-Friend Pills + All Friends */}
        <div className="space-y-2">
          <div className="flex items-center justify-between">
            <label className="text-[11px] font-semibold text-white/65">
              Choose Friends ({selectedUsernames.length} selected)
            </label>
            {loadedFriends.length > 0 && (
              <button
                type="button"
                onClick={toggleAllFriends}
                className={`px-2.5 py-1 rounded-full text-[11px] font-bold border flex items-center gap-1 cursor-pointer transition-all ${
                  allSelected
                    ? 'bg-lumen-cyan/25 border-lumen-cyan text-lumen-cyan'
                    : 'bg-white/[0.06] border-white/15 text-white/75 hover:text-white'
                }`}
              >
                <Users className="w-3 h-3" />
                <span>{allSelected ? 'Deselect All' : 'All Friends'}</span>
              </button>
            )}
          </div>

          {loadedFriends.length === 0 ? (
            <div className="p-3 rounded-2xl bg-white/[0.04] border border-white/10 text-xs text-white/55 text-center">
              No friends added yet. Add friends in the Friends tab to share songs &amp; mixes!
            </div>
          ) : (
            <div className="max-h-40 overflow-y-auto flex flex-wrap gap-2 p-2.5 rounded-2xl bg-black/40 border border-white/10">
              {loadedFriends.map((f) => {
                const isSelected = selectedUsernames.includes(f.username);
                return (
                  <button
                    key={f.userId}
                    type="button"
                    onClick={() => toggleFriend(f.username)}
                    className={`px-3 py-1.5 rounded-full text-xs font-semibold border flex items-center gap-1.5 cursor-pointer transition-all active:scale-95 ${
                      isSelected
                        ? 'bg-lumen-cyan/25 border-lumen-cyan text-white shadow-[0_0_12px_rgba(34,211,238,0.25)]'
                        : 'bg-white/[0.06] border-white/15 text-white/70 hover:text-white hover:bg-white/10'
                    }`}
                  >
                    {isSelected && <Check className="w-3.5 h-3.5 text-lumen-cyan" />}
                    <span>{f.displayName}</span>
                    <span className="text-[10px] opacity-60">@{f.username}</span>
                  </button>
                );
              })}
            </div>
          )}
        </div>

        {/* Optional Note */}
        <div>
          <label className="text-[11px] font-semibold text-white/60 block mb-1.5">
            Personal Note (Optional)
          </label>
          <input
            type="text"
            value={note}
            onChange={(e) => setNote(e.target.value)}
            placeholder="e.g. Listen to the vocals at 2:10!"
            className="w-full px-3.5 py-2.5 rounded-2xl bg-white/[0.05] border border-white/15 text-white text-xs placeholder-white/40 focus:outline-none focus:border-lumen-cyan"
          />
        </div>

        {/* Send Action */}
        <button
          type="button"
          disabled={isSending || !selectedTrack || selectedUsernames.length === 0}
          onClick={handleSend}
          className="w-full py-3 rounded-full bg-lumen-cyan text-black font-bold text-xs hover:bg-lumen-cyan/90 active:scale-98 transition-all flex items-center justify-center gap-2 shadow-lg disabled:opacity-50 cursor-pointer"
        >
          {isSending ? (
            <Loader2 className="w-4 h-4 animate-spin" />
          ) : (
            <Send className="w-4 h-4" />
          )}
          <span>
            {allSelected && loadedFriends.length > 1
              ? `Send to All Friends (${loadedFriends.length})`
              : selectedUsernames.length > 1
                ? `Send to ${selectedUsernames.length} Friends`
                : 'Send to Friend'}
          </span>
        </button>
      </div>
    </div>
  );
};
