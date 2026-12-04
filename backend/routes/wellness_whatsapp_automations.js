"use strict";

const express = require("express");
const prisma = require("../lib/prisma");
const { sanitizeJsonForStringColumn } = require("../lib/sanitizeJson");
const { verifyToken } = require("../middleware/auth");
const { verifyWellnessRole } = require("../middleware/wellnessRole");
const {
  CONFIG_KEY,
  CONFIG_CATEGORY,
  getAutomationConfig,
  validateAndNormalizeConfig,
  findOwnerPhoneConflict,
} = require("../lib/wellnessWhatsAppAutomation");

const router = express.Router();
const automationRead = verifyWellnessRole(["admin", "manager"], {
  anyOfPermissions: [{ module: "whatsapp", action: "read" }],
  deny: ["doctor", "professional", "helper", "telecaller"],
});
const automationUpdate = verifyWellnessRole(["admin", "manager"], {
  anyOfPermissions: [{ module: "whatsapp", action: "write" }],
  deny: ["doctor", "professional", "helper", "telecaller"],
});

function getEnabledTemplateIds(config) {
  const ids = [];
  const add = (branch) => {
    if (branch?.enabled && branch.templateId) ids.push(Number(branch.templateId));
  };
  for (const key of ["serviceReminder", "productReminder", "packageExpiry", "membershipExpiry"]) add(config[key]);
  for (const key of ["bookingConfirmation", "bookingCompleted", "cancellation"]) {
    add(config[key]?.customer);
    add(config[key]?.owner);
  }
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

    const { config, errors } = validateAndNormalizeConfig(input, setting?.value);
    if (errors.length) {
      return res.status(400).json({
        error: errors[0].message,
        code: errors[0].code,
        fields: errors,
      });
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

    const saved = await prisma.tenantSetting.upsert({
      where: { tenantId_key: { tenantId: req.user.tenantId, key: CONFIG_KEY } },
      create: {
        tenantId: req.user.tenantId,
        key: CONFIG_KEY,
        value: sanitizeJsonForStringColumn(config),
        category: CONFIG_CATEGORY,
      },
      update: {
        value: sanitizeJsonForStringColumn(config),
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
