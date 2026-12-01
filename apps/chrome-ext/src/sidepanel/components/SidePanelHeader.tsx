import { LogOut, PhoneCall, Radio, Shield, ShieldAlert, VolumeX } from 'lucide-react';
import { PRESENCE_MODES, PRESENCE_ORDER } from '../../shared/phone';
import type {
  DeviceRegistrationState,
  PresenceMode,
  UserProfile,
  UserRole,
} from '../../shared/types';

export interface SidePanelHeaderProps {
  user: UserProfile;
  presenceMode: PresenceMode;
  presenceSaving: boolean;
  deviceState: DeviceRegistrationState;
  demoMode: boolean;
  onSelectPresence: (mode: PresenceMode) => void;
  onCyclePresence: () => void;
  onSignOut: () => void;
}

const ROLE_META: Record<UserRole, { label: string; className: string }> = {
  owner_admin: {
    label: 'OWNER ADMIN',
    className: 'border-[#EC028B]/50 bg-[#EC028B]/15 text-[#F9A8D4]',
  },
  office_dispatcher: {
    label: 'DISPATCHER',
    className: 'border-sky-500/40 bg-sky-500/15 text-sky-300',
  },
  field_rep: {
    label: 'FIELD REP',
    className: 'border-emerald-500/40 bg-emerald-500/15 text-emerald-300',
  },
};

export function SidePanelHeader({
  user,
  presenceMode,
  presenceSaving,
  deviceState,
  demoMode,
  onSelectPresence,
  onCyclePresence,
  onSignOut,
}: SidePanelHeaderProps) {
  const roleBadge = ROLE_META[user.role] ?? ROLE_META.field_rep;
  const activeMeta = PRESENCE_MODES[presenceMode];

  const deviceDotClass =
    deviceState === 'registered' || deviceState === 'demo'
      ? 'bg-emerald-400 shadow-[0_0_8px_#34D399]'
      : deviceState === 'registering'
        ? 'bg-amber-400 animate-pulse'
        : deviceState === 'error'
          ? 'bg-rose-500'
          : 'bg-zinc-500';

  const deviceLabel =
    deviceState === 'registered'
      ? 'WebRTC Ready'
      : deviceState === 'demo'
        ? 'Demo Audio'
        : deviceState === 'registering'
          ? 'Connecting…'
          : deviceState === 'error'
            ? 'Device Error'
            : 'Standby';

  return (
    <header className="sticky top-0 z-20 border-b border-zinc-800/90 bg-[#09090B]/95 px-3 py-2.5 backdrop-blur">
      <div className="flex items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2">
          <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border border-[#EC028B]/50 bg-[#EC028B]/15 text-[#EC028B]">
            <Radio className="h-4 w-4" />
          </div>
          <div className="min-w-0">
            <div className="flex items-center gap-1.5">
              <span className="truncate text-xs font-bold tracking-wide text-white">
                RHIVE PHONE
              </span>
              <span
                data-testid="role-badge"
                className={`rounded border px-1.5 py-0.5 text-[9px] font-bold tracking-wider ${roleBadge.className}`}
              >
                {roleBadge.label}
              </span>
            </div>
            <div className="flex items-center gap-1.5 text-[10px] text-zinc-400">
              <span className={`h-1.5 w-1.5 rounded-full ${deviceDotClass}`} />
              <span>{deviceLabel}</span>
              <span className="text-zinc-600">·</span>
              <span className="font-mono text-emerald-400">$0 Tax</span>
              {demoMode && (
                <>
                  <span className="text-zinc-600">·</span>
                  <span className="text-amber-300">Preview</span>
                </>
              )}
            </div>
          </div>
        </div>

        <button
          type="button"
          onClick={onSignOut}
          title="Sign out"
          aria-label="Sign out"
          className="rounded-md border border-zinc-800 bg-zinc-900 p-1.5 text-zinc-400 transition hover:border-zinc-700 hover:text-zinc-100"
        >
          <LogOut className="h-3.5 w-3.5" />
        </button>
      </div>

      {/* 1-Tap On Roof / Honey Shield Presence Bar */}
      <div className="mt-2.5 rounded-lg border border-zinc-800 bg-zinc-950/90 p-1.5">
        <div className="mb-1.5 flex items-center justify-between gap-2 px-0.5">
          <button
            type="button"
            data-testid="presence-quick-toggle"
            disabled={presenceSaving}
            onClick={onCyclePresence}
            className="flex items-center gap-1.5 text-left text-[11px] font-semibold text-zinc-200 transition hover:text-white disabled:opacity-60"
          >
            {presenceMode === 'honey_shield' ? (
              <Shield className="h-3.5 w-3.5 text-[#EC028B]" />
            ) : presenceMode === 'dnd' ? (
              <VolumeX className="h-3.5 w-3.5 text-amber-400" />
            ) : (
              <PhoneCall className="h-3.5 w-3.5 text-emerald-400" />
            )}
            <span>{activeMeta.label}</span>
          </button>
          <span className="text-[10px] font-medium text-zinc-500">
            {presenceSaving ? 'Syncing…' : '1-Tap Toggle'}
          </span>
        </div>

        <div className="grid grid-cols-3 gap-1" role="radiogroup" aria-label="Presence mode">
          {PRESENCE_ORDER.map((mode) => {
            const meta = PRESENCE_MODES[mode];
            const isSelected = presenceMode === mode;
            const selectedStyle =
              mode === 'honey_shield'
                ? 'border-[#EC028B] bg-[#EC028B] text-white shadow-[0_0_12px_rgba(236,2,139,0.35)]'
                : mode === 'dnd'
                  ? 'border-amber-500/70 bg-amber-500/20 text-amber-200'
                  : 'border-emerald-500/70 bg-emerald-500/20 text-emerald-200';
            return (
              <button
                key={mode}
                type="button"
                role="radio"
                aria-checked={isSelected}
                data-testid={`presence-btn-${mode}`}
                disabled={presenceSaving}
                onClick={() => onSelectPresence(mode)}
                className={`flex items-center justify-center gap-1 rounded-md border px-2 py-1 text-[10px] font-semibold transition ${
                  isSelected
                    ? selectedStyle
                    : 'border-zinc-800 bg-zinc-900/70 text-zinc-400 hover:border-zinc-700 hover:text-zinc-200'
                }`}
              >
                {mode === 'honey_shield' && <ShieldAlert className="h-3 w-3" />}
                <span>{meta.shortLabel}</span>
              </button>
            );
          })}
        </div>
      </div>
    </header>
  );
}
