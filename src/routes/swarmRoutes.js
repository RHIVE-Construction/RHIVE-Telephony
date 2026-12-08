/**
 * ============================================================================
 * RHIVE TELEPHONY OS - CLOUD SWARM EXPRESS ROUTES & CHAT WEBHOOK ROUTER
 * ============================================================================
 * Mount points:
 *   - `/api/v2/swarm`
 *       * GET  /status                      -> Live Swarm & MAPE-K dashboard
 *       * POST /tick/port-sentinel          -> 5-min Gmail CSR/Transfer sentinel
 *       * POST /tick/port-arrival-watcher   -> 1-min Twilio 22132 arrival auto-binder
 *       * POST /tick/cost-guard             -> Daily FinOps & Zero-Tax watchdog
 *       * POST /tick/tech-radar             -> Daily RSS/Atom changelog watchdog
 *       * POST /tick/mapek-optimize         -> Daily 18-invariant MAPE-K loop
 *       * POST /webhooks/twilio-porting     -> Twilio Porting API v1 FOC webhook
 *       * POST /chat/webhook                -> Alias to Google Chat interactive webhook
 *   - `/api/v2/chat/webhook`
 *       * POST /                            -> Google Chat CARD_CLICKED + MESSAGE
 * ============================================================================
 */

const crypto = require('crypto');
let express = null;
try {
  express = require('express');
} catch (_) {
  express = null;
}
const { createSwarmOrchestrator } = require('../swarm/swarmOrchestrator');
const { createPortMasterAgent } = require('../swarm/portMasterAgent');
const { createCostGuardAgent } = require('../swarm/costGuardAgent');
const { createTechRadarAgent } = require('../swarm/techRadarAgent');
const { createOmniChatWebhookHandler } = require('../swarm/omniChatWebhook');

/**
 * Lightweight Express-compatible Router shim used ONLY when `express` is not
 * installed (e.g. bare git worktree unit tests). In Cloud Run / production,
 * real `express.Router()` is always returned.
 */
function createLiteRouter() {
  const routes = [];
  const middlewares = [];

  function router(req, res, outNext) {
    const method = String(req.method || 'GET').toUpperCase();
    const rawUrl = String(req.url || '/');
    const pathname = rawUrl.split('?')[0] || '/';
    const match = routes.find((r) => r.method === method && r.path === pathname);
    if (!match) {
      if (typeof outNext === 'function') return outNext();
      res.status(404).json({ ok: false, error: 'NOT_FOUND', path: pathname });
      return;
    }

    const chain = [...middlewares, ...match.handlers];
    let idx = 0;
    const next = (err) => {
      if (err) {
        return res.status(500).json({ ok: false, error: err.message || String(err) });
      }
      const fn = chain[idx++];
      if (!fn) return;
      Promise.resolve(fn(req, res, next)).catch(next);
    };
    next();
  }

  router.use = (fn) => {
    if (typeof fn === 'function') middlewares.push(fn);
    return router;
  };
  router.get = (p, ...handlers) => {
    routes.push({ method: 'GET', path: p, handlers });
    return router;
  };
  router.post = (p, ...handlers) => {
    routes.push({ method: 'POST', path: p, handlers });
    return router;
  };
  return router;
}

function createExpressOrLiteRouter() {
  if (express && typeof express.Router === 'function') {
    const r = express.Router();
    r.use(
      express.json({
        limit: '2mb',
        verify: (req, _res, buf) => {
          req.rawBody = buf.toString('utf8');
        }
      })
    );
    r.use(express.urlencoded({ extended: true }));
    return r;
  }
  return createLiteRouter();
}

/**
 * Lightweight Express-compatible app factory for standalone HTTP testing when
 * `express` is unavailable. Uses real `express()` whenever installed.
 */
function createHttpAppAdapter() {
  if (express && typeof express === 'function') return express();

  const mounts = [];
  const handler = (req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const rawBody = Buffer.concat(chunks).toString('utf8');
      req.rawBody = rawBody;
      const ct = String(req.headers['content-type'] || '').toLowerCase();
      if (ct.includes('application/json') && rawBody) {
        try {
          req.body = JSON.parse(rawBody);
        } catch (_) {
          req.body = {};
        }
      } else if (ct.includes('application/x-www-form-urlencoded') && rawBody) {
        req.body = Object.fromEntries(new URLSearchParams(rawBody));
      } else {
        req.body = req.body || {};
      }
      req.originalUrl = req.url;
      req.protocol = 'http';
      req.get = (h) => req.headers[String(h).toLowerCase()];

      let statusCode = 200;
      res.status = (code) => {
        statusCode = code;
        return res;
      };
      res.json = (obj) => {
        const body = JSON.stringify(obj);
        res.writeHead(statusCode, {
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(body)
        });
        res.end(body);
        return res;
      };

      const pathname = String(req.url || '/').split('?')[0];
      for (const m of mounts) {
        if (pathname === m.prefix || pathname.startsWith(`${m.prefix}/`)) {
          const sub = pathname.slice(m.prefix.length) || '/';
          req.url = sub;
          return m.router(req, res, () => res.status(404).json({ ok: false, error: 'NOT_FOUND' }));
        }
      }
      return res.status(404).json({ ok: false, error: 'NOT_FOUND', path: pathname });
    });
  };

  const http = require('http');
  handler.use = (prefix, router) => {
    mounts.push({ prefix: String(prefix).replace(/\/$/, ''), router });
    return handler;
  };
  handler.listen = (...args) => http.createServer(handler).listen(...args);
  return handler;
}

// ============================================================================
// AUTHENTICATION HELPERS (SCHEDULER TOKEN & TWILIO SIGNATURE)
// ============================================================================

function constantTimeEquals(a, b) {
  const sA = String(a || '');
  const sB = String(b || '');
  if (!sA || !sB) return false;
  const bufA = Buffer.from(sA, 'utf8');
  const bufB = Buffer.from(sB, 'utf8');
  if (bufA.length !== bufB.length) {
    crypto.timingSafeEqual(bufB, bufB);
    return false;
  }
  return crypto.timingSafeEqual(bufA, bufB);
}

/**
 * Matches server.js `isAuthorizedSchedulerRequest` derivation plus optional
 * explicit `RHIVE_SCHEDULER_TOKEN` override.
 */
function deriveExpectedSchedulerTokens(env = process.env) {
  const tokens = [];
  if (env.RHIVE_SCHEDULER_TOKEN && String(env.RHIVE_SCHEDULER_TOKEN).trim()) {
    tokens.push(String(env.RHIVE_SCHEDULER_TOKEN).trim());
  }
  const secretSeed = env.TWILIO_API_SECRET || env.SESSION_SECRET || '';
  if (secretSeed) {
    const hmacToken = crypto
      .createHmac('sha256', String(secretSeed).trim())
      .update('rhive-aqua-nightly-sweep')
      .digest('hex')
      .slice(0, 32);
    tokens.push(hmacToken);
  }
  return tokens;
}

function verifySchedulerToken(req, { expectedToken = null, env = process.env } = {}) {
  const provided = String(req?.headers?.['x-rhive-scheduler-token'] || '').trim();
  if (!provided) return false;

  const allowedTokens = expectedToken
    ? [String(expectedToken).trim()]
    : deriveExpectedSchedulerTokens(env);

  if (allowedTokens.length === 0) return false;
  return allowedTokens.some((tok) => constantTimeEquals(provided, tok));
}

function requireSchedulerToken({ expectedToken = null, env = process.env } = {}) {
  return function schedulerAuthMiddleware(req, res, next) {
    if (!verifySchedulerToken(req, { expectedToken, env })) {
      return res.status(401).json({
        ok: false,
        error: 'UNAUTHORIZED_SCHEDULER_TOKEN',
        message: 'Valid x-rhive-scheduler-token header is required.'
      });
    }
    return next();
  };
}

/**
 * Standard Twilio HMAC-SHA1 `X-Twilio-Signature` validator for porting webhooks.
 * Supports both form-urlencoded (URL + sorted key/val) and JSON webhooks
 * (`bodySHA256` query parameter + HMAC-SHA1 over full URL).
 */
function verifyTwilioWebhookSignature({
  signature,
  url,
  params = {},
  rawBody = null,
  isJson = false,
  authToken = ''
}) {
  if (!signature || !url || !authToken) return false;
  let data = String(url);
  if (isJson) {
    try {
      const parsedUrl = new URL(data);
      const expectedBodyHash = parsedUrl.searchParams.get('bodySHA256');
      if (!expectedBodyHash || rawBody === null || rawBody === undefined) {
        return false;
      }
      const actualHash = crypto
        .createHash('sha256')
        .update(typeof rawBody === 'string' ? rawBody : JSON.stringify(rawBody), 'utf8')
        .digest('hex');
      if (!constantTimeEquals(actualHash, expectedBodyHash)) {
        return false;
      }
    } catch (_) {
      return false;
    }
  } else if (params && typeof params === 'object' && !Array.isArray(params)) {
    const sortedKeys = Object.keys(params).sort();
    for (const key of sortedKeys) {
      const val = params[key];
      if (val !== undefined && val !== null && typeof val !== 'object') {
        data += `${key}${val}`;
      }
    }
  }
  const expected = crypto.createHmac('sha1', authToken).update(data, 'utf8').digest('base64');
  return constantTimeEquals(signature, expected);
}

// ============================================================================
// ROUTER FACTORIES
// ============================================================================

function createSwarmRouter({
  orchestrator = null,
  portMaster = null,
  costGuard = null,
  techRadar = null,
  chatWebhookHandler = null,
  loadRecentCallTrajectories = null,
  getAquaTelemetryState = null,
  schedulerToken = null,
  requireTwilioSignature = true,
  twilioAuthToken = null,
  env = process.env
} = {}) {
  const router = createExpressOrLiteRouter();
  const resolvedTwilioAuthToken =
    twilioAuthToken ?? env.TWILIO_AUTH_TOKEN ?? env.TWILIO_API_SECRET ?? '';

  const orch = orchestrator || createSwarmOrchestrator();
  const port = portMaster || createPortMasterAgent({ orchestrator: orch, store: orch.store });
  const cost = costGuard || createCostGuardAgent({ orchestrator: orch, store: orch.store });
  const radar = techRadar || createTechRadarAgent({ orchestrator: orch, store: orch.store });
  const chatHandler =
    chatWebhookHandler || createOmniChatWebhookHandler({ store: orch.store, orchestrator: orch });

  const schedulerGuard = requireSchedulerToken({ expectedToken: schedulerToken, env });

  // 1. Live Swarm Status Dashboard (consumed by AiSwarmPortingView.tsx & ops)
  router.get('/status', async (req, res) => {
    try {
      const snapshot = await orch.getStatusSnapshot();
      return res.status(200).json({ ok: true, ...snapshot });
    } catch (err) {
      return res.status(500).json({ ok: false, error: err.message });
    }
  });

  // 2. Cloud Scheduler Tick: 5-min PortMailSentinel
  router.post('/tick/port-sentinel', schedulerGuard, async (req, res) => {
    try {
      const idempotencyKey = req.headers['x-idempotency-key'] || req.body?.idempotencyKey || null;
      const run = await orch.runWithDistributedLock(
        'port-sentinel',
        { jobType: 'PortMailSentinel', idempotencyKey },
        async () => {
          const emailRes = await port.scanPortingEmails({
            activeDids: req.body?.activeDids || port.ALL_PORTING_DIDS
          });
          return {
            summary: `Scanned ${emailRes.scannedCount || 0} emails, matched ${emailRes.matchedEmails?.length || 0}`,
            ...emailRes
          };
        }
      );
      return res.status(200).json({ ok: true, job: 'port-sentinel', ...run });
    } catch (err) {
      return res.status(500).json({ ok: false, job: 'port-sentinel', error: err.message });
    }
  });

  // 3. Cloud Scheduler Tick: 1-min Port Arrival Watcher (Error 22132 Internal Transfer Auto-Binder)
  router.post('/tick/port-arrival-watcher', schedulerGuard, async (req, res) => {
    try {
      const idempotencyKey = req.headers['x-idempotency-key'] || req.body?.idempotencyKey || null;
      const run = await orch.runWithDistributedLock(
        'port-arrival-watcher',
        { jobType: 'PortArrivalWatcher', idempotencyKey, ttlMs: 50 * 1000 },
        async () => {
          const arrivalRes = await port.pollIncomingNumberArrival({
            pendingDidsOverride: req.body?.pendingDids || null
          });
          return {
            summary: `Checked ${arrivalRes.checkedPendingCount} pending DIDs, auto-bound ${arrivalRes.arrivedCount}`,
            ...arrivalRes
          };
        }
      );
      return res.status(200).json({ ok: true, job: 'port-arrival-watcher', ...run });
    } catch (err) {
      return res.status(500).json({ ok: false, job: 'port-arrival-watcher', error: err.message });
    }
  });

  // 4. Cloud Scheduler Tick: Daily CostGuard FinOps Watchdog
  router.post('/tick/cost-guard', schedulerGuard, async (req, res) => {
    try {
      const idempotencyKey = req.headers['x-idempotency-key'] || req.body?.idempotencyKey || null;
      const run = await orch.runWithDistributedLock(
        'cost-guard',
        { jobType: 'CostGuard', idempotencyKey },
        async () => {
          const auditRes = await cost.runCostGuardAudit({
            autoPurgeFailoverRecordings: req.body?.autoPurgeFailoverRecordings !== false
          });
          return {
            summary: `CostGuard healthy=${auditRes.healthy}, mtd=$${auditRes.twilioAudit?.mtdSpendUsd ?? 0}`,
            ...auditRes
          };
        }
      );
      return res.status(200).json({ ok: true, job: 'cost-guard', ...run });
    } catch (err) {
      return res.status(500).json({ ok: false, job: 'cost-guard', error: err.message });
    }
  });

  // 5. Cloud Scheduler Tick: Daily TechRadar Changelog Watchdog
  router.post('/tick/tech-radar', schedulerGuard, async (req, res) => {
    try {
      const idempotencyKey = req.headers['x-idempotency-key'] || req.body?.idempotencyKey || null;
      const run = await orch.runWithDistributedLock(
        'tech-radar',
        { jobType: 'TechRadar', idempotencyKey },
        async () => {
          const radarRes = await radar.pollTechRadar({
            emitDraftPrPayload: req.body?.emitDraftPrPayload !== false
          });
          return {
            summary: `TechRadar polled ${radarRes.feedsPolled} feeds, ${radarRes.highImpactCount} high-impact proposals`,
            ...radarRes
          };
        }
      );
      return res.status(200).json({ ok: true, job: 'tech-radar', ...run });
    } catch (err) {
      return res.status(500).json({ ok: false, job: 'tech-radar', error: err.message });
    }
  });

  // 6. Cloud Scheduler Tick: Daily MAPE-K Self-Healing Optimization Loop (auto-hydrates last 24h calls)
  router.post('/tick/mapek-optimize', schedulerGuard, async (req, res) => {
    try {
      const idempotencyKey = req.headers['x-idempotency-key'] || req.body?.idempotencyKey || null;
      const hoursBack = Math.min(168, Math.max(1, Number(req.body?.hoursBack || 24)));
      let recentCallTrajectories = Array.isArray(req.body?.recentCallTrajectories) && req.body.recentCallTrajectories.length > 0
        ? req.body.recentCallTrajectories
        : null;
      if (!recentCallTrajectories && typeof loadRecentCallTrajectories === 'function') {
        recentCallTrajectories = await loadRecentCallTrajectories(hoursBack);
      }
      const aquaTelemetryState =
        req.body?.aquaTelemetryState ||
        (typeof getAquaTelemetryState === 'function' ? getAquaTelemetryState() : {});
      const run = await orch.runMapekCycle({
        recentCallTrajectories: recentCallTrajectories || [],
        aquaTelemetryState: aquaTelemetryState || {},
        idempotencyKey
      });
      return res.status(200).json({
        ok: true,
        job: 'mapek-optimize',
        hydratedTrajectoriesCount: (recentCallTrajectories || []).length,
        ...run
      });
    } catch (err) {
      return res.status(500).json({ ok: false, job: 'mapek-optimize', error: err.message });
    }
  });

  // 7. Twilio Porting API v1 Status & FOC Webhook
  router.post('/webhooks/twilio-porting', async (req, res) => {
    try {
      if (requireTwilioSignature) {
        const sig = req.headers['x-twilio-signature'];
        const proto = req.headers['x-forwarded-proto'] || req.protocol || 'https';
        const fullUrl = `${proto}://${req.get('host')}${req.originalUrl}`;
        const ct = String(req.headers['content-type'] || '').toLowerCase();
        const isJson = ct.includes('application/json');
        const valid = verifyTwilioWebhookSignature({
          signature: sig,
          url: fullUrl,
          params: req.body,
          rawBody: req.rawBody !== undefined ? req.rawBody : (isJson ? JSON.stringify(req.body || {}) : null),
          isJson,
          authToken: resolvedTwilioAuthToken
        });
        if (!valid) {
          return res.status(403).json({
            ok: false,
            error: 'INVALID_TWILIO_SIGNATURE',
            message: 'Valid X-Twilio-Signature header is required.'
          });
        }
      }

      const result = await port.handleTwilioPortingWebhook(req.body || {});
      return res.status(result.ok ? 200 : 400).json(result);
    } catch (err) {
      return res.status(500).json({ ok: false, error: err.message });
    }
  });

  // 8. Google Chat Interactive Webhook Alias (`/api/v2/swarm/chat/webhook`)
  router.post('/chat/webhook', async (req, res) => {
    try {
      const reply = await chatHandler(req.body || {});
      return res.status(200).json(reply);
    } catch (err) {
      return res.status(500).json({ ok: false, error: err.message });
    }
  });

  return router;
}

/**
 * Dedicated Express Router for `/api/v2/chat/webhook` (`CARD_CLICKED` + `MESSAGE`).
 */
function createChatWebhookRouter({
  orchestrator = null,
  store = null,
  onResumeWorkflow = null,
  chatWebhookHandler = null
} = {}) {
  const router = createExpressOrLiteRouter();

  const handler =
    chatWebhookHandler ||
    createOmniChatWebhookHandler({
      store: store || orchestrator?.store || null,
      orchestrator,
      onResumeWorkflow
    });

  router.post('/', async (req, res) => {
    try {
      const reply = await handler(req.body || {});
      return res.status(200).json(reply);
    } catch (err) {
      return res.status(500).json({ ok: false, error: err.message });
    }
  });

  return router;
}

/**
 * Convenience helper to mount both `/api/v2/swarm` and `/api/v2/chat/webhook`
 * onto an existing Express app cleanly.
 */
function mountSwarmRoutes(app, deps = {}) {
  const orchestrator = deps.orchestrator || createSwarmOrchestrator(deps.orchestratorOpts || {});
  const shared = { ...deps, orchestrator };
  const swarmRouter = createSwarmRouter(shared);
  const chatRouter = createChatWebhookRouter(shared);

  app.use('/api/v2/swarm', swarmRouter);
  app.use('/api/v2/chat/webhook', chatRouter);

  return { orchestrator, swarmRouter, chatRouter };
}

module.exports = {
  deriveExpectedSchedulerTokens,
  verifySchedulerToken,
  requireSchedulerToken,
  verifyTwilioWebhookSignature,
  createHttpAppAdapter,
  createSwarmRouter,
  createChatWebhookRouter,
  mountSwarmRoutes
};
