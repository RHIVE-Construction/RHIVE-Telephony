'use strict';

/**
 * ============================================================================
 * RHIVE SOVEREIGN TELEPHONY OS - FIREBASE AUTH, 3-TIER RBAC & TWILIO SIGNATURE
 * ============================================================================
 * Security Guarantees:
 * - Zero unsigned legacy base64 tokens accepted (strict 3-part signed JWT only).
 * - Firebase ID token verification via `firebase-admin` (if installed) with
 *   clean fallback to Firebase X.509 RS256 cert verification, Google
 *   OAuth2Client, and Google Identity Toolkit (`accounts:lookup`).
 * - Access restricted to verified `@rhiveconstruction.com` accounts OR emails
 *   backed by an active Firestore `invites/{emailKey}` document.
 * - 3-Tier RBAC: `owner_admin`, `office_dispatcher`, `field_rep`.
 * - Twilio Webhook HMAC-SHA1 `X-Twilio-Signature` validation (timing-safe).
 * - Strict User Rule [3] compliance: ZERO `.set()` and ZERO hard deletes.
 * ============================================================================
 */

const crypto = require('crypto');
const axios = require('axios');
const { OAuth2Client } = require('google-auth-library');
const dbTier = require('../../db/firestore');

const DEFAULT_PROJECT_ID = process.env.GOOGLE_CLOUD_PROJECT || process.env.FIREBASE_PROJECT_ID || 'rhive-quantum-quoter';
const ALLOWED_DOMAIN = '@rhiveconstruction.com';
const FIREBASE_CERTS_URL = 'https://www.googleapis.com/robot/v1/metadata/x509/securetoken@system.gserviceaccount.com';

const ALLOWED_ROLES = Object.freeze(['owner_admin', 'office_dispatcher', 'field_rep']);
const VALID_PRESENCE_MODES = Object.freeze(['ring_me', 'honey_shield', 'dnd']);
const ROLE_RANK = Object.freeze({
  owner_admin: 3,
  office_dispatcher: 2,
  field_rep: 1
});

const DEFAULT_BOOTSTRAP_ADMINS = Object.freeze([
  'michael@rhiveconstruction.com',
  'kara@rhiveconstruction.com'
]);

const DEFAULT_OWNER_ASSIGNED_NUMBERS = Object.freeze([
  '+18398676637',
  '+17438876637',
  '+13149376637',
  '+18577676637',
  '+18014491451',
  '+18014410024',
  '+14354176637'
]);

const oauth2Client = new OAuth2Client();

let cachedFirebaseAdmin = undefined;
const certCache = {
  certs: null,
  expiresAt: 0
};

class AuthError extends Error {
  constructor(status, code, message, details = null) {
    super(message);
    this.name = 'AuthError';
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

function normalizeEmailKey(email) {
  return String(email || '').trim().toLowerCase();
}

function isValidEmail(email) {
  const normalized = normalizeEmailKey(email);
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalized);
}

function getBootstrapAdminEmails() {
  const configured = String(process.env.RHIVE_BOOTSTRAP_ADMINS || '')
    .split(',')
    .map(normalizeEmailKey)
    .filter(Boolean);
  const combined = new Set([...DEFAULT_BOOTSTRAP_ADMINS, ...configured]);
  return Array.from(combined);
}

function isBootstrapAdminEmail(email) {
  const key = normalizeEmailKey(email);
  return getBootstrapAdminEmails().includes(key);
}

function isDomainAllowedEmail(email) {
  const key = normalizeEmailKey(email);
  return Boolean(key && key.endsWith(ALLOWED_DOMAIN) && key.length > ALLOWED_DOMAIN.length);
}

function timingSafeEqualString(a, b) {
  const bufA = Buffer.from(String(a || ''), 'utf8');
  const bufB = Buffer.from(String(b || ''), 'utf8');
  if (bufA.length !== bufB.length) {
    crypto.timingSafeEqual(bufB, bufB);
    return false;
  }
  return crypto.timingSafeEqual(bufA, bufB);
}

function clonePlain(obj) {
  if (obj === null || obj === undefined) return obj;
  return JSON.parse(JSON.stringify(obj));
}

// ----------------------------------------------------------------------------
// 1. USER RULE [3] DATA STORE ADAPTERS (FIRESTORE & IN-MEMORY TEST STORE)
// ----------------------------------------------------------------------------

function createFirestoreStore() {
  return {
    async getDoc(collectionName, docId) {
      const db = dbTier.initFirestore();
      if (!db || !docId) return null;
      const snap = await db.collection(collectionName).doc(String(docId)).get();
      if (!snap.exists) return null;
      return { id: snap.id, ...snap.data() };
    },

    async listActive(collectionName, filterFn = null) {
      const q = dbTier.queryActive(collectionName);
      if (!q) return [];
      const snap = await q.get();
      const rows = [];
      snap.forEach((doc) => {
        const item = { id: doc.id, ...doc.data() };
        if (item.isDeleted !== true && (!filterFn || filterFn(item))) {
          rows.push(item);
        }
      });
      return rows;
    },

    async createDocument(collectionName, docId, data) {
      return await dbTier.createDocument(collectionName, docId, data);
    },

    async patchDocument(collectionName, docId, patchData) {
      return await dbTier.patchDocument(collectionName, docId, patchData);
    },

    async safeUpsert(collectionName, docId, patchData, defaultCreateData = {}) {
      return await dbTier.safeUpsert(collectionName, docId, patchData, defaultCreateData);
    },

    async softDeleteDocument(collectionName, docId, auditInfo = {}) {
      return await dbTier.softDeleteDocument(collectionName, docId, auditInfo);
    }
  };
}

/**
 * Self-contained in-memory store mirroring `db/firestore.js` User Rule [3]
 * semantics strictly (zero hard deletes, zero `.set()`, mandatory `isDeleted`).
 */
function createMemoryStore() {
  const collections = Object.create(null);

  function getCollection(name) {
    if (!collections[name]) {
      collections[name] = Object.create(null);
    }
    return collections[name];
  }

  return {
    _collections: collections,

    async getDoc(collectionName, docId) {
      if (!docId) return null;
      const col = getCollection(collectionName);
      const existing = col[String(docId)];
      return existing ? clonePlain(existing) : null;
    },

    async listActive(collectionName, filterFn = null) {
      const col = getCollection(collectionName);
      const results = [];
      for (const key of Object.keys(col)) {
        const item = col[key];
        if (item && item.isDeleted !== true) {
          const copy = clonePlain(item);
          if (!filterFn || filterFn(copy)) {
            results.push(copy);
          }
        }
      }
      return results;
    },

    async createDocument(collectionName, docId, data = {}) {
      const col = getCollection(collectionName);
      const id = docId ? String(docId) : `${collectionName}_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
      if (col[id]) {
        const err = new Error(`Document already exists: ${collectionName}/${id}`);
        err.code = 6; // ALREADY_EXISTS
        throw err;
      }
      const now = new Date().toISOString();
      const payload = {
        ...clonePlain(data),
        id,
        isDeleted: false,
        createdAt: data.createdAt || now,
        updatedAt: now
      };
      col[id] = payload;
      return clonePlain(payload);
    },

    async patchDocument(collectionName, docId, patchData = {}) {
      const col = getCollection(collectionName);
      const id = String(docId || '');
      if (!id || !col[id]) {
        const err = new Error(`Document not found: ${collectionName}/${id}`);
        err.code = 5; // NOT_FOUND
        throw err;
      }
      const now = new Date().toISOString();
      const updated = {
        ...col[id],
        ...clonePlain(patchData),
        id,
        updatedAt: now
      };
      col[id] = updated;
      return clonePlain(updated);
    },

    async safeUpsert(collectionName, docId, patchData = {}, defaultCreateData = {}) {
      const col = getCollection(collectionName);
      const id = String(docId || '');
      if (!id) return null;
      const now = new Date().toISOString();
      if (col[id]) {
        const existing = col[id];
        const updated = {
          ...existing,
          ...clonePlain(patchData),
          id,
          isDeleted: existing.isDeleted === true ? true : false,
          updatedAt: now
        };
        col[id] = updated;
        return clonePlain(updated);
      }
      const created = {
        ...clonePlain(defaultCreateData),
        ...clonePlain(patchData),
        id,
        isDeleted: false,
        createdAt: (patchData && patchData.createdAt) || (defaultCreateData && defaultCreateData.createdAt) || now,
        updatedAt: now
      };
      col[id] = created;
      return clonePlain(created);
    },

    async softDeleteDocument(collectionName, docId, auditInfo = {}) {
      const col = getCollection(collectionName);
      const id = String(docId || '');
      if (!id || !col[id]) {
        return { success: false, error: 'Document not found' };
      }
      const now = new Date().toISOString();
      const patch = {
        isDeleted: true,
        deletedAt: now,
        deletedBy: auditInfo.deletedBy || 'system',
        deletionReason: auditInfo.reason || 'User requested deletion',
        updatedAt: now
      };
      col[id] = {
        ...col[id],
        ...patch
      };
      return { success: true, id, ...patch };
    }
  };
}

const defaultFirestoreStore = createFirestoreStore();

async function recordAuditEvent(store, {
  action,
  actorUid = 'system',
  actorEmail = 'system',
  actorRole = 'system',
  targetCollection = '',
  targetId = '',
  summary = '',
  metadata = {}
}) {
  const activeStore = store || defaultFirestoreStore;
  try {
    const eventId = `audit_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
    return await activeStore.createDocument('audit_events', eventId, {
      action: String(action || 'unknown'),
      actorUid: String(actorUid || 'system'),
      actorEmail: normalizeEmailKey(actorEmail) || 'system',
      actorRole: String(actorRole || 'system'),
      targetCollection: String(targetCollection || ''),
      targetId: String(targetId || ''),
      summary: String(summary || ''),
      metadata: metadata || {},
      timestamp: new Date().toISOString(),
      isDeleted: false
    });
  } catch (err) {
    console.warn('[AuditEvent Warning]', err.message);
    return null;
  }
}

// ----------------------------------------------------------------------------
// 2. STRICT SIGNED FIREBASE ID TOKEN VERIFICATION (ZERO UNSIGNED LEGACY TOKENS)
// ----------------------------------------------------------------------------

function extractTokenFromRequest(req) {
  if (!req || !req.headers) return '';
  const authHeader = String(req.headers.authorization || '').trim();
  if (authHeader.toLowerCase().startsWith('bearer ')) {
    return authHeader.slice(7).trim();
  }
  if (req.headers['x-firebase-token']) {
    return String(req.headers['x-firebase-token']).trim();
  }
  if (req.headers['x-rhive-token']) {
    return String(req.headers['x-rhive-token']).trim();
  }
  return '';
}

/**
 * Strictly validates JWT structure BEFORE any signature check so legacy 1-part
 * unsigned base64 tokens, `alg: "none"` JWTs, empty signatures, and expired
 * tokens are rejected deterministically.
 */
function assertSignedJwtStructure(token, nowSec = Math.floor(Date.now() / 1000)) {
  if (!token || typeof token !== 'string') {
    throw new AuthError(401, 'MISSING_TOKEN', 'Authentication token is required.');
  }
  const trimmed = token.trim();
  const parts = trimmed.split('.');
  if (parts.length !== 3 || !parts[0] || !parts[1] || !parts[2]) {
    throw new AuthError(
      401,
      'UNSIGNED_TOKEN_REJECTED',
      'Unsigned or legacy non-JWT tokens are strictly rejected. Provide a signed Firebase ID token.'
    );
  }

  let header;
  let payload;
  try {
    header = JSON.parse(Buffer.from(parts[0], 'base64url').toString('utf8'));
    payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'));
  } catch (_) {
    throw new AuthError(401, 'MALFORMED_TOKEN', 'Malformed JWT header or payload.');
  }

  if (!header || typeof header !== 'object' || typeof header.alg !== 'string') {
    throw new AuthError(401, 'UNSIGNED_TOKEN_REJECTED', 'JWT header missing valid signing algorithm.');
  }

  const alg = header.alg.toUpperCase();
  if (alg === 'NONE' || !['RS256', 'RS384', 'RS512', 'ES256'].includes(alg)) {
    throw new AuthError(
      401,
      'UNSIGNED_TOKEN_REJECTED',
      `Unsupported or unsigned JWT algorithm "${header.alg}". Signed Firebase asymmetric JWT required.`
    );
  }

  const sigBuf = Buffer.from(parts[2], 'base64url');
  if (sigBuf.length < 32) {
    throw new AuthError(401, 'UNSIGNED_TOKEN_REJECTED', 'JWT signature is missing or truncated.');
  }

  if (!payload || typeof payload !== 'object') {
    throw new AuthError(401, 'MALFORMED_TOKEN', 'JWT payload must be a JSON object.');
  }

  if (typeof payload.exp !== 'number' || !Number.isFinite(payload.exp)) {
    throw new AuthError(401, 'MALFORMED_TOKEN', 'JWT missing valid numeric exp claim.');
  }

  if (payload.exp > 1e11) {
    throw new AuthError(401, 'UNSIGNED_TOKEN_REJECTED', 'Legacy millisecond-exp token rejected.');
  }

  if (payload.exp <= nowSec) {
    throw new AuthError(401, 'TOKEN_EXPIRED', 'Firebase ID token has expired.');
  }

  if (typeof payload.iat === 'number' && payload.iat > nowSec + 300) {
    throw new AuthError(401, 'INVALID_ID_TOKEN', 'Token iat claim is in the future.');
  }

  const subject = payload.user_id || payload.sub || payload.uid;
  if (!subject || typeof subject !== 'string') {
    throw new AuthError(401, 'MALFORMED_TOKEN', 'JWT missing subject (sub/uid) claim.');
  }

  return {
    header,
    payload,
    signingInput: `${parts[0]}.${parts[1]}`,
    signatureBuf: sigBuf
  };
}

function getFirebaseAdminInstance(projectId) {
  if (cachedFirebaseAdmin !== undefined) return cachedFirebaseAdmin;
  try {
    const admin = require('firebase-admin');
    if (!admin.apps || admin.apps.length === 0) {
      admin.initializeApp({ projectId });
    }
    cachedFirebaseAdmin = admin;
  } catch (_) {
    cachedFirebaseAdmin = null;
  }
  return cachedFirebaseAdmin;
}

async function fetchFirebasePublicCerts() {
  const now = Date.now();
  if (certCache.certs && certCache.expiresAt > now) {
    return certCache.certs;
  }
  const res = await axios.get(FIREBASE_CERTS_URL, { timeout: 4000 });
  const cacheControl = String((res.headers && res.headers['cache-control']) || '');
  const maxAgeMatch = cacheControl.match(/max-age=(\d+)/i);
  const maxAgeSec = maxAgeMatch ? Math.max(Number(maxAgeMatch[1]), 60) : 3600;
  certCache.certs = res.data || {};
  certCache.expiresAt = now + maxAgeSec * 1000;
  return certCache.certs;
}

function verifyRs256AgainstKeyMap(parsed, keyMap, projectId, nowSec = Math.floor(Date.now() / 1000)) {
  const { header, payload, signingInput, signatureBuf } = parsed;
  if (header.alg !== 'RS256') {
    throw new AuthError(401, 'INVALID_ID_TOKEN', `Expected RS256 Firebase token, received ${header.alg}.`);
  }

  const keys = keyMap || {};
  const candidateKeys = [];
  if (header.kid && keys[header.kid]) {
    candidateKeys.push(keys[header.kid]);
  } else if (!header.kid) {
    for (const k of Object.keys(keys)) {
      candidateKeys.push(keys[k]);
    }
  }

  if (candidateKeys.length === 0) {
    throw new AuthError(401, 'UNKNOWN_KEY_ID', 'Firebase signing key ID not recognized.');
  }

  let verified = false;
  for (const pem of candidateKeys) {
    try {
      const verifier = crypto.createVerify('RSA-SHA256');
      verifier.update(signingInput);
      verifier.end();
      if (verifier.verify(pem, signatureBuf)) {
        verified = true;
        break;
      }
    } catch (_) {
      // Try next candidate if multiple
    }
  }

  if (!verified) {
    throw new AuthError(401, 'INVALID_SIGNATURE', 'Firebase ID token cryptographic signature is invalid.');
  }

  const expectedIss = `https://securetoken.google.com/${projectId}`;
  if (payload.aud !== projectId) {
    throw new AuthError(401, 'INVALID_AUDIENCE', `Token audience mismatch (expected ${projectId}).`);
  }
  if (payload.iss !== expectedIss) {
    throw new AuthError(401, 'INVALID_ISSUER', `Token issuer mismatch (expected ${expectedIss}).`);
  }
  if (typeof payload.auth_time === 'number' && payload.auth_time > nowSec + 300) {
    throw new AuthError(401, 'INVALID_ID_TOKEN', 'Token auth_time claim is in the future.');
  }

  return normalizeVerifiedClaims(payload);
}

function normalizeVerifiedClaims(claims) {
  const uid = String(claims.uid || claims.user_id || claims.sub || '').trim();
  const email = normalizeEmailKey(claims.email);
  const emailVerified = claims.email_verified !== undefined
    ? Boolean(claims.email_verified)
    : (claims.emailVerified !== undefined ? Boolean(claims.emailVerified) : false);

  if (!uid || !email) {
    throw new AuthError(401, 'INVALID_ID_TOKEN', 'Verified token is missing uid or email claim.');
  }
  if (!emailVerified) {
    throw new AuthError(403, 'EMAIL_NOT_VERIFIED', 'Google / Firebase email address must be verified.');
  }

  return {
    uid,
    email,
    emailVerified,
    displayName: String(claims.name || claims.displayName || email.split('@')[0]),
    photoUrl: String(claims.picture || claims.photoUrl || ''),
    claims
  };
}

async function verifyFirebaseIdToken(token, options = {}) {
  const projectId = options.projectId || DEFAULT_PROJECT_ID;
  const nowSec = typeof options.nowSec === 'number' ? options.nowSec : Math.floor(Date.now() / 1000);

  // Step 0: Always reject unsigned legacy tokens & alg:none before anything else
  const parsed = assertSignedJwtStructure(token, nowSec);

  // Step 1: Injected local public keys (offline deterministic RS256 verification)
  if (options.publicKeys) {
    return verifyRs256AgainstKeyMap(parsed, options.publicKeys, projectId, nowSec);
  }

  // Step 2: Injected custom verifier (for testing / custom IdP adapters)
  if (typeof options.verifyToken === 'function') {
    const rawClaims = await options.verifyToken(token, parsed);
    if (!rawClaims) {
      throw new AuthError(401, 'INVALID_ID_TOKEN', 'Token verification failed.');
    }
    return normalizeVerifiedClaims(rawClaims);
  }

  // Step 3: Preferred production path — firebase-admin (if installed)
  if (options.useFirebaseAdmin !== false) {
    const admin = getFirebaseAdminInstance(projectId);
    if (admin) {
      try {
        const decoded = await admin.auth().verifyIdToken(token, Boolean(options.checkRevoked));
        return normalizeVerifiedClaims(decoded);
      } catch (err) {
        // Only fall through if firebase-admin failed due to missing credentials;
        // explicit revocation or invalid signature errors should fail closed.
        const errCode = String(err.code || '');
        if (errCode.includes('id-token-revoked') || errCode.includes('id-token-expired') || errCode.includes('argument-error')) {
          throw new AuthError(401, 'INVALID_ID_TOKEN', `Firebase Admin verification rejected token: ${err.message}`);
        }
      }
    }
  }

  // Step 4: Native RS256 verification against Google's Firebase X.509 certs
  if (options.useCerts !== false) {
    try {
      const certs = typeof options.fetchCerts === 'function'
        ? await options.fetchCerts()
        : await fetchFirebasePublicCerts();
      return verifyRs256AgainstKeyMap(parsed, certs, projectId, nowSec);
    } catch (certErr) {
      if (certErr instanceof AuthError && ['INVALID_SIGNATURE', 'INVALID_AUDIENCE', 'INVALID_ISSUER', 'EMAIL_NOT_VERIFIED'].includes(certErr.code)) {
        throw certErr;
      }
    }
  }

  // Step 5: Fallback — Google OAuth2Client (strictly gated on valid non-dummy audience)
  const configuredClientId = String(
    options.googleClientId !== undefined ? options.googleClientId : (process.env.GOOGLE_OAUTH_CLIENT_ID || '')
  ).trim();
  if (configuredClientId && !configuredClientId.toLowerCase().includes('dummy')) {
    try {
      const client = options.oauth2Client || oauth2Client;
      const ticket = await client.verifyIdToken({
        idToken: token,
        audience: configuredClientId
      });
      const payload = ticket && typeof ticket.getPayload === 'function' ? ticket.getPayload() : null;
      if (payload && payload.email) {
        return normalizeVerifiedClaims(payload);
      }
    } catch (gisErr) {
      if (gisErr instanceof AuthError && gisErr.code === 'EMAIL_NOT_VERIFIED') {
        throw gisErr;
      }
      // Proceed to Identity Toolkit fallback
    }
  }

  // Step 6: Fallback — Google Identity Toolkit REST accounts:lookup (fail-closed emailVerified)
  const firebaseApiKey = String(
    options.firebaseApiKey !== undefined ? options.firebaseApiKey : (process.env.FIREBASE_API_KEY || '')
  ).trim();
  if (firebaseApiKey) {
    try {
      const postFn = typeof options.httpPost === 'function' ? options.httpPost : axios.post.bind(axios);
      const fbRes = await postFn(
        `https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=${encodeURIComponent(firebaseApiKey)}`,
        { idToken: token },
        { timeout: 4000 }
      );
      const fbUser = fbRes && fbRes.data && Array.isArray(fbRes.data.users) ? fbRes.data.users[0] : null;
      if (fbUser && fbUser.email) {
        return normalizeVerifiedClaims({
          uid: fbUser.localId,
          email: fbUser.email,
          email_verified: Boolean(fbUser.emailVerified),
          name: fbUser.displayName,
          picture: fbUser.photoUrl
        });
      }
    } catch (itkErr) {
      if (itkErr instanceof AuthError && itkErr.code === 'EMAIL_NOT_VERIFIED') {
        throw itkErr;
      }
      // Fail closed below
    }
  }

  throw new AuthError(401, 'INVALID_ID_TOKEN', 'Unable to verify Firebase ID token.');
}

// ----------------------------------------------------------------------------
// 3. BOOTSTRAP ADMIN & DOMAIN / INVITE PROFILE RESOLUTION
// ----------------------------------------------------------------------------

function isInviteActive(inviteDoc, nowMs = Date.now()) {
  if (!inviteDoc || inviteDoc.isDeleted === true) return false;
  const status = String(inviteDoc.status || 'pending').toLowerCase();
  if (!['pending', 'accepted', 'active'].includes(status)) return false;
  if (status === 'pending' && inviteDoc.expiresAt) {
    const expMs = new Date(inviteDoc.expiresAt).getTime();
    if (Number.isFinite(expMs) && expMs <= nowMs) return false;
  }
  return true;
}

/**
 * Ensures an Owner Admin profile exists in `users/{uid}` via strict safeUpsert
 * (zero `.set()` calls). Idempotent across restarts and first logins.
 */
async function bootstrapAdminProfile({
  uid,
  email,
  displayName = '',
  photoUrl = '',
  assignedNumberIds = null,
  failoverCellE164 = null,
  store = defaultFirestoreStore
} = {}) {
  const emailKey = normalizeEmailKey(email);
  const safeUid = String(uid || '').trim();
  if (!safeUid || !isValidEmail(emailKey)) {
    throw new Error('bootstrapAdminProfile requires a valid uid and email.');
  }

  const existing = await store.getDoc('users', safeUid);
  const resolvedNumbers = Array.isArray(assignedNumberIds) && assignedNumberIds.length > 0
    ? assignedNumberIds
    : (existing && Array.isArray(existing.assignedNumberIds) && existing.assignedNumberIds.length > 0
      ? existing.assignedNumberIds
      : [...DEFAULT_OWNER_ASSIGNED_NUMBERS]);

  const defaultCell = emailKey === 'michael@rhiveconstruction.com'
    ? (process.env.MICHAEL_CELL || '+18014491451')
    : (emailKey === 'kara@rhiveconstruction.com' ? (process.env.KARA_CELL || '+18014410024') : null);

  const profile = await store.safeUpsert(
    'users',
    safeUid,
    {
      uid: safeUid,
      email: emailKey,
      displayName: displayName || (existing && existing.displayName) || emailKey.split('@')[0],
      photoUrl: photoUrl || (existing && existing.photoUrl) || '',
      role: 'owner_admin',
      status: 'active',
      presenceMode: (existing && VALID_PRESENCE_MODES.includes(existing.presenceMode))
        ? existing.presenceMode
        : 'ring_me',
      assignedNumberIds: resolvedNumbers,
      failoverCellE164: failoverCellE164 || (existing && existing.failoverCellE164) || defaultCell,
      twilioIdentity: `client:${safeUid}`,
      bootstrappedAdmin: true
    },
    {
      isDeleted: false
    }
  );

  if (!existing) {
    await recordAuditEvent(store, {
      action: 'admin.bootstrapped',
      actorUid: safeUid,
      actorEmail: emailKey,
      actorRole: 'owner_admin',
      targetCollection: 'users',
      targetId: safeUid,
      summary: `Bootstrapped owner_admin profile for ${emailKey}`
    });
  }

  return profile;
}

async function resolveAuthorizedUserProfile(verifiedIdentity, { store = defaultFirestoreStore } = {}) {
  const { uid, email, displayName, photoUrl } = verifiedIdentity;
  const emailKey = normalizeEmailKey(email);
  const domainAllowed = isDomainAllowedEmail(emailKey);
  const inviteDoc = await store.getDoc('invites', emailKey);
  const inviteActive = isInviteActive(inviteDoc);
  const existingUser = await store.getDoc('users', uid);

  if (existingUser && (existingUser.isDeleted === true || existingUser.status === 'disabled')) {
    throw new AuthError(403, 'ACCOUNT_DISABLED', 'User account is disabled or soft-deleted.');
  }

  // Personal (non-@rhiveconstruction.com) emails MUST have an active Firestore invite doc
  if (!domainAllowed && !inviteActive) {
    throw new AuthError(
      403,
      'INVITE_REQUIRED',
      `Access denied for ${emailKey}. Requires @rhiveconstruction.com domain or an active admin invite.`
    );
  }

  let profile = existingUser;

  if (!profile) {
    if (isBootstrapAdminEmail(emailKey)) {
      profile = await bootstrapAdminProfile({
        uid,
        email: emailKey,
        displayName,
        photoUrl,
        store
      });
    } else {
      const assignedRole = (inviteActive && ALLOWED_ROLES.includes(inviteDoc.role))
        ? inviteDoc.role
        : 'field_rep';
      const assignedNumbers = (inviteActive && Array.isArray(inviteDoc.assignedNumberIds))
        ? inviteDoc.assignedNumberIds
        : [];

      profile = await store.safeUpsert(
        'users',
        uid,
        {
          uid,
          email: emailKey,
          displayName: displayName || (inviteDoc && inviteDoc.displayName) || emailKey.split('@')[0],
          photoUrl: photoUrl || '',
          role: assignedRole,
          status: 'active',
          presenceMode: 'ring_me',
          assignedNumberIds: assignedNumbers,
          failoverCellE164: (inviteDoc && inviteDoc.failoverCellE164) || null,
          twilioIdentity: `client:${uid}`,
          invitedBy: inviteActive ? (inviteDoc.invitedBy || 'owner_admin') : null
        },
        {
          isDeleted: false
        }
      );

      await recordAuditEvent(store, {
        action: 'user.provisioned',
        actorUid: uid,
        actorEmail: emailKey,
        actorRole: assignedRole,
        targetCollection: 'users',
        targetId: uid,
        summary: `Provisioned ${assignedRole} user ${emailKey} (${inviteActive ? 'via invite' : 'domain'})`
      });
    }
  }

  // Mark pending invite as accepted upon successful login (strict PATCH)
  if (inviteActive && inviteDoc && inviteDoc.status === 'pending') {
    await store.patchDocument('invites', emailKey, {
      status: 'accepted',
      acceptedByUid: uid,
      acceptedAt: new Date().toISOString()
    });
  }

  const normalizedRole = ALLOWED_ROLES.includes(profile.role) ? profile.role : 'field_rep';
  const normalizedPresence = VALID_PRESENCE_MODES.includes(profile.presenceMode)
    ? profile.presenceMode
    : 'ring_me';

  return {
    ...profile,
    uid,
    email: emailKey,
    role: normalizedRole,
    presenceMode: normalizedPresence,
    assignedNumberIds: Array.isArray(profile.assignedNumberIds) ? profile.assignedNumberIds : [],
    twilioIdentity: `client:${uid}`
  };
}

// ----------------------------------------------------------------------------
// 4. EXPRESS MIDDLEWARE: requireAuth & requireRole
// ----------------------------------------------------------------------------

function createRequireAuth(options = {}) {
  const store = options.store || defaultFirestoreStore;
  return async function rhiveRequireAuth(req, res, next) {
    try {
      const token = extractTokenFromRequest(req);
      const verified = await verifyFirebaseIdToken(token, options);
      const profile = await resolveAuthorizedUserProfile(verified, { store });
      req.auth = verified;
      req.user = profile;
      return next();
    } catch (err) {
      if (err instanceof AuthError) {
        return res.status(err.status).json({
          success: false,
          error: err.message,
          code: err.code
        });
      }
      return res.status(401).json({
        success: false,
        error: 'Authentication failed.',
        code: 'AUTH_FAILED'
      });
    }
  };
}

const requireAuth = createRequireAuth();

function requireRole(roles) {
  const allowedRoles = (Array.isArray(roles) ? roles : [roles])
    .map((r) => String(r || '').trim())
    .filter((r) => ALLOWED_ROLES.includes(r));

  if (allowedRoles.length === 0) {
    throw new Error('requireRole requires at least one valid RBAC role.');
  }

  return function rhiveRequireRole(req, res, next) {
    if (!req.user || !req.user.role) {
      return res.status(401).json({
        success: false,
        error: 'Authentication required before role authorization.',
        code: 'UNAUTHENTICATED'
      });
    }

    if (!allowedRoles.includes(req.user.role)) {
      return res.status(403).json({
        success: false,
        error: `Forbidden: requires role [${allowedRoles.join(', ')}].`,
        code: 'FORBIDDEN_ROLE',
        requiredRoles: allowedRoles,
        currentRole: req.user.role
      });
    }

    return next();
  };
}

// ----------------------------------------------------------------------------
// 5. TWILIO HMAC-SHA1 X-TWILIO-SIGNATURE VALIDATION
// ----------------------------------------------------------------------------

/**
 * Computes official Twilio webhook HMAC-SHA1 signature.
 * For form-encoded POST webhooks, appends sorted param key/value pairs to URL.
 * For JSON webhooks carrying `?bodySHA256=...`, signs URL only.
 */
function computeTwilioSignature(url, params = null, authToken = '') {
  let data = String(url || '');
  const hasBodySha = data.includes('bodySHA256=');
  if (!hasBodySha && params && typeof params === 'object' && !Array.isArray(params)) {
    const keys = Object.keys(params).sort();
    for (const key of keys) {
      const value = params[key];
      if (Array.isArray(value)) {
        const sortedVals = [...value].map(String).sort();
        for (const item of sortedVals) {
          data += key + item;
        }
      } else if (value !== undefined && value !== null) {
        data += key + String(value);
      }
    }
  }
  return crypto
    .createHmac('sha1', String(authToken || ''))
    .update(Buffer.from(data, 'utf8'))
    .digest('base64');
}

function validateTwilioSignature({ signature, url, params = null, rawBody = null, authToken = '' }) {
  if (!signature || !url || !authToken) return false;

  // If Twilio JSON webhook includes bodySHA256 query parameter, verify rawBody hash too
  try {
    const parsedUrl = new URL(url);
    const bodyShaParam = parsedUrl.searchParams.get('bodySHA256');
    if (bodyShaParam) {
      const bodyStr = typeof rawBody === 'string'
        ? rawBody
        : (Buffer.isBuffer(rawBody) ? rawBody.toString('utf8') : (params ? JSON.stringify(params) : ''));
      const computedSha = crypto.createHash('sha256').update(bodyStr, 'utf8').digest('hex');
      if (!timingSafeEqualString(computedSha, bodyShaParam)) {
        return false;
      }
    }
  } catch (_) {
    // Non-absolute URL fallback handled by HMAC comparison below
  }

  const expected = computeTwilioSignature(url, params, authToken);
  return timingSafeEqualString(signature, expected);
}

function resolveRequestFullUrl(req, options = {}) {
  if (typeof options.resolveUrl === 'function') {
    return options.resolveUrl(req);
  }
  const protoHeader = String((req.headers && req.headers['x-forwarded-proto']) || '').split(',')[0].trim();
  const proto = options.protocol || protoHeader || req.protocol || 'https';
  const hostHeader = String((req.headers && (req.headers['x-forwarded-host'] || req.headers.host)) || '').split(',')[0].trim();
  const host = options.host || hostHeader || 'localhost';
  const pathUrl = req.originalUrl || req.url || '/';
  return `${proto}://${host}${pathUrl}`;
}

function createRequireTwilioSignature(options = {}) {
  return function rhiveRequireTwilioSignature(req, res, next) {
    const authToken = String(
      options.authToken ||
      process.env.TWILIO_AUTH_TOKEN ||
      process.env.TWILIO_API_SECRET ||
      ''
    ).trim();

    if (!authToken) {
      return res.status(500).json({
        success: false,
        error: 'Twilio webhook signing secret is not configured.',
        code: 'TWILIO_SECRET_UNCONFIGURED'
      });
    }

    const providedSig = String((req.headers && req.headers['x-twilio-signature']) || '').trim();
    if (!providedSig) {
      return res.status(403).json({
        success: false,
        error: 'Missing X-Twilio-Signature header.',
        code: 'MISSING_TWILIO_SIGNATURE'
      });
    }

    const fullUrl = resolveRequestFullUrl(req, options);
    const method = String(req.method || 'POST').toUpperCase();
    const contentType = String((req.headers && req.headers['content-type']) || '').toLowerCase();
    const isJson = contentType.includes('application/json');
    const params = method === 'POST' && !isJson ? (req.body || {}) : null;
    const rawBody = req.rawBody !== undefined ? req.rawBody : (isJson ? JSON.stringify(req.body || {}) : null);

    const valid = validateTwilioSignature({
      signature: providedSig,
      url: fullUrl,
      params,
      rawBody,
      authToken
    });

    if (!valid) {
      return res.status(403).json({
        success: false,
        error: 'Invalid X-Twilio-Signature.',
        code: 'INVALID_TWILIO_SIGNATURE'
      });
    }

    req.twilioSignatureVerified = true;
    return next();
  };
}

const requireTwilioSignature = createRequireTwilioSignature();

// ----------------------------------------------------------------------------
// 6. TWILIO VOICE ACCESS TOKEN GENERATOR (WITH OPTIONAL FCM PUSH CREDENTIAL)
// ----------------------------------------------------------------------------

function generateTwilioVoiceAccessToken({
  accountSid,
  apiKeySid,
  apiSecret,
  identity,
  appSid,
  pushCredentialSid = null,
  ttl = 3600
}) {
  if (!accountSid || !apiKeySid || !apiSecret || !identity) {
    return null;
  }
  const now = Math.floor(Date.now() / 1000);
  const safeTtl = Math.min(Math.max(Number(ttl) || 3600, 60), 14400);
  const header = { typ: 'JWT', alg: 'HS256', cty: 'twilio-fpa;v=1' };

  const voiceGrant = {
    outgoing: {
      application_sid: appSid
    },
    incoming: {
      allow: true
    }
  };
  if (pushCredentialSid) {
    voiceGrant.push_credential_sid = pushCredentialSid;
  }

  const payload = {
    jti: `${apiKeySid}-${now}-${crypto.randomBytes(8).toString('hex')}`,
    iss: apiKeySid,
    sub: accountSid,
    exp: now + safeTtl,
    grants: {
      identity,
      voice: voiceGrant
    }
  };

  const b64url = (obj) => Buffer.from(JSON.stringify(obj)).toString('base64url');
  const unsigned = `${b64url(header)}.${b64url(payload)}`;
  const sig = crypto.createHmac('sha256', apiSecret).update(unsigned).digest('base64url');
  return `${unsigned}.${sig}`;
}

module.exports = {
  ALLOWED_ROLES,
  VALID_PRESENCE_MODES,
  ROLE_RANK,
  ALLOWED_DOMAIN,
  DEFAULT_BOOTSTRAP_ADMINS,
  DEFAULT_OWNER_ASSIGNED_NUMBERS,
  AuthError,
  normalizeEmailKey,
  isValidEmail,
  isDomainAllowedEmail,
  isBootstrapAdminEmail,
  isInviteActive,
  createFirestoreStore,
  createMemoryStore,
  defaultFirestoreStore,
  recordAuditEvent,
  extractTokenFromRequest,
  assertSignedJwtStructure,
  verifyRs256AgainstKeyMap,
  verifyFirebaseIdToken,
  bootstrapAdminProfile,
  resolveAuthorizedUserProfile,
  createRequireAuth,
  requireAuth,
  requireRole,
  computeTwilioSignature,
  validateTwilioSignature,
  createRequireTwilioSignature,
  requireTwilioSignature,
  generateTwilioVoiceAccessToken
};
