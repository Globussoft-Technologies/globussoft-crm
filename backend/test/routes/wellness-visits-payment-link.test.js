// @ts-check
/**
 * Unit tests for wellness payment-link generation and delivery.
 */

import { describe, test, expect, beforeEach, vi } from 'vitest';
import prisma from '../../lib/prisma.js';
import { createRequire } from 'node:module';
import express from 'express';
import request from 'supertest';

const mockCreateInvoicePaymentLink = vi.fn();
const mockSendEmail = vi.fn();
const mockSendBestEffort = vi.fn();
const mockCreatePatientNotification = vi.fn();
const mockLoadCouponForApply = vi.fn();
const mockGetOrCreateWallet = vi.fn();
const mockWriteWalletTransaction = vi.fn();

const requireCJS = createRequire(import.meta.url);
const paymentLinkModulePath = requireCJS.resolve('../../lib/paymentLink');
requireCJS.cache[paymentLinkModulePath] = {
  id: paymentLinkModulePath,
  filename: paymentLinkModulePath,
  loaded: true,
  exports: {
    createInvoicePaymentLink: (...args) => mockCreateInvoicePaymentLink(...args),
    resolveGateway: vi.fn(() => 'razorpay'),
    gatewayAvailability: vi.fn(() => ({ razorpay: true, stripe: false })),
  },
};

const emailSenderModulePath = requireCJS.resolve('../../lib/emailSender');
requireCJS.cache[emailSenderModulePath] = {
  id: emailSenderModulePath,
  filename: emailSenderModulePath,
  loaded: true,
  exports: {
    sendEmail: (...args) => mockSendEmail(...args),
  },
};

const whatsappWebClientModulePath = requireCJS.resolve('../../services/whatsappWebClient');
requireCJS.cache[whatsappWebClientModulePath] = {
  id: whatsappWebClientModulePath,
  filename: whatsappWebClientModulePath,
  loaded: true,
  exports: {
    sendBestEffort: (...args) => mockSendBestEffort(...args),
  },
};


const patientNotificationServiceModulePath = requireCJS.resolve('../../lib/patientNotificationService');
requireCJS.cache[patientNotificationServiceModulePath] = {
  id: patientNotificationServiceModulePath,
  filename: patientNotificationServiceModulePath,
  loaded: true,
  exports: {
    createPatientNotification: (...args) => mockCreatePatientNotification(...args),
    listPatientNotifications: vi.fn().mockResolvedValue({ items: [], unreadCount: 0 }),
    markPatientNotificationRead: vi.fn().mockResolvedValue(null),
    markAllPatientNotificationsRead: vi.fn().mockResolvedValue(0),
    toPublic: (n) => n,
  },
};

const couponApplyModulePath = requireCJS.resolve('../../lib/couponApply');
requireCJS.cache[couponApplyModulePath] = {
  id: couponApplyModulePath,
  filename: couponApplyModulePath,
  loaded: true,
  exports: {
    loadCouponForApply: (...args) => mockLoadCouponForApply(...args),
  },
};

const wellnessWalletModulePath = requireCJS.resolve('../../lib/wellnessWallet');
requireCJS.cache[wellnessWalletModulePath] = {
  id: wellnessWalletModulePath,
  filename: wellnessWalletModulePath,
  loaded: true,
  exports: {
    getOrCreateWallet: (...args) => mockGetOrCreateWallet(...args),
    writeWalletTransaction: (...args) => mockWriteWalletTransaction(...args),
  },
};

prisma.visit = prisma.visit || {};
prisma.visit.findFirst = vi.fn();
prisma.visit.findUnique = vi.fn();
prisma.visit.update = vi.fn();

prisma.patient = prisma.patient || {};
prisma.patient.findUnique = vi.fn();
prisma.patient.update = vi.fn();

prisma.contact = prisma.contact || {};
prisma.contact.findUnique = vi.fn();
prisma.contact.findFirst = vi.fn();
prisma.contact.create = vi.fn();

prisma.invoice = prisma.invoice || {};
prisma.invoice.findFirst = vi.fn();
prisma.invoice.create = vi.fn();

prisma.payment = prisma.payment || {};
prisma.payment.findMany = vi.fn().mockResolvedValue([]);
prisma.payment.findFirst = vi.fn().mockResolvedValue(null);
prisma.payment.update = vi.fn().mockResolvedValue({ id: 1 });

prisma.tenant = prisma.tenant || {};
prisma.tenant.findUnique = vi.fn();

prisma.service = prisma.service || {};
prisma.service.findFirst = vi.fn();

prisma.serviceConsumption = prisma.serviceConsumption || {};
prisma.serviceConsumption.findMany = vi.fn();

prisma.product = prisma.product || {};
prisma.product.findMany = vi.fn();

prisma.drug = prisma.drug || {};
prisma.drug.findMany = vi.fn();

prisma.coupon = prisma.coupon || {};
prisma.coupon.update = vi.fn();

prisma.loyaltyConfig = prisma.loyaltyConfig || {};
prisma.loyaltyConfig.findUnique = vi.fn().mockResolvedValue(null);
prisma.loyaltyTransaction = prisma.loyaltyTransaction || {};
prisma.loyaltyTransaction.findFirst = vi.fn().mockResolvedValue(null);
prisma.loyaltyTransaction.aggregate = vi.fn().mockResolvedValue({ _sum: { points: 0 } });
prisma.loyaltyTransaction.create = vi.fn().mockResolvedValue({ id: 1 });

prisma.auditLog = { create: vi.fn().mockResolvedValue({ id: 1 }), findFirst: vi.fn().mockResolvedValue(null) };
prisma.automationRule = { findMany: vi.fn().mockResolvedValue([]) };
prisma.webhook = { findMany: vi.fn().mockResolvedValue([]) };
prisma.autoConsumptionRule = { findMany: vi.fn() };

const wellnessRouter = requireCJS('../../routes/wellness');
const permissionModule = requireCJS('../../middleware/requirePermission');
const { seedRolePermissionCache } = requireCJS('../helpers/rbacFixtures');

function makeApp({
  tenantId = 1,
  userId = 7,
  role = 'ADMIN',
  wellnessRole = 'doctor',
  vertical = 'wellness',
} = {}) {
  seedRolePermissionCache(permissionModule, { tenantId, userId, role, vertical });
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    req.user = { userId, tenantId, role, wellnessRole, vertical };
    next();
  });
  app.use('/api/wellness', wellnessRouter);
  return app;
}

beforeEach(() => {
  process.env.FRONTEND_URL = 'https://app.example.com';

  mockCreateInvoicePaymentLink.mockReset();
  mockSendEmail.mockReset();
  mockSendBestEffort.mockReset();
  mockCreatePatientNotification.mockReset();
  mockLoadCouponForApply.mockReset();
  mockGetOrCreateWallet.mockReset();
  mockWriteWalletTransaction.mockReset();
  mockCreateInvoicePaymentLink.mockResolvedValue({
    url: 'https://rzp.io/l/test-visit-link',
    gateway: 'razorpay',
    paymentId: 99,
  });
  mockLoadCouponForApply.mockResolvedValue({ error: { status: 404, code: 'COUPON_NOT_FOUND', message: 'Coupon not found' } });
  mockGetOrCreateWallet.mockResolvedValue({ id: 5 });
  mockWriteWalletTransaction.mockResolvedValue({ id: 6 });

  prisma.visit.findFirst.mockReset();
  prisma.visit.update.mockReset();
  prisma.patient.findUnique.mockReset();
  prisma.patient.update.mockReset();
  prisma.contact.findUnique.mockReset();
  prisma.contact.findFirst.mockReset();
  prisma.contact.create.mockReset();
  prisma.invoice.findFirst.mockReset();
  prisma.invoice.create.mockReset();
  prisma.payment.findMany.mockReset();
  prisma.payment.findFirst.mockReset();
  prisma.payment.update.mockReset();
  prisma.tenant.findUnique.mockReset();
  prisma.autoConsumptionRule.findMany.mockReset();
  prisma.service.findFirst.mockReset();
  prisma.serviceConsumption.findMany.mockReset();
  prisma.product.findMany.mockReset();
  prisma.drug.findMany.mockReset();
  prisma.coupon.update.mockReset();

  prisma.service.findFirst.mockResolvedValue(null);
  prisma.serviceConsumption.findMany.mockResolvedValue([]);
  prisma.product.findMany.mockResolvedValue([]);
  prisma.drug.findMany.mockResolvedValue([]);

  prisma.visit.update.mockResolvedValue({
    id: 1,
    tenantId: 1,
    patientId: 42,
    serviceId: 10,
    doctorId: 5,
    status: 'completed',
    amountCharged: 1500,
    paymentLinkUrl: 'https://rzp.io/l/test-visit-link',
    paymentLinkGeneratedAt: new Date('2026-07-21T07:00:00.000Z'),
  });

  prisma.visit.findFirst.mockResolvedValue({
    id: 1,
    tenantId: 1,
    patientId: 42,
    serviceId: 10,
    doctorId: 5,
    status: 'booked',
    amountCharged: 1500,
  });

  prisma.patient.findUnique.mockResolvedValue({
    id: 42,
    tenantId: 1,
    name: 'Anita Sharma',
    email: 'anita@example.com',
    phone: '+919876543210',
    contactId: 100,
  });

  prisma.contact.findUnique.mockResolvedValue({
    id: 100,
    tenantId: 1,
    name: 'Anita Sharma',
    email: 'anita@example.com',
    phone: '+919876543210',
  });

  prisma.invoice.findFirst.mockResolvedValue(null);
  prisma.invoice.create.mockImplementation((args) => {
    const amount = args?.data?.amount != null ? Number(args.data.amount) : 1500;
    return Promise.resolve({
      id: 200,
      tenantId: 1,
      invoiceNum: 'WLV-1-1234567890123',
      amount,
      contactId: args?.data?.contactId || 100,
      visitId: args?.data?.visitId || 1,
    });
  });
  prisma.payment.findMany.mockResolvedValue([]);
  prisma.payment.findFirst.mockResolvedValue(null);
  prisma.payment.update.mockResolvedValue({ id: 1 });

  prisma.tenant.findUnique.mockResolvedValue({ id: 1, name: 'Enhanced Wellness', vertical: 'wellness' });
  prisma.autoConsumptionRule.findMany.mockResolvedValue([]);
});

describe('PUT /api/wellness/visits/:id payment link hook', () => {
  test('completing a charged visit creates an invoice and payment link', async () => {
    const res = await request(makeApp())
      .put('/api/wellness/visits/1')
      .send({ status: 'completed', notes: '', amountCharged: 1500 });

    expect(res.status).toBe(200);
    expect(res.body.paymentLinkUrl).toBe('https://rzp.io/l/test-visit-link');
    expect(prisma.invoice.create).toHaveBeenCalledTimes(1);
    expect(prisma.invoice.create.mock.calls[0][0].data).toMatchObject({
      patientId: 42,
      customerName: 'Anita Sharma',
      customerEmail: 'anita@example.com',
      customerPhone: '+919876543210',
      lineItemsJson: '[]',
    });
    expect(mockCreateInvoicePaymentLink).toHaveBeenCalledTimes(1);
    expect(prisma.visit.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 1 },
        data: expect.objectContaining({ paymentLinkUrl: 'https://rzp.io/l/test-visit-link' }),
      }),
    );
  });

  test('uses the final visit bill for the linked invoice and payment link when it exceeds the service price', async () => {
    prisma.visit.update.mockResolvedValue({
      id: 1,
      tenantId: 1,
      patientId: 42,
      serviceId: 10,
      doctorId: 5,
      status: 'completed',
      amountCharged: 5000,
      paymentLinkUrl: 'https://rzp.io/l/test-visit-link',
      paymentLinkGeneratedAt: new Date('2026-07-21T07:00:00.000Z'),
    });

    const res = await request(makeApp())
      .put('/api/wellness/visits/1')
      .send({ status: 'completed', notes: '', amountCharged: 5000 });

    expect(res.status).toBe(200);
    expect(prisma.invoice.create).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ amount: 5000 }) }),
    );
    expect(mockCreateInvoicePaymentLink).toHaveBeenCalledWith(
      expect.objectContaining({ invoice: expect.objectContaining({ amount: 5000 }) }),
    );
  });

  test('completing a visit with no charge does not create an invoice or payment link', async () => {
    prisma.visit.findFirst.mockResolvedValue({
      id: 1,
      tenantId: 1,
      patientId: 42,
      status: 'booked',
      amountCharged: 0,
    });
    prisma.visit.update.mockResolvedValue({
      id: 1,
      tenantId: 1,
      patientId: 42,
      status: 'completed',
      amountCharged: 0,
    });

    const res = await request(makeApp())
      .put('/api/wellness/visits/1')
      .send({ status: 'completed', notes: '', amountCharged: 0 });

    expect(res.status).toBe(200);
    expect(prisma.invoice.create).not.toHaveBeenCalled();
    expect(mockCreateInvoicePaymentLink).not.toHaveBeenCalled();
    expect(res.body).not.toHaveProperty('paymentLinkUrl');
  });

  test('non-completion status transitions do not create an invoice or payment link', async () => {
    prisma.visit.findFirst.mockResolvedValue({
      id: 1,
      tenantId: 1,
      patientId: 42,
      status: 'booked',
      amountCharged: 1500,
    });
    prisma.visit.update.mockResolvedValue({
      id: 1,
      tenantId: 1,
      patientId: 42,
      status: 'in-treatment',
      amountCharged: 1500,
    });

    const res = await request(makeApp())
      .put('/api/wellness/visits/1')
      .send({ status: 'in-treatment' });

    expect(res.status).toBe(200);
    expect(prisma.invoice.create).not.toHaveBeenCalled();
    expect(mockCreateInvoicePaymentLink).not.toHaveBeenCalled();
  });

  test('gateway failure does not fail the visit update', async () => {
    mockCreateInvoicePaymentLink.mockResolvedValue({
      error: 'Razorpay is not configured for this account.',
      code: 'NO_GATEWAY',
    });

    const res = await request(makeApp())
      .put('/api/wellness/visits/1')
      .send({ status: 'completed', notes: '', amountCharged: 1500 });

    expect(res.status).toBe(200);
    expect(res.body.status).toBe('completed');
    const urlUpdates = (prisma.visit.update.mock.calls || []).filter(([args]) => args?.data?.paymentLinkUrl);
    expect(urlUpdates).toHaveLength(0);
  });

  test('patient without a contact gets a lazily created contact linked to the invoice', async () => {
    prisma.patient.findUnique.mockResolvedValue({
      id: 42,
      tenantId: 1,
      name: 'New Patient',
      email: 'new@example.com',
      phone: '+919999999999',
      contactId: null,
    });
    prisma.contact.findUnique.mockResolvedValue(null);
    prisma.contact.findFirst.mockResolvedValue(null);
    prisma.contact.create.mockResolvedValue({
      id: 101,
      tenantId: 1,
      name: 'New Patient',
      email: 'new@example.com',
      phone: '+919999999999',
    });

    await request(makeApp())
      .put('/api/wellness/visits/1')
      .send({ status: 'completed', notes: '', amountCharged: 1500 });

    expect(prisma.contact.create).toHaveBeenCalledTimes(1);
    expect(prisma.patient.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 42 },
        data: { contactId: 101 },
      }),
    );
    expect(prisma.invoice.create).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ contactId: 101 }) }),
    );
  });

  test('completing a visit with a coupon stores couponBreakdown and generates link for the adjusted balance', async () => {
    prisma.visit.findFirst.mockResolvedValue({
      id: 1,
      tenantId: 1,
      patientId: 42,
      serviceId: 10,
      doctorId: 5,
      status: 'booked',
      amountCharged: 7500,
    });
    prisma.visit.update.mockResolvedValue({
      id: 1,
      tenantId: 1,
      patientId: 42,
      serviceId: 10,
      doctorId: 5,
      status: 'completed',
      amountCharged: 7500,
      paymentLinkUrl: 'https://rzp.io/l/test-visit-link',
      paymentLinkGeneratedAt: new Date('2026-07-21T07:00:00.000Z'),
      couponBreakdown: JSON.stringify({
        baseAmount: 7500,
        discount: 2500,
        excess: 0,
        lockingFee: 0,
        balance: 5000,
        couponCode: 'FLAT2500',
      }),
    });
    mockLoadCouponForApply.mockResolvedValue({
      coupon: {
        id: 77,
        code: 'FLAT2500',
        discountType: 'FLAT',
        discountValue: 2500,
        serviceIds: null,
      },
    });

    const res = await request(makeApp())
      .put('/api/wellness/visits/1')
      .send({ status: 'completed', notes: '', amountCharged: 7500, couponCode: 'FLAT2500' });

    expect(res.status).toBe(200);
    expect(res.body.couponBreakdown).toEqual({
      baseAmount: 7500,
      discount: 2500,
      excess: 0,
      lockingFee: 0,
      balance: 5000,
      couponCode: 'FLAT2500',
    });
    expect(prisma.visit.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 1 },
        data: expect.objectContaining({
          couponBreakdown: JSON.stringify({
            baseAmount: 7500,
            discount: 2500,
            excess: 0,
            lockingFee: 0,
          balance: 5000,
          couponCode: 'FLAT2500',
          serviceAmount: 7500,
          inventoryTotal: 0,
          }),
        }),
      }),
    );
    expect(mockCreateInvoicePaymentLink).toHaveBeenCalledWith(
      expect.objectContaining({
        invoice: expect.objectContaining({ amount: 5000 }),
      }),
    );
  });

  test('completing a visit with a fully-covering coupon stores couponBreakdown and marks paid with no link', async () => {
    prisma.visit.findFirst.mockResolvedValue({
      id: 1,
      tenantId: 1,
      patientId: 42,
      serviceId: 10,
      doctorId: 5,
      status: 'booked',
      amountCharged: 5500,
    });
    prisma.visit.update.mockResolvedValue({
      id: 1,
      tenantId: 1,
      patientId: 42,
      serviceId: 10,
      doctorId: 5,
      status: 'completed',
      amountCharged: 5500,
      paymentLinkUrl: null,
      paymentLinkGeneratedAt: null,
      paymentStatus: 'paid',
      couponBreakdown: JSON.stringify({
        baseAmount: 5500,
        discount: 5500,
        excess: 4500,
        lockingFee: 0,
        balance: 0,
        couponCode: 'TATA',
      }),
    });
    mockLoadCouponForApply.mockResolvedValue({
      coupon: {
        id: 88,
        code: 'TATA',
        discountType: 'FLAT',
        discountValue: 10000,
        serviceIds: null,
      },
    });

    const res = await request(makeApp())
      .put('/api/wellness/visits/1')
      .send({ status: 'completed', notes: '', amountCharged: 5500, couponCode: 'TATA' });

    expect(res.status).toBe(200);
    expect(res.body.couponBreakdown).toEqual({
      baseAmount: 5500,
      discount: 5500,
      excess: 4500,
      lockingFee: 0,
      balance: 0,
      couponCode: 'TATA',
    });
    expect(res.body.paymentStatus).toBe('paid');
    expect(mockCreateInvoicePaymentLink).not.toHaveBeenCalled();
    expect(prisma.visit.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 1 },
        data: expect.objectContaining({
          paymentStatus: 'paid',
          couponBreakdown: JSON.stringify({
            baseAmount: 5500,
            discount: 5500,
            excess: 4500,
            lockingFee: 0,
          balance: 0,
          couponCode: 'TATA',
          serviceAmount: 5500,
          inventoryTotal: 0,
          }),
        }),
      }),
    );
  });
});

describe('POST /api/wellness/visits/:id/payment-link regeneration', () => {
  test('returns a payment link for a completed charged visit and persists it', async () => {
    prisma.visit.findFirst.mockResolvedValue({
      id: 1,
      tenantId: 1,
      patientId: 42,
      status: 'completed',
      amountCharged: 1500,
    });

    const res = await request(makeApp())
      .post('/api/wellness/visits/1/payment-link')
      .send();

    expect(res.status).toBe(200);
    expect(res.body.url).toBe('https://rzp.io/l/test-visit-link');
    expect(res.body.gateway).toBe('razorpay');
    expect(prisma.visit.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 1 },
        data: expect.objectContaining({ paymentLinkUrl: 'https://rzp.io/l/test-visit-link' }),
      }),
    );
  });

  test('returns 400 when the visit is not completed', async () => {
    prisma.visit.findFirst.mockResolvedValue({
      id: 1,
      tenantId: 1,
      patientId: 42,
      status: 'booked',
      amountCharged: 1500,
    });

    const res = await request(makeApp())
      .post('/api/wellness/visits/1/payment-link')
      .send();

    expect(res.status).toBe(400);
    expect(res.body.code).toBe('VISIT_NOT_COMPLETED');
  });

  test('returns 400 when the visit has no charge', async () => {
    prisma.visit.findFirst.mockResolvedValue({
      id: 1,
      tenantId: 1,
      patientId: 42,
      status: 'completed',
      amountCharged: 0,
    });

    const res = await request(makeApp())
      .post('/api/wellness/visits/1/payment-link')
      .send();

    expect(res.status).toBe(400);
    expect(res.body.code).toBe('VISIT_NO_CHARGE');
  });

  test('returns 502 when the payment gateway returns an error', async () => {
    prisma.visit.findFirst.mockResolvedValue({
      id: 1,
      tenantId: 1,
      patientId: 42,
      status: 'completed',
      amountCharged: 1500,
    });
    mockCreateInvoicePaymentLink.mockResolvedValue({ error: 'Gateway error', code: 'GATEWAY_ERROR' });

    const res = await request(makeApp())
      .post('/api/wellness/visits/1/payment-link')
      .send();

    expect(res.status).toBe(502);
    expect(res.body.code).toBe('GATEWAY_ERROR');
  });

  test('returns 502 when the gateway succeeds without a hosted URL', async () => {
    prisma.visit.findFirst.mockResolvedValue({
      id: 1,
      tenantId: 1,
      patientId: 42,
      status: 'completed',
      amountCharged: 1500,
    });
    mockCreateInvoicePaymentLink.mockResolvedValue({ gateway: 'razorpay', paymentId: 99 });

    const res = await request(makeApp())
      .post('/api/wellness/visits/1/payment-link')
      .send();

    expect(res.status).toBe(502);
    expect(res.body.code).toBe('GATEWAY_LINK_URL_MISSING');
  });

  test('returns 400 when the visit is already paid', async () => {
    prisma.visit.findFirst.mockResolvedValue({
      id: 1,
      tenantId: 1,
      patientId: 42,
      status: 'completed',
      amountCharged: 1500,
      paymentStatus: 'paid',
    });

    const res = await request(makeApp())
      .post('/api/wellness/visits/1/payment-link')
      .send();

    expect(res.status).toBe(400);
    expect(res.body.code).toBe('VISIT_ALREADY_PAID');
    expect(mockCreateInvoicePaymentLink).not.toHaveBeenCalled();
  });

  test('regenerating a payment link uses the coupon-adjusted balance from couponBreakdown', async () => {
    prisma.visit.findFirst.mockResolvedValue({
      id: 1,
      tenantId: 1,
      patientId: 42,
      status: 'completed',
      amountCharged: 7500,
      paymentStatus: 'unpaid',
      couponBreakdown: JSON.stringify({
        baseAmount: 7500,
        discount: 2500,
        excess: 0,
        lockingFee: 0,
        balance: 5000,
        couponCode: 'FLAT2500',
      }),
    });

    const res = await request(makeApp())
      .post('/api/wellness/visits/1/payment-link')
      .send();

    expect(res.status).toBe(200);
    expect(mockCreateInvoicePaymentLink).toHaveBeenCalledWith(
      expect.objectContaining({
        invoice: expect.objectContaining({ amount: 5000 }),
      }),
    );
  });

  test('includes inventory usage in the payment-link amount', async () => {
    prisma.visit.findFirst.mockResolvedValue({
      id: 1,
      tenantId: 1,
      patientId: 42,
      serviceId: 10,
      status: 'completed',
      amountCharged: 5000,
    });
    prisma.service.findFirst.mockResolvedValue({
      id: 10,
      name: 'Shila Massage Hot Stone Therapy',
      basePrice: 5000,
    });
    prisma.serviceConsumption.findMany.mockResolvedValue([
      {
        id: 7,
        productName: 'Derma Facial Cream',
        qty: 1,
        unitCost: 499,
        usageValue: 499,
        salePrice: 499,
        productId: null,
        drugId: null,
        unit: 'piece',
        productCode: null,
        transactionType: 'Sale',
        sourceType: 'MANUAL',
        createdAt: new Date('2026-09-11T00:00:00.000Z'),
      },
    ]);

    const res = await request(makeApp())
      .post('/api/wellness/visits/1/payment-link')
      .send();

    expect(res.status).toBe(200);
    expect(prisma.visit.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 1 },
        data: expect.objectContaining({ amountCharged: 5499 }),
      }),
    );
    expect(mockCreateInvoicePaymentLink).toHaveBeenCalledWith(
      expect.objectContaining({
        invoice: expect.objectContaining({ amount: 5499 }),
      }),
    );
    const lineItems = JSON.parse(
      prisma.invoice.create.mock.calls[0][0].data.lineItemsJson,
    );
    expect(lineItems).toEqual([
      expect.objectContaining({
        type: 'service',
        name: 'Shila Massage Hot Stone Therapy',
        quantity: 1,
        amount: 5000,
      }),
      expect.objectContaining({
        type: 'product',
        name: 'Derma Facial Cream',
        quantity: 1,
        amount: 499,
      }),
    ]);
  });

  test('replaces a stale no-coupon breakdown when inventory is added later', async () => {
    prisma.visit.findFirst.mockResolvedValue({
      id: 1,
      tenantId: 1,
      patientId: 42,
      serviceId: 10,
      status: 'completed',
      amountCharged: 5000,
      couponBreakdown: JSON.stringify({
        baseAmount: 5000,
        discount: 0,
        excess: 0,
        lockingFee: 0,
        balance: 5000,
        couponCode: null,
      }),
    });
    prisma.service.findFirst.mockResolvedValue({ basePrice: 4500 });
    prisma.serviceConsumption.findMany.mockResolvedValue([
      {
        id: 7,
        productName: 'Derma Facial Cream',
        qty: 1,
        unitCost: 499,
        usageValue: 499,
        salePrice: 499,
        productId: null,
        drugId: null,
        unit: 'piece',
        productCode: null,
        transactionType: 'Sale',
        sourceType: 'PRESCRIPTION',
        createdAt: new Date('2026-09-11T00:00:00.000Z'),
      },
    ]);

    const res = await request(makeApp())
      .post('/api/wellness/visits/1/payment-link')
      .send();

    expect(res.status).toBe(200);
    expect(prisma.visit.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 1 },
        data: expect.objectContaining({
          amountCharged: 5499,
          couponBreakdown: expect.stringContaining('"inventoryTotal":499'),
        }),
      }),
    );
    expect(mockCreateInvoicePaymentLink).toHaveBeenCalledWith(
      expect.objectContaining({
        invoice: expect.objectContaining({ amount: 5499 }),
      }),
    );
  });
});

describe('POST /api/wellness/visits/:id/payment-link/send delivery', () => {
  test('returns the payment link and best-effort delivery statuses', async () => {
    prisma.visit.findFirst.mockResolvedValue({
      id: 1,
      tenantId: 1,
      patientId: 42,
      status: 'completed',
      amountCharged: 1500,
      paymentLinkUrl: 'https://rzp.io/l/test-visit-link',
    });
    mockSendEmail.mockResolvedValue({ sent: true });
    mockSendBestEffort.mockResolvedValue({ sent: true, status: 'SENT' });
    mockCreatePatientNotification.mockResolvedValue({ id: 900 });

    const res = await request(makeApp())
      .post('/api/wellness/visits/1/payment-link/send')
      .send();

    expect(res.status).toBe(200);
    expect(res.body.url).toBe('https://rzp.io/l/test-visit-link');
    expect(res.body.email).toBe('SENT');
    expect(res.body.whatsapp).toBe('SENT');
    expect(res.body.channel).toBe('email+whatsapp');
    expect(mockSendEmail).toHaveBeenCalledWith(
      expect.objectContaining({
        to: 'anita@example.com',
        subject: 'Your wellness payment link for INR 1,500',
      }),
    );
    expect(mockSendBestEffort).toHaveBeenCalledWith(
      expect.objectContaining({
        tenantId: 1,
        toPhone: '+919876543210',
      }),
    );
    expect(mockCreatePatientNotification).toHaveBeenCalledWith(
      expect.objectContaining({
        patientId: 42,
        tenantId: 1,
        title: 'Payment link sent',
        type: 'payment',
        link: 'https://rzp.io/l/test-visit-link',
      }),
    );
  });
});
