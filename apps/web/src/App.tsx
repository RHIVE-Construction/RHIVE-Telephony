import React, { useCallback, useEffect, useRef, useState } from 'react';
import { apiClient } from './api/client';
import {
  MOCK_APPROVALS,
  MOCK_SWARM_STATUS,
  MOCK_THREADS,
  RHIVE_INVITES,
  RHIVE_NUMBERS,
  RHIVE_TEAM_USERS,
} from './api/mockData';
import { AuthProvider, useAuth } from './auth/AuthContext';
import { TwilioVoiceProvider, useTwilioVoice } from './voice/TwilioVoiceContext';
import { AppShell } from './components/AppShell';
import { LoginScreen } from './components/LoginScreen';
import { KeyboardShortcutsHelp } from './components/KeyboardShortcutsHelp';
import { InboxDialerView } from './views/InboxDialerView';
import { LiveCoPilotView } from './views/LiveCoPilotView';
import { AiSwarmPortingView } from './views/AiSwarmPortingView';
import { AdminTeamView } from './views/AdminTeamView';
import type {
  ApprovalItem,
  ContactThread,
  NavViewId,
  SwarmStatusResponse,
  TelephonyNumber,
  UserInvite,
  UserProfile,
} from './types/telephony';

function isTypingTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  return (
    tag === 'INPUT' ||
    tag === 'TEXTAREA' ||
    tag === 'SELECT' ||
    target.isContentEditable
  );
}

const CommandCenterWorkspace: React.FC = () => {
  const { isAuthenticated, isLoading, canAccessView, role } = useAuth();
  const { toggleMute, callStatus } = useTwilioVoice();

  const [activeView, setActiveView] = useState<NavViewId>('inbox');
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const [shortcutToast, setShortcutToast] = useState<string | null>(null);
  const dialInputRef = useRef<HTMLInputElement | null>(null);

  const [threads, setThreads] = useState<ContactThread[]>(MOCK_THREADS);
  const [approvals, setApprovals] = useState<ApprovalItem[]>(MOCK_APPROVALS);
  const [numbers, setNumbers] = useState<TelephonyNumber[]>(RHIVE_NUMBERS);
  const [users, setUsers] = useState<UserProfile[]>(RHIVE_TEAM_USERS);
  const [invites, setInvites] = useState<UserInvite[]>(RHIVE_INVITES);
  const [swarm, setSwarm] = useState<SwarmStatusResponse>(MOCK_SWARM_STATUS);

  const flashToast = useCallback((msg: string) => {
    setShortcutToast(msg);
    window.setTimeout(() => {
      setShortcutToast((curr) => (curr === msg ? null : curr));
    }, 2400);
  }, []);

  const refreshCoreData = useCallback(async () => {
    const [nextThreads, nextApprovals, nextNumbers] = await Promise.all([
      apiClient.listThreads(),
      apiClient.listApprovals(),
      apiClient.listNumbers(),
    ]);
    setThreads(nextThreads);
    setApprovals(nextApprovals);
    setNumbers(nextNumbers);
  }, []);

  const refreshAdminData = useCallback(async () => {
    if (role !== 'owner_admin') return;
    const [nextUsers, nextInvites, nextNumbers] = await Promise.all([
      apiClient.listUsers(),
      apiClient.listInvites(),
      apiClient.listNumbers(),
    ]);
    setUsers(nextUsers);
    setInvites(nextInvites);
    setNumbers(nextNumbers);
  }, [role]);

  const refreshSwarmData = useCallback(async () => {
    if (role !== 'owner_admin') return;
    const nextSwarm = await apiClient.getSwarmStatus();
    setSwarm(nextSwarm);
  }, [role]);

  useEffect(() => {
    if (!isAuthenticated) return;
    void refreshCoreData();
    if (role === 'owner_admin') {
      void refreshAdminData();
      void refreshSwarmData();
    }
  }, [isAuthenticated, role, refreshCoreData, refreshAdminData, refreshSwarmData]);

  // Enforce RBAC view safety whenever role changes
  useEffect(() => {
    if (isAuthenticated && !canAccessView(activeView)) {
      setActiveView('inbox');
    }
  }, [isAuthenticated, activeView, canAccessView]);

  const handleSelectView = useCallback(
    (next: NavViewId) => {
      if (!canAccessView(next)) {
        flashToast('Access restricted to Owner Admin');
        return;
      }
      setActiveView(next);
    },
    [canAccessView, flashToast]
  );

  const handleApproveDraft = useCallback(
    async (id: string) => {
      await apiClient.approveDraft(id);
      await refreshCoreData();
      flashToast('Guarded Autopilot draft approved & dispatched');
    },
    [flashToast, refreshCoreData]
  );

  const handleEditDraft = useCallback(
    async (id: string, body: string) => {
      await apiClient.editApprovalDraft(id, body);
      await refreshCoreData();
      flashToast('Approval draft updated');
    },
    [flashToast, refreshCoreData]
  );

  const handleDismissDraft = useCallback(
    async (id: string) => {
      await apiClient.dismissApproval(id);
      await refreshCoreData();
      flashToast('Approval draft dismissed');
    },
    [flashToast, refreshCoreData]
  );

  // Global keyboard-first shortcuts: C (dial), M (mute), A (approve), 1-4 (views), ? (help)
  useEffect(() => {
    if (!isAuthenticated) return;

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      if (isTypingTarget(event.target)) return;

      const key = event.key.toLowerCase();

      if (key === '?') {
        event.preventDefault();
        setShortcutsOpen((prev) => !prev);
        return;
      }
      if (key === 'escape') {
        setShortcutsOpen(false);
        return;
      }
      if (key === 'c') {
        event.preventDefault();
        setActiveView('inbox');
        window.setTimeout(() => dialInputRef.current?.focus(), 0);
        flashToast('Shortcut [C] · Dialer focused');
        return;
      }
      if (key === 'm') {
        event.preventDefault();
        if (callStatus === 'idle') {
          flashToast('Shortcut [M] · No active call to mute');
        } else {
          toggleMute();
          flashToast('Shortcut [M] · Toggled microphone mute');
        }
        return;
      }
      if (key === 'a') {
        const top = approvals[0];
        if (top) {
          event.preventDefault();
          void handleApproveDraft(top.id);
        }
        return;
      }
      if (key === '1') {
        handleSelectView('inbox');
      } else if (key === '2') {
        handleSelectView('copilot');
      } else if (key === '3' && canAccessView('swarm')) {
        handleSelectView('swarm');
      } else if (key === '4' && canAccessView('admin')) {
        handleSelectView('admin');
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [
    isAuthenticated,
    callStatus,
    toggleMute,
    approvals,
    handleApproveDraft,
    handleSelectView,
    canAccessView,
    flashToast,
  ]);

  if (isLoading) {
    return (
      <div className="min-h-screen bg-zinc-950 flex items-center justify-center font-mono text-xs text-zinc-400">
        Initializing RHIVE Sovereign Telephony OS...
      </div>
    );
  }

  if (!isAuthenticated) {
    return <LoginScreen />;
  }

  return (
    <>
      <AppShell
        activeView={activeView}
        onSelectView={handleSelectView}
        pendingApprovalCount={approvals.length}
        onOpenShortcuts={() => setShortcutsOpen(true)}
        shortcutToast={shortcutToast}
      >
        {activeView === 'inbox' && (
          <InboxDialerView
            threads={threads}
            approvals={approvals}
            numbers={numbers}
            dialInputRef={dialInputRef}
            onApproveDraft={handleApproveDraft}
            onEditDraft={handleEditDraft}
            onDismissDraft={handleDismissDraft}
            onRefreshThreads={refreshCoreData}
            onNavigateToCoPilot={() => setActiveView('copilot')}
          />
        )}

        {activeView === 'copilot' && <LiveCoPilotView />}

        {activeView === 'swarm' && (
          <AiSwarmPortingView swarm={swarm} onRefreshSwarm={refreshSwarmData} />
        )}

        {activeView === 'admin' && (
          <AdminTeamView
            users={users}
            invites={invites}
            numbers={numbers}
            onRefreshAdminData={refreshAdminData}
          />
        )}
      </AppShell>

      <KeyboardShortcutsHelp open={shortcutsOpen} onClose={() => setShortcutsOpen(false)} />
    </>
  );
};

export interface AppProps {
  initialUser?: UserProfile | null;
}

export const App: React.FC<AppProps> = ({ initialUser = null }) => {
  return (
    <AuthProvider initialUser={initialUser}>
      <TwilioVoiceProvider>
        <CommandCenterWorkspace />
      </TwilioVoiceProvider>
    </AuthProvider>
  );
};

export default App;
