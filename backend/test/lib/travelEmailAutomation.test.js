/**
 * Covers travelEmailAutomation context rendering and event dispatch, including
 * paymentId-to-registration metadata fallback so first-payment receipts reach
 * a landing-page payer before a Contact is linked. Prisma and email delivery
 * are mocked; the payment lookup reproduces the hosted-checkout payload shape.
 */
import { afterAll, describe, expect, test, vi } from "vitest";
import { createRequire } from "node:module";
const requireCJS = createRequire(import.meta.url);

const mockedSendEmail = vi.hoisted(() => vi.fn().mockResolvedValue({ sent: true }));
vi.mock("../../lib/emailSender", () => ({
  sendEmail: mockedSendEmail,
  default: { sendEmail: mockedSendEmail },
}));

vi.mock("../../lib/prisma", () => ({
  tenant: { findUnique: vi.fn() },
  tenantSetting: { findUnique: vi.fn() },
  brandKit: { findFirst: vi.fn() },
  contact: { findFirst: vi.fn() },
  payment: { findFirst: vi.fn() },
  travelDiagnostic: { findMany: vi.fn(), findFirst: vi.fn() },
  travelEmailTemplate: { findMany: vi.fn(), createMany: vi.fn(), updateMany: vi.fn() },
  travelEmailSequence: { findMany: vi.fn() },
  travelEmailEnrollment: { create: vi.fn(), findMany: vi.fn() },
  travelEmailDeliveryLog: { create: vi.fn(), findFirst: vi.fn() },
}));
const prisma = requireCJS("../../lib/prisma");
const emailSender = requireCJS("../../lib/emailSender");
emailSender.sendEmail = mockedSendEmail;
const originalFrontendUrl = process.env.FRONTEND_URL;
process.env.FRONTEND_URL = "http://localhost:5173";
const automation = requireCJS("../../lib/travelEmailAutomation");

afterAll(() => {
  if (originalFrontendUrl === undefined) delete process.env.FRONTEND_URL;
  else process.env.FRONTEND_URL = originalFrontendUrl;
});

beforeEach(() => {
  prisma.tenant.findUnique = vi.fn();
  prisma.tenantSetting.findUnique = vi.fn().mockResolvedValue(null);
  prisma.brandKit.findFirst = vi.fn().mockResolvedValue(null);
  prisma.contact.findFirst = vi.fn();
  prisma.payment.findFirst = vi.fn();
  prisma.travelDiagnostic.findMany = vi.fn();
  prisma.travelDiagnostic.findFirst = vi.fn();
  prisma.travelEmailTemplate.findMany = vi.fn();
  prisma.travelEmailTemplate.createMany = vi.fn();
  prisma.travelEmailTemplate.updateMany = vi.fn();
  prisma.travelEmailSequence.findMany = vi.fn();
  prisma.travelEmailEnrollment.create = vi.fn();
  prisma.travelEmailEnrollment.findMany = vi.fn().mockResolvedValue([]);
  prisma.travelEmailDeliveryLog.create = vi.fn();
  prisma.travelEmailDeliveryLog.findFirst = vi.fn();
  mockedSendEmail.mockReset().mockResolvedValue({ sent: true });
});

describe("Travel email automation", () => {
  test("previews meeting confirmation fields with booking examples", async () => {
    prisma.tenant.findUnique.mockResolvedValue({ name: "The Modern Classroom", ownerEmail: "team@example.edu" });
    const preview = await automation.renderTravelEmailPreview({
      tenantId: 7,
      subBrand: "tmc",
      template: {
        eventKey: "meeting.confirmed",
        subject: "Meeting for {{name}}",
        body: automation.defaultTemplateHtml("Hi {{name}}, date {{date}}, time {{time}}, duration {{duration}}. <a href=\"{{meeting_url}}\">Join Meeting</a>"),
      },
    });
    expect(preview.subject).toBe("Meeting for Travel Customer");
    expect(preview.body).toContain("Friday, 2 October 2026");
    expect(preview.body).toContain("10:00 AM");
    expect(preview.body).toContain("https://zoom.us/j/123456789");
    expect(preview.body).not.toContain("{{name}}");
    expect(preview.templateBody).toContain("{{name}}");
  });
  test("renders only the template HTML without injected branding or a container", () => {
    const html = automation.renderTravelEmailHtml({
      tenantId: 7,
      subBrand: "tmc",
      body: "<p>Catalogue details</p>",
      tenantName: "TMC Travel Team",
    });
    expect(html).toBe("<p>Catalogue details</p>");
    expect(html).not.toMatch(/logo|footer|table|TMC Travel Team|Sent from/i);
  });

  test("keeps a complete custom email layout and removes executable HTML", () => {
    const body = '<html><body style="margin:0;background-color:#122334"><table role="presentation" style="max-width:720px;margin:0 auto;border-radius:14px;box-shadow:0 4px 12px #334455"><tr><td><header>Welcome</header><img src="https://example.com/logo.png" alt="Logo"><a href="https://example.com">Open trip</a></td></tr></table><footer>Signed by us</footer><script>alert(1)</script></body></html>';
    const html = automation.renderTravelEmailHtml({ body });
    expect(html).toContain('<html>');
    expect(html).toContain('<body style="margin:0;background-color:#122334">');
    expect(html).toContain('background-color:#122334');
    expect(html).toContain('max-width:720px');
    expect(html).toContain('border-radius:14px');
    expect(html).toContain('box-shadow:0 4px 12px #334455');
    expect(html).toContain('https://example.com/logo.png');
    expect(html).toContain('<header>Welcome</header>');
    expect(html).toContain('<footer>Signed by us</footer>');
    expect(html).not.toContain('<script>');
    expect(html).not.toContain('GlobusCRM');
  });

  test("uses the same sanitizer for sample previews without persisting sample values", async () => {
    prisma.tenant.findUnique.mockResolvedValueOnce({ name: "Travel Co", ownerEmail: "sender@example.com" });
    const template = { subject: "Hello {{recipient.name}}", body: '<html><body style="background-color:#123456"><header>Hi {{recipient.name}}</header><footer>{{sender.email}}</footer></body></html>', eventKey: "account.deleted" };
    const preview = await automation.renderTravelEmailPreview({ tenantId: 7, template, subBrand: "tmc" });
    expect(preview.subject).toBe("Hello Travel Customer");
    expect(preview.body).toContain('<header>Hi Travel Customer</header>');
    expect(preview.body).toContain('<footer>sender@example.com</footer>');
    expect(preview.body).toContain('background-color:#123456');
    expect(preview.templateBody).toContain('{{recipient.name}}');
    expect(preview.sampleLogoUrl).toContain('/globussoft-logo-pdf.png');
    expect(template.body).toContain('{{recipient.name}}');
  });

  test("resolves the active sub-brand logo for editable template merge fields", async () => {
    prisma.tenant.findUnique.mockResolvedValueOnce({ name: "Travel Co", ownerEmail: "sender@example.com", logoUrl: "/tenant-logo.png" });
    prisma.brandKit.findFirst.mockResolvedValueOnce({ logoUrl: "/uploads/brand-kits/tmc-logo.png" });
    const context = await automation.buildContext(7, { subBrand: "tmc", recipientName: "Travel Customer" });
    expect(context.branding.logoUrl).toBe("http://localhost:5173/api/uploads/brand-kits/tmc-logo.png");
    expect(prisma.brandKit.findFirst).toHaveBeenCalledWith(expect.objectContaining({ where: { tenantId: 7, subBrand: "tmc", isActive: true } }));
    const html = automation.renderTravelEmailHtml({ body: automation.renderText(automation.defaultTemplateHtml("Hello {{recipient.name}}"), context) });
    expect(html).toContain('src="http://localhost:5173/api/uploads/brand-kits/tmc-logo.png"');
    expect(html).toContain('Hello Travel Customer');
  });

  test("renders the uploaded logo in preview while keeping its merge field editable", async () => {
    prisma.tenant.findUnique.mockResolvedValueOnce({ name: "Travel Co", ownerEmail: "sender@example.com" });
    prisma.brandKit.findFirst.mockResolvedValueOnce({ logoUrl: "/uploads/brand-kits/tmc-logo.png" });
    const preview = await automation.renderTravelEmailPreview({
      tenantId: 7,
      subBrand: "tmc",
      template: { subject: "Welcome", body: automation.defaultTemplateHtml("Hello {{recipient.name}}"), eventKey: "lead.created.welcome" },
    });
    expect(preview.body).toContain('src="http://localhost:5173/api/uploads/brand-kits/tmc-logo.png"');
    expect(preview.templateBody).toContain('src="{{branding.logoUrl}}"');
    expect(preview.sampleLogoUrl).toBe("http://localhost:5173/api/uploads/brand-kits/tmc-logo.png");
  });

  test("keeps the editable logo merge field and design when the starter HTML is saved", () => {
    const { sanitizeHtmlBody } = requireCJS("../../lib/sanitizeJson");
    const saved = sanitizeHtmlBody(automation.defaultTemplateHtml("Hello {{recipient.name}}"));
    expect(saved).toContain('src="{{branding.logoUrl}}"');
    expect(saved).toContain('border-radius:12px');
    expect(saved).toContain('background-color:#f3f6f8');
    expect(saved).toContain('mailto:{{sender.email}}');
  });

  test("does not add a second header to an already migrated default", async () => {
    const raw = automation.OPTIONAL_EVENTS.find(([key]) => key === "registration.started")[3];
    const saved = automation.defaultTemplateHtml(raw);
    prisma.travelEmailTemplate.findMany.mockResolvedValueOnce([{ eventKey: "registration.started", body: saved }]);
    prisma.travelEmailTemplate.updateMany.mockResolvedValue({ count: 0 });
    await automation.ensureDefaultTemplates(7);
    expect(prisma.travelEmailTemplate.updateMany.mock.calls.some(([args]) => args.where?.eventKey === "registration.started" && args.data?.body)).toBe(false);
  });

  test("catalogues exactly the requested default and optional events", () => {
    expect(automation.ESSENTIAL_EVENTS).toHaveLength(10);
    expect(automation.OPTIONAL_EVENTS.map(([key]) => key)).toEqual([
      "registration.started",
      "trip.completed",
      "payment.failed",
    ]);
    for (const [, , subject, body] of automation.OPTIONAL_EVENTS) {
      expect(subject).toBeTruthy();
      expect(body).toContain("{{recipient.name}}");
    }
    expect(automation.OPTIONAL_EVENTS.find(([key]) => key === "registration.started")[3]).toContain(">Continue your registration: {{account.setupLink}}</a>");
    expect(automation.OPTIONAL_EVENTS.find(([key]) => key === "trip.completed")[3]).toContain(">Share your review: {{review.url}}</a>");
    expect(automation.ESSENTIAL_EVENTS.map(([key]) => key)).toContain("account.created");
    expect(automation.ESSENTIAL_EVENTS.map(([key]) => key)).toContain("lead.created.welcome");
    expect(automation.ESSENTIAL_EVENTS.map(([key]) => key)).toContain("payment.due_reminder");
    expect(automation.OPTIONAL_EVENTS.map(([key]) => key)).not.toContain("payment.reminder");
    expect(automation.ESSENTIAL_EVENTS.map(([key]) => key)).not.toEqual(expect.arrayContaining([
      "site_visit.scheduled", "trip.confirmed", "booking.confirmed", "trip.reminder",
    ]));
    const paymentReceived = automation.ESSENTIAL_EVENTS.find(([key]) => key === "payment.received");
    expect(paymentReceived[3]).toContain("{{payment.installment}}");
    expect(paymentReceived[3]).toContain("{{payment.method}}");
    expect(paymentReceived[3]).toContain("{{payment.reference}}");
  });

  test("provisions supported optional messages as inactive defaults", async () => {
    prisma.travelEmailTemplate.findMany.mockResolvedValueOnce([]);
    prisma.travelEmailTemplate.updateMany.mockResolvedValue({ count: 0 });
    prisma.travelEmailTemplate.createMany.mockResolvedValueOnce({ count: 12 });

    await automation.ensureDefaultTemplates(7);

    const rows = prisma.travelEmailTemplate.createMany.mock.calls[0][0].data;
    const optionalRows = rows.filter((row) => ["registration.started", "trip.completed", "payment.failed"].includes(row.eventKey));
    expect(optionalRows).toHaveLength(3);
    expect(optionalRows.every((row) => row.isDefault === true && row.isActive === false)).toBe(true);
    expect(optionalRows.every((row) => row.subject && row.body)).toBe(true);
    expect(optionalRows.every((row) => row.body.includes('role="presentation"'))).toBe(true);
    expect(optionalRows.every((row) => row.body.includes('src="{{branding.logoUrl}}"'))).toBe(true);
  });

  test("does not recreate a deleted (archived) default template", async () => {
    prisma.travelEmailTemplate.findMany.mockResolvedValueOnce([
      { eventKey: "account.created", body: "customized", isDefault: true, isArchived: false },
      { eventKey: "account.deleted", body: "old body", isDefault: true, isArchived: true },
    ]);
    prisma.travelEmailTemplate.updateMany.mockResolvedValue({ count: 0 });

    await automation.ensureDefaultTemplates(7);

    const createdRows = prisma.travelEmailTemplate.createMany.mock.calls[0]?.[0]?.data || [];
    expect(createdRows.some((row) => row.eventKey === "account.deleted")).toBe(false);
  });

  test("migrates only untouched legacy default bodies into stored HTML layouts", async () => {
    const raw = automation.OPTIONAL_EVENTS.find(([key]) => key === "registration.started")[3];
    prisma.travelEmailTemplate.findMany.mockResolvedValueOnce([
      { eventKey: "registration.started", body: raw },
      { eventKey: "trip.completed", body: "A customized body" },
    ]);
    prisma.travelEmailTemplate.updateMany.mockResolvedValue({ count: 1 });
    await automation.ensureDefaultTemplates(7);
    const migrated = prisma.travelEmailTemplate.updateMany.mock.calls.find(([args]) => args.where?.body?.in?.includes(raw));
    expect(migrated).toBeTruthy();
    expect(migrated[0].where).toEqual(expect.objectContaining({ tenantId: 7, eventKey: "registration.started" }));
    expect(migrated[0].data.body).toContain('<html><body');
    expect(migrated[0].data.body).toContain(raw);
    expect(migrated[0].data.body).toContain('src="{{branding.logoUrl}}"');
    expect(prisma.travelEmailTemplate.updateMany.mock.calls.some(([args]) => args.where?.body === "A customized body")).toBe(false);
  });

  test("does not restore a customized diagnostic email body", async () => {
    const customBody = "Hello {{recipient.name}}, this is our customized diagnostic email.";
    prisma.travelEmailTemplate.findMany.mockResolvedValueOnce([{
      eventKey: "diagnostic.completed",
      body: customBody,
    }]);
    prisma.travelEmailTemplate.updateMany.mockResolvedValue({ count: 0 });

    await automation.ensureDefaultTemplates(7);

    expect(prisma.travelEmailTemplate.updateMany.mock.calls.some(([args]) => (
      args?.where?.eventKey === "diagnostic.completed" && Object.prototype.hasOwnProperty.call(args?.data || {}, "body")
    ))).toBe(false);
  });

  test("renders secure link placeholders without exposing password fields", () => {
    const rendered = automation.renderText("Hi {{recipient.name}} {{account.signInLink}}", { recipient: { name: "Asha" }, account: { signInLink: "/travel/sign-in" } });
    expect(rendered).toBe("Hi Asha /travel/sign-in");
    expect(rendered).not.toMatch(/password/i);
  });

  test("uses the TMC diagnostic PDF when available", () => {
    expect(automation.buildDiagnosticReportUrl({
      id: 72,
      subBrand: "TMC",
      tenantSlug: "travel-stall",
      reportSlugToken: "09771480a28543eb",
      reportPdfUrl: "/api/uploads/diagnostics/diag-72.pdf",
    })).toBe("http://localhost:5173/api/uploads/diagnostics/diag-72.pdf");
  });

  test("uses the full public diagnostic report when a TMC PDF is unavailable", () => {
    expect(automation.buildDiagnosticReportUrl({
      id: 72,
      subBrand: "TMC",
      tenantSlug: "travel-stall",
      reportSlugToken: "09771480a28543eb",
      reportPdfUrl: null,
    })).toBe("http://localhost:5173/diagnostic-form/travel-stall/tmc/report/72-09771480a28543eb");
    expect(automation.buildDiagnosticReportUrl({
      id: 72,
      subBrand: "TMC",
      reportSlugToken: "09771480a28543eb",
    })).toBe("");
  });

  test("sends the scheduled TMC diagnostic email to the full public report", async () => {
    prisma.travelDiagnostic.findMany.mockResolvedValueOnce([{
      id: 72,
      tenantId: 7,
      contactId: 4,
      subBrand: "tmc",
      createdAt: new Date(),
      reportSlugToken: "09771480a28543eb",
      reportPdfUrl: null,
    }]);
    prisma.travelEmailDeliveryLog.findFirst.mockResolvedValueOnce(null);
    prisma.contact.findFirst.mockResolvedValue({
      id: 4,
      name: "Asha Rao",
      email: "asha@example.com",
      subBrand: "tmc",
    });
    prisma.tenant.findUnique
      .mockResolvedValueOnce({ slug: "travel-stall" })
      .mockResolvedValueOnce({ vertical: "travel" })
      .mockResolvedValueOnce({ name: "Travel Stall", slug: "travel-stall", ownerEmail: "hello@travel.co" })
      .mockResolvedValueOnce({ logoUrl: null, brandColor: null });
    prisma.travelEmailTemplate.findMany
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([{
        id: 73,
        eventKey: "diagnostic.completed",
        subject: "Diagnostic report ready",
        body: '<a href="{{diagnostic.reportUrl}}">View report</a>',
        subBrand: "tmc",
      }]);
    prisma.travelEmailTemplate.createMany.mockResolvedValueOnce({ count: 12 });

    await automation.sendRecentDiagnosticEmails();

    expect(mockedSendEmail).toHaveBeenCalledWith(expect.objectContaining({
      to: "asha@example.com",
      html: expect.stringContaining("/diagnostic-form/travel-stall/tmc/report/72-09771480a28543eb"),
    }));
    expect(mockedSendEmail.mock.calls[0][0].html).not.toContain("/p/tmc/report/");
  });

  test("uses a static inactive-user notice for account deletion emails", async () => {
    prisma.tenant.findUnique.mockResolvedValueOnce({ name: "Travel Co", ownerEmail: "hello@travel.co" });
    prisma.contact.findFirst.mockResolvedValueOnce(null);

    const context = await automation.buildContext(7, {
      recipientEmail: "parent@example.com",
      recipientName: "Asha Rao",
      deletionReason: "No longer travelling",
    });

    const body = automation.ESSENTIAL_EVENTS.find(([key]) => key === "account.deleted")[3];
    expect(body).toContain("You are no longer an active user.");
    expect(body).not.toContain("account.deletionReason");
    expect(context.account).not.toHaveProperty("deletionReason");
  });

  test("normalizes flat event fields into the merge-field context", async () => {
    prisma.tenant.findUnique.mockResolvedValueOnce({ name: "Travel Co", ownerEmail: "hello@travel.co" });
    prisma.contact.findFirst.mockResolvedValueOnce(null);

    const context = await automation.buildContext(7, {
      recipientEmail: "parent@example.com",
      parentName: "Asha Rao",
      senderName: "Travel Desk",
      tripCode: "TMC-42",
      tripDestination: "Paris",
      tripStartDate: "2026-12-01",
      tripEndDate: "2026-12-08",
      amount: 25000,
      paymentLink: "https://pay.example.test/42",
      studentName: "Riya Rao",
      studentSchool: "Modern School",
      bookingTripCode: "BOOK-42",
      cancellationReason: "Customer requested cancellation",
      refundId: "rfnd_42",
      refundAmount: "INR 5,000",
      refundMethod: "razorpay",
    });

    expect(automation.renderText(
      "{{recipient.name}}|{{sender.email}}|{{trip.code}}|{{trip.tripCode}}|{{trip.destination}}|{{trip.cancellationReason}}|{{payment.amount}}|{{payment.link}}|{{student.name}}|{{student.school}}|{{booking.tripCode}}|{{refund.amount}}|{{refund.reference}}|{{refund.method}}",
      context,
    )).toBe("Asha Rao|hello@travel.co|TMC-42|TMC-42|Paris|Customer requested cancellation|25000|https://pay.example.test/42|Riya Rao|Modern School|BOOK-42|INR 5,000|rfnd_42|razorpay");
  });

  test("does not read or enroll non-Travel tenants", async () => {
    prisma.tenant.findUnique.mockResolvedValueOnce({ vertical: "generic" });
    await expect(automation.processTravelEmailEvent("account.ready", { recipientEmail: "a@example.com" }, 7)).resolves.toEqual({ ignored: true, reason: "not_travel" });
    expect(prisma.travelEmailTemplate.findMany).not.toHaveBeenCalled();
  });

  test("does not dispatch removed template events", async () => {
    await expect(automation.processTravelEmailEvent("booking.confirmed", { recipientEmail: "a@example.com" }, 7)).resolves.toEqual({
      ignored: true,
      reason: "event_removed",
    });
    expect(prisma.tenant.findUnique).not.toHaveBeenCalled();
  });

  test("does not dispatch unsupported optional events from legacy templates", async () => {
    prisma.tenant.findUnique.mockResolvedValueOnce({ vertical: "travel" });

    await expect(automation.processTravelEmailEvent("lead.assigned", { recipientEmail: "a@example.com" }, 7)).resolves.toEqual({
      ignored: true,
      reason: "unsupported_event",
    });
    expect(prisma.travelEmailTemplate.findMany).not.toHaveBeenCalled();
  });

  test("sends the active event template directly without sequence enrollment", async () => {
    prisma.tenant.findUnique.mockResolvedValueOnce({ vertical: "travel" }).mockResolvedValueOnce({ name: "Travel Co", slug: "travel", ownerEmail: "hello@travel.co" });
    prisma.travelEmailTemplate.findMany.mockResolvedValueOnce([]).mockResolvedValueOnce([{ id: 10, eventKey: "payment.received", subject: "Payment received", body: '<div style="background-color:#123456">Hello {{recipient.name}}</div>', subBrand: null }]);
    prisma.travelEmailTemplate.createMany.mockResolvedValueOnce({ count: 11 });
    prisma.contact.findFirst.mockResolvedValueOnce({ id: 4, name: "Asha Rao", email: "asha@example.com", subBrand: "tmc" });
    await expect(automation.processTravelEmailEvent("payment.received", { contactId: 4 }, 2)).resolves.toMatchObject({ templateId: 10, recipientEmail: "asha@example.com" });
    expect(prisma.travelEmailDeliveryLog.create).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ templateId: 10, eventKey: "payment.received", bodyHtml: expect.stringContaining("Hello Asha Rao") }) }));
    const sentHtml = mockedSendEmail.mock.calls[0][0].html;
    expect(sentHtml).toBe('<div style="background-color:#123456">Hello Asha Rao</div>');
    expect(prisma.travelEmailDeliveryLog.create.mock.calls[0][0].data.bodyHtml).toBe(sentHtml);
    expect(prisma.travelEmailSequence.findMany).not.toHaveBeenCalled();
    expect(prisma.travelEmailEnrollment.create).not.toHaveBeenCalled();
    expect(prisma.tenant.findUnique).toHaveBeenNthCalledWith(2, {
      where: { id: 2 },
      select: { name: true, slug: true, ownerEmail: true, logoUrl: true },
    });
  });


  test("sends the first landing-page payment receipt to the payer from payment metadata", async () => {
    prisma.tenant.findUnique
      .mockResolvedValueOnce({ vertical: "travel" })
      .mockResolvedValueOnce({ name: "Travel Stall", ownerEmail: "support@travelstall.test" });
    prisma.payment.findFirst.mockResolvedValueOnce({
      contactId: null,
      metadata: JSON.stringify({
        kind: "landing-page-registration",
        parentEmail: "asha@example.com",
        registration: { parentName: "Asha Rao", parentEmail: "asha@example.com" },
      }),
    });
    prisma.travelEmailTemplate.findMany
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([{
        id: 11,
        eventKey: "payment.received",
        subject: "Payment received",
        body: "Hello {{recipient.name}}, payment received: {{payment.amount}}",
        subBrand: null,
      }]);

    await expect(automation.processTravelEmailEvent(
      "payment.received",
      { paymentId: 51, amount: 5000 },
      2,
    )).resolves.toMatchObject({ templateId: 11, recipientEmail: "asha@example.com" });

    expect(prisma.contact.findFirst).not.toHaveBeenCalled();
    expect(prisma.travelEmailDeliveryLog.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({
        recipientEmail: "asha@example.com",
        bodyHtml: expect.stringContaining("Hello Asha Rao, payment received: 5000"),
      }),
    }));
  });

  test("uses the landing-page title for trip.name when a payment already has a Contact", async () => {
    prisma.tenant.findUnique
      .mockResolvedValueOnce({ vertical: "travel" })
      .mockResolvedValueOnce({ name: "Travel Stall", ownerEmail: "support@travelstall.test" });
    prisma.payment.findFirst.mockResolvedValueOnce({
      contactId: 4,
      metadata: JSON.stringify({ kind: "landing-page-registration", pageTitle: "Bali Family Tour" }),
    });
    prisma.contact.findFirst.mockResolvedValueOnce({
      id: 4, name: "Asha Rao", email: "asha@example.com", subBrand: "tmc",
    });
    prisma.travelEmailTemplate.findMany
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([{
        id: 12,
        eventKey: "payment.received",
        subject: "Payment received for {{trip.name}}",
        body: "Payment received for {{trip.name}}",
        subBrand: null,
      }]);

    await expect(automation.processTravelEmailEvent(
      "payment.received",
      { paymentId: 52, contactId: 4, amount: 5000 },
      2,
    )).resolves.toMatchObject({ templateId: 12, recipientEmail: "asha@example.com" });

    expect(prisma.travelEmailDeliveryLog.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({
        subject: "Payment received for Bali Family Tour",
        bodyHtml: expect.stringContaining("Payment received for Bali Family Tour"),
      }),
    }));
  });

});
