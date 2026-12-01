import { useEffect, useState } from 'react';
import {
  AlertTriangle,
  Bot,
  ExternalLink,
  FolderOpen,
  Mic,
  MicOff,
  Pause,
  Phone,
  PhoneOff,
  Play,
  Sparkles,
} from 'lucide-react';
import { formatPhoneDisplay } from '../../shared/phone';
import type {
  ActiveCallState,
  CallerDossier,
  CopilotHint,
  LiveTranscriptTurn,
  ZeroTaxRecorderStatus,
} from '../../shared/types';

export interface ActiveCallCardProps {
  call: ActiveCallState;
  dossier: CallerDossier | null;
  transcripts: LiveTranscriptTurn[];
  hints: CopilotHint[];
  recorder: ZeroTaxRecorderStatus;
  handoffBusy: boolean;
  onAccept: () => void;
  onReject: () => void;
  onHangup: () => void;
  onToggleMute: () => void;
  onToggleHold: () => void;
  onHandToHoney: () => void;
}

function formatDuration(seconds: number): string {
  const m = Math.floor(seconds / 60);
  const s = seconds % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

export function ActiveCallCard({
  call,
  dossier,
  transcripts,
  hints,
  recorder,
  handoffBusy,
  onAccept,
  onReject,
  onHangup,
  onToggleMute,
  onToggleHold,
  onHandToHoney,
}: ActiveCallCardProps) {
  const [elapsedSec, setElapsedSec] = useState(0);

  useEffect(() => {
    const baseMs = call.answeredAtMs || call.startedAtMs;
    const tick = () => setElapsedSec(Math.max(0, Math.floor((Date.now() - baseMs) / 1000)));
    tick();
    const id = window.setInterval(tick, 1000);
    return () => window.clearInterval(id);
  }, [call.answeredAtMs, call.startedAtMs]);

  const driveUrl = dossier?.driveFolderUrl || call.driveFolderUrl;

  return (
    <section
      data-testid="active-call-card"
      className="rounded-xl border border-[#EC028B]/50 bg-gradient-to-b from-zinc-900 to-zinc-950 p-3 shadow-[0_0_24px_rgba(236,2,139,0.16)]"
    >
      {/* Top Caller Header */}
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <div className="flex items-center gap-1.5">
            <span className="inline-flex h-2 w-2 animate-pulse rounded-full bg-[#EC028B]" />
            <span className="text-[10px] font-bold tracking-wider text-[#F472B6] uppercase">
              {call.status === 'ringing'
                ? 'Incoming Twilio Call'
                : call.status === 'on_hold'
                  ? 'Call On Hold'
                  : call.status === 'connecting'
                    ? 'Dialing…'
                    : 'Live Drop-Proof Audio'}
            </span>
          </div>
          <h2 className="mt-0.5 truncate text-sm font-bold text-white">
            {dossier?.name || call.callerName}
          </h2>
          <p className="font-mono text-[11px] text-zinc-400">
            {formatPhoneDisplay(call.callerPhone)}
            <span className="mx-1 text-zinc-600">→</span>
            {formatPhoneDisplay(call.didE164)}
          </p>
        </div>

        <div className="flex flex-col items-end gap-1">
          <span className="rounded-md bg-zinc-900 px-2 py-0.5 font-mono text-xs font-semibold text-zinc-100">
            {formatDuration(elapsedSec)}
          </span>
          <span className="inline-flex items-center gap-1 rounded border border-emerald-500/35 bg-emerald-500/10 px-1.5 py-0.5 text-[9px] font-semibold text-emerald-300">
            {recorder.isRecording ? 'REC $0.00/m' : 'Zero-Tax Ready'}
          </span>
        </div>
      </div>

      {/* Ringing Controls vs Active Call Controls */}
      {call.status === 'ringing' ? (
        <div className="mt-3 grid grid-cols-2 gap-2">
          <button
            type="button"
            onClick={onAccept}
            className="flex items-center justify-center gap-1.5 rounded-lg bg-emerald-500 px-3 py-2 text-xs font-bold text-zinc-950 transition hover:bg-emerald-400"
          >
            <Phone className="h-3.5 w-3.5" />
            <span>Answer</span>
          </button>
          <button
            type="button"
            onClick={onReject}
            className="flex items-center justify-center gap-1.5 rounded-lg border border-[#EC028B]/60 bg-[#EC028B]/15 px-3 py-2 text-xs font-bold text-[#F9A8D4] transition hover:bg-[#EC028B]/25"
          >
            <Bot className="h-3.5 w-3.5" />
            <span>Send to Honey</span>
          </button>
        </div>
      ) : (
        <div className="mt-3 space-y-2">
          <div className="grid grid-cols-3 gap-1.5">
            <button
              type="button"
              onClick={onToggleMute}
              className={`flex items-center justify-center gap-1 rounded-lg border px-2 py-1.5 text-[11px] font-semibold transition ${
                call.muted
                  ? 'border-amber-500/60 bg-amber-500/20 text-amber-200'
                  : 'border-zinc-800 bg-zinc-900 text-zinc-200 hover:border-zinc-700'
              }`}
            >
              {call.muted ? <MicOff className="h-3.5 w-3.5" /> : <Mic className="h-3.5 w-3.5" />}
              <span>{call.muted ? 'Muted' : 'Mute'}</span>
            </button>

            <button
              type="button"
              onClick={onToggleHold}
              className={`flex items-center justify-center gap-1 rounded-lg border px-2 py-1.5 text-[11px] font-semibold transition ${
                call.onHold
                  ? 'border-sky-500/60 bg-sky-500/20 text-sky-200'
                  : 'border-zinc-800 bg-zinc-900 text-zinc-200 hover:border-zinc-700'
              }`}
            >
              {call.onHold ? <Play className="h-3.5 w-3.5" /> : <Pause className="h-3.5 w-3.5" />}
              <span>{call.onHold ? 'Resume' : 'Hold'}</span>
            </button>

            <button
              type="button"
              onClick={onHangup}
              className="flex items-center justify-center gap-1 rounded-lg bg-rose-600 px-2 py-1.5 text-[11px] font-bold text-white transition hover:bg-rose-500"
            >
              <PhoneOff className="h-3.5 w-3.5" />
              <span>Hangup</span>
            </button>
          </div>

          <button
            type="button"
            disabled={handoffBusy}
            onClick={onHandToHoney}
            className="flex w-full items-center justify-center gap-1.5 rounded-lg bg-[#EC028B] px-3 py-2 text-xs font-bold text-white shadow-[0_0_16px_rgba(236,2,139,0.4)] transition hover:bg-[#D0027B] disabled:opacity-60"
          >
            <Bot className="h-4 w-4" />
            <span>{handoffBusy ? 'Handing to Honey AI…' : '1-Tap Hand to Honey AI'}</span>
          </button>
        </div>
      )}

      {/* Homeowner Intelligence & Google Drive Project Folder */}
      {(driveUrl || dossier?.address || dossier?.discProfile || dossier?.stormNotes || call.aiSummary) && (
        <div className="mt-3 rounded-lg border border-zinc-800 bg-zinc-950/90 p-2 text-[11px]">
          <div className="flex items-center justify-between gap-2">
            <span className="font-semibold text-zinc-300">Caller Intelligence</span>
            {driveUrl && (
              <a
                href={driveUrl}
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1 rounded border border-zinc-700 bg-zinc-900 px-1.5 py-0.5 text-[10px] font-semibold text-sky-300 transition hover:border-sky-400"
              >
                <FolderOpen className="h-3 w-3" />
                <span>Drive Project</span>
                <ExternalLink className="h-2.5 w-2.5" />
              </a>
            )}
          </div>
          {dossier?.discProfile && (
            <div className="mt-1 inline-flex rounded bg-[#EC028B]/15 px-1.5 py-0.5 text-[10px] font-semibold text-[#F9A8D4]">
              {dossier.discProfile}
            </div>
          )}
          {dossier?.address && <p className="mt-1 text-zinc-400">{dossier.address}</p>}
          {(dossier?.stormNotes || call.aiSummary) && (
            <p className="mt-1 text-zinc-300">{dossier?.stormNotes || call.aiSummary}</p>
          )}
        </div>
      )}

      {/* Silent Co-Pilot Objection Coaching Hints */}
      {hints.length > 0 && (
        <div className="mt-2.5 space-y-1.5">
          <div className="flex items-center gap-1 text-[10px] font-bold tracking-wider text-amber-300 uppercase">
            <Sparkles className="h-3 w-3" />
            <span>Silent Co-Pilot Hints (Rep Only)</span>
          </div>
          {hints.slice(0, 3).map((hint) => (
            <div
              key={hint.id}
              className={`rounded-lg border p-2 text-[11px] ${
                hint.severity === 'critical'
                  ? 'border-rose-500/45 bg-rose-950/35 text-rose-100'
                  : 'border-amber-500/40 bg-amber-950/25 text-amber-100'
              }`}
            >
              <div className="flex items-center gap-1 font-bold">
                <AlertTriangle className="h-3 w-3 shrink-0" />
                <span>{hint.title}</span>
              </div>
              <p className="mt-0.5 text-[10px] leading-relaxed text-zinc-200">{hint.guidance}</p>
            </div>
          ))}
        </div>
      )}

      {/* Live Dual-Speaker Transcript */}
      {transcripts.length > 0 && (
        <div className="mt-2.5 rounded-lg border border-zinc-800 bg-zinc-950/90 p-2">
          <div className="mb-1 flex items-center justify-between text-[10px] font-semibold text-zinc-400">
            <span>Live Dual-Speaker Transcript</span>
            <span className="font-mono text-emerald-400">
              {recorder.coPilotStreaming ? '/ws/copilot LIVE' : 'Local'}
            </span>
          </div>
          <div className="max-h-28 space-y-1.5 overflow-y-auto pr-1 text-[11px]">
            {transcripts.slice(-6).map((turn) => (
              <div key={turn.id} className="leading-snug">
                <span
                  className={`mr-1.5 font-bold uppercase ${
                    turn.speaker === 'caller'
                      ? 'text-sky-300'
                      : turn.speaker === 'honey'
                        ? 'text-[#F472B6]'
                        : 'text-emerald-300'
                  }`}
                >
                  {turn.speaker}:
                </span>
                <span className="text-zinc-200">{turn.text}</span>
              </div>
            ))}
          </div>
        </div>
      )}
    </section>
  );
}
