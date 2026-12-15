const express = require("express");
const PDFDocument = require("pdfkit");
const XLSX = require("xlsx");

const router = express.Router();
const prisma = require("../lib/prisma");
const { formatMoney } = require("../utils/formatMoney");
const { reportDealTypeWhere } = require('../lib/reportDealType');
const { getGenericCrmTimezone } = require('../lib/tenantSettings');

function pdfStreamToBuffer(doc) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    doc.on('data', chunk => chunks.push(chunk));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);
  });
}

function formatReportPdfMoney(amount, currency, locale) {
  return formatMoney(amount, currency, locale).replace(/₹/g, 'INR ');
}

function formatExportDate(value, locale) {
  if (!value) return '';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return String(value);
  return date.toLocaleString(locale || 'en-US', {
    day: '2-digit', month: '2-digit', year: 'numeric',
    hour: '2-digit', minute: '2-digit',
  });
}

function formatGenericReportDateTime(value, timeZone) {
  if (!value) return '';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return String(value);
  return new Intl.DateTimeFormat('en-GB', {
    day: '2-digit', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit', hour12: true, timeZone,
  }).format(date).replace(/\b(am|pm)\b/gi, period => period.toUpperCase());
}

function formatExportDateOnly(value, locale) {
  if (!value) return '';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return String(value);
  return date.toLocaleDateString(locale || 'en-US', { day: '2-digit', month: '2-digit', year: 'numeric' });
}

function formatExportDateMedium(value, locale) {
  if (!value) return '';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return String(value);
  return date.toLocaleDateString(locale || 'en-US', { day: 'numeric', month: 'short', year: 'numeric' });
}

function formatExportMoney(value, currency, locale) {
  return formatMoney(value, currency, locale);
}

// All queries are scoped to req.user.tenantId

// #117: reject inverted date ranges with a 400 instead of silently ignoring them.
// Returns null on valid input; returns an error object the caller can short-circuit on.
function validateDateRange(startDate, endDate) {
  if (!startDate || !endDate) return null;
  const s = new Date(startDate);
  const e = new Date(endDate);
  if (Number.isNaN(s.getTime()) || Number.isNaN(e.getTime())) {
    return { status: 400, error: "startDate or endDate is not a valid date", code: "INVALID_DATE" };
  }
  if (s > e) {
    return { status: 400, error: "startDate must be on or before endDate", code: "INVERTED_RANGE" };
  }
  return null;
}

// ─── Helper: Date range filter (with tenant). Filters on `field` (default createdAt). ───
function buildWhere(req, startDate, endDate, extra = {}, field = "createdAt") {
  const where = { tenantId: req.user.tenantId, ...extra };
  if (startDate || endDate) {
    where[field] = {};
    if (startDate) where[field].gte = new Date(startDate);
    if (endDate) where[field].lte = new Date(endDate + 'T23:59:59.999Z');
  }
  return where;
}

// A report of actual conversations needs provider evidence. Seeded and manually
// entered logs have no provider; dial attempts and missed calls have no talk time.
function actualCallWhere(where) {
  return {
    ...where,
    provider: { not: null },
    status: { in: ['CONNECTED', 'COMPLETED'] },
    duration: { gt: 0 },
  };
}

function excludeSubscriptionPayments(where) {
  return { ...where, NOT: { description: 'Auto-recorded subscription purchase.', title: { startsWith: 'Subscription:' } } };
}

function visiblePageWhere(req) {
  if (!Object.prototype.hasOwnProperty.call(req.query, 'pageIds')) return {};
  const ids = String(req.query.pageIds).split(',').filter(Boolean).map(Number).filter(Number.isSafeInteger);
  return { id: { in: ids } };
}

function applyGenericLeadReportFilters(where, rawFilters) {
  if (!rawFilters) return;
  let filters;
  try { filters = JSON.parse(String(rawFilters)); } catch (_error) { return; }
  if (!Array.isArray(filters)) return;
  const fieldMap = {
    name: 'name', email: 'email', phone: 'phone', whatsappPhone: 'whatsappPhone',
    company: 'company', status: 'status', source: 'source', medium: 'medium',
    aiScore: 'aiScore', industry: 'industry', companySize: 'companySize',
    website: 'website', linkedin: 'linkedin',
    firstTouchSource: 'firstTouchSource', lastTouchSource: 'lastTouchSource',
    createdAt: 'createdAt', lastUpdated: 'updatedAt', updatedAt: 'updatedAt',
  };
  const andClauses = [];
  for (const filter of filters) {
    const field = fieldMap[filter?.field];
    const values = Array.isArray(filter?.values) ? filter.values.map(value => String(value).trim()).filter(Boolean) : [];
    if (!field || values.length === 0) continue;
    const operator = String(filter.operator || 'contains');
    if (['createdAt', 'updatedAt'].includes(field)) {
      const dateClauses = values.map(value => {
        const date = new Date(value);
        if (Number.isNaN(date.getTime())) return null;
        const from = new Date(date); from.setHours(0, 0, 0, 0);
        const to = new Date(date); to.setHours(23, 59, 59, 999);
        return { [field]: { gte: from, lte: to } };
      }).filter(Boolean);
      if (dateClauses.length) andClauses.push(dateClauses.length === 1 ? dateClauses[0] : { OR: dateClauses });
      continue;
    }
    if (field === 'aiScore') {
      const numbers = values.map(Number).filter(Number.isFinite);
      if (numbers.length) andClauses.push({ aiScore: { in: numbers } });
      continue;
    }
    if (operator === 'is_empty') {
      andClauses.push({ OR: [{ [field]: null }, { [field]: '' }] });
    } else if (operator === 'is_not_empty') {
      andClauses.push({ AND: [{ [field]: { not: null } }, { [field]: { not: '' } }] });
    } else if (operator === 'not_contains') {
      values.forEach(value => andClauses.push({ NOT: { [field]: { contains: value } } }));
    } else {
      andClauses.push(values.length === 1
        ? { [field]: { contains: values[0] } }
        : { OR: values.map(value => ({ [field]: { contains: value } })) });
    }
  }
  if (andClauses.length) where.AND = [...(Array.isArray(where.AND) ? where.AND : []), ...andClauses];
}

function applyGenericDetailedReportFilters(where, rawFilters, type) {
  if (type === 'contacts') {
    applyGenericLeadReportFilters(where, rawFilters);
    return;
  }
  let filters;
  try { filters = JSON.parse(String(rawFilters || '')); } catch (_error) { return; }
  if (!Array.isArray(filters)) return;
  const fieldMap = {
    deals: { title: ['title'], amount: ['amount'], stage: ['stage'], owner: ['owner', 'name'], contact: ['contact', 'name'], expectedClose: ['expectedClose'], createdAt: ['createdAt'] },
    calls: { contact: ['contact', 'name'], duration: ['duration'], direction: ['direction'], agent: ['user', 'name'], createdAt: ['createdAt'] },
    invoices: { invoiceNumber: ['invoiceNum'], amount: ['amount'], status: ['status'], contact: ['contact', 'name'], issuedDate: ['issuedDate'], dueDate: ['dueDate'] },
    expenses: { title: ['title'], amount: ['amount'], category: ['category'], status: ['status'], submittedBy: ['user', 'name'] },
  }[type];
  if (!fieldMap) return;
  const andClauses = [];
  const nestedCondition = (path, condition) => path.slice(0, -1).reduceRight(
    (value, key) => ({ [key]: value }),
    { [path[path.length - 1]]: condition },
  );
  for (const filter of filters) {
    const path = fieldMap[filter?.field];
    const values = Array.isArray(filter?.values)
      ? filter.values.map(value => String(value).trim()).filter(Boolean)
      : [];
    if (!path || values.length === 0) continue;
    const operator = String(filter.operator || 'contains');
    const leaf = path[path.length - 1];
    if (['amount', 'duration'].includes(leaf)) {
      const numbers = values.map(Number).filter(Number.isFinite);
      if (numbers.length) {
        const numericOperator = { gt: 'gt', gte: 'gte', lt: 'lt', lte: 'lte' }[operator] || 'equals';
        const clauses = numbers.map(value => nestedCondition(path, { [numericOperator]: value }));
        andClauses.push(clauses.length === 1 ? clauses[0] : { OR: clauses });
      }
      continue;
    }
    if (['createdAt', 'issuedDate', 'dueDate', 'expectedClose'].includes(leaf)) {
      const dateClauses = values.map(value => {
        const date = new Date(value);
        if (Number.isNaN(date.getTime())) return null;
        const from = new Date(date); from.setHours(0, 0, 0, 0);
        const to = new Date(date); to.setHours(23, 59, 59, 999);
        return nestedCondition(path, { gte: from, lte: to });
      }).filter(Boolean);
      if (dateClauses.length) andClauses.push(dateClauses.length === 1 ? dateClauses[0] : { OR: dateClauses });
      continue;
    }
    if (operator === 'not_contains') {
      values.forEach(value => andClauses.push({ NOT: nestedCondition(path, { contains: value }) }));
    } else if (operator === 'is_empty' && path.length === 1) {
      andClauses.push({ OR: [{ [path[0]]: null }, { [path[0]]: '' }] });
    } else if (operator === 'is_not_empty' && path.length === 1) {
      andClauses.push({ AND: [{ [path[0]]: { not: null } }, { [path[0]]: { not: '' } }] });
    } else {
      const clauses = values.map(value => nestedCondition(path, { contains: value }));
      andClauses.push(clauses.length === 1 ? clauses[0] : { OR: clauses });
    }
  }
  if (andClauses.length) where.AND = [...(Array.isArray(where.AND) ? where.AND : []), ...andClauses];
}

async function attachGenericLeadCustomFields(rows, tenantId) {
  if (!Array.isArray(rows) || rows.length === 0) return rows;
  const definitions = await prisma.leadCustomFieldDefinition.findMany({
    where: { tenantId },
    select: { id: true, fieldKey: true, fieldType: true },
  });
  if (!definitions.length) return rows.map(row => ({ ...row, customFields: {} }));
  const values = await prisma.leadCustomFieldValue.findMany({
    where: { tenantId, contactId: { in: rows.map(row => row.id).filter(Boolean) } },
    select: { contactId: true, fieldId: true, valueText: true, valueNumber: true, valueDate: true, valueBool: true },
  });
  const definitionsById = new Map(definitions.map(definition => [definition.id, definition]));
  const valuesByContact = new Map();
  for (const value of values) {
    const definition = definitionsById.get(value.fieldId);
    if (!definition) continue;
    let raw = value.valueText;
    if (definition.fieldType === 'number') raw = value.valueNumber;
    if (definition.fieldType === 'date') raw = value.valueDate;
    if (definition.fieldType === 'checkbox') raw = value.valueBool;
    if (definition.fieldType === 'multiselect') {
      try { raw = value.valueText ? JSON.parse(value.valueText) : null; } catch (_error) { raw = value.valueText; }
    }
    if (!valuesByContact.has(value.contactId)) valuesByContact.set(value.contactId, {});
    valuesByContact.get(value.contactId)[definition.fieldKey] = raw;
  }
  return rows.map(row => ({ ...row, customFields: valuesByContact.get(row.id) || {} }));
}

const DEFAULT_GENERIC_LEAD_EXPORT_COLUMNS = [
  { key: 'name', label: 'Name' },
  { key: 'email', label: 'Email' },
  { key: 'company', label: 'Company' },
  { key: 'status', label: 'Status' },
  { key: 'source', label: 'Source' },
  { key: 'aiScore', label: 'AI Score' },
  { key: 'assignedTo', label: 'Sales Owner' },
  { key: 'createdAt', label: 'Created' },
];

function parseGenericLeadExportColumns(raw) {
  if (!raw) return DEFAULT_GENERIC_LEAD_EXPORT_COLUMNS;
  try {
    const parsed = JSON.parse(String(raw));
    if (!Array.isArray(parsed)) return DEFAULT_GENERIC_LEAD_EXPORT_COLUMNS;
    const columns = parsed
      .map(column => ({ key: String(column?.key || '').trim(), label: String(column?.label || column?.key || '').trim() }))
      .filter(column => column.key && column.label && column.key !== 'actions');
    return columns.length ? columns : DEFAULT_GENERIC_LEAD_EXPORT_COLUMNS;
  } catch (_error) {
    return DEFAULT_GENERIC_LEAD_EXPORT_COLUMNS;
  }
}

function genericLeadExportValue(contact, key) {
  if (key.startsWith('cf_')) return contact.customFields?.[key.slice(3)] ?? '';
  const values = {
    name: contact.name,
    id: contact.id,
    email: contact.email,
    phone: contact.phone,
    whatsappPhone: contact.whatsappPhone,
    company: contact.company,
    status: contact.status,
    aiScore: contact.aiScore,
    source: contact.source,
    webForm: contact.webForm,
    medium: contact.medium,
    location: contact.location,
    pickupLocation: contact.pickupLocation,
    plotAssign: contact.plotAssign,
    overallPickupStatus: contact.overallPickupStatus,
    tags: Array.isArray(contact.tags) ? contact.tags.join(', ') : contact.tagsJson,
    assignedTo: contact.assignedTo?.name,
    createdAt: contact.createdAt,
    createdBy: contact.createdBy?.name || contact.createdBy,
    updatedBy: contact.updatedBy?.name || contact.updatedBy,
    campaign: contact.callifiedCampaign?.name || contact.callifiedCampaignId,
    callStatus: contact.callifiedLeadStatus,
    callifiedAi: contact.callifiedAi,
    callifiedScore: contact.callifiedScore,
    title: contact.title,
    firstName: contact.name?.split(/\s+/)[0],
    lastName: contact.name?.split(/\s+/).slice(1).join(' '),
    website: contact.website,
    linkedin: contact.linkedin,
    industry: contact.industry,
    companySize: contact.companySize,
    subBrand: contact.subBrand,
    note: contact.note,
    stateCode: contact.stateCode,
    lastUpdated: contact.updatedAt,
    firstTouchSource: contact.firstTouchSource,
    lastTouchSource: contact.lastTouchSource,
    pageUrl: contact.pageUrl,
    pageTitle: contact.pageTitle,
    pageSource: contact.pageSource,
    referrerUrl: contact.referrerUrl,
    landingPageUrl: contact.landingPageUrl,
  };
  return values[key] ?? '';
}

async function aggregateMoneyByCurrency(rows, groupBy, tenantId, requestedCurrency) {
  const tenant = await prisma.tenant.findUnique({ where: { id: tenantId }, select: { defaultCurrency: true } });
  const baseCurrency = String(tenant?.defaultCurrency || 'USD').toUpperCase();
  const target = String(requestedCurrency || baseCurrency).toUpperCase();
  const currencies = new Set(rows.map((row) => String(row.currency || baseCurrency).toUpperCase()));
  const rates = new Map();
  if ([...currencies].some((code) => code !== target)) {
    const configured = await prisma.currency.findMany({ where: { tenantId }, select: { code: true, exchangeRate: true } });
    for (const currency of configured) rates.set(String(currency.code).toUpperCase(), Number(currency.exchangeRate));
    if (!Number.isFinite(rates.get(target)) || rates.get(target) <= 0 || [...currencies].some((code) => !Number.isFinite(rates.get(code)) || rates.get(code) <= 0)) {
      const error = new Error('An exchange rate is missing for this report.');
      error.status = 422; error.code = 'MISSING_EXCHANGE_RATE'; throw error;
    }
  }
  const groups = new Map();
  for (const row of rows) {
    const code = String(row.currency || baseCurrency).toUpperCase();
    const name = String(row[groupBy] || 'Unknown').toUpperCase();
    const amount = Number(row._sum.amount || 0);
    const converted = code === target ? amount : amount / rates.get(code) * rates.get(target);
    const item = groups.get(name) || { name, value: 0, count: 0 };
    item.value += converted;
    item.count += Number(row._count?.id || 0);
    groups.set(name, item);
  }
  return [...groups.values()];
}

// ─── Dynamic BI Query Endpoint ───
async function buildChartReport(req) {
    const { metric = "revenue", groupBy = "stage", startDate, endDate, dealType, pipelineId } = req.query;
    const dateErr = validateDateRange(startDate, endDate);
    if (dateErr) throw Object.assign(new Error(dateErr.error), dateErr);
    const dealTypeWhere = await reportDealTypeWhere(prisma, req.user.tenantId, dealType);
    const parsedPipelineId = pipelineId == null || pipelineId === '' ? null : Number(pipelineId);
    const pipelineWhere = Number.isInteger(parsedPipelineId) && parsedPipelineId > 0
      ? { pipelineId: parsedPipelineId }
      : {};
    const reportWhere = { ...dealTypeWhere, ...pipelineWhere };

    if (metric === "revenue") {
      const data = await prisma.deal.groupBy({
        by: [...new Set([groupBy, 'currency'])],
        where: buildWhere(req, startDate, endDate, reportWhere),
        _sum: { amount: true }
      });
      const formatted = (await aggregateMoneyByCurrency(data, groupBy, req.user.tenantId, req.query.currency))
        .filter((row) => row.value > 0).map(({ name, value }) => ({ name, value }));
      return formatted;
    }

    if (metric === "count") {
      const data = await prisma.deal.groupBy({
        by: [groupBy],
        where: buildWhere(req, startDate, endDate, reportWhere),
        _count: { id: true }
      });
      const formatted = data.map(d => ({
        name: String(d[groupBy] || 'Unknown').toUpperCase(),
        value: d._count.id
      }));
      return formatted;
    }

    if (metric === "win_rate") {
      const baseWhere = buildWhere(req, startDate, endDate, reportWhere);
      const total = await prisma.deal.count({ where: baseWhere });
      const won = await prisma.deal.count({ where: { ...baseWhere, stage: 'won' } });
      const lost = await prisma.deal.count({ where: { ...baseWhere, stage: 'lost' } });
      return [
        { name: 'Won', value: won },
        { name: 'Lost', value: lost },
        { name: 'In Progress', value: total - won - lost },
      ];
    }

    if (metric === "tasks") {
      const data = await prisma.task.groupBy({
        by: ['status'],
        where: buildWhere(req, startDate, endDate),
        _count: { id: true }
      });
      const formatted = data.map(d => ({ name: d.status, value: d._count.id }));
      return formatted;
    }

    if (metric === "contacts_by_source") {
      const data = await prisma.contact.groupBy({
        by: ['source'],
        where: buildWhere(req, startDate, endDate),
        _count: { id: true }
      });
      const formatted = data.map(d => ({ name: d.source || 'Unknown', value: d._count.id }));
      return formatted;
    }

    if (metric === "contacts_by_status") {
      const data = await prisma.contact.groupBy({
        by: ['status'],
        where: buildWhere(req, startDate, endDate),
        _count: { id: true }
      });
      const formatted = data.map(d => ({ name: d.status, value: d._count.id }));
      return formatted;
    }

    if (metric === "invoices") {
      // #117: invoice dates live in issuedDate (no createdAt on the model).
      // Invoice status is a constrained business state. Exclude legacy rows
      // containing deal-stage labels so the Invoice Status chart cannot mix
      // pipeline/deal values into financial reporting.
      const data = await prisma.invoice.groupBy({
        by: ['status', 'currency'],
        where: buildWhere(req, startDate, endDate, { status: { in: ['UNPAID', 'PAID', 'OVERDUE', 'VOIDED'] } }, 'issuedDate'),
        _sum: { amount: true },
        _count: { id: true }
      });
      const formatted = await aggregateMoneyByCurrency(data, 'status', req.user.tenantId, req.query.currency);
      return formatted;
    }

    if (metric === "expenses") {
      const data = await prisma.expense.groupBy({
        by: ['category'],
        where: excludeSubscriptionPayments(buildWhere(req, startDate, endDate)),
        _sum: { amount: true },
        _count: { id: true }
      });
      const formatted = data.map(d => ({ name: d.category, value: d._sum.amount || 0, count: d._count.id }));
      return formatted;
    }

    throw Object.assign(new Error("Unsupported metric requested by BI Engine."), { status: 400 });
}

router.get("/query", async (req, res) => {
  try {
    res.json(await buildChartReport(req));
  } catch (err) {
    console.error("[BI Engine Error]:", err);
    res.status(err.status || 500).json({ error: err.status ? err.message : "Failed to generate dynamic report payload.", ...(err.code ? { code: err.code } : {}) });
  }
});

// ─── Agent Performance Summary ───
async function getAgentPerformanceRows(req, startDate, endDate) {
    const tenantId = req.user.tenantId;

    const users = await prisma.user.findMany({ where: { tenantId }, select: { id: true, name: true, email: true, role: true } });

    const agentStats = await Promise.all(users.map(async (user) => {
      const baseWhere = buildWhere(req, startDate, endDate);
      const [dealsWon, totalRevenue, dealsTotal, tasksCompleted, tasksTotal, callsMade, emailsSent, contactsAssigned] = await Promise.all([
        prisma.deal.count({ where: { ...baseWhere, ownerId: user.id, stage: 'won' } }),
        prisma.deal.aggregate({ where: { ...baseWhere, ownerId: user.id, stage: 'won' }, _sum: { amount: true } }),
        prisma.deal.count({ where: { ...baseWhere, ownerId: user.id } }),
        prisma.task.count({ where: { ...baseWhere, userId: user.id, status: 'Completed' } }),
        prisma.task.count({ where: { ...baseWhere, userId: user.id } }),
        prisma.callLog.count({ where: { ...baseWhere, userId: user.id } }),
        prisma.emailMessage.count({ where: { ...baseWhere, userId: user.id, direction: 'OUTBOUND' } }),
        prisma.contact.count({ where: { tenantId, assignedToId: user.id } }),
      ]);

      return {
        id: user.id,
        name: user.name || user.email,
        email: user.email,
        role: user.role,
        dealsWon,
        revenue: totalRevenue._sum.amount || 0,
        dealsTotal,
        tasksCompleted,
        tasksTotal,
        callsMade,
        emailsSent,
        contactsAssigned,
        winRate: dealsTotal > 0 ? Math.round((dealsWon / dealsTotal) * 100) : 0,
      };
    }));

    agentStats.sort((a, b) => b.revenue - a.revenue);
    return agentStats;
}

async function getExportAgentRows(req, startDate, endDate) {
  const rows = (await getAgentPerformanceRows(req, startDate, endDate)).map((row, index) => ({ ...row, rank: index + 1 }));
  if (!Object.prototype.hasOwnProperty.call(req.query, 'agentIds')) return rows;
  const orderedIds = String(req.query.agentIds).split(',').map(Number).filter(Number.isSafeInteger);
  const byId = new Map(rows.map(row => [row.id, row]));
  return orderedIds.map(id => byId.get(id)).filter(Boolean);
}

router.get("/agent-performance", async (req, res) => {
  try {
    res.json(await getAgentPerformanceRows(req, req.query.startDate, req.query.endDate));
  } catch (err) {
    console.error("[Agent Performance Error]:", err);
    res.status(500).json({ error: "Failed to fetch agent performance data." });
  }
});

// ─── Individual Agent Detail ───
router.get("/agent/:userId", async (req, res) => {
  try {
    const userId = parseInt(req.params.userId);
    const { startDate, endDate } = req.query;
    const tenantId = req.user.tenantId;

    const user = await prisma.user.findFirst({ where: { id: userId, tenantId }, select: { id: true, name: true, email: true, role: true } });
    if (!user) return res.status(404).json({ error: 'Agent not found' });

    const baseWhere = buildWhere(req, startDate, endDate);
    const [deals, tasks, calls, emails, contacts] = await Promise.all([
      // eslint-disable-next-line gbscrm/tenant-scope-finder-heuristic -- safe: spread `...baseWhere` injects { tenantId: req.user.tenantId } via buildWhere() helper (L26-34). ESLint AST can't see through the spread. S36 (FR-3.4 / #919) audit-reviewed false-positive.
      prisma.deal.findMany({ where: { ...baseWhere, ownerId: userId }, include: { contact: { select: { name: true } } }, orderBy: { createdAt: 'desc' }, take: 20 }),
      // eslint-disable-next-line gbscrm/tenant-scope-finder-heuristic -- safe: spread `...baseWhere` injects tenantId via buildWhere() helper. S36 (FR-3.4 / #919) audit-reviewed false-positive.
      prisma.task.findMany({ where: { ...baseWhere, userId }, orderBy: { createdAt: 'desc' }, take: 20 }),
      // eslint-disable-next-line gbscrm/tenant-scope-finder-heuristic -- safe: spread `...baseWhere` injects tenantId via buildWhere() helper. S36 (FR-3.4 / #919) audit-reviewed false-positive.
      prisma.callLog.findMany({ where: { ...baseWhere, userId }, include: { contact: { select: { name: true } } }, orderBy: { createdAt: 'desc' }, take: 20 }),
      // eslint-disable-next-line gbscrm/tenant-scope-finder-heuristic -- safe: spread `...baseWhere` injects tenantId via buildWhere() helper. S36 (FR-3.4 / #919) audit-reviewed false-positive.
      prisma.emailMessage.findMany({ where: { ...baseWhere, userId, direction: 'OUTBOUND' }, orderBy: { createdAt: 'desc' }, take: 20 }),
      prisma.contact.findMany({ where: { tenantId, assignedToId: userId }, select: { id: true, name: true, email: true, status: true, aiScore: true } }),
    ]);

    res.json({ agent: user, deals, tasks, calls, emails, contacts });
  } catch (err) {
    console.error("[Agent Detail Error]:", err);
    res.status(500).json({ error: "Failed to fetch agent details." });
  }
});

// ─── Leaderboard ───
router.get("/leaderboard", async (req, res) => {
  try {
    const { metric = "revenue", startDate, endDate } = req.query;
    const tenantId = req.user.tenantId;
    const baseWhere = buildWhere(req, startDate, endDate);
    const users = await prisma.user.findMany({ where: { tenantId }, select: { id: true, name: true, email: true } });

    const rankings = await Promise.all(users.map(async (user) => {
      let value = 0;
      if (metric === 'revenue') {
        const agg = await prisma.deal.aggregate({ where: { ...baseWhere, ownerId: user.id, stage: 'won' }, _sum: { amount: true } });
        value = agg._sum.amount || 0;
      } else if (metric === 'deals') {
        value = await prisma.deal.count({ where: { ...baseWhere, ownerId: user.id, stage: 'won' } });
      } else if (metric === 'calls') {
        value = await prisma.callLog.count({ where: { ...baseWhere, userId: user.id } });
      } else if (metric === 'tasks') {
        value = await prisma.task.count({ where: { ...baseWhere, userId: user.id, status: 'Completed' } });
      } else if (metric === 'emails') {
        value = await prisma.emailMessage.count({ where: { ...baseWhere, userId: user.id, direction: 'OUTBOUND' } });
      }
      return { id: user.id, name: user.name || user.email, value };
    }));

    rankings.sort((a, b) => b.value - a.value);
    res.json(rankings);
  } catch (err) {
    console.error("[Leaderboard Error]:", err);
    res.status(500).json({ error: "Failed to generate leaderboard." });
  }
});

// ─── Detailed Data Tables ───
// Pagination: ?limit=&page=&offset= — when `page` or `offset` is present the
// endpoint returns a { data, total, page, limit, offset, totalPages } envelope;
// otherwise it returns the legacy plain array (keeps existing specs green).
router.get("/detailed/:type", async (req, res) => {
  try {
    const { type } = req.params;
    const {
      startDate, endDate, ownerId, pipelineId, status, stage, owner, contact, source,
      assignedTo, direction, agent, category, submittedBy,
      limit = '100', page, offset,
    } = req.query;
    const _tenantId = req.user.tenantId;
    const dateErr = validateDateRange(startDate, endDate);
    if (dateErr) return res.status(dateErr.status).json(dateErr);
    const baseWhere = buildWhere(req, startDate, endDate);
    const parsedLimit = Math.min(Math.max(parseInt(limit) || 10, 1), 500);
    const paginated = page !== undefined || offset !== undefined;
    const parsedPage = Math.max(parseInt(page) || 1, 1);
    const skip = offset !== undefined ? Math.max(parseInt(offset) || 0, 0) : (parsedPage - 1) * parsedLimit;
    const take = parsedLimit;

    // Resolve the per-type where + query fns once so count + page stay in sync.
    let where = null;
    let orderBy = [{ createdAt: 'desc' }, { id: 'desc' }];
    let include = undefined;
    let countModel = null;
    let findModel = null;

    if (type === 'deals') {
      where = { ...baseWhere, deletedAt: null };
      if (ownerId) where.ownerId = parseInt(ownerId);
      if (req.user.role === 'USER') where.ownerId = req.user.userId;
      if (pipelineId) {
        const selectedPipelineId = Number(pipelineId);
        if (!Number.isInteger(selectedPipelineId) || selectedPipelineId < 1) {
          return res.status(400).json({ error: 'Invalid pipelineId', code: 'INVALID_PIPELINE_ID' });
        }
        where.pipelineId = selectedPipelineId;
      }
      if (stage || status) where.stage = String(stage || status).trim();
      if (owner) where.owner = { name: { contains: String(owner).trim() } };
      if (contact) where.contact = { name: { contains: String(contact).trim() } };
      if ((req.user.vertical || 'generic') === 'generic') applyGenericDetailedReportFilters(where, req.query.filters, type);
      include = { contact: { select: { name: true, email: true } }, owner: { select: { name: true, email: true } } };
      countModel = prisma.deal; findModel = prisma.deal;
    } else if (type === 'contacts') {
      where = { ...baseWhere };
      // Generic CRM's detailed Leads report must use the same live-record
      // scope as the Leads page; otherwise soft-deleted contacts inflate the
      // report total and can reappear in its rows.
      if ((req.user.vertical || 'generic') === 'generic') {
        where.deletedAt = null;
        orderBy = [{ id: 'desc' }];
      }
      if (status) where.status = status;
      if (source) where.source = String(source).trim();
      if (assignedTo) where.assignedTo = { name: { contains: String(assignedTo).trim() } };
      if ((req.user.vertical || 'generic') === 'generic') applyGenericLeadReportFilters(where, req.query.filters);
      include = {
        assignedTo: { select: { name: true, email: true } },
        createdBy: { select: { name: true } },
        updatedBy: { select: { name: true } },
      };
      countModel = prisma.contact; findModel = prisma.contact;
    } else if (type === 'tasks') {
      where = { ...baseWhere };
      if (ownerId) where.userId = parseInt(ownerId);
      if (status) where.status = status;
      include = { user: { select: { name: true, email: true } }, contact: { select: { name: true } } };
      countModel = prisma.task; findModel = prisma.task;
    } else if (type === 'calls') {
      where = actualCallWhere(baseWhere);
      if (ownerId) where.userId = parseInt(ownerId);
      if (direction) where.direction = String(direction).trim();
      if (agent) where.user = { name: { contains: String(agent).trim() } };
      if ((req.user.vertical || 'generic') === 'generic') applyGenericDetailedReportFilters(where, req.query.filters, type);
      include = { user: { select: { name: true, email: true } }, contact: { select: { name: true } } };
      countModel = prisma.callLog; findModel = prisma.callLog;
    } else if (type === 'invoices') {
      // #117: filter on issuedDate for invoices (the model has no createdAt).
      where = buildWhere(req, startDate, endDate, {}, 'issuedDate');
      if (status) where.status = status;
      if (contact) where.contact = { name: { contains: String(contact).trim() } };
      if ((req.user.vertical || 'generic') === 'generic') applyGenericDetailedReportFilters(where, req.query.filters, type);
      orderBy = [{ issuedDate: 'desc' }, { id: 'desc' }];
      include = { contact: { select: { name: true, email: true } } };
      countModel = prisma.invoice; findModel = prisma.invoice;
    } else if (type === 'expenses') {
      where = excludeSubscriptionPayments(baseWhere);
      if (status) where.status = status;
      if (category) where.category = String(category).trim();
      if (submittedBy) where.user = { name: { contains: String(submittedBy).trim() } };
      if ((req.user.vertical || 'generic') === 'generic') applyGenericDetailedReportFilters(where, req.query.filters, type);
      include = { user: { select: { name: true, email: true } } };
      countModel = prisma.expense; findModel = prisma.expense;
    } else {
      return res.status(400).json({ error: 'Unsupported report type' });
    }

    let data = await findModel.findMany({ where, skip: paginated ? skip : 0, take, orderBy, include });
    if (type === 'contacts' && (req.user.vertical || 'generic') === 'generic') {
      data = await attachGenericLeadCustomFields(data, _tenantId);
    }
    if (!paginated) return res.json(data);
    const total = await countModel.count({ where });
    const effPage = offset !== undefined ? Math.floor(skip / parsedLimit) + 1 : parsedPage;
    return res.json({
      data,
      total,
      page: effPage,
      limit: parsedLimit,
      offset: skip,
      totalPages: Math.max(Math.ceil(total / parsedLimit), 1),
    });
  } catch (err) {
    console.error("[Detailed Report Error]:", err);
    res.status(500).json({ error: "Failed to fetch detailed report data." });
  }
});

// ─── CSV Export ───
router.get("/export-csv", async (req, res) => {
  try {
    const { startDate, endDate, type } = req.query;
    const exportFormat = String(req.query.format || "csv").toLowerCase();
    const tenantId = req.user.tenantId;
    const isGeneric = (req.user.vertical || "generic") === "generic";
    const selectedIds = String(req.query.selectedIds || "")
      .split(",")
      .map(value => Number.parseInt(value, 10))
      .filter(Number.isSafeInteger);
    const baseWhere = buildWhere(req, startDate, endDate);
    const exportTenant = await prisma.tenant.findUnique({ where: { id: tenantId }, select: { defaultCurrency: true, locale: true } });
    const exportCurrency = String(exportTenant?.defaultCurrency || 'USD').toUpperCase();
    const exportLocale = exportTenant?.locale || undefined;
    const genericTimeZone = isGeneric && ['deals', 'contacts', 'calls', 'invoices', 'tasks'].includes(type) ? await getGenericCrmTimezone(tenantId) : null;
    const reportDateTime = value => isGeneric ? formatGenericReportDateTime(value, genericTimeZone) : formatExportDate(value, exportLocale);

    if (type) {
      const { ownerId, status } = req.query;
      let rows = [];
      let headers = [];

      if (type === 'deals') {
        const where = { ...baseWhere, deletedAt: null };
        if (isGeneric && selectedIds.length) where.id = { in: selectedIds };
        Object.assign(where, visiblePageWhere(req));
        if (ownerId) where.ownerId = parseInt(ownerId);
        if (req.user.role === 'USER') where.ownerId = req.user.userId;
        if (req.query.pipelineId) {
          const selectedPipelineId = Number(req.query.pipelineId);
          if (!Number.isInteger(selectedPipelineId) || selectedPipelineId < 1) return res.status(400).json({ error: 'Invalid pipelineId', code: 'INVALID_PIPELINE_ID' });
          where.pipelineId = selectedPipelineId;
        }
        if (status) where.stage = status;
        if (req.query.stage) where.stage = String(req.query.stage).trim();
        if (req.query.owner) where.owner = { name: { contains: String(req.query.owner).trim() } };
        if (req.query.contact) where.contact = { name: { contains: String(req.query.contact).trim() } };
        if (isGeneric) applyGenericDetailedReportFilters(where, req.query.filters, type);
        const data = await prisma.deal.findMany({
          where, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
          include: { contact: { select: { name: true } }, owner: { select: { name: true } } }
        });
        headers = ['Title', 'Amount', 'Stage', 'Owner', 'Contact', 'Expected Close', 'Created'];
        rows = data.map(d => [d.title, formatExportMoney(d.amount, d.currency || exportCurrency, exportLocale), d.stage, d.owner?.name || '', d.contact?.name || '', formatExportDateOnly(d.expectedClose, exportLocale), reportDateTime(d.createdAt)]);
      } else if (type === 'contacts') {
        const where = { ...baseWhere };
        if (isGeneric) where.deletedAt = null;
        if (isGeneric && selectedIds.length) where.id = { in: selectedIds };
        if (status) where.status = status;
        let data = await prisma.contact.findMany({
          where, orderBy: isGeneric ? { id: 'desc' } : { createdAt: 'desc' },
          include: {
            assignedTo: { select: { name: true } },
            createdBy: { select: { name: true } },
            updatedBy: { select: { name: true } },
          }
        });
        if (isGeneric) {
          const columns = parseGenericLeadExportColumns(req.query.columns);
          data = await attachGenericLeadCustomFields(data, tenantId);
          headers = columns.map(column => column.label);
          rows = data.map(contact => columns.map(column => {
            const value = genericLeadExportValue(contact, column.key);
            return ['createdAt', 'lastUpdated'].includes(column.key)
              ? reportDateTime(value)
              : value;
          }));
        } else {
          headers = ['Name', 'Email', 'Company', 'Status', 'Source', 'AI Score', 'Assigned To', 'Created'];
          rows = data.map(d => [d.name, d.email, d.company || '', d.status, d.source || '', d.aiScore, d.assignedTo?.name || '', reportDateTime(d.createdAt)]);
        }
      } else if (type === 'calls') {
        const where = actualCallWhere({ ...baseWhere, ...visiblePageWhere(req) });
        if (isGeneric && selectedIds.length) where.id = { in: selectedIds };
        if (ownerId) where.userId = parseInt(ownerId);
        const data = await prisma.callLog.findMany({
          where, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
          include: { contact: { select: { name: true } }, user: { select: { name: true } } },
        });
        headers = ['Contact', 'Duration', 'Direction', 'Agent', 'Date'];
        rows = data.map(d => [d.contact?.name || '', `${Math.floor((d.duration || 0) / 60)}m ${(d.duration || 0) % 60}s`, d.direction || '', d.user?.name || '', reportDateTime(d.createdAt)]);
      } else if (type === 'invoices') {
        const where = { ...buildWhere(req, startDate, endDate, {}, 'issuedDate'), ...visiblePageWhere(req) };
        if (isGeneric && selectedIds.length) where.id = { in: selectedIds };
        if (status) where.status = status;
        const data = await prisma.invoice.findMany({
          where, orderBy: [{ issuedDate: 'desc' }, { id: 'desc' }],
          include: { contact: { select: { name: true } } },
        });
        headers = ['Invoice', 'Amount', 'Status', 'Contact', 'Issued', 'Due Date'];
        rows = data.map(d => [
          d.invoiceNum,
          formatExportMoney(d.amount, d.currency || exportCurrency, exportLocale),
          d.status,
          d.contact?.name || '',
          reportDateTime(d.issuedDate),
          exportFormat === 'csv' ? formatExportDateMedium(d.dueDate, exportLocale).replace(/ /g, '\u00A0') : formatExportDateMedium(d.dueDate, exportLocale),
        ]);
      } else if (type === 'expenses') {
        const where = { ...excludeSubscriptionPayments(baseWhere), ...visiblePageWhere(req) };
        if (isGeneric && selectedIds.length) where.id = { in: selectedIds };
        if (status) where.status = status;
        const data = await prisma.expense.findMany({
          where, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
          include: { user: { select: { name: true } } },
        });
        headers = ['Title', 'Amount', 'Category', 'Status', 'Submitted By'];
        rows = data.map(d => [d.title, formatExportMoney(d.amount, d.currency || exportCurrency, exportLocale), d.category, d.status, d.user?.name || '']);
      } else if (type === 'agent-performance') {
        const agents = await getExportAgentRows(req, startDate, endDate);
        headers = ['#', 'Agent', 'Revenue', 'Deals', 'Win %', 'Tasks', 'Calls', 'Emails', 'Leads'];
        rows = agents.map(agent => [
          agent.rank, `${agent.name} (${agent.role})`, formatExportMoney(agent.revenue, exportCurrency, exportLocale),
          `${agent.dealsWon}/${agent.dealsTotal}`, `${agent.winRate}%`, agent.tasksCompleted,
          agent.callsMade, agent.emailsSent, agent.contactsAssigned,
        ]);
      } else {
        return res.status(400).json({ error: 'Unsupported CSV export type' });
      }

      if (exportFormat === "xlsx") {
        const worksheet = XLSX.utils.aoa_to_sheet([headers, ...rows]);
        if (type === 'invoices') {
          worksheet['!cols'] = [{ wch: 20 }, { wch: 18 }, { wch: 14 }, { wch: 24 }, { wch: 26 }, { wch: 18 }];
        }
        if (type === 'contacts' && isGeneric) {
          worksheet['!cols'] = [];
          headers.forEach((header, index) => {
            if (header === 'Created' || header === 'Last Updated') worksheet['!cols'][index] = { wch: 24 };
          });
        }
        const workbook = XLSX.utils.book_new();
        XLSX.utils.book_append_sheet(workbook, worksheet, "Report");
        const buffer = XLSX.write(workbook, { type: "buffer", bookType: "xlsx" });
        res.setHeader("Content-Type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
        const exportName = type === 'contacts' && isGeneric ? 'leads' : type;
        res.setHeader("Content-Disposition", `attachment; filename=${exportName}-report.xlsx`);
        return res.send(buffer);
      }

      let csv = headers.join(',') + '\n';
      rows.forEach(row => {
        csv += row.map(v => `"${String(v).replace(/"/g, '""')}"`).join(',') + '\n';
      });

      res.setHeader("Content-Type", "text/csv");
      const exportName = type === 'contacts' && isGeneric ? 'leads' : type;
      res.setHeader("Content-Disposition", `attachment; filename=${exportName}-report.csv`);
      return res.send(/[\u0080-\uFFFF]/.test(csv) ? `\uFEFF${csv}` : csv);
    }

    const formatted = await buildChartReport(req);

    if (exportFormat === "xlsx") {
      const worksheet = XLSX.utils.aoa_to_sheet([["Name", "Value"], ...formatted.map(row => [row.name, row.value])]);
      const workbook = XLSX.utils.book_new();
      XLSX.utils.book_append_sheet(workbook, worksheet, "Report");
      const buffer = XLSX.write(workbook, { type: "buffer", bookType: "xlsx" });
      res.setHeader("Content-Type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
      res.setHeader("Content-Disposition", "attachment; filename=report.xlsx");
      return res.send(buffer);
    }

    let csv = "Name,Value\n";
    formatted.forEach(row => {
      csv += `"${String(row.name).replace(/"/g, '""')}",${row.value}\n`;
    });

    res.setHeader("Content-Type", "text/csv");
    res.setHeader("Content-Disposition", "attachment; filename=report.csv");
    res.send(csv);
  } catch (err) {
    console.error("[CSV Export Error]:", err);
    res.status(err.status || 500).json({ error: err.status ? err.message : "Failed to export CSV report.", ...(err.code ? { code: err.code } : {}) });
  }
});

// Render a bordered, columnar table into a pdfkit doc so detail reports
// (deals / contacts / tasks / agent-performance) export as REAL tables instead
// of pipe-joined text. columns: [{ header, width, align? }]; rows: array of
// cell-string arrays. Handles header fill, per-cell clipping (ellipsis), zebra
// striping, and page breaks (re-drawing the header on each new page).
function drawReportTable(doc, columns, rows, opts = {}) {
  const x = opts.x || 50;
  const ROW_H = opts.rowH || 20;
  const PAD = 4;
  const rightEdge = doc.page.width - doc.page.margins.right;
  const availableW = Math.max(1, rightEdge - x);
  const requestedW = columns.reduce((s, c) => s + c.width, 0);
  const widthScale = opts.fillWidth ? availableW / requestedW : (requestedW > availableW ? availableW / requestedW : 1);
  const fittedColumns = columns.map(column => ({ ...column, width: column.width * widthScale }));
  const totalW = fittedColumns.reduce((s, c) => s + c.width, 0);
  let y = opts.startY != null ? opts.startY : doc.y;

  const header = () => {
    doc.save();
    doc.rect(x, y, totalW, ROW_H).fill(opts.headerColor || "#1f3a5f");
    doc.restore();
    doc.fillColor("#ffffff").font("Helvetica-Bold").fontSize(9);
    let cx = x;
    for (const c of fittedColumns) {
      doc.text(String(c.header), cx + PAD, y + 6, { width: c.width - PAD * 2, align: c.align || "left", lineBreak: false, ellipsis: true });
      cx += c.width;
    }
    y += ROW_H;
  };

  header();
  doc.font("Helvetica").fontSize(8);
  if (rows.length === 0) {
    doc.fillColor("#888888").text("No records.", x + PAD, y + 6, { width: totalW - PAD * 2, lineBreak: false });
    doc.y = y + ROW_H;
    return doc.y;
  }
  rows.forEach((row, i) => {
    const cellValues = fittedColumns.map((_column, ci) => row[ci] == null ? '' : String(row[ci]));
    const rowHeight = opts.wrapCells
      ? Math.max(ROW_H, ...cellValues.map((value, ci) => doc.heightOfString(value, {
        width: Math.max(1, fittedColumns[ci].width - PAD * 2),
        lineGap: 0,
      }) + PAD * 2))
      : ROW_H;
    const bottomEdge = doc.page.height - doc.page.margins.bottom;
    if (y + rowHeight > bottomEdge) { doc.addPage(); y = doc.page.margins.top; header(); doc.font("Helvetica").fontSize(8); }
    if (i % 2 === 1) { doc.save(); doc.rect(x, y, totalW, rowHeight).fill("#f4f6f9"); doc.restore(); }
    doc.fillColor("#222222");
    let cx = x;
    for (let ci = 0; ci < fittedColumns.length; ci += 1) {
      const c = fittedColumns[ci];
      doc.text(cellValues[ci], cx + PAD, y + (opts.wrapCells ? PAD : 6), {
        width: c.width - PAD * 2,
        ...(opts.wrapCells ? {} : { align: c.align || "left", lineBreak: false, ellipsis: true }),
      });
      cx += c.width;
    }
    doc.save();
    doc.moveTo(x, y + rowHeight).lineTo(x + totalW, y + rowHeight).lineWidth(0.3).strokeColor("#dddddd").stroke();
    doc.restore();
    y += rowHeight;
  });
  doc.y = y;
  return y;
}

// ─── PDF Export ───
router.get("/export-pdf", async (req, res) => {
  try {
    const { startDate, endDate, metric = "revenue", groupBy = "stage" } = req.query;
    const type = req.query.type || (req.query.metric ? "chart" : "deals");
    const tenantId = req.user.tenantId;
    const isGeneric = (req.user.vertical || "generic") === "generic";
    const genericPdfColumns = type === 'contacts' && isGeneric ? parseGenericLeadExportColumns(req.query.columns) : null;
    if (genericPdfColumns && req.query.columns && genericPdfColumns.length > 8) {
      return res.status(400).json({ error: 'PDF exports support up to 8 columns. Select fewer columns and try again.', code: 'PDF_COLUMN_LIMIT' });
    }
    const selectedIds = String(req.query.selectedIds || "")
      .split(",")
      .map(value => Number.parseInt(value, 10))
      .filter(Number.isSafeInteger);
    const baseWhere = buildWhere(req, startDate, endDate);

    // #286/#330: tenant-aware currency on report PDF — wellness/INR shows ₹.
    const tenant = await prisma.tenant.findUnique({
      where: { id: tenantId },
      select: { defaultCurrency: true, locale: true },
    });
    const isChart = !['deals', 'contacts', 'tasks', 'calls', 'invoices', 'expenses', 'agent-performance'].includes(type);
    // Resolve/validate before streaming PDF headers, so a missing exchange
    // rate returns a normal error instead of a partial PDF attachment.
    const chartData = isChart ? await buildChartReport(req) : null;
    const currency = isChart && ['revenue', 'invoices'].includes(metric) ? String(req.query.currency || tenant?.defaultCurrency || "USD").toUpperCase() : tenant?.defaultCurrency || "USD";
    const locale = tenant?.locale || undefined;
    const genericTimeZone = isGeneric && ['deals', 'contacts', 'calls', 'invoices', 'tasks'].includes(type) ? await getGenericCrmTimezone(tenantId) : null;
    const reportDateTime = value => isGeneric ? formatGenericReportDateTime(value, genericTimeZone) : formatExportDate(value, locale);

    const doc = new PDFDocument({ margin: 50, size: 'A4', layout: type === 'contacts' && isGeneric ? 'landscape' : 'portrait' });
    const pdfBufferPromise = pdfStreamToBuffer(doc);

    doc.fontSize(20).text('Globussoft CRM', { align: 'center' });
    doc.fontSize(12).fillColor('#666').text(`${type.charAt(0).toUpperCase() + type.slice(1)} Report`, { align: 'center' });
    if (startDate || endDate) {
      doc.fontSize(9).text(`Period: ${startDate || 'All'} to ${endDate || 'Present'}`, { align: 'center' });
    }
    doc.fontSize(9).text(`Generated: ${new Date().toLocaleString()}`, { align: 'center' });
    doc.moveDown(1.5);

    if (type === 'agent-performance') {
      const agents = await getExportAgentRows(req, startDate, endDate);
      doc.fontSize(14).fillColor('#000').text('Agent Performance Summary', { underline: true });
      doc.moveDown(0.5);
      const rows = agents.map(agent => [
        String(agent.rank), `${agent.name} (${agent.role})`,
        formatReportPdfMoney(agent.revenue, currency, locale),
        `${agent.dealsWon}/${agent.dealsTotal}`, `${agent.winRate}%`,
        String(agent.tasksCompleted), String(agent.callsMade),
        String(agent.emailsSent), String(agent.contactsAssigned),
      ]);
      const exportPdfColumns = [
        { header: '#', width: 25 },
        { header: 'Agent', width: 100 },
        { header: 'Revenue', width: 80, align: 'right' },
        { header: 'Deals', width: 45, align: 'right' },
        { header: 'Win %', width: 45, align: 'right' },
        { header: 'Tasks', width: 45, align: 'right' },
        { header: 'Calls', width: 45, align: 'right' },
        { header: 'Emails', width: 55, align: 'right' },
        { header: 'Leads', width: 55, align: 'right' },
      ];
      drawReportTable(doc, exportPdfColumns, rows, { startY: doc.y });
    } else if (type === 'deals') {
      const where = { ...baseWhere, deletedAt: null, ...(isGeneric && selectedIds.length ? { id: { in: selectedIds } } : {}), ...visiblePageWhere(req) };
      if (req.query.ownerId) where.ownerId = Number.parseInt(req.query.ownerId, 10);
      if (req.user.role === 'USER') where.ownerId = req.user.userId;
      if (req.query.pipelineId) {
        const selectedPipelineId = Number(req.query.pipelineId);
        if (!Number.isInteger(selectedPipelineId) || selectedPipelineId < 1) return res.status(400).json({ error: 'Invalid pipelineId', code: 'INVALID_PIPELINE_ID' });
        where.pipelineId = selectedPipelineId;
      }
      if (req.query.stage || req.query.status) where.stage = String(req.query.stage || req.query.status).trim();
      if (req.query.owner) where.owner = { name: { contains: String(req.query.owner).trim() } };
      if (req.query.contact) where.contact = { name: { contains: String(req.query.contact).trim() } };
      if (isGeneric) applyGenericDetailedReportFilters(where, req.query.filters, type);
      const deals = await prisma.deal.findMany({
        where, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: 200,
        include: { contact: { select: { name: true } }, owner: { select: { name: true } } }
      });
      doc.fontSize(14).fillColor('#000').text(`Deals Report (${deals.length} records)`, { underline: true });
      doc.moveDown(0.5);
      const rows = deals.map((d) => [
        d.title || '—',
        formatReportPdfMoney(d.amount, d.currency || currency, locale),
        d.stage || '—',
        d.owner?.name || 'N/A',
        d.contact?.name || 'N/A',
        formatExportDateOnly(d.expectedClose, locale),
        reportDateTime(d.createdAt),
      ]);
      drawReportTable(doc, [
        { header: 'Title', width: 105 },
        { header: 'Amount', width: 70, align: 'right' },
        { header: 'Stage', width: 55 },
        { header: 'Owner', width: 65 },
        { header: 'Contact', width: 65 },
        { header: 'Expected Close', width: 70 },
        { header: 'Created', width: 95 },
      ], rows, { startY: doc.y });
    } else if (type === 'contacts') {
      let contacts = await prisma.contact.findMany({
        where: { tenantId, ...baseWhere, ...(isGeneric ? { deletedAt: null, ...(selectedIds.length ? { id: { in: selectedIds } } : {}) } : {}) }, orderBy: isGeneric ? { id: 'desc' } : { createdAt: 'desc' }, take: 200,
        include: {
          assignedTo: { select: { name: true } },
          createdBy: { select: { name: true } },
          updatedBy: { select: { name: true } },
        }
      });
      if (isGeneric) contacts = await attachGenericLeadCustomFields(contacts, tenantId);
      doc.fontSize(14).fillColor('#000').text(`${isGeneric ? 'Leads' : 'Contacts'} Report (${contacts.length} records)`, { underline: true });
      doc.moveDown(0.5);
      const exportColumns = genericPdfColumns;
      const rows = isGeneric
        ? contacts.map(contact => exportColumns.map(column => {
          const value = genericLeadExportValue(contact, column.key);
          return ['createdAt', 'lastUpdated'].includes(column.key) && value
            ? reportDateTime(value)
            : (value === null || value === undefined || value === '' ? '-' : String(value));
        }))
        : contacts.map((c) => [
        c.name || '—', c.email || '—', c.status || '—', c.source || '—', c.assignedTo?.name || '—',
        ...(isGeneric ? [c.createdAt ? new Date(c.createdAt).toLocaleDateString(locale) : '—'] : []),
      ]);
      const contactPdfColumns = isGeneric ? exportColumns.map(column => ({
        header: column.label,
        width: Math.max(45, Math.min(125, column.label.length * 6 + 28)),
      })) : [
        { header: 'Name', width: isGeneric ? 95 : 110 },
        { header: 'Email', width: isGeneric ? 120 : 150 },
        { header: 'Status', width: isGeneric ? 60 : 70 },
        { header: 'Source', width: isGeneric ? 55 : 70 },
        { header: isGeneric ? 'Sales Owner' : 'Assigned To', width: isGeneric ? 90 : 95 },
        ...(isGeneric ? [{ header: 'Created', width: 75 }] : []),
      ];
      drawReportTable(doc, contactPdfColumns, rows, { startY: doc.y, fillWidth: isGeneric, wrapCells: isGeneric });
    } else if (type === 'tasks') {
      const tasks = await prisma.task.findMany({
        where: baseWhere, orderBy: { createdAt: 'desc' }, take: 200,
        include: { user: { select: { name: true } }, contact: { select: { name: true } } }
      });
      doc.fontSize(14).fillColor('#000').text(`Tasks Report (${tasks.length} records)`, { underline: true });
      doc.moveDown(0.5);
      const rows = tasks.map((t) => [
        t.title || '—',
        t.status || '—',
        t.dueDate ? (isGeneric ? reportDateTime(t.dueDate) : new Date(t.dueDate).toLocaleDateString(locale)) : '—',
        t.user?.name || '—',
        t.contact?.name || '—',
      ]);
      drawReportTable(doc, [
        { header: 'Title', width: 160 },
        { header: 'Status', width: 75 },
        { header: 'Due', width: 80 },
        { header: 'Owner', width: 90 },
        { header: 'Contact', width: 90 },
      ], rows, { startY: doc.y });
    } else if (type === 'calls') {
      const calls = await prisma.callLog.findMany({
        where: actualCallWhere({ ...baseWhere, ...(isGeneric && selectedIds.length ? { id: { in: selectedIds } } : {}), ...visiblePageWhere(req) }), orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: 200,
        include: { user: { select: { name: true } }, contact: { select: { name: true } } },
      });
      doc.fontSize(14).fillColor('#000').text(`Call Logs Report (${calls.length} records)`, { underline: true });
      doc.moveDown(0.5);
      const rows = calls.map((call) => [
        call.contact?.name || '—', `${Math.floor((call.duration || 0) / 60)}m ${(call.duration || 0) % 60}s`, call.direction || '—', call.user?.name || '—', reportDateTime(call.createdAt),
      ]);
      drawReportTable(doc, [
        { header: 'Contact', width: 120 },
        { header: 'Duration', width: 65, align: 'right' },
        { header: 'Direction', width: 80 },
        { header: 'Agent', width: 100 },
        { header: 'Date', width: 135 },
      ], rows, { startY: doc.y });
    } else if (type === 'invoices') {
      const invoices = await prisma.invoice.findMany({
        where: { ...buildWhere(req, startDate, endDate, {}, 'issuedDate'), ...(isGeneric && selectedIds.length ? { id: { in: selectedIds } } : {}), ...visiblePageWhere(req) }, orderBy: [{ issuedDate: 'desc' }, { id: 'desc' }], take: 200,
        include: { contact: { select: { name: true } } },
      });
      doc.fontSize(14).fillColor('#000').text(`Invoices Report (${invoices.length} records)`, { underline: true });
      doc.moveDown(0.5);
      const rows = invoices.map((invoice) => [
        invoice.invoiceNum || '—',
        formatReportPdfMoney(invoice.amount, invoice.currency || currency, locale),
        invoice.status || '—',
        invoice.contact?.name || '—',
        reportDateTime(invoice.issuedDate),
        formatExportDateMedium(invoice.dueDate, locale),
      ]);
      drawReportTable(doc, [
        { header: 'Invoice', width: 82 },
        { header: 'Amount', width: 82, align: 'right' },
        { header: 'Status', width: 65 },
        { header: 'Contact', width: 86 },
        { header: 'Issued', width: 105 },
        { header: 'Due Date', width: 75 },
      ], rows, { startY: doc.y });
    } else if (type === 'expenses') {
      const expenses = await prisma.expense.findMany({
        where: excludeSubscriptionPayments({ ...baseWhere, ...(isGeneric && selectedIds.length ? { id: { in: selectedIds } } : {}), ...visiblePageWhere(req) }), orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: 200,
        include: { user: { select: { name: true } } },
      });
      doc.fontSize(14).fillColor('#000').text(`Expenses Report (${expenses.length} records)`, { underline: true });
      doc.moveDown(0.5);
      const rows = expenses.map((expense) => [
        expense.title || '—', formatReportPdfMoney(expense.amount, expense.currency || currency, locale), expense.category || '—', expense.status || '—', expense.user?.name || '—',
      ]);
      drawReportTable(doc, [
        { header: 'Title', width: 140 },
        { header: 'Amount', width: 75, align: 'right' },
        { header: 'Category', width: 100 },
        { header: 'Status', width: 80 },
        { header: 'Submitted By', width: 100 },
      ], rows, { startY: doc.y });
    } else {
      const isMoney = ['revenue', 'invoices', 'expenses'].includes(metric);
      doc.fontSize(14).fillColor('#000').text(`${metric} by ${groupBy}${isMoney ? ` (${currency})` : ''}`, { underline: true });
      doc.moveDown(0.5);
      const rows = chartData.map((d) => [
        d.name,
        isMoney ? formatReportPdfMoney(d.value, currency, locale) : String(d.value),
      ]);
      drawReportTable(doc, [
        { header: String(groupBy).toUpperCase(), width: 300 },
        { header: isMoney ? `Amount (${currency})` : 'Count', width: 195, align: 'right' },
      ], rows, { startY: doc.y });
    }

    doc.end();
    const pdfBuffer = await pdfBufferPromise;
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Length', String(pdfBuffer.length));
    const exportName = type === 'contacts' && isGeneric ? 'leads' : type;
    res.setHeader('Content-Disposition', `attachment; filename=${exportName}-report.pdf`);
    return res.send(pdfBuffer);
  } catch (err) {
    console.error("[PDF Export Error]:", err);
    if (!res.headersSent) res.status(err.status || 500).json({ error: err.status ? err.message : "Failed to generate PDF report.", ...(err.code ? { code: err.code } : {}) });
  }
});

module.exports = router;
