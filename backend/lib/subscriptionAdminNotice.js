const prisma = require('./prisma');
const { sendEmail } = require('./emailSender');

// Delivery must not roll back an already completed billing change.
async function notifySubscriptionAdmins({ tenantId, subscriptionId, title, message, entityType = 'Subscription' }) {
  try {
    const admins = await prisma.user.findMany({
      where: { tenantId, role: 'ADMIN' },
      select: { id: true, email: true },
    });
    if (!admins.length) return;
    try {
      await prisma.notification.createMany({
        data: admins.map((admin) => ({
          tenantId, userId: admin.id, title, message,
          type: 'system', priority: 'high', link: '/settings',
          entityType, entityId: subscriptionId,
        })),
      });
    } catch (error) {
      console.error('[subscriptionAdminNotice] notification failed:', error);
    }
    for (const admin of admins) {
      if (admin.email) {
        try {
          await sendEmail({ tenantId, to: admin.email, subject: title, text: message });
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
