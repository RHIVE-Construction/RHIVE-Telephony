import { useCallback, useEffect, useMemo, useState } from 'react';
import { AlertCircle, KeyRound, PhoneIncoming, Radio, ShieldCheck } from 'lucide-react';
import { ApiAuthError, DEMO_PROFILE, RhiveExtApiClient } from '../shared/apiClient';
import { cyclePresenceMode } from '../shared/phone';
import {
  DEFAULT_API_BASE_URL,
  INITIAL_RECORDER_STATUS,
  type ApprovalItem,
  type ExtensionMessage,
  type ExtensionSession,
  type LiveExtensionState,
  type PresenceMode,
} from '../shared/types';
import { createExtensionBridge, type ExtensionBridge } from './bridge';
import { ActiveCallCard } from './components/ActiveCallCard';
import { ApprovalQueue } from './components/ApprovalQueue';
import { QuickDialpad } from './components/QuickDialpad';
import { SidePanelHeader } from './components/SidePanelHeader';

export interface AppProps {
  bridge?: ExtensionBridge;
  initialSession?: ExtensionSession;
  initialLiveState?: LiveExtensionState;
}

type SideTab = 'dialer' | 'approvals';

const EMPTY_SESSION: ExtensionSession = {
  authToken: null,
  apiBaseUrl: DEFAULT_API_BASE_URL,
  user: null,
  voiceToken: null,
  presenceMode: 'ring_me',
  selectedCallerId: null,
  demoMode: false,
};

const EMPTY_LIVE_STATE: LiveExtensionState = {
  deviceState: 'uninitialized',
  deviceError: null,
  activeCall: null,
  dossier: null,
  transcripts: [],
  hints: [],
  recorder: { ...INITIAL_RECORDER_STATUS },
  pendingIntent: null,
};

export function App({ bridge: providedBridge, initialSession, initialLiveState }: AppProps) {
  const bridge = useMemo(() => providedBridge ?? createExtensionBridge(), [providedBridge]);

  const [session, setSession] = useState<ExtensionSession>(initialSession ?? EMPTY_SESSION);
  const [liveState, setLiveState] = useState<LiveExtensionState>(
    initialLiveState ?? EMPTY_LIVE_STATE
  );
  const [activeTab, setActiveTab] = useState<SideTab>('dialer');
  const [approvals, setApprovals] = useState<ApprovalItem[]>([]);
  const [approvalsLoading, setApprovalsLoading] = useState(false);
  const [presenceSaving, setPresenceSaving] = useState(false);
  const [handoffBusy, setHandoffBusy] = useState(false);

  // Sign-in form fields
  const [tokenInput, setTokenInput] = useState('');
  const [apiUrlInput, setApiUrlInput] = useState(
    initialSession?.apiBaseUrl || DEFAULT_API_BASE_URL
  );
  const [authError, setAuthError] = useState<string | null>(null);
  const [connecting, setConnecting] = useState(false);
  const [toast, setToast] = useState<string | null>(null);

  const apiClient = useMemo(
    () =>
      new RhiveExtApiClient({
        baseUrl: session.apiBaseUrl,
        authToken: session.authToken,
        demoMode: session.demoMode,
      }),
    [session.apiBaseUrl, session.authToken, session.demoMode]
  );

  const showToast = useCallback((msg: string) => {
    setToast(msg);
    window.setTimeout(() => {
      setToast((curr) => (curr === msg ? null : curr));
    }, 3500);
  }, []);

  const loadApprovals = useCallback(
    async (clientOverride?: RhiveExtApiClient) => {
      const client = clientOverride ?? apiClient;
      setApprovalsLoading(true);
      try {
        const list = await client.listApprovals();
        setApprovals(list);
      } catch (err) {
        if (err instanceof ApiAuthError) {
          setAuthError(err.message);
        }
      } finally {
        setApprovalsLoading(false);
      }
    },
    [apiClient]
  );

  // Hydrate persisted session & live offscreen call state on mount (survives Side Panel collapse!)
  useEffect(() => {
    if (initialSession) return;
    let cancelled = false;

    const hydrate = async () => {
      const [sessRes, liveRes] = await Promise.all([
        bridge.send<{ ok?: boolean; session?: ExtensionSession }>({ type: 'SESSION_GET' }),
        bridge.send<{ ok?: boolean; state?: LiveExtensionState }>({ type: 'GET_LIVE_STATE' }),
      ]);
      if (cancelled) return;

      if (sessRes?.session) {
        setSession(sessRes.session);
        setApiUrlInput(sessRes.session.apiBaseUrl || DEFAULT_API_BASE_URL);
        if (sessRes.session.user || sessRes.session.demoMode) {
          const hydratedClient = new RhiveExtApiClient({
            baseUrl: sessRes.session.apiBaseUrl,
            authToken: sessRes.session.authToken,
            demoMode: sessRes.session.demoMode,
          });
          void loadApprovals(hydratedClient);
        }
      }
      if (liveRes?.state) {
        setLiveState(liveRes.state);
      }
    };

    void hydrate();
    return () => {
      cancelled = true;
    };
  }, [bridge, initialSession, loadApprovals]);

  // Subscribe to live events from background & offscreen WebRTC engine
  useEffect(() => {
    return bridge.subscribe((message: ExtensionMessage) => {
      switch (message.type) {
        case 'INCOMING_CALL':
          setLiveState((prev) => ({
            ...prev,
            activeCall: {
              callSid: message.payload.callSid,
              direction: 'inbound',
              status: 'ringing',
              callerPhone: message.payload.callerPhone,
              callerName: message.payload.callerName,
              didE164: message.payload.didE164,
              startedAtMs: Date.now(),
              answeredAtMs: null,
              muted: false,
              onHold: false,
              aiSummary: message.payload.aiSummary ?? null,
              driveFolderUrl: message.payload.driveFolderUrl ?? null,
            },
          }));
          break;
        case 'CALL_STATE_UPDATE':
          setLiveState((prev) => ({ ...prev, activeCall: message.payload.activeCall }));
          break;
        case 'DEVICE_STATUS':
          setLiveState((prev) => ({
            ...prev,
            deviceState: message.payload.state,
            deviceError: message.payload.error ?? null,
          }));
          break;
        case 'CALLER_DOSSIER':
          setLiveState((prev) => ({ ...prev, dossier: message.payload.dossier }));
          break;
        case 'TRANSCRIPT_EVENT':
          setLiveState((prev) => ({
            ...prev,
            transcripts: [...prev.transcripts.slice(-79), message.payload.turn],
          }));
          break;
        case 'COPILOT_HINT':
          setLiveState((prev) => ({
            ...prev,
            hints: prev.hints.some((h) => h.id === message.payload.hint.id)
              ? prev.hints
              : [message.payload.hint, ...prev.hints].slice(0, 12),
          }));
          break;
        case 'RECORDER_STATUS':
          setLiveState((prev) => ({ ...prev, recorder: message.payload.recorder }));
          break;
        case 'PRESENCE_UPDATED':
          setSession((prev) => ({
            ...prev,
            presenceMode: message.payload.presenceMode,
            user: prev.user ? { ...prev.user, presenceMode: message.payload.presenceMode } : null,
          }));
          break;
        case 'SIDEPANEL_INTENT':
          setLiveState((prev) => ({ ...prev, pendingIntent: message.payload.intent }));
          setActiveTab('dialer');
          break;
        default:
          break;
      }
    });
  }, [bridge]);

  // Load approvals whenever initialSession is supplied in tests/preview
  useEffect(() => {
    if (initialSession && (initialSession.user || initialSession.demoMode)) {
      void loadApprovals();
    }
  }, [initialSession, loadApprovals]);

  const handleConnectLive = async () => {
    const cleanToken = tokenInput.trim();
    if (!cleanToken) {
      setAuthError('Paste your Firebase ID token from RHIVE Web Command Center.');
      return;
    }
    setConnecting(true);
    setAuthError(null);
    try {
      const client = new RhiveExtApiClient({
        baseUrl: apiUrlInput.trim() || DEFAULT_API_BASE_URL,
        authToken: cleanToken,
        demoMode: false,
      });
      const me = await client.getMe();
      const user = me.profile ?? {
        uid: me.uid,
        email: me.email,
        displayName: me.displayName,
        role: me.role,
        assignedNumberIds: me.assignedNumberIds,
        presenceMode: me.presenceMode,
        twilioIdentity: me.twilioIdentity,
      };
      const nextSession: ExtensionSession = {
        authToken: cleanToken,
        apiBaseUrl: apiUrlInput.trim() || DEFAULT_API_BASE_URL,
        user,
        voiceToken: me.voiceToken ?? me.twilioToken ?? null,
        presenceMode: user.presenceMode,
        selectedCallerId: user.assignedNumberIds[0] ?? null,
        demoMode: false,
      };
      await bridge.send({ type: 'SESSION_SET', payload: nextSession });
      setSession(nextSession);
      setTokenInput('');
      void loadApprovals(client);
      showToast(`Signed in as ${user.displayName} (${user.role})`);
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : 'Authentication failed');
    } finally {
      setConnecting(false);
    }
  };

  const handleLaunchDemo = async () => {
    setAuthError(null);
    const demoSession: ExtensionSession = {
      authToken: null,
      apiBaseUrl: apiUrlInput.trim() || DEFAULT_API_BASE_URL,
      user: { ...DEMO_PROFILE },
      voiceToken: null,
      presenceMode: 'ring_me',
      selectedCallerId: DEMO_PROFILE.assignedNumberIds[0],
      demoMode: true,
    };
    await bridge.send({ type: 'SESSION_SET', payload: demoSession });
    setSession(demoSession);
    setLiveState((prev) => ({ ...prev, deviceState: 'demo' }));
    const demoClient = new RhiveExtApiClient({ demoMode: true });
    void loadApprovals(demoClient);
    showToast('Local Preview Mode active — $0 Tax audio & Guarded Autopilot ready');
  };

  const handleSignOut = async () => {
    await bridge.send({ type: 'SESSION_CLEAR' });
    setSession(EMPTY_SESSION);
    setLiveState(EMPTY_LIVE_STATE);
    setApprovals([]);
    setAuthError(null);
  };

  const handleSelectPresence = async (nextMode: PresenceMode) => {
    const prevMode = session.presenceMode;
    setPresenceSaving(true);
    setSession((prev) => ({
      ...prev,
      presenceMode: nextMode,
      user: prev.user ? { ...prev.user, presenceMode: nextMode } : null,
    }));

    try {
      if (bridge.isChromeRuntime()) {
        const res = await bridge.send<{ ok?: boolean; authError?: boolean; error?: string }>({
          type: 'PRESENCE_SET',
          payload: { presenceMode: nextMode },
        });
        if (res && res.ok === false) {
          throw new Error(res.error || 'Presence update failed');
        }
      } else {
        await apiClient.updatePresence(nextMode);
      }
      showToast(
        nextMode === 'honey_shield'
          ? 'On Roof · Honey Shield ON'
          : nextMode === 'dnd'
            ? 'Do Not Disturb ON'
            : 'Ring Me LIVE'
      );
    } catch (err) {
      setSession((prev) => ({
        ...prev,
        presenceMode: prevMode,
        user: prev.user ? { ...prev.user, presenceMode: prevMode } : null,
      }));
      showToast(err instanceof Error ? err.message : 'Presence update failed');
    } finally {
      setPresenceSaving(false);
    }
  };

  const handleSelectCallerId = (e164: string) => {
    setSession((prev) => ({ ...prev, selectedCallerId: e164 }));
    void bridge.send({ type: 'SESSION_SET', payload: { selectedCallerId: e164 } });
  };

  const handlePlaceCall = (to: string, from: string) => {
    void bridge.send({ type: 'CALL_PLACE', payload: { to, from } });
    if (!bridge.isChromeRuntime() && session.demoMode) {
      setLiveState((prev) => ({
        ...prev,
        activeCall: {
          callSid: `CA_LOCAL_${Date.now()}`,
          direction: 'outbound',
          status: 'in_progress',
          callerPhone: to,
          callerName: to,
          didE164: from,
          startedAtMs: Date.now(),
          answeredAtMs: Date.now(),
          muted: false,
          onHold: false,
        },
      }));
    }
  };

  const handleHandToHoney = async () => {
    if (!liveState.activeCall) return;
    setHandoffBusy(true);
    try {
      if (bridge.isChromeRuntime()) {
        const res = await bridge.send<{ ok?: boolean; handoffStatus?: string; error?: string }>({
          type: 'CALL_HANDOFF_HONEY',
          payload: {
            callSid: liveState.activeCall.callSid,
            callerPhone: liveState.activeCall.callerPhone,
            reason: 'Rep 1-tap handoff from Chrome Side Panel',
          },
        });
        if (res?.ok === false) throw new Error(res.error || 'Handoff failed');
        showToast(res?.handoffStatus || 'Handed off to Honey AI');
      } else {
        const res = await apiClient.handoffCallToHoney({
          callSid: liveState.activeCall.callSid,
          callerPhone: liveState.activeCall.callerPhone,
        });
        setLiveState((prev) => ({ ...prev, activeCall: null }));
        showToast(res.handoffStatus || 'Handed off to Honey AI');
      }
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Honey handoff failed');
    } finally {
      setHandoffBusy(false);
    }
  };

  const handleApproveDraft = async (id: string) => {
    try {
      await apiClient.approveDraft(id);
      setApprovals((prev) => prev.filter((item) => item.id !== id));
      showToast('Approved & dispatched via Guarded Autopilot');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Approval dispatch failed');
    }
  };

  const handleDismissDraft = async (id: string) => {
    try {
      await apiClient.dismissApproval(id);
      setApprovals((prev) => prev.filter((item) => item.id !== id));
      showToast('Draft dismissed');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Dismiss failed');
    }
  };

  const handleEditDraft = async (id: string, draftBody: string) => {
    try {
      const updated = await apiClient.editApprovalDraft(id, draftBody);
      setApprovals((prev) =>
        prev.map((item) => (item.id === id ? { ...item, draftBody: updated.draftBody } : item))
      );
      showToast('Draft updated');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Draft update failed');
    }
  };

  // Unauthenticated Gate
  if (!session.user) {
    return (
      <main className="flex min-h-screen flex-col justify-between bg-[#09090B] p-4 text-zinc-100">
        <div className="space-y-4">
          <div className="flex items-center gap-2.5">
            <div className="flex h-9 w-9 items-center justify-center rounded-xl border border-[#EC028B]/60 bg-[#EC028B]/15 text-[#EC028B]">
              <Radio className="h-5 w-5" />
            </div>
            <div>
              <h1 className="text-sm font-bold tracking-wide text-white">RHIVE SOVEREIGN PHONE</h1>
              <p className="text-[11px] text-zinc-400">
                Drop-Proof MV3 Offscreen WebRTC · $0 Tax Audio
              </p>
            </div>
          </div>

          <div className="rounded-xl border border-zinc-800 bg-zinc-950 p-3.5 space-y-3">
            <div className="flex items-center gap-1.5 text-xs font-semibold text-zinc-200">
              <KeyRound className="h-4 w-4 text-[#EC028B]" />
              <span>Connect RHIVE Account</span>
            </div>

            <div>
              <label
                htmlFor="rhive-api-url"
                className="mb-1 block text-[10px] font-semibold text-zinc-400 uppercase"
              >
                Cloud Run API URL
              </label>
              <input
                id="rhive-api-url"
                type="url"
                value={apiUrlInput}
                onChange={(e) => setApiUrlInput(e.target.value)}
                className="w-full rounded-lg border border-zinc-800 bg-zinc-900 px-2.5 py-1.5 font-mono text-[11px] text-zinc-200 outline-none focus:border-[#EC028B]"
              />
            </div>

            <div>
              <label
                htmlFor="rhive-id-token"
                className="mb-1 block text-[10px] font-semibold text-zinc-400 uppercase"
              >
                Firebase ID Token (@rhiveconstruction.com or invited)
              </label>
              <textarea
                id="rhive-id-token"
                rows={3}
                value={tokenInput}
                onChange={(e) => setTokenInput(e.target.value)}
                placeholder="Paste verified Firebase ID token…"
                className="w-full rounded-lg border border-zinc-800 bg-zinc-900 p-2 font-mono text-[11px] text-zinc-100 placeholder-zinc-500 outline-none focus:border-[#EC028B]"
              />
            </div>

            {authError && (
              <div
                role="alert"
                className="flex items-start gap-1.5 rounded-lg border border-rose-500/40 bg-rose-950/40 p-2 text-[11px] text-rose-200"
              >
                <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                <span>{authError}</span>
              </div>
            )}

            <button
              type="button"
              disabled={connecting}
              onClick={() => void handleConnectLive()}
              className="w-full rounded-lg bg-[#EC028B] px-3 py-2 text-xs font-bold text-white shadow-[0_0_16px_rgba(236,2,139,0.35)] transition hover:bg-[#D0027B] disabled:opacity-50"
            >
              {connecting ? 'Verifying RBAC Token…' : 'Sign In & Register WebRTC'}
            </button>

            <button
              type="button"
              onClick={() => void handleLaunchDemo()}
              className="w-full rounded-lg border border-zinc-800 bg-zinc-900 px-3 py-2 text-xs font-semibold text-zinc-300 transition hover:border-zinc-700 hover:text-white"
            >
              Launch Local Preview (Demo)
            </button>
          </div>
        </div>

        <footer className="flex items-center justify-between border-t border-zinc-900 pt-3 text-[10px] text-zinc-500">
          <span className="inline-flex items-center gap-1">
            <ShieldCheck className="h-3.5 w-3.5 text-emerald-500" />
            Strict Firebase Auth + 3-Tier RBAC
          </span>
          <span>MV3 v3.0</span>
        </footer>
      </main>
    );
  }

  return (
    <div className="flex min-h-screen flex-col bg-[#09090B] text-zinc-100">
      <SidePanelHeader
        user={session.user}
        presenceMode={session.presenceMode}
        presenceSaving={presenceSaving}
        deviceState={liveState.deviceState}
        demoMode={session.demoMode}
        onSelectPresence={(mode) => void handleSelectPresence(mode)}
        onCyclePresence={() => void handleSelectPresence(cyclePresenceMode(session.presenceMode))}
        onSignOut={() => void handleSignOut()}
      />

      <main className="flex-1 space-y-3 p-3">
        {toast && (
          <div
            role="status"
            className="rounded-lg border border-[#EC028B]/40 bg-[#EC028B]/15 px-2.5 py-1.5 text-[11px] font-medium text-[#FCE7F3]"
          >
            {toast}
          </div>
        )}

        {liveState.activeCall && liveState.activeCall.status !== 'idle' && (
          <ActiveCallCard
            call={liveState.activeCall}
            dossier={liveState.dossier}
            transcripts={liveState.transcripts}
            hints={liveState.hints}
            recorder={liveState.recorder}
            handoffBusy={handoffBusy}
            onAccept={() => void bridge.send({ type: 'CALL_ACCEPT' })}
            onReject={() => void bridge.send({ type: 'CALL_REJECT' })}
            onHangup={() => {
              void bridge.send({ type: 'CALL_HANGUP' });
              if (!bridge.isChromeRuntime()) {
                setLiveState((prev) => ({ ...prev, activeCall: null }));
              }
            }}
            onToggleMute={() => {
              const nextMuted = !liveState.activeCall?.muted;
              void bridge.send({ type: 'CALL_MUTE', payload: { muted: nextMuted } });
              if (!bridge.isChromeRuntime()) {
                setLiveState((prev) =>
                  prev.activeCall
                    ? { ...prev, activeCall: { ...prev.activeCall, muted: nextMuted } }
                    : prev
                );
              }
            }}
            onToggleHold={() => {
              const nextHold = !liveState.activeCall?.onHold;
              void bridge.send({ type: 'CALL_HOLD', payload: { onHold: nextHold } });
              if (!bridge.isChromeRuntime()) {
                setLiveState((prev) =>
                  prev.activeCall
                    ? {
                        ...prev,
                        activeCall: {
                          ...prev.activeCall,
                          onHold: nextHold,
                          status: nextHold ? 'on_hold' : 'in_progress',
                        },
                      }
                    : prev
                );
              }
            }}
            onHandToHoney={() => void handleHandToHoney()}
          />
        )}

        {/* Compact 2-Tab Switcher */}
        <div className="grid grid-cols-2 gap-1 rounded-lg border border-zinc-800 bg-zinc-950 p-1">
          <button
            type="button"
            onClick={() => setActiveTab('dialer')}
            className={`rounded-md py-1.5 text-xs font-bold transition ${
              activeTab === 'dialer'
                ? 'bg-zinc-800 text-white'
                : 'text-zinc-400 hover:text-zinc-200'
            }`}
          >
            Dialpad & SMS
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('approvals')}
            className={`flex items-center justify-center gap-1.5 rounded-md py-1.5 text-xs font-bold transition ${
              activeTab === 'approvals'
                ? 'bg-zinc-800 text-white'
                : 'text-zinc-400 hover:text-zinc-200'
            }`}
          >
            <span>Approvals</span>
            {approvals.length > 0 && (
              <span className="rounded-full bg-[#EC028B] px-1.5 py-0.5 font-mono text-[10px] leading-none text-white">
                {approvals.length}
              </span>
            )}
          </button>
        </div>

        {activeTab === 'dialer' ? (
          <div className="space-y-2.5">
            <QuickDialpad
              assignedNumbers={session.user.assignedNumberIds}
              selectedCallerId={
                session.selectedCallerId ?? session.user.assignedNumberIds[0] ?? ''
              }
              initialNumber={liveState.pendingIntent?.phoneE164}
              initialMode={liveState.pendingIntent?.kind}
              inCall={Boolean(
                liveState.activeCall && liveState.activeCall.status === 'in_progress'
              )}
              onSelectCallerId={handleSelectCallerId}
              onCall={handlePlaceCall}
              onSendDigits={(digits) =>
                void bridge.send({ type: 'CALL_SEND_DIGITS', payload: { digits } })
              }
              onSendSms={async (to, from, body) => {
                await apiClient.sendSms({ to, from, body });
              }}
              onDispatchHoney={async (to, from) => {
                await apiClient.dispatchHoney({ to, from });
              }}
            />

            {session.demoMode && !liveState.activeCall && (
              <button
                type="button"
                onClick={() => void bridge.send({ type: 'DEMO_SIMULATE_INCOMING' })}
                className="flex w-full items-center justify-center gap-1.5 rounded-lg border border-zinc-800 bg-zinc-900/70 px-3 py-1.5 text-[11px] font-semibold text-zinc-300 transition hover:border-[#EC028B]/50 hover:text-white"
              >
                <PhoneIncoming className="h-3.5 w-3.5 text-[#EC028B]" />
                <span>Simulate Incoming Call + Live Co-Pilot</span>
              </button>
            )}
          </div>
        ) : (
          <ApprovalQueue
            approvals={approvals}
            loading={approvalsLoading}
            onRefresh={() => void loadApprovals()}
            onApprove={handleApproveDraft}
            onDismiss={handleDismissDraft}
            onEdit={handleEditDraft}
          />
        )}
      </main>
    </div>
  );
}
