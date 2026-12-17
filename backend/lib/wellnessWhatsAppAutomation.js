"use strict";

const prisma = require("./prisma");
const { eligibleOccasionPatients } = require("./wellnessOccasionPatients");
const { normalizeGenericWhatsAppThreadPhone } = require("./phoneFormatting");
const { formatInTenantTZ, parseDateTimeLocalInTZ } = require("./datetime");
const { KEYS, getSetting, normalizeWorkspaceTimezone } = require("./tenantSettings");

const { buildAutomationPayload, templateParameters } = require("./wellnessAutomationTemplate");

const CONFIG_KEY = "wellness.whatsapp.automations";
const CONFIG_CATEGORY = "whatsapp-automation";
const OCCASIONS = ["birthday", "anniversary"];

const DEFAULT_CONFIG = Object.freeze({
  birthday: { enabled: false, templateId: null, timing: "on", days: 0 },
  anniversary: { enabled: false, templateId: null, timing: "on", days: 0 },
  bookingReminder: { enabled: false, daysBeforeBooking: 1, templateId: null },
  serviceReminder: { enabled: false, daysAfterService: 30, templateId: null },
  productReminder: { enabled: false, daysAfterPurchase: 30, templateId: null },
  bookingConfirmation: {
    customer: { enabled: false, templateId: null },
    owner: { enabled: false, recipientPhone: "", templateId: null },
  },
  cancellation: {
    customer: { enabled: false, templateId: null },
    owner: { enabled: false, recipientPhone: "", templateId: null },
  },
  bookingCompleted: {
    customer: { enabled: false, templateId: null },
    owner: { enabled: false, recipientPhone: "", templateId: null },
  },
  packageExpiry: { enabled: false, daysBeforeExpiry: 7, templateId: null },
  membershipExpiry: { enabled: false, daysBeforeExpiry: 7, templateId: null },
});

const DAY_FIELDS = Object.freeze({
  bookingReminder: "daysBeforeBooking",
  serviceReminder: "daysAfterService",
  productReminder: "daysAfterPurchase",
  packageExpiry: "daysBeforeExpiry",
  membershipExpiry: "daysBeforeExpiry",
});

async function resolveOrganizationTimezone(tenantId) {
  const configured = await getSetting(tenantId, KEYS.WELLNESS_ORGANIZATION_TIMEZONE, {
    coerce: String,
    fallback: "Asia/Kolkata",
  });
  return normalizeWorkspaceTimezone(configured) || "Asia/Kolkata";
}

// A null itemIds scope follows the whole catalogue, including future additions.
function reminderTime(value, field, errors) {
  if (value === undefined) return {};
  if (typeof value !== "string" || !/^([01]\d|2[0-3]):[0-5]\d$/.test(value)) {
    errors.push({ field: field + ".sendTime", code: "INVALID_SEND_TIME", message: "Choose a valid reminder time (HH:mm)." });
    return {};
  }
  return { sendTime: value };
}

function normalizeReminderRules(rules, field, errors) {
  if (!Array.isArray(rules)) {
    errors.push({ field, code: "INVALID_REMINDERS", message: "Expected a list of reminders." });
    return [];
  }
  const ids = new Set();
  return rules.map((entry, index) => {
    const rule = entry || {};
    const name = typeof rule.name === "string" ? rule.name.trim() : "";
    const days = Number(rule.days);
    const validItems = rule.itemIds === null || (Array.isArray(rule.itemIds)
      && rule.itemIds.length && rule.itemIds.every(id => Number.isSafeInteger(id) && id > 0));
    if (!name || name.length > 120 || typeof rule.id !== "string" || !/^[a-zA-Z0-9_-]{1,64}$/.test(rule.id)
      || ids.has(rule.id) || !Number.isInteger(days) || days < 1 || days > 3650 || !validItems) {
      errors.push({ field, code: "INVALID_REMINDER", message: "Each reminder needs a unique ID, a name, valid days and a catalogue selection." });
    }
    ids.add(rule.id);
    const branch = normalizeBranch(rule, { enabled: false, templateId: null }, field + "." + index, errors);
    return { ...branch, ...reminderTime(rule.sendTime, field + "." + index, errors), id: rule.id, name, days, itemIds: rule.itemIds === null ? null : [...new Set(Array.isArray(rule.itemIds) ? rule.itemIds : [])] };
  });
}

function activeReminders(config, key) {
  const node = config[key];
  const rules = node.rules || [{ ...node, id: "legacy", days: node[DAY_FIELDS[key]], itemIds: null }];
  return rules.filter(rule => rule.enabled);
}

function matchingReminders(rules, itemIds) {
  const scoped = rules.filter(rule => rule.itemIds?.some(id => itemIds.includes(id)));
  return scoped.length ? scoped : rules.filter(rule => rule.itemIds === null);
}

function reminderKey(base, rule) {
  return rule.id === "legacy" ? base : base + ":rule:" + rule.id;
}

function cloneDefaultConfig() {
  return JSON.parse(JSON.stringify(DEFAULT_CONFIG));
}

function readStoredConfig(raw) {
  if (!raw) return cloneDefaultConfig();
  try {
    const parsed = typeof raw === "string" ? JSON.parse(raw) : raw;
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? parsed
      : cloneDefaultConfig();
  } catch (_error) {
    return cloneDefaultConfig();
  }
}

function parseTemplateId(value, fallback, field, errors) {
  if (value === undefined) return fallback;
  if (value === null || value === "") return null;
  const id = Number(value);
  if (!Number.isInteger(id) || id < 1) {
    errors.push({ field, code: "INVALID_TEMPLATE", message: "Choose an approved WhatsApp template." });
    return fallback;
  }
  return id;
}

function parseEnabled(value, fallback, field, errors) {
  if (value === undefined) return fallback;
  if (typeof value !== "boolean") {
    errors.push({ field, code: "INVALID_ENABLED", message: "Enabled must be true or false." });
    return fallback;
  }
  return value;
}

function normalizeBranch(source, base, field, errors, { hasPhone = false } = {}) {
  const node = source && typeof source === "object" && !Array.isArray(source) ? source : {};
  const result = {
    enabled: parseEnabled(node.enabled, base.enabled, `${field}.enabled`, errors),
    templateId: parseTemplateId(node.templateId, base.templateId, `${field}.templateId`, errors),
  };
  const bindings = node.bindings ?? (result.templateId === base.templateId ? base.bindings : null);
  if (bindings && Object.keys(bindings).length) result.bindings = bindings;
  if (hasPhone) {
    const recipientPhone = node.recipientPhone === undefined
      ? base.recipientPhone
      : String(node.recipientPhone || "").trim();
    if (recipientPhone.length > 32) {
      errors.push({ field: `${field}.recipientPhone`, code: "INVALID_OWNER_PHONE", message: "Enter a valid owner WhatsApp number." });
    }
    result.recipientPhone = recipientPhone;
    if (result.enabled && !normalizeGenericWhatsAppThreadPhone(recipientPhone)) {
      errors.push({ field: `${field}.recipientPhone`, code: "OWNER_PHONE_REQUIRED", message: "Add the owner's WhatsApp number before enabling owner notifications." });
    }
  }
  if (result.enabled && !result.templateId) {
    errors.push({ field: `${field}.templateId`, code: "TEMPLATE_REQUIRED", message: "Choose an approved WhatsApp template before enabling this message." });
  }
  return result;
}

function cancellationBase(value) {
  const node = value && typeof value === "object" && !Array.isArray(value) ? value : {};
  const defaults = DEFAULT_CONFIG.cancellation;
  if (node.customer || node.owner) {
    return {
      customer: { ...defaults.customer, ...(node.customer || {}) },
      owner: { ...defaults.owner, ...(node.owner || {}) },
    };
  }
  if (Object.prototype.hasOwnProperty.call(node, "enabled") || Object.prototype.hasOwnProperty.call(node, "templateId")) {
    const customer = { ...defaults.customer };
    if (Object.prototype.hasOwnProperty.call(node, "enabled")) customer.enabled = node.enabled;
    if (Object.prototype.hasOwnProperty.call(node, "templateId")) customer.templateId = node.templateId;
    return {
      customer,
      owner: { ...defaults.owner },
    };
  }
  return defaults;
}

function validateAndNormalizeConfig(input, previous = DEFAULT_CONFIG) {
  const errors = [];
  const source = input && typeof input === "object" && !Array.isArray(input) ? input : {};
  const old = readStoredConfig(previous);
  const config = cloneDefaultConfig();

  for (const key of OCCASIONS) {
    const node = source[key] || {};
    const base = { ...DEFAULT_CONFIG[key], ...old[key] };
    const timing = node.timing === undefined ? base.timing : node.timing;
    const days = timing === "on" ? 0 : (node.days === undefined ? base.days : node.days);
    if (!["on", "before", "after"].includes(timing)) {
      errors.push({ field: key + ".timing", code: "INVALID_TIMING", message: "Choose on, before or after the occasion." });
    } else if (timing !== "on" && (!Number.isInteger(days) || days < 1 || days > 365)) {
      errors.push({ field: key + ".days", code: "INVALID_REMINDER_DAYS", message: "Enter a whole number of days from 1 to 365." });
    }
    config[key] = { ...normalizeBranch(node, base, key, errors), timing, days, ...reminderTime(node.sendTime === undefined ? base.sendTime : node.sendTime, key, errors) };
  }

  for (const [key, dayField] of Object.entries(DAY_FIELDS)) {
    const node = source[key] && typeof source[key] === "object" ? source[key] : {};
    const base = old[key] || DEFAULT_CONFIG[key];
    if (key !== "bookingReminder" && (node.rules !== undefined || base.rules !== undefined)) {
      const rules = normalizeReminderRules(node.rules === undefined ? base.rules : node.rules, key, errors);
      config[key] = { enabled: rules.some(rule => rule.enabled), templateId: null, [dayField]: base[dayField], rules };
      continue;
    }
    config[key] = { ...normalizeBranch(node, base, key, errors), ...reminderTime(node.sendTime === undefined ? base.sendTime : node.sendTime, key, errors), [dayField]: base[dayField] };
    if (node[dayField] !== undefined) {
      const days = Number(node[dayField]);
      if (!Number.isInteger(days) || days < 1 || days > 3650) {
        errors.push({ field: `${key}.${dayField}`, code: "INVALID_REMINDER_DAYS", message: "Enter a number of days from 1 to 3650." });
      } else {
        config[key][dayField] = days;
      }
    }

  }

  for (const key of ["bookingConfirmation", "bookingCompleted"]) {
    const node = source[key] && typeof source[key] === "object" ? source[key] : {};
    const base = old[key] || DEFAULT_CONFIG[key];
    config[key] = {
      customer: normalizeBranch(node.customer, base.customer || DEFAULT_CONFIG[key].customer, `${key}.customer`, errors),
      owner: normalizeBranch(node.owner, base.owner || DEFAULT_CONFIG[key].owner, `${key}.owner`, errors, { hasPhone: true }),
    };
  }

  const node = source.cancellation && typeof source.cancellation === "object" && !Array.isArray(source.cancellation)
    ? source.cancellation
    : {};
  const base = cancellationBase(old.cancellation);
  const hasBranches = Object.prototype.hasOwnProperty.call(node, "customer")
    || Object.prototype.hasOwnProperty.call(node, "owner");
  const isLegacy = !hasBranches
    && (Object.prototype.hasOwnProperty.call(node, "enabled") || Object.prototype.hasOwnProperty.call(node, "templateId"));
  config.cancellation = {
    customer: normalizeBranch(
      isLegacy ? { enabled: node.enabled, templateId: node.templateId } : node.customer,
      base.customer,
      "cancellation.customer",
      errors,
    ),
    owner: normalizeBranch(node.owner, base.owner, "cancellation.owner", errors, { hasPhone: true }),
  };

  return { config, errors };
}

function findOwnerPhoneConflict(config, businessNumber) {
  const normalizedBusiness = normalizeGenericWhatsAppThreadPhone(businessNumber);
  if (!normalizedBusiness) return null;
  for (const key of ["bookingConfirmation", "bookingCompleted", "cancellation"]) {
    const owner = config[key]?.owner;
    const normalizedOwner = normalizeGenericWhatsAppThreadPhone(owner?.recipientPhone);
    if (owner?.enabled && normalizedOwner && normalizedOwner === normalizedBusiness) {
      return {
        field: `${key}.owner.recipientPhone`,
        code: "OWNER_PHONE_IS_BUSINESS_NUMBER",
        message: "Use the owner's mobile number, not the WhatsApp Business number.",
      };
    }
  }
  return null;
}

async function getAutomationConfig(tenantId) {
  const row = await prisma.tenantSetting.findUnique({
    where: { tenantId_key: { tenantId, key: CONFIG_KEY } },
    select: { value: true },
  });
  return validateAndNormalizeConfig(readStoredConfig(row?.value)).config;
}

function renderTemplateBody(body, parameters) {
  return String(body || "").replace(/\{\{(\d+)\}\}/g, (_match, rawIndex) => {
    const item = parameters[Number(rawIndex) - 1];
    return item && typeof item === "object" ? String(item.text || "") : String(item || "");
  });
}

async function enqueueTemplateMessage({ tenantId, patient, phone, templateId, bindings, context, dedupeKey, annualOccasion = false }) {
  const normalizedPhone = normalizeGenericWhatsAppThreadPhone(phone);
  if (!normalizedPhone) return { queued: false, reason: "phone_missing_or_invalid" };

  const [waConfig, template, optOut, duplicate] = await Promise.all([
    prisma.whatsAppConfig.findFirst({
      where: { tenantId, provider: "meta_cloud", isActive: true },
      select: { phoneNumberId: true, businessAccountId: true },
    }),
    prisma.whatsAppTemplate.findFirst({
      where: { id: Number(templateId), tenantId, status: "APPROVED" },
      select: { id: true, name: true, language: true, body: true, variableMapping: true, headerType: true, headerContent: true, footer: true, buttons: true, carouselCards: true },
    }),
    prisma.whatsAppOptOut.findUnique({
      where: { tenantId_contactPhone: { tenantId, contactPhone: normalizedPhone } },
      select: { id: true },
    }),
    annualOccasion ? null : prisma.whatsAppMessage.findFirst({
      where: { tenantId, interactiveJson: { contains: `"wellnessAutomationKey":"${dedupeKey}"` } },
      select: { id: true },
    }),
  ]);

  if (optOut) return { queued: false, reason: "patient_opted_out" };
  if (duplicate) return { queued: false, reason: "already_sent" };

  const threadData = {
    where: { tenantId_contactPhone: { tenantId, contactPhone: normalizedPhone } },
    create: {
      tenantId,
      contactPhone: normalizedPhone,
      contactName: patient?.name || "Clinic owner",
      contactId: patient?.contactId || null,
      patientId: patient?.id || null,
      status: "OPEN",
      lastMessageAt: new Date(),
    },
    update: {
      lastMessageAt: new Date(),
      ...(patient?.name ? { contactName: patient.name } : {}),
      ...(patient?.contactId ? { contactId: patient.contactId } : {}),
      ...(patient?.id ? { patientId: patient.id } : {}),
    },
  };

  let parameters = [];
  let components = [];
  let errorMessage;
  try {
    if (!waConfig?.phoneNumberId) throw new Error("Connect a WhatsApp Business account in Settings.");
    if (!template) throw new Error("The linked template is missing or no longer approved.");
    parameters = templateParameters(template, context);
    ({ parameters, components } = buildAutomationPayload(template, bindings, context, parameters));
  } catch (error) {
    errorMessage = error.message;
  }
  const body = errorMessage ? template?.body || "WhatsApp automation" : renderTemplateBody(template.body, parameters);
  return prisma.$transaction(async (tx) => {
    // Claim the annual send and enqueue it atomically so overlapping cron runs
    // share one message and an enqueue failure leaves the occurrence retryable.
    const claimScope = annualOccasion ? "wellness-whatsapp-occasion"
      : dedupeKey.startsWith("booking-completed:visit:") ? "wellness-booking-completed" : null;
    if (claimScope) {
      const claim = await tx.idempotencyRecord.createMany({
        data: { tenantId, scope: claimScope, key: dedupeKey, statusCode: 202, responseJson: "{}" },
        skipDuplicates: true,
      });
      if (!claim.count) return { queued: false, reason: "already_sent" };
    }
    const thread = await tx.whatsAppThread.upsert(threadData);
    const created = await tx.whatsAppMessage.create({
      data: {
        to: normalizedPhone.replace(/\D/g, ""),
        from: waConfig?.phoneNumberId,
        body,
        direction: "OUTBOUND",
        status: errorMessage ? "FAILED" : "QUEUED",
        ...(errorMessage && { errorMessage: errorMessage.slice(0, 191) }),
        templateName: template?.name,
        contactId: patient?.contactId || null,
        tenantId,
        threadId: thread.id,
        interactiveJson: JSON.stringify({ wellnessAutomationKey: dedupeKey, businessAccountId: waConfig?.businessAccountId, parameters, components }),
      },
    });
    if (errorMessage) return { queued: false, reason: errorMessage, messageId: created.id };
    await require("./whatsappQueue").getQueue().enqueueSend({
      messageId: created.id,
      tenantId,
      db: tx,
    });
    return { queued: true, messageId: created.id, threadId: thread.id };
  });
}

function baseTemplateContext({ patient, visit, tenant, product, sale, membership, packagePlan, daysUntilExpiry }) {
  const date = visit?.visitDate ? new Date(visit.visitDate) : null;
  const timezone = tenant?.timezone || "Asia/Kolkata";
  return {
    patient: patient || {},
    service: visit?.service || {},
    doctor: visit?.doctor || {},
    appointment: {
      date: date && !Number.isNaN(date.getTime()) ? date.toLocaleDateString("en-IN", { timeZone: timezone }) : "",
      time: date && !Number.isNaN(date.getTime()) ? date.toLocaleTimeString("en-IN", { timeZone: timezone, hour: "2-digit", minute: "2-digit" }) : "",
      reason: visit?.reason || "",
    },
    business: { name: tenant?.name || "our clinic" },
    product: product || {},
    // POS records the invoice reference but does not track a shipping ETA.
    order: sale ? { number: sale.invoiceNumber, deliveryEstimate: "To be confirmed" } : {},
    membership: membership?.plan || membership || {},
    package: packagePlan?.servicePackage || packagePlan || {},
    daysUntilExpiry: daysUntilExpiry == null ? "" : String(daysUntilExpiry),
    owner: { phone: "" },
  };
}

async function loadVisitContext(tenantId, visitId, timezoneOverride) {
  const visit = await prisma.visit.findFirst({
    where: { id: Number(visitId), tenantId },
    include: {
      patient: { select: { id: true, name: true, phone: true, contactId: true } },
      service: { select: { id: true, name: true } },
      doctor: { select: { id: true, name: true } },
    },
  });
  if (!visit) return null;
  const [tenant, timezone] = await Promise.all([
    prisma.tenant.findUnique({ where: { id: tenantId }, select: { name: true, vertical: true } }),
    timezoneOverride ? Promise.resolve(timezoneOverride) : resolveOrganizationTimezone(tenantId),
  ]);
  if (tenant) tenant.timezone = timezone;
  return { visit, patient: visit.patient, tenant };
}

async function sendVisitAutomation({ tenantId, automation, visitContext, key, ownerAlso = false }) {
  const { visit, patient, tenant } = visitContext;
  const context = baseTemplateContext({ patient, visit, tenant });
  const results = [];
  if (automation.customer?.enabled) {
    results.push(await enqueueTemplateMessage({
      tenantId,
      patient,
      phone: patient?.phone,
      templateId: automation.customer.templateId, bindings: automation.customer.bindings,
      context,
      dedupeKey: `${key}:customer`,
    }));
  }
  if (ownerAlso && automation.owner?.enabled) {
    results.push(await enqueueTemplateMessage({
      tenantId,
      phone: automation.owner.recipientPhone,
      templateId: automation.owner.templateId, bindings: automation.owner.bindings,
      context: { ...context, owner: { phone: automation.owner.recipientPhone } },
      dedupeKey: `${key}:owner`,
    }));
  }
  return results;
}

async function processEvent(eventName, payload = {}, tenantId) {
  if (!tenantId) return { sent: 0, skipped: "tenant_missing" };
  const [tenant, config, timezone] = await Promise.all([
    prisma.tenant.findUnique({ where: { id: tenantId }, select: { id: true, name: true, vertical: true } }),
    getAutomationConfig(tenantId),
    resolveOrganizationTimezone(tenantId),
  ]);
  if (tenant?.vertical !== "wellness") return { sent: 0, skipped: "non_wellness_tenant" };
  tenant.timezone = timezone;

  if (eventName === "patient.created") {
    const patient = await prisma.patient.findFirst({
      where: { id: Number(payload.patientId), tenantId, deletedAt: null },
      select: { id: true, name: true, phone: true, contactId: true },
    });
    if (!patient) return { sent: 0, skipped: "patient_missing" };
    const ctx = baseTemplateContext({ patient, tenant });
    const results = [];
    const booking = config.bookingConfirmation;
    if (booking.customer.enabled) {
      results.push(await enqueueTemplateMessage({ tenantId, patient, phone: patient.phone, templateId: booking.customer.templateId, bindings: booking.customer.bindings, context: ctx, dedupeKey: `booking-confirmation:patient:${patient.id}:customer` }));
    }
    if (booking.owner.enabled) {
      results.push(await enqueueTemplateMessage({ tenantId, phone: booking.owner.recipientPhone, templateId: booking.owner.templateId, bindings: booking.owner.bindings, context: { ...ctx, owner: { phone: booking.owner.recipientPhone } }, dedupeKey: `booking-confirmation:patient:${patient.id}:owner` }));
    }
    return { sent: results.filter((item) => item.queued).length, results };
  }

  if (["visit.scheduled", "appointment.booked"].includes(eventName)) {
    const visitContext = await loadVisitContext(tenantId, payload.visitId, timezone);
    if (!visitContext) return { sent: 0, skipped: "visit_missing" };
    const results = await sendVisitAutomation({
      tenantId,
      config,
      automation: config.bookingConfirmation,
      visitContext,
      key: `booking-confirmation:visit:${visitContext.visit.id}`,
      ownerAlso: true,
    });
    return { sent: results.filter((item) => item.queued).length, results };
  }

  if (eventName === "visit.cancelled") {
    const branch = cancellationRecipient(payload.cancellationSource);
    if (!branch) return { sent: 0, skipped: "unknown_cancellation_source" };
    const visitContext = await loadVisitContext(tenantId, payload.visitId, timezone);
    if (!visitContext) return { sent: 0, skipped: "visit_missing" };
    const results = await sendVisitAutomation({
      tenantId,
      config,
      automation: { [branch]: config.cancellation[branch] },
      visitContext,
      key: `cancellation:visit:${visitContext.visit.id}`,
      ownerAlso: true,
    });
    if (!results.length) return { sent: 0, skipped: "automation_disabled" };
    return { sent: results.filter((item) => item.queued).length, results };
  }

  if (["visit.completed", "visit.paid", "booking.payment_confirmed"].includes(eventName)) {
    const visitContext = await loadVisitContext(tenantId, payload.visitId, timezone);
    if (!visitContext) return { sent: 0, skipped: "visit_missing" };
    const { visit } = visitContext;
    // A booking-completed message is sent only after both the visit is
    // complete and payment has been recorded. Payment can arrive before or
    // after the completion event; either event rechecks the persisted row.
    if (visit.paymentStatus !== "paid" || visit.status !== "completed") {
      return { sent: 0, skipped: "booking_not_completed_and_paid" };
    }
    const results = await sendVisitAutomation({
      tenantId,
      config,
      automation: config.bookingCompleted,
      visitContext,
      key: `booking-completed:visit:${visit.id}`,
      ownerAlso: true,
    });
    return { sent: results.filter((item) => item.queued).length, results };
  }

  return { sent: 0, skipped: "unsupported_event" };
}

function cancellationRecipient(source) {
  if (source === "clinic") return "customer";
  if (source === "patient") return "owner";
  return null;
}

function shiftCalendarDate(dateKey, offset) {
  const [year, month, day] = dateKey.split("-").map(Number);
  const date = new Date(Date.UTC(year, month - 1, day + offset));
  return date.toISOString().slice(0, 10);
}

function dateWindowForDaysAgo(now, days, timezone = "UTC") {
  const today = formatInTenantTZ(now, timezone, "yyyy-MM-dd");
  const startDay = shiftCalendarDate(today, -days);
  const endDay = shiftCalendarDate(startDay, 1);
  const start = parseDateTimeLocalInTZ(`${startDay}T00:00`, timezone);
  const end = parseDateTimeLocalInTZ(`${endDay}T00:00`, timezone);
  return { gte: start, lt: end };
}

function daysUntil(date, now, timezone = "UTC") {
  const dateKey = formatInTenantTZ(date, timezone, "yyyy-MM-dd");
  const todayKey = formatInTenantTZ(now, timezone, "yyyy-MM-dd");
  return Math.round((Date.parse(`${dateKey}T00:00:00Z`) - Date.parse(`${todayKey}T00:00:00Z`)) / 86400000);
}

async function sendOccasionReminders(tenant, kind, rule, now, timezone) {
  // DOB and anniversary store calendar dates in UTC. Compare them with the
  // organization's local calendar day, including before/after offsets.
  const [yearNow, monthNow, dayNow] = formatInTenantTZ(now, timezone, "yyyy-MM-dd").split("-").map(Number);
  const target = new Date(Date.UTC(yearNow, monthNow - 1, dayNow));
  const offset = rule.timing === "before" ? rule.days : -rule.days;
  target.setUTCDate(target.getUTCDate() + offset);
  const year = target.getUTCFullYear();
  const month = target.getUTCMonth();
  const lastDay = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
  let sent = 0;
  for await (const patient of eligibleOccasionPatients(tenant.id, kind)) {
    const date = patient.date;
    if (date.getUTCFullYear() > year || date.getUTCMonth() !== month
      || Math.min(date.getUTCDate(), lastDay) !== target.getUTCDate()) continue;
    const result = await module.exports.enqueueTemplateMessage({
      tenantId: tenant.id, patient, phone: patient.phone, templateId: rule.templateId, bindings: rule.bindings,
      context: baseTemplateContext({ patient, tenant }),
      dedupeKey: kind + ":patient:" + patient.id + ":" + year,
      annualOccasion: true,
    });
    if (result.queued) sent += 1;
  }
  return sent;
}

async function runScheduledReminders(tenantId, now = new Date()) {
  const [tenant, config, timezone] = await Promise.all([
    prisma.tenant.findUnique({ where: { id: tenantId }, select: { id: true, name: true, vertical: true } }),
    getAutomationConfig(tenantId),
    resolveOrganizationTimezone(tenantId),
  ]);
  if (tenant?.vertical !== "wellness") return { sent: 0, skipped: "non_wellness_tenant" };
  tenant.timezone = timezone;
  let sent = 0;

  const minute = formatInTenantTZ(now, timezone, "HH:mm");
  const dueNow = rule => (rule.sendTime || "09:00") === minute;
  for (const kind of OCCASIONS) {
    if (config[kind].enabled && dueNow(config[kind])) sent += await sendOccasionReminders(tenant, kind, config[kind], now, timezone);
  }

  if (config.bookingReminder.enabled && dueNow(config.bookingReminder)) {
    const visitDate = dateWindowForDaysAgo(now, -config.bookingReminder.daysBeforeBooking, timezone);
    const visits = await prisma.visit.findMany({
      where: { tenantId, status: "booked", visitDate, patient: { deletedAt: null } },
      include: {
        patient: { select: { id: true, name: true, phone: true, contactId: true } },
        service: { select: { name: true } },
        doctor: { select: { name: true } },
      },
    });
    for (const visit of visits) {
      const result = await enqueueTemplateMessage({
        tenantId, patient: visit.patient, phone: visit.patient.phone,
        templateId: config.bookingReminder.templateId, bindings: config.bookingReminder.bindings,
        context: baseTemplateContext({ patient: visit.patient, visit, tenant }),
        dedupeKey: `booking-reminder:visit:${visit.id}:${visit.visitDate.toISOString()}`,
      });
      if (result.queued) sent += 1;
    }
  }

  const serviceReminderRules = activeReminders(config, "serviceReminder");
  for (const days of new Set(serviceReminderRules.filter(dueNow).map(rule => rule.days))) {
    const due = serviceReminderRules.filter(rule => rule.days === days);
    const window = dateWindowForDaysAgo(now, days, timezone);
    const visits = await prisma.visit.findMany({
      where: { tenantId, status: "completed", visitDate: window, patient: { deletedAt: null } },
      include: { patient: { select: { id: true, name: true, phone: true, contactId: true } }, service: { select: { id: true, name: true } }, doctor: { select: { name: true } } },
    });
    for (const visit of visits) {
      for (const rule of matchingReminders(due, [visit.serviceId]).filter(dueNow)) {
        const result = await module.exports.enqueueTemplateMessage({
          tenantId,
          patient: visit.patient,
          phone: visit.patient?.phone,
          templateId: rule.templateId, bindings: rule.bindings,
          context: baseTemplateContext({ patient: visit.patient, visit, tenant }),
          dedupeKey: reminderKey(`service-reminder:visit:${visit.id}`, rule),
        });
        if (result.queued) sent += 1;
      }
    }
  }

  const productReminderRules = activeReminders(config, "productReminder");
  for (const days of new Set(productReminderRules.filter(dueNow).map(rule => rule.days))) {
    const due = productReminderRules.filter(rule => rule.days === days);
    const window = dateWindowForDaysAgo(now, days, timezone);
    const sales = await prisma.sale.findMany({
      where: {
        tenantId,
        status: "COMPLETED",
        patientId: { not: null },
        createdAt: window,
        patient: { deletedAt: null },
        lineItems: { some: { tenantId, lineType: "PRODUCT" } },
      },
      include: {
        patient: { select: { id: true, name: true, phone: true, contactId: true } },
        lineItems: { where: { tenantId, lineType: "PRODUCT" }, select: { refId: true, name: true, quantity: true } },
      },
    });
    for (const sale of sales) {
      const products = sale.lineItems || [];
      if (!products.length) continue;
      for (const rule of matchingReminders(due, products.map(item => item.refId)).filter(dueNow)) {
        const matchedProducts = rule.itemIds ? products.filter(item => rule.itemIds.includes(item.refId)) : products;
        const result = await module.exports.enqueueTemplateMessage({
          tenantId,
          patient: sale.patient,
          phone: sale.patient?.phone,
          templateId: rule.templateId, bindings: rule.bindings,
          context: baseTemplateContext({
            patient: sale.patient,
            sale,
            tenant,
            product: { name: matchedProducts.map((item) => item.name).join(", "), quantity: matchedProducts.reduce((total, item) => total + Number(item.quantity || 0), 0) },
          }),
          dedupeKey: reminderKey(`product-reminder:sale:${sale.id}`, rule),
        });
        if (result.queued) sent += 1;
      }
    }
  }

  const packageExpiryRules = activeReminders(config, "packageExpiry");
  if (packageExpiryRules.some(dueNow)) {
    const plans = await prisma.treatmentPlan.findMany({
      where: { tenantId, status: { in: ["active", "paused"] }, servicePackageId: { not: null }, nextDueAt: { gte: dateWindowForDaysAgo(now, 0, timezone).gte, lt: dateWindowForDaysAgo(now, -Math.max(...packageExpiryRules.map(rule => rule.days)), timezone).lt } },
      include: {
        patient: { select: { id: true, name: true, phone: true, contactId: true, deletedAt: true } },
        servicePackage: { select: { id: true, name: true, validityDays: true } },
      },
    });
    for (const plan of plans) {
      const remaining = daysUntil(plan.nextDueAt, now, timezone);
      if (plan.patient?.deletedAt) continue;
      const due = packageExpiryRules.filter(rule => rule.id === "legacy" ? remaining <= rule.days : remaining === rule.days);
      for (const rule of matchingReminders(due, [plan.servicePackageId]).filter(dueNow)) {
        const result = await module.exports.enqueueTemplateMessage({
          tenantId,
          patient: plan.patient,
          phone: plan.patient?.phone,
          templateId: rule.templateId, bindings: rule.bindings,
          context: baseTemplateContext({ patient: plan.patient, tenant, packagePlan: plan, daysUntilExpiry: remaining }),
          dedupeKey: reminderKey(`package-expiry:plan:${plan.id}`, rule),
        });
        if (result.queued) sent += 1;
      }
    }
  }

  const membershipExpiryRules = activeReminders(config, "membershipExpiry");
  if (membershipExpiryRules.some(dueNow)) {
    const expiryWindow = {
      gte: dateWindowForDaysAgo(now, 0, timezone).gte,
      lt: dateWindowForDaysAgo(now, -Math.max(...membershipExpiryRules.map(rule => rule.days)), timezone).lt,
    };
    const memberships = await prisma.membership.findMany({
      where: { tenantId, status: "active", endDate: expiryWindow },
      include: {
        patient: { select: { id: true, name: true, phone: true, contactId: true, deletedAt: true } },
        plan: { select: { id: true, name: true } },
      },
    });
    for (const membership of memberships) {
      const remaining = daysUntil(membership.endDate, now, timezone);
      if (remaining < 0 || remaining > Math.max(...membershipExpiryRules.map(rule => rule.days)) || membership.patient?.deletedAt) continue;
      const due = membershipExpiryRules.filter(rule => rule.id === "legacy" ? remaining <= rule.days : remaining === rule.days);
      for (const rule of matchingReminders(due, [membership.planId]).filter(dueNow)) {
        const result = await module.exports.enqueueTemplateMessage({
          tenantId,
          patient: membership.patient,
          phone: membership.patient?.phone,
          templateId: rule.templateId, bindings: rule.bindings,
          context: baseTemplateContext({ patient: membership.patient, tenant, membership, daysUntilExpiry: remaining }),
          dedupeKey: reminderKey(`membership-expiry:membership:${membership.id}`, rule),
        });
        if (result.queued) sent += 1;
      }
    }
  }

  return { sent };
}

async function runScheduledRemindersForAllTenants() {
  const now = new Date();
  const tenants = await prisma.tenant.findMany({
    where: { vertical: "wellness", isActive: true },
    select: { id: true },
  });
  const results = [];
  for (const tenant of tenants) {
    try {
      results.push({ tenantId: tenant.id, ...(await runScheduledReminders(tenant.id, now)) });
    } catch (error) {
      console.error(`[wellnessWhatsAppAutomation] tenant ${tenant.id} reminder run failed:`, error.message);
      results.push({ tenantId: tenant.id, error: error.message });
    }
  }
  return results;
}

module.exports = {
  matchingReminders,
  cancellationRecipient,
  CONFIG_KEY,
  CONFIG_CATEGORY,
  DEFAULT_CONFIG,
  cloneDefaultConfig,
  readStoredConfig,
  validateAndNormalizeConfig,
  findOwnerPhoneConflict,
  templateParameters,
  renderTemplateBody,
  resolveOrganizationTimezone,
  dateWindowForDaysAgo,
  daysUntil,
  getAutomationConfig,
  processEvent,
  runScheduledReminders,
  runScheduledRemindersForAllTenants,
  enqueueTemplateMessage,
};
