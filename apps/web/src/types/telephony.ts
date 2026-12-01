export type UserRole = 'owner_admin' | 'office_dispatcher' | 'field_rep';

export type PresenceMode = 'ring_me' | 'honey_shield' | 'dnd';

export type NavViewId = 'inbox' | 'copilot' | 'swarm' | 'admin';

export type CarrierProvider = 'twilio' | 'porting' | 'justcall';

export type RoutingPolicy = 'honey_first' | 'hybrid_sim_ring';

export type SwarmOperatingMode = 'BUILD_AND_PORTING' | 'STEADY_STATE_OPTIMIZATION';

export interface UserProfile {
  uid: string;
  email: string;
  displayName: string;
  role: UserRole;
  assignedNumberIds: string[];
  presenceMode: PresenceMode;
  failoverCellE164?: string;
  twilioIdentity: string;
  status: 'active' | 'invited' | 'disabled';
  lastActiveAt?: string;
  avatarInitials?: string;
}

export interface MeResponse {
  profile: UserProfile;
  role: UserRole;
  assignedNumberIds: string[];
  presenceMode: PresenceMode;
  twilioIdentity: string;
  twilioToken?: string;
  voiceToken?: string;
  tokenExpiresAt?: string;
  fcmRegistered?: boolean;
}

export interface UserInvite {
  id: string;
  email: string;
  role: UserRole;
  assignedNumberIds: string[];
  invitedBy: string;
  createdAt: string;
  status: 'pending' | 'accepted' | 'revoked';
  isPersonalEmail: boolean;
}

export interface TelephonyNumber {
  e164: string;
  label: string;
  provider: CarrierProvider;
  routingPolicy: RoutingPolicy;
  ringUserUids: string[];
  ringTimeoutSec: number;
  failoverCellE164: string;
  wave: number;
  a2p10dlcAttached: boolean;
  cnamAttached: boolean;
  shakenStirAttached: boolean;
  voiceIntegrityAttached: boolean;
  messagingServiceSid?: string;
}

export type PortingGateStatus = 'passed' | 'in_progress' | 'pending' | 'blocked';

export interface PortingMilestone {
  key: string;
  label: string;
  status: PortingGateStatus;
  updatedAt?: string;
}

export interface PortingWaveItem {
  e164: string;
  label: string;
  wave: number;
  waveName: string;
  status: 'live_twilio' | 'loa_signed' | 'csr_submitted' | 'scheduled' | 'queued';
  losingCarrier: 'JustCall / Twilio Internal (22132)' | 'JustCall / Bandwidth' | 'Twilio Native';
  focDate?: string;
  gatesPassed: number;
  gatesTotal: number;
  milestones: PortingMilestone[];
  isCanary?: boolean;
}

export type ApprovalActionType = 'sms_followup' | 'calendar_block' | 'quote_link' | 'callback_dispatch';

export interface ApprovalItem {
  id: string;
  contactName: string;
  contactPhone: string;
  didE164: string;
  actionType: ApprovalActionType;
  channel: 'sms' | 'voice' | 'calendar';
  draftBody: string;
  aiRationale: string;
  confidence: number;
  discProfile?: 'D' | 'I' | 'S' | 'C';
  createdAt: string;
  status: 'pending' | 'approved' | 'dismissed';
  assignedRole?: UserRole;
}

export type TimelineItemKind = 'call_human' | 'call_honey' | 'sms_inbound' | 'sms_outbound';

export interface TimelineEntry {
  id: string;
  kind: TimelineItemKind;
  timestamp: string;
  direction: 'inbound' | 'outbound';
  summary: string;
  body?: string;
  durationSec?: number;
  handledBy: string;
  recordingDriveUrl?: string;
  recordingCostUsd?: number;
  sentiment?: 'hot' | 'neutral' | 'urgent' | 'vip';
  transcriptSnippet?: Array<{ speaker: 'caller' | 'honey' | 'rep'; text: string; at: string }>;
}

export interface ContactThread {
  id: string;
  contactName: string;
  phoneE164: string;
  propertyAddress?: string;
  didE164: string;
  isVipCommercial?: boolean;
  vipAccountCode?: string;
  discProfile?: 'D' | 'I' | 'S' | 'C';
  driveFolderUrl?: string;
  driveFolderName?: string;
  lastActivityAt: string;
  unreadCount: number;
  leadStage: 'Hot Lead' | 'VIP Commercial' | 'Scheduled' | 'Active Leak' | 'Follow-Up';
  entries: TimelineEntry[];
}

export interface SwarmAgentStatus {
  id: 'PortMaster' | 'CostGuard' | 'TechRadar' | 'AquaHarvester' | 'GoldfishRedTeam';
  role: string;
  schedule: string;
  state: 'healthy' | 'running' | 'warning' | 'tripped';
  lastRunAt: string;
  lastOutcome: string;
  mapekPhase: 'Monitor' | 'Analyze' | 'Plan' | 'Execute' | 'Knowledge';
  actionsToday: number;
}

export interface CostTelemetry {
  monthLabel: string;
  twilioRecordingCostUsd: number;
  twilioStorageCostUsd: number;
  twilioMediaStreamHumanTaxUsd: number;
  twilioConferenceTaxUsd: number;
  twilioBaseVoiceSmsUsd: number;
  cloudRunEstimatedMonthlyUsd: number;
  cloudRunCpuThrottlingEnabled: boolean;
  legacyJustCallMonthlyUsd: number;
  projectedMonthlySavingsUsd: number;
  recordingsArchivedToDriveCount: number;
  zeroTaxShieldActive: boolean;
}

export interface AquaInvariantScore {
  id: string;
  name: string;
  passRatePct: number;
  status: 'pass' | 'watch' | 'fail';
  category: 'Intake' | 'Audio' | 'Compliance' | 'Routing';
  ruleSummary: string;
}

export interface SwarmStatusResponse {
  mode: SwarmOperatingMode;
  updatedAt: string;
  omniSwarmSpace: string;
  circuitBreakers: {
    autoFixesUsedToday: number;
    maxAutoFixesPerDay: number;
    draftPrsUsedToday: number;
    maxDraftPrsPerDay: number;
    dailySpendUsd: number;
    dailySpendCeilingUsd: number;
  };
  agents: SwarmAgentStatus[];
  cost: CostTelemetry;
  portingWaves: PortingWaveItem[];
  invariants: AquaInvariantScore[];
  honeyPromptRules: Array<{
    id: string;
    title: string;
    tier: 'Tier 0' | 'Tier 1' | 'Tier 2';
    active: boolean;
    summary: string;
  }>;
}

export interface LiveTranscriptLine {
  id: string;
  speaker: 'caller' | 'rep' | 'honey';
  speakerName: string;
  text: string;
  timestamp: string;
  isFinal: boolean;
}

export interface CoachingHint {
  id: string;
  trigger: string;
  title: string;
  script: string;
  discTag: 'D' | 'I' | 'S' | 'C' | 'UPPA';
  acknowledged: boolean;
}

export interface RecordingUploadResult {
  ok: boolean;
  callSid: string;
  recordingDriveUrl: string;
  bytesUploaded: number;
  durationSec: number;
  twilioRecordingCostUsd: 0;
  offlineCached?: boolean;
}

export interface SpeedDial {
  id: string;
  label: string;
  sublabel: string;
  phoneE164: string;
  tag: 'VIP' | 'TEAM' | 'CANARY';
}
