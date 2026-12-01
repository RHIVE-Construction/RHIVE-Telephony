import React from 'react';
import {
  Mic,
  MicOff,
  Pause,
  Play,
  PhoneOff,
  Bot,
  FolderOpen,
  Headphones,
  Radio,
  ShieldCheck,
  Sparkles,
  CheckCircle2,
  ExternalLink,
  PhoneCall,
} from 'lucide-react';
import { MOCK_THREADS } from '../api/mockData';
import { useTwilioVoice } from '../voice/TwilioVoiceContext';

function formatClock(sec: number): string {
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

export const LiveCoPilotView: React.FC = () => {
  const {
    callStatus,
    activeCallMeta,
    isMuted,
    isOnHold,
    callDurationSec,
    audioInputs,
    audioOutputs,
    selectedInputId,
    selectedOutputId,
    selectAudioInput,
    selectAudioOutput,
    recorderStatus,
    lastRecordingUpload,
    coPilotEnabled,
    setCoPilotEnabled,
    liveTranscript,
    coachingHints,
    acknowledgeHint,
    startSimulatedDemoCall,
    toggleMute,
    toggleHold,
    handToHoneyAi,
    hangupCall,
    voiceNotice,
  } = useTwilioVoice();

  const contextThread = activeCallMeta?.thread ?? MOCK_THREADS[0];
  const isCallActive = callStatus !== 'idle' && Boolean(activeCallMeta);

  return (
    <div className="h-full flex flex-col min-h-0 p-5 gap-4 overflow-y-auto">
      {/* Top Call Telemetry Strip */}
      <section className="rounded-2xl border border-zinc-800 bg-zinc-900/70 p-4 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div className="flex items-center gap-3.5">
          <div
            className={`h-11 w-11 rounded-2xl flex items-center justify-center border ${
              isCallActive
                ? 'border-emerald-500/40 bg-emerald-500/15 text-emerald-400'
                : 'border-zinc-800 bg-zinc-950 text-zinc-500'
            }`}
          >
            <Headphones className="h-5 w-5" />
          </div>
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="text-base font-bold text-white">
                {isCallActive && activeCallMeta
                  ? activeCallMeta.contactName
                  : 'Live Co-Pilot Cockpit — Standby'}
              </h1>
              {isCallActive && (
                <span className="inline-flex items-center gap-1.5 rounded-full border border-emerald-500/40 bg-emerald-500/10 px-2.5 py-0.5 font-mono text-[10px] font-bold text-emerald-300">
                  <span className="h-1.5 w-1.5 rounded-full bg-emerald-400 emerald-pulse" />
                  {callStatus.toUpperCase()} · {formatClock(callDurationSec)}
                </span>
              )}
              <span className="inline-flex items-center gap-1 rounded-full border border-emerald-500/30 bg-zinc-950 px-2.5 py-0.5 font-mono text-[10px] text-emerald-400">
                <ShieldCheck className="h-3 w-3" />
                Zero-Tax Dual-Track ($0.00/m)
              </span>
            </div>
            <div className="mt-0.5 flex flex-wrap items-center gap-3 text-xs font-mono text-zinc-400">
              <span>
                {isCallActive && activeCallMeta
                  ? `${activeCallMeta.phoneE164} via ${activeCallMeta.didE164}`
                  : 'WebRTC Device persists across all views without dropping audio.'}
              </span>
              {recorderStatus.isRecording && (
                <span className="text-emerald-400">
                  ● MediaRecorder ({recorderStatus.mimeType}) &rarr; Drive
                </span>
              )}
            </div>
          </div>
        </div>

        {/* Action Dock */}
        <div className="flex flex-wrap items-center gap-2">
          {!isCallActive ? (
            <button
              type="button"
              data-testid="launch-demo-call-btn"
              onClick={() => startSimulatedDemoCall(MOCK_THREADS[0])}
              className="inline-flex items-center gap-2 rounded-xl bg-[#EC028B] hover:bg-[#d4027d] px-4 py-2.5 text-xs font-bold text-white rhive-glow-sm cursor-pointer"
            >
              <PhoneCall className="h-4 w-4" />
              <span>Start Live Co-Pilot Call ({MOCK_THREADS[0].contactName})</span>
            </button>
          ) : (
            <>
              <button
                type="button"
                onClick={toggleMute}
                className={`inline-flex items-center gap-1.5 rounded-xl border px-3.5 py-2.5 text-xs font-semibold transition cursor-pointer ${
                  isMuted
                    ? 'border-amber-500/50 bg-amber-500/15 text-amber-300'
                    : 'border-zinc-700 bg-zinc-950 text-zinc-200 hover:border-zinc-500'
                }`}
              >
                {isMuted ? <MicOff className="h-4 w-4" /> : <Mic className="h-4 w-4" />}
                <span>{isMuted ? 'Unmute' : 'Mute'}</span>
                <kbd className="font-mono text-[10px] text-zinc-500">M</kbd>
              </button>

              <button
                type="button"
                onClick={toggleHold}
                className={`inline-flex items-center gap-1.5 rounded-xl border px-3.5 py-2.5 text-xs font-semibold transition cursor-pointer ${
                  isOnHold
                    ? 'border-amber-500/50 bg-amber-500/15 text-amber-300'
                    : 'border-zinc-700 bg-zinc-950 text-zinc-200 hover:border-zinc-500'
                }`}
              >
                {isOnHold ? <Play className="h-4 w-4" /> : <Pause className="h-4 w-4" />}
                <span>{isOnHold ? 'Resume' : 'Hold'}</span>
              </button>

              <button
                type="button"
                data-testid="hand-to-honey-btn"
                onClick={() => void handToHoneyAi()}
                className="inline-flex items-center gap-1.5 rounded-xl bg-[#EC028B] hover:bg-[#d4027d] px-4 py-2.5 text-xs font-bold text-white rhive-glow-sm transition cursor-pointer"
              >
                <Bot className="h-4 w-4" />
                <span>Hand to Honey AI</span>
              </button>

              <button
                type="button"
                onClick={() => void hangupCall()}
                className="inline-flex items-center gap-1.5 rounded-xl bg-rose-600 hover:bg-rose-500 px-3.5 py-2.5 text-xs font-bold text-white transition cursor-pointer"
              >
                <PhoneOff className="h-4 w-4" />
                <span>End &amp; Archive</span>
              </button>
            </>
          )}
        </div>
      </section>

      {voiceNotice && (
        <div className="rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-4 py-2 text-xs font-mono text-emerald-200 flex items-center justify-between">
          <span>{voiceNotice}</span>
          {lastRecordingUpload && (
            <a
              href={lastRecordingUpload.recordingDriveUrl}
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-1 text-emerald-300 underline"
            >
              <span>Drive Archive ($0.00)</span>
              <ExternalLink className="h-3 w-3" />
            </a>
          )}
        </div>
      )}

      {/* Main Split Grid: Transcript (Left 7) + Context & Coaching (Right 5) */}
      <div className="flex-1 grid grid-cols-1 xl:grid-cols-12 gap-4 min-h-0">
        {/* Left: Real-Time Dual-Speaker Transcript + Bluetooth Audio Bar */}
        <div className="xl:col-span-7 rounded-2xl border border-zinc-800 bg-zinc-900/50 flex flex-col min-h-[380px]">
          <div className="px-4 py-3 border-b border-zinc-800/80 flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Radio className="h-4 w-4 text-[#EC028B]" />
              <h2 className="text-xs font-bold uppercase tracking-wider text-zinc-200">
                Real-Time Dual-Speaker Transcript
              </h2>
            </div>

            <label className="inline-flex items-center gap-2 text-[11px] font-mono text-zinc-400 cursor-pointer">
              <input
                type="checkbox"
                checked={coPilotEnabled}
                onChange={(e) => setCoPilotEnabled(e.target.checked)}
                className="accent-[#EC028B]"
              />
              <span>/ws/copilot Stream ($0.00/m Twilio Media Stream)</span>
            </label>
          </div>

          <div className="flex-1 overflow-y-auto p-4 space-y-3">
            {liveTranscript.map((line) => {
              const isRep = line.speaker === 'rep';
              const isHoney = line.speaker === 'honey';
              return (
                <div
                  key={line.id}
                  className={`rounded-xl border p-3.5 space-y-1 ${
                    isHoney
                      ? 'border-[#EC028B]/40 bg-[#EC028B]/10'
                      : isRep
                        ? 'border-zinc-700/80 bg-zinc-900/90 ml-6'
                        : 'border-zinc-800 bg-zinc-950/90 mr-6'
                  }`}
                >
                  <div className="flex items-center justify-between text-[11px] font-mono">
                    <span
                      className={
                        isHoney
                          ? 'text-[#ff73c6] font-bold'
                          : isRep
                            ? 'text-emerald-400 font-semibold'
                            : 'text-zinc-300 font-semibold'
                      }
                    >
                      {line.speakerName}
                    </span>
                    <span className="text-zinc-600">{line.timestamp}</span>
                  </div>
                  <p className="text-xs text-zinc-100 leading-relaxed">{line.text}</p>
                </div>
              );
            })}
          </div>

          {/* Bluetooth / Audio Device Selector */}
          <div className="p-3.5 border-t border-zinc-800/80 bg-zinc-950/80 grid grid-cols-1 md:grid-cols-2 gap-3 rounded-b-2xl">
            <div className="space-y-1">
              <label
                htmlFor="audio-input-select"
                className="block font-mono text-[10px] uppercase text-zinc-500"
              >
                Microphone / Bluetooth Input
              </label>
              <select
                id="audio-input-select"
                value={selectedInputId}
                onChange={(e) => void selectAudioInput(e.target.value)}
                className="w-full rounded-lg border border-zinc-800 bg-zinc-900 px-2.5 py-1.5 font-mono text-xs text-zinc-200 focus:border-[#EC028B] focus:outline-none"
              >
                {audioInputs.map((dev) => (
                  <option key={dev.deviceId} value={dev.deviceId}>
                    {dev.label}
                  </option>
                ))}
              </select>
            </div>
            <div className="space-y-1">
              <label
                htmlFor="audio-output-select"
                className="block font-mono text-[10px] uppercase text-zinc-500"
              >
                Speaker / Bluetooth Headset Output
              </label>
              <select
                id="audio-output-select"
                value={selectedOutputId}
                onChange={(e) => void selectAudioOutput(e.target.value)}
                className="w-full rounded-lg border border-zinc-800 bg-zinc-900 px-2.5 py-1.5 font-mono text-xs text-zinc-200 focus:border-[#EC028B] focus:outline-none"
              >
                {audioOutputs.map((dev) => (
                  <option key={dev.deviceId} value={dev.deviceId}>
                    {dev.label}
                  </option>
                ))}
              </select>
            </div>
          </div>
        </div>

        {/* Right: Homeowner Google Drive Context Card + Silent Objection Coaching */}
        <div className="xl:col-span-5 flex flex-col gap-4">
          {/* Homeowner Google Drive Project Folder & Past-Call Context Card */}
          <section className="rounded-2xl border border-zinc-800 bg-zinc-900/60 p-4 space-y-3">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <FolderOpen className="h-4 w-4 text-emerald-400" />
                <h2 className="text-xs font-bold uppercase tracking-wider text-zinc-200">
                  Google Drive Project &amp; Past-Call Context
                </h2>
              </div>
              {contextThread.discProfile && (
                <span className="rounded-md border border-[#EC028B]/40 bg-[#EC028B]/15 px-2 py-0.5 font-mono text-[10px] font-bold text-[#ff73c6]">
                  DISC-{contextThread.discProfile}
                </span>
              )}
            </div>

            <div className="rounded-xl border border-zinc-800 bg-zinc-950/90 p-3 space-y-2">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-bold text-white">{contextThread.contactName}</span>
                <span className="font-mono text-[10px] text-emerald-400">
                  {contextThread.leadStage}
                </span>
              </div>
              <div className="font-mono text-[11px] text-zinc-400">
                {contextThread.propertyAddress ?? 'Address pending verification'}
              </div>
              {contextThread.driveFolderUrl && (
                <a
                  href={contextThread.driveFolderUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-2.5 py-1.5 font-mono text-[11px] text-emerald-300 hover:bg-emerald-500/20 transition"
                >
                  <FolderOpen className="h-3.5 w-3.5" />
                  <span className="truncate">{contextThread.driveFolderName}</span>
                  <ExternalLink className="h-3 w-3 shrink-0" />
                </a>
              )}
            </div>

            <div className="space-y-1.5">
              <div className="font-mono text-[10px] uppercase text-zinc-500">
                Prior Honey AI Intake Summary
              </div>
              {contextThread.entries.slice(0, 2).map((entry) => (
                <div
                  key={entry.id}
                  className="rounded-xl border border-zinc-800/80 bg-zinc-950/60 px-3 py-2 text-xs text-zinc-300"
                >
                  <span className="font-mono text-[10px] text-zinc-500 mr-2">
                    {entry.timestamp}
                  </span>
                  {entry.summary}
                </div>
              ))}
            </div>
          </section>

          {/* Silent Objection Coaching Hints */}
          <section className="flex-1 rounded-2xl border border-zinc-800 bg-zinc-900/60 p-4 space-y-3">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <Sparkles className="h-4 w-4 text-[#EC028B]" />
                <h2 className="text-xs font-bold uppercase tracking-wider text-zinc-200">
                  Silent Objection Coaching Hints
                </h2>
              </div>
              <span className="font-mono text-[10px] text-zinc-500">REP EYES ONLY</span>
            </div>

            <div className="space-y-2.5">
              {coachingHints.map((hint) => (
                <button
                  key={hint.id}
                  type="button"
                  onClick={() => acknowledgeHint(hint.id)}
                  className={`w-full text-left rounded-xl border p-3 space-y-1.5 transition cursor-pointer ${
                    hint.acknowledged
                      ? 'border-emerald-500/30 bg-emerald-500/[0.06] opacity-70'
                      : 'border-zinc-800 bg-zinc-950/90 hover:border-[#EC028B]/50'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-mono text-[10px] uppercase text-[#ff73c6]">
                      {hint.trigger}
                    </span>
                    <div className="flex items-center gap-1.5">
                      <span className="rounded bg-zinc-800 px-1.5 py-0.5 font-mono text-[9px] text-zinc-300">
                        {hint.discTag}
                      </span>
                      {hint.acknowledged && <CheckCircle2 className="h-3.5 w-3.5 text-emerald-400" />}
                    </div>
                  </div>
                  <div className="text-xs font-semibold text-white">{hint.title}</div>
                  <p className="text-xs text-zinc-300 leading-relaxed">{hint.script}</p>
                </button>
              ))}
            </div>
          </section>
        </div>
      </div>
    </div>
  );
};
