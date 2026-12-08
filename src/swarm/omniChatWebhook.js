/**
 * ============================================================================
 * RHIVE TELEPHONY OS - OMNISWARM INTERACTIVE CHAT WEBHOOK & 3-TIER POLICY GATE
 * ============================================================================
 * Target Space: OmniSwarm Command Center (`spaces/AAQACbeNsSM`)
 * Authorized Approvers: Michael Robinson (`michael@rhiveconstruction.com`)
 *                       Kara Robinson    (`kara@rhiveconstruction.com`)
 *
 * Implements:
 *   1. 3-Tier Blast-Radius Policy Gate:
 *        - Tier 0 (`TIER_0_AUTO_HEAL`): Zero-UX operational self-healing
 *        - Tier 1 (`TIER_1_CANARY_10PCT`): Backend tuning after 100% pass^k
 *          across all 18 AQUA Must-Invariants + Separation of Powers
 *        - Tier 2 (`TIER_2_FOUNDER_APPROVAL`): Mandatory OmniSwarm Card v2
 *          verification for UX, Prompt, Routing, Model, Cutover, LOA, & Radar
 *   2. Google Chat Cards v2 Builders (3-button Approve/Canary/Reject + LOA + Locked)
 *   3. Interactive `/api/v2/chat/webhook` Handler (`CARD_CLICKED` + `MESSAGE`)
 *      with atomic `swarm_proposals/{id}` updates & `UPDATE_MESSAGE` locking
 *   4. Strict User Rule [3] Compliance: ZERO `.set()` and ZERO hard deletes.
 * ============================================================================
 */

const fs = require('fs');
const path = require('path');
let axios = null;
try {
  axios = require('axios');
} catch (_) {
  axios = null;
}
let google = null;
try {
  ({ google } = require('googleapis'));
} catch (_) {
  google = null;
}
let firestoreMod = null;
try {
  firestoreMod = require('../../db/firestore');
} catch (_) {
  firestoreMod = null;
}
const initFirestore = firestoreMod?.initFirestore || (() => null);
const safeUpsert = firestoreMod?.safeUpsert || (async () => null);
const patchDocument = firestoreMod?.patchDocument || (async () => null);
const createDocument = firestoreMod?.createDocument || (async () => null);
const { AQUA_MUST_INVARIANTS } = require('../../services/aquaGoldfishLoop');

// ============================================================================
// CONSTANTS & GOVERNANCE GUARDRAILS
// ============================================================================

const BLOCKED_CHAT_SPACES = new Set(['spaces/AAQA_y6BMAI', 'spaces/AAQAM7z6EAk']);
const RAW_OMNI_SPACE =
  process.env.OMNI_SWARM_SPACE ||
  process.env.COMMAND_CENTER_SPACE ||
  process.env.AQUA_COMMAND_CENTER_SPACE ||
  'spaces/AAQACbeNsSM';

const OMNI_SWARM_SPACE = BLOCKED_CHAT_SPACES.has(RAW_OMNI_SPACE)
  ? 'spaces/AAQACbeNsSM'
  : RAW_OMNI_SPACE;

const MICHAEL_USER_MENTION = '<users/107294963922631973688>';
const KARA_USER_MENTION = '<users/109344996387581606160>';

const AUTHORIZED_APPROVER_EMAILS = new Set([
  'michael@rhiveconstruction.com',
  'kara@rhiveconstruction.com'
]);

const BLAST_RADIUS_TIERS = Object.freeze({
  TIER_0: 'TIER_0_AUTO_HEAL',
  TIER_1: 'TIER_1_CANARY_10PCT',
  TIER_2: 'TIER_2_FOUNDER_APPROVAL'
});

const TIER_0_CATEGORIES = new Set([
  'cache_refresh',
  'webhook_rebind',
  'recording_purge_after_drive_backup',
  'stuck_lock_cleanup',
  'health_canary_recovery',
  'port_status_poll',
  'stale_session_cleanup',
  'carrier_shield_reattach'
]);

const TIER_1_CATEGORIES = new Set([
  'latency_threshold_tune',
  'retry_backoff_tune',
  'vad_threshold_adjust',
  'barge_in_filter_tune',
  'audio_buffer_tune',
  'cost_guard_threshold_tune',
  'telemetry_sampling_tune'
]);

const TIER_2_MANDATORY_CATEGORIES = new Set([
  'ux_change',
  'prompt_change',
  'routing_change',
  'model_upgrade',
  'model_change',
  'carrier_cutover',
  'loa_signature',
  'tech_radar_upgrade',
  'budget_ceiling_change',
  'pricing_change',
  'rbac_policy_change',
  'voice_persona_change',
  'did_reassignment',
  'cloud_run_cpu_policy'
]);

const TIER_2_TARGET_PATH_PATTERNS = [
  /prompts\//i,
  /AGENT_PROFILES/i,
  /LIVE_VOICE_MODEL/i,
  /routingPolicy/i,
  /firestore\.rules/i,
  /honeyIntake/i,
  /DYNAMIC_GREETINGS/i
];

const REQUIRED_INVARIANTS_COUNT = AQUA_MUST_INVARIANTS.length || 23;
const MIN_PASS_K_TRIALS = 3;

// ============================================================================
// 1. 3-TIER BLAST-RADIUS POLICY GATE
// ============================================================================

/**
 * Classifies any autonomous swarm change proposal into Tier 0, Tier 1, or Tier 2.
 * Fail-safe: any UX/Prompt/Routing/Model/Cutover/Unknown change ALWAYS requires
 * Tier 2 OmniSwarm Command Center Card v2 approval from Michael or Kara.
 */
function evaluateBlastRadiusPolicy(proposal = {}) {
  const category = String(proposal.category || 'unknown').trim().toLowerCase();
  const targetFiles = Array.isArray(proposal.targetFiles) ? proposal.targetFiles : [];
  const targetAnchor = String(proposal.anchor || '');
  const plannerAgent = String(proposal.plannerAgent || '').trim();
  const verifierAgent = String(proposal.verifierAgent || '').trim();
  const passK = proposal.passKResult || null;

  const touchesSensitiveSurface =
    Boolean(proposal.affectsUx) ||
    Boolean(proposal.affectsPrompt) ||
    Boolean(proposal.affectsRouting) ||
    Boolean(proposal.affectsModel) ||
    TIER_2_MANDATORY_CATEGORIES.has(category) ||
    TIER_2_TARGET_PATH_PATTERNS.some(
      (rx) => rx.test(targetAnchor) || targetFiles.some((f) => rx.test(String(f)))
    );

  // Tier 2 is unconditional for UX / Prompt / Routing / Model / LOA / TechRadar / Cutover
  if (touchesSensitiveSurface) {
    return {
      tier: BLAST_RADIUS_TIERS.TIER_2,
      autoExecute: false,
      canaryPct: 0,
      requiresOmniChatApproval: true,
      targetSpace: OMNI_SWARM_SPACE,
      reason: `High-blast-radius category "${category}" (UX/Prompt/Routing/Model/Governance) ALWAYS requires OmniSwarm Command Center Card v2 approval.`
    };
  }

  // Tier 0: Pure zero-UX operational self-healing
  if (TIER_0_CATEGORIES.has(category)) {
    return {
      tier: BLAST_RADIUS_TIERS.TIER_0,
      autoExecute: true,
      canaryPct: 100,
      requiresOmniChatApproval: false,
      targetSpace: OMNI_SWARM_SPACE,
      reason: `Operational self-heal "${category}" has zero customer-facing UX/routing blast radius.`
    };
  }

  // Tier 1: Backend tuning eligible for 10% canary ONLY after 100% pass^k across all 18 AQUA invariants
  // AND strict Separation of Powers (plannerAgent !== verifierAgent).
  if (TIER_1_CATEGORIES.has(category)) {
    const separationOk =
      Boolean(plannerAgent) &&
      Boolean(verifierAgent) &&
      plannerAgent.toLowerCase() !== verifierAgent.toLowerCase();

    const trials = Number(passK?.k || 0);
    const passedTrials = Number(passK?.passedTrials || 0);
    const invariantsPassed = Number(passK?.invariantsPassed || 0);
    const invariantsTotal = Number(passK?.invariantsTotal || REQUIRED_INVARIANTS_COUNT);
    const passRate = trials > 0 ? passedTrials / trials : 0;

    const passKGatePassed =
      Boolean(passK?.passed) &&
      trials >= MIN_PASS_K_TRIALS &&
      passRate === 1 &&
      invariantsTotal >= REQUIRED_INVARIANTS_COUNT &&
      invariantsPassed === invariantsTotal;

    if (separationOk && passKGatePassed) {
      return {
        tier: BLAST_RADIUS_TIERS.TIER_1,
        autoExecute: true,
        canaryPct: 10,
        requiresOmniChatApproval: false,
        targetSpace: OMNI_SWARM_SPACE,
        passKVerified: true,
        reason: `Tier 1 canary (10%) cleared: 100% pass^${trials} across ${invariantsPassed}/${invariantsTotal} AQUA invariants verified by ${verifierAgent} (independent of ${plannerAgent}).`
      };
    }

    const escalationReasons = [];
    if (!separationOk) {
      escalationReasons.push('Separation of Powers failed (verifier must be distinct from planner)');
    }
    if (!passKGatePassed) {
      escalationReasons.push(
        `100% pass^${MIN_PASS_K_TRIALS} (${REQUIRED_INVARIANTS_COUNT}/${REQUIRED_INVARIANTS_COUNT} AQUA invariants) gate not satisfied`
      );
    }

    return {
      tier: BLAST_RADIUS_TIERS.TIER_2,
      escalatedFromTier: BLAST_RADIUS_TIERS.TIER_1,
      autoExecute: false,
      canaryPct: 0,
      requiresOmniChatApproval: true,
      targetSpace: OMNI_SWARM_SPACE,
      passKVerified: false,
      reason: `Escalated to Tier 2 OmniSwarm approval: ${escalationReasons.join('; ')}.`
    };
  }

  // Fail-safe default: any unknown category goes to Tier 2 Founder Approval
  return {
    tier: BLAST_RADIUS_TIERS.TIER_2,
    autoExecute: false,
    canaryPct: 0,
    requiresOmniChatApproval: true,
    targetSpace: OMNI_SWARM_SPACE,
    reason: `Unclassified change category "${category}" defaults to Tier 2 OmniSwarm Command Center approval (fail-safe).`
  };
}

// ============================================================================
// 2. GOOGLE CHAT CARDS V2 BUILDERS
// ============================================================================

function buildActionParameters(proposalId, decision, extra = {}) {
  const params = [
    { key: 'proposalId', value: String(proposalId) },
    { key: 'decision', value: String(decision) }
  ];
  for (const [key, value] of Object.entries(extra)) {
    if (value !== undefined && value !== null) {
      params.push({ key: String(key), value: String(value) });
    }
  }
  return params;
}

/**
 * Builds the canonical 3-button Interactive Google Chat Card v2 for OmniSwarm
 * Command Center (`spaces/AAQACbeNsSM`):
 *   - Approve & Deploy
 *   - Canary 10% First
 *   - Reject
 */
function buildApprovalCardV2(proposal = {}) {
  const proposalId = proposal.id || `prop_${Date.now()}`;
  const tier = proposal.blastRadiusTier || BLAST_RADIUS_TIERS.TIER_2;
  const category = proposal.category || 'general';
  const planner = proposal.plannerAgent || 'SwarmPlanner';
  const verifier = proposal.verifierAgent || 'OmniFounderVerifier';
  const scoreBadge =
    proposal.impactScore !== undefined && proposal.impactScore !== null
      ? `Impact ${Number(proposal.impactScore).toFixed(1)}/10`
      : `Tier: ${tier}`;

  const widgets = [
    {
      decoratedText: {
        topLabel: 'PROPOSAL SUMMARY',
        text: String(proposal.summary || proposal.title || 'Autonomous swarm optimization proposal'),
        wrapText: true
      }
    },
    {
      decoratedText: {
        topLabel: 'GOVERNANCE & SEPARATION OF POWERS',
        text: `<b>Tier:</b> ${tier}<br><b>Category:</b> ${category}<br><b>Planner:</b> ${planner} → <b>Verifier:</b> ${verifier}`,
        wrapText: true
      }
    }
  ];

  if (proposal.recommendedAction) {
    widgets.push({
      decoratedText: {
        topLabel: 'PROPOSED ACTION / DIFF',
        text: String(proposal.recommendedAction).slice(0, 600),
        wrapText: true
      }
    });
  }

  if (proposal.passKResult) {
    const pk = proposal.passKResult;
    widgets.push({
      decoratedText: {
        topLabel: `AQUA ${REQUIRED_INVARIANTS_COUNT}-INVARIANT PASS^K VERIFICATION`,
        text: `${pk.passed ? '✅ PASS' : '⚠️ ESCALATED'} (${pk.passedTrials || 0}/${pk.k || 0} trials | ${pk.invariantsPassed || 0}/${pk.invariantsTotal || REQUIRED_INVARIANTS_COUNT} invariants)`,
        wrapText: true
      }
    });
  }

  if (proposal.sourceUrl || proposal.draftPrUrl) {
    const linkWidgets = [];
    if (proposal.sourceUrl) {
      linkWidgets.push({
        text: 'Inspect Release Notes',
        onClick: { openLink: { url: String(proposal.sourceUrl) } }
      });
    }
    if (proposal.draftPrUrl) {
      linkWidgets.push({
        text: 'Open GitHub Draft PR',
        onClick: { openLink: { url: String(proposal.draftPrUrl) } }
      });
    }
    widgets.push({ buttonList: { buttons: linkWidgets } });
  }

  // Canonical 3-Button Executive Verification Row
  widgets.push({
    buttonList: {
      buttons: [
        {
          text: 'Approve & Deploy',
          color: { red: 0.06, green: 0.72, blue: 0.5, alpha: 1 },
          onClick: {
            action: {
              function: 'SWARM_APPROVE_DEPLOY',
              parameters: buildActionParameters(proposalId, 'APPROVE_DEPLOY')
            }
          }
        },
        {
          text: 'Canary 10% First',
          color: { red: 0.92, green: 0.01, blue: 0.55, alpha: 1 },
          onClick: {
            action: {
              function: 'SWARM_CANARY_10PCT',
              parameters: buildActionParameters(proposalId, 'CANARY_10PCT')
            }
          }
        },
        {
          text: 'Reject',
          color: { red: 0.86, green: 0.15, blue: 0.15, alpha: 1 },
          onClick: {
            action: {
              function: 'SWARM_REJECT',
              parameters: buildActionParameters(proposalId, 'REJECT')
            }
          }
        }
      ]
    }
  });

  return {
    cardId: `swarm_card_${proposalId}`,
    card: {
      header: {
        title: String(proposal.title || 'OmniSwarm Verification Required'),
        subtitle: `${scoreBadge} • Proposal ${proposalId}`
      },
      sections: [
        {
          header: 'RHIVE Sovereign Telephony OS — Founder Approval Gate',
          widgets
        }
      ]
    }
  };
}

/**
 * Builds the 1-Tap FCC-Mandated LOA E-Signature Interactive Card v2 for PortMaster.
 */
function buildLoaSignatureCardV2({
  proposalId,
  e164,
  wave = 0,
  portOrderSid = 'KW_PENDING',
  losingCarrier = 'JustCall / Bandwidth',
  targetFocDate = 'TBD',
  loaUrl = 'https://console.twilio.com/us1/develop/phone-numbers/port-and-host/port-in'
} = {}) {
  const id = proposalId || `loa_${String(e164 || '').replace(/\D/g, '')}_${Date.now()}`;
  return {
    cardId: `loa_card_${id}`,
    card: {
      header: {
        title: `FCC LOA 1-Tap Signature Ready: ${e164}`,
        subtitle: `Wave ${wave} • Port Order ${portOrderSid}`
      },
      sections: [
        {
          header: 'PortMaster 24/7 Cloud Porting Engine',
          widgets: [
            {
              decoratedText: {
                topLabel: 'PORT-IN SUBMISSION CONFIRMED',
                text: `<b>Number:</b> ${e164}<br><b>Losing Carrier:</b> ${losingCarrier}<br><b>Port Order SID:</b> ${portOrderSid}<br><b>Target FOC:</b> ${targetFocDate}`,
                wrapText: true
              }
            },
            {
              decoratedText: {
                topLabel: 'SINGLE HUMAN STEP REQUIRED',
                text: 'Tap below to sign the FCC-mandated Letter of Authorization (LOA). Once FOC completes, PortMaster will automatically bind Honey Live webhooks, 10DLC, CNAM, SHAKEN/STIR, and Voice Integrity.',
                wrapText: true
              }
            },
            {
              buttonList: {
                buttons: [
                  {
                    text: 'Sign FCC LOA Now',
                    color: { red: 0.92, green: 0.01, blue: 0.55, alpha: 1 },
                    onClick: { openLink: { url: loaUrl } }
                  },
                  {
                    text: 'Approve & Deploy',
                    color: { red: 0.06, green: 0.72, blue: 0.5, alpha: 1 },
                    onClick: {
                      action: {
                        function: 'SWARM_APPROVE_DEPLOY',
                        parameters: buildActionParameters(id, 'APPROVE_DEPLOY', { e164, portOrderSid })
                      }
                    }
                  },
                  {
                    text: 'Reject',
                    color: { red: 0.86, green: 0.15, blue: 0.15, alpha: 1 },
                    onClick: {
                      action: {
                        function: 'SWARM_REJECT',
                        parameters: buildActionParameters(id, 'REJECT', { e164, portOrderSid })
                      }
                    }
                  }
                ]
              }
            }
          ]
        }
      ]
    }
  };
}

/**
 * Builds a locked Card v2 with ZERO interactive buttons after Michael or Kara
 * executes a decision, returned inside `actionResponse: { type: 'UPDATE_MESSAGE' }`.
 */
function buildDecisionLockedCardV2(proposal = {}, { decision, decidedBy, decidedAt, resumeResult } = {}) {
  const proposalId = proposal.id || 'unknown';
  const decisionLabels = {
    APPROVE_DEPLOY: '✅ APPROVED & DEPLOYED',
    CANARY_10PCT: '🧪 CANARY 10% ACTIVE',
    REJECT: '❌ REJECTED'
  };
  const statusBanner = decisionLabels[decision] || `🔒 LOCKED (${decision})`;
  const resumeSummary =
    resumeResult && typeof resumeResult === 'object'
      ? resumeResult.summary || resumeResult.status || JSON.stringify(resumeResult).slice(0, 200)
      : 'Workflow resumed and recorded in swarm_events.';

  return {
    cardId: `swarm_card_${proposalId}_locked`,
    card: {
      header: {
        title: `${statusBanner}: ${proposal.title || proposalId}`,
        subtitle: `Locked by ${decidedBy} at ${decidedAt || new Date().toISOString()}`
      },
      sections: [
        {
          header: 'Decision Recorded — Action Buttons Locked',
          widgets: [
            {
              decoratedText: {
                topLabel: 'PROPOSAL',
                text: String(proposal.summary || proposal.title || proposalId),
                wrapText: true
              }
            },
            {
              decoratedText: {
                topLabel: 'WORKFLOW OUTCOME',
                text: `<b>Decision:</b> ${decision}<br><b>Approver:</b> ${decidedBy}<br><b>Execution:</b> ${resumeSummary}`,
                wrapText: true
              }
            }
          ]
        }
      ]
    }
  };
}

// ============================================================================
// 3. GOOGLE CHAT CLIENT & OMNISWARM COMMAND CENTER DISPATCHER
// ============================================================================

let cachedChatClient = null;

function defaultGetGoogleChatClient() {
  if (cachedChatClient) return cachedChatClient;
  const possibleCredPaths = [
    path.join('/tmp', 'rhive_master_credentials.json'),
    path.join(__dirname, '..', '..', 'config', 'rhive_master_credentials.json')
  ];
  const possibleTokenPaths = [
    path.join('/tmp', 'rhive_chat_token.json'),
    path.join(__dirname, '..', '..', 'config', 'rhive_chat_token.json')
  ];
  const credPath = possibleCredPaths.find((p) => fs.existsSync(p));
  const tokenPath = possibleTokenPaths.find((p) => fs.existsSync(p));

  if (credPath && tokenPath && google) {
    try {
      const credsRaw = JSON.parse(fs.readFileSync(credPath, 'utf8'));
      const creds = credsRaw.installed || credsRaw.web || credsRaw;
      const redirectUri = Array.isArray(creds.redirect_uris) ? creds.redirect_uris[0] : undefined;
      const oAuth2Client = new google.auth.OAuth2(creds.client_id, creds.client_secret, redirectUri);
      oAuth2Client.setCredentials(JSON.parse(fs.readFileSync(tokenPath, 'utf8')));
      cachedChatClient = google.chat({ version: 'v1', auth: oAuth2Client });
      return cachedChatClient;
    } catch (err) {
      console.warn('[OmniChat] Google Chat client init warning:', err.message);
    }
  }
  return null;
}

/**
 * Dispatches text + Interactive Cards v2 strictly to OmniSwarm Command Center (`spaces/AAQACbeNsSM`).
 * Refuses to post to blocked spaces (`spaces/AAQA_y6BMAI`, `spaces/AAQAM7z6EAk`).
 */
async function postToOmniSwarm({
  text = '',
  cardsV2 = [],
  targetSpace = OMNI_SWARM_SPACE,
  getGoogleChatClient = defaultGetGoogleChatClient,
  fallbackWebhookUrl = process.env.OMNI_SWARM_WEBHOOK_URL || process.env.GOOGLE_CHAT_WEBHOOK_URL || '',
  axiosClient = axios,
  httpFetch = typeof fetch === 'function' ? fetch : null
} = {}) {
  const resolvedSpace = BLOCKED_CHAT_SPACES.has(targetSpace) ? OMNI_SWARM_SPACE : (targetSpace || OMNI_SWARM_SPACE);
  const requestBody = {};
  if (text) requestBody.text = text;
  if (Array.isArray(cardsV2) && cardsV2.length > 0) requestBody.cardsV2 = cardsV2;

  // 1. Primary Google Chat API
  try {
    const chat = typeof getGoogleChatClient === 'function' ? getGoogleChatClient() : null;
    if (chat?.spaces?.messages?.create) {
      const res = await chat.spaces.messages.create({
        parent: resolvedSpace,
        requestBody
      });
      return {
        dispatched: true,
        channel: resolvedSpace,
        transport: 'google_chat_api',
        messageName: res?.data?.name || null
      };
    }
  } catch (err) {
    console.warn(`[OmniChat] Google Chat API dispatch warning on ${resolvedSpace}:`, err.message);
  }

  // 2. Secondary Webhook fallback (strictly blocking banned spaces)
  if (
    fallbackWebhookUrl &&
    !fallbackWebhookUrl.includes('AAQA_y6BMAI') &&
    !fallbackWebhookUrl.includes('AAQAM7z6EAk')
  ) {
    try {
      if (axiosClient && typeof axiosClient.post === 'function') {
        const res = await axiosClient.post(fallbackWebhookUrl, requestBody);
        return {
          dispatched: true,
          channel: resolvedSpace,
          transport: 'webhook_fallback',
          messageName: res?.data?.name || null
        };
      }
      if (typeof httpFetch === 'function') {
        const res = await httpFetch(fallbackWebhookUrl, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(requestBody)
        });
        if (res.ok) {
          const data = typeof res.json === 'function' ? await res.json().catch(() => ({})) : {};
          return {
            dispatched: true,
            channel: resolvedSpace,
            transport: 'webhook_fetch_fallback',
            messageName: data?.name || null
          };
        }
      }
    } catch (whErr) {
      console.warn('[OmniChat] Fallback webhook dispatch error:', whErr.message);
    }
  }

  return {
    dispatched: false,
    channel: resolvedSpace,
    reason: 'no_chat_transport_available',
    payloadPreview: { text, cardCount: cardsV2.length }
  };
}

// ============================================================================
// 4. APPROVER AUTHORIZATION & PROPOSAL ATOMIC STORE ADAPTER
// ============================================================================

function normalizeEmail(email) {
  return String(email || '').trim().toLowerCase();
}

function isAuthorizedApprover(user = {}) {
  const email = normalizeEmail(user?.email);
  return Boolean(email && AUTHORIZED_APPROVER_EMAILS.has(email));
}

function extractActionParams(event = {}) {
  const out = {};
  const paramSources = [
    event?.action?.parameters,
    event?.common?.parameters,
    event?.chat?.buttonClickedPayload?.action?.parameters
  ];
  for (const src of paramSources) {
    if (Array.isArray(src)) {
      for (const item of src) {
        if (item && item.key) out[item.key] = item.value;
      }
    } else if (src && typeof src === 'object') {
      Object.assign(out, src);
    }
  }

  const actionMethod =
    event?.action?.actionMethodName ||
    event?.common?.invokedFunction ||
    event?.action?.function ||
    '';

  if (!out.decision) {
    if (actionMethod === 'SWARM_APPROVE_DEPLOY') out.decision = 'APPROVE_DEPLOY';
    else if (actionMethod === 'SWARM_CANARY_10PCT') out.decision = 'CANARY_10PCT';
    else if (actionMethod === 'SWARM_REJECT') out.decision = 'REJECT';
  }
  return {
    proposalId: out.proposalId || '',
    decision: out.decision || '',
    actionMethod,
    extra: out
  };
}

/**
 * Atomically transitions `swarm_proposals/{proposalId}` from `pending` to decided.
 * Uses Firestore Transaction with `.update()` (ZERO `.set()`, ZERO hard delete!)
 * or injected test store.
 */
async function atomicallyDecideProposal({ store = null, proposalId, decision, decidedBy }) {
  const now = new Date().toISOString();
  const statusMap = {
    APPROVE_DEPLOY: 'approved_deploy',
    CANARY_10PCT: 'approved_canary_10pct',
    REJECT: 'rejected'
  };
  const nextStatus = statusMap[decision] || 'decided';

  if (store && typeof store.decideProposalAtomic === 'function') {
    return await store.decideProposalAtomic({ proposalId, decision, nextStatus, decidedBy, decidedAt: now });
  }

  const db = initFirestore();
  if (!db) {
    return {
      ok: false,
      code: 'STORE_UNAVAILABLE',
      error: 'Firestore unavailable and no custom store injected.'
    };
  }

  const docRef = db.collection('swarm_proposals').doc(String(proposalId));
  return await db.runTransaction(async (tx) => {
    const snap = await tx.get(docRef);
    if (!snap.exists || snap.data()?.isDeleted === true) {
      return { ok: false, code: 'NOT_FOUND', error: `Proposal ${proposalId} not found.` };
    }
    const current = snap.data();
    if (current.status !== 'pending') {
      return {
        ok: false,
        code: 'ALREADY_DECIDED',
        proposal: current,
        error: `Proposal ${proposalId} already decided (${current.status} by ${current.decidedBy || 'unknown'}).`
      };
    }

    const patch = {
      status: nextStatus,
      decision,
      decidedBy,
      decidedAt: now,
      updatedAt: now
    };
    tx.update(docRef, patch);
    return {
      ok: true,
      code: 'DECIDED',
      proposal: { ...current, ...patch }
    };
  });
}

async function appendChatAuditEvent({ store = null, eventType, details = {} }) {
  const now = new Date().toISOString();
  const eventId = `evt_chat_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
  const record = {
    id: eventId,
    eventType,
    agent: 'OmniChatWebhook',
    space: OMNI_SWARM_SPACE,
    details,
    timestamp: now,
    isDeleted: false
  };

  if (store && typeof store.appendEvent === 'function') {
    return await store.appendEvent(record);
  }
  try {
    return await createDocument('swarm_events', eventId, record);
  } catch (_) {
    return record;
  }
}

// ============================================================================
// 5. INTERACTIVE `/api/v2/chat/webhook` HANDLER (`CARD_CLICKED` + `MESSAGE`)
// ============================================================================

function createOmniChatWebhookHandler({
  store = null,
  orchestrator = null,
  onResumeWorkflow = null
} = {}) {
  return async function handleChatWebhookEvent(event = {}) {
    const eventType = String(event.type || '').toUpperCase();
    const user = event.user || {};
    const userEmail = normalizeEmail(user.email);
    const spaceName = event?.space?.name || OMNI_SWARM_SPACE;

    // Guard against blocked spaces
    if (BLOCKED_CHAT_SPACES.has(spaceName)) {
      return {
        authorized: false,
        status: 'BLOCKED_SPACE',
        text: `⛔ OmniSwarm interactive actions are restricted to ${OMNI_SWARM_SPACE}.`
      };
    }

    // ------------------------------------------------------------------------
    // EVENT 1: CARD_CLICKED (3-Button Governance Decision)
    // ------------------------------------------------------------------------
    if (eventType === 'CARD_CLICKED') {
      const { proposalId, decision } = extractActionParams(event);

      // Strict Founder Authorization Check (Michael & Kara ONLY)
      if (!isAuthorizedApprover(user)) {
        await appendChatAuditEvent({
          store,
          eventType: 'UNAUTHORIZED_CARD_CLICK',
          details: {
            attemptedBy: userEmail || user.name || 'anonymous',
            proposalId,
            decision,
            spaceName
          }
        });
        return {
          authorized: false,
          status: 'REJECTED_UNAUTHORIZED',
          proposalId,
          privateMessageViewer: user,
          text: `⛔ Unauthorized approver (${userEmail || 'unknown'}). Only michael@rhiveconstruction.com or kara@rhiveconstruction.com may execute OmniSwarm decisions.`
        };
      }

      if (!proposalId || !['APPROVE_DEPLOY', 'CANARY_10PCT', 'REJECT'].includes(decision)) {
        return {
          authorized: true,
          status: 'INVALID_ACTION',
          text: `⚠️ Invalid OmniSwarm card payload (proposalId="${proposalId}", decision="${decision}").`
        };
      }

      // Atomic transition of swarm_proposals/{proposalId}
      const txRes = await atomicallyDecideProposal({
        store,
        proposalId,
        decision,
        decidedBy: userEmail
      });

      if (!txRes.ok) {
        if (txRes.code === 'ALREADY_DECIDED' && txRes.proposal) {
          const lockedCard = buildDecisionLockedCardV2(txRes.proposal, {
            decision: txRes.proposal.decision,
            decidedBy: txRes.proposal.decidedBy,
            decidedAt: txRes.proposal.decidedAt,
            resumeResult: { summary: 'Decision previously finalized — duplicate click ignored.' }
          });
          return {
            authorized: true,
            status: 'ALREADY_DECIDED',
            proposalId,
            actionResponse: { type: 'UPDATE_MESSAGE' },
            cardsV2: [lockedCard]
          };
        }
        return {
          authorized: true,
          status: txRes.code || 'ERROR',
          proposalId,
          text: `⚠️ Could not apply decision for ${proposalId}: ${txRes.error}`
        };
      }

      const decidedProposal = txRes.proposal;
      let resumeResult = { status: 'no_resumer_attached', summary: `Recorded ${decision} for ${proposalId}.` };

      // Resume waiting workflow via orchestrator or custom callback
      try {
        if (typeof onResumeWorkflow === 'function') {
          resumeResult = await onResumeWorkflow(decidedProposal, decision, userEmail);
        } else if (orchestrator && typeof orchestrator.resumeProposal === 'function') {
          resumeResult = await orchestrator.resumeProposal(proposalId, decision, userEmail, decidedProposal);
        }
      } catch (resumeErr) {
        resumeResult = {
          status: 'resume_error',
          error: resumeErr.message,
          summary: `Decision saved, but workflow resume reported: ${resumeErr.message}`
        };
      }

      await appendChatAuditEvent({
        store,
        eventType: 'PROPOSAL_DECIDED',
        details: {
          proposalId,
          decision,
          decidedBy: userEmail,
          resumeStatus: resumeResult?.status || 'ok'
        }
      });

      const lockedCard = buildDecisionLockedCardV2(decidedProposal, {
        decision,
        decidedBy: userEmail,
        decidedAt: decidedProposal.decidedAt,
        resumeResult
      });

      return {
        authorized: true,
        status: 'DECIDED',
        proposalId,
        decision,
        decidedBy: userEmail,
        resumed: true,
        resumeResult,
        actionResponse: { type: 'UPDATE_MESSAGE' },
        text: `${decision === 'REJECT' ? '❌' : '✅'} Proposal \`${proposalId}\` marked \`${decision}\` by ${userEmail}. Buttons locked.`,
        cardsV2: [lockedCard]
      };
    }

    // ------------------------------------------------------------------------
    // EVENT 2: MESSAGE (Executive Chat Commands in OmniSwarm Command Center)
    // ------------------------------------------------------------------------
    if (eventType === 'MESSAGE') {
      const rawText = String(event?.message?.argumentText || event?.message?.text || '').trim();
      const cmd = rawText.replace(/^\/+/, '').trim().toLowerCase();

      if (!isAuthorizedApprover(user)) {
        await appendChatAuditEvent({
          store,
          eventType: 'UNAUTHORIZED_CHAT_COMMAND',
          details: { attemptedBy: userEmail || user.name || 'anonymous', command: cmd.slice(0, 80) }
        });
        return {
          authorized: false,
          status: 'REJECTED_UNAUTHORIZED',
          text: '⛔ OmniSwarm Command Center commands are restricted to Michael & Kara (@rhiveconstruction.com).'
        };
      }

      if (cmd === 'pause' || cmd === 'kill-switch on' || cmd === 'killswitch on') {
        if (orchestrator && typeof orchestrator.setKillSwitch === 'function') {
          await orchestrator.setKillSwitch(true, userEmail);
        }
        return {
          authorized: true,
          status: 'KILL_SWITCH_ENABLED',
          text: `🛑 OmniSwarm autonomous auto-fixes PAUSED by ${userEmail}. Read-only monitoring remains active.`
        };
      }

      if (cmd === 'resume' || cmd === 'kill-switch off' || cmd === 'killswitch off') {
        if (orchestrator && typeof orchestrator.setKillSwitch === 'function') {
          await orchestrator.setKillSwitch(false, userEmail);
        }
        return {
          authorized: true,
          status: 'KILL_SWITCH_DISABLED',
          text: `🟢 OmniSwarm autonomous loop RESUMED by ${userEmail}.`
        };
      }

      if (cmd.startsWith('status') || cmd === '' || cmd === 'help') {
        const snapshot =
          orchestrator && typeof orchestrator.getStatusSnapshot === 'function'
            ? await orchestrator.getStatusSnapshot()
            : { mode: 'BUILD_AND_PORTING', pendingProposalsCount: 0 };

        return {
          authorized: true,
          status: 'OK',
          text:
            `🛰️ *RHIVE OmniSwarm Command Center* (\`${OMNI_SWARM_SPACE}\`)\n` +
            `• *Mode:* \`${snapshot.mode || 'BUILD_AND_PORTING'}\`\n` +
            `• *Kill Switch:* \`${snapshot.killSwitch ? 'PAUSED' : 'ACTIVE'}\`\n` +
            `• *Auto-Fixes Today:* \`${snapshot.circuitBreakers?.autoFixesToday ?? 0}/${snapshot.circuitBreakers?.maxAutoFixesPerDay ?? 5}\`\n` +
            `• *Draft PRs Today:* \`${snapshot.circuitBreakers?.draftPrsToday ?? 0}/${snapshot.circuitBreakers?.maxDraftPrsPerDay ?? 3}\`\n` +
            `• *Pending Tier-2 Approvals:* \`${snapshot.pendingProposalsCount ?? 0}\`\n` +
            `_Commands:_ \`status\` | \`pause\` | \`resume\``
        };
      }

      return {
        authorized: true,
        status: 'UNRECOGNIZED_COMMAND',
        text: `🤖 OmniSwarm received \`${rawText.slice(0, 80)}\`. Available commands: \`status\`, \`pause\`, \`resume\`.`
      };
    }

    return {
      authorized: isAuthorizedApprover(user),
      status: 'IGNORED_EVENT',
      text: `Event type "${eventType || 'UNKNOWN'}" acknowledged.`
    };
  };
}

module.exports = {
  OMNI_SWARM_SPACE,
  BLOCKED_CHAT_SPACES,
  MICHAEL_USER_MENTION,
  KARA_USER_MENTION,
  AUTHORIZED_APPROVER_EMAILS,
  BLAST_RADIUS_TIERS,
  TIER_0_CATEGORIES,
  TIER_1_CATEGORIES,
  TIER_2_MANDATORY_CATEGORIES,
  REQUIRED_INVARIANTS_COUNT,
  MIN_PASS_K_TRIALS,
  isAuthorizedApprover,
  evaluateBlastRadiusPolicy,
  buildApprovalCardV2,
  buildLoaSignatureCardV2,
  buildDecisionLockedCardV2,
  postToOmniSwarm,
  createOmniChatWebhookHandler,
  // Helpers exposed for testing/integration
  extractActionParams,
  atomicallyDecideProposal,
  defaultGetGoogleChatClient,
  safeUpsert,
  patchDocument
};
