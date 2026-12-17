import { beforeEach, describe, expect, test, vi } from 'vitest';
import { createRequire } from 'node:module';
import prisma from '../../lib/prisma.js';

const requireCJS = createRequire(import.meta.url);
const sendEmail = vi.fn();
const emailPath = requireCJS.resolve('../../lib/emailSender');
require('node:module')._cache[emailPath] = {
  id: emailPath, filename: emailPath, loaded: true,
  exports: { sendEmail }, children: [], paths: [],
};
const { notifySubscriptionAdmins } = requireCJS('../../lib/subscriptionAdminNotice');

beforeEach(() => {
  prisma.user = { findMany: vi.fn().mockResolvedValue([
    { id: 4, email: 'admin@example.com' },
    { id: 5, email: 'second@example.com' },
  ]) };
  prisma.notification = { createMany: vi.fn().mockResolvedValue({ count: 2 }) };
  sendEmail.mockReset().mockResolvedValue({ sent: true });
});

describe('CRM subscription admin delivery', () => {
  test('sends a tenant-scoped notification and email to every organization admin', async () => {
    await notifySubscriptionAdmins({ tenantId: 8, subscriptionId: 31, title: 'Plan purchased', message: 'Enterprise is active.' });

    expect(prisma.user.findMany).toHaveBeenCalledWith({
      where: { tenantId: 8, role: 'ADMIN' }, select: { id: true, email: true },
    });
    expect(prisma.notification.createMany).toHaveBeenCalledWith({ data: [
      expect.objectContaining({ tenantId: 8, userId: 4, entityId: 31, link: '/settings' }),
      expect.objectContaining({ tenantId: 8, userId: 5, entityId: 31, link: '/settings' }),
    ] });
    expect(sendEmail).toHaveBeenCalledTimes(2);
    expect(sendEmail).toHaveBeenCalledWith({ tenantId: 8, to: 'admin@example.com', subject: 'Plan purchased', text: 'Enterprise is active.' });
  });

  test('email delivery still runs if saving the bell notification fails', async () => {
    prisma.notification.createMany.mockRejectedValue(new Error('DB unavailable'));
    vi.spyOn(console, 'error').mockImplementation(() => {});
    await expect(notifySubscriptionAdmins({ tenantId: 8, subscriptionId: 31, title: 'Cancelled', message: 'Cancelled.' })).resolves.toBeUndefined();
    expect(sendEmail).toHaveBeenCalledTimes(2);
    vi.restoreAllMocks();
  });
});
