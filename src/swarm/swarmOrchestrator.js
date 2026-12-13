/**
 * ============================================================================
 * RHIVE TELEPHONY OS - 24/7 CLOUD SWARM ORCHESTRATOR & MAPE-K ENGINE
 * ============================================================================
 * Firestore distributed-lock state machine (`swarm_jobs`, `swarm_events`,
 * `swarm_policies`, `swarm_proposals`) with:
 *   1. Atomic distributed locks + idempotency keys (zero overlapping Cloud Run ticks)
 *   2. Hard Safety Circuit Breakers:
 *        - MAX_AUTO_FIXES_PER_DAY = 5
 *        - MAX_DRAFT_PRS_PER_DAY = 3
 *        - Daily spend ceiling (default $15/day, configurable in swarm_policies)
 *        - Founder Kill Switch
 *   3. Separation of Powers: Planner agent may NEVER act as Verifier agent
 *   4. Two Operating Modes with Automatic Promotion:
 *        - BUILD_AND_PORTING -> auto-promotes to STEADY_STATE_OPTIMIZATION
 *          once all 6 porting DIDs pass 9/9 porting gates
 *   5. Continuous MAPE-K Self-Healing Optimization Loop integrated with
 *      RHIVE's 18 Must-Invariants (`services/aquaGoldfishLoop.js`) &
 *      `services/decisionsAuditor.js`
 *   6. Strict User Rule [3] Database Governance: ZERO `.set()`, ZERO hard deletes.
 * ============================================================================
 */

const crypto = require('crypto');
let firestoreMod = null;
try {
  firestoreMod = require('../../db/firestore');
} catch (_) {
  firestoreMod = null;
}
const initFirestore = firestoreMod?.initFirestore || (() => null);
const createDocument = firestoreMod?.createDocument || (async () => null);
const patchDocument = firestoreMod?.patchDocument || (async () => null);
const safeUpsert = firestoreMod?.safeUpsert || (async () => null);
const {
  AQUA_MUST_INVARIANTS,
  evaluateTrajectoryAgainst13Invariants,
  buildDailyAquaExecutiveBrief
} = require('../../services/aquaGoldfishLoop');
const {
  OMNI_SWARM_SPACE,
  MICHAEL_USER_MENTION,
  BLAST_RADIUS_TIERS,
  evaluateBlastRadiusPolicy,
  buildApprovalCardV2,
  postToOmniSwarm
} = require('./omniChatWebhook');

// ============================================================================
// CONSTANTS & SAFETY CIRCUIT BREAKERS
// ============================================================================

const MAX_AUTO_FIXES_PER_DAY = 5;
const MAX_DRAFT_PRS_PER_DAY = 3;
const DEFAULT_DAILY_SPEND_CEILING_USD = Number(process.env.SWARM_DAILY_SPEND_CEILING_USD || 15.0);

const OPERATING_MODES = Object.freeze({
  BUILD_AND_PORTING: 'BUILD_AND_PORTING',
  STEADY_STATE_OPTIMIZATION: 'STEADY_STATE_OPTIMIZATION'
});

const PORTING_TARGET_DIDS = Object.freeze([
  '+17438876637', // Wave 0 Canary (Hunni Emergency)
  '+13149376637', // Wave 1
  '+18577676637', // Wave 1
  '+18014491451', // Wave 2 (Michael)
  '+18014410024', // Wave 2 (Kara)
  '+14354176637'  // Wave 3 (Main Office Protected)
]);

const REQUIRED_PORTING_GATES = Object.freeze([
  'csr_requested',
  'csr_received',
  'twilio_submitted',
  'foc_completed',
  'webhooks_bound',
  'tendoc_verified',
  'stir_verified',
  'cnam_live',
  'live_call_passed'
]);

const DEFAULT_LOCK_TTL_MS = 4 * 60 * 1000; // 4 minutes (< 5-min Cloud Scheduler tick)

function getUtcDateKey(date = new Date()) {
  return date.toISOString().slice(0, 10);
}

// ============================================================================
// IN-MEMORY STORE FALLBACK (FOR UNIT TESTS & LOCAL OFFLINE MODE)
// Strictly honors User Rule [3]: exposes create/update/safeUpsert, NO .set()/.delete()
// ============================================================================

function createInMemorySwarmStore() {
  const collections = {
    swarm_jobs: new Map(),
    swarm_events: new Map(),
    swarm_policies: new Map(),
    swarm_proposals: new Map(),
    porting_waves: new Map(),
    telephony_numbers: new Map(),
    cost_guard_snapshots: new Map(),
    tech_radar_seen: new Map(),
    tech_radar_model_benchmarks: new Map(),
    telephony_rules: new Map()
  };

  function col(name) {
    if (!collections[name]) collections[name] = new Map();
    return collections[name];
  }

  return {
    isInMemory: true,
    collections,

    async getDoc(collectionName, docId) {
      const rec = col(collectionName).get(String(docId));
      if (!rec || rec.isDeleted === true) return null;
      return JSON.parse(JSON.stringify(rec));
    },

    async listActive(collectionName) {
      const out = [];
      for (const rec of col(collectionName).values()) {
        if (rec && rec.isDeleted !== true) {
          out.push(JSON.parse(JSON.stringify(rec)));
        }
      }
      return out;
    },

    async createDoc(collectionName, docId, data) {
      const map = col(collectionName);
      const key = String(docId);
      if (map.has(key)) {
        const err = new Error(`Document ${collectionName}/${key} already exists`);
        err.code = 6;
        throw err;
      }
      const now = new Date().toISOString();
      const doc = {
        ...data,
        id: key,
        isDeleted: false,
        createdAt: data.createdAt || now,
        updatedAt: now
      };
      map.set(key, JSON.parse(JSON.stringify(doc)));
      return doc;
    },

    async updateDoc(collectionName, docId, patch) {
      const map = col(collectionName);
      const key = String(docId);
      const existing = map.get(key);
      if (!existing) {
        const err = new Error(`Document ${collectionName}/${key} not found`);
        err.code = 5;
        throw err;
      }
      const now = new Date().toISOString();
      const updated = {
        ...existing,
        ...patch,
        updatedAt: now
      };
      map.set(key, JSON.parse(JSON.stringify(updated)));
      return updated;
    },

    async safeUpsertDoc(collectionName, docId, patch, defaults = {}) {
      const map = col(collectionName);
      const key = String(docId);
      if (map.has(key)) {
        return await this.updateDoc(collectionName, key, {
          ...patch,
          isDeleted: map.get(key).isDeleted === true ? true : false
        });
      }
      return await this.createDoc(collectionName, key, { ...defaults, ...patch });
    },

    async acquireLockAtomic({ lockKey, ownerId, jobType, idempotencyKey, ttlMs, nowMs }) {
      const map = col('swarm_jobs');
      const existing = map.get(lockKey);
      const nowIso = new Date(nowMs).toISOString();
      const leaseExpiresAt = new Date(nowMs + ttlMs).toISOString();

      if (existing) {
        if (idempotencyKey && existing.lastCompletedIdempotencyKey === idempotencyKey) {
          return {
            acquired: false,
            reason: 'ALREADY_COMPLETED',
            lockKey,
            idempotencyKey
          };
        }
        const existingExp = new Date(existing.leaseExpiresAt || 0).getTime();
        if (existing.status === 'running' && existingExp > nowMs) {
          return {
            acquired: false,
            reason: 'LOCK_HELD',
            lockKey,
            holder: existing.ownerId,
            leaseExpiresAt: existing.leaseExpiresAt
          };
        }
        const updated = {
          ...existing,
          ownerId,
          jobType,
          status: 'running',
          idempotencyKey: idempotencyKey || null,
          acquiredAt: nowIso,
          leaseExpiresAt,
          reclaimedExpiredLock: existing.status === 'running',
          updatedAt: nowIso,
          isDeleted: false
        };
        map.set(lockKey, updated);
        return { acquired: true, lock: JSON.parse(JSON.stringify(updated)) };
      }

      const created = {
        id: lockKey,
        lockKey,
        ownerId,
        jobType,
        status: 'running',
        idempotencyKey: idempotencyKey || null,
        lastCompletedIdempotencyKey: null,
        acquiredAt: nowIso,
        leaseExpiresAt,
        createdAt: nowIso,
        updatedAt: nowIso,
        isDeleted: false
      };
      map.set(lockKey, created);
      return { acquired: true, lock: JSON.parse(JSON.stringify(created)) };
    },

    async releaseLockAtomic({ lockKey, ownerId, status, resultSummary, error, nowMs }) {
      const map = col('swarm_jobs');
      const existing = map.get(lockKey);
      if (!existing) return { released: false, reason: 'NOT_FOUND' };
      if (existing.ownerId !== ownerId) {
        return { released: false, reason: 'OWNER_MISMATCH', holder: existing.ownerId };
      }
      const nowIso = new Date(nowMs).toISOString();
      const updated = {
        ...existing,
        status,
        completedAt: nowIso,
        leaseExpiresAt: nowIso,
        resultSummary: resultSummary || null,
        lastError: error || null,
        lastCompletedIdempotencyKey:
          status === 'completed' && existing.idempotencyKey
            ? existing.idempotencyKey
            : existing.lastCompletedIdempotencyKey || null,
        updatedAt: nowIso
      };
      map.set(lockKey, updated);
      return { released: true, lock: JSON.parse(JSON.stringify(updated)) };
    },

    async decideProposalAtomic({ proposalId, decision, nextStatus, decidedBy, decidedAt }) {
      const map = col('swarm_proposals');
      const existing = map.get(String(proposalId));
      if (!existing || existing.isDeleted === true) {
        return { ok: false, code: 'NOT_FOUND', error: `Proposal ${proposalId} not found.` };
      }
      if (existing.status !== 'pending') {
        return {
          ok: false,
          code: 'ALREADY_DECIDED',
          proposal: JSON.parse(JSON.stringify(existing)),
          error: `Proposal ${proposalId} already decided (${existing.status}).`
        };
      }
      const updated = {
        ...existing,
        status: nextStatus,
        decision,
        decidedBy,
        decidedAt,
        updatedAt: decidedAt
      };
      map.set(String(proposalId), updated);
      return { ok: true, code: 'DECIDED', proposal: JSON.parse(JSON.stringify(updated)) };
    },

    async appendEvent(record) {
      return await this.createDoc('swarm_events', record.id, record);
    }
  };
}

// ============================================================================
// FIRESTORE BACKED STORE ADAPTER (STRICT USER RULE [3]: ZERO .set() / .delete())
// ============================================================================

function createFirestoreSwarmStore() {
  return {
    isInMemory: false,

    async getDoc(collectionName, docId) {
      const db = initFirestore();
      if (!db || !docId) return null;
      const snap = await db.collection(collectionName).doc(String(docId)).get();
      if (!snap.exists || snap.data()?.isDeleted === true) return null;
      return { id: snap.id, ...snap.data() };
    },

    async listActive(collectionName, limit = 100) {
      const db = initFirestore();
      if (!db) return [];
      const snap = await db
        .collection(collectionName)
        .where('isDeleted', '==', false)
        .limit(limit)
        .get();
      const out = [];
      snap.forEach((doc) => out.push({ id: doc.id, ...doc.data() }));
      return out;
    },

    async createDoc(collectionName, docId, data) {
      return await createDocument(collectionName, docId, data);
    },

    async updateDoc(collectionName, docId, patch) {
      return await patchDocument(collectionName, docId, patch);
    },

    async safeUpsertDoc(collectionName, docId, patch, defaults = {}) {
      return await safeUpsert(collectionName, docId, patch, defaults);
    },

    async acquireLockAtomic({ lockKey, ownerId, jobType, idempotencyKey, ttlMs, nowMs }) {
      const db = initFirestore();
      if (!db) {
        return { acquired: false, reason: 'FIRESTORE_UNAVAILABLE', lockKey };
      }
      const docRef = db.collection('swarm_jobs').doc(String(lockKey));
      const nowIso = new Date(nowMs).toISOString();
      const leaseExpiresAt = new Date(nowMs + ttlMs).toISOString();

      return await db.runTransaction(async (tx) => {
        const snap = await tx.get(docRef);
        if (snap.exists) {
          const existing = snap.data() || {};
          if (idempotencyKey && existing.lastCompletedIdempotencyKey === idempotencyKey) {
            return { acquired: false, reason: 'ALREADY_COMPLETED', lockKey, idempotencyKey };
          }
          const existingExp = new Date(existing.leaseExpiresAt || 0).getTime();
          if (existing.status === 'running' && existingExp > nowMs) {
            return {
              acquired: false,
              reason: 'LOCK_HELD',
              lockKey,
              holder: existing.ownerId,
              leaseExpiresAt: existing.leaseExpiresAt
            };
          }
          const patch = {
            ownerId,
            jobType,
            status: 'running',
            idempotencyKey: idempotencyKey || null,
            acquiredAt: nowIso,
            leaseExpiresAt,
            reclaimedExpiredLock: existing.status === 'running',
            updatedAt: nowIso,
            isDeleted: false
          };
          tx.update(docRef, patch);
          return { acquired: true, lock: { ...existing, ...patch } };
        }

        const created = {
          id: String(lockKey),
          lockKey: String(lockKey),
          ownerId,
          jobType,
          status: 'running',
          idempotencyKey: idempotencyKey || null,
          lastCompletedIdempotencyKey: null,
          acquiredAt: nowIso,
          leaseExpiresAt,
          createdAt: nowIso,
          updatedAt: nowIso,
          isDeleted: false
        };
        tx.create(docRef, created);
        return { acquired: true, lock: created };
      });
    },

    async releaseLockAtomic({ lockKey, ownerId, status, resultSummary, error, nowMs }) {
      const db = initFirestore();
      if (!db) return { released: false, reason: 'FIRESTORE_UNAVAILABLE' };
      const docRef = db.collection('swarm_jobs').doc(String(lockKey));
      const nowIso = new Date(nowMs).toISOString();

      return await db.runTransaction(async (tx) => {
        const snap = await tx.get(docRef);
        if (!snap.exists) return { released: false, reason: 'NOT_FOUND' };
        const existing = snap.data() || {};
        if (existing.ownerId !== ownerId) {
          return { released: false, reason: 'OWNER_MISMATCH', holder: existing.ownerId };
        }
        const patch = {
          status,
          completedAt: nowIso,
          leaseExpiresAt: nowIso,
          resultSummary: resultSummary || null,
          lastError: error || null,
          lastCompletedIdempotencyKey:
            status === 'completed' && existing.idempotencyKey
              ? existing.idempotencyKey
              : existing.lastCompletedIdempotencyKey || null,
          updatedAt: nowIso
        };
        tx.update(docRef, patch);
        return { released: true, lock: { ...existing, ...patch } };
      });
    },

    async appendEvent(record) {
      return await createDocument('swarm_events', record.id, record);
    }
  };
}

// ============================================================================
// SEPARATION OF POWERS ENFORCER
// ============================================================================

function enforceSeparationOfPowers({ plannerAgent, verifierAgent }) {
  const planner = String(plannerAgent || '').trim();
  const verifier = String(verifierAgent || '').trim();
  if (!planner || !verifier) {
    return {
      allowed: false,
      reason: 'SEPARATION_OF_POWERS_MISSING_ACTOR',
      detail: 'Both plannerAgent and verifierAgent are mandatory.'
    };
  }
  const pNorm = planner.toLowerCase().replace(/[^a-z0-9]/g, '');
  const vNorm = verifier.toLowerCase().replace(/[^a-z0-9]/g, '');
  if (pNorm === vNorm || pNorm.startsWith(vNorm) || vNorm.startsWith(pNorm)) {
    return {
      allowed: false,
      reason: 'SEPARATION_OF_POWERS_VIOLATION',
      detail: `Planner "${planner}" cannot verify its own change ("${verifier}").`
    };
  }
  return {
    allowed: true,
    plannerAgent: planner,
    verifierAgent: verifier
  };
}

// ============================================================================
// SWARM ORCHESTRATOR FACTORY
// ============================================================================

function createSwarmOrchestrator({
  store = null,
  chatDispatcher = postToOmniSwarm,
  nowFn = () => Date.now(),
  aiClient = null,
  workflowResumers = {}
} = {}) {
  const resolvedStore = store || (initFirestore() ? createFirestoreSwarmStore() : createInMemorySwarmStore());
  const resumers = { ...workflowResumers };

  async function logEvent({ eventType, agent = 'SwarmOrchestrator', tier = null, mode = null, proposalId = null, details = {} }) {
    const ts = new Date(nowFn()).toISOString();
    const id = `evt_${nowFn()}_${crypto.randomBytes(3).toString('hex')}`;
    const record = {
      id,
      eventType,
      agent,
      tier,
      mode,
      proposalId,
      details,
      timestamp: ts,
      isDeleted: false
    };
    try {
      await resolvedStore.appendEvent(record);
    } catch (err) {
      console.warn('[SwarmOrchestrator.logEvent warning]', err.message);
    }
    return record;
  }

  async function getGlobalPolicy() {
    const existing = await resolvedStore.getDoc('swarm_policies', 'global_policy');
    if (existing) return existing;
    const defaults = {
      id: 'global_policy',
      mode: OPERATING_MODES.BUILD_AND_PORTING,
      killSwitch: false,
      maxAutoFixesPerDay: MAX_AUTO_FIXES_PER_DAY,
      maxDraftPrsPerDay: MAX_DRAFT_PRS_PER_DAY,
      dailySpendCeilingUsd: DEFAULT_DAILY_SPEND_CEILING_USD,
      promotedAt: null,
      isDeleted: false
    };
    await resolvedStore.safeUpsertDoc('swarm_policies', 'global_policy', defaults);
    return defaults;
  }

  async function getDailyCounters(dateKey = getUtcDateKey(new Date(nowFn()))) {
    const docId = `daily_${dateKey}`;
    const existing = await resolvedStore.getDoc('swarm_policies', docId);
    if (existing) return existing;
    const defaults = {
      id: docId,
      dateKey,
      autoFixesToday: 0,
      draftPrsToday: 0,
      spendUsdToday: 0,
      isDeleted: false
    };
    await resolvedStore.safeUpsertDoc('swarm_policies', docId, defaults);
    return defaults;
  }

  async function setKillSwitch(enabled, actor = 'michael@rhiveconstruction.com') {
    const policy = await getGlobalPolicy();
    const updated = await resolvedStore.safeUpsertDoc('swarm_policies', 'global_policy', {
      ...policy,
      killSwitch: Boolean(enabled),
      killSwitchUpdatedBy: actor,
      killSwitchUpdatedAt: new Date(nowFn()).toISOString()
    });
    await logEvent({
      eventType: enabled ? 'KILL_SWITCH_ENABLED' : 'KILL_SWITCH_DISABLED',
      agent: 'SwarmOrchestrator',
      mode: updated.mode,
      details: { actor, enabled: Boolean(enabled) }
    });
    return updated;
  }

  // --------------------------------------------------------------------------
  // 1. DISTRIBUTED LOCK STATE MACHINE
  // --------------------------------------------------------------------------

  async function acquireLock(lockKey, { ownerId, jobType = lockKey, idempotencyKey = null, ttlMs = DEFAULT_LOCK_TTL_MS } = {}) {
    const resolvedOwner = ownerId || `worker_${process.pid}_${crypto.randomBytes(4).toString('hex')}`;
    const res = await resolvedStore.acquireLockAtomic({
      lockKey,
      ownerId: resolvedOwner,
      jobType,
      idempotencyKey,
      ttlMs,
      nowMs: nowFn()
    });
    return { ...res, ownerId: resolvedOwner };
  }

  async function releaseLock(lockKey, ownerId, { status = 'completed', resultSummary = null, error = null } = {}) {
    return await resolvedStore.releaseLockAtomic({
      lockKey,
      ownerId,
      status,
      resultSummary,
      error,
      nowMs: nowFn()
    });
  }

  async function runWithDistributedLock(lockKey, options, workFn) {
    const opts = typeof options === 'function' ? {} : (options || {});
    const fn = typeof options === 'function' ? options : workFn;
    const lockRes = await acquireLock(lockKey, opts);
    if (!lockRes.acquired) {
      return {
        executed: false,
        skipped: true,
        reason: lockRes.reason,
        lockKey,
        holder: lockRes.holder || null
      };
    }

    try {
      const result = await fn({ ownerId: lockRes.ownerId, lock: lockRes.lock });
      await releaseLock(lockKey, lockRes.ownerId, {
        status: 'completed',
        resultSummary: result && typeof result === 'object' ? (result.summary || 'ok') : 'ok'
      });
      return { executed: true, skipped: false, lockKey, result };
    } catch (err) {
      await releaseLock(lockKey, lockRes.ownerId, {
        status: 'failed',
        error: err.message
      });
      await logEvent({
        eventType: 'JOB_FAILED',
        agent: opts.jobType || lockKey,
        details: { lockKey, error: err.message }
      });
      throw err;
    }
  }

  // --------------------------------------------------------------------------
  // 2. HARD SAFETY CIRCUIT BREAKERS
  // --------------------------------------------------------------------------

  async function checkCircuitBreaker({ kind = 'auto_fix', estimatedSpendUsd = 0 } = {}) {
    const policy = await getGlobalPolicy();
    const counters = await getDailyCounters();

    if (policy.killSwitch) {
      return {
        allowed: false,
        reason: 'CIRCUIT_BREAKER_KILL_SWITCH',
        counters,
        policy
      };
    }

    const maxAuto = Number(policy.maxAutoFixesPerDay ?? MAX_AUTO_FIXES_PER_DAY);
    const maxPrs = Number(policy.maxDraftPrsPerDay ?? MAX_DRAFT_PRS_PER_DAY);
    const spendCeiling = Number(policy.dailySpendCeilingUsd ?? DEFAULT_DAILY_SPEND_CEILING_USD);

    if (kind === 'auto_fix' && Number(counters.autoFixesToday || 0) >= maxAuto) {
      return {
        allowed: false,
        reason: 'CIRCUIT_BREAKER_AUTO_FIX_LIMIT',
        limit: maxAuto,
        current: counters.autoFixesToday,
        counters
      };
    }

    if (kind === 'draft_pr' && Number(counters.draftPrsToday || 0) >= maxPrs) {
      return {
        allowed: false,
        reason: 'CIRCUIT_BREAKER_DRAFT_PR_LIMIT',
        limit: maxPrs,
        current: counters.draftPrsToday,
        counters
      };
    }

    const projectedSpend = Number(counters.spendUsdToday || 0) + Number(estimatedSpendUsd || 0);
    if (projectedSpend > spendCeiling) {
      return {
        allowed: false,
        reason: 'CIRCUIT_BREAKER_SPEND_CEILING',
        limit: spendCeiling,
        projectedSpendUsd: Math.round(projectedSpend * 100) / 100,
        counters
      };
    }

    return { allowed: true, counters, policy };
  }

  async function recordCircuitBreakerUsage({ kind = 'auto_fix', spendUsd = 0 } = {}) {
    const counters = await getDailyCounters();
    const next = {
      autoFixesToday: Number(counters.autoFixesToday || 0) + (kind === 'auto_fix' ? 1 : 0),
      draftPrsToday: Number(counters.draftPrsToday || 0) + (kind === 'draft_pr' ? 1 : 0),
      spendUsdToday: Math.round((Number(counters.spendUsdToday || 0) + Number(spendUsd || 0)) * 10000) / 10000
    };
    return await resolvedStore.safeUpsertDoc('swarm_policies', counters.id, next);
  }

  // --------------------------------------------------------------------------
  // 3. OPERATING MODE PROMOTION (BUILD_AND_PORTING -> STEADY_STATE_OPTIMIZATION)
  // --------------------------------------------------------------------------

  async function evaluateOperatingModePromotion({ notifyChat = true } = {}) {
    const policy = await getGlobalPolicy();
    const waves = await resolvedStore.listActive('porting_waves');
    const waveMap = new Map(waves.map((w) => [w.e164 || w.id, w]));

    const didProgress = PORTING_TARGET_DIDS.map((e164) => {
      const doc = waveMap.get(e164);
      const milestones = doc?.milestones || {};
      const passedGates = REQUIRED_PORTING_GATES.filter((g) => Boolean(milestones[g]));
      return {
        e164,
        passedCount: passedGates.length,
        totalGates: REQUIRED_PORTING_GATES.length,
        complete: passedGates.length === REQUIRED_PORTING_GATES.length
      };
    });

    const completedDids = didProgress.filter((d) => d.complete).length;
    const allSixComplete = completedDids === PORTING_TARGET_DIDS.length;

    if (allSixComplete && policy.mode !== OPERATING_MODES.STEADY_STATE_OPTIMIZATION) {
      const promotedAt = new Date(nowFn()).toISOString();
      await resolvedStore.safeUpsertDoc('swarm_policies', 'global_policy', {
        mode: OPERATING_MODES.STEADY_STATE_OPTIMIZATION,
        promotedAt,
        allSixDidsVerified: true
      });
      await logEvent({
        eventType: 'OPERATING_MODE_PROMOTED',
        agent: 'SwarmOrchestrator',
        mode: OPERATING_MODES.STEADY_STATE_OPTIMIZATION,
        details: {
          fromMode: policy.mode,
          toMode: OPERATING_MODES.STEADY_STATE_OPTIMIZATION,
          completedDids,
          totalTargetDids: PORTING_TARGET_DIDS.length
        }
      });

      if (notifyChat && typeof chatDispatcher === 'function') {
        await chatDispatcher({
          targetSpace: OMNI_SWARM_SPACE,
          text:
            `🚀 *RHIVE OMNI-SWARM PROMOTED TO STEADY_STATE_OPTIMIZATION* ${MICHAEL_USER_MENTION}\n` +
            `All ${PORTING_TARGET_DIDS.length}/6 porting DIDs passed 9/9 Carrier Shield & live call gates! ` +
            `Swarm has transitioned from \`BUILD_AND_PORTING\` → \`STEADY_STATE_OPTIMIZATION\`.`
        });
      }

      return {
        promoted: true,
        mode: OPERATING_MODES.STEADY_STATE_OPTIMIZATION,
        completedDids,
        totalTargetDids: PORTING_TARGET_DIDS.length,
        didProgress
      };
    }

    return {
      promoted: false,
      mode: policy.mode,
      completedDids,
      totalTargetDids: PORTING_TARGET_DIDS.length,
      didProgress
    };
  }

  // --------------------------------------------------------------------------
  // 4. PROPOSAL GOVERNANCE SUBMISSION & WORKFLOW RESUMPTION
  // --------------------------------------------------------------------------

  async function submitGovernedProposal(proposalInput = {}, { autoExecutor = null } = {}) {
    const policy = await getGlobalPolicy();
    const sop = enforceSeparationOfPowers({
      plannerAgent: proposalInput.plannerAgent,
      verifierAgent: proposalInput.verifierAgent
    });

    if (!sop.allowed) {
      await logEvent({
        eventType: 'SEPARATION_OF_POWERS_BLOCKED',
        agent: 'SwarmOrchestrator',
        mode: policy.mode,
        details: {
          plannerAgent: proposalInput.plannerAgent,
          verifierAgent: proposalInput.verifierAgent,
          reason: sop.reason,
          detail: sop.detail
        }
      });
      return {
        accepted: false,
        blocked: true,
        reason: sop.reason,
        detail: sop.detail
      };
    }

    // Defense-in-depth Pre-Production Debug Gate lock for `model_upgrade` proposals:
    // A model upgrade may NEVER reach live production or emit a promotion Card v2
    // if its sandbox benchmark / debug gate did not pass 100% (`readyForLivePromotion === true`).
    if (
      String(proposalInput.category || '').trim().toLowerCase() === 'model_upgrade' &&
      proposalInput.debugGateResult &&
      proposalInput.debugGateResult.readyForLivePromotion !== true
    ) {
      const reasons = Array.isArray(proposalInput.debugGateResult.failureReasons)
        ? proposalInput.debugGateResult.failureReasons
        : ['Pre-production debug gate did not pass 100%.'];
      await logEvent({
        eventType: 'MODEL_UPGRADE_BLOCKED_IN_DEBUG_GATE',
        agent: proposalInput.plannerAgent || 'TechRadarModelDiscovery',
        tier: BLAST_RADIUS_TIERS.TIER_2,
        mode: policy.mode,
        details: {
          candidateModel: proposalInput.debugGateResult.candidateModel || proposalInput.candidateModel || null,
          targetRole: proposalInput.debugGateResult.targetRole || proposalInput.targetRole || null,
          status: proposalInput.debugGateResult.status || 'BLOCKED_IN_DEBUG_GATE',
          failureReasons: reasons
        }
      });
      return {
        accepted: false,
        blocked: true,
        reason: 'MODEL_UPGRADE_DEBUG_GATE_FAILED',
        status: 'BLOCKED_IN_DEBUG_GATE',
        failureReasons: reasons
      };
    }

    const blast = evaluateBlastRadiusPolicy(proposalInput);
    const proposalId =
      proposalInput.id || `prop_${nowFn()}_${crypto.randomBytes(3).toString('hex')}`;

    const proposalDoc = {
      id: proposalId,
      title: proposalInput.title || `Swarm Proposal (${proposalInput.category})`,
      summary: proposalInput.summary || '',
      category: proposalInput.category || 'unknown',
      blastRadiusTier: blast.tier,
      policyReason: blast.reason,
      plannerAgent: proposalInput.plannerAgent,
      verifierAgent: proposalInput.verifierAgent,
      workflowType: proposalInput.workflowType || proposalInput.category || 'generic',
      recommendedAction: proposalInput.recommendedAction || '',
      impactScore: proposalInput.impactScore ?? null,
      sourceUrl: proposalInput.sourceUrl || null,
      draftPrPayload: proposalInput.draftPrPayload || null,
      draftPrUrl: proposalInput.draftPrUrl || null,
      passKResult: proposalInput.passKResult || null,
      payload: proposalInput.payload || {},
      status: blast.autoExecute ? 'auto_executing' : 'pending',
      isDeleted: false
    };

    // Tier 0 or Tier 1 (verified 18/18 pass^k) -> Check Circuit Breaker before auto-executing
    if (blast.autoExecute) {
      const cb = await checkCircuitBreaker({
        kind: 'auto_fix',
        estimatedSpendUsd: Number(proposalInput.estimatedSpendUsd || 0)
      });
      if (!cb.allowed) {
        proposalDoc.status = 'blocked_circuit_breaker';
        proposalDoc.circuitBreakerReason = cb.reason;
        await resolvedStore.safeUpsertDoc('swarm_proposals', proposalId, proposalDoc);
        await logEvent({
          eventType: 'CIRCUIT_BREAKER_TRIPPED',
          agent: proposalInput.plannerAgent,
          tier: blast.tier,
          mode: policy.mode,
          proposalId,
          details: cb
        });
        return {
          accepted: false,
          blocked: true,
          reason: cb.reason,
          tier: blast.tier,
          proposalId
        };
      }

      await resolvedStore.safeUpsertDoc('swarm_proposals', proposalId, proposalDoc);
      await recordCircuitBreakerUsage({
        kind: 'auto_fix',
        spendUsd: Number(proposalInput.estimatedSpendUsd || 0)
      });

      let execResult = { executed: true, canaryPct: blast.canaryPct };
      if (typeof autoExecutor === 'function') {
        execResult = await autoExecutor(proposalDoc, blast);
      }

      const finalStatus =
        blast.tier === BLAST_RADIUS_TIERS.TIER_1 ? 'canary_10pct_active' : 'auto_executed';
      await resolvedStore.updateDoc('swarm_proposals', proposalId, {
        status: finalStatus,
        executionResult: execResult
      });
      await logEvent({
        eventType:
          blast.tier === BLAST_RADIUS_TIERS.TIER_1 ? 'TIER_1_CANARY_STARTED' : 'TIER_0_AUTO_HEALED',
        agent: proposalInput.plannerAgent,
        tier: blast.tier,
        mode: policy.mode,
        proposalId,
        details: { canaryPct: blast.canaryPct, verifierAgent: proposalInput.verifierAgent, execResult }
      });

      return {
        accepted: true,
        autoExecuted: true,
        tier: blast.tier,
        canaryPct: blast.canaryPct,
        proposalId,
        status: finalStatus,
        execResult
      };
    }

    // Tier 2 -> Persist pending proposal and dispatch Interactive Card v2 to OmniSwarm Command Center
    await resolvedStore.safeUpsertDoc('swarm_proposals', proposalId, proposalDoc);
    const cardV2 = buildApprovalCardV2(proposalDoc);
    const chatRes =
      typeof chatDispatcher === 'function'
        ? await chatDispatcher({
            targetSpace: OMNI_SWARM_SPACE,
            text: `🔔 *OmniSwarm Tier-2 Verification Required* ${MICHAEL_USER_MENTION} — \`${proposalDoc.title}\``,
            cardsV2: [cardV2]
          })
        : { dispatched: false };

    await logEvent({
      eventType: 'TIER_2_APPROVAL_REQUESTED',
      agent: proposalInput.plannerAgent,
      tier: BLAST_RADIUS_TIERS.TIER_2,
      mode: policy.mode,
      proposalId,
      details: {
        category: proposalDoc.category,
        targetSpace: OMNI_SWARM_SPACE,
        dispatched: Boolean(chatRes?.dispatched)
      }
    });

    return {
      accepted: true,
      autoExecuted: false,
      requiresApproval: true,
      tier: BLAST_RADIUS_TIERS.TIER_2,
      targetSpace: OMNI_SWARM_SPACE,
      proposalId,
      status: 'pending',
      cardV2,
      chatDispatch: chatRes
    };
  }

  function registerWorkflowResumer(workflowType, handlerFn) {
    resumers[workflowType] = handlerFn;
  }

  async function resumeProposal(proposalId, decision, decidedBy, proposalSnapshot = null) {
    const proposal = proposalSnapshot || (await resolvedStore.getDoc('swarm_proposals', proposalId));
    if (!proposal) {
      return { status: 'not_found', summary: `Proposal ${proposalId} not found.` };
    }

    if (decision === 'REJECT') {
      await logEvent({
        eventType: 'WORKFLOW_REJECTED',
        agent: 'SwarmOrchestrator',
        tier: proposal.blastRadiusTier,
        proposalId,
        details: { decidedBy, workflowType: proposal.workflowType }
      });
      return {
        status: 'rejected',
        summary: `Proposal ${proposalId} rejected by ${decidedBy}; zero changes applied.`
      };
    }

    const canaryPct = decision === 'CANARY_10PCT' ? 10 : 100;
    const resumer = resumers[proposal.workflowType] || resumers.default;
    let outcome = {
      status: decision === 'CANARY_10PCT' ? 'canary_10pct_deployed' : 'deployed',
      canaryPct,
      summary: `Executed ${proposal.workflowType} at ${canaryPct}% traffic per ${decidedBy}.`
    };

    if (typeof resumer === 'function') {
      const customRes = await resumer({ proposal, decision, decidedBy, canaryPct, store: resolvedStore });
      outcome = { ...outcome, ...(customRes || {}) };
    }

    await resolvedStore.updateDoc('swarm_proposals', proposalId, {
      resumedAt: new Date(nowFn()).toISOString(),
      resumeOutcome: outcome
    });

    await logEvent({
      eventType: 'WORKFLOW_RESUMED',
      agent: 'SwarmOrchestrator',
      tier: proposal.blastRadiusTier,
      proposalId,
      details: { decision, decidedBy, canaryPct, outcome }
    });

    return outcome;
  }

  // --------------------------------------------------------------------------
  // 5. CONTINUOUS MAPE-K SELF-HEALING OPTIMIZATION LOOP
  // --------------------------------------------------------------------------

  async function runMapekCycle({
    recentCallTrajectories = [],
    aquaTelemetryState = {},
    idempotencyKey = null
  } = {}) {
    const cycleKey = idempotencyKey || `mapek_${getUtcDateKey(new Date(nowFn()))}`;
    return await runWithDistributedLock(
      'mapek-optimize',
      { jobType: 'MapekSelfHealingLoop', idempotencyKey: cycleKey },
      async () => {
        // MONITOR & ANALYZE: Evaluate trajectories against RHIVE's 18 Must-Invariants
        const insights = [];
        for (const traj of recentCallTrajectories) {
          const evalRes = await evaluateTrajectoryAgainst13Invariants({
            aiClient,
            ...traj
          });
          insights.push(evalRes);
        }

        const brief = await buildDailyAquaExecutiveBrief({
          aiClient,
          recentInsights: insights,
          aquaTelemetryState
        });

        // Evaluate operating mode promotion (6/6 DIDs x 9/9 gates)
        const modeEval = await evaluateOperatingModePromotion({ notifyChat: true });

        // PLAN & EXECUTE: If drift constellations exist, propose prompt tuning via Tier-2 Gate
        const proposalsCreated = [];
        if (brief.constellations.length > 0) {
          const topCluster = brief.constellations[0];
          const propRes = await submitGovernedProposal({
            title: `Honey 18-Invariant Drift Fix: ${topCluster.cluster} (${topCluster.invariantId})`,
            summary: `${topCluster.count} Goldfish-verified violations detected on ${topCluster.invariantId} @ ${topCluster.anchor}.`,
            category: 'prompt_change',
            affectsPrompt: true,
            anchor: topCluster.anchor,
            plannerAgent: 'AquaHarvester',
            verifierAgent: 'GoldfishRedTeam',
            workflowType: 'deploy_prompt_rule',
            recommendedAction: brief.recommendedPatch,
            payload: {
              invariantId: topCluster.invariantId,
              cluster: topCluster.cluster,
              recommendedPatch: brief.recommendedPatch
            }
          });
          proposalsCreated.push(propRes);
        }

        await logEvent({
          eventType: 'MAPEK_CYCLE_COMPLETED',
          agent: 'MapekSelfHealingLoop',
          mode: modeEval.mode,
          details: {
            invariantsTotal: AQUA_MUST_INVARIANTS.length,
            avgQualityPct: brief.avgQualityPct,
            constellationsCount: brief.constellations.length,
            proposalsCreatedCount: proposalsCreated.length,
            completedPortDids: modeEval.completedDids
          }
        });

        return {
          summary: `MAPE-K cycle complete (${modeEval.mode}, quality=${brief.avgQualityPct}%, constellations=${brief.constellations.length})`,
          mode: modeEval.mode,
          modePromotion: modeEval,
          invariantsTotal: AQUA_MUST_INVARIANTS.length,
          brief,
          proposalsCreated
        };
      }
    );
  }

  // --------------------------------------------------------------------------
  // 6. LIVE STATUS DASHBOARD SNAPSHOT (FOR `/api/v2/swarm/status` & COCKPIT UI)
  // --------------------------------------------------------------------------

  async function getStatusSnapshot() {
    const policy = await getGlobalPolicy();
    const counters = await getDailyCounters();
    const jobs = await resolvedStore.listActive('swarm_jobs');
    const proposals = await resolvedStore.listActive('swarm_proposals');
    const waves = await resolvedStore.listActive('porting_waves');
    const events = await resolvedStore.listActive('swarm_events');
    const costSnapshots = await resolvedStore.listActive('cost_guard_snapshots');
    const modelBenchmarks = await resolvedStore.listActive('tech_radar_model_benchmarks');

    events.sort((a, b) => new Date(b.timestamp || 0) - new Date(a.timestamp || 0));
    costSnapshots.sort((a, b) => String(b.dateKey || b.id || '').localeCompare(String(a.dateKey || a.id || '')));
    modelBenchmarks.sort((a, b) => new Date(b.evaluatedAt || b.updatedAt || 0) - new Date(a.evaluatedAt || a.updatedAt || 0));

    const pendingProposals = proposals.filter((p) => p.status === 'pending');

    return {
      mode: policy.mode,
      killSwitch: Boolean(policy.killSwitch),
      omniSwarmSpace: OMNI_SWARM_SPACE,
      invariantsTotal: AQUA_MUST_INVARIANTS.length,
      circuitBreakers: {
        autoFixesToday: Number(counters.autoFixesToday || 0),
        maxAutoFixesPerDay: Number(policy.maxAutoFixesPerDay ?? MAX_AUTO_FIXES_PER_DAY),
        draftPrsToday: Number(counters.draftPrsToday || 0),
        maxDraftPrsPerDay: Number(policy.maxDraftPrsPerDay ?? MAX_DRAFT_PRS_PER_DAY),
        spendUsdToday: Number(counters.spendUsdToday || 0),
        dailySpendCeilingUsd: Number(policy.dailySpendCeilingUsd ?? DEFAULT_DAILY_SPEND_CEILING_USD)
      },
      agents: [
        { name: 'PortMaster', role: '24/7 Cloud Porting & Carrier Shield', lock: jobs.find((j) => j.lockKey === 'port-sentinel') || null },
        { name: 'CostGuard', role: 'Daily FinOps & Zero-Tax Watchdog', lock: jobs.find((j) => j.lockKey === 'cost-guard') || null },
        { name: 'TechRadar', role: 'Model Discovery, Sandbox Benchmark, Debug Gate & Changelog Watchdog', lock: jobs.find((j) => j.lockKey === 'tech-radar') || null },
        { name: 'AquaHarvester', role: '18-Invariant MAPE-K Trajectory Planner', lock: jobs.find((j) => j.lockKey === 'mapek-optimize') || null },
        { name: 'GoldfishRedTeam', role: 'Stateless Zero-Context Verifier', status: 'standby_independent' }
      ],
      portingWaves: waves,
      latestCostSnapshot: costSnapshots[0] || null,
      modelDiscoveryReport: {
        totalEvaluated: modelBenchmarks.length,
        passedDebugGateCount: modelBenchmarks.filter((b) => b.readyForLivePromotion === true).length,
        blockedInDebugGateCount: modelBenchmarks.filter((b) => b.status === 'BLOCKED_IN_DEBUG_GATE').length,
        latestEvaluations: modelBenchmarks.slice(0, 10)
      },
      pendingProposalsCount: pendingProposals.length,
      pendingProposals: pendingProposals.slice(0, 20),
      recentEvents: events.slice(0, 25),
      generatedAt: new Date(nowFn()).toISOString()
    };
  }

  return {
    store: resolvedStore,
    OPERATING_MODES,
    PORTING_TARGET_DIDS,
    REQUIRED_PORTING_GATES,
    acquireLock,
    releaseLock,
    runWithDistributedLock,
    checkCircuitBreaker,
    recordCircuitBreakerUsage,
    enforceSeparationOfPowers,
    evaluateOperatingModePromotion,
    submitGovernedProposal,
    registerWorkflowResumer,
    resumeProposal,
    runMapekCycle,
    getGlobalPolicy,
    getDailyCounters,
    setKillSwitch,
    getStatusSnapshot,
    logEvent
  };
}

module.exports = {
  MAX_AUTO_FIXES_PER_DAY,
  MAX_DRAFT_PRS_PER_DAY,
  DEFAULT_DAILY_SPEND_CEILING_USD,
  OPERATING_MODES,
  PORTING_TARGET_DIDS,
  REQUIRED_PORTING_GATES,
  enforceSeparationOfPowers,
  createInMemorySwarmStore,
  createFirestoreSwarmStore,
  createSwarmOrchestrator
};
