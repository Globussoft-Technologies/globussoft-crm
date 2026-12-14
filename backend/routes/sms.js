const express = require("express");
const router = express.Router();
const prisma = require("../lib/prisma");
const { verifyToken, verifyRole } = require("../middleware/auth");
const { roleOrWellnessPermissionForSharedRoute } = require("../middleware/wellnessPermissionGate");
const { smsSendLimiter, webhookLimiter } = require("../middleware/apiRateLimiters");
const { normalizePhone, substituteVars, sendSms, resolveProviderConfig } = require("../services/smsProvider");
const {
  encryptCredential,
  looksLikeMaskedSentinel,
  maskConfigRow,
} = require("../lib/credentialMasking");
const { writeAudit } = require("../lib/audit");

// #651 — fields on SmsConfig that hold third-party credentials. The GET
// /config endpoint masks these to `{ configured, last4 }`; PUT /config
// only accepts FULL fresh values for these fields (masked sentinels are
// stripped before reaching prisma).
const SMS_SECRET_FIELDS = ["apiKey", "authToken"];

function isGenericCrmRequest(req) {
  return (req.user?.vertical || "generic") === "generic";
}

function trimGenericProviderValue(req, value) {
  if (!isGenericCrmRequest(req) || typeof value !== "string") return value;
  return value.trim();
}

function isIndiaOnlySmsProvider(provider) {
  return provider === "msg91" || provider === "fast2sms";
}

function isIndianSmsRecipient(phone) {
  return /^91\d{10}$/.test(phone);
}

function genericContactSmsError(provider, providerError) {
  const detail = String(providerError || "");
  if (provider === "twilio" && /21608|unverified/i.test(detail)) {
    return "Twilio trial accounts can send SMS only to verified recipient numbers. Verify this number in Twilio or upgrade the Twilio account.";
  }
  if (provider === "twilio" && /20003|authenticate|authentication/i.test(detail)) {
    return "Twilio rejected the configured Account SID or Auth Token. Rotate both credentials in Configure SMS and try again.";
  }
  if (provider === "twilio" && /21211|invalid.*phone|not a valid phone/i.test(detail)) {
    return "Twilio rejected the recipient phone number. Save it with the full country code and try again.";
  }
  return detail || "The SMS provider could not send this message. Check the provider configuration and try again.";
}

// ─── Send SMS ────────────────────────────────────────────────────────────────
router.post("/send", verifyToken, smsSendLimiter, async (req, res) => {
  try {
    const { to, body, contactId, templateId, sendContext } = req.body;

    if (!to || !body) {
      return res.status(400).json({ error: "to and body are required" });
    }

    // Prefer the tenant's active database configuration, but fall back to the
    // shared environment provider credentials when no usable DB credential is
    // configured. This keeps direct sends consistent with /drain and the
    // other SMS dispatch paths.
    const storedConfig = await prisma.smsConfig.findFirst({ where: { isActive: true, tenantId: req.user.tenantId } });
    const { decryptCredential: _decrypt } = require("../lib/credentialMasking");
    const config = storedConfig?.apiKey
      ? {
          ...storedConfig,
          apiKey: _decrypt(storedConfig.apiKey),
          authToken: _decrypt(storedConfig.authToken || ""),
        }
      : await resolveProviderConfig(prisma, req.user.tenantId);
    if (!config) {
      return res.status(400).json({ error: "No active SMS provider configured" });
    }

    const normalizedTo = normalizePhone(to);

    // Deliberately limited to the manual Generic CRM contact-profile action.
    // MSG91 and Fast2SMS are India-only in smsProvider. Without this guard,
    // Fast2SMS would take the last 10 digits of an international number and
    // could address the wrong Indian phone. All automated paths are unchanged.
    if (
      isGenericCrmRequest(req) &&
      sendContext === "generic-contact-profile" &&
      isIndiaOnlySmsProvider(config.provider) &&
      !isIndianSmsRecipient(normalizedTo)
    ) {
      return res.status(400).json({
        error: "The configured SMS provider supports Indian numbers only. Use an Indian number with country code +91, or configure Twilio for international SMS.",
        code: "SMS_PROVIDER_COUNTRY_UNSUPPORTED",
      });
    }

    // If template specified, substitute variables
    let messageBody = body;
    let templateRecord = null;
    if (templateId) {
      templateRecord = await prisma.smsTemplate.findFirst({ where: { id: templateId, tenantId: req.user.tenantId } });
    }
    if (templateRecord && contactId) {
      const contact = await prisma.contact.findFirst({ where: { id: contactId, tenantId: req.user.tenantId } });
      if (contact) messageBody = substituteVars(templateRecord.body, contact);
    }

    // Create message record
    const message = await prisma.smsMessage.create({
      data: {
        to: normalizedTo,
        from: config.senderId || "",
        body: messageBody,
        direction: "OUTBOUND",
        status: "QUEUED",
        provider: config.provider,
        dltTemplateId: templateRecord?.dltTemplateId || null,
        contactId: contactId || null,
        userId: req.user.userId,
        tenantId: req.user.tenantId,
      },
    });

    // Send via provider
    // #651 — decrypt on-read in case at-rest encryption is enabled.
    // decryptCredential() is a no-op for legacy plaintext rows.
    const result = await sendSms({
      to: normalizedTo,
      body: messageBody,
      provider: config.provider,
      apiKey: config.apiKey,
      senderId: config.senderId,
      authToken: config.authToken,
      dltTemplateId: templateRecord?.dltTemplateId || undefined,
    });

    // Update message status
    await prisma.smsMessage.update({
      where: { id: message.id },
      data: {
        status: result.success ? "SENT" : "FAILED",
        providerMsgId: result.providerMsgId || null,
        errorMessage: result.error || null,
      },
    });

    // Emit socket event
    if (req.io) {
      req.io.emit("sms:sent", { messageId: message.id, to: normalizedTo, status: result.success ? "SENT" : "FAILED" });
    }

    if (result.success) {
      res.json({ success: true, messageId: message.id, providerMsgId: result.providerMsgId });
    } else if (isGenericCrmRequest(req) && sendContext === "generic-contact-profile") {
      res.status(502).json({
        success: false,
        messageId: message.id,
        error: genericContactSmsError(config.provider, result.error),
        code: "SMS_PROVIDER_SEND_FAILED",
      });
    } else {
      res.status(500).json({ success: false, messageId: message.id, error: result.error });
    }
  } catch (err) {
    console.error("SMS send error:", err);
    res.status(500).json({ error: "Failed to send SMS" });
  }
});

// ─── Send Bulk SMS (multi-recipient envelope) ────────────────────────────────
// Closes #516. Mirrors the /api/communications/send-email envelope from
// v3.4.12 #435 so frontend Blast composers (Channels.jsx, Marketing.jsx)
// can stop fan-out N HTTP round-trips and post once with `to: [...]`.
//
// Request shapes:
//   { to: ["+91...", "+91..."], body: "..." }              — bulk
//   { to: "+91, +91, +91",      body: "..." }              — comma-separated
//   { to: "+91...",             body: "..." }              — back-compat single
//
// Response envelope (always 200 if at least one recipient was attempted):
//   {
//     success: true,
//     messageId: <first-row-id-for-back-compat>,
//     totalSent:   N,
//     totalFailed: M,
//     results:  [{ to, messageId, providerMsgId, status, error? }, ...],
//     failures: [{ to, reason }, ...]    // pre-flight invalid recipients
//   }
//
// Returns 400 with `error` when:
//   - `to` is missing or all entries fail pre-flight normalisation
//   - `body` is missing
//   - no active SMS provider configured for the tenant
function parseSmsRecipients(to) {
  if (!to) return [];
  if (Array.isArray(to)) return to.map(s => String(s || "").trim()).filter(Boolean);
  // Comma / whitespace / newline separated string
  return String(to).split(/[,\s\n]+/).map(s => s.trim()).filter(Boolean);
}

router.post("/send-bulk", verifyToken, smsSendLimiter, async (req, res) => {
  try {
    const { to, body, contactId, templateId } = req.body;

    if (!to) return res.status(400).json({ error: "to is required" });
    if (!body) return res.status(400).json({ error: "body is required" });

    const raw = parseSmsRecipients(to);
    if (raw.length === 0) {
      return res.status(400).json({ error: "No recipients parsed from 'to'" });
    }

    // Pre-flight: split deliverable vs invalid (E.164-ish length sanity check
    // on the normalized form — normalizePhone() returns digits-only, prepending
    // "91" for 10-digit Indian inputs; below 8 digits is implausible).
    const deliverable = [];
    const failures = [];
    for (const r of raw) {
      const normalized = normalizePhone(r);
      if (normalized && normalized.length >= 8 && normalized.length <= 15) {
        deliverable.push({ original: r, normalized });
      } else {
        failures.push({ to: r, reason: "invalid_recipient_phone" });
      }
    }
    if (deliverable.length === 0) {
      return res.status(400).json({
        error: "No valid recipient parsed from 'to'",
        failures,
      });
    }

    // One active provider per tenant — read once outside the loop.
    const config = await prisma.smsConfig.findFirst({
      where: { isActive: true, tenantId: req.user.tenantId },
    });
    if (!config) {
      return res.status(400).json({ error: "No active SMS provider configured" });
    }

    // Optional template substitution (used by the per-contact path; bulk
    // typically passes the body verbatim and substitutes per-recipient
    // client-side — the path is here for completeness so single-contact
    // /send-bulk calls behave identically to /send).
    let templateRecord = null;
    if (templateId) {
      templateRecord = await prisma.smsTemplate.findFirst({
        where: { id: templateId, tenantId: req.user.tenantId },
      });
    }
    let resolvedContact = null;
    if (templateRecord && contactId) {
      resolvedContact = await prisma.contact.findFirst({
        where: { id: contactId, tenantId: req.user.tenantId },
      });
    }

    const results = [];

    // Walk recipients in series. Provider rate limits are usually per-second;
    // sequential keeps us inside any sensible cap without coordination.
    for (const { original, normalized } of deliverable) {
      const messageBody = (templateRecord && resolvedContact)
        ? substituteVars(templateRecord.body, resolvedContact)
        : body;

      const message = await prisma.smsMessage.create({
        data: {
          to: normalized,
          from: config.senderId || "",
          body: messageBody,
          direction: "OUTBOUND",
          status: "QUEUED",
          provider: config.provider,
          dltTemplateId: templateRecord?.dltTemplateId || null,
          contactId: contactId || null,
          userId: req.user.userId,
          tenantId: req.user.tenantId,
        },
      });

      // #651 — decrypt on-read.
      const { decryptCredential: _decrypt2 } = require("../lib/credentialMasking");
      const sendResult = await sendSms({
        to: normalized,
        body: messageBody,
        provider: config.provider,
        apiKey: _decrypt2(config.apiKey),
        senderId: config.senderId,
        authToken: _decrypt2(config.authToken),
      });

      await prisma.smsMessage.update({
        where: { id: message.id },
        data: {
          status: sendResult.success ? "SENT" : "FAILED",
          providerMsgId: sendResult.providerMsgId || null,
          errorMessage: sendResult.error || null,
        },
      });

      if (req.io) {
        req.io.emit("sms:sent", {
          messageId: message.id,
          to: normalized,
          status: sendResult.success ? "SENT" : "FAILED",
        });
      }

      results.push({
        to: original,
        messageId: message.id,
        providerMsgId: sendResult.providerMsgId || null,
        status: sendResult.success ? "SENT" : "FAILED",
        ...(sendResult.success ? {} : { error: sendResult.error }),
      });
    }

    const totalSent = results.filter(r => r.status === "SENT").length;
    const totalFailed = results.length - totalSent + failures.length;

    res.status(200).json({
      success: true,
      messageId: results[0]?.messageId,
      totalSent,
      totalFailed,
      results,
      failures,
    });
  } catch (err) {
    console.error("SMS send-bulk error:", err);
    res.status(500).json({ error: "Failed to send bulk SMS" });
  }
});

// ─── SMS Stats (tenant-wide aggregate) ──────────────────────────────────────
//
// Communications polish — first /stats endpoint for the SMS route. Powers
// the Inbox / Channels header summary strip ("42 messages · 30 delivered ·
// 8 inbound · last sent 3h ago"). Without this, the frontend has to fire
// {list, count×status×4, count direction×2, max createdAt} — N+1
// round-trips for a single visual surface.
//
// Behaviour
// ─────────
//   - Tenant-scoped (where.tenantId = req.user.tenantId).
//   - Auth: mirrors GET /messages (verifyToken only — no role gate).
//   - ?from / ?to (ISO date bounds on createdAt) optional; invalid -> 400
//     INVALID_DATE (independent validation, no findMany call leaks out).
//   - Aggregates over prisma.smsMessage.findMany (select=tight to avoid
//     pulling SmsMessage.body LongText into memory):
//       total              — count of selected rows
//       byDirection        — { INBOUND, OUTBOUND } (zero-buckets included)
//       byStatus           — keyed by SmsMessage.status; empty buckets
//                            omitted (no QUEUED:0 noise)
//       deliveredCount     — count where status='DELIVERED'
//       failedCount        — count where status='FAILED'
//       inboundCount       — count where direction='INBOUND'
//       lastMessageAt      — max(createdAt) ISO; null if empty
//   - Read-only meta surface. NO audit row written (matches
//     document_templates /stats + travel /stats family posture across the
//     CRM polish wave).
//
// Schema notes (verified against prisma/schema.prisma:1454-1479)
//   - SmsMessage.status default 'QUEUED'; observed values: QUEUED, SENT,
//     DELIVERED, FAILED, RECEIVED (RECEIVED set on INBOUND webhook).
//   - SmsMessage.direction default 'OUTBOUND'; INBOUND | OUTBOUND.
//   - SmsMessage.body is @db.Text — DO NOT select it for an aggregate
//     surface; would pull every message body into memory.
//
// Express route ordering: literal-path /stats declared BEFORE downstream
// routes that might pattern-match (none today, but mirrors the canonical
// posture used by document_templates / travel_suppliers).
router.get("/stats", verifyToken, async (req, res) => {
  try {
    const where = { tenantId: req.user.tenantId };

    const fromRaw = req.query.from ? String(req.query.from) : null;
    const toRaw = req.query.to ? String(req.query.to) : null;
    if (fromRaw) {
      const d = new Date(fromRaw);
      if (Number.isNaN(d.getTime())) {
        return res.status(400).json({ error: "from must be a valid ISO date", code: "INVALID_DATE" });
      }
      where.createdAt = Object.assign(where.createdAt || {}, { gte: d });
    }
    if (toRaw) {
      const d = new Date(toRaw);
      if (Number.isNaN(d.getTime())) {
        return res.status(400).json({ error: "to must be a valid ISO date", code: "INVALID_DATE" });
      }
      where.createdAt = Object.assign(where.createdAt || {}, { lte: d });
    }

    // Tight select: never pull SmsMessage.body (LongText) into memory for
    // an aggregate surface.
    const rows = await prisma.smsMessage.findMany({
      where,
      select: { direction: true, status: true, createdAt: true },
    });

    // Pre-seed direction buckets so zero-counts appear (UI can render the
    // tile shape unconditionally).
    const byDirection = { INBOUND: 0, OUTBOUND: 0 };
    const byStatus = {};
    let deliveredCount = 0;
    let failedCount = 0;
    let inboundCount = 0;
    let lastMessageAt = null;

    for (const r of rows) {
      const dir = r.direction || "OUTBOUND";
      if (dir === "INBOUND") {
        byDirection.INBOUND += 1;
        inboundCount += 1;
      } else {
        byDirection.OUTBOUND += 1;
      }

      const st = r.status || "QUEUED";
      byStatus[st] = (byStatus[st] || 0) + 1;
      if (st === "DELIVERED") deliveredCount += 1;
      if (st === "FAILED") failedCount += 1;

      if (r.createdAt) {
        const ca = r.createdAt instanceof Date ? r.createdAt : new Date(r.createdAt);
        if (!Number.isNaN(ca.getTime())) {
          if (!lastMessageAt || ca > lastMessageAt) lastMessageAt = ca;
        }
      }
    }

    res.json({
      total: rows.length,
      byDirection,
      byStatus,
      deliveredCount,
      failedCount,
      inboundCount,
      lastMessageAt: lastMessageAt ? lastMessageAt.toISOString() : null,
    });
  } catch (err) {
    console.error("[SMS][stats]", err);
    res.status(500).json({ error: "Failed to compute SMS stats" });
  }
});

// ─── List SMS Messages ───────────────────────────────────────────────────────
// #254 / #269: OTP / verification SMSes must NOT be visible to staff. The
// initial fix redacted the digit group, but #269 confirmed the full exploit
// chain end-to-end: staff initiated an OTP from a second tab, watched it
// land in /inbox, and used it to log into the patient's portal as the
// patient. Stronger fix now: detect OTP messages by template and exclude
// them entirely from the staff inbox response. Redaction stays as a safety
// net for any new template phrasing that slips past the filter.
const OTP_BODY_RE =
  /(verification code|otp|passcode|one[-\s]?time\s+code|login\s+code)\s*(?:is|:)?\s*[:#]?\s*\d{3,8}/i;

function isOtpMessage(body) {
  return typeof body === "string" && OTP_BODY_RE.test(body);
}

function redactOtp(body) {
  if (typeof body !== "string") return body;
  return body.replace(
    /(verification code|otp|passcode|one[-\s]?time\s+code|login\s+code)\s*(?:is|:)?\s*[:#]?\s*\d{3,8}/gi,
    "$1 ****"
  );
}

router.get("/messages", verifyToken, async (req, res) => {
  try {
    const { direction, contactId, status, page = 1, limit = 25 } = req.query;
    const skip = (parseInt(page) - 1) * parseInt(limit);
    const take = parseInt(limit);

    const where = { tenantId: req.user.tenantId };
    if (direction) where.direction = direction;
    if (contactId) where.contactId = parseInt(contactId);
    if (status) where.status = status;

    // #269: pull a wider window than the page asks for so the OTP filter
    // below doesn't leave gaps in the page after exclusion. 3x the requested
    // limit (capped at 200) is enough headroom for the OTP density we see
    // in practice; if a tenant somehow exceeds it the page just gets
    // shorter, never wrong.
    const fetchTake = Math.min(take * 3, 200);
    const [rawRows, totalAll] = await Promise.all([
      prisma.smsMessage.findMany({
        where,
        orderBy: { createdAt: "desc" },
        skip,
        take: fetchTake,
        include: { contact: { select: { id: true, name: true, phone: true } } },
      }),
      prisma.smsMessage.count({ where }),
    ]);
    // #269: exclude OTP messages from the staff-visible inbox entirely.
    // Belt-and-braces: also redact() the body of anything that survives,
    // in case a future OTP template phrasing slips past the filter.
    const filtered = rawRows.filter((m) => !isOtpMessage(m.body));
    const rows = filtered.slice(0, take);
    const messages = rows.map((m) => ({ ...m, body: redactOtp(m.body) }));
    // Total reflects only what the staff CAN see (post-filter). The aggregate
    // count needs its own query since the filter is post-fetch; for an
    // approximate value we subtract the proportion filtered from totalAll.
    const filteredFraction = rawRows.length > 0 ? (rawRows.length - filtered.length) / rawRows.length : 0;
    const total = Math.max(0, Math.round(totalAll * (1 - filteredFraction)));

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
    console.error("SMS list error:", err);
    res.status(500).json({ error: "Failed to fetch messages" });
  }
});

// ─── List SMS Templates ─────────────────────────────────────────────────────
router.get("/templates", verifyToken, async (req, res) => {
  try {
    const templates = await prisma.smsTemplate.findMany({
      where: { tenantId: req.user.tenantId },
      orderBy: { createdAt: "desc" },
    });
    res.json(templates);
  } catch (err) {
    console.error("SMS templates list error:", err);
    res.status(500).json({ error: "Failed to fetch templates" });
  }
});

// ─── Create SMS Template ─────────────────────────────────────────────────────
router.post("/templates", verifyToken, async (req, res) => {
  try {
    const { name, body, category, dltTemplateId } = req.body;

    if (!name || !body) {
      return res.status(400).json({ error: "name and body are required" });
    }

    const template = await prisma.smsTemplate.create({
      data: {
        name,
        body,
        category: category || "TRANSACTIONAL",
        dltTemplateId: dltTemplateId || null,
        tenantId: req.user.tenantId,
      },
    });

    res.status(201).json(template);
  } catch (err) {
    console.error("SMS template create error:", err);
    res.status(500).json({ error: "Failed to create template" });
  }
});

// ─── Update SMS Template ─────────────────────────────────────────────────────
router.put("/templates/:id", verifyToken, async (req, res) => {
  try {
    const { id } = req.params;
    const { name, body, category, dltTemplateId } = req.body;

    const existing = await prisma.smsTemplate.findFirst({ where: { id: parseInt(id), tenantId: req.user.tenantId } });
    if (!existing) return res.status(404).json({ error: "Template not found" });

    const template = await prisma.smsTemplate.update({
      where: { id: existing.id },
      data: {
        ...(name !== undefined && { name }),
        ...(body !== undefined && { body }),
        ...(category !== undefined && { category }),
        ...(dltTemplateId !== undefined && { dltTemplateId }),
      },
    });

    res.json(template);
  } catch (err) {
    console.error("SMS template update error:", err);
    if (err.code === "P2025") return res.status(404).json({ error: "Template not found" });
    res.status(500).json({ error: "Failed to update template" });
  }
});

// ─── Delete SMS Template ─────────────────────────────────────────────────────
router.delete("/templates/:id", verifyToken, async (req, res) => {
  try {
    const { id } = req.params;
    const existing = await prisma.smsTemplate.findFirst({ where: { id: parseInt(id), tenantId: req.user.tenantId } });
    if (!existing) return res.status(404).json({ error: "Template not found" });
    await prisma.smsTemplate.delete({ where: { id: existing.id } });
    res.json({ success: true, message: "Template deleted" });
  } catch (err) {
    console.error("SMS template delete error:", err);
    if (err.code === "P2025") return res.status(404).json({ error: "Template not found" });
    res.status(500).json({ error: "Failed to delete template" });
  }
});

// ─── Get SMS Config (ADMIN only) ────────────────────────────────────────────
//
// #651 — credentials NEVER round-trip to the browser. Each secret field is
// projected to `{ configured: <bool>, last4: '****<tail>' | null }` so the
// admin UI can render a "API Key configured (****ab12) — last rotated
// <date>" panel + a Rotate button, without ever displaying the plaintext.
//
// `last4` is computed against the DECRYPTED value (lib/credentialMasking
// transparently decrypts when WELLNESS_FIELD_KEY is set), so encryption-at-
// rest is invisible to the UI contract.
router.get(
  "/config",
  verifyToken,
  roleOrWellnessPermissionForSharedRoute(["ADMIN"], [{ module: "settings", action: "manage" }]),
  async (req, res) => {
  try {
    const configs = await prisma.smsConfig.findMany({
      where: { tenantId: req.user.tenantId },
      orderBy: { createdAt: "desc" },
    });

    const masked = configs.map((c) => maskConfigRow(c, SMS_SECRET_FIELDS));
    res.json(masked);
  } catch (err) {
    console.error("SMS config get error:", err);
    res.status(500).json({ error: "Failed to fetch config" });
  }
});

// ─── Upsert SMS Config (ADMIN only) ─────────────────────────────────────────
//
// #651 — the FULL new credential must be supplied for any secret field that
// changes. Any value matching the masked-sentinel shape (≤8 chars +
// ending "****") is treated as "user did not retype this field" and
// SKIPPED entirely from the update payload — so the previously-stored
// credential is preserved. This means the rotation UI can safely include
// the GET-shaped fields in a Save payload; only fields the operator
// actually replaced will land in the DB.
//
// Every change to a secret field stamps `lastRotatedAt = now()` and emits
// a `ProviderConfig.ROTATE` audit row that captures WHICH fields were
// rotated (never the values themselves). The audit row is the load-bearing
// rotation-history record — frontends should read it for "rotated by
// alice@... on 2026-05-12" displays.
router.put(
  "/config/:provider",
  verifyToken,
  roleOrWellnessPermissionForSharedRoute(["ADMIN"], [{ module: "settings", action: "manage" }]),
  async (req, res) => {
  try {
    const { provider } = req.params;
    const { apiKey, authToken, senderId, dltEntityId, isActive, settings } = req.body;

    // #716 — MSG91 DLT-registered Sender IDs are STRICTLY 6 alphanumeric
    // characters; the carrier rejects anything else at send time. Pre-fix
    // the form was labelled "(6 chars)" but neither side enforced it, so
    // operators saved arbitrary-length strings and only discovered the
    // problem when MSG91 returned DLT failures on real sends. Allow
    // null/empty (config-not-set is legitimate during provisioning), but
    // reject anything set + wrong length. Twilio's `senderId` is a phone
    // number of variable length, so scope the rule to MSG91 only.
    if (provider === "msg91" && typeof senderId === "string" && senderId.length > 0) {
      if (!/^[A-Za-z0-9]{6}$/.test(senderId)) {
        return res.status(400).json({
          error: "senderId must be exactly 6 alphanumeric characters",
          code: "INVALID_SENDER_ID_LENGTH",
        });
      }
    }

    // Strip masked sentinels: the frontend always sends BACK the GET
    // shape ({configured,last4}) for non-rotated fields, so we must
    // ignore them — only a fresh plaintext credential constitutes a
    // rotation. The objects-vs-strings split is intentional: a real
    // credential is a string; the GET shape is an object.
    const rotatedFields = [];
    const cleanSecrets = {};
    for (const f of SMS_SECRET_FIELDS) {
      const v = req.body[f];
      if (v === undefined) continue;
      if (v === null || v === "") {
        // Explicit clear — operator removed the credential.
        cleanSecrets[f] = null;
        rotatedFields.push(f);
        continue;
      }
      if (typeof v === "object") continue; // GET shape echoed back — skip
      if (typeof v !== "string") continue; // ignore garbage
      if (looksLikeMaskedSentinel(v)) continue; // legacy masked sentinel
      cleanSecrets[f] = encryptCredential(trimGenericProviderValue(req, v));
      rotatedFields.push(f);
    }

    const stampRotation = rotatedFields.length > 0;

    const config = await prisma.smsConfig.upsert({
      where: { tenantId_provider: { tenantId: req.user.tenantId, provider } },
      create: {
        provider,
        apiKey: cleanSecrets.apiKey !== undefined ? cleanSecrets.apiKey : "",
        authToken: cleanSecrets.authToken !== undefined ? cleanSecrets.authToken : null,
        senderId: trimGenericProviderValue(req, senderId) || null,
        dltEntityId: dltEntityId || null,
        isActive: isActive !== undefined ? isActive : true,
        settings: settings || null,
        tenantId: req.user.tenantId,
        ...(stampRotation && { lastRotatedAt: new Date() }),
      },
      update: {
        ...cleanSecrets,
        ...(senderId !== undefined && { senderId: trimGenericProviderValue(req, senderId) }),
        ...(dltEntityId !== undefined && { dltEntityId }),
        ...(isActive !== undefined && { isActive }),
        ...(settings !== undefined && { settings }),
        ...(stampRotation && { lastRotatedAt: new Date() }),
      },
    });

    // If marking active, deactivate others in this tenant
    if (isActive) {
      await prisma.smsConfig.updateMany({
        where: { provider: { not: provider }, tenantId: req.user.tenantId },
        data: { isActive: false },
      });
    }

    if (stampRotation) {
      await writeAudit("ProviderConfig", "ROTATE", config.id, req.user.userId, req.user.tenantId, {
        provider: `sms:${provider}`,
        rotatedFields,
      });
    }

    res.json({
      success: true,
      config: maskConfigRow(config, SMS_SECRET_FIELDS),
    });
    // Keep the suppress-known-eslint-no-restricted-syntax annotation here so
    // the ESLint pre-commit doesn't trip on the unused apiKey/authToken
    // destructure now that the secrets go via the loop above.
    void apiKey; void authToken;
  } catch (err) {
    console.error("SMS config upsert error:", err);
    res.status(500).json({ error: "Failed to update config" });
  }
});

// ─── Drain QUEUED messages (ADMIN only) ─────────────────────────────────────
// Issue #182: messages queued by cron engines (orchestrator, appointment
// reminders, NPS) sat in QUEUED forever when no provider was configured.
// This endpoint:
//   1. resolves an SMS provider (DB SmsConfig → env-var fallback)
//   2. if no provider → marks every QUEUED row FAILED with a clear reason
//   3. otherwise sends each via the provider, updating SENT/FAILED inline
// Returns { queued, sent, failed, errors[] } — admins can call it from the
// Inbox UI as the manual escape hatch the issue asked for.
router.post("/drain", verifyToken, verifyRole(["ADMIN"]), async (req, res) => {
  try {
    const tenantId = req.user.tenantId;
    const queuedMsgs = await prisma.smsMessage.findMany({
      where: { tenantId, status: "QUEUED", direction: "OUTBOUND" },
      orderBy: { createdAt: "asc" },
    });

    if (queuedMsgs.length === 0) {
      return res.json({ queued: 0, sent: 0, failed: 0, errors: [] });
    }

    const cfg = await resolveProviderConfig(prisma, tenantId);

    // No provider configured: fail-fast every QUEUED row so they stop piling
    // up silently and the operator sees a clear errorMessage in the inbox.
    if (!cfg) {
      const reason = "No SMS provider configured for tenant";
      console.warn(`[sms/drain] tenant ${tenantId}: ${reason} — marking ${queuedMsgs.length} QUEUED messages FAILED`);
      await prisma.smsMessage.updateMany({
        where: { tenantId, status: "QUEUED", direction: "OUTBOUND" },
        data: { status: "FAILED", errorMessage: reason },
      });
      return res.json({
        queued: queuedMsgs.length,
        sent: 0,
        failed: queuedMsgs.length,
        errors: [reason],
      });
    }

    let sent = 0;
    let failed = 0;
    const errors = [];

    for (const m of queuedMsgs) {
      try {
        const result = await sendSms({
          to: m.to,
          body: m.body,
          provider: cfg.provider,
          apiKey: cfg.apiKey,
          senderId: cfg.senderId,
          authToken: cfg.authToken,
          dltTemplateId: m.dltTemplateId || undefined,
        });
        if (result.success) {
          await prisma.smsMessage.update({
            where: { id: m.id },
            data: {
              status: "SENT",
              provider: cfg.provider,
              providerMsgId: result.providerMsgId || null,
              errorMessage: null,
            },
          });
          sent++;
        } else {
          await prisma.smsMessage.update({
            where: { id: m.id },
            data: {
              status: "FAILED",
              provider: cfg.provider,
              errorMessage: result.error || "send failed",
            },
          });
          failed++;
          if (errors.length < 25) errors.push({ id: m.id, error: result.error || "send failed" });
        }
      } catch (e) {
        await prisma.smsMessage.update({
          where: { id: m.id },
          data: {
            status: "FAILED",
            provider: cfg.provider,
            errorMessage: e.message || "exception during send",
          },
        });
        failed++;
        if (errors.length < 25) errors.push({ id: m.id, error: e.message });
      }
    }

    res.json({
      queued: queuedMsgs.length,
      sent,
      failed,
      errors,
      providerSource: cfg.source,
      provider: cfg.provider,
    });
  } catch (err) {
    console.error("SMS drain error:", err);
    res.status(500).json({ error: "Failed to drain SMS queue", detail: err.message });
  }
});

// ─── Webhook (NO AUTH) — Delivery status + inbound SMS ──────────────────────
// Tenant inferred from existing message or matched contact, defaulting to 1.
router.post("/webhook/:provider", webhookLimiter, async (req, res) => {
  try {
    const { provider } = req.params;

    if (provider === "twilio") {
      const { MessageSid, MessageStatus, From, To, Body, SmsStatus } = req.body;
      const status = MessageStatus || SmsStatus;

      if (Body && From) {
        // Inbound message — match a contact globally; if multiple, pick first
        const contact = await prisma.contact.findFirst({ where: { phone: { contains: From.replace("+", "") } } });
        const tenantId = contact?.tenantId || 1;

        await prisma.smsMessage.create({
          data: {
            to: To ? To.replace("+", "") : "",
            from: From.replace("+", ""),
            body: Body,
            direction: "INBOUND",
            status: "RECEIVED",
            provider: "twilio",
            providerMsgId: MessageSid || null,
            contactId: contact?.id || null,
            tenantId,
          },
        });

        if (req.io) {
          req.io.emit("sms:received", { from: From, body: Body, contactId: contact?.id });
        }
      } else if (MessageSid && status) {
        const statusMap = {
          queued: "QUEUED",
          sent: "SENT",
          delivered: "DELIVERED",
          failed: "FAILED",
          undelivered: "FAILED",
        };

        await prisma.smsMessage.updateMany({
          where: { providerMsgId: MessageSid },
          data: { status: statusMap[status] || "SENT" },
        });
      }

      res.status(200).type("text/xml").send("<Response></Response>");
    } else if (provider === "msg91") {
      const data = req.body;

      if (data && data.request_id) {
        const statusMap = {
          1: "DELIVERED",
          2: "FAILED",
          9: "SENT",
          17: "FAILED",
          26: "SENT",
        };

        await prisma.smsMessage.updateMany({
          where: { providerMsgId: data.request_id },
          data: { status: statusMap[data.report_status] || "SENT" },
        });
      }

      res.json({ success: true });
    } else {
      res.status(400).json({ error: "Unknown provider" });
    }
  } catch (err) {
    console.error("SMS webhook error:", err);
    res.status(200).json({ received: true });
  }
});

module.exports = router;
