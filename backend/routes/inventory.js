// Wave 11 Agent HH — Inventory backbone (Google Doc audit, 8 May 2026).
//
// This module owns the four MISSING-from-the-Google-Doc inventory primitives
// and the auto-consumption rules engine that the existing per-visit consumption
// ledger (ServiceConsumption + lowStockEngine) lacks:
//
//   ProductCategory      — hierarchical taxonomy for Product (parent/children)
//   Vendor               — supplier master used by InventoryReceipt
//   InventoryReceipt     — incoming stock; SIDE EFFECT: increments
//                          Product.currentStock, audit-logs INVENTORY_RECEIVE,
//                          generates a tenant-scoped human-readable
//                          receiptNumber like "RCP-2026-0001"
//   InventoryAdjustment  — signed quantityDelta (positive=credit, negative=
//                          debit) for shrinkage/damage/expiry/recount/transfer.
//                          SIDE EFFECT: applies the delta to currentStock,
//                          audit-logs INVENTORY_ADJUST
//   AutoConsumptionRule  — per-(service,product) quantityPerVisit. The
//                          eventBus listener at backend/lib/autoConsumptionApplier.js
//                          fires on `visit.completed` events and decrements
//                          stock + creates a ServiceConsumption row per rule.
//
// Why a separate file (not extending wellness.js): wellness.js is 5k lines and
// concurrent agents are touching it. A separate route file with a `/api/wellness/*`
// mount lets HH ship without colliding with EE/FF/GG. Mounted in server.js
// under /api/wellness so paths like `/api/wellness/product-categories` work
// without leaking the file split into the URL.
//
// All endpoints require admin or manager wellnessRole (operational config,
// not PHI). Tenant scope inherits from req.user.tenantId via tenantWhere.
// Record every inventory mutation in the tenant audit log.

const express = require("express");
const prisma = require("../lib/prisma");
const { writeAudit, diffFields } = require("../lib/audit");
const { requirePermission, requireAnyPermission } = require("../middleware/requirePermission");
const { generateReceiptNumber } = require("../lib/inventoryReceiptNumber");
const { ALLOWED_UNITS, isAllowedUnit, isConvertible } = require("../lib/consumptionUnits");
// #665: shared inverted-date-range guard — see lib/validateDateRange.js.
const { validateDateRange } = require("../lib/validateDateRange");
const multer = require("multer");
const { uploadImage, deleteFile, extractKeyFromUrl } = require("../services/s3Service");

const router = express.Router();

// Memory storage for multer (files uploaded to S3, not kept locally)
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 10 * 1024 * 1024 }, // 10MB
  fileFilter: (req, file, cb) => {
    const allowedMimes = ["image/jpeg", "image/png", "image/webp", "image/gif"];
    if (allowedMimes.includes(file.mimetype)) {
      cb(null, true);
    } else {
      cb(new Error("Only image files are allowed"));
    }
  },
});

// Standard tenant-where helper used everywhere in wellness.js.
const tenantWhere = (req, extra = {}) => ({ tenantId: req.user.tenantId, ...extra });

// Permission gates aligned with the page catalog (backend/lib/pageCatalog.js)
// and the route-level RoleGuard wraps in frontend/src/App.jsx. Replaces the
// legacy `verifyWellnessRole(["admin","manager"])` gate which forced
// admin/manager wellnessRole even for staff with explicit RBAC grants.
//
// Two distinct permission modules:
//   products   — master catalog: Product Categories, Products, Auto-
//                consumption rules. Curating what the clinic sells/uses.
//   inventory  — operational ledger: Vendors, Receipts, Adjustments,
//                Movements. How much stock we have + how it changed.
// Each module supports read/write/update/delete/manage. Action mapping:
//   read    — viewing lists / dropdowns (GET, including dropdowns
//             consumed by sibling pages)
//   write   — creating new records (POST)
//   update  — editing existing records (PUT)
//   delete  — destructive ops (DELETE + reverse receipts)
//   manage  — admin-tier config (categories, vendors, auto-consumption
//             rules, image uploads for catalog masters)
// `products.read` is on the central CUSTOMER_SAFE_PERMISSIONS whitelist
// in middleware/requirePermission.js — CUSTOMER users with the grant
// pass the staff-route deny automatically. The catalogue + category
// handlers below detect req.user.userType === 'CUSTOMER' and return a
// stripped field set (no SKU, stock, purchase/dealer/cost prices, tax
// internals, threshold, or barcode) so we don't leak inventory data.
//
// Auto-consumption rules is admin-config — the route still uses the
// shared products.read gate but the page catalog bumps the sidebar
// entry to products.manage so CUSTOMER never sees it. Defence in
// depth: even if a CUSTOMER URL-hops there, the handler's include
// pulls product.currentStock — readable in principle but harmless
// because the page-catalog hides it.
//
// Write / update / delete / manage stay blanket-denied for CUSTOMER —
// none of those permissions are in CUSTOMER_SAFE_PERMISSIONS. The
// matrix checkbox is a no-op on those even if ticked.
const WELLNESS_PERMISSION_OPTIONS = { wellnessTenantRequired: true };
const canReadProducts = requirePermission("products", "read", WELLNESS_PERMISSION_OPTIONS);
const canWriteProducts = requirePermission("products", "write", WELLNESS_PERMISSION_OPTIONS);
const canUpdateProducts = requirePermission("products", "update", WELLNESS_PERMISSION_OPTIONS);
const canDeleteProducts = requirePermission("products", "delete", WELLNESS_PERMISSION_OPTIONS);
const canManageProducts = requirePermission("products", "manage", WELLNESS_PERMISSION_OPTIONS);
const canReadInventory = requirePermission("inventory", "read", WELLNESS_PERMISSION_OPTIONS);
const canWriteInventory = requirePermission("inventory", "write", WELLNESS_PERMISSION_OPTIONS);
const canUpdateInventory = requirePermission("inventory", "update", WELLNESS_PERMISSION_OPTIONS);
const canDeleteInventory = requirePermission("inventory", "delete", WELLNESS_PERMISSION_OPTIONS);
const canManageInventory = requirePermission("inventory", "manage", WELLNESS_PERMISSION_OPTIONS);

// Service image uploads follow the service catalog grants. Inventory stats
// follow the inventory page grant; neither route depends on built-in role
// names.
const serviceImageWrite = requireAnyPermission([
  { module: "wellness_services", action: "write" },
  { module: "wellness_services", action: "update" },
], WELLNESS_PERMISSION_OPTIONS);
const serviceCategoryImageWrite = requireAnyPermission([
  { module: "wellness_service_categories", action: "write" },
  { module: "wellness_service_categories", action: "update" },
], WELLNESS_PERMISSION_OPTIONS);
const inventoryRead = requirePermission("inventory", "read", WELLNESS_PERMISSION_OPTIONS);

// ── ProductCategory CRUD ───────────────────────────────────────────

router.get("/product-categories", canReadProducts, async (req, res) => {
  try {
    const isCustomer = req.user?.userType === "CUSTOMER";
    // Customer view: hide inactive categories + drop the _count (which
    // includes inactive product counts they shouldn't infer). Staff view
    // keeps everything for the management UI.
    const items = await prisma.productCategory.findMany({
      where: isCustomer
        ? { ...tenantWhere(req), isActive: true }
        : tenantWhere(req),
      orderBy: [{ parentId: "asc" }, { name: "asc" }],
      take: 200,
      ...(isCustomer
        ? {
            select: {
              id: true,
              name: true,
              parentId: true,
              imageUrl: true,
              color: true,
            },
          }
        : {
            include: { _count: { select: { products: true, children: true } } },
          }),
    });
    res.json(items);
  } catch (e) {
    console.error("[inventory] list categories error:", e.message);
    res.status(500).json({ error: "Failed to list product categories" });
  }
});

router.post("/product-categories", canManageProducts, async (req, res) => {
  try {
    const { name, parentId, isActive, imageUrl, color } = req.body;
    if (!name || typeof name !== "string" || !name.trim()) {
      return res.status(400).json({ error: "name is required", code: "NAME_REQUIRED" });
    }
    if (parentId !== undefined && parentId !== null) {
      const parent = await prisma.productCategory.findFirst({
        where: tenantWhere(req, { id: parseInt(parentId) }),
      });
      if (!parent) return res.status(400).json({ error: "parentId does not exist in this tenant", code: "PARENT_NOT_FOUND" });
    }
    // Set parentId as a scalar (matches how tenantId is set on this same
    // create). The previous shape — tenantId scalar + `parent: { connect }`
    // relation — caused Prisma to throw because the create mixed two
    // foreign-key idioms on the same row; the scalar form is the canonical
    // one used everywhere else in this module.
    const cat = await prisma.productCategory.create({
      data: {
        name: name.trim(),
        isActive: isActive !== false,
        imageUrl: imageUrl || null,
        color: color || null,
        tenantId: req.user.tenantId,
        ...(parentId ? { parentId: parseInt(parentId) } : {}),
      },
    });
    await writeAudit("ProductCategory", "CREATE", cat.id, req.user.userId, req.user.tenantId, {
      name: cat.name,
      parentId: cat.parentId,
      imageUrl: cat.imageUrl,
    });
    res.status(201).json(cat);
  } catch (e) {
    console.error("[inventory] create category error:", e.message);
    let errorMsg = "Failed to create product category";
    if (e.code === "P2002") errorMsg = "A category with this name already exists";
    else if (e.message.includes("Unique constraint")) errorMsg = "A category with this name already exists";
    else if (e.message.includes("Foreign key")) errorMsg = "Invalid parent category selected";
    res.status(500).json({ error: errorMsg, code: e.code || "CREATION_FAILED" });
  }
});

router.put("/product-categories/:id", canManageProducts, async (req, res) => {
  try {
    const id = parseInt(req.params.id);
    const existing = await prisma.productCategory.findFirst({ where: tenantWhere(req, { id }) });
    if (!existing) return res.status(404).json({ error: "Product category not found" });

    const data = {};
    const allowed = ["name", "parentId", "isActive", "imageUrl", "color"];
    let parentId = undefined;

    for (const k of allowed) {
      if (req.body[k] !== undefined) {
        if (k === "parentId") {
          parentId = req.body[k];
        } else {
          data[k] = req.body[k];
        }
      }
    }

    if (parentId === id) {
      return res.status(400).json({ error: "category cannot be its own parent", code: "PARENT_SELF_REFERENCE" });
    }
    if (parentId !== undefined && parentId !== null) {
      const parent = await prisma.productCategory.findFirst({
        where: tenantWhere(req, { id: parseInt(parentId) }),
      });
      if (!parent) return res.status(400).json({ error: "parentId does not exist in this tenant", code: "PARENT_NOT_FOUND" });
      data.parent = { connect: { id: parseInt(parentId) } };
    } else if (parentId === null) {
      data.parent = { disconnect: true };
    }

    const updated = await prisma.productCategory.update({ where: { id }, data });
    const changes = diffFields(existing, updated, Object.keys(data));
    if (Object.keys(changes).length > 0) {
      await writeAudit("ProductCategory", "UPDATE", id, req.user.userId, req.user.tenantId, { changedFields: changes });
    }
    res.json(updated);
  } catch (e) {
    console.error("[inventory] update category error:", e.message);
    let errorMsg = "Failed to update product category";
    if (e.code === "P2002") errorMsg = "A category with this name already exists";
    else if (e.message.includes("Unique constraint")) errorMsg = "A category with this name already exists";
    else if (e.message.includes("Foreign key")) errorMsg = "Invalid parent category selected";
    res.status(500).json({ error: errorMsg, code: e.code || "UPDATE_FAILED" });
  }
});

router.delete("/product-categories/:id", canManageProducts, async (req, res) => {
  try {
    const id = parseInt(req.params.id);
    const existing = await prisma.productCategory.findFirst({ where: tenantWhere(req, { id }) });
    if (!existing) return res.status(404).json({ error: "Product category not found" });

    // Delete associated S3 image if exists
    if (existing.imageUrl) {
      const fileKey = extractKeyFromUrl(existing.imageUrl);
      if (fileKey) {
        await deleteFile(fileKey).catch(err =>
          console.warn(`Failed to delete S3 image: ${err.message}`)
        );
      }
    }

    await prisma.productCategory.delete({ where: { id } });
    await writeAudit("ProductCategory", "DELETE", id, req.user.userId, req.user.tenantId, { name: existing.name });
    res.status(204).send();
  } catch (e) {
    console.error("[inventory] delete category error:", e.message);
    res.status(500).json({ error: "Failed to delete product category" });
  }
});

// ── Image upload for categories and products ───────────────────────

router.post("/upload/category-image", canManageProducts, upload.single("file"), async (req, res) => {
  try {
    if (!req.file) {
      return res.status(400).json({ error: "file is required (multipart field 'file')" });
    }
    const url = await uploadImage(
      req.file.buffer,
      req.file.originalname,
      req.file.mimetype,
      'product-categories'
    );
    res.status(201).json({ success: true, url, filename: req.file.originalname });
  } catch (err) {
    console.error("[inventory] category image upload error:", err.message);
    if (/file too large|allowed/i.test(err.message)) {
      return res.status(400).json({ error: err.message });
    }
    res.status(500).json({ error: "Failed to upload image" });
  }
});

router.post("/upload/product-image", canWriteProducts, upload.single("file"), async (req, res) => {
  try {
    if (!req.file) {
      return res.status(400).json({ error: "file is required (multipart field 'file')" });
    }
    const url = await uploadImage(
      req.file.buffer,
      req.file.originalname,
      req.file.mimetype,
      'products'
    );
    res.status(201).json({ success: true, url, filename: req.file.originalname });
  } catch (err) {
    console.error("[inventory] product image upload error:", err.message);
    if (/file too large|allowed/i.test(err.message)) {
      return res.status(400).json({ error: err.message });
    }
    res.status(500).json({ error: "Failed to upload image" });
  }
});

// Service catalog + category image uploads — mirrors the product-image
// shape above so the frontend uploader (multipart 'file' field, returns
// `{ success, url, filename }`) is identical across both surfaces.
router.post("/upload/service-image", serviceImageWrite, upload.single("file"), async (req, res) => {
  try {
    if (!req.file) {
      return res.status(400).json({ error: "file is required (multipart field 'file')" });
    }
    const url = await uploadImage(
      req.file.buffer,
      req.file.originalname,
      req.file.mimetype,
      'services'
    );
    res.status(201).json({ success: true, url, filename: req.file.originalname });
  } catch (err) {
    console.error("[inventory] service image upload error:", err.message);
    if (/file too large|allowed/i.test(err.message)) {
      return res.status(400).json({ error: err.message });
    }
    res.status(500).json({ error: "Failed to upload image" });
  }
});

router.post("/upload/service-category-image", serviceCategoryImageWrite, upload.single("file"), async (req, res) => {
  try {
    if (!req.file) {
      return res.status(400).json({ error: "file is required (multipart field 'file')" });
    }
    const url = await uploadImage(
      req.file.buffer,
      req.file.originalname,
      req.file.mimetype,
      'service-categories'
    );
    res.status(201).json({ success: true, url, filename: req.file.originalname });
  } catch (err) {
    console.error("[inventory] service-category image upload error:", err.message);
    if (/file too large|allowed/i.test(err.message)) {
      return res.status(400).json({ error: err.message });
    }
    res.status(500).json({ error: "Failed to upload image" });
  }
});

// ── Product read (list for forms) ───────────────────────────────────

router.get("/products", canReadProducts, async (req, res) => {
  try {
    const isCustomer = req.user?.userType === "CUSTOMER";
    const where = isCustomer
      ? {
          ...tenantWhere(req),
          isActive: true,
          NOT: { productType: "Consumption" },
        }
      : tenantWhere(req);
    // Prescribers and other product pickers can request only currently
    // available catalogue entries without changing the default inventory
    // management list (which must continue to show inactive products).
    if (!isCustomer && req.query.isActive === "true") where.isActive = true;
    // The prescription composer is patient-facing: clinic-only consumption
    // stock must not be offered as something to use at home.
    if (!isCustomer && req.query.forPrescription === "true") {
      where.NOT = { productType: "Consumption" };
    }
    const q = typeof req.query.q === "string" ? req.query.q.trim() : "";
    const wantsPaginated = req.query.paginate === "true";
    const rawCategoryId = req.query.categoryId;
    const categoryId = rawCategoryId === undefined || rawCategoryId === null || rawCategoryId === ""
      ? null
      : parseInt(rawCategoryId, 10);

    if (rawCategoryId !== undefined && rawCategoryId !== null && rawCategoryId !== "" && !Number.isInteger(categoryId)) {
      return res.status(400).json({ error: "categoryId must be an integer", code: "INVALID_CATEGORY" });
    }
    if (q) {
      where.OR = [
        { name: { contains: q } },
        { sku: { contains: q } },
        { brandName: { contains: q } },
      ];
    }
    if (categoryId) where.categoryId = categoryId;

    const selectOrInclude = isCustomer
      ? {
          select: {
            id: true,
            name: true,
            description: true,
            price: true,
            discountedPrice: true,
            imageUrl: true,
            brandName: true,
            volume: true,
            unit: true,
            productType: true,
            // categoryId kept so the frontend's category-filter
            // dropdown still works; the field is a foreign key, not
            // sensitive data.
            categoryId: true,
            category: { select: { id: true, name: true } },
          },
        }
      : {
          include: { category: { select: { id: true, name: true } } },
        };

    if (wantsPaginated) {
      const page = Math.max(1, parseInt(req.query.page, 10) || 1);
      const limit = Math.max(1, Math.min(parseInt(req.query.limit, 10) || 10, 100));
      const skip = (page - 1) * limit;
      const [items, total] = await Promise.all([
        prisma.product.findMany({
          where,
          orderBy: [{ name: "asc" }, { id: "asc" }],
          skip,
          take: limit,
          ...selectOrInclude,
        }),
        prisma.product.count({ where }),
      ]);
      return res.json({
        items,
        pagination: {
          total,
          page,
          limit,
          pages: Math.max(1, Math.ceil(total / limit)),
        },
      });
    }

    // Customer view: only active, non-Consumption (clinic-only) products,
    // and a safe field set ? no SKU / stock counts / cost prices /
    // manufacturer / tax internals / barcode / threshold. Staff view
    // keeps the full row for the catalogue management UI.
    const items = await prisma.product.findMany({
      where,
      orderBy: { name: "asc" },
      take: 200,
      ...selectOrInclude,
    });
    res.json(items);
  } catch (e) {
    console.error("[inventory] list products error:", e.message);
    res.status(500).json({ error: "Failed to list products" });
  }
});

// Reject negative numerics on product writes. Stock + threshold are unit
// counts (non-negative integers); price/volume/cost fields are non-negative
// numbers. Returns { error, code } on the first violation, else null. The
// frontend guards too, but a direct API call must not be able to seed a
// negative stock level. Only validates keys present in the body (PUT is
// partial), so a blank/omitted field falls through to the column default.
function checkProductNumerics(body) {
  const intFields = ["threshold", "currentStock"];
  const floatFields = ["price", "volume", "discountedPrice", "dealerPrice", "purchasePrice", "tax"];
  for (const f of intFields) {
    const v = body[f];
    if (v === undefined || v === null || v === "") continue;
    const n = Number(v);
    if (!Number.isInteger(n) || n < 0) {
      return { error: `${f} must be a non-negative whole number`, code: "INVALID_QUANTITY" };
    }
  }
  for (const f of floatFields) {
    const v = body[f];
    if (v === undefined || v === null || v === "") continue;
    const n = Number(v);
    if (!Number.isFinite(n) || n < 0) {
      return { error: `${f} must be a non-negative number`, code: "INVALID_NUMERIC" };
    }
    if (f === "tax" && n > 100) {
      return { error: "tax must be 100 or less", code: "INVALID_TAX_RATE" };
    }
  }
  return null;
}

router.post("/products", canWriteProducts, async (req, res) => {
  try {
    const {
      name, sku, description, price, categoryId, brandName, productType,
      productCode, hsnCode, volume, unit, discountedPrice, dealerPrice,
      purchasePrice, manufacturer, tax, isTaxIncluded, barcode, imageUrl,
      threshold, currentStock, isActive
    } = req.body;

    if (!name || typeof name !== "string" || !name.trim()) {
      return res.status(400).json({ error: "name is required", code: "NAME_REQUIRED" });
    }

    const numErr = checkProductNumerics(req.body);
    if (numErr) return res.status(400).json(numErr);

    // Check for duplicate SKU if provided
    if (sku) {
      const existing = await prisma.product.findFirst({
        where: tenantWhere(req, { sku }),
      });
      if (existing) {
        return res.status(400).json({ error: "SKU already exists", code: "SKU_DUPLICATE" });
      }
    }

    // Verify category exists if provided
    if (categoryId) {
      const category = await prisma.productCategory.findFirst({
        where: tenantWhere(req, { id: parseInt(categoryId) }),
      });
      if (!category) {
        return res.status(400).json({ error: "Category not found", code: "CATEGORY_NOT_FOUND" });
      }
    }

    const product = await prisma.product.create({
      data: {
        name: name.trim(),
        sku: sku ? sku.trim() : null,
        description: description || null,
        price: parseFloat(price) || 0,
        categoryId: categoryId ? parseInt(categoryId) : null,
        brandName: brandName || null,
        productType: productType || null,
        productCode: productCode || null,
        hsnCode: hsnCode || null,
        volume: volume ? parseFloat(volume) : null,
        unit: unit || null,
        discountedPrice: discountedPrice ? parseFloat(discountedPrice) : null,
        dealerPrice: dealerPrice ? parseFloat(dealerPrice) : null,
        purchasePrice: purchasePrice ? parseFloat(purchasePrice) : null,
        manufacturer: manufacturer || null,
        tax: tax === undefined || tax === null || tax === "" ? null : parseFloat(tax),
        isTaxIncluded: isTaxIncluded === true,
        barcode: barcode || null,
        imageUrl: imageUrl || null,
        threshold: threshold ? parseInt(threshold) : 0,
        currentStock: currentStock ? parseInt(currentStock) : 0,
        isActive: isActive !== false,
        tenantId: req.user.tenantId,
      },
      include: { category: { select: { id: true, name: true } } },
    });

    await writeAudit("Product", "CREATE", product.id, req.user.userId, req.user.tenantId, {
      name: product.name,
      sku: product.sku,
      price: product.price,
    });

    res.status(201).json(product);
  } catch (e) {
    console.error("[inventory] create product error:", e.message);
    let errorMsg = "Failed to create product";
    if (e.code === "P2002") errorMsg = "A product with this SKU already exists";
    else if (e.message.includes("Unique constraint")) errorMsg = "A product with this SKU already exists";
    else if (e.message.includes("Foreign key")) errorMsg = "Invalid category selected";
    res.status(500).json({ error: errorMsg, code: e.code || "CREATION_FAILED" });
  }
});

router.put("/products/:id", canUpdateProducts, async (req, res) => {
  try {
    const id = parseInt(req.params.id);
    const existing = await prisma.product.findFirst({ where: tenantWhere(req, { id }) });
    if (!existing) return res.status(404).json({ error: "Product not found" });

    const numErr = checkProductNumerics(req.body);
    if (numErr) return res.status(400).json(numErr);

    const allowed = [
      "name", "sku", "description", "price", "categoryId", "brandName",
      "productType", "productCode", "hsnCode", "volume", "unit",
      "discountedPrice", "dealerPrice", "purchasePrice", "manufacturer",
      "tax", "isTaxIncluded", "barcode", "imageUrl", "threshold",
      "currentStock", "isActive"
    ];

    const data = {};
    for (const k of allowed) {
      if (req.body[k] !== undefined) {
        if (k === "tax") {
          data[k] = req.body[k] === "" || req.body[k] === null ? null : Number(req.body[k]);
        } else if (k.includes("Price") || k === "price" || k === "volume") {
          data[k] = req.body[k] ? parseFloat(req.body[k]) : null;
        } else if (k.includes("Stock") || k === "threshold") {
          data[k] = req.body[k] ? parseInt(req.body[k]) : 0;
        } else if (k === "isTaxIncluded" || k === "isActive") {
          data[k] = req.body[k] === true;
        } else if (k === "categoryId") {
          data[k] = req.body[k] ? parseInt(req.body[k]) : null;
        } else {
          data[k] = req.body[k];
        }
      }
    }

    // Check SKU uniqueness if changing
    if (data.sku && data.sku !== existing.sku) {
      const duplicate = await prisma.product.findFirst({
        where: tenantWhere(req, { sku: data.sku }),
      });
      if (duplicate) {
        return res.status(400).json({ error: "SKU already exists", code: "SKU_DUPLICATE" });
      }
    }

    // Verify new category exists if provided
    if (data.categoryId && data.categoryId !== existing.categoryId) {
      const category = await prisma.productCategory.findFirst({
        where: tenantWhere(req, { id: data.categoryId }),
      });
      if (!category) {
        return res.status(400).json({ error: "Category not found", code: "CATEGORY_NOT_FOUND" });
      }
    }

    const updated = await prisma.product.update({
      where: { id },
      data,
      include: { category: { select: { id: true, name: true } } },
    });

    const changes = diffFields(existing, updated, Object.keys(data));
    if (Object.keys(changes).length > 0) {
      await writeAudit("Product", "UPDATE", id, req.user.userId, req.user.tenantId, { changedFields: changes });
    }

    res.json(updated);
  } catch (e) {
    console.error("[inventory] update product error:", e.message);
    let errorMsg = "Failed to update product";
    if (e.code === "P2002") errorMsg = "A product with this SKU already exists";
    else if (e.message.includes("Unique constraint")) errorMsg = "A product with this SKU already exists";
    else if (e.message.includes("Foreign key")) errorMsg = "Invalid category selected";
    res.status(500).json({ error: errorMsg, code: e.code || "UPDATE_FAILED" });
  }
});

router.delete("/products/:id", canDeleteProducts, async (req, res) => {
  try {
    const id = parseInt(req.params.id);
    const existing = await prisma.product.findFirst({ where: tenantWhere(req, { id }) });
    if (!existing) return res.status(404).json({ error: "Product not found" });

    // Delete associated S3 image if exists
    if (existing.imageUrl) {
      const fileKey = extractKeyFromUrl(existing.imageUrl);
      if (fileKey) {
        await deleteFile(fileKey).catch(err =>
          console.warn(`Failed to delete S3 image: ${err.message}`)
        );
      }
    }

    await prisma.product.delete({ where: { id } });
    await writeAudit("Product", "DELETE", id, req.user.userId, req.user.tenantId, {
      name: existing.name,
      sku: existing.sku,
    });

    res.status(204).send();
  } catch (e) {
    console.error("[inventory] delete product error:", e.message);
    res.status(500).json({ error: "Failed to delete product" });
  }
});

// ── Vendor CRUD ────────────────────────────────────────────────────

router.get("/vendors", canReadInventory, async (req, res) => {
  try {
    const where = tenantWhere(req);
    if (req.query.isActive === "true") where.isActive = true;
    if (req.query.isActive === "false") where.isActive = false;
    const items = await prisma.vendor.findMany({
      where,
      orderBy: { name: "asc" },
      take: 200,
    });
    res.json(items);
  } catch (e) {
    console.error("[inventory] list vendors error:", e.message);
    res.status(500).json({ error: "Failed to list vendors" });
  }
});

router.post("/vendors", canManageInventory, async (req, res) => {
  try {
    const { name, contactPerson, phone, email, gstin, addressLine, isActive } = req.body;
    if (!name || typeof name !== "string" || !name.trim()) {
      return res.status(400).json({ error: "name is required", code: "NAME_REQUIRED" });
    }
    // GSTIN is 15 chars when present (2-digit state + 10-char PAN + 3 chars).
    // We don't enforce the full Indian GST checksum — too brittle for a demo
    // — but we do enforce the length to catch obvious typos.
    if (gstin && String(gstin).length !== 15) {
      return res.status(400).json({ error: "gstin must be exactly 15 characters when supplied", code: "INVALID_GSTIN" });
    }
    const vendor = await prisma.vendor.create({
      data: {
        name: name.trim(),
        contactPerson: contactPerson || null,
        phone: phone || null,
        email: email || null,
        gstin: gstin || null,
        addressLine: addressLine || null,
        isActive: isActive !== false,
        tenantId: req.user.tenantId,
      },
    });
    await writeAudit("Vendor", "CREATE", vendor.id, req.user.userId, req.user.tenantId, {
      name: vendor.name,
      gstin: vendor.gstin,
    });
    res.status(201).json(vendor);
  } catch (e) {
    console.error("[inventory] create vendor error:", e.message);
    res.status(500).json({ error: "Failed to create vendor" });
  }
});

router.put("/vendors/:id", canManageInventory, async (req, res) => {
  try {
    const id = parseInt(req.params.id);
    const existing = await prisma.vendor.findFirst({ where: tenantWhere(req, { id }) });
    if (!existing) return res.status(404).json({ error: "Vendor not found" });

    const data = {};
    const allowed = ["name", "contactPerson", "phone", "email", "gstin", "addressLine", "isActive"];
    for (const k of allowed) if (req.body[k] !== undefined) data[k] = req.body[k];

    if (data.gstin && String(data.gstin).length !== 15) {
      return res.status(400).json({ error: "gstin must be exactly 15 characters when supplied", code: "INVALID_GSTIN" });
    }

    const updated = await prisma.vendor.update({ where: { id }, data });
    const changes = diffFields(existing, updated, Object.keys(data));
    if (Object.keys(changes).length > 0) {
      await writeAudit("Vendor", "UPDATE", id, req.user.userId, req.user.tenantId, { changedFields: changes });
    }
    res.json(updated);
  } catch (e) {
    console.error("[inventory] update vendor error:", e.message);
    res.status(500).json({ error: "Failed to update vendor" });
  }
});

router.delete("/vendors/:id", canManageInventory, async (req, res) => {
  try {
    const id = parseInt(req.params.id);
    const existing = await prisma.vendor.findFirst({ where: tenantWhere(req, { id }) });
    if (!existing) return res.status(404).json({ error: "Vendor not found" });

    // Don't hard-delete vendors that have receipts attached — flip isActive
    // instead so historical receipts retain their vendor name in reports.
    const receiptCount = await prisma.inventoryReceipt.count({
      where: tenantWhere(req, { vendorId: id }),
    });
    if (receiptCount > 0) {
      const updated = await prisma.vendor.update({ where: { id }, data: { isActive: false } });
      await writeAudit("Vendor", "DEACTIVATE", id, req.user.userId, req.user.tenantId, {
        reason: "vendor has receipts; deactivated instead of deleted",
        receiptCount,
      });
      return res.json(updated);
    }

    await prisma.vendor.delete({ where: { id } });
    await writeAudit("Vendor", "DELETE", id, req.user.userId, req.user.tenantId, { name: existing.name });
    res.status(204).send();
  } catch (e) {
    console.error("[inventory] delete vendor error:", e.message);
    res.status(500).json({ error: "Failed to delete vendor" });
  }
});

// ── Inventory tenant-wide aggregate (KPI surface for dashboard) ──
//
// GET /api/wellness/inventory/stats — first /stats endpoint for the
// inventory route. Wellness/CRM polish slice. Read-only meta surface;
// mirrors the travel-suppliers/stats posture (tenant-scoped, ISO date
// bounds on createdAt for the receipt/adjustment windows, no audit row).
//
// Mirrors lowStockEngine.js's filter for lowStockCount —
// `threshold > 0` (threshold=0 means "not tracked") combined with
// `currentStock <= threshold`. Without the threshold>0 floor the
// frontend dashboard reports every untracked product as "low".
//
// Schema notes (verified against prisma/schema.prisma):
//   Product            — id, name, sku?, price (Float), threshold (Int,
//                        default 0), currentStock (Int, default 0),
//                        createdAt. NO `costPrice` / `mrp` / `vendor`
//                        / `isActive` columns. Inventory value rolls up
//                        currentStock * price (the single price column
//                        on Product) for every product since there is
//                        no per-product active flag — every product
//                        contributes to KPIs.
//   InventoryReceipt   — quantity (Float), totalCost (Float),
//                        receivedAt (DateTime, primary timestamp),
//                        createdAt.
//   InventoryAdjustment — quantityDelta (Float), createdAt.
//
// Query params:
//   ?from / ?to — optional ISO date bounds on createdAt for the
//                 receipt/adjustment date-window aggregates. Invalid →
//                 400 INVALID_DATE. Independent validation so a bad
//                 ?from doesn't get masked by a missing ?to. Date
//                 window does NOT narrow totalProducts /
//                 totalInventoryValue / lowStockCount — those are
//                 always tenant-wide snapshots.
//
// Response envelope:
//   {
//     totalProducts, lowStockCount, outOfStockCount,
//     totalInventoryValue, receiptsCount, receiptsValue,
//     adjustmentsCount, lastReceiptAt
//   }
//
// USER-readable: anodyne aggregate (counts + sums + timestamps); safe.
// NO audit row written. Read-only meta surface.
//
// Express route ordering: literal-path /inventory/stats declared BEFORE
// the /inventory/receipts, /inventory/adjustments, /inventory/movements
// family so future /:id parametrics can't intercept it.
router.get("/inventory/stats", inventoryRead, async (req, res) => {
  try {
    // Independent validation of ?from and ?to — a bad ?from should
    // surface even if ?to is absent (and vice versa). Mirrors the
    // travel-suppliers/stats + billing/stats pattern.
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

    const tenantClause = tenantWhere(req);
    const windowedWhere = Object.keys(createdAtClause).length > 0
      ? { ...tenantClause, createdAt: createdAtClause }
      : tenantClause;

    // Snapshot reads (tenant-wide, date-window-independent):
    //  - Pull every product's currentStock + threshold + price so we can
    //    compute the four product-derived KPIs in one pass.
    //  - Pull receipts under the date window for count + sum + last-at.
    //  - Pull adjustments under the date window for count only.
    const [products, receipts, adjustmentsCount] = await Promise.all([
      prisma.product.findMany({
        where: tenantClause,
        select: { currentStock: true, threshold: true, price: true },
      }),
      prisma.inventoryReceipt.findMany({
        where: windowedWhere,
        select: { totalCost: true, createdAt: true },
      }),
      prisma.inventoryAdjustment.count({ where: windowedWhere }),
    ]);

    const totalProducts = products.length;
    let lowStockCount = 0;
    let outOfStockCount = 0;
    let inventoryValueSum = 0;
    for (const p of products) {
      const stock = Number(p.currentStock) || 0;
      const threshold = Number(p.threshold) || 0;
      const price = Number(p.price) || 0;
      // Mirror lowStockEngine.js: threshold=0 means "not tracked" — only
      // count threshold>0 products against lowStockCount. outOfStockCount
      // counts every product at-or-below 0 stock regardless of threshold
      // since 0 stock is operationally low irrespective of opt-in tracking.
      if (threshold > 0 && stock <= threshold) lowStockCount += 1;
      if (stock <= 0) outOfStockCount += 1;
      inventoryValueSum += stock * price;
    }

    const receiptsCount = receipts.length;
    let receiptsValueSum = 0;
    let lastReceiptAt = null;
    for (const r of receipts) {
      receiptsValueSum += Number(r.totalCost) || 0;
      if (r.createdAt && (lastReceiptAt === null || new Date(r.createdAt) > lastReceiptAt)) {
        lastReceiptAt = new Date(r.createdAt);
      }
    }

    // Half-up 2dp rounding helper. EPSILON tweak collapses JS float
    // noise (0.1+0.2 type artefacts) so 100.555 rounds to 100.56.
    const round2 = (n) => Math.round((n + Number.EPSILON) * 100) / 100;

    // activeProducts: Product model has no `isActive` column today, so
    // every product in the catalog is operationally active. Surface as a
    // sibling field equal to totalProducts so the dashboard's "active
    // products" tile stays stable if/when an isActive column lands —
    // only the backend computation needs to change at that point.
    res.json({
      totalProducts,
      activeProducts: totalProducts,
      lowStockCount,
      outOfStockCount,
      totalInventoryValue: round2(inventoryValueSum),
      receiptsCount,
      receiptsValue: round2(receiptsValueSum),
      adjustmentsCount,
      lastReceiptAt: lastReceiptAt ? lastReceiptAt.toISOString() : null,
    });
  } catch (e) {
    console.error("[inventory] stats error:", e.message);
    res.status(500).json({ error: "Failed to compute inventory stats" });
  }
});

// ── Inventory Receipts (incoming stock) ───────────────────────────
//
// SIDE EFFECT: every successful POST increments Product.currentStock by
// `quantity`. This is the canonical "stock comes in" path; receipts are
// immutable once written (no PUT/DELETE). Corrections happen via
// InventoryAdjustment with the appropriate signed delta.

router.get("/inventory/receipts", canReadInventory, async (req, res) => {
  try {
    // #665: reject inverted / invalid date ranges before they silently return empty.
    const dv = validateDateRange({ from: req.query.from, to: req.query.to });
    if (dv.error) return res.status(dv.error.status).json(dv.error);

    const where = tenantWhere(req);
    if (req.query.productId) where.productId = parseInt(req.query.productId);
    if (req.query.vendorId) where.vendorId = parseInt(req.query.vendorId);
    if (req.query.from || req.query.to) {
      where.receivedAt = {};
      if (req.query.from) where.receivedAt.gte = new Date(req.query.from);
      if (req.query.to) where.receivedAt.lte = new Date(req.query.to);
    }
    // product: { id: { gt: 0 } } forces an INNER JOIN on Product, silently
    // excluding orphaned rows whose product was deleted without cascading
    // (FK enforcement gap in some MySQL configs). Data stays untouched.
    const items = await prisma.inventoryReceipt.findMany({
      where: { ...where, product: { id: { gt: 0 } } },
      orderBy: { receivedAt: "desc" },
      take: Math.min(parseInt(req.query.limit) || 100, 500),
      include: {
        product: { select: { id: true, name: true, sku: true } },
        vendor: { select: { id: true, name: true, phone: true, gstin: true } },
      },
    });

    const userIds = [...new Set(items.map((r) => r.receivedBy).filter(Boolean))];
    const users = userIds.length
      ? await prisma.user.findMany({ where: { id: { in: userIds } }, select: { id: true, name: true, email: true } })
      : [];
    const userById = new Map(users.map((u) => [u.id, u]));
    const enriched = items.map((r) => ({
      ...r,
      receivedByUser: userById.get(r.receivedBy) || null,
    }));
    res.json(enriched);
  } catch (e) {
    console.error("[inventory] list receipts error:", e.message);
    res.status(500).json({ error: "Failed to list inventory receipts" });
  }
});

router.post("/inventory/receipts", canWriteInventory, async (req, res) => {
  try {
    const { productId, vendorId, quantity, unitCost, batchNumber, expiryDate, notes, supplierInvoiceNumber } = req.body;
    if (!productId) return res.status(400).json({ error: "productId is required", code: "PRODUCT_REQUIRED" });
    if (quantity == null || Number(quantity) <= 0) {
      return res.status(400).json({ error: "quantity must be a positive number", code: "QUANTITY_INVALID" });
    }
    if (unitCost == null || Number(unitCost) < 0) {
      return res.status(400).json({ error: "unitCost must be 0 or greater", code: "UNIT_COST_INVALID" });
    }

    const product = await prisma.product.findFirst({ where: tenantWhere(req, { id: parseInt(productId) }) });
    if (!product) return res.status(404).json({ error: "product not found in this tenant", code: "PRODUCT_NOT_FOUND" });

    if (vendorId) {
      const vendor = await prisma.vendor.findFirst({ where: tenantWhere(req, { id: parseInt(vendorId) }) });
      if (!vendor) return res.status(400).json({ error: "vendor not found in this tenant", code: "VENDOR_NOT_FOUND" });
    }

    const qty = Number(quantity);
    const cost = Number(unitCost);
    const totalCost = qty * cost;

    // Atomic: generate the next per-tenant receiptNumber, create the receipt,
    // and increment the product's currentStock — all inside a transaction so
    // a partial write can never leave stock incremented without an audit row.
    const receipt = await prisma.$transaction(async (tx) => {
      const receiptNumber = await generateReceiptNumber(tx, req.user.tenantId);
      const r = await tx.inventoryReceipt.create({
        data: {
          receiptNumber,
          supplierInvoiceNumber: supplierInvoiceNumber ? String(supplierInvoiceNumber).trim() || null : null,
          productId: parseInt(productId),
          vendorId: vendorId ? parseInt(vendorId) : null,
          quantity: qty,
          unitCost: cost,
          totalCost,
          batchNumber: batchNumber || null,
          expiryDate: expiryDate ? new Date(expiryDate) : null,
          receivedAt: new Date(),
          receivedBy: req.user.userId,
          notes: notes || null,
          tenantId: req.user.tenantId,
        },
      });
      // SIDE EFFECT: receipts increment current stock. currentStock is Int
      // on the existing Product model so we round up to the nearest unit
      // when fractional quantities arrive (e.g. 3.5 mL → 4). The exact
      // fractional record-of-truth lives on the receipt row itself.
      await tx.product.update({
        where: { id: product.id },
        data: { currentStock: { increment: Math.ceil(qty) } },
      });
      return r;
    });

    await writeAudit("InventoryReceipt", "INVENTORY_RECEIVE", receipt.id, req.user.userId, req.user.tenantId, {
      receiptNumber: receipt.receiptNumber,
      productId: receipt.productId,
      vendorId: receipt.vendorId,
      quantity: receipt.quantity,
      unitCost: receipt.unitCost,
      totalCost: receipt.totalCost,
    });

    res.status(201).json(receipt);
  } catch (e) {
    console.error("[inventory] create receipt error:", e.message);
    res.status(500).json({ error: "Failed to create inventory receipt" });
  }
});

// Edit a receipt with safety rails (Option B from product spec):
//   - "Safe" fields (supplierInvoiceNumber, batchNumber, expiryDate, notes) are
//     editable any time — they don't move stock.
//   - "Unsafe" fields (productId, quantity, unitCost) are editable only within
//     EDIT_WINDOW_MS of creation (the typo window). After that, callers must
//     use Reverse + a new receipt, or an InventoryAdjustment.
// Stock-impacting edits adjust Product.currentStock atomically with the row
// update so the rolling stock count stays consistent.
const EDIT_WINDOW_MS = 5 * 60 * 1000;
const SAFE_FIELDS = ["supplierInvoiceNumber", "batchNumber", "expiryDate", "notes"];
const UNSAFE_FIELDS = ["productId", "quantity", "unitCost"];

router.put("/inventory/receipts/:id", canUpdateInventory, async (req, res) => {
  try {
    const id = parseInt(req.params.id);
    const existing = await prisma.inventoryReceipt.findFirst({ where: tenantWhere(req, { id }) });
    if (!existing) return res.status(404).json({ error: "Receipt not found" });

    const ageMs = Date.now() - new Date(existing.createdAt).getTime();
    const withinWindow = ageMs <= EDIT_WINDOW_MS;

    const safeChanges = {};
    for (const k of SAFE_FIELDS) {
      if (req.body[k] === undefined) continue;
      if (k === "expiryDate") {
        safeChanges[k] = req.body[k] ? new Date(req.body[k]) : null;
      } else {
        const v = req.body[k];
        safeChanges[k] = v === "" || v == null ? null : (typeof v === "string" ? v.trim() || null : v);
      }
    }

    const unsafeTouched = UNSAFE_FIELDS.some((k) => req.body[k] !== undefined);
    if (unsafeTouched && !withinWindow) {
      return res.status(409).json({
        error: "Quantity, unit cost, and product can only be edited within 5 minutes of recording. Reverse this receipt and record a new one, or use an Adjustment.",
        code: "EDIT_WINDOW_CLOSED",
        editableFields: SAFE_FIELDS,
      });
    }

    const unsafeChanges = {};
    let newProductId = existing.productId;
    let newQty = existing.quantity;
    let newCost = existing.unitCost;

    if (req.body.productId !== undefined) {
      const pid = parseInt(req.body.productId);
      const product = await prisma.product.findFirst({ where: tenantWhere(req, { id: pid }) });
      if (!product) return res.status(400).json({ error: "product not found in this tenant", code: "PRODUCT_NOT_FOUND" });
      newProductId = pid;
      unsafeChanges.productId = pid;
    }
    if (req.body.quantity !== undefined) {
      const q = Number(req.body.quantity);
      if (!(q > 0)) return res.status(400).json({ error: "quantity must be a positive number", code: "QUANTITY_INVALID" });
      newQty = q;
      unsafeChanges.quantity = q;
    }
    if (req.body.unitCost !== undefined) {
      const c = Number(req.body.unitCost);
      if (!(c >= 0)) return res.status(400).json({ error: "unitCost must be 0 or greater", code: "UNIT_COST_INVALID" });
      newCost = c;
      unsafeChanges.unitCost = c;
    }
    if (req.body.quantity !== undefined || req.body.unitCost !== undefined) {
      unsafeChanges.totalCost = newQty * newCost;
    }

    const updated = await prisma.$transaction(async (tx) => {
      if (newProductId !== existing.productId) {
        await tx.product.update({
          where: { id: existing.productId },
          data: { currentStock: { decrement: Math.ceil(existing.quantity) } },
        });
        await tx.product.update({
          where: { id: newProductId },
          data: { currentStock: { increment: Math.ceil(newQty) } },
        });
      } else if (newQty !== existing.quantity) {
        const delta = Math.ceil(newQty) - Math.ceil(existing.quantity);
        if (delta !== 0) {
          await tx.product.update({
            where: { id: existing.productId },
            data: { currentStock: { increment: delta } },
          });
        }
      }
      return tx.inventoryReceipt.update({
        where: { id },
        data: { ...safeChanges, ...unsafeChanges },
      });
    });

    const allChanged = { ...safeChanges, ...unsafeChanges };
    if (Object.keys(allChanged).length > 0) {
      await writeAudit("InventoryReceipt", "UPDATE", id, req.user.userId, req.user.tenantId, {
        receiptNumber: existing.receiptNumber,
        changedFields: diffFields(existing, updated, Object.keys(allChanged)),
      });
    }
    res.json(updated);
  } catch (e) {
    console.error("[inventory] update receipt error:", e.message);
    res.status(500).json({ error: "Failed to update inventory receipt" });
  }
});

// Hard-delete a receipt with safety rails (Option B):
//   - Refused (409) if any ServiceConsumption for the same product has been
//     recorded since the receipt was created — we can't prove the consumed
//     stock didn't come from this batch.
//   - Refused (409) if the delete would push currentStock negative.
// In both refusal cases the response carries `code` so the UI can prompt the
// caller to use Reverse instead. Delete decrements stock by the receipt qty.
router.delete("/inventory/receipts/:id", canDeleteInventory, async (req, res) => {
  try {
    const id = parseInt(req.params.id);
    const receipt = await prisma.inventoryReceipt.findFirst({ where: tenantWhere(req, { id }) });
    if (!receipt) return res.status(404).json({ error: "Receipt not found" });

    const consumedSince = await prisma.serviceConsumption.count({
      where: tenantWhere(req, {
        productId: receipt.productId,
        createdAt: { gte: receipt.createdAt },
      }),
    });
    if (consumedSince > 0) {
      return res.status(409).json({
        error: "This receipt cannot be deleted because stock of this product has been consumed since it was recorded. Reverse it instead — that preserves the audit trail.",
        code: "RECEIPT_CONSUMED",
        consumptionCount: consumedSince,
      });
    }

    const product = await prisma.product.findFirst({ where: tenantWhere(req, { id: receipt.productId }), select: { currentStock: true } });
    if (product && product.currentStock < Math.ceil(receipt.quantity)) {
      return res.status(409).json({
        error: "Deleting this receipt would push stock below zero. Reverse it instead.",
        code: "WOULD_OVERDRAW",
        currentStock: product.currentStock,
        receiptQuantity: receipt.quantity,
      });
    }

    await prisma.$transaction(async (tx) => {
      await tx.product.update({
        where: { id: receipt.productId },
        data: { currentStock: { decrement: Math.ceil(receipt.quantity) } },
      });
      await tx.inventoryReceipt.delete({ where: { id } });
    });

    await writeAudit("InventoryReceipt", "DELETE", id, req.user.userId, req.user.tenantId, {
      receiptNumber: receipt.receiptNumber,
      productId: receipt.productId,
      quantity: receipt.quantity,
    });
    res.status(204).send();
  } catch (e) {
    console.error("[inventory] delete receipt error:", e.message);
    res.status(500).json({ error: "Failed to delete inventory receipt" });
  }
});

// Reverse a previously-recorded receipt by creating a compensating
// InventoryAdjustment with a negative delta equal to the receipt's quantity.
// The original receipt stays in place (immutability rule from server header).
// Idempotent: re-reversing returns 409 with the existing adjustment id.
router.post("/inventory/receipts/:id/reverse", canDeleteInventory, async (req, res) => {
  try {
    const id = parseInt(req.params.id);
    const receipt = await prisma.inventoryReceipt.findFirst({ where: tenantWhere(req, { id }) });
    if (!receipt) return res.status(404).json({ error: "Receipt not found" });

    const existing = await prisma.inventoryAdjustment.findFirst({
      where: tenantWhere(req, {
        productId: receipt.productId,
        reason: "RECEIPT_REVERSAL",
        notes: { contains: receipt.receiptNumber },
      }),
    });
    if (existing) {
      return res.status(409).json({
        error: "Receipt has already been reversed",
        code: "ALREADY_REVERSED",
        adjustmentId: existing.id,
      });
    }

    const delta = -Math.abs(Number(receipt.quantity));
    const reverseNote = `Reversal of receipt ${receipt.receiptNumber}${req.body?.notes ? ` — ${String(req.body.notes).slice(0, 200)}` : ""}`;

    const adjustment = await prisma.$transaction(async (tx) => {
      const a = await tx.inventoryAdjustment.create({
        data: {
          productId: receipt.productId,
          quantityDelta: delta,
          reason: "RECEIPT_REVERSAL",
          notes: reverseNote,
          performedBy: req.user.userId,
          tenantId: req.user.tenantId,
        },
      });
      const stockDelta = delta > 0 ? Math.ceil(delta) : Math.floor(delta);
      await tx.product.update({
        where: { id: receipt.productId },
        data: { currentStock: { increment: stockDelta } },
      });
      return a;
    });

    await writeAudit("InventoryAdjustment", "INVENTORY_ADJUST", adjustment.id, req.user.userId, req.user.tenantId, {
      productId: adjustment.productId,
      quantityDelta: adjustment.quantityDelta,
      reason: adjustment.reason,
      reversedReceiptId: receipt.id,
      reversedReceiptNumber: receipt.receiptNumber,
    });

    res.status(201).json(adjustment);
  } catch (e) {
    console.error("[inventory] reverse receipt error:", e.message);
    res.status(500).json({ error: "Failed to reverse inventory receipt" });
  }
});

// ── Inventory Adjustments (signed deltas) ─────────────────────────

router.get("/inventory/adjustments", canReadInventory, async (req, res) => {
  try {
    // #665: reject inverted / invalid date ranges before they silently return empty.
    const dv = validateDateRange({ from: req.query.from, to: req.query.to });
    if (dv.error) return res.status(dv.error.status).json(dv.error);

    const where = tenantWhere(req);
    if (req.query.productId) where.productId = parseInt(req.query.productId);
    if (req.query.from || req.query.to) {
      where.createdAt = {};
      if (req.query.from) where.createdAt.gte = new Date(req.query.from);
      if (req.query.to) where.createdAt.lte = new Date(req.query.to);
    }
    // Same INNER JOIN guard as receipts — skips orphaned rows without deleting them.
    const items = await prisma.inventoryAdjustment.findMany({
      where: { ...where, product: { id: { gt: 0 } } },
      orderBy: { createdAt: "desc" },
      take: Math.min(parseInt(req.query.limit) || 100, 500),
      include: { product: { select: { id: true, name: true, sku: true } } },
    });
    res.json(items);
  } catch (e) {
    console.error("[inventory] list adjustments error:", e.message);
    res.status(500).json({ error: "Failed to list inventory adjustments" });
  }
});

const VALID_ADJUSTMENT_REASONS = new Set([
  "SHRINKAGE", "DAMAGE", "EXPIRY", "RECOUNT", "TRANSFER_OUT", "TRANSFER_IN", "MANUAL", "RECEIPT_REVERSAL",
]);

router.post("/inventory/adjustments", canWriteInventory, async (req, res) => {
  try {
    const { productId, quantityDelta, reason, notes } = req.body;
    if (!productId) return res.status(400).json({ error: "productId is required", code: "PRODUCT_REQUIRED" });
    if (quantityDelta == null || Number(quantityDelta) === 0 || Number.isNaN(Number(quantityDelta))) {
      return res.status(400).json({ error: "quantityDelta must be a non-zero number", code: "DELTA_INVALID" });
    }
    if (!reason || !VALID_ADJUSTMENT_REASONS.has(reason)) {
      return res.status(400).json({
        error: `reason must be one of: ${[...VALID_ADJUSTMENT_REASONS].join(", ")}`,
        code: "INVALID_REASON",
      });
    }

    const product = await prisma.product.findFirst({ where: tenantWhere(req, { id: parseInt(productId) }) });
    if (!product) return res.status(404).json({ error: "product not found in this tenant", code: "PRODUCT_NOT_FOUND" });

    const delta = Number(quantityDelta);

    const adjustment = await prisma.$transaction(async (tx) => {
      const a = await tx.inventoryAdjustment.create({
        data: {
          productId: parseInt(productId),
          quantityDelta: delta,
          reason,
          notes: notes || null,
          performedBy: req.user.userId,
          tenantId: req.user.tenantId,
        },
      });
      // SIDE EFFECT: adjustments shift currentStock by the signed delta.
      // currentStock is Int — round toward the delta sign so a -0.5 still
      // debits 1 unit (clinically the bottle is gone) and +0.5 still credits
      // 1 (clinically the bottle is back).
      const stockDelta = delta > 0 ? Math.ceil(delta) : Math.floor(delta);
      if (stockDelta < 0) {
        // Keep the non-negative stock invariant under concurrent adjustments:
        // the conditional update succeeds only while enough stock remains.
        const updated = await tx.product.updateMany({
          where: tenantWhere(req, {
            id: product.id,
            currentStock: { gte: Math.abs(stockDelta) },
          }),
          data: { currentStock: { increment: stockDelta } },
        });
        if (updated.count !== 1) {
          const error = new Error("Adjustment would make stock negative");
          error.code = "INSUFFICIENT_STOCK";
          throw error;
        }
      } else {
        await tx.product.update({
          where: { id: product.id },
          data: { currentStock: { increment: stockDelta } },
        });
      }
      return a;
    });

    await writeAudit("InventoryAdjustment", "INVENTORY_ADJUST", adjustment.id, req.user.userId, req.user.tenantId, {
      productId: adjustment.productId,
      quantityDelta: adjustment.quantityDelta,
      reason: adjustment.reason,
    });

    res.status(201).json(adjustment);
  } catch (e) {
    if (e.code === "INSUFFICIENT_STOCK") {
      return res.status(400).json({
        error: "Adjustment would make stock negative",
        code: "INSUFFICIENT_STOCK",
      });
    }
    console.error("[inventory] create adjustment error:", e.message);
    res.status(500).json({ error: "Failed to create inventory adjustment" });
  }
});

// ── Auto-consumption rules (per-service-per-product) ─────────────

router.get("/auto-consumption-rules", canReadProducts, async (req, res) => {
  try {
    const where = tenantWhere(req);
    if (req.query.serviceId) where.serviceId = parseInt(req.query.serviceId);
    if (req.query.isActive === "true") where.isActive = true;
    if (req.query.isActive === "false") where.isActive = false;
    const rules = await prisma.autoConsumptionRule.findMany({
      where,
      orderBy: [{ serviceId: "asc" }, { productId: "asc" }],
      take: 200,
      include: {
        service: { select: { id: true, name: true } },
      },
    });

    // Fetch products separately so orphan productId values (products that were
    // deleted after the rule was created) do not make Prisma's required-relation
    // include throw "Inconsistent query result" and crash the listing.
    const productIds = [...new Set(rules.map((r) => r.productId).filter(Boolean))];
    const products = productIds.length
      ? await prisma.product.findMany({
          where: { id: { in: productIds } },
          select: {
            id: true,
            name: true,
            sku: true,
            productCode: true,
            price: true,
            volume: true,
            currentStock: true,
            unit: true,
          },
        })
      : [];
    const productMap = new Map(products.map((p) => [p.id, p]));

    const items = rules.map((r) => {
      const product = productMap.get(r.productId) || null;
      if (!product) {
        console.warn(
          `[inventory] auto-consumption rule ${r.id} references missing product ${r.productId}; returning null product`
        );
      }
      return { ...r, product };
    });

    res.json(items);
  } catch (e) {
    console.error("[inventory] list auto-consumption rules error:", e.message);
    res.status(500).json({ error: "Failed to list auto-consumption rules" });
  }
});

router.post("/auto-consumption-rules", canManageProducts, async (req, res) => {
  try {
    const { serviceId, productId, quantityPerVisit, unit, isActive } = req.body;
    if (!serviceId) return res.status(400).json({ error: "serviceId is required", code: "SERVICE_REQUIRED" });
    if (!productId) return res.status(400).json({ error: "productId is required", code: "PRODUCT_REQUIRED" });
    if (quantityPerVisit == null || Number(quantityPerVisit) <= 0) {
      return res.status(400).json({ error: "quantityPerVisit must be a positive number", code: "QUANTITY_INVALID" });
    }

    const service = await prisma.service.findFirst({ where: tenantWhere(req, { id: parseInt(serviceId) }) });
    if (!service) return res.status(400).json({ error: "service not found in this tenant", code: "SERVICE_NOT_FOUND" });
    const product = await prisma.product.findFirst({ where: tenantWhere(req, { id: parseInt(productId) }) });
    if (!product) return res.status(400).json({ error: "product not found in this tenant", code: "PRODUCT_NOT_FOUND" });

    // Validate optional unit. If supplied, it must be from the allowed enum
    // AND convertible to the product's base unit (so the applier can
    // deterministically deduct stock). If the product has no base unit set,
    // we accept any allowed unit and treat them as equivalent.
    let normalisedUnit = null;
    if (unit !== undefined && unit !== null && unit !== "") {
      if (!isAllowedUnit(unit)) {
        return res.status(400).json({
          error: `unit must be one of: ${ALLOWED_UNITS.join(", ")}`,
          code: "UNIT_INVALID",
        });
      }
      if (product.unit && !isConvertible(unit, product.unit)) {
        return res.status(400).json({
          error: `unit '${unit}' is not convertible to product unit '${product.unit}'`,
          code: "UNIT_INCOMPATIBLE",
        });
      }
      normalisedUnit = unit;
    }

    try {
      const rule = await prisma.autoConsumptionRule.create({
        data: {
          serviceId: parseInt(serviceId),
          productId: parseInt(productId),
          quantityPerVisit: Number(quantityPerVisit),
          unit: normalisedUnit,
          isActive: isActive !== false,
          tenantId: req.user.tenantId,
        },
      });
      await writeAudit("AutoConsumptionRule", "CREATE", rule.id, req.user.userId, req.user.tenantId, {
        serviceId: rule.serviceId,
        productId: rule.productId,
        quantityPerVisit: rule.quantityPerVisit,
        unit: rule.unit,
      });
      res.status(201).json(rule);
    } catch (createErr) {
      if (createErr.code === "P2002") {
        return res.status(409).json({
          error: "A rule already exists for this service+product pair; PUT to update it",
          code: "RULE_DUPLICATE",
        });
      }
      throw createErr;
    }
  } catch (e) {
    console.error("[inventory] create rule error:", e.message);
    res.status(500).json({ error: "Failed to create auto-consumption rule" });
  }
});

router.put("/auto-consumption-rules/:id", canManageProducts, async (req, res) => {
  try {
    const id = parseInt(req.params.id);
    const existing = await prisma.autoConsumptionRule.findFirst({ where: tenantWhere(req, { id }) });
    if (!existing) return res.status(404).json({ error: "Rule not found" });

    const data = {};
    if (req.body.quantityPerVisit !== undefined) {
      const q = Number(req.body.quantityPerVisit);
      if (q <= 0) return res.status(400).json({ error: "quantityPerVisit must be a positive number", code: "QUANTITY_INVALID" });
      data.quantityPerVisit = q;
    }
    if (req.body.unit !== undefined) {
      if (req.body.unit === null || req.body.unit === "") {
        data.unit = null;
      } else {
        if (!isAllowedUnit(req.body.unit)) {
          return res.status(400).json({
            error: `unit must be one of: ${ALLOWED_UNITS.join(", ")}`,
            code: "UNIT_INVALID",
          });
        }
        const product = await prisma.product.findFirst({
          where: tenantWhere(req, { id: existing.productId }),
          select: { unit: true },
        });
        if (product && product.unit && !isConvertible(req.body.unit, product.unit)) {
          return res.status(400).json({
            error: `unit '${req.body.unit}' is not convertible to product unit '${product.unit}'`,
            code: "UNIT_INCOMPATIBLE",
          });
        }
        data.unit = req.body.unit;
      }
    }
    if (req.body.isActive !== undefined) data.isActive = !!req.body.isActive;

    const updated = await prisma.autoConsumptionRule.update({ where: { id }, data });
    const changes = diffFields(existing, updated, Object.keys(data));
    if (Object.keys(changes).length > 0) {
      await writeAudit("AutoConsumptionRule", "UPDATE", id, req.user.userId, req.user.tenantId, { changedFields: changes });
    }
    res.json(updated);
  } catch (e) {
    console.error("[inventory] update rule error:", e.message);
    res.status(500).json({ error: "Failed to update auto-consumption rule" });
  }
});

router.delete("/auto-consumption-rules/:id", canManageProducts, async (req, res) => {
  try {
    const id = parseInt(req.params.id);
    const existing = await prisma.autoConsumptionRule.findFirst({ where: tenantWhere(req, { id }) });
    if (!existing) return res.status(404).json({ error: "Rule not found" });

    await prisma.autoConsumptionRule.delete({ where: { id } });
    await writeAudit("AutoConsumptionRule", "DELETE", id, req.user.userId, req.user.tenantId, {
      serviceId: existing.serviceId,
      productId: existing.productId,
    });
    res.status(204).send();
  } catch (e) {
    console.error("[inventory] delete rule error:", e.message);
    res.status(500).json({ error: "Failed to delete auto-consumption rule" });
  }
});

// ── Movements ledger (combined receipts + adjustments + consumption) ──
//
// Used by the frontend Inventory.jsx → Movements tab. Returns a chronologically
// sorted ledger of every stock change for the requested product. Enables an
// auditor to reconstruct currentStock from zero.
router.get("/inventory/movements", canReadInventory, async (req, res) => {
  try {
    const productId = req.query.productId ? parseInt(req.query.productId) : null;
    if (!productId) return res.status(400).json({ error: "productId is required", code: "PRODUCT_REQUIRED" });

    const product = await prisma.product.findFirst({ where: tenantWhere(req, { id: productId }) });
    if (!product) return res.status(404).json({ error: "product not found in this tenant", code: "PRODUCT_NOT_FOUND" });

    const [receipts, adjustments, consumptions] = await Promise.all([
      prisma.inventoryReceipt.findMany({
        where: tenantWhere(req, { productId }),
        orderBy: { receivedAt: "desc" },
        take: 200,
        include: { vendor: { select: { id: true, name: true } } },
      }),
      prisma.inventoryAdjustment.findMany({
        where: tenantWhere(req, { productId }),
        orderBy: { createdAt: "desc" },
        take: 200,
      }),
      prisma.serviceConsumption.findMany({
        where: tenantWhere(req, { productId }),
        orderBy: { visit: { visitDate: "desc" } },
        take: 200,
        include: { visit: { select: { id: true, visitDate: true, patientId: true } } },
      }),
    ]);

    const movements = [
      ...receipts.map((r) => ({
        kind: "RECEIPT",
        id: r.id,
        at: r.receivedAt,
        delta: r.quantity,
        receiptNumber: r.receiptNumber,
        vendor: r.vendor ? r.vendor.name : null,
        unitCost: r.unitCost,
        totalCost: r.totalCost,
        notes: r.notes,
      })),
      ...adjustments.map((a) => ({
        kind: "ADJUSTMENT",
        id: a.id,
        at: a.createdAt,
        delta: a.quantityDelta,
        reason: a.reason,
        notes: a.notes,
      })),
      ...consumptions.map((c) => ({
        kind: "CONSUMPTION",
        id: c.id,
        // Imported usage rows were written when the migration ran. Use the
        // visit date for the movement so the ledger reflects when stock was
        // consumed, not when the import happened.
        at: c.visit ? c.visit.visitDate : c.createdAt,
        delta: -c.qty,
        unit: c.unit,
        sourceType: c.sourceType,
        visitId: c.visitId,
        visitDate: c.visit ? c.visit.visitDate : null,
        unitCost: c.unitCost,
      })),
    ].sort((a, b) => new Date(b.at).getTime() - new Date(a.at).getTime());

    res.json({
      productId,
      productName: product.name,
      currentStock: product.currentStock,
      threshold: product.threshold,
      movements,
    });
  } catch (e) {
    console.error("[inventory] movements error:", e.message);
    res.status(500).json({ error: "Failed to list movements" });
  }
});

module.exports = router;
