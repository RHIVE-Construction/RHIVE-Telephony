/**
 * ============================================================================
 * RHIVE TELEPHONY V2.0 (Rev 76) - FIRESTORE SHARED RUNTIME STATE STORE
 * ============================================================================
 * Centralizes transfer acceptance, fallback deduplication, Gemini session
 * resumption handles, SMS routing, and simultaneous JustCall leg debouncing
 * in bounded in-memory structures mirrored asynchronously to Firestore
 * (`telephony_runtime_state`), preventing state loss across Cloud Run instances.
 * ============================================================================
 */

function createRuntimeStateStore({ initFirestore, safeUpsert, isSyntheticCallSid }) {
  const archivedDossierSids = new Set();
  const transferFallbackTriggeredSids = new Set();
  const transferAcceptedSids = new Set();
  const recentSmsRouting = new Map();
  const sessionResumptionHandles = new Map();
  const recentInboundCallerLegs = new Map();
  const outboundScreeningSids = new Map();
  const callerDisconnectedSids = new Set();
  const preHoldContexts = new Map();

  function addBounded(set, val, max = 300) {
    if (!val) return;
    if (set.size >= max) {
      const oldest = set.values().next().value;
      if (oldest !== undefined) set.delete(oldest);
    }
    set.add(val);
  }

  function setBounded(map, key, val, max = 300) {
    if (!key) return;
    if (map.has(key)) map.delete(key);
    else if (map.size >= max) {
      const oldest = map.keys().next().value;
      if (oldest !== undefined) map.delete(oldest);
    }
    map.set(key, val);
  }

  async function mirrorToFirestore(docId, patch = {}) {
    if (!docId || (typeof isSyntheticCallSid === 'function' && isSyntheticCallSid(docId))) return;
    try {
      await safeUpsert('telephony_runtime_state', String(docId), {
        ...patch,
        updatedAt: new Date().toISOString()
      });
    } catch (_) {}
  }

  async function readFromFirestore(docId) {
    if (!docId || (typeof isSyntheticCallSid === 'function' && isSyntheticCallSid(docId))) return null;
    try {
      const db = typeof initFirestore === 'function' ? initFirestore() : null;
      if (!db) return null;
      const doc = await db.collection('telephony_runtime_state').doc(String(docId)).get();
      return doc.exists ? doc.data() : null;
    } catch (_) {
      return null;
    }
  }

  function markTransferAccepted(callSid, confName = '') {
    if (!callSid) return;
    addBounded(transferAcceptedSids, callSid, 300);
    mirrorToFirestore(callSid, { transferAccepted: true, confName }).catch(() => {});
  }

  async function isTransferAccepted(callSid) {
    if (!callSid) return false;
    if (transferAcceptedSids.has(callSid)) return true;
    const remote = await readFromFirestore(callSid);
    if (remote && remote.transferAccepted) {
      addBounded(transferAcceptedSids, callSid, 300);
      return true;
    }
    return false;
  }

  function markFallbackTriggered(callSid) {
    if (!callSid) return;
    addBounded(transferFallbackTriggeredSids, callSid, 300);
    return mirrorToFirestore(callSid, { fallbackTriggered: true }).catch(() => {});
  }

  async function hasFallbackTriggered(callSid) {
    if (!callSid) return false;
    if (transferFallbackTriggeredSids.has(callSid)) return true;
    const sid = String(callSid);
    if (sid.startsWith('SIM_') || sid.startsWith('TEST_')) return false;
    const remote = await readFromFirestore(callSid);
    if (remote && remote.fallbackTriggered === true) {
      addBounded(transferFallbackTriggeredSids, callSid, 300);
      return true;
    }
    return false;
  }

  function saveSessionResumptionHandle(callSid, handle) {
    if (!callSid || !handle) return;
    setBounded(sessionResumptionHandles, callSid, { handle, updatedAt: Date.now() }, 300);
    mirrorToFirestore(callSid, { sessionResumptionHandle: handle }).catch(() => {});
  }

  async function getSessionResumptionHandle(callSid) {
    if (!callSid) return null;
    const mem = sessionResumptionHandles.get(callSid);
    if (mem && mem.handle) return mem.handle;
    const remote = await readFromFirestore(callSid);
    return remote?.sessionResumptionHandle || null;
  }

  function setSmsRouting(phoneDigits, meta) {
    if (!phoneDigits) return;
    const payload = { ...meta, timestamp: Date.now() };
    setBounded(recentSmsRouting, phoneDigits, payload, 250);
    mirrorToFirestore(`SMS_${phoneDigits}`, { smsRouting: payload }).catch(() => {});
  }

  async function getSmsRouting(phoneDigits) {
    if (!phoneDigits) return null;
    const mem = recentSmsRouting.get(phoneDigits);
    if (mem) return mem;
    const remote = await readFromFirestore(`SMS_${phoneDigits}`);
    return remote?.smsRouting || null;
  }

  function recordInboundLegAndCheckDuplicate(phoneDigits, callSid, windowMs = 3000) {
    if (!phoneDigits || phoneDigits.length < 10) return false;
    const prevLeg = recentInboundCallerLegs.get(phoneDigits);
    const nowTs = Date.now();
    if (prevLeg && prevLeg.callSid !== callSid && (nowTs - prevLeg.timestamp) < windowMs) {
      return true;
    }
    setBounded(recentInboundCallerLegs, phoneDigits, { callSid, timestamp: nowTs }, 250);
    return false;
  }

  function setOutboundScreeningSid(callSid, outboundCallSid) {
    if (!callSid || !outboundCallSid) return;
    setBounded(outboundScreeningSids, callSid, { outboundCallSid, updatedAt: Date.now() }, 300);
    mirrorToFirestore(callSid, { outboundCallSid }).catch(() => {});
  }

  async function getOutboundScreeningSid(callSid) {
    if (!callSid) return null;
    const mem = outboundScreeningSids.get(callSid);
    if (mem && mem.outboundCallSid) return mem.outboundCallSid;
    const remote = await readFromFirestore(callSid);
    if (remote && remote.outboundCallSid) {
      setBounded(outboundScreeningSids, callSid, { outboundCallSid: remote.outboundCallSid, updatedAt: Date.now() }, 300);
      return remote.outboundCallSid;
    }
    return null;
  }

  function markCallerDisconnected(callSid) {
    if (!callSid) return;
    addBounded(callerDisconnectedSids, callSid, 300);
    mirrorToFirestore(callSid, { callerDisconnected: true }).catch(() => {});
  }

  async function isCallerDisconnected(callSid) {
    if (!callSid) return false;
    if (callerDisconnectedSids.has(callSid)) return true;
    const remote = await readFromFirestore(callSid);
    if (remote && remote.callerDisconnected) {
      addBounded(callerDisconnectedSids, callSid, 300);
      return true;
    }
    return false;
  }

  function savePreHoldContext(callSid, { turns = [], sessionMeta = {} } = {}) {
    if (!callSid) return;
    const payload = {
      turns: Array.isArray(turns) ? turns.slice(-40) : [],
      sessionMeta: { ...(sessionMeta || {}) },
      savedAt: Date.now()
    };
    setBounded(preHoldContexts, callSid, payload, 250);
    mirrorToFirestore(callSid, {
      preHoldTurns: payload.turns,
      preHoldSessionMeta: payload.sessionMeta,
      hasTransferPreHold: true
    }).catch(() => {});
  }

  async function getPreHoldContext(callSid) {
    if (!callSid) return null;
    const mem = preHoldContexts.get(callSid);
    if (mem) return mem;
    const remote = await readFromFirestore(callSid);
    if (remote && (Array.isArray(remote.preHoldTurns) || remote.preHoldSessionMeta || remote.hasTransferPreHold)) {
      const restored = {
        turns: Array.isArray(remote.preHoldTurns) ? remote.preHoldTurns : [],
        sessionMeta: remote.preHoldSessionMeta || {},
        savedAt: Date.now()
      };
      setBounded(preHoldContexts, callSid, restored, 250);
      return restored;
    }
    return null;
  }

  function cleanupExpired() {
    const now = Date.now();
    for (const [k, v] of recentSmsRouting.entries()) {
      if (now - (v.timestamp || 0) > 7200000) recentSmsRouting.delete(k);
    }
    for (const [k, v] of sessionResumptionHandles.entries()) {
      if (now - (v.updatedAt || 0) > 3600000) sessionResumptionHandles.delete(k);
    }
    for (const [k, v] of recentInboundCallerLegs.entries()) {
      if (now - (v.timestamp || 0) > 60000) recentInboundCallerLegs.delete(k);
    }
    for (const [k, v] of preHoldContexts.entries()) {
      if (now - (v.savedAt || 0) > 7200000) preHoldContexts.delete(k);
    }
  }

  return {
    archivedDossierSids,
    transferFallbackTriggeredSids,
    transferAcceptedSids,
    recentSmsRouting,
    sessionResumptionHandles,
    recentInboundCallerLegs,
    outboundScreeningSids,
    callerDisconnectedSids,
    preHoldContexts,
    persistTransferRuntimeState: mirrorToFirestore,
    readTransferRuntimeState: readFromFirestore,
    markTransferAccepted,
    isTransferAccepted,
    markFallbackTriggered,
    hasFallbackTriggered,
    saveSessionResumptionHandle,
    getSessionResumptionHandle,
    setSmsRouting,
    getSmsRouting,
    recordInboundLegAndCheckDuplicate,
    setOutboundScreeningSid,
    getOutboundScreeningSid,
    markCallerDisconnected,
    isCallerDisconnected,
    savePreHoldContext,
    getPreHoldContext,
    cleanupExpired
  };
}

module.exports = {
  createRuntimeStateStore
};
