const prisma = require('./prisma');
const eventBus = require('./eventBus');

// A signed callback and a gateway webhook can arrive in either order.
async function settleWellnessVisit(invoice) {
  if (!invoice?.visitId || !invoice.tenantId) return;
  const { count } = await prisma.visit.updateMany({
    where: { id: invoice.visitId, tenantId: invoice.tenantId, paymentStatus: { not: 'paid' } },
    data: { paymentStatus: 'paid' },
  });
  if (count) {
    await eventBus.emitEvent('visit.paid', { visitId: invoice.visitId, paymentStatus: 'paid' }, invoice.tenantId);
  }
}

module.exports = { settleWellnessVisit };
