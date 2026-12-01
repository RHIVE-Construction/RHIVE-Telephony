import { createElement } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import {
  CONTEXT_MENU_CALL_ID,
  CONTEXT_MENU_HONEY_ID,
  CONTEXT_MENU_ROOT_ID,
  CONTEXT_MENU_SMS_ID,
  INCOMING_NOTIFICATION_PREFIX,
  createBackgroundController,
  type ChromeEnv,
} from '../background/controller';
import {
  attachTelClickInterceptor,
  createShadowPillController,
  scanRootForPhones,
  type ClickToCallAction,
} from '../content/clickToCall';
import {
  ZeroTaxOffscreenRecorder,
  buildCoPilotWsUrl,
  parseCoPilotMessage,
} from '../offscreen/dualTrackRecorder';
import { OffscreenVoiceEngine } from '../offscreen/voiceEngine';
import { ApiAuthError, DEMO_PROFILE, RhiveExtApiClient } from '../shared/apiClient';
import {
  cyclePresenceMode,
  extractFirstPhone,
  extractPhoneMatches,
  formatPhoneDisplay,
  normalizeToE164,
} from '../shared/phone';
import {
  DEFAULT_API_BASE_URL,
  INITIAL_RECORDER_STATUS,
  SESSION_STORAGE_KEY,
  type ExtensionMessage,
  type ExtensionSession,
  type LiveExtensionState,
} from '../shared/types';
import { App } from '../sidepanel/App';
import type { ExtensionBridge } from '../sidepanel/bridge';

function createMockChromeEnv() {
  const storageMap = new Map<string, unknown>();
  const sentMessages: unknown[] = [];
  const createdMenus: Array<{ id: string; parentId?: string; title: string; contexts: string[] }> =
    [];
  const notifications: Array<{ id: string; options: Record<string, unknown> }> = [];
  const openPanelCalls: Array<{ tabId?: number; windowId?: number }> = [];
  const badgeTexts: string[] = [];
  let hasOffscreenContext = false;

  const createDocumentMock = vi.fn(async () => {
    await new Promise((r) => setTimeout(r, 15));
    hasOffscreenContext = true;
  });

  const chromeApi: ChromeEnv = {
    runtime: {
      getURL: (p) => `chrome-extension://rhive-test-id/${p}`,
      getContexts: vi.fn(async () =>
        hasOffscreenContext
          ? [
              {
                contextType: 'OFFSCREEN_DOCUMENT',
                documentUrl: 'chrome-extension://rhive-test-id/offscreen.html',
              },
            ]
          : []
      ),
      sendMessage: vi.fn(async (msg) => {
        sentMessages.push(msg);
        return { ok: true };
      }),
    },
    offscreen: {
      createDocument: createDocumentMock,
    },
    storage: {
      local: {
        get: vi.fn(async (keys) => {
          const out: Record<string, unknown> = {};
          const list = Array.isArray(keys) ? keys : [keys];
          for (const k of list) {
            if (storageMap.has(k)) out[k] = storageMap.get(k);
          }
          return out;
        }),
        set: vi.fn(async (items) => {
          for (const [k, v] of Object.entries(items)) {
            storageMap.set(k, v);
          }
        }),
        remove: vi.fn(async (keys) => {
          const list = Array.isArray(keys) ? keys : [keys];
          for (const k of list) storageMap.delete(k);
        }),
      },
    },
    sidePanel: {
      open: vi.fn(async (opts) => {
        openPanelCalls.push(opts);
      }),
      setPanelBehavior: vi.fn(async () => {}),
    },
    notifications: {
      create: vi.fn(async (id, opts) => {
        notifications.push({ id, options: opts as unknown as Record<string, unknown> });
        return id;
      }),
      clear: vi.fn(async () => true),
    },
    contextMenus: {
      removeAll: vi.fn((cb?: () => void) => {
        createdMenus.length = 0;
        cb?.();
      }),
      create: vi.fn((props) => {
        createdMenus.push(props);
      }),
    },
    windows: {
      getLastFocused: vi.fn(async () => ({ id: 42 })),
    },
    action: {
      setBadgeText: vi.fn(async ({ text }) => {
        badgeTexts.push(text);
      }),
      setBadgeBackgroundColor: vi.fn(async () => {}),
    },
  };

  return {
    chromeApi,
    storageMap,
    sentMessages,
    createdMenus,
    notifications,
    openPanelCalls,
    badgeTexts,
    createDocumentMock,
    setHasOffscreen: (val: boolean) => {
      hasOffscreenContext = val;
    },
  };
}

describe('1. Phone Number Extraction & E.164 Normalization', () => {
  it('normalizes US formats, tel: URIs with extensions, and international E.164', () => {
    expect(normalizeToE164('(801) 449-1451')).toBe('+18014491451');
    expect(normalizeToE164('801.449.1451')).toBe('+18014491451');
    expect(normalizeToE164('1-435-417-6637')).toBe('+14354176637');
    expect(normalizeToE164('tel:+1-839-867-6637;ext=204')).toBe('+18398676637');
    expect(normalizeToE164('+442079460958')).toBe('+442079460958');
    expect(formatPhoneDisplay('+18014491451')).toBe('(801) 449-1451');
  });

  it('rejects ISO dates, invalid N11 codes, short digits, and garbage text', () => {
    expect(normalizeToE164('2026-12-01')).toBeNull();
    expect(normalizeToE164('84109')).toBeNull();
    expect(normalizeToE164('911-555-1212')).toBeNull();
    expect(normalizeToE164('000-000-0000')).toBeNull();
    expect(normalizeToE164('Order #ABC-801-449-1451')).toBeNull();
  });

  it('extracts multiple valid phone numbers from Gmail/Roofr text without matching dates', () => {
    const sample =
      'Inspection scheduled 2026-12-01. Homeowner Chad: (801) 555-0142 or backup +1 435-417-6637. Invoice 84109-2211.';
    const matches = extractPhoneMatches(sample);
    expect(matches.map((m) => m.e164)).toEqual(['+18015550142', '+14354176637']);
    expect(extractFirstPhone('Call Chad at 801.555.0142 asap')).toBe('+18015550142');
  });
});

describe('2. Offscreen Document Lifecycle Lock (Race-Condition Safety)', () => {
  it('invokes chrome.offscreen.createDocument strictly ONCE under concurrent calls', async () => {
    const mock = createMockChromeEnv();
    const controller = createBackgroundController({ chromeApi: mock.chromeApi });

    const results = await Promise.all([
      controller.ensureOffscreenDocument(),
      controller.ensureOffscreenDocument(),
      controller.ensureOffscreenDocument(),
      controller.ensureOffscreenDocument(),
      controller.ensureOffscreenDocument(),
    ]);

    expect(mock.createDocumentMock).toHaveBeenCalledTimes(1);
    expect(mock.createDocumentMock).toHaveBeenCalledWith(
      expect.objectContaining({
        url: 'offscreen.html',
        reasons: ['AUDIO_PLAYBACK', 'USER_MEDIA'],
      })
    );
    expect(results.filter(Boolean)).toHaveLength(1);

    // Subsequent call after offscreen context exists should reuse without creating
    const secondResult = await controller.ensureOffscreenDocument();
    expect(secondResult).toBe(false);
    expect(mock.createDocumentMock).toHaveBeenCalledTimes(1);
  });

  it('releases concurrency lock cleanly after a transient failure so retry succeeds', async () => {
    const mock = createMockChromeEnv();
    let attempt = 0;
    mock.createDocumentMock.mockImplementation(async () => {
      attempt += 1;
      if (attempt === 1) {
        throw new Error('Transient MV3 creation failure');
      }
      mock.setHasOffscreen(true);
    });

    const controller = createBackgroundController({ chromeApi: mock.chromeApi });
    await expect(controller.ensureOffscreenDocument()).rejects.toThrow(
      'Transient MV3 creation failure'
    );
    await expect(controller.ensureOffscreenDocument()).resolves.toBe(true);
    expect(mock.createDocumentMock).toHaveBeenCalledTimes(2);
  });
});

describe('3. MV3 Message Routing, Incoming Call Auto-Open & Context Menus', () => {
  it('routes CLICK_TO_CALL from content script to Side Panel and Offscreen WebRTC engine with assigned DID guard', async () => {
    const mock = createMockChromeEnv();
    mock.storageMap.set(SESSION_STORAGE_KEY, {
      authToken: 'valid-firebase-jwt',
      apiBaseUrl: DEFAULT_API_BASE_URL,
      user: {
        ...DEMO_PROFILE,
        role: 'field_rep',
        assignedNumberIds: ['+18014491451'],
      },
      voiceToken: 'twilio-voice-jwt',
      presenceMode: 'ring_me',
      selectedCallerId: '+19999999999', // stale/unassigned DID must be overridden!
      demoMode: false,
    } satisfies ExtensionSession);

    const controller = createBackgroundController({ chromeApi: mock.chromeApi });
    const res = (await controller.handleMessage(
      {
        type: 'CLICK_TO_CALL',
        payload: { phone: '(801) 555-0142', contactName: 'Chad Evenhuis' },
      },
      { tab: { id: 77, windowId: 42, url: 'https://mail.google.com/mail/u/0/#inbox' } }
    )) as { ok: boolean; phoneE164?: string };

    expect(res.ok).toBe(true);
    expect(res.phoneE164).toBe('+18015550142');
    expect(mock.openPanelCalls).toEqual([{ tabId: 77 }]);
    expect(mock.createDocumentMock).toHaveBeenCalledTimes(1);

    const placeCallMsg = mock.sentMessages.find(
      (m) => (m as ExtensionMessage).type === 'OFFSCREEN_PLACE_CALL'
    ) as Extract<ExtensionMessage, { type: 'OFFSCREEN_PLACE_CALL' }>;
    expect(placeCallMsg).toBeDefined();
    expect(placeCallMsg.payload.to).toBe('+18015550142');
    expect(placeCallMsg.payload.from).toBe('+18014491451');
  });

  it('auto-opens Side Panel, fires rich desktop notification, and caches state on INCOMING_CALL', async () => {
    const mock = createMockChromeEnv();
    const controller = createBackgroundController({ chromeApi: mock.chromeApi });

    await controller.handleMessage({
      type: 'INCOMING_CALL',
      payload: {
        callSid: 'CA_LIVE_9901',
        callerPhone: '+18015550142',
        callerName: 'Chad Evenhuis',
        didE164: '+18398676637',
        aiSummary: 'Pre-1972 Salt Lake roof — wind damage quote follow-up',
        driveFolderUrl: 'https://drive.google.com/drive/folders/abc123',
      },
    });

    expect(mock.openPanelCalls).toEqual([{ windowId: 42 }]);
    expect(mock.notifications).toHaveLength(1);
    expect(mock.notifications[0].id).toBe(`${INCOMING_NOTIFICATION_PREFIX}CA_LIVE_9901`);
    expect(mock.notifications[0].options.title).toContain('Chad Evenhuis');
    expect(mock.notifications[0].options.message).toContain('Pre-1972 Salt Lake roof');
    expect(mock.badgeTexts).toContain('RING');

    // Side Panel reopening mid-call hydrates full cached live state
    const hydrated = (await controller.handleMessage({ type: 'GET_LIVE_STATE' })) as {
      ok: boolean;
      state: LiveExtensionState;
    };
    expect(hydrated.ok).toBe(true);
    expect(hydrated.state.activeCall?.callSid).toBe('CA_LIVE_9901');
    expect(hydrated.state.dossier?.driveFolderUrl).toBe(
      'https://drive.google.com/drive/folders/abc123'
    );
  });

  it('registers "Call / Text via RHIVE Phone" context menus and handles selection/link clicks', async () => {
    const mock = createMockChromeEnv();
    const controller = createBackgroundController({ chromeApi: mock.chromeApi });

    await controller.registerContextMenus();
    expect(mock.createdMenus.map((m) => m.id)).toEqual([
      CONTEXT_MENU_ROOT_ID,
      CONTEXT_MENU_CALL_ID,
      CONTEXT_MENU_SMS_ID,
      CONTEXT_MENU_HONEY_ID,
    ]);
    expect(mock.createdMenus[0].title).toBe('Call / Text via RHIVE Phone');

    const smsRes = await controller.handleContextMenuClick(
      {
        menuItemId: CONTEXT_MENU_SMS_ID,
        selectionText: 'Homeowner mobile: (435) 555-0178',
        pageUrl: 'https://app.roofr.com/jobs/123',
      },
      { id: 19, windowId: 42 }
    );
    expect(smsRes.ok).toBe(true);
    expect(smsRes.phoneE164).toBe('+14355550178');
    expect(controller.getLiveState().pendingIntent?.kind).toBe('sms');
  });

  it('destroys offscreen Twilio Device on SESSION_CLEAR sign-out', async () => {
    const mock = createMockChromeEnv();
    const controller = createBackgroundController({ chromeApi: mock.chromeApi });
    await controller.handleMessage({ type: 'SESSION_CLEAR' });
    expect(
      mock.sentMessages.some((m) => (m as ExtensionMessage).type === 'OFFSCREEN_DESTROY_DEVICE')
    ).toBe(true);
  });
});

describe('4. Presence Toggle State & Backend API Contracts (Zero-Tax + Fail-Closed Auth)', () => {
  it('cycles presence states deterministically and syncs PATCH /api/v2/me/presence', async () => {
    expect(cyclePresenceMode('ring_me')).toBe('honey_shield');
    expect(cyclePresenceMode('honey_shield')).toBe('dnd');
    expect(cyclePresenceMode('dnd')).toBe('ring_me');

    const mock = createMockChromeEnv();
    const fetchMock = vi.fn(async () =>
      new Response(JSON.stringify({ success: true, presenceMode: 'honey_shield' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    );

    const controller = createBackgroundController({
      chromeApi: mock.chromeApi,
      apiClientFactory: (session) =>
        new RhiveExtApiClient({
          baseUrl: session.apiBaseUrl,
          authToken: session.authToken,
          demoMode: false,
          fetchImpl: fetchMock as unknown as typeof fetch,
        }),
    });

    await controller.saveSession({
      authToken: 'live-jwt',
      user: { ...DEMO_PROFILE },
      voiceToken: 'voice-jwt',
      demoMode: false,
    });

    const res = (await controller.handleMessage({
      type: 'PRESENCE_SET',
      payload: { presenceMode: 'honey_shield' },
    })) as { ok: boolean; presenceMode?: string };

    expect(res.ok).toBe(true);
    expect(res.presenceMode).toBe('honey_shield');
    expect(fetchMock).toHaveBeenCalledWith(
      `${DEFAULT_API_BASE_URL}/api/v2/me/presence`,
      expect.objectContaining({
        method: 'PATCH',
        body: JSON.stringify({ presenceMode: 'honey_shield' }),
      })
    );
    expect(mock.badgeTexts).toContain('ROOF');
    expect((await controller.getSession()).presenceMode).toBe('honey_shield');
  });

  it('fails closed with ApiAuthError on 401/403 and uploads raw audio/* binary to /api/v2/recordings/upload', async () => {
    const forbiddenFetch = vi.fn(async () =>
      new Response(JSON.stringify({ success: false, error: 'Forbidden: invite required' }), {
        status: 403,
        headers: { 'Content-Type': 'application/json' },
      })
    );
    const authClient = new RhiveExtApiClient({
      baseUrl: DEFAULT_API_BASE_URL,
      authToken: 'bad-token',
      demoMode: false,
      fetchImpl: forbiddenFetch as unknown as typeof fetch,
    });
    await expect(authClient.getMe()).rejects.toThrow(ApiAuthError);

    // Verify GET /api/v2/me reads Wave 1 `voiceToken` and raw binary upload headers
    const uploadCalls: Array<{ url: string; init: RequestInit }> = [];
    const liveFetch = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      const urlStr = String(url);
      if (urlStr.endsWith('/api/v2/me')) {
        return new Response(
          JSON.stringify({
            success: true,
            uid: 'u-1',
            email: 'michael@rhiveconstruction.com',
            displayName: 'Michael',
            role: 'owner_admin',
            assignedNumberIds: ['+18398676637'],
            presenceMode: 'ring_me',
            twilioIdentity: 'client:u-1',
            voiceToken: 'eyJ-voice-token-from-v2',
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      uploadCalls.push({ url: urlStr, init: init || {} });
      return new Response(
        JSON.stringify({
          success: true,
          recordingDriveUrl: 'https://drive.google.com/file/d/rec123/view',
          twilioCostUsd: 0,
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    });

    const client = new RhiveExtApiClient({
      baseUrl: DEFAULT_API_BASE_URL,
      authToken: 'valid-jwt',
      demoMode: false,
      fetchImpl: liveFetch as unknown as typeof fetch,
    });

    const me = await client.getMe();
    expect(me.voiceToken).toBe('eyJ-voice-token-from-v2');

    const audioBlob = new Blob([new Uint8Array([1, 2, 3, 4])], { type: 'audio/webm;codecs=opus' });
    const uploadRes = await client.uploadZeroTaxRecording({
      blob: audioBlob,
      callSid: 'CA_ZERO_TAX_1',
      callerPhone: '+18015550142',
      didE164: '+18398676637',
      durationSec: 47.4,
      mimeType: 'audio/webm;codecs=opus',
    });

    expect(uploadRes.success).toBe(true);
    expect(uploadRes.twilioCostUsd).toBe(0);
    expect(uploadCalls).toHaveLength(1);
    expect(uploadCalls[0].init.body).toBe(audioBlob);
    const headers = uploadCalls[0].init.headers as Headers;
    expect(headers.get('Content-Type')).toBe('audio/webm');
    expect(headers.get('X-Call-Sid')).toBe('CA_ZERO_TAX_1');
    expect(headers.get('X-Caller-Phone')).toBe('+18015550142');
    expect(headers.get('X-Duration-Sec')).toBe('47');
    expect(headers.get('X-Recording-Source')).toBe('chrome_mv3_offscreen_dual_track');

    // Verify Co-Pilot WebSocket URL builder & zero-tax recorder defaults
    expect(buildCoPilotWsUrl(DEFAULT_API_BASE_URL, 'jwt-123')).toBe(
      'wss://rhive-voice-live-bridge-910835773728.us-central1.run.app/ws/copilot?token=jwt-123'
    );
    const recorder = new ZeroTaxOffscreenRecorder();
    expect(recorder.getStatus().twilioRecordingFeeUsd).toBe(0);
    expect(recorder.getStatus().twilioMediaStreamFeeUsd).toBe(0);
  });
});

describe('5. Shadow DOM Click-to-Call & Side Panel React UI', () => {
  it('scans DOM phone numbers, intercepts tel: clicks, and renders isolated Shadow DOM hover pill', () => {
    document.body.innerHTML = `
      <div>
        <p id="gmail-thread">Reach Chad at (801) 555-0142 regarding roof bid.</p>
        <input value="(801) 555-0199" />
        <a id="tel-link" href="tel:+1-435-417-6637">Park City Office</a>
      </div>
    `;

    const actions: Array<{ action: ClickToCallAction; phone: string }> = [];
    const dispatcher = {
      send(action: ClickToCallAction, phone: string) {
        actions.push({ action, phone });
      },
    };

    const count = scanRootForPhones(document.body);
    expect(count).toBe(2);
    expect(document.querySelector('span[data-rhive-phone="+18015550142"]')).not.toBeNull();
    // Inputs must never be mutated
    expect(document.querySelector('input')?.value).toBe('(801) 555-0199');

    const pill = createShadowPillController(dispatcher, document);
    expect(pill.host.shadowRoot).not.toBeNull();
    const detach = attachTelClickInterceptor(dispatcher, pill, document);

    const hitSpan = document.querySelector<HTMLElement>('span[data-rhive-phone="+18015550142"]')!;
    pill.showForElement(hitSpan, '+18015550142');
    const honeyBtn = pill.shadowRoot.querySelector<HTMLButtonElement>(
      'button[data-action="dispatch_honey"]'
    )!;
    honeyBtn.click();

    const telAnchor = document.getElementById('tel-link')!;
    telAnchor.click();

    expect(actions).toEqual([
      { action: 'dispatch_honey', phone: '+18015550142' },
      { action: 'call', phone: '+14354176637' },
    ]);

    detach();
    pill.destroy();
  });

  it('renders Side Panel role badge, 1-tap Honey Shield toggle, scoped DID picker, Live Co-Pilot, and Guarded Autopilot queue', async () => {
    const sentMessages: ExtensionMessage[] = [];
    const mockBridge: ExtensionBridge = {
      isChromeRuntime: () => false,
      send: vi.fn(async (msg) => {
        sentMessages.push(msg);
        return { ok: true };
      }) as ExtensionBridge['send'],
      subscribe: () => () => {},
    };

    const demoSession: ExtensionSession = {
      authToken: null,
      apiBaseUrl: DEFAULT_API_BASE_URL,
      user: { ...DEMO_PROFILE },
      voiceToken: null,
      presenceMode: 'ring_me',
      selectedCallerId: '+18398676637',
      demoMode: true,
    };

    const liveState: LiveExtensionState = {
      deviceState: 'demo',
      deviceError: null,
      activeCall: {
        callSid: 'CA_UI_100',
        direction: 'inbound',
        status: 'in_progress',
        callerPhone: '+18015550142',
        callerName: 'Chad Evenhuis',
        didE164: '+18398676637',
        startedAtMs: Date.now() - 12_000,
        answeredAtMs: Date.now() - 10_000,
        muted: false,
        onHold: false,
        driveFolderUrl: 'https://drive.google.com/drive/folders/project123',
      },
      dossier: {
        callerPhone: '+18015550142',
        name: 'Chad Evenhuis',
        driveFolderUrl: 'https://drive.google.com/drive/folders/project123',
        discProfile: 'High-D',
      },
      transcripts: [
        {
          id: 'tr-1',
          speaker: 'caller',
          text: 'Can RHIVE negotiate directly with my insurance adjuster?',
          timestamp: '2:14 PM',
        },
      ],
      hints: [
        {
          id: 'h-1',
          category: 'Utah UPPA',
          title: 'Never negotiate insurance claims (UPPA)',
          guidance: 'Document damage photos; homeowner talks directly to insurer.',
          severity: 'critical',
          timestamp: '2:14 PM',
        },
      ],
      recorder: { ...INITIAL_RECORDER_STATUS, isRecording: true, coPilotStreaming: true },
      pendingIntent: null,
    };

    render(
      createElement(App, {
        bridge: mockBridge,
        initialSession: demoSession,
        initialLiveState: liveState,
      })
    );

    // Role badge & active call Co-Pilot card
    expect(screen.getByTestId('role-badge')).toHaveTextContent('OWNER ADMIN');
    expect(screen.getByTestId('active-call-card')).toHaveTextContent('Chad Evenhuis');
    expect(screen.getByText('Never negotiate insurance claims (UPPA)')).toBeInTheDocument();
    expect(screen.getByText('Drive Project').closest('a')).toHaveAttribute(
      'href',
      'https://drive.google.com/drive/folders/project123'
    );

    // Caller ID dropdown strictly scoped to assignedNumberIds (3 DIDs)
    const callerIdSelect = screen.getByTestId('caller-id-select') as HTMLSelectElement;
    expect(callerIdSelect.options).toHaveLength(3);

    // 1-Tap On Roof / Honey Shield presence toggle
    fireEvent.click(screen.getByTestId('presence-btn-honey_shield'));
    await waitFor(() => {
      expect(screen.getByTestId('presence-btn-honey_shield')).toHaveAttribute(
        'aria-checked',
        'true'
      );
    });

    // Switch to Approvals tab and test 1-tap Approve & Send
    fireEvent.click(screen.getByRole('button', { name: /Approvals/i }));
    await waitFor(() => {
      expect(screen.getByTestId('approval-card-appr-demo-1')).toBeInTheDocument();
    });
    fireEvent.click(screen.getByTestId('approve-btn-appr-demo-1'));
    await waitFor(() => {
      expect(screen.queryByTestId('approval-card-appr-demo-1')).not.toBeInTheDocument();
    });
  });

  it('preserves active offscreen Twilio Device across Caller ID & token refresh and mixes dual-track zero-tax audio', async () => {
    const updateToken = vi.fn();
    const destroy = vi.fn();
    const register = vi.fn(async () => {});
    const listeners = new Map<string, (...args: unknown[]) => void>();

    const fakeDevice = {
      on: vi.fn((event: string, cb: (...args: unknown[]) => void) => {
        listeners.set(event, cb);
      }),
      register,
      updateToken,
      destroy,
    };

    const emitted: ExtensionMessage[] = [];
    const engine = new OffscreenVoiceEngine({
      emitEvent: (msg) => emitted.push(msg),
      deviceFactory: () => fakeDevice as unknown as import('@twilio/voice-sdk').Device,
    });

    await engine.initDevice({
      voiceToken: 'token-v1',
      authToken: 'jwt-1',
      apiBaseUrl: DEFAULT_API_BASE_URL,
      userUid: 'uid-1',
      defaultCallerId: '+18398676637',
      presenceMode: 'ring_me',
      demoMode: false,
    });
    expect(register).toHaveBeenCalledTimes(1);

    // Caller ID switch + token refresh must NEVER destroy active Device
    await engine.initDevice({
      voiceToken: 'token-v2',
      authToken: 'jwt-1',
      apiBaseUrl: DEFAULT_API_BASE_URL,
      userUid: 'uid-1',
      defaultCallerId: '+18014491451',
      presenceMode: 'ring_me',
      demoMode: false,
    });
    expect(destroy).not.toHaveBeenCalled();
    expect(updateToken).toHaveBeenCalledWith('token-v2');

    // Dual-track Web Audio mixing check
    const connectSpy = vi.fn();
    const closeSpy = vi.fn(async () => {});
    const origAudioCtx = (globalThis as Record<string, unknown>).AudioContext;
    const origMediaRecorder = (globalThis as Record<string, unknown>).MediaRecorder;

    class MockAudioContext {
      createMediaStreamDestination() {
        return { stream: {} as MediaStream };
      }
      createMediaStreamSource() {
        return { connect: connectSpy };
      }
      close = closeSpy;
    }

    class MockMediaRecorder {
      static isTypeSupported = () => true;
      state = 'inactive';
      ondataavailable: ((evt: { data: Blob }) => void) | null = null;
      private stopHandlers: Array<() => void> = [];
      start() {
        this.state = 'recording';
        this.ondataavailable?.({ data: new Blob([new Uint8Array([9, 8, 7])], { type: 'audio/webm' }) });
      }
      addEventListener(evt: string, cb: () => void) {
        if (evt === 'stop') this.stopHandlers.push(cb);
      }
      removeEventListener() {}
      stop() {
        this.state = 'inactive';
        for (const cb of this.stopHandlers) cb();
      }
    }

    (globalThis as Record<string, unknown>).AudioContext = MockAudioContext;
    (globalThis as Record<string, unknown>).MediaRecorder = MockMediaRecorder;
    try {
      const recorder = new ZeroTaxOffscreenRecorder();
      const status = recorder.start({
        callSid: 'CA_DUAL_1',
        callerPhone: '+18015550142',
        didE164: '+18398676637',
        assignedUid: 'uid-1',
        apiBaseUrl: DEFAULT_API_BASE_URL,
        authToken: null,
        demoMode: true,
        localStream: {} as MediaStream,
        remoteStream: {} as MediaStream,
        enableCoPilotWs: false,
      });
      expect(status.dualTrackMixed).toBe(true);
      expect(status.isRecording).toBe(true);
      expect(status.chunksCaptured).toBe(1);
      expect(connectSpy).toHaveBeenCalledTimes(2);

      const uploadRes = await recorder.stopAndUpload();
      expect(uploadRes?.success).toBe(true);
      expect(uploadRes?.twilioCostUsd).toBe(0);
      expect(closeSpy).toHaveBeenCalledTimes(1);
    } finally {
      (globalThis as Record<string, unknown>).AudioContext = origAudioCtx;
      (globalThis as Record<string, unknown>).MediaRecorder = origMediaRecorder;
      engine.destroy();
    }
  });

  it('parses exact copilotStreamBridge.js /ws/copilot wire frames (caller_dossier, transcript.line, copilot_hint)', async () => {
    // 1. Direct wire-frame parser coverage
    const bulletsOnlyHint = parseCoPilotMessage(
      JSON.stringify({
        event: 'copilot_hint',
        callSid: 'CA_WIRE_1',
        silentOnly: true,
        hint: {
          id: 'hint-pricing',
          category: 'pricing_pushback',
          title: 'Pricing Pushback',
          coachingBullets: ['Anchor on commercial-grade Duration', 'Highlight 130 MPH SureNail'],
          severity: 'medium',
          triggeredAt: '2026-12-01T21:20:00.000Z',
        },
      })
    );
    expect(bulletsOnlyHint).toEqual({
      kind: 'copilot_hint',
      hint: {
        id: 'hint-pricing',
        category: 'pricing_pushback',
        title: 'Pricing Pushback',
        guidance: 'Anchor on commercial-grade Duration • Highlight 130 MPH SureNail',
        severity: 'warning',
        timestamp: '2026-12-01T21:20:00.000Z',
      },
    });

    // 2. End-to-end WebSocket onmessage delivery through ZeroTaxOffscreenRecorder
    const origWs = (globalThis as Record<string, unknown>).WebSocket;
    let activeWs: MockWebSocket | null = null;
    class MockWebSocket {
      static OPEN = 1;
      readyState = 1;
      onopen: (() => void) | null = null;
      onmessage: ((evt: { data: string }) => void) | null = null;
      onclose: (() => void) | null = null;
      onerror: (() => void) | null = null;
      sent: unknown[] = [];
      constructor(public url: string) {
        activeWs = this;
      }
      send(data: unknown) {
        this.sent.push(data);
      }
      close() {
        this.readyState = 3;
      }
    }
    (globalThis as Record<string, unknown>).WebSocket = MockWebSocket;

    try {
      const receivedDossiers: unknown[] = [];
      const receivedTurns: unknown[] = [];
      const receivedHints: unknown[] = [];

      const recorder = new ZeroTaxOffscreenRecorder();
      recorder.start({
        callSid: 'CA_WIRE_LIVE',
        callerPhone: '+18015550142',
        didE164: '+18398676637',
        assignedUid: 'uid-michael',
        apiBaseUrl: DEFAULT_API_BASE_URL,
        authToken: 'firebase-jwt-live',
        demoMode: false,
        enableCoPilotWs: true,
        onDossier: (d) => receivedDossiers.push(d),
        onTranscript: (t) => receivedTurns.push(t),
        onHint: (h) => receivedHints.push(h),
      });

      expect(activeWs).not.toBeNull();
      activeWs!.onopen?.();

      // Exact caller_dossier frame from src/voice/copilotStreamBridge.js
      activeWs!.onmessage?.({
        data: JSON.stringify({
          type: 'caller_dossier',
          event: 'caller_dossier',
          callSid: 'CA_WIRE_LIVE',
          callerPhone: '+18015550142',
          dossier: {
            phone: '+18015550142',
            name: 'Chad Evenhuis',
            isVip: true,
            whisperSummary: 'Repeat Wasatch Front referral client',
            driveFolderUrl: 'https://drive.google.com/drive/folders/chad-123',
            pastCallsCount: 4,
            discProfile: 'D',
            discHint: 'D — Direct · Bottom-Line',
            wasatchFrontAddress: '1942 E Sunnyside Ave, Salt Lake City, UT',
            stormNotes: ['Pre-1972 build (1964)', 'Active wind claim'],
          },
        }),
      });

      // Exact transcript frame with nested `line` object
      activeWs!.onmessage?.({
        data: JSON.stringify({
          type: 'transcript',
          event: 'transcript',
          callSid: 'CA_WIRE_LIVE',
          line: {
            id: 'turn-101',
            speaker: 'caller',
            track: 'caller',
            text: 'Can you negotiate directly with my State Farm adjuster?',
            timestamp: '2026-12-01T21:21:00.000Z',
          },
        }),
      });

      // Exact copilot_hint frame with `script`, `coachingBullets`, `severity: 'high'`, `triggeredAt`
      activeWs!.onmessage?.({
        data: JSON.stringify({
          type: 'copilot_hint',
          event: 'copilot_hint',
          callSid: 'CA_WIRE_LIVE',
          silentOnly: true,
          neverSpeakAloud: true,
          hint: {
            id: 'hint-uppa-1',
            category: 'utah_uppa_compliance',
            title: 'Utah UPPA Compliance Guardrail',
            script:
              'Under Utah UPPA guidelines, we provide an objective scope-of-work report that you share directly with your adjuster.',
            coachingBullets: ['UTAH UPPA LAW (I-09): Never negotiate claims.'],
            severity: 'high',
            triggeredAt: '2026-12-01T21:21:02.000Z',
          },
        }),
      });

      expect(receivedDossiers).toEqual([
        {
          callerPhone: '+18015550142',
          name: 'Chad Evenhuis',
          driveFolderUrl: 'https://drive.google.com/drive/folders/chad-123',
          pastCallsCount: 4,
          discProfile: 'D — Direct · Bottom-Line',
          address: '1942 E Sunnyside Ave, Salt Lake City, UT',
          stormNotes: 'Pre-1972 build (1964) • Active wind claim',
          aiSummary: 'Repeat Wasatch Front referral client',
          vip: true,
        },
      ]);

      expect(receivedTurns).toEqual([
        {
          id: 'turn-101',
          speaker: 'caller',
          text: 'Can you negotiate directly with my State Farm adjuster?',
          timestamp: '2026-12-01T21:21:00.000Z',
        },
      ]);

      expect(receivedHints).toEqual([
        {
          id: 'hint-uppa-1',
          category: 'utah_uppa_compliance',
          title: 'Utah UPPA Compliance Guardrail',
          guidance:
            'Under Utah UPPA guidelines, we provide an objective scope-of-work report that you share directly with your adjuster.',
          severity: 'critical',
          timestamp: '2026-12-01T21:21:02.000Z',
        },
      ]);

      await recorder.stopAndUpload();
    } finally {
      (globalThis as Record<string, unknown>).WebSocket = origWs;
    }
  });
});
