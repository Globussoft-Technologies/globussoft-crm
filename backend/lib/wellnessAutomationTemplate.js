"use strict";

const { validateVariables } = require("./wellnessTemplateComponents");

const fields = {
  "patient.name": "Patient name", "patient.phone": "Patient phone", "business.name": "Clinic name",
  "service.name": "Service", "appointment.date": "Appointment date", "appointment.time": "Appointment time",
  "doctor.name": "Doctor", "product.name": "Product", "order.number": "Sale invoice number",
  "order.deliveryEstimate": "Delivery estimate", "membership.name": "Membership",
  "package.name": "Package", daysUntilExpiry: "Days until expiry",
};

function availableFields(category) {
  const keys = ["patient.name", "patient.phone", "business.name"];
  if (["bookingConfirmation", "bookingCompleted", "cancellation", "bookingReminder", "serviceReminder"].includes(category))
    keys.push("service.name", "appointment.date", "appointment.time", "doctor.name");
  if (category === "productReminder") keys.push("product.name", "order.number", "order.deliveryEstimate");
  if (category === "membershipExpiry") keys.push("membership.name", "daysUntilExpiry");
  if (category === "packageExpiry") keys.push("package.name", "daysUntilExpiry");
  return keys.map(key => ({ key, label: fields[key] }));
}

function parseJsonObject(value) {
  if (!value) return {};
  try {
    const parsed = typeof value === "string" ? JSON.parse(value) : value;
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
  } catch (_error) {
    return {};
  }
}

function valueAtPath(context, path) {
  return String(path || "").split(".").reduce((value, key) => value?.[key], context);
}

const PARAMETER_FALLBACKS = [
  "patient.name",
  "service.name",
  "appointment.date",
  "appointment.time",
  "business.name",
  "product.name",
  "membership.name",
  "package.name",
  "daysUntilExpiry",
];

function defaultBodyFields(template) {
  const mapping = parseJsonObject(template.variableMapping);
  const defaults = template.name === "jaspers_market_order_confirmation_v1"
    ? ["patient.name", "order.number", "order.deliveryEstimate"]
    : PARAMETER_FALLBACKS;
  return n => mapping[n] || defaults[n - 1];
}

function positions(body) {
  return [...new Set(Array.from((body || "").matchAll(/\{\{(\d+)\}\}/g), m => Number(m[1])))].sort((a, b) => a - b);
}

function templateParameters(template, context) {
  const field = defaultBodyFields(template);
  return positions(template.body).map(n => ({ type: "text", text: String(valueAtPath(context, field(n)) ?? "") }));
}

function readButtons(value) {
  try { return (typeof value === "string" ? JSON.parse(value) : value) || []; }
  catch { return null; }
}

function parts(template) {
  const cards = JSON.parse(template.carouselCards || "[]");
  return [template, ...cards].map((part, index) => ({
    part, prefix: index ? "card" + index + "." : "",
    buttons: readButtons(part.buttons),
    numbers: positions(part.body),
  }));
}

function templateFields(template) {
  const inputs = [];
  const sources = availableFields(template.purposeCategoryKey);
  const bodyField = defaultBodyFields(template);
  for (const { part, prefix, buttons, numbers } of parts(template)) {
    const add = (key, label, type = "text", defaultLabel) => inputs.push({ key: prefix + key, type, defaultLabel,
      label: (prefix ? "Card " + prefix.slice(4, -1) + " · " : "") + label });
    for (const n of numbers) add("body" + n, "Body {{" + n + "}}", "text",
      prefix ? undefined : sources.find(source => source.key === bodyField(n))?.label);
    if (part.headerType === "TEXT" && part.headerContent?.includes("{{1}}")) add("header", "Header {{1}}");
    if (["IMAGE", "VIDEO", "DOCUMENT"].includes(part.headerType)) add("media", part.headerType.toLowerCase() + " HTTPS link", "url");
    if (Array.isArray(buttons)) buttons.forEach((b, i) => {
      if (b?.type === "URL" && b.url?.endsWith("{{1}}")) add("button" + i, b.text + " URL suffix");
    });
  }
  return { inputs, sources };
}

function buildAutomationPayload(template, bindings, context, defaults, { cardsOnly = false } = {}) {
  const resolve = (key, fallback = "") => {
    const binding = bindings?.[key];
    if (!binding) return fallback;
    if (binding.source === "text") return typeof binding.value === "string" ? binding.value.trim() : "";
    if (!Object.hasOwn(fields, binding.source)) throw new Error("Unknown field for " + key);
    return String(binding.source.split(".").reduce((v, k) => v?.[k], context) ?? "").trim();
  };
  const cards = [];
  let components = [], parameters = [];
  for (const { part, prefix, buttons, numbers } of parts(template)) {
    if (cardsOnly && !prefix) continue;
    if (!Array.isArray(buttons)) throw new Error("Sync the template library to refresh its button definitions.");
    const values = numbers.map(n => resolve(prefix + "body" + n, prefix ? "" : defaults[n - 1]?.text));
    const missing = numbers.filter((n, i) => !values[i]?.trim());
    if (missing.length) throw new Error("Missing " + prefix + "body value " + missing.map(n => "{{" + n + "}}").join(", ") + ". Configure the template values in automation settings.");
    const params = values.map(text => ({ type: "text", text }));
    const extra = validateVariables(part, values.map(value => ({ source: "text", value })), {
      headerText: resolve(prefix + "header"),
      buttonValues: buttons.map((_, i) => resolve(prefix + "button" + i)),
    }, null, { mediaLink: resolve(prefix + "media"), card: Boolean(prefix) });
    if (prefix) {
      if (params.length) extra.push({ type: "body", parameters: params });
      cards.push({ card_index: cards.length, components: extra });
    } else {
      components = extra;
      parameters = params;
    }
  }
  if (cards.length) components.push({ type: "carousel", cards });
  return { components, parameters };
}

module.exports = { templateFields, buildAutomationPayload, templateParameters };
