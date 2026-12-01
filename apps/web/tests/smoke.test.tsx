import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { App } from '../src/App';
import { ApiAuthError, RhiveApiClient, apiClient } from '../src/api/client';
import { MOCK_SWARM_STATUS, RHIVE_INVITES, RHIVE_NUMBERS, RHIVE_TEAM_USERS } from '../src/api/mockData';
import { AuthProvider, canRoleAccessView, getAllowedViewsForRole } from '../src/auth/AuthContext';
import { ZeroTaxDualTrackRecorder } from '../src/voice/zeroTaxRecorder';
import { AiSwarmPortingView } from '../src/views/AiSwarmPortingView';
import { AdminTeamView } from '../src/views/AdminTeamView';

const OWNER_ADMIN = RHIVE_TEAM_USERS[0];
const OFFICE_DISPATCHER = RHIVE_TEAM_USERS[1];
const FIELD_REP = RHIVE_TEAM_USERS[2];

describe('RHIVE Sovereign Telephony OS — Phase 2 Web Command Center', () => {
  it('enforces strict 3-tier RBAC view permissions across roles', () => {
    expect(getAllowedViewsForRole('owner_admin')).toEqual(['inbox', 'copilot', 'swarm', 'admin']);
    expect(getAllowedViewsForRole('office_dispatcher')).toEqual(['inbox', 'copilot']);
    expect(getAllowedViewsForRole('field_rep')).toEqual(['inbox', 'copilot']);

    expect(canRoleAccessView('owner_admin', 'swarm')).toBe(true);
    expect(canRoleAccessView('owner_admin', 'admin')).toBe(true);
    expect(canRoleAccessView('office_dispatcher', 'swarm')).toBe(false);
    expect(canRoleAccessView('office_dispatcher', 'admin')).toBe(false);
    expect(canRoleAccessView('field_rep', 'swarm')).toBe(false);
    expect(canRoleAccessView('field_rep', 'admin')).toBe(false);
  });

  it('renders all 4 views for owner_admin including Swarm, Cost Shield, Porting Canary, 18 Invariants, and 7 DIDs', async () => {
    apiClient.configure({ forceMock: true });
    render(<App initialUser={OWNER_ADMIN} />);

    // View 1: Inbox & Dialer + Guarded Autopilot + On Roof / Honey Shield toggle
    expect(screen.getByTestId('nav-inbox')).toBeInTheDocument();
    expect(screen.getByTestId('nav-copilot')).toBeInTheDocument();
    expect(screen.getByTestId('nav-swarm')).toBeInTheDocument();
    expect(screen.getByTestId('nav-admin')).toBeInTheDocument();
    expect(screen.getByTestId('guarded-autopilot-banner')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /On Roof · Honey Shield/i })).toBeInTheDocument();

    // Switch to View 2: Live Co-Pilot + verify global active call survives tab switches
    fireEvent.click(screen.getByTestId('nav-copilot'));
    expect(screen.getByText(/Live Co-Pilot Cockpit/i)).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('launch-demo-call-btn'));
    expect(screen.getByTestId('global-active-call-pill')).toBeInTheDocument();
    expect(screen.getByTestId('hand-to-honey-btn')).toBeInTheDocument();

    // Switch to View 3: AI Swarm & Porting — active call pill MUST still persist!
    fireEvent.click(screen.getByTestId('nav-swarm'));
    expect(screen.getByTestId('global-active-call-pill')).toBeInTheDocument();
    expect(screen.getByTestId('zero-tax-shield-badge')).toBeInTheDocument();
    expect(screen.getByText('PortMaster')).toBeInTheDocument();
    expect(screen.getByText('CostGuard')).toBeInTheDocument();
    expect(screen.getByText('TechRadar')).toBeInTheDocument();
    expect(screen.getByText('AquaHarvester')).toBeInTheDocument();
    expect(screen.getByText('GoldfishRedTeam')).toBeInTheDocument();
    expect(screen.getAllByText('+17438876637').length).toBeGreaterThanOrEqual(2);
    expect(
      screen.getByRole('heading', { name: /AQUA 18-Invariant Scorecard/i })
    ).toBeInTheDocument();

    // Switch to View 4: Admin & Team — verify all 7 RHIVE DIDs + invite form
    fireEvent.click(screen.getByTestId('nav-admin'));
    expect(screen.getByText(/RHIVE 7-DID Routing Policies/i)).toBeInTheDocument();
    for (const num of RHIVE_NUMBERS) {
      expect(screen.getAllByText(num.e164).length).toBeGreaterThan(0);
    }

    // Approve top draft via Guarded Autopilot
    fireEvent.click(screen.getByTestId('nav-inbox'));
    fireEvent.click(screen.getByTestId('approve-send-btn'));
    await waitFor(() => {
      expect(screen.getByText(/Guarded Autopilot draft approved/i)).toBeInTheDocument();
    });
  });

  it('supports keyboard-first shortcuts (C dial, M mute, A approve) and 1-tap presence toggle', async () => {
    apiClient.configure({ forceMock: true });
    render(<App initialUser={OWNER_ADMIN} />);

    // Wait for initial data hydration
    await waitFor(() => {
      expect(screen.getByTestId('guarded-autopilot-banner')).toBeInTheDocument();
    });

    // 1-tap On Roof / Honey Shield presence toggle
    const honeyShieldBtn = screen.getByRole('button', { name: /On Roof · Honey Shield/i });
    fireEvent.click(honeyShieldBtn);
    await waitFor(() => {
      expect(honeyShieldBtn).toHaveAttribute('aria-pressed', 'true');
    });

    // Keyboard 'C' focuses dialer input
    fireEvent.keyDown(window, { key: 'c' });
    await waitFor(() => {
      expect(screen.getByText(/Shortcut \[C\] · Dialer focused/i)).toBeInTheDocument();
    });

    // Start a call, then press 'M' to toggle mute
    fireEvent.click(screen.getByTestId('nav-copilot'));
    fireEvent.click(screen.getByTestId('launch-demo-call-btn'));
    fireEvent.keyDown(window, { key: 'm' });
    await waitFor(() => {
      expect(screen.getByText(/Shortcut \[M\] · Toggled microphone mute/i)).toBeInTheDocument();
    });

    // Press 'A' to approve top Guarded Autopilot draft
    fireEvent.keyDown(window, { key: 'a' });
    await waitFor(() => {
      expect(screen.getByText(/Guarded Autopilot draft approved/i)).toBeInTheDocument();
    });
  });

  it('hides Swarm and Admin views for office_dispatcher and field_rep and blocks direct mounts', () => {
    apiClient.configure({ forceMock: true });
    const { unmount } = render(<App initialUser={OFFICE_DISPATCHER} />);
    expect(screen.getByTestId('nav-inbox')).toBeInTheDocument();
    expect(screen.getByTestId('nav-copilot')).toBeInTheDocument();
    expect(screen.queryByTestId('nav-swarm')).not.toBeInTheDocument();
    expect(screen.queryByTestId('nav-admin')).not.toBeInTheDocument();
    unmount();

    const { unmount: unmountField } = render(<App initialUser={FIELD_REP} />);
    expect(screen.queryByTestId('nav-swarm')).not.toBeInTheDocument();
    expect(screen.queryByTestId('nav-admin')).not.toBeInTheDocument();
    unmountField();

    // Direct mount defense-in-depth RBAC guard
    render(
      <AuthProvider initialUser={FIELD_REP}>
        <AiSwarmPortingView swarm={MOCK_SWARM_STATUS} onRefreshSwarm={async () => {}} />
        <AdminTeamView
          users={RHIVE_TEAM_USERS}
          invites={RHIVE_INVITES}
          numbers={RHIVE_NUMBERS}
          onRefreshAdminData={async () => {}}
        />
      </AuthProvider>
    );
    expect(screen.getByTestId('rbac-denied-swarm')).toBeInTheDocument();
    expect(screen.getByTestId('rbac-denied-admin')).toBeInTheDocument();
  });

  it('mixes local + remote streams via ZeroTaxDualTrackRecorder, streams /ws/copilot, and uploads $0.00/min blob', async () => {
    const connectSpy = vi.fn();
    const closeCtxSpy = vi.fn();
    const wsSendSpy = vi.fn();
    const wsCloseSpy = vi.fn();

    class FakeAudioContext {
      createMediaStreamDestination() {
        return { stream: { id: 'mixed-dest-stream' } as unknown as MediaStream };
      }
      createMediaStreamSource() {
        return { connect: connectSpy };
      }
      close = closeCtxSpy;
    }

    class FakeMediaRecorder {
      static isTypeSupported = () => true;
      state: RecordingState = 'inactive';
      ondataavailable: ((ev: BlobEvent) => void) | null = null;
      onstop: (() => void) | null = null;
      start() {
        this.state = 'recording';
        const chunk = new Blob(['dual-track-opus-frame'], { type: 'audio/webm;codecs=opus' });
        this.ondataavailable?.({ data: chunk } as BlobEvent);
      }
      stop() {
        this.state = 'inactive';
        this.onstop?.();
      }
    }

    class FakeWebSocket {
      static OPEN = 1;
      readyState = 1;
      onopen: (() => void) | null = null;
      onmessage: ((ev: MessageEvent) => void) | null = null;
      onerror: (() => void) | null = null;
      onclose: (() => void) | null = null;
      constructor(public url: string) {
        queueMicrotask(() => this.onopen?.());
      }
      send = wsSendSpy;
      close = wsCloseSpy;
    }

    vi.stubGlobal('AudioContext', FakeAudioContext);
    vi.stubGlobal('MediaRecorder', FakeMediaRecorder);
    vi.stubGlobal('WebSocket', FakeWebSocket);

    const uploadSpy = vi.fn(async (params) => ({
      ok: true,
      callSid: params.callSid,
      recordingDriveUrl: 'https://drive.google.com/file/d/zero-tax-proof/view',
      bytesUploaded: params.blob.size,
      durationSec: params.durationSec,
      twilioRecordingCostUsd: 0 as const,
    }));

    const recorder = new ZeroTaxDualTrackRecorder();
    const status = recorder.start({
      callSid: 'CA_ZERO_TAX_TEST',
      callerPhone: '+18015554821',
      didE164: '+18398676637',
      localStream: { id: 'local-mic' } as unknown as MediaStream,
      remoteStream: { id: 'remote-webrtc' } as unknown as MediaStream,
      enableCoPilotWs: true,
      coPilotWsUrl: 'ws://localhost:8080/ws/copilot',
      uploadFn: uploadSpy,
    });

    expect(status.isRecording).toBe(true);
    expect(status.dualTrackMixed).toBe(true);
    expect(status.twilioRecordingCostUsd).toBe(0);
    expect(status.twilioMediaStreamCostUsd).toBe(0);
    expect(connectSpy).toHaveBeenCalledTimes(2);
    expect(wsSendSpy).toHaveBeenCalled();

    const uploaded = await recorder.stopAndUpload();
    expect(uploadSpy).toHaveBeenCalledTimes(1);
    expect(uploaded?.ok).toBe(true);
    expect(uploaded?.twilioRecordingCostUsd).toBe(0);
    expect(uploaded?.bytesUploaded).toBeGreaterThan(0);
    expect(closeCtxSpy).toHaveBeenCalledTimes(1);
    expect(wsCloseSpy).toHaveBeenCalledTimes(1);

    vi.unstubAllGlobals();
  });

  it('supports typed offline API fallback for /api/v2/* routes', async () => {
    apiClient.configure({ forceMock: true });

    const me = await apiClient.getMe('michael@rhiveconstruction.com');
    expect(me.role).toBe('owner_admin');
    expect(me.assignedNumberIds).toHaveLength(7);

    const invite = await apiClient.createInvite({
      email: 'newrep.personal@gmail.com',
      role: 'field_rep',
      assignedNumberIds: ['+18398676637'],
      invitedBy: 'michael@rhiveconstruction.com',
    });
    expect(invite.isPersonalEmail).toBe(true);
    expect(invite.role).toBe('field_rep');

    const updatedDid = await apiClient.updateNumber('+17438876637', {
      routingPolicy: 'honey_first',
      failoverCellE164: '+18019284434',
    });
    expect(updatedDid.routingPolicy).toBe('honey_first');

    const swarm = await apiClient.getSwarmStatus();
    expect(swarm.invariants).toHaveLength(18);
    expect(swarm.cost.twilioRecordingCostUsd).toBe(0);
    expect(swarm.cost.twilioStorageCostUsd).toBe(0);
  });

  it('fails closed with ApiAuthError on 401/403 backend responses (never falls back to mock owner_admin)', async () => {
    const liveClient = new RhiveApiClient({
      baseUrl: 'https://api.rhive.test',
      forceMock: false,
      getAuthToken: async () => 'expired-or-unauthorized-token',
    });

    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ error: 'Forbidden: requires owner_admin role' }), {
          status: 403,
          headers: { 'Content-Type': 'application/json' },
        })
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ error: 'Firebase ID token has expired.' }), {
          status: 401,
          headers: { 'Content-Type': 'application/json' },
        })
      )
      .mockResolvedValueOnce(
        new Response('Forbidden plain text', {
          status: 403,
          headers: { 'Content-Type': 'text/plain' },
        })
      );

    vi.stubGlobal('fetch', fetchMock);

    await expect(liveClient.getMe('outsider@evil.test')).rejects.toThrow(ApiAuthError);
    await expect(liveClient.listUsers()).rejects.toThrow('Firebase ID token has expired.');
    await expect(liveClient.listInvites()).rejects.toThrow(ApiAuthError);

    vi.unstubAllGlobals();
  });

  it('aligns with live /api/v2/* contracts (voiceToken, raw binary recordings upload headers, emailKey invite revoke) and preserves active call on Caller ID change', async () => {
    const liveClient = new RhiveApiClient({
      baseUrl: 'https://api.rhive.test',
      forceMock: false,
      getAuthToken: async () => 'valid-firebase-id-token',
    });

    const capturedCalls: Array<{ url: string; init?: RequestInit }> = [];
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      capturedCalls.push({ url, init });

      if (url.endsWith('/api/v2/me')) {
        return new Response(
          JSON.stringify({
            profile: OWNER_ADMIN,
            role: 'owner_admin',
            assignedNumberIds: OWNER_ADMIN.assignedNumberIds,
            presenceMode: 'ring_me',
            twilioIdentity: 'client:uid-michael-robinson',
            voiceToken: 'eyJ.twilio.voice.jwt',
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }

      if (url.endsWith('/api/v2/recordings/upload')) {
        return new Response(
          JSON.stringify({
            ok: true,
            callSid: 'CA_RAW_BINARY',
            recordingDriveUrl: 'https://drive.google.com/file/d/raw-bin/view',
            bytesUploaded: 14,
            durationSec: 42,
            twilioRecordingCostUsd: 0,
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }

      return new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    });

    vi.stubGlobal('fetch', fetchMock);

    // 1. GET /api/v2/me accepts `voiceToken`
    const me = await liveClient.getMe('michael@rhiveconstruction.com');
    expect(me.voiceToken).toBe('eyJ.twilio.voice.jwt');
    expect(me.twilioToken).toBe('eyJ.twilio.voice.jwt');

    // 2. POST /api/v2/recordings/upload sends raw audio Blob + X-* headers (NOT multipart/form-data)
    const audioBlob = new Blob(['opus-audio-bin'], { type: 'audio/webm;codecs=opus' });
    const uploaded = await liveClient.uploadZeroTaxRecording({
      blob: audioBlob,
      callSid: 'CA_RAW_BINARY',
      callerPhone: '+18015554821',
      didE164: '+18398676637',
      durationSec: 42,
      mimeType: 'audio/webm;codecs=opus',
    });
    expect(uploaded.ok).toBe(true);
    const uploadReq = capturedCalls.find((c) => c.url.endsWith('/api/v2/recordings/upload'));
    expect(uploadReq?.init?.body).toBeInstanceOf(Blob);
    expect(uploadReq?.init?.body).not.toBeInstanceOf(FormData);
    const uploadHeaders = new Headers(uploadReq?.init?.headers);
    expect(uploadHeaders.get('Content-Type')).toBe('audio/webm;codecs=opus');
    expect(uploadHeaders.get('X-Call-Sid')).toBe('CA_RAW_BINARY');
    expect(uploadHeaders.get('X-Caller-Phone')).toBe('+18015554821');
    expect(uploadHeaders.get('X-Duration-Sec')).toBe('42');
    expect(uploadHeaders.get('X-Recording-Source')).toBe('chrome_web_dual_track');

    vi.unstubAllGlobals();

    // 3. AdminTeamView revokes invite by `inv.email` (not `inv.id`)
    const revokeSpy = vi.spyOn(apiClient, 'revokeInvite').mockResolvedValue({ ok: true });
    render(
      <AuthProvider initialUser={OWNER_ADMIN}>
        <AdminTeamView
          users={RHIVE_TEAM_USERS}
          invites={RHIVE_INVITES}
          numbers={RHIVE_NUMBERS}
          onRefreshAdminData={async () => {}}
        />
      </AuthProvider>
    );
    fireEvent.click(screen.getByRole('button', { name: /Revoke invite for jared.estimator@gmail.com/i }));
    await waitFor(() => {
      expect(revokeSpy).toHaveBeenCalledWith('jared.estimator@gmail.com');
    });
    revokeSpy.mockRestore();

    // 4. Changing Caller ID while an active call is in progress preserves the call
    apiClient.configure({ forceMock: true });
    const { unmount } = render(<App initialUser={OWNER_ADMIN} />);
    fireEvent.click(screen.getByTestId('nav-copilot'));
    fireEvent.click(screen.getByTestId('launch-demo-call-btn'));
    expect(screen.getByTestId('global-active-call-pill')).toBeInTheDocument();

    fireEvent.click(screen.getByTestId('nav-inbox'));
    const callerIdSelect = screen.getByLabelText(/Outbound Caller ID/i);
    fireEvent.change(callerIdSelect, { target: { value: '+17438876637' } });
    expect(screen.getByTestId('global-active-call-pill')).toBeInTheDocument();
    unmount();
  });
});
