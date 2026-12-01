import { apiClient } from '../api/client';
import type { CoachingHint, LiveTranscriptLine, RecordingUploadResult } from '../types/telephony';

export interface ZeroTaxRecorderOptions {
  callSid: string;
  callerPhone: string;
  didE164: string;
  localStream?: MediaStream | null;
  remoteStream?: MediaStream | null;
  enableCoPilotWs?: boolean;
  coPilotWsUrl?: string;
  chunkIntervalMs?: number;
  onTranscriptEvent?: (line: LiveTranscriptLine) => void;
  onCoachingHint?: (hint: CoachingHint) => void;
  onCoPilotStateChange?: (connected: boolean) => void;
  uploadFn?: typeof apiClient.uploadZeroTaxRecording;
}

export interface ZeroTaxRecorderStatus {
  isRecording: boolean;
  mimeType: string;
  chunksCaptured: number;
  bytesCaptured: number;
  dualTrackMixed: boolean;
  coPilotStreaming: boolean;
  twilioRecordingCostUsd: 0;
  twilioMediaStreamCostUsd: 0;
}

function selectPreferredMimeType(): string {
  if (typeof MediaRecorder === 'undefined' || typeof MediaRecorder.isTypeSupported !== 'function') {
    return 'audio/webm';
  }
  const candidates = [
    'audio/webm;codecs=opus',
    'audio/webm',
    'audio/ogg;codecs=opus',
    'audio/mp4',
  ];
  for (const candidate of candidates) {
    if (MediaRecorder.isTypeSupported(candidate)) {
      return candidate;
    }
  }
  return 'audio/webm';
}

export function resolveCoPilotWsUrl(override?: string): string {
  if (override) return override;
  if (typeof window === 'undefined') return 'ws://localhost:8080/ws/copilot';
  const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${protocol}//${window.location.host}/ws/copilot`;
}

/**
 * Zero-Tax Client-Side Dual-Track Audio Recorder + Live Co-Pilot Streamer.
 *
 * Mixes local microphone + remote WebRTC audio via Web Audio API
 * (`AudioContext` + `MediaStreamAudioDestinationNode` + `MediaRecorder`),
 * then uploads the final blob directly to `POST /api/v2/recordings/upload`
 * for $0.00/min Twilio recording fees and $0.00/mo Twilio storage fees.
 * Optionally forwards audio chunks over `/ws/copilot` for $0.00/min Twilio Media Stream fees.
 */
export class ZeroTaxDualTrackRecorder {
  private audioContext: AudioContext | null = null;
  private destination: MediaStreamAudioDestinationNode | null = null;
  private mediaRecorder: MediaRecorder | null = null;
  private coPilotSocket: WebSocket | null = null;
  private chunks: Blob[] = [];
  private startedAtMs = 0;
  private mimeType = 'audio/webm';
  private dualTrackMixed = false;
  private options: ZeroTaxRecorderOptions | null = null;

  start(options: ZeroTaxRecorderOptions): ZeroTaxRecorderStatus {
    this.cleanupResources();
    this.options = options;
    this.chunks = [];
    this.startedAtMs = Date.now();
    this.mimeType = selectPreferredMimeType();

    const AudioCtxCtor =
      typeof window !== 'undefined'
        ? (window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext)
        : undefined;

    let recordableStream: MediaStream | null = null;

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
      recordableStream = this.destination.stream;
    } else if (options.remoteStream || options.localStream) {
      recordableStream = options.remoteStream ?? options.localStream ?? null;
      this.dualTrackMixed = Boolean(options.localStream && options.remoteStream);
    }

    if (options.enableCoPilotWs) {
      this.connectCoPilotSocket(options);
    }

    if (recordableStream && typeof MediaRecorder !== 'undefined') {
      try {
        this.mediaRecorder = new MediaRecorder(recordableStream, { mimeType: this.mimeType });
      } catch {
        this.mediaRecorder = new MediaRecorder(recordableStream);
      }

      this.mediaRecorder.ondataavailable = (event: BlobEvent) => {
        if (!event.data || event.data.size === 0) return;
        this.chunks.push(event.data);
        if (this.coPilotSocket && this.coPilotSocket.readyState === WebSocket.OPEN) {
          this.coPilotSocket.send(event.data);
        }
      };

      this.mediaRecorder.start(options.chunkIntervalMs ?? 2000);
    }

    return this.getStatus();
  }

  private connectCoPilotSocket(options: ZeroTaxRecorderOptions): void {
    if (typeof WebSocket === 'undefined') return;
    try {
      const wsUrl = resolveCoPilotWsUrl(options.coPilotWsUrl);
      const ws = new WebSocket(wsUrl);
      this.coPilotSocket = ws;

      ws.onopen = () => {
        options.onCoPilotStateChange?.(true);
        ws.send(
          JSON.stringify({
            type: 'copilot.start',
            callSid: options.callSid,
            callerPhone: options.callerPhone,
            didE164: options.didE164,
            mimeType: this.mimeType,
            zeroTax: true,
          })
        );
      };

      ws.onmessage = (event) => {
        if (typeof event.data !== 'string') return;
        try {
          const msg = JSON.parse(event.data) as {
            type?: string;
            line?: LiveTranscriptLine;
            hint?: CoachingHint;
          };
          if (msg.type === 'transcript' && msg.line) {
            options.onTranscriptEvent?.(msg.line);
          } else if (msg.type === 'coaching_hint' && msg.hint) {
            options.onCoachingHint?.(msg.hint);
          }
        } catch {
          // Ignore non-JSON frames
        }
      };

      ws.onerror = () => {
        options.onCoPilotStateChange?.(false);
      };

      ws.onclose = () => {
        options.onCoPilotStateChange?.(false);
      };
    } catch {
      options.onCoPilotStateChange?.(false);
    }
  }

  getStatus(): ZeroTaxRecorderStatus {
    const bytesCaptured = this.chunks.reduce((sum, chunk) => sum + chunk.size, 0);
    return {
      isRecording:
        this.mediaRecorder?.state === 'recording' || (this.startedAtMs > 0 && this.options !== null),
      mimeType: this.mimeType,
      chunksCaptured: this.chunks.length,
      bytesCaptured,
      dualTrackMixed: this.dualTrackMixed,
      coPilotStreaming: Boolean(
        this.coPilotSocket && this.coPilotSocket.readyState === WebSocket.OPEN
      ),
      twilioRecordingCostUsd: 0,
      twilioMediaStreamCostUsd: 0,
    };
  }

  async stopAndUpload(): Promise<RecordingUploadResult | null> {
    const opts = this.options;
    if (!opts) return null;

    const durationSec = Math.max(1, Math.round((Date.now() - this.startedAtMs) / 1000));

    if (this.mediaRecorder && this.mediaRecorder.state !== 'inactive') {
      await new Promise<void>((resolve) => {
        if (!this.mediaRecorder) {
          resolve();
          return;
        }
        const recorder = this.mediaRecorder;
        recorder.onstop = () => resolve();
        try {
          recorder.stop();
        } catch {
          resolve();
        }
      });
    }

    const blob =
      this.chunks.length > 0
        ? new Blob(this.chunks, { type: this.mimeType })
        : new Blob(['RHIVE_ZERO_TAX_AUDIO_PLACEHOLDER'], { type: this.mimeType });

    const uploadFn = opts.uploadFn ?? apiClient.uploadZeroTaxRecording.bind(apiClient);
    const result = await uploadFn({
      blob,
      callSid: opts.callSid,
      callerPhone: opts.callerPhone,
      didE164: opts.didE164,
      durationSec,
      mimeType: this.mimeType,
    });

    this.cleanupResources();
    return result;
  }

  private cleanupResources(): void {
    if (this.coPilotSocket) {
      try {
        if (this.coPilotSocket.readyState === WebSocket.OPEN) {
          this.coPilotSocket.send(JSON.stringify({ type: 'copilot.stop' }));
        }
        this.coPilotSocket.close();
      } catch {
        // Ignore socket teardown errors
      }
      this.coPilotSocket = null;
    }

    if (this.audioContext) {
      try {
        void this.audioContext.close();
      } catch {
        // Ignore context close errors
      }
      this.audioContext = null;
    }

    this.destination = null;
    this.mediaRecorder = null;
    this.startedAtMs = 0;
    this.dualTrackMixed = false;
    this.options = null;
  }
}
