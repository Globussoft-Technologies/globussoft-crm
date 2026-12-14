// @ts-check
/**
 * Unit tests for backend/routes/billing.js — pin the generic-CRM billing
 * (Invoice CRUD + status transitions + payment + void/refund/credit-note)
 * contract against accidental regression.
 *
 * Why this file exists
 * ────────────────────
 * billing.js is a 1033-LOC route surface that backs the Invoices page +
 * the deal-money flow. Several issues have closed inside it:
 *   - #158 / #177 / #198 — POST validation (amount > 0, amount ≤ 1e10,
 *     ≤2-decimal precision, dueDate required + not past, contactId required).
 *   - #196              — GET /:id must guard against `parseInt('foo') ⇒ NaN`
 *     (return 400 INVALID_ID instead of leaking a 500).
 *   - #202              — PATCH /:id is whitelist-based; PAID/VOIDED/REFUNDED/
 *     CREDIT_NOTE are terminal (422 INVALID_INVOICE_TRANSITION); `amount` is
 *     immutable via PATCH (400 AMOUNT_IMMUTABLE — money moves go through
 *     /refund or /credit-note so the audit row captures *why*).
 *   - #202              — POST /:id/mark-paid is idempotent: re-marking PAID
 *     returns 200 { idempotent:true }; VOIDED/REFUNDED/CREDIT_NOTE return 422.
 *   - #193              — /:id/refund only flips PAID → REFUNDED (400
 *     INVOICE_NOT_PAID otherwise); /:id/credit-note creates a NEW invoice
 *     row with negative amount + parentInvoiceId link, 400 if requested
 *     amount > original.
 *   - #122 reopen       — DELETE was a hard-delete; it's now an alias for
 *     /void (same handler) — the row + audit trail are preserved.
 *
 * What this file pins
 * ───────────────────
 *   1. POST /         — happy path, all six validation paths above.
 *   2. GET /:id       — happy path, INVALID_ID guard, 404 on missing/cross-tenant.
 *   3. PATCH /:id     — terminal-status guard, amount-immutable guard.
 *   4. POST /:id/mark-paid — happy path (UNPAID → PAID), idempotency on PAID,
 *      422 on VOIDED.
 *   5. POST /:id/refund  — PAID → REFUNDED happy, 400 INVOICE_NOT_PAID on UNPAID.
 *   6. POST /:id/credit-note — happy (creates negative-amount row), 400 on
 *      AMOUNT_EXCEEDS_ORIGINAL, 400 on INVOICE_VOIDED.
 *
 * Pattern reference: accounting.test.js (auth-middleware bypass + prisma
 * singleton-monkey-patch). The route's CJS `require('../middleware/auth')`
 * + destructured `verifyToken` / `verifyRole` is replaced at module-load
 * with pass-through fns so we exercise the route logic without minting JWTs.
 * `req.user` is injected by the test's express middleware.
 *
 * What this file does NOT cover (intentional, out of scope for ≥12 cases):
 *   - GET /:id/pdf       — PDFKit binary; covered by pdf-rendering specs.
 *   - PUT /:id/recurring — separate recurring-template flow; deep-dive belongs
 *                          in its own test file alongside the recurring engine.
 *   - POST /recurring/run — G-9 cron-engine manual trigger; covered by
 *                           backend/test/cron/recurringInvoiceEngine.test.js.
 *   - /export/tally.xml + /export/ca-summary.csv — covered by buildTallyXml
 *     + buildCaCsv helper tests.
 */
import { describe, test, expect, beforeEach, vi } from "vitest";

import prisma from "../../lib/prisma.js";
import { createRequire } from "node:module";
const requireCJS = createRequire(import.meta.url);
const permissionModule = requireCJS("../../middleware/requirePermission");
const { seedRolePermissionCache } = requireCJS("../helpers/rbacFixtures");

// Patch the auth middleware BEFORE the billing router is required — the
// router does `const { verifyToken, verifyRole } = require(...)` at module-load,
// so the destructured reference captures whatever `authMw.{verifyToken,verifyRole}`
// points at THE MOMENT the route is required. Pass-through both so the
// route's handlers see whatever req.user we inject downstream.
const authMw = requireCJS("../../middleware/auth");
authMw.verifyToken = (_req, _res, next) => next();
authMw.verifyRole = () => (_req, _res, next) => next();

// Patch eventBus.emitEvent BEFORE the router is required so emit attempts
// from inside the route don't hit the real DB-backed workflow path. The
// route already wraps every emit in try/catch, but stubbing keeps the test
// output clean.
const eventBus = requireCJS("../../lib/eventBus");
eventBus.emitEvent = vi.fn().mockResolvedValue(undefined);

// Prisma singleton patching — replace the lazy delegates with bare vi.fn()
// surfaces. The route touches invoice, payment, tenant, auditLog, and
// (transitively, via filterReadFields/filterWriteFields) fieldPermission.
prisma.invoice = {
  findMany: vi.fn(),
  findFirst: vi.fn(),
  create: vi.fn(),
  update: vi.fn(),
};
prisma.patient = {
  findFirst: vi.fn(),
};
prisma.visit = {
  updateMany: vi.fn(),
  findFirst: vi.fn(),
  findMany: vi.fn(),
};
prisma.serviceConsumption = {
  findMany: vi.fn(),
};
prisma.service = {
  findMany: vi.fn(),
};
prisma.coupon = {
  findMany: vi.fn(),
  findFirst: vi.fn(),
  update: vi.fn(),
};
prisma.product = {
  findMany: vi.fn(),
};
prisma.contact = {
  findFirst: vi.fn(),
  findMany: vi.fn(),
  create: vi.fn(),
};
prisma.payment = {
  create: vi.fn(),
  findFirst: vi.fn(),
  update: vi.fn(),
  findMany: vi.fn(),
  aggregate: vi.fn(),
};
prisma.paymentGatewayConfig = {
  findFirst: vi.fn(),
};
prisma.plotBooking = prisma.plotBooking || {};
prisma.plotBooking.findFirst = vi.fn().mockResolvedValue(null);
prisma.plotBooking.findMany = vi.fn().mockResolvedValue([]);
prisma.plotBooking.update = vi.fn().mockResolvedValue({});
prisma.$transaction = vi.fn(async callback => callback(prisma));
prisma.$queryRaw = vi.fn();
prisma.plotSite = prisma.plotSite || {};
prisma.plotSite.findFirst = vi.fn().mockResolvedValue(null);
prisma.plotSite.findMany = vi.fn().mockResolvedValue([]);
prisma.plotInvoiceItem = prisma.plotInvoiceItem || {};
prisma.plotInvoiceItem.create = vi.fn().mockResolvedValue({});
prisma.plotInvoiceItem.findMany = vi.fn().mockResolvedValue([]);
prisma.plotBroker = prisma.plotBroker || {};
prisma.plotBroker.findMany = vi.fn().mockResolvedValue([]);
prisma.tenant = prisma.tenant || {};
prisma.tenant.findUnique = vi.fn();
prisma.tenantSetting = {
  findMany: vi.fn(),
};
prisma.location = {
  findFirst: vi.fn(),
};
prisma.auditLog = {
  findFirst: vi.fn(),
  create: vi.fn(),
};
// fieldFilter helpers query this — return empty perms so they no-op.
prisma.fieldPermission = {
  findMany: vi.fn().mockResolvedValue([]),
};
// TMC instalment reconciliation path — stubs so the tmc-instalment
// confirm-payment block doesn't throw when kind='tmc-instalment' is set.
prisma.tripInstalmentPayment = prisma.tripInstalmentPayment || {};
prisma.tripInstalmentPayment.findFirst = vi.fn().mockResolvedValue(null);
prisma.tripInstalmentPayment.update = vi.fn().mockResolvedValue({});
prisma.tripParticipant = prisma.tripParticipant || {};
prisma.tripParticipant.findFirst = vi.fn().mockResolvedValue(null);
prisma.itinerary = prisma.itinerary || {};
prisma.itinerary.findFirst = vi.fn().mockResolvedValue(null);
prisma.itinerary.update = vi.fn().mockResolvedValue({});
prisma.tripInstalmentPayment.findMany = vi.fn().mockResolvedValue([]);
prisma.travelQuote = prisma.travelQuote || {};
prisma.travelQuote.findFirst = vi.fn().mockResolvedValue(null);
prisma.travelQuote.update = vi.fn().mockResolvedValue({});
prisma.travelInvoice = prisma.travelInvoice || {};
prisma.travelInvoice.findFirst = vi.fn().mockResolvedValue(null);
prisma.travelInvoice.update = vi.fn().mockResolvedValue({});
prisma.travelPaymentSchedule = prisma.travelPaymentSchedule || {};
prisma.travelPaymentSchedule.findFirst = vi.fn().mockResolvedValue(null);
prisma.travelPaymentSchedule.update = vi.fn().mockResolvedValue({});
prisma.travelPaymentSchedule.updateMany = vi
  .fn()
  .mockResolvedValue({ count: 0 });
prisma.travelPaymentSchedule.count = vi.fn().mockResolvedValue(0);

import express from "express";
import request from "supertest";
const pdfRenderer = requireCJS("../../services/pdfRenderer");
const billingRouter = requireCJS("../../routes/billing");

function makeApp({
  tenantId = 1,
  userId = 7,
  role = "ADMIN",
  vertical = "generic",
  permissions,
} = {}) {
  seedRolePermissionCache(permissionModule, {
    tenantId,
    userId,
    role,
    vertical,
    permissions,
  });
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    req.user = { userId, tenantId, role, vertical };
    req.permissionTenant = { id: tenantId, vertical };
    next();
  });
  app.use("/api/billing", billingRouter);
  return app;
}

beforeEach(() => {
  permissionModule.clearAllCache();
  prisma.plotCommission = { findFirst: vi.fn().mockResolvedValue(null) };
  prisma.plotBroker = { findMany: vi.fn().mockResolvedValue([]) };
  prisma.$queryRaw.mockReset().mockResolvedValue([]);
  prisma.invoice.findMany.mockReset();
  prisma.invoice.findFirst.mockReset();
  prisma.invoice.create.mockReset();
  prisma.invoice.update.mockReset();
  prisma.patient.findFirst.mockReset();
  prisma.visit.findFirst.mockReset();
  prisma.visit.findMany.mockReset();
  prisma.serviceConsumption.findMany.mockReset();
  prisma.service.findMany.mockReset();
  prisma.coupon.findMany.mockReset().mockResolvedValue([]);
  prisma.coupon.findFirst.mockReset().mockResolvedValue(null);
  prisma.coupon.update.mockReset().mockResolvedValue({});
  prisma.product.findMany.mockReset();
  prisma.contact.findFirst.mockReset();
  prisma.contact.findMany.mockReset();
  prisma.contact.findMany.mockResolvedValue([]);
  prisma.contact.create.mockReset();
  prisma.payment.create.mockReset();
  prisma.payment.findFirst.mockReset();
  prisma.payment.update.mockReset();
  prisma.payment.findMany.mockReset();
  prisma.payment.aggregate.mockReset();
  prisma.paymentGatewayConfig.findFirst.mockReset();
  prisma.plotBooking.findFirst.mockReset().mockResolvedValue(null);
  prisma.plotBooking.findMany.mockReset().mockResolvedValue([]);
  prisma.plotBooking.update.mockReset().mockResolvedValue({});
  prisma.plotSite.findFirst.mockReset().mockResolvedValue(null);
  prisma.plotSite.findMany.mockReset().mockResolvedValue([]);
  prisma.plotInvoiceItem.create.mockReset().mockResolvedValue({});
  prisma.plotInvoiceItem.findMany.mockReset().mockResolvedValue([]);
  prisma.plotBroker.findMany.mockReset().mockResolvedValue([]);
  prisma.tenant.findUnique.mockReset();
  prisma.tenantSetting.findMany.mockReset().mockResolvedValue([]);
  prisma.location.findFirst.mockReset().mockResolvedValue(null);
  prisma.auditLog.findFirst.mockReset();
  prisma.auditLog.create.mockReset();
  prisma.fieldPermission.findMany.mockReset();
  prisma.fieldPermission.findMany.mockResolvedValue([]);
  prisma.tripInstalmentPayment.findFirst.mockReset().mockResolvedValue(null);
  prisma.tripInstalmentPayment.findMany.mockReset().mockResolvedValue([]);
  prisma.tripInstalmentPayment.update.mockReset().mockResolvedValue({});
  prisma.tripParticipant.findFirst.mockReset().mockResolvedValue(null);
  prisma.itinerary.findFirst.mockReset().mockResolvedValue(null);
  prisma.itinerary.update.mockReset().mockResolvedValue({});
  prisma.travelQuote.findFirst.mockReset().mockResolvedValue(null);
  prisma.travelQuote.update.mockReset().mockResolvedValue({});
  prisma.travelInvoice.findFirst.mockReset().mockResolvedValue(null);
  prisma.travelInvoice.update.mockReset().mockResolvedValue({});
  prisma.travelPaymentSchedule.findFirst.mockReset().mockResolvedValue(null);
  prisma.travelPaymentSchedule.update.mockReset().mockResolvedValue({});
  prisma.travelPaymentSchedule.updateMany
    .mockReset()
    .mockResolvedValue({ count: 0 });
  prisma.travelPaymentSchedule.count.mockReset().mockResolvedValue(0);
  // Sensible defaults — happy-path resolves.
  prisma.auditLog.findFirst.mockResolvedValue(null);
  prisma.auditLog.create.mockResolvedValue({ id: 1 });
  prisma.payment.create.mockResolvedValue({
    id: 555,
    amount: 0,
    currency: "USD",
  });
  prisma.payment.findMany.mockResolvedValue([]);
  prisma.visit.findMany.mockResolvedValue([]);
  prisma.serviceConsumption.findMany.mockResolvedValue([]);
  prisma.paymentGatewayConfig.findFirst.mockResolvedValue(null);
  eventBus.emitEvent.mockClear();
});

describe("GET /api/billing/:id/pdf — tenant-branded invoice document", () => {
  test("forwards saved percentage-tax and coupon lines to the wellness PDF renderer", async () => {
    const lineItems = [
      { type: "service", name: "Skin consultation", quantity: 1, unitPrice: 1000, amount: 1000 },
      { type: "tax", name: "Tax (4%)", quantity: 1, unitPrice: 40, amount: 40, taxPercent: 4 },
      { type: "coupon", name: "Coupon SAVE10", quantity: 1, unitPrice: -104, amount: -104, discount: 104 },
    ];
    prisma.invoice.findFirst.mockResolvedValue({
      id: 109,
      invoiceNum: "INV-WELLNESS-TAX-COUPON",
      amount: 936,
      amountPaid: 300,
      balance: 636,
      status: "PARTIALLY_PAID",
      currency: "INR",
      lineItemsJson: JSON.stringify(lineItems),
      contact: { id: 9, name: "Asha Customer" },
    });
    prisma.payment.findMany.mockResolvedValue([]);
    prisma.tenant.findUnique.mockResolvedValue({
      vertical: "wellness",
      name: "Enhanced Wellness",
      defaultCurrency: "INR",
      locale: "en-IN",
    });
    prisma.tenantSetting.findMany.mockResolvedValue([]);
    const renderSpy = vi.spyOn(pdfRenderer, "renderProfessionalWellnessInvoicePdf")
      .mockResolvedValue(Buffer.from("%PDF-wellness-tax-coupon"));

    try {
      const response = await request(makeApp({ vertical: "wellness" })).get("/api/billing/109/pdf");

      expect(response.status).toBe(200);
      expect(renderSpy.mock.calls[0][0]).toMatchObject({
        amount: 936,
        amountPaid: 300,
        balance: 636,
        lineItemsJson: JSON.stringify(lineItems),
      });
    } finally {
      renderSpy.mockRestore();
    }
  });

  test("passes the visit coupon breakdown into the wellness invoice PDF", async () => {
    const couponBreakdown = JSON.stringify({
      baseAmount: 2999,
      discount: 1424,
      lockingFee: 0,
      balance: 1575,
      couponCode: "HALFFACE",
    });
    const invoice = {
      id: 107,
      invoiceNum: "INV-WELLNESS-107",
      amount: 1575,
      amountPaid: 1575,
      balance: 0,
      status: "PAID",
      currency: "INR",
      visitId: 4458,
      lineItemsJson: JSON.stringify([
        { type: "service", itemId: 867, name: "Half Face LHR", quantity: 1, unitPrice: 2999, amount: 2999 },
      ]),
      visit: {
        visitDate: new Date("2026-10-28T00:00:00.000Z"),
        amountCharged: 1575,
        couponBreakdown,
        service: { name: "Half Face LHR" },
      },
      contact: { id: 8, name: "Sanjeev" },
    };
    prisma.invoice.findFirst.mockResolvedValue(invoice);
    prisma.visit.findMany.mockResolvedValue([]);
    prisma.serviceConsumption.findMany.mockResolvedValue([]);
    prisma.payment.findMany.mockResolvedValue([]);
    prisma.tenant.findUnique.mockResolvedValue({
      vertical: "wellness",
      name: "Enhanced Wellness",
      defaultCurrency: "INR",
      locale: "en-IN",
      logoUrl: "https://objects.example.test/branding/tenant-1/logo.png",
    });
    prisma.tenantSetting.findMany.mockResolvedValue([]);
    const logoBuffer = Buffer.from("tenant-logo");
    const logoSpy = vi.spyOn(pdfRenderer, "resolveProfessionalInvoiceLogo")
      .mockResolvedValue(logoBuffer);
    const renderSpy = vi.spyOn(pdfRenderer, "renderProfessionalWellnessInvoicePdf")
      .mockResolvedValue(Buffer.from("%PDF-wellness-coupon"));

    try {
      const response = await request(makeApp({ vertical: "wellness" })).get("/api/billing/107/pdf");

      expect(response.status).toBe(200);
      expect(prisma.invoice.findFirst).toHaveBeenCalledWith(expect.objectContaining({
        include: expect.objectContaining({
          visit: { select: expect.objectContaining({ amountCharged: true, couponBreakdown: true }) },
        }),
      }));
      expect(renderSpy.mock.calls[0][0].visit).toEqual(expect.objectContaining({
        amountCharged: 1575,
        couponBreakdown,
      }));
      expect(logoSpy).toHaveBeenCalledWith("https://objects.example.test/branding/tenant-1/logo.png");
      expect(renderSpy.mock.calls[0][3]).toEqual(expect.objectContaining({ logoBuffer }));
    } finally {
      logoSpy.mockRestore();
      renderSpy.mockRestore();
    }
  });

  test("loads an invoice logo URL stored in tenant branding settings", async () => {
    const logoUrl = "https://objects.example.test/branding/tenant-1/logo.png";
    prisma.invoice.findFirst.mockResolvedValue({
      id: 108,
      invoiceNum: "INV-WELLNESS-108",
      amount: 500,
      status: "PAID",
      contact: { id: 9, name: "Branding Test Customer" },
    });
    prisma.visit.findMany.mockResolvedValue([]);
    prisma.serviceConsumption.findMany.mockResolvedValue([]);
    prisma.payment.findMany.mockResolvedValue([]);
    prisma.tenant.findUnique.mockResolvedValue({
      vertical: "wellness",
      name: "Enhanced Wellness",
      logoUrl: null,
      defaultCurrency: "INR",
    });
    prisma.tenantSetting.findMany.mockResolvedValue([
      { key: "branding.logoUrl", value: logoUrl },
    ]);
    const logoBuffer = Buffer.from("settings-logo");
    const logoSpy = vi.spyOn(pdfRenderer, "resolveProfessionalInvoiceLogo")
      .mockResolvedValue(logoBuffer);
    const renderSpy = vi.spyOn(pdfRenderer, "renderProfessionalWellnessInvoicePdf")
      .mockResolvedValue(Buffer.from("%PDF-wellness-settings-logo"));

    try {
      const response = await request(makeApp({ vertical: "wellness" })).get("/api/billing/108/pdf");

      expect(response.status).toBe(200);
      expect(logoSpy).toHaveBeenCalledWith(logoUrl);
      expect(renderSpy.mock.calls[0][3]).toEqual(expect.objectContaining({ logoBuffer }));
    } finally {
      logoSpy.mockRestore();
      renderSpy.mockRestore();
    }
  });

  test.each(['PAID', 'VOIDED', 'REFUNDED', 'CREDIT_NOTE'])('preserves terminal %s property invoice status without payment rows', async (status) => {
    const invoice = { id: 105, amount: 100, status, currency: 'USD', plotDetails: { quantity: 2, totalPrice: 100 } };
    prisma.invoice.findFirst.mockResolvedValue(invoice);
    prisma.tenant.findUnique.mockResolvedValue({ defaultCurrency: 'USD' });
    const spy = vi.spyOn(pdfRenderer, 'renderGenericPlotInvoicePdf').mockResolvedValue(Buffer.from('%PDF'));
    try {
      const response = await request(makeApp()).get('/api/billing/105/pdf');
      expect(response.status).toBe(200);
      expect(spy.mock.calls[0][0]).toEqual(expect.objectContaining({ status,
        ...(status === 'PAID' ? { amountPaid: 100, balance: 0 } : {}),
        plotDetails: expect.objectContaining({ quantity: 2, unitPrice: 50, subtotal: 100 }),
      }));
    } finally { spy.mockRestore(); }
  });

  test('keeps every standard invoice line and its persisted status', async () => {
    const lines = [{ name: 'Consulting', quantity: 2, unitPrice: 50, amount: 100 }, { name: 'Support', quantity: 1, unitPrice: 20, amount: 20 }];
    const invoice = { id: 106, amount: 120, status: 'VOIDED', lineItemsJson: JSON.stringify(lines) };
    prisma.invoice.findFirst.mockResolvedValue(invoice);
    prisma.tenant.findUnique.mockResolvedValue({ defaultCurrency: 'USD' });
    const spy = vi.spyOn(pdfRenderer, 'renderProfessionalInvoicePdf').mockResolvedValue(Buffer.from('%PDF'));
    try {
      expect((await request(makeApp()).get('/api/billing/106/pdf')).status).toBe(200);
      expect(spy.mock.calls[0][0]).toEqual(expect.objectContaining({ status: 'VOIDED', lineItemsJson: JSON.stringify(lines) }));
    } finally { spy.mockRestore(); }
  });

  test("uses the professional renderer with tenant settings for generic invoices", async () => {
    const invoice = {
      id: 101,
      invoiceNum: "INV-GENERIC-101",
      amount: 2499.5,
      status: "UNPAID",
      issuedDate: new Date("2026-10-01T00:00:00.000Z"),
      dueDate: new Date("2026-10-15T00:00:00.000Z"),
      contact: {
        id: 7,
        name: "Asha Customer",
        email: "asha@example.com",
        company: "Asha Trading",
      },
    };
    const tenant = {
      name: "Asha Trading Private Limited",
      logoUrl: null,
      brandColor: "#193B8C",
      themeColor: null,
      defaultCurrency: "INR",
      locale: "en-IN",
      ownerEmail: "accounts@asha.example",
    };
    const settings = [
      { key: "invoice.tagline", value: "Business systems that scale" },
      { key: "invoice.companyWebsite", value: "https://asha.example" },
    ];
    prisma.invoice.findFirst.mockResolvedValue(invoice);
    prisma.tenant.findUnique.mockResolvedValue(tenant);
    prisma.tenantSetting.findMany.mockResolvedValue(settings);

    const renderSpy = vi
      .spyOn(pdfRenderer, "renderProfessionalInvoicePdf")
      .mockResolvedValue(Buffer.from("%PDF-tenant-branded"));

    try {
      const res = await request(makeApp()).get("/api/billing/101/pdf");

      expect(res.status).toBe(200);
      expect(res.headers["content-type"]).toMatch(/application\/pdf/);
      expect(res.headers["content-disposition"]).toContain(
        'INV-GENERIC-101.pdf',
      );
      expect(renderSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          id: invoice.id,
          invoiceNum: invoice.invoiceNum,
        }),
        invoice.contact,
        null,
        expect.objectContaining({
          tenant,
          settings,
          logoBuffer: expect.any(Buffer),
          currency: "INR",
          locale: "en-IN",
        }),
      );
    } finally {
      renderSpy.mockRestore();
    }
  });

  test("preserves the stored Generic invoice currency when the tenant currency differs", async () => {
    const invoice = {
      id: 102,
      invoiceNum: "PLOT-INR-102",
      currency: "EUR",
      amount: 200000,
      status: "UNPAID",
      issuedDate: new Date("2026-10-19T00:00:00.000Z"),
      dueDate: new Date("2026-10-26T00:00:00.000Z"),
      contact: { id: 8, name: "Manoj Kumar" },
    };
    const tenant = {
      name: "NovaCrest Technologies",
      defaultCurrency: "USD",
      locale: "en-US",
      logoUrl: null,
    };
    prisma.invoice.findFirst.mockResolvedValue(invoice);
    prisma.tenant.findUnique.mockResolvedValue(tenant);

    const renderSpy = vi
      .spyOn(pdfRenderer, "renderProfessionalInvoicePdf")
      .mockResolvedValue(Buffer.from("%PDF-generic-inr"));

    try {
      const res = await request(makeApp()).get("/api/billing/102/pdf");

      expect(res.status).toBe(200);
      expect(renderSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          id: invoice.id,
          invoiceNum: invoice.invoiceNum,
        }),
        invoice.contact,
        null,
        expect.objectContaining({ currency: invoice.currency || "USD", locale: "en-US" }),
      );
    } finally {
      renderSpy.mockRestore();
    }
  });

  test("uses the one-page branded property renderer for Plot invoices opened from the Generic Invoice page", async () => {
    const invoice = {
      id: 103,
      invoiceNum: "PLOT-PAGE-103",
      currency: "INR",
      amount: 342200,
      amountPaid: 100000,
      balance: 242200,
      status: "UNPAID",
      issuedDate: new Date("2026-10-27T00:00:00.000Z"),
      dueDate: new Date("2026-11-27T00:00:00.000Z"),
      contact: { id: 61, name: "Shreya Bansal", stateCode: "IN-KA" },
    };
    const tenant = {
      name: "NovaCrest Technologies", defaultCurrency: "INR", locale: "en-IN",
      logoUrl: "/uploads/branding/7/logo.png", brandColor: "#2856D6",
      themeColor: null, ownerEmail: "accounts@novacrest.example", gstStateCode: "IN-KA",
    };
    prisma.invoice.findFirst.mockResolvedValue(invoice);
    prisma.tenant.findUnique.mockResolvedValue(tenant);
    prisma.tenantSetting.findMany.mockResolvedValue([{ key: "invoice.taxRate", value: "18" }]);
    prisma.plotInvoiceItem.findMany.mockResolvedValue([{
      invoiceId: 103, plotBookingId: 501, itemId: 30,
      description: "Green Valley Plot A-12", quantity: 1,
      unitPrice: 342200, amount: 342200,
    }]);
    prisma.plotSite.findMany.mockResolvedValue([{
      id: 30, name: "Green Valley Plot A-12", plotNumber: "A-12",
      block: "A", referenceCode: "GV-A12", address: "80 Feet Road, Bengaluru",
      area: "1200", areaUnit: "sq.ft", price: 342200,
      pickupLocation: { name: "Green Valley Project" },
    }]);
    prisma.plotBooking.findMany.mockResolvedValue([{
      id: 501, bookingNumber: "BOOK-ABC123", plotSiteId: 30,
      totalAmount: 342200, amountPaid: 100000, balance: 242200,
      paymentStatus: "PARTIAL", reservedAt: new Date("2026-10-25T00:00:00.000Z"),
      createdAt: new Date("2026-10-25T00:00:00.000Z"),
    }]);
    prisma.payment.findMany.mockResolvedValue([{
      amount: 100000, gateway: "razorpay", gatewayId: "pay_page_103",
      paidAt: new Date("2026-10-27T08:00:00.000Z"),
      createdAt: new Date("2026-10-27T07:55:00.000Z"),
      metadata: JSON.stringify({ razorpayPaymentId: "pay_page_103" }),
    }]);
    const renderSpy = vi.spyOn(pdfRenderer, "renderGenericPlotInvoicePdf")
      .mockResolvedValue(Buffer.from("%PDF-generic-property-page"));

    try {
      const res = await request(makeApp({ tenantId: 1, vertical: "generic" }))
        .get("/api/billing/103/pdf");

      expect(res.status).toBe(200);
      expect(renderSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          invoiceNum: "PLOT-PAGE-103",
          plotDetails: expect.objectContaining({
            productName: "Green Valley Plot A-12",
            siteName: "Green Valley Project",
            propertyAddress: "80 Feet Road, Bengaluru",
            size: "1200",
            unit: "sq.ft",
            subtotal: 290000,
          }),
          paymentDetails: expect.objectContaining({
            status: "Partial", transactionId: "pay_page_103", balanceDue: 242200,
          }),
          taxDetails: expect.objectContaining({
            taxRate: 18, cgst: 26100, sgst: 26100, igst: 0, totalTax: 52200,
          }),
        }),
        invoice.contact,
        null,
        expect.objectContaining({ tenant, currency: "INR", locale: "en-IN" }),
      );
    } finally {
      renderSpy.mockRestore();
    }
  });
});

describe("GET /api/billing/public/receipt - Generic CRM property invoice", () => {
  test("renders the paid plot booking with dynamic property and payment details", async () => {
    const payment = {
      id: 802, tenantId: 7, contactId: 61, invoiceId: 101,
      amount: 100000, currency: "INR", gateway: "razorpay",
      gatewayId: "pay_dynamic_123", status: "SUCCESS",
      paidAt: new Date("2026-10-27T08:00:00.000Z"),
      createdAt: new Date("2026-10-27T07:55:00.000Z"),
      metadata: JSON.stringify({
        kind: "plot-booking-payment", plotBookingId: 501,
        plinkId: "plink_dynamic_123", razorpayPaymentId: "pay_dynamic_123",
      }),
    };
    const invoice = {
      id: 101, invoiceNum: "PLOT-DYNAMIC-101", amount: 342200,
      amountPaid: 100000, balance: 242200, currency: "INR",
      issuedDate: new Date("2026-10-27T00:00:00.000Z"),
      dueDate: new Date("2026-11-27T00:00:00.000Z"),
      contact: {
        id: 61, name: "Shreya Bansal", email: "shreya@example.com",
        phone: "+91 90000 00000", stateCode: "IN-KA",
      },
    };
    const tenant = {
      name: "NovaCrest Technologies", vertical: "generic",
      defaultCurrency: "INR", locale: "en-IN", logoUrl: null,
      brandColor: "#2856D6", themeColor: null,
      ownerEmail: "accounts@novacrest.example", gstStateCode: "IN-KA",
    };
    prisma.payment.findFirst.mockResolvedValue(payment);
    prisma.invoice.findFirst.mockResolvedValue(invoice);
    prisma.tenant.findUnique.mockResolvedValue(tenant);
    prisma.tenantSetting.findMany.mockResolvedValue([{ key: "invoice.taxRate", value: "18" }]);
    prisma.plotBooking.findFirst.mockResolvedValue({
      id: 501, bookingNumber: "BOOK-ABC123", plotSiteId: 30,
      totalAmount: 342200, amountPaid: 100000, balance: 242200,
      paymentStatus: "PARTIAL",
      reservedAt: new Date("2026-10-25T00:00:00.000Z"),
      createdAt: new Date("2026-10-25T00:00:00.000Z"),
    });
    prisma.plotSite.findFirst.mockResolvedValue({
      id: 30, name: "Green Valley Plot A-12", plotNumber: "A-12",
      block: "A", referenceCode: "GV-A12", address: "80 Feet Road, Bengaluru",
      area: "1200", areaUnit: "sq.ft", price: 342200,
      pickupLocation: { name: "Green Valley Project" },
    });
    const renderSpy = vi.spyOn(pdfRenderer, "renderGenericPlotInvoicePdf")
      .mockResolvedValue(Buffer.from("%PDF-dynamic-property"));

    try {
      const res = await request(makeApp({ tenantId: 7, vertical: "generic" }))
        .get("/api/billing/public/receipt?plinkId=plink_dynamic_123");

      expect(res.status).toBe(200);
      expect(res.headers["content-type"]).toMatch(/application\/pdf/);
      expect(res.headers["content-disposition"]).toContain('inline; filename="PLOT-DYNAMIC-101.pdf"');
      expect(renderSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          customerName: "Shreya Bansal",
          purchaseDate: new Date("2026-10-25T00:00:00.000Z"),
          plotDetails: expect.objectContaining({
            productName: "Green Valley Plot A-12", plotNumber: "A-12",
            siteName: "Green Valley Project", propertyAddress: "80 Feet Road, Bengaluru",
            size: "1200", unit: "sq.ft",
          }),
          taxDetails: expect.objectContaining({
            taxType: "GST",
            taxRate: 18,
            totalTax: 52200,
            cgst: 26100,
            sgst: 26100,
            igst: 0,
          }),
          paymentDetails: expect.objectContaining({
            status: "Partial", method: "razorpay",
            transactionId: "pay_dynamic_123", amountPaid: 100000, balanceDue: 242200,
          }),
        }),
        invoice.contact,
        null,
        expect.objectContaining({ tenant, currency: "INR", locale: "en-IN" }),
      );
    } finally {
      renderSpy.mockRestore();
    }
  });
});

describe("POST /api/billing/public/confirm-payment - payment-link statuses", () => {
  test("verified paid callback repairs a previously paid invoice's unpaid visit", async () => {
    const secret = "test-callback-secret";
    const creds = vi.spyOn(requireCJS("../../lib/tenantPaymentGateway"), "getTenantRazorpayCreds")
      .mockResolvedValue({ keySecret: secret });
    const event = vi.spyOn(requireCJS("../../lib/eventBus"), "emitEvent").mockResolvedValue();
    try {
      prisma.payment.findFirst.mockResolvedValue({
        id: 77, invoiceId: 55, tenantId: 1, gatewayId: "pay_visit", status: "SUCCESS", metadata: "{}",
      });
      prisma.invoice.findFirst.mockResolvedValue({ id: 55, tenantId: 1, visitId: 99, status: "PAID" });
      prisma.visit.updateMany.mockResolvedValue({ count: 1 });
      const signature = requireCJS("node:crypto").createHmac("sha256", secret)
        .update("plink_visit|ref|paid|pay_visit").digest("hex");
      const res = await request(makeApp()).post("/api/billing/public/confirm-payment").send({
        razorpay_payment_link_id: "plink_visit", razorpay_payment_link_reference_id: "ref",
        razorpay_payment_link_status: "paid", razorpay_payment_id: "pay_visit", razorpay_signature: signature,
      });
      expect(res.status).toBe(200);
      expect(prisma.visit.updateMany).toHaveBeenCalledWith({
        where: { id: 99, tenantId: 1, paymentStatus: { not: "paid" } }, data: { paymentStatus: "paid" },
      });
      expect(event).toHaveBeenCalledWith("visit.paid", { visitId: 99, paymentStatus: "paid" }, 1);
    } finally {
      event.mockRestore();
      creds.mockRestore();
    }
  });

  test("reconciles a successful plot payment and returns the remaining installment balance", async () => {
    const payment = {
      id: 900,
      tenantId: 1,
      invoiceId: null,
      gateway: "razorpay",
      gatewayId: "plink_plot_501",
      status: "PENDING",
      amount: 1,
      currency: "INR",
      metadata: JSON.stringify({
        kind: "plot-booking-payment",
        plotBookingId: 501,
        plinkId: "plink_plot_501",
      }),
    };
    prisma.payment.findFirst
      .mockResolvedValueOnce(payment)
      .mockResolvedValueOnce({
        amount: 1,
        currency: "INR",
        metadata: payment.metadata,
      });
    prisma.payment.update.mockResolvedValue({ ...payment, status: "SUCCESS" });
    prisma.$queryRaw.mockResolvedValue([{ amountPaid: 1 }]);
    prisma.plotBooking.findFirst.mockResolvedValue({
      id: 501,
      tenantId: 1,
      contactId: 61,
      plotSiteId: 30,
      invoiceId: null,
      totalAmount: 200000,
      amountPaid: 0,
      balance: 200000,
      paymentStatus: "UNPAID",
    });
    prisma.contact.findFirst.mockResolvedValue({
      id: 61,
      name: "sadab",
      email: "sadab@example.com",
      phone: "9000000000",
    });
    prisma.plotSite.findFirst.mockResolvedValue({
      id: 30,
      name: "Marathahalli",
      plotNumber: "10",
    });
    prisma.invoice.create.mockImplementation(async ({ data }) => ({ id: 701, ...data }));

    const res = await request(makeApp())
      .post("/api/billing/public/confirm-payment")
      .send({
        razorpay_payment_link_id: "plink_plot_501",
        razorpay_payment_link_reference_id: "plot-booking-501",
        razorpay_payment_link_status: "paid",
        razorpay_payment_id: "pay_plot_501",
      });

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      ok: true,
      amountPaid: 1,
      totalDue: 200000,
      balanceDue: 199999,
      currency: "INR",
    });
    expect(prisma.plotBroker.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { tenantId: 1, isActive: true },
    }));
    expect(prisma.plotBooking.update).toHaveBeenCalledWith({
      where: { id: 501 },
      data: {
        amountPaid: 1,
        balance: 199999,
        paymentStatus: "PARTIAL",
      },
    });
    expect(prisma.invoice.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        contactId: 61,
        amount: 200000,
        amountPaid: 1,
        balance: 199999,
        status: "UNPAID",
        tenantId: 1,
      }),
    });
    expect(prisma.payment.update).toHaveBeenCalledWith({
      where: { id: 900 },
      data: { invoiceId: 701 },
    });
  });

  test("Razorpay partially_paid callback is reconciled as a successful payment", async () => {
    const payment = {
      id: 901,
      tenantId: 1,
      invoiceId: null,
      gateway: "razorpay",
      gatewayId: "plink_partial_123",
      status: "PENDING",
      amount: 5000,
      currency: "INR",
      metadata: JSON.stringify({
        mode: "payment_link",
        plinkId: "plink_partial_123",
      }),
    };
    prisma.payment.findFirst
      .mockResolvedValueOnce(payment)
      .mockResolvedValueOnce({
        amount: 5000,
        currency: "INR",
        metadata: payment.metadata,
      });
    prisma.payment.update.mockResolvedValue({ ...payment, status: "SUCCESS" });

    const app = makeApp();
    const res = await request(app)
      .post("/api/billing/public/confirm-payment")
      .send({
        razorpay_payment_link_id: "plink_partial_123",
        razorpay_payment_link_reference_id: "quote-10",
        razorpay_payment_link_status: "partially_paid",
        razorpay_payment_id: "pay_partial_123",
      });

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      ok: true,
      plinkId: "plink_partial_123",
      amountPaid: 5000,
      currency: "INR",
    });
    expect(prisma.payment.update).toHaveBeenCalledWith({
      where: { id: 901 },
      data: expect.objectContaining({
        status: "SUCCESS",
        metadata: expect.stringContaining(
          '"razorpayPaymentId":"pay_partial_123"',
        ),
      }),
    });
  });

  test("second payment on same quote link creates a new transaction instead of overwriting the advance", async () => {
    prisma.paymentGatewayConfig.findFirst.mockResolvedValue(null);
    const firstPayment = {
      id: 901,
      tenantId: 1,
      invoiceId: 17,
      contactId: 33,
      description: "Quote #21 ? 50% advance payment",
      gateway: "razorpay",
      gatewayId: "pay_advance_1l",
      status: "SUCCESS",
      amount: 100000,
      currency: "INR",
      metadata: JSON.stringify({
        type: "travel-quote-advance",
        mode: "payment_link",
        plinkId: "plink_quote_21",
        razorpayPaymentId: "pay_advance_1l",
        quoteId: 21,
        travelInvoiceId: 17,
      }),
    };
    const balancePayment = {
      id: 902,
      tenantId: 1,
      invoiceId: 17,
      contactId: 33,
      description: firstPayment.description,
      gateway: "razorpay",
      gatewayId: "pay_balance_rest",
      status: "SUCCESS",
      amount: 98257.15,
      currency: "INR",
      metadata: JSON.stringify({
        type: "travel-quote-advance",
        mode: "payment_link",
        plinkId: "plink_quote_21",
        razorpayPaymentId: "pay_balance_rest",
        quoteId: 21,
        travelInvoiceId: 17,
      }),
    };

    prisma.payment.findFirst
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(firstPayment)
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(balancePayment);
    prisma.payment.create.mockResolvedValue(balancePayment);
    prisma.payment.aggregate.mockResolvedValue({ _sum: { amount: 198257.15 } });
    prisma.travelQuote.findFirst.mockResolvedValue({
      id: 21,
      totalAmount: 198257.15,
      status: "advance_paid",
      contactId: 33,
      subBrand: "rfu",
    });
    prisma.payment.findMany.mockResolvedValue([
      { amount: 100000 },
      { amount: 98257.15 },
    ]);
    prisma.travelInvoice.findFirst
      .mockResolvedValueOnce({
        id: 17,
        tenantId: 1,
        totalAmount: 198257.15,
        status: "Partial",
      })
      .mockResolvedValueOnce({
        id: 17,
        totalAmount: 198257.15,
        invoiceNum: "TINV-2026-0017",
      })
      .mockResolvedValueOnce({
        id: 17,
        totalAmount: 198257.15,
        invoiceNum: "TINV-2026-0017",
      });

    const res = await request(makeApp())
      .post("/api/billing/public/confirm-payment")
      .send({
        razorpay_payment_link_id: "plink_quote_21",
        razorpay_payment_link_reference_id: "quote-21",
        razorpay_payment_link_status: "paid",
        razorpay_payment_id: "pay_balance_rest",
      });

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      ok: true,
      amountPaid: 98257.15,
      totalDue: 198257.15,
      balanceDue: 0,
      invoiceNum: "TINV-2026-0017",
    });
    expect(prisma.payment.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        gatewayId: "pay_balance_rest",
        status: "SUCCESS",
        invoiceId: 17,
        amount: 0,
      }),
    });
    expect(prisma.payment.update).toHaveBeenCalledWith({
      where: { id: 902 },
      data: expect.objectContaining({
        invoiceId: 17,
        amount: 98257.15,
        metadata: expect.stringContaining('"travelInvoiceId":17'),
      }),
    });
    expect(prisma.travelInvoice.update).toHaveBeenCalledWith({
      where: { id: 17 },
      data: expect.objectContaining({ status: "Paid" }),
    });
    expect(prisma.travelQuote.update).toHaveBeenCalledWith({
      where: { id: 21 },
      data: { status: "fully_paid" },
    });
  });

  test("non-complete Razorpay payment-link status is still rejected", async () => {
    const app = makeApp();
    const res = await request(app)
      .post("/api/billing/public/confirm-payment")
      .send({
        razorpay_payment_link_id: "plink_partial_123",
        razorpay_payment_link_status: "created",
      });

    expect(res.status).toBe(400);
    expect(res.body.error).toBe("Payment not completed");
    expect(prisma.payment.findFirst).not.toHaveBeenCalled();
  });
});

// ─── POST / — Invoice creation (validation contract) ───────────────

describe("POST /api/billing — create invoice (#158 #177 #198)", () => {
  test("custom role with invoices.write can create an invoice", async () => {
    const futureDate = new Date(Date.now() + 7 * 86400000).toISOString();
    prisma.tenant.findUnique.mockResolvedValue({
      id: 1,
      vertical: "wellness",
      defaultCurrency: "INR",
    });
    prisma.patient.findFirst.mockResolvedValue({
      id: 15,
      name: "Priya Sharma",
      email: "priya@example.in",
      phone: "+919876543210",
      gst: null,
      contactId: 88,
    });
    prisma.contact.findFirst.mockResolvedValue({ id: 88 });
    prisma.service.findMany.mockResolvedValue([
      {
        id: 21,
        name: "Skin consultation",
        basePrice: 1500,
        discountedPrice: null,
      },
    ]);
    prisma.invoice.create.mockResolvedValue({
      id: 1003,
      invoiceNum: "INV-CUSTOM-ROLE",
      amount: 1500,
      currency: "INR",
      dueDate: new Date(futureDate),
      contactId: 88,
      patientId: 15,
      tenantId: 1,
      status: "UNPAID",
    });
    const res = await request(makeApp({
      role: "USER",
      vertical: "wellness",
      permissions: ["invoices.write"],
    }))
      .post("/api/billing")
      .send({
        dueDate: futureDate,
        patientId: 15,
        lineItems: [{ type: "service", itemId: 21, quantity: 1 }],
      });

    expect(res.status).toBe(201);
    expect(prisma.invoice.create).toHaveBeenCalledTimes(1);
    expect(prisma.invoice.create.mock.calls[0][0].data).toMatchObject({
      amount: 1500,
      contactId: 88,
      patientId: 15,
      tenantId: 1,
    });
  });

  test.each(['USD', 'EUR', 'INR'])("happy path preserves tenant currency %s", async (currency) => {
    prisma.tenant.findUnique.mockResolvedValue({ defaultCurrency: currency });
    const futureDate = new Date(Date.now() + 7 * 86400000).toISOString();
    prisma.invoice.create.mockResolvedValue({
      id: 1001,
      invoiceNum: "INV-ABC123",
      amount: 250,
      dueDate: new Date(futureDate),
      contactId: 42,
      tenantId: 1,
      status: "UNPAID",
    });
    const app = makeApp();
    const res = await request(app)
      .post("/api/billing")
      .send({ amount: 250, dueDate: futureDate, contactId: 42 });
    expect(res.status).toBe(201);
    expect(prisma.invoice.create).toHaveBeenCalledTimes(1);
    const createArgs = prisma.invoice.create.mock.calls[0][0];
    expect(createArgs.data.amount).toBe(250);
    expect(createArgs.data.contactId).toBe(42);
    expect(createArgs.data.tenantId).toBe(1);
    expect(createArgs.data.currency).toBe(currency);
    expect(createArgs.data.invoiceNum).toMatch(/^INV-/);
  });

  test.each(['PAID', 'OVERDUE'])("Generic CRM creation saves requested %s status", async (status) => {
    const dueDate = new Date(Date.now() + 7 * 86400000).toISOString();
    prisma.tenant.findUnique.mockResolvedValue({ defaultCurrency: 'INR' });
    prisma.invoice.create.mockResolvedValue({ id: 1002, amount: 250, status });
    const res = await request(makeApp()).post('/api/billing').send({ amount: 250, dueDate, contactId: 42, status });
    expect(res.status).toBe(201);
    expect(prisma.invoice.create.mock.calls[0][0].data).toMatchObject({ status });
    expect(prisma.invoice.create.mock.calls[0][0].data.paidAt instanceof Date).toBe(status === 'PAID');
  });

  test('Generic CRM rejects an unsupported invoice status', async () => {
    const dueDate = new Date(Date.now() + 7 * 86400000).toISOString();
    const res = await request(makeApp()).post('/api/billing').send({ amount: 250, dueDate, contactId: 42, status: 'VOIDED' });
    expect(res.status).toBe(400);
    expect(res.body.code).toBe('INVALID_STATUS');
    expect(prisma.invoice.create).not.toHaveBeenCalled();
  });

  test("uses the tenant currency by default and accepts an explicit invoice currency", async () => {
    const futureDate = new Date(Date.now() + 7 * 86400000).toISOString();
    prisma.tenant.findUnique.mockResolvedValue({ defaultCurrency: "INR" });
    prisma.invoice.create.mockResolvedValue({ id: 1, amount: 250, currency: "INR" });
    const app = makeApp();
    const payload = { amount: 250, dueDate: futureDate, contactId: 42 };

    expect((await request(app).post("/api/billing").send(payload)).status).toBe(201);
    expect(prisma.invoice.create.mock.calls[0][0].data.currency).toBe("INR");

    expect((await request(app).post("/api/billing").send({ ...payload, currency: "USD" })).status).toBe(201);
    expect(prisma.invoice.create.mock.calls[1][0].data.currency).toBe("USD");
  });

  test("amount ≤ 0 → 400 INVALID_AMOUNT", async () => {
    const app = makeApp();
    const futureDate = new Date(Date.now() + 86400000).toISOString();
    const res = await request(app)
      .post("/api/billing")
      .send({ amount: 0, dueDate: futureDate, contactId: 42 });
    expect(res.status).toBe(400);
    expect(res.body.code).toBe("INVALID_AMOUNT");
    expect(prisma.invoice.create).not.toHaveBeenCalled();
  });

  test("amount > 1e10 → 400 AMOUNT_TOO_HIGH", async () => {
    const app = makeApp();
    const futureDate = new Date(Date.now() + 86400000).toISOString();
    const res = await request(app)
      .post("/api/billing")
      .send({ amount: 1e11, dueDate: futureDate, contactId: 42 });
    expect(res.status).toBe(400);
    expect(res.body.code).toBe("AMOUNT_TOO_HIGH");
  });

  test("sub-paise precision → 400 INVALID_AMOUNT_PRECISION (#198)", async () => {
    const app = makeApp();
    const futureDate = new Date(Date.now() + 86400000).toISOString();
    const res = await request(app)
      .post("/api/billing")
      .send({ amount: 123.456789, dueDate: futureDate, contactId: 42 });
    expect(res.status).toBe(400);
    expect(res.body.code).toBe("INVALID_AMOUNT_PRECISION");
  });

  test("dueDate missing → 400 INVALID_DUE_DATE", async () => {
    const app = makeApp();
    const res = await request(app)
      .post("/api/billing")
      .send({ amount: 100, contactId: 42 });
    expect(res.status).toBe(400);
    expect(res.body.code).toBe("INVALID_DUE_DATE");
  });

  test("dueDate in the past → 400 DUE_DATE_IN_PAST", async () => {
    const app = makeApp();
    const pastDate = new Date(Date.now() - 7 * 86400000).toISOString();
    const res = await request(app)
      .post("/api/billing")
      .send({ amount: 100, dueDate: pastDate, contactId: 42 });
    expect(res.status).toBe(400);
    expect(res.body.code).toBe("DUE_DATE_IN_PAST");
  });

  test("contactId missing → 400 CONTACT_REQUIRED", async () => {
    const app = makeApp();
    const futureDate = new Date(Date.now() + 86400000).toISOString();
    const res = await request(app)
      .post("/api/billing")
      .send({ amount: 100, dueDate: futureDate });
    expect(res.status).toBe(400);
    expect(res.body.code).toBe("CONTACT_REQUIRED");
  });

  test("wellness invoice derives amount from catalog items and stores customer snapshot", async () => {
    const futureDate = new Date(Date.now() + 7 * 86400000).toISOString();
    prisma.patient.findFirst.mockResolvedValue({
      id: 15,
      name: "Priya Sharma",
      email: "priya@example.in",
      phone: "+919876543210",
      gst: null,
      contactId: null,
    });
    prisma.visit.findFirst.mockResolvedValue({ id: 44 });
    prisma.service.findMany.mockResolvedValue([
      {
        id: 21,
        name: "Skin consultation",
        basePrice: 1500,
        discountedPrice: null,
      },
    ]);
    prisma.contact.create.mockResolvedValue({ id: 88 });
    prisma.invoice.create.mockResolvedValue({
      id: 1002,
      invoiceNum: "INV-WELLNESS",
      amount: 3750,
      dueDate: new Date(futureDate),
      contactId: 88,
      patientId: 15,
      tenantId: 1,
      status: "UNPAID",
    });

    const res = await request(makeApp({ vertical: "wellness" }))
      .post("/api/billing")
      .send({
        dueDate: futureDate,
        patientId: 15,
        visitId: 44,
        customerName: "Priya Sharma",
        customerEmail: "priya@example.in",
        customerPhone: "+919876543210",
        billingAddress: "12 Clinic Road",
        shippingAddress: "12 Clinic Road",
        paymentMode: "upi",
        lineItems: [{ type: "service", itemId: 21, quantity: 2.5 }],
      });

    expect(res.status).toBe(201);
    const createArgs = prisma.invoice.create.mock.calls[0][0];
    expect(createArgs.data).toMatchObject({
      amount: 3750,
      contactId: 88,
      patientId: 15,
      visitId: 44,
      customerName: "Priya Sharma",
      customerEmail: "priya@example.in",
      paymentMode: "upi",
      billingAddress: "12 Clinic Road",
    });
    expect(JSON.parse(createArgs.data.lineItemsJson)).toEqual([
      expect.objectContaining({
        type: "service",
        itemId: 21,
        name: "Skin consultation",
        quantity: 2.5,
        unitPrice: 1500,
        amount: 3750,
      }),
    ]);
  });

  test("wellness invoice tax is included in the persisted total", async () => {
    const futureDate = new Date(Date.now() + 7 * 86400000).toISOString();
    prisma.patient.findFirst.mockResolvedValue({
      id: 15,
      name: "Priya Sharma",
      email: null,
      phone: null,
      gst: null,
      contactId: null,
    });
    prisma.contact.create.mockResolvedValue({ id: 88 });
    prisma.service.findMany.mockResolvedValue([
      { id: 21, name: "Skin consultation", basePrice: 1000, discountedPrice: null },
    ]);
    prisma.invoice.create.mockImplementation(({ data }) =>
      Promise.resolve({ id: 1004, ...data }),
    );

    const res = await request(makeApp({ vertical: "wellness" }))
      .post("/api/billing")
      .send({
        dueDate: futureDate,
        patientId: 15,
        taxPercent: 5,
        lineItems: [{ type: "service", itemId: 21, quantity: 1 }],
      });

    expect(res.status).toBe(201);
    const { data } = prisma.invoice.create.mock.calls[0][0];
    expect(data.amount).toBe(1050);
    expect(JSON.parse(data.lineItemsJson)).toEqual([
      expect.objectContaining({ type: "service", amount: 1000 }),
      expect.objectContaining({ type: "tax", taxPercent: 5, amount: 50 }),
    ]);
  });

  test("coupon discount is calculated from the taxable amount", async () => {
    const futureDate = new Date(Date.now() + 7 * 86400000).toISOString();
    const coupon = {
      id: 51,
      code: "SAVE10",
      isActive: true,
      discountType: "PERCENT",
      discountValue: 10,
      serviceIds: null,
      validFrom: null,
      validUntil: null,
      maxRedemptions: null,
      redemptionCount: 0,
    };
    prisma.patient.findFirst.mockResolvedValue({
      id: 15,
      name: "Priya Sharma",
      email: null,
      phone: null,
      gst: null,
      contactId: null,
    });
    prisma.contact.create.mockResolvedValue({ id: 88 });
    prisma.service.findMany.mockResolvedValue([
      { id: 21, name: "Skin consultation", basePrice: 1000, discountedPrice: null },
    ]);
    prisma.coupon.findMany.mockResolvedValue([coupon]);
    prisma.coupon.findFirst.mockResolvedValue(coupon);
    prisma.coupon.update.mockResolvedValue({ ...coupon, redemptionCount: 1 });
    prisma.invoice.create.mockImplementation(({ data }) =>
      Promise.resolve({ id: 1005, ...data }),
    );

    const res = await request(makeApp({ vertical: "wellness" }))
      .post("/api/billing")
      .send({
        dueDate: futureDate,
        patientId: 15,
        taxPercent: 4,
        paymentAllocations: [{ mode: "upi", amount: 936 }],
        lineItems: [
          { type: "service", itemId: 21, quantity: 1 },
          { type: "coupon", itemId: 51, quantity: 1 },
        ],
      });

    expect(res.status).toBe(201);
    const { data } = prisma.invoice.create.mock.calls[0][0];
    const lines = JSON.parse(data.lineItemsJson);
    expect(data.amount).toBe(936);
    expect(data.amountPaid).toBe(936);
    expect(data.balance).toBe(0);
    expect(lines).toEqual(expect.arrayContaining([
      expect.objectContaining({ type: "tax", taxPercent: 4, amount: 40 }),
      expect.objectContaining({ type: "coupon", amount: -104, discount: 104 }),
    ]));
    expect(prisma.coupon.update).toHaveBeenCalledWith({
      where: { id: 51 },
      data: { redemptionCount: { increment: 1 } },
    });
    expect(prisma.payment.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ amount: 936, metadata: expect.any(String) }),
    }));
  });

  test("wellness invoice rejects tax rates outside its supported range", async () => {
    const futureDate = new Date(Date.now() + 7 * 86400000).toISOString();
    const res = await request(makeApp({ vertical: "wellness" }))
      .post("/api/billing")
      .send({ dueDate: futureDate, patientId: 15, taxPercent: 100.01 });

    expect(res.status).toBe(400);
    expect(res.body.code).toBe("INVALID_TAX_PERCENT");
    expect(prisma.invoice.create).not.toHaveBeenCalled();
  });

  test("wellness line amount is calculated from the normalized stored precision", async () => {
    const futureDate = new Date(Date.now() + 7 * 86400000).toISOString();
    prisma.patient.findFirst.mockResolvedValue({
      id: 15,
      name: "Priya Sharma",
      email: null,
      phone: null,
      gst: null,
      contactId: 88,
    });
    prisma.contact.findFirst.mockResolvedValue({ id: 88 });
    prisma.service.findMany.mockResolvedValue([
      {
        id: 21,
        name: "Skin consultation",
        basePrice: 10.005,
        discountedPrice: null,
      },
    ]);
    prisma.invoice.create.mockImplementation(({ data }) =>
      Promise.resolve({ id: 1003, ...data }),
    );

    const res = await request(makeApp({ vertical: "wellness" }))
      .post("/api/billing")
      .send({
        dueDate: futureDate,
        patientId: 15,
        lineItems: [{ type: "service", itemId: 21, quantity: 1.2345 }],
      });

    expect(res.status).toBe(201);
    const createArgs = prisma.invoice.create.mock.calls[0][0];
    const [line] = JSON.parse(createArgs.data.lineItemsJson);
    expect(line).toMatchObject({
      quantity: 1.235,
      unitPrice: 10.01,
      amount: 12.36,
    });
    expect(createArgs.data.amount).toBe(12.36);
    expect(line.amount).toBe(
      Math.round(line.quantity * line.unitPrice * 100) / 100,
    );
  });

  test("wellness invoice rejects ambiguous contact matches instead of linking arbitrarily", async () => {
    const futureDate = new Date(Date.now() + 7 * 86400000).toISOString();
    prisma.patient.findFirst.mockResolvedValue({
      id: 15,
      name: "Priya Sharma",
      email: "priya@example.in",
      phone: "+919876543210",
      gst: null,
      contactId: null,
    });
    prisma.service.findMany.mockResolvedValue([
      {
        id: 21,
        name: "Skin consultation",
        basePrice: 1500,
        discountedPrice: null,
      },
    ]);
    prisma.contact.findMany.mockResolvedValue([{ id: 88 }, { id: 99 }]);

    const res = await request(makeApp({ vertical: "wellness" }))
      .post("/api/billing")
      .send({
        dueDate: futureDate,
        patientId: 15,
        lineItems: [{ type: "service", itemId: 21, quantity: 1 }],
      });

    expect(res.status).toBe(409);
    expect(res.body.code).toBe("AMBIGUOUS_CONTACT_MATCH");
    expect(prisma.contact.create).not.toHaveBeenCalled();
    expect(prisma.invoice.create).not.toHaveBeenCalled();
    expect(prisma.contact.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ tenantId: 1, deletedAt: null }),
        orderBy: { id: "asc" },
      }),
    );
  });

  test("wellness invoice uses the persisted final visit bill over the catalogue price", async () => {
    const futureDate = new Date(Date.now() + 7 * 86400000).toISOString();
    prisma.patient.findFirst.mockResolvedValue({
      id: 15,
      name: "Priya Sharma",
      email: "priya@example.in",
      phone: "+919876543210",
      gst: null,
      contactId: null,
    });
    prisma.visit.findFirst.mockResolvedValue({
      id: 44,
      serviceId: 21,
      amountCharged: 5000,
    });
    prisma.service.findMany.mockResolvedValue([
      {
        id: 21,
        name: "Skin consultation",
        basePrice: 4500,
        discountedPrice: null,
      },
    ]);
    prisma.contact.findFirst.mockResolvedValue(null);
    prisma.contact.create.mockResolvedValue({ id: 88 });
    prisma.invoice.create.mockResolvedValue({
      id: 1003,
      invoiceNum: "INV-WELLNESS-FINAL-BILL",
      amount: 5000,
      dueDate: new Date(futureDate),
      contactId: 88,
      patientId: 15,
      tenantId: 1,
      status: "UNPAID",
    });

    const res = await request(makeApp({ vertical: "wellness" }))
      .post("/api/billing")
      .send({
        dueDate: futureDate,
        patientId: 15,
        visitId: 44,
        customerName: "Priya Sharma",
        customerEmail: "priya@example.in",
        customerPhone: "+919876543210",
        paymentMode: "upi",
        lineItems: [
          { type: "service", itemId: 21, quantity: 1, unitPrice: 4500 },
        ],
      });

    expect(res.status).toBe(201);
    const createArgs = prisma.invoice.create.mock.calls[0][0];
    expect(createArgs.data.amount).toBe(5000);
    expect(JSON.parse(createArgs.data.lineItemsJson)).toEqual([
      expect.objectContaining({
        type: "service",
        itemId: 21,
        unitPrice: 5000,
        amount: 5000,
      }),
    ]);
  });

  test("wellness invoice rejects a final bill that fixed-precision line items cannot represent", async () => {
    const futureDate = new Date(Date.now() + 7 * 86400000).toISOString();
    prisma.patient.findFirst.mockResolvedValue({
      id: 15,
      name: "Priya Sharma",
      email: null,
      phone: null,
      gst: null,
      contactId: 88,
    });
    prisma.visit.findFirst.mockResolvedValue({
      id: 44,
      serviceId: 21,
      amountCharged: 100,
    });
    prisma.service.findMany.mockResolvedValue([
      {
        id: 21,
        name: "Skin consultation",
        basePrice: 50,
        discountedPrice: null,
      },
    ]);

    const res = await request(makeApp({ vertical: "wellness" }))
      .post("/api/billing")
      .send({
        dueDate: futureDate,
        patientId: 15,
        visitId: 44,
        lineItems: [
          { type: "service", itemId: 21, quantity: 3, unitPrice: 50 },
        ],
      });

    expect(res.status).toBe(400);
    expect(res.body.code).toBe("FINAL_BILL_RECONCILIATION_FAILED");
    expect(prisma.invoice.create).not.toHaveBeenCalled();
  });

  test("wellness invoice never replaces a zero final visit bill with the catalogue price", async () => {
    const futureDate = new Date(Date.now() + 7 * 86400000).toISOString();
    prisma.patient.findFirst.mockResolvedValue({
      id: 15,
      name: "Priya Sharma",
      email: null,
      phone: null,
      gst: null,
      contactId: 88,
    });
    prisma.visit.findFirst.mockResolvedValue({
      id: 44,
      serviceId: 21,
      amountCharged: 0,
    });
    prisma.service.findMany.mockResolvedValue([
      {
        id: 21,
        name: "Skin consultation",
        basePrice: 1500,
        discountedPrice: null,
      },
    ]);

    const res = await request(makeApp({ vertical: "wellness" }))
      .post("/api/billing")
      .send({
        dueDate: futureDate,
        patientId: 15,
        visitId: 44,
        lineItems: [
          { type: "service", itemId: 21, quantity: 1, unitPrice: 1500 },
        ],
      });

    expect(res.status).toBe(400);
    expect(res.body.code).toBe("INVALID_AMOUNT");
    expect(prisma.invoice.create).not.toHaveBeenCalled();
  });
});

describe("PUT /api/billing/:id/void — custom-role authorization and reason", () => {
  test.each(["invoices.update", "invoices.delete"])(
    "allows a Wellness custom role with %s to void with a reason",
    async (permission) => {
      const reason = "Customer requested cancellation";
      prisma.invoice.findFirst.mockResolvedValue({
        id: 17,
        invoiceNum: "INV-VOID-17",
        amount: 900,
        status: "UNPAID",
        tenantId: 1,
      });
      prisma.invoice.update.mockResolvedValue({
        id: 17,
        invoiceNum: "INV-VOID-17",
        amount: 900,
        status: "VOIDED",
        tenantId: 1,
      });

      const res = await request(makeApp({
        role: "USER",
        vertical: "wellness",
        permissions: [permission],
      }))
        .put("/api/billing/17/void")
        .send({ reason });

      expect(res.status).toBe(200);
      expect(res.body.status).toBe("VOIDED");
      expect(prisma.invoice.update).toHaveBeenCalledWith(expect.objectContaining({
        where: { id: 17 },
        data: { status: "VOIDED" },
      }));
      expect(prisma.auditLog.create).toHaveBeenCalledWith(expect.objectContaining({
        data: expect.objectContaining({
          action: "VOID",
          entity: "Invoice",
          details: expect.stringContaining(reason),
        }),
      }));
    },
  );

  test("allows a permitted custom role to void a paid invoice within the five-day window without changing its payment record", async () => {
    const reason = "Invoice issued in error";
    prisma.invoice.findFirst.mockResolvedValue({
      id: 18,
      invoiceNum: "INV-PAID-18",
      amount: 1200,
      status: "PAID",
      paidAt: new Date(Date.now() - (4 * 24 + 23) * 60 * 60 * 1000),
      tenantId: 1,
    });
    prisma.invoice.update.mockResolvedValue({
      id: 18,
      invoiceNum: "INV-PAID-18",
      amount: 1200,
      status: "VOIDED",
      tenantId: 1,
    });

    const res = await request(makeApp({
      role: "USER",
      vertical: "wellness",
      permissions: ["invoices.update"],
    }))
      .put("/api/billing/18/void")
      .send({ reason });

    expect(res.status).toBe(200);
    expect(res.body.status).toBe("VOIDED");
    expect(prisma.invoice.update).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: 18 },
      data: { status: "VOIDED" },
    }));
    expect(prisma.payment.update).not.toHaveBeenCalled();
    expect(prisma.auditLog.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ details: expect.stringContaining(reason) }),
    }));
  });

  test("rejects paid invoices after the five-day void window", async () => {
    prisma.invoice.findFirst.mockResolvedValue({
      id: 19,
      status: "PAID",
      paidAt: new Date(Date.now() - (5 * 24 + 1) * 60 * 60 * 1000),
      tenantId: 1,
    });

    const res = await request(makeApp({
      role: "USER",
      vertical: "wellness",
      permissions: ["invoices.update"],
    }))
      .put("/api/billing/19/void")
      .send({ reason: "Invoice issued in error" });

    expect(res.status).toBe(409);
    expect(res.body.code).toBe("INVOICE_VOID_WINDOW_EXPIRED");
    expect(prisma.invoice.update).not.toHaveBeenCalled();
  });

  test("uses the successful payment timestamp when the invoice paidAt is missing", async () => {
    prisma.invoice.findFirst.mockResolvedValue({
      id: 20,
      status: "PAID",
      paidAt: null,
      tenantId: 1,
    });
    prisma.payment.findFirst.mockResolvedValue({
      paidAt: new Date(Date.now() - 2 * 60 * 60 * 1000),
      createdAt: new Date(Date.now() - 2 * 60 * 60 * 1000),
    });
    prisma.invoice.update.mockResolvedValue({ id: 20, status: "VOIDED" });

    const res = await request(makeApp({
      role: "USER",
      vertical: "wellness",
      permissions: ["invoices.update"],
    }))
      .put("/api/billing/20/void")
      .send({ reason: "Invoice issued in error" });

    expect(res.status).toBe(200);
    expect(prisma.payment.findFirst).toHaveBeenCalledWith(expect.objectContaining({
      where: { invoiceId: 20, tenantId: 1, status: "SUCCESS" },
    }));
  });

  test("rejects paid invoices when no trustworthy payment timestamp exists", async () => {
    prisma.invoice.findFirst.mockResolvedValue({
      id: 21,
      status: "PAID",
      paidAt: null,
      tenantId: 1,
    });
    prisma.payment.findFirst.mockResolvedValue(null);

    const res = await request(makeApp({
      role: "USER",
      vertical: "wellness",
      permissions: ["invoices.update"],
    }))
      .put("/api/billing/21/void")
      .send({ reason: "Invoice issued in error" });

    expect(res.status).toBe(409);
    expect(res.body.code).toBe("INVOICE_VOID_WINDOW_UNAVAILABLE");
    expect(prisma.invoice.update).not.toHaveBeenCalled();
  });

  test("rejects a custom role without invoice update/delete permission", async () => {
    const res = await request(makeApp({
      role: "USER",
      vertical: "wellness",
      permissions: ["invoices.read"],
    }))
      .put("/api/billing/17/void")
      .send({ reason: "Customer requested cancellation" });

    expect(res.status).toBe(403);
    expect(res.body.code).toBe("RBAC_DENIED");
    expect(prisma.invoice.findFirst).not.toHaveBeenCalled();
    expect(prisma.invoice.update).not.toHaveBeenCalled();
  });

  test("requires a meaningful reason before changing invoice status", async () => {
    prisma.invoice.findFirst.mockResolvedValue({
      id: 17,
      status: "UNPAID",
      tenantId: 1,
    });

    const res = await request(makeApp({
      role: "USER",
      vertical: "wellness",
      permissions: ["invoices.update"],
    }))
      .put("/api/billing/17/void")
      .send({ reason: "   " });

    expect(res.status).toBe(400);
    expect(res.body.code).toBe("INVALID_VOID_REASON");
    expect(prisma.invoice.update).not.toHaveBeenCalled();
  });
});

describe("billing response vertical isolation", () => {
  test("wellness invoice hydration keeps imported mixed payments separate from generated service lines", async () => {
    const importedLineItemsJson = JSON.stringify({
      source: { Cash: "6,200", UPI: "75", "Customer Name": "Dipika" },
    });
    const storedInvoice = {
      id: 2145,
      invoiceNum: "INV-002145",
      amount: 6275,
      amountPaid: 6275,
      status: "PAID",
      tenantId: 1,
      visitId: 2145,
      lineItemsJson: importedLineItemsJson,
      contact: { id: 11, name: "Dipika" },
      deal: null,
    };
    prisma.invoice.findMany.mockResolvedValue([storedInvoice]);
    prisma.visit.findMany.mockResolvedValue([
      {
        id: 2145,
        serviceId: 21,
        amountCharged: 6275,
        couponBreakdown: null,
        service: { id: 21, name: "Dr Consultation", basePrice: 6275 },
      },
    ]);
    prisma.serviceConsumption.findMany.mockResolvedValue([]);
    prisma.payment.findMany.mockResolvedValue([]);

    const res = await request(makeApp({ vertical: "wellness" })).get("/api/billing");

    expect(res.status).toBe(200);
    expect(res.body[0].invoiceNum).toBe("INV-002145");
    expect(JSON.parse(res.body[0].lineItemsJson)).toEqual([
      expect.objectContaining({ type: "service", name: "Dr Consultation" }),
    ]);
    expect(res.body[0].importedPaymentSplit).toEqual({ Cash: "6,200", UPI: "75" });
    expect(storedInvoice.lineItemsJson).toBe(importedLineItemsJson);
  });

  test("wellness visit invoices hydrate service, inventory/drug lines, quantities and payment details", async () => {
    prisma.invoice.findMany.mockResolvedValue([
      {
        id: 22,
        invoiceNum: "INV-WELLNESS",
        amount: 5499,
        status: "PAID",
        tenantId: 1,
        visitId: 232,
        paymentMode: null,
        lineItemsJson: null,
        contact: { id: 7, name: "Faruk Sha" },
        deal: null,
      },
    ]);
    prisma.visit.findMany.mockResolvedValue([
      {
        id: 232,
        serviceId: 385,
        amountCharged: 5499,
        couponBreakdown: null,
        service: { id: 385, name: "Shila Massage Hot Stone Therapy", basePrice: 5000 },
      },
    ]);
    prisma.serviceConsumption.findMany.mockResolvedValue([
      {
        id: 5,
        visitId: 232,
        productName: "Derma Facial Cream",
        qty: 1,
        unitCost: 499,
        usageValue: 499,
        salePrice: 499,
        productId: null,
        drugId: 17,
        unit: "piece",
        productCode: "DF-01",
        transactionType: "Sale",
        sourceType: "PRESCRIPTION",
        prescriptionId: 9,
        prescriptionLine: 0,
      },
    ]);
    prisma.payment.findMany.mockResolvedValue([
      {
        id: 77,
        invoiceId: 22,
        amount: 5499,
        currency: "INR",
        gateway: "razorpay",
        gatewayId: "pay_123",
        status: "SUCCESS",
        paidAt: new Date("2026-09-30T10:00:00.000Z"),
        createdAt: new Date("2026-09-30T10:00:00.000Z"),
        metadata: JSON.stringify({ paymentMode: "upi" }),
      },
    ]);

    const res = await request(makeApp({ vertical: "wellness" })).get(
      "/api/billing",
    );

    expect(res.status).toBe(200);
    expect(res.body[0].paymentMode).toBe("upi");
    expect(res.body[0].paymentDetails[0]).toMatchObject({
      gateway: "razorpay",
      status: "SUCCESS",
      paymentMode: "upi",
    });
    expect(JSON.parse(res.body[0].lineItemsJson)).toEqual([
      expect.objectContaining({
        type: "service",
        name: "Shila Massage Hot Stone Therapy",
        quantity: 1,
        amount: 5000,
      }),
      expect.objectContaining({
        type: "drug",
        name: "Derma Facial Cream",
        quantity: 1,
        unit: "piece",
        amount: 499,
        sourceType: "PRESCRIPTION",
      }),
    ]);
    expect(prisma.serviceConsumption.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { tenantId: 1, visitId: { in: [232] }, isActive: true },
    }));
  });

  test("wellness invoice reads preserve an existing historical line-item snapshot", async () => {
    const historicalSnapshot = [
      { type: "service", itemId: 21, name: "Historical service", quantity: 1, unitPrice: 1000, amount: 1000 },
      { type: "tax", name: "Tax (4%)", quantity: 1, unitPrice: 40, amount: 40, taxPercent: 4 },
      { type: "coupon", itemId: 51, name: "Coupon SAVE10", quantity: 1, unitPrice: -104, amount: -104, discount: 104 },
    ];
    prisma.invoice.findMany.mockResolvedValue([
      {
        id: 23,
        invoiceNum: "INV-HISTORICAL",
        amount: 936,
        status: "PAID",
        tenantId: 1,
        visitId: 233,
        lineItemsJson: JSON.stringify(historicalSnapshot),
        contact: { id: 8, name: "Historical Patient" },
        deal: null,
      },
    ]);
    prisma.visit.findMany.mockResolvedValue([
      {
        id: 233,
        serviceId: 21,
        amountCharged: 2400,
        couponBreakdown: null,
        service: { id: 21, name: "Renamed service", basePrice: 2000 },
      },
    ]);
    prisma.serviceConsumption.findMany.mockResolvedValue([
      {
        id: 6,
        visitId: 233,
        productName: "Later inventory edit",
        qty: 1,
        unitCost: 400,
        usageValue: 400,
      },
    ]);
    prisma.payment.findMany.mockResolvedValue([]);

    const res = await request(makeApp({ vertical: "wellness" })).get("/api/billing");

    expect(res.status).toBe(200);
    expect(res.body[0].amount).toBe(936);
    expect(JSON.parse(res.body[0].lineItemsJson)).toEqual(historicalSnapshot);
  });

  test("generic invoice responses omit travel-only fields", async () => {
    prisma.invoice.findMany.mockResolvedValue([
      {
        id: 1,
        invoiceNum: "INV-GENERIC",
        amount: 100,
        status: "UNPAID",
        dueDate: new Date("2099-01-01"),
        issuedDate: new Date("2026-01-01"),
        tenantId: 1,
        subBrand: "tmc",
        legalEntityCode: "tmc_nexus",
        contact: { id: 7, name: "Acme", subBrand: "tmc" },
        deal: null,
      },
    ]);

    const res = await request(makeApp({ vertical: "generic" })).get(
      "/api/billing",
    );

    expect(res.status).toBe(200);
    expect(res.body[0].subBrand).toBeUndefined();
    expect(res.body[0].legalEntityCode).toBeUndefined();
    expect(res.body[0].contact.subBrand).toBeUndefined();
  });

  test("generic plot invoices include tenant-scoped plot and lot identity", async () => {
    prisma.invoice.findMany.mockResolvedValue([{
      id: 41,
      invoiceNum: "PLOT-ABC12345",
      amount: 250000,
      status: "UNPAID",
      tenantId: 1,
      contact: { id: 7, name: "Plot Customer" },
      deal: null,
    }]);
    prisma.plotInvoiceItem.findMany.mockResolvedValue([{
      invoiceId: 41,
      plotBookingId: 73,
      itemId: 91,
      description: "Green Valley — Plot No. A-101",
    }]);
    prisma.plotSite.findMany.mockResolvedValue([{
      id: 91,
      name: "Green Valley",
      plotNumber: "A-101",
      block: "A",
      referenceCode: "GV-A101",
    }]);
    prisma.plotBooking.findMany.mockResolvedValue([{
      id: 73,
      bookingNumber: "BOOK-00073",
      plotSiteId: 91,
    }]);

    const res = await request(makeApp({ vertical: "generic", tenantId: 1 }))
      .get("/api/billing");

    expect(res.status).toBe(200);
    expect(res.body[0].plotDetails).toEqual({
      plotId: 91,
      plotNumber: "A-101",
      siteName: "Green Valley",
      block: "A",
      referenceCode: "GV-A101",
      bookingId: 73,
      bookingNumber: "BOOK-00073",
      description: "Green Valley — Plot No. A-101",
    });
    expect(prisma.plotInvoiceItem.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { tenantId: 1, invoiceId: { in: [41] }, itemType: "PLOT" },
    }));
    expect(prisma.plotSite.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { tenantId: 1, id: { in: [91] } },
    }));
  });

  test("travel invoice responses retain travel-only fields for the travel CRM", async () => {
    prisma.invoice.findMany.mockResolvedValue([
      {
        id: 2,
        invoiceNum: "INV-TRAVEL",
        amount: 100,
        status: "UNPAID",
        dueDate: new Date("2099-01-01"),
        issuedDate: new Date("2026-01-01"),
        tenantId: 1,
        subBrand: "tmc",
        legalEntityCode: "tmc_nexus",
        contact: { id: 8, name: "Traveller", subBrand: "tmc" },
        deal: null,
      },
    ]);

    const res = await request(makeApp({ vertical: "travel" })).get(
      "/api/billing",
    );

    expect(res.status).toBe(200);
    expect(res.body[0]).toMatchObject({
      subBrand: "tmc",
      legalEntityCode: "tmc_nexus",
    });
    expect(res.body[0].contact.subBrand).toBe("tmc");
  });
});

// ─── GET /:id — fetch single invoice (#196) ────────────────────────

describe("GET /api/billing/:id — fetch one (#196)", () => {
  test("happy path: returns invoice scoped to tenant", async () => {
    prisma.invoice.findFirst.mockResolvedValue({
      id: 7,
      invoiceNum: "INV-X",
      amount: 100,
      status: "UNPAID",
      tenantId: 1,
      contact: { id: 42, name: "Acme" },
      deal: null,
    });
    const app = makeApp();
    const res = await request(app).get("/api/billing/7");
    expect(res.status).toBe(200);
    expect(res.body.id).toBe(7);
    const findArgs = prisma.invoice.findFirst.mock.calls[0][0];
    expect(findArgs.where).toEqual({ id: 7, tenantId: 1 });
  });

  test("non-numeric id → 400 INVALID_ID (parseInt-NaN guard, #196)", async () => {
    const app = makeApp();
    const res = await request(app).get("/api/billing/not-a-number");
    expect(res.status).toBe(400);
    expect(res.body.code).toBe("INVALID_ID");
    // Crucially, the parseInt-NaN guard must short-circuit BEFORE Prisma.
    expect(prisma.invoice.findFirst).not.toHaveBeenCalled();
  });

  test("cross-tenant fetch → 404 (findFirst returns null because tenant filter does not match)", async () => {
    prisma.invoice.findFirst.mockResolvedValue(null);
    const app = makeApp({ tenantId: 99 });
    const res = await request(app).get("/api/billing/7");
    expect(res.status).toBe(404);
    const findArgs = prisma.invoice.findFirst.mock.calls[0][0];
    // Tenant-isolation: the where clause MUST include the caller's tenantId.
    expect(findArgs.where.tenantId).toBe(99);
  });
});

// ─── PATCH /:id — terminal-status + amount-immutable guards (#202) ─

describe("PATCH /api/billing/:id — terminal & amount-immutable guards (#202)", () => {
  test("PAID invoice → 422 INVALID_INVOICE_TRANSITION", async () => {
    prisma.invoice.findFirst.mockResolvedValue({
      id: 7,
      status: "PAID",
      tenantId: 1,
    });
    const app = makeApp();
    const futureDate = new Date(Date.now() + 86400000).toISOString();
    const res = await request(app)
      .patch("/api/billing/7")
      .send({ dueDate: futureDate });
    expect(res.status).toBe(422);
    expect(res.body.code).toBe("INVALID_INVOICE_TRANSITION");
    expect(res.body.currentStatus).toBe("PAID");
    expect(prisma.invoice.update).not.toHaveBeenCalled();
  });

  test("amount in body → 400 AMOUNT_IMMUTABLE (money moves go via refund/credit-note)", async () => {
    prisma.invoice.findFirst.mockResolvedValue({
      id: 7,
      status: "UNPAID",
      tenantId: 1,
    });
    const app = makeApp();
    const res = await request(app)
      .patch("/api/billing/7")
      .send({ amount: 999 });
    expect(res.status).toBe(400);
    expect(res.body.code).toBe("AMOUNT_IMMUTABLE");
    expect(prisma.invoice.update).not.toHaveBeenCalled();
  });
});

// ─── POST /:id/mark-paid — idempotency contract (#202) ─────────────

describe("POST /api/billing/:id/mark-paid — UNPAID → PAID + idempotency (#202)", () => {
  test("UNPAID → PAID: flips status, writes Payment row, emits invoice.paid", async () => {
    prisma.invoice.findFirst.mockResolvedValue({
      id: 7,
      invoiceNum: "INV-X",
      amount: 100,
      currency: "USD",
      status: "UNPAID",
      tenantId: 1,
      contactId: 42,
      dealId: null,
    });
    prisma.invoice.update.mockResolvedValue({
      id: 7,
      invoiceNum: "INV-X",
      amount: 100,
      status: "PAID",
      tenantId: 1,
      contactId: 42,
      dealId: null,
      paidAt: new Date(),
    });
    prisma.payment.create.mockResolvedValue({
      id: 99,
      amount: 100,
      currency: "USD",
    });
    const app = makeApp();
    const res = await request(app)
      .post("/api/billing/7/mark-paid")
      .send({ paymentMethod: "razorpay", transactionRef: "rzp_abc123" });
    expect(res.status).toBe(200);
    expect(res.body.status).toBe("PAID");
    expect(res.body.payment).toBeTruthy();
    const updateArgs = prisma.invoice.update.mock.calls[0][0];
    expect(updateArgs.data.status).toBe("PAID");
    expect(updateArgs.data.paidAt).toBeInstanceOf(Date);
    expect(prisma.payment.create.mock.calls[0][0].data.currency).toBe("USD");
    // invoice.paid emitted (downstream automations subscribe).
    const eventNames = eventBus.emitEvent.mock.calls.map(([name]) => name);
    expect(eventNames).toContain("invoice.paid");
  });

  test("already-PAID invoice → 200 { idempotent: true } (#202 contract)", async () => {
    prisma.invoice.findFirst.mockResolvedValue({
      id: 7,
      invoiceNum: "INV-X",
      amount: 100,
      status: "PAID",
      tenantId: 1,
    });
    const app = makeApp();
    const res = await request(app).post("/api/billing/7/mark-paid").send({});
    expect(res.status).toBe(200);
    expect(res.body.idempotent).toBe(true);
    // Crucially, no Prisma update fires — the status was already PAID.
    expect(prisma.invoice.update).not.toHaveBeenCalled();
  });

  test("VOIDED invoice → 422 INVALID_INVOICE_TRANSITION", async () => {
    prisma.invoice.findFirst.mockResolvedValue({
      id: 7,
      invoiceNum: "INV-X",
      amount: 100,
      status: "VOIDED",
      tenantId: 1,
    });
    const app = makeApp();
    const res = await request(app).post("/api/billing/7/mark-paid").send({});
    expect(res.status).toBe(422);
    expect(res.body.code).toBe("INVALID_INVOICE_TRANSITION");
    expect(res.body.currentStatus).toBe("VOIDED");
  });
});

// ─── POST /:id/refund — PAID-only guard (#193) ─────────────────────

describe("POST /api/billing/:id/refund — PAID → REFUNDED (#193)", () => {
  test("PAID → REFUNDED: flips status + audit + invoice.refunded event", async () => {
    prisma.invoice.findFirst.mockResolvedValue({
      id: 7,
      invoiceNum: "INV-X",
      amount: 100,
      status: "PAID",
      tenantId: 1,
      contactId: 42,
      dealId: null,
    });
    prisma.invoice.update.mockResolvedValue({
      id: 7,
      invoiceNum: "INV-X",
      amount: 100,
      status: "REFUNDED",
      tenantId: 1,
      contactId: 42,
      dealId: null,
    });
    const app = makeApp();
    const res = await request(app)
      .post("/api/billing/7/refund")
      .send({ reason: "customer dissatisfied" });
    expect(res.status).toBe(200);
    expect(res.body.status).toBe("REFUNDED");
    const updateArgs = prisma.invoice.update.mock.calls[0][0];
    expect(updateArgs.data.status).toBe("REFUNDED");
    const eventNames = eventBus.emitEvent.mock.calls.map(([name]) => name);
    expect(eventNames).toContain("invoice.refunded");
  });

  test("non-PAID invoice → 400 INVOICE_NOT_PAID", async () => {
    prisma.invoice.findFirst.mockResolvedValue({
      id: 7,
      invoiceNum: "INV-X",
      amount: 100,
      status: "UNPAID",
      tenantId: 1,
    });
    const app = makeApp();
    const res = await request(app).post("/api/billing/7/refund").send({});
    expect(res.status).toBe(400);
    expect(res.body.code).toBe("INVOICE_NOT_PAID");
    expect(prisma.invoice.update).not.toHaveBeenCalled();
  });
});

// ─── POST /:id/credit-note — GST-compliant negative-amount row (#193) ─

describe("POST /api/billing/:id/credit-note — issue credit note (#193)", () => {
  test("happy path: creates negative-amount Invoice row with parentInvoiceId link", async () => {
    prisma.invoice.findFirst.mockResolvedValue({
      id: 7,
      invoiceNum: "INV-X",
      amount: 100,
      status: "PAID",
      tenantId: 1,
      contactId: 42,
      dealId: null,
      dueDate: new Date("2026-12-31"),
    });
    prisma.invoice.create.mockResolvedValue({
      id: 8,
      invoiceNum: "CN-XYZ123",
      amount: -50,
      parentInvoiceId: 7,
      status: "CREDIT_NOTE",
      tenantId: 1,
      contactId: 42,
      dealId: null,
    });
    const app = makeApp();
    const res = await request(app)
      .post("/api/billing/7/credit-note")
      .send({ amount: 50, reason: "partial refund" });
    expect(res.status).toBe(201);
    expect(res.body.creditNote.amount).toBe(-50);
    expect(res.body.creditNote.parentInvoiceId).toBe(7);
    expect(res.body.creditNote.status).toBe("CREDIT_NOTE");
    expect(res.body.originalInvoiceId).toBe(7);
    const createArgs = prisma.invoice.create.mock.calls[0][0];
    expect(createArgs.data.amount).toBe(-50);
    expect(createArgs.data.parentInvoiceId).toBe(7);
    expect(createArgs.data.invoiceNum).toMatch(/^CN-/);
  });

  test("amount > original → 400 AMOUNT_EXCEEDS_ORIGINAL", async () => {
    prisma.invoice.findFirst.mockResolvedValue({
      id: 7,
      invoiceNum: "INV-X",
      amount: 100,
      status: "PAID",
      tenantId: 1,
    });
    const app = makeApp();
    const res = await request(app)
      .post("/api/billing/7/credit-note")
      .send({ amount: 200 });
    expect(res.status).toBe(400);
    expect(res.body.code).toBe("AMOUNT_EXCEEDS_ORIGINAL");
    expect(prisma.invoice.create).not.toHaveBeenCalled();
  });

  test("VOIDED original → 400 INVOICE_VOIDED (cannot CN against a voided row)", async () => {
    prisma.invoice.findFirst.mockResolvedValue({
      id: 7,
      invoiceNum: "INV-X",
      amount: 100,
      status: "VOIDED",
      tenantId: 1,
    });
    const app = makeApp();
    const res = await request(app)
      .post("/api/billing/7/credit-note")
      .send({ amount: 50 });
    expect(res.status).toBe(400);
    expect(res.body.code).toBe("INVOICE_VOIDED");
  });
});

// ─── GET / — ?fields=summary slim-shape opt-in (#920 slice 31) ─────

describe("GET /api/billing?fields=summary — slim-shape opt-in (#920 slice 31)", () => {
  test("includes the invoice currency and groups recorded payment amounts by currency", async () => {
    prisma.invoice.findMany.mockResolvedValue([{
      id: 7, invoiceNum: "INV-X", amount: 8000, currency: "INR", status: "PAID",
    }]);
    prisma.payment.findMany.mockResolvedValue([
      { invoiceId: 7, amount: 60, currency: "USD" },
      { invoiceId: 7, amount: 40, currency: "USD" },
    ]);
    const res = await request(makeApp()).get("/api/billing");
    expect(res.status).toBe(200);
    expect(res.body[0]).toMatchObject({ currency: "INR", receivedPayments: [{ currency: "USD", amount: 100 }] });
    expect(prisma.payment.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { tenantId: 1, invoiceId: { in: [7] }, status: "SUCCESS" },
    }));
  });

  test("?fields=summary → Prisma called with `select` (no nested includes)", async () => {
    prisma.invoice.findMany.mockResolvedValue([
      {
        id: 1,
        invoiceNum: "INV-A",
        amount: 100,
        status: "UNPAID",
        dueDate: new Date(),
        issuedDate: new Date(),
        contactId: 42,
        dealId: null,
      },
    ]);
    const app = makeApp();
    const res = await request(app).get("/api/billing?fields=summary");
    expect(res.status).toBe(200);
    const args = prisma.invoice.findMany.mock.calls[0][0];
    expect(args.select).toBeDefined();
    expect(args.include).toBeUndefined();
    // Slim shape must NOT pull contact / deal — the entire point of the opt-in.
    expect(args.select.id).toBe(true);
    expect(args.select.invoiceNum).toBe(true);
    expect(args.select.amount).toBe(true);
    expect(args.select.status).toBe(true);
    expect(args.select.dueDate).toBe(true);
    expect(args.select.issuedDate).toBe(true);
    expect(args.select.contactId).toBe(true);
    expect(args.select.dealId).toBe(true);
    // Heavy / unused columns must NOT be in the slim projection.
    expect(args.select.contact).toBeUndefined();
    expect(args.select.deal).toBeUndefined();
    expect(args.select.tenantId).toBeUndefined();
    expect(args.select.createdAt).toBeUndefined();
    expect(args.select.updatedAt).toBeUndefined();
    expect(args.select.isRecurring).toBeUndefined();
    expect(args.select.recurFrequency).toBeUndefined();
    expect(args.select.nextRecurDate).toBeUndefined();
    expect(args.select.parentInvoiceId).toBeUndefined();
    expect(args.select.legalEntityCode).toBeUndefined();
    expect(args.select.paidAt).toBeUndefined();
    expect(args.select.visitId).toBeUndefined();
  });

  test("no ?fields param → default include path preserved (back-compat)", async () => {
    prisma.invoice.findMany.mockResolvedValue([]);
    const app = makeApp();
    const res = await request(app).get("/api/billing");
    expect(res.status).toBe(200);
    const args = prisma.invoice.findMany.mock.calls[0][0];
    // Default callers MUST still get the full nested shape — this is the
    // safety net on additive-opt-in. If this assertion ever flips, every
    // existing frontend that destructures `inv.contact.name` breaks.
    expect(args.include).toEqual({ contact: true, deal: true });
    expect(args.select).toBeUndefined();
  });

  test("?fields=other (non-exact value) → default include path (strict exact-match)", async () => {
    prisma.invoice.findMany.mockResolvedValue([]);
    const app = makeApp();
    // Anything other than literal "summary" must fall through to the
    // default include path. Prevents typos / partial matches from
    // accidentally tripping the slim shape.
    const res = await request(app).get("/api/billing?fields=summari");
    expect(res.status).toBe(200);
    const args = prisma.invoice.findMany.mock.calls[0][0];
    expect(args.include).toEqual({ contact: true, deal: true });
    expect(args.select).toBeUndefined();
  });

  test("?fields=summary preserves tenant scoping + status/dueDate ordering", async () => {
    prisma.invoice.findMany.mockResolvedValue([]);
    const app = makeApp({ tenantId: 42 });
    const res = await request(app).get("/api/billing?fields=summary");
    expect(res.status).toBe(200);
    const args = prisma.invoice.findMany.mock.calls[0][0];
    // Tenant scoping must survive the slim-shape branch — otherwise the
    // opt-in becomes a cross-tenant leak vector.
    expect(args.where).toEqual({ tenantId: 42 });
    // Ordering contract preserved so the Invoices/Billing page still
    // renders status-grouped, due-date-sorted rows under the slim shape.
    expect(args.orderBy).toEqual([{ status: "desc" }, { dueDate: "asc" }]);
  });

  test("Wellness orders newest issued invoices first using the Invoice schema field", async () => {
    prisma.invoice.findMany.mockResolvedValue([]);
    const app = makeApp({ tenantId: 42, vertical: "wellness" });
    const res = await request(app).get("/api/billing?fields=summary");
    expect(res.status).toBe(200);
    const args = prisma.invoice.findMany.mock.calls[0][0];
    expect(args.orderBy).toEqual([{ issuedDate: "desc" }, { id: "desc" }]);
  });

  test("?fields=summary response body shape — slim row passes through unchanged", async () => {
    // The slim row Prisma returns under `select` has no `contact`/`deal`
    // properties at all — the route must NOT re-fabricate them. This is
    // a pin against a regression where someone later "helpfully" patches
    // missing keys back in after the fieldFilter pass.
    const slimRow = {
      id: 1,
      invoiceNum: "INV-A",
      amount: 100,
      status: "UNPAID",
      dueDate: new Date("2026-12-31"),
      issuedDate: new Date("2026-01-01"),
      contactId: 42,
      dealId: null,
    };
    prisma.invoice.findMany.mockResolvedValue([slimRow]);
    const app = makeApp();
    const res = await request(app).get("/api/billing?fields=summary");
    expect(res.status).toBe(200);
    expect(Array.isArray(res.body)).toBe(true);
    expect(res.body.length).toBe(1);
    expect(res.body[0].id).toBe(1);
    expect(res.body[0].invoiceNum).toBe("INV-A");
    expect(res.body[0].contactId).toBe(42);
    // contact / deal should NOT have been hydrated by the route.
    expect(res.body[0].contact).toBeUndefined();
    expect(res.body[0].deal).toBeUndefined();
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// POST /api/billing/public/confirm-payment — tmc-instalment reconciliation
// Pins the new kind='tmc-instalment' branch that prevents confirm-payment from
// accidentally treating an instalment payment as a TravelInvoice payment.
// ─────────────────────────────────────────────────────────────────────────────

describe("POST /api/billing/public/confirm-payment — tmc-instalment reconciliation", () => {
  function makeTmcPayment(overrides = {}) {
    return {
      id: 902,
      tenantId: 1,
      invoiceId: null,
      gateway: "razorpay",
      gatewayId: "plink_tmc_cb",
      status: "PENDING",
      amount: 50000,
      currency: "INR",
      metadata: JSON.stringify({
        mode: "payment_link",
        plinkId: "plink_tmc_cb",
        kind: "tmc-instalment",
        instalmentId: "200",
        url: "https://rzp.io/rzp/CBTEST",
        ...overrides,
      }),
      ...overrides,
    };
  }

  test("tmc-instalment confirm-payment marks instalment paid and updates itinerary", async () => {
    const payment = makeTmcPayment();
    prisma.payment.findFirst
      .mockResolvedValueOnce(payment) // first call: find pending payment by plinkId
      .mockResolvedValueOnce({
        // second call: reload after update
        ...payment,
        status: "SUCCESS",
        metadata: payment.metadata,
      });
    prisma.payment.update.mockResolvedValue({ ...payment, status: "SUCCESS" });

    prisma.tripInstalmentPayment.findFirst.mockResolvedValue({
      id: 200,
      participantId: 5,
      status: "pending",
      amount: 50000,
    });
    prisma.tripInstalmentPayment.update.mockResolvedValue({
      id: 200,
      status: "paid",
      paidAmount: 50000,
    });
    prisma.tripInstalmentPayment.findMany.mockResolvedValue([
      { paidAmount: 50000, amount: 50000 },
    ]);
    prisma.tripParticipant.findFirst.mockResolvedValue({
      parentEmail: "parent@test.com",
    });
    prisma.itinerary.findFirst.mockResolvedValue({
      id: 77,
      advancePaidAmount: 0,
      status: "sent",
    });
    prisma.itinerary.update.mockResolvedValue({
      id: 77,
      status: "advance_paid",
      advancePaidAmount: 50000,
    });

    const app = makeApp();
    const res = await request(app)
      .post("/api/billing/public/confirm-payment")
      .send({
        razorpay_payment_link_id: "plink_tmc_cb",
        razorpay_payment_link_reference_id: "tmc-ref-1",
        razorpay_payment_link_status: "paid",
        razorpay_payment_id: "pay_tmc_cb",
      });

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ ok: true });
    // Instalment must be updated
    expect(prisma.tripInstalmentPayment.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 200 },
        data: expect.objectContaining({
          status: expect.stringMatching(/^(paid|partial)$/),
        }),
      }),
    );
    // Itinerary must be updated to reflect payment
    expect(prisma.itinerary.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 77 },
        data: expect.objectContaining({ status: "advance_paid" }),
      }),
    );
  });

  test("tmc-instalment confirm-payment does NOT reconcile TravelInvoice (kind guard)", async () => {
    // The old bug: billing.js's travelInvoiceId branch would fire even when
    // kind='tmc-instalment', treating the instalment's invoiceId as a TravelInvoice id.
    // After the fix, kind='tmc-instalment' skips the TravelInvoice branch entirely.
    const payment = makeTmcPayment({ travelInvoiceId: "55" }); // old metadata had this
    prisma.payment.findFirst
      .mockResolvedValueOnce(payment)
      .mockResolvedValueOnce({
        ...payment,
        status: "SUCCESS",
        metadata: payment.metadata,
      });
    prisma.payment.update.mockResolvedValue({ ...payment, status: "SUCCESS" });

    const app = makeApp();
    const res = await request(app)
      .post("/api/billing/public/confirm-payment")
      .send({
        razorpay_payment_link_id: "plink_tmc_cb",
        razorpay_payment_link_reference_id: "tmc-ref-2",
        razorpay_payment_link_status: "paid",
        razorpay_payment_id: "pay_tmc_cb_2",
      });

    expect(res.status).toBe(200);
    // TravelInvoice model must NOT be touched — it's not stubbed, so if the
    // route calls it the test would throw, which would cause the test to fail.
    // The absence of a throw is the assertion.
  });
});

// ─── GET / — ?from / ?to / ?dateField date-range filter ────────────
//
// The ledger filter is SERVER-side by design. `statusFilter` on the Invoices
// page slices an already-downloaded array, which is fine for 5 statuses but
// not for dates: the demo tenant already carries 979 invoices and the list
// endpoint is unbounded, so a client-side date filter would keep downloading
// the whole table in order to hide most of it.
//
// These pin the four things that are easy to get subtly wrong:
//   1. A bare YYYY-MM-DD `to` must cover the WHOLE of that local day.
//   2. `dateField` must be whitelisted — it is used as a Prisma `where` key.
//   3. Bad input must 400, not silently return an unfiltered (or empty) list.
//   4. No params ⇒ no date key at all, so every existing caller is untouched.

describe("GET /api/billing — ?from/?to/?dateField date-range filter", () => {
  test("no date params → where carries no date key (back-compat)", async () => {
    prisma.invoice.findMany.mockResolvedValue([]);
    const res = await request(makeApp()).get("/api/billing");
    expect(res.status).toBe(200);
    const { where } = prisma.invoice.findMany.mock.calls[0][0];
    expect(where.issuedDate).toBeUndefined();
    expect(where.dueDate).toBeUndefined();
    expect(where.paidAt).toBeUndefined();
    expect(where.tenantId).toBe(1);
  });

  test("?from → gte on issuedDate at LOCAL midnight (the default column)", async () => {
    prisma.invoice.findMany.mockResolvedValue([]);
    const res = await request(makeApp()).get("/api/billing?from=2026-08-01");
    expect(res.status).toBe(200);
    const { where } = prisma.invoice.findMany.mock.calls[0][0];
    expect(where.issuedDate.gte).toEqual(new Date(2026, 7, 1));
    expect(where.issuedDate.lt).toBeUndefined();
    expect(where.issuedDate.lte).toBeUndefined();
  });

  test("?to as a bare date covers the whole day (exclusive next-midnight bound)", async () => {
    prisma.invoice.findMany.mockResolvedValue([]);
    const res = await request(makeApp()).get("/api/billing?to=2026-08-28");
    expect(res.status).toBe(200);
    const { where } = prisma.invoice.findMany.mock.calls[0][0];
    // An invoice issued at 14:00 on the 28th must be INCLUDED. A naive
    // `lte: 2026-08-28T00:00` would drop it, which is the bug this pins.
    expect(where.issuedDate.lt).toEqual(new Date(2026, 7, 29));
    expect(where.issuedDate.lte).toBeUndefined();
  });

  test("an explicit ISO timestamp is honoured exactly (inclusive lte)", async () => {
    prisma.invoice.findMany.mockResolvedValue([]);
    const res = await request(makeApp()).get(
      "/api/billing?to=2026-08-28T10:30:00.000Z",
    );
    expect(res.status).toBe(200);
    const { where } = prisma.invoice.findMany.mock.calls[0][0];
    expect(where.issuedDate.lte).toEqual(new Date("2026-08-28T10:30:00.000Z"));
    expect(where.issuedDate.lt).toBeUndefined();
  });

  test("?dateField=dueDate moves the range onto the due-date column", async () => {
    prisma.invoice.findMany.mockResolvedValue([]);
    const res = await request(makeApp()).get(
      "/api/billing?from=2026-08-01&to=2026-08-31&dateField=dueDate",
    );
    expect(res.status).toBe(200);
    const { where } = prisma.invoice.findMany.mock.calls[0][0];
    expect(where.dueDate.gte).toEqual(new Date(2026, 7, 1));
    expect(where.dueDate.lt).toEqual(new Date(2026, 8, 1));
    expect(where.issuedDate).toBeUndefined();
  });

  test('?dateField=paidAt is accepted (backs a "paid in period" view)', async () => {
    prisma.invoice.findMany.mockResolvedValue([]);
    const res = await request(makeApp()).get(
      "/api/billing?from=2026-08-01&dateField=paidAt",
    );
    expect(res.status).toBe(200);
    const { where } = prisma.invoice.findMany.mock.calls[0][0];
    expect(where.paidAt.gte).toEqual(new Date(2026, 7, 1));
  });

  test("an unknown dateField is rejected, not passed through to Prisma", async () => {
    prisma.invoice.findMany.mockResolvedValue([]);
    const res = await request(makeApp()).get(
      "/api/billing?from=2026-08-01&dateField=tenantId",
    );
    expect(res.status).toBe(400);
    expect(res.body.code).toBe("INVALID_DATE_FIELD");
    // The security point: an arbitrary column name must never reach the query.
    expect(prisma.invoice.findMany).not.toHaveBeenCalled();
  });

  test("an unparseable date is a 400, not a silently unfiltered ledger", async () => {
    prisma.invoice.findMany.mockResolvedValue([]);
    const res = await request(makeApp()).get("/api/billing?from=not-a-date");
    expect(res.status).toBe(400);
    expect(res.body.code).toBe("INVALID_DATE_RANGE");
    expect(prisma.invoice.findMany).not.toHaveBeenCalled();
  });

  test("a rolled-over calendar date (31 Feb) is rejected rather than repaired", async () => {
    prisma.invoice.findMany.mockResolvedValue([]);
    const res = await request(makeApp()).get("/api/billing?from=2026-02-31");
    expect(res.status).toBe(400);
    expect(res.body.code).toBe("INVALID_DATE_RANGE");
  });

  test("an inverted range explains itself instead of returning zero rows", async () => {
    prisma.invoice.findMany.mockResolvedValue([]);
    const res = await request(makeApp()).get(
      "/api/billing?from=2026-08-28&to=2026-08-01",
    );
    expect(res.status).toBe(400);
    expect(res.body.code).toBe("INVALID_DATE_RANGE");
    expect(res.body.error).toMatch(/on or before/i);
  });

  test("date range composes with ?subBrand rather than clobbering it", async () => {
    prisma.invoice.findMany.mockResolvedValue([]);
    const res = await request(makeApp({ vertical: "travel" })).get(
      "/api/billing?subBrand=voyagr&from=2026-08-01",
    );
    expect(res.status).toBe(200);
    const { where } = prisma.invoice.findMany.mock.calls[0][0];
    // Both survive: the subBrand OR is a sibling of the date range, so the
    // travel per-brand ledger keeps working with a date filter applied.
    expect(where.OR).toHaveLength(2);
    expect(where.issuedDate.gte).toEqual(new Date(2026, 7, 1));
  });

  test("date range composes with ?fields=summary", async () => {
    prisma.invoice.findMany.mockResolvedValue([]);
    const res = await request(makeApp()).get(
      "/api/billing?fields=summary&from=2026-08-01",
    );
    expect(res.status).toBe(200);
    const args = prisma.invoice.findMany.mock.calls[0][0];
    expect(args.select).toBeDefined();
    expect(args.include).toBeUndefined();
    expect(args.where.issuedDate.gte).toEqual(new Date(2026, 7, 1));
  });
});

describe("GET /api/billing/stats — Invoice timestamp compatibility", () => {
  test("uses issuedDate for filtering, projection, and latest-invoice KPI", async () => {
    const olderIssuedDate = new Date("2026-09-10T10:00:00.000Z");
    const latestIssuedDate = new Date("2026-09-16T10:00:00.000Z");
    prisma.invoice.findMany.mockResolvedValue([
      {
        status: "UNPAID",
        amount: 100,
        dueDate: new Date("2026-09-20"),
        issuedDate: olderIssuedDate,
      },
      {
        status: "PAID",
        amount: 250,
        dueDate: new Date("2026-09-20"),
        issuedDate: latestIssuedDate,
      },
    ]);

    const res = await request(makeApp({ tenantId: 42 })).get(
      "/api/billing/stats?from=2026-09-01&to=2026-09-30",
    );

    expect(res.status).toBe(200);
    const args = prisma.invoice.findMany.mock.calls[0][0];
    expect(args.where).toEqual({
      tenantId: 42,
      issuedDate: { gte: new Date("2026-09-01"), lte: new Date("2026-09-30") },
    });
    expect(args.select).toEqual({
      status: true,
      amount: true,
      dueDate: true,
      issuedDate: true,
    });
    expect(args.select.createdAt).toBeUndefined();
    expect(res.body.lastInvoiceAt).toBe(latestIssuedDate.toISOString());
  });
});
