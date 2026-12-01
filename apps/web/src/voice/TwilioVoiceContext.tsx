import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { Call, Device } from '@twilio/voice-sdk';
import { apiClient } from '../api/client';
import { MOCK_COACHING_HINTS, MOCK_LIVE_TRANSCRIPT, MOCK_THREADS } from '../api/mockData';
import { useAuth } from '../auth/AuthContext';
import { ZeroTaxDualTrackRecorder, type ZeroTaxRecorderStatus } from './zeroTaxRecorder';
import type {
  CoachingHint,
  ContactThread,
  LiveTranscriptLine,
  RecordingUploadResult,
} from '../types/telephony';

export type VoiceCallStatus =
  | 'idle'
  | 'connecting'
  | 'ringing'
  | 'in-call'
  | 'on-hold'
  | 'handed-to-honey';

export interface AudioDeviceOption {
  deviceId: string;
  label: string;
  kind: 'audioinput' | 'audiooutput';
}

export interface ActiveCallMeta {
  callSid: string;
  contactName: string;
  phoneE164: string;
  didE164: string;
  direction: 'inbound' | 'outbound';
  isSimulated: boolean;
  thread?: ContactThread;
}

export interface TwilioVoiceContextValue {
  deviceState: 'offline_sim' | 'initializing' | 'registered' | 'error';
  callStatus: VoiceCallStatus;
  activeCallMeta: ActiveCallMeta | null;
  incomingCallMeta: ActiveCallMeta | null;
  isMuted: boolean;
  isOnHold: boolean;
  callDurationSec: number;
  selectedCallerId: string;
  setSelectedCallerId: (e164: string) => void;
  audioInputs: AudioDeviceOption[];
  audioOutputs: AudioDeviceOption[];
  selectedInputId: string;
  selectedOutputId: string;
  selectAudioInput: (deviceId: string) => Promise<void>;
  selectAudioOutput: (deviceId: string) => Promise<void>;
  refreshAudioDevices: () => Promise<void>;
  recorderStatus: ZeroTaxRecorderStatus;
  lastRecordingUpload: RecordingUploadResult | null;
  coPilotEnabled: boolean;
  setCoPilotEnabled: (enabled: boolean) => void;
  liveTranscript: LiveTranscriptLine[];
  coachingHints: CoachingHint[];
  acknowledgeHint: (hintId: string) => void;
  dialNumber: (phoneE164: string, contactName?: string, thread?: ContactThread) => Promise<void>;
  startSimulatedDemoCall: (thread?: ContactThread) => void;
  acceptIncomingCall: () => void;
  rejectIncomingCall: () => void;
  hangupCall: () => Promise<void>;
  toggleMute: () => void;
  toggleHold: () => void;
  sendDtmf: (digit: string) => void;
  handToHoneyAi: () => Promise<void>;
  voiceNotice: string | null;
}

const DEFAULT_RECORDER_STATUS: ZeroTaxRecorderStatus = {
  isRecording: false,
  mimeType: 'audio/webm',
  chunksCaptured: 0,
  bytesCaptured: 0,
  dualTrackMixed: false,
  coPilotStreaming: false,
  twilioRecordingCostUsd: 0,
  twilioMediaStreamCostUsd: 0,
};

const DEFAULT_AUDIO_INPUTS: AudioDeviceOption[] = [
  { deviceId: 'default', label: 'Default Mic (USB / Array)', kind: 'audioinput' },
  { deviceId: 'bt-shokz-mic', label: 'Shokz OpenComm2 Bluetooth Mic', kind: 'audioinput' },
];

const DEFAULT_AUDIO_OUTPUTS: AudioDeviceOption[] = [
  { deviceId: 'default', label: 'Default Speaker', kind: 'audiooutput' },
  { deviceId: 'bt-shokz-out', label: 'Shokz OpenComm2 Bluetooth Headset', kind: 'audiooutput' },
];

const TwilioVoiceContext = createContext<TwilioVoiceContextValue | undefined>(undefined);

export const TwilioVoiceProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const { twilioToken, assignedNumberIds, isAuthenticated } = useAuth();

  const deviceRef = useRef<Device | null>(null);
  const activeTwilioCallRef = useRef<Call | null>(null);
  const incomingTwilioCallRef = useRef<Call | null>(null);
  const recorderRef = useRef<ZeroTaxDualTrackRecorder>(new ZeroTaxDualTrackRecorder());

  const [deviceState, setDeviceState] = useState<
    'offline_sim' | 'initializing' | 'registered' | 'error'
  >('offline_sim');
  const [callStatus, setCallStatus] = useState<VoiceCallStatus>('idle');
  const [activeCallMeta, setActiveCallMeta] = useState<ActiveCallMeta | null>(null);
  const [incomingCallMeta, setIncomingCallMeta] = useState<ActiveCallMeta | null>(null);
  const [isMuted, setIsMuted] = useState(false);
  const [isOnHold, setIsOnHold] = useState(false);
  const [callDurationSec, setCallDurationSec] = useState(0);
  const [selectedCallerId, setSelectedCallerId] = useState<string>(
    assignedNumberIds[0] ?? '+18398676637'
  );
  const selectedCallerIdRef = useRef<string>(selectedCallerId);
  useEffect(() => {
    selectedCallerIdRef.current = selectedCallerId;
  }, [selectedCallerId]);
  const [audioInputs, setAudioInputs] = useState<AudioDeviceOption[]>(DEFAULT_AUDIO_INPUTS);
  const [audioOutputs, setAudioOutputs] = useState<AudioDeviceOption[]>(DEFAULT_AUDIO_OUTPUTS);
  const [selectedInputId, setSelectedInputId] = useState<string>('default');
  const [selectedOutputId, setSelectedOutputId] = useState<string>('default');
  const [recorderStatus, setRecorderStatus] =
    useState<ZeroTaxRecorderStatus>(DEFAULT_RECORDER_STATUS);
  const [lastRecordingUpload, setLastRecordingUpload] = useState<RecordingUploadResult | null>(
    null
  );
  const [coPilotEnabled, setCoPilotEnabled] = useState<boolean>(true);
  const [liveTranscript, setLiveTranscript] = useState<LiveTranscriptLine[]>(MOCK_LIVE_TRANSCRIPT);
  const [coachingHints, setCoachingHints] = useState<CoachingHint[]>(MOCK_COACHING_HINTS);
  const [voiceNotice, setVoiceNotice] = useState<string | null>(null);

  useEffect(() => {
    if (assignedNumberIds.length > 0 && !assignedNumberIds.includes(selectedCallerId)) {
      setSelectedCallerId(assignedNumberIds[0]);
    }
  }, [assignedNumberIds, selectedCallerId]);

  // Call duration timer stays mounted globally across all 4 views
  useEffect(() => {
    if (callStatus !== 'in-call' && callStatus !== 'on-hold') {
      return;
    }
    const timer = window.setInterval(() => {
      setCallDurationSec((s) => s + 1);
      setRecorderStatus(recorderRef.current.getStatus());
    }, 1000);
    return () => window.clearInterval(timer);
  }, [callStatus]);

  const refreshAudioDevices = useCallback(async () => {
    if (typeof navigator === 'undefined' || !navigator.mediaDevices?.enumerateDevices) {
      return;
    }
    try {
      const devices = await navigator.mediaDevices.enumerateDevices();
      const inputs = devices
        .filter((d) => d.kind === 'audioinput')
        .map((d, idx) => ({
          deviceId: d.deviceId || `in-${idx}`,
          label: d.label || `Microphone ${idx + 1}`,
          kind: 'audioinput' as const,
        }));
      const outputs = devices
        .filter((d) => d.kind === 'audiooutput')
        .map((d, idx) => ({
          deviceId: d.deviceId || `out-${idx}`,
          label: d.label || `Audio Output ${idx + 1}`,
          kind: 'audiooutput' as const,
        }));

      if (inputs.length > 0) setAudioInputs(inputs);
      if (outputs.length > 0) setAudioOutputs(outputs);
    } catch {
      // Retain default device placeholders when permissions not granted yet
    }
  }, []);

  useEffect(() => {
    void refreshAudioDevices();
  }, [refreshAudioDevices]);

  const startZeroTaxCapture = useCallback(
    (meta: ActiveCallMeta, call?: Call | null) => {
      const localStream = call?.getLocalStream?.() ?? null;
      const remoteStream = call?.getRemoteStream?.() ?? null;
      const status = recorderRef.current.start({
        callSid: meta.callSid,
        callerPhone: meta.phoneE164,
        didE164: meta.didE164,
        localStream,
        remoteStream,
        enableCoPilotWs: coPilotEnabled && !meta.isSimulated,
        onTranscriptEvent: (line) => {
          setLiveTranscript((prev) => [...prev, line]);
        },
        onCoachingHint: (hint) => {
          setCoachingHints((prev) => [hint, ...prev]);
        },
        onCoPilotStateChange: () => {
          setRecorderStatus(recorderRef.current.getStatus());
        },
      });
      setRecorderStatus(status);
    },
    [coPilotEnabled]
  );

  const finalizeZeroTaxCapture = useCallback(async () => {
    try {
      const uploaded = await recorderRef.current.stopAndUpload();
      if (uploaded) {
        setLastRecordingUpload(uploaded);
        setVoiceNotice(
          `Zero-Tax recording archived to Drive (${uploaded.durationSec}s · $0.00 Twilio fee)`
        );
      }
    } finally {
      setRecorderStatus(DEFAULT_RECORDER_STATUS);
    }
  }, []);

  const bindTwilioCallLifecycle = useCallback(
    (call: Call, meta: ActiveCallMeta) => {
      activeTwilioCallRef.current = call;
      setActiveCallMeta(meta);
      setCallDurationSec(0);
      setIsMuted(false);
      setIsOnHold(false);

      call.on('accept', () => {
        setCallStatus('in-call');
        startZeroTaxCapture(meta, call);
      });

      call.on('disconnect', () => {
        activeTwilioCallRef.current = null;
        setCallStatus('idle');
        setActiveCallMeta(null);
        setIsMuted(false);
        setIsOnHold(false);
        void finalizeZeroTaxCapture();
      });

      call.on('cancel', () => {
        activeTwilioCallRef.current = null;
        setCallStatus('idle');
        setActiveCallMeta(null);
        void finalizeZeroTaxCapture();
      });

      call.on('error', (err) => {
        setVoiceNotice(`WebRTC notice: ${err.message}`);
      });
    },
    [finalizeZeroTaxCapture, startZeroTaxCapture]
  );

  // Initialize global drop-proof @twilio/voice-sdk v2 Device once per auth session
  useEffect(() => {
    if (!isAuthenticated || !twilioToken) {
      setDeviceState('offline_sim');
      return;
    }

    let cancelled = false;
    setDeviceState('initializing');

    try {
      const device = new Device(twilioToken, {
        codecPreferences: [Call.Codec.Opus, Call.Codec.PCMU],
        closeProtection: true,
        logLevel: 1,
      });

      device.on('registered', () => {
        if (!cancelled) setDeviceState('registered');
      });

      device.on('error', (err) => {
        if (!cancelled) {
          setDeviceState('error');
          setVoiceNotice(`Twilio Device error: ${err.message}`);
        }
      });

      device.on('incoming', (call: Call) => {
        incomingTwilioCallRef.current = call;
        const from = (call.parameters?.From as string) || 'Unknown Caller';
        const callSid = (call.parameters?.CallSid as string) || `CA${Date.now()}`;
        const matchedThread = MOCK_THREADS.find((t) => t.phoneE164 === from);
        setIncomingCallMeta({
          callSid,
          contactName: matchedThread?.contactName ?? from,
          phoneE164: from,
          didE164: selectedCallerIdRef.current,
          direction: 'inbound',
          isSimulated: false,
          thread: matchedThread,
        });
        setCallStatus('ringing');
      });

      deviceRef.current = device;
      void device.register();

      return () => {
        cancelled = true;
        device.destroy();
        deviceRef.current = null;
      };
    } catch {
      setDeviceState('offline_sim');
      return undefined;
    }
  }, [isAuthenticated, twilioToken]);

  const dialNumber = useCallback(
    async (phoneE164: string, contactName?: string, thread?: ContactThread) => {
      const cleaned = phoneE164.trim();
      if (!cleaned) return;

      const matchedThread = thread ?? MOCK_THREADS.find((t) => t.phoneE164 === cleaned);
      const meta: ActiveCallMeta = {
        callSid: `CA${Date.now()}`,
        contactName: contactName || matchedThread?.contactName || cleaned,
        phoneE164: cleaned,
        didE164: selectedCallerId,
        direction: 'outbound',
        isSimulated: !deviceRef.current || deviceState !== 'registered',
        thread: matchedThread,
      };

      setVoiceNotice(null);
      setCallDurationSec(0);
      setIsMuted(false);
      setIsOnHold(false);

      if (deviceRef.current && deviceState === 'registered') {
        setCallStatus('connecting');
        const call = await deviceRef.current.connect({
          params: {
            To: cleaned,
            From: selectedCallerId,
            ZeroTaxRecording: 'client',
          },
        });
        bindTwilioCallLifecycle(call, meta);
      } else {
        // Offline / preview simulation so every control in LiveCoPilotView works seamlessly
        setActiveCallMeta(meta);
        setCallStatus('in-call');
        setLiveTranscript(MOCK_LIVE_TRANSCRIPT);
        setCoachingHints(MOCK_COACHING_HINTS);
        startZeroTaxCapture(meta, null);
        setVoiceNotice(`Connected via Sovereign Preview Bridge · Caller ID ${selectedCallerId}`);
      }
    },
    [bindTwilioCallLifecycle, deviceState, selectedCallerId, startZeroTaxCapture]
  );

  const startSimulatedDemoCall = useCallback(
    (thread?: ContactThread) => {
      const target = thread ?? MOCK_THREADS[0];
      void dialNumber(target.phoneE164, target.contactName, target);
    },
    [dialNumber]
  );

  const acceptIncomingCall = useCallback(() => {
    const call = incomingTwilioCallRef.current;
    const meta = incomingCallMeta;
    if (!meta) return;
    setIncomingCallMeta(null);
    incomingTwilioCallRef.current = null;

    if (call) {
      call.accept();
      bindTwilioCallLifecycle(call, meta);
    } else {
      setActiveCallMeta(meta);
      setCallStatus('in-call');
      startZeroTaxCapture(meta, null);
    }
  }, [bindTwilioCallLifecycle, incomingCallMeta, startZeroTaxCapture]);

  const rejectIncomingCall = useCallback(() => {
    if (incomingTwilioCallRef.current) {
      incomingTwilioCallRef.current.reject();
      incomingTwilioCallRef.current = null;
    }
    setIncomingCallMeta(null);
    setCallStatus('idle');
  }, []);

  const hangupCall = useCallback(async () => {
    if (activeTwilioCallRef.current) {
      activeTwilioCallRef.current.disconnect();
      activeTwilioCallRef.current = null;
    }
    setCallStatus('idle');
    setActiveCallMeta(null);
    setIsMuted(false);
    setIsOnHold(false);
    await finalizeZeroTaxCapture();
  }, [finalizeZeroTaxCapture]);

  const toggleMute = useCallback(() => {
    if (callStatus === 'idle') return;
    setIsMuted((prev) => {
      const next = !prev;
      activeTwilioCallRef.current?.mute(next);
      return next;
    });
  }, [callStatus]);

  const toggleHold = useCallback(() => {
    if (callStatus !== 'in-call' && callStatus !== 'on-hold') return;
    setIsOnHold((prev) => {
      const next = !prev;
      setCallStatus(next ? 'on-hold' : 'in-call');
      activeTwilioCallRef.current?.mute(next || isMuted);
      return next;
    });
  }, [callStatus, isMuted]);

  const sendDtmf = useCallback((digit: string) => {
    activeTwilioCallRef.current?.sendDigits(digit);
  }, []);

  const handToHoneyAi = useCallback(async () => {
    if (!activeCallMeta) return;
    setCallStatus('handed-to-honey');
    const res = await apiClient.handoffCallToHoney({
      callSid: activeCallMeta.callSid,
      callerPhone: activeCallMeta.phoneE164,
      reason: 'rep_1tap_handoff',
    });
    setLiveTranscript((prev) => [
      ...prev,
      {
        id: `lt-honey-${Date.now()}`,
        speaker: 'honey',
        speakerName: 'Honey AI (Gemini 3.8 Live)',
        text: `Hey ${activeCallMeta.contactName.split(' ')[0]}, it's Honey back with you—Michael handed the schedule over so we can lock your certified quote right now.`,
        timestamp: `${String(Math.floor(callDurationSec / 60)).padStart(2, '0')}:${String(callDurationSec % 60).padStart(2, '0')}`,
        isFinal: true,
      },
    ]);
    setVoiceNotice(res.handoffStatus);
  }, [activeCallMeta, callDurationSec]);

  const selectAudioInput = useCallback(async (deviceId: string) => {
    setSelectedInputId(deviceId);
    if (deviceRef.current?.audio?.setInputDevice) {
      try {
        await deviceRef.current.audio.setInputDevice(deviceId);
      } catch {
        // Ignore when running offline simulation
      }
    }
  }, []);

  const selectAudioOutput = useCallback(async (deviceId: string) => {
    setSelectedOutputId(deviceId);
    if (deviceRef.current?.audio?.speakerDevices?.set) {
      try {
        await deviceRef.current.audio.speakerDevices.set(deviceId);
      } catch {
        // Ignore when running offline simulation
      }
    }
  }, []);

  const acknowledgeHint = useCallback((hintId: string) => {
    setCoachingHints((prev) =>
      prev.map((h) => (h.id === hintId ? { ...h, acknowledged: !h.acknowledged } : h))
    );
  }, []);

  const value = useMemo<TwilioVoiceContextValue>(
    () => ({
      deviceState,
      callStatus,
      activeCallMeta,
      incomingCallMeta,
      isMuted,
      isOnHold,
      callDurationSec,
      selectedCallerId,
      setSelectedCallerId,
      audioInputs,
      audioOutputs,
      selectedInputId,
      selectedOutputId,
      selectAudioInput,
      selectAudioOutput,
      refreshAudioDevices,
      recorderStatus,
      lastRecordingUpload,
      coPilotEnabled,
      setCoPilotEnabled,
      liveTranscript,
      coachingHints,
      acknowledgeHint,
      dialNumber,
      startSimulatedDemoCall,
      acceptIncomingCall,
      rejectIncomingCall,
      hangupCall,
      toggleMute,
      toggleHold,
      sendDtmf,
      handToHoneyAi,
      voiceNotice,
    }),
    [
      deviceState,
      callStatus,
      activeCallMeta,
      incomingCallMeta,
      isMuted,
      isOnHold,
      callDurationSec,
      selectedCallerId,
      audioInputs,
      audioOutputs,
      selectedInputId,
      selectedOutputId,
      selectAudioInput,
      selectAudioOutput,
      refreshAudioDevices,
      recorderStatus,
      lastRecordingUpload,
      coPilotEnabled,
      liveTranscript,
      coachingHints,
      acknowledgeHint,
      dialNumber,
      startSimulatedDemoCall,
      acceptIncomingCall,
      rejectIncomingCall,
      hangupCall,
      toggleMute,
      toggleHold,
      sendDtmf,
      handToHoneyAi,
      voiceNotice,
    ]
  );

  return <TwilioVoiceContext.Provider value={value}>{children}</TwilioVoiceContext.Provider>;
};

export function useTwilioVoice(): TwilioVoiceContextValue {
  const ctx = useContext(TwilioVoiceContext);
  if (!ctx) {
    throw new Error('useTwilioVoice must be used inside <TwilioVoiceProvider>');
  }
  return ctx;
}
