import { ApiAuthError, RhiveExtApiClient } from '../shared/apiClient';
import {
  extractFirstPhone,
  formatPhoneDisplay,
  isValidPresenceMode,
  normalizeToE164,
} from '../shared/phone';
import {
  DEFAULT_API_BASE_URL,
  INITIAL_RECORDER_STATUS,
  SESSION_STORAGE_KEY,
  type ActiveCallState,
  type ExtensionMessage,
  type ExtensionSession,
  type LiveExtensionState,
  type PendingSidePanelIntent,
  type PresenceMode,
} from '../shared/types';

export const OFFSCREEN_DOCUMENT_PATH = 'offscreen.html';
export const CONTEXT_MENU_ROOT_ID = 'rhive-phone-root';
export const CONTEXT_MENU_CALL_ID = 'rhive-call-selection';
export const CONTEXT_MENU_SMS_ID = 'rhive-sms-selection';
export const CONTEXT_MENU_HONEY_ID = 'rhive-honey-selection';
export const INCOMING_NOTIFICATION_PREFIX = 'rhive-incoming-call:';

export interface ChromeRuntimeLike {
  getURL(path: string): string;
  getContexts?: (filter: {
    contextTypes?: string[];
    documentUrls?: string[];
  }) => Promise<Array<{ contextType?: string; documentUrl?: string }>>;
  sendMessage: (message: unknown) => Promise<unknown>;
}

export interface ChromeOffscreenLike {
  createDocument(options: {
    url: string;
    reasons: string[];
    justification: string;
  }): Promise<void>;
  closeDocument?: () => Promise<void>;
}

export interface ChromeStorageLike {
  local: {
    get(keys: string | string[]): Promise<Record<string, unknown>>;
    set(items: Record<string, unknown>): Promise<void>;
    remove(keys: string | string[]): Promise<void>;
  };
}

export interface ChromeSidePanelLike {
  open?: (options: { tabId?: number; windowId?: number }) => Promise<void>;
  setPanelBehavior?: (options: { openPanelOnActionClick?: boolean }) => Promise<void>;
}

export interface ChromeNotificationsLike {
  create(
    notificationId: string,
    options: {
      type: 'basic';
      iconUrl: string;
      title: string;
      message: string;
      priority?: number;
      requireInteraction?: boolean;
      buttons?: Array<{ title: string }>;
    }
  ): Promise<string> | void;
  clear?: (notificationId: string) => Promise<boolean> | void;
}

export interface ChromeContextMenusLike {
  removeAll(callback?: () => void): Promise<void> | void;
  create(props: {
    id: string;
    parentId?: string;
    title: string;
    contexts: string[];
  }): void;
}

export interface ChromeWindowsLike {
  getLastFocused?: () => Promise<{ id?: number }>;
}

export interface ChromeActionLike {
  setBadgeText?: (details: { text: string }) => Promise<void> | void;
  setBadgeBackgroundColor?: (details: { color: string }) => Promise<void> | void;
}

export interface ChromeEnv {
  runtime: ChromeRuntimeLike;
  offscreen: ChromeOffscreenLike;
  storage: ChromeStorageLike;
  sidePanel?: ChromeSidePanelLike;
  notifications?: ChromeNotificationsLike;
  contextMenus?: ChromeContextMenusLike;
  windows?: ChromeWindowsLike;
  action?: ChromeActionLike;
}

export interface BackgroundControllerOptions {
  chromeApi: ChromeEnv;
  apiClientFactory?: (session: ExtensionSession) => RhiveExtApiClient;
}

const DEFAULT_SESSION: ExtensionSession = {
  authToken: null,
  apiBaseUrl: DEFAULT_API_BASE_URL,
  user: null,
  voiceToken: null,
  presenceMode: 'ring_me',
  selectedCallerId: null,
  demoMode: false,
};

export function createBackgroundController(options: BackgroundControllerOptions) {
  const { chromeApi } = options;
  const apiClientFactory =
    options.apiClientFactory ??
    ((session: ExtensionSession) =>
      new RhiveExtApiClient({
        baseUrl: session.apiBaseUrl,
        authToken: session.authToken,
        demoMode: session.demoMode,
      }));

  // Race-condition lock for single Offscreen Document creation
  let creatingOffscreenPromise: Promise<void> | null = null;

  const liveState: LiveExtensionState = {
    deviceState: 'uninitialized',
    deviceError: null,
    activeCall: null,
    dossier: null,
    transcripts: [],
    hints: [],
    recorder: { ...INITIAL_RECORDER_STATUS },
    pendingIntent: null,
  };

  async function getSession(): Promise<ExtensionSession> {
    const raw = await chromeApi.storage.local.get(SESSION_STORAGE_KEY);
    const saved = raw?.[SESSION_STORAGE_KEY] as Partial<ExtensionSession> | undefined;
    if (!saved || typeof saved !== 'object') {
      return { ...DEFAULT_SESSION };
    }
    return {
      ...DEFAULT_SESSION,
      ...saved,
      apiBaseUrl: saved.apiBaseUrl || DEFAULT_API_BASE_URL,
      presenceMode: isValidPresenceMode(saved.presenceMode) ? saved.presenceMode : 'ring_me',
    };
  }

  async function saveSession(patch: Partial<ExtensionSession>): Promise<ExtensionSession> {
    const current = await getSession();
    const next: ExtensionSession = {
      ...current,
      ...patch,
      updatedAt: new Date().toISOString(),
    };
    await chromeApi.storage.local.set({ [SESSION_STORAGE_KEY]: next });
    await syncBadge(next.presenceMode, liveState.activeCall);
    return next;
  }

  async function clearSession(): Promise<void> {
    await chromeApi.storage.local.remove(SESSION_STORAGE_KEY);
    liveState.deviceState = 'uninitialized';
    liveState.deviceError = null;
    liveState.activeCall = null;
    liveState.dossier = null;
    liveState.transcripts = [];
    liveState.hints = [];
    liveState.recorder = { ...INITIAL_RECORDER_STATUS };
    await safeSendRuntimeMessage({ type: 'OFFSCREEN_DESTROY_DEVICE', target: 'offscreen' });
    await syncBadge('ring_me', null);
  }

  async function syncBadge(
    presenceMode: PresenceMode,
    activeCall: ActiveCallState | null
  ): Promise<void> {
    if (!chromeApi.action?.setBadgeText) return;
    try {
      if (activeCall && activeCall.status !== 'idle') {
        await chromeApi.action.setBadgeText({
          text: activeCall.status === 'ringing' ? 'RING' : 'LIVE',
        });
        await chromeApi.action.setBadgeBackgroundColor?.({ color: '#EC028B' });
        return;
      }
      if (presenceMode === 'honey_shield') {
        await chromeApi.action.setBadgeText({ text: 'ROOF' });
        await chromeApi.action.setBadgeBackgroundColor?.({ color: '#EC028B' });
      } else if (presenceMode === 'dnd') {
        await chromeApi.action.setBadgeText({ text: 'DND' });
        await chromeApi.action.setBadgeBackgroundColor?.({ color: '#F59E0B' });
      } else {
        await chromeApi.action.setBadgeText({ text: '' });
      }
    } catch {
      // Badge updates are non-fatal
    }
  }

  /**
   * Ensures the single MV3 Offscreen Document (`offscreen.html`) exists with a
   * strict concurrency lock so simultaneous events never call `createDocument` twice.
   * Returns `true` if a new offscreen document was created by this call, `false` if reused.
   */
  async function ensureOffscreenDocument(): Promise<boolean> {
    const offscreenUrl = chromeApi.runtime.getURL(OFFSCREEN_DOCUMENT_PATH);

    if (typeof chromeApi.runtime.getContexts === 'function') {
      const contexts = await chromeApi.runtime.getContexts({
        contextTypes: ['OFFSCREEN_DOCUMENT'],
        documentUrls: [offscreenUrl],
      });
      if (Array.isArray(contexts) && contexts.length > 0) {
        return false;
      }
    }

    if (creatingOffscreenPromise) {
      await creatingOffscreenPromise;
      return false;
    }

    let created = false;
    creatingOffscreenPromise = (async () => {
      try {
        await chromeApi.offscreen.createDocument({
          url: OFFSCREEN_DOCUMENT_PATH,
          reasons: ['AUDIO_PLAYBACK', 'USER_MEDIA'],
          justification:
            'Host persistent Twilio WebRTC Voice Device and Zero-Tax dual-track MediaRecorder across tab switches and Side Panel collapse.',
        });
        created = true;
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        if (/single offscreen document/i.test(message)) {
          created = false;
          return;
        }
        throw err;
      }
    })();

    try {
      await creatingOffscreenPromise;
      return created;
    } finally {
      creatingOffscreenPromise = null;
    }
  }

  async function safeSendRuntimeMessage(message: ExtensionMessage): Promise<unknown> {
    try {
      return await chromeApi.runtime.sendMessage(message);
    } catch {
      // Side panel or receiver may currently be closed; non-fatal for broadcasts
      return null;
    }
  }

  async function sendToOffscreen(message: ExtensionMessage & { target: 'offscreen' }): Promise<unknown> {
    await ensureOffscreenDocument();
    return safeSendRuntimeMessage(message);
  }

  async function openSidePanel(tabId?: number, windowId?: number): Promise<boolean> {
    if (!chromeApi.sidePanel?.open) return false;
    try {
      if (typeof tabId === 'number') {
        await chromeApi.sidePanel.open({ tabId });
        return true;
      }
      let targetWindowId = windowId;
      if (typeof targetWindowId !== 'number' && chromeApi.windows?.getLastFocused) {
        const win = await chromeApi.windows.getLastFocused();
        targetWindowId = win?.id;
      }
      if (typeof targetWindowId === 'number') {
        await chromeApi.sidePanel.open({ windowId: targetWindowId });
        return true;
      }
      return false;
    } catch {
      // Chrome may reject programmatic open outside a user gesture; notification provides 1-click fallback
      return false;
    }
  }

  async function initOffscreenDevice(sessionOverride?: ExtensionSession): Promise<void> {
    const session = sessionOverride ?? (await getSession());
    if (!session.authToken && !session.demoMode) return;
    await sendToOffscreen({
      type: 'OFFSCREEN_INIT_DEVICE',
      target: 'offscreen',
      payload: {
        voiceToken: session.voiceToken,
        authToken: session.authToken,
        apiBaseUrl: session.apiBaseUrl,
        userUid: session.user?.uid ?? null,
        defaultCallerId:
          session.selectedCallerId ?? session.user?.assignedNumberIds?.[0] ?? null,
        presenceMode: session.presenceMode,
        demoMode: session.demoMode,
      },
    });
  }

  async function registerContextMenus(): Promise<void> {
    if (!chromeApi.contextMenus) return;
    await new Promise<void>((resolve) => {
      let settled = false;
      const done = () => {
        if (settled) return;
        settled = true;
        resolve();
      };
      const maybePromise = chromeApi.contextMenus!.removeAll(done);
      if (maybePromise && typeof (maybePromise as Promise<void>).then === 'function') {
        (maybePromise as Promise<void>).then(done, done);
      }
    });

    chromeApi.contextMenus.create({
      id: CONTEXT_MENU_ROOT_ID,
      title: 'Call / Text via RHIVE Phone',
      contexts: ['selection', 'link'],
    });
    chromeApi.contextMenus.create({
      id: CONTEXT_MENU_CALL_ID,
      parentId: CONTEXT_MENU_ROOT_ID,
      title: 'Call via RHIVE Phone',
      contexts: ['selection', 'link'],
    });
    chromeApi.contextMenus.create({
      id: CONTEXT_MENU_SMS_ID,
      parentId: CONTEXT_MENU_ROOT_ID,
      title: 'Text (SMS) via RHIVE Phone',
      contexts: ['selection', 'link'],
    });
    chromeApi.contextMenus.create({
      id: CONTEXT_MENU_HONEY_ID,
      parentId: CONTEXT_MENU_ROOT_ID,
      title: 'Dispatch Honey AI',
      contexts: ['selection', 'link'],
    });
  }

  async function handleIncomingCallNotification(payload: {
    callSid: string;
    callerPhone: string;
    callerName: string;
    didE164: string;
    aiSummary?: string | null;
    driveFolderUrl?: string | null;
  }): Promise<void> {
    const formattedPhone = formatPhoneDisplay(payload.callerPhone);
    const activeCall: ActiveCallState = {
      callSid: payload.callSid,
      direction: 'inbound',
      status: 'ringing',
      callerPhone: payload.callerPhone,
      callerName: payload.callerName || formattedPhone,
      didE164: payload.didE164,
      startedAtMs: Date.now(),
      answeredAtMs: null,
      muted: false,
      onHold: false,
      aiSummary: payload.aiSummary ?? null,
      driveFolderUrl: payload.driveFolderUrl ?? null,
    };

    liveState.activeCall = activeCall;
    liveState.transcripts = [];
    liveState.hints = [];
    liveState.dossier = {
      callerPhone: payload.callerPhone,
      name: payload.callerName || formattedPhone,
      driveFolderUrl: payload.driveFolderUrl ?? null,
      aiSummary: payload.aiSummary ?? null,
    };

    const session = await getSession();
    await syncBadge(session.presenceMode, activeCall);

    // Open Side Panel automatically on incoming Twilio call
    await openSidePanel();

    // Fire rich desktop notification with caller name & AI summary
    if (chromeApi.notifications) {
      const notifId = `${INCOMING_NOTIFICATION_PREFIX}${payload.callSid}`;
      const title = `Incoming Call · ${activeCall.callerName}`;
      const summaryLine = payload.aiSummary
        ? `${formattedPhone} — ${payload.aiSummary}`
        : `${formattedPhone} ringing on ${formatPhoneDisplay(payload.didE164)}`;
      await chromeApi.notifications.create(notifId, {
        type: 'basic',
        iconUrl: chromeApi.runtime.getURL('icons/icon-128.png'),
        title,
        message: summaryLine,
        priority: 2,
        requireInteraction: true,
        buttons: [{ title: 'Answer in RHIVE' }, { title: 'Send to Honey AI' }],
      });
    }

    await safeSendRuntimeMessage({
      type: 'INCOMING_CALL',
      target: 'sidepanel',
      payload,
    });
  }

  async function handleClickIntent(
    kind: PendingSidePanelIntent['kind'],
    rawPhone: string,
    meta: { contactName?: string; sourceUrl?: string; tabId?: number; windowId?: number }
  ): Promise<{ ok: boolean; phoneE164?: string; error?: string }> {
    const phoneE164 = normalizeToE164(rawPhone) ?? extractFirstPhone(rawPhone);
    if (!phoneE164) {
      return { ok: false, error: `Invalid phone number: "${rawPhone}"` };
    }

    const intent: PendingSidePanelIntent = {
      kind,
      phoneE164,
      contactName: meta.contactName,
      sourceUrl: meta.sourceUrl,
      createdAtMs: Date.now(),
    };
    liveState.pendingIntent = intent;

    await openSidePanel(meta.tabId, meta.windowId);
    await safeSendRuntimeMessage({
      type: 'SIDEPANEL_INTENT',
      target: 'sidepanel',
      payload: { intent },
    });

    const session = await getSession();
    if (kind === 'call' && (session.voiceToken || session.demoMode)) {
      const assigned = session.user?.assignedNumberIds ?? [];
      const callerId =
        session.selectedCallerId && (assigned.length === 0 || assigned.includes(session.selectedCallerId))
          ? session.selectedCallerId
          : (assigned[0] ?? '+18398676637');
      await initOffscreenDevice(session);
      await sendToOffscreen({
        type: 'OFFSCREEN_PLACE_CALL',
        target: 'offscreen',
        payload: {
          to: phoneE164,
          from: callerId,
          contactName: meta.contactName,
        },
      });
    }

    return { ok: true, phoneE164 };
  }

  async function handleContextMenuClick(
    info: { menuItemId: string | number; selectionText?: string; linkUrl?: string; pageUrl?: string },
    tab?: { id?: number; windowId?: number }
  ): Promise<{ ok: boolean; phoneE164?: string; error?: string }> {
    const menuId = String(info.menuItemId);
    const candidate = info.linkUrl || info.selectionText || '';
    const phoneE164 = extractFirstPhone(candidate);
    if (!phoneE164) {
      await openSidePanel(tab?.id, tab?.windowId);
      return { ok: false, error: 'No valid phone number found in selection or link.' };
    }

    if (menuId === CONTEXT_MENU_CALL_ID) {
      return handleClickIntent('call', phoneE164, {
        sourceUrl: info.pageUrl,
        tabId: tab?.id,
        windowId: tab?.windowId,
      });
    }
    if (menuId === CONTEXT_MENU_SMS_ID) {
      return handleClickIntent('sms', phoneE164, {
        sourceUrl: info.pageUrl,
        tabId: tab?.id,
        windowId: tab?.windowId,
      });
    }
    if (menuId === CONTEXT_MENU_HONEY_ID) {
      return handleClickIntent('dispatch_honey', phoneE164, {
        sourceUrl: info.pageUrl,
        tabId: tab?.id,
        windowId: tab?.windowId,
      });
    }
    return { ok: false, error: `Unknown context menu id: ${menuId}` };
  }

  async function handleNotificationAction(
    notificationId: string,
    buttonIndex?: number
  ): Promise<void> {
    if (!notificationId.startsWith(INCOMING_NOTIFICATION_PREFIX)) return;
    await chromeApi.notifications?.clear?.(notificationId);

    if (buttonIndex === 1) {
      await sendToOffscreen({ type: 'OFFSCREEN_REJECT_CALL', target: 'offscreen' });
      return;
    }

    await openSidePanel();
    if (buttonIndex === 0) {
      await sendToOffscreen({ type: 'OFFSCREEN_ACCEPT_CALL', target: 'offscreen' });
    }
  }

  async function handleMessage(
    message: ExtensionMessage,
    sender?: { tab?: { id?: number; windowId?: number; url?: string } }
  ): Promise<unknown> {
    if (!message || typeof message !== 'object' || !('type' in message)) {
      return { ok: false, error: 'Invalid message envelope' };
    }

    // Ignore messages explicitly targeted to another context
    if (message.target && message.target !== 'background') {
      return undefined;
    }

    switch (message.type) {
      case 'SESSION_GET': {
        const session = await getSession();
        return { ok: true, session };
      }

      case 'SESSION_SET': {
        const session = await saveSession(message.payload);
        if (session.voiceToken || session.demoMode) {
          await initOffscreenDevice(session);
        }
        return { ok: true, session };
      }

      case 'SESSION_CLEAR': {
        await clearSession();
        return { ok: true };
      }

      case 'GET_LIVE_STATE': {
        return { ok: true, state: structuredClone(liveState) };
      }

      case 'CLEAR_PENDING_INTENT': {
        liveState.pendingIntent = null;
        return { ok: true };
      }

      case 'DEVICE_REGISTER': {
        const session = await getSession();
        await initOffscreenDevice(session);
        return { ok: true };
      }

      case 'CLICK_TO_CALL': {
        return handleClickIntent('call', message.payload.phone, {
          contactName: message.payload.contactName,
          sourceUrl: message.payload.sourceUrl ?? sender?.tab?.url,
          tabId: sender?.tab?.id,
          windowId: sender?.tab?.windowId,
        });
      }

      case 'CLICK_TO_SMS': {
        return handleClickIntent('sms', message.payload.phone, {
          contactName: message.payload.contactName,
          sourceUrl: message.payload.sourceUrl ?? sender?.tab?.url,
          tabId: sender?.tab?.id,
          windowId: sender?.tab?.windowId,
        });
      }

      case 'CLICK_TO_DISPATCH_HONEY': {
        return handleClickIntent('dispatch_honey', message.payload.phone, {
          contactName: message.payload.contactName,
          sourceUrl: message.payload.sourceUrl ?? sender?.tab?.url,
          tabId: sender?.tab?.id,
          windowId: sender?.tab?.windowId,
        });
      }

      case 'CALL_PLACE': {
        const normalizedTo = normalizeToE164(message.payload.to);
        if (!normalizedTo) {
          return { ok: false, error: `Invalid destination number: ${message.payload.to}` };
        }
        const session = await getSession();
        const assigned = session.user?.assignedNumberIds ?? [];
        const from =
          message.payload.from && (assigned.length === 0 || assigned.includes(message.payload.from))
            ? message.payload.from
            : (session.selectedCallerId ?? assigned[0] ?? '+18398676637');

        await initOffscreenDevice(session);
        await sendToOffscreen({
          type: 'OFFSCREEN_PLACE_CALL',
          target: 'offscreen',
          payload: {
            to: normalizedTo,
            from,
            contactName: message.payload.contactName,
          },
        });
        return { ok: true, to: normalizedTo, from };
      }

      case 'CALL_ACCEPT': {
        await sendToOffscreen({ type: 'OFFSCREEN_ACCEPT_CALL', target: 'offscreen' });
        return { ok: true };
      }

      case 'CALL_REJECT': {
        await sendToOffscreen({ type: 'OFFSCREEN_REJECT_CALL', target: 'offscreen' });
        return { ok: true };
      }

      case 'CALL_HANGUP': {
        await sendToOffscreen({ type: 'OFFSCREEN_HANGUP_CALL', target: 'offscreen' });
        return { ok: true };
      }

      case 'CALL_MUTE': {
        await sendToOffscreen({
          type: 'OFFSCREEN_MUTE_CALL',
          target: 'offscreen',
          payload: message.payload,
        });
        return { ok: true };
      }

      case 'CALL_HOLD': {
        await sendToOffscreen({
          type: 'OFFSCREEN_HOLD_CALL',
          target: 'offscreen',
          payload: message.payload,
        });
        return { ok: true };
      }

      case 'CALL_SEND_DIGITS': {
        await sendToOffscreen({
          type: 'OFFSCREEN_SEND_DIGITS',
          target: 'offscreen',
          payload: message.payload,
        });
        return { ok: true };
      }

      case 'CALL_HANDOFF_HONEY': {
        const session = await getSession();
        const client = apiClientFactory(session);
        try {
          const res = await client.handoffCallToHoney(message.payload);
          await sendToOffscreen({ type: 'OFFSCREEN_HANGUP_CALL', target: 'offscreen' });
          return { ok: true, handoffStatus: res.handoffStatus ?? 'Handed off to Honey AI' };
        } catch (err) {
          if (err instanceof ApiAuthError) {
            return { ok: false, authError: true, status: err.status, error: err.message };
          }
          return { ok: false, error: err instanceof Error ? err.message : String(err) };
        }
      }

      case 'PRESENCE_SET': {
        const mode = message.payload.presenceMode;
        if (!isValidPresenceMode(mode)) {
          return { ok: false, error: `Invalid presence mode: "${String(mode)}"` };
        }
        const session = await getSession();
        const client = apiClientFactory(session);
        try {
          await client.updatePresence(mode);
          const updated = await saveSession({
            presenceMode: mode,
            user: session.user ? { ...session.user, presenceMode: mode } : null,
          });
          if (updated.voiceToken || updated.demoMode) {
            await sendToOffscreen({
              type: 'OFFSCREEN_PRESENCE_SYNC',
              target: 'offscreen',
              payload: { presenceMode: mode },
            });
          }
          await safeSendRuntimeMessage({
            type: 'PRESENCE_UPDATED',
            target: 'sidepanel',
            payload: { presenceMode: mode },
          });
          return { ok: true, presenceMode: mode };
        } catch (err) {
          if (err instanceof ApiAuthError) {
            return { ok: false, authError: true, status: err.status, error: err.message };
          }
          return { ok: false, error: err instanceof Error ? err.message : String(err) };
        }
      }

      case 'DEMO_SIMULATE_INCOMING': {
        const session = await getSession();
        if (!session.demoMode) {
          return { ok: false, error: 'Demo simulation is only available in Demo Mode.' };
        }
        await initOffscreenDevice(session);
        await sendToOffscreen({ type: 'OFFSCREEN_DEMO_INCOMING', target: 'offscreen' });
        return { ok: true };
      }

      // Events coming FROM Offscreen WebRTC Engine -> cache & fan out to Side Panel
      case 'INCOMING_CALL': {
        await handleIncomingCallNotification(message.payload);
        return { ok: true };
      }

      case 'CALL_STATE_UPDATE': {
        liveState.activeCall = message.payload.activeCall;
        if (!message.payload.activeCall || message.payload.activeCall.status === 'idle') {
          const session = await getSession();
          await syncBadge(session.presenceMode, null);
        } else {
          const session = await getSession();
          await syncBadge(session.presenceMode, message.payload.activeCall);
        }
        await safeSendRuntimeMessage({
          type: 'CALL_STATE_UPDATE',
          target: 'sidepanel',
          payload: message.payload,
        });
        return { ok: true };
      }

      case 'DEVICE_STATUS': {
        liveState.deviceState = message.payload.state;
        liveState.deviceError = message.payload.error ?? null;
        await safeSendRuntimeMessage({
          type: 'DEVICE_STATUS',
          target: 'sidepanel',
          payload: message.payload,
        });
        return { ok: true };
      }

      case 'CALLER_DOSSIER': {
        liveState.dossier = message.payload.dossier;
        if (liveState.activeCall && message.payload.dossier.driveFolderUrl) {
          liveState.activeCall = {
            ...liveState.activeCall,
            driveFolderUrl: message.payload.dossier.driveFolderUrl,
            callerName: message.payload.dossier.name || liveState.activeCall.callerName,
          };
        }
        await safeSendRuntimeMessage({
          type: 'CALLER_DOSSIER',
          target: 'sidepanel',
          payload: message.payload,
        });
        return { ok: true };
      }

      case 'TRANSCRIPT_EVENT': {
        liveState.transcripts = [...liveState.transcripts.slice(-79), message.payload.turn];
        await safeSendRuntimeMessage({
          type: 'TRANSCRIPT_EVENT',
          target: 'sidepanel',
          payload: message.payload,
        });
        return { ok: true };
      }

      case 'COPILOT_HINT': {
        const exists = liveState.hints.some((h) => h.id === message.payload.hint.id);
        if (!exists) {
          liveState.hints = [message.payload.hint, ...liveState.hints].slice(0, 12);
        }
        await safeSendRuntimeMessage({
          type: 'COPILOT_HINT',
          target: 'sidepanel',
          payload: message.payload,
        });
        return { ok: true };
      }

      case 'RECORDER_STATUS': {
        liveState.recorder = message.payload.recorder;
        await safeSendRuntimeMessage({
          type: 'RECORDER_STATUS',
          target: 'sidepanel',
          payload: message.payload,
        });
        return { ok: true };
      }

      default:
        return { ok: false, error: `Unhandled message type` };
    }
  }

  return {
    getSession,
    saveSession,
    clearSession,
    ensureOffscreenDocument,
    registerContextMenus,
    openSidePanel,
    initOffscreenDevice,
    handleContextMenuClick,
    handleNotificationAction,
    handleMessage,
    getLiveState: () => structuredClone(liveState),
  };
}
