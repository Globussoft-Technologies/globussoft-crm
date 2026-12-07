// Travel CRM — Owner Dashboard aggregate (Phase 1).
//
// Replaces the Day-1 placeholder Dashboard.jsx with a real KPI surface.
// GET /api/travel/dashboard returns counts + recent-activity payload
// composed via Promise.all so the page renders in one round-trip.
// GET /api/travel/dashboard/workload (MANAGER/ADMIN) returns the staff-wise
// open/overdue task rollup (PRD §4.1 manager view — see the handler's
// JSDoc at the bottom of this file).
//
// Endpoint shape:
//   {
//     trips:        { total, byStatus: { confirmed, "in-trip", completed, cancelled }, upcoming30d },
//     diagnostics:  { totalLast30d, byClassification: { ... } },
//     itineraries:  { total, byStatus: { draft, sent, revised, accepted, rejected } },
//     landingPages: { total, published },
//     costMaster:   { activeRows, bySubBrand: { tmc, rfu, ... } },
//     pricingRules: { seasons, markupRules },
//     webCheckins:  { total, pending, done, missed },
//     recentTrips:  [{ id, tripCode, destination, departDate, status }, ...]  // newest 5
//   }
//
// All counts are tenant-scoped via requireTravelTenant and (where relevant)
// narrowed by the caller's subBrandAccess set — a TMC-ops user doesn't see
// RFU counts polluting their dashboard. Admins (allowed=null) see everything.
//
// The endpoint deliberately does NOT include PII (no participant names, no
// payment amounts). Recent activity is limited to trip-level metadata which
// the user could already see on /travel/trips. PII drilldowns live on the
// detail pages (#207-style RBAC), not the aggregate.

const express = require("express");
const router = express.Router();
const { verifyToken, verifyRole } = require("../middleware/auth");
const { requirePermission } = require("../middleware/requirePermission");
const prisma = require("../lib/prisma");
const {
  requireTravelTenant,
  getSubBrandAccessSet,
  narrowWhereBySubBrand,
  canAccessSubBrand,
  assertValidSubBrand,
} = require("../middleware/travelGuards");
const { computeTeamWorkload } = require("../lib/travelWorkload");
const { getTenantAiState } = require("../lib/aiProviderManagement");
const whatsappWebClient = require("../services/whatsappWebClient");
const googleDriveOAuth = require("../lib/googleDriveOAuth");

const KNOWLEDGE_BASE_ROOT_FOLDER_KEY = "travel.knowledgeBase.rootFolderId";

// Build a Prisma `where` clause for tenant + sub-brand scoping. The
// narrowWhereBySubBrand helper mutates and returns; we wrap it so each
// aggregate query starts from a fresh object (don't share references —
// Prisma chokes on shared `where`).
function scoped(req, allowed, extra = {}) {
  const where = { tenantId: req.travelTenant.id, ...extra };
  narrowWhereBySubBrand(where, allowed);
  return where;
}

// `groupBy(status)` returns rows like [{ status: "confirmed", _count: { _all: N }}, ...].
// Flatten to { confirmed: N, "in-trip": M, ... } so the frontend can read by key.
function flattenGroupCount(rows, key) {
  const out = {};
  for (const r of rows) {
    out[r[key]] = r._count?._all ?? 0;
  }
  return out;
}

// WebCheckin has no direct `subBrand` column — brand lives on the parent
// Itinerary. Resolve the visible itinerary id-set when the caller is
// sub-brand-scoped, then count check-in rows into the dashboard tile
// buckets: total / pending / done / missed.
async function computeWebCheckinSummary(tenantId, allowed) {
  const baseWhere = { tenantId };
  if (allowed instanceof Set) {
    if (allowed.size === 0) {
      return { total: 0, pending: 0, done: 0, missed: 0 };
    }
    const visibleItins = await prisma.itinerary.findMany({
      where: { tenantId, subBrand: { in: [...allowed] } },
      select: { id: true },
    });
    if (visibleItins.length === 0) {
      return { total: 0, pending: 0, done: 0, missed: 0 };
    }
    baseWhere.itineraryId = { in: visibleItins.map((i) => i.id) };
  }

  const now = new Date();
  const pendingStatuses = ["pending", "reminded", "in-progress"];

  const [total, done, missed, pending] = await Promise.all([
    prisma.webCheckin.count({ where: baseWhere }),
    prisma.webCheckin.count({
      where: {
        ...baseWhere,
        OR: [{ deliveredAt: { not: null } }, { status: "done" }],
      },
    }),
    prisma.webCheckin.count({
      where: {
        ...baseWhere,
        OR: [
          { status: { in: ["fallback-agent", "failed"] } },
          {
            AND: [{ status: { in: pendingStatuses } }, { windowOpenAt: { lt: now } }],
          },
        ],
      },
    }),
    prisma.webCheckin.count({
      where: {
        ...baseWhere,
        status: { in: pendingStatuses },
        windowOpenAt: { gte: now },
      },
    }),
  ]);

  return { total, pending, done, missed };
}

router.get("/dashboard", verifyToken, requireTravelTenant, async (req, res) => {
  try {
    let allowed = await getSubBrandAccessSet(req.user.userId);
    const tenantId = req.travelTenant.id;

    // Optional ?subBrand= narrows the dashboard to a single sub-brand. This
    // is what the sidebar sub-brand switcher drives — picking "TMC" should
    // recompute every tile against TMC only, not the caller's full grant set.
    // "All" (no param) leaves `allowed` at the caller's natural access.
    //
    // Security: we never WIDEN access here. We intersect the requested brand
    // with what the caller may already see (canAccessSubBrand). A scoped user
    // asking for a brand outside their grant collapses to a deny-all empty set
    // → zero rows, consistent with narrowWhereBySubBrand's silent-empty rule
    // (no 403; the user simply can't see what they aren't entitled to).
    const requestedSubBrand = req.query.subBrand;
    if (requestedSubBrand) {
      assertValidSubBrand(requestedSubBrand); // 400 INVALID_SUB_BRAND on garbage
      allowed = canAccessSubBrand(allowed, requestedSubBrand)
        ? new Set([requestedSubBrand])
        : new Set();
    }

    // TmcTrip is TMC-only and has NO `subBrand` column, so it must NOT go
    // through narrowWhereBySubBrand (which would inject `subBrand: { in: [...] }`
    // and crash Prisma with "Unknown argument `subBrand`" for any sub-brand-
    // scoped caller). Instead gate on whether the caller can see TMC at all
    // (admins/full-access → yes; scoped users → only if "tmc" is in their set),
    // mirroring tmcSummary() in travel_reports.js. When they can't, force an
    // unsatisfiable filter so the trip aggregates resolve to zero.
    const canTmc = canAccessSubBrand(allowed, "tmc");
    function tmcWhere(extra = {}) {
      const where = { tenantId, ...extra };
      if (!canTmc) where.id = -1; // unsatisfiable → zero rows, never matches
      return where;
    }

    // 30-day cutoff used by both diagnostics + trip "upcoming" tile.
    const now = new Date();
    const thirtyDaysAgo = new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000);
    const thirtyDaysAhead = new Date(now.getTime() + 30 * 24 * 60 * 60 * 1000);

    // Fire all aggregates in parallel — each is a single Prisma call, so the
    // whole endpoint resolves in ~one round-trip's worth of DB latency.
    const [
      tripTotal,
      tripByStatus,
      tripUpcoming30d,
      diagTotal30d,
      diagByClass,
      itinTotal,
      itinByStatus,
      landingPageTotal,
      landingPagePublished,
      costMasterActive,
      costMasterBySubBrand,
      seasonCount,
      markupRuleCount,
      webCheckins,
      recentTripsRaw,
    ] = await Promise.all([
      prisma.tmcTrip.count({ where: tmcWhere() }),
      prisma.tmcTrip.groupBy({
        by: ["status"],
        where: tmcWhere(),
        _count: { _all: true },
      }),
      prisma.tmcTrip.count({
        where: tmcWhere({ departDate: { gte: now, lte: thirtyDaysAhead } }),
      }),
      prisma.travelDiagnostic.count({
        where: scoped(req, allowed, { createdAt: { gte: thirtyDaysAgo } }),
      }),
      prisma.travelDiagnostic.groupBy({
        by: ["classification"],
        where: scoped(req, allowed, { createdAt: { gte: thirtyDaysAgo } }),
        _count: { _all: true },
      }),
      prisma.itinerary.count({ where: scoped(req, allowed) }),
      prisma.itinerary.groupBy({
        by: ["status"],
        where: scoped(req, allowed),
        _count: { _all: true },
      }),
      // Landing pages are tenant-scoped and support subBrand filtering.
      prisma.landingPage.count({ where: scoped(req, allowed) }),
      prisma.landingPage.count({
        where: scoped(req, allowed, { status: "PUBLISHED" }),
      }),
      prisma.travelCostMaster.count({
        where: scoped(req, allowed, { isActive: true }),
      }),
      prisma.travelCostMaster.groupBy({
        by: ["subBrand"],
        where: scoped(req, allowed, { isActive: true }),
        _count: { _all: true },
      }),
      prisma.travelSeasonCalendar.count({ where: scoped(req, allowed) }),
      prisma.travelMarkupRule.count({
        where: scoped(req, allowed, { isActive: true }),
      }),
      computeWebCheckinSummary(tenantId, allowed),
      prisma.tmcTrip.findMany({
        where: tmcWhere(),
        orderBy: { createdAt: "desc" },
        take: 5,
        select: {
          id: true,
          tripCode: true,
          destination: true,
          departDate: true,
          returnDate: true,
          status: true,
        },
      }),
    ]);

    res.json({
      trips: {
        total: tripTotal,
        byStatus: flattenGroupCount(tripByStatus, "status"),
        upcoming30d: tripUpcoming30d,
      },
      diagnostics: {
        totalLast30d: diagTotal30d,
        byClassification: flattenGroupCount(diagByClass, "classification"),
      },
      itineraries: {
        total: itinTotal,
        byStatus: flattenGroupCount(itinByStatus, "status"),
      },
      landingPages: {
        total: landingPageTotal,
        published: landingPagePublished,
      },
      costMaster: {
        activeRows: costMasterActive,
        bySubBrand: flattenGroupCount(costMasterBySubBrand, "subBrand"),
      },
      pricingRules: {
        seasons: seasonCount,
        markupRules: markupRuleCount,
      },
      webCheckins: webCheckins,
      recentTrips: recentTripsRaw,
    });
  } catch (e) {
    if (e.status) return res.status(e.status).json({ error: e.message, code: e.code });
    console.error("[travel-dashboard] aggregate error:", e.message);
    res.status(500).json({ error: "Failed to compute dashboard" });
  }
});

// GET /api/travel/dashboard/readiness — System readiness snapshot for the
// Travel CRM dashboard tile. Read-only; scopes to the caller's travel tenant.
// Returns the connection/config status of the integrations an operator must
// wire up in the UI before the travel vertical is fully usable.
//
// Response shape:
//   {
//     checks: [
//       { id, label, ready, detail?, link }
//     ],
//     readyCount: <number>,
//     totalCount: <number>
//   }
//
// Checks (all customer-connectable via existing UI):
//   - gmail          → /gmail
//   - calendar       → /calendar-sync
//   - whatsapp       → /travel/whatsapp
//   - drive          → /travel/trip-knowledge
//   - driveFolder    → /travel/trip-knowledge
//   - aiProvider     → /settings
//   - razorpay       → /payments
router.get(
  "/dashboard/readiness",
  verifyToken,
  requireTravelTenant,
  async (req, res) => {
    try {
      const tenantId = req.travelTenant.id;
      const userId = req.user.userId;

      const [
        gmailIntegration,
        calendarIntegration,
        driveConnected,
        driveRootFolder,
        aiState,
        razorpayConfig,
      ] = await Promise.all([
        prisma.gmailIntegration.findUnique({
          where: { tenantId_userId_provider: { tenantId, userId, provider: "google" } },
        }).catch(() => null),
        prisma.calendarIntegration.findUnique({
          where: { tenantId_userId_provider: { tenantId, userId, provider: "google" } },
        }).catch(() => null),
        googleDriveOAuth.isConnected(tenantId).catch(() => false),
        prisma.tenantSetting.findUnique({
          where: { tenantId_key: { tenantId, key: KNOWLEDGE_BASE_ROOT_FOLDER_KEY } },
        }).catch(() => null),
        getTenantAiState(tenantId).catch(() => ({ resolverAccess: "none" })),
        prisma.paymentGatewayConfig.findFirst({
          where: { tenantId, provider: "razorpay" },
        }).catch(() => null),
      ]);

      const waState = whatsappWebClient.getState(tenantId);

      const checks = [
        {
          id: "gmail",
          label: "Gmail",
          ready: Boolean(gmailIntegration?.accessToken),
          detail: gmailIntegration?.emailAddress || null,
          link: "/gmail",
        },
        {
          id: "calendar",
          label: "Google Calendar",
          ready: Boolean(calendarIntegration?.accessToken),
          detail: calendarIntegration?.calendarId
            ? `Calendar: ${calendarIntegration.calendarId}`
            : null,
          link: "/calendar-sync",
        },
        {
          id: "whatsapp",
          label: "WhatsApp Web",
          ready: Boolean(waState?.connected),
          detail: waState?.phone || null,
          link: "/travel/whatsapp",
        },
        {
          id: "drive",
          label: "Google Drive",
          ready: driveConnected,
          detail: null,
          link: "/travel/trip-knowledge",
        },
        {
          id: "driveFolder",
          label: "Drive folder for RAG",
          ready: Boolean(driveRootFolder?.value),
          detail: driveRootFolder?.value || null,
          link: "/travel/trip-knowledge",
        },
        {
          id: "aiProvider",
          label: "AI provider",
          ready: aiState.resolverAccess !== "none",
          detail: aiState.byok?.providerLabel || aiState.activeSubscription?.planName || null,
          link: "/settings",
        },
        {
          id: "razorpay",
          label: "Razorpay",
          ready: Boolean(razorpayConfig?.isActive && razorpayConfig?.keyId),
          detail: razorpayConfig?.keyId || null,
          link: "/payments",
        },
      ];

      const readyCount = checks.filter((c) => c.ready).length;

      res.json({
        checks,
        readyCount,
        totalCount: checks.length,
      });
    } catch (e) {
      if (e.status) return res.status(e.status).json({ error: e.message, code: e.code });
      console.error("[travel-dashboard] readiness error:", e.message);
      res.status(500).json({ error: "Failed to compute readiness" });
    }
  },
);

// GET /api/travel/dashboard/workload — MANAGER/ADMIN only (PRD §4.1
// gap A9b: "Manager view — pending tasks, delayed tasks, staff-wise
// workload across brands").
//
// Aggregates OPEN tasks (status != "Completed", not soft-deleted) for the
// caller's travel tenant into per-staff + tenant-level counts via
// lib/travelWorkload.computeTeamWorkload (pure math; vitest-covered).
//
// Response shape:
//   {
//     perUser: [{ userId, name, email, role, openTasks, overdueTasks,
//                 bySubBrand: { tmc: {open, overdue}, ..., _none: {...} } }],
//     unassigned: { openTasks, overdueTasks, bySubBrand },
//     totals:     { openTasks, overdueTasks, bySubBrand },
//     staffCount,
//     generatedAt,
//   }
//
// Semantics:
//   - "pending" = open task (status != "Completed"); "delayed" = open AND
//     dueDate < now. overdueTasks ⊆ openTasks. Tasks with no dueDate are
//     never overdue.
//   - Task has NO subBrand column — brand attribution is derived from the
//     linked Contact.subBrand. Tasks without a contact (or with an
//     untagged contact) bucket under "_none". Per-user/tenant TOTALS are
//     therefore always complete; the bySubBrand split is best-effort by
//     design (documented PRD-gap note: work items aren't brand-scoped in
//     the schema).
//   - RBAC: MANAGER/ADMIN (verifyRole) — staff names/emails are a
//     manager-grade surface, same posture as /api/users.
//   - Sub-brand narrowing: optional ?subBrand= mirrors GET /dashboard
//     (intersected with the caller's access set, never widened; garbage →
//     400 INVALID_SUB_BRAND). A narrowing includes matching-brand tasks plus
//     common tasks whose contact has no sub-brand; tasks belonging to another
//     specific brand remain excluded. A deny-all intersection returns the
//     zeroed envelope (silent-empty rule), not 403.
router.get(
  "/dashboard/workload",
  verifyToken,
  requireTravelTenant,
  requirePermission("reports", "read"),
  async (req, res) => {
    try {
      const tenantId = req.travelTenant.id;
      let allowed = await getSubBrandAccessSet(req.user.userId);

      const requestedSubBrand = req.query.subBrand;
      if (requestedSubBrand) {
        assertValidSubBrand(requestedSubBrand); // 400 INVALID_SUB_BRAND
        allowed = canAccessSubBrand(allowed, requestedSubBrand)
          ? new Set([requestedSubBrand])
          : new Set();
      }

      const taskWhere = {
        tenantId,
        deletedAt: null,
        status: { not: "Completed" },
      };
      if (allowed instanceof Set) {
        if (allowed.size === 0) {
          // Deny-all intersection → unsatisfiable filter → zeroed
          // envelope (consistent with narrowWhereBySubBrand's
          // silent-empty rule).
          taskWhere.id = -1;
        } else {
          taskWhere.OR = [
            { contact: { subBrand: { in: [...allowed] } } },
            { contact: { subBrand: null } },
            { contact: { is: null } },
          ];
        }
      }

      const [users, tasks, contacts] = await Promise.all([
        prisma.user.findMany({
          where: { tenantId },
          select: { id: true, name: true, email: true, role: true, userType: true },
        }),
        prisma.task.findMany({
          where: taskWhere,
          select: {
            userId: true,
            dueDate: true,
            contact: { select: { subBrand: true } },
          },
        }),
        prisma.contact.groupBy({
          by: ["assignedToId", "subBrand"],
          where: allowed instanceof Set
            ? (allowed.size
              ? {
                  tenantId,
                  OR: [
                    { subBrand: { in: [...allowed] } },
                    { subBrand: null },
                  ],
                }
              : { tenantId: -1 })
            : { tenantId },
          _count: { _all: true },
        }),
      ]);

      const now = new Date();
      const contactCounts = new Map();
      for (const row of contacts) {
        const userKey = row.assignedToId == null ? "unassigned" : String(row.assignedToId);
        if (!contactCounts.has(userKey)) contactCounts.set(userKey, {});
        const brandKey = row.subBrand || "_none";
        contactCounts.get(userKey)[brandKey] = { count: row._count._all };
      }
      const workload = computeTeamWorkload(users, tasks, now);
      for (const row of workload.perUser) {
        row.assignedContactsBySubBrand = contactCounts.get(String(row.userId)) || {};
      }
      workload.unassigned.assignedContactsBySubBrand = contactCounts.get("unassigned") || {};
      res.json({
        ...workload,
        generatedAt: now.toISOString(),
      });
    } catch (e) {
      if (e.status) return res.status(e.status).json({ error: e.message, code: e.code });
      console.error("[travel-dashboard] workload error:", e.message);
      res.status(500).json({ error: "Failed to compute workload" });
    }
  },
);

module.exports = router;
