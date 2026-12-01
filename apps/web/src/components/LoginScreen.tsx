import React from 'react';
import { Lock, Shield, Radio, UserCheck, AlertCircle, Sparkles } from 'lucide-react';
import { isLocalDevHost, useAuth } from '../auth/AuthContext';
import type { UserRole } from '../types/telephony';

const DEV_ROLES: Array<{
  role: UserRole;
  title: string;
  email: string;
  accessSummary: string;
}> = [
  {
    role: 'owner_admin',
    title: 'Owner Admin (Michael)',
    email: 'michael@rhiveconstruction.com',
    accessSummary: 'All 4 views · Swarm · Porting · Admin RBAC',
  },
  {
    role: 'office_dispatcher',
    title: 'Office Dispatcher (Kara)',
    email: 'kara@rhiveconstruction.com',
    accessSummary: 'Inbox/Dialer + Live Co-Pilot only',
  },
  {
    role: 'field_rep',
    title: 'Field Rep (Invited Gmail)',
    email: 'cole.field@gmail.com',
    accessSummary: 'Assigned DIDs · Inbox/Dialer + Live Co-Pilot',
  },
];

export const LoginScreen: React.FC = () => {
  const { signInWithGoogle, signInDevRole, isLoading, authError, clearAuthError } = useAuth();
  const showLocalAdapter = isLocalDevHost();

  return (
    <div className="min-h-screen bg-zinc-950 text-zinc-100 flex flex-col justify-between p-6">
      <header className="max-w-lg w-full mx-auto flex items-center justify-between">
        <div className="flex items-center gap-3">
          <div className="h-9 w-9 rounded-xl bg-[#EC028B] flex items-center justify-center font-mono font-bold text-white text-sm rhive-glow-sm">
            RH
          </div>
          <div>
            <div className="text-sm font-bold tracking-tight text-white">
              RHIVE SOVEREIGN TELEPHONY OS
            </div>
            <div className="text-[11px] font-mono text-zinc-500">
              PHASE 2 · CHROME COMMAND CENTER
            </div>
          </div>
        </div>
        <span className="inline-flex items-center gap-1.5 rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2.5 py-1 font-mono text-[10px] font-semibold text-emerald-400">
          <span className="h-1.5 w-1.5 rounded-full bg-emerald-400 emerald-pulse" />
          ZERO-TAX v2
        </span>
      </header>

      <main className="max-w-lg w-full mx-auto my-auto py-8">
        <div className="rounded-2xl border border-zinc-800 bg-zinc-900/70 p-7 backdrop-blur-xl space-y-6">
          <div className="space-y-2">
            <div className="inline-flex items-center gap-2 rounded-lg border border-zinc-800 bg-zinc-950 px-2.5 py-1 text-[11px] font-mono text-zinc-400">
              <Lock className="h-3.5 w-3.5 text-[#EC028B]" />
              FIREBASE AUTH + 3-TIER RBAC GATE
            </div>
            <h1 className="text-2xl font-bold tracking-tight text-white">
              Executive Command Access
            </h1>
            <p className="text-xs text-zinc-400 leading-relaxed">
              Sign in with your <span className="font-mono text-zinc-200">@rhiveconstruction.com</span>{' '}
              Google Workspace account or an Admin-invited personal email.
            </p>
          </div>

          {authError && (
            <div
              role="alert"
              className="flex items-start gap-2.5 rounded-xl border border-rose-500/40 bg-rose-500/10 p-3 text-xs text-rose-200"
            >
              <AlertCircle className="h-4 w-4 text-rose-400 shrink-0 mt-0.5" />
              <div className="flex-1">{authError}</div>
              <button
                type="button"
                onClick={clearAuthError}
                className="text-rose-300 hover:text-white font-mono text-[10px] cursor-pointer"
              >
                DISMISS
              </button>
            </div>
          )}

          <button
            type="button"
            disabled={isLoading}
            onClick={() => void signInWithGoogle()}
            className="w-full flex items-center justify-center gap-2.5 rounded-xl bg-[#EC028B] hover:bg-[#d4027d] disabled:opacity-50 px-4 py-3 text-sm font-semibold text-white transition rhive-glow cursor-pointer"
          >
            <Shield className="h-4 w-4" />
            <span>{isLoading ? 'Verifying Firebase Session...' : 'Sign in with Google'}</span>
          </button>

          {showLocalAdapter && (
            <div className="pt-4 border-t border-zinc-800/80 space-y-3">
              <div className="flex items-center justify-between">
                <span className="inline-flex items-center gap-1.5 text-[11px] font-mono uppercase tracking-wider text-zinc-400">
                  <Sparkles className="h-3.5 w-3.5 text-[#EC028B]" />
                  Local Dev RBAC Preview Adapter
                </span>
                <span className="text-[10px] font-mono text-zinc-500">OFFLINE SAFE</span>
              </div>

              <div className="grid grid-cols-1 gap-2">
                {DEV_ROLES.map((item) => (
                  <button
                    key={item.role}
                    type="button"
                    onClick={() => void signInDevRole(item.role, item.email)}
                    className="group flex items-center justify-between rounded-xl border border-zinc-800 bg-zinc-950/80 hover:border-[#EC028B]/50 hover:bg-zinc-900 px-3.5 py-2.5 text-left transition cursor-pointer"
                  >
                    <div>
                      <div className="flex items-center gap-2">
                        <UserCheck className="h-3.5 w-3.5 text-zinc-400 group-hover:text-[#EC028B]" />
                        <span className="text-xs font-semibold text-zinc-100">{item.title}</span>
                      </div>
                      <div className="text-[11px] font-mono text-zinc-500 mt-0.5">
                        {item.email} · {item.accessSummary}
                      </div>
                    </div>
                    <span className="rounded-md border border-zinc-800 bg-zinc-900 px-2 py-0.5 font-mono text-[10px] text-zinc-400 group-hover:border-[#EC028B]/40 group-hover:text-white">
                      {item.role}
                    </span>
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>
      </main>

      <footer className="max-w-lg w-full mx-auto flex items-center justify-between text-[11px] font-mono text-zinc-600">
        <span className="inline-flex items-center gap-1.5">
          <Radio className="h-3 w-3 text-emerald-500" />
          WebRTC v2 + Client Dual-Track Recorder
        </span>
        <span>$0.00/min Twilio Recording Shield</span>
      </footer>
    </div>
  );
};
