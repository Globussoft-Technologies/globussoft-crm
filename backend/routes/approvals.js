const express = require("express");
const router = express.Router();
const prisma = require("../lib/prisma");
const { verifyToken } = require("../middleware/auth");
const { userHasPermission } = require("../middleware/requirePermission");
const { resolveTenantVerticalDetailed } = require("../lib/tenantVertical");
const { roleOrWellnessPermissionForSharedRoute } = require("../middleware/wellnessPermissionGate");
const { emitEvent } = require("../lib/eventBus");
const approvalManageGate = roleOrWellnessPermissionForSharedRoute(
  ["ADMIN", "MANAGER"],
  [{ module: "staff", action: "manage" }],
);
const approvalDeleteGate = roleOrWellnessPermissionForSharedRoute(
  ["ADMIN"],
  [{ module: "staff", action: "delete" }],
);

async function canManageApprovalQueue(user) {
  if (!user?.tenantId || !user?.userId) return false;
  const vertical = await resolveTenantVerticalDetailed(user.tenantId);
  if (vertical.lookupFailed || !vertical.vertical) return false;
  if (vertical.vertical === "wellness") {
    return userHasPermission(user, "staff", "manage");
  }
  return ["ADMIN", "MANAGER"].includes(String(user.role || "").toUpperCase());
}

// ─── Helper: audit log ───────────────────────────────────────────────
// Mirrors the pattern in routes/deals.js — non-critical writes (best-effort).
async function audit(action, entityId, userId, tenantId, details) {
  try {
    await prisma.auditLog.create({
      data: {
        action,
        entity: "ApprovalRequest",
        entityId,
        userId,
        tenantId,
        details: typeof details === "string" ? details : JSON.stringify(details),
      },
    });
  } catch (_) {
    /* non-critical */
  }
}

// Helper: hydrate requester / approver user objects (Prisma model has no
// declared relations, so we fetch users explicitly and graft them on).
//
// S36 (FR-3.4 / #919): the user lookup is tenant-scoped defensively. The
// `requestedBy` / `approvedBy` ids come from ApprovalRequest rows that the
// caller already filtered to their own tenant — but Prisma schema does NOT
// enforce a (User.tenantId == ApprovalRequest.tenantId) constraint, so a
// stale or maliciously-crafted cross-tenant user id slipped into either
// column would leak User PII (name + email + role). Adding the explicit
// `tenantId` filter here closes that vector. If a hydration row drops to
// null because the user is genuinely cross-tenant, the caller falls back
// to the existing `|| null` handling and the response stays well-formed.
async function hydrateUsers(requests, tenantId) {
  if (!Array.isArray(requests) || requests.length === 0) return requests;

  const userIds = new Set();
  for (const r of requests) {
    if (r.requestedBy) userIds.add(r.requestedBy);
    if (r.approvedBy) userIds.add(r.approvedBy);
  }
  if (userIds.size === 0) return requests;

  const users = await prisma.user.findMany({
    where: { id: { in: Array.from(userIds) }, tenantId },
    select: { id: true, name: true, email: true, role: true },
  });
  const byId = Object.fromEntries(users.map((u) => [u.id, u]));

  return requests.map((r) => ({
    ...r,
    requester: byId[r.requestedBy] || null,
    approver: r.approvedBy ? byId[r.approvedBy] || null : null,
  }));
}

// ── GET /api/approvals ─ list approval requests for tenant ───────
// #920 slice 34 — ?fields=summary opt-in returns a slim row shape (id,
// entity, entityId, status, requestedBy, approvedBy, requestedAt) suitable
// for compact list views / badges / queue picker chrome. Slim path drops
// the free-text `reason` + `comment` columns (potentially long) AND skips
// the hydrateUsers() roundtrip (which fans an extra prisma.user.findMany
// for requester/approver objects). Existing callers (no ?fields, or any
// non-exact value) get the full hydrated row shape unchanged.
router.get("/", verifyToken, async (req, res) => {
  try {
    const tenantId = req.user.tenantId;
    const { status, entity } = req.query;

    const where = { tenantId };
    if (status) where.status = status;
    if (entity) where.entity = entity;
    if (!(await canManageApprovalQueue(req.user))) {
      where.requestedBy = req.user.userId;
    }

    const isSummary = req.query.fields === "summary";
    const findManyArgs = {
      where,
      orderBy: { requestedAt: "desc" },
    };
    if (isSummary) {
      findManyArgs.select = {
        id: true,
        entity: true,
        entityId: true,
        status: true,
        requestedBy: true,
        approvedBy: true,
        requestedAt: true,
      };
    }

    const requests = await prisma.approvalRequest.findMany(findManyArgs);
    if (isSummary) {
      // Slim path: skip the user hydration roundtrip entirely.
      return res.json(requests);
    }
    const hydrated = await hydrateUsers(requests, tenantId);
    res.json(hydrated);
  } catch (err) {
    console.error("[approvals][GET /]", err);
    res.status(500).json({ error: "Failed to fetch approval requests" });
  }
});

// ── GET /api/approvals/pending-count ─ badge count ───────────────
// For ADMIN/MANAGER: count of all PENDING in the tenant (their queue).
// For USER: count of their own PENDING requests.
router.get("/pending-count", verifyToken, async (req, res) => {
  try {
    const tenantId = req.user.tenantId;
    const where = { tenantId, status: "PENDING" };
    if (!(await canManageApprovalQueue(req.user))) {
      where.requestedBy = req.user.userId;
    }
    const count = await prisma.approvalRequest.count({ where });
    res.json({ count });
  } catch (err) {
    console.error("[approvals][GET /pending-count]", err);
    res.status(500).json({ error: "Failed to fetch pending count" });
  }
});

// ── GET /api/approvals/my-requests ─ requests created by me ──────
router.get("/my-requests", verifyToken, async (req, res) => {
  try {
    const tenantId = req.user.tenantId;
    const userId = req.user.userId;
    const { status, entity } = req.query;

    const where = { tenantId, requestedBy: userId };
    if (status) where.status = status;
    if (entity) where.entity = entity;

    const requests = await prisma.approvalRequest.findMany({
      where,
      orderBy: { requestedAt: "desc" },
    });
    const hydrated = await hydrateUsers(requests, tenantId);
    res.json(hydrated);
  } catch (err) {
    console.error("[approvals][GET /my-requests]", err);
    res.status(500).json({ error: "Failed to fetch my requests" });
  }
});

// ── GET /api/approvals/to-approve ─ ADMIN/MANAGER queue ──────────
router.get(
  "/to-approve",
  verifyToken,
  approvalManageGate,
  async (req, res) => {
    try {
      const tenantId = req.user.tenantId;
      const { entity } = req.query;
      const where = { tenantId, status: "PENDING" };
      if (entity) where.entity = entity;

      const requests = await prisma.approvalRequest.findMany({
        where,
        orderBy: { requestedAt: "asc" },
      });
      const hydrated = await hydrateUsers(requests, tenantId);
      res.json(hydrated);
    } catch (err) {
      console.error("[approvals][GET /to-approve]", err);
      res.status(500).json({ error: "Failed to fetch approval queue" });
    }
  }
);

// ── POST /api/approvals ─ create new request ─────────────────────
router.post("/", verifyToken, async (req, res) => {
  try {
    const tenantId = req.user.tenantId;
    const userId = req.user.userId;
    const { entity, entityId, reason } = req.body || {};

    if (!entity || typeof entity !== "string" || !entity.trim()) {
      return res.status(400).json({ error: "entity is required" });
    }
    const entityIdInt = parseInt(entityId, 10);
    if (Number.isNaN(entityIdInt)) {
      return res.status(400).json({ error: "entityId must be an integer" });
    }

    const created = await prisma.approvalRequest.create({
      data: {
        entity: entity.trim(),
        entityId: entityIdInt,
        reason: reason ? String(reason) : null,
        status: "PENDING",
        requestedBy: userId,
        tenantId,
      },
    });

    // PRD Gap §12 #4a — fire in-app Notification rows for every approver.
    // Schema has no explicit Approver join (approvedBy is set when the
    // decision lands, not at request time), so the implicit approver pool
    // is "all ADMIN/MANAGER users in this tenant" (the same role-set
    // /to-approve filters on). Best-effort — never break the create call.
    try {
      const vertical = await resolveTenantVerticalDetailed(tenantId);
      const candidateWhere = vertical.vertical === "wellness"
        ? {
            tenantId,
            userType: { in: ["STAFF", "OWNER"] },
            role: { not: "CUSTOMER" },
            deactivatedAt: null,
          }
        : { tenantId, role: { in: ["ADMIN", "MANAGER"] } };
      const candidates = await prisma.user.findMany({
        where: candidateWhere,
        select: { id: true },
      });
      const approvers = vertical.vertical === "wellness"
        ? (await Promise.all(candidates.map(async (candidate) => (
            await userHasPermission(
              { userId: candidate.id, tenantId },
              "staff",
              "manage",
            ) ? candidate : null
          )))).filter(Boolean)
        : candidates;
      if (approvers.length > 0) {
        const subject = `${created.entity} #${created.entityId}`;
        const reasonSuffix = created.reason ? ` — ${String(created.reason).slice(0, 80)}` : "";
        await prisma.notification.createMany({
          data: approvers.map((u) => ({
            tenantId,
            userId: u.id,
            title: `Approval pending: ${subject}`,
            message: `A new approval request was created for ${subject}${reasonSuffix}.`,
            type: "approval",
            link: `/approvals/${created.id}`,
          })),
        });
      }
    } catch (notifErr) {
      console.warn("[approvals] notify approvers failed:", notifErr.message);
    }

    const [hydrated] = await hydrateUsers([created], tenantId);
    res.status(201).json(hydrated);
  } catch (err) {
    console.error("[approvals][POST /]", err);
    res.status(500).json({ error: "Failed to create approval request" });
  }
});

// ── POST /api/approvals/:id/approve ─ ADMIN/MANAGER only ─────────
router.post(
  "/:id/approve",
  verifyToken,
  approvalManageGate,
  async (req, res) => {
    try {
      const tenantId = req.user.tenantId;
      const id = parseInt(req.params.id, 10);
      if (Number.isNaN(id)) {
        return res.status(400).json({ error: "Invalid approval id" });
      }
      const { comment } = req.body || {};

      const existing = await prisma.approvalRequest.findFirst({
        where: { id, tenantId },
      });
      if (!existing) {
        return res.status(404).json({ error: "Approval request not found" });
      }

      // State-machine guards (the contract approvals-flow.spec.js
      // exercises). Same-state re-mutation is idempotent-200 (no-op,
      // no double audit). Cross-state mutation is rejected with 422
      // INVALID_APPROVAL_TRANSITION. An earlier iteration of this
      // handler tried to align with billing.js / deals.js (400 across
      // the board) but that broke approvals-flow.spec.js which was
      // designed to lock in the idempotent-200 behaviour. Reverted
      // to the original mixed contract.
      if (existing.status === "APPROVED") {
        const [hydrated] = await hydrateUsers([existing], tenantId);
        return res.json({ ...hydrated, idempotent: true });
      }
      if (existing.status === "REJECTED") {
        return res.status(422).json({
          error: "Cannot approve a rejected request",
          code: "INVALID_APPROVAL_TRANSITION",
          currentStatus: existing.status,
        });
      }
      if (existing.status !== "PENDING") {
        return res.status(422).json({
          error: `Cannot approve from status '${existing.status}'`,
          code: "INVALID_APPROVAL_TRANSITION",
          currentStatus: existing.status,
        });
      }

      const updated = await prisma.approvalRequest.update({
        where: { id },
        data: {
          status: "APPROVED",
          approvedBy: req.user.userId,
          approvedAt: new Date(),
          comment: comment ? String(comment) : existing.comment,
        },
      });

      // Discount-on-Deal note: we deliberately do NOT mutate the deal here.
      // The original requester is responsible for applying the discount once
      // approval is granted; this endpoint just records the decision.
      if (
        updated.entity === "Deal" &&
        (updated.reason || "").toLowerCase().includes("discount")
      ) {
        console.log(
          `[approvals] Deal #${updated.entityId} discount approved by user ${req.user.userId}; requester must apply.`
        );
      }

      await audit("APPROVE", updated.id, req.user.userId, tenantId, {
        from: existing.status,
        to: updated.status,
        entity: updated.entity,
        entityId: updated.entityId,
      });

      // #1 — emit approval.approved so downstream rules (e.g. "advance the
      // deal stage when its discount approval is granted") can react.
      // DECOUPLED BY DESIGN: this endpoint is a record-of-decision only — it
      // does NOT mutate the deal, apply the discount, or fire any side-effect
      // beyond this event. A SEPARATE workflow rule listening on
      // approval.approved owns that side-effect, configurable per tenant.
      try {
        await emitEvent(
          "approval.approved",
          {
            approvalId: updated.id,
            entity: updated.entity,
            entityId: updated.entityId,
            approverId: req.user.userId,
            requesterId: updated.requestedBy,
            reason: updated.reason,
          },
          tenantId,
          req.app.get("io")
        );
      } catch (e) {
        console.error("[approvals] approval.approved emit failed:", e.message);
      }

      const [hydrated] = await hydrateUsers([updated], tenantId);
      res.json(hydrated);
    } catch (err) {
      console.error("[approvals][POST /:id/approve]", err);
      res.status(500).json({ error: "Failed to approve request" });
    }
  }
);

// ── POST /api/approvals/:id/reject ─ ADMIN/MANAGER only ──────────
router.post(
  "/:id/reject",
  verifyToken,
  approvalManageGate,
  async (req, res) => {
    try {
      const tenantId = req.user.tenantId;
      const id = parseInt(req.params.id, 10);
      if (Number.isNaN(id)) {
        return res.status(400).json({ error: "Invalid approval id" });
      }
      const { comment } = req.body || {};
      if (!comment || !String(comment).trim()) {
        return res
          .status(400)
          .json({ error: "comment is required when rejecting" });
      }

      const existing = await prisma.approvalRequest.findFirst({
        where: { id, tenantId },
      });
      if (!existing) {
        return res.status(404).json({ error: "Approval request not found" });
      }

      // Mirror of the /approve handler's state-machine guards
      // (idempotent-200 same-state, 422 cross-state).
      if (existing.status === "REJECTED") {
        const [hydrated] = await hydrateUsers([existing], tenantId);
        return res.json({ ...hydrated, idempotent: true });
      }
      if (existing.status === "APPROVED") {
        return res.status(422).json({
          error: "Cannot reject an already-approved request",
          code: "INVALID_APPROVAL_TRANSITION",
          currentStatus: existing.status,
        });
      }
      if (existing.status !== "PENDING") {
        return res.status(422).json({
          error: `Cannot reject from status '${existing.status}'`,
          code: "INVALID_APPROVAL_TRANSITION",
          currentStatus: existing.status,
        });
      }

      const updated = await prisma.approvalRequest.update({
        where: { id },
        data: {
          status: "REJECTED",
          approvedBy: req.user.userId,
          approvedAt: new Date(),
          comment: String(comment),
        },
      });

      await audit("REJECT", updated.id, req.user.userId, tenantId, {
        from: existing.status,
        to: updated.status,
        entity: updated.entity,
        entityId: updated.entityId,
        comment: updated.comment,
      });

      // #1 — emit approval.rejected so downstream rules can react (notify
      // requester, log denial, etc.). Decoupled — no deal/entity mutation.
      try {
        await emitEvent(
          "approval.rejected",
          {
            approvalId: updated.id,
            entity: updated.entity,
            entityId: updated.entityId,
            approverId: req.user.userId,
            requesterId: updated.requestedBy,
            reason: updated.reason,
            comment: updated.comment,
          },
          tenantId,
          req.app.get("io")
        );
      } catch (e) {
        console.error("[approvals] approval.rejected emit failed:", e.message);
      }

      const [hydrated] = await hydrateUsers([updated], tenantId);
      res.json(hydrated);
    } catch (err) {
      console.error("[approvals][POST /:id/reject]", err);
      res.status(500).json({ error: "Failed to reject request" });
    }
  }
);

// ── DELETE /api/approvals/:id ─ ADMIN-only hard delete ───────────
// Schema has no soft-delete column (no deletedAt; status is a free String but
// docstring restricts to PENDING/APPROVED/REJECTED — adding a "DELETED" value
// would silently bypass tenant filters that key on those three). We hard-delete
// after writing the audit row so the trail survives.
router.delete(
  "/:id",
  verifyToken,
  approvalDeleteGate,
  async (req, res) => {
    try {
      const tenantId = req.user.tenantId;
      const id = parseInt(req.params.id, 10);
      if (Number.isNaN(id)) {
        return res.status(400).json({ error: "Invalid approval id" });
      }

      const existing = await prisma.approvalRequest.findFirst({
        where: { id, tenantId },
      });
      if (!existing) {
        return res.status(404).json({ error: "Approval request not found" });
      }

      // Audit BEFORE delete so the trail isn't lost if the delete races.
      await audit("DELETE", existing.id, req.user.userId, tenantId, {
        entity: existing.entity,
        entityId: existing.entityId,
        status: existing.status,
        requestedBy: existing.requestedBy,
        approvedBy: existing.approvedBy,
        reason: existing.reason,
      });

      await prisma.approvalRequest.delete({ where: { id } });

      res.json({ success: true, id });
    } catch (err) {
      console.error("[approvals][DELETE /:id]", err);
      res.status(500).json({ error: "Failed to delete approval request" });
    }
  }
);

module.exports = router;
