'use strict';

/**
 * ============================================================================
 * RHIVE SOVEREIGN TELEPHONY OS - TELEPHONY NUMBERS & PORTING WAVES ROUTER
 * ============================================================================
 * Mounted at `/api/v2`:
 * - GET    /numbers             (authenticated reads)
 * - GET    /numbers/:e164       (authenticated reads)
 * - POST   /numbers/seed        (owner_admin — idempotent 7-DID seed helper)
 * - POST   /numbers             (owner_admin)
 * - PATCH  /numbers/:e164       (owner_admin)
 * - DELETE /numbers/:e164       (owner_admin soft-delete)
 * - GET    /porting             (authenticated reads; alias /porting-waves)
 * - GET    /porting/:e164       (authenticated reads; alias /porting-waves/:e164)
 * - PATCH  /porting/:e164       (owner_admin; alias /porting-waves/:e164)
 *
 * Governance: User Rule [3] — ZERO `.set()` calls and ZERO hard deletes.
 * ============================================================================
 */

const express = require('express');
const {
  defaultFirestoreStore,
  recordAuditEvent,
  createRequireAuth,
  requireRole
} = require('../auth/firebaseAuthMiddleware');

const VALID_PROVIDERS = Object.freeze(['twilio', 'porting', 'justcall']);
const VALID_ROUTING_POLICIES = Object.freeze(['honey_first', 'hybrid_sim_ring']);
const VALID_TRANSFER_MODES = Object.freeze([
  'native_twilio',
  'twilio_internal_transfer',
  'external_carrier_portin'
]);
const VALID_WAVE_STATUSES = Object.freeze([
  'live',
  'scheduled',
  'csr_requested',
  'csr_received',
  'transfer_requested',
  'twilio_submitted',
  'loa_signed',
  'foc_scheduled',
  'foc_completed',
  'shield_bound',
  'live_verified',
  'protected_until_canary_passes',
  'blocked'
]);

const TWILIO_TRUSTHUB_IDS = Object.freeze({
  customerProfileSid: 'BU536e42c36bc0cb09c3e1fe4698ae5b86',
  messagingServiceSid: 'MG9e8bff30d3f2a2807c01157822c3a16d',
  campaignId: 'CQRSSYM',
  cnamDisplayName: 'RHIVE ROOFING',
  cnamTrustProductSid: 'BUaac79dc903c3df8f45cf00d61a376d36',
  stirTrustProductSid: 'BU96ef4404d77db00764afed35e5067aad',
  voiceIntegrityTrustProductSid: 'BUca98fa7934f45c59d92b635b77ab0a42'
});

/**
 * Canonical 7 RHIVE DIDs:
 * - +18398676637: Live Twilio Honey AI Main Line
 * - +17438876637: Wave 0 Canary (Hunni Emergency, JustCall ID 164045)
 * - +13149376637 & +18577676637: Wave 1
 * - +18014491451 & +18014410024: Wave 2 (Michael & Kara hybrid direct lines)
 * - +14354176637: Wave 3 (Protected RHIVE Main Office)
 */
const RHIVE_DEFAULT_NUMBERS = Object.freeze([
  {
    e164: '+18398676637',
    label: 'Honey AI Main Line (839-86-ROOFS)',
    provider: 'twilio',
    routingPolicy: 'honey_first',
    ringUserUids: [],
    ringTimeoutSec: 15,
    failoverCellE164: null,
    tenDlcRegistered: true,
    cnamRegistered: true,
    cnamDisplayName: 'RHIVE ROOFING',
    stirShakenAttested: true,
    stirShakenLevel: 'A',
    voiceIntegrityAttached: true,
    messagingServiceSid: TWILIO_TRUSTHUB_IDS.messagingServiceSid,
    campaignId: TWILIO_TRUSTHUB_IDS.campaignId,
    portingWave: null,
    transferMode: 'native_twilio',
    isLiveTwilio: true
  },
  {
    e164: '+17438876637',
    label: 'Hunni Emergency (Wave 0 Canary)',
    provider: 'porting',
    routingPolicy: 'honey_first',
    ringUserUids: [],
    ringTimeoutSec: 15,
    failoverCellE164: null,
    tenDlcRegistered: false,
    cnamRegistered: false,
    cnamDisplayName: 'RHIVE ROOFING',
    stirShakenAttested: false,
    stirShakenLevel: null,
    voiceIntegrityAttached: false,
    messagingServiceSid: TWILIO_TRUSTHUB_IDS.messagingServiceSid,
    campaignId: TWILIO_TRUSTHUB_IDS.campaignId,
    justCallId: '164045',
    portingWave: 0,
    transferMode: 'twilio_internal_transfer',
    isCanary: true
  },
  {
    e164: '+13149376637',
    label: 'Hunni Intake (Wave 1)',
    provider: 'justcall',
    routingPolicy: 'honey_first',
    ringUserUids: [],
    ringTimeoutSec: 15,
    failoverCellE164: null,
    tenDlcRegistered: false,
    cnamRegistered: false,
    cnamDisplayName: 'RHIVE ROOFING',
    stirShakenAttested: false,
    stirShakenLevel: null,
    voiceIntegrityAttached: false,
    messagingServiceSid: TWILIO_TRUSTHUB_IDS.messagingServiceSid,
    campaignId: TWILIO_TRUSTHUB_IDS.campaignId,
    portingWave: 1,
    transferMode: 'twilio_internal_transfer'
  },
  {
    e164: '+18577676637',
    label: 'RHIVE Marketing / Secondary (Wave 1)',
    provider: 'justcall',
    routingPolicy: 'honey_first',
    ringUserUids: [],
    ringTimeoutSec: 15,
    failoverCellE164: null,
    tenDlcRegistered: false,
    cnamRegistered: false,
    cnamDisplayName: 'RHIVE ROOFING',
    stirShakenAttested: false,
    stirShakenLevel: null,
    voiceIntegrityAttached: false,
    messagingServiceSid: TWILIO_TRUSTHUB_IDS.messagingServiceSid,
    campaignId: TWILIO_TRUSTHUB_IDS.campaignId,
    portingWave: 1,
    transferMode: 'twilio_internal_transfer'
  },
  {
    e164: '+18014491451',
    label: 'Michael Work (Wave 2)',
    provider: 'justcall',
    routingPolicy: 'hybrid_sim_ring',
    ringUserUids: [],
    ringTimeoutSec: 15,
    failoverCellE164: '+18014491451',
    tenDlcRegistered: false,
    cnamRegistered: false,
    cnamDisplayName: 'RHIVE ROOFING',
    stirShakenAttested: false,
    stirShakenLevel: null,
    voiceIntegrityAttached: false,
    messagingServiceSid: TWILIO_TRUSTHUB_IDS.messagingServiceSid,
    campaignId: TWILIO_TRUSTHUB_IDS.campaignId,
    portingWave: 2,
    transferMode: 'twilio_internal_transfer'
  },
  {
    e164: '+18014410024',
    label: 'Kara Work (Wave 2)',
    provider: 'justcall',
    routingPolicy: 'hybrid_sim_ring',
    ringUserUids: [],
    ringTimeoutSec: 15,
    failoverCellE164: '+18014410024',
    tenDlcRegistered: false,
    cnamRegistered: false,
    cnamDisplayName: 'RHIVE ROOFING',
    stirShakenAttested: false,
    stirShakenLevel: null,
    voiceIntegrityAttached: false,
    messagingServiceSid: TWILIO_TRUSTHUB_IDS.messagingServiceSid,
    campaignId: TWILIO_TRUSTHUB_IDS.campaignId,
    portingWave: 2,
    transferMode: 'twilio_internal_transfer'
  },
  {
    e164: '+14354176637',
    label: 'RHIVE Main Office (Wave 3 - Protected)',
    provider: 'justcall',
    routingPolicy: 'honey_first',
    ringUserUids: [],
    ringTimeoutSec: 15,
    failoverCellE164: null,
    tenDlcRegistered: false,
    cnamRegistered: false,
    cnamDisplayName: 'RHIVE ROOFING',
    stirShakenAttested: false,
    stirShakenLevel: null,
    voiceIntegrityAttached: false,
    messagingServiceSid: TWILIO_TRUSTHUB_IDS.messagingServiceSid,
    campaignId: TWILIO_TRUSTHUB_IDS.campaignId,
    portingWave: 3,
    transferMode: 'twilio_internal_transfer',
    isMainLine: true
  }
]);

const RHIVE_DEFAULT_PORTING_WAVES = Object.freeze([
  {
    e164: '+18398676637',
    wave: -1,
    waveName: 'Live Twilio Native',
    label: 'Honey AI Main Line',
    status: 'live',
    transferMode: 'native_twilio',
    losingCarrier: 'none',
    milestones: {
      webhooks_bound: { completed: true },
      tendoc_verified: { completed: true },
      stir_verified: { completed: true },
      cnam_live: { completed: true },
      live_call_passed: { completed: true }
    }
  },
  {
    e164: '+17438876637',
    wave: 0,
    waveName: 'Wave 0 — Canary',
    label: 'Hunni Emergency',
    justCallId: '164045',
    status: 'csr_requested',
    transferMode: 'twilio_internal_transfer',
    losingCarrier: 'JustCall (Twilio Wholesale)',
    milestones: {
      csr_requested: { completed: true }
    }
  },
  {
    e164: '+13149376637',
    wave: 1,
    waveName: 'Wave 1 — Secondary / Intake',
    label: 'Hunni Intake',
    status: 'scheduled',
    transferMode: 'twilio_internal_transfer',
    losingCarrier: 'JustCall (Twilio Wholesale)',
    milestones: {}
  },
  {
    e164: '+18577676637',
    wave: 1,
    waveName: 'Wave 1 — Secondary / Intake',
    label: 'RHIVE Marketing / Secondary',
    status: 'scheduled',
    transferMode: 'twilio_internal_transfer',
    losingCarrier: 'JustCall (Twilio Wholesale)',
    milestones: {}
  },
  {
    e164: '+18014491451',
    wave: 2,
    waveName: 'Wave 2 — Executive Direct Lines',
    label: 'Michael Work',
    status: 'scheduled',
    transferMode: 'twilio_internal_transfer',
    losingCarrier: 'JustCall (Twilio Wholesale)',
    milestones: {}
  },
  {
    e164: '+18014410024',
    wave: 2,
    waveName: 'Wave 2 — Executive Direct Lines',
    label: 'Kara Work',
    status: 'scheduled',
    transferMode: 'twilio_internal_transfer',
    losingCarrier: 'JustCall (Twilio Wholesale)',
    milestones: {}
  },
  {
    e164: '+14354176637',
    wave: 3,
    waveName: 'Wave 3 — Main Office (Protected)',
    label: 'RHIVE Main Office',
    status: 'protected_until_canary_passes',
    transferMode: 'twilio_internal_transfer',
    losingCarrier: 'JustCall (Twilio Wholesale)',
    milestones: {}
  }
]);

function normalizeE164(raw) {
  const str = String(raw || '').trim();
  if (!str) return '';
  if (/^\+[1-9]\d{6,14}$/.test(str)) return str;
  const digits = str.replace(/\D/g, '');
  if (digits.length === 10) return `+1${digits}`;
  if (digits.length === 11 && digits.startsWith('1')) return `+${digits}`;
  return '';
}

function validateNumberPayload(body, isPartial = false) {
  const errors = [];
  const data = {};

  if (!isPartial || body.e164 !== undefined) {
    const e164 = normalizeE164(body.e164);
    if (!e164) errors.push('Valid E.164 phone number (e.g. +18398676637) is required.');
    else data.e164 = e164;
  }

  if (body.label !== undefined) {
    data.label = String(body.label || '').trim().slice(0, 140);
  } else if (!isPartial) {
    data.label = data.e164 || 'RHIVE DID';
  }

  if (body.provider !== undefined || !isPartial) {
    const provider = String(body.provider || 'justcall').trim().toLowerCase();
    if (!VALID_PROVIDERS.includes(provider)) {
      errors.push(`Invalid provider "${provider}". Must be one of: ${VALID_PROVIDERS.join(', ')}.`);
    } else {
      data.provider = provider;
    }
  }

  if (body.routingPolicy !== undefined || !isPartial) {
    const routingPolicy = String(body.routingPolicy || 'honey_first').trim();
    if (!VALID_ROUTING_POLICIES.includes(routingPolicy)) {
      errors.push(`Invalid routingPolicy "${routingPolicy}". Must be one of: ${VALID_ROUTING_POLICIES.join(', ')}.`);
    } else {
      data.routingPolicy = routingPolicy;
    }
  }

  if (body.ringUserUids !== undefined) {
    if (!Array.isArray(body.ringUserUids)) {
      errors.push('ringUserUids must be an array of user UIDs.');
    } else {
      data.ringUserUids = body.ringUserUids.map((u) => String(u || '').trim()).filter(Boolean);
    }
  } else if (!isPartial) {
    data.ringUserUids = [];
  }

  if (body.ringTimeoutSec !== undefined || !isPartial) {
    const timeout = body.ringTimeoutSec !== undefined ? Number(body.ringTimeoutSec) : 15;
    if (!Number.isFinite(timeout) || timeout < 5 || timeout > 60) {
      errors.push('ringTimeoutSec must be a number between 5 and 60.');
    } else {
      data.ringTimeoutSec = Math.round(timeout);
    }
  }

  if (body.failoverCellE164 !== undefined) {
    if (body.failoverCellE164 === null || body.failoverCellE164 === '') {
      data.failoverCellE164 = null;
    } else {
      const normalizedCell = normalizeE164(body.failoverCellE164);
      if (!normalizedCell) errors.push(`Invalid failoverCellE164: "${body.failoverCellE164}"`);
      else data.failoverCellE164 = normalizedCell;
    }
  } else if (!isPartial) {
    data.failoverCellE164 = null;
  }

  // 10DLC / CNAM / STIR-SHAKEN / Voice Integrity compliance flags
  const boolFlags = [
    'tenDlcRegistered',
    'cnamRegistered',
    'stirShakenAttested',
    'voiceIntegrityAttached',
    'brandedCallingAttached',
    'isCanary',
    'isMainLine'
  ];
  for (const flag of boolFlags) {
    if (body[flag] !== undefined) {
      data[flag] = Boolean(body[flag]);
    } else if (!isPartial && ['tenDlcRegistered', 'cnamRegistered', 'stirShakenAttested', 'voiceIntegrityAttached'].includes(flag)) {
      data[flag] = false;
    }
  }

  if (body.cnamDisplayName !== undefined) {
    data.cnamDisplayName = String(body.cnamDisplayName || '').trim().slice(0, 15);
  }
  if (body.stirShakenLevel !== undefined) {
    data.stirShakenLevel = body.stirShakenLevel ? String(body.stirShakenLevel).trim().toUpperCase() : null;
  }
  if (body.messagingServiceSid !== undefined) {
    data.messagingServiceSid = String(body.messagingServiceSid || '').trim();
  }
  if (body.campaignId !== undefined) {
    data.campaignId = String(body.campaignId || '').trim();
  }
  if (body.justCallId !== undefined) {
    data.justCallId = body.justCallId ? String(body.justCallId).trim() : null;
  }
  if (body.portingWave !== undefined) {
    data.portingWave = body.portingWave === null ? null : Number(body.portingWave);
  }
  if (body.transferMode !== undefined) {
    const mode = String(body.transferMode).trim();
    if (!VALID_TRANSFER_MODES.includes(mode)) {
      errors.push(`Invalid transferMode "${mode}".`);
    } else {
      data.transferMode = mode;
    }
  }

  return { errors, data };
}

/**
 * Idempotent seed helper for RHIVE's 7 canonical DIDs and porting wave trackers.
 * Strictly uses `safeUpsert` (User Rule [3] — zero `.set()` calls).
 */
async function seedRhiveNumbers({
  store = defaultFirestoreStore,
  overwriteExisting = false,
  actorUid = 'system',
  actorEmail = 'system'
} = {}) {
  const seededNumbers = [];
  const seededWaves = [];

  for (const num of RHIVE_DEFAULT_NUMBERS) {
    const existing = await store.getDoc('telephony_numbers', num.e164);
    if (!existing || overwriteExisting) {
      const saved = await store.safeUpsert('telephony_numbers', num.e164, { ...num }, { isDeleted: false });
      seededNumbers.push(saved);
    } else {
      seededNumbers.push(existing);
    }
  }

  for (const wave of RHIVE_DEFAULT_PORTING_WAVES) {
    const existing = await store.getDoc('porting_waves', wave.e164);
    if (!existing || overwriteExisting) {
      const saved = await store.safeUpsert(
        'porting_waves',
        wave.e164,
        {
          ...wave,
          trustHub: TWILIO_TRUSTHUB_IDS
        },
        { isDeleted: false }
      );
      seededWaves.push(saved);
    } else {
      seededWaves.push(existing);
    }
  }

  await recordAuditEvent(store, {
    action: 'numbers.seeded',
    actorUid,
    actorEmail,
    actorRole: actorUid === 'system' ? 'system' : 'owner_admin',
    targetCollection: 'telephony_numbers',
    targetId: 'rhive_7_dids',
    summary: `Seeded ${seededNumbers.length} RHIVE telephony_numbers and ${seededWaves.length} porting_waves`,
    metadata: { overwriteExisting, dids: RHIVE_DEFAULT_NUMBERS.map((n) => n.e164) }
  });

  return {
    total: seededNumbers.length,
    numbers: seededNumbers,
    portingWaves: seededWaves
  };
}

function createNumbersRouter(options = {}) {
  const router = express.Router();
  const store = options.store || defaultFirestoreStore;
  const authMiddleware = options.requireAuth || createRequireAuth({
    store,
    ...(options.authOptions || {})
  });
  const onNumberUpdated = typeof options.onNumberUpdated === 'function' ? options.onNumberUpdated : null;

  // --------------------------------------------------------------------------
  // TELEPHONY NUMBERS CRUD (/api/v2/numbers)
  // --------------------------------------------------------------------------
  router.get('/numbers', authMiddleware, async (req, res) => {
    try {
      const assignedOnly = String((req.query && req.query.assignedOnly) || '').toLowerCase() === 'true';
      const userAssigned = Array.isArray(req.user.assignedNumberIds) ? req.user.assignedNumberIds : [];
      const canDialAll = req.user.role === 'owner_admin' || req.user.role === 'office_dispatcher';

      let numbers = await store.listActive('telephony_numbers');
      if (assignedOnly && !canDialAll) {
        numbers = numbers.filter((n) => userAssigned.includes(n.e164));
      }

      numbers = numbers
        .map((n) => ({
          ...n,
          canDial: canDialAll || userAssigned.includes(n.e164)
        }))
        .sort((a, b) => {
          const wa = a.portingWave === null || a.portingWave === undefined ? -1 : Number(a.portingWave);
          const wb = b.portingWave === null || b.portingWave === undefined ? -1 : Number(b.portingWave);
          if (wa !== wb) return wa - wb;
          return String(a.e164 || '').localeCompare(String(b.e164 || ''));
        });

      return res.json({ success: true, count: numbers.length, numbers });
    } catch (err) {
      return res.status(500).json({ success: false, error: err.message });
    }
  });

  router.post('/numbers/seed', authMiddleware, requireRole(['owner_admin']), async (req, res) => {
    try {
      const overwriteExisting = Boolean(req.body && req.body.overwriteExisting);
      const result = await seedRhiveNumbers({
        store,
        overwriteExisting,
        actorUid: req.user.uid,
        actorEmail: req.user.email
      });
      return res.status(201).json({ success: true, ...result });
    } catch (err) {
      return res.status(500).json({ success: false, error: err.message });
    }
  });

  router.get('/numbers/:e164', authMiddleware, async (req, res) => {
    try {
      const e164 = normalizeE164(decodeURIComponent(req.params.e164 || ''));
      if (!e164) {
        return res.status(400).json({ success: false, error: 'Invalid E.164 phone number.' });
      }
      const doc = await store.getDoc('telephony_numbers', e164);
      if (!doc || doc.isDeleted === true) {
        return res.status(404).json({ success: false, error: `Number ${e164} not found.` });
      }
      return res.json({ success: true, number: doc });
    } catch (err) {
      return res.status(500).json({ success: false, error: err.message });
    }
  });

  router.post('/numbers', authMiddleware, requireRole(['owner_admin']), async (req, res) => {
    try {
      const { errors, data } = validateNumberPayload(req.body || {}, false);
      if (errors.length > 0) {
        return res.status(400).json({ success: false, error: errors.join(' '), errors });
      }

      const existing = await store.getDoc('telephony_numbers', data.e164);
      if (existing && existing.isDeleted !== true) {
        return res.status(409).json({
          success: false,
          error: `Telephony number ${data.e164} already exists. Use PATCH to update.`
        });
      }

      const saved = (existing && existing.isDeleted === true)
        ? await store.patchDocument('telephony_numbers', data.e164, {
            ...data,
            isDeleted: false,
            restoredAt: new Date().toISOString(),
            restoredBy: req.user.email,
            updatedByUid: req.user.uid
          })
        : await store.safeUpsert(
            'telephony_numbers',
            data.e164,
            {
              ...data,
              updatedByUid: req.user.uid
            },
            {
              isDeleted: false,
              createdByUid: req.user.uid
            }
          );

      await recordAuditEvent(store, {
        action: 'number.created',
        actorUid: req.user.uid,
        actorEmail: req.user.email,
        actorRole: req.user.role,
        targetCollection: 'telephony_numbers',
        targetId: data.e164,
        summary: `Registered DID ${data.e164} (${data.provider}, ${data.routingPolicy})`,
        metadata: data
      });

      if (onNumberUpdated) {
        try { await onNumberUpdated(data.e164, saved); } catch (_) {}
      }

      return res.status(201).json({ success: true, number: saved });
    } catch (err) {
      return res.status(500).json({ success: false, error: err.message });
    }
  });

  router.patch('/numbers/:e164', authMiddleware, requireRole(['owner_admin']), async (req, res) => {
    try {
      const e164 = normalizeE164(decodeURIComponent(req.params.e164 || ''));
      if (!e164) {
        return res.status(400).json({ success: false, error: 'Invalid E.164 phone number.' });
      }
      const existing = await store.getDoc('telephony_numbers', e164);
      if (!existing || existing.isDeleted === true) {
        return res.status(404).json({ success: false, error: `Number ${e164} not found.` });
      }

      const { errors, data } = validateNumberPayload(req.body || {}, true);
      if (errors.length > 0) {
        return res.status(400).json({ success: false, error: errors.join(' '), errors });
      }
      if (Object.keys(data).length === 0) {
        return res.status(400).json({ success: false, error: 'No valid update fields supplied.' });
      }

      const patch = {
        ...data,
        updatedByUid: req.user.uid
      };
      const updated = await store.patchDocument('telephony_numbers', e164, patch);

      await recordAuditEvent(store, {
        action: 'number.updated',
        actorUid: req.user.uid,
        actorEmail: req.user.email,
        actorRole: req.user.role,
        targetCollection: 'telephony_numbers',
        targetId: e164,
        summary: `Updated DID ${e164}`,
        metadata: { changedKeys: Object.keys(data) }
      });

      if (onNumberUpdated) {
        try { await onNumberUpdated(e164, updated); } catch (_) {}
      }

      return res.json({ success: true, number: updated });
    } catch (err) {
      return res.status(500).json({ success: false, error: err.message });
    }
  });

  router.delete('/numbers/:e164', authMiddleware, requireRole(['owner_admin']), async (req, res) => {
    try {
      const e164 = normalizeE164(decodeURIComponent(req.params.e164 || ''));
      if (!e164) {
        return res.status(400).json({ success: false, error: 'Invalid E.164 phone number.' });
      }
      const existing = await store.getDoc('telephony_numbers', e164);
      if (!existing || existing.isDeleted === true) {
        return res.status(404).json({ success: false, error: `Number ${e164} not found.` });
      }

      const deleted = await store.softDeleteDocument('telephony_numbers', e164, {
        deletedBy: req.user.email,
        reason: String((req.body && req.body.reason) || 'Admin archived DID')
      });

      await recordAuditEvent(store, {
        action: 'number.soft_deleted',
        actorUid: req.user.uid,
        actorEmail: req.user.email,
        actorRole: req.user.role,
        targetCollection: 'telephony_numbers',
        targetId: e164,
        summary: `Soft-deleted DID ${e164}`
      });

      if (onNumberUpdated) {
        try { await onNumberUpdated(e164, null); } catch (_) {}
      }

      return res.json({ success: true, deleted });
    } catch (err) {
      return res.status(500).json({ success: false, error: err.message });
    }
  });

  // --------------------------------------------------------------------------
  // PORTING WAVES READ & UPDATE (/api/v2/porting & /api/v2/porting-waves)
  // --------------------------------------------------------------------------
  router.get(['/porting', '/porting-waves'], authMiddleware, async (req, res) => {
    try {
      const waves = await store.listActive('porting_waves');
      waves.sort((a, b) => {
        const wa = Number(a.wave !== undefined ? a.wave : 99);
        const wb = Number(b.wave !== undefined ? b.wave : 99);
        if (wa !== wb) return wa - wb;
        return String(a.e164 || '').localeCompare(String(b.e164 || ''));
      });
      return res.json({ success: true, count: waves.length, waves });
    } catch (err) {
      return res.status(500).json({ success: false, error: err.message });
    }
  });

  router.get(['/porting/:e164', '/porting-waves/:e164'], authMiddleware, async (req, res) => {
    try {
      const e164 = normalizeE164(decodeURIComponent(req.params.e164 || ''));
      if (!e164) {
        return res.status(400).json({ success: false, error: 'Invalid E.164 phone number.' });
      }
      const wave = await store.getDoc('porting_waves', e164);
      if (!wave || wave.isDeleted === true) {
        return res.status(404).json({ success: false, error: `Porting wave record for ${e164} not found.` });
      }
      return res.json({ success: true, wave });
    } catch (err) {
      return res.status(500).json({ success: false, error: err.message });
    }
  });

  router.patch(['/porting/:e164', '/porting-waves/:e164'], authMiddleware, requireRole(['owner_admin']), async (req, res) => {
    try {
      const e164 = normalizeE164(decodeURIComponent(req.params.e164 || ''));
      if (!e164) {
        return res.status(400).json({ success: false, error: 'Invalid E.164 phone number.' });
      }

      const body = req.body || {};
      const patch = {};

      if (body.status !== undefined) {
        const status = String(body.status).trim();
        if (!VALID_WAVE_STATUSES.includes(status)) {
          return res.status(400).json({
            success: false,
            error: `Invalid porting wave status "${status}".`
          });
        }
        patch.status = status;
      }

      if (body.wave !== undefined) patch.wave = Number(body.wave);
      if (body.waveName !== undefined) patch.waveName = String(body.waveName).trim();
      if (body.transferMode !== undefined) {
        const mode = String(body.transferMode).trim();
        if (!VALID_TRANSFER_MODES.includes(mode)) {
          return res.status(400).json({ success: false, error: `Invalid transferMode "${mode}".` });
        }
        patch.transferMode = mode;
      }
      if (body.losingAccountSid !== undefined) patch.losingAccountSid = String(body.losingAccountSid || '').trim();
      if (body.twilioSupportTicketId !== undefined) patch.twilioSupportTicketId = String(body.twilioSupportTicketId || '').trim();
      if (body.focDate !== undefined) patch.focDate = body.focDate ? String(body.focDate).trim() : null;
      if (body.note !== undefined) patch.note = String(body.note || '').trim().slice(0, 1000);

      const existing = await store.getDoc('porting_waves', e164);
      if (body.milestones && typeof body.milestones === 'object') {
        patch.milestones = {
          ...((existing && existing.milestones) || {}),
          ...body.milestones
        };
      }

      if (Object.keys(patch).length === 0) {
        return res.status(400).json({ success: false, error: 'No valid porting wave fields supplied.' });
      }

      patch.e164 = e164;
      patch.updatedByUid = req.user.uid;

      const updated = existing
        ? await store.patchDocument('porting_waves', e164, patch)
        : await store.safeUpsert('porting_waves', e164, patch, { isDeleted: false });

      await recordAuditEvent(store, {
        action: 'porting_wave.updated',
        actorUid: req.user.uid,
        actorEmail: req.user.email,
        actorRole: req.user.role,
        targetCollection: 'porting_waves',
        targetId: e164,
        summary: `Updated porting wave for ${e164} (${patch.status || 'metadata'})`,
        metadata: { changedKeys: Object.keys(patch) }
      });

      return res.json({ success: true, wave: updated });
    } catch (err) {
      return res.status(500).json({ success: false, error: err.message });
    }
  });

  return router;
}

const defaultRouter = createNumbersRouter();
defaultRouter.createNumbersRouter = createNumbersRouter;
defaultRouter.seedRhiveNumbers = seedRhiveNumbers;
defaultRouter.normalizeE164 = normalizeE164;
defaultRouter.RHIVE_DEFAULT_NUMBERS = RHIVE_DEFAULT_NUMBERS;
defaultRouter.RHIVE_DEFAULT_PORTING_WAVES = RHIVE_DEFAULT_PORTING_WAVES;
defaultRouter.TWILIO_TRUSTHUB_IDS = TWILIO_TRUSTHUB_IDS;
module.exports = defaultRouter;
