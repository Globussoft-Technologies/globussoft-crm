"use strict";

const prisma = require("./prisma");
const { sanitizeHtmlBody } = require("./sanitizeJson");
const { sendEmail } = require("./emailSender");
function renderTravelEmailHtml({ body }) {
  // The template owns its full layout. Sanitize after merge-field substitution
  // so recipient values cannot introduce executable markup or unsafe links.
  return sanitizeHtmlBody(String(body || ""));
}

const REMOVED_EVENT_KEYS = new Set([
  "site_visit.scheduled", "trip.confirmed", "booking.confirmed", "trip.reminder", "trip.upcoming_reminder", "payment.reminder",
]);

const ESSENTIAL_EVENTS = Object.freeze([
  ["meeting.confirmed", "Meeting confirmed", "Your Conversation with TMC is Confirmed", "Hi {{name}},<br><br>Thank you for scheduling a conversation with The Modern Classroom.<br><br>Your conversation is confirmed.<br><br>Date: {{date}}<br>Time: {{time}}<br>Format: {{duration}}-minute Zoom conversation<br><br><a href=\"{{meeting_url}}\">Join Meeting</a>"],
  ["lead.created.welcome", "New lead created — welcome email", "Welcome to {{tenant.name}}", "Hello {{contact.first_name}},<br><br>Thank you for your interest. Our travel team will be in touch shortly.<br><br>Regards,<br>{{sender.name}}"],
  ["site_visit.scheduled", "Site visit scheduled", "Your site visit is scheduled for {{trip.destination}}", "Hello {{recipient.name}},<br><br>Your site visit has been scheduled.<br><br>Date and time: {{site_visit.date_time}}<br>Meeting point: {{site_visit.location}}<br>Coordinator: {{sender.name}}<br>Contact: {{sender.email}}<br><br>Please contact us at {{tenant.email}} if you need to change the appointment.<br><br>Regards,<br>{{sender.name}}<br>{{tenant.name}}"],
  ["account.created", "Travel account created", "Your {{tenant.name}} travel account is ready", "Hello {{recipient.name}},<br><br>Your travel account has been created successfully.<br><br>Sign in here: {{account.signInLink}}<br><br>For your security, we will never ask for your password by email. Contact {{tenant.email}} if you did not request this account.<br><br>Regards,<br>{{tenant.name}}<br>{{tenant.email}}"],
  ["diagnostic.completed", "Diagnostic report ready", "Your travel learning diagnostic report is ready", "Hello {{recipient.name}},<br><br>Thank you for completing the travel diagnostic for {{student.name}}.<br><br><a href=\"{{diagnostic.reportUrl}}\">View your diagnostic report</a><br><br>Contact {{tenant.email}} with questions.<br><br>Regards,<br>{{sender.name}}<br>{{tenant.name}}"],
  ["catalogue.request_submitted", "Catalogue request received", "Your {{catalogue.name}} catalogue is attached", "Hello {{recipient.name}},<br><br>Thank you for selecting the <strong>{{catalogue.name}}</strong> catalogue.<br><br>We have attached the catalogue you requested. Contact {{tenant.email}} with questions.<br><br>Regards,<br>{{sender.name}}<br>{{tenant.name}}"],
  ["trip.confirmed", "Trip confirmed", "Your trip to {{trip.destination}} is confirmed", "Hello {{recipient.name}},<br><br>Your trip to <strong>{{trip.destination}}</strong> is confirmed.<br><br>Trip: {{trip.name}}<br>Start date: {{trip.startDate}}<br>End date: {{trip.endDate}}<br>Trip reference: {{trip.code}}<br><br>Review your trip here: {{account.signInLink}}.<br><br>Regards,<br>{{sender.name}}<br>{{tenant.name}}"],
  ["booking.confirmed", "Booking confirmed", "Booking confirmation for {{trip.destination}} — {{trip.code}}", "Hello {{recipient.name}},<br><br>Your booking for <strong>{{trip.destination}}</strong> has been confirmed.<br><br>Booking reference: {{booking.reference}}<br>Trip: {{trip.name}}<br>Travel dates: {{trip.startDate}} to {{trip.endDate}}<br>Booking status: {{booking.status}}<br><br>Review your booking here: {{account.signInLink}}.<br><br>Regards,<br>{{sender.name}}<br>{{tenant.name}}"],
  ["payment.received", "Payment received", "Payment received for {{trip.name}}", "Hello {{recipient.name}},<br><br>We have received your payment for <strong>{{trip.name}}</strong>. Thank you.<br><br><strong>Payment details</strong><br>Amount: {{payment.amount}}<br>Installment: {{payment.installment}}<br>Payment method: {{payment.method}}<br>Payment date: {{payment.date}}<br>Payment reference: {{payment.reference}}<br><br>Contact {{tenant.email}} if this information is incorrect.<br><br>Thank you,<br>{{tenant.name}}"],
  ["payment.due_reminder", "Upcoming payment reminder", "Payment reminder for {{trip.name}}", "Hello {{recipient.name}},<br><br>A payment of <strong>{{payment.amount}}</strong> for {{trip.name}} is due on <strong>{{payment.dueDate}}</strong>.<br><br>Pay securely here: {{payment.link}}.<br><br>For help, contact {{tenant.email}}.<br><br>Regards,<br>{{tenant.name}}"],
  ["trip.reminder", "Upcoming trip reminder", "Your trip to {{trip.destination}} is coming up", "Hello {{recipient.name}},<br><br>Your trip to <strong>{{trip.destination}}</strong> is coming up.<br><br>Trip dates: {{trip.startDate}} to {{trip.endDate}}<br>Trip reference: {{trip.code}}<br><br>Review your itinerary here: {{account.signInLink}}.<br><br>Regards,<br>{{tenant.name}}"],
  ["trip.cancelled", "Trip cancellation notice", "Update regarding your trip to {{trip.destination}}", "Hello {{recipient.name}},<br><br>Your trip to <strong>{{trip.destination}}</strong>, scheduled for {{trip.startDate}}, has been cancelled.<br><br>Trip reference: {{trip.code}}<br>Reason: {{trip.cancellationReason}}<br><br>Contact {{tenant.email}} with questions.<br><br>Regards,<br>{{sender.name}}<br>{{tenant.name}}"],
  ["refund.processed", "Refund processed", "Refund processed for {{trip.name}}", "Hello {{recipient.name}},<br><br>A refund of <strong>{{refund.amount}}</strong> for {{trip.name}} has been processed.<br><br>Refund reference: {{refund.reference}}<br>Processed on: {{refund.date}}<br>Refund method: {{refund.method}}<br><br>Contact {{tenant.email}} with questions.<br><br>Regards,<br>{{tenant.name}}"],
  ["account.deleted", "Account deletion confirmed", "Your {{tenant.name}} travel account has been deleted", "Hello {{recipient.name}},<br><br>This confirms that your travel account has been deleted as requested.<br><br>You are no longer an active user.<br><br>If you did not request this, contact {{tenant.email}} immediately.<br><br>Regards,<br>{{tenant.name}}"],
].filter(([eventKey]) => !REMOVED_EVENT_KEYS.has(eventKey)));

const OPTIONAL_EVENTS = Object.freeze([
  ["registration.started", "Registration started but not completed", "Complete your registration for {{trip.name}}", "Hello {{recipient.name}},<br><br>You started registering for <strong>{{trip.name}}</strong>, but the registration is not complete yet.<br><br><a href=\"{{account.setupLink}}\">Continue your registration: {{account.setupLink}}</a><br><br>If you need help, contact {{tenant.email}}.<br><br>Regards,<br>{{sender.name}}<br>{{tenant.name}}"],
  ["trip.completed", "Trip completed — review request", "How was your trip to {{trip.destination}}?", "Hello {{recipient.name}},<br><br>We hope you enjoyed your trip to <strong>{{trip.destination}}</strong>.<br><br>We would appreciate your feedback. <a href=\"{{review.url}}\">Share your review: {{review.url}}</a><br><br>Thank you for travelling with us.<br><br>Regards,<br>{{sender.name}}<br>{{tenant.name}}"],
  ["payment.failed", "Payment failed or overdue", "Payment overdue for invoice {{event.invoiceNum}}", "Hello {{recipient.name}},<br><br>Your payment of <strong>{{payment.amount}}</strong> for invoice {{event.invoiceNum}} was due on {{payment.dueDate}} and is now overdue.<br><br>Please contact {{tenant.email}} to complete the payment or ask for assistance.<br><br>Regards,<br>{{sender.name}}<br>{{tenant.name}}"],
].filter(([eventKey]) => !REMOVED_EVENT_KEYS.has(eventKey)));

function legacyDefaultTemplateHtml(content) {
  // Exact body saved by the first HTML-native release; used only for a safe,
  // one-time comparison before migrating untouched built-in templates.
  return `<html><body style="margin:0;padding:32px 12px;background-color:#f3f6f8;color:#24313a;font-family:Arial,Helvetica,sans-serif;"><table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:600px;margin:0 auto;background-color:#ffffff;border:1px solid #d9e0e5;border-radius:12px;"><tr><td style="padding:28px 32px;text-align:center;border-bottom:1px solid #e7ecef;font-size:22px;font-weight:bold;">{{tenant.name}}</td></tr><tr><td style="padding:32px;font-size:16px;line-height:1.7;">${content}</td></tr><tr><td style="padding:20px 32px;background-color:#f8fafb;border-top:1px solid #e7ecef;text-align:center;color:#6b7780;font-size:12px;line-height:1.5;">You received this email from {{tenant.name}}.<br>Sent from {{sender.email}}</td></tr></table></body></html>`;
}

function defaultTemplateHtml(content) {
  // The entire reference design lives in editable template HTML. Rendering
  // only substitutes merge fields and sanitizes the resulting document.
  return `<html><body style="margin:0;padding:32px 12px;background-color:#f3f6f8;color:#24313a;font-family:Arial,Helvetica,sans-serif;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:600px;margin:0 auto;background-color:#ffffff;border:1px solid #d9e0e5;border-radius:12px;">
<tr><td style="padding:28px 32px;text-align:center;border-bottom:1px solid #e7ecef;"><img src="{{branding.logoUrl}}" alt="{{tenant.name}}" width="180" style="display:block;max-width:180px;max-height:54px;width:auto;height:auto;margin:0 auto;"></td></tr>
<tr><td data-editor-message="true" style="padding:32px;color:#24313a;font-size:16px;line-height:1.7;">${content}</td></tr>
<tr><td style="padding:20px 32px;background-color:#f8fafb;border-top:1px solid #e7ecef;text-align:center;color:#6b7780;font-size:12px;line-height:1.5;">You received this email from {{tenant.name}}.<br>Sent from <a href="mailto:{{sender.email}}" style="color:#0f766e;text-decoration:none;">{{sender.email}}</a></td></tr>
</table></body></html>`;
}

function normalizeTravelTemplateBody(body) {
  const source = String(body || "");
  if (/<html\b/i.test(source)) return source;
  // Custom templates may be complete fragments (for example a branded
  // `<div>` or `<table>`). Keep those layouts intact; only plain text and the
  // legacy line-break-only defaults need the editable starter shell.
  if (/<(?:div|p|table|section|article|header|main|footer|h[1-6]|ul|ol)\b/i.test(source)) return source;
  return defaultTemplateHtml(source);
}

const DEFAULT_EVENTS = Object.freeze([...ESSENTIAL_EVENTS, ...OPTIONAL_EVENTS]
  .map(([eventKey, name, subject, body]) => [eventKey, name, subject, defaultTemplateHtml(body)]));
const EVENT_LABELS = new Map(DEFAULT_EVENTS.map((x) => [x[0], x[1]]));

async function ensureDefaultTemplates(tenantId) {
  // Include archived defaults in this lookup. Deleting a built-in template is
  // intentionally a soft delete (archive), so treating archived rows as
  // missing here would recreate them on the next templates-list request.
  const existing = await prisma.travelEmailTemplate.findMany({ where: { tenantId }, select: { eventKey: true, body: true, isDefault: true, isArchived: true } });
  const present = new Set(existing.filter((row) => row.isDefault && !row.isArchived).map((row) => row.eventKey));
  const archivedDefaults = new Set(existing.filter((row) => row.isDefault && row.isArchived).map((row) => row.eventKey));
  const missing = DEFAULT_EVENTS.filter(([eventKey]) => !present.has(eventKey) && !archivedDefaults.has(eventKey));
  const currentKeys = DEFAULT_EVENTS.map(([eventKey]) => eventKey);
  await prisma.travelEmailTemplate.updateMany({ where: { tenantId, isDefault: true, eventKey: { notIn: currentKeys } }, data: { isDefault: false, isActive: false } });
  if (missing.length) {
    await prisma.travelEmailTemplate.createMany({
      data: missing.map(([eventKey, name, subject, body]) => ({ tenantId, eventKey, name, subject, body, isDefault: true, isActive: false, subBrand: null })),
    });
  }
  // Match only known untouched bodies. Customized defaults and templates that
  // intentionally removed the header/footer are never rebuilt.
  for (const [eventKey, , , rawBody] of [...ESSENTIAL_EVENTS, ...OPTIONAL_EVENTS]) {
    const legacyBodies = [rawBody, legacyDefaultTemplateHtml(rawBody)];
    if (!existing.some(row => row.eventKey === eventKey && legacyBodies.includes(row.body))) continue;
    await prisma.travelEmailTemplate.updateMany({
      // Legacy starter bodies can exist on rows created before the default
      // flag was introduced. Match the body itself so those templates receive
      // the same HTML shell as newly provisioned templates.
      where: { tenantId, eventKey, isArchived: false, body: { in: legacyBodies } },
      data: { body: defaultTemplateHtml(rawBody) },
    });
  }
  const previousRegistrationApprovedBody = "Hello {{recipient.name}},<br><br>Your registration has been approved. We will share the next travel steps with you shortly.";
  const previousRegistrationApprovedBodies = [previousRegistrationApprovedBody, legacyDefaultTemplateHtml(previousRegistrationApprovedBody)];
  const updatedRegistrationApproved = ESSENTIAL_EVENTS.find(([eventKey]) => eventKey === "registration.approved");
  const updatedRegistrationApprovedBody = updatedRegistrationApproved?.[3];
  if (updatedRegistrationApprovedBody && existing.some((row) => row.eventKey === "registration.approved" && previousRegistrationApprovedBodies.includes(row.body))) {
    await prisma.travelEmailTemplate.updateMany({
      where: { tenantId, eventKey: "registration.approved", isDefault: true, isArchived: false, body: { in: previousRegistrationApprovedBodies } },
      data: { body: defaultTemplateHtml(updatedRegistrationApprovedBody) },
    });
  }
  const accountDeletedBody = ESSENTIAL_EVENTS.find(([eventKey]) => eventKey === "account.deleted")?.[3];
  const previousAccountDeletedBody = "Hello {{recipient.name}},<br><br>This confirms that your travel account has been deleted as requested.<br><br>Deletion reason: {{account.deletionReason}}<br><br>If you did not request this, contact {{tenant.email}} immediately.<br><br>Regards,<br>{{tenant.name}}";
  const previousAccountDeletedBodies = [previousAccountDeletedBody, legacyDefaultTemplateHtml(previousAccountDeletedBody)];
  if (accountDeletedBody && existing.some(row => row.eventKey === "account.deleted" && previousAccountDeletedBodies.includes(row.body))) {
    await prisma.travelEmailTemplate.updateMany({
      where: { tenantId, eventKey: "account.deleted", isDefault: true, isArchived: false, body: { in: previousAccountDeletedBodies } },
      data: { body: defaultTemplateHtml(accountDeletedBody) },
    });
  }
  const paymentReceivedBody = ESSENTIAL_EVENTS.find(([eventKey]) => eventKey === "payment.received")?.[3];
  const previousPaymentReceivedBodies = [
    "Hello {{recipient.name}},<br><br>We have received your payment of <strong>{{payment.amount}}</strong> for {{trip.name}}.<br><br>Payment date: {{payment.date}}<br>Payment reference: {{payment.reference}}<br>Remaining balance: {{payment.balance}}<br><br>Contact {{tenant.email}} if this information is incorrect.<br><br>Thank you,<br>{{tenant.name}}",
    "Hello {{recipient.name}},<br><br>We have received your payment for {{trip.destination}}. Thank you.",
    "Hello {{recipient.name}},We have received your payment for {{trip.destination}}. Thank you.",
  ];
  previousPaymentReceivedBodies.push(...previousPaymentReceivedBodies.map(legacyDefaultTemplateHtml));
  if (paymentReceivedBody && existing.some((row) => row.eventKey === "payment.received" && previousPaymentReceivedBodies.includes(row.body))) {
    await prisma.travelEmailTemplate.updateMany({
      where: { tenantId, eventKey: "payment.received", isDefault: true, isArchived: false, body: { in: previousPaymentReceivedBodies } },
      data: { body: defaultTemplateHtml(paymentReceivedBody) },
    });
  }
  const registrationStartedBody = OPTIONAL_EVENTS.find(([eventKey]) => eventKey === "registration.started")?.[3];
  const previousRegistrationStartedBody = "Hello {{recipient.name}},<br><br>You started registering for <strong>{{trip.name}}</strong>, but the registration is not complete yet.<br><br><a href=\"{{account.setupLink}}\">Continue your registration</a><br><br>If you need help, contact {{tenant.email}}.<br><br>Regards,<br>{{sender.name}}<br>{{tenant.name}}";
  const previousRegistrationStartedBodies = [previousRegistrationStartedBody, legacyDefaultTemplateHtml(previousRegistrationStartedBody)];
  if (registrationStartedBody && existing.some((row) => row.eventKey === "registration.started" && previousRegistrationStartedBodies.includes(row.body))) {
    await prisma.travelEmailTemplate.updateMany({
      where: { tenantId, eventKey: "registration.started", isDefault: true, isArchived: false, body: { in: previousRegistrationStartedBodies } },
      data: { body: defaultTemplateHtml(registrationStartedBody) },
    });
  }
  const tripCompletedBody = OPTIONAL_EVENTS.find(([eventKey]) => eventKey === "trip.completed")?.[3];
  const previousTripCompletedBody = "Hello {{recipient.name}},<br><br>We hope you enjoyed your trip to <strong>{{trip.destination}}</strong>.<br><br>We would appreciate your feedback. <a href=\"{{review.url}}\">Share your review</a><br><br>Thank you for travelling with us.<br><br>Regards,<br>{{sender.name}}<br>{{tenant.name}}";
  const previousTripCompletedBodies = [previousTripCompletedBody, legacyDefaultTemplateHtml(previousTripCompletedBody)];
  if (tripCompletedBody && existing.some((row) => row.eventKey === "trip.completed" && previousTripCompletedBodies.includes(row.body))) {
    await prisma.travelEmailTemplate.updateMany({
      where: { tenantId, eventKey: "trip.completed", isDefault: true, isArchived: false, body: { in: previousTripCompletedBodies } },
      data: { body: defaultTemplateHtml(tripCompletedBody) },
    });
  }
}

function getPath(value, path) {
  return path.split(".").reduce((current, key) => current == null ? "" : current[key], value);
}

function absoluteEmailLogoUrl(value) {
  const base = String(process.env.FRONTEND_URL || process.env.PUBLIC_BASE_URL || "http://localhost:5173").replace(/\/+$/, "");
  const candidate = String(value || "/globussoft-logo-pdf.png").trim().replace(/^\/uploads\//, "/api/uploads/");
  try {
    const url = new URL(/^https?:\/\//i.test(candidate) ? candidate : `${base}/${candidate.replace(/^\/+/, "")}`);
    if (url.origin === new URL(base).origin && url.pathname.startsWith("/uploads/")) url.pathname = `/api${url.pathname}`;
    return ["http:", "https:"].includes(url.protocol) ? url.toString() : `${base}/globussoft-logo-pdf.png`;
  } catch (_error) {
    return `${base}/globussoft-logo-pdf.png`;
  }
}

function renderText(value, context) {
  return String(value || "").replace(/{{\s*([^}]+?)\s*}}/g, (_match, key) => String(getPath(context, key.trim()) ?? ""));
}

function renderSampleText(value, context) {
  return String(value || "").replace(/{{\s*([^}]+?)\s*}}/g, (_match, key) => {
    const resolved = getPath(context, key.trim());
    return String(resolved === "" || resolved == null ? `Sample ${key.trim().split(".").pop()}` : resolved);
  });
}

async function renderTravelEmailPreview({ tenantId, template, subBrand }) {
  const context = await buildContext(tenantId, {
    subBrand,
    recipientEmail: "customer@example.com",
    recipientName: "Travel Customer",
    tripName: "European Discovery",
    destination: "Paris & Rome",
    catalogueName: "Sample Catalogue",
    signInLink: "https://example.com/portal",
    setupLink: "https://example.com/register",
    reviewUrl: "https://example.com/review",
    paymentLink: "https://example.com/pay",
  });
  if (template.eventKey === "meeting.confirmed") Object.assign(context, {
    name: "Travel Customer",
    institution: "Sample School",
    date: "Friday, 2 October 2026",
    time: "10:00 AM",
    timezone: "Asia/Kolkata",
    duration: "30",
    meeting_url: "https://zoom.us/j/123456789",
    meeting_button: "Join Meeting",
  });
  const normalizedBody = normalizeTravelTemplateBody(template.body);
  return {
    subject: renderSampleText(template.subject, context),
    body: renderTravelEmailHtml({ body: renderSampleText(normalizedBody, context) }),
    templateBody: renderTravelEmailHtml({ body: normalizedBody }),
    sampleLogoUrl: context.branding.logoUrl,
    eventKey: template.eventKey,
  };
}

function buildDiagnosticReportUrl({ id, subBrand, tenantSlug, reportSlugToken, reportPdfUrl }) {
  const base = String(process.env.FRONTEND_URL || process.env.PUBLIC_BASE_URL || "").replace(/\/+$/, "");
  if (reportPdfUrl) {
    if (/^https?:\/\//i.test(reportPdfUrl)) return reportPdfUrl;
    return `${base || "http://localhost:5173"}${reportPdfUrl.startsWith("/") ? "" : "/"}${reportPdfUrl}`;
  }
  if (String(subBrand || "").trim().toLowerCase() === "tmc" && tenantSlug && reportSlugToken) {
    const reportSlug = encodeURIComponent(`${id}-${reportSlugToken}`);
    return `${base || "http://localhost:5173"}/diagnostic-form/${encodeURIComponent(tenantSlug)}/tmc/report/${reportSlug}`;
  }
  return "";
}

function recipientForEvent(payload = {}, contact = null) {
  return String(payload.recipientEmail || payload.parentEmail || payload.customerEmail || contact?.email || "").trim().toLowerCase();
}

function firstValue(...values) {
  return values.find((value) => value !== undefined && value !== null && value !== "");
}

function mergeEventObject(payload, key, aliases = {}) {
  const alternateKey = key === "site_visit" ? "siteVisit" : null;
  const source = payload[key] && typeof payload[key] === "object"
    ? payload[key]
    : alternateKey && payload[alternateKey] && typeof payload[alternateKey] === "object"
      ? payload[alternateKey]
      : {};
  return { ...source, ...Object.fromEntries(
    Object.entries(aliases)
      .map(([field, values]) => [field, firstValue(source[field], ...values.map((alias) => getPath(payload, alias)))])
      .filter(([, value]) => value !== undefined && value !== null && value !== ""),
  ) };
}

async function buildContext(tenantId, payload = {}) {
  let contactId = Number(payload.contactId || payload.parentContactId || 0) || null;
  let paymentRecipientEmail = "";
  let paymentRecipientName = "";
  let paymentTripName = "";
  if (payload.paymentId && prisma.payment?.findFirst) {
    const paymentRecord = await prisma.payment.findFirst({
      where: { id: Number(payload.paymentId), tenantId },
      select: { contactId: true, metadata: true },
    }).catch(() => null);
    contactId = contactId || paymentRecord?.contactId || null;
    if (paymentRecord?.metadata) {
      try {
        const metadata = typeof paymentRecord.metadata === "string"
          ? JSON.parse(paymentRecord.metadata)
          : paymentRecord.metadata;
        const registration = metadata.registration && typeof metadata.registration === "object"
          ? metadata.registration
          : {};
        paymentRecipientEmail = registration.parentEmail || metadata.parentEmail || "";
        paymentRecipientName = registration.parentName || metadata.parentName || "";
        paymentTripName = metadata.tripName || metadata.pageTitle || metadata.destination || "";
      } catch (error) {
        console.warn("[TravelEmailAutomation] payment metadata could not be parsed:", error.message);
      }
    }
  }
  if (!contactId && payload.invoiceId && prisma.travelInvoice?.findFirst) {
    const invoice = await prisma.travelInvoice.findFirst({ where: { id: Number(payload.invoiceId), tenantId }, select: { contactId: true } }).catch(() => null);
    contactId = invoice?.contactId || null;
  }
  const [tenant, contact] = await Promise.all([
    prisma.tenant.findUnique({ where: { id: tenantId }, select: { name: true, slug: true, ownerEmail: true, logoUrl: true } }),
    contactId ? prisma.contact.findFirst({ where: { id: contactId, tenantId }, select: { id: true, name: true, email: true, subBrand: true } }) : null,
  ]);
  let brandLogoUrl = "";
  if (prisma.brandKit?.findFirst) {
    try {
      const subBrand = payload.subBrand || contact?.subBrand || null;
      const brand = subBrand
        ? await prisma.brandKit.findFirst({ where: { tenantId, subBrand, isActive: true }, select: { logoUrl: true } })
        : null;
      const fallback = brand?.logoUrl ? brand : await prisma.brandKit.findFirst({ where: { tenantId, subBrand: null, isActive: true }, select: { logoUrl: true } });
      brandLogoUrl = fallback?.logoUrl || "";
    } catch (error) {
      console.warn(`[TravelEmailAutomation] brand logo could not be resolved: ${error.message}`);
    }
  }
  const name = payload.recipientName || payload.parentName || payload.customerName || paymentRecipientName || contact?.name || "there";
  const firstName = String(name).trim().split(/\s+/)[0] || "there";
  const recipientEmail = recipientForEvent(
    { ...payload, recipientEmail: payload.recipientEmail || paymentRecipientEmail },
    contact,
  );
  const tenantContext = tenant ? { ...tenant, email: tenant.ownerEmail || "" } : {};
  const trip = mergeEventObject(payload, "trip", {
    name: ["tripName", "event.tripName"],
    code: ["tripCode", "event.tripCode"],
    tripCode: ["tripCode", "event.tripCode", "trip.code"],
    destination: ["tripDestination", "destination", "event.tripDestination"],
    startDate: ["tripStartDate", "startDate", "departDate", "event.tripStartDate"],
    endDate: ["tripEndDate", "endDate", "returnDate", "event.tripEndDate"],
    status: ["tripStatus", "status", "event.tripStatus"],
    cancellationReason: ["cancellationReason", "reason", "event.cancellationReason"],
  });
  trip.name = trip.name || paymentTripName || trip.destination || "your trip";
  const payment = mergeEventObject(payload, "payment", {
    amount: ["amount", "event.amount"],
    transactionAmount: ["transactionAmount", "paymentAmount", "event.transactionAmount"],
    link: ["paymentLink", "event.paymentLink"],
    checkoutLink: ["checkoutLink", "event.checkoutLink"],
    date: ["paymentDate", "paidAt", "event.paymentDate"],
    reference: ["paymentReference", "event.paymentReference"],
    balance: ["paymentBalance", "remainingBalance", "event.paymentBalance"],
    dueDate: ["paymentDueDate", "dueDate", "event.paymentDueDate"],
  });
  const student = mergeEventObject(payload, "student", {
    name: ["studentName", "event.studentName"],
    school: ["studentSchool", "school", "event.studentSchool"],
    class: ["studentClass", "event.studentClass"],
  });
  const booking = mergeEventObject(payload, "booking", {
    reference: ["bookingReference", "event.bookingReference"],
    status: ["bookingStatus", "event.bookingStatus"],
    tripCode: ["bookingTripCode", "tripCode", "event.bookingTripCode"],
  });
  const catalogue = mergeEventObject(payload, "catalogue", {
    name: ["catalogueName", "event.catalogueName"],
  });
  const refund = mergeEventObject(payload, "refund", {
    amount: ["refundAmount", "amount", "event.refundAmount", "event.amount"],
    reference: ["refundReference", "refundId", "event.refundReference", "event.refundId"],
    date: ["refundDate", "processedAt", "event.refundDate"],
    method: ["refundMethod", "method", "event.refundMethod"],
  });
  const siteVisit = mergeEventObject(payload, "site_visit", {
    date_time: ["siteVisitDateTime", "siteVisitAt", "event.siteVisitDateTime"],
    location: ["siteVisitLocation", "event.siteVisitLocation"],
  });
  return {
    tenant: tenantContext, contact: { ...(contact || {}), first_name: firstName }, recipient: { name, email: recipientEmail },
    branding: { logoUrl: absoluteEmailLogoUrl(brandLogoUrl || tenant?.logoUrl) },
    first_name: firstName,
    diagnostic_link: payload.diagnostic?.reportUrl || payload.reportUrl || "",
    sender: { name: payload.senderName || tenant?.name || "Travel Team", email: payload.senderEmail || tenant?.ownerEmail || "" },
    trip: { destination: "your trip", ...trip },
    account: {
      setupLink: payload.setupLink || payload.registrationLink || "",
      signInLink: payload.signInLink || payload.portalLink || "",
    },
    event: payload,
    diagnostic: {
      ...(payload.diagnostic || {}),
      reportUrl: payload.diagnostic?.reportUrl || payload.reportUrl || "",
      classificationLabel: payload.diagnostic?.classificationLabel || payload.classificationLabel || "",
      recommendedTier: payload.diagnostic?.recommendedTier || payload.recommendedTier || "",
      score: payload.diagnostic?.score ?? payload.score ?? "",
    },
    student,
    review: payload.review || { url: payload.reviewUrl || "", destination: payload.destination || "" },
    site_visit: { ...siteVisit },
    catalogue,
    booking,
    payment,
    refund,
  };
}

async function processTravelEmailEvent(eventKey, payload = {}, tenantId) {
  if (REMOVED_EVENT_KEYS.has(eventKey)) return { ignored: true, reason: "event_removed" };
  const tenant = await prisma.tenant.findUnique({ where: { id: tenantId }, select: { vertical: true } });
  if (tenant?.vertical !== "travel") return { ignored: true, reason: "not_travel" };
  if (!EVENT_LABELS.has(eventKey)) return { ignored: true, reason: "unsupported_event" };
  await ensureDefaultTemplates(tenantId);
  const context = await buildContext(tenantId, payload);
  const recipientEmail = context.recipient.email;
  if (!recipientEmail) return { ignored: true, reason: "missing_recipient" };
  const requestedBrand = payload.subBrand || context.contact?.subBrand || null;
  const templates = await prisma.travelEmailTemplate.findMany({
    where: { tenantId, eventKey, isActive: true, isArchived: false, OR: [{ subBrand: requestedBrand }, { subBrand: null }] },
    orderBy: [{ subBrand: "desc" }, { updatedAt: "desc" }],
    take: 1,
  });
  const template = templates[0];
  if (!template) return { ignored: true, reason: "no_template" };
  const subject = renderText(template.subject, context);
  context.event.subject = subject;
  const html = renderText(normalizeTravelTemplateBody(template.body), context);
  const renderedHtml = renderTravelEmailHtml({ body: html });
  context.event.customerMessage = html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
  const result = await sendEmail({ tenantId, to: recipientEmail, subject, html: renderedHtml, text: renderedHtml.replace(/<[^>]+>/g, " ") });
  const deliveryData = {
    tenantId, templateId: template.id, contactId: context.contact?.id || null, eventKey, recipientEmail, subject, bodyHtml: renderedHtml,
    status: result.sent ? "SENT" : "FAILED", provider: "sendgrid", errorMessage: result.sent ? null : result.reason, sentAt: result.sent ? new Date() : null,
  };
  if (payload.resendLogId) {
    await prisma.travelEmailDeliveryLog.update({ where: { id: payload.resendLogId }, data: { ...deliveryData, status: result.sent ? "RESENT" : "FAILED" } });
  } else {
    await prisma.travelEmailDeliveryLog.create({ data: deliveryData });
  }
  return { sent: result.sent, templateId: template.id, recipientEmail, message: result.message || (result.sent ? "Email sent successfully." : "Email provider rejected the message."), code: result.code || result.reason };
}

async function resendTravelEmailDelivery(logId, tenantId) {
  const log = await prisma.travelEmailDeliveryLog.findFirst({
    where: { id: logId, tenantId },
  });
  if (!log) return { ignored: true, reason: "not_found" };
  if (!log.recipientEmail || !log.bodyHtml) return { ignored: true, reason: "missing_message" };

  // Rebuild diagnostic links so a resend cannot preserve an older readiness URL.
  if (log.eventKey === "diagnostic.completed" && log.contactId) {
    const diagnostic = await prisma.travelDiagnostic.findFirst({
      where: {
        tenantId,
        contactId: log.contactId,
        OR: [{ reportPdfUrl: { not: null } }, { reportSlugToken: { not: null } }],
      },
      orderBy: { createdAt: "desc" },
      select: { id: true, contactId: true, subBrand: true, reportSlugToken: true, reportPdfUrl: true },
    });
    if (diagnostic) {
      const tenant = await prisma.tenant.findUnique({
        where: { id: tenantId },
        select: { slug: true },
      });
      const reportUrl = buildDiagnosticReportUrl({ ...diagnostic, tenantSlug: tenant?.slug });
      if (!reportUrl) return { ignored: true, reason: "report_unavailable" };
      const resent = await processTravelEmailEvent("diagnostic.completed", {
        diagnosticId: diagnostic.id,
        contactId: diagnostic.contactId,
        recipientEmail: log.recipientEmail,
        recipientName: log.recipientEmail,
        student: { name: log.recipientEmail },
        reportUrl,
        diagnostic: { reportUrl },
        resendLogId: log.id,
      }, tenantId);
      return resent;
    }
  }

  const result = await sendEmail({
    tenantId,
    to: log.recipientEmail,
    subject: log.subject,
    html: log.bodyHtml,
    text: log.bodyHtml.replace(/<[^>]+>/g, " "),
  });
  await prisma.travelEmailDeliveryLog.update({
    where: { id: log.id },
    data: { status: result.sent ? "RESENT" : "FAILED", errorMessage: result.sent ? null : result.reason, sentAt: result.sent ? new Date() : null },
  });
  return { sent: result.sent, recipientEmail: log.recipientEmail, message: result.message || (result.sent ? "Email sent successfully." : "Email provider rejected the message."), code: result.code || result.reason };
}

async function tickTravelEmailAutomation() {
  if (process.env.NODE_ENV !== "test") await sendRecentDiagnosticEmails();
  const rows = await prisma.travelEmailEnrollment.findMany({
    where: { status: "ACTIVE", nextRun: { lte: new Date() }, tenant: { vertical: "travel" } },
    include: { tenant: { select: { vertical: true } }, sequence: { include: { steps: { orderBy: { position: "asc" }, include: { template: true } } } } },
    take: 100,
  });
  for (const enrollment of rows) {
    const step = enrollment.sequence.steps[enrollment.currentStep];
    if (!step) {
      await prisma.travelEmailEnrollment.update({ where: { id: enrollment.id }, data: { status: "COMPLETED", nextRun: null } });
      continue;
    }
    const eventPayload = JSON.parse(enrollment.eventPayloadJson || "{}");
    const context = await buildContext(enrollment.tenantId, eventPayload);
    let template = step.template;
    if (!template?.isActive || template.isArchived) {
      await prisma.travelEmailEnrollment.update({ where: { id: enrollment.id }, data: { status: "COMPLETED", nextRun: null } });
      continue;
    }
    const eventSubBrand = eventPayload.subBrand || context.contact?.subBrand || null;
    if (eventSubBrand && !template.subBrand) {
      template = await prisma.travelEmailTemplate.findFirst({ where: { tenantId: enrollment.tenantId, eventKey: template.eventKey, subBrand: eventSubBrand, isActive: true, isArchived: false } }) || template;
    }
    const subject = renderText(template.subject, context);
    const html = renderText(template.body, context);
    const renderedHtml = renderTravelEmailHtml({ body: html });
    const result = await sendEmail({ tenantId: enrollment.tenantId, to: enrollment.recipientEmail, subject, html: renderedHtml, text: renderedHtml.replace(/<[^>]+>/g, " ") });
    await prisma.travelEmailDeliveryLog.create({ data: {
      tenantId: enrollment.tenantId, sequenceId: enrollment.sequenceId, enrollmentId: enrollment.id, stepId: step.id, templateId: template.id,
      contactId: enrollment.contactId, eventKey: enrollment.eventKey, recipientEmail: enrollment.recipientEmail, subject, bodyHtml: renderedHtml,
      status: result.sent ? "SENT" : "FAILED", provider: "sendgrid", errorMessage: result.sent ? null : result.reason, sentAt: result.sent ? new Date() : null,
    } });
    const next = enrollment.currentStep + 1;
    const nextStep = enrollment.sequence.steps[next];
    await prisma.travelEmailEnrollment.update({ where: { id: enrollment.id }, data: nextStep && result.sent ? { currentStep: next, nextRun: new Date(Date.now() + Math.max(0, Number(nextStep.delayMinutes || 0)) * 60 * 1000) } : { status: result.sent ? "COMPLETED" : "FAILED", nextRun: null } });
  }
  return { processed: rows.length };
}

async function sendRecentDiagnosticEmails() {
  const since = new Date(Date.now() - 15 * 60 * 1000);
  const diagnostics = await prisma.travelDiagnostic.findMany({
    where: { createdAt: { gte: since } },
    select: { id: true, tenantId: true, contactId: true, subBrand: true, createdAt: true, reportSlugToken: true, reportPdfUrl: true },
    orderBy: { createdAt: "asc" },
  });
  for (const diagnostic of diagnostics) {
    if (!diagnostic.contactId) continue;
    const alreadyDelivered = await prisma.travelEmailDeliveryLog.findFirst({
      where: { tenantId: diagnostic.tenantId, contactId: diagnostic.contactId, eventKey: "diagnostic.completed", createdAt: { gte: diagnostic.createdAt } },
      select: { id: true },
    });
    if (alreadyDelivered) continue;
    const contact = await prisma.contact.findFirst({ where: { id: diagnostic.contactId, tenantId: diagnostic.tenantId }, select: { id: true, name: true, email: true } });
    if (!contact?.email) continue;
    const tenant = await prisma.tenant.findUnique({
      where: { id: diagnostic.tenantId },
      select: { slug: true },
    });
    const reportUrl = buildDiagnosticReportUrl({ ...diagnostic, tenantSlug: tenant?.slug });
    if (!reportUrl) continue;
    await processTravelEmailEvent("diagnostic.completed", {
      diagnosticId: diagnostic.id,
      contactId: contact.id,
      recipientEmail: contact.email,
      recipientName: contact.name,
      subBrand: diagnostic.subBrand,
      student: { name: contact.name },
      reportUrl,
      diagnostic: { reportUrl },
    }, diagnostic.tenantId);
  }
}

module.exports = { ESSENTIAL_EVENTS, OPTIONAL_EVENTS, EVENT_LABELS, REMOVED_EVENT_KEYS, defaultTemplateHtml, normalizeTravelTemplateBody, ensureDefaultTemplates, renderText, renderTravelEmailHtml, renderTravelEmailPreview, buildDiagnosticReportUrl, processTravelEmailEvent, resendTravelEmailDelivery, tickTravelEmailAutomation, sendRecentDiagnosticEmails, buildContext };
