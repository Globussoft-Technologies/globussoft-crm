// "Customize table" column-visibility picker (Freshsales-style) — generic
// and travel verticals, ENFORCED HERE (not just by the frontend never rendering
// the button) — see the vertical-check middleware below. Personal
// PER-USER preference: any authenticated role (USER/MANAGER/ADMIN) can
// choose which columns show in their OWN view of the Leads/Contacts table
// — this is deliberately not admin-gated the way Lead Field DEFINITIONS
// are, since two teammates are allowed to see different column layouts.
//
// The available-column LIST is computed here, not hardcoded on the
// frontend: built-in columns (fixed per tableKey) + this tenant's
// LeadCustomFieldDefinition rows (prefixed "cf_" to keep the two namespaces
// from ever colliding). A column the user previously chose that no longer
// exists (e.g. its custom field was deleted) is silently dropped from
// `visible` on read rather than erroring — the preference row itself is
// only rewritten on the next explicit save, so this is a read-time filter,
// not a destructive fix-up.

const express = require("express");
const router = express.Router();
const prisma = require("../lib/prisma");
const { verifyToken } = require("../middleware/auth");

router.use(verifyToken);

// Vertical support is enforced server-side (not just by the frontend never
// rendering the "Customize table" button) — a direct API call from an
// unsupported tenant is rejected rather than silently answered. Mirrors
// the tenant.vertical lookup pattern used elsewhere (e.g. routes/contacts.js).
router.use(async (req, res, next) => {
  try {
    const tenant = await prisma.tenant.findUnique({
      where: { id: req.user.tenantId },
      select: { vertical: true },
    });
    const vertical = tenant?.vertical || "";
    if (!tenant || !["generic", "travel"].includes(vertical)) {
      return res.status(403).json({
        error: "Column customization is only available for the generic and travel CRM verticals",
        code: "GENERIC_VERTICAL_ONLY",
      });
    }
    res.locals.tenantVertical = vertical;
    next();
  } catch (err) {
    console.error("[table-column-prefs] vertical-check error:", err && err.message);
    res.status(500).json({ error: "Failed to verify tenant vertical" });
  }
});

const VALID_TABLE_KEYS = new Set(["leads", "contacts", "leadTrash"]);
function normalizeVisibleColumnsForTable(visible, available) {
  const availableColumns = Array.isArray(available) ? available : [];
  const availableKeys = new Set(availableColumns.map((column) => column.key));
  const unique = [];
  for (const rawKey of Array.isArray(visible) ? visible : []) {
    const key = String(rawKey);
    if (availableKeys.has(key) && !unique.includes(key)) unique.push(key);
  }
  const lockedKeys = availableColumns
    .filter((column) => column.lockedVisible)
    .map((column) => column.key);
  const firstLocked = lockedKeys.includes("name") ? ["name"] : [];
  const middle = unique.filter((key) => !lockedKeys.includes(key));
  const trailingLocked = lockedKeys.filter((key) => key !== "name");
  return [...firstLocked, ...middle, ...trailingLocked];
}
// Built-in columns per table — key + label. Kept in one place so the
// frontend doesn't need to hardcode its own copy; the API is the source of
// truth for "what columns exist" (custom fields are tenant-specific and
// can't be hardcoded anywhere).
const BUILTIN_COLUMNS = {
  leads: [
    { key: "name", label: "Name", lockedVisible: true }, // always shown — the row's identity, hiding it would leave no way to tell rows apart
    {
      key: "id",
      label: "Lead ID",
      webhookField: "contactId",
      filterField: "id",
      filterKind: "number",
    },
    { key: "email", label: "Email" },
    { key: "phone", label: "Phone" },
    { key: "whatsappPhone", label: "WhatsApp Number" },
    { key: "company", label: "Company" },
    { key: "aiScore", label: "Lead Score" },
    { key: "source", label: "Source" },
    { key: "webForm", label: "Web Form" },
    { key: "medium", label: "Medium" }, // Contact.medium — web-form Medium, kept separate from Source
    { key: "location", label: "Location" },
    { key: "pickupLocation", label: "Pickup Location" },
    { key: "plotAssign", label: "Plot Assign" },
    { key: "overallPickupStatus", label: "Overall Status" },
    { key: "tags", label: "Tags" },
    { key: "assignedTo", label: "Sales owner" },
    { key: "createdAt", label: "Created" },
    { key: "createdBy", label: "Created By", webhookField: "createdBy" },
    { key: "updatedBy", label: "Updated By", webhookField: "updatedBy" },
    { key: "campaign", label: "Callified Campaign" },
    { key: "callStatus", label: "Call Status" },
    { key: "callifiedAi", label: "Callified AI call" },
    { key: "callifiedScore", label: "Callified Score" },
    // Extended Freshsales-parity set — every entry below is backed by a
    // real Contact column (or a pure derivation of one, see firstName /
    // lastName), so the Leads table can actually render it. Fields with no
    // backing store (UTM params, FBP/FBC, addresses, subscription flags,
    // lifecycle/lost-reason, sequence membership, …) are intentionally NOT
    // listed — an unrenderable picker entry is worse than a missing one.
    // Tenants that need those should define them via Settings > Lead
    // Fields, which surface here automatically as cf_* columns.
    { key: "status", label: "Status" }, // Contact.status
    { key: "title", label: "Job Title" }, // Contact.title (inline-editable)
    { key: "firstName", label: "First Name" }, // derived: first token of Contact.name
    { key: "lastName", label: "Last Name" }, // derived: remainder of Contact.name
    { key: "website", label: "Website URL" }, // Contact.website
    { key: "linkedin", label: "LinkedIn" }, // Contact.linkedin
    { key: "industry", label: "Service Type" }, // Contact.industry
    { key: "companySize", label: "No Of Employee" }, // Contact.companySize — same data as the web-form No Of Employee field
    { key: "subBrand", label: "Sub-brand" }, // Contact.subBrand — the web-form Sub-brand field writes here even on generic tenants
    { key: "note", label: "Note" }, // Contact.note (conversation-summary narrative)
    { key: "stateCode", label: "State" }, // Contact.stateCode (ISO 3166-2, e.g. IN-KA)
    { key: "lastUpdated", label: "Last Updated" }, // Contact.updatedAt
    // Web-form parity set — every entry is a real Contact column, so the
    // Customize-table picker offers the same data as the web-form Add-field
    // list (labels match the web-form field labels).
    { key: "firstTouchSource", label: "First Touch Source" }, // Contact.firstTouchSource
    { key: "lastTouchSource", label: "Last Touch Source" }, // Contact.lastTouchSource
    { key: "pageUrl", label: "Page URL" },
    { key: "pageTitle", label: "Page Title" },
    { key: "pageSource", label: "Page Source" },
    { key: "referrerUrl", label: "Referrer URL" },
    { key: "landingPageUrl", label: "Landing Page URL" },
    { key: "currentDomain", label: "Current Domain" },
    { key: "formName", label: "Form Name / ID" },
    { key: "utm_source", label: "UTM Source" },
    { key: "utm_medium", label: "UTM Medium" },
    { key: "utm_campaign", label: "UTM Campaign" },
    { key: "utm_id", label: "UTM ID" },
    { key: "utm_term", label: "UTM Term" },
    { key: "utm_content", label: "UTM Content" },
    { key: "gclid", label: "Google Click ID" },
    { key: "gbraid", label: "Google Braid ID" },
    { key: "wbraid", label: "Google Wbraid ID" },
    { key: "fbclid", label: "Meta Click ID" },
    { key: "fbc", label: "Meta Click Cookie" },
    { key: "fbp", label: "Meta Browser ID" },
    { key: "campaign_id", label: "Campaign ID" },
    { key: "adset_id", label: "Ad Set ID" },
    { key: "ad_id", label: "Ad ID" },
    { key: "campaign_name", label: "Campaign Name" },
    { key: "adset_name", label: "Ad Set Name" },
    { key: "ad_name", label: "Ad Name" },
    { key: "placement", label: "Placement" },
    { key: "site_source_name", label: "Site Source Name" },
    { key: "submittedAt", label: "Submission Timestamp" },
    { key: "browser", label: "Browser" },
    { key: "operatingSystem", label: "Operating System" },
    { key: "deviceType", label: "Device Type" },
    { key: "treatmentOfInterest", label: "Treatment Of Interest" }, // Contact.treatmentOfInterest
    { key: "birthDate", label: "Birth Date" }, // Contact.birthDate (DateTime)
    { key: "anniversary", label: "Anniversary" }, // Contact.anniversary (DateTime)
    { key: "gst", label: "GSTIN" }, // Contact.gst
    { key: "billingStateCode", label: "Billing State Code" }, // Contact.billingStateCode
    { key: "actions", label: "Actions", lockedVisible: true }, // row actions — always shown, listed so the picker documents it
  ],
  contacts: [
    { key: "name", label: "Name", lockedVisible: true },
    { key: "email", label: "Email" },
    { key: "phone", label: "Phone" },
    { key: "company", label: "Company" },
    { key: "aiScore", label: "Lead Score" },
    { key: "status", label: "Status" },
    { key: "assignedTo", label: "Assigned To" },
    { key: "createdAt", label: "Created" },
  ],
};

// Travel gets its own built-in catalog. Reusing the generic catalog here would
// expose generic attribution and Callified fields in the Travel table and
// would let stale preferences bring those keys back into the picker.
const TRAVEL_BUILTIN_COLUMNS = {
  leads: [
    { key: "name", label: "Name", lockedVisible: true },
    { key: "email", label: "Email" },
    { key: "phone", label: "Phone" },
    { key: "company", label: "Category" },
    { key: "aiScore", label: "Lead Score" },
    { key: "source", label: "Source" },
    { key: "tags", label: "Tags" },
    { key: "assignedTo", label: "Assigned To" },
    { key: "createdAt", label: "Created" },
    { key: "actions", label: "Actions", lockedVisible: true },
  ],
  contacts: [
    { key: "name", label: "Name", lockedVisible: true },
    { key: "email", label: "Email" },
    { key: "phone", label: "Phone" },
    { key: "company", label: "Category" },
    { key: "aiScore", label: "Lead Score" },
    { key: "status", label: "Status" },
    { key: "assignedTo", label: "Assigned To" },
    { key: "createdAt", label: "Created" },
    { key: "actions", label: "Actions", lockedVisible: true },
  ],
};

function getBuiltinColumns(tableKey, vertical) {
  if (tableKey === "leadTrash" && vertical === "generic") {
    return [...BUILTIN_COLUMNS.leads.filter((column) => column.key !== "actions"),
      { key: "deletedAt", label: "Deleted on" }];
  }
  return (vertical === "travel" ? TRAVEL_BUILTIN_COLUMNS : BUILTIN_COLUMNS)[tableKey] || [];
}

function getDefaultVisibleColumns(tableKey, vertical) {
  if (tableKey === "leadTrash" && vertical === "generic") {
    return ["name", "phone", "email", "company", "status", "deletedAt"];
  }
  // Generic Leads starts with the compact calling-focused layout requested by
  // the CRM team. The broader catalog remains available through the picker.
  if (vertical === "generic" && tableKey === "leads") {
    return [
      "name", "phone", "email", "status", "campaign", "callStatus", "callifiedAi",
      "callifiedScore", "source", "webForm", "createdAt", "lastUpdated",
      "actions",
    ];
  }
  return getBuiltinColumns(tableKey, vertical).map((c) => c.key);
}

const PREVIOUS_GENERIC_LEADS_DEFAULT = [
  "name", "phone", "email", "campaign", "callStatus", "callifiedAi",
  "callifiedScore", "source", "webForm", "createdAt", "lastUpdated", "actions",
];

const CUSTOM_FIELD_KEY_PREFIX = "cf_";
const CUSTOM_FIELD_FILTER_KIND = {
  date: "date",
  number: "number",
  checkbox: "boolean",
};

async function getAvailableColumns(tableKey, tenantId, vertical) {
  const builtin = getBuiltinColumns(tableKey, vertical);
  // Custom fields apply to both Leads and Contacts tables (a Lead is just a
  // Contact row) — same field set surfaces as extra optional columns in both.
  const customDefs = await prisma.leadCustomFieldDefinition.findMany({
    where: { tenantId },
    orderBy: [{ displayOrder: "asc" }, { id: "asc" }],
  });
  const canonicalAuditKeys = new Set(["createdby", "updatedby"]);
  const custom = customDefs.filter((f) => !(
    vertical === "generic" && canonicalAuditKeys.has(String(f.fieldKey || "").replace(/[^a-z0-9]/gi, "").toLowerCase())
  )).map((f) => ({
    key: `${CUSTOM_FIELD_KEY_PREFIX}${f.fieldKey}`,
    label: f.label,
    // Workflow webhook payloads use the definition fieldKey directly.
    webhookField: f.fieldKey,
    // Filtering addresses custom fields by their tenant-scoped definition
    // id. Returning that key with the column catalog keeps Customize Table
    // and Filter By in lockstep without relying on a second request.
    filterField: `custom_${f.id}`,
    filterKind: CUSTOM_FIELD_FILTER_KIND[f.fieldType] || "text",
  }));
  return [...builtin, ...custom];
}

// GET /api/table-column-prefs/:tableKey — this user's saved column
// visibility + order, plus the full available-column list to render the
// picker from. No saved row yet → every builtin column defaults visible
// (matches "table works sensibly on first load, no configuration required").
router.get("/:tableKey", async (req, res) => {
  try {
    const { tableKey } = req.params;
    if (!VALID_TABLE_KEYS.has(tableKey)) {
      return res.status(400).json({ error: `tableKey must be one of: ${[...VALID_TABLE_KEYS].join(", ")}` });
    }
    if (tableKey === "leadTrash" && res.locals.tenantVertical !== "generic") {
      return res.status(403).json({ error: "Lead Trash is only available for generic CRM" });
    }

    const available = await getAvailableColumns(tableKey, req.user.tenantId, res.locals.tenantVertical);
    const pref = await prisma.tableColumnPreference.findUnique({
      where: { userId_tableKey: { userId: req.user.userId, tableKey } },
    });

    let visible;
    if (pref) {
      let saved = [];
      try {
        saved = JSON.parse(pref.visibleJson);
      } catch (_e) {
        saved = [];
      }
      // Drop any saved key that no longer exists (deleted custom field) —
      // read-time filter only, doesn't rewrite the stored preference.
      visible = normalizeVisibleColumnsForTable(saved, available);
      if (tableKey === "leads" && res.locals.tenantVertical === "generic" &&
          JSON.stringify(visible) === JSON.stringify(PREVIOUS_GENERIC_LEADS_DEFAULT)) {
        visible = getDefaultVisibleColumns(tableKey, res.locals.tenantVertical);
      }
    } else {
      // First-ever load for this user/table — default to every builtin
      // column visible, no custom-field columns (opt-in, matches the
      // "columns not shown in table" bucket in the Freshsales reference UI).
      visible = getDefaultVisibleColumns(tableKey, res.locals.tenantVertical);
    }

    res.json({ availableColumns: available, visible });
  } catch (err) {
    console.error("[table-column-prefs] get error:", err && err.message);
    res.status(500).json({ error: "Failed to load column preferences" });
  }
});

// PUT /api/table-column-prefs/:tableKey — save this user's chosen visible
// columns (array of keys, in display order). Upserts — one row per
// (user, tableKey), overwritten in place rather than accumulating history.
router.put("/:tableKey", async (req, res) => {
  try {
    const { tableKey } = req.params;
    if (!VALID_TABLE_KEYS.has(tableKey)) {
      return res.status(400).json({ error: `tableKey must be one of: ${[...VALID_TABLE_KEYS].join(", ")}` });
    }
    if (tableKey === "leadTrash" && res.locals.tenantVertical !== "generic") {
      return res.status(403).json({ error: "Lead Trash is only available for generic CRM" });
    }
    const { visible } = req.body || {};
    if (!Array.isArray(visible)) {
      return res.status(400).json({ error: "visible must be an array of column keys" });
    }

    const available = await getAvailableColumns(tableKey, req.user.tenantId, res.locals.tenantVertical);
    const cleanVisible = normalizeVisibleColumnsForTable(visible, available);

    // Locked columns (identity `name`, always-on `actions`) can't be hidden —
    // silently restore them if the caller's payload dropped them, rather
    // than rejecting the whole save. `name` stays first; any other locked
    // column is appended in catalog order (matches the table layout).
    await prisma.tableColumnPreference.upsert({
      where: { userId_tableKey: { userId: req.user.userId, tableKey } },
      create: {
        userId: req.user.userId,
        tenantId: req.user.tenantId,
        tableKey,
        visibleJson: JSON.stringify(cleanVisible),
      },
      update: { visibleJson: JSON.stringify(cleanVisible) },
    });

    res.json({ visible: cleanVisible });
  } catch (err) {
    console.error("[table-column-prefs] put error:", err && err.message);
    res.status(500).json({ error: "Failed to save column preferences" });
  }
});

module.exports = router;
module.exports.getAvailableColumns = getAvailableColumns;
module.exports.getDefaultVisibleColumns = getDefaultVisibleColumns;
module.exports.normalizeVisibleColumnsForTable = normalizeVisibleColumnsForTable;
