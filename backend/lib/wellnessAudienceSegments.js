'use strict';

const prisma = require('./prisma');

const DAY = 86_400_000;

function dateWindow(from, to) {
  const range = {};
  if (from) range.gte = new Date(from + 'T00:00:00.000Z');
  if (to) range.lt = new Date(Date.parse(to + 'T00:00:00.000Z') + DAY);
  return range;
}

async function loadBillFacts(tenantId, factsFor) {
  // A POS checkout can also create an Invoice with the same invoice number.
  // The Sale has the patient even if that invoice only links to a CRM contact.
  const [sales, invoices] = await Promise.all([
    prisma.sale.findMany({
      where: { tenantId, patientId: { not: null }, status: 'COMPLETED' },
      select: { patientId: true, invoiceNumber: true, total: true, createdAt: true, id: true },
    }),
    prisma.invoice.findMany({
      where: {
        tenantId, status: { notIn: ['VOIDED', 'CREDIT_NOTE'] },
        OR: [{ patientId: { not: null } }, { visit: { tenantId } }],
      },
      select: { patientId: true, invoiceNum: true, amount: true, issuedDate: true, id: true,
        visit: { select: { tenantId: true, patientId: true } } },
    }),
  ]);
  const saleNumbers = new Set(sales.map(sale => sale.invoiceNumber));
  const bills = new Map();
  function record(patientId, amount, issuedAt, id) {
    if (!patientId) return;
    const bill = bills.get(patientId) || { sum: 0, count: 0, time: -Infinity, id: 0 };
    bill.sum += amount;
    bill.count++;
    const time = issuedAt.getTime();
    if (time > bill.time || (time === bill.time && id >= bill.id)) {
      bill.last = amount;
      bill.time = time;
      bill.id = id;
    }
    bills.set(patientId, bill);
  }
  for (const sale of sales) record(sale.patientId, sale.total, sale.createdAt, sale.id);
  for (const invoice of invoices) {
    if (saleNumbers.has(invoice.invoiceNum)) continue;
    const patientId = invoice.patientId || (invoice.visit?.tenantId === tenantId && invoice.visit.patientId);
    record(patientId, invoice.amount, invoice.issuedDate, invoice.id);
  }
  for (const [patientId, bill] of bills) {
    Object.assign(factsFor(patientId), { totalSales: bill.sum, lastBill: bill.last, averageBill: bill.sum / bill.count });
  }
}

async function loadSegmentFacts(tenantId, filters = {}) {
  if (!Number.isSafeInteger(tenantId) || tenantId < 1) throw new TypeError('A tenant ID is required');
  const facts = new Map();
  function factsFor(patientId) {
    if (!facts.has(patientId)) facts.set(patientId, {});
    return facts.get(patientId);
  }
  const { group, sort, from, to } = filters;
  const range = dateWindow(from, to);
  const now = new Date();
  const needsCashback = group === 'cashback' || sort === 'cashback';
  if (needsCashback || group === 'wallet' || sort === 'wallet') {
    const [wallets, credits] = await Promise.all([
      prisma.wallet.findMany({ where: { tenantId }, select: { id: true, patientId: true, balance: true } }),
      needsCashback ? prisma.walletTransaction.groupBy({
        by: ['walletId'], where: { tenantId, type: 'CREDIT_CASHBACK' }, _sum: { amount: true },
      }) : [],
    ]);
    const earnings = new Map(credits.map(row => [row.walletId, row._sum.amount]));
    for (const wallet of wallets) {
      const customer = factsFor(wallet.patientId);
      customer.walletBalance = wallet.balance;
      if (needsCashback) customer.cashbackEarned = earnings.get(wallet.id) || 0;
    }
  }

  if (group === 'membership') {
    const endDate = { ...range, gte: range.gte > now ? range.gte : now };
    const members = await prisma.membership.groupBy({
      by: ['patientId'], where: { tenantId, status: 'active', startDate: { lte: now }, endDate },
    });
    for (const row of members) factsFor(row.patientId).activeMembership = true;
  }
  if (group === 'package') {
    const expiry = from || to
      ? { nextDueAt: { ...range, gte: range.gte > now ? range.gte : now } }
      : { OR: [{ nextDueAt: null }, { nextDueAt: { gte: now } }] };
    const plans = await prisma.treatmentPlan.findMany({
      where: { tenantId, status: 'active', servicePackageId: { not: null }, ...expiry },
      select: { patientId: true, completedSessions: true, totalSessions: true },
    });
    for (const plan of plans) {
      if (plan.completedSessions < plan.totalSessions) factsFor(plan.patientId).activePackage = true;
    }
  }
  if (['visited', 'notVisited'].includes(group) || ['visits', 'lastVisit'].includes(sort)) {
    const visits = await prisma.visit.groupBy({
      by: ['patientId'], where: { tenantId, status: 'completed' }, _count: { _all: true }, _max: { visitDate: true },
    });
    for (const row of visits) {
      Object.assign(factsFor(row.patientId), { lastVisit: row._max.visitDate, visitCount: row._count._all });
    }
  }
  if (group === 'neverVisited') {
    const history = await prisma.visit.groupBy({ by: ['patientId'], where: { tenantId } });
    for (const row of history) factsFor(row.patientId).hasBookingOrVisit = true;
  }
  if (group === 'bookings') {
    const today = now.toISOString().slice(0, 10);
    const start = new Date(Date.parse(today) - 29 * DAY).toISOString().slice(0, 10);
    const visitDate = from || to ? range : dateWindow(start, today);
    const bookings = await prisma.visit.groupBy({
      by: ['patientId'], where: { tenantId, visitDate, status: { not: 'cancelled' } },
    });
    for (const row of bookings) factsFor(row.patientId).recentBooking = true;
  }
  if (group === 'staff' && Number.isSafeInteger(Number(filters.staff)) && Number(filters.staff) > 0) {
    const userId = Number(filters.staff);
    const visits = await prisma.visit.groupBy({
      by: ['patientId'],
      where: {
        tenantId, status: 'completed', ...(from || to ? { visitDate: range } : {}),
        OR: [{ doctorId: userId }, { visitStaffAssignments: { some: { tenantId, userId } } }],
      },
    });
    for (const row of visits) factsFor(row.patientId).staffVisit = true;
  }
  if (['totalSales', 'lastBill', 'averageBill'].includes(sort)) await loadBillFacts(tenantId, factsFor);
  return facts;
}

module.exports = { loadSegmentFacts };
