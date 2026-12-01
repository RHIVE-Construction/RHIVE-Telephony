'use strict';

/**
 * ============================================================================
 * RHIVE SOVEREIGN TELEPHONY OS — PHASE 5 CO-PILOT BRIDGE VERIFICATION SUITE
 * ============================================================================
 * Self-contained offline verification suite (ZERO external network calls):
 *  1. Unauthenticated WebSocket rejection (HTTP 401 on upgrade & WS 1008 close)
 *  2. Authenticated WS modes (Authorization header, Sec-WebSocket-Protocol, ?token=)
 *  3. Instant Caller Intelligence Screen-Pop (`caller_dossier` — VIP + Contacts + Firestore + Drive)
 *  4. Dual-track speaker attribution (`caller` vs `rep`), lexicon normalization & audio STT + fallback
 *  5. Real-time silent roofing objection coaching (`Utah UPPA`, `slat board`, `pricing`, `gutters`, `Duration FLEX`, `active leak`, rep guardrails)
 *  6. Twilio Media Stream JSON failover envelope compatibility (`connected`/`start`/`media`/`stop`)
 *  7. Post-call Firestore transcript + summary persistence (`isDeleted: false`, ZERO `.set()`/hard deletes)
 *  8. Guarded Autopilot `ai_approval_queue` 1-tap drafts + FCM `sendWidgetSyncPush()` Pixel Widget #2 trigger + idempotency
 *  9. Zero-hallucination silent disconnect (`copilot.start` Web Cockpit format, Invariant I-18)
 * 10. Static User Rule [3] & 18-Invariant compliance audit
 * ============================================================================
 */

const assert = require('assert');
const crypto = require('crypto');
const { EventEmitter } = require('events');
const fs = require('fs');
const http = require('http');
const path = require('path');

/**
 * Loads `ws.WebSocket` when installed; falls back cleanly to a zero-dependency
 * RFC 6455 HTTP-Upgrade WebSocket test client so this verification suite runs
 * cleanly both pre-`npm install` (git worktree) and post-`npm install` (Cloud Run).
 */
function loadTestWebSocket() {
  try {
    const wsPkg = require('ws');
    if (wsPkg && wsPkg.WebSocket) return wsPkg.WebSocket;
  } catch (_) {}

  class NativeTestWebSocket extends EventEmitter {
    constructor(urlStr, protocols, options = {}) {
      super();
      this.readyState = 0; // CONNECTING
      this.protocol = '';
      this._socket = null;
      this._buf = Buffer.alloc(0);
      this._closed = false;

      let protoList = [];
      let opts = options || {};
      if (typeof protocols === 'string') protoList = [protocols];
      else if (Array.isArray(protocols)) protoList = protocols;
      else if (protocols && typeof protocols === 'object') opts = protocols;

      const parsed = new URL(urlStr);
      const secKey = crypto.randomBytes(16).toString('base64');
      const headers = {
        Connection: 'Upgrade',
        Upgrade: 'websocket',
        'Sec-WebSocket-Key': secKey,
        'Sec-WebSocket-Version': '13',
        ...(opts.headers || {})
      };
      if (protoList.length > 0) {
        headers['Sec-WebSocket-Protocol'] = protoList.join(', ');
      }

      const req = http.request({
        hostname: parsed.hostname,
        port: parsed.port || 80,
        path: `${parsed.pathname}${parsed.search}`,
        method: 'GET',
        headers
      });

      req.on('upgrade', (res, socket, head) => {
        this._socket = socket;
        this.protocol = String(res.headers['sec-websocket-protocol'] || '');
        this.readyState = 1; // OPEN
        socket.on('data', (chunk) => this._onData(chunk));
        socket.on('error', (err) => this.emit('error', err));
        socket.on('close', () => this._finishClose(1006, ''));
        this.emit('open');
        if (head && head.length > 0) this._onData(head);
      });

      req.on('response', (res) => {
        this.readyState = 3;
        this.emit('unexpected-response', req, res);
      });

      req.on('error', (err) => {
        this.readyState = 3;
        this.emit('error', err);
      });

      req.end();
    }

    _writeMaskedFrame(opcode, payloadBuf) {
      if (this.readyState !== 1 || !this._socket || this._socket.destroyed) return;
      const payload = Buffer.isBuffer(payloadBuf) ? payloadBuf : Buffer.from(String(payloadBuf || ''), 'utf8');
      const mask = crypto.randomBytes(4);
      const len = payload.length;
      let header;
      if (len < 126) {
        header = Buffer.alloc(6);
        header[0] = 0x80 | (opcode & 0x0f);
        header[1] = 0x80 | len;
        mask.copy(header, 2);
      } else {
        header = Buffer.alloc(8);
        header[0] = 0x80 | (opcode & 0x0f);
        header[1] = 0x80 | 126;
        header.writeUInt16BE(len, 2);
        mask.copy(header, 4);
      }
      const masked = Buffer.alloc(len);
      for (let i = 0; i < len; i++) masked[i] = payload[i] ^ mask[i & 3];
      this._socket.write(Buffer.concat([header, masked]));
    }

    send(data) {
      const isBin = Buffer.isBuffer(data) || data instanceof Uint8Array;
      this._writeMaskedFrame(isBin ? 0x2 : 0x1, isBin ? Buffer.from(data) : Buffer.from(String(data), 'utf8'));
    }

    close(code = 1000, reason = '') {
      if (this.readyState === 3) return;
      const reasonBuf = Buffer.from(String(reason || ''), 'utf8');
      const body = Buffer.alloc(2 + reasonBuf.length);
      body.writeUInt16BE(code, 0);
      reasonBuf.copy(body, 2);
      this._writeMaskedFrame(0x8, body);
      this.readyState = 2;
      if (this._socket && !this._socket.destroyed) {
        this._socket.end();
      }
      this._finishClose(code, reason);
    }

    terminate() {
      if (this._socket && !this._socket.destroyed) this._socket.destroy();
      this._finishClose(1006, '');
    }

    _finishClose(code, reason) {
      if (this._closed) return;
      this._closed = true;
      this.readyState = 3;
      this.emit('close', code, Buffer.from(String(reason || ''), 'utf8'));
    }

    _onData(chunk) {
      this._buf = Buffer.concat([this._buf, chunk]);
      while (this._buf.length >= 2) {
        const b0 = this._buf[0];
        const b1 = this._buf[1];
        const opcode = b0 & 0x0f;
        let len = b1 & 0x7f;
        let offset = 2;
        if (len === 126) {
          if (this._buf.length < 4) return;
          len = this._buf.readUInt16BE(2);
          offset = 4;
        } else if (len === 127) {
          if (this._buf.length < 10) return;
          len = Number(this._buf.readBigUInt64BE(2));
          offset = 10;
        }
        if (this._buf.length < offset + len) return;
        const payload = Buffer.from(this._buf.subarray(offset, offset + len));
        this._buf = this._buf.subarray(offset + len);

        if (opcode === 0x8) {
          const closeCode = payload.length >= 2 ? payload.readUInt16BE(0) : 1000;
          const closeReason = payload.length > 2 ? payload.subarray(2).toString('utf8') : '';
          this._finishClose(closeCode, closeReason);
          return;
        }
        if (opcode === 0x1 || opcode === 0x2) {
          this.emit('message', payload, opcode === 0x2);
        }
      }
    }
  }
  NativeTestWebSocket.OPEN = 1;
  NativeTestWebSocket.CLOSED = 3;
  return NativeTestWebSocket;
}

const WebSocket = loadTestWebSocket();

const {
  COPILOT_WS_PATH,
  COPILOT_SUBPROTOCOL,
  COACHING_PLAYBOOKS,
  createCopilotStreamBridge,
  createMemoryStore,
  validateHintInvariantCompliance
} = require('../src/voice/copilotStreamBridge');

const vipDirectory = require('../services/vipDirectory');

let passedCount = 0;
let failedCount = 0;

async function runTest(name, fn) {
  try {
    await fn();
    passedCount += 1;
    console.log(`  [PASS] ${name}`);
  } catch (err) {
    failedCount += 1;
    console.error(`  [FAIL] ${name}`);
    console.error(`         ${err && err.stack ? err.stack : err}`);
  }
}

function startHttpServer(bridge, opts = {}) {
  return new Promise((resolve, reject) => {
    const server = http.createServer((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true }));
    });
    const detach = bridge.attachToServer(server, { destroyUnmatched: Boolean(opts.destroyUnmatched) });
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolve({
        server,
        port: addr.port,
        wsUrl: `ws://127.0.0.1:${addr.port}${COPILOT_WS_PATH}`,
        async close() {
          detach();
          await bridge.closeAll();
          await new Promise((res) => server.close(() => res()));
        }
      });
    });
    server.on('error', reject);
  });
}

function attemptRejectedWs(url, protocols, options) {
  return new Promise((resolve, reject) => {
    const ws = protocols ? new WebSocket(url, protocols, options) : new WebSocket(url, options);
    let settled = false;

    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        try { ws.terminate(); } catch (_) {}
        reject(new Error(`Timed out waiting for WS rejection at ${url}`));
      }
    }, 3000);

    ws.on('open', () => {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        ws.close();
        reject(new Error(`Expected WebSocket at ${url} to be rejected, but it opened.`));
      }
    });

    ws.on('unexpected-response', (_req, res) => {
      let body = '';
      res.on('data', (chunk) => { body += chunk.toString('utf8'); });
      res.on('end', () => {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          resolve({ statusCode: res.statusCode, body });
        }
      });
    });

    ws.on('close', (code, reasonBuf) => {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        resolve({ closeCode: code, reason: reasonBuf ? reasonBuf.toString('utf8') : '' });
      }
    });

    ws.on('error', (err) => {
      // Wait briefly in case unexpected-response fires alongside error
      setTimeout(() => {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          resolve({ error: err.message });
        }
      }, 30);
    });
  });
}

function connectWsAndCollect(url, protocols, options) {
  return new Promise((resolve, reject) => {
    const ws = protocols ? new WebSocket(url, protocols, options) : new WebSocket(url, options);
    const messages = [];
    const binaryFrames = [];
    const waiters = [];

    ws.on('message', (data, isBinary) => {
      if (isBinary) {
        binaryFrames.push(Buffer.from(data));
        return;
      }
      const parsed = JSON.parse(data.toString('utf8'));
      messages.push(parsed);
      for (let i = waiters.length - 1; i >= 0; i--) {
        const w = waiters[i];
        if (w.predicate(parsed)) {
          waiters.splice(i, 1);
          clearTimeout(w.timer);
          w.resolve(parsed);
        }
      }
    });

    function waitFor(predicate, label = 'message', timeoutMs = 3000) {
      const existing = messages.find(predicate);
      if (existing) return Promise.resolve(existing);
      return new Promise((res, rej) => {
        const timer = setTimeout(() => {
          const idx = waiters.findIndex((w) => w.resolve === res);
          if (idx !== -1) waiters.splice(idx, 1);
          rej(new Error(`Timed out waiting for ${label}. Received: ${JSON.stringify(messages.map((m) => m.type))}`));
        }, timeoutMs);
        waiters.push({ predicate, resolve: res, timer });
      });
    }

    function closeAndWait() {
      return new Promise((res) => {
        if (ws.readyState === WebSocket.CLOSED) return res();
        ws.once('close', () => res());
        ws.close();
      });
    }

    ws.on('open', () => {
      resolve({ ws, messages, binaryFrames, waitFor, closeAndWait });
    });

    ws.on('unexpected-response', (_req, res) => {
      reject(new Error(`Unexpected HTTP ${res.statusCode} when opening authenticated WS`));
    });

    ws.on('error', (err) => {
      reject(err);
    });
  });
}

function waitMs(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function createMockVerifier() {
  const validTokens = {
    'valid-michael-token': {
      uid: 'uid_michael',
      email: 'michael@rhiveconstruction.com',
      displayName: 'Michael Robinson',
      role: 'owner_admin',
      emailVerified: true
    },
    'valid-kara-token': {
      uid: 'uid_kara',
      email: 'kara@rhiveconstruction.com',
      displayName: 'Kara Robinson',
      role: 'owner_admin',
      emailVerified: true
    },
    'unverified-email-token': {
      uid: 'uid_unverified',
      email: 'unverified@rhiveconstruction.com',
      emailVerified: false
    },
    'missing-email-token': {
      uid: 'uid_no_email'
    },
    'forbidden-rep-token': {
      uid: 'uid_revoked',
      email: 'revoked@gmail.com',
      role: 'field_rep',
      emailVerified: true
    }
  };

  return async (token) => {
    const found = validTokens[token];
    if (!found) {
      const err = new Error('Invalid or expired Firebase ID token.');
      err.status = 401;
      err.code = 'INVALID_ID_TOKEN';
      throw err;
    }
    return found;
  };
}

async function main() {
  console.log('========================================================================');
  console.log('RHIVE SOVEREIGN TELEPHONY OS — PHASE 5 CO-PILOT BRIDGE VERIFICATION');
  console.log('========================================================================');

  // --------------------------------------------------------------------------
  // TEST 1: Unauthenticated WS rejection (HTTP 401 & WS 1008 fail-closed)
  // --------------------------------------------------------------------------
  await runTest('Rejects unauthenticated, invalid, unverified, missing-email & forbidden WS upgrades (401/403/1008)', async () => {
    const store = createMemoryStore();
    const bridge = createCopilotStreamBridge({
      store,
      verifyFirebaseIdToken: createMockVerifier(),
      authorizeUser: async (user) => user.uid !== 'uid_revoked',
      logger: { warn() {}, log() {} }
    });
    const srv = await startHttpServer(bridge, { destroyUnmatched: true });

    try {
      // 1a. Missing token -> 401
      const noToken = await attemptRejectedWs(srv.wsUrl);
      assert.strictEqual(noToken.statusCode, 401, 'Missing token must reject with HTTP 401');
      assert.ok(noToken.body.includes('MISSING_AUTH_TOKEN'), 'Expected MISSING_AUTH_TOKEN error code');

      // 1b. Forged Bearer token -> 401
      const badBearer = await attemptRejectedWs(srv.wsUrl, undefined, {
        headers: { Authorization: 'Bearer forged-unsigned-token' }
      });
      assert.strictEqual(badBearer.statusCode, 401, 'Invalid token must reject with HTTP 401');
      assert.ok(badBearer.body.includes('INVALID_ID_TOKEN'));

      // 1c. Unverified email claim -> 401 fail-closed
      const unverified = await attemptRejectedWs(`${srv.wsUrl}?token=unverified-email-token`);
      assert.strictEqual(unverified.statusCode, 401, 'Unverified email token must fail closed with 401');

      // 1d. Missing email claim -> 401 fail-closed (never synthesize @rhiveconstruction.com)
      const missingEmail = await attemptRejectedWs(`${srv.wsUrl}?token=missing-email-token`);
      assert.strictEqual(missingEmail.statusCode, 401, 'Missing email claim must fail closed with 401');

      // 1e. Unauthorized user -> 403
      const forbidden = await attemptRejectedWs(srv.wsUrl, undefined, {
        headers: { Authorization: 'Bearer forbidden-rep-token' }
      });
      assert.strictEqual(forbidden.statusCode, 403, 'Unauthorized user must reject with HTTP 403');

      // 1f. Direct handleConnection without auth -> WS close 1008 (Policy Violation)
      let closedCode = null;
      const sentErrors = [];
      const fakeWs = {
        send: (data) => sentErrors.push(JSON.parse(data)),
        close: (code) => { closedCode = code; }
      };
      const session = await bridge.handleConnection(fakeWs, { headers: {}, url: COPILOT_WS_PATH });
      assert.strictEqual(session, null);
      assert.strictEqual(closedCode, 1008, 'Direct unauthenticated WS connection must close with code 1008');
      assert.strictEqual(sentErrors[0].code, 'MISSING_AUTH_TOKEN');

      // 1g. Unmatched pathname returns false so server.js can route /media-stream
      const handledOther = await bridge.handleUpgrade({ url: '/media-stream', headers: {} }, {}, Buffer.alloc(0));
      assert.strictEqual(handledOther, false, 'Non-/ws/copilot paths must return false');

      // 1h. Fail-closed when no verifier is configured
      const noVerifierBridge = createCopilotStreamBridge({
        store,
        verifyFirebaseIdToken: null,
        logger: { warn() {}, log() {} }
      });
      let noVerifierCloseCode = null;
      await noVerifierBridge.handleConnection(
        { send() {}, close(code) { noVerifierCloseCode = code; } },
        { headers: { authorization: 'Bearer anything' }, url: COPILOT_WS_PATH }
      );
      assert.strictEqual(noVerifierCloseCode, 1008, 'Bridge without verifier must fail closed with 1008');
    } finally {
      await srv.close();
    }
  });

  // --------------------------------------------------------------------------
  // TEST 2: Auth Transport Modes (Authorization Header, Subprotocol, Query)
  // --------------------------------------------------------------------------
  await runTest('Accepts authenticated WS via Authorization header, Sec-WebSocket-Protocol (no token echo), and ?token=', async () => {
    const store = createMemoryStore();
    const bridge = createCopilotStreamBridge({
      store,
      verifyFirebaseIdToken: createMockVerifier(),
      logger: { warn() {}, log() {} }
    });
    const srv = await startHttpServer(bridge);

    try {
      // 2a. Authorization: Bearer (Android Pixel / Node)
      const c1 = await connectWsAndCollect(srv.wsUrl, undefined, {
        headers: { Authorization: 'Bearer valid-michael-token' }
      });
      c1.ws.send(JSON.stringify({ type: 'ping' }));
      const pong1 = await c1.waitFor((m) => m.type === 'pong', 'pong1');
      assert.ok(pong1.ts);
      await c1.closeAndWait();

      // 2b. Sec-WebSocket-Protocol (Chrome Web / MV3 without URL token)
      const c2 = await connectWsAndCollect(srv.wsUrl, [COPILOT_SUBPROTOCOL, 'bearer.valid-kara-token']);
      assert.strictEqual(c2.ws.protocol, COPILOT_SUBPROTOCOL, 'Must negotiate rhive-copilot-v1 and NEVER echo bearer token');
      c2.ws.send(JSON.stringify({ type: 'ping' }));
      await c2.waitFor((m) => m.type === 'pong', 'pong2');
      await c2.closeAndWait();

      // 2c. Query param ?token=
      const c3 = await connectWsAndCollect(`${srv.wsUrl}?token=valid-michael-token`);
      c3.ws.send(JSON.stringify({ type: 'ping' }));
      await c3.waitFor((m) => m.type === 'pong', 'pong3');
      await c3.closeAndWait();
    } finally {
      await srv.close();
    }
  });

  // --------------------------------------------------------------------------
  // TEST 3: Instant Caller Intelligence Screen-Pop (`caller_dossier`)
  // --------------------------------------------------------------------------
  await runTest('Emits instant caller_dossier screen-pop from VIP Directory, Google Contacts, Firestore & Drive', async () => {
    const store = createMemoryStore({
      telephony_calls: {
        CA_PAST_100: {
          callSid: 'CA_PAST_100',
          callerPhone: '+18015551234',
          callerName: 'Chad Evenhuis',
          direction: 'inbound',
          aiSummary: 'Discussed hail storm damage in Sandy, UT and winter ice dams.',
          propertyAddress: '9917 S 2480 E, Sandy, UT 84092',
          recordingDriveUrl: 'https://drive.google.com/file/d/pastRec100/view',
          completedAt: '2026-11-15T18:30:00.000Z',
          isDeleted: false
        }
      },
      contacts: {
        '+18015551234': {
          phone: '+18015551234',
          full_name: 'Chad Evenhuis',
          driveFolderUrl: 'https://drive.google.com/drive/folders/1DriveChadFolderXYZ',
          driveFolderName: 'Chad Evenhuis — Sandy UT',
          notes: 'Pre-1972 home, wants clear written breakdown.',
          isDeleted: false
        }
      },
      call_verifications: {
        '8015551234': {
          phone: '+18015551234',
          callerName: 'Chad Evenhuis',
          propertyAddress: '9917 S 2480 E, Sandy, UT 84092',
          decadeBuilt: '1968',
          priority: 'Keep costs down',
          iceDams: 'Heavy winter icicles over front walkway',
          projectScope: 'Full Roof Replacement',
          isDeleted: false
        }
      }
    });

    const mockGoogleContacts = {
      async lookupContactByPhone(phone) {
        if (String(phone).includes('8015551234')) {
          return {
            name: 'Chad Evenhuis',
            emails: ['chad@example.com'],
            addresses: ['9917 S 2480 E, Sandy, UT 84092'],
            organization: ''
          };
        }
        return null;
      }
    };

    const bridge = createCopilotStreamBridge({
      store,
      verifyFirebaseIdToken: createMockVerifier(),
      vipDirectory,
      googleContacts: mockGoogleContacts,
      logger: { warn() {}, log() {} }
    });
    const srv = await startHttpServer(bridge);

    try {
      // 3a. Residential Wasatch Front homeowner
      const c1 = await connectWsAndCollect(srv.wsUrl, undefined, {
        headers: { Authorization: 'Bearer valid-michael-token' }
      });
      c1.ws.send(JSON.stringify({
        event: 'start',
        callSid: 'CA_DOSSIER_RES',
        callerPhone: '+18015551234',
        rhiveNumber: '+18398676637',
        assignedUid: 'uid_michael'
      }));

      const dossierEvt = await c1.waitFor((m) => m.type === 'caller_dossier', 'caller_dossier');
      assert.strictEqual(dossierEvt.zeroTax, true);
      assert.strictEqual(dossierEvt.twilioMediaStreamCostUsd, 0);
      assert.strictEqual(dossierEvt.dossier.name, 'Chad Evenhuis');
      assert.strictEqual(dossierEvt.dossier.driveFolderUrl, 'https://drive.google.com/drive/folders/1DriveChadFolderXYZ');
      assert.strictEqual(dossierEvt.dossier.pastCallsCount, 1);
      assert.strictEqual(dossierEvt.dossier.discProfile, 'C');
      assert.ok(dossierEvt.dossier.discHint.includes('C (Analytical)'));
      assert.strictEqual(dossierEvt.dossier.wasatchFrontAddress, '9917 S 2480 E, Sandy, UT 84092');
      assert.strictEqual(dossierEvt.dossier.wasatchCity, 'Sandy');
      assert.ok(dossierEvt.dossier.stormNotes.some((n) => /pre-1972|slat board/i.test(n)), 'Expected pre-1972 storm/roof note');
      assert.ok(dossierEvt.dossier.stormNotes.some((n) => /ice-dam/i.test(n)), 'Expected ice-dam note');
      assert.strictEqual(dossierEvt.dossier.privacyShield, true);
      await c1.closeAndWait();

      // 3b. VIP Commercial account match (UNPHC phone from services/vipDirectory.js)
      const c2 = await connectWsAndCollect(srv.wsUrl, undefined, {
        headers: { Authorization: 'Bearer valid-kara-token' }
      });
      c2.ws.send(JSON.stringify({
        event: 'start',
        callSid: 'CA_DOSSIER_VIP',
        callerPhone: '+13852598179',
        rhiveNumber: '+18398676637',
        assignedUid: 'uid_kara'
      }));
      const vipEvt = await c2.waitFor((m) => m.type === 'caller_dossier', 'vip_dossier');
      assert.strictEqual(vipEvt.dossier.isVip, true);
      assert.strictEqual(vipEvt.dossier.vipTier, 'VIP_COMMERCIAL');
      assert.ok(vipEvt.dossier.accountName.includes('UNPHC'));
      assert.strictEqual(vipEvt.dossier.preferredSpecialist, 'kara');
      assert.strictEqual(vipEvt.dossier.discProfile, 'D');
      assert.strictEqual(vipEvt.dossier.privacyShield, true);
      await c2.closeAndWait();
    } finally {
      await srv.close();
    }
  });

  // --------------------------------------------------------------------------
  // TEST 4: Dual-Track Speaker Attribution, Audio STT & Graceful Offline Fallback
  // --------------------------------------------------------------------------
  await runTest('Attributes dual-track caller vs rep turns, normalizes Wasatch/roofing lexicon, and handles audio STT + fallback', async () => {
    const store = createMemoryStore();
    const sttCalls = [];

    const bridge = createCopilotStreamBridge({
      store,
      verifyFirebaseIdToken: createMockVerifier(),
      audioFlushBytes: 32,
      transcribeAudio: async ({ track, audioBuffer }) => {
        sttCalls.push({ track, bytes: audioBuffer.length });
        if (track === 'caller') {
          return "We live in to willa and want Owen's Corning duration flex shingles.";
        }
        return 'SureNail triple-layer grip strip comes standard at 130 MPH.';
      },
      logger: { warn() {}, log() {} }
    });
    const srv = await startHttpServer(bridge);

    try {
      const client = await connectWsAndCollect(srv.wsUrl, undefined, {
        headers: { Authorization: 'Bearer valid-michael-token' }
      });

      client.ws.send(JSON.stringify({
        event: 'start',
        callSid: 'CA_DUAL_TRACK_01',
        callerPhone: '+18015557777',
        rhiveNumber: '+18398676637',
        assignedUid: 'uid_michael'
      }));
      await client.waitFor((m) => m.type === 'caller_dossier', 'caller_dossier');

      // Stream PCM/Opus audio frames on explicit `caller` and `rep` tracks
      client.ws.send(JSON.stringify({
        type: 'audio',
        track: 'caller',
        mimeType: 'audio/pcm',
        payload: Buffer.alloc(48, 0x11).toString('base64')
      }));
      const callerLine = await client.waitFor(
        (m) => m.type === 'transcript' && m.line && m.line.speaker === 'caller',
        'caller audio transcript'
      );
      assert.strictEqual(callerLine.line.track, 'caller');
      assert.ok(callerLine.line.text.includes('Tooele'), `Expected Tooele lexicon normalization, got: ${callerLine.line.text}`);
      assert.ok(callerLine.line.text.includes('Owens Corning Duration FLEX'), `Expected Duration FLEX normalization, got: ${callerLine.line.text}`);

      client.ws.send(JSON.stringify({
        type: 'audio',
        track: 'rep',
        mimeType: 'audio/pcm',
        payload: Buffer.alloc(48, 0x22).toString('base64')
      }));
      const repLine = await client.waitFor(
        (m) => m.type === 'transcript' && m.line && m.line.speaker === 'rep',
        'rep audio transcript'
      );
      assert.strictEqual(repLine.line.track, 'rep');
      assert.strictEqual(repLine.line.speakerName, 'Michael Robinson');
      assert.strictEqual(sttCalls.length, 2);

      // Verify clean fallback when Gemini aiClient throws during audio transcription
      const failingBridge = createCopilotStreamBridge({
        store: createMemoryStore(),
        verifyFirebaseIdToken: createMockVerifier(),
        audioFlushBytes: 16,
        aiClient: {
          models: {
            async generateContent() { throw new Error('Simulated Gemini 503 outage'); }
          }
        },
        logger: { warn() {}, log() {} }
      });
      const srv2 = await startHttpServer(failingBridge);
      try {
        const c2 = await connectWsAndCollect(srv2.wsUrl, undefined, {
          headers: { Authorization: 'Bearer valid-michael-token' }
        });
        c2.ws.send(JSON.stringify({ event: 'start', callSid: 'CA_STT_FALLBACK', callerPhone: '+18015553333' }));
        await c2.waitFor((m) => m.type === 'caller_dossier');
        // Send raw binary audio frame (must NOT crash session on Gemini failure)
        c2.ws.send(Buffer.alloc(32, 0xaa));
        // Followed by client transcript turn -> still works seamlessly
        c2.ws.send(JSON.stringify({ event: 'transcript', track: 'caller', text: 'Your quote is too expensive.' }));
        const hint = await c2.waitFor((m) => m.type === 'copilot_hint' && m.hint.category === 'pricing_pushback');
        assert.strictEqual(hint.silentOnly, true);
        await c2.closeAndWait();
      } finally {
        await srv2.close();
      }

      await client.closeAndWait();
    } finally {
      await srv.close();
    }
  });

  // --------------------------------------------------------------------------
  // TEST 5: Real-Time Silent Roofing Objection Coaching (UPPA, Slat Board, Pricing, Gutters, FLEX, Leak & Guardrails)
  // --------------------------------------------------------------------------
  await runTest('Detects Utah UPPA, pre-1972 slat board, pricing, gutters, Duration FLEX, active leak & rep guardrails silently', async () => {
    // 5a. Audit EVERY coaching playbook script against RHIVE's 18 Must-Invariants
    for (const pb of COACHING_PLAYBOOKS) {
      const check = validateHintInvariantCompliance(pb.script);
      assert.strictEqual(
        check.compliant,
        true,
        `Playbook "${pb.id}" violated invariants: ${JSON.stringify(check.violations)}`
      );
    }

    const store = createMemoryStore();
    const bridge = createCopilotStreamBridge({
      store,
      verifyFirebaseIdToken: createMockVerifier(),
      hintCooldownMs: 60000,
      logger: { warn() {}, log() {} }
    });
    const srv = await startHttpServer(bridge);

    try {
      const client = await connectWsAndCollect(srv.wsUrl, undefined, {
        headers: { Authorization: 'Bearer valid-michael-token' }
      });

      client.ws.send(JSON.stringify({
        event: 'start',
        callSid: 'CA_OBJECTIONS_01',
        callerPhone: '+18015554444',
        rhiveNumber: '+18398676637',
        assignedUid: 'uid_michael'
      }));
      await client.waitFor((m) => m.type === 'caller_dossier');

      // 1. Utah UPPA / Insurance objection
      client.ws.send(JSON.stringify({
        event: 'transcript',
        track: 'caller',
        text: 'Can you negotiate with my State Farm adjuster and waive our deductible for this hail claim?'
      }));
      const uppaHint = await client.waitFor((m) => m.type === 'copilot_hint' && m.hint.category === 'insurance_uppa', 'UPPA hint');
      assert.strictEqual(uppaHint.silentOnly, true);
      assert.strictEqual(uppaHint.neverSpeakAloud, true);
      assert.strictEqual(uppaHint.hint.discTag, 'UPPA');
      assert.ok(uppaHint.hint.invariantIds.includes('I-09'));
      assert.ok(/objective scope-of-work report/i.test(uppaHint.hint.script));

      // 2. Pre-1972 Slat Board Decking objection
      client.ws.send(JSON.stringify({
        event: 'transcript',
        track: 'caller',
        text: 'My house was built in 1962 with slat board decking. How much per sheet if it needs re-sheathing?'
      }));
      const slatHint = await client.waitFor((m) => m.type === 'copilot_hint' && m.hint.category === 'slat_board_decking', 'slat board hint');
      assert.ok(slatHint.hint.invariantIds.includes('I-05'));
      assert.ok(!/\$78|seventy[\s-]eight/i.test(slatHint.hint.script), 'Slat board script MUST NEVER speak $78 aloud (I-05)');
      assert.ok(/unforeseen expenses/i.test(slatHint.hint.script));

      // 3. Pricing pushback
      client.ws.send(JSON.stringify({
        event: 'transcript',
        track: 'caller',
        text: 'That feels too expensive — another roofer gave me a cheaper quote.'
      }));
      const priceHint = await client.waitFor((m) => m.type === 'copilot_hint' && m.hint.category === 'pricing_pushback', 'pricing hint');
      assert.ok(priceHint.hint.invariantIds.includes('I-08'));
      assert.ok(/Owens Corning Duration/i.test(priceHint.hint.script));
      assert.ok(/maximum warranty protection/i.test(priceHint.hint.script));

      // 4. Gutter sizing
      client.ws.send(JSON.stringify({
        event: 'transcript',
        track: 'caller',
        text: 'Do you need me to measure linear feet for new rain gutters?'
      }));
      const gutterHint = await client.waitFor((m) => m.type === 'copilot_hint' && m.hint.category === 'gutter_sizing', 'gutter hint');
      assert.ok(gutterHint.hint.invariantIds.includes('I-10'));
      assert.ok(/suit to the body/i.test(gutterHint.hint.script));
      assert.ok(/front, back, or all the way around/i.test(gutterHint.hint.script));

      // 5. Owens Corning Duration FLEX specs
      client.ws.send(JSON.stringify({
        event: 'transcript',
        track: 'caller',
        text: 'What is the difference with Owens Corning Duration FLEX Class 4 shingles?'
      }));
      const flexHint = await client.waitFor((m) => m.type === 'copilot_hint' && m.hint.category === 'shingle_specs', 'Duration FLEX hint');
      assert.ok(/Class 4 SBS/i.test(flexHint.hint.script));
      assert.ok(/130 MPH/i.test(flexHint.hint.script));

      // 6. Active leak emergency
      client.ws.send(JSON.stringify({
        event: 'transcript',
        track: 'caller',
        text: 'We have an active leak dripping right now into the upstairs bedroom.'
      }));
      const leakHint = await client.waitFor((m) => m.type === 'copilot_hint' && m.hint.category === 'active_leak', 'active leak hint');
      assert.strictEqual(leakHint.hint.severity, 'critical');
      assert.ok(/\$150/i.test(leakHint.hint.script));

      // 7. Rep silent compliance guardrail (if rep accidentally quotes $78/sheet)
      client.ws.send(JSON.stringify({
        event: 'transcript',
        track: 'rep',
        text: 'Usually plywood re-sheathing runs $78 per sheet if needed.'
      }));
      const repGuardrail = await client.waitFor(
        (m) => m.type === 'copilot_hint' && m.hint.category === 'compliance_guardrail' && m.hint.triggeredByTrack === 'rep',
        'rep compliance guardrail'
      );
      assert.ok(repGuardrail.hint.invariantIds.includes('I-05'));

      // 8. Verify ZERO binary/audio frames were ever transmitted back (strictly SILENT co-pilot)
      assert.strictEqual(client.binaryFrames.length, 0, 'Co-Pilot must NEVER transmit audio aloud to customer');

      // 9. Stop & verify rep I-05 violation is captured in telephony_calls QA score & qaViolations
      client.ws.send(JSON.stringify({ event: 'stop' }));
      const qaSummary = await client.waitFor((m) => m.type === 'post_call_summary', 'qa post_call_summary');
      assert.ok(qaSummary.qaScore < 100, `Expected QA penalty for rep I-05 violation, got ${qaSummary.qaScore}`);
      const qaCallDoc = await store.getDoc('telephony_calls', 'CA_OBJECTIONS_01');
      assert.ok(Array.isArray(qaCallDoc.qaViolations) && qaCallDoc.qaViolations.some((v) => v.invariantId === 'I-05'));

      await client.closeAndWait();
    } finally {
      await srv.close();
    }
  });

  // --------------------------------------------------------------------------
  // TEST 6: Twilio Media Stream Failover Envelope Compatibility
  // --------------------------------------------------------------------------
  await runTest('Supports optional Twilio Media Stream JSON envelope (connected/start/media/stop) on failover legs', async () => {
    const store = createMemoryStore();
    const bridge = createCopilotStreamBridge({
      store,
      verifyFirebaseIdToken: createMockVerifier(),
      logger: { warn() {}, log() {} }
    });
    const srv = await startHttpServer(bridge);

    try {
      const client = await connectWsAndCollect(srv.wsUrl, undefined, {
        headers: { Authorization: 'Bearer valid-kara-token' }
      });

      client.ws.send(JSON.stringify({ event: 'connected', protocol: 'Call', version: '1.0.0' }));
      await client.waitFor((m) => m.type === 'copilot_ready', 'copilot_ready');

      client.ws.send(JSON.stringify({
        event: 'start',
        start: {
          streamSid: 'MZ_FAILOVER_999',
          callSid: 'CA_TWILIO_FAILOVER_01',
          tracks: ['inbound', 'outbound'],
          customParameters: {
            caller: '+18015559999',
            rhiveNumber: '+18398676637',
            assignedUid: 'uid_kara'
          }
        }
      }));
      const dossierEvt = await client.waitFor((m) => m.type === 'caller_dossier');
      assert.strictEqual(dossierEvt.sourceMode, 'twilio_failover');
      assert.strictEqual(dossierEvt.callSid, 'CA_TWILIO_FAILOVER_01');

      client.ws.send(JSON.stringify({
        event: 'media',
        media: { track: 'inbound', payload: Buffer.alloc(40, 0xff).toString('base64') }
      }));
      client.ws.send(JSON.stringify({
        event: 'media',
        media: { track: 'outbound', payload: Buffer.alloc(40, 0x7f).toString('base64') }
      }));
      client.ws.send(JSON.stringify({ event: 'stop', stop: { callSid: 'CA_TWILIO_FAILOVER_01' } }));

      const summaryEvt = await client.waitFor((m) => m.type === 'post_call_summary', 'failover post_call_summary');
      assert.strictEqual(summaryEvt.callSid, 'CA_TWILIO_FAILOVER_01');

      const transcriptDoc = await store.getDoc('call_transcripts', 'CA_TWILIO_FAILOVER_01');
      assert.ok(transcriptDoc, 'Expected failover transcript doc');
      assert.strictEqual(transcriptDoc.isDeleted, false);
      assert.strictEqual(transcriptDoc.sourceMode, 'twilio_failover');
      assert.strictEqual(transcriptDoc.audioStats.callerFrames, 1);
      assert.strictEqual(transcriptDoc.audioStats.repFrames, 1);

      await client.closeAndWait();
    } finally {
      await srv.close();
    }
  });

  // --------------------------------------------------------------------------
  // TEST 7: Post-Call Persistence, Guarded Autopilot Queue & FCM Widget #2 Sync
  // --------------------------------------------------------------------------
  await runTest('Persists call_transcripts & telephony_calls (isDeleted:false, ZERO .set/delete), queues Guarded Autopilot & triggers FCM Widget #2 sync', async () => {
    const store = createMemoryStore({
      devices: {
        dev_pixel8: {
          uid: 'uid_michael',
          platform: 'android',
          model: 'Pixel 8 Pro',
          fcmToken: 'fcm_token_pixel_8_pro_abc',
          isDeleted: false
        },
        dev_pixel11: {
          uid: 'uid_michael',
          platform: 'android',
          model: 'Pixel 11 Pro',
          fcmToken: 'fcm_token_pixel_11_pro_xyz',
          isDeleted: false
        },
        dev_deleted: {
          uid: 'uid_michael',
          platform: 'android',
          fcmToken: 'fcm_token_soft_deleted_ignore',
          isDeleted: true
        }
      },
      contacts: {
        '+18015552026': {
          phone: '+18015552026',
          full_name: 'Melony Pulley',
          driveFolderUrl: 'https://drive.google.com/drive/folders/1MelonyDriveFolder',
          isDeleted: false
        }
      }
    });

    const fcmCalls = [];
    const mockFcmPushService = {
      async sendWidgetSyncPush(args) {
        fcmCalls.push(args);
        return {
          success: true,
          deliveredCount: (args.fcmTokens || []).length,
          failedCount: 0,
          staleTokens: []
        };
      }
    };

    const bridge = createCopilotStreamBridge({
      store,
      verifyFirebaseIdToken: createMockVerifier(),
      fcmPushService: mockFcmPushService,
      logger: { warn() {}, log() {} }
    });
    const srv = await startHttpServer(bridge);

    try {
      const client = await connectWsAndCollect(srv.wsUrl, undefined, {
        headers: { Authorization: 'Bearer valid-michael-token' }
      });

      client.ws.send(JSON.stringify({
        event: 'start',
        callSid: 'CA_POSTCALL_E2E',
        callerPhone: '+18015552026',
        rhiveNumber: '+18398676637',
        assignedUid: 'uid_michael',
        propertyAddress: '1420 E 9400 S, Sandy, UT'
      }));
      await client.waitFor((m) => m.type === 'caller_dossier');

      client.ws.send(JSON.stringify({
        event: 'transcript',
        track: 'caller',
        text: 'Your estimate is higher than another bid, and I want to talk to my spouse before we decide—can you call me back tomorrow?'
      }));
      await client.waitFor((m) => m.type === 'copilot_hint' && m.hint.category === 'pricing_pushback');

      client.ws.send(JSON.stringify({
        event: 'transcript',
        track: 'rep',
        text: 'Our certified quote starts at commercial-grade Owens Corning Duration with SureNail 130 MPH wind protection. I will text over access to the certified quote right after we hang up.'
      }));
      await client.waitFor((m) => m.type === 'transcript' && m.line.speaker === 'rep');

      // Explicit stop followed immediately by socket close (must execute idempotently ONCE)
      client.ws.send(JSON.stringify({ event: 'stop' }));
      const summaryEvt = await client.waitFor((m) => m.type === 'post_call_summary', 'post_call_summary');
      await client.closeAndWait();
      await waitMs(40);

      // 1. Verify WS post_call_summary payload
      assert.strictEqual(summaryEvt.callSid, 'CA_POSTCALL_E2E');
      assert.strictEqual(summaryEvt.fcmSyncTriggered, true);
      assert.ok(summaryEvt.approvalsQueued.length >= 2, 'Expected SMS quote link + Honey callback Guarded Autopilot drafts');

      // 2. Verify `call_transcripts/{callSid}`
      const transcriptDoc = await store.getDoc('call_transcripts', 'CA_POSTCALL_E2E');
      assert.ok(transcriptDoc, 'call_transcripts/{callSid} must be persisted');
      assert.strictEqual(transcriptDoc.isDeleted, false);
      assert.strictEqual(transcriptDoc.callerTurnCount, 1);
      assert.strictEqual(transcriptDoc.repTurnCount, 1);
      assert.ok(transcriptDoc.fullTranscript.includes('[CALLER]:'));
      assert.ok(transcriptDoc.fullTranscript.includes('[REP]:'));
      assert.strictEqual(transcriptDoc.zeroTax, true);
      assert.strictEqual(transcriptDoc.twilioMediaStreamCostUsd, 0);

      // 3. Verify `telephony_calls/{callSid}`
      const callDoc = await store.getDoc('telephony_calls', 'CA_POSTCALL_E2E');
      assert.ok(callDoc, 'telephony_calls/{callSid} must be updated');
      assert.strictEqual(callDoc.isDeleted, false);
      assert.ok(typeof callDoc.aiSummary === 'string' && callDoc.aiSummary.length > 20);
      assert.ok(Array.isArray(callDoc.actionItems) && callDoc.actionItems.length > 0);
      assert.ok(['hot', 'positive', 'neutral', 'cautious', 'urgent', 'negative'].includes(callDoc.sentiment));
      assert.ok(typeof callDoc.qaScore === 'number' && callDoc.qaScore >= 90 && callDoc.qaScore <= 100, `Expected high QA score for compliant rep, got ${callDoc.qaScore}`);

      // 4. Verify `ai_approval_queue` Guarded Autopilot items (strictly pending, 18-invariant compliant)
      const approvals = await store.listActive('ai_approval_queue', (a) => a.callSid === 'CA_POSTCALL_E2E');
      assert.ok(approvals.length >= 2, `Expected >=2 approvals, got ${approvals.length}`);
      assert.ok(approvals.some((a) => a.actionType === 'sms'), 'Expected SMS Guarded Autopilot draft');
      assert.ok(approvals.some((a) => a.actionType === 'honey_followup'), 'Expected Honey AI callback draft');
      for (const appr of approvals) {
        assert.strictEqual(appr.status, 'pending', 'Guarded Autopilot drafts MUST remain pending for 1-tap human approval');
        assert.strictEqual(appr.isDeleted, false);
        assert.strictEqual(appr.assignedToUid, 'uid_michael');
        assert.strictEqual(appr.to, '+18015552026');
        const invCheck = validateHintInvariantCompliance(appr.draftBody);
        assert.strictEqual(invCheck.compliant, true, `Approval draft violated invariants: ${JSON.stringify(invCheck.violations)}`);
      }

      // 5. Verify FCM `sendWidgetSyncPush()` fired ONCE with active Pixel tokens (excluding soft-deleted device)
      assert.strictEqual(fcmCalls.length, 1, 'FCM sendWidgetSyncPush must fire exactly ONCE (idempotent across stop + close)');
      assert.deepStrictEqual(
        fcmCalls[0].fcmTokens.slice().sort(),
        ['fcm_token_pixel_11_pro_xyz', 'fcm_token_pixel_8_pro_abc'],
        'Must target active Pixel devices and ignore soft-deleted device'
      );
      assert.strictEqual(fcmCalls[0].payload.event, 'APPROVAL_QUEUE_UPDATED');
      assert.strictEqual(fcmCalls[0].payload.widget, 'hot_leads_approvals');
      assert.strictEqual(fcmCalls[0].payload.callSid, 'CA_POSTCALL_E2E');
      assert.strictEqual(fcmCalls[0].payload.approvalCount, approvals.length);

      // 6. Verify store operations contain ZERO `.set` or hard deletes
      for (const op of store._operations) {
        assert.ok(
          ['safeUpsert:create', 'safeUpsert:update', 'createDocument', 'patchDocument', 'softDeleteDocument'].includes(op.op),
          `Unexpected store operation: ${op.op}`
        );
      }
    } finally {
      await srv.close();
    }
  });

  // --------------------------------------------------------------------------
  // TEST 8: Web Cockpit `copilot.start` Format + Abrupt Disconnect + Zero-Hallucination (I-18)
  // --------------------------------------------------------------------------
  await runTest('Handles Web Cockpit copilot.start format, abrupt disconnect finalization & zero-hallucination (I-18)', async () => {
    const store = createMemoryStore();
    let finalizedPromiseResolve;
    const finalizedDone = new Promise((r) => { finalizedPromiseResolve = r; });

    const bridge = createCopilotStreamBridge({
      store,
      verifyFirebaseIdToken: createMockVerifier(),
      onSessionFinalized: (res) => finalizedPromiseResolve(res),
      logger: { warn() {}, log() {} }
    });
    const srv = await startHttpServer(bridge);

    try {
      const client = await connectWsAndCollect(srv.wsUrl, undefined, {
        headers: { Authorization: 'Bearer valid-michael-token' }
      });

      // Exact message shape from `apps/web/src/voice/zeroTaxRecorder.ts`
      client.ws.send(JSON.stringify({
        type: 'copilot.start',
        callSid: 'CA_SILENT_WEB_01',
        callerPhone: '+18015550001',
        didE164: '+18398676637',
        mimeType: 'audio/webm;codecs=opus',
        zeroTax: true
      }));
      await client.waitFor((m) => m.type === 'caller_dossier');

      // Abrupt close without sending `stop`
      await client.closeAndWait();
      const postRes = await finalizedDone;
      assert.strictEqual(postRes.persisted, true);

      const callDoc = await store.getDoc('telephony_calls', 'CA_SILENT_WEB_01');
      assert.ok(callDoc);
      assert.strictEqual(callDoc.isDeleted, false);
      assert.ok(!/Owens Corning|1 Layer/i.test(callDoc.aiSummary), 'Silent call MUST NOT hallucinate roofing specs (Invariant I-18)');
    } finally {
      await srv.close();
    }
  });

  // --------------------------------------------------------------------------
  // TEST 9: Static Governance Audit (ZERO Firestore `.set()` or Hard `.delete()`)
  // --------------------------------------------------------------------------
  await runTest('Static governance audit: ZERO Firestore .set(), ZERO hard .delete(), ZERO Twilio recording/stream taxes', async () => {
    const bridgePath = path.join(__dirname, '..', 'src', 'voice', 'copilotStreamBridge.js');
    const rawSource = fs.readFileSync(bridgePath, 'utf8');
    // Strip block and line comments before auditing executable code
    const codeOnly = rawSource
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/(^|[^:\\])\/\/.*$/gm, '$1');

    assert.strictEqual(/\.set\s*\(/.test(codeOnly), false, 'Found forbidden .set() call in copilotStreamBridge.js');
    assert.strictEqual(/\.delete\s*\(/.test(codeOnly), false, 'Found forbidden hard .delete() call in copilotStreamBridge.js');
    assert.strictEqual(/record="record-from-answer/i.test(codeOnly), false, 'Found forbidden Twilio recording attribute');
  });

  console.log('========================================================================');
  console.log(`COPILOT BRIDGE VERIFICATION COMPLETE: ${passedCount} / ${passedCount + failedCount} Passed (${failedCount === 0 ? '100%' : 'FAILED'})`);
  console.log('========================================================================');

  if (failedCount > 0) {
    process.exit(1);
  }
}

main().catch((err) => {
  console.error('[FATAL TEST RUNNER ERROR]', err);
  process.exit(1);
});
