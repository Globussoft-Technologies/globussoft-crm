import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import prisma from '../../lib/prisma.js';
import { loadSegmentFacts } from '../../lib/wellnessAudienceSegments.js';

const methods = [
  ['wallet', 'findMany'], ['walletTransaction', 'groupBy'], ['visit', 'groupBy'],
  ['treatmentPlan', 'findMany'], ['membership', 'groupBy'], ['invoice', 'findMany'], ['sale', 'findMany'],
];
const original = methods.map(([model, method]) => prisma[model][method]);
beforeEach(() => {
  methods.forEach(([model, method]) => { prisma[model][method] = vi.fn().mockResolvedValue([]); });
});
afterEach(() => {
  methods.forEach(([model, method], i) => { prisma[model][method] = original[i]; });
});

describe('wellness audience segment facts', () => {
  it('guards tenant scope and skips all unrelated lookups', async () => {
    await expect(loadSegmentFacts(undefined, { group: 'wallet' })).rejects.toThrow();
    expect(await loadSegmentFacts(8, { sort: 'name' })).toEqual(new Map());
    methods.forEach(([model, method]) => expect(prisma[model][method]).not.toHaveBeenCalled());
  });

  it('joins cashback credits to their patient wallets in bulk', async () => {
    prisma.wallet.findMany.mockResolvedValue([{ patientId: 3, id: 21, balance: 110 }]);
    prisma.walletTransaction.groupBy.mockResolvedValue([{ walletId: 21, _sum: { amount: 34 } }]);
    const rows = await loadSegmentFacts(8, { group: 'cashback', sort: 'wallet' });
    expect(rows.get(3)).toMatchObject({ cashbackEarned: 34, walletBalance: 110 });
    expect(prisma.wallet.findMany.mock.calls[0][0].where).toEqual({ tenantId: 8 });
    expect(prisma.walletTransaction.groupBy.mock.calls[0][0].where).toMatchObject({ tenantId: 8, type: 'CREDIT_CASHBACK' });
  });

  it('loads completed visit metrics separately from all-status history', async () => {
    const lastVisit = new Date('2026-04-12');
    prisma.visit.groupBy.mockImplementation(async ({ where }) => where.status === 'completed'
      ? [{ patientId: 4, _max: { visitDate: lastVisit }, _count: { _all: 2 } }]
      : [{ patientId: 3 }, { patientId: 4 }]);
    const rows = await loadSegmentFacts(8, { group: 'neverVisited', sort: 'visits' });
    expect(rows.get(3)).toEqual({ hasBookingOrVisit: true });
    expect(rows.get(4)).toMatchObject({ visitCount: 2, lastVisit, hasBookingOrVisit: true });
  });

  it('matches primary and assigned staff on completed visits', async () => {
    prisma.visit.groupBy.mockResolvedValue([{ patientId: 7 }]);
    const rows = await loadSegmentFacts(8, { group: 'staff', staff: '19' });
    expect(rows.get(7)).toEqual({ staffVisit: true });
    expect(prisma.visit.groupBy.mock.calls[0][0].where).toMatchObject({
      tenantId: 8, status: 'completed', OR: [{ doctorId: 19 }, { visitStaffAssignments: { some: { tenantId: 8, userId: 19 } } }],
    });
  });

  it('uses inclusive calendar dates for bookings, staff service and expiry filters', async () => {
    const dates = { from: '2099-12-01', to: '2099-12-31' };
    const range = { gte: new Date('2099-12-01'), lt: new Date('2100-01-01') };
    prisma.visit.groupBy.mockResolvedValue([{ patientId: 12 }]);
    const bookings = await loadSegmentFacts(8, { group: 'bookings', ...dates });
    expect(bookings.get(12)).toEqual({ recentBooking: true });
    expect(prisma.visit.groupBy.mock.calls[0][0].where).toMatchObject({ tenantId: 8, visitDate: range });
    await loadSegmentFacts(8, { group: 'staff', staff: '4', ...dates });
    expect(prisma.visit.groupBy.mock.calls[1][0].where.visitDate).toEqual(range);
    await loadSegmentFacts(8, { group: 'membership', ...dates });
    expect(prisma.membership.groupBy.mock.calls[0][0].where.endDate).toEqual(range);
    await loadSegmentFacts(8, { group: 'package', ...dates });
    expect(prisma.treatmentPlan.findMany.mock.calls[0][0].where.nextDueAt).toEqual(range);
  });

  it('checks active membership dates, package expiry and sessions remaining', async () => {
    prisma.membership.groupBy.mockResolvedValue([{ patientId: 1 }]);
    expect((await loadSegmentFacts(8, { group: 'membership' })).get(1)).toEqual({ activeMembership: true });
    expect(prisma.membership.groupBy.mock.calls[0][0].where).toMatchObject({
      tenantId: 8, status: 'active', startDate: { lte: expect.any(Date) }, endDate: { gte: expect.any(Date) },
    });
    prisma.treatmentPlan.findMany.mockResolvedValue([
      { patientId: 1, totalSessions: 2, completedSessions: 1 }, { patientId: 2, totalSessions: 2, completedSessions: 2 },
    ]);
    const packages = await loadSegmentFacts(8, { group: 'package' });
    expect(packages).toEqual(new Map([[1, { activePackage: true }]]));
    expect(prisma.treatmentPlan.findMany.mock.calls[0][0].where).toMatchObject({
      tenantId: 8, status: 'active', servicePackageId: { not: null }, OR: [{ nextDueAt: null }, { nextDueAt: { gte: expect.any(Date) } }],
    });
  });

  it('aggregates patient bills and handles legacy visit links and POS invoice mirrors', async () => {
    prisma.invoice.findMany.mockResolvedValue([
      { id: 12, invoiceNum: 'I-12', visit: { patientId: 4, tenantId: 8 }, amount: 80, issuedDate: new Date('2026-10-01') },
      { id: 13, invoiceNum: 'S-13', patientId: 4, amount: 20, issuedDate: new Date('2026-11-01') },
    ]);
    prisma.sale.findMany.mockResolvedValue([
      { id: 1, patientId: 4, total: 20, invoiceNumber: 'S-13', createdAt: new Date('2026-11-01') },
      { id: 2, patientId: 4, total: 50, invoiceNumber: 'S-51', createdAt: new Date('2026-12-01') },
    ]);
    const rows = await loadSegmentFacts(8, { sort: 'totalSales' });
    expect(rows.get(4)).toMatchObject({ totalSales: 150, averageBill: 50, lastBill: 50 });
    expect(prisma.invoice.findMany.mock.calls[0][0].where).toMatchObject({ tenantId: 8, status: { notIn: ['VOIDED', 'CREDIT_NOTE'] } });
  });
});
