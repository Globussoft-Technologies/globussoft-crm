const express = require("express");
const {
  verifyToken,
  RBAC_DENIED_MESSAGE,
  RBAC_DENIED_CODE,
} = require("../middleware/auth");
const {
  requirePermission,
  requireAnyPermission,
  userHasPermission,
} = require("../middleware/requirePermission");
const { roleOrWellnessPermissionForSharedRoute } = require("../middleware/wellnessPermissionGate");
const { resolveTenantVerticalDetailed } = require("../lib/tenantVertical");
const router = express.Router();
const prisma = require("../lib/prisma");
const audienceController = require("../controllers/audienceController");
const {
  ensureEmail,
  ensureNumberInRange,
  ensureEnum,
  ensureStringLength,
  ensureGst,
  ensureDateInRange,
  httpFromPrismaError,
} = require("../lib/validators");
const { writeAudit, diffFields } = require("../lib/audit");
const { matchingContactIds, distinctValues } = require("../lib/leadDerivedFilters");
const { leadDuplicateIds } = require("../lib/leadDuplicateIds");
const { markFirstResponseIfNeeded } = require("../lib/leadSla");
const {
  normalizePhone,
  computeDuplicateGroupKey,
  findDuplicateContactFull,
} = require("../utils/deduplication");
const { notify } = require("../lib/notificationService");
const { notifyAdminsOfNewLead } = require("../lib/leadNotifications");
const {
  getSetting,
  setSetting,
  KEYS,
  normalizeWorkspaceTimezone,
} = require("../lib/tenantSettings");
const { parseDateTimeLocalInTZ, formatInTenantTZ } = require('../lib/datetime');
const {
  evaluateAutoCampaignRules,
} = require("../lib/callifiedAutoCampaignRules");
const callifiedClient = require("../services/callifiedClient");
const s3Service = require("../services/s3Service");
const {
  CALL_STATUS,
  normalizeLeadStatus,
} = require("../lib/callifiedLeadStatus");
const { sanitizeText } = require("../lib/sanitizeJson");
const { getLeadCustomFieldValues } = require("../lib/leadCustomFieldValues");
const { normalizePhoneValue, normalizeGenericCrmPhone } = require("../lib/phoneFormatting");
const { decodeGenericRichText } = require("../lib/genericRichText");
const {
  deleteContactDependents,
  hardDeleteContact,
  hardDeleteContacts,
} = require("../lib/contactHardDelete");
// #464: field-level permission enforcement. The fieldFilter middleware
// existed but was never called from any route; rules saved via the
// FieldPermissions UI had zero effect on read/write payloads. Default
// (no rule in DB) is full access.
const {
  filterReadFields,
  filterWriteFields,
} = require("../middleware/fieldFilter");

const CONTACT_TAG_LIMIT = 50;
const CONTACT_TAG_MAX_LENGTH = 80;
// eslint-disable-next-line no-control-regex
const CONTACT_TAG_CONTROL_RE = /[\x00-\x1F\x7F]/;
const CONTACT_TAG_CATALOG_KEY = 'generic.contactTagCatalog';
const CONTACT_TAG_COLOR_RE = /^#[0-9a-f]{6}$/i;
const CONTACT_TAG_DEFAULT_COLORS = ['#2563eb', '#7c3aed', '#0891b2', '#059669', '#d97706', '#db2777', '#dc2626'];

function canonicalAttachmentUrl(fileUrl) {
  if (typeof fileUrl !== "string") return fileUrl;
  return fileUrl.replace(/^\/uploads\/web-forms\//, "/api/uploads/web-forms/");
}

function attachmentContentType(attachment) {
  if (attachment.mimeType) return attachment.mimeType;
  const filename = String(attachment.filename || attachment.fileUrl || "").toLowerCase();
  const extensionTypes = {
    ".pdf": "application/pdf",
    ".csv": "text/csv",
    ".json": "application/json",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".png": "image/png",
    ".gif": "image/gif",
    ".webp": "image/webp",
  };
  const extension = Object.keys(extensionTypes).find((suffix) => filename.endsWith(suffix));
  return extension ? extensionTypes[extension] : "application/octet-stream";
}

// Contacts pagination must be ordered in the database. Sorting a single page
// in the browser produces a different order on every page and can hide the
// actual first/last result. Keep this allowlist explicit so a query parameter
// can never become an arbitrary Prisma property.
const CONTACT_LIST_SORTS = Object.freeze({
  id: (direction) => ({ id: direction }),
  name: (direction) => ({ name: direction }),
  email: (direction) => ({ email: direction }),
  phone: (direction) => ({ phone: direction }),
  whatsappPhone: (direction) => ({ whatsappPhone: direction }),
  company: (direction) => ({ company: direction }),
  aiScore: (direction) => ({ aiScore: direction }),
  status: (direction) => ({ status: direction }),
  assignedTo: (direction) => ({ assignedTo: { name: direction } }),
  createdAt: (direction) => ({ createdAt: direction }),
});

// Keep the deletedAt filter for backwards compatibility with old tombstone
// rows. New deletes are hard deletes, so this only hides rows created before
// the hard-delete policy was introduced.
function applyDeletedAtFilter(where, includeDeleted) {
  if (includeDeleted) return where;
  where.deletedAt = null;
  return where;
}

function parseContactTags(tagsJson) {
  if (!tagsJson) return [];
  try {
    const parsed =
      typeof tagsJson === "string" ? JSON.parse(tagsJson) : tagsJson;
    if (!Array.isArray(parsed)) return [];
    return parsed
      .map((tag) => (typeof tag === "string" ? tag.trim() : ""))
      .filter(Boolean);
  } catch (_e) {
    return [];
  }
}

function normalizeContactPhone(contact, genericCrm = false) {
  if (!genericCrm) return contact;
  if (!contact || typeof contact !== "object") return contact;
  if (
    contact.phone === null ||
    contact.phone === undefined ||
    String(contact.phone).trim() === ""
  ) {
    return contact;
  }
  const normalizedPhone = normalizeGenericCrmPhone(contact.phone);
  return normalizedPhone === contact.phone
    ? contact
    : { ...contact, phone: normalizedPhone };
}

/**
 * Build the payload a contact.* workflow rule sees.
 *
 * `previous` is the prior-value snapshot the changed / changed_to /
 * changed_from condition operators read. Without it a rule can only test the
 * post-update state, which makes "status moved off Lead" or "owner was
 * reassigned" impossible to express. Optional so the create path — where
 * there is no prior state — simply omits it.
 */
function workflowContactPayload(
  contact,
  userId,
  changedFields = [],
  previous = null,
  genericCrm = false,
) {
  const callifiedStatus = String(
    contact.callifiedLeadStatus || "",
  ).toLowerCase();
  const isJunk = contact.status === "Junk" || callifiedStatus === "junk";
  const isQualified =
    ["Prospect", "Customer"].includes(contact.status) ||
    callifiedStatus === "qualified";
  const externalId = contact.externalId || null;
  const contactPhoneDigits = String(contact.phone || "").replace(/\D/g, "");
  const genericWorkflowPhone = contact.phone
    ? normalizeGenericCrmPhone(contact.phone, contactPhoneDigits.length === 10 ? "91" : "")
    : contact.phone;
  const workflowPhone = genericCrm
    ? (genericWorkflowPhone && !String(genericWorkflowPhone).startsWith("+")
      ? `+${genericWorkflowPhone}`
      : genericWorkflowPhone)
    : (contact.phone ? normalizePhoneValue(contact.phone) : contact.phone);
  return {
    contactId: contact.id,
    name: contact.name,
    email: contact.email,
    phone: workflowPhone,
    company: contact.company,
    title: contact.title,
    status: contact.status,
    source: contact.source,
    tags: parseContactTags(contact.tagsJson),
    aiScore: contact.aiScore,
    assignedToId: contact.assignedToId,
    firstTouchSource: contact.firstTouchSource,
    lastTouchSource: contact.lastTouchSource,
    callifiedLeadStatus: contact.callifiedLeadStatus,
    callifiedLeadStatusReason: contact.callifiedLeadStatusReason,
    externalId,
    metaLeadgenId:
      typeof externalId === "string" && externalId.startsWith("meta:")
        ? externalId.slice(5)
        : null,
    metaSignal: isJunk ? "junk" : isQualified ? "qualified" : null,
    metaIsJunk: isJunk,
    metaIsQualified: isQualified,
    changedFields,
    ...(contact.customFields || {}),
    ...(previous ? { previous } : {}),
    userId,
    tenantId: contact.tenantId,
  };
}

function normalizeGenericWebhookPhone(phone) {
  if (!phone) return phone;
  const digits = String(phone).replace(/\D/g, "");
  const normalized = normalizeGenericCrmPhone(
    phone,
    digits.length === 10 ? "91" : "",
  );
  return normalized && !String(normalized).startsWith("+")
    ? `+${normalized}`
    : normalized;
}

function serializeContactTags(contact, genericCrm = false) {
  if (!contact || typeof contact !== "object") return contact;
  const { tagsJson, genericImportDataJson, ...rest } = normalizeContactPhone(contact, genericCrm);
  let genericImportData = {};
  if (genericCrm && genericImportDataJson) {
    try {
      const parsed = typeof genericImportDataJson === "string"
        ? JSON.parse(genericImportDataJson)
        : genericImportDataJson;
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) genericImportData = parsed;
    } catch (_error) {
      genericImportData = {};
    }
  }
  return { ...rest, tags: parseContactTags(tagsJson), ...(genericCrm ? { genericImportData } : {}) };
}

function serializeContactTagsBatch(contacts, genericCrm = false) {
  if (!Array.isArray(contacts)) return contacts;
  return contacts.map((contact) => serializeContactTags(contact, genericCrm));
}

function isGenericCrmRequest(req) {
  return (req.user?.vertical || "generic") === "generic";
}

async function isGenericLeadTenant(req) {
  const tenant = await prisma.tenant.findUnique({
    where: { id: req.user.tenantId }, select: { vertical: true },
  });
  return tenant?.vertical === 'generic';
}

function normalizePhoneForRequest(req, phone) {
  if (!phone) return phone;
  return isGenericCrmRequest(req)
    ? normalizeGenericCrmPhone(phone)
    : normalizePhoneValue(phone);
}

function normalizeContactTagValue(raw) {
  return sanitizeText(String(raw || "")).trim();
}

function normalizeContactTagColor(raw) {
  const color = String(raw || '').trim();
  return CONTACT_TAG_COLOR_RE.test(color) ? color.toLowerCase() : '';
}

function defaultContactTagColor(name) {
  let hash = 0;
  for (const char of String(name || '')) hash = ((hash << 5) - hash + char.charCodeAt(0)) | 0;
  return CONTACT_TAG_DEFAULT_COLORS[Math.abs(hash) % CONTACT_TAG_DEFAULT_COLORS.length];
}

function parseContactTagCatalog(raw) {
  let values = raw;
  if (typeof raw === 'string') {
    try { values = JSON.parse(raw); } catch (_e) { values = []; }
  }
  if (!Array.isArray(values)) {
    values = values && typeof values === 'object'
      ? Object.entries(values).map(([name, color]) => ({ name, color }))
      : [];
  }
  const seen = new Set();
  return values.reduce((result, item) => {
    const name = normalizeContactTagValue(item?.name);
    if (!name) return result;
    const key = name.toLowerCase();
    if (seen.has(key)) return result;
    seen.add(key);
    result.push({ name, color: normalizeContactTagColor(item?.color) || defaultContactTagColor(name) });
    return result;
  }, []);
}

async function readContactTagCatalog(tenantId) {
  const raw = await getSetting(tenantId, CONTACT_TAG_CATALOG_KEY, { coerce: (value) => value, fallback: '[]' });
  return parseContactTagCatalog(raw);
}

async function writeContactTagCatalog(tenantId, catalog) {
  await setSetting(tenantId, CONTACT_TAG_CATALOG_KEY, JSON.stringify(catalog), { category: 'general' });
}

async function requireGenericContactTags(req, res) {
  const tenant = await prisma.tenant.findUnique({
    where: { id: req.user.tenantId },
    select: { vertical: true },
  });
  if (tenant?.vertical !== 'generic') {
    res.status(404).json({ error: 'Contact tag catalog not found' });
    return false;
  }
  return true;
}

function normalizeContactTagsInput(raw) {
  if (raw === undefined) return { hasValue: false, tags: [] };
  if (raw === null || raw === "") return { hasValue: true, tags: [] };

  let values = raw;
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    if (!trimmed) return { hasValue: true, tags: [] };
    try {
      values = JSON.parse(trimmed);
    } catch (_e) {
      values = trimmed.split(",");
    }
  }

  if (!Array.isArray(values)) {
    return {
      error: {
        status: 400,
        error: "tags must be an array of strings",
        code: "INVALID_TAGS",
      },
    };
  }
  if (values.length > CONTACT_TAG_LIMIT) {
    return {
      error: {
        status: 400,
        error: `A contact can have at most ${CONTACT_TAG_LIMIT} tags`,
        code: "TOO_MANY_TAGS",
      },
    };
  }

  const seen = new Set();
  const tags = [];
  for (const value of values) {
    if (typeof value !== "string") {
      return {
        error: {
          status: 400,
          error: "tags must be an array of strings",
          code: "INVALID_TAGS",
        },
      };
    }
    const tag = sanitizeText(value);
    if (!tag) continue;
    if (CONTACT_TAG_CONTROL_RE.test(tag)) {
      return {
        error: {
          status: 400,
          error: "tags contain invalid control characters",
          code: "INVALID_TAGS",
        },
      };
    }
    if (tag.length > CONTACT_TAG_MAX_LENGTH) {
      return {
        error: {
          status: 400,
          error: `Each tag must be ${CONTACT_TAG_MAX_LENGTH} characters or less`,
          code: "TAG_TOO_LONG",
        },
      };
    }
    const key = tag.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    tags.push(tag);
  }
  return { hasValue: true, tags };
}

// #160 #166 #168: shared validator for create + update payloads on Contact.
const LEGACY_CONTACT_STATUSES = ["Lead", "Prospect", "Customer", "Churned", "Junk"];
const GENERIC_CONTACT_STATUSES = [
  "New", "Contacted", "Won", "Churned", "Junk",
  "Interested", "Unqualified", "Qualified", "Lost",
];
const GENERIC_ACCEPTED_CONTACT_STATUSES = [
  ...GENERIC_CONTACT_STATUSES,
  ...LEGACY_CONTACT_STATUSES,
];

async function allowedContactStatuses(req, submittedStatus) {
  if (!isGenericCrmRequest(req)) return LEGACY_CONTACT_STATUSES;
  if (!submittedStatus || GENERIC_ACCEPTED_CONTACT_STATUSES.includes(submittedStatus)) return GENERIC_ACCEPTED_CONTACT_STATUSES;
  const raw = await getSetting(req.user.tenantId, KEYS.GENERIC_LEAD_STATUS_STAGES, { coerce: String });
  const stages = JSON.parse(raw);
  return [...GENERIC_ACCEPTED_CONTACT_STATUSES, ...stages.flatMap((stage) => stage.options.map((option) => option.status))];
}
const WELLNESS_CONTACT_LIFECYCLE_STAGES = {
  new: { label: "New", status: "Lead" },
  contacted: { label: "Contacted", status: "Prospect" },
  interested: { label: "Interested", status: "Prospect" },
  qualified: { label: "Qualified", status: "Prospect" },
  booked: { label: "Booked", status: "Customer" },
  active_patient: { label: "Active Patient", status: "Customer" },
  not_interested: { label: "Not Interested", status: "Churned", negative: true },
  not_qualified: { label: "Not Qualified", status: "Churned", negative: true },
  lost_lead: { label: "Lost Lead", status: "Churned", negative: true },
};
const WELLNESS_CONTACT_LIFECYCLE_STAGE_INDEX = {
  new: 0,
  contacted: 1,
  interested: 2,
  not_interested: 2,
  qualified: 3,
  not_qualified: 3,
  booked: 4,
  lost_lead: 4,
  active_patient: 5,
};
const WELLNESS_CONTACT_STATUS_STAGE_INDEX = {
  Lead: 0,
  Prospect: 1,
  Customer: 5,
  Churned: 4,
  Junk: 3,
};

// Generic CRM status compatibility. Existing rows may still contain the
// pre-v3.9 lifecycle values; filters must treat them as their replacement
// values until the idempotent boot backfill has updated every Generic tenant.
const GENERIC_STATUS_ALIASES = Object.freeze({
  New: ["New", "Lead"],
  Contacted: ["Contacted", "Prospect"],
  Interested: ["Interested"],
  Unqualified: ["Unqualified", "Junk"],
  Qualified: ["Qualified"],
  Lost: ["Lost"],
  Won: ["Won", "Customer"],
  Churned: ["Churned"],
});
const GENERIC_PERSISTED_STATUS_BY_LABEL = Object.freeze({
  New: "Lead",
});
const GENERIC_STATUS_LABEL_BY_VALUE = Object.freeze(
  Object.fromEntries(
    Object.entries(GENERIC_STATUS_ALIASES).flatMap(([label, values]) =>
      values.map((value) => [value.toLowerCase(), label]),
    ),
  ),
);

function genericStatusAliases(values) {
  return [...new Set(values.flatMap((raw) => {
    const value = String(raw || "").trim();
    const label = GENERIC_STATUS_LABEL_BY_VALUE[value.toLowerCase()] || value;
    return GENERIC_STATUS_ALIASES[label] || [value];
  }).filter(Boolean))];
}

function normalizeGenericPersistedStatus(status) {
  const value = String(status || "").trim();
  return GENERIC_PERSISTED_STATUS_BY_LABEL[value] || value;
}

function buildGenericStatusFilterClause(operator, values) {
  const aliases = genericStatusAliases(values);
  if (aliases.length === 0) return null;
  if (operator === "contains") return { status: { in: aliases } };
  if (operator === "not_contains") return { status: { notIn: aliases } };
  return null;
}

function validateContactInput(
  body,
  { isUpdate = false, requireEmail = !isUpdate, allowedStatuses = LEGACY_CONTACT_STATUSES } = {},
) {
  // Email — required on create, optional on update; if present, must parse.
  const emailErr = ensureEmail(body.email, { required: requireEmail });
  if (emailErr) return emailErr;
  // Name — string length cap, prevents Prisma column-overflow 500s (#165).
  // #337: name is a required field on create AND must contain non-whitespace
  // content. The `ensureStringLength` helper trims before the empty-check by
  // default, so "   " is rejected with NAME_REQUIRED. Stays optional on
  // update so a PATCH that doesn't touch name still validates.
  const nameErr = ensureStringLength(body.name, {
    max: 200,
    field: "name",
    required: !isUpdate,
  });
  if (nameErr) return nameErr;
  // aiScore — bounded 0–100; UI renders "X/100" so anything else is broken (#166).
  if (body.aiScore !== undefined && body.aiScore !== null) {
    const scoreErr = ensureNumberInRange(body.aiScore, {
      min: 0,
      max: 100,
      field: "aiScore",
      code: "INVALID_AISCORE",
    });
    if (scoreErr) return scoreErr;
  }
  // status — keep open enum but reject obvious junk like "C" (importer #154 already does this).
  if (body.status !== undefined && body.status !== null && body.status !== "") {
    const stErr = ensureEnum(
      body.status,
      allowedStatuses,
      { field: "status" },
    );
    if (stErr) return stErr;
  }
  // #600 — wellness extras. Optional in both verticals (the Lead form gates
  // them by tenant.vertical; this validator stays vertical-agnostic so a
  // generic CRM contact can still receive a treatmentOfInterest from a
  // future tooling integration without surprising 400s). Length-cap mirrors
  // the existing 191-char Contact column convention.
  if (
    body.treatmentOfInterest !== undefined &&
    body.treatmentOfInterest !== null &&
    body.treatmentOfInterest !== ""
  ) {
    const tErr = ensureStringLength(body.treatmentOfInterest, {
      max: 191,
      field: "treatmentOfInterest",
    });
    if (tErr) return tErr;
  }
  for (const idField of [
    "preferredLocationId",
    "preferredPractitionerId",
    "callifiedCampaignId",
  ]) {
    if (
      body[idField] !== undefined &&
      body[idField] !== null &&
      body[idField] !== ""
    ) {
      const v = Number(body[idField]);
      if (!Number.isInteger(v) || v <= 0) {
        return {
          status: 400,
          error: `${idField} must be a positive integer`,
          code: "INVALID_ID",
        };
      }
    }
  }
  // PRD Gap §1.1c — GST validation. Optional + 15-char India GSTIN format
  // gate. Invalid input returns 400 INVALID_GST instead of falling through
  // to a Prisma column-overflow 500 (gst column has no max-length cap, so
  // the validator IS the only gate against bogus input).
  if (body.gst !== undefined && body.gst !== null && body.gst !== "") {
    const gstErr = ensureGst(body.gst);
    if (gstErr) return gstErr;
  }
  // PRD_TRAVEL_GST_COMPLIANCE FR-3.5.2 (G034) + slice-3 stateCode shape —
  // ISO-3166-2-style state codes, max 10 chars. Both columns share the
  // same format pattern (e.g. "IN-MH"). We don't enforce the IN- prefix
  // here (format-agnostic per gstStateCodeResolver.js docs) — the
  // resolver returns whatever the DB stores. Length-cap is the only
  // gate against Prisma column-overflow.
  for (const sc of ["stateCode", "billingStateCode"]) {
    if (body[sc] !== undefined && body[sc] !== null && body[sc] !== "") {
      const scErr = ensureStringLength(body[sc], { max: 10, field: sc });
      if (scErr) return scErr;
    }
  }
  // PRD Gap §1.1a / §1.1d — anniversary + birthDate. Both optional, both
  // validated as bounded dates (≥1900, ≤+1y from now). The +1y upper
  // bound on anniversary catches "anniversary in 2099" data-entry typos
  // while still allowing a near-future "next anniversary" scheduling
  // pattern. birthDate uses the same bounds as Patient.dob (no future
  // dates allowed) via ensureDob.
  if (
    body.birthDate !== undefined &&
    body.birthDate !== null &&
    body.birthDate !== ""
  ) {
    const bdErr = ensureDateInRange(body.birthDate, {
      minYear: 1900,
      maxYear: new Date().getUTCFullYear(),
      field: "birthDate",
      code: "INVALID_BIRTHDATE",
    });
    if (bdErr) return bdErr;
    const d = new Date(body.birthDate);
    if (d.getTime() > Date.now()) {
      return {
        status: 400,
        error: "birthDate cannot be in the future",
        code: "INVALID_BIRTHDATE",
      };
    }
  }
  if (
    body.anniversary !== undefined &&
    body.anniversary !== null &&
    body.anniversary !== ""
  ) {
    const annErr = ensureDateInRange(body.anniversary, {
      minYear: 1900,
      maxYear: new Date().getUTCFullYear() + 1,
      field: "anniversary",
      code: "INVALID_ANNIVERSARY",
    });
    if (annErr) return annErr;
  }
  return null;
}

// Contact ID fields are rendered by HTML selects, whose values arrive as
// strings even when the selected option represents an integer. Call this only
// after validateContactInput has confirmed that each supplied value is a
// positive integer, so Prisma receives Int values rather than numeric strings.
const CONTACT_INTEGER_ID_FIELDS = [
  "preferredLocationId",
  "preferredPractitionerId",
  "callifiedCampaignId",
];

function coerceValidatedContactIds(data) {
  for (const field of CONTACT_INTEGER_ID_FIELDS) {
    if (data[field] === "") {
      data[field] = null;
    } else if (data[field] !== undefined && data[field] !== null) {
      data[field] = Number(data[field]);
    }
  }
  return data;
}

async function canViewAllLeads(req) {
  if (!req || !req.user) return false;
  const vertical = req.user.vertical || "generic";
  if (vertical === "wellness") {
    return userHasPermission(req.user, "leads", "read");
  }
  // Travel keeps the stricter rule: only ADMIN can see the full tenant.
  // Generic CRM keeps ADMIN/MANAGER unrestricted, while the tenant's lead
  // visibility setting controls every other staff role.
  if (vertical === "travel") {
    return req.user.role === "ADMIN";
  }
  if (["ADMIN", "MANAGER"].includes(req.user.role)) return true;
  if (!req._leadVisibilityPromise) {
    req._leadVisibilityPromise = getSetting(
      req.user.tenantId,
      KEYS.GENERIC_LEAD_VISIBILITY,
      {
        coerce: (value) => String(value || "closed").trim().toLowerCase(),
        fallback: "closed",
      },
    ).catch(() => "closed");
  }
  return (await req._leadVisibilityPromise) === "open";
}

async function canReassignLead(req, contact) {
  if (!req || !req.user || !contact) return false;
  const vertical = req.user.vertical || "generic";
  if (vertical === "wellness") {
    return userHasPermission(req.user, "leads", "update");
  }
  if (req.user.role === "ADMIN") return true;
  return (
    vertical === "travel" &&
    Number(contact.assignedToId) === Number(req.user.userId)
  );
}

// Freshsales-style "Filter by" panel — field allowlist. Each entry maps a
// UI-facing field key to a real Contact column (or the two joined columns,
// owner/territory, which resolve to a User/Territory row for their label).
// `kind: "text"` fields support contains/does not contain/is empty/is not
// empty. `kind: "id"` fields (owner, territory) are equality-only against a
// resolved id, since "contains" has no meaning on a foreign key — the UI
// still presents them as a checkbox list of distinct values, just sourced
// from the User/Territory table instead of DISTINCT on Contact.
// `required: true` marks the one column (Contact.status) that is a
// non-nullable `String` in the schema — Prisma rejects `{ not: null }` on a
// required-string field ("Argument `not` is missing", since `null` isn't a
// valid value for that field's type at all), so the /filter-fields
// has-any-data presence check below only checks "not empty string" for it,
// skipping the not-null half other (nullable) fields need.
//
// `verticals: [...]` restricts a field to specific Tenant.vertical values
// (see the `vertical` column on Tenant — "generic" | "wellness" | "travel").
// `kycStatus` is travel-specific per its own schema.prisma comment ("Travel
// CRM — customer-portal DigiLocker / Aadhaar verification... nullable so
// non-travel + non-customer Contacts ignore them"). The has-data presence
// check alone isn't enough to keep it off a generic tenant's picker:
// it has a schema `@default("unverified")` that Prisma writes to
// EVERY new Contact regardless of vertical — so has-data is trivially true
// everywhere, even though no generic tenant ever intentionally sets it.
// (`subBrand` used to be gated the same way, but the generic web-form
// Sub-brand field now writes Contact.subBrand on generic tenants, so it is
// a legitimate generic filter/column — see its FILTERABLE_FIELDS entry.)
// A field with no
// `verticals` key is available to every vertical (the common case).
// SOURCE OF TRUTH: this list is deliberately kept in lockstep with
// BUILTIN_COLUMNS in table_column_preferences.js ("Customize table") — the
// same union of Leads + Contacts built-in columns (name, email, phone,
// company, aiScore, source, status, assignedTo, createdAt), mapped to
// their real Contact column + comparison kind. Two lists existed briefly
// during development (this one grew to ~30 fields including title,
// linkedin, gst, birthDate, callifiedCampaignId, etc.) and drifted out of
// sync with what "Customize table" actually shows as columns — a field a
// user could filter by but never see rendered anywhere. Reusing the same
// authoritative set both UIs already agree on avoids that drift by
// construction. Territory (territoryId) is the one addition beyond
// BUILTIN_COLUMNS — it has no visible table column today, but is kept
// because it's a real, already-shipped Freshsales-parity filter (see the
// original screenshots this feature was built from) with its own User/
// Territory-backed value resolution, not a hand-added guess.
//
// `kind` drives BOTH the operator set the value-panel offers per field AND
// how buildFilterClause turns a checkbox selection into a Prisma clause:
//   "text"   — contains/not_contains via substring `contains` match.
//   "id"     — contains/not_contains via `in`/`notIn` on a parsed int,
//              values resolved against a local table (User/Territory) for
//              a human label.
//   "number" — contains/not_contains via `in`/`notIn` on a parsed float.
//   "date"   — contains/not_contains via `in`/`notIn` matching the exact
//              calendar day (values are day-boundary ranges under the
//              hood — see buildFilterClause).
//   "range"  — a bounded numeric column offered as fixed BUCKETS rather
//              than one checkbox per distinct value. Lead Score is 0-100,
//              so a DISTINCT scan lists every individual score a tenant
//              happens to have (5, 36, 49, 64, 66, 68, 72, ...) — useless
//              to pick from and unbounded as data grows. The buckets
//              mirror the Lead Score dropdown Contacts.jsx already ships
//              (SCORE_BUCKETS), so both surfaces offer the same choices.
const FILTERABLE_FIELDS = {
  id: { column: "id", kind: "number", label: "Lead ID", required: true, verticals: ["generic"] },
  name: { column: "name", kind: "text", label: "Name", required: true },
  firstName: { column: "name", kind: "text", label: "First Name", required: true, verticals: ["generic"], namePart: "first" },
  lastName: { column: "name", kind: "text", label: "Last Name", required: true, verticals: ["generic"], namePart: "last" },
  email: { column: "email", kind: "text", label: "Email" },
  phone: { column: "phone", kind: "text", label: "Phone" },
  whatsappPhone: { column: "whatsappPhone", kind: "text", label: "WhatsApp Number", verticals: ["generic"] },
  company: { column: "company", kind: "text", label: "Company" },
  title: { column: "title", kind: "text", label: "Job Title", verticals: ["generic"] },
  website: { column: "website", kind: "text", label: "Website URL", verticals: ["generic"] },
  linkedin: { column: "linkedin", kind: "text", label: "LinkedIn", verticals: ["generic"] },
  industry: { column: "industry", kind: "text", label: "Service Type", verticals: ["generic"] },
  companySize: { column: "companySize", kind: "text", label: "No Of Employee", verticals: ["generic"] },
  note: { column: "note", kind: "text", label: "Note", verticals: ["generic"] },
  stateCode: { column: "stateCode", kind: "text", label: "State", verticals: ["generic"] },
  status: { column: "status", kind: "text", label: "Status", required: true },
  source: { column: "source", kind: "text", label: "Source" },
  lifecycleStageKey: {
    column: "lifecycleStageKey",
    kind: "enum",
    label: "Lifecycle Stage",
    verticals: ["generic"],
  },
  medium: { column: "medium", kind: "text", label: "Medium", verticals: ["generic"] },
  firstTouchSource: { column: "firstTouchSource", kind: "text", label: "First Touch Source", verticals: ["generic"] },
  lastTouchSource: { column: "lastTouchSource", kind: "text", label: "Last Touch Source", verticals: ["generic"] },
  callifiedCampaignId: {
    column: "callifiedCampaignId",
    kind: "id",
    label: "Callified Campaign",
  },
  callifiedLeadStatus: {
    column: "callifiedLeadStatus",
    kind: "text",
    label: "Call Status",
  },
  tags: { column: "tagsJson", kind: "text", label: "Tags" },
  kycStatus: {
    column: "kycStatus",
    kind: "text",
    label: "KYC Status",
    verticals: ["travel"],
  },
  // subBrand is generic+travel: the generic web-form Sub-brand field writes
  // Contact.subBrand on generic tenants too (routes/web_forms.js), so the
  // Leads Customize-table column needs a matching filter entry there.
  // kycStatus stays travel-only — nothing on generic ever writes it.
  subBrand: {
    column: "subBrand",
    kind: "text",
    label: "Sub-brand",
    verticals: ["generic", "travel"],
  },
  aiScore: {
    column: "aiScore",
    kind: "range",
    label: "Lead Score",
    required: true,
    // Mirrors SCORE_BUCKETS in frontend/src/pages/Contacts.jsx.
    buckets: [
      { value: "0-25", label: "0 - 25", min: 0, max: 25 },
      { value: "26-50", label: "26 - 50", min: 26, max: 50 },
      { value: "51-75", label: "51 - 75", min: 51, max: 75 },
      { value: "76-100", label: "76 - 100", min: 76, max: 100 },
    ],
  },
  createdAt: {
    column: "createdAt",
    kind: "date",
    label: "Created",
    required: true,
  },
  updatedAt: {
    column: "updatedAt",
    kind: "date",
    label: "Last Updated",
    required: true,
    verticals: ["generic"],
  },
  treatmentOfInterest: { column: "treatmentOfInterest", kind: "text", label: "Treatment Of Interest", verticals: ["generic"] },
  birthDate: { column: "birthDate", kind: "date", label: "Birth Date", verticals: ["generic"] },
  anniversary: { column: "anniversary", kind: "date", label: "Anniversary", verticals: ["generic"] },
  gst: { column: "gst", kind: "text", label: "GSTIN", verticals: ["generic"] },
  billingStateCode: { column: "billingStateCode", kind: "text", label: "Billing State Code", verticals: ["generic"] },
  assignedToId: { column: "assignedToId", kind: "id", label: "Sales Owner" },
  createdById: { column: "createdById", kind: "id", label: "Created By", verticals: ["generic"] },
  updatedById: { column: "updatedById", kind: "id", label: "Updated By", verticals: ["generic"] },
};

// Generic web-form tracking columns are displayed by the Leads table from
// WebFormSubmission.payloadJson._meta.tracking rather than Contact columns.
// Keeping their metadata together lets the field list, value list and query
// builder share the same allowlist without trusting an arbitrary JSON key.
const TRACKING_FILTER_FIELDS = Object.freeze({
  pageUrl: { label: "Page URL", kind: "text" },
  pageTitle: { label: "Page Title", kind: "text" },
  pageSource: { label: "Page Source", kind: "text" },
  referrerUrl: { label: "Referrer URL", kind: "text" },
  landingPageUrl: { label: "Landing Page URL", kind: "text" },
  currentDomain: { label: "Current Domain", kind: "text" },
  formName: { label: "Form Name / ID", kind: "text" },
  location: { label: "Location", kind: "text" },
  utm_source: { label: "UTM Source", kind: "text" },
  utm_medium: { label: "UTM Medium", kind: "text" },
  utm_campaign: { label: "UTM Campaign", kind: "text" },
  utm_id: { label: "UTM ID", kind: "text" },
  utm_term: { label: "UTM Term", kind: "text" },
  utm_content: { label: "UTM Content", kind: "text" },
  gclid: { label: "Google Click ID", kind: "text" },
  gbraid: { label: "Google Braid ID", kind: "text" },
  wbraid: { label: "Google Wbraid ID", kind: "text" },
  fbclid: { label: "Meta Click ID", kind: "text" },
  fbc: { label: "Meta Click Cookie", kind: "text" },
  fbp: { label: "Meta Browser ID", kind: "text" },
  campaign_id: { label: "Campaign ID", kind: "text" },
  adset_id: { label: "Ad Set ID", kind: "text" },
  ad_id: { label: "Ad ID", kind: "text" },
  campaign_name: { label: "Campaign Name", kind: "text" },
  adset_name: { label: "Ad Set Name", kind: "text" },
  ad_name: { label: "Ad Name", kind: "text" },
  placement: { label: "Placement", kind: "text" },
  site_source_name: { label: "Site Source Name", kind: "text" },
  submittedAt: { label: "Submission Timestamp", kind: "date" },
  browser: { label: "Browser", kind: "text" },
  operatingSystem: { label: "Operating System", kind: "text" },
  deviceType: { label: "Device Type", kind: "text" },
});

const CALL_STATUS_LABELS = {
  [CALL_STATUS.YET_TO_CALL]: "New",
  [CALL_STATUS.CONNECTED]: "Connected",
  [CALL_STATUS.DNP]: "DNP",
  [CALL_STATUS.QUALIFIED]: "Qualified",
  [CALL_STATUS.JUNK]: "Junk",
};

// `between` is date-only: it takes [from, to] (either side omittable for an
// open-ended range) and is what a date field offers instead of the
// checkbox-of-every-stored-day list the other kinds use.
const FILTER_OPERATORS = [
  "contains",
  "not_contains",
  "is_empty",
  "is_not_empty",
  "between",
];
const UNASSIGNED_FILTER_VALUE = "unassigned";

// NOTE: there is deliberately NO "has-data" gate on the field list.
//
// A field is offered because the ORG HAS IT — i.e. it's one of the
// Leads/Contacts table columns (BUILTIN_COLUMNS) or a custom field an
// admin created in Settings > Lead Fields. Whether any row has a value
// yet is irrelevant to whether the field exists: a freshly-added "UTM
// Source" custom field with zero values filled in is still a field this
// org has, and hiding it from the picker just makes the panel look broken
// next to a table that clearly renders that column.
//
// Earlier revisions gated on row counts (≥1, then ≥2) to suppress
// "First Touch Source", which appeared off the back of a single
// system-generated Sample row. That was the wrong lever — firstTouchSource
// is not a table column or a custom field, so it simply doesn't belong in
// FILTERABLE_FIELDS at all, and removing it there fixed the real problem.
//
// "Show only what exists" still applies one level down, to VALUES: each
// field's checkbox list is a DISTINCT scan of values actually present, so
// an empty field just yields an empty value list.

// Admin-defined Lead custom fields (Settings > Lead Fields,
// LeadCustomFieldDefinition/LeadCustomFieldValue) are dynamic per tenant —
// unlike FILTERABLE_FIELDS above they can't be a static allowlist. The
// panel addresses them as "custom_<definitionId>" and this always resolves
// against `valueText`: every fieldType stores its display value there
// too (dropdown/radio store the selected option string, multiselect a JSON
// array string, checkbox "true"/"false" — see the model comment in
// schema.prisma), so a single `contains`-style match works uniformly
// without needing per-type clause branches.
const CUSTOM_FIELD_PREFIX = "custom_";

// Maps a LeadCustomFieldDefinition.fieldType to the filter `kind` that
// drives its operator set and value UI. Mirrors the typed-column split in
// LeadCustomFieldValue: date → valueDate, number → valueNumber, checkbox →
// valueBool, and everything else → valueText. Types not listed fall back to
// "text" (textarea / url / dropdown / radio / multiselect all live in
// valueText and are matched as strings).
const CUSTOM_FIELD_TYPE_TO_KIND = {
  date: "date",
  number: "number",
  checkbox: "boolean",
};

function isCustomField(field) {
  return typeof field === "string" && field.startsWith(CUSTOM_FIELD_PREFIX);
}

function customFieldDefIdFromKey(field) {
  const id = parseInt(field.slice(CUSTOM_FIELD_PREFIX.length), 10);
  return Number.isNaN(id) ? null : id;
}

// Builds a single Prisma where-clause fragment for one filter field.
// `values` is always an array (checkbox multi-select) — for `kind: "text"`
// with "contains"/"not_contains" this becomes an OR/AND-NOT of `contains`
// matches; `kind: "id"` uses `in`/`notIn` on the raw id since exact-match
// is the only sensible comparison for a foreign key.
//
// Converts a "YYYY-MM-DD" (or any Date-parseable) checkbox value into a
// [start-of-day, start-of-next-day) range — the DISTINCT scan in
// /filter-values/:field returns whole calendar days for date-kind fields
// (see that route), so a "contains" match here means "occurred on this
// day", not an exact-to-the-millisecond DateTime equality that would never
// match a real timestamp.
function dayRange(value, timezone = "UTC") {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  const startDay = date.toISOString().slice(0, 10);
  date.setUTCDate(date.getUTCDate() + 1);
  const endDay = date.toISOString().slice(0, 10);
  return {
    gte: parseDateTimeLocalInTZ(`${startDay}T00:00`, timezone),
    lt: parseDateTimeLocalInTZ(`${endDay}T00:00`, timezone),
  };
}

// Contact date filters predate the Generic workspace-timezone default and
// historically interpret date-only values as UTC unless a tenant has saved an
// explicit timezone. Keep that compatibility contract while still honoring
// Organization Settings when present.
async function getContactTimestampTimezone(tenantId) {
  const value = await getSetting(tenantId, KEYS.CALLIFIED_RETRY_TIMEZONE, {
    coerce: String,
    fallback: "UTC",
  });
  return normalizeWorkspaceTimezone(value) || "UTC";
}

// An end date is inclusive of its entire local calendar day.
function betweenRange(fromValue, toValue, timezone) {
  const from = fromValue ? dayRange(fromValue, timezone) : null;
  const to = toValue ? dayRange(toValue, timezone) : null;
  return from || to ? { ...(from ? { gte: from.gte } : {}), ...(to ? { lt: to.lt } : {}) } : null;
}

// is_empty/is_not_empty on a `required` (non-nullable) column — Contact.
// name/status/aiScore/createdAt today — must NOT reference `{ not: null }`
// / `{ [column]: null }` at all: Prisma rejects null as a value for a
// required field's comparison ("Argument `not` must not be null" /
// equivalent), since null can never legally appear in that column. A
// required TEXT field's "empty" can only mean the empty string; a required
// NUMBER/DATE field (aiScore, createdAt) has no such "empty" representation
// at all — every row always has a value — so is_empty matches nothing and
// is_not_empty matches everything for those two kinds.
function buildFilterClause(fieldDef, operator, values, timezone) {
  const { column, kind, required } = fieldDef;
  // A DateTime / Int column has no empty-string state, and Prisma rejects
  // '' as a value for one outright ("Invalid value for argument: Expected
  // ISO-8601 DateTime"). Only NULL means empty for these.
  const nonTextual = kind === "number" || kind === "date" || kind === "range";
  if (operator === "is_empty") {
    if (kind === "id" || kind === "external") return { [column]: null };
    if (required && nonTextual) return { id: { in: [] } }; // matches nothing — see comment above
    if (nonTextual) return { [column]: null };
    return required
      ? { [column]: "" }
      : { OR: [{ [column]: null }, { [column]: "" }] };
  }
  if (operator === "is_not_empty") {
    if (kind === "id" || kind === "external")
      return { [column]: { not: null } };
    if (required && nonTextual) return {}; // matches everything — see comment above
    if (nonTextual) return { [column]: { not: null } };
    return required
      ? { [column]: { not: "" } }
      : { AND: [{ [column]: { not: null } }, { [column]: { not: "" } }] };
  }
  // Handled before the empty-string strip below: `between` carries
  // [from, to] positionally, and either end may legitimately be blank for
  // an open-ended range — compacting the array would shift `to` into `from`.
  if (operator === "between") {
    if (kind !== "date") return null;
    const range = betweenRange((values || [])[0], (values || [])[1], timezone);
    return range ? { [column]: range } : null;
  }
  const list = (values || []).filter(
    (v) => v !== undefined && v !== null && v !== "",
  );
  if (list.length === 0) return null;
  if (kind === "id" || kind === "external") {
    const includesUnassigned = list.some(
      (value) => String(value) === UNASSIGNED_FILTER_VALUE,
    );
    const ids = list
      .filter((value) => String(value) !== UNASSIGNED_FILTER_VALUE)
      .map((v) => parseInt(v, 10))
      .filter((n) => !Number.isNaN(n));
    if (operator === "not_contains") {
      if (!includesUnassigned) {
        return ids.length > 0 ? { [column]: { notIn: ids } } : null;
      }
      if (ids.length === 0) return { [column]: { not: null } };
      return {
        AND: [
          { [column]: { notIn: ids } },
          { [column]: { not: null } },
        ],
      };
    }
    if (includesUnassigned && ids.length > 0) {
      return { OR: [{ [column]: { in: ids } }, { [column]: null }] };
    }
    if (includesUnassigned) return { [column]: null };
    if (ids.length === 0) return null;
    return { [column]: { in: ids } };
  }
  if (kind === "number") {
    const nums = list.map((v) => Number(v)).filter((n) => Number.isFinite(n));
    if (nums.length === 0) return null;
    return operator === "not_contains"
      ? { [column]: { notIn: nums } }
      : { [column]: { in: nums } };
  }
  if (kind === "enum") {
    const selected = list.map(String);
    return operator === "not_contains"
      ? { [column]: { notIn: selected } }
      : { [column]: { in: selected } };
  }
  if (kind === "range") {
    // Values are bucket keys ("26-50"), resolved back to their {min,max}
    // via the field's own `buckets` definition rather than parsed from the
    // string — an unknown key is dropped instead of being coerced into a
    // bogus range.
    const picked = list
      .map((v) => (fieldDef.buckets || []).find((b) => b.value === String(v)))
      .filter(Boolean);
    if (picked.length === 0) return null;
    return operator === "not_contains"
      ? {
          AND: picked.map((b) => ({
            NOT: { [column]: { gte: b.min, lte: b.max } },
          })),
        }
      : { OR: picked.map((b) => ({ [column]: { gte: b.min, lte: b.max } })) };
  }
  if (kind === "date") {
    const ranges = list.map((value) => dayRange(value, timezone)).filter(Boolean);
    if (ranges.length === 0) return null;
    return operator === "not_contains"
      ? { AND: ranges.map((r) => ({ NOT: { [column]: r } })) }
      : { OR: ranges.map((r) => ({ [column]: r })) };
  }
  if (operator === "not_contains") {
    return {
      AND: list.map((v) => ({ [column]: { not: { contains: String(v) } } })),
    };
  }
  return { OR: list.map((v) => ({ [column]: { contains: String(v) } })) };
}

// The UI normalizes any raw Callified value that is not a recognized outcome
// to the New (yet_to_call) bucket. Keep the database predicate in sync with
// that behavior, including legacy/unknown strings rather than only NULL and
// the canonical literal.
function buildYetToCallCallStatusClause() {
  const column = "callifiedLeadStatus";
  const classifiedFragments = [
    "qualified", "hot", "junk", "cold", "pending", "follow_up", "unclear",
    "dnp", "not_picked", "no_answer", "unanswered", "busy", "voicemail", "failed",
    "connected", "in_progress", "calling",
  ];
  return {
    OR: [
      { [column]: null },
      { [column]: "" },
      { [column]: { contains: "yet" } },
      {
        AND: [
          { [column]: { not: null } },
          { [column]: { not: "" } },
          {
            NOT: {
              OR: classifiedFragments.map((fragment) => ({
                [column]: { contains: fragment },
              })),
            },
          },
        ],
      },
    ],
  };
}

// Same operator semantics as buildFilterClause, but against the related
// LeadCustomFieldValue rows for one definition id (via
// Contact.leadCustomFieldValues — see the relation field of that name on
// both Contact and LeadCustomFieldDefinition in schema.prisma). is_empty
// means "no LeadCustomFieldValue row for this field at all, OR a row
// exists with an empty valueText" — an admin can add a field after leads
// already exist, leaving old rows with no value row for it.
function buildCustomFieldClause(defId, operator, values, kind = "text") {
  // Which typed column on LeadCustomFieldValue actually holds this field's
  // data — see CUSTOM_FIELD_TYPE_TO_KIND. A Date-picker field's values live
  // in valueDate and are always NULL in valueText, so probing valueText for
  // one returns nothing no matter what the user picked.
  const isDate = kind === "date";
  if (operator === "is_empty") {
    if (isDate) {
      return {
        OR: [
          { leadCustomFieldValues: { none: { fieldId: defId } } },
          {
            leadCustomFieldValues: {
              some: { fieldId: defId, valueDate: null },
            },
          },
        ],
      };
    }
    return {
      OR: [
        { leadCustomFieldValues: { none: { fieldId: defId } } },
        {
          leadCustomFieldValues: {
            some: {
              fieldId: defId,
              OR: [{ valueText: null }, { valueText: "" }],
            },
          },
        },
      ],
    };
  }
  if (operator === "is_not_empty") {
    if (isDate) {
      return {
        leadCustomFieldValues: {
          some: { fieldId: defId, valueDate: { not: null } },
        },
      };
    }
    return {
      leadCustomFieldValues: {
        some: {
          fieldId: defId,
          valueText: { not: null },
          NOT: { valueText: "" },
        },
      },
    };
  }
  // See buildFilterClause: handled before the empty-string strip so an
  // open-ended [from, ""] range keeps its positions.
  if (operator === "between") {
    if (!isDate) return null;
    const range = betweenRange((values || [])[0], (values || [])[1]);
    return range
      ? {
          leadCustomFieldValues: { some: { fieldId: defId, valueDate: range } },
        }
      : null;
  }
  const list = (values || []).filter(
    (v) => v !== undefined && v !== null && v !== "",
  );
  if (list.length === 0) return null;
  if (operator === "not_contains") {
    return {
      NOT: {
        leadCustomFieldValues: {
          some: {
            fieldId: defId,
            OR: list.map((v) => ({ valueText: { contains: String(v) } })),
          },
        },
      },
    };
  }
  return {
    leadCustomFieldValues: {
      some: {
        fieldId: defId,
        OR: list.map((v) => ({ valueText: { contains: String(v) } })),
      },
    },
  };
}

// Web-Form filter for the generic Leads "Filter by" panel + header filter
// menu. Relation-backed (Contact.webFormSubmissions → WebForm.name), so it
// bypasses FILTERABLE_FIELDS (Contact-column allowlist) with its own clause
// builder, mirroring the relation style of buildCustomFieldClause.
// contains/not_contains take EXACT form names — the panel offers checkbox
// values from /filter-values/webForm — mirroring the `id`-kind exact-match
// convention rather than substring matching ("Contact Us" must not also
// match "Contact Us 2"). is_empty = never submitted any form;
// is_not_empty = submitted ≥1 form.
function buildWebFormClause(operator, values) {
  const importedHasValue = ["webForm", "formName"].map((key) => ({
    AND: [
      { genericImportDataJson: { contains: `\"${key}\":\"` } },
      { NOT: { genericImportDataJson: { contains: `\"${key}\":\"\"` } } },
    ],
  }));
  if (operator === "is_empty") {
    return {
      AND: [
        { webFormSubmissions: { none: {} } },
        { NOT: { OR: importedHasValue } },
      ],
    };
  }
  if (operator === "is_not_empty") {
    return {
      OR: [{ webFormSubmissions: { some: {} } }, ...importedHasValue],
    };
  }
  const list = (values || [])
    .filter((v) => v !== undefined && v !== null && v !== "")
    .map(String);
  if (list.length === 0) return null;
  const importedMatches = list.flatMap((value) =>
    ["webForm", "formName"].map((key) => ({
      genericImportDataJson: {
        contains: `\"${key}\":${JSON.stringify(String(value))}`,
      },
    })),
  );
  if (operator === "not_contains") {
    return {
      NOT: {
        OR: [
          { webFormSubmissions: { some: { webForm: { name: { in: list } } } } },
          ...importedMatches,
        ],
      },
    };
  }
  return {
    OR: [
      { webFormSubmissions: { some: { webForm: { name: { in: list } } } } },
      ...importedMatches,
    ],
  };
}

function buildTrackingFilterClause(field, operator, values, timezone) {
  if (field !== "submittedAt") return null;
  if (operator === "is_empty") return { webFormSubmissions: { none: {} } };
  if (operator === "is_not_empty") return { webFormSubmissions: { some: {} } };
  if (operator !== "between") return null;
  const range = betweenRange((values || [])[0], (values || [])[1], timezone);
  return range ? { webFormSubmissions: { some: { submittedAt: range } } } : null;
}

async function canAccessLead(req, contact) {
  if (!req || !req.user || !contact) return false;
  if (await canViewAllLeads(req)) return true;
  return Number(contact.assignedToId) === Number(req.user.userId);
}

const requireContactOrLeadWrite = requireAnyPermission([
  { module: "contacts", action: "write" },
  { module: "leads", action: "write" },
]);
const requireContactOrLeadUpdate = requireAnyPermission([
  { module: "contacts", action: "update" },
  { module: "leads", action: "update" },
]);
const requireContactOrLeadDelete = requireAnyPermission([
  { module: "contacts", action: "delete" },
  { module: "leads", action: "delete" },
]);

// PRD Gap §1.1e — walletBalance is a read-only computed surface. We strip
// it from any incoming body BEFORE Prisma write so a caller can't poison
// the denorm column out of band. Wave 11 FF Wallet remains the source of
// truth; the column on Contact stays null at rest until a future
// Wallet-on-Contact relation lands and a denorm hook is added.
function stripWalletBalanceWrite(body) {
  if (body && typeof body === "object" && "walletBalance" in body) {
    const { walletBalance: _drop, ...rest } = body;
    return rest;
  }
  return body;
}

// PRD Gap §1.1e — surface a computed walletBalance for a single Contact
// when the contact has a linked Patient with a wallet. Best-effort: any
// Prisma error here MUST NOT break the GET (the wallet is a wellness-only
// surface; generic-tenant rows simply return null).
async function attachComputedWalletBalance(contact, tenantId) {
  if (!contact || typeof contact !== "object") return contact;
  try {
    // Find a Patient row linked to this contact (Patient.contactId == Contact.id).
    const patient = await prisma.patient.findFirst({
      where: { tenantId, contactId: contact.id, deletedAt: null },
      select: { id: true },
    });
    if (!patient) {
      return { ...contact, walletBalance: null };
    }
    const wallet = await prisma.wallet.findFirst({
      where: { tenantId, patientId: patient.id },
      select: { balance: true },
    });
    return { ...contact, walletBalance: wallet ? wallet.balance : 0 };
  } catch (_e) {
    // Defensive: a stale Prisma client (no Wallet model yet) or tenant
    // without the wellness vertical schema simply yields null. Do NOT
    // surface a 500 — Wallet is optional for generic-CRM contacts.
    return { ...contact, walletBalance: null };
  }
}

// Wellness-only contact enrichment for the patient records and appointment flow.
// Generic and travel contacts retain their existing response shape.
async function attachWellnessAppointments(contact, tenantId, tenantVertical) {
  if (!contact || typeof contact !== 'object' || !contact.id) return contact;
  try {
    const vertical = tenantVertical !== undefined
      ? tenantVertical
      : (await prisma.tenant.findUnique({ where: { id: tenantId }, select: { vertical: true } }))?.vertical;
    if (vertical !== 'wellness') return contact;
    const patients = await prisma.patient.findMany({
      where: { tenantId, contactId: contact.id, deletedAt: null },
      select: { id: true },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    });
    if (!patients.length) return { ...contact, patientId: null, patientIds: [], appointments: [] };
    const visits = await prisma.visit.findMany({
      where: { tenantId, patientId: { in: patients.map((patient) => patient.id) }, status: { notIn: ['cancelled', 'completed', 'no-show'] } },
      include: {
        doctor: { select: { id: true, name: true } },
        service: { select: { id: true, name: true } },
      },
      orderBy: { visitDate: 'asc' },
      take: 100,
    });
    return {
      ...contact,
      patientId: patients[0].id,
      patientIds: patients.map((patient) => patient.id),
      appointments: visits.map((visit) => ({
        id: visit.id,
        patientId: visit.patientId,
        doctorName: visit.doctor?.name || 'Pending assignment',
        serviceName: visit.service?.name || 'General',
        appointmentDate: visit.visitDate,
        status: visit.status,
        reason: visit.reason || null,
      })),
    };
  } catch (_e) {
    return contact;
  }
}

// TRAVEL-ONLY contact-timeline enrichment.
//
// Per PRD_TRAVEL_QUOTE_BUILDER FR-3.7.1 the contact timeline is a UNIFIED
// customer feed (it even attaches sent-quote PDFs), and FR-3.1.1 makes the
// pipeline `Deal` FK OPTIONAL — so a travel customer whose relationship is
// bookings + invoices but no Deal gets an EMPTY timeline when it's fed by Deal
// activities alone (the reported bug). We merge synthetic timeline entries for
// the contact's Itineraries (bookings) + TravelInvoices into `activities` at
// READ time, so existing records surface immediately with no data backfill.
// Deals stay (the PRD keeps them — FR-3.7.4 quote-accept → Deal "Booked"/"Won");
// this only ADDS the travel entities. No-op for generic/wellness tenants.
// Best-effort: any failure returns the contact unchanged — never breaks the GET.
async function attachTravelRelationshipTimeline(contact, tenantId, tenantVertical) {
  if (!contact || typeof contact !== "object" || !contact.id) return contact;
  try {
    const vertical = tenantVertical !== undefined
      ? tenantVertical
      : (await prisma.tenant.findUnique({
        where: { id: tenantId },
        select: { vertical: true },
      }))?.vertical;
    if (vertical !== "travel") return contact;

    const [itineraries, invoices] = await Promise.all([
      prisma.itinerary
        .findMany({
          where: { tenantId, contactId: contact.id },
          select: {
            id: true,
            destination: true,
            status: true,
            createdAt: true,
          },
          orderBy: { createdAt: "desc" },
          take: 100,
        })
        .catch(() => []),
      prisma.travelInvoice
        .findMany({
          where: { tenantId, contactId: contact.id },
          select: {
            id: true,
            invoiceNum: true,
            totalAmount: true,
            currency: true,
            status: true,
            createdAt: true,
          },
          orderBy: { createdAt: "desc" },
          take: 100,
        })
        .catch(() => []),
    ]);

    const synthetic = [];
    for (const it of itineraries) {
      synthetic.push({
        id: `itin-${it.id}`,
        type: "Booking",
        description: `Booking: ${it.destination || "trip"}${it.status ? ` — ${it.status}` : ""}`,
        createdAt: it.createdAt,
      });
    }
    for (const inv of invoices) {
      const amt =
        inv.totalAmount != null
          ? `${inv.currency || "INR"} ${Number(inv.totalAmount).toLocaleString("en-IN")}`
          : null;
      synthetic.push({
        id: `inv-${inv.id}`,
        type: "Invoice",
        description: `Invoice ${inv.invoiceNum}${amt ? ` — ${amt}` : ""}${inv.status ? ` (${inv.status})` : ""}`,
        createdAt: inv.createdAt,
      });
    }
    if (synthetic.length === 0) return contact;

    const existing = Array.isArray(contact.activities)
      ? contact.activities
      : [];
    const merged = [...existing, ...synthetic].sort(
      (a, b) =>
        new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime(),
    );
    return { ...contact, activities: merged };
  } catch (_e) {
    return contact; // best-effort — the timeline merge must never break the GET
  }
}

// GENERIC-VERTICAL-ONLY Lead custom fields — see Settings > Lead Fields
// (routes/lead_custom_fields.js). Admin-defined fields + their per-lead
// values, kept deliberately separate from the CustomEntity/CustomField/
// CustomValue EAV system (routes/custom_objects.js). Best-effort — a
// failure here must never break the surrounding Contact request. No
// vertical check is needed: for wellness/travel tenants no
// LeadCustomFieldDefinition rows exist (the admin UI that creates them is
// gated to the generic vertical), so this is naturally a no-op there.
async function attachLeadCustomFields(contact, tenantId) {
  if (!contact || typeof contact !== "object" || !contact.id) return contact;
  try {
    const [definitions, values] = await Promise.all([
      prisma.leadCustomFieldDefinition.findMany({ where: { tenantId } }),
      prisma.leadCustomFieldValue.findMany({
        where: { tenantId, contactId: contact.id },
      }),
    ]);
    return {
      ...contact,
      customFields: buildCustomFieldsObject(definitions, values),
    };
  } catch (_e) {
    return { ...contact, customFields: {} };
  }
}

// Batch sibling of attachLeadCustomFields — for LIST endpoints (GET /) so a
// page of N contacts costs 2 extra queries total, not 2N. Every contact in
// the list gets a `customFields` object keyed by EVERY field this tenant has
// defined (not just the ones it has a value for) — so a lead created before
// a field existed shows that field as null rather than the key being absent
// entirely, matching how the create/edit forms always render every defined
// field. Best-effort: a failure here returns the contacts unchanged rather
// than breaking the list.
async function attachLeadCustomFieldsBatch(contacts, tenantId) {
  if (!Array.isArray(contacts) || !contacts.length) return contacts;
  try {
    const definitions = await prisma.leadCustomFieldDefinition.findMany({
      where: { tenantId },
    });
    if (!definitions.length)
      return contacts.map((c) => ({ ...c, customFields: {} }));
    const contactIds = contacts.map((c) => c.id).filter((id) => id != null);
    const values = await prisma.leadCustomFieldValue.findMany({
      where: { tenantId, contactId: { in: contactIds } },
    });
    const valuesByContact = new Map();
    for (const v of values) {
      if (!valuesByContact.has(v.contactId))
        valuesByContact.set(v.contactId, []);
      valuesByContact.get(v.contactId).push(v);
    }
    return contacts.map((c) => ({
      ...c,
      customFields: buildCustomFieldsObject(
        definitions,
        valuesByContact.get(c.id) || [],
      ),
    }));
  } catch (_e) {
    return contacts.map((c) => ({ ...c, customFields: {} }));
  }
}

// Shared projection: every field DEFINITION becomes a key (null when this
// contact has no stored value for it — covers leads created before the
// field existed), overlaid with whatever VALUES actually exist.
function buildCustomFieldsObject(definitions, values) {
  const customFields = {};
  for (const def of definitions) {
    customFields[def.fieldKey] = null;
  }
  const byFieldId = new Map(definitions.map((d) => [d.id, d]));
  for (const v of values) {
    const def = byFieldId.get(v.fieldId);
    if (!def) continue;
    let raw;
    if (def.fieldType === "number") raw = v.valueNumber;
    else if (def.fieldType === "date") raw = v.valueDate;
    else if (def.fieldType === "checkbox") raw = v.valueBool;
    else if (def.fieldType === "multiselect") {
      try {
        raw = v.valueText ? JSON.parse(v.valueText) : null;
      } catch (_e) {
        raw = v.valueText;
      }
    } else {
      // text, textarea, dropdown, radio, url
      raw = v.valueText;
    }
    customFields[def.fieldKey] = raw;
  }
  return customFields;
}

// Simple URL validator — allows http(s):// and mailto: schemes. Returns
// false for obvious non-URLs; intentionally permissive so users can store
// internal links or domain-only strings if they choose.
function isValidUrl(str) {
  try {
    const url = new URL(str);
    return ["http:", "https:", "mailto:"].includes(url.protocol);
  } catch (_e) {
    return false;
  }
}

// Coerce a raw incoming value into the correct typed column(s) for a
// LeadCustomFieldDefinition. Returns null when the value should be cleared
// (null/undefined/empty array/empty string). Does NOT throw — invalid input
// is best-effort dropped so the surrounding Contact request stays intact.
function coerceCustomFieldValue(def, raw) {
  if (raw === null || raw === undefined || raw === "") return null;

  if (def.fieldType === "number") {
    const n = Number(raw);
    return Number.isFinite(n) ? { valueNumber: n } : null;
  }
  if (def.fieldType === "date") {
    const d = new Date(raw);
    return Number.isNaN(d.getTime()) ? null : { valueDate: d };
  }
  if (def.fieldType === "checkbox") {
    return { valueBool: Boolean(raw) };
  }
  if (def.fieldType === "multiselect") {
    const arr = Array.isArray(raw) ? raw : [raw];
    const clean = arr.map((o) => String(o).trim()).filter(Boolean);
    return clean.length ? { valueText: JSON.stringify(clean) } : null;
  }
  if (def.fieldType === "radio") {
    const s = String(raw).trim();
    return s ? { valueText: s } : null;
  }
  if (def.fieldType === "url") {
    const s = String(raw).trim();
    return s && isValidUrl(s) ? { valueText: s } : null;
  }
  // text, textarea, dropdown
  const s = String(raw).trim();
  return s ? { valueText: s.slice(0, 2000) } : null;
}

// Persists req.body.customFields (a { fieldKey: value } object) as
// LeadCustomFieldValue rows for the given contact, validating each key
// against this tenant's LeadCustomFieldDefinition rows first. Unknown keys
// (no matching definition) are silently ignored rather than erroring — the
// admin may have deleted a field after a stale form was left open in
// another tab. Best-effort: a failure here must never block the Contact
// create/update it's attached to (the primary contact write already
// succeeded by the time this runs).
async function writeLeadCustomFieldValues(contactId, tenantId, customFields) {
  if (!customFields || typeof customFields !== "object") return;
  const keys = Object.keys(customFields);
  if (!keys.length) return;
  try {
    const definitions = await prisma.leadCustomFieldDefinition.findMany({
      where: { tenantId, fieldKey: { in: keys } },
    });
    const byKey = new Map(definitions.map((d) => [d.fieldKey, d]));
    for (const key of keys) {
      const def = byKey.get(key);
      if (!def) continue; // unknown/stale field key — ignore rather than error
      const raw = customFields[key];
      const clearData = {
        valueText: null,
        valueNumber: null,
        valueDate: null,
        valueBool: null,
      };
      const typed =
        raw === null || raw === undefined || raw === ""
          ? null
          : coerceCustomFieldValue(def, raw);
      if (!typed) {
        // Explicit clear — upsert with all-null value columns so a previously-
        // set value can be cleared from the UI.
        await prisma.leadCustomFieldValue.upsert({
          where: { contactId_fieldId: { contactId, fieldId: def.id } },
          create: { contactId, fieldId: def.id, tenantId, ...clearData },
          update: clearData,
        });
      } else {
        await prisma.leadCustomFieldValue.upsert({
          where: { contactId_fieldId: { contactId, fieldId: def.id } },
          create: {
            contactId,
            fieldId: def.id,
            tenantId,
            ...clearData,
            ...typed,
          },
          update: typed,
        });
      }
    }
  } catch (e) {
    console.error(
      "[contacts] writeLeadCustomFieldValues failed (non-fatal):",
      e && e.message,
    );
  }
}

// Protect all contact routes
router.use(verifyToken);
router.get("/by-status", audienceController.getContactsByStatus);

// Travel agents need real staff IDs for the assignment picker. The general
// staff directory deliberately masks those IDs for low-trust viewers.
router.get("/assignees", requireAnyPermission([
  { module: "contacts", action: "update" },
  { module: "leads", action: "update" },
]), async (req, res) => {
  if (req.user.vertical !== "travel") return res.status(404).json({ error: "Not found" });
  try {
    const where = {
      tenantId: req.user.tenantId,
      userType: { in: ["STAFF", "OWNER"] },
      role: req.user.role === "ADMIN" ? { not: "CUSTOMER" } : { notIn: ["ADMIN", "CUSTOMER"] },
      deactivatedAt: null,
    };
    const users = await prisma.user.findMany({
      where,
      select: { id: true, name: true, role: true, subBrandAccess: true },
      orderBy: { name: "asc" },
    });
    return res.json(users);
  } catch (_err) {
    return res.status(500).json({ error: "Failed to fetch assignees" });
  }
});

router.get("/", async (req, res) => {
  try {
    const viewAllLeads = await canViewAllLeads(req);
    const where = { tenantId: req.user.tenantId };
    const crmStatusListVertical = req.user.vertical || "generic";
    const includeCrmStatuses =
      req.query.includeCrmStatuses === "true" &&
      ["generic", "wellness"].includes(crmStatusListVertical);
    if (req.query.status && !includeCrmStatuses) where.status = req.query.status;
    // Generic and Wellness CRM's Leads pages are all-contacts views. The
    // legacy request still includes ?status=Lead for compatibility with
    // existing callers, but includeCrmStatuses explicitly means that status
    // must not limit the result set. Do not replace this with a hard-coded
    // status list: converted customers and custom/new statuses would vanish.
    if (req.query.assignedToId)
      where.assignedToId = parseInt(req.query.assignedToId);
    if (req.query.unassigned === "true") where.assignedToId = null;
    if (req.query.q !== undefined) {
      const q = typeof req.query.q === "string" ? req.query.q.trim() : "";
      if (q.length < 1 || q.length > 200) {
        return res.status(400).json({
          error: "q must be a non-empty string ≤200 chars",
          code: "INVALID_SEARCH",
          field: "q",
        });
      }
      const searchFields = [
        { name: { contains: q } },
        { email: { contains: q } },
        { company: { contains: q } },
        { title: { contains: q } },
      ];
      // The Generic Leads table advertises search across every value visible
      // in its rows, not just the four identity fields above. Keep the wider
      // predicate vertical-scoped so wellness/travel list contracts are not
      // changed by this Generic CRM enhancement.
      if ((req.user.vertical || "generic") === "generic") {
        searchFields.push(
          { phone: { contains: q } },
          { source: { contains: q } },
          { firstTouchSource: { contains: q } },
          { tagsJson: { contains: q } },
          { callifiedLeadStatus: { contains: q } },
          {
            assignedTo: {
              is: {
                tenantId: req.user.tenantId,
                OR: [
                  { name: { contains: q } },
                  { email: { contains: q } },
                ],
              },
            },
          },
        );

        const campaignIdsText = typeof req.query.callifiedCampaignIds === "string"
          ? req.query.callifiedCampaignIds.trim()
          : "";
        if (campaignIdsText) {
          const campaignIds = campaignIdsText.split(",").map((value) => Number(value));
          if (
            campaignIds.length > 100 ||
            campaignIds.some((value) => !Number.isInteger(value) || value < 1)
          ) {
            return res.status(400).json({
              error: "callifiedCampaignIds must contain at most 100 positive integers",
              code: "INVALID_CAMPAIGN_IDS",
              field: "callifiedCampaignIds",
            });
          }
          searchFields.push({ callifiedCampaignId: { in: campaignIds } });
        }
      }
      where.OR = searchFields;
    }
    if (req.query.scoreMin !== undefined || req.query.scoreMax !== undefined) {
      const minText = String(req.query.scoreMin ?? "0");
      const maxText = String(req.query.scoreMax ?? "100");
      if (!/^\d{1,3}$/.test(minText) || !/^\d{1,3}$/.test(maxText)) {
        return res.status(400).json({
          error: "scoreMin and scoreMax must be integers between 0 and 100",
          code: "INVALID_SCORE_RANGE",
        });
      }
      const min = Number(minText);
      const max = Number(maxText);
      if (min < 0 || max > 100 || min > max) {
        return res.status(400).json({
          error: "scoreMin and scoreMax must define a range between 0 and 100",
          code: "INVALID_SCORE_RANGE",
        });
      }
      where.aiScore = { gte: min, lte: max };
    }
    if (req.query.viewId !== undefined) {
      const viewIdText = String(req.query.viewId);
      if (!/^\d+$/.test(viewIdText) || Number(viewIdText) < 1) {
        return res.status(400).json({
          error: "viewId must be a positive integer",
          code: "INVALID_VIEW_ID",
        });
      }
      const viewId = Number(viewIdText);
      const view = await prisma.savedContactView.findFirst({
        where: { id: viewId, tenantId: req.user.tenantId },
        select: { id: true },
      });
      if (!view) {
        return res.status(404).json({
          error: "Saved view not found",
          code: "VIEW_NOT_FOUND",
        });
      }
      where.savedViewMemberships = { some: { viewId } };
    }
    // Arc 2 #904 slice 8 — ?source=<prefix> server-side filter. Replaces the
    // STUB client-side `source.startsWith('inbound:')` filter in
    // InboundLeads.jsx (slice 7, 56f549f7) which was bounded by the
    // ?limit=100 page-size + scanned the entire result. Server-side prefix
    // match pushes the predicate into Prisma so the 500-row hard cap (#172)
    // is no longer a coverage hole. Absent param = unfiltered (existing
    // behaviour preserved).
    if (req.query.source !== undefined) {
      const prefix =
        typeof req.query.source === "string" ? req.query.source : "";
      if (prefix.length < 1 || prefix.length > 128) {
        return res.status(400).json({
          error: "source must be a non-empty string ≤128 chars",
          code: "INVALID_SOURCE",
          field: "source",
        });
      }
      where.source = { startsWith: prefix };
    }
    // Generic CRM Leads pagination sends these fixed-filter values so the
    // total/page metadata is calculated from the filtered dataset rather than
    // from a larger unfiltered page. Keep this separate from the existing
    // cross-vertical `source` prefix contract.
    if ((req.user.vertical || "generic") === "generic") {
      if (req.query.nameStartsWith !== undefined) {
        const nameStartsWith = String(req.query.nameStartsWith).trim();
        if (nameStartsWith.length < 1 || nameStartsWith.length > 100) {
          return res.status(400).json({
            error: "nameStartsWith must be a non-empty string <=100 chars",
            code: "INVALID_NAME_PREFIX",
            field: "nameStartsWith",
          });
        }
        where.name = { startsWith: nameStartsWith };
      }
      if (req.query.leadSource !== undefined) {
        const leadSource = String(req.query.leadSource);
        if (leadSource.length < 1 || leadSource.length > 128) {
          return res.status(400).json({
            error: "leadSource must be a non-empty string ≤128 chars",
            code: "INVALID_LEAD_SOURCE",
            field: "leadSource",
          });
        }
        where.source = leadSource;
      }
      if (req.query.medium !== undefined) {
        const medium = String(req.query.medium).trim();
        if (medium.length < 1 || medium.length > 128) {
          return res.status(400).json({
            error: "medium must be a non-empty string ≤128 chars",
            code: "INVALID_MEDIUM",
            field: "medium",
          });
        }
        where.medium = { contains: medium };
      }
      if (req.query.callifiedCampaignId !== undefined) {
        const campaignId = Number(req.query.callifiedCampaignId);
        if (!Number.isInteger(campaignId) || campaignId < 1) {
          return res.status(400).json({
            error: "callifiedCampaignId must be a positive integer",
            code: "INVALID_CALLIFIED_CAMPAIGN_ID",
            field: "callifiedCampaignId",
          });
        }
        where.callifiedCampaignId = campaignId;
      }
      if (req.query.callifiedLeadStatus !== undefined) {
        const callifiedLeadStatus = String(req.query.callifiedLeadStatus);
        if (callifiedLeadStatus.length < 1 || callifiedLeadStatus.length > 64) {
          return res.status(400).json({
            error: "callifiedLeadStatus must be a non-empty string ≤64 chars",
            code: "INVALID_CALLIFIED_LEAD_STATUS",
            field: "callifiedLeadStatus",
          });
        }
        // The Generic Leads table normalizes an empty/null Callified status to
        // "New" (yet_to_call). Include those legacy/unclassified rows when
        // filtering for Yet to Call; matching only the literal value would
        // incorrectly return just explicitly classified rows.
        if (
          (req.user.vertical || "generic") === "generic" &&
          callifiedLeadStatus === CALL_STATUS.YET_TO_CALL
        ) {
          where.AND = [
            ...(Array.isArray(where.AND) ? where.AND : []),
            buildYetToCallCallStatusClause(),
          ];
        } else {
          where.callifiedLeadStatus = callifiedLeadStatus;
        }
      }
    }
    // Freshsales-style "Filter by" panel — ?filters=<JSON array>, each entry
    // {field, operator, values}. `field` is either a FILTERABLE_FIELDS key
    // (never trust a raw column name from the client into a Prisma
    // where-clause) or "custom_<id>" for an admin-defined Lead custom field
    // (Settings > Lead Fields — dynamic per tenant, so it can't be a static
    // allowlist like FILTERABLE_FIELDS). operator must be one of
    // FILTER_OPERATORS. Invalid entries are skipped rather than erroring —
    // the panel only ever sends known field/operator pairs, so a mismatch
    // here means stale client cache, not attacker input.
    let timezonePromise;
    const timestampZone = () => timezonePromise ??= isGenericCrmRequest(req)
      ? getContactTimestampTimezone(req.user.tenantId)
      : Promise.resolve("UTC");
    if (req.query.filters) {
      let parsed;
      try {
        parsed = JSON.parse(req.query.filters);
      } catch {
        return res.status(400).json({
          error: "filters must be a JSON array",
          code: "INVALID_FILTERS",
        });
      }
      if (!Array.isArray(parsed)) {
        return res.status(400).json({
          error: "filters must be a JSON array",
          code: "INVALID_FILTERS",
        });
      }
      // Custom-field entries need their definition id checked against this
      // tenant before it's trusted in a query — otherwise a crafted
      // "custom_<id>" from another tenant's field would leak whether a
      // row exists there. Fetched once, only when the payload actually
      // references one, to avoid an extra round-trip on the common case.
      let tenantCustomFieldIds = null;
      let tenantCustomFieldKinds = null;
      if (parsed.some((f) => f && isCustomField(f.field))) {
        const defs = await prisma.leadCustomFieldDefinition.findMany({
          where: { tenantId: req.user.tenantId },
          select: { id: true, fieldType: true },
        });
        tenantCustomFieldIds = new Set(defs.map((d) => d.id));
        // fieldType decides WHICH typed column on LeadCustomFieldValue holds
        // the data (valueDate for a Date-picker field, valueText otherwise),
        // so buildCustomFieldClause needs it to probe the right one. Without
        // it every custom field was treated as text and a date `between`
        // silently produced no clause at all — the filter then returned the
        // whole unfiltered list rather than the matching rows.
        tenantCustomFieldKinds = new Map(
          defs.map((d) => [
            d.id,
            CUSTOM_FIELD_TYPE_TO_KIND[d.fieldType] || "text",
          ]),
        );
      }
      // Vertical gate — same rule as /filter-fields and /filter-values (see
      // the big comment above FILTERABLE_FIELDS): a field restricted to
      // e.g. `verticals: ['travel']` must be rejected here too, not just
      // hidden from the picker, or a crafted request could still filter a
      // generic tenant's contacts by a travel-only column. Only resolved
      // when the payload actually references a `verticals`-gated field, to
      // avoid the extra round-trip on the common (ungated-fields-only) case.
      let vertical = null;
      if (
        parsed.some(
          (f) =>
            f &&
            (FILTERABLE_FIELDS[f.field]?.verticals ||
              TRACKING_FILTER_FIELDS[f.field]),
        )
      ) {
        const tenant = await prisma.tenant.findUnique({
          where: { id: req.user.tenantId },
          select: { vertical: true },
        });
        vertical = tenant?.vertical || "generic";
      }
      const clauses = [];
      for (const f of parsed) {
        if (
          !f ||
          typeof f !== "object" ||
          !FILTER_OPERATORS.includes(f.operator)
        )
          continue;
        const rawValues = Array.isArray(f.values) ? f.values : [];
        if (isCustomField(f.field)) {
          const defId = customFieldDefIdFromKey(f.field);
          if (defId === null || !tenantCustomFieldIds.has(defId)) continue;
          const clause = buildCustomFieldClause(
            defId,
            f.operator,
            rawValues,
            tenantCustomFieldKinds.get(defId) || "text",
          );
          if (clause) clauses.push(clause);
          continue;
        }
        // Web-Form filter (generic vertical only) — relation-backed, handled
        // above FILTERABLE_FIELDS. Non-generic tenants skip it, mirroring
        // the `verticals` gate below (lazy tenant lookup, same pattern).
        if (f.field === "webForm") {
          if (vertical === null) {
            const tenant = await prisma.tenant.findUnique({
              where: { id: req.user.tenantId },
              select: { vertical: true },
            });
            vertical = tenant?.vertical || "generic";
          }
          if (vertical !== "generic") continue;
          const clause = buildWebFormClause(f.operator, rawValues);
          if (clause) clauses.push(clause);
          continue;
        }
        if (TRACKING_FILTER_FIELDS[f.field]) {
          if (vertical !== "generic") continue;
          if (f.field !== "submittedAt") {
            const ids = await matchingContactIds({
              tenantId: req.user.tenantId, status: where.status,
              assignedToId: viewAllLeads ? undefined : req.user.userId,
              trackingField: f.field, operator: f.operator, values: rawValues,
            });
            if (ids !== null) clauses.push({ id: { in: ids } });
            continue;
          }
          const clause = buildTrackingFilterClause(
            f.field,
            f.operator,
            rawValues,
            await timestampZone(),
          );
          if (clause) clauses.push(clause);
          continue;
        }
        const fieldDef = FILTERABLE_FIELDS[f.field];
        if (!fieldDef) continue;
        if (fieldDef.verticals && !fieldDef.verticals.includes(vertical))
          continue;
        if (fieldDef.namePart) {
          const ids = await matchingContactIds({
            tenantId: req.user.tenantId, status: where.status,
            assignedToId: viewAllLeads ? undefined : req.user.userId,
            namePart: fieldDef.namePart, operator: f.operator, values: rawValues,
          });
          if (ids !== null) clauses.push({ id: { in: ids } });
          continue;
        }
        let clause;
        // Generic Leads renders NULL/blank Callified statuses as the New
        // (yet_to_call) option. The advanced Filter by panel must use the
        // same normalization as the table and direct query filter.
        if (
          (req.user.vertical || "generic") === "generic" &&
          f.field === "status" &&
          ["contains", "not_contains"].includes(f.operator)
        ) {
          clause = buildGenericStatusFilterClause(f.operator, rawValues);
        } else if (
          (req.user.vertical || "generic") === "generic" &&
          f.field === "callifiedLeadStatus" &&
          f.operator === "contains" &&
          rawValues.some((value) => String(value) === CALL_STATUS.YET_TO_CALL)
        ) {
          const otherValues = rawValues.filter(
            (value) => String(value) !== CALL_STATUS.YET_TO_CALL,
          );
          clause = {
            OR: [
              buildYetToCallCallStatusClause(),
              ...otherValues.map((value) => ({
                callifiedLeadStatus: { contains: String(value) },
              })),
            ],
          };
        } else {
          const timezone = ["createdAt", "updatedAt"].includes(fieldDef.column) ? await timestampZone() : undefined;
          clause = buildFilterClause(fieldDef, f.operator, rawValues, timezone);
        }
        if (clause) clauses.push(clause);
      }
      if (clauses.length > 0) where.AND = [...(where.AND || []), ...clauses];
    }
    // #167: hide soft-deleted rows by default; admin views can opt in.
    applyDeletedAtFilter(where, req.query.includeDeleted === "true");
    // #588: non-admin callers see only contacts assigned to them. Travel
    // tightens this further so only ADMIN can view the full tenant; an
    // explicit ?assignedToId from a restricted caller is overridden by their
    // own userId — a rep cannot probe a colleague's book of business by URL.
    // Total Contacts KPI on /dashboard now reflects own-book size for sales reps.
    if (!viewAllLeads) where.assignedToId = req.user.userId;
    if (req.query.from || req.query.to) {
      const isDateOnly = (value) => typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value);
      const dateOnlyFrom = isDateOnly(req.query.from);
      const dateOnlyTo = isDateOnly(req.query.to);
      const zone = dateOnlyFrom || dateOnlyTo ? await timestampZone() : undefined;
      const from = dateOnlyFrom ? dayRange(req.query.from, zone)?.gte : req.query.from ? new Date(req.query.from) : null;
      const to = dateOnlyTo ? dayRange(req.query.to, zone)?.lt : req.query.to ? new Date(req.query.to) : null;
      if ((req.query.from && !Number.isFinite(from?.getTime())) ||
          (req.query.to && !Number.isFinite(to?.getTime())) ||
          (from && to && (dateOnlyTo ? from >= to : from > to))) {
        return res.status(400).json({ error: "Invalid date range", code: "INVALID_DATE_RANGE" });
      }
      where.createdAt = { ...(from ? { gte: from } : {}), ...(to ? (dateOnlyTo ? { lt: to } : { lte: to }) : {}) };
    }
    if (req.query.duplicateOnly === "1") {
      if (!isGenericCrmRequest(req)) {
        return res.status(400).json({ error: "Duplicate lead filter is available for Generic CRM only", code: "INVALID_FILTER" });
      }
      const candidates = await prisma.contact.findMany({
        where: { tenantId: req.user.tenantId, deletedAt: null },
        select: { id: true, email: true, phone: true, name: true, company: true },
      });
      where.AND = [...(where.AND || []), { id: { in: leadDuplicateIds(candidates) } }];
    }
    // ?count=1 — sidebar badge polls: return { total } only, skip full fetch.
    if (req.query.count === "1") {
      const total = await prisma.contact.count({ where });
      return res.json({ total });
    }
    if (req.query.fields === "ids") {
      const afterId = Number(req.query.afterId ?? 0);
      if (!Number.isSafeInteger(afterId) || afterId < 0) {
        return res.status(400).json({ error: "Invalid contact cursor", code: "INVALID_CURSOR" });
      }
      const rows = await prisma.contact.findMany({
        where: { ...where, AND: [...(where.AND || []), { id: { gt: afterId } }] },
        select: { id: true },
        orderBy: { id: "asc" },
        take: 501,
      });
      const ids = rows.slice(0, 500).map(({ id }) => id);
      return res.json({ ids, nextAfterId: rows.length > 500 ? ids[499] : null });
    }
    // #172: honor limit / offset / page query params with sensible defaults + a hard cap.
    // Pre-fix the API silently returned the entire dataset, breaking pagination
    // and exposing a perf/DoS surface. `page` is 1-based; when both `page` and
    // `offset` are sent, the explicit `offset` wins. When `page` is present
    // the response is a { data, total, page, limit, offset, totalPages }
    // envelope; otherwise the legacy plain array (keeps existing consumers).
    const limit = Math.max(1, Math.min(parseInt(req.query.limit) || 100, 500));
    const paginated = req.query.page !== undefined;
    const page = Math.max(1, parseInt(req.query.page) || 1);
    const offset =
      req.query.offset !== undefined
        ? Math.max(0, parseInt(req.query.offset) || 0)
        : paginated
          ? (page - 1) * limit
          : Math.max(0, parseInt(req.query.offset) || 0);
    // #920 slice 1 — PII reduction via opt-in slim shape. When the caller
    // passes ?fields=summary, the response drops the heavy nested includes
    // (activities/tasks/assignedTo) AND the sensitive flat fields
    // (phone/walletBalance/gst/birthDate/anniversary/address) by switching
    // to an explicit Prisma `select`. ADDITIVE — when ?fields is absent
    // or any other value, the existing full-shape `include` is preserved
    // so no existing consumer (Contacts page, Billing.jsx, CommandPalette,
    // etc.) needs to change. filterReadFields() still applies on the slim
    // shape (no-op for fields not present, full-effect for fields it
    // recognises) so the #464 field-permission layer keeps composing.
    const isSummary = req.query.fields === "summary";
    const groupEmail = isGenericCrmRequest(req) && req.query.groupEmail === "1" && !isSummary && paginated;
    const includeDealCount =
      (req.user.vertical || "generic") === "generic" &&
      req.query.includeDealCount === "true";
    const sortBy = req.query.sortBy === undefined ? null : String(req.query.sortBy);
    const sortDirection = req.query.sortDirection === undefined
      ? "asc"
      : String(req.query.sortDirection).toLowerCase();
    if (sortBy && !CONTACT_LIST_SORTS[sortBy]) {
      return res.status(400).json({
        error: "Unsupported contacts sort column",
        code: "INVALID_SORT_FIELD",
      });
    }
    if (sortBy && !["asc", "desc"].includes(sortDirection)) {
      return res.status(400).json({
        error: "sortDirection must be asc or desc",
        code: "INVALID_SORT_DIRECTION",
      });
    }
    // `id` is a unique tie-breaker: equal names/scores/timestamps cannot
    // repeat or disappear while traversing offset-based pages.
    const orderBy = sortBy
      ? [CONTACT_LIST_SORTS[sortBy](sortDirection), { id: sortDirection }]
      : [{ id: "desc" }];
    const findManyArgs = {
      where,
      take: limit,
      skip: offset,
      orderBy,
    };
    if (isSummary) {
      findManyArgs.select = {
        id: true,
        name: true,
        email: true,
        status: true,
        assignedToId: true,
        tenantId: true,
        createdAt: true,
      };
    } else {
      // webFormSubmissions powers the generic Leads table's "Web Form"
      // column (latest submission's form name). take:1 + submittedAt-desc
      // keeps it to one tiny join per row; the ?fields=summary slim shape
      // above intentionally omits it.
      findManyArgs.include = {
        activities: true,
        tasks: true,
        assignedTo: { select: { id: true, name: true, email: true } },
        ...(isGenericCrmRequest(req) ? {
          createdBy: { select: { id: true, name: true, email: true } },
          updatedBy: { select: { id: true, name: true, email: true } },
        } : {}),
        webFormSubmissions: {
          select: { id: true, payloadJson: true, sourceUrl: true, submittedAt: true, webForm: { select: { id: true, name: true } } },
          orderBy: { submittedAt: "desc" },
          take: 1,
        },
        // UTM attribution is also persisted as a Touchpoint. Include the
        // latest one so the Leads grid can render attribution even when the
        // lead came through a non-web-form intake or legacy submission.
        touchpoints: {
          select: {
            id: true,
            source: true,
            medium: true,
            utmCampaign: true,
            utmTerm: true,
            utmContent: true,
            url: true,
            landingPage: true,
            timestamp: true,
          },
          orderBy: { timestamp: "desc" },
          take: 1,
        },
      };
      if (includeDealCount) {
        findManyArgs.include._count = {
          select: { deals: { where: { deletedAt: null } } },
        };
      }
    }
    let emailGroups = null;
    let nullEmailIds = [];
    if (groupEmail) {
      emailGroups = await prisma.contact.groupBy({
        by: ['email'],
        where: { ...where, AND: [...(where.AND || []), { email: { not: null } }] },
        _max: { createdAt: true },
        orderBy: [{ _max: { createdAt: 'desc' } }, { email: 'asc' }],
      });
      const nullOffset = Math.max(0, offset - emailGroups.length);
      const nullTake = Math.max(0, Math.min(limit, offset + limit - emailGroups.length));
      if (nullTake) {
        nullEmailIds = (await prisma.contact.findMany({
          where: { ...where, tenantId: req.user.tenantId, AND: [...(where.AND || []), { email: null }] },
          select: { id: true }, orderBy, skip: nullOffset, take: nullTake,
        })).map((row) => row.id);
      }
      const groupEmails = emailGroups.slice(offset, offset + limit).map((row) => row.email);
      findManyArgs.where = { ...where, tenantId: req.user.tenantId, AND: [...(where.AND || []), { OR: [
        ...(groupEmails.length ? [{ email: { in: groupEmails } }] : []),
        ...(nullEmailIds.length ? [{ id: { in: nullEmailIds } }] : []),
      ] }] };
      delete findManyArgs.take;
      delete findManyArgs.skip;
      findManyArgs.orderBy = [{ createdAt: 'desc' }, { id: 'desc' }];
    }
    const contacts = await prisma.contact.findMany(findManyArgs);
    const groupEmailById = groupEmail ? new Map(contacts.map((contact) => [contact.id, contact.email])) : null;
    // #464: strip read-restricted fields per the caller's role.
    const filtered = await filterReadFields(
      contacts,
      req.user.role,
      "Contact",
      req.user.tenantId,
    );
    // Generic-vertical-only: attach { fieldKey: value|null } to every row
    // (no-op elsewhere — see attachLeadCustomFieldsBatch). Skipped for the
    // ?fields=summary slim shape, which is an explicit "give me the minimal
    // projection" opt-in.
    const withTags = serializeContactTagsBatch(filtered, isGenericCrmRequest(req));
    const withCustomFields = isSummary
      ? withTags
      : await attachLeadCustomFieldsBatch(withTags, req.user.tenantId);
    if (!paginated) return res.json(withCustomFields);
    let resultRows = withCustomFields;
    let total = await prisma.contact.count({ where });
    const leadTotal = total;
    if (groupEmail) {
      const byEmail = new Map();
      for (const contact of withCustomFields) {
        const email = groupEmailById.get(contact.id);
        if (!email) continue;
        const key = email.toLowerCase();
        if (!byEmail.has(key)) byEmail.set(key, []);
        byEmail.get(key).push(contact);
      }
      const orderedEmails = emailGroups.slice(offset, offset + limit).map((row) => row.email.toLowerCase());
      resultRows = orderedEmails.flatMap((email) => {
        const members = byEmail.get(email) || [];
        return members.length ? [{ ...members[0], emailGroupChildren: members.slice(1) }] : [];
      });
      resultRows.push(...withCustomFields.filter((contact) => !groupEmailById.get(contact.id) && nullEmailIds.includes(contact.id)));
      const nullEmailCount = await prisma.contact.count({
        where: { ...where, AND: [...(where.AND || []), { email: null }] },
      });
      total = emailGroups.length + nullEmailCount;
    }
    const effPage =
      req.query.offset !== undefined ? Math.floor(offset / limit) + 1 : page;
    return res.json({
      data: resultRows,
      total,
      ...(req.query.duplicateOnly === "1" ? { duplicateOnly: true } : {}),
      ...(groupEmail ? { leadTotal } : {}),
      page: effPage,
      limit,
      offset,
      totalPages: Math.max(Math.ceil(total / limit), 1),
    });
  } catch (_err) {
    res.status(500).json({ error: "Failed to fetch contacts" });
  }
});

// GET /api/contacts/filter-fields — the field list a "Filter by" panel
// offers, mirroring Freshsales' field picker. Merges the static
// FILTERABLE_FIELDS allowlist (kept in lockstep with BUILTIN_COLUMNS in
// table_column_preferences.js — the same columns "Customize table" shows)
// with this tenant's admin-defined Lead custom fields (Settings > Lead
// Fields), so a field an admin adds today shows up in the filter panel
// immediately with no code change. Every field the org HAS is listed;
// there is no has-data gate (see the NOTE above FILTERABLE_FIELDS for why
// row-count gating was removed). The frontend renders these as the
// left-hand field-picker list, then calls /filter-values/:field once a
// field is chosen.
//
// Optional ?status=<value> scopes the VALUE lists (via /filter-values) to
// the same subset the calling page filters over — Leads.jsx passes
// ?status=Lead (leads ARE Contact rows with status="Lead"; there is no
// separate Lead model), Contacts.jsx passes nothing and sees every status.
// It's accepted here too so both endpoints take the same query shape.
//
// Registered BEFORE /:id — Express matches in order, so a literal path
// must precede the /:id param route or it would be read as :id.
router.get("/filter-fields", async (req, res) => {
  try {
    const tenantId = req.user.tenantId;
    // Vertical gate — see the comment above FILTERABLE_FIELDS. The
    // travel-only kycStatus column never reaches a generic/wellness
    // tenant's picker, regardless of what schema-default data exists.
    const tenant = await prisma.tenant.findUnique({
      where: { id: tenantId },
      select: { vertical: true },
    });
    const vertical = tenant?.vertical || "generic";
    const staticFields = Object.entries(FILTERABLE_FIELDS)
      .filter(([, def]) => !def.verticals || def.verticals.includes(vertical))
      .map(([key, def]) => ({
        field: key,
        label: def.label,
        kind: def.kind,
      }));
    // Web-Form pseudo-field (generic vertical only): relation-backed, so it
    // is NOT part of FILTERABLE_FIELDS (Contact-column allowlist) — appended
    // here in the same { field, label, kind } shape the picker consumes,
    // right after Source (mirrors the table column order). kind 'text'
    // offers contains/not_contains/is_empty/is_not_empty.
    const webFormField =
      vertical === "generic"
        ? [{ field: "webForm", label: "Web Form", kind: "text" }]
        : [];
    const trackingFields =
      vertical === "generic"
        ? Object.entries(TRACKING_FILTER_FIELDS).map(([field, def]) => ({
            field,
            label: def.label,
            kind: def.kind,
          }))
        : [];
    const customDefs = await prisma.leadCustomFieldDefinition.findMany({
      where: { tenantId },
      orderBy: [{ displayOrder: "asc" }, { id: "asc" }],
      select: { id: true, label: true, fieldType: true },
    });
    // A custom field's admin-chosen fieldType decides how it can be
    // filtered, exactly as it decides which typed column stores its values
    // (valueText / valueNumber / valueDate / valueBool — see
    // attachLeadCustomFieldsBatch). Handing every custom field back as
    // "text" made a Date-picker field offer a substring match over a list
    // of stored days instead of a calendar.
    const customFields = customDefs.map((d) => ({
      field: `${CUSTOM_FIELD_PREFIX}${d.id}`,
      label: d.label,
      kind: CUSTOM_FIELD_TYPE_TO_KIND[d.fieldType] || "text",
      custom: true,
      fieldType: d.fieldType,
    }));
    const fields = [...staticFields];
    const sourceAt = fields.findIndex((f) => f.field === "source");
    fields.splice(
      sourceAt >= 0 ? sourceAt + 1 : fields.length,
      0,
      ...webFormField,
    );
    res.json({ fields: [...fields, ...trackingFields, ...customFields] });
  } catch (_err) {
    res.status(500).json({ error: "Failed to fetch filter fields" });
  }
});

// GET /api/contacts/filter-values/:field — distinct values for one field,
// scoped to the caller's tenant, for the panel's checkbox list. `id`-kind
// fields (owner/territory) resolve against User/Territory rows rather than
// DISTINCT Contact.assignedToId, since the panel needs a human label
// ("Jane Doe"), not a bare foreign-key integer. "custom_<id>" fields with a
// fixed choice list (dropdown/radio/multiselect) return the field
// definition's own `options` — this is deliberately NOT a DISTINCT scan
// over stored values, so a choice nobody has picked yet still appears as a
// filterable option (mirrors how the Lead create/edit form itself sources
// its dropdown). Free-text custom field types (text/textarea/url/number/
// date/checkbox) fall back to a DISTINCT scan since there's no fixed list.
router.get("/filter-values/:field", async (req, res) => {
  try {
    const viewAllLeads = await canViewAllLeads(req);
    const tenantId = req.user.tenantId;
    // Leads pages for Generic and Wellness pass ?includeCrmStatuses=true
    // because those lists intentionally include every CRM status; their
    // filter value lists must use that same scope.
    const allCrmStatusesScope =
      req.query.includeCrmStatuses === "true" &&
      ["generic", "wellness"].includes(req.user.vertical || "generic");
    const genericLeadsPageScope =
      allCrmStatusesScope && (req.user.vertical || "generic") === "generic";
    const statusScope =
      !allCrmStatusesScope &&
      typeof req.query.status === "string" &&
      req.query.status
        ? req.query.status
        : null;
    const assignedToScope =
      allCrmStatusesScope && !viewAllLeads
        ? { assignedToId: req.user.userId }
        : {};
    const valueSearch =
      typeof req.query.q === "string" ? req.query.q.trim().slice(0, 191) : "";
    const scopeWhere = { ...(statusScope && { status: statusScope }), ...assignedToScope };
    const ruleValues = req.query.ruleValues === "1";
    if (ruleValues && !viewAllLeads) scopeWhere.assignedToId = req.user.userId;
    if (isCustomField(req.params.field)) {
      const defId = customFieldDefIdFromKey(req.params.field);
      if (defId === null)
        return res
          .status(404)
          .json({ error: "Unknown filter field", code: "UNKNOWN_FIELD" });
      const def = await prisma.leadCustomFieldDefinition.findFirst({
        where: { id: defId, tenantId },
      });
      if (!def)
        return res
          .status(404)
          .json({ error: "Unknown filter field", code: "UNKNOWN_FIELD" });
      if (
        ["dropdown", "radio", "multiselect"].includes(def.fieldType) &&
        def.options
      ) {
        const options = JSON.parse(def.options);
        return res.json({
          values: options.map((o) => ({ value: o, label: o })),
        });
      }
      // Custom field values live on LeadCustomFieldValue, joined via its
      // `contact` relation — status scoping has to filter through that
      // relation since the value row itself has no status column.
      const rows = await prisma.leadCustomFieldValue.findMany({
        where: {
          fieldId: defId,
          tenantId,
          valueText: valueSearch
            ? { contains: valueSearch }
            : { not: null },
          ...(Object.keys(scopeWhere).length
            ? { contact: { ...scopeWhere, deletedAt: null } }
            : {}),
        },
        select: { valueText: true },
        distinct: ["valueText"],
        orderBy: { valueText: "asc" },
        take: 200,
      });
      const values = rows
        .map((r) => r.valueText)
        .filter((v) => v !== null && v !== "")
        .map((v) => ({ value: v, label: v }));
      return res.json({ values });
    }
    // Web-Form values (generic vertical only): start from every form in the
    // account, then attach the number of visible contacts for that form. The
    // old submission-only scan omitted forms with zero submissions and was
    // capped at 1,000 rows, so the filter could not represent the account's
    // complete form library. Counts are deduped by contact because a contact
    // can submit the same form more than once; this keeps them aligned with
    // the Leads table's row count.
    if (req.params.field === "webForm") {
      const tenant = await prisma.tenant.findUnique({
        where: { id: tenantId },
        select: { vertical: true },
      });
      if ((tenant?.vertical || "generic") !== "generic") {
        return res
          .status(404)
          .json({ error: "Unknown filter field", code: "UNKNOWN_FIELD" });
      }
      const forms = await prisma.webForm.findMany({
        where: { tenantId, scope: "generic" },
        select: { id: true, name: true },
        orderBy: { name: "asc" },
      });

      if (forms.length === 0) return res.json({ values: [] });

      const formIds = forms.map((form) => form.id);
      const rows = await prisma.webFormSubmission.groupBy({
        by: ["webFormId", "contactId"],
        where: {
          tenantId,
          scope: "generic",
          webFormId: { in: formIds },
          contact: {
            is: {
              tenantId,
              deletedAt: null,
              ...(statusScope ? { status: statusScope } : {}),
              ...(!viewAllLeads
                ? { assignedToId: req.user.userId }
                : {}),
            },
          },
        },
      });

      // Generic CRM imports keep the source form value in the canonical
      // Contact snapshot even when no matching WebFormSubmission exists.
      // Include those contacts in the same option/count set as live form
      // submissions so the filter represents both intake paths.
      const importedContacts = await prisma.contact.findMany({
        where: {
          tenantId,
          deletedAt: null,
          ...scopeWhere,
        },
        select: { id: true, genericImportDataJson: true },
      });

      const formNames = new Map(forms.map((form) => [form.id, form.name]));
      const seenContactsByName = new Set();
      const countsByName = new Map();
      const addVisibleContact = (name, contactId) => {
        const normalizedName = String(name || "").trim();
        if (!normalizedName || contactId == null) return;
        const key = `${normalizedName}\u0000${contactId}`;
        if (seenContactsByName.has(key)) return;
        seenContactsByName.add(key);
        countsByName.set(
          normalizedName,
          (countsByName.get(normalizedName) || 0) + 1,
        );
      };
      for (const row of rows) {
        const name = formNames.get(row.webFormId);
        addVisibleContact(name, row.contactId);
      }
      for (const contact of importedContacts) {
        let snapshot = null;
        try {
          snapshot = contact.genericImportDataJson
            ? JSON.parse(contact.genericImportDataJson)
            : null;
        } catch {
          snapshot = null;
        }
        const importedNames = [
          snapshot?.webForm,
          snapshot?.formName,
          snapshot?.["Web Form"],
          snapshot?.["Form Name"],
          snapshot?.["Web forms"],
        ];
        for (const name of new Set(importedNames.filter(Boolean))) {
          addVisibleContact(name, contact.id);
        }
      }

      const values = [];
      const seenNames = new Set();
      for (const form of forms) {
        if (!form.name || seenNames.has(form.name)) continue;
        seenNames.add(form.name);
        values.push({
          value: form.name,
          label: form.name,
          count: countsByName.get(form.name) || 0,
        });
      }
      for (const [name, count] of countsByName) {
        if (seenNames.has(name)) continue;
        seenNames.add(name);
        values.push({ value: name, label: name, count });
      }
      values.sort((a, b) => a.label.localeCompare(b.label));
      return res.json({ values });
    }
    if (TRACKING_FILTER_FIELDS[req.params.field]) {
      const tenant = await prisma.tenant.findUnique({
        where: { id: tenantId },
        select: { vertical: true },
      });
      if ((tenant?.vertical || "generic") !== "generic") {
        return res
          .status(404)
          .json({ error: "Unknown filter field", code: "UNKNOWN_FIELD" });
      }
      const values = await distinctValues({
        tenantId, status: statusScope,
        assignedToId: viewAllLeads ? undefined : req.user.userId,
        trackingField: req.params.field,
        search: valueSearch,
        caseInsensitiveSearch: (req.user.vertical || "generic") === "generic",
      });
      return res.json({ values });
    }
    const fieldDef = FILTERABLE_FIELDS[req.params.field];
    if (!fieldDef)
      return res
        .status(404)
        .json({ error: "Unknown filter field", code: "UNKNOWN_FIELD" });
    // Vertical gate — mirrors /filter-fields' eligibility check (see the
    // big comment above FILTERABLE_FIELDS). A vertical-restricted field
    // (kycStatus) is rejected here too, not just hidden from the
    // picker — otherwise a stale client-side filter chip, or someone
    // hitting this endpoint directly, could still pull values for a
    // feature this tenant's vertical doesn't have.
    if (fieldDef.verticals) {
      const tenant = await prisma.tenant.findUnique({
        where: { id: tenantId },
        select: { vertical: true },
      });
      const vertical = tenant?.vertical || "generic";
      if (!fieldDef.verticals.includes(vertical)) {
        return res
          .status(404)
          .json({ error: "Unknown filter field", code: "UNKNOWN_FIELD" });
      }
    }
    if (fieldDef.namePart) {
      const values = await distinctValues({
        tenantId, status: statusScope,
        assignedToId: viewAllLeads ? undefined : req.user.userId,
        namePart: fieldDef.namePart,
        search: valueSearch,
        caseInsensitiveSearch: (req.user.vertical || "generic") === "generic",
      });
      return res.json({ values });
    }
    if (["assignedToId", "createdById", "updatedById"].includes(req.params.field)) {
      const users = await prisma.user.findMany({
        where: { tenantId },
        select: { id: true, name: true, email: true },
        orderBy: { name: "asc" },
      });
      return res.json({
        values: [
          { value: UNASSIGNED_FILTER_VALUE, label: "Unassigned" },
          ...users.map((u) => ({
            value: String(u.id),
            label: u.name || u.email,
          })),
        ],
      });
    }
    if (req.params.field === "callifiedCampaignId") {
      const campaigns = await callifiedClient
        .listCampaigns(tenantId)
        .catch(() => []);
      const values = (Array.isArray(campaigns) ? campaigns : [])
        .filter((campaign) => campaign && campaign.id != null)
        .map((campaign) => ({
          value: String(campaign.id),
          label:
            campaign.name ||
            campaign.label ||
            campaign.title ||
            `Campaign ${campaign.id}`,
        }));
      if (values.length > 0) {
        return res.json({ values });
      }
      const rows = await prisma.contact.findMany({
        where: {
          tenantId,
          deletedAt: null,
          callifiedCampaignId: { not: null },
        },
        select: { callifiedCampaignId: true },
        distinct: ["callifiedCampaignId"],
        orderBy: { callifiedCampaignId: "asc" },
        take: 200,
      });
      return res.json({
        values: rows
          .map((row) => row.callifiedCampaignId)
          .filter((value) => value !== null && value !== undefined)
          .map((value) => ({
            value: String(value),
            label: `Campaign ${value}`,
          })),
      });
    }
    if (req.params.field === "callifiedLeadStatus") {
      const callStatusValueWhere = genericLeadsPageScope
        ? {}
        : { callifiedLeadStatus: { not: null } };
      const callStatusScope = genericLeadsPageScope
        ? [scopeWhere, assignedToScope, callStatusValueWhere]
        : [scopeWhere, callStatusValueWhere];
      const rows = await prisma.contact.findMany({
        where: {
          tenantId,
          deletedAt: null,
          AND: callStatusScope,
        },
        select: { callifiedLeadStatus: true },
        distinct: ["callifiedLeadStatus"],
        orderBy: { callifiedLeadStatus: "asc" },
        take: 200,
      });
      const seen = new Set();
      const values = [];
      for (const row of rows) {
        if (!genericLeadsPageScope && (row.callifiedLeadStatus == null || row.callifiedLeadStatus === "")) {
          continue;
        }
        const normalized = normalizeLeadStatus(row.callifiedLeadStatus);
        if (seen.has(normalized)) continue;
        seen.add(normalized);
        values.push({
          value: normalized,
          label: CALL_STATUS_LABELS[normalized] || normalized,
        });
      }
      return res.json({ values });
    }
    if (req.params.field === "lifecycleStageKey") {
      let stages = [];
      try {
        const raw = await getSetting(
          tenantId,
          KEYS.GENERIC_CONTACT_LIFECYCLE_STAGES,
          { coerce: String },
        );
        stages = typeof raw === "string" ? JSON.parse(raw) : raw;
      } catch (_error) {
        stages = [];
      }
      const normalizedSearch = valueSearch.toLowerCase();
      const values = (Array.isArray(stages) ? stages : [])
        .flatMap((stage) => (Array.isArray(stage?.options) ? stage.options : []))
        .map((option) => ({
          value: String(option?.id || "").trim(),
          label: String(option?.label || "").trim(),
        }))
        .filter((option) => option.value && option.label)
        .filter((option) => !normalizedSearch || option.label.toLowerCase().includes(normalizedSearch));
      return res.json({ values });
    }
    if (req.params.field === "status" && genericLeadsPageScope) {
      const normalizedSearch = valueSearch.toLowerCase();
      const values = Object.keys(GENERIC_STATUS_ALIASES)
        .filter((status) => !normalizedSearch || status.toLowerCase().includes(normalizedSearch))
        .map((status) => ({ value: status, label: status }));
      return res.json({ values });
    }
    if (req.params.field === "status" && allCrmStatusesScope) {
      const rows = await prisma.contact.findMany({
        where: {
          tenantId,
          deletedAt: null,
          ...scopeWhere,
          ...(valueSearch ? { status: { contains: valueSearch } } : {}),
        },
        select: { status: true },
        distinct: ["status"],
        orderBy: { status: "asc" },
        take: 200,
      });
      return res.json({
        values: rows
          .map(({ status }) => String(status || "").trim())
          .filter(Boolean)
          .map((status) => ({ value: status, label: status })),
      });
    }
    if (req.params.field === "territoryId") {
      const territories = await prisma.territory.findMany({
        where: { tenantId },
        select: { id: true, name: true },
        orderBy: { name: "asc" },
      });
      return res.json({
        values: territories.map((t) => ({
          value: String(t.id),
          label: t.name,
        })),
      });
    }
    if (req.params.field === "tags") {
      const rows = await prisma.contact.findMany({
        where: {
          tenantId,
          deletedAt: null,
          AND: [
            scopeWhere,
            { tagsJson: { not: null } },
            { tagsJson: { not: "" } },
          ],
        },
        select: { tagsJson: true },
        take: 1000,
      });
      const seen = new Set();
      const values = [];
      for (const row of rows) {
        for (const tag of parseContactTags(row.tagsJson)) {
          const key = tag.toLowerCase();
          if (seen.has(key)) continue;
          seen.add(key);
          values.push({ value: tag, label: tag });
        }
      }
      values.sort((a, b) => a.label.localeCompare(b.label));
      return res.json({ values });
    }
    // range-kind fields offer their fixed buckets, not a DISTINCT scan of
    // every individual value present (see the "range" note above
    // FILTERABLE_FIELDS — Lead Score would otherwise list 5, 36, 49, 64…).
    if (fieldDef.kind === "range" && !ruleValues) {
      return res.json({
        values: (fieldDef.buckets || []).map((b) => ({
          value: b.value,
          label: b.label,
        })),
      });
    }
    // `required` (non-nullable) columns — Contact.name/status/aiScore/
    // createdAt — can't be filtered with `{ not: null }`; Prisma rejects
    // null as a comparison value for a field whose type never permits it.
    // Text ones only need the empty-string exclusion; number/date ones
    // have no "empty" representation at all (every row has a real value),
    // so no not-null/not-empty filter is needed on the DISTINCT scan itself.
    let notNullFilter;
    if (
      fieldDef.required &&
      (fieldDef.kind === "number" || fieldDef.kind === "date" || fieldDef.kind === "range")
    ) {
      notNullFilter = undefined;
    } else if (fieldDef.required) {
      notNullFilter = { not: "" };
    } else {
      notNullFilter = { not: null };
    }
    // Same status/column key-collision risk as /filter-fields' presence
    // check above (querying /filter-values/status?status=Lead would spread
    // `status: 'Lead'` then `status: {not: ''}`, silently dropping one) —
    // AND-combine instead of a flat spread so both always apply.
    const columnPredicate =
      valueSearch && fieldDef.kind === "text"
        ? { [fieldDef.column]: { contains: valueSearch } }
        : notNullFilter
          ? { [fieldDef.column]: notNullFilter }
          : {};
    const rows = await prisma.contact.findMany({
      where: {
        tenantId,
        deletedAt: null,
        AND: [
          scopeWhere,
          ...(Object.keys(assignedToScope).length ? [assignedToScope] : []),
          columnPredicate,
        ],
      },
      select: { [fieldDef.column]: true },
      distinct: [fieldDef.column],
      orderBy: { [fieldDef.column]: "asc" },
      take: 200,
    });
    // date-kind values are DateTime objects — normalize to a "YYYY-MM-DD"
    // day label both for the checkbox list's display AND as the `value`
    // sent back in ?filters=, since buildFilterClause's dayRange() parses
    // that same string into a [start, end) range. Time-of-day is dropped
    // deliberately — the panel filters by "occurred on this day", matching
    // how a human reads a date column in a table, not exact timestamps.
    if (fieldDef.kind === "date") {
      const zone = isGenericCrmRequest(req) && ["createdAt", "updatedAt"].includes(fieldDef.column)
        ? await getContactTimestampTimezone(tenantId)
        : "UTC";
      const days = [
        ...new Set(
          rows
            .map((r) => r[fieldDef.column])
            .filter((v) => v !== null)
            .map((v) => formatInTenantTZ(v, zone, "yyyy-MM-dd")),
        ),
      ].sort();
      return res.json({ values: days.map((d) => ({ value: d, label: d })) });
    }
    const values = rows
      .map((r) => r[fieldDef.column])
      .filter((v) => v !== null && v !== "")
      .map((v) => ({ value: String(v), label: String(v) }));
    res.json({ values });
  } catch (_err) {
    res.status(500).json({ error: "Failed to fetch filter values" });
  }
});

// Generic CRM tag catalog. Contact ↔ tag membership continues to use the
router.delete(
  "/tags",
  (req, res, next) => {
    if (!isGenericCrmRequest(req)) return next();
    return requirePermission("leads", "update")(req, res, next);
  },
  async (req, res) => {
// existing Contact.tagsJson field; the tenant setting stores shared names and
// colors so every contact renders the same tag color after a reload.
  try {
    const tenantId = req.user.tenantId;
    const tag = normalizeContactTagValue(req.body?.tag);
    if (!tag) {
      return res
        .status(400)
        .json({ error: "Tag is required", code: "TAG_REQUIRED" });
    }
    if (CONTACT_TAG_CONTROL_RE.test(tag)) {
      return res.status(400).json({
        error: "Tag contains invalid control characters",
        code: "INVALID_TAG",
      });
    }
    if (tag.length > CONTACT_TAG_MAX_LENGTH) {
      return res.status(400).json({
        error: `Each tag must be ${CONTACT_TAG_MAX_LENGTH} characters or less`,
        code: "TAG_TOO_LONG",
      });
    }
    const statusScope =
      typeof req.body?.status === "string" && req.body.status.trim()
        ? req.body.status.trim()
        : "Lead";
    // Generic CRM's Leads page is intentionally an all-contact-status view
    // (New/Contacted/Interested/etc.) even though its compatibility request
    // still says status=Lead. Deleting a tag from that page must therefore
    // remove it from every Generic lead row, not only legacy status="Lead"
    // records; otherwise a detail-page reload brings the tag back.
    const statusWhere =
      isGenericCrmRequest(req) && statusScope === "Lead"
        ? {}
        : { status: statusScope };
    const tagKey = tag.toLowerCase();
    const rows = await prisma.contact.findMany({
      where: {
        tenantId,
        ...(!isGenericCrmRequest(req) ? { deletedAt: null } : {}),
        ...statusWhere,
        tagsJson: { not: null },
      },
      select: { id: true, tagsJson: true },
    });
    let updatedContacts = 0;
    for (const row of rows) {
      const currentTags = parseContactTags(row.tagsJson);
      const nextTags = currentTags.filter(
        (current) => current.toLowerCase() !== tagKey,
      );
      if (nextTags.length === currentTags.length) continue;
      await prisma.contact.update({
        where: { id: row.id },
        data: {
          tagsJson: nextTags.length > 0 ? JSON.stringify(nextTags) : null,
        },
      });
      updatedContacts += 1;
    }
    // Only Generic CRM owns the shared tag catalog. Wellness and Travel keep
    // their existing contact-tag behavior and must not read or mutate this
    // Generic tenant setting.
    const tenant = await prisma.tenant.findUnique({
      where: { id: tenantId },
      select: { vertical: true },
    });
    if (tenant?.vertical === "generic") {
      const catalog = await readContactTagCatalog(tenantId);
      const nextCatalog = catalog.filter(
        (catalogTag) => catalogTag.name.toLowerCase() !== tagKey,
      );
      if (nextCatalog.length !== catalog.length) {
        await writeContactTagCatalog(tenantId, nextCatalog);
      }
    }
    return res.json({ deletedTag: tag, status: statusScope, updatedContacts });
  } catch (_err) {
    return res.status(500).json({ error: "Failed to delete tag" });
  }
  },
);

// Generic CRM tag catalog. Contact/tag membership continues to use the
// existing Contact.tagsJson field; the tenant setting stores shared names and
// colors so every contact renders the same tag color after a reload.
router.get('/tags', async (req, res) => {
  try {
    if (!await requireGenericContactTags(req, res)) return;
    const catalog = await readContactTagCatalog(req.user.tenantId);
    res.json({ tags: catalog.sort((a, b) => a.name.localeCompare(b.name)) });
  } catch (_err) {
    res.status(500).json({ error: 'Failed to fetch contact tags' });
  }
});

router.post('/tags', async (req, res) => {
  try {
    if (!await requireGenericContactTags(req, res)) return;
    const name = normalizeContactTagValue(req.body?.name);
    const color = normalizeContactTagColor(req.body?.color) || defaultContactTagColor(name);
    if (!name) return res.status(400).json({ error: 'Tag name is required', code: 'TAG_NAME_REQUIRED' });
    if (CONTACT_TAG_CONTROL_RE.test(name)) return res.status(400).json({ error: 'Tag contains invalid control characters', code: 'INVALID_TAG' });
    if (name.length > CONTACT_TAG_MAX_LENGTH) return res.status(400).json({ error: `Each tag must be ${CONTACT_TAG_MAX_LENGTH} characters or less`, code: 'TAG_TOO_LONG' });
    const catalog = await readContactTagCatalog(req.user.tenantId);
    const existing = catalog.find((tag) => tag.name.toLowerCase() === name.toLowerCase());
    if (existing) return res.json(existing);
    const created = { name, color };
    await writeContactTagCatalog(req.user.tenantId, [...catalog, created]);
    res.status(201).json(created);
  } catch (_err) {
    res.status(500).json({ error: 'Failed to create contact tag' });
  }
});

router.patch('/tags/:tagName', async (req, res) => {
  try {
    if (!await requireGenericContactTags(req, res)) return;
    const name = normalizeContactTagValue(req.params.tagName);
    const color = normalizeContactTagColor(req.body?.color);
    if (!name || !color) return res.status(400).json({ error: 'A valid tag name and color are required', code: 'INVALID_TAG_COLOR' });
    const catalog = await readContactTagCatalog(req.user.tenantId);
    const index = catalog.findIndex((tag) => tag.name.toLowerCase() === name.toLowerCase());
    const updated = index >= 0 ? { ...catalog[index], color } : { name, color };
    const next = index >= 0 ? catalog.map((tag, itemIndex) => itemIndex === index ? updated : tag) : [...catalog, updated];
    await writeContactTagCatalog(req.user.tenantId, next);
    res.json(updated);
  } catch (_err) {
    res.status(500).json({ error: 'Failed to update contact tag' });
  }
});

// Generic CRM lifecycle history. AuditLog is the tenant-scoped source of
// truth for who changed a contact and when; this projection exposes only
// lifecycle/status transitions for the contact profile timeline.
function parseGenericLifecycleActivity(activity) {
  const description = String(activity?.description || "");
  const match = /^Updated from (.+?) to (.+?)\. Reason: ([\s\S]+)$/.exec(description);
  if (!match) return null;
  return {
    id: activity.id,
    userId: activity.userId ?? null,
    changedAt: activity.createdAt,
    from: match[1].trim(),
    to: match[2].trim(),
    reason: match[3].trim(),
  };
}

function sameLifecycleValue(left, right) {
  return String(left || "").trim().toLowerCase() === String(right || "").trim().toLowerCase();
}

router.get('/:id/lifecycle-history', async (req, res) => {
  try {
    const contactId = Number(req.params.id);
    if (!Number.isInteger(contactId) || contactId < 1) {
      return res.status(400).json({ error: 'Invalid contact ID', code: 'INVALID_ID' });
    }
    const contact = await prisma.contact.findFirst({
      where: { id: contactId, tenantId: req.user.tenantId },
      select: { id: true, assignedToId: true },
    });
    if (!contact || !(await canAccessLead(req, contact))) {
      return res.status(404).json({ error: 'Contact not found' });
    }

    let stageLabels = new Map();
    try {
      const raw = await getSetting(req.user.tenantId, KEYS.GENERIC_CONTACT_LIFECYCLE_STAGES, { coerce: String });
      const stages = typeof raw === 'string' ? JSON.parse(raw) : raw;
      stageLabels = new Map((Array.isArray(stages) ? stages : [])
        .flatMap((stage) => Array.isArray(stage?.options) ? stage.options : [])
        .map((option) => [String(option.id || ''), String(option.label || '')]));
    } catch (_error) {
      stageLabels = new Map();
    }

    const rows = await prisma.auditLog.findMany({
      where: {
        tenantId: req.user.tenantId,
        entity: 'Contact',
        entityId: contactId,
        action: 'UPDATE',
      },
      select: {
        id: true,
        details: true,
        createdAt: true,
        userId: true,
        user: { select: { id: true, name: true, email: true } },
      },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: 200,
    });
    // Generic CRM historically wrote the operator-authored negative reason
    // to the atomic status Activity as well as the audit payload. Use that
    // tenant-scoped Activity as a fallback for older/incomplete audit rows so
    // Lifecycle History never drops a reason the user already supplied.
    const activityReasons = isGenericCrmRequest(req)
      ? (await prisma.activity.findMany({
          where: {
            tenantId: req.user.tenantId,
            contactId,
            type: 'Lead Status updated',
          },
          select: { id: true, userId: true, description: true, createdAt: true },
          orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
          take: 200,
        })).map(parseGenericLifecycleActivity).filter(Boolean)
      : [];
    const usedActivityReasonIds = new Set();

    const history = rows.flatMap((row) => {
      let details;
      try {
        details = JSON.parse(row.details || '{}');
      } catch (_error) {
        return [];
      }
      const changes = details?.changedFields || {};
      const statusChange = changes.status;
      const stageChange = changes.lifecycleStageKey;
      if (!statusChange && !stageChange) return [];
      const fromStageKey = stageChange?.from == null ? null : String(stageChange.from);
      const toStageKey = stageChange?.to == null ? null : String(stageChange.to);
      const fromStage = details?.lifecycleTransition?.fromStage
        || (fromStageKey ? stageLabels.get(fromStageKey) : null)
        || statusChange?.from
        || '(not set)';
      const toStage = details?.lifecycleTransition?.toStage
        || (toStageKey ? stageLabels.get(toStageKey) : null)
        || statusChange?.to
        || '(not set)';
      const fromStatus = statusChange?.from ?? details?.lifecycleTransition?.fromStatus ?? null;
      const toStatus = statusChange?.to ?? details?.lifecycleTransition?.toStatus ?? null;
      let reason = details?.lifecycleTransition?.reason || null;
      if (!reason && isGenericCrmRequest(req)) {
        const auditTime = new Date(row.createdAt).getTime();
        const fallback = activityReasons.find((activity) => {
          if (usedActivityReasonIds.has(activity.id) || activity.userId !== (row.userId ?? null)) return false;
          const activityTime = new Date(activity.changedAt).getTime();
          if (!Number.isFinite(auditTime) || !Number.isFinite(activityTime) || Math.abs(auditTime - activityTime) > 60_000) return false;
          return (
            sameLifecycleValue(activity.from, fromStatus || fromStage)
            && sameLifecycleValue(activity.to, toStatus || toStage)
          );
        });
        if (fallback?.reason) {
          usedActivityReasonIds.add(fallback.id);
          reason = fallback.reason;
        }
      }
      return [{
        id: row.id,
        changedAt: row.createdAt,
        changedBy: row.user
          ? { id: row.user.id, name: row.user.name, email: row.user.email }
          : { id: row.userId, name: row.userId ? `User #${row.userId}` : 'System', email: null },
        from: {
          stageKey: fromStageKey,
          stage: fromStage,
          status: fromStatus,
        },
        to: {
          stageKey: toStageKey,
          stage: toStage,
          status: toStatus,
        },
        reason,
      }];
    });
    return res.json({ data: history, total: history.length });
  } catch (_error) {
    return res.status(500).json({ error: 'Failed to fetch lifecycle history' });
  }
});

router.get("/:id", async (req, res) => {
  try {
    const id = parseInt(req.params.id);
    if (isNaN(id)) return res.status(400).json({ error: "Invalid contact ID" });
    const includeDeleted = req.query.includeDeleted === "true";
    const contact = await prisma.contact.findFirst({
      where: { id, tenantId: req.user.tenantId },
      include: {
        activities: { orderBy: { createdAt: "desc" } },
        tasks: true,
        deals: true,
        assignedTo: { select: { id: true, name: true, email: true } },
        ...(isGenericCrmRequest(req) ? {
          webFormSubmissions: {
            select: {
              id: true,
              payloadJson: true,
              submittedAt: true,
              webForm: { select: { id: true, name: true } },
            },
            orderBy: { submittedAt: "desc" },
            take: 1,
          },
        } : {}),
        // CSV imports persist attribution as Touchpoints (the Leads list also
        // reads this latest row). Return the same projection to the detail
        // drawer so imported UTM/ad fields are not lost on navigation.
        ...(isGenericCrmRequest(req) ? {
          touchpoints: {
            select: {
              id: true,
              source: true,
              medium: true,
              utmCampaign: true,
              utmTerm: true,
              utmContent: true,
              url: true,
              landingPage: true,
              timestamp: true,
            },
            orderBy: { timestamp: "desc" },
            take: 1,
          },
        } : {}),
      },
    });
    if (!contact) return res.status(404).json({ error: "Contact not found" });
    if (!(await canAccessLead(req, contact)))
      return res.status(404).json({ error: "Contact not found" });
    // #167: 404 soft-deleted rows unless caller opts in.
    if (contact.deletedAt && !includeDeleted)
      return res.status(404).json({ error: "Contact not found" });
    // #464: strip read-restricted fields per the caller's role.
    const filtered = await filterReadFields(
      contact,
      req.user.role,
      "Contact",
      req.user.tenantId,
    );
    // PRD Gap §1.1e — surface computed walletBalance from the linked Patient's
    // Wallet (if any). Best-effort; falls back to null on any error.
    const withWallet = await attachComputedWalletBalance(
      filtered,
      req.user.tenantId,
    );
    let tenantVertical = "";
    try {
      tenantVertical = (await prisma.tenant.findUnique({
        where: { id: req.user.tenantId },
        select: { vertical: true },
      }))?.vertical || "";
    } catch (_e) { /* vertical enrichment remains fail-soft */ }
    const withAppointments = await attachWellnessAppointments(
      withWallet,
      req.user.tenantId,
      tenantVertical,
    );
    // Travel-only: merge the contact's bookings (Itineraries) + invoices into
    // the activity timeline so booking-only customers aren't shown empty.
    const withTimeline = await attachTravelRelationshipTimeline(
      withAppointments,
      req.user.tenantId,
      tenantVertical,
    );
    // Generic-vertical-only: attach { fieldKey: value } from this tenant's
    // Lead custom field definitions/values (no-op elsewhere — see helper).
    const withCustomFields = await attachLeadCustomFields(
      withTimeline,
      req.user.tenantId,
    );
    res.json(serializeContactTags(withCustomFields, isGenericCrmRequest(req)));
  } catch (_err) {
    res.status(500).json({ error: "Failed to fetch contact" });
  }
});

router.post("/", requireContactOrLeadWrite, async (req, res) => {
  try {
    // #464: strip write-restricted fields BEFORE validation so a USER who has
    // canWrite=false on Contact.email can't push a value through. Validation
    // then runs on the filtered body — if email was stripped, the !isUpdate
    // path will surface EMAIL_REQUIRED instead of silently storing the
    // forbidden value.
    req.body = await filterWriteFields(
      req.body,
      req.user.role,
      "Contact",
      req.user.tenantId,
    );
    // PRD Gap §1.1e — strip walletBalance from writes (read-only computed surface).
    req.body = stripWalletBalanceWrite(req.body);
    // Creator/updater are server-owned audit fields. Never accept actor ids or
    // nested relation shapes from a form, import client, or forged request.
    delete req.body.createdBy;
    delete req.body.createdById;
    delete req.body.updatedBy;
    delete req.body.updatedById;
    // Generic-vertical-only Lead custom fields (Settings > Lead Fields) —
    // customFields is NOT a real Contact column, so it must never reach
    // prisma.contact.create's spread below. Captured here, written to
    // LeadCustomFieldValue AFTER the contact create succeeds (see below).
    const customFields = req.body.customFields;
    delete req.body.customFields;
    const tagsInput = Object.prototype.hasOwnProperty.call(req.body, "tags")
      ? req.body.tags
      : undefined;
    delete req.body.tags;
    delete req.body.tagsJson;
    const tagsResult = normalizeContactTagsInput(tagsInput);
    if (tagsResult.error)
      return res.status(tagsResult.error.status).json(tagsResult.error);
    const skipInitialAssignee = req.body.skipInitialAssignee === true;
    delete req.body.skipInitialAssignee;
    // #600 / #557 follow-up: the Leads form sends wellness-only optional fields
    // as empty strings even in the generic vertical. Prisma Int? / DateTime? /
    // String? columns reject "" where they expect null / a valid shape, so
    // normalize empty strings to null before validation. This keeps the route
    // resilient to any frontend/client that sends "" for optional fields.
    for (const key of [
      "preferredLocationId",
      "preferredPractitionerId",
      "birthDate",
      "anniversary",
      "treatmentOfInterest",
      "gst",
      "stateCode",
      "billingStateCode",
      "callifiedCampaignId",
      "facebookUrl",
      "githubUrl",
      "twitterUrl",
    ]) {
      if (req.body[key] === "") req.body[key] = null;
    }
    // #160 #166: validate before hitting Prisma so bad inputs return 400 with a
    // clear code instead of a 500 from the DB layer.
    let requireEmail = !isGenericCrmRequest(req);
    if (!requireEmail && !String(req.body.email ?? "").trim()) {
      const config = JSON.parse(await getSetting(req.user.tenantId, KEYS.GENERIC_FIELD_CONFIG, {
        coerce: String,
        fallback: "{}",
      }));
      const emailRule = config?.fieldOverrides?.email;
      // Personal Create Lead preferences cannot relax a tenant requirement.
      // Without an explicit tenant rule, preserve Generic's optional-email API.
      requireEmail = (emailRule?.required ?? emailRule?.isRequired) === true;
    }
    const inputErr = validateContactInput(req.body, {
      isUpdate: false,
      requireEmail,
      allowedStatuses: await allowedContactStatuses(req, req.body.status),
    });
    if (inputErr) return res.status(inputErr.status).json(inputErr);
    // #337: persist the trimmed name so we don't leak the user's accidental
    // leading/trailing whitespace into search indexes, exports, etc. The
    // validator already verified there's at least one non-whitespace char.
    const normalised = {
      ...req.body,
      name:
        typeof req.body.name === "string"
          ? req.body.name.trim()
          : req.body.name,
    };
    coerceValidatedContactIds(normalised);
    if (isGenericCrmRequest(req) && normalised.status) {
      normalised.status = normalizeGenericPersistedStatus(normalised.status);
    }
    if (isGenericCrmRequest(req) && normalised.phone) {
      normalised.phone = normalizeGenericCrmPhone(normalised.phone);
    }
    if (tagsResult.hasValue) {
      normalised.tagsJson = tagsResult.tags.length
        ? JSON.stringify(tagsResult.tags)
        : null;
    }
    // PRD Gap §1.1a/§1.1d — date fields come in as ISO strings; Prisma
    // rejects strings on DateTime columns with PrismaClientValidationError.
    // Coerce to Date objects after validation.
    if (
      typeof normalised.anniversary === "string" &&
      normalised.anniversary !== ""
    ) {
      normalised.anniversary = new Date(normalised.anniversary);
    }
    if (
      typeof normalised.birthDate === "string" &&
      normalised.birthDate !== ""
    ) {
      normalised.birthDate = new Date(normalised.birthDate);
    }
    // Generic CRM Callified leads stay unassigned until the call produces a real status.
    // Explicit assignedToId still wins, and non-generic contact creation keeps the existing creator default.
    const isGenericLeadAwaitingCall =
      (req.user.vertical || "generic") === "generic" &&
      normalised.status === "Lead" &&
      (!normalised.callifiedLeadStatus ||
        normalised.callifiedLeadStatus === "yet_to_call");
    const shouldSkipInitialAssignee =
      isGenericLeadAwaitingCall ||
      (skipInitialAssignee && normalised.status === "Lead");
    if (normalised.assignedToId == null && !shouldSkipInitialAssignee) {
      normalised.assignedToId = req.user.userId;
    }
    if (isGenericCrmRequest(req)) {
      normalised.createdById = req.user.userId;
      normalised.updatedById = req.user.userId;
    }

    // Auto-assign new Leads to a matching Callified campaign based on the
    // tenant's rule configuration when no campaign was supplied explicitly.
    // Rules are evaluated in order; the first matching column+value wins.
    // Covers manual create, import, extension capture, and webhooks.
    if (
      normalised.status === "Lead" &&
      normalised.callifiedCampaignId == null
    ) {
      try {
        const matchedCampaignId = await evaluateAutoCampaignRules(
          req.user.tenantId,
          normalised,
          customFields,
        );
        if (matchedCampaignId) {
          normalised.callifiedCampaignId = matchedCampaignId;
        }
      } catch (e) {
        console.error(
          "[contacts] auto-campaign rule evaluation failed:",
          e.message,
        );
      }
    }

    // PRD §4.5 — Phase 2 dedup preflight. Before letting Prisma's
    // @@unique([email, tenantId]) throw a P2002, run the richer
    // findDuplicateContactFull helper so the route can surface a
    // friendly 409 DUPLICATE_CONTACT with `{ existingContactId,
    // matchedBy, contact: {...projection} }` — frontend renders this
    // as the "merge or keep both" pop-up (same shape as the RFU
    // passport-collision modal). Phone match is fuzzy (normalised),
    // so this catches "+91 98765 43210" vs "919876543210" duplicates
    // that the bare email-only unique constraint misses entirely.
    //
    // Bypass with ?force=true for the rare legitimate "yes, I know
    // there's a similar contact, create anyway" case (CSV bulk import
    // already has its own merge flow). The P2002 catch in the outer
    // try block stays as defense-in-depth against the race window
    // between preflight and create.
    const force = req.query.force === "true" || req.query.force === "1";
    if (!force) {
      try {
        const dup = await findDuplicateContactFull({
          email: normalised.email || null,
          phone: normalised.phone || null,
          tenantId: req.user.tenantId,
        });
        if (dup) {
          const c = dup.contact;
          const genericDuplicateEmail =
            (req.user.vertical || "generic") === "generic" &&
            dup.matchedBy === "email";
          if (!force || genericDuplicateEmail) {
            return res.status(409).json({
              error:
                "A contact with this email or phone already exists in your CRM",
              code: "DUPLICATE_CONTACT",
              matchedBy: dup.matchedBy,
              existingContactId: c.id,
              contact: {
                id: c.id,
                name: c.name,
                email: c.email,
                phone: normalizePhoneForRequest(req, c.phone),
                company: c.company,
                status: c.status,
                subBrand: c.subBrand,
              },
            });
          }
        }
      } catch (e) {
        // Helper failure is non-fatal — log + fall through to the
        // normal create path so a transient dedup outage doesn't block
        // contact creation. P2002 still catches genuine email collisions.
        console.error("[contacts] dedup preflight error:", e.message);
      }
    }

    let contact = null;
    if (normalised.email) {
      const deletedContact = await prisma.contact.findFirst({
        where: {
          email: normalised.email,
          tenantId: req.user.tenantId,
          deletedAt: { not: null },
        },
      });
      if (deletedContact?.deletedAt && !(await isGenericLeadTenant(req))) {
        // A previous soft-delete row is only a legacy tombstone. Permanently
        // remove it before creating the new contact so the email can be
        // registered as a fresh account and no old portal/lead details leak
        // into the new record.
        await hardDeleteContact(prisma, deletedContact.id);
      }
    }
    if (!contact) {
      contact = await prisma.contact.create({
        data: { ...normalised, tenantId: req.user.tenantId },
      });
    }
    // Generic-vertical-only Lead custom fields — best-effort, after the
    // primary create already succeeded (see writeLeadCustomFieldValues).
    await writeLeadCustomFieldValues(
      contact.id,
      req.user.tenantId,
      customFields,
    );

    try {
      const { emitEvent } = require("../lib/eventBus");
      const customFieldsForWorkflow = await getLeadCustomFieldValues(
        contact.id,
        req.user.tenantId,
      );
      await emitEvent(
        "contact.created",
        workflowContactPayload(
          { ...contact, customFields: customFieldsForWorkflow },
          req.user.userId,
            [],
            null,
            isGenericCrmRequest(req),
        ),
        req.user.tenantId,
        req.io,
      );
    } catch (eventError) {
      // Contact creation must remain successful when an optional downstream
      // integration is unavailable, but campaign enrollment failures must not
      // disappear. Operators need the concrete Prisma/provider error to fix
      // the trigger path instead of seeing an unexplained missing message.
      console.error("[contacts] contact.created event failed:", eventError.message);
    }
    // [GP-CRM integration] Fire lead.new to registered webhooks (e.g. GlobusPhone)
    // when a Lead contact is created. Carries the id/name/phone/email shape the
    // partner expects (the emitEvent above uses a workflow-rule payload keyed on
    // contactId). Fire-and-forget — a webhook failure must never block the 201.
    if (contact.status === "Lead") {
      try {
        const { deliverWebhooks } = require("../lib/webhookDelivery");
        await deliverWebhooks(
          "lead.new",
          {
            id: contact.id,
            name: contact.name,
            phone: isGenericCrmRequest(req)
              ? normalizeGenericWebhookPhone(contact.phone)
              : normalizePhoneForRequest(req, contact.phone),
            email: contact.email,
            status: contact.status,
            assignedToId: contact.assignedToId,
            tenantId: req.user.tenantId,
          },
          req.user.tenantId,
        );
      } catch (_e) {
        /* webhook delivery is fire-and-forget */
      }
      await notifyAdminsOfNewLead({
        tenantId: req.user.tenantId,
        contact,
        io: req.io,
      });
    }
    // #179: audit row for the new contact. A legacy tombstone, if present,
    // was permanently removed above and is intentionally not restored.
    await writeAudit(
      "Contact",
      "CREATE",
      contact.id,
      req.user.userId,
      req.user.tenantId,
      { name: contact.name, email: contact.email },
    );

    // Auto-dial newly-created Leads that have a Callified campaign + phone,
    // but only when the tenant has enabled auto-dial for new leads.
    // Fire-and-forget: never block the create response on an outbound call.
    if (
      contact.status === "Lead" &&
      contact.callifiedCampaignId &&
      contact.phone
    ) {
      try {
        const autoDialEnabled = await getSetting(
          contact.tenantId,
          KEYS.CALLIFIED_AUTO_DIAL_NEW_LEADS_ENABLED,
          {
            coerce: (v) => String(v).toLowerCase() !== "false",
          },
        );
        if (autoDialEnabled) {
          const { enqueue } = require("../lib/callifiedAutoDialQueue");
          enqueue({
            tenantId: contact.tenantId,
            contactId: contact.id,
            campaignId: contact.callifiedCampaignId,
            userId: req.user.userId,
          });
        }
      } catch (_e) {
        console.error("[contacts] auto-dial enqueue failed:", _e && _e.message);
      }
    }

    res.status(201).json(serializeContactTags(contact, isGenericCrmRequest(req)));
  } catch (err) {
    // #178: duplicate email should be 409 Conflict, not 500.
    // #165: validation-class Prisma errors (string-too-long, FK miss, …) are
    //       4xx, not 5xx. Only genuine surprises fall through to 500.
    const mapped = httpFromPrismaError(err);
    if (mapped) return res.status(mapped.status).json(mapped);
    console.error("[contacts] create error:", err && err.message);
    res.status(500).json({ error: "Failed to create contact" });
  }
});

// Bulk assign agent to multiple contacts (must be before /:id routes).
// The shared endpoint accepts the Contacts or Leads update grant.
router.put(
  "/bulk-assign",
  requireAnyPermission([
    { module: "contacts", action: "update" },
    { module: "leads", action: "update" },
  ]),
  async (req, res) => {
  try {
    const viewAllLeads = await canViewAllLeads(req);
    const { contactIds, assignedToId } = req.body;
    if (!Array.isArray(contactIds) || contactIds.length === 0) {
      return res.status(400).json({ error: "No contact IDs provided" });
    }
    const ids = contactIds.map((id) => parseInt(id)).filter(Number.isFinite);
    const nextAssignedToId = assignedToId ? parseInt(assignedToId) : null;
    const rows = await prisma.contact.findMany({
      where: { id: { in: ids }, tenantId: req.user.tenantId },
      select: { id: true, name: true, subBrand: true, assignedToId: true },
    });

    const visibilitySkippedRows = viewAllLeads
      ? []
      : rows.filter((row) => Number(row.assignedToId) !== Number(req.user.userId));
    let assignableRows = viewAllLeads
      ? rows
      : rows.filter((row) => Number(row.assignedToId) === Number(req.user.userId));
    let skippedRows = visibilitySkippedRows;
    if (nextAssignedToId) {
      const {
        getSubBrandAccessSet,
        canAccessSubBrand,
      } = require("../middleware/travelGuards");
      const allowed = await getSubBrandAccessSet(nextAssignedToId);
      const subBrandSkippedRows = assignableRows.filter(
        (r) => r.subBrand && !canAccessSubBrand(allowed, r.subBrand),
      );
      skippedRows = [...skippedRows, ...subBrandSkippedRows];
      assignableRows = assignableRows.filter(
        (r) => !r.subBrand || canAccessSubBrand(allowed, r.subBrand),
      );
    }

    const assignableIds = assignableRows.map((r) => r.id);
    if (assignableIds.length > 0) {
      await prisma.contact.updateMany({
        where: { id: { in: assignableIds }, tenantId: req.user.tenantId },
        data: {
          assignedToId: nextAssignedToId,
          ...((req.user?.vertical || "generic") === "generic" ? { updatedById: req.user.userId } : {}),
        },
      });
    }

    if (nextAssignedToId) {
      const actorName = req.user?.name || req.user?.email || "Admin";
      const changed = assignableRows.filter((row) => nextAssignedToId !== row.assignedToId);
      const grouped = isGenericCrmRequest(req) && changed.length > 1;
      await require('../lib/boundedWork').mapBounded(grouped ? [null] : changed, 4, async (row) => {
        try {
          await notify({
            userId: nextAssignedToId,
            tenantId: req.user.tenantId,
            title: grouped ? `${changed.length} leads assigned` : "New lead assigned",
            message: grouped
              ? `${actorName} assigned ${changed.length} leads to you.`
              : `${actorName} has assigned lead "${row.name || "#" + row.id}" to you. Please look into it.`,
            type: "info",
            category: "lead",
            entityType: "lead",
            entityId: row?.id,
            link: grouped ? "/leads" : (req.user?.vertical === "travel" ? "/travel/leads/" : "/contacts/") + row.id,
            io: req.io,
          });
        } catch (notifyErr) {
          console.error(
            "[contacts] bulk lead assignment notify failed:",
            notifyErr && notifyErr.message,
          );
        }
      });
    }

    res.json({
      updated: assignableIds.length,
      skipped: skippedRows.length,
      assignedToId: assignedToId || null,
      skippedDetails: skippedRows.map((r) => ({
        id: r.id,
        name: r.name,
        subBrand: r.subBrand,
        reason: visibilitySkippedRows.includes(r)
          ? "LEAD_VISIBILITY_DENIED"
          : "ASSIGNEE_SUB_BRAND_ACCESS_MISMATCH",
      })),
    });
  } catch (_err) {
    res.status(500).json({ error: "Failed to bulk assign agent" });
  }
});

router.put(
  "/bulk-assign-campaign",
  requirePermission("leads", "update"),
  async (req, res) => {
  try {
    const viewAllLeads = await canViewAllLeads(req);
    const { contactIds, callifiedCampaignId } = req.body;
    if (!Array.isArray(contactIds) || contactIds.length === 0) {
      return res.status(400).json({ error: "No contact IDs provided" });
    }
    const ids = contactIds.map((id) => parseInt(id)).filter(Number.isFinite);
    const nextCampaignId = callifiedCampaignId
      ? parseInt(callifiedCampaignId)
      : null;

    if (
      nextCampaignId !== null &&
      (!Number.isInteger(nextCampaignId) || nextCampaignId <= 0)
    ) {
      return res
        .status(400)
        .json({ error: "Invalid campaign ID", code: "INVALID_CAMPAIGN_ID" });
    }

    const { count } = await prisma.contact.updateMany({
      where: {
        id: { in: ids },
        tenantId: req.user.tenantId,
        ...(!viewAllLeads ? { assignedToId: req.user.userId } : {}),
      },
      data: { callifiedCampaignId: nextCampaignId },
    });

    res.json({ updated: count });
  } catch (_err) {
    res.status(500).json({ error: "Failed to bulk assign campaign" });
  }
});

// Generic CRM only: append saved tags to multiple leads without replacing
// any tag already stored on an individual lead. Keep this literal route
// before /:id so Express never treats "bulk-add-tags" as a contact id.
router.put(
  "/bulk-add-tags",
  requirePermission("leads", "update"),
  async (req, res) => {
    try {
      if (!(await requireGenericContactTags(req, res))) return;

      const { contactIds } = req.body;
      if (!Array.isArray(contactIds) || contactIds.length === 0) {
        return res.status(400).json({
          error: "No valid contact IDs provided",
          code: "INVALID_CONTACT_IDS",
        });
      }
      const ids = [
        ...new Set(contactIds.map((id) => parseInt(id)).filter(Number.isFinite)),
      ];
      if (ids.length === 0) {
        return res.status(400).json({
          error: "No valid contact IDs provided",
          code: "INVALID_CONTACT_IDS",
        });
      }

      const tagsResult = normalizeContactTagsInput(req.body.tags);
      if (tagsResult.error) {
        return res.status(tagsResult.error.status).json(tagsResult.error);
      }
      if (!tagsResult.hasValue || tagsResult.tags.length === 0) {
        return res.status(400).json({
          error: "At least one tag is required",
          code: "TAGS_REQUIRED",
        });
      }

      const viewAllLeads = await canViewAllLeads(req);
      const rows = await prisma.contact.findMany({
        where: {
          id: { in: ids },
          tenantId: req.user.tenantId,
          ...(!viewAllLeads ? { assignedToId: req.user.userId } : {}),
        },
        select: { id: true, tagsJson: true },
      });

      const updates = rows.map((row) => {
        const currentTags = parseContactTags(row.tagsJson);
        const seen = new Set(currentTags.map((tag) => tag.toLowerCase()));
        const appended = tagsResult.tags.filter((tag) => {
          const key = tag.toLowerCase();
          if (seen.has(key)) return false;
          seen.add(key);
          return true;
        });
        return { row, nextTags: [...currentTags, ...appended], changed: appended.length > 0 };
      });

      if (updates.some(({ nextTags }) => nextTags.length > CONTACT_TAG_LIMIT)) {
        return res.status(400).json({
          error: `A contact can have at most ${CONTACT_TAG_LIMIT} tags`,
          code: "TOO_MANY_TAGS",
        });
      }

      const changed = updates.filter((update) => update.changed);
      await require("../lib/boundedWork").mapBounded(changed, 4, ({ row, nextTags }) =>
        prisma.contact.update({
          where: { id: row.id },
          data: {
            tagsJson: JSON.stringify(nextTags),
            updatedById: req.user.userId,
          },
        }),
      );

      return res.json({ updated: changed.length, unchanged: updates.length - changed.length });
    } catch (_err) {
      return res.status(500).json({
        error: "Failed to add tags to leads",
        code: "BULK_ADD_TAGS_FAILED",
      });
    }
  },
);

// Bulk delete multiple contacts (must stay before /:id routes).
router.delete(
  "/bulk-delete",
  requireAnyPermission([
    { module: "contacts", action: "delete" },
    { module: "leads", action: "delete" },
  ]),
  async (req, res) => {
  try {
    const genericLeadTenant = await isGenericLeadTenant(req);
    const viewAllLeads = await canViewAllLeads(req);
    const { contactIds } = req.body;
    if (!Array.isArray(contactIds) || contactIds.length === 0) {
      return res.status(400).json({ error: "No contact IDs provided" });
    }

    const ids = [
      ...new Set(contactIds.map((id) => parseInt(id)).filter(Number.isFinite)),
    ];
    if (ids.length === 0) {
      return res.status(400).json({
        error: "No valid contact IDs provided",
        code: "INVALID_CONTACT_IDS",
      });
    }

    const contacts = await prisma.contact.findMany({
      where: {
        id: { in: ids },
        tenantId: req.user.tenantId,
        ...(genericLeadTenant ? { deletedAt: null } : {}),
        ...(!viewAllLeads ? { assignedToId: req.user.userId } : {}),
      },
      // Keep a small immutable snapshot in the audit row. The Contact is
      // about to be permanently removed, so the viewer cannot resolve its
      // name/email after the delete from the live Contacts endpoint.
      select: { id: true, name: true, email: true, company: true, status: true, assignedToId: true },
    });
    const targetContactIds = contacts.map(({ id }) => id);
    for (const contact of contacts) {
      await writeAudit(
        "Contact",
        genericLeadTenant ? "SOFT_DELETE" : "HARD_DELETE",
        contact.id,
        req.user.userId,
        req.user.tenantId,
        {
          contactId: contact.id,
          name: contact.name,
          email: contact.email,
          company: contact.company,
          status: contact.status,
          assignedToId: contact.assignedToId,
          bulk: true,
        },
      );
      require("../lib/eventBus").safeEmitEvent("account.deleted", {
        contactId: contact.id,
        recipientEmail: contact.email,
        recipientName: contact.name,
        subBrand: contact.subBrand || null,
      }, req.user.tenantId, "Admin bulk contact deletion");
    }
    const count = genericLeadTenant
      ? (await prisma.contact.updateMany({
        where: { id: { in: targetContactIds }, tenantId: req.user.tenantId, deletedAt: null },
        data: { deletedAt: new Date() },
      })).count
      : await hardDeleteContacts(prisma, targetContactIds);

    res.json({ deleted: count });
  } catch (_err) {
    res.status(500).json({ error: "Failed to bulk delete contacts" });
  }
});

router.get("/:id/activities", async (req, res) => {
  try {
    const id = parseInt(req.params.id);
    if (!Number.isFinite(id))
      return res
        .status(400)
        .json({ error: "Invalid contact ID", code: "INVALID_ID" });
    const contact = await prisma.contact.findFirst({
      where: { id, tenantId: req.user.tenantId },
      select: { id: true, status: true, assignedToId: true },
    });
    if (!contact || !(await canAccessLead(req, contact)))
      return res.status(404).json({ error: "Contact not found" });

    const limit = Math.max(1, Math.min(parseInt(req.query.limit) || 10, 100));
    const page = Math.max(1, parseInt(req.query.page) || 1);
    const where = { contactId: id, tenantId: req.user.tenantId };
    const requestedType = typeof req.query.type === "string" ? req.query.type.trim().slice(0, 80) : "";
    const excludedType = typeof req.query.excludeType === "string" ? req.query.excludeType.trim().slice(0, 80) : "";
    const activityWhere = { ...where };
    if (requestedType) activityWhere.type = requestedType;
    else if (excludedType) activityWhere.type = { not: excludedType };
    const tenant = await prisma.tenant.findUnique({
      where: { id: req.user.tenantId },
      select: { vertical: true },
    });
    const isGeneric = tenant?.vertical === "generic";
    const includeCallLogs = isGeneric && (!requestedType || requestedType === "Call") && excludedType !== "Call";
    const includeTasks = isGeneric && (!requestedType || requestedType === "Task") && excludedType !== "Task";
    const offset = (page - 1) * limit;
    const mergeWindow = offset + limit;
    const callLogWhere = {
      contactId: id,
      tenantId: req.user.tenantId,
    };
    const taskWhere = {
      contactId: id,
      tenantId: req.user.tenantId,
      deletedAt: null,
    };
    const [activityRows, activityTotal, callLogs, callLogTotal, taskRows, taskTotal] = await Promise.all([
      prisma.activity.findMany({
        where: activityWhere,
        include: {
          user: { select: { id: true, name: true, email: true } },
        },
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        take: isGeneric ? mergeWindow : limit,
        skip: isGeneric ? 0 : offset,
      }),
      prisma.activity.count({ where: activityWhere }),
      includeCallLogs
        ? prisma.callLog.findMany({
            where: callLogWhere,
            orderBy: [{ createdAt: "desc" }, { id: "desc" }],
            take: mergeWindow,
          })
        : Promise.resolve([]),
      includeCallLogs ? prisma.callLog.count({ where: callLogWhere }) : Promise.resolve(0),
      includeTasks
        ? prisma.task.findMany({
            where: taskWhere,
            orderBy: [{ createdAt: "desc" }, { id: "desc" }],
            take: mergeWindow,
          })
        : Promise.resolve([]),
      includeTasks ? prisma.task.count({ where: taskWhere }) : Promise.resolve(0),
    ]);
    let merged = activityRows;
    if (isGeneric) {
      const seenCallLogIds = new Set();
      const callActivities = callLogs.reduce((rows, callLog) => {
        if (seenCallLogIds.has(callLog.id)) return rows;
        seenCallLogIds.add(callLog.id);
        const status = String(callLog.status || "INITIATED").toUpperCase();
        const provider = String(callLog.provider || "crm").toLowerCase();
        const providerLabel = provider === "crm"
          ? "CRM"
          : provider.charAt(0).toUpperCase() + provider.slice(1);
        rows.push({
          id: `${provider}-${callLog.id}`,
          type: "Call",
          description: `${providerLabel} call ${status.toLowerCase()}`,
          createdAt: callLog.createdAt,
          contactId: callLog.contactId,
          userId: callLog.userId,
          provider,
          status,
          callLogId: callLog.id,
        });
        return rows;
      }, []);
      const taskActivities = taskRows.map((task) => ({
        id: `task-${task.id}`,
        type: "Task",
        description: `Task created: ${task.title}`,
        createdAt: task.createdAt,
        contactId: task.contactId,
        userId: task.userId,
        status: task.status,
        dueDate: task.dueDate,
        taskId: task.id,
      }));
      merged = [...activityRows, ...callActivities, ...taskActivities].sort((a, b) => {
        const createdDifference = new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime();
        if (createdDifference !== 0) return createdDifference;
        return String(b.id).localeCompare(String(a.id), undefined, { numeric: true });
      });
    }
    const total = isGeneric ? activityTotal + callLogTotal + taskTotal : activityTotal;
    const data = isGeneric
      ? merged.slice(offset, offset + limit)
      : merged;
    res.json({
      data,
      total,
      page,
      limit,
      totalPages: Math.max(Math.ceil(total / limit), 1),
    });
  } catch (_err) {
    res.status(500).json({ error: "Failed to fetch activities" });
  }
});

router.post("/:id/activities", async (req, res) => {
  try {
    const { type } = req.body;
    if (type === "Meeting") {
      const vertical = await resolveTenantVerticalDetailed(req.user.tenantId);
      if (
        vertical.vertical === "wellness" &&
        !(await userHasPermission(req.user, "calendar", "write"))
      ) {
        return res.status(403).json({
          error: RBAC_DENIED_MESSAGE,
          code: RBAC_DENIED_CODE,
        });
      }
    }
    const contact = await prisma.contact.findFirst({
      where: { id: parseInt(req.params.id), tenantId: req.user.tenantId },
    });
    if (!contact) return res.status(404).json({ error: "Contact not found" });
    if (!(await canAccessLead(req, contact)))
      return res.status(404).json({ error: "Contact not found" });
    let { description } = req.body;
    if (
      isGenericCrmRequest(req) &&
      type === "Note" &&
      req.body.richDescriptionBase64
    ) {
      description = decodeGenericRichText(req.body.richDescriptionBase64);
      if (description === null) {
        return res.status(400).json({
          error: "Invalid rich note content",
          code: "INVALID_RICH_NOTE",
        });
      }
    }
    const activity = await prisma.activity.create({
      data: {
        type,
        description,
        contactId: contact.id,
        userId: req.user ? req.user.userId : null,
        tenantId: req.user.tenantId,
      },
    });
    // PRD §6.4: lead-side SLA — first activity logged against a Lead stamps
    // firstResponseAt, stopping the SLA clock. Best-effort: any failure
    // here MUST NOT break the activity write.
    try {
      await markFirstResponseIfNeeded({ contactId: contact.id });
    } catch (_e) {
      /* ignore */
    }
    res.status(201).json(activity);
  } catch (_err) {
    res.status(500).json({ error: "Failed to create activity" });
  }
});

router.patch("/:id/activities/:activityId", async (req, res) => {
  try {
    const contactId = parseInt(req.params.id);
    const activityId = parseInt(req.params.activityId);
    if (!Number.isFinite(contactId) || !Number.isFinite(activityId)) {
      return res.status(400).json({ error: "Invalid contact or activity ID", code: "INVALID_ID" });
    }
    let description = typeof req.body.description === "string"
      ? req.body.description.trim()
      : "";
    if (isGenericCrmRequest(req) && req.body.richDescriptionBase64) {
      description = decodeGenericRichText(req.body.richDescriptionBase64);
      if (description === null) {
        return res.status(400).json({
          error: "Invalid rich note content",
          code: "INVALID_RICH_NOTE",
        });
      }
    }
    if (!description) {
      return res.status(400).json({ error: "Description is required", code: "DESCRIPTION_REQUIRED" });
    }
    const contact = await prisma.contact.findFirst({
      where: { id: contactId, tenantId: req.user.tenantId },
    });
    if (!contact || !(await canAccessLead(req, contact))) {
      return res.status(404).json({ error: "Contact not found" });
    }
    const activity = await prisma.activity.findFirst({
      where: {
        id: activityId,
        contactId,
        tenantId: req.user.tenantId,
        type: "Note",
      },
    });
    if (!activity) {
      return res.status(404).json({ error: "Note not found", code: "NOTE_NOT_FOUND" });
    }
    const updated = await prisma.activity.update({
      where: { id: activity.id },
      data: { description },
    });
    return res.json(updated);
  } catch (_err) {
    return res.status(500).json({ error: "Failed to update note" });
  }
});

router.delete("/:id/activities/:activityId", async (req, res) => {
  try {
    const contactId = parseInt(req.params.id);
    const activityId = parseInt(req.params.activityId);
    if (!Number.isFinite(contactId) || !Number.isFinite(activityId)) {
      return res.status(400).json({ error: "Invalid contact or activity ID", code: "INVALID_ID" });
    }
    const contact = await prisma.contact.findFirst({ where: { id: contactId, tenantId: req.user.tenantId } });
    if (!contact || !(await canAccessLead(req, contact))) return res.status(404).json({ error: "Contact not found" });
    const activity = await prisma.activity.findFirst({
      where: { id: activityId, contactId, tenantId: req.user.tenantId, type: "Note" },
    });
    if (!activity) return res.status(404).json({ error: "Note not found", code: "NOTE_NOT_FOUND" });
    await prisma.activity.delete({ where: { id: activity.id } });
    return res.json({ deleted: true, id: activity.id });
  } catch (_err) {
    return res.status(500).json({ error: "Failed to delete note" });
  }
});

// "Summarize" (2026-07-07) — on-demand full-history AI narrative. Re-reads
// EVERY WhatsApp message linked to this contact and REPLACES Contact.note
// with one flowing narrative + a current lead-stage line. Independent of the
// incremental "Sync Lead" action on the WhatsApp thread view.
router.post("/:id/summarize-chat", async (req, res) => {
  try {
    const id = parseInt(req.params.id);
    if (!Number.isFinite(id))
      return res.status(400).json({ error: "Invalid contact ID" });
    const existing = await prisma.contact.findFirst({
      where: { id, tenantId: req.user.tenantId },
    });
    if (!existing) return res.status(404).json({ error: "Contact not found" });
    if (!(await canAccessLead(req, existing)))
      return res.status(404).json({ error: "Contact not found" });
    const leadConversationSummary = require("../lib/leadConversationSummary");
    const result = await leadConversationSummary.narrativeSummarizeContact({
      tenantId: req.user.tenantId,
      contactId: id,
    });
    if (result.skipped === "contact-not-found") {
      return res.status(404).json({ error: "Contact not found" });
    }
    if (result.skipped === "no-messages") {
      return res.status(409).json({
        error: "No WhatsApp messages found for this contact yet.",
        code: "NO_WHATSAPP_HISTORY",
      });
    }
    res.json(result);
  } catch (e) {
    console.error("[contacts] summarize-chat error:", e.message);
    res.status(500).json({
      error: "Failed to summarize chat",
      code: "SUMMARIZE_CHAT_FAILED",
    });
  }
});

// "Summarize again" (2026-07-09) — on-demand consolidation for browser-
// extension-sourced leads (gmail / whatsapp-extension). These sources have
// no raw message log to re-read (unlike /summarize-chat's WhatsAppMessage
// rows) — each capture already wrote a one-time dated block straight into
// Contact.note (routes/leads_extension_capture.js). This reads
// whatever dated blocks have piled up from repeat captures and REPLACES
// note with one consolidated AI narrative, same replace-outright
// semantics as /summarize-chat, just fed the note text itself.
router.post("/:id/resummarize-capture", async (req, res) => {
  try {
    const id = parseInt(req.params.id);
    if (!Number.isFinite(id))
      return res.status(400).json({ error: "Invalid contact ID" });
    const leadConversationSummary = require("../lib/leadConversationSummary");
    const result = await leadConversationSummary.consolidateCaptureContact({
      tenantId: req.user.tenantId,
      contactId: id,
    });
    if (result.skipped === "contact-not-found") {
      return res.status(404).json({ error: "Contact not found" });
    }
    if (result.skipped === "no-description") {
      return res.status(409).json({
        error: "No captured history found for this contact yet.",
        code: "NO_CAPTURE_HISTORY",
      });
    }
    res.json(result);
  } catch (e) {
    console.error("[contacts] resummarize-capture error:", e.message);
    res.status(500).json({
      error: "Failed to consolidate summary",
      code: "RESUMMARIZE_CAPTURE_FAILED",
    });
  }
});

// #367 follow-up: /converted-leads reverts a converted contact with
// PATCH /api/contacts/:id, but only PUT was ever registered here, so every
// revert 404'd with "Endpoint not found". The body has always been treated as a
// partial update (validateContactInput isUpdate:true + Prisma spread), so PUT
// and PATCH share this one handler — both are registered right below it.
const updateContactById = async (req, res) => {
  try {
    const existing = await prisma.contact.findFirst({
      where: { id: parseInt(req.params.id), tenantId: req.user.tenantId },
    });
    if (!existing) return res.status(404).json({ error: "Contact not found" });
    if (!(await canAccessLead(req, existing)))
      return res.status(404).json({ error: "Contact not found" });
    // #464: strip write-restricted fields per the caller's role BEFORE
    // validation so blocked-field updates can't slip through.
    req.body = await filterWriteFields(
      req.body,
      req.user.role,
      "Contact",
      req.user.tenantId,
    );
    // PRD Gap §1.1e — strip walletBalance from writes (read-only computed surface).
    req.body = stripWalletBalanceWrite(req.body);
    delete req.body.createdBy;
    delete req.body.createdById;
    delete req.body.updatedBy;
    delete req.body.updatedById;
    // Generic-vertical-only Lead custom fields — see the POST handler above
    // for why this must be stripped before the Prisma spread.
    const customFields = req.body.customFields;
    delete req.body.customFields;
    const lifecycleTransitionReason = typeof req.body.lifecycleTransitionReason === "string"
      ? req.body.lifecycleTransitionReason.trim().slice(0, 500)
      : "";
    delete req.body.lifecycleTransitionReason;
    const usesLeadStatusStages = isGenericCrmRequest(req) && req.body.leadStatusStages === true;
    delete req.body.leadStatusStages;
    const hasCustomFieldUpdates =
      customFields &&
      typeof customFields === "object" &&
      Object.keys(customFields).length > 0;
    const tagsInput = Object.prototype.hasOwnProperty.call(req.body, "tags")
      ? req.body.tags
      : undefined;
    delete req.body.tags;
    delete req.body.tagsJson;
    const tagsResult = normalizeContactTagsInput(tagsInput);
    if (tagsResult.error)
      return res.status(tagsResult.error.status).json(tagsResult.error);
    // Normalize empty-string optional ids to null (mirrors POST handler).
    if (req.body.callifiedCampaignId === "")
      req.body.callifiedCampaignId = null;
    for (const key of ["facebookUrl", "githubUrl", "twitterUrl"]) {
      if (req.body[key] === "") req.body[key] = null;
    }
    // #168: same input checks as create so PUT can't bypass POST validation.
    const inputErr = validateContactInput(req.body, {
      isUpdate: true,
      allowedStatuses: isGenericCrmRequest(req) && req.body.status === existing.status
        ? [...GENERIC_ACCEPTED_CONTACT_STATUSES, existing.status]
        : await allowedContactStatuses(req, req.body.status),
    });
    if (inputErr) return res.status(inputErr.status).json(inputErr);
    // PRD Gap §1.1a/§1.1d — coerce date strings to Date objects (mirrors POST handler).
    const updateData = { ...req.body };
    coerceValidatedContactIds(updateData);
    if (isGenericCrmRequest(req) && updateData.status) {
      updateData.status = normalizeGenericPersistedStatus(updateData.status);
    }
    if (isGenericCrmRequest(req) && updateData.phone) {
      updateData.phone = normalizeGenericCrmPhone(updateData.phone);
    }
    // Custom fields live in related rows, so explicitly touch the Contact
    // timestamp when they are edited; Prisma cannot infer this from an empty
    // Contact update after customFields has been removed above.
    if (tagsResult.hasValue) {
      updateData.tagsJson = tagsResult.tags.length
        ? JSON.stringify(tagsResult.tags)
        : null;
    }
    // Keep Generic CRM's Last Updated value persisted across full reloads.
    // Related custom-field writes do not trigger Prisma's @updatedAt hook.
    const tenant = await prisma.tenant.findUnique({
      where: { id: req.user.tenantId },
      select: { vertical: true },
    });
    if (tenant?.vertical === "generic") updateData.updatedById = req.user.userId;
    let lifecycleStagesConfig = null;
    if (Object.prototype.hasOwnProperty.call(updateData, "lifecycleStageKey")) {
      if (tenant?.vertical === "wellness") {
        const lifecycleStageKey = String(updateData.lifecycleStageKey || "").trim();
        const hasStage = Object.prototype.hasOwnProperty.call(WELLNESS_CONTACT_LIFECYCLE_STAGES, lifecycleStageKey);
        const stage = hasStage ? WELLNESS_CONTACT_LIFECYCLE_STAGES[lifecycleStageKey] : null;
        if (!stage) {
          return res.status(400).json({ error: "Invalid Wellness patient journey stage", code: "INVALID_LIFECYCLE_STAGE" });
        }
        if (updateData.status && updateData.status !== stage.status) {
          return res.status(400).json({ error: "Lifecycle stage does not match the contact status", code: "LIFECYCLE_STATUS_MISMATCH" });
        }
        if (stage.negative && !lifecycleTransitionReason) {
          return res.status(400).json({ error: "A reason is required for a negative patient journey status", code: "NEGATIVE_STAGE_REASON_REQUIRED" });
        }
        const currentStageIndex = WELLNESS_CONTACT_LIFECYCLE_STAGE_INDEX[existing.lifecycleStageKey]
          ?? WELLNESS_CONTACT_STATUS_STAGE_INDEX[existing.status];
        const nextStageIndex = WELLNESS_CONTACT_LIFECYCLE_STAGE_INDEX[lifecycleStageKey];
        if (
          Number.isInteger(currentStageIndex) &&
          Number.isInteger(nextStageIndex) &&
          nextStageIndex < currentStageIndex &&
          !lifecycleTransitionReason
        ) {
          return res.status(400).json({ error: "A reason is required when moving backward in the patient journey", code: "BACKWARD_STAGE_REASON_REQUIRED" });
        }
        updateData.status = stage.status;
        updateData.lifecycleStageKey = lifecycleStageKey;
      } else if (tenant?.vertical !== "generic") {
        delete updateData.lifecycleStageKey;
      } else {
        const lifecycleStageKey = String(updateData.lifecycleStageKey || "").trim();
        if (!lifecycleStageKey || lifecycleStageKey.length > 80) {
          return res.status(400).json({ error: "Invalid lifecycle stage", code: "INVALID_LIFECYCLE_STAGE" });
        }
        let stages;
        try {
          const rawStages = await getSetting(req.user.tenantId, usesLeadStatusStages ? KEYS.GENERIC_LEAD_STATUS_STAGES : KEYS.GENERIC_CONTACT_LIFECYCLE_STAGES, { coerce: String });
          stages = typeof rawStages === "string" ? JSON.parse(rawStages) : rawStages;
          lifecycleStagesConfig = Array.isArray(stages) ? stages : [];
        } catch {
          return res.status(400).json({ error: "Lifecycle stage configuration is invalid", code: "INVALID_LIFECYCLE_STAGE_CONFIG" });
        }
        const option = (Array.isArray(stages) ? stages : [])
          .flatMap((stage) => Array.isArray(stage?.options)
            ? stage.options.map((item, optionIndex) => ({
                ...item,
                id: String(item?.id || "").trim(),
                negative: (!usesLeadStatusStages && optionIndex > 0) || item?.negative === true || item?.negative === "true",
              }))
            : [])
          .find((item) => item.id === lifecycleStageKey);
        if (!option) {
          return res.status(400).json({ error: "Invalid lifecycle stage", code: "INVALID_LIFECYCLE_STAGE" });
        }
        if (usesLeadStatusStages && updateData.status && option.status !== updateData.status) {
          return res.status(400).json({ error: 'Status does not match the selected lead stage', code: 'LIFECYCLE_STATUS_MISMATCH' });
        }
        if (usesLeadStatusStages) updateData.status = option.status;
        if (option.negative === true && !lifecycleTransitionReason) {
          return res.status(400).json({ error: "A reason is required for a negative lifecycle stage", code: "NEGATIVE_STAGE_REASON_REQUIRED" });
        }
        updateData.lifecycleStageKey = lifecycleStageKey;
      }
    }
    if (
      tenant?.vertical === "generic" &&
      (Object.keys(updateData).length > 0 ||
        hasCustomFieldUpdates ||
        tagsResult.hasValue)
    ) {
      updateData.updatedAt = new Date();
    }
    if (
      typeof updateData.anniversary === "string" &&
      updateData.anniversary !== ""
    ) {
      updateData.anniversary = new Date(updateData.anniversary);
    }
    if (
      typeof updateData.birthDate === "string" &&
      updateData.birthDate !== ""
    ) {
      updateData.birthDate = new Date(updateData.birthDate);
    }
    // Keep the contact mutation and its lifecycle history atomic. Previously
    // the Contact update committed first; an Activity failure then returned a
    // 500 even though the status had changed, inviting a misleading retry.
    const statusWillChange =
      Object.prototype.hasOwnProperty.call(updateData, "status") &&
      existing.status !== updateData.status;
    const wellnessLifecycleStageWillChange =
      tenant?.vertical === "wellness" &&
      Object.prototype.hasOwnProperty.call(updateData, "lifecycleStageKey") &&
      existing.lifecycleStageKey !== updateData.lifecycleStageKey;
    const lifecycleWillChange = statusWillChange || wellnessLifecycleStageWillChange;
    const terminalStatus = ["churned", "junk"].includes(
      String(updateData.status || "").toLowerCase(),
    );
    if (statusWillChange && terminalStatus && !lifecycleTransitionReason) {
      return res.status(400).json({
        error: `A reason is required when changing a lead to ${updateData.status}`,
        code: "TERMINAL_STATUS_REASON_REQUIRED",
      });
    }
    let lifecycleActivity = null;
    const contact = lifecycleWillChange
      ? await prisma.$transaction(async (tx) => {
          const updated = await tx.contact.update({
            where: { id: existing.id },
            data: updateData,
          });
          const fromStage = tenant?.vertical === "wellness"
            ? WELLNESS_CONTACT_LIFECYCLE_STAGES[existing.lifecycleStageKey]?.label || existing.status || "(empty)"
            : existing.status || "(empty)";
          const toStage = tenant?.vertical === "wellness"
            ? WELLNESS_CONTACT_LIFECYCLE_STAGES[updated.lifecycleStageKey]?.label || updated.status || "(empty)"
            : updated.status || "(empty)";
          lifecycleActivity = await tx.activity.create({
            data: {
              type: tenant?.vertical === "wellness" && wellnessLifecycleStageWillChange
                ? "Patient journey stage updated"
                : "Lead Status updated",
              description: `Updated from ${fromStage} to ${toStage}${lifecycleTransitionReason ? `. Reason: ${lifecycleTransitionReason}` : ""}`,
              contactId: updated.id,
              userId: req.user.userId,
              tenantId: req.user.tenantId,
            },
            include: {
              user: { select: { id: true, name: true, email: true } },
            },
          });
          return updated;
        })
      : await prisma.contact.update({
          where: { id: existing.id },
          data: updateData,
        });
    // Generic-vertical-only Lead custom fields — best-effort, after the
    // primary update already succeeded.
    await writeLeadCustomFieldValues(
      contact.id,
      req.user.tenantId,
      customFields,
    );

    // #179: audit only the keys that actually changed (skip unchanged + DB internals).
    const changes = diffFields(existing, contact, Object.keys(req.body || {}));
    if (Object.keys(changes).length > 0) {
      let lifecycleTransition;
      if (changes.status || changes.lifecycleStageKey) {
        const options = (lifecycleStagesConfig || [])
          .flatMap((stage) => Array.isArray(stage?.options) ? stage.options : []);
        const labelFor = (stageKey) => tenant?.vertical === "wellness"
          ? WELLNESS_CONTACT_LIFECYCLE_STAGES[stageKey]?.label || null
          : options.find((option) => option?.id === stageKey)?.label || null;
        lifecycleTransition = {
          fromStage: labelFor(existing.lifecycleStageKey) || existing.status || '(not set)',
          toStage: labelFor(contact.lifecycleStageKey) || contact.status || '(not set)',
          fromStatus: existing.status || null,
          toStatus: contact.status || null,
          ...(lifecycleTransitionReason ? { reason: lifecycleTransitionReason } : {}),
        };
      }
      await writeAudit(
        "Contact",
        "UPDATE",
        contact.id,
        req.user.userId,
        req.user.tenantId,
        { changedFields: changes, ...(lifecycleTransition ? { lifecycleTransition } : {}) },
      );
    }

    // gap #17: emit contact.updated for workflow rules. Always-safe fields exposed
    // for rule conditions. Failure here must NEVER fail the update.
    try {
      const customFieldsForWorkflow = await getLeadCustomFieldValues(
        contact.id,
        req.user.tenantId,
      );
      require("../lib/eventBus")
        .emitEvent(
          "contact.updated",
          workflowContactPayload(
            { ...contact, customFields: customFieldsForWorkflow },
            req.user.userId,
            Object.keys(req.body || {}),
            {
              status: existing.status,
              source: existing.source,
              assignedToId: existing.assignedToId,
              email: existing.email,
              phone: existing.phone,
              company: existing.company,
              aiScore: existing.aiScore,
              tags: parseContactTags(existing.tagsJson),
              callifiedLeadStatus: existing.callifiedLeadStatus,
            },
            isGenericCrmRequest(req),
          ),
          req.user.tenantId,
          req.io,
        )
        .catch((error) =>
          console.error(
            "[contacts] contact.updated workflow failed:",
            error.message,
          ),
        );
    } catch (_e) {}

    // [GP-CRM integration] Push a partner-shaped contact.updated (and, when the
    // status changed, lead.stage_changed) to registered webhooks. The emitEvent
    // above carries a workflow-rule payload keyed on contactId; GlobusPhone needs
    // id/name/phone/email, so we deliver a second, partner-shaped event here.
    // Both are fire-and-forget — a delivery failure must never block the update.
    try {
      const { deliverWebhooks } = require("../lib/webhookDelivery");
      await deliverWebhooks(
        "contact.updated",
        {
          id: contact.id,
          name: contact.name,
          phone: isGenericCrmRequest(req)
            ? normalizeGenericWebhookPhone(contact.phone)
            : normalizePhoneForRequest(req, contact.phone),
          email: contact.email,
          status: contact.status,
          assignedToId: contact.assignedToId,
          tenantId: req.user.tenantId,
        },
        req.user.tenantId,
      );
      if (existing.status !== contact.status) {
        await deliverWebhooks(
          "lead.stage_changed",
          {
            id: contact.id,
            status: contact.status,
            previousStatus: existing.status,
            assignedToId: contact.assignedToId,
            tenantId: req.user.tenantId,
          },
          req.user.tenantId,
        );
      }
    } catch (_e) {
      /* webhook delivery is fire-and-forget */
    }

    // gap #17: lead.converted — fires when a Contact's status flips from "Lead"
    // to "Customer" or "Prospect". Separate trigger from contact.updated so a
    // rule author can subscribe specifically to conversion events.
    try {
      if (
        ["Lead", "New"].includes(existing.status) &&
        ["Customer", "Prospect", "Won", "Contacted"].includes(contact.status) &&
        existing.status !== contact.status
      ) {
        require("../lib/eventBus").emitEvent(
          "lead.converted",
          {
            contactId: contact.id,
            fromStatus: existing.status,
            toStatus: contact.status,
            assignedToId: contact.assignedToId,
          },
          req.user.tenantId,
          req.io,
        );
      }
    } catch (_e) {}

    // Bug #283 [wellness]: when a contact transitions into Customer on a
    // wellness tenant, the downstream wellness app needs a Patient row to
    // hang visits / Rx / consents off. Without this row the customer is a
    // dead-end in the wellness UI. Idempotent: dedupe on contactId, then on
    // phone (normalized last-10-digit match) so we never double-create.
    // Best-effort: any failure here MUST NOT fail the contact update itself.
    try {
      if (existing.status !== "Customer" && contact.status === "Customer") {
        const tenant = await prisma.tenant.findUnique({
          where: { id: req.user.tenantId },
          select: { vertical: true },
        });
        if (tenant && tenant.vertical === "wellness") {
          let patient = await prisma.patient.findFirst({
            where: { tenantId: req.user.tenantId, contactId: contact.id },
          });
          if (!patient && contact.phone) {
            const normalizedContactPhone = normalizePhone(contact.phone);
            const last10 = normalizedContactPhone
              ? normalizedContactPhone.slice(-10)
              : "";
            if (last10.length === 10) {
              patient = await prisma.patient.findFirst({
                where: {
                  tenantId: req.user.tenantId,
                  phone: { contains: last10 },
                },
              });
              // Backfill the contactId link if we matched by phone but the
              // Patient was never linked to this CRM Contact.
              if (patient && !patient.contactId) {
                await prisma.patient.update({
                  where: { id: patient.id },
                  data: { contactId: contact.id },
                });
              }
            }
          }
          if (!patient) {
            const normalizedPhone = contact.phone
              ? normalizePhone(contact.phone) || contact.phone
              : null;
            const created = await prisma.patient.create({
              data: {
                name: contact.name || contact.email || "Unnamed patient",
                email: contact.email || null,
                phone: normalizedPhone,
                source: contact.source || "lead-conversion",
                contactId: contact.id,
                tenantId: req.user.tenantId,
              },
            });
            await writeAudit(
              "Patient",
              "CREATE",
              created.id,
              req.user.userId,
              req.user.tenantId,
              { from: "lead-conversion", contactId: contact.id },
            );
          }
        }
      }
    } catch (e) {
      // Patient backfill is non-blocking; log and continue.
      console.error(
        "[contacts PUT] wellness Patient backfill failed:",
        e && e.message,
      );
    }

    res.json({
      ...serializeContactTags(contact, isGenericCrmRequest(req)),
      ...(lifecycleActivity ? { lifecycleActivity } : {}),
    });
  } catch (err) {
    // #168 #165: PUT used to leak 500s on bad email / out-of-range values
    // because the Prisma validation error fell through unhandled. Map the
    // full validation-class set to 400 + INVALID_INPUT so the UI shows the
    // real reason instead of "Failed to update contact".
    const mapped = httpFromPrismaError(err);
    if (mapped) return res.status(mapped.status).json(mapped);
    console.error("[contacts] update error:", err && err.message);
    res.status(500).json({ error: "Failed to update contact" });
  }
};

router.put("/:id", requireContactOrLeadUpdate, updateContactById);
router.patch("/:id", requireContactOrLeadUpdate, updateContactById);

// CSV Import — accepts pre-parsed rows
// #154: validation hardening
//   - reject rows with missing/invalid email
//   - reject rows whose status is not in the allowed set
//   - sanitize CSV-injection prefixes (=, +, -, @) on name/company so the row
//     can't execute as a formula if the data is later re-exported and opened in Excel
//   - cap max rows at 5000 to prevent DoS via huge uploads
const ALLOWED_STATUSES = new Set(LEGACY_CONTACT_STATUSES);
const EMAIL_RE = /^[^\s@,;]+@[^\s@,;]+\.[^\s@,;]{2,}$/;
const FORMULA_INJECTION_RE = /^[=+\-@\t\r]/;
const MAX_IMPORT_ROWS = 5000;

function sanitizeCellForExport(v) {
  if (typeof v !== "string" || v.length === 0) return v;
  // Prefix with single quote so spreadsheet apps treat it as text. Doing this
  // on import (rather than only on export) means stored data is also safe if
  // exported via any other path.
  return FORMULA_INJECTION_RE.test(v) ? `'${v}` : v;
}

function getSpreadsheetValue(row, aliases) {
  if (!row || typeof row !== "object") return "";
  const lookup = new Map(
    Object.entries(row).map(([key, value]) => [
      String(key).toLowerCase(),
      value,
    ]),
  );
  for (const alias of aliases) {
    const value = lookup.get(String(alias).toLowerCase());
    if (value !== undefined && value !== null && String(value).trim() !== "") {
      return value;
    }
  }
  return "";
}

router.post("/import-csv", requireContactOrLeadWrite, async (req, res) => {
  try {
    const { contacts } = req.body;
    if (!Array.isArray(contacts) || contacts.length === 0) {
      return res.status(400).json({ error: "No contacts provided" });
    }
    if (contacts.length > MAX_IMPORT_ROWS) {
      return res.status(413).json({
        error: `Too many rows. Max ${MAX_IMPORT_ROWS} per import.`,
        code: "TOO_MANY_ROWS",
      });
    }

    let imported = 0;
    let skipped = 0;
    const errors = [];

    for (let i = 0; i < contacts.length; i++) {
      const row = contacts[i];
      const rowNum = i + 1; // human-friendly (1-based, matches CSV preview)
      try {
        const email = String(row.email || "").trim();
        if (!email) {
          errors.push(`Row ${rowNum}: missing email`);
          continue;
        }
        if (!EMAIL_RE.test(email)) {
          errors.push(`Row ${rowNum}: invalid email (${email})`);
          continue;
        }
        const submittedStatus = String(row.status || "Lead").trim();
        const allowedStatuses = isGenericCrmRequest(req)
          ? new Set(await allowedContactStatuses(req, submittedStatus))
          : ALLOWED_STATUSES;
        if (!allowedStatuses.has(submittedStatus)) {
          errors.push(
            `Row ${rowNum}: invalid status "${submittedStatus}" (allowed: ${[...allowedStatuses].join(", ")})`,
          );
          continue;
        }
        const status = isGenericCrmRequest(req)
          ? normalizeGenericPersistedStatus(submittedStatus)
          : submittedStatus;

        // email is globally unique, so any tenant collision skips
        const existing = await prisma.contact.findFirst({ where: { email } });
        if (existing) {
          skipped++;
          continue;
        }
        const contact = await prisma.contact.create({
          data: {
            name: sanitizeCellForExport(String(row.name || "").trim()),
            email,
            phone:
              (isGenericCrmRequest(req) ? normalizeGenericCrmPhone : normalizePhoneValue)(
                getSpreadsheetValue(row, [
                  "phone",
                  "phone_number",
                  "phoneNumber",
                  "sms_number",
                  "smsNumber",
                ]),
              ) || null,
            company: sanitizeCellForExport(String(row.company || "").trim()),
            title: String(row.title || "").trim(),
            status,
            tenantId: req.user.tenantId,
          },
        });
        if (isGenericCrmRequest(req)) {
          try {
            await require("../lib/eventBus").emitEvent(
              "contact.created",
              { contactId: contact.id, userId: req.user.userId },
              req.user.tenantId,
              req.io,
            );
          } catch (eventError) {
            console.error("[contacts] Generic CSV contact.created event failed:", eventError.message);
          }
        }
        imported++;
      } catch (rowErr) {
        errors.push(
          `Row ${rowNum} (${row.email || "no email"}): ${rowErr.message}`,
        );
      }
    }

    // #179: audit the bulk import. entityId is null because this affects many rows.
    await writeAudit(
      "Contact",
      "CSV_IMPORT",
      null,
      req.user.userId,
      req.user.tenantId,
      {
        rowCount: contacts.length,
        imported,
        skipped,
        errorCount: errors.length,
        source: "csv",
      },
    );
    res.json({ imported, skipped, errors });
  } catch (_err) {
    res.status(500).json({ error: "Failed to import contacts" });
  }
});

// Assign agent to a contact.
// - ADMIN: can reassign any lead in the tenant.
// - travel non-admins: can reassign only the lead assigned to them.
// The dropdowns on the travel pages are filtered to non-admin staff, and
// this route keeps the validation in place so a forged request can't assign
// a lead to an admin.
router.put("/:id/assign", requireContactOrLeadUpdate, async (req, res) => {
  try {
    const { assignedToId } = req.body;
    const existing = await prisma.contact.findFirst({
      where: { id: parseInt(req.params.id), tenantId: req.user.tenantId },
    });
    if (!existing) return res.status(404).json({ error: "Contact not found" });
    if (!(await canReassignLead(req, existing))) {
      if (
        (req.user?.vertical || "generic") !== "travel" ||
        req.user?.role === "ADMIN"
      ) {
        return res
          .status(403)
          .json({ error: RBAC_DENIED_MESSAGE, code: RBAC_DENIED_CODE });
      }
      return res.status(404).json({ error: "Contact not found" });
    }
    const nextAssignedToId = assignedToId ? parseInt(assignedToId, 10) : null;
    if (assignedToId && !Number.isInteger(nextAssignedToId)) {
      return res
        .status(400)
        .json({ error: "Invalid staff member", code: "INVALID_ASSIGNEE" });
    }
    if (nextAssignedToId !== null && nextAssignedToId === existing.assignedToId) {
      return res.status(409).json({ error: "Lead is already assigned to this staff member", code: "ALREADY_ASSIGNED" });
    }
    const targetUser =
      nextAssignedToId !== null
        ? await prisma.user.findFirst({
            where: { id: nextAssignedToId, tenantId: req.user.tenantId },
            select: { id: true, role: true, userType: true },
          })
        : null;
    if (nextAssignedToId !== null && !targetUser) {
      return res
        .status(404)
        .json({ error: "Staff member not found", code: "ASSIGNEE_NOT_FOUND" });
    }
    if (
      (req.user?.vertical || "generic") === "travel" &&
      req.user?.role !== "ADMIN" &&
      targetUser?.role === "ADMIN"
    ) {
      return res.status(403).json({
        error: "Travel agents can't assign leads to admins",
        code: "ASSIGNEE_ADMIN_FORBIDDEN",
      });
    }
    // Travel security guard — a brand-tagged lead can only be assigned to staff
    // who have access to that sub-brand. Contacts with no subBrand (generic /
    // wellness) skip this entirely, so their behaviour is unchanged.
    if (existing.subBrand && nextAssignedToId) {
      const {
        getSubBrandAccessSet,
        canAccessSubBrand,
      } = require("../middleware/travelGuards");
      const allowed = await getSubBrandAccessSet(nextAssignedToId);
      if (!canAccessSubBrand(allowed, existing.subBrand)) {
        return res.status(403).json({
          error:
            "That staff member doesn't have access to this lead's sub-brand",
          code: "SUB_BRAND_ASSIGN_DENIED",
        });
      }
    }
    const contact = await prisma.contact.update({
      where: { id: existing.id },
      data: {
        assignedToId: nextAssignedToId,
        ...((req.user?.vertical || "generic") === "generic" ? { updatedById: req.user.userId } : {}),
      },
      include: {
        assignedTo: { select: { id: true, name: true, email: true } },
      },
    });
    if (nextAssignedToId && nextAssignedToId !== existing.assignedToId) {
      try {
        const actorName = req.user?.name || req.user?.email || "Admin";
        const leadName = contact.name || "#" + contact.id;
        await notify({
          userId: nextAssignedToId,
          tenantId: req.user.tenantId,
          title: "New lead assigned",
          message:
            actorName +
            ' has assigned lead "' +
            leadName +
            '" to you. Please look into it.',
          type: "info",
          category: "lead",
          entityType: "lead",
          entityId: contact.id,
          link:
            (req.user?.vertical === "travel" ? "/travel/leads/" : "/contacts/") +
            contact.id,
          io: req.io,
        });
      } catch (notifyErr) {
        console.error(
          "[contacts] lead assignment notify failed:",
          notifyErr && notifyErr.message,
        );
      }
    }
    // [GP-CRM integration] Notify registered webhooks (e.g. GlobusPhone) that
    // this contact/lead was re-assigned to a different agent. Fire-and-forget.
    try {
      const { deliverWebhooks } = require("../lib/webhookDelivery");
      await deliverWebhooks(
        "lead.assigned",
        {
          id: contact.id,
          name: contact.name,
          phone: isGenericCrmRequest(req)
            ? normalizeGenericWebhookPhone(contact.phone)
            : normalizePhoneForRequest(req, contact.phone),
          status: contact.status,
          assignedToId: contact.assignedToId,
          tenantId: req.user.tenantId,
        },
        req.user.tenantId,
      );
    } catch (_e) {
      /* webhook delivery is fire-and-forget */
    }
    res.json(serializeContactTags(contact, isGenericCrmRequest(req)));
  } catch (_err) {
    res.status(500).json({ error: "Failed to assign agent" });
  }
});

// ── Find duplicate contacts ───────────────────────────────────────
// #592 — Detector now (a) skips soft-deleted contacts (deletedAt!=null) so a
// merged-secondary doesn't keep showing up, and (b) filters out groups whose
// stable group-key matches a row in DismissedDuplicateGroup so dismissed
// pairs stop resurfacing on every refresh. Group key derivation is sorted
// id-list → SHA-256 (see backend/utils/deduplication.js#computeDuplicateGroupKey).
router.get("/duplicates/find", async (req, res) => {
  try {
    const contacts = await prisma.contact.findMany({
      where: { tenantId: req.user.tenantId, deletedAt: null },
      select: {
        id: true,
        name: true,
        email: true,
        phone: true,
        company: true,
        status: true,
        aiScore: true,
        createdAt: true,
      },
    });
    const normalizedContacts = contacts.map(normalizeContactPhone);
    // Build connected duplicate groups in one pass. A contact can match
    // different rows through different signals, so union-find keeps those
    // transitive matches in one stable group instead of fragmenting them.
    const parent = normalizedContacts.map((_, index) => index);
    const rank = normalizedContacts.map(() => 0);
    const reasonPriority = {
      "Same email": 1,
      "Same phone": 2,
      "Same name + company": 3,
    };
    const keyOwners = new Map();
    const matchedEdges = [];
    const findRoot = (index) => {
      let root = index;
      while (parent[root] !== root) root = parent[root];
      while (parent[index] !== index) {
        const next = parent[index];
        parent[index] = root;
        index = next;
      }
      return root;
    };
    const union = (left, right) => {
      let leftRoot = findRoot(left);
      let rightRoot = findRoot(right);
      if (leftRoot === rightRoot) return;
      if (rank[leftRoot] < rank[rightRoot]) {
        [leftRoot, rightRoot] = [rightRoot, leftRoot];
      }
      parent[rightRoot] = leftRoot;
      if (rank[leftRoot] === rank[rightRoot]) rank[leftRoot] += 1;
    };

    normalizedContacts.forEach((contact, index) => {
      const keys = [];
      const email =
        typeof contact.email === "string"
          ? contact.email.trim().toLowerCase()
          : "";
      if (email) keys.push([`email:${email}`, "Same email"]);

      const phone = normalizePhone(contact.phone);
      const phoneDigits = phone ? phone.slice(-10) : "";
      if (phoneDigits.length >= 10) {
        keys.push([`phone:${phoneDigits}`, "Same phone"]);
      }

      if (contact.name && contact.company) {
        keys.push([
          `name-company:${contact.name.toLowerCase().trim()}|${contact.company.toLowerCase().trim()}`,
          "Same name + company",
        ]);
      }

      for (const [key, reason] of keys) {
        const owner = keyOwners.get(key);
        if (owner === undefined) {
          keyOwners.set(key, index);
        } else {
          union(index, owner);
          matchedEdges.push({ left: index, right: owner, reason });
        }
      }
    });

    const groupReasons = new Map();
    for (const edge of matchedEdges) {
      const root = findRoot(edge.left);
      const current = groupReasons.get(root);
      if (!current || reasonPriority[edge.reason] < reasonPriority[current]) {
        groupReasons.set(root, edge.reason);
      }
    }

    const grouped = new Map();
    normalizedContacts.forEach((contact, index) => {
      const root = findRoot(index);
      if (!grouped.has(root)) grouped.set(root, []);
      grouped.get(root).push(contact);
    });
    const dupes = [...grouped.entries()]
      .filter(([, group]) => group.length > 1)
      .map(([root, group]) => ({
        primary: group[0],
        duplicates: group.slice(1),
        reason: groupReasons.get(root) || "Same phone",
      }));

    // Stamp every group with its stable groupKey so the UI can reference it
    // when dismissing. Filter out any group the operator has already
    // dismissed for this tenant.
    let dismissedKeys = new Set();
    try {
      const rows = await prisma.dismissedDuplicateGroup.findMany({
        where: { tenantId: req.user.tenantId },
        select: { groupKey: true },
      });
      dismissedKeys = new Set(rows.map((r) => r.groupKey));
    } catch (_e) {
      // Table may not exist yet on a stale Prisma client; degrade to "no
      // groups dismissed" so the detector still works.
    }

    const annotated = dupes
      .map((g) => ({
        ...g,
        groupKey: computeDuplicateGroupKey(
          g.primary.id,
          g.duplicates.map((d) => d.id),
        ),
      }))
      .filter((g) => g.groupKey && !dismissedKeys.has(g.groupKey));

    res.json(annotated);
  } catch (err) {
    console.error("[Contacts] Duplicate find error:", err);
    res.status(500).json({
      error:
        "We couldn't check for duplicate contacts right now. Please try again in a moment.",
      code: "DUPLICATE_SCAN_FAILED",
    });
  }
});

// #592 — Merge contacts (transactional, hard-delete, full FK fold).
//
//   Body: { primaryId: number, secondaryIds: number[] }
//
// Reassigns every contactId-bearing FK from each secondary onto the primary,
// then permanently deletes the secondary and any remaining contact-owned
// details. The merge audit row and primary Note preserve the operational
// history without retaining duplicate Contact accounts.
//
// FK relations folded onto the primary (every model with a contactId column
// in schema.prisma — sweep verified 2026-05-08):
//   Activity, Deal, EmailMessage, CallLog, Task, Invoice, Expense, Contract,
//   Estimate, SmsMessage, WhatsAppMessage, Touchpoint, Project,
//   ContactAttachment, MarketplaceLead, ChatbotConversation, Booking,
//   SurveyResponse, ScheduledEmail, SocialMention, CalendarEvent,
//   VoiceSession, WebVisitor, EmailTracking, PushSubscription, Patient
//   (wellness link), DataExportRequest.
//
// SequenceEnrollment + ConsentRecord are intentionally NOT reassigned:
//   - SequenceEnrollment is per-contact step state; folding two enrollments
//     onto one contact violates the @@unique([sequenceId, contactId])
//     constraint and "you sent the welcome sequence to this person twice"
//     is the wrong fold semantics anyway. We delete the secondary's
//     enrollments instead.
//   - ConsentRecord is a legal artefact attesting that a *specific row* gave
//     consent. Reassigning would falsify the record.
//
// Audit: writeAudit('Contact', 'MERGE', primaryId, ...) + a Note activity on
// the primary documenting each fold.
//
// Wrapped in prisma.$transaction so a partial failure rolls back cleanly.
router.post("/merge", async (req, res) => {
  try {
    const { primaryId, secondaryIds } = req.body;
    if (
      !primaryId ||
      !Array.isArray(secondaryIds) ||
      secondaryIds.length === 0
    ) {
      return res
        .status(400)
        .json({ error: "primaryId and secondaryIds required" });
    }
    const tenantId = req.user.tenantId;
    const userId = req.user?.userId || null;
    const pid = parseInt(primaryId);
    if (!Number.isFinite(pid))
      return res.status(400).json({ error: "Invalid primaryId" });

    const primary = await prisma.contact.findFirst({
      where: { id: pid, tenantId, deletedAt: null },
    });
    if (!primary)
      return res.status(404).json({ error: "Primary contact not found" });

    // Resolve every secondary up-front + tenant-scope guard. A secondary that
    // belongs to another tenant or is a legacy soft-deleted tombstone is
    // skipped (not error), keeping the operation safe to retry.
    const sids = secondaryIds
      .map(Number)
      .filter((n) => Number.isFinite(n) && n !== pid);
    const secondaries = await prisma.contact.findMany({
      where: { id: { in: sids }, tenantId, deletedAt: null },
      select: {
        id: true,
        name: true,
        email: true,
        phone: true,
        company: true,
        title: true,
        aiScore: true,
      },
    });
    if (secondaries.length === 0)
      return res.status(404).json({ error: "No mergeable secondaries" });

    const folded = {};
    const validSecIds = secondaries.map((s) => s.id);

    await prisma.$transaction(async (tx) => {
      // Reassign FKs in bulk across all secondaries at once. updateMany returns
      // {count} per call which we accumulate per relation for the audit row.
      const reassign = async (model, label) => {
        try {
          const r = await tx[model].updateMany({
            where: { contactId: { in: validSecIds } },
            data: { contactId: primary.id },
          });
          folded[label] = (folded[label] || 0) + r.count;
        } catch (_e) {
          // Some relations (e.g. wellness Patient on a generic-vertical
          // tenant) may not have any rows; an updateMany on a non-existent
          // contactId column would throw at the Prisma level, but every
          // model in this list does declare contactId in schema.prisma.
        }
      };
      await reassign("activity", "activities");
      await reassign("deal", "deals");
      await reassign("emailMessage", "emails");
      await reassign("callLog", "callLogs");
      await reassign("task", "tasks");
      await reassign("invoice", "invoices");
      await reassign("expense", "expenses");
      await reassign("contract", "contracts");
      await reassign("estimate", "estimates");
      await reassign("smsMessage", "smsMessages");
      await reassign("whatsAppMessage", "whatsappMessages");
      await reassign("touchpoint", "touchpoints");
      await reassign("project", "projects");
      await reassign("contactAttachment", "attachments");
      await reassign("marketplaceLead", "marketplaceLeads");
      await reassign("chatbotConversation", "chatbotConversations");
      await reassign("booking", "bookings");
      await reassign("surveyResponse", "surveyResponses");
      await reassign("scheduledEmail", "scheduledEmails");
      await reassign("socialMention", "socialMentions");
      await reassign("calendarEvent", "calendarEvents");
      await reassign("voiceSession", "voiceSessions");
      await reassign("webVisitor", "webVisitors");
      await reassign("emailTracking", "emailTrackings");
      await reassign("pushSubscription", "pushSubscriptions");
      await reassign("patient", "patients");
      await reassign("dataExportRequest", "dataExportRequests");

      // Drop the secondaries' SequenceEnrollment rows (folding would violate
      // the per-contact-per-sequence unique constraint). ConsentRecord is
      // left alone — re-pointing it would falsify the legal artefact.
      await tx.sequenceEnrollment.deleteMany({
        where: { contactId: { in: validSecIds } },
      });

      // Backfill missing fields on primary from the most-complete secondary.
      // Take the first non-null per field (deterministic by id order).
      const updates = {};
      for (const sec of secondaries) {
        if (!primary.phone && !updates.phone && sec.phone)
          updates.phone = sec.phone;
        if (!primary.company && !updates.company && sec.company)
          updates.company = sec.company;
        if (!primary.title && !updates.title && sec.title)
          updates.title = sec.title;
        if ((sec.aiScore || 0) > (primary.aiScore || 0))
          updates.aiScore = sec.aiScore;
      }
      if (Object.keys(updates).length > 0) {
        await tx.contact.update({ where: { id: primary.id }, data: updates });
      }

      // Document each fold as a Note activity on the primary (operator-visible
      // in the contact-detail timeline).
      for (const sec of secondaries) {
        await tx.activity.create({
          data: {
            type: "Note",
            description: `Merged contact "${sec.name}" (${sec.email}) into this record`,
            contactId: primary.id,
            userId,
            tenantId,
          },
        });
      }

      // Permanently remove any contact-owned records that were not part of
      // the FK fold above (including legacy portal/travel rows), then delete
      // the duplicate Contact accounts themselves.
      for (const secondaryId of validSecIds) {
        await deleteContactDependents(tx, secondaryId);
      }
      await tx.contact.deleteMany({
        where: { id: { in: validSecIds }, tenantId },
      });
    });

    // Audit row outside the transaction — writeAudit is best-effort and
    // already wrapped in its own try/catch (lib/audit.js).
    await writeAudit("Contact", "MERGE", primary.id, userId, tenantId, {
      mergedIds: validSecIds,
      count: validSecIds.length,
      folded,
      strategy: "hard-delete",
    });

    res.json({
      success: true,
      merged: validSecIds.length,
      primaryId: primary.id,
      mergedIds: validSecIds,
      folded,
      strategy: "hard-delete",
    });
  } catch (err) {
    console.error("[Contacts] Merge error:", err);
    res.status(500).json({ error: "Failed to merge contacts" });
  }
});

// #592 — Dismiss a duplicate group ("not actually duplicates").
//
//   Body: one of —
//     { groupKey: "<sha256-hex>" }                                 OR
//     { primaryId: number, secondaryIds: number[] }   (server derives the key)
//     { contactIds: number[] }                        (server derives the key)
//
// Idempotent: a re-dismiss of an already-dismissed group returns 200 with
// {idempotent: true}. Per-tenant scoped — every contact id is verified to
// belong to req.user.tenantId before we hash and persist the key (otherwise
// a caller could lock down another tenant's groups via guessed ids).
router.post("/duplicates/dismiss", async (req, res) => {
  try {
    const tenantId = req.user.tenantId;
    const userId = req.user?.userId || null;
    let { groupKey, primaryId, secondaryIds, contactIds, reason } =
      req.body || {};

    let ids = [];
    if (Array.isArray(contactIds) && contactIds.length > 0) {
      ids = contactIds.map(Number).filter(Number.isFinite);
    } else if (primaryId && Array.isArray(secondaryIds)) {
      ids = [Number(primaryId), ...secondaryIds.map(Number)].filter(
        Number.isFinite,
      );
    }

    // If the caller passed ids, derive + verify-tenant. If only groupKey was
    // passed we trust the caller (the key was minted by /duplicates/find,
    // which itself filters by tenant).
    if (ids.length > 0) {
      const found = await prisma.contact.findMany({
        where: { id: { in: ids }, tenantId },
        select: { id: true },
      });
      if (found.length !== ids.length) {
        return res
          .status(404)
          .json({ error: "One or more contacts not found in tenant" });
      }
      groupKey = computeDuplicateGroupKey(ids[0], ids.slice(1));
    }
    if (!groupKey || typeof groupKey !== "string" || groupKey.length < 8) {
      return res.status(400).json({ error: "groupKey or contactIds required" });
    }

    // Upsert keeps the first-dismissed-by/createdAt audit-true and makes the
    // operation idempotent on retry.
    const existing = await prisma.dismissedDuplicateGroup.findUnique({
      where: { tenantId_groupKey: { tenantId, groupKey } },
    });
    if (existing) {
      return res.json({
        success: true,
        idempotent: true,
        groupKey,
        dismissedAt: existing.createdAt,
      });
    }
    const row = await prisma.dismissedDuplicateGroup.create({
      data: {
        groupKey,
        contactIds:
          ids.length > 0
            ? ids
                .slice()
                .sort((a, b) => a - b)
                .join(",")
            : "",
        reason:
          reason && typeof reason === "string" ? reason.slice(0, 500) : null,
        dismissedBy: userId,
        tenantId,
      },
    });

    await writeAudit("Contact", "DUPLICATE_DISMISS", null, userId, tenantId, {
      groupKey,
      contactIds: ids,
    });

    res.json({ success: true, groupKey, dismissedAt: row.createdAt });
  } catch (err) {
    console.error("[Contacts] Duplicate dismiss error:", err);
    res.status(500).json({ error: "Failed to dismiss duplicate group" });
  }
});

// ── Contact Attachments ───────────────────────────────────────────
router.get("/:id/attachments", async (req, res) => {
  try {
    const contact = await prisma.contact.findFirst({
      where: { id: parseInt(req.params.id), tenantId: req.user.tenantId },
    });
    if (!contact) return res.status(404).json({ error: "Contact not found" });
    if (!(await canAccessLead(req, contact)))
      return res.status(404).json({ error: "Contact not found" });
    const attachments = await prisma.contactAttachment.findMany({
      where: { contactId: contact.id, tenantId: req.user.tenantId },
      orderBy: { createdAt: "desc" },
    });
    res.json(attachments.map((attachment) => ({
      ...attachment,
      fileUrl: canonicalAttachmentUrl(attachment.fileUrl),
    })));
  } catch (_err) {
    res.status(500).json({ error: "Failed to fetch attachments" });
  }
});

// #176: JSON-only contract — UI sends {filename, fileUrl}. Multipart isn't wired
// (no multer in this router) and is not supported here; document the contract
// rather than crash with a generic 500.
// Generic CRM attachment preview proxy. Keeping the browser request same-origin
// avoids cross-origin PDF viewer restrictions while the file remains stored in
// OCI Object Storage and the attachment row continues to store its OCI URL.
router.get("/:id/attachments/:attachId/preview", async (req, res) => {
  try {
    if (req.user?.vertical !== "generic") {
      return res.status(404).json({ error: "Attachment not found" });
    }
    const contactId = Number.parseInt(req.params.id, 10);
    const attachmentId = Number.parseInt(req.params.attachId, 10);
    if (!Number.isFinite(contactId) || !Number.isFinite(attachmentId)) {
      return res.status(404).json({ error: "Attachment not found" });
    }

    const contact = await prisma.contact.findFirst({
      where: { id: contactId, tenantId: req.user.tenantId },
    });
    if (!contact || !(await canAccessLead(req, contact))) {
      return res.status(404).json({ error: "Attachment not found" });
    }

    const attachment = await prisma.contactAttachment.findFirst({
      where: { id: attachmentId, contactId, tenantId: req.user.tenantId },
    });
    if (!attachment) return res.status(404).json({ error: "Attachment not found" });

    res.setHeader("Content-Type", attachmentContentType(attachment));
    res.setHeader("Content-Disposition", "inline");

    if (s3Service.isLocalUrl(attachment.fileUrl)) {
      const localFile = await s3Service.readLocalFile(attachment.fileUrl);
      if (!localFile) return res.status(404).json({ error: "File not found" });
      return res.send(localFile);
    }

    const objectKey = s3Service.extractKeyFromUrl(attachment.fileUrl);
    if (!objectKey) return res.status(404).json({ error: "File not found" });
    const object = await s3Service.getObjectStream(objectKey);
    if (object.contentLength !== undefined) res.setHeader("Content-Length", object.contentLength);
    return object.stream.pipe(res);
  } catch (error) {
    console.error("GET /contacts/:id/attachments/:attachId/preview failed:", error);
    return res.status(404).json({ error: "File not found" });
  }
});

router.post("/:id/attachments", async (req, res) => {
  try {
    const contactId = parseInt(req.params.id);
    if (!Number.isFinite(contactId)) {
      return res
        .status(400)
        .json({ error: "Invalid contact id", code: "INVALID_ID", field: "id" });
    }
    const contact = await prisma.contact.findFirst({
      where: { id: contactId, tenantId: req.user.tenantId },
    });
    if (!contact) return res.status(404).json({ error: "Contact not found" });

    // Reject multipart up front — no multer wired here, so req.body would be empty.
    const ctype = String(req.headers["content-type"] || "").toLowerCase();
    if (ctype.startsWith("multipart/form-data")) {
      return res.status(400).json({
        error:
          "Multipart upload not supported on this endpoint. POST application/json with {filename, fileUrl}.",
        code: "UNSUPPORTED_CONTENT_TYPE",
        field: "Content-Type",
      });
    }

    const body = req.body || {};
    const { filename, fileUrl, fileSize, mimeType } = body;

    if (!filename || typeof filename !== "string" || !filename.trim()) {
      return res.status(400).json({
        error: "filename is required",
        code: "MISSING_FILENAME",
        field: "filename",
      });
    }
    if (!fileUrl || typeof fileUrl !== "string" || !fileUrl.trim()) {
      return res.status(400).json({
        error: "fileUrl is required",
        code: "MISSING_FILEURL",
        field: "fileUrl",
      });
    }
    const normalizedFileUrl = fileUrl.trim();
    const isGenericLocalUpload = req.user?.vertical === "generic"
      && /^\/api\/uploads\//i.test(normalizedFileUrl);
    if (!/^https?:\/\//i.test(normalizedFileUrl) && !isGenericLocalUpload) {
      return res.status(400).json({
        error: "fileUrl must be an http(s) URL",
        code: "INVALID_FILEURL",
        field: "fileUrl",
      });
    }

    const sizeNum =
      fileSize === undefined || fileSize === null || fileSize === ""
        ? null
        : Number.parseInt(fileSize, 10);
    if (sizeNum !== null && !Number.isFinite(sizeNum)) {
      return res.status(400).json({
        error: "fileSize must be an integer",
        code: "INVALID_FILESIZE",
        field: "fileSize",
      });
    }

    const attachment = await prisma.contactAttachment.create({
      data: {
        filename: filename.trim().slice(0, 255),
        fileUrl: normalizedFileUrl,
        fileSize: sizeNum,
        mimeType:
          mimeType && typeof mimeType === "string"
            ? mimeType.trim().slice(0, 120)
            : null,
        contactId: contact.id,
        tenantId: req.user.tenantId,
      },
    });
    // #179: audit the attachment add — useful for tracking what files have been
    // uploaded against a contact (and by whom).
    await writeAudit(
      "ContactAttachment",
      "CREATE",
      attachment.id,
      req.user.userId,
      req.user.tenantId,
      {
        contactId: contact.id,
        filename: attachment.filename,
        mimeType: attachment.mimeType,
        fileSize: attachment.fileSize,
      },
    );
    res.status(201).json(attachment);
  } catch (err) {
    console.error("POST /contacts/:id/attachments failed:", err);
    res.status(500).json({ error: "Failed to add attachment" });
  }
});

router.delete("/attachments/:attachId", async (req, res) => {
  try {
    const existing = await prisma.contactAttachment.findFirst({
      where: { id: parseInt(req.params.attachId), tenantId: req.user.tenantId },
    });
    if (!existing)
      return res.status(404).json({ error: "Attachment not found" });
    await prisma.contactAttachment.delete({ where: { id: existing.id } });
    // #179: audit the destructive delete (attachments are hard-deleted).
    await writeAudit(
      "ContactAttachment",
      "DELETE",
      existing.id,
      req.user.userId,
      req.user.tenantId,
      {
        contactId: existing.contactId,
        filename: existing.filename,
      },
    );
    res.json({ success: true });
  } catch (_err) {
    res.status(500).json({ error: "Failed to delete attachment" });
  }
});

// Generic CRM lead trash. Deleted rows remain tenant-scoped and can be
// restored regardless of when they were deleted.
router.get('/trash/list', requirePermission('lead_trash', 'read'), async (req, res) => {
  try {
    if (!(await isGenericLeadTenant(req))) return res.status(404).json({ error: 'Not found' });
    const page = Math.max(1, Number.parseInt(req.query.page, 10) || 1);
    const limit = Math.min(100, Math.max(1, Number.parseInt(req.query.limit, 10) || 25));
    const search = String(req.query.search || '').trim().slice(0, 100);
    const deletedFrom = req.query.deletedFrom ? new Date(req.query.deletedFrom) : null;
    const deletedBefore = req.query.deletedBefore ? new Date(req.query.deletedBefore) : null;
    if ((deletedFrom && Number.isNaN(deletedFrom.getTime())) ||
        (deletedBefore && Number.isNaN(deletedBefore.getTime())) ||
        (deletedFrom && deletedBefore && deletedFrom >= deletedBefore)) {
      return res.status(400).json({ error: 'Invalid deletion date range', code: 'INVALID_DATE_RANGE' });
    }
    const viewAllLeads = await canViewAllLeads(req);
    const where = {
      tenantId: req.user.tenantId,
      deletedAt: { not: null, ...(deletedFrom ? { gte: deletedFrom } : {}), ...(deletedBefore ? { lt: deletedBefore } : {}) },
      ...(search ? { OR: [
        { name: { contains: search } }, { email: { contains: search } },
        { phone: { contains: search } }, { company: { contains: search } },
      ] } : {}),
      ...(!viewAllLeads ? { assignedToId: req.user.userId } : {}),
    };
    const groupEmail = req.query.groupEmail === '1';
    const include = {
      assignedTo: { select: { id: true, name: true, email: true } },
      createdBy: { select: { id: true, name: true, email: true } },
      updatedBy: { select: { id: true, name: true, email: true } },
      webFormSubmissions: {
        select: { id: true, payloadJson: true, sourceUrl: true, submittedAt: true, webForm: { select: { id: true, name: true } } },
        orderBy: { submittedAt: 'desc' }, take: 1,
      },
      touchpoints: {
        select: { id: true, source: true, medium: true, utmCampaign: true, utmTerm: true,
          utmContent: true, url: true, landingPage: true, timestamp: true },
        orderBy: { timestamp: 'desc' }, take: 1,
      },
    };
    if (groupEmail) {
      const [groups, ungroupedCount, leadTotal] = await Promise.all([
        prisma.contact.groupBy({ by: ['email'], where: { ...where, email: { not: null } },
          _max: { deletedAt: true }, orderBy: [{ _max: { deletedAt: 'desc' } }, { email: 'asc' }] }),
        prisma.contact.count({ where: { ...where, email: null } }),
        prisma.contact.count({ where }),
      ]);
      const offset = (page - 1) * limit;
      const emails = groups.slice(offset, offset + limit).map((group) => group.email);
      const ungroupedOffset = Math.max(0, offset - groups.length);
      const ungroupedTake = Math.max(0, Math.min(limit - emails.length, ungroupedCount - ungroupedOffset));
      const ungroupedIds = ungroupedTake ? (await prisma.contact.findMany({
        where: { ...where, email: null }, select: { id: true },
        orderBy: [{ deletedAt: 'desc' }, { id: 'desc' }], skip: ungroupedOffset, take: ungroupedTake,
      })).map((lead) => lead.id) : [];
      const rows = emails.length || ungroupedIds.length ? await prisma.contact.findMany({
        where: { ...where, AND: [{ OR: [
          ...(emails.length ? [{ email: { in: emails } }] : []),
          ...(ungroupedIds.length ? [{ id: { in: ungroupedIds } }] : []),
        ] }] }, include, orderBy: [{ deletedAt: 'desc' }, { id: 'desc' }],
      }) : [];
      const withFields = await attachLeadCustomFieldsBatch(serializeContactTagsBatch(rows, true), req.user.tenantId);
      const byEmail = new Map();
      for (const lead of withFields) {
        if (!lead.email) continue;
        const key = lead.email.toLowerCase();
        if (!byEmail.has(key)) byEmail.set(key, []);
        byEmail.get(key).push(lead);
      }
      const items = emails.flatMap((email) => {
        const members = byEmail.get(email.toLowerCase()) || [];
        return members.length ? [{ ...members[0], emailGroupChildren: members.slice(1) }] : [];
      });
      items.push(...withFields.filter((lead) => !lead.email && ungroupedIds.includes(lead.id)));
      return res.json({ items, total: groups.length + ungroupedCount, leadTotal, page, limit });
    }
    const [items, total] = await Promise.all([
      prisma.contact.findMany({
        where, orderBy: { deletedAt: 'desc' }, skip: (page - 1) * limit, take: limit,
        include,
      }),
      prisma.contact.count({ where }),
    ]);
    const withFields = await attachLeadCustomFieldsBatch(serializeContactTagsBatch(items, true), req.user.tenantId);
    return res.json({ items: withFields, total, page, limit });
  } catch (error) {
    console.error('[contacts.trash]', error);
    return res.status(500).json({ error: 'Failed to load lead trash' });
  }
});

router.post('/trash/:id/restore', requirePermission('lead_trash', 'update'), async (req, res) => {
  try {
    if (!(await isGenericLeadTenant(req))) return res.status(404).json({ error: 'Not found' });
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id < 1) return res.status(400).json({ error: 'Invalid lead ID' });
    const deleted = await prisma.contact.findFirst({ where: { id, tenantId: req.user.tenantId, deletedAt: { not: null } } });
    if (!deleted || !(await canAccessLead(req, deleted))) return res.status(404).json({ error: 'Deleted lead not found' });
    await prisma.contact.update({ where: { id: deleted.id }, data: { deletedAt: null } });
    await writeAudit('Contact', 'RESTORE', deleted.id, req.user.userId, req.user.tenantId);
    return res.json({ restored: true, merged: false, contactId: deleted.id });
  } catch (error) {
    console.error('[contacts.trash.restore]', error);
    return res.status(500).json({ error: 'Failed to restore lead' });
  }
});

// Permanently delete a contact and its contact-owned records. Legacy rows
// with deletedAt set are handled by this same path, so an old soft-deleted
// account cannot block a future registration using the same email.
router.delete("/:id", requireContactOrLeadDelete, async (req, res) => {
  try {
    const genericLeadTenant = await isGenericLeadTenant(req);
    const existing = await prisma.contact.findFirst({
      where: { id: parseInt(req.params.id), tenantId: req.user.tenantId },
    });
    if (!existing) return res.status(404).json({ error: "Contact not found" });
    if (!(await canAccessLead(req, existing))) {
      return res.status(404).json({ error: "Contact not found" });
    }
    if (existing.deletedAt && genericLeadTenant) {
      return res.status(404).json({ error: "Contact not found" });
    }
    await writeAudit(
      "Contact",
      genericLeadTenant ? "SOFT_DELETE" : "HARD_DELETE",
      existing.id,
      req.user?.userId || null,
      req.user.tenantId,
      {
        contactId: existing.id,
        name: existing.name,
        email: existing.email,
        company: existing.company,
        status: existing.status,
        assignedToId: existing.assignedToId,
      },
    );
    require("../lib/eventBus").safeEmitEvent("account.deleted", {
      contactId: existing.id,
      recipientEmail: existing.email,
      recipientName: existing.name,
      subBrand: existing.subBrand || null,
    }, req.user.tenantId, "Admin contact deletion");
    if (genericLeadTenant) {
      await prisma.contact.update({ where: { id: existing.id }, data: { deletedAt: new Date() } });
    } else {
      await hardDeleteContact(prisma, existing.id);
    }

    // [GP-CRM integration] Keep the existing partner event contract so
    // external caller-ID caches can evict the deleted contact. The row is
    // already gone; deletedAt is only an explicit deletion marker in the
    // outbound event payload.
    try {
      const { deliverWebhooks } = require("../lib/webhookDelivery");
      await deliverWebhooks(
        "contact.updated",
        {
          id: existing.id,
          name: existing.name,
          phone: genericLeadTenant
            ? normalizeGenericWebhookPhone(existing.phone)
            : normalizePhoneForRequest(req, existing.phone),
          email: existing.email,
          status: existing.status,
          assignedToId: existing.assignedToId,
          deletedAt: new Date(),
          tenantId: req.user.tenantId,
        },
        req.user.tenantId,
      );
    } catch (_e) {
      /* webhook delivery is fire-and-forget */
    }
    res.json({ id: existing.id, deleted: true, hardDeleted: !genericLeadTenant });
  } catch (err) {
    console.error("[contacts] delete contact error:", err);
    if (err?.code === "P2003" || err?.code === "P2014") {
      return res.status(409).json({
        error: "This lead is linked to records that must be kept. Review the linked records before deleting it.",
        code: "CONTACT_HAS_PROTECTED_RECORDS",
      });
    }
    res.status(500).json({ error: "Failed to delete contact", code: "CONTACT_DELETE_FAILED" });
  }
});

// Hard-delete policy: restoration is no longer available. A deleted contact
// must be registered/created again as a fresh account.
router.post(
  "/:id/restore",
  roleOrWellnessPermissionForSharedRoute(
    ["ADMIN"],
    [{ module: "leads", action: "delete" }],
  ),
  async (_req, res) => {
  res.status(410).json({
    error: "Deleted contacts cannot be restored. Create a new contact instead.",
    code: "CONTACT_RESTORE_UNAVAILABLE",
  });
});

module.exports = router;
