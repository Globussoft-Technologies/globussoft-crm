"use strict";

const express = require("express");
const prisma = require("../lib/prisma");
const { writeAudit } = require("../lib/audit");
const { auditDisclosureDetails } = require("../lib/piiMask");
const { eligibleOccasionPatients, occasionFields } = require("../lib/wellnessOccasionPatients");
const { sanitizeJsonForStringColumn } = require("../lib/sanitizeJson");
const { verifyToken } = require("../middleware/auth");
const { roleOrWellnessPermission } = require("../middleware/wellnessPermissionGate");
const {
  CONFIG_KEY,
  CONFIG_CATEGORY,
  getAutomationConfig,
  validateAndNormalizeConfig,
  findOwnerPhoneConflict,
} = require("../lib/wellnessWhatsAppAutomation");

const router = express.Router();
const automationRead = roleOrWellnessPermission(
  [],
  [
    { module: "wellness_whatsapp_automations", action: "read" },
    { module: "wellness_whatsapp_automations", action: "write" },
  ],
  { wellnessTenantRequired: true },
);
const automationUpdate = roleOrWellnessPermission(
  [],
  [{ module: "wellness_whatsapp_automations", action: "write" }],
  { wellnessTenantRequired: true },
);
const automationOccasionRead = roleOrWellnessPermission(
  [],
  [{ module: "wellness_whatsapp_automations", action: "write" }],
  { wellnessTenantRequired: true },
);

const catalogues = new Map([
  ["serviceReminder", { model: "service", select: { basePrice: true, category: true, serviceCategory: { select: { name: true } } } }],
  ["productReminder", { model: "product", select: { price: true, currentStock: true, category: { select: { name: true } } } }],
  ["packageExpiry", { model: "servicePackage", select: { price: true, currency: true } }],
  ["membershipExpiry", { model: "membershipPlan", select: { price: true, currency: true } }],
]);

router.get("/whatsapp-automations/catalogue/:kind", verifyToken, automationRead, async (req, res) => {
  const catalogue = catalogues.get(req.params.kind);
  if (!catalogue) return res.status(400).json({ error: "Unknown reminder catalogue.", code: "INVALID_CATALOGUE" });
  try {
    const items = await prisma[catalogue.model].findMany({
      where: { tenantId: req.user.tenantId },
      select: { id: true, name: true, ...catalogue.select },
      orderBy: [{ name: "asc" }, { id: "asc" }],
    });
    res.json(items);
  } catch (error) {
    console.error("[wellness whatsapp automations] catalogue failed:", error.message);
    res.status(500).json({ error: "Failed to load reminder catalogue.", code: "CATALOGUE_LOAD_FAILED" });
  }
});

router.get("/whatsapp-automations/occasions/:kind/patients", verifyToken, automationOccasionRead, async (req, res) => {
  const { kind } = req.params;
  if (!occasionFields.has(kind)) return res.status(400).json({ error: "Unknown patient occasion.", code: "INVALID_OCCASION" });
  const page = Number(req.query.page ?? 1);
  const limit = Number(req.query.limit ?? 25);
  const search = req.query.q ?? "";
  if (typeof search !== "string" || search.length > 120) {
    return res.status(400).json({ error: "Enter a patient name of up to 120 characters.", code: "INVALID_SEARCH" });
  }
  if (!Number.isSafeInteger(page) || page < 1 || !Number.isInteger(limit) || limit < 1 || limit > 100) {
    return res.status(400).json({ error: "Choose a positive page and a limit between 1 and 100.", code: "INVALID_PAGINATION" });
  }
  try {
    const offset = (page - 1) * limit;
    const patients = [];
    let total = 0;
    for await (const { id, name, date } of eligibleOccasionPatients(req.user.tenantId, kind, search.trim())) {
      if (total >= offset && patients.length < limit) patients.push({ id, name, date });
      total++;
    }
    await writeAudit("Patient", "PATIENT_LIST_READ", null, req.user.userId, req.user.tenantId,
      { source: "whatsapp_automations", occasion: kind, page, count: patients.length });
    if (patients.length) {
      await writeAudit("Patient", "PII_DISCLOSED", null, req.user.userId, req.user.tenantId,
        auditDisclosureDetails(req, "whatsapp_occasion_patients", patients, { fields: ["name", occasionFields.get(kind)] }));
    }
    res.json({ patients, total });
  } catch (error) {
    console.error("[wellness whatsapp automations] patient occasion list failed:", error.message);
    res.status(500).json({ error: "Failed to load occasion patients.", code: "OCCASION_PATIENTS_LOAD_FAILED" });
  }
});

function getEnabledTemplateIds(config) {
  const ids = [];
  const add = (branch) => {
    if (branch?.enabled && branch.templateId) ids.push(Number(branch.templateId));
  };
  for (const key of ["bookingReminder", "serviceReminder", "productReminder", "packageExpiry", "membershipExpiry"]) {
    if (config[key].rules) config[key].rules.forEach(add);
    else add(config[key]);
  }
  for (const key of ["bookingConfirmation", "bookingCompleted", "cancellation"]) {
    add(config[key]?.customer);
    add(config[key]?.owner);
  }
  add(config.birthday);
  add(config.anniversary);
  return [...new Set(ids)];
}

router.get("/whatsapp-automations", verifyToken, automationRead, async (req, res) => {
  try {
    const settings = await getAutomationConfig(req.user.tenantId);
    res.json({ settings });
  } catch (error) {
    console.error("[wellness whatsapp automations] load failed:", error.message);
    res.status(500).json({ error: "Failed to load WhatsApp automations", code: "AUTOMATIONS_LOAD_FAILED" });
  }
});

router.put("/whatsapp-automations", verifyToken, automationUpdate, async (req, res) => {
  try {
    const setting = await prisma.tenantSetting.findUnique({
      where: { tenantId_key: { tenantId: req.user.tenantId, key: CONFIG_KEY } },
      select: { value: true },
    });
    const input = req.body?.settings;
    if (!input || typeof input !== "object" || Array.isArray(input)) {
      return res.status(400).json({ error: "settings must be an object", code: "INVALID_AUTOMATION_SETTINGS" });
    }

    const baseline = validateAndNormalizeConfig({}, setting?.value).config;
    const expected = req.body.previous && validateAndNormalizeConfig(req.body.previous).config;
    const conflict = () => res.status(409).json({ error: "Reminders changed since you opened this page. Refresh automations and try again.", code: "AUTOMATIONS_CHANGED" });
    if (expected && Object.keys(input).some(key =>
      JSON.stringify(expected[key]) !== JSON.stringify(baseline[key]))) return conflict();

    const { config, errors } = validateAndNormalizeConfig(input, setting?.value);
    if (errors.length) {
      return res.status(400).json({
        error: errors[0].message,
        code: errors[0].code,
        fields: errors,
      });
    }

    for (const [key, catalogue] of catalogues) {
      if (!input[key]?.rules) continue;
      const ids = [...new Set(config[key].rules.flatMap(rule => rule.itemIds || []))];
      if (ids.length && await prisma[catalogue.model].count({ where: { tenantId: req.user.tenantId, id: { in: ids } } }) !== ids.length) {
        return res.status(400).json({ error: "One or more selected items are no longer available in your catalogue.", code: "INVALID_CATALOGUE_SELECTION" });
      }
    }
    const templateIds = getEnabledTemplateIds(config);
    if (templateIds.length) {
      const approved = await prisma.whatsAppTemplate.findMany({
        where: { tenantId: req.user.tenantId, id: { in: templateIds }, status: "APPROVED" },
        select: { id: true },
      });
      const approvedIds = new Set(approved.map((template) => template.id));
      const missing = templateIds.filter((id) => !approvedIds.has(id));
      if (missing.length) {
        return res.status(400).json({
          error: "Every enabled automation needs a template approved for this WhatsApp account.",
          code: "TEMPLATE_NOT_APPROVED",
          templateIds: missing,
        });
      }
    }

    const whatsAppConfig = await prisma.whatsAppConfig.findFirst({
      where: { tenantId: req.user.tenantId, provider: "meta_cloud" },
      select: { settings: true },
    });
    let businessNumber = null;
    try {
      businessNumber = JSON.parse(whatsAppConfig?.settings || "{}").displayPhoneNumber || null;
    } catch (_error) {
      businessNumber = null;
    }
    const ownerConflict = findOwnerPhoneConflict(config, businessNumber);
    if (ownerConflict) {
      return res.status(400).json({
        error: ownerConflict.message,
        code: ownerConflict.code,
        fields: [ownerConflict],
      });
    }

    const value = sanitizeJsonForStringColumn(config);
    if (Buffer.byteLength(value, "utf8") > 65535) {
      return res.status(400).json({ error: "These reminders exceed the available settings storage.", code: "AUTOMATIONS_TOO_LARGE" });
    }
    if (req.body.previous) {
      const tenantId = req.user.tenantId;
      if (setting) {
        const saved = await prisma.tenantSetting.updateMany({ where: { tenantId, key: CONFIG_KEY, value: setting.value }, data: { value } });
        if (!saved.count) return conflict();
      } else {
        try {
          await prisma.tenantSetting.create({ data: { tenantId, key: CONFIG_KEY, category: CONFIG_CATEGORY, value } });
        } catch (error) {
          if (error.code === "P2002") return conflict();
          throw error;
        }
      }
      return res.json({ success: true, settings: config });
    }
    const saved = await prisma.tenantSetting.upsert({
      where: { tenantId_key: { tenantId: req.user.tenantId, key: CONFIG_KEY } },
      create: {
        tenantId: req.user.tenantId,
        key: CONFIG_KEY,
        value,
        category: CONFIG_CATEGORY,
      },
      update: {
        value,
        category: CONFIG_CATEGORY,
      },
    });

    res.json({ success: true, settings: config, updatedAt: saved.updatedAt });
  } catch (error) {
    console.error("[wellness whatsapp automations] save failed:", error.message);
    res.status(500).json({ error: "Failed to save WhatsApp automations", code: "AUTOMATIONS_SAVE_FAILED" });
  }
});

module.exports = router;
module.exports.getEnabledTemplateIds = getEnabledTemplateIds;
module.exports.findOwnerPhoneConflict = findOwnerPhoneConflict;
