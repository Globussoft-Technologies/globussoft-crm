"use strict";

const express = require("express");
const multer = require("multer");
const prisma = require("../lib/prisma");
const { verifyToken } = require("../middleware/auth");
const { verifyWellnessRole } = require("../middleware/wellnessRole");
const { writeAudit } = require("../lib/audit");
const { queryAudience } = require("../lib/wellnessCampaignAudience");
const { createCampaign, summary, statuses } = require("../lib/wellnessWhatsAppCampaign");

const router = express.Router();
const pageSize = 50;
const access = (action) => verifyWellnessRole(["admin", "manager"], {
  anyOfPermissions: [{ module: "marketing", action }],
  permissionsAuthoritative: true,
});
function offset(query) {
  const page = Number(query.page || 1);
  return Number.isSafeInteger(page) && page > 0 ? (Math.min(page, 1000000) - 1) * pageSize : 0;
}
function handle(fn) {
  return async (req, res) => {
    try { await fn(req, res); }
    catch (err) {
      if (err.publicCode) return res.status(err.status).json({ error: err.message, code: err.publicCode });
      console.error("[wellness campaigns]", err.code || err.name);
      res.status(500).json({ error: "Unable to load or save the campaign. Please retry.", code: "CAMPAIGN_ERROR" });
    }
  };
}
router.use(verifyToken);
router.get("/audience", access("write"), handle(async (req, res) => {
  const query = req.query;
  for (const key of ["q", "tag", "from", "to", "staff", "page"]) {
    if (query[key] !== undefined && typeof query[key] !== "string") {
      return res.status(400).json({ error: "Invalid audience filter: " + key, code: "INVALID_AUDIENCE_FILTER" });
    }
  }
  const allowed = {
    group: ["all", "new", "wallet", "cashback", "membership", "package", "bookings", "visited", "notVisited", "neverVisited", "staff", "birthday", "anniversary"],
    sort: ["name", "email", "joined", "lastVisit", "birthday", "anniversary", "cashback", "wallet", "averageBill", "lastBill", "visits", "totalSales"],
    direction: ["asc", "desc"], gender: ["male", "female", "other"], all: ["0", "1"],
  };
  for (const [key, choices] of Object.entries(allowed)) {
    if (query[key] && !choices.includes(query[key])) {
      return res.status(400).json({ error: "Invalid audience filter: " + key, code: "INVALID_AUDIENCE_FILTER" });
    }
  }
  for (const value of [query.from, query.to].filter(Boolean)) {
    const date = new Date(value);
    if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value) || !Number.isFinite(+date) || date.toISOString().slice(0, 10) !== value) {
      return res.status(400).json({ error: "Choose a valid date.", code: "INVALID_AUDIENCE_FILTER" });
    }
  }
  if (query.from && query.to && query.from > query.to) {
    return res.status(400).json({ error: "End date must be on or after the start date.", code: "INVALID_AUDIENCE_FILTER" });
  }
  if ((query.staff || query.group === "staff") && !(Number.isSafeInteger(Number(query.staff)) && Number(query.staff) > 0)) {
    return res.status(400).json({ error: "Choose a staff member.", code: "INVALID_AUDIENCE_FILTER" });
  }
  const { rows, filterOptions } = await queryAudience(req.user.tenantId, query);
  const bulk = query.all === "1";
  if (bulk && rows.length > 1000) {
    return res.status(400).json({ error: "Narrow your filters to select up to 1,000 recipients.", code: "AUDIENCE_LIMIT" });
  }
  const start = bulk ? 0 : offset(query);
  const limit = bulk ? 1000 : pageSize;
  await writeAudit("WellnessCampaignAudience", "READ", null, req.user.userId, req.user.tenantId, { count: rows.length });
  res.json({ total: rows.length, pageSize: limit, filterOptions, items: rows.slice(start, start + limit).map(({ phone, name, sources }) => ({ phone, name, sources })) });
}));

const upload = multer({ storage: multer.memoryStorage(), limits: { files: 1, fields: 1, fieldSize: 128 * 1024, fileSize: 16 * 1024 * 1024 } }).single("file");
router.post("/campaigns", access("write"), (req, res, next) => upload(req, res, err => {
  if (err) return res.status(400).json({ code: "INVALID_ATTACHMENT", error: "Invalid campaign upload. The file size limit is 16 MB." });
  next();
}), handle(async (req, res) => {
  let input = req.body;
  if (req.is("multipart/form-data")) {
    try { input = JSON.parse(req.body.campaign); } catch { input = null; }
    if (!input || typeof input !== "object") return res.status(400).json({ code: "INVALID_CAMPAIGN", error: "Missing campaign details." });
  }
  const row = await createCampaign(req.user.tenantId, req.user.userId, input, req.file);
  res.status(201).json(row);
}));

function deliveryGroups(where) {
  return prisma.whatsAppMessage.groupBy({ by: ["wellnessCampaignId", "status"], where, _count: { _all: true } });
}
router.get("/campaigns", access("read"), handle(async (req, res) => {
  const tenantId = req.user.tenantId;
  const [rows, groups] = await Promise.all([
    prisma.wellnessWhatsAppCampaign.findMany({ where: { tenantId }, orderBy: { id: "desc" } }),
    deliveryGroups({ tenantId, wellnessCampaignId: { not: null } }),
  ]);
  const byId = new Map();
  for (const group of groups) {
    if (!byId.has(group.wellnessCampaignId)) byId.set(group.wellnessCampaignId, []);
    byId.get(group.wellnessCampaignId).push(group);
  }
  res.json({ items: rows.map(row => summary(row, byId.get(row.id) || [])) });
}));
router.get("/campaigns/:id", access("read"), handle(async (req, res) => {
  const tenantId = req.user.tenantId;
  const id = Number(req.params.id);
  const row = Number.isSafeInteger(id) && await prisma.wellnessWhatsAppCampaign.findFirst({ where: { id, tenantId } });
  if (!row) return res.status(404).json({ error: "Campaign not found.", code: "NOT_FOUND" });
  const scope = { tenantId, wellnessCampaignId: id };
  const where = { ...scope };
  if (req.query.status && req.query.status !== "all") {
    if (!Object.hasOwn(statuses, req.query.status)) return res.status(400).json({ error: "Unknown delivery status.", code: "INVALID_STATUS" });
    where.status = { in: statuses[req.query.status] };
  }
  const search = String(req.query.q || "").trim();
  if (search) {
    const digits = search.replace(/\D/g, "");
    where.OR = [{ campaignRecipientName: { contains: search } }, { body: { contains: search } }];
    if (digits && /^[+\d\s().-]+$/.test(search)) where.OR.push({ to: { contains: digits } });
  }
  const [groups, total, messages] = await Promise.all([
    deliveryGroups(scope), prisma.whatsAppMessage.count({ where }),
    prisma.whatsAppMessage.findMany({ where, skip: offset(req.query), take: pageSize, orderBy: { id: "asc" },
      select: { id: true, campaignRecipientName: true, to: true, body: true, status: true, errorMessage: true } }),
  ]);
  await writeAudit("WellnessWhatsAppCampaign", "READ", id, req.user.userId, tenantId, { count: messages.length });
  res.json({ campaign: summary(row, groups), total, pageSize,
    items: messages.map(({ campaignRecipientName, to, ...message }) => ({ ...message, name: campaignRecipientName, phone: "+" + to })) });
}));

module.exports = router;
