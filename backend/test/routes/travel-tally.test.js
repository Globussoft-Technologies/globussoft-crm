import { beforeEach, describe, expect, test, vi } from "vitest";
import express from "express";
import request from "supertest";
import jwt from "jsonwebtoken";
import { createRequire } from "node:module";
import prisma from "../../lib/prisma.js";

const requireCJS = createRequire(import.meta.url);
const JWT_SECRET = process.env.JWT_SECRET || "enterprise_super_secret_key_2026";

prisma.tenant = prisma.tenant || {};
prisma.tenant.findUnique = vi.fn();
prisma.user = prisma.user || {};
prisma.user.findUnique = vi.fn();
prisma.revokedToken = prisma.revokedToken || {};
prisma.revokedToken.findUnique = vi.fn().mockResolvedValue(null);
prisma.auditLog = {
  ...(prisma.auditLog || {}),
  create: vi.fn().mockResolvedValue({ id: 1 }),
  findFirst: vi.fn().mockResolvedValue(null),
};
prisma.travelTallyLedger = {
  findMany: vi.fn(),
  findFirst: vi.fn(),
  create: vi.fn(),
  update: vi.fn(),
  delete: vi.fn(),
};
prisma.travelTallyPaymentAccount = {
  findMany: vi.fn(),
  upsert: vi.fn(),
  updateMany: vi.fn(),
};
prisma.travelTallyTaxMaster = {
  findMany: vi.fn(),
  upsert: vi.fn(),
  updateMany: vi.fn(),
};
prisma.travelTallyMapping = {
  findMany: vi.fn(),
  findFirst: vi.fn(),
  create: vi.fn(),
  update: vi.fn(),
  deleteMany: vi.fn(),
};
prisma.travelTallySyncQueue = {
  findMany: vi.fn(),
  findFirst: vi.fn(),
  findUnique: vi.fn(),
  updateMany: vi.fn(),
  upsert: vi.fn(),
};
prisma.travelTallyCostCentre = {
  findMany: vi.fn(),
  upsert: vi.fn(),
};
prisma.travelTallySyncLog = {
  ...(prisma.travelTallySyncLog || {}),
  findMany: vi.fn(),
};
prisma.tripPaymentPlan = { ...(prisma.tripPaymentPlan || {}), findMany: vi.fn() };
prisma.itinerary = { ...(prisma.itinerary || {}), findMany: vi.fn(), findFirst: vi.fn() };
prisma.tmcTrip = { ...(prisma.tmcTrip || {}), findMany: vi.fn(), findFirst: vi.fn() };
prisma.travelQuote = { ...(prisma.travelQuote || {}), findMany: vi.fn(), findFirst: vi.fn() };
prisma.$transaction = vi.fn(async (operations) => Promise.all(operations));

const travelTallyRouter = requireCJS("../../routes/travel_tally");

function makeApp() {
  const app = express();
  app.use(express.json());
  app.use("/api/travel", travelTallyRouter);
  return app;
}

function tokenFor(role = "ADMIN", tenantId = 1) {
  return jwt.sign(
    { userId: 7, tenantId, role, email: `${role.toLowerCase()}@test.local` },
    JWT_SECRET,
    { expiresIn: "1h" },
  );
}

const auth = () => ({ Authorization: `Bearer ${tokenFor()}` });

test('TMC ledger isolates supplier payables by purchase-order trip and exposes trip identity', async () => {
  for (const name of ['travelInvoice', 'expense', 'commissionData']) {
    prisma[name] = { ...(prisma[name] || {}), findMany: vi.fn().mockResolvedValue([]) };
  }
  const payable = tripId => ({ id: tripId, amount: 1250, status: 'pending',
    supplier: { name: 'Hotel', subBrand: 'tmc' },
    purchaseOrder: { tripId, trip: { destination: 'School trip' } } });
  prisma.travelSupplierPayable = { findMany: vi.fn().mockResolvedValue([payable(8), payable(9), { ...payable(10), purchaseOrder: null }]) };
  const response = await request(makeApp()).get('/api/travel/tally/ledger?subBrand=tmc&itineraryId=tmc-8').set(auth());
  expect(response.status).toBe(200);
  expect(response.body.payableDetails).toEqual([expect.objectContaining({ id: 8, tripId: 8, amount: 1250 })]);
  expect(response.body.supplierLedgerDetails).toEqual([expect.objectContaining({ id: 8, tripId: 8 })]);
  expect(prisma.travelSupplierPayable.findMany).toHaveBeenCalledWith(expect.objectContaining({
    where: expect.objectContaining({ tenantId: 1 }),
    select: expect.objectContaining({ purchaseOrder: expect.objectContaining({ select: expect.objectContaining({ tripId: true }) }) }),
  }));
});

test('TMC trip expenses expose creation time for pending voucher detection', async () => {
  const createdAt = new Date('2026-12-18T10:00:00.000Z');
  for (const name of ['travelInvoice', 'expense', 'commissionData']) {
    prisma[name] = { ...(prisma[name] || {}), findMany: vi.fn().mockResolvedValue([]) };
  }
  prisma.travelInvoice.findMany.mockResolvedValue([]);
  prisma.expense.findMany.mockResolvedValue([{
    id: 16, title: 'Trip bus', amount: 10000, category: 'Trip Expenses', status: 'Approved',
    notes: JSON.stringify({ expenseType: 'TRIP', subBrand: 'tmc', tmcTripId: 13 }),
    expenseDate: new Date('2026-12-01T00:00:00.000Z'), createdAt, payments: [],
  }]);
  prisma.travelSupplierPayable.findMany.mockResolvedValue([]);

  const response = await request(makeApp()).get('/api/travel/tally/ledger?subBrand=tmc&itineraryId=tmc-13').set(auth());

  expect(response.status).toBe(200);
  expect(response.body.payableDetails).toEqual([expect.objectContaining({
    reference: 'EXP-16', tripId: 13, createdAt: createdAt.toISOString(),
  })]);
});

test('Tally ledger exposes quote creation times for cross-type trip ordering', async () => {
  const createdAt = new Date('2026-12-03T00:00:00.000Z');
  for (const name of ['travelInvoice', 'expense', 'commissionData']) {
    prisma[name] = { ...(prisma[name] || {}), findMany: vi.fn().mockResolvedValue([]) };
  }
  prisma.travelSupplierPayable.findMany.mockResolvedValue([{
    id: 27, notes: 'QUOTE_ID:7', amount: 1000, status: 'pending', createdAt: new Date('2026-12-05T00:00:00.000Z'),
    supplier: { name: 'Hotel', subBrand: 'travelstall' }, purchaseOrder: null,
  }]);
  prisma.travelQuote.findMany.mockResolvedValue([{ id: 7, createdAt, lines: [] }]);

  const response = await request(makeApp()).get('/api/travel/tally/ledger?subBrand=all').set(auth());

  expect(response.status).toBe(200);
  expect(response.body.quoteCreatedAtById).toEqual({ 7: createdAt.toISOString() });
  expect(prisma.travelQuote.findMany).toHaveBeenCalledWith(expect.objectContaining({
    select: expect.objectContaining({ createdAt: true }),
  }));
});

beforeEach(() => {
  prisma.tenant.findUnique.mockReset().mockResolvedValue({
    id: 1,
    vertical: "travel",
    name: "Travel Test",
    slug: "travel-test",
    gstStateCode: "KA",
  });
  prisma.user.findUnique.mockReset().mockResolvedValue({ role: "ADMIN", subBrandAccess: null });
  prisma.revokedToken.findUnique.mockReset().mockResolvedValue(null);
  prisma.auditLog.create.mockReset().mockResolvedValue({ id: 1 });
  prisma.auditLog.findFirst.mockReset().mockResolvedValue(null);
  for (const delegate of [
    prisma.travelTallyLedger,
    prisma.travelTallyPaymentAccount,
    prisma.travelTallyTaxMaster,
    prisma.travelTallyMapping,
    prisma.travelTallySyncQueue,
    prisma.travelTallyCostCentre,
    prisma.travelTallySyncLog,
  ]) {
    for (const fn of Object.values(delegate)) {
      if (typeof fn === "function" && fn.mockReset) fn.mockReset();
    }
  }
  prisma.travelTallyLedger.findMany.mockResolvedValue([]);
  prisma.travelTallyPaymentAccount.findMany.mockResolvedValue([]);
  prisma.travelTallyTaxMaster.findMany.mockResolvedValue([]);
  prisma.travelTallyMapping.findMany.mockResolvedValue([]);
  prisma.travelTallySyncQueue.findMany.mockResolvedValue([]);
  prisma.travelTallySyncQueue.findFirst.mockResolvedValue(null);
  prisma.travelTallySyncQueue.findUnique.mockResolvedValue(null);
  prisma.travelTallySyncQueue.updateMany.mockResolvedValue({ count: 0 });
  prisma.travelTallySyncQueue.upsert.mockImplementation(async ({ create }) => ({ id: 1, ...create }));
  prisma.travelTallyCostCentre.findMany.mockResolvedValue([]);
  prisma.travelTallySyncLog.findMany.mockResolvedValue([]);
  prisma.tripPaymentPlan.findMany.mockReset().mockResolvedValue([]);
  prisma.travelTallyCostCentre.upsert.mockImplementation(async ({ create }) => ({ id: create.sourceId, ...create }));
  prisma.itinerary.findMany.mockReset().mockResolvedValue([]);
  prisma.itinerary.findFirst.mockReset();
  prisma.tmcTrip.findMany.mockReset().mockResolvedValue([]);
  prisma.tmcTrip.findFirst.mockReset();
  prisma.travelQuote.findMany.mockReset().mockResolvedValue([]);
  prisma.travelQuote.findFirst.mockReset();
});

test("TMC ledger extracts plan GST from the invoice gross total", async () => {
  const invoice = {
    id: 22, invoiceNum: "TINV-22", subBrand: "tmc", tripId: 8, participantId: null,
    itineraryId: null, quoteId: null, status: "Issued", totalAmount: 30000,
    currency: "INR", contactId: 9, createdAt: new Date("2026-12-01T00:00:00Z"),
    tcsAmount: null, totalTaxAmount: null, cgstAmount: null, sgstAmount: null, igstAmount: null,
    cgstPercent: null, sgstPercent: null, igstPercent: null, schedule: [], quote: null,
  };
  for (const name of ["travelInvoice", "expense", "commissionData", "travelSupplierPayable", "payment", "contact", "tripParticipant", "tripInstalmentPayment"]) {
    prisma[name] = { ...(prisma[name] || {}), findMany: vi.fn().mockResolvedValue([]) };
  }
  prisma.travelInvoice.findMany.mockResolvedValue([invoice]);
  prisma.tripPaymentPlan.findMany.mockResolvedValue([{ tripId: 8, gstRate: 5 }]);
  prisma.tmcTrip.findMany.mockResolvedValue([{ id: 8, tripCode: "SCHOOL-8", destination: "Singapore", status: "confirmed" }]);

  const response = await request(makeApp()).get("/api/travel/tally/ledger?subBrand=tmc&itineraryId=tmc-8").set(auth());

  expect(response.status).toBe(200);
  expect(response.body.customerDetails).toEqual([expect.objectContaining({
    invoiceTotal: 30000, taxableAmount: 28571.43, gstAmount: 1428.57,
    gstRate: 5, gstRetrieved: true,
  })]);
  expect(response.body.tripFinancialSummary).toMatchObject({ sales: 30000, gst: 1428.57 });
  expect(prisma.tripPaymentPlan.findMany).toHaveBeenCalledWith(expect.objectContaining({
    where: { tripId: { in: [8] }, trip: { is: { tenantId: 1 } } },
  }));

  prisma.travelInvoice.findMany.mockResolvedValue([{ ...invoice, totalTaxAmount: 900 }]);
  const persisted = await request(makeApp()).get("/api/travel/tally/ledger?subBrand=tmc&itineraryId=tmc-8").set(auth());
  expect(persisted.status).toBe(200);
  expect(persisted.body.customerDetails[0]).toMatchObject({ gstAmount: 900, taxableAmount: 29100 });
});

test("TMC Tally queue credits GST from the gross invoice without adding tax", async () => {
  prisma.travelInvoice = { ...(prisma.travelInvoice || {}), findMany: vi.fn().mockResolvedValue([{
    id: 22, invoiceNum: "TINV-22", subBrand: "tmc", tripId: 8, itineraryId: null,
    contactId: 9, totalAmount: 30000, currency: "INR", status: "Paid",
    createdAt: new Date("2026-12-01T00:00:00Z"), totalTaxAmount: null,
    cgstAmount: null, sgstAmount: null, igstAmount: null, tcsAmount: null,
  }]) };
  for (const name of ["travelSupplierPayable", "commissionData", "payment"]) {
    prisma[name] = { ...(prisma[name] || {}), findMany: vi.fn().mockResolvedValue([]) };
  }
  prisma.tripPaymentPlan.findMany.mockResolvedValue([{ tripId: 8, gstRate: 5 }]);
  prisma.contact = { ...(prisma.contact || {}), findMany: vi.fn().mockResolvedValue([{ id: 9, billingStateCode: "KA" }]) };

  const prepared = await request(makeApp()).post("/api/travel/tally/sync-queue/prepare").set(auth()).send({ subBrand: "tmc" });
  expect(prepared.status).toBe(200);
  const queued = prisma.travelTallySyncQueue.upsert.mock.calls[0][0].create;
  const payload = JSON.parse(queued.payloadJson);
  expect(payload).toMatchObject({ totalAmount: 30000, taxableAmount: 28571.43, totalGstAmount: 1428.57, gstAmount: 0, cgstAmount: 714.29, sgstAmount: 714.28, gstRate: 5 });

  prisma.travelTallySyncQueue.findFirst.mockResolvedValue({ id: 1, ...queued });
  prisma.travelInvoice.findFirst = vi.fn().mockResolvedValue({ id: 22, subBrand: "tmc", tripId: 8, contactId: 9, totalAmount: 30000, status: "Paid" });
  prisma.contact.findFirst = vi.fn().mockResolvedValue({ billingStateCode: "KA" });
  prisma.travelTallyMapping.findFirst.mockResolvedValue(null);
  const preview = await request(makeApp()).get("/api/travel/tally/sync-queue/1/preview").set(auth());
  expect(preview.status).toBe(200);
  expect(preview.body.payload.accountingLines).toEqual([
    { ledger: "Customer #9", debit: 30000, credit: 0 },
    { ledger: "Sales Ledger", debit: 0, credit: 28571.43 },
    { ledger: "Output CGST", debit: 0, credit: 714.29 },
    { ledger: "Output SGST", debit: 0, credit: 714.28 },
  ]);
  expect(preview.body.payload.totalDebit).toBe(30000);
  expect(preview.body.payload.totalCredit).toBe(30000);
  prisma.travelInvoice.findFirst.mockResolvedValue({ status: "Partial" });
  const stale = await request(makeApp()).get("/api/travel/tally/sync-queue/1/preview").set(auth());
  expect(stale.status).toBe(409);
  expect(stale.body.code).toBe("INVOICE_NOT_FULLY_PAID");
});

test("TMC legacy trip uses 5 percent GST from the trip without requiring states", async () => {
  const invoice = { id: 62, invoiceNum: "TINV-62", subBrand: "tmc", tripId: 13, itineraryId: null,
    contactId: 9, totalAmount: 30000, currency: "INR", status: "Paid", createdAt: new Date("2026-12-01T00:00:00Z"),
    totalTaxAmount: null, cgstAmount: null, sgstAmount: null, igstAmount: null, tcsAmount: null };
  prisma.travelInvoice = { ...(prisma.travelInvoice || {}), findMany: vi.fn().mockResolvedValue([invoice]) };
  for (const name of ["travelSupplierPayable", "commissionData", "payment"]) {
    prisma[name] = { ...(prisma[name] || {}), findMany: vi.fn().mockResolvedValue([]) };
  }
  prisma.tripPaymentPlan.findMany.mockResolvedValue([]);
  prisma.contact = { ...(prisma.contact || {}), findMany: vi.fn().mockResolvedValue([{ id: 9, billingStateCode: null }]) };
  prisma.tenant.findUnique.mockResolvedValue({ id: 1, vertical: "travel", gstStateCode: null });
  const ready = await request(makeApp()).post("/api/travel/tally/sync-queue/prepare").set(auth()).send({ subBrand: "tmc" });
  expect(ready.status).toBe(200);
  const payload = JSON.parse(prisma.travelTallySyncQueue.upsert.mock.calls[0][0].create.payloadJson);
  expect(payload).toMatchObject({ totalAmount: 30000, taxableAmount: 28571.43, gstAmount: 1428.57, cgstAmount: 0, sgstAmount: 0, igstAmount: 0, gstRate: 5 });
});

test("Tally queue holds partial Sales and prepares only verified invoice receipts until paid", async () => {
  const invoice = { id: 51, invoiceNum: "TINV-51", subBrand: "tmc", tripId: 8, itineraryId: null,
    participantId: 11, contactId: 9, totalAmount: 30000, currency: "INR", status: "Partial",
    createdAt: new Date("2026-12-01T00:00:00Z"), totalTaxAmount: null,
    cgstAmount: null, sgstAmount: null, igstAmount: null, tcsAmount: null };
  prisma.travelInvoice = { ...(prisma.travelInvoice || {}), findMany: vi.fn().mockResolvedValue([invoice]) };
  prisma.travelSupplierPayable = { ...(prisma.travelSupplierPayable || {}), findMany: vi.fn().mockResolvedValue([]) };
  prisma.commissionData = { ...(prisma.commissionData || {}), findMany: vi.fn().mockResolvedValue([]) };
  prisma.payment = { ...(prisma.payment || {}), findMany: vi.fn().mockResolvedValue([
    { id: 101, invoiceId: 51, status: "SUCCESS", amount: 10000, currency: "INR", gateway: "razorpay", gatewayId: "pay-101", metadata: JSON.stringify({ kind: "tmc-instalment", tripId: 8, participantId: 11, travelInvoiceId: 51 }) },
    { id: 102, invoiceId: 51, status: "FAILED", amount: 20000, currency: "INR", gateway: "razorpay", metadata: JSON.stringify({ travelInvoiceId: 51 }) },
  ]) };
  prisma.tripPaymentPlan.findMany.mockResolvedValue([{ tripId: 8, gstRate: 5 }]);
  prisma.contact = { ...(prisma.contact || {}), findMany: vi.fn().mockResolvedValue([{ id: 9, billingStateCode: "KA" }]) };

  const partial = await request(makeApp()).post("/api/travel/tally/sync-queue/prepare").set(auth()).send({ subBrand: "tmc" });
  expect(partial.status).toBe(200);
  expect(prisma.travelTallySyncQueue.updateMany).toHaveBeenCalledWith(expect.objectContaining({ data: { status: "CANCELLED" } }));
  expect(prisma.travelTallySyncQueue.upsert).toHaveBeenCalledTimes(1);
  const receipt = prisma.travelTallySyncQueue.upsert.mock.calls[0][0].create;
  expect(receipt).toMatchObject({ sourceType: "TRAVEL_INVOICE_PAYMENT", sourceId: 101, reference: "REC-PAY-101", tripId: 8 });
  expect(JSON.parse(receipt.payloadJson)).toMatchObject({ invoiceId: 51, invoiceNum: "TINV-51", billReference: null, costCentreCode: "TMC-TRIP-8" });

  invoice.status = "Paid";
  prisma.payment.findMany.mockResolvedValue([
    { id: 101, invoiceId: 51, status: "SUCCESS", amount: 10000, currency: "INR", gateway: "razorpay", metadata: JSON.stringify({ travelInvoiceId: 51 }) },
    { id: 103, invoiceId: 51, status: "SUCCESS", amount: 20000, currency: "INR", gateway: "razorpay", metadata: JSON.stringify({ travelInvoiceId: 51 }) },
  ]);
  prisma.travelTallySyncQueue.upsert.mockClear();
  const paid = await request(makeApp()).post("/api/travel/tally/sync-queue/prepare").set(auth()).send({ subBrand: "tmc" });
  expect(paid.status).toBe(200);
  const entries = prisma.travelTallySyncQueue.upsert.mock.calls.map(([args]) => args.create);
  expect(entries.filter((entry) => entry.transactionType === "SALES")).toHaveLength(1);
  expect(entries.filter((entry) => entry.transactionType === "RECEIPT")).toHaveLength(2);
});

describe("travel Tally cost centre sources", () => {
  test("lists itineraries, TMC trips, and quote-only trips", async () => {
    prisma.itinerary.findMany.mockResolvedValue([{ id: 3, destination: "Agra", subBrand: "rfu" }]);
    prisma.tmcTrip.findMany.mockResolvedValue([{ id: 8, tripCode: "SCHOOL-8", destination: "Singapore" }]);
    prisma.travelQuote.findMany.mockResolvedValue([{ id: 12, subBrand: "visasure", contact: { name: "Customer One" } }]);

    const response = await request(makeApp()).get("/api/travel/tally/cost-centres").set(auth());

    expect(response.status).toBe(200);
    expect(response.body.sources).toEqual(expect.arrayContaining([
      expect.objectContaining({ sourceType: "ITINERARY", code: "TRIP-3" }),
      expect.objectContaining({ sourceType: "TMC_TRIP", code: "TMC-TRIP-8" }),
      expect.objectContaining({ sourceType: "QUOTE", code: "QUOTE-12" }),
    ]));
    expect(response.body.pagination).toEqual({ page: 1, limit: 50, hasMore: false });
    expect(response.body.sourcePagination).toEqual({ page: 1, limit: 100, hasMore: false });
    expect(prisma.itinerary.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { tenantId: 1, status: { in: ["draft", "sent", "revised", "accepted", "advance_paid", "fully_paid"] } },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      skip: 0,
      take: 101,
    }));
  });

  test("caps page sizes and reports another source page without truncating it permanently", async () => {
    prisma.itinerary.findMany.mockResolvedValue(Array.from({ length: 101 }, (_, index) => ({ id: 200 - index, destination: `Trip ${index}` })));

    const response = await request(makeApp()).get("/api/travel/tally/cost-centres?page=2&limit=999&sourcePage=2&sourceLimit=999").set(auth());

    expect(response.status).toBe(200);
    expect(response.body.sources).toHaveLength(100);
    expect(response.body.sourcePagination).toEqual({ page: 2, limit: 100, hasMore: true });
    expect(prisma.travelTallyCostCentre.findMany).toHaveBeenCalledWith(expect.objectContaining({ skip: 100, take: 101 }));
    expect(prisma.itinerary.findMany).toHaveBeenCalledWith(expect.objectContaining({ skip: 100, take: 101 }));
  });

  test("returns the last successful voucher sync time for each cost centre", async () => {
    const syncedAt = new Date("2026-09-15T10:00:00.000Z");
    prisma.travelTallyCostCentre.findMany.mockResolvedValue([
      { id: 1, tenantId: 1, sourceType: "ITINERARY", sourceId: 3, code: "TRIP-3", syncStatus: "SYNCED", voucherSyncStatus: "FAILED", lastVoucherSyncAt: syncedAt },
    ]);

    const response = await request(makeApp()).get("/api/travel/tally/cost-centres").set(auth());

    expect(response.status).toBe(200);
    expect(response.body.costCentres[0].voucherSyncStatus).toBe("FAILED");
    expect(response.body.costCentres[0].lastVoucherSyncAt).toBe(syncedAt.toISOString());
    expect(prisma.travelTallySyncLog.findMany).not.toHaveBeenCalled();
  });

  test("prepares missing cost centres in a bounded deterministic batch", async () => {
    prisma.tmcTrip.findMany.mockResolvedValue([{ id: 8, tripCode: "SCHOOL-8", destination: "Singapore" }]);

    const response = await request(makeApp()).post("/api/travel/tally/cost-centres/prepare-missing").set(auth()).send({ sourceType: "TMC_TRIP", afterSourceId: 3, limit: 500 });

    expect(response.status).toBe(201);
    expect(response.body).toEqual(expect.objectContaining({ sourceType: "TMC_TRIP", created: 1, processed: 1, nextAfterSourceId: 8, done: true }));
    expect(prisma.tmcTrip.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { tenantId: 1, id: { gt: 3 } },
      orderBy: { id: "asc" },
      take: 100,
    }));
    expect(prisma.travelTallyCostCentre.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { tenantId: 1, sourceType: "TMC_TRIP", sourceId: { in: [8] } },
    }));
    expect(prisma.travelTallyCostCentre.upsert).toHaveBeenCalledTimes(1);
    expect(prisma.travelTallyCostCentre.upsert).toHaveBeenCalledWith(expect.objectContaining({
      create: expect.objectContaining({ sourceType: "TMC_TRIP", sourceId: 8, code: "TMC-TRIP-8" }),
    }));
  });

  test("rejects an invalid bulk source before reading tenant data", async () => {
    const response = await request(makeApp()).post("/api/travel/tally/cost-centres/prepare-missing").set(auth()).send({ sourceType: "OTHER" });

    expect(response.status).toBe(400);
    expect(response.body.code).toBe("INVALID_COST_CENTRE_SOURCE");
    expect(prisma.itinerary.findMany).not.toHaveBeenCalled();
    expect(prisma.tmcTrip.findMany).not.toHaveBeenCalled();
    expect(prisma.travelQuote.findMany).not.toHaveBeenCalled();
  });

  test("returns 404 for a source outside the authenticated tenant", async () => {
    prisma.tmcTrip.findFirst.mockResolvedValue(null);

    const response = await request(makeApp()).post("/api/travel/tally/cost-centres").set(auth()).send({ sourceType: "TMC_TRIP", sourceId: 999 });

    expect(response.status).toBe(404);
    expect(response.body.code).toBe("COST_CENTRE_SOURCE_NOT_FOUND");
    expect(prisma.tmcTrip.findFirst).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: 999, tenantId: 1 },
    }));
    expect(prisma.travelTallyCostCentre.upsert).not.toHaveBeenCalled();
  });
});

describe("travel Tally route guards and envelopes", () => {
  test.each([
    "/api/travel/tally/master-bank-details",
    "/api/travel/tally/master-details",
  ])("rejects an invalid bank account number on %s", async (path) => {
    const response = await request(makeApp())
      .put(path)
      .set(auth())
      .send({ bankDetails: { accountNumber: "not-a-bank-account" } });

    expect(response.status).toBe(400);
    expect(response.body.code).toBe("INVALID_BANK_ACCOUNT_NUMBER");
  });

  test("requires authentication", async () => {
    const response = await request(makeApp()).get("/api/travel/tally/masters");
    expect([401, 403]).toContain(response.status);
  });

  test("rejects a non-travel tenant", async () => {
    prisma.tenant.findUnique.mockResolvedValue({ id: 1, vertical: "generic", name: "Generic", slug: "generic" });
    const response = await request(makeApp()).get("/api/travel/tally/masters").set(auth());
    expect(response.status).toBe(403);
    expect(response.body.code).toBe("WRONG_VERTICAL");
  });

  test("returns tenant-scoped masters in a stable envelope", async () => {
    prisma.travelTallyLedger.findMany.mockResolvedValue([{ id: 10, tenantId: 1, ledgerName: "Bank" }]);
    const response = await request(makeApp()).get("/api/travel/tally/masters?subBrand=tmc").set(auth());
    expect(response.status).toBe(200);
    expect(response.body.ledgers).toHaveLength(1);
    expect(prisma.travelTallyLedger.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { tenantId: 1, subBrand: "tmc" },
      orderBy: [{ ledgerCategory: "asc" }, { ledgerName: "asc" }],
    }));
  });

  test("returns a tenant-scoped, capped sync queue", async () => {
    const response = await request(makeApp()).get("/api/travel/tally/sync-queue").set(auth());
    expect(response.status).toBe(200);
    expect(response.body).toEqual({ queue: [] });
    expect(prisma.travelTallySyncQueue.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { tenantId: 1 },
      orderBy: { createdAt: "desc" },
      take: 500,
    }));
  });
});

describe("travel Tally ledger references", () => {
  test.each([
    ["payment-accounts", { mode: "bank", accountName: "Primary", ledgerId: "not-an-id" }],
    ["tax-masters", { taxName: "GST", taxType: "GST", rate: 18, ledgerId: -2 }],
  ])("rejects invalid ledger ids for %s", async (path, body) => {
    const response = await request(makeApp()).post(`/api/travel/tally/${path}`).set(auth()).send(body);
    expect(response.status).toBe(400);
    expect(response.body.code).toBe("INVALID_LEDGER_ID");
  });

  test.each([
    ["payment-accounts", { mode: "bank", accountName: "Primary", ledgerId: 999 }],
    ["tax-masters", { taxName: "GST", taxType: "GST", rate: 18, ledgerId: 999 }],
  ])("rejects a ledger outside the current tenant for %s", async (path, body) => {
    prisma.travelTallyLedger.findFirst.mockResolvedValue(null);
    const response = await request(makeApp()).post(`/api/travel/tally/${path}`).set(auth()).send(body);
    expect(response.status).toBe(404);
    expect(response.body.code).toBe("LEDGER_NOT_FOUND");
    expect(prisma.travelTallyLedger.findFirst).toHaveBeenCalledWith({
      where: { id: 999, tenantId: 1 },
      select: { id: true },
    });
    expect(prisma.travelTallyPaymentAccount.upsert).not.toHaveBeenCalled();
    expect(prisma.travelTallyTaxMaster.upsert).not.toHaveBeenCalled();
  });

  test("creates a payment account only after validating an owned ledger", async () => {
    prisma.travelTallyLedger.findFirst.mockResolvedValue({ id: 20 });
    prisma.travelTallyPaymentAccount.upsert.mockResolvedValue({ id: 30, tenantId: 1, ledgerId: 20, mode: "bank", accountName: "Primary" });
    const response = await request(makeApp())
      .post("/api/travel/tally/payment-accounts")
      .set(auth())
      .send({ mode: "bank", accountName: "Primary", ledgerId: 20 });
    expect(response.status).toBe(201);
    expect(response.body).toMatchObject({ id: 30, tenantId: 1, ledgerId: 20 });
    expect(prisma.travelTallyPaymentAccount.upsert).toHaveBeenCalledWith(expect.objectContaining({
      create: expect.objectContaining({ tenantId: 1, ledgerId: 20 }),
    }));
  });
});
