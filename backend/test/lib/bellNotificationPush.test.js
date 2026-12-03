import { beforeEach, afterAll, describe, expect, test, vi } from 'vitest';
import { createRequire } from 'node:module';

const requireCJS = createRequire(import.meta.url);
const pushService = requireCJS('../../services/pushService');
const originalSendToUser = pushService.sendToUser;
const sendToUserMock = vi.fn();
pushService.sendToUser = sendToUserMock;

const {
  automaticBellPushSuppressed,
  browserPushEnabled,
  dispatchBellPush,
  withoutAutomaticBellPush,
} = requireCJS('../../lib/bellNotificationPush');

function makePrisma(preferences = null) {
  return {
    notificationPreference: {
      findUnique: vi.fn().mockResolvedValue(preferences),
    },
  };
}

const notification = {
  id: 91,
  userId: 7,
  title: 'Reminder',
  message: 'Please follow up',
  type: 'warning',
  link: '/travel/diagnostics/83',
  entityType: 'TravelDiagnostic',
  entityId: 83,
};

beforeEach(() => {
  sendToUserMock.mockReset().mockResolvedValue({ sent: 1, failed: 0 });
});

afterAll(() => {
  pushService.sendToUser = originalSendToUser;
});

describe('bellNotificationPush', () => {
  test('defaults browser push on when the user has no saved preference', async () => {
    const prisma = makePrisma(null);
    await dispatchBellPush(notification, prisma);

    expect(sendToUserMock).toHaveBeenCalledWith(7, {
      title: 'Reminder',
      body: 'Please follow up',
      url: '/travel/diagnostics/83',
      tag: 'crm-traveldiagnostic-83',
    }, prisma);
  });

  test('respects an explicit Browser Push opt-out', async () => {
    const prisma = makePrisma({ channels: { db: true, socket: true, push: false } });
    const result = await dispatchBellPush(notification, prisma);

    expect(result.skipped).toBe(true);
    expect(sendToUserMock).not.toHaveBeenCalled();
  });

  test('uses the per-category push preference when present', () => {
    expect(browserPushEnabled({
      channels: { push: true, byCategory: { warning: { push: false } } },
    }, notification)).toBe(false);
  });

  test('suppression context prevents duplicate delivery by notificationService', async () => {
    expect(automaticBellPushSuppressed()).toBe(false);
    await withoutAutomaticBellPush(async () => {
      expect(automaticBellPushSuppressed()).toBe(true);
      await Promise.resolve();
      expect(automaticBellPushSuppressed()).toBe(true);
    });
    expect(automaticBellPushSuppressed()).toBe(false);
  });
});
