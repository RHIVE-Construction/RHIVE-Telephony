'use strict';

/**
 * ============================================================================
 * RHIVE SOVEREIGN TELEPHONY OS - GUARDED AUTOPILOT 1-TAP APPROVAL QUEUE ROUTER
 * ============================================================================
 * Mounted at `/api/v2`:
 * - GET    /approvals              (role-scoped list of active drafts)
 * - GET    /approvals/:id          (role-scoped single draft)
 * - POST   /approvals              (create AI-drafted SMS/callback/action)
 * - PATCH  /approvals/:id          (edit pending draft body/targets)
 * - POST   /approvals/:id/approve  (1-tap approve & execute via injected carrierRouter / honeyDispatcher)
 * - POST   /approvals/:id/dismiss  (dismiss pending draft)
 * - DELETE /approvals/:id          (owner_admin / office_dispatcher soft-delete)
 *
 * Governance: User Rule [3] — ZERO `.set()` calls and ZERO hard deletes.
 * ============================================================================
 */

const crypto = require('crypto');
const express = require('express');
const {
  defaultFirestoreStore,
  recordAuditEvent,
  createRequireAuth,
  requireRole
} = require('../auth/firebaseAuthMiddleware');

const VALID_ACTION_TYPES = Object.freeze([
  'sms',
  'callback',
  'honey_followup',
  'email',
  'calendar_block'
]);

const VALID_STATUSES = Object.freeze([
  'pending',
  'approved',
  'dismissed',
  'failed'
]);

function canUserAccessApproval(user, item) {
  if (!user || !item) return false;
  if (user.role === 'owner_admin' || user.role === 'office_dispatcher') {
    return true;
  }
  if (item.assignedToUid && item.assignedToUid === user.uid) return true;
  if (item.createdByUid && item.createdByUid === user.uid) return true;
  const assignedNumbers = Array.isArray(user.assignedNumberIds) ? user.assignedNumberIds : [];
  if (item.fromNumber && assignedNumbers.includes(item.fromNumber)) return true;
  return false;
}

function createApprovalsRouter(options = {}) {
  const router = express.Router();
  const store = options.store || defaultFirestoreStore;
  const authMiddleware = options.requireAuth || createRequireAuth({
    store,
    ...(options.authOptions || {})
  });
  const carrierRouter = options.carrierRouter || null;
  const honeyDispatcher = options.honeyDispatcher || null;
  const executeApproval = typeof options.executeApproval === 'function' ? options.executeApproval : null;
  const onApprovalCreated = typeof options.onApprovalCreated === 'function' ? options.onApprovalCreated : null;

  async function dispatchApprovedItem(item, actor) {
    if (executeApproval) {
      return await executeApproval(item, actor);
    }

    if (item.actionType === 'sms') {
      if (carrierRouter && typeof carrierRouter.sendSms === 'function') {
        return await carrierRouter.sendSms({
          from: item.fromNumber,
          to: item.to,
          body: item.draftBody,
          approvalId: item.id,
          approvedBy: actor.email,
          callSid: item.callSid || null,
          metadata: item.metadata || {}
        });
      }
      if (typeof carrierRouter === 'function') {
        return await carrierRouter(item, actor);
      }
    }

    if (honeyDispatcher) {
      if (typeof honeyDispatcher.dispatch === 'function') {
        return await honeyDispatcher.dispatch({
          actionType: item.actionType,
          approvalId: item.id,
          to: item.to,
          fromNumber: item.fromNumber,
          body: item.draftBody,
          contactName: item.contactName,
          callSid: item.callSid || null,
          approvedBy: actor.email,
          metadata: item.metadata || {}
        });
      }
      if (typeof honeyDispatcher === 'function') {
        return await honeyDispatcher(item, actor);
      }
    }

    return {
      dispatched: false,
      mode: 'queued_no_dispatcher',
      note: 'Approved and recorded; no live carrierRouter or honeyDispatcher bound in this context.'
    };
  }

  // --------------------------------------------------------------------------
  // GET /api/v2/approvals — Role-scoped active approval queue
  // --------------------------------------------------------------------------
  router.get('/approvals', authMiddleware, async (req, res) => {
    try {
      const statusFilter = req.query && req.query.status ? String(req.query.status).trim().toLowerCase() : null;
      const actionTypeFilter = req.query && req.query.actionType ? String(req.query.actionType).trim().toLowerCase() : null;
      const limit = Math.min(Math.max(Number((req.query && req.query.limit) || 100), 1), 250);

      if (statusFilter && !VALID_STATUSES.includes(statusFilter)) {
        return res.status(400).json({ success: false, error: `Invalid status filter "${statusFilter}".` });
      }
      if (actionTypeFilter && !VALID_ACTION_TYPES.includes(actionTypeFilter)) {
        return res.status(400).json({ success: false, error: `Invalid actionType filter "${actionTypeFilter}".` });
      }

      const items = await store.listActive('ai_approval_queue', (doc) => {
        if (!canUserAccessApproval(req.user, doc)) return false;
        if (statusFilter && doc.status !== statusFilter) return false;
        if (actionTypeFilter && doc.actionType !== actionTypeFilter) return false;
        return true;
      });

      items.sort((a, b) => new Date(b.createdAt || 0) - new Date(a.createdAt || 0));
      const sliced = items.slice(0, limit);

      return res.json({
        success: true,
        scope: (req.user.role === 'owner_admin' || req.user.role === 'office_dispatcher') ? 'all' : 'assigned',
        count: sliced.length,
        approvals: sliced
      });
    } catch (err) {
      return res.status(500).json({ success: false, error: err.message });
    }
  });

  // --------------------------------------------------------------------------
  // GET /api/v2/approvals/:id — Role-scoped single approval item
  // --------------------------------------------------------------------------
  router.get('/approvals/:id', authMiddleware, async (req, res) => {
    try {
      const id = String(req.params.id || '').trim();
      const item = await store.getDoc('ai_approval_queue', id);
      if (!item || item.isDeleted === true) {
        return res.status(404).json({ success: false, error: 'Approval item not found.' });
      }
      if (!canUserAccessApproval(req.user, item)) {
        return res.status(403).json({ success: false, error: 'Forbidden: approval item is outside your role scope.' });
      }
      return res.json({ success: true, approval: item });
    } catch (err) {
      return res.status(500).json({ success: false, error: err.message });
    }
  });

  // --------------------------------------------------------------------------
  // POST /api/v2/approvals — Create Guarded Autopilot draft
  // --------------------------------------------------------------------------
  router.post('/approvals', authMiddleware, async (req, res) => {
    try {
      const body = req.body || {};
      const actionType = String(body.actionType || 'sms').trim().toLowerCase();
      if (!VALID_ACTION_TYPES.includes(actionType)) {
        return res.status(400).json({
          success: false,
          error: `Invalid actionType "${actionType}". Must be one of: ${VALID_ACTION_TYPES.join(', ')}.`
        });
      }

      const draftBody = String(body.draftBody || '').trim();
      if (!draftBody || draftBody.length > 4000) {
        return res.status(400).json({
          success: false,
          error: 'draftBody is required (1–4000 chars).'
        });
      }

      const to = String(body.to || '').trim();
      if (actionType === 'sms' && !to) {
        return res.status(400).json({
          success: false,
          error: 'Recipient phone number "to" is required for SMS drafts.'
        });
      }

      const approvalId = `appr_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
      const assignedToUid = body.assignedToUid
        ? String(body.assignedToUid).trim()
        : req.user.uid;

      const draft = await store.createDocument('ai_approval_queue', approvalId, {
        actionType,
        status: 'pending',
        to,
        fromNumber: body.fromNumber ? String(body.fromNumber).trim() : null,
        contactName: String(body.contactName || 'Customer').trim().slice(0, 120),
        callSid: body.callSid ? String(body.callSid).trim() : null,
        draftBody,
        rationale: String(body.rationale || '').trim().slice(0, 500),
        confidence: typeof body.confidence === 'number' ? Math.min(Math.max(body.confidence, 0), 1) : null,
        assignedToUid,
        createdByUid: req.user.uid,
        createdByEmail: req.user.email,
        metadata: (body.metadata && typeof body.metadata === 'object') ? body.metadata : {}
      });

      await recordAuditEvent(store, {
        action: 'approval.created',
        actorUid: req.user.uid,
        actorEmail: req.user.email,
        actorRole: req.user.role,
        targetCollection: 'ai_approval_queue',
        targetId: approvalId,
        summary: `Created pending ${actionType} approval draft for ${to || 'contact'}`,
        metadata: { actionType, to, assignedToUid }
      });

      if (onApprovalCreated) {
        try { await onApprovalCreated(draft); } catch (_) {}
      }

      return res.status(201).json({ success: true, approval: draft });
    } catch (err) {
      return res.status(500).json({ success: false, error: err.message });
    }
  });

  // --------------------------------------------------------------------------
  // PATCH /api/v2/approvals/:id — Edit draft body while pending
  // --------------------------------------------------------------------------
  router.patch('/approvals/:id', authMiddleware, async (req, res) => {
    try {
      const id = String(req.params.id || '').trim();
      const existing = await store.getDoc('ai_approval_queue', id);
      if (!existing || existing.isDeleted === true) {
        return res.status(404).json({ success: false, error: 'Approval item not found.' });
      }
      if (!canUserAccessApproval(req.user, existing)) {
        return res.status(403).json({ success: false, error: 'Forbidden: cannot edit approval item outside your scope.' });
      }
      if (existing.status !== 'pending') {
        return res.status(409).json({
          success: false,
          error: `Cannot edit approval item in status "${existing.status}". Only pending drafts can be edited.`,
          code: 'APPROVAL_NOT_PENDING'
        });
      }

      const body = req.body || {};
      const patch = {};

      if (body.draftBody !== undefined) {
        const nextBody = String(body.draftBody || '').trim();
        if (!nextBody || nextBody.length > 4000) {
          return res.status(400).json({ success: false, error: 'draftBody must be 1–4000 characters.' });
        }
        patch.previousDraftBody = existing.draftBody;
        patch.draftBody = nextBody;
      }

      if (body.to !== undefined) patch.to = String(body.to || '').trim();
      if (body.fromNumber !== undefined) patch.fromNumber = body.fromNumber ? String(body.fromNumber).trim() : null;
      if (body.contactName !== undefined) patch.contactName = String(body.contactName || '').trim().slice(0, 120);
      if (body.metadata !== undefined && typeof body.metadata === 'object') {
        patch.metadata = { ...(existing.metadata || {}), ...body.metadata };
      }

      if (Object.keys(patch).length === 0) {
        return res.status(400).json({ success: false, error: 'No valid draft edit fields supplied.' });
      }

      patch.editedByUid = req.user.uid;
      patch.editedByEmail = req.user.email;
      patch.editedAt = new Date().toISOString();

      const updated = await store.patchDocument('ai_approval_queue', id, patch);

      await recordAuditEvent(store, {
        action: 'approval.edited',
        actorUid: req.user.uid,
        actorEmail: req.user.email,
        actorRole: req.user.role,
        targetCollection: 'ai_approval_queue',
        targetId: id,
        summary: `Edited pending approval draft ${id}`,
        metadata: { changedKeys: Object.keys(patch) }
      });

      return res.json({ success: true, approval: updated });
    } catch (err) {
      return res.status(500).json({ success: false, error: err.message });
    }
  });

  // --------------------------------------------------------------------------
  // POST /api/v2/approvals/:id/approve — 1-Tap Approve & Execute
  // --------------------------------------------------------------------------
  router.post('/approvals/:id/approve', authMiddleware, async (req, res) => {
    try {
      const id = String(req.params.id || '').trim();
      const existing = await store.getDoc('ai_approval_queue', id);
      if (!existing || existing.isDeleted === true) {
        return res.status(404).json({ success: false, error: 'Approval item not found.' });
      }
      if (!canUserAccessApproval(req.user, existing)) {
        return res.status(403).json({ success: false, error: 'Forbidden: cannot approve item outside your scope.' });
      }
      if (existing.status !== 'pending') {
        return res.status(409).json({
          success: false,
          error: `Approval item already in status "${existing.status}". Duplicate execution blocked.`,
          code: 'APPROVAL_ALREADY_FINALIZED'
        });
      }

      const body = req.body || {};
      const finalDraftBody = body.draftBody !== undefined
        ? String(body.draftBody).trim()
        : existing.draftBody;
      if (!finalDraftBody) {
        return res.status(400).json({ success: false, error: 'Cannot approve empty draftBody.' });
      }

      const itemToExecute = {
        ...existing,
        draftBody: finalDraftBody
      };

      const now = new Date().toISOString();
      let executionResult;
      try {
        executionResult = await dispatchApprovedItem(itemToExecute, req.user);
      } catch (execErr) {
        await store.patchDocument('ai_approval_queue', id, {
          status: 'failed',
          draftBody: finalDraftBody,
          approvedByUid: req.user.uid,
          approvedByEmail: req.user.email,
          approvedAt: now,
          executionStatus: 'failed',
          executionError: execErr.message
        });

        await recordAuditEvent(store, {
          action: 'approval.execution_failed',
          actorUid: req.user.uid,
          actorEmail: req.user.email,
          actorRole: req.user.role,
          targetCollection: 'ai_approval_queue',
          targetId: id,
          summary: `Execution failed for approval ${id}: ${execErr.message}`
        });

        return res.status(502).json({
          success: false,
          error: `Approval execution failed: ${execErr.message}`,
          code: 'APPROVAL_EXECUTION_FAILED'
        });
      }

      const updated = await store.patchDocument('ai_approval_queue', id, {
        status: 'approved',
        draftBody: finalDraftBody,
        approvedByUid: req.user.uid,
        approvedByEmail: req.user.email,
        approvedAt: now,
        executionStatus: (executionResult && executionResult.dispatched === false) ? 'queued' : 'dispatched',
        executionResult
      });

      await recordAuditEvent(store, {
        action: 'approval.approved',
        actorUid: req.user.uid,
        actorEmail: req.user.email,
        actorRole: req.user.role,
        targetCollection: 'ai_approval_queue',
        targetId: id,
        summary: `Approved and executed ${existing.actionType} draft ${id}`,
        metadata: { actionType: existing.actionType, to: existing.to }
      });

      return res.json({
        success: true,
        approval: updated,
        executionResult
      });
    } catch (err) {
      return res.status(500).json({ success: false, error: err.message });
    }
  });

  // --------------------------------------------------------------------------
  // POST /api/v2/approvals/:id/dismiss — Dismiss pending draft
  // --------------------------------------------------------------------------
  router.post('/approvals/:id/dismiss', authMiddleware, async (req, res) => {
    try {
      const id = String(req.params.id || '').trim();
      const existing = await store.getDoc('ai_approval_queue', id);
      if (!existing || existing.isDeleted === true) {
        return res.status(404).json({ success: false, error: 'Approval item not found.' });
      }
      if (!canUserAccessApproval(req.user, existing)) {
        return res.status(403).json({ success: false, error: 'Forbidden: cannot dismiss item outside your scope.' });
      }
      if (existing.status === 'approved') {
        return res.status(409).json({
          success: false,
          error: 'Cannot dismiss an already approved item.',
          code: 'APPROVAL_ALREADY_APPROVED'
        });
      }

      const now = new Date().toISOString();
      const dismissReason = String((req.body && req.body.reason) || 'Dismissed by operator').trim().slice(0, 500);
      const updated = await store.patchDocument('ai_approval_queue', id, {
        status: 'dismissed',
        dismissedByUid: req.user.uid,
        dismissedByEmail: req.user.email,
        dismissedAt: now,
        dismissReason
      });

      await recordAuditEvent(store, {
        action: 'approval.dismissed',
        actorUid: req.user.uid,
        actorEmail: req.user.email,
        actorRole: req.user.role,
        targetCollection: 'ai_approval_queue',
        targetId: id,
        summary: `Dismissed approval draft ${id}`,
        metadata: { dismissReason }
      });

      return res.json({ success: true, approval: updated });
    } catch (err) {
      return res.status(500).json({ success: false, error: err.message });
    }
  });

  // --------------------------------------------------------------------------
  // DELETE /api/v2/approvals/:id — Soft-delete only (User Rule [3])
  // --------------------------------------------------------------------------
  router.delete('/approvals/:id', authMiddleware, requireRole(['owner_admin', 'office_dispatcher']), async (req, res) => {
    try {
      const id = String(req.params.id || '').trim();
      const existing = await store.getDoc('ai_approval_queue', id);
      if (!existing || existing.isDeleted === true) {
        return res.status(404).json({ success: false, error: 'Approval item not found.' });
      }

      const deleted = await store.softDeleteDocument('ai_approval_queue', id, {
        deletedBy: req.user.email,
        reason: String((req.body && req.body.reason) || 'Archived approval queue draft')
      });

      await recordAuditEvent(store, {
        action: 'approval.soft_deleted',
        actorUid: req.user.uid,
        actorEmail: req.user.email,
        actorRole: req.user.role,
        targetCollection: 'ai_approval_queue',
        targetId: id,
        summary: `Soft-deleted approval draft ${id}`
      });

      return res.json({ success: true, deleted });
    } catch (err) {
      return res.status(500).json({ success: false, error: err.message });
    }
  });

  return router;
}

const defaultRouter = createApprovalsRouter();
defaultRouter.createApprovalsRouter = createApprovalsRouter;
defaultRouter.canUserAccessApproval = canUserAccessApproval;
module.exports = defaultRouter;
