import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import prisma from '../../lib/prisma.js';
import { eligibleOccasionPatients } from '../../lib/wellnessOccasionPatients.js';

const models = ['patient', 'contact', 'whatsAppOptOut', 'consentRecord'];
const originals = new Map(models.map(model => [model, prisma[model].findMany]));
beforeEach(() => {
  for (const model of models) prisma[model].findMany = vi.fn();
});
afterEach(() => {
  for (const model of models) prisma[model].findMany = originals.get(model);
});

it.each([['birthday', 'dob'], ['anniversary', 'anniversary']])('lists eligible %s patients across batches', async (kind, field) => {
  const date = new Date('1990-07-10');
  const row = (id, phone, contactId = null) => ({ id, phone, contactId, name: 'Patient ' + id, [field]: date });
  const findPatients = prisma.patient.findMany.mockImplementation(async ({ where, take }) => {
    if (where.contactId) return [{ phone: '7987654321' }];
    if (where.id) return [row(999, '9876543210', 20)];
    return [
      row(1, 'bad9876543210'), row(2, '8765432109'), row(3, '7987654321'), row(4, '6987654321'),
      ...Array.from({ length: take - 4 }, (_, i) => row(i + 5, null)),
    ];
  });
  prisma.whatsAppOptOut.findMany.mockResolvedValue([{ contactPhone: '+91 87654 32109' }]);
  prisma.contact.findMany.mockResolvedValue([{ phone: '6987654321' }]);
  const decisions = prisma.consentRecord.findMany.mockResolvedValue([
    { contactId: 10, granted: false }, { contactId: 20, granted: true }, { contactId: 20, granted: false },
  ]);
  const patients = [];
  for await (const patient of eligibleOccasionPatients(42, kind)) patients.push(patient);
  expect(patients).toEqual([{ id: 999, name: 'Patient 999', date, phone: '+919876543210', contactId: 20 }]);
  expect(findPatients).toHaveBeenCalledWith(expect.objectContaining({
    where: expect.objectContaining({ tenantId: 42, deletedAt: null, [field]: { not: null } }),
    orderBy: { id: 'asc' },
  }));
  expect(decisions).toHaveBeenCalledWith(expect.objectContaining({
    where: { tenantId: 42, type: 'marketing_whatsapp' }, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
  }));
  for await (const patient of eligibleOccasionPatients(42, kind, 'Patient 999')) expect(patient.id).toBe(999);
  expect(findPatients).toHaveBeenLastCalledWith(expect.objectContaining({
    where: expect.objectContaining({ tenantId: 42, name: { contains: 'Patient 999' }, [field]: { not: null } }),
  }));
});
