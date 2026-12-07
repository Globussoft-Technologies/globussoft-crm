'use strict';

const prisma = require('./prisma');
const { destination } = require('./wellnessCampaignAudience');

const occasionFields = new Map([['birthday', 'dob'], ['anniversary', 'anniversary']]);
const batchSize = 250;

async function* eligibleOccasionPatients(tenantId, kind, search = '') {
  if (!Number.isSafeInteger(tenantId) || tenantId <= 0) throw new TypeError('A tenant ID is required.');
  const field = occasionFields.get(kind);
  if (!field) throw new TypeError('Unknown patient occasion.');
  const [optOuts, decisions] = await Promise.all([
    prisma.whatsAppOptOut.findMany({ where: { tenantId }, select: { contactPhone: true } }),
    prisma.consentRecord.findMany({
      where: { tenantId, type: 'marketing_whatsapp' },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      select: { contactId: true, granted: true },
    }),
  ]);
  const consent = new Map();
  for (const { contactId, granted } of decisions) {
    if (!consent.has(contactId)) consent.set(contactId, granted);
  }
  const blocked = new Set(optOuts.map(row => destination(row.contactPhone)));
  const deniedIds = [...consent].filter(([, granted]) => !granted).map(([id]) => id);
  // A revoked destination can be shared with a second patient record.
  for (let i = 0; i < deniedIds.length; i += batchSize) {
    const ids = { in: deniedIds.slice(i, i + batchSize) };
    const [contacts, patients] = await Promise.all([
      prisma.contact.findMany({ where: { tenantId, deletedAt: null, id: ids }, select: { phone: true, whatsappPhone: true } }),
      prisma.patient.findMany({ where: { tenantId, deletedAt: null, contactId: ids }, select: { phone: true } }),
    ]);
    for (const row of contacts) blocked.add(destination(row.whatsappPhone) || destination(row.phone));
    for (const row of patients) blocked.add(destination(row.phone));
  }

  let lastId = 0;
  while (true) {
    const batch = await prisma.patient.findMany({
      where: {
        tenantId, deletedAt: null, [field]: { not: null }, phone: { not: null },
        ...(search && { name: { contains: search.replace(/[\\%_]/g, '\\$&') } }),
        ...(lastId && { id: { gt: lastId } }),
      },
      select: { id: true, name: true, phone: true, contactId: true, [field]: true },
      orderBy: { id: 'asc' }, take: batchSize,
    });
    for (const row of batch) {
      const phone = destination(row.phone);
      if (phone && !blocked.has(phone) && consent.get(row.contactId) !== false) {
        yield { id: row.id, name: row.name, phone, contactId: row.contactId, date: row[field] };
      }
    }
    if (batch.length < batchSize) return;
    lastId = batch[batch.length - 1].id;
  }
}

module.exports = { eligibleOccasionPatients, occasionFields };
