export type UserRole = 'owner_admin' | 'office_dispatcher' | 'field_rep';

export type PresenceMode = 'ring_me' | 'honey_shield' | 'dnd';

export type CallDirection = 'inbound' | 'outbound';

export type CallStatus =
  | 'idle'
  | 'ringing'
  | 'connecting'
  | 'in_progress'
  | 'on_hold'
  | 'ending';

export type DeviceRegistrationState =
  | 'uninitialized'
  | 'registering'
  | 'registered'
  | 'error'
  | 'demo';

export interface UserProfile {
  uid: string;
  email: string;
  displayName: string;
  photoUrl?: string;
  role: UserRole;
  assignedNumberIds: string[];
  presenceMode: PresenceMode;
  failoverCellE164?: string | null;
  twilioIdentity: string;
  status?: 'active' | 'disabled';
}

export interface MeResponse {
  success?: boolean;
  profile?: UserProfile;
  uid: string;
  email: string;
  displayName: string;
  role: UserRole;
  assignedNumberIds: string[];
  presenceMode: PresenceMode;
  twilioIdentity: string;
  voiceToken?: string | null;
  twilioToken?: string | null;
  voiceTokenMeta?: {
    identity: string;
    appSid: string;
    pushCredentialSid?: string | null;
    expiresInSec: number;
    configured: boolean;
  };
}

export interface ApprovalItem {
  id: string;
  actionType: 'sms' | 'honey_callback' | 'quote_link' | 'calendar_followup' | string;
  status: 'pending' | 'approved' | 'dismissed' | 'executed';
  to?: string;
  contactPhone?: string;
  fromNumber?: string | null;
  contactName: string;
  callSid?: string | null;
  draftBody: string;
  rationale?: string;
  confidence?: number | null;
  assignedToUid?: string;
  createdAt?: string;
}

export interface CallerDossier {
  callerPhone: string;
  name: string;
  driveFolderUrl?: string | null;
  pastCallsCount?: number;
  discProfile?: string | null;
  address?: string | null;
  stormNotes?: string | null;
  aiSummary?: string | null;
  vip?: boolean;
}

export interface LiveTranscriptTurn {
  id: string;
  speaker: 'caller' | 'rep' | 'honey';
  text: string;
  timestamp: string;
}

export interface CopilotHint {
  id: string;
  category: string;
  title: string;
  guidance: string;
  severity?: 'info' | 'warning' | 'critical';
  timestamp: string;
}

export interface ZeroTaxRecorderStatus {
  isRecording: boolean;
  dualTrackMixed: boolean;
  mimeType: string;
  chunksCaptured: number;
  bytesCaptured: number;
  coPilotStreaming: boolean;
  twilioRecordingFeeUsd: 0;
  twilioMediaStreamFeeUsd: 0;
  lastUploadUrl?: string | null;
  lastUploadError?: string | null;
}

export interface ActiveCallState {
  callSid: string;
  direction: CallDirection;
  status: CallStatus;
  callerPhone: string;
  callerName: string;
  didE164: string;
  startedAtMs: number;
  answeredAtMs?: number | null;
  muted: boolean;
  onHold: boolean;
  aiSummary?: string | null;
  driveFolderUrl?: string | null;
}

export interface ExtensionSession {
  authToken: string | null;
  apiBaseUrl: string;
  user: UserProfile | null;
  voiceToken: string | null;
  presenceMode: PresenceMode;
  selectedCallerId: string | null;
  demoMode: boolean;
  updatedAt?: string;
}

export interface PendingSidePanelIntent {
  kind: 'call' | 'sms' | 'dispatch_honey';
  phoneE164: string;
  contactName?: string;
  sourceUrl?: string;
  createdAtMs: number;
}

export interface LiveExtensionState {
  deviceState: DeviceRegistrationState;
  deviceError: string | null;
  activeCall: ActiveCallState | null;
  dossier: CallerDossier | null;
  transcripts: LiveTranscriptTurn[];
  hints: CopilotHint[];
  recorder: ZeroTaxRecorderStatus;
  pendingIntent: PendingSidePanelIntent | null;
}

export type MessageTarget = 'background' | 'offscreen' | 'sidepanel';

export type ExtensionMessage =
  // Session & lifecycle
  | { type: 'SESSION_GET'; target?: MessageTarget }
  | { type: 'SESSION_SET'; target?: MessageTarget; payload: Partial<ExtensionSession> }
  | { type: 'SESSION_CLEAR'; target?: MessageTarget }
  | { type: 'GET_LIVE_STATE'; target?: MessageTarget }
  | { type: 'CLEAR_PENDING_INTENT'; target?: MessageTarget }
  // Click-to-call content script -> background
  | {
      type: 'CLICK_TO_CALL';
      target?: MessageTarget;
      payload: { phone: string; contactName?: string; sourceUrl?: string };
    }
  | {
      type: 'CLICK_TO_SMS';
      target?: MessageTarget;
      payload: { phone: string; contactName?: string; sourceUrl?: string };
    }
  | {
      type: 'CLICK_TO_DISPATCH_HONEY';
      target?: MessageTarget;
      payload: { phone: string; contactName?: string; sourceUrl?: string };
    }
  // Side panel -> background -> offscreen call commands
  | { type: 'DEVICE_REGISTER'; target?: MessageTarget }
  | {
      type: 'CALL_PLACE';
      target?: MessageTarget;
      payload: { to: string; from: string; contactName?: string };
    }
  | { type: 'CALL_ACCEPT'; target?: MessageTarget }
  | { type: 'CALL_REJECT'; target?: MessageTarget }
  | { type: 'CALL_HANGUP'; target?: MessageTarget }
  | { type: 'CALL_MUTE'; target?: MessageTarget; payload: { muted: boolean } }
  | { type: 'CALL_HOLD'; target?: MessageTarget; payload: { onHold: boolean } }
  | { type: 'CALL_SEND_DIGITS'; target?: MessageTarget; payload: { digits: string } }
  | {
      type: 'CALL_HANDOFF_HONEY';
      target?: MessageTarget;
      payload: { callSid: string; callerPhone: string; reason?: string };
    }
  | {
      type: 'PRESENCE_SET';
      target?: MessageTarget;
      payload: { presenceMode: PresenceMode };
    }
  | { type: 'DEMO_SIMULATE_INCOMING'; target?: MessageTarget }
  // Background -> offscreen internal commands
  | {
      type: 'OFFSCREEN_INIT_DEVICE';
      target: 'offscreen';
      payload: {
        voiceToken: string | null;
        authToken: string | null;
        apiBaseUrl: string;
        userUid: string | null;
        defaultCallerId: string | null;
        presenceMode: PresenceMode;
        demoMode: boolean;
      };
    }
  | {
      type: 'OFFSCREEN_PLACE_CALL';
      target: 'offscreen';
      payload: { to: string; from: string; contactName?: string };
    }
  | { type: 'OFFSCREEN_ACCEPT_CALL'; target: 'offscreen' }
  | { type: 'OFFSCREEN_REJECT_CALL'; target: 'offscreen' }
  | { type: 'OFFSCREEN_HANGUP_CALL'; target: 'offscreen' }
  | { type: 'OFFSCREEN_MUTE_CALL'; target: 'offscreen'; payload: { muted: boolean } }
  | { type: 'OFFSCREEN_HOLD_CALL'; target: 'offscreen'; payload: { onHold: boolean } }
  | { type: 'OFFSCREEN_SEND_DIGITS'; target: 'offscreen'; payload: { digits: string } }
  | { type: 'OFFSCREEN_PRESENCE_SYNC'; target: 'offscreen'; payload: { presenceMode: PresenceMode } }
  | { type: 'OFFSCREEN_DEMO_INCOMING'; target: 'offscreen' }
  | { type: 'OFFSCREEN_DESTROY_DEVICE'; target: 'offscreen' }
  | { type: 'OFFSCREEN_PING'; target: 'offscreen' }
  // Offscreen -> background -> sidepanel live events
  | {
      type: 'INCOMING_CALL';
      target?: MessageTarget;
      payload: {
        callSid: string;
        callerPhone: string;
        callerName: string;
        didE164: string;
        aiSummary?: string | null;
        driveFolderUrl?: string | null;
      };
    }
  | {
      type: 'CALL_STATE_UPDATE';
      target?: MessageTarget;
      payload: { activeCall: ActiveCallState | null };
    }
  | {
      type: 'DEVICE_STATUS';
      target?: MessageTarget;
      payload: { state: DeviceRegistrationState; error?: string | null };
    }
  | {
      type: 'CALLER_DOSSIER';
      target?: MessageTarget;
      payload: { dossier: CallerDossier };
    }
  | {
      type: 'TRANSCRIPT_EVENT';
      target?: MessageTarget;
      payload: { turn: LiveTranscriptTurn };
    }
  | {
      type: 'COPILOT_HINT';
      target?: MessageTarget;
      payload: { hint: CopilotHint };
    }
  | {
      type: 'RECORDER_STATUS';
      target?: MessageTarget;
      payload: { recorder: ZeroTaxRecorderStatus };
    }
  | {
      type: 'PRESENCE_UPDATED';
      target?: MessageTarget;
      payload: { presenceMode: PresenceMode };
    }
  | {
      type: 'SIDEPANEL_INTENT';
      target?: MessageTarget;
      payload: { intent: PendingSidePanelIntent };
    };

export const DEFAULT_API_BASE_URL =
  'https://rhive-voice-live-bridge-910835773728.us-central1.run.app';

export const SESSION_STORAGE_KEY = 'rhive_ext_session_v3';

export const RHIVE_DID_LABELS: Record<string, string> = {
  '+18398676637': 'RHIVE Live Twilio (Primary)',
  '+17438876637': 'Wave 0 Canary (Test)',
  '+13149376637': 'RHIVE Sales Line 1',
  '+18577676637': 'RHIVE Sales Line 2',
  '+18014491451': 'Wasatch Front Main (801)',
  '+18014410024': 'RHIVE Dispatch (801)',
  '+14354176637': 'Northern Utah / Park City (435)',
};

export const INITIAL_RECORDER_STATUS: ZeroTaxRecorderStatus = {
  isRecording: false,
  dualTrackMixed: false,
  mimeType: 'audio/webm;codecs=opus',
  chunksCaptured: 0,
  bytesCaptured: 0,
  coPilotStreaming: false,
  twilioRecordingFeeUsd: 0,
  twilioMediaStreamFeeUsd: 0,
  lastUploadUrl: null,
  lastUploadError: null,
};
