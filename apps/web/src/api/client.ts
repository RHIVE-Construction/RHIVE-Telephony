import {
  MOCK_APPROVALS,
  MOCK_SWARM_STATUS,
  MOCK_THREADS,
  RHIVE_INVITES,
  RHIVE_NUMBERS,
  RHIVE_TEAM_USERS,
} from './mockData';
import type {
  ApprovalItem,
  ContactThread,
  MeResponse,
  PortingWaveItem,
  PresenceMode,
  RecordingUploadResult,
  RoutingPolicy,
  SwarmStatusResponse,
  TelephonyNumber,
  UserInvite,
  UserProfile,
  UserRole,
} from '../types/telephony';

export type TokenProvider = () => Promise<string | null>;

export class ApiAuthError extends Error {
  readonly status: 401 | 403;

  constructor(message: string, status: 401 | 403) {
    super(message);
    this.name = 'ApiAuthError';
    this.status = status;
  }
}

export interface ApiClientConfig {
  baseUrl?: string;
  getAuthToken?: TokenProvider;
  forceMock?: boolean;
}

class RhiveApiClient {
  private baseUrl: string;
  private getAuthToken: TokenProvider;
  private forceMock: boolean;
  private usingMockFallback = false;

  // In-memory mock state so offline previews remain fully interactive
  private mockUsers: UserProfile[] = structuredClone(RHIVE_TEAM_USERS);
  private mockInvites: UserInvite[] = structuredClone(RHIVE_INVITES);
  private mockNumbers: TelephonyNumber[] = structuredClone(RHIVE_NUMBERS);
  private mockApprovals: ApprovalItem[] = structuredClone(MOCK_APPROVALS);
  private mockThreads: ContactThread[] = structuredClone(MOCK_THREADS);
  private mockSwarm: SwarmStatusResponse = structuredClone(MOCK_SWARM_STATUS);

  constructor(config: ApiClientConfig = {}) {
    this.baseUrl = (config.baseUrl ?? import.meta.env.VITE_API_BASE_URL ?? '').replace(/\/$/, '');
    this.getAuthToken = config.getAuthToken ?? (async () => null);
    this.forceMock = Boolean(config.forceMock);
  }

  configure(config: Partial<ApiClientConfig>): void {
    if (config.baseUrl !== undefined) {
      this.baseUrl = config.baseUrl.replace(/\/$/, '');
    }
    if (config.getAuthToken) {
      this.getAuthToken = config.getAuthToken;
    }
    if (config.forceMock !== undefined) {
      this.forceMock = config.forceMock;
    }
  }

  isOfflinePreview(): boolean {
    return this.forceMock || this.usingMockFallback;
  }

  resetMockState(): void {
    this.mockUsers = structuredClone(RHIVE_TEAM_USERS);
    this.mockInvites = structuredClone(RHIVE_INVITES);
    this.mockNumbers = structuredClone(RHIVE_NUMBERS);
    this.mockApprovals = structuredClone(MOCK_APPROVALS);
    this.mockThreads = structuredClone(MOCK_THREADS);
    this.mockSwarm = structuredClone(MOCK_SWARM_STATUS);
  }

  private async requestJson<T>(
    path: string,
    options: RequestInit = {},
    fallback: () => T
  ): Promise<T> {
    if (this.forceMock) {
      this.usingMockFallback = true;
      return fallback();
    }

    try {
      const token = await this.getAuthToken();
      const headers = new Headers(options.headers);
      if (
        !headers.has('Content-Type') &&
        !(options.body instanceof FormData) &&
        !(options.body instanceof Blob)
      ) {
        headers.set('Content-Type', 'application/json');
      }
      if (token) {
        headers.set('Authorization', `Bearer ${token}`);
      }

      const res = await fetch(`${this.baseUrl}${path}`, {
        ...options,
        headers,
      });

      if (!res.ok) {
        // Strict fail-closed on ALL 401/403 responses: NEVER swallow or fall back to mock
        if (res.status === 401 || res.status === 403) {
          const contentType = res.headers.get('content-type') || '';
          let authMessage = `Access denied (${res.status})`;
          if (contentType.includes('application/json')) {
            try {
              const body = (await res.json()) as { error?: string; message?: string };
              authMessage = body.error || body.message || authMessage;
            } catch {
              // Retain default message if JSON parse fails
            }
          }
          throw new ApiAuthError(authMessage, res.status);
        }
        this.usingMockFallback = true;
        return fallback();
      }

      const contentType = res.headers.get('content-type') || '';
      if (!contentType.includes('application/json')) {
        this.usingMockFallback = true;
        return fallback();
      }

      this.usingMockFallback = false;
      return (await res.json()) as T;
    } catch (err) {
      if (err instanceof ApiAuthError) {
        throw err;
      }
      this.usingMockFallback = true;
      return fallback();
    }
  }

  async getMe(fallbackEmail = 'michael@rhiveconstruction.com'): Promise<MeResponse> {
    const raw = await this.requestJson<MeResponse & Partial<UserProfile>>(
      '/api/v2/me',
      { method: 'GET' },
      () => {
        const matched =
          this.mockUsers.find((u) => u.email.toLowerCase() === fallbackEmail.toLowerCase()) ??
          this.mockUsers[0];
        return {
          profile: matched,
          role: matched.role,
          assignedNumberIds: matched.assignedNumberIds,
          presenceMode: matched.presenceMode,
          twilioIdentity: matched.twilioIdentity,
          twilioToken: undefined,
          voiceToken: undefined,
          fcmRegistered: false,
        };
      }
    );

    const token = raw.twilioToken ?? raw.voiceToken;
    const profile: UserProfile = raw.profile ?? {
      uid: raw.uid ?? `uid-${fallbackEmail}`,
      email: raw.email ?? fallbackEmail,
      displayName: raw.displayName ?? (raw.email ?? fallbackEmail).split('@')[0],
      role: raw.role,
      assignedNumberIds: raw.assignedNumberIds ?? [],
      presenceMode: raw.presenceMode ?? 'ring_me',
      twilioIdentity: raw.twilioIdentity,
      status: raw.status ?? 'active',
    };

    return {
      ...raw,
      profile,
      twilioToken: token,
      voiceToken: token,
    };
  }

  async updatePresence(
    presenceMode: PresenceMode,
    uid?: string
  ): Promise<{ ok: boolean; presenceMode: PresenceMode }> {
    return this.requestJson(
      '/api/v2/me/presence',
      {
        method: 'PATCH',
        body: JSON.stringify({ presenceMode }),
      },
      () => {
        const target = this.mockUsers.find((u) => u.uid === uid) ?? this.mockUsers[0];
        if (target) {
          target.presenceMode = presenceMode;
        }
        return { ok: true, presenceMode };
      }
    );
  }

  async registerDevice(payload: {
    fcmToken: string;
    platform: 'chrome_web';
    deviceName: string;
  }): Promise<{ ok: boolean }> {
    return this.requestJson(
      '/api/v2/me/devices',
      {
        method: 'POST',
        body: JSON.stringify(payload),
      },
      () => ({ ok: true })
    );
  }

  async listUsers(): Promise<UserProfile[]> {
    const res = await this.requestJson<{ users?: UserProfile[] } | UserProfile[]>(
      '/api/v2/users',
      { method: 'GET' },
      () => ({ users: structuredClone(this.mockUsers) })
    );
    return Array.isArray(res) ? res : (res.users ?? []);
  }

  async updateUser(
    uid: string,
    patch: Partial<Pick<UserProfile, 'role' | 'assignedNumberIds' | 'failoverCellE164' | 'status'>>
  ): Promise<UserProfile> {
    return this.requestJson<UserProfile>(
      `/api/v2/users/${encodeURIComponent(uid)}`,
      {
        method: 'PATCH',
        body: JSON.stringify(patch),
      },
      () => {
        const idx = this.mockUsers.findIndex((u) => u.uid === uid);
        if (idx === -1) {
          throw new Error(`User not found: ${uid}`);
        }
        this.mockUsers[idx] = { ...this.mockUsers[idx], ...patch };
        return structuredClone(this.mockUsers[idx]);
      }
    );
  }

  async listInvites(): Promise<UserInvite[]> {
    const res = await this.requestJson<{ invites?: UserInvite[] } | UserInvite[]>(
      '/api/v2/invites',
      { method: 'GET' },
      () => ({ invites: structuredClone(this.mockInvites) })
    );
    return Array.isArray(res) ? res : (res.invites ?? []);
  }

  async createInvite(payload: {
    email: string;
    role: UserRole;
    assignedNumberIds: string[];
    invitedBy: string;
  }): Promise<UserInvite> {
    return this.requestJson<UserInvite>(
      '/api/v2/invites',
      {
        method: 'POST',
        body: JSON.stringify(payload),
      },
      () => {
        const normalizedEmail = payload.email.trim().toLowerCase();
        const invite: UserInvite = {
          id: `inv-${Date.now()}`,
          email: normalizedEmail,
          role: payload.role,
          assignedNumberIds: payload.assignedNumberIds,
          invitedBy: payload.invitedBy,
          createdAt: new Date().toISOString(),
          status: 'pending',
          isPersonalEmail: !normalizedEmail.endsWith('@rhiveconstruction.com'),
        };
        this.mockInvites = [invite, ...this.mockInvites.filter((i) => i.email !== normalizedEmail)];
        return structuredClone(invite);
      }
    );
  }

  async revokeInvite(emailKey: string): Promise<{ ok: boolean }> {
    const normalized = emailKey.trim().toLowerCase();
    return this.requestJson(
      `/api/v2/invites/${encodeURIComponent(normalized)}`,
      {
        method: 'PATCH',
        body: JSON.stringify({ status: 'revoked' }),
      },
      () => {
        this.mockInvites = this.mockInvites.map((inv) =>
          inv.email.toLowerCase() === normalized || inv.id === emailKey
            ? { ...inv, status: 'revoked' }
            : inv
        );
        return { ok: true };
      }
    );
  }

  async listNumbers(): Promise<TelephonyNumber[]> {
    const res = await this.requestJson<{ numbers?: TelephonyNumber[] } | TelephonyNumber[]>(
      '/api/v2/numbers',
      { method: 'GET' },
      () => ({ numbers: structuredClone(this.mockNumbers) })
    );
    return Array.isArray(res) ? res : (res.numbers ?? []);
  }

  async updateNumber(
    e164: string,
    patch: Partial<{
      routingPolicy: RoutingPolicy;
      ringTimeoutSec: number;
      failoverCellE164: string;
      ringUserUids: string[];
      label: string;
    }>
  ): Promise<TelephonyNumber> {
    return this.requestJson<TelephonyNumber>(
      `/api/v2/numbers/${encodeURIComponent(e164)}`,
      {
        method: 'PATCH',
        body: JSON.stringify(patch),
      },
      () => {
        const idx = this.mockNumbers.findIndex((n) => n.e164 === e164);
        if (idx === -1) {
          throw new Error(`DID not found: ${e164}`);
        }
        this.mockNumbers[idx] = { ...this.mockNumbers[idx], ...patch };
        return structuredClone(this.mockNumbers[idx]);
      }
    );
  }

  async listPortingWaves(): Promise<PortingWaveItem[]> {
    const res = await this.requestJson<{ waves?: PortingWaveItem[] } | PortingWaveItem[]>(
      '/api/v2/porting',
      { method: 'GET' },
      () => ({ waves: structuredClone(this.mockSwarm.portingWaves) })
    );
    return Array.isArray(res) ? res : (res.waves ?? []);
  }

  async listApprovals(): Promise<ApprovalItem[]> {
    const res = await this.requestJson<{ approvals?: ApprovalItem[] } | ApprovalItem[]>(
      '/api/v2/approvals',
      { method: 'GET' },
      () => ({ approvals: structuredClone(this.mockApprovals.filter((a) => a.status === 'pending')) })
    );
    return Array.isArray(res) ? res : (res.approvals ?? []);
  }

  async approveDraft(id: string): Promise<{ ok: boolean; id: string }> {
    return this.requestJson(
      `/api/v2/approvals/${encodeURIComponent(id)}/approve`,
      { method: 'POST' },
      () => {
        const draft = this.mockApprovals.find((a) => a.id === id);
        if (draft) {
          draft.status = 'approved';
          const thread = this.mockThreads.find((t) => t.phoneE164 === draft.contactPhone);
          if (thread) {
            thread.entries.push({
              id: `ent-apr-${Date.now()}`,
              kind: 'sms_outbound',
              timestamp: 'Just now',
              direction: 'outbound',
              summary: 'Guarded Autopilot approved & dispatched via Twilio 10DLC',
              body: draft.draftBody,
              handledBy: 'Guarded Autopilot (Approved)',
            });
            thread.lastActivityAt = 'Just now';
          }
        }
        return { ok: true, id };
      }
    );
  }

  async editApprovalDraft(id: string, draftBody: string): Promise<ApprovalItem> {
    return this.requestJson<ApprovalItem>(
      `/api/v2/approvals/${encodeURIComponent(id)}`,
      {
        method: 'PATCH',
        body: JSON.stringify({ draftBody }),
      },
      () => {
        const draft = this.mockApprovals.find((a) => a.id === id);
        if (!draft) {
          throw new Error(`Approval draft not found: ${id}`);
        }
        draft.draftBody = draftBody;
        return structuredClone(draft);
      }
    );
  }

  async dismissApproval(id: string): Promise<{ ok: boolean; id: string }> {
    return this.requestJson(
      `/api/v2/approvals/${encodeURIComponent(id)}/dismiss`,
      { method: 'POST' },
      () => {
        const draft = this.mockApprovals.find((a) => a.id === id);
        if (draft) {
          draft.status = 'dismissed';
        }
        return { ok: true, id };
      }
    );
  }

  async listThreads(): Promise<ContactThread[]> {
    const res = await this.requestJson<{ threads?: ContactThread[] } | ContactThread[]>(
      '/api/v2/threads',
      { method: 'GET' },
      () => ({ threads: structuredClone(this.mockThreads) })
    );
    return Array.isArray(res) ? res : (res.threads ?? []);
  }

  async sendSms(payload: {
    to: string;
    from: string;
    body: string;
    threadId?: string;
  }): Promise<{ ok: boolean; messageSid: string }> {
    return this.requestJson(
      '/api/v2/sms/send',
      {
        method: 'POST',
        body: JSON.stringify(payload),
      },
      () => {
        const thread = this.mockThreads.find(
          (t) => t.id === payload.threadId || t.phoneE164 === payload.to
        );
        if (thread) {
          thread.entries.push({
            id: `sms-${Date.now()}`,
            kind: 'sms_outbound',
            timestamp: 'Just now',
            direction: 'outbound',
            summary: `Sent via ${payload.from}`,
            body: payload.body,
            handledBy: 'Chrome Command Center',
          });
          thread.lastActivityAt = 'Just now';
        }
        return { ok: true, messageSid: `SM${Date.now()}` };
      }
    );
  }

  async getSwarmStatus(): Promise<SwarmStatusResponse> {
    return this.requestJson<SwarmStatusResponse>(
      '/api/v2/swarm/status',
      { method: 'GET' },
      () => structuredClone(this.mockSwarm)
    );
  }

  async triggerSwarmTick(
    job: 'port-sentinel' | 'cost-guard' | 'tech-radar' | 'mapek-optimize'
  ): Promise<{ ok: boolean; job: string; message: string }> {
    return this.requestJson(
      `/api/v2/swarm/tick/${job}`,
      { method: 'POST' },
      () => {
        const map: Record<typeof job, SwarmStatusResponse['agents'][number]['id']> = {
          'port-sentinel': 'PortMaster',
          'cost-guard': 'CostGuard',
          'tech-radar': 'TechRadar',
          'mapek-optimize': 'AquaHarvester',
        };
        const agent = this.mockSwarm.agents.find((a) => a.id === map[job]);
        if (agent) {
          agent.lastRunAt = 'Just now';
          agent.actionsToday += 1;
        }
        return {
          ok: true,
          job,
          message: `Executed ${job} cycle (Zero-Tax & Circuit Breakers verified).`,
        };
      }
    );
  }

  async handoffCallToHoney(payload: {
    callSid: string;
    callerPhone: string;
    reason?: string;
  }): Promise<{ ok: boolean; handoffStatus: string }> {
    return this.requestJson(
      `/api/v2/calls/${encodeURIComponent(payload.callSid)}/handoff-honey`,
      {
        method: 'POST',
        body: JSON.stringify(payload),
      },
      () => ({
        ok: true,
        handoffStatus: 'Honey AI (Gemini 3.8 Live) joined call seamlessly',
      })
    );
  }

  async uploadZeroTaxRecording(params: {
    blob: Blob;
    callSid: string;
    callerPhone: string;
    didE164: string;
    durationSec: number;
    mimeType: string;
  }): Promise<RecordingUploadResult> {
    const normalizedDuration = String(Math.max(1, Math.round(params.durationSec)));
    const contentType = params.mimeType || params.blob.type || 'audio/webm';

    return this.requestJson<RecordingUploadResult>(
      '/api/v2/recordings/upload',
      {
        method: 'POST',
        headers: {
          'Content-Type': contentType,
          'X-Call-Sid': params.callSid,
          'X-Caller-Phone': params.callerPhone,
          'X-Did-E164': params.didE164,
          'X-Duration-Sec': normalizedDuration,
          'X-Recording-Source': 'chrome_web_dual_track',
        },
        body: params.blob,
      },
      () => ({
        ok: true,
        callSid: params.callSid,
        recordingDriveUrl: `https://drive.google.com/drive/folders/12lBD5utLPAq00gF-SWMwUQtyCyAMFO_3?callSid=${encodeURIComponent(params.callSid)}`,
        bytesUploaded: params.blob.size,
        durationSec: Math.max(1, Math.round(params.durationSec)),
        twilioRecordingCostUsd: 0,
        offlineCached: true,
      })
    );
  }
}

export const apiClient = new RhiveApiClient();
export { RhiveApiClient };
