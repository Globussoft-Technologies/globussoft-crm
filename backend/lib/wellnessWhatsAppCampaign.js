"use strict";

const prisma = require("./prisma");
const { loadAudience } = require("./wellnessCampaignAudience");
const { isTemplateApprovedForCurrentAccount } = require("./whatsappTemplateSyncState");
const { getQueue } = require("./whatsappQueue");
const cronRegistry = require("./cronRegistry");
const storage = require("../services/s3Service");
const { randomUUID } = require("node:crypto");
const mediaTypes = { IMAGE: ["image/jpeg", "image/png"], VIDEO: ["video/mp4"], DOCUMENT: ["application/pdf"] };
function matchesFileFormat(file) {
  const bytes = file.buffer;
  switch (file.mimetype) {
    case "image/jpeg": return bytes.subarray(0, 3).equals(Buffer.from([255, 216, 255]));
    case "image/png": return bytes.subarray(0, 8).equals(Buffer.from("89504e470d0a1a0a", "hex"));
    case "video/mp4": return bytes.length >= 12 && bytes.toString("ascii", 4, 8) === "ftyp";
    case "application/pdf": return bytes.toString("ascii", 0, 5) === "%PDF-";
    default: return false;
  }
}

const statuses = {
  pending: ["QUEUED"],
  sent: ["SENT", "DELIVERED", "READ"],
  delivered: ["DELIVERED", "READ"],
  read: ["READ"],
  failed: ["FAILED"],
};

function reject(message, code = "INVALID_CAMPAIGN", status = 400) {
  throw Object.assign(new Error(message), { publicCode: code, status });
}

function summary(row, groups) {
  const counts = { all: 0, pending: 0, sent: 0, delivered: 0, read: 0, failed: 0 };
  for (const group of groups) {
    counts.all += group._count._all;
    for (const [key, states] of Object.entries(statuses)) {
      if (states.includes(group.status)) counts[key] += group._count._all;
    }
  }
  let status = "Completed";
  if (counts.pending) status = row.scheduledAt > new Date() ? "Scheduled" : "Sending";
  else if (counts.failed === counts.all && counts.all) status = "Failed";
  return { id: row.id, name: row.name, categoryKey: row.categoryKey, templateName: row.templateName,
    scheduledAt: row.scheduledAt, createdAt: row.createdAt, status, counts };
}

function validateVariables(template, variables, input = {}, file) {
  const header = String(template.headerType || "NONE").toUpperCase();
  let buttons;
  try { buttons = typeof template.buttons === "string" ? JSON.parse(template.buttons) : template.buttons; }
  catch { reject("Choose a template with supported buttons."); }
  const placeholder = /\{\{|\}\}/;
  if (!["TEXT", "NONE", ...Object.keys(mediaTypes)].includes(header) || placeholder.test(template.footer || "") ||
      placeholder.test((template.headerContent || "").replaceAll("{{1}}", "")) ||
      (buttons && !Array.isArray(buttons))) reject("Unsupported template components.");
  const extra = [];
  if (mediaTypes[header]) {
    if (!file?.size || !mediaTypes[header].includes(file.mimetype) || !matchesFileFormat(file) ||
        file.size > (header === "IMAGE" ? 5 : 16) * 1024 * 1024) reject("Choose a valid campaign " + header.toLowerCase() + ".");
  } else if (file) reject("This template does not accept a media attachment.");
  if (header === "TEXT" && template.headerContent?.includes("{{1}}")) {
    if (typeof input.headerText !== "string" || !input.headerText.trim() || input.headerText.length > 60) reject("Enter the header variable.");
    extra.push({ type: "header", parameters: [{ type: "text", text: input.headerText.trim() }] });
  }
  for (const [index, button] of (buttons || []).entries()) {
    if (!button || !["QUICK_REPLY", "URL", "PHONE_NUMBER"].includes(button.type) || placeholder.test(button.text || "")) reject("Unsupported template button.");
    if (button.type === "QUICK_REPLY" && button.text) {
      extra.push({ type: "button", sub_type: "quick_reply", index: String(index), parameters: [{ type: "payload", payload: button.text }] });
    }
    if (button.type !== "URL") continue;
    const url = button.url || "";
    if (placeholder.test(url.replace(/\{\{1\}\}$/, ""))) reject("Unsupported button URL.");
    if (url.endsWith("{{1}}")) {
      const suffix = input.buttonValues?.[index];
      if (typeof suffix !== "string" || !suffix.trim() || suffix.length > 1024) reject("Enter the button URL suffix.");
      extra.push({ type: "button", sub_type: "url", index: String(index), parameters: [{ type: "text", text: suffix.trim() }] });
    }
  }
  const tokens = [...String(template.body).matchAll(/\{\{(.*?)\}\}/g)].map(match => match[1]);
  const ordered = [...new Set(tokens)].sort((a, b) => Number(a) - Number(b));
  if (!template.body?.trim() || placeholder.test(template.body.replace(/\{\{\d+\}\}/g, "")) ||
      ordered.some((n, i) => n !== String(i + 1)) || !Array.isArray(variables) || variables.length !== ordered.length) {
    reject("Fill every numbered template variable.");
  }
  for (const v of variables) {
    if (!v || !["name", "phone", "text"].includes(v.source) ||
        (v.source === "text" && (typeof v.value !== "string" || !v.value.trim() || v.value.length > 1024))) {
      reject("Each variable needs a recipient field or a message value.");
    }
  }
  return extra;
}

async function createCampaign(tenantId, userId, input, file) {
  const { requestKey, templateId, categoryKey, phones, variables } = input;
  if (!/^[a-zA-Z0-9-]{8,64}$/.test(requestKey || "")) reject("Missing campaign request identifier.");
  const where = { tenantId_requestKey: { tenantId, requestKey } };
  const existing = await prisma.wellnessWhatsAppCampaign.findUnique({ where, select: { id: true } });
  if (existing) return existing;
  const name = typeof input.name === "string" ? input.name.trim() : "";
  const runAt = input.scheduledAt ? new Date(input.scheduledAt) : new Date();
  if (!name || name.length > 100 || !Number.isSafeInteger(Number(templateId)) ||
      !Array.isArray(phones) || !phones.length || phones.length > 1000) reject("Enter a campaign name, choose a template and select up to 1,000 recipients.");
  if (input.scheduledAt && !(runAt.getTime() > Date.now())) reject("Choose a future send time.");
  const [config, template] = await Promise.all([
    prisma.whatsAppConfig.findFirst({ where: { tenantId, provider: "meta_cloud", isActive: true } }),
    prisma.whatsAppTemplate.findFirst({ where: { tenantId, id: Number(templateId), purpose: "CAMPAIGN", purposeCategoryKey: categoryKey } }),
  ]);
  if (!config?.accessToken || !config.phoneNumberId || config.businessRestricted || config.disconnectedAt ||
      (config.tokenExpiresAt && config.tokenExpiresAt <= new Date())) reject("Reconnect WhatsApp Business in Settings before sending.", "WHATSAPP_UNAVAILABLE", 422);
  if (!categoryKey || !template || template.purposeCategoryKey !== categoryKey || !isTemplateApprovedForCurrentAccount(template, config)) {
    reject("Choose a Meta-approved template synced for this account and category.", "TEMPLATE_UNAVAILABLE", 422);
  }
  const components = validateVariables(template, variables, input, file);
  if (!cronRegistry.listRegistered().some(engine => engine.name === "whatsappOutboundEngine" && engine.scheduled)) {
    reject("WhatsApp delivery is paused. Resume the outbound worker and try again.", "WHATSAPP_DISPATCHER_PAUSED", 503);
  }
  const audience = new Map((await loadAudience(tenantId)).map(row => [row.phone, row]));
  const recipients = [...new Set(phones)].map(phone => audience.get(phone));
  if (recipients.some(row => !row)) reject("Some recipients are no longer eligible. Review your selection.", "AUDIENCE_CHANGED", 409);
  let attachment;
  if (file) {
    const url = await storage.uploadFile(file.buffer, file.originalname, file.mimetype, `whatsapp/${tenantId}/campaigns/${randomUUID()}`);
    attachment = { url, type: template.headerType.toLowerCase(), mime: file.mimetype, filename: file.originalname };
  }
  try {
    return await prisma.$transaction(async db => {
      const campaign = await db.wellnessWhatsAppCampaign.create({ data: {
        tenantId, requestKey, name, categoryKey, templateName: template.name, scheduledAt: runAt,
      }, select: { id: true } });
      await db.whatsAppMessage.createMany({ data: recipients.map(row => {
        const parameters = variables.map(v => v.source === "text" ? v.value.trim() : row[v.source]);
        return { tenantId, userId, wellnessCampaignId: campaign.id, campaignRecipientName: row.name.slice(0, 191),
          to: row.phone.replace(/^\+/, ""), from: config.phoneNumberId, status: "QUEUED", templateName: template.name,
          body: template.body.replace(/\{\{(\d+)\}\}/g, (_, n) => parameters[Number(n) - 1]),
          interactiveJson: JSON.stringify({ parameters, businessAccountId: config.businessAccountId,
            ...(attachment && { attachment }), ...(components.length && { components }) }) };
      }) });
      const messages = await db.whatsAppMessage.findMany({ where: { tenantId, wellnessCampaignId: campaign.id }, select: { id: true } });
      await getQueue().enqueueCampaign({ db, tenantId, runAt, messageIds: messages.map(m => m.id) });
      return campaign;
    });
  } catch (err) {
    // Each transaction attempt owns its upload. Prisma rolls back its message
    // rows on failure, including attempts that lose the request-key race.
    if (attachment) await storage.deleteFile(storage.extractKeyFromUrl(attachment.url) || attachment.url).catch(cleanupError => {
      console.warn("[wellness campaigns] attachment cleanup failed", cleanupError.code || cleanupError.name);
    });
    if (err.code === "P2002") {
      const concurrent = await prisma.wellnessWhatsAppCampaign.findUnique({ where, select: { id: true } });
      if (concurrent) return concurrent;
    }
    throw err;
  }
}

module.exports = { createCampaign, summary, statuses, validateVariables };
