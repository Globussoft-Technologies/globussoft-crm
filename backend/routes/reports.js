const express = require("express");
const PDFDocument = require("pdfkit");
const XLSX = require("xlsx");

const router = express.Router();
const prisma = require("../lib/prisma");
const { formatMoney } = require("../utils/formatMoney");
const { reportDealTypeWhere } = require('../lib/reportDealType');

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
    const { metric = "revenue", groupBy = "stage", startDate, endDate, dealType } = req.query;
    const dateErr = validateDateRange(startDate, endDate);
    if (dateErr) throw Object.assign(new Error(dateErr.error), dateErr);
    const dealTypeWhere = await reportDealTypeWhere(prisma, req.user.tenantId, dealType);

    if (metric === "revenue") {
      const data = await prisma.deal.groupBy({
        by: [...new Set([groupBy, 'currency'])],
        where: buildWhere(req, startDate, endDate, dealTypeWhere),
        _sum: { amount: true }
      });
      const formatted = (await aggregateMoneyByCurrency(data, groupBy, req.user.tenantId, req.query.currency))
        .filter((row) => row.value > 0).map(({ name, value }) => ({ name, value }));
      return formatted;
    }

    if (metric === "count") {
      const data = await prisma.deal.groupBy({
        by: [groupBy],
        where: buildWhere(req, startDate, endDate, dealTypeWhere),
        _count: { id: true }
      });
      const formatted = data.map(d => ({
        name: String(d[groupBy] || 'Unknown').toUpperCase(),
        value: d._count.id
      }));
      return formatted;
    }

    if (metric === "win_rate") {
      const baseWhere = buildWhere(req, startDate, endDate, dealTypeWhere);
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
        where: buildWhere(req, startDate, endDate),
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
router.get("/agent-performance", async (req, res) => {
  try {
    const { startDate, endDate } = req.query;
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
    res.json(agentStats);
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
      startDate, endDate, ownerId, status, stage, owner, contact, source,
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
      where = { ...baseWhere };
      if (ownerId) where.ownerId = parseInt(ownerId);
      if (stage || status) where.stage = String(stage || status).trim();
      if (owner) where.owner = { name: { contains: String(owner).trim() } };
      if (contact) where.contact = { name: { contains: String(contact).trim() } };
      include = { contact: { select: { name: true, email: true } }, owner: { select: { name: true, email: true } } };
      countModel = prisma.deal; findModel = prisma.deal;
    } else if (type === 'contacts') {
      where = { ...baseWhere };
      // Generic CRM's detailed Leads report must use the same live-record
      // scope as the Leads page; otherwise soft-deleted contacts inflate the
      // report total and can reappear in its rows.
      if ((req.user.vertical || 'generic') === 'generic') where.deletedAt = null;
      if (status) where.status = status;
      if (source) where.source = String(source).trim();
      if (assignedTo) where.assignedTo = { name: { contains: String(assignedTo).trim() } };
      include = { assignedTo: { select: { name: true, email: true } } };
      countModel = prisma.contact; findModel = prisma.contact;
    } else if (type === 'tasks') {
      where = { ...baseWhere };
      if (ownerId) where.userId = parseInt(ownerId);
      if (status) where.status = status;
      include = { user: { select: { name: true, email: true } }, contact: { select: { name: true } } };
      countModel = prisma.task; findModel = prisma.task;
    } else if (type === 'calls') {
      where = { ...baseWhere };
      if (ownerId) where.userId = parseInt(ownerId);
      if (direction) where.direction = String(direction).trim();
      if (agent) where.user = { name: { contains: String(agent).trim() } };
      include = { user: { select: { name: true, email: true } }, contact: { select: { name: true } } };
      countModel = prisma.callLog; findModel = prisma.callLog;
    } else if (type === 'invoices') {
      // #117: filter on issuedDate for invoices (the model has no createdAt).
      where = buildWhere(req, startDate, endDate, {}, 'issuedDate');
      if (status) where.status = status;
      if (contact) where.contact = { name: { contains: String(contact).trim() } };
      orderBy = [{ issuedDate: 'desc' }, { id: 'desc' }];
      include = { contact: { select: { name: true, email: true } } };
      countModel = prisma.invoice; findModel = prisma.invoice;
    } else if (type === 'expenses') {
      where = { ...baseWhere };
      if (status) where.status = status;
      if (category) where.category = String(category).trim();
      if (submittedBy) where.user = { name: { contains: String(submittedBy).trim() } };
      include = { user: { select: { name: true, email: true } } };
      countModel = prisma.expense; findModel = prisma.expense;
    } else {
      return res.status(400).json({ error: 'Unsupported report type' });
    }

    const data = await findModel.findMany({ where, skip: paginated ? skip : 0, take, orderBy, include });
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
    const baseWhere = buildWhere(req, startDate, endDate);

    if (type) {
      const { ownerId, status } = req.query;
      let rows = [];
      let headers = [];

      if (type === 'deals') {
        const where = { ...baseWhere };
        if (ownerId) where.ownerId = parseInt(ownerId);
        if (status) where.stage = status;
        const data = await prisma.deal.findMany({
          where, orderBy: { createdAt: 'desc' },
          include: { contact: { select: { name: true } }, owner: { select: { name: true } } }
        });
        headers = ['Title', 'Amount', 'Stage', 'Probability', 'Owner', 'Contact', 'Expected Close', 'Created'];
        rows = data.map(d => [d.title, d.amount, d.stage, d.probability, d.owner?.name || '', d.contact?.name || '', d.expectedClose || '', d.createdAt]);
      } else if (type === 'contacts') {
        const where = { ...baseWhere };
        if (isGeneric) where.deletedAt = null;
        if (status) where.status = status;
        const data = await prisma.contact.findMany({
          where, orderBy: { createdAt: 'desc' },
          include: { assignedTo: { select: { name: true } } }
        });
        headers = ['Name', 'Email', 'Company', 'Status', 'Source', 'AI Score', isGeneric ? 'Sales Owner' : 'Assigned To', 'Created'];
        rows = data.map(d => [d.name, d.email, d.company || '', d.status, d.source || '', d.aiScore, d.assignedTo?.name || '', d.createdAt]);
      } else if (type === 'calls') {
        const where = { ...baseWhere };
        if (ownerId) where.userId = parseInt(ownerId);
        const data = await prisma.callLog.findMany({
          where, orderBy: { createdAt: 'desc' },
          include: { contact: { select: { name: true } }, user: { select: { name: true } } },
        });
        headers = ['Contact', 'Duration (seconds)', 'Direction', 'Owner', 'Created'];
        rows = data.map(d => [d.contact?.name || '', d.duration || 0, d.direction || '', d.user?.name || '', d.createdAt]);
      } else if (type === 'invoices') {
        const where = buildWhere(req, startDate, endDate, {}, 'issuedDate');
        if (status) where.status = status;
        const data = await prisma.invoice.findMany({
          where, orderBy: { issuedDate: 'desc' },
          include: { contact: { select: { name: true } } },
        });
        headers = ['Invoice', 'Amount', 'Status', 'Contact', 'Due Date'];
        rows = data.map(d => [d.invoiceNum, d.amount, d.status, d.contact?.name || '', d.dueDate]);
      } else if (type === 'expenses') {
        const where = { ...baseWhere };
        if (status) where.status = status;
        const data = await prisma.expense.findMany({
          where, orderBy: { createdAt: 'desc' },
          include: { user: { select: { name: true } } },
        });
        headers = ['Title', 'Amount', 'Category', 'Status', 'Submitted By'];
        rows = data.map(d => [d.title, d.amount, d.category, d.status, d.user?.name || '']);
      } else if (type === 'agent-performance') {
        const users = await prisma.user.findMany({ where: { tenantId }, select: { id: true, name: true, email: true } });
        headers = ['Agent', 'Email', 'Deals Won', 'Revenue', 'Total Deals', 'Win Rate %', 'Tasks Done', 'Calls Made', 'Emails Sent', 'Contacts Assigned'];
        rows = await Promise.all(users.map(async (user) => {
          const [dw, rev, dt, tc, cm, es, ca] = await Promise.all([
            prisma.deal.count({ where: { ...baseWhere, ownerId: user.id, stage: 'won' } }),
            prisma.deal.aggregate({ where: { ...baseWhere, ownerId: user.id, stage: 'won' }, _sum: { amount: true } }),
            prisma.deal.count({ where: { ...baseWhere, ownerId: user.id } }),
            prisma.task.count({ where: { ...baseWhere, userId: user.id, status: 'Completed' } }),
            prisma.callLog.count({ where: { ...baseWhere, userId: user.id } }),
            prisma.emailMessage.count({ where: { ...baseWhere, userId: user.id, direction: 'OUTBOUND' } }),
            prisma.contact.count({ where: { tenantId, assignedToId: user.id } }),
          ]);
          return [user.name || user.email, user.email, dw, rev._sum.amount || 0, dt, dt > 0 ? Math.round((dw / dt) * 100) : 0, tc, cm, es, ca];
        }));
      } else {
        return res.status(400).json({ error: 'Unsupported CSV export type' });
      }

      if (exportFormat === "xlsx") {
        const worksheet = XLSX.utils.aoa_to_sheet([headers, ...rows]);
        if (type === 'contacts' && isGeneric) {
          const createdColumnIndex = headers.indexOf('Created');
          worksheet['!cols'] = [];
          worksheet['!cols'][createdColumnIndex] = { wch: 14 };
          for (let rowIndex = 1; rowIndex <= rows.length; rowIndex += 1) {
            const createdCell = worksheet[XLSX.utils.encode_cell({ r: rowIndex, c: createdColumnIndex })];
            if (createdCell) createdCell.z = 'yyyy-mm-dd';
          }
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
      return res.send(csv);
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
  const totalW = columns.reduce((s, c) => s + c.width, 0);
  let y = opts.startY != null ? opts.startY : doc.y;

  const header = () => {
    doc.save();
    doc.rect(x, y, totalW, ROW_H).fill(opts.headerColor || "#1f3a5f");
    doc.restore();
    doc.fillColor("#ffffff").font("Helvetica-Bold").fontSize(9);
    let cx = x;
    for (const c of columns) {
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
    if (y + ROW_H > 790) { doc.addPage(); y = 50; header(); doc.font("Helvetica").fontSize(8); }
    if (i % 2 === 1) { doc.save(); doc.rect(x, y, totalW, ROW_H).fill("#f4f6f9"); doc.restore(); }
    doc.fillColor("#222222");
    let cx = x;
    for (let ci = 0; ci < columns.length; ci += 1) {
      const c = columns[ci];
      doc.text(row[ci] == null ? "" : String(row[ci]), cx + PAD, y + 6, { width: c.width - PAD * 2, align: c.align || "left", lineBreak: false, ellipsis: true });
      cx += c.width;
    }
    doc.save();
    doc.moveTo(x, y + ROW_H).lineTo(x + totalW, y + ROW_H).lineWidth(0.3).strokeColor("#dddddd").stroke();
    doc.restore();
    y += ROW_H;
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

    const doc = new PDFDocument({ margin: 50, size: 'A4' });
    const pdfBufferPromise = pdfStreamToBuffer(doc);

    doc.fontSize(20).text('Globussoft CRM', { align: 'center' });
    doc.fontSize(12).fillColor('#666').text(`${type.charAt(0).toUpperCase() + type.slice(1)} Report`, { align: 'center' });
    if (startDate || endDate) {
      doc.fontSize(9).text(`Period: ${startDate || 'All'} to ${endDate || 'Present'}`, { align: 'center' });
    }
    doc.fontSize(9).text(`Generated: ${new Date().toLocaleString()}`, { align: 'center' });
    doc.moveDown(1.5);

    if (type === 'agent-performance') {
      const users = await prisma.user.findMany({ where: { tenantId }, select: { id: true, name: true, email: true } });
      doc.fontSize(14).fillColor('#000').text('Agent Performance Summary', { underline: true });
      doc.moveDown(0.5);

      const rows = [];
      for (const user of users) {
        const [dw, rev, dt, tc, cm] = await Promise.all([
          prisma.deal.count({ where: { ...baseWhere, ownerId: user.id, stage: 'won' } }),
          prisma.deal.aggregate({ where: { ...baseWhere, ownerId: user.id, stage: 'won' }, _sum: { amount: true } }),
          prisma.deal.count({ where: { ...baseWhere, ownerId: user.id } }),
          prisma.task.count({ where: { ...baseWhere, userId: user.id, status: 'Completed' } }),
          prisma.callLog.count({ where: { ...baseWhere, userId: user.id } }),
        ]);
        rows.push([
          user.name || user.email,
          String(dw),
          formatReportPdfMoney(rev._sum.amount || 0, currency, locale),
          String(dt),
          `${dt > 0 ? Math.round((dw / dt) * 100) : 0}%`,
          String(tc),
          String(cm),
        ]);
      }
      drawReportTable(doc, [
        { header: 'Agent', width: 120 },
        { header: 'Won', width: 45, align: 'right' },
        { header: 'Revenue', width: 95, align: 'right' },
        { header: 'Deals', width: 50, align: 'right' },
        { header: 'Win %', width: 50, align: 'right' },
        { header: 'Tasks', width: 50, align: 'right' },
        { header: 'Calls', width: 50, align: 'right' },
      ], rows, { startY: doc.y });
    } else if (type === 'deals') {
      const deals = await prisma.deal.findMany({
        where: baseWhere, orderBy: { createdAt: 'desc' }, take: 200,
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
      ]);
      drawReportTable(doc, [
        { header: 'Title', width: 165 },
        { header: 'Amount', width: 80, align: 'right' },
        { header: 'Stage', width: 70 },
        { header: 'Owner', width: 90 },
        { header: 'Contact', width: 90 },
      ], rows, { startY: doc.y });
    } else if (type === 'contacts') {
      const contacts = await prisma.contact.findMany({
        where: { tenantId, ...baseWhere, ...(isGeneric ? { deletedAt: null } : {}) }, orderBy: { createdAt: 'desc' }, take: 200,
        include: { assignedTo: { select: { name: true } } }
      });
      doc.fontSize(14).fillColor('#000').text(`${isGeneric ? 'Leads' : 'Contacts'} Report (${contacts.length} records)`, { underline: true });
      doc.moveDown(0.5);
      const rows = contacts.map((c) => [
        c.name || '—', c.email || '—', c.status || '—', c.source || '—', c.assignedTo?.name || '—',
        ...(isGeneric ? [c.createdAt ? new Date(c.createdAt).toLocaleDateString(locale) : '—'] : []),
      ]);
      drawReportTable(doc, [
        { header: 'Name', width: isGeneric ? 95 : 110 },
        { header: 'Email', width: isGeneric ? 120 : 150 },
        { header: 'Status', width: isGeneric ? 60 : 70 },
        { header: 'Source', width: isGeneric ? 55 : 70 },
        { header: isGeneric ? 'Sales Owner' : 'Assigned To', width: isGeneric ? 90 : 95 },
        ...(isGeneric ? [{ header: 'Created', width: 75 }] : []),
      ], rows, { startY: doc.y });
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
        t.dueDate ? new Date(t.dueDate).toLocaleDateString(locale) : '—',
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
        where: baseWhere, orderBy: { createdAt: 'desc' }, take: 200,
        include: { user: { select: { name: true } }, contact: { select: { name: true } } },
      });
      doc.fontSize(14).fillColor('#000').text(`Call Logs Report (${calls.length} records)`, { underline: true });
      doc.moveDown(0.5);
      const rows = calls.map((call) => [
        call.contact?.name || '—', String(call.duration || 0), call.direction || '—', call.user?.name || '—',
      ]);
      drawReportTable(doc, [
        { header: 'Contact', width: 150 },
        { header: 'Duration (sec)', width: 90, align: 'right' },
        { header: 'Direction', width: 90 },
        { header: 'Owner', width: 150 },
      ], rows, { startY: doc.y });
    } else if (type === 'invoices') {
      const invoices = await prisma.invoice.findMany({
        where: buildWhere(req, startDate, endDate, {}, 'issuedDate'), orderBy: { issuedDate: 'desc' }, take: 200,
        include: { contact: { select: { name: true } } },
      });
      doc.fontSize(14).fillColor('#000').text(`Invoices Report (${invoices.length} records)`, { underline: true });
      doc.moveDown(0.5);
      const rows = invoices.map((invoice) => [
        invoice.invoiceNum || '—', formatReportPdfMoney(invoice.amount, invoice.currency || currency, locale), invoice.status || '—', invoice.contact?.name || '—',
      ]);
      drawReportTable(doc, [
        { header: 'Invoice', width: 120 },
        { header: 'Amount', width: 100, align: 'right' },
        { header: 'Status', width: 90 },
        { header: 'Contact', width: 170 },
      ], rows, { startY: doc.y });
    } else if (type === 'expenses') {
      const expenses = await prisma.expense.findMany({
        where: baseWhere, orderBy: { createdAt: 'desc' }, take: 200,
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
