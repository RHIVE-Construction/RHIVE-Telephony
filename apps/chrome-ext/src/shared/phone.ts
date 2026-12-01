import type { PresenceMode } from './types';

export interface PhoneMatch {
  raw: string;
  e164: string;
  start: number;
  end: number;
}

export interface PresenceModeMeta {
  mode: PresenceMode;
  label: string;
  shortLabel: string;
  description: string;
  badgeText: string;
}

export const PRESENCE_MODES: Record<PresenceMode, PresenceModeMeta> = {
  ring_me: {
    mode: 'ring_me',
    label: 'Ring Me',
    shortLabel: 'Ring Me',
    description: 'Simultaneous ring Chrome + Pixel (15s rollover to Honey AI)',
    badgeText: 'LIVE RING',
  },
  honey_shield: {
    mode: 'honey_shield',
    label: 'On Roof · Honey Shield',
    shortLabel: 'Honey Shield',
    description: 'Honey AI screens & books all calls silently while you are on a roof',
    badgeText: 'ON ROOF',
  },
  dnd: {
    mode: 'dnd',
    label: 'Do Not Disturb',
    shortLabel: 'DND',
    description: 'Zero ring & zero cell failover — Honey AI handles everything',
    badgeText: 'DND',
  },
};

export const PRESENCE_ORDER: readonly PresenceMode[] = ['ring_me', 'honey_shield', 'dnd'];

export function cyclePresenceMode(current: PresenceMode): PresenceMode {
  const idx = PRESENCE_ORDER.indexOf(current);
  if (idx === -1) return 'ring_me';
  return PRESENCE_ORDER[(idx + 1) % PRESENCE_ORDER.length];
}

export function isValidPresenceMode(value: unknown): value is PresenceMode {
  return value === 'ring_me' || value === 'honey_shield' || value === 'dnd';
}

/**
 * Strip `tel:` scheme and RFC 3966 parameters (`;ext=123`, `;isub=...`) or trailing `x123`.
 */
function stripTelDecorations(input: string): string {
  let cleaned = input.trim();
  if (/^tel:/i.test(cleaned)) {
    cleaned = cleaned.slice(4);
  }
  const semiIdx = cleaned.indexOf(';');
  if (semiIdx !== -1) {
    cleaned = cleaned.slice(0, semiIdx);
  }
  cleaned = cleaned.replace(/\s*(?:ext\.?|extension|x)\s*\d+$/i, '');
  return cleaned.trim();
}

/**
 * Validate North American Numbering Plan (NANP) 10-digit subscriber number:
 * Area code (NPA) and Central Office (NXX) must start with digits 2-9,
 * and reject obviously synthetic/invalid patterns like 000/111/555-01xx or repeated digits.
 */
function isValidNanp10(tenDigits: string): boolean {
  if (!/^[2-9]\d{2}[2-9]\d{6}$/.test(tenDigits)) return false;
  // Reject N11 service codes as area codes (e.g., 911, 411)
  if (tenDigits[1] === '1' && tenDigits[2] === '1') return false;
  // Reject all identical digits
  if (/^(\d)\1{9}$/.test(tenDigits)) return false;
  return true;
}

/**
 * Normalize a raw phone string (`(801) 449-1451`, `801.449.1451`, `1-801-449-1451`,
 * `+18014491451`, `tel:+1-801-449-1451;ext=200`, or international `+442079460958`)
 * into canonical E.164 format. Returns `null` if invalid.
 */
export function normalizeToE164(raw: string, defaultCountryCode = '1'): string | null {
  if (!raw || typeof raw !== 'string') return null;
  const cleaned = stripTelDecorations(raw);
  if (!cleaned) return null;

  // Reject ISO dates like 2026-12-01 or 2026/12/01
  if (/^\d{4}[-/]\d{2}[-/]\d{2}$/.test(cleaned)) return null;

  // Reject strings containing letters after stripping scheme/extension
  if (/[a-zA-Z]/.test(cleaned)) return null;

  const hasLeadingPlus = cleaned.startsWith('+');
  const digits = cleaned.replace(/\D/g, '');

  if (hasLeadingPlus) {
    if (digits.length < 8 || digits.length > 15) return null;
    if (digits.startsWith('0')) return null;
    if (digits.startsWith('1')) {
      if (digits.length !== 11) return null;
      return isValidNanp10(digits.slice(1)) ? `+${digits}` : null;
    }
    return `+${digits}`;
  }

  if (defaultCountryCode === '1') {
    if (digits.length === 10 && isValidNanp10(digits)) {
      return `+1${digits}`;
    }
    if (digits.length === 11 && digits.startsWith('1') && isValidNanp10(digits.slice(1))) {
      return `+${digits}`;
    }
    return null;
  }

  if (digits.length >= 7 && digits.length <= 13) {
    const cc = defaultCountryCode.replace(/\D/g, '');
    const combined = `${cc}${digits}`;
    if (combined.length >= 8 && combined.length <= 15 && !combined.startsWith('0')) {
      return `+${combined}`;
    }
  }
  return null;
}

/**
 * Format canonical E.164 (`+18014491451`) for human display (`(801) 449-1451`).
 */
export function formatPhoneDisplay(input: string): string {
  const e164 = normalizeToE164(input);
  if (!e164) return input;
  if (e164.startsWith('+1') && e164.length === 12) {
    const d = e164.slice(2);
    return `(${d.slice(0, 3)}) ${d.slice(3, 6)}-${d.slice(6)}`;
  }
  return e164;
}

/**
 * Conservative, high-precision regex matching North American & E.164 phone numbers
 * in free text (Gmail threads, Drive descriptions, Roofr job cards) while avoiding
 * false positives on dates, dollar amounts, timestamps, and zip codes.
 */
const PHONE_CANDIDATE_REGEX =
  /(?<![\d+\w])(?:\+1[\s.-]?)?(?:\([2-9]\d{2}\)|[2-9]\d{2})[\s.-][2-9]\d{2}[\s.-]\d{4}(?!\d)|(?<![\d+\w])\+1[2-9]\d{2}[2-9]\d{6}(?!\d)|(?<![\d+\w])1[\s.-](?:\([2-9]\d{2}\)|[2-9]\d{2})[\s.-][2-9]\d{2}[\s.-]\d{4}(?!\d)/g;

/**
 * Extract all valid, non-overlapping phone numbers from arbitrary text.
 */
export function extractPhoneMatches(text: string): PhoneMatch[] {
  if (!text || text.length < 10) return [];
  const matches: PhoneMatch[] = [];
  PHONE_CANDIDATE_REGEX.lastIndex = 0;

  let m: RegExpExecArray | null;
  while ((m = PHONE_CANDIDATE_REGEX.exec(text)) !== null) {
    const raw = m[0];
    const e164 = normalizeToE164(raw);
    if (!e164) continue;

    // Ensure no overlap with previous match
    const start = m.index;
    const end = start + raw.length;
    if (matches.length > 0 && start < matches[matches.length - 1].end) {
      continue;
    }
    matches.push({ raw, e164, start, end });
  }
  return matches;
}

/**
 * Extract the first valid E.164 phone number from a link URL (`tel:...`) or selected text.
 */
export function extractFirstPhone(textOrUrl: string | undefined | null): string | null {
  if (!textOrUrl) return null;
  const direct = normalizeToE164(textOrUrl);
  if (direct) return direct;
  const matches = extractPhoneMatches(textOrUrl);
  return matches.length > 0 ? matches[0].e164 : null;
}
