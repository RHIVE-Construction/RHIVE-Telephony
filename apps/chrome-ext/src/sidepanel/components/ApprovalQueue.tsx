import { useState } from 'react';
import { Check, Pencil, RefreshCw, Sparkles, X } from 'lucide-react';
import { formatPhoneDisplay } from '../../shared/phone';
import type { ApprovalItem } from '../../shared/types';

export interface ApprovalQueueProps {
  approvals: ApprovalItem[];
  loading: boolean;
  onRefresh: () => void;
  onApprove: (id: string) => Promise<void>;
  onDismiss: (id: string) => Promise<void>;
  onEdit: (id: string, draftBody: string) => Promise<void>;
}

export function ApprovalQueue({
  approvals,
  loading,
  onRefresh,
  onApprove,
  onDismiss,
  onEdit,
}: ApprovalQueueProps) {
  const [busyId, setBusyId] = useState<string | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [draftEdit, setDraftEdit] = useState('');

  const handleApprove = async (id: string) => {
    setBusyId(id);
    try {
      await onApprove(id);
    } finally {
      setBusyId(null);
    }
  };

  const handleDismiss = async (id: string) => {
    setBusyId(id);
    try {
      await onDismiss(id);
    } finally {
      setBusyId(null);
    }
  };

  const handleSaveEdit = async (id: string) => {
    if (!draftEdit.trim()) return;
    setBusyId(id);
    try {
      await onEdit(id, draftEdit.trim());
      setEditingId(null);
    } finally {
      setBusyId(null);
    }
  };

  return (
    <section className="space-y-2" data-testid="approval-queue">
      <div className="flex items-center justify-between px-0.5">
        <div className="flex items-center gap-1.5">
          <Sparkles className="h-3.5 w-3.5 text-[#EC028B]" />
          <h3 className="text-xs font-bold tracking-wide text-zinc-100 uppercase">
            Guarded Autopilot Queue
          </h3>
          <span className="rounded-full bg-[#EC028B]/20 px-1.5 py-0.5 font-mono text-[10px] font-bold text-[#F9A8D4]">
            {approvals.length}
          </span>
        </div>
        <button
          type="button"
          onClick={onRefresh}
          disabled={loading}
          aria-label="Refresh approvals"
          className="rounded-md border border-zinc-800 bg-zinc-900 p-1 text-zinc-400 transition hover:border-zinc-700 hover:text-white disabled:opacity-50"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
        </button>
      </div>

      {approvals.length === 0 ? (
        <div className="rounded-xl border border-zinc-800/80 bg-zinc-950/70 p-4 text-center">
          <p className="text-xs font-medium text-zinc-400">All clear — zero pending AI drafts.</p>
          <p className="mt-0.5 text-[10px] text-zinc-500">
            Post-call follow-ups & Honey callbacks appear here for 1-tap approval.
          </p>
        </div>
      ) : (
        approvals.map((item) => {
          const phone = item.to || item.contactPhone || '';
          const isBusy = busyId === item.id;
          const isEditing = editingId === item.id;

          return (
            <article
              key={item.id}
              data-testid={`approval-card-${item.id}`}
              className="rounded-xl border border-zinc-800 bg-zinc-950/90 p-2.5 transition hover:border-zinc-700"
            >
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <div className="flex items-center gap-1.5">
                    <span className="rounded border border-[#EC028B]/40 bg-[#EC028B]/15 px-1.5 py-0.5 text-[9px] font-bold tracking-wider text-[#F9A8D4] uppercase">
                      {item.actionType.replace(/_/g, ' ')}
                    </span>
                    {typeof item.confidence === 'number' && (
                      <span className="font-mono text-[10px] text-emerald-400">
                        {Math.round(item.confidence * 100)}%
                      </span>
                    )}
                  </div>
                  <p className="mt-1 truncate text-xs font-bold text-white">{item.contactName}</p>
                  {phone && (
                    <p className="font-mono text-[10px] text-zinc-400">
                      {formatPhoneDisplay(phone)}
                    </p>
                  )}
                </div>

                {!isEditing && (
                  <button
                    type="button"
                    aria-label="Edit draft"
                    onClick={() => {
                      setEditingId(item.id);
                      setDraftEdit(item.draftBody);
                    }}
                    className="rounded border border-zinc-800 bg-zinc-900 p-1 text-zinc-400 hover:border-zinc-700 hover:text-zinc-100"
                  >
                    <Pencil className="h-3 w-3" />
                  </button>
                )}
              </div>

              {item.rationale && (
                <p className="mt-1.5 text-[10px] text-zinc-400">{item.rationale}</p>
              )}

              {isEditing ? (
                <div className="mt-2 space-y-1.5">
                  <textarea
                    rows={3}
                    value={draftEdit}
                    onChange={(e) => setDraftEdit(e.target.value)}
                    className="w-full rounded-lg border border-zinc-700 bg-zinc-900 p-2 text-xs text-zinc-100 outline-none focus:border-[#EC028B]"
                  />
                  <div className="flex justify-end gap-1.5">
                    <button
                      type="button"
                      onClick={() => setEditingId(null)}
                      className="rounded-md border border-zinc-800 px-2 py-1 text-[10px] font-semibold text-zinc-400 hover:text-zinc-200"
                    >
                      Cancel
                    </button>
                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={() => void handleSaveEdit(item.id)}
                      className="rounded-md bg-zinc-100 px-2.5 py-1 text-[10px] font-bold text-zinc-950 hover:bg-white"
                    >
                      Save Draft
                    </button>
                  </div>
                </div>
              ) : (
                <p className="mt-2 rounded-lg border border-zinc-800/80 bg-zinc-900/70 p-2 text-[11px] leading-relaxed text-zinc-200">
                  {item.draftBody}
                </p>
              )}

              <div className="mt-2.5 grid grid-cols-2 gap-1.5">
                <button
                  type="button"
                  data-testid={`approve-btn-${item.id}`}
                  disabled={isBusy}
                  onClick={() => void handleApprove(item.id)}
                  className="flex items-center justify-center gap-1 rounded-lg bg-[#EC028B] px-2.5 py-1.5 text-[11px] font-bold text-white transition hover:bg-[#D0027B] disabled:opacity-50"
                >
                  <Check className="h-3.5 w-3.5" />
                  <span>{isBusy ? 'Sending…' : 'Approve & Send'}</span>
                </button>
                <button
                  type="button"
                  data-testid={`dismiss-btn-${item.id}`}
                  disabled={isBusy}
                  onClick={() => void handleDismiss(item.id)}
                  className="flex items-center justify-center gap-1 rounded-lg border border-zinc-800 bg-zinc-900 px-2.5 py-1.5 text-[11px] font-semibold text-zinc-300 transition hover:border-zinc-700 hover:text-white disabled:opacity-50"
                >
                  <X className="h-3.5 w-3.5" />
                  <span>Dismiss</span>
                </button>
              </div>
            </article>
          );
        })
      )}
    </section>
  );
}
