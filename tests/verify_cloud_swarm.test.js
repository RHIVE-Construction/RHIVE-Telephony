#!/usr/bin/env node
/**
 * ============================================================================
 * RHIVE TELEPHONY OS - 24/7 CLOUD SWARM RIGOROUS VERIFICATION TEST SUITE
 * ============================================================================
 * Self-contained (100% mocked external HTTP/Gmail/Twilio/Gemini/Firestore/Chat).
 * Verifies:
 *   1. Distributed lock concurrency, lease expiry reclamation & idempotency
 *   2. Hard safety circuit breakers (MAX_AUTO_FIXES_PER_DAY=5,
 *      MAX_DRAFT_PRS_PER_DAY=3, daily spend ceiling, Kill Switch)
 *   3. Separation of Powers (Planner != Verifier)
 *   4. Operating Mode Auto-Promotion (BUILD_AND_PORTING -> STEADY_STATE_OPTIMIZATION
 *      after all 6 DIDs pass 9/9 porting gates)
 *   5. 3-Tier Blast-Radius Policy Gate (Tier 0 Auto-Heal, Tier 1 Canary 10%
 *      ONLY after 100% pass^k across 18 AQUA invariants, Tier 2 OmniSwarm Card v2)
 *   6. Interactive Google Chat CARD_CLICKED webhook:
 *      - Targets spaces/AAQACbeNsSM (blocks spaces/AAQA_y6BMAI)
 *      - Rejects unauthorized clickers without mutating proposal
 *      - Authorizes michael@ / kara@rhiveconstruction.com, returns UPDATE_MESSAGE
 *        with locked card (0 buttons), resumes waiting workflow, ignores duplicates
 *   7. PortMaster 24/7 Cloud Porting Engine:
 *      - Gmail API email scan & Losing Account SID (AC...) extraction
 *      - Error 22132 (ALREADY_IN_TWILIO_DIFFERENT_OWNER) -> TWILIO_INTERNAL_TRANSFER
 *        kit + arrival watcher armed
 *      - pollIncomingNumberArrival() <60s auto-binder heals blank webhooks,
 *        attaches 10DLC + CNAM + SHAKEN/STIR + Voice Integrity, flips
 *        telephony_numbers/{e164}.provider = 'twilio', advances wave
 *      - EXTERNAL_CARRIER_PORTIN: Gemini CSR JSON extraction -> Portability check ->
 *        Twilio PortIn v1 payload validation -> 1-tap LOA Card v2 + FCM push ->
 *        FOC webhook Carrier Shield cutover
 *   8. CostGuard FinOps & Zero-Tax Watchdog:
 *      - Detects non-zero recording, recordingstorage (814.83 min), conference,
 *        and speech-recognition bleed
 *      - Audits A2P 10DLC CUSTOMER_CARE ($10/mo) vs LOW_VOLUME_MIXED ($1.50/mo)
 *      - Flags Cloud Run cpuIdle=false (--no-cpu-throttling) bleed
 *      - Archives failover recordings to Drive BEFORE Twilio DELETE; refuses DELETE
 *        when Drive backup fails
 *   9. TechRadar External Changelog Watchdog:
 *      - Parses RSS 2.0 + Atom 1.0 XML feeds, deduplicates in tech_radar_seen
 *      - Scores semantic impact 1-10 via Gemini JSON; >=7.0 emits Tier-2 Card v2 +
 *        Draft PR payload (gated by MAX_DRAFT_PRS_PER_DAY=3); <7.0 stays quiet
 *  10. Express Routes (/api/v2/swarm/* & /api/v2/chat/webhook), scheduler token
 *      auth, User Rule [3] zero .set()/.delete() check, and setup_cloud_scheduler.ps1
 *      --cpu-throttling compliance.
 * ============================================================================
 */

process.env.NODE_ENV = 'test';

const assert = require('assert');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const http = require('http');

const {
  MAX_AUTO_FIXES_PER_DAY,
  MAX_DRAFT_PRS_PER_DAY,
  OPERATING_MODES,
  PORTING_TARGET_DIDS,
  REQUIRED_PORTING_GATES,
  enforceSeparationOfPowers,
  createInMemorySwarmStore,
  createSwarmOrchestrator
} = require('../src/swarm/swarmOrchestrator');

const {
  OMNI_SWARM_SPACE,
  MICHAEL_USER_MENTION,
  BLAST_RADIUS_TIERS,
  evaluateBlastRadiusPolicy,
  buildApprovalCardV2,
  postToOmniSwarm,
  createOmniChatWebhookHandler
} = require('../src/swarm/omniChatWebhook');

const {
  DEFAULT_GAINING_ACCOUNT_SID,
  CARRIER_SHIELD_SIDS,
  TRANSFER_MODES,
  TWILIO_ALREADY_IN_TWILIO_ERROR_CODE,
  classifyPortingEmailIntent,
  createPortMasterAgent
} = require('../src/swarm/portMasterAgent');

const { createCostGuardAgent } = require('../src/swarm/costGuardAgent');
const {
  GEMINI_MODELS_CATALOG_URL,
  RHIVE_MODEL_REGISTRY,
  DEBUG_GATE_STATUS,
  parseFeedXml,
  discoverNewGeminiModels,
  benchmarkAndDebugCandidateModel,
  createTechRadarAgent,
  runTechRadarSweep
} = require('../src/swarm/techRadarAgent');
const { createHttpAppAdapter, mountSwarmRoutes } = require('../src/routes/swarmRoutes');

let totalTests = 0;
let passedTests = 0;

async function test(name, fn) {
  totalTests += 1;
  try {
    await fn();
    passedTests += 1;
    console.log(`  [PASS] ${name}`);
  } catch (err) {
    console.error(`  [FAIL] ${name}: ${err.message}`);
    throw err;
  }
}

function makeMockResponse(data, { ok = true, status = 200, isText = false } = {}) {
  return {
    ok,
    status,
    async text() {
      return isText ? String(data) : JSON.stringify(data);
    },
    async arrayBuffer() {
      return Buffer.from(isText ? String(data) : JSON.stringify(data));
    }
  };
}

function makeMockAiClient(jsonMapOrFn) {
  return {
    models: {
      async generateContent({ contents }) {
        const promptStr = typeof contents === 'string' ? contents : JSON.stringify(contents);
        const resultObj =
          typeof jsonMapOrFn === 'function' ? jsonMapOrFn(promptStr) : jsonMapOrFn;
        return { text: JSON.stringify(resultObj) };
      }
    }
  };
}

async function httpJsonRequest(server, method, reqPath, { headers = {}, body = null, rawPayload = null } = {}) {
  const addr = server.address();
  const payload = rawPayload !== null ? String(rawPayload) : (body !== null ? JSON.stringify(body) : null);
  return await new Promise((resolve, reject) => {
    const req = http.request(
      {
        hostname: '127.0.0.1',
        port: addr.port,
        path: reqPath,
        method,
        headers: {
          ...(payload !== null ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) } : {}),
          ...headers
        }
      },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          const raw = Buffer.concat(chunks).toString('utf8');
          let json = {};
          try {
            json = raw ? JSON.parse(raw) : {};
          } catch (_) {
            json = { raw };
          }
          resolve({ status: res.statusCode, data: json });
        });
      }
    );
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

async function runAllTests() {
  console.log('======================================================================');
  console.log(' RHIVE SOVEREIGN TELEPHONY OS — 24/7 CLOUD SWARM VERIFICATION SUITE');
  console.log('======================================================================');

  // --------------------------------------------------------------------------
  // 1. DISTRIBUTED LOCK IDEMPOTENCY & LEASE EXPIRY
  // --------------------------------------------------------------------------
  await test('Distributed lock blocks concurrent execution, enforces idempotencyKey, and reclaims expired lease', async () => {
    let fakeNow = Date.parse('2026-12-01T14:00:00Z');
    const store = createInMemorySwarmStore();
    const orch = createSwarmOrchestrator({ store, nowFn: () => fakeNow });

    const lock1 = await orch.acquireLock('port-sentinel', {
      ownerId: 'instance_A',
      idempotencyKey: 'tick_20261201_1400',
      ttlMs: 60000
    });
    assert.strictEqual(lock1.acquired, true, 'First worker must acquire lock');

    const lock2 = await orch.acquireLock('port-sentinel', {
      ownerId: 'instance_B',
      idempotencyKey: 'tick_20261201_1400',
      ttlMs: 60000
    });
    assert.strictEqual(lock2.acquired, false, 'Second concurrent worker must be blocked');
    assert.strictEqual(lock2.reason, 'LOCK_HELD');

    // Release with completed status
    const rel = await orch.releaseLock('port-sentinel', 'instance_A', {
      status: 'completed',
      resultSummary: 'done'
    });
    assert.strictEqual(rel.released, true);

    // Replay with identical idempotencyKey must be rejected as ALREADY_COMPLETED
    const replay = await orch.acquireLock('port-sentinel', {
      ownerId: 'instance_C',
      idempotencyKey: 'tick_20261201_1400',
      ttlMs: 60000
    });
    assert.strictEqual(replay.acquired, false);
    assert.strictEqual(replay.reason, 'ALREADY_COMPLETED');

    // New idempotencyKey acquires cleanly; simulate crash + lease expiration
    const crashed = await orch.acquireLock('port-sentinel', {
      ownerId: 'instance_crash',
      idempotencyKey: 'tick_20261201_1405',
      ttlMs: 30000
    });
    assert.strictEqual(crashed.acquired, true);

    fakeNow += 35000; // Advance past 30s lease TTL
    const reclaimed = await orch.acquireLock('port-sentinel', {
      ownerId: 'instance_recovery',
      idempotencyKey: 'tick_20261201_1406',
      ttlMs: 30000
    });
    assert.strictEqual(reclaimed.acquired, true, 'Expired lease must be safely reclaimed');
    assert.strictEqual(reclaimed.lock.reclaimedExpiredLock, true);
  });

  // --------------------------------------------------------------------------
  // 2. CIRCUIT BREAKERS & SEPARATION OF POWERS
  // --------------------------------------------------------------------------
  await test('Circuit breakers enforce MAX_AUTO_FIXES_PER_DAY=5, MAX_DRAFT_PRS_PER_DAY=3, spend ceiling & Separation of Powers', async () => {
    assert.strictEqual(MAX_AUTO_FIXES_PER_DAY, 5);
    assert.strictEqual(MAX_DRAFT_PRS_PER_DAY, 3);

    const store = createInMemorySwarmStore();
    const orch = createSwarmOrchestrator({ store });

    // Separation of Powers: Planner === Verifier MUST be blocked
    const selfVerify = enforceSeparationOfPowers({
      plannerAgent: 'AquaHarvester',
      verifierAgent: 'AquaHarvester'
    });
    assert.strictEqual(selfVerify.allowed, false);
    assert.strictEqual(selfVerify.reason, 'SEPARATION_OF_POWERS_VIOLATION');

    const blockedProp = await orch.submitGovernedProposal({
      title: 'Self-approved fix',
      category: 'cache_refresh',
      plannerAgent: 'CostGuard',
      verifierAgent: 'CostGuard'
    });
    assert.strictEqual(blockedProp.blocked, true);
    assert.strictEqual(blockedProp.reason, 'SEPARATION_OF_POWERS_VIOLATION');

    // MAX_AUTO_FIXES_PER_DAY = 5
    for (let i = 1; i <= 5; i++) {
      const res = await orch.submitGovernedProposal({
        title: `Auto-heal #${i}`,
        category: 'cache_refresh',
        plannerAgent: 'MapekPlanner',
        verifierAgent: 'GoldfishRedTeam'
      });
      assert.strictEqual(res.accepted, true, `Auto-fix #${i} should pass`);
      assert.strictEqual(res.autoExecuted, true);
    }
    const sixth = await orch.submitGovernedProposal({
      title: 'Auto-heal #6 (should trip circuit breaker)',
      category: 'cache_refresh',
      plannerAgent: 'MapekPlanner',
      verifierAgent: 'GoldfishRedTeam'
    });
    assert.strictEqual(sixth.blocked, true);
    assert.strictEqual(sixth.reason, 'CIRCUIT_BREAKER_AUTO_FIX_LIMIT');

    // MAX_DRAFT_PRS_PER_DAY = 3
    for (let i = 1; i <= 3; i++) {
      const cb = await orch.checkCircuitBreaker({ kind: 'draft_pr' });
      assert.strictEqual(cb.allowed, true, `Draft PR #${i} allowed`);
      await orch.recordCircuitBreakerUsage({ kind: 'draft_pr' });
    }
    const fourthPr = await orch.checkCircuitBreaker({ kind: 'draft_pr' });
    assert.strictEqual(fourthPr.allowed, false);
    assert.strictEqual(fourthPr.reason, 'CIRCUIT_BREAKER_DRAFT_PR_LIMIT');

    // Daily spend ceiling
    const overspend = await orch.checkCircuitBreaker({ kind: 'spend', estimatedSpendUsd: 99.0 });
    assert.strictEqual(overspend.allowed, false);
    assert.strictEqual(overspend.reason, 'CIRCUIT_BREAKER_SPEND_CEILING');
  });

  // --------------------------------------------------------------------------
  // 3. OPERATING MODE AUTO-PROMOTION (BUILD_AND_PORTING -> STEADY_STATE_OPTIMIZATION)
  // --------------------------------------------------------------------------
  await test('Operating mode auto-promotes from BUILD_AND_PORTING to STEADY_STATE_OPTIMIZATION after 6/6 DIDs pass 9/9 gates', async () => {
    const store = createInMemorySwarmStore();
    const chatPosts = [];
    const orch = createSwarmOrchestrator({
      store,
      chatDispatcher: async (msg) => {
        chatPosts.push(msg);
        return { dispatched: true };
      }
    });

    // Initially BUILD_AND_PORTING
    const before = await orch.evaluateOperatingModePromotion();
    assert.strictEqual(before.mode, OPERATING_MODES.BUILD_AND_PORTING);
    assert.strictEqual(before.promoted, false);

    // Complete 5/6 DIDs -> still BUILD_AND_PORTING
    const allGates = {};
    for (const g of REQUIRED_PORTING_GATES) allGates[g] = { at: '2026-12-01T15:00:00Z' };
    for (const did of PORTING_TARGET_DIDS.slice(0, 5)) {
      await store.safeUpsertDoc('porting_waves', did, { e164: did, milestones: allGates });
    }
    const fiveDone = await orch.evaluateOperatingModePromotion();
    assert.strictEqual(fiveDone.mode, OPERATING_MODES.BUILD_AND_PORTING);
    assert.strictEqual(fiveDone.completedDids, 5);

    // Complete 6th DID (9/9 gates) -> auto-promote to STEADY_STATE_OPTIMIZATION
    await store.safeUpsertDoc('porting_waves', PORTING_TARGET_DIDS[5], {
      e164: PORTING_TARGET_DIDS[5],
      milestones: allGates
    });
    const sixDone = await orch.evaluateOperatingModePromotion();
    assert.strictEqual(sixDone.promoted, true);
    assert.strictEqual(sixDone.mode, OPERATING_MODES.STEADY_STATE_OPTIMIZATION);
    assert.strictEqual(sixDone.completedDids, 6);
    assert.strictEqual(chatPosts.length, 1);
    assert.strictEqual(chatPosts[0].targetSpace, OMNI_SWARM_SPACE);
  });

  // --------------------------------------------------------------------------
  // 4. 3-TIER BLAST-RADIUS POLICY GATE
  // --------------------------------------------------------------------------
  await test('3-Tier Blast-Radius Policy Gate routes Tier 0, Tier 1 (18/18 pass^k), and Tier 2 (UX/Prompt/Routing/Model) accurately', async () => {
    // Tier 0 Auto-Heal
    const t0 = evaluateBlastRadiusPolicy({
      category: 'webhook_rebind',
      plannerAgent: 'PortMaster',
      verifierAgent: 'GoldfishRedTeam'
    });
    assert.strictEqual(t0.tier, BLAST_RADIUS_TIERS.TIER_0);
    assert.strictEqual(t0.autoExecute, true);

    // Tier 1 Canary 10% WITH 100% pass^3 across 25/25 AQUA invariants + Separation of Powers
    const t1Pass = evaluateBlastRadiusPolicy({
      category: 'vad_threshold_adjust',
      plannerAgent: 'MapekPlanner',
      verifierAgent: 'GoldfishRedTeam',
      passKResult: { passed: true, k: 3, passedTrials: 3, invariantsPassed: 25, invariantsTotal: 25 }
    });
    assert.strictEqual(t1Pass.tier, BLAST_RADIUS_TIERS.TIER_1);
    assert.strictEqual(t1Pass.canaryPct, 10);
    assert.strictEqual(t1Pass.autoExecute, true);

    // Tier 1 WITHOUT 25/25 pass^k -> escalated to Tier 2 OmniSwarm approval
    const t1Escalate = evaluateBlastRadiusPolicy({
      category: 'vad_threshold_adjust',
      plannerAgent: 'MapekPlanner',
      verifierAgent: 'GoldfishRedTeam',
      passKResult: { passed: false, k: 3, passedTrials: 2, invariantsPassed: 24, invariantsTotal: 25 }
    });
    assert.strictEqual(t1Escalate.tier, BLAST_RADIUS_TIERS.TIER_2);
    assert.strictEqual(t1Escalate.requiresOmniChatApproval, true);

    // Tier 2 UX / Prompt / Routing / Model ALWAYS require OmniSwarm Card v2 EVEN WITH 25/25 pass^k!
    for (const cat of ['prompt_change', 'ux_change', 'routing_change', 'model_upgrade']) {
      const t2 = evaluateBlastRadiusPolicy({
        category: cat,
        plannerAgent: 'AquaHarvester',
        verifierAgent: 'GoldfishRedTeam',
        passKResult: { passed: true, k: 5, passedTrials: 5, invariantsPassed: 25, invariantsTotal: 25 }
      });
      assert.strictEqual(t2.tier, BLAST_RADIUS_TIERS.TIER_2, `${cat} must ALWAYS be Tier 2`);
      assert.strictEqual(t2.autoExecute, false);
      assert.strictEqual(t2.requiresOmniChatApproval, true);
      assert.strictEqual(t2.targetSpace, OMNI_SWARM_SPACE);
    }
  });

  // --------------------------------------------------------------------------
  // 5. INTERACTIVE GOOGLE CHAT CARD_CLICKED & SPACE GUARDRAIL
  // --------------------------------------------------------------------------
  await test('OmniChat CARD_CLICKED rejects unauthorized clicker, authorizes Michael/Kara, locks Card v2 via UPDATE_MESSAGE, and resumes workflow', async () => {
    const store = createInMemorySwarmStore();
    const resumedCalls = [];
    const postedChatMessages = [];

    const orch = createSwarmOrchestrator({
      store,
      chatDispatcher: async (msg) => {
        postedChatMessages.push(msg);
        return { dispatched: true, channel: msg.targetSpace };
      }
    });
    orch.registerWorkflowResumer('deploy_prompt_rule', async ({ proposal, decision, decidedBy, canaryPct }) => {
      resumedCalls.push({ proposalId: proposal.id, decision, decidedBy, canaryPct });
      return { status: 'resumed_ok', summary: `Prompt rule active at ${canaryPct}%` };
    });

    // Ensure postToOmniSwarm refuses blocked space spaces/AAQA_y6BMAI and routes to spaces/AAQACbeNsSM
    const spaceCheck = await postToOmniSwarm({
      targetSpace: 'spaces/AAQA_y6BMAI',
      text: 'Guardrail check',
      getGoogleChatClient: () => null,
      fallbackWebhookUrl: ''
    });
    assert.strictEqual(spaceCheck.channel, 'spaces/AAQACbeNsSM');

    // Submit Tier-2 prompt change proposal
    const prop = await orch.submitGovernedProposal({
      title: 'Tune Honey Greeting Cadence',
      summary: 'Reinforce I-13 brand IPA token',
      category: 'prompt_change',
      affectsPrompt: true,
      plannerAgent: 'AquaHarvester',
      verifierAgent: 'GoldfishRedTeam',
      workflowType: 'deploy_prompt_rule'
    });
    assert.strictEqual(prop.tier, BLAST_RADIUS_TIERS.TIER_2);
    assert.strictEqual(postedChatMessages[0].targetSpace, 'spaces/AAQACbeNsSM');

    // Verify Card v2 has exact 3 buttons
    const cardButtons = buildApprovalCardV2({ id: prop.proposalId, title: 'Test' })
      .card.sections[0].widgets.find((w) => w.buttonList)?.buttonList.buttons;
    assert.deepStrictEqual(
      cardButtons.map((b) => b.text),
      ['Approve & Deploy', 'Canary 10% First', 'Reject']
    );

    const handler = createOmniChatWebhookHandler({ store, orchestrator: orch });

    // Unauthorized user click MUST be rejected and proposal must remain pending
    const unauthRes = await handler({
      type: 'CARD_CLICKED',
      space: { name: OMNI_SWARM_SPACE },
      user: { email: 'fieldrep@rhiveconstruction.com', displayName: 'Field Rep' },
      action: {
        actionMethodName: 'SWARM_APPROVE_DEPLOY',
        parameters: [
          { key: 'proposalId', value: prop.proposalId },
          { key: 'decision', value: 'APPROVE_DEPLOY' }
        ]
      }
    });
    assert.strictEqual(unauthRes.authorized, false);
    assert.strictEqual(unauthRes.status, 'REJECTED_UNAUTHORIZED');
    assert.strictEqual(resumedCalls.length, 0);
    const stillPending = await store.getDoc('swarm_proposals', prop.proposalId);
    assert.strictEqual(stillPending.status, 'pending');

    // Authorized Michael click (Canary 10% First) -> updates atomically, returns UPDATE_MESSAGE with 0 buttons, resumes workflow
    const authRes = await handler({
      type: 'CARD_CLICKED',
      space: { name: OMNI_SWARM_SPACE },
      user: { email: 'michael@rhiveconstruction.com', displayName: 'Michael Robinson' },
      action: {
        actionMethodName: 'SWARM_CANARY_10PCT',
        parameters: [
          { key: 'proposalId', value: prop.proposalId },
          { key: 'decision', value: 'CANARY_10PCT' }
        ]
      }
    });
    assert.strictEqual(authRes.authorized, true);
    assert.strictEqual(authRes.status, 'DECIDED');
    assert.strictEqual(authRes.actionResponse.type, 'UPDATE_MESSAGE');
    assert.strictEqual(authRes.resumed, true);
    assert.strictEqual(resumedCalls.length, 1);
    assert.strictEqual(resumedCalls[0].canaryPct, 10);

    // Locked replacement card MUST have ZERO buttonList widgets
    const lockedWidgets = authRes.cardsV2[0].card.sections[0].widgets;
    assert.strictEqual(lockedWidgets.some((w) => w.buttonList), false, 'Locked card must strip action buttons');

    // Second click by Kara on already-decided proposal MUST NOT double-execute
    const dupClick = await handler({
      type: 'CARD_CLICKED',
      space: { name: OMNI_SWARM_SPACE },
      user: { email: 'kara@rhiveconstruction.com', displayName: 'Kara Robinson' },
      action: {
        actionMethodName: 'SWARM_APPROVE_DEPLOY',
        parameters: [
          { key: 'proposalId', value: prop.proposalId },
          { key: 'decision', value: 'APPROVE_DEPLOY' }
        ]
      }
    });
    assert.strictEqual(dupClick.status, 'ALREADY_DECIDED');
    assert.strictEqual(resumedCalls.length, 1, 'Duplicate click must never double-resume workflow');
  });

  // --------------------------------------------------------------------------
  // 6. PORTMASTER: ERROR 22132 INTERNAL TRANSFER + 60s ARRIVAL AUTO-BINDER
  // --------------------------------------------------------------------------
  await test('PortMaster detects Error 22132 (TWILIO_INTERNAL_TRANSFER), captures Losing AC SID via Gmail, and pollIncomingNumberArrival() auto-binds blank webhooks + Carrier Shield', async () => {
    const store = createInMemorySwarmStore();
    const orch = createSwarmOrchestrator({ store });
    const chatMessages = [];
    const fcmAlerts = [];
    const twilioCalls = [];

    const losingSid = 'AC99998888777766665555444433332222';
    const canaryDid = '+17438876637';
    const canaryPhoneSid = 'PN_CANARY_7438876637';

    const mockGmail = {
      users: {
        messages: {
          async list() {
            return { data: { messages: [{ id: 'gmail_msg_22132' }] } };
          },
          async get() {
            const bodyText = `Hi Michael, we approve the Twilio-to-Twilio transfer for +1-743-887-6637 from our JustCall Twilio Account SID ${losingSid} to ${DEFAULT_GAINING_ACCOUNT_SID}.`;
            return {
              data: {
                id: 'gmail_msg_22132',
                payload: {
                  headers: [
                    { name: 'From', value: 'JustCall Support <help@justcall.io>' },
                    { name: 'Subject', value: 'Re: Twilio Account Transfer — +17438876637' },
                    { name: 'Date', value: 'Tue, 01 Dec 2026 14:05:00 -0700' }
                  ],
                  body: { data: Buffer.from(bodyText, 'utf8').toString('base64url') }
                }
              }
            };
          }
        }
      }
    };

    let numberHasArrivedInTwilio = false;
    const mockFetch = async (url, opts = {}) => {
      twilioCalls.push({ url, method: opts.method || 'GET', body: opts.body || null });

      // Portability check returns Error 22132: ALREADY_IN_TWILIO_DIFFERENT_OWNER
      if (url.includes('/v1/Porting/Portability/PhoneNumber/')) {
        return makeMockResponse({
          phone_number: canaryDid,
          portable: false,
          not_portable_reason_code: TWILIO_ALREADY_IN_TWILIO_ERROR_CODE,
          not_portable_reason: 'ALREADY_IN_TWILIO_DIFFERENT_OWNER: Number is already hosted on Twilio.'
        });
      }

      // IncomingPhoneNumbers poll (arrives with BLANK voice_url & sms_url!)
      if (url.includes('/IncomingPhoneNumbers.json')) {
        return makeMockResponse({
          incoming_phone_numbers: numberHasArrivedInTwilio
            ? [{ sid: canaryPhoneSid, phone_number: canaryDid, voice_url: '', sms_url: '' }]
            : []
        });
      }

      // Bind webhooks POST
      if (url.includes(`/IncomingPhoneNumbers/${canaryPhoneSid}.json`) && opts.method === 'POST') {
        return makeMockResponse({
          sid: canaryPhoneSid,
          voice_url: 'https://rhive-voice-live-bridge-910835773728.us-central1.run.app/twiml'
        });
      }

      // 10DLC Messaging Service GET/POST
      if (url.includes(`/Services/${CARRIER_SHIELD_SIDS.messagingServiceSid}/PhoneNumbers`)) {
        if ((opts.method || 'GET') === 'GET') return makeMockResponse({ phone_numbers: [] });
        return makeMockResponse({ sid: canaryPhoneSid }, { status: 201 });
      }

      // TrustHub CNAM / SHAKEN-STIR / Voice Integrity GET/POST
      if (url.includes('trusthub.twilio.com/v1/TrustProducts/')) {
        if ((opts.method || 'GET') === 'GET') return makeMockResponse({ results: [] });
        return makeMockResponse({ sid: 'RA_ATTACHED' }, { status: 201 });
      }

      return makeMockResponse({ ok: true });
    };

    const portMaster = createPortMasterAgent({
      store,
      orchestrator: orch,
      gmailClient: mockGmail,
      httpFetch: mockFetch,
      twilioAuth: { apiKeySid: 'SK_TEST', apiSecret: 'SECRET_TEST' },
      chatDispatcher: async (msg) => {
        chatMessages.push(msg);
        return { dispatched: true };
      },
      fcmNotifier: async (alert) => {
        fcmAlerts.push(alert);
        return { sent: true };
      }
    });

    // 1. Gmail scan captures JustCall Losing Account SID
    const scanRes = await portMaster.scanPortingEmails();
    assert.strictEqual(scanRes.ok, true);
    assert.strictEqual(scanRes.matchedEmails.length, 1);
    assert.strictEqual(scanRes.matchedEmails[0].capturedLosingAccountSids[0], losingSid);

    // 2. parseCsrAndSubmitPortIn hits Error 22132 -> automatically switches to TWILIO_INTERNAL_TRANSFER
    const submitRes = await portMaster.parseCsrAndSubmitPortIn({
      e164: canaryDid,
      subject: scanRes.matchedEmails[0].subject,
      emailText: scanRes.matchedEmails[0].rawBody
    });
    assert.strictEqual(submitRes.ok, true);
    assert.strictEqual(submitRes.transferMode, TRANSFER_MODES.TWILIO_INTERNAL_TRANSFER);
    assert.strictEqual(submitRes.portability.errorCode, 22132);
    assert.strictEqual(submitRes.transferKit.gainingAccountSid, DEFAULT_GAINING_ACCOUNT_SID);
    assert.strictEqual(submitRes.transferKit.losingAccountSid, losingSid);
    assert.strictEqual(submitRes.arrivalWatcherActive, true);
    assert.strictEqual(
      twilioCalls.some((c) => c.url.includes('/Porting/PortIn')),
      false,
      'Must NOT call external PortIn API when Error 22132 is detected'
    );

    // 3. Poll before arrival -> 0 bound
    const preArrival = await portMaster.pollIncomingNumberArrival();
    assert.strictEqual(preArrival.checkedPendingCount, 1);
    assert.strictEqual(preArrival.arrivedCount, 0);

    // 4. Number arrives in AC_TWILIO_ENV_SID with BLANK webhooks -> poll auto-binds everything!
    numberHasArrivedInTwilio = true;
    const arrived = await portMaster.pollIncomingNumberArrival();
    assert.strictEqual(arrived.ok, true);
    assert.strictEqual(arrived.arrivedCount, 1);
    assert.strictEqual(arrived.boundResults[0].webhooksWereBlank, true);
    assert.strictEqual(arrived.boundResults[0].providerFlippedTo, 'twilio');
    assert.strictEqual(arrived.boundResults[0].waveAdvance.advanced, true);
    assert.strictEqual(arrived.boundResults[0].waveAdvance.nextWave, 1);

    // Confirm webhooks POST carried all 4 required endpoints
    const whPost = twilioCalls.find(
      (c) => c.url.includes(`/IncomingPhoneNumbers/${canaryPhoneSid}.json`) && c.method === 'POST'
    );
    assert(whPost, 'Must POST webhooks to IncomingPhoneNumber');
    assert(whPost.body.includes('%2Ftwiml'), 'Must bind /twiml');
    assert(whPost.body.includes('%2Fvoice-stream-fallback'), 'Must bind /voice-stream-fallback');
    assert(whPost.body.includes('%2Fstatus-callback'), 'Must bind /status-callback');
    assert(whPost.body.includes('%2Fincoming-sms'), 'Must bind /incoming-sms');

    // Confirm 10DLC + CNAM + SHAKEN/STIR + Voice Integrity attached
    assert(twilioCalls.some((c) => c.url.includes(CARRIER_SHIELD_SIDS.messagingServiceSid) && c.method === 'POST'));
    assert(twilioCalls.some((c) => c.url.includes(CARRIER_SHIELD_SIDS.cnamTrustProductSid) && c.method === 'POST'));
    assert(twilioCalls.some((c) => c.url.includes(CARRIER_SHIELD_SIDS.shakenStirTrustProductSid) && c.method === 'POST'));
    assert(twilioCalls.some((c) => c.url.includes(CARRIER_SHIELD_SIDS.voiceIntegrityTrustProductSid) && c.method === 'POST'));

    // Confirm Firestore telephony_numbers flipped to twilio & Wave 1 staged
    const numDoc = await store.getDoc('telephony_numbers', canaryDid);
    assert.strictEqual(numDoc.provider, 'twilio');
    const wave1Doc = await store.getDoc('porting_waves', '+13149376637');
    assert.strictEqual(wave1Doc.status, 'ready_for_transfer');
  });

  // --------------------------------------------------------------------------
  // 7. PORTMASTER: EXTERNAL CARRIER PORT-IN + CSR EXTRACTION + FOC WEBHOOK
  // --------------------------------------------------------------------------
  await test('PortMaster EXTERNAL_CARRIER_PORTIN extracts CSR JSON, validates & submits PortIn v1, posts LOA Card + FCM, and binds Carrier Shield on FOC webhook', async () => {
    const store = createInMemorySwarmStore();
    const orch = createSwarmOrchestrator({ store });
    const chatMessages = [];
    const fcmAlerts = [];
    let submittedPortInBody = null;
    const extDid = '+18015551234';
    const extSid = 'PN_EXT_8015551234';

    const mockAi = makeMockAiClient({
      phoneNumbers: [extDid],
      accountNumber: 'ACCT-998877',
      accountPin: '4321',
      losingCarrier: 'RingCentral',
      customerName: 'RHIVE CONSTRUCTION LLC',
      customerType: 'Business',
      authorizedRepresentative: 'Michael Robinson',
      authorizedRepresentativeEmail: 'michael@rhiveconstruction.com',
      serviceAddress: {
        street: '10421 S Jordan Gateway',
        street2: 'Suite 600',
        city: 'South Jordan',
        state: 'UT',
        zip: '84095',
        country: 'US'
      },
      targetFocDate: '2026-12-10'
    });

    const mockFetch = async (url, opts = {}) => {
      if (url.includes('/v1/Porting/Portability/PhoneNumber/')) {
        return makeMockResponse({ phone_number: extDid, portable: true, number_type: 'LOCAL' });
      }
      if (url.includes('/v1/Porting/PortIn') && opts.method === 'POST') {
        submittedPortInBody = JSON.parse(opts.body);
        return makeMockResponse({
          port_in_request_sid: 'KW_EXT_001',
          signature_url: 'https://sign.twilio.com/loa/KW_EXT_001'
        });
      }
      if (url.includes('/IncomingPhoneNumbers.json')) {
        return makeMockResponse({ incoming_phone_numbers: [{ sid: extSid, phone_number: extDid }] });
      }
      if (url.includes(`/IncomingPhoneNumbers/${extSid}.json`)) {
        return makeMockResponse({ sid: extSid });
      }
      if (url.includes('/PhoneNumbers') || url.includes('/ChannelEndpointAssignments')) {
        return makeMockResponse(
          (opts.method || 'GET') === 'GET' ? { phone_numbers: [], results: [] } : { sid: 'OK' }
        );
      }
      return makeMockResponse({ ok: true });
    };

    const portMaster = createPortMasterAgent({
      store,
      orchestrator: orch,
      aiClient: mockAi,
      httpFetch: mockFetch,
      twilioAuth: { apiKeySid: 'SK_TEST', apiSecret: 'SECRET_TEST' },
      chatDispatcher: async (m) => {
        chatMessages.push(m);
        return { dispatched: true };
      },
      fcmNotifier: async (a) => {
        fcmAlerts.push(a);
        return { sent: true };
      }
    });

    const submit = await portMaster.parseCsrAndSubmitPortIn({
      e164: extDid,
      subject: 'RingCentral CSR',
      emailText: 'Account ACCT-998877 PIN 4321'
    });
    assert.strictEqual(submit.ok, true);
    assert.strictEqual(submit.transferMode, TRANSFER_MODES.EXTERNAL_CARRIER_PORTIN);
    assert.strictEqual(submit.portOrderSid, 'KW_EXT_001');
    assert.strictEqual(submittedPortInBody.losing_carrier_information.account_number, 'ACCT-998877');
    assert.strictEqual(submittedPortInBody.phone_numbers[0].pin, '4321');
    assert.strictEqual(chatMessages[0].targetSpace, OMNI_SWARM_SPACE);
    assert(chatMessages[0].text.includes(MICHAEL_USER_MENTION));
    assert.strictEqual(fcmAlerts.length, 1);

    // Trigger FOC webhook -> Carrier Shield provisioned & provider flipped to twilio
    const focRes = await portMaster.handleTwilioPortingWebhook({
      port_in_request_sid: 'KW_EXT_001',
      status: 'completed',
      phone_numbers: [{ phone_number: extDid }]
    });
    assert.strictEqual(focRes.ok, true);
    assert.strictEqual(focRes.event, 'FOC_COMPLETED');
    const numDoc = await store.getDoc('telephony_numbers', extDid);
    assert.strictEqual(numDoc.provider, 'twilio');
    assert.strictEqual(numDoc.tenDlcBound, true);
    assert.strictEqual(numDoc.cnamBound, true);
    assert.strictEqual(numDoc.stirBound, true);
  });

  // --------------------------------------------------------------------------
  // 8. COSTGUARD FINOPS BLEED, A2P SAVINGS, CLOUD RUN CPU & SAFE DRIVE PURGE
  // --------------------------------------------------------------------------
  await test('CostGuard detects Twilio bleed (814.83 min storage), A2P $102/yr savings, Cloud Run cpuIdle=false, and purges ONLY after verified Drive backup', async () => {
    const store = createInMemorySwarmStore();
    const orch = createSwarmOrchestrator({ store });
    const chatAlerts = [];
    const deletedRecordingSids = [];

    const mockFetch = async (url, opts = {}) => {
      if (url.includes('/Usage/Records/ThisMonth.json')) {
        return makeMockResponse({
          usage_records: [
            { category: 'recordings', count: '12', usage: '40', usage_unit: 'minutes', price: '0.10' },
            { category: 'recordingstorage', count: '815', usage: '814.83', usage_unit: 'minutes', price: '0.41' },
            { category: 'conferences', count: '4', usage: '20', usage_unit: 'minutes', price: '0.07' },
            { category: 'speech-recognition', count: '3', usage: '5', usage_unit: 'minutes', price: '0.15' },
            { category: 'totalprice', count: '1', usage: '1', price: '22.50' }
          ]
        });
      }
      if (url.includes('/Recordings.json')) {
        return makeMockResponse({
          recordings: [
            { sid: 'RE_VERIFIED_01', call_sid: 'CA_01', duration: '65' },
            { sid: 'RE_FAILED_DRIVE_02', call_sid: 'CA_02', duration: '42' }
          ]
        });
      }
      if (url.includes('.mp3')) {
        return makeMockResponse('FAKE_MP3_BYTES', { isText: true });
      }
      if (url.includes('/Recordings/') && opts.method === 'DELETE') {
        const sid = url.match(/Recordings\/([^/.]+)/)[1];
        deletedRecordingSids.push(sid);
        return makeMockResponse('', { status: 204, isText: true });
      }
      return makeMockResponse({ ok: true });
    };

    const costGuard = createCostGuardAgent({
      store,
      orchestrator: orch,
      twilioAuth: { apiKeySid: 'SK_TEST', apiSecret: 'SECRET_TEST' },
      httpFetch: mockFetch,
      campaignOverride: [{ campaign_id: 'CQRSSYM', us_app_to_person_usecase: 'CUSTOMER_CARE' }],
      cloudRunServiceConfig: {
        template: {
          containers: [{ resources: { cpuIdle: false } }],
          scaling: { minInstanceCount: 1 }
        }
      },
      driveUploader: async ({ recordingSid }) => {
        if (recordingSid === 'RE_VERIFIED_01') {
          return { verified: true, driveFileId: 'drive_file_12345' };
        }
        return { verified: false, driveFileId: null }; // Simulate failed Drive verification!
      },
      chatDispatcher: async (msg) => {
        chatAlerts.push(msg);
        return { dispatched: true };
      }
    });

    const audit = await costGuard.runCostGuardAudit();
    assert.strictEqual(audit.ok, true);
    assert.strictEqual(audit.healthy, false);
    assert.strictEqual(audit.bleedDetected, true);
    assert.strictEqual(audit.twilioAudit.bleedItems.length, 4, 'Must detect all 4 bleed categories');
    assert.strictEqual(audit.twilioAudit.recordingStorageMinutes, 814.83);

    // A2P 10DLC savings check ($10/mo -> $1.50/mo = $102/yr)
    assert.strictEqual(audit.a2pAudit.savingsOpportunityDetected, true);
    assert.strictEqual(audit.a2pAudit.totalAnnualSavingsUsd, 102);

    // Cloud Run cpuIdle=false flagged as CRITICAL_GCP_CPU_ALWAYS_ALLOCATED
    assert.strictEqual(audit.cloudRunAudit.cpuThrottlingEnabled, false);
    assert.strictEqual(audit.cloudRunAudit.issues[0].code, 'CRITICAL_GCP_CPU_ALWAYS_ALLOCATED');

    // ONLY RE_VERIFIED_01 deleted from Twilio; RE_FAILED_DRIVE_02 strictly preserved!
    assert.deepStrictEqual(deletedRecordingSids, ['RE_VERIFIED_01']);
    assert.strictEqual(audit.purgeResult.purgedCount, 1);
    assert.strictEqual(audit.purgeResult.skippedCount, 1);

    // Snapshot saved to Firestore & alert sent to OmniSwarm Command Center
    const snap = await store.getDoc('cost_guard_snapshots', audit.snapshotId);
    assert(snap && snap.isDeleted === false);
    assert.strictEqual(chatAlerts.length, 1);
    assert.strictEqual(chatAlerts[0].targetSpace, OMNI_SWARM_SPACE);
  });

  // --------------------------------------------------------------------------
  // 9. TECHRADAR RSS/ATOM DEDUPLICATION, IMPACT SCORING & TIER-2 PROPOSAL
  // --------------------------------------------------------------------------
  await test('TechRadar parses RSS + Atom feeds, deduplicates in tech_radar_seen, emits Tier-2 Card v2 + Draft PR for score >= 7.0, and ignores < 7.0', async () => {
    const store = createInMemorySwarmStore();
    const orch = createSwarmOrchestrator({ store });
    const chatCards = [];

    const rssXml = `<?xml version="1.0"?><rss version="2.0"><channel>
      <item>
        <title>Twilio Voice Media Streams v2 Breaking Protocol Update</title>
        <link>https://www.twilio.com/changelog/voice-streams-v2</link>
        <guid>twilio-vs-v2</guid>
        <pubDate>Tue, 01 Dec 2026 10:00:00 GMT</pubDate>
        <description><![CDATA[Mandatory migration for WebSocket Voice Media Streams by Q2.]]></description>
      </item>
      <item>
        <title>Twilio SendGrid Minor UI Font Tweaks</title>
        <link>https://www.twilio.com/changelog/sendgrid-fonts</link>
        <guid>twilio-sg-font</guid>
        <pubDate>Tue, 01 Dec 2026 09:00:00 GMT</pubDate>
        <description>Cosmetic dashboard update for SendGrid marketing emails.</description>
      </item>
    </channel></rss>`;

    const atomXml = `<?xml version="1.0"?><feed xmlns="http://www.w3.org/2005/Atom">
      <entry>
        <title>Gemini Live API Sub-100ms Audio Streaming Latency Upgrade</title>
        <id>tag:cloud.google.com,2026:gemini-live-fast</id>
        <link href="https://cloud.google.com/vertex-ai/release-notes#gemini-live-fast" />
        <updated>2026-12-01T12:00:00Z</updated>
        <summary>New Gemini Live bidirectional PCM codec lowers TTFA by 40%.</summary>
      </entry>
    </feed>`;

    const parsedRss = parseFeedXml(rssXml, { id: 'twilio-changelog', vendor: 'Twilio' });
    const parsedAtom = parseFeedXml(atomXml, { id: 'vertex-gemini-releases', vendor: 'Gemini / Vertex AI' });
    assert.strictEqual(parsedRss.length, 2);
    assert.strictEqual(parsedAtom.length, 1);

    const mockAi = makeMockAiClient((prompt) => {
      if (prompt.includes('Breaking Protocol Update')) {
        return {
          impactScore: 9.4,
          category: 'BREAKING_CHANGE',
          affectedComponents: ['Twilio Media Streams'],
          summary: 'Breaking Media Streams change impacts Honey Live bridge.',
          recommendedAction: 'Upgrade WebSocket stream frame parser.'
        };
      }
      if (prompt.includes('Sub-100ms Audio Streaming')) {
        return {
          impactScore: 8.5,
          category: 'LATENCY_UPGRADE',
          affectedComponents: ['Gemini Live API'],
          summary: '40% faster Honey first-audio latency.',
          recommendedAction: 'Benchmark new Live codec against 18 AQUA invariants.'
        };
      }
      return {
        impactScore: 2.1,
        category: 'IRRELEVANT',
        affectedComponents: [],
        summary: 'Not used in RHIVE.',
        recommendedAction: 'None.'
      };
    });

    const radar = createTechRadarAgent({
      store,
      orchestrator: orch,
      aiClient: mockAi,
      feeds: [
        { id: 'twilio-changelog', vendor: 'Twilio', url: 'https://mock.local/twilio.rss' },
        { id: 'vertex-gemini-releases', vendor: 'Gemini / Vertex AI', url: 'https://mock.local/gemini.atom' }
      ],
      httpFetch: async (url) =>
        makeMockResponse(url.includes('twilio') ? rssXml : atomXml, { isText: true }),
      chatDispatcher: async (msg) => {
        chatCards.push(msg);
        return { dispatched: true };
      }
    });

    // First poll: 3 new entries, 2 high-impact (>=7.0) proposals emitted, 1 low-impact ignored
    const run1 = await radar.pollTechRadar();
    assert.strictEqual(run1.newEntriesCount, 3);
    assert.strictEqual(run1.highImpactCount, 2);
    assert.strictEqual(chatCards.length, 2);
    assert.strictEqual(chatCards[0].targetSpace, OMNI_SWARM_SPACE);
    assert(run1.highImpactProposals[0].draftPrPayload.draft === true);

    // Second poll: 100% deduplicated via tech_radar_seen -> 0 new entries, 0 extra alerts
    const run2 = await radar.pollTechRadar();
    assert.strictEqual(run2.newEntriesCount, 0);
    assert.strictEqual(run2.skippedSeenCount, 3);
    assert.strictEqual(chatCards.length, 2);
  });

  // --------------------------------------------------------------------------
  // 10. EXPRESS ROUTES, SCHEDULER AUTH, USER RULE [3] & POWERSHELL AUDIT
  // --------------------------------------------------------------------------
  await test('Express /api/v2/swarm & /api/v2/chat/webhook enforce scheduler token auth and return live status', async () => {
    const store = createInMemorySwarmStore();
    const orch = createSwarmOrchestrator({ store });
    const app = createHttpAppAdapter();
    const testSchedulerToken = 'rhive_test_scheduler_token_123456';

    let hydratedRequestedHours = null;
    mountSwarmRoutes(app, {
      orchestrator: orch,
      schedulerToken: testSchedulerToken,
      getAquaTelemetryState: () => ({ firstAudioLatenciesMs: [640] }),
      loadRecentCallTrajectories: async (hoursBack) => {
        hydratedRequestedHours = hoursBack;
        return [
          {
            callSid: 'CA_TEST_HYDRATED_01',
            callerPhone: '+18015550001',
            honeyAudioChunksSent: 50,
            durationSec: 60,
            bargeInCount: 4,
            falseBargeInRecoveredCount: 4,
            turns: [{ role: 'caller', text: 'Stop cutting me off!' }]
          }
        ];
      },
      portMaster: createPortMasterAgent({
        store,
        orchestrator: orch,
        httpFetch: async () => makeMockResponse({ incoming_phone_numbers: [] }),
        twilioAuth: { apiKeySid: 'SK_TEST', apiSecret: 'SECRET_TEST' }
      }),
      costGuard: createCostGuardAgent({
        store,
        orchestrator: orch,
        twilioAuth: { apiKeySid: 'SK_TEST', apiSecret: 'SECRET_TEST' },
        httpFetch: async () => makeMockResponse({ usage_records: [] }),
        campaignOverride: []
      }),
      techRadar: createTechRadarAgent({
        store,
        orchestrator: orch,
        feeds: [],
        httpFetch: async () => makeMockResponse('', { isText: true })
      })
    });

    const server = await new Promise((resolve) => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });

    try {
      // GET /api/v2/swarm/status
      const statusRes = await httpJsonRequest(server, 'GET', '/api/v2/swarm/status');
      assert.strictEqual(statusRes.status, 200);
      assert.strictEqual(statusRes.data.ok, true);
      assert.strictEqual(statusRes.data.omniSwarmSpace, OMNI_SWARM_SPACE);
      assert.strictEqual(statusRes.data.invariantsTotal, 25);

      // POST /api/v2/swarm/tick/mapek-optimize with EMPTY body auto-hydrates 24h trajectories
      const emptyMapekTick = await httpJsonRequest(server, 'POST', '/api/v2/swarm/tick/mapek-optimize', {
        headers: { 'x-rhive-scheduler-token': testSchedulerToken },
        body: {}
      });
      assert.strictEqual(emptyMapekTick.status, 200);
      assert.strictEqual(hydratedRequestedHours, 24);
      assert.strictEqual(emptyMapekTick.data.hydratedTrajectoriesCount, 1);

      // POST /api/v2/swarm/tick/cost-guard WITHOUT token -> 401
      const unauthTick = await httpJsonRequest(server, 'POST', '/api/v2/swarm/tick/cost-guard', { body: {} });
      assert.strictEqual(unauthTick.status, 401);

      // POST /api/v2/swarm/tick/cost-guard WITH valid token -> 200
      const authTick = await httpJsonRequest(server, 'POST', '/api/v2/swarm/tick/cost-guard', {
        headers: { 'x-rhive-scheduler-token': testSchedulerToken },
        body: {}
      });
      assert.strictEqual(authTick.status, 200);
      assert.strictEqual(authTick.data.executed, true);

      // POST /api/v2/swarm/tick/port-arrival-watcher WITH valid token -> 200
      const arrivalTick = await httpJsonRequest(server, 'POST', '/api/v2/swarm/tick/port-arrival-watcher', {
        headers: { 'x-rhive-scheduler-token': testSchedulerToken },
        body: {}
      });
      assert.strictEqual(arrivalTick.status, 200);
      assert.strictEqual(arrivalTick.data.executed, true);

      // POST /api/v2/chat/webhook MESSAGE status command from Michael -> 200
      const chatRes = await httpJsonRequest(server, 'POST', '/api/v2/chat/webhook', {
        body: {
          type: 'MESSAGE',
          space: { name: OMNI_SWARM_SPACE },
          user: { email: 'michael@rhiveconstruction.com' },
          message: { text: 'status' }
        }
      });
      assert.strictEqual(chatRes.status, 200);
      assert.strictEqual(chatRes.data.authorized, true);
      assert(chatRes.data.text.includes('RHIVE OmniSwarm Command Center'));
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  });

  await test('Express /api/v2/swarm/webhooks/twilio-porting defaults fail-closed (403 on missing/invalid signature) and accepts valid signed JSON bodySHA256 webhook (200)', async () => {
    const store = createInMemorySwarmStore();
    const orch = createSwarmOrchestrator({ store });
    const app = createHttpAppAdapter();
    const webhookAuthToken = 'twilio_webhook_secret_token_999';
    const targetDid = '+18015559876';
    const targetPhoneSid = 'PN_SIGNED_9876';

    mountSwarmRoutes(app, {
      orchestrator: orch,
      twilioAuthToken: webhookAuthToken,
      // Intentionally omit requireTwilioSignature to verify fail-closed default!
      portMaster: createPortMasterAgent({
        store,
        orchestrator: orch,
        twilioAuth: { apiKeySid: 'SK_TEST', apiSecret: 'SECRET_TEST' },
        chatDispatcher: async () => ({ dispatched: true }),
        httpFetch: async (url, opts = {}) => {
          if (url.includes('/IncomingPhoneNumbers.json')) {
            return makeMockResponse({ incoming_phone_numbers: [{ sid: targetPhoneSid, phone_number: targetDid }] });
          }
          if (url.includes(`/IncomingPhoneNumbers/${targetPhoneSid}.json`)) {
            return makeMockResponse({ sid: targetPhoneSid });
          }
          if (url.includes('/PhoneNumbers') || url.includes('/ChannelEndpointAssignments')) {
            return makeMockResponse(
              (opts.method || 'GET') === 'GET' ? { phone_numbers: [], results: [] } : { sid: 'OK' }
            );
          }
          return makeMockResponse({ ok: true });
        }
      })
    });

    const server = await new Promise((resolve) => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });

    try {
      const port = server.address().port;
      // Non-canonical whitespace in raw JSON proves req.rawBody is hashed verbatim!
      const rawJsonPayload = `{  "port_in_request_sid": "KW_SIG_01",  "status": "completed",  "phone_numbers": [ { "phone_number": "${targetDid}" } ] }`;
      const bodySha256 = crypto.createHash('sha256').update(rawJsonPayload, 'utf8').digest('hex');
      const signedPath = `/api/v2/swarm/webhooks/twilio-porting?bodySHA256=${bodySha256}`;
      const fullUrl = `http://127.0.0.1:${port}${signedPath}`;
      const validSignature = crypto.createHmac('sha1', webhookAuthToken).update(fullUrl, 'utf8').digest('base64');

      // 1. Missing X-Twilio-Signature -> 403 INVALID_TWILIO_SIGNATURE
      const missingSigRes = await httpJsonRequest(server, 'POST', signedPath, {
        rawPayload: rawJsonPayload
      });
      assert.strictEqual(missingSigRes.status, 403);
      assert.strictEqual(missingSigRes.data.error, 'INVALID_TWILIO_SIGNATURE');

      // 2. Invalid X-Twilio-Signature -> 403 INVALID_TWILIO_SIGNATURE
      const badSigRes = await httpJsonRequest(server, 'POST', signedPath, {
        headers: { 'X-Twilio-Signature': 'invalid_signature_base64==' },
        rawPayload: rawJsonPayload
      });
      assert.strictEqual(badSigRes.status, 403);
      assert.strictEqual(badSigRes.data.error, 'INVALID_TWILIO_SIGNATURE');

      // 3. Valid signature over tampered body -> 403 INVALID_TWILIO_SIGNATURE
      const tamperedRes = await httpJsonRequest(server, 'POST', signedPath, {
        headers: { 'X-Twilio-Signature': validSignature },
        rawPayload: rawJsonPayload.replace('KW_SIG_01', 'KW_TAMPER')
      });
      assert.strictEqual(tamperedRes.status, 403);
      assert.strictEqual(tamperedRes.data.error, 'INVALID_TWILIO_SIGNATURE');

      // 4. Valid signed JSON bodySHA256 webhook -> 200 & FOC cutover completes!
      const validRes = await httpJsonRequest(server, 'POST', signedPath, {
        headers: { 'X-Twilio-Signature': validSignature },
        rawPayload: rawJsonPayload
      });
      assert.strictEqual(validRes.status, 200);
      assert.strictEqual(validRes.data.ok, true);
      assert.strictEqual(validRes.data.event, 'FOC_COMPLETED');
      const numDoc = await store.getDoc('telephony_numbers', targetDid);
      assert.strictEqual(numDoc.provider, 'twilio');
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  });

  await test('End-to-end MAPE-K optimization cycle detects 18-invariant drift via aquaGoldfishLoop and emits Tier-2 Card v2 to OmniSwarm', async () => {
    const store = createInMemorySwarmStore();
    const chatCards = [];
    const orch = createSwarmOrchestrator({
      store,
      chatDispatcher: async (msg) => {
        chatCards.push(msg);
        return { dispatched: true, channel: msg.targetSpace };
      }
    });

    const cycle = await orch.runMapekCycle({
      idempotencyKey: 'mapek_test_drift_001',
      recentCallTrajectories: [
        {
          callSid: 'CA_TEST_MAPEK_01',
          callerPhone: '+18015559999',
          honeyAudioChunksSent: 42,
          firstAudioLatencyMs: 710,
          durationSec: 45,
          turns: [
            { role: 'caller', text: 'My house was built in 1965, what if it has slat board decking?' },
            { role: 'assistant', text: 'If we find slat boards, plywood re-sheathing is $78 per sheet.' }
          ]
        }
      ],
      aquaTelemetryState: { firstAudioLatenciesMs: [710] }
    });

    assert.strictEqual(cycle.executed, true);
    assert.strictEqual(cycle.result.invariantsTotal, 25);
    assert(cycle.result.brief.constellations.length >= 1, 'Must detect I-05 spoken $78 slat-deck drift');
    assert.strictEqual(cycle.result.proposalsCreated.length, 1);
    assert.strictEqual(cycle.result.proposalsCreated[0].tier, BLAST_RADIUS_TIERS.TIER_2);
    assert.strictEqual(chatCards.length, 1);
    assert.strictEqual(chatCards[0].targetSpace, OMNI_SWARM_SPACE);
  });

  await test('Static governance audit: setup_cloud_scheduler.ps1 preserves --cpu-throttling & swarm files contain ZERO Firestore .set() or hard .delete()', async () => {
    const ps1Path = path.join(__dirname, '..', 'scripts', 'setup_cloud_scheduler.ps1');
    const ps1 = fs.readFileSync(ps1Path, 'utf8');
    assert(ps1.includes('--cpu-throttling'), 'setup_cloud_scheduler.ps1 must explicitly enforce --cpu-throttling');
    assert(!ps1.includes('--no-cpu-throttling'), 'setup_cloud_scheduler.ps1 must NEVER contain --no-cpu-throttling');
    assert(ps1.includes('rhive-port-arrival-watcher'), 'Must include 1-min rhive-port-arrival-watcher job');
    assert(ps1.includes('rhive-swarm-port-sentinel'), 'Must include 5-min rhive-swarm-port-sentinel job');
    assert(ps1.includes('rhive-swarm-cost-guard'), 'Must include daily rhive-swarm-cost-guard job');
    assert(ps1.includes('rhive-swarm-tech-radar'), 'Must include daily rhive-swarm-tech-radar job');
    assert(ps1.includes('rhive-swarm-mapek-optimize'), 'Must include daily rhive-swarm-mapek-optimize job');
    assert(ps1.includes('RHIVE_GMAIL_TOKEN_BASE64'), 'Must include RHIVE_GMAIL_TOKEN_BASE64 secret sync');

    // Verify ZERO Firestore docRef.set() / tx.set() / docRef.delete() / tx.delete() in src/swarm & src/routes/swarmRoutes.js
    const ownedJsFiles = [
      'src/swarm/swarmOrchestrator.js',
      'src/swarm/portMasterAgent.js',
      'src/swarm/costGuardAgent.js',
      'src/swarm/techRadarAgent.js',
      'src/swarm/omniChatWebhook.js',
      'src/routes/swarmRoutes.js'
    ];
    for (const rel of ownedJsFiles) {
      const content = fs.readFileSync(path.join(__dirname, '..', rel), 'utf8');
      assert(!/\b(docRef|tx)\.(set|delete)\s*\(/.test(content), `Banned Firestore .set()/.delete() found in ${rel}`);
    }
  });

  await test('PortMaster classifyPortingEmailIntent treats Twilio Error 22132 internal transfer guidance as INTERNAL_TRANSFER_UPDATE (zero false rejection alerts) & heals stale rejection status', async () => {
    const store = createInMemorySwarmStore();
    const canaryDid = '+17438876637';
    await store.safeUpsertDoc('porting_waves', canaryDid, {
      id: canaryDid,
      e164: canaryDid,
      wave: 0,
      status: 'rejected_action_required',
      lastRejectionNote: 'stale false Error 22132 alert',
      milestones: {},
      isDeleted: false
    });

    const isaBellBody =
      'Error 22132 means this number needs a Twilio account-to-account transfer, not a port-in. ' +
      'Our transfer guidance calls for both accounts approval. Michael has already authorized receiving the number, ' +
      'but JustCall acknowledgment does not yet approve its release. JustCall, can you explicitly authorize releasing +17438876637 from your Twilio account?';

    assert.strictEqual(
      classifyPortingEmailIntent('Re: Twilio-to-Twilio Account Transfer', isaBellBody),
      'INTERNAL_TRANSFER_UPDATE'
    );
    assert.strictEqual(
      classifyPortingEmailIntent('Port-In Rejected', 'Your request was rejected due to invalid PIN mismatch.'),
      'PORT_REJECTED'
    );

    const chatMessages = [];
    const mockGmail = {
      users: {
        messages: {
          list: async () => ({ data: { messages: [{ id: 'gmail_isa_bell_22132' }] } }),
          get: async () => ({
            data: {
              id: 'gmail_isa_bell_22132',
              payload: {
                headers: [
                  { name: 'From', value: 'Isa Bell <isa.bell@twilio.com>' },
                  { name: 'Subject', value: 'Re: Twilio-to-Twilio Account Transfer - +17438876637' },
                  { name: 'Date', value: 'Mon, 07 Dec 2026 12:04:13 -0600' }
                ],
                body: { data: Buffer.from(isaBellBody, 'utf8').toString('base64url') }
              }
            }
          })
        }
      }
    };

    const portMaster = createPortMasterAgent({
      store,
      gmailClient: mockGmail,
      chatDispatcher: async (msg) => {
        chatMessages.push(msg);
        return { dispatched: true };
      }
    });

    const scanRes = await portMaster.scanPortingEmails();
    assert.strictEqual(scanRes.ok, true);
    assert.strictEqual(scanRes.matchedEmails.length, 1);
    assert.strictEqual(scanRes.matchedEmails[0].intent, 'INTERNAL_TRANSFER_UPDATE');
    assert.strictEqual(chatMessages.length, 0, 'Must NOT fire PORTMASTER REJECTION ALERT on Error 22132 guidance');

    const healedWave = await store.getDoc('porting_waves', canaryDid);
    assert.strictEqual(healedWave.status, 'awaiting_losing_approval');
    assert.strictEqual(healedWave.lastRejectionNote, null);
  });

  // --------------------------------------------------------------------------
  // 11. RHIVE_MODEL_REGISTRY & LIVE GEMINI API CATALOG DISCOVERY
  // --------------------------------------------------------------------------
  await test('RHIVE_MODEL_REGISTRY tracks all 8 active RHIVE roles & discoverNewGeminiModels detects newly released Gemini 4/5 TTS, Transcribe, Extended-Thinking & createCachedContent models', async () => {
    // Verify canonical active RHIVE telephony model roles
    assert.strictEqual(RHIVE_MODEL_REGISTRY.brandPronunciationLock, 'RHIVE');
    assert.deepStrictEqual(RHIVE_MODEL_REGISTRY.activeModels, {
      voiceEngine: 'gemini-4-live',
      liveTranscription: 'gemini-transcribe-live-1',
      ttsWhisper: 'gemini-3.8-flash-tts',
      decisionsAuditor: 'gemini-4-neon',
      goldfishVerifier: 'gemini-4-neon',
      generalFlash: 'gemini-3.8-flash',
      batchTranscription: 'gemini-3.8-flash',
      extendedThinking: 'gemini-3.8-live-extended-thinking'
    });
    assert(
      RHIVE_MODEL_REGISTRY.scheduledTransitions.some((t) => t.effectiveDate.startsWith('2027-01-01')),
      'Must track Jan 1 2027 cost-parity transition'
    );

    const requestedUrls = [];
    const mockCatalogFetch = async (url) => {
      requestedUrls.push(url);
      if (url.includes('pageToken=page_2')) {
        return makeMockResponse({
          models: [
            {
              name: 'models/gemini-4-hydrogen',
              displayName: 'Gemini 4 Hydrogen',
              supportedGenerationMethods: ['generateContent', 'createCachedContent']
            },
            {
              name: 'models/gemini-4-live-extended-thinking',
              displayName: 'Gemini 4 Live Extended Thinking',
              supportedGenerationMethods: ['bidiGenerateContent']
            },
            {
              name: 'models/gemini-5-live',
              displayName: 'Gemini 5 Live',
              supportedGenerationMethods: ['bidiGenerateContent']
            }
          ]
        });
      }

      return makeMockResponse({
        models: [
          // Already adopted models -> must be skipped
          { name: 'models/gemini-4-live', supportedGenerationMethods: ['bidiGenerateContent'] },
          { name: 'models/gemini-transcribe-live-1', supportedGenerationMethods: ['bidiGenerateContent'] },
          { name: 'models/gemini-3.8-flash-tts', supportedGenerationMethods: ['generateContent'] },
          { name: 'models/gemini-4-neon', supportedGenerationMethods: ['generateContent'] },
          { name: 'models/gemini-3.8-flash', supportedGenerationMethods: ['generateContent', 'createCachedContent'] },
          // Older / unrelated models -> must be ignored
          { name: 'models/gemini-2.0-flash', supportedGenerationMethods: ['generateContent'] },
          { name: 'models/text-embedding-004', supportedGenerationMethods: ['embedContent'] },
          // Newly released gap-filling models
          {
            name: 'models/gemini-4-flash-tts',
            displayName: 'Gemini 4 Flash TTS',
            supportedGenerationMethods: ['generateContent']
          },
          {
            name: 'models/gemini-4-transcribe-live',
            displayName: 'Gemini 4 Streaming Transcribe',
            supportedGenerationMethods: ['bidiGenerateContent']
          }
        ],
        nextPageToken: 'page_2'
      });
    };

    const discovery = await discoverNewGeminiModels({
      apiKey: 'mock_test_key',
      fetchFn: mockCatalogFetch,
      nowFn: () => Date.parse('2026-12-20T12:00:00Z')
    });

    assert.strictEqual(discovery.ok, true);
    assert.strictEqual(discovery.pagesFetched, 2);
    assert.strictEqual(discovery.catalogCount, 12);
    assert(requestedUrls[0].startsWith(GEMINI_MODELS_CATALOG_URL));

    const byModel = new Map(discovery.candidates.map((c) => [c.candidateModel, c]));
    assert.strictEqual(byModel.has('gemini-4-live'), false, 'Already adopted voiceEngine must not be re-proposed');
    assert.strictEqual(byModel.has('gemini-3.8-flash-tts'), false, 'Already adopted ttsWhisper must not be re-proposed');
    assert.strictEqual(byModel.has('gemini-2.0-flash'), false, 'Older generation model must be ignored');
    assert.strictEqual(byModel.has('text-embedding-004'), false, 'Non-telephony embedding model must be ignored');

    // Verify all 5 new gap-filling / higher-gen releases detected accurately
    assert.strictEqual(byModel.get('gemini-4-flash-tts')?.targetRole, 'ttsWhisper');
    assert(byModel.get('gemini-4-flash-tts')?.matchedGapIds.includes('gap-gemini-4-tts'));

    assert.strictEqual(byModel.get('gemini-4-transcribe-live')?.targetRole, 'liveTranscription');
    assert(byModel.get('gemini-4-transcribe-live')?.matchedGapIds.includes('gap-gemini-4-streaming-transcribe'));

    assert.strictEqual(byModel.get('gemini-4-hydrogen')?.targetRole, 'generalFlash');
    assert.strictEqual(byModel.get('gemini-4-hydrogen')?.supportsContextCaching, true);
    assert(byModel.get('gemini-4-hydrogen')?.matchedGapIds.includes('gap-gemini-4-context-caching'));

    assert.strictEqual(byModel.get('gemini-4-live-extended-thinking')?.targetRole, 'extendedThinking');
    assert(byModel.get('gemini-4-live-extended-thinking')?.matchedGapIds.includes('gap-gemini-4-extended-thinking-live'));

    assert.strictEqual(byModel.get('gemini-5-live')?.targetRole, 'voiceEngine');
    assert(byModel.get('gemini-5-live')?.matchedGapIds.includes('gap-next-gen-live-voice'));

    // Verify Jan 1 2027 cost-parity transition alert triggers within pre-alert window
    assert.strictEqual(discovery.scheduledTransitionAlerts.length, 1);
    assert.strictEqual(discovery.scheduledTransitionAlerts[0].id, 'cost-parity-jan-1-2027');
  });

  // --------------------------------------------------------------------------
  // 12. PRE-PRODUCTION DEBUG GATE BLOCKS MODALITY / BRAND / CONFIG FAILURES
  // --------------------------------------------------------------------------
  await test('Pre-Production Debug Gate strictly BLOCKS TTS 0-audio-byte candidates (e.g. gemini-4-hydrogen), RHIVE 8kHz mispronunciation, and forbidden configs (no promotion Card v2)', async () => {
    // 1. TTS candidate that silently replies with text and 0 audio bytes (like gemini-4-hydrogen)
    const textOnlyAiClient = {
      models: {
        async generateContent() {
          return {
            text: 'Incoming call for RHIVE Construction.',
            candidates: [
              {
                content: {
                  parts: [{ text: 'Incoming call for RHIVE Construction.' }]
                }
              }
            ],
            latencyMs: 650
          };
        }
      }
    };

    const blockedTts = await benchmarkAndDebugCandidateModel({
      candidateModel: 'gemini-4-hydrogen',
      targetRole: 'ttsWhisper',
      aiClient: textOnlyAiClient,
      trials: 3
    });

    assert.strictEqual(blockedTts.status, DEBUG_GATE_STATUS.BLOCKED);
    assert.strictEqual(blockedTts.readyForLivePromotion, false);
    assert.strictEqual(blockedTts.debugGate.modalityContractPassed, false);
    assert.strictEqual(blockedTts.debugGate.acousticBrandLockPassed, false);
    assert.strictEqual(blockedTts.debugGate.qualityRegressionPassed, false);
    assert.strictEqual(blockedTts.stagedConfigPatch, null, 'Blocked candidate must NEVER produce a staged live config patch');
    assert(
      blockedTts.failureReasons.some((r) => r.includes('0 audio bytes') && r.includes('silently replied with text')),
      'Diagnostics must explicitly report 0 audio bytes + silent text reply'
    );

    // 2. Live voice candidate that fails RHIVE 8kHz phonetic clarity ("rive") AND carries banned thinkingConfig
    const blockedLiveVoice = await benchmarkAndDebugCandidateModel({
      candidate: {
        candidateModel: 'gemini-5-live-preview',
        targetRole: 'voiceEngine',
        supportedGenerationMethods: ['bidiGenerateContent']
      },
      proposedConfig: { thinkingConfig: { thinkingLevel: 'MINIMAL' } },
      sandboxProbes: {
        liveVoiceProbe: async () => ({
          handshakeOk: true,
          audioFramesReceived: 18,
          audioBytes: 14400,
          bargeInHandled: true,
          latencyMs: 540,
          qualityScore: 0.94
        }),
        acousticBrandProbe: async () => ({
          passed: false,
          heardText: 'Thank you for calling rive Construction',
          phoneticClarityScore: 0.42,
          sampleRateHz: 8000
        })
      },
      trials: 2
    });

    assert.strictEqual(blockedLiveVoice.status, DEBUG_GATE_STATUS.BLOCKED);
    assert.strictEqual(blockedLiveVoice.readyForLivePromotion, false);
    assert.strictEqual(blockedLiveVoice.debugGate.acousticBrandLockPassed, false);
    assert.strictEqual(blockedLiveVoice.debugGate.zeroBreakingConfigErrors, false);
    assert.strictEqual(blockedLiveVoice.stagedConfigPatch, null);
    assert(blockedLiveVoice.failureReasons.some((r) => r.includes('ACOUSTIC_BRAND_LOCK_FAILED')));
    assert(blockedLiveVoice.failureReasons.some((r) => r.includes('thinkingConfig')));

    // 3. Orchestrator defense-in-depth rejects model_upgrade proposals that failed the debug gate
    const store = createInMemorySwarmStore();
    const chatPosts = [];
    const orch = createSwarmOrchestrator({
      store,
      chatDispatcher: async (msg) => {
        chatPosts.push(msg);
        return { dispatched: true };
      }
    });
    const blockedSubmit = await orch.submitGovernedProposal({
      title: 'Attempt to promote blocked gemini-4-hydrogen as TTS',
      category: 'model_upgrade',
      affectsModel: true,
      plannerAgent: 'TechRadarModelDiscovery',
      verifierAgent: 'SandboxDebugGateVerifier',
      debugGateResult: blockedTts
    });
    assert.strictEqual(blockedSubmit.accepted, false);
    assert.strictEqual(blockedSubmit.blocked, true);
    assert.strictEqual(blockedSubmit.reason, 'MODEL_UPGRADE_DEBUG_GATE_FAILED');
    assert.strictEqual(chatPosts.length, 0, 'Zero promotion cards may be dispatched when debug gate fails');
  });

  // --------------------------------------------------------------------------
  // 13. FULL AUTONOMOUS SWEEP: BLOCKED VS VERIFIED PASSING TIER-2 CARD V2
  // --------------------------------------------------------------------------
  await test('runTechRadarSweep() blocks failing candidates without promotion Card v2 and emits Tier-2 Approval Card v2 (Before/After metrics, staged diff, test checklist) + Draft PR ONLY for 5/5 passing upgrades', async () => {
    const store = createInMemorySwarmStore();
    const orch = createSwarmOrchestrator({ store });
    const chatMessages = [];

    // Minimal valid non-silent 8kHz RIFF/WAVE sample buffer (> 44 bytes with non-zero PCM samples)
    const pcmSamples = Buffer.alloc(320, 0x2a);
    const wavHeader = Buffer.alloc(44);
    wavHeader.write('RIFF', 0);
    wavHeader.writeUInt32LE(36 + pcmSamples.length, 4);
    wavHeader.write('WAVE', 8);
    wavHeader.write('fmt ', 12);
    wavHeader.writeUInt32LE(16, 16);
    wavHeader.writeUInt16LE(1, 20);
    wavHeader.writeUInt16LE(1, 22);
    wavHeader.writeUInt32LE(8000, 24);
    wavHeader.writeUInt32LE(16000, 28);
    wavHeader.writeUInt16LE(2, 32);
    wavHeader.writeUInt16LE(16, 34);
    wavHeader.write('data', 36);
    wavHeader.writeUInt32LE(pcmSamples.length, 40);
    const validWavBuffer = Buffer.concat([wavHeader, pcmSamples]);

    const mockCatalogFetch = async () =>
      makeMockResponse({
        models: [
          {
            name: 'models/gemini-4-hydrogen-tts-broken',
            displayName: 'Broken Preview TTS (0 audio bytes)',
            supportedGenerationMethods: ['generateContent']
          },
          {
            name: 'models/gemini-4-flash-tts',
            displayName: 'Gemini 4 Flash TTS GA',
            supportedGenerationMethods: ['generateContent']
          }
        ]
      });

    const radar = createTechRadarAgent({
      store,
      orchestrator: orch,
      feeds: [],
      fetchFn: mockCatalogFetch,
      sandboxProbes: {
        ttsProbe: async ({ model }) => {
          if (model === 'gemini-4-hydrogen-tts-broken') {
            return {
              ok: false,
              audioBytes: 0,
              mimeType: '',
              textReply: 'Hello, this is a text-only response instead of audio.',
              latencyMs: 520
            };
          }
          return {
            ok: true,
            audioBytes: validWavBuffer.length,
            audioBuffer: validWavBuffer,
            mimeType: 'audio/wav',
            latencyMs: 880
          };
        },
        acousticBrandProbe: async ({ model }) => ({
          passed: model === 'gemini-4-flash-tts',
          heardText: 'Incoming call for RHIVE Construction',
          phoneticClarityScore: 0.98,
          sampleRateHz: 8000
        })
      },
      chatDispatcher: async (msg) => {
        chatMessages.push(msg);
        return { dispatched: true, channel: msg.targetSpace };
      }
    });

    const sweep = await radar.runTechRadarSweep({ emitDraftPrPayload: true, trials: 3 });

    assert.strictEqual(sweep.ok, true);
    assert.strictEqual(sweep.modelDiscovery.ok, true);
    assert.strictEqual(sweep.modelDiscovery.candidatesFound, 2);
    assert.strictEqual(sweep.blockedModelCandidateCount, 1);
    assert.strictEqual(sweep.verifiedModelUpgradeCount, 1);

    // 1. Blocked candidate assertions: strictly blocked, NO Card v2, NO Draft PR, NO proposal
    const blocked = sweep.blockedModelCandidates[0];
    assert.strictEqual(blocked.benchmarkResult.candidateModel, 'gemini-4-hydrogen-tts-broken');
    assert.strictEqual(blocked.benchmarkResult.status, DEBUG_GATE_STATUS.BLOCKED);
    assert.strictEqual(blocked.benchmarkResult.readyForLivePromotion, false);
    assert.strictEqual(blocked.cardV2, null);
    assert.strictEqual(blocked.draftPrPayload, null);

    // 2. Verified passing candidate assertions: 5/5 passed, Tier-2 Card v2 + Draft PR + staged diff
    const verified = sweep.verifiedModelUpgrades[0];
    assert.strictEqual(verified.benchmarkResult.candidateModel, 'gemini-4-flash-tts');
    assert.strictEqual(verified.benchmarkResult.status, DEBUG_GATE_STATUS.PASSED);
    assert.strictEqual(verified.benchmarkResult.readyForLivePromotion, true);
    assert.strictEqual(verified.tier, BLAST_RADIUS_TIERS.TIER_2);
    assert.strictEqual(verified.stagedConfigPatch.envVar, 'FLASH_TTS_MODEL');
    assert.strictEqual(verified.stagedConfigPatch.envPatch.FLASH_TTS_MODEL, 'gemini-4-flash-tts');
    assert(verified.stagedConfigPatch.targetFiles.includes('services/flashTtsWhisper.js'));
    assert.strictEqual(verified.draftPrPayload.draft, true);
    assert(verified.draftPrPayload.body.includes('Before vs After Benchmark Metrics'));
    assert(verified.draftPrPayload.body.includes('FLASH_TTS_MODEL=gemini-4-flash-tts'));

    // 3. Only ONE Tier-2 Approval Card v2 emitted to OmniSwarm Command Center (spaces/AAQACbeNsSM)
    const approvalCardMessages = chatMessages.filter((m) => Array.isArray(m.cardsV2) && m.cardsV2.length > 0);
    const blockedDiagMessages = chatMessages.filter((m) => m.alertType === 'BLOCKED_CANDIDATE_DIAGNOSTIC');
    assert.strictEqual(approvalCardMessages.length, 1, 'ONLY verified passing upgrades may emit a Tier-2 Approval Card v2');
    assert.strictEqual(blockedDiagMessages.length, 1, 'Blocked candidate logged/alerted separately as text-only diagnostic');
    assert.strictEqual(blockedDiagMessages[0].cardsV2.length, 0, 'Blocked diagnostic alert must carry ZERO approval cards');
    assert.strictEqual(approvalCardMessages[0].targetSpace, OMNI_SWARM_SPACE);

    // Inspect Card v2 widgets for Before vs After metrics, Debug Gate 5/5, Staged Diff, Test Checklist & 3 buttons
    const cardWidgets = approvalCardMessages[0].cardsV2[0].card.sections[0].widgets;
    const labels = cardWidgets.map((w) => w.decoratedText?.topLabel).filter(Boolean);
    assert(labels.includes('BEFORE VS AFTER BENCHMARK METRICS'), 'Card v2 must include Before vs After benchmark metrics');
    assert(labels.includes('PRE-PRODUCTION DEBUG GATE (5/5 PASSED)'), 'Card v2 must include 5/5 Debug Gate summary');
    assert(labels.includes('STAGED CONFIG DIFF'), 'Card v2 must include staged config diff');
    assert(labels.includes('REQUIRED PRE-LIVE TEST CHECKLIST'), 'Card v2 must include required test checklist');

    const metricsWidget = cardWidgets.find((w) => w.decoratedText?.topLabel === 'BEFORE VS AFTER BENCHMARK METRICS');
    assert(metricsWidget.decoratedText.text.includes('gemini-3.8-flash-tts'));
    assert(metricsWidget.decoratedText.text.includes('gemini-4-flash-tts'));
    assert(metricsWidget.decoratedText.text.includes('880ms'));

    const diffWidget = cardWidgets.find((w) => w.decoratedText?.topLabel === 'STAGED CONFIG DIFF');
    assert(diffWidget.decoratedText.text.includes('FLASH_TTS_MODEL'));
    assert(diffWidget.decoratedText.text.includes('services/flashTtsWhisper.js'));

    const approvalButtons = cardWidgets.find((w) => w.buttonList)?.buttonList.buttons;
    assert.deepStrictEqual(
      approvalButtons.map((b) => b.text),
      ['Approve & Deploy', 'Canary 10% First', 'Reject']
    );

    // 4. Verify Firestore proposal & orchestrator status snapshot exposure
    const activeProposals = await store.listActive('swarm_proposals');
    assert.strictEqual(activeProposals.length, 1, 'Only verified upgrade persisted as pending swarm_proposals');
    assert.strictEqual(activeProposals[0].category, 'model_upgrade');
    assert.strictEqual(activeProposals[0].status, 'pending');
    assert.strictEqual(activeProposals[0].blastRadiusTier, BLAST_RADIUS_TIERS.TIER_2);

    const statusSnap = await orch.getStatusSnapshot();
    assert.strictEqual(statusSnap.modelDiscoveryReport.totalEvaluated, 2);
    assert.strictEqual(statusSnap.modelDiscoveryReport.passedDebugGateCount, 1);
    assert.strictEqual(statusSnap.modelDiscoveryReport.blockedInDebugGateCount, 1);

    // 5. Second sweep deduplicates both already-evaluated models via tech_radar_seen
    const sweep2 = await radar.runTechRadarSweep({ emitDraftPrPayload: true, trials: 3 });
    assert.strictEqual(sweep2.skippedSeenModelsCount, 2);
    assert.strictEqual(sweep2.verifiedModelUpgradeCount, 0);
    assert.strictEqual(sweep2.blockedModelCandidateCount, 0);
  });

  // --------------------------------------------------------------------------
  // 14. LIVE STT, CACHED-CONTENT TEXT JSON & CLOUD SCHEDULER ROUTE WIRING
  // --------------------------------------------------------------------------
  await test('Live STT & createCachedContent text/JSON sandbox gates validate contracts accurately and /api/v2/swarm/tick/tech-radar runs full autonomous sweep under lock', async () => {
    // 1. Live STT candidate passing handshake + streaming audio frames + transcript accuracy
    const sttPass = await benchmarkAndDebugCandidateModel({
      candidate: {
        candidateModel: 'gemini-4-transcribe-live',
        targetRole: 'liveTranscription',
        supportedGenerationMethods: ['bidiGenerateContent']
      },
      sandboxProbes: {
        liveSttProbe: async () => ({
          handshakeOk: true,
          framesSent: 24,
          transcript: 'RHIVE Construction roof inspection tomorrow at 2 PM',
          wordErrorRate: 0.03,
          qualityScore: 0.97,
          latencyMs: 215
        })
      },
      trials: 3
    });
    assert.strictEqual(sttPass.readyForLivePromotion, true);
    assert.strictEqual(sttPass.status, DEBUG_GATE_STATUS.PASSED);
    assert.strictEqual(sttPass.stagedConfigPatch.envVar, 'LIVE_TRANSCRIBE_MODEL');

    // 2. generalFlash candidate WITHOUT createCachedContent is blocked on zeroBreakingConfigErrors
    const noCacheBlocked = await benchmarkAndDebugCandidateModel({
      candidate: {
        candidateModel: 'gemini-4-hydrogen',
        targetRole: 'generalFlash',
        supportedGenerationMethods: ['generateContent'] // missing createCachedContent!
      },
      sandboxProbes: {
        textJsonProbe: async () => ({
          ok: true,
          schemaPassed: true,
          qualityScore: 0.95,
          latencyMs: 2200
        })
      },
      trials: 2
    });
    assert.strictEqual(noCacheBlocked.readyForLivePromotion, false);
    assert.strictEqual(noCacheBlocked.status, DEBUG_GATE_STATUS.BLOCKED);
    assert.strictEqual(noCacheBlocked.debugGate.zeroBreakingConfigErrors, false);
    assert(noCacheBlocked.failureReasons.some((r) => r.includes('createCachedContent')));

    // 3. Same candidate WITH createCachedContent unlocked passes 5/5 and produces staged config diff
    const cachePass = await benchmarkAndDebugCandidateModel({
      candidate: {
        candidateModel: 'gemini-4-hydrogen',
        targetRole: 'generalFlash',
        supportedGenerationMethods: ['generateContent', 'createCachedContent']
      },
      sandboxProbes: {
        textJsonProbe: async () => ({
          ok: true,
          schemaPassed: true,
          qualityScore: 0.96,
          contextCachingVerified: true,
          latencyMs: 2100
        })
      },
      trials: 3
    });
    assert.strictEqual(cachePass.readyForLivePromotion, true);
    assert.strictEqual(cachePass.status, DEBUG_GATE_STATUS.PASSED);
    assert.strictEqual(cachePass.benchmarkMetrics.after.contextCachingSupported, true);
    assert.strictEqual(cachePass.stagedConfigPatch.envVar, 'GENERAL_FLASH_MODEL');

    // 4. Standalone runTechRadarSweep export + Cloud Scheduler POST /api/v2/swarm/tick/tech-radar integration
    const store = createInMemorySwarmStore();
    const orch = createSwarmOrchestrator({ store });
    const app = createHttpAppAdapter();
    const token = 'rhive_radar_sched_token_999';

    const wiredRadar = createTechRadarAgent({
      store,
      orchestrator: orch,
      feeds: [],
      fetchFn: async () =>
        makeMockResponse({
          models: [
            {
              name: 'models/gemini-4-transcribe-live',
              supportedGenerationMethods: ['bidiGenerateContent']
            }
          ]
        }),
      sandboxProbes: {
        liveSttProbe: async () => ({
          handshakeOk: true,
          framesSent: 20,
          transcript: 'RHIVE Construction emergency leak repair',
          wordErrorRate: 0.04,
          qualityScore: 0.96,
          latencyMs: 225
        })
      },
      chatDispatcher: async () => ({ dispatched: true, channel: OMNI_SWARM_SPACE })
    });

    mountSwarmRoutes(app, {
      orchestrator: orch,
      schedulerToken: token,
      techRadar: wiredRadar
    });

    const server = await new Promise((resolve) => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });
    try {
      const tickRes = await httpJsonRequest(server, 'POST', '/api/v2/swarm/tick/tech-radar', {
        headers: { 'x-rhive-scheduler-token': token },
        body: {}
      });
      assert.strictEqual(tickRes.status, 200);
      assert.strictEqual(tickRes.data.executed, true);
      assert.strictEqual(tickRes.data.result.verifiedModelUpgradeCount, 1);
      assert.strictEqual(tickRes.data.result.blockedModelCandidateCount, 0);

      // Verify standalone runTechRadarSweep helper works cleanly offline too
      const standalone = await runTechRadarSweep({
        feeds: [],
        fetchFn: async () => makeMockResponse({ models: [] }),
        chatDispatcher: async () => ({ dispatched: false })
      });
      assert.strictEqual(standalone.ok, true);
      assert.strictEqual(standalone.verifiedModelUpgradeCount, 0);
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  });

  console.log('======================================================================');
  console.log(` ALL ${passedTests}/${totalTests} CLOUD SWARM VERIFICATION TESTS PASSED!`);
  console.log('======================================================================');
}

runAllTests().catch((err) => {
  console.error('\n[FATAL TEST FAILURE]', err);
  process.exit(1);
});
