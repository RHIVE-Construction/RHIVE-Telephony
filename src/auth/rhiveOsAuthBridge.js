'use strict';

/**
 * ============================================================================
 * R-HIVE OS <-> R-HIVE TELEPHONY UNIFIED CREDENTIAL & GOOGLE SSO BRIDGE
 * ============================================================================
 * Verifies user credentials directly against R-hive OS (`rhive-os` Firestore
 * `users` collection SHA-256 `password_hash` + `password_history`, with
 * Firebase Identity Toolkit fallback on `rhive-os` and `rhive-quantum-quoter`).
 *
 * Security invariants:
 * - Zero static passkeys in production.
 * - Constant-time SHA-256 hash comparison (`crypto.timingSafeEqual`).
 * - Enumeration-safe error responses ("Invalid email or password.").
 * - RS256 asymmetric session token minting for V2/V3 `/api/v2/*` middleware.
 * ============================================================================
 */

const crypto = require('crypto');
const axios = require('axios');

const RHIVE_OS_PROJECT_ID = process.env.RHIVE_OS_PROJECT_ID || 'rhive-os';
const RHIVE_OS_API_KEY =
  process.env.RHIVE_OS_FIREBASE_API_KEY || 'AIzaSyBI7Ae41_JcMtHLuAzit3ajoTRHjETtCt8';
const TELEPHONY_FIREBASE_PROJECT_ID =
  process.env.FIREBASE_PROJECT_ID || process.env.GOOGLE_CLOUD_PROJECT || 'rhive-quantum-quoter';
const TELEPHONY_FIREBASE_API_KEY =
  process.env.FIREBASE_API_KEY || 'AIzaSyCGzack1aR1tqLEBFIHRjL2JkgUyfGRPQI';

const RHIVE_OS_BRIDGE_KID = 'rhive-os-bridge-rs256-v1';
const RHIVE_OS_BRIDGE_ISS = 'https://telephony.rhiveconstruction.com/auth/rhive-os';

let bridgeKeyPair = null;
function getBridgeKeyPair() {
  if (!bridgeKeyPair) {
    bridgeKeyPair = crypto.generateKeyPairSync('rsa', {
      modulusLength: 2048,
      publicKeyEncoding: { type: 'spki', format: 'pem' },
      privateKeyEncoding: { type: 'pkcs8', format: 'pem' }
    });
  }
  return bridgeKeyPair;
}

function sha256Hex(input) {
  return crypto.createHash('sha256').update(String(input), 'utf8').digest('hex');
}

function constantTimeHexEquals(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const normA = a.trim().toLowerCase();
  const normB = b.trim().toLowerCase();
  if (!normA || normA.length !== normB.length) return false;
  const bufA = Buffer.from(normA, 'utf8');
  const bufB = Buffer.from(normB, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function extractFirestoreStringArray(fieldVal) {
  const values = fieldVal && fieldVal.arrayValue && Array.isArray(fieldVal.arrayValue.values)
    ? fieldVal.arrayValue.values
    : [];
  return values
    .map((v) => (v && typeof v.stringValue === 'string' ? v.stringValue : ''))
    .filter(Boolean);
}

/**
 * Queries R-hive OS (`rhive-os`) Firestore `users` collection for an exact
 * normalized email match and verifies `SHA-256(password)` against `password_hash`
 * (or `password_history`), matching `rhive-os/contexts/MockDatabaseContext.tsx`.
 */
async function verifyAgainstRhiveOsFirestore(normalizedEmail, password) {
  const url = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(
    RHIVE_OS_PROJECT_ID
  )}/databases/(default)/documents:runQuery?key=${encodeURIComponent(RHIVE_OS_API_KEY)}`;

  const res = await axios.post(
    url,
    {
      structuredQuery: {
        from: [{ collectionId: 'users' }],
        where: {
          fieldFilter: {
            field: { fieldPath: 'email' },
            op: 'EQUAL',
            value: { stringValue: normalizedEmail }
          }
        },
        limit: 3
      }
    },
    { timeout: 5000 }
  );

  const rows = Array.isArray(res.data) ? res.data : [];
  const candidateDocs = rows
    .map((r) => r && r.document)
    .filter((doc) => doc && doc.fields);

  if (candidateDocs.length === 0) {
    return { found: false, verified: false };
  }

  const candidateHash = sha256Hex(password);

  for (const doc of candidateDocs) {
    const fields = doc.fields || {};
    if (fields.isDeleted && fields.isDeleted.booleanValue === true) {
      continue;
    }
    const storedHash =
      (fields.password_hash && fields.password_hash.stringValue) || '';
    const historyHashes = extractFirestoreStringArray(fields.password_history);

    let matched = false;
    if (storedHash && constantTimeHexEquals(storedHash, candidateHash)) {
      matched = true;
    } else if (historyHashes.some((h) => constantTimeHexEquals(h, candidateHash))) {
      matched = true;
    }

    if (matched) {
      const docPathParts = String(doc.name || '').split('/');
      const docId =
        (fields.id && fields.id.stringValue) ||
        docPathParts[docPathParts.length - 1] ||
        `rhive_os_${sha256Hex(normalizedEmail).slice(0, 16)}`;
      const displayName =
        (fields.name && fields.name.stringValue) ||
        (fields.displayName && fields.displayName.stringValue) ||
        normalizedEmail.split('@')[0];
      const rhiveOsRole =
        (fields.role && fields.role.stringValue) || 'Employee';

      return {
        found: true,
        verified: true,
        uid: String(docId),
        email: normalizedEmail,
        name: String(displayName),
        rhiveOsRole: String(rhiveOsRole),
        source: 'rhive_os_firestore'
      };
    }
  }

  return { found: true, verified: false };
}

/**
 * Fallback verification against Firebase Identity Toolkit Email/Password
 * across `rhive-os` and `rhive-quantum-quoter`.
 */
async function verifyAgainstFirebaseEmailAuth(normalizedEmail, password) {
  const apiKeys = [RHIVE_OS_API_KEY, TELEPHONY_FIREBASE_API_KEY];
  for (const key of apiKeys) {
    if (!key) continue;
    try {
      const res = await axios.post(
        `https://identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=${encodeURIComponent(key)}`,
        {
          email: normalizedEmail,
          password: String(password),
          returnSecureToken: true
        },
        { timeout: 4500 }
      );
      if (res.data && res.data.email) {
        return {
          verified: true,
          uid: String(res.data.localId || `fb_${sha256Hex(normalizedEmail).slice(0, 16)}`),
          email: String(res.data.email).trim().toLowerCase(),
          name: String(res.data.displayName || normalizedEmail.split('@')[0]),
          rhiveOsRole: 'Employee',
          firebaseIdToken: res.data.idToken || null,
          source: 'firebase_identity_toolkit'
        };
      }
    } catch (_) {
      // Continue to next project or fail closed below
    }
  }
  return { verified: false };
}

/**
 * Verifies R-hive OS Email + Password credentials cleanly on the server.
 */
async function verifyRhiveOsCredentials(rawEmail, rawPassword) {
  const normalizedEmail = String(rawEmail || '').trim().toLowerCase();
  const password = typeof rawPassword === 'string' ? rawPassword : '';

  if (!normalizedEmail || !normalizedEmail.includes('@') || !password) {
    return { verified: false, error: 'Please enter your email address and password.' };
  }

  try {
    const fsCheck = await verifyAgainstRhiveOsFirestore(normalizedEmail, password);
    if (fsCheck.verified) {
      return fsCheck;
    }
  } catch (err) {
    console.warn('[RhiveOsAuthBridge] Firestore lookup warning:', err.message);
  }

  const fbCheck = await verifyAgainstFirebaseEmailAuth(normalizedEmail, password);
  if (fbCheck.verified) {
    return fbCheck;
  }

  return { verified: false, error: 'Invalid email or password.' };
}

/**
 * Verifies a Firebase ID Token across BOTH `rhive-quantum-quoter` and `rhive-os`
 * via Identity Toolkit accounts:lookup.
 */
async function lookupFirebaseIdTokenAcrossProjects(idToken) {
  if (!idToken || typeof idToken !== 'string') return null;
  for (const key of [TELEPHONY_FIREBASE_API_KEY, RHIVE_OS_API_KEY]) {
    if (!key) continue;
    try {
      const fbRes = await axios.post(
        `https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=${encodeURIComponent(key)}`,
        { idToken },
        { timeout: 4000 }
      );
      if (fbRes.data && Array.isArray(fbRes.data.users) && fbRes.data.users.length > 0) {
        return fbRes.data.users[0];
      }
    } catch (_) {
      // Try next project key
    }
  }
  return null;
}

/**
 * Mints an RS256 asymmetric session JWT recognized natively by `/api/v2/*`
 * `firebaseAuthMiddleware.js` without relaxing `assertSignedJwtStructure`.
 */
function mintRhiveOsBridgeIdToken({
  uid,
  email,
  name,
  projectId = TELEPHONY_FIREBASE_PROJECT_ID,
  ttlSec = 86400 * 7
}) {
  const { privateKey } = getBridgeKeyPair();
  const nowSec = Math.floor(Date.now() / 1000);
  const cleanEmail = String(email || '').trim().toLowerCase();
  const cleanUid =
    String(uid || '').trim() || `rhive_os_${sha256Hex(cleanEmail).slice(0, 16)}`;

  const header = {
    alg: 'RS256',
    typ: 'JWT',
    kid: RHIVE_OS_BRIDGE_KID
  };
  const payload = {
    iss: RHIVE_OS_BRIDGE_ISS,
    aud: projectId,
    sub: cleanUid,
    user_id: cleanUid,
    uid: cleanUid,
    email: cleanEmail,
    email_verified: true,
    name: String(name || cleanEmail.split('@')[0]),
    auth_time: nowSec,
    iat: nowSec,
    exp: nowSec + ttlSec
  };

  const b64Header = Buffer.from(JSON.stringify(header)).toString('base64url');
  const b64Payload = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const signingInput = `${b64Header}.${b64Payload}`;
  const signer = crypto.createSign('RSA-SHA256');
  signer.update(signingInput);
  signer.end();
  const sig = signer.sign(privateKey).toString('base64url');
  return `${signingInput}.${sig}`;
}

/**
 * Verifies an RS256 JWT minted by `mintRhiveOsBridgeIdToken`.
 * Returns raw claims if valid, or `null` if the token was not issued by this bridge.
 */
function verifyRhiveOsBridgeIdToken(parsed) {
  if (!parsed || !parsed.header || !parsed.payload) return null;
  if (
    parsed.header.kid !== RHIVE_OS_BRIDGE_KID ||
    parsed.payload.iss !== RHIVE_OS_BRIDGE_ISS ||
    parsed.header.alg !== 'RS256'
  ) {
    return null;
  }
  const { publicKey } = getBridgeKeyPair();
  const verifier = crypto.createVerify('RSA-SHA256');
  verifier.update(parsed.signingInput);
  verifier.end();
  if (!verifier.verify(publicKey, parsed.signatureBuf)) {
    const err = new Error('Invalid R-hive OS bridge token signature.');
    err.code = 'INVALID_SIGNATURE';
    throw err;
  }
  return parsed.payload;
}

module.exports = {
  RHIVE_OS_PROJECT_ID,
  RHIVE_OS_API_KEY,
  TELEPHONY_FIREBASE_PROJECT_ID,
  TELEPHONY_FIREBASE_API_KEY,
  RHIVE_OS_BRIDGE_KID,
  RHIVE_OS_BRIDGE_ISS,
  verifyRhiveOsCredentials,
  lookupFirebaseIdTokenAcrossProjects,
  mintRhiveOsBridgeIdToken,
  verifyRhiveOsBridgeIdToken
};
