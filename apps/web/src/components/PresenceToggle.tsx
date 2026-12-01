import React from 'react';
import { BellRing, ShieldCheck, Moon } from 'lucide-react';
import type { PresenceMode } from '../types/telephony';

interface PresenceToggleProps {
  mode: PresenceMode;
  onChange: (mode: PresenceMode) => void | Promise<void>;
  compact?: boolean;
}

const MODES: Array<{
  id: PresenceMode;
  label: string;
  shortLabel: string;
  hint: string;
  icon: React.FC<{ className?: string }>;
  activeClass: string;
  dotClass: string;
}> = [
  {
    id: 'ring_me',
    label: 'Ring Me',
    shortLabel: 'Ring Me',
    hint: 'Direct simultaneous ring (Chrome + Pixel) -> Honey after 15s',
    icon: BellRing,
    activeClass: 'bg-emerald-500/15 text-emerald-300 border-emerald-500/40',
    dotClass: 'bg-emerald-400 emerald-pulse',
  },
  {
    id: 'honey_shield',
    label: 'On Roof · Honey Shield',
    shortLabel: 'Honey Shield',
    hint: 'Honey AI screens & qualifies all calls while you are on a roof',
    icon: ShieldCheck,
    activeClass: 'bg-[#EC028B]/20 text-[#ff6ec4] border-[#EC028B]/50 rhive-glow-sm',
    dotClass: 'bg-[#EC028B]',
  },
  {
    id: 'dnd',
    label: 'DND',
    shortLabel: 'DND',
    hint: 'Silent mode — Honey captures dossier & queues Guarded Autopilot SMS',
    icon: Moon,
    activeClass: 'bg-amber-500/15 text-amber-300 border-amber-500/40',
    dotClass: 'bg-amber-400',
  },
];

export const PresenceToggle: React.FC<PresenceToggleProps> = ({
  mode,
  onChange,
  compact = false,
}) => {
  return (
    <div
      role="group"
      aria-label="On Roof / Honey Shield presence toggle"
      className="inline-flex items-center gap-1 rounded-xl border border-zinc-800 bg-zinc-900/90 p-1"
    >
      {MODES.map((item) => {
        const Icon = item.icon;
        const active = mode === item.id;
        return (
          <button
            key={item.id}
            type="button"
            title={item.hint}
            aria-pressed={active}
            onClick={() => void onChange(item.id)}
            className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-semibold transition-all cursor-pointer ${
              active
                ? item.activeClass
                : 'border-transparent text-zinc-400 hover:bg-zinc-800/70 hover:text-zinc-200'
            }`}
          >
            <span
              className={`h-1.5 w-1.5 rounded-full ${active ? item.dotClass : 'bg-zinc-600'}`}
            />
            <Icon className="h-3.5 w-3.5 shrink-0" />
            <span>{compact ? item.shortLabel : item.label}</span>
          </button>
        );
      })}
    </div>
  );
};
