'use strict';

/**
 * ============================================================================
 * RHIVE SOVEREIGN TELEPHONY OS - V2 AUTH, RBAC, TWILIO SIG & SOFT-DELETE SUITE
 * ============================================================================
 * Self-contained offline verification suite (ZERO external network required).
 * Covers:
 * 1. Unsigned legacy base64 tokens, alg:none, HS256, expired, tampered JWTs -> REJECTED
 * 2. Real offline RS256 Firebase ID token verification (ephemeral 2048-bit RSA)
 * 3. Bootstrap owner_admin profile + GET /api/v2/me + Twilio Voice Access Token (with FCM push_credential_sid)
 * 4. Presence toggle (ring_me | honey_shield | dnd) & FCM device registration
 * 5. Domain (@rhiveconstruction.com) vs Invite-only personal email login & revocation
 * 6. Strict 3-tier RBAC (owner_admin vs office_dispatcher vs field_rep) across users, invites, numbers, porting, approvals
 * 7. Idempotent 7-DID seed helper (+18398676637, +17438876637, +13149376637, +18577676637, +18014491451, +18014410024, +14354176637)
 * 8. Guarded Autopilot 1-Tap Approval Queue (role-scoped GET, POST, PATCH, approve callback execution, double-approve 409, dismiss)
 * 9. Twilio HMAC-SHA1 X-Twilio-Signature validation (form-POST & JSON bodySHA256)
 * 10. User Rule [3] Soft-Delete enforcement & static audit (ZERO `.set()` or hard Firestore `.delete()`)
 * ============================================================================
 */

const assert = require('assert');
const crypto = require('crypto');
const fs = require('fs');
const http = require('http');
const Module = require('module');
const path = require('path');

// Support running directly inside a git worktree where node_modules lives in the main repo root
(function ensureWorktreeNodeModules() {
  const repoRoot = path.resolve(__dirname, '..');
  if (fs.existsSync(path.join(repoRoot, 'node_modules'))) return;
  const dotGitPath = path.join(repoRoot, '.git');
  if (!fs.existsSync(dotGitPath) || !fs.statSync(dotGitPath).isFile()) return;
  const gitFile = fs.readFileSync(dotGitPath, 'utf8');
  const match = gitFile.match(/^gitdir:\s*(.+)$/im);
  if (!match) return;
  const gitDir = path.resolve(repoRoot, match[1].trim());
  const commonDirFile = path.join(gitDir, 'commondir');
  const commonGitDir = fs.existsSync(commonDirFile)
    ? path.resolve(gitDir, fs.readFileSync(commonDirFile, 'utf8').trim())
    : path.resolve(gitDir, '..', '..');
  const mainRepoRoot = path.resolve(commonGitDir, '..');
  const mainNodeModules = path.join(mainRepoRoot, 'node_modules');
  if (fs.existsSync(mainNodeModules)) {
    process.env.NODE_PATH = process.env.NODE_PATH
      ? `${mainNodeModules}${path.delimiter}${process.env.NODE_PATH}`
      : mainNodeModules;
    Module._initPaths();
  }
})();

const express = require('express');

const {
  createMemoryStore,
  createRequireAuth,
  createRequireTwilioSignature,
  computeTwilioSignature,
  bootstrapAdminProfile,
  verifyFirebaseIdToken
} = require('../src/auth/firebaseAuthMiddleware');
const { createUsersRouter } = require('../src/routes/usersRoutes');
const { createNumbersRouter, seedRhiveNumbers, RHIVE_DEFAULT_NUMBERS } = require('../src/routes/numbersRoutes');
const { createApprovalsRouter } = require('../src/routes/approvalsRoutes');

const PROJECT_ID = 'rhive-quantum-quoter';
const KEY_ID = 'test-firebase-kid-1';
const TWILIO_AUTH_TOKEN = 'test_twilio_auth_token_rhive_2026';

// Generate real ephemeral RSA keypairs offline for cryptographic RS256 JWT tests
const validKeys = crypto.generateKeyPairSync('rsa', {
  modulusLength: 2048,
  publicKeyEncoding: { type: 'spki', format: 'pem' },
  privateKeyEncoding: { type: 'pkcs8', format: 'pem' }
});

const rogueKeys = crypto.generateKeyPairSync('rsa', {
  modulusLength: 2048,
  publicKeyEncoding: { type: 'spki', format: 'pem' },
  privateKeyEncoding: { type: 'pkcs8', format: 'pem' }
});

function signFirebaseJwt(claims, {
  privateKey = validKeys.privateKey,
  kid = KEY_ID,
  alg = 'RS256',
  aud = PROJECT_ID,
  iss = `https://securetoken.google.com/${PROJECT_ID}`,
  expOffsetSec = 3600
} = {}) {
  const nowSec = Math.floor(Date.now() / 1000);
  const header = { alg, typ: 'JWT', kid };
  const payload = {
    iss,
    aud,
    auth_time: nowSec - 10,
    iat: nowSec - 5,
    exp: nowSec + expOffsetSec,
    sub: claims.uid,
    user_id: claims.uid,
    email: claims.email,
    email_verified: claims.email_verified !== undefined ? claims.email_verified : true,
    name: claims.name || claims.email.split('@')[0],
    ...claims
  };
  const b64Header = Buffer.from(JSON.stringify(header)).toString('base64url');
  const b64Payload = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const signingInput = `${b64Header}.${b64Payload}`;
  const signer = crypto.createSign('RSA-SHA256');
  signer.update(signingInput);
  signer.end();
  const signature = signer.sign(privateKey).toString('base64url');
  return `${signingInput}.${signature}`;
}

let totalTests = 0;
let passedTests = 0;

async function test(name, fn) {
  totalTests++;
  try {
    await fn();
    passedTests++;
    console.log(`  [PASS] ${name}`);
  } catch (err) {
    console.error(`  [FAIL] ${name}: ${err.message}`);
    throw err;
  }
}

async function runSuite() {
  console.log('================================================================');
  console.log('RHIVE SOVEREIGN TELEPHONY OS - V2 AUTH & RBAC VERIFICATION');
  console.log('================================================================');

  const store = createMemoryStore();
  const presenceEvents = [];
  const numberCacheInvalidations = [];
  const dispatchedSms = [];
  const dispatchedHoney = [];

  const requireAuth = createRequireAuth({
    store,
    projectId: PROJECT_ID,
    publicKeys: { [KEY_ID]: validKeys.publicKey }
  });

  const requireTwilioSignature = createRequireTwilioSignature({
    authToken: TWILIO_AUTH_TOKEN
  });

  const app = express();
  app.use(express.json({
    verify: (req, _res, buf) => {
      req.rawBody = buf.toString('utf8');
    }
  }));
  app.use(express.urlencoded({ extended: false }));

  app.use('/api/v2', createUsersRouter({
    store,
    requireAuth,
    twilioConfig: {
      accountSid: 'AC_TEST_RHIVE_123456',
      apiKeySid: 'SK_TEST_KEY_123456',
      apiSecret: 'test_twilio_api_secret_xyz',
      appSid: 'AP5cbc2ac9c93cd200821821ba09cc9198',
      pushCredentialSid: 'CR_TEST_FCM_CRED'
    },
    onPresenceChanged: async (evt) => {
      presenceEvents.push(evt);
    }
  }));

  app.use('/api/v2', createNumbersRouter({
    store,
    requireAuth,
    onNumberUpdated: async (e164) => {
      numberCacheInvalidations.push(e164);
    }
  }));

  app.use('/api/v2', createApprovalsRouter({
    store,
    requireAuth,
    carrierRouter: {
      async sendSms(payload) {
        if (payload.to === '+18015550009') {
          throw new Error('Simulated carrier upstream failure');
        }
        dispatchedSms.push(payload);
        return { dispatched: true, provider: 'twilio', sid: `SM_TEST_${dispatchedSms.length}` };
      }
    },
    honeyDispatcher: {
      async dispatch(payload) {
        dispatchedHoney.push(payload);
        return { dispatched: true, channel: 'honey_ai', jobId: `HJ_TEST_${dispatchedHoney.length}` };
      }
    }
  }));

  // Twilio webhook test routes guarded by requireTwilioSignature
  app.post('/webhooks/twilio/voice', requireTwilioSignature, (req, res) => {
    res.json({ success: true, verified: req.twilioSignatureVerified, callSid: req.body.CallSid || null });
  });

  app.post('/webhooks/twilio/porting', requireTwilioSignature, (req, res) => {
    res.json({ success: true, verified: req.twilioSignatureVerified, event: req.body.event || null });
  });

  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;

  async function api(method, route, { token = null, body = null, headers = {} } = {}) {
    const reqHeaders = { ...headers };
    if (token) reqHeaders.Authorization = `Bearer ${token}`;
    if (body !== null && !reqHeaders['Content-Type']) {
      reqHeaders['Content-Type'] = 'application/json';
    }
    const res = await fetch(`${baseUrl}${route}`, {
      method,
      headers: reqHeaders,
      body: body !== null ? (typeof body === 'string' ? body : JSON.stringify(body)) : undefined
    });
    const json = await res.json().catch(() => ({}));
    return { status: res.status, json };
  }

  // Mint valid RS256 Firebase tokens for test personas
  const michaelToken = signFirebaseJwt({
    uid: 'uid_michael',
    email: 'michael@rhiveconstruction.com',
    name: 'Michael Robinson'
  });
  const vanToken = signFirebaseJwt({
    uid: 'uid_van',
    email: 'van@rhiveconstruction.com',
    name: 'Van Field'
  });
  const personalUninvitedToken = signFirebaseJwt({
    uid: 'uid_stranger',
    email: 'stranger@gmail.com',
    name: 'External Stranger'
  });
  const personalInvitedToken = signFirebaseJwt({
    uid: 'uid_mjrob_personal',
    email: 'mjrob14@gmail.com',
    name: 'Michael Personal'
  });
  const expiredInviteUserToken = signFirebaseJwt({
    uid: 'uid_expired_guest',
    email: 'expired.guest@gmail.com',
    name: 'Expired Guest'
  });

  try {
    // ------------------------------------------------------------------------
    // 1. UNSIGNED LEGACY TOKENS & CRYPTOGRAPHIC REJECTION
    // ------------------------------------------------------------------------
    await test('Rejects missing Authorization header with 401', async () => {
      const res = await api('GET', '/api/v2/me');
      assert.strictEqual(res.status, 401);
      assert.strictEqual(res.json.code, 'MISSING_TOKEN');
    });

    await test('Rejects legacy 1-part unsigned base64url token with 401 UNSIGNED_TOKEN_REJECTED', async () => {
      const legacyUnsigned = Buffer.from(JSON.stringify({
        email: 'michael@rhiveconstruction.com',
        role: 'owner_admin',
        exp: Date.now() + 3600000
      })).toString('base64url');
      const res = await api('GET', '/api/v2/me', { token: legacyUnsigned });
      assert.strictEqual(res.status, 401);
      assert.strictEqual(res.json.code, 'UNSIGNED_TOKEN_REJECTED');

      // Also verify rejection when sent via legacy x-rhive-token header
      const resHeader = await api('GET', '/api/v2/me', { headers: { 'x-rhive-token': legacyUnsigned } });
      assert.strictEqual(resHeader.status, 401);
      assert.strictEqual(resHeader.json.code, 'UNSIGNED_TOKEN_REJECTED');
    });

    await test('Rejects JWT with alg:"none" and empty signature', async () => {
      const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
      const noneJwt = `${b64({ alg: 'none', typ: 'JWT' })}.${b64({ sub: 'uid_michael', email: 'michael@rhiveconstruction.com', exp: Math.floor(Date.now() / 1000) + 3600 })}.unsigned_padding_to_test_alg_rejection_12345678901234567890`;
      const resNone = await api('GET', '/api/v2/me', { token: noneJwt });
      assert.strictEqual(resNone.status, 401);
      assert.strictEqual(resNone.json.code, 'UNSIGNED_TOKEN_REJECTED');

      const emptySigJwt = `${b64({ alg: 'RS256', typ: 'JWT' })}.${b64({ sub: 'uid_michael', exp: Math.floor(Date.now() / 1000) + 3600 })}.`;
      const resEmpty = await api('GET', '/api/v2/me', { token: emptySigJwt });
      assert.strictEqual(resEmpty.status, 401);
      assert.strictEqual(resEmpty.json.code, 'UNSIGNED_TOKEN_REJECTED');
    });

    await test('Rejects symmetric HS256 JWT, expired token, rogue-key RS256 token, wrong aud, and unverified email', async () => {
      const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
      const hsSig = crypto.createHmac('sha256', 'secret').update('a.b').digest('base64url');
      const hsJwt = `${b64({ alg: 'HS256', typ: 'JWT' })}.${b64({ sub: 'uid_michael', email: 'michael@rhiveconstruction.com', exp: Math.floor(Date.now() / 1000) + 3600 })}.${hsSig}${hsSig}`;
      assert.strictEqual((await api('GET', '/api/v2/me', { token: hsJwt })).status, 401);

      const expiredJwt = signFirebaseJwt({ uid: 'uid_michael', email: 'michael@rhiveconstruction.com' }, { expOffsetSec: -60 });
      const resExp = await api('GET', '/api/v2/me', { token: expiredJwt });
      assert.strictEqual(resExp.status, 401);
      assert.strictEqual(resExp.json.code, 'TOKEN_EXPIRED');

      const rogueJwt = signFirebaseJwt({ uid: 'uid_michael', email: 'michael@rhiveconstruction.com' }, { privateKey: rogueKeys.privateKey });
      const resRogue = await api('GET', '/api/v2/me', { token: rogueJwt });
      assert.strictEqual(resRogue.status, 401);
      assert.strictEqual(resRogue.json.code, 'INVALID_SIGNATURE');

      const wrongAudJwt = signFirebaseJwt({ uid: 'uid_michael', email: 'michael@rhiveconstruction.com' }, { aud: 'other-gcp-project' });
      const resAud = await api('GET', '/api/v2/me', { token: wrongAudJwt });
      assert.strictEqual(resAud.status, 401);
      assert.strictEqual(resAud.json.code, 'INVALID_AUDIENCE');

      const unverifiedJwt = signFirebaseJwt({ uid: 'uid_unv', email: 'unv@rhiveconstruction.com', email_verified: false });
      const resUnv = await api('GET', '/api/v2/me', { token: unverifiedJwt });
      assert.strictEqual(resUnv.status, 403);
      assert.strictEqual(resUnv.json.code, 'EMAIL_NOT_VERIFIED');
    });

    await test('Step 5 OAuth2Client fallback fails closed without valid non-dummy clientId and enforces audience when configured', async () => {
      let oauthCalls = [];
      const mockOAuthClient = {
        async verifyIdToken(opts) {
          oauthCalls.push(opts);
          return {
            getPayload: () => ({
              sub: 'uid_gis_user',
              email: 'gis@rhiveconstruction.com',
              email_verified: true,
              name: 'GIS User'
            })
          };
        }
      };

      // Unset clientId -> Step 5 MUST be skipped (fail closed)
      await assert.rejects(
        () => verifyFirebaseIdToken(michaelToken, {
          useFirebaseAdmin: false,
          useCerts: false,
          googleClientId: '',
          firebaseApiKey: '',
          oauth2Client: mockOAuthClient
        }),
        (err) => err.status === 401 && err.code === 'INVALID_ID_TOKEN'
      );
      assert.strictEqual(oauthCalls.length, 0, 'OAuth2Client must NOT run when googleClientId is empty');

      // Dummy clientId -> Step 5 MUST be skipped (fail closed)
      await assert.rejects(
        () => verifyFirebaseIdToken(michaelToken, {
          useFirebaseAdmin: false,
          useCerts: false,
          googleClientId: '910835773728-dummy.apps.googleusercontent.com',
          firebaseApiKey: '',
          oauth2Client: mockOAuthClient
        }),
        (err) => err.status === 401 && err.code === 'INVALID_ID_TOKEN'
      );
      assert.strictEqual(oauthCalls.length, 0, 'OAuth2Client must NOT run for dummy googleClientId');

      // Valid non-dummy clientId -> Step 5 runs and strictly passes audience
      const verified = await verifyFirebaseIdToken(michaelToken, {
        useFirebaseAdmin: false,
        useCerts: false,
        googleClientId: '910835773728-realprodclient.apps.googleusercontent.com',
        firebaseApiKey: '',
        oauth2Client: mockOAuthClient
      });
      assert.strictEqual(oauthCalls.length, 1);
      assert.strictEqual(oauthCalls[0].audience, '910835773728-realprodclient.apps.googleusercontent.com');
      assert.strictEqual(verified.email, 'gis@rhiveconstruction.com');
    });

    await test('Step 6 Identity Toolkit accounts:lookup fails closed when emailVerified is undefined or false', async () => {
      // emailVerified === undefined -> MUST reject 403 EMAIL_NOT_VERIFIED
      await assert.rejects(
        () => verifyFirebaseIdToken(michaelToken, {
          useFirebaseAdmin: false,
          useCerts: false,
          googleClientId: '',
          firebaseApiKey: 'test-firebase-api-key',
          httpPost: async () => ({
            data: {
              users: [{ localId: 'uid_undef', email: 'undef@rhiveconstruction.com', displayName: 'Undef' }]
            }
          })
        }),
        (err) => err.status === 403 && err.code === 'EMAIL_NOT_VERIFIED'
      );

      // emailVerified === false -> MUST reject 403 EMAIL_NOT_VERIFIED
      await assert.rejects(
        () => verifyFirebaseIdToken(michaelToken, {
          useFirebaseAdmin: false,
          useCerts: false,
          googleClientId: '',
          firebaseApiKey: 'test-firebase-api-key',
          httpPost: async () => ({
            data: {
              users: [{ localId: 'uid_false', email: 'false@rhiveconstruction.com', emailVerified: false }]
            }
          })
        }),
        (err) => err.status === 403 && err.code === 'EMAIL_NOT_VERIFIED'
      );

      // emailVerified === true -> accepted
      const ok = await verifyFirebaseIdToken(michaelToken, {
        useFirebaseAdmin: false,
        useCerts: false,
        googleClientId: '',
        firebaseApiKey: 'test-firebase-api-key',
        httpPost: async () => ({
          data: {
            users: [{ localId: 'uid_ok', email: 'ok@rhiveconstruction.com', emailVerified: true, displayName: 'Verified User' }]
          }
        })
      });
      assert.strictEqual(ok.uid, 'uid_ok');
      assert.strictEqual(ok.emailVerified, true);
    });

    // ------------------------------------------------------------------------
    // 2. BOOTSTRAP ADMIN, /me, TWILIO VOICE TOKEN, PRESENCE & DEVICES
    // ------------------------------------------------------------------------
    await test('Bootstraps owner_admin on first login and returns Twilio Voice Access Token with FCM push_credential_sid', async () => {
      const res = await api('GET', '/api/v2/me', { token: michaelToken });
      assert.strictEqual(res.status, 200);
      assert.strictEqual(res.json.role, 'owner_admin');
      assert.strictEqual(res.json.twilioIdentity, 'client:uid_michael');
      assert.strictEqual(res.json.presenceMode, 'ring_me');
      assert.strictEqual(res.json.assignedNumberIds.length, 7);
      assert(res.json.voiceToken, 'voiceToken must be minted');

      const parts = res.json.voiceToken.split('.');
      assert.strictEqual(parts.length, 3);
      const tokenPayload = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'));
      assert.strictEqual(tokenPayload.grants.identity, 'client:uid_michael');
      assert.strictEqual(tokenPayload.grants.voice.incoming.allow, true);
      assert.strictEqual(tokenPayload.grants.voice.push_credential_sid, 'CR_TEST_FCM_CRED');

      // Direct bootstrapAdminProfile idempotency check
      const again = await bootstrapAdminProfile({
        uid: 'uid_michael',
        email: 'michael@rhiveconstruction.com',
        store
      });
      assert.strictEqual(again.role, 'owner_admin');
      assert.strictEqual(again.isDeleted, false);
    });

    await test('PATCH /me/presence toggles ring_me | honey_shield | dnd and rejects invalid modes', async () => {
      const bad = await api('PATCH', '/api/v2/me/presence', {
        token: michaelToken,
        body: { presenceMode: 'on_vacation' }
      });
      assert.strictEqual(bad.status, 400);

      for (const mode of ['honey_shield', 'dnd', 'ring_me']) {
        const ok = await api('PATCH', '/api/v2/me/presence', {
          token: michaelToken,
          body: { presenceMode: mode }
        });
        assert.strictEqual(ok.status, 200);
        assert.strictEqual(ok.json.presenceMode, mode);
      }
      assert.strictEqual(presenceEvents.length, 3);
    });

    await test('POST /me/devices registers Android Pixel & Chrome FCM tokens and soft-deletes cleanly', async () => {
      const pixel = await api('POST', '/api/v2/me/devices', {
        token: michaelToken,
        body: { fcmToken: 'fcm_pixel9_pro_token_abc123', platform: 'android', deviceLabel: 'Michael Pixel 9 Pro' }
      });
      assert.strictEqual(pixel.status, 201);
      assert.strictEqual(pixel.json.device.platform, 'android');

      const chrome = await api('POST', '/api/v2/me/devices', {
        token: michaelToken,
        body: { fcmToken: 'fcm_chrome_desktop_token_xyz789', platform: 'chrome', deviceLabel: 'Office Chrome' }
      });
      assert.strictEqual(chrome.status, 201);

      const meRes = await api('GET', '/api/v2/me', { token: michaelToken });
      assert.strictEqual(meRes.json.devices.length, 2);

      // Soft-delete Chrome device
      const delRes = await api('DELETE', `/api/v2/me/devices/${chrome.json.device.deviceId}`, { token: michaelToken });
      assert.strictEqual(delRes.status, 200);
      assert.strictEqual(delRes.json.deleted.isDeleted, true);

      const meAfter = await api('GET', '/api/v2/me', { token: michaelToken });
      assert.strictEqual(meAfter.json.devices.length, 1);

      // Backing doc still exists with isDeleted: true (no hard delete)
      const storedDevice = await store.getDoc('devices', chrome.json.device.deviceId);
      assert(storedDevice && storedDevice.isDeleted === true, 'Soft-deleted device must remain in store');
    });

    // ------------------------------------------------------------------------
    // 3. DOMAIN VS INVITE-BASED PERSONAL EMAIL ACCESS CONTROL
    // ------------------------------------------------------------------------
    await test('Rejects uninvited personal email, allows @rhiveconstruction.com as field_rep, allows invited personal email with assigned role', async () => {
      // Uninvited personal email -> 403 INVITE_REQUIRED
      const uninvited = await api('GET', '/api/v2/me', { token: personalUninvitedToken });
      assert.strictEqual(uninvited.status, 403);
      assert.strictEqual(uninvited.json.code, 'INVITE_REQUIRED');

      // Domain user -> allowed as field_rep
      const vanMe = await api('GET', '/api/v2/me', { token: vanToken });
      assert.strictEqual(vanMe.status, 200);
      assert.strictEqual(vanMe.json.role, 'field_rep');

      // Admin invites personal email as office_dispatcher
      const invRes = await api('POST', '/api/v2/invites', {
        token: michaelToken,
        body: {
          email: 'MJRob14@gmail.com',
          role: 'office_dispatcher',
          assignedNumberIds: ['+18014491451', '+14354176637'],
          note: 'Personal Google account for Michael mobile dispatch'
        }
      });
      assert.strictEqual(invRes.status, 201);
      assert.strictEqual(invRes.json.invite.email, 'mjrob14@gmail.com');
      assert.strictEqual(invRes.json.invite.status, 'pending');

      // Invited personal email logs in -> 200 & role office_dispatcher & invite transitions to accepted
      const personalMe = await api('GET', '/api/v2/me', { token: personalInvitedToken });
      assert.strictEqual(personalMe.status, 200);
      assert.strictEqual(personalMe.json.role, 'office_dispatcher');
      assert.deepStrictEqual(personalMe.json.assignedNumberIds, ['+18014491451', '+14354176637']);

      const inviteAfterLogin = await store.getDoc('invites', 'mjrob14@gmail.com');
      assert.strictEqual(inviteAfterLogin.status, 'accepted');
      assert.strictEqual(inviteAfterLogin.acceptedByUid, 'uid_mjrob_personal');

      // Expired pending invite -> 403
      await api('POST', '/api/v2/invites', {
        token: michaelToken,
        body: {
          email: 'expired.guest@gmail.com',
          role: 'field_rep',
          expiresAt: new Date(Date.now() - 60000).toISOString()
        }
      });
      const expLogin = await api('GET', '/api/v2/me', { token: expiredInviteUserToken });
      assert.strictEqual(expLogin.status, 403);
      assert.strictEqual(expLogin.json.code, 'INVITE_REQUIRED');

      // Revoking personal invite immediately blocks access, restoring re-enables access
      const revokeRes = await api('PATCH', '/api/v2/invites/mjrob14@gmail.com', {
        token: michaelToken,
        body: { status: 'revoked' }
      });
      assert.strictEqual(revokeRes.status, 200);
      assert.strictEqual((await api('GET', '/api/v2/me', { token: personalInvitedToken })).status, 403);

      await api('PATCH', '/api/v2/invites/mjrob14@gmail.com', {
        token: michaelToken,
        body: { status: 'accepted' }
      });
      assert.strictEqual((await api('GET', '/api/v2/me', { token: personalInvitedToken })).status, 200);
    });

    // ------------------------------------------------------------------------
    // 4. 3-TIER RBAC GUARDS (owner_admin vs office_dispatcher vs field_rep)
    // ------------------------------------------------------------------------
    await test('Enforces owner_admin-only guards on /users and /invites', async () => {
      // owner_admin succeeds
      assert.strictEqual((await api('GET', '/api/v2/users', { token: michaelToken })).status, 200);
      assert.strictEqual((await api('GET', '/api/v2/invites', { token: michaelToken })).status, 200);

      // office_dispatcher blocked (403)
      const dispUsers = await api('GET', '/api/v2/users', { token: personalInvitedToken });
      assert.strictEqual(dispUsers.status, 403);
      assert.strictEqual(dispUsers.json.code, 'FORBIDDEN_ROLE');
      assert.strictEqual((await api('POST', '/api/v2/invites', {
        token: personalInvitedToken,
        body: { email: 'blocked@gmail.com', role: 'field_rep' }
      })).status, 403);

      // field_rep blocked (403)
      assert.strictEqual((await api('GET', '/api/v2/users', { token: vanToken })).status, 403);
      assert.strictEqual((await api('PATCH', '/api/v2/users/uid_van', {
        token: vanToken,
        body: { role: 'owner_admin' }
      })).status, 403);
    });

    // ------------------------------------------------------------------------
    // 5. TELEPHONY NUMBERS CRUD, 7-DID SEED & PORTING WAVES RBAC
    // ------------------------------------------------------------------------
    await test('Seeds all 7 RHIVE DIDs idempotently and enforces owner_admin writes / authenticated reads on numbers & porting', async () => {
      // field_rep & office_dispatcher cannot seed or write numbers/porting
      assert.strictEqual((await api('POST', '/api/v2/numbers/seed', { token: vanToken })).status, 403);
      assert.strictEqual((await api('POST', '/api/v2/numbers/seed', { token: personalInvitedToken })).status, 403);

      // owner_admin seeds all 7 DIDs
      const seedRes = await api('POST', '/api/v2/numbers/seed', { token: michaelToken });
      assert.strictEqual(seedRes.status, 201);
      assert.strictEqual(seedRes.json.total, 7);

      const expectedDids = [
        '+18398676637',
        '+17438876637',
        '+13149376637',
        '+18577676637',
        '+18014491451',
        '+18014410024',
        '+14354176637'
      ];
      const seededE164s = seedRes.json.numbers.map((n) => n.e164);
      for (const did of expectedDids) {
        assert(seededE164s.includes(did), `Missing seeded RHIVE DID: ${did}`);
      }

      // Direct helper idempotency
      const seed2 = await seedRhiveNumbers({ store });
      assert.strictEqual(seed2.total, RHIVE_DEFAULT_NUMBERS.length);

      // All 3 roles can read /numbers and /porting
      for (const tok of [michaelToken, personalInvitedToken, vanToken]) {
        const numRes = await api('GET', '/api/v2/numbers', { token: tok });
        assert.strictEqual(numRes.status, 200);
        assert.strictEqual(numRes.json.count, 7);

        const portRes = await api('GET', '/api/v2/porting', { token: tok });
        assert.strictEqual(portRes.status, 200);
        assert.strictEqual(portRes.json.count, 7);
      }

      // owner_admin updates Canary DID routing & porting milestone; non-admins get 403
      assert.strictEqual((await api('PATCH', '/api/v2/numbers/%2B17438876637', {
        token: personalInvitedToken,
        body: { provider: 'twilio' }
      })).status, 403);

      const patchNum = await api('PATCH', '/api/v2/numbers/%2B17438876637', {
        token: michaelToken,
        body: {
          provider: 'twilio',
          routingPolicy: 'hybrid_sim_ring',
          ringUserUids: ['uid_michael'],
          ringTimeoutSec: 15,
          tenDlcRegistered: true,
          cnamRegistered: true,
          stirShakenAttested: true
        }
      });
      assert.strictEqual(patchNum.status, 200);
      assert.strictEqual(patchNum.json.number.provider, 'twilio');
      assert.strictEqual(patchNum.json.number.tenDlcRegistered, true);
      assert(numberCacheInvalidations.includes('+17438876637'), 'onNumberUpdated hook must fire');

      assert.strictEqual((await api('PATCH', '/api/v2/porting/%2B17438876637', {
        token: vanToken,
        body: { status: 'foc_completed' }
      })).status, 403);

      const patchWave = await api('PATCH', '/api/v2/porting/%2B17438876637', {
        token: michaelToken,
        body: {
          status: 'shield_bound',
          transferMode: 'twilio_internal_transfer',
          losingAccountSid: 'AC_JUSTCALL_TEST',
          milestones: { webhooks_bound: { completed: true } }
        }
      });
      assert.strictEqual(patchWave.status, 200);
      assert.strictEqual(patchWave.json.wave.status, 'shield_bound');
    });

    // ------------------------------------------------------------------------
    // 6. GUARDED AUTOPILOT 1-TAP APPROVAL QUEUE
    // ------------------------------------------------------------------------
    await test('Approvals queue enforces role scoping, edit-while-pending, callback dispatch, double-approve 409, and dismiss', async () => {
      // Van (field_rep) creates his own SMS draft
      const vanDraftRes = await api('POST', '/api/v2/approvals', {
        token: vanToken,
        body: {
          actionType: 'sms',
          to: '+18015551234',
          fromNumber: '+18398676637',
          contactName: 'Jane Homeowner',
          draftBody: 'Hi Jane, Van from RHIVE Roofing is 15 mins away for your roof inspection.',
          confidence: 0.94
        }
      });
      assert.strictEqual(vanDraftRes.status, 201);
      const vanDraftId = vanDraftRes.json.approval.id;

      // Michael (owner_admin) creates an executive honey_followup draft assigned to himself
      const execDraftRes = await api('POST', '/api/v2/approvals', {
        token: michaelToken,
        body: {
          actionType: 'honey_followup',
          to: '+18015559999',
          fromNumber: '+18014491451',
          contactName: 'Commercial Property Owner',
          draftBody: 'Follow up with commercial bid schedule for Thursday.',
          assignedToUid: 'uid_michael'
        }
      });
      assert.strictEqual(execDraftRes.status, 201);
      const execDraftId = execDraftRes.json.approval.id;

      // field_rep only sees own scoped draft; office_dispatcher sees all
      const vanList = await api('GET', '/api/v2/approvals', { token: vanToken });
      assert.strictEqual(vanList.status, 200);
      assert.strictEqual(vanList.json.scope, 'assigned');
      assert.strictEqual(vanList.json.count, 1);
      assert.strictEqual(vanList.json.approvals[0].id, vanDraftId);

      // field_rep CANNOT access, edit, or approve Michael's draft
      assert.strictEqual((await api('GET', `/api/v2/approvals/${execDraftId}`, { token: vanToken })).status, 403);
      assert.strictEqual((await api('PATCH', `/api/v2/approvals/${execDraftId}`, {
        token: vanToken,
        body: { draftBody: 'Hijack' }
      })).status, 403);
      assert.strictEqual((await api('POST', `/api/v2/approvals/${execDraftId}/approve`, { token: vanToken })).status, 403);

      // field_rep edits own draft body
      const editRes = await api('PATCH', `/api/v2/approvals/${vanDraftId}`, {
        token: vanToken,
        body: { draftBody: 'Hi Jane, Van from RHIVE Roofing is 10 mins away!' }
      });
      assert.strictEqual(editRes.status, 200);
      assert.strictEqual(editRes.json.approval.draftBody, 'Hi Jane, Van from RHIVE Roofing is 10 mins away!');
      assert(editRes.json.approval.previousDraftBody.includes('15 mins'));

      // office_dispatcher sees BOTH drafts and approves Van's SMS draft -> executes carrierRouter.sendSms
      const dispList = await api('GET', '/api/v2/approvals', { token: personalInvitedToken });
      assert.strictEqual(dispList.status, 200);
      assert.strictEqual(dispList.json.scope, 'all');
      assert.strictEqual(dispList.json.count, 2);

      const approveSms = await api('POST', `/api/v2/approvals/${vanDraftId}/approve`, { token: personalInvitedToken });
      assert.strictEqual(approveSms.status, 200);
      assert.strictEqual(approveSms.json.approval.status, 'approved');
      assert.strictEqual(approveSms.json.executionResult.provider, 'twilio');
      assert.strictEqual(dispatchedSms.length, 1);
      assert.strictEqual(dispatchedSms[0].to, '+18015551234');

      // Double-approve prevented with 409; editing approved draft prevented with 409
      const dupApprove = await api('POST', `/api/v2/approvals/${vanDraftId}/approve`, { token: michaelToken });
      assert.strictEqual(dupApprove.status, 409);
      assert.strictEqual(dispatchedSms.length, 1);
      assert.strictEqual((await api('PATCH', `/api/v2/approvals/${vanDraftId}`, {
        token: michaelToken,
        body: { draftBody: 'Too late' }
      })).status, 409);

      // Approve non-SMS draft -> executes honeyDispatcher.dispatch
      const approveHoney = await api('POST', `/api/v2/approvals/${execDraftId}/approve`, { token: michaelToken });
      assert.strictEqual(approveHoney.status, 200);
      assert.strictEqual(dispatchedHoney.length, 1);
      assert.strictEqual(approveHoney.json.executionResult.channel, 'honey_ai');

      // Dismiss a pending draft
      const toDismiss = await api('POST', '/api/v2/approvals', {
        token: vanToken,
        body: { actionType: 'sms', to: '+18015550000', draftBody: 'Duplicate follow-up' }
      });
      const dismissRes = await api('POST', `/api/v2/approvals/${toDismiss.json.approval.id}/dismiss`, {
        token: vanToken,
        body: { reason: 'Already called customer' }
      });
      assert.strictEqual(dismissRes.status, 200);
      assert.strictEqual(dismissRes.json.approval.status, 'dismissed');

      // Approval execution failure returns 502 and marks draft status = failed
      const failingDraft = await api('POST', '/api/v2/approvals', {
        token: michaelToken,
        body: { actionType: 'sms', to: '+18015550009', fromNumber: '+18398676637', draftBody: 'Trigger error' }
      });
      const failApprove = await api('POST', `/api/v2/approvals/${failingDraft.json.approval.id}/approve`, {
        token: michaelToken
      });
      assert.strictEqual(failApprove.status, 502);
      assert.strictEqual(failApprove.json.code, 'APPROVAL_EXECUTION_FAILED');
      const failedStored = await store.getDoc('ai_approval_queue', failingDraft.json.approval.id);
      assert.strictEqual(failedStored.status, 'failed');
      assert(failedStored.executionError.includes('Simulated carrier upstream failure'));
    });

    // ------------------------------------------------------------------------
    // 7. TWILIO HMAC-SHA1 X-TWILIO-SIGNATURE VERIFICATION
    // ------------------------------------------------------------------------
    await test('Validates Twilio HMAC-SHA1 X-Twilio-Signature on form-POST and JSON bodySHA256 webhooks', async () => {
      const voiceUrl = `${baseUrl}/webhooks/twilio/voice`;
      const formParams = {
        CallSid: 'CA_TEST_998877',
        From: '+18015550199',
        To: '+18398676637',
        CallStatus: 'ringing'
      };
      const validSig = computeTwilioSignature(voiceUrl, formParams, TWILIO_AUTH_TOKEN);
      const formBody = new URLSearchParams(formParams).toString();

      // Valid signature -> 200
      const okRes = await api('POST', '/webhooks/twilio/voice', {
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          'X-Twilio-Signature': validSig
        },
        body: formBody
      });
      assert.strictEqual(okRes.status, 200);
      assert.strictEqual(okRes.json.verified, true);
      assert.strictEqual(okRes.json.callSid, 'CA_TEST_998877');

      // Tampered param -> 403
      const tamperedBody = new URLSearchParams({ ...formParams, From: '+19995550000' }).toString();
      const tamperedRes = await api('POST', '/webhooks/twilio/voice', {
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          'X-Twilio-Signature': validSig
        },
        body: tamperedBody
      });
      assert.strictEqual(tamperedRes.status, 403);
      assert.strictEqual(tamperedRes.json.code, 'INVALID_TWILIO_SIGNATURE');

      // Missing signature -> 403
      const missingRes = await api('POST', '/webhooks/twilio/voice', {
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: formBody
      });
      assert.strictEqual(missingRes.status, 403);
      assert.strictEqual(missingRes.json.code, 'MISSING_TWILIO_SIGNATURE');

      // JSON webhook with bodySHA256
      const jsonPayload = JSON.stringify({ event: 'porting.completed', phoneNumber: '+17438876637' });
      const bodySha = crypto.createHash('sha256').update(jsonPayload, 'utf8').digest('hex');
      const portingPath = `/webhooks/twilio/porting?bodySHA256=${bodySha}`;
      const jsonSig = computeTwilioSignature(`${baseUrl}${portingPath}`, null, TWILIO_AUTH_TOKEN);

      const okJson = await api('POST', portingPath, {
        headers: {
          'Content-Type': 'application/json',
          'X-Twilio-Signature': jsonSig
        },
        body: jsonPayload
      });
      assert.strictEqual(okJson.status, 200);
      assert.strictEqual(okJson.json.verified, true);

      // Tampered JSON body with same URL signature -> 403
      const badJson = await api('POST', portingPath, {
        headers: {
          'Content-Type': 'application/json',
          'X-Twilio-Signature': jsonSig
        },
        body: JSON.stringify({ event: 'porting.completed', phoneNumber: '+14354176637' })
      });
      assert.strictEqual(badJson.status, 403);
    });

    // ------------------------------------------------------------------------
    // 8. USER RULE [3] SOFT-DELETE ENFORCEMENT & STATIC AUDIT
    // ------------------------------------------------------------------------
    await test('Enforces mandatory soft-delete across users, invites, numbers & approvals (zero hard deletes)', async () => {
      // Create & soft-delete a user
      const createdUser = await api('POST', '/api/v2/users', {
        token: michaelToken,
        body: { uid: 'uid_temp_rep', email: 'temp.rep@rhiveconstruction.com', role: 'field_rep' }
      });
      assert.strictEqual(createdUser.status, 201);
      const delUser = await api('DELETE', '/api/v2/users/uid_temp_rep', {
        token: michaelToken,
        body: { reason: 'Seasonal rep offboarded' }
      });
      assert.strictEqual(delUser.status, 200);
      assert.strictEqual(delUser.json.deleted.isDeleted, true);
      const storedUser = await store.getDoc('users', 'uid_temp_rep');
      assert(storedUser && storedUser.isDeleted === true && storedUser.deletedAt);

      // Soft-deleted user cannot authenticate even with valid RS256 token
      const tempToken = signFirebaseJwt({ uid: 'uid_temp_rep', email: 'temp.rep@rhiveconstruction.com' });
      const blockedUser = await api('GET', '/api/v2/me', { token: tempToken });
      assert.strictEqual(blockedUser.status, 403);
      assert.strictEqual(blockedUser.json.code, 'ACCOUNT_DISABLED');

      // Soft-delete an invite, then re-invite cleanly (restores isDeleted: false without .set())
      const delInvite = await api('DELETE', '/api/v2/invites/expired.guest@gmail.com', { token: michaelToken });
      assert.strictEqual(delInvite.status, 200);
      const storedInvite = await store.getDoc('invites', 'expired.guest@gmail.com');
      assert(storedInvite && storedInvite.isDeleted === true);

      const reinvite = await api('POST', '/api/v2/invites', {
        token: michaelToken,
        body: { email: 'expired.guest@gmail.com', role: 'field_rep' }
      });
      assert.strictEqual(reinvite.status, 201);
      assert.strictEqual(reinvite.json.invite.isDeleted, false);
      assert.strictEqual(reinvite.json.invite.status, 'pending');

      // Create & soft-delete a test DID
      const addDid = await api('POST', '/api/v2/numbers', {
        token: michaelToken,
        body: { e164: '+18015557777', label: 'Temp Campaign DID', provider: 'twilio', routingPolicy: 'honey_first' }
      });
      assert.strictEqual(addDid.status, 201);
      const delDid = await api('DELETE', '/api/v2/numbers/%2B18015557777', { token: michaelToken });
      assert.strictEqual(delDid.status, 200);
      const storedDid = await store.getDoc('telephony_numbers', '+18015557777');
      assert(storedDid && storedDid.isDeleted === true);
      assert.strictEqual((await api('GET', '/api/v2/numbers/%2B18015557777', { token: michaelToken })).status, 404);

      // Audit events were recorded append-only
      const audits = await store.listActive('audit_events');
      assert(audits.length >= 10, `Expected >= 10 append-only audit events, got ${audits.length}`);
    });

    await test('Static governance audit: ZERO Firestore .set() or hard .delete() calls in src/auth & src/routes', async () => {
      const filesToAudit = [
        path.join(__dirname, '..', 'src', 'auth', 'firebaseAuthMiddleware.js'),
        path.join(__dirname, '..', 'src', 'routes', 'usersRoutes.js'),
        path.join(__dirname, '..', 'src', 'routes', 'numbersRoutes.js'),
        path.join(__dirname, '..', 'src', 'routes', 'approvalsRoutes.js')
      ];

      for (const filePath of filesToAudit) {
        const content = fs.readFileSync(filePath, 'utf8');
        // Strip comments before checking executable code
        const codeOnly = content
          .replace(/\/\*[\s\S]*?\*\//g, '')
          .replace(/\/\/.*$/gm, '');
        assert(!/\.set\s*\(/.test(codeOnly), `Forbidden .set() detected in ${path.basename(filePath)}`);
        // Allow Express `router.delete(` HTTP route registration, ban any other `.delete(`
        const nonRouterDeletes = codeOnly
          .replace(/router\.delete\s*\(/g, 'router_http_del(')
          .match(/\.delete\s*\(/g);
        assert(!nonRouterDeletes, `Forbidden Firestore .delete() detected in ${path.basename(filePath)}`);
      }
    });
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }

  console.log('================================================================');
  console.log(`V2 AUTH & RBAC SUITE COMPLETE: ${passedTests} / ${totalTests} Passed (100%)`);
  console.log('================================================================');
}

runSuite().catch((err) => {
  console.error('\n[FATAL TEST FAILURE]', err);
  process.exit(1);
});
