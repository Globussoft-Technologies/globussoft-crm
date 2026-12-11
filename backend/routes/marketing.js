const express = require("express");
const crypto = require("crypto");
const prisma = require("../lib/prisma");
const { verifyToken } = require("../middleware/auth");
const { roleOrWellnessPermissionForSharedRoute } = require("../middleware/wellnessPermissionGate");
const { sendSms } = require("../services/smsProvider");
const { sendText: sendWhatsAppText } = require("../services/whatsappProvider");
const { computeFirstResponseDueAt } = require("../lib/leadSla");
const { getSetting, KEYS } = require("../lib/tenantSettings");
const { decryptCredential } = require("../lib/credentialMasking");
// v3.4.11: sanitization adopted from the v3.4.10 audit. Campaign.name is
// rendered in the marketing admin UI cards; Campaign.scheduleFilters is
// a JSON blob (String? @db.Text) re-rendered in the scheduled-campaigns
// admin view. Both surface admin-side; HTML payloads here would land
// as stored XSS when admins open the marketing page or schedule list.
// Same #398/#447 class as lead_routing.js (097ef5a) + ab_tests.js (6a9e450).
const { sanitizeText, sanitizeHtmlBody, sanitizeJsonForStringColumn } = require("../lib/sanitizeJson");

const router = express.Router();
const SEQUENCE_ORDER_SETTING_PREFIX = "generic.marketing.sequenceOrder";

function parseSavedCardOrder(value) {
  try {
    const parsed = JSON.parse(value || "[]");
    return Array.isArray(parsed) ? parsed.map(Number).filter(Number.isSafeInteger) : [];
  } catch {
    return [];
  }
}

function applySavedCardOrder(rows, orderedIds) {
  const rank = new Map(orderedIds.map((id, index) => [Number(id), index]));
  return [...rows].sort((left, right) => {
    const leftRank = rank.has(left.id) ? rank.get(left.id) : Number.MAX_SAFE_INTEGER;
    const rightRank = rank.has(right.id) ? rank.get(right.id) : Number.MAX_SAFE_INTEGER;
    return leftRank - rightRank;
  });
}

function parseStoredStatusObject(value) {
  if (!value) return {};
  try {
    const parsed = typeof value === "string" ? JSON.parse(value) : value;
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function pickupBookingStatusOptions(transportPeople) {
  const statuses = new Set();
  for (const person of transportPeople) {
    const assignments = parseStoredStatusObject(person.assignmentStatusJson);
    for (const [assignmentKey, assignment] of Object.entries(assignments)) {
      if (!assignmentKey.startsWith("customer-")) continue;
      const status = typeof assignment?.status === "string" ? assignment.status.trim() : "";
      if (status) statuses.add(status);
    }
  }
  return [...statuses].sort().map(value => ({ value, label: value }));
}

// Generic CRM condition metadata is isolated from Travel and Wellness.
router.get("/generic-condition-metadata", verifyToken, async (req, res) => {
  try {
    const tenant = await prisma.tenant.findUnique({ where: { id: req.user.tenantId }, select: { vertical: true } });
    if (tenant?.vertical !== "generic") {
      return res.status(404).json({ error: "Generic CRM metadata is not available for this vertical", code: "GENERIC_ONLY" });
    }
    const [rules, contacts, deals, payments, bookings, invoices, estimates, contracts, transportPeople, siteVisits] = await Promise.all([
      prisma.automationRule.findMany({ where: { tenantId: req.user.tenantId }, select: { triggerType: true }, take: 500 }).catch(() => []),
      prisma.contact.findMany({ where: { tenantId: req.user.tenantId }, select: { status: true }, distinct: ["status"], take: 100 }),
      prisma.deal.findMany({ where: { tenantId: req.user.tenantId }, select: { stage: true }, distinct: ["stage"], take: 100 }),
      prisma.payment.findMany({ where: { tenantId: req.user.tenantId }, select: { status: true }, distinct: ["status"], take: 100 }).catch(() => []),
      prisma.booking.findMany({ where: { tenantId: req.user.tenantId }, select: { status: true }, distinct: ["status"], take: 100 }).catch(() => []),
      prisma.invoice.findMany({ where: { tenantId: req.user.tenantId }, select: { status: true }, distinct: ["status"], take: 100 }).catch(() => []),
      prisma.estimate.findMany({ where: { tenantId: req.user.tenantId }, select: { status: true }, distinct: ["status"], take: 100 }).catch(() => []),
      prisma.contract.findMany({ where: { tenantId: req.user.tenantId }, select: { status: true }, distinct: ["status"], take: 100 }).catch(() => []),
      prisma.transportPerson.findMany({ where: { tenantId: req.user.tenantId }, select: { assignmentStatusJson: true }, take: 500 }).catch(() => []),
      prisma.task.findMany({ where: { tenantId: req.user.tenantId, type: "Site Visit", deletedAt: null }, select: { status: true }, distinct: ["status"], take: 100 }).catch(() => []),
    ]);
    const eventNames = [...new Set(rules.map(rule => rule.triggerType).filter(Boolean))].sort();
    const statusOptions = contacts.map(item => item.status).filter(Boolean).sort().map(value => ({ value, label: value }));
    const dealStageOptions = deals.map(item => item.stage).filter(Boolean).sort().map(value => ({ value, label: value }));
    const toStatusOptions = rows => rows.map(item => item.status).filter(Boolean).sort().map(value => ({ value, label: value }));
    const paymentStatusOptions = toStatusOptions(payments);
    const bookingStatusOptions = toStatusOptions(bookings);
    const invoiceStatusOptions = toStatusOptions(invoices);
    const estimateStatusOptions = toStatusOptions(estimates);
    const contractStatusOptions = toStatusOptions(contracts);
    const pickupBookingStatusOptionsForTenant = pickupBookingStatusOptions(transportPeople);
    const siteVisitStatusOptions = toStatusOptions(siteVisits);
    return res.json({
      conditionTypes: [
        { value: "email_activity", label: "Email Activity", options: [
          { value: "opened", label: "Email Opened" },
          { value: "not_opened", label: "Email Not Opened" },
          { value: "clicked", label: "Link Clicked" },
          { value: "not_clicked", label: "Link Not Clicked" },
          { value: "replied", label: "Replied" },
          { value: "no_reply", label: "No Reply" },
          { value: "bounced", label: "Email Bounced" },
          { value: "unsubscribed", label: "Unsubscribed" },
        ] },
        { value: "contact_status", label: "Lead/Contact Status Changed", options: statusOptions },
        { value: "deal_stage", label: "Deal Stage Changed", options: dealStageOptions },
        { value: "payment_status", label: "Payment Status", options: paymentStatusOptions },
        { value: "booking_status", label: "Booking Status", options: bookingStatusOptions },
        { value: "pickup_booking_status", label: "Pickup Booking Status", options: pickupBookingStatusOptionsForTenant },
        { value: "site_visit_status", label: "Site Visit Status", options: siteVisitStatusOptions },
        { value: "invoice_status", label: "Invoice Status", options: invoiceStatusOptions },
        { value: "estimate_status", label: "Proposal/Estimate Status", options: estimateStatusOptions },
        { value: "contract_status", label: "Contract Status", options: contractStatusOptions },
      ],
      actions: [
        { value: "send_email", label: "Send Email" },
        { value: "wait", label: "Wait" },
        { value: "stop_sequence", label: "Stop Sequence" },
        { value: "change_contact_status", label: "Change Lead/Contact Status" },
      ],
      statusOptions,
      dealStageOptions,
      fields: [
      { field: "email.activity", label: "Email Activity", kind: "event", options: [
        { value: "sent", label: "Email Sent" }, { value: "delivered", label: "Email Delivered" },
        { value: "opened", label: "Email Opened" }, { value: "clicked", label: "Email Clicked" },
        { value: "replied", label: "Email Replied" }, { value: "bounced", label: "Email Bounced" },
      ] },
      { field: "external.event", label: "External Event", kind: "event", options: eventNames.map(value => ({ value, label: value })) },
      ],
    });
  } catch (error) {
    console.error("[marketing] generic condition metadata failed:", error.message);
    return res.status(500).json({ error: "Failed to load Generic CRM condition metadata", code: "GENERIC_CONDITION_METADATA_FAILED" });
  }
});

// ── Mailgun email helper ──────────────────────────────────────────
const MAILGUN_API_KEY = process.env.MAILGUN_API_KEY;
const MAILGUN_DOMAIN = process.env.MAILGUN_DOMAIN || "crm.globusdemos.com";
const FROM_EMAIL = `Globussoft CRM <noreply@${MAILGUN_DOMAIN}>`;

async function sendMailgun(to, subject, html, { from, domain } = {}) {
  const key = process.env.MAILGUN_API_KEY || MAILGUN_API_KEY;
  const resolvedDomain = domain || process.env.MAILGUN_DOMAIN || MAILGUN_DOMAIN;
  if (!key) {
    console.log(`[CampaignEngine] Mailgun not configured — email to ${to} logged but not sent`);
    return { sent: false, reason: "no_api_key" };
  }
  const fd = new URLSearchParams();
  fd.append("from", from || `Globussoft CRM <noreply@${resolvedDomain}>`);
  fd.append("to", to);
  fd.append("subject", subject);
  fd.append("text", html.replace(/<[^>]*>/g, ""));
  fd.append("html", html);
  try {
    const response = await fetch(`https://api.mailgun.net/v3/${resolvedDomain}/messages`, {
      method: "POST",
      headers: { Authorization: "Basic " + Buffer.from("api:" + key).toString("base64") },
      body: fd,
    });
    if (response.ok) {
      const data = await response.json().catch(() => ({}));
      return { sent: true, id: data.id };
    }
    const errText = await response.text().catch(() => "");
    console.error(`[CampaignEngine] Mailgun error (${response.status}):`, errText);
    return { sent: false, reason: `mailgun ${response.status}: ${errText}` };
  } catch (err) {
    console.error("[CampaignEngine] Mailgun send error:", err.message);
    return { sent: false, reason: err.message };
  }
}

// ── Audience query builder ────────────────────────────────────────
//
// Closes #598 — wellness vertical accepts additional segmentation keys:
//   - patientCategory: 'new' | 'active' | 'churned'
//       new      → createdAt within the last 30 days
//       active   → createdAt within the last 90 days, status != 'Churned'
//       churned  → createdAt older than 90 days OR status == 'Churned'
//   - treatmentOfInterest: string (Contact.treatmentOfInterest column #600)
//   - preferredPractitionerId: int (Contact.preferredPractitionerId)
//   - preferredLocationId: int (Contact.preferredLocationId)
// Generic filters (status / source / aiScore / tags) keep working unchanged.

function buildContactWhere(tenantId, filters) {
  const where = { tenantId };
  if (!filters) return where;
  if (filters.status) where.status = filters.status;
  if (filters.source) where.source = filters.source;
  if (filters.aiScoreMin != null || filters.aiScoreMax != null) {
    where.aiScore = {};
    if (filters.aiScoreMin != null) where.aiScore.gte = Number(filters.aiScoreMin);
    if (filters.aiScoreMax != null) where.aiScore.lte = Number(filters.aiScoreMax);
  }
  if (filters.tags) {
    // tags stored as comma-separated or array — search name/company as proxy
    where.OR = filters.tags.map(t => ({
      OR: [
        { company: { contains: t } },
        { source: { contains: t } },
      ]
    }));
  }
  // Wellness-vertical keys (#598). Each is independent + AND-combined.
  if (filters.treatmentOfInterest) {
    where.treatmentOfInterest = String(filters.treatmentOfInterest);
  }
  if (filters.preferredPractitionerId != null) {
    const id = Number(filters.preferredPractitionerId);
    if (!Number.isNaN(id)) where.preferredPractitionerId = id;
  }
  if (filters.preferredLocationId != null) {
    const id = Number(filters.preferredLocationId);
    if (!Number.isNaN(id)) where.preferredLocationId = id;
  }
  // #898 — Travel-vertical: sub-brand audience scoping.
  // Contact.subBrand ∈ {tmc, rfu, travelstall, visasure} on travel tenants;
  // null on generic/wellness. Empty string from the UI dropdown means "all".
  if (filters.subBrand) {
    where.subBrand = String(filters.subBrand);
  }
  if (filters.patientCategory) {
    // Contact has no updatedAt column; use createdAt windows + status as a
    // best-effort proxy. "active" excludes the explicit Churned status; the
    // 90-day cutoff approximates dormancy without a "lastSeen" column.
    const cat = String(filters.patientCategory).toLowerCase();
    const now = Date.now();
    const day = 24 * 60 * 60 * 1000;
    if (cat === "new") {
      where.createdAt = { gte: new Date(now - 30 * day) };
    } else if (cat === "active") {
      where.createdAt = { gte: new Date(now - 90 * day) };
      if (!where.status) where.status = { not: "Churned" };
    } else if (cat === "churned") {
      where.OR = [
        ...(where.OR || []),
        { createdAt: { lt: new Date(now - 90 * day) } },
        { status: "Churned" },
      ];
    }
  }
  return where;
}

// ── Shared send logic (used by route + cron) ──────────────────────

// #932 — Campaign → Sequence linkage helper. After sendCampaign completes
// successfully, this fans out enrollment into the campaign's linked
// Sequence for every contact in the recipient batch. Idempotent: each
// enrollment row is uniquely keyed by (sequenceId, contactId), so a
// re-send of the same campaign no-ops on already-enrolled contacts
// instead of creating duplicates. Best-effort — a per-contact failure
// is logged and skipped; the campaign send itself is not failed.
async function enrollRecipientsInSequence(campaign, contacts) {
  if (!campaign.sequenceId || !Array.isArray(contacts) || contacts.length === 0) {
    return { enrolled: 0, skipped: 0, failed: 0 };
  }
  const tenantId = campaign.tenantId;
  // Validate the linked Sequence still exists in this tenant. If a marketer
  // deleted the sequence between campaign-edit-save and campaign-send, the
  // FK onDelete: SetNull already cleared Campaign.sequenceId at the DB
  // layer — but a stale in-memory campaign object passed into sendCampaign
  // could still carry the old sequenceId. Guard explicitly.
  const sequence = await prisma.sequence.findFirst({
    where: { id: campaign.sequenceId, tenantId },
  });
  if (!sequence) {
    console.warn(`[CampaignEngine] Linked sequence ${campaign.sequenceId} not found for tenant ${tenantId} — skipping fan-out`);
    return { enrolled: 0, skipped: contacts.length, failed: 0 };
  }
  let enrolled = 0;
  let skipped = 0;
  let failed = 0;
  for (const contact of contacts) {
    try {
      const existing = await prisma.sequenceEnrollment.findFirst({
        where: { sequenceId: sequence.id, contactId: contact.id },
      });
      if (existing) {
        skipped++;
        continue;
      }
      await prisma.sequenceEnrollment.create({
        data: {
          sequenceId: sequence.id,
          contactId: contact.id,
          status: 'Active',
          tenantId,
        },
      });
      enrolled++;
    } catch (err) {
      console.error(`[CampaignEngine] Failed to enroll contact ${contact.id} in sequence ${sequence.id}:`, err.message);
      failed++;
    }
  }
  console.log(`[CampaignEngine] Fan-out into sequence "${sequence.name}" — enrolled=${enrolled} skipped=${skipped} failed=${failed}`);
  return { enrolled, skipped, failed };
}

async function sendCampaign(campaign, io) {
  const tenantId = campaign.tenantId;
  let isGenericWhatsApp = false;
  let whatsappConfig = null;
  if (campaign.channel === "WHATSAPP") {
    const tenant = await prisma.tenant.findUnique({
      where: { id: tenantId },
      select: { vertical: true },
    });
    isGenericWhatsApp = tenant?.vertical === "generic";
  }
  if (isGenericWhatsApp) {
    whatsappConfig = await prisma.whatsAppConfig.findFirst({
      where: { tenantId, provider: "meta_cloud", isActive: true },
    });
    if (!whatsappConfig?.phoneNumberId || !whatsappConfig?.accessToken) {
      throw new Error("No active WhatsApp provider configured for this Generic CRM tenant");
    }
  }
  let filters = null;
  // audienceFilter stored in budget field as JSON won't work — use campaign._audienceFilter if passed
  if (campaign._audienceFilter) {
    filters = campaign._audienceFilter;
  }

  // Load audience contacts
  const contactWhere = buildContactWhere(tenantId, filters);
  // For EMAIL campaigns, only contacts with email; for SMS, only those with phone
  if (campaign.channel === "EMAIL") {
    contactWhere.email = { not: "" };
  } else if (campaign.channel === "SMS" || isGenericWhatsApp) {
    contactWhere.phone = { not: null };
  }

  const contacts = await prisma.contact.findMany({ where: contactWhere });

  if (contacts.length === 0) {
    await prisma.campaign.update({
      where: { id: campaign.id },
      data: { status: "Completed", sent: 0 },
    });
    return { sent: 0, failed: 0 };
  }

  // Set status to Sending
  await prisma.campaign.update({
    where: { id: campaign.id },
    data: { status: "Sending" },
  });

  let sentCount = 0;
  let failedCount = 0;
  const BATCH_SIZE = 50;

  for (let i = 0; i < contacts.length; i += BATCH_SIZE) {
    const batch = contacts.slice(i, i + BATCH_SIZE);

    const promises = batch.map(async (contact) => {
      try {
        if (campaign.channel === "EMAIL") {
          // Create tracking pixel
          const trackingId = crypto.randomUUID();

          // Per-tenant from address + Mailgun domain
          const fromAddress = await getSetting(tenantId, KEYS.EMAIL_FROM_ADDRESS, { fallback: FROM_EMAIL });
          const mailgunDomain = await getSetting(tenantId, "email.mailgunDomain", { fallback: process.env.MAILGUN_DOMAIN || MAILGUN_DOMAIN });

          // Create EmailMessage record
          const emailMsg = await prisma.emailMessage.create({
            data: {
              subject: campaign.name,
              body: `<p>Campaign: ${campaign.name}</p>`,
              from: fromAddress,
              to: contact.email,
              direction: "OUTBOUND",
              contactId: contact.id,
              tenantId,
            },
          });

          // Create EmailTracking record
          await prisma.emailTracking.create({
            data: {
              emailId: emailMsg.id,
              trackingId,
              type: "open",
              tenantId,
            },
          });

          // Append tracking pixel to email body
          const trackingPixel = `<img src="https://crm.globusdemos.com/api/email/track/${trackingId}/open" width="1" height="1" style="display:none" />`;
          const body = `<p>Campaign: ${campaign.name}</p>${trackingPixel}`;

          // Send via Mailgun
          await sendMailgun(contact.email, campaign.name, body, { from: fromAddress, domain: mailgunDomain });
          sentCount++; // count as sent (logged in DB even if Mailgun not configured)
        } else if (campaign.channel === "SMS") {
          // Create SmsMessage record
          await prisma.smsMessage.create({
            data: {
              to: contact.phone,
              body: `Campaign: ${campaign.name}`,
              direction: "OUTBOUND",
              status: "QUEUED",
              contactId: contact.id,
              tenantId,
              campaignId: campaign.id,
            },
          });

          // Try to send via SMS provider (graceful failure)
          try {
            await sendSms({
              to: contact.phone,
              body: `Campaign: ${campaign.name}`,
              provider: process.env.SMS_PROVIDER || "msg91",
              apiKey: process.env.SMS_API_KEY || "",
              senderId: process.env.SMS_SENDER_ID || "GCRM",
            });
          } catch (smsErr) {
            console.log(`[CampaignEngine] SMS provider not configured for ${contact.phone}:`, smsErr.message);
          }
          sentCount++;
        } else if (isGenericWhatsApp) {
          const to = String(contact.phone || "").replace(/[^0-9+]/g, "");
          if (!to) throw new Error("Contact has no valid phone number");
          const result = await sendWhatsAppText({
            to,
            body: `Campaign: ${campaign.name}`,
            phoneNumberId: whatsappConfig.phoneNumberId,
            accessToken: decryptCredential(whatsappConfig.accessToken),
          });
          if (!result?.success) throw new Error(result?.error || "WhatsApp provider rejected the message");
          await prisma.whatsAppMessage.create({
            data: {
              to,
              from: whatsappConfig.phoneNumberId,
              body: `Campaign: ${campaign.name}`,
              direction: "OUTBOUND",
              status: "SENT",
              providerMsgId: result.providerMsgId || null,
              contactId: contact.id,
              tenantId,
            },
          });
          sentCount++;
        }
      } catch (err) {
        console.error(`[CampaignEngine] Failed to send to contact ${contact.id}:`, err.message);
        failedCount++;
      }
    });

    await Promise.all(promises);

    // Rate limit delay between batches (skip for last batch)
    if (i + BATCH_SIZE < contacts.length) {
      await new Promise(resolve => setTimeout(resolve, 1000));
    }
  }

  // Mark campaign completed
  await prisma.campaign.update({
    where: { id: campaign.id },
    data: { status: "Completed", sent: sentCount },
  });

  // #932 — fan out into the linked Sequence (no-op if campaign.sequenceId
  // is null). Best-effort; wrapped to make sure a sequence fan-out
  // failure can never red the campaign send itself.
  let enrollmentSummary = { enrolled: 0, skipped: 0, failed: 0 };
  try {
    enrollmentSummary = await module.exports.enrollRecipientsInSequence(campaign, contacts);
  } catch (e) {
    console.error("[CampaignEngine] Sequence fan-out error:", e.message);
  }

  // Audit log
  try {
    await prisma.auditLog.create({
      data: {
        action: "UPDATE",
        entity: "Campaign",
        entityId: campaign.id,
        details: JSON.stringify({
          event: "campaign_sent",
          sent: sentCount,
          failed: failedCount,
          audience: contacts.length,
          // #932 — surface fan-out counts in the audit row when a sequence
          // was linked, so the marketer can see the enrolment outcome
          // alongside the send result.
          ...(campaign.sequenceId ? { sequenceId: campaign.sequenceId, sequenceEnrolled: enrollmentSummary.enrolled } : {}),
        }),
        tenantId,
        userId: campaign._userId || null,
      },
    });
  } catch (e) {
    console.error("[CampaignEngine] AuditLog error:", e.message);
  }

  // Socket event
  if (io) {
    io.emit("campaign_sent", { campaignId: campaign.id, sent: sentCount, failed: failedCount });
  }

  console.log(`[CampaignEngine] Sent campaign "${campaign.name}" to ${sentCount} recipients (${failedCount} failed)`);
  return { sent: sentCount, failed: failedCount, enrollment: enrollmentSummary };
}

// (sendCampaign + helpers are re-exported via the bottom of the file — the
// downstream `module.exports = router` clobbers any property attached above
// it.)

// ── Campaign CRUD ─────────────────────────────────────────────────

// GET /campaigns — list with optional channel/status filters
router.get("/campaigns", verifyToken, async (req, res) => {
  try {
    const where = { tenantId: req.user.tenantId };
    if (req.query.channel) where.channel = req.query.channel;
    if (req.query.status) where.status = req.query.status;
    // Generic CRM sequence builders use one Campaign per channel + trigger.
    // Resolve that campaign from the full tenant-scoped set instead of the
    // currently visible UI page, otherwise an older Email sequence on page 2
    // can be recreated as a duplicate. Both metadata keys are supported:
    // Email/SMS use triggerEvent; WhatsApp uses eventTrigger.
    const sequenceTrigger = typeof req.query.sequenceTrigger === "string"
      ? req.query.sequenceTrigger.trim()
      : "";
    if (sequenceTrigger) {
      const campaigns = await prisma.campaign.findMany({
        where,
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      });
      return res.json(campaigns.filter((campaign) => {
        try {
          const metadata = JSON.parse(campaign.scheduleFilters || "{}");
          return (metadata.triggerEvent || metadata.eventTrigger) === sequenceTrigger;
        } catch {
          return false;
        }
      }));
    }
    const paginate = req.query.paginate === "1";
    if (paginate && (req.query.createdFrom || req.query.createdTo)) {
      const from = req.query.createdFrom ? new Date(req.query.createdFrom) : null;
      const to = req.query.createdTo ? new Date(req.query.createdTo) : null;
      if ((from && Number.isNaN(from.getTime())) || (to && Number.isNaN(to.getTime())) || (from && to && from > to)) {
        return res.status(400).json({ error: "Invalid created date range", code: "INVALID_DATE_RANGE" });
      }
      where.createdAt = { ...(from ? { gte: from } : {}), ...(to ? { lte: to } : {}) };
    }
    if (!paginate) {
      const campaigns = await prisma.campaign.findMany({
        where,
        orderBy: { createdAt: "desc" },
      });
      return res.json(campaigns);
    }
    if (req.query.campaignType === "EMAIL") {
      where.channel = "EMAIL";
    }
    const requestedPage = Number.parseInt(req.query.page, 10);
    const requestedLimit = Number.parseInt(req.query.limit, 10);
    const page = Number.isInteger(requestedPage) && requestedPage > 0 ? requestedPage : 1;
    const limit = Number.isInteger(requestedLimit) && requestedLimit > 0 ? Math.min(requestedLimit, 50) : 8;
    const tenant = await prisma.tenant.findUnique({
      where: { id: req.user.tenantId },
      select: { vertical: true },
    });
    const isGenericTenant = tenant?.vertical === "generic";
    const settingKey = `${SEQUENCE_ORDER_SETTING_PREFIX}.${where.channel || "EMAIL"}`;
    const [rows, total, orderSetting] = await Promise.all([
      prisma.campaign.findMany({
        where,
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        ...(isGenericTenant ? {} : { skip: (page - 1) * limit, take: limit }),
      }),
      prisma.campaign.count({ where }),
      isGenericTenant ? prisma.tenantSetting.findUnique({
        where: { tenantId_key: { tenantId: req.user.tenantId, key: settingKey } },
        select: { value: true },
      }) : Promise.resolve(null),
    ]);
    const campaigns = isGenericTenant
      ? applySavedCardOrder(rows, parseSavedCardOrder(orderSetting?.value)).slice((page - 1) * limit, page * limit)
      : rows;
    return res.json({
      items: campaigns,
      pagination: { page, pageSize: limit, total, totalPages: Math.max(1, Math.ceil(total / limit)) },
    });
  } catch (err) {
    console.error("[Marketing] List campaigns error:", err.message);
    res.status(500).json({ error: "Failed to fetch campaigns." });
  }
});

// POST /campaigns — create
// Generic CRM sequence-card ordering. Literal route intentionally precedes
// /campaigns/:id. Reuse the dragged page's slots in the complete channel list
// so reordering remains stable with pagination and date filters.
router.put("/campaigns/reorder", verifyToken, async (req, res) => {
  try {
    const tenant = await prisma.tenant.findUnique({ where: { id: req.user.tenantId }, select: { vertical: true } });
    if (tenant?.vertical !== "generic") {
      return res.status(404).json({ error: "Sequence ordering is available only for Generic CRM", code: "GENERIC_ONLY" });
    }
    const channel = String(req.body?.channel || "").trim().toUpperCase();
    if (!["EMAIL", "SMS", "WHATSAPP"].includes(channel)) {
      return res.status(400).json({ error: "channel must be EMAIL, SMS, or WHATSAPP", code: "INVALID_CHANNEL" });
    }
    const orderedIds = Array.isArray(req.body?.orderedIds) ? req.body.orderedIds.map(Number) : [];
    if (orderedIds.length < 2 || orderedIds.length > 50 || orderedIds.some(id => !Number.isSafeInteger(id) || id < 1) || new Set(orderedIds).size !== orderedIds.length) {
      return res.status(400).json({ error: "orderedIds must contain 2 to 50 unique sequence IDs", code: "INVALID_ORDER" });
    }
    const settingKey = `${SEQUENCE_ORDER_SETTING_PREFIX}.${channel}`;
    const [rows, currentSetting] = await Promise.all([prisma.campaign.findMany({
      where: { tenantId: req.user.tenantId, channel },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      select: { id: true },
    }), prisma.tenantSetting.findUnique({
      where: { tenantId_key: { tenantId: req.user.tenantId, key: settingKey } },
      select: { value: true },
    })]);
    const rowIds = applySavedCardOrder(rows, parseSavedCardOrder(currentSetting?.value)).map(row => row.id);
    if (orderedIds.some(id => !rowIds.includes(id))) {
      return res.status(409).json({ error: "Sequence order is out of date. Refresh and try again.", code: "ORDER_STALE" });
    }
    const moving = new Set(orderedIds);
    const slots = rowIds.map((id, index) => moving.has(id) ? index : -1).filter(index => index >= 0);
    const nextIds = [...rowIds];
    slots.forEach((slot, index) => { nextIds[slot] = orderedIds[index]; });
    await prisma.tenantSetting.upsert({
      where: { tenantId_key: { tenantId: req.user.tenantId, key: settingKey } },
      update: { value: JSON.stringify(nextIds), category: "ui" },
      create: { tenantId: req.user.tenantId, key: settingKey, value: JSON.stringify(nextIds), category: "ui" },
    });
    return res.json({ success: true, orderedIds });
  } catch (err) {
    console.error("[Marketing] Reorder campaigns error:", err.message);
    return res.status(500).json({ error: "Failed to reorder sequences", code: "SEQUENCE_REORDER_FAILED" });
  }
});

// PATCH /campaigns/bulk-status — Generic CRM channel-wide sequence activation.
// Literal route intentionally precedes /campaigns/:id so Express does not
// interpret "bulk-status" as a campaign id.
router.patch("/campaigns/bulk-status", verifyToken, async (req, res) => {
  try {
    const channel = String(req.body?.channel || "").trim().toUpperCase();
    const status = String(req.body?.status || "").trim();
    if (!["EMAIL", "SMS", "WHATSAPP"].includes(channel)) {
      return res.status(400).json({ error: "channel must be EMAIL, SMS, or WHATSAPP", code: "INVALID_CHANNEL" });
    }
    if (!["Active", "Draft"].includes(status)) {
      return res.status(400).json({ error: "status must be Active or Draft", code: "INVALID_STATUS" });
    }
    const tenant = await prisma.tenant.findUnique({
      where: { id: req.user.tenantId },
      select: { vertical: true },
    });
    if (tenant?.vertical !== "generic") {
      return res.status(404).json({ error: "Bulk sequence status is available only for Generic CRM", code: "GENERIC_ONLY" });
    }
    const result = await prisma.$transaction(async (tx) => {
      const linkedCampaigns = await tx.campaign.findMany({
        where: { tenantId: req.user.tenantId, channel },
        select: { sequenceId: true },
      });
      const sequenceIds = [...new Set(linkedCampaigns.map(campaign => campaign.sequenceId).filter(Number.isSafeInteger))];
      const updated = await tx.campaign.updateMany({
        where: { tenantId: req.user.tenantId, channel },
        data: {
          status,
          ...(status === "Draft" ? { scheduleStatus: "CANCELLED" } : {}),
        },
      });
      if (sequenceIds.length > 0) {
        await tx.sequence.updateMany({
          where: { tenantId: req.user.tenantId, id: { in: sequenceIds } },
          data: { isActive: status === "Active" },
        });
      }
      return updated;
    });

    return res.json({ updated: result.count, channel, status });
  } catch (err) {
    console.error("[Marketing] Bulk sequence status error:", err.message);
    return res.status(500).json({ error: "Failed to update sequence statuses", code: "SEQUENCE_BULK_STATUS_FAILED" });
  }
});

router.post("/campaigns", verifyToken, async (req, res) => {
  try {
    const { name, channel, budget, sequenceId } = req.body;
    // v3.4.11 sanitization sweep (#398/#447 class) — Campaign.name is
    // rendered in the marketing admin UI cards. sanitizeText strips
    // HTML/JS while preserving merge-tags and the literal `& < > " '`
    // chars sanitize-html re-encodes by default.
    const cleanName = sanitizeText(name) || "Untitled Campaign";
    // #932 — Campaign → Sequence linkage. sequenceId is nullable; if the
    // caller supplied a non-null value, validate it belongs to the same
    // tenant before storing (defensive; the FK itself wouldn't allow a
    // cross-tenant id but the surface error would be ugly).
    let linkedSequenceId = null;
    if (sequenceId !== undefined && sequenceId !== null && sequenceId !== "") {
      const id = parseInt(sequenceId);
      if (Number.isNaN(id)) {
        return res.status(400).json({ error: "Invalid sequenceId" });
      }
      const seq = await prisma.sequence.findFirst({
        where: { id, tenantId: req.user.tenantId },
      });
      if (!seq) {
        return res.status(400).json({ error: "Sequence not found for this tenant" });
      }
      linkedSequenceId = id;
    }
    const campaign = await prisma.campaign.create({
      data: {
        name: cleanName,
        channel: channel || "EMAIL",
        budget: parseFloat(budget || 0),
        tenantId: req.user.tenantId,
        sequenceId: linkedSequenceId,
      },
    });
    res.status(201).json(campaign);
  } catch (err) {
    console.error("[Marketing] Create campaign error:", err.message);
    res.status(500).json({ error: "Failed to create campaign." });
  }
});

// GET /campaigns/:id — single campaign with stats
router.get("/campaigns/:id", verifyToken, async (req, res) => {
  try {
    const campaign = await prisma.campaign.findFirst({
      where: { id: parseInt(req.params.id), tenantId: req.user.tenantId },
    });
    if (!campaign) return res.status(404).json({ error: "Campaign not found" });
    res.json(campaign);
  } catch (err) {
    console.error("[Marketing] Get campaign error:", err.message);
    res.status(500).json({ error: "Failed to fetch campaign." });
  }
});

// PUT /campaigns/:id — update
router.put("/campaigns/:id", verifyToken, async (req, res) => {
  try {
    const existing = await prisma.campaign.findFirst({
      where: { id: parseInt(req.params.id), tenantId: req.user.tenantId },
    });
    if (!existing) return res.status(404).json({ error: "Campaign not found" });

    const { name, channel, budget, status, sequenceId } = req.body;
    // #932 — sequenceId on PUT supports clearing (null/empty string maps to
    // null) and re-linking. Validate tenant ownership when re-linking; let
    // null pass through as "unlink".
    let sequenceUpdate = {};
    if (sequenceId !== undefined) {
      if (sequenceId === null || sequenceId === "") {
        sequenceUpdate = { sequenceId: null };
      } else {
        const id = parseInt(sequenceId);
        if (Number.isNaN(id)) {
          return res.status(400).json({ error: "Invalid sequenceId" });
        }
        const seq = await prisma.sequence.findFirst({
          where: { id, tenantId: req.user.tenantId },
        });
        if (!seq) {
          return res.status(400).json({ error: "Sequence not found for this tenant" });
        }
        sequenceUpdate = { sequenceId: id };
      }
    }
    const updated = await prisma.campaign.update({
      where: { id: existing.id },
      data: {
        // v3.4.11: same name sanitization as POST.
        ...(name && { name: sanitizeText(name) }),
        ...(channel && { channel }),
        ...(budget != null && { budget: parseFloat(budget) }),
        ...(status && { status }),
        ...sequenceUpdate,
      },
    });
    res.json(updated);
  } catch (err) {
    console.error("[Marketing] Update campaign error:", err.message);
    res.status(500).json({ error: "Failed to update campaign." });
  }
});

// DELETE /campaigns/bulk — only Draft sequences in the requested channel may be removed in bulk.
// allDrafts applies to the current date filter and covers every page.
router.delete("/campaigns/bulk", verifyToken, async (req, res) => {
  try {
    const { ids, allDrafts, channel = "EMAIL", createdFrom, createdTo } = req.body || {};
    if (!["EMAIL", "SMS", "WHATSAPP"].includes(channel)) {
      return res.status(400).json({ error: "Channel must be EMAIL, SMS, or WHATSAPP." });
    }
    if (allDrafts !== true && (!Array.isArray(ids) || ids.length < 1 || ids.length > 500 || !ids.every(id => Number.isSafeInteger(id) && id > 0))) {
      return res.status(400).json({ error: "Provide 1 to 500 valid campaign IDs." });
    }
    if (allDrafts === true && ids !== undefined) {
      return res.status(400).json({ error: "Choose IDs or all Draft sequences, not both." });
    }
    if (allDrafts !== true && (createdFrom !== undefined || createdTo !== undefined)) {
      return res.status(400).json({ error: "Date filters require allDrafts." });
    }
    const where = { tenantId: req.user.tenantId, channel, status: "Draft" };
    if (allDrafts === true) {
      const from = createdFrom ? new Date(createdFrom) : null;
      const to = createdTo ? new Date(createdTo) : null;
      if ((from && Number.isNaN(from.getTime())) || (to && Number.isNaN(to.getTime())) || (from && to && from > to)) {
        return res.status(400).json({ error: "Invalid created date range." });
      }
      if (from || to) where.createdAt = { ...(from ? { gte: from } : {}), ...(to ? { lte: to } : {}) };
    } else {
      const uniqueIds = [...new Set(ids)];
      const eligible = await prisma.campaign.findMany({ where: { ...where, id: { in: uniqueIds } }, select: { id: true } });
      if (eligible.length !== uniqueIds.length) {
        return res.status(409).json({ error: `Selection includes a sequence that is no longer a Draft ${channel} sequence. Refresh and try again.` });
      }
      where.id = { in: uniqueIds };
    }
    const result = await prisma.campaign.deleteMany({ where });
    res.json({ deleted: result.count });
  } catch (err) {
    console.error("[Marketing] Bulk delete campaigns error:", err.message);
    res.status(500).json({ error: "Failed to delete Draft sequences." });
  }
});

// DELETE /campaigns/:id
router.delete("/campaigns/:id", verifyToken, async (req, res) => {
  try {
    const existing = await prisma.campaign.findFirst({
      where: { id: parseInt(req.params.id), tenantId: req.user.tenantId },
    });
    if (!existing) return res.status(404).json({ error: "Campaign not found" });

    await prisma.campaign.delete({ where: { id: existing.id } });
    res.status(204).end(); // #550: DELETE → 204 No Content
  } catch (err) {
    console.error("[Marketing] Delete campaign error:", err.message);
    res.status(500).json({ error: "Failed to delete campaign." });
  }
});

// ── Audience Targeting ────────────────────────────────────────────

// POST /campaigns/:id/audience — preview audience with filters
router.post("/campaigns/:id/audience", verifyToken, async (req, res) => {
  try {
    const campaign = await prisma.campaign.findFirst({
      where: { id: parseInt(req.params.id), tenantId: req.user.tenantId },
    });
    if (!campaign) return res.status(404).json({ error: "Campaign not found" });

    const { filters } = req.body;
    const where = buildContactWhere(req.user.tenantId, filters);

    // For EMAIL campaigns require email, for SMS require phone
    if (campaign.channel === "EMAIL") where.email = { not: "" };
    else if (campaign.channel === "SMS") where.phone = { not: null };

    const [count, sampleContacts] = await Promise.all([
      prisma.contact.count({ where }),
      prisma.contact.findMany({ where, take: 5, select: { id: true, name: true, email: true, phone: true, status: true, aiScore: true } }),
    ]);

    res.json({ count, sampleContacts, filters });
  } catch (err) {
    console.error("[Marketing] Audience preview error:", err.message);
    res.status(500).json({ error: "Failed to preview audience." });
  }
});

// GET /campaigns/:id/audience/count — quick count
router.get("/campaigns/:id/audience/count", verifyToken, async (req, res) => {
  try {
    const campaign = await prisma.campaign.findFirst({
      where: { id: parseInt(req.params.id), tenantId: req.user.tenantId },
    });
    if (!campaign) return res.status(404).json({ error: "Campaign not found" });

    const where = buildContactWhere(req.user.tenantId, null);
    if (campaign.channel === "EMAIL") where.email = { not: "" };
    else if (campaign.channel === "SMS") where.phone = { not: null };

    const count = await prisma.contact.count({ where });
    res.json({ count });
  } catch (err) {
    console.error("[Marketing] Audience count error:", err.message);
    res.status(500).json({ error: "Failed to count audience." });
  }
});

// ── Campaign Sending ──────────────────────────────────────────────

// POST /campaigns/:id/send — blast send
router.post("/campaigns/:id/send", verifyToken, async (req, res) => {
  try {
    const campaign = await prisma.campaign.findFirst({
      where: { id: parseInt(req.params.id), tenantId: req.user.tenantId },
    });
    if (!campaign) return res.status(404).json({ error: "Campaign not found" });
    if (campaign.status === "Sending") return res.status(409).json({ error: "Campaign is already being sent" });
    if (campaign.status === "Completed") return res.status(409).json({ error: "Campaign has already been sent" });

    // Attach audience filter + userId for the shared send function
    campaign._audienceFilter = req.body.filters || null;
    campaign._userId = req.user.userId;

    // Start send (async — respond immediately for large audiences)
    const result = await sendCampaign(campaign, req.io);
    res.json({ status: "sent", code: "CAMPAIGN_SENT", ...result }); // #550
  } catch (err) {
    console.error("[Marketing] Send campaign error:", err.message);
    res.status(500).json({ error: "Failed to send campaign." });
  }
});

// POST /campaigns/:id/schedule — schedule for later
//
// Closes #412: schedule metadata now persists on the Campaign row itself
// (scheduledAt + scheduleStatus + scheduleFilters columns) instead of the
// in-memory `global._campaignSchedules` map that silently lost all pending
// schedules on backend restart and could not survive a multi-instance
// deploy. Tenant ownership is verified via the findFirst above; the
// subsequent update is keyed by the row's own id.
router.post("/campaigns/:id/schedule", verifyToken, async (req, res) => {
  try {
    const campaign = await prisma.campaign.findFirst({
      where: { id: parseInt(req.params.id), tenantId: req.user.tenantId },
    });
    if (!campaign) return res.status(404).json({ error: "Campaign not found" });

    const { scheduledAt } = req.body;
    if (!scheduledAt) return res.status(400).json({ error: "scheduledAt is required" });

    const scheduledDate = new Date(scheduledAt);
    if (isNaN(scheduledDate.getTime())) return res.status(400).json({ error: "Invalid scheduledAt date" });

    // Persist schedule on the Campaign row. scheduleFilters is JSON-encoded
    // because Prisma `String? @db.Text` is the cheapest way to carry a
    // structured filter alongside the schema migration without minting a
    // new sub-table. The cron engine + /run trigger both JSON.parse it.
    //
    // v3.4.11 sanitization sweep (#398/#447 class) — sanitizeJsonForStringColumn
    // walks every string value in the filter JSON before storage so an
    // HTML payload in (e.g.) a city/segment filter can't surface as
    // stored XSS in the scheduled-campaigns admin view.
    //
    // #596: the campaign body is intentionally HTML (the editor's label is
    // "Body (HTML)"). sanitizeJsonForStringColumn would strip every tag
    // because it routes through sanitizeText (allowedTags=[]); we extract
    // body, sanitise it via the safe-list HTML helper, then merge back so
    // the surrounding subject/preheader/audienceFilter still get the strict
    // text-only sanitiser they need.
    let scheduleFilters = null;
    if (req.body.filters && typeof req.body.filters === "object" && !Array.isArray(req.body.filters)) {
      const { body: htmlBody, ...rest } = req.body.filters;
      const cleanedRest = sanitizeJsonForStringColumn(rest) || "{}";
      const merged = JSON.parse(cleanedRest);
      if (htmlBody !== undefined && htmlBody !== null) {
        merged.body = typeof htmlBody === "string" ? sanitizeHtmlBody(htmlBody) : htmlBody;
      }
      scheduleFilters = JSON.stringify(merged);
    } else if (req.body.filters) {
      scheduleFilters = sanitizeJsonForStringColumn(req.body.filters);
    }

    await prisma.campaign.update({
      where: { id: campaign.id },
      data: {
        status: "Scheduled",
        scheduledAt: scheduledDate,
        scheduleStatus: "PENDING",
        scheduleFilters,
      },
    });

    res.json({ status: "scheduled", code: "CAMPAIGN_SCHEDULED", scheduledAt: scheduledDate.toISOString() }); // #550
  } catch (err) {
    console.error("[Marketing] Schedule campaign error:", err.message);
    res.status(500).json({ error: "Failed to schedule campaign." });
  }
});

// POST /campaigns/:id/pause — cancel schedule
//
// Closes #412 (paired with /schedule): clear DB-backed schedule columns.
// Old code mutated global._campaignSchedules[campaign.id] which was a
// silent no-op when the process had restarted since the schedule was set.
router.post("/campaigns/:id/pause", verifyToken, async (req, res) => {
  try {
    const campaign = await prisma.campaign.findFirst({
      where: { id: parseInt(req.params.id), tenantId: req.user.tenantId },
    });
    if (!campaign) return res.status(404).json({ error: "Campaign not found" });

    await prisma.campaign.update({
      where: { id: campaign.id },
      data: {
        status: "Draft",
        scheduleStatus: "CANCELLED",
        // Keep scheduledAt for audit; the PENDING→CANCELLED transition is
        // what makes the cron skip the row.
      },
    });

    res.json({ status: "paused", code: "CAMPAIGN_PAUSED" }); // #550
  } catch (err) {
    console.error("[Marketing] Pause campaign error:", err.message);
    res.status(500).json({ error: "Failed to pause campaign." });
  }
});

// ── POST /campaigns/run ────────────────────────────────────────────
// G-12: Manual trigger for the campaign cron engine. Mirrors
// POST /api/billing/recurring/run + /api/forecasting/snapshot/run.
// Drives cron/campaignEngine logic but scoped to the requesting
// tenant only (the cron runs across all tenants every minute).
//
// Closes #412: schedule metadata is now read from DB columns
// (Campaign.scheduledAt + Campaign.scheduleStatus + Campaign.scheduleFilters)
// instead of the in-memory global._campaignSchedules map. The
// processed/dispatched/skipped/errors envelope is unchanged so the G-12
// e2e spec's contract still holds.
//
// Returns { success, tenantId, processed, dispatched, skipped, errors }.
//   processed   — count of Scheduled rows we walked (tenant-scoped)
//   dispatched  — count we actually sent (status flipped to Completed)
//   skipped     — count whose scheduledAt is still in the future
//   errors      — per-row failures, mirrors engine's try/catch shape
router.post(
  "/campaigns/run",
  verifyToken,
  roleOrWellnessPermissionForSharedRoute(["ADMIN"], [{ module: "marketing", action: "write" }]),
  async (req, res) => {
  try {
    const tenantId = req.user.tenantId;
    const now = new Date();

    // Mirror cron engine query but scoped to req.user.tenantId. Walks
    // any Campaign row with status='Scheduled' so the spec's
    // future-window assertion ("skipped >= 1") still observes
    // future-dated rows. The cron-side processDueCampaigns fast-path
    // (scheduleStatus='PENDING' AND scheduledAt<=now) is the optimisation;
    // /run prioritises matching the spec's expectations.
    const scheduled = await prisma.campaign.findMany({
      where: { tenantId, status: "Scheduled" },
    });

    let dispatched = 0;
    let skipped = 0;
    const errors = [];

    for (const campaign of scheduled) {
      // Future-window skip: if scheduledAt is in the future, leave the
      // row alone for the cron to pick up later.
      if (campaign.scheduledAt && campaign.scheduledAt > now) {
        skipped++;
        continue;
      }
      // Already-dispatched guard: a row could be 'Scheduled' but its
      // scheduleStatus already moved to 'SENT' in a prior tick (stale
      // status flip). Don't re-send.
      if (campaign.scheduleStatus === "SENT" || campaign.scheduleStatus === "CANCELLED") {
        skipped++;
        continue;
      }

      try {
        if (campaign.scheduleFilters) {
          try {
            campaign._audienceFilter = JSON.parse(campaign.scheduleFilters);
          } catch (parseErr) {
            console.error(
              `[marketing/campaigns/run] Could not parse scheduleFilters for campaign ${campaign.id}:`,
              parseErr.message,
            );
          }
        }
        campaign._userId = req.user.userId;
        await sendCampaign(campaign, req.io);
        dispatched++;

        // Mark schedule terminal so subsequent /run calls skip via the
        // SENT guard above (sendCampaign also flipped status='Completed',
        // which the where-clause already excludes — this is belt-and-braces).
        await prisma.campaign.update({
          where: { id: campaign.id },
          data: { scheduleStatus: "SENT" },
        }).catch(() => { /* best-effort */ });
      } catch (sendErr) {
        errors.push({ id: campaign.id, error: sendErr.message });
        // Mirror engine's failure path: flip back to Draft for retry,
        // clear scheduleStatus so the cron's PENDING filter ignores it
        // until the operator re-schedules.
        await prisma.campaign.update({
          where: { id: campaign.id },
          data: { status: "Draft", scheduleStatus: null },
        }).catch(() => { /* best-effort */ });
      }
    }

    res.json({
      success: true,
      tenantId,
      processed: scheduled.length,
      dispatched,
      skipped,
      errors,
    });
  } catch (err) {
    console.error("[marketing/campaigns/run]", err);
    res.status(500).json({ error: "Failed to run campaign engine", detail: err.message });
  }
  },
);

// ── Public Form Submit (preserved from original) ──────────────────
// NOTE: This endpoint is unauthenticated — leads default to Default Org (tenantId=1).
// Multi-tenant routing for embedded forms can be added later via formId -> tenant lookup.
router.post("/submit", async (req, res) => {
  try {
    const { formId, name, full_name, email, company_name } = req.body;

    // Parse dynamic payload mapping
    const contactEmail = email || `${Date.now()}@anonymous.com`;
    const contactName = name || full_name || "Web Lead";
    const contactCompany = company_name || "Inbound Traffic";

    // AI Predictive Lead Scoring (Simulated heuristic algorithm)
    let score = 30; // Base score
    if (contactCompany.toLowerCase().includes("inc") || contactCompany.toLowerCase().includes("llc")) score += 25;
    if (contactEmail.endsWith(".edu") || contactEmail.endsWith(".gov")) score += 35;
    if (contactName.split(" ").length > 1) score += 10;

    console.log(`[FormIngestion] Received lead from form ${formId}:`, req.body, `| Assigned AI Score: ${score}`);

    // Contact's unique key is compound (email + tenantId), not email alone.
    // Using `where: { email }` on upsert raises PrismaClientValidationError
    // since v3.1 made tenants multi-hosted. Use the compound key helper.
    const FORM_TENANT_ID = 1; // default org for inbound public form submissions

    // PRD §6.4: stamp lead-side SLA timer at form-ingest time. Tier is
    // detected from the form text (name + company); falls back to medium
    // (30 min) when no service keyword matches.
    let firstResponseDueAt = null;
    try {
      const slaMeta = await computeFirstResponseDueAt({
        tenantId: FORM_TENANT_ID,
        text: `${contactName} ${contactCompany}`,
      });
      firstResponseDueAt = slaMeta.dueAt;
    } catch (slaErr) {
      console.error("[FormIngestion] lead SLA compute failed:", slaErr.message);
    }

    let contact = await prisma.contact.findFirst({
      where: { email: contactEmail, tenantId: FORM_TENANT_ID, deletedAt: null },
    });
    let createdNewContact = false;
    if (contact) {
      contact = await prisma.contact.update({
        where: { id: contact.id },
        data: { source: "Embedded Web Form" },
      });
    } else {
      contact = await prisma.contact.create({
        data: {
          name: contactName,
          email: contactEmail,
          company: contactCompany,
          status: "Lead",
          source: "Embedded Web Form",
          aiScore: score,
          firstResponseDueAt,
          tenantId: FORM_TENANT_ID,
        },
      });
      createdNewContact = true;
    }

    // This legacy embedded form defaults to tenant 1. Keep its existing
    // behaviour intact, but only feed a new lead into Generic campaigns when
    // that tenant is actually Generic CRM.
    if (createdNewContact) {
      const tenant = await prisma.tenant.findUnique({
        where: { id: FORM_TENANT_ID },
        select: { vertical: true },
      });
      if (tenant?.vertical === "generic") {
        try {
          await require("../lib/eventBus").emitEvent(
            "contact.created",
            { contactId: contact.id, userId: null },
            FORM_TENANT_ID,
            req.io,
          );
        } catch (eventError) {
          console.error("[marketing/submit] Generic contact.created event failed:", eventError.message);
        }
      }
    }

    const deal = await prisma.deal.create({
      data: {
        title: `Inbound: ${contactCompany}`,
        amount: 0,
        stage: "lead",
        contactId: contact.id,
        tenantId: contact.tenantId || 1,
      }
    });

    // Broadcast to real-time clients!
    if (req.io) {
      req.io.emit('deal_updated', deal);
    }

    res.status(201).json({ success: true, message: "Submission captured successfully in CRM Pipeline." });
  } catch (err) {
    console.error("[FormIngestion Error]:", err);
    res.status(500).json({ error: "Failed to process form submission." });
  }
});

module.exports = router;
// Re-attach the named exports AFTER `module.exports = router` so the route
// loader keeps getting the Express router as default, while unit tests can
// reach helpers via `require('routes/marketing').<name>`. Express routers
// are callable functions so attaching properties is safe.
module.exports.sendCampaign = sendCampaign;
// #598 — exposed for unit tests so the wellness audience-filter contract
// can be pinned without standing up a full Express + Prisma stack.
module.exports.__buildContactWhere = buildContactWhere;
// #932 — exposed so sendCampaign's internal call site goes through the
// `module.exports.enrollRecipientsInSequence(...)` indirection (the CJS
// self-mocking seam), letting vitest spy on the helper to assert
// fan-out invocations without standing up a Prisma client.
module.exports.enrollRecipientsInSequence = enrollRecipientsInSequence;
