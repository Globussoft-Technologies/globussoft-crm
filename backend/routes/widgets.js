/**
 * Widget catalogue + the per-user "my widgets" endpoint.
 *
 * Routes:
 *   GET /api/widgets/catalog — returns the static widget metadata so the
 *      frontend can render the configurator (RolesAdmin) and the /home
 *      dashboard's widget chrome (titles, descriptions, categories).
 *      Mirrors /api/roles/catalog's permission-catalog endpoint pattern.
 *
 *   GET /api/widgets/me — returns the signed-in user's effective widget
 *      layout, intersected with their permissions. Each entry:
 *        { widgetKey, position, isEnabled, settings, meta: { title, ... } }
 *      Widgets the user lacks a required permission for are stripped here
 *      (defence in depth against an out-of-date RoleWidget row). The list
 *      is sorted by position. OWNER short-circuits to "all enabled
 *      widgets, no per-role layout" because OWNER bypasses permissions
 *      and isn't tenant-scoped.
 *
 * Per-role layout CRUD lives on /api/roles/:id/widgets (in routes/roles.js)
 * — same as PermissionsModal lives next to /api/roles/:id/permissions there.
 */

const express = require('express');
const router = express.Router();
const prisma = require('../lib/prisma');
const { verifyToken } = require('../middleware/auth');
const { getCatalogForVertical, getWidget } = require('../lib/widgetCatalog');
const { getUserPermissions } = require('../middleware/requirePermission');

// Resolve the requesting tenant's vertical (wellness | travel | generic).
// Used by /catalog + /me to filter out cross-vertical widgets so a
// travel-tenant admin's configurator doesn't show wellness clinical
// widgets and vice-versa. DB blip → null; callers fail closed rather than
// returning the union catalog.
async function resolveTenantVertical(req) {
  try {
    const tenant = await prisma.tenant.findUnique({
      where: { id: req.user.tenantId },
      select: { vertical: true },
    });
    return tenant?.vertical || null;
  } catch (err) {
    console.error('[widgets] tenant vertical lookup failed:', err && err.message);
    return null;
  }
}

// Public-ish: any logged-in user can read the catalogue (it's UI metadata,
// nothing tenant-sensitive). This matches /api/roles/catalog which is also
// readable by anyone with roles.read.
//
// Vertical-aware (Phase 1, 2026-06-15): a travel tenant only sees travel
// + cross-vertical widgets; a wellness tenant only sees wellness + cross-
// vertical. Drives the Roles → Widgets configurator modal in RolesAdmin.
router.get('/catalog', verifyToken, async (req, res) => {
  const vertical = await resolveTenantVertical(req);
  if (!vertical) {
    return res.status(503).json({
      error: 'Tenant vertical is unavailable',
      code: 'TENANT_VERTICAL_UNAVAILABLE',
    });
  }
  const catalog = getCatalogForVertical(vertical);
  const categories = Array.from(new Set(catalog.map((w) => w.category)));
  res.json({ catalog, categories, vertical });
});

// GET /api/widgets/me — what should this user see on /home?
router.get('/me', verifyToken, async (req, res) => {
  try {
    const vertical = await resolveTenantVertical(req);
    if (!vertical) {
      return res.status(503).json({
        error: 'Tenant vertical is unavailable',
        code: 'TENANT_VERTICAL_UNAVAILABLE',
      });
    }

    // OWNER bypasses permission checks elsewhere; surface every enabled
    // widget in catalogue order so they can preview the full dashboard.
    // Vertical-aware (Phase 1): OWNER on a travel tenant previews travel
    // widgets, on wellness previews wellness — mirrors what real role-
    // scoped users will see in their configurator.
    if (req.user.isOwner) {
      const list = getCatalogForVertical(vertical);
      const all = list.map((w, idx) => ({
        widgetKey: w.key,
        position: idx * 10,
        isEnabled: true,
        settings: null,
        meta: { title: w.title, description: w.description, category: w.category },
      }));
      return res.json({ widgets: all });
    }

    // Resolve the user's primary role. /home is a single-role surface;
    // multi-role users get their oldest assignment's widgets (orderBy
    // assignedAt asc) for stability, but per the single-role-per-user
    // contract this should always be one row.
    const userRole = await prisma.userRole.findFirst({
      where: {
        userId: req.user.userId,
        role: {
          OR: [{ tenantId: req.user.tenantId }, { tenantId: null }],
        },
      },
      include: { role: { include: { widgets: true } } },
      orderBy: { assignedAt: 'desc' },
    });

    let rows = [];
    let hasSavedLayout = false;
    if (userRole && userRole.role && Array.isArray(userRole.role.widgets)) {
      hasSavedLayout = userRole.role.widgets.length > 0;
      rows = userRole.role.widgets.filter((w) => w.isEnabled !== false);
    }

    const verticalCatalog = getCatalogForVertical(vertical);
    // Generic CRM roles created before role-widget layouts existed have no
    // saved rows. Their default is the complete Generic dashboard catalog,
    // matching newly-created roles. Once a layout is saved, its persisted
    // rows remain authoritative and can be reordered or pared back.
    if (vertical === 'generic' && userRole?.role && !hasSavedLayout) {
      rows = verticalCatalog.map((widget, index) => ({
        widgetKey: widget.key,
        position: (index + 1) * 10,
        isEnabled: true,
        settings: null,
      }));
    }

    // Intersect with this user's effective permissions. A widget whose
    // catalogue entry requires `patients.read` but the user lacks it is
    // dropped here — protects against a stale RoleWidget row after perms
    // were pared back via the matrix UI.
    // Generic widgets are the same KPI sections already exposed by the
    // permission-gated /dashboard page. The saved role layout decides which
    // of those sections appear; requiring deals.read again incorrectly left
    // fully configured generic roles with only the contacts card.
    const verticalWidgetKeys = new Set(
      verticalCatalog.map((widget) => widget.key),
    );
    const userPerms = await getUserPermissions(req.user.tenantId, req.user.userId);
    const permittedCatalog = verticalCatalog.filter((meta) =>
      meta.requiredPermissions.every(({ module, action }) => userPerms.has(`${module}.${action}`)),
    );

    const filtered = rows
      .map((row) => {
        const meta = getWidget(row.widgetKey);
        if (!meta) return null; // catalogue removed this widget
        const ok = verticalWidgetKeys.has(row.widgetKey)
      && meta.requiredPermissions.every(({ module, action }) => userPerms.has(`${module}.${action}`));
        if (!ok) return null;
        return {
          widgetKey: row.widgetKey,
          position: row.position,
          isEnabled: row.isEnabled,
          settings: row.settings || null,
          meta: { title: meta.title, description: meta.description, category: meta.category },
        };
      })
      .filter(Boolean)
      .sort((a, b) => a.position - b.position);

    res.json({ widgets: filtered, permittedWidgets: permittedCatalog.map((meta) => ({ key: meta.key, title: meta.title, description: meta.description, category: meta.category })), role: userRole?.role ? { id: userRole.role.id, key: userRole.role.key, name: userRole.role.name } : null });
  } catch (err) {
    console.error('[widgets/me] error:', err);
    res.status(500).json({ error: 'Failed to load widget layout' });
  }
});

// Replace the signed-in user's primary role dashboard layout. Dashboard
// customization is intentionally role-wide, but only widgets granted by the
// role's permissions may be saved.
router.put('/me', verifyToken, async (req, res) => {
  try {
    const { widgets } = req.body || {};
    if (!Array.isArray(widgets)) {
      return res.status(400).json({ error: 'widgets must be an array', code: 'INVALID_WIDGETS' });
    }
    const vertical = await resolveTenantVertical(req);
    if (!vertical) return res.status(503).json({ error: 'Tenant vertical is unavailable', code: 'TENANT_VERTICAL_UNAVAILABLE' });
    const userRole = await prisma.userRole.findFirst({
      where: { userId: req.user.userId, role: { OR: [{ tenantId: req.user.tenantId }, { tenantId: null }] } },
      include: { role: { include: { widgets: true } } },
      orderBy: { assignedAt: 'desc' },
    });
    if (!userRole?.role) return res.status(403).json({ error: 'No dashboard role is assigned', code: 'ROLE_REQUIRED' });

    const userPerms = await getUserPermissions(req.user.tenantId, req.user.userId);
    const allowed = new Set(getCatalogForVertical(vertical)
      .filter((meta) => meta.requiredPermissions.every(({ module, action }) => userPerms.has(`${module}.${action}`)))
      .map((meta) => meta.key));
    const seen = new Set();
    const normalized = [];
    for (const [index, widget] of widgets.entries()) {
      if (!widget || typeof widget.widgetKey !== 'string' || !allowed.has(widget.widgetKey)) {
        return res.status(403).json({ error: 'Widget is not available to this role', code: 'WIDGET_NOT_PERMITTED' });
      }
      if (seen.has(widget.widgetKey)) continue;
      seen.add(widget.widgetKey);
      let settings = null;
      if (widget.settings != null) {
        try { settings = typeof widget.settings === 'string' ? widget.settings.slice(0, 4000) : JSON.stringify(widget.settings).slice(0, 4000); }
        catch { return res.status(400).json({ error: 'Widget settings are invalid', code: 'INVALID_WIDGET_SETTINGS' }); }
      }
      normalized.push({ roleId: userRole.role.id, widgetKey: widget.widgetKey, position: Number.isFinite(widget.position) ? Math.floor(widget.position) : index * 10, isEnabled: widget.isEnabled !== false, settings });
    }
    await prisma.$transaction([
      prisma.roleWidget.deleteMany({ where: { roleId: userRole.role.id } }),
      ...(normalized.length ? [prisma.roleWidget.createMany({ data: normalized })] : []),
    ]);
    res.json({ ok: true, widgets: normalized });
  } catch (err) {
    console.error('[widgets/me] save error:', err);
    res.status(500).json({ error: 'Failed to save widget layout', code: 'WIDGET_LAYOUT_SAVE_FAILED' });
  }
});

module.exports = router;
