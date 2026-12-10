const express = require("express");
const { once } = require("node:events");
const XLSX = require("xlsx");

const multer = require("multer");

const prisma = require("../lib/prisma");

const { verifyToken } = require("../middleware/auth");

const { sendEmail } = require("../lib/emailSender");
const { evaluateAutoCampaignRules } = require("../lib/callifiedAutoCampaignRules");
const { getSetting, KEYS, getGenericCrmTimezone } = require("../lib/tenantSettings");
const s3Service = require("../services/s3Service");
const { sendGenericWebFormWhatsApp } = require("../lib/genericWebFormWhatsApp");
const { resolveProviderConfig, sendSms } = require("../services/smsProvider");
const { normalizeGenericCrmPhone, normalizeGenericCrmPhone: normalizeGenericPhone } = require("../lib/phoneFormatting");
const axios = require("axios");
const { DEFAULT_PERSONAL_DOMAINS, cleanDomains, validSyntax, validateEmail } = require("../lib/webFormEmailValidation");
const { sanitizeCustomCss } = require("../lib/webFormCustomCss");
const { createSelectionToken, selectionUrl } = require("../lib/genericPickupPlotSelection");
const { genericLeadNotificationCategory, ensureGenericLeadNotificationTemplates } = require("../lib/genericLeadEmailTemplates");
const { getFrontendUrlFromRequest } = require("../lib/requestOrigin");
const { notifyAdminsOfNewLead, notifyAdminsOfRepeatedWebFormSubmission } = require("../lib/leadNotifications");
const { getAvailableColumns: getLeadFieldConfigColumns } = require("./table_column_preferences");

const router = express.Router();

const MAX_UPLOAD_FILES = 5;
const MAX_UPLOAD_FILE_BYTES = 10 * 1024 * 1024;
const MAX_UPLOAD_TOTAL_BYTES = 20 * 1024 * 1024;

const ALLOWED_FILE_MIMES = new Set([
  "image/png",

  "image/jpeg",

  "image/jpg",

  "image/webp",

  "image/gif",

  "application/pdf",

  "text/plain",

  "text/csv",

  "application/msword",

  "application/vnd.openxmlformats-officedocument.wordprocessingml.document",

  "application/vnd.ms-excel",

  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
]);

const MIME_TO_EXT = {
  "image/png": ".png",
  "image/jpeg": ".jpg",
  "image/jpg": ".jpg",
  "image/webp": ".webp",
  "image/gif": ".gif",
  "application/pdf": ".pdf",
  "text/plain": ".txt",
  "text/csv": ".csv",
  "application/msword": ".doc",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document":
    ".docx",
  "application/vnd.ms-excel": ".xls",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": ".xlsx",
};

const upload = multer({
  // Keep files in bounded memory until CAPTCHA and field validation pass.
  // Disk storage here would let rejected public submissions leave files
  // behind before the route can verify the CAPTCHA token.
  storage: multer.memoryStorage(),
  limits: {
    fileSize: MAX_UPLOAD_FILE_BYTES,
    files: MAX_UPLOAD_FILES,
    fields: 100,
    parts: 105,
  },

  fileFilter: (_req, file, cb) => {
    if (ALLOWED_FILE_MIMES.has(String(file.mimetype || "").toLowerCase()))
      return cb(null, true);

    return cb(new Error("Unsupported attachment type"));
  },
});

function storedUploadFilename(file) {
  const ext = MIME_TO_EXT[String(file?.mimetype || "").toLowerCase()] || ".bin";
  const stamp = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
  return `${stamp}${ext}`;
}

function uploadContentDisposition(originalName) {
  const safeName = String(originalName || "attachment")
    .replace(/[^\w.-]/g, "_")
    .slice(0, 80) || "attachment";
  return `attachment; filename="${safeName}"`;
}

async function deleteStoredUpload(url) {
  const key = s3Service.extractKeyFromUrl(url);
  if (key) {
    await s3Service.deleteFile(key);
    return;
  }

  if (s3Service.isLocalUrl(url)) {
    await s3Service.deleteFile(url);
  }
}

function uploadAnyOrReject(req, res, next) {
  upload.any()(req, res, (error) => {
    if (!error) return next();
    const tooLarge = error.code === "LIMIT_FILE_SIZE"
      || error.code === "LIMIT_FILE_COUNT"
      || error.code === "LIMIT_PART_COUNT";
    return res.status(tooLarge ? 413 : 400).json({
      error: tooLarge
        ? "Upload limit exceeded (maximum 5 files, 10 MB each)."
        : (error.message || "Invalid attachment"),
      code: tooLarge ? "UPLOAD_LIMIT_EXCEEDED" : "INVALID_ATTACHMENT",
    });
  });
}

const logoUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 5 * 1024 * 1024 },
  fileFilter: (_req, file, cb) => {
    const mimeType = String(file.mimetype || "").toLowerCase();
    if (["image/png", "image/jpeg", "image/webp", "image/gif"].includes(mimeType)) {
      return cb(null, true);
    }
    return cb(new Error("Unsupported logo type. Allowed: PNG, JPG, WebP or GIF"));
  },
}).single("image");

function uploadLogoOrReject(req, res, next) {
  logoUpload(req, res, (error) => {
    if (!error) return next();
    if (error.code === "LIMIT_FILE_SIZE") {
      return res.status(400).json({ error: "Logo is too large (max 5 MB)", code: "INVALID_LOGO" });
    }
    return res.status(400).json({ error: error.message || "Invalid logo file", code: "INVALID_LOGO" });
  });
}

const FIELD_TYPES = new Set([
  "text",
  "email",
  "tel",
  "textarea",
  "number",
  "dropdown",
  "radio",
  "date",
  "url",
  "checkbox",
  "multiselect",
  "file",
]);

const CHOICE_TYPES = new Set(["dropdown", "radio", "multiselect"]);
const GENERIC_LOCKED_CONTACT_FIELD_TYPES = {
  name: "text",
  email: "email",
  phone: "tel",
};

const FILE_FORMATS = new Set([
  "CSV",
  "XLSX",
  "JPG",
  "JPEG",
  "PNG",
  "PDF",
  "DOCX",
  "PPTX",
  "TXT",
  "WEBP",
]);

const DEFAULT_FILE_FORMATS = [
  "CSV",
  "XLSX",
  "JPG",
  "JPEG",
  "PNG",
  "PDF",
  "DOCX",
  "PPTX",
];

const CONTACT_FIELDS = new Set([
  "name",
  "firstName",
  "lastName",
  "email",
  "phone",
  "whatsappPhone",
  "company",
  "title",
  "source",
  "medium",
  "status",
  "aiScore",
  "assignedToId",
  "assignedTo",
  "industry",
  "companySize",
  "website",
  "linkedin",
  "note",
  "tags",
  "stateCode",
  "billingStateCode",
  "gst",
  "birthDate",
  "anniversary",
  "firstTouchSource",
  "lastTouchSource",
  "subBrand",
  "treatmentOfInterest",
]);

// Attribution values captured by the embed are kept under tracking metadata
// for persistence. Generic CRM webhooks should also expose the provider
// identifiers directly so a selected webhook field can be delivered.
const GENERIC_WEBHOOK_TRACKING_FIELDS = [
  "gclid",
  "gbraid",
  "wbraid",
  "fbclid",
  "fbc",
  "fbp",
  "gad_source",
  "gad_campaignid",
  "campaign_id",
  "adset_id",
  "ad_id",
  "campaign_name",
  "adset_name",
  "ad_name",
  "site_source_name",
];

/**
 * Build the event payload consumed by Generic CRM contact workflows.
 *
 * Public form submissions used to emit only `{ contactId, userId }`. That was
 * enough for an unconditional workflow, but every condition on a submitted
 * field (including the form name) evaluated against `undefined`. It also meant
 * a webhook tested successfully from the builder while the real submission
 * sent none of the selected lead fields.
 *
 * Keep this allow-listed to Contact/form fields: a Prisma Contact row contains
 * internal fields that must never be copied wholesale to an outbound webhook.
 */
function genericWebFormWorkflowPayload({ contact, form, submission, payload, customFieldValues, trackingMetadata }) {
  const contactFields = {};
  for (const field of CONTACT_FIELDS) {
    if (field === "tags") {
      if (!contact?.tagsJson) continue;
      try {
        const tags = JSON.parse(contact.tagsJson);
        if (Array.isArray(tags)) contactFields.tags = tags;
      } catch (_error) {
        contactFields.tags = String(contact.tagsJson).split(",").map((tag) => tag.trim()).filter(Boolean);
      }
      continue;
    }
    if (contact?.[field] !== undefined) contactFields[field] = contact[field];
  }

  const webhookTrackingFields = Object.fromEntries(
    GENERIC_WEBHOOK_TRACKING_FIELDS
      .filter((key) => trackingMetadata?.[key] != null && String(trackingMetadata[key]) !== "")
      .map((key) => [key, trackingMetadata[key]]),
  );

  const workflowFields = {
    ...contactFields,
    ...webhookTrackingFields,
    ...(payload || {}),
    ...(customFieldValues || {}),
  };
  if (workflowFields.phone) {
    const phoneDigits = String(workflowFields.phone).replace(/\D/g, "");
    const normalizedPhone = normalizeGenericCrmPhone(
      workflowFields.phone,
      phoneDigits.length === 10 ? "91" : "",
    );
    workflowFields.phone = normalizedPhone && !String(normalizedPhone).startsWith("+")
      ? `+${normalizedPhone}`
      : normalizedPhone;
  }

  return {
    ...workflowFields,
    contactId: contact.id,
    webForm: form.name,
    webFormId: form.id,
    submissionId: submission.id,
    userId: null,
    tenantId: form.tenantId,
  };
}

// Add-field picker fallback customs ("custom" rows) mapped to the Contact
// column holding the same data. Keeps form submissions from being silently
// dropped when no matching Lead-Field definition exists.
const LEAD_CUSTOM_TO_CONTACT = {
  industry: "industry",
  jobRoles: "title",
  organization: "company",
  numberOfEmployees: "companySize",
  // Medium writes to Contact.medium — NEVER to Contact.source. Source and
  // Medium are two separate fields (e.g. Source=Website, Medium=Google).
  medium: "medium",
};
const FORM_SCOPES = new Set(["generic", "travel"]);

function supportsAdvancedWebFormFeatures(scope) {
  return scope === "generic" || scope === "travel";
}

function notificationValue(value) {
  if (Array.isArray(value)) return value.map((item) => textOr(item)).filter(Boolean).join(", ");
  if (value == null) return "";
  if (typeof value === "object") return JSON.stringify(value);
  return String(value);
}

function renderContactNotification(template, contact, form) {
  const values = {
    name: contact?.name || "",
    email: contact?.email || "",
    phone: contact?.phone || "",
    company: contact?.company || "",
    form: form?.name || "",
  };
  return String(template || "Thank you for contacting us through {{form}}. Our team will be in touch shortly.")
    .replace(/\{\{\s*(name|email|phone|company|form)\s*\}\}/g, (_, key) => values[key]);
}

function renderWebFormTemplate(template, contact, form, selectionLink, html = false) {
  const values = {
    name: contact?.name || "",
    email: contact?.email || "",
    phone: contact?.phone || "",
    company: contact?.company || "",
    form: form?.name || "",
    selectionlink: selectionLink || "",
  };
  const escapeHtml = (value) => String(value).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
  return String(template || "").replace(/\{\{\s*(name|email|phone|company|form|selectionLink)\s*\}\}/gi, (_, key) => {
    const value = values[key.toLowerCase()] || "";
    return html ? escapeHtml(value) : value;
  });
}

async function sendContactNotifications({ form, settings, contact, submissionId, isNewContact, request }) {
  // Contact acknowledgement controls belong to Generic CRM. Travel forms have
  // their own submission workflows and provider configuration, so never let a
  // shared settings payload trigger Generic notifications for that scope.
  if (form.scope !== "generic") return {};
  // Create editable Email/SMS defaults on first Generic form notification even
  // if an operator has not yet opened Marketing > Templates.
  await ensureGenericLeadNotificationTemplates(prisma, form.tenantId);
  const channels = Array.isArray(settings.contactNotificationChannels)
    ? settings.contactNotificationChannels
    : ["whatsapp"];
  const body = renderContactNotification(settings.contactNotificationMessage, contact, form);
  const selectionLink = selectionUrl({
    baseUrl: getFrontendUrlFromRequest(request),
    token: createSelectionToken({ tenantId: form.tenantId, contactId: contact.id, submissionId }),
  });
  const selectionMessage = `${body}\n\nChoose your pickup location and interested plot here:\n${selectionLink}`;
  const result = {};

  if (channels.includes("email")) {
    if (!contact?.email) {
      result.email = { sent: false, code: "LEAD_EMAIL_MISSING" };
    } else {
      try {
        const emailTemplateId = Number(settings.contactNotificationTemplates?.emailTemplateId);
        const emailTemplate = emailTemplateId > 0
          ? await prisma.emailTemplate.findFirst({ where: { id: emailTemplateId, tenantId: form.tenantId, channel: "EMAIL" }, select: { subject: true, body: true } })
          : await prisma.emailTemplate.findFirst({ where: { tenantId: form.tenantId, channel: "EMAIL", category: genericLeadNotificationCategory(isNewContact) }, select: { subject: true, body: true } });
        let emailBody = selectionMessage;
        let emailHtml = null;
        if (emailTemplate?.body) {
          emailBody = renderWebFormTemplate(emailTemplate.body, contact, form, selectionLink);
          emailHtml = renderWebFormTemplate(emailTemplate.body, contact, form, selectionLink, true);
          if (!/\{\{\s*selectionLink\s*\}\}/i.test(emailTemplate.body)) {
            emailHtml += `<p>Choose your pickup location and interested plot here:<br><a href="${selectionLink.replace(/"/g, "&quot;")}">Choose pickup location and plot</a></p>`;
          }
          emailBody = emailBody.replace(/<\/?[^>]+>/g, " ").replace(/&nbsp;/gi, " ").replace(/&amp;/gi, "&").replace(/\s+/g, " ").trim();
          if (!emailBody.includes(selectionLink)) emailBody += `\n\nChoose your pickup location and interested plot here: ${selectionLink}`;
        }
        const sent = await sendEmail({
          tenantId: form.tenantId,
          to: contact.email,
          subject: emailTemplate?.subject ? renderContactNotification(emailTemplate.subject, contact, form) : `Thanks for contacting ${form.name}`,
          text: emailBody,
          ...(emailHtml ? { html: emailHtml } : {}),
        });
        result.email = sent?.sent
          ? { sent: true }
          : {
              sent: false,
              code: "EMAIL_SEND_FAILED",
              ...(sent?.reason ? { reason: sent.reason } : {}),
            };
      } catch (error) {
        console.error("[web_forms] contact email notification failed:", error.message);
        result.email = { sent: false, code: "EMAIL_SEND_FAILED" };
      }
    }
  }

  if (channels.includes("sms")) {
    if (!contact?.phone) {
      result.sms = { sent: false, code: "LEAD_PHONE_MISSING" };
    } else {
      try {
        const config = await resolveProviderConfig(prisma, form.tenantId);
        if (!config) {
          result.sms = { sent: false, code: "SMS_NOT_CONFIGURED" };
        } else {
          const smsTemplateId = Number(settings.contactNotificationTemplates?.smsTemplateId);
          const smsTemplate = smsTemplateId > 0
            ? await prisma.smsTemplate.findFirst({ where: { id: smsTemplateId, tenantId: form.tenantId }, select: { body: true, dltTemplateId: true } })
            : null;
          const genericSmsTemplate = !smsTemplate?.body
            ? await prisma.emailTemplate.findFirst({ where: { tenantId: form.tenantId, channel: "SMS", category: genericLeadNotificationCategory(isNewContact) }, select: { body: true } })
            : null;
          const activeSmsTemplate = smsTemplate?.body ? smsTemplate : genericSmsTemplate;
          let smsBody = activeSmsTemplate?.body
            ? renderWebFormTemplate(activeSmsTemplate.body, contact, form, selectionLink).replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim()
            : body;
          if (activeSmsTemplate?.body && !smsBody.includes(selectionLink)) {
            smsBody += ` Choose your pickup location and interested plot: ${selectionLink}`;
          }
          const sent = await sendSms({ ...config, ...(smsTemplate?.dltTemplateId ? { dltTemplateId: smsTemplate.dltTemplateId } : {}), to: contact.phone, body: smsBody });
          result.sms = sent?.success === false
            ? { sent: false, code: "SMS_SEND_FAILED", error: sent.error }
            : { sent: true, providerMsgId: sent?.providerMsgId };
        }
      } catch (error) {
        console.error("[web_forms] contact SMS notification failed:", error.message);
        result.sms = { sent: false, code: "SMS_SEND_FAILED" };
      }
    }
  }

  if (channels.includes("whatsapp") && form.scope === "generic") {
    try {
      result.whatsapp = await sendGenericWebFormWhatsApp({
        form,
        contact,
        submissionId,
        isNewContact,
        selectionLink,
        bulkTemplateId: Number(settings.contactNotificationTemplates?.whatsappTemplateId) || null,
      });
    } catch (error) {
      console.error("[web_forms] generic WhatsApp automation failed:", error.message);
      result.whatsapp = { sent: false, code: "WHATSAPP_SEND_FAILED" };
    }
  }

  return result;
}

function normalizeScope(raw) {
  const scope = textOr(raw, "generic").toLowerCase();

  return FORM_SCOPES.has(scope) ? scope : null;
}

function requestedScope(req, raw) {
  const scope = normalizeScope(raw ?? req.query?.scope);

  if (!scope) {
    const error = new Error("Invalid form scope");
    error.statusCode = 400;
    error.code = "INVALID_FORM_SCOPE";
    throw error;
  }

  if (req.user?.vertical === "travel" && scope !== "travel") {
    const error = new Error("Travel users may only access Travel forms");
    error.statusCode = 403;
    error.code = "FORM_SCOPE_FORBIDDEN";
    throw error;
  }

  if (scope === "travel" && req.user?.vertical !== "travel") {
    const error = new Error("Travel form scope is not available to this tenant");
    error.statusCode = 403;
    error.code = "FORM_SCOPE_FORBIDDEN";
    throw error;
  }

  return scope;
}

function slugify(text) {
  return (
    String(text || "web-form")
      .trim()

      .toLowerCase()

      .replace(/[^a-z0-9]+/g, "-")

      .replace(/(^-|-$)/g, "")

      .slice(0, 60) || "web-form"
  );
}

function textOr(raw, fallback = "") {
  const value = String(raw == null ? "" : raw).trim();

  return value || fallback;
}

function isValidGenericPhone(phone, phoneCountry) {
  const normalized = normalizeGenericCrmPhone(phone, phoneCountry);
  const countryDigits = String(phoneCountry || "").replace(/\D/g, "");
  if (countryDigits && !/^[1-9]\d{0,2}$/.test(countryDigits)) return false;
  if (countryDigits && String(phone || "").trim().startsWith("+") && !normalized.startsWith(`+${countryDigits}`)) return false;
  return /^\+[1-9]\d{7,14}$/.test(normalized) ? normalized : null;
}

const GENERIC_PHONE_RULES = {
  "+1": [10, 10], "+7": [10, 10], "+20": [8, 10], "+27": [9, 9],
  "+33": [9, 9], "+44": [9, 10], "+49": [10, 11], "+61": [9, 9],
  "+65": [8, 8], "+81": [9, 10], "+86": [11, 11], "+91": [10, 10],
  "+971": [9, 9],
};

function genericPhoneLengthError(phone, phoneCountry) {
  const countryCode = String(phoneCountry || "").trim();
  if (!countryCode) return null;
  let digits = String(phone || "").replace(/\D/g, "");
  const countryDigits = countryCode.replace(/\D/g, "");
  if (String(phone || "").trim().startsWith("+") && countryDigits && digits.startsWith(countryDigits)) {
    digits = digits.slice(countryDigits.length);
  }
  const rule = GENERIC_PHONE_RULES[countryCode] || [7, 15];
  if (digits.length >= rule[0] && digits.length <= rule[1]) return null;
  const range = rule[0] === rule[1] ? `${rule[0]}` : `${rule[0]}-${rule[1]}`;
  return `Enter a valid ${countryCode} number with ${range} digits.`;
}

function parseJson(raw, fallback) {
  if (raw == null || raw === "") return fallback;

  if (typeof raw === "object") return raw;

  try {
    return JSON.parse(raw);
  } catch {
    return fallback;
  }
}

function spreadsheetCell(value) {
  if (value == null) return "";
  let text = typeof value === "object" ? JSON.stringify(value) : String(value);
  if (/^\s*[=+\-@]/.test(text)) text = `'${text}`;
  return text;
}

function csvCell(value) {
  const text = spreadsheetCell(value);
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

function csvExcelTextCell(value) {
  if (value == null || value === "") return "";
  const text = typeof value === "object" ? JSON.stringify(value) : String(value);
  // CSV has no cell types. An Excel string formula preserves long phone
  // numbers and leading zeroes instead of auto-formatting them as numbers.
  // Doubling quotes keeps the submitted value inside the string literal.
  const formula = `="${text.replace(/"/g, '""')}"`;
  return `"${formula.replace(/"/g, '""')}"`;
}

const XLSX_MAX_CELL_CHARS = 32767;
const XLSX_MAX_COLUMNS = 16384;

function xlsxCell(value) {
  if (value == null) return "";
  return typeof value === "object" ? JSON.stringify(value) : String(value);
}

function splitXlsxCell(value) {
  const text = xlsxCell(value);
  if (!text) return [""];
  const chunks = [];
  let chunk = "";
  let units = 0;
  for (const character of text) {
    if (units + character.length > XLSX_MAX_CELL_CHARS) {
      chunks.push(chunk);
      chunk = character;
      units = character.length;
    } else {
      chunk += character;
      units += character.length;
    }
  }
  chunks.push(chunk);
  return chunks;
}

function expandLongXlsxCells(headers, rows) {
  const chunkCounts = headers.map(() => 1);
  for (const row of rows) {
    row.forEach((value, columnIndex) => {
      chunkCounts[columnIndex] = Math.max(chunkCounts[columnIndex], splitXlsxCell(value).length);
    });
  }
  const totalColumns = chunkCounts.reduce((sum, count) => sum + count, 0);
  if (totalColumns > XLSX_MAX_COLUMNS) {
    const err = new Error("This form contains values too large for Excel. Export as CSV to preserve all content.");
    err.statusCode = 422;
    err.code = "FORM_LEADS_XLSX_TOO_LARGE";
    throw err;
  }
  const expandedHeaders = headers.flatMap((header, columnIndex) => Array.from(
    { length: chunkCounts[columnIndex] },
    (_unused, chunkIndex) => chunkIndex === 0 ? header : `${header} (continued ${chunkIndex + 1})`,
  ));
  const expandedRows = rows.map((row) => row.flatMap((value, columnIndex) => {
    const chunks = splitXlsxCell(value);
    return Array.from(
      { length: chunkCounts[columnIndex] },
      (_unused, chunkIndex) => chunks[chunkIndex] || "",
    );
  }));
  return [expandedHeaders, ...expandedRows];
}

function exportTimestamp(value, locale = "en-US", timeZone = "Asia/Kolkata") {
  if (!value) return "";
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  const options = {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "numeric",
    minute: "2-digit",
    hour12: true,
    timeZone,
  };
  try {
    return new Intl.DateTimeFormat(locale, options).format(date);
  } catch (_err) {
    return new Intl.DateTimeFormat("en-US", { ...options, timeZone: "Asia/Kolkata" }).format(date);
  }
}

function webFormLeadsExportFilename(form, extension) {
  const slug = String(form?.name || `web-form-${form?.id || "leads"}`)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 80) || `web-form-${form?.id || "leads"}`;
  return `${slug}-leads.${extension}`;
}

function parseOptions(raw) {
  const parsed = parseJson(raw, []);

  if (!Array.isArray(parsed)) return [];

  return parsed
    .map((item) => textOr(item))
    .filter(Boolean)
    .slice(0, 50);
}

function parseFileFormats(raw) {
  const parsed = parseJson(raw, []);

  const items = Array.isArray(parsed) ? parsed : [];

  const clean = items
    .map((item) => textOr(item).toUpperCase())
    .filter((item) => FILE_FORMATS.has(item));

  return clean.length ? clean.slice(0, 20) : DEFAULT_FILE_FORMATS;
}

function defaultFields(scope = "generic") {
  return [
    {
      id: "contact-name",

      sourceKind: "contact",

      sourceKey: "name",

      fieldType: "text",

      label: "Name",

      placeholder: "Enter full name",

      required: true,

      hidden: false,

      options: [],

      width: "full",
    },

    {
      id: "contact-email",

      sourceKind: "contact",

      sourceKey: "email",

      fieldType: "email",

      label: "Email",

      placeholder: "name@example.com",

      required: true,

      hidden: false,

      options: [],

      width: "full",
    },

    {
      id: "contact-phone",

      sourceKind: "contact",

      sourceKey: "phone",

      fieldType: scope === "generic" ? "tel" : "text",

      label: "Phone",

      placeholder: "+91 98765 43210",

      required: false,

      hidden: false,

      options: [],

      width: "full",
    },
  ];
}

function defaultStyle() {
  const elementTextStyles = {
    form: { fontFamily: "Inter, system-ui, sans-serif", fontSize: 16, fontWeight: 400, fontStyle: "normal", textDecoration: "none", textAlign: "left" },
    title: { fontFamily: "Inter, system-ui, sans-serif", fontSize: 20, fontWeight: 700, fontStyle: "normal", textDecoration: "none", textAlign: "left" },
    label: { fontFamily: "Inter, system-ui, sans-serif", fontSize: 13, fontWeight: 600, fontStyle: "normal", textDecoration: "none", textAlign: "left" },
    placeholder: { fontFamily: "Inter, system-ui, sans-serif", fontSize: 14, fontWeight: 400, fontStyle: "normal", textDecoration: "none", textAlign: "left" },
    input: { fontFamily: "Inter, system-ui, sans-serif", fontSize: 16, fontWeight: 400, fontStyle: "normal", textDecoration: "none", textAlign: "left" },
    button: { fontFamily: "Inter, system-ui, sans-serif", fontSize: 16, fontWeight: 700, fontStyle: "normal", textDecoration: "none", textAlign: "left" },
    error: { fontFamily: "Inter, system-ui, sans-serif", fontSize: 13, fontWeight: 400, fontStyle: "normal", textDecoration: "none", textAlign: "left" },
    success: { fontFamily: "Inter, system-ui, sans-serif", fontSize: 16, fontWeight: 700, fontStyle: "normal", textDecoration: "none", textAlign: "center" },
  };
  return {
    fontFamily: "system-ui, sans-serif",

    backgroundColor: "#EBEFF3",

    formColor: "#FFFFFF",

    titleColor: "#000000",

    textColor: "#111827",

    fieldLabelColor: "#666666",

    buttonColor: "#12344D",

    accentColor: "#12344D",

    logoUrl: "",
    logoSize: 48,
    logoPosition: "left",
    fontSize: 16,
    fontWeight: 400,
    labelFontSize: 13,
    placeholderFontSize: 14,
    errorFontSize: 13,
    successFontSize: 16,
    fieldWidth: 100,
    fieldHeight: 44,
    fieldBorderWidth: 1,
    fieldBorderRadius: 12,
    fieldBorderColor: "#D8DDEC",
    fieldFocusBorderColor: "#6366F1",
    fieldBackgroundColor: "#FFFFFF",
    placeholderColor: "#6B7280",
    fieldTextColor: "#111827",
    layoutColumns: "one",
    customColumnWidth: 50,
    rowGap: 9,
    columnGap: 9,
    titleDescriptionGap: 10,
    descriptionFieldsGap: 24,
    mobileColumns: "one",
    tabletColumns: "one",
    containerBackgroundMode: "solid",
    gradientStart: "#FFFFFF",
    gradientEnd: "#EEF1FF",
    gradientAngle: 145,
    containerBorderColor: "#D8DDEC",
    containerBorderWidth: 1,
    containerBorderRadius: 24,
    containerShadow: "0 24px 70px rgba(30,41,96,.14)",
    containerShadowColor: "#1E2960",
    containerShadowOpacity: 14,
    containerPadding: 30,
    containerMargin: 0,
    buttonHoverColor: "#0D2639",
    buttonTextColor: "#FFFFFF",
    buttonFontSize: 16,
    buttonBorderColor: "transparent",
    buttonBorderWidth: 0,
    buttonBorderRadius: 12,
    buttonWidth: "auto",
    buttonHeight: 46,
    buttonAlignment: "left",
    buttonLoadingColor: "#12344D",
    buttonLoadingText: "Submitting...",
    successMessageColor: "#065F46",
    errorMessageColor: "#B91C1C",
    customCss: "",
    elementTextStyles,
  };
}

function defaultSettings() {
  return {
    autoSaveEnabled: false,
    formTitle: "",

    createAccount: false,

    createDeal: false,

    submitButtonLabel: "Submit",

    showPoweredBy: true,

    footerText: "",

    successMessage:
      "Thank you! Your information has been received. We will be in touch with you shortly to assist with your account.",

    afterSubmitAction: "message",

    redirectUrl: "",

    notificationEnabled: false,

    optInEnabled: false,

    optInText:
      "I agree to receive communication on newsletters, promotional content, offers and events.",

    optInLinkText: "",

    optInLinkUrl: "",

    notificationEmail: "",
    contactNotificationChannels: ["whatsapp"],
    contactNotificationMessage: "Thank you for contacting us through {{form}}. Our team will be in touch shortly.",
    contactNotificationTemplates: { emailTemplateId: null, smsTemplateId: null, whatsappTemplateId: null },
    whatsappEnabled: false,
    phoneAllowAllCountries: true,
    phoneAllowedCountries: [],
    multiStepEnabled: false,
    steps: [],
    emailValidationType: "all",
    blockedEmailDomains: DEFAULT_PERSONAL_DOMAINS,
    allowedEmailDomains: [],
    emailMxValidation: false,
    recaptchaEnabled: false,
    disabledBlockedEmailDomains: [],
    disabledAllowedEmailDomains: [],
  };
}

function normalizeField(field, index, scope = "generic", leadFieldDefinitions = []) {
  const sourceKind = ["contact", "lead_custom", "custom"].includes(
    field?.sourceKind,
  )
    ? field.sourceKind
    : "custom";

  const sourceKey = textOr(field?.sourceKey, field?.key || `custom_${index}`);
  const lockedContactFieldType = scope === "generic" && sourceKind === "contact"
    ? GENERIC_LOCKED_CONTACT_FIELD_TYPES[sourceKey]
    : null;
  const fieldType = lockedContactFieldType
    ? lockedContactFieldType
    : FIELD_TYPES.has(field?.fieldType) && (scope === "generic" || field?.fieldType !== "tel")
      ? field.fieldType
      : "text";
  const leadDefinition = sourceKind === "lead_custom"
    ? leadFieldDefinitions.find((definition) => String(definition?.fieldKey || "") === sourceKey)
    : null;
  const configuredOptions = CHOICE_TYPES.has(fieldType) ? parseOptions(field?.options) : [];
  const leadOptions = leadDefinition ? parseOptions(leadDefinition.options) : [];
  const optionsCustomized = sourceKind === "lead_custom" &&
    CHOICE_TYPES.has(fieldType) && field?.optionsCustomized === true;
  const showWhen = field?.showWhen && (field.showWhen.fieldId || field.showWhen.fieldKey)
    ? {
      fieldId: textOr(field.showWhen.fieldId),
      fieldKey: textOr(field.showWhen.fieldKey),
      parentQuestion: textOr(field.showWhen.parentQuestion),
      value: textOr(field.showWhen.value),
    }
    : null;

  return {
    id: textOr(field?.id, `${sourceKind}-${field?.sourceKey || index}`),

    sourceKind,

    sourceKey,

    fieldType,

    label: textOr(field?.label, `Field ${index + 1}`),

    placeholder: textOr(field?.placeholder),

    helpText: textOr(field?.helpText),

    defaultValue: field?.defaultValue == null ? "" : field.defaultValue,

    required: Boolean(field?.required),

    hidden: Boolean(field?.hidden),

    options: optionsCustomized ? configuredOptions : leadOptions.length ? leadOptions : configuredOptions,

    optionsCustomized,

    fileFormats:
      fieldType === "file" ? parseFileFormats(field?.fileFormats) : [],

    allowMultipleFiles:
      fieldType === "file" ? Boolean(field?.allowMultipleFiles) : false,

    fileTags: fieldType === "file" ? parseOptions(field?.fileTags) : [],

    showWhen,

    width: field?.width === "half" ? "half" : "full",
    stepId: textOr(field?.stepId),
    choiceLayout: fieldType === "radio" && field?.choiceLayout === "horizontal" ? "horizontal" : "vertical",
  };
}

function normalizeFields(raw, scope = "generic", leadFieldDefinitions = []) {
  const parsed = parseJson(raw, null);

  if (!Array.isArray(parsed) || parsed.length === 0) return defaultFields(scope);

  const fields = parsed.map((field, index) => normalizeField(field, index, scope, leadFieldDefinitions));

  if (!supportsAdvancedWebFormFeatures(scope)) return fields.map((field) => ({ ...field, showWhen: null }));

  const byId = new Map(fields.map((field) => [String(field.id), field]));
  const bySourceKey = new Map();
  fields.forEach((field) => {
    if (field.sourceKey && !bySourceKey.has(String(field.sourceKey))) {
      bySourceKey.set(String(field.sourceKey), field);
    }
  });

  const normalizedFields = fields.map((field) => {
    const condition = field.showWhen;
    if (!condition) return field;

    const requestedId = textOr(condition.fieldId);
    const requestedKey = textOr(condition.fieldKey);
    const controller = (requestedId && byId.get(requestedId)) ||
      (requestedKey && bySourceKey.get(requestedKey));

    // Conditional flows are standalone custom-field trees. Invalid,
    // non-custom, self-referencing, hidden, or file parents are made safe by
    // clearing the rule. The child then behaves like a normal visible field.
    if (!controller || controller.sourceKind !== "custom" || String(controller.id) === String(field.id) || controller.hidden || controller.fieldType === "file") {
      return { ...field, showWhen: null };
    }

    const value = textOr(condition.value);
    const controllerOptions = controller.fieldType === "checkbox"
      ? ["true"]
      : CHOICE_TYPES.has(controller.fieldType) ? controller.options : [];

    // Choice-based triggers must be one of the configured answers. Scalar
    // parents use the explicitly entered trigger text.
    if (controllerOptions.length && value && !controllerOptions.includes(value)) {
      return { ...field, showWhen: null };
    }

    return {
      ...field,
      showWhen: {
        fieldId: String(controller.id),
        fieldKey: String(controller.sourceKey || ""),
        parentQuestion: String(controller.label || ""),
        value,
      },
    };
  });

  // A conditional child may itself be a parent, but a cycle would make the
  // visibility graph impossible to evaluate. Clear cyclic rules so affected
  // fields remain normal visible fields and valid chains survive.
  return normalizedFields.map((field) => {
    if (!field.showWhen) return field;

    const visited = new Set([String(field.id)]);
    let parent = normalizedFields.find((candidate) => (
      (field.showWhen.fieldId && String(candidate.id) === String(field.showWhen.fieldId)) ||
      (!field.showWhen.fieldId && field.showWhen.fieldKey && String(candidate.sourceKey) === String(field.showWhen.fieldKey))
    ));

    while (parent) {
      const parentId = String(parent.id);
      if (visited.has(parentId)) return { ...field, showWhen: null };
      visited.add(parentId);
      if (!parent.showWhen) break;
      parent = normalizedFields.find((candidate) => (
        (parent.showWhen.fieldId && String(candidate.id) === String(parent.showWhen.fieldId)) ||
        (!parent.showWhen.fieldId && parent.showWhen.fieldKey && String(candidate.sourceKey) === String(parent.showWhen.fieldKey))
      ));
    }

    return field;
  });
}

function normalizeStyle(raw) {
  const style = { ...defaultStyle(), ...(parseJson(raw, {}) || {}) };

  const safeColor = (value, fallback) => {
    const text = String(value == null ? "" : value).trim();
    return /^(#[0-9a-f]{6}|transparent)$/i.test(text) ? text.toUpperCase() : fallback;
  };
  const safeNumber = (value, fallback, min, max) => {
    const number = Number(value);
    return Number.isFinite(number) ? Math.min(max, Math.max(min, number)) : fallback;
  };
  const safeEnum = (value, allowed, fallback) => allowed.includes(value) ? value : fallback;
  const fontFamilies = [
    "Inter, system-ui, sans-serif", "system-ui, sans-serif", "Arial, sans-serif",
    "Helvetica, Arial, sans-serif", "Georgia, serif", "Tahoma, sans-serif", "Verdana, sans-serif",
  ];
  const textStyleKeys = ["form", "title", "label", "placeholder", "input", "button", "error", "success"];
  const defaultElementTextStyles = defaultStyle().elementTextStyles;
  const submittedElementTextStyles = style.elementTextStyles && typeof style.elementTextStyles === "object" && !Array.isArray(style.elementTextStyles)
    ? style.elementTextStyles
    : {};
  const elementTextStyles = Object.fromEntries(textStyleKeys.map((key) => {
    const fallback = defaultElementTextStyles[key];
    const candidate = submittedElementTextStyles[key] && typeof submittedElementTextStyles[key] === "object" && !Array.isArray(submittedElementTextStyles[key])
      ? submittedElementTextStyles[key]
      : {};
    return [key, {
      fontFamily: safeEnum(candidate.fontFamily, fontFamilies, fallback.fontFamily),
      fontSize: safeNumber(candidate.fontSize, fallback.fontSize, 9, 40),
      fontWeight: safeEnum(Number(candidate.fontWeight), [400, 500, 600, 700], fallback.fontWeight),
      fontStyle: safeEnum(candidate.fontStyle, ["normal", "italic"], fallback.fontStyle),
      textDecoration: safeEnum(candidate.textDecoration, ["none", "underline"], fallback.textDecoration),
      textAlign: safeEnum(candidate.textAlign, ["left", "center", "right", "justify"], fallback.textAlign),
    }];
  }));

  return {
    fontFamily: safeEnum(style.fontFamily, fontFamilies, defaultStyle().fontFamily),

    backgroundColor: textOr(style.backgroundColor, defaultStyle().backgroundColor),

    formColor: textOr(style.formColor, defaultStyle().formColor),

    titleColor: textOr(style.titleColor, defaultStyle().titleColor),

    textColor: textOr(style.textColor, defaultStyle().textColor),

    fieldLabelColor: textOr(style.fieldLabelColor, defaultStyle().fieldLabelColor),

    buttonColor: textOr(style.buttonColor, defaultStyle().buttonColor),

    accentColor: textOr(style.accentColor, defaultStyle().accentColor),

    logoUrl: textOr(style.logoUrl),
    logoSize: safeNumber(style.logoSize, 48, 20, 200),
    logoPosition: safeEnum(style.logoPosition, ["left", "center", "right"], "left"),
    fontSize: safeNumber(style.fontSize, 16, 10, 32),
    fontWeight: safeEnum(Number(style.fontWeight), [400, 500, 600, 700], 400),
    labelFontSize: safeNumber(style.labelFontSize, 13, 9, 24),
    placeholderFontSize: safeNumber(style.placeholderFontSize, 14, 9, 24),
    errorFontSize: safeNumber(style.errorFontSize, 13, 9, 24),
    successFontSize: safeNumber(style.successFontSize, 16, 9, 32),
    fieldWidth: safeNumber(style.fieldWidth, 100, 50, 100),
    fieldHeight: safeNumber(style.fieldHeight, 44, 28, 96),
    fieldBorderWidth: safeNumber(style.fieldBorderWidth, 1, 0, 8),
    fieldBorderRadius: safeNumber(style.fieldBorderRadius, 12, 0, 40),
    fieldBorderColor: safeColor(style.fieldBorderColor, "#D8DDEC"),
    fieldFocusBorderColor: safeColor(style.fieldFocusBorderColor, "#6366F1"),
    fieldBackgroundColor: safeColor(style.fieldBackgroundColor, "#FFFFFF"),
    placeholderColor: safeColor(style.placeholderColor, "#6B7280"),
    fieldTextColor: safeColor(style.fieldTextColor, "#111827"),
    layoutColumns: safeEnum(style.layoutColumns, ["one", "two"], "one"),
    customColumnWidth: safeNumber(style.customColumnWidth, 50, 25, 75),
    rowGap: safeNumber(style.rowGap, 9, 0, 64),
    columnGap: safeNumber(style.columnGap, 9, 0, 64),
    titleDescriptionGap: safeNumber(style.titleDescriptionGap, 10, 0, 80),
    descriptionFieldsGap: safeNumber(style.descriptionFieldsGap, 24, 0, 80),
    mobileColumns: safeEnum(style.mobileColumns, ["one", "two"], "one"),
    tabletColumns: safeEnum(style.tabletColumns, ["one", "two"], "one"),
    containerBackgroundMode: safeEnum(style.containerBackgroundMode, ["solid", "gradient"], "solid"),
    gradientStart: safeColor(style.gradientStart, "#FFFFFF"),
    gradientEnd: safeColor(style.gradientEnd, "#EEF1FF"),
    gradientAngle: safeNumber(style.gradientAngle, 145, 0, 360),
    containerBorderColor: safeColor(style.containerBorderColor, "#D8DDEC"),
    containerBorderWidth: safeNumber(style.containerBorderWidth, 1, 0, 8),
    containerBorderRadius: safeNumber(style.containerBorderRadius, 24, 0, 48),
    containerShadow: safeEnum(style.containerShadow, ["none", "0 24px 70px rgba(30,41,96,.14)", "0 8px 24px rgba(15,23,42,.18)"], defaultStyle().containerShadow),
    containerShadowColor: safeColor(style.containerShadowColor, "#1E2960"),
    containerShadowOpacity: safeNumber(style.containerShadowOpacity, 14, 0, 100),
    containerPadding: safeNumber(style.containerPadding, 30, 0, 80),
    containerMargin: safeNumber(style.containerMargin, 0, 0, 80),
    buttonHoverColor: safeColor(style.buttonHoverColor, "#0D2639"),
    buttonTextColor: safeColor(style.buttonTextColor, "#FFFFFF"),
    buttonFontSize: safeNumber(style.buttonFontSize, 16, 10, 32),
    buttonBorderColor: safeColor(style.buttonBorderColor, "transparent"),
    buttonBorderWidth: safeNumber(style.buttonBorderWidth, 0, 0, 8),
    buttonBorderRadius: safeNumber(style.buttonBorderRadius, 12, 0, 40),
    buttonWidth: safeEnum(style.buttonWidth, ["auto", "full"], "auto"),
    buttonHeight: safeNumber(style.buttonHeight, 46, 30, 96),
    buttonAlignment: safeEnum(style.buttonAlignment, ["left", "center", "right", "full"], "left"),
    buttonLoadingColor: safeColor(style.buttonLoadingColor, "#12344D"),
    buttonLoadingText: textOr(style.buttonLoadingText, "Submitting...").slice(0, 80),
    successMessageColor: safeColor(style.successMessageColor, "#065F46"),
    errorMessageColor: safeColor(style.errorMessageColor, "#B91C1C"),
    customCss: sanitizeCustomCss(style.customCss),
    elementTextStyles,
  };
}

function normalizeUrl(value) {
  if (!value || typeof value !== "string") return "";
  const trimmed = value.trim();
  if (!trimmed) return "";
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return "";
    return trimmed;
  } catch (_err) {
    return "";
  }
}

function normalizeSettings(raw) {
  const settings = { ...defaultSettings(), ...(parseJson(raw, {}) || {}) };
  const steps = Array.isArray(settings.steps)
    ? settings.steps.map((step, index) => ({
      id: textOr(step?.id, `step-${index + 1}`),
      title: textOr(step?.title, `Step ${index + 1}`),
      description: textOr(step?.description),
    }))
    : [];

  return {
    autoSaveEnabled: Boolean(settings.autoSaveEnabled),

    formTitle: textOr(settings.formTitle),

    createAccount: Boolean(settings.createAccount),

    createDeal: Boolean(settings.createDeal),

    submitButtonLabel: textOr(
      settings.submitButtonLabel,
      defaultSettings().submitButtonLabel,
    ),

    showPoweredBy: settings.showPoweredBy !== false,

    footerText: textOr(settings.footerText).slice(0, 300),

    successMessage: textOr(
      settings.successMessage,
      defaultSettings().successMessage,
    ),

    afterSubmitAction:
      settings.afterSubmitAction === "redirect" ? "redirect" : "message",

    redirectUrl: normalizeUrl(settings.redirectUrl),

    notificationEnabled:
      settings.notificationEnabled == null
        ? Boolean(textOr(settings.notificationEmail))
        : Boolean(settings.notificationEnabled),

    notificationEmail: textOr(settings.notificationEmail),

    contactNotificationChannels: Array.isArray(settings.contactNotificationChannels)
      ? [...new Set(settings.contactNotificationChannels.filter((channel) => ["email", "sms", "whatsapp"].includes(channel)))]
      : ["whatsapp"],

    contactNotificationMessage: textOr(
      settings.contactNotificationMessage,
      defaultSettings().contactNotificationMessage,
    ),
    contactNotificationTemplates: {
      emailTemplateId: Number(settings.contactNotificationTemplates?.emailTemplateId) || null,
      smsTemplateId: Number(settings.contactNotificationTemplates?.smsTemplateId) || null,
      whatsappTemplateId: Number(settings.contactNotificationTemplates?.whatsappTemplateId) || null,
    },

    whatsappEnabled: settings.whatsappEnabled === true || settings.showWhatsappSameAsPhone === true,

    phoneAllowAllCountries: settings.phoneAllowAllCountries !== false,
    phoneAllowedCountries: Array.isArray(settings.phoneAllowedCountries)
      ? [...new Set(settings.phoneAllowedCountries.map((value) => `+${String(value).replace(/\D/g, "")}`).filter((value) => value !== "+"))]
      : [],

    multiStepEnabled: Boolean(settings.multiStepEnabled),
    emailValidationType: settings.emailValidationType === "company" ? "company" : "all",
    blockedEmailDomains: cleanDomains(settings.blockedEmailDomains || DEFAULT_PERSONAL_DOMAINS),
    allowedEmailDomains: cleanDomains(settings.allowedEmailDomains),
    emailMxValidation: Boolean(settings.emailMxValidation),
    recaptchaEnabled: Boolean(settings.recaptchaEnabled),
    disabledBlockedEmailDomains: cleanDomains(settings.disabledBlockedEmailDomains),
    disabledAllowedEmailDomains: cleanDomains(settings.disabledAllowedEmailDomains),

    optInEnabled: Boolean(settings.optInEnabled),

    optInText: textOr(settings.optInText, defaultSettings().optInText),

    optInLinkText: textOr(settings.optInLinkText),

    optInLinkUrl: normalizeUrl(settings.optInLinkUrl),
    // Do not expose the legacy placeholder page as a real user-created page.
    steps: steps.length === 1 && steps[0].id === "step-1" && steps[0].title === "Step 1" && !steps[0].description ? [] : steps,
  };
}

function escapeHtml(value) {
  return String(value == null ? "" : value)
    .replace(/&/g, "&amp;")

    .replace(/</g, "&lt;")

    .replace(/>/g, "&gt;")

    .replace(/"/g, "&quot;")

    .replace(/'/g, "&#39;");
}

function buildEmbedContainerId(form) {
  const reference = form?.id != null && String(form.id) !== "" ? form.id : form?.slug;
  const safeReference = String(reference == null ? "" : reference)
    .trim()
    .replace(/[^a-zA-Z0-9_-]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return `gbs-web-form-embed-${safeReference || "preview"}`;
}

const EMBED_ATTRIBUTION_QUERY_KEYS = [
  "utm_source", "utm_medium", "utm_campaign", "utm_id", "utm_term", "utm_content",
  "gclid", "gbraid", "wbraid", "fbclid", "fbc", "fbp", "gad_source",
  "gad_campaignid", "campaign_id", "adset_id", "ad_id", "campaign_name",
  "adset_name", "ad_name", "adgroup", "network", "device", "placement",
  "site_source_name", "landing_page", "referrer", "hsa_acc",
  "hsa_cam", "hsa_grp", "hsa_ad", "hsa_src", "hsa_tgt", "hsa_kw", "hsa_mt",
  "hsa_net", "hsa_ver",
];

function buildEmbedHostRuntime(config, shouldCreateContainer = false) {
  const safeConfig = JSON.stringify(config).replace(/</g, "\\u003c");
  return `(function(script){
if(!script||!script.parentNode)return;
var config=${safeConfig};
var keys=${JSON.stringify(EMBED_ATTRIBUTION_QUERY_KEYS)};
var taggedVisitKeys=["utm_source","utm_medium","utm_campaign","utm_id","utm_term","utm_content","gclid","gbraid","wbraid","fbclid","fbc","fbp","campaign_id","adset_id","ad_id","campaign_name","adset_name","ad_name"];
var container=null;
if(!${shouldCreateContainer ? "true" : "false"}){var previous=script.previousElementSibling;if(previous&&previous.id===config.containerId&&previous.classList.contains("gbs-web-form-embed"))container=previous;}
if(!container){container=document.createElement("div");container.className="gbs-web-form-embed";container.id=config.containerId;container.style.cssText="display:block;width:100%;max-width:620px;margin:0 auto;";var suffix=1;while(document.getElementById(container.id)){container.id=config.containerId+"-"+suffix++;}script.parentNode.insertBefore(container,script.nextSibling);}
if(container.id===config.containerId&&document.getElementById(config.containerId)!==container){var requestedId=config.containerId,suffix=1;do{container.id=requestedId+"-"+suffix++;}while(document.getElementById(container.id)&&document.getElementById(container.id)!==container);}
if(container.dataset.gbsWebFormLoaded==="true")return;
container.dataset.gbsWebFormLoaded="true";
var frame=document.createElement("iframe");frame.className="gbs-web-form-iframe";frame.title=config.title;frame.allow="geolocation *";frame.loading="lazy";frame.style.cssText="width:100%;height:620px;min-height:0;border:0;display:block;";
var frameUrl=new URL(config.frameUrl,document.baseURI);
function readCookie(name){try{var prefix=name+"=",parts=document.cookie.split(";");for(var i=0;i<parts.length;i++){var part=parts[i].trim();if(part.indexOf(prefix)===0){try{return decodeURIComponent(part.substring(prefix.length));}catch(e){return part.substring(prefix.length);}}}}catch(e){}return "";}
function writeCookie(name,value){try{document.cookie=name+"="+encodeURIComponent(String(value).slice(0,2000))+"; Max-Age=7776000; Path=/; SameSite=Lax"+(location.protocol==="https:"?"; Secure":"");}catch(e){}}
function storedAttribution(key){return readCookie("gbs_"+key)||readCookie(key)||(key==="fbc"?readCookie("_fbc"):key==="fbp"?readCookie("_fbp"):"");}
var pageQuery=new URLSearchParams(location.search);var isTaggedVisit=taggedVisitKeys.some(function(key){return pageQuery.has(key);});var attribution={};
keys.forEach(function(key){var value;if(isTaggedVisit){value=pageQuery.has(key)?(pageQuery.get(key)||""):"";writeCookie("gbs_"+key,value);}else{value=storedAttribution(key);if(value&&!readCookie("gbs_"+key))writeCookie("gbs_"+key,value);}if(value){value=String(value).slice(0,2000);attribution[key]=value;frameUrl.searchParams.set(key,value);}});
var frameOrigin=frameUrl.origin;var lastDevice="";var redirecting=false;
function device(){var width=window.innerWidth||document.documentElement.clientWidth||0;return width<=640?"mobile":width<=900?"tablet":"desktop";}
function send(){try{frame.contentWindow.postMessage({source:"gbs-web-form-host",type:"context",pageUrl:location.href,pageTitle:document.title,attribution:attribution},frameOrigin);sendDevice();}catch(e){}}
function sendDevice(){try{var next=device();if(next===lastDevice)return;lastDevice=next;frame.contentWindow.postMessage({source:"gbs-web-form-host",type:"responsive-device",device:next},frameOrigin);}catch(e){}}
function safeRedirect(value){if(typeof value!=="string"||!value.trim()||value.length>2048)return "";try{var target=new URL(value.trim());if((target.protocol!=="http:"&&target.protocol!=="https:")||!target.hostname||target.username||target.password)return "";return target.href;}catch(e){return "";}}
function isFrameMessage(event){return event.source===frame.contentWindow&&event.origin===frameOrigin&&event.data&&event.data.source==="gbs-web-form";}
window.addEventListener("resize",sendDevice);
window.addEventListener("message",function(event){if(!isFrameMessage(event))return;var data=event.data;if(data.type==="ready")send();if(data.type==="size"){var height=Number(data.height);if(Number.isFinite(height)&&height>0){frame.style.height=Math.ceil(height)+"px";frame.style.minHeight="0";}}if(data.type==="success-redirect"&&!redirecting){var expectedId=frameUrl.searchParams.get("id"),expectedSlug=frameUrl.searchParams.get("slug");var matches=expectedId?String(data.formId||"")===expectedId:expectedSlug?String(data.formSlug||"")===expectedSlug:false;var redirectUrl=safeRedirect(data.redirectUrl);if(matches&&redirectUrl){redirecting=true;window.location.assign(redirectUrl);}}});
frame.addEventListener("load",send);container.appendChild(frame);frame.src=frameUrl.toString();
})(document.currentScript);`;
}

function buildEmbedCode(form, origin) {
  const configuredBase = origin || process.env.FRONTEND_URL || process.env.PUBLIC_BASE_URL || "https://globuscrm.com";
  const base = String(configuredBase).replace(/\/+$/, "");
  const containerId = buildEmbedContainerId(form);
  const formId = form?.id != null && String(form.id) !== "" ? String(form.id) : "";
  const formSlug = String(form?.slug || "");
  const params = new URLSearchParams(formId ? { id: formId } : { slug: formSlug });
  params.set("embed", "1");
  if (form?.scope && form.scope !== "generic") params.set("scope", form.scope);
  const frameUrl = `${base}/embed/web-form.html?${params.toString()}`;
  const config = {
    containerId,
    frameUrl,
    formId,
    formSlug,
    title: `${String(form?.name || "Globus CRM").trim()} web form`,
  };
  return [
    "<!-- Globussoft CRM web form -->",
    `<div class="gbs-web-form-embed" id="${containerId}" style="display:block;width:100%;max-width:620px;margin:0 auto;"></div>`,
    `<script>${buildEmbedHostRuntime(config)}</script>`,
  ].join("\n");
}

async function ensureUniqueSlug(baseSlug, scope = "generic", excludeId = null) {
  const seed = slugify(baseSlug);

  let slug = seed;

  let i = 0;

  while (true) {
    const existing = await prisma.webForm.findFirst({
      where: excludeId
        ? { scope, slug, id: { not: excludeId } }
        : { scope, slug },

      select: { id: true },
    });

    if (!existing) return slug;

    i += 1;

    slug = `${seed}-${Date.now().toString(36)}-${i}`;
  }
}

async function findDuplicateFormName(tenantId, scope, name, excludeId = null) {
  const normalizedName = textOr(name);
  if (!normalizedName) return null;

  return prisma.webForm.findFirst({
    where: {
      tenantId,
      scope,
      name: normalizedName,
      ...(excludeId ? { id: { not: excludeId } } : {}),
    },
    select: { id: true },
  });
}

function isValidTrackingCookieDomain(value) {
  return /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/i.test(String(value || "").trim());
}

async function resolveGenericTrackingCookieDomain(tenantId) {
  const raw = await getSetting(tenantId, KEYS.GENERIC_TRACKING_COOKIE_DOMAINS, {
    coerce: String,
    fallback: "{}",
  });
  try {
    const parsed = JSON.parse(String(raw || "{}"));
    const candidate = parsed?.selectedDomain || Object.keys(parsed).find((key) => key !== "selectedDomain" && key !== "domains");
    return isValidTrackingCookieDomain(candidate) ? String(candidate).trim().toLowerCase() : "";
  } catch (_err) {
    return "";
  }
}

function shapeForm(row, submissionCount = 0, origin = null, isPublic = false, leadFieldDefinitions = [], trackingCookieDomain = "") {
  if (!row) return null;

  const fields = normalizeFields(row.fieldsJson, row.scope || "generic", leadFieldDefinitions);
  const style = normalizeStyle(row.styleJson);
  const settings = normalizeSettings(row.settingsJson);
  if ((row.scope || "generic") === "generic" && trackingCookieDomain && !settings.trackingCookieDomain) {
    settings.trackingCookieDomain = trackingCookieDomain;
  }

  if (isPublic) {
    const payload = {
      id: row.id,
      name: row.name,
      scope: row.scope || "generic",
      slug: row.slug,
      description: row.description,
      isActive: row.isActive,
      fields,
      style,
      settings,
      submissionCount,
    };
    if (supportsAdvancedWebFormFeatures(row.scope || "generic") && payload.settings?.recaptchaEnabled) {
      payload.settings.recaptchaSiteKey = textOr(process.env.RECAPTCHA_SITE_KEY);
    }
    if (origin) payload.embedCode = buildEmbedCode(row, origin);
    return payload;
  }

  const payload = {
    ...row,

    fields,

    style,

    settings,

    submissionCount,
  };

  if (isPublic && supportsAdvancedWebFormFeatures(row.scope || "generic") && payload.settings?.recaptchaEnabled) {
    payload.settings.recaptchaSiteKey = textOr(process.env.RECAPTCHA_SITE_KEY);
  }

  if (origin) payload.embedCode = buildEmbedCode(row, origin);

  return payload;
}

function readBodyValue(body, key) {
  if (!body || !key) return undefined;

  return body[key];
}

function isConditionalFieldVisible(field, fields, body, evaluating = new Set()) {
  const condition = field?.showWhen;
  if (!condition || (!condition.fieldId && !condition.fieldKey)) return true;
  if (!textOr(condition.value)) return false;

  const fieldId = String(field?.id || field?.sourceKey || "");
  if (evaluating.has(fieldId)) return false;
  const nextEvaluating = new Set(evaluating);
  nextEvaluating.add(fieldId);

  const controller = fields.find((candidate) => (
    (condition.fieldId && String(candidate.id) === String(condition.fieldId)) ||
    (!condition.fieldId && condition.fieldKey && String(candidate.sourceKey) === String(condition.fieldKey))
  ));
  if (!controller) return true;

  // A nested child can only be visible when every ancestor in its branch is
  // visible. Do not trust an API caller to omit values for a hidden parent.
  if (!isConditionalFieldVisible(controller, fields, body, nextEvaluating)) return false;

  const raw = readBodyValue(body, controller.sourceKey);
  const values = Array.isArray(raw) ? raw : [raw];
  return values.some((value) => String(value == null ? "" : value) === String(condition.value));
}

function isTruthyValue(fieldType, raw) {
  if (fieldType === "checkbox") {
    return raw === true || raw === "true" || raw === "1" || raw === "on";
  }

  if (fieldType === "multiselect") {
    if (Array.isArray(raw)) return raw.some((item) => textOr(item));

    if (raw == null) return false;

    return textOr(raw) !== "";
  }

  return textOr(raw) !== "";
}

function genericFieldTypeError(field, raw) {
  if (raw == null || raw === "" || (Array.isArray(raw) && raw.length === 0)) return null;
  const fieldLabel = textOr(field.label, "This field");
  const options = Array.isArray(field.options) ? field.options : [];

  if (field.fieldType === "email" && !/^[^@\s]+@[^@\s]+\.[^\s]+$/.test(textOr(raw))) {
    return `${fieldLabel} must be a valid email address`;
  }
  if (field.fieldType === "number" && !/^\d+(?:\.\d+)?$/.test(textOr(raw))) {
    return `${fieldLabel} must be a non-negative number`;
  }
  if (field.fieldType === "url") {
    try {
      const url = new URL(textOr(raw));
      if (!["http:", "https:", "mailto:"].includes(url.protocol)) return `${fieldLabel} must be a valid URL`;
    } catch {
      return `${fieldLabel} must be a valid URL`;
    }
  }
  if (field.fieldType === "date") {
    const value = textOr(raw);
    const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
    const date = match ? new Date(`${value}T00:00:00Z`) : null;
    const isExactCalendarDate = Boolean(
      match &&
        date &&
        !Number.isNaN(date.getTime()) &&
        date.getUTCFullYear() === Number(match[1]) &&
        date.getUTCMonth() + 1 === Number(match[2]) &&
        date.getUTCDate() === Number(match[3]),
    );
    if (!isExactCalendarDate) return `${fieldLabel} must be a valid date`;
  }
  if (["dropdown", "radio"].includes(field.fieldType) && !options.includes(textOr(raw))) {
    return `${fieldLabel} must be selected from the available options`;
  }
  if (field.fieldType === "multiselect") {
    const values = Array.isArray(raw) ? raw : [raw];
    if (values.some((value) => !options.includes(textOr(value)))) return `${fieldLabel} contains an invalid option`;
  }
  return null;
}

function coerceCustomFieldValue(def, raw) {
  if (raw == null || raw === "") return null;

  if (def.fieldType === "number") {
    const num = Number(raw);

    return Number.isFinite(num) ? { valueNumber: num } : null;
  }

  if (def.fieldType === "date") {
    const date = new Date(raw);

    return Number.isNaN(date.getTime()) ? null : { valueDate: date };
  }

  if (def.fieldType === "checkbox") {
    return {
      valueBool: raw === true || raw === "true" || raw === "1" || raw === "on",
    };
  }

  if (def.fieldType === "multiselect") {
    const list = Array.isArray(raw) ? raw : [raw];

    const clean = list.map((item) => textOr(item)).filter(Boolean);

    return clean.length ? { valueText: JSON.stringify(clean) } : null;
  }

  if (def.fieldType === "url") {
    const value = textOr(raw);

    if (!value) return null;

    try {
      const url = new URL(value);

      if (!["http:", "https:", "mailto:"].includes(url.protocol)) return null;

      return { valueText: value };
    } catch {
      return null;
    }
  }

  return { valueText: textOr(raw).slice(0, 2000) };
}

async function writeLeadCustomFieldValues(
  contactId,
  tenantId,
  customFieldValues,
) {
  const keys = Object.keys(customFieldValues || {});

  if (!keys.length) return;

  const defs = await prisma.leadCustomFieldDefinition.findMany({
    where: { tenantId, fieldKey: { in: keys } },
  });

  const byKey = new Map(defs.map((def) => [def.fieldKey, def]));

  const clearData = {
    valueText: null,
    valueNumber: null,
    valueDate: null,
    valueBool: null,
  };

  for (const key of keys) {
    const def = byKey.get(key);

    if (!def) continue;

    const typed = coerceCustomFieldValue(def, customFieldValues[key]);

    if (!typed) {
      await prisma.leadCustomFieldValue.upsert({
        where: { contactId_fieldId: { contactId, fieldId: def.id } },

        create: { contactId, fieldId: def.id, tenantId, ...clearData },

        update: clearData,
      });

      continue;
    }

    await prisma.leadCustomFieldValue.upsert({
      where: { contactId_fieldId: { contactId, fieldId: def.id } },

      create: { contactId, fieldId: def.id, tenantId, ...clearData, ...typed },

      update: typed,
    });
  }
}

async function listWithCounts(tenantId, scope) {
  const forms = await prisma.webForm.findMany({
    where: { tenantId, scope },

    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
  });

  const ids = forms.map((form) => form.id);

  let counts = {};

  if (ids.length) {
    const grouped = await prisma.webFormSubmission.groupBy({
      by: ["webFormId"],

      where: { tenantId, webFormId: { in: ids } },

      _count: { _all: true },
    });

    counts = Object.fromEntries(
      grouped.map((row) => [row.webFormId, row._count._all]),
    );
  }

  const trackingCookieDomain = scope === "generic"
    ? await resolveGenericTrackingCookieDomain(tenantId)
    : "";
  return forms.map((form) => shapeForm(form, counts[form.id] || 0, null, false, [], trackingCookieDomain));
}

// Public routes -------------------------------------------------------------
// Public forms resolve by stable numeric id when the ref is all digits,
// falling back to the legacy slug so previously shared slug links keep working.
async function findPublicForm(ref, scope = "generic") {
  const raw = String(ref || "").trim();

  if (/^\d+$/.test(raw)) {
    const byId = await prisma.webForm.findFirst({
      where: { id: Number(raw), isActive: true },
    });

    if (byId && (byId.scope || "generic") === scope) return byId;
  }

  const slug = slugify(raw);

  if (!slug) return null;

  return prisma.webForm.findFirst({
    where: { slug, scope, isActive: true },
  });
}

async function loadLeadFieldDefinitions(tenantId) {
  return prisma.leadCustomFieldDefinition.findMany({
    where: { tenantId },
    select: { fieldKey: true, options: true },
  });
}

async function buildPublicFormPayload(form, origin) {
  const leadFieldDefinitions = await loadLeadFieldDefinitions(form.tenantId);
  const trackingCookieDomain = (form.scope || "generic") === "generic"
    ? await resolveGenericTrackingCookieDomain(form.tenantId)
    : "";
  const publicPayload = shapeForm(form, 0, origin, true, leadFieldDefinitions, trackingCookieDomain);
  if (supportsAdvancedWebFormFeatures(form.scope || "generic")) {
    const recaptchaSiteKey = form.scope === "travel"
      ? KEYS.TRAVEL_RECAPTCHA_SITE_KEY
      : KEYS.GENERIC_RECAPTCHA_SITE_KEY;
    const recaptchaSiteFallback = form.scope === "travel"
      ? process.env.TRAVEL_RECAPTCHA_SITE_KEY || ""
      : process.env.RECAPTCHA_SITE_KEY || "";
    const tenantRecaptchaSiteKey = textOr(await getSetting(form.tenantId, recaptchaSiteKey, {
      coerce: String,
      fallback: recaptchaSiteFallback,
    }));
    publicPayload.settings.recaptchaSiteKey = tenantRecaptchaSiteKey || recaptchaSiteFallback;
  }
  return publicPayload;
}

router.get("/public/:slug", async (req, res) => {
  try {
    const scope = normalizeScope(req.query?.scope);

    if (!scope)
      return res.status(400).json({ error: "Invalid form scope", code: "INVALID_FORM_SCOPE" });

    const form = await findPublicForm(req.params.slug, scope);

    if (!form)
      return res
        .status(404)
        .json({ error: "Form not found", code: "FORM_NOT_FOUND" });

    const origin = `${req.protocol}://${req.get("host")}`;

    // Form configuration is editable by CRM users. Do not let an embedded
    // browser reuse an older public configuration after a successful save.
    res.set("Cache-Control", "no-store");
    const publicPayload = await buildPublicFormPayload(form, origin);
    res.json(publicPayload);
  } catch (err) {
    console.error("[web-forms/public] load error:", err && err.message);

    res.status(500).json({ error: "Failed to load form" });
  }
});

router.post("/public/:slug/submit", uploadAnyOrReject, async (req, res) => {
  let submitStage = "start";
  const persistedUploadUrls = [];

  try {
    const scope = normalizeScope(req.query?.scope);

    if (!scope)
      return res.status(400).json({ error: "Invalid form scope", code: "INVALID_FORM_SCOPE" });

    submitStage = "load_form";

    const form = await findPublicForm(req.params.slug, scope);

    if (!form)
      return res
        .status(404)
        .json({ error: "Form not found", code: "FORM_NOT_FOUND" });

    submitStage = "normalize_form";

    const leadFieldDefinitions = await loadLeadFieldDefinitions(form.tenantId);
    const fields = normalizeFields(form.fieldsJson, form.scope || "generic", leadFieldDefinitions);

    const formScope = form.scope || "generic";

    const settings = normalizeSettings(form.settingsJson);

    const body = req.body || {};

    let trackingMetadata = null;
    // New embeds send tracking in the multipart body so cross-origin form
    // submissions remain simple requests. Keep the header as a fallback for
    // already-published embed snippets.
    const trackingInput = body._gbsTracking || req.get("x-gbs-tracking");
    if (formScope === "generic" && trackingInput) {
      try {
        const parsed = JSON.parse(String(trackingInput));
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
          trackingMetadata = Object.fromEntries(Object.entries(parsed).slice(0, 60).map(([key, value]) => [key, textOr(value).slice(0, 2000)]));
        }
      } catch (_err) {
        trackingMetadata = null;
      }
    }
    if (formScope === "generic") {
      // Accept the UTM fields in the multipart body as well. Current embeds
      // send both the body values and the private tracking header; accepting
      // both keeps direct/older embed callers attribution-safe too. A named
      // form field is user content, however, not trusted tracking metadata.
      const formFieldKeys = new Set(fields.map((field) => field.sourceKey));
      const bodyAttribution = Object.fromEntries(
        EMBED_ATTRIBUTION_QUERY_KEYS
          .filter((key) => !formFieldKeys.has(key))
          .map((key) => [key, textOr(body[key]).slice(0, 2000)])
          .filter(([, value]) => value),
      );
      trackingMetadata = {
        ...bodyAttribution,
        ...(trackingMetadata || {}),
        referrerUrl: trackingMetadata?.referrerUrl || textOr(req.get("referer"), ""),
        browser: trackingMetadata?.browser || textOr(req.get("user-agent"), ""),
        submittedAt: trackingMetadata?.submittedAt || new Date().toISOString(),
        formName: trackingMetadata?.formName || form.name,
        formId: trackingMetadata?.formId || String(form.id),
      };
    }

    // UTM values arrive from the embed host through the tracking header. Keep
    // them in the submission metadata, but also promote them into the CRM's
    // canonical attribution fields so a form submission is useful to lead
    // routing, reporting, and the contact detail view. The Touchpoint below
    // preserves the complete UTM set without adding UTM columns to Contact.
    const submittedUtm = formScope === "generic"
      ? {
        source: textOr(trackingMetadata?.utm_source),
        medium: textOr(trackingMetadata?.utm_medium),
        campaign: textOr(trackingMetadata?.utm_campaign),
        term: textOr(trackingMetadata?.utm_term),
        content: textOr(trackingMetadata?.utm_content),
      }
      : null;
    const hasSubmittedUtm = Boolean(submittedUtm && Object.values(submittedUtm).some(Boolean));
    const files = Array.isArray(req.files) ? req.files : [];
    const totalUploadBytes = files.reduce(
      (total, file) => total + Number(file?.size || 0),
      0,
    );
    if (totalUploadBytes > MAX_UPLOAD_TOTAL_BYTES) {
      return res.status(413).json({
        error: "Combined attachments must not exceed 20 MB.",
        code: "UPLOAD_TOTAL_TOO_LARGE",
      });
    }

    if (supportsAdvancedWebFormFeatures(formScope) && settings.recaptchaEnabled) {
      const token = textOr(body.recaptchaToken);
      const recaptchaSecretKey = formScope === "travel"
        ? KEYS.TRAVEL_RECAPTCHA_SECRET_KEY
        : KEYS.GENERIC_RECAPTCHA_SECRET_KEY;
      const recaptchaSecretFallback = formScope === "travel"
        ? process.env.TRAVEL_RECAPTCHA_SECRET_KEY || ""
        : process.env.RECAPTCHA_SECRET_KEY || "";
      const tenantSecret = textOr(await getSetting(form.tenantId, recaptchaSecretKey, { coerce: String, fallback: recaptchaSecretFallback }));
      const secret = tenantSecret || recaptchaSecretFallback;
      let verified = false;
      if (token && secret) {
        try {
          const verificationBody = new URLSearchParams({
            secret,
            response: token,
            remoteip: req.ip || "",
          });
          const result = await axios.post(
            "https://www.google.com/recaptcha/api/siteverify",
            verificationBody.toString(),
            {
              headers: { "Content-Type": "application/x-www-form-urlencoded" },
              timeout: 8000,
            },
          );
          verified = result.data?.success === true;
        } catch (_error) {
          verified = false;
        }
      }
      if (!verified) return res.status(400).json({ error: "CAPTCHA verification failed. Please try again.", code: "CAPTCHA_FAILED" });
    }

    const payload = {};

    const customFieldValues = {};
    const invalidFieldTypes = {};

    const fileRecords = [];

    const contactData = {
      source: formScope === "travel" ? "inbound:web_form" : "website-form",
      status: "Lead",
    };
    if (hasSubmittedUtm) {
      contactData.medium = submittedUtm.medium || null;
      contactData.firstTouchSource = submittedUtm.source || null;
      contactData.lastTouchSource = submittedUtm.source || null;
    }
    const missing = [];

    if (settings.optInEnabled) {
      payload.optInConsent = isTruthyValue("checkbox", body.optInConsent);
    }

    for (const field of fields) {
      if (supportsAdvancedWebFormFeatures(formScope) && !isConditionalFieldVisible(field, fields, body)) {
        payload[field.sourceKey] = null;
        continue;
      }

      if (field.fieldType === "file") {
        if (field.hidden) continue;

        const fieldFiles = files.filter(
          (file) => file.fieldname === field.sourceKey,
        );

        if (field.required && fieldFiles.length === 0)
          missing.push(field.label);

        for (const file of fieldFiles) {
          const filename = storedUploadFilename(file);
          fileRecords.push({
            fieldKey: field.sourceKey,

            originalName: file.originalname,

            filename,

            mimeType: file.mimetype,

            size: file.size,

            buffer: file.buffer,
          });
        }

        continue;
      }

      const raw = field.hidden
        ? field.defaultValue
        : readBodyValue(body, field.sourceKey);

      payload[field.sourceKey] = raw == null ? null : raw;

      if (formScope === "generic" && !field.hidden && field.sourceKey !== "phone") {
        const typeError = genericFieldTypeError(field, raw);
        if (typeError) invalidFieldTypes[field.sourceKey] = typeError;
      }

      if (field.required && !isTruthyValue(field.fieldType, raw))
        missing.push(field.label);

      if (
        !CONTACT_FIELDS.has(field.sourceKey) &&
        field.sourceKind === "lead_custom" &&
        !LEAD_CUSTOM_TO_CONTACT[field.sourceKey]
      ) {
        customFieldValues[field.sourceKey] = raw;
      }

      // Web-form fallback customs (the "custom" rows in the Add-field picker
      // — Industry, Job Roles, Organization, No Of Employee, Medium) carry
      // real Contact data, so they write straight to Contact columns instead
      // of being dropped for having no Lead-Field definition. Job title
      // refers to Job title, No Of Employee refers to Company Size, etc.
      if (field.sourceKind === "lead_custom" && LEAD_CUSTOM_TO_CONTACT[field.sourceKey]) {
        const target = LEAD_CUSTOM_TO_CONTACT[field.sourceKey];

        if (target === "source") {
          if (textOr(raw)) contactData.source = textOr(raw);
        } else {
          contactData[target] = textOr(raw) || null;
        }
      }

      if (field.sourceKind === "contact") {
        if (field.sourceKey === "name")
          contactData.name = textOr(raw, contactData.name);
        else if (field.sourceKey === "email") contactData.email = textOr(raw);
        else if (field.sourceKey === "phone") contactData.phone = textOr(raw);
        else if (field.sourceKey === "company")
          contactData.company = textOr(raw);
        else if (field.sourceKey === "title") contactData.title = textOr(raw);
        else if (field.sourceKey === "source")
          contactData.source = textOr(raw, contactData.source);
        else if (field.sourceKey === "medium")
          contactData.medium = textOr(raw) || null;
        else if (field.sourceKey === "status" && formScope !== "generic")
          contactData.status = textOr(raw, contactData.status);
        else if (field.sourceKey === "aiScore") {
          const score = Number(raw);

          if (Number.isFinite(score)) contactData.aiScore = score;
        } else if (field.sourceKey === "assignedToId" || field.sourceKey === "assignedTo") {
          const assignedToId = Number(raw);

          if (Number.isInteger(assignedToId) && assignedToId > 0)
            contactData.assignedToId = assignedToId;
          else if (textOr(raw)) contactData.assignedToId = undefined;
        } else if (field.sourceKey === "firstName" || field.sourceKey === "lastName") {
          const part = textOr(raw);
          if (part) {
            const base = textOr(contactData.name, "");
            const baseIsDefault = !base || base === "website-form" || base === "Web form lead";
            contactData._firstName = textOr(contactData._firstName || (field.sourceKey === "firstName" ? part : ""));
            contactData._lastName = textOr(contactData._lastName || (field.sourceKey === "lastName" ? part : ""));
            if (field.sourceKey === "firstName") contactData._firstName = part;
            if (field.sourceKey === "lastName") contactData._lastName = part;
            const combined = [contactData._firstName, contactData._lastName].filter(Boolean).join(" ").trim();
            if (combined && (baseIsDefault || field.sourceKey === "firstName" || field.sourceKey === "lastName")) {
              contactData.name = combined;
            }
          }
        } else if (field.sourceKey === "tags") {
          const list = Array.isArray(raw) ? raw : String(raw == null ? "" : raw).split(",");
          const clean = list.map((t) => textOr(t).slice(0, 60)).filter(Boolean).slice(0, 20);
          if (clean.length) contactData.tagsJson = JSON.stringify(clean);
        } else if (field.sourceKey === "note" || field.sourceKey === "description")
          contactData.note = textOr(raw) || null;
        else if (field.sourceKey === "industry")
          contactData.industry = textOr(raw) || null;
        else if (field.sourceKey === "companySize")
          contactData.companySize = textOr(raw) || null;
        else if (field.sourceKey === "linkedin")
          contactData.linkedin = textOr(raw) || null;
        else if (field.sourceKey === "website")
          contactData.website = textOr(raw) || null;
        else if (field.sourceKey === "firstTouchSource")
          contactData.firstTouchSource = textOr(raw) || null;
        else if (field.sourceKey === "lastTouchSource")
          contactData.lastTouchSource = textOr(raw) || null;
        else if (field.sourceKey === "subBrand")
          contactData.subBrand = textOr(raw) || null;
        else if (field.sourceKey === "treatmentOfInterest")
          contactData.treatmentOfInterest = textOr(raw) || null;
        else if (field.sourceKey === "stateCode")
          contactData.stateCode = textOr(raw) || null;
        else if (field.sourceKey === "billingStateCode")
          contactData.billingStateCode = textOr(raw) || null;
        else if (field.sourceKey === "gst")
          contactData.gst = textOr(raw) || null;
        else if (field.sourceKey === "birthDate") {
          const birthDate = new Date(raw);

          if (!Number.isNaN(birthDate.getTime()))
            contactData.birthDate = birthDate;
        } else if (field.sourceKey === "anniversary") {
          const anniversary = new Date(raw);

          if (!Number.isNaN(anniversary.getTime()))
            contactData.anniversary = anniversary;
        }
      } else if (field.sourceKind === "custom") {
        payload[`custom:${field.sourceKey}`] = raw == null ? null : raw;
      }
    }

    delete contactData._firstName;
    delete contactData._lastName;

    // Keep the standard UTM fields at the top level of the saved form
    // payload. They are also retained under _meta.tracking and on the
    // Touchpoint, but consumers of WebFormSubmission.payloadJson expect the
    // submitted values alongside the other form fields.
    if (hasSubmittedUtm) {
      payload.utm_source = submittedUtm.source || null;
      payload.utm_medium = submittedUtm.medium || null;
      payload.utm_campaign = submittedUtm.campaign || null;
      payload.utm_id = textOr(trackingMetadata?.utm_id) || null;
      payload.utm_term = submittedUtm.term || null;
      payload.utm_content = submittedUtm.content || null;
    }

    if (missing.length) {
      return res.status(400).json({
        error: `Missing required fields: ${missing.join(", ")}`,

        code: "MISSING_REQUIRED_FIELDS",
      });
    }

    if (Object.keys(invalidFieldTypes).length) {
      const details = Object.values(invalidFieldTypes).join("\n");
      return res.status(400).json({
        error: details,
        code: "INVALID_FIELD_TYPES",
        fields: invalidFieldTypes,
      });
    }

    contactData.name = textOr(
      contactData.name,
      contactData.email || contactData.phone || form.name || "Web form lead",
    );

    // Validate canonical contact fields before creating/updating a lead.
    // Keep this at the API boundary so browser-side validation cannot be
    // bypassed by direct form submissions.
    const nameValue = String(contactData.name || "").trim();
    const emailValue = String(contactData.email || "").trim().toLowerCase();
    const phoneValue = String(contactData.phone || "").trim();
    const whatsappSameAsPhone = isTruthyValue("checkbox", body.whatsappSameAsPhone);
    const whatsappPhoneValue = String(body.whatsappPhone || "").trim();
    const whatsappWasSubmitted =
      Object.prototype.hasOwnProperty.call(body, "whatsappSameAsPhone") ||
      Object.prototype.hasOwnProperty.call(body, "whatsappPhone") ||
      Object.prototype.hasOwnProperty.call(body, "whatsappPhoneCountry");
    const companyValue = String(contactData.company || "").trim();
    const supportsAdvancedFeatures = supportsAdvancedWebFormFeatures(formScope);
    const fieldErrors = {};
    if (nameValue && (nameValue.length < 2 || nameValue.length > 100 || !/^[\p{L}][\p{L}\s.'-]*$/u.test(nameValue))) {
      fieldErrors.name = "Enter a valid name using letters, spaces, hyphens, or apostrophes";
    }
    if (emailValue && supportsAdvancedFeatures) {
      const emailResult = await validateEmail(emailValue, settings);
      if (!emailResult.valid) fieldErrors.email = emailResult.message;
    } else if (emailValue && !validSyntax(emailValue)) {
      fieldErrors.email = "Enter a valid email address";
    }
    if (phoneValue && supportsAdvancedFeatures) {
      const submittedPhoneCountry = `+${String(req.body.phoneCountry || "").replace(/\D/g, "")}`;
      if (!settings.phoneAllowAllCountries && settings.phoneAllowedCountries.length && !settings.phoneAllowedCountries.includes(submittedPhoneCountry)) {
        fieldErrors.phone = "Please select an allowed country code";
      }
      const normalizedGenericPhone = isValidGenericPhone(
        phoneValue,
        req.body.phoneCountry,
      );
      const phoneLengthError = genericPhoneLengthError(phoneValue, submittedPhoneCountry);
      if (normalizedGenericPhone && !phoneLengthError) contactData.phone = normalizedGenericPhone;
      else fieldErrors.phone = phoneLengthError || "Enter a valid international phone number with country code, for example +919876543210";
    } else if (phoneValue) {
      const digits = phoneValue.replace(/\D/g, "");
      if (!/^[+\d][\d\s().-]*$/.test(phoneValue) || digits.length < 7 || digits.length > 15) {
        fieldErrors.phone = "Enter a valid phone number with 7-15 digits";
      }
    }
    if (formScope === "generic" && whatsappWasSubmitted) {
      const whatsappPhoneCountry = String(body.whatsappPhoneCountry || body.phoneCountry || "").trim();
      if (whatsappSameAsPhone && contactData.phone) {
        contactData.whatsappPhone = contactData.phone;
      } else if (whatsappPhoneValue) {
        if (whatsappPhoneCountry && !settings.phoneAllowAllCountries && settings.phoneAllowedCountries.length && !settings.phoneAllowedCountries.includes(whatsappPhoneCountry)) {
          fieldErrors.whatsappPhone = "Please select an allowed country code";
        } else if (!/^[+\d\s().-]+$/.test(whatsappPhoneValue)) {
          fieldErrors.whatsappPhone = "Only numbers are allowed.";
        } else {
          const whatsappLengthError = genericPhoneLengthError(whatsappPhoneValue, whatsappPhoneCountry);
          const normalizedWhatsappPhone = normalizeGenericPhone(
            whatsappPhoneValue,
            whatsappPhoneCountry,
          );
          if (normalizedWhatsappPhone && !whatsappLengthError) contactData.whatsappPhone = normalizedWhatsappPhone;
          else fieldErrors.whatsappPhone = whatsappLengthError || "Enter a valid international WhatsApp number with country code, for example +919876543210";
        }
      }
    }
    if (companyValue && (companyValue.length < 2 || companyValue.length > 150 || !/[\p{L}]/u.test(companyValue))) {
      fieldErrors.company = "Enter a valid company name";
    }
    if (Object.keys(fieldErrors).length) {
      const details = Object.entries(fieldErrors).map(([field, message]) => `${field[0].toUpperCase()}${field.slice(1)}: ${message}`).join("\n");
      return res.status(400).json({ error: details, code: "INVALID_CONTACT_FIELDS", fields: fieldErrors });
    }

    if (emailValue) contactData.email = emailValue;

    if (contactData.email === "") contactData.email = null;

    if (contactData.phone === "") contactData.phone = null;

    if (contactData.company === "") contactData.company = null;

    if (contactData.title === "") contactData.title = null;

    // Generic CRM persists the automation-compatible backend value `Lead`;
    // the frontend presents that value as `New`.
    if (formScope === "generic") contactData.status = "Lead";
    else if (String(contactData.status || "").toLowerCase() === "lead")
      contactData.status = "Lead";

    if (contactData.source === "")
      contactData.source = formScope === "travel" ? "inbound:web_form" : "website-form";

    submitStage = "validate_assignee";

    if (contactData.assignedToId) {
      const assignee = await prisma.user.findFirst({
        where: {
          id: contactData.assignedToId,
          tenantId: form.tenantId,
          deactivatedAt: null,
        },
      });

      if (!assignee) delete contactData.assignedToId;
    }

    // Auto-assign new Leads to a matching Callified campaign based on the
    // tenant's rule configuration when no campaign was supplied explicitly.
    // Mirrors the logic in contacts.js and external.js.
    // Public forms are also consumed by hand-written/legacy pages. Treat the
    // status value case-insensitively at this boundary so a hidden `lead`
    // field cannot bypass campaign assignment; persistence stays canonical.
    if (formScope === "generic" && contactData.status === "Lead" && contactData.callifiedCampaignId == null) {
      try {
        const matchedCampaignId = await evaluateAutoCampaignRules(
          form.tenantId,
          { ...contactData, webForm: form.name },
          customFieldValues,
        );
        if (matchedCampaignId) {
          contactData.callifiedCampaignId = matchedCampaignId;
        }
      } catch (e) {
        console.error("[web_forms] auto-campaign rule evaluation failed:", e.message);
      }
    }

    let tenantCurrency = "USD";

    if (settings.createDeal) {
      submitStage = "load_tenant_currency";

      const tenant = await prisma.tenant.findUnique({
        where: { id: form.tenantId },

        select: { defaultCurrency: true },
      });

      tenantCurrency = tenant?.defaultCurrency || "USD";
    }

    let contact = null;
    let createdNewContact = false;

    const rejectRepeatedEmail = async () => {
      const submittedAt = new Date();
      const message = "This email has already been submitted. Please use a different email address.";
      await notifyAdminsOfRepeatedWebFormSubmission({
        tenantId: form.tenantId,
        contact,
        form,
        submittedAt,
        io: req.io,
      });
      return res.status(409).json({
        success: false,
        duplicate: true,
        code: "EMAIL_ALREADY_REGISTERED",
        error: message,
        message,
        fields: { email: message },
      });
    };

    submitStage = "find_existing_contact";

    if (contactData.email) {
      contact = await prisma.contact.findFirst({
        where: { tenantId: form.tenantId, email: contactData.email },
      });
      if (contact) return rejectRepeatedEmail();
    }

    // Backfill Callified campaign on existing leads when a form re-submission
    // now matches an auto-campaign rule.
    if (formScope === "generic" && contact && String(contact.status || "").toLowerCase() === "lead" && contact.callifiedCampaignId == null && contactData.callifiedCampaignId != null) {
      contact = await prisma.contact.update({
        where: { id: contact.id },
        data: { callifiedCampaignId: contactData.callifiedCampaignId },
      });
    }

    if (!contact) {
      submitStage = "create_contact";
      createdNewContact = true;

      try {
        contact = await prisma.contact.create({
          data: {
            ...contactData,

            tenantId: form.tenantId,
          },
        });
      } catch (err) {
        if (err?.code === "P2002" && contactData.email) {
          contact = await prisma.contact.findFirst({
            where: { tenantId: form.tenantId, email: contactData.email },
          });
          if (contact) return rejectRepeatedEmail();
        }

        if (!contact) throw err;
      }
    }

    if (!createdNewContact && formScope === "generic" && Object.prototype.hasOwnProperty.call(contactData, "whatsappPhone") && contact.whatsappPhone !== contactData.whatsappPhone) {
      contact = await prisma.contact.update({
        where: { id: contact.id },
        data: { whatsappPhone: contactData.whatsappPhone },
      });
    }

    if (!createdNewContact && hasSubmittedUtm) {
      contact = await prisma.contact.update({
        where: { id: contact.id },
        data: {
          medium: submittedUtm.medium || contact.medium || null,
          lastTouchSource: submittedUtm.source || contact.lastTouchSource || null,
          ...(contact.firstTouchSource ? {} : { firstTouchSource: submittedUtm.source || null }),
        },
      });
    }

    if (hasSubmittedUtm) {
      try {
        await prisma.touchpoint.create({
          data: {
            contactId: contact.id,
            tenantId: form.tenantId,
            channel: submittedUtm.medium || "web",
            source: submittedUtm.source || null,
            medium: submittedUtm.medium || null,
            utmCampaign: submittedUtm.campaign || null,
            utmTerm: submittedUtm.term || null,
            utmContent: submittedUtm.content || null,
            url: trackingMetadata?.pageUrl || null,
            landingPage: trackingMetadata?.landingPageUrl || trackingMetadata?.pageUrl || null,
            firstTouchAt: contact.firstTouchSource === submittedUtm.source ? new Date() : null,
          },
        });
      } catch (error) {
        // Attribution must not make an otherwise valid lead submission fail.
        console.error("[web_forms] touchpoint create failed:", error?.message);
      }
    }

    submitStage = "write_custom_fields";

    if (formScope === "generic" && Object.keys(customFieldValues).length) {
      await writeLeadCustomFieldValues(
        contact.id,
        form.tenantId,
        customFieldValues,
      );
    }

    // Auto-dial newly-created web-form Leads that have a Callified campaign + phone
    // when the tenant has enabled auto-dial for new leads. Mirrors external.js.
    if (formScope === "generic" && contact.status === "Lead" && contact.callifiedCampaignId && contact.phone) {
      try {
        const autoDialEnabled = await getSetting(contact.tenantId, KEYS.CALLIFIED_AUTO_DIAL_NEW_LEADS_ENABLED, {
          coerce: (v) => String(v).toLowerCase() !== "false",
        });
        if (autoDialEnabled) {
          const { enqueue } = require("../lib/callifiedAutoDialQueue");
          enqueue({
            tenantId: contact.tenantId,
            contactId: contact.id,
            campaignId: contact.callifiedCampaignId,
            userId: null,
          });
        }
      } catch (_e) {
        console.error("[web_forms] auto-dial enqueue failed:", _e && _e.message);
      }
    }

    let deal = null;

    if (settings.createDeal) {
      submitStage = "create_deal";

      deal = await prisma.deal.create({
        data: {
          title: `${contact.name} - ${form.name}`,

          stage: "lead",

          amount: 0,

          currency: tenantCurrency,

          contactId: contact.id,

          tenantId: form.tenantId,
        },
      });
    }

    submitStage = "save_attachments";

    if (fileRecords.length) {
      for (const file of fileRecords) {
        file.url = await s3Service.uploadFile(
          file.buffer,
          file.filename,
          file.mimeType,
          `web-forms/${formScope}/${form.tenantId}/attachments`,
          { contentDisposition: uploadContentDisposition(file.originalName) },
        );
        if (!file.url || typeof file.url !== "string") {
          throw new Error("Attachment storage returned an invalid URL");
        }
        persistedUploadUrls.push(file.url);
        await prisma.contactAttachment.create({
          data: {
            filename: file.originalName || file.filename,

            fileUrl: file.url,

            fileSize: file.size || null,

            mimeType: file.mimeType || null,

            contactId: contact.id,

            tenantId: form.tenantId,
          },
        });
      }
    }

    submitStage = "create_submission";

    const submission = await prisma.webFormSubmission.create({
      data: {
        webFormId: form.id,

        scope: form.scope || "generic",

        contactId: contact.id,

        payloadJson: JSON.stringify({
          ...payload,

          _meta: {
            sourceUrl: textOr(
              req.get("referer"),
              textOr(req.get("origin"), null),
            ),

            userAgent: textOr(req.get("user-agent"), null),
            ...(trackingMetadata ? { tracking: trackingMetadata } : {}),
          },
        }),

        filesJson: fileRecords.length
          ? JSON.stringify(fileRecords.map(({ buffer: _buffer, ...file }) => file))
          : null,

        sourceUrl: textOr(req.get("referer"), textOr(req.get("origin"), null)),

        tenantId: form.tenantId,
      },
    });

    // Generic CRM workflows must run from the real form submission, not only
    // from the builder's Test button. New leads emit contact.created; a repeat
    // submission for an existing lead emits contact.updated. Campaigns remain
    // creation-only because their listener subscribes to contact.created.
    if (formScope === "generic") {
      try {
        await require("../lib/eventBus").emitEvent(
          createdNewContact ? "contact.created" : "contact.updated",
          genericWebFormWorkflowPayload({
            contact,
            form,
            submission,
            payload,
            customFieldValues,
            trackingMetadata,
          }),
          form.tenantId,
          req.io,
        );
      } catch (eventError) {
        console.error("[web_forms] Generic contact workflow event failed:", eventError.message);
      }
    } else if (formScope === "travel" && createdNewContact) {
      try {
        await require("../lib/eventBus").emitEvent(
          "contact.created",
          {
            contactId: contact.id,
            name: contact.name,
            email: contact.email,
            phone: contact.phone,
            status: contact.status,
            source: contact.source,
            subBrand: contact.subBrand || null,
          },
          form.tenantId,
          req.io,
        );
      } catch (eventError) {
        console.error("[web_forms] Travel contact welcome event failed:", eventError.message);
      }
    }

    // Public web-form submissions create contacts directly instead of going
    // through POST /api/contacts. Keep Admin/Owner lead notifications
    // consistent across both creation paths.
    if (createdNewContact && String(contact.status || "").toLowerCase() === "lead") {
      await notifyAdminsOfNewLead({
        tenantId: form.tenantId,
        contact,
        io: req.io,
      });
    }

    submitStage = "send_notification";

    if (formScope === "generic" && settings.notificationEnabled && settings.notificationEmail) {
      const fieldLines = fields
        .filter((field) => !field.hidden)
        .map((field) => {
          if (field.fieldType === "file") {
            const names = fileRecords
              .filter((file) => file.fieldKey === field.sourceKey)
              .map((file) => file.originalName || file.filename);
            return `${field.label || field.sourceKey}: ${names.join(", ")}`;
          }
          return `${field.label || field.sourceKey}: ${notificationValue(payload[field.sourceKey])}`;
        });

      const attachments = fileRecords
        .map((file) => {
          try {
            if (!file.filename || !Buffer.isBuffer(file.buffer)) return null;
            return {
              filename: file.originalName || file.filename,
              type: file.mimeType || "application/octet-stream",
              content: file.buffer.toString("base64"),
            };
          } catch (_error) {
            return null;
          }
        })
        .filter(Boolean);

      const lines = [
        `New web form submission: ${form.name}`,

        `Form slug: ${form.slug}`,

        "",

        ...fieldLines,

        `Submission ID: ${submission.id}`,

        `View public form: ${`${req.protocol}://${req.get("host")}/api/forms/public/${form.slug}?scope=${encodeURIComponent(form.scope || "generic")}`}`,
      ].filter(Boolean);

      sendEmail({
        to: settings.notificationEmail,

        subject: `New web form submission: ${form.name}`,

        text: lines.join("\n"),

        attachments,
      }).catch(() => {});
    }

    const response = {
      success: true,

      submissionId: submission.id,

      contactId: contact.id,

      dealId: deal ? deal.id : null,

      message: settings.successMessage,
    };

    // Contact notifications are independently selectable and best-effort.
    // Provider availability must never make lead creation fail.
    response.contactNotifications = await sendContactNotifications({
      form,
      settings,
    contact,
    submissionId: submission.id,
    isNewContact: createdNewContact,
    request: req,
    });
    if (response.contactNotifications.whatsapp) {
      response.whatsapp = response.contactNotifications.whatsapp;
    }

    if (settings.afterSubmitAction === "redirect" && settings.redirectUrl) {
      response.redirectUrl = settings.redirectUrl;
    }

    return res.status(201).json(response);
  } catch (err) {
    await Promise.allSettled(
      persistedUploadUrls.map((url) => deleteStoredUpload(url)),
    );
    console.error("[web-forms/public] submit error:", {
      stage: submitStage,
      message: err && err.message,
      code: err && err.code,
      meta: err && err.meta,
    });

    res.status(500).json({
      error: "Failed to submit form",
      code: "WEB_FORM_SUBMIT_FAILED",
      stage: submitStage,
    });
  }
});

// Authenticated CRUD -------------------------------------------------------

router.get("/folders", verifyToken, async (req, res) => {
  try {
    if (req.user?.vertical && req.user.vertical !== "generic") return res.status(404).json({ error: "Folders are only available for Generic CRM" });
    if (requestedScope(req) !== "generic") return res.status(404).json({ error: "Folders are only available for Generic forms" });
    const folders = await prisma.webFormFolder.findMany({
      where: { tenantId: req.user.tenantId, scope: requestedScope(req) },
      orderBy: [{ name: "asc" }, { id: "asc" }],
    });
    res.json(folders);
  } catch (err) {
    console.error("[web-forms] folder list error:", err && err.message);
    res.status(err.statusCode || 500).json({ error: err.statusCode ? err.message : "Failed to load folders" });
  }
});

router.post("/folders", verifyToken, async (req, res) => {
  try {
    if (req.user?.vertical && req.user.vertical !== "generic") return res.status(404).json({ error: "Folders are only available for Generic CRM" });
    if (requestedScope(req) !== "generic") return res.status(404).json({ error: "Folders are only available for Generic forms" });
    const name = String(req.body?.name || "").trim();
    if (!name || name.length > 100) return res.status(400).json({ error: "Folder name must be 1–100 characters", code: "INVALID_FOLDER_NAME" });
    const folder = await prisma.webFormFolder.create({
      data: { tenantId: req.user.tenantId, scope: requestedScope(req), name },
    });
    res.status(201).json(folder);
  } catch (err) {
    if (err.code === "P2002") return res.status(409).json({ error: "A folder with this name already exists", code: "FOLDER_EXISTS" });
    console.error("[web-forms] folder create error:", err && err.message);
    res.status(err.statusCode || 500).json({ error: err.statusCode ? err.message : "Failed to create folder" });
  }
});

router.put("/folders/:id", verifyToken, async (req, res) => {
  try {
    if (req.user?.vertical && req.user.vertical !== "generic") return res.status(404).json({ error: "Folders are only available for Generic CRM" });
    if (requestedScope(req) !== "generic") return res.status(404).json({ error: "Folders are only available for Generic forms" });
    const id = Number(req.params.id);
    const scope = requestedScope(req);
    const name = String(req.body?.name || "").trim();
    if (!Number.isInteger(id) || id <= 0 || !name || name.length > 100) return res.status(400).json({ error: "Invalid folder", code: "INVALID_FOLDER" });
    const existing = await prisma.webFormFolder.findFirst({ where: { id, tenantId: req.user.tenantId, scope } });
    if (!existing) return res.status(404).json({ error: "Folder not found", code: "FOLDER_NOT_FOUND" });
    const folder = await prisma.webFormFolder.update({ where: { id }, data: { name } });
    res.json(folder);
  } catch (err) {
    if (err.code === "P2002") return res.status(409).json({ error: "A folder with this name already exists", code: "FOLDER_EXISTS" });
    console.error("[web-forms] folder update error:", err && err.message);
    res.status(err.statusCode || 500).json({ error: err.statusCode ? err.message : "Failed to rename folder" });
  }
});

router.delete("/folders/:id", verifyToken, async (req, res) => {
  try {
    if (req.user?.vertical && req.user.vertical !== "generic") return res.status(404).json({ error: "Folders are only available for Generic CRM" });
    if (requestedScope(req) !== "generic") return res.status(404).json({ error: "Folders are only available for Generic forms" });
    const id = Number(req.params.id);
    const scope = requestedScope(req);
    if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: "Invalid folder id", code: "INVALID_FOLDER_ID" });
    const existing = await prisma.webFormFolder.findFirst({ where: { id, tenantId: req.user.tenantId, scope } });
    if (!existing) return res.status(404).json({ error: "Folder not found", code: "FOLDER_NOT_FOUND" });
    if (req.body?.deleteForms === true) {
      const deletedForms = await prisma.$transaction(async (tx) => {
        const result = await tx.webForm.deleteMany({ where: { folderId: id, tenantId: req.user.tenantId, scope } });
        await tx.webFormFolder.delete({ where: { id: existing.id } });
        return result.count;
      });
      return res.json({ success: true, deletedForms });
    }
    await prisma.webFormFolder.delete({ where: { id } });
    res.json({ success: true, deletedForms: 0 });
  } catch (err) {
    console.error("[web-forms] folder delete error:", err && err.message);
    res.status(err.statusCode || 500).json({ error: err.statusCode ? err.message : "Failed to delete folder" });
  }
});

router.put("/:id/folder", verifyToken, async (req, res) => {
  try {
    if (req.user?.vertical && req.user.vertical !== "generic") return res.status(404).json({ error: "Folders are only available for Generic CRM" });
    if (requestedScope(req) !== "generic") return res.status(404).json({ error: "Folders are only available for Generic forms" });
    const id = Number(req.params.id);
    const scope = requestedScope(req);
    if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: "Invalid form id", code: "INVALID_FORM_ID" });
    const form = await prisma.webForm.findFirst({ where: { id, tenantId: req.user.tenantId, scope } });
    if (!form) return res.status(404).json({ error: "Form not found", code: "FORM_NOT_FOUND" });
    const folderId = req.body?.folderId == null ? null : Number(req.body.folderId);
    if (folderId !== null) {
      if (!Number.isInteger(folderId) || folderId <= 0) return res.status(400).json({ error: "Invalid folder id", code: "INVALID_FOLDER_ID" });
      const folder = await prisma.webFormFolder.findFirst({ where: { id: folderId, tenantId: req.user.tenantId, scope } });
      if (!folder) return res.status(404).json({ error: "Folder not found", code: "FOLDER_NOT_FOUND" });
    }
    const updated = await prisma.webForm.update({ where: { id }, data: { folderId } });
    res.json({ id: updated.id, folderId: updated.folderId });
  } catch (err) {
    console.error("[web-forms] move error:", err && err.message);
    res.status(err.statusCode || 500).json({ error: err.statusCode ? err.message : "Failed to move form" });
  }
});

router.get("/", verifyToken, async (req, res) => {
  try {
    const scope = requestedScope(req);
    // Web forms remain tenant-owned. Cross-organisation landing selection is
    // handled by landing-form-config and must never copy or expose another
    // organisation's forms in this tenant's CRUD list.
    res.json(await listWithCounts(req.user.tenantId, scope));
  } catch (err) {
    console.error("[web-forms] list error:", err && err.message);

    res.status(err.statusCode || 500).json({
      error: err.statusCode ? err.message : "Failed to load forms",
      ...(err.code ? { code: err.code } : {}),
    });
  }
});

router.post("/", verifyToken, async (req, res) => {
  try {
    const body = req.body || {};
    const scope = requestedScope(req, body.scope);

    const name = textOr(body.name);

    if (!name) {
      return res
        .status(400)
        .json({ error: "name is required", code: "NAME_REQUIRED" });
    }

    const duplicateName = await findDuplicateFormName(
      req.user.tenantId,
      scope,
      name,
    );
    if (duplicateName) {
      return res.status(409).json({
        error: "A web form with this name already exists",
        code: "FORM_NAME_EXISTS",
      });
    }

    const slug = await ensureUniqueSlug(body.slug || name, scope);
    const folderId = body.folderId == null ? null : Number(body.folderId);
    if ((scope !== "generic" || (req.user?.vertical && req.user.vertical !== "generic")) && folderId !== null) return res.status(400).json({ error: "Folders are only available for Generic CRM", code: "INVALID_FOLDER_SCOPE" });
    if (folderId !== null) {
      if (!Number.isInteger(folderId) || folderId <= 0) return res.status(400).json({ error: "Invalid folder id", code: "INVALID_FOLDER_ID" });
      const folder = await prisma.webFormFolder.findFirst({ where: { id: folderId, tenantId: req.user.tenantId, scope } });
      if (!folder) return res.status(404).json({ error: "Folder not found", code: "FOLDER_NOT_FOUND" });
    }
    const leadFieldDefinitions = body.fields !== undefined
      ? await loadLeadFieldDefinitions(req.user.tenantId)
      : [];

    const form = await prisma.webForm.create({
      data: {
        tenantId: req.user.tenantId,

        scope,
        folderId,

        createdByUserId: req.user.userId,

        name,

        slug,

        description: textOr(body.description),

        isActive: body.isActive !== false,

        fieldsJson: JSON.stringify(normalizeFields(body.fields, scope, leadFieldDefinitions)),

        styleJson: JSON.stringify(normalizeStyle(body.style)),

        settingsJson: JSON.stringify(normalizeSettings(body.settings)),
      },
    });

    res
      .status(201)
      .json(shapeForm(form, 0, `${req.protocol}://${req.get("host")}`));
  } catch (err) {
    console.error("[web-forms] create error:", err && err.message);

    res.status(err.statusCode || 500).json({
      error: err.statusCode ? err.message : "Failed to create form",
      ...(err.code ? { code: err.code } : {}),
    });
  }
});

// Travel Web Forms builder logo upload. This is intentionally travel-scoped:
// the generic CRM builder keeps its existing local-preview behaviour. The
// shared storage service selects OCS automatically when OCI_* credentials are
// configured, otherwise it uses the existing local-development fallback.
router.post("/logo-upload", verifyToken, uploadLogoOrReject, async (req, res) => {
  try {
    requestedScope(req);
    if (!req.file) {
      return res.status(400).json({ error: "No logo image provided", code: "LOGO_REQUIRED" });
    }

    const url = await s3Service.uploadImage(
      req.file.buffer,
      req.file.originalname,
      req.file.mimetype,
      `travel/web-forms/${req.user.tenantId}/logos`,
    );
    return res.status(201).json({
      url,
      originalName: req.file.originalname,
      mimeType: req.file.mimetype,
      size: req.file.size,
      storage: s3Service.isOciUrl(url) ? "ocs" : (s3Service.isLocalUrl(url) ? "local" : "s3"),
    });
  } catch (err) {
    console.error("[web-forms] logo upload error:", err && err.message);
    return res.status(err.statusCode || 500).json({
      error: err.statusCode ? err.message : "Failed to upload form logo",
      code: err.code || "FORM_LOGO_UPLOAD_FAILED",
    });
  }
});

// Generic CRM web-form logo upload. This keeps the existing Generic editor
// behavior scoped to cloud/local object storage without changing Travel's
// upload route or Wellness's data-URL behavior.
router.post("/generic-logo-upload", verifyToken, uploadLogoOrReject, async (req, res) => {
  try {
    requestedScope(req);
    if (!req.file) {
      return res.status(400).json({ error: "No logo image provided", code: "LOGO_REQUIRED" });
    }

    const url = await s3Service.uploadImage(
      req.file.buffer,
      req.file.originalname,
      req.file.mimetype,
      `generic/web-forms/${req.user.tenantId}/logos`,
    );
    return res.status(201).json({
      url,
      originalName: req.file.originalname,
      mimeType: req.file.mimetype,
      size: req.file.size,
      storage: s3Service.isOciUrl(url) ? "ocs" : (s3Service.isLocalUrl(url) ? "local" : "s3"),
    });
  } catch (err) {
    console.error("[web-forms] generic logo upload error:", err && err.message);
    return res.status(err.statusCode || 500).json({
      error: err.statusCode ? err.message : "Failed to upload form logo",
      code: err.code || "FORM_LOGO_UPLOAD_FAILED",
    });
  }
});

async function exportWebFormLeads(req, res, format) {
  try {
    if ((req.user.vertical || "generic") !== "generic" || requestedScope(req) !== "generic") {
      return res.status(403).json({ error: "Only available in Generic CRM", code: "FORM_SCOPE_FORBIDDEN" });
    }
    const id = Number(req.params.id);
    if (!Number.isSafeInteger(id) || id <= 0) {
      return res.status(400).json({ error: "Invalid form id", code: "INVALID_FORM_ID" });
    }
    const tenantId = req.user.tenantId;
    const form = await prisma.webForm.findFirst({
      where: { id, tenantId, scope: "generic" },
      include: { tenant: { select: { locale: true } } },
    });
    if (!form) return res.status(404).json({ error: "Form not found", code: "FORM_NOT_FOUND" });

    const fields = normalizeFields(form.fieldsJson, form.scope || "generic");
    const locale = form.tenant?.locale || "en-US";
    const timeZone = await getGenericCrmTimezone(tenantId);
    const leadFieldConfigColumns = (await getLeadFieldConfigColumns("leads", tenantId, "generic"))
      .filter((column) => column.key !== "actions");
    const trackingKeys = new Set([
      "pageUrl", "pageTitle", "pageSource", "referrerUrl", "landingPageUrl", "currentDomain",
      "formName", "location", "utm_source", "utm_medium", "utm_campaign", "utm_id", "utm_term",
      "utm_content", "gclid", "gbraid", "wbraid", "fbclid", "fbc", "fbp", "campaign_id",
      "adset_id", "ad_id", "campaign_name", "adset_name", "ad_name", "placement", "site_source_name",
      "submittedAt", "browser", "operatingSystem", "deviceType",
    ]);
    const leadFieldValue = ({ payload, contact, submittedAt }, key) => {
      if (key === "webForm") return form.name;
      if (key === "createdAt") return exportTimestamp(contact?.createdAt || submittedAt, locale, timeZone);
      if (key === "lastUpdated") return exportTimestamp(contact?.updatedAt || submittedAt, locale, timeZone);
      const customKey = key.startsWith("cf_") ? key.slice(3) : null;
      if (customKey) {
        const customValue = contact?.leadCustomFieldValues?.find((value) => value.field?.fieldKey === customKey);
        if (customValue) {
          if (customValue.field.fieldType === "number") return customValue.valueNumber ?? "";
          if (customValue.field.fieldType === "date") return customValue.valueDate?.toISOString().slice(0, 10) || "";
          if (customValue.field.fieldType === "checkbox") return customValue.valueBool ?? "";
          if (customValue.field.fieldType === "multiselect") {
            const values = parseJson(customValue.valueText, customValue.valueText || "");
            return Array.isArray(values) ? values.join(", ") : values;
          }
          return customValue.valueText ?? "";
        }
        return payload[`custom:${customKey}`] ?? payload[customKey] ?? "";
      }
      const nameParts = String(contact?.name || payload.name || "").trim().split(/\s+/).filter(Boolean);
      if (key === "firstName") return nameParts[0] || "";
      if (key === "lastName") return nameParts.slice(1).join(" ");
      if (key === "assignedTo") return contact?.assignedTo?.name || contact?.assignedTo?.email || "";
      if (key === "createdBy") return contact?.createdBy?.name || contact?.createdBy?.email || contact?.createdById || "";
      if (key === "updatedBy") return contact?.updatedBy?.name || contact?.updatedBy?.email || contact?.updatedById || "";
      if (key === "tags") {
        const tags = parseJson(contact?.tagsJson, []);
        return Array.isArray(tags) ? tags.join(", ") : "";
      }
      if (key === "source") return payload.source || contact?.source || "website-form";
      if (key === "campaign") return contact?.callifiedCampaignId || "";
      if (key === "callStatus") return contact?.callifiedLeadStatus || "New";
      if (trackingKeys.has(key)) {
        const tracking = payload?._meta?.tracking || {};
        return tracking[key] || (key === "submittedAt" ? submittedAt : "");
      }
      const value = payload[key] ?? contact?.[key] ?? "";
      return value instanceof Date ? value.toISOString() : value;
    };
    const toExportColumn = (field) => ({
        key: `field:${field.id}`,
        label: field.label,
        isPhone: field.fieldType === "tel" || ["phone", "whatsappPhone"].includes(field.sourceKey),
        value: ({ payload, files }) => field.fieldType === "file"
          ? files
            .filter((file) => file.fieldKey === field.sourceKey)
            .map((file) => file.originalName)
            .filter(Boolean)
            .join("; ")
          : payload[field.sourceKind === "custom" ? `custom:${field.sourceKey}` : field.sourceKey] ?? "",
      });
    const webFormMetadataColumns = [
      { key: "webForm", label: "Web Form", value: () => form.name },
      { key: "createdAt", label: "Created", value: ({ createdAt }) => exportTimestamp(createdAt, locale, timeZone) },
      { key: "lastUpdated", label: "Last Updated", value: ({ updatedAt }) => exportTimestamp(updatedAt, locale, timeZone) },
    ];
    const webFormFieldColumns = fields.map(toExportColumn);
    const leadExportColumns = leadFieldConfigColumns.map((column) => ({
      key: column.key,
      label: column.label,
      isPhone: ["phone", "whatsappPhone"].includes(column.key),
      value: (row) => leadFieldValue(row, column.key),
    }));
    const exportColumns = [...webFormMetadataColumns, ...webFormFieldColumns, ...leadExportColumns];
    const defaultExportColumns = [...webFormFieldColumns, ...webFormMetadataColumns.slice(1)];
    const requestedColumnKeys = req.query.columns == null
      ? null
      : String(req.query.columns).split(",").map((key) => key.trim()).filter(Boolean);
    const exportColumnsByKey = new Map(exportColumns.map((column) => [column.key, column]));
    const selectedColumns = requestedColumnKeys === null
      ? defaultExportColumns
      : requestedColumnKeys.map((key) => exportColumnsByKey.get(key));
    if (requestedColumnKeys !== null && (!requestedColumnKeys.length || selectedColumns.some((column) => !column))) {
      return res.status(400).json({ error: "Invalid export columns", code: "INVALID_EXPORT_COLUMNS" });
    }
    const headers = selectedColumns.map((column) => column.label);
    const workbookRows = format === "xlsx" ? [] : null;
    if (format === "csv") {
      res.setHeader("Content-Type", "text/csv; charset=utf-8");
      res.setHeader("Content-Disposition", `attachment; filename="${webFormLeadsExportFilename(form, "csv")}"`);
      res.write(`\uFEFF${headers.map(csvCell).join(",")}\r\n`);
    }

    let cursorId = null;
    do {
      const submissions = await prisma.webFormSubmission.findMany({
        where: { tenantId, scope: "generic", webFormId: id },
        orderBy: [{ submittedAt: "desc" }, { id: "desc" }],
        take: 1000,
        ...(cursorId ? { cursor: { id: cursorId }, skip: 1 } : {}),
        select: {
          id: true,
          payloadJson: true,
          filesJson: true,
          submittedAt: true,
          contact: {
            select: {
              id: true,
              name: true,
              email: true,
              phone: true,
              whatsappPhone: true,
              company: true,
              title: true,
              status: true,
              lifecycleStageKey: true,
              source: true,
              medium: true,
              tagsJson: true,
              subBrand: true,
              aiScore: true,
              callifiedCampaignId: true,
              callifiedLeadStatus: true,
              industry: true,
              companySize: true,
              linkedin: true,
              website: true,
              treatmentOfInterest: true,
              birthDate: true,
              anniversary: true,
              gst: true,
              stateCode: true,
              billingStateCode: true,
              note: true,
              firstTouchSource: true,
              lastTouchSource: true,
              createdAt: true,
              updatedAt: true,
              createdById: true,
              updatedById: true,
              assignedTo: { select: { name: true, email: true } },
              createdBy: { select: { name: true, email: true } },
              updatedBy: { select: { name: true, email: true } },
              leadCustomFieldValues: {
                include: { field: { select: { fieldKey: true, fieldType: true } } },
              },
            },
          },
        },
      });
      for (const submission of submissions) {
        const payload = parseJson(submission.payloadJson, {}) || {};
        const files = parseJson(submission.filesJson, []) || [];
        const createdAt = submission.contact?.createdAt || submission.submittedAt;
        const updatedAt = submission.contact?.updatedAt || submission.submittedAt;
        const exportRow = { payload, files, createdAt, updatedAt, contact: submission.contact, submittedAt: submission.submittedAt };
        const row = selectedColumns.map((column) => column.value(exportRow));
        if (format === "xlsx") {
          workbookRows.push(row);
        } else if (!res.write(`${row.map((value, index) => {
          return selectedColumns[index].isPhone ? csvExcelTextCell(value) : csvCell(value);
        }).join(",")}\r\n`)) {
          await once(res, "drain");
        }
      }
      if (submissions.length < 1000) break;
      cursorId = submissions[submissions.length - 1].id;
    } while (cursorId);

    if (format === "xlsx") {
      const expandedRows = expandLongXlsxCells(headers, workbookRows);
      const sheet = XLSX.utils.aoa_to_sheet(expandedRows);
      sheet["!cols"] = expandedRows[0].map((header) => ({ wch: Math.max(14, Math.min(40, String(header).length + 4)) }));
      const workbook = XLSX.utils.book_new();
      XLSX.utils.book_append_sheet(workbook, sheet, "Leads");
      const buffer = XLSX.write(workbook, { type: "buffer", bookType: "xlsx" });
      res.setHeader("Content-Type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
      res.setHeader("Content-Disposition", `attachment; filename="${webFormLeadsExportFilename(form, "xlsx")}"`);
      return res.send(buffer);
    }
    return res.end();
  } catch (err) {
    if (res.headersSent) return res.destroy(err);
    return res.status(err.statusCode || 500).json({ error: err.statusCode ? err.message : "Failed to export form leads", code: err.code || "FORM_LEADS_EXPORT_FAILED" });
  }
}

router.get("/:id/leads/export.csv", verifyToken, (req, res) => exportWebFormLeads(req, res, "csv"));
router.get("/:id/leads/export.xlsx", verifyToken, (req, res) => exportWebFormLeads(req, res, "xlsx"));

router.get("/:id/leads", verifyToken, async (req, res) => {
  try {
    if ((req.user.vertical || "generic") !== "generic" || requestedScope(req) !== "generic") {
      return res.status(403).json({ error: "Only available in Generic CRM", code: "FORM_SCOPE_FORBIDDEN" });
    }
    const id = Number(req.params.id);
    if (!Number.isSafeInteger(id) || id <= 0) {
      return res.status(400).json({ error: "Invalid form id", code: "INVALID_FORM_ID" });
    }
    const tenantId = req.user.tenantId;
    const form = await prisma.webForm.findFirst({ where: { id, tenantId, scope: "generic" } });
    if (!form) return res.status(404).json({ error: "Form not found", code: "FORM_NOT_FOUND" });
    const page = Math.max(1, Math.min(1000000, parseInt(req.query.page, 10) || 1));
    const limit = Math.max(1, Math.min(100, parseInt(req.query.limit, 10) || 25));
    const search = String(req.query.search || "").trim().slice(0, 200);
    const fields = normalizeFields(form.fieldsJson, form.scope || "generic");
    const where = {
      tenantId, scope: "generic", webFormId: id,
      ...(search ? { OR: [
        { payloadJson: { contains: search } },
        { filesJson: { contains: search } },
        ...["name", "email", "phone", "company"].map((key) => ({ contact: { is: { [key]: { contains: search } } } })),
      ] } : {}),
    };
    const [total, submissions, duplicateCandidates] = await Promise.all([
      prisma.webFormSubmission.count({ where }),
      prisma.webFormSubmission.findMany({
        where, skip: (page - 1) * limit, take: limit,
        orderBy: [{ submittedAt: "desc" }, { id: "desc" }],
        select: { id: true, payloadJson: true, filesJson: true,
          submittedAt: true,
          contact: { select: { id: true, createdAt: true, updatedAt: true, deletedAt: true, status: true, assignedToId: true } } },
      }),
      prisma.webFormSubmission.findMany({
        where: { tenantId, scope: "generic", webFormId: id },
        select: { payloadJson: true, filesJson: true },
      }),
    ]);

    const normalizeDuplicateValue = (value) => {
      if (value == null) return "";
      if (Array.isArray(value)) {
        return value
          .map(normalizeDuplicateValue)
          .sort((left, right) => JSON.stringify(left).localeCompare(JSON.stringify(right)));
      }
      if (typeof value === "object") {
        return Object.fromEntries(
          Object.keys(value).sort().map((key) => [key, normalizeDuplicateValue(value[key])]),
        );
      }
      return String(value).trim();
    };
    const submissionValues = (row) => {
      const payload = parseJson(row.payloadJson, {}) || {};
      const files = parseJson(row.filesJson, []) || [];
      if (!fields.length) {
        return [normalizeDuplicateValue(payload), normalizeDuplicateValue(
          files.map((file) => file?.originalName).filter(Boolean),
        )];
      }
      return fields.map((field) => field.fieldType === "file"
        ? normalizeDuplicateValue(
            files.filter((file) => file.fieldKey === field.sourceKey).map((file) => file.originalName),
          )
        : normalizeDuplicateValue(
            payload[field.sourceKind === "custom" ? `custom:${field.sourceKey}` : field.sourceKey],
          ));
    };
    const duplicateFingerprint = (row) => JSON.stringify(submissionValues(row));
    const snapshotCounts = new Map();
    for (const row of duplicateCandidates) {
      const key = duplicateFingerprint(row);
      snapshotCounts.set(key, (snapshotCounts.get(key) || 0) + 1);
    }
    res.json({ fields, total, page, limit, leads: submissions.map((row) => {
      const payload = parseJson(row.payloadJson, {}) || {};
      const files = parseJson(row.filesJson, []) || [];
      const contact = row.contact;
      const canViewAllLeads = ["ADMIN", "MANAGER"].includes(req.user.role);
      // Generic Leads intentionally includes every CRM status. A submission
      // remains present in Leads after moving from New/Lead to Interested,
      // Qualified, Won, etc.; only a missing/deleted or inaccessible contact
      // should be presented as unavailable in the form-submissions modal.
      const isLead = Boolean(contact && !contact.deletedAt
        && (canViewAllLeads || Number(contact.assignedToId) === Number(req.user.userId)));
      const snapshotKey = duplicateFingerprint(row);
      return { id: row.id, contactId: contact?.id || null,
        createdAt: contact?.createdAt || row.submittedAt,
        updatedAt: contact?.updatedAt || row.submittedAt,
        deletedAt: contact?.deletedAt || null,
        isLead,
        isDuplicate: (snapshotCounts.get(snapshotKey) || 0) > 1,
        values: fields.map((field) => field.fieldType === "file"
          ? files.filter((file) => file.fieldKey === field.sourceKey).map((file) => file.originalName)
          : payload[field.sourceKind === "custom" ? `custom:${field.sourceKey}` : field.sourceKey] ?? null),
      };
    }) });
  } catch (err) {
    res.status(err.statusCode || 500).json({ error: err.statusCode ? err.message : "Failed to load form leads", code: err.code || "FORM_LEADS_FAILED" });
  }
});

router.get("/:id", verifyToken, async (req, res) => {
  try {
    const scope = requestedScope(req);
    const id = parseInt(req.params.id, 10);

    if (!Number.isFinite(id)) {
      return res
        .status(400)
        .json({ error: "Invalid form id", code: "INVALID_FORM_ID" });
    }

    const form = await prisma.webForm.findFirst({
      where: { id, tenantId: req.user.tenantId, scope },
    });

    if (!form)
      return res
        .status(404)
        .json({ error: "Form not found", code: "FORM_NOT_FOUND" });

    const trackingCookieDomain = scope === "generic"
      ? await resolveGenericTrackingCookieDomain(req.user.tenantId)
      : "";
    res.json(shapeForm(form, 0, `${req.protocol}://${req.get("host")}`, false, [], trackingCookieDomain));
  } catch (err) {
    console.error("[web-forms] get error:", err && err.message);

    res.status(err.statusCode || 500).json({
      error: err.statusCode ? err.message : "Failed to load form",
      ...(err.code ? { code: err.code } : {}),
    });
  }
});

router.put("/:id", verifyToken, async (req, res) => {
  try {
    const scope = requestedScope(req);
    const id = parseInt(req.params.id, 10);

    if (!Number.isFinite(id)) {
      return res
        .status(400)
        .json({ error: "Invalid form id", code: "INVALID_FORM_ID" });
    }

    const existing = await prisma.webForm.findFirst({
      where: { id, tenantId: req.user.tenantId, scope },
    });

    if (!existing)
      return res
        .status(404)
        .json({ error: "Form not found", code: "FORM_NOT_FOUND" });

    const body = req.body || {};

    const data = {};

    if (body.name !== undefined) {
      const name = String(body.name == null ? "" : body.name).trim();

      if (scope === "generic" && !name) {
        return res
          .status(400)
          .json({ error: "name is required", code: "NAME_REQUIRED" });
      }

      const duplicateName = await findDuplicateFormName(
        req.user.tenantId,
        scope,
        name,
        existing.id,
      );
      if (duplicateName) {
        return res.status(409).json({
          error: "A web form with this name already exists",
          code: "FORM_NAME_EXISTS",
        });
      }

      data.name = name;
    }

    if (body.slug !== undefined) {
      const slug = await ensureUniqueSlug(body.slug || existing.slug, scope, existing.id);

      data.slug = slug;
    }
    // NOTE: slug is intentionally NOT regenerated from name. Public share links
    // prefer the stable numeric id (see buildPublicUrl), and auto-regenerating
    // the slug on rename broke every previously shared URL.

    if (body.description !== undefined)
      data.description = textOr(body.description);

    if (body.isActive !== undefined) data.isActive = Boolean(body.isActive);

    if (body.fields !== undefined) {
      const leadFieldDefinitions = await loadLeadFieldDefinitions(req.user.tenantId);
      data.fieldsJson = JSON.stringify(normalizeFields(body.fields, scope, leadFieldDefinitions));
    }

    if (body.style !== undefined)
      data.styleJson = JSON.stringify(normalizeStyle(body.style));

    if (body.settings !== undefined)
      data.settingsJson = JSON.stringify(normalizeSettings(body.settings));

    const updated = await prisma.webForm.update({
      where: { id: existing.id },
      data,
    });

    res.json(
      shapeForm(
        updated,
        existing.submissionCount || 0,
        `${req.protocol}://${req.get("host")}`,
      ),
    );
  } catch (err) {
    console.error("[web-forms] update error:", err && err.message);

    res.status(err.statusCode || 500).json({
      error: err.statusCode ? err.message : "Failed to update form",
      ...(err.code ? { code: err.code } : {}),
    });
  }
});

router.delete("/:id", verifyToken, async (req, res) => {
  try {
    const scope = requestedScope(req);
    const id = parseInt(req.params.id, 10);

    if (!Number.isFinite(id)) {
      return res
        .status(400)
        .json({ error: "Invalid form id", code: "INVALID_FORM_ID" });
    }

    const existing = await prisma.webForm.findFirst({
      where: { id, tenantId: req.user.tenantId, scope },
    });

    if (!existing)
      return res
        .status(404)
        .json({ error: "Form not found", code: "FORM_NOT_FOUND" });

    await prisma.webForm.delete({ where: { id: existing.id } });

    res.json({ success: true });
  } catch (err) {
    console.error("[web-forms] delete error:", err && err.message);

    res.status(err.statusCode || 500).json({
      error: err.statusCode ? err.message : "Failed to delete form",
      ...(err.code ? { code: err.code } : {}),
    });
  }
});

module.exports = router;

module.exports.buildEmbedCode = buildEmbedCode;

module.exports.defaultFields = defaultFields;

module.exports.defaultStyle = defaultStyle;

module.exports.normalizeStyle = normalizeStyle;

module.exports.defaultSettings = defaultSettings;

module.exports.normalizeFields = normalizeFields;

module.exports.isConditionalFieldVisible = isConditionalFieldVisible;

module.exports.buildPublicFormPayload = buildPublicFormPayload;
