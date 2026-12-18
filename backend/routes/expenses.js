const express = require("express");
const router = express.Router();
const crypto = require("crypto");
const fs = require("fs");
const prisma = require("../lib/prisma");
const eventBus = require("../lib/eventBus");
const { verifyToken } = require("../middleware/auth");
const { roleOrWellnessPermissionForSharedRoute } = require("../middleware/wellnessPermissionGate");
const { enqueueTransaction } = require("../lib/travelTallyMasters");
const { writeAudit } = require("../lib/audit");
const { uploadDocumentSingle, uploadDocumentMultiple, validateDocument, validateDocuments } = require("../middleware/uploadHandler");
const { uploadFile } = require("../services/s3Service");
const METHODS = new Set(["cash", "card", "online", "upi"]);
const cents = value => Math.round(Number(value) * 100);
function legacyPayments(expense) {
  try {
    const notes = typeof expense.notes === "string" ? JSON.parse(expense.notes) : expense.notes;
    return Object.entries(notes?.payment || {}).filter(([method, amount]) => METHODS.has(method) && Number(amount) > 0)
      .map(([method, amount]) => ({ id: `legacy-${method}`, method, amount: Number(amount), paidAt: expense.expenseDate || expense.createdAt, status: "ACTIVE", legacy: true }));
  } catch { return []; }
}
function paymentProofs(value) {
  if (!value) return [];
  try {
    const parsed = JSON.parse(value);
    if (Array.isArray(parsed)) return parsed.filter(item => item && typeof item.url === "string").map(item => ({ url: item.url, name: String(item.name || "Payment proof") }));
  } catch { /* Legacy rows store one URL directly. */ }
  return [{ url: value, name: "Payment proof" }];
}
function withPaymentProofs(payment) {
  const proofs = paymentProofs(payment.proofUrl);
  return { ...payment, proofUrl: proofs[0]?.url || null, proofs };
}
function summarize(expense) {
  const baseline = legacyPayments(expense).reduce((sum, row) => sum + cents(row.amount), 0);
  const paid = Math.max(cents(expense.paidAmount || 0), baseline);
  const total = cents(expense.amount);
  return { ...expense, paidAmount: paid / 100, balanceDue: Math.max(0, total - paid) / 100,
    paymentStatus: paid === 0 ? "Unpaid" : paid >= total ? "Paid" : "Partially Paid",
    ...(expense.payments && { payments: [...legacyPayments(expense), ...expense.payments.map(withPaymentProofs)] }) };
}
const travelOnly = (req, res, next) => req.user.vertical === "travel" ? next() : res.status(404).json({ error: "Expense payment not found", code: "NOT_FOUND" });
const paymentGate = (req, res, next) => ["ADMIN", "MANAGER"].includes(req.user.role) ? next() : res.status(403).json({ error: "Payment recording requires a manager or admin", code: "FORBIDDEN" });

function publicLinkIsActive(link) {
  return link && !link.revokedAt && !link.usedAt && new Date(link.expiresAt).getTime() > Date.now();
}

function publicExpenseUrl(req, token) {
  const origin = process.env.FRONTEND_URL || `${req.protocol}://${req.get("host")}`;
  return `${origin.replace(/\/$/, "")}/expense/${encodeURIComponent(token)}`;
}

async function findPublicExpenseLink(token) {
  return prisma.expensePublicLink.findUnique({
    where: { token },
    include: { tenant: { select: { id: true, name: true, vertical: true } } },
  });
}
const expenseDecisionGate = roleOrWellnessPermissionForSharedRoute(
  ["ADMIN"],
  [{ module: "expenses", action: "update" }],
);

// GET /api/expenses — list with optional filters
//
// #920 slice 6 — opt-in slim shape via `?fields=summary`. When set, returns a
// Prisma `select` dropping nested includes (user/contact) and heavy flat
// columns (description, notes, receiptUrl) from the wire. ADDITIVE only:
// any non-`summary` value (or absent param) preserves the existing
// full-shape include path. Mirrors the contacts/deals/tickets/tasks/projects
// shape from slices 1-5.
router.get("/", async (req, res) => {
  try {
    const { status, category, paymentStatus } = req.query;
    const limit = Math.max(1, Math.min(parseInt(req.query.limit, 10) || 100, 500));
    const offset = Math.max(0, parseInt(req.query.offset, 10) || 0);

    const where = {
      tenantId: req.user.tenantId,
      NOT: { description: "Auto-recorded subscription purchase.", title: { startsWith: "Subscription:" } },
    };
    if (status) where.status = status;
    if (category) where.category = category;
    if (req.user.vertical === "travel" && paymentStatus) {
      if (!["Unpaid", "Partially Paid", "Paid"].includes(paymentStatus)) return res.status(400).json({ error: "Invalid payment status", code: "INVALID_PAYMENT_STATUS" });
      // Legacy notes require read-time derivation, so filter after fetching.
    }

    const isSummary = req.query.fields === "summary";
    const findManyArgs = {
      where,
      orderBy: { createdAt: "desc" },
      ...(req.user.vertical === "travel" && paymentStatus ? {} : { take: limit, skip: offset }),
    };
    if (isSummary) {
      findManyArgs.select = {
        id: true,
        title: true,
        submitterName: true,
        amount: true,
        ...(req.user.vertical === "travel" && { paidAmount: true, notes: true }),
        category: true,
        expenseType: true,
        status: true,
        currency: true,
        expenseDate: true,
        userId: true,
        contactId: true,
        tenantId: true,
        createdAt: true,
      };
    } else {
      findManyArgs.include = { user: true, contact: true, ...(req.user.vertical === "travel" && { payments: { where: { status: "ACTIVE" }, select: { id: true, method: true, amount: true, paidAt: true, transactionRef: true, proofUrl: true, status: true } } }) };
    }

    const expenses = await prisma.expense.findMany(findManyArgs);

    const rows = req.user.vertical === "travel" ? expenses.map(summarize) : expenses;
    res.json(paymentStatus && req.user.vertical === "travel" ? rows.filter(row => row.paymentStatus === paymentStatus).slice(offset, offset + limit) : rows);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "Failed to fetch Expenses" });
  }
});

// Public generic CRM expense link metadata and submission. Links expire after
// two days and always create Pending expenses for admin review.
router.get("/public-form/:token", async (req, res) => {
  try {
    const link = await findPublicExpenseLink(String(req.params.token || ""));
    if (!publicLinkIsActive(link) || link.tenant.vertical !== "generic") return res.status(410).json({ error: "Expense link has expired or is invalid" });
    const expenseTypes = await prisma.expenseType.findMany({
      where: { tenantId: link.tenantId },
      orderBy: { name: "asc" },
      select: { id: true, name: true },
    });
    const billingSetting = await prisma.tenantSetting.findUnique({
      where: { tenantId_key: { tenantId: link.tenantId, key: "generic.billing.fieldConfig" } },
      select: { value: true },
    });
    res.json({ tenantName: link.tenant.name, expiresAt: link.expiresAt, timezone: link.tenant.timezone || "Asia/Kolkata", expenseTypes, billingConfig: billingSetting?.value ? JSON.parse(billingSetting.value) : null });
  } catch (err) {
    console.error("[expenses.public.get]", err);
    res.status(500).json({ error: "Failed to load expense link" });
  }
});

router.post("/public-form/:token/types", async (req, res) => {
  try {
    const link = await findPublicExpenseLink(String(req.params.token || ""));
    if (!publicLinkIsActive(link) || link.tenant.vertical !== "generic") return res.status(410).json({ error: "Expense link has expired or is invalid" });
    const name = String(req.body?.name || "").trim();
    if (!name) return res.status(400).json({ error: "name is required" });
    if (name.length > 80) return res.status(400).json({ error: "Expense type name is too long" });
    const existing = await prisma.expenseType.findFirst({
      where: { tenantId: link.tenantId, name: { equals: name } },
      select: { id: true, name: true },
    });
    if (existing) return res.json(existing);
    const type = await prisma.expenseType.create({
      data: { tenantId: link.tenantId, name },
      select: { id: true, name: true },
    });
    res.status(201).json(type);
  } catch (err) {
    console.error("[expenses.public.types.post]", err);
    res.status(500).json({ error: "Failed to create expense type" });
  }
});

router.post("/public-form/:token", async (req, res) => {
  try {
    const link = await findPublicExpenseLink(String(req.params.token || ""));
    if (!publicLinkIsActive(link) || link.tenant.vertical !== "generic") return res.status(410).json({ error: "Expense link has expired or is invalid" });
    const { title, recipientName, amount, category, description, notes, expenseDate, expenseTypeId, billingNumber, referenceNumber, billDate, gstRate, includeGstInPdf, pdfUrl, pdfFileName, pdfMimeType, pdfSize } = req.body || {};
    if (!String(title || "").trim()) return res.status(400).json({ error: "title is required" });
    if (!String(recipientName || "").trim()) return res.status(400).json({ error: "recipientName is required" });
    if (amount === undefined || amount === null || Number(amount) <= 0) return res.status(400).json({ error: "amount is required" });
    if (!expenseDate) return res.status(400).json({ error: "expenseDate is required" });
    const todayInTenant = new Intl.DateTimeFormat("en-CA", { timeZone: link.tenant.timezone || "Asia/Kolkata", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
    if (String(expenseDate) > todayInTenant) return res.status(400).json({ error: "Transaction date cannot be in the future" });
    const typeId = parseInt(expenseTypeId, 10);
    if (!Number.isInteger(typeId) || typeId <= 0) return res.status(400).json({ error: "Expense type is required" });
    const type = await prisma.expenseType.findFirst({ where: { id: typeId, tenantId: link.tenantId }, select: { name: true } });
    if (!type) return res.status(400).json({ error: "Invalid expense type" });
    const pdfFields = pdfUrl ? {
      pdfUrl: String(pdfUrl),
      pdfFileName: pdfFileName ? String(pdfFileName) : null,
      pdfMimeType: pdfMimeType ? String(pdfMimeType) : null,
      pdfSize: pdfSize ? Number(pdfSize) : null,
    } : {};
    const expense = await prisma.$transaction(async (tx) => {
      const claimed = await tx.expensePublicLink.updateMany({
        where: { id: link.id, revokedAt: null, usedAt: null, expiresAt: { gt: new Date() } },
        data: { usedAt: new Date() },
      });
      if (claimed.count !== 1) {
        const error = new Error("Expense link has already been used");
        error.code = "EXPENSE_LINK_USED";
        throw error;
      }
      return tx.expense.create({
        data: {
          title: String(title).trim(), submitterName: String(recipientName).trim(), description: description || null, amount: Number(amount),
          category: category || "General", expenseType: type.name, status: "Pending",
          notes: notes || null, expenseDate: expenseDate ? new Date(expenseDate) : new Date(),
          billingNumber: billingNumber ? String(billingNumber).trim() : null,
          referenceNumber: referenceNumber ? String(referenceNumber).trim() : null,
          billDate: billDate ? new Date(billDate) : null,
          gstRate: gstRate === undefined || gstRate === "" ? null : Number(gstRate),
          includeGstInPdf: true,
          ...pdfFields,
          tenantId: link.tenantId,
        },
        include: { user: true, contact: true },
      });
    });
    eventBus.emitEvent("expense.created", { expenseId: expense.id, submitterId: null, submitterName: expense.submitterName || expense.title, amount: expense.amount, title: expense.title }, link.tenantId);
    res.status(201).json({ id: expense.id, status: expense.status });
  } catch (err) {
    if (err?.code === "EXPENSE_LINK_USED") return res.status(410).json({ error: "Expense link has already been used" });
    console.error("[expenses.public.post]", err);
    res.status(500).json({ error: "Failed to submit expense" });
  }
});

router.post("/public-form/:token/pdf", uploadDocumentSingle, validateDocument, async (req, res) => {
  let file = req.file;
  try {
    const link = await findPublicExpenseLink(String(req.params.token || ""));
    if (!publicLinkIsActive(link) || link.tenant.vertical !== "generic") return res.status(410).json({ error: "Expense link has expired or is invalid" });
    const buffer = await fs.promises.readFile(file.path);
    const url = await uploadFile(buffer, file.originalname, file.mimetype, `generic-crm/tenant-${link.tenantId}/expenses`);
    res.json({ url, fileName: file.originalname, mimeType: file.mimetype, size: file.size });
  } catch (err) {
    console.error("[expenses.public.pdf]", err);
    res.status(500).json({ error: "Failed to upload expense PDF" });
  } finally {
    if (file?.path) await fs.promises.unlink(file.path).catch(() => {});
  }
});

router.post("/:id/pdf", verifyToken, uploadDocumentSingle, validateDocument, async (req, res) => {
  let file = req.file;
  try {
    const vertical = String(req.user.vertical || "").toLowerCase();
    if (vertical !== "generic" && vertical !== "travel") return res.status(404).json({ error: "Expense PDF upload not found" });
    const id = parseInt(req.params.id, 10);
    const existing = await prisma.expense.findFirst({ where: { id, tenantId: req.user.tenantId }, select: { id: true } });
    if (!existing) return res.status(404).json({ error: "Expense not found" });
    const buffer = await fs.promises.readFile(file.path);
    const verticalFolder = vertical === "travel" ? "travel-crm" : "generic-crm";
    const url = await uploadFile(buffer, file.originalname, file.mimetype, `${verticalFolder}/tenant-${req.user.tenantId}/expenses/${id}`);
    const updated = await prisma.expense.update({ where: { id }, data: { pdfUrl: url, pdfFileName: file.originalname, pdfMimeType: file.mimetype, pdfSize: file.size } });
    res.json({ pdfUrl: updated.pdfUrl, pdfFileName: updated.pdfFileName, pdfMimeType: updated.pdfMimeType, pdfSize: updated.pdfSize });
  } catch (err) {
    console.error("[expenses.pdf]", err);
    res.status(500).json({ error: "Failed to upload expense PDF" });
  } finally {
    if (file?.path) await fs.promises.unlink(file.path).catch(() => {});
  }
});

router.post("/public-links", async (req, res) => {
  try {
    if (req.user.vertical !== "generic") return res.status(404).json({ error: "Expense links not found" });
    const token = crypto.randomBytes(32).toString("hex");
    const expiresAt = new Date(Date.now() + 2 * 24 * 60 * 60 * 1000);
    const link = await prisma.expensePublicLink.create({ data: { token, tenantId: req.user.tenantId, expiresAt }, select: { token: true, expiresAt: true } });
    res.status(201).json({ url: publicExpenseUrl(req, link.token), expiresAt: link.expiresAt });
  } catch (err) {
    console.error("[expenses.public-links.post]", err);
    res.status(500).json({ error: "Failed to generate expense URL" });
  }
});

// ────────────────────────────────────────────────────────────────
// GET /api/expenses/stats
//
// CRM polish — first /stats aggregate for the Expense CRUD route.
// Read-only tenant-wide KPI surface backing the finance dashboard's
// expense tile. Mirrors billing.js /stats + travel_suppliers.js
// /stats posture — anodyne aggregate, NO audit row written.
//
// Auth: verifyToken (matches the explicit gate on billing.js /stats).
// The Expense list endpoint above relies on the global auth guard;
// the per-route gate here is for parity with other /stats endpoints
// and for unit-test mount-the-router-bare ergonomics.
//
// Schema notes — actual Expense columns (verified against schema.prisma
// model Expense): amount (Float), status (default "Pending"; live values
// per the schema comment: Draft, Pending, Approved, Rejected, Reimbursed),
// category (default "General"), createdAt. NO submittedAt column — date
// bounds operate on createdAt (matches billing.js /stats).
//
// approvedAmount sums Approved + Reimbursed (terminal-positive states).
// pendingAmount sums Pending (awaiting decision). totalAmount sums every
// row regardless of status.
//
// Query params:
//   ?from / ?to — optional ISO date bounds on createdAt. Invalid → 400
//                 INVALID_DATE. Both optional, independent validation.
//
// Response envelope:
//   { total, byStatus, byCategory, totalAmount, approvedAmount,
//     pendingAmount, lastCreatedAt }
//
// Express route ordering: literal-path /stats MUST be declared BEFORE
// the /:id family or `:id="stats"` would 400 INVALID_ID before reaching
// this handler. Same convention as billing.js + travel_suppliers.js.
// ────────────────────────────────────────────────────────────────
router.get("/stats", verifyToken, async (req, res) => {
  try {
    // Validate optional date bounds. Independent validation so a bad
    // ?from doesn't get masked by a missing ?to and vice-versa.
    const createdAtClause = {};
    if (req.query.from !== undefined) {
      const fromDate = new Date(req.query.from);
      if (Number.isNaN(fromDate.getTime())) {
        return res.status(400).json({ error: "invalid from date", code: "INVALID_DATE" });
      }
      createdAtClause.gte = fromDate;
    }
    if (req.query.to !== undefined) {
      const toDate = new Date(req.query.to);
      if (Number.isNaN(toDate.getTime())) {
        return res.status(400).json({ error: "invalid to date", code: "INVALID_DATE" });
      }
      createdAtClause.lte = toDate;
    }

    const where = {
      tenantId: req.user.tenantId,
      NOT: { description: "Auto-recorded subscription purchase.", title: { startsWith: "Subscription:" } },
    };
    if (Object.keys(createdAtClause).length > 0) {
      where.createdAt = createdAtClause;
    }

    // Pull only the columns needed for aggregation — avoids dragging
    // user/contact joins into memory just to sum.
    const rows = await prisma.expense.findMany({
      where,
      select: { status: true, category: true, amount: true, createdAt: true },
    });

    const total = rows.length;
    const byStatus = {};
    const byCategory = {};
    let totalSum = 0;
    let approvedSum = 0;
    let pendingSum = 0;
    let lastCreatedAt = null;
    const APPROVED_STATES = new Set(["Approved", "Reimbursed"]);

    for (const r of rows) {
      const status = r.status || "Pending";
      byStatus[status] = (byStatus[status] || 0) + 1;

      const category = r.category || "General";
      byCategory[category] = (byCategory[category] || 0) + 1;

      const amt = Number(r.amount) || 0;
      totalSum += amt;
      if (APPROVED_STATES.has(status)) approvedSum += amt;
      if (status === "Pending") pendingSum += amt;

      if (r.createdAt && (lastCreatedAt === null || new Date(r.createdAt) > lastCreatedAt)) {
        lastCreatedAt = new Date(r.createdAt);
      }
    }

    // Half-up 2dp rounding — EPSILON tweak collapses JS float noise
    // (0.1+0.2 type artefacts) so 100.555 rounds to 100.56 not 100.55.
    const round2 = (n) => Math.round((n + Number.EPSILON) * 100) / 100;

    res.json({
      total,
      byStatus,
      byCategory,
      totalAmount: round2(totalSum),
      approvedAmount: round2(approvedSum),
      pendingAmount: round2(pendingSum),
      lastCreatedAt: lastCreatedAt ? lastCreatedAt.toISOString() : null,
    });
  } catch (err) {
    console.error("[expenses/stats]", err);
    res.status(500).json({ error: "Failed to compute expense stats" });
  }
});

// Generic CRM expense-type catalog. Travel and wellness keep their existing
// expense source semantics and do not expose this catalog.
router.get("/types", async (req, res) => {
  try {
    if (req.user.vertical !== "generic") return res.json([]);
    const types = await prisma.expenseType.findMany({
      where: { tenantId: req.user.tenantId },
      orderBy: { name: "asc" },
      select: { id: true, name: true },
    });
    res.json(types);
  } catch (err) {
    console.error("[expenses.types.get]", err);
    res.status(500).json({ error: "Failed to fetch expense types" });
  }
});

router.post("/types", async (req, res) => {
  try {
    if (req.user.vertical !== "generic") return res.status(404).json({ error: "Expense types not found" });
    const name = String(req.body?.name || "").trim();
    if (!name) return res.status(400).json({ error: "name is required" });
    const existing = await prisma.expenseType.findFirst({
      where: { tenantId: req.user.tenantId, name: { equals: name } },
      select: { id: true },
    });
    if (existing) return res.status(409).json({ error: "Expense type already exists" });
    const type = await prisma.expenseType.create({
      data: { name, tenantId: req.user.tenantId },
      select: { id: true, name: true },
    });
    res.status(201).json(type);
  } catch (err) {
    console.error("[expenses.types.post]", err);
    res.status(500).json({ error: "Failed to create expense type" });
  }
});

router.post("/:id/payments", verifyToken, travelOnly, paymentGate, async (req, res) => {
  const id = Number(req.params.id);
  const amount = Number(req.body?.amount);
  const method = String(req.body?.method || "").toLowerCase();
  const key = String(req.body?.idempotencyKey || "");
  const paidAt = new Date(req.body?.paidAt || "");
  if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: "Invalid expense ID", code: "INVALID_ID" });
  if (!Number.isFinite(amount) || cents(amount) <= 0 || Math.abs(cents(amount) - amount * 100) > 1e-6 || !METHODS.has(method) || Number.isNaN(paidAt.getTime()) || !/^[a-zA-Z0-9_-]{8,80}$/.test(key)) return res.status(400).json({ error: "Valid amount, method, date and idempotency key are required", code: "INVALID_PAYMENT" });
  try {
    const result = await prisma.$transaction(async tx => {
      const duplicate = await tx.expensePayment.findUnique({ where: { tenantId_idempotencyKey: { tenantId: req.user.tenantId, idempotencyKey: key } } });
      if (duplicate) return { duplicate };
      const expense = await tx.expense.findFirst({ where: { id, tenantId: req.user.tenantId } });
      if (!expense) return { missing: true };
      const summary = summarize(expense);
      if (cents(amount) > cents(summary.balanceDue)) return { excess: true };
      const updated = await tx.expense.updateMany({ where: { id, tenantId: req.user.tenantId, paidAmount: expense.paidAmount }, data: { paidAmount: (cents(summary.paidAmount) + cents(amount)) / 100 } });
      if (updated.count !== 1) return { conflict: true };
      const payment = await tx.expensePayment.create({ data: { tenantId: req.user.tenantId, expenseId: id, amount, method, paidAt, transactionRef: req.body.transactionRef ? String(req.body.transactionRef).slice(0, 120) : null, recordedById: req.user.userId, idempotencyKey: key } });
      const metadata = JSON.parse(expense.notes || "{}");
      await enqueueTransaction({ prismaClient: tx, tenantId: req.user.tenantId, subBrand: metadata.subBrand || null, sourceType: "EXPENSE_PAYMENT", sourceId: payment.id, reference: `EXP-${id}-PAY-${payment.id}`, transactionType: "PAYMENT", partyName: expense.title, amount, voucherType: "PAYMENT", tripId: metadata.tmcTripId || null, payload: { expenseId: id, category: expense.category, paymentMode: method, gstRate: expense.gstRate, quoteId: metadata.quoteId, tmcTripId: metadata.tmcTripId, costCentreCode: metadata.tmcTripId ? `TMC-TRIP-${metadata.tmcTripId}` : null } });
      return { payment, expense: summarize({ ...expense, paidAmount: (cents(summary.paidAmount) + cents(amount)) / 100 }) };
    });
    if (result.missing) return res.status(404).json({ error: "Expense not found", code: "NOT_FOUND" });
    if (result.excess) return res.status(400).json({ error: "Payment exceeds outstanding balance", code: "EXCESS_PAYMENT" });
    if (result.conflict) return res.status(409).json({ error: "Expense balance changed; retry payment", code: "PAYMENT_CONFLICT" });
    if (result.duplicate) return res.status(409).json({ error: "Payment already recorded", code: "DUPLICATE_PAYMENT" });
    await writeAudit("ExpensePayment", "CREATE", result.payment.id, req.user.userId, req.user.tenantId, { expenseId: id, amount, method });
    res.status(201).json(result);
  } catch (error) {
    if (error.code === "P2002") return res.status(409).json({ error: "Payment already recorded", code: "DUPLICATE_PAYMENT" });
    console.error("[expenses.payment]", error);
    res.status(500).json({ error: "Failed to record payment", code: "PAYMENT_FAILED" });
  }
});

async function savePaymentProofs(req, res, files, replace = false) {
  try {
    if (files.some(file => file.mimetype !== "application/pdf" || !/\.pdf$/i.test(file.originalname))) return res.status(400).json({ error: "Payment proofs must be PDFs", code: "INVALID_PROOF" });
    const where = { id: Number(req.params.paymentId), expenseId: Number(req.params.id), tenantId: req.user.tenantId, status: "ACTIVE" };
    const payment = await prisma.expensePayment.findFirst({ where });
    if (!payment) return res.status(404).json({ error: "Payment not found", code: "NOT_FOUND" });
    if (replace && !paymentProofs(payment.proofUrl).length) return res.status(409).json({ error: "This payment has no proofs to replace", code: "NO_PROOFS" });
    if (!replace && paymentProofs(payment.proofUrl).length) return res.status(409).json({ error: "Use Replace PDFs for existing proofs", code: "PROOFS_EXIST" });
    const uploaded = [];
    for (const file of files) {
      const buffer = await fs.promises.readFile(file.path);
      const url = await uploadFile(buffer, `${crypto.randomUUID()}-${file.originalname}`, file.mimetype, `travel-crm/tenant-${req.user.tenantId}/expenses/${payment.expenseId}/payments/${payment.id}`, { requireCloud: true });
      uploaded.push({ url, name: file.originalname });
    }
    for (let attempt = 0; attempt < 3; attempt++) {
      const current = attempt === 0 ? payment : await prisma.expensePayment.findFirst({ where });
      if (!current) return res.status(409).json({ error: "Payment changed during upload", code: "PAYMENT_CONFLICT" });
      const previousProofs = paymentProofs(current.proofUrl);
      if ((replace && !previousProofs.length) || (!replace && previousProofs.length)) return res.status(409).json({ error: "Payment proofs changed; retry upload", code: "PAYMENT_CONFLICT" });
      const proofs = uploaded;
      const proofJson = JSON.stringify(proofs);
      if (proofJson.length > 60000) return res.status(400).json({ error: "Too many payment proofs", code: "PROOF_LIMIT" });
      const updated = await prisma.expensePayment.updateMany({ where: { ...where, proofUrl: current.proofUrl }, data: { proofUrl: proofJson } });
      if (updated.count === 1) {
        await writeAudit("ExpensePayment", "UPDATE", payment.id, req.user.userId, req.user.tenantId, { expenseId: payment.expenseId, action: replace ? "REPLACE_PROOFS" : "UPLOAD_PROOFS", previousProofs, newProofs: uploaded });
        return res.json({ proofUrl: uploaded[0]?.url || null, proofUrls: proofs.map(item => item.url), proofs });
      }
    }
    return res.status(409).json({ error: "Payment proofs changed; retry upload", code: "PAYMENT_CONFLICT" });
  } catch (error) { console.error("[expenses.payment.proof]", error); res.status(500).json({ error: "Failed to upload payment proof to cloud storage", code: "UPLOAD_FAILED" }); }
  finally { await Promise.all(files.map(file => file.path && fs.promises.unlink(file.path).catch(() => {}))); }
}

router.post("/:id/payments/:paymentId/proof", verifyToken, travelOnly, paymentGate, uploadDocumentSingle, validateDocument, (req, res) => savePaymentProofs(req, res, [req.file]));
router.post("/:id/payments/:paymentId/proofs", verifyToken, travelOnly, paymentGate, uploadDocumentMultiple, validateDocuments, (req, res) => savePaymentProofs(req, res, req.files));
router.post("/:id/payments/:paymentId/proofs/replace", verifyToken, travelOnly, paymentGate, uploadDocumentMultiple, validateDocuments, (req, res) => savePaymentProofs(req, res, req.files, true));

router.post("/:id/payments/:paymentId/cancel", verifyToken, travelOnly, paymentGate, async (req, res) => {
  const id = Number(req.params.id);
  const paymentId = Number(req.params.paymentId);
  const reason = String(req.body?.reason || "").trim();
  if (!reason) return res.status(400).json({ error: "Cancellation reason is required", code: "REASON_REQUIRED" });
  try {
    const result = await prisma.$transaction(async tx => {
      const payment = await tx.expensePayment.findFirst({ where: { id: paymentId, expenseId: id, tenantId: req.user.tenantId, status: "ACTIVE" } });
      const expense = await tx.expense.findFirst({ where: { id, tenantId: req.user.tenantId } });
      if (!payment || !expense) return { missing: true };
      const updated = await tx.expense.updateMany({ where: { id, tenantId: req.user.tenantId, paidAmount: expense.paidAmount }, data: { paidAmount: Math.max(0, cents(expense.paidAmount) - cents(payment.amount)) / 100 } });
      if (updated.count !== 1) return { conflict: true };
      const cancelled = await tx.expensePayment.updateMany({ where: { id: paymentId, status: "ACTIVE" }, data: { status: "CANCELLED", cancelledAt: new Date(), cancelledById: req.user.userId, cancelReason: reason } });
      if (cancelled.count !== 1) throw new Error("Payment cancellation conflict");
      const queued = await tx.travelTallySyncQueue?.findUnique({ where: { tenantId_sourceType_sourceId_transactionType: { tenantId: req.user.tenantId, sourceType: "EXPENSE_PAYMENT", sourceId: paymentId, transactionType: "PAYMENT" } } });
      if (queued?.status === "SYNCED") {
        const metadata = JSON.parse(expense.notes || "{}");
        await enqueueTransaction({ prismaClient: tx, tenantId: req.user.tenantId, subBrand: metadata.subBrand || null, sourceType: "EXPENSE_PAYMENT_REVERSAL", sourceId: paymentId, reference: `EXP-${id}-REV-${paymentId}`, transactionType: "RECEIPT", partyName: expense.title, amount: payment.amount, voucherType: "RECEIPT", tripId: metadata.tmcTripId || null, payload: { expenseId: id, category: expense.category, paymentMode: payment.method, reversalOf: queued.reference, reason, quoteId: metadata.quoteId, tmcTripId: metadata.tmcTripId, costCentreCode: metadata.tmcTripId ? `TMC-TRIP-${metadata.tmcTripId}` : null } });
      } else if (queued) await tx.travelTallySyncQueue.updateMany({ where: { id: queued.id, status: { not: "SYNCED" } }, data: { status: "CANCELLED", lastError: reason } });
      return { payment, expense };
    });
    if (result.missing) return res.status(404).json({ error: "Payment not found", code: "NOT_FOUND" });
    if (result.conflict) return res.status(409).json({ error: "Expense balance changed", code: "PAYMENT_CONFLICT" });
    await writeAudit("ExpensePayment", "CANCEL", paymentId, req.user.userId, req.user.tenantId, { expenseId: id, reason, amount: result.payment.amount });
    res.json({ status: "CANCELLED" });
  } catch (error) { console.error("[expenses.payment.cancel]", error); res.status(500).json({ error: "Failed to cancel payment", code: "PAYMENT_FAILED" }); }
});

// GET /api/expenses/:id — single expense
router.get("/:id", async (req, res) => {
  try {
    const id = parseInt(req.params.id);
    if (isNaN(id)) return res.status(400).json({ error: "Invalid expense ID" });

    const expense = await prisma.expense.findFirst({
      where: { id, tenantId: req.user.tenantId },
      include: { user: true, contact: true },
    });

    if (!expense) return res.status(404).json({ error: "Expense not found" });
    if (req.user.vertical === "travel") {
      expense.payments = await prisma.expensePayment.findMany({ where: { tenantId: req.user.tenantId, expenseId: id }, orderBy: { createdAt: "asc" } });
      return res.json(summarize(expense));
    }
    res.json(expense);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "Failed to fetch Expense" });
  }
});

// POST /api/expenses — create expense
router.post("/", async (req, res) => {
  try {
    const { title, amount, category, description, notes, expenseDate, contactId, receiptUrl, itineraryId, expenseType, expenseTypeId, subBrand, quoteId, tmcTripId, billingNumber, referenceNumber, billDate, gstRate, includeGstInPdf } = req.body;

    if (!title) return res.status(400).json({ error: "title is required" });
    if (amount === undefined || amount === null) return res.status(400).json({ error: "amount is required" });
    const isGeneric = req.user.vertical === "generic";
    const isTravel = req.user.vertical === "travel";
    const parsedAmount = Number(amount);
    if (isTravel && (!Number.isFinite(parsedAmount) || parsedAmount <= 0 || Math.abs(cents(parsedAmount) - parsedAmount * 100) > 1e-6)) return res.status(400).json({ error: "Amount must be a positive amount with at most two decimals", code: "INVALID_AMOUNT" });
    let initialPayments = [];
    if (isTravel) {
      let payment = {};
      try { payment = notes ? JSON.parse(notes).payment || {} : {}; } catch { return res.status(400).json({ error: "Invalid payment breakdown", code: "INVALID_PAYMENT" }); }
      if (!payment || typeof payment !== "object" || Array.isArray(payment)) return res.status(400).json({ error: "Invalid payment breakdown", code: "INVALID_PAYMENT" });
      for (const [method, value] of Object.entries(payment)) {
        if (!METHODS.has(method) || !Number.isFinite(Number(value)) || Number(value) < 0 || Math.abs(cents(value) - Number(value) * 100) > 1e-6) return res.status(400).json({ error: "Invalid payment amount or method", code: "INVALID_PAYMENT" });
        if (Number(value) > 0) initialPayments.push({ method, amount: Number(value) });
      }
      if (initialPayments.length === 0) return res.status(400).json({ error: "Enter at least one payment amount for a Travel expense", code: "PAYMENT_REQUIRED" });
      if (initialPayments.reduce((sum, row) => sum + cents(row.amount), 0) > cents(parsedAmount)) return res.status(400).json({ error: "Payments exceed expense amount", code: "EXCESS_PAYMENT" });
    }
    let genericExpenseType = null;
    if (isGeneric) {
      const parsedExpenseTypeId = parseInt(expenseTypeId, 10);
      if (Number.isInteger(parsedExpenseTypeId) && parsedExpenseTypeId > 0) {
        genericExpenseType = await prisma.expenseType.findFirst({
          where: { id: parsedExpenseTypeId, tenantId: req.user.tenantId },
          select: { id: true, name: true },
        });
        if (!genericExpenseType) return res.status(400).json({ error: "Invalid expense type" });
      } else {
        // Keep the pre-expense-catalog API contract working for integrations
        // and older clients that never sent expenseTypeId.
        genericExpenseType = { name: String(category || "General").trim() || "General" };
      }
    }
    const tripId = itineraryId == null || itineraryId === "" ? null : parseInt(itineraryId, 10);
    if (tripId !== null && (!Number.isInteger(tripId) || tripId <= 0)) return res.status(400).json({ error: "itineraryId must be a positive integer" });
    if (tripId !== null) {
      const trip = await prisma.itinerary.findFirst({ where: { id: tripId, tenantId: req.user.tenantId }, select: { id: true } });
      if (!trip) return res.status(404).json({ error: "Trip not found" });
    }

    const sourceType = String(expenseType || "OFFICE").toUpperCase();
    if (!["OFFICE", "TRIP"].includes(sourceType)) return res.status(400).json({ error: "expenseType must be OFFICE or TRIP" });
    const sourceSubBrand = sourceType === "TRIP" && subBrand ? String(subBrand).toLowerCase() : null;
    if (sourceType === "TRIP" && !sourceSubBrand) return res.status(400).json({ error: "subBrand is required for trip expenses" });
    if (sourceSubBrand && !["tmc", "rfu", "travelstall", "visasure"].includes(sourceSubBrand)) return res.status(400).json({ error: "Invalid subBrand" });

    const parsedQuoteId = quoteId == null || quoteId === "" ? null : parseInt(quoteId, 10);
    const parsedTmcTripId = tmcTripId == null || tmcTripId === "" ? null : parseInt(tmcTripId, 10);
    if (sourceSubBrand === "tmc") {
      if (!Number.isInteger(parsedTmcTripId) || parsedTmcTripId <= 0) return res.status(400).json({ error: "tmcTripId is required for TMC expenses" });
      const tmcTrip = await prisma.tmcTrip.findFirst({ where: { id: parsedTmcTripId, tenantId: req.user.tenantId }, select: { id: true } });
      if (!tmcTrip) return res.status(404).json({ error: "TMC trip not found" });
    } else if (sourceType === "TRIP") {
      if (!Number.isInteger(parsedQuoteId) || parsedQuoteId <= 0) return res.status(400).json({ error: "quoteId is required for this sub-brand" });
      const quote = await prisma.travelQuote.findFirst({ where: { id: parsedQuoteId, tenantId: req.user.tenantId, subBrand: sourceSubBrand }, select: { id: true } });
      if (!quote) return res.status(404).json({ error: "Quote not found for this sub-brand" });
    }

    let expenseNotes = notes || null;
    try {
      const parsedNotes = notes ? JSON.parse(notes) : {};
      if (isTravel) delete parsedNotes.payment;
      expenseNotes = JSON.stringify({ ...parsedNotes, expenseType: sourceType, subBrand: sourceSubBrand, quoteId: parsedQuoteId, tmcTripId: parsedTmcTripId });
    } catch {
      expenseNotes = JSON.stringify({ note: notes || null, expenseType: sourceType, subBrand: sourceSubBrand, quoteId: parsedQuoteId, tmcTripId: parsedTmcTripId });
    }

    let createdPayments = [];
    const createExpense = async tx => {
      const created = await tx.expense.create({
      data: {
        title,
        description: description || null,
        amount: isTravel ? parsedAmount : parseFloat(amount),
        ...(isTravel && { paidAmount: initialPayments.reduce((sum, row) => sum + cents(row.amount), 0) / 100 }),
        category: sourceType === "TRIP" ? "Trip Expenses" : (category || "General"),
        ...(isGeneric && { expenseType: genericExpenseType.name, status: req.user.role === "ADMIN" ? "Approved" : "Pending", ...(req.user.role === "ADMIN" && { approvedById: req.user.userId }) }),
        ...(isTravel && { status: req.user.role === "ADMIN" ? "Approved" : "Pending", ...(req.user.role === "ADMIN" && { approvedById: req.user.userId }) }),
        notes: expenseNotes,
        ...(isGeneric && { billingNumber: billingNumber || null, referenceNumber: referenceNumber || null, billDate: billDate ? new Date(billDate) : null, gstRate: gstRate === undefined || gstRate === "" ? null : Number(gstRate), includeGstInPdf: true }),
        ...(isTravel && gstRate !== undefined && gstRate !== "" && { gstRate: Number(gstRate) }),
        receiptUrl: receiptUrl || null,
        expenseDate: expenseDate ? new Date(expenseDate) : new Date(),
        userId: req.user.userId ? parseInt(req.user.userId) : null,
        contactId: contactId ? parseInt(contactId) : null,
        tenantId: req.user.tenantId,
      },
      include: { user: true, contact: true },
      });
      if (isTravel) for (const [index, payment] of initialPayments.entries()) {
        createdPayments.push(await tx.expensePayment.create({ data: { tenantId: req.user.tenantId, expenseId: created.id, ...payment, paidAt: created.expenseDate || new Date(), recordedById: req.user.userId, idempotencyKey: `initial-${created.id}-${index}` } }));
      }
      if (isTravel) {
        const costCentreCode = parsedTmcTripId ? `TMC-TRIP-${parsedTmcTripId}` : tripId ? `TRIP-${tripId}` : null;
        await enqueueTransaction({ prismaClient: tx, tenantId: req.user.tenantId, subBrand: sourceSubBrand, sourceType: sourceType === "TRIP" ? "TRIP_EXPENSE" : "OFFICE_EXPENSE", sourceId: created.id, reference: `EXP-${created.id}`, transactionType: "PURCHASE", partyName: created.title, amount: created.amount, voucherType: "PURCHASE", tripId: tripId || parsedTmcTripId, payload: { expenseId: created.id, title: created.title, category: created.category, amount: Number(created.amount), currency: created.currency || "INR", expenseDate: created.expenseDate, status: created.status, itineraryId: tripId, tmcTripId: parsedTmcTripId, quoteId: parsedQuoteId, costCentreCode, gstRate: created.gstRate } });
        for (const payment of createdPayments) await enqueueTransaction({ prismaClient: tx, tenantId: req.user.tenantId, subBrand: sourceSubBrand, sourceType: "EXPENSE_PAYMENT", sourceId: payment.id, reference: `EXP-${created.id}-PAY-${payment.id}`, transactionType: "PAYMENT", partyName: created.title, amount: payment.amount, voucherType: "PAYMENT", tripId: tripId || parsedTmcTripId, payload: { expenseId: created.id, category: created.category, paymentMode: payment.method, gstRate: created.gstRate, quoteId: parsedQuoteId, tmcTripId: parsedTmcTripId, costCentreCode } });
      }
      return created;
    };
    const expense = isTravel ? await prisma.$transaction(createExpense) : await createExpense(prisma);

    if (!isTravel) try {
      await enqueueTransaction({
        tenantId: req.user.tenantId,
        ...(isTravel && { subBrand: sourceSubBrand }),
        sourceType: sourceType === "TRIP" ? "TRIP_EXPENSE" : "OFFICE_EXPENSE",
        sourceId: expense.id,
        reference: `EXP-${expense.id}`,
        transactionType: isTravel ? "PURCHASE" : "PAYMENT",
        partyName: expense.title,
        amount: expense.amount,
        voucherType: isTravel ? "PURCHASE" : "PAYMENT",
        tripId: tripId || parsedTmcTripId,
        payload: {
          expenseId: expense.id,
          title: expense.title,
          category: expense.category,
          amount: Number(expense.amount || 0),
          currency: expense.currency || "INR",
          expenseDate: expense.expenseDate,
          status: expense.status,
          itineraryId: tripId,
          tmcTripId: parsedTmcTripId,
          quoteId: parsedQuoteId,
          costCentreCode: parsedTmcTripId ? `TMC-TRIP-${parsedTmcTripId}` : tripId ? `TRIP-${tripId}` : null,
          gstRate: expense.gstRate,
        },
      });
    } catch (queueError) {
      console.warn("[expenses.post] Tally queue preparation failed:", queueError.message);
    }

    if (!isTravel || expense.status === "Pending") {
      const submitterName = expense.user?.name || "Employee";
      eventBus.emitEvent("expense.created", {
        expenseId: expense.id,
        submitterId: expense.userId,
        submitterName,
        amount: expense.amount,
        title: expense.title
      }, req.user.tenantId);
    }

    res.status(201).json(isTravel ? summarize(expense) : expense);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "Failed to create Expense" });
  }
});

// PUT /api/expenses/:id — update expense
router.put("/:id", async (req, res) => {
  try {
    const id = parseInt(req.params.id);
    if (isNaN(id)) return res.status(400).json({ error: "Invalid expense ID" });

    const existing = await prisma.expense.findFirst({ where: { id, tenantId: req.user.tenantId } });
    if (!existing) return res.status(404).json({ error: "Expense not found" });

    const { title, amount, category, status, description, notes, expenseDate, contactId, receiptUrl, billingNumber, referenceNumber, billDate, gstRate, includeGstInPdf } = req.body;
    if (req.user.vertical === "travel" && ["Approved", "Reimbursed"].includes(existing.status) && Object.keys(req.body).some(key => key !== "status")) return res.status(403).json({ error: "Approved expense details are locked", code: "EXPENSE_LOCKED" });
    if (req.user.vertical === "travel" && status !== undefined && !(["ADMIN", "MANAGER"].includes(req.user.role) && existing.status === "Approved" && status === "Reimbursed")) return res.status(403).json({ error: "Use the approval workflow to change expense status", code: "FORBIDDEN" });
    if (req.user.vertical === "travel" && amount !== undefined && cents(amount) < cents(summarize(existing).paidAmount)) return res.status(400).json({ error: "Amount cannot be below paid amount", code: "INVALID_AMOUNT" });

    const data = {};
    if (title !== undefined) data.title = title;
    if (amount !== undefined) data.amount = parseFloat(amount);
    if (category !== undefined) data.category = category;
    if (status !== undefined) data.status = status;
    if (description !== undefined) data.description = description;
    if (notes !== undefined) data.notes = notes;
    if (receiptUrl !== undefined) data.receiptUrl = receiptUrl;
    if (expenseDate !== undefined) data.expenseDate = expenseDate ? new Date(expenseDate) : null;
    if (contactId !== undefined) data.contactId = contactId ? parseInt(contactId) : null;
    if (req.user.vertical === "generic") {
      if (billingNumber !== undefined) data.billingNumber = billingNumber ? String(billingNumber).trim() : null;
      if (referenceNumber !== undefined) data.referenceNumber = referenceNumber ? String(referenceNumber).trim() : null;
      if (billDate !== undefined) data.billDate = billDate ? new Date(billDate) : null;
      if (gstRate !== undefined) data.gstRate = gstRate === "" || gstRate === null ? null : Number(gstRate);
      if (includeGstInPdf !== undefined) data.includeGstInPdf = includeGstInPdf === true;
    }

    const expense = await prisma.expense.update({
      where: { id: existing.id },
      data,
      include: { user: true, contact: true },
    });

    try {
      if (req.user.vertical !== "travel") await enqueueTransaction({
        tenantId: req.user.tenantId,
        sourceType: "OFFICE_EXPENSE",
        sourceId: expense.id,
        reference: `EXP-${expense.id}`,
        transactionType: "PAYMENT",
        partyName: expense.title,
        amount: expense.amount,
        voucherType: "PAYMENT",
        payload: { expenseId: expense.id, title: expense.title, category: expense.category, amount: Number(expense.amount || 0), currency: expense.currency || "INR", expenseDate: expense.expenseDate, status: expense.status, updatedAt: expense.updatedAt },
      });
      if (String(expense.status).toLowerCase() === "cancelled" && prisma.travelTallySyncQueue) {
        await prisma.travelTallySyncQueue.updateMany({ where: { tenantId: req.user.tenantId, sourceType: "OFFICE_EXPENSE", sourceId: expense.id }, data: { status: "CANCELLED", lastError: "Source expense was cancelled" } });
      }
    } catch (queueError) {
      console.warn("[expenses.put] Tally queue refresh failed:", queueError.message);
    }

    res.json(expense);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "Failed to update Expense" });
  }
});

// DELETE /api/expenses/:id — delete expense
router.delete("/:id", async (req, res) => {
  try {
    const id = parseInt(req.params.id);
    if (isNaN(id)) return res.status(400).json({ error: "Invalid expense ID" });

    const existing = await prisma.expense.findFirst({ where: { id, tenantId: req.user.tenantId } });
    if (!existing) return res.status(404).json({ error: "Expense not found" });
    if (req.user.vertical === "travel" && (existing.status === "Approved" || existing.status === "Reimbursed" || summarize(existing).paidAmount > 0)) return res.status(403).json({ error: "Approved or paid expenses cannot be deleted", code: "EXPENSE_LOCKED" });

    const deletedExpense = await prisma.expense.delete({ where: { id: existing.id } });
    if (req.user.vertical === "generic") {
      await writeAudit("Expense", "DELETE", deletedExpense.id, req.user.userId, req.user.tenantId, {
        title: deletedExpense.title,
        amount: deletedExpense.amount,
        category: deletedExpense.category,
        status: deletedExpense.status,
        currency: deletedExpense.currency,
      });
    }
    res.status(204).end(); // #550: DELETE → 204 No Content
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "Failed to delete Expense" });
  }
});

// PATCH /api/expenses/:id/submit — submit expense for approval
router.patch("/:id/submit", verifyToken, async (req, res) => {
  try {
    const id = parseInt(req.params.id);
    if (isNaN(id)) return res.status(400).json({ error: "Invalid expense ID" });

    const expense = await prisma.expense.findFirst({
      where: { id, tenantId: req.user.tenantId }
    });

    if (!expense || expense.tenantId !== req.user.tenantId) {
      return res.status(404).json({ error: "Expense not found" });
    }

    const updated = await prisma.expense.update({
      where: { id },
      data: { status: "Pending" }
    });

    // Emit event for notification engine
    const submitter = await prisma.user.findUnique({
      where: { id: updated.userId },
      select: { name: true }
    });
    eventBus.emitEvent("expense.submitted", {
      expenseId: updated.id,
      submitterId: updated.userId,
      submitterName: submitter?.name || "Employee",
      title: updated.title,
      amount: updated.amount
    }, req.user.tenantId);

    res.json(updated);
  } catch (err) {
    console.error('[expenses.patch/submit]', err.message);
    res.status(500).json({ error: "Failed to submit Expense", details: err.message });
  }
});

// PATCH /api/expenses/:id/approve — admin approves expense
router.patch("/:id/approve", verifyToken, expenseDecisionGate, async (req, res) => {
  try {
    const id = parseInt(req.params.id);
    if (isNaN(id)) return res.status(400).json({ error: "Invalid expense ID" });

    const expense = await prisma.expense.findFirst({
      where: { id, tenantId: req.user.tenantId }
    });

    if (!expense) {
      return res.status(404).json({ error: "Expense not found" });
    }

    const updated = await prisma.expense.update({
      where: { id },
      data: {
        status: "Approved",
        approvedById: req.user.userId
      }
    });

    // Emit event for notification engine
    eventBus.emitEvent("expense.approved", {
      expenseId: updated.id,
      submitterId: updated.userId,
      title: updated.title,
      amount: updated.amount,
      approverName: req.user.name || "Admin"
    }, req.user.tenantId);

    res.json(updated);
  } catch (err) {
    console.error('[expenses.patch/approve]', err.message);
    res.status(500).json({ error: "Failed to approve Expense", details: err.message });
  }
});

// PATCH /api/expenses/:id/reject — admin rejects expense
router.patch("/:id/reject", verifyToken, expenseDecisionGate, async (req, res) => {
  try {
    const id = parseInt(req.params.id);
    if (isNaN(id)) return res.status(400).json({ error: "Invalid expense ID" });

    const { reason } = req.body;

    const expense = await prisma.expense.findFirst({
      where: { id, tenantId: req.user.tenantId }
    });

    if (!expense) {
      return res.status(404).json({ error: "Expense not found" });
    }

    const updated = await prisma.expense.update({
      where: { id },
      data: {
        status: "Rejected",
        approvedById: req.user.userId,
        notes: reason ? `${expense.notes || ""}\nRejection reason: ${reason}` : expense.notes
      }
    });

    // Emit event for notification engine
    eventBus.emitEvent("expense.rejected", {
      expenseId: updated.id,
      submitterId: updated.userId,
      title: updated.title,
      amount: updated.amount,
      rejectionReason: reason || "No reason provided"
    }, req.user.tenantId);

    res.json(updated);
  } catch (err) {
    console.error('[expenses.patch/reject]', err.message);
    res.status(500).json({ error: "Failed to reject Expense", details: err.message });
  }
});

module.exports = router;
