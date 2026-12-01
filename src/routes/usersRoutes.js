'use strict';

/**
 * ============================================================================
 * RHIVE SOVEREIGN TELEPHONY OS - USERS, PRESENCE, DEVICES & INVITES ROUTER
 * ============================================================================
 * Mounted at `/api/v2`:
 * - GET    /me                 (authenticated profile + Twilio Voice Access Token)
 * - PATCH  /me/presence        (ring_me | honey_shield | dnd)
 * - POST   /me/devices         (register Android Pixel / Chrome FCM token)
 * - DELETE /me/devices/:id     (soft-delete device token)
 * - GET    /users              (owner_admin)
 * - POST   /users              (owner_admin)
 * - PATCH  /users/:uid         (owner_admin)
 * - DELETE /users/:uid         (owner_admin soft-delete)
 * - GET    /invites            (owner_admin)
 * - POST   /invites            (owner_admin)
 * - PATCH  /invites/:emailKey  (owner_admin)
 * - DELETE /invites/:emailKey  (owner_admin soft-delete)
 *
 * Governance: User Rule [3] — ZERO `.set()` calls and ZERO hard deletes.
 * ============================================================================
 */

const crypto = require('crypto');
const express = require('express');
const {
  ALLOWED_ROLES,
  VALID_PRESENCE_MODES,
  ROLE_RANK,
  normalizeEmailKey,
  isValidEmail,
  defaultFirestoreStore,
  recordAuditEvent,
  createRequireAuth,
  requireRole,
  generateTwilioVoiceAccessToken
} = require('../auth/firebaseAuthMiddleware');

const VALID_PLATFORMS = Object.freeze(['android', 'chrome', 'web', 'ios']);
const VALID_USER_STATUSES = Object.freeze(['active', 'disabled']);
const VALID_INVITE_STATUSES = Object.freeze(['pending', 'accepted', 'revoked', 'expired']);
const DEFAULT_TWIML_APP_SID = 'AP5cbc2ac9c93cd200821821ba09cc9198';

function isValidE164(phone) {
  return /^\+[1-9]\d{6,14}$/.test(String(phone || '').trim());
}

function sanitizeNumberList(input) {
  if (!Array.isArray(input)) return null;
  const cleaned = [];
  for (const item of input) {
    const val = String(item || '').trim();
    if (!isValidE164(val)) {
      return { error: `Invalid E.164 phone number in assignedNumberIds: "${val}"` };
    }
    if (!cleaned.includes(val)) cleaned.push(val);
  }
  return { numbers: cleaned };
}

function sanitizeDeviceId(rawId, uid, fcmToken) {
  const cleaned = String(rawId || '').trim().replace(/[^a-zA-Z0-9_-]/g, '');
  if (cleaned && cleaned.length <= 96) {
    return `${uid}_${cleaned}`;
  }
  const hash = crypto.createHash('sha256').update(String(fcmToken)).digest('hex').slice(0, 16);
  return `${uid}_${hash}`;
}

function createUsersRouter(options = {}) {
  const router = express.Router();
  const store = options.store || defaultFirestoreStore;
  const authMiddleware = options.requireAuth || createRequireAuth({
    store,
    ...(options.authOptions || {})
  });
  const onPresenceChanged = typeof options.onPresenceChanged === 'function' ? options.onPresenceChanged : null;

  function resolveTwilioConfig() {
    const cfg = options.twilioConfig || {};
    return {
      accountSid: cfg.accountSid !== undefined ? cfg.accountSid : (process.env.TWILIO_ACCOUNT_SID || ''),
      apiKeySid: cfg.apiKeySid !== undefined ? cfg.apiKeySid : (process.env.TWILIO_API_KEY_SID || ''),
      apiSecret: cfg.apiSecret !== undefined ? cfg.apiSecret : (process.env.TWILIO_API_SECRET || ''),
      appSid: cfg.appSid || process.env.TWILIO_TWIML_APP_SID || DEFAULT_TWIML_APP_SID,
      pushCredentialSid: cfg.pushCredentialSid !== undefined
        ? cfg.pushCredentialSid
        : (process.env.TWILIO_FCM_PUSH_CREDENTIAL_SID || process.env.TWILIO_PUSH_CREDENTIAL_SID || null)
    };
  }

  // --------------------------------------------------------------------------
  // GET /api/v2/me — Authenticated profile + Twilio Voice Access Token
  // --------------------------------------------------------------------------
  router.get('/me', authMiddleware, async (req, res) => {
    try {
      const storedProfile = await store.getDoc('users', req.user.uid);
      const profile = (storedProfile && storedProfile.isDeleted !== true)
        ? { ...req.user, ...storedProfile, twilioIdentity: `client:${req.user.uid}` }
        : { ...req.user, twilioIdentity: `client:${req.user.uid}` };

      const devices = await store.listActive('devices', (d) => d.uid === req.user.uid);
      const twilioCfg = resolveTwilioConfig();
      const requestedPushSid = req.query && req.query.pushCredentialSid
        ? String(req.query.pushCredentialSid).trim()
        : null;
      const pushCredentialSid = requestedPushSid || twilioCfg.pushCredentialSid || null;
      const ttl = Math.min(Math.max(Number((req.query && req.query.ttl) || 3600), 60), 14400);

      const voiceToken = generateTwilioVoiceAccessToken({
        accountSid: twilioCfg.accountSid,
        apiKeySid: twilioCfg.apiKeySid,
        apiSecret: twilioCfg.apiSecret,
        identity: profile.twilioIdentity,
        appSid: twilioCfg.appSid,
        pushCredentialSid,
        ttl
      });

      const responseProfile = {
        uid: profile.uid,
        email: profile.email,
        displayName: profile.displayName || profile.email.split('@')[0],
        photoUrl: profile.photoUrl || '',
        role: profile.role,
        assignedNumberIds: Array.isArray(profile.assignedNumberIds) ? profile.assignedNumberIds : [],
        presenceMode: profile.presenceMode || 'ring_me',
        failoverCellE164: profile.failoverCellE164 || null,
        twilioIdentity: profile.twilioIdentity,
        status: profile.status || 'active'
      };

      return res.json({
        success: true,
        profile: responseProfile,
        uid: responseProfile.uid,
        email: responseProfile.email,
        displayName: responseProfile.displayName,
        role: responseProfile.role,
        assignedNumberIds: responseProfile.assignedNumberIds,
        presenceMode: responseProfile.presenceMode,
        twilioIdentity: responseProfile.twilioIdentity,
        voiceToken,
        voiceTokenMeta: {
          identity: responseProfile.twilioIdentity,
          appSid: twilioCfg.appSid,
          pushCredentialSid,
          expiresInSec: ttl,
          configured: Boolean(voiceToken)
        },
        devices
      });
    } catch (err) {
      return res.status(500).json({ success: false, error: err.message });
    }
  });

  // --------------------------------------------------------------------------
  // PATCH /api/v2/me/presence — Toggle ring_me | honey_shield | dnd
  // --------------------------------------------------------------------------
  router.patch('/me/presence', authMiddleware, async (req, res) => {
    try {
      const presenceMode = String((req.body && req.body.presenceMode) || '').trim();
      if (!VALID_PRESENCE_MODES.includes(presenceMode)) {
        return res.status(400).json({
          success: false,
          error: `Invalid presenceMode "${presenceMode}". Must be one of: ${VALID_PRESENCE_MODES.join(', ')}.`,
          code: 'INVALID_PRESENCE_MODE'
        });
      }

      const now = new Date().toISOString();
      const updated = await store.patchDocument('users', req.user.uid, {
        presenceMode,
        presenceUpdatedAt: now
      });

      await recordAuditEvent(store, {
        action: 'user.presence.updated',
        actorUid: req.user.uid,
        actorEmail: req.user.email,
        actorRole: req.user.role,
        targetCollection: 'users',
        targetId: req.user.uid,
        summary: `Updated presenceMode to ${presenceMode}`,
        metadata: { presenceMode }
      });

      if (onPresenceChanged) {
        try {
          await onPresenceChanged({ uid: req.user.uid, presenceMode, user: updated });
        } catch (hookErr) {
          console.warn('[usersRoutes.onPresenceChanged Warning]', hookErr.message);
        }
      }

      return res.json({
        success: true,
        uid: req.user.uid,
        presenceMode,
        updatedAt: updated ? updated.updatedAt : now
      });
    } catch (err) {
      return res.status(500).json({ success: false, error: err.message });
    }
  });

  // --------------------------------------------------------------------------
  // POST /api/v2/me/devices — Register Android Pixel / Chrome FCM push token
  // --------------------------------------------------------------------------
  router.post('/me/devices', authMiddleware, async (req, res) => {
    try {
      const body = req.body || {};
      const fcmToken = String(body.fcmToken || '').trim();
      if (!fcmToken || fcmToken.length > 4096) {
        return res.status(400).json({
          success: false,
          error: 'Valid fcmToken string is required.',
          code: 'INVALID_FCM_TOKEN'
        });
      }

      const platform = String(body.platform || 'chrome').trim().toLowerCase();
      if (!VALID_PLATFORMS.includes(platform)) {
        return res.status(400).json({
          success: false,
          error: `Invalid platform "${platform}". Must be one of: ${VALID_PLATFORMS.join(', ')}.`,
          code: 'INVALID_PLATFORM'
        });
      }

      const deviceId = sanitizeDeviceId(body.deviceId, req.user.uid, fcmToken);
      const now = new Date().toISOString();
      const existingDevice = await store.getDoc('devices', deviceId);
      const devicePayload = {
        deviceId,
        uid: req.user.uid,
        email: req.user.email,
        fcmToken,
        platform,
        deviceLabel: String(body.deviceLabel || `${platform}-device`).trim().slice(0, 120),
        appVersion: String(body.appVersion || '2.0.0').trim().slice(0, 40),
        active: true,
        lastSeenAt: now
      };
      const device = (existingDevice && existingDevice.isDeleted === true)
        ? await store.patchDocument('devices', deviceId, {
            ...devicePayload,
            isDeleted: false,
            restoredAt: now
          })
        : await store.safeUpsert('devices', deviceId, devicePayload, { isDeleted: false });

      await recordAuditEvent(store, {
        action: 'device.registered',
        actorUid: req.user.uid,
        actorEmail: req.user.email,
        actorRole: req.user.role,
        targetCollection: 'devices',
        targetId: deviceId,
        summary: `Registered ${platform} FCM device for ${req.user.email}`,
        metadata: { platform, deviceId }
      });

      return res.status(201).json({ success: true, device });
    } catch (err) {
      return res.status(500).json({ success: false, error: err.message });
    }
  });

  // --------------------------------------------------------------------------
  // DELETE /api/v2/me/devices/:deviceId — Soft-delete user device
  // --------------------------------------------------------------------------
  router.delete('/me/devices/:deviceId', authMiddleware, async (req, res) => {
    try {
      const deviceId = String(req.params.deviceId || '').trim();
      const existing = await store.getDoc('devices', deviceId);
      if (!existing || existing.isDeleted === true) {
        return res.status(404).json({ success: false, error: 'Device not found.' });
      }
      if (existing.uid !== req.user.uid && req.user.role !== 'owner_admin') {
        return res.status(403).json({ success: false, error: 'Forbidden: cannot remove another user device.' });
      }

      const deleted = await store.softDeleteDocument('devices', deviceId, {
        deletedBy: req.user.email,
        reason: 'Device unregistered'
      });

      await recordAuditEvent(store, {
        action: 'device.soft_deleted',
        actorUid: req.user.uid,
        actorEmail: req.user.email,
        actorRole: req.user.role,
        targetCollection: 'devices',
        targetId: deviceId,
        summary: `Soft-deleted device ${deviceId}`
      });

      return res.json({ success: true, deleted });
    } catch (err) {
      return res.status(500).json({ success: false, error: err.message });
    }
  });

  // --------------------------------------------------------------------------
  // ADMIN USER MANAGEMENT: GET / POST / PATCH / DELETE /api/v2/users
  // --------------------------------------------------------------------------
  router.get('/users', authMiddleware, requireRole(['owner_admin']), async (req, res) => {
    try {
      const users = await store.listActive('users');
      users.sort((a, b) => {
        const rankDiff = (ROLE_RANK[b.role] || 0) - (ROLE_RANK[a.role] || 0);
        if (rankDiff !== 0) return rankDiff;
        return String(a.email || '').localeCompare(String(b.email || ''));
      });
      return res.json({ success: true, count: users.length, users });
    } catch (err) {
      return res.status(500).json({ success: false, error: err.message });
    }
  });

  router.post('/users', authMiddleware, requireRole(['owner_admin']), async (req, res) => {
    try {
      const body = req.body || {};
      const email = normalizeEmailKey(body.email);
      if (!isValidEmail(email)) {
        return res.status(400).json({ success: false, error: 'Valid email is required.' });
      }

      const role = String(body.role || 'field_rep').trim();
      if (!ALLOWED_ROLES.includes(role)) {
        return res.status(400).json({
          success: false,
          error: `Invalid role "${role}". Must be one of: ${ALLOWED_ROLES.join(', ')}.`
        });
      }

      const presenceMode = String(body.presenceMode || 'ring_me').trim();
      if (!VALID_PRESENCE_MODES.includes(presenceMode)) {
        return res.status(400).json({
          success: false,
          error: `Invalid presenceMode "${presenceMode}".`
        });
      }

      let assignedNumberIds = [];
      if (body.assignedNumberIds !== undefined) {
        const check = sanitizeNumberList(body.assignedNumberIds);
        if (!check || check.error) {
          return res.status(400).json({ success: false, error: (check && check.error) || 'assignedNumberIds must be an array.' });
        }
        assignedNumberIds = check.numbers;
      }

      let failoverCellE164 = null;
      if (body.failoverCellE164) {
        const cell = String(body.failoverCellE164).trim();
        if (!isValidE164(cell)) {
          return res.status(400).json({ success: false, error: `Invalid failoverCellE164: "${cell}"` });
        }
        failoverCellE164 = cell;
      }

      const uid = String(body.uid || `usr_${crypto.createHash('sha256').update(email).digest('hex').slice(0, 16)}`).trim();
      const existingUser = await store.getDoc('users', uid);
      const userPayload = {
        uid,
        email,
        displayName: String(body.displayName || email.split('@')[0]).trim(),
        photoUrl: String(body.photoUrl || '').trim(),
        role,
        status: 'active',
        presenceMode,
        assignedNumberIds,
        failoverCellE164,
        twilioIdentity: `client:${uid}`,
        createdByUid: req.user.uid
      };
      const user = (existingUser && existingUser.isDeleted === true)
        ? await store.patchDocument('users', uid, {
            ...userPayload,
            isDeleted: false,
            restoredAt: new Date().toISOString(),
            restoredBy: req.user.email
          })
        : await store.safeUpsert('users', uid, userPayload, { isDeleted: false });

      await recordAuditEvent(store, {
        action: 'user.created',
        actorUid: req.user.uid,
        actorEmail: req.user.email,
        actorRole: req.user.role,
        targetCollection: 'users',
        targetId: uid,
        summary: `Provisioned user ${email} (${role})`,
        metadata: { email, role, assignedNumberIds }
      });

      return res.status(201).json({ success: true, user });
    } catch (err) {
      return res.status(500).json({ success: false, error: err.message });
    }
  });

  router.patch('/users/:uid', authMiddleware, requireRole(['owner_admin']), async (req, res) => {
    try {
      const targetUid = String(req.params.uid || '').trim();
      const existing = await store.getDoc('users', targetUid);
      if (!existing || existing.isDeleted === true) {
        return res.status(404).json({ success: false, error: 'User not found.' });
      }

      const body = req.body || {};
      const patch = {};

      if (body.role !== undefined) {
        const role = String(body.role).trim();
        if (!ALLOWED_ROLES.includes(role)) {
          return res.status(400).json({ success: false, error: `Invalid role "${role}".` });
        }
        patch.role = role;
      }

      if (body.presenceMode !== undefined) {
        const presenceMode = String(body.presenceMode).trim();
        if (!VALID_PRESENCE_MODES.includes(presenceMode)) {
          return res.status(400).json({ success: false, error: `Invalid presenceMode "${presenceMode}".` });
        }
        patch.presenceMode = presenceMode;
      }

      if (body.status !== undefined) {
        const status = String(body.status).trim().toLowerCase();
        if (!VALID_USER_STATUSES.includes(status)) {
          return res.status(400).json({ success: false, error: `Invalid status "${status}".` });
        }
        patch.status = status;
      }

      if (body.displayName !== undefined) {
        patch.displayName = String(body.displayName || '').trim();
      }

      if (body.assignedNumberIds !== undefined) {
        const check = sanitizeNumberList(body.assignedNumberIds);
        if (!check || check.error) {
          return res.status(400).json({ success: false, error: (check && check.error) || 'assignedNumberIds must be an array.' });
        }
        patch.assignedNumberIds = check.numbers;
      }

      if (body.failoverCellE164 !== undefined) {
        if (body.failoverCellE164 === null || body.failoverCellE164 === '') {
          patch.failoverCellE164 = null;
        } else {
          const cell = String(body.failoverCellE164).trim();
          if (!isValidE164(cell)) {
            return res.status(400).json({ success: false, error: `Invalid failoverCellE164: "${cell}"` });
          }
          patch.failoverCellE164 = cell;
        }
      }

      if (Object.keys(patch).length === 0) {
        return res.status(400).json({ success: false, error: 'No valid update fields supplied.' });
      }

      patch.updatedByUid = req.user.uid;
      const updated = await store.patchDocument('users', targetUid, patch);

      await recordAuditEvent(store, {
        action: 'user.updated',
        actorUid: req.user.uid,
        actorEmail: req.user.email,
        actorRole: req.user.role,
        targetCollection: 'users',
        targetId: targetUid,
        summary: `Updated user ${existing.email || targetUid}`,
        metadata: { changedKeys: Object.keys(patch) }
      });

      return res.json({ success: true, user: updated });
    } catch (err) {
      return res.status(500).json({ success: false, error: err.message });
    }
  });

  router.delete('/users/:uid', authMiddleware, requireRole(['owner_admin']), async (req, res) => {
    try {
      const targetUid = String(req.params.uid || '').trim();
      if (targetUid === req.user.uid) {
        return res.status(400).json({ success: false, error: 'Cannot soft-delete your own active owner_admin account.' });
      }

      const existing = await store.getDoc('users', targetUid);
      if (!existing || existing.isDeleted === true) {
        return res.status(404).json({ success: false, error: 'User not found.' });
      }

      const deleted = await store.softDeleteDocument('users', targetUid, {
        deletedBy: req.user.email,
        reason: String((req.body && req.body.reason) || 'Admin removed user')
      });

      await recordAuditEvent(store, {
        action: 'user.soft_deleted',
        actorUid: req.user.uid,
        actorEmail: req.user.email,
        actorRole: req.user.role,
        targetCollection: 'users',
        targetId: targetUid,
        summary: `Soft-deleted user ${existing.email || targetUid}`
      });

      return res.json({ success: true, deleted });
    } catch (err) {
      return res.status(500).json({ success: false, error: err.message });
    }
  });

  // --------------------------------------------------------------------------
  // ADMIN INVITE MANAGEMENT: GET / POST / PATCH / DELETE /api/v2/invites
  // --------------------------------------------------------------------------
  router.get('/invites', authMiddleware, requireRole(['owner_admin']), async (req, res) => {
    try {
      const invites = await store.listActive('invites');
      invites.sort((a, b) => new Date(b.createdAt || 0) - new Date(a.createdAt || 0));
      return res.json({ success: true, count: invites.length, invites });
    } catch (err) {
      return res.status(500).json({ success: false, error: err.message });
    }
  });

  router.post('/invites', authMiddleware, requireRole(['owner_admin']), async (req, res) => {
    try {
      const body = req.body || {};
      const emailKey = normalizeEmailKey(body.email);
      if (!isValidEmail(emailKey)) {
        return res.status(400).json({ success: false, error: 'Valid invite email address is required.' });
      }

      const role = String(body.role || 'field_rep').trim();
      if (!ALLOWED_ROLES.includes(role)) {
        return res.status(400).json({
          success: false,
          error: `Invalid role "${role}". Must be one of: ${ALLOWED_ROLES.join(', ')}.`
        });
      }

      let assignedNumberIds = [];
      if (body.assignedNumberIds !== undefined) {
        const check = sanitizeNumberList(body.assignedNumberIds);
        if (!check || check.error) {
          return res.status(400).json({ success: false, error: (check && check.error) || 'assignedNumberIds must be an array.' });
        }
        assignedNumberIds = check.numbers;
      }

      const expiresInDays = Math.min(Math.max(Number(body.expiresInDays || 14), 1), 365);
      const expiresAt = body.expiresAt
        ? new Date(body.expiresAt).toISOString()
        : new Date(Date.now() + expiresInDays * 86400 * 1000).toISOString();

      const existingInvite = await store.getDoc('invites', emailKey);
      const invitePayload = {
        email: emailKey,
        displayName: String(body.displayName || '').trim(),
        role,
        assignedNumberIds,
        failoverCellE164: body.failoverCellE164 && isValidE164(body.failoverCellE164)
          ? String(body.failoverCellE164).trim()
          : null,
        status: 'pending',
        invitedBy: req.user.email,
        invitedByUid: req.user.uid,
        expiresAt,
        note: String(body.note || '').trim().slice(0, 500)
      };

      const invite = (existingInvite && existingInvite.isDeleted === true)
        ? await store.patchDocument('invites', emailKey, {
            ...invitePayload,
            isDeleted: false,
            restoredAt: new Date().toISOString(),
            restoredBy: req.user.email
          })
        : await store.safeUpsert('invites', emailKey, invitePayload, { isDeleted: false });

      await recordAuditEvent(store, {
        action: 'invite.created',
        actorUid: req.user.uid,
        actorEmail: req.user.email,
        actorRole: req.user.role,
        targetCollection: 'invites',
        targetId: emailKey,
        summary: `Invited ${emailKey} with role ${role}`,
        metadata: { email: emailKey, role, assignedNumberIds, expiresAt }
      });

      return res.status(201).json({ success: true, invite });
    } catch (err) {
      return res.status(500).json({ success: false, error: err.message });
    }
  });

  router.patch('/invites/:emailKey', authMiddleware, requireRole(['owner_admin']), async (req, res) => {
    try {
      const emailKey = normalizeEmailKey(decodeURIComponent(req.params.emailKey || ''));
      const existing = await store.getDoc('invites', emailKey);
      if (!existing || existing.isDeleted === true) {
        return res.status(404).json({ success: false, error: 'Invite not found.' });
      }

      const body = req.body || {};
      const patch = {};

      if (body.role !== undefined) {
        const role = String(body.role).trim();
        if (!ALLOWED_ROLES.includes(role)) {
          return res.status(400).json({ success: false, error: `Invalid role "${role}".` });
        }
        patch.role = role;
      }

      if (body.status !== undefined) {
        const status = String(body.status).trim().toLowerCase();
        if (!VALID_INVITE_STATUSES.includes(status)) {
          return res.status(400).json({ success: false, error: `Invalid invite status "${status}".` });
        }
        patch.status = status;
      }

      if (body.assignedNumberIds !== undefined) {
        const check = sanitizeNumberList(body.assignedNumberIds);
        if (!check || check.error) {
          return res.status(400).json({ success: false, error: (check && check.error) || 'assignedNumberIds must be an array.' });
        }
        patch.assignedNumberIds = check.numbers;
      }

      if (body.expiresAt !== undefined) {
        patch.expiresAt = new Date(body.expiresAt).toISOString();
      }

      if (body.note !== undefined) {
        patch.note = String(body.note || '').trim().slice(0, 500);
      }

      if (Object.keys(patch).length === 0) {
        return res.status(400).json({ success: false, error: 'No valid update fields supplied.' });
      }

      patch.updatedByUid = req.user.uid;
      const updated = await store.patchDocument('invites', emailKey, patch);

      await recordAuditEvent(store, {
        action: 'invite.updated',
        actorUid: req.user.uid,
        actorEmail: req.user.email,
        actorRole: req.user.role,
        targetCollection: 'invites',
        targetId: emailKey,
        summary: `Updated invite ${emailKey}`,
        metadata: { changedKeys: Object.keys(patch) }
      });

      return res.json({ success: true, invite: updated });
    } catch (err) {
      return res.status(500).json({ success: false, error: err.message });
    }
  });

  router.delete('/invites/:emailKey', authMiddleware, requireRole(['owner_admin']), async (req, res) => {
    try {
      const emailKey = normalizeEmailKey(decodeURIComponent(req.params.emailKey || ''));
      const existing = await store.getDoc('invites', emailKey);
      if (!existing || existing.isDeleted === true) {
        return res.status(404).json({ success: false, error: 'Invite not found.' });
      }

      const deleted = await store.softDeleteDocument('invites', emailKey, {
        deletedBy: req.user.email,
        reason: String((req.body && req.body.reason) || 'Admin soft-deleted invite')
      });

      await recordAuditEvent(store, {
        action: 'invite.soft_deleted',
        actorUid: req.user.uid,
        actorEmail: req.user.email,
        actorRole: req.user.role,
        targetCollection: 'invites',
        targetId: emailKey,
        summary: `Soft-deleted invite ${emailKey}`
      });

      return res.json({ success: true, deleted });
    } catch (err) {
      return res.status(500).json({ success: false, error: err.message });
    }
  });

  return router;
}

const defaultRouter = createUsersRouter();
defaultRouter.createUsersRouter = createUsersRouter;
module.exports = defaultRouter;
