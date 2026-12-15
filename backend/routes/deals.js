const express = require("express");
const prisma = require("../lib/prisma");
const { verifyToken, verifyRole } = require("../middleware/auth");
const { writeAudit } = require("../lib/audit");
const { formatMoney } = require("../utils/formatMoney");
// #464: field-level permission enforcement. The fieldFilter middleware
// existed since v3.x but was never wired into any route — rules saved via
// the FieldPermissions UI had zero effect on read/write payloads. The
// helpers below strip fields the caller's role isn't permitted to read or
// write, based on rows in the FieldPermission table (per-tenant, per-role).
// Default (no rule in DB) is full access.
const { filterReadFields, filterWriteFields } = require("../middleware/fieldFilter");
const { canonicaliseChannel, CHANNEL_ALIASES } = require("../lib/intakePayloadValidators");
const { getSubBrandAccessSet } = require("../middleware/travelGuards");
const { DEFAULTS, KEYS } = require("../lib/tenantSettings");

const router = express.Router();

// Never load authentication or recovery fields into deal responses.
const dealUserSelect = { id: true, name: true, email: true };
const dealRelations = {
  contact: { include: { assignedTo: { select: dealUserSelect } } },
  owner: { select: dealUserSelect },
};

/**
 * Derive the canonical lead-capture channel from a Contact.source string.
 * Travel inbound leads store source as "inbound:<channel>" (e.g.
 * "inbound:webform" / "inbound:metaads"). Canonical renames map the legacy
 * alias to the PRD-aligned name (web_form / meta_ad). Non-inbound sources
 * (Organic, marketplace:..., etc.) return null so the UI can fall back to
 * "manual".
 */
function channelFromContactSource(source) {
  if (!source || typeof source !== "string") return null;
  // Landing-page registration / brochure-request leads are posted through the
  // web_form intake surface but carry a custom attribution source tag (e.g.
  // "tmc_registration", "brochure_request"). They should roll up under Web.
  if (source === "tmc_registration" || source === "brochure_request") return "web_form";
  if (!source.startsWith("inbound:")) return null;
  return canonicaliseChannel(source.slice("inbound:".length));
}

function addDealSearch(where, rawSearch) {
  const search = String(rawSearch || '').trim().slice(0, 200);
  if (!search) return where;
  const clause = {
    OR: [
      { title: { contains: search } },
      { company: { contains: search } },
      { contact: { is: { name: { contains: search } } } },
      { owner: { is: { name: { contains: search } } } },
    ],
  };
  where.AND = [...(Array.isArray(where.AND) ? where.AND : []), clause];
  return where;
}

function genericDealDisplayName(deal) {
  const title = String(deal?.title || '').trim();
  const relatedNames = [deal?.contactName, deal?.contact?.name]
    .filter(Boolean)
    .map((value) => String(value).trim().toLowerCase());
  const isLegacyPlaceholder = title.toLowerCase().endsWith(' deal')
    && relatedNames.includes(title.slice(0, -5).trim().toLowerCase());
  if (title && !isLegacyPlaceholder) return title;
  const type = String(deal?.dealType || 'Deal').replace(/\s+/g, '');
  return `${type}-${deal?.id ?? ''}`;
}

function canonicalDealStage(stage) {
  const value = String(stage || '').toLowerCase().trim().replace(/[_\s]+/g, '-');
  if (value === 'won' || value === 'closed-won') return 'closed-won';
  if (value === 'lost' || value === 'closed-lost') return 'closed-lost';
  if (value === 'proposal' || value === 'proposal-sent') return 'proposal-sent';
  if (value === 'lead' || value === 'new') return 'new-lead';
  return value;
}

router.use(verifyToken);

// #188: short-circuit non-numeric :id so requests like GET /api/deals/funnel
// return 400 cleanly instead of crashing the by-id handler with a 500.
// Until literal analytics routes (/funnel, /leaderboard, etc.) are
// implemented, treating them as "bad id" is the correct disposition.
router.param("id", (req, res, next, id) => {
  const n = parseInt(id, 10);
  if (Number.isNaN(n) || n < 1) {
    return res.status(400).json({ error: "id must be a positive integer", code: "INVALID_ID" });
  }
  next();
});

// ─── Helper: audit log (delegates to shared lib/audit.js — issue #179) ──
async function audit(action, entityId, userId, tenantId, details) {
  return writeAudit("Deal", action, entityId, userId, tenantId, details);
}

async function legacyDealTypeName(tenantId) {
  const setting = await prisma.tenantSetting.findUnique({
    where: { tenantId_key: { tenantId, key: KEYS.GENERIC_DEAL_TYPES } },
    select: { value: true },
  });
  let types;
  try { types = JSON.parse(setting?.value || DEFAULTS[KEYS.GENERIC_DEAL_TYPES]); }
  catch (_error) { types = JSON.parse(DEFAULTS[KEYS.GENERIC_DEAL_TYPES]); }
  const list = Array.isArray(types) ? types : [];
  return (list.find((type) => type.id === 'new-business') || list.find((type) => type.isDefault) || list[0])?.name || 'New Business';
}

async function addDealTypeFilter(where, tenantId, dealType) {
  const selected = String(dealType);
  if (selected === await legacyDealTypeName(tenantId)) {
    where.AND = [...(where.AND || []), { OR: [{ dealType: selected }, { dealType: null }] }];
  } else {
    where.dealType = selected;
  }
}

async function addDisplayAmounts(rows, tenantId, targetCurrency) {
  const target = String(targetCurrency || '').toUpperCase();
  if (!target || !Array.isArray(rows) || !rows.length) return rows;
  const configured = await prisma.currency.findMany({
    where: { tenantId },
    select: { code: true, exchangeRate: true },
  });
  const rates = Object.fromEntries(configured.map((currency) => [String(currency.code).toUpperCase(), Number(currency.exchangeRate)]));
  const targetRate = rates[target];
  return rows.map((row) => {
    if (row.amount == null) return row;
    const source = String(row.currency || target).toUpperCase();
    const sourceRate = rates[source];
    const amount = Number(row.amount);
    const canConvert = Number.isFinite(amount) && Number.isFinite(sourceRate) && sourceRate > 0 && Number.isFinite(targetRate) && targetRate > 0;
    return {
      ...row,
      displayAmount: canConvert ? amount * targetRate / sourceRate : row.amount,
      displayCurrency: canConvert ? target : source,
    };
  });
}

// ─── GET / — list deals with filters ─────────────────────────────────
// #167: soft-deleted deals are hidden by default. Pass ?includeDeleted=true
// for admin/audit views. The /stats endpoint and aggregations are NOT yet
// filtered (see follow-up note at end of file).
router.get("/", async (req, res) => {
  try {
    const { stage, ownerId, pipelineId, dealType, dealKind, contactId, minAmount, maxAmount, subBrand, from, to, channel, search } = req.query;
    let where = { tenantId: req.user.tenantId };

    if (stage) where.stage = stage;
    if (ownerId) where.ownerId = parseInt(ownerId);
    if (pipelineId) where.pipelineId = parseInt(pipelineId);
    if (dealType) {
      await addDealTypeFilter(where, req.user.tenantId, dealType);
      // Generic CRM deal types filter by dealType only. The board must render
      // legacy and custom stages as well; an inferred stage restriction can
      // make a valid deal disappear from the Deals page while it remains
      // visible in Reports. An explicit `stage` query above remains honored.
    }
    if (dealKind) where.dealKind = String(dealKind);
    if (contactId) where.contactId = parseInt(contactId);
    if (minAmount !== undefined || maxAmount !== undefined) {
      const parsedMin = minAmount === undefined || minAmount === '' ? null : Number(minAmount);
      const parsedMax = maxAmount === undefined || maxAmount === '' ? null : Number(maxAmount);
      if ((parsedMin !== null && !Number.isFinite(parsedMin)) || (parsedMax !== null && !Number.isFinite(parsedMax)) || (parsedMin !== null && parsedMin < 0) || (parsedMax !== null && parsedMax < 0) || (parsedMin !== null && parsedMax !== null && parsedMin > parsedMax)) {
        return res.status(400).json({ error: "Invalid amount range", code: "INVALID_AMOUNT_RANGE" });
      }
      where.amount = {
        ...(parsedMin !== null ? { gte: parsedMin } : {}),
        ...(parsedMax !== null ? { lte: parsedMax } : {}),
      };
    }
    // Travel-vertical filter (v3.9.0 added Deal.subBrand). Tolerant of
    // missing column on legacy tenants — Prisma matches by exact value.
    if (subBrand) where.subBrand = String(subBrand);
    // Travel-lead source filter (PRD_TRAVEL_MULTICHANNEL_LEADS FR-3.6.2).
    // Channel is stored on the linked Contact as "inbound:<channel>". Match
    // both canonical and legacy aliases (webform↔web_form, metaads↔meta_ad).
    // "manual" matches deals whose contact has no inbound source.
    if (channel) {
      const canonical = canonicaliseChannel(channel);
      if (canonical) {
        if (canonical === "manual") {
          where.OR = [
            { contact: { is: null } },
            { contact: { source: null } },
            { contact: { source: { not: { startsWith: "inbound:" } } } },
            { contact: { source: "inbound:manual" } },
          ];
        } else {
          const prefixes = [`inbound:${canonical}`];
          const legacyAlias = Object.keys(CHANNEL_ALIASES).find((k) => CHANNEL_ALIASES[k] === canonical);
          if (legacyAlias) prefixes.push(`inbound:${legacyAlias}`);
          where.contact = { source: { in: prefixes } };
        }
      }
    }
    if (from || to) {
      where.createdAt = {};
      if (from) where.createdAt.gte = new Date(from);
      if (to) where.createdAt.lte = new Date(to);
    }
    if (req.query.includeDeleted !== "true") where.deletedAt = null;
    const tenant = await prisma.tenant.findUnique({
      where: { id: req.user.tenantId },
      select: { vertical: true, defaultCurrency: true },
    });
    if (tenant?.vertical === "generic" && search) {
      const normalizedSearch = String(search).toLowerCase().replace(/\s+/g, "");
      const generatedNameMatch = normalizedSearch.match(/^([a-z0-9]+)-(\d+)$/);
      const nameClauses = [
        { title: { contains: search } },
        { dealType: { contains: search } },
        { contact: { is: { name: { contains: search } } } },
      ];
      if (/^\d+$/.test(search)) nameClauses.push({ id: Number(search) });
      if (generatedNameMatch) {
        nameClauses.push({ id: Number(generatedNameMatch[2]) });
      }
      where.AND = [...(Array.isArray(where.AND) ? where.AND : []), { OR: nameClauses }];
    } else if (tenant?.vertical !== "generic") {
      addDealSearch(where, search);
    }

    // Travel vertical: check subBrandAccess first to determine filtering behavior
    const allowed = await getSubBrandAccessSet(req.user.userId);
    const isTravelUser = allowed instanceof Set && allowed.size > 0;

    // #588: USER role sees only their own deals; ADMIN/MANAGER see full
    // tenant. An explicit ?ownerId= from a USER is overridden by their own
    // userId — a sales rep cannot probe a colleague's pipeline by URL.
    // EXCEPTION: Travel vertical users see ALL unassigned leads in their
    // sub-brands (not just their assigned deals).
    if (req.user.role === "USER" && !isTravelUser) {
      where.ownerId = req.user.userId;
    } else if (req.user.role === "USER" && isTravelUser) {
      // Travel user: show their assigned deals + all unassigned deals
      where.OR = [
        { ownerId: req.user.userId },
        { ownerId: null }
      ];
    }

    // Travel vertical: filter by subBrandAccess if user is restricted to
    // specific sub-brands. Also include NULL subBrand (legacy deals).
    if (isTravelUser) {
      // Use OR to match either: subBrand in allowed list OR subBrand is null
      const basedWhere = { ...where };
      where = {
        AND: [
          basedWhere,
          {
            OR: [
              { subBrand: { in: [...allowed] } },
              { subBrand: null }
            ]
          }
        ]
      };
    }

    // #172: pagination support via limit / offset / page (sensible defaults +
    // a hard cap). `page` is 1-based; when both `page` and `offset` are
    // sent, the explicit `offset` wins. When `page` is present the response
    // is a { data, total, page, limit, offset, totalPages } envelope;
    // otherwise the legacy plain array (keeps existing consumers).
    const limit = Math.max(1, Math.min(parseInt(req.query.limit) || 100, 500));
    const paginated = req.query.page !== undefined;
    const page = Math.max(1, parseInt(req.query.page) || 1);
    const offset = req.query.offset !== undefined
      ? Math.max(0, parseInt(req.query.offset) || 0)
      : (paginated ? (page - 1) * limit : Math.max(0, parseInt(req.query.offset) || 0));
    // #920 slice 2 — PII reduction via opt-in slim shape. Mirrors the
    // contacts.js pattern shipped in slice 1 (f7790241). When the caller
    // passes ?fields=summary the response drops the heavy nested includes
    // (contact + owner) AND the heavy/sensitive flat columns (currency,
    // probability, expectedClose, lostReason, winLossReasonId, diagnosticId,
    // subBrand, deletedAt) by switching to an explicit Prisma `select`.
    // ADDITIVE — when ?fields is absent or any other value, the existing
    // full-shape `include` is preserved so no existing consumer (Pipeline,
    // DealModal, Dashboard, CommandPalette, etc.) needs to change.
    // filterReadFields() still applies on the slim shape (no-op for fields
    // not present) so the #464 field-permission layer keeps composing.
    const isSummary = req.query.fields === "summary";
    const findManyArgs = {
      where, take: limit, skip: offset,
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    };
    if (isSummary) {
      findManyArgs.select = {
        id: true,
        title: true,
        amount: true,
        stage: true,
        ownerId: true,
        contactId: true,
        tenantId: true,
        createdAt: true,
      };
    } else {
      findManyArgs.include = dealRelations;
    }
    const deals = await prisma.deal.findMany(findManyArgs);
    // #464: strip fields the caller's role can't read (e.g. amount hidden
    // for USER if FieldPermission rule says canRead=false on Deal.amount).
    const filtered = await filterReadFields(deals, req.user.role, "Deal", req.user.tenantId);
    // Travel leads page renders per-channel chips from each deal's channel.
    // Deal rows don't store channel directly; derive it from the linked
    // Contact's source so the UI chip counts + filter state stay in sync.
    const enriched = filtered.map((d) => ({
      ...d,
      ...(tenant?.vertical === "generic" ? { displayName: genericDealDisplayName(d) } : {}),
      channel: channelFromContactSource(d.contact?.source) || null,
    }));
    const displayCurrency = String(req.query.currency || tenant?.defaultCurrency || 'USD').toUpperCase();
    const displayEnriched = (await addDisplayAmounts(enriched, req.user.tenantId, displayCurrency)).map((row) => ({
      ...row,
      originalAmount: row.amount,
      originalCurrency: row.currency,
      amount: row.displayAmount ?? row.amount,
      currency: row.displayCurrency ?? row.currency,
    }));
    if (!paginated) return res.json(displayEnriched);
    const total = await prisma.deal.count({ where });
    const effPage = req.query.offset !== undefined ? Math.floor(offset / limit) + 1 : page;
    return res.json({
      data: displayEnriched,
      total,
      page: effPage,
      limit,
      offset,
      totalPages: Math.max(Math.ceil(total / limit), 1),
    });
  } catch (error) {
    console.error("[deals] list error:", error.message);
    res.status(500).json({ error: "Failed to fetch deals" });
  }
});

// ─── GET /stats — pipeline statistics ────────────────────────────────
// #567: Dashboard.jsx KPIs were computing Closed Revenue / Expected Revenue /
// Total Deals client-side by reducing over `/api/deals?limit=100`. On large
// tenants (5,381 deals on demo, 375 won, $5B aggregate) the newest-100
// window contained only 1 won deal → "Closed Revenue $0" permanently. The
// frontend now reads these aggregates from /stats. Added: wonCount, wonValue,
// lostCount, lostValue, expectedValue (probability-weighted pipeline). Soft-
// deleted rows excluded (dashboard never shows them). Existing fields
// (totalDeals, totalValue, avgDealSize, winRate, byStage, closedThisMonth)
// preserved — additive change, doesn't break existing /stats consumers.
//
// #588: USER role gets own-deal scope (ownerId = req.user.userId);
// ADMIN/MANAGER continue to see full-tenant aggregates because they manage
// the org. Pre-fix, a sales rep saw the same $1.55M closed / 551 deals as
// the Admin — information disclosure that mirrored the wellness-tenant gap
// in #207. Mirrors the per-rep filter pattern already documented in the
// list endpoint's `?ownerId=` query support.
router.get("/stats", async (req, res) => {
  try {
    const tid = req.user.tenantId;
    const tenant = await prisma.tenant.findUnique({
      where: { id: tid },
      select: { vertical: true, defaultCurrency: true },
    });
    let where = { tenantId: tid, deletedAt: null };
    if (req.query.stage) where.stage = String(req.query.stage);
    if (req.query.pipelineId) where.pipelineId = parseInt(req.query.pipelineId);
    if (req.query.dealType) {
      await addDealTypeFilter(where, tid, req.query.dealType);
    }
    if (req.query.ownerId) where.ownerId = parseInt(req.query.ownerId);
    if (req.query.contactId) where.contactId = parseInt(req.query.contactId);
    if (req.query.minAmount !== undefined || req.query.maxAmount !== undefined) {
      const parsedMin = req.query.minAmount === undefined || req.query.minAmount === '' ? null : Number(req.query.minAmount);
      const parsedMax = req.query.maxAmount === undefined || req.query.maxAmount === '' ? null : Number(req.query.maxAmount);
      if ((parsedMin !== null && !Number.isFinite(parsedMin)) || (parsedMax !== null && !Number.isFinite(parsedMax)) || (parsedMin !== null && parsedMin < 0) || (parsedMax !== null && parsedMax < 0) || (parsedMin !== null && parsedMax !== null && parsedMin > parsedMax)) {
        return res.status(400).json({ error: "Invalid amount range", code: "INVALID_AMOUNT_RANGE" });
      }
      where.amount = {
        ...(parsedMin !== null ? { gte: parsedMin } : {}),
        ...(parsedMax !== null ? { lte: parsedMax } : {}),
      };
    }
    if (req.query.subBrand) where.subBrand = String(req.query.subBrand);
    if (req.query.from || req.query.to) {
      where.createdAt = {};
      if (req.query.from) where.createdAt.gte = new Date(req.query.from);
      if (req.query.to) where.createdAt.lte = new Date(req.query.to);
    }
    if (tenant?.vertical === "generic" && req.query.search) {
      const search = String(req.query.search).trim().slice(0, 200);
      const normalizedSearch = search.toLowerCase().replace(/\s+/g, "");
      const generatedNameMatch = normalizedSearch.match(/^([a-z0-9]+)-(\d+)$/);
      const nameClauses = [
        { title: { contains: search } },
        { dealType: { contains: search } },
        { contact: { is: { name: { contains: search } } } },
      ];
      if (/^\d+$/.test(search)) nameClauses.push({ id: Number(search) });
      if (generatedNameMatch) nameClauses.push({ id: Number(generatedNameMatch[2]) });
      where.AND = [...(Array.isArray(where.AND) ? where.AND : []), { OR: nameClauses }];
    } else {
      addDealSearch(where, req.query.search);
    }
    if (req.user.role === "USER") where.ownerId = req.user.userId;

    const allowed = await getSubBrandAccessSet(req.user.userId);
    if (allowed instanceof Set && allowed.size > 0) {
      where = {
        AND: [
          where,
          { OR: [{ subBrand: { in: [...allowed] } }, { subBrand: null }] },
        ],
      };
    }
    const deals = await prisma.deal.findMany({
      where,
      ...(tenant?.vertical === "generic"
        ? { include: { contact: { select: { name: true, assignedTo: { select: dealUserSelect } } }, owner: { select: dealUserSelect } } }
        : {}),
    });
    const reportingCurrency = String(req.query.currency || tenant?.defaultCurrency || 'USD').toUpperCase();
    const configuredCurrencies = await prisma.currency.findMany({ where: { tenantId: tid }, select: { code: true, exchangeRate: true } });
    const rates = Object.fromEntries(configuredCurrencies.map((currency) => [String(currency.code).toUpperCase(), Number(currency.exchangeRate)]));
    const targetRate = rates[reportingCurrency];
    const convertedAmount = (deal) => {
      const amount = Number(deal.amount || 0);
      const source = String(deal.currency || reportingCurrency).toUpperCase();
      const sourceRate = rates[source];
      if (source === reportingCurrency && !sourceRate) return amount;
      if (!Number.isFinite(sourceRate) || sourceRate <= 0 || !Number.isFinite(targetRate) || targetRate <= 0) return null;
      return amount * targetRate / sourceRate;
    };
    const missingRateCount = deals.filter((deal) => convertedAmount(deal) === null).length;
    const sumAmounts = (rows) => rows.some((deal) => convertedAmount(deal) === null)
      ? null : rows.reduce((sum, deal) => sum + convertedAmount(deal), 0);

    const totalDeals = deals.length;
    const totalValue = sumAmounts(deals);
    const avgDealSize = totalValue === null ? null : (totalDeals ? totalValue / totalDeals : 0);

    const wonDeals = deals.filter((d) => canonicalDealStage(d.stage) === "closed-won");
    const lostDeals = deals.filter((d) => canonicalDealStage(d.stage) === "closed-lost");
    const won = wonDeals.length;
    const lost = lostDeals.length;
    const closed = won + lost;
    const winRate = closed ? Math.round((won / closed) * 100) : 0;

    const wonCount = won;
    const wonValue = sumAmounts(wonDeals);
    const lostCount = lost;
    const lostValue = sumAmounts(lostDeals);

    // Forecast only open deals. Each deal's saved probability takes priority;
    // stage defaults cover older deals without a probability value.
    const defaultProbability = { 'new-lead': 10, contacted: 30, 'proposal-sent': 70, negotiation: 80 };
    const openDealExpectedValue = (deal) => {
      const stage = canonicalDealStage(deal.stage);
      if (stage === 'closed-won' || stage === 'closed-lost') return 0;
      const savedProbability = deal.probability === null || deal.probability === undefined || deal.probability === ''
        ? NaN : Number(deal.probability);
      const probability = Number.isFinite(savedProbability) && savedProbability >= 0 && savedProbability <= 100
        ? savedProbability : (defaultProbability[stage] ?? 50);
      const amount = convertedAmount(deal);
      return amount === null ? null : amount * probability / 100;
    };
    const openDeals = deals.filter((deal) => !['closed-won', 'closed-lost'].includes(canonicalDealStage(deal.stage)));
    const expectedValue = openDeals.some((deal) => openDealExpectedValue(deal) === null)
      ? null : openDeals.reduce((sum, deal) => sum + openDealExpectedValue(deal), 0);

    // Group by stage
    const stageMap = {};
    deals.forEach((d) => {
      const stageKey = canonicalDealStage(d.stage);
      if (!stageMap[stageKey]) stageMap[stageKey] = { stage: stageKey, count: 0, value: 0, expectedValue: 0 };
      stageMap[stageKey].count++;
      const value = convertedAmount(d);
      const expected = openDealExpectedValue(d);
      stageMap[stageKey].value = value === null || stageMap[stageKey].value === null ? null : stageMap[stageKey].value + value;
      stageMap[stageKey].expectedValue = expected === null ? null : (stageMap[stageKey].expectedValue === null ? null : stageMap[stageKey].expectedValue + expected);
    });
    const byStage = Object.values(stageMap);

    const byOwner = tenant?.vertical === "generic" ? (() => {
      const ownerMap = new Map();
      for (const deal of deals) {
        // Match the Deals list's displayed salesperson: prefer the linked
        // contact assignee, then fall back to the deal's direct owner.
        const salesPerson = deal.contact?.assignedTo || deal.owner;
        const ownerId = salesPerson?.id ?? null;
        const key = ownerId === null ? 'unassigned' : String(ownerId);
        const existing = ownerMap.get(key) || { ownerId, name: salesPerson?.name || 'Unassigned', count: 0, totalAmount: 0 };
        existing.count += 1;
        const amount = convertedAmount(deal);
        if (amount !== null) existing.totalAmount += amount;
        ownerMap.set(key, existing);
      }
      return Array.from(ownerMap.values())
        .sort((a, b) => b.count - a.count || b.totalAmount - a.totalAmount || a.name.localeCompare(b.name));
    })() : undefined;

    const topCustomers = tenant?.vertical === "generic" ? (() => {
      const customerRevenue = new Map();
      for (const deal of deals) {
        const name = deal.contact?.name || "Unknown customer";
        const amount = convertedAmount(deal);
        if (amount !== null) customerRevenue.set(name, (customerRevenue.get(name) || 0) + amount);
      }
      return Array.from(customerRevenue.entries())
        .map(([name, revenue]) => ({ name, revenue }))
        .sort((a, b) => b.revenue - a.revenue || a.name.localeCompare(b.name))
        .slice(0, 5);
    })() : undefined;

    // Closed this month
    const now = new Date();
    const monthStart = new Date(now.getFullYear(), now.getMonth(), 1);
    const closedThisMonth = deals.filter(
      (d) => (d.stage === "won" || d.stage === "lost") && d.createdAt >= monthStart
    ).length;

    res.json({
      totalDeals,
      totalValue,
      avgDealSize,
      winRate,
      byStage,
      ...(topCustomers ? { topCustomers } : {}),
      ...(byOwner ? { byOwner } : {}),
      closedThisMonth,
      wonCount,
      wonValue,
      lostCount,
      lostValue,
      expectedValue,
      currency: reportingCurrency,
      fx: { missingRateCount },
    });
  } catch (error) {
    console.error("[deals] stats error:", error.message);
    res.status(500).json({ error: "Failed to compute deal stats" });
  }
});

// ─── GET /:id — single deal with full relations ─────────────────────
router.get("/:id/activities", async (req, res) => {
  try {
    const deal = await prisma.deal.findFirst({
      where: { id: parseInt(req.params.id), tenantId: req.user.tenantId },
      select: { contactId: true, title: true, deletedAt: true },
    });
    if (!deal || (deal.deletedAt && req.query.includeDeleted !== "true")) {
      return res.status(404).json({ error: "Deal not found" });
    }

    const limit = Math.max(1, Math.min(parseInt(req.query.limit) || 10, 100));
    const page = Math.max(1, parseInt(req.query.page) || 1);
    const skip = (page - 1) * limit;
    const where = {
      contactId: deal.contactId,
      tenantId: req.user.tenantId,
      OR: [
        { type: { in: ['Note', 'Meeting', 'Appointment'] } },
        { type: 'Deal', description: { contains: `[deal:${parseInt(req.params.id)}]` } },
        { type: 'Deal', description: { contains: `Deal "${deal.title}"` } },
      ],
    };
    const [activities, total] = await Promise.all([
      deal.contactId
        ? prisma.activity.findMany({ where, orderBy: [{ createdAt: "desc" }, { id: "desc" }], skip, take: limit })
        : [],
      deal.contactId ? prisma.activity.count({ where }) : 0,
    ]);

    return res.json({
      data: activities,
      total,
      page,
      limit,
      totalPages: Math.max(1, Math.ceil(total / limit)),
    });
  } catch (error) {
    console.error("[deals] get activities error:", error.message);
    return res.status(500).json({ error: "Failed to fetch deal activities" });
  }
});

router.get("/:id", async (req, res) => {
  try {
    const includeDeleted = req.query.includeDeleted === "true";
    const deal = await prisma.deal.findFirst({
      where: { id: parseInt(req.params.id), tenantId: req.user.tenantId },
      include: {
        ...dealRelations,
        attachments: true,
        invoices: true,
        quotes: { include: { lineItems: true } },
        contracts: true,
        estimates: { include: { lineItems: true } },
        projects: true,
      },
    });
    if (!deal) return res.status(404).json({ error: "Deal not found" });
    // #167: 404 soft-deleted deals unless explicitly opted in.
    if (deal.deletedAt && !includeDeleted) return res.status(404).json({ error: "Deal not found" });

    // Fetch activities linked to this deal's contact
    let activities = [];
    if (deal.contactId) {
      activities = await prisma.activity.findMany({
        where: { contactId: deal.contactId, tenantId: req.user.tenantId },
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        take: 10,
      });
    }

    // #464: strip read-restricted fields per the caller's role.
    const filtered = await filterReadFields({ ...deal, activities }, req.user.role, "Deal", req.user.tenantId);
    const tenant = await prisma.tenant.findUnique({ where: { id: req.user.tenantId }, select: { defaultCurrency: true } });
    const displayCurrency = String(req.query.currency || tenant?.defaultCurrency || deal.currency || 'USD').toUpperCase();
    const [displayDeal] = await addDisplayAmounts([filtered], req.user.tenantId, displayCurrency);
    res.json(displayDeal);
  } catch (error) {
    console.error("[deals] get-by-id error:", error.message);
    res.status(500).json({ error: "Failed to fetch deal" });
  }
});

// #162 #173: stages were originally a closed generic-CRM enum (lead, contacted,
// proposal, negotiation, won, lost). The travel vertical seeds 8 stages with
// different slugs (new, diagnostic-complete, qualifying, quoted, negotiating,
// won, lost, dormant) so the static set silently 400'd valid stage drops. The
// validator now resolves the allowed slug set from the tenant's own
// PipelineStage rows; terminal "won" / "lost" are always honored as a
// backstop for tenants whose stage list hasn't been seeded yet.
const LEGACY_DEAL_STAGES = ["lead", "new-lead", "new-deal", "contacted", "proposal", "proposal-sent", "negotiation", "won", "lost"];
const slugifyStageName = (name) =>
  String(name || "")
    .toLowerCase()
    .trim()
    .replace(/\s+/g, "-")
    .replace(/[^a-z0-9-]/g, "");

async function getAllowedStagesForTenant(tenantId, dealType, pipelineId) {
  if (pipelineId != null) {
    const assignments = await prisma.pipelineStageAssignment.findMany({
      where: {
        tenantId,
        pipelineId: Number(pipelineId),
        pipeline: { tenantId },
      },
      include: { stage: { select: { name: true } } },
      orderBy: { position: "asc" },
    });
    return new Set(assignments.map((assignment) => slugifyStageName(assignment.stage.name)).filter(Boolean));
  }
  const tenant = await prisma.tenant.findUnique({
    where: { id: tenantId },
    select: { vertical: true },
  });
  if (tenant?.vertical === "generic" && dealType) {
    const setting = await prisma.tenantSetting.findUnique({
      where: { tenantId_key: { tenantId, key: "generic.dealTypes" } },
      select: { value: true },
    });
    try {
      const types = JSON.parse(String(setting?.value || DEFAULTS[KEYS.GENERIC_DEAL_TYPES]));
      const selected = Array.isArray(types)
        ? types.find((type) => String(type?.name || "") === String(dealType))
        : null;
      const configured = new Set(
        (Array.isArray(selected?.stages) ? selected.stages : [])
          .map((stage) => slugifyStageName(typeof stage === "string" ? stage : (stage?.name || stage?.title || stage?.label || stage?.id)))
          .filter(Boolean),
      );
      if (configured.size) {
        // The built-in Generic CRM configuration was renamed from New Lead
        // to New Deal. Keep the legacy slug accepted for existing callers and
        // records while new deals use the renamed default stage.
        if (String(dealType || "") === "New Business") configured.add("new-lead");
        return configured;
      }
    } catch (_error) {
      // Fall through to the tenant pipeline stages for legacy records.
    }
  }
  const rows = await prisma.pipelineStage.findMany({
    where: { tenantId },
    select: { name: true },
  });
  const allowed = new Set(rows.map((r) => slugifyStageName(r.name)).filter(Boolean));
  // Legacy generic slugs stay accepted so existing deals + tests don't break
  // on tenants whose stage list got customized without renaming legacy rows.
  for (const s of LEGACY_DEAL_STAGES) allowed.add(s);
  return allowed;
}

const { ensureNumberInRange, ensureEnum, httpFromPrismaError } = require("../lib/validators");

async function validateDealInput(body, { tenantId, isUpdate: _isUpdate = false, allowLegacyStages = false } = {}) {
  if (body.contactType !== undefined) {
    const e = ensureEnum(body.contactType, new Set(["lead", "customer"]), { field: "contactType", code: "INVALID_CONTACT_TYPE" });
    if (e) return e;
  }
  if (body.dealKind !== undefined) {
    const e = ensureEnum(body.dealKind, new Set(["one-time", "recurring"]), { field: "dealKind", code: "INVALID_DEAL_KIND" });
    if (e) return e;
  }
  if (body.billingPeriod !== undefined && body.billingPeriod !== null && body.billingPeriod !== "") {
    const e = ensureEnum(body.billingPeriod, new Set(["monthly", "quarterly", "half-yearly", "yearly"]), { field: "billingPeriod", code: "INVALID_BILLING_PERIOD" });
    if (e) return e;
    if (body.dealKind === "one-time") return { status: 400, error: "Billing period is only valid for recurring deals", code: "INVALID_BILLING_PERIOD" };
  }
  if (body.expectedClose !== undefined && body.expectedClose !== null && body.expectedClose !== "") {
    const expectedCloseDate = String(body.expectedClose).slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(expectedCloseDate)) return { status: 400, error: "Invalid expected close date", code: "INVALID_EXPECTED_CLOSE" };
  }
  if (body.amount !== undefined && body.amount !== null && body.amount !== "") {
    const tenant = await prisma.tenant.findUnique({ where: { id: tenantId }, select: { vertical: true } });
    const e = ensureNumberInRange(body.amount, { min: tenant?.vertical === "generic" ? 0.01 : 0, max: 1e12, field: "amount", code: "INVALID_AMOUNT" });
    if (e) return e;
  }
  if (body.probability !== undefined && body.probability !== null && body.probability !== "") {
    const e = ensureNumberInRange(body.probability, { min: 0, max: 100, field: "probability", code: "INVALID_PROBABILITY" });
    if (e) return e;
  }
  if (body.stage !== undefined && body.stage !== null && body.stage !== "") {
    const allowed = await getAllowedStagesForTenant(tenantId, body.dealType, body.pipelineId);
    if (allowLegacyStages) for (const stage of LEGACY_DEAL_STAGES) allowed.add(stage);
    const e = ensureEnum(body.stage, allowed, { field: "stage", code: "INVALID_STAGE" });
    if (e) return e;
  }
  return null;
}

async function validateGenericDealDetails(body, { tenantId } = {}) {
  const tenant = await prisma.tenant.findUnique({ where: { id: tenantId }, select: { vertical: true } });
  if (tenant?.vertical !== "generic") return null;
  if (body.pipelineId !== undefined && body.pipelineId !== null && body.pipelineId !== "") {
    const pipelineId = Number(body.pipelineId);
    if (!Number.isInteger(pipelineId) || pipelineId < 1) {
      return { status: 400, error: "Invalid pipeline", code: "INVALID_PIPELINE" };
    }
    const pipeline = await prisma.pipeline.findFirst({ where: { id: pipelineId, tenantId }, select: { id: true } });
    if (!pipeline) return { status: 400, error: "Selected pipeline was not found", code: "INVALID_PIPELINE" };
  }
  if (body.contactType && !body.contactId) return { status: 400, error: "A related contact is required", code: "CONTACT_REQUIRED" };
  if (!body.contactId || !body.contactType) return null;
  const contact = await prisma.contact.findFirst({ where: { id: parseInt(body.contactId), tenantId }, select: { id: true } });
  if (!contact) return { status: 400, error: "Related contact was not found", code: "INVALID_CONTACT" };
  const dealCount = await prisma.deal.count({
    where: { tenantId, contactId: contact.id, deletedAt: null },
  });
  const hasExistingDeal = dealCount > 0;
  const typeMismatch = body.contactType === "customer" ? !hasExistingDeal : hasExistingDeal;
  if (typeMismatch) {
    const expectedType = body.contactType === "customer" ? "existing customer" : "new customer";
    return { status: 400, error: `Select a ${expectedType}`, code: "CONTACT_TYPE_MISMATCH" };
  }
  return null;
}

// ─── POST / — create deal ────────────────────────────────────────────
router.post("/", async (req, res) => {
  try {
    // #464: strip write-restricted fields BEFORE destructuring so a USER
    // who has canWrite=false on Deal.amount can't push a value through.
    req.body = await filterWriteFields(req.body, req.user.role, "Deal", req.user.tenantId);
    const { title, amount, probability, stage, dealType, contactId, contactType, dealKind, billingPeriod, paymentInfo, notes, pipelineId, expectedClose, currency, subBrand, lostReason, winLossReasonId } = req.body;
    const normalizedTitle = String(title || '').trim();
    if (!normalizedTitle) return res.status(400).json({ error: "Title is required" });
    const duplicate = await prisma.deal.findFirst({
      where: { tenantId: req.user.tenantId, title: normalizedTitle },
      select: { id: true },
    });
    if (duplicate) return res.status(409).json({ error: "A deal with this name already exists.", code: "DUPLICATE_DEAL_NAME" });
    // #162: validate amount, probability, stage so bad inputs return 400.
    const inputErr = await validateDealInput(req.body, { tenantId: req.user.tenantId, isUpdate: false });
    if (inputErr) return res.status(inputErr.status).json(inputErr);
    const genericErr = await validateGenericDealDetails(req.body, { tenantId: req.user.tenantId });
    if (genericErr) return res.status(genericErr.status).json(genericErr);

    const data = {
      title: normalizedTitle,
      amount: parseFloat(amount) || 0,
      probability: parseInt(probability) || 50,
      stage: stage || "lead",
      dealType: dealType || null,
      contactType: contactType || null,
      dealKind: dealKind || null,
      billingPeriod: billingPeriod || null,
      paymentInfo: paymentInfo == null ? null : String(paymentInfo).slice(0, 10000),
      notes: notes == null ? null : String(notes).slice(0, 20000),
      ownerId: req.user.userId,
      tenantId: req.user.tenantId,
    };
    if (contactId) data.contactId = parseInt(contactId);
    if (pipelineId) data.pipelineId = parseInt(pipelineId);
    if (expectedClose) data.expectedClose = new Date(expectedClose);
    if (subBrand) data.subBrand = String(subBrand);
    // #977: POST was previously dropping lostReason / winLossReasonId on the
    // floor (destructure didn't include them), so a deal created directly in
    // the 'lost' stage with a free-text reason had no reason persisted —
    // GET /api/win-loss/analysis byReason then silently omitted the row.
    // Mirror PUT's thread-through (line 357-358) so create + update agree.
    if (lostReason !== undefined) data.lostReason = lostReason;
    if (winLossReasonId !== undefined) data.winLossReasonId = parseInt(winLossReasonId);
    if (currency) {
      data.currency = currency;
    } else {
      const tenant = await prisma.tenant.findUnique({ where: { id: req.user.tenantId }, select: { defaultCurrency: true } });
      data.currency = tenant?.defaultCurrency || "USD";
    }

    let deal = await prisma.deal.create({ data, include: dealRelations });
    // Activity for the associated contact
    if (deal.contactId) {
      try {
        await prisma.activity.create({
          data: {
            type: "Deal",
            description: `Deal created: "${deal.title}" (${deal.currency} ${deal.amount})`,
            contactId: deal.contactId,
            tenantId: req.user.tenantId,
            userId: req.user.userId,
          },
        });
        const dealNote = String(notes || '').trim();
        if (dealNote) {
          await prisma.activity.create({
            data: {
              type: "Note",
              description: dealNote,
              contactId: deal.contactId,
              tenantId: req.user.tenantId,
              userId: req.user.userId,
            },
          });
        }
      } catch (_) { /* non-critical */ }
    }

    await audit("CREATE", deal.id, req.user.userId, req.user.tenantId, { title: deal.title, amount: deal.amount, stage: deal.stage });
    try { require("../lib/eventBus").emitEvent("deal.created", { dealId: deal.id, title: deal.title, amount: deal.amount, stage: deal.stage, contactId: deal.contactId, userId: req.user.userId }, req.user.tenantId, req.io); } catch(_e) {}

    if (req.io) req.io.to(`tenant:${req.user.tenantId}`).emit("deal_updated", deal);
    res.status(201).json(deal);
  } catch (error) {
    console.error("[deals] create error:", error.message);
    // #165: surface Prisma validation errors as 400, not 500.
    const mapped = httpFromPrismaError(error);
    if (mapped) return res.status(mapped.status).json(mapped);
    res.status(500).json({ error: "Failed to create deal" });
  }
});

// ─── PUT /:id — full update ──────────────────────────────────────────
router.put("/:id", async (req, res) => {
  try {
    const existing = await prisma.deal.findFirst({
      where: { id: parseInt(req.params.id), tenantId: req.user.tenantId },
    });
    if (!existing) return res.status(404).json({ error: "Deal not found" });

    // #464: strip write-restricted fields per the caller's role.
    req.body = await filterWriteFields(req.body, req.user.role, "Deal", req.user.tenantId);
    const { title, amount, probability, stage, dealType, contactId, contactType, dealKind, billingPeriod, paymentInfo, notes, pipelineId, expectedClose, currency, lostReason, winLossReasonId, subBrand } = req.body;
    if (title !== undefined) {
      const normalizedTitle = String(title || '').trim();
      if (!normalizedTitle) return res.status(400).json({ error: "Title is required" });
      const duplicate = await prisma.deal.findFirst({
        where: { tenantId: req.user.tenantId, title: normalizedTitle, id: { not: existing.id } },
        select: { id: true },
      });
      if (duplicate && Number(duplicate.id) !== existing.id) return res.status(409).json({ error: "A deal with this name already exists.", code: "DUPLICATE_DEAL_NAME" });
    }
    // #168 #173: same validation as POST — PUT can no longer accept negative
    // amount / out-of-range probability / unknown stage.
    const validationBody = {
      ...req.body,
      dealType: dealType === undefined ? (existing.dealType || (stage !== undefined ? await legacyDealTypeName(req.user.tenantId) : null)) : dealType,
      pipelineId: pipelineId === undefined ? existing.pipelineId : pipelineId,
      ...(dealType !== undefined && stage === undefined ? { stage: existing.stage } : {}),
    };
    const inputErr = await validateDealInput(validationBody, {
      tenantId: req.user.tenantId,
      isUpdate: true,
      // Untyped deals predate deal-type configuration and retain their
      // historical stage contract unless explicitly assigned a type.
      allowLegacyStages: !existing.dealType && dealType === undefined,
    });
    if (inputErr) return res.status(inputErr.status).json(inputErr);
    const genericErr = await validateGenericDealDetails(validationBody, { tenantId: req.user.tenantId });
    if (genericErr) return res.status(genericErr.status).json(genericErr);

    // #173: terminal-stage state machine. Once a deal is `won` or
    // `lost`, the stage is closed — re-opening or flipping to the
    // other terminal stage corrupts forecasting (Closed-Won pipeline
    // counts) and audit history. Reject 422 with the same shape the
    // billing route uses.
    if (stage !== undefined && stage !== existing.stage) {
      const terminalStages = new Set(["won", "lost"]);
      if (terminalStages.has(existing.stage)) {
        return res.status(422).json({
          error: `Cannot transition deal from ${existing.stage} to ${stage}`,
          code: "INVALID_DEAL_TRANSITION",
          currentStage: existing.stage,
        });
      }
    }

    const data = {};

    if (title !== undefined) data.title = String(title).trim();
    if (amount !== undefined) data.amount = parseFloat(amount);
    if (probability !== undefined) data.probability = parseInt(probability);
    if (stage !== undefined) data.stage = stage;
    if (dealType !== undefined) data.dealType = dealType ? String(dealType) : null;
    if (contactType !== undefined) data.contactType = contactType ? String(contactType) : null;
    if (dealKind !== undefined) data.dealKind = dealKind ? String(dealKind) : null;
    if (billingPeriod !== undefined) data.billingPeriod = billingPeriod ? String(billingPeriod) : null;
    if (paymentInfo !== undefined) data.paymentInfo = paymentInfo == null ? null : String(paymentInfo).slice(0, 10000);
    if (notes !== undefined) data.notes = notes == null ? null : String(notes).slice(0, 20000);
    if (contactId !== undefined) data.contactId = contactId ? parseInt(contactId) : null;
    if (pipelineId !== undefined) data.pipelineId = pipelineId ? parseInt(pipelineId) : null;
    if (expectedClose !== undefined) data.expectedClose = expectedClose ? new Date(expectedClose) : null;
    if (currency !== undefined) data.currency = currency;
    if (lostReason !== undefined) data.lostReason = lostReason;
    if (winLossReasonId !== undefined) data.winLossReasonId = parseInt(winLossReasonId);
    if (subBrand !== undefined) data.subBrand = subBrand ? String(subBrand) : null;

    // Track stage transition
    const stageChanged = stage !== undefined && stage !== existing.stage;
    if (stageChanged && (stage === "won" || stage === "lost")) {
      if (stage === "won") data.probability = 100;
      if (stage === "lost") data.probability = 0;
    }

    const deal = await prisma.deal.update({
      where: { id: existing.id },
      data,
      include: dealRelations,
    });

    if (notes !== undefined && deal.contactId && String(notes || '').trim() && String(notes || '').trim() !== String(existing.notes || '').trim()) {
      try {
        await prisma.activity.create({
          data: {
            type: "Note",
            description: String(notes).trim(),
            contactId: deal.contactId,
            tenantId: req.user.tenantId,
            userId: req.user.userId,
          },
        });
      } catch (_) { /* non-critical */ }
    }

    // Deal activity: keep the deal timeline current for every meaningful deal
    // update, not only stage transitions. Notes and meetings remain shared
    // with the related lead through their existing activity records.
    if (Object.keys(data).length && deal.contactId) {
      try {
        const tenant = data.expectedClose !== undefined
          ? await prisma.tenant.findUnique({ where: { id: req.user.tenantId }, select: { vertical: true } })
          : null;
        const expectedCloseDate = deal.expectedClose
          ? new Date(deal.expectedClose).toISOString().slice(0, 10)
          : null;
        const description = stageChanged
          ? `[deal:${deal.id}] Deal "${deal.title}" moved from ${existing.stage} to ${deal.stage}`
          : tenant?.vertical === "generic" && data.expectedClose !== undefined
            ? expectedCloseDate
              ? `[deal:${deal.id}] Deal "${deal.title}" expected close updated to ${expectedCloseDate}`
              : `[deal:${deal.id}] Deal "${deal.title}" expected close cleared`
          : data.amount !== undefined || data.currency !== undefined
            ? `[deal:${deal.id}] Deal amount updated to ${formatMoney(deal.amount, { currency: deal.currency })}`
            : `[deal:${deal.id}] Deal "${deal.title}" updated: ${Object.keys(data).join(', ')}`;
        await prisma.activity.create({
          data: {
            type: "Deal",
            description,
            contactId: deal.contactId,
            tenantId: req.user.tenantId,
            userId: req.user.userId,
          },
        });
      } catch (_) { /* non-critical */ }
    }

    await audit("UPDATE", deal.id, req.user.userId, req.user.tenantId, { from: existing.stage, to: deal.stage, fields: Object.keys(data) });

    // #16: PUT was previously silent — emit deal.updated so workflow rules
    // listening on generic deal updates can fire. Additionally emit
    // deal.stage_changed when the stage actually moved (separate from /won
    // and /lost which have their own dedicated emissions).
    try {
      const { emitEvent } = require("../lib/eventBus");
      // `previous` powers the changed / changed_to / changed_from condition
      // operators. Without it a rule can only see the post-update state, so
      // "amount was raised" or "stage changed away from Proposal" are
      // inexpressible.
      const previous = {
        stage: existing.stage, amount: existing.amount, title: existing.title,
        ownerId: existing.ownerId, probability: existing.probability,
      };
      const basePayload = {
        dealId: deal.id, title: deal.title, amount: deal.amount, stage: deal.stage,
        currency: deal.currency, probability: deal.probability,
        contactId: deal.contactId, ownerId: deal.ownerId, userId: req.user.userId,
        changedFields: Object.keys(data), previous,
      };
      await emitEvent("deal.updated", basePayload, req.user.tenantId, req.io);
      if (stageChanged) {
        await emitEvent("deal.stage_changed", {
          ...basePayload,
          fromStage: existing.stage, toStage: deal.stage,
        }, req.user.tenantId, req.io);

        // deal.won / deal.lost previously fired ONLY from the dedicated
        // /won and /lost endpoints. The pipeline board moves a deal by
        // PUT /api/deals/:id (see frontend Pipeline.jsx updateStage), so
        // dragging a card into the Won column emitted deal.updated +
        // deal.stage_changed and never deal.won — every "when a deal is
        // won" workflow, including the shipped template, was dead on the
        // main UI path. Emitting here makes the trigger mean what it says:
        // the deal reached that stage, however it got there.
        if (deal.stage === "won" || deal.stage === "lost") {
          await emitEvent(`deal.${deal.stage}`, {
            ...basePayload,
            fromStage: existing.stage, toStage: deal.stage,
            lostReason: deal.lostReason || null,
          }, req.user.tenantId, req.io);
        }
      }
    } catch (_) { /* event bus failures must not break the update */ }

    if (req.io) req.io.to(`tenant:${req.user.tenantId}`).emit("deal_updated", deal);
    res.json(deal);
  } catch (error) {
    console.error("[deals] update error:", error.message);
    // #168 #165: bad amount / probability that slipped past the validator
    // (e.g. a Prisma decimal-overflow) returns 400, not 500.
    const mapped = httpFromPrismaError(error);
    if (mapped) return res.status(mapped.status).json(mapped);
    res.status(500).json({ error: "Failed to update deal" });
  }
});

// ─── PUT /:id/stage — backwards-compatible stage update ──────────────
router.put("/:id/stage", async (req, res) => {
  try {
    const { stage, lostReason } = req.body;
    if (!stage) return res.status(400).json({ error: "Stage is required" });

    const existing = await prisma.deal.findFirst({
      where: { id: parseInt(req.params.id), tenantId: req.user.tenantId },
    });
    if (!existing) return res.status(404).json({ error: "Deal not found" });

    const data = { stage };
    if (stage === "lost" && lostReason) data.lostReason = lostReason;
    if (stage === "won") data.probability = 100;
    if (stage === "lost") data.probability = 0;

    const deal = await prisma.deal.update({
      where: { id: existing.id },
      data,
      include: dealRelations,
    });

    if (existing.stage !== stage && deal.contactId) {
      try {
        await prisma.activity.create({
          data: {
            type: "Deal",
            description: `Deal "${deal.title}" stage changed: ${existing.stage} → ${stage}`,
            contactId: deal.contactId,
            tenantId: req.user.tenantId,
            userId: req.user.userId,
          },
        });
      } catch (_) { /* non-critical */ }
    }

    await audit("UPDATE", deal.id, req.user.userId, req.user.tenantId, { action: "stage_change", from: existing.stage, to: stage });

    // This endpoint emitted NOTHING — not deal.updated, not deal.stage_changed,
    // not deal.won/lost. Any caller that moved a deal through here (the mobile
    // apps and any direct API consumer) silently bypassed every deal workflow
    // in the tenant. Mirrors the PUT /:id emissions above so both paths behave
    // identically.
    if (existing.stage !== deal.stage) {
      try {
        const { emitEvent } = require("../lib/eventBus");
        const payload = {
          dealId: deal.id, title: deal.title, amount: deal.amount, stage: deal.stage,
          currency: deal.currency, probability: deal.probability,
          contactId: deal.contactId, ownerId: deal.ownerId, userId: req.user.userId,
          fromStage: existing.stage, toStage: deal.stage,
          lostReason: deal.lostReason || null,
          changedFields: Object.keys(data),
          previous: { stage: existing.stage, amount: existing.amount, probability: existing.probability },
        };
        await emitEvent("deal.updated", payload, req.user.tenantId, req.io);
        await emitEvent("deal.stage_changed", payload, req.user.tenantId, req.io);
        if (deal.stage === "won" || deal.stage === "lost") {
          await emitEvent(`deal.${deal.stage}`, payload, req.user.tenantId, req.io);
        }
      } catch (e) {
        // Workflow fan-out must never fail the stage transition itself.
        console.error("[deals] stage-change workflow emit failed:", e.message);
      }
    }

    if (req.io) req.io.to(`tenant:${req.user.tenantId}`).emit("deal_updated", deal);
    res.json(deal);
  } catch (error) {
    console.error("[deals] stage-update error:", error.message);
    res.status(500).json({ error: "Stage transition error" });
  }
});

// ─── POST /:id/won — mark deal as won ───────────────────────────────
router.post("/:id/won", async (req, res) => {
  try {
    const existing = await prisma.deal.findFirst({
      where: { id: parseInt(req.params.id), tenantId: req.user.tenantId },
    });
    if (!existing) return res.status(404).json({ error: "Deal not found" });

    const deal = await prisma.deal.update({
      where: { id: existing.id },
      data: { stage: "won", probability: 100 },
      include: dealRelations,
    });

    if (deal.contactId) {
      try {
        // #286/#330: format the won-deal amount through the tenant currency,
        // not a hardcoded `$`, so wellness/INR activity descriptions read ₹.
        const amountStr = formatMoney(deal.amount, deal.currency || "USD");
        await prisma.activity.create({
          data: {
            type: "Deal",
            description: `Deal won: "${deal.title}" (${amountStr})`,
            contactId: deal.contactId,
            tenantId: req.user.tenantId,
            userId: req.user.userId,
          },
        });
      } catch (_) { /* non-critical */ }
    }

    await audit("UPDATE", deal.id, req.user.userId, req.user.tenantId, { action: "won", from: existing.stage });
    try { await require("../lib/eventBus").emitEvent("deal.won", { dealId: deal.id, title: deal.title, amount: deal.amount, contactId: deal.contactId, userId: req.user.userId }, req.user.tenantId, req.io); } catch(_e) {}

    if (req.io) req.io.to(`tenant:${req.user.tenantId}`).emit("deal_updated", deal);
    res.json(deal);
  } catch (error) {
    console.error("[deals] mark-won error:", error.message);
    res.status(500).json({ error: "Failed to mark deal as won" });
  }
});

// ─── POST /:id/lost — mark deal as lost ─────────────────────────────
router.post("/:id/lost", async (req, res) => {
  try {
    const { lostReason, winLossReasonId } = req.body;
    const existing = await prisma.deal.findFirst({
      where: { id: parseInt(req.params.id), tenantId: req.user.tenantId },
    });
    if (!existing) return res.status(404).json({ error: "Deal not found" });

    const data = { stage: "lost", probability: 0 };
    if (lostReason) data.lostReason = lostReason;
    if (winLossReasonId) data.winLossReasonId = parseInt(winLossReasonId);

    const deal = await prisma.deal.update({
      where: { id: existing.id },
      data,
      include: dealRelations,
    });

    if (deal.contactId) {
      try {
        await prisma.activity.create({
          data: {
            type: "Deal",
            description: `Deal lost: "${deal.title}"${lostReason ? ` — ${lostReason}` : ""}`,
            contactId: deal.contactId,
            tenantId: req.user.tenantId,
            userId: req.user.userId,
          },
        });
      } catch (_) { /* non-critical */ }
    }

    await audit("UPDATE", deal.id, req.user.userId, req.user.tenantId, { action: "lost", from: existing.stage, lostReason });
    try { require("../lib/eventBus").emitEvent("deal.lost", { dealId: deal.id, title: deal.title, amount: deal.amount, lostReason, contactId: deal.contactId, userId: req.user.userId }, req.user.tenantId, req.io); } catch(_e) {}

    if (req.io) req.io.to(`tenant:${req.user.tenantId}`).emit("deal_updated", deal);
    res.json(deal);
  } catch (error) {
    console.error("[deals] mark-lost error:", error.message);
    res.status(500).json({ error: "Failed to mark deal as lost" });
  }
});

// ─── DELETE /:id — soft-delete (#167) ────────────────────────────────
// Flips deletedAt instead of removing the row, so pipeline KPIs / forecasting
// /win-loss history don't silently shrink. Admin only. Idempotent.
router.delete("/:id", verifyRole(["ADMIN"]), async (req, res) => {
  try {
    const existing = await prisma.deal.findFirst({
      where: { id: parseInt(req.params.id), tenantId: req.user.tenantId },
    });
    if (!existing) return res.status(404).json({ error: "Deal not found" });
    if (existing.deletedAt) {
      return res.json({ ...existing, idempotent: true, softDeleted: true });
    }

    await audit("SOFT_DELETE", existing.id, req.user.userId, req.user.tenantId, { title: existing.title, stage: existing.stage });

    const deal = await prisma.deal.update({
      where: { id: existing.id },
      data: { deletedAt: new Date() },
    });

    if (req.io) req.io.to(`tenant:${req.user.tenantId}`).emit("deal_deleted", existing.id);
    res.json({ ...deal, success: true, softDeleted: true });
  } catch (error) {
    console.error("[deals] delete error:", error.message);
    res.status(500).json({ error: "Failed to delete deal" });
  }
});

// ─── POST /:id/restore — undo a soft-delete (#167) ───────────────────
router.post("/:id/restore", verifyRole(["ADMIN"]), async (req, res) => {
  try {
    const existing = await prisma.deal.findFirst({
      where: { id: parseInt(req.params.id), tenantId: req.user.tenantId },
    });
    if (!existing) return res.status(404).json({ error: "Deal not found" });
    if (!existing.deletedAt) {
      return res.json({ ...existing, idempotent: true, restored: false });
    }
    await audit("RESTORE", existing.id, req.user.userId, req.user.tenantId, { title: existing.title });
    const deal = await prisma.deal.update({
      where: { id: existing.id },
      data: { deletedAt: null },
      include: dealRelations,
    });
    if (req.io) req.io.to(`tenant:${req.user.tenantId}`).emit("deal_updated", deal);
    res.json({ ...deal, restored: true });
  } catch (error) {
    console.error("[deals] restore error:", error.message);
    res.status(500).json({ error: "Failed to restore deal" });
  }
});

// ─── GET /:id/timeline — merged activity timeline ───────────────────
router.get("/:id/timeline", async (req, res) => {
  try {
    const deal = await prisma.deal.findFirst({
      where: { id: parseInt(req.params.id), tenantId: req.user.tenantId },
    });
    if (!deal) return res.status(404).json({ error: "Deal not found" });

    const tid = req.user.tenantId;
    const cid = deal.contactId;
    const timeline = [];

    // Activities
    if (cid) {
      const activities = await prisma.activity.findMany({
        where: { contactId: cid, tenantId: tid },
      });
      activities.forEach((a) => timeline.push({ type: "activity", subtype: a.type, description: a.description, createdAt: a.createdAt, id: a.id }));
    }

    // Emails
    if (cid) {
      const emails = await prisma.emailMessage.findMany({
        where: { contactId: cid, tenantId: tid },
      });
      emails.forEach((e) => timeline.push({ type: "email", subtype: e.direction, description: e.subject, createdAt: e.createdAt, id: e.id }));
    }

    // Calls
    if (cid) {
      const calls = await prisma.callLog.findMany({
        where: { contactId: cid, tenantId: tid },
      });
      calls.forEach((c) => timeline.push({ type: "call", subtype: c.direction, description: `${c.direction} call (${c.duration}s)`, createdAt: c.createdAt, id: c.id }));
    }

    // Tasks
    if (cid) {
      const tasks = await prisma.task.findMany({
        where: { contactId: cid, tenantId: tid },
      });
      tasks.forEach((t) => timeline.push({ type: "task", subtype: t.status, description: t.title, createdAt: t.createdAt, id: t.id }));
    }

    // Sort descending by date
    timeline.sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));

    res.json(timeline);
  } catch (error) {
    console.error("[deals] timeline error:", error.message);
    res.status(500).json({ error: "Failed to fetch deal timeline" });
  }
});

module.exports = router;
