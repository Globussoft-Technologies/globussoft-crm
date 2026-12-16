// @ts-check
//
// WhatsApp routes — /api/whatsapp/*
//
// Existing surface:
//   POST   /send                      — send session-text or template message
//   GET    /messages                  — list messages (paginated)
//   GET    /templates                 — list templates
//   POST   /templates                 — create template (PENDING until Meta-approved)
//   PUT    /templates/:id             — update template body
//   DELETE /templates/:id             — delete template
//   POST   /templates/:id/sync        — pull approval-status from Meta
//   GET    /config (ADMIN)            — list provider configs (masked accessToken)
//   PUT    /config/:provider (ADMIN)  — upsert provider config
//   GET    /webhook                   — Meta verify (no auth)
//   POST   /webhook                   — Meta event ingress (no auth)
//
// Wave 2 Agent KK additions — 2-way completion:
//   GET    /threads                   — list threads for tenant (paginated, filterable)
//   GET    /threads/:id               — thread detail with last 50 messages
//   POST   /threads/:id/assign        — set assignedToId + audit
//   POST   /threads/:id/close         — set status=CLOSED
//   POST   /threads/:id/snooze        — set status=SNOOZED + snoozedUntil
//   POST   /threads/:id/mark-read     — zero unreadCount
//   POST   /threads/bulk-delete       — batch-delete conversations (admin)
//   POST   /opt-outs                  — manual opt-out (admin/manager)
//   GET    /opt-outs                  — list opt-outs (filter by phone)
//   DELETE /opt-outs/:id              — re-opt-in (admin)
//
// The webhook handler now upserts a WhatsAppThread on every inbound message
// and detects "STOP" / "UNSUBSCRIBE" keywords to auto-record opt-out.
// The /send handler rejects 422 CONTACT_OPTED_OUT for opted-out recipients
// (DPDP / TRAI compliance).

const express = require("express");
const crypto = require("crypto");
const router = express.Router();
const prisma = require("../lib/prisma");
const { verifyToken } = require("../middleware/auth");
const { roleOrWellnessPermissionForSharedRoute } = require("../middleware/wellnessPermissionGate");
const { requirePermission, userHasPermission } = require("../middleware/requirePermission");
const wellnessWhatsAppGate = (action, legacyRoles = ["ADMIN", "MANAGER", "USER"]) =>
  roleOrWellnessPermissionForSharedRoute(legacyRoles, [{ module: "whatsapp", action }]);
const whatsappWritePermissionGate = requirePermission("whatsapp", "write");
const whatsappUpdatePermissionGate = requirePermission("whatsapp", "update");
const wellnessWhatsAppReadGate = wellnessWhatsAppGate("read");
const wellnessWhatsAppWriteGate = wellnessWhatsAppGate("write");
const wellnessWhatsAppUpdateGate = wellnessWhatsAppGate("update");
const wellnessWhatsAppDeleteGate = wellnessWhatsAppGate("delete");
const wellnessSettingsManageGate = requirePermission("settings", "manage");
const { whatsappSendLimiter, webhookLimiter } = require("../middleware/apiRateLimiters");
const {
  sendTemplate,
  sendText,
  submitTemplateToMeta,
  uploadTemplateSample,
  deleteTemplateFromMeta,
} = require("../services/whatsappProvider");
const { toE164 } = require("../utils/deduplication");
const { sanitizeJson, sanitizeText } = require("../lib/sanitizeJson");
const {
  getCurrentAccountSync,
  isTemplateSyncedFromCurrentAccount,
  isTemplateApprovedForCurrentAccount,
} = require("../lib/whatsappTemplateSyncState");
const { writeAudit } = require("../lib/audit");
const { resolveValue, fallbackFor } = require("../lib/genericEmailTemplateRenderer");
const { createSelectionLink } = require("../lib/genericPickupPlotSelection");
const cronRegistry = require("../lib/cronRegistry");
const {
  encryptCredential,
  decryptCredential,
  looksLikeMaskedSentinel,
  maskConfigRow,
} = require("../lib/credentialMasking");
const {
  leadStatusKey,
  TEMPLATE_SETTING_KEY,
  queueGenericBulkContact,
  upsertGenericWhatsAppThread,
} = require("../lib/genericWebFormWhatsApp");
// Per-tenant manual Meta Cloud connect (validate-with-Meta-then-activate).
// Companion to lib/whatsappOnboardingService.js, which owns the Embedded
// Signup path that stays feature-flagged until Meta App Review clears.
const {
  META_CLOUD_PROVIDER,
  validateAndConnect,
  disconnect: waDisconnect,
  getConnectionState,
} = require("../lib/whatsappTenantConnect");
// #681: Unified Inbox / WhatsApp threads expose lead `contactPhone` +
// `contact.phone` + `contact.email` in list views. Mask for low-trust
// viewers (USER role on generic / telecaller / helper on wellness).
const {
  maskPhone,
  maskName,
  maskEmail,
  auditDisclosureDetails,
} = require("../lib/piiMask");

// #651 — third-party credentials on WhatsAppConfig. GET masks; PUT requires
// full fresh value; rotation stamps lastRotatedAt + emits audit row.
const WA_SECRET_FIELDS = ["appSecret", "accessToken", "webhookVerifyToken"];
const WHATSAPP_OUTBOUND_ENGINE = "whatsappOutboundEngine";

const GENERIC_TEMPLATE_FALLBACK_MAPPING = Object.freeze({
  1: "contact.first_name",
  2: "contact.company",
  3: "contact.email",
  4: "contact.phone",
  5: "organization.name",
  6: "form.name",
  7: "system.pickupPlotLink",
});

const WELLNESS_AUTOMATION_TEMPLATE_CATEGORIES = Object.freeze({
  bookingReminder: "Upcoming booking reminder",
  serviceReminder: "Service reminder",
  productReminder: "Product reminder",
  bookingConfirmation: "Booking confirmation",
  cancellation: "Booking cancellation",
  bookingCompleted: "Booking completed",
  packageExpiry: "Package expiry",
  membershipExpiry: "Membership expiry",
  birthday: "Birthday greeting",
  anniversary: "Anniversary greeting",
});

const WELLNESS_CAMPAIGN_TEMPLATE_CATEGORIES = new Map([
  ["campaign:announcement", "Announcement"],
  ["campaign:inactive-customer", "Inactive Customer"],
  ["campaign:internal", "Internal"],
  ["campaign:prepaid", "Prepaid"],
  ["campaign:promotion-general", "Promotion – General"],
  ["campaign:promotion-services", "Promotion – Services"],
  ["campaign:referral", "Referral"],
  ["campaign:reminders", "Reminders"],
  ["campaign:special-occasion", "Special Occasion"],
]);

async function resolveTemplateOrganization(tenantId, purpose, purposeCategoryKey) {
  const normalizedPurpose = String(purpose || "UNCLASSIFIED").toUpperCase();
  if (!["AUTOMATION", "CAMPAIGN", "UNCLASSIFIED"].includes(normalizedPurpose)) {
    return { error: "Choose Automation or Campaign as the template purpose.", code: "INVALID_TEMPLATE_PURPOSE" };
  }
  if (normalizedPurpose === "UNCLASSIFIED") {
    return { purpose: normalizedPurpose, purposeCategoryKey: null, purposeCategoryName: null };
  }
  if (normalizedPurpose === "AUTOMATION") {
    const categoryName = WELLNESS_AUTOMATION_TEMPLATE_CATEGORIES[purposeCategoryKey];
    if (!categoryName) {
      return { error: "Choose a Wellness automation category.", code: "INVALID_AUTOMATION_CATEGORY" };
    }
    return { purpose: normalizedPurpose, purposeCategoryKey, purposeCategoryName: categoryName };
  }

  const categoryName = WELLNESS_CAMPAIGN_TEMPLATE_CATEGORIES.get(purposeCategoryKey);
  if (categoryName) {
    return { purpose: normalizedPurpose, purposeCategoryKey, purposeCategoryName: categoryName };
  }
  const match = String(purposeCategoryKey || "").match(/^campaign:(\d+)$/);
  if (!match) {
    return { error: "Choose a campaign category for this template.", code: "CAMPAIGN_CATEGORY_REQUIRED" };
  }
  const campaign = await prisma.campaign.findFirst({
    where: { id: Number(match[1]), tenantId, channel: "WHATSAPP" },
    select: { id: true, name: true },
  });
  if (!campaign) {
    return { error: "That WhatsApp campaign was not found for this account.", code: "CAMPAIGN_NOT_FOUND" };
  }
  return {
    purpose: normalizedPurpose,
    purposeCategoryKey: `campaign:${campaign.id}`,
    purposeCategoryName: sanitizeText(campaign.name),
  };
}

function normalizeWhatsAppTemplateButtons(value) {
  if (!Array.isArray(value)) return [];
  if (value.length > 10) throw new Error("Choose at most 10 buttons.");
  let websites = 0;
  let phones = 0;
  let previousGroup;
  let switches = 0;
  return value.map(button => {
    const type = String(button?.type || "").toUpperCase();
    const text = sanitizeText(String(button?.text || "").trim());
    if (!text || text.length > 25) throw new Error("Button labels must contain 1 to 25 characters.");
    const group = type === "QUICK_REPLY" ? "reply" : "action";
    if (previousGroup && previousGroup !== group) switches++;
    previousGroup = group;
    if (switches > 1) throw new Error("Keep quick reply buttons together and action buttons together.");
    if (type === "QUICK_REPLY") return { type, text };
    if (type === "URL") {
      if (++websites > 2) throw new Error("Choose at most two website buttons.");
      let url;
      try { url = new URL(button.url); } catch { /* validated below */ }
      if (!url || !["http:", "https:"].includes(url.protocol)) throw new Error("Enter a valid website URL.");
      return { type, text, url: String(button.url).trim() };
    }
    if (type === "PHONE_NUMBER") {
      if (++phones > 1) throw new Error("Choose at most one phone button.");
      const phone = String(button.phone_number || "").trim();
      if (!/^\+[1-9]\d{1,14}$/.test(phone)) throw new Error("Enter an international phone number with its country code.");
      return { type, text, phone_number: phone };
    }
    throw new Error("Choose a supported button action.");
  });
}

function parseVariableMapping(value) {
  if (value && typeof value === "object") return value;
  try {
    const parsed = JSON.parse(value || "{}");
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch (_error) {
    return {};
  }
}

function genericTemplateParameters(template, context) {
  const mapping = parseVariableMapping(template.variableMapping);
  const indexes = [...new Set(
    [...String(template.body || "").matchAll(/\{\{(\d+)\}\}/g)].map((match) => Number(match[1])),
  )].sort((left, right) => left - right);
  return indexes.map((index) => {
    const path = mapping[index] || GENERIC_TEMPLATE_FALLBACK_MAPPING[index] || "";
    return String(resolveValue(path, context) ?? fallbackFor(path));
  });
}

function genericContactContext(contact) {
  const names = String(contact?.name || "").trim().split(/\s+/).filter(Boolean);
  let tags = [];
  try { tags = contact?.tagsJson ? JSON.parse(contact.tagsJson) : []; } catch (_error) { tags = []; }
  const customFields = (contact?.leadCustomFieldValues || []).map((value) => ({
    key: value.field?.fieldKey,
    label: value.field?.label,
    value: value.valueText ?? value.valueNumber ?? value.valueDate ?? value.valueBool ?? "",
  })).filter((value) => value.key);
  return {
    ...contact,
    first_name: names[0] || "there",
    last_name: names.slice(1).join(" "),
    tags,
    custom: Object.fromEntries(customFields.map((value) => [value.key, value.value])),
    customFields,
  };
}

// ─── Phone helpers (Wave 2 Agent KK) ───────────────────────────────────────
// Inbound webhook messages from Meta arrive as digits-only ("919876543210"),
// while the operator UI / external partner API canonicalises to E.164
// ("+919876543210"). We normalise to E.164 at thread-key creation so both
// directions agree on a single key.
function normalizeToE164(phone) {
  if (!phone) return null;
  const e164 = toE164(phone);
  if (e164) return e164;
  // toE164 returns null for non-Indian / unrecognised shapes; fall back to
  // adding "+" if the input looks E.164-ish (digits-only, ≥10 chars). This
  // keeps cross-border WABA usage working even though IN-only utils.toE164
  // doesn't recognise e.g. US +1xxxxxxxxxx.
  const stripped = String(phone).replace(/[^0-9+]/g, "");
  if (stripped.startsWith("+") && stripped.length >= 11) return stripped;
  if (/^[0-9]{10,15}$/.test(stripped)) return "+" + stripped;
  return null;
}

// ─── Opt-out detection (Wave 2 Agent KK) ───────────────────────────────────
// DPDP/TRAI compliance: inbound message bodies that match these keywords
// auto-create a WhatsAppOptOut row + reply with a confirmation. Match is
// case-insensitive + whole-word (so "STOPPED" inside a sentence does NOT
// trigger; only literal "STOP" / "UNSUBSCRIBE" / "UNSUB" do).
const STOP_KEYWORDS = /^\s*(STOP|UNSUBSCRIBE|UNSUB|OPT[\s-]?OUT|STOP ALL)\s*$/i;
function isStopKeyword(body) {
  if (!body || typeof body !== "string") return false;
  return STOP_KEYWORDS.test(body.trim());
}

// ─── Send WhatsApp Message ─────────────────────────────────────────────────
router.post("/send", verifyToken, wellnessWhatsAppWriteGate, whatsappSendLimiter, async (req, res) => {
  try {
    const { to, body, templateName, parameters, contactId } = req.body;

    if (!to) {
      return res.status(400).json({ error: "to is required" });
    }
    if (!body && !templateName) {
      return res
        .status(400)
        .json({ error: "body or templateName is required" });
    }

    // Wave 2 Agent KK: opt-out gate. Reject before hitting Meta to keep
    // delivery costs + spam-flag risk down. 422 with structured `code` so
    // the frontend can show "This contact has opted out" instead of a
    // generic 500. Phone normalisation aligns with how the opt-out row
    // was stored.
    const normalizedTo = normalizeToE164(to);
    if (normalizedTo) {
      const optOut = await prisma.whatsAppOptOut.findUnique({
        where: {
          tenantId_contactPhone: {
            tenantId: req.user.tenantId,
            contactPhone: normalizedTo,
          },
        },
      });
      if (optOut) {
        return res.status(422).json({
          error: "Recipient has opted out of WhatsApp messages",
          code: "CONTACT_OPTED_OUT",
          optedOutAt: optOut.capturedAt,
          reason: optOut.reason,
        });
      }
    }

    // Get active config for this tenant.
    const config = await prisma.whatsAppConfig.findFirst({
      where: { isActive: true, tenantId: req.user.tenantId },
    });
    if (!config) {
      return res
        .status(400)
        .json({ error: "No active WhatsApp provider configured" });
    }

    // The chatbox persists messages in the outbox and relies on this engine
    // to deliver them. Do not accept a new message when this process has no
    // live worker (for example, a local test server started with
    // DISABLE_CRONS=1, or an operator-paused CronConfig); otherwise the UI
    // reports success while the message stays QUEUED forever.
    const outboundWorker = cronRegistry.listRegistered().find(
      (engine) => engine.name === WHATSAPP_OUTBOUND_ENGINE,
    );
    if (!outboundWorker?.scheduled) {
      return res.status(503).json({
        error: "WhatsApp delivery is paused because the outbound worker is not running. Start message processing and retry.",
        code: "WHATSAPP_DISPATCHER_PAUSED",
      });
    }

    // The vertical lookup keeps legacy thread reconciliation strictly scoped
    // to Generic CRM and only runs after the existing configuration gate.
    const tenant = await prisma.tenant.findUnique({
      where: { id: req.user.tenantId },
      select: { id: true, name: true, vertical: true },
    });

    let syncedMetaTemplate = null;
    if (templateName && config.provider === META_CLOUD_PROVIDER) {
      syncedMetaTemplate = await prisma.whatsAppTemplate.findFirst({
        where: { tenantId: req.user.tenantId, name: templateName },
        select: {
          id: true,
          name: true,
          body: true,
          variableMapping: true,
          status: true,
          language: true,
          lastSyncedAt: true,
        },
      });
      if (!syncedMetaTemplate) {
        return res.status(422).json({
          error: "This template has not been synced from the active WhatsApp Business account. Sync templates from Meta and try again.",
          code: "TEMPLATE_SYNC_REQUIRED",
        });
      }
      if (String(syncedMetaTemplate.status || "").toUpperCase() !== "APPROVED") {
        return res.status(422).json({
          error: "This template is not approved by Meta for the active WhatsApp Business account.",
          code: "TEMPLATE_NOT_APPROVED",
        });
      }
      if (getCurrentAccountSync(config) === null) {
        return res.status(422).json({
          error: "This template approval has not been checked against the active WhatsApp Business account. Sync templates from Meta before sending.",
          code: "TEMPLATE_SYNC_REQUIRED",
        });
      }
      if (!isTemplateSyncedFromCurrentAccount(syncedMetaTemplate, config)) {
        return res.status(422).json({
          error: "Meta did not return this template in the latest sync for the active WhatsApp Business account. Confirm that the template name and language are approved in this WABA.",
          code: "TEMPLATE_NOT_IN_ACTIVE_ACCOUNT",
        });
      }
    }

    let resolvedParameters = Array.isArray(parameters) ? parameters : [];
    let resolvedContactId = Number(contactId) || null;
    let genericTemplate = null;
    if (tenant?.vertical === "generic" && templateName) {
      genericTemplate = syncedMetaTemplate || await prisma.whatsAppTemplate.findFirst({
        where: { tenantId: req.user.tenantId, name: templateName, status: "APPROVED" },
        select: { id: true, name: true, body: true, variableMapping: true },
      });
      if (!genericTemplate) {
        return res.status(404).json({ error: "Approved WhatsApp template not found", code: "TEMPLATE_NOT_FOUND" });
      }

      const hasVariables = /\{\{\d+\}\}/.test(genericTemplate.body || "");
      if (hasVariables) {
        const digits = String(normalizedTo || "").replace(/\D/g, "");
        const phoneCandidates = [...new Set([String(to || "").trim(), normalizedTo, digits].filter(Boolean))];
        const contact = await prisma.contact.findFirst({
          where: resolvedContactId
            ? { id: resolvedContactId, tenantId: req.user.tenantId, deletedAt: null }
            : {
                tenantId: req.user.tenantId,
                deletedAt: null,
                OR: phoneCandidates.flatMap((phone) => [{ phone }, { whatsappPhone: phone }]),
              },
          select: {
            id: true, name: true, email: true, phone: true, whatsappPhone: true,
            company: true, title: true, status: true, source: true, medium: true,
            tagsJson: true, industry: true, companySize: true, linkedin: true,
            website: true, facebookUrl: true, githubUrl: true, twitterUrl: true,
            firstTouchSource: true, lastTouchSource: true, birthDate: true,
            anniversary: true, gst: true, stateCode: true, billingStateCode: true,
            externalId: true, aiScore: true,
            leadCustomFieldValues: {
              select: {
                valueText: true, valueNumber: true, valueDate: true, valueBool: true,
                field: { select: { fieldKey: true, label: true } },
              },
            },
          },
        });
        if (!contact) {
          return res.status(422).json({
            error: "Pick a Generic CRM contact so the template details can be filled automatically.",
            code: "GENERIC_TEMPLATE_CONTACT_REQUIRED",
          });
        }
        resolvedContactId = contact.id;
        const sender = await prisma.user.findFirst({
          where: { id: req.user.userId, tenantId: req.user.tenantId },
          select: { name: true, email: true },
        });
        const mapping = parseVariableMapping(genericTemplate.variableMapping);
        const needsSelectionLink = Object.values(mapping).includes("system.pickupPlotLink")
          || /\{\{7\}\}/.test(genericTemplate.body || "");
        const pickupPlotLink = needsSelectionLink
          ? createSelectionLink({ tenantId: req.user.tenantId, contactId: contact.id })
          : null;
        const contactContext = genericContactContext(contact);
        const context = {
          contact: contactContext,
          customFields: contactContext.customFields,
          organization: tenant,
          tenant,
          sender: { name: sender?.name || "our team", email: sender?.email || "", company: tenant.name || "" },
          form: { name: "Generic CRM" },
          ...(pickupPlotLink ? { system: { pickupPlotLink }, selectionLink: pickupPlotLink } : {}),
        };
        resolvedParameters = genericTemplateParameters(genericTemplate, context);
      } else {
        resolvedParameters = [];
      }
    }

    // Wave 2 Agent KK: upsert thread for the recipient phone so outbound
    // messages slot into the same conversation as inbound. lastMessageAt
    // bumped; unreadCount NOT bumped (outbound doesn't increment unread).
    let thread = null;
    if (normalizedTo) {
      thread = tenant?.vertical === "generic"
        ? await upsertGenericWhatsAppThread({
            tenantId: req.user.tenantId,
            phone: normalizedTo,
            data: { contactId: resolvedContactId || undefined },
          })
        : await prisma.whatsAppThread.upsert({
            where: {
              tenantId_contactPhone: {
                tenantId: req.user.tenantId,
                contactPhone: normalizedTo,
              },
            },
            create: {
              tenantId: req.user.tenantId,
              contactPhone: normalizedTo,
              status: "OPEN",
              contactId: resolvedContactId || null,
              lastMessageAt: new Date(),
            },
            update: { lastMessageAt: new Date() },
          });
      // Re-open closed threads when an operator sends a new outbound.
      if (thread.status === "CLOSED") {
        thread = await prisma.whatsAppThread.update({
          where: { id: thread.id },
          data: { status: "OPEN" },
        });
      }
    }

    // P3: persist the message in QUEUED state and enqueue a WaOutboundJob.
    // The whatsappOutboundEngine cron picks it up within 30s, sends via
    // Meta, retries on transient failures, marks status=SENT/FAILED, and
    // broadcasts via Socket.io. The route returns 202 immediately so the
    // caller is not blocked on Meta's HTTPS round-trip — better UX, better
    // protection against Meta latency, and the queue provides retry on
    // transient failures (5xx, 429) which the old synchronous path could
    // not. Internal callers needing direct-send still call the provider
    // helpers (`sendText`, `sendTemplate`) directly — only this route
    // (the operator-facing surface) goes async.
    // Template sends carry `templateName` + `parameters` but no free-form
    // `body`, so the stored message would render as "(empty)" in the operator
    // inbox. Render the approved template's text with the {{n}} parameters
    // substituted so the chat shows what was actually sent to the customer.
    let storedBody = body || null;
    if (!storedBody && templateName) {
      const tpl = genericTemplate || await prisma.whatsAppTemplate
        .findFirst({
          where: { tenantId: req.user.tenantId, name: templateName },
          select: { body: true },
        })
        .catch(() => null);
      const params = resolvedParameters;
      if (tpl?.body) {
        storedBody = tpl.body.replace(/\{\{(\d+)\}\}/g, (match, n) => {
          const val = params[parseInt(n, 10) - 1];
          const text = val && typeof val === "object" ? val.text : val;
          return text != null && text !== "" ? String(text) : match;
        });
      } else {
        // Template text not found locally — at least label the bubble with
        // the template name instead of leaving it "(empty)".
        storedBody = `[template: ${templateName}]`;
      }
    }

    const message = await prisma.whatsAppMessage.create({
      data: {
        // Meta's Cloud API expects the full international recipient number.
        // The thread key is already canonicalized above, but older chatbox
        // callers can submit a local 10-digit number. Persist the same
        // country-coded digits used by the API Setup send example so the
        // outbox worker does not send an unqualified local number.
        to: normalizedTo ? normalizedTo.replace(/\D/g, "") : to,
        from: config.phoneNumberId || "",
        body: storedBody,
        direction: "OUTBOUND",
        status: "QUEUED",
        templateName: templateName || null,
        // Persist template parameters so the outbound cron can pass them to
        // Meta. Without this it sent parameters:[] → Meta #132000 "Number of
        // parameters does not match" for templates with {{n}} placeholders.
        interactiveJson:
          templateName && resolvedParameters.length
            ? JSON.stringify({ parameters: resolvedParameters })
            : null,
        contactId: resolvedContactId || null,
        userId: req.user.userId,
        tenantId: req.user.tenantId,
        threadId: thread?.id || null,
      },
    });

    // Enqueue. Failure here is fatal — we already wrote the message row,
    // so without a job the cron will never pick it up. Mark the message
    // FAILED and return 500 in that case so the caller knows their send
    // didn't actually queue.
    try {
      const { getQueue } = require("../lib/whatsappQueue");
      await getQueue().enqueueSend({
        messageId: message.id,
        tenantId: req.user.tenantId,
      });
    } catch (enqueueErr) {
      console.error("[whatsapp /send] enqueue failed:", enqueueErr);
      await prisma.whatsAppMessage
        .update({
          where: { id: message.id },
          data: {
            status: "FAILED",
            errorMessage: `enqueue failed: ${enqueueErr.message}`,
          },
        })
        .catch(() => {});
      return res.status(500).json({
        success: false,
        messageId: message.id,
        error: "Failed to enqueue send",
        code: "ENQUEUE_FAILED",
      });
    }

    if (req.io) {
      req.io.emit("whatsapp:queued", {
        messageId: message.id,
        to,
        threadId: thread?.id || null,
      });
    }

    // 202 Accepted — the message is QUEUED. Caller polls /api/whatsapp/messages
    // or listens on Socket.io 'whatsapp:sent' / 'whatsapp:status' for the
    // eventual SENT / DELIVERED / READ / FAILED transitions.
    res.status(202).json({
      success: true,
      messageId: message.id,
      status: "QUEUED",
      threadId: thread?.id || null,
    });
    // unused legacy reference — kept to satisfy a require() warning silencer
    // Keep the durable queue/retry path, but let an operator's chat message
    // start dispatch immediately instead of waiting for the next 30-second
    // cron tick. runTick has an overlap guard; if another tick is in progress,
    // the regular schedule will pick this job up shortly.
    cronRegistry.runTick(WHATSAPP_OUTBOUND_ENGINE, "manual").catch((err) => {
      console.error("[whatsapp /send] immediate dispatch trigger failed:", err.message);
    });
    void sendText;
    void sendTemplate;
    void decryptCredential;
  } catch (err) {
    console.error("WhatsApp send error:", err);
    res.status(500).json({ error: "Failed to send WhatsApp message" });
  }
});

// ─── List WhatsApp Messages ────────────────────────────────────────────────
router.get("/messages", verifyToken, wellnessWhatsAppReadGate, async (req, res) => {
  try {
    const { direction, contactId, status, page = 1, limit = 25 } = req.query;
    const skip = (parseInt(page) - 1) * parseInt(limit);
    const take = parseInt(limit);

    const where = { tenantId: req.user.tenantId };
    if (direction) where.direction = direction;
    if (contactId) where.contactId = parseInt(contactId);
    if (status) where.status = status;

    const [messages, total] = await Promise.all([
      prisma.whatsAppMessage.findMany({
        where,
        orderBy: { createdAt: "desc" },
        skip,
        take,
        include: { contact: { select: { id: true, name: true, phone: true } } },
      }),
      prisma.whatsAppMessage.count({ where }),
    ]);

    res.json({
      messages,
      pagination: {
        total,
        page: parseInt(page),
        limit: take,
        pages: Math.ceil(total / take),
      },
    });
  } catch (err) {
    console.error("WhatsApp list error:", err);
    res.status(500).json({ error: "Failed to fetch messages" });
  }
});

// DELETE /api/whatsapp/messages/dispatch-log — requires whatsapp.delete.
//
// Powers the "Clear dispatch log" button on the travel WhatsApp dispatch
// log page (frontend/src/pages/travel/WhatsAppLog.jsx). WhatsAppMessage is
// the SAME table the interactive WhatsApp Chat/Inbox feature uses (Sync
// Lead, live customer conversations) — a naive tenant-wide deleteMany would
// destroy real chat history, not just automated dispatches. Scoped to
// `threadId: null` ONLY: rows with no linked WhatsAppThread are exactly the
// automated sends (OTPs, cron reminders, boarding-pass/itinerary pushes)
// that were never part of an interactive chat — see
// services/watiClient.js's persistMessageRow() comment, which explicitly
// documents thread-linked vs thread-less rows sharing this one persist
// path. Messages inside an active chat thread are never touched.
router.delete(
  "/messages/dispatch-log",
  verifyToken,
  requirePermission("whatsapp", "delete"),
  async (req, res) => {
  try {
    const where = { tenantId: req.user.tenantId, threadId: null };
    const { count } = await prisma.whatsAppMessage.deleteMany({ where });
    await writeAudit(
      "WhatsAppMessage",
      "CLEAR_DISPATCH_LOG",
      0,
      req.user.userId,
      req.user.tenantId,
      { deletedCount: count },
    );
    res.json({ success: true, deletedCount: count });
  } catch (err) {
    console.error("[whatsapp] clear dispatch log error:", err.message);
    res.status(500).json({ error: "Failed to clear dispatch log" });
  }
});

// ─── WhatsApp Stats — tenant-wide aggregate ────────────────────────────────
//
// GET /api/whatsapp/stats — first /stats endpoint on the WhatsApp route.
// Mirrors the canonical /stats template (travel_suppliers.js slice 23): a
// read-only meta surface that returns an anodyne aggregate over the
// tenant's WhatsAppMessage rows. Powers the Inbox/Channels page header
// strip without N+1 round-trips (count + groupBy(direction) +
// groupBy(status) + filtered counts + max(createdAt)).
//
// Auth: verifyToken only — mirrors GET /messages (USER-readable; counts +
// timestamps are anodyne, no PII surfaced).
//
// Query params:
//   ?from — optional ISO date bound on createdAt (gte). Invalid → 400 INVALID_DATE.
//   ?to   — optional ISO date bound on createdAt (lte). Invalid → 400 INVALID_DATE.
//
// Tenant-scoped via req.user.tenantId. NO audit row written (read-only
// meta surface, mirrors /commission-profiles/stats + /suppliers/stats).
//
// Response shape:
//   {
//     total: <int>,
//     byDirection: { INBOUND: <int>, OUTBOUND: <int> },
//     byStatus:    { QUEUED: <int>, SENT: <int>, DELIVERED: <int>,
//                    READ: <int>, FAILED: <int>, ... },
//     deliveredCount: <int>,   // status IN ('DELIVERED', 'READ')
//     failedCount:    <int>,   // status = 'FAILED'
//     inboundCount:   <int>,   // direction = 'INBOUND'
//     lastMessageAt:  <ISO|null>,
//   }
router.get("/stats", verifyToken, wellnessWhatsAppReadGate, async (req, res) => {
  try {
    const where = { tenantId: req.user.tenantId };

    // Optional ISO date bounds on createdAt.
    const fromRaw = req.query.from ? String(req.query.from) : null;
    const toRaw = req.query.to ? String(req.query.to) : null;
    if (fromRaw) {
      const d = new Date(fromRaw);
      if (Number.isNaN(d.getTime())) {
        return res.status(400).json({
          error: "from must be a valid ISO date",
          code: "INVALID_DATE",
        });
      }
      where.createdAt = Object.assign(where.createdAt || {}, { gte: d });
    }
    if (toRaw) {
      const d = new Date(toRaw);
      if (Number.isNaN(d.getTime())) {
        return res.status(400).json({
          error: "to must be a valid ISO date",
          code: "INVALID_DATE",
        });
      }
      where.createdAt = Object.assign(where.createdAt || {}, { lte: d });
    }

    const [
      total,
      directionGroups,
      statusGroups,
      deliveredCount,
      failedCount,
      inboundCount,
      latestRow,
    ] = await Promise.all([
      prisma.whatsAppMessage.count({ where }),
      prisma.whatsAppMessage.groupBy({
        by: ["direction"],
        where,
        _count: { _all: true },
      }),
      prisma.whatsAppMessage.groupBy({
        by: ["status"],
        where,
        _count: { _all: true },
      }),
      prisma.whatsAppMessage.count({
        where: { ...where, status: { in: ["DELIVERED", "READ"] } },
      }),
      prisma.whatsAppMessage.count({
        where: { ...where, status: "FAILED" },
      }),
      prisma.whatsAppMessage.count({
        where: { ...where, direction: "INBOUND" },
      }),
      prisma.whatsAppMessage.findFirst({
        where,
        orderBy: { createdAt: "desc" },
        select: { createdAt: true },
      }),
    ]);

    // Bucket directionGroups → { INBOUND, OUTBOUND }. Default both to 0
    // so the frontend's destructuring never sees `undefined`.
    const byDirection = { INBOUND: 0, OUTBOUND: 0 };
    for (const g of directionGroups || []) {
      if (!g || !g.direction) continue;
      byDirection[g.direction] = g._count?._all || 0;
    }

    // Bucket statusGroups → { <status>: <count> } object map.
    const byStatus = {};
    for (const g of statusGroups || []) {
      if (!g || !g.status) continue;
      byStatus[g.status] = g._count?._all || 0;
    }

    res.json({
      total,
      byDirection,
      byStatus,
      deliveredCount,
      failedCount,
      inboundCount,
      lastMessageAt: latestRow?.createdAt
        ? latestRow.createdAt.toISOString()
        : null,
    });
  } catch (err) {
    console.error("WhatsApp stats error:", err);
    res.status(500).json({ error: "Failed to compute stats" });
  }
});

// ────────────────────────────────────────────────────────────────────────────
// Threads (Wave 2 Agent KK)
// ────────────────────────────────────────────────────────────────────────────

// GET /threads — list threads for the current tenant
//
// Query params:
//   ?assignedToId=<int>  filter by assignee (use "0" for unassigned)
//   ?status=OPEN|PENDING_AGENT|SNOOZED|CLOSED
//   ?unread=true         filter unreadCount > 0
//   ?q=<phone-or-name>   substring match on phone or linked contact.name
//   ?page=N&limit=N      pagination (defaults: page 1, limit 25)
//
// Snooze auto-expiry: any thread whose status=SNOOZED and snoozedUntil < now
// is flipped back to OPEN as a side effect of this read. This avoids needing
// a dedicated cron tick for snooze-wakeup.
router.get("/threads", verifyToken, wellnessWhatsAppReadGate, async (req, res) => {
  try {
    const { assignedToId, status, unread, q, page = 1, limit = 25 } = req.query;
    const skip = (parseInt(page) - 1) * parseInt(limit);
    const take = Math.min(parseInt(limit), 100);

    // Auto-wake snoozed threads whose timer has elapsed.
    await prisma.whatsAppThread.updateMany({
      where: {
        tenantId: req.user.tenantId,
        status: "SNOOZED",
        snoozedUntil: { lt: new Date() },
      },
      data: { status: "OPEN", snoozedUntil: null },
    });

    const where = { tenantId: req.user.tenantId };
    if (status) where.status = String(status);
    if (assignedToId !== undefined) {
      const id = parseInt(assignedToId);
      where.assignedToId = Number.isFinite(id) && id > 0 ? id : null;
    }
    if (unread === "true" || unread === "1") {
      where.unreadCount = { gt: 0 };
    }
    if (q) {
      const term = String(q).trim();
      if (term) {
        where.OR = [
          { contactPhone: { contains: term } },
          // WhatsApp display name captured at import (the common case for the
          // travel inbox, where threads aren't linked CRM contacts).
          { contactName: { contains: term } },
          { contact: { name: { contains: term } } },
        ];
      }
    }

    const [threads, total] = await Promise.all([
      prisma.whatsAppThread.findMany({
        where,
        orderBy: { lastMessageAt: "desc" },
        skip,
        take,
        include: {
          contact: {
            select: { id: true, name: true, phone: true, email: true },
          },
          patient: { select: { id: true, name: true, phone: true } },
          assignedTo: { select: { id: true, name: true, email: true } },
        },
      }),
      prisma.whatsAppThread.count({ where }),
    ]);

    // #681: PII masking on the inbox list. Lead phone (`contactPhone` on the
    // thread itself + the nested `contact.phone`) is the leak surface; mask
    // for low-trust viewers and emit a PII_DISCLOSED audit for callers who
    // see unmasked rows.
    const canReadWhatsAppContactData = await userHasPermission(req.user, "whatsapp", "read");
    const mustMask = !canReadWhatsAppContactData;
    const outThreads = mustMask
      ? threads.map((t) => ({
          ...t,
          contactPhone: maskPhone(t.contactPhone),
          contactName: maskName(t.contactName),
          contactAvatar: null,
          contact: t.contact
            ? {
                ...t.contact,
                name: maskName(t.contact.name),
                phone: maskPhone(t.contact.phone),
                email: maskEmail(t.contact.email),
              }
            : t.contact,
          patient: t.patient
            ? {
                ...t.patient,
                name: maskName(t.patient.name),
                phone: maskPhone(t.patient.phone),
              }
            : t.patient,
        }))
      : threads;
    if (!mustMask && threads.length > 0) {
      writeAudit(
        "WhatsAppThread",
        "PII_DISCLOSED",
        null,
        req.user.userId,
        req.user.tenantId,
        auditDisclosureDetails(req, "whatsapp_threads", threads, {
          fields: [
            "contactPhone",
            "contact.name",
            "contact.phone",
            "contact.email",
          ],
        }),
      ).catch((e) =>
        console.warn("[whatsapp] audit PII_DISCLOSED failed:", e.message),
      );
    }

    res.json({
      threads: outThreads,
      pagination: {
        total,
        page: parseInt(page),
        limit: take,
        pages: Math.ceil(total / take),
      },
    });
  } catch (err) {
    console.error("WhatsApp threads list error:", err);
    res.status(500).json({ error: "Failed to fetch threads" });
  }
});

// GET /threads/:id — thread detail with the most recent messages.
//
// Pagination: `?before=<messageId>` returns the 50 messages immediately
// older than that message (for infinite-scroll-up in the UI), instead of
// the newest 50. `hasMoreMessages` tells the frontend whether another
// older page exists so it can stop issuing scroll-triggered fetches.
router.get("/threads/:id", verifyToken, wellnessWhatsAppReadGate, async (req, res) => {
  try {
    const id = parseInt(req.params.id);
    if (!Number.isFinite(id))
      return res.status(400).json({ error: "invalid id" });

    const beforeId = parseInt(req.query.before);
    const take = 50;

    const thread = await prisma.whatsAppThread.findFirst({
      where: { id, tenantId: req.user.tenantId },
      include: {
        contact: { select: { id: true, name: true, phone: true, email: true } },
        patient: { select: { id: true, name: true, phone: true } },
        assignedTo: { select: { id: true, name: true, email: true } },
      },
    });
    if (!thread) return res.status(404).json({ error: "Thread not found" });

    const where = {
      threadId: thread.id,
      tenantId: req.user.tenantId,
      // Exclude soft-deleted messages from the operator's chat view.
      // The rows stay in the DB for audit/compliance — only hidden from UI.
      deletedAt: null,
    };

    if (Number.isFinite(beforeId)) {
      const cursorMsg = await prisma.whatsAppMessage.findFirst({
        where: { id: beforeId, threadId: thread.id, tenantId: req.user.tenantId },
        select: { createdAt: true },
      });
      // Compare on createdAt (not id) since ordering is chronological —
      // guards against a beforeId from a different thread being ignored.
      if (cursorMsg) where.createdAt = { lt: cursorMsg.createdAt };
    }

    const messages = await prisma.whatsAppMessage.findMany({
      where,
      orderBy: { createdAt: "desc" },
      take: take + 1,
    });
    const hasMoreMessages = messages.length > take;
    const page = messages.slice(0, take).reverse(); // ascending for UI render

    // Check for opt-out so the frontend can disable the reply box.
    const optOut = await prisma.whatsAppOptOut.findUnique({
      where: {
        tenantId_contactPhone: {
          tenantId: req.user.tenantId,
          contactPhone: thread.contactPhone,
        },
      },
    });

    res.json({
      thread,
      messages: page,
      hasMoreMessages,
      // Include opt-out `id` so the frontend can call DELETE /opt-outs/:id
      // (the Unblock action). Without the id the frontend would have to do
      // a second lookup just to find the row to delete.
      optedOut: optOut
        ? {
            id: optOut.id,
            capturedAt: optOut.capturedAt,
            reason: optOut.reason,
            notes: optOut.notes || null,
          }
        : null,
    });
  } catch (err) {
    console.error("WhatsApp thread detail error:", err);
    res.status(500).json({ error: "Failed to fetch thread" });
  }
});

// POST /threads/:id/assign body { targetUserId }
//
// NOTE: per CLAUDE.md "Standing rules for new code", the global stripDangerous
// middleware deletes req.body.userId on every request. Use `targetUserId`
// (or `userId` is silently dropped to null and we'd unassign instead of
// rejecting bad input). Falling back to `userId` for client back-compat is
// pointless because it never reaches us.
//
// Self-assign: any logged-in user can assign to themselves
// (`targetUserId === req.user.userId`).
// Cross-assign to another user: ADMIN/MANAGER only.
// targetUserId = null clears the assignment.
router.post("/threads/:id/assign", verifyToken, wellnessWhatsAppUpdateGate, async (req, res) => {
  try {
    const id = parseInt(req.params.id);
    if (!Number.isFinite(id))
      return res.status(400).json({ error: "invalid id" });

    const { targetUserId } = req.body;
    let targetId;
    if (targetUserId === null || targetUserId === undefined) {
      targetId = null;
    } else if (
      typeof targetUserId === "number" &&
      Number.isFinite(targetUserId) &&
      Number.isInteger(targetUserId)
    ) {
      targetId = targetUserId;
    } else if (
      typeof targetUserId === "string" &&
      /^\d+$/.test(targetUserId.trim())
    ) {
      targetId = parseInt(targetUserId, 10);
    } else {
      // Reject 'not-a-number', booleans, objects, fractional, etc.
      return res.status(400).json({
        error: "targetUserId must be a number or null",
        code: "INVALID_USER_ID",
      });
    }

    const thread = await prisma.whatsAppThread.findFirst({
      where: { id, tenantId: req.user.tenantId },
    });
    if (!thread) return res.status(404).json({ error: "Thread not found" });

    if (targetId !== null) {
      // Verify target user belongs to the same tenant (cross-tenant assignment is a security hole).
      const target = await prisma.user.findFirst({
        where: { id: targetId, tenantId: req.user.tenantId },
      });
      if (!target)
        return res
          .status(404)
          .json({ error: "Target user not found in tenant" });
    }

    const updated = await prisma.whatsAppThread.update({
      where: { id: thread.id },
      data: {
        assignedToId: targetId,
        status: targetId ? "OPEN" : thread.status,
      },
    });

    await writeAudit(
      "WhatsAppThread",
      "ASSIGN",
      thread.id,
      req.user.userId,
      req.user.tenantId,
      {
        previousAssignedToId: thread.assignedToId,
        newAssignedToId: targetId,
      },
    );

    res.json(updated);
  } catch (err) {
    console.error("WhatsApp thread assign error:", err);
    res.status(500).json({ error: "Failed to assign thread" });
  }
});

// POST /threads/:id/close
// POST /send-media — upload a file to S3 and send via Meta as
// image/video/audio/document. Body: multipart/form-data with `file`
// + `to` (phone) + optional `caption`. Auto-detects type from the
// MIME type. Returns the created WhatsAppMessage row.
const multer = require("multer");
const _waUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 16 * 1024 * 1024 },
}); // 16 MB Meta limit
const s3Service = (() => {
  try {
    return require("../services/s3Service");
  } catch {
    return null;
  }
})();

router.post(
  "/send-media",
  verifyToken,
  wellnessWhatsAppWriteGate,
  _waUpload.single("file"),
  async (req, res) => {
    try {
      if (!req.file) return res.status(400).json({ error: "file is required" });
      const to = String(req.body?.to || "").trim();
      const caption = String(req.body?.caption || "").trim() || null;
      if (!to) return res.status(400).json({ error: "to is required" });
      if (!s3Service)
        return res.status(500).json({ error: "S3 service unavailable" });

      const cfg = await prisma.whatsAppConfig.findFirst({
        where: { isActive: true, tenantId: req.user.tenantId },
      });
      if (!cfg)
        return res
          .status(400)
          .json({ error: "No active WhatsApp provider configured" });
      const accessToken = decryptCredential(cfg.accessToken);

      // Detect media category from MIME type
      const mime = req.file.mimetype || "application/octet-stream";
      let waType = "document";
      if (mime.startsWith("image/")) waType = "image";
      else if (mime.startsWith("video/")) waType = "video";
      else if (mime.startsWith("audio/")) waType = "audio";

      // Upload to S3 under whatsapp/<tenantId>/outbound/<timestamp>-<file>
      const s3Url = await s3Service.uploadFile(
        req.file.buffer,
        req.file.originalname ||
          `wa-${Date.now()}.${mime.split("/")[1] || "bin"}`,
        mime,
        `whatsapp/${req.user.tenantId}/outbound`,
      );

      // POST to Meta — type-specific shape. We pass `link` since Meta can
      // pull from a public URL (no need to upload to Meta's media bucket).
      const mediaObj = { link: s3Url };
      if (
        caption &&
        (waType === "image" || waType === "video" || waType === "document")
      ) {
        mediaObj.caption = caption;
      }
      if (waType === "document") {
        mediaObj.filename = req.file.originalname || "attachment";
      }
      const payload = {
        messaging_product: "whatsapp",
        to,
        type: waType,
        [waType]: mediaObj,
      };

      const result = await new Promise((resolve) => {
        const https = require("https");
        const body = JSON.stringify(payload);
        const r = https.request(
          {
            hostname: "graph.facebook.com",
            path: `/${process.env.META_GRAPH_VERSION || "v22.0"}/${cfg.phoneNumberId}/messages`,
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              Authorization: `Bearer ${accessToken}`,
              "Content-Length": Buffer.byteLength(body),
            },
          },
          (resp) => {
            let buf = "";
            resp.on("data", (c) => (buf += c));
            resp.on("end", () => {
              let parsed = null;
              try {
                parsed = JSON.parse(buf);
              } catch {
                /* keep null */
              }
              if (resp.statusCode < 300 && parsed?.messages?.[0]?.id) {
                resolve({ ok: true, providerMsgId: parsed.messages[0].id });
              } else {
                resolve({
                  ok: false,
                  error:
                    parsed?.error?.message || buf || `HTTP ${resp.statusCode}`,
                });
              }
            });
          },
        );
        r.on("error", (e) => resolve({ ok: false, error: e.message }));
        r.write(body);
        r.end();
      });

      if (!result.ok) {
        // Best-effort: delete the orphaned S3 object since Meta rejected the send
        try {
          const key = s3Service.extractKeyFromUrl(s3Url);
          if (key) await s3Service.deleteFile(key);
        } catch {
          /* swallow */
        }
        return res.status(502).json({
          error: result.error || "Meta send-media failed",
          code: "META_MEDIA_FAILED",
        });
      }

      // Find or create thread + save the message with S3 URL
      const normalizedTo = require("../utils/deduplication").toE164(to) || to;
      const thread = await prisma.whatsAppThread.upsert({
        where: {
          tenantId_contactPhone: {
            tenantId: req.user.tenantId,
            contactPhone: normalizedTo,
          },
        },
        create: {
          tenantId: req.user.tenantId,
          contactPhone: normalizedTo,
          status: "OPEN",
          lastMessageAt: new Date(),
        },
        update: { lastMessageAt: new Date(), status: "OPEN" },
      });

      const created = await prisma.whatsAppMessage.create({
        data: {
          to: normalizedTo,
          from: cfg.phoneNumberId,
          body: caption,
          mediaUrl: s3Url,
          mediaType: mime,
          metaType: waType,
          direction: "OUTBOUND",
          status: "SENT",
          providerMsgId: result.providerMsgId,
          tenantId: req.user.tenantId,
          threadId: thread.id,
          userId: req.user.userId,
        },
      });

      res.status(201).json({ success: true, message: created, thread });
    } catch (err) {
      console.error("WhatsApp send-media error:", err);
      res
        .status(500)
        .json({ error: "Failed to send media", detail: err.message });
    }
  },
);

// POST /messages/:id/react — send an emoji reaction via Meta Cloud API.
//
// Body: { emoji: "👍" }
//
// Meta's reactions are first-class on Cloud API: POST /messages with
// `type: "reaction"` and `reaction: { message_id, emoji }`. The target
// message MUST have a Meta providerMsgId (wamid) — i.e. it must have
// gone through Meta. Messages without a providerMsgId (e.g. soft-deleted
// stubs or pre-onboarding rows) can't be reacted to and return 422.
router.post("/messages/:id/react", verifyToken, wellnessWhatsAppWriteGate, async (req, res) => {
  try {
    const id = parseInt(req.params.id);
    if (!Number.isFinite(id))
      return res.status(400).json({ error: "invalid id" });
    const emoji = String(req.body?.emoji || "").trim();
    if (!emoji) return res.status(400).json({ error: "emoji is required" });

    const msg = await prisma.whatsAppMessage.findFirst({
      where: { id, tenantId: req.user.tenantId },
      select: {
        id: true,
        providerMsgId: true,
        from: true,
        to: true,
        direction: true,
        threadId: true,
      },
    });
    if (!msg) return res.status(404).json({ error: "Message not found" });
    if (!msg.providerMsgId) {
      return res.status(422).json({
        error: "Message has no Meta providerMsgId — cannot react",
        code: "NO_PROVIDER_MSG_ID",
      });
    }

    const cfg = await prisma.whatsAppConfig.findFirst({
      where: { isActive: true, tenantId: req.user.tenantId },
    });
    if (!cfg)
      return res
        .status(400)
        .json({ error: "No active WhatsApp provider configured" });
    const accessToken = decryptCredential(cfg.accessToken);

    // Recipient is the other side of the conversation. For INBOUND
    // messages the contact is the `from` field; for OUTBOUND it's `to`.
    // We use the contact's phone (from the thread) when available, which
    // is normalised already.
    const thread = msg.threadId
      ? await prisma.whatsAppThread.findUnique({ where: { id: msg.threadId } })
      : null;
    const recipient =
      thread?.contactPhone || (msg.direction === "INBOUND" ? msg.from : msg.to);
    if (!recipient) {
      return res
        .status(422)
        .json({ error: "Cannot resolve recipient phone for reaction" });
    }

    // Direct call to Meta Cloud API. The provider helper doesn't have a
    // dedicated reaction method yet — inline the request shape here.
    const result = await new Promise((resolve) => {
      const https = require("https");
      const payload = JSON.stringify({
        messaging_product: "whatsapp",
        to: recipient.replace(/^\+/, ""),
        type: "reaction",
        reaction: { message_id: msg.providerMsgId, emoji },
      });
      const r = https.request(
        {
          hostname: "graph.facebook.com",
          path: `/${process.env.META_GRAPH_VERSION || "v22.0"}/${cfg.phoneNumberId}/messages`,
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${accessToken}`,
            "Content-Length": Buffer.byteLength(payload),
          },
        },
        (resp) => {
          let body = "";
          resp.on("data", (c) => (body += c));
          resp.on("end", () => {
            let parsed = null;
            try {
              parsed = JSON.parse(body);
            } catch {
              /* keep null */
            }
            if (resp.statusCode < 300 && parsed?.messages?.[0]?.id) {
              resolve({ ok: true, providerReactionId: parsed.messages[0].id });
            } else {
              resolve({
                ok: false,
                error:
                  parsed?.error?.message || body || `HTTP ${resp.statusCode}`,
              });
            }
          });
        },
      );
      r.on("error", (err) => resolve({ ok: false, error: err.message }));
      r.write(payload);
      r.end();
    });

    if (!result.ok) {
      return res.status(502).json({
        error: result.error || "Meta reaction send failed",
        code: "META_REACTION_FAILED",
      });
    }

    // Mirror the reaction on the local message so the UI shows it
    // immediately (CRM-side reactions wouldn't otherwise appear since
    // Meta doesn't echo our own reactions back via webhook).
    try {
      const current = await prisma.whatsAppMessage.findUnique({
        where: { id: msg.id },
        select: { reactionsJson: true },
      });
      let arr = [];
      try {
        arr = JSON.parse(current?.reactionsJson || "[]");
        if (!Array.isArray(arr)) arr = [];
      } catch {
        arr = [];
      }
      // Mark "self" by userId so the UI can label it
      arr = arr.filter((r) => r.byUserId !== req.user.userId);
      arr.push({
        emoji,
        byUserId: req.user.userId,
        addedAt: new Date().toISOString(),
      });
      await prisma.whatsAppMessage.update({
        where: { id: msg.id },
        data: { reactionsJson: JSON.stringify(arr) },
      });
    } catch (e) {
      console.warn("[whatsapp] failed to mirror local reaction:", e.message);
    }

    await writeAudit(
      "WhatsAppMessage",
      "REACT",
      msg.id,
      req.user.userId,
      req.user.tenantId,
      {
        emoji,
        providerReactionId: result.providerReactionId,
      },
    ).catch(() => {
      /* best-effort */
    });

    res.json({ success: true, providerReactionId: result.providerReactionId });
  } catch (err) {
    console.error("WhatsApp reaction error:", err);
    res
      .status(500)
      .json({ error: "Failed to send reaction", detail: err.message });
  }
});

// DELETE /messages/:id — "Delete for me" (soft-delete)
//
// Hides the message from the operator's WhatsApp chat view in the CRM.
// The row remains in the DB for audit / compliance.
//
// IMPORTANT: This does NOT delete the message from the recipient's phone.
// WhatsApp Cloud API does not support "delete for everyone" — that
// feature is consumer-app only. Operators see this caveat in the
// frontend confirm dialog before deletion.
router.delete("/messages/:id", verifyToken, wellnessWhatsAppDeleteGate, async (req, res) => {
  try {
    const id = parseInt(req.params.id);
    if (!Number.isFinite(id))
      return res.status(400).json({ error: "invalid id" });

    const msg = await prisma.whatsAppMessage.findFirst({
      where: { id, tenantId: req.user.tenantId },
      select: { id: true, threadId: true, deletedAt: true, mediaUrl: true },
    });
    if (!msg) return res.status(404).json({ error: "Message not found" });
    if (msg.deletedAt) return res.json({ success: true, alreadyDeleted: true });

    console.log(
      `[whatsapp:delete] msg ${msg.id} mediaUrl=${msg.mediaUrl || "(none)"}`,
    );

    await prisma.whatsAppMessage.update({
      where: { id: msg.id },
      data: { deletedAt: new Date() },
    });

    // Best-effort S3 cleanup. We match by THREE patterns so the cleanup
    // works even if AWS_S3_URL drifts from the actual URL prefix the
    // bucket serves on (different SDK versions / region forms / virtual-
    // hosted vs path-style):
    //   1. exact prefix match against process.env.AWS_S3_URL
    //   2. virtual-hosted: https://<bucket>.s3.<region>.amazonaws.com/...
    //   3. virtual-hosted, no region: https://<bucket>.s3.amazonaws.com/...
    // Any URL that doesn't match all three (e.g. `meta:<id>` placeholder,
    // foreign CDN) is left alone.
    let s3Removed = false;
    let s3Reason = "";
    if (!msg.mediaUrl) {
      s3Reason = "no_media";
    } else if (!s3Service) {
      s3Reason = "s3Service_unavailable";
    } else if (msg.mediaUrl.startsWith("meta:")) {
      s3Reason = "meta_placeholder_not_yet_downloaded";
    } else {
      const bucket = s3Service.BUCKET_NAME || "";
      const envBase = s3Service.S3_BASE_URL || "";
      let key = s3Service.extractKeyFromUrl(msg.mediaUrl);
      if (!key && bucket && msg.mediaUrl.includes(`/${bucket}.s3.`)) {
        // virtual-hosted: extract path after the host
        try {
          const u = new URL(msg.mediaUrl);
          key = u.pathname.replace(/^\//, "");
        } catch {
          /* invalid url */
        }
      } else if (!key && bucket && msg.mediaUrl.includes(`/${bucket}/`)) {
        // path-style: https://s3.region.amazonaws.com/<bucket>/<key>
        try {
          const u = new URL(msg.mediaUrl);
          const stripped = u.pathname.replace(new RegExp(`^/${bucket}/`), "");
          if (stripped && stripped !== u.pathname) key = stripped;
        } catch {
          /* invalid url */
        }
      }
      if (!key) {
        s3Reason = `url_doesnt_match_bucket (bucket=${bucket}, envBase=${envBase}, url=${msg.mediaUrl.slice(0, 80)}…)`;
      } else {
        try {
          await s3Service.deleteFile(key);
          s3Removed = true;
          s3Reason = `deleted key=${key}`;
        } catch (e) {
          s3Reason = `s3_delete_threw: ${e.message}`;
          console.warn(
            "[whatsapp:delete] S3 delete failed for message",
            msg.id,
            ":",
            e.message,
          );
        }
      }
    }
    console.log(
      `[whatsapp:delete] msg ${msg.id} s3Removed=${s3Removed} reason=${s3Reason}`,
    );

    await writeAudit(
      "WhatsAppMessage",
      "SOFT_DELETE",
      msg.id,
      req.user.userId,
      req.user.tenantId,
      { mode: "delete_for_me", threadId: msg.threadId, s3Removed },
    ).catch(() => {
      /* best-effort */
    });

    res.json({ success: true, s3Removed });
  } catch (err) {
    console.error("WhatsApp message delete error:", err);
    res
      .status(500)
      .json({ error: "Failed to delete message", detail: err.message });
  }
});

// POST /threads/:id/rename-contact body { name }
//
// Save / update a friendly contact name for the WhatsApp thread. Three cases:
//   1. Thread already has thread.contactId → update Contact.name
//   2. Thread has no contact but a Contact with this phone exists for tenant
//      → link the existing Contact + update its name
//   3. Neither → create a new Contact with phone + name + link to thread
//
// Phone is the dedup key (normalised) — matches the contact-by-phone pattern
// used elsewhere in the route. We use lib/deduplication.normalizePhone via
// the existing utils file so the same shape is stored.
router.post("/threads/:id/rename-contact", verifyToken, wellnessWhatsAppUpdateGate, async (req, res) => {
  try {
    const id = parseInt(req.params.id);
    if (!Number.isFinite(id))
      return res.status(400).json({ error: "invalid id" });
    const name = String(req.body?.name || "").trim();
    if (!name) return res.status(400).json({ error: "name is required" });
    if (name.length > 120)
      return res.status(400).json({ error: "name too long (max 120)" });

    const thread = await prisma.whatsAppThread.findFirst({
      where: { id, tenantId: req.user.tenantId },
      include: { contact: true },
    });
    if (!thread) return res.status(404).json({ error: "Thread not found" });

    let contact = thread.contact;
    if (contact) {
      // Case 1 — update existing linked contact's name.
      contact = await prisma.contact.update({
        where: { id: contact.id },
        data: { name },
      });
    } else {
      // Case 2 — try to find an existing contact by phone for this tenant.
      contact = await prisma.contact.findFirst({
        where: { tenantId: req.user.tenantId, phone: thread.contactPhone },
      });
      if (contact) {
        contact = await prisma.contact.update({
          where: { id: contact.id },
          data: { name },
        });
      } else {
        // Case 3 — create a new contact for this phone. Contact.email is
        // NOT NULL in the schema and (email, tenantId) is @@unique, so we
        // synthesise a deterministic placeholder per phone: this keeps the
        // schema happy AND avoids collisions when multiple WhatsApp-only
        // contacts get created for the same tenant. Users can edit the
        // email later via the standard Contact page.
        const placeholderEmail = `wa-${thread.contactPhone.replace(/[^0-9]/g, "")}@whatsapp.local`;
        contact = await prisma.contact.create({
          data: {
            tenantId: req.user.tenantId,
            name,
            email: placeholderEmail,
            phone: thread.contactPhone,
            status: "Lead",
            source: "whatsapp",
          },
        });
      }
      // Link the contact to the thread.
      await prisma.whatsAppThread.update({
        where: { id: thread.id },
        data: { contactId: contact.id },
      });
    }

    await writeAudit(
      "WhatsAppThread",
      "RENAME_CONTACT",
      thread.id,
      req.user.userId,
      req.user.tenantId,
      {
        contactId: contact.id,
        newName: name,
      },
    ).catch(() => {
      /* best-effort */
    });

    res.json({ success: true, contact });
  } catch (err) {
    console.error("WhatsApp thread rename-contact error:", err);
    res
      .status(500)
      .json({ error: "Failed to rename contact", detail: err.message });
  }
});

router.post("/threads/:id/close", verifyToken, wellnessWhatsAppUpdateGate, async (req, res) => {
  try {
    const id = parseInt(req.params.id);
    if (!Number.isFinite(id))
      return res.status(400).json({ error: "invalid id" });

    const thread = await prisma.whatsAppThread.findFirst({
      where: { id, tenantId: req.user.tenantId },
    });
    if (!thread) return res.status(404).json({ error: "Thread not found" });

    const updated = await prisma.whatsAppThread.update({
      where: { id: thread.id },
      data: { status: "CLOSED", snoozedUntil: null },
    });

    await writeAudit(
      "WhatsAppThread",
      "CLOSE",
      thread.id,
      req.user.userId,
      req.user.tenantId,
      {
        previousStatus: thread.status,
      },
    );

    res.json(updated);
  } catch (err) {
    console.error("WhatsApp thread close error:", err);
    res.status(500).json({ error: "Failed to close thread" });
  }
});

// POST /threads/:id/snooze body { until: ISO datetime }
router.post("/threads/:id/snooze", verifyToken, wellnessWhatsAppUpdateGate, async (req, res) => {
  try {
    const id = parseInt(req.params.id);
    if (!Number.isFinite(id))
      return res.status(400).json({ error: "invalid id" });

    const { until } = req.body;
    if (!until) return res.status(400).json({ error: "until is required" });
    const snoozeDate = new Date(until);
    if (Number.isNaN(snoozeDate.getTime())) {
      return res
        .status(400)
        .json({ error: "until must be a valid ISO datetime" });
    }
    if (snoozeDate <= new Date()) {
      return res.status(400).json({ error: "until must be in the future" });
    }

    const thread = await prisma.whatsAppThread.findFirst({
      where: { id, tenantId: req.user.tenantId },
    });
    if (!thread) return res.status(404).json({ error: "Thread not found" });

    const updated = await prisma.whatsAppThread.update({
      where: { id: thread.id },
      data: { status: "SNOOZED", snoozedUntil: snoozeDate },
    });

    await writeAudit(
      "WhatsAppThread",
      "SNOOZE",
      thread.id,
      req.user.userId,
      req.user.tenantId,
      {
        until: snoozeDate.toISOString(),
      },
    );

    res.json(updated);
  } catch (err) {
    console.error("WhatsApp thread snooze error:", err);
    res.status(500).json({ error: "Failed to snooze thread" });
  }
});

// POST /threads/:id/mark-read — zero unreadCount
router.post("/threads/:id/mark-read", verifyToken, wellnessWhatsAppUpdateGate, async (req, res) => {
  try {
    const id = parseInt(req.params.id);
    if (!Number.isFinite(id))
      return res.status(400).json({ error: "invalid id" });

    const thread = await prisma.whatsAppThread.findFirst({
      where: { id, tenantId: req.user.tenantId },
    });
    if (!thread) return res.status(404).json({ error: "Thread not found" });

    const updated = await prisma.whatsAppThread.update({
      where: { id: thread.id },
      data: { unreadCount: 0 },
    });

    res.json(updated);
  } catch (err) {
    console.error("WhatsApp thread mark-read error:", err);
    res.status(500).json({ error: "Failed to mark thread read" });
  }
});

// POST /threads/bulk-delete body { ids: [int, ...] }
//
// Batch counterpart to DELETE /threads/:id below — same ADMIN-only gate, same
// tenant scope, same "CRM-side delete only" semantics (Meta cannot remove
// messages from the recipient's phone). Drives the inbox rail's
// "select N chats → Delete" affordance.
//
// Why a dedicated endpoint instead of looping DELETE /threads/:id N times:
//   (1) One round-trip instead of N. Clearing out a test/demo inbox is the
//       realistic case and that is 20-200 threads.
//   (2) The audit rows share one operator intent + wall-clock, so a bulk
//       purge reads as one action in the audit report rather than N
//       indistinguishable singletons.
//   (3) The message+thread deletes run in ONE transaction for the whole
//       batch, so a mid-batch failure can't leave some threads gone and
//       others half-deleted with orphaned messages.
//
// Partial-success contract, mirroring /bulk-archive in the travel routes:
// ids that don't exist or belong to another tenant land in `notFound` and do
// NOT roll back the rest. 200 even on partial success.
//
// Route ordering: declared BEFORE the /threads/:id family. There is no bare
// POST /threads/:id today so "bulk-delete" would not actually be captured as
// an :id, but the literal-path-first convention is what keeps that true if
// someone adds one later.
//
// Cap: 100 ids per request (the bulk-* cap convention across the route
// files). The frontend chunks a larger selection rather than raising this —
// an unbounded batch means an unbounded transaction holding row locks.
router.post(
  "/threads/bulk-delete",
  verifyToken,
  wellnessWhatsAppDeleteGate,
  async (req, res) => {
    try {
      const { ids } = req.body || {};

      if (!Array.isArray(ids)) {
        return res
          .status(400)
          .json({ error: "ids must be an array of thread ids", code: "INVALID_IDS" });
      }
      if (ids.length === 0) {
        return res
          .status(400)
          .json({ error: "ids must contain at least one thread id", code: "EMPTY_IDS" });
      }
      if (ids.length > 100) {
        return res.status(400).json({
          error: "ids must contain at most 100 thread ids per request",
          code: "TOO_MANY_IDS",
        });
      }

      // Dedupe first: a repeated id would otherwise land in neither bucket
      // cleanly and would inflate the audit-row count.
      const parsed = ids.map((n) => parseInt(n, 10));
      if (parsed.some((n) => !Number.isFinite(n))) {
        return res
          .status(400)
          .json({ error: "ids must all be integers", code: "INVALID_IDS" });
      }
      const uniqueIds = [...new Set(parsed)];

      // Tenant scope is enforced HERE, on the read — everything downstream
      // operates on this resolved list, never on the caller's raw ids.
      const threads = await prisma.whatsAppThread.findMany({
        where: { id: { in: uniqueIds }, tenantId: req.user.tenantId },
        select: { id: true, contactPhone: true },
      });
      const foundIds = threads.map((t) => t.id);
      const foundSet = new Set(foundIds);
      const notFound = uniqueIds.filter((id) => !foundSet.has(id));

      if (foundIds.length === 0) {
        return res.json({
          success: true,
          deleted: [],
          notFound,
          deletedThreads: 0,
          deletedMessages: 0,
        });
      }

      // Messages first — the thread→message relation is onDelete: SetNull, so
      // deleting the threads alone would orphan the rows with a null threadId
      // instead of removing them. Child WaOutboundJob / WaMediaJob rows
      // cascade from the message delete. Same two-step the single-thread
      // handler uses, one transaction for the whole batch.
      const [{ count: deletedMessages }, { count: deletedThreads }] =
        await prisma.$transaction([
          prisma.whatsAppMessage.deleteMany({
            where: { threadId: { in: foundIds }, tenantId: req.user.tenantId },
          }),
          prisma.whatsAppThread.deleteMany({
            where: { id: { in: foundIds }, tenantId: req.user.tenantId },
          }),
        ]);

      // One audit row per thread, matching the single-delete handler so a
      // bulk purge and N single deletes are indistinguishable to a reviewer
      // querying by entityId.
      for (const t of threads) {
        await writeAudit(
          "WhatsAppThread",
          "DELETE",
          t.id,
          req.user.userId,
          req.user.tenantId,
          { contactPhone: t.contactPhone, bulk: true, batchSize: threads.length },
        );
      }

      res.json({
        success: true,
        deleted: foundIds,
        notFound,
        deletedThreads,
        deletedMessages,
      });
    } catch (err) {
      console.error("WhatsApp thread bulk-delete error:", err);
      res.status(500).json({ error: "Failed to delete threads" });
    }
  },
);

// DELETE /threads/:id — permanently delete a conversation (the thread + all
// its messages). ADMIN-only, matching the other irreversible WhatsApp action
// (DELETE /opt-outs). The thread→message relation is onDelete: SetNull, so we
// delete the message rows explicitly first (otherwise they'd be orphaned with
// a null threadId rather than removed); child WaOutboundJob / WaMediaJob rows
// cascade from that. Both steps run in one transaction so a partial delete
// can't leave a thread with no messages or vice-versa. Contact / opt-out /
// patient links are untouched — only the conversation is removed. Meta can't
// delete messages off the recipient's phone, so this is a CRM-side delete.
router.delete(
  "/threads/:id",
  verifyToken,
  wellnessWhatsAppDeleteGate,
  async (req, res) => {
    try {
      const id = parseInt(req.params.id);
      if (!Number.isFinite(id))
        return res.status(400).json({ error: "invalid id" });

      const thread = await prisma.whatsAppThread.findFirst({
        where: { id, tenantId: req.user.tenantId },
        select: { id: true, contactPhone: true },
      });
      if (!thread) return res.status(404).json({ error: "Thread not found" });

      const [{ count }] = await prisma.$transaction([
        prisma.whatsAppMessage.deleteMany({
          where: { threadId: thread.id, tenantId: req.user.tenantId },
        }),
        prisma.whatsAppThread.delete({ where: { id: thread.id } }),
      ]);

      await writeAudit(
        "WhatsAppThread",
        "DELETE",
        thread.id,
        req.user.userId,
        req.user.tenantId,
        {
          contactPhone: thread.contactPhone,
          deletedMessages: count,
        },
      );

      res.json({ success: true, deletedMessages: count });
    } catch (err) {
      console.error("WhatsApp thread delete error:", err);
      res.status(500).json({ error: "Failed to delete thread" });
    }
  },
);

// ────────────────────────────────────────────────────────────────────────────
// Opt-outs (Wave 2 Agent KK)
// ────────────────────────────────────────────────────────────────────────────

// POST /opt-outs body { contactPhone, reason?, notes? } — manual opt-out
//
// Manager-only. Phone is normalised to E.164 before insert so the upsert
// matches the format the /send and webhook handlers use as the lookup key.
router.post(
  "/opt-outs",
  verifyToken,
  wellnessWhatsAppWriteGate,
  async (req, res) => {
    try {
      const { contactPhone, reason, notes } = req.body;
      if (!contactPhone)
        return res.status(400).json({ error: "contactPhone is required" });

      const normalized = normalizeToE164(contactPhone);
      if (!normalized) {
        return res
          .status(400)
          .json({ error: "contactPhone must be a valid E.164 number" });
      }

      const validReasons = [
        "USER_REQUESTED",
        "STOP_KEYWORD",
        "COMPLAINT",
        "UNSUBSCRIBE_LINK",
      ];
      const finalReason =
        reason && validReasons.includes(reason) ? reason : "USER_REQUESTED";

      const optOut = await prisma.whatsAppOptOut.upsert({
        where: {
          tenantId_contactPhone: {
            tenantId: req.user.tenantId,
            contactPhone: normalized,
          },
        },
        create: {
          tenantId: req.user.tenantId,
          contactPhone: normalized,
          reason: finalReason,
          notes: notes || null,
        },
        update: {
          reason: finalReason,
          notes: notes || null,
        },
      });

      await writeAudit(
        "WhatsAppOptOut",
        "CREATE",
        optOut.id,
        req.user.userId,
        req.user.tenantId,
        {
          contactPhone: normalized,
          reason: finalReason,
        },
      );

      res.status(201).json(optOut);
    } catch (err) {
      console.error("WhatsApp opt-out create error:", err);
      res.status(500).json({ error: "Failed to record opt-out" });
    }
  },
);

// GET /opt-outs?phone=<E.164 prefix>
router.get("/opt-outs", verifyToken, wellnessWhatsAppReadGate, async (req, res) => {
  try {
    const { phone, page = 1, limit = 25 } = req.query;
    const skip = (parseInt(page) - 1) * parseInt(limit);
    const take = Math.min(parseInt(limit), 100);

    const where = { tenantId: req.user.tenantId };
    if (phone) where.contactPhone = { contains: String(phone).trim() };

    const [optOuts, total] = await Promise.all([
      prisma.whatsAppOptOut.findMany({
        where,
        orderBy: { capturedAt: "desc" },
        skip,
        take,
      }),
      prisma.whatsAppOptOut.count({ where }),
    ]);

    res.json({
      optOuts,
      pagination: {
        total,
        page: parseInt(page),
        limit: take,
        pages: Math.ceil(total / take),
      },
    });
  } catch (err) {
    console.error("WhatsApp opt-outs list error:", err);
    res.status(500).json({ error: "Failed to fetch opt-outs" });
  }
});

// DELETE /opt-outs/:id — re-opt-in (ADMIN only — DPDP requires careful handling)
//
// DPDP Act §11 (right to withdraw consent) implication: re-opting a contact in
// silently lets the system message a user who previously opted out, which the
// regulation reads as "fresh consent". Until the product surface gains an
// explicit user-side re-opt-in flow (separate user-attention item), every
// admin-initiated re-opt-in MUST justify itself via a written reason that
// lands in the audit trail, so a regulator can reconstruct WHY the contact
// was reactivated without their direct re-confirmation.
//
// Contract:
//   - body.reason  is REQUIRED; min 10 chars after trim. Missing / too short
//                  → 400 REASON_REQUIRED so the frontend can surface a clear
//                  modal prompt instead of a generic 500.
//   - audit row    written with action='WHATSAPP_OPT_IN_RESET' (NOT 'DELETE')
//                  so audit-log filters can find every re-opt-in event without
//                  scanning every WhatsAppOptOut DELETE row.
//   - details      includes actor='admin', the supplied reason, and the prior
//                  opt-out row's reason / capturedAt for a self-contained log.
router.delete(
  "/opt-outs/:id",
  verifyToken,
  wellnessWhatsAppDeleteGate,
  async (req, res) => {
    try {
      const id = parseInt(req.params.id);
      if (!Number.isFinite(id))
        return res.status(400).json({ error: "invalid id" });

      const reason =
        typeof req.body?.reason === "string" ? req.body.reason.trim() : "";
      if (reason.length < 10) {
        return res.status(400).json({
          error:
            "reason is required (min 10 chars) — DPDP §11 audit requirement",
          code: "REASON_REQUIRED",
        });
      }

      const existing = await prisma.whatsAppOptOut.findFirst({
        where: { id, tenantId: req.user.tenantId },
      });
      if (!existing)
        return res.status(404).json({ error: "Opt-out not found" });

      await prisma.whatsAppOptOut.delete({ where: { id: existing.id } });
      await writeAudit(
        "WhatsAppOptOut",
        "WHATSAPP_OPT_IN_RESET",
        existing.id,
        req.user.userId,
        req.user.tenantId,
        {
          actor: "admin",
          reasonRequired: true,
          reason,
          contactPhone: existing.contactPhone,
          priorReason: existing.reason,
          priorCapturedAt: existing.capturedAt,
        },
      );

      res.json({ success: true });
    } catch (err) {
      console.error("WhatsApp opt-out delete error:", err);
      res.status(500).json({ error: "Failed to delete opt-out" });
    }
  },
);

// ─── List WhatsApp Templates ───────────────────────────────────────────────
router.get("/templates", verifyToken, wellnessWhatsAppReadGate, async (req, res) => {
  try {
    const [templates, selected, config] = await Promise.all([
      prisma.whatsAppTemplate.findMany({
        where: { tenantId: req.user.tenantId },
        orderBy: { createdAt: "desc" },
      }),
      prisma.tenantSetting?.findUnique
        ? prisma.tenantSetting.findUnique({
            where: { tenantId_key: { tenantId: req.user.tenantId, key: "generic.webForm.whatsappTemplate" } },
            select: { value: true },
          })
        : Promise.resolve(null),
      prisma.whatsAppConfig.findFirst({
        where: { tenantId: req.user.tenantId, provider: META_CLOUD_PROVIDER, isActive: true, disconnectedAt: null },
        select: { provider: true, businessAccountId: true, phoneNumberId: true, settings: true },
      }),
    ]);
    let selectedTemplateId = null;
    let statusTemplates = {};
    try {
      const parsed = JSON.parse(selected?.value || "null") || {};
      selectedTemplateId = parsed.templateId || null;
      statusTemplates = parsed.statusTemplates && typeof parsed.statusTemplates === "object" ? parsed.statusTemplates : {};
    } catch { selectedTemplateId = null; }
    res.json(templates.map((template) => {
      const isAvailableForCurrentAccount = config?.provider === META_CLOUD_PROVIDER
        ? isTemplateApprovedForCurrentAccount(template, config)
        : String(template.status || "").toUpperCase() === "APPROVED";
      const currentAccountSyncedAt = config?.provider === META_CLOUD_PROVIDER
        ? getCurrentAccountSync(config)
        : null;
      const templateSyncedForAccount = config?.provider === META_CLOUD_PROVIDER
        ? isTemplateSyncedFromCurrentAccount(template, config)
        : true;
      return {
        ...template,
        ...((template.purpose === "AUTOMATION" || template.carouselCards) && { automationFields: require("../lib/wellnessAutomationTemplate").templateFields(template) }),
        isAvailableForCurrentAccount,
        requiresMetaSync: config?.provider === META_CLOUD_PROVIDER &&
          currentAccountSyncedAt === null &&
          String(template.status || "").toUpperCase() === "APPROVED",
        missingFromCurrentAccountSync: config?.provider === META_CLOUD_PROVIDER &&
          currentAccountSyncedAt !== null &&
          String(template.status || "").toUpperCase() === "APPROVED" &&
          !templateSyncedForAccount,
        isSelectedForGenericWebForms: Number(template.id) === Number(selectedTemplateId),
        genericWebFormStatuses: Object.entries(statusTemplates)
          .filter(([, id]) => Number(id) === Number(template.id))
          .map(([status]) => status),
      };
    }));
  } catch (err) {
    console.error("WhatsApp templates list error:", err);
    res.status(500).json({ error: "Failed to fetch templates" });
  }
});

// Assign an approved template to one Generic CRM web-form lead status.
router.post("/templates/generic-web-form-status", verifyToken, whatsappUpdatePermissionGate, async (req, res) => {
  try {
    const tenant = await prisma.tenant.findUnique({ where: { id: req.user.tenantId }, select: { vertical: true } });
    if (tenant?.vertical !== "generic") {
      return res.status(403).json({ error: "This setting is available only for Generic CRM", code: "GENERIC_ONLY" });
    }
    const allowedStatuses = new Set(["newLead", "existingLead", "prospect", "converted"]);
    const status = String(req.body?.status || "");
    const templateId = Number(req.body?.templateId);
    if (!allowedStatuses.has(status)) return res.status(400).json({ error: "Invalid Generic CRM lead status", code: "INVALID_STATUS" });

    const current = await prisma.tenantSetting.findUnique({
      where: { tenantId_key: { tenantId: req.user.tenantId, key: "generic.webForm.whatsappTemplate" } },
      select: { value: true },
    });
    let value = {};
    try { value = JSON.parse(current?.value || "{}") || {}; } catch { value = {}; }
    const statusTemplates = { ...(value.statusTemplates || {}) };

    if (!templateId) {
      delete statusTemplates[status];
    } else {
      const template = await prisma.whatsAppTemplate.findFirst({
        where: { id: templateId, tenantId: req.user.tenantId, status: "APPROVED" },
        select: { id: true, name: true, body: true },
      });
      if (!template) return res.status(404).json({ error: "An approved WhatsApp template is required" });
      if (!/\{\{7\}\}/.test(template.body || "")) {
        return res.status(400).json({ error: "Template must include {{7}} for the system-generated pickup/plot link", code: "PICKUP_PLOT_LINK_VARIABLE_REQUIRED" });
      }
      statusTemplates[status] = template.id;
    }

    await prisma.tenantSetting.upsert({
      where: { tenantId_key: { tenantId: req.user.tenantId, key: "generic.webForm.whatsappTemplate" } },
      create: { tenantId: req.user.tenantId, key: "generic.webForm.whatsappTemplate", value: JSON.stringify({ statusTemplates }), category: "communication" },
      update: { value: JSON.stringify({ statusTemplates }), category: "communication" },
    });
    res.json({ success: true, status, templateId: statusTemplates[status] || null });
  } catch (err) {
    console.error("Generic web-form WhatsApp status template error:", err);
    res.status(500).json({ error: "Failed to update Generic CRM lead-status template" });
  }
});

// Queue the selected status templates for existing Generic CRM contacts.
// This is an explicit permission-gated action; normal web form submissions
// continue to use the automatic per-submission path.
router.post("/templates/generic-web-form-send-all", verifyToken, whatsappWritePermissionGate, async (req, res) => {
  try {
    const afterId = Number(req.body?.afterId ?? 0);
    if (!Number.isSafeInteger(afterId) || afterId < 0) {
      return res.status(400).json({ error: "Invalid batch cursor", code: "INVALID_CURSOR" });
    }
    const tenant = await prisma.tenant.findUnique({ where: { id: req.user.tenantId }, select: { name: true, vertical: true } });
    if (tenant?.vertical !== "generic") {
      return res.status(403).json({ error: "This action is available only for Generic CRM", code: "GENERIC_ONLY" });
    }
    const setting = await prisma.tenantSetting.findUnique({
      where: { tenantId_key: { tenantId: req.user.tenantId, key: TEMPLATE_SETTING_KEY } },
      select: { value: true },
    });
    let statusTemplates = {};
    try { statusTemplates = JSON.parse(setting?.value || "{}")?.statusTemplates || {}; } catch { statusTemplates = {}; }
    const campaignKey = crypto.createHash("sha256").update(JSON.stringify(
      Object.entries(statusTemplates).sort(([left], [right]) => left.localeCompare(right)),
    )).digest("hex");
    if (req.body?.campaignKey && req.body.campaignKey !== campaignKey) {
      return res.status(409).json({ error: "Template mappings changed. Restart the batch.", code: "CAMPAIGN_CHANGED" });
    }
    const templateIds = [...new Set(Object.values(statusTemplates).map((id) => Number(id)).filter(Boolean))];
    if (templateIds.length === 0) {
      return res.status(400).json({ error: "Select approved templates for the lead statuses first", code: "STATUS_TEMPLATES_REQUIRED" });
    }

    const approvedTemplates = await prisma.whatsAppTemplate.findMany({
      where: { tenantId: req.user.tenantId, id: { in: templateIds }, status: "APPROVED" },
      select: { id: true },
    });
    const approvedIds = new Set(approvedTemplates.map((template) => template.id));
    const form = await prisma.webForm.findFirst({
      where: { tenantId: req.user.tenantId, scope: "generic", isActive: true },
      select: { id: true, name: true, scope: true },
      orderBy: { createdAt: "asc" },
    }) || { id: 0, name: "Generic CRM", scope: "generic", tenantId: req.user.tenantId };
    const contacts = await prisma.contact.findMany({
      where: {
        tenantId: req.user.tenantId,
        id: { gt: afterId },
        deletedAt: null,
        status: { in: ["Lead", "Prospect", "Customer"] },
        OR: [{ phone: { not: null } }, { whatsappPhone: { not: null } }],
      },
      select: { id: true, name: true, email: true, phone: true, whatsappPhone: true, company: true, status: true },
      orderBy: { id: "asc" },
      take: 101,
    });
    const hasMore = contacts.length > 100;
    const batch = contacts.slice(0, 100);

    let queued = 0;
    let skipped = 0;
    let failed = 0;
    for (const contact of batch) {
      const templateId = Number(statusTemplates[leadStatusKey(contact, false)]);
      if (!approvedIds.has(templateId)) {
        skipped += 1;
        continue;
      }
      try {
        const result = await queueGenericBulkContact({
          form: { ...form, tenantId: req.user.tenantId },
          contact,
          submissionId: `bulk-${campaignKey}-${contact.id}`,
          isNewContact: false,
          bulkTemplateId: templateId,
        });
        if (result.sent) queued += 1;
        else skipped += 1;
      } catch (error) {
        failed += 1;
        console.error(`[whatsapp] Generic bulk send failed for contact ${contact.id}:`, error.message);
      }
    }
    res.json({ success: true, totalContacts: batch.length, queued, skipped, failed, campaignKey,
      nextCursor: hasMore ? batch[batch.length - 1].id : null });
  } catch (err) {
    console.error("Generic web-form WhatsApp bulk send error:", err);
    res.status(500).json({ error: "Failed to queue messages for existing Generic CRM leads" });
  }
});

// Select one approved Meta template for automatic Generic CRM web-form
// notifications. This is vertical-gated so Wellness and Travel messaging
// keep their existing configuration paths.
router.post("/templates/:id/use-for-generic-web-forms", verifyToken, whatsappUpdatePermissionGate, async (req, res) => {
  try {
    const tenant = await prisma.tenant.findUnique({
      where: { id: req.user.tenantId },
      select: { vertical: true },
    });
    if (tenant?.vertical !== "generic") {
      return res.status(403).json({ error: "This setting is available only for Generic CRM", code: "GENERIC_ONLY" });
    }
    const template = await prisma.whatsAppTemplate.findFirst({
      where: { id: Number(req.params.id), tenantId: req.user.tenantId, status: "APPROVED" },
      select: { id: true, name: true, body: true },
    });
    if (!template) return res.status(404).json({ error: "An approved WhatsApp template is required" });
    if (!/\{\{7\}\}/.test(template.body || "")) {
      return res.status(400).json({ error: "Add {{7}} as the pickup/plot selection-link variable, then get the template approved by Meta", code: "PICKUP_PLOT_LINK_VARIABLE_REQUIRED" });
    }

    await prisma.tenantSetting.upsert({
      where: { tenantId_key: { tenantId: req.user.tenantId, key: "generic.webForm.whatsappTemplate" } },
      create: { tenantId: req.user.tenantId, key: "generic.webForm.whatsappTemplate", value: JSON.stringify({ templateId: template.id, templateName: template.name }), category: "communication" },
      update: { value: JSON.stringify({ templateId: template.id, templateName: template.name }), category: "communication" },
    });
    res.json({ success: true, templateId: template.id, templateName: template.name });
  } catch (err) {
    console.error("Generic web-form WhatsApp template selection error:", err);
    res.status(500).json({ error: "Failed to select Generic web-form WhatsApp template" });
  }
});

// ─── Create WhatsApp Template ──────────────────────────────────────────────
const sampleTypes = { IMAGE: ["image/jpeg", "image/png"], VIDEO: ["video/mp4"], DOCUMENT: ["application/pdf"] };
const templateUpload = multer({ storage: multer.memoryStorage(), limits: { files: 1, fileSize: 16 * 1024 * 1024, fields: 16, fieldSize: 65536 } }).single("file");
router.post("/templates", verifyToken, wellnessWhatsAppWriteGate, (req, res, next) => {
  templateUpload(req, res, error => {
    if (error) return res.status(400).json({ error: error.code === "LIMIT_FILE_SIZE" ? "Choose a sample file of 16 MB or less." : "Invalid sample upload.", code: "INVALID_SAMPLE_UPLOAD" });
    next();
  });
}, async (req, res) => {
  try {
    const {
      name,
      language,
      category,
      body,
      headerType,
      headerContent,
      footer,
      variableMapping,
      buttons,
      purpose,
      purposeCategoryKey,
    } = req.body;

    if (!name || !body) {
      return res.status(400).json({ error: "name and body are required" });
    }

    const organization = await resolveTemplateOrganization(
      req.user.tenantId,
      purpose,
      purposeCategoryKey,
    );
    if (organization.error) {
      return res.status(400).json({ error: organization.error, code: organization.code });
    }
    let safeButtons;
    try {
      safeButtons = normalizeWhatsAppTemplateButtons(req.is("multipart/form-data") && typeof buttons === "string" ? JSON.parse(buttons) : buttons);
    } catch (error) {
      return res.status(400).json({ error: error.message, code: "INVALID_TEMPLATE_BUTTONS" });
    }

    // Meta name rules: lowercase a-z 0-9 underscore only. Save the user a
    // round-trip by normalising client-side AND validating here.
    if (!/^[a-z0-9_]{1,512}$/.test(name)) {
      return res.status(400).json({
        error:
          "Template name must contain only lowercase letters, digits, and underscores (no spaces).",
        code: "INVALID_NAME",
      });
    }

    const duplicate = await prisma.whatsAppTemplate.findFirst({
      where: { tenantId: req.user.tenantId, name },
      select: { id: true },
    });
    if (duplicate) {
      return res.status(409).json({
        error: "A WhatsApp template with this name already exists",
        code: "TEMPLATE_NAME_EXISTS",
      });
    }

    // Submit to Meta for review before we persist a DB row. If Meta
    // rejects (duplicate name, banned word, format issue) we surface the
    // error to the operator immediately instead of leaving a phantom
    // PENDING row that never resolves.
    const cfg = await prisma.whatsAppConfig.findFirst({
      where: {
        tenantId: req.user.tenantId,
        provider: "meta_cloud",
        isActive: true,
      },
    });
    if (!cfg || !cfg.businessAccountId || !cfg.accessToken) {
      return res.status(400).json({
        error:
          "WhatsApp is not connected for this tenant. Connect WhatsApp Business before creating templates.",
        code: "NOT_CONNECTED",
      });
    }
    const accessToken = decryptCredential(cfg.accessToken);

    const mediaHeader = ["IMAGE", "VIDEO", "DOCUMENT"].includes(headerType);
    let headerExampleHandle = req.body.headerExampleHandle;
    if (req.file) {
      if (!mediaHeader || !sampleTypes[headerType].includes(req.file.mimetype) || !req.file.size || (headerType === "IMAGE" && req.file.size > 5 * 1024 * 1024)) {
        return res.status(400).json({ error: "Choose a JPEG or PNG up to 5 MB, or an MP4 or PDF up to 16 MB, matching the header format.", code: "INVALID_HEADER_SAMPLE" });
      }
      if (!cfg.appId) return res.status(400).json({ error: "Connect the Meta App ID before uploading a template sample.", code: "META_APP_ID_REQUIRED" });
      try {
        headerExampleHandle = await uploadTemplateSample({ appId: cfg.appId, accessToken, file: req.file });
      } catch (error) {
        return res.status(422).json({ error: `Sample upload failed: ${error.message}`, code: "HEADER_UPLOAD_FAILED" });
      }
    }
    if (mediaHeader && (typeof headerExampleHandle !== "string" || !headerExampleHandle.trim())) {
      return res.status(400).json({ error: "Add a Meta sample upload handle for the media header.", code: "HEADER_EXAMPLE_REQUIRED" });
    }
    const metaResp = await submitTemplateToMeta({
      wabaId: cfg.businessAccountId,
      accessToken,
      name,
      language: language || "en_US",
      category: category || "MARKETING",
      body,
      header: headerType === "TEXT" ? headerContent : null,
      ...(mediaHeader && { mediaHeader: { format: headerType, handle: headerExampleHandle.trim() } }),
      footer: footer || null,
      buttons: safeButtons,
    });

    if (!metaResp.ok) {
      // The `metaResp.error` now contains the SPECIFIC reason Meta
      // returned (error_user_msg / error_data.details) — not the generic
      // "Invalid parameter". The operator-facing message in the modal
      // surfaces this directly, plus the user-friendly title if Meta
      // provided one.
      const friendly = metaResp.userTitle
        ? `${metaResp.userTitle}: ${metaResp.error}`
        : metaResp.error;
      const duplicateTemplate = Number(metaResp.subcode) === 2388024
        || /content in this language already exists/i.test(friendly || "");
      return res.status(422).json({
        error: friendly || "Meta rejected the template submission.",
        code: duplicateTemplate ? "META_TEMPLATE_ALREADY_EXISTS" : "META_REJECTED",
        metaCode: metaResp.code || null,
        metaSubcode: metaResp.subcode || null,
        details: metaResp.details || null,
      });
    }

    const metaTemplateId = metaResp.data?.id || null;
    const metaStatus = metaResp.data?.status || "PENDING";

    const template = await prisma.whatsAppTemplate.create({
      data: {
        name,
        language: language || "en_US",
        category: category || "MARKETING",
        ...organization,
        body,
        variableMapping: variableMapping ? JSON.stringify(sanitizeJson(variableMapping)) : null,
        headerType: headerType || null,
        headerContent: headerContent || null,
        footer: footer || null,
        buttons: safeButtons.length ? JSON.stringify(safeButtons) : null,
        status: metaStatus,
        metaTemplateId,
        tenantId: req.user.tenantId,
      },
    });

    res.status(201).json(template);
  } catch (err) {
    console.error("WhatsApp template create error:", err);
    if (err.code === "P2002")
      return res
        .status(409)
        .json({ error: "A WhatsApp template with this name already exists", code: "TEMPLATE_NAME_EXISTS" });
    res
      .status(500)
      .json({ error: "Failed to create template", detail: err.message });
  }
});

// ─── Update WhatsApp Template ──────────────────────────────────────────────
router.put("/templates/:id", verifyToken, wellnessWhatsAppUpdateGate, async (req, res) => {
  try {
    const { id } = req.params;
    const {
      name,
      language,
      category,
      body,
      headerType,
      headerContent,
      footer,
      variableMapping,
      buttons,
      purpose,
      purposeCategoryKey,
    } = req.body;

    const existing = await prisma.whatsAppTemplate.findFirst({
      where: { id: parseInt(id), tenantId: req.user.tenantId },
    });
    if (!existing) return res.status(404).json({ error: "Template not found" });

    let safeButtons;
    try {
      safeButtons = normalizeWhatsAppTemplateButtons(buttons);
    } catch (error) {
      return res.status(400).json({ error: error.message, code: "INVALID_TEMPLATE_BUTTONS" });
    }

    let organization = null;
    if (purpose !== undefined || purposeCategoryKey !== undefined) {
      organization = await resolveTemplateOrganization(
        req.user.tenantId,
        purpose ?? existing.purpose,
        purposeCategoryKey ?? existing.purposeCategoryKey,
      );
      if (organization.error) {
        return res.status(400).json({ error: organization.error, code: organization.code });
      }
    }

    if (name !== undefined) {
      const duplicate = await prisma.whatsAppTemplate.findFirst({
        where: { tenantId: req.user.tenantId, name, id: { not: existing.id } },
        select: { id: true },
      });
      if (duplicate) {
        return res.status(409).json({
          error: "A WhatsApp template with this name already exists",
          code: "TEMPLATE_NAME_EXISTS",
        });
      }
    }

    const template = await prisma.whatsAppTemplate.update({
      where: { id: existing.id },
      data: {
        ...(name !== undefined && { name }),
        ...(language !== undefined && { language }),
        ...(category !== undefined && { category }),
        ...(organization && organization),
        ...(body !== undefined && { body }),
        ...(variableMapping !== undefined && { variableMapping: variableMapping ? JSON.stringify(sanitizeJson(variableMapping)) : null }),
        ...(headerType !== undefined && { headerType }),
        ...(headerContent !== undefined && { headerContent }),
        ...(footer !== undefined && { footer }),
        ...(buttons !== undefined && {
          buttons: safeButtons.length ? JSON.stringify(safeButtons) : null,
        }),
      },
    });

    res.json(template);
  } catch (err) {
    console.error("WhatsApp template update error:", err);
    if (err.code === "P2025")
      return res.status(404).json({ error: "Template not found" });
    if (err.code === "P2002")
      return res.status(409).json({ error: "A WhatsApp template with this name already exists", code: "TEMPLATE_NAME_EXISTS" });
    res.status(500).json({ error: "Failed to update template" });
  }
});

// ─── Delete WhatsApp Template ──────────────────────────────────────────────
router.delete("/templates/:id", verifyToken, wellnessWhatsAppDeleteGate, async (req, res) => {
  try {
    const { id } = req.params;
    const existing = await prisma.whatsAppTemplate.findFirst({
      where: { id: parseInt(id), tenantId: req.user.tenantId },
    });
    if (!existing) return res.status(404).json({ error: "Template not found" });

    if (existing.metaTemplateId) {
      const config = await prisma.whatsAppConfig.findFirst({
        where: { tenantId: req.user.tenantId, provider: "meta_cloud", isActive: true, disconnectedAt: null },
      });
      if (!config?.businessAccountId || !config?.accessToken) {
        return res.status(409).json({
          error: "Reconnect WhatsApp before deleting this Meta template",
          code: "WHATSAPP_NOT_CONNECTED",
        });
      }
      const metaResult = await deleteTemplateFromMeta({
        wabaId: config.businessAccountId,
        accessToken: decryptCredential(config.accessToken),
        name: existing.name,
      });
      if (!metaResult.ok) {
        return res.status(502).json({
          error: metaResult.error || "Meta could not delete this WhatsApp template",
          code: "META_TEMPLATE_DELETE_FAILED",
        });
      }
    }

    await prisma.whatsAppTemplate.delete({ where: { id: existing.id } });
    res.json({ success: true, message: existing.metaTemplateId ? "Template deleted from Meta and CRM" : "Template deleted" });
  } catch (err) {
    console.error("WhatsApp template delete error:", err);
    if (err.code === "P2025")
      return res.status(404).json({ error: "Template not found" });
    res.status(500).json({ error: "Failed to delete template" });
  }
});

// ─── Bulk Sync ALL Templates from Meta (P4) ────────────────────────────────
//
// Pulls every template for this tenant's WABA and upserts. Manual trigger
// for the same routine the daily whatsappTemplateSyncEngine cron runs.
router.post(
  "/templates/sync",
  verifyToken,
  wellnessWhatsAppUpdateGate,
  async (req, res) => {
    try {
      const {
        syncTemplatesForTenant,
      } = require("../cron/whatsappTemplateSyncEngine");
      const r = await syncTemplatesForTenant(req.user.tenantId);
      if (!r.ok) {
        const status =
          r.code === "NOT_CONNECTED"
            ? 404
            : r.code === "WHATSAPP_TOKEN_EXPIRED" ||
                r.code === "WHATSAPP_ACCESS_TOKEN_INVALID"
              ? 422
            : r.code === "GRAPH_ERROR"
              ? 502
              : r.code === "SYNC_STATE_SAVE_FAILED"
                ? 500
              : 400;
        return res.status(status).json({
          error: r.error || "WhatsApp template sync failed.",
          code: r.code,
        });
      }
      res.json({ success: true, synced: r.synced, total: r.total });
    } catch (err) {
      console.error("WhatsApp templates bulk sync error:", err);
      res.status(500).json({ error: "Failed to sync templates" });
    }
  },
);

// ─── Sync Single Template Status from Meta ─────────────────────────────────
router.post("/templates/:id/sync", verifyToken, wellnessWhatsAppUpdateGate, async (req, res) => {
  try {
    const { id } = req.params;
    const template = await prisma.whatsAppTemplate.findFirst({
      where: { id: parseInt(id), tenantId: req.user.tenantId },
    });
    if (!template) return res.status(404).json({ error: "Template not found" });

    const config = await prisma.whatsAppConfig.findFirst({
      where: { isActive: true, tenantId: req.user.tenantId },
    });
    if (!config)
      return res.status(400).json({ error: "No active WhatsApp config" });

    const https = require("https");
    const result = await new Promise((resolve) => {
      const options = {
        hostname: "graph.facebook.com",
        path: `/v18.0/${config.businessAccountId}/message_templates?name=${encodeURIComponent(template.name)}`,
        method: "GET",
        // #651 — decrypt on-read for the Meta API call.
        headers: {
          Authorization: `Bearer ${decryptCredential(config.accessToken)}`,
        },
      };

      const req2 = https.request(options, (res2) => {
        let data = "";
        res2.on("data", (chunk) => (data += chunk));
        res2.on("end", () => {
          try {
            resolve(JSON.parse(data));
          } catch {
            resolve({ error: { message: data } });
          }
        });
      });
      req2.on("error", (err) => resolve({ error: { message: err.message } }));
      req2.end();
    });

    if (result.data && result.data.length > 0) {
      const metaTemplate = result.data[0];
      const statusMap = {
        APPROVED: "APPROVED",
        REJECTED: "REJECTED",
        PENDING: "PENDING",
      };

      const updated = await prisma.whatsAppTemplate.update({
        where: { id: template.id },
        data: {
          status: statusMap[metaTemplate.status] || "PENDING",
          metaTemplateId: metaTemplate.id || null,
        },
      });

      res.json({ success: true, template: updated });
    } else {
      res.json({
        success: false,
        message: "Template not found on Meta",
        error: result.error?.message,
      });
    }
  } catch (err) {
    console.error("WhatsApp template sync error:", err);
    res.status(500).json({ error: "Failed to sync template" });
  }
});

// ─── Per-tenant Meta Cloud connect / disconnect / status ───────────────────
//
// The manual-credential counterpart to /onboard/* (Embedded Signup), which
// stays gated behind WHATSAPP_EMBEDDED_SIGNUP_ENABLED until Meta App Review
// clears. These three routes let a tenant admin paste their OWN Meta app
// credentials in Settings and get validated against Graph before anything is
// marked connected. Generic surface only — travel (Wati) and WhatsApp Web
// (QR) transports are untouched.
//
// Registered BEFORE `GET /config` purely for readability; Express matches
// `/config` and `/config/status` as distinct paths so order is not load-bearing.

// GET /config/status — masked connection state + the values WE generate
// (webhook callback URL, verify-token provenance) for the Settings card.
router.get("/config/status", verifyToken, wellnessSettingsManageGate, async (req, res) => {
  try {
    const state = await getConnectionState({ tenantId: req.user.tenantId });
    res.json(state);
  } catch (err) {
    console.error("WhatsApp config status error:", err.message);
    res.status(500).json({ error: "Failed to read WhatsApp connection status" });
  }
});

// POST /config/:provider/connect — validate with Meta, then persist + activate.
// Non-meta_cloud providers have no Graph contract to validate against, so they
// keep using PUT /config/:provider.
router.post(
  "/config/:provider/connect",
  verifyToken,
  wellnessSettingsManageGate,
  async (req, res) => {
    try {
      const { provider } = req.params;
      if (provider !== META_CLOUD_PROVIDER) {
        return res.status(400).json({
          error: `Credential validation is only available for "${META_CLOUD_PROVIDER}". Use PUT /api/whatsapp/config/${provider} for other providers.`,
          code: "PROVIDER_NOT_VALIDATABLE",
        });
      }

      const result = await validateAndConnect({
        tenantId: req.user.tenantId,
        userId: req.user.userId,
        phoneNumberId: req.body.phoneNumberId,
        businessAccountId: req.body.businessAccountId,
        businessId: req.body.businessId,
        appId: req.body.appId,
        appSecret: req.body.appSecret,
        accessToken: req.body.accessToken,
        webhookVerifyToken: req.body.webhookVerifyToken,
        subscribeWebhooks: req.body.subscribeWebhooks !== false,
      });

      if (!result.ok) {
        // 422 = the credentials themselves are wrong (the admin can fix it by
        // correcting a value); 409 = someone else owns this number.
        const status = result.code === "PHONE_NUMBER_CLAIMED" ? 409 : 422;
        return res.status(status).json({
          error: result.error,
          code: result.code,
          ...(result.fields && { fields: result.fields }),
        });
      }

      res.json({ success: true, ...result });
    } catch (err) {
      console.error("WhatsApp connect error:", err.message);
      if (err && err.code === "P2002") {
        return res.status(409).json({
          error:
            "That phone number ID is already in use by another WhatsApp configuration.",
          code: "PHONE_NUMBER_ID_TAKEN",
        });
      }
      res.status(500).json({ error: "Failed to connect WhatsApp" });
    }
  },
);

// POST /config/:provider/disconnect — soft-disconnect; credentials + history
// are preserved so reconnecting is a re-validate, not a re-setup.
router.post(
  "/config/:provider/disconnect",
  verifyToken,
  wellnessSettingsManageGate,
  async (req, res) => {
    try {
      const { provider } = req.params;
      if (provider !== META_CLOUD_PROVIDER) {
        return res.status(400).json({
          error: `Disconnect is only available for "${META_CLOUD_PROVIDER}".`,
          code: "PROVIDER_NOT_VALIDATABLE",
        });
      }
      const result = await waDisconnect({
        tenantId: req.user.tenantId,
        userId: req.user.userId,
        unsubscribe: req.body?.unsubscribe !== false,
      });
      if (!result.ok) {
        return res.status(404).json({ error: result.error, code: result.code });
      }
      res.json({ success: true, ...result });
    } catch (err) {
      console.error("WhatsApp disconnect error:", err.message);
      res.status(500).json({ error: "Failed to disconnect WhatsApp" });
    }
  },
);

// ─── Get WhatsApp Config (settings.manage permission) ──────────────────────
//
// #651 — see routes/sms.js GET /config doc-comment. accessToken +
// webhookVerifyToken are projected to `{ configured, last4 }`; the
// browser never sees plaintext.
router.get("/config", verifyToken, wellnessSettingsManageGate, async (req, res) => {
  try {
    const configs = await prisma.whatsAppConfig.findMany({
      where: { tenantId: req.user.tenantId },
      orderBy: { createdAt: "desc" },
    });

    const masked = configs.map((c) => maskConfigRow(c, WA_SECRET_FIELDS));
    res.json(masked);
  } catch (err) {
    console.error("WhatsApp config get error:", err);
    res.status(500).json({ error: "Failed to fetch config" });
  }
});

// ─── Upsert WhatsApp Config (settings.manage permission) ───────────────────
//
// #651 — see routes/sms.js PUT /config doc-comment. Masked sentinels are
// dropped before reaching prisma; any genuine rotation stamps
// lastRotatedAt + emits a ProviderConfig.ROTATE audit row.
router.put(
  "/config/:provider",
  verifyToken,
  wellnessSettingsManageGate,
  async (req, res) => {
    try {
      const { provider } = req.params;
      const { phoneNumberId, businessAccountId, isActive, settings } = req.body;

      // Meta Cloud may only go ACTIVE through a successful Graph validation
      // (POST /config/:provider/connect), never by a bare flag flip. Without
      // this guard an admin could save unverified credentials and have the
      // integration report "Connected" while every send failed at Meta.
      // `onboardedAt` is the "has been validated at least once" marker — set
      // by whatsappTenantConnect.validateAndConnect and by the embedded-signup
      // finalize step. Other providers (twilio_whatsapp, gupshup) have no
      // Graph contract to probe and keep their existing behaviour.
      if (provider === META_CLOUD_PROVIDER) {
        const current = await prisma.whatsAppConfig.findUnique({
          where: { tenantId_provider: { tenantId: req.user.tenantId, provider } },
          select: { onboardedAt: true },
        });
        if (isActive === true && !current?.onboardedAt) {
          return res.status(409).json({
            error:
              "Validate your Meta credentials before activating WhatsApp. " +
              "Use POST /api/whatsapp/config/meta_cloud/connect (Settings → WhatsApp / Meta Configuration → Validate & Connect).",
            code: "WHATSAPP_NOT_VALIDATED",
          });
        }
      }

      const rotatedFields = [];
      const cleanSecrets = {};
      for (const f of WA_SECRET_FIELDS) {
        const v = req.body[f];
        if (v === undefined) continue;
        if (v === null || v === "") {
          cleanSecrets[f] = null;
          rotatedFields.push(f);
          continue;
        }
        if (typeof v === "object") continue; // GET shape echoed back
        if (typeof v !== "string") continue;
        if (looksLikeMaskedSentinel(v)) continue;
        cleanSecrets[f] = encryptCredential(v);
        rotatedFields.push(f);
      }

      const stampRotation = rotatedFields.length > 0;

      // P1: `phoneNumberId` is the multi-tenant webhook routing key + carries
      // a UNIQUE constraint at the DB layer. Empty-string values collide with
      // each other once that constraint applies, so we coerce to NULL here on
      // the write path. Same applies to the update path below — an empty
      // request body field becomes NULL, not "".
      const normalizedPhoneNumberId =
        typeof phoneNumberId === "string" && phoneNumberId.trim() === ""
          ? null
          : phoneNumberId;

      const config = await prisma.whatsAppConfig.upsert({
        where: { tenantId_provider: { tenantId: req.user.tenantId, provider } },
        create: {
          provider,
          phoneNumberId: normalizedPhoneNumberId ?? null,
          businessAccountId: businessAccountId || null,
          accessToken:
            cleanSecrets.accessToken !== undefined
              ? cleanSecrets.accessToken
              : "",
          webhookVerifyToken:
            cleanSecrets.webhookVerifyToken !== undefined
              ? cleanSecrets.webhookVerifyToken
              : null,
          // Meta Cloud starts INACTIVE — activation requires a validated
          // connect (guard above). Other providers keep the legacy
          // active-on-create default.
          isActive:
            isActive !== undefined
              ? isActive
              : provider !== META_CLOUD_PROVIDER,
          settings: settings || null,
          tenantId: req.user.tenantId,
          ...(stampRotation && { lastRotatedAt: new Date() }),
        },
        update: {
          ...(phoneNumberId !== undefined && {
            phoneNumberId: normalizedPhoneNumberId,
          }),
          ...(businessAccountId !== undefined && { businessAccountId }),
          ...cleanSecrets,
          ...(isActive !== undefined && { isActive }),
          ...(settings !== undefined && { settings }),
          ...(stampRotation && { lastRotatedAt: new Date() }),
        },
      });

      if (isActive) {
        await prisma.whatsAppConfig.updateMany({
          where: { provider: { not: provider }, tenantId: req.user.tenantId },
          data: { isActive: false },
        });
      }

      if (stampRotation) {
        await writeAudit(
          "ProviderConfig",
          "ROTATE",
          config.id,
          req.user.userId,
          req.user.tenantId,
          {
            provider: `whatsapp:${provider}`,
            rotatedFields,
          },
        );
      }

      res.json({
        success: true,
        config: maskConfigRow(config, WA_SECRET_FIELDS),
      });
    } catch (err) {
      console.error("WhatsApp config upsert error:", err);
      // P2002 on WhatsAppConfig_phoneNumberId_key = another config (often in a
      // different tenant) already claims this phone number ID. It's the
      // multi-tenant webhook routing key, so it has to be globally unique.
      if (err && err.code === "P2002") {
        return res.status(409).json({
          error:
            "That phone number ID is already in use by another WhatsApp configuration. Please use a different phone number ID.",
          code: "PHONE_NUMBER_ID_TAKEN",
        });
      }
      res.status(500).json({ error: "Failed to update config" });
    }
  },
);

// ─── Meta Webhook (TOMBSTONE) ──────────────────────────────────────────────
//
// P1: The GET /webhook and POST /webhook handlers were extracted to
// routes/whatsapp_webhook.js and are mounted in server.js BEFORE the
// global express.json() so the raw body survives for X-Hub-Signature-256
// verification.
//
// The pre-P1 implementation here was removed for two correctness reasons:
//   1. It used `whatsAppConfig.findFirst({ isActive: true })` for the GET
//      verify, which broke multi-tenant: tenant B's webhook verify would
//      succeed against tenant A's token if A was created first.
//   2. The POST handler used `contact.findFirst({ phone: contains last10 })`
//      across ALL tenants then defaulted to `tenantId=1` if no match —
//      a cross-tenant data leak surface.
//
// Both issues are fixed in routes/whatsapp_webhook.js + middleware/metaWebhook.js.
// These stubs only fire if the mount order in server.js is wrong (in which
// case they LOG a clear error so the operator can fix it).
router.get("/webhook", async (req, res) => {
  console.error(
    "[whatsapp routes/whatsapp.js] LEGACY GET /webhook reached — " +
      "mount order is wrong; routes/whatsapp_webhook.js must be mounted " +
      "BEFORE express.json() in server.js.",
  );
  res.status(503).json({
    error: "Webhook routing misconfigured — operator action required",
    code: "WEBHOOK_MOUNT_ORDER",
  });
});

// ─── Meta Webhook POST (TOMBSTONE) ─────────────────────────────────────────
// See the GET /webhook stub above for the full P1 explanation.
router.post("/webhook", webhookLimiter, async (req, res) => {
  console.error(
    "[whatsapp routes/whatsapp.js] LEGACY POST /webhook reached — " +
      "mount order is wrong; routes/whatsapp_webhook.js must be mounted " +
      "BEFORE express.json() in server.js.",
  );
  res.status(503).json({
    error: "Webhook routing misconfigured — operator action required",
    code: "WEBHOOK_MOUNT_ORDER",
  });
});

// Legacy webhook POST processing — KEPT AS DEAD CODE inside an unreachable
// branch so a follow-up reviewer can verify P1's webhook handler captures
// every behavior the old code had. Once the new handler has run a full
// release cycle without regression, this block can be deleted.
async function _legacyPostWebhookDeadCode(req, res) {
  // eslint-disable-next-line no-constant-condition
  if (false) {
    const { object, entry } = req.body;

    res.status(200).json({ received: true });

    if (object !== "whatsapp_business_account" || !entry) return;

    for (const entryItem of entry) {
      const changes = entryItem.changes || [];

      for (const change of changes) {
        if (change.field !== "messages") continue;

        const value = change.value || {};
        const messages = value.messages || [];
        const statuses = value.statuses || [];
        const metadata = value.metadata || {};

        for (const msg of messages) {
          const from = msg.from;
          const body = msg.text?.body || msg.caption || "";
          const mediaUrl =
            msg.image?.id || msg.video?.id || msg.document?.id || null;
          const mediaType = msg.type !== "text" ? msg.type : null;

          const contact = await prisma.contact.findFirst({
            where: { phone: { contains: from.slice(-10) } },
          });
          const tenantId = contact?.tenantId || 1;

          // Wave 2 Agent KK: thread upsert per (tenantId, normalizedPhone).
          const normalizedFrom = normalizeToE164(from);
          let thread = null;
          if (normalizedFrom) {
            thread = await prisma.whatsAppThread.upsert({
              where: {
                tenantId_contactPhone: {
                  tenantId,
                  contactPhone: normalizedFrom,
                },
              },
              create: {
                tenantId,
                contactPhone: normalizedFrom,
                status: "OPEN",
                contactId: contact?.id || null,
                lastMessageAt: new Date(),
                lastInboundAt: new Date(),
                unreadCount: 1,
              },
              update: {
                lastMessageAt: new Date(),
                lastInboundAt: new Date(),
                // Reopen CLOSED threads on new inbound so the agent inbox
                // surfaces the new message instead of silently dropping it.
                status: "CLOSED" /* placeholder; updated below */,
              },
            });
            // Two-step status reconciliation: re-fetch and apply OPEN if was CLOSED,
            // increment unreadCount if no assignee.
            const fresh = await prisma.whatsAppThread.findUnique({
              where: { id: thread.id },
            });
            const updates = {
              lastMessageAt: new Date(),
              lastInboundAt: new Date(),
            };
            if (fresh.status === "CLOSED") updates.status = "OPEN";
            if (!fresh.assignedToId)
              updates.unreadCount = (fresh.unreadCount || 0) + 1;
            thread = await prisma.whatsAppThread.update({
              where: { id: thread.id },
              data: updates,
            });
          }

          const inboundMessage = await prisma.whatsAppMessage.create({
            data: {
              to:
                metadata.display_phone_number || metadata.phone_number_id || "",
              from,
              body,
              mediaUrl: mediaUrl || null,
              mediaType: mediaType || null,
              direction: "INBOUND",
              status: "RECEIVED",
              providerMsgId: msg.id || null,
              contactId: contact?.id || null,
              tenantId,
              threadId: thread?.id || null,
            },
          });

          if (contact?.id) {
            require("../lib/eventBus").emitEvent(
              "whatsapp.customer_replied",
              { contactId: contact.id, threadId: thread?.id || null, messageId: inboundMessage.id },
              tenantId,
              req.io,
            ).catch((error) => console.error("[GenericCampaign] WhatsApp reply event failed:", error.message));
          }

          // Wave 2 Agent KK: STOP-keyword opt-out detection. Auto-record
          // opt-out + best-effort confirmation reply. We don't fail the
          // webhook on send-confirmation errors — Meta requires a 200 in
          // ≤5s and the opt-out itself is the load-bearing record.
          if (isStopKeyword(body) && normalizedFrom) {
            try {
              await prisma.whatsAppOptOut.upsert({
                where: {
                  tenantId_contactPhone: {
                    tenantId,
                    contactPhone: normalizedFrom,
                  },
                },
                create: {
                  tenantId,
                  contactPhone: normalizedFrom,
                  reason: "STOP_KEYWORD",
                  notes: `Inbound: ${body.trim().slice(0, 100)}`,
                },
                update: {
                  reason: "STOP_KEYWORD",
                  notes: `Inbound: ${body.trim().slice(0, 100)}`,
                },
              });

              // Outbound confirmation reply — uses sendText with the active
              // config. Wrapped in its own try/catch so a Meta send error
              // doesn't blow up the webhook.
              const config = await prisma.whatsAppConfig.findFirst({
                where: { isActive: true, tenantId },
              });
              if (config && config.accessToken && config.phoneNumberId) {
                const confirmBody =
                  "You have been unsubscribed from WhatsApp messages. Reply START to opt back in.";
                try {
                  // #651 — decrypt on-read for the provider HTTP call.
                  const result = await sendText({
                    to: from,
                    body: confirmBody,
                    phoneNumberId: config.phoneNumberId,
                    accessToken: decryptCredential(config.accessToken),
                  });
                  await prisma.whatsAppMessage.create({
                    data: {
                      to: from,
                      from: config.phoneNumberId || "",
                      body: confirmBody,
                      direction: "OUTBOUND",
                      status: result.success ? "SENT" : "FAILED",
                      providerMsgId: result.providerMsgId || null,
                      errorMessage: result.error || null,
                      tenantId,
                      threadId: thread?.id || null,
                    },
                  });
                } catch (sendErr) {
                  // Log + continue — opt-out itself is the load-bearing record.
                  console.warn(
                    "STOP-keyword confirmation send failed:",
                    sendErr?.message,
                  );
                }
              }
            } catch (optErr) {
              console.error("STOP-keyword opt-out record error:", optErr);
            }
          }

          if (req.io) {
            req.io.emit("whatsapp:received", {
              from,
              body,
              mediaType,
              contactId: contact?.id,
              threadId: thread?.id,
              timestamp: msg.timestamp,
            });
          }
        }

        for (const status of statuses) {
          const statusMap = {
            sent: "SENT",
            delivered: "DELIVERED",
            read: "READ",
            failed: "FAILED",
          };

          const newStatus = statusMap[status.status];
          if (newStatus && status.id) {
            // For FAILED, build a richer error string than just the title.
            // Meta's `failed` status carries errors[0] = { code, title,
            // message, error_data: { details }, href }. The title alone
            // (e.g. "Business eligibility payment issue") is cryptic; the
            // numeric `code` (e.g. 131042) + `details` are what's actually
            // searchable in Meta's error docs. We log the full object and
            // persist code + title + details so the operator inbox shows
            // something actionable.
            let failureMessage;
            if (newStatus === "FAILED") {
              const e = status.errors?.[0] || {};
              const parts = [];
              if (e.code != null) parts.push(`[${e.code}]`);
              parts.push(e.title || e.message || "Delivery failed");
              const details = e.error_data?.details;
              if (details && details !== e.title) parts.push(`— ${details}`);
              failureMessage = parts.join(" ");
              console.error(
                `[whatsapp webhook] message FAILED providerMsgId=${status.id} ` +
                  `recipient=${status.recipient_id}:`,
                JSON.stringify(status.errors || status),
              );
            }
            await prisma.whatsAppMessage.updateMany({
              where: { providerMsgId: status.id },
              data: {
                status: newStatus,
                ...(newStatus === "READ" && { read: true }),
                ...(newStatus === "FAILED" && {
                  errorMessage: failureMessage.slice(0, 191),
                }),
              },
            });

            if (req.io) {
              req.io.emit("whatsapp:status", {
                providerMsgId: status.id,
                status: newStatus,
                recipientId: status.recipient_id,
              });
            }
          }
        }
      }
    }
  }
}
// Make eslint happy — _legacyPostWebhookDeadCode is intentionally unreferenced.
void _legacyPostWebhookDeadCode;

module.exports = router;
