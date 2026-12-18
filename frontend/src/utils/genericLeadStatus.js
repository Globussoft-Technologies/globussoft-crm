export const GENERIC_LEAD_STATUS_OPTIONS = Object.freeze([
  "New",
  "Contacted",
  "Interested",
  "Unqualified",
  "Qualified",
  "Lost",
  "Won",
  "Churned",
]);

const LEGACY_GENERIC_STATUS_LABELS = Object.freeze({
  Lead: "New",
  Prospect: "Contacted",
  Customer: "Won",
  Junk: "Unqualified",
});

const GENERIC_LEAD_STATUS_VALUES = Object.freeze({
  New: "Lead",
  Contacted: "Contacted",
  Interested: "Interested",
  Unqualified: "Unqualified",
  Qualified: "Qualified",
  Lost: "Lost",
  Won: "Won",
  Churned: "Churned",
});

export function genericLeadStatusLabel(status) {
  const value = String(status || "").trim();
  return LEGACY_GENERIC_STATUS_LABELS[value] || value || "New";
}

export function genericLeadStatusValue(status) {
  const label = genericLeadStatusLabel(status);
  return GENERIC_LEAD_STATUS_VALUES[label] || String(status || "").trim() || "Lead";
}

export function findGenericLeadStatusOption(status, options) {
  const key = String(status || "").trim().toLowerCase();
  const normalize = (value) => String(value || "").trim().toLowerCase();
  // Prefer configured values/names before resolving legacy CRM aliases.
  const configured = options.find((option) => normalize(option.value) === key)
    || options.find((option) => normalize(option.label) === key);
  if (configured) return configured;
  const legacy = Object.keys(LEGACY_GENERIC_STATUS_LABELS).find((value) => normalize(value) === key);
  const value = normalize(genericLeadStatusValue(legacy || status));
  return options.find((option) => normalize(option.value) === value) || null;
}

export const GENERIC_LEAD_STATUS_EDIT_OPTIONS = Object.freeze(
  GENERIC_LEAD_STATUS_OPTIONS.map((label) => ({
    value: GENERIC_LEAD_STATUS_VALUES[label],
    label,
  })),
);

export const GENERIC_LEAD_STATUS_FILTER_OPTIONS = Object.freeze(
  GENERIC_LEAD_STATUS_OPTIONS.map((status) => ({ value: status, label: status })),
);
