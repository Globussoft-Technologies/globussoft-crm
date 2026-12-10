/**
 * Caller-scoped package visibility and payment access.
 * Customer results must come from their linked patient's active or paused
 * TreatmentPlans, including private packages assigned directly by staff.
 */

import { beforeEach, describe, expect, test, vi } from 'vitest';
import prisma from '../../lib/prisma.js';
import express from 'express';
import request from 'supertest';
import jwt from 'jsonwebtoken';
import { createHmac } from 'node:crypto';
import { createRequire } from 'node:module';

prisma.patient = { ...(prisma.patient || {}), findFirst: vi.fn() };
prisma.treatmentPlan = { ...(prisma.treatmentPlan || {}), findMany: vi.fn(), findFirst: vi.fn(), create: vi.fn() };
prisma.servicePackage = { ...(prisma.servicePackage || {}), findMany: vi.fn(), findFirst: vi.fn() };
prisma.payment = { ...(prisma.payment || {}), findMany: vi.fn(), findFirst: vi.fn(), create: vi.fn(), update: vi.fn() };
prisma.invoice = { ...(prisma.invoice || {}), create: vi.fn() };
prisma.auditLog = { ...(prisma.auditLog || {}), create: vi.fn() };
prisma.service = { ...(prisma.service || {}), findMany: vi.fn() };
prisma.userRole = { ...(prisma.userRole || {}), findMany: vi.fn() };
prisma.tenant = { ...(prisma.tenant || {}), findUnique: vi.fn() };
prisma.tenantSetting = { ...(prisma.tenantSetting || {}), findUnique: vi.fn() };

const requireCJS = createRequire(import.meta.url);
const packagesRouter = requireCJS('../../routes/wellness_packages');
const permissionMiddleware = requireCJS('../../middleware/requirePermission');
const tenantVisibility = requireCJS('../../lib/tenantPageVisibility');
const paymentGateway = requireCJS('../../lib/tenantPaymentGateway');
const selfBookingPatient = requireCJS('../../lib/selfBookingPatient');
const patientContactLink = requireCJS('../../lib/patientContactLink');
const JWT_SECRET = process.env.JWT_SECRET || 'enterprise_super_secret_key_2026';
const TENANT_ID = 44;
const USER_ID = 55;
const razorpayOrderCreate = vi.fn();

function makeApp() {
  const app = express();
  app.use(express.json());
  app.use('/api/wellness', packagesRouter);
  return app;
}

function customerToken() {
  return jwt.sign({
    userId: USER_ID,
    tenantId: TENANT_ID,
    role: 'CUSTOMER',
    userType: 'CUSTOMER',
    isOwner: false,
  }, JWT_SECRET, { expiresIn: '1h' });
}

function staffToken() {
  return jwt.sign({
    userId: USER_ID,
    tenantId: TENANT_ID,
    role: 'USER',
    userType: 'STAFF',
    isOwner: false,
  }, JWT_SECRET, { expiresIn: '1h' });
}

function packageRow(id, { isActive = true, isPublic = false } = {}) {
  return {
    id,
    tenantId: TENANT_ID,
    name: `Package ${id}`,
    description: null,
    serviceIds: '[]',
    sessions: 4,
    discountPercent: 0,
    price: 1200,
    grossPrice: 1200,
    isActive,
    isPublic,
    createdAt: new Date('2026-11-01T00:00:00.000Z'),
  };
}

beforeEach(() => {
  prisma.patient.findFirst.mockReset();
  prisma.treatmentPlan.findMany.mockReset();
  prisma.treatmentPlan.findFirst.mockReset();
  prisma.treatmentPlan.create.mockReset();
  prisma.servicePackage.findMany.mockReset();
  prisma.servicePackage.findFirst.mockReset();
  prisma.payment.findMany.mockReset().mockResolvedValue([]);
  prisma.payment.findFirst.mockReset();
  prisma.payment.create.mockReset().mockResolvedValue({ id: 401, amount: 1200, currency: 'INR' });
  prisma.payment.update.mockReset().mockResolvedValue({});
  prisma.invoice.create.mockReset().mockResolvedValue({ id: 804, invoiceNum: 'WPK-7-test' });
  prisma.auditLog.create.mockReset().mockResolvedValue({});
  prisma.service.findMany.mockReset().mockResolvedValue([]);
  prisma.userRole.findMany.mockReset().mockResolvedValue([{
    role: { permissions: [{ module: 'wellness_my_packages', action: 'read' }] },
  }]);
  prisma.tenant.findUnique.mockReset().mockResolvedValue({ vertical: 'wellness' });
  prisma.tenantSetting.findUnique.mockReset().mockResolvedValue(null);
  razorpayOrderCreate.mockReset().mockResolvedValue({ id: 'order_assigned_301' });
  paymentGateway.getTenantRazorpayClient = vi.fn().mockResolvedValue({
    client: { orders: { create: razorpayOrderCreate } },
    keyId: 'razorpay-test-key',
  });
  paymentGateway.getTenantRazorpayCreds = vi.fn().mockResolvedValue({ keySecret: 'package-test-secret' });
  paymentGateway.parseRazorpayError = vi.fn((err) => ({ status: 502, code: 'GATEWAY_UNAVAILABLE', message: err.message }));
  paymentGateway.NOT_CONFIGURED_MESSAGE = 'Razorpay is not configured for this account.';
  selfBookingPatient.resolveSelfBookingPatient = vi.fn();
  patientContactLink.ensurePatientContact = vi.fn().mockResolvedValue({ id: 555 });
  permissionMiddleware.clearAllCache();
  tenantVisibility.clearTenantPageVisibilityCache(TENANT_ID);
});

describe('GET /api/wellness/packages for customers', () => {
  test('returns only current packages assigned to the linked patient, including private packages', async () => {
    prisma.patient.findFirst.mockResolvedValue({ id: 88 });
    prisma.treatmentPlan.findMany.mockResolvedValue([
      {
        id: 301,
        servicePackageId: 7,
        status: 'active',
        totalSessions: 4,
        completedSessions: 1,
        totalPrice: 1200,
        startedAt: new Date('2026-11-01T00:00:00.000Z'),
        nextDueAt: null,
      },
      {
        id: 302,
        servicePackageId: 8,
        status: 'paused',
        totalSessions: 6,
        completedSessions: 2,
        totalPrice: 1800,
        startedAt: new Date('2026-10-01T00:00:00.000Z'),
        nextDueAt: null,
      },
    ]);
    const availableRows = [
      packageRow(7, { isActive: false, isPublic: false }),
      packageRow(8, { isActive: true, isPublic: false }),
      packageRow(9, { isActive: true, isPublic: true }),
    ];
    prisma.servicePackage.findMany.mockImplementation(({ where }) => Promise.resolve(
      availableRows.filter((row) => where.tenantId === row.tenantId && where.id.in.includes(row.id)),
    ));
    prisma.payment.findMany.mockResolvedValue([{
      id: 501,
      status: 'SUCCESS',
      amount: 1200,
      currency: 'INR',
      gatewayId: 'pay_501',
      metadata: JSON.stringify({ kind: 'assigned_package_payment', treatmentPlanId: 301 }),
    }]);

    const res = await request(makeApp())
      .get('/api/wellness/packages')
      .set('Authorization', `Bearer ${customerToken()}`);

    expect(res.status).toBe(200);
    expect(res.body.packages.map((pkg) => pkg.id)).toEqual([7, 8]);
    expect(res.body.packages[0].ownedPlan).toMatchObject({ id: 301, status: 'active', totalPrice: 1200, paymentStatus: 'paid', paymentAmount: 1200 });
    expect(res.body.packages[1].ownedPlan).toMatchObject({ id: 302, status: 'paused', totalPrice: 1800, paymentStatus: 'unpaid', paymentAmount: 1800 });
    expect(prisma.patient.findFirst).toHaveBeenCalledWith({
      where: { tenantId: TENANT_ID, userId: USER_ID, deletedAt: null },
      select: { id: true },
    });
    expect(prisma.treatmentPlan.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({
        tenantId: TENANT_ID,
        patientId: 88,
        servicePackageId: { not: null },
        status: { in: ['active', 'paused'] },
      }),
    }));
    expect(prisma.servicePackage.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { tenantId: TENANT_ID, id: { in: [7, 8] } },
    }));
  });

  test('returns an empty list when the customer has no linked patient', async () => {
    prisma.patient.findFirst.mockResolvedValue(null);

    const res = await request(makeApp())
      .get('/api/wellness/packages')
      .set('Authorization', `Bearer ${customerToken()}`);

    expect(res.status).toBe(200);
    expect(res.body.packages).toEqual([]);
    expect(prisma.treatmentPlan.findMany).not.toHaveBeenCalled();
    expect(prisma.servicePackage.findMany).not.toHaveBeenCalled();
  });

  test('a staff user with My Packages permission can only load their own assigned packages', async () => {
    prisma.patient.findFirst.mockResolvedValue({ id: 88 });
    prisma.treatmentPlan.findMany.mockResolvedValue([{
      id: 301,
      servicePackageId: 7,
      status: 'active',
      totalSessions: 4,
      completedSessions: 1,
      startedAt: new Date('2026-11-01T00:00:00.000Z'),
      nextDueAt: null,
    }]);
    const assigned = packageRow(7, { isActive: false, isPublic: false });
    const unassigned = packageRow(9, { isActive: true, isPublic: true });
    prisma.servicePackage.findMany.mockImplementation(({ where }) => Promise.resolve(
      [assigned, unassigned].filter((row) => where.id.in.includes(row.id)),
    ));

    const res = await request(makeApp())
      .get('/api/wellness/packages?mine=true')
      .set('Authorization', `Bearer ${staffToken()}`);

    expect(res.status).toBe(200);
    expect(res.body.packages.map((pkg) => pkg.id)).toEqual([7]);
  });

  test('My Packages permission cannot read the staff package catalog', async () => {
    const res = await request(makeApp())
      .get('/api/wellness/packages')
      .set('Authorization', `Bearer ${staffToken()}`);

    expect(res.status).toBe(403);
    expect(res.body.code).toBe('WELLNESS_ROLE_FORBIDDEN');
    expect(prisma.servicePackage.findMany).not.toHaveBeenCalled();
  });

  test('Packages read permission can read the staff catalog', async () => {
    prisma.userRole.findMany.mockResolvedValue([{ role: { permissions: [
      { module: 'wellness_packages', action: 'read' },
    ] } }]);
    prisma.servicePackage.findMany.mockResolvedValue([
      packageRow(7, { isActive: false, isPublic: false }),
      packageRow(9, { isActive: true, isPublic: true }),
    ]);

    const res = await request(makeApp())
      .get('/api/wellness/packages')
      .set('Authorization', `Bearer ${staffToken()}`);

    expect(res.status).toBe(200);
    expect(res.body.packages.map((pkg) => pkg.id)).toEqual([7, 9]);
  });

  test('requires the My Packages read grant for customer package access', async () => {
    prisma.userRole.findMany.mockResolvedValue([{ role: { permissions: [] } }]);

    const res = await request(makeApp())
      .get('/api/wellness/packages')
      .set('Authorization', `Bearer ${customerToken()}`);

    expect(res.status).toBe(403);
    expect(res.body.code).toBe('WELLNESS_ROLE_FORBIDDEN');
    expect(prisma.patient.findFirst).not.toHaveBeenCalled();
  });

  test('starts payment for a staff account package only when its plan is assigned to that user', async () => {
    prisma.patient.findFirst.mockResolvedValue({ id: 88, contactId: 555, name: 'Demo User' });
    prisma.servicePackage.findFirst.mockResolvedValue(packageRow(7, { isActive: true, isPublic: false }));
    prisma.treatmentPlan.findFirst.mockResolvedValue({
      id: 301,
      name: 'Assigned Glow Package',
      totalSessions: 4,
      completedSessions: 0,
      totalPrice: 1380,
      nextDueAt: null,
    });

    const res = await request(makeApp())
      .post('/api/wellness/packages/7/buy')
      .set('Authorization', `Bearer ${staffToken()}`)
      .send({ assignedPlanId: 301 });

    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({
      orderId: 'order_assigned_301',
      paymentId: 401,
      amount: 138000,
      package: { id: 7, sessions: 4 },
    });
    expect(razorpayOrderCreate).toHaveBeenCalledWith(expect.objectContaining({
      amount: 138000,
      currency: 'INR',
      notes: expect.objectContaining({ kind: 'assigned_package_payment', treatmentPlanId: '301' }),
    }));
    const paymentData = prisma.payment.create.mock.calls[0][0].data;
    expect(JSON.parse(paymentData.metadata)).toMatchObject({
      kind: 'assigned_package_payment',
      userId: USER_ID,
      patientId: 88,
      packageId: 7,
      treatmentPlanId: 301,
    });
  });

  test('refuses payment for a plan that is not assigned to the caller', async () => {
    prisma.patient.findFirst.mockResolvedValue({ id: 88 });
    prisma.servicePackage.findFirst.mockResolvedValue(packageRow(7));
    prisma.treatmentPlan.findFirst.mockResolvedValue(null);

    const res = await request(makeApp())
      .post('/api/wellness/packages/7/buy')
      .set('Authorization', `Bearer ${staffToken()}`)
      .send({ assignedPlanId: 302 });

    expect(res.status).toBe(404);
    expect(res.body.code).toBe('PACKAGE_ASSIGNMENT_NOT_FOUND');
    expect(razorpayOrderCreate).not.toHaveBeenCalled();
  });

  test('confirms payment on the existing assigned plan without creating a duplicate plan', async () => {
    const meta = {
      kind: 'assigned_package_payment',
      userId: USER_ID,
      patientId: 88,
      packageId: 7,
      treatmentPlanId: 301,
      packageName: 'Assigned Glow Package',
    };
    const razorpayPaymentId = 'pay_assigned_301';
    const signature = createHmac('sha256', 'package-test-secret')
      .update(`order_assigned_301|${razorpayPaymentId}`)
      .digest('hex');
    prisma.payment.findFirst.mockResolvedValue({
      id: 401,
      tenantId: TENANT_ID,
      contactId: 555,
      amount: 1380,
      status: 'PENDING',
      gatewayId: 'order_assigned_301',
      metadata: JSON.stringify(meta),
    });
    prisma.patient.findFirst.mockResolvedValue({ id: 88 });
    prisma.treatmentPlan.findFirst.mockResolvedValue({
      id: 301,
      name: 'Assigned Glow Package',
      patientId: 88,
      servicePackageId: 7,
      status: 'active',
    });

    const res = await request(makeApp())
      .post('/api/wellness/packages/confirm-payment')
      .set('Authorization', `Bearer ${staffToken()}`)
      .send({
        paymentId: 401,
        assignedPlanId: 301,
        razorpay_order_id: 'order_assigned_301',
        razorpay_payment_id: razorpayPaymentId,
        razorpay_signature: signature,
      });

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ success: true, treatmentPlanId: 301, invoiceNum: 'WPK-7-test' });
    expect(prisma.invoice.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ status: 'PAID', amount: 1380, currency: 'INR' }),
    }));
    expect(prisma.payment.update).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: 401 },
      data: expect.objectContaining({ status: 'SUCCESS', invoiceId: 804, gatewayId: razorpayPaymentId }),
    }));
    expect(prisma.treatmentPlan.create).not.toHaveBeenCalled();
  });
});
