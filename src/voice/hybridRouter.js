/**
 * ============================================================================
 * RHIVE SOVEREIGN TELEPHONY OS — ZERO-TAX HYBRID VOICE & TWIML ROUTER
 * ============================================================================
 * COST-ELIMINATION INVARIANTS ($0.0000/min Twilio Add-On Tax):
 * 1. ZERO Twilio dual-channel / answer / start recording attributes on ANY
 *    generated TwiML (eliminates $0.0025/min Twilio recording fee +
 *    $0.0005/min/mo perpetual storage fee).
 * 2. PLAIN `<Dial>` for all 1-to-1 inbound & outbound human calls (eliminates
 *    $0.0036/min 1:1 `<Conference>` tax and $0.0044/min human-call media stream tax).
 * 3. Simultaneous `<Client>` ringing (Pixel Android + Chrome WebRTC softphone)
 *    with configurable `timeout="15"` rolling straight into Honey AI on
 *    no-answer/busy/failed — NEVER carrier voicemail!
 * 4. Optional weak-signal cellular SIM failover leg (`<Number url="...">`)
 *    guarded by screening URL so cellular carrier voicemail never steals calls.
 * 5. `<Conference beep="false">` RESERVED STRICTLY for actual warm transfers
 *    (3-second whisper brief) or 3-way calls — still WITHOUT Twilio recording.
 * ============================================================================
 */

const { normalizeE164 } = require('../services/carrierRouter');

let _defaultFirestore = undefined;
function getDefaultFirestore() {
  if (_defaultFirestore !== undefined) return _defaultFirestore;
  try {
    _defaultFirestore = require('../../db/firestore');
  } catch (_) {
    _defaultFirestore = null;
  }
  return _defaultFirestore;
}

let vipDirectoryService = null;
try {
  vipDirectoryService = require('../../services/vipDirectory');
} catch (_) {
  vipDirectoryService = null;
}

const DEFAULT_CLOUD_RUN_HOST =
  process.env.CLOUD_RUN_HOST || 'rhive-voice-live-bridge-910835773728.us-central1.run.app';
const DEFAULT_RING_TIMEOUT_SEC = 15;

const ROUTING_POLICIES = Object.freeze({
  HONEY_FIRST: 'honey_first',
  HYBRID_SIM_RING: 'hybrid_sim_ring'
});

const PRESENCE_MODES = Object.freeze({
  RING_ME: 'ring_me',
  HONEY_SHIELD: 'honey_shield',
  DND: 'dnd'
});

function escapeXml(raw) {
  return String(raw ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

/**
 * Normalize a Twilio Client identity by stripping an optional `client:` prefix
 * and removing unsafe XML/SDK characters.
 */
function normalizeClientIdentity(raw) {
  if (!raw) return '';
  return String(raw)
    .trim()
    .replace(/^client:/i, '')
    .replace(/[^a-zA-Z0-9_.-]/g, '_');
}

/**
 * Derive simultaneous `<Client>` identities (Pixel + Chrome) for a user profile.
 * Supports:
 * - Explicit `user.clientIdentities` array (e.g. `['pixel_uid', 'web_uid']`)
 * - Explicit `user.devices` with `clientIdentity` or `platform` (`android`/`pixel` + `web`/`chrome`)
 * - Fallback to `user.twilioIdentity` or `uid` (emitting Pixel + Chrome pair if `expandDualClients` set)
 */
function resolveUserClientIdentities(user = {}) {
  const identities = new Set();

  if (Array.isArray(user.clientIdentities) && user.clientIdentities.length > 0) {
    for (const id of user.clientIdentities) {
      const clean = normalizeClientIdentity(id);
      if (clean) identities.add(clean);
    }
  }

  if (Array.isArray(user.devices) && user.devices.length > 0) {
    for (const dev of user.devices) {
      if (!dev || dev.isDeleted === true || dev.active === false) continue;
      const clean = normalizeClientIdentity(dev.clientIdentity || dev.twilioIdentity);
      if (clean) identities.add(clean);
    }
  }

  if (identities.size === 0) {
    const base = normalizeClientIdentity(user.twilioIdentity || user.uid || user.id);
    if (base) {
      if (user.dualDeviceRing === true) {
        identities.add(`${base}_pixel`);
        identities.add(`${base}_chrome`);
      } else {
        identities.add(base);
      }
    }
  }

  return Array.from(identities);
}

/**
 * Runtime invariant guard: guarantees NO Twilio recording attribute (`record=...`)
 * can ever be emitted by the Zero-Tax Hybrid Router.
 */
function assertZeroRecordingTax(twiml) {
  if (/\brecord\s*=/i.test(twiml)) {
    throw new Error('Zero-Tax Violation: Generated TwiML contains forbidden Twilio record="..." attribute');
  }
  return twiml;
}

/**
 * Generate Honey AI Live Media Stream TwiML (`<Connect><Stream>`) with Zero-Dead-Air fallback.
 * Recording occurs natively inside Cloud Run via `zeroTaxRecorder.js` ($0.0000/min Twilio fee).
 */
function generateHoneyStreamTwiml({
  host = DEFAULT_CLOUD_RUN_HOST,
  wsUrl = null,
  caller = 'Unknown',
  called = '',
  callSid = '',
  agentType = 'intake',
  selection = 'direct_switchboard',
  selectionLabel = 'direct executive switchboard',
  ambientMode = 'none',
  stirVerstat = 'unknown',
  routingReason = 'honey_ai_intake',
  fallbackUrl = null,
  extraParams = {}
} = {}) {
  const isLocal = String(host).includes('localhost') || String(host).startsWith('127.0.0.1');
  const httpProto = isLocal ? 'http' : 'https';
  const wsProto = isLocal ? 'ws' : 'wss';
  const streamUrl = wsUrl || `${wsProto}://${host}/media-stream`;
  const redirectUrl =
    fallbackUrl ||
    `${httpProto}://${host}/voice-stream-fallback?callSid=${encodeURIComponent(callSid)}&caller=${encodeURIComponent(caller)}`;

  const paramEntries = {
    caller,
    called,
    callSid,
    agentType,
    selection,
    selectionLabel,
    ambient: ambientMode,
    stirVerstat,
    routingReason,
    ...extraParams
  };

  const paramTags = Object.entries(paramEntries)
    .filter(([, v]) => v !== undefined && v !== null && String(v) !== '')
    .map(([k, v]) => `      <Parameter name="${escapeXml(k)}" value="${escapeXml(v)}" />`)
    .join('\n');

  const twiml = `<?xml version="1.0" encoding="UTF-8"?>
<Response>
  <Connect>
    <Stream url="${escapeXml(streamUrl)}">
${paramTags}
    </Stream>
  </Connect>
  <Redirect method="POST">${escapeXml(redirectUrl)}</Redirect>
</Response>`;

  return assertZeroRecordingTax(twiml);
}

/**
 * Generate Zero-Tax 1-to-1 Plain `<Dial>` TwiML ringing simultaneous `<Client>` identities
 * (Pixel + Chrome) with configurable timeout (default 15s) rolling straight into Honey AI
 * on no-answer/busy/failed (NEVER carrier voicemail), plus optional weak-signal SIM failover leg.
 *
 * ZERO `<Conference>` fee. ZERO Twilio recording fee.
 */
function generateDirectSimRingTwiml({
  callerId,
  clientIdentities = [],
  failoverCellE164 = null,
  enableCellFailover = false,
  cellScreenUrl = null,
  timeoutSec = DEFAULT_RING_TIMEOUT_SEC,
  actionUrl,
  answerOnBridge = true,
  clientParams = {}
} = {}) {
  const safeTimeout = Math.min(Math.max(Number(timeoutSec) || DEFAULT_RING_TIMEOUT_SEC, 5), 60);
  const cleanClients = Array.from(
    new Set((clientIdentities || []).map(normalizeClientIdentity).filter(Boolean))
  );
  const cleanFailover = enableCellFailover && failoverCellE164 ? normalizeE164(failoverCellE164) : '';

  if (cleanClients.length === 0 && !cleanFailover) {
    throw new Error('generateDirectSimRingTwiml requires at least one <Client> identity or enabled failoverCellE164');
  }

  const dialAttrs = [
    callerId ? `callerId="${escapeXml(callerId)}"` : null,
    `timeout="${safeTimeout}"`,
    `answerOnBridge="${answerOnBridge ? 'true' : 'false'}"`,
    actionUrl ? `action="${escapeXml(actionUrl)}"` : null,
    actionUrl ? 'method="POST"' : null
  ]
    .filter(Boolean)
    .join(' ');

  const paramEntries = Object.entries(clientParams || {}).filter(
    ([, v]) => v !== undefined && v !== null && String(v) !== ''
  );

  const clientLegs = cleanClients.map(id => {
    if (paramEntries.length === 0) {
      return `    <Client>${escapeXml(id)}</Client>`;
    }
    const nested = paramEntries
      .map(([k, v]) => `      <Parameter name="${escapeXml(k)}" value="${escapeXml(v)}" />`)
      .join('\n');
    return `    <Client>\n      <Identity>${escapeXml(id)}</Identity>\n${nested}\n    </Client>`;
  });

  const legs = [...clientLegs];
  if (cleanFailover) {
    // Screening URL prevents mobile carrier voicemail from ever answering and stealing the call
    const numAttr = cellScreenUrl ? ` url="${escapeXml(cellScreenUrl)}"` : '';
    legs.push(`    <Number${numAttr}>${escapeXml(cleanFailover)}</Number>`);
  }

  const twiml = `<?xml version="1.0" encoding="UTF-8"?>
<Response>
  <Dial ${dialAttrs}>
${legs.join('\n')}
  </Dial>
</Response>`;

  return assertZeroRecordingTax(twiml);
}

/**
 * Generate Dial `action` callback TwiML:
 * - If human answered & completed (`completed`), end cleanly with `<Hangup/>`.
 * - On `no-answer`, `busy`, `failed`, or `canceled`, roll IMMEDIATELY into Honey AI
 *   (`<Connect><Stream>`) — NEVER carrier voicemail!
 */
function generateDialActionRolloverTwiml({
  dialCallStatus = '',
  host = DEFAULT_CLOUD_RUN_HOST,
  caller = 'Unknown',
  called = '',
  callSid = '',
  ambientMode = 'none',
  stirVerstat = 'unknown'
} = {}) {
  const status = String(dialCallStatus || '').trim().toLowerCase();
  if (status === 'completed' || status === 'answered') {
    return assertZeroRecordingTax('<?xml version="1.0" encoding="UTF-8"?>\n<Response>\n  <Hangup/>\n</Response>');
  }

  return generateHoneyStreamTwiml({
    host,
    caller,
    called,
    callSid,
    ambientMode,
    stirVerstat,
    routingReason: `honey_rollover_${status || 'no_answer'}`
  });
}

/**
 * Generate Zero-Tax 1-to-1 Outbound Direct `<Dial>` TwiML for Pixel / Chrome WebRTC softphones.
 * ZERO `<Conference>` fee. ZERO Twilio recording fee.
 */
function generateOutboundDialTwiml({
  to,
  callerId,
  timeoutSec = 30,
  actionUrl = '',
  answerOnBridge = true
} = {}) {
  const cleanTo = normalizeE164(to);
  const cleanCallerId = normalizeE164(callerId);

  if (!cleanTo || cleanTo.length < 11) {
    return assertZeroRecordingTax(`<?xml version="1.0" encoding="UTF-8"?>
<Response>
  <Say voice="Google.en-US-Neural2-F">The phone number dialed is invalid or incomplete. Please check the number and try again.</Say>
  <Hangup/>
</Response>`);
  }

  const safeTimeout = Math.min(Math.max(Number(timeoutSec) || 30, 5), 60);
  const dialAttrs = [
    cleanCallerId ? `callerId="${escapeXml(cleanCallerId)}"` : null,
    `timeout="${safeTimeout}"`,
    `answerOnBridge="${answerOnBridge ? 'true' : 'false'}"`,
    actionUrl ? `action="${escapeXml(actionUrl)}"` : null,
    actionUrl ? 'method="POST"' : null
  ]
    .filter(Boolean)
    .join(' ');

  const twiml = `<?xml version="1.0" encoding="UTF-8"?>
<Response>
  <Dial ${dialAttrs}>
    <Number>${escapeXml(cleanTo)}</Number>
  </Dial>
</Response>`;

  return assertZeroRecordingTax(twiml);
}

/**
 * Generate `<Conference beep="false">` TwiML RESERVED STRICTLY for:
 *   1. Warm transfers with a 3-second whisper brief to the receiving specialist, OR
 *   2. 3-way multi-party conference calls.
 *
 * Still strictly ZERO Twilio recording (`record` attribute is NEVER set).
 */
function generateWarmTransferTwiml({
  conferenceName,
  role = 'specialist',
  whisperText = '',
  whisperAudioUrl = '',
  actionUrl = '',
  waitUrl = '',
  isThreeWay = false,
  startConferenceOnEnter = true,
  endConferenceOnExit = null
} = {}) {
  if (!conferenceName || !String(conferenceName).trim()) {
    throw new Error('generateWarmTransferTwiml requires a non-empty conferenceName');
  }
  const cleanConf = String(conferenceName).trim().replace(/[^a-zA-Z0-9_-]/g, '_');
  const normRole = String(role || 'specialist').toLowerCase();

  // For 3-way conferences, leaving does not drop remaining two participants unless explicitly requested
  const effectiveEndOnExit =
    endConferenceOnExit !== null
      ? Boolean(endConferenceOnExit)
      : isThreeWay
        ? false
        : true;

  let whisperTag = '';
  if (normRole === 'specialist' || normRole === 'agent') {
    if (whisperAudioUrl) {
      whisperTag = `  <Play>${escapeXml(whisperAudioUrl)}</Play>\n`;
    } else if (whisperText) {
      whisperTag = `  <Say voice="Google.en-US-Neural2-F">${escapeXml(whisperText)}</Say>\n`;
    }
  }

  const dialAttrs = actionUrl ? ` action="${escapeXml(actionUrl)}" method="POST"` : '';
  const confAttrs = [
    'beep="false"',
    `startConferenceOnEnter="${startConferenceOnEnter ? 'true' : 'false'}"`,
    `endConferenceOnExit="${effectiveEndOnExit ? 'true' : 'false'}"`,
    waitUrl ? `waitUrl="${escapeXml(waitUrl)}"` : null
  ]
    .filter(Boolean)
    .join(' ');

  const twiml = `<?xml version="1.0" encoding="UTF-8"?>
<Response>
${whisperTag}  <Dial${dialAttrs}>
    <Conference ${confAttrs}>${escapeXml(cleanConf)}</Conference>
  </Dial>
</Response>`;

  return assertZeroRecordingTax(twiml);
}

/**
 * Convenience wrapper explicitly named for 3-way conference calls (beep="false", zero recording).
 */
function generateThreeWayConferenceTwiml({
  conferenceName,
  actionUrl = '',
  waitUrl = '',
  whisperText = '',
  whisperAudioUrl = ''
} = {}) {
  return generateWarmTransferTwiml({
    conferenceName,
    role: whisperText || whisperAudioUrl ? 'specialist' : 'participant',
    whisperText,
    whisperAudioUrl,
    actionUrl,
    waitUrl,
    isThreeWay: true,
    startConferenceOnEnter: true,
    endConferenceOnExit: false
  });
}

// ============================================================================
// DYNAMIC INBOUND POLICY EVALUATOR (DID Policy + User Presence + VIP Bypass)
// ============================================================================
async function loadDidConfigFromFirestore(toE164, firestore = null) {
  try {
    const fsMod = firestore || getDefaultFirestore();
    const db = fsMod && typeof fsMod.initFirestore === 'function' ? fsMod.initFirestore() : null;
    if (!db || !toE164) return null;
    const snap = await db.collection('telephony_numbers').doc(toE164).get();
    if (snap && snap.exists && snap.data()?.isDeleted !== true) {
      return snap.data();
    }
  } catch (err) {
    console.warn(`[HybridRouter] DID lookup note for ${toE164}:`, err.message);
  }
  return null;
}

async function loadUsersFromFirestore(uids = [], firestore = null) {
  const results = [];
  if (!Array.isArray(uids) || uids.length === 0) return results;
  try {
    const fsMod = firestore || getDefaultFirestore();
    const db = fsMod && typeof fsMod.initFirestore === 'function' ? fsMod.initFirestore() : null;
    if (!db) return results;
    for (const uid of uids) {
      const snap = await db.collection('users').doc(String(uid)).get();
      if (snap && snap.exists && snap.data()?.isDeleted !== true) {
        results.push({ uid: String(uid), ...snap.data() });
      }
    }
  } catch (err) {
    console.warn('[HybridRouter] Users lookup note:', err.message);
  }
  return results;
}

/**
 * Evaluate DID policy (`honey_first` vs `hybrid_sim_ring`), per-user `presenceMode`
 * (`ring_me` | `honey_shield` | `dnd`), and VIP bypass to produce the optimal
 * Zero-Tax TwiML response.
 */
async function resolveInboundRoute({
  to,
  from,
  callSid = `CALL_${Date.now()}`,
  host = DEFAULT_CLOUD_RUN_HOST,
  didConfig = null,
  users = null,
  presenceMode = null,
  isVip = null,
  vipInfo = null,
  enableCellFailover = false,
  ambientMode = 'none',
  stirVerstat = 'unknown',
  firestore = null,
  vipChecker = null
} = {}) {
  const didE164 = normalizeE164(to);
  const callerE164 = normalizeE164(from) || String(from || 'Unknown');

  const resolvedDid =
    didConfig || (await loadDidConfigFromFirestore(didE164, firestore)) || {
      e164: didE164,
      routingPolicy: ROUTING_POLICIES.HONEY_FIRST,
      ringUserUids: [],
      ringTimeoutSec: DEFAULT_RING_TIMEOUT_SEC,
      failoverCellE164: null,
      vipBypassEnabled: true
    };

  const routingPolicy = String(resolvedDid.routingPolicy || ROUTING_POLICIES.HONEY_FIRST).toLowerCase();
  const timeoutSec = Number(resolvedDid.ringTimeoutSec) || DEFAULT_RING_TIMEOUT_SEC;
  const vipBypassEnabled = resolvedDid.vipBypassEnabled !== false;

  // Resolve VIP status (explicit override > injected vipChecker > local vipDirectory)
  let resolvedVip = Boolean(isVip);
  let resolvedVipInfo = vipInfo || null;
  if (isVip === null || isVip === undefined) {
    if (typeof vipChecker === 'function') {
      const check = await vipChecker({ callerPhone: callerE164, didE164 });
      resolvedVip = Boolean(check?.isVip || check === true);
      resolvedVipInfo = typeof check === 'object' ? check : null;
    } else if (vipDirectoryService && typeof vipDirectoryService.matchVipOrCustomer === 'function') {
      try {
        const match = vipDirectoryService.matchVipOrCustomer({ callerPhone: callerE164 });
        if (match && match.matched) {
          resolvedVip = true;
          resolvedVipInfo = match;
        }
      } catch (_) {}
    }
  }

  // Resolve target user records
  const resolvedUsers = Array.isArray(users)
    ? users
    : await loadUsersFromFirestore(resolvedDid.ringUserUids || [], firestore);

  // Determine which users are eligible to be rung based on presenceMode + VIP bypass
  const eligibleUsers = [];
  for (const user of resolvedUsers) {
    if (!user || user.isDeleted === true) continue;
    const mode = String(presenceMode || user.presenceMode || PRESENCE_MODES.HONEY_SHIELD).toLowerCase();

    if (mode === PRESENCE_MODES.DND) {
      // DND always shields the human — straight to Honey AI
      continue;
    }

    if (routingPolicy === ROUTING_POLICIES.HYBRID_SIM_RING) {
      if (mode === PRESENCE_MODES.RING_ME) {
        eligibleUsers.push(user);
      } else if (mode === PRESENCE_MODES.HONEY_SHIELD && resolvedVip && vipBypassEnabled) {
        // VIP caller bypasses Honey Shield when user is not on DND
        eligibleUsers.push(user);
      }
    } else if (routingPolicy === ROUTING_POLICIES.HONEY_FIRST) {
      // Honey-first DID still allows VIP bypass straight to available non-DND specialist
      if (resolvedVip && vipBypassEnabled && (mode === PRESENCE_MODES.RING_ME || mode === PRESENCE_MODES.HONEY_SHIELD)) {
        eligibleUsers.push(user);
      }
    }
  }

  const targetClients = Array.from(
    new Set(eligibleUsers.flatMap(u => resolveUserClientIdentities(u)))
  );

  const isLocal = String(host).includes('localhost') || String(host).startsWith('127.0.0.1');
  const httpProto = isLocal ? 'http' : 'https';
  const dialActionUrl =
    `${httpProto}://${host}/api/v2/voice/dial-action` +
    `?callSid=${encodeURIComponent(callSid)}&caller=${encodeURIComponent(callerE164)}&called=${encodeURIComponent(didE164)}`;
  const cellScreenUrl =
    `${httpProto}://${host}/api/v2/voice/cell-failover-screen` +
    `?callSid=${encodeURIComponent(callSid)}&caller=${encodeURIComponent(callerE164)}`;

  // DND INVARIANT: Cellular SIM failover NEVER bypasses users on presenceMode='dnd'
  // (or non-VIP users shielded by honey_shield). When assigned users exist, at least
  // one eligible non-DND user must pass policy/presence checks before failover rings.
  const normTopPresence = String(presenceMode || '').toLowerCase();
  const failoverPermittedByPresence =
    resolvedUsers.length > 0
      ? eligibleUsers.length > 0
      : normTopPresence !== PRESENCE_MODES.DND &&
        ((routingPolicy === ROUTING_POLICIES.HYBRID_SIM_RING && normTopPresence === PRESENCE_MODES.RING_ME) ||
          (resolvedVip && vipBypassEnabled));

  const allowFailoverLeg = Boolean(
    enableCellFailover &&
      resolvedDid.failoverCellE164 &&
      failoverPermittedByPresence
  );

  // Route 1: Direct Zero-Tax Plain <Dial> (Hybrid Sim-Ring OR VIP Bypass)
  if (targetClients.length > 0 || allowFailoverLeg) {
    const mode =
      routingPolicy === ROUTING_POLICIES.HONEY_FIRST || (resolvedVip && eligibleUsers.every(u => String(presenceMode || u.presenceMode).toLowerCase() === PRESENCE_MODES.HONEY_SHIELD))
        ? 'vip_direct_ring'
        : 'hybrid_sim_ring';

    const reason =
      mode === 'vip_direct_ring'
        ? `VIP bypass direct plain <Dial> (${resolvedVipInfo?.accountName || 'VIP Caller'})`
        : `Hybrid sim-ring plain <Dial> to ${targetClients.length} client endpoint(s)`;

    const twiml = generateDirectSimRingTwiml({
      callerId: callerE164,
      clientIdentities: targetClients,
      failoverCellE164: resolvedDid.failoverCellE164 || null,
      enableCellFailover: allowFailoverLeg,
      cellScreenUrl,
      timeoutSec,
      actionUrl: dialActionUrl,
      answerOnBridge: true,
      clientParams: {
        callSid,
        didE164,
        callerE164,
        isVip: resolvedVip ? 'true' : 'false',
        vipAccount: resolvedVipInfo?.accountName || ''
      }
    });

    return {
      mode,
      reason,
      isVip: resolvedVip,
      vipInfo: resolvedVipInfo,
      didE164,
      callerE164,
      routingPolicy,
      targetClients,
      failoverCellE164: allowFailoverLeg ? normalizeE164(resolvedDid.failoverCellE164) : null,
      timeoutSec,
      usedConference: false,
      twilioRecordingEnabled: false,
      estimatedTwilioAddonCostPerMin: 0,
      twiml
    };
  }

  // Route 2: Honey AI Live Intake (<Connect><Stream>)
  const honeyReason =
    routingPolicy === ROUTING_POLICIES.HONEY_FIRST
      ? 'did_policy_honey_first'
      : resolvedUsers.some(u => String(presenceMode || u.presenceMode).toLowerCase() === PRESENCE_MODES.DND)
        ? 'user_presence_dnd'
        : 'user_presence_honey_shield';

  const twiml = generateHoneyStreamTwiml({
    host,
    caller: callerE164,
    called: didE164,
    callSid,
    ambientMode,
    stirVerstat,
    routingReason: honeyReason
  });

  return {
    mode: 'honey_ai',
    reason: honeyReason,
    isVip: resolvedVip,
    vipInfo: resolvedVipInfo,
    didE164,
    callerE164,
    routingPolicy,
    targetClients: [],
    failoverCellE164: null,
    timeoutSec,
    usedConference: false,
    twilioRecordingEnabled: false,
    estimatedTwilioAddonCostPerMin: 0,
    twiml
  };
}

module.exports = {
  resolveInboundRoute,
  generateHoneyStreamTwiml,
  generateDirectSimRingTwiml,
  generateDialActionRolloverTwiml,
  generateOutboundDialTwiml,
  generateWarmTransferTwiml,
  generateThreeWayConferenceTwiml,
  resolveUserClientIdentities,
  normalizeClientIdentity,
  assertZeroRecordingTax,
  escapeXml,
  ROUTING_POLICIES,
  PRESENCE_MODES,
  DEFAULT_RING_TIMEOUT_SEC,
  DEFAULT_CLOUD_RUN_HOST
};
