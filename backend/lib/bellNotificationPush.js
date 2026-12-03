const { AsyncLocalStorage } = require("node:async_hooks");
const pushService = require("../services/pushService");

// NotificationService already performs preference-aware push delivery itself.
// This context prevents the Prisma safety net from delivering that same row a
// second time while still covering every direct notification.create/createMany
// call used by routes, crons, and event handlers.
const automaticPushContext = new AsyncLocalStorage();

function withoutAutomaticBellPush(callback) {
  return automaticPushContext.run({ suppressed: true }, callback);
}

function automaticBellPushSuppressed() {
  return automaticPushContext.getStore()?.suppressed === true;
}

function browserPushEnabled(preferences, notification) {
  if (!preferences) return true;
  const channels = preferences.channels || {};
  const category = String(notification.type || "info");
  const categoryChannels = channels.byCategory?.[category];
  if (categoryChannels && categoryChannels.push !== undefined) {
    return categoryChannels.push !== false;
  }
  return channels.push !== false;
}

async function dispatchBellPush(notification, prismaClient) {
  if (!notification?.userId || !prismaClient) {
    return { sent: 0, failed: 0, skipped: true };
  }

  const preferences = await prismaClient.notificationPreference.findUnique({
    where: { userId: notification.userId },
  }).catch(() => null);

  if (!browserPushEnabled(preferences, notification)) {
    return { sent: 0, failed: 0, skipped: true };
  }

  const pushTag = notification.entityType && notification.entityId
    ? `crm-${String(notification.entityType).toLowerCase()}-${notification.entityId}`
    : notification.id
      ? `crm-notification-${notification.id}`
      : undefined;

  return pushService.sendToUser(notification.userId, {
    title: notification.title,
    body: notification.message,
    url: notification.link || "/notifications",
    ...(pushTag ? { tag: pushTag } : {}),
  }, prismaClient);
}

function enqueueBellPush(notifications, prismaClient) {
  const rows = (Array.isArray(notifications) ? notifications : [notifications])
    .filter((notification) => notification?.userId);
  if (!rows.length) return;

  const immediate = setImmediate(async () => {
    for (const notification of rows) {
      try {
        await dispatchBellPush(notification, prismaClient);
      } catch (error) {
        console.warn("[Bell-Push] Browser push delivery failed:", error && error.message);
      }
    }
  });
  if (typeof immediate.unref === "function") immediate.unref();
}

module.exports = {
  automaticBellPushSuppressed,
  browserPushEnabled,
  dispatchBellPush,
  enqueueBellPush,
  withoutAutomaticBellPush,
};
