import {
  DEFAULT_API_BASE_URL,
  type ApprovalItem,
  type MeResponse,
  type PresenceMode,
  type UserProfile,
} from './types';

export class ApiAuthError extends Error {
  readonly status: 401 | 403;

  constructor(message: string, status: 401 | 403) {
    super(message);
    this.name = 'ApiAuthError';
    this.status = status;
  }
}

export interface ApiClientOptions {
  baseUrl?: string;
  authToken?: string | null;
  demoMode?: boolean;
  fetchImpl?: typeof fetch;
}

export interface RecordingUploadParams {
  blob: Blob;
  callSid: string;
  callerPhone: string;
  didE164: string;
  durationSec: number;
  mimeType: string;
}

export interface RecordingUploadResponse {
  success: boolean;
  recordingDriveUrl?: string | null;
  driveFileId?: string | null;
  fileName?: string | null;
  twilioCostUsd?: number;
  error?: string;
}

export const DEMO_PROFILE: UserProfile = {
  uid: 'demo-michael-owner',
  email: 'michael@rhiveconstruction.com',
  displayName: 'Michael R.',
  role: 'owner_admin',
  assignedNumberIds: ['+18398676637', '+18014491451', '+14354176637'],
  presenceMode: 'ring_me',
  failoverCellE164: '+18015550199',
  twilioIdentity: 'client:demo-michael-owner',
  status: 'active',
};

export const DEMO_APPROVALS: ApprovalItem[] = [
  {
    id: 'appr-demo-1',
    actionType: 'sms',
    status: 'pending',
    to: '+18015550142',
    contactPhone: '+18015550142',
    fromNumber: '+18398676637',
    contactName: 'Chad Evenhuis',
    callSid: 'CA_DEMO_8821',
    draftBody:
      'Hi Chad, Michael with RHIVE Construction here — sending over your Owens Corning Duration FLEX estimate link and pre-1972 decking notes now. Reply anytime with questions!',
    rationale: 'Post-call follow-up after 4m12s inspection discussion (High intent)',
    confidence: 0.94,
    createdAt: new Date(Date.now() - 4 * 60_000).toISOString(),
  },
  {
    id: 'appr-demo-2',
    actionType: 'honey_callback',
    status: 'pending',
    to: '+14355550178',
    contactPhone: '+14355550178',
    fromNumber: '+14354176637',
    contactName: 'Sarah Jenkins (Park City)',
    callSid: 'CA_DEMO_8819',
    draftBody:
      'Dispatch Honey AI to confirm Thursday 2:00 PM wind-damage roof inspection slot at 1420 Deer Valley Dr.',
    rationale: 'Homeowner missed call while crew was on roof — Honey Shield queued callback',
    confidence: 0.91,
    createdAt: new Date(Date.now() - 18 * 60_000).toISOString(),
  },
];

function cleanBaseUrl(url?: string): string {
  return (url || DEFAULT_API_BASE_URL).trim().replace(/\/$/, '');
}

/**
 * Typed REST client for RHIVE Sovereign Telephony OS `/api/v2/*`.
 * Strictly fails closed with `ApiAuthError` on ALL 401/403 responses (never falls back to demo).
 */
export class RhiveExtApiClient {
  private baseUrl: string;
  private authToken: string | null;
  private demoMode: boolean;
  private fetchImpl: typeof fetch;
  private demoApprovals: ApprovalItem[] = structuredClone(DEMO_APPROVALS);
  private demoPresence: PresenceMode = 'ring_me';

  constructor(options: ApiClientOptions = {}) {
    this.baseUrl = cleanBaseUrl(options.baseUrl);
    this.authToken = options.authToken ?? null;
    this.demoMode = Boolean(options.demoMode);
    this.fetchImpl = options.fetchImpl ?? ((...args) => fetch(...args));
  }

  configure(options: Partial<ApiClientOptions>): void {
    if (options.baseUrl !== undefined) this.baseUrl = cleanBaseUrl(options.baseUrl);
    if (options.authToken !== undefined) this.authToken = options.authToken;
    if (options.demoMode !== undefined) this.demoMode = options.demoMode;
    if (options.fetchImpl) this.fetchImpl = options.fetchImpl;
  }

  private async requestJson<T>(path: string, init: RequestInit = {}): Promise<T> {
    const headers = new Headers(init.headers);
    if (!headers.has('Content-Type') && !(init.body instanceof Blob)) {
      headers.set('Content-Type', 'application/json');
    }
    if (this.authToken) {
      headers.set('Authorization', `Bearer ${this.authToken}`);
    }

    const res = await this.fetchImpl(`${this.baseUrl}${path}`, {
      ...init,
      headers,
    });

    if (res.status === 401 || res.status === 403) {
      let msg = `Access denied (${res.status})`;
      const ct = res.headers.get('content-type') || '';
      if (ct.includes('application/json')) {
        try {
          const parsed = (await res.json()) as { error?: string; message?: string };
          if (parsed?.error || parsed?.message) {
            msg = String(parsed.error || parsed.message);
          }
        } catch {
          // keep default message
        }
      } else {
        try {
          const text = (await res.text()).trim();
          if (text) msg = text.slice(0, 240);
        } catch {
          // keep default message
        }
      }
      throw new ApiAuthError(msg, res.status);
    }

    if (!res.ok) {
      let detail = `HTTP ${res.status}`;
      try {
        const parsed = (await res.json()) as { error?: string; message?: string };
        if (parsed?.error || parsed?.message) {
          detail = String(parsed.error || parsed.message);
        }
      } catch {
        // ignore JSON parse failure
      }
      throw new Error(detail);
    }

    return (await res.json()) as T;
  }

  async getMe(): Promise<MeResponse> {
    if (this.demoMode) {
      return {
        success: true,
        profile: { ...DEMO_PROFILE, presenceMode: this.demoPresence },
        ...DEMO_PROFILE,
        presenceMode: this.demoPresence,
        voiceToken: null,
        twilioToken: null,
      };
    }

    const raw = await this.requestJson<MeResponse>('/api/v2/me', { method: 'GET' });
    const profile: UserProfile = raw.profile ?? {
      uid: raw.uid,
      email: raw.email,
      displayName: raw.displayName,
      role: raw.role,
      assignedNumberIds: Array.isArray(raw.assignedNumberIds) ? raw.assignedNumberIds : [],
      presenceMode: raw.presenceMode ?? 'ring_me',
      twilioIdentity: raw.twilioIdentity ?? `client:${raw.uid}`,
    };

    const resolvedVoiceToken = raw.voiceToken ?? raw.twilioToken ?? null;
    return {
      ...raw,
      profile,
      uid: profile.uid,
      email: profile.email,
      displayName: profile.displayName,
      role: profile.role,
      assignedNumberIds: profile.assignedNumberIds,
      presenceMode: profile.presenceMode,
      twilioIdentity: profile.twilioIdentity,
      voiceToken: resolvedVoiceToken,
      twilioToken: resolvedVoiceToken,
    };
  }

  async updatePresence(
    presenceMode: PresenceMode
  ): Promise<{ success: boolean; presenceMode: PresenceMode }> {
    if (this.demoMode) {
      this.demoPresence = presenceMode;
      return { success: true, presenceMode };
    }
    return this.requestJson<{ success: boolean; presenceMode: PresenceMode }>(
      '/api/v2/me/presence',
      {
        method: 'PATCH',
        body: JSON.stringify({ presenceMode }),
      }
    );
  }

  async listApprovals(): Promise<ApprovalItem[]> {
    if (this.demoMode) {
      return structuredClone(this.demoApprovals.filter((item) => item.status === 'pending'));
    }
    const res = await this.requestJson<{ approvals?: ApprovalItem[] } | ApprovalItem[]>(
      '/api/v2/approvals?status=pending',
      { method: 'GET' }
    );
    const items = Array.isArray(res) ? res : (res.approvals ?? []);
    return items.map((item) => ({
      ...item,
      to: item.to ?? item.contactPhone ?? '',
      contactPhone: item.contactPhone ?? item.to ?? '',
    }));
  }

  async approveDraft(id: string): Promise<{ success?: boolean; ok?: boolean }> {
    if (this.demoMode) {
      this.demoApprovals = this.demoApprovals.map((a) =>
        a.id === id ? { ...a, status: 'approved' } : a
      );
      return { success: true, ok: true };
    }
    return this.requestJson<{ success?: boolean; ok?: boolean }>(
      `/api/v2/approvals/${encodeURIComponent(id)}/approve`,
      { method: 'POST' }
    );
  }

  async dismissApproval(id: string): Promise<{ success?: boolean; ok?: boolean }> {
    if (this.demoMode) {
      this.demoApprovals = this.demoApprovals.map((a) =>
        a.id === id ? { ...a, status: 'dismissed' } : a
      );
      return { success: true, ok: true };
    }
    return this.requestJson<{ success?: boolean; ok?: boolean }>(
      `/api/v2/approvals/${encodeURIComponent(id)}/dismiss`,
      { method: 'POST' }
    );
  }

  async editApprovalDraft(id: string, draftBody: string): Promise<ApprovalItem> {
    if (this.demoMode) {
      let updated: ApprovalItem | null = null;
      this.demoApprovals = this.demoApprovals.map((a) => {
        if (a.id === id) {
          updated = { ...a, draftBody };
          return updated;
        }
        return a;
      });
      if (!updated) throw new Error('Approval draft not found');
      return structuredClone(updated);
    }
    const res = await this.requestJson<{ approval?: ApprovalItem } & ApprovalItem>(
      `/api/v2/approvals/${encodeURIComponent(id)}`,
      {
        method: 'PATCH',
        body: JSON.stringify({ draftBody }),
      }
    );
    return res.approval ?? res;
  }

  async sendSms(payload: {
    to: string;
    from: string;
    body: string;
  }): Promise<{ success?: boolean; ok?: boolean; messageSid?: string }> {
    if (this.demoMode) {
      return { success: true, ok: true, messageSid: `SM_DEMO_${Date.now()}` };
    }
    return this.requestJson('/api/v2/sms/send', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  }

  async dispatchHoney(payload: {
    to: string;
    from?: string;
    contactName?: string;
    reason?: string;
  }): Promise<{ success?: boolean; ok?: boolean; callSid?: string }> {
    if (this.demoMode) {
      return { success: true, ok: true, callSid: `CA_HONEY_${Date.now()}` };
    }
    return this.requestJson('/api/v2/telephony/honey-call/outbound', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  }

  async handoffCallToHoney(payload: {
    callSid: string;
    callerPhone: string;
    reason?: string;
  }): Promise<{ success?: boolean; ok?: boolean; handoffStatus?: string }> {
    if (this.demoMode) {
      return {
        success: true,
        ok: true,
        handoffStatus: 'Honey AI (Gemini 3.8 Live) joined call seamlessly',
      };
    }
    return this.requestJson(
      `/api/v2/calls/${encodeURIComponent(payload.callSid)}/handoff-honey`,
      {
        method: 'POST',
        body: JSON.stringify(payload),
      }
    );
  }

  /**
   * Zero-Tax Client Recording Upload (`POST /api/v2/recordings/upload`):
   * Sends raw `audio/*` binary blob with headers matching `src/voice/zeroTaxRecorder.js`
   * for `$0.00/min` Twilio recording cost and `$0.00/mo` Twilio storage cost.
   */
  async uploadZeroTaxRecording(params: RecordingUploadParams): Promise<RecordingUploadResponse> {
    if (this.demoMode) {
      return {
        success: true,
        recordingDriveUrl: `https://drive.google.com/drive/folders/12lBD5utLPAq00gF-SWMwUQtyCyAMFO_3`,
        fileName: `Recording_${params.callSid}.webm`,
        twilioCostUsd: 0,
      };
    }

    const contentType = (params.mimeType || params.blob.type || 'audio/webm').split(';')[0].trim();
    const durationSec = String(Math.max(1, Math.round(params.durationSec)));

    return this.requestJson<RecordingUploadResponse>('/api/v2/recordings/upload', {
      method: 'POST',
      headers: {
        'Content-Type': contentType,
        'X-Call-Sid': params.callSid,
        'X-Caller-Phone': params.callerPhone,
        'X-Did-E164': params.didE164,
        'X-Duration-Sec': durationSec,
        'X-Recording-Source': 'chrome_mv3_offscreen_dual_track',
      },
      body: params.blob,
    });
  }
}
