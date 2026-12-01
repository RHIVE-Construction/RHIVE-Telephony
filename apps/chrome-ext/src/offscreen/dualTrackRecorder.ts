import { RhiveExtApiClient, type RecordingUploadResponse } from '../shared/apiClient';
import {
  INITIAL_RECORDER_STATUS,
  type CallerDossier,
  type CopilotHint,
  type LiveTranscriptTurn,
  type ZeroTaxRecorderStatus,
} from '../shared/types';

export interface OffscreenRecorderStartOptions {
  callSid: string;
  callerPhone: string;
  didE164: string;
  assignedUid: string | null;
  apiBaseUrl: string;
  authToken: string | null;
  demoMode: boolean;
  localStream?: MediaStream | null;
  remoteStream?: MediaStream | null;
  enableCoPilotWs?: boolean;
  chunkIntervalMs?: number;
  onStatusChange?: (status: ZeroTaxRecorderStatus) => void;
  onDossier?: (dossier: CallerDossier) => void;
  onTranscript?: (turn: LiveTranscriptTurn) => void;
  onHint?: (hint: CopilotHint) => void;
}

export function selectPreferredMimeType(): string {
  if (typeof MediaRecorder === 'undefined' || typeof MediaRecorder.isTypeSupported !== 'function') {
    return 'audio/webm';
  }
  const candidates = [
    'audio/webm;codecs=opus',
    'audio/webm',
    'audio/ogg;codecs=opus',
    'audio/mp4',
  ];
  for (const mime of candidates) {
    if (MediaRecorder.isTypeSupported(mime)) {
      return mime;
    }
  }
  return 'audio/webm';
}

export function buildCoPilotWsUrl(apiBaseUrl: string, authToken: string | null): string {
  const clean = apiBaseUrl.trim().replace(/\/$/, '');
  const wsBase = clean.startsWith('https://')
    ? clean.replace(/^https:\/\//, 'wss://')
    : clean.startsWith('http://')
      ? clean.replace(/^http:\/\//, 'ws://')
      : `wss://${clean}`;
  const query = authToken ? `?token=${encodeURIComponent(authToken)}` : '';
  return `${wsBase}/ws/copilot${query}`;
}

export type ParsedCoPilotFrame =
  | { kind: 'caller_dossier'; dossier: CallerDossier }
  | { kind: 'transcript'; turn: LiveTranscriptTurn }
  | { kind: 'copilot_hint'; hint: CopilotHint };

function asNonEmptyString(val: unknown): string | null {
  if (typeof val !== 'string') return null;
  const trimmed = val.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function normalizeHintSeverity(raw: unknown): CopilotHint['severity'] {
  const value = String(raw || '').trim().toLowerCase();
  if (value === 'high' || value === 'critical') return 'critical';
  if (value === 'medium' || value === 'warning') return 'warning';
  return 'info';
}

function normalizeTranscriptSpeaker(raw: unknown): LiveTranscriptTurn['speaker'] {
  const value = String(raw || '').trim().toLowerCase();
  if (value === 'rep' || value === 'agent' || value === 'outbound') return 'rep';
  if (value === 'honey' || value === 'ai' || value === 'assistant') return 'honey';
  return 'caller';
}

/**
 * Parses `/ws/copilot` JSON wire frames emitted by `src/voice/copilotStreamBridge.js`
 * (and legacy flat payloads) into normalized Chrome Extension types.
 */
export function parseCoPilotMessage(
  rawData: string,
  fallbackCallerPhone = ''
): ParsedCoPilotFrame | null {
  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(rawData) as Record<string, unknown>;
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== 'object') return null;

  const eventName = String(parsed.event || parsed.type || '').trim();

  if (eventName === 'caller_dossier' && parsed.dossier && typeof parsed.dossier === 'object') {
    const raw = parsed.dossier as Record<string, unknown>;
    const stormNotes = Array.isArray(raw.stormNotes)
      ? raw.stormNotes
          .map((item) => (typeof item === 'string' ? item.trim() : ''))
          .filter(Boolean)
          .join(' • ') || null
      : asNonEmptyString(raw.stormNotes);

    const pastCallsCount =
      typeof raw.pastCallsCount === 'number'
        ? raw.pastCallsCount
        : typeof raw.pastCallCount === 'number'
          ? raw.pastCallCount
          : undefined;

    const dossier: CallerDossier = {
      callerPhone:
        asNonEmptyString(raw.callerPhone) ??
        asNonEmptyString(raw.phone) ??
        asNonEmptyString(parsed.callerPhone) ??
        fallbackCallerPhone,
      name: asNonEmptyString(raw.name) ?? '',
      driveFolderUrl: asNonEmptyString(raw.driveFolderUrl),
      pastCallsCount,
      discProfile: asNonEmptyString(raw.discHint) ?? asNonEmptyString(raw.discProfile),
      address:
        asNonEmptyString(raw.address) ??
        asNonEmptyString(raw.wasatchFrontAddress) ??
        asNonEmptyString(raw.propertyAddress),
      stormNotes,
      aiSummary: asNonEmptyString(raw.aiSummary) ?? asNonEmptyString(raw.whisperSummary),
      vip: Boolean(raw.vip ?? raw.isVip),
    };
    return { kind: 'caller_dossier', dossier };
  }

  if (eventName === 'transcript') {
    const lineObj =
      parsed.line && typeof parsed.line === 'object'
        ? (parsed.line as Record<string, unknown>)
        : parsed;
    const text = asNonEmptyString(lineObj.text);
    if (!text) return null;

    const speaker = normalizeTranscriptSpeaker(lineObj.speaker ?? lineObj.track);
    const turn: LiveTranscriptTurn = {
      id: asNonEmptyString(lineObj.id) ?? asNonEmptyString(parsed.id) ?? `tr-${Date.now()}`,
      speaker,
      text,
      timestamp:
        asNonEmptyString(lineObj.timestamp) ??
        asNonEmptyString(parsed.timestamp) ??
        new Date().toLocaleTimeString(),
    };
    return { kind: 'transcript', turn };
  }

  if (eventName === 'copilot_hint') {
    const hintObj =
      parsed.hint && typeof parsed.hint === 'object'
        ? (parsed.hint as Record<string, unknown>)
        : parsed;

    const bulletsText = Array.isArray(hintObj.coachingBullets)
      ? hintObj.coachingBullets
          .map((item) => (typeof item === 'string' ? item.trim() : ''))
          .filter(Boolean)
          .join(' • ')
      : '';

    const guidance =
      asNonEmptyString(hintObj.guidance) ??
      asNonEmptyString(hintObj.script) ??
      asNonEmptyString(bulletsText) ??
      asNonEmptyString(hintObj.message) ??
      '';

    const hint: CopilotHint = {
      id: asNonEmptyString(hintObj.id) ?? `hint-${Date.now()}`,
      category: asNonEmptyString(hintObj.category) ?? 'Coaching',
      title: asNonEmptyString(hintObj.title) ?? 'Silent Co-Pilot Hint',
      guidance,
      severity: normalizeHintSeverity(hintObj.severity),
      timestamp:
        asNonEmptyString(hintObj.timestamp) ??
        asNonEmptyString(hintObj.triggeredAt) ??
        new Date().toLocaleTimeString(),
    };
    return { kind: 'copilot_hint', hint };
  }

  return null;
}

/**
 * Zero-Tax MV3 Offscreen Dual-Track Audio Recorder & Live Co-Pilot Streamer.
 *
 * - Mixes local mic + remote WebRTC audio using Web Audio API
 *   (`AudioContext` + `MediaStreamAudioDestinationNode` + `MediaRecorder`).
 * - Uploads final raw `audio/*` blob to `POST /api/v2/recordings/upload`
 *   ($0.00/min Twilio recording cost, $0.00/mo Twilio storage cost).
 * - Streams chunks directly to `/ws/copilot` for `$0.00/min` Twilio Media Stream cost.
 */
export class ZeroTaxOffscreenRecorder {
  private audioContext: AudioContext | null = null;
  private destination: MediaStreamAudioDestinationNode | null = null;
  private mediaRecorder: MediaRecorder | null = null;
  private coPilotSocket: WebSocket | null = null;
  private chunks: Blob[] = [];
  private bytesCaptured = 0;
  private startedAtMs = 0;
  private mimeType = 'audio/webm';
  private dualTrackMixed = false;
  private coPilotStreaming = false;
  private options: OffscreenRecorderStartOptions | null = null;
  private lastUploadUrl: string | null = null;
  private lastUploadError: string | null = null;

  start(options: OffscreenRecorderStartOptions): ZeroTaxRecorderStatus {
    this.cleanupResources();
    this.options = options;
    this.chunks = [];
    this.bytesCaptured = 0;
    this.startedAtMs = Date.now();
    this.mimeType = selectPreferredMimeType();
    this.lastUploadUrl = null;
    this.lastUploadError = null;

    const AudioCtxCtor =
      typeof globalThis !== 'undefined'
        ? ((globalThis as unknown as { AudioContext?: typeof AudioContext; webkitAudioContext?: typeof AudioContext })
            .AudioContext ??
          (globalThis as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext)
        : undefined;

    let mixedStream: MediaStream | null = null;

    if (AudioCtxCtor && (options.localStream || options.remoteStream)) {
      this.audioContext = new AudioCtxCtor();
      this.destination = this.audioContext.createMediaStreamDestination();

      let connectedTracks = 0;
      if (options.localStream) {
        const localSource = this.audioContext.createMediaStreamSource(options.localStream);
        localSource.connect(this.destination);
        connectedTracks += 1;
      }
      if (options.remoteStream) {
        const remoteSource = this.audioContext.createMediaStreamSource(options.remoteStream);
        remoteSource.connect(this.destination);
        connectedTracks += 1;
      }
      this.dualTrackMixed = connectedTracks === 2;
      mixedStream = this.destination.stream;
    } else if (options.remoteStream || options.localStream) {
      mixedStream = options.remoteStream ?? options.localStream ?? null;
      this.dualTrackMixed = Boolean(options.localStream && options.remoteStream);
    }

    if (options.enableCoPilotWs !== false && !options.demoMode && options.authToken) {
      this.connectCoPilotSocket(options);
    }

    if (mixedStream && typeof MediaRecorder !== 'undefined') {
      try {
        this.mediaRecorder = new MediaRecorder(mixedStream, { mimeType: this.mimeType });
      } catch {
        this.mediaRecorder = new MediaRecorder(mixedStream);
      }

      this.mediaRecorder.ondataavailable = (event: BlobEvent) => {
        if (!event.data || event.data.size === 0) return;
        this.chunks.push(event.data);
        this.bytesCaptured += event.data.size;
        if (this.coPilotSocket && this.coPilotSocket.readyState === WebSocket.OPEN) {
          this.coPilotSocket.send(event.data);
        }
        this.emitStatus();
      };

      this.mediaRecorder.start(options.chunkIntervalMs ?? 2000);
    }

    const status = this.getStatus();
    options.onStatusChange?.(status);
    return status;
  }

  private connectCoPilotSocket(options: OffscreenRecorderStartOptions): void {
    if (typeof WebSocket === 'undefined') return;
    try {
      const wsUrl = buildCoPilotWsUrl(options.apiBaseUrl, options.authToken);
      const ws = new WebSocket(wsUrl);
      this.coPilotSocket = ws;

      ws.onopen = () => {
        this.coPilotStreaming = true;
        ws.send(
          JSON.stringify({
            event: 'start',
            callSid: options.callSid,
            callerPhone: options.callerPhone,
            rhiveNumber: options.didE164,
            assignedUid: options.assignedUid,
            source: 'chrome_mv3_offscreen',
            mimeType: this.mimeType,
          })
        );
        this.emitStatus();
      };

      ws.onmessage = (evt: MessageEvent) => {
        if (typeof evt.data !== 'string') return;
        const frame = parseCoPilotMessage(evt.data, options.callerPhone);
        if (!frame) return;
        if (frame.kind === 'caller_dossier') {
          options.onDossier?.(frame.dossier);
        } else if (frame.kind === 'transcript') {
          options.onTranscript?.(frame.turn);
        } else if (frame.kind === 'copilot_hint') {
          options.onHint?.(frame.hint);
        }
      };

      ws.onclose = () => {
        this.coPilotStreaming = false;
        this.emitStatus();
      };

      ws.onerror = () => {
        this.coPilotStreaming = false;
        this.emitStatus();
      };
    } catch {
      this.coPilotStreaming = false;
    }
  }

  async stopAndUpload(): Promise<RecordingUploadResponse | null> {
    const activeOptions = this.options;
    const durationSec = this.startedAtMs
      ? Math.max(1, Math.round((Date.now() - this.startedAtMs) / 1000))
      : 1;

    // Notify Co-Pilot WS before closing so server persists transcripts & Guarded Autopilot queue
    if (this.coPilotSocket && this.coPilotSocket.readyState === WebSocket.OPEN && activeOptions) {
      try {
        this.coPilotSocket.send(
          JSON.stringify({
            event: 'stop',
            callSid: activeOptions.callSid,
            durationSec,
          })
        );
      } catch {
        // Ignore close race
      }
    }

    if (this.mediaRecorder && this.mediaRecorder.state !== 'inactive') {
      await new Promise<void>((resolve) => {
        const rec = this.mediaRecorder!;
        const onStop = () => {
          rec.removeEventListener('stop', onStop);
          resolve();
        };
        rec.addEventListener('stop', onStop);
        try {
          rec.stop();
        } catch {
          resolve();
        }
      });
    }

    const blob =
      this.chunks.length > 0 ? new Blob(this.chunks, { type: this.mimeType }) : null;

    this.cleanupResources();

    if (!activeOptions || !blob || blob.size === 0) {
      this.emitStatus();
      return null;
    }

    try {
      const client = new RhiveExtApiClient({
        baseUrl: activeOptions.apiBaseUrl,
        authToken: activeOptions.authToken,
        demoMode: activeOptions.demoMode,
      });
      const result = await client.uploadZeroTaxRecording({
        blob,
        callSid: activeOptions.callSid,
        callerPhone: activeOptions.callerPhone,
        didE164: activeOptions.didE164,
        durationSec,
        mimeType: this.mimeType,
      });
      this.lastUploadUrl = result.recordingDriveUrl ?? null;
      this.lastUploadError = result.success ? null : (result.error ?? 'Upload failed');
      activeOptions.onStatusChange?.(this.getStatus());
      return result;
    } catch (err) {
      this.lastUploadError = err instanceof Error ? err.message : String(err);
      activeOptions.onStatusChange?.(this.getStatus());
      return { success: false, error: this.lastUploadError, twilioCostUsd: 0 };
    }
  }

  getStatus(): ZeroTaxRecorderStatus {
    return {
      isRecording: Boolean(this.mediaRecorder && this.mediaRecorder.state === 'recording'),
      dualTrackMixed: this.dualTrackMixed,
      mimeType: this.mimeType || INITIAL_RECORDER_STATUS.mimeType,
      chunksCaptured: this.chunks.length,
      bytesCaptured: this.bytesCaptured,
      coPilotStreaming: this.coPilotStreaming,
      twilioRecordingFeeUsd: 0,
      twilioMediaStreamFeeUsd: 0,
      lastUploadUrl: this.lastUploadUrl,
      lastUploadError: this.lastUploadError,
    };
  }

  private emitStatus(): void {
    this.options?.onStatusChange?.(this.getStatus());
  }

  private cleanupResources(): void {
    if (this.coPilotSocket) {
      try {
        this.coPilotSocket.close();
      } catch {
        // ignore
      }
      this.coPilotSocket = null;
    }
    this.coPilotStreaming = false;

    if (this.audioContext) {
      try {
        void this.audioContext.close();
      } catch {
        // ignore
      }
      this.audioContext = null;
    }
    this.destination = null;
    this.mediaRecorder = null;
  }
}
