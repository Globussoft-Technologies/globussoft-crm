"use strict";

const prisma = require("./prisma");
const { normalizeGenericWhatsAppThreadPhone } = require("./phoneFormatting");

const CONFIG_KEY = "wellness.whatsapp.automations";
const CONFIG_CATEGORY = "whatsapp-automation";

const DEFAULT_CONFIG = Object.freeze({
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
  serviceReminder: "daysAfterService",
  productReminder: "daysAfterPurchase",
  packageExpiry: "daysBeforeExpiry",
  membershipExpiry: "daysBeforeExpiry",
});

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

  for (const [key, dayField] of Object.entries(DAY_FIELDS)) {
    const node = source[key] && typeof source[key] === "object" ? source[key] : {};
    const base = old[key] || DEFAULT_CONFIG[key];
    config[key] = {
      enabled: parseEnabled(node.enabled, base.enabled, `${key}.enabled`, errors),
      [dayField]: base[dayField],
      templateId: parseTemplateId(node.templateId, base.templateId, `${key}.templateId`, errors),
    };
    if (node[dayField] !== undefined) {
      const days = Number(node[dayField]);
      if (!Number.isInteger(days) || days < 1 || days > 3650) {
        errors.push({ field: `${key}.${dayField}`, code: "INVALID_REMINDER_DAYS", message: "Enter a number of days from 1 to 3650." });
      } else {
        config[key][dayField] = days;
      }
    }
    if (config[key].enabled && !config[key].templateId) {
      errors.push({ field: `${key}.templateId`, code: "TEMPLATE_REQUIRED", message: "Choose an approved WhatsApp template before enabling this automation." });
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

function templateParameters(template, context) {
  const mapping = parseJsonObject(template.variableMapping);
  const indexes = [...new Set(
    [...String(template.body || "").matchAll(/\{\{(\d+)\}\}/g)].map((match) => Number(match[1])),
  )].sort((left, right) => left - right);
  return indexes.map((index) => {
    const path = mapping[index] || mapping[String(index)] || PARAMETER_FALLBACKS[index - 1];
    const value = valueAtPath(context, path);
    return { type: "text", text: value == null ? "" : String(value) };
  });
}

function renderTemplateBody(body, parameters) {
  return String(body || "").replace(/\{\{(\d+)\}\}/g, (_match, rawIndex) => {
    const item = parameters[Number(rawIndex) - 1];
    return item && typeof item === "object" ? String(item.text || "") : String(item || "");
  });
}

async function enqueueTemplateMessage({ tenantId, patient, phone, templateId, context, dedupeKey }) {
  const normalizedPhone = normalizeGenericWhatsAppThreadPhone(phone);
  if (!normalizedPhone) return { queued: false, reason: "phone_missing_or_invalid" };

  const [waConfig, template, optOut, duplicate] = await Promise.all([
    prisma.whatsAppConfig.findFirst({
      where: { tenantId, provider: "meta_cloud", isActive: true },
      select: { phoneNumberId: true },
    }),
    prisma.whatsAppTemplate.findFirst({
      where: { id: Number(templateId), tenantId, status: "APPROVED" },
      select: { id: true, name: true, language: true, body: true, variableMapping: true },
    }),
    prisma.whatsAppOptOut.findUnique({
      where: { tenantId_contactPhone: { tenantId, contactPhone: normalizedPhone } },
      select: { id: true },
    }),
    prisma.whatsAppMessage.findFirst({
      where: { tenantId, interactiveJson: { contains: `"wellnessAutomationKey":"${dedupeKey}"` } },
      select: { id: true },
    }),
  ]);

  if (!waConfig?.phoneNumberId) return { queued: false, reason: "whatsapp_not_connected" };
  if (!template) return { queued: false, reason: "approved_template_missing" };
  if (optOut) return { queued: false, reason: "patient_opted_out" };
  if (duplicate) return { queued: false, reason: "already_sent" };

  const thread = await prisma.whatsAppThread.upsert({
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
  });

  const parameters = templateParameters(template, context);
  const body = renderTemplateBody(template.body, parameters);
  const message = await prisma.$transaction(async (tx) => {
    const created = await tx.whatsAppMessage.create({
      data: {
        to: normalizedPhone.replace(/\D/g, ""),
        from: waConfig.phoneNumberId,
        body,
        direction: "OUTBOUND",
        status: "QUEUED",
        templateName: template.name,
        contactId: patient?.contactId || null,
        tenantId,
        threadId: thread.id,
        interactiveJson: JSON.stringify({ wellnessAutomationKey: dedupeKey, parameters }),
      },
    });
    await require("./whatsappQueue").getQueue().enqueueSend({
      messageId: created.id,
      tenantId,
      db: tx,
    });
    return created;
  });

  return { queued: true, messageId: message.id, threadId: thread.id };
}

function baseTemplateContext({ patient, visit, tenant, product, membership, packagePlan, daysUntilExpiry }) {
  const date = visit?.visitDate ? new Date(visit.visitDate) : null;
  return {
    patient: patient || {},
    service: visit?.service || {},
    doctor: visit?.doctor || {},
    appointment: {
      date: date && !Number.isNaN(date.getTime()) ? date.toLocaleDateString("en-IN", { timeZone: "Asia/Kolkata" }) : "",
      time: date && !Number.isNaN(date.getTime()) ? date.toLocaleTimeString("en-IN", { timeZone: "Asia/Kolkata", hour: "2-digit", minute: "2-digit" }) : "",
      reason: visit?.reason || "",
    },
    business: { name: tenant?.name || "our clinic" },
    product: product || {},
    membership: membership?.plan || membership || {},
    package: packagePlan?.servicePackage || packagePlan || {},
    daysUntilExpiry: daysUntilExpiry == null ? "" : String(daysUntilExpiry),
    owner: { phone: "" },
  };
}

async function loadVisitContext(tenantId, visitId) {
  const visit = await prisma.visit.findFirst({
    where: { id: Number(visitId), tenantId },
    include: {
      patient: { select: { id: true, name: true, phone: true, contactId: true } },
      service: { select: { id: true, name: true } },
      doctor: { select: { id: true, name: true } },
    },
  });
  if (!visit) return null;
  const tenant = await prisma.tenant.findUnique({ where: { id: tenantId }, select: { name: true, vertical: true } });
  return { visit, patient: visit.patient, tenant };
}

async function sendVisitAutomation({ tenantId, config, automation, visitContext, key, ownerAlso = false }) {
  const { visit, patient, tenant } = visitContext;
  const context = baseTemplateContext({ patient, visit, tenant });
  const results = [];
  if (automation.customer?.enabled) {
    results.push(await enqueueTemplateMessage({
      tenantId,
      patient,
      phone: patient?.phone,
      templateId: automation.customer.templateId,
      context,
      dedupeKey: `${key}:customer`,
    }));
  }
  if (ownerAlso && automation.owner?.enabled) {
    results.push(await enqueueTemplateMessage({
      tenantId,
      phone: automation.owner.recipientPhone,
      templateId: automation.owner.templateId,
      context: { ...context, owner: { phone: automation.owner.recipientPhone } },
      dedupeKey: `${key}:owner`,
    }));
  }
  return results;
}

async function processEvent(eventName, payload = {}, tenantId) {
  if (!tenantId) return { sent: 0, skipped: "tenant_missing" };
  const [tenant, config] = await Promise.all([
    prisma.tenant.findUnique({ where: { id: tenantId }, select: { id: true, name: true, vertical: true } }),
    getAutomationConfig(tenantId),
  ]);
  if (tenant?.vertical !== "wellness") return { sent: 0, skipped: "non_wellness_tenant" };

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
      results.push(await enqueueTemplateMessage({ tenantId, patient, phone: patient.phone, templateId: booking.customer.templateId, context: ctx, dedupeKey: `booking-confirmation:patient:${patient.id}:customer` }));
    }
    if (booking.owner.enabled) {
      results.push(await enqueueTemplateMessage({ tenantId, phone: booking.owner.recipientPhone, templateId: booking.owner.templateId, context: { ...ctx, owner: { phone: booking.owner.recipientPhone } }, dedupeKey: `booking-confirmation:patient:${patient.id}:owner` }));
    }
    return { sent: results.filter((item) => item.queued).length, results };
  }

  if (["visit.scheduled", "appointment.booked"].includes(eventName)) {
    const visitContext = await loadVisitContext(tenantId, payload.visitId);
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
    const visitContext = await loadVisitContext(tenantId, payload.visitId);
    if (!visitContext) return { sent: 0, skipped: "visit_missing" };
    const results = await sendVisitAutomation({
      tenantId,
      config,
      automation: config.cancellation,
      visitContext,
      key: `cancellation:visit:${visitContext.visit.id}`,
      ownerAlso: true,
    });
    if (!results.length) return { sent: 0, skipped: "automation_disabled" };
    return { sent: results.filter((item) => item.queued).length, results };
  }

  if (["visit.completed", "visit.paid", "booking.payment_confirmed"].includes(eventName)) {
    const visitContext = await loadVisitContext(tenantId, payload.visitId);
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

function startOfIstDay(value) {
  const shifted = new Date(new Date(value).getTime() + 330 * 60 * 1000);
  shifted.setUTCHours(0, 0, 0, 0);
  return new Date(shifted.getTime() - 330 * 60 * 1000);
}

function dateWindowForDaysAgo(now, days) {
  const start = startOfIstDay(now);
  start.setUTCDate(start.getUTCDate() - days);
  const end = new Date(start);
  end.setUTCDate(end.getUTCDate() + 1);
  return { gte: start, lt: end };
}

function daysUntil(date, now) {
  return Math.round((startOfIstDay(date).getTime() - startOfIstDay(now).getTime()) / 86400000);
}

async function runScheduledReminders(tenantId, now = new Date()) {
  const [tenant, config] = await Promise.all([
    prisma.tenant.findUnique({ where: { id: tenantId }, select: { id: true, name: true, vertical: true } }),
    getAutomationConfig(tenantId),
  ]);
  if (tenant?.vertical !== "wellness") return { sent: 0, skipped: "non_wellness_tenant" };
  let sent = 0;

  if (config.serviceReminder.enabled) {
    const window = dateWindowForDaysAgo(now, config.serviceReminder.daysAfterService);
    const visits = await prisma.visit.findMany({
      where: { tenantId, status: "completed", visitDate: window, patient: { deletedAt: null } },
      include: { patient: { select: { id: true, name: true, phone: true, contactId: true } }, service: { select: { id: true, name: true } } },
      take: 500,
    });
    for (const visit of visits) {
      const result = await enqueueTemplateMessage({
        tenantId,
        patient: visit.patient,
        phone: visit.patient?.phone,
        templateId: config.serviceReminder.templateId,
        context: baseTemplateContext({ patient: visit.patient, visit, tenant }),
        dedupeKey: `service-reminder:visit:${visit.id}`,
      });
      if (result.queued) sent += 1;
    }
  }

  if (config.productReminder.enabled) {
    const window = dateWindowForDaysAgo(now, config.productReminder.daysAfterPurchase);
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
        lineItems: { where: { tenantId, lineType: "PRODUCT" }, select: { id: true, name: true, quantity: true } },
      },
      take: 500,
    });
    for (const sale of sales) {
      const products = sale.lineItems || [];
      if (!products.length) continue;
      const result = await enqueueTemplateMessage({
        tenantId,
        patient: sale.patient,
        phone: sale.patient?.phone,
        templateId: config.productReminder.templateId,
        context: baseTemplateContext({
          patient: sale.patient,
          tenant,
          product: { name: products.map((item) => item.name).join(", "), quantity: products.reduce((total, item) => total + Number(item.quantity || 0), 0) },
        }),
        dedupeKey: `product-reminder:sale:${sale.id}`,
      });
      if (result.queued) sent += 1;
    }
  }

  if (config.packageExpiry.enabled) {
    const plans = await prisma.treatmentPlan.findMany({
      where: { tenantId, status: { in: ["active", "paused"] }, servicePackageId: { not: null }, nextDueAt: { not: null } },
      include: {
        patient: { select: { id: true, name: true, phone: true, contactId: true, deletedAt: true } },
        servicePackage: { select: { id: true, name: true, validityDays: true } },
      },
      take: 1000,
    });
    for (const plan of plans) {
      const validityDays = Number(plan.servicePackage?.validityDays);
      if (!Number.isInteger(validityDays) || validityDays < 1) continue;
      const expiresAt = startOfIstDay(plan.startedAt);
      expiresAt.setUTCDate(expiresAt.getUTCDate() + validityDays);
      const remaining = daysUntil(expiresAt, now);
      if (remaining < 0 || remaining > config.packageExpiry.daysBeforeExpiry || plan.patient?.deletedAt) continue;
      const result = await enqueueTemplateMessage({
        tenantId,
        patient: plan.patient,
        phone: plan.patient?.phone,
        templateId: config.packageExpiry.templateId,
        context: baseTemplateContext({ patient: plan.patient, tenant, packagePlan: plan, daysUntilExpiry: remaining }),
        dedupeKey: `package-expiry:plan:${plan.id}`,
      });
      if (result.queued) sent += 1;
    }
  }

  if (config.membershipExpiry.enabled) {
    const expiryWindow = {
      gte: dateWindowForDaysAgo(now, 0).gte,
      lt: dateWindowForDaysAgo(now, -config.membershipExpiry.daysBeforeExpiry).lt,
    };
    const memberships = await prisma.membership.findMany({
      where: { tenantId, status: "active", endDate: expiryWindow },
      include: {
        patient: { select: { id: true, name: true, phone: true, contactId: true, deletedAt: true } },
        plan: { select: { id: true, name: true } },
      },
      take: 1000,
    });
    for (const membership of memberships) {
      const remaining = daysUntil(membership.endDate, now);
      if (remaining < 0 || remaining > config.membershipExpiry.daysBeforeExpiry || membership.patient?.deletedAt) continue;
      const result = await enqueueTemplateMessage({
        tenantId,
        patient: membership.patient,
        phone: membership.patient?.phone,
        templateId: config.membershipExpiry.templateId,
        context: baseTemplateContext({ patient: membership.patient, tenant, membership, daysUntilExpiry: remaining }),
        dedupeKey: `membership-expiry:membership:${membership.id}`,
      });
      if (result.queued) sent += 1;
    }
  }

  return { sent };
}

async function runScheduledRemindersForAllTenants() {
  const tenants = await prisma.tenant.findMany({
    where: { vertical: "wellness", isActive: true },
    select: { id: true },
  });
  const results = [];
  for (const tenant of tenants) {
    try {
      results.push({ tenantId: tenant.id, ...(await runScheduledReminders(tenant.id)) });
    } catch (error) {
      console.error(`[wellnessWhatsAppAutomation] tenant ${tenant.id} reminder run failed:`, error.message);
      results.push({ tenantId: tenant.id, error: error.message });
    }
  }
  return results;
}

module.exports = {
  CONFIG_KEY,
  CONFIG_CATEGORY,
  DEFAULT_CONFIG,
  cloneDefaultConfig,
  readStoredConfig,
  validateAndNormalizeConfig,
  findOwnerPhoneConflict,
  templateParameters,
  renderTemplateBody,
  dateWindowForDaysAgo,
  daysUntil,
  getAutomationConfig,
  processEvent,
  runScheduledReminders,
  runScheduledRemindersForAllTenants,
  enqueueTemplateMessage,
};
