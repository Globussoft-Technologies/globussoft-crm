const router = require('express').Router();
const { verifyToken } = require('../middleware/auth');
const { roleOrWellnessPermission } = require('../middleware/wellnessPermissionGate');
const { roleOrGenericPermission } = require('../middleware/genericRolePermissionGate');
const { formatInTenantTZ } = require('../lib/datetime');
const { getGenericCrmTimezone } = require('../lib/tenantSettings');
// #665: shared inverted-date-range guard. Pre-this, ?from=2026-05-01&to=2026-04-01
// silently returned an empty audit list because the where-clause built `gte
// later-than lte` which matches nothing — operators saw an empty trail and
// believed the audit log itself was empty.
const { validateDateRange } = require('../lib/validateDateRange');
const {
  resolveAuditTenantScope,
  auditTenantWhere,
  loadTenantAuditActors,
  attachTenantAuditActors,
} = require('../lib/auditTenantScope');

const prisma = require("../lib/prisma");
const PDFDocument = require('pdfkit');

function pdfAuditLabel(value) {
  return String(value || '').replace(/([a-z])([A-Z])/g, '$1 $2').replace(/[_-]+/g, ' ').trim().toLowerCase().replace(/\b\w/g, letter => letter.toUpperCase());
}

function pdfAuditAction(action) {
  const labels = { CREATE: 'Created', UPDATE: 'Updated', DELETE: 'Deleted', HARD_DELETE: 'Permanently deleted', SOFT_DELETE: 'Archived', PII_DISCLOSED: 'Viewed sensitive information', READ: 'Viewed', VIEW: 'Viewed', EXPORT: 'Exported', LOGIN: 'Signed in', LOGOUT: 'Signed out' };
  return labels[String(action || '').toUpperCase()] || pdfAuditLabel(action) || 'Activity recorded';
}

function pdfAuditSummary(log) {
  if (/PII_DISCLOSED|SENSITIVE|DISCLOSED$/i.test(String(log.action || ''))) return 'Sensitive access recorded; details hidden.';
  let details = visibleAuditDetails(log.details);
  try { if (typeof details === 'string') details = JSON.parse(details); } catch { return String(details || 'No additional details').slice(0, 180); }
  if (!details || typeof details !== 'object' || Array.isArray(details)) return String(details || 'No additional details').slice(0, 180);
  if (details.isSensitive || details.sensitive || Array.isArray(details.disclosedFields)) return 'Sensitive access recorded; details hidden.';
  const blocked = /password|secret|token|api.?key|authorization|cookie|credential|otp|aadhaar|pan|ssn|bank|account.?number|diagnos|^jti$/i;
  for (const key of ['summary', 'description', 'message', 'reason']) {
    if (!blocked.test(key) && typeof details[key] === 'string' && details[key].trim()) return details[key].slice(0, 180);
  }
  const changed = details.changedFields || details.fieldsChanged || details.changed;
  if (Array.isArray(changed) && changed.length) return `Changed fields: ${changed.filter(value => !blocked.test(String(value))).slice(0, 6).join(', ')}`;
  if (Number(details.recordCount) > 0) return `${details.recordCount} records affected`;
  const parts = Object.entries(details)
    .filter(([key, value]) => !blocked.test(key) && !key.startsWith('_') && ['string', 'number', 'boolean'].includes(typeof value))
    .slice(0, 3)
    .map(([key, value]) => `${key.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/_/g, ' ')}: ${String(value).slice(0, 70)}`);
  return parts.join('; ') || 'No additional details';
}

// Deletion actions are intentionally more specific than the generic DELETE
// verb on some resources. Keep the viewer's deletion KPI/category inclusive
// so hard-deleted Contacts (leads) and soft-deleted records are not hidden
// from operators simply because their audit action carries a qualifier.
function isDeleteAction(action) {
  return action === "DELETE" || /(?:^|_)DELETE$/.test(String(action || ""));
}

// #621: ADMIN-only — audit log viewer.
// Pre-fix MANAGER was in the allow-list but the wellness sidebar's
// `adminOnly` flag hid the link, RoleGuard redirected MANAGER on /audit-log,
// and the toast wording said "System Admin Required". Backend now matches
// the rest of the surfaces — single consistent role contract across verticals.
const genericAuditReader = roleOrGenericPermission(["ADMIN"], "audit", "read");
const wellnessAuditReader = roleOrWellnessPermission(
  ["ADMIN"],
  [{ module: "wellness_audit_log", action: "read" }],
);

router.use(verifyToken, async (req, res, next) => {
  // The tenant row is authoritative; a vertical claim in an older JWT may
  // be stale after a tenant migration. Resolve the audit scope before picking
  // the vertical-specific permission gate, and preserve the endpoint's
  // explicit invalid-scope response for missing or malformed tenant rows.
  const scope = await resolveAuditTenantScope(req.user?.tenantId);
  if (!scope) {
    return res.status(403).json({
      error: 'Invalid audit tenant scope',
      code: 'AUDIT_SCOPE_INVALID',
    });
  }
  if (scope.vertical === "generic") return genericAuditReader(req, res, next);
  return wellnessAuditReader(req, res, next);
});

// #387 callsite-sweep (2026-05-07): audit rows ship with a UTC `createdAt`
// timestamp. Reviewers reading the trail need the local-time-of-action
// without doing offset math. We render each row's createdAt in the configured
// timezone and add an explicit TZ label.
//
// Generic CRM uses the workspace timezone. Wellness uses the user's timezone
// or Asia/Kolkata when no personal timezone is configured.
//
// We add `createdAtFormatted` ALONGSIDE the raw `createdAt` rather than
// replacing it — API consumers and CSV exports retain the raw timestamp,
// while the Audit Log UI uses the resolved viewerTimezone for display.
async function resolveViewerTZ(req, scope) {
  // Cache on req so /export.csv + /list don't double-fetch when both run.
  if (req._viewerTZ) return req._viewerTZ;
  if (scope.vertical === 'generic') {
    try {
      req._viewerTZ = await getGenericCrmTimezone(scope.tenantId);
    } catch (_e) {
      req._viewerTZ = 'Asia/Kolkata';
    }
    return req._viewerTZ;
  }
  let tz = "UTC";
  try {
    const user = await prisma.user.findFirst({
      where: {
        id: req.user.userId,
        tenantId: scope.tenantId,
        tenant: { is: { vertical: scope.vertical } },
      },
      select: { timezone: true, tenantId: true, tenant: { select: { vertical: true } } },
    });
    if (
      Number(user?.tenantId) === scope.tenantId &&
      user?.tenant?.vertical === scope.vertical &&
      user?.timezone && user.timezone !== "UTC"
    ) {
      tz = user.timezone;
    } else if (scope.vertical === "wellness") {
      tz = "Asia/Kolkata";
    }
  } catch (_e) {
    // tolerate lookup failures — fall through to UTC.
  }
  req._viewerTZ = tz;
  return tz;
}

function decorateRow(row, tz) {
  if (!row) return row;
  return {
    ...row,
    ...(Object.prototype.hasOwnProperty.call(row, 'details')
      ? { details: visibleAuditDetails(row.details) }
      : {}),
    // '—' for null/Invalid; formatted 'YYYY-MM-DD HH:mm <TZ>' otherwise.
    createdAtFormatted: formatInTenantTZ(row.createdAt, tz),
    viewerTimezone: tz,
  };
}

function stripInternalAuditFields(value) {
  if (Array.isArray(value)) return value.map(stripInternalAuditFields);
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(
    Object.entries(value)
      .filter(([key]) => !/^jti$/i.test(key))
      .map(([key, child]) => [key, stripInternalAuditFields(child)]),
  );
}

function hasInternalAuditField(value) {
  if (Array.isArray(value)) return value.some(hasInternalAuditField);
  if (!value || typeof value !== 'object') return false;
  return Object.entries(value).some(([key, child]) =>
    /^jti$/i.test(key) || hasInternalAuditField(child),
  );
}

function visibleAuditDetails(details) {
  if (typeof details !== 'string') return stripInternalAuditFields(details);
  try {
    const parsed = JSON.parse(details);
    return hasInternalAuditField(parsed) ? JSON.stringify(stripInternalAuditFields(parsed)) : details;
  } catch (_err) {
    return details;
  }
}

// Build a Prisma `where` clause from query params, scoped to the caller's tenant.
function buildWhere(req, scope) {
  const { entity, action, userId, from, to } = req.query;
  const where = auditTenantWhere(scope);

  if (entity) where.entity = entity;
  if (action) where.action = action;
  if (userId) {
    const uid = parseInt(userId, 10);
    if (!Number.isNaN(uid)) where.userId = uid;
  }
  if (from || to) {
    where.createdAt = {};
    if (from) {
      const d = new Date(from);
      if (!isNaN(d.getTime())) where.createdAt.gte = d;
    }
    if (to) {
      const d = new Date(to);
      if (!isNaN(d.getTime())) where.createdAt.lte = d;
    }
  }
  return where;
}

// GET / — paginated list of audit logs
router.get('/', async (req, res) => {
  try {
    // #665: validate date range BEFORE building the where-clause.
    const dv = validateDateRange({ from: req.query.from, to: req.query.to });
    if (dv.error) return res.status(dv.error.status).json(dv.error);

    const scope = await resolveAuditTenantScope(req.user.tenantId);
    if (!scope) {
      return res.status(403).json({ error: 'Invalid audit tenant scope', code: 'AUDIT_SCOPE_INVALID' });
    }

    const page = Math.max(parseInt(req.query.page, 10) || 1, 1);
    const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 25, 1), 200);
    const where = buildWhere(req, scope);

    // #920 slice 24 — slim-shape opt-in. Audit rows carry heavy `details`
    // JSON (often PII diffs) that callers paginating a list view don't need.
    // Opt-in additive — no existing caller passes ?fields=summary. Slim shape
    // drops details and actor identifiers; the default response separately
    // hydrates actors with tenant + vertical constraints.
    // The createdAtFormatted + viewerTimezone decoration from #387 still
    // applies on slim rows because decorateRow operates on the projected
    // shape (it only depends on `createdAt`, which slim still selects).
    const isSummary = req.query.fields === 'summary';
    const findManyArgs = {
      where,
      orderBy: { createdAt: 'desc' },
      skip: (page - 1) * limit,
      take: limit,
    };
    if (isSummary) {
      findManyArgs.select = {
        id: true,
        entity: true,
        entityId: true,
        action: true,
        tenantId: true,
        createdAt: true,
      };
    }

    const [logs, total] = await Promise.all([
      prisma.auditLog.findMany(findManyArgs),
      prisma.auditLog.count({ where }),
    ]);

    const tz = await resolveViewerTZ(req, scope);
    const visibleLogs = isSummary
      ? logs.map((log) => {
          const summary = { ...log };
          delete summary.userId;
          return summary;
        })
      : attachTenantAuditActors(
          logs,
          await loadTenantAuditActors(logs.map((log) => log.userId), scope),
        );
    res.json({
      // #387: each row carries createdAt (raw UTC) + createdAtFormatted
      // (rendered in the viewer's TZ with a label). viewerTimezone surfaces
      // the resolved zone so the frontend / CSV consumer doesn't have to
      // re-derive it.
      logs: visibleLogs.map((log) => decorateRow(log, tz)),
      total,
      pages: Math.max(Math.ceil(total / limit), 1),
      page,
      limit,
      viewerTimezone: tz,
    });
  } catch (err) {
    console.error('[AuditViewer] List error:', err);
    res.status(500).json({ error: 'Failed to fetch audit logs' });
  }
});

// GET /stats — last 30 days aggregate stats for the current tenant
router.get('/stats', async (req, res) => {
  try {
    const scope = await resolveAuditTenantScope(req.user.tenantId);
    if (!scope) {
      return res.status(403).json({ error: 'Invalid audit tenant scope', code: 'AUDIT_SCOPE_INVALID' });
    }
    const since = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);
    const baseWhere = auditTenantWhere(scope, { createdAt: { gte: since } });

    const [byAction, byEntity, byUser, total] = await Promise.all([
      prisma.auditLog.groupBy({
        by: ['action'],
        where: baseWhere,
        _count: { _all: true },
      }),
      prisma.auditLog.groupBy({
        by: ['entity'],
        where: baseWhere,
        _count: { _all: true },
        orderBy: { _count: { entity: 'desc' } },
        take: 10,
      }),
      prisma.auditLog.groupBy({
        by: ['userId'],
        where: { ...baseWhere, userId: { not: null } },
        _count: { _all: true },
        orderBy: { _count: { userId: 'desc' } },
        take: 5,
      }),
      prisma.auditLog.count({ where: baseWhere }),
    ]);

    // Hydrate user details for top users
    const userIds = byUser.map(u => u.userId).filter(Boolean);
    const userMap = await loadTenantAuditActors(userIds, scope);

    const counts = { CREATE: 0, UPDATE: 0, DELETE: 0 };
    for (const row of byAction) {
      const count = row._count._all;
      // Preserve the exact action counts as additive fields for consumers
      // that need to distinguish HARD_DELETE/SOFT_DELETE, while also making
      // the top-level DELETE bucket mean "all deletion actions".
      if (row.action !== "DELETE") counts[row.action] = count;
      if (isDeleteAction(row.action)) counts.DELETE += count;
    }

    res.json({
      total,
      since,
      byAction: counts,
      byEntity: byEntity.map(e => ({ entity: e.entity, count: e._count._all })),
      topUsers: byUser.flatMap(u => {
        const user = userMap.get(Number(u.userId));
        return user ? [{ userId: u.userId, count: u._count._all, user }] : [];
      }),
    });
  } catch (err) {
    console.error('[AuditViewer] Stats error:', err);
    res.status(500).json({ error: 'Failed to fetch audit stats' });
  }
});

// GET /entity/:entity/:id — full audit trail for a single record
router.get('/entity/:entity/:id', async (req, res) => {
  try {
    const entityId = parseInt(req.params.id, 10);
    if (Number.isNaN(entityId)) {
      return res.status(400).json({ error: 'Invalid entity id' });
    }

    const scope = await resolveAuditTenantScope(req.user.tenantId);
    if (!scope) {
      return res.status(403).json({ error: 'Invalid audit tenant scope', code: 'AUDIT_SCOPE_INVALID' });
    }

    const logs = await prisma.auditLog.findMany({
      where: auditTenantWhere(scope, {
        entity: req.params.entity,
        entityId,
      }),
      orderBy: { createdAt: 'desc' },
    });

    const tz = await resolveViewerTZ(req, scope);
    const visibleLogs = attachTenantAuditActors(
      logs,
      await loadTenantAuditActors(logs.map((log) => log.userId), scope),
    );
    res.json({
      logs: visibleLogs.map((log) => decorateRow(log, tz)),
      entity: req.params.entity,
      entityId,
      viewerTimezone: tz,
    });
  } catch (err) {
    console.error('[AuditViewer] Entity trail error:', err);
    res.status(500).json({ error: 'Failed to fetch entity audit trail' });
  }
});

// CSV escaping — wraps in quotes and doubles internal quotes
function csvCell(value) {
  if (value === null || value === undefined) return '';
  const s = String(value);
  if (/[",\n\r]/.test(s)) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

// GET /export.csv — CSV export of filtered audit logs (capped at 10k rows)
router.get('/export.csv', async (req, res) => {
  try {
    // #665: validate date range BEFORE building the where-clause.
    const dv = validateDateRange({ from: req.query.from, to: req.query.to });
    if (dv.error) return res.status(dv.error.status).json(dv.error);

    const scope = await resolveAuditTenantScope(req.user.tenantId);
    if (!scope) {
      return res.status(403).json({ error: 'Invalid audit tenant scope', code: 'AUDIT_SCOPE_INVALID' });
    }

    const where = buildWhere(req, scope);
    const logs = await prisma.auditLog.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      take: 10000,
    });
    const visibleLogs = attachTenantAuditActors(
      logs,
      await loadTenantAuditActors(logs.map((log) => log.userId), scope),
    );

    // #387: CSV gets BOTH the raw UTC timestamp (machine-friendly, sortable
    // in Excel) AND the viewer-TZ-rendered form with a label (human-friendly,
    // forensic-clear). Existing column order preserved so downstream parsers
    // that hard-coded a 0-indexed offset stay green; the new column appends
    // at the end alongside the existing trailing Details column shift would
    // break those, so we slot Timestamp(local) AFTER Timestamp.
    const tz = await resolveViewerTZ(req, scope);
    const isGeneric = scope.vertical === 'generic';
    const header = isGeneric
      ? ['ID', 'Date and Time', 'Performed By', 'Action', 'Record', 'What Happened']
      : ['ID', 'Timestamp', 'TimestampLocal', 'Action', 'Entity', 'EntityId', 'UserName', 'UserEmail', 'Details'];
    const rows = visibleLogs.map(l => {
      if (isGeneric) {
        const sensitive = /PII_DISCLOSED|SENSITIVE|DISCLOSED$/i.test(String(l.action || ''));
        return [
          l.id,
          l.createdAt ? formatInTenantTZ(l.createdAt, tz) : '',
          l.user?.name || l.user?.email || 'System',
          pdfAuditAction(l.action),
          `${pdfAuditLabel(l.entity) || 'Record'}${sensitive || l.entityId == null ? '' : ` #${l.entityId}`}`,
          pdfAuditSummary(l),
        ].map(csvCell).join(',');
      }
      return [
        l.id,
        l.createdAt ? new Date(l.createdAt).toISOString() : '',
        l.createdAt ? formatInTenantTZ(l.createdAt, tz) : '',
        l.action,
        l.entity,
        l.entityId ?? '',
        l.user ? l.user.name : '',
        l.user ? l.user.email : '',
        visibleAuditDetails(l.details) || '',
      ].map(csvCell).join(',');
    });

    const csv = `\uFEFF${[header.join(','), ...rows].join('\r\n')}`;

    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename=audit-log.csv');
    res.send(csv);
  } catch (err) {
    console.error('[AuditViewer] CSV export error:', err);
    res.status(500).json({ error: 'Failed to export audit logs' });
  }
});

// Generic CRM: a readable audit trail for review and sharing.
router.get('/export.pdf', async (req, res) => {
  try {
    const dv = validateDateRange({ from: req.query.from, to: req.query.to });
    if (dv.error) return res.status(dv.error.status).json(dv.error);
    const scope = await resolveAuditTenantScope(req.user.tenantId);
    if (!scope) return res.status(403).json({ error: 'Invalid audit tenant scope', code: 'AUDIT_SCOPE_INVALID' });
    if (scope.vertical !== 'generic') return res.status(404).json({ error: 'PDF audit export is unavailable', code: 'UNSUPPORTED_VERTICAL' });

    const logs = await prisma.auditLog.findMany({ where: buildWhere(req, scope), orderBy: { createdAt: 'desc' }, take: 10000 });
    const visibleLogs = attachTenantAuditActors(logs, await loadTenantAuditActors(logs.map(log => log.userId), scope));
    const tz = await resolveViewerTZ(req, scope);
    const doc = new PDFDocument({ size: 'A4', margin: 48, bufferPages: true });
    const chunks = [];
    doc.on('data', chunk => chunks.push(chunk));
    const completed = new Promise((resolve, reject) => {
      doc.on('end', () => resolve(Buffer.concat(chunks)));
      doc.on('error', reject);
    });

    doc.font('Helvetica-Bold').fontSize(18).fillColor('#172554').text('Audit Log');
    doc.font('Helvetica').fontSize(9).fillColor('#475569').text(`Generic CRM  |  ${visibleLogs.length} events  |  Generated ${new Date().toISOString()}`);
    const filters = [req.query.entity && `Entity: ${req.query.entity}`, req.query.action && `Action: ${req.query.action}`, req.query.from && `From: ${req.query.from}`, req.query.to && `To: ${req.query.to}`].filter(Boolean);
    if (filters.length) doc.text(filters.join('  |  '), { width: 495 });
    doc.moveDown(1);
    if (!visibleLogs.length) doc.fontSize(11).fillColor('#475569').text('No audit events match these filters.');

    for (const log of visibleLogs) {
      const actor = log.user?.name || log.user?.email || 'System';
      const timestamp = log.createdAt ? formatInTenantTZ(log.createdAt, tz) : 'Unknown time';
      const sensitive = /PII_DISCLOSED|SENSITIVE|DISCLOSED$/i.test(String(log.action || ''));
      const record = [pdfAuditLabel(log.entity) || 'Record', sensitive || log.entityId == null ? '' : `#${log.entityId}`].filter(Boolean).join(' ');
      const detail = pdfAuditSummary(log);
      const heading = `${pdfAuditAction(log.action)}  |  ${record}`;
      const cardHeight = 54 + doc.heightOfString(detail, { width: 475, fontSize: 9 });
      if (doc.y + cardHeight > doc.page.height - 65) doc.addPage();
      const top = doc.y;
      doc.rect(48, top, 499, cardHeight).fill('#f8fafc');
      doc.fillColor('#172554').font('Helvetica-Bold').fontSize(10).text(heading, 58, top + 8, { width: 475 });
      doc.fillColor('#475569').font('Helvetica').fontSize(8).text(`${timestamp}  |  ${actor}`, 58, top + 24, { width: 475 });
      doc.fillColor('#1e293b').fontSize(9).text(detail, 58, top + 39, { width: 475 });
      doc.y = top + cardHeight + 8;
    }
    const pageCount = doc.bufferedPageRange().count;
    for (let page = 0; page < pageCount; page += 1) {
      doc.switchToPage(page);
      doc.font('Helvetica').fontSize(8).fillColor('#64748b').text(`Page ${page + 1} of ${pageCount}`, 48, doc.page.height - 36, { width: 499, align: 'right' });
    }
    doc.end();
    const pdf = await completed;
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', 'attachment; filename=audit-log.pdf');
    return res.send(pdf);
  } catch (err) {
    console.error('[AuditViewer] PDF export error:', err);
    return res.status(500).json({ error: 'Failed to export audit logs as PDF' });
  }
});

module.exports = router;
