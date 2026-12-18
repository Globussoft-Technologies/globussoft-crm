// Wave 7 Agent A — CSV import/export framework (PRD Gap §10 item 3).
//
// Mounted at /api/csv. Endpoints:
//
//   GET    /services/export.csv             - all services for the tenant
//   POST   /services/import.csv             - upsert by name, idempotent
//   GET    /products/export.csv             - all products
//   POST   /products/import.csv             - upsert by sku || name
//   GET    /membership-plans/export.csv     - all membership plans
//   POST   /membership-plans/import.csv     - upsert by name
//   GET    /bookings/export.csv             - read-only export
//
// All endpoints:
//   - tenant-scoped via req.user.tenantId
//   - role gate: ADMIN | MANAGER (RBAC role) — operational + bulk; the
//     wellness-clinical roles (doctor / professional / telecaller) are
//     intentionally NOT trusted with bulk catalogue mutations.
//   - export: RFC4180-escaped, UTF-8 BOM via lib/csvHelpers.js
//   - import: per-row idempotent (re-running on the same CSV updates rows
//     by their natural key), per-row error report on failure. Generic contact
//     imports support up to 1,000,000 rows and 100 MB; catalogue imports keep
//     the smaller operational limit below.
//
// The import endpoints return a JSON body { imported, updated, skipped,
// errors: [{rowNumber, reason}] } so the frontend can render a per-row
// summary. A separate `errorReport=csv` query flag returns the error rows
// as a CSV body instead (Content-Disposition: attachment) for re-upload
// after fixes — matches the existing contacts.js import semantics.

const express = require("express");
const multer = require("multer");
const prisma = require("../lib/prisma");
const { writeAudit } = require("../lib/audit");
const { verifyToken } = require("../middleware/auth");
const { requireAnyPermission } = require("../middleware/requirePermission");
const {
  serializeRows,
  parseCsv,
  buildErrorReport,
  setCsvDownloadHeaders,
} = require("../lib/csvHelpers");
const { parseXlsxBuffer, toXlsxBuffer } = require("../lib/csvIO");
const { normalizePhoneValue, normalizeGenericCrmPhone } = require("../lib/phoneFormatting");
const { hardDeleteContact } = require("../lib/contactHardDelete");
const { sanitizeJsonForStringColumn } = require("../lib/sanitizeJson");
const { KEYS, getSetting, getGenericCrmTimezone } = require("../lib/tenantSettings");

const router = express.Router();

// 5 MB cap; multer holds the file in memory (small CSVs).
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 5 * 1024 * 1024 },
});

const CONTACT_IMPORT_MAX_BYTES = 100 * 1024 * 1024;
const contactUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: CONTACT_IMPORT_MAX_BYTES },
});

const MAX_IMPORT_ROWS = 5000;
const MAX_CONTACT_IMPORT_ROWS = 1_000_000;
const GENERIC_IMPORT_LIFECYCLE_MAP = new Map([
  ["lead", "new"],
  ["salesqualifiedlead", "qualified"],
  ["customer", "won"],
]);

function contactImportUpload(req, res, next) {
  const handler = req.user?.vertical === "generic" ? contactUpload : upload;
  return handler.single("file")(req, res, next);
}
const XLSX_CONTENT_TYPE = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
const tenantWhere = (req, extra = {}) => ({ tenantId: req.user.tenantId, ...extra });

// Keep the history endpoints compatible with a backend process that was
// started before the additive `columns` migration and is still using an older
// generated Prisma client. A normal deploy regenerates Prisma, but an old
// client must not take down the otherwise-successful import flow.
const hasGenericImportHistoryField = (fieldName) => {
  const fields = prisma._runtimeDataModel?.models?.GenericImportHistory?.fields;
  return !Array.isArray(fields) || fields.some((field) => field.name === fieldName);
};
const isMissingGenericImportColumnsError = (error) => (
  String(error?.message || "").includes("GenericImportHistory.columns")
  || String(error?.message || "").includes("Unknown field `columns`")
);

// CSV is shared by several pages, so authorization is capability-based rather
// than role-name-based. Leads and contacts intentionally share the contacts
// CSV surface: a custom Leads role must be able to use the same import/history
// endpoints without also needing an unrelated Contacts role.
const CONTACT_READ = requireAnyPermission([
  { module: "leads", action: "read" },
  { module: "contacts", action: "read" },
]);
const CONTACT_EXPORT = requireAnyPermission([
  { module: "leads", action: "export" },
  { module: "contacts", action: "export" },
]);
const CONTACT_WRITE = requireAnyPermission([
  { module: "leads", action: "write" },
  { module: "contacts", action: "write" },
]);
const SERVICES_READ = requireAnyPermission([{ module: "services", action: "read" }]);
const SERVICES_WRITE = requireAnyPermission([{ module: "services", action: "write" }]);
const PRODUCTS_READ = requireAnyPermission([{ module: "products", action: "read" }]);
const PRODUCTS_WRITE = requireAnyPermission([{ module: "products", action: "write" }]);
const BOOKINGS_READ = requireAnyPermission([{ module: "booking_pages", action: "read" }]);

const GENERIC_RESOURCE_PERMISSIONS = {
  contacts: { read: CONTACT_READ },
  services: { read: SERVICES_READ },
  products: { read: PRODUCTS_READ },
  "membership-plans": { read: PRODUCTS_READ },
  bookings: { read: BOOKINGS_READ },
};

function requireGenericResourcePermission(action) {
  return (req, res, next) => {
    const middleware = GENERIC_RESOURCE_PERMISSIONS[req.params.entity]?.[action];
    if (!middleware) {
      return res.status(404).json({
        error: `Unknown CSV resource '${req.params.entity}'`,
        code: "UNKNOWN_CSV_RESOURCE",
      });
    }
    return middleware(req, res, next);
  };
}

async function writeImportedCustomFields(contactId, tenantId, customFields, definitions, { parallel = false } = {}) {
  const writes = Object.entries(customFields || {});
  const definitionsByKey = new Map(definitions.map((definition) => [definition.fieldKey, definition]));
  const writeOne = async ([fieldKey, raw]) => {
    const def = definitionsByKey.get(fieldKey);
    if (!def) return;
    const value = expandScientificNotation(raw);
    const data = { valueText: value || null, valueNumber: null, valueDate: null, valueBool: null };
    if (def.fieldType === "number" && value !== "") {
      const number = Number(value);
      if (!Number.isNaN(number)) { data.valueText = null; data.valueNumber = number; }
    } else if (def.fieldType === "date" && value !== "") {
      const date = new Date(value);
      if (!Number.isNaN(date.getTime())) { data.valueText = null; data.valueDate = date; }
    } else if (def.fieldType === "checkbox") {
      data.valueText = null;
      data.valueBool = ["true", "1", "yes", "y"].includes(value.toLowerCase());
    }
    await prisma.leadCustomFieldValue.upsert({
      where: { contactId_fieldId: { contactId, fieldId: def.id } },
      create: { contactId, fieldId: def.id, tenantId, ...data },
      update: data,
    });
  };
  if (!parallel) {
    for (const entry of writes) await writeOne(entry);
    return;
  }
  // Generic CRM imports can carry dozens of custom fields per row. Keep a
  // bounded batch so 2,000-row imports do not serialize hundreds of thousands
  // of independent round trips or overwhelm the database with an unbounded
  // Promise.all(). Wellness/Travel continue using the original serial path.
  const batchSize = 25;
  for (let i = 0; i < writes.length; i += batchSize) {
    await Promise.all(writes.slice(i, i + batchSize).map(writeOne));
  }
}

async function findContactByImportedExternalId(tenantId, customFields, definitions) {
  const externalIdKeys = new Set(["id", "external_id", "lead_id", "contact_id"]);
  const matchedContacts = new Map();
  for (const definition of definitions) {
    if (!externalIdKeys.has(definition.fieldKey)) continue;
    const value = String(customFields?.[definition.fieldKey] ?? "").trim();
    if (!value) continue;
    const typedWhere = definition.fieldType === "number" && Number.isFinite(Number(value))
      ? { valueNumber: Number(value) }
      : { valueText: value };
    const matches = await prisma.leadCustomFieldValue.findMany({
      where: {
        tenantId,
        fieldId: definition.id,
        ...typedWhere,
      },
      select: {
        contact: { select: { id: true, deletedAt: true, updatedAt: true } },
      },
      orderBy: { id: "asc" },
      take: 2,
    });
    for (const match of matches) {
      if (match.contact) matchedContacts.set(match.contact.id, match.contact);
    }
    // Check every populated identifier, not just the first definition. Never
    // choose one lead when different identifiers resolve to different leads.
    if (matchedContacts.size > 1) {
      const error = new Error("ambiguous imported id: multiple contacts match");
      error.code = "AMBIGUOUS_IMPORTED_ID";
      throw error;
    }
  }
  return matchedContacts.values().next().value || null;
}

// Body parser for raw text/csv + text/plain bodies — Express's default
// JSON / urlencoded parsers don't handle these. Without this, posting
// `text/csv` lands req.body as `{}` and readUploadedCsv() returns null,
// triggering NO_CSV instead of EMPTY_CSV. Per /api/csv prefix only so
// other routes aren't affected.
router.use(express.text({ type: ["text/csv", "text/plain"], limit: "5mb" }));

// Authentication is shared by every endpoint; authorization is attached to
// each resource/action below so custom roles can receive exactly the grants
// selected for them in the permissions matrix.
router.use(verifyToken);

router.get("/contacts/import-history", CONTACT_READ, async (req, res) => {
  if (req.user.vertical !== "generic") {
    return res.status(404).json({ error: "Import history is not available", code: "IMPORT_HISTORY_NOT_AVAILABLE" });
  }
  try {
    const query = {
      where: { tenantId: req.user.tenantId },
      orderBy: [{ completedAt: "desc" }, { id: "desc" }],
      take: 20,
      select: {
        id: true,
        tenantId: true,
        fileName: true,
        inserted: true,
        updated: true,
        skipped: true,
        errors: true,
        ...(hasGenericImportHistoryField("columns") ? { columns: true } : {}),
        contacts: true,
        errorRows: true,
        completedAt: true,
      },
    };
    let rows;
    try {
      rows = await prisma.genericImportHistory.findMany(query);
    } catch (error) {
      if (!isMissingGenericImportColumnsError(error)) throw error;
      const { columns: _columns, ...selectWithoutColumns } = query.select;
      rows = await prisma.genericImportHistory.findMany({
        ...query,
        select: selectWithoutColumns,
      });
    }
    res.json(rows.map((row) => ({ ...row, status: row.errors ? "Completed, with errors" : "Completed" })));
  } catch (error) {
    console.error("[csv] import history error:", error.message);
    res.status(503).json({ error: "Import history is temporarily unavailable", code: "IMPORT_HISTORY_UNAVAILABLE" });
  }
});

router.get("/contacts/import-history/:id/report", async (req, res) => {
  if (req.user.vertical !== "generic") {
    return res.status(404).json({ error: "Import reports are not available", code: "IMPORT_REPORT_NOT_AVAILABLE" });
  }
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id < 1) {
    return res.status(400).json({ error: "Invalid import history ID", code: "INVALID_IMPORT_HISTORY_ID" });
  }
  try {
    const query = {
      where: { id, tenantId: req.user.tenantId },
        select: {
          fileName: true,
          errors: true,
          ...(hasGenericImportHistoryField("columns") ? { columns: true } : {}),
          contacts: true,
          errorRows: true,
        },
    };
    let history;
    try {
      history = await prisma.genericImportHistory.findFirst(query);
    } catch (error) {
      if (!isMissingGenericImportColumnsError(error)) throw error;
      const { columns: _columns, ...selectWithoutColumns } = query.select;
      history = await prisma.genericImportHistory.findFirst({
        ...query,
        select: selectWithoutColumns,
      });
    }
    if (!history) return res.status(404).json({ error: "Import history not found", code: "IMPORT_HISTORY_NOT_FOUND" });
    const storedErrorRows = normalizeImportErrorRows(history.errorRows);
    const errorReportRows = storedErrorRows.length || !history.errors
      ? storedErrorRows
      : [{
        rowNumber: "—",
        field: "Unavailable",
        action: "error",
        reason: `${history.errors} rejected row(s) from this legacy import; the original row and field details were not stored.`,
        data: {},
      }];
    const format = String(req.query.format || "csv").toLowerCase();
    const scope = String(req.query.scope || "errors").toLowerCase();
    const successfulRows = normalizeImportErrorRows(history.contacts)
      .map((row) => ({
        action: row.action === "created" || row.action === "updated" ? row.action : "imported",
        data: row.importData && typeof row.importData === "object"
          ? row.importData
          : Object.fromEntries(Object.entries(row).filter(([key]) => !["action", "reason", "importData"].includes(key))),
      }));
    const reportRows = scope === "successful" || scope === "leads" ? successfulRows : errorReportRows;
    const storedColumns = Array.isArray(history.columns)
      ? history.columns.filter((key) => typeof key === "string" && key && key !== "action" && key !== "reason")
      : [];
    const columns = [...storedColumns];
    for (const row of reportRows) {
      for (const key of Object.keys(row?.data || {})) {
        if (!columns.includes(key)) columns.push(key);
      }
    }
    if (format === "json" && scope === "leads") {
      const importedRows = Array.isArray(history.contacts) ? history.contacts : [];
      const detailColumns = [...storedColumns];
      if (!detailColumns.length) {
        for (const row of importedRows) {
          const importedValues = row?.importData && typeof row.importData === "object"
            ? row.importData
            : row;
          for (const key of Object.keys(importedValues || {})) {
            if (!["action", "reason", "importData"].includes(key) && !detailColumns.includes(key)) {
              detailColumns.push(key);
            }
          }
        }
      }
      const contactIds = [...new Set(importedRows
        .map((row) => Number(row?.id))
        .filter((id) => Number.isInteger(id) && id > 0))];
      const liveContacts = contactIds.length
        ? await prisma.contact.findMany({
            where: { tenantId: req.user.tenantId, id: { in: contactIds } },
            select: { id: true, deletedAt: true, createdAt: true, updatedAt: true },
          })
        : [];
      const liveContactsById = new Map(liveContacts.map((contact) => [contact.id, contact]));
      const valuesFor = (row) => Object.fromEntries(detailColumns.map((column) => [
        column,
        row?.importData && typeof row.importData === "object"
          ? (row.importData[column] ?? "")
          : (row?.[column] ?? ""),
      ]));
      const duplicateColumns = storedColumns.length
        ? detailColumns
        : detailColumns.filter((column) => !["id", "contactid"].includes(String(column).toLowerCase()));
      const signatures = importedRows.map((row) => {
        const values = valuesFor(row);
        return JSON.stringify(Object.fromEntries(duplicateColumns.map((column) => [column, values[column]])));
      });
      const signatureCounts = signatures.reduce((counts, signature) => {
        counts.set(signature, (counts.get(signature) || 0) + 1);
        return counts;
      }, new Map());
      return res.json({
        columns: detailColumns,
        rows: importedRows.map((row, index) => {
          const liveContact = liveContactsById.get(Number(row?.id));
          return {
            values: valuesFor(row),
            leadState: !liveContact || liveContact.deletedAt ? "unavailable" : "active",
            duplicate: row?.action === "updated" || signatureCounts.get(signatures[index]) > 1,
            currentCreatedAt: liveContact && !liveContact.deletedAt ? liveContact.createdAt : null,
            currentUpdatedAt: liveContact && !liveContact.deletedAt ? liveContact.updatedAt : null,
          };
        }),
      });
    }
    const reportColumns = scope === "successful"
      ? columns.map((key) => ({ key: `data.${key}`, header: key }))
      : [
          { key: "rowNumber", header: "rowNumber" },
          { key: "field", header: "field" },
          { key: "reason", header: "reason" },
          ...columns.map((key) => ({ key: `data.${key}`, header: key })),
        ];
    const timeZone = await getGenericCrmTimezone(req.user.tenantId);
    const reportValue = (key, value) => {
      if (!/^(created\s*at|createdAt|last\s*updated|updatedAt)$/i.test(key) || !value) return value ?? "";
      const normalized = String(value).replace(/^(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}:\d{2}) UTC$/i, "$1T$2Z");
      const date = new Date(normalized);
      if (Number.isNaN(date.getTime())) return value;
      return new Intl.DateTimeFormat("en-GB", {
        day: "2-digit", month: "short", year: "numeric", hour: "numeric", minute: "2-digit", hour12: true, timeZone,
      }).format(date).replace(/\b(am|pm)\b/gi, (period) => period.toUpperCase());
    };
    const rows = scope === "successful"
      ? reportRows.map((row) => ({
          action: row.action,
          ...Object.fromEntries(columns.map((key) => [`data.${key}`, reportValue(key, row?.data?.[key])])),
        }))
      : reportRows.map((row) => ({
          rowNumber: row.rowNumber,
          field: row.field || "row",
          action: "error",
          reason: row.reason || "Import failed",
          ...Object.fromEntries(columns.map((key) => [`data.${key}`, reportValue(key, row?.data?.[key])])),
        }));
    const safeName = String(history.fileName || "import").replace(/\.[^.]+$/, "");
    if (format === "xlsx") {
      const xlsxHeaders = reportColumns.map((column) => column.header || column.key);
      const xlsxRows = rows.map((row) => Object.fromEntries(
        reportColumns.map((column) => [column.header || column.key, row[column.key]]),
      ));
      const buffer = toXlsxBuffer(xlsxHeaders, xlsxRows, scope === "successful" ? "Created and updated" : "Import errors");
      res.setHeader("Content-Type", XLSX_CONTENT_TYPE);
      res.setHeader("Content-Disposition", `attachment; filename="${safeName}-${scope === "successful" ? "created-updated" : "import-report"}.xlsx"`);
      return res.send(buffer);
    }
    setCsvDownloadHeaders(res, `${safeName}-${scope === "successful" ? "created-updated" : "import-report"}.csv`);
    return res.send(serializeRows(reportColumns, rows));
  } catch (error) {
    console.error("[csv] import report error:", error.message);
    return res.status(503).json({ error: "Import report is temporarily unavailable", code: "IMPORT_REPORT_UNAVAILABLE" });
  }
});

// ── Utility: parse uploaded CSV body ───────────────────────────────

function readUploadedCsv(req) {
  // Two paths: multipart/form-data (multer.file.buffer) or raw text body.
  if (req.file && req.file.buffer) {
    return req.file.buffer.toString("utf8");
  }
  if (typeof req.body === "string") return req.body;
  if (req.body && typeof req.body.csv === "string") return req.body.csv;
  return null;
}

function writeImportAudit(req, entity, summary) {
  return writeAudit(entity, "CSV_IMPORT", null, req.user.userId, req.user.tenantId, {
    ...summary,
    source: "csv",
  });
}

function getSpreadsheetValue(row, aliases) {
  if (!row || typeof row !== "object") return "";
  const lookup = new Map(Object.entries(row).map(([key, value]) => [String(key).toLowerCase(), value]));
  for (const alias of aliases) {
    const value = lookup.get(String(alias).toLowerCase());
    if (value !== undefined && value !== null && String(value).trim() !== "") {
      return value;
    }
  }
  return "";
}

// Generic CRM Contacts
const CONTACT_EXPORT_COLS = [
  { key: "id", header: "id" },
  { key: "name", header: "name" },
  { key: "email", header: "email" },
  { key: "phone", header: "phone" },
  { key: "company", header: "company" },
  { key: "title", header: "title" },
  { key: "status", header: "status" },
  { key: "source", header: "source" },
  { key: "createdAt", header: "createdAt", render: (r) => r.createdAt ? new Date(r.createdAt).toISOString() : "" },
];

const LEAD_EXPORT_COLUMN_KEYS = new Set([
  "id", "name", "email", "phone", "whatsappPhone", "company", "aiScore", "source",
  "webForm", "medium", "location", "pickupLocation", "plotAssign", "overallPickupStatus",
  "tags", "assignedTo", "createdAt", "createdBy", "updatedBy", "campaign", "callStatus",
  "callifiedAi", "callifiedScore", "status", "lifecycleStage", "title", "firstName", "lastName", "website",
  "linkedin", "industry", "companySize", "subBrand", "note", "stateCode", "lastUpdated",
  "firstTouchSource", "lastTouchSource", "pageUrl", "pageTitle", "pageSource", "referrerUrl",
  "landingPageUrl", "currentDomain", "formName", "utm_source", "utm_medium", "utm_campaign",
  "utm_id", "utm_term", "utm_content", "gclid", "gbraid", "wbraid", "fbclid", "fbc", "fbp",
  "campaign_id", "adset_id", "ad_id", "campaign_name", "adset_name", "ad_name", "placement",
  "site_source_name", "submittedAt", "browser", "operatingSystem", "deviceType",
  "treatmentOfInterest", "birthDate", "anniversary", "gst", "billingStateCode", "amount",
]);

const LEAD_TRACKING_COLUMN_KEYS = new Set([
  "pageUrl", "pageTitle", "pageSource", "referrerUrl", "landingPageUrl", "currentDomain",
  "formName", "location", "utm_source", "utm_medium", "utm_campaign", "utm_id", "utm_term",
  "utm_content", "gclid", "gbraid", "wbraid", "fbclid", "fbc", "fbp", "campaign_id",
  "adset_id", "ad_id", "campaign_name", "adset_name", "ad_name", "placement", "site_source_name",
  "submittedAt", "browser", "operatingSystem", "deviceType",
]);

function leadExportTrackingMetadata(contact) {
  let metadata = {};
  try {
    const raw = contact.webFormSubmissions?.[0]?.payloadJson;
    const parsed = typeof raw === "string" ? JSON.parse(raw) : raw;
    metadata = parsed?._meta?.tracking || {};
  } catch {
    metadata = {};
  }
  const touchpoint = contact.touchpoints?.[0];
  if (!touchpoint) return metadata;
  return {
    ...metadata,
    utm_source: metadata.utm_source || touchpoint.source || "",
    utm_medium: metadata.utm_medium || touchpoint.medium || "",
    utm_campaign: metadata.utm_campaign || touchpoint.utmCampaign || "",
    utm_term: metadata.utm_term || touchpoint.utmTerm || "",
    utm_content: metadata.utm_content || touchpoint.utmContent || "",
    landingPageUrl: metadata.landingPageUrl || metadata.landing_page || touchpoint.landingPage || "",
    referrerUrl: metadata.referrerUrl || metadata.referrer || "",
  };
}

function renderLeadExportValue(contact, key) {
  const nameParts = String(contact.name || "").trim().split(/\s+/).filter(Boolean);
  if (key === "firstName") return nameParts[0] || "";
  if (key === "lastName") return nameParts.slice(1).join(" ");
  if (key === "lifecycleStage") return contact.lifecycleStageKey || "";
  if (key === "lastUpdated") return contact.updatedAt || "";
  if (key === "assignedTo") return contact.assignedTo?.name || contact.assignedTo?.email || "";
  if (key === "createdBy") return contact.createdBy?.name || contact.createdBy?.email || contact.createdById || "";
  if (key === "updatedBy") return contact.updatedBy?.name || contact.updatedBy?.email || contact.updatedById || "";
  if (key === "webForm") {
    return contact.webFormSubmissions?.[0]?.webForm?.name ||
      (["website-form", "Landing Page"].includes(contact.source) ? "Landing Page" : "");
  }
  if (key === "source") {
    return contact.source || (contact.webFormSubmissions?.length ? "website-form" : "") || contact.firstTouchSource || "Organic";
  }
  if (key === "tags") {
    try {
      const tags = typeof contact.tagsJson === "string" ? JSON.parse(contact.tagsJson) : contact.tagsJson;
      return Array.isArray(tags) ? tags.join(", ") : "";
    } catch {
      return "";
    }
  }
  if (LEAD_TRACKING_COLUMN_KEYS.has(key)) {
    const metadata = leadExportTrackingMetadata(contact);
    return metadata[key] || (key === "submittedAt" ? contact.webFormSubmissions?.[0]?.submittedAt : "") || "";
  }
  if (key === "campaign") return contact.callifiedCampaign?.name || contact.callifiedCampaignId || "";
  if (key === "callStatus") return contact.callifiedLeadStatus || "New";
  if (key === "callifiedAi") return contact.callifiedAiCount ?? "";
  if (key === "callifiedScore") return contact.callifiedScore ?? "";
  if (key === "pickupLocation") return contact.customerPickups?.[0]?.pickupAddress || contact.pickupLocation || "";
  if (key === "plotAssign") return contact.plotAssign || "";
  if (key === "overallPickupStatus") return contact.overallPickupStatus || "";
  if (!LEAD_EXPORT_COLUMN_KEYS.has(key)) return "";
  return contact[key] ?? "";
}

function latestCallifiedExportScore(notes) {
  try {
    const parsed = JSON.parse(notes || "{}");
    const transcripts = Array.isArray(parsed.transcripts) ? parsed.transcripts : [];
    const reviews = (Array.isArray(parsed.reviews) ? parsed.reviews : [])
      .filter((review) => review && !review.error && typeof review.quality_score === "number");
    const reviewByTranscript = new Map();
    for (const review of reviews) {
      if (!reviewByTranscript.has(review.transcript_id)) {
        reviewByTranscript.set(review.transcript_id, review);
      }
    }
    const latestTranscript = transcripts
      .filter((transcript) => transcript?.created_at)
      .sort((left, right) => new Date(right.created_at) - new Date(left.created_at))
      .find((transcript) => reviewByTranscript.has(transcript.id));
    const review = latestTranscript
      ? reviewByTranscript.get(latestTranscript.id)
      : reviews[0];
    return review ? Math.round(Number(review.quality_score)) : "";
  } catch {
    return "";
  }
}

async function buildRequestedLeadExportColumns(req, requestedColumns) {
  const customFieldKeys = requestedColumns
    .map((column) => String(column.key))
    .filter((key) => key.startsWith("cf_"))
    .map((key) => key.slice(3));
  const customDefinitions = customFieldKeys.length
    ? await prisma.leadCustomFieldDefinition.findMany({
        where: { tenantId: req.user.tenantId, fieldKey: { in: [...new Set(customFieldKeys)] } },
      })
    : [];
  const customByKey = new Map(customDefinitions.map((field) => [field.fieldKey, field]));
  const columns = [];
  for (const column of requestedColumns) {
    const key = String(column.key);
    const customKey = key.startsWith("cf_") ? key.slice(3) : null;
    const customField = customKey ? customByKey.get(customKey) : null;
    if (!LEAD_EXPORT_COLUMN_KEYS.has(key) && !customField) {
      return { error: `Unknown Leads export column: ${key}` };
    }
    const header = customField?.label || String(column.label).trim();
    columns.push({
      key,
      header: sanitizeCellForExport(header.slice(0, 120)),
      render: customField
        ? (contact) => contact.customFields?.[customField.fieldKey] ?? ""
        : (contact) => renderLeadExportValue(contact, key),
    });
  }
  return { columns, customDefinitions };
}

const CONTACT_IMPORT_COLS = [
  { key: "name", header: "name" },
  { key: "email", header: "email" },
  { key: "phone", header: "phone" },
  { key: "company", header: "company" },
  { key: "title", header: "title" },
  { key: "status", header: "status" },
  { key: "source", header: "source" },
];

const CONTACT_TEMPLATE_SAMPLE = {
  name: "Jane Doe",
  email: "jane@example.com",
  phone: "+919876543210",
  company: "Acme Health",
  title: "Owner",
  status: "Lead",
  source: "website",
};

const CONTACT_COLS = CONTACT_EXPORT_COLS;
const ALLOWED_CONTACT_STATUSES = new Set(["Lead", "Prospect", "Customer", "Churned", "Junk"]);
const CONTACT_EMAIL_RE = /^[^\s@,;]+@[^\s@,;]+\.[^\s@,;]{2,}$/;
const FORMULA_INJECTION_RE = /^[=+\-@\t\r]/;

function sanitizeCellForExport(v) {
  if (typeof v !== "string" || v.length === 0) return v;
  return FORMULA_INJECTION_RE.test(v) ? `'${v}` : v;
}

function formatGenericLeadExportTimestamp(value, timeZone) {
  if (!value) return "";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  return new Intl.DateTimeFormat("en-GB", {
    day: "2-digit", month: "short", year: "numeric",
    hour: "numeric", minute: "2-digit", hour12: true, timeZone,
  }).format(date).replace(/\b(am|pm)\b/gi, (period) => period.toUpperCase());
}

function setXlsxDownloadHeaders(res, filename) {
  res.setHeader("Content-Type", XLSX_CONTENT_TYPE);
  res.setHeader("Content-Disposition", `attachment; filename="${filename}"`);
}

function resolveExportFormat(req) {
  return String(req.query.format || "csv").toLowerCase() === "xlsx" ? "xlsx" : "csv";
}

function readUploadedContactRows(req) {
  if (req.file && req.file.buffer) {
    const isXlsx = String(req.file.originalname || "").toLowerCase().endsWith(".xlsx")
      || String(req.file.mimetype || "").toLowerCase() === XLSX_CONTENT_TYPE
      || String(req.file.mimetype || "").toLowerCase() === "application/vnd.ms-excel";
    return isXlsx ? parseXlsxBuffer(req.file.buffer) : parseCsv(req.file.buffer.toString("utf8"));
  }
  const csvText = readUploadedCsv(req);
  if (!csvText) return null;
  return parseCsv(csvText);
}

function normalizeQueryValue(value) {
  return String(value || "").trim().toLowerCase();
}

function normalizeLifecycleValue(value) {
  return String(value || "").trim().toLowerCase().replace(/[^a-z0-9]+/g, "");
}

function normalizeGenericImportTarget(target) {
  const normalized = normalizeLifecycleValue(target);
  if (normalized === "description") return "note";
  if (normalized === "createdby" || normalized === "createdbyid") return "createdById";
  if (normalized === "updatedby" || normalized === "updatedbyid") return "updatedById";
  if (normalized === "lifecyclestage" || normalized === "lifecyclestagekey") {
    return "lifecycleStageKey";
  }
  return target;
}

function normalizeImportErrorRows(value) {
  if (Array.isArray(value)) return value;
  if (typeof value !== "string") return [];
  try {
    const parsed = JSON.parse(value);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function expandScientificNotation(value) {
  const raw = String(value ?? "").trim();
  const match = raw.match(/^([+-]?)(\d+)(?:\.(\d+))?[eE]([+-]?\d+)$/);
  if (!match) return raw;
  const [, sign, integerPart, fractionPart = "", exponentText] = match;
  const digits = integerPart + fractionPart;
  const decimalIndex = integerPart.length + Number(exponentText);
  if (decimalIndex <= 0) return `${sign}0.${"0".repeat(-decimalIndex)}${digits}`;
  if (decimalIndex >= digits.length) return `${sign}${digits}${"0".repeat(decimalIndex - digits.length)}`;
  return `${sign}${digits.slice(0, decimalIndex)}.${digits.slice(decimalIndex)}`;
}

const GENERIC_IMPORT_NATIVE_FIELDS = new Set([
  "whatsappPhone",
  "medium",
  "tagsJson",
  "subBrand",
  "aiScore",
  "industry",
  "companySize",
  "linkedin",
  "website",
  "facebookUrl",
  "githubUrl",
  "twitterUrl",
  "firstTouchSource",
  "lastTouchSource",
  "treatmentOfInterest",
  "birthDate",
  "anniversary",
  "gst",
  "stateCode",
  "billingStateCode",
  "interestedPlotArea",
  "externalId",
  "note",
  "createdAt",
  "updatedAt",
  "billingStateCode",
]);
const GENERIC_IMPORT_TRACKING_FIELDS = new Set([
  "pageUrl", "pageTitle", "pageSource", "referrerUrl", "landingPageUrl",
  "currentDomain", "formName", "webForm", "utm_source", "utm_medium",
  "utm_campaign", "utm_id", "utm_term", "utm_content", "gclid", "gbraid",
  "wbraid", "fbclid", "fbc", "fbp", "campaign_id", "adset_id", "ad_id",
  "campaign_name", "adset_name", "ad_name", "placement", "site_source_name",
  "submittedAt", "browser", "operatingSystem", "deviceType",
]);
const GENERIC_IMPORT_STORED_TARGETS = new Set([
  "name", "firstName", "lastName", "email", "phone", "company", "title",
  "status", "source", "lifecycleStageKey", "assignedTo", "assignedToId", "tags",
  "createdBy", "createdById", "updatedBy", "updatedById",
  "campaign", "callifiedCampaignId", "lastUpdated", "billingStateCode",
  ...GENERIC_IMPORT_NATIVE_FIELDS,
  ...GENERIC_IMPORT_TRACKING_FIELDS,
]);
const GENERIC_PROTECTED_IMPORT_TARGETS = new Set(["action", "actions"]);
const isGenericProtectedImportTarget = (target) => GENERIC_PROTECTED_IMPORT_TARGETS.has(
  String(target || "").replace(/[^a-z0-9]/gi, "").toLowerCase(),
);
const IMPORT_FIELD_TYPES = new Set(["text", "textarea", "number", "dropdown", "radio", "date", "url", "checkbox", "multiselect"]);

async function ensureGenericImportDefinitions(mapping, mappingFieldTypes, definitions, tenantId) {
  const definitionsByKey = new Map(definitions.map((definition) => [definition.fieldKey, definition]));
  const targets = [...new Set(Object.values(mapping || {}))].filter((target) => (
    target && !String(target).startsWith("cf_") && !GENERIC_IMPORT_STORED_TARGETS.has(target) &&
    !isGenericProtectedImportTarget(target)
  ));
  for (const target of targets) {
    if (!/^[A-Za-z][A-Za-z0-9_]{0,49}$/.test(String(target)) || definitionsByKey.has(target)) continue;
    const source = Object.entries(mapping || {}).find(([, mappedTarget]) => mappedTarget === target)?.[0];
    const requestedType = source ? mappingFieldTypes?.[source] : mappingFieldTypes?.[target];
    const fieldType = IMPORT_FIELD_TYPES.has(requestedType) ? requestedType : "text";
    try {
      const created = await prisma.leadCustomFieldDefinition.create({
        data: {
          tenantId,
          fieldKey: target,
          label: String(target).replace(/_/g, " ").replace(/\b\w/g, (character) => character.toUpperCase()),
          fieldType,
          isRequired: false,
        },
      });
      definitionsByKey.set(target, created);
      definitions.push(created);
    } catch (error) {
      // Another import/tab may have created the same fallback definition.
      if (error?.code !== "P2002") throw error;
      const existing = await prisma.leadCustomFieldDefinition.findFirst({
        where: { tenantId, fieldKey: target },
      });
      if (existing) {
        definitionsByKey.set(target, existing);
        definitions.push(existing);
      }
    }
  }
}

function parseImportedDate(value) {
  const raw = String(value ?? "").trim();
  if (!raw) return null;
  const parsed = new Date(raw);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

function parseImportedTags(value) {
  const raw = String(value ?? "").trim();
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) {
      const tags = parsed.map((tag) => String(tag ?? "").trim()).filter(Boolean);
      return tags.length ? JSON.stringify([...new Set(tags)]) : null;
    }
  } catch { /* CSV values are commonly comma-separated rather than JSON. */ }
  const tags = raw.split(/[;,]/).map((tag) => tag.trim()).filter(Boolean);
  return tags.length ? JSON.stringify([...new Set(tags)]) : null;
}

function buildGenericNativeImportData(row) {
  const data = {};
  const aliases = {
    lastUpdated: "updatedAt",
    tags: "tagsJson",
    campaign: "callifiedCampaignId",
  };
  for (const [sourceKey, targetKey] of Object.entries(aliases)) {
    if (Object.prototype.hasOwnProperty.call(row, sourceKey)) {
      const raw = row[sourceKey];
      if (targetKey === "externalId") {
        const value = expandScientificNotation(raw);
        if (value) data[targetKey] = value;
      }
      if (targetKey === "updatedAt") {
        const date = parseImportedDate(raw);
        if (date) data[targetKey] = date;
      }
      if (targetKey === "tagsJson") data[targetKey] = parseImportedTags(raw);
    }
  }
  for (const field of GENERIC_IMPORT_NATIVE_FIELDS) {
    if (!Object.prototype.hasOwnProperty.call(row, field)) continue;
    const raw = row[field];
    if (field === "tagsJson") data[field] = parseImportedTags(raw);
    else if (["birthDate", "anniversary", "createdAt", "updatedAt"].includes(field)) {
      const date = parseImportedDate(raw);
      if (date) data[field] = date;
    } else if (field === "aiScore") {
      const score = Number(raw);
      if (Number.isFinite(score)) data[field] = Math.max(0, Math.min(100, Math.round(score)));
    } else {
      const value = expandScientificNotation(raw);
      if (value) data[field] = field === "externalId" ? value : sanitizeCellForExport(value);
    }
  }
  if (Object.prototype.hasOwnProperty.call(row, "campaign")) {
    const campaignId = Number(String(row.campaign ?? "").trim());
    if (Number.isInteger(campaignId) && campaignId > 0) data.callifiedCampaignId = campaignId;
  }
  // Freshsales exports call the lead's primary note "Recent note". Keep it
  // in the native Note field as well as the timeline activity so both lead
  // detail surfaces show the same imported value.
  if (!data.note) {
    const legacyNote = String(getSpreadsheetValue(row, ["note", "Note", "description", "Description"])).trim();
    if (legacyNote) data.note = sanitizeCellForExport(legacyNote);
  }
  if (!data.note) {
    const recentNote = String(getSpreadsheetValue(row, ["recent note", "recentNote"])).trim();
    if (recentNote) data.note = sanitizeCellForExport(recentNote);
  }
  return data;
}

function buildGenericImportedTracking(row) {
  const tracking = {};
  for (const field of GENERIC_IMPORT_TRACKING_FIELDS) {
    const value = getSpreadsheetValue(row, [field]);
    if (String(value ?? "").trim()) tracking[field] = String(value).trim();
  }
  return tracking;
}

function buildGenericImportSnapshot(sourceRow, mapping) {
  const mapped = Object.fromEntries(Object.entries(mapping || {}).map(([source, target]) => [
    target,
    sourceRow?.[source],
  ]));
  return { ...sourceRow, ...mapped };
}

async function writeGenericImportedTracking(contactId, tenantId, row) {
  const tracking = buildGenericImportedTracking(row);
  if (!Object.keys(tracking).length) return;

  const source = tracking.utm_source || tracking.source || "import";
  const medium = tracking.utm_medium || tracking.medium || "import";
  await prisma.touchpoint.create({
    data: {
      contactId,
      tenantId,
      channel: medium,
      source,
      medium,
      utmCampaign: tracking.utm_campaign || null,
      utmTerm: tracking.utm_term || null,
      utmContent: tracking.utm_content || null,
      url: tracking.pageUrl || tracking.landingPageUrl || null,
      landingPage: tracking.landingPageUrl || null,
    },
  });

  const formName = tracking.formName || tracking.webForm;
  if (!formName) return;
  const form = await prisma.webForm.findFirst({
    where: { tenantId, name: formName },
    select: { id: true },
  });
  if (!form) return;
  await prisma.webFormSubmission.create({
    data: {
      webFormId: form.id,
      scope: "generic",
      contactId,
      tenantId,
      payloadJson: JSON.stringify({ _meta: { tracking } }),
      sourceUrl: tracking.pageUrl || tracking.landingPageUrl || null,
    },
  });
}

function normalizeImportedUserReference(value) {
  return String(value ?? "")
    .normalize("NFKC")
    .replace(/[\u200B-\u200F\u2060\uFEFF]/g, "")
    .trim()
    .replace(/\s+/g, " ");
}

function normalizeImportedUserIdentity(value) {
  return normalizeImportedUserReference(value).toLocaleLowerCase("en-US");
}

function addImportedUserIdentity(index, identity, userId) {
  if (!identity) return;
  const matches = index.get(identity) || [];
  if (!matches.includes(userId)) matches.push(userId);
  index.set(identity, matches);
}

function createImportedAssigneeIdentityLoader(tenantId) {
  let identityIndexPromise;
  return () => {
    if (!identityIndexPromise) {
      identityIndexPromise = prisma.user.findMany({
        where: { tenantId },
        select: { id: true, name: true, email: true },
      }).then((users) => {
        const byId = new Map();
        const byName = new Map();
        const byEmail = new Map();
        for (const user of users) {
          byId.set(user.id, user.id);
          addImportedUserIdentity(byName, normalizeImportedUserIdentity(user.name), user.id);
          addImportedUserIdentity(byEmail, normalizeImportedUserIdentity(user.email), user.id);
        }
        return { byId, byName, byEmail };
      });
    }
    return identityIndexPromise;
  };
}

async function resolveImportedAssignee(rawValue, tenantId, loadIdentityIndex, resolutionCache) {
  const value = normalizeImportedUserReference(rawValue);
  if (!value) return { id: null, ambiguous: false };
  const cacheKey = normalizeImportedUserIdentity(value);
  if (resolutionCache.has(cacheKey)) return resolutionCache.get(cacheKey);

  const numericId = /^\d+$/.test(value) ? Number(value) : null;
  const exactMatches = await prisma.user.findMany({
    where: {
      tenantId,
      OR: [
        ...(numericId ? [{ id: numericId }] : []),
        { email: value },
        { name: value },
      ],
    },
    select: { id: true },
  });
  const identityIndex = await loadIdentityIndex();
  const matchedIds = new Set(exactMatches.map((match) => match.id));
  if (numericId && identityIndex.byId.has(numericId)) matchedIds.add(numericId);
  for (const id of identityIndex.byName.get(cacheKey) || []) matchedIds.add(id);
  for (const id of identityIndex.byEmail.get(cacheKey) || []) matchedIds.add(id);

  const resolution = {
    id: matchedIds.size === 1 ? [...matchedIds][0] : null,
    ambiguous: matchedIds.size > 1,
  };
  resolutionCache.set(cacheKey, resolution);
  return resolution;
}

function buildImportedActivityRecords(row) {
  const recentNote = String(getSpreadsheetValue(row, ["recent note", "recentNote", "note"])).trim();
  const lastActivityType = String(getSpreadsheetValue(row, ["last activity type", "lastActivityType"])).trim();
  const lastActivityDate = parseImportedDate(getSpreadsheetValue(row, ["last activity date", "lastActivityDate"]));
  const contactedAt = getSpreadsheetValue(row, ["last contacted time", "lastContactedTime"]);
  const contactedMode = String(getSpreadsheetValue(row, ["last contacted mode", "lastContactedMode"])).trim();
  const contactedViaChat = String(getSpreadsheetValue(row, ["last contacted via chat", "lastContactedViaChat"])).trim();
  const records = [];

  if (recentNote) {
    records.push({
      type: "Note",
      description: recentNote,
      createdAt: lastActivityDate || parseImportedDate(getSpreadsheetValue(row, ["updated at", "updatedAt"])) || undefined,
    });
  }

  const activityDetails = [
    lastActivityType && `Activity type: ${lastActivityType}`,
    lastActivityDate && `Activity date: ${lastActivityDate.toISOString()}`,
    contactedMode && `Last contacted mode: ${contactedMode}`,
    contactedAt && `Last contacted time: ${expandScientificNotation(contactedAt)}`,
    contactedViaChat && `Last contacted via chat: ${contactedViaChat}`,
  ].filter(Boolean);
  if (activityDetails.length && (lastActivityType || lastActivityDate || contactedMode || contactedAt || contactedViaChat)) {
    records.push({
      type: lastActivityType || (contactedMode || contactedAt ? "Contacted" : "Activity"),
      description: activityDetails.join("\n"),
      createdAt: lastActivityDate || parseImportedDate(contactedAt) || undefined,
    });
  }
  return records;
}

async function writeImportedActivities(contactId, tenantId, userId, row) {
  const records = buildImportedActivityRecords(row);
  for (const record of records) {
    const existing = await prisma.activity.findFirst({
      where: { contactId, tenantId, type: record.type, description: record.description },
      select: { id: true },
    });
    if (existing) continue;
    await prisma.activity.create({
      data: {
        contactId,
        tenantId,
        userId: userId || null,
        type: record.type,
        description: record.description,
        ...(record.createdAt ? { createdAt: record.createdAt } : {}),
      },
    });
  }
}

async function loadGenericLifecycleOptions(tenantId, mapping) {
  const mapsToLifecycle = Object.values(mapping || {}).some(
    (target) => target === "lifecycleStageKey",
  );
  if (!mapsToLifecycle) return [];

  const raw = await getSetting(
    tenantId,
    KEYS.GENERIC_CONTACT_LIFECYCLE_STAGES,
    { coerce: String },
  );
  let stages;
  try {
    stages = typeof raw === "string" ? JSON.parse(raw) : raw;
  } catch {
    const error = new Error("Lifecycle stage configuration is invalid");
    error.code = "INVALID_LIFECYCLE_STAGE_CONFIG";
    throw error;
  }
  if (!Array.isArray(stages)) {
    const error = new Error("Lifecycle stage configuration is invalid");
    error.code = "INVALID_LIFECYCLE_STAGE_CONFIG";
    throw error;
  }
  return stages.flatMap((stage) => (
    Array.isArray(stage?.options) ? stage.options : []
  )).map((option) => ({
    id: String(option?.id || "").trim(),
    label: String(option?.label || option?.id || "").trim(),
  })).filter((option) => option.id && option.label);
}

function resolveGenericLifecycleStage(value, options) {
  const normalized = normalizeLifecycleValue(value);
  if (!normalized) return null;
  const directMatch = options.find((option) => (
    normalizeLifecycleValue(option.id) === normalized ||
    normalizeLifecycleValue(option.label) === normalized
  ))?.id;
  if (directMatch) return directMatch;
  const compatibilityId = GENERIC_IMPORT_LIFECYCLE_MAP.get(normalized);
  return options.find((option) => option.id === compatibilityId)?.id || null;
}

function matchesContactExportFilter(contact, req) {
  const status = normalizeQueryValue(req.query.status);
  if (status && normalizeQueryValue(contact.status) !== status) return false;

  const source = normalizeQueryValue(req.query.source);
  if (source && normalizeQueryValue(contact.source) !== source) return false;

  const assignedToId = String(req.query.assignedToId || "").trim();
  if (assignedToId && String(contact.assignedToId || "") !== assignedToId) return false;
  if (req.query.unassigned === "true" && contact.assignedToId) return false;

  const campaignId = String(req.query.campaignId || "").trim();
  if (campaignId && String(contact.callifiedCampaignId || "") !== campaignId) return false;

  const leadStatus = normalizeQueryValue(req.query.leadStatus);
  if (leadStatus && normalizeQueryValue(contact.callifiedLeadStatus) !== leadStatus) return false;

  const subBrand = normalizeQueryValue(req.query.subBrand);
  if (subBrand && normalizeQueryValue(contact.subBrand) !== subBrand) return false;

  const q = normalizeQueryValue(req.query.q);
  if (q) {
    const haystack = [
      contact.name,
      contact.email,
      contact.phone,
      contact.company,
      contact.title,
      contact.source,
      contact.callifiedLeadStatus,
      contact.assignedTo.name,
      contact.assignedTo.email,
    ].map((v) => String(v || "").toLowerCase()).join(" ");
    if (!haystack.includes(q)) return false;
  }

  return true;
}

router.get("/contacts", CONTACT_READ, async (req, res) => {
  const isGeneric = req.user.vertical === "generic";
  res.json({
    entity: "contacts",
    headers: CONTACT_IMPORT_COLS.map((c) => c.header),
    // Generic CRM accepts arbitrary mapped spreadsheets, so none of the
    // template headers are mandatory. The shared Wellness contact importer
    // retains its email requirement.
    optionalHeaders: CONTACT_IMPORT_COLS.map((c) => c.header).filter((header) => (
      isGeneric || header !== "email"
    )),
    sample: CONTACT_TEMPLATE_SAMPLE,
    thresholds: req.user.vertical === "generic"
      ? { rows: MAX_CONTACT_IMPORT_ROWS, bytes: CONTACT_IMPORT_MAX_BYTES }
      : { rows: MAX_IMPORT_ROWS, bytes: 5 * 1024 * 1024 },
  });
});

async function exportContacts(req, res, requestedLeadIds = null) {
  try {
    const requestedColumnResult = Array.isArray(req.body?.columns)
      ? await buildRequestedLeadExportColumns(req, req.body.columns)
      : null;
    if (requestedColumnResult?.error) {
      return res.status(400).json({ error: requestedColumnResult.error, code: "INVALID_EXPORT_COLUMNS" });
    }
    const where = tenantWhere(req, { deletedAt: null });
    if (requestedLeadIds !== null) where.id = { in: requestedLeadIds };
    const contacts = await prisma.contact.findMany({
      where,
      orderBy: req.user.vertical === "generic" ? { id: "desc" } : { createdAt: "desc" },
      ...(requestedLeadIds === null ? { take: 10000 } : {}),
      include: requestedColumnResult ? {
        assignedTo: { select: { id: true, name: true, email: true } },
        createdBy: { select: { id: true, name: true, email: true } },
        updatedBy: { select: { id: true, name: true, email: true } },
        webFormSubmissions: {
          select: { payloadJson: true, submittedAt: true, webForm: { select: { name: true } } },
          orderBy: { submittedAt: "desc" },
          take: 1,
        },
        touchpoints: {
          select: { source: true, medium: true, utmCampaign: true, utmTerm: true, utmContent: true, landingPage: true },
          orderBy: { timestamp: "desc" },
          take: 1,
        },
        customerPickups: { select: { pickupAddress: true }, where: { tenantId: req.user.tenantId }, take: 1 },
      } : {
        assignedTo: { select: { id: true, name: true, email: true } },
      },
    });
    const filtered = requestedLeadIds === null
      ? contacts.filter((contact) => matchesContactExportFilter(contact, req))
      : contacts;
    let exportRows = filtered;
    if (requestedColumnResult?.customDefinitions.length && filtered.length) {
      const definitions = requestedColumnResult.customDefinitions;
      const values = await prisma.leadCustomFieldValue.findMany({
        where: {
          tenantId: req.user.tenantId,
          contactId: { in: filtered.map((contact) => contact.id) },
          fieldId: { in: definitions.map((field) => field.id) },
        },
      });
      const definitionsById = new Map(definitions.map((definition) => [definition.id, definition]));
      const valuesByContact = new Map();
      for (const value of values) {
        const definition = definitionsById.get(value.fieldId);
        if (!definition) continue;
        let fieldValue = value.valueText;
        if (definition.fieldType === "number") fieldValue = value.valueNumber;
        else if (definition.fieldType === "date") fieldValue = value.valueDate;
        else if (definition.fieldType === "checkbox") fieldValue = value.valueBool;
        else if (definition.fieldType === "multiselect") {
          try { fieldValue = value.valueText ? JSON.parse(value.valueText).join(", ") : ""; } catch { fieldValue = value.valueText || ""; }
        }
        if (definition.fieldType === "date" && fieldValue instanceof Date) {
          fieldValue = fieldValue.toISOString().slice(0, 10);
        }
        const fieldsForContact = valuesByContact.get(value.contactId) || {};
        fieldsForContact[definition.fieldKey] = fieldValue;
        valuesByContact.set(value.contactId, fieldsForContact);
      }
      exportRows = filtered.map((contact) => ({
        ...contact,
        customFields: valuesByContact.get(contact.id) || {},
      }));
    }
    const selectedColumnKeys = new Set((requestedColumnResult?.columns || []).map((column) => column.key));
    if (req.user.vertical === "generic" && selectedColumnKeys.has("plotAssign") && exportRows.length) {
      const plotBookings = await prisma.plotBooking.findMany({
        where: {
          tenantId: req.user.tenantId,
          contactId: { in: exportRows.map((contact) => contact.id) },
          status: { not: "CANCELLED" },
        },
        orderBy: [{ contactId: "asc" }, { createdAt: "asc" }],
        select: {
          contactId: true,
          plotSiteId: true,
        },
      });
      const plotSites = plotBookings.length
        ? await prisma.plotSite.findMany({
            where: {
              tenantId: req.user.tenantId,
              id: { in: [...new Set(plotBookings.map((booking) => booking.plotSiteId))] },
            },
            select: { id: true, name: true, plotNumber: true },
          })
        : [];
      const plotSiteById = new Map(plotSites.map((plot) => [plot.id, plot]));
      const plotAssignByContact = new Map();
      for (const booking of plotBookings) {
        const plot = plotSiteById.get(booking.plotSiteId);
        if (!plot) continue;
        const plotLabel = plot.plotNumber
          ? `${plot.name || ""} (Plot ${plot.plotNumber})`
          : plot.name || "";
        if (!plotLabel) continue;
        const current = plotAssignByContact.get(booking.contactId) || [];
        if (!current.includes(plotLabel)) current.push(plotLabel);
        plotAssignByContact.set(booking.contactId, current);
      }
      exportRows = exportRows.map((contact) => ({
        ...contact,
        plotAssign: plotAssignByContact.get(contact.id)?.join(", ") || contact.plotAssign || "",
      }));
    }
    const contactIds = exportRows.map((contact) => contact.id);
    if (contactIds.length && (selectedColumnKeys.has("callifiedAi") || selectedColumnKeys.has("callifiedScore"))) {
      const [counts, latestLogs] = await Promise.all([
        selectedColumnKeys.has("callifiedAi")
          ? prisma.callLog.groupBy({
              by: ["contactId"],
              where: { tenantId: req.user.tenantId, contactId: { in: contactIds }, provider: "callified" },
              _count: { contactId: true },
            })
          : Promise.resolve([]),
        selectedColumnKeys.has("callifiedScore")
          ? prisma.callLog.findMany({
              where: { tenantId: req.user.tenantId, contactId: { in: contactIds }, provider: "callified" },
              orderBy: { createdAt: "desc" },
              select: { contactId: true, notes: true },
            })
          : Promise.resolve([]),
      ]);
      const callCountByContact = new Map(counts.map((row) => [row.contactId, row._count.contactId]));
      const scoreByContact = new Map();
      for (const log of latestLogs) {
        if (!scoreByContact.has(log.contactId)) {
          scoreByContact.set(log.contactId, latestCallifiedExportScore(log.notes));
        }
      }
      exportRows = exportRows.map((contact) => ({
        ...contact,
        ...(selectedColumnKeys.has("callifiedAi") ? { callifiedAiCount: callCountByContact.get(contact.id) || 0 } : {}),
        ...(selectedColumnKeys.has("callifiedScore") ? { callifiedScore: scoreByContact.get(contact.id) ?? "" } : {}),
      }));
    }
    if (req.user.vertical === "generic") {
      const statusLabels = { Lead: "New", Prospect: "Contacted", Customer: "Won", Junk: "Unqualified" };
      exportRows = exportRows.map((contact) => ({
        ...contact,
        status: statusLabels[contact.status] || contact.status || "New",
      }));
    }
    let columns = requestedColumnResult?.columns || CONTACT_EXPORT_COLS;
    if (req.user.vertical === "generic") {
      const timeZone = await getSetting(req.user.tenantId, KEYS.CALLIFIED_RETRY_TIMEZONE, {
        coerce: String, fallback: "UTC",
      });
      columns = columns.map((column) => {
        if (column.key !== "createdAt" && column.key !== "lastUpdated") return column;
        return {
          ...column,
          render: (contact) => formatGenericLeadExportTimestamp(
            column.key === "createdAt" ? contact.createdAt : contact.updatedAt,
            timeZone || "UTC",
          ),
        };
      });
    }
    const format = resolveExportFormat(req);
    const stamp = new Date().toISOString().slice(0, 10);
    const exportName = req.user.vertical === "generic" ? "leads" : "contacts";
    if (format === "xlsx") {
      const xlsxRows = exportRows.map((row) => (
        columns.map((column) => {
          const value = column.render ? column.render(row) : row[column.key];
          return sanitizeCellForExport(value);
        })
      ));
      const buf = toXlsxBuffer(columns.map((c) => c.header), xlsxRows, "Contacts Export");
      setXlsxDownloadHeaders(res, `${exportName}-export-${stamp}.xlsx`);
      return res.send(buf);
    }
    const csv = serializeRows(columns, exportRows);
    setCsvDownloadHeaders(res, `${exportName}-export-${stamp}.csv`);
    return res.send(csv);
  } catch (e) {
    console.error("[csv] contacts export error:", e.message);
    return res.status(500).json({ error: "Failed to export contacts" });
  }
}

router.get("/contacts/export.csv", CONTACT_EXPORT, async (req, res) => {
  return exportContacts(req, res);
});

router.post("/contacts/export.csv", CONTACT_EXPORT, async (req, res) => {
  const leadIds = req.body?.leadIds;
  const columns = req.body?.columns;
  const isValidLeadId = (id) => {
    if (typeof id === "number") return Number.isSafeInteger(id) && id > 0;
    if (typeof id !== "string" || !/^\d+$/.test(id)) return false;
    const numericId = Number(id);
    return Number.isSafeInteger(numericId) && numericId > 0;
  };
  if (!Array.isArray(leadIds) || leadIds.length > 10000 || leadIds.some((id) => !isValidLeadId(id))) {
    return res.status(400).json({
      error: "leadIds must be an array of up to 10000 positive integer IDs",
      code: "INVALID_EXPORT_LEAD_IDS",
    });
  }
  if (
    !Array.isArray(columns) ||
    columns.length < 1 ||
    columns.length > 500 ||
    columns.some((column) => (
      !column ||
      typeof column.key !== "string" ||
      !/^[A-Za-z][A-Za-z0-9_]*$/.test(column.key) ||
      typeof column.label !== "string" ||
      !column.label.trim() ||
      column.label.length > 200
    )) ||
    new Set(columns.map((column) => column.key)).size !== columns.length
  ) {
    return res.status(400).json({
      error: "columns must contain between 1 and 500 valid column selections",
      code: "INVALID_EXPORT_COLUMNS",
    });
  }
  return exportContacts(req, res, [...new Set(leadIds.map(Number))]);
});

router.get("/contacts/template.csv", CONTACT_READ, async (req, res) => {
  try {
    const format = resolveExportFormat(req);
    if (format === "xlsx") {
      const buf = toXlsxBuffer(CONTACT_IMPORT_COLS.map((c) => c.header), [CONTACT_TEMPLATE_SAMPLE], "Contacts Template");
      setXlsxDownloadHeaders(res, "contacts-template.xlsx");
      return res.send(buf);
    }
    const csv = serializeRows(CONTACT_IMPORT_COLS, [CONTACT_TEMPLATE_SAMPLE]);
    setCsvDownloadHeaders(res, "contacts-template.csv");
    return res.send(csv);
  } catch (e) {
    console.error("[csv] contacts template error:", e.message);
    res.status(500).json({ error: "Failed to build contacts template" });
  }
});

router.post("/contacts/import.csv", CONTACT_WRITE, contactImportUpload, async (req, res) => {
  try {
    const isGeneric = req.user.vertical === "generic";
    const parsed = readUploadedContactRows(req);
    if (!parsed) return res.status(400).json({ error: "No CSV body or file uploaded", code: "NO_CSV" });

    const { rows } = parsed;
    if (rows.length === 0) return res.status(400).json({ error: "CSV is empty", code: "EMPTY_CSV" });
    const maxRows = isGeneric ? MAX_CONTACT_IMPORT_ROWS : MAX_IMPORT_ROWS;
    if (rows.length > maxRows) {
      return res.status(413).json({ error: `Too many rows. Max ${maxRows}`, code: "TOO_MANY_ROWS" });
    }

    let imported = 0;
    let updated = 0;
    let skipped = 0;
    const errors = [];
    const importedContacts = [];
    let mapping = {};
    try { mapping = req.body?.mapping ? JSON.parse(req.body.mapping) : {}; } catch { mapping = {}; }
    if (isGeneric && mapping && typeof mapping === "object" && !Array.isArray(mapping)) {
      mapping = Object.fromEntries(
        Object.entries(mapping).map(([source, target]) => {
          // Generic CRM Status is independent from lifecycle stage. Even a
          // stale mapping must write a Status column to Contact.status.
          const normalizedSource = normalizeLifecycleValue(source);
          return [
            source,
            normalizedSource === "status" ? "status" : normalizeGenericImportTarget(target),
          ];
        }),
      );
      // Lifecycle stage is an automatic Generic CRM column and may be absent
      // from an older/saved mapping payload. Detect the source header directly
      // so its values still use the configured lifecycle options.
      const lifecycleSource = Object.keys(rows[0] || {}).find((source) => (
        normalizeLifecycleValue(source) === "lifecyclestage" ||
        normalizeLifecycleValue(source) === "lifecyclestagekey"
      ));
      const hasLifecycleTarget = Object.values(mapping).some(
        (target) => target === "lifecycleStageKey",
      );
      if (lifecycleSource && !hasLifecycleTarget) {
        mapping[lifecycleSource] = "lifecycleStageKey";
      }
      if (Object.values(mapping).some(isGenericProtectedImportTarget)) {
        return res.status(400).json({
          error: "Actions is a system-managed CRM field and cannot be updated by import. Map this column to a differently named custom field.",
          code: "PROTECTED_IMPORT_FIELD",
        });
      }
    }
    // Reject unknown Generic lead statuses before creating fields or writing
    // any rows, so a mixed file cannot be partially imported.
    if (isGeneric) {
      const normalizeStatus = (value) => {
        const key = String(value ?? "").trim().toLowerCase();
        return ({ new: "lead", prospect: "contacted", customer: "won", junk: "unqualified" })[key] || key;
      };
      const stages = JSON.parse(await getSetting(req.user.tenantId, KEYS.GENERIC_LEAD_STATUS_STAGES, { coerce: String }));
      const allowedStatuses = new Set(stages.flatMap((stage) => stage.options.flatMap((option) => (
        [normalizeStatus(option.status), normalizeStatus(option.label)]
      ))));
      const unknownStatuses = new Map();
      for (const sourceRow of rows) {
        const mappedRow = Object.fromEntries(Object.entries(mapping).map(([source, target]) => [target, sourceRow[source]]));
        const value = String(getSpreadsheetValue({ ...sourceRow, ...mappedRow }, ["status", "Status"])).trim();
        if (value && !allowedStatuses.has(normalizeStatus(value))) unknownStatuses.set(normalizeStatus(value), value);
      }
      if (unknownStatuses.size) {
        return res.status(400).json({
          error: `Unknown lead status(es): ${[...unknownStatuses.values()].join(", ")}. Please manage your lead statuses first, then import again.`,
          code: "UNKNOWN_LEAD_STATUSES",
        });
      }
    }
    let lifecycleOptions = [];
    if (isGeneric) lifecycleOptions = await loadGenericLifecycleOptions(req.user.tenantId, mapping);
    let mappingFieldTypes = {};
    try { mappingFieldTypes = req.body?.mappingFieldTypes ? JSON.parse(req.body.mappingFieldTypes) : {}; } catch { mappingFieldTypes = {}; }
    const customDefinitions = Object.keys(mapping).length
      ? await prisma.leadCustomFieldDefinition.findMany({ where: { tenantId: req.user.tenantId } })
      : [];
    if (isGeneric && Object.keys(mapping).length) {
      await ensureGenericImportDefinitions(mapping, mappingFieldTypes, customDefinitions, req.user.tenantId);
    }
    const loadAssigneeIdentityIndex = isGeneric
      ? createImportedAssigneeIdentityLoader(req.user.tenantId)
      : null;
    const assigneeResolutionCache = new Map();

    for (let i = 0; i < rows.length; i++) {
      const sourceRow = rows[i];
      const mappedRow = Object.keys(mapping).length
        ? Object.fromEntries(Object.entries(mapping).map(([source, target]) => [target, sourceRow[source]]))
        : {};
      // Generic CRM has automatic fields (notably Status) that are hidden
      // from the manual mapping list. Preserve the source columns so a
      // mapping for custom fields cannot accidentally drop Status, Email,
      // or other importer-recognized values. Wellness/Travel retain the
      // legacy mapped-row behavior.
      const row = isGeneric ? { ...sourceRow, ...mappedRow } : (Object.keys(mapping).length ? mappedRow : sourceRow);
      const rowImportSnapshot = isGeneric
        ? sanitizeJsonForStringColumn(buildGenericImportSnapshot(sourceRow, mapping))
        : null;
      const rowNumber = i + 2;
      const recordImportError = (field, reason, value = "") => {
        errors.push({ rowNumber, field, value, reason, data: sourceRow });
        skipped++;
      };
      try {
        const name = String(getSpreadsheetValue(row, ["name", "Name"])).trim();
        const email = String(getSpreadsheetValue(row, ["email", "Email"])).trim();
        const rawStatus = String(getSpreadsheetValue(row, ["status", "Status"]) || "Lead").trim();
        const status = isGeneric
          ? (rawStatus.toLowerCase() === "new" ? "Lead" : rawStatus)
          : [...ALLOWED_CONTACT_STATUSES].find(
            (allowedStatus) => allowedStatus.toLowerCase() === rawStatus.toLowerCase(),
          );
        if (!isGeneric && !email) {
          recordImportError("email", "missing email", email);
          continue;
        }
        if (email && !CONTACT_EMAIL_RE.test(email)) {
          recordImportError("email", `invalid email (${email})`, email);
          continue;
        }
        if (!isGeneric && !status) {
          recordImportError("status", `invalid status "${rawStatus}"`, rawStatus);
          continue;
        }

        const lifecycleStageRaw = getSpreadsheetValue(row, ["lifecycleStageKey"]);
        const lifecycleStageKey = isGeneric && lifecycleStageRaw
          ? resolveGenericLifecycleStage(lifecycleStageRaw, lifecycleOptions)
          : null;
        if (isGeneric && lifecycleStageRaw && !lifecycleStageKey) {
          recordImportError("lifecycleStageKey", `invalid lifecycle stage "${lifecycleStageRaw}"`, lifecycleStageRaw);
          continue;
        }

        const importedPhone = normalizePhoneValue(
          getSpreadsheetValue(row, ["phone", "phone_number", "phoneNumber", "mobile", "Mobile", "mobile_number", "mobileNumber", "sms_number", "smsNumber"]),
        );
        const phone = req.user?.vertical === "generic"
          ? normalizeGenericCrmPhone(importedPhone)
          : importedPhone;
        const company = String(getSpreadsheetValue(row, ["company", "Company"])).trim();
        const title = String(getSpreadsheetValue(row, ["title", "Title"])).trim();
        const source = String(getSpreadsheetValue(row, ["source", "Source", "lead_source", "leadSource", "Lead Source"])).trim();
        const firstName = String(getSpreadsheetValue(sourceRow, ["first name", "First name", "First Name", "first_name", "firstName"])).trim();
        const lastName = String(getSpreadsheetValue(sourceRow, ["last name", "Last name", "Last Name", "last_name", "lastName"])).trim();
        const genericFallbackName = [firstName, lastName].filter(Boolean).join(" ")
          || company
          || (email ? email.split("@")[0] : "")
          || (phone ? `Lead ${phone}` : "")
          || `Imported Lead ${i + 1}`;
        const createData = {
          // Contact.name remains required in the database. Generic imports
          // derive a display name instead of rejecting arbitrary spreadsheets
          // that do not contain a literal `name` column.
          name: sanitizeCellForExport(name || (isGeneric ? genericFallbackName : email.split("@")[0])),
          email: email || null,
          phone: phone || null,
          company: sanitizeCellForExport(company),
          title,
          status,
          source: source || null,
        };
        if (isGeneric && rowImportSnapshot) createData.genericImportDataJson = rowImportSnapshot;
        if (lifecycleStageKey) createData.lifecycleStageKey = lifecycleStageKey;
        const nativeImportData = isGeneric ? buildGenericNativeImportData(row) : {};
        if (isGeneric) {
          // Ownership must come only from an explicit mapping to the native
          // Assigned To field. Do not inspect the original spreadsheet headers
          // here, otherwise columns such as "Sales owner" get auto-imported
          // even when the user intentionally left them unmapped.
          const assigneeRaw = getSpreadsheetValue(mappedRow, [
            "assignedToId",
            "assignedTo",
          ]);
          if (String(assigneeRaw ?? "").trim()) {
            const assigneeResolution = await resolveImportedAssignee(
              assigneeRaw,
              req.user.tenantId,
              loadAssigneeIdentityIndex,
              assigneeResolutionCache,
            );
            if (!assigneeResolution.id) {
              recordImportError(
                "assignedTo",
                assigneeResolution.ambiguous
                  ? `sales owner is ambiguous after normalizing spaces and letter case: ${String(assigneeRaw).trim()}`
                  : `sales owner not found or inactive: ${String(assigneeRaw).trim()}`,
                assigneeRaw,
              );
              continue;
            }
            nativeImportData.assignedToId = assigneeResolution.id;
          }
          const auditMappings = [
            { target: "createdById", aliases: ["createdById", "createdBy"], label: "created by" },
            { target: "updatedById", aliases: ["updatedById", "updatedBy"], label: "updated by" },
          ];
          for (const auditMapping of auditMappings) {
            const raw = getSpreadsheetValue(mappedRow, auditMapping.aliases);
            if (!String(raw ?? "").trim()) continue;
            const auditUserResolution = await resolveImportedAssignee(
              raw,
              req.user.tenantId,
              loadAssigneeIdentityIndex,
              assigneeResolutionCache,
            );
            if (!auditUserResolution.id) {
              if (auditUserResolution.ambiguous) {
                recordImportError(
                  auditMapping.target,
                  `${auditMapping.label} user is ambiguous after normalizing spaces and letter case: ${String(raw).trim()}`,
                  raw,
                );
              } else {
              // Historical CSVs can reference users that no longer exist in
              // this tenant. Keep the import usable and attribute those rows
              // to the authenticated importer instead of rejecting them.
                nativeImportData[auditMapping.target] = req.user.userId;
              }
              continue;
            }
            nativeImportData[auditMapping.target] = auditUserResolution.id;
          }
          if (errors.at(-1)?.rowNumber === rowNumber) continue;
          nativeImportData.createdById ||= req.user.userId;
          nativeImportData.updatedById ||= req.user.userId;
        }
        Object.assign(createData, nativeImportData);
        // When the source only provides the original creation date, a newly
        // imported lead should not appear as updated at import time.
        if (isGeneric && createData.createdAt && !createData.updatedAt) {
          createData.updatedAt = createData.createdAt;
        }
        const customFields = {};
        for (const definition of customDefinitions) {
          // assignedTo/assignedToId are native Contact ownership fields. A
          // legacy custom field with the same key must not capture an import
          // that is now correctly mapped to the real owner relation.
          const normalizedDefinitionKey = String(definition.fieldKey || "").replace(/[^a-z0-9]/gi, "").toLowerCase();
          if (["action", "actions", "assignedto", "assignedtoid", "createdby", "createdbyid", "updatedby", "updatedbyid"].includes(normalizedDefinitionKey)) continue;
          const mappedKey = `cf_${definition.fieldKey}`;
          if (Object.prototype.hasOwnProperty.call(row, mappedKey)) {
            customFields[definition.fieldKey] = row[mappedKey];
          } else if (Object.prototype.hasOwnProperty.call(row, definition.fieldKey)) {
            customFields[definition.fieldKey] = row[definition.fieldKey];
          }
        }
        const updateData = {};
        if (email) updateData.email = email;
        if (name) updateData.name = sanitizeCellForExport(name);
        if (phone) updateData.phone = phone;
        if (company) updateData.company = sanitizeCellForExport(company);
        if (title) updateData.title = title;
        if (rawStatus) updateData.status = status;
        if (source) updateData.source = source;
        if (lifecycleStageKey) updateData.lifecycleStageKey = lifecycleStageKey;
        Object.assign(updateData, nativeImportData);
        // Imports must not rewrite the source record's creation timestamp or
        // make an unchanged lead look freshly updated. Prisma's @updatedAt
        // value is preserved by explicitly passing the existing timestamp.
        if (isGeneric) {
          delete updateData.createdAt;
          delete updateData.updatedAt;
          delete updateData.createdById;
          updateData.updatedById = nativeImportData.updatedById || req.user.userId;
          if (rowImportSnapshot) updateData.genericImportDataJson = rowImportSnapshot;
        }

        let existing = null;
        if (email) {
          existing = await prisma.contact.findFirst({
            where: { email, tenantId: req.user.tenantId },
            select: isGeneric
              ? { id: true, deletedAt: true, updatedAt: true }
              : { id: true, deletedAt: true },
          });
        }
        if (isGeneric && nativeImportData.externalId) {
          const externalMatch = await prisma.contact.findFirst({
            where: { externalId: nativeImportData.externalId, tenantId: req.user.tenantId },
            select: { id: true, email: true, deletedAt: true, updatedAt: true },
          });
          if (externalMatch && existing && externalMatch.id !== existing.id) {
            recordImportError(
              "id",
              `duplicate external ID "${nativeImportData.externalId}" is already assigned to another contact${externalMatch.email ? ` (${externalMatch.email})` : ""}`,
              nativeImportData.externalId,
            );
            continue;
          }
          if (externalMatch) existing = externalMatch;
        }
        // A supplied email is the authoritative identity for Generic CRM.
        // Do not let a stale/custom external ID or phone value redirect a
        // row with a different email onto an unrelated existing contact.
        // Fallback identifiers are only for rows that have no email.
        if (!email && !existing && isGeneric) {
          existing = await findContactByImportedExternalId(
            req.user.tenantId,
            customFields,
            customDefinitions,
          );
        }
        if (!email && !existing && isGeneric && phone) {
          // Email-less imports can still update an existing contact when the
          // row has a phone number. Phone is not unique: reject ambiguous
          // matches before any update or tombstone deletion.
          const matches = await prisma.contact.findMany({
            where: { phone, tenantId: req.user.tenantId },
            select: { id: true, deletedAt: true, updatedAt: true },
            orderBy: { id: "asc" },
            take: 2,
          });
          if (matches.length > 1) {
            recordImportError("phone", "ambiguous phone: multiple contacts match; supply email", phone);
            continue;
          }
          existing = matches[0] || null;
        }
        if (existing?.deletedAt) {
          await hardDeleteContact(prisma, existing.id);
          existing = null;
        }
        let wasExisting = Boolean(existing);
        if (existing) {
          if (isGeneric && existing.updatedAt) updateData.updatedAt = existing.updatedAt;
          await prisma.contact.update({ where: { id: existing.id }, data: updateData });
        } else {
          try {
            existing = await prisma.contact.create({ data: { ...createData, tenantId: req.user.tenantId }, select: { id: true } });
          } catch (createError) {
            // A concurrent import or a stale lookup can still race the
            // tenant/externalId unique constraint. Resolve that race as an
            // update so valid spreadsheet rows are not lost.
            if (isGeneric && nativeImportData.externalId && createError?.code === "P2002") {
              existing = await prisma.contact.findFirst({
                where: { externalId: nativeImportData.externalId, tenantId: req.user.tenantId },
                select: { id: true, deletedAt: true, updatedAt: true },
              });
              if (existing?.deletedAt) {
                await hardDeleteContact(prisma, existing.id);
                existing = null;
              }
              if (existing) {
                if (isGeneric && existing.updatedAt) updateData.updatedAt = existing.updatedAt;
                await prisma.contact.update({ where: { id: existing.id }, data: updateData });
                wasExisting = true;
              } else {
                throw createError;
              }
            } else {
              throw createError;
            }
          }
        }
        if (isGeneric) {
          await writeGenericImportedTracking(existing.id, req.user.tenantId, row);
          await writeImportedActivities(existing.id, req.user.tenantId, req.user.userId, row);
        }
        await writeImportedCustomFields(
          existing.id,
          req.user.tenantId,
          customFields,
          customDefinitions,
          { parallel: isGeneric && rows.length >= 100 },
        );
        // The Generic campaign engine is driven by the existing contact.created
        // event. CSV imports previously persisted a new contact without
        // emitting that event, so configured lead-joined campaigns never saw
        // these leads. Updates deliberately remain silent to preserve the
        // event's create-only semantics and avoid duplicate enrollments.
        if (!wasExisting && req.user.vertical === "generic") {
          try {
            await require("../lib/eventBus").emitEvent(
              "contact.created",
              { contactId: existing.id, userId: req.user.userId },
              req.user.tenantId,
              req.io,
            );
          } catch (eventError) {
            console.error("[csv_io] Generic contact.created event failed:", eventError.message);
          }
        }
        importedContacts.push({
          // Keep every original imported column in history so the successful
          // report can reproduce the complete spreadsheet, including custom
          // and unmapped columns. Canonical contact values below override any
          // raw aliases with the values actually persisted.
          ...sourceRow,
          importData: sourceRow,
          action: wasExisting ? "updated" : "created",
          reason: wasExisting ? "Existing contact matched and updated" : "New contact created",
          id: existing.id,
          name: createData.name,
          email,
          phone: phone || "",
          company,
          title,
          status,
          source,
        });
        if (wasExisting) updated++;
        else imported++;
      } catch (rowErr) {
        recordImportError("row", rowErr.message || "Import failed");
      }
    }

    await writeImportAudit(req, "Contact", { rowCount: rows.length, imported, updated, errorCount: errors.length });
    // History is supplemental metadata, not part of the contact mutation.
    // Never turn an already-completed import into a misleading 500 if this
    // best-effort write fails. Wellness uses this shared contact endpoint but
    // must not receive Generic-only history records.
    if (req.user.vertical === "generic") {
      try {
        const errorRows = errors.map((error) => ({
          ...error,
          action: "error",
          data: error.data || rows[Math.max(0, Number(error.rowNumber || 1) - 2)] || {},
        }));
        const historyData = {
            tenantId: req.user.tenantId,
            fileName: req.file?.originalname || "Uploaded contacts file",
            inserted: imported,
            updated,
            skipped,
            errors: errors.length,
            ...(hasGenericImportHistoryField("columns") ? { columns: Object.keys(rows[0] || {}) } : {}),
            contacts: importedContacts,
            errorRows,
        };
        try {
          await prisma.genericImportHistory.create({ data: historyData });
        } catch (historyError) {
          if (!isMissingGenericImportColumnsError(historyError)) throw historyError;
          const { columns: _columns, ...dataWithoutColumns } = historyData;
          await prisma.genericImportHistory.create({ data: dataWithoutColumns });
        }
      } catch (historyError) {
        console.error("[csv] failed to persist import history:", historyError.message);
      }
    }
    res.json({ imported, updated, skipped, errors, importedContacts });
  } catch (e) {
    console.error("[csv] contacts import error:", e.message);
    res.status(500).json({ error: "Failed to import contacts" });
  }
});
// ── Services ───────────────────────────────────────────────────────

const SERVICE_COLS = [
  { key: "id", header: "id" },
  { key: "name", header: "name" },
  { key: "category", header: "category" },
  { key: "categoryId", header: "categoryId" },
  { key: "ticketTier", header: "ticketTier" },
  { key: "basePrice", header: "basePrice" },
  { key: "durationMin", header: "durationMin" },
  { key: "description", header: "description" },
  { key: "isActive", header: "isActive" },
];

router.get("/services/export.csv", SERVICES_READ, async (req, res) => {
  try {
    const services = await prisma.service.findMany({
      where: tenantWhere(req),
      orderBy: { name: "asc" },
    });
    const csv = serializeRows(SERVICE_COLS, services);
    setCsvDownloadHeaders(res, "services-export.csv");
    res.send(csv);
  } catch (e) {
    console.error("[csv] services export error:", e.message);
    res.status(500).json({ error: "Failed to export services" });
  }
});

router.post("/services/import.csv", SERVICES_WRITE, upload.single("file"), async (req, res) => {
  try {
    const csvText = readUploadedCsv(req);
    if (!csvText) return res.status(400).json({ error: "No CSV body or file uploaded", code: "NO_CSV" });

    const { rows } = parseCsv(csvText);
    if (rows.length === 0) return res.status(400).json({ error: "CSV is empty", code: "EMPTY_CSV" });
    if (rows.length > MAX_IMPORT_ROWS) {
      return res.status(413).json({ error: `Too many rows. Max ${MAX_IMPORT_ROWS}`, code: "TOO_MANY_ROWS" });
    }

    let imported = 0;
    let updated = 0;
    const errors = [];

    for (let i = 0; i < rows.length; i++) {
      const row = rows[i];
      const rowNumber = i + 2; // 1-based + header offset
      try {
        const name = String(row.name || "").trim();
        if (!name) {
          errors.push({ rowNumber, reason: "missing name" });
          continue;
        }
        const data = {
          name,
          category: row.category ? String(row.category).trim() : null,
          ticketTier: row.ticketTier ? String(row.ticketTier).trim() : "medium",
          basePrice: row.basePrice ? parseFloat(row.basePrice) : 0,
          durationMin: row.durationMin ? parseInt(row.durationMin, 10) : 30,
          description: row.description ? String(row.description) : null,
          isActive: row.isActive ? row.isActive !== "false" : true,
        };
        if (row.categoryId && /^\d+$/.test(String(row.categoryId).trim())) {
          data.categoryId = parseInt(String(row.categoryId).trim(), 10);
        }
        const existing = await prisma.service.findFirst({
          where: tenantWhere(req, { name }),
        });
        if (existing) {
          await prisma.service.update({ where: { id: existing.id }, data });
          updated++;
        } else {
          await prisma.service.create({ data: { ...data, tenantId: req.user.tenantId } });
          imported++;
        }
      } catch (rowErr) {
        errors.push({ rowNumber, reason: rowErr.message });
      }
    }

    await writeImportAudit(req, "Service", { rowCount: rows.length, imported, updated, errorCount: errors.length });

    if (req.query.errorReport === "csv" && errors.length > 0) {
      setCsvDownloadHeaders(res, "services-errors.csv");
      return res.send(buildErrorReport(errors));
    }
    res.json({ imported, updated, skipped: errors.length, errors });
  } catch (e) {
    console.error("[csv] services import error:", e.message);
    res.status(500).json({ error: "Failed to import services" });
  }
});

// ── Products ───────────────────────────────────────────────────────

const PRODUCT_COLS = [
  { key: "id", header: "id" },
  { key: "name", header: "name" },
  { key: "sku", header: "sku" },
  { key: "description", header: "description" },
  { key: "price", header: "price" },
  { key: "isRecurring", header: "isRecurring" },
  { key: "currentStock", header: "currentStock" },
  { key: "threshold", header: "threshold" },
];

router.get("/products/export.csv", PRODUCTS_READ, async (req, res) => {
  try {
    const products = await prisma.product.findMany({
      where: tenantWhere(req),
      orderBy: { name: "asc" },
    });
    const csv = serializeRows(PRODUCT_COLS, products);
    setCsvDownloadHeaders(res, "products-export.csv");
    res.send(csv);
  } catch (e) {
    console.error("[csv] products export error:", e.message);
    res.status(500).json({ error: "Failed to export products" });
  }
});

router.post("/products/import.csv", PRODUCTS_WRITE, upload.single("file"), async (req, res) => {
  try {
    const csvText = readUploadedCsv(req);
    if (!csvText) return res.status(400).json({ error: "No CSV body or file uploaded", code: "NO_CSV" });

    const { rows } = parseCsv(csvText);
    if (rows.length === 0) return res.status(400).json({ error: "CSV is empty", code: "EMPTY_CSV" });
    if (rows.length > MAX_IMPORT_ROWS) {
      return res.status(413).json({ error: `Too many rows. Max ${MAX_IMPORT_ROWS}`, code: "TOO_MANY_ROWS" });
    }

    let imported = 0;
    let updated = 0;
    const errors = [];

    for (let i = 0; i < rows.length; i++) {
      const row = rows[i];
      const rowNumber = i + 2;
      try {
        const name = String(row.name || "").trim();
        if (!name) {
          errors.push({ rowNumber, reason: "missing name" });
          continue;
        }
        const sku = row.sku ? String(row.sku).trim() : null;
        const price = row.price ? parseFloat(row.price) : 0;
        if (Number.isNaN(price)) {
          errors.push({ rowNumber, reason: `invalid price: ${row.price}` });
          continue;
        }
        const data = {
          name,
          sku: sku || null,
          description: row.description || null,
          price,
          isRecurring: row.isRecurring ? row.isRecurring !== "false" : true,
          currentStock: row.currentStock ? parseInt(row.currentStock, 10) || 0 : 0,
          threshold: row.threshold ? parseInt(row.threshold, 10) || 0 : 0,
        };

        // Natural key: sku if present (sku has @unique global), else name (per tenant).
        let existing = null;
        if (sku) {
          existing = await prisma.product.findFirst({ where: { sku } });
          if (existing && existing.tenantId !== req.user.tenantId) {
            errors.push({ rowNumber, reason: `sku ${sku} already exists in another tenant` });
            continue;
          }
        }
        if (!existing) {
          existing = await prisma.product.findFirst({ where: tenantWhere(req, { name }) });
        }

        if (existing) {
          await prisma.product.update({ where: { id: existing.id }, data });
          updated++;
        } else {
          await prisma.product.create({ data: { ...data, tenantId: req.user.tenantId } });
          imported++;
        }
      } catch (rowErr) {
        errors.push({ rowNumber, reason: rowErr.message });
      }
    }

    await writeImportAudit(req, "Product", { rowCount: rows.length, imported, updated, errorCount: errors.length });

    if (req.query.errorReport === "csv" && errors.length > 0) {
      setCsvDownloadHeaders(res, "products-errors.csv");
      return res.send(buildErrorReport(errors));
    }
    res.json({ imported, updated, skipped: errors.length, errors });
  } catch (e) {
    console.error("[csv] products import error:", e.message);
    res.status(500).json({ error: "Failed to import products" });
  }
});

// ── Membership plans ───────────────────────────────────────────────

const MEMBERSHIP_PLAN_COLS = [
  { key: "id", header: "id" },
  { key: "name", header: "name" },
  { key: "description", header: "description" },
  { key: "durationDays", header: "durationDays" },
  { key: "price", header: "price" },
  { key: "currency", header: "currency" },
  { key: "entitlements", header: "entitlements" },
  { key: "isActive", header: "isActive" },
];

router.get("/membership-plans/export.csv", PRODUCTS_READ, async (req, res) => {
  try {
    const plans = await prisma.membershipPlan.findMany({
      where: tenantWhere(req),
      orderBy: { name: "asc" },
    });
    const csv = serializeRows(MEMBERSHIP_PLAN_COLS, plans);
    setCsvDownloadHeaders(res, "membership-plans-export.csv");
    res.send(csv);
  } catch (e) {
    console.error("[csv] membership plans export error:", e.message);
    res.status(500).json({ error: "Failed to export membership plans" });
  }
});

router.post("/membership-plans/import.csv", PRODUCTS_WRITE, upload.single("file"), async (req, res) => {
  try {
    const csvText = readUploadedCsv(req);
    if (!csvText) return res.status(400).json({ error: "No CSV body or file uploaded", code: "NO_CSV" });

    const { rows } = parseCsv(csvText);
    if (rows.length === 0) return res.status(400).json({ error: "CSV is empty", code: "EMPTY_CSV" });
    if (rows.length > MAX_IMPORT_ROWS) {
      return res.status(413).json({ error: `Too many rows. Max ${MAX_IMPORT_ROWS}`, code: "TOO_MANY_ROWS" });
    }

    let imported = 0;
    let updated = 0;
    const errors = [];

    for (let i = 0; i < rows.length; i++) {
      const row = rows[i];
      const rowNumber = i + 2;
      try {
        const name = String(row.name || "").trim();
        if (!name) {
          errors.push({ rowNumber, reason: "missing name" });
          continue;
        }
        const durationDays = row.durationDays ? parseInt(row.durationDays, 10) : NaN;
        if (Number.isNaN(durationDays) || durationDays <= 0) {
          errors.push({ rowNumber, reason: `invalid durationDays: ${row.durationDays}` });
          continue;
        }
        const price = row.price ? parseFloat(row.price) : NaN;
        if (Number.isNaN(price) || price < 0) {
          errors.push({ rowNumber, reason: `invalid price: ${row.price}` });
          continue;
        }
        // entitlements is a JSON string column. Validate parses.
        let entitlements = "[]";
        if (row.entitlements && String(row.entitlements).trim()) {
          try {
            const parsed = JSON.parse(row.entitlements);
            if (!Array.isArray(parsed)) throw new Error("entitlements must be a JSON array");
            entitlements = JSON.stringify(parsed);
          } catch (jsonErr) {
            errors.push({ rowNumber, reason: `invalid entitlements JSON: ${jsonErr.message}` });
            continue;
          }
        }
        const data = {
          name,
          description: row.description || null,
          durationDays,
          price,
          currency: row.currency ? String(row.currency).trim() : "INR",
          entitlements,
          isActive: row.isActive ? row.isActive !== "false" : true,
        };
        const existing = await prisma.membershipPlan.findFirst({ where: tenantWhere(req, { name }) });
        if (existing) {
          await prisma.membershipPlan.update({ where: { id: existing.id }, data });
          updated++;
        } else {
          await prisma.membershipPlan.create({ data: { ...data, tenantId: req.user.tenantId } });
          imported++;
        }
      } catch (rowErr) {
        errors.push({ rowNumber, reason: rowErr.message });
      }
    }

    await writeImportAudit(req, "MembershipPlan", { rowCount: rows.length, imported, updated, errorCount: errors.length });

    if (req.query.errorReport === "csv" && errors.length > 0) {
      setCsvDownloadHeaders(res, "membership-plans-errors.csv");
      return res.send(buildErrorReport(errors));
    }
    res.json({ imported, updated, skipped: errors.length, errors });
  } catch (e) {
    console.error("[csv] membership plans import error:", e.message);
    res.status(500).json({ error: "Failed to import membership plans" });
  }
});

// ── Bookings (export only) ─────────────────────────────────────────

const BOOKING_COLS = [
  { key: "id", header: "id" },
  { key: "bookingPageId", header: "bookingPageId" },
  { key: "contactName", header: "contactName" },
  { key: "contactEmail", header: "contactEmail" },
  { key: "contactPhone", header: "contactPhone" },
  { key: "scheduledAt", header: "scheduledAt", render: (r) => r.scheduledAt ? new Date(r.scheduledAt).toISOString() : "" },
  { key: "durationMins", header: "durationMins" },
  { key: "meetingUrl", header: "meetingUrl" },
  { key: "notes", header: "notes" },
  { key: "status", header: "status" },
  { key: "createdAt", header: "createdAt", render: (r) => r.createdAt ? new Date(r.createdAt).toISOString() : "" },
];

router.get("/bookings/export.csv", BOOKINGS_READ, async (req, res) => {
  try {
    const bookings = await prisma.booking.findMany({
      where: tenantWhere(req),
      orderBy: { scheduledAt: "desc" },
      take: 10000,
    });
    const csv = serializeRows(BOOKING_COLS, bookings);
    setCsvDownloadHeaders(res, "bookings-export.csv");
    res.send(csv);
  } catch (e) {
    console.error("[csv] bookings export error:", e.message);
    res.status(500).json({ error: "Failed to export bookings" });
  }
});


const GENERIC_CSV_RESOURCES = {
  contacts: {
    columns: CONTACT_COLS,
    sample: {
      id: "",
      name: "Asha Mehra",
      email: "asha@example.com",
      phone: "+919876543210",
      company: "Acme Ltd",
      title: "Founder",
      status: "Lead",
      source: "website",
      createdAt: "",
    },
  },
  services: {
    columns: SERVICE_COLS,
    sample: {
      id: "",
      name: "Consultation",
      category: "General",
      categoryId: "",
      ticketTier: "medium",
      basePrice: "500",
      durationMin: "30",
      description: "Introductory service",
      isActive: "true",
    },
  },
  products: {
    columns: PRODUCT_COLS,
    sample: {
      id: "",
      name: "Starter Plan",
      sku: "STARTER-001",
      description: "Entry product",
      price: "999",
      isRecurring: "false",
      currentStock: "0",
      threshold: "0",
    },
  },
  "membership-plans": {
    columns: MEMBERSHIP_PLAN_COLS,
    sample: {
      id: "",
      name: "Gold",
      description: "Premium plan",
      durationDays: "365",
      price: "9999",
      currency: "INR",
      entitlements: "[]",
      isActive: "true",
    },
  },
  bookings: {
    columns: BOOKING_COLS,
    sample: {
      id: "",
      bookingPageId: "",
      contactName: "Asha Mehra",
      contactEmail: "asha@example.com",
      contactPhone: "+919876543210",
      scheduledAt: "2026-07-23T10:30:00.000Z",
      durationMins: "30",
      meetingUrl: "https://meet.example/abc",
      notes: "follow-up",
      status: "BOOKED",
      createdAt: "",
    },
  },
};

function genericResource(req, res) {
  const def = GENERIC_CSV_RESOURCES[req.params.entity];
  if (!def) {
    res.status(404).json({ error: `Unknown CSV resource '${req.params.entity}'`, code: "UNKNOWN_CSV_RESOURCE" });
    return null;
  }
  return def;
}

router.get("/:entity/template.csv", requireGenericResourcePermission("read"), (req, res) => {
  const def = genericResource(req, res);
  if (!def) return;
  const csv = serializeRows(def.columns, [def.sample]);
  setCsvDownloadHeaders(res, `${req.params.entity}-template.csv`);
  res.send(csv);
});

router.get("/:entity", requireGenericResourcePermission("read"), (req, res) => {
  const def = genericResource(req, res);
  if (!def) return;
  res.json({
    entity: req.params.entity,
    headers: def.columns.map((c) => c.header),
    sample: def.sample,
    thresholds: { rows: MAX_IMPORT_ROWS, bytes: 5 * 1024 * 1024 },
  });
});
module.exports = router;
