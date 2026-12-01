/**
 * ============================================================================
 * RHIVE TELEPHONY OS - TECHRADAR 24/7 VENDOR & API CHANGELOG WATCHDOG
 * ============================================================================
 * Autonomously tracks external platform updates so RHIVE Sovereign Telephony OS
 * stays ahead of breaking changes, latency upgrades, and cost reductions:
 *   - Twilio Changelog (`https://www.twilio.com/changelog/rss`)
 *   - Google Cloud Release Notes (`https://cloud.google.com/feeds/gcp-release-notes.xml`)
 *   - Gemini / Vertex AI Release Notes (`https://cloud.google.com/feeds/vertex-ai-release-notes.xml`)
 *   - Android Jetpack / Glance Releases (`https://developer.android.com/feeds/androidx-release-notes.xml`)
 *   - Chrome Extensions / Chrome Developers (`https://developer.chrome.com/static/blog/feed.xml`)
 *
 * Pipeline:
 *   1. Fetch live RSS 2.0 & Atom 1.0 XML feeds (zero external XML deps).
 *   2. Compute deterministic SHA-256 entry hash & deduplicate against Firestore
 *      `tech_radar_seen/{entryHash}` (User Rule [3]: safeUpsert, zero .set()).
 *   3. Score semantic impact 1–10 against RHIVE's stack via Gemini JSON:
 *      (`BREAKING_CHANGE`, `COST_REDUCTION`, `LATENCY_UPGRADE`, `NEW_CAPABILITY`).
 *   4. For impactScore >= 7.0:
 *        - Emit Tier-2 3-button verification Card v2 into OmniSwarm Command Center
 *          (`spaces/AAQACbeNsSM`).
 *        - Generate optional GitHub Draft PR payload (respecting hard circuit
 *          breaker `MAX_DRAFT_PRS_PER_DAY = 3`).
 * ============================================================================
 */

const crypto = require('crypto');
const {
  GOLDFISH_MODEL,
  FALLBACK_AUDIT_MODEL,
  generateWithModelFallback
} = require('../../services/decisionsAuditor');
const {
  OMNI_SWARM_SPACE,
  MICHAEL_USER_MENTION,
  BLAST_RADIUS_TIERS,
  buildApprovalCardV2,
  postToOmniSwarm
} = require('./omniChatWebhook');
const { createInMemorySwarmStore } = require('./swarmOrchestrator');

// ============================================================================
// MONITORED VENDOR FEEDS & RHIVE STACK PROFILE
// ============================================================================

const TECH_RADAR_FEEDS = Object.freeze([
  {
    id: 'twilio-changelog',
    vendor: 'Twilio',
    url: 'https://www.twilio.com/changelog/rss',
    stackFocus: 'Twilio Voice, Media Streams, Porting API v1, A2P 10DLC, TrustHub, Voice JS SDK v2'
  },
  {
    id: 'gcp-release-notes',
    vendor: 'Google Cloud',
    url: 'https://cloud.google.com/feeds/gcp-release-notes.xml',
    stackFocus: 'Cloud Run, Firestore, Cloud Scheduler, Secret Manager, IAM, VPC'
  },
  {
    id: 'vertex-gemini-releases',
    vendor: 'Gemini / Vertex AI',
    url: 'https://cloud.google.com/feeds/vertex-ai-release-notes.xml',
    stackFocus: 'Gemini Live API, gemini-3.8-live, gemini-4-neon, Decisions API, @google/genai'
  },
  {
    id: 'android-jetpack-glance',
    vendor: 'Android Jetpack / Glance',
    url: 'https://developer.android.com/feeds/androidx-release-notes.xml',
    stackFocus: 'Android Pixel Glance Widgets, FCM high-priority VoIP push, TelecomManager'
  },
  {
    id: 'chrome-extensions-dev',
    vendor: 'Chrome Developers',
    url: 'https://developer.chrome.com/static/blog/feed.xml',
    stackFocus: 'Chrome WebRTC, AudioContext, MediaRecorder, Manifest V3 Extensions'
  }
]);

const IMPACT_CATEGORIES = Object.freeze([
  'BREAKING_CHANGE',
  'COST_REDUCTION',
  'LATENCY_UPGRADE',
  'NEW_CAPABILITY',
  'IRRELEVANT'
]);

const HIGH_IMPACT_THRESHOLD = 7.0;

// ============================================================================
// 1. ZERO-DEPENDENCY RSS 2.0 & ATOM 1.0 PARSER
// ============================================================================

function decodeXmlEntities(str = '') {
  return String(str || '')
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function extractTagContent(block, tagName) {
  const rx = new RegExp(`<${tagName}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${tagName}>`, 'i');
  const m = block.match(rx);
  return m ? decodeXmlEntities(m[1]) : '';
}

function extractAtomLink(block) {
  const hrefMatch = block.match(/<link[^>]*\bhref=["']([^"']+)["'][^>]*\/?>/i);
  if (hrefMatch) return hrefMatch[1].trim();
  return extractTagContent(block, 'link');
}

function computeEntryHash(feedId, guidOrLink, title) {
  const canonical = `${String(feedId || '').trim()}|${String(guidOrLink || '').trim()}|${String(title || '').trim()}`;
  return crypto.createHash('sha256').update(canonical).digest('hex').slice(0, 32);
}

/**
 * Parses RSS 2.0 (`<item>`) or Atom 1.0 (`<entry>`) XML feeds cleanly.
 */
function parseFeedXml(xmlText = '', feedMeta = {}) {
  const xml = String(xmlText || '');
  const entries = [];

  const itemBlocks = xml.match(/<item\b[\s\S]*?<\/item>/gi) || [];
  const atomBlocks = itemBlocks.length === 0 ? (xml.match(/<entry\b[\s\S]*?<\/entry>/gi) || []) : [];
  const blocks = itemBlocks.length > 0 ? itemBlocks : atomBlocks;
  const format = itemBlocks.length > 0 ? 'rss' : 'atom';

  for (const block of blocks) {
    const title = extractTagContent(block, 'title');
    const link = format === 'atom' ? extractAtomLink(block) : extractTagContent(block, 'link');
    const guid =
      format === 'atom'
        ? extractTagContent(block, 'id') || link
        : extractTagContent(block, 'guid') || link;
    const publishedAt =
      format === 'atom'
        ? extractTagContent(block, 'updated') || extractTagContent(block, 'published')
        : extractTagContent(block, 'pubDate') || extractTagContent(block, 'dc:date');
    const summary =
      extractTagContent(block, 'description') ||
      extractTagContent(block, 'summary') ||
      extractTagContent(block, 'content');

    if (!title && !link) continue;

    const entryHash = computeEntryHash(feedMeta.id || 'feed', guid || link, title);
    entries.push({
      entryHash,
      feedId: feedMeta.id || 'unknown',
      vendor: feedMeta.vendor || 'Unknown',
      title,
      link,
      guid,
      publishedAt,
      summary: summary.slice(0, 1200)
    });
  }

  return entries;
}

// ============================================================================
// 2. SEMANTIC IMPACT SCORER (GEMINI STRUCTURED JSON + DETERMINISTIC FALLBACK)
// ============================================================================

function heuristicScoreEntry(entry = {}) {
  const text = `${entry.title || ''} ${entry.summary || ''}`.toLowerCase();

  const rhiveCoreHit =
    /\b(twilio|voice|media stream|porting|10dlc|trusthub|shaken|stir|cnam|cloud run|firestore|gemini|live api|webrtc|mediarecorder|glance|fcm|node\s*22)\b/.test(
      text
    );
  const breakingHit =
    /\b(deprecat|breaking|sunset|end of life|eol|removed|mandatory migration|security vulnerability|cve|api v\d+ shutdown)\b/.test(
      text
    );
  const costHit =
    /\b(price reduction|pricing drop|free tier|lower cost|cost reduction|billing change|cpu throttling|cheaper)\b/.test(
      text
    );
  const latencyHit =
    /\b(lower latency|faster ttfa|sub-100ms|barge-in|audio codec|streaming latency|cold start|websocket)\b/.test(
      text
    );

  if (rhiveCoreHit && breakingHit) {
    return {
      impactScore: 9.2,
      category: 'BREAKING_CHANGE',
      affectedComponents: [entry.vendor || 'Platform'],
      summary: `Potential breaking change affecting RHIVE telephony stack: ${entry.title}`,
      recommendedAction: `Audit RHIVE integration against "${entry.title}" and prepare compatibility patch.`
    };
  }
  if (rhiveCoreHit && costHit) {
    return {
      impactScore: 8.1,
      category: 'COST_REDUCTION',
      affectedComponents: [entry.vendor || 'Platform'],
      summary: `Direct FinOps cost reduction opportunity: ${entry.title}`,
      recommendedAction: `Evaluate cost reduction "${entry.title}" in staging and update Cloud Run / Twilio configuration.`
    };
  }
  if (rhiveCoreHit && latencyHit) {
    return {
      impactScore: 7.8,
      category: 'LATENCY_UPGRADE',
      affectedComponents: [entry.vendor || 'Platform'],
      summary: `Voice/runtime latency improvement relevant to Honey Live: ${entry.title}`,
      recommendedAction: `Benchmark latency upgrade "${entry.title}" against 18 AQUA Must-Invariants.`
    };
  }
  if (rhiveCoreHit) {
    return {
      impactScore: 5.5,
      category: 'NEW_CAPABILITY',
      affectedComponents: [entry.vendor || 'Platform'],
      summary: `Moderate RHIVE stack update: ${entry.title}`,
      recommendedAction: `Monitor capability update "${entry.title}" during next quarterly review.`
    };
  }
  return {
    impactScore: 2.0,
    category: 'IRRELEVANT',
    affectedComponents: [],
    summary: `Low relevance to RHIVE Sovereign Telephony OS: ${entry.title}`,
    recommendedAction: 'No action required.'
  };
}

async function scoreEntryImpact({ entry, aiClient = null } = {}) {
  if (aiClient) {
    const prompt = `You are TechRadar, the 24/7 Cloud Platform Watchdog for RHIVE Sovereign Telephony OS.
RHIVE STACK: Node 22 CommonJS on GCP Cloud Run (us-central1, --cpu-throttling), Firestore, Cloud Scheduler, Gemini Live API (gemini-3.8-live / gemini-4-neon / Decisions API), Twilio Voice/SMS/Porting v1/A2P 10DLC/TrustHub/Voice JS SDK v2, React 19 Chrome WebRTC MediaRecorder cockpit, Android Pixel Glance widgets + FCM push.

Score the semantic impact of this vendor changelog entry from 1.0 to 10.0.
Return ONLY valid JSON:
{
  "impactScore": 1.0 to 10.0,
  "category": "BREAKING_CHANGE" | "COST_REDUCTION" | "LATENCY_UPGRADE" | "NEW_CAPABILITY" | "IRRELEVANT",
  "affectedComponents": ["component1"],
  "summary": "concise 1-2 sentence executive impact summary",
  "recommendedAction": "specific actionable engineering recommendation"
}

VENDOR: ${entry.vendor}
TITLE: ${entry.title}
LINK: ${entry.link}
SUMMARY: ${entry.summary}`;

    const res = await generateWithModelFallback(
      aiClient,
      [GOLDFISH_MODEL, FALLBACK_AUDIT_MODEL],
      {
        contents: prompt,
        config: { responseMimeType: 'application/json' }
      }
    );

    if (res.ok && res.text) {
      try {
        const parsed = JSON.parse(res.text);
        const score = Math.min(10, Math.max(1, Number(parsed.impactScore ?? 1)));
        const cat = IMPACT_CATEGORIES.includes(parsed.category) ? parsed.category : 'NEW_CAPABILITY';
        return {
          impactScore: Math.round(score * 10) / 10,
          category: cat,
          affectedComponents: Array.isArray(parsed.affectedComponents) ? parsed.affectedComponents : [],
          summary: String(parsed.summary || entry.title),
          recommendedAction: String(parsed.recommendedAction || 'Review vendor changelog.'),
          modelUsed: res.modelUsed
        };
      } catch (_) {
        // Fall back to deterministic heuristic scorer
      }
    }
  }

  return {
    ...heuristicScoreEntry(entry),
    modelUsed: 'deterministic-heuristic-fallback'
  };
}

// ============================================================================
// 3. GITHUB DRAFT PR PAYLOAD BUILDER
// ============================================================================

function buildDraftPrPayload({ entry, score, proposalId, repo = 'Michaelrhive/RHIVE-Telephony' } = {}) {
  const slug = String(entry.title || 'update')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 36);
  const branchName = `swarm/tech-radar-${entry.entryHash.slice(0, 8)}-${slug}`;

  return {
    repo,
    base: 'main',
    head: branchName,
    draft: true,
    title: `[TechRadar ${score.category} ${score.impactScore}/10] ${entry.vendor}: ${entry.title}`.slice(0, 120),
    labels: ['omni-swarm', 'tech-radar', score.category.toLowerCase()],
    body: [
      `## 🛰️ RHIVE TechRadar Autonomous Proposal (\`${proposalId}\`)`,
      `- **Vendor:** ${entry.vendor}`,
      `- **Category:** \`${score.category}\``,
      `- **Impact Score:** \`${score.impactScore}/10\``,
      `- **Source:** ${entry.link || 'N/A'}`,
      `- **Affected Components:** ${(score.affectedComponents || []).join(', ') || 'Core Telephony Stack'}`,
      ``,
      `### Impact Summary`,
      score.summary,
      ``,
      `### Recommended Engineering Action`,
      score.recommendedAction,
      ``,
      `> **Governance:** Tier-2 Founder Approval required in OmniSwarm Command Center (\`${OMNI_SWARM_SPACE}\`) before merge or production deployment.`
    ].join('\n')
  };
}

// ============================================================================
// 4. TECHRADAR AGENT FACTORY
// ============================================================================

function createTechRadarAgent({
  store = null,
  orchestrator = null,
  aiClient = null,
  httpFetch = fetch,
  feeds = TECH_RADAR_FEEDS,
  chatDispatcher = postToOmniSwarm,
  highImpactThreshold = HIGH_IMPACT_THRESHOLD,
  maxEntriesPerFeed = 10,
  nowFn = () => Date.now()
} = {}) {
  const resolvedStore = store || orchestrator?.store || createInMemorySwarmStore();

  async function pollTechRadar({ emitDraftPrPayload = true } = {}) {
    const feedResults = [];
    const newEntriesProcessed = [];
    const highImpactProposals = [];
    let skippedSeenCount = 0;

    for (const feed of feeds) {
      let xmlText = '';
      try {
        const res = await httpFetch(feed.url, {
          headers: { 'User-Agent': 'RHIVE-OmniSwarm-TechRadar/2.0' }
        });
        if (!res.ok) {
          feedResults.push({ feedId: feed.id, ok: false, status: res.status, entriesFound: 0 });
          continue;
        }
        xmlText = typeof res.text === 'function' ? await res.text() : String(res.data || '');
      } catch (err) {
        feedResults.push({ feedId: feed.id, ok: false, error: err.message, entriesFound: 0 });
        continue;
      }

      const parsedEntries = parseFeedXml(xmlText, feed).slice(0, maxEntriesPerFeed);
      feedResults.push({ feedId: feed.id, ok: true, entriesFound: parsedEntries.length });

      for (const entry of parsedEntries) {
        // Deduplicate against Firestore `tech_radar_seen/{entryHash}`
        const seen = await resolvedStore.getDoc('tech_radar_seen', entry.entryHash);
        if (seen) {
          skippedSeenCount += 1;
          continue;
        }

        // Score semantic impact 1-10 against RHIVE stack
        const score = await scoreEntryImpact({ entry, aiClient });
        const nowIso = new Date(nowFn()).toISOString();

        // Record as seen in `tech_radar_seen` (User Rule [3] safeUpsert, zero .set())
        await resolvedStore.safeUpsertDoc('tech_radar_seen', entry.entryHash, {
          id: entry.entryHash,
          entryHash: entry.entryHash,
          feedId: entry.feedId,
          vendor: entry.vendor,
          title: entry.title,
          link: entry.link,
          publishedAt: entry.publishedAt,
          impactScore: score.impactScore,
          category: score.category,
          summary: score.summary,
          seenAt: nowIso,
          isDeleted: false
        });

        const itemResult = { entry, score, proposed: false };
        newEntriesProcessed.push(itemResult);

        // Emit Tier-2 Verification Card v2 to OmniSwarm Command Center if impactScore >= 7.0
        if (score.impactScore >= highImpactThreshold) {
          const proposalId = `radar_${entry.entryHash.slice(0, 10)}_${nowFn()}`;

          // Optional GitHub Draft PR payload gated by MAX_DRAFT_PRS_PER_DAY = 3 circuit breaker
          let draftPrPayload = null;
          let draftPrBlockedReason = null;
          if (emitDraftPrPayload) {
            let cbAllowed = true;
            if (orchestrator && typeof orchestrator.checkCircuitBreaker === 'function') {
              const cb = await orchestrator.checkCircuitBreaker({ kind: 'draft_pr' });
              cbAllowed = cb.allowed;
              if (!cb.allowed) draftPrBlockedReason = cb.reason;
            }
            if (cbAllowed) {
              draftPrPayload = buildDraftPrPayload({ entry, score, proposalId });
              if (orchestrator && typeof orchestrator.recordCircuitBreakerUsage === 'function') {
                await orchestrator.recordCircuitBreakerUsage({ kind: 'draft_pr', spendUsd: 0 });
              }
            }
          }

          const proposalDoc = {
            id: proposalId,
            title: `[${score.category}] ${entry.vendor}: ${entry.title}`,
            summary: score.summary,
            category: 'tech_radar_upgrade',
            blastRadiusTier: BLAST_RADIUS_TIERS.TIER_2,
            plannerAgent: 'TechRadar',
            verifierAgent: 'OmniFounderVerifier',
            workflowType: 'apply_tech_radar_upgrade',
            impactScore: score.impactScore,
            radarCategory: score.category,
            affectedComponents: score.affectedComponents,
            recommendedAction: score.recommendedAction,
            sourceUrl: entry.link,
            draftPrPayload,
            draftPrBlockedReason,
            payload: {
              entryHash: entry.entryHash,
              vendor: entry.vendor,
              sourceUrl: entry.link,
              draftPrPayload
            },
            status: 'pending',
            isDeleted: false
          };

          await resolvedStore.safeUpsertDoc('swarm_proposals', proposalId, proposalDoc);
          const cardV2 = buildApprovalCardV2(proposalDoc);

          const chatDispatch =
            typeof chatDispatcher === 'function'
              ? await chatDispatcher({
                  targetSpace: OMNI_SWARM_SPACE,
                  text:
                    `📡 *TECHRADAR HIGH-IMPACT ALERT (${score.impactScore}/10 ${score.category})* ${MICHAEL_USER_MENTION}\n` +
                    `*${entry.vendor}:* ${entry.title}${draftPrPayload ? ' _(Draft PR payload staged)_' : ''}`,
                  cardsV2: [cardV2]
                })
              : { dispatched: false };

          await resolvedStore.safeUpsertDoc('swarm_events', `evt_${proposalId}`, {
            eventType: 'TECH_RADAR_PROPOSAL_EMITTED',
            agent: 'TechRadar',
            tier: BLAST_RADIUS_TIERS.TIER_2,
            proposalId,
            details: {
              entryHash: entry.entryHash,
              vendor: entry.vendor,
              impactScore: score.impactScore,
              category: score.category,
              hasDraftPrPayload: Boolean(draftPrPayload),
              draftPrBlockedReason
            },
            timestamp: nowIso,
            isDeleted: false
          });

          itemResult.proposed = true;
          itemResult.proposalId = proposalId;
          itemResult.draftPrPayload = draftPrPayload;
          itemResult.draftPrBlockedReason = draftPrBlockedReason;
          itemResult.cardV2 = cardV2;
          itemResult.chatDispatch = chatDispatch;
          highImpactProposals.push(itemResult);
        }
      }
    }

    return {
      ok: true,
      feedsPolled: feeds.length,
      feedResults,
      newEntriesCount: newEntriesProcessed.length,
      skippedSeenCount,
      highImpactCount: highImpactProposals.length,
      newEntries: newEntriesProcessed,
      highImpactProposals
    };
  }

  return {
    TECH_RADAR_FEEDS: feeds,
    HIGH_IMPACT_THRESHOLD: highImpactThreshold,
    parseFeedXml,
    scoreEntryImpact: (entry) => scoreEntryImpact({ entry, aiClient }),
    buildDraftPrPayload,
    pollTechRadar
  };
}

module.exports = {
  TECH_RADAR_FEEDS,
  IMPACT_CATEGORIES,
  HIGH_IMPACT_THRESHOLD,
  computeEntryHash,
  parseFeedXml,
  heuristicScoreEntry,
  scoreEntryImpact,
  buildDraftPrPayload,
  createTechRadarAgent
};
