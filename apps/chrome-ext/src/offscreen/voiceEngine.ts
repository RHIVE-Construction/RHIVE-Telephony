import { Device, type Call } from '@twilio/voice-sdk';
import { ZeroTaxOffscreenRecorder } from './dualTrackRecorder';
import { formatPhoneDisplay } from '../shared/phone';
import {
  DEFAULT_API_BASE_URL,
  type ActiveCallState,
  type DeviceRegistrationState,
  type ExtensionMessage,
  type PresenceMode,
} from '../shared/types';

export interface OffscreenConfig {
  voiceToken: string | null;
  authToken: string | null;
  apiBaseUrl: string;
  userUid: string | null;
  defaultCallerId: string | null;
  presenceMode: PresenceMode;
  demoMode: boolean;
}

export interface OffscreenVoiceEngineDeps {
  emitEvent: (message: ExtensionMessage) => void;
  deviceFactory?: (token: string) => Device;
  recorder?: ZeroTaxOffscreenRecorder;
}

/**
 * Hidden MV3 Offscreen Drop-Proof WebRTC Engine.
 * Hosts `@twilio/voice-sdk` v2 `Device` so active calls survive tab navigation,
 * Gmail reloads, and Chrome Side Panel close/reopen.
 */
export class OffscreenVoiceEngine {
  private readonly emitEvent: (message: ExtensionMessage) => void;
  private readonly deviceFactory: (token: string) => Device;
  private readonly recorder: ZeroTaxOffscreenRecorder;

  private device: Device | null = null;
  private currentCall: Call | null = null;
  private activeCallState: ActiveCallState | null = null;
  private deviceState: DeviceRegistrationState = 'uninitialized';
  private config: OffscreenConfig = {
    voiceToken: null,
    authToken: null,
    apiBaseUrl: DEFAULT_API_BASE_URL,
    userUid: null,
    defaultCallerId: '+18398676637',
    presenceMode: 'ring_me',
    demoMode: false,
  };
  private demoTimers: number[] = [];

  constructor(deps: OffscreenVoiceEngineDeps) {
    this.emitEvent = deps.emitEvent;
    this.deviceFactory =
      deps.deviceFactory ??
      ((token: string) =>
        new Device(token, {
          codecPreferences: ['opus' as Call.Codec, 'pcmu' as Call.Codec],
          closeProtection: false,
          enableImprovedSignalingErrorPrecision: true,
        }));
    this.recorder = deps.recorder ?? new ZeroTaxOffscreenRecorder();
  }

  async initDevice(nextConfig: OffscreenConfig): Promise<void> {
    const prevToken = this.config.voiceToken;
    this.config = { ...nextConfig };

    if (nextConfig.demoMode) {
      this.setDeviceState('demo', null);
      return;
    }

    if (!nextConfig.voiceToken) {
      this.setDeviceState('uninitialized', 'Waiting for Twilio Voice Access Token');
      return;
    }

    // Preserve active WebRTC calls when updating token or Caller ID
    if (this.device) {
      if (prevToken !== nextConfig.voiceToken) {
        try {
          this.device.updateToken(nextConfig.voiceToken);
        } catch (err) {
          this.setDeviceState(
            'error',
            err instanceof Error ? err.message : 'Failed to refresh voice token'
          );
        }
      }
      return;
    }

    this.setDeviceState('registering', null);
    try {
      const device = this.deviceFactory(nextConfig.voiceToken);
      this.device = device;

      device.on('registered', () => {
        this.setDeviceState('registered', null);
      });

      device.on('error', (twilioError: { message?: string }) => {
        this.setDeviceState('error', twilioError?.message || 'Twilio Voice Device error');
      });

      device.on('incoming', (call: Call) => {
        this.handleIncomingTwilioCall(call);
      });

      await device.register();
    } catch (err) {
      this.setDeviceState(
        'error',
        err instanceof Error ? err.message : 'Unable to register Twilio Voice Device'
      );
    }
  }

  syncPresence(presenceMode: PresenceMode): void {
    this.config = { ...this.config, presenceMode };
  }

  private handleIncomingTwilioCall(call: Call): void {
    this.currentCall = call;
    const params = call.parameters ?? {};
    const custom = call.customParameters ?? new Map<string, string>();
    const callerPhone = String(params.From || custom.get('callerPhone') || 'Unknown');
    const didE164 = String(
      params.To || custom.get('didE164') || this.config.defaultCallerId || '+18398676637'
    );
    const callSid = String(params.CallSid || `CA_${Date.now()}`);
    const callerName = String(custom.get('callerName') || formatPhoneDisplay(callerPhone));
    const aiSummary = custom.get('aiSummary') ?? null;
    const driveFolderUrl = custom.get('driveFolderUrl') ?? null;

    this.activeCallState = {
      callSid,
      direction: 'inbound',
      status: 'ringing',
      callerPhone,
      callerName,
      didE164,
      startedAtMs: Date.now(),
      answeredAtMs: null,
      muted: false,
      onHold: false,
      aiSummary,
      driveFolderUrl,
    };

    this.bindCallLifecycleEvents(call);

    this.emitEvent({
      type: 'INCOMING_CALL',
      target: 'background',
      payload: {
        callSid,
        callerPhone,
        callerName,
        didE164,
        aiSummary,
        driveFolderUrl,
      },
    });
    this.broadcastActiveCall();
  }

  private bindCallLifecycleEvents(call: Call): void {
    call.on('accept', () => {
      if (this.activeCallState) {
        this.activeCallState = {
          ...this.activeCallState,
          status: 'in_progress',
          answeredAtMs: Date.now(),
        };
        this.broadcastActiveCall();
        this.startZeroTaxRecording(call, this.activeCallState);
      }
    });

    const finalize = () => {
      void this.finalizeActiveCall();
    };

    call.on('disconnect', finalize);
    call.on('cancel', finalize);
    call.on('reject', finalize);
    call.on('error', finalize);
  }

  private startZeroTaxRecording(call: Call | null, callState: ActiveCallState): void {
    const localStream = call?.getLocalStream?.() ?? null;
    const remoteStream = call?.getRemoteStream?.() ?? null;

    this.recorder.start({
      callSid: callState.callSid,
      callerPhone: callState.callerPhone,
      didE164: callState.didE164,
      assignedUid: this.config.userUid,
      apiBaseUrl: this.config.apiBaseUrl,
      authToken: this.config.authToken,
      demoMode: this.config.demoMode,
      localStream,
      remoteStream,
      enableCoPilotWs: true,
      onStatusChange: (status) => {
        this.emitEvent({
          type: 'RECORDER_STATUS',
          target: 'background',
          payload: { recorder: status },
        });
      },
      onDossier: (dossier) => {
        this.emitEvent({
          type: 'CALLER_DOSSIER',
          target: 'background',
          payload: { dossier },
        });
      },
      onTranscript: (turn) => {
        this.emitEvent({
          type: 'TRANSCRIPT_EVENT',
          target: 'background',
          payload: { turn },
        });
      },
      onHint: (hint) => {
        this.emitEvent({
          type: 'COPILOT_HINT',
          target: 'background',
          payload: { hint },
        });
      },
    });
  }

  async placeCall(params: { to: string; from: string; contactName?: string }): Promise<void> {
    if (this.config.demoMode) {
      this.startDemoCall('outbound', params.to, params.from, params.contactName);
      return;
    }

    if (!this.device) {
      this.setDeviceState('error', 'Twilio Voice Device is not registered.');
      return;
    }

    const callSid = `CA_OUT_${Date.now()}`;
    this.activeCallState = {
      callSid,
      direction: 'outbound',
      status: 'connecting',
      callerPhone: params.to,
      callerName: params.contactName || formatPhoneDisplay(params.to),
      didE164: params.from,
      startedAtMs: Date.now(),
      answeredAtMs: null,
      muted: false,
      onHold: false,
    };
    this.broadcastActiveCall();

    try {
      const call = await this.device.connect({
        params: {
          To: params.to,
          From: params.from,
        },
      });
      this.currentCall = call;
      const realSid = call.parameters?.CallSid;
      if (realSid && this.activeCallState) {
        this.activeCallState = { ...this.activeCallState, callSid: String(realSid) };
      }
      this.bindCallLifecycleEvents(call);
      this.broadcastActiveCall();
    } catch (err) {
      this.activeCallState = null;
      this.broadcastActiveCall();
      this.setDeviceState(
        'error',
        err instanceof Error ? err.message : 'Outbound WebRTC connect failed'
      );
    }
  }

  acceptIncoming(): void {
    if (this.config.demoMode && this.activeCallState?.status === 'ringing') {
      this.activeCallState = {
        ...this.activeCallState,
        status: 'in_progress',
        answeredAtMs: Date.now(),
      };
      this.broadcastActiveCall();
      this.emitDemoCopilotStream(this.activeCallState);
      return;
    }
    this.currentCall?.accept();
  }

  rejectIncoming(): void {
    if (this.config.demoMode) {
      void this.finalizeActiveCall();
      return;
    }
    this.currentCall?.reject();
    void this.finalizeActiveCall();
  }

  hangup(): void {
    if (this.currentCall) {
      try {
        this.currentCall.disconnect();
      } catch {
        // ignore
      }
    }
    void this.finalizeActiveCall();
  }

  setMute(muted: boolean): void {
    this.currentCall?.mute(muted);
    if (this.activeCallState) {
      this.activeCallState = { ...this.activeCallState, muted };
      this.broadcastActiveCall();
    }
  }

  setHold(onHold: boolean): void {
    // Mute local mic and pause remote audio track cleanly on hold
    this.currentCall?.mute(onHold || Boolean(this.activeCallState?.muted));
    const remoteStream = this.currentCall?.getRemoteStream?.();
    if (remoteStream) {
      for (const track of remoteStream.getAudioTracks()) {
        track.enabled = !onHold;
      }
    }
    if (this.activeCallState) {
      this.activeCallState = {
        ...this.activeCallState,
        onHold,
        status: onHold ? 'on_hold' : 'in_progress',
      };
      this.broadcastActiveCall();
    }
  }

  sendDigits(digits: string): void {
    this.currentCall?.sendDigits(digits);
  }

  simulateDemoIncoming(): void {
    if (!this.config.demoMode) return;
    this.startDemoCall(
      'inbound',
      '+18015550142',
      this.config.defaultCallerId || '+18398676637',
      'Chad Evenhuis'
    );
  }

  private startDemoCall(
    direction: 'inbound' | 'outbound',
    callerPhone: string,
    didE164: string,
    contactName?: string
  ): void {
    this.clearDemoTimers();
    const callSid = `CA_DEMO_${Date.now()}`;
    const name = contactName || formatPhoneDisplay(callerPhone);
    const aiSummary =
      'Pre-1972 Salt Lake bungalow — asking about wind-damage inspection & Duration FLEX quote';
    const driveFolderUrl =
      'https://drive.google.com/drive/folders/12lBD5utLPAq00gF-SWMwUQtyCyAMFO_3';

    this.activeCallState = {
      callSid,
      direction,
      status: direction === 'inbound' ? 'ringing' : 'in_progress',
      callerPhone,
      callerName: name,
      didE164,
      startedAtMs: Date.now(),
      answeredAtMs: direction === 'outbound' ? Date.now() : null,
      muted: false,
      onHold: false,
      aiSummary,
      driveFolderUrl,
    };

    if (direction === 'inbound') {
      this.emitEvent({
        type: 'INCOMING_CALL',
        target: 'background',
        payload: {
          callSid,
          callerPhone,
          callerName: name,
          didE164,
          aiSummary,
          driveFolderUrl,
        },
      });
    } else {
      this.emitDemoCopilotStream(this.activeCallState);
    }

    this.broadcastActiveCall();
  }

  private emitDemoCopilotStream(callState: ActiveCallState): void {
    this.emitEvent({
      type: 'CALLER_DOSSIER',
      target: 'background',
      payload: {
        dossier: {
          callerPhone: callState.callerPhone,
          name: callState.callerName,
          driveFolderUrl:
            callState.driveFolderUrl ||
            'https://drive.google.com/drive/folders/12lBD5utLPAq00gF-SWMwUQtyCyAMFO_3',
          pastCallsCount: 3,
          discProfile: 'High-D (Direct · Bottom-Line)',
          address: '1942 E Sunnyside Ave, Salt Lake City, UT',
          stormNotes: '1964 build — verify 1x6 slat board decking before final quote',
          aiSummary: callState.aiSummary,
          vip: true,
        },
      },
    });

    this.emitEvent({
      type: 'RECORDER_STATUS',
      target: 'background',
      payload: {
        recorder: {
          isRecording: true,
          dualTrackMixed: true,
          mimeType: 'audio/webm;codecs=opus',
          chunksCaptured: 1,
          bytesCaptured: 16384,
          coPilotStreaming: true,
          twilioRecordingFeeUsd: 0,
          twilioMediaStreamFeeUsd: 0,
          lastUploadUrl: null,
          lastUploadError: null,
        },
      },
    });

    this.emitEvent({
      type: 'TRANSCRIPT_EVENT',
      target: 'background',
      payload: {
        turn: {
          id: `tr-demo-1-${Date.now()}`,
          speaker: 'caller',
          text: 'Our home was built in 1964 and the adjuster wants to know if you can negotiate our insurance claim directly.',
          timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
        },
      },
    });

    const t1 = globalThis.setTimeout(() => {
      if (!this.activeCallState) return;
      this.emitEvent({
        type: 'COPILOT_HINT',
        target: 'background',
        payload: {
          hint: {
            id: `hint-uppa-${Date.now()}`,
            category: 'Utah UPPA Compliance',
            title: 'Never negotiate insurance claims (UPPA)',
            guidance:
              'State clearly: RHIVE documents roof damage with forensic photos & scope specs, while the homeowner communicates directly with their carrier.',
            severity: 'critical',
            timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
          },
        },
      });
      this.emitEvent({
        type: 'COPILOT_HINT',
        target: 'background',
        payload: {
          hint: {
            id: `hint-deck-${Date.now()}`,
            category: 'Pre-1972 Slat Board',
            title: '1964 Home — Check Decking & Code Re-Sheet',
            guidance:
              'Flag potential spaced 1x6 slat boards; Owens Corning Duration FLEX requires solid OSB/plywood decking for full wind & manufacturer warranty.',
            severity: 'warning',
            timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
          },
        },
      });
    }, 350) as unknown as number;

    this.demoTimers.push(t1);
  }

  private clearDemoTimers(): void {
    for (const id of this.demoTimers) {
      globalThis.clearTimeout(id);
    }
    this.demoTimers = [];
  }

  private async finalizeActiveCall(): Promise<void> {
    this.clearDemoTimers();
    this.currentCall = null;
    this.activeCallState = null;
    this.broadcastActiveCall();
    await this.recorder.stopAndUpload();
    this.emitEvent({
      type: 'RECORDER_STATUS',
      target: 'background',
      payload: { recorder: this.recorder.getStatus() },
    });
  }

  private setDeviceState(state: DeviceRegistrationState, error: string | null): void {
    this.deviceState = state;
    this.emitEvent({
      type: 'DEVICE_STATUS',
      target: 'background',
      payload: { state, error },
    });
  }

  private broadcastActiveCall(): void {
    this.emitEvent({
      type: 'CALL_STATE_UPDATE',
      target: 'background',
      payload: { activeCall: this.activeCallState ? { ...this.activeCallState } : null },
    });
  }

  getDeviceState(): DeviceRegistrationState {
    return this.deviceState;
  }

  destroy(): void {
    this.clearDemoTimers();
    try {
      this.device?.destroy();
    } catch {
      // ignore
    }
    this.device = null;
    this.currentCall = null;
    this.activeCallState = null;
  }
}
