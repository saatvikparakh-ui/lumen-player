import React, { useState } from 'react';
import {
  X,
  Sparkles,
  Check,
  ArrowRight,
  Compass,
  Sliders,
  Disc3,
  Radio,
  ShieldCheck
} from 'lucide-react';
import {
  FIRST_TIME_WELCOME_GUIDE,
  getReleaseNotesForVersion,
  type GuideFeatureCard,
  type ReleaseActionType
} from '../../data/releaseNotes';
import { AudioEngine } from '../../services/audioEngine';

interface ReleaseAndGuideModalProps {
  mode: 'welcome' | 'whats-new';
  version: string;
  onDismiss: () => void;
  onAction: (action: ReleaseActionType) => void;
}

export const ReleaseAndGuideModal: React.FC<ReleaseAndGuideModalProps> = ({
  mode,
  version,
  onDismiss,
  onAction
}) => {
  const release = getReleaseNotesForVersion(version);
  const cards: GuideFeatureCard[] = mode === 'welcome' ? FIRST_TIME_WELCOME_GUIDE : release.highlights;

  const [automixEnabled, setAutomixEnabled] = useState(
    () => AudioEngine.getAutomix() && AudioEngine.getAutomixStyle() === 'intelligent'
  );
  const [dataSaverEnabled, setDataSaverEnabled] = useState(() => AudioEngine.getDataSaver());
  const [completedActions, setCompletedActions] = useState<Record<string, boolean>>({});

  const handleCardAction = (card: GuideFeatureCard) => {
    if (!card.actionType) return;

    if (card.actionType === 'enable-intelligent-automix') {
      AudioEngine.setAutomix(true);
      AudioEngine.setAutomixStyle('intelligent');
      AudioEngine.setAutomixBeatMatch(true);
      AudioEngine.setAutomixTempoAdjust(true);
      setAutomixEnabled(true);
      setCompletedActions((prev) => ({ ...prev, [card.id]: true }));
      return;
    }

    if (card.actionType === 'toggle-data-saver') {
      const next = !dataSaverEnabled;
      AudioEngine.setDataSaver(next);
      setDataSaverEnabled(next);
      setCompletedActions((prev) => ({ ...prev, [card.id]: true }));
      return;
    }

    // Navigation actions dismiss the modal cleanly and jump right to the target view
    onDismiss();
    onAction(card.actionType);
  };

  const getButtonLabel = (card: GuideFeatureCard): string => {
    if (card.actionType === 'enable-intelligent-automix') {
      return automixEnabled ? 'Intelligent AutoMix Active' : card.actionLabel || 'Enable AutoMix';
    }
    if (card.actionType === 'toggle-data-saver') {
      return dataSaverEnabled ? 'Data Saver On (96 kbps)' : 'Turn On Data Saver';
    }
    return card.actionLabel || 'Open';
  };

  const isToggleActive = (card: GuideFeatureCard): boolean => {
    if (card.actionType === 'enable-intelligent-automix') return automixEnabled;
    if (card.actionType === 'toggle-data-saver') return dataSaverEnabled;
    return Boolean(completedActions[card.id]);
  };

  const renderCardIcon = (idx: number, accent: string) => {
    const props = { className: 'w-4 h-4 shrink-0', style: { color: accent } };
    if (idx === 0) return <Disc3 {...props} />;
    if (idx === 1) return <Sliders {...props} />;
    if (idx === 2) return <Sparkles {...props} />;
    if (idx === 3) return <Radio {...props} />;
    return <ShieldCheck {...props} />;
  };

  return (
    <div
      className="fixed inset-0 z-[10050] flex items-center justify-center p-3 sm:p-5 bg-black/70 backdrop-blur-md animate-fade-in"
      role="dialog"
      aria-modal="true"
      aria-label={mode === 'welcome' ? 'Welcome to Lumen' : `What's New in Lumen ${release.version}`}
    >
      <div
        className="relative w-full max-w-[600px] max-h-[86vh] flex flex-col rounded-[28px] overflow-hidden border border-white/15 shadow-[0_28px_80px_rgba(0,0,0,0.85)]"
        style={{
          background:
            'linear-gradient(155deg, rgba(16,18,24,0.96) 0%, rgba(10,12,16,0.98) 100%)',
          backdropFilter: 'blur(34px) saturate(180%)',
          WebkitBackdropFilter: 'blur(34px) saturate(180%)'
        }}
      >
        {/* Top Ambient Accent Glow */}
        <div
          className="pointer-events-none absolute -top-24 left-1/2 -translate-x-1/2 w-[380px] h-[160px] rounded-full blur-[65px] opacity-30"
          style={{
            background:
              mode === 'welcome'
                ? 'radial-gradient(circle, #06b6d4 0%, #8b5cf6 60%, transparent 100%)'
                : 'radial-gradient(circle, #22d3ee 0%, #a855f7 60%, transparent 100%)'
          }}
        />

        {/* Header */}
        <div className="relative px-5 pt-5 pb-4 sm:px-6 sm:pt-6 border-b border-white/10 flex items-start justify-between gap-4">
          <div className="min-w-0">
            <div className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-cyan-500/15 border border-cyan-400/25 text-[10px] font-extrabold uppercase tracking-[0.14em] text-cyan-300 mb-2.5">
              {mode === 'welcome' ? (
                <>
                  <Compass className="w-3 h-3" />
                  <span>Quick Start Guide</span>
                </>
              ) : (
                <>
                  <Sparkles className="w-3 h-3" />
                  <span>What&apos;s New · v{release.version}</span>
                </>
              )}
            </div>
            <h2 className="text-xl sm:text-2xl font-extrabold tracking-tight text-white leading-tight">
              {mode === 'welcome' ? 'Welcome to Lumen' : release.headline}
            </h2>
            <p className="text-xs sm:text-sm text-white/65 mt-1 leading-relaxed">
              {mode === 'welcome'
                ? 'Here is how Lumen works, its standout features, and where to access everything.'
                : release.subtitle}
            </p>
          </div>

          <button
            onClick={onDismiss}
            className="shrink-0 w-9 h-9 rounded-full bg-white/10 hover:bg-white/20 border border-white/15 flex items-center justify-center text-white/80 hover:text-white transition-all active:scale-95"
            title="Dismiss (won't show again for this version)"
            aria-label="Close"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Scrollable Feature Cards */}
        <div className="relative flex-1 overflow-y-auto px-4 py-4 sm:px-6 sm:py-5 space-y-3 custom-scrollbar">
          {cards.map((card, idx) => {
            const active = isToggleActive(card);
            return (
              <div
                key={card.id}
                className="rounded-2xl p-4 border border-white/10 bg-white/[0.04] hover:bg-white/[0.06] transition-colors"
              >
                <div className="flex items-start gap-3">
                  <div
                    className="w-9 h-9 rounded-xl flex items-center justify-center shrink-0 border border-white/10 mt-0.5"
                    style={{ backgroundColor: `${card.accent}1a` }}
                  >
                    {renderCardIcon(idx, card.accent)}
                  </div>

                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2 mb-1">
                      <span
                        className="text-[9px] font-black uppercase tracking-[0.14em] px-2 py-0.5 rounded-full"
                        style={{
                          backgroundColor: `${card.accent}24`,
                          color: card.accent
                        }}
                      >
                        {card.badge}
                      </span>
                      <h3 className="text-sm font-bold text-white leading-snug">{card.title}</h3>
                    </div>

                    <p className="text-xs text-white/70 leading-relaxed">{card.description}</p>

                    <div className="mt-2.5 space-y-1 text-[11px] text-white/55">
                      <div>
                        <span className="text-white/80 font-semibold">Where to access: </span>
                        {card.whereToFind}
                      </div>
                      {card.howToEnable && (
                        <div>
                          <span className="text-white/80 font-semibold">How to enable: </span>
                          {card.howToEnable}
                        </div>
                      )}
                    </div>

                    {card.actionType && (
                      <div className="mt-3">
                        <button
                          onClick={() => handleCardAction(card)}
                          className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-[11px] font-bold transition-all active:scale-95 ${
                            active
                              ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-400/35'
                              : 'bg-white/10 hover:bg-white/20 text-white border border-white/15'
                          }`}
                        >
                          {active ? (
                            <Check className="w-3.5 h-3.5" />
                          ) : (
                            <ArrowRight className="w-3.5 h-3.5" />
                          )}
                          <span>{getButtonLabel(card)}</span>
                        </button>
                      </div>
                    )}
                  </div>
                </div>
              </div>
            );
          })}
        </div>

        {/* Footer */}
        <div className="relative px-5 py-3.5 sm:px-6 border-t border-white/10 bg-black/30 flex items-center justify-between gap-3">
          <span className="text-[11px] text-white/45">
            You can reopen this anytime in <span className="text-white/70 font-medium">Settings → About</span>.
          </span>
          <button
            onClick={onDismiss}
            className="shrink-0 px-5 py-2 rounded-full bg-white text-black text-xs font-extrabold tracking-wide hover:bg-white/90 transition-all active:scale-95 shadow-lg"
          >
            {mode === 'welcome' ? 'Start Listening' : 'Got It'}
          </button>
        </div>
      </div>
    </div>
  );
};
