// Tenant-aware transactional email sender (SendGrid). Shared by features that
// need to email a customer; selects the provider for the persisted tenant
// vertical and keeps tenant credentials isolated by tenant ID.
//
// Returns { sent: boolean, reason?: string } and NEVER throws — callers treat
// email as best-effort. When SENDGRID_API_KEY is unset it logs + returns
// { sent: false, reason: "no_api_key" } so dev/CI exercise the surrounding
// logic without real delivery.

const { resolveSendGridConfig } = require("../services/travelSendGrid");
const wellnessSendGrid = require("../services/wellnessSendGrid");
const prisma = require("./prisma");

function recipientList(value) {
  const values = Array.isArray(value) ? value : String(value || "").split(",");
  const recipients = values
    .map((email) => String(email || "").trim())
    .filter(Boolean)
    .map((email) => ({ email }));
  return recipients.length ? recipients : undefined;
}

async function sendEmail({ tenantId = null, to, cc = [], bcc = [], subject, text, html, attachments = [], fromName = null, includeTenantLogo = false, useBackendProvider = false }) {
  if (!to || !subject) {
    return { sent: false, reason: "missing_to_or_subject" };
  }
  let provider;
  let tenant = null;
  try {
    if (useBackendProvider) {
      provider = await resolveSendGridConfig(null);
    } else if (tenantId) {
      tenant = await prisma.tenant.findUnique({
        where: { id: tenantId },
        select: { name: true, vertical: true, logoUrl: true, ownerEmail: true },
      });
      if (!tenant) {
        return { sent: false, reason: "tenant_sendgrid_config_invalid", source: "tenant" };
      }
      const vertical = String(tenant.vertical || "").toLowerCase();
      if (vertical === "wellness") {
        provider = await wellnessSendGrid.resolveSendGridConfig(tenantId);
      } else if (["generic", "travel"].includes(vertical)) {
        provider = await resolveSendGridConfig(tenantId);
      } else {
        provider = await wellnessSendGrid.resolveSendGridConfig(null);
      }
    } else {
      provider = await resolveSendGridConfig(null);
    }
  } catch (error) {
    console.error(`[Email] Tenant SendGrid configuration failed for tenant ${tenantId}:`, error.message);
    return { sent: false, reason: "tenant_sendgrid_config_invalid", source: "tenant" };
  }
  const key = provider.apiKey;
  if (!key) {
    console.log(`[Email] SendGrid not configured — email to ${to} ("${subject}") logged, not sent`);
    return { sent: false, reason: "no_api_key", source: provider.source };
  }
  const personalization = { to: [{ email: to }] };
  const ccRecipients = recipientList(cc);
  const bccRecipients = recipientList(bcc);
  if (ccRecipients) personalization.cc = ccRecipients;
  if (bccRecipients) personalization.bcc = bccRecipients;
  let configuredSenderName = tenant?.vertical === "wellness" && provider.source === "tenant"
    ? String(provider.fromName || "").trim()
    : String(fromName || provider.fromName || "").trim();
  if (!configuredSenderName && tenant?.vertical === "generic") configuredSenderName = String(tenant.name || "").trim();
  const senderName = configuredSenderName;
  let brandedHtml = html || (text || subject).replace(/\n/g, "<br>");
  if (includeTenantLogo && tenant?.vertical === "generic") {
    let effectiveLogo = null;
    try {
      effectiveLogo = (await require('./brandResolver').resolveEffectiveBrand(tenantId, null))?.logoUrl || null;
    } catch (error) {
      console.error('[Email] Effective brand lookup failed:', error.message);
    }
    const rawLogo = String(effectiveLogo || tenant.logoUrl || "").trim();
    const publicBase = String(process.env.PUBLIC_BASE_URL || process.env.FRONTEND_URL || "https://crm.globusdemos.com").replace(/\/+$/, "");
    const safeBase = /^https:\/\/[^/]+$/i.test(publicBase) ? publicBase : "https://crm.globusdemos.com";
    const logoUrl = /^https:\/\//i.test(rawLogo) ? rawLogo : /^\/(?!\/)/.test(rawLogo) ? `${safeBase}${rawLogo.replace(/^\/uploads\//, "/api/uploads/")}` : `${safeBase}/globussoft-logo-pdf.png`;
    const escapedName = String(tenant.name || "GlobusCRM").replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]);
    const escapedLogo = logoUrl.replace(/[&"<>]/g, (char) => ({ "&": "&amp;", '"': "&quot;", "<": "&lt;", ">": "&gt;" })[char]);
    const brandHeader = `<div style="text-align:center;padding:20px;border-bottom:1px solid #e8eaf0">${escapedLogo ? `<img src="${escapedLogo}" alt="${escapedName} logo" style="max-width:190px;max-height:64px">` : `<strong>${escapedName}</strong>`}</div>`;
    brandedHtml = /<body\b[^>]*>/i.test(brandedHtml)
      ? brandedHtml.replace(/<body\b[^>]*>/i, (openingTag) => `${openingTag}${brandHeader}`)
      : `${brandHeader}${brandedHtml}`;
  }
  const payload = {
    personalizations: [personalization],
    from: {
      email: provider.fromEmail,
      ...(senderName ? { name: senderName } : {}),
    },
    subject,
    content: [
      { type: "text/plain", value: text || subject },
      { type: "text/html", value: brandedHtml },
    ],
  };
  if (Array.isArray(attachments) && attachments.length) {
    payload.attachments = attachments
      .filter((attachment) => attachment && attachment.filename && attachment.content)
      .map((attachment) => ({
        content: attachment.content,
        filename: attachment.filename,
        type: attachment.type || "application/octet-stream",
        disposition: "attachment",
      }));
  }
  try {
    const resp = await fetch("https://api.sendgrid.com/v3/mail/send", {
      method: "POST",
      headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    if (resp.ok) {
      console.log(`[Email] Sent to ${to}: "${subject}"`);
      return { sent: true, from: provider.fromEmail, fromName: senderName || null, source: provider.source };
    }
    const t = await resp.text();
    console.error(`[Email] SendGrid error ${resp.status}: ${t}`);
    const details = resp.status === 401
      ? "SendGrid authentication failed. The API key is invalid, expired, or revoked."
      : resp.status === 402
        ? "SendGrid billing or subscription is inactive."
        : resp.status === 403
          ? "SendGrid denied this request. Check API-key permissions."
          : resp.status === 429
            ? "SendGrid sending quota has been exceeded."
            : `SendGrid could not send the email (HTTP ${resp.status}).`;
    return { sent: false, reason: `sendgrid_${resp.status}`, message: details, code: `SENDGRID_${resp.status}`, source: provider.source };
  } catch (err) {
    console.error("[Email] send failed:", err.message);
    return { sent: false, reason: err.message, source: provider.source };
  }
}

module.exports = { sendEmail };
