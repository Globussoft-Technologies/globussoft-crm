// @ts-check
/**
 * Regression tests for wellness patient visit payloads.
 *
 * The patient detail route and the patient-visits subresource both need to
 * surface invoice payment state for completed visits, but this schema does
 * not expose a Prisma `Visit.invoice` include. These tests pin the safe
 * fallback: fetch visits normally, enrich them in memory, and return the
 * invoice state without mutating the database.
 */

import { describe, test, expect, beforeEach, vi } from 'vitest';
import prisma from '../../lib/prisma.js';

prisma.patient = prisma.patient || {};
prisma.patient.findFirst = vi.fn();
prisma.patient.findMany = vi.fn();
prisma.service = prisma.service || {};
prisma.service.findMany = vi.fn().mockResolvedValue([]);
prisma.visit = prisma.visit || {};
prisma.visit.findMany = vi.fn();
prisma.visit.count = vi.fn();
prisma.invoice = prisma.invoice || {};
prisma.invoice.findMany = vi.fn();
prisma.auditLog = { create: vi.fn().mockResolvedValue({ id: 1 }) };
prisma.tenant = prisma.tenant || {};
prisma.tenant.findUnique = vi.fn().mockResolvedValue({ vertical: 'wellness' });
prisma.contact = prisma.contact || {};
prisma.contact.findFirst = vi.fn();
prisma.referral = prisma.referral || {
  findMany: vi.fn(), count: vi.fn(), findFirst: vi.fn(), update: vi.fn(),
};
prisma.loyaltyConfig = prisma.loyaltyConfig || { findUnique: vi.fn() };
prisma.loyaltyTransaction = prisma.loyaltyTransaction || {
  findFirst: vi.fn(), aggregate: vi.fn(), findMany: vi.fn(), create: vi.fn(),
};
prisma.automationRule = prisma.automationRule || { findMany: vi.fn().mockResolvedValue([]) };

import express from 'express';
import request from 'supertest';
import { createRequire } from 'node:module';
const requireCJS = createRequire(import.meta.url);
const wellnessRouter = requireCJS('../../routes/wellness');

function makeApp() {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    req.user = { userId: 7, tenantId: 1, role: 'ADMIN', wellnessRole: 'admin', isOwner: true };
    next();
  });
  app.use('/api/wellness', wellnessRouter);
  return app;
}

beforeEach(() => {
  prisma.patient.findFirst.mockReset();
  prisma.patient.findMany.mockReset();
  prisma.service.findMany.mockReset().mockResolvedValue([]);
  prisma.visit.findMany.mockReset();
  prisma.visit.count.mockReset();
  prisma.contact.findFirst.mockReset();
  prisma.invoice.findMany.mockReset();
  prisma.auditLog.create.mockReset();
  prisma.auditLog.create.mockResolvedValue({ id: 1 });
  prisma.tenant.findUnique.mockResolvedValue({ vertical: 'wellness' });
  prisma.invoice.findMany.mockResolvedValue([]);
});

describe('GET /api/wellness/patients/:id', () => {
  test('enriches nested visits with invoice state', async () => {
    prisma.patient.findFirst.mockResolvedValue({
      id: 22,
      name: 'Riya Sharma',
      visits: [
        {
          id: 301,
          visitDate: new Date('2026-07-20T10:00:00Z'),
          status: 'completed',
          amountCharged: 300,
          paymentLinkUrl: 'https://rzp.io/l/visit-301',
          service: { id: 1, name: 'Hair Streak' },
          doctor: { id: 2, name: 'Dr. Anita Das', email: 'anita@example.com' },
        },
      ],
      prescriptions: [],
      consents: [],
      treatmentPlans: [],
    });
    prisma.invoice.findMany.mockResolvedValue([
      {
        id: 9001,
        visitId: 301,
        status: 'PAID',
        paidAt: new Date('2026-07-21T10:00:00Z'),
      },
    ]);

    const res = await request(makeApp()).get('/api/wellness/patients/22');

    expect(res.status).toBe(200);
    expect(res.body.visits[0]).toMatchObject({
      id: 301,
      invoice: {
        id: 9001,
        status: 'PAID',
      },
    });
    const patientQuery = prisma.patient.findFirst.mock.calls[0][0];
    expect(patientQuery.include.treatmentPlans).toMatchObject({
      orderBy: { startedAt: 'desc' },
      include: {
        service: true,
        servicePackage: {
          select: {
            id: true,
            name: true,
            description: true,
            serviceIds: true,
            serviceSessions: true,
            sessionMode: true,
            sessions: true,
            validityDays: true,
            price: true,
            currency: true,
            createdAt: true,
          },
        },
      },
    });
  });

  test('returns the catalog package snapshot and assignment timestamp for patient packages', async () => {
    const assignedAt = new Date('2026-11-01T10:30:00.000Z');
    prisma.service.findMany.mockResolvedValue([
      { id: 11, name: 'HydraFacial Elite', durationMin: 45, isActive: false },
      { id: 12, name: 'LED therapy', durationMin: 20, isActive: true },
    ]);
    prisma.patient.findFirst.mockResolvedValue({
      id: 22,
      visits: [],
      prescriptions: [],
      consents: [],
      treatmentPlans: [{
        id: 303,
        patientId: 22,
        servicePackageId: 17,
        name: 'Skin renewal course',
        status: 'active',
        totalSessions: 4,
        completedSessions: 1,
        startedAt: assignedAt,
        nextDueAt: new Date('2026-12-01T10:30:00.000Z'),
        totalPrice: 4500,
        service: { id: 11, name: 'HydraFacial Elite' },
        servicePackage: {
          id: 17,
          name: 'Skin renewal course',
          description: 'Four visit skin treatment course',
          serviceIds: '[11,12]',
          serviceSessions: '{"11":4,"12":2}',
          sessionMode: 'combined',
          sessions: 4,
          validityDays: 30,
          price: 4200,
          currency: 'INR',
          createdAt: new Date('2026-10-28T08:00:00.000Z'),
        },
      }],
    });

    const res = await request(makeApp()).get('/api/wellness/patients/22');

    expect(res.status).toBe(200);
    expect(res.body.treatmentPlans[0]).toMatchObject({
      id: 303,
      servicePackageId: 17,
      startedAt: assignedAt.toISOString(),
      servicePackage: {
        id: 17,
        name: 'Skin renewal course',
        serviceIds: '[11,12]',
        serviceSessions: '{"11":4,"12":2}',
        validityDays: 30,
        currency: 'INR',
        services: [
          { id: 11, name: 'HydraFacial Elite', durationMin: 45, isActive: false },
          { id: 12, name: 'LED therapy', durationMin: 20, isActive: true },
        ],
      },
    });
    expect(prisma.service.findMany).toHaveBeenCalledWith({
      where: { tenantId: 1, id: { in: [11, 12] } },
      select: { id: true, name: true, durationMin: true, isActive: true },
    });
  });
});

describe('GET /api/wellness/patients/:id/visits', () => {
  test('enriches the visit list with invoice state', async () => {
    prisma.patient.findFirst.mockResolvedValue({ id: 22 });
    prisma.visit.findMany.mockResolvedValue([
      {
        id: 401,
        visitDate: new Date('2026-07-20T10:00:00Z'),
        status: 'completed',
        amountCharged: 300,
        paymentLinkUrl: 'https://rzp.io/l/visit-401',
        service: { id: 1, name: 'Hair Streak' },
        doctor: { id: 2, name: 'Dr. Anita Das' },
      },
      {
        id: 402,
        visitDate: new Date('2026-07-19T10:00:00Z'),
        status: 'completed',
        amountCharged: 500,
        paymentLinkUrl: 'https://rzp.io/l/visit-402',
        service: { id: 3, name: 'Advanced Acne Facial' },
        doctor: { id: 4, name: 'Dr. Vikas Singh' },
      },
    ]);
    prisma.invoice.findMany.mockResolvedValue([
      {
        id: 9002,
        visitId: 401,
        status: 'PAID',
        paidAt: new Date('2026-07-21T10:00:00Z'),
      },
    ]);

    const res = await request(makeApp()).get('/api/wellness/patients/22/visits');

    expect(res.status).toBe(200);
    expect(prisma.visit.findMany).toHaveBeenCalledTimes(1);
    expect(prisma.invoice.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          visitId: { in: [401, 402] },
        }),
      }),
    );
    expect(res.body[0]).toMatchObject({
      id: 401,
      invoice: {
        id: 9002,
        status: 'PAID',
      },
    });
    expect(res.body[1]).not.toHaveProperty('invoice');
  });
});

describe('GET /api/wellness/visits — contact appointments', () => {
  test('returns upcoming visits for linked patients in paginated ascending order', async () => {
    prisma.contact.findFirst.mockResolvedValueOnce({ id: 51 });
    prisma.patient.findMany.mockResolvedValueOnce([{ id: 22 }, { id: 23 }]);
    prisma.visit.findMany.mockResolvedValueOnce([
      {
        id: 501,
        patientId: 23,
        visitDate: new Date('2027-01-03T10:00:00.000Z'),
        status: 'booked',
        service: { name: 'Consultation' },
        doctor: { name: 'Dr. Rao' },
      },
    ]);
    prisma.visit.count.mockResolvedValueOnce(21);

    const res = await request(makeApp()).get(
      '/api/wellness/visits?contactId=51&upcoming=true&page=2&limit=20&paginate=true&sortBy=asc',
    );

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      visits: [{ id: 501, patientId: 23, status: 'booked' }],
      pagination: { total: 21, page: 2, limit: 20, pages: 2, hasNext: false },
    });
    expect(prisma.contact.findFirst).toHaveBeenCalledWith({
      where: { id: 51, tenantId: 1 },
      select: { id: true },
    });
    expect(prisma.patient.findMany).toHaveBeenCalledWith({
      where: { tenantId: 1, contactId: 51, deletedAt: null },
      select: { id: true },
    });
    expect(prisma.visit.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({
        tenantId: 1,
        patientId: { in: [22, 23] },
        status: { notIn: ['cancelled', 'completed', 'no-show'] },
        visitDate: { gte: expect.any(Date) },
      }),
      take: 20,
      skip: 20,
      orderBy: [{ visitDate: 'asc' }, { id: 'asc' }],
    }));
    expect(prisma.visit.count).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({
        tenantId: 1,
        patientId: { in: [22, 23] },
        status: { notIn: ['cancelled', 'completed', 'no-show'] },
        visitDate: { gte: expect.any(Date) },
      }),
    }));
  });
});
