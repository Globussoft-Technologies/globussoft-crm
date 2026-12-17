import { describe, test, expect, beforeEach, vi } from 'vitest';
import { createRequire } from 'node:module';

const requireCJS = createRequire(import.meta.url);
const prisma = requireCJS('../../lib/prisma');

prisma.user = prisma.user || {};
prisma.user.findUnique = vi.fn();
prisma.user.findFirst = vi.fn();
prisma.subscription = prisma.subscription || {};
prisma.subscription.findFirst = vi.fn();
prisma.subscription.findMany = vi.fn();
prisma.subscription.updateMany = vi.fn();
prisma.subscription.update = vi.fn();
prisma.$transaction = vi.fn(async (callback) => callback(prisma));

const { resolveSubscriptionAccess } = requireCJS('../../lib/subscriptionAccess');

beforeEach(() => {
  prisma.user.findUnique.mockReset();
  prisma.user.findFirst.mockReset();
  prisma.subscription.findFirst.mockReset();
  prisma.subscription.findMany.mockReset().mockResolvedValue([]);
  prisma.subscription.updateMany.mockReset().mockResolvedValue({ count: 0 });
  prisma.subscription.update.mockReset();
  prisma.user.findFirst.mockResolvedValue(null);
});

describe('resolveSubscriptionAccess', () => {
  test('moves a paid queue forward when cancellation left a coverage gap', async () => {
    prisma.user.findUnique.mockResolvedValue({ id: 7 });
    const now = Date.now();
    const queued = [
      { id: 10, startDate: new Date(now + 365 * 86_400_000), endDate: new Date(now + 730 * 86_400_000) },
      { id: 11, startDate: new Date(now + 730 * 86_400_000), endDate: new Date(now + 1095 * 86_400_000) },
    ];
    prisma.subscription.findMany.mockResolvedValue(queued);
    prisma.subscription.findFirst.mockImplementation(({ where }) =>
      Promise.resolve(where.status?.in ? { id: 10, status: 'ACTIVE' } : null));
    prisma.subscription.update.mockResolvedValue({});

    const state = await resolveSubscriptionAccess({ userId: 7, tenantId: 1 });

    expect(state.subscriptionStatus).toBe('ACTIVE');
    const first = prisma.subscription.update.mock.calls[0][0].data;
    const second = prisma.subscription.update.mock.calls[1][0].data;
    expect(first.status).toBe('ACTIVE');
    expect(first.endDate.getTime() - first.startDate.getTime()).toBe(365 * 86_400_000);
    expect(second.status).toBe('SCHEDULED');
    expect(second.startDate).toEqual(first.endDate);
    expect(second.endDate.getTime() - second.startDate.getTime()).toBe(365 * 86_400_000);
  });

  test('returns ACTIVE when a current subscription covers the tenant even if the user row is stale', async () => {
    prisma.user.findUnique.mockResolvedValue({
      id: 7,
      subscriptionStatus: 'EXPIRED',
      trialEndsAt: new Date('2026-06-01T00:00:00Z'),
    });
    prisma.subscription.findFirst.mockResolvedValue({
      id: 42,
      status: 'ACTIVE',
      startDate: new Date('2026-07-01T00:00:00Z'),
      endDate: new Date('2026-08-01T00:00:00Z'),
    });

    const user = { userId: 7, tenantId: 1 };
    const state = await resolveSubscriptionAccess(user);

    expect(state.subscriptionStatus).toBe('ACTIVE');
    expect(state.hasActiveCoverage).toBe(true);
    expect(user.subscriptionStatus).toBe('ACTIVE');
    expect(prisma.subscription.findFirst).toHaveBeenCalledWith({
      where: {
        tenantId: 1,
        status: { in: ['ACTIVE', 'SCHEDULED'] },
        startDate: { lte: expect.any(Date) },
        endDate: { gt: expect.any(Date) },
      },
      orderBy: [
        { endDate: 'desc' },
        { startDate: 'desc' },
      ],
    });
  });

  test('returns TRIAL during the clinic admin trial before any purchase', async () => {
    prisma.user.findUnique.mockResolvedValue({
      id: 7,
      subscriptionStatus: 'TRIAL',
      trialEndsAt: new Date(Date.now() + 2 * 24 * 60 * 60 * 1000),
    });
    prisma.subscription.findFirst.mockResolvedValue(null);
    prisma.user.findFirst.mockResolvedValue({ trialEndsAt: new Date(Date.now() + 2 * 86_400_000) });

    const state = await resolveSubscriptionAccess({ userId: 7, tenantId: 1 });

    expect(state.subscriptionStatus).toBe('TRIAL');
    expect(state.hasActiveCoverage).toBe(false);
    expect(state.daysRemaining).toBeGreaterThan(0);
  });

  test('returns EXPIRED when the user row is ACTIVE but no current coverage exists', async () => {
    prisma.user.findUnique.mockResolvedValue({
      id: 7,
      subscriptionStatus: 'ACTIVE',
      trialEndsAt: null,
    });
    prisma.subscription.findFirst.mockResolvedValue(null);

    const state = await resolveSubscriptionAccess({ userId: 7, tenantId: 1 });

    expect(state.subscriptionStatus).toBe('EXPIRED');
    expect(state.hasActiveCoverage).toBe(false);
  });

  test('blocks a doctor with a personal trial after the clinic paid plan expires', async () => {
    prisma.user.findUnique.mockResolvedValue({
      id: 7,
      subscriptionStatus: 'TRIAL',
      trialEndsAt: new Date(Date.now() + 7 * 86_400_000),
    });
    prisma.subscription.findFirst.mockImplementation(({ where }) =>
      Promise.resolve(where.status ? null : { id: 42 }));

    const state = await resolveSubscriptionAccess({ userId: 7, tenantId: 1 });

    expect(state.subscriptionStatus).toBe('EXPIRED');
    expect(state.hasActiveCoverage).toBe(false);
    expect(prisma.user.findFirst).not.toHaveBeenCalled();
  });
});
