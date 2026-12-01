import React from 'react';
import { Keyboard, X } from 'lucide-react';

interface KeyboardShortcutsHelpProps {
  open: boolean;
  onClose: () => void;
}

const SHORTCUTS = [
  { key: 'C', action: 'Focus Softphone Dialer (jumps to Inbox & Dialer)' },
  { key: 'M', action: 'Toggle Microphone Mute on active WebRTC call' },
  { key: 'A', action: 'Approve & Send top Guarded Autopilot draft' },
  { key: '1', action: 'Open View 1 · Inbox & Dialer' },
  { key: '2', action: 'Open View 2 · Live Co-Pilot Cockpit' },
  { key: '3', action: 'Open View 3 · AI Swarm & Porting (Owner Admin)' },
  { key: '4', action: 'Open View 4 · Admin & Team RBAC (Owner Admin)' },
  { key: '?', action: 'Toggle Keyboard Shortcuts HUD' },
];

export const KeyboardShortcutsHelp: React.FC<KeyboardShortcutsHelpProps> = ({ open, onClose }) => {
  if (!open) return null;

  return (
    <div
      role="dialog"
      aria-label="Keyboard shortcuts"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-sm p-4"
      onClick={onClose}
    >
      <div
        className="w-full max-w-md rounded-2xl border border-zinc-800 bg-zinc-950 p-5 shadow-2xl space-y-4"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Keyboard className="h-4 w-4 text-[#EC028B]" />
            <h2 className="text-sm font-bold text-white">Keyboard-First Controls</h2>
          </div>
          <button
            type="button"
            aria-label="Close shortcuts"
            onClick={onClose}
            className="rounded-lg p-1 text-zinc-400 hover:bg-zinc-800 hover:text-white cursor-pointer"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="divide-y divide-zinc-800/80 rounded-xl border border-zinc-800 bg-zinc-900/50">
          {SHORTCUTS.map((item) => (
            <div key={item.key} className="flex items-center justify-between px-3.5 py-2.5 text-xs">
              <span className="text-zinc-300">{item.action}</span>
              <kbd className="rounded-md border border-zinc-700 bg-zinc-950 px-2 py-0.5 font-mono text-[11px] font-bold text-[#EC028B]">
                {item.key}
              </kbd>
            </div>
          ))}
        </div>

        <p className="text-[11px] font-mono text-zinc-500">
          Shortcuts automatically pause while typing inside text inputs or SMS editors.
        </p>
      </div>
    </div>
  );
};
