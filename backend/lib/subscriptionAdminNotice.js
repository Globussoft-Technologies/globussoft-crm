const prisma = require('./prisma');
const { sendEmail } = require('./emailSender');
const { subscriptionEmailTemplate } = require('./subscriptionEmailTemplate');

// Delivery must not roll back an already completed billing change.
async function notifySubscriptionAdmins({ tenantId, subscriptionId, title, message, entityType = 'Subscription', emailEvent, subscription, accessUntil }) {
  try {
    const admins = await prisma.user.findMany({
      where: { tenantId, role: 'ADMIN' },
      select: { id: true, email: true, name: true },
    });
    if (!admins.length) return;
    try {
      await prisma.notification.createMany({
        data: admins.map((admin) => ({
          tenantId, userId: admin.id, title, message,
          type: 'system', priority: 'high', link: '/settings?section=subscription',
          entityType, entityId: subscriptionId,
        })),
      });
    } catch (error) {
      console.error('[subscriptionAdminNotice] notification failed:', error);
    }
    for (const admin of admins) {
      if (admin.email) {
        try {
          const html = emailEvent && subscription
            ? subscriptionEmailTemplate({ event: emailEvent, adminName: admin.name, subscription, accessUntil })
            : undefined;
          await sendEmail({ tenantId, to: admin.email, subject: title, text: message, useBackendProvider: true, ...(html ? { html } : {}) });
        } catch (error) {
          console.error('[subscriptionAdminNotice] email failed:', error);
        }
      }
    }
  } catch (error) {
    console.error('[subscriptionAdminNotice] admin lookup failed:', error);
  }
}

module.exports = { notifySubscriptionAdmins };
