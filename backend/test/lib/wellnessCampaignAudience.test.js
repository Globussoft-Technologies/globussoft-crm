import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import prisma from '../../lib/prisma.js';
import audience from '../../lib/wellnessCampaignAudience.js';

const models = ['contact', 'patient', 'consentRecord', 'whatsAppOptOut', 'user', 'tag'];
const originalQueries = new Map(models.map(model => [model, prisma[model].findMany]));

describe('Wellness campaign audience', () => {
  beforeEach(() => {
    for (const model of models) prisma[model].findMany = vi.fn().mockResolvedValue([]);
  });
  afterEach(() => {
    for (const model of models) prisma[model].findMany = originalQueries.get(model);
  });

  it('merges customers and leads by destination and searches every matching identity', async () => {
    prisma.patient.findMany.mockResolvedValue([
      { name: 'Maya Shah', email: 'clinic@example.org', phone: '98765 43210' },
    ]);
    prisma.contact.findMany.mockResolvedValue([
      { id: 2, name: 'M Shah', email: 'lead@example.org', whatsappPhone: '+91 (98765) 43210', phone: '9988776655' },
      { id: 3, name: 'Bad number', phone: 'invalid9876543210' },
    ]);
    const rows = await audience.loadAudience(5);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ phone: '+919876543210', name: 'Maya Shah', sources: ['patient', 'contact'] });
    for (const query of ['M SHAH', 'LEAD@example', 'clinic@', '(98765) 43', '']) {
      expect(audience.searchAudience(rows, query)).toEqual(rows);
    }
    expect(audience.searchAudience(rows, 'Bob1')).toEqual([]);
    for (const model of ['patient', 'contact']) {
      expect(prisma[model].findMany.mock.calls[0][0].where).toMatchObject({ tenantId: 5, deletedAt: null });
    }
  });

  it('applies tenant opt-outs and latest explicit revocations across duplicate records', async () => {
    prisma.whatsAppOptOut.findMany.mockResolvedValue([{ contactPhone: '98765-43210' }]);
    prisma.consentRecord.findMany.mockResolvedValue([
      { contactId: 2, granted: false }, { contactId: 2, granted: true },
      { contactId: 3, granted: true }, { contactId: 3, granted: false },
    ]);
    prisma.contact.findMany.mockResolvedValue([
      { id: 1, name: 'Stopped', phone: '+91 9876543210' },
      { id: 2, name: 'Revoked', phone: '8765432109' },
      { id: 3, name: 'Rejoined', phone: '7654321098' },
    ]);
    prisma.patient.findMany.mockResolvedValue([
      { name: 'Shared number', phone: '8765432109' },
      { name: 'Linked record', contactId: 2, phone: '9991112222' },
    ]);
    expect((await audience.loadAudience(8)).map(row => row.name)).toEqual(['Rejoined']);
    expect(prisma.consentRecord.findMany.mock.calls[0][0]).toMatchObject({
      where: { tenantId: 8, type: 'marketing_whatsapp' }, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    });
    expect(prisma.whatsAppOptOut.findMany.mock.calls[0][0].where).toEqual({ tenantId: 8 });
  });

  it('rejects an absent tenant before querying', async () => {
    await expect(audience.loadAudience(undefined)).rejects.toThrow();
    expect(prisma.patient.findMany).not.toHaveBeenCalled();
  });

  it('combines profile filters before sorting, with recurring dates across New Year', async () => {
    prisma.patient.findMany.mockResolvedValue([
      { id: 1, name: 'Zoya', phone: '9876543210', gender: 'F', dob: new Date('1990-12-31'), tagsJson: '["Member"]' },
      { id: 2, name: 'Anita', phone: '9876543211', gender: 'Female', dob: new Date('1984-01-02'), tags: [{ tag: { name: 'Member' } }] },
      { id: 3, name: 'Uma', phone: '9876543212', gender: 'Female', dob: new Date('1990-01-03'), tagsJson: '["Member"]' },
      { id: 4, name: 'Leo', phone: '9876543213', gender: 'M', dob: new Date('1990-12-31'), tagsJson: 'broken' },
    ]);
    prisma.tag.findMany.mockResolvedValue([{ name: 'VIP' }]);
    prisma.user.findMany.mockResolvedValue([{ id: 17, name: 'Dr Roy' }]);
    const { rows, filterOptions } = await audience.queryAudience(5, {
      group: 'birthday', from: '2026-12-31', to: '2027-01-02', gender: 'female', tag: 'member', sort: 'name', direction: 'desc',
    });
    expect(rows.map(row => row.name)).toEqual(['Zoya', 'Anita']);
    expect(filterOptions).toEqual({ tags: ['Member', 'VIP'], staff: [{ id: 17, name: 'Dr Roy' }] });
    for (const model of ['user', 'tag']) expect(prisma[model].findMany.mock.calls[0][0].where.tenantId).toBe(5);
  });

  it('matches contact-only lifecycle dates and searches contact aliases for a linked patient', async () => {
    prisma.patient.findMany.mockResolvedValue([{ id: 4, name: 'Pam', gender: 'F', contactId: 6, phone: '9876543210' }]);
    prisma.contact.findMany.mockResolvedValue([
      { id: 6, name: 'P Smith', email: 'pam@example.org', phone: '9876543210', tagsJson: '["VIP"]' },
      { id: 7, name: 'Jo', phone: '9876543211', anniversary: new Date('2001-03-14') },
    ]);
    expect((await audience.queryAudience(1, { q: '@example', gender: 'female', tag: 'VIP' })).rows.map(row => row.name)).toEqual(['Pam']);
    expect((await audience.queryAudience(1, { group: 'anniversary', from: '2026-03-14', to: '2026-03-14' })).rows.map(row => row.name)).toEqual(['Jo']);
  });

  it('checks visit history across shared destinations and linked contacts before choosing inactive clients', async () => {
    prisma.patient.findMany.mockResolvedValue([
      { id: 1, name: 'Long ago', phone: '9876543210' },
      { id: 2, name: 'Recent', phone: null, contactId: 11 },
      { id: 3, name: 'Never', phone: '9876543212' },
    ]);
    prisma.contact.findMany.mockResolvedValue([
      { id: 10, name: 'Same phone', phone: '9876543210' },
      { id: 11, name: 'Linked visit', phone: '9876543211' },
      { id: 12, name: 'New lead', phone: '9876543213' },
    ]);
    const visit = prisma.visit.groupBy;
    prisma.visit.groupBy = vi.fn().mockResolvedValue([
      { patientId: 1, _count: { _all: 2 }, _max: { visitDate: new Date('2025-03-05') } },
      { patientId: 2, _count: { _all: 4 }, _max: { visitDate: new Date('2026-04-05') } },
    ]);
    try {
      const dates = { from: '2026-04-01', to: '2026-04-30' };
      expect((await audience.queryAudience(1, { ...dates, group: 'notVisited' })).rows.map(row => row.name)).toEqual(['Long ago']);
      expect((await audience.queryAudience(1, { group: 'neverVisited' })).rows.map(row => row.name)).toEqual(['Never', 'New lead']);
      expect((await audience.queryAudience(1, { ...dates, group: 'visited' })).rows.map(row => row.name)).toEqual(['Linked visit']);
    } finally {
      prisma.visit.groupBy = visit;
    }
  });

  it('sorts by numeric wallet balance across all matches and suppresses revoked destinations', async () => {
    prisma.patient.findMany.mockResolvedValue([
      { id: 1, name: 'Alpha', phone: '9876543210' }, { id: 2, name: 'Beta', phone: '9876543211' },
      { id: 3, name: 'Gamma', phone: '9876543212' },
    ]);
    prisma.whatsAppOptOut.findMany.mockResolvedValue([{ contactPhone: '9876543212' }]);
    const wallets = prisma.wallet.findMany;
    prisma.wallet.findMany = vi.fn().mockResolvedValue([
      { id: 1, patientId: 1, balance: 9 }, { id: 2, patientId: 2, balance: 21 }, { id: 3, patientId: 3, balance: 90 },
    ]);
    try {
      expect((await audience.queryAudience(3, { group: 'wallet', sort: 'wallet', direction: 'desc' })).rows.map(row => row.name)).toEqual(['Beta', 'Alpha']);
    } finally {
      prisma.wallet.findMany = wallets;
    }
  });

  it('uses upcoming birthdays and recent signups by default and keeps household demographics together', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-20T10:00:00Z'));
    try {
      prisma.patient.findMany.mockResolvedValue([
        { id: 1, name: 'Maya', gender: 'F', dob: new Date('1980-12-19'), createdAt: new Date('2022-01-01'), phone: '9876543210' },
        { id: 2, name: 'Paul', gender: 'M', dob: new Date('1977-01-18'), createdAt: new Date('2026-11-21'), phone: '9876543210' },
        { id: 3, name: 'Ada', gender: 'F', dob: new Date('1990-01-19'), createdAt: new Date('2026-11-20'), phone: '9876543211' },
      ]);
      expect((await audience.queryAudience(3, { group: 'birthday' })).rows.map(row => row.phone)).toEqual(['+919876543210']);
      expect((await audience.queryAudience(3, { group: 'birthday', gender: 'female' })).rows).toEqual([]);
      expect((await audience.queryAudience(3, { q: 'Paul', gender: 'female' })).rows).toEqual([]);
      expect((await audience.queryAudience(3, { group: 'new' })).rows.map(row => row.phone)).toEqual(['+919876543210']);
    } finally {
      vi.useRealTimers();
    }
  });
});
