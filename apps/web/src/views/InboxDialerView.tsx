import React, { useMemo, useState } from 'react';
import {
  Phone,
  Send,
  Sparkles,
  Check,
  Pencil,
  X,
  FolderOpen,
  Search,
  Shield,
  MessageSquare,
  PhoneCall,
  Bot,
  Delete,
  ExternalLink,
} from 'lucide-react';
import { apiClient } from '../api/client';
import { MOCK_SPEED_DIALS } from '../api/mockData';
import { useAuth } from '../auth/AuthContext';
import { useTwilioVoice } from '../voice/TwilioVoiceContext';
import type { ApprovalItem, ContactThread, TelephonyNumber } from '../types/telephony';

interface InboxDialerViewProps {
  threads: ContactThread[];
  approvals: ApprovalItem[];
  numbers: TelephonyNumber[];
  dialInputRef: React.RefObject<HTMLInputElement | null>;
  onApproveDraft: (id: string) => Promise<void>;
  onEditDraft: (id: string, body: string) => Promise<void>;
  onDismissDraft: (id: string) => Promise<void>;
  onRefreshThreads: () => Promise<void>;
  onNavigateToCoPilot: () => void;
}

const DIAL_KEYS = [
  { digit: '1', letters: '' },
  { digit: '2', letters: 'ABC' },
  { digit: '3', letters: 'DEF' },
  { digit: '4', letters: 'GHI' },
  { digit: '5', letters: 'JKL' },
  { digit: '6', letters: 'MNO' },
  { digit: '7', letters: 'PQRS' },
  { digit: '8', letters: 'TUV' },
  { digit: '9', letters: 'WXYZ' },
  { digit: '*', letters: '' },
  { digit: '0', letters: '+' },
  { digit: '#', letters: '' },
];

function formatSec(sec?: number): string {
  if (!sec) return '';
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return `${m}m ${String(s).padStart(2, '0')}s`;
}

export const InboxDialerView: React.FC<InboxDialerViewProps> = ({
  threads,
  approvals,
  numbers,
  dialInputRef,
  onApproveDraft,
  onEditDraft,
  onDismissDraft,
  onRefreshThreads,
  onNavigateToCoPilot,
}) => {
  const { assignedNumberIds } = useAuth();
  const { selectedCallerId, setSelectedCallerId, dialNumber, sendDtmf, callStatus } =
    useTwilioVoice();

  const [selectedThreadId, setSelectedThreadId] = useState<string>(threads[0]?.id ?? '');
  const [filterMode, setFilterMode] = useState<'all' | 'hot' | 'vip'>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [dialValue, setDialValue] = useState('');
  const [smsBody, setSmsBody] = useState('');
  const [sendingSms, setSendingSms] = useState(false);

  // Guarded Autopilot inline edit state
  const [editingApprovalId, setEditingApprovalId] = useState<string | null>(null);
  const [editBodyValue, setEditBodyValue] = useState('');
  const [busyApprovalId, setBusyApprovalId] = useState<string | null>(null);

  const callerIdNumbers = useMemo(() => {
    const allowed = numbers.filter((n) => assignedNumberIds.includes(n.e164));
    return allowed.length > 0 ? allowed : numbers.slice(0, 1);
  }, [numbers, assignedNumberIds]);

  const filteredThreads = useMemo(() => {
    return threads.filter((t) => {
      if (filterMode === 'hot' && t.leadStage !== 'Hot Lead' && t.leadStage !== 'Active Leak') {
        return false;
      }
      if (filterMode === 'vip' && !t.isVipCommercial) {
        return false;
      }
      if (searchQuery.trim()) {
        const q = searchQuery.toLowerCase();
        return (
          t.contactName.toLowerCase().includes(q) ||
          t.phoneE164.includes(q) ||
          (t.propertyAddress?.toLowerCase().includes(q) ?? false)
        );
      }
      return true;
    });
  }, [threads, filterMode, searchQuery]);

  const activeThread =
    filteredThreads.find((t) => t.id === selectedThreadId) ?? filteredThreads[0] ?? threads[0];

  const topApproval = approvals[0] ?? null;

  const handleDialSubmit = async (phone?: string, name?: string, thread?: ContactThread) => {
    const target = (phone ?? dialValue).trim();
    if (!target) return;
    await dialNumber(target, name, thread);
    onNavigateToCoPilot();
  };

  const handleSendSms = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeThread || !smsBody.trim()) return;
    setSendingSms(true);
    try {
      await apiClient.sendSms({
        to: activeThread.phoneE164,
        from: selectedCallerId,
        body: smsBody.trim(),
        threadId: activeThread.id,
      });
      setSmsBody('');
      await onRefreshThreads();
    } finally {
      setSendingSms(false);
    }
  };

  const handleApprove = async (id: string) => {
    setBusyApprovalId(id);
    try {
      await onApproveDraft(id);
      if (editingApprovalId === id) setEditingApprovalId(null);
    } finally {
      setBusyApprovalId(null);
    }
  };

  const handleSaveEdit = async (id: string) => {
    if (!editBodyValue.trim()) return;
    setBusyApprovalId(id);
    try {
      await onEditDraft(id, editBodyValue.trim());
      setEditingApprovalId(null);
    } finally {
      setBusyApprovalId(null);
    }
  };

  const handleDismiss = async (id: string) => {
    setBusyApprovalId(id);
    try {
      await onDismissDraft(id);
    } finally {
      setBusyApprovalId(null);
    }
  };

  return (
    <div className="h-full flex flex-col min-h-0">
      {/* Guarded Autopilot 1-Tap Approval Queue Banner */}
      {topApproval && (
        <section
          data-testid="guarded-autopilot-banner"
          aria-label="Guarded Autopilot 1-Tap Approval Queue"
          className="shrink-0 border-b border-[#EC028B]/30 bg-gradient-to-r from-[#EC028B]/12 via-zinc-900/95 to-zinc-950 px-5 py-3.5"
        >
          <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
            <div className="space-y-1.5 min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-2">
                <span className="inline-flex items-center gap-1.5 rounded-full bg-[#EC028B]/20 border border-[#EC028B]/40 px-2.5 py-0.5 font-mono text-[10px] font-bold text-[#ff73c6]">
                  <Sparkles className="h-3 w-3" />
                  GUARDED AUTOPILOT · {approvals.length} PENDING
                </span>
                <span className="text-xs font-bold text-white">{topApproval.contactName}</span>
                <span className="font-mono text-[11px] text-zinc-400">
                  {topApproval.contactPhone}
                </span>
                {topApproval.discProfile && (
                  <span className="rounded border border-zinc-700 bg-zinc-900 px-1.5 py-0.5 font-mono text-[10px] text-zinc-300">
                    DISC-{topApproval.discProfile}
                  </span>
                )}
                <span className="font-mono text-[10px] text-emerald-400">
                  {Math.round(topApproval.confidence * 100)}% conf
                </span>
              </div>

              {editingApprovalId === topApproval.id ? (
                <div className="flex items-center gap-2 pt-1">
                  <textarea
                    rows={2}
                    value={editBodyValue}
                    onChange={(e) => setEditBodyValue(e.target.value)}
                    aria-label="Edit Guarded Autopilot draft"
                    className="flex-1 rounded-xl border border-[#EC028B]/50 bg-zinc-950 px-3 py-2 text-xs text-zinc-100 focus:outline-none"
                  />
                  <button
                    type="button"
                    disabled={busyApprovalId === topApproval.id}
                    onClick={() => void handleSaveEdit(topApproval.id)}
                    className="rounded-lg bg-emerald-500 hover:bg-emerald-400 px-3 py-2 text-xs font-bold text-zinc-950 cursor-pointer"
                  >
                    Save
                  </button>
                  <button
                    type="button"
                    onClick={() => setEditingApprovalId(null)}
                    className="rounded-lg border border-zinc-700 bg-zinc-900 px-2.5 py-2 text-xs text-zinc-300 cursor-pointer"
                  >
                    Cancel
                  </button>
                </div>
              ) : (
                <p className="text-xs text-zinc-200 leading-relaxed line-clamp-2">
                  “{topApproval.draftBody}”
                </p>
              )}

              <p className="text-[11px] font-mono text-zinc-500">{topApproval.aiRationale}</p>
            </div>

            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                data-testid="approve-send-btn"
                disabled={busyApprovalId === topApproval.id}
                onClick={() => void handleApprove(topApproval.id)}
                className="inline-flex items-center gap-1.5 rounded-xl bg-[#EC028B] hover:bg-[#d4027d] disabled:opacity-50 px-3.5 py-2 text-xs font-bold text-white rhive-glow-sm transition cursor-pointer"
              >
                <Check className="h-3.5 w-3.5" />
                <span>Approve &amp; Send</span>
                <kbd className="ml-1 rounded bg-black/30 px-1.5 py-0.5 font-mono text-[10px]">
                  A
                </kbd>
              </button>
              <button
                type="button"
                onClick={() => {
                  setEditingApprovalId(topApproval.id);
                  setEditBodyValue(topApproval.draftBody);
                }}
                className="inline-flex items-center gap-1.5 rounded-xl border border-zinc-700 bg-zinc-900 hover:border-zinc-500 px-3 py-2 text-xs font-semibold text-zinc-200 cursor-pointer"
              >
                <Pencil className="h-3.5 w-3.5" />
                <span>Edit</span>
              </button>
              <button
                type="button"
                disabled={busyApprovalId === topApproval.id}
                onClick={() => void handleDismiss(topApproval.id)}
                className="inline-flex items-center gap-1 rounded-xl border border-zinc-800 bg-zinc-950 hover:border-rose-500/40 hover:text-rose-300 px-3 py-2 text-xs font-semibold text-zinc-400 cursor-pointer"
              >
                <X className="h-3.5 w-3.5" />
                <span>Dismiss</span>
              </button>
            </div>
          </div>
        </section>
      )}

      {/* 3-Column Unified Workspace */}
      <div className="flex-1 grid grid-cols-1 xl:grid-cols-12 min-h-0 overflow-hidden">
        {/* Column 1: Unified Contacts List */}
        <aside className="xl:col-span-3 border-r border-zinc-800/80 flex flex-col min-h-0 bg-zinc-950">
          <div className="p-3 border-b border-zinc-800/80 space-y-2.5">
            <div className="relative">
              <Search className="h-3.5 w-3.5 text-zinc-500 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search contacts, grids, phones..."
                className="w-full rounded-xl border border-zinc-800 bg-zinc-900/90 pl-8 pr-3 py-2 text-xs text-zinc-100 placeholder:text-zinc-500 focus:border-[#EC028B] focus:outline-none"
              />
            </div>

            <div className="flex items-center gap-1">
              {(
                [
                  { id: 'all', label: 'All' },
                  { id: 'hot', label: 'Hot / Leaks' },
                  { id: 'vip', label: 'VIP Commercial' },
                ] as const
              ).map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setFilterMode(tab.id)}
                  className={`flex-1 rounded-lg py-1.5 text-[11px] font-semibold transition cursor-pointer ${
                    filterMode === tab.id
                      ? 'bg-zinc-800 text-white'
                      : 'text-zinc-500 hover:text-zinc-300'
                  }`}
                >
                  {tab.label}
                </button>
              ))}
            </div>
          </div>

          <div className="flex-1 overflow-y-auto divide-y divide-zinc-800/60">
            {filteredThreads.map((thread) => {
              const selected = activeThread?.id === thread.id;
              return (
                <button
                  key={thread.id}
                  type="button"
                  onClick={() => setSelectedThreadId(thread.id)}
                  className={`w-full text-left px-3.5 py-3 transition cursor-pointer ${
                    selected
                      ? 'bg-[#EC028B]/10 border-l-2 border-l-[#EC028B]'
                      : 'hover:bg-zinc-900/70'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-bold text-zinc-100 truncate">
                      {thread.contactName}
                    </span>
                    <span className="font-mono text-[10px] text-zinc-500 shrink-0">
                      {thread.lastActivityAt}
                    </span>
                  </div>
                  <div className="mt-1 flex items-center justify-between gap-2">
                    <span className="font-mono text-[11px] text-zinc-400">{thread.phoneE164}</span>
                    <span
                      className={`rounded px-1.5 py-0.5 font-mono text-[9px] font-semibold ${
                        thread.isVipCommercial
                          ? 'bg-amber-500/15 text-amber-300 border border-amber-500/30'
                          : thread.leadStage === 'Active Leak'
                            ? 'bg-rose-500/15 text-rose-300 border border-rose-500/30'
                            : 'bg-zinc-800 text-zinc-300'
                      }`}
                    >
                      {thread.leadStage}
                    </span>
                  </div>
                  {thread.propertyAddress && (
                    <div className="mt-1 text-[11px] text-zinc-500 truncate">
                      {thread.propertyAddress}
                    </div>
                  )}
                </button>
              );
            })}
          </div>
        </aside>

        {/* Column 2: Unified Calls + SMS + Honey AI Transcripts Timeline */}
        <section className="xl:col-span-6 border-r border-zinc-800/80 flex flex-col min-h-0 bg-zinc-950/60">
          {activeThread ? (
            <>
              <div className="shrink-0 px-5 py-3.5 border-b border-zinc-800/80 flex items-center justify-between gap-3 bg-zinc-900/40">
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <h1 className="text-sm font-bold text-white truncate">
                      {activeThread.contactName}
                    </h1>
                    {activeThread.isVipCommercial && (
                      <span className="inline-flex items-center gap-1 rounded-md border border-amber-500/40 bg-amber-500/10 px-2 py-0.5 font-mono text-[10px] font-bold text-amber-300">
                        <Shield className="h-3 w-3" />
                        VIP · {activeThread.vipAccountCode}
                      </span>
                    )}
                    {activeThread.discProfile && (
                      <span className="rounded border border-zinc-700 bg-zinc-900 px-1.5 py-0.5 font-mono text-[10px] text-zinc-300">
                        DISC-{activeThread.discProfile}
                      </span>
                    )}
                  </div>
                  <div className="mt-0.5 flex flex-wrap items-center gap-3 text-[11px] font-mono text-zinc-400">
                    <span>{activeThread.phoneE164}</span>
                    {activeThread.propertyAddress && (
                      <span className="text-zinc-500">{activeThread.propertyAddress}</span>
                    )}
                  </div>
                </div>

                <div className="flex items-center gap-2 shrink-0">
                  {activeThread.driveFolderUrl && (
                    <a
                      href={activeThread.driveFolderUrl}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex items-center gap-1.5 rounded-xl border border-zinc-800 bg-zinc-900 hover:border-zinc-700 px-3 py-2 text-xs font-semibold text-zinc-300"
                    >
                      <FolderOpen className="h-3.5 w-3.5 text-emerald-400" />
                      <span>Drive</span>
                    </a>
                  )}
                  <button
                    type="button"
                    onClick={() =>
                      void handleDialSubmit(
                        activeThread.phoneE164,
                        activeThread.contactName,
                        activeThread
                      )
                    }
                    className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-500 hover:bg-emerald-400 px-3.5 py-2 text-xs font-bold text-zinc-950 transition cursor-pointer"
                  >
                    <Phone className="h-3.5 w-3.5" />
                    <span>Call</span>
                  </button>
                </div>
              </div>

              <div className="flex-1 overflow-y-auto p-5 space-y-4">
                {activeThread.entries.map((entry) => {
                  const isHoney = entry.kind === 'call_honey';
                  const isHumanCall = entry.kind === 'call_human';
                  const isOutboundSms = entry.kind === 'sms_outbound';

                  return (
                    <article
                      key={entry.id}
                      className={`rounded-2xl border p-4 space-y-2.5 ${
                        isHoney
                          ? 'border-[#EC028B]/30 bg-[#EC028B]/[0.06]'
                          : isOutboundSms
                            ? 'border-zinc-800 bg-zinc-900/90 ml-8'
                            : 'border-zinc-800/90 bg-zinc-900/50'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-2">
                          {isHoney ? (
                            <Bot className="h-4 w-4 text-[#EC028B]" />
                          ) : isHumanCall ? (
                            <PhoneCall className="h-4 w-4 text-emerald-400" />
                          ) : (
                            <MessageSquare className="h-4 w-4 text-zinc-400" />
                          )}
                          <span className="text-xs font-semibold text-zinc-100">
                            {entry.handledBy}
                          </span>
                          {entry.durationSec && (
                            <span className="font-mono text-[10px] text-zinc-400">
                              · {formatSec(entry.durationSec)}
                            </span>
                          )}
                          {entry.recordingCostUsd === 0 && (
                            <span className="rounded border border-emerald-500/30 bg-emerald-500/10 px-1.5 py-0.5 font-mono text-[9px] text-emerald-400">
                              $0.00 REC
                            </span>
                          )}
                        </div>
                        <span className="font-mono text-[10px] text-zinc-500">
                          {entry.timestamp}
                        </span>
                      </div>

                      <p className="text-xs text-zinc-300 leading-relaxed">{entry.summary}</p>

                      {entry.body && (
                        <div className="rounded-xl border border-zinc-800 bg-zinc-950/90 px-3.5 py-2.5 text-xs text-zinc-100 leading-relaxed">
                          {entry.body}
                        </div>
                      )}

                      {entry.transcriptSnippet && entry.transcriptSnippet.length > 0 && (
                        <div className="rounded-xl border border-zinc-800/90 bg-zinc-950/90 p-3 space-y-2">
                          <div className="text-[10px] font-mono uppercase tracking-wider text-zinc-500">
                            Honey AI Transcript Excerpt
                          </div>
                          {entry.transcriptSnippet.map((line, i) => (
                            <div key={i} className="flex gap-2.5 text-xs">
                              <span className="font-mono text-[10px] text-zinc-600 pt-0.5 shrink-0">
                                {line.at}
                              </span>
                              <span
                                className={`font-semibold shrink-0 ${
                                  line.speaker === 'honey' ? 'text-[#EC028B]' : 'text-emerald-400'
                                }`}
                              >
                                {line.speaker === 'honey' ? 'Honey:' : 'Caller:'}
                              </span>
                              <span className="text-zinc-300">{line.text}</span>
                            </div>
                          ))}
                        </div>
                      )}

                      {entry.recordingDriveUrl && (
                        <div className="pt-1 flex items-center justify-between text-[11px] font-mono">
                          <span className="text-zinc-500">Archived to Google Drive</span>
                          <a
                            href={entry.recordingDriveUrl}
                            target="_blank"
                            rel="noreferrer"
                            className="inline-flex items-center gap-1 text-emerald-400 hover:text-emerald-300"
                          >
                            <span>Open Drive Audio</span>
                            <ExternalLink className="h-3 w-3" />
                          </a>
                        </div>
                      )}
                    </article>
                  );
                })}
              </div>

              {/* SMS Composer */}
              <form
                onSubmit={(e) => void handleSendSms(e)}
                className="shrink-0 p-3.5 border-t border-zinc-800/80 bg-zinc-900/50 flex items-center gap-2"
              >
                <input
                  type="text"
                  value={smsBody}
                  onChange={(e) => setSmsBody(e.target.value)}
                  placeholder={`Message ${activeThread.contactName} from ${selectedCallerId}...`}
                  className="flex-1 rounded-xl border border-zinc-800 bg-zinc-950 px-3.5 py-2.5 text-xs text-zinc-100 placeholder:text-zinc-500 focus:border-[#EC028B] focus:outline-none"
                />
                <button
                  type="submit"
                  disabled={sendingSms || !smsBody.trim()}
                  className="inline-flex items-center gap-1.5 rounded-xl bg-[#EC028B] hover:bg-[#d4027d] disabled:opacity-40 px-4 py-2.5 text-xs font-bold text-white transition cursor-pointer"
                >
                  <Send className="h-3.5 w-3.5" />
                  <span>Send SMS</span>
                </button>
              </form>
            </>
          ) : (
            <div className="flex-1 flex items-center justify-center text-xs text-zinc-500">
              Select a contact thread
            </div>
          )}
        </section>

        {/* Column 3: Embedded Softphone Dialpad + Assigned-DID Caller ID + Speed Dials */}
        <aside className="xl:col-span-3 flex flex-col justify-between p-4 bg-zinc-950 overflow-y-auto space-y-5">
          <div className="space-y-4">
            <div className="flex items-center justify-between">
              <span className="text-[11px] font-mono uppercase tracking-wider text-zinc-400">
                Sovereign Softphone
              </span>
              <span className="font-mono text-[10px] text-zinc-500">Press C to dial</span>
            </div>

            {/* Assigned-DID Caller ID Picker */}
            <div className="space-y-1.5">
              <label
                htmlFor="caller-id-select"
                className="block text-[10px] font-mono uppercase text-zinc-500"
              >
                Outbound Caller ID (Assigned DID)
              </label>
              <select
                id="caller-id-select"
                value={selectedCallerId}
                onChange={(e) => setSelectedCallerId(e.target.value)}
                className="w-full rounded-xl border border-zinc-800 bg-zinc-900 px-3 py-2 font-mono text-xs text-zinc-100 focus:border-[#EC028B] focus:outline-none"
              >
                {callerIdNumbers.map((num) => (
                  <option key={num.e164} value={num.e164}>
                    {num.e164} · {num.label}
                  </option>
                ))}
              </select>
            </div>

            {/* Dial Number Input */}
            <div className="relative">
              <input
                ref={dialInputRef}
                type="tel"
                aria-label="Phone number to dial"
                value={dialValue}
                onChange={(e) => setDialValue(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    void handleDialSubmit();
                  }
                }}
                placeholder="+1 (801) 555-0199"
                className="w-full rounded-xl border border-zinc-800 bg-zinc-900/90 px-3.5 py-3 pr-10 font-mono text-base font-semibold tracking-wide text-white placeholder:text-zinc-600 focus:border-[#EC028B] focus:outline-none"
              />
              {dialValue && (
                <button
                  type="button"
                  aria-label="Backspace digit"
                  onClick={() => setDialValue((v) => v.slice(0, -1))}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 text-zinc-500 hover:text-zinc-200 cursor-pointer"
                >
                  <Delete className="h-4 w-4" />
                </button>
              )}
            </div>

            {/* 12-Key Minimalist Keypad */}
            <div className="grid grid-cols-3 gap-2">
              {DIAL_KEYS.map((key) => (
                <button
                  key={key.digit}
                  type="button"
                  onClick={() => {
                    setDialValue((v) => v + key.digit);
                    if (callStatus === 'in-call') sendDtmf(key.digit);
                  }}
                  className="rounded-xl border border-zinc-800/90 bg-zinc-900/70 hover:border-zinc-700 hover:bg-zinc-800/80 py-2.5 flex flex-col items-center justify-center transition cursor-pointer"
                >
                  <span className="font-mono text-sm font-bold text-white">{key.digit}</span>
                  <span className="font-mono text-[9px] text-zinc-500 h-3">{key.letters}</span>
                </button>
              ))}
            </div>

            <button
              type="button"
              onClick={() => void handleDialSubmit()}
              disabled={!dialValue.trim()}
              className="w-full flex items-center justify-center gap-2 rounded-xl bg-emerald-500 hover:bg-emerald-400 disabled:opacity-40 py-3 text-xs font-extrabold uppercase tracking-wider text-zinc-950 transition cursor-pointer"
            >
              <Phone className="h-4 w-4" />
              <span>Dial via Plain &lt;Dial&gt;</span>
            </button>
          </div>

          {/* Speed Dials */}
          <div className="pt-4 border-t border-zinc-800/80 space-y-2">
            <div className="text-[10px] font-mono uppercase tracking-wider text-zinc-500">
              1-Tap Speed Dials
            </div>
            <div className="space-y-1.5">
              {MOCK_SPEED_DIALS.map((sd) => (
                <button
                  key={sd.id}
                  type="button"
                  onClick={() => void handleDialSubmit(sd.phoneE164, sd.label)}
                  className="w-full flex items-center justify-between rounded-xl border border-zinc-800/80 bg-zinc-900/50 hover:border-[#EC028B]/40 hover:bg-zinc-900 px-3 py-2 text-left transition cursor-pointer"
                >
                  <div className="min-w-0">
                    <div className="text-xs font-semibold text-zinc-100 truncate">{sd.label}</div>
                    <div className="text-[10px] font-mono text-zinc-500 truncate">
                      {sd.sublabel}
                    </div>
                  </div>
                  <span
                    className={`rounded px-1.5 py-0.5 font-mono text-[9px] font-bold ${
                      sd.tag === 'VIP'
                        ? 'bg-amber-500/15 text-amber-300'
                        : sd.tag === 'CANARY'
                          ? 'bg-[#EC028B]/20 text-[#ff73c6]'
                          : 'bg-zinc-800 text-zinc-300'
                    }`}
                  >
                    {sd.tag}
                  </span>
                </button>
              ))}
            </div>
          </div>
        </aside>
      </div>
    </div>
  );
};
