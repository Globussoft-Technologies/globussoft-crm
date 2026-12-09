// Wave 7 Agent A — Service Catalogue depth (PRD Gap §10 item 1).
//
// Tenant-scoped CRUD for the new ServiceCategory taxonomy. Mounted under
// /api/wellness/service-categories so the URL space mirrors the existing
// /api/wellness/product-categories surface (routes/inventory.js).
//
// All endpoints require admin or manager wellnessRole — operational config,
// not PHI. Tenant scope inherits from req.user.tenantId via tenantWhere.
// Record every service-category mutation in the tenant audit log.

const express = require("express");
const prisma = require("../lib/prisma");
const { writeAudit, diffFields } = require("../lib/audit");
const { requirePermission } = require("../middleware/requirePermission");

const router = express.Router();

const tenantWhere = (req, extra = {}) => ({ tenantId: req.user.tenantId, ...extra });
const WELLNESS_PERMISSION_OPTIONS = { wellnessTenantRequired: true };
const canCreateCategory = requirePermission("wellness_service_categories", "write", WELLNESS_PERMISSION_OPTIONS);
const canUpdateCategory = requirePermission("wellness_service_categories", "update", WELLNESS_PERMISSION_OPTIONS);
const canDeleteCategory = requirePermission("wellness_service_categories", "delete", WELLNESS_PERMISSION_OPTIONS);

// ── ServiceCategory CRUD ───────────────────────────────────────────

// Slim-shape opt-in (#920 slice 48): when called with ?fields=summary,
// the handler drops the `_count.{services, children}` nested aggregate
// from the Prisma query and ships only the slim picker columns
// (id, name, parentId, displayOrder, isActive). Useful for the wellness
// service-form category picker / autocomplete that needs label+ordering
// only, NOT the per-row child/service tallies the admin index renders.
// Existing callers (no ?fields, or any non-exact value) keep the full
// _count include shape unchanged. Same strict opt-in pattern as
// routes/canned_responses.js + routes/sla.js + routes/ab_tests.js
// (slices 1-45).
router.get("/", async (req, res) => {
  // List is OPEN to any authenticated tenant user (the picker on the
  // wellness service form needs to read the list — no admin gate).
  try {
    const where = tenantWhere(req);
    if (req.query.isActive === "true") where.isActive = true;
    if (req.query.isActive === "false") where.isActive = false;
    const isSummary = req.query.fields === "summary";
    const paginated = req.query.page !== undefined || req.query.pageSize !== undefined;
    const page = Math.max(1, parseInt(req.query.page, 10) || 1);
    const pageSize = Math.min(200, Math.max(1, parseInt(req.query.pageSize, 10) || 20));
    const q = typeof req.query.q === "string" ? req.query.q.trim() : "";
    if (q) {
      where.OR = [
        { name: { contains: q } },
        { parent: { is: { name: { contains: q } } } },
      ];
    }
    const findManyArgs = {
      where,
      orderBy: [{ displayOrder: "asc" }, { name: "asc" }, { id: "asc" }],
    };
    if (isSummary) {
      findManyArgs.select = {
        id: true,
        name: true,
        parentId: true,
        displayOrder: true,
        isActive: true,
      };
    } else {
      findManyArgs.include = paginated
        ? {
            parent: { select: { id: true, name: true } },
            _count: { select: { services: true, children: true } },
          }
        : { _count: { select: { services: true, children: true } } };
    }
    if (paginated) {
      findManyArgs.skip = (page - 1) * pageSize;
      findManyArgs.take = pageSize;
      const [items, total] = await prisma.$transaction([
        prisma.serviceCategory.findMany(findManyArgs),
        prisma.serviceCategory.count({ where }),
      ]);
      return res.json({ data: items, total, page, pageSize });
    }
    const items = await prisma.serviceCategory.findMany(findManyArgs);
    res.json(items);
  } catch (e) {
    console.error("[service-categories] list error:", e.message);
    res.status(500).json({ error: "Failed to list service categories" });
  }
});

router.post("/", canCreateCategory, async (req, res) => {
  try {
    const { name, parentId, displayOrder, isActive, imageUrl, color, description } = req.body;
    if (!name || typeof name !== "string" || !name.trim()) {
      return res.status(400).json({ error: "name is required", code: "NAME_REQUIRED" });
    }
    if (parentId !== undefined && parentId !== null) {
      const parent = await prisma.serviceCategory.findFirst({
        where: tenantWhere(req, { id: parseInt(parentId) }),
      });
      if (!parent) return res.status(400).json({ error: "parentId does not exist in this tenant", code: "PARENT_NOT_FOUND" });
    }
    // (tenantId, name) is unique. Catch the Prisma P2002 + map to a friendly 409.
    try {
      const cat = await prisma.serviceCategory.create({
        data: {
          name: name.trim(),
          parentId: parentId ? parseInt(parentId) : null,
          displayOrder: typeof displayOrder === "number" ? displayOrder : 0,
          isActive: isActive !== false,
          imageUrl: imageUrl || null,
          color: color || null,
          description: description || null,
          tenantId: req.user.tenantId,
        },
      });
      await writeAudit("ServiceCategory", "CREATE", cat.id, req.user.userId, req.user.tenantId, {
        name: cat.name,
        parentId: cat.parentId,
      });
      res.status(201).json(cat);
    } catch (err) {
      if (err && err.code === "P2002") {
        return res.status(409).json({ error: "category name already exists in this tenant", code: "DUPLICATE_NAME" });
      }
      throw err;
    }
  } catch (e) {
    console.error("[service-categories] create error:", e.message);
    res.status(500).json({ error: "Failed to create service category" });
  }
});

router.put("/:id", canUpdateCategory, async (req, res) => {
  try {
    const id = parseInt(req.params.id);
    if (Number.isNaN(id)) return res.status(400).json({ error: "invalid id" });
    const existing = await prisma.serviceCategory.findFirst({ where: tenantWhere(req, { id }) });
    if (!existing) return res.status(404).json({ error: "Service category not found" });

    const data = {};
    const allowed = ["name", "parentId", "displayOrder", "isActive", "imageUrl", "color", "description"];
    for (const k of allowed) if (req.body[k] !== undefined) data[k] = req.body[k];
    // Normalize empty strings to null for nullable fields.
    if (data.imageUrl === "") data.imageUrl = null;
    if (data.color === "") data.color = null;
    if (data.description === "") data.description = null;

    if (data.parentId === id) {
      return res.status(400).json({ error: "category cannot be its own parent", code: "PARENT_SELF_REFERENCE" });
    }
    if (data.parentId !== undefined && data.parentId !== null) {
      const parent = await prisma.serviceCategory.findFirst({
        where: tenantWhere(req, { id: parseInt(data.parentId) }),
      });
      if (!parent) return res.status(400).json({ error: "parentId does not exist in this tenant", code: "PARENT_NOT_FOUND" });
      data.parentId = parseInt(data.parentId);
    }
    if (typeof data.name === "string") data.name = data.name.trim();

    try {
      const updated = await prisma.serviceCategory.update({ where: { id }, data });
      const changes = diffFields(existing, updated, Object.keys(data));
      if (Object.keys(changes).length > 0) {
        await writeAudit("ServiceCategory", "UPDATE", id, req.user.userId, req.user.tenantId, { changedFields: changes });
      }
      res.json(updated);
    } catch (err) {
      if (err && err.code === "P2002") {
        return res.status(409).json({ error: "category name already exists in this tenant", code: "DUPLICATE_NAME" });
      }
      throw err;
    }
  } catch (e) {
    console.error("[service-categories] update error:", e.message);
    res.status(500).json({ error: "Failed to update service category" });
  }
});

router.delete("/:id", canDeleteCategory, async (req, res) => {
  try {
    const id = parseInt(req.params.id);
    if (Number.isNaN(id)) return res.status(400).json({ error: "invalid id" });
    const existing = await prisma.serviceCategory.findFirst({ where: tenantWhere(req, { id }) });
    if (!existing) return res.status(404).json({ error: "Service category not found" });

    // Service.categoryId uses onDelete: SetNull — services keep working,
    // they just lose the FK. Children re-parent to root.
    await prisma.serviceCategory.delete({ where: { id } });
    await writeAudit("ServiceCategory", "DELETE", id, req.user.userId, req.user.tenantId, { name: existing.name });
    res.status(204).send();
  } catch (e) {
    console.error("[service-categories] delete error:", e.message);
    res.status(500).json({ error: "Failed to delete service category" });
  }
});

module.exports = router;
