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
      where: { tenantId: 8, role: 'ADMIN' }, select: { id: true, email: true, name: true },
    });
    expect(prisma.notification.createMany).toHaveBeenCalledWith({ data: [
      expect.objectContaining({ tenantId: 8, userId: 4, entityId: 31, link: '/settings?section=subscription' }),
      expect.objectContaining({ tenantId: 8, userId: 5, entityId: 31, link: '/settings?section=subscription' }),
    ] });
    expect(sendEmail).toHaveBeenCalledTimes(2);
    expect(sendEmail).toHaveBeenCalledWith({ tenantId: 8, to: 'admin@example.com', subject: 'Plan purchased', text: 'Enterprise is active.', useBackendProvider: true });
  });

  test('email delivery still runs if saving the bell notification fails', async () => {
    prisma.notification.createMany.mockRejectedValue(new Error('DB unavailable'));
    vi.spyOn(console, 'error').mockImplementation(() => {});
    await expect(notifySubscriptionAdmins({ tenantId: 8, subscriptionId: 31, title: 'Cancelled', message: 'Cancelled.' })).resolves.toBeUndefined();
    expect(sendEmail).toHaveBeenCalledTimes(2);
    expect(sendEmail).toHaveBeenCalledWith(expect.objectContaining({ subject: 'Cancelled', useBackendProvider: true }));
    vi.restoreAllMocks();
  });

  test('renders the purchase email with subscription details for each admin', async () => {
    prisma.user.findMany.mockResolvedValue([{ id: 4, email: 'admin@example.com', name: 'Smiles Davis' }]);
    await notifySubscriptionAdmins({
      tenantId: 8, subscriptionId: 31, title: 'CRM subscription purchased', message: 'Plan active.',
      emailEvent: 'purchased', subscription: { planName: 'Starter', amount: 29, currency: 'USD', billingIntervalDays: 30, status: 'ACTIVE', endDate: '2027-01-10T00:00:00Z' },
    });
    expect(sendEmail).toHaveBeenCalledWith(expect.objectContaining({
      to: 'admin@example.com', text: 'Plan active.',
      html: expect.stringContaining('Subscription Successful!'),
    }));
    const html = sendEmail.mock.calls[0][0].html;
    expect(html).toContain('Hi Smiles Davis');
    expect(html).toContain('Starter');
    expect(html).toContain('$29.00');
    expect(sendEmail.mock.calls[0][0]).not.toHaveProperty('attachments');
  });
});
