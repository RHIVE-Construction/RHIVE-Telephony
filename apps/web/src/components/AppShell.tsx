import React from 'react';
import {
  Inbox,
  Headphones,
  Cpu,
  Users,
  Mic,
  MicOff,
  PhoneOff,
  Keyboard,
  LogOut,
  ShieldCheck,
  PhoneIncoming,
} from 'lucide-react';
import { useAuth } from '../auth/AuthContext';
import { useTwilioVoice } from '../voice/TwilioVoiceContext';
import { PresenceToggle } from './PresenceToggle';
import type { NavViewId } from '../types/telephony';

interface AppShellProps {
  activeView: NavViewId;
  onSelectView: (view: NavViewId) => void;
  pendingApprovalCount: number;
  onOpenShortcuts: () => void;
  shortcutToast: string | null;
  children: React.ReactNode;
}

const NAV_ITEMS: Array<{
  id: NavViewId;
  label: string;
  short: string;
  keyHint: string;
  adminOnly?: boolean;
  icon: React.FC<{ className?: string }>;
}> = [
  { id: 'inbox', label: 'Inbox & Dialer', short: 'Inbox', keyHint: '1', icon: Inbox },
  { id: 'copilot', label: 'Live Co-Pilot', short: 'Co-Pilot', keyHint: '2', icon: Headphones },
  {
    id: 'swarm',
    label: 'AI Swarm & Porting',
    short: 'Swarm',
    keyHint: '3',
    adminOnly: true,
    icon: Cpu,
  },
  {
    id: 'admin',
    label: 'Admin & Team',
    short: 'Admin',
    keyHint: '4',
    adminOnly: true,
    icon: Users,
  },
];

function formatDuration(sec: number): string {
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

export const AppShell: React.FC<AppShellProps> = ({
  activeView,
  onSelectView,
  pendingApprovalCount,
  onOpenShortcuts,
  shortcutToast,
  children,
}) => {
  const { user, role, presenceMode, setPresenceMode, canAccessView, signOut, isOfflinePreview } =
    useAuth();
  const {
    callStatus,
    activeCallMeta,
    incomingCallMeta,
    isMuted,
    callDurationSec,
    toggleMute,
    hangupCall,
    acceptIncomingCall,
    rejectIncomingCall,
    recorderStatus,
  } = useTwilioVoice();

  const visibleNav = NAV_ITEMS.filter((item) => canAccessView(item.id));
  const hasLiveCall = callStatus !== 'idle' && Boolean(activeCallMeta);

  return (
    <div className="min-h-screen h-screen flex flex-col bg-zinc-950 text-zinc-100 overflow-hidden">
      {/* Top Executive Command Bar */}
      <header className="h-14 shrink-0 border-b border-zinc-800/90 bg-zinc-950/95 px-4 flex items-center justify-between gap-3">
        <div className="flex items-center gap-3 min-w-0">
          <div className="h-8 w-8 rounded-lg bg-[#EC028B] flex items-center justify-center font-mono font-bold text-xs text-white rhive-glow-sm shrink-0">
            RH
          </div>
          <div className="hidden sm:block leading-tight">
            <div className="flex items-center gap-2">
              <span className="text-xs font-extrabold tracking-tight text-white">
                RHIVE TELEPHONY OS
              </span>
              <span className="rounded border border-emerald-500/30 bg-emerald-500/10 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-emerald-400">
                $0.00/m REC
              </span>
            </div>
            <div className="text-[10px] font-mono text-zinc-500">
              {isOfflinePreview ? 'PREVIEW MODE · /api/v2 MOCK' : 'LIVE CLOUD RUN · US-CENTRAL1'}
            </div>
          </div>
        </div>

        {/* Center: 1-Tap On Roof / Honey Shield Toggle */}
        <div className="flex items-center gap-2.5 overflow-x-auto">
          <PresenceToggle mode={presenceMode} onChange={setPresenceMode} />

          {/* Global Drop-Proof Active Call Banner (Persists Across Views 1-4) */}
          {hasLiveCall && activeCallMeta && (
            <div
              data-testid="global-active-call-pill"
              className="flex items-center gap-2 rounded-xl border border-emerald-500/40 bg-emerald-500/10 px-3 py-1.5"
            >
              <button
                type="button"
                onClick={() => onSelectView('copilot')}
                className="flex items-center gap-2 text-left cursor-pointer"
                title="Jump to Live Co-Pilot without dropping call"
              >
                <span className="h-2 w-2 rounded-full bg-emerald-400 emerald-pulse shrink-0" />
                <span className="text-xs font-semibold text-white truncate max-w-[140px]">
                  {activeCallMeta.contactName}
                </span>
                <span className="font-mono text-xs text-emerald-300">
                  {formatDuration(callDurationSec)}
                </span>
                {recorderStatus.isRecording && (
                  <span className="hidden xl:inline rounded bg-zinc-900/90 px-1.5 py-0.5 font-mono text-[9px] text-emerald-300 border border-emerald-500/30">
                    DUAL-TRACK $0
                  </span>
                )}
              </button>
              <button
                type="button"
                aria-label={isMuted ? 'Unmute call' : 'Mute call'}
                onClick={toggleMute}
                className={`rounded-lg p-1 transition cursor-pointer ${
                  isMuted
                    ? 'bg-amber-500/20 text-amber-300'
                    : 'bg-zinc-900/80 text-zinc-200 hover:text-white'
                }`}
              >
                {isMuted ? <MicOff className="h-3.5 w-3.5" /> : <Mic className="h-3.5 w-3.5" />}
              </button>
              <button
                type="button"
                aria-label="End active call"
                onClick={() => void hangupCall()}
                className="rounded-lg bg-rose-600 hover:bg-rose-500 p-1 text-white transition cursor-pointer"
              >
                <PhoneOff className="h-3.5 w-3.5" />
              </button>
            </div>
          )}
        </div>

        {/* Right: Shortcuts + Identity + Sign Out */}
        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={onOpenShortcuts}
            title="Keyboard shortcuts (C dial · M mute · A approve)"
            className="hidden md:inline-flex items-center gap-1.5 rounded-lg border border-zinc-800 bg-zinc-900 px-2.5 py-1.5 font-mono text-[10px] text-zinc-400 hover:border-zinc-700 hover:text-zinc-200 cursor-pointer"
          >
            <Keyboard className="h-3.5 w-3.5 text-[#EC028B]" />
            <span>C</span>
            <span className="text-zinc-700">·</span>
            <span>M</span>
            <span className="text-zinc-700">·</span>
            <span>A</span>
          </button>

          <div className="hidden lg:flex items-center gap-2 rounded-lg border border-zinc-800/90 bg-zinc-900/70 px-2.5 py-1">
            <div className="h-6 w-6 rounded-md bg-zinc-800 flex items-center justify-center font-mono text-[10px] font-bold text-[#EC028B]">
              {user?.avatarInitials ?? 'RH'}
            </div>
            <div className="leading-tight">
              <div className="text-[11px] font-semibold text-zinc-100">{user?.displayName}</div>
              <div className="text-[9px] font-mono uppercase text-zinc-500">{role}</div>
            </div>
          </div>

          <button
            type="button"
            aria-label="Sign out"
            title="Sign out"
            onClick={() => void signOut()}
            className="rounded-lg border border-zinc-800 bg-zinc-900 p-2 text-zinc-400 hover:border-zinc-700 hover:text-white cursor-pointer"
          >
            <LogOut className="h-3.5 w-3.5" />
          </button>
        </div>
      </header>

      {/* Incoming Call Toast */}
      {incomingCallMeta && callStatus === 'ringing' && (
        <div className="shrink-0 bg-[#EC028B]/15 border-b border-[#EC028B]/40 px-4 py-2 flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <PhoneIncoming className="h-4 w-4 text-[#EC028B] animate-bounce" />
            <span className="text-xs font-semibold text-white">
              Incoming Call: {incomingCallMeta.contactName}
            </span>
            <span className="font-mono text-xs text-zinc-300">{incomingCallMeta.phoneE164}</span>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => {
                acceptIncomingCall();
                onSelectView('copilot');
              }}
              className="rounded-lg bg-emerald-500 hover:bg-emerald-400 px-3 py-1 text-xs font-bold text-zinc-950 cursor-pointer"
            >
              Answer (Zero-Tax)
            </button>
            <button
              type="button"
              onClick={rejectIncomingCall}
              className="rounded-lg border border-zinc-700 bg-zinc-900 px-3 py-1 text-xs font-semibold text-zinc-300 hover:text-white cursor-pointer"
            >
              Send to Honey AI
            </button>
          </div>
        </div>
      )}

      {/* Main Body: Slim Left Navigation Rail + Active View */}
      <div className="flex-1 flex min-h-0 overflow-hidden">
        <nav
          aria-label="Primary views"
          className="w-16 lg:w-56 shrink-0 border-r border-zinc-800/90 bg-zinc-950 flex flex-col justify-between p-2.5"
        >
          <div className="space-y-1">
            {visibleNav.map((item) => {
              const Icon = item.icon;
              const active = activeView === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  data-testid={`nav-${item.id}`}
                  onClick={() => onSelectView(item.id)}
                  className={`w-full flex items-center justify-between rounded-xl px-3 py-2.5 text-left transition cursor-pointer ${
                    active
                      ? 'bg-[#EC028B]/15 text-white border border-[#EC028B]/40 rhive-glow-sm'
                      : 'border border-transparent text-zinc-400 hover:bg-zinc-900 hover:text-zinc-100'
                  }`}
                >
                  <div className="flex items-center gap-2.5 min-w-0">
                    <Icon
                      className={`h-4 w-4 shrink-0 ${active ? 'text-[#EC028B]' : 'text-zinc-500'}`}
                    />
                    <span className="hidden lg:inline text-xs font-semibold truncate">
                      {item.label}
                    </span>
                  </div>
                  <div className="hidden lg:flex items-center gap-1.5">
                    {item.id === 'inbox' && pendingApprovalCount > 0 && (
                      <span className="rounded-full bg-[#EC028B] px-1.5 py-0.5 font-mono text-[10px] font-bold text-white">
                        {pendingApprovalCount}
                      </span>
                    )}
                    {item.id === 'copilot' && hasLiveCall && (
                      <span className="h-2 w-2 rounded-full bg-emerald-400 emerald-pulse" />
                    )}
                    <kbd className="font-mono text-[10px] text-zinc-600">{item.keyHint}</kbd>
                  </div>
                </button>
              );
            })}
          </div>

          <div className="hidden lg:block rounded-xl border border-zinc-800/80 bg-zinc-900/50 p-3 space-y-1.5">
            <div className="flex items-center gap-1.5 text-[11px] font-semibold text-emerald-400">
              <ShieldCheck className="h-3.5 w-3.5" />
              <span>Zero-Tax Shield Active</span>
            </div>
            <p className="text-[10px] font-mono text-zinc-500 leading-relaxed">
              Plain &lt;Dial&gt; + Client Dual-Track Capture &rarr; Drive ($0.00/min Twilio recording).
            </p>
          </div>
        </nav>

        <main className="flex-1 min-w-0 overflow-y-auto bg-zinc-950 relative">
          {children}

          {shortcutToast && (
            <div
              role="status"
              className="fixed bottom-4 right-4 z-40 rounded-xl border border-[#EC028B]/40 bg-zinc-900/95 px-3.5 py-2 font-mono text-xs text-zinc-100 shadow-2xl"
            >
              {shortcutToast}
            </div>
          )}
        </main>
      </div>
    </div>
  );
};
