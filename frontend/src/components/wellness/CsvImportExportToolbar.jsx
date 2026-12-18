import { formatDateTime, formatGenericCrmDateTime } from '../../utils/date';
// Issue #816 - Reusable CSV import / export toolbar for wellness list pages.

// Renders two header-level buttons:
//   Export CSV -> GET /api/wellness/csv/:entity/export<filters>
//                    Downloads the filtered current view as CSV.
//   Import CSV -> opens a modal with: template download, file picker,
//                    client-side preview, validation, error report.

// Props:
//   entity     - string (services | packages | products | customers | bookings)
//   filters    - object whose keys become querystring params on /export.
//                Mirrors whatever the parent page already filters by.
//   label      - optional plain-English entity label for the modal header
//                (defaults to titlecased entity name).
//   onImported - optional () => void callback fired AFTER a successful sync
//                import completes, so the parent can refresh its list.
//   allowImport - default true. Pass false when the caller can read/export but
//                not write, so the toolbar renders export-only instead of an
//                Import button that would 403 on submit.

// Auth: piggy-backs on fetchApi's Bearer-token plumbing. Export uses a manual
// fetch to honor the Authorization header on the blob download; the
// "<a href=...>" path would skip the header and 401.

import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Upload, Download, X, FileText, AlertTriangle, CheckCircle2, ChevronDown, Eye, EyeOff, Search } from "lucide-react";
import { fetchApi, getAuthToken } from "../../utils/api";
import { useNotify } from "../../utils/notify";
import { sanitizeGenericCrmPhoneInput, validateGenericCrmPhone } from "../../utils/genericCrmPhoneValidation";
import { useGenericLeadStatuses } from "../../hooks/useGenericLeadStatuses";
import { usePermissions } from "../../hooks/usePermissions";
import LeadStatusManager from "../LeadStatusManager";

const ENTITY_LABELS = {
  services: "Services",
  packages: "Packages",
  products: "Drugs / Products",
  "product-categories": "Product Categories",
  "inventory-products": "Products",
  "auto-consumption-rules": "Auto-consumption rules",
  customers: "Patients",
  bookings: "Bookings",
};

// Mime + extension lookup for the supported formats.
const FORMAT_META = {
  csv: { label: "CSV", ext: "csv" },
  xlsx: { label: "Excel (XLSX)", ext: "xlsx" },
};

const DROPDOWN_VIEWPORT_GUTTER = 8;
const DROPDOWN_GAP = 4;

const getViewportDropdownPosition = (anchorRef, preferredWidth) => {
  if (typeof window === "undefined" || !anchorRef?.current) return null;
  const rect = anchorRef.current.getBoundingClientRect();
  const viewportWidth = document.documentElement?.clientWidth || window.innerWidth;
  const viewportHeight = window.innerHeight;
  const width = Math.min(
    preferredWidth,
    Math.max(0, viewportWidth - DROPDOWN_VIEWPORT_GUTTER * 2),
  );
  const left = Math.max(
    DROPDOWN_VIEWPORT_GUTTER,
    Math.min(
      rect.right - width,
      viewportWidth - width - DROPDOWN_VIEWPORT_GUTTER,
    ),
  );
  const estimatedHeight = 84;
  const spaceBelow = viewportHeight - rect.bottom - DROPDOWN_GAP - DROPDOWN_VIEWPORT_GUTTER;
  const spaceAbove = rect.top - DROPDOWN_GAP - DROPDOWN_VIEWPORT_GUTTER;
  const openAbove = spaceBelow < estimatedHeight && spaceAbove > spaceBelow;

  return {
    position: "fixed",
    left,
    top: openAbove ? undefined : rect.bottom + DROPDOWN_GAP,
    bottom: openAbove ? viewportHeight - rect.top + DROPDOWN_GAP : undefined,
    width,
    maxWidth: `calc(100vw - ${DROPDOWN_VIEWPORT_GUTTER * 2}px)`,
    boxSizing: "border-box",
  };
};

const modalCloseButtonStyle = {
  width: 38,
  height: 38,
  display: "inline-flex",
  alignItems: "center",
  justifyContent: "center",
  flexShrink: 0,
  border: "1px solid rgba(148, 163, 184, 0.45)",
  borderRadius: 10,
  background: "#e5e7eb",
  color: "#1f2937",
  cursor: "pointer",
  padding: 0,
  boxShadow: "0 1px 3px rgba(15, 23, 42, 0.16)",
};

const genericModalCloseButtonStyle = {
  border: "1px solid var(--border-color)",
  background: "var(--subtle-bg)",
  color: "var(--text-primary)",
  boxShadow: "none",
};

const IMPORT_FIELD_TYPE_OPTIONS = [
  { value: "text", label: "Text field" },
  { value: "textarea", label: "Textarea" },
  { value: "number", label: "Number" },
  { value: "date", label: "Date" },
  { value: "dropdown", label: "Dropdown" },
  { value: "radio", label: "Radio" },
  { value: "multiselect", label: "Multi-select" },
  { value: "checkbox", label: "Checkbox" },
  { value: "url", label: "URL" },
];

const AUTOMATIC_CRM_FIELD_KEYS = new Set([
  "pageUrl",
  "pageTitle",
  "pageSource",
  "referrerUrl",
  "landingPageUrl",
  "currentDomain",
  "formName",
  "utm_source",
  "utm_medium",
  "utm_campaign",
  "utm_term",
  "utm_content",
  "gclid",
  "fbclid",
  "fbc",
  "fbp",
  "submittedAt",
  "browser",
  "operatingSystem",
  "deviceType",
  "createdAt",
  "lastUpdated",
  "webForm",
  "actions",
  "campaign",
  "callStatus",
  "callifiedAi",
  "callifiedScore",
]);

export const formatImportedLeadTimestamp = (column, value, timeZone, leadRow = null) => {
  const heading = String(column).trim();
  const savedValue = /^(created\s*at|createdAt)$/i.test(heading)
    ? leadRow?.currentCreatedAt
    : /^(last\s*updated|updatedAt)$/i.test(heading) ? leadRow?.currentUpdatedAt : null;
  const raw = String(savedValue || value || '').trim();
  if (!raw || !/^(created\s*at|createdAt|last\s*updated|updatedAt)$/i.test(heading)) return raw;
  const normalized = raw.replace(/^(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}:\d{2}) UTC$/i, '$1T$2Z');
  const date = new Date(normalized);
  return Number.isNaN(date.getTime()) ? raw : formatGenericCrmDateTime(date, timeZone);
};

export const importReportBaseName = (fileName, genericCrm) => {
  const base = String(fileName || "import").replace(/\.[^.]+$/, "");
  if (!genericCrm) return base;
  return /^contacts/i.test(base) ? base.replace(/^contacts/i, "leads") : /^leads/i.test(base) ? base : `leads-${base}`;
};

const normalizeFieldType = (fieldType) => (
  IMPORT_FIELD_TYPE_OPTIONS.some((option) => option.value === fieldType) ? fieldType : "text"
);

// Keep this in sync with backend/routes/lead_custom_fields.js. Generic lead
// imports create a custom field for an unmapped spreadsheet header, so a
// header such as "12006225923" must be rejected before that API call rather
// than surfacing the backend's less actionable INVALID_FIELD_KEY response.
const canDeriveLeadFieldKey = (label) => {
  const normalizedLabel = String(label || "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "");
  // These headers are native CRM aliases. If an exact native field is not
  // available in the mapping catalog, leave them unchecked rather than
  // proposing a custom field that would shadow the native import mapping.
  if (["mobile", "mobilenumber", "mobilephone", "workphone", "workmobile", "phonenumber", "jobtitle"].includes(normalizedLabel)) return false;
  const key = String(label || "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 50);
  return /^[a-z][a-z0-9_]{0,49}$/.test(key);
};

const normalizeMappingIdentity = (value) => String(value || "")
  .trim()
  .normalize("NFKC")
  .toLocaleLowerCase("en-US")
  .replace(/^cf_/, "")
  .replace(/[^a-z0-9]+/g, "");

const getProtectedSystemImportField = (value) => {
  if (/^cf_/i.test(String(value || "").trim())) return null;
  const identity = normalizeMappingIdentity(value);
  if (["action", "actions"].includes(identity)) {
    return {
      name: "Action",
      message: "Actions is a system-managed CRM field. Create a custom field with a different name to store these imported values.",
      suggestedLabel: "Imported action",
    };
  }
  if (["id", "leadid"].includes(identity)) {
    return {
      name: "Lead ID",
      message: "Lead ID is a system-managed CRM field. Create a custom field with a different name to store these imported values.",
      suggestedLabel: "Imported lead ID",
    };
  }
  return null;
};

const parseCsvReport = (text) => {
  const rows = [];
  let row = [];
  let value = "";
  let quoted = false;
  for (let index = 0; index < text.length; index += 1) {
    const character = text[index];
    if (character === '"') {
      if (quoted && text[index + 1] === '"') {
        value += '"';
        index += 1;
      } else {
        quoted = !quoted;
      }
    } else if (character === "," && !quoted) {
      row.push(value);
      value = "";
    } else if ((character === "\n" || character === "\r") && !quoted) {
      if (character === "\r" && text[index + 1] === "\n") index += 1;
      row.push(value);
      if (row.some((cell) => cell !== "")) rows.push(row);
      row = [];
      value = "";
    } else {
      value += character;
    }
  }
  if (value || row.length) {
    row.push(value);
    if (row.some((cell) => cell !== "")) rows.push(row);
  }
  const headers = rows.shift() || [];
  return rows.map((cells) => Object.fromEntries(headers.map((header, index) => [header, cells[index] || ""])));
};

const normalizeImportErrorRows = (value) => {
  if (Array.isArray(value)) return value;
  if (typeof value !== "string") return [];
  try {
    const parsed = JSON.parse(value);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
};

const importLeadValues = (contact) => {
  if (contact?.importData && typeof contact.importData === "object" && !Array.isArray(contact.importData)) {
    return contact.importData;
  }
  return Object.fromEntries(
    Object.entries(contact || {}).filter(([key]) => !["action", "reason", "importData"].includes(key)),
  );
};

const genericImportActionRows = (item, action) => {
  const contacts = normalizeImportErrorRows(item?.contacts);
  const classifiedRows = contacts.filter((contact) => contact?.action === action);
  if (classifiedRows.length) return classifiedRows.map(importLeadValues);

  // Older Generic CRM history rows did not persist the per-row action. When
  // the import result contains only one successful action, its saved rows can
  // still be attributed safely to that Created or Updated count.
  const created = Number(item?.inserted || 0);
  const updated = Number(item?.updated || 0);
  const isSingleActionImport = (action === "created" && created > 0 && updated === 0)
    || (action === "updated" && updated > 0 && created === 0);
  return isSingleActionImport ? contacts.map(importLeadValues) : [];
};

const importDetailColumns = (item, rows) => {
  const savedColumns = Array.isArray(item?.columns) ? item.columns : [];
  const contactColumns = normalizeImportErrorRows(item?.contacts).flatMap((contact) => Object.keys(importLeadValues(contact)));
  const rowColumns = rows.flatMap((row) => Object.keys(row || {}));
  return [...new Set([...savedColumns, ...contactColumns, ...rowColumns].filter(Boolean))];
};

const makeStableImportHeaders = (rawHeaders, rows) => {
  const used = new Set();
  return rawHeaders.map((rawHeader, index) => {
    const hasValue = rows.some((cells) => String(cells?.[index] ?? '').trim() !== '');
    const base = String(rawHeader || '').trim() || (hasValue ? `Unnamed: ${index + 1}` : '');
    if (!base) return '';
    let header = base;
    let suffix = 2;
    while (used.has(header)) header = `${base} (${suffix++})`;
    used.add(header);
    return header;
  });
};

const getMappingFieldValue = (field) => {
  const catalogKey = String(field?.key || "");
  return catalogKey.startsWith("cf_")
    ? catalogKey
    : field?.fieldKey || field?.key || field?.id;
};

const normalizeDynamicLeadField = (field) => {
  if (!field || field.key || !field.fieldKey) return field;
  return { ...field, key: `cf_${field.fieldKey}` };
};

const buildAvailableMappingFields = (mappingFields, dynamicLeadFields, includeAutomaticFields = false) => {
  const fields = [
    // Built-in tracking columns are system-populated and are not valid CSV
    // import destinations. Tenant-defined lead fields are different: even if
    // an admin gave one an automatic-looking key such as "utm_term", it is a
    // real LeadCustomFieldDefinition and must remain selectable so imports can
    // reuse it instead of trying to create a duplicate field.
    ...(includeAutomaticFields
      ? mappingFields
      : mappingFields.filter((field) => !AUTOMATIC_CRM_FIELD_KEYS.has(field.fieldKey || field.key || field.id))),
    ...dynamicLeadFields,
  ];
  const byIdentity = new Map();
  fields.forEach((field) => {
    // Generic CRM's table catalog counts configured fields by their catalog
    // key. Some distinct catalog entries intentionally share one storage
    // target (for example Sales owner and Assigned To). Deduplicating by
    // fieldKey made the import picker report fewer fields than the Leads View
    // picker. Prefer the catalog key while still collapsing the live custom
    // field response (`department`) into its `cf_department` catalog entry.
    const catalogKey = String(field.key || "");
    const rawIdentity = catalogKey.startsWith("cf_")
      ? catalogKey
      : field.fieldKey || field.key || field.id;
    const customCatalogIdentity = !field.key && field.fieldKey
      ? `cf_${field.fieldKey}`
      : "";
    const identity = customCatalogIdentity && byIdentity.has(customCatalogIdentity)
      ? customCatalogIdentity
      : String(rawIdentity);
    if (!identity) return;
    const existing = byIdentity.get(identity);
    // The live custom-field response contains the authoritative field type.
    // Keep catalog labels/keys, but let that response fill or replace stale
    // metadata instead of allowing a catalog fallback of `text` to win.
    byIdentity.set(identity, existing
      ? {
          ...existing,
          ...field,
          fieldKey: existing.fieldKey || field.fieldKey,
          key: existing.key || field.key,
          fieldType: field.fieldType || existing.fieldType,
        }
      : field);
  });
  return [...byIdentity.values()];
};

const findAvailableMappingField = (fields, value) => {
  const normalized = normalizeMappingIdentity(value);
  if (!normalized) return null;
  const canonicalAliases = {
    mobile: "phone",
    mobilenumber: "phone",
    mobilephone: "phone",
    workphone: "phone",
    workmobile: "phone",
    phonenumber: "phone",
    jobtitle: "title",
  };
  const canonicalKey = canonicalAliases[normalized];
  if (canonicalKey) {
    const canonicalField = fields.find(
      (field) => normalizeMappingIdentity(field.fieldKey || field.key || field.id) === canonicalKey,
    );
    if (canonicalField) return canonicalField;
  }
  return fields.find((field) => {
    const key = normalizeMappingIdentity(field.fieldKey || field.key || field.id);
    const label = normalizeMappingIdentity(field.label || field.name || field.fieldKey || field.key);
    return key === normalized || label === normalized;
  }) || null;
};

const findExactMappingField = (fields, value) => {
  const normalized = normalizeMappingIdentity(value);
  if (!normalized) return null;
  // A CSV header is user-facing text. Prefer an exact display-label match
  // before treating the header as an internal field key; otherwise a column
  // such as `Created by id` is consumed by the system field whose key is
  // `createdById`, even when a distinct CRM field has that exact label.
  const exactLabel = fields.find((field) => (
    normalizeMappingIdentity(field.label || field.name || field.fieldKey || field.key) === normalized
  ));
  if (exactLabel) return exactLabel;
  return fields.find((field) => (
    normalizeMappingIdentity(field.fieldKey || field.key || field.id) === normalized
  )) || null;
};

const getMappingFieldLabel = (field) => String(field?.label || field?.name || field?.fieldKey || field?.key || field?.id || "");

// Accent surfaces may be pale in the default theme or solid in branded themes.
// Use their paired foreground when supplied, otherwise use the theme text color.
function SearchableMappingFieldSelect({ value, options, onChange, ariaLabel, title, triggerLabel = "", highlightEmpty = false }) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const rootRef = useRef(null);
  const selected = options.find((field) => getMappingFieldValue(field) === value);
  const normalizedQuery = query.trim().toLowerCase();
  const filteredOptions = options.filter((field) => {
    if (!normalizedQuery) return true;
    const key = String(field.fieldKey || field.key || field.id || "").toLowerCase();
    return getMappingFieldLabel(field).toLowerCase().includes(normalizedQuery) || key.includes(normalizedQuery);
  });
  const emptyLabel = triggerLabel ? "Choose CRM field" : "Select CRM field";

  useEffect(() => {
    if (!open) return undefined;
    const closeOnOutsideClick = (event) => {
      if (rootRef.current && !rootRef.current.contains(event.target)) setOpen(false);
    };
    document.addEventListener("mousedown", closeOnOutsideClick);
    return () => document.removeEventListener("mousedown", closeOnOutsideClick);
  }, [open]);

  const choose = (nextValue) => {
    onChange(nextValue);
    setOpen(false);
    setQuery("");
  };

  return (
    <div ref={rootRef} data-proposed-field={triggerLabel ? "true" : undefined} style={{ position: "relative", minWidth: 0 }}>
      <select
        value={value}
        aria-label={ariaLabel}
        onChange={(event) => choose(event.target.value)}
        style={{ position: "absolute", width: 1, height: 1, opacity: 0, pointerEvents: "none" }}
        tabIndex={-1}
      >
        <option value="">{emptyLabel}</option>
        <option value="__add_new_field__">＋ Add new field</option>
        {options.map((field) => <option key={field.id || field.fieldKey || field.key} value={getMappingFieldValue(field)}>{getMappingFieldLabel(field)}</option>)}
      </select>
      <button
        type="button"
        title={title}
        aria-haspopup="listbox"
        aria-expanded={open}
        onClick={() => setOpen((current) => !current)}
        style={{ width: "100%", height: 36, minHeight: 0, padding: "0.4rem 0.65rem", border: `1px solid ${highlightEmpty && !value ? "var(--accent-color)" : "var(--border-color)"}`, borderRadius: 8, background: highlightEmpty && !value ? "var(--accent-bg, #eef2ff)" : "var(--input-bg, var(--surface-color, #fff))", color: highlightEmpty && !value ? "var(--accent-text, var(--text-primary, inherit))" : "var(--text-primary, inherit)", font: "inherit", fontWeight: highlightEmpty && !value ? 600 : "inherit", textAlign: "left", display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, cursor: "pointer" }}
      >
        <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{triggerLabel || getMappingFieldLabel(selected) || emptyLabel}</span>
        <ChevronDown size={16} aria-hidden="true" />
      </button>
      {open && (
        <div className="generic-import-mapping-picker" role="listbox" aria-label={`${ariaLabel} options`} style={{ position: "absolute", zIndex: 1, top: "calc(100% + 4px)", left: 0, right: "auto", width: "max(100%, 240px)", minWidth: 240, maxWidth: "min(270px, calc(100vw - 2rem))", maxHeight: 280, overflow: "hidden", padding: 6, border: "1px solid var(--border-color)", borderRadius: 8, background: "var(--popover-bg, var(--surface-color, #fff))", color: "var(--text-primary, inherit)", opacity: 1, boxShadow: "0 12px 28px rgba(0,0,0,.18)", display: "flex", flexDirection: "column" }}>
          <div className="generic-import-mapping-picker-header">
            <input
              type="search"
              autoFocus
              className="input-field"
              placeholder="Search fields"
              aria-label={`${ariaLabel} search`}
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              style={{ width: "100%", boxSizing: "border-box", marginBottom: 6, minHeight: 32, height: 32 }}
            />
          <div className="generic-import-mapping-picker-legend" style={{ display: "flex", gap: 12, padding: "0.2rem 0.5rem 0.45rem", color: "var(--text-secondary)", fontSize: "0.7rem" }}>
            <span><span aria-hidden="true" style={{ display: "inline-block", width: 7, height: 7, marginRight: 4, borderRadius: "50%", background: "#374151" }} />Default field</span>
            <span><span aria-hidden="true" style={{ display: "inline-block", width: 7, height: 7, marginRight: 4, borderRadius: "50%", background: "#4338ca" }} />Custom field</span>
          </div>
          <button className="generic-import-mapping-picker-add" type="button" role="option" aria-selected={value === "__add_new_field__"} onClick={() => choose("__add_new_field__")} style={{ width: "100%", padding: "0.45rem 0.35rem", border: 0, background: value === "__add_new_field__" ? "var(--accent-bg, #eef2ff)" : "transparent", color: value === "__add_new_field__" ? "var(--accent-text, var(--text-primary, inherit))" : "inherit", textAlign: "left", cursor: "pointer", display: "flex", alignItems: "center", justifyContent: "space-between", gap: 6 }}><span style={{ whiteSpace: "nowrap" }}>＋ Add new field</span><span style={{ color: value === "__add_new_field__" ? "var(--accent-text, var(--text-primary, inherit))" : "var(--text-secondary)", fontSize: "0.7rem", fontWeight: 600, whiteSpace: "nowrap" }}>Total fields: {options.length}</span></button>
          </div>
          <div className="generic-import-mapping-picker-options" data-testid="generic-import-mapping-picker-options">
          {filteredOptions.map((field) => {
            const fieldValue = getMappingFieldValue(field);
            const isDefaultField = !String(field.key || "").startsWith("cf_");
            return <button key={field.id || fieldValue} type="button" role="option" aria-selected={fieldValue === value} onClick={() => choose(fieldValue)} style={{ width: "100%", padding: "0.45rem 0.5rem", border: 0, background: fieldValue === value ? "var(--accent-bg, #eef2ff)" : "transparent", color: fieldValue === value ? "var(--accent-text, var(--text-primary, inherit))" : isDefaultField ? "inherit" : "var(--primary-color, var(--accent-color))", fontWeight: "inherit", textAlign: "left", cursor: "pointer" }}>{getMappingFieldLabel(field)}</button>;
          })}
          {!filteredOptions.length && <div style={{ padding: "0.5rem", color: "var(--text-secondary)", fontSize: "0.85rem" }}>No CRM fields found</div>}
          </div>
        </div>
      )}
    </div>
  );
}

function getImportedLeadColumnWidth(column, rows = []) {
  const longestValue = rows.reduce((length, row) => (
    Math.max(length, String(row?.values?.[column] ?? "").length)
  ), String(column).length);
  return Math.max(160, Math.min(600, longestValue * 9 + 36));
}

function getImportActionColumnWidth(column, rows = []) {
  const longestValue = rows.reduce((length, row) => (
    Math.max(length, String(row?.[column] ?? "").length)
  ), String(column).length);
  const minimum = column === "reason" ? 280 : 140;
  return Math.max(minimum, Math.min(600, longestValue * 9 + 36));
}

function getGenericPreviewColumnWidth(column, rows = []) {
  const longestValue = rows.reduce((length, row) => (
    Math.max(length, String(row?.[column] ?? "").length)
  ), String(column).length);
  return Math.max(160, Math.min(600, longestValue * 8 + 32));
}

const GENERIC_IMPORT_HISTORY_COLUMNS = ["Import label", "Created", "Updated", "Skipped", "Errors", "Status", "Imported at", "Leads"];
const DEFAULT_IMPORT_HISTORY_COLUMN_WIDTHS = {
  "Import label": 260,
  Created: 140,
  Updated: 140,
  Skipped: 140,
  Errors: 140,
  Status: 210,
  "Imported at": 220,
  Leads: 170,
};

export default function CsvImportExportToolbar({
  entity,
  filters = {},
  label = null,
  onImported = null,
  forceSync = false,
  compact = false,
  // Patient-list opt-in: when caller passes ['csv','xlsx'] the export button
  // becomes a dropdown and the Import modal offers both template formats.
  // Other entities keep the default single-CSV UX.
  formats = ["csv"],
  // Optional endpoint overrides - Patients routes to the new
  // /api/wellness/patients/{export,import-template} routes that understand
  // the source/gender/tags/dates filters; other entities stay on the
  // generic /api/wellness/csv/:entity/{export,template} pipeline.
  endpoints = null,
  // Some vertical-specific import routes do not expose the wellness metadata
  // endpoint. The modal can still use the shared file/template flow without
  // making that optional metadata request.
  skipMeta = false,
  expectedHeaders = [],
  showExport = true,
  importActionLabel = null,
  // Set false to render an export-only toolbar. Attendance uses this: the
  // dashboard is visible to MANAGERs, but the import endpoint is ADMIN-only
  // (it can overwrite existing rows), so managers must not see a button that
  // can only ever 403.
  allowImport = true,
  genericLeadWizard = false,
  genericCrm = false,
  genericLeadTimeZone = 'UTC',
  mappingFields = [],
  combinedMenu = false,
  getExportBody = null,
  exportColumnOptions = [],
  leadCountForMenu = null,
  downloadBaseName = null,
  opaqueModal = false,
  portalGenericDialogs = false,
}) {
  const notify = useNotify();
  const [exporting, setExporting] = useState(false);
  const [showImport, setShowImport] = useState(false);
  const [exportMenuOpen, setExportMenuOpen] = useState(false);
  const [exportColumnDialogOpen, setExportColumnDialogOpen] = useState(false);
  const [pendingExportFormat, setPendingExportFormat] = useState("csv");
  const [selectedExportColumnKeys, setSelectedExportColumnKeys] = useState([]);
  const [exportColumnSearch, setExportColumnSearch] = useState("");
  const [preparedExportBody, setPreparedExportBody] = useState(null);
  const [exportLeadCount, setExportLeadCount] = useState(null);
  const [preparingExportBody, setPreparingExportBody] = useState(false);
  const [importMenuOpen, setImportMenuOpen] = useState(false);
  const [exportMenuPos, setExportMenuPos] = useState(null);
  const [importMenuPos, setImportMenuPos] = useState(null);
  const [recentImport, setRecentImport] = useState(null);
  const [showRecentImport, setShowRecentImport] = useState(false);
  const [showImportHistory, setShowImportHistory] = useState(false);
  const [historyDownloadMenu, setHistoryDownloadMenu] = useState(null);
  const [historyColumnWidths, setHistoryColumnWidths] = useState(DEFAULT_IMPORT_HISTORY_COLUMN_WIDTHS);
  const [contactsImport, setContactsImport] = useState(null);
  const [importLeadColumnWidths, setImportLeadColumnWidths] = useState({});
  const [errorsImport, setErrorsImport] = useState(null);
  const [actionImport, setActionImport] = useState(null);
  const [actionImportColumnWidths, setActionImportColumnWidths] = useState({});
  const [importHistory, setImportHistory] = useState(() => {
    return [];
  });
  const exportMenuRef = useRef(null);
  const importMenuRef = useRef(null);
  const exportMenuContentRef = useRef(null);
  const exportPreparationRef = useRef(0);
  const importMenuContentRef = useRef(null);
  const displayLabel = label || ENTITY_LABELS[entity] || entity;
  const safeEndpoints = endpoints || {};
  const toolbarButtonStyle = compact ? compactSecondaryBtnStyle : secondaryBtnStyle;

  useEffect(() => {
    if (!genericLeadWizard) return;
    fetchApi("/api/csv/contacts/import-history", { silent: true })
      .then((rows) => {
        const history = Array.isArray(rows) ? rows : [];
        setImportHistory(history);
        setRecentImport(history[0] || null);
      })
      .catch(() => {
        setImportHistory([]);
        setRecentImport(null);
      });
  }, [genericLeadWizard]);

  const exportUrl = safeEndpoints.export || `/api/wellness/csv/${entity}/export`;
  const templateUrl = safeEndpoints.template || `/api/wellness/csv/${entity}/template`;
  const metaUrl = safeEndpoints.meta || `/api/wellness/csv/${entity}`;
  const importUrl = safeEndpoints.import || `/api/wellness/csv/${entity}/import`;
  const importAsyncUrl = safeEndpoints.importAsync || `/api/wellness/csv/${entity}/import/async`;
  const jobUrl = safeEndpoints.job || ((jobId) => `/api/wellness/csv/jobs/${jobId}`);

  const buildQueryString = (extra = {}) => {
    const parts = [];
    const merged = { ...filters, ...extra };
    for (const [k, v] of Object.entries(merged)) {
      if (v === null || v === undefined || v === "") continue;
      if (Array.isArray(v)) {
        for (const item of v) {
          if (item === null || item === undefined || item === "") continue;
          parts.push(`${encodeURIComponent(k)}=${encodeURIComponent(item)}`);
        }
      } else {
        parts.push(`${encodeURIComponent(k)}=${encodeURIComponent(v)}`);
      }
    }
    return parts.length ? `?${parts.join("&")}` : "";
  };

  const downloadImportReport = async (item, format, scope = "successful") => {
    try {
      const token = getAuthToken();
      const response = await fetch(`/api/csv/contacts/import-history/${item.id}/report?format=${format}&scope=${scope}`, {
        headers: token ? { Authorization: `Bearer ${token}` } : {},
      });
      if (!response.ok) throw new Error("Failed to download import report");
      const blob = await response.blob();
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = `${importReportBaseName(item.fileName, genericCrm)}-${scope === "successful" ? "created-updated" : "import-report"}.${format}`;
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      URL.revokeObjectURL(url);
    } catch (error) {
      notify.error(error?.message || "Failed to download import report");
    }
  };

  const viewImportErrors = async (item) => {
    try {
      const token = getAuthToken();
      const response = await fetch(`/api/csv/contacts/import-history/${item.id}/report?format=csv`, {
        headers: token ? { Authorization: `Bearer ${token}` } : {},
      });
      if (!response.ok) throw new Error("Failed to load import errors");
      const rows = parseCsvReport(await response.text());
      setErrorsImport({ fileName: item.fileName, rows, columns: genericCrm ? importDetailColumns(item, rows) : [] });
    } catch (error) {
      notify.error(error?.message || "Failed to load import errors");
    }
  };

  const viewImportAction = (item, action) => {
    const contacts = normalizeImportErrorRows(item.contacts);
    const hasActionDetails = contacts.some((contact) => contact.action);
    const actionCount = action === "created" ? item.inserted : action === "updated" ? item.updated : item[action];
    const errorRows = normalizeImportErrorRows(item.errorRows);
    const storedRows = action === "skipped" || action === "errors"
      ? errorRows.map((row) => ({ ...row.data, rowNumber: row.rowNumber, field: row.field || "row", reason: row.reason || "Import failed", action: action === "errors" ? "error" : "skipped" }))
      : genericCrm
        ? genericImportActionRows(item, action)
        : (hasActionDetails ? contacts : []).filter((contact) => contact.action === action);
    const rows = storedRows.length || !actionCount ? storedRows : [{
      rowNumber: "—",
      field: "Unavailable",
      reason: `${actionCount} ${action} record(s) from this older import do not have stored row details.`,
      action,
    }];
    if (genericCrm) {
      setActionImportColumnWidths(Object.fromEntries(
        Object.keys(rows[0] || {}).map((column) => [column, getImportActionColumnWidth(column, rows)]),
      ));
    }
    setActionImport({ fileName: item.fileName, action, rows, columns: genericCrm ? importDetailColumns(item, rows) : [], expectedCount: actionCount });
  };

  const viewImportedLeads = async (item) => {
    if (!genericCrm) {
      setContactsImport(item);
      return;
    }
    try {
      const details = await fetchApi(`/api/csv/contacts/import-history/${item.id}/report?format=json&scope=leads`);
      const columns = Array.isArray(details?.columns) ? details.columns : [];
      const leadRows = Array.isArray(details?.rows) ? details.rows : [];
      setImportLeadColumnWidths(Object.fromEntries(
        columns.map((column) => [column, getImportedLeadColumnWidth(column, leadRows)]),
      ));
      setContactsImport({
        ...item,
        columns,
        leadRows,
      });
      setShowRecentImport(false);
      setShowImportHistory(false);
    } catch (error) {
      notify.error(error?.message || "Failed to load imported leads");
    }
  };

  const startImportedLeadColumnResize = (event, column) => {
    event.preventDefault();
    event.stopPropagation();
    const startX = event.clientX;
    const startWidth = importLeadColumnWidths[column]
      || getImportedLeadColumnWidth(column, contactsImport?.leadRows || []);
    const onPointerMove = (moveEvent) => {
      const nextWidth = Math.max(90, Math.min(800, startWidth + moveEvent.clientX - startX));
      setImportLeadColumnWidths((current) => ({ ...current, [column]: nextWidth }));
    };
    const onPointerUp = () => {
      document.removeEventListener("pointermove", onPointerMove);
      document.removeEventListener("pointerup", onPointerUp);
    };
    document.addEventListener("pointermove", onPointerMove);
    document.addEventListener("pointerup", onPointerUp);
  };

  const startImportHistoryColumnResize = (event, column) => {
    event.preventDefault();
    event.stopPropagation();
    const startX = event.clientX;
    const startWidth = historyColumnWidths[column] || DEFAULT_IMPORT_HISTORY_COLUMN_WIDTHS[column] || 140;
    const onPointerMove = (moveEvent) => {
      const nextWidth = Math.max(90, Math.min(600, startWidth + moveEvent.clientX - startX));
      setHistoryColumnWidths((current) => ({ ...current, [column]: nextWidth }));
    };
    const onPointerUp = () => {
      document.removeEventListener("pointermove", onPointerMove);
      document.removeEventListener("pointerup", onPointerUp);
    };
    document.addEventListener("pointermove", onPointerMove);
    document.addEventListener("pointerup", onPointerUp);
  };

  const startImportActionColumnResize = (event, column) => {
    event.preventDefault();
    event.stopPropagation();
    const startX = event.clientX;
    const startWidth = actionImportColumnWidths[column]
      || getImportActionColumnWidth(column, actionImport?.rows || []);
    const onPointerMove = (moveEvent) => {
      const nextWidth = Math.max(90, Math.min(800, startWidth + moveEvent.clientX - startX));
      setActionImportColumnWidths((current) => ({ ...current, [column]: nextWidth }));
    };
    const onPointerUp = () => {
      document.removeEventListener("pointermove", onPointerMove);
      document.removeEventListener("pointerup", onPointerUp);
    };
    document.addEventListener("pointermove", onPointerMove);
    document.addEventListener("pointerup", onPointerUp);
  };

  const renderGenericHistoryDownloadButton = (item) => (
    <button
      type="button"
      className="btn-secondary"
      title="Download import report"
      aria-label={`Choose download format for ${item.fileName}`}
      aria-haspopup="menu"
      aria-expanded={historyDownloadMenu?.item?.id === item.id}
      onClick={(event) => {
        const rect = event.currentTarget.getBoundingClientRect();
        setHistoryDownloadMenu((current) => current?.item?.id === item.id ? null : {
          item,
          top: rect.bottom + 4,
          left: Math.max(8, Math.min(rect.left, window.innerWidth - 170)),
        });
      }}
      style={{ display: "inline-flex", alignItems: "center", justifyContent: "center", width: 30, height: 30, minWidth: 30, padding: 0, margin: "2px 0", flex: "0 0 auto", transform: "none", clipPath: "none", overflow: "visible" }}
    >
      <Download size={15} aria-hidden="true" />
    </button>
  );

  const doExport = async (format = "csv", columnKeys = null) => {
    setExporting(true);
    setExportMenuOpen(false);
    setExportMenuPos(null);
    setExportColumnDialogOpen(false);
    try {
      const qs = formats.length > 1 ? buildQueryString({ format }) : buildQueryString();
      const url = `${exportUrl}${qs}`;
      const token = getAuthToken();
      const headers = token ? { Authorization: `Bearer ${token}` } : {};
      let exportBody = null;
      if (typeof getExportBody === "function") {
        if (preparedExportBody && Array.isArray(columnKeys)) {
          const selectedColumnKeySet = new Set(columnKeys.map(String));
          exportBody = {
            ...preparedExportBody,
            columns: exportableColumnOptions
              .filter((column) => selectedColumnKeySet.has(String(column.key)))
              .map(({ key, label }) => ({ key, label })),
          };
        } else {
          exportBody = await getExportBody(format, columnKeys);
        }
      }
      const res = await fetch(url, exportBody === null || exportBody === undefined
        ? { headers }
        : {
            method: "POST",
            headers: { ...headers, "Content-Type": "application/json" },
            body: JSON.stringify(exportBody),
          });
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        notify.error(body.error || `Export failed (${res.status})`);
        return;
      }
      const blob = await res.blob();
      const a = document.createElement("a");
      a.href = URL.createObjectURL(blob);
      const ext = FORMAT_META[format].ext || "csv";
      a.download = `${downloadBaseName || entity}-${new Date().toISOString().slice(0, 10)}.${ext}`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(a.href);
      notify.success(`Exported ${displayLabel}`);
    } catch (e) {
      notify.error(`Export failed: ${e.message}`);
    } finally {
      setExporting(false);
      setPreparedExportBody(null);
      setExportLeadCount(null);
      setPreparingExportBody(false);
    }
  };

  const exportableColumnOptions = Array.isArray(exportColumnOptions)
    ? exportColumnOptions.filter((column) => column?.key && column?.label && column.key !== "actions")
    : [];
  const shownExportColumnOptions = exportableColumnOptions.filter((column) => column.shownInTable !== false);
  const hiddenExportColumnOptions = exportableColumnOptions.filter((column) => column.shownInTable === false);
  const selectedExportColumnKeySet = new Set(selectedExportColumnKeys);
  const getColumnGroupSelection = (columns) => {
    const selectedCount = columns.filter((column) => selectedExportColumnKeySet.has(String(column.key))).length;
    return {
      selectedCount,
      total: columns.length,
      all: columns.length > 0 && selectedCount === columns.length,
      mixed: selectedCount > 0 && selectedCount < columns.length,
    };
  };
  const allExportColumnsSelection = getColumnGroupSelection(exportableColumnOptions);
  const shownExportColumnsSelection = getColumnGroupSelection(shownExportColumnOptions);
  const hiddenExportColumnsSelection = getColumnGroupSelection(hiddenExportColumnOptions);
  const normalizedExportColumnSearch = exportColumnSearch.trim().toLowerCase();
  const visibleExportColumnOptions = normalizedExportColumnSearch
    ? exportableColumnOptions.filter((column) => String(column.label).toLowerCase().includes(normalizedExportColumnSearch))
    : exportableColumnOptions;
  const visibleShownExportColumnOptions = visibleExportColumnOptions.filter((column) => column.shownInTable !== false);
  const visibleHiddenExportColumnOptions = visibleExportColumnOptions.filter((column) => column.shownInTable === false);
  const toggleExportColumnGroup = (columns, selection) => {
    const columnKeys = new Set(columns.map((column) => String(column.key)));
    setSelectedExportColumnKeys((current) => selection.all
      ? current.filter((key) => !columnKeys.has(key))
      : [...new Set([...current, ...columnKeys])]);
  };
  const toggleAllExportColumns = () => {
    setSelectedExportColumnKeys(allExportColumnsSelection.all
      ? []
      : exportableColumnOptions.map((column) => String(column.key)));
  };
  const prepareExportBody = async (format, requestId) => {
    try {
      const body = await getExportBody(
        format,
        exportableColumnOptions.map((column) => String(column.key)),
      );
      if (requestId !== exportPreparationRef.current) return;
      setPreparedExportBody(body || null);
      setExportLeadCount(Array.isArray(body?.leadIds) ? body.leadIds.length : null);
    } catch {
      if (requestId !== exportPreparationRef.current) return;
      setPreparedExportBody(null);
      setExportLeadCount(null);
    } finally {
      if (requestId === exportPreparationRef.current) setPreparingExportBody(false);
    }
  };
  const requestExport = (format = "csv") => {
    if (typeof getExportBody !== "function" || exportableColumnOptions.length === 0) {
      exportPreparationRef.current += 1;
      setPreparedExportBody(null);
      setExportLeadCount(null);
      setPreparingExportBody(false);
      void doExport(format);
      return;
    }
    const requestId = exportPreparationRef.current + 1;
    exportPreparationRef.current = requestId;
    setPendingExportFormat(format);
    setSelectedExportColumnKeys(exportableColumnOptions.map((column) => String(column.key)));
    setExportColumnSearch("");
    setPreparedExportBody(null);
    setExportLeadCount(null);
    setPreparingExportBody(true);
    setExportMenuOpen(false);
    setExportMenuPos(null);
    setExportColumnDialogOpen(true);
    void prepareExportBody(format, requestId);
  };
  const toggleExportColumn = (key) => {
    setSelectedExportColumnKeys((current) => current.includes(key)
      ? current.filter((currentKey) => currentKey !== key)
      : [...current, key]);
  };
  const renderExportSelectionCard = (label, ariaLabel, columns, selection, onChange) => (
    <label style={{ display: "flex", alignItems: "center", gap: 8, minWidth: 0, boxSizing: "border-box", padding: "9px 10px", border: "1px solid var(--border-color)", borderRadius: 10, background: "var(--surface-muted)", color: "var(--text-primary)", cursor: columns.length ? "pointer" : "not-allowed", opacity: columns.length ? 1 : 0.55 }}>
      <input
        type="checkbox"
        checked={selection.all}
        ref={(input) => { if (input) input.indeterminate = selection.mixed; }}
        aria-checked={selection.mixed ? "mixed" : selection.all}
        onChange={onChange}
        disabled={columns.length === 0}
        aria-label={ariaLabel}
        style={{ flexShrink: 0, accentColor: "var(--primary-color, var(--accent-color))" }}
      />
      <span style={{ display: "grid", minWidth: 0, gap: 2 }}>
        <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", fontSize: "0.8rem", fontWeight: 650 }}>{label}</span>
        <span style={{ color: "var(--text-secondary)", fontSize: "0.7rem" }}>{selection.selectedCount} of {selection.total}</span>
      </span>
    </label>
  );
  const renderExportColumnGroup = (title, columns, selection, groupCheckboxLabel) => columns.length > 0 && (
    <section
      key={title}
      role="group"
      aria-label={title}
      style={{
        display: "grid",
        gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 240px), 1fr))",
        columnGap: 24,
        rowGap: 4,
        paddingBottom: 10,
        borderBottom: title === "Shown in table" && visibleHiddenExportColumnOptions.length > 0
          ? "1px solid var(--border-color)"
          : "0",
      }}
    >
      <div style={{ gridColumn: "1 / -1", display: "flex", alignItems: "center", gap: 8, minHeight: 34, borderBottom: "1px solid var(--border-color)" }}>
        <input
          type="checkbox"
          checked={selection.all}
          ref={(input) => { if (input) input.indeterminate = selection.mixed; }}
          aria-checked={selection.mixed ? "mixed" : selection.all}
          onChange={() => toggleExportColumnGroup(columns, selection)}
          aria-label={groupCheckboxLabel}
          style={{ flexShrink: 0, accentColor: "var(--primary-color, var(--accent-color))" }}
        />
        <h3 style={{ margin: 0, color: "var(--text-secondary)", fontSize: "0.7rem", fontWeight: 700, letterSpacing: "0.04em", textTransform: "uppercase" }}>{title}</h3>
        <span style={{ color: "var(--text-secondary)", fontSize: "0.7rem" }}>{selection.selectedCount} of {selection.total}</span>
      </div>
      {columns.map((column) => {
        const key = String(column.key);
        return (
          <label key={key} style={{ display: "flex", alignItems: "center", gap: 9, minWidth: 0, minHeight: 34, cursor: "pointer", fontSize: "0.84rem" }}>
            <input
              type="checkbox"
              checked={selectedExportColumnKeys.includes(key)}
              onChange={() => toggleExportColumn(key)}
              aria-label={column.label}
              style={{ flexShrink: 0, accentColor: "var(--primary-color, var(--accent-color))" }}
            />
            <span style={{ minWidth: 0, overflowWrap: "anywhere" }}>{column.label}</span>
          </label>
        );
      })}
    </section>
  );

  // Close the export dropdown on outside click.
  useEffect(() => {
    if (!exportMenuOpen) return undefined;
    const anchor = combinedMenu ? importMenuRef : exportMenuRef;
    const recompute = () => {
      setExportMenuPos(getViewportDropdownPosition(anchor, 180));
    };
    recompute();
    const onDocClick = (e) => {
      if (
        anchor.current &&
        !anchor.current.contains(e.target) &&
        !exportMenuContentRef.current?.contains(e.target)
      ) {
        setExportMenuOpen(false);
        setExportMenuPos(null);
      }
    };
    document.addEventListener("mousedown", onDocClick);
    window.addEventListener("resize", recompute);
    window.addEventListener("scroll", recompute, true);
    return () => {
      document.removeEventListener("mousedown", onDocClick);
      window.removeEventListener("resize", recompute);
      window.removeEventListener("scroll", recompute, true);
    };
  }, [exportMenuOpen, combinedMenu]);

  useEffect(() => {
    if (!importMenuOpen) return undefined;
    const recompute = () => {
      setImportMenuPos(getViewportDropdownPosition(importMenuRef, 220));
    };
    recompute();
    const onDocClick = (event) => {
      if (
        importMenuRef.current &&
        !importMenuRef.current.contains(event.target) &&
        !importMenuContentRef.current?.contains(event.target)
      ) {
        setImportMenuOpen(false);
        setImportMenuPos(null);
      }
    };
    document.addEventListener("mousedown", onDocClick);
    window.addEventListener("resize", recompute);
    window.addEventListener("scroll", recompute, true);
    return () => {
      document.removeEventListener("mousedown", onDocClick);
      window.removeEventListener("resize", recompute);
      window.removeEventListener("scroll", recompute, true);
    };
  }, [importMenuOpen]);

  const toggleExportMenu = () => {
    if (exportMenuOpen) {
      setExportMenuOpen(false);
      setExportMenuPos(null);
      return;
    }
    setImportMenuOpen(false);
    setImportMenuPos(null);
    setExportMenuPos(getViewportDropdownPosition(exportMenuRef, 180));
    setExportMenuOpen(true);
  };

  const toggleImportMenu = () => {
    if (importMenuOpen) {
      setImportMenuOpen(false);
      setImportMenuPos(null);
      return;
    }
    setExportMenuOpen(false);
    setExportMenuPos(null);
    setImportMenuPos(getViewportDropdownPosition(importMenuRef, 220));
    setImportMenuOpen(true);
  };

  const actionEye = (item, action, label) => (
    <button type="button" aria-label={`View ${label} import data`} title={`View ${label} import data`} disabled={!(action === "created" ? item.inserted : action === "updated" ? item.updated : item[action])} onClick={() => viewImportAction(item, action)} style={{ border: 0, background: "transparent", color: "var(--text-secondary)", cursor: "pointer", padding: 2, verticalAlign: "middle", opacity: (action === "created" ? item.inserted : action === "updated" ? item.updated : item[action]) ? 1 : 0.35 }}>
      <Eye size={14} aria-hidden="true" />
    </button>
  );

  const multiFormat = formats.length > 1;
  const leadCountForMenuLabel = Number.isFinite(leadCountForMenu)
    ? `${leadCountForMenu.toLocaleString()} lead${leadCountForMenu === 1 ? "" : "s"}`
    : null;
  const actionImportHeadings = actionImport?.rows?.length ? (genericCrm ? actionImport.columns : Object.keys(actionImport.rows[0])) : [];
  const errorsImportHeadings = errorsImport?.rows?.length ? (genericCrm ? errorsImport.columns : Object.keys(errorsImport.rows[0])) : [];
  const actionImportTableWidth = actionImportHeadings.reduce((total, column) => (
    total + (actionImportColumnWidths[column] || getImportActionColumnWidth(column, actionImport?.rows || []))
  ), 0);
  const renderGenericDialog = (dialog) => (
    portalGenericDialogs && genericCrm ? createPortal(dialog, document.body) : dialog
  );

  return (
    <>
      <div
        style={{
          display: "flex",
          gap: compact ? "0.35rem" : "0.5rem",
          alignItems: "center",
          flexWrap: "wrap",
        }}
      >
        {combinedMenu && (allowImport || showExport) && <div ref={importMenuRef}><button type="button" className="btn-secondary" style={toolbarButtonStyle} aria-label="Import & export" aria-haspopup="menu" aria-expanded={importMenuOpen} onClick={toggleImportMenu}><Upload size={14} /> Import & export <ChevronDown size={12} /></button></div>}
        {!combinedMenu && (showExport && multiFormat ? (
          <div ref={exportMenuRef} style={{ position: "relative" }}>
            <button
              type="button"
              onClick={toggleExportMenu}
              disabled={exporting}
              aria-haspopup="menu"
              aria-expanded={exportMenuOpen}
              aria-label={`Export ${displayLabel}`}
              style={toolbarButtonStyle}
            >
              <Upload size={14} /> {exporting ? "Exporting..." : "Export"}
              <ChevronDown size={12} style={{ marginLeft: "0.15rem" }} />
            </button>
          </div>
        ) : showExport ? (
          <button
            type="button"
            onClick={() => requestExport("csv")}
            disabled={exporting}
            aria-label={`Export ${displayLabel} as CSV`}
            style={toolbarButtonStyle}
          >
            <Upload size={14} /> {exporting ? "Exporting..." : "Export CSV"}
          </button>
        ) : null)}
        {!combinedMenu && (allowImport && genericLeadWizard ? (
          <div ref={importMenuRef} style={{ position: "relative", display: "inline-flex" }}>
            <button type="button" onClick={() => { setImportMenuOpen(false); setImportMenuPos(null); setShowImport(true); }} aria-label={importActionLabel || `Import ${displayLabel}`} style={{ ...toolbarButtonStyle, borderTopRightRadius: 0, borderBottomRightRadius: 0 }}>
              <Download size={14} /> {importActionLabel || `Import ${displayLabel}`}
            </button>
            <button type="button" onClick={toggleImportMenu} aria-label={`${importActionLabel || `Import ${displayLabel}`} options`} aria-haspopup="menu" aria-expanded={importMenuOpen} style={{ ...toolbarButtonStyle, borderLeft: "1px solid var(--border-color)", borderTopLeftRadius: 0, borderBottomLeftRadius: 0, paddingLeft: "0.45rem", paddingRight: "0.45rem" }}>
              <ChevronDown size={13} />
            </button>
          </div>
        ) : allowImport ? (
          <button
            type="button"
            onClick={() => setShowImport(true)}
            aria-label={`Import ${displayLabel}`}
            style={toolbarButtonStyle}
          >
            <Download size={14} /> {multiFormat ? "Import" : "Import CSV"}
          </button>
        ) : null)}
      </div>

      {exportMenuOpen && exportMenuPos && createPortal(
        <div
          ref={exportMenuContentRef}
          role="menu"
          aria-label={`Export ${displayLabel} format`}
          style={{ ...dropdownMenuStyle, ...exportMenuPos, zIndex: 1200 }}
        >
          {formats.map((f) => (
            <button
              key={f}
              type="button"
              role="menuitem"
              onClick={() => requestExport(f)}
              style={dropdownItemStyle}
            >
              {FORMAT_META[f].label || f.toUpperCase()}
            </button>
          ))}
        </div>,
        document.body,
      )}

      {exportColumnDialogOpen && createPortal(
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="export-columns-title"
          style={{ position: "fixed", inset: 0, zIndex: 1300, background: "rgba(15, 23, 42, 0.58)", backdropFilter: "blur(6px)", display: "grid", placeItems: "center", padding: 16 }}
          onClick={() => setExportColumnDialogOpen(false)}
        >
          <div
            style={{ width: "min(720px, 100%)", maxHeight: "min(760px, calc(100vh - 32px))", display: "flex", flexDirection: "column", overflow: "hidden", border: "1px solid var(--border-color)", borderRadius: 12, background: "var(--modal-bg, #fff)", boxShadow: "var(--shadow-lg, 0 18px 45px rgba(0,0,0,.2))", color: "var(--text-primary)" }}
            onClick={(event) => event.stopPropagation()}
          >
            <div style={{ display: "flex", alignItems: "flex-start", justifyContent: "space-between", gap: 12, padding: 20, borderBottom: "1px solid var(--border-color)" }}>
              <div style={{ display: "flex", alignItems: "center", gap: 12, minWidth: 0 }}>
                <span style={{ display: "grid", placeItems: "center", width: 36, height: 36, flexShrink: 0, borderRadius: 11, background: "#f1edff", color: "#6847d4" }}>
                  <FileText size={17} aria-hidden="true" />
                </span>
                <div style={{ minWidth: 0 }}>
                  <h2 id="export-columns-title" style={{ margin: 0, fontSize: "1.02rem" }}>Choose export columns</h2>
                  <p style={{ margin: "0.25rem 0 0", color: "var(--text-secondary)", fontSize: "0.8rem" }}>
                    Pick the Leads columns to include in your {FORMAT_META[pendingExportFormat]?.label || pendingExportFormat.toUpperCase()} file.
                  </p>
                </div>
              </div>
              <button type="button" className="btn-secondary" aria-label="Close export column chooser" title="Close export column chooser" onClick={() => setExportColumnDialogOpen(false)} style={{ padding: "0.3rem 0.55rem" }}>×</button>
            </div>
            <div data-testid="export-column-selection-options" style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 180px), 1fr))", gap: 8, padding: "12px 20px", borderBottom: "1px solid var(--border-color)" }}>
              {renderExportSelectionCard("Select all", "Select all columns", exportableColumnOptions, allExportColumnsSelection, toggleAllExportColumns)}
              {renderExportSelectionCard("Shown in table", "Select columns shown in table", shownExportColumnOptions, shownExportColumnsSelection, () => toggleExportColumnGroup(shownExportColumnOptions, shownExportColumnsSelection))}
              {renderExportSelectionCard("Hidden", "Select columns that are hidden", hiddenExportColumnOptions, hiddenExportColumnsSelection, () => toggleExportColumnGroup(hiddenExportColumnOptions, hiddenExportColumnsSelection))}
            </div>
            <div style={{ padding: "12px 20px 4px" }}>
              <label className="export-column-search" style={{ display: "flex", alignItems: "center", gap: 8, border: "1px solid var(--border-color)", borderRadius: 8, padding: "0 10px", minHeight: 38 }}>
                <Search size={16} aria-hidden="true" style={{ color: "var(--text-secondary)", flexShrink: 0 }} />
                <input
                  type="search"
                  value={exportColumnSearch}
                  onChange={(event) => setExportColumnSearch(event.target.value)}
                  placeholder="Search columns..."
                  aria-label="Search export columns"
                  style={{ width: "100%", minWidth: 0, border: 0, outline: 0, background: "transparent", color: "var(--text-primary)", font: "inherit" }}
                />
              </label>
            </div>
            <div style={{ overflowY: "auto", padding: "8px 20px", display: "block" }}>
              {visibleExportColumnOptions.length === 0 && (
                <span style={{ display: "block", padding: "12px 0", color: "var(--text-secondary)", fontSize: "0.88rem" }}>No columns match your search.</span>
              )}
              {renderExportColumnGroup("Shown in table", visibleShownExportColumnOptions, shownExportColumnsSelection, "Select all shown columns")}
              {renderExportColumnGroup("Hidden columns", visibleHiddenExportColumnOptions, hiddenExportColumnsSelection, "Select all hidden columns")}
            </div>
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12, padding: "12px 20px", borderTop: "1px solid var(--border-color)" }}>
              <div style={{ width: "min(260px, 50%)", minWidth: 0 }}>
                <strong style={{ display: "block", color: "var(--text-primary)", fontSize: "0.78rem" }}>
                  {preparingExportBody
                    ? "Counting leads to export..."
                    : exportLeadCount === null
                      ? "Lead count unavailable"
                      : `${exportLeadCount} lead${exportLeadCount === 1 ? "" : "s"} will be exported`}
                </strong>
                <span style={{ display: "block", marginTop: 3, color: "var(--text-secondary)", fontSize: "0.7rem" }}>{selectedExportColumnKeys.length} of {exportableColumnOptions.length} columns selected</span>
                <div role="progressbar" aria-label="Selected export columns" aria-valuemin={0} aria-valuemax={exportableColumnOptions.length} aria-valuenow={selectedExportColumnKeys.length} style={{ height: 4, marginTop: 7, overflow: "hidden", borderRadius: 999, background: "var(--border-color)" }}>
                  <span style={{ display: "block", width: `${exportableColumnOptions.length ? (selectedExportColumnKeys.length / exportableColumnOptions.length) * 100 : 0}%`, height: "100%", borderRadius: 999, background: "#6847d4", transition: "width 120ms ease" }} />
                </div>
              </div>
              <div style={{ display: "flex", alignItems: "center", gap: 8, flexShrink: 0 }}>
                <button type="button" className="btn-secondary" onClick={() => setExportColumnDialogOpen(false)}>Cancel</button>
                <button
                  type="button"
                  className="btn-primary"
                  disabled={selectedExportColumnKeys.length === 0 || exporting || preparingExportBody}
                  onClick={() => void doExport(pendingExportFormat, selectedExportColumnKeys)}
                >
                  <Download size={14} aria-hidden="true" />
                  {exporting ? "Exporting..." : `Export ${FORMAT_META[pendingExportFormat]?.ext?.toUpperCase() || pendingExportFormat.toUpperCase()}`}
                </button>
              </div>
            </div>
          </div>
        </div>,
        document.body,
      )}

      {importMenuOpen && importMenuPos && createPortal(
        <div
          ref={importMenuContentRef}
          role="menu"
          aria-label={combinedMenu ? 'Import & export actions' : `Import ${displayLabel} options`}
          style={{ ...dropdownMenuStyle, ...importMenuPos, zIndex: 1200 }}
        >
          {combinedMenu && allowImport && <button type="button" role="menuitem" onClick={() => { setImportMenuOpen(false); setShowImport(true); }} style={dropdownItemStyle}><Download size={14} /> Import leads</button>}
          {combinedMenu && showExport && <button type="button" role="menuitem" aria-label="Export leads" aria-description={leadCountForMenuLabel ? `${leadCountForMenuLabel} will be exported` : undefined} title={leadCountForMenuLabel ? `${leadCountForMenuLabel} will be exported` : "Export leads"} disabled={exporting} onClick={() => { setImportMenuOpen(false); setExportMenuPos(getViewportDropdownPosition(importMenuRef, 180)); setExportMenuOpen(true); }} style={{ ...dropdownItemStyle, display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12, width: "100%", boxSizing: "border-box" }}><span style={{ display: "inline-flex", alignItems: "center", gap: 8 }}><Upload size={14} /> Export leads</span>{leadCountForMenuLabel && <span aria-hidden="true" style={{ flexShrink: 0, padding: "2px 7px", borderRadius: 999, background: "#f1edff", color: "#6847d4", fontSize: "0.72rem", fontWeight: 650 }}>{leadCountForMenuLabel}</span>}</button>}
          <button type="button" role="menuitem" onClick={() => { setImportMenuOpen(false); setImportMenuPos(null); setShowRecentImport(true); }} style={dropdownItemStyle}><Eye size={14} aria-hidden="true" /> View recent import status</button>
          <button type="button" role="menuitem" onClick={() => { setImportMenuOpen(false); setImportMenuPos(null); setShowImportHistory(true); }} style={dropdownItemStyle}><Eye size={14} aria-hidden="true" /> View import history</button>
        </div>,
        document.body,
      )}

      {showRecentImport && renderGenericDialog(
        <div className={genericCrm ? "generic-import-dialog-overlay" : undefined} role="dialog" aria-modal="true" aria-labelledby="recent-import-title" style={{ position: "fixed", inset: 0, zIndex: 1100, background: genericCrm ? "rgba(0, 0, 0, 0.48)" : "rgba(15, 23, 42, 0.58)", backdropFilter: genericCrm ? "blur(14px)" : "blur(6px)", WebkitBackdropFilter: genericCrm ? "blur(14px)" : "blur(6px)", display: "grid", placeItems: "center", padding: 16 }} onClick={() => { setShowRecentImport(false); setHistoryDownloadMenu(null); }}>
          <div className={`glass${genericCrm ? " generic-import-dialog-card" : ""}`} style={{ width: genericCrm ? "min(1500px, calc(100vw - 32px))" : "min(380px, 100%)", maxHeight: genericCrm ? "calc(100dvh - 32px)" : undefined, padding: genericCrm ? 20 : 16, background: "var(--modal-bg, #fff)", color: genericCrm ? "var(--text-primary)" : undefined, opacity: 1, backdropFilter: "none", WebkitBackdropFilter: "none", border: "1px solid var(--border-color)", borderRadius: 10, boxShadow: "var(--shadow-lg, 0 18px 45px rgba(0,0,0,.2))", overflow: "hidden", ...(genericCrm ? { boxSizing: "border-box", display: "flex", flexDirection: "column" } : {}) }} onClick={(event) => event.stopPropagation()}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 12, flex: "0 0 auto" }}><h2 id="recent-import-title" style={{ margin: 0, fontSize: "1rem" }}>Your recent import</h2><button type="button" aria-label="Close recent import" title="Close recent import" onClick={() => setShowRecentImport(false)} style={{ ...modalCloseButtonStyle, ...(genericCrm ? genericModalCloseButtonStyle : {}) }}><X size={18} strokeWidth={2.25} aria-hidden="true" /></button></div>
            {recentImport && genericCrm ? (
              <div data-testid="generic-recent-import-table-scroll" style={{ overflow: "auto", minHeight: 0, maxWidth: "100%", maxHeight: "calc(100dvh - 108px)", scrollbarGutter: "stable both-edges" }}>
                <table data-testid="generic-recent-import-table" style={{ width: GENERIC_IMPORT_HISTORY_COLUMNS.reduce((total, column) => total + historyColumnWidths[column], 0), minWidth: GENERIC_IMPORT_HISTORY_COLUMNS.reduce((total, column) => total + historyColumnWidths[column], 0), tableLayout: "fixed", borderCollapse: "separate", borderSpacing: 0, fontSize: "0.82rem" }}>
                  <colgroup>{GENERIC_IMPORT_HISTORY_COLUMNS.map((column) => <col key={column} style={{ width: historyColumnWidths[column] }} />)}</colgroup>
                  <thead><tr>{GENERIC_IMPORT_HISTORY_COLUMNS.map((heading) => <th key={heading} aria-label={heading} style={{ position: "sticky", top: 0, zIndex: 2, width: historyColumnWidths[heading], minWidth: historyColumnWidths[heading], maxWidth: historyColumnWidths[heading], textAlign: "left", padding: "0.7rem 1rem 0.7rem 0.7rem", borderBottom: "1px solid var(--border-color)", borderRight: "1px solid var(--border-color)", color: "var(--text-primary)", whiteSpace: "nowrap", background: "var(--modal-bg, #ffffff)", opacity: 1 }}>{heading}<span role="separator" aria-orientation="vertical" aria-label={`Resize recent ${heading} column`} title={`Drag to resize ${heading}`} onPointerDown={(event) => startImportHistoryColumnResize(event, heading)} style={{ position: "absolute", top: 0, right: -4, width: 9, height: "100%", cursor: "col-resize", touchAction: "none", userSelect: "none", borderRight: "3px solid var(--accent-color)" }} /></th>)}</tr></thead>
                  <tbody><tr>
                    <td style={{ padding: "0.75rem", borderBottom: "1px solid var(--border-color)", borderRight: "1px solid var(--border-color)", fontWeight: 600, overflow: "visible" }}><div style={{ display: "flex", alignItems: "center", gap: 8, minWidth: 0 }}><span style={{ minWidth: 0, overflow: "hidden", overflowWrap: "anywhere" }}>{recentImport.fileName}</span>{(Number(recentImport.inserted || 0) + Number(recentImport.updated || 0)) > 0 && renderGenericHistoryDownloadButton(recentImport)}</div></td>
                    <td style={{ padding: "0.75rem", borderBottom: "1px solid var(--border-color)", borderRight: "1px solid var(--border-color)", whiteSpace: "nowrap" }}>{recentImport.inserted} {actionEye(recentImport, "created", "created")}</td>
                    <td style={{ padding: "0.75rem", borderBottom: "1px solid var(--border-color)", borderRight: "1px solid var(--border-color)", whiteSpace: "nowrap" }}>{recentImport.updated} {actionEye(recentImport, "updated", "updated")}</td>
                    <td style={{ padding: "0.75rem", borderBottom: "1px solid var(--border-color)", borderRight: "1px solid var(--border-color)", whiteSpace: "nowrap" }}>{recentImport.skipped} {actionEye(recentImport, "skipped", "skipped")}</td>
                    <td style={{ padding: "0.75rem", borderBottom: "1px solid var(--border-color)", borderRight: "1px solid var(--border-color)", color: recentImport.errors ? "var(--danger-color, #dc2626)" : "inherit", whiteSpace: "nowrap" }}>{recentImport.errors} {actionEye(recentImport, "errors", "error")}</td>
                    <td style={{ padding: "0.75rem", borderBottom: "1px solid var(--border-color)", borderRight: "1px solid var(--border-color)" }}><span style={{ color: recentImport.errors ? "var(--warning-color)" : "var(--success-color)", fontWeight: 600 }}>{recentImport.errors ? "Completed, with errors" : "Completed"}</span></td>
                    <td style={{ padding: "0.75rem", borderBottom: "1px solid var(--border-color)", borderRight: "1px solid var(--border-color)", whiteSpace: "nowrap" }}>{formatDateTime(recentImport.completedAt)}</td>
                    <td style={{ padding: "0.75rem", borderBottom: "1px solid var(--border-color)", whiteSpace: "nowrap" }}><button type="button" className="btn-secondary" disabled={!recentImport.contacts?.length} onClick={() => viewImportedLeads(recentImport)}>{recentImport.contacts?.length ? "View leads" : "No leads"}</button></td>
                  </tr></tbody>
                </table>
              </div>
            ) : recentImport ? (
              <div style={{ border: "1px solid var(--border-color)", borderRadius: 8, padding: 14 }}>
                <strong style={{ display: "block", marginBottom: 10, overflowWrap: "anywhere" }}>{recentImport.fileName}</strong>
                <div style={{ fontSize: "0.82rem", color: "var(--text-secondary)", marginBottom: 12 }}>{formatDateTime(recentImport.completedAt)}</div>
                <div style={{ display: "grid", gridTemplateColumns: "repeat(4, 1fr)", gap: 8, textAlign: "center" }}>{[["Created", recentImport.inserted], ["Updated", recentImport.updated], ["Skipped", recentImport.skipped], ["Errors", recentImport.errors]].map(([labelText, value]) => <div key={labelText}><div style={{ fontSize: "0.75rem", color: "var(--text-secondary)" }}>{labelText}</div><strong>{value}</strong></div>)}</div>
              </div>
            ) : <p style={{ margin: 0, color: "var(--text-secondary)" }}>No imports completed yet.</p>}
          </div>
        </div>
      )}

      {showImportHistory && renderGenericDialog(
        <div className={genericCrm ? "generic-import-dialog-overlay" : undefined} role="dialog" aria-modal="true" aria-labelledby="import-history-title" style={{ position: "fixed", inset: 0, zIndex: 1100, background: genericCrm ? "rgba(0, 0, 0, 0.48)" : "rgba(15, 23, 42, 0.58)", opacity: 1, backdropFilter: genericCrm ? "blur(14px)" : "blur(6px)", WebkitBackdropFilter: genericCrm ? "blur(14px)" : "blur(6px)", display: "grid", placeItems: "center", padding: 16, ...(genericCrm ? { boxSizing: "border-box", overflow: "hidden", isolation: "isolate" } : {}) }} onClick={() => { setShowImportHistory(false); setHistoryDownloadMenu(null); }}>
          <div className={`glass${genericCrm ? " generic-import-dialog-card" : ""}`} style={{ width: "min(1500px, calc(100vw - 32px))", maxHeight: genericCrm ? "calc(100dvh - 32px)" : "90vh", overflow: genericCrm ? "hidden" : "auto", padding: 20, background: "var(--modal-bg, #fff)", color: genericCrm ? "var(--text-primary)" : undefined, opacity: 1, backdropFilter: "none", WebkitBackdropFilter: "none", border: "1px solid var(--border-color)", borderRadius: 10, boxShadow: "var(--shadow-lg, 0 18px 45px rgba(0,0,0,.2))", ...(genericCrm ? { boxSizing: "border-box", display: "flex", flexDirection: "column" } : {}) }} onClick={(event) => event.stopPropagation()}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 14, ...(genericCrm ? { flex: "0 0 auto" } : {}) }}><h2 id="import-history-title" style={{ margin: 0, fontSize: "1.05rem" }}>Past imports</h2><button type="button" aria-label="Close import history" title="Close import history" onClick={() => { setShowImportHistory(false); setHistoryDownloadMenu(null); }} style={{ ...modalCloseButtonStyle, ...(genericCrm ? genericModalCloseButtonStyle : {}) }}><X size={18} strokeWidth={2.25} aria-hidden="true" /></button></div>
            {importHistory.length ? (
              <div data-testid={genericCrm ? "generic-import-history-table-scroll" : undefined} style={{ overflowX: "auto", ...(genericCrm ? { overflowY: "auto", flex: "0 1 auto", minHeight: 0, maxWidth: "100%", maxHeight: "calc(100dvh - 112px)", scrollbarGutter: "stable both-edges" } : {}) }}>
                <table data-testid={genericCrm ? "generic-import-history-table" : undefined} style={{ width: genericCrm ? GENERIC_IMPORT_HISTORY_COLUMNS.reduce((total, column) => total + historyColumnWidths[column], 0) : "100%", minWidth: genericCrm ? GENERIC_IMPORT_HISTORY_COLUMNS.reduce((total, column) => total + historyColumnWidths[column], 0) : 1280, tableLayout: genericCrm ? "fixed" : undefined, borderCollapse: genericCrm ? "separate" : "collapse", borderSpacing: genericCrm ? 0 : undefined, fontSize: "0.82rem" }}>
                  {genericCrm && <colgroup>{GENERIC_IMPORT_HISTORY_COLUMNS.map((column) => <col key={column} style={{ width: historyColumnWidths[column] }} />)}</colgroup>}
                  <thead><tr>{(genericCrm ? GENERIC_IMPORT_HISTORY_COLUMNS : ["Import label", "Created", "Updated", "Skipped", "Errors", "Status", "Imported at", "Contacts"]).map((heading) => <th key={heading} aria-label={heading} style={{ textAlign: "left", padding: genericCrm ? "0.85rem 1rem 0.85rem 0.7rem" : "0.7rem", borderBottom: genericCrm ? "2px solid var(--border-color)" : "1px solid var(--border-color)", borderRight: genericCrm ? "1px solid var(--border-color)" : undefined, color: genericCrm ? "var(--text-primary)" : "var(--text-secondary)", whiteSpace: "nowrap", ...(genericCrm ? { position: "sticky", top: 0, zIndex: 3, width: historyColumnWidths[heading], minWidth: historyColumnWidths[heading], maxWidth: historyColumnWidths[heading], background: "color-mix(in srgb, var(--modal-bg, #fff) 94%, var(--text-primary) 6%)", opacity: 1 } : {}), ...(!genericCrm && heading === "Contacts" ? { position: "sticky", right: 0, zIndex: 2, background: "var(--modal-bg, #fff)" } : {}) }}>{heading}{genericCrm && <span role="separator" aria-orientation="vertical" aria-label={`Resize ${heading} column`} title={`Drag to resize ${heading}`} onPointerDown={(event) => startImportHistoryColumnResize(event, heading)} style={{ position: "absolute", top: 0, right: -4, width: 9, height: "100%", cursor: "col-resize", touchAction: "none", userSelect: "none", borderRight: "3px solid var(--accent-color)" }} />}</th>)}</tr></thead>
                  <tbody>{importHistory.map((item) => <tr key={item.id}>
                    <td style={{ padding: "0.75rem", borderBottom: "1px solid var(--border-color)", borderRight: genericCrm ? "1px solid var(--border-color)" : undefined, fontWeight: 600, minWidth: genericCrm ? 0 : 180, maxWidth: genericCrm ? historyColumnWidths["Import label"] : 280, overflow: genericCrm ? "visible" : undefined, overflowWrap: "anywhere" }}>{genericCrm ? <div style={{ display: "flex", alignItems: "center", gap: 8, minWidth: 0 }}><span style={{ minWidth: 0, overflow: "hidden", overflowWrap: "anywhere" }}>{item.fileName}</span>{(Number(item.inserted || 0) + Number(item.updated || 0)) > 0 && renderGenericHistoryDownloadButton(item)}</div> : <><div>{item.fileName}</div>{(Number(item.inserted || 0) + Number(item.updated || 0)) > 0 && <button type="button" className="btn-secondary" title="Download created and updated records" aria-label={`Download created and updated records from ${item.fileName}`} onClick={() => downloadImportReport(item, "csv")} style={{ marginTop: 6, display: "inline-flex", alignItems: "center", justifyContent: "center", gap: 6, minWidth: 112, padding: "0.45rem 0.7rem" }}><Download size={14} /> Download</button>}</>}</td>
                    <td style={{ padding: "0.75rem", borderBottom: "1px solid var(--border-color)", borderRight: genericCrm ? "1px solid var(--border-color)" : undefined, whiteSpace: "nowrap" }}>{item.inserted} {actionEye(item, "created", "created")}</td>
                    <td style={{ padding: "0.75rem", borderBottom: "1px solid var(--border-color)", borderRight: genericCrm ? "1px solid var(--border-color)" : undefined, whiteSpace: "nowrap" }}>{item.updated} {actionEye(item, "updated", "updated")}</td>
                    <td style={{ padding: "0.75rem", borderBottom: "1px solid var(--border-color)", borderRight: genericCrm ? "1px solid var(--border-color)" : undefined, whiteSpace: "nowrap" }}>{item.skipped} {actionEye(item, "skipped", "skipped")}</td>
                    <td style={{ padding: "0.75rem", borderBottom: "1px solid var(--border-color)", borderRight: genericCrm ? "1px solid var(--border-color)" : undefined, color: item.errors ? "var(--danger-color, #dc2626)" : "inherit", whiteSpace: "nowrap" }}>{item.errors} {actionEye(item, "errors", "error")}</td>
                    <td style={{ padding: "0.75rem", borderBottom: "1px solid var(--border-color)", borderRight: genericCrm ? "1px solid var(--border-color)" : undefined, minWidth: genericCrm ? 0 : 150, overflow: genericCrm ? "hidden" : undefined }}><span style={{ color: item.errors ? "var(--warning-color)" : "var(--success-color)", fontWeight: 600 }}>{item.errors ? "Completed, with errors" : "Completed"}</span></td>
                    <td style={{ padding: "0.75rem", borderBottom: "1px solid var(--border-color)", borderRight: genericCrm ? "1px solid var(--border-color)" : undefined, whiteSpace: "nowrap", minWidth: genericCrm ? 0 : 190, overflow: genericCrm ? "hidden" : undefined }}>{formatDateTime(item.completedAt)}</td>
                    <td style={{ padding: "0.75rem", borderBottom: "1px solid var(--border-color)", minWidth: genericCrm ? 0 : 140, maxWidth: genericCrm ? historyColumnWidths.Leads : undefined, overflow: genericCrm ? "hidden" : undefined, whiteSpace: "nowrap", position: genericCrm ? undefined : "sticky", right: genericCrm ? undefined : 0, zIndex: genericCrm ? undefined : 1, background: "var(--modal-bg, #fff)", boxShadow: genericCrm ? undefined : "-8px 0 12px -12px rgba(15, 23, 42, 0.45)" }}><button type="button" className="btn-secondary" disabled={!item.contacts?.length} onClick={() => viewImportedLeads(item)}>{item.contacts?.length ? (genericCrm ? "View leads" : "View contacts") : (genericCrm ? "No leads" : "No contacts")}</button></td>
                  </tr>)}</tbody>
                </table>
              </div>
            ) : <p style={{ margin: 0, color: "var(--text-secondary)" }}>No imports completed yet.</p>}
          </div>
        </div>
      )}

      {historyDownloadMenu && createPortal(
        <div role="menu" aria-label={`Download ${historyDownloadMenu.item.fileName} format`} style={{ ...dropdownMenuStyle, position: "fixed", top: historyDownloadMenu.top, left: historyDownloadMenu.left, zIndex: 1300, minWidth: 160 }}>
          <button type="button" role="menuitem" onClick={() => { const item = historyDownloadMenu.item; setHistoryDownloadMenu(null); downloadImportReport(item, "csv"); }} style={dropdownItemStyle}>CSV</button>
          <button type="button" role="menuitem" onClick={() => { const item = historyDownloadMenu.item; setHistoryDownloadMenu(null); downloadImportReport(item, "xlsx"); }} style={dropdownItemStyle}>Excel (XLSX)</button>
        </div>,
        document.body,
      )}

      {contactsImport && (
        <div className={genericCrm ? "generic-import-dialog-overlay" : undefined} role="dialog" aria-modal="true" aria-labelledby="import-contacts-title" style={{ position: "fixed", inset: 0, zIndex: 1150, background: genericCrm ? "rgba(0, 0, 0, 0.48)" : "rgba(15, 23, 42, 0.58)", backdropFilter: genericCrm ? "blur(14px)" : "blur(6px)", WebkitBackdropFilter: genericCrm ? "blur(14px)" : "blur(6px)", display: "grid", placeItems: "center", padding: 16, ...(genericCrm ? { boxSizing: "border-box", overflow: "hidden" } : {}) }} onClick={() => setContactsImport(null)}>
          <div className={`glass${genericCrm ? " generic-import-dialog-card" : ""}`} style={{ width: genericCrm ? "min(1200px, 100%)" : "min(1000px, 100%)", maxHeight: genericCrm ? "calc(100dvh - 32px)" : "85vh", height: genericCrm ? "min(720px, calc(100dvh - 32px))" : undefined, minHeight: genericCrm ? 0 : undefined, overflow: genericCrm ? "hidden" : "auto", padding: 16, background: "var(--modal-bg, #fff)", color: genericCrm ? "var(--text-primary)" : undefined, opacity: 1, backdropFilter: "none", WebkitBackdropFilter: "none", border: "1px solid var(--border-color)", borderRadius: 10, ...(genericCrm ? { boxSizing: "border-box", display: "flex", flexDirection: "column" } : {}) }} onClick={(event) => event.stopPropagation()}>
            <div style={{ marginBottom: genericCrm ? 6 : 14, minWidth: 0, flex: genericCrm ? "0 0 auto" : undefined }}>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 16, minWidth: 0 }}>
                <h2 id="import-contacts-title" style={{ margin: 0, minWidth: 0, flex: genericCrm ? "1 1 auto" : undefined, overflowWrap: "anywhere", fontSize: "1.05rem" }}>{genericCrm ? "Leads" : "Contacts"} from {contactsImport.fileName}</h2>
                <div style={{ display: "flex", alignItems: "center", gap: 12, flexShrink: 0 }}>
                  {genericCrm && <strong data-testid="generic-imported-leads-total" style={{ padding: "0.45rem 0.75rem", borderRadius: 999, background: "var(--accent-bg)", color: "var(--primary-color, var(--accent-color))", whiteSpace: "nowrap" }}>Total leads: {contactsImport.leadRows.length.toLocaleString()}</strong>}
                  <button type="button" aria-label={genericCrm ? "Close imported leads" : "Close imported contacts"} onClick={() => setContactsImport(null)} style={{ ...modalCloseButtonStyle, ...(genericCrm ? genericModalCloseButtonStyle : {}) }}><X size={18} strokeWidth={2.25} aria-hidden="true" /></button>
                </div>
              </div>
              {genericCrm && <div data-testid="generic-imported-leads-legend" style={{ display: "flex", gap: 18, flexWrap: "wrap", marginTop: 6, fontSize: "0.8rem" }}><span style={{ color: "#4f46e5" }}><span aria-hidden="true">●</span> Blue rows are exact duplicate submissions.</span><span style={{ color: "#dc2626" }}><span aria-hidden="true">●</span> Red rows are deleted or unavailable in Leads.</span></div>}
            </div>
            {genericCrm ? (
              <>
                <div className="generic-imported-leads-table-scroll" data-testid="generic-imported-leads-table" role="region" aria-label="Imported leads table. Scroll horizontally to view all columns." tabIndex={0} style={{ overflowX: "auto", overflowY: "auto", flex: "1 1 auto", width: "100%", minWidth: 0, minHeight: 0, maxWidth: "100%", boxSizing: "border-box", overscrollBehavior: "contain", WebkitOverflowScrolling: "touch", scrollbarGutter: "stable both-edges" }}>
                  <table className="generic-imported-leads-grid" style={{ width: Math.max(900, contactsImport.columns.reduce((total, column) => total + (importLeadColumnWidths[column] || getImportedLeadColumnWidth(column, contactsImport.leadRows)), 0)), minWidth: "100%", tableLayout: "fixed", borderCollapse: "separate", borderSpacing: 0, fontSize: "0.82rem" }}>
                    <colgroup>{contactsImport.columns.map((column) => <col key={column} style={{ width: importLeadColumnWidths[column] || getImportedLeadColumnWidth(column, contactsImport.leadRows) }} />)}</colgroup>
                    <thead><tr>{contactsImport.columns.map((heading) => {
                      const headerWidth = importLeadColumnWidths[heading] || getImportedLeadColumnWidth(heading, contactsImport.leadRows);
                      return <th key={heading} aria-label={heading} title={heading} style={{ position: "sticky", top: 0, zIndex: 2, width: headerWidth, minWidth: headerWidth, maxWidth: headerWidth, textAlign: "left", verticalAlign: "middle", padding: "0.7rem 1rem 0.7rem 0.7rem", borderBottom: "1px solid var(--border-color)", borderRight: "1px solid var(--border-color)", opacity: 1, whiteSpace: "nowrap", overflow: "visible", textOverflow: "clip" }}>{heading}<span role="separator" aria-orientation="vertical" aria-label={`Resize ${heading} column`} title={`Drag to resize ${heading}`} onPointerDown={(event) => startImportedLeadColumnResize(event, heading)} style={{ position: "absolute", top: 0, right: -4, width: 9, height: "100%", cursor: "col-resize", touchAction: "none", userSelect: "none", borderRight: "3px solid var(--accent-color)" }} /></th>;
                    })}</tr></thead>
                    <tbody>{contactsImport.leadRows.map((row, rowIndex) => {
                      return <tr key={rowIndex} data-lead-state={row.leadState} data-duplicate={row.duplicate ? "true" : "false"}>{contactsImport.columns.map((column) => {
                        const columnWidth = importLeadColumnWidths[column] || getImportedLeadColumnWidth(column, contactsImport.leadRows);
                        const keepOnOneLine = ["id", "tags"].includes(String(column).trim().toLowerCase());
                        return <td key={column} data-column={column} title={String(row.values?.[column] ?? "")} style={{ width: columnWidth, minWidth: columnWidth, maxWidth: columnWidth, padding: "0.7rem", borderBottom: "1px solid var(--border-color)", borderRight: "1px solid #e2e8f0", whiteSpace: keepOnOneLine ? "nowrap" : "pre-wrap", wordBreak: "normal", overflowWrap: "normal", overflow: "hidden", textOverflow: keepOnOneLine ? "clip" : undefined }}>{formatImportedLeadTimestamp(column, row.values?.[column], genericLeadTimeZone, row) || "—"}</td>;
                      })}</tr>;
                    })}</tbody>
                  </table>
                  {!contactsImport.leadRows.length && <p style={{ color: "var(--text-secondary)" }}>No imported lead rows are available.</p>}
                </div>
              </>
            ) : (
              <div style={{ overflowX: "auto" }}><table style={{ width: "100%", minWidth: 720, borderCollapse: "collapse", fontSize: "0.82rem" }}><thead><tr>{["Name", "Email", "Phone", "Company", "Title", "Status", "Source"].map((heading) => <th key={heading} style={{ textAlign: "left", padding: "0.7rem", borderBottom: "1px solid var(--border-color)", color: "var(--text-secondary)" }}>{heading}</th>)}</tr></thead><tbody>{contactsImport.contacts.map((contact) => <tr key={contact.id}>{[contact.name, contact.email, contact.phone, contact.company, contact.title, contact.status, contact.source].map((value, index) => <td key={index} style={{ padding: "0.7rem", borderBottom: "1px solid var(--border-color)" }}>{value || "—"}</td>)}</tr>)}</tbody></table></div>
            )}
          </div>
        </div>
      )}

      {actionImport && (
        <div role="dialog" aria-modal="true" aria-labelledby="import-action-title" style={{ position: "fixed", inset: 0, zIndex: 1150, background: genericCrm ? "rgba(0, 0, 0, 0.48)" : "rgba(15, 23, 42, 0.58)", backdropFilter: genericCrm ? "blur(14px)" : "blur(6px)", WebkitBackdropFilter: genericCrm ? "blur(14px)" : "blur(6px)", display: "grid", placeItems: "center", padding: 16, ...(genericCrm ? { boxSizing: "border-box", overflow: "hidden" } : {}) }} onClick={() => setActionImport(null)}>
          <div className="glass" style={{ width: "min(1200px, 100%)", maxHeight: "85vh", overflow: genericCrm ? "hidden" : "auto", padding: 16, background: "var(--modal-bg, #fff)", opacity: 1, backdropFilter: "none", WebkitBackdropFilter: "none", border: "1px solid var(--border-color)", borderRadius: 10, ...(genericCrm ? { boxSizing: "border-box", height: "calc(100% - 32px)", maxHeight: "calc(100% - 32px)", display: "flex", flexDirection: "column" } : {}) }} onClick={(event) => event.stopPropagation()}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 14 }}><h2 id="import-action-title" style={{ margin: 0, fontSize: "1.05rem" }}>{actionImport.action === "errors" ? "Errors" : genericCrm && (actionImport.action === "created" || actionImport.action === "updated") ? `${actionImport.action === "created" ? "Created" : "Updated"} leads` : `${actionImport.action[0].toUpperCase()}${actionImport.action.slice(1)} records`} from {actionImport.fileName}</h2><button type="button" aria-label="Close import action data" onClick={() => setActionImport(null)} style={modalCloseButtonStyle}><X size={18} strokeWidth={2.25} aria-hidden="true" /></button></div>
            {actionImport.rows.length ? (
              <div data-testid={genericCrm ? "generic-import-action-table-scroll" : undefined} style={{ overflowX: "auto", maxWidth: "100%", ...(genericCrm ? { overflowY: "auto", flex: "1 1 auto", minHeight: 0, scrollbarGutter: "stable both-edges" } : {}) }}>
                <table data-testid={genericCrm ? "generic-import-action-table" : undefined} className="csv-import-data-table" style={{ width: genericCrm ? Math.max(actionImportTableWidth, 900) : "max-content", minWidth: "100%", tableLayout: genericCrm ? "fixed" : "auto", borderCollapse: genericCrm ? "separate" : "collapse", borderSpacing: genericCrm ? 0 : undefined, fontSize: "0.82rem" }}>
                  {genericCrm && <colgroup>{actionImportHeadings.map((column) => <col key={column} style={{ width: actionImportColumnWidths[column] || getImportActionColumnWidth(column, actionImport.rows) }} />)}</colgroup>}
                  <thead><tr>{actionImportHeadings.map((heading) => {
                    const columnWidth = actionImportColumnWidths[heading] || getImportActionColumnWidth(heading, actionImport.rows);
                    return <th key={heading} aria-label={heading} title={heading} style={{ textAlign: "left", padding: genericCrm ? "0.7rem 1rem 0.7rem 0.7rem" : "0.7rem", borderBottom: "1px solid var(--border-color)", borderRight: genericCrm ? "1px solid #cbd5e1" : undefined, color: "var(--text-secondary)", whiteSpace: "nowrap", minWidth: genericCrm ? columnWidth : heading === "reason" ? 260 : 120, ...(genericCrm ? { position: "sticky", top: 0, zIndex: 3, width: columnWidth, maxWidth: columnWidth, background: "#eef2ff", opacity: 1 } : {}) }}>{heading}{genericCrm && <span role="separator" aria-orientation="vertical" aria-label={`Resize ${heading} column`} title={`Drag to resize ${heading}`} onPointerDown={(event) => startImportActionColumnResize(event, heading)} style={{ position: "absolute", top: 0, right: -4, width: 9, height: "100%", cursor: "col-resize", touchAction: "none", userSelect: "none", borderRight: "3px solid #818cf8" }} />}</th>;
                  })}</tr></thead>
                  <tbody>{actionImport.rows.map((row, index) => <tr key={`${row.id || row.rowNumber || "row"}-${index}`} style={{ color: actionImport.action === "skipped" || actionImport.action === "errors" ? "#dc2626" : actionImport.action === "updated" ? "#b45309" : "inherit" }}>{actionImportHeadings.map((heading) => {
                    const columnWidth = actionImportColumnWidths[heading] || getImportActionColumnWidth(heading, actionImport.rows);
                    const displayValue = genericCrm ? formatImportedLeadTimestamp(heading, row[heading], genericLeadTimeZone, row) : row[heading];
                    return <td key={heading} style={{ width: columnWidth, minWidth: columnWidth, maxWidth: columnWidth, padding: "0.7rem", borderBottom: "1px solid var(--border-color)", borderRight: genericCrm ? "1px solid #e2e8f0" : undefined, verticalAlign: "top", whiteSpace: genericCrm ? "nowrap" : "pre-wrap", overflow: genericCrm ? "hidden" : undefined, textOverflow: genericCrm ? "ellipsis" : undefined, overflowWrap: genericCrm ? "normal" : "anywhere" }} title={genericCrm ? String(displayValue || "—") : undefined}>{displayValue || "—"}</td>;
                  })}</tr>)}</tbody>
                </table>
              </div>
            ) : <p style={{ margin: 0, color: "var(--text-secondary)" }}>{actionImport.expectedCount ? "Detailed row data was not stored for this older import." : "No records in this category."}</p>}
          </div>
        </div>
      )}

      {errorsImport && (
        <div role="dialog" aria-modal="true" aria-labelledby="import-errors-title" style={{ position: "fixed", inset: 0, zIndex: 1150, background: genericCrm ? "rgba(0, 0, 0, 0.48)" : "rgba(15, 23, 42, 0.58)", backdropFilter: genericCrm ? "blur(14px)" : "blur(6px)", WebkitBackdropFilter: genericCrm ? "blur(14px)" : "blur(6px)", display: "grid", placeItems: "center", padding: 16, ...(genericCrm ? { boxSizing: "border-box", overflow: "hidden" } : {}) }} onClick={() => setErrorsImport(null)}>
          <div className="glass" style={{ width: "min(1200px, 100%)", maxHeight: "85vh", overflow: genericCrm ? "hidden" : "auto", padding: 16, background: "var(--modal-bg, #fff)", opacity: 1, backdropFilter: "none", WebkitBackdropFilter: "none", border: "1px solid var(--border-color)", borderRadius: 10, ...(genericCrm ? { boxSizing: "border-box", height: "calc(100% - 32px)", maxHeight: "calc(100% - 32px)", display: "flex", flexDirection: "column" } : {}) }} onClick={(event) => event.stopPropagation()}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 14 }}><h2 id="import-errors-title" style={{ margin: 0, fontSize: "1.05rem" }}>Import errors from {errorsImport.fileName}</h2><button type="button" aria-label="Close import errors" onClick={() => setErrorsImport(null)} style={modalCloseButtonStyle}><X size={18} strokeWidth={2.25} aria-hidden="true" /></button></div>
            {errorsImport.rows.length ? <div style={{ overflowX: "auto", maxWidth: "100%", ...(genericCrm ? { overflowY: "auto", flex: "1 1 auto", minHeight: 0 } : {}) }}><table className="csv-import-data-table" style={{ width: "max-content", minWidth: "100%", tableLayout: "auto", borderCollapse: genericCrm ? "separate" : "collapse", borderSpacing: genericCrm ? 0 : undefined, fontSize: "0.82rem" }}><thead><tr>{errorsImportHeadings.map((heading) => <th key={heading} style={{ textAlign: "left", padding: "0.7rem", borderBottom: "1px solid var(--border-color)", color: "var(--text-secondary)", whiteSpace: "nowrap", minWidth: heading === "reason" ? 260 : 120, ...(genericCrm ? { position: "sticky", top: 0, zIndex: 3, background: "#eef2ff", opacity: 1 } : {}) }}>{heading}</th>)}</tr></thead><tbody>{errorsImport.rows.map((row, index) => <tr key={`${row.rowNumber || "row"}-${index}`}>{errorsImportHeadings.map((heading) => <td key={heading} style={{ padding: "0.7rem", borderBottom: "1px solid var(--border-color)", verticalAlign: "top", whiteSpace: "pre-wrap", overflowWrap: "anywhere", minWidth: heading === "reason" ? 260 : 120 }}>{(genericCrm ? formatImportedLeadTimestamp(heading, row[heading], genericLeadTimeZone, row) : row[heading]) || "—"}</td>)}</tr>)}</tbody></table></div> : <p style={{ margin: 0, color: "var(--text-secondary)" }}>No error details were recorded for this import.</p>}
          </div>
        </div>
      )}

      {showImport && (
        <ImportModal
          entity={entity}
          label={displayLabel}
          formats={formats}
          forceSync={forceSync}
          templateUrl={templateUrl}
          metaUrl={metaUrl}
          importUrl={importUrl}
          importAsyncUrl={importAsyncUrl}
          jobUrl={jobUrl}
          skipMeta={skipMeta}
          initialExpectedHeaders={expectedHeaders}
          onClose={() => setShowImport(false)}
          genericLeadWizard={genericLeadWizard}
          genericCrm={genericCrm}
          opaqueModal={opaqueModal}
          downloadBaseName={downloadBaseName}
          mappingFields={mappingFields}
          refreshImportHistory={() => fetchApi("/api/csv/contacts/import-history", { silent: true })
            .then((rows) => {
              const history = Array.isArray(rows) ? rows : [];
              setImportHistory(history);
              setRecentImport(history[0] || null);
            })
            .catch(() => {})}
          onImported={(result) => {
            // Only refresh the parent's list if at least one row landed.
            if (onImported && (result.inserted || result.imported || result.updated)) onImported(result);
          }}
        />
      )}
    </>
  );
}

// -- Import modal --------------------------------------------------

function LeadImportStatusWarning({ message, canCustomize, onClose, onManage }) {
  const { hasPermission, isReady } = usePermissions();
  const canManage = canCustomize && isReady && hasPermission("settings", "manage");
  const dialogRef = useRef(null);
  useEffect(() => {
    const previousFocus = document.activeElement;
    dialogRef.current?.focus();
    return () => previousFocus?.focus?.();
  }, []);

  return (
    <div style={{ position: "fixed", inset: 0, zIndex: 1200, display: "flex", alignItems: "center", justifyContent: "center", padding: 16, background: "rgba(0,0,0,0.5)" }} onClick={(event) => event.stopPropagation()}>
      <div ref={dialogRef} tabIndex={-1} role="alertdialog" aria-modal="true" aria-labelledby="lead-import-status-warning-title" aria-describedby="lead-import-status-warning-message"
        style={{ width: "min(520px, 100%)", maxHeight: "90vh", overflowY: "auto", padding: "1.5rem", borderRadius: 14, background: "var(--modal-bg, #ffffff)", color: "var(--text-primary)", border: "1px solid var(--border-color)", boxShadow: "0 20px 55px rgba(0,0,0,0.3)" }}
        onKeyDown={(event) => {
          if (event.key === "Escape") { event.stopPropagation(); onClose(); }
          if (event.key === "Tab") {
            const buttons = Array.from(dialogRef.current.querySelectorAll("button"));
            const first = buttons[0];
            const last = buttons[buttons.length - 1];
            if (event.shiftKey && (document.activeElement === first || document.activeElement === dialogRef.current)) { event.preventDefault(); last?.focus(); }
            else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
          }
        }}>
        <h3 id="lead-import-status-warning-title" style={{ display: "flex", alignItems: "center", gap: 8, margin: 0 }}><AlertTriangle size={22} style={{ color: "var(--warning-color, #d97706)" }} />Manage lead statuses before importing</h3>
        <p id="lead-import-status-warning-message" style={{ lineHeight: 1.5, overflowWrap: "anywhere" }}>{message}</p>
        {canCustomize && isReady && !canManage && <p style={{ color: "var(--text-secondary)" }}>Ask an administrator to manage these lead statuses.</p>}
        <div style={{ display: "flex", justifyContent: "flex-end", gap: 8, marginTop: "1.25rem" }}>
          <button type="button" onClick={onClose} style={secondaryBtnStyle}>Back to mapping</button>
          {canManage && <button type="button" onClick={onManage} style={primaryBtnStyle}>Manage lead statuses</button>}
        </div>
      </div>
    </div>
  );
}

function ImportModal({
  entity,
  label,
  onClose,
  onImported,
  forceSync = false,
  formats = ["csv"],
  templateUrl = null,
  metaUrl = null,
  importUrl = null,
  importAsyncUrl = null,
  jobUrl = null,
  skipMeta = false,
  initialExpectedHeaders = [],
  genericLeadWizard = false,
  genericCrm = false,
  opaqueModal = false,
  downloadBaseName = null,
  mappingFields = [],
  refreshImportHistory = null,
}) {
  const notify = useNotify();
  const fileInputRef = useRef(null);
  const previewScrollRef = useRef(null);
  const validateLeadStatuses = genericCrm && genericLeadWizard && entity === "contacts";
  const leadStatuses = useGenericLeadStatuses(validateLeadStatuses);
  const [showStatusWarning, setShowStatusWarning] = useState(false);
  const [showLeadStatusManager, setShowLeadStatusManager] = useState(false);
  // Retain all parsed values for option inference; the ten-row preview is
  // presentation only and must not define the imported field's option set.
  const importRowsRef = useRef([]);
  const manuallyExcludedHeadersRef = useRef(new Set());
  const [file, setFile] = useState(null);
  const [previewRows, setPreviewRows] = useState([]);
  const [previewHeaders, setPreviewHeaders] = useState([]);
  const [previewColumnWidths, setPreviewColumnWidths] = useState({});
  const [excludedHeaders, setExcludedHeaders] = useState([]);
  const [mappingSelections, setMappingSelections] = useState({});
  const [mappingFieldTypes, setMappingFieldTypes] = useState({});
  const [mappingWarnings, setMappingWarnings] = useState({});
  const [choosingAnotherProtectedField, setChoosingAnotherProtectedField] = useState([]);
  const [previewError, setPreviewError] = useState(null);
  const [thresholds, setThresholds] = useState({ rows: 5000, bytes: 5 * 1024 * 1024 });
  const [expectedHeaders, setExpectedHeaders] = useState(initialExpectedHeaders);
  // Columns the server accepts but doesn't require. Kept separate so the
  // preview only warns about genuinely missing columns.
  const [optionalHeaders, setOptionalHeaders] = useState([]);
  const [submitting, setSubmitting] = useState(false);
  const [result, setResult] = useState(null);
  const [jobId, setJobId] = useState(null);
  const [wizardStep, setWizardStep] = useState(genericLeadWizard ? 1 : 2);
  const [genericImportMode, setGenericImportMode] = useState("leads");
  const [dynamicLeadFields, setDynamicLeadFields] = useState([]);
  const [staffMembers, setStaffMembers] = useState([]);
  const [staffLoaded, setStaffLoaded] = useState(false);
  const [showAddField, setShowAddField] = useState(false);
  const [addingFieldFor, setAddingFieldFor] = useState("");
  const [fieldEditorMode, setFieldEditorMode] = useState("add");
  const [newFieldLabel, setNewFieldLabel] = useState("");
  const [newFieldLabelError, setNewFieldLabelError] = useState("");
  const [newFieldType, setNewFieldType] = useState("text");
  const [newFieldOptions, setNewFieldOptions] = useState("");
  const [newFieldRequired, setNewFieldRequired] = useState(false);
  const [savingNewField, setSavingNewField] = useState(false);
  const [showOwnerWarning, setShowOwnerWarning] = useState(false);
  const [showInlineStaffModal, setShowInlineStaffModal] = useState(false);
  const [showInlineStaffPassword, setShowInlineStaffPassword] = useState(false);
  const [inlineStaffSaving, setInlineStaffSaving] = useState(false);
  const [inlineStaffRoles, setInlineStaffRoles] = useState([]);
  const [staffResolutionChoices, setStaffResolutionChoices] = useState({});
  const [staffResolutionRef, setStaffResolutionRef] = useState("");
  const [staffResolutionOpen, setStaffResolutionOpen] = useState(false);
  const [staffResolutionDraft, setStaffResolutionDraft] = useState({ action: "assign", assignments: [] });
  const [inlineStaffDraft, setInlineStaffDraft] = useState({
    name: "",
    email: "",
    password: "",
    jobTitle: "",
    workNumber: "",
    mobileNumber: "",
    reportingTo: "",
    rbacRoleId: "",
  });

  useEffect(() => {
    if (!genericLeadWizard || wizardStep !== 4 || !previewScrollRef.current) return;
    previewScrollRef.current.scrollTop = 0;
    previewScrollRef.current.scrollLeft = 0;
  }, [genericLeadWizard, wizardStep]);

  const optionFieldTypes = new Set(["dropdown", "radio", "multiselect"]);
  const displayedPreviewHeaders = previewHeaders.length ? previewHeaders : expectedHeaders;
  const visibleDataPreviewHeaders = genericLeadWizard
    ? previewHeaders.filter((header) => !excludedHeaders.includes(header))
    : previewHeaders;
  const genericPreviewTableWidth = visibleDataPreviewHeaders.reduce((total, header) => (
    total + (previewColumnWidths[header] || getGenericPreviewColumnWidth(header, previewRows))
  ), 0);

  const availableMappingFields = buildAvailableMappingFields(mappingFields, dynamicLeadFields, genericLeadWizard);
  const statusHeaders = validateLeadStatuses ? previewHeaders.filter((header) => (
    !excludedHeaders.includes(header)
    && (normalizeMappingIdentity(header) === "status" || mappingSelections[header] === "status")
  )) : [];
  const normalizeStatus = (value) => {
    const key = String(value ?? "").trim().toLowerCase();
    return ({ new: "lead", prospect: "contacted", customer: "won", junk: "unqualified" })[key] || key;
  };
  const allowedStatuses = new Set(leadStatuses.options.flatMap((option) => (
    [normalizeStatus(option.value), normalizeStatus(option.label)]
  )));
  const unknownStatuses = statusHeaders.length ? [...new Map(importRowsRef.current.flatMap((row) => (
    statusHeaders.map((header) => String(row[header] ?? "").trim())
      .filter((value) => value && !allowedStatuses.has(normalizeStatus(value)))
      .map((value) => [normalizeStatus(value), value])
  ))).values()] : [];
  const statusWarning = statusHeaders.length && (!leadStatuses.ready || leadStatuses.error)
    ? "Lead statuses could not be verified. Please reload and try again."
    : unknownStatuses.length
      ? `Unknown lead status(es): ${unknownStatuses.join(", ")}. Please manage your lead statuses first, then import again.`
      : "";
  useEffect(() => {
    if (!statusWarning) setShowStatusWarning(false);
  }, [statusWarning]);
  const sortedMappingFields = [...availableMappingFields].sort((left, right) => (
    getMappingFieldLabel(left).localeCompare(getMappingFieldLabel(right), undefined, { sensitivity: "base" })
  ));

  const findMappingField = (value) => {
    return findAvailableMappingField(availableMappingFields, value);
  };

  const initializeMapping = (headers) => {
    const selections = {};
    const types = {};
    const unmatched = [];
    const warnings = {};
    const usedTargets = new Set();
    const orderedHeaders = genericLeadWizard
      ? [...headers].sort((left, right) => {
          const leftField = findExactMappingField(availableMappingFields, left);
          const rightField = findExactMappingField(availableMappingFields, right);
          const leftIsKey = leftField && normalizeMappingIdentity(leftField.fieldKey || leftField.key || leftField.id) === normalizeMappingIdentity(left);
          const rightIsKey = rightField && normalizeMappingIdentity(rightField.fieldKey || rightField.key || rightField.id) === normalizeMappingIdentity(right);
          return Number(rightIsKey) - Number(leftIsKey);
        })
      : headers;
    orderedHeaders.forEach((header) => {
      if (genericLeadWizard && getProtectedSystemImportField(header)) {
        unmatched.push(header);
        return;
      }
      const field = genericLeadWizard ? findExactMappingField(availableMappingFields, header) : findMappingField(header);
      if (!field) {
        if (genericLeadWizard) unmatched.push(header);
        return;
      }
      const key = getMappingFieldValue(field);
      if (genericLeadWizard && usedTargets.has(key)) {
        unmatched.push(header);
        warnings[header] = "This CRM field is already selected. You cannot select a column multiple times, otherwise it will override.";
        return;
      }
      selections[header] = key;
      types[header] = normalizeFieldType(field.fieldType);
      usedTargets.add(key);
    });
    setMappingSelections(selections);
    setMappingFieldTypes(types);
    setMappingWarnings(warnings);
    setChoosingAnotherProtectedField([]);
    setMappingWarnings({});
    // Unmapped columns are opt-in: keep them visible for review, but do not
    // import them until the user maps them to a CRM field.
    if (genericLeadWizard) setExcludedHeaders(unmatched);
  };

  const openAddFieldFor = (header, mode = "add", suggestedLabel = header) => {
    setAddingFieldFor(header);
    setFieldEditorMode(mode);
    setNewFieldLabel(suggestedLabel);
    setNewFieldLabelError("");
    setShowAddField(true);
  };

  const updateMappingFor = (header, value) => {
    if (value === "__add_new_field__") {
      openAddFieldFor(header, "add");
      return;
    }
    const selectedField = availableMappingFields.find(
      (field) => getMappingFieldValue(field) === value,
    );
    const duplicateMessage = "This CRM field is already selected. You cannot select a column multiple times, otherwise it will override.";
    const conflictingHeaders = genericLeadWizard && value
      ? Object.entries(mappingSelections)
        .filter(([mappedHeader, mappedValue]) => mappedHeader !== header
          && normalizeMappingIdentity(mappedValue) === normalizeMappingIdentity(value))
        .map(([mappedHeader]) => mappedHeader)
      : [];
    setMappingSelections((current) => {
      const next = { ...current, [header]: value };
      conflictingHeaders.forEach((mappedHeader) => { delete next[mappedHeader]; });
      if (!value) delete next[header];
      return next;
    });
    if (genericLeadWizard && value) {
      manuallyExcludedHeadersRef.current.delete(header);
      setExcludedHeaders((current) => [
        ...new Set([
          ...current.filter((item) => item !== header),
          ...conflictingHeaders,
        ]),
      ]);
      setMappingWarnings((current) => {
        const next = { ...current };
        delete next[header];
        conflictingHeaders.forEach((mappedHeader) => { next[mappedHeader] = duplicateMessage; });
        return next;
      });
    } else if (genericLeadWizard) {
      setMappingWarnings((current) => {
        const next = { ...current };
        delete next[header];
        return next;
      });
    }
    setMappingFieldTypes((current) => ({
      ...current,
      [header]: normalizeFieldType(selectedField?.fieldType || current[header]),
    }));
  };

  const resetAddField = () => {
    setShowAddField(false);
    setAddingFieldFor("");
    setFieldEditorMode("add");
    setNewFieldLabel("");
    setNewFieldLabelError("");
    setNewFieldType("text");
    setNewFieldOptions("");
    setNewFieldRequired(false);
  };

  const validateNewFieldLabel = (value = newFieldLabel) => {
    const label = String(value || "").trim();
    const protectedField = getProtectedSystemImportField(label);
    const error = !label
      ? "Label is required."
      : protectedField
        ? `${protectedField.name} is a system-managed CRM field. Use a different name, such as ${protectedField.suggestedLabel}.`
        : "";
    setNewFieldLabelError(error);
    return !error;
  };

  const createField = async () => {
    const labelText = newFieldLabel.trim();
    if (!validateNewFieldLabel(labelText)) return;
    const options = newFieldOptions.split(",").map((option) => option.trim()).filter(Boolean);
    if (optionFieldTypes.has(newFieldType) && !options.length) {
      notify.error("Enter at least one option, separated by commas");
      return;
    }
    setSavingNewField(true);
    try {
      const created = await fetchApi("/api/lead-custom-fields", {
        method: "POST",
        body: JSON.stringify({
          label: labelText,
          fieldType: newFieldType,
          isRequired: newFieldRequired,
          ...(optionFieldTypes.has(newFieldType) ? { options } : {}),
        }),
      });
      const createdField = normalizeDynamicLeadField(created?.field || created);
      setDynamicLeadFields((fields) => [...fields, createdField]);
      if (addingFieldFor) {
        setMappingSelections((current) => ({ ...current, [addingFieldFor]: getMappingFieldValue(createdField) }));
        setMappingFieldTypes((current) => ({ ...current, [addingFieldFor]: normalizeFieldType(createdField.fieldType || newFieldType) }));
        if (getProtectedSystemImportField(addingFieldFor)) {
          setExcludedHeaders((current) => current.filter((header) => header !== addingFieldFor));
        }
      }
      notify.success("Field created");
      resetAddField();
    } catch (e) {
      notify.error(e?.message || "Failed to create field");
    } finally {
      setSavingNewField(false);
    }
  };

  // Pull entity meta so we can show the column list pre-upload + know the
  // async thresholds.
  useEffect(() => {
    if (skipMeta) return undefined;
    fetchApi(metaUrl || `/api/wellness/csv/${entity}`, { silent: true })
      .then((meta) => {
        setExpectedHeaders(meta.headers || []);
        setOptionalHeaders(meta.optionalHeaders || []);
        if (meta.thresholds) setThresholds(meta.thresholds);
      })
      .catch(() => { /* gate denied - submit will show the real error */ });
  }, [entity, metaUrl, skipMeta]);

  useEffect(() => {
    if (!genericLeadWizard) return undefined;
    fetchApi("/api/lead-custom-fields", { silent: true })
      .then((data) => {
        const fields = Array.isArray(data) ? data : (data?.fields || data?.customFields || []);
        setDynamicLeadFields(fields.map(normalizeDynamicLeadField));
      })
      .catch(() => setDynamicLeadFields([]));
    return undefined;
  }, [genericLeadWizard]);

  useEffect(() => {
    if (!genericLeadWizard) return undefined;
    setStaffLoaded(false);
    fetchApi("/api/staff", { silent: true })
      .then((data) => setStaffMembers(Array.isArray(data) ? data : []))
      .catch(() => setStaffMembers([]))
      .finally(() => setStaffLoaded(true));
    return undefined;
  }, [genericLeadWizard]);

  const unmatchedStaffReferences = (() => {
    if (!genericLeadWizard || !previewHeaders.length || !staffLoaded) return { salesOwners: [], createdBy: [], updatedBy: [] };
    const knownOwners = new Set(
      staffMembers.flatMap((member) => [member.id, member.email, member.name]
        .filter((value) => value !== null && value !== undefined && String(value).trim() !== "")
        .map((value) => normalizeMappingIdentity(value))),
    );
    const findUnmatched = (header) => {
      if (!header) return [];
      return [...new Set(importRowsRef.current
      .map((row) => String(row?.[header] ?? "").trim())
      .filter(Boolean)
      .filter((value) => !knownOwners.has(normalizeMappingIdentity(value))))];
    };
    const findIncludedHeader = (fieldKey) => previewHeaders.find(
      (header) => !excludedHeaders.includes(header) && mappingSelections[header] === fieldKey,
    );
    const salesOwners = findUnmatched(findIncludedHeader("assignedTo"))
      .filter((value) => !staffResolutionChoices[`assignedTo:${normalizeMappingIdentity(value)}`]);
    return {
      salesOwners,
      createdBy: findUnmatched(findIncludedHeader("createdById")),
      updatedBy: findUnmatched(findIncludedHeader("updatedById")),
    };
  })();
  const unmatchedSalesOwners = unmatchedStaffReferences.salesOwners;
  const unmatchedStaffMembers = [
    ...unmatchedStaffReferences.salesOwners,
    ...unmatchedStaffReferences.createdBy,
    ...unmatchedStaffReferences.updatedBy,
  ].filter((value, index, values) => values.indexOf(value) === index);
  const salesOwnerHeader = previewHeaders.find((header) => (
    !excludedHeaders.includes(header) && mappingSelections[header] === "assignedTo"
  ));
  const staffForReference = (value) => staffMembers.find((member) => (
    [member.id, member.email, member.name]
      .filter((item) => item !== null && item !== undefined && String(item).trim() !== "")
      .some((item) => normalizeMappingIdentity(item) === normalizeMappingIdentity(value))
  ));
  const createdByHeader = previewHeaders.find((header) => (
    !excludedHeaders.includes(header) && mappingSelections[header] === "createdById"
  ));
  const updatedByHeader = previewHeaders.find((header) => (
    !excludedHeaders.includes(header) && mappingSelections[header] === "updatedById"
  ));
  const staffReferenceIssues = [
    { target: "assignedTo", label: "sales owner", header: salesOwnerHeader },
    { target: "createdById", label: "created by", header: createdByHeader },
    { target: "updatedById", label: "updated by", header: updatedByHeader },
  ].flatMap(({ target, label, header }) => (header
    ? [...new Set(importRowsRef.current.map((row) => String(row?.[header] ?? "").trim()).filter(Boolean))]
      .map((value) => ({ target, label, header, value, staff: staffForReference(value) }))
      .filter(({ staff, target }) => (target === "assignedTo" ? !staff || staff.deactivatedAt : staff?.deactivatedAt))
    : []));
  const salesOwnerIssues = staffReferenceIssues;
  const staffResolutionKey = (issue) => `${issue.target}:${normalizeMappingIdentity(issue.value)}`;
  const staffResolutionPersonKey = (issue) => normalizeMappingIdentity(
    issue.staff?.id || issue.staff?.email || issue.staff?.name || issue.value,
  );
  const unresolvedSalesOwnerIssues = salesOwnerIssues.filter((issue) => !staffResolutionChoices[staffResolutionKey(issue)]);
  const activeStaffMembers = staffMembers.filter((member) => !member.deactivatedAt);
  const currentSalesOwnerIssue = unresolvedSalesOwnerIssues.find((issue) => staffResolutionKey(issue) === staffResolutionRef);
  const currentSalesOwnerCount = currentSalesOwnerIssue && currentSalesOwnerIssue.header
    ? importRowsRef.current.filter((row) => normalizeMappingIdentity(row?.[currentSalesOwnerIssue.header]) === normalizeMappingIdentity(currentSalesOwnerIssue.value)).length
    : 0;
  const assignmentTotal = staffResolutionDraft.assignments.reduce((total, assignment) => {
    const count = Number(assignment.count);
    return total + (Number.isInteger(count) && count > 0 ? count : 0);
  }, 0);
  const assignmentHasInvalidRows = staffResolutionDraft.assignments.some((assignment) => (
    !assignment.userId || !Number.isInteger(Number(assignment.count)) || Number(assignment.count) <= 0
  ));
  const missingStaffWarningTitle = unmatchedStaffReferences.salesOwners.length > 0
    && unmatchedStaffReferences.createdBy.length === 0
    && unmatchedStaffReferences.updatedBy.length === 0
    ? "Sales owner(s) not found in Staff"
    : unmatchedStaffReferences.createdBy.length > 0
      && unmatchedStaffReferences.salesOwners.length === 0
      && unmatchedStaffReferences.updatedBy.length === 0
      ? "Created by user(s) not found in Staff"
      : unmatchedStaffReferences.updatedBy.length > 0
        && unmatchedStaffReferences.salesOwners.length === 0
        && unmatchedStaffReferences.createdBy.length === 0
        ? "Updated by user(s) not found in Staff"
        : "Staff member(s) not found in Staff";

  const openInlineStaffModal = async () => {
    setShowInlineStaffPassword(false);
    const missingStaffReference = currentSalesOwnerIssue?.value
      || unmatchedSalesOwners[0]
      || unmatchedStaffReferences.createdBy[0]
      || unmatchedStaffReferences.updatedBy[0]
      || "";
    setInlineStaffDraft({
      name: missingStaffReference,
      email: "",
      password: "",
      jobTitle: "",
      workNumber: "",
      mobileNumber: "",
      reportingTo: "",
      rbacRoleId: "",
    });
    setShowInlineStaffModal(true);
    try {
      const response = await fetchApi("/api/roles", { silent: true });
      const roles = Array.isArray(response?.roles)
        ? response.roles.filter((role) => (!role.userType || role.userType === "STAFF") && role.isActive !== false)
        : [];
      setInlineStaffRoles(roles);
    } catch {
      setInlineStaffRoles([]);
    }
  };

  const openNextStaffResolution = (preferredIssue = null) => {
    const next = preferredIssue || unresolvedSalesOwnerIssues[0];
    const nextCount = next && next.header
      ? importRowsRef.current.filter((row) => normalizeMappingIdentity(row?.[next.header]) === normalizeMappingIdentity(next.value)).length
      : 0;
    setStaffResolutionRef(next ? staffResolutionKey(next) : "");
    setStaffResolutionOpen(Boolean(next));
    setStaffResolutionDraft({
      action: next?.staff?.deactivatedAt ? "keep" : "assign",
      assignments: next ? [{ userId: activeStaffMembers[0]?.id ? String(activeStaffMembers[0].id) : "", count: nextCount || 1 }] : [],
    });
  };

  const applyStaffResolution = () => {
    if (!currentSalesOwnerIssue) return;
    const key = staffResolutionKey(currentSalesOwnerIssue);
    const relatedIssues = salesOwnerIssues.filter((issue) => (
      staffResolutionPersonKey(issue) === staffResolutionPersonKey(currentSalesOwnerIssue)
    ));
    if (staffResolutionDraft.action === "keep") {
      setStaffResolutionChoices((current) => relatedIssues.reduce(
        (next, issue) => ({ ...next, [staffResolutionKey(issue)]: { action: "keep" } }),
        { ...current, [key]: { action: "keep" } },
      ));
      return;
    }
    const assignments = staffResolutionDraft.assignments
      .filter((assignment) => assignment.userId && Number(assignment.count) > 0)
      .map((assignment) => ({ userId: String(assignment.userId), count: Math.floor(Number(assignment.count)) }));
    if (!assignments.length || assignments.reduce((total, assignment) => total + assignment.count, 0) !== currentSalesOwnerCount) {
      notify.error(`Assign exactly ${currentSalesOwnerCount} lead(s) for ${currentSalesOwnerIssue.value}.`);
      return;
    }
    setStaffResolutionChoices((current) => relatedIssues.reduce((next, issue) => {
      const issueCount = issue.header
        ? importRowsRef.current.filter((row) => normalizeMappingIdentity(row?.[issue.header]) === normalizeMappingIdentity(issue.value)).length
        : currentSalesOwnerCount;
      const issueAssignments = issueCount === currentSalesOwnerCount
        ? assignments
        : [{ userId: assignments[0].userId, count: issueCount }];
      return { ...next, [staffResolutionKey(issue)]: { action: "assign", assignments: issueAssignments } };
    }, { ...current, [key]: { action: "assign", assignments } }));
  };

  const buildGenericImportRows = () => {
    if (!genericLeadWizard || !Object.keys(staffResolutionChoices).length) return importRowsRef.current;
    const counters = {};
    return importRowsRef.current.map((row) => staffReferenceIssues.reduce((nextRow, reference) => {
      const rawValue = String(nextRow?.[reference.header] ?? "").trim();
      const choice = staffResolutionChoices[`${reference.target}:${normalizeMappingIdentity(rawValue)}`];
      if (!reference.header || !choice || choice.action !== "assign") return nextRow;
      const counterKey = `${reference.target}:${normalizeMappingIdentity(rawValue)}`;
      const index = counters[counterKey] || 0;
      let cursor = 0;
      let selected = choice.assignments[choice.assignments.length - 1];
      for (const assignment of choice.assignments) {
        cursor += assignment.count;
        if (index < cursor) {
          selected = assignment;
          break;
        }
      }
      counters[counterKey] = index + 1;
      return { ...nextRow, [reference.header]: selected.userId };
    }, row));
  };

  const buildGenericPreviewRows = () => {
    const rows = buildGenericImportRows();
    if (!genericLeadWizard) return rows;
    return rows.map((row) => staffReferenceIssues.reduce((nextRow, reference) => {
      const staff = staffMembers.find((member) => String(member.id) === String(nextRow?.[reference.header]));
      return staff ? { ...nextRow, [reference.header]: staff.name || staff.email || nextRow[reference.header] } : nextRow;
    }, row));
  };

  const saveInlineStaff = async () => {
    const name = inlineStaffDraft.name.trim();
    const email = inlineStaffDraft.email.trim();
    if (!name) return notify.error("Please enter the staff member's name.");
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return notify.error("Please enter a valid work email address.");
    if (inlineStaffDraft.password.length < 6) return notify.error("Password must be at least 6 characters.");
    const workNumberError = validateGenericCrmPhone(inlineStaffDraft.workNumber, "Work number");
    if (workNumberError) return notify.error(workNumberError);
    if (genericCrm && !String(inlineStaffDraft.mobileNumber || "").trim()) return notify.error("Mobile number is required.");
    const mobileNumberError = validateGenericCrmPhone(inlineStaffDraft.mobileNumber, "Mobile number");
    if (mobileNumberError) return notify.error(mobileNumberError);
    if (!inlineStaffDraft.rbacRoleId) return notify.error("Please choose a role.");
    const selectedRole = inlineStaffRoles.find((role) => String(role.id) === String(inlineStaffDraft.rbacRoleId));
    const accessTier = ["ADMIN", "MANAGER", "USER"].includes(String(selectedRole?.key || "").toUpperCase())
      ? String(selectedRole.key).toUpperCase()
      : "USER";
    setInlineStaffSaving(true);
    try {
      const createdStaffResponse = await fetchApi("/api/staff", {
        method: "POST",
        body: JSON.stringify({
          name,
          email,
          password: inlineStaffDraft.password,
          role: accessTier,
          jobTitle: inlineStaffDraft.jobTitle,
          workNumber: inlineStaffDraft.workNumber,
          mobileNumber: inlineStaffDraft.mobileNumber,
          reportingToId: inlineStaffDraft.reportingTo || null,
          rbacRoleId: Number(inlineStaffDraft.rbacRoleId),
        }),
      });
      notify.success(`${name} added to the team.`);
      setShowInlineStaffModal(false);
      const staff = await fetchApi("/api/staff", { silent: true });
      const createdStaff = createdStaffResponse?.staff || createdStaffResponse?.user || createdStaffResponse;
      const refreshedStaffList = Array.isArray(staff) ? staff : [];
      const createdStaffAlreadyListed = createdStaff && typeof createdStaff === "object"
        && refreshedStaffList.some((member) => String(member.id) === String(createdStaff.id));
      const refreshedStaff = createdStaff && typeof createdStaff === "object" && createdStaff.id && !createdStaffAlreadyListed
        ? [...refreshedStaffList, createdStaff]
        : refreshedStaffList;
      const refreshedStaffKeys = new Set(refreshedStaff.flatMap((member) => (
        [member.id, member.email, member.name]
          .filter((item) => item !== null && item !== undefined && String(item).trim() !== "")
          .map((item) => normalizeMappingIdentity(item))
      )));
      const stillMissingStaff = [salesOwnerHeader, createdByHeader, updatedByHeader]
        .filter(Boolean)
        .flatMap((header) => importRowsRef.current
          .map((row) => String(row?.[header] ?? "").trim())
          .filter(Boolean)
          .filter((value) => !refreshedStaffKeys.has(normalizeMappingIdentity(value))))
        .filter((value, index, values) => values.indexOf(value) === index);
      setStaffMembers(refreshedStaff);
      setShowOwnerWarning(stillMissingStaff.length > 0);
      setStaffResolutionRef("");
      setStaffResolutionOpen(stillMissingStaff.length === 0);
    } catch (error) {
      if (!error.status) notify.error(error.message || "Failed to add staff member.");
    } finally {
      setInlineStaffSaving(false);
    }
  };

  useEffect(() => {
    if (!genericLeadWizard || !showOwnerWarning) return undefined;
    const refreshStaff = () => {
      fetchApi("/api/staff", { silent: true })
        .then((data) => setStaffMembers(Array.isArray(data) ? data : []))
        .catch(() => {});
    };
    const intervalId = setInterval(refreshStaff, 1500);
    return () => clearInterval(intervalId);
  }, [genericLeadWizard, showOwnerWarning]);

  useEffect(() => {
    if (showOwnerWarning && staffLoaded && unmatchedStaffMembers.length === 0) {
      setShowOwnerWarning(false);
    }
  }, [showOwnerWarning, staffLoaded, unmatchedStaffMembers.length]);

  useEffect(() => {
    const missingSalesOwnerDialogOpen = Boolean(
      staffResolutionOpen
      && currentSalesOwnerIssue
      && currentSalesOwnerIssue.target === "assignedTo"
      && !currentSalesOwnerIssue.staff,
    );
    if (staffResolutionOpen && unmatchedStaffMembers.length > 0 && !missingSalesOwnerDialogOpen) {
      setStaffResolutionOpen(false);
      setStaffResolutionRef("");
      setShowOwnerWarning(true);
    }
  }, [staffResolutionOpen, currentSalesOwnerIssue, unmatchedStaffMembers.length]);

  useEffect(() => {
    if (!staffResolutionOpen || !genericLeadWizard || !staffLoaded || !unresolvedSalesOwnerIssues.length) {
      setStaffResolutionRef("");
      return;
    }
    if (!staffResolutionRef || !unresolvedSalesOwnerIssues.some((issue) => staffResolutionKey(issue) === staffResolutionRef)) {
      const next = unresolvedSalesOwnerIssues[0];
      if (next) {
        const count = importRowsRef.current.filter((row) => normalizeMappingIdentity(row?.[next.header]) === normalizeMappingIdentity(next.value)).length;
        setStaffResolutionRef(staffResolutionKey(next));
        setStaffResolutionDraft({
          action: next.staff?.deactivatedAt ? "keep" : "assign",
          assignments: [{ userId: activeStaffMembers[0]?.id ? String(activeStaffMembers[0].id) : "", count }],
        });
      }
    }
  }, [staffResolutionOpen, genericLeadWizard, staffLoaded, salesOwnerIssues, unresolvedSalesOwnerIssues, staffResolutionRef, activeStaffMembers]);

  // The custom-field request and spreadsheet parsing run independently. If
  // the file is parsed first, rematch its still-unmapped headers as soon as
  // the saved database fields arrive. Preserve every manual mapping the user
  // has already chosen.
  useEffect(() => {
    if (!genericLeadWizard || !previewHeaders.length) return;
    const fields = buildAvailableMappingFields(mappingFields, dynamicLeadFields, genericLeadWizard);
    setMappingSelections((current) => {
      const next = { ...current };
      const usedTargets = new Set(Object.values(next));
      let changed = false;
      for (const header of previewHeaders) {
        if (next[header]) continue;
        if (getProtectedSystemImportField(header)) continue;
        const field = findExactMappingField(fields, header);
        if (!field) continue;
        const key = getMappingFieldValue(field);
        if (usedTargets.has(key)) continue;
        next[header] = key;
        usedTargets.add(key);
        changed = true;
      }
      return changed ? next : current;
    });
    setMappingFieldTypes((current) => {
      const next = { ...current };
      let changed = false;
      for (const header of previewHeaders) {
        if (mappingSelections[header] || next[header]) continue;
        if (getProtectedSystemImportField(header)) continue;
        const field = findExactMappingField(fields, header);
        if (!field) continue;
        next[header] = normalizeFieldType(field.fieldType);
        changed = true;
      }
      return changed ? next : current;
    });
    setExcludedHeaders((current) => {
      const next = current.filter((header) => (
        manuallyExcludedHeadersRef.current.has(header)
        || mappingWarnings[header]
        || getProtectedSystemImportField(header)
        || (!findExactMappingField(fields, header) && !mappingSelections[header])
      ));
      const excluded = new Set(next);
      for (const header of previewHeaders) {
        if (
          mappingWarnings[header]
          || (!mappingSelections[header] && !findExactMappingField(fields, header) && !canDeriveLeadFieldKey(header))
        ) excluded.add(header);
      }
      return next.length === current.length && excluded.size === current.length
        ? current
        : [...excluded];
    });
  }, [dynamicLeadFields, genericLeadWizard, mappingFields, mappingSelections, mappingWarnings, previewHeaders]);

  const downloadTemplate = async (format = "csv") => {
    try {
      const token = getAuthToken();
      const base = templateUrl || `/api/wellness/csv/${entity}/template`;
      // Multi-format template endpoints accept format=csv|xlsx. The legacy
      // single-format endpoint ignores the param (always returns CSV) - fine.
      const url = formats.length > 1 ? `${base}?format=${encodeURIComponent(format)}` : base;
      const res = await fetch(url, {
        headers: token ? { Authorization: `Bearer ${token}` } : {},
      });
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        notify.error(body.error || `Template download failed (${res.status})`);
        return;
      }
      const blob = await res.blob();
      const a = document.createElement("a");
      a.href = URL.createObjectURL(blob);
      const ext = FORMAT_META[format].ext || "csv";
      a.download = `${downloadBaseName || entity}-template.${ext}`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(a.href);
    } catch (e) {
      notify.error(`Template download failed: ${e.message}`);
    }
  };

  const handleFile = async (f) => {
    importRowsRef.current = [];
    manuallyExcludedHeadersRef.current.clear();
    setFile(f);
    setResult(null);
    setJobId(null);
    setPreviewError(null);
    setPreviewRows([]);
    setPreviewHeaders([]);
    setPreviewColumnWidths({});
    setExcludedHeaders([]);
    setMappingSelections({});
    setMappingFieldTypes({});
    setMappingWarnings({});
    setStaffResolutionChoices({});
    setStaffResolutionRef("");
    setStaffResolutionOpen(false);
    setStaffResolutionDraft({ action: "assign", assignments: [] });
    if (!f) return;
    if (genericLeadWizard) setWizardStep(3);
    // XLSX is binary - we don't ship a SheetJS bundle to the client just for
    // preview. The header + per-row validation still runs server-side on
    // submit, and any errors come back in the result.errors[] envelope.
    const looksXlsx = /\.xlsx$/i.test(f.name || "")
      || f.type === "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
      || f.type === "application/vnd.ms-excel";
    if (looksXlsx) {
      // The generic mapping wizard must show the actual workbook columns.
      // Wellness keeps its existing server-side XLSX preview behavior.
      if (!genericLeadWizard) return;
      try {
        const XLSX = await import("xlsx");
        const workbook = XLSX.read(await f.arrayBuffer(), { type: "array" });
        const sheet = workbook.Sheets[workbook.SheetNames[0]];
        const rows = XLSX.utils.sheet_to_json(sheet, { header: 1, raw: false, defval: "" });
        const rawHeaders = (rows[0] || []).map((header) => String(header).trim());
        const stableHeaders = makeStableImportHeaders(rawHeaders, rows.slice(1));
        const headers = stableHeaders.filter(Boolean);
        const records = rows.slice(1).map((cells) => Object.fromEntries(
          stableHeaders.flatMap((header, index) => header ? [[header, cells[index] ?? ""]] : []),
        ));
        importRowsRef.current = records;
        setPreviewHeaders(headers);
        initializeMapping(headers);
        setPreviewRows(records.slice(0, 10));
      } catch (e) {
        setPreviewError(e.message || "Failed to read Excel file");
      }
      return;
    }
    try {
      const text = await f.text();
      const { headers, rows } = parseCsvClient(text, genericLeadWizard);
      importRowsRef.current = rows;
      setPreviewHeaders(headers);
      initializeMapping(headers);
      setPreviewRows(rows.slice(0, 10));
      // Generic CRM has a dedicated mapping step where arbitrary spreadsheet
      // columns can be mapped to an existing field or turned into a new custom
      // field. Requiring the template's literal header names before that step
      // defeats the mapper (for example, "First name" can be mapped instead
      // of requiring a column literally named "name"). Other verticals keep
      // the existing strict template validation.
      if (!genericLeadWizard) {
        const optional = new Set(optionalHeaders);
        const missing = expectedHeaders.filter((h) => !headers.includes(h) && !optional.has(h));
        if (missing.length) {
          setPreviewError(`Missing required column(s): ${missing.join(", ")}`);
        }
      }
    } catch (e) {
      setPreviewError(e.message || "Failed to parse CSV");
    }
  };

  const goToFinalize = () => {
    if (!file) return;
    if (statusWarning) { setShowStatusWarning(true); return; }

    if (unmatchedStaffMembers.length) {
      setShowOwnerWarning(true);
      return;
    }
    if (unresolvedSalesOwnerIssues.length) {
      openNextStaffResolution();
      return;
    }

    if (genericLeadWizard) {
      const invalidHeaders = previewHeaders
        .filter((header) => {
        if (excludedHeaders.includes(header)) return false;
        if (mappingSelections[header] || findExactMappingField(availableMappingFields, header)) return false;
        return !canDeriveLeadFieldKey(header);
      });
      if (invalidHeaders.length) {
        const message = `Invalid or missing column headers: ${invalidHeaders.slice(0, 5).join(", ")}. The first row must contain column names (for example: name, email, phone). Download the Excel template and copy your data below its header row.`;
        setPreviewError(message);
        notify.error(message);
        return;
      }
    }

    if (genericLeadWizard) setPreviewRows(buildGenericPreviewRows().slice(0, 10));
    setWizardStep(4);
  };

  const startPreviewColumnResize = (event, column) => {
    event.preventDefault();
    event.stopPropagation();
    const startX = event.clientX;
    const startWidth = previewColumnWidths[column]
      || getGenericPreviewColumnWidth(column, previewRows);
    const onPointerMove = (moveEvent) => {
      const nextWidth = Math.max(100, Math.min(800, startWidth + moveEvent.clientX - startX));
      setPreviewColumnWidths((current) => ({ ...current, [column]: nextWidth }));
    };
    const onPointerUp = () => {
      document.removeEventListener("pointermove", onPointerMove);
      document.removeEventListener("pointerup", onPointerUp);
    };
    document.addEventListener("pointermove", onPointerMove);
    document.addEventListener("pointerup", onPointerUp);
  };

  const doImport = async () => {
    if (!file) return;
    if (statusWarning) { setShowStatusWarning(true); return; }

    if (unmatchedStaffMembers.length) {
      setShowOwnerWarning(true);
      return;
    }
    if (unresolvedSalesOwnerIssues.length) {
      openNextStaffResolution();
      return;
    }

    if (genericLeadWizard) {
      const invalidHeaders = previewHeaders
        .filter((header) => {
        if (excludedHeaders.includes(header)) return false;
        if (mappingSelections[header] || findExactMappingField(availableMappingFields, header)) return false;
        return !canDeriveLeadFieldKey(header);
      });
      if (invalidHeaders.length) {
        const message = `Invalid or missing column headers: ${invalidHeaders.slice(0, 5).join(", ")}. The first row must contain column names (for example: name, email, phone). Download the Excel template and copy your data below its header row.`;
        setPreviewError(message);
        notify.error(message);
        return;
      }
    }

    setSubmitting(true);
    if (genericLeadWizard) setWizardStep(4);
    setResult(null);
    setJobId(null);

    const tooBig = file.size > thresholds.bytes;
    const tooLong = previewRows.length === 10 && file.size > 100 * 1024; // heuristic; the row count is properly checked server-side

    // Generic Leads has a synchronous contacts importer, but no Wellness-style
    // job endpoint. Keep its large uploads on the contacts route instead of
    // falling back to /api/wellness/csv/contacts/import/async.
    const useAsync = !genericLeadWizard && !forceSync && (tooBig || tooLong);
    const endpoint = useAsync ?
      (importAsyncUrl || `/api/wellness/csv/${entity}/import/async`)
      : (importUrl || `/api/wellness/csv/${entity}/import`);

    try {
      let resolvedMappings = Object.fromEntries(
        Object.entries(mappingSelections).filter(([header]) => !excludedHeaders.includes(header)),
      );
      let resolvedFieldTypes = Object.fromEntries(
        Object.entries(mappingFieldTypes).filter(([header]) => !excludedHeaders.includes(header)),
      );
      const fieldsCreatedDuringImport = [];

      if (genericLeadWizard) {
        // These are Generic CRM system fields, not custom fields. Keep them
        // out of the auto-create-field path so every import uses the same
        // status/lifecycle mapping even when the UI payload is stale.
        for (const header of previewHeaders) {
          if (excludedHeaders.includes(header)) continue;
          const normalizedHeader = String(header || "")
            .trim()
            .toLowerCase()
            .replace(/[^a-z0-9]+/g, "");
          if (normalizedHeader === "status") {
            resolvedMappings[header] = "status";
            resolvedFieldTypes[header] = "text";
          } else if (normalizedHeader === "lifecyclestage" || normalizedHeader === "lifecyclestagekey") {
            resolvedMappings[header] = "lifecycleStageKey";
            resolvedFieldTypes[header] = "dropdown";
          }
        }
        let knownFields = [...availableMappingFields];
        for (const header of previewHeaders) {
          if (excludedHeaders.includes(header)) continue;
          if (!String(header || "").trim()) continue;
          if (resolvedMappings[header]) continue;

          let field = findExactMappingField(knownFields, header);
          if (!field) {
            const fieldType = normalizeFieldType(resolvedFieldTypes[header]);
            const payload = {
              label: header,
              fieldType,
              isRequired: false,
            };
            if (optionFieldTypes.has(fieldType)) {
              const options = [...new Set(
                importRowsRef.current
                  .map((row) => String(row?.[header] ?? "").trim())
                  .filter(Boolean),
              )];
              if (!options.length) {
                throw new Error(`Add at least one option for the ${header} field before importing.`);
              }
              if (options.length > 50) {
                throw new Error(`The ${header} column has more than 50 options. Choose a text field or reduce its distinct values before importing.`);
              }
              payload.options = options;
            }

            try {
              field = await fetchApi("/api/lead-custom-fields", {
                method: "POST",
                body: JSON.stringify(payload),
              });
              field = normalizeDynamicLeadField(field?.field || field);
              fieldsCreatedDuringImport.push(field);
            } catch (error) {
              // Another tab or a previous import may have created the same
              // field after this modal loaded. Reload and reuse it rather
              // than failing the import with DUPLICATE_FIELD_KEY.
              if (error?.code !== "DUPLICATE_FIELD_KEY" && error?.status !== 409) throw error;
              const latest = await fetchApi("/api/lead-custom-fields", { silent: true });
              const latestFields = Array.isArray(latest) ? latest : (latest?.fields || latest?.customFields || []);
              knownFields = buildAvailableMappingFields(mappingFields, latestFields, genericLeadWizard);
              field = findExactMappingField(knownFields, header);
              if (!field) throw error;
            }
          }

          const fieldKey = getMappingFieldValue(field);
          resolvedMappings[header] = fieldKey;
          resolvedFieldTypes[header] = normalizeFieldType(field.fieldType || resolvedFieldTypes[header]);
          if (!knownFields.some((item) => getMappingFieldValue(item) === fieldKey)) {
            knownFields.push(field);
          }
        }

        if (fieldsCreatedDuringImport.length) {
          setDynamicLeadFields((current) => [...current, ...fieldsCreatedDuringImport]);
        }
        setMappingSelections(resolvedMappings);
        setMappingFieldTypes(resolvedFieldTypes);
      }

      // Generic CRM uses the synchronous contacts endpoint. Split large demo
      // imports into bounded requests so one slow/invalid row cannot time out
      // the whole file or prevent later rows from being checked.
      const genericRows = buildGenericImportRows();
      const genericChunkSize = 250;
      if (genericLeadWizard && genericRows.length > genericChunkSize) {
        const aggregate = {
          imported: 0,
          updated: 0,
          skipped: 0,
          errors: [],
          importedContacts: [],
        };
        const headers = previewHeaders.filter((header) => !excludedHeaders.includes(header));

        for (let offset = 0; offset < genericRows.length; offset += genericChunkSize) {
          const chunkRows = genericRows.slice(offset, offset + genericChunkSize);
          const csv = [
            headers.map(csvCell).join(","),
            ...chunkRows.map((row) => headers.map((header) => csvCell(row?.[header])).join(",")),
          ].join("\n");
          const chunkFile = new File([csv], file.name.replace(/\.(xlsx?|xls)$/i, ".csv"), { type: "text/csv" });
          const chunkForm = new FormData();
          chunkForm.append("file", chunkFile);
          chunkForm.append("mapping", JSON.stringify(resolvedMappings));
          chunkForm.append("mappingFieldTypes", JSON.stringify(resolvedFieldTypes));

          try {
            const token = getAuthToken();
            const chunkResponse = await fetch(endpoint, {
              method: "POST",
              headers: token ? { Authorization: `Bearer ${token}` } : {},
              body: chunkForm,
            });
            const chunkBody = await chunkResponse.json().catch(() => ({}));
            if (!chunkResponse.ok) {
              const reason = chunkBody.error || chunkBody.message || `Import chunk failed (${chunkResponse.status})`;
              chunkRows.forEach((row, index) => {
                aggregate.errors.push({
                  row: offset + index + 2,
                  column: "row",
                  value: "",
                  message: reason,
                  data: row,
                });
              });
              aggregate.skipped += chunkRows.length;
              continue;
            }
            aggregate.imported += Number(chunkBody.imported ?? chunkBody.inserted ?? 0);
            aggregate.updated += Number(chunkBody.updated ?? 0);
            aggregate.skipped += Number(chunkBody.skipped ?? 0);
            aggregate.importedContacts.push(...(chunkBody.importedContacts || []));
            aggregate.errors.push(...(chunkBody.errors || []).map((error) => ({
              ...error,
              row: Number(error.row ?? error.rowNumber ?? 0) + offset,
              column: error.column ?? error.field ?? "",
              value: error.value ?? "",
              message: error.message ?? error.reason ?? "Invalid row",
            })));
          } catch (error) {
            chunkRows.forEach((row, index) => {
              aggregate.errors.push({
                row: offset + index + 2,
                column: "row",
                value: "",
                message: error.message || "Import chunk failed",
                data: row,
              });
            });
            aggregate.skipped += chunkRows.length;
          }
        }

        const normalizedResult = {
          ...aggregate,
          createdFields: fieldsCreatedDuringImport,
          inserted: aggregate.imported,
        };
        setResult(normalizedResult);
        if (normalizedResult.imported || normalizedResult.updated) {
          notify.success(
            `Imported: ${normalizedResult.imported} new, ${normalizedResult.updated} updated${normalizedResult.errors.length
              ? `, ${normalizedResult.errors.length} errors`
              : ""
            }`,
          );
          onImported({ ...normalizedResult, fileName: file.name });
          onClose();
        } else if (normalizedResult.errors.length) {
          notify.error(`Import had ${normalizedResult.errors.length} row error(s).`);
        }
      }

      const fd = new FormData();
      // Send the checked columns only. This is important for generic imports:
      // the backend also performs automatic header detection, so merely
      // omitting an unchecked column from the mapping would still allow it to
      // be detected from the original spreadsheet.
      const uploadFile = genericLeadWizard
        ? new File([
          [
            previewHeaders.filter((header) => !excludedHeaders.includes(header)).map(csvCell).join(","),
            ...genericRows.map((row) => previewHeaders
              .filter((header) => !excludedHeaders.includes(header))
              .map((header) => csvCell(row?.[header]))
              .join(",")),
          ].join("\n"),
        ], file.name.replace(/\.(xlsx?|xls)$/i, ".csv"), { type: "text/csv" })
        : file;
      fd.append("file", uploadFile);
      if (genericLeadWizard) {
        fd.append("mapping", JSON.stringify(resolvedMappings));
        fd.append("mappingFieldTypes", JSON.stringify(resolvedFieldTypes));
      }
      const token = getAuthToken();
      const res = await fetch(endpoint, {
        method: "POST",
        headers: token ? { Authorization: `Bearer ${token}` } : {},
        body: fd,
      });
      const body = await res.json().catch(() => ({}));
      const normalizedBody = {
        ...body,
        errors: (body.errors || []).map((error) => ({
          ...error,
          row: error.row ?? error.rowNumber ?? '',
          column: error.column ?? '',
          value: error.value ?? '',
          message: error.message ?? error.reason ?? 'Invalid row',
        })),
      };
      if (!res.ok && res.status !== 202) {
        notify.error(body.error || `Import failed (${res.status})`);
        setSubmitting(false);
        return;
      }
      if (useAsync) {
        setJobId(body.jobId);
        notify.info("Large file queued - you'll be emailed when it finishes.");
      } else {
        const normalizedResult = {
          ...normalizedBody,
          createdFields: fieldsCreatedDuringImport,
          inserted: normalizedBody.inserted ?? normalizedBody.imported ?? 0,
          updated: normalizedBody.updated ?? 0,
          skipped: normalizedBody.skipped ?? 0,
          errors: normalizedBody.errors || [],
        };
        setResult(normalizedResult);

          // The history dialog is kept mounted outside the import modal. Pull
          // the just-written history row immediately so it cannot display a
          // stale older import that only has an error count.
          if (genericLeadWizard && refreshImportHistory) refreshImportHistory();

        if (normalizedResult.inserted || normalizedResult.updated) {
          notify.success(
            `Imported: ${normalizedResult.inserted} new, ${normalizedResult.updated} updated${normalizedResult.errors.length
              ? `, ${normalizedResult.errors.length} errors`
              : ""
            }`,
          );
          onImported({ ...normalizedResult, fileName: file.name });
          // Generic lead mapping is a review step, not a separate confirmation
          // step. Close it after the import so the refreshed Leads list is
          // visible immediately.
          if (genericLeadWizard) onClose();
        } else if (normalizedResult.errors.length) {
          notify.error(`Import had ${normalizedResult.errors.length} row error(s).`);
        }
      }
    } catch (e) {
      notify.error(`Import failed: ${e.message}`);
    } finally {
      setSubmitting(false);
    }
  };

  // Async job polling.
  useEffect(() => {
    if (!jobId) return undefined;
    const tick = async () => {
      const url = typeof jobUrl === "function" ? jobUrl(jobId) : `/api/wellness/csv/jobs/${jobId}`;
      const j = await fetchApi(url, { silent: true })
        .catch(() => null);
      if (!j) return;
      if (j.status === "done" || j.status === "failed") {
        setResult(j.result || { errors: [{ row: 0, column: "(job)", value: "", message: j.error || "Job failed" }], inserted: 0, updated: 0, skipped: 0 });
        setJobId(null);
        if (j.status === "done" && (j.result.inserted || j.result.updated)) onImported({ ...j.result, fileName: file?.name });
      }
    };
    const id = setInterval(tick, 1500);
    tick();
    return () => clearInterval(id);
  }, [jobId, jobUrl, onImported]);

  const downloadErrorReport = () => {
    if (!result.errors.length) return;
    const headers = ["row", "column", "value", "message"];
    const lines = [headers.join(",")];
    for (const e of result.errors) {
      const cells = headers.map((h) => csvCell(e[h]));
      lines.push(cells.join(","));
    }
    const blob = new Blob(["" + lines.join("\r\n") + "\r\n"], { type: "text/csv;charset=utf-8" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `${downloadBaseName || entity}-import-errors-${new Date().toISOString().slice(0, 10)}.csv`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(a.href);
  };

  // Portal to <body> so the modal's `position: fixed` is anchored to the
  // viewport, not to an ancestor with backdrop-filter / transform / filter.
  // PageHeader's `.glass` class applies backdrop-filter, which would
  // otherwise contain `position: fixed` inside the header's bounding box
  // - the modal's `inset: 0` would cover only the header rectangle, the
  // dark backdrop wouldn't span the page, and the Cancel / Confirm buttons
  // would sit over the search-bar row and have their clicks intercepted.
  // (#1120)
  return createPortal(
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="csv-import-title"
      className={genericLeadWizard ? "generic-import-modal-backdrop" : undefined}
      style={{
        position: "fixed",
        inset: 0,
        background: "rgba(0,0,0,0.5)",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        zIndex: 1000,
      }}
    >
      {showStatusWarning && statusWarning && <LeadImportStatusWarning
        message={statusWarning}
        canCustomize={leadStatuses.ready && !leadStatuses.error}
        onClose={() => setShowStatusWarning(false)}
        onManage={() => { setShowStatusWarning(false); setShowLeadStatusManager(true); }}
      />}
      {showLeadStatusManager && <LeadStatusManager stages={leadStatuses.stages} scope={leadStatuses.scope} onClose={() => setShowLeadStatusManager(false)} />}
      {showOwnerWarning && (
        <div
          role="alertdialog"
          aria-modal="true"
          aria-labelledby="missing-sales-owner-title"
          style={{
            position: "fixed",
            inset: 0,
            zIndex: 1200,
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            padding: 16,
            background: "rgba(15, 23, 42, 0.35)",
          }}
          onClick={(event) => event.stopPropagation()}
        >
          <div
            style={{
              width: "min(520px, 100%)",
              display: "flex",
              alignItems: "flex-start",
              gap: 12,
              padding: "1.25rem 1.35rem",
              border: "1px solid #f59e0b",
              borderRadius: 12,
              background: "#fff7ed",
              color: "#9a3412",
              boxShadow: "0 20px 50px rgba(15, 23, 42, 0.28)",
            }}
          >
            <AlertTriangle size={25} aria-hidden="true" style={{ flex: "0 0 auto", color: "#d97706", marginTop: 2 }} />
            <div style={{ flex: 1, lineHeight: 1.5 }}>
              <strong id="missing-sales-owner-title" style={{ display: "block", marginBottom: 4 }}>
                {missingStaffWarningTitle}
              </strong>
              <div>Create these staff accounts before importing:</div>
              {[
                ["Sales owner", unmatchedStaffReferences.salesOwners],
                ["Created by", unmatchedStaffReferences.createdBy],
                ["Updated by", unmatchedStaffReferences.updatedBy],
              ].filter(([, values]) => values.length > 0).map(([label, values]) => (
                <div key={label} style={{ marginTop: 4, fontWeight: 700 }}>{label}: {values.join(", ")}</div>
              ))}
              {genericLeadWizard && (
                <div style={{ display: "flex", flexWrap: "wrap", gap: 8, marginTop: 12 }}>
                  <button
                    type="button"
                    onClick={() => {
                      openInlineStaffModal();
                    }}
                    style={{
                      padding: "0.4rem 0.7rem",
                      border: "1px solid #d97706",
                      borderRadius: 6,
                      background: "#ffffff",
                      color: "#9a3412",
                      fontSize: "0.8rem",
                      fontWeight: 700,
                      cursor: "pointer",
                    }}
                  >
                    Add staff
                  </button>
                  {unmatchedStaffReferences.salesOwners.length > 0 && (
                    <button
                      type="button"
                      onClick={() => {
                        setShowOwnerWarning(false);
                        const missingSalesOwnerIssue = unresolvedSalesOwnerIssues.find((issue) => (
                          issue.target === "assignedTo" && !issue.staff
                        ));
                        openNextStaffResolution(missingSalesOwnerIssue);
                      }}
                      style={{
                        padding: "0.4rem 0.7rem",
                        border: "1px solid #d97706",
                        borderRadius: 6,
                        background: "#ffffff",
                        color: "#9a3412",
                        fontSize: "0.8rem",
                        fontWeight: 700,
                        cursor: "pointer",
                      }}
                    >
                      Assign sales owner to active staff
                    </button>
                  )}
                </div>
              )}
            </div>
            <button
              type="button"
              aria-label="Close warning"
              onClick={() => setShowOwnerWarning(false)}
              style={{
                flex: "0 0 auto",
                border: 0,
                background: "transparent",
                color: "#9a3412",
                fontSize: "1.25rem",
                lineHeight: 1,
                cursor: "pointer",
                padding: "0 0.15rem",
              }}
            >
              ×
            </button>
          </div>
        </div>
      )}
      {genericLeadWizard && staffResolutionOpen && currentSalesOwnerIssue && staffResolutionRef && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="sales-owner-resolution-title"
          style={{ position: "fixed", inset: 0, zIndex: 1250, display: "grid", placeItems: "center", padding: 16, background: "rgba(0, 0, 0, 0.45)" }}
          onClick={(event) => event.stopPropagation()}
        >
          <div className={genericCrm ? "generic-sales-owner-resolution-panel" : undefined} style={{ width: "min(560px, 100%)", maxHeight: "90vh", overflowY: "auto", ...(genericCrm ? { overflowX: "hidden", scrollbarWidth: "none", msOverflowStyle: "none" } : {}), padding: "1.5rem", borderRadius: 14, background: "var(--modal-bg, #ffffff)", color: "var(--text-primary, #172033)", border: "1px solid var(--border-color, rgba(0,0,0,0.1))", boxShadow: "0 20px 55px rgba(15, 23, 42, 0.3)" }}>
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12 }}>
              <h2 id="sales-owner-resolution-title" style={{ margin: 0 }}>Resolve {currentSalesOwnerIssue.label}</h2>
              <button type="button" aria-label="Close sales owner resolution" title="Close" onClick={() => { setStaffResolutionOpen(false); setStaffResolutionRef(""); }} style={{ border: 0, background: "transparent", color: "var(--text-secondary)", cursor: "pointer", padding: 4, display: "inline-flex", alignItems: "center", justifyContent: "center" }}>
                <X size={20} aria-hidden="true" />
              </button>
            </div>
            <p style={{ margin: "0.6rem 0 1rem", color: "var(--text-secondary)" }}>
              {currentSalesOwnerIssue.staff?.deactivatedAt
                ? `${currentSalesOwnerIssue.value} is inactive. Choose whether to keep the imported leads under this staff member or reassign them.`
                : `${currentSalesOwnerIssue.value} is not in Staff. Add this person${currentSalesOwnerIssue.target === "assignedTo" ? ` or assign these ${currentSalesOwnerCount} lead(s) to active staff.` : "."}`}
            </p>
            {currentSalesOwnerIssue.staff?.deactivatedAt && (
              <div style={{ display: "flex", gap: 8, marginBottom: 14 }}>
                <button type="button" className="btn-secondary" aria-pressed={staffResolutionDraft.action === "keep"} onClick={() => setStaffResolutionDraft((current) => ({ ...current, action: "keep" }))} style={staffResolutionDraft.action === "keep" ? { background: "var(--primary-color, var(--accent-color))", color: "var(--accent-text, #fff)", borderColor: "var(--primary-color, var(--accent-color))" } : undefined}>Keep in {currentSalesOwnerIssue.value}&apos;s name</button>
                <button type="button" className="btn-secondary" aria-pressed={staffResolutionDraft.action === "assign"} onClick={() => setStaffResolutionDraft((current) => ({ ...current, action: "assign" }))} style={staffResolutionDraft.action === "assign" ? { background: "var(--primary-color, var(--accent-color))", color: "var(--accent-text, #fff)", borderColor: "var(--primary-color, var(--accent-color))" } : undefined}>Reassign to active staff</button>
              </div>
            )}
            {!currentSalesOwnerIssue.staff && currentSalesOwnerIssue.target === "assignedTo" && (
              <div style={{ display: "flex", gap: 8, marginBottom: 14 }}>
                <button type="button" className="btn-secondary" onClick={() => { setStaffResolutionOpen(false); setStaffResolutionRef(""); openInlineStaffModal(); }}>
                  Add {currentSalesOwnerIssue.value} to Staff
                </button>
                <button type="button" className="btn-secondary" aria-pressed={staffResolutionDraft.action === "assign"} onClick={() => setStaffResolutionDraft((current) => ({ ...current, action: "assign" }))} style={staffResolutionDraft.action === "assign" ? { background: "var(--primary-color, var(--accent-color))", color: "var(--accent-text, #fff)", borderColor: "var(--primary-color, var(--accent-color))" } : undefined}>
                  Reassign to active staff
                </button>
              </div>
            )}
            {staffResolutionDraft.action === "assign" && (currentSalesOwnerIssue.staff || currentSalesOwnerIssue.target === "assignedTo") && (
              <div style={{ display: "grid", gap: 8 }}>
                <strong>Distribute {currentSalesOwnerCount} {currentSalesOwnerIssue.label} reference(s)</strong>
                {staffResolutionDraft.assignments.map((assignment, index) => (
                  <div key={`${assignment.userId}-${index}`} style={{ display: "grid", gridTemplateColumns: "1fr 110px auto", gap: 8, alignItems: "center" }}>
                    <select className="input-field" value={assignment.userId} onChange={(event) => setStaffResolutionDraft((current) => ({ ...current, assignments: current.assignments.map((item, itemIndex) => itemIndex === index ? { ...item, userId: event.target.value } : item) }))} aria-label={`Staff assignment ${index + 1}`}>
                      <option value="">Select active staff</option>
                      {activeStaffMembers.map((member) => <option key={member.id} value={member.id}>{member.name || member.email}</option>)}
                    </select>
                    <input className="input-field" type="number" min="1" step="1" max={currentSalesOwnerCount} value={assignment.count} onChange={(event) => setStaffResolutionDraft((current) => ({ ...current, assignments: current.assignments.map((item, itemIndex) => itemIndex === index ? { ...item, count: event.target.value.replace(/[^0-9]/g, "") } : item) }))} aria-label={`Lead count for assignment ${index + 1}`} />
                    {staffResolutionDraft.assignments.length > 1 && <button type="button" className="btn-secondary" onClick={() => setStaffResolutionDraft((current) => ({ ...current, assignments: current.assignments.filter((_, itemIndex) => itemIndex !== index) }))}>Remove</button>}
                  </div>
                ))}
                <button type="button" className="btn-secondary" onClick={() => setStaffResolutionDraft((current) => ({ ...current, assignments: [...current.assignments, { userId: "", count: 1 }] }))}>+ Add another active staff</button>
                <small style={{ color: assignmentHasInvalidRows || assignmentTotal !== currentSalesOwnerCount ? "#b91c1c" : "var(--text-secondary)" }}>
                  Assigned: {assignmentTotal} / {currentSalesOwnerCount} {currentSalesOwnerIssue.label} reference(s).
                  {assignmentTotal !== currentSalesOwnerCount && " The total must match exactly."}
                  {assignmentHasInvalidRows && " Select an active staff member for every row and use positive whole numbers."}
                </small>
              </div>
            )}
            <div style={{ display: "flex", justifyContent: "flex-end", gap: 8, marginTop: 18 }}>
              {(currentSalesOwnerIssue.staff || currentSalesOwnerIssue.target === "assignedTo") && <button type="button" className="btn-primary" disabled={staffResolutionDraft.action === "assign" && (assignmentHasInvalidRows || assignmentTotal !== currentSalesOwnerCount)} onClick={applyStaffResolution}>Assign</button>}
            </div>
          </div>
        </div>
      )}
      {genericLeadWizard && showInlineStaffModal && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="inline-add-staff-title"
          style={{
            position: "fixed",
            inset: 0,
            zIndex: 1300,
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            padding: 16,
            background: "rgba(15, 23, 42, 0.45)",
          }}
          onClick={(event) => event.stopPropagation()}
        >
          <div
            style={{
              width: "min(660px, 100%)",
              maxHeight: "90vh",
              overflowY: "auto",
              padding: "1.5rem 1.75rem",
              borderRadius: 14,
              background: "var(--modal-bg, #ffffff)",
              color: "var(--text-primary, #172033)",
              border: "1px solid var(--border-color, rgba(0,0,0,0.1))",
              boxShadow: "0 20px 55px rgba(15, 23, 42, 0.3)",
            }}
          >
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12 }}>
              <h2 id="inline-add-staff-title" style={{ margin: 0, fontSize: "1.1rem" }}>Add staff member</h2>
              <button type="button" aria-label="Close" onClick={() => setShowInlineStaffModal(false)} style={{ border: 0, background: "transparent", cursor: "pointer", fontSize: "1.4rem", color: "var(--text-secondary)" }}>×</button>
            </div>
            <p style={{ margin: "0.35rem 0 1rem", color: "var(--text-secondary)", fontSize: "0.82rem" }}>
              Add the missing staff account without leaving the import page.
            </p>
            <div style={{ display: "grid", gap: "0.75rem" }}>
              <label>Working name{genericCrm && <span aria-hidden="true" style={{ color: "#ef4444" }}> *</span>}<input className="input-field" autoFocus required={genericCrm} value={inlineStaffDraft.name} onChange={(event) => setInlineStaffDraft((current) => ({ ...current, name: event.target.value }))} placeholder="e.g. Jane Smith" /></label>
              <label>Work email{genericCrm && <span aria-hidden="true" style={{ color: "#ef4444" }}> *</span>} <span style={{ color: "var(--text-secondary)", fontWeight: 400 }}>(not a personal address)</span><input className="input-field" type="email" required={genericCrm} value={inlineStaffDraft.email} onChange={(event) => setInlineStaffDraft((current) => ({ ...current, email: event.target.value }))} placeholder="name@yourcompany.com" /></label>
              <label>Temporary password{genericCrm && <span aria-hidden="true" style={{ color: "#ef4444" }}> *</span>} <span style={{ color: "var(--text-secondary)", fontWeight: 400 }}>(min 6 characters)</span><div style={{ position: "relative", marginTop: "0.25rem" }}><input className="input-field" type={showInlineStaffPassword ? "text" : "password"} required={genericCrm} minLength={6} value={inlineStaffDraft.password} onChange={(event) => setInlineStaffDraft((current) => ({ ...current, password: event.target.value }))} placeholder="Share securely with the new staff member" style={{ width: "100%", paddingRight: "2.5rem" }} /><button type="button" onClick={() => setShowInlineStaffPassword((current) => !current)} aria-label={showInlineStaffPassword ? "Hide password" : "Show password"} title={showInlineStaffPassword ? "Hide password" : "Show password"} style={{ position: "absolute", right: "0.65rem", top: "50%", transform: "translateY(-50%)", display: "inline-flex", alignItems: "center", justifyContent: "center", width: 28, height: 28, border: "none", background: "transparent", color: "var(--text-secondary)", cursor: "pointer", padding: 0 }}>{showInlineStaffPassword ? <Eye size={16} /> : <EyeOff size={16} />}</button></div></label>
              <label>Job title<input className="input-field" value={inlineStaffDraft.jobTitle} onChange={(event) => setInlineStaffDraft((current) => ({ ...current, jobTitle: event.target.value }))} placeholder="e.g. SDR" /></label>
              <label>Work number<input className="input-field" inputMode="tel" pattern="[+0-9\s().-]+" aria-label="Work number" value={inlineStaffDraft.workNumber} onChange={(event) => setInlineStaffDraft((current) => ({ ...current, workNumber: sanitizeGenericCrmPhoneInput(event.target.value) }))} onBlur={() => { const error = validateGenericCrmPhone(inlineStaffDraft.workNumber, "Work number"); if (error) notify.error(error); }} placeholder="Staff official contact number" /></label>
              <label>Mobile number{genericCrm && <span aria-hidden="true" style={{ color: "#ef4444" }}> *</span>}<input className="input-field" required={genericCrm} inputMode="tel" pattern="[+0-9\s().-]+" aria-label="Mobile number" value={inlineStaffDraft.mobileNumber} onChange={(event) => setInlineStaffDraft((current) => ({ ...current, mobileNumber: sanitizeGenericCrmPhoneInput(event.target.value) }))} onBlur={() => { const error = validateGenericCrmPhone(inlineStaffDraft.mobileNumber, "Mobile number"); if (error) notify.error(error); }} placeholder="Staff personal mobile number" /></label>
              <label>Reporting to<select className="input-field" value={inlineStaffDraft.reportingTo} onChange={(event) => setInlineStaffDraft((current) => ({ ...current, reportingTo: event.target.value }))}><option value="">Click to select</option>{staffMembers.filter((member) => member.role === "MANAGER" || member.role === "ADMIN").map((member) => <option key={member.id} value={member.id}>{member.name || member.email}</option>)}</select></label>
              <label>Role{genericCrm && <span aria-hidden="true" style={{ color: "#ef4444" }}> *</span>}<select className="input-field" required={genericCrm} value={inlineStaffDraft.rbacRoleId} onChange={(event) => setInlineStaffDraft((current) => ({ ...current, rbacRoleId: event.target.value }))}><option value="">— Select a role —</option>{inlineStaffRoles.map((role) => <option key={role.id} value={role.id}>{role.name || role.key}</option>)}</select></label>
            </div>
            <div style={{ display: "flex", justifyContent: "flex-end", gap: "0.6rem", marginTop: "1.25rem" }}>
              <button type="button" onClick={() => setShowInlineStaffModal(false)} disabled={inlineStaffSaving} style={secondaryBtnStyle}>Cancel</button>
              <button type="button" onClick={saveInlineStaff} disabled={inlineStaffSaving} style={primaryBtnStyle}>{inlineStaffSaving ? "Adding…" : "Add staff member"}</button>
            </div>
          </div>
        </div>
      )}
      <div
        className={`glass${genericLeadWizard ? ` generic-import-wizard generic-import-wizard--step-${wizardStep}` : ""}`}
        data-testid={genericLeadWizard ? "generic-import-modal" : undefined}
        {...(showStatusWarning || showLeadStatusManager ? { inert: "", "aria-hidden": true } : {})}
        style={{
          maxWidth: genericLeadWizard ? (wizardStep === 4 ? 1000 : wizardStep === 3 ? 920 : 620) : 720,
          width: genericLeadWizard ? `min(${wizardStep === 4 ? 1000 : wizardStep === 3 ? 920 : 620}px, 94%)` : "92%",
          maxHeight: genericLeadWizard && wizardStep === 4 ? "92vh" : "90vh",
          height: genericLeadWizard && wizardStep === 1
            ? 540
            : genericLeadWizard && wizardStep === 4
              ? 820
              : undefined,
          overflow: genericLeadWizard && wizardStep === 1 ? "hidden" : "auto",
          padding: "2rem",
          position: "relative",
          background: genericLeadWizard
            ? "var(--modal-bg, #ffffff)"
            : opaqueModal
              ? "var(--modal-bg, #ffffff)"
              : "var(--surface-color, rgba(250, 246, 237, 0.95))",
          opacity: opaqueModal || genericLeadWizard ? 1 : undefined,
          backdropFilter: opaqueModal || genericLeadWizard ? "none" : undefined,
          WebkitBackdropFilter: opaqueModal || genericLeadWizard ? "none" : undefined,
          color: "var(--text-primary, inherit)",
          border: "1px solid var(--border-color, rgba(0,0,0,0.1))",
          boxShadow: "var(--shadow-lg, 0 24px 60px rgba(0,0,0,0.25))",
        }}
        onClick={(e) => e.stopPropagation()}
      >
        {genericLeadWizard && (
          <div style={{ display: "flex", position: "relative", justifyContent: "space-between", marginBottom: "1.5rem", fontSize: "0.78rem", color: "var(--text-secondary)" }}>
            <div aria-hidden="true" style={{ position: "absolute", top: 15, left: "12.5%", right: "12.5%", height: 2, background: "var(--border-color, #d8dee9)" }} />
            { ["File info", "Upload file", "Review mapping", "Finalize import"].map((step, index) => {
              const stepNumber = index + 1;
              const completed = wizardStep > stepNumber;
              const current = wizardStep === stepNumber;
              return <div key={step} style={{ flex: 1, display: "flex", position: "relative", zIndex: 1, flexDirection: "column", alignItems: "center", gap: 7, textAlign: "center", fontWeight: current || completed ? 700 : 500, color: current || completed ? "var(--accent-color)" : "var(--text-secondary)" }}>
                <span style={{ display: "grid", placeItems: "center", width: 30, height: 30, borderRadius: "50%", border: `2px solid ${current || completed ? "var(--accent-color)" : "var(--border-color, #d8dee9)"}`, background: completed ? "var(--accent-color)" : "var(--modal-bg, #ffffff)", color: completed && genericLeadWizard ? "var(--accent-text, #fff)" : completed ? "#ffffff" : current ? "var(--accent-color)" : "var(--text-secondary)", fontWeight: 700 }}>{completed ? "✓" : stepNumber}</span>
                <span>{step}</span>
              </div>;
            })}
          </div>
        )}
        {genericLeadWizard && wizardStep === 1 && (
          <div className="generic-import-step-overlay" style={{ position: "absolute", inset: 0, zIndex: 5, background: "var(--modal-bg, var(--surface-color, #ffffff))", padding: "5.5rem 2rem 3rem", textAlign: "center", borderRadius: "inherit" }}>
            <h2 style={{ marginTop: 0 }}>Tell us what your file contains</h2>
            <div style={{ display: "flex", justifyContent: "center", gap: "1rem", margin: "2rem 0" }}>
              {["leads"].map((mode) => {
                const selected = genericImportMode === mode;
                return <button key={mode} type="button" onClick={() => setGenericImportMode(mode)} aria-pressed={selected} style={{ width: 210, minHeight: 190, padding: "2rem 1rem", border: `${selected ? 2 : 1}px solid ${selected ? "var(--accent-color)" : "var(--border-color)"}`, borderRadius: 12, background: selected ? "var(--accent-bg)" : "transparent", color: genericLeadWizard && selected ? "var(--accent-text, var(--text-primary, inherit))" : "inherit", cursor: "pointer" }}><FileText size={28} /><h3>{mode === "leads" ? "Leads" : "Leads and accounts"}</h3><p>{mode === "leads" ? "My file has information about leads" : "My file has people and their companies"}</p></button>;
              })}
            </div>
            <div style={{ display: "flex", justifyContent: "center", gap: "0.75rem" }}>
              <button type="button" className="generic-import-secondary-action" onClick={onClose} style={secondaryBtnStyle}>Back</button>
              <button type="button" onClick={() => setWizardStep(2)} style={primaryBtnStyle}>Next</button>
            </div>
          </div>
        )}
        {genericLeadWizard && wizardStep === 3 && (
          <div className="generic-import-step-overlay" style={{ position: "absolute", inset: 0, zIndex: 5, background: "var(--modal-bg, var(--surface-color, #ffffff))", padding: "1.5rem 2rem 1.5rem", borderRadius: "inherit", boxSizing: "border-box", overflow: "hidden", display: "flex", flexDirection: "column" }}>
            <h2 style={{ margin: 0, textAlign: "center" }}>Review the mapping of your fields</h2>
            <p style={{ textAlign: "center", color: "var(--text-secondary)", margin: 0 }}>We've mapped the columns in your file to CRM fields — take a look</p>
            <div style={{ display: "flex", flex: "1 1 auto", flexDirection: "column", minHeight: 0, overflow: "hidden", border: "1px solid var(--border-color)", borderRadius: 10 }}>
              <div className="generic-import-mapping-header" style={{ flex: "0 0 auto", display: "grid", gridTemplateColumns: "70px minmax(120px, 1fr) 100px minmax(180px, 1.3fr) minmax(100px, 1fr)", gap: 10, padding: "0.8rem", background: "var(--modal-bg, var(--surface-color, #fff))", color: "var(--text-primary, inherit)", fontWeight: 700, fontSize: "0.8rem", minWidth: 620, borderBottom: "1px solid var(--border-color)" }}><span>Import</span><span>CSV column</span><span>Mapped</span><span>CRM field</span><span>Field type</span></div>
              <div className="generic-import-mapping-rows" style={{ flex: "1 1 auto", minHeight: 0, overflowY: "auto", overflowX: "hidden", scrollbarGutter: "stable" }}>
              {displayedPreviewHeaders.map((header) => {
                const sampleValue = previewRows[0]?.[header];
                const hasSampleValue = sampleValue !== undefined && sampleValue !== null && String(sampleValue) !== "";
                const displayedSampleValue = hasSampleValue ? expandScientificNotation(sampleValue) : "";
                const staffReferenceTarget = mappingSelections[header];
                const staffReferenceLabel = staffReferenceTarget === "assignedTo"
                  ? "Sales owner"
                  : staffReferenceTarget === "createdById"
                    ? "Created by"
                    : staffReferenceTarget === "updatedById"
                      ? "Updated by"
                      : null;
                const unmatchedStaffForColumn = staffReferenceTarget === "assignedTo"
                  ? unmatchedStaffReferences.salesOwners
                  : staffReferenceTarget === "createdById"
                    ? unmatchedStaffReferences.createdBy
                    : staffReferenceTarget === "updatedById"
                      ? unmatchedStaffReferences.updatedBy
                      : [];
                const protectedSelection = getProtectedSystemImportField(mappingSelections[header]);
                const protectedField = protectedSelection
                  || (!mappingSelections[header] && !choosingAnotherProtectedField.includes(header)
                    ? getProtectedSystemImportField(header)
                    : null);
                const protectedActionColumn = Boolean(protectedField);
                return (
                <div key={header} className={protectedActionColumn ? "generic-import-protected-row" : undefined} style={{ display: "grid", gridTemplateColumns: "70px minmax(120px, 1fr) 100px minmax(180px, 1.3fr) minmax(100px, 1fr)", gap: 10, alignItems: "center", padding: "0.8rem", borderTop: "1px solid var(--border-color)", fontSize: "0.85rem", minWidth: 620 }}>
                  <input
                    type="checkbox"
                    checked={!protectedActionColumn && !excludedHeaders.includes(header)}
                    disabled={protectedActionColumn}
                    onChange={(event) => {
                      if (event.target.checked) manuallyExcludedHeadersRef.current.delete(header);
                      else manuallyExcludedHeadersRef.current.add(header);
                      setExcludedHeaders((current) => (
                        event.target.checked
                          ? current.filter((item) => item !== header)
                          : current.includes(header) ? current : [...current, header]
                      ));
                    }}
                    aria-label={`Import ${header}`}
                  />
                  <div style={{ minWidth: 0 }}>
                    <strong style={{ display: "block", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{header}</strong>
                    {hasSampleValue && (
                      <span
                        data-testid={`import-sample-${header}`}
                        title={displayedSampleValue}
                        style={{ display: "block", marginTop: 4, color: "var(--text-secondary)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}
                      >
                        {displayedSampleValue}
                      </span>
                    )}
                    {staffReferenceLabel && unmatchedStaffForColumn.length > 0 && (
                      <span
                        role="alert"
                        style={{ display: "block", marginTop: 5, color: "#b45309", fontSize: "0.75rem", lineHeight: 1.35 }}
                      >
                        <AlertTriangle size={13} aria-hidden="true" style={{ verticalAlign: "-2px", marginRight: 4 }} />
                        Not in Staff: {unmatchedStaffForColumn.join(", ")}
                      </span>
                    )}
                  </div>
                  {mappingSelections[header] && !protectedActionColumn ? (
                    <CheckCircle2 size={18} aria-label={`Mapped ${header}`} style={{ color: "#059669" }} />
                  ) : (
                    <span
                      role="img"
                      aria-label={`Unmapped ${header}`}
                      title={mappingWarnings[header] || undefined}
                      style={{ display: "inline-flex" }}
                    >
                      <AlertTriangle size={18} aria-hidden="true" style={{ color: "#d97706" }} />
                    </span>
                  )}
                  {protectedActionColumn ? (
                    <div className="generic-import-protected-warning" role="alert" style={{ display: "grid", gap: 6, padding: "0.65rem", borderRadius: 8, lineHeight: 1.35 }}>
                      <strong>{protectedField.name} cannot be updated</strong>
                      <span style={{ fontSize: "0.75rem" }}>{protectedField.message}</span>
                      <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                        <button type="button" onClick={() => {
                          setMappingSelections((current) => ({ ...current, [header]: "" }));
                          setExcludedHeaders((current) => current.includes(header) ? current : [...current, header]);
                          setChoosingAnotherProtectedField((current) => current.includes(header) ? current : [...current, header]);
                        }} style={{ ...secondaryBtnStyle, minHeight: 30, padding: "0.3rem 0.55rem", fontSize: "0.75rem" }}>Choose another field</button>
                        <button type="button" onClick={() => openAddFieldFor(header, "add", protectedField.suggestedLabel)} style={{ ...secondaryBtnStyle, minHeight: 30, padding: "0.3rem 0.55rem", fontSize: "0.75rem" }}>Create custom field instead</button>
                      </div>
                    </div>
                  ) : !mappingSelections[header] ? (
                    <div data-proposed-field={canDeriveLeadFieldKey(header) ? "true" : undefined} style={{ display: "flex", alignItems: "center", gap: 6, minWidth: 0 }}>
                      <SearchableMappingFieldSelect
                        value=""
                        options={sortedMappingFields}
                        ariaLabel={`CRM field for ${header}`}
                        title="Choose an existing CRM field or add a new one"
                        triggerLabel={`＋ ${header} (new field)`}
                        highlightEmpty
                        onChange={(value) => updateMappingFor(header, value || "")}
                      />
                      {canDeriveLeadFieldKey(header) && (
                        <button type="button" aria-label={`Edit proposed CRM field ${header}`} title={`Edit proposed CRM field ${header}`} onClick={() => openAddFieldFor(header, "edit")} style={{ ...secondaryBtnStyle, flex: "0 0 auto", minHeight: 36, padding: "0.35rem 0.55rem", whiteSpace: "nowrap" }}>Edit</button>
                      )}
                      {mappingWarnings[header] && (
                        <span
                          role="img"
                          aria-label={`Why ${header} was unmapped`}
                          title={mappingWarnings[header]}
                          style={{ display: "inline-flex", flex: "0 0 auto", cursor: "help" }}
                        >
                          <AlertTriangle size={18} aria-hidden="true" style={{ color: "#d97706" }} />
                        </span>
                      )}
                    </div>
                  ) : (
                    <SearchableMappingFieldSelect
                      value={mappingSelections[header]}
                      options={sortedMappingFields}
                      ariaLabel={`CRM field for ${header}`}
                      title="Choose an existing CRM field"
                      onChange={(value) => updateMappingFor(header, value)}
                    />
                  )}
                  <select className="input-field generic-import-field-type-select" disabled={protectedActionColumn} style={{ height: 36, minHeight: 0, padding: "0.4rem 0.65rem" }} value={normalizeFieldType(mappingFieldTypes[header] || findMappingField(mappingSelections[header])?.fieldType)} aria-label={`Field type for ${header}`} onChange={(event) => setMappingFieldTypes((current) => ({ ...current, [header]: event.target.value }))}>
                    {IMPORT_FIELD_TYPE_OPTIONS.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
                  </select>
                </div>
                );
              })}
              </div>
            </div>
            <div style={{ display: "flex", justifyContent: "center", gap: "0.75rem", marginTop: "1.25rem", paddingBottom: "0.5rem" }}><button type="button" className="generic-import-secondary-action" onClick={() => setWizardStep(2)} style={secondaryBtnStyle}>Back</button><button type="button" onClick={goToFinalize} disabled={submitting || !file} style={primaryBtnStyle}>Go to next page to see preview</button></div>
          </div>
        )}
        {genericLeadWizard && showAddField && (
          <div className="generic-import-step-overlay generic-import-add-field" role="dialog" aria-modal="true" aria-labelledby="add-lead-field-title" style={{ position: "absolute", top: "6.5rem", right: "2rem", zIndex: 50, width: "min(360px, calc(100% - 4rem))", background: "var(--surface-color, #fff)", opacity: 1, padding: "1.25rem", borderRadius: 12, border: "1px solid var(--border-color)", boxShadow: "0 18px 42px rgba(0,0,0,.35)" }}>
            <div className="generic-import-add-field-surface" aria-hidden="true" />
            <div className="generic-import-add-field-content">
              <h2 id="add-lead-field-title" style={{ marginTop: 0 }}>{fieldEditorMode === "edit" ? "Edit field" : "Add new field"}</h2>
              <div style={{ display: "grid", gap: "0.85rem" }}>
                <label>Label *<input className="input-field" aria-label="New CRM field label" value={newFieldLabel} aria-invalid={Boolean(newFieldLabelError)} aria-describedby={newFieldLabelError ? "new-crm-field-label-error" : undefined} onChange={(event) => { setNewFieldLabel(event.target.value); if (newFieldLabelError) setNewFieldLabelError(""); }} onBlur={(event) => validateNewFieldLabel(event.target.value)} autoFocus />{newFieldLabelError && <span id="new-crm-field-label-error" role="alert" style={{ display: "block", marginTop: 5, color: "#dc2626", fontSize: "0.75rem", lineHeight: 1.35 }}>{newFieldLabelError}</span>}</label>
                <label>Field type<select className="input-field" value={newFieldType} onChange={(event) => setNewFieldType(event.target.value)}><option value="text">Text</option><option value="textarea">Textarea</option><option value="number">Number</option><option value="date">Date</option><option value="dropdown">Dropdown</option><option value="radio">Radio</option><option value="multiselect">Multi-select</option></select></label>
                {optionFieldTypes.has(newFieldType) && <label>Options *<input className="input-field" placeholder="Option 1, Option 2" value={newFieldOptions} onChange={(event) => setNewFieldOptions(event.target.value)} /></label>}
                <label style={{ display: "flex", alignItems: "center", gap: "0.5rem" }}><input type="checkbox" checked={newFieldRequired} onChange={(event) => setNewFieldRequired(event.target.checked)} /> Required field</label>
              </div>
              <div style={{ display: "flex", justifyContent: "flex-end", gap: "0.75rem", marginTop: "1.5rem" }}><button type="button" onClick={resetAddField} style={secondaryBtnStyle}>Cancel</button><button type="button" onClick={createField} disabled={savingNewField} style={primaryBtnStyle}>{savingNewField ? "Saving…" : fieldEditorMode === "edit" ? "Save field" : "Create field"}</button></div>
            </div>
          </div>
        )}
        <button
          onClick={onClose}
          aria-label="Close"
          style={{
            position: "absolute",
            top: "1rem",
            right: "1rem",
            width: 36,
            height: 36,
            display: "inline-flex",
            alignItems: "center",
            justifyContent: "center",
            borderRadius: 8,
            background: "transparent",
            border: "none",
            fontSize: "1.6rem",
            cursor: "pointer",
            color: "inherit",
          }}
        >
          <X size={20} />
        </button>

        <h2 id="csv-import-title" style={{ marginTop: 0, display: "flex", alignItems: "center", justifyContent: genericLeadWizard && wizardStep === 4 ? "center" : undefined, textAlign: genericLeadWizard && wizardStep === 4 ? "center" : undefined, gap: "0.5rem" }}>
          <Download size={20} /> Import {label} from {formats.length > 1 ? "CSV / Excel" : "CSV"}
        </h2>

        <p style={{ color: "var(--text-secondary)", marginBottom: "1rem", textAlign: genericLeadWizard && wizardStep === 4 ? "center" : undefined }}>
          {genericLeadWizard ? (
            <>Only {formats.length > 1 ? "CSV and Excel (XLSX) files are" : "CSV files are"} accepted. Review and map columns before importing.</>
          ) : (
            <>
              Upload a {formats.length > 1 ? "CSV or Excel (XLSX) file" : "CSV"} with these columns:{" "}
              <code style={codePillStyle}>{expectedHeaders.join(", ") || "(loading...)"}</code>.
              Extra columns are ignored.
              {forceSync ? (
                ' Imports are processed immediately on this page.'
              ) : (
                <> Files over {Math.round(thresholds.bytes / (1024 * 1024))}MB or {thresholds.rows.toLocaleString()} rows are processed in the background and emailed when done.</>
              )}
            </>
          )}
        </p>

        <div
          className={genericLeadWizard ? "generic-import-template-row" : undefined}
          style={{ marginBottom: "1rem", display: "flex", gap: "1rem", flexWrap: "wrap" }}
        >
          {formats.map((f) => (
            <button
              key={f}
              type="button"
              className={genericCrm || opaqueModal ? "generic-import-template-download" : undefined}
              onClick={() => downloadTemplate(f)}
              style={templateBtnStyle}
            >
              <FileText size={14} /> Download {FORMAT_META[f].label || f.toUpperCase()} template
            </button>
          ))}
          {genericLeadWizard && file && <span className="generic-import-selected-file">Selected: {file.name}</span>}
        </div>

        <div style={{ marginBottom: "1rem" }}>
          <input
            ref={fileInputRef}
            type="file"
            accept={formats.length > 1
              ? ".csv,text/csv,.xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
              : ".csv,text/csv"}
            onChange={(e) => handleFile(e.target.files[0] || null)}
            style={{ display: "none" }}
            aria-label={formats.length > 1 ? "Select CSV or Excel file" : "Select CSV file"}
          />
          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            className={genericLeadWizard ? "generic-import-file-picker" : undefined}
            style={filePickerBtnStyle}
          >
            {genericLeadWizard ? (
              <>
                <span className="generic-import-file-action">
                  <Download size={14} />
                  {file ? "Change file" : (formats.length > 1 ? "Choose CSV or Excel file" : "Choose CSV file")}
                </span>
              </>
            ) : (
              <>
                <Download size={14} />
                {file ? "Change file" : (formats.length > 1 ? "Choose CSV or Excel file" : "Choose CSV file")}
              </>
            )}
          </button>
          {!genericLeadWizard && (
            <div style={fileMetaStyle}>
              <span>{file ? `Selected: ${file.name}` : "No file selected yet."}</span>
              <span>{formats.length > 1 ? "Accepted: CSV, XLSX" : "Accepted: CSV"}</span>
            </div>
          )}
          {!genericLeadWizard && file && /\.xlsx$/i.test(file.name || "") && !result && (
            <p style={{ color: "var(--text-secondary)", fontSize: "0.8rem", marginTop: "0.4rem" }}>
              Excel file selected - column + row validation runs on the server when you click Confirm.
            </p>
          )}
        </div>

        {previewError && (
          <div role="alert" style={getAlertStyle("error")}>
            <AlertTriangle size={16} style={{ verticalAlign: "middle", marginRight: 6 }} /> {previewError}
          </div>
        )}

        {previewRows.length > 0 && !result && (
          <div
            className={genericLeadWizard && wizardStep === 4 ? "generic-import-preview-section" : undefined}
            style={{ marginBottom: "1rem" }}
          >
            <h3 style={{ fontSize: "0.95rem", marginBottom: "0.4rem" }}>Preview (first {previewRows.length} rows)</h3>
            <div
              ref={previewScrollRef}
              data-testid={genericLeadWizard && wizardStep === 4 ? "generic-import-preview-scroll" : undefined}
              style={{
                ...panelStyle,
                height: genericLeadWizard && wizardStep === 4 ? 300 : undefined,
                maxHeight: genericLeadWizard && wizardStep === 4 ? 300 : 200,
                overflow: "auto",
              }}
            >
              <table style={{ width: "100%", "--generic-import-preview-table-width": genericCrm && wizardStep === 4 ? `${Math.max(1280, genericPreviewTableWidth)}px` : undefined, tableLayout: genericCrm && wizardStep === 4 ? "fixed" : undefined, borderCollapse: genericLeadWizard && wizardStep === 4 ? "separate" : "collapse", borderSpacing: genericLeadWizard && wizardStep === 4 ? 0 : undefined, fontSize: "0.85rem", color: "var(--text-primary, inherit)" }}>
                {genericCrm && wizardStep === 4 && (
                  <colgroup>
                    {visibleDataPreviewHeaders.map((header) => (
                      <col key={header} style={{ width: previewColumnWidths[header] || getGenericPreviewColumnWidth(header, previewRows) }} />
                    ))}
                  </colgroup>
                )}
                <thead>
                  <tr>
                    {visibleDataPreviewHeaders.map((h, headerIndex) => (
                      <th
                        key={h}
                        aria-label={h}
                        style={genericLeadWizard && wizardStep === 4 ? {
                          ...tableHeaderCellStyle,
                          position: "sticky",
                          top: 0,
                          zIndex: 2,
                          background: "var(--modal-bg, #ffffff)",
                          color: "var(--text-primary, inherit)",
                          opacity: 1,
                          boxShadow: "0 1px 0 var(--border-color, rgba(0,0,0,0.1))",
                          ...(genericCrm ? {
                            width: previewColumnWidths[h] || getGenericPreviewColumnWidth(h, previewRows),
                            minWidth: previewColumnWidths[h] || getGenericPreviewColumnWidth(h, previewRows),
                            maxWidth: previewColumnWidths[h] || getGenericPreviewColumnWidth(h, previewRows),
                            userSelect: "none",
                          } : {}),
                          borderRight: genericCrm && headerIndex < visibleDataPreviewHeaders.length - 1
                            ? "1px solid var(--border-color, rgba(0,0,0,0.1))"
                            : undefined,
                        } : tableHeaderCellStyle}
                      >
                        {h}
                        {genericCrm && (
                          <span
                            role="separator"
                            aria-orientation="vertical"
                            aria-label={`Resize ${h} preview column`}
                            title={`Drag to resize ${h}`}
                            onPointerDown={(event) => startPreviewColumnResize(event, h)}
                            style={{ position: "absolute", top: 0, right: -6, zIndex: 4, width: 12, height: "100%", cursor: "col-resize", touchAction: "none", userSelect: "none", borderRight: "3px solid var(--primary-color, var(--accent-color))" }}
                          />
                        )}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {previewRows.map((r, i) => (
                    <tr key={i}>
                      {visibleDataPreviewHeaders.map((h, columnIndex) => (
                        <td
                          key={h}
                          style={genericCrm && wizardStep === 4
                            ? { ...tableCellStyle, width: previewColumnWidths[h] || getGenericPreviewColumnWidth(h, previewRows), minWidth: previewColumnWidths[h] || getGenericPreviewColumnWidth(h, previewRows), maxWidth: previewColumnWidths[h] || getGenericPreviewColumnWidth(h, previewRows), borderRight: columnIndex < visibleDataPreviewHeaders.length - 1 ? "1px solid var(--border-color, rgba(0,0,0,0.1))" : undefined, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }
                            : tableCellStyle}
                        >
                          {String(r[h] || "")}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {result && (
          <div
            className={genericLeadWizard && wizardStep === 4 ? "generic-import-result-section" : undefined}
            style={{ marginBottom: "1rem" }}
          >
            <div role="status" style={getAlertStyle(result.errors.length ? "warning" : "success")}>
              <CheckCircle2 size={16} style={{ verticalAlign: "middle", marginRight: 6 }} />
              Inserted <strong>{result.inserted ?? result.imported ?? 0}</strong>, updated <strong>{result.updated ?? 0}</strong>, skipped <strong>{result.skipped ?? 0}</strong>{result.errors.length ? `, errors ${result.errors.length}` : ""}
            </div>

            {result.errors.length > 0 && (
              <>
                <h3 style={{ fontSize: "0.95rem", margin: "0.6rem 0 0.4rem" }}>Row-level errors</h3>
                <div style={{ ...panelStyle, maxHeight: 240, overflow: "auto", borderColor: "rgba(168, 50, 63, 0.35)" }}>
                  <table style={{ width: "100%", borderCollapse: "collapse", fontSize: "0.85rem", color: "var(--text-primary, inherit)" }}>
                    <thead>
                      <tr>
                        {["row", "column", "value", "message"].map((h) => (
                          <th key={h} style={{ ...tableHeaderCellStyle, background: "rgba(168, 50, 63, 0.12)" }}>{h}</th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {result.errors.slice(0, 200).map((e, i) => (
                        <tr key={i}>
                          <td style={tableCellStyle}>{e.row}</td>
                          <td style={tableCellStyle}>{e.column}</td>
                          <td style={tableCellStyle}>{String(e.value || "")}</td>
                          <td style={tableCellStyle}>{e.message}</td>
                        </tr>
                      ))}
                      {result.errors.length > 200 && (
                        <tr>
                          <td colSpan={4} style={{ padding: "0.4rem", color: "var(--text-secondary)", textAlign: "center" }}>
                            ... {result.errors.length - 200} more - download the error report for the full list.
                          </td>
                        </tr>
                      )}
                    </tbody>
                  </table>
                </div>
                <button type="button" onClick={downloadErrorReport} style={{ ...secondaryBtnStyle, marginTop: "0.6rem" }}>
                  <Download size={14} /> Download error report (CSV)
                </button>
              </>
            )}
          </div>
        )}

        {jobId && !result && (
          <div role="status" style={getAlertStyle("info")}>
            Background job <code style={codePillStyle}>{jobId}</code> queued. You will be emailed when it finishes; this dialog will update too.
          </div>
        )}

        <div
          className={genericLeadWizard && wizardStep === 4 ? "generic-import-actions" : undefined}
          data-testid={genericLeadWizard && wizardStep === 4 ? "generic-import-actions" : undefined}
          style={{ display: "flex", gap: "0.5rem", justifyContent: "flex-end", marginTop: "1rem", background: genericLeadWizard && wizardStep === 4 ? "var(--modal-bg, #ffffff)" : undefined }}
        >
          {genericLeadWizard && wizardStep > 1 && !result && (
            <button type="button" className="generic-import-secondary-action" onClick={() => setWizardStep((step) => Math.max(1, step - 1))} style={secondaryBtnStyle}>
              Back
            </button>
          )}
          <button type="button" className="generic-import-secondary-action" onClick={onClose} style={secondaryBtnStyle}>
            {result ? "Close" : "Cancel"}
          </button>
          {!result && (
            <button
              type="button"
              disabled={!file || submitting || !!previewError}
              onClick={doImport}
              style={{ ...primaryBtnStyle, opacity: !file || submitting || previewError ? 0.5 : 1 }}
            >
              {submitting ? "Importing..." : genericLeadWizard && wizardStep === 4 ? "Import" : "Confirm import"}
            </button>
          )}
        </div>
      </div>
    </div>,
    document.body,
  );
}

// -- Inline tiny CSV utilities for the preview pane ---------------
//
// Mirrors backend/lib/csvIO.js's parse contract for the bits we need on the
// client (header detection + first-10-row preview). Kept self-contained so
// the toolbar component is drop-in without a separate utils file.

function parseCsvClient(text, preserveUnnamed = false) {
  if (!text) return { headers: [], rows: [] };
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
  const records = [];
  let field = "";
  let row = [];
  let inQuotes = false;
  for (let i = 0; i < text.length; i += 1) {
    const c = text[i];
    if (inQuotes) {
      if (c === '"') {
        if (text[i + 1] === '"') { field += '"'; i += 1; continue; }
        inQuotes = false;
        continue;
      }
      field += c;
      continue;
    }
    if (c === '"' && field.length === 0) { inQuotes = true; continue; }
    if (c === ",") { row.push(field); field = ""; continue; }
    if (c === "\r" || c === "\n") {
      row.push(field); field = "";
      records.push(row); row = [];
      if (c === "\r" && text[i + 1] === "\n") i += 1;
      continue;
    }
    field += c;
  }
  if (field.length > 0 || row.length > 0) { row.push(field); records.push(row); }
  while (records.length > 0) {
    const last = records[records.length - 1];
    if (last.length === 1 && last[0] === "") records.pop();
    else break;
  }
  if (records.length === 0) return { headers: [], rows: [] };
  const rawHeaders = records[0].map((h) => String(h).trim());
  const stableHeaders = preserveUnnamed
    ? makeStableImportHeaders(rawHeaders, records.slice(1))
    : rawHeaders;
  const headers = stableHeaders.filter(Boolean);
  const rows = records.slice(1).map((cells) => {
    const obj = {};
    stableHeaders.forEach((h, idx) => { if (h) obj[h] = idx < cells.length ? cells[idx] : ""; });
    return obj;
  });
  return { headers, rows };
}

// Spreadsheet exports sometimes serialize long identifiers as scientific
// notation. Expand only the review-stage sample; keep the original cell value
// untouched so the import payload remains exactly as uploaded.
function expandScientificNotation(value) {
  const raw = String(value);
  const match = raw.trim().match(/^([+-]?)(\d+)(?:\.(\d+))?[eE]([+-]?\d+)$/);
  if (!match) return raw;

  const [, sign, integerPart, fractionPart = "", exponentText] = match;
  const digits = integerPart + fractionPart;
  const decimalIndex = integerPart.length + Number(exponentText);
  if (decimalIndex <= 0) return `${sign}0.${"0".repeat(-decimalIndex)}${digits}`;
  if (decimalIndex >= digits.length) return `${sign}${digits}${"0".repeat(decimalIndex - digits.length)}`;
  return `${sign}${digits.slice(0, decimalIndex)}.${digits.slice(decimalIndex)}`;
}

function csvCell(value) {
  if (value === null || value === undefined) return "";
  const s = String(value);
  if (/[",\r\n]/.test(s)) return `"${s.replace(/"/g, '""')}"`;
  return s;
}

// -- Styles ---------------------------------------------------------

const themedBorder = "1px solid var(--border-color, rgba(0,0,0,0.14))";

const secondaryBtnStyle = {
  display: "inline-flex",
  alignItems: "center",
  gap: "0.3rem",
  padding: "0.5rem 0.9rem",
  background: "var(--surface-color, rgba(255,255,255,0.9))",
  color: "var(--text-primary, inherit)",
  border: themedBorder,
  borderRadius: 8,
  cursor: "pointer",
  fontSize: "0.85rem",
  fontWeight: 600,
};

const compactSecondaryBtnStyle = {
  ...secondaryBtnStyle,
  gap: "0.25rem",
  padding: "0.4rem 0.75rem",
  fontSize: "0.8rem",
};

const primaryBtnStyle = {
  display: "inline-flex",
  alignItems: "center",
  gap: "0.3rem",
  padding: "0.55rem 1rem",
  background: "linear-gradient(135deg, var(--accent-peach, var(--accent-color, #C9A063)) 0%, var(--accent-color, #C9A063) 100%)",
  color: "var(--accent-text, #fff)",
  border: "none",
  borderRadius: 8,
  cursor: "pointer",
  fontSize: "0.9rem",
  fontWeight: 700,
  boxShadow: "var(--shadow-sm, 0 1px 2px rgba(0,0,0,0.12))",
};

const linkBtnStyle = {
  display: "inline-flex",
  alignItems: "center",
  gap: "0.3rem",
  padding: "0.55rem 0.8rem",
  background: "var(--surface-color, rgba(255,255,255,0.9))",
  border: themedBorder,
  borderRadius: 8,
  color: "var(--accent-color, var(--text-primary))",
  cursor: "pointer",
  fontSize: "0.85rem",
  fontWeight: 600,
  textDecoration: "none",
};

const templateBtnStyle = linkBtnStyle;

const filePickerBtnStyle = {
  width: "100%",
  padding: "0.75rem 0.9rem",
  borderRadius: 8,
  border: "2px dashed var(--border-color, rgba(0,0,0,0.18))",
  background: "var(--surface-color, rgba(255,255,255,0.9))",
  color: "var(--accent-color, var(--text-primary))",
  cursor: "pointer",
  display: "inline-flex",
  alignItems: "center",
  justifyContent: "center",
  gap: "0.5rem",
  fontSize: "0.95rem",
  fontWeight: 600,
};

const fileMetaStyle = {
  display: "flex",
  gap: "0.5rem",
  justifyContent: "space-between",
  flexWrap: "wrap",
  marginTop: "0.45rem",
  color: "var(--text-secondary)",
  fontSize: "0.82rem",
};

const codePillStyle = {
  display: "inline-block",
  padding: "0.1rem 0.35rem",
  borderRadius: 6,
  border: themedBorder,
  background: "var(--subtle-bg, rgba(0,0,0,0.03))",
  color: "var(--text-primary, inherit)",
  fontSize: "0.85em",
};

const alertStyle = {
  padding: "0.6rem 0.8rem",
  borderRadius: 8,
  border: themedBorder,
  marginBottom: "0.8rem",
  fontSize: "0.9rem",
  color: "var(--text-primary, inherit)",
  background: "var(--subtle-bg, rgba(0,0,0,0.03))",
};

const alertVariants = {
  error: {
    background: "rgba(168, 50, 63, 0.12)",
    borderColor: "rgba(168, 50, 63, 0.45)",
  },
  warning: {
    background: "rgba(212, 146, 59, 0.12)",
    borderColor: "rgba(212, 146, 59, 0.45)",
  },
  success: {
    background: "rgba(74, 124, 89, 0.12)",
    borderColor: "rgba(74, 124, 89, 0.45)",
  },
  info: {
    background: "rgba(99, 102, 241, 0.12)",
    borderColor: "rgba(99, 102, 241, 0.45)",
  },
};

function getAlertStyle(variant) {
  return { ...alertStyle, ...(alertVariants[variant] || {}) };
}

const panelStyle = {
  border: themedBorder,
  borderRadius: 8,
  background: "var(--surface-color, rgba(255,255,255,0.9))",
  overflow: "hidden",
};

const tableHeaderCellStyle = {
  padding: "0.4rem",
  borderBottom: themedBorder,
  textAlign: "left",
  background: "var(--subtle-bg, rgba(0,0,0,0.03))",
  color: "var(--text-primary, inherit)",
  fontWeight: 600,
};

const tableCellStyle = {
  padding: "0.4rem",
  borderBottom: "1px solid var(--border-light, rgba(0,0,0,0.06))",
  color: "var(--text-primary, inherit)",
};

const dropdownMenuStyle = {
  position: "fixed",
  minWidth: 0,
  // --bg-color: opaque in both themes. (--surface-color is rgba(...,0.6)
  // in dark wellness, which makes menu items hard to read against the
  // page behind them.)
  background: "var(--bg-color, #fff)",
  border: "1px solid var(--border-color, rgba(0,0,0,0.18))",
  borderRadius: 8,
  boxShadow: "var(--shadow-lg, 0 12px 32px rgba(0,0,0,0.25))",
  padding: "0.25rem",
  zIndex: 100,
  display: "flex",
  flexDirection: "column",
};

const dropdownItemStyle = {
  display: "flex",
  alignItems: "center",
  gap: 8,
  width: "100%",
  boxSizing: "border-box",
  textAlign: "left",
  padding: "0.5rem 0.75rem",
  background: "transparent",
  color: "var(--text-primary, inherit)",
  border: "none",
  borderRadius: 6,
  cursor: "pointer",
  fontSize: "0.85rem",
};

