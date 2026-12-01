import { useEffect, useState } from 'react';
import { Bot, Delete, MessageSquare, Phone, Send } from 'lucide-react';
import { formatPhoneDisplay, normalizeToE164 } from '../../shared/phone';
import { RHIVE_DID_LABELS } from '../../shared/types';

export interface QuickDialpadProps {
  assignedNumbers: string[];
  selectedCallerId: string;
  initialNumber?: string;
  initialMode?: 'call' | 'sms' | 'dispatch_honey';
  inCall: boolean;
  onSelectCallerId: (e164: string) => void;
  onCall: (toE164: string, fromE164: string) => void;
  onSendDigits: (digit: string) => void;
  onSendSms: (toE164: string, fromE164: string, body: string) => Promise<void>;
  onDispatchHoney: (toE164: string, fromE164: string) => Promise<void>;
}

const KEYPAD_KEYS = [
  { digit: '1', sub: '' },
  { digit: '2', sub: 'ABC' },
  { digit: '3', sub: 'DEF' },
  { digit: '4', sub: 'GHI' },
  { digit: '5', sub: 'JKL' },
  { digit: '6', sub: 'MNO' },
  { digit: '7', sub: 'PQRS' },
  { digit: '8', sub: 'TUV' },
  { digit: '9', sub: 'WXYZ' },
  { digit: '*', sub: '' },
  { digit: '0', sub: '+' },
  { digit: '#', sub: '' },
];

export function QuickDialpad({
  assignedNumbers,
  selectedCallerId,
  initialNumber,
  initialMode,
  inCall,
  onSelectCallerId,
  onCall,
  onSendDigits,
  onSendSms,
  onDispatchHoney,
}: QuickDialpadProps) {
  const [dialInput, setDialInput] = useState(initialNumber || '');
  const [showSmsBox, setShowSmsBox] = useState(initialMode === 'sms');
  const [smsBody, setSmsBody] = useState('');
  const [busyAction, setBusyAction] = useState<'sms' | 'honey' | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);

  useEffect(() => {
    if (initialNumber) {
      setDialInput(initialNumber);
    }
    if (initialMode === 'sms') {
      setShowSmsBox(true);
    }
  }, [initialNumber, initialMode]);

  const normalized = normalizeToE164(dialInput);
  const activeFrom =
    selectedCallerId && assignedNumbers.includes(selectedCallerId)
      ? selectedCallerId
      : (assignedNumbers[0] ?? '');

  const handleDigitPress = (digit: string) => {
    setDialInput((prev) => `${prev}${digit}`);
    if (inCall) {
      onSendDigits(digit);
    }
  };

  const handleCallClick = () => {
    if (!normalized) {
      setFeedback('Enter a valid 10-digit US or E.164 phone number.');
      return;
    }
    if (!activeFrom) {
      setFeedback('No assigned RHIVE Caller ID found for your account.');
      return;
    }
    setFeedback(null);
    onCall(normalized, activeFrom);
  };

  const handleSendSmsSubmit = async () => {
    if (!normalized || !activeFrom || !smsBody.trim()) return;
    setBusyAction('sms');
    setFeedback(null);
    try {
      await onSendSms(normalized, activeFrom, smsBody.trim());
      setSmsBody('');
      setShowSmsBox(false);
      setFeedback(`SMS dispatched to ${formatPhoneDisplay(normalized)}`);
    } catch (err) {
      setFeedback(err instanceof Error ? err.message : 'SMS send failed');
    } finally {
      setBusyAction(null);
    }
  };

  const handleDispatchHoneyClick = async () => {
    if (!normalized || !activeFrom) {
      setFeedback('Enter a valid phone number before dispatching Honey AI.');
      return;
    }
    setBusyAction('honey');
    setFeedback(null);
    try {
      await onDispatchHoney(normalized, activeFrom);
      setFeedback(`Honey AI dispatched to ${formatPhoneDisplay(normalized)}`);
    } catch (err) {
      setFeedback(err instanceof Error ? err.message : 'Honey AI dispatch failed');
    } finally {
      setBusyAction(null);
    }
  };

  return (
    <section className="rounded-xl border border-zinc-800/90 bg-zinc-950/80 p-3">
      {/* Assigned DID Caller ID Selector */}
      <div className="mb-2.5">
        <label
          htmlFor="rhive-caller-id-select"
          className="mb-1 block text-[10px] font-semibold tracking-wider text-zinc-400 uppercase"
        >
          Outbound Caller ID (Assigned DIDs)
        </label>
        {assignedNumbers.length > 0 ? (
          <select
            id="rhive-caller-id-select"
            data-testid="caller-id-select"
            value={activeFrom}
            onChange={(e) => onSelectCallerId(e.target.value)}
            className="w-full rounded-lg border border-zinc-800 bg-zinc-900 px-2.5 py-1.5 text-xs font-medium text-zinc-100 outline-none focus:border-[#EC028B]"
          >
            {assignedNumbers.map((did) => (
              <option key={did} value={did}>
                {formatPhoneDisplay(did)} — {RHIVE_DID_LABELS[did] || 'Assigned RHIVE DID'}
              </option>
            ))}
          </select>
        ) : (
          <div className="rounded-lg border border-amber-500/40 bg-amber-500/10 px-2.5 py-1.5 text-[11px] text-amber-200">
            No outbound DID assigned. Ask Owner Admin to map a DID.
          </div>
        )}
      </div>

      {/* Number Input */}
      <div className="relative mb-2">
        <input
          type="tel"
          aria-label="Phone number"
          placeholder="(801) 555-0142"
          value={dialInput}
          onChange={(e) => setDialInput(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && normalized && !showSmsBox) {
              handleCallClick();
            }
          }}
          className="w-full rounded-lg border border-zinc-800 bg-zinc-900 px-3 py-2 pr-9 font-mono text-sm text-white placeholder-zinc-500 outline-none focus:border-[#EC028B]"
        />
        {dialInput && (
          <button
            type="button"
            aria-label="Backspace"
            onClick={() => setDialInput((prev) => prev.slice(0, -1))}
            className="absolute top-1/2 right-2 -translate-y-1/2 rounded p-1 text-zinc-400 hover:text-zinc-100"
          >
            <Delete className="h-4 w-4" />
          </button>
        )}
      </div>

      <div className="mb-2 flex items-center justify-between text-[10px]">
        <span className="font-mono text-zinc-500">
          {normalized ? `E.164: ${normalized}` : 'Enter 10-digit or +E.164'}
        </span>
        {inCall && <span className="text-[#F472B6]">DTMF active</span>}
      </div>

      {/* Compact 3x4 Keypad */}
      <div className="grid grid-cols-3 gap-1.5">
        {KEYPAD_KEYS.map((key) => (
          <button
            key={key.digit}
            type="button"
            onClick={() => handleDigitPress(key.digit)}
            className="flex flex-col items-center justify-center rounded-lg border border-zinc-800/90 bg-zinc-900/90 py-2 transition hover:border-zinc-700 hover:bg-zinc-800 active:scale-95"
          >
            <span className="font-mono text-sm font-bold text-zinc-100">{key.digit}</span>
            <span className="h-2.5 text-[8px] font-semibold tracking-widest text-zinc-500">
              {key.sub}
            </span>
          </button>
        ))}
      </div>

      {/* Primary Action Buttons */}
      <div className="mt-2.5 grid grid-cols-3 gap-1.5">
        <button
          type="button"
          data-testid="dialpad-call-btn"
          disabled={!normalized || !activeFrom}
          onClick={handleCallClick}
          className="flex items-center justify-center gap-1 rounded-lg bg-[#EC028B] px-2 py-2 text-xs font-bold text-white shadow-[0_0_14px_rgba(236,2,139,0.3)] transition hover:bg-[#D0027B] disabled:opacity-40"
        >
          <Phone className="h-3.5 w-3.5" />
          <span>Call</span>
        </button>

        <button
          type="button"
          onClick={() => setShowSmsBox((v) => !v)}
          className={`flex items-center justify-center gap-1 rounded-lg border px-2 py-2 text-xs font-semibold transition ${
            showSmsBox
              ? 'border-[#EC028B]/60 bg-[#EC028B]/15 text-[#F9A8D4]'
              : 'border-zinc-800 bg-zinc-900 text-zinc-200 hover:border-zinc-700'
          }`}
        >
          <MessageSquare className="h-3.5 w-3.5" />
          <span>SMS</span>
        </button>

        <button
          type="button"
          disabled={!normalized || !activeFrom || busyAction === 'honey'}
          onClick={() => void handleDispatchHoneyClick()}
          className="flex items-center justify-center gap-1 rounded-lg border border-emerald-500/40 bg-emerald-500/15 px-2 py-2 text-[11px] font-semibold text-emerald-300 transition hover:bg-emerald-500/25 disabled:opacity-40"
        >
          <Bot className="h-3.5 w-3.5" />
          <span>{busyAction === 'honey' ? '…' : 'Honey'}</span>
        </button>
      </div>

      {/* Inline Quick SMS Composer */}
      {showSmsBox && (
        <div className="mt-2.5 space-y-1.5 rounded-lg border border-zinc-800 bg-zinc-900/70 p-2">
          <textarea
            rows={2}
            value={smsBody}
            onChange={(e) => setSmsBody(e.target.value)}
            placeholder="Write SMS via Twilio 10DLC…"
            className="w-full resize-none rounded border border-zinc-800 bg-zinc-950 px-2 py-1.5 text-xs text-zinc-100 placeholder-zinc-500 outline-none focus:border-[#EC028B]"
          />
          <button
            type="button"
            disabled={!normalized || !activeFrom || !smsBody.trim() || busyAction === 'sms'}
            onClick={() => void handleSendSmsSubmit()}
            className="flex w-full items-center justify-center gap-1.5 rounded-md bg-zinc-100 px-2.5 py-1.5 text-xs font-bold text-zinc-950 transition hover:bg-white disabled:opacity-40"
          >
            <Send className="h-3.5 w-3.5" />
            <span>{busyAction === 'sms' ? 'Sending…' : 'Send SMS'}</span>
          </button>
        </div>
      )}

      {feedback && (
        <p className="mt-2 rounded-md border border-zinc-800 bg-zinc-900/80 px-2 py-1 text-[11px] text-zinc-300">
          {feedback}
        </p>
      )}
    </section>
  );
}
