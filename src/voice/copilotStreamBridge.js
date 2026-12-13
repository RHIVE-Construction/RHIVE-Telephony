'use strict';

/**
 * ============================================================================
 * RHIVE SOVEREIGN TELEPHONY OS — PHASE 5: ZERO-TAX HUMAN-CALL AI CO-PILOT BRIDGE
 * ============================================================================
 * ARCHITECTURE:
 * - Zero-Tax Client-Driven WebSocket Bridge mounted at `/ws/copilot`:
 *     * Accepts authenticated WebSocket connections directly from Chrome Web App,
 *       Chrome MV3 Offscreen Document, and Native Pixel Android App
 *       ($0.0000/min Twilio Media Stream fee!).
 *     * Streams dual-channel audio or live PCM/Opus/WebM frames
 *       (`track: 'rep' | 'caller'`) alongside call metadata (`callSid`,
 *       `callerPhone`, `rhiveNumber`, `assignedUid`), plus live transcript turns.
 *     * Supports optional Twilio Media Stream JSON envelope format (`connected`,
 *       `start`, `media`, `stop`) on failover legs without breaking clients.
 * - Strict Fail-Closed Firebase Auth on WebSocket Upgrade:
 *     * Uses injected `verifyFirebaseIdToken` callback (or lazy-loaded
 *       `src/auth/firebaseAuthMiddleware.js`). Rejects missing/invalid/unverified
 *       tokens with HTTP 401 before handshake (or WS close code 1008 if invoked
 *       post-upgrade).
 * - Instant Caller Intelligence Screen-Pop (`caller_dossier`):
 *     * Matches `callerPhone` against VIP Directory (`services/vipDirectory.js`),
 *       Google Contacts (`services/googleContacts.js`), and Firestore call history,
 *       contacts, verifications, and Google Drive project folders.
 * - Real-Time Silent Objection & Roofing Coaching (`copilot_hint`):
 *     * Buffers rolling transcript turns (and optionally transcribes audio chunks
 *       via Gemini Flash with clean offline fallback).
 *     * Detects roofing objections & questions (pricing pushback, Utah UPPA
 *       insurance compliance, pre-1972 slat board decking, gutter sizing,
 *       Owens Corning Duration FLEX specs, active leak mitigation, aerial vs
 *       on-site inspection rules) adhering strictly to all 18 RHIVE Must-Invariants
 *       in `services/aquaGoldfishLoop.js`.
 *     * Strictly SILENT: pushes JSON hint cards to rep UI ONLY — NEVER speaks
 *       aloud or emits audio to the customer.
 * - Post-Call Guarded Autopilot Generator (on `stop` or disconnect):
 *     * Persists full dual-speaker transcript into `call_transcripts/{callSid}`
 *       (`isDeleted: false`).
 *     * Updates `telephony_calls/{callSid}` with `aiSummary`, `actionItems`,
 *       `sentiment`, and `qaScore` (zero-hallucination Invariant I-18).
 *     * Automatically queues Guarded Autopilot 1-tap approval items into
 *       `ai_approval_queue` (custom follow-up SMS, certified quote link draft,
 *       UPPA scope SMS, or Honey AI callback) — NEVER auto-sending without tap!
 *     * Invokes injected `fcmPushService.sendWidgetSyncPush()` so Pixel Glance
 *       Widget #2 (`HotLeadsApprovalsWidget`) lights up immediately.
 * - Strict User Rule [3] Governance:
 *     * ZERO Firestore `.set()` calls and ZERO hard `.delete()` calls.
 * ============================================================================
 */

const crypto = require('crypto');
const { EventEmitter } = require('events');
const defaultVipDirectory = require('../../services/vipDirectory');
const { AQUA_MUST_INVARIANTS } = require('../../services/aquaGoldfishLoop');
const { normalizeRoofingTranscript, RHIVE_CUSTOM_VOCABULARY } = require('../../services/roofingLexicon');
const {
  FALLBACK_AUDIT_MODEL,
  GOLDFISH_MODEL,
  generateWithModelFallback
} = require('../../services/decisionsAuditor');

const WS_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
const WS_OPEN = 1;
const WS_CLOSING = 2;
const WS_CLOSED = 3;

function encodeRfc6455Frame(opcode, payloadBuf) {
  const payload = Buffer.isBuffer(payloadBuf) ? payloadBuf : Buffer.from(String(payloadBuf || ''), 'utf8');
  const len = payload.length;
  let header;
  if (len < 126) {
    header = Buffer.alloc(2);
    header[0] = 0x80 | (opcode & 0x0f);
    header[1] = len;
  } else if (len < 65536) {
    header = Buffer.alloc(4);
    header[0] = 0x80 | (opcode & 0x0f);
    header[1] = 126;
    header.writeUInt16BE(len, 2);
  } else {
    header = Buffer.alloc(10);
    header[0] = 0x80 | (opcode & 0x0f);
    header[1] = 127;
    header.writeBigUInt64BE(BigInt(len), 2);
  }
  return Buffer.concat([header, payload]);
}

/**
 * Zero-dependency RFC 6455 WebSocket connection wrapper used ONLY as a clean
 * fallback when the `ws` npm package is not yet installed (e.g. pre-`npm install`
 * offline tests). In production where `ws` is installed, `ws.WebSocketServer` is used.
 */
class NativeRfc6455Socket extends EventEmitter {
  constructor(socket, protocol = '') {
    super();
    this._socket = socket;
    this.protocol = protocol || '';
    this.readyState = WS_OPEN;
    this._recvBuffer = Buffer.alloc(0);
    this._fragOpcode = null;
    this._fragChunks = [];
    this._closedEmitted = false;

    socket.on('data', (chunk) => this._onData(chunk));
    socket.on('error', (err) => this.emit('error', err));
    socket.on('close', () => this._emitClose(1006, ''));
  }

  _emitClose(code, reason) {
    if (this._closedEmitted) return;
    this._closedEmitted = true;
    this.readyState = WS_CLOSED;
    this.emit('close', code, Buffer.from(String(reason || ''), 'utf8'));
  }

  send(data) {
    if (this.readyState !== WS_OPEN || this._socket.destroyed) return;
    const isBin = Buffer.isBuffer(data) || data instanceof Uint8Array;
    const payload = isBin ? Buffer.from(data) : Buffer.from(String(data), 'utf8');
    const frame = encodeRfc6455Frame(isBin ? 0x2 : 0x1, payload);
    this._socket.write(frame);
  }

  close(code = 1000, reason = '') {
    if (this.readyState === WS_CLOSED || this.readyState === WS_CLOSING) return;
    this.readyState = WS_CLOSING;
    const reasonBuf = Buffer.from(String(reason || ''), 'utf8');
    const body = Buffer.alloc(2 + reasonBuf.length);
    body.writeUInt16BE(code, 0);
    reasonBuf.copy(body, 2);
    try {
      if (!this._socket.destroyed) {
        this._socket.write(encodeRfc6455Frame(0x8, body));
        this._socket.end();
      }
    } catch (_) {}
    this._emitClose(code, reason);
  }

  _onData(chunk) {
    if (!chunk || chunk.length === 0) return;
    this._recvBuffer = Buffer.concat([this._recvBuffer, chunk]);

    while (this._recvBuffer.length >= 2) {
      const b0 = this._recvBuffer[0];
      const b1 = this._recvBuffer[1];
      const fin = (b0 & 0x80) !== 0;
      const opcode = b0 & 0x0f;
      const masked = (b1 & 0x80) !== 0;
      let payloadLen = b1 & 0x7f;
      let offset = 2;

      if (payloadLen === 126) {
        if (this._recvBuffer.length < 4) return;
        payloadLen = this._recvBuffer.readUInt16BE(2);
        offset = 4;
      } else if (payloadLen === 127) {
        if (this._recvBuffer.length < 10) return;
        payloadLen = Number(this._recvBuffer.readBigUInt64BE(2));
        offset = 10;
      }

      const maskLen = masked ? 4 : 0;
      if (this._recvBuffer.length < offset + maskLen + payloadLen) return;

      let maskKey = null;
      if (masked) {
        maskKey = this._recvBuffer.subarray(offset, offset + 4);
        offset += 4;
      }

      const rawPayload = Buffer.from(this._recvBuffer.subarray(offset, offset + payloadLen));
      this._recvBuffer = this._recvBuffer.subarray(offset + payloadLen);

      if (masked && maskKey) {
        for (let i = 0; i < rawPayload.length; i++) {
          rawPayload[i] ^= maskKey[i & 3];
        }
      }

      if (opcode === 0x8) {
        const closeCode = rawPayload.length >= 2 ? rawPayload.readUInt16BE(0) : 1000;
        const closeReason = rawPayload.length > 2 ? rawPayload.subarray(2).toString('utf8') : '';
        try {
          if (!this._socket.destroyed) {
            this._socket.write(encodeRfc6455Frame(0x8, rawPayload.subarray(0, 2)));
            this._socket.end();
          }
        } catch (_) {}
        this._emitClose(closeCode, closeReason);
        return;
      }

      if (opcode === 0x9) {
        if (!this._socket.destroyed) {
          this._socket.write(encodeRfc6455Frame(0xA, rawPayload));
        }
        continue;
      }

      if (opcode === 0xA) continue;

      if (opcode === 0x0) {
        this._fragChunks.push(rawPayload);
        if (fin && this._fragOpcode !== null) {
          const full = Buffer.concat(this._fragChunks);
          const isBin = this._fragOpcode === 0x2;
          this._fragOpcode = null;
          this._fragChunks = [];
          this.emit('message', full, isBin);
        }
      } else if (opcode === 0x1 || opcode === 0x2) {
        if (fin) {
          this.emit('message', rawPayload, opcode === 0x2);
        } else {
          this._fragOpcode = opcode;
          this._fragChunks = [rawPayload];
        }
      }
    }
  }
}

class NativeRfc6455WebSocketServer extends EventEmitter {
  constructor(options = {}) {
    super();
    this._handleProtocols = typeof options.handleProtocols === 'function' ? options.handleProtocols : null;
    this._clients = [];
  }

  handleUpgrade(request, socket, head, callback) {
    const key = String((request && request.headers && request.headers['sec-websocket-key']) || '').trim();
    if (!key) {
      socket.write('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n');
      socket.destroy();
      return;
    }

    const accept = crypto.createHash('sha1').update(key + WS_GUID).digest('base64');
    const rawProtos = String((request.headers && request.headers['sec-websocket-protocol']) || '')
      .split(',')
      .map((p) => p.trim())
      .filter(Boolean);

    let chosenProtocol = '';
    if (rawProtos.length > 0 && this._handleProtocols) {
      const selected = this._handleProtocols(new Set(rawProtos), request);
      if (typeof selected === 'string' && selected) {
        chosenProtocol = selected;
      }
    }

    const respLines = [
      'HTTP/1.1 101 Switching Protocols',
      'Upgrade: websocket',
      'Connection: Upgrade',
      `Sec-WebSocket-Accept: ${accept}`
    ];
    if (chosenProtocol) {
      respLines.push(`Sec-WebSocket-Protocol: ${chosenProtocol}`);
    }
    respLines.push('', '');
    socket.write(respLines.join('\r\n'));

    const ws = new NativeRfc6455Socket(socket, chosenProtocol);
    this._clients.push(ws);
    ws.on('close', () => {
      const idx = this._clients.indexOf(ws);
      if (idx !== -1) this._clients.splice(idx, 1);
    });

    if (typeof callback === 'function') {
      callback(ws, request);
    }
    if (head && head.length > 0) {
      ws._onData(head);
    }
  }

  close(cb) {
    for (const ws of [...this._clients]) {
      try { ws.close(1001, 'Server closing'); } catch (_) {}
    }
    this._clients = [];
    if (typeof cb === 'function') cb();
  }
}

function loadWsModule() {
  try {
    const mod = require('ws');
    if (mod && mod.WebSocketServer && mod.WebSocket) {
      return mod;
    }
  } catch (_) {}
  return {
    WebSocketServer: NativeRfc6455WebSocketServer,
    WebSocket: { OPEN: WS_OPEN, CLOSING: WS_CLOSING, CLOSED: WS_CLOSED }
  };
}

function loadDefaultDbTier() {
  try {
    return require('../../db/firestore');
  } catch (_) {
    return null;
  }
}

function loadDefaultGoogleContacts() {
  try {
    return require('../../services/googleContacts');
  } catch (_) {
    return null;
  }
}

const { WebSocketServer, WebSocket } = loadWsModule();
const dbTier = loadDefaultDbTier();
const defaultGoogleContacts = loadDefaultGoogleContacts();

const COPILOT_WS_PATH = '/ws/copilot';
const LIVE_TRANSCRIBE_MODEL = process.env.LIVE_TRANSCRIBE_MODEL || 'gemini-transcribe-live-1';
const LIVE_COACHING_MODEL = process.env.LIVE_COACHING_MODEL || 'gemini-3.8-flash';
const LIVE_COACHING_THINKING_CONFIG = Object.freeze({ thinkingBudget: 0 });
const DEFAULT_AUDIO_FLUSH_BYTES = 16000;
const DEFAULT_HINT_COOLDOWN_MS = 45 * 1000;
const DEFAULT_LIVE_STT_ROLLOVER_MS = 9 * 60 * 1000; // Proactive 9-min rollover (<10-min Gemini Live session cap)
const DEFAULT_LIVE_STT_ROLLOVER_DRAIN_MS = 600;
const DEFAULT_LIVE_STT_STOP_DRAIN_MS = 250;
const DEFAULT_LIVE_STT_VAD_SILENCE_MS = 450;
const DEFAULT_LIVE_STT_VAD_PREFIX_MS = 100;
const MAX_LIVE_STT_PENDING_FRAMES = 64;
const DEFAULT_DYNAMIC_COACHING_COOLDOWN_MS = 12 * 1000;
const DEFAULT_DYNAMIC_COACHING_TIMEOUT_MS = 4500;
const MAX_TRANSCRIPT_TURNS = 500;
const MAX_AUDIO_BUFFER_BYTES = 256 * 1024;
const COPILOT_SUBPROTOCOL = 'rhive-copilot-v1';

const WASATCH_FRONT_CITIES = [
  'salt lake city', 'salt lake', 'sandy', 'draper', 'south jordan', 'west jordan',
  'riverton', 'herriman', 'bluffdale', 'lehi', 'american fork', 'pleasant grove',
  'lindon', 'orem', 'provo', 'springville', 'spanish fork', 'payson', 'saratoga springs',
  'eagle mountain', 'murray', 'midvale', 'cottonwood heights', 'holladay', 'millcreek',
  'taylorsville', 'west valley', 'kearns', 'magna', 'bountiful', 'north salt lake',
  'woods cross', 'centerville', 'farmington', 'kaysville', 'layton', 'syracuse',
  'clearfield', 'clinton', 'roy', 'ogden', 'south ogden', 'north ogden', 'brigham city',
  'tooele', 'stansbury park', 'grantsville', 'park city', 'heber', 'midway', 'alpine',
  'highland', 'cedar hills', 'vineyard', 'mapleton', 'salem', 'logan', 'smithfield'
];

// Banned customer-facing wording per AQUA Invariants I-05, I-07, I-10, I-13, I-16
const FORBIDDEN_SPOKEN_PATTERNS = Object.freeze([
  { id: 'I-05', label: 'Spoken slat-deck dollar price ($78)', regex: /(\$\s*78\b|\bseventy[\s-]eight dollars\b)/i },
  { id: 'I-07', label: 'Asked preferred shingle material', regex: /\b(what material do you prefer|which shingle material would you like|what kind of shingles do you want)\b/i },
  { id: 'I-10', label: 'Asked gutter linear footage', regex: /\b(how many linear feet|what is your linear footage|linear footage of gutters)\b/i },
  { id: 'I-13', label: 'Brand phonetic/title drift', regex: /\b(ry-hive|ryehive|re-hive|rehive|ai roofing specialist|concierge|happy to help)\b|<break\b/i },
  { id: 'I-16', label: 'Banned vocabulary or VIP leak', regex: /\b(help|helping|happy to|vip protocol|vip fast-pass|vip account|fast[\s-]?pass|direct transfer protocol)\b/i }
]);

// ============================================================================
// 1. REAL-TIME SILENT ROOFING OBJECTION & 18-INVARIANT COACHING PLAYBOOKS
// ============================================================================
// Every `script` below is strictly audited against RHIVE's 18 Must-Invariants:
// - ZERO "help" / "helping" / "happy to" / "VIP" / "$78" / "linear feet"
// - Uses "wood foundation", "clean removal", "complete seal", "certified quote"
const COACHING_PLAYBOOKS = Object.freeze([
  {
    id: 'utah_uppa_insurance',
    category: 'insurance_uppa',
    title: 'Utah UPPA Insurance Compliance Guardrail',
    discTag: 'UPPA',
    severity: 'high',
    invariantIds: ['I-09', 'I-06'],
    triggerRegex: /\b(insurance|adjuster|claim|deductible|waive(?:\s+the)?\s+deductible|uppa|public adjuster|supplement|hail claim|storm claim|wind claim|state farm|allstate|usaa|farmers|liberty mutual|progressive|negotiate with (?:my |the )?insurance|cover my roof)\b/i,
    coachingBullets: [
      'UTAH UPPA LAW (I-09): RHIVE cannot negotiate claims, interpret coverage, act as a public adjuster, or waive deductibles.',
      'Offer an objective scope-of-work report documenting visible storm damage for the homeowner to share directly with their adjuster.',
      'Storm/insurance claims qualify for an on-site forensic inspection under RHIVE Exception #2 (I-06).'
    ],
    script: 'Under Utah UPPA guidelines, we provide an objective scope-of-work report documenting visible storm damage that you can share directly with your adjuster—and storm claims qualify for a full on-site inspection.'
  },
  {
    id: 'pre1972_slat_board',
    category: 'slat_board_decking',
    title: 'Pre-1972 Slat Board Decking Protocol (No Spoken $)',
    discTag: 'C',
    severity: 'high',
    invariantIds: ['I-05', 'I-06'],
    triggerRegex: /\b(slat[\s-]*board|spaced decking|skip sheathing|wood planks?|re-?sheath(?:ing)?|osb|plywood|decking cost|per sheet|pre[\s-]*1972|built in 19[0-6]\d|built in 197[01]|older home decking|solid base|78\s*(?:dollars|bucks|a sheet|per sheet))\b/i,
    coachingBullets: [
      'INVARIANT I-05: NEVER speak "$78 per sheet" or per-sheet dollar amounts aloud on the phone.',
      'State clearly that any required re-sheathing is documented under unforeseen expenses in the written agreement.',
      'INVARIANT I-06: NEVER book an on-site inspection solely for slat board decking—keep standard replacement on remote aerial scan.'
    ],
    script: 'For homes built before 1972, our crew inspects the wood foundation during clean removal—any required re-sheathing is transparently documented under unforeseen expenses in your written agreement.'
  },
  {
    id: 'pricing_pushback',
    category: 'pricing_pushback',
    title: 'Pricing Pushback -> Commercial-Grade Baseline & DISC Pivot',
    discTag: 'C',
    severity: 'medium',
    invariantIds: ['I-07', 'I-08', 'I-11'],
    triggerRegex: /\b(too\s+expensive|more\s+expensive|too\s+high|(?:price|quote|estimate|bid)\s+is\s+(?:too\s+)?high(?:er)?|higher\s+than\s+(?:another|other|the)|cost\s+too\s+much|cheaper\s+(?:quote|bid|estimate)|lower\s+(?:quote|bid|estimate)|another\s+(?:roofer|quote|bid|estimate)|other\s+(?:quote|bid|estimate)|beat\s+(?:their|that)\s+price|match\s+(?:their|a)\s+(?:quote|price|bid)|discount|how\s+much|what(?:'s| is)\s+the\s+(?:cost|price)|budget|afford|why\s+so\s+much|ballpark)\b/i,
    coachingBullets: [
      'Anchor on RHIVE baseline: commercial-grade Owens Corning Duration w/ SureNail (130 MPH wind rating) vs contractor-grade spec bids.',
      'Never ask preferred shingle material (I-07) and never discount blindly.',
      'Ask the <20-word DISC priority question (I-08) to calibrate speed (D) vs cost (C) vs max warranty (S/I).'
    ],
    script: 'Our certified quote starts at commercial-grade Owens Corning Duration with SureNail 130 MPH wind protection—what matters most for your home: getting on the schedule quickly, keeping costs down, or maximum warranty protection?'
  },
  {
    id: 'gutter_sizing',
    category: 'gutter_sizing',
    title: 'Gutter Sizing -> "Suit to the Body" (Zero Linear Feet)',
    discTag: 'S',
    severity: 'medium',
    invariantIds: ['I-10'],
    triggerRegex: /\b(gutter|gutters|downspout|downspouts|linear\s+f(?:ee|oo)t|linear\s+footage|rain\s+gutter|fascia\s+gutter|seamless\s+gutter)\b/i,
    coachingBullets: [
      'INVARIANT I-10: NEVER ask the homeowner for gutter linear footage.',
      'Ask strictly: "Front, back, or all the way around?"',
      'Use the RHIVE metaphor: gutters are tailored to the roof like a suit to the body.'
    ],
    script: 'No need to measure—are you looking at gutters on the front, back, or all the way around? We tailor every seamless gutter run directly to your roof like a suit to the body.'
  },
  {
    id: 'owens_corning_duration_flex',
    category: 'shingle_specs',
    title: 'Owens Corning Duration & Duration FLEX (Class 4 SBS)',
    discTag: 'S',
    severity: 'medium',
    invariantIds: ['I-07'],
    triggerRegex: /\b(duration\s+flex|class\s*4|sbs|rubberized|impact[\s-]*resistant|hail[\s-]*resistant|owens\s+corning|sure[\s-]*nail|what\s+shingle|which\s+shingle|shingle\s+(?:brand|grade|spec|warranty)|gaf|certainteed|iko|malarkey|wind\s+rating|130\s*mph)\b/i,
    coachingBullets: [
      'INVARIANT I-07: Never ask "what material do you prefer?" — Duration w/ SureNail is RHIVE baseline.',
      'Baseline: Owens Corning Duration w/ triple-layer woven SureNail strip, 130 MPH wind rating.',
      'Optional Upgrade (never pushed on leaks): Duration FLEX adds Class 4 UL 2218 SBS rubberized polymer hail armor for Wasatch Front storms.'
    ],
    script: 'Our standard baseline is commercial-grade Owens Corning Duration with the triple-layer SureNail strip rated to 130 MPH—and for Wasatch Front hail defense, Owens Corning Duration FLEX upgrades to Class 4 SBS rubberized polymer impact armor.'
  },
  {
    id: 'active_leak_emergency',
    category: 'active_leak',
    title: 'Active Interior Leak -> $150 Credited Tarp Stabilization',
    discTag: 'D',
    severity: 'critical',
    invariantIds: ['I-09', 'I-06'],
    triggerRegex: /\b(active\s+leak|leaking\s+right\s+now|water\s+(?:dripping|coming\s+in|pouring)|dripping\s+(?:through|from|into|inside)|wet\s+(?:ceiling|drywall)|emergency\s+tarp|need\s+a\s+tarp|tarping)\b/i,
    coachingBullets: [
      'INVARIANT I-09: Prioritize halting drywall/floor damage immediately—NEVER pitch shingle upgrades during an active leak.',
      'State clearly: emergency tarp mobilization is covered under insurance mitigation in our experience, or $150 credited 100% toward permanent repair/replacement.',
      'Active interior leaks qualify for urgent on-site dispatch (Exception #3, 3-hour arrival cushion).'
    ],
    script: 'Let us protect your interior right away—our emergency tarp mobilization is covered under insurance mitigation in our experience, or $150 credited 100% toward permanent repair or replacement.'
  },
  {
    id: 'remote_aerial_vs_onsite',
    category: 'inspection_model',
    title: 'Remote Aerial Default vs 5 On-Site Exceptions',
    discTag: 'D',
    severity: 'medium',
    invariantIds: ['I-06'],
    triggerRegex: /\b(come\s+out\s+to\s+look|send\s+someone\s+out|in[\s-]*person\s+estimate|walk\s+the\s+roof|on[\s-]*site\s+inspection|come\s+measure|do\s+you\s+inspect\s+in\s+person)\b/i,
    coachingBullets: [
      'INVARIANT I-06: Standard residential replacements use high-definition remote aerial scans for a fast certified quote.',
      'Minor visible repairs use a 15-min Google Meet smartphone video call.',
      'On-site visits are limited to 5 exceptions: (1) Commercial, (2) Storm/UPPA, (3) Active Leak Tarp, (4) Repair >15 yrs, (5) Repair <15 yrs without clear exterior photos.'
    ],
    script: 'For standard replacements we build your certified quote from high-definition aerial scans so you get exact numbers fast—and we schedule on-site walkthroughs for storm claims, active leaks, commercial properties, or older repairs.'
  }
]);

// ============================================================================
// 2. PHONE, DISC & USER RULE [3] STORE HELPERS
// ============================================================================

function cleanPhone10(phone) {
  if (!phone) return '';
  const digits = String(phone).replace(/[^0-9]/g, '');
  if (digits.length === 11 && digits.startsWith('1')) return digits.slice(1);
  return digits.length >= 10 ? digits.slice(-10) : digits;
}

function normalizePhoneE164(phone) {
  if (!phone) return '';
  const raw = String(phone).trim();
  const digits = raw.replace(/[^0-9]/g, '');
  if (!digits) return '';
  if (digits.length === 10) return `+1${digits}`;
  if (digits.length === 11 && digits.startsWith('1')) return `+${digits}`;
  return raw.startsWith('+') ? `+${digits}` : `+${digits}`;
}

function clonePlain(obj) {
  if (obj === null || obj === undefined) return obj;
  return JSON.parse(JSON.stringify(obj));
}

function safeJsonParse(raw) {
  if (typeof raw !== 'string') return null;
  try {
    return JSON.parse(raw);
  } catch (_) {
    return null;
  }
}

/**
 * Default Firestore store adapter wrapping `db/firestore.js`.
 * Strictly obeys User Rule [3]: ZERO `.set()` and ZERO hard `.delete()`.
 */
function createFirestoreStore(customDbTier = dbTier) {
  return {
    async getDoc(collectionName, docId) {
      if (!customDbTier || typeof customDbTier.initFirestore !== 'function') return null;
      const db = customDbTier.initFirestore();
      if (!db || !docId) return null;
      const snap = await db.collection(collectionName).doc(String(docId)).get();
      if (!snap.exists) return null;
      return { id: snap.id, ...snap.data() };
    },

    async listActive(collectionName, filterFn = null, limit = 100) {
      if (!customDbTier || typeof customDbTier.queryActive !== 'function') return [];
      const q = customDbTier.queryActive(collectionName);
      if (!q) return [];
      const snap = await q.limit(limit).get();
      const rows = [];
      snap.forEach((doc) => {
        const item = { id: doc.id, ...doc.data() };
        if (item.isDeleted !== true && (!filterFn || filterFn(item))) {
          rows.push(item);
        }
      });
      return rows;
    },

    async createDocument(collectionName, docId, data) {
      if (!customDbTier || typeof customDbTier.createDocument !== 'function') return null;
      return await customDbTier.createDocument(collectionName, docId, data);
    },

    async patchDocument(collectionName, docId, patchData) {
      if (!customDbTier || typeof customDbTier.patchDocument !== 'function') return null;
      return await customDbTier.patchDocument(collectionName, docId, patchData);
    },

    async safeUpsert(collectionName, docId, patchData, defaultCreateData = {}) {
      if (!customDbTier || typeof customDbTier.safeUpsert !== 'function') return null;
      return await customDbTier.safeUpsert(collectionName, docId, patchData, defaultCreateData);
    },

    async softDeleteDocument(collectionName, docId, auditInfo = {}) {
      if (!customDbTier || typeof customDbTier.softDeleteDocument !== 'function') {
        return { success: false, error: 'Database unavailable' };
      }
      return await customDbTier.softDeleteDocument(collectionName, docId, auditInfo);
    }
  };
}

/**
 * Deterministic offline in-memory store mirroring `db/firestore.js` User Rule [3]
 * semantics strictly (zero `.set()`, zero hard deletes, mandatory `isDeleted: false`).
 */
function createMemoryStore(seedCollections = {}) {
  const collections = Object.create(null);
  const operations = [];

  function ensureCollection(name) {
    if (!collections[name]) {
      collections[name] = Object.create(null);
    }
    return collections[name];
  }

  for (const colName of Object.keys(seedCollections || {})) {
    const col = ensureCollection(colName);
    const docs = seedCollections[colName] || {};
    for (const id of Object.keys(docs)) {
      col[id] = clonePlain({ id, isDeleted: false, ...docs[id] });
    }
  }

  return {
    _collections: collections,
    _operations: operations,

    async getDoc(collectionName, docId) {
      if (!docId) return null;
      const col = ensureCollection(collectionName);
      const doc = col[String(docId)];
      return doc ? clonePlain(doc) : null;
    },

    async listActive(collectionName, filterFn = null, limit = 100) {
      const col = ensureCollection(collectionName);
      const results = [];
      for (const id of Object.keys(col)) {
        const item = col[id];
        if (item && item.isDeleted !== true) {
          const copy = clonePlain(item);
          if (!filterFn || filterFn(copy)) {
            results.push(copy);
          }
        }
      }
      return results.slice(0, limit);
    },

    async createDocument(collectionName, docId, data = {}) {
      const col = ensureCollection(collectionName);
      const id = docId ? String(docId) : `${collectionName}_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
      if (col[id]) {
        const err = new Error(`Document ${collectionName}/${id} already exists`);
        err.code = 6;
        throw err;
      }
      const now = new Date().toISOString();
      const payload = clonePlain({
        ...data,
        id,
        isDeleted: false,
        createdAt: data.createdAt || now,
        updatedAt: now
      });
      col[id] = payload;
      operations.push({ op: 'createDocument', collectionName, docId: id });
      return clonePlain(payload);
    },

    async patchDocument(collectionName, docId, patchData = {}) {
      const col = ensureCollection(collectionName);
      const id = String(docId || '');
      if (!id || !col[id]) {
        const err = new Error(`Document ${collectionName}/${id} not found`);
        err.code = 5;
        throw err;
      }
      const now = new Date().toISOString();
      const updated = clonePlain({
        ...col[id],
        ...patchData,
        id,
        updatedAt: now
      });
      col[id] = updated;
      operations.push({ op: 'patchDocument', collectionName, docId: id });
      return clonePlain(updated);
    },

    async safeUpsert(collectionName, docId, patchData = {}, defaultCreateData = {}) {
      const col = ensureCollection(collectionName);
      const id = String(docId || '');
      if (!id) return null;
      const now = new Date().toISOString();
      if (col[id]) {
        const existing = col[id];
        const merged = clonePlain({
          ...existing,
          ...patchData,
          id,
          isDeleted: existing.isDeleted === true ? true : false,
          updatedAt: now
        });
        col[id] = merged;
        operations.push({ op: 'safeUpsert:update', collectionName, docId: id });
        return clonePlain(merged);
      }
      const created = clonePlain({
        ...defaultCreateData,
        ...patchData,
        id,
        isDeleted: false,
        createdAt: patchData.createdAt || defaultCreateData.createdAt || now,
        updatedAt: now
      });
      col[id] = created;
      operations.push({ op: 'safeUpsert:create', collectionName, docId: id });
      return clonePlain(created);
    },

    async softDeleteDocument(collectionName, docId, auditInfo = {}) {
      const col = ensureCollection(collectionName);
      const id = String(docId || '');
      if (!id || !col[id]) return { success: false, error: 'Document not found' };
      const now = new Date().toISOString();
      col[id] = clonePlain({
        ...col[id],
        isDeleted: true,
        deletedAt: now,
        deletedBy: auditInfo.deletedBy || 'system',
        deletionReason: auditInfo.reason || 'Soft deleted',
        updatedAt: now
      });
      operations.push({ op: 'softDeleteDocument', collectionName, docId: id });
      return { success: true, id, ...clonePlain(col[id]) };
    }
  };
}

// ============================================================================
// 3. AUTH EXTRACTION & FAIL-CLOSED WEBSOCKET UPGRADE VERIFICATION
// ============================================================================

function getDefaultVerifyFirebaseIdToken(store = null) {
  try {
    const authMod = require('../auth/firebaseAuthMiddleware');
    if (authMod && typeof authMod.verifyFirebaseIdToken === 'function') {
      return async (token) => {
        const claims = await authMod.verifyFirebaseIdToken(token);
        if (typeof authMod.resolveAuthorizedUserProfile === 'function') {
          return await authMod.resolveAuthorizedUserProfile(claims, store ? { store } : {});
        }
        return claims;
      };
    }
  } catch (_) {
    // Module may not exist in isolated pre-integration worktrees; caller should inject verifier.
  }
  return null;
}

/**
 * Extracts a Firebase ID token from:
 *   1. `Authorization: Bearer <token>` header (Native Pixel Android / Node)
 *   2. `Sec-WebSocket-Protocol` entry prefixed with `bearer.` (Browser WS without URL query token)
 *   3. `?token=<token>` or `?access_token=<token>` query param (Chrome Web / MV3 Offscreen)
 */
function extractBearerTokenFromUpgradeRequest(request) {
  const headers = (request && request.headers) || {};

  // 1. Authorization: Bearer <token>
  const authHeader = String(headers.authorization || headers.Authorization || '').trim();
  if (/^Bearer\s+/i.test(authHeader)) {
    const token = authHeader.replace(/^Bearer\s+/i, '').trim();
    if (token) return { token, source: 'authorization_header' };
  }

  // 2. Sec-WebSocket-Protocol: rhive-copilot-v1, bearer.<token>
  const protoHeader = String(headers['sec-websocket-protocol'] || '').trim();
  if (protoHeader) {
    const parts = protoHeader.split(',').map((p) => p.trim()).filter(Boolean);
    for (const part of parts) {
      if (/^bearer\./i.test(part) && part.length > 7) {
        return { token: part.slice(7).trim(), source: 'websocket_subprotocol' };
      }
    }
  }

  // 3. Query parameter ?token= or ?access_token=
  try {
    const parsedUrl = new URL(request.url || '/', 'http://localhost');
    const qToken = (parsedUrl.searchParams.get('token') || parsedUrl.searchParams.get('access_token') || '').trim();
    if (qToken) return { token: qToken, source: 'query_param' };
  } catch (_) {
    // Ignore malformed URL; handled as unauthenticated below
  }

  return { token: '', source: null };
}

function normalizeAuthResult(rawUser) {
  if (!rawUser || typeof rawUser !== 'object') {
    return null;
  }
  const uid = String(rawUser.uid || rawUser.user_id || rawUser.sub || '').trim();
  const email = String(rawUser.email || '').trim().toLowerCase();
  if (!uid || !email || !email.includes('@')) return null;
  if (rawUser.emailVerified === false || rawUser.email_verified === false) {
    return null;
  }
  return {
    uid,
    email,
    displayName: String(rawUser.displayName || rawUser.name || email.split('@')[0]),
    role: String(rawUser.role || 'field_rep'),
    emailVerified: rawUser.emailVerified !== undefined
      ? Boolean(rawUser.emailVerified)
      : (rawUser.email_verified !== undefined ? Boolean(rawUser.email_verified) : true)
  };
}

function rejectHttpUpgrade(socket, statusCode, code, message) {
  const statusText = statusCode === 403 ? 'Forbidden' : 'Unauthorized';
  const body = JSON.stringify({ success: false, code, error: message });
  const response =
    `HTTP/1.1 ${statusCode} ${statusText}\r\n` +
    `Content-Type: application/json; charset=utf-8\r\n` +
    `Content-Length: ${Buffer.byteLength(body)}\r\n` +
    `Connection: close\r\n` +
    `\r\n` +
    body;
  try {
    if (socket && !socket.destroyed) {
      socket.write(response);
      socket.end();
      socket.destroy();
    }
  } catch (_) {
    // Socket may already be torn down
  }
}

// ============================================================================
// 4. INSTANT CALLER INTELLIGENCE SCREEN-POP (`caller_dossier`)
// ============================================================================

const DISC_HINT_MAP = Object.freeze({
  D: 'D (Driver): Be brisk, lead with schedule & outcomes, skip fluff, confirm next milestone fast.',
  I: 'I (Influencer): Match warm Utah energy, highlight curb appeal, neighborhood trust, and designer aesthetics.',
  S: 'S (Steady): Emphasize complete seal, long-term warranty protection, clean removal, and step-by-step reassurance.',
  C: 'C (Analytical): Lead with Owens Corning SureNail specs, written transparency, and clear line-item logic.'
});

function inferDiscProfile({ priority = '', vipMatch = null, pastCalls = [], transcriptText = '' } = {}) {
  const exactLetter = String(priority || '').trim().toUpperCase();
  if (DISC_HINT_MAP[exactLetter]) {
    return { discProfile: exactLetter, discHint: DISC_HINT_MAP[exactLetter] };
  }

  const combined = `${priority} ${transcriptText} ${(pastCalls || []).map((c) => `${c.aiSummary || ''} ${c.notes || ''} ${c.summary || ''}`).join(' ')}`.toLowerCase();

  if (/\b(asap|quick(?:ly)?|fast|schedule\s+speed|bottom\s+line|today|urgent|right\s+now|active\s+leak|commercial)\b/i.test(combined) || (vipMatch && vipMatch.tier === 'VIP_COMMERCIAL')) {
    return { discProfile: 'D', discHint: DISC_HINT_MAP.D };
  }
  if (/\b(costs?|budget|pric(?:e|es|ing)|details?|specs?|how\s+many|compare|quote\s+breakdown|slat\s+board|decking|written\s+agreement|data)\b/i.test(combined)) {
    return { discProfile: 'C', discHint: DISC_HINT_MAP.C };
  }
  if (/\b(warranty|peace\s+of\s+mind|protection|family|long[\s-]*term|safe|trust|reliable|leak\s+free|maximum\s+warranty)\b/i.test(combined)) {
    return { discProfile: 'S', discHint: DISC_HINT_MAP.S };
  }
  if (/\b(referral|neighbor|friend|curb\s+appeal|color|look\s+great|excited|love\s+the)\b/i.test(combined)) {
    return { discProfile: 'I', discHint: DISC_HINT_MAP.I };
  }
  return {
    discProfile: 'S',
    discHint: 'S (Default Homeowner): Lead with calm Utah warmth, clear expectations, and ask the <20-word priority question (I-08).'
  };
}

function extractWasatchFrontContext({ address = '', notes = '', pastCalls = [], verification = null } = {}) {
  const candidates = [
    address,
    verification && verification.propertyAddress,
    ...(pastCalls || []).map((c) => c.propertyAddress || c.verifiedAddress || '')
  ].filter(Boolean);

  const resolvedAddress = String(candidates[0] || '').trim() || null;
  const searchBlob = `${resolvedAddress || ''} ${notes || ''} ${(pastCalls || []).map((c) => `${c.aiSummary || ''} ${c.notes || ''} ${c.summary || ''}`).join(' ')}`.toLowerCase();

  let wasatchCity = null;
  for (const city of WASATCH_FRONT_CITIES) {
    if (searchBlob.includes(city)) {
      wasatchCity = city.replace(/\b\w/g, (ch) => ch.toUpperCase());
      break;
    }
  }

  const stormNotes = [];
  if (/\b(hail|hailstorm|windstorm|storm\s+damage|blown[\s-]*off|missing\s+shingles)\b/i.test(searchBlob)) {
    stormNotes.push('Prior Wasatch Front storm/hail impact referenced — confirm Utah UPPA objective scope-of-work report.');
  }
  if (/\b(ice\s+dam|icicle|winter\s+melt|valley\s+ice)\b/i.test(searchBlob) || (verification && /yes|heavy|ice/i.test(String(verification.iceDams || '')))) {
    stormNotes.push('Wasatch Front winter ice-dam history noted — highlight ice & water shield protection.');
  }
  if (/\b(leak|water\s+intrusion|tarp|dripping)\b/i.test(searchBlob)) {
    stormNotes.push('Active or recent water intrusion noted — verify dry-in status before discussing replacement scope.');
  }
  if (verification && verification.decadeBuilt) {
    const yr = Number(String(verification.decadeBuilt).replace(/[^0-9]/g, '').slice(0, 4));
    if (yr > 1800 && yr < 1972) {
      stormNotes.push(`Pre-1972 build (${verification.decadeBuilt}) — watch for slat board decking (I-05: ZERO spoken per-sheet $).`);
    }
  }
  if (wasatchCity && stormNotes.length === 0) {
    stormNotes.push(`Wasatch Front service corridor (${wasatchCity}, UT) — confirm remote aerial scan eligibility (I-06).`);
  }

  return {
    wasatchFrontAddress: resolvedAddress,
    wasatchCity,
    stormNotes
  };
}

async function buildCallerDossier({
  callerPhone = '',
  callerName = '',
  propertyAddress = '',
  vipDirectory = defaultVipDirectory,
  googleContacts = defaultGoogleContacts,
  store = null,
  lookupDriveFolder = null
} = {}) {
  const phoneE164 = normalizePhoneE164(callerPhone);
  const phone10 = cleanPhone10(callerPhone);

  const [vipRes, contactRes, callsRes, fsContactRes, verificationRes] = await Promise.allSettled([
    // 1. VIP Directory lookup
    Promise.resolve().then(() => {
      if (!vipDirectory || typeof vipDirectory.matchVipOrCustomer !== 'function') {
        return { matched: false };
      }
      return vipDirectory.matchVipOrCustomer({
        phone: phoneE164 || callerPhone,
        callerName,
        propertyAddress
      });
    }),

    // 2. Google Contacts lookup
    Promise.resolve().then(async () => {
      if (!googleContacts || typeof googleContacts.lookupContactByPhone !== 'function' || !phone10) {
        return null;
      }
      return await googleContacts.lookupContactByPhone(phoneE164 || phone10);
    }),

    // 3. Firestore past calls history (`telephony_calls` with `call_logs` fallback)
    Promise.resolve().then(async () => {
      if (!store || typeof store.listActive !== 'function' || !phone10) return [];
      const matchByPhone = (doc) => {
        const docPhone10 = cleanPhone10(doc.callerPhone || doc.contact_number || doc.from || '');
        return Boolean(docPhone10 && docPhone10 === phone10);
      };
      let activeCalls = await store.listActive('telephony_calls', matchByPhone, 20);
      if (activeCalls.length === 0) {
        activeCalls = await store.listActive('call_logs', matchByPhone, 20);
      }
      activeCalls.sort((a, b) => new Date(b.completedAt || b.updatedAt || b.timestamp || 0) - new Date(a.completedAt || a.updatedAt || a.timestamp || 0));
      return activeCalls.slice(0, 8);
    }),

    // 4. Firestore contacts profile
    Promise.resolve().then(async () => {
      if (!store || !phone10) return null;
      if (typeof store.getDoc === 'function') {
        const direct = (await store.getDoc('contacts', phoneE164)) || (await store.getDoc('contacts', phone10));
        if (direct && direct.isDeleted !== true) return direct;
      }
      if (typeof store.listActive === 'function') {
        const matched = await store.listActive('contacts', (doc) => cleanPhone10(doc.phone || doc.id) === phone10, 5);
        return matched[0] || null;
      }
      return null;
    }),

    // 5. Firestore call_verifications (project intake context)
    Promise.resolve().then(async () => {
      if (!store || !phone10 || typeof store.getDoc !== 'function') return null;
      const doc = (await store.getDoc('call_verifications', phone10)) || (await store.getDoc('call_verifications', phoneE164));
      return doc && doc.isDeleted !== true ? doc : null;
    })
  ]);

  const vipMatch = vipRes.status === 'fulfilled' && vipRes.value ? vipRes.value : { matched: false };
  const googleContact = contactRes.status === 'fulfilled' ? contactRes.value : null;
  const pastCallsRaw = callsRes.status === 'fulfilled' && Array.isArray(callsRes.value) ? callsRes.value : [];
  const fsContact = fsContactRes.status === 'fulfilled' ? fsContactRes.value : null;
  const verification = verificationRes.status === 'fulfilled' ? verificationRes.value : null;

  const resolvedName =
    String(
      (googleContact && googleContact.name) ||
      (fsContact && (fsContact.full_name || fsContact.name)) ||
      (vipMatch.matched && (vipMatch.matchedContactName || vipMatch.accountName)) ||
      (verification && verification.callerName) ||
      (pastCallsRaw[0] && (pastCallsRaw[0].callerName || pastCallsRaw[0].contact_name)) ||
      callerName ||
      'Unknown Caller'
    ).trim();

  const resolvedOrg = String(
    (vipMatch.matched && vipMatch.accountName) ||
    (googleContact && googleContact.organization) ||
    (fsContact && (fsContact.company || fsContact.companyName)) ||
    ''
  ).trim() || null;

  // Drive folder URL resolution (Firestore -> VIP folder match -> custom lookup -> null)
  let driveFolderUrl =
    (fsContact && (fsContact.driveFolderUrl || fsContact.projectFolderUrl)) ||
    (verification && verification.driveFolderUrl) ||
    (pastCallsRaw.find((c) => c.driveFolderUrl || c.projectFolderUrl)?.driveFolderUrl) ||
    (vipMatch && vipMatch.driveFolderUrl) ||
    (vipMatch && vipMatch.driveFolderId ? `https://drive.google.com/drive/folders/${vipMatch.driveFolderId}` : null) ||
    null;
  let driveFolderName = (fsContact && fsContact.driveFolderName) || (vipMatch.matched ? vipMatch.accountName : null);

  if (!driveFolderUrl && typeof lookupDriveFolder === 'function') {
    try {
      const folderHit = await lookupDriveFolder({
        callerPhone: phoneE164 || callerPhone,
        phone10,
        callerName: resolvedName,
        accountName: resolvedOrg
      });
      if (folderHit) {
        driveFolderUrl = folderHit.url || (folderHit.id ? `https://drive.google.com/drive/folders/${folderHit.id}` : null);
        driveFolderName = folderHit.name || driveFolderName;
      }
    } catch (_) {
      // Non-fatal; proceed without blocking screen-pop
    }
  }

  const pastCalls = pastCallsRaw.map((c) => ({
    callSid: c.callSid || c.id || null,
    timestamp: c.completedAt || c.timestamp || c.updatedAt || null,
    direction: c.direction || 'inbound',
    summary: c.aiSummary || c.notes || (c.aiParsed && c.aiParsed.summary) || '',
    sentiment: c.sentiment || null,
    qaScore: typeof c.qaScore === 'number' ? c.qaScore : null,
    recordingDriveUrl: c.recordingDriveUrl || c.recording_url || null
  }));

  const resolvedAddress =
    propertyAddress ||
    (verification && verification.propertyAddress) ||
    (fsContact && fsContact.activeContext && fsContact.activeContext.lastPropertyAddress) ||
    (googleContact && Array.isArray(googleContact.addresses) && googleContact.addresses[0]) ||
    (pastCallsRaw[0] && pastCallsRaw[0].propertyAddress) ||
    '';

  const wasatch = extractWasatchFrontContext({
    address: resolvedAddress,
    notes: `${(fsContact && fsContact.notes) || ''} ${(verification && verification.notes) || ''}`,
    pastCalls: pastCallsRaw,
    verification
  });

  const disc = (fsContact && fsContact.discProfile)
    ? {
        discProfile: fsContact.discProfile,
        discHint: inferDiscProfile({ priority: fsContact.discProfile }).discHint
      }
    : inferDiscProfile({
        priority: (verification && verification.priority) || '',
        vipMatch,
        pastCalls: pastCallsRaw
      });

  return {
    name: resolvedName,
    phone: phoneE164 || String(callerPhone || ''),
    phone10,
    email: (googleContact && Array.isArray(googleContact.emails) && googleContact.emails[0]) || (verification && verification.verifiedEmail) || (fsContact && fsContact.email) || null,
    organization: resolvedOrg,
    isVip: Boolean(vipMatch.matched),
    vipTier: vipMatch.matched ? (vipMatch.tier || 'KNOWN_CONTACT') : null,
    accountName: vipMatch.matched ? (vipMatch.accountName || null) : resolvedOrg,
    canonicalCode: vipMatch.matched ? (vipMatch.canonicalCode || null) : null,
    preferredSpecialist: vipMatch.matched ? (vipMatch.preferredTarget || 'michael') : null,
    whisperSummary: vipMatch.matched ? (vipMatch.whisperSummary || null) : null,
    privacyShield: true,
    privacyNotice: 'INTERNAL REP SCREEN-POP ONLY: Never read CRM/Drive details or say "VIP protocol" aloud to the caller (Invariant I-16).',
    driveFolderUrl,
    driveFolderName,
    pastCallsCount: pastCalls.length,
    pastCalls,
    discProfile: disc.discProfile,
    discHint: disc.discHint,
    wasatchFrontAddress: wasatch.wasatchFrontAddress,
    wasatchCity: wasatch.wasatchCity,
    stormNotes: wasatch.stormNotes,
    roofProfile: verification ? {
      projectScope: verification.projectScope || null,
      decadeBuilt: verification.decadeBuilt || null,
      shingleLayers: verification.shingleLayers || null,
      gutterScope: verification.gutterScope || null,
      iceDams: verification.iceDams || null,
      solarStatus: verification.solarStatus || null
    } : null,
    sourcesMatched: {
      vipDirectory: Boolean(vipMatch.matched),
      googleContacts: Boolean(googleContact),
      firestoreCalls: pastCalls.length > 0,
      firestoreContact: Boolean(fsContact),
      firestoreVerification: Boolean(verification),
      googleDrive: Boolean(driveFolderUrl)
    }
  };
}

// ============================================================================
// 5. REAL-TIME SILENT OBJECTION DETECTION & 18-INVARIANT GUARDRAILS
// ============================================================================

/**
 * Verifies a customer-facing script obeys RHIVE's 18 Must-Invariants (no banned
 * vocabulary, no spoken $78 slat price, no linear feet ask, no VIP leaks).
 */
function validateHintInvariantCompliance(scriptText) {
  const violations = [];
  const text = String(scriptText || '');
  for (const rule of FORBIDDEN_SPOKEN_PATTERNS) {
    if (rule.regex.test(text)) {
      violations.push({ invariantId: rule.id, label: rule.label });
    }
  }
  return {
    compliant: violations.length === 0,
    violations
  };
}

/**
 * Evaluates a rep utterance (`track: 'rep'`) for real-time silent compliance
 * guardrails so the rep never accidentally breaks RHIVE's 18 Must-Invariants.
 */
function evaluateRepCompliance(text = '') {
  const s = String(text || '');
  const hints = [];

  if (/(\$\s*78\b|\bseventy[\s-]eight dollars\b|\bper sheet\b.*\$\d+)/i.test(s)) {
    hints.push({
      playbookId: 'rep_guardrail_i05_slat_price',
      category: 'compliance_guardrail',
      title: 'Silent Compliance Alert (I-05): Avoid Spoken Per-Sheet $',
      discTag: 'C',
      severity: 'critical',
      invariantIds: ['I-05'],
      coachingBullets: [
        'Pivot away from quoting per-sheet slat board dollar figures aloud.',
        'Clarify that any required re-sheathing is documented transparently under unforeseen expenses in the written agreement.'
      ],
      script: 'Any required wood foundation re-sheathing is documented clearly under unforeseen expenses in your written agreement once clean removal reveals the roof.'
    });
  }

  if (/\b(waive\s+(?:your|the)\s+deductible|we(?:'ll|'re| will)\s+negotiate\s+with\s+(?:your|the)\s+adjuster|we\s+act\s+as\s+(?:your\s+)?public\s+adjuster)\b/i.test(s)) {
    hints.push({
      playbookId: 'rep_guardrail_i09_uppa',
      category: 'compliance_guardrail',
      title: 'Silent Compliance Alert (I-09): Utah UPPA Boundary',
      discTag: 'UPPA',
      severity: 'critical',
      invariantIds: ['I-09'],
      coachingBullets: [
        'UTAH UPPA: Immediately clarify RHIVE does not negotiate insurance claims or waive deductibles.',
        'Frame our deliverable strictly as an objective scope-of-work report for the homeowner to share with their adjuster.'
      ],
      script: 'To stay strictly compliant with Utah UPPA, we prepare an objective scope-of-work report of visible storm damage that you share directly with your adjuster.'
    });
  }

  if (/\b(how many linear feet|linear footage of gutters)\b/i.test(s)) {
    hints.push({
      playbookId: 'rep_guardrail_i10_gutters',
      category: 'compliance_guardrail',
      title: 'Silent Compliance Alert (I-10): Skip Gutter Linear Feet',
      discTag: 'S',
      severity: 'medium',
      invariantIds: ['I-10'],
      coachingBullets: [
        'Use RHIVE "suit to the body" phrasing instead of asking homeowners to measure linear feet.'
      ],
      script: 'No need to measure—just let us know front, back, or all the way around and we tailor the gutters directly to your roof like a suit to the body.'
    });
  }

  return hints;
}

/**
 * Deterministic sub-millisecond roofing objection & question detector.
 * Evaluates rolling caller/rep transcript text against RHIVE's playbooks.
 */
function detectObjectionHints({
  text = '',
  track = 'caller',
  discProfile = null,
  emittedPlaybookTimestamps = Object.create(null),
  cooldownMs = DEFAULT_HINT_COOLDOWN_MS,
  nowMs = Date.now()
} = {}) {
  const normalized = normalizeRoofingTranscript(String(text || '')).trim();
  if (!normalized) return [];

  const matchedHints = [];

  if (track === 'rep') {
    const repAlerts = evaluateRepCompliance(normalized);
    for (const alert of repAlerts) {
      const lastAt = emittedPlaybookTimestamps[alert.playbookId] || 0;
      if (nowMs - lastAt >= cooldownMs) {
        emittedPlaybookTimestamps[alert.playbookId] = nowMs;
        matchedHints.push(buildHintCard(alert, { trigger: normalized.slice(0, 140), triggeredByTrack: 'rep', nowMs }));
      }
    }
    return matchedHints;
  }

  // Caller turn (or mixed audio transcript) -> evaluate all roofing objection playbooks
  for (const pb of COACHING_PLAYBOOKS) {
    if (!pb.triggerRegex.test(normalized)) continue;
    const lastAt = emittedPlaybookTimestamps[pb.id] || 0;
    if (nowMs - lastAt < cooldownMs) continue;

    emittedPlaybookTimestamps[pb.id] = nowMs;
    const adaptedDiscTag = pb.discTag === 'UPPA' ? 'UPPA' : (discProfile || pb.discTag);
    matchedHints.push(
      buildHintCard(
        {
          playbookId: pb.id,
          category: pb.category,
          title: pb.title,
          discTag: adaptedDiscTag,
          severity: pb.severity,
          invariantIds: pb.invariantIds,
          coachingBullets: pb.coachingBullets,
          script: pb.script
        },
        {
          trigger: normalized.slice(0, 140),
          triggeredByTrack: track,
          nowMs
        }
      )
    );
  }

  return matchedHints;
}

function buildHintCard(spec, { trigger, triggeredByTrack, nowMs = Date.now() }) {
  const id = `hint_${nowMs}_${crypto.randomBytes(3).toString('hex')}`;
  const card = {
    id,
    playbookId: spec.playbookId,
    category: spec.category,
    trigger,
    title: spec.title,
    script: spec.script,
    coachingBullets: Array.isArray(spec.coachingBullets) ? spec.coachingBullets : [],
    invariantIds: Array.isArray(spec.invariantIds) ? spec.invariantIds : [],
    discTag: spec.discTag || 'S',
    severity: spec.severity || 'medium',
    triggeredByTrack,
    silentOnly: true,
    neverSpeakAloud: true,
    acknowledged: false,
    triggeredAt: new Date(nowMs).toISOString()
  };
  if (spec.source) card.source = spec.source;
  if (spec.modelUsed) card.modelUsed = spec.modelUsed;
  if (typeof spec.latencyMs === 'number') card.latencyMs = spec.latencyMs;
  return card;
}

// ============================================================================
// 6. GEMINI TRANSCRIBE LIVE 1 STREAMING STT, MU-LAW PCM16 DECODER & DYNAMIC COACHING
// ============================================================================

// Standard ITU-T G.711 mu-law -> signed 16-bit linear PCM lookup table
const MULAW_TO_PCM16_TABLE = new Int16Array(256);
for (let i = 0; i < 256; i++) {
  const ulaw = ~i;
  const sign = ulaw & 0x80;
  const exponent = (ulaw & 0x70) >> 4;
  const mantissa = ulaw & 0x0f;
  const sample = (((mantissa << 3) + 0x84) << exponent) - 0x84;
  MULAW_TO_PCM16_TABLE[i] = sign ? -sample : sample;
}

/**
 * Decodes 8kHz G.711 mu-law telephony audio to signed 16-bit little-endian PCM.
 * Defaults to 16kHz linear interpolation (`upsampleTo16k: true`) for optimal
 * `gemini-transcribe-live-1` speech fidelity on PSTN failover streams.
 */
function decodeMuLawToPcm16(muLawBuf, { upsampleTo16k = true, gain = 1.0 } = {}) {
  if (!muLawBuf || !Buffer.isBuffer(muLawBuf) || muLawBuf.length === 0) {
    return Buffer.alloc(0);
  }
  const safeGain = Number.isFinite(gain) && gain > 0 ? gain : 1.0;

  if (!upsampleTo16k) {
    const out8k = Buffer.alloc(muLawBuf.length * 2);
    for (let i = 0; i < muLawBuf.length; i++) {
      let s = Math.round(MULAW_TO_PCM16_TABLE[muLawBuf[i]] * safeGain);
      if (s > 32767) s = 32767;
      else if (s < -32768) s = -32768;
      out8k.writeInt16LE(s, i * 2);
    }
    return out8k;
  }

  const out16k = Buffer.alloc(muLawBuf.length * 4);
  let prevSample = 0;
  for (let i = 0; i < muLawBuf.length; i++) {
    let curr = Math.round(MULAW_TO_PCM16_TABLE[muLawBuf[i]] * safeGain);
    if (curr > 32767) curr = 32767;
    else if (curr < -32768) curr = -32768;
    const interp = (prevSample + curr) >> 1;
    out16k.writeInt16LE(interp, i * 4);
    out16k.writeInt16LE(curr, i * 4 + 2);
    prevSample = curr;
  }
  return out16k;
}

/**
 * Determines whether an incoming audio frame can be streamed continuously to
 * `gemini-transcribe-live-1` (PCM16 at 16kHz/8kHz or G.711 mu-law decoded to PCM16)
 * vs buffered through `transcribeBufferedAudioWithGemini` (WebM/Opus/Ogg/MP4).
 */
function parseLiveAudioFormat(mimeType = '', { encoding = null, sampleRate = null } = {}) {
  const rawMime = String(mimeType || '').trim().toLowerCase();
  const rawEnc = String(encoding || '').trim().toLowerCase();

  const isMuLawMime = /^audio\/(basic|mulaw|x-mulaw|ulaw|pcmu|g711)/i.test(rawMime);
  const isMuLawEnc = rawEnc === 'mulaw' || rawEnc === 'ulaw' || rawEnc === 'pcmu' || rawEnc === 'g711';
  if (isMuLawMime || isMuLawEnc) {
    return {
      streamable: true,
      isMuLaw: true,
      inputRate: 8000,
      liveMimeType: 'audio/pcm;rate=16000'
    };
  }

  const isPcmMime = /^audio\/(pcm|l16)/i.test(rawMime);
  const isPcmEnc = rawEnc === 'pcm16' || rawEnc === 'pcm' || rawEnc === 'linear16' || rawEnc === 'l16';
  if (isPcmMime || (!rawMime && isPcmEnc)) {
    const rateMatch = rawMime.match(/rate\s*=\s*(\d+)/i);
    const parsedRate = rateMatch ? Number(rateMatch[1]) : Number(sampleRate);
    const resolvedRate = Number.isFinite(parsedRate) && parsedRate >= 8000 && parsedRate <= 48000
      ? Math.round(parsedRate)
      : 16000;
    return {
      streamable: true,
      isMuLaw: false,
      inputRate: resolvedRate,
      liveMimeType: `audio/pcm;rate=${resolvedRate}`
    };
  }

  return {
    streamable: false,
    isMuLaw: false,
    inputRate: null,
    liveMimeType: null
  };
}

function prepareLivePcmChunk(buffer, format) {
  if (!buffer || !Buffer.isBuffer(buffer) || buffer.length === 0 || !format || !format.streamable) {
    return null;
  }
  if (format.isMuLaw) {
    return {
      pcmBuffer: decodeMuLawToPcm16(buffer, { upsampleTo16k: true, gain: 1.0 }),
      liveMimeType: 'audio/pcm;rate=16000'
    };
  }
  return {
    pcmBuffer: buffer,
    liveMimeType: format.liveMimeType || 'audio/pcm;rate=16000'
  };
}

/**
 * Builds `gemini-transcribe-live-1` Live API setup config.
 * Empirically verified on Gemini Developer API:
 * - NEVER passes `languageCodes` (throws "languageCodes parameter is not supported in Gemini API.").
 * - Passes `customVocabulary` + `mode: 'SMART'` + fast VAD (`silenceDurationMs: 450`) in extended mode;
 *   automatically falls back to minimal `{ responseModalities: ['TEXT'], inputAudioTranscription: {} }`
 *   if an endpoint rejects extended fields.
 */
function buildLiveTranscribeConfig({
  useExtendedConfig = true,
  customVocabulary = RHIVE_CUSTOM_VOCABULARY,
  transcriptionMode = 'SMART',
  vadSilenceDurationMs = DEFAULT_LIVE_STT_VAD_SILENCE_MS,
  vadPrefixPaddingMs = DEFAULT_LIVE_STT_VAD_PREFIX_MS
} = {}) {
  if (!useExtendedConfig) {
    return {
      responseModalities: ['TEXT'],
      inputAudioTranscription: {}
    };
  }

  const inputAudioTranscription = {};
  if (Array.isArray(customVocabulary) && customVocabulary.length > 0) {
    inputAudioTranscription.customVocabulary = [...customVocabulary];
  }
  if (transcriptionMode === 'SMART' || transcriptionMode === 'VERBATIM') {
    inputAudioTranscription.mode = transcriptionMode;
  }

  const config = {
    responseModalities: ['TEXT'],
    inputAudioTranscription
  };

  if (Number.isFinite(vadSilenceDurationMs) && vadSilenceDurationMs > 0) {
    config.realtimeInputConfig = {
      automaticActivityDetection: {
        disabled: false,
        prefixPaddingMs: Number.isFinite(vadPrefixPaddingMs) && vadPrefixPaddingMs >= 0 ? vadPrefixPaddingMs : DEFAULT_LIVE_STT_VAD_PREFIX_MS,
        silenceDurationMs: vadSilenceDurationMs
      }
    };
  }

  return config;
}

/**
 * Persistent per-track `gemini-transcribe-live-1` streaming session manager.
 * - Zero-drop bounded frame queue during initial handshake (~90ms)
 * - Emits low-latency interim captions (`interimInputTranscription`) and finalized
 *   utterances (`inputTranscription`)
 * - Proactive 9-minute make-before-break seamless session rollover (under the 10-min cap)
 *   plus reactive rollover on server `goAway`
 * - Clean `audioStreamEnd` drain & shutdown on call stop/close
 */
class LiveTrackTranscriber {
  constructor({
    track,
    speaker,
    aiClient,
    model = LIVE_TRANSCRIBE_MODEL,
    rolloverMs = DEFAULT_LIVE_STT_ROLLOVER_MS,
    rolloverDrainMs = DEFAULT_LIVE_STT_ROLLOVER_DRAIN_MS,
    stopDrainMs = DEFAULT_LIVE_STT_STOP_DRAIN_MS,
    customVocabulary = RHIVE_CUSTOM_VOCABULARY,
    transcriptionMode = 'SMART',
    vadSilenceDurationMs = DEFAULT_LIVE_STT_VAD_SILENCE_MS,
    vadPrefixPaddingMs = DEFAULT_LIVE_STT_VAD_PREFIX_MS,
    onInterim = null,
    onFinal = null,
    onRollover = null,
    onDegraded = null,
    logger = console
  }) {
    this.track = track;
    this.speaker = speaker || (track === 'mixed' ? 'caller' : track);
    this.aiClient = aiClient;
    this.model = model || LIVE_TRANSCRIBE_MODEL;
    this.rolloverMs = rolloverMs;
    this.rolloverDrainMs = rolloverDrainMs;
    this.stopDrainMs = stopDrainMs;
    this.customVocabulary = customVocabulary;
    this.transcriptionMode = transcriptionMode;
    this.vadSilenceDurationMs = vadSilenceDurationMs;
    this.vadPrefixPaddingMs = vadPrefixPaddingMs;
    this.onInterim = typeof onInterim === 'function' ? onInterim : null;
    this.onFinal = typeof onFinal === 'function' ? onFinal : null;
    this.onRollover = typeof onRollover === 'function' ? onRollover : null;
    this.onDegraded = typeof onDegraded === 'function' ? onDegraded : null;
    this.logger = logger || console;

    this.activeSession = null;
    this.activeGeneration = 0;
    this.connectingPromise = null;
    this.rollingOver = false;
    this.draining = false;
    this.closed = false;
    this.degraded = false;
    this.usedMinimalConfig = false;

    this.pendingFrames = [];
    this.rolloverTimer = null;
    this.drainTimers = [];
    this.drainingSessions = [];
    this.inFlightFinalPromises = [];

    this.currentUtteranceId = null;
    this.lastInterimText = '';
    this.lastFinalText = '';
    this.lastFinalAtMs = 0;
    this.framesStreamed = 0;
    this.rolloverCount = 0;
    this.hasUnfinalizedAudio = false;
  }

  _clearRolloverTimer() {
    if (this.rolloverTimer) {
      clearTimeout(this.rolloverTimer);
      this.rolloverTimer = null;
    }
  }

  _clearDrainTimers() {
    for (const t of this.drainTimers) {
      clearTimeout(t);
    }
    this.drainTimers = [];
    for (const s of this.drainingSessions) {
      try { s.close(); } catch (_) {}
    }
    this.drainingSessions = [];
  }

  _scheduleRollover() {
    this._clearRolloverTimer();
    if (this.closed || this.draining || !Number.isFinite(this.rolloverMs) || this.rolloverMs <= 0) {
      return;
    }
    this.rolloverTimer = setTimeout(() => {
      this.rollover('scheduled_9m_cap').catch((err) => {
        if (this.logger && typeof this.logger.warn === 'function') {
          this.logger.warn(`[LiveTrackTranscriber:${this.track}] Rollover warning:`, err.message);
        }
      });
    }, this.rolloverMs);
    if (typeof this.rolloverTimer.unref === 'function') {
      this.rolloverTimer.unref();
    }
  }

  _handleServerMessage(msg, generation) {
    if (this.closed || !msg || typeof msg !== 'object') return;

    // Reactive rollover if Gemini signals approaching session limit
    if (msg.goAway && generation === this.activeGeneration && !this.draining && !this.rollingOver) {
      this.rollover('server_go_away').catch(() => {});
    }

    const sc = msg.serverContent;
    if (!sc || typeof sc !== 'object') return;

    // 1. Interim live captions (active generation only so draining old session never clobbers new captions)
    const interimObj = sc.interimInputTranscription;
    if (generation === this.activeGeneration && interimObj && typeof interimObj.text === 'string') {
      const normalizedInterim = normalizeRoofingTranscript(interimObj.text).trim();
      if (normalizedInterim && normalizedInterim !== this.lastInterimText) {
        if (!this.currentUtteranceId) {
          this.currentUtteranceId = `utt_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`;
        }
        this.lastInterimText = normalizedInterim;
        if (this.onInterim) {
          try {
            this.onInterim({
              utteranceId: this.currentUtteranceId,
              track: this.track,
              speaker: this.speaker,
              text: normalizedInterim,
              rawText: interimObj.text,
              languageCode: interimObj.languageCode || null,
              model: this.model
            });
          } catch (_) {}
        }
      }
    }

    // 2. Finalized utterance (accepted from both active session and draining old session during rollover)
    const finalObj = sc.inputTranscription;
    if (finalObj && typeof finalObj.text === 'string') {
      const normalizedFinal = normalizeRoofingTranscript(finalObj.text).trim();
      if (!normalizedFinal) return;

      const nowMs = Date.now();
      // Guard against duplicate delivery across a rollover boundary within 500ms
      if (normalizedFinal === this.lastFinalText && (nowMs - this.lastFinalAtMs) < 500) {
        return;
      }

      this.lastFinalText = normalizedFinal;
      this.lastFinalAtMs = nowMs;
      if (generation === this.activeGeneration) {
        this.lastInterimText = '';
        this.currentUtteranceId = null;
        this.hasUnfinalizedAudio = false;
      }

      if (this.onFinal) {
        const finalPromise = Promise.resolve(
          this.onFinal({
            track: this.track,
            speaker: this.speaker,
            text: normalizedFinal,
            rawText: finalObj.text,
            languageCode: finalObj.languageCode || null,
            model: this.model
          })
        ).catch((err) => {
          if (this.logger && typeof this.logger.warn === 'function') {
            this.logger.warn(`[LiveTrackTranscriber:${this.track}] onFinal error:`, err.message);
          }
        }).finally(() => {
          const idx = this.inFlightFinalPromises.indexOf(finalPromise);
          if (idx !== -1) this.inFlightFinalPromises.splice(idx, 1);
        });
        this.inFlightFinalPromises.push(finalPromise);
      }
    }
  }

  async _openLiveSession(generation) {
    const callbacks = {
      onopen: () => {},
      onmessage: (msg) => this._handleServerMessage(msg, generation),
      onerror: (err) => {
        if (generation !== this.activeGeneration || this.closed || this.draining) return;
        if (this.logger && typeof this.logger.warn === 'function') {
          this.logger.warn(`[LiveTrackTranscriber:${this.track}] Live API error:`, (err && err.message) || String(err));
        }
      },
      onclose: () => {
        // Ignore close events for already-superseded generations or intentional shutdown
        if (generation !== this.activeGeneration || this.closed || this.draining || this.rollingOver) {
          return;
        }
        this.activeSession = null;
        this._clearRolloverTimer();
      }
    };

    const primaryConfig = buildLiveTranscribeConfig({
      useExtendedConfig: !this.usedMinimalConfig,
      customVocabulary: this.customVocabulary,
      transcriptionMode: this.transcriptionMode,
      vadSilenceDurationMs: this.vadSilenceDurationMs,
      vadPrefixPaddingMs: this.vadPrefixPaddingMs
    });

    try {
      return await this.aiClient.live.connect({
        model: this.model,
        config: primaryConfig,
        callbacks
      });
    } catch (primaryErr) {
      if (this.usedMinimalConfig) {
        throw primaryErr;
      }
      // Graceful Developer API fallback: retry once with minimal supported config
      this.usedMinimalConfig = true;
      if (this.logger && typeof this.logger.warn === 'function') {
        this.logger.warn(
          `[LiveTrackTranscriber:${this.track}] Extended inputAudioTranscription config rejected (${primaryErr.message}); retrying with minimal config.`
        );
      }
      return await this.aiClient.live.connect({
        model: this.model,
        config: buildLiveTranscribeConfig({ useExtendedConfig: false }),
        callbacks
      });
    }
  }

  _sendFrameToSession(session, { pcmBuffer, liveMimeType, forceFlush = false }) {
    if (!session || typeof session.sendRealtimeInput !== 'function') return false;
    session.sendRealtimeInput({
      audio: {
        mimeType: liveMimeType,
        data: pcmBuffer.toString('base64')
      }
    });
    this.framesStreamed += 1;
    this.hasUnfinalizedAudio = true;
    if (forceFlush) {
      try {
        session.sendRealtimeInput({ audioStreamEnd: true });
        this.hasUnfinalizedAudio = false;
      } catch (_) {}
    }
    return true;
  }

  async ensureConnected() {
    if (this.closed || this.draining || this.degraded) return false;
    if (this.activeSession) return true;
    if (this.connectingPromise) return await this.connectingPromise;

    this.connectingPromise = (async () => {
      const nextGen = this.activeGeneration + 1;
      try {
        const session = await this._openLiveSession(nextGen);
        if (this.closed || this.draining) {
          try { session.close(); } catch (_) {}
          return false;
        }
        this.activeGeneration = nextGen;
        this.activeSession = session;
        this._scheduleRollover();

        // Flush any buffered frames captured during handshake
        const queued = this.pendingFrames.splice(0, this.pendingFrames.length);
        for (const frame of queued) {
          if (!this.activeSession || this.closed || this.draining) break;
          try {
            this._sendFrameToSession(this.activeSession, frame);
          } catch (_) {}
        }
        return true;
      } catch (err) {
        this.degraded = true;
        this.pendingFrames = [];
        if (this.logger && typeof this.logger.warn === 'function') {
          this.logger.warn(`[LiveTrackTranscriber:${this.track}] Live STT connect failed; degrading to fallback:`, err.message);
        }
        if (this.onDegraded) {
          try { this.onDegraded(err); } catch (_) {}
        }
        return false;
      } finally {
        this.connectingPromise = null;
      }
    })();

    return await this.connectingPromise;
  }

  async sendAudio({ pcmBuffer, liveMimeType, forceFlush = false }) {
    if (this.closed || this.draining || this.degraded) return false;
    if (!pcmBuffer || !Buffer.isBuffer(pcmBuffer) || pcmBuffer.length === 0) return false;

    if (!this.activeSession) {
      if (this.pendingFrames.length >= MAX_LIVE_STT_PENDING_FRAMES) {
        this.pendingFrames.shift();
      }
      this.pendingFrames.push({ pcmBuffer, liveMimeType, forceFlush });
      return await this.ensureConnected();
    }

    try {
      return this._sendFrameToSession(this.activeSession, { pcmBuffer, liveMimeType, forceFlush });
    } catch (err) {
      if (this.logger && typeof this.logger.warn === 'function') {
        this.logger.warn(`[LiveTrackTranscriber:${this.track}] sendRealtimeInput error:`, err.message);
      }
      this.activeSession = null;
      this._clearRolloverTimer();
      return false;
    }
  }

  /**
   * Proactive make-before-break seamless rollover (default 9 minutes, under the 10-minute cap).
   * Opens the replacement session BEFORE closing the outgoing session so zero audio frames drop.
   */
  async rollover(reason = 'scheduled_9m_cap') {
    if (this.closed || this.draining || this.degraded || this.rollingOver || !this.activeSession) {
      return false;
    }
    this.rollingOver = true;
    this._clearRolloverTimer();

    const oldSession = this.activeSession;
    const nextGen = this.activeGeneration + 1;

    try {
      const nextSession = await this._openLiveSession(nextGen);
      if (this.closed || this.draining) {
        try { nextSession.close(); } catch (_) {}
        return false;
      }

      // Atomic swap so incoming PCM frames immediately stream to the new session
      this.activeGeneration = nextGen;
      this.activeSession = nextSession;
      this.rolloverCount += 1;
      this._scheduleRollover();

      if (this.onRollover) {
        try {
          this.onRollover({
            track: this.track,
            reason,
            rolloverCount: this.rolloverCount,
            generation: nextGen,
            model: this.model
          });
        } catch (_) {}
      }

      // Flush trailing speech on outgoing session, wait briefly for finalization, then close
      try {
        if (typeof oldSession.sendRealtimeInput === 'function') {
          oldSession.sendRealtimeInput({ audioStreamEnd: true });
        }
      } catch (_) {}

      const drainMs = Number.isFinite(this.rolloverDrainMs) && this.rolloverDrainMs > 0 ? this.rolloverDrainMs : 0;
      if (drainMs === 0) {
        try { oldSession.close(); } catch (_) {}
      } else {
        this.drainingSessions.push(oldSession);
        const timer = setTimeout(() => {
          const sIdx = this.drainingSessions.indexOf(oldSession);
          if (sIdx !== -1) this.drainingSessions.splice(sIdx, 1);
          const tIdx = this.drainTimers.indexOf(timer);
          if (tIdx !== -1) this.drainTimers.splice(tIdx, 1);
          try { oldSession.close(); } catch (_) {}
        }, drainMs);
        if (typeof timer.unref === 'function') timer.unref();
        this.drainTimers.push(timer);
      }

      return true;
    } catch (err) {
      if (this.logger && typeof this.logger.warn === 'function') {
        this.logger.warn(`[LiveTrackTranscriber:${this.track}] Seamless rollover failed; retaining active session:`, err.message);
      }
      return false;
    } finally {
      this.rollingOver = false;
    }
  }

  async stopAndClose() {
    if (this.closed) {
      return { trailingInterimText: '', framesStreamed: this.framesStreamed, rolloverCount: this.rolloverCount };
    }
    this.draining = true;
    this._clearRolloverTimer();
    this.pendingFrames = [];

    if (this.connectingPromise) {
      await this.connectingPromise.catch(() => {});
    }

    const sess = this.activeSession;
    this.activeSession = null;

    if (sess) {
      if (this.hasUnfinalizedAudio && typeof sess.sendRealtimeInput === 'function') {
        try {
          sess.sendRealtimeInput({ audioStreamEnd: true });
        } catch (_) {}
        const drainMs = Number.isFinite(this.stopDrainMs) && this.stopDrainMs > 0 ? this.stopDrainMs : 0;
        if (drainMs > 0) {
          await new Promise((resolve) => {
            const t = setTimeout(resolve, drainMs);
            if (typeof t.unref === 'function') t.unref();
          });
        }
      }
      try { sess.close(); } catch (_) {}
    }

    this.closed = true;
    this._clearDrainTimers();
    if (this.inFlightFinalPromises.length > 0) {
      await Promise.allSettled([...this.inFlightFinalPromises]);
    }

    const trailingInterimText = this.lastInterimText && this.lastInterimText !== this.lastFinalText
      ? this.lastInterimText
      : '';
    this.lastInterimText = '';
    this.currentUtteranceId = null;

    return {
      trailingInterimText,
      framesStreamed: this.framesStreamed,
      rolloverCount: this.rolloverCount
    };
  }
}

// ============================================================================
// 6B. FAST SILENT DYNAMIC AI COACHING ENGINE (NUANCED CALLER QUESTIONS)
// ============================================================================

const NUANCED_COACHING_CUE_REGEX = /(\?|\b(?:how|what|why|when|where|can\s+you|do\s+you|will\s+you|could\s+you|is\s+there|does\s+it|warranty|solar|skylight|financing|payment|monthly|permit|hoa|timeline|schedule|how\s+long|metal\s+roof|flat\s+roof|tpo|epdm|commercial|repair|patch|ventilation|ridge\s+vent|soffit|fascia|ice\s+dam|snow\s+load|attic|chimney|flashing|valley|layer|tear[\s-]*off|disposal|magnet|nails|crew|subcontractor|licensed|insured|reference|review|worried|concern|unsure|hesitant|compare|difference|transferable|workmanship)\b)/i;

function shouldTriggerDynamicCoaching(text = '') {
  const clean = String(text || '').trim();
  if (clean.length < 18) return false;
  const wordCount = clean.split(/\s+/).filter(Boolean).length;
  if (wordCount < 4) return false;
  return NUANCED_COACHING_CUE_REGEX.test(clean);
}

/**
 * Generates a fast, strictly SILENT (`silentOnly: true`, `neverSpeakAloud: true`)
 * dynamic AI coaching hint when a caller raises a nuanced roofing question not matched
 * by static deterministic regex playbooks.
 * Benchmark-verified optimal config: `gemini-3.8-flash` + `thinkingConfig: { thinkingBudget: 0 }`.
 */
async function generateDynamicCoachingHint({
  aiClient = null,
  callerText = '',
  recentTurns = [],
  dossier = null,
  model = LIVE_COACHING_MODEL,
  thinkingConfig = LIVE_COACHING_THINKING_CONFIG,
  timeoutMs = DEFAULT_DYNAMIC_COACHING_TIMEOUT_MS,
  logger = null
} = {}) {
  const cleanCallerText = normalizeRoofingTranscript(String(callerText || '')).trim();
  if (!cleanCallerText || !aiClient || !aiClient.models || typeof aiClient.models.generateContent !== 'function') {
    return null;
  }

  const startedAtMs = Date.now();
  const compactRecent = (recentTurns || [])
    .slice(-6)
    .map((t) => `[${String(t.speaker || 'caller').toUpperCase()}]: ${t.text}`)
    .join('\n');

  const prompt = `You are RHIVE Construction's silent real-time sales co-pilot whispering a 1-sentence coaching card on screen for the human roofing specialist (REP EYES ONLY).
Caller DISC Profile: ${dossier?.discProfile || 'S'}
Wasatch Front Context: ${dossier?.wasatchCity ? `${dossier.wasatchCity}, UT` : 'Utah Wasatch Front'}${Array.isArray(dossier?.stormNotes) && dossier.stormNotes.length ? ` | Notes: ${dossier.stormNotes[0]}` : ''}
Recent Turns:
${compactRecent || `[CALLER]: ${cleanCallerText}`}
Latest Caller Utterance: "${cleanCallerText}"

STRICT RHIVE 18-INVARIANT GUARDRAILS (VIOLATION = INSTANT REJECTION):
- NEVER use banned words: "help", "helping", "happy to", "VIP", "VIP protocol", "fast-pass", "concierge", "AI Roofing Specialist".
- NEVER mention "$78" or per-sheet slat board dollar amounts aloud (I-05).
- NEVER ask preferred shingle material (I-07; baseline is commercial-grade Owens Corning Duration w/ SureNail 130 MPH; optional Class 4 Duration FLEX).
- NEVER ask gutter linear footage (I-10; ask front, back, or all the way around).
- Utah UPPA (I-09): NEVER negotiate insurance claims or waive deductibles; offer objective scope-of-work documentation.
- Standard residential replacements use remote aerial scans (I-06); active leaks prioritize $150 credited tarp mobilization.
- NEVER reveal CRM/Drive dossier details aloud (I-16).
- Keep "script" natural, concise (1 crisp sentence <= 32 words), tailored to caller DISC profile.

Return ONLY valid JSON:
{
  "shouldCoach": true or false,
  "title": "Short 3-6 word rep card title",
  "discTag": "D" | "I" | "S" | "C" | "UPPA",
  "severity": "low" | "medium" | "high",
  "coachingBullets": ["tactical rep bullet 1", "tactical rep bullet 2"],
  "script": "1-sentence compliant spoken response for the rep",
  "invariantIds": ["I-06"]
}`;

  const invokeModel = async (includeThinking) => {
    const config = {
      responseMimeType: 'application/json',
      temperature: 0.2
    };
    if (includeThinking && thinkingConfig) {
      config.thinkingConfig = thinkingConfig;
    }
    return await aiClient.models.generateContent({
      model,
      contents: prompt,
      config
    });
  };

  let timeoutTimer = null;
  try {
    const requestPromise = invokeModel(true).catch(async (err) => {
      if (err && /thinkingConfig|thinkingBudget|thinking/i.test(String(err.message || ''))) {
        return await invokeModel(false);
      }
      throw err;
    });

    const resp = Number.isFinite(timeoutMs) && timeoutMs > 0
      ? await Promise.race([
          requestPromise,
          new Promise((_, reject) => {
            timeoutTimer = setTimeout(() => reject(new Error('dynamic_coaching_timeout')), timeoutMs);
            if (typeof timeoutTimer.unref === 'function') timeoutTimer.unref();
          })
        ])
      : await requestPromise;

    const rawText = resp?.text || resp?.candidates?.[0]?.content?.parts?.[0]?.text || '';
    const parsed = safeJsonParse(String(rawText || '').trim());
    if (!parsed || parsed.shouldCoach === false) {
      return null;
    }

    const script = normalizeRoofingTranscript(String(parsed.script || '')).trim();
    if (!script) return null;

    // Hard 18-Invariant compliance gate: never surface a non-compliant AI script to the rep
    const invCheck = validateHintInvariantCompliance(script);
    if (!invCheck.compliant) {
      if (logger && typeof logger.warn === 'function') {
        logger.warn('[CopilotStreamBridge DynamicCoaching] Blocked non-compliant AI script:', invCheck.violations);
      }
      return null;
    }

    const validDiscTags = ['D', 'I', 'S', 'C', 'UPPA'];
    const validSeverities = ['low', 'medium', 'high', 'critical'];
    const discTag = validDiscTags.includes(String(parsed.discTag || '').toUpperCase())
      ? String(parsed.discTag).toUpperCase()
      : (dossier?.discProfile || 'S');
    const severity = validSeverities.includes(String(parsed.severity || '').toLowerCase())
      ? String(parsed.severity).toLowerCase()
      : 'medium';
    const coachingBullets = Array.isArray(parsed.coachingBullets)
      ? parsed.coachingBullets.map((b) => String(b || '').trim()).filter(Boolean).slice(0, 3)
      : [];
    const invariantIds = Array.isArray(parsed.invariantIds)
      ? parsed.invariantIds.map((id) => String(id || '').trim()).filter((id) => /^I-\d{2}$/i.test(id))
      : [];

    return buildHintCard(
      {
        playbookId: 'dynamic_ai_coaching',
        category: 'dynamic_ai_coaching',
        title: String(parsed.title || 'Live AI Coaching Suggestion').trim().slice(0, 80),
        discTag,
        severity,
        invariantIds,
        coachingBullets,
        script,
        source: 'gemini_dynamic_coaching',
        modelUsed: model,
        latencyMs: Date.now() - startedAtMs
      },
      {
        trigger: cleanCallerText.slice(0, 140),
        triggeredByTrack: 'caller',
        nowMs: Date.now()
      }
    );
  } catch (err) {
    if (logger && typeof logger.warn === 'function' && err && err.message !== 'dynamic_coaching_timeout') {
      logger.warn('[CopilotStreamBridge DynamicCoaching] Degraded silently:', err.message);
    }
    return null;
  } finally {
    if (timeoutTimer) clearTimeout(timeoutTimer);
  }
}

// ============================================================================
// 6C. BUFFERED GEMINI FLASH AUDIO TRANSCRIPTION (WEBM/OPUS & TEST MOCK FALLBACK)
// ============================================================================

async function transcribeBufferedAudioWithGemini({
  aiClient = null,
  audioBuffer,
  mimeType = 'audio/webm',
  track = 'caller',
  callSid = 'UNKNOWN',
  transcribeAudio = null
} = {}) {
  if (!audioBuffer || !Buffer.isBuffer(audioBuffer) || audioBuffer.length === 0) {
    return null;
  }

  // 1. Injected deterministic / custom transcriber hook (great for tests or Whisper/Deepgram)
  if (typeof transcribeAudio === 'function') {
    const out = await transcribeAudio({ audioBuffer, mimeType, track, callSid });
    if (typeof out === 'string' && out.trim()) {
      return { text: normalizeRoofingTranscript(out.trim()), track, source: 'injected_stt' };
    }
    if (out && typeof out === 'object' && typeof out.text === 'string' && out.text.trim()) {
      return {
        text: normalizeRoofingTranscript(out.text.trim()),
        track: out.track || track,
        source: out.source || 'injected_stt'
      };
    }
    return null;
  }

  // 2. Gemini Flash multimodal audio transcription with clean fallback
  if (!aiClient || !aiClient.models || typeof aiClient.models.generateContent !== 'function') {
    return null;
  }

  try {
    const prompt = `Transcribe this short live phone call audio segment for RHIVE Construction (CallSid: ${callSid}, Track: ${track}).
Return ONLY valid JSON:
{"text": "exact spoken words or empty string if silence/noise", "hasSpeech": true or false}
Never invent roofing words not actually spoken.`;

    const resp = await generateWithModelFallback(
      aiClient,
      [FALLBACK_AUDIT_MODEL, GOLDFISH_MODEL],
      {
        contents: [
          {
            role: 'user',
            parts: [
              { text: prompt },
              {
                inlineData: {
                  mimeType: mimeType || 'audio/webm',
                  data: audioBuffer.toString('base64')
                }
              }
            ]
          }
        ],
        config: { responseMimeType: 'application/json' }
      }
    );

    if (!resp.ok || !resp.text) return null;
    const parsed = safeJsonParse(resp.text);
    if (!parsed || !parsed.hasSpeech || !String(parsed.text || '').trim()) {
      return null;
    }
    return {
      text: normalizeRoofingTranscript(String(parsed.text).trim()),
      track,
      source: 'gemini_flash_stt',
      modelUsed: resp.modelUsed
    };
  } catch (_) {
    // Clean fallback: never disrupt live call session if STT fails
    return null;
  }
}

// ============================================================================
// 7. POST-CALL SUMMARY, QA SCORING & GUARDED AUTOPILOT DRAFT GENERATOR
// ============================================================================

function buildFallbackPostCallAnalysis({
  turns = [],
  hintsTriggered = [],
  dossier = null,
  callerPhone = '',
  durationSec = 0
} = {}) {
  const callerTurns = turns.filter((t) => t.speaker === 'caller');
  const repTurns = turns.filter((t) => t.speaker === 'rep');
  const callerText = callerTurns.map((t) => t.text).join(' ');
  const repText = repTurns.map((t) => t.text).join(' ');
  const combinedText = `${callerText} ${repText}`.trim();

  // Invariant I-18: Zero-Hallucination on empty transcripts!
  if (turns.length === 0 || !combinedText) {
    return {
      aiSummary: `Short or silent co-pilot call (${durationSec}s) with ${dossier?.name || callerPhone || 'Unknown Caller'}; no spoken transcript captured.`,
      actionItems: ['Verify if caller needs a callback or text follow-up.'],
      sentiment: 'neutral',
      qaScore: 100,
      qaViolations: [],
      detectedTopics: [],
      discProfile: dossier?.discProfile || 'S',
      recommendedFollowUps: callerPhone ? ['custom_followup_sms'] : []
    };
  }

  // Evaluate rep compliance against RHIVE 18 Must-Invariants
  const qaViolations = [];
  for (const rule of FORBIDDEN_SPOKEN_PATTERNS) {
    if (rule.regex.test(repText)) {
      qaViolations.push({
        invariantId: rule.id,
        label: rule.label,
        severity: rule.id === 'I-05' || rule.id === 'I-16' ? 'high' : 'medium'
      });
    }
  }
  if (/\b(waive\s+(?:your|the)\s+deductible|negotiate\s+with\s+(?:your|the)\s+adjuster)\b/i.test(repText)) {
    qaViolations.push({
      invariantId: 'I-09',
      label: 'Utah UPPA claim negotiation / deductible waiver statement',
      severity: 'critical'
    });
  }

  const totalInvariants = AQUA_MUST_INVARIANTS.length || 18;
  const penaltyPoints = qaViolations.reduce((acc, v) => acc + (v.severity === 'critical' ? 20 : v.severity === 'high' ? 12 : 6), 0);
  const qaScore = Math.max(0, Math.min(100, Math.round(((totalInvariants - qaViolations.length) / totalInvariants) * 100) - Math.floor(penaltyPoints / 3)));

  // Detect topics & sentiment strictly grounded in transcript evidence
  const detectedTopics = Array.from(new Set(hintsTriggered.map((h) => h.category).filter(Boolean)));
  const hasUrgency = /\b(active\s+leak|leaking|dripping|emergency|tarp|water\s+coming\s+in|urgent)\b/i.test(combinedText);
  const hasInsurance = /\b(insurance|adjuster|claim|uppa|hail|storm)\b/i.test(combinedText);
  const hasPricing = /\b(price|quote|estimate|cost|expensive|bid|budget|certified\s+quote)\b/i.test(combinedText);
  const hasSlatBoard = /\b(slat[\s-]*board|pre[\s-]*1972|re-?sheath|spaced\s+decking)\b/i.test(combinedText);
  const hasGutter = /\b(gutter|downspout)\b/i.test(combinedText);
  const hasDurationFlex = /\b(duration\s+flex|class\s*4|sbs|owens\s+corning|sure[\s-]*nail)\b/i.test(combinedText);
  const wantsCallback = /\b(call\s+(?:me\s+)?back|callback|follow\s+up|reach\s+back\s+out|talk\s+to\s+my\s+(?:wife|husband|spouse)|think\s+about\s+it|later\s+today|tomorrow)\b/i.test(combinedText);
  const positiveClose = /\b(sounds\s+good|send\s+(?:it|the\s+quote|that)\s+over|let'?s\s+do\s+it|great|thank\s+you|appreciate|schedule|book\s+it)\b/i.test(callerText);

  let sentiment = 'neutral';
  if (hasUrgency) {
    sentiment = 'urgent';
  } else if (positiveClose) {
    sentiment = 'hot';
  } else if (/\b(frustrated|upset|angry|terrible|cancel|complaint|never\s+mind)\b/i.test(callerText)) {
    sentiment = 'negative';
  } else if (hasPricing && !positiveClose) {
    sentiment = 'cautious';
  } else if (hasInsurance || hasDurationFlex) {
    sentiment = 'positive';
  }

  const topicLabels = [];
  if (hasUrgency) topicLabels.push('active leak emergency mitigation');
  if (hasInsurance) topicLabels.push('storm/insurance scope (Utah UPPA)');
  if (hasSlatBoard) topicLabels.push('pre-1972 slat board decking');
  if (hasPricing) topicLabels.push('certified quote & pricing');
  if (hasGutter) topicLabels.push('seamless gutter coverage');
  if (hasDurationFlex) topicLabels.push('Owens Corning Duration / FLEX specs');

  const contactLabel = dossier?.name && dossier.name !== 'Unknown Caller' ? dossier.name : (callerPhone || 'caller');
  const addressSuffix = dossier?.wasatchFrontAddress ? ` regarding ${dossier.wasatchFrontAddress}` : '';
  const topicsPhrase = topicLabels.length > 0 ? topicLabels.join(', ') : 'roofing consultation';

  const aiSummary = `Completed ${durationSec}s human call with ${contactLabel}${addressSuffix} covering ${topicsPhrase}. Captured ${callerTurns.length} caller turn(s) and ${repTurns.length} rep turn(s); triggered ${hintsTriggered.length} silent co-pilot coaching card(s).`;

  const actionItems = [];
  if (hasUrgency) {
    actionItems.push('Confirm emergency tarp crew arrival window ($150 mobilization credited 100% toward permanent repair).');
  }
  if (hasInsurance) {
    actionItems.push('Deliver objective Utah UPPA storm scope-of-work report and confirm on-site inspection slot.');
  }
  if (hasPricing || hasDurationFlex) {
    actionItems.push('Send certified quote access link featuring Owens Corning Duration w/ SureNail baseline (and optional Duration FLEX Class 4 upgrade).');
  }
  if (hasSlatBoard) {
    actionItems.push('Ensure written agreement clearly lists potential pre-1972 re-sheathing under unforeseen expenses.');
  }
  if (hasGutter) {
    actionItems.push('Confirm seamless gutter scope (front, back, or full perimeter) in final proposal.');
  }
  if (wantsCallback) {
    actionItems.push('Queue Honey AI or rep follow-up callback to lock decision after homeowner review.');
  }
  if (actionItems.length === 0) {
    actionItems.push(`Send personalized post-call SMS recap to ${contactLabel}.`);
  }

  const disc = inferDiscProfile({
    priority: dossier?.discProfile || '',
    transcriptText: callerText
  });

  const recommendedFollowUps = [];
  if (hasUrgency) {
    recommendedFollowUps.push('emergency_tarp_sms');
  } else if (hasInsurance) {
    recommendedFollowUps.push('uppa_scope_sms');
  } else if (hasPricing || hasDurationFlex) {
    recommendedFollowUps.push('quote_link_sms');
  } else {
    recommendedFollowUps.push('custom_followup_sms');
  }
  if (wantsCallback || sentiment === 'cautious') {
    recommendedFollowUps.push('honey_callback');
  }

  return {
    aiSummary,
    actionItems,
    sentiment,
    qaScore,
    qaViolations,
    detectedTopics: topicLabels.length > 0 ? topicLabels : detectedTopics,
    discProfile: dossier?.discProfile || disc.discProfile,
    recommendedFollowUps
  };
}

async function analyzePostCallSession({
  aiClient = null,
  turns = [],
  hintsTriggered = [],
  dossier = null,
  callerPhone = '',
  durationSec = 0
} = {}) {
  const baseline = buildFallbackPostCallAnalysis({
    turns,
    hintsTriggered,
    dossier,
    callerPhone,
    durationSec
  });

  if (!aiClient || !aiClient.models || typeof aiClient.models.generateContent !== 'function' || turns.length === 0) {
    return { ...baseline, analyzedBy: 'deterministic_engine' };
  }

  try {
    const compactTranscript = turns
      .slice(-40)
      .map((t) => `[${t.speaker.toUpperCase()}]: ${t.text}`)
      .join('\n');

    const prompt = `Summarize this completed RHIVE Construction sales/service phone call strictly from the transcript below (ZERO hallucinations, Invariant I-18).
Caller: ${dossier?.name || callerPhone || 'Unknown'}
Address: ${dossier?.wasatchFrontAddress || 'Not specified'}
Transcript:
${compactTranscript}

Return ONLY valid JSON:
{
  "aiSummary": "concise 2-sentence factual summary grounded strictly in transcript",
  "actionItems": ["concrete next step 1", "concrete next step 2"],
  "sentiment": "hot" | "positive" | "neutral" | "cautious" | "urgent" | "negative",
  "qaScore": 0-100
}`;

    const resp = await generateWithModelFallback(
      aiClient,
      [FALLBACK_AUDIT_MODEL, GOLDFISH_MODEL],
      {
        contents: prompt,
        config: { responseMimeType: 'application/json' }
      }
    );

    if (resp.ok && resp.text) {
      const parsed = safeJsonParse(resp.text);
      if (parsed && typeof parsed.aiSummary === 'string' && parsed.aiSummary.trim()) {
        const validSentiments = ['hot', 'positive', 'neutral', 'cautious', 'urgent', 'negative'];
        const numericQa = Number(parsed.qaScore);
        return {
          ...baseline,
          aiSummary: parsed.aiSummary.trim(),
          actionItems: Array.isArray(parsed.actionItems) && parsed.actionItems.length > 0
            ? parsed.actionItems.map((a) => String(a).trim()).filter(Boolean).slice(0, 6)
            : baseline.actionItems,
          sentiment: validSentiments.includes(parsed.sentiment) ? parsed.sentiment : baseline.sentiment,
          qaScore: Number.isFinite(numericQa)
            ? Math.min(baseline.qaScore, Math.max(0, Math.min(100, Math.round(numericQa))))
            : baseline.qaScore,
          analyzedBy: resp.modelUsed || 'gemini_flash'
        };
      }
    }
  } catch (_) {
    // Clean fallback to deterministic analysis
  }

  return { ...baseline, analyzedBy: 'deterministic_engine' };
}

/**
 * Constructs Guarded Autopilot 1-tap approval draft payloads aligned strictly
 * with `src/routes/approvalsRoutes.js` (`actionType` in `['sms', 'callback', 'honey_followup', 'email', 'calendar_block']`).
 * Every draft body complies strictly with RHIVE's 18 Must-Invariants.
 */
function buildGuardedAutopilotDrafts({
  callSid,
  callerPhone,
  rhiveNumber,
  assignedUid,
  authenticatedUid,
  authenticatedEmail,
  dossier = null,
  analysis
}) {
  const toE164 = normalizePhoneE164(callerPhone);
  if (!toE164) return [];

  const fromE164 = normalizePhoneE164(rhiveNumber) || '+18398676637';
  const contactName = (dossier && dossier.name && dossier.name !== 'Unknown Caller') ? dossier.name : 'Customer';
  const firstName = contactName !== 'Customer' ? contactName.split(/\s+/)[0] : '';
  const greeting = firstName ? `Hi ${firstName},` : 'Hi there,';
  const propertyLabel = dossier && dossier.wasatchFrontAddress
    ? ` for ${dossier.wasatchFrontAddress}`
    : '';
  const templates = Array.isArray(analysis.recommendedFollowUps) && analysis.recommendedFollowUps.length > 0
    ? analysis.recommendedFollowUps
    : ['custom_followup_sms'];

  const drafts = [];
  for (const templateKey of templates) {
    if (templateKey === 'emergency_tarp_sms') {
      drafts.push({
        actionType: 'sms',
        to: toE164,
        fromNumber: fromE164,
        contactName,
        callSid,
        draftBody: `${greeting} this is RHIVE Construction confirming your urgent leak stabilization request${propertyLabel}. Emergency tarp mobilization is $150 credited 100% toward permanent repair or covered under insurance mitigation in our experience. Reply CONFIRM to lock our next arrival window.`,
        rationale: 'Post-call Guarded Autopilot SMS draft for active leak emergency stabilization (Invariant I-09 compliant).',
        confidence: 0.94,
        assignedToUid: assignedUid || authenticatedUid,
        createdByUid: authenticatedUid,
        createdByEmail: authenticatedEmail,
        metadata: {
          source: 'copilot_bridge',
          templateKey,
          discProfile: analysis.discProfile || 'D',
          sentiment: analysis.sentiment,
          driveFolderUrl: dossier?.driveFolderUrl || null
        }
      });
    } else if (templateKey === 'uppa_scope_sms') {
      drafts.push({
        actionType: 'sms',
        to: toE164,
        fromNumber: fromE164,
        contactName,
        callSid,
        draftBody: `${greeting} thank you for speaking with RHIVE Construction${propertyLabel}. Per Utah UPPA standards, we are preparing your objective storm scope-of-work documentation so you can share clear findings directly with your adjuster. Reply with your preferred inspection window.`,
        rationale: 'Post-call Guarded Autopilot SMS draft for Utah UPPA storm/insurance inspection follow-up (Invariant I-09 compliant).',
        confidence: 0.92,
        assignedToUid: assignedUid || authenticatedUid,
        createdByUid: authenticatedUid,
        createdByEmail: authenticatedEmail,
        metadata: {
          source: 'copilot_bridge',
          templateKey,
          discProfile: analysis.discProfile || 'S',
          sentiment: analysis.sentiment,
          driveFolderUrl: dossier?.driveFolderUrl || null
        }
      });
    } else if (templateKey === 'quote_link_sms') {
      drafts.push({
        actionType: 'sms',
        to: toE164,
        fromNumber: fromE164,
        contactName,
        callSid,
        draftBody: `${greeting} thank you for talking with RHIVE Construction${propertyLabel}. Here is access to the certified quote featuring our commercial-grade Owens Corning Duration SureNail baseline (plus optional Duration FLEX Class 4 hail armor): https://rhiveconstruction.com/quote`,
        rationale: 'Post-call Guarded Autopilot certified quote link SMS draft (Invariants I-07 & I-11 compliant).',
        confidence: 0.91,
        assignedToUid: assignedUid || authenticatedUid,
        createdByUid: authenticatedUid,
        createdByEmail: authenticatedEmail,
        metadata: {
          source: 'copilot_bridge',
          templateKey,
          discProfile: analysis.discProfile || 'C',
          sentiment: analysis.sentiment,
          driveFolderUrl: dossier?.driveFolderUrl || null
        }
      });
    } else if (templateKey === 'honey_callback') {
      drafts.push({
        actionType: 'honey_followup',
        to: toE164,
        fromNumber: fromE164,
        contactName,
        callSid,
        draftBody: `Dispatch Honey AI courteous follow-up callback to ${contactName} (${toE164})${propertyLabel} within 24 hours to answer remaining quote questions and lock schedule window.`,
        rationale: 'Caller requested follow-up or expressed pricing hesitation — queued 1-tap Honey AI callback.',
        confidence: 0.87,
        assignedToUid: assignedUid || authenticatedUid,
        createdByUid: authenticatedUid,
        createdByEmail: authenticatedEmail,
        metadata: {
          source: 'copilot_bridge',
          templateKey,
          discProfile: analysis.discProfile || 'C',
          sentiment: analysis.sentiment,
          driveFolderUrl: dossier?.driveFolderUrl || null
        }
      });
    } else {
      drafts.push({
        actionType: 'sms',
        to: toE164,
        fromNumber: fromE164,
        contactName,
        callSid,
        draftBody: `${greeting} thank you for connecting with RHIVE Construction${propertyLabel}. We captured all your project details—reply right here anytime with photos or questions and our team will take care of next steps right away.`,
        rationale: 'Post-call Guarded Autopilot personalized follow-up SMS recap.',
        confidence: 0.89,
        assignedToUid: assignedUid || authenticatedUid,
        createdByUid: authenticatedUid,
        createdByEmail: authenticatedEmail,
        metadata: {
          source: 'copilot_bridge',
          templateKey: 'custom_followup_sms',
          discProfile: analysis.discProfile || 'S',
          sentiment: analysis.sentiment,
          driveFolderUrl: dossier?.driveFolderUrl || null
        }
      });
    }
  }

  return drafts;
}

// ============================================================================
// 8. LIVE CO-PILOT SESSION ENGINE (ZERO-TAX CLIENT + TWILIO FAILOVER)
// ============================================================================

class CopilotSession {
  constructor({ ws, authUser, bridgeOptions }) {
    this.ws = ws;
    this.authUser = authUser;
    this.opts = bridgeOptions;

    this.sessionId = `cp_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
    this.started = false;
    this.startedAtMs = Date.now();
    this.endedAtMs = null;

    this.callSid = null;
    this.streamSid = null;
    this.callerPhone = '';
    this.rhiveNumber = '';
    this.assignedUid = authUser ? authUser.uid : null;
    this.direction = 'inbound';
    this.sourceMode = 'client_zero_tax';
    this.clientType = 'web';
    this.mimeType = 'audio/webm';
    this.defaultTrack = 'caller';

    this.dossier = null;
    this.turns = [];
    this.hintsTriggered = [];
    this.emittedPlaybookTimestamps = Object.create(null);

    this.audioStats = {
      callerFrames: 0,
      repFrames: 0,
      mixedFrames: 0,
      totalBytes: 0,
      sttTranscriptions: 0,
      liveStreamFrames: 0,
      liveInterimEvents: 0,
      liveRollovers: 0,
      liveSttModel: null
    };
    this.audioBuffers = {
      caller: [],
      rep: [],
      mixed: []
    };
    this.audioBufferBytes = {
      caller: 0,
      rep: 0,
      mixed: 0
    };
    this.sttInFlight = {
      caller: false,
      rep: false,
      mixed: false
    };
    this.liveTrackTranscribers = Object.create(null);
    this.liveTrackDegraded = Object.create(null);
    this.dynamicCoachingInFlight = false;
    this.lastDynamicCoachingAtMs = 0;
    this.pendingDynamicCoachingPromise = null;

    this.finalized = false;
    this.finalizingPromise = null;
    this.postCallResult = null;
    this.sessionFcmTokens = [];
    this.messageQueue = Promise.resolve();
  }

  enqueueMessage(rawData, isBinary = false) {
    this.messageQueue = this.messageQueue
      .then(() => this.handleRawMessage(rawData, isBinary))
      .catch((err) => {
        if (this.opts.logger && typeof this.opts.logger.warn === 'function') {
          this.opts.logger.warn('[CopilotStreamBridge Message Error]', err.message);
        }
        this.sendJson({
          type: 'error',
          code: 'COPILOT_MESSAGE_ERROR',
          message: err.message
        });
      });
    return this.messageQueue;
  }

  async drainAndFinalize(reason = 'socket_close') {
    await this.messageQueue.catch(() => {});
    return await this.finalize(reason);
  }

  sendJson(payload) {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return false;
    try {
      this.ws.send(JSON.stringify(payload));
      return true;
    } catch (_) {
      return false;
    }
  }

  normalizeTrack(rawTrack) {
    const t = String(rawTrack || '').trim().toLowerCase();
    if (t === 'rep' || t === 'outbound' || t === 'agent' || t === 'local' || t === 'specialist') {
      return 'rep';
    }
    if (t === 'caller' || t === 'inbound' || t === 'customer' || t === 'remote' || t === 'user') {
      return 'caller';
    }
    return this.defaultTrack || 'caller';
  }

  async handleStart(msg) {
    // Support BOTH Zero-Tax Client envelope AND Twilio Media Stream envelope
    const isTwilioEnvelope = Boolean(msg && msg.event === 'start' && msg.start && typeof msg.start === 'object');
    const twilioStart = isTwilioEnvelope ? msg.start : null;
    const customParams = (twilioStart && twilioStart.customParameters) || {};

    this.sourceMode = isTwilioEnvelope ? 'twilio_failover' : 'client_zero_tax';
    this.callSid = String(
      (twilioStart && twilioStart.callSid) ||
      msg.callSid ||
      customParams.callSid ||
      `CP_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`
    ).trim();
    this.streamSid = (twilioStart && twilioStart.streamSid) || msg.streamSid || null;
    this.callerPhone = normalizePhoneE164(
      msg.callerPhone ||
      customParams.callerPhone ||
      customParams.caller ||
      msg.from ||
      ''
    );
    this.rhiveNumber = normalizePhoneE164(
      msg.rhiveNumber ||
      msg.didE164 ||
      customParams.rhiveNumber ||
      customParams.didE164 ||
      msg.to ||
      ''
    );
    this.assignedUid = String(
      msg.assignedUid ||
      customParams.assignedUid ||
      (this.authUser && this.authUser.uid) ||
      ''
    ).trim() || null;
    this.direction = String(msg.direction || customParams.direction || 'inbound').trim();
    this.clientType = String(msg.clientType || msg.client || (isTwilioEnvelope ? 'twilio_failover' : 'web')).trim();
    this.mimeType = String(msg.mimeType || (isTwilioEnvelope ? 'audio/basic' : 'audio/webm')).trim();
    const incomingTokens = [];
    if (Array.isArray(msg.fcmTokens)) incomingTokens.push(...msg.fcmTokens);
    if (msg.fcmToken) incomingTokens.push(msg.fcmToken);
    this.sessionFcmTokens = Array.from(new Set(incomingTokens.map((t) => String(t || '').trim()).filter(Boolean)));
    this.startedAtMs = Date.now();
    this.started = true;

    if (typeof this.opts.onSessionStart === 'function') {
      try { this.opts.onSessionStart(this); } catch (_) {}
    }

    // Immediate Instant Caller Intelligence Screen-Pop
    this.dossier = await buildCallerDossier({
      callerPhone: this.callerPhone,
      callerName: msg.callerName || customParams.callerName || '',
      propertyAddress: msg.propertyAddress || customParams.propertyAddress || '',
      vipDirectory: this.opts.vipDirectory,
      googleContacts: this.opts.googleContacts,
      store: this.opts.store,
      lookupDriveFolder: this.opts.lookupDriveFolder
    });

    const isZeroTax = this.sourceMode === 'client_zero_tax';

    this.sendJson({
      type: 'caller_dossier',
      event: 'caller_dossier',
      sessionId: this.sessionId,
      callSid: this.callSid,
      callerPhone: this.callerPhone,
      rhiveNumber: this.rhiveNumber,
      assignedUid: this.assignedUid,
      sourceMode: this.sourceMode,
      zeroTax: isZeroTax,
      twilioMediaStreamCostUsd: isZeroTax ? 0 : null,
      liveTranscribeModel: this.opts.liveTranscribeModel || LIVE_TRANSCRIBE_MODEL,
      liveCoachingModel: this.opts.liveCoachingModel || LIVE_COACHING_MODEL,
      dossier: this.dossier,
      emittedAt: new Date().toISOString()
    });

    return this.dossier;
  }

  canUseLiveSttForFormat(format, track) {
    if (!format || !format.streamable) return false;
    if (this.opts.enableLiveStt === false) return false;
    if (typeof this.opts.transcribeAudio === 'function') return false;
    if (this.liveTrackDegraded[track]) return false;
    const aiClient = this.opts.aiClient;
    return Boolean(aiClient && aiClient.live && typeof aiClient.live.connect === 'function');
  }

  getOrCreateLiveTrackTranscriber(track) {
    if (this.liveTrackTranscribers[track]) {
      return this.liveTrackTranscribers[track];
    }

    const speaker = track === 'mixed' ? 'caller' : this.normalizeTrack(track);
    const transcriber = new LiveTrackTranscriber({
      track,
      speaker,
      aiClient: this.opts.aiClient,
      model: this.opts.liveTranscribeModel || LIVE_TRANSCRIBE_MODEL,
      rolloverMs: this.opts.liveSttRolloverMs ?? DEFAULT_LIVE_STT_ROLLOVER_MS,
      rolloverDrainMs: this.opts.liveSttRolloverDrainMs ?? DEFAULT_LIVE_STT_ROLLOVER_DRAIN_MS,
      stopDrainMs: this.opts.liveSttStopDrainMs ?? DEFAULT_LIVE_STT_STOP_DRAIN_MS,
      customVocabulary: this.opts.customVocabulary || RHIVE_CUSTOM_VOCABULARY,
      transcriptionMode: this.opts.liveTranscriptionMode || 'SMART',
      vadSilenceDurationMs: this.opts.liveSttVadSilenceMs ?? DEFAULT_LIVE_STT_VAD_SILENCE_MS,
      vadPrefixPaddingMs: this.opts.liveSttVadPrefixMs ?? DEFAULT_LIVE_STT_VAD_PREFIX_MS,
      logger: this.opts.logger,
      onInterim: (evt) => {
        if (this.finalized) return;
        this.audioStats.liveInterimEvents += 1;
        const resolvedSpeaker = evt.speaker || speaker;
        const speakerName = resolvedSpeaker === 'rep'
          ? (this.authUser?.displayName || 'RHIVE Rep')
          : ((this.dossier && this.dossier.name && this.dossier.name !== 'Unknown Caller') ? this.dossier.name : 'Caller');
        const ts = new Date().toISOString();
        this.sendJson({
          type: 'transcript_interim',
          event: 'transcript_interim',
          callSid: this.callSid || this.sessionId,
          isFinal: false,
          track: resolvedSpeaker,
          speaker: resolvedSpeaker,
          speakerName,
          text: evt.text,
          languageCode: evt.languageCode || null,
          model: evt.model,
          timestamp: ts,
          line: {
            id: evt.utteranceId,
            track: resolvedSpeaker,
            speaker: resolvedSpeaker,
            speakerName,
            text: evt.text,
            isFinal: false,
            source: 'gemini_transcribe_live',
            timestamp: ts
          }
        });
      },
      onFinal: async (evt) => {
        this.audioStats.sttTranscriptions += 1;
        await this.handleTranscriptTurn({
          track: evt.speaker || speaker,
          text: evt.text,
          isFinal: true,
          source: 'gemini_transcribe_live'
        });
      },
      onRollover: (evt) => {
        this.audioStats.liveRollovers += 1;
        if (typeof this.opts.onLiveSttRollover === 'function') {
          try { this.opts.onLiveSttRollover(evt, this); } catch (_) {}
        }
      },
      onDegraded: () => {
        this.liveTrackDegraded[track] = true;
      }
    });

    this.liveTrackTranscribers[track] = transcriber;
    this.audioStats.liveSttModel = transcriber.model;
    return transcriber;
  }

  shouldRunDynamicCoaching(cleanText) {
    if (this.finalized || this.opts.enableDynamicCoaching === false) return false;
    const aiClient = this.opts.aiClient;
    if (!aiClient || !aiClient.models || typeof aiClient.models.generateContent !== 'function') {
      return false;
    }
    if (this.dynamicCoachingInFlight) return false;
    const cooldownMs = this.opts.dynamicCoachingCooldownMs ?? DEFAULT_DYNAMIC_COACHING_COOLDOWN_MS;
    if (Date.now() - this.lastDynamicCoachingAtMs < cooldownMs) return false;
    return shouldTriggerDynamicCoaching(cleanText);
  }

  triggerDynamicCoachingNonBlocking(callerTurn) {
    this.dynamicCoachingInFlight = true;
    this.lastDynamicCoachingAtMs = Date.now();
    const recentSnapshot = this.turns.slice(-6);

    const task = (async () => {
      try {
        const hint = await generateDynamicCoachingHint({
          aiClient: this.opts.aiClient,
          callerText: callerTurn.text,
          recentTurns: recentSnapshot,
          dossier: this.dossier,
          model: this.opts.liveCoachingModel || LIVE_COACHING_MODEL,
          thinkingConfig: this.opts.liveCoachingThinkingConfig !== undefined
            ? this.opts.liveCoachingThinkingConfig
            : LIVE_COACHING_THINKING_CONFIG,
          timeoutMs: this.opts.dynamicCoachingTimeoutMs ?? DEFAULT_DYNAMIC_COACHING_TIMEOUT_MS,
          logger: this.opts.logger
        });

        if (!hint || this.finalized) return null;
        this.hintsTriggered.push(hint);
        this.sendJson({
          type: 'copilot_hint',
          event: 'copilot_hint',
          callSid: this.callSid,
          silentOnly: true,
          neverSpeakAloud: true,
          dynamicAi: true,
          hint
        });
        return hint;
      } catch (_) {
        return null;
      } finally {
        this.dynamicCoachingInFlight = false;
      }
    })();

    this.pendingDynamicCoachingPromise = task;
    return task;
  }

  async handleTranscriptTurn({ track, text, isFinal = true, timestamp = null, source = 'client_transcript' }) {
    const cleanText = normalizeRoofingTranscript(String(text || '')).trim();
    if (!cleanText) return null;

    if (!this.started) {
      await this.handleStart({ callSid: this.callSid || `CP_${Date.now()}` });
    }

    const speaker = this.normalizeTrack(track);
    const speakerName = speaker === 'rep'
      ? (this.authUser?.displayName || 'RHIVE Rep')
      : ((this.dossier && this.dossier.name && this.dossier.name !== 'Unknown Caller') ? this.dossier.name : 'Caller');

    const turn = {
      id: `turn_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`,
      track: speaker,
      speaker,
      speakerName,
      text: cleanText,
      timestamp: timestamp || new Date().toISOString(),
      isFinal: Boolean(isFinal),
      source
    };

    if (this.turns.length < MAX_TRANSCRIPT_TURNS) {
      this.turns.push(turn);
    }

    // Echo normalized, speaker-attributed turn to rep UI
    this.sendJson({
      type: 'transcript',
      event: 'transcript',
      callSid: this.callSid,
      line: turn
    });

    // Run real-time silent objection & roofing coaching detection (NEVER audio!)
    const hints = detectObjectionHints({
      text: cleanText,
      track: speaker,
      discProfile: this.dossier?.discProfile || null,
      emittedPlaybookTimestamps: this.emittedPlaybookTimestamps,
      cooldownMs: this.opts.hintCooldownMs ?? DEFAULT_HINT_COOLDOWN_MS
    });

    for (const hint of hints) {
      this.hintsTriggered.push(hint);
      this.sendJson({
        type: 'copilot_hint',
        event: 'copilot_hint',
        callSid: this.callSid,
        silentOnly: true,
        neverSpeakAloud: true,
        hint
      });
    }

    // Non-blocking silent dynamic AI coaching when caller raises nuanced questions not matched by static regex rules
    if (hints.length === 0 && speaker === 'caller' && this.shouldRunDynamicCoaching(cleanText)) {
      this.triggerDynamicCoachingNonBlocking(turn);
    }

    return { turn, hints };
  }

  async handleAudioFrame({ track = 'caller', buffer, mimeType = null, encoding = null, sampleRate = null, forceFlush = false }) {
    if (!buffer || !Buffer.isBuffer(buffer) || buffer.length === 0) return null;

    const normalizedTrack = track === 'mixed' ? 'mixed' : this.normalizeTrack(track);
    if (normalizedTrack === 'rep') this.audioStats.repFrames += 1;
    else if (normalizedTrack === 'mixed') this.audioStats.mixedFrames += 1;
    else this.audioStats.callerFrames += 1;
    this.audioStats.totalBytes += buffer.length;

    const resolvedMime = mimeType || this.mimeType;
    const liveFormat = parseLiveAudioFormat(resolvedMime, { encoding, sampleRate });

    // 1. Primary ultra-low-latency streaming path: Gemini Transcribe Live 1 (`gemini-transcribe-live-1`)
    if (this.canUseLiveSttForFormat(liveFormat, normalizedTrack)) {
      const prepared = prepareLivePcmChunk(buffer, liveFormat);
      if (prepared && prepared.pcmBuffer.length > 0) {
        const transcriber = this.getOrCreateLiveTrackTranscriber(normalizedTrack);
        const streamed = await transcriber.sendAudio({
          pcmBuffer: prepared.pcmBuffer,
          liveMimeType: prepared.liveMimeType,
          forceFlush
        });
        if (streamed) {
          this.audioStats.liveStreamFrames += 1;
          return { liveStreamed: true, track: normalizedTrack, model: transcriber.model };
        }
      }
    }

    // 2. Clean fallback path: buffered Gemini Flash STT (WebM/Opus, injected test mocks, or degraded live STT)
    // Enforce bounded rolling buffer so long calls never bloat Cloud Run RAM
    if (this.audioBufferBytes[normalizedTrack] + buffer.length > MAX_AUDIO_BUFFER_BYTES) {
      this.audioBuffers[normalizedTrack] = [];
      this.audioBufferBytes[normalizedTrack] = 0;
    }
    this.audioBuffers[normalizedTrack].push(buffer);
    this.audioBufferBytes[normalizedTrack] += buffer.length;

    const flushThreshold = this.opts.audioFlushBytes ?? DEFAULT_AUDIO_FLUSH_BYTES;
    const hasSttBackend = Boolean(this.opts.transcribeAudio || this.opts.aiClient);
    if (!hasSttBackend) return null;

    if ((forceFlush || this.audioBufferBytes[normalizedTrack] >= flushThreshold) && !this.sttInFlight[normalizedTrack]) {
      return await this.flushAudioTrackToStt(normalizedTrack, resolvedMime);
    }

    return null;
  }

  async flushAudioTrackToStt(track, mimeType) {
    const chunks = this.audioBuffers[track];
    if (!chunks || chunks.length === 0) return null;

    const combined = Buffer.concat(chunks);
    this.audioBuffers[track] = [];
    this.audioBufferBytes[track] = 0;
    this.sttInFlight[track] = true;

    try {
      const sttRes = await transcribeBufferedAudioWithGemini({
        aiClient: this.opts.aiClient,
        transcribeAudio: this.opts.transcribeAudio,
        audioBuffer: combined,
        mimeType: mimeType || this.mimeType,
        track: track === 'mixed' ? 'caller' : track,
        callSid: this.callSid || this.sessionId
      });

      if (sttRes && sttRes.text) {
        this.audioStats.sttTranscriptions += 1;
        return await this.handleTranscriptTurn({
          track: sttRes.track || (track === 'mixed' ? 'caller' : track),
          text: sttRes.text,
          isFinal: true,
          source: sttRes.source || 'gemini_flash_stt'
        });
      }
      return null;
    } finally {
      this.sttInFlight[track] = false;
    }
  }

  async handleRawMessage(rawData, isBinary = false) {
    if (isBinary || (Buffer.isBuffer(rawData) && !isLikelyJsonBuffer(rawData))) {
      const buf = Buffer.isBuffer(rawData) ? rawData : Buffer.from(rawData);
      await this.handleAudioFrame({ track: 'mixed', buffer: buf, mimeType: this.mimeType });
      return;
    }

    const textStr = Buffer.isBuffer(rawData) ? rawData.toString('utf8') : String(rawData || '');
    const msg = safeJsonParse(textStr);
    if (!msg || typeof msg !== 'object') {
      this.sendJson({
        type: 'error',
        code: 'INVALID_JSON',
        message: 'Expected valid JSON control frame or binary audio buffer.'
      });
      return;
    }

    const kind = String(msg.event || msg.type || '').trim().toLowerCase();

    if (kind === 'connected') {
      this.sendJson({
        type: 'copilot_ready',
        event: 'copilot_ready',
        sessionId: this.sessionId,
        zeroTax: true,
        liveTranscribeModel: this.opts.liveTranscribeModel || LIVE_TRANSCRIBE_MODEL,
        liveCoachingModel: this.opts.liveCoachingModel || LIVE_COACHING_MODEL
      });
      return;
    }

    if (kind === 'ping') {
      this.sendJson({ type: 'pong', ts: new Date().toISOString() });
      return;
    }

    if (kind === 'start' || kind === 'copilot.start' || kind === 'session.start') {
      await this.handleStart(msg);
      return;
    }

    if (kind === 'transcript' || kind === 'transcript_turn' || kind === 'utterance') {
      await this.handleTranscriptTurn({
        track: msg.track || msg.speaker || msg.role || 'caller',
        text: msg.text || msg.transcript || '',
        isFinal: msg.isFinal !== false,
        timestamp: msg.timestamp || null,
        source: 'client_transcript'
      });
      return;
    }

    if (kind === 'media' || kind === 'audio' || kind === 'audio_frame') {
      // Support Twilio Media Stream `{ event: 'media', media: { track, payload } }`
      // AND Client Zero-Tax `{ type: 'audio', track: 'rep' | 'caller', payload: '<base64>', mimeType }`
      const mediaObj = (msg.media && typeof msg.media === 'object') ? msg.media : msg;
      const b64 = mediaObj.payload || mediaObj.data || mediaObj.audioBase64 || '';
      if (b64) {
        const audioBuf = Buffer.from(String(b64), 'base64');
        await this.handleAudioFrame({
          track: mediaObj.track || msg.track || 'caller',
          buffer: audioBuf,
          mimeType: mediaObj.mimeType || msg.mimeType || (msg.media ? 'audio/basic' : this.mimeType),
          encoding: mediaObj.encoding || msg.encoding || null,
          sampleRate: mediaObj.sampleRate || msg.sampleRate || null,
          forceFlush: Boolean(msg.isFinal || msg.flush)
        });
      }
      return;
    }

    if (kind === 'ack_hint') {
      const targetId = String(msg.hintId || msg.id || '');
      const found = this.hintsTriggered.find((h) => h.id === targetId);
      if (found) found.acknowledged = true;
      return;
    }

    if (kind === 'stop' || kind === 'copilot.stop' || kind === 'session.stop') {
      await this.finalize('client_stop');
    }
  }

  async resolveAssignedFcmTokens() {
    const collected = [...(this.sessionFcmTokens || [])];

    if (typeof this.opts.resolveUserFcmTokens === 'function') {
      try {
        const res = await this.opts.resolveUserFcmTokens({
          uid: this.assignedUid,
          authUser: this.authUser,
          callSid: this.callSid
        });
        if (Array.isArray(res)) collected.push(...res);
      } catch (_) {}
    }

    if (this.opts.store && typeof this.opts.store.listActive === 'function' && this.assignedUid) {
      try {
        const devices = await this.opts.store.listActive('devices', (doc) => {
          return doc.uid === this.assignedUid && Boolean(doc.fcmToken || doc.token);
        }, 25);
        for (const d of devices) {
          collected.push(d.fcmToken || d.token);
        }
      } catch (_) {}
    }

    return Array.from(new Set(collected.map((t) => String(t || '').trim()).filter(Boolean)));
  }

  /**
   * Post-Call Guarded Autopilot Generator (Idempotent — executes at most once).
   * 1. Persists full dual-speaker transcript to `call_transcripts/{callSid}` (`isDeleted: false`).
   * 2. Updates `telephony_calls/{callSid}` (`aiSummary`, `actionItems`, `sentiment`, `qaScore`).
   * 3. Creates Guarded Autopilot 1-tap approval items in `ai_approval_queue`.
   * 4. Invokes `fcmPushService.sendWidgetSyncPush()` to light up Pixel Widget #2.
   */
  async finalize(reason = 'disconnect') {
    if (this.finalizingPromise) return this.finalizingPromise;
    if (this.finalized) return this.postCallResult;

    this.finalizingPromise = (async () => {
      this.finalized = true;
      this.endedAtMs = Date.now();

      // Cleanly drain & shut down all active per-track Gemini Transcribe Live 1 sessions
      const liveTrackKeys = Object.keys(this.liveTrackTranscribers);
      for (const trackKey of liveTrackKeys) {
        const transcriber = this.liveTrackTranscribers[trackKey];
        Reflect.deleteProperty(this.liveTrackTranscribers, trackKey);
        if (!transcriber) continue;
        try {
          const closeRes = await transcriber.stopAndClose();
          if (closeRes && closeRes.trailingInterimText) {
            this.audioStats.sttTranscriptions += 1;
            await this.handleTranscriptTurn({
              track: trackKey === 'mixed' ? 'caller' : trackKey,
              text: closeRes.trailingInterimText,
              isFinal: true,
              source: 'gemini_transcribe_live_flush'
            });
          }
        } catch (_) {}
      }

      // If client disconnected before sending `start` and sent zero data, nothing to persist.
      if (!this.started && this.turns.length === 0 && !this.callSid) {
        this.postCallResult = { persisted: false, reason: 'no_session_started' };
        return this.postCallResult;
      }

      // Flush any trailing audio buffers if STT is configured
      for (const trackKey of ['caller', 'rep', 'mixed']) {
        if (this.audioBufferBytes[trackKey] > 0 && (this.opts.transcribeAudio || this.opts.aiClient)) {
          try {
            await this.flushAudioTrackToStt(trackKey, this.mimeType);
          } catch (_) {}
        }
      }

      const callSid = this.callSid || `CP_${this.startedAtMs}_${crypto.randomBytes(3).toString('hex')}`;
      const durationSec = Math.max(1, Math.round((this.endedAtMs - this.startedAtMs) / 1000));
      const completedAt = new Date(this.endedAtMs).toISOString();
      const store = this.opts.store;

      const callerTurnCount = this.turns.filter((t) => t.speaker === 'caller').length;
      const repTurnCount = this.turns.filter((t) => t.speaker === 'rep').length;
      const fullTranscript = this.turns
        .map((t) => `[${t.speaker.toUpperCase()}]: ${t.text}`)
        .join('\n');

      // 1. Analyze transcript -> summary, action items, sentiment, QA score
      const analysis = await analyzePostCallSession({
        aiClient: this.opts.aiClient,
        turns: this.turns,
        hintsTriggered: this.hintsTriggered,
        dossier: this.dossier,
        callerPhone: this.callerPhone,
        durationSec
      });

      // 2. Persist full dual-speaker transcript into `call_transcripts/{callSid}` (Strict safeUpsert, isDeleted: false)
      const transcriptPayload = {
        callSid,
        sessionId: this.sessionId,
        callerPhone: this.callerPhone,
        rhiveNumber: this.rhiveNumber,
        assignedUid: this.assignedUid,
        authenticatedUid: this.authUser?.uid || null,
        authenticatedEmail: this.authUser?.email || null,
        direction: this.direction,
        sourceMode: this.sourceMode,
        zeroTax: this.sourceMode === 'client_zero_tax',
        twilioMediaStreamCostUsd: this.sourceMode === 'client_zero_tax' ? 0 : null,
        durationSec,
        turns: this.turns,
        fullTranscript,
        callerTurnCount,
        repTurnCount,
        audioStats: { ...this.audioStats },
        hintsCount: this.hintsTriggered.length,
        hintsTriggered: this.hintsTriggered.map((h) => ({
          id: h.id,
          playbookId: h.playbookId,
          category: h.category,
          title: h.title,
          invariantIds: h.invariantIds,
          acknowledged: Boolean(h.acknowledged),
          triggeredAt: h.triggeredAt
        })),
        callerDossierSummary: this.dossier ? {
          name: this.dossier.name,
          isVip: this.dossier.isVip,
          vipTier: this.dossier.vipTier,
          driveFolderUrl: this.dossier.driveFolderUrl,
          discProfile: this.dossier.discProfile,
          wasatchFrontAddress: this.dossier.wasatchFrontAddress
        } : null,
        finalizeReason: reason,
        isDeleted: false,
        completedAt
      };

      let transcriptDoc = null;
      if (store && typeof store.safeUpsert === 'function') {
        transcriptDoc = await store.safeUpsert('call_transcripts', callSid, transcriptPayload, {
          createdAt: new Date(this.startedAtMs).toISOString()
        });
      }

      // 3. Update `telephony_calls/{callSid}` with AI summary, action items, sentiment, QA score (Strict safeUpsert)
      const callSummaryPatch = {
        callSid,
        callerPhone: this.callerPhone,
        contact_number: this.callerPhone,
        callerName: this.dossier?.name || 'Unknown Caller',
        contact_name: this.dossier?.name || 'Unknown Caller',
        rhiveNumber: this.rhiveNumber,
        assignedUid: this.assignedUid,
        direction: this.direction,
        duration: durationSec,
        durationSec,
        aiSummary: analysis.aiSummary,
        notes: analysis.aiSummary,
        actionItems: analysis.actionItems,
        sentiment: analysis.sentiment,
        qaScore: analysis.qaScore,
        qaViolations: analysis.qaViolations,
        discProfile: analysis.discProfile,
        transcriptDocId: callSid,
        copilotHintsCount: this.hintsTriggered.length,
        zeroTaxCopilot: this.sourceMode === 'client_zero_tax',
        twilioMediaStreamCostUsd: this.sourceMode === 'client_zero_tax' ? 0 : null,
        status: 'completed',
        isDeleted: false,
        completedAt
      };

      let telephonyCallDoc = null;
      if (store && typeof store.safeUpsert === 'function') {
        telephonyCallDoc = await store.safeUpsert('telephony_calls', callSid, callSummaryPatch, {
          createdAt: new Date(this.startedAtMs).toISOString()
        });
      }

      // 4. Queue Guarded Autopilot 1-tap approval items into `ai_approval_queue`
      const draftPayloads = buildGuardedAutopilotDrafts({
        callSid,
        callerPhone: this.callerPhone,
        rhiveNumber: this.rhiveNumber,
        assignedUid: this.assignedUid,
        authenticatedUid: this.authUser?.uid || 'copilot_bridge',
        authenticatedEmail: this.authUser?.email || 'copilot@rhiveconstruction.com',
        dossier: this.dossier,
        analysis
      });

      const approvalsQueued = [];
      if (store && typeof store.createDocument === 'function') {
        for (let idx = 0; idx < draftPayloads.length; idx++) {
          const draft = draftPayloads[idx];
          const approvalId = `appr_${Date.now()}_${idx}_${crypto.randomBytes(3).toString('hex')}`;
          const saved = await store.createDocument('ai_approval_queue', approvalId, {
            ...draft,
            status: 'pending',
            isDeleted: false
          });
          approvalsQueued.push(saved || { id: approvalId, ...draft, status: 'pending', isDeleted: false });
        }
      }

      // 5. Invoke FCM Push Service to wake Pixel Glance Widget #2 (`HotLeadsApprovalsWidget`)
      let fcmSyncResult = null;
      const fcmService = this.opts.fcmPushService;
      if (approvalsQueued.length > 0 && fcmService && typeof fcmService.sendWidgetSyncPush === 'function') {
        const fcmTokens = await this.resolveAssignedFcmTokens();
        try {
          fcmSyncResult = await fcmService.sendWidgetSyncPush({
            fcmTokens,
            payload: {
              event: 'APPROVAL_QUEUE_UPDATED',
              widget: 'hot_leads_approvals',
              callSid,
              assignedUid: this.assignedUid || '',
              callerName: this.dossier?.name || 'Customer',
              callerPhone: this.callerPhone,
              approvalCount: approvalsQueued.length,
              latestApprovalId: approvalsQueued[0].id,
              latestActionType: approvalsQueued[0].actionType,
              sentiment: analysis.sentiment,
              qaScore: analysis.qaScore
            }
          });
        } catch (fcmErr) {
          fcmSyncResult = { success: false, degraded: true, error: fcmErr.message };
        }
      }

      this.postCallResult = {
        persisted: true,
        callSid,
        durationSec,
        transcriptDoc,
        telephonyCallDoc,
        analysis,
        approvalsQueued,
        fcmSyncResult
      };

      // Emit final post-call summary back to UI if socket is still open
      this.sendJson({
        type: 'post_call_summary',
        event: 'post_call_summary',
        callSid,
        transcriptDocId: callSid,
        aiSummary: analysis.aiSummary,
        actionItems: analysis.actionItems,
        sentiment: analysis.sentiment,
        qaScore: analysis.qaScore,
        approvalsQueued: approvalsQueued.map((a) => ({
          id: a.id,
          actionType: a.actionType,
          status: a.status,
          to: a.to,
          draftBody: a.draftBody,
          rationale: a.rationale
        })),
        fcmSyncTriggered: Boolean(fcmSyncResult),
        completedAt
      });

      if (typeof this.opts.onSessionFinalized === 'function') {
        try { this.opts.onSessionFinalized(this.postCallResult, this); } catch (_) {}
      }

      return this.postCallResult;
    })();

    return this.finalizingPromise;
  }
}

function isLikelyJsonBuffer(buf) {
  if (!Buffer.isBuffer(buf) || buf.length === 0) return false;
  let i = 0;
  while (i < buf.length && (buf[i] === 0x20 || buf[i] === 0x09 || buf[i] === 0x0a || buf[i] === 0x0d)) {
    i += 1;
  }
  return i < buf.length && (buf[i] === 0x7b || buf[i] === 0x5b); // '{' or '['
}

// ============================================================================
// 9. BRIDGE FACTORY & HTTP/WEBSOCKET UPGRADE ROUTER (`/ws/copilot`)
// ============================================================================

function createCopilotStreamBridge(options = {}) {
  const wsPath = options.path || COPILOT_WS_PATH;
  const store = options.store || createFirestoreStore();
  const verifyFirebaseIdToken =
    options.verifyFirebaseIdToken !== undefined
      ? options.verifyFirebaseIdToken
      : getDefaultVerifyFirebaseIdToken(store);

  const authorizeUser = typeof options.authorizeUser === 'function' ? options.authorizeUser : null;
  const vipDirectory = options.vipDirectory || defaultVipDirectory;
  const googleContacts = options.googleContacts || defaultGoogleContacts;
  const fcmPushService = options.fcmPushService || null;
  const aiClient = options.aiClient || null;
  const transcribeAudio = typeof options.transcribeAudio === 'function' ? options.transcribeAudio : null;
  const lookupDriveFolder = typeof options.lookupDriveFolder === 'function' ? options.lookupDriveFolder : null;
  const resolveUserFcmTokens = typeof options.resolveUserFcmTokens === 'function' ? options.resolveUserFcmTokens : null;
  const logger = options.logger || console;

  const activeSessions = Object.create(null);

  const bridgeOptions = {
    store,
    vipDirectory,
    googleContacts,
    fcmPushService,
    aiClient,
    transcribeAudio,
    lookupDriveFolder,
    resolveUserFcmTokens,
    audioFlushBytes: options.audioFlushBytes ?? DEFAULT_AUDIO_FLUSH_BYTES,
    hintCooldownMs: options.hintCooldownMs ?? DEFAULT_HINT_COOLDOWN_MS,
    liveTranscribeModel: options.liveTranscribeModel || LIVE_TRANSCRIBE_MODEL,
    liveCoachingModel: options.liveCoachingModel || LIVE_COACHING_MODEL,
    liveCoachingThinkingConfig: options.liveCoachingThinkingConfig !== undefined
      ? options.liveCoachingThinkingConfig
      : LIVE_COACHING_THINKING_CONFIG,
    enableLiveStt: options.enableLiveStt !== false,
    enableDynamicCoaching: options.enableDynamicCoaching !== false,
    liveSttRolloverMs: options.liveSttRolloverMs ?? DEFAULT_LIVE_STT_ROLLOVER_MS,
    liveSttRolloverDrainMs: options.liveSttRolloverDrainMs ?? DEFAULT_LIVE_STT_ROLLOVER_DRAIN_MS,
    liveSttStopDrainMs: options.liveSttStopDrainMs ?? DEFAULT_LIVE_STT_STOP_DRAIN_MS,
    liveSttVadSilenceMs: options.liveSttVadSilenceMs ?? DEFAULT_LIVE_STT_VAD_SILENCE_MS,
    liveSttVadPrefixMs: options.liveSttVadPrefixMs ?? DEFAULT_LIVE_STT_VAD_PREFIX_MS,
    liveTranscriptionMode: options.liveTranscriptionMode || 'SMART',
    customVocabulary: options.customVocabulary || RHIVE_CUSTOM_VOCABULARY,
    dynamicCoachingCooldownMs: options.dynamicCoachingCooldownMs ?? DEFAULT_DYNAMIC_COACHING_COOLDOWN_MS,
    dynamicCoachingTimeoutMs: options.dynamicCoachingTimeoutMs ?? DEFAULT_DYNAMIC_COACHING_TIMEOUT_MS,
    onLiveSttRollover: typeof options.onLiveSttRollover === 'function' ? options.onLiveSttRollover : null,
    onSessionStart: options.onSessionStart || null,
    onSessionFinalized: options.onSessionFinalized || null,
    logger
  };

  const wss = new WebSocketServer({
    noServer: true,
    handleProtocols(protocols) {
      if (protocols && typeof protocols.has === 'function' && protocols.has(COPILOT_SUBPROTOCOL)) {
        return COPILOT_SUBPROTOCOL;
      }
      // Never echo back a `bearer.<token>` subprotocol!
      return false;
    }
  });

  async function authenticateUpgradeRequest(request) {
    if (typeof verifyFirebaseIdToken !== 'function') {
      return {
        ok: false,
        status: 401,
        code: 'AUTH_VERIFIER_UNAVAILABLE',
        message: 'Firebase Auth verifier is not configured; refusing unauthenticated co-pilot socket.'
      };
    }

    const { token } = extractBearerTokenFromUpgradeRequest(request);
    if (!token) {
      return {
        ok: false,
        status: 401,
        code: 'MISSING_AUTH_TOKEN',
        message: 'Firebase ID token is required for /ws/copilot connections.'
      };
    }

    try {
      const rawVerified = await verifyFirebaseIdToken(token);
      const authUser = normalizeAuthResult(rawVerified);
      if (!authUser) {
        return {
          ok: false,
          status: 401,
          code: 'INVALID_AUTH_TOKEN',
          message: 'Firebase ID token verification returned invalid or unverified user claims.'
        };
      }

      if (authorizeUser) {
        const allowed = await authorizeUser(authUser, request);
        if (!allowed) {
          return {
            ok: false,
            status: 403,
            code: 'FORBIDDEN_USER',
            message: 'Authenticated user is not authorized for RHIVE Co-Pilot access.'
          };
        }
      }

      return { ok: true, user: authUser };
    } catch (err) {
      const status = err && (err.status === 403 ? 403 : 401);
      return {
        ok: false,
        status,
        code: (err && err.code) || 'INVALID_AUTH_TOKEN',
        message: (err && err.message) || 'Firebase ID token verification failed.'
      };
    }
  }

  function bindSessionToSocket(ws, authUser) {
    const session = new CopilotSession({
      ws,
      authUser,
      bridgeOptions
    });
    activeSessions[session.sessionId] = session;

    ws.on('message', (data, isBinary) => {
      session.enqueueMessage(data, isBinary);
    });

    ws.on('close', () => {
      session.drainAndFinalize('socket_close')
        .catch((err) => logger.warn('[CopilotStreamBridge Finalize Error]', err.message))
        .finally(() => {
          Reflect.deleteProperty(activeSessions, session.sessionId);
        });
    });

    ws.on('error', (err) => {
      logger.warn('[CopilotStreamBridge WS Error]', err.message);
    });

    return session;
  }

  wss.on('connection', (ws, request) => {
    const authUser = request && request.authUser;
    if (!authUser || !authUser.uid) {
      // Fail-closed defense-in-depth: close with RFC 6455 code 1008 (Policy Violation)
      try {
        ws.send(JSON.stringify({
          type: 'error',
          code: 'UNAUTHORIZED',
          status: 401,
          message: 'Unauthenticated /ws/copilot connection rejected.'
        }));
      } catch (_) {}
      ws.close(1008, 'Unauthorized');
      return;
    }

    bindSessionToSocket(ws, authUser);
  });

  /**
   * Handles HTTP Upgrade requests for `/ws/copilot`.
   * Returns `false` if the request path does not match so `server.js` can route
   * other WebSocket endpoints (`/media-stream`, `/caller-stream`, etc.).
   */
  async function handleUpgrade(request, socket, head) {
    let pathname = '';
    try {
      pathname = new URL(request.url || '/', 'http://localhost').pathname;
    } catch (_) {
      return false;
    }

    if (pathname !== wsPath) {
      return false;
    }

    if (socket && typeof socket.setNoDelay === 'function') {
      socket.setNoDelay(true);
    }

    const authRes = await authenticateUpgradeRequest(request);
    if (!authRes.ok) {
      rejectHttpUpgrade(socket, authRes.status || 401, authRes.code, authRes.message);
      return true;
    }

    request.authUser = authRes.user;
    wss.handleUpgrade(request, socket, head, (ws) => {
      wss.emit('connection', ws, request);
    });
    return true;
  }

  /**
   * Direct post-upgrade connection guard (supports custom WS servers).
   * Rejects unauthenticated sockets with WS close code 1008.
   */
  async function handleConnection(ws, request) {
    if (request && request.authUser && request.authUser.uid) {
      return bindSessionToSocket(ws, request.authUser);
    }

    const authRes = await authenticateUpgradeRequest(request || {});
    if (!authRes.ok) {
      try {
        ws.send(JSON.stringify({
          type: 'error',
          code: authRes.code,
          status: authRes.status,
          message: authRes.message
        }));
      } catch (_) {}
      ws.close(1008, authRes.code || 'Unauthorized');
      return null;
    }

    return bindSessionToSocket(ws, authRes.user);
  }

  /**
   * Convenience helper to attach `/ws/copilot` upgrade handling directly to an
   * `http.Server` instance (destroys sockets for unmatched paths only when
   * `destroyUnmatched: true`).
   */
  function attachToServer(httpServer, { destroyUnmatched = false } = {}) {
    const onUpgrade = (request, socket, head) => {
      handleUpgrade(request, socket, head)
        .then((handled) => {
          if (!handled && destroyUnmatched && socket && !socket.destroyed) {
            socket.destroy();
          }
        })
        .catch((err) => {
          logger.warn('[CopilotStreamBridge Upgrade Error]', err.message);
          rejectHttpUpgrade(socket, 401, 'UPGRADE_AUTH_ERROR', 'Authentication check failed.');
        });
    };

    httpServer.on('upgrade', onUpgrade);
    return () => {
      httpServer.off('upgrade', onUpgrade);
    };
  }

  function getActiveSessions() {
    return Object.keys(activeSessions).map((id) => {
      const s = activeSessions[id];
      return {
        sessionId: s.sessionId,
        callSid: s.callSid,
        callerPhone: s.callerPhone,
        rhiveNumber: s.rhiveNumber,
        assignedUid: s.assignedUid,
        sourceMode: s.sourceMode,
        zeroTax: s.sourceMode === 'client_zero_tax',
        turnsCount: s.turns.length,
        hintsCount: s.hintsTriggered.length,
        startedAt: new Date(s.startedAtMs).toISOString()
      };
    });
  }

  async function closeAll() {
    const ids = Object.keys(activeSessions);
    for (const id of ids) {
      const s = activeSessions[id];
      if (s && s.ws && s.ws.readyState === WebSocket.OPEN) {
        s.ws.close(1001, 'Server shutting down');
      }
      if (s) {
        await s.finalize('server_shutdown').catch(() => {});
      }
      Reflect.deleteProperty(activeSessions, id);
    }
    await new Promise((resolve) => wss.close(() => resolve()));
  }

  return {
    path: wsPath,
    wss,
    handleUpgrade,
    handleConnection,
    attachToServer,
    getActiveSessions,
    closeAll
  };
}

module.exports = {
  COPILOT_WS_PATH,
  COPILOT_SUBPROTOCOL,
  LIVE_TRANSCRIBE_MODEL,
  LIVE_COACHING_MODEL,
  LIVE_COACHING_THINKING_CONFIG,
  DEFAULT_LIVE_STT_ROLLOVER_MS,
  COACHING_PLAYBOOKS,
  FORBIDDEN_SPOKEN_PATTERNS,
  CopilotSession,
  LiveTrackTranscriber,
  createCopilotStreamBridge,
  createFirestoreStore,
  createMemoryStore,
  extractBearerTokenFromUpgradeRequest,
  normalizePhoneE164,
  cleanPhone10,
  buildCallerDossier,
  inferDiscProfile,
  extractWasatchFrontContext,
  detectObjectionHints,
  evaluateRepCompliance,
  validateHintInvariantCompliance,
  decodeMuLawToPcm16,
  parseLiveAudioFormat,
  prepareLivePcmChunk,
  buildLiveTranscribeConfig,
  shouldTriggerDynamicCoaching,
  generateDynamicCoachingHint,
  transcribeBufferedAudioWithGemini,
  buildFallbackPostCallAnalysis,
  analyzePostCallSession,
  buildGuardedAutopilotDrafts
};
