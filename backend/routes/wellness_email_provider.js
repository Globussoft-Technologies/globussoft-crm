"use strict";

const express = require("express");
const { verifyToken, verifyRole } = require("../middleware/auth");
const { writeAudit } = require("../lib/audit");
const prisma = require("../lib/prisma");
const wellnessSendGrid = require("../services/wellnessSendGrid");

const router = express.Router();

async function requireWellness(req, res) {
  const tenant = await prisma.tenant.findUnique({
    where: { id: req.user.tenantId },
    select: { vertical: true },
  });
  if (String(tenant?.vertical || "").toLowerCase() === "wellness") return true;
  res.status(403).json({ error: "Wellness email settings are available for Wellness CRM tenants only", code: "WELLNESS_ONLY" });
  return false;
}

function encryptionFailure(error) {
  return [
    "WELLNESS_SENDGRID_ENCRYPTION_UNAVAILABLE",
    "WELLNESS_SENDGRID_CREDENTIAL_NOT_ENCRYPTED",
    "WELLNESS_SENDGRID_CREDENTIAL_INVALID",
  ].includes(error.code);
}

router.get("/", verifyToken, async (req, res) => {
  try {
    if (!await requireWellness(req, res)) return;
    const config = await wellnessSendGrid.readTenantConfig(req.user.tenantId);
    const status = wellnessSendGrid.publicStatus(config);
    if (String(req.user.role || "").toUpperCase() !== "ADMIN") {
      return res.json({ configured: status.configured, source: status.source });
    }
    return res.json(status);
  } catch (error) {
    const encrypted = encryptionFailure(error);
    res.status(encrypted ? 503 : 500).json({
      error: encrypted ? "Wellness email credentials cannot be decrypted safely" : "Wellness email settings could not be loaded",
      code: encrypted ? error.code : "WELLNESS_SENDGRID_READ_FAILED",
    });
  }
});

router.put("/", verifyToken, verifyRole(["ADMIN"]), async (req, res) => {
  try {
    if (!await requireWellness(req, res)) return;
    const saved = await wellnessSendGrid.saveTenantConfig(req.user.tenantId, req.body || {});
    await writeAudit("TenantSetting", "UPDATE", saved.row.id, req.user.userId, req.user.tenantId, {
      key: wellnessSendGrid.CONFIG_KEY,
      fromEmail: saved.config.fromEmail,
      fromName: saved.config.fromName,
    });
    res.json(wellnessSendGrid.publicStatus({ row: saved.row, config: saved.config }));
  } catch (error) {
    const encrypted = encryptionFailure(error);
    const status = encrypted ? 503 : (error.status || 500);
    res.status(status).json({
      error: encrypted ? "Wellness email credential encryption is not configured" : (error.message || "Wellness email settings could not be saved"),
      code: encrypted ? error.code : (error.code || "WELLNESS_SENDGRID_SAVE_FAILED"),
    });
  }
});

router.delete("/", verifyToken, verifyRole(["ADMIN"]), async (req, res) => {
  try {
    if (!await requireWellness(req, res)) return;
    const deleted = await wellnessSendGrid.deleteTenantConfig(req.user.tenantId);
    await writeAudit("TenantSetting", "DELETE", null, req.user.userId, req.user.tenantId, { key: wellnessSendGrid.CONFIG_KEY });
    res.json({ ...wellnessSendGrid.publicStatus(null), removed: deleted.count > 0 });
  } catch {
    res.status(500).json({ error: "Wellness email settings could not be removed", code: "WELLNESS_SENDGRID_DELETE_FAILED" });
  }
});

module.exports = router;
