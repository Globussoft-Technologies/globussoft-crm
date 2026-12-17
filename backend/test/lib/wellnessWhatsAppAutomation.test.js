import { describe, it, expect, vi } from 'vitest';
import prisma from '../../lib/prisma.js';
import automationModule from '../../lib/wellnessWhatsAppAutomation.js';

const {
  CONFIG_KEY,
  cloneDefaultConfig,
  dateWindowForDaysAgo,
  daysUntil,
  findOwnerPhoneConflict,
  renderTemplateBody,
  templateParameters,
  validateAndNormalizeConfig,
} = automationModule;


describe('Wellness WhatsApp automation settings', () => {
  it('starts with disabled tenant automations, including both annual occasions', () => {
    const defaults = cloneDefaultConfig();
    expect(CONFIG_KEY).toBe('wellness.whatsapp.automations');
    expect(defaults.birthday).toEqual({ enabled: false, timing: 'on', days: 0, templateId: null });
    expect(defaults.anniversary).toEqual(defaults.birthday);
    expect(defaults.bookingReminder.daysBeforeBooking).toBe(1);
    expect(Object.values(defaults).every((automation) => (
      automation.customer ? !automation.customer.enabled && !automation.owner.enabled : !automation.enabled
    ))).toBe(true);
  });

  it('preserves annual settings on partial updates and requires valid timing, offset and template', () => {
    const birthday = { enabled: true, timing: 'before', days: 2, templateId: 12 };
    const result = validateAndNormalizeConfig({ birthday });
    expect(result.errors).toEqual([]);
    expect(validateAndNormalizeConfig({}, result.config).config.birthday).toEqual(birthday);
    expect(validateAndNormalizeConfig({ birthday: { timing: 'on' } }, result.config).config.birthday.days).toBe(0);
    const invalid = validateAndNormalizeConfig({ birthday: { timing: 'after', days: 0, enabled: true }, anniversary: { timing: 'never' } });
    expect(invalid.errors.map(error => error.field)).toEqual(expect.arrayContaining(['birthday.days', 'birthday.templateId', 'anniversary.timing']));
  });

  it('requires an approved template choice before enabling a reminder', () => {
    expect(validateAndNormalizeConfig({ bookingReminder: { enabled: true } }).errors)
      .toContainEqual(expect.objectContaining({ field: 'bookingReminder.templateId' }));
    const result = validateAndNormalizeConfig({
      serviceReminder: { enabled: true, daysAfterService: 14 },
    });
    expect(result.config.serviceReminder).toMatchObject({ enabled: true, daysAfterService: 14 });
    expect(result.errors).toContainEqual(expect.objectContaining({
      field: 'serviceReminder.templateId', code: 'TEMPLATE_REQUIRED',
    }));
  });

  it('rejects invalid delay and requires an owner number when owner messages are enabled', () => {
    const result = validateAndNormalizeConfig({
      productReminder: { enabled: false, daysAfterPurchase: 0 },
      bookingConfirmation: { owner: { enabled: true, templateId: 4 } },
      cancellation: { owner: { enabled: true, templateId: 5 } },
    });
    expect(result.errors).toEqual(expect.arrayContaining([
      expect.objectContaining({ field: 'productReminder.daysAfterPurchase', code: 'INVALID_REMINDER_DAYS' }),
      expect.objectContaining({ field: 'bookingConfirmation.owner.recipientPhone', code: 'OWNER_PHONE_REQUIRED' }),
      expect.objectContaining({ field: 'cancellation.owner.recipientPhone', code: 'OWNER_PHONE_REQUIRED' }),
    ]));
  });

  it('normalizes legacy cancellation settings into patient settings and supports separate owner settings', () => {
    const legacy = validateAndNormalizeConfig({
      cancellation: { enabled: true, templateId: 18 },
    });
    expect(legacy.config.cancellation).toMatchObject({
      customer: { enabled: true, templateId: 18 },
      owner: { enabled: false, recipientPhone: '', templateId: null },
    });
    expect(legacy.errors).toEqual([]);

    const withOwner = validateAndNormalizeConfig({
      cancellation: {
        customer: { enabled: true, templateId: 18 },
        owner: { enabled: true, recipientPhone: '+91 91234 56789', templateId: 19 },
      },
    });
    expect(withOwner.errors).toEqual([]);
    expect(findOwnerPhoneConflict(withOwner.config, '+91 91234 56789')).toMatchObject({
      field: 'cancellation.owner.recipientPhone',
      code: 'OWNER_PHONE_IS_BUSINESS_NUMBER',
    });
  });

  it('requires the clinic owner recipient to differ from the WhatsApp Business number', () => {
    const config = cloneDefaultConfig();
    config.bookingConfirmation.owner = { enabled: true, recipientPhone: '9876543210', templateId: 1 };
    expect(findOwnerPhoneConflict(config, '+91 98765 43210')).toMatchObject({
      field: 'bookingConfirmation.owner.recipientPhone',
      code: 'OWNER_PHONE_IS_BUSINESS_NUMBER',
    });
    config.bookingConfirmation.owner.recipientPhone = '+91 91234 56789';
    expect(findOwnerPhoneConflict(config, '+91 98765 43210')).toBeNull();
  });

  it('expands Meta template parameters using variable mappings and safe fallback values', () => {
    const template = {
      body: 'Hello {{1}}, your {{2}} is on {{3}}.',
      variableMapping: JSON.stringify({ 1: 'patient.name', 2: 'service.name' }),
    };
    const parameters = templateParameters(template, {
      patient: { name: 'Asha' },
      service: { name: 'Skin care' },
      appointment: { date: '12/10/2026' },
    });
    expect(parameters).toEqual([
      { type: 'text', text: 'Asha' },
      { type: 'text', text: 'Skin care' },
      { type: 'text', text: '12/10/2026' },
    ]);
    expect(renderTemplateBody(template.body, parameters)).toBe('Hello Asha, your Skin care is on 12/10/2026.');
  });

  it('uses organization-local midnight boundaries across daylight saving changes', () => {
    const now = new Date('2026-03-09T03:30:00.000Z'); // 23:30 on March 8 in New York
    expect(dateWindowForDaysAgo(now, 0, 'America/New_York')).toEqual({
      gte: new Date('2026-03-08T05:00:00.000Z'),
      lt: new Date('2026-03-09T04:00:00.000Z'),
    });
    expect(daysUntil(new Date('2026-03-09T04:00:00.000Z'), now, 'America/New_York')).toBe(1);
    expect(dateWindowForDaysAgo(new Date('2026-11-30T18:15:00.000Z'), 3, 'Asia/Kolkata')).toEqual({
      gte: new Date('2026-11-26T18:30:00.000Z'),
      lt: new Date('2026-11-27T18:30:00.000Z'),
    });
  });

  it('routes cancellations only to the opposite party', () => {
    expect(automationModule.cancellationRecipient('clinic')).toBe('customer');
    expect(automationModule.cancellationRecipient('patient')).toBe('owner');
    expect(automationModule.cancellationRecipient(undefined)).toBeNull();
  });
});

describe.each(['serviceReminder', 'productReminder', 'packageExpiry', 'membershipExpiry'])('%s named reminders', key => {
  const all = { id: 'all', name: 'Everyone', templateId: 31, days: 7, enabled: true, itemIds: null };
  const scoped = { ...all, id: 'selected', name: 'Selected items', itemIds: [12], templateId: 32 };
  it('round trips multiple rules and prefers matching scoped reminders for the same day', () => {
    const result = validateAndNormalizeConfig({ [key]: { rules: [all, scoped] } });
    expect(result.errors).toEqual([]);
    expect(validateAndNormalizeConfig({}, JSON.stringify(result.config)).config[key].rules).toEqual([all, scoped]);
    expect(automationModule.matchingReminders([all, scoped], [12])).toEqual([scoped]);
    expect(automationModule.matchingReminders([all, scoped], [13])).toEqual([all]);
  });
  it('rejects ambiguous IDs, empty selection and enabling without a template', () => {
    expect(validateAndNormalizeConfig({ [key]: { rules: [all, { ...all, templateId: null, itemIds: [] }] } }).errors.map(e => e.code))
      .toEqual(expect.arrayContaining(['INVALID_REMINDER', 'TEMPLATE_REQUIRED']));
  });
});

it.each([
  ['birthday', 'before', 2, '2029-12-31T03:30:00.000Z', '2000-01-02', 2030, 'Asia/Kolkata'],
  ['anniversary', 'after', 2, '2030-01-02T09:00:00.000Z', '2015-12-31', 2029, 'UTC'],
  ['birthday', 'on', 0, '2029-02-28T09:00:00.000Z', '2000-02-29', 2029, 'UTC'],
  ['birthday', 'on', 0, '2028-02-28T09:00:00.000Z', '2000-02-29', null, 'UTC'],
])('schedules %s %s by organization date and identifies the occasion year (%s days, %s, %s)', async (kind, timing, days, now, date, occurrenceYear, timezone) => {
  const originals = { tenant: prisma.tenant, tenantSetting: prisma.tenantSetting, patient: prisma.patient, whatsAppOptOut: prisma.whatsAppOptOut, consentRecord: prisma.consentRecord };
  const patient = { id: 8, name: 'Asha', phone: '+919876543210', dob: new Date(date), anniversary: new Date(date) };
  Object.assign(prisma, {
    tenant: { findUnique: vi.fn().mockResolvedValue({ id: 9, vertical: 'wellness' }) },
    tenantSetting: { findUnique: vi.fn().mockImplementation(({ where }) => Promise.resolve(
      where.tenantId_key.key === 'wellness.organization.timezone'
        ? { value: timezone }
        : { value: { [kind]: { enabled: true, timing, days, templateId: 45 } } },
    )) },
    patient: { findMany: vi.fn().mockResolvedValueOnce([patient]).mockResolvedValue([]) },
    whatsAppOptOut: { findMany: vi.fn().mockResolvedValue([]) },
    consentRecord: { findMany: vi.fn().mockResolvedValue([]) },
  });
  try {
    const enqueue = vi.spyOn(automationModule, 'enqueueTemplateMessage').mockResolvedValue({ queued: true });
    const result = await automationModule.runScheduledReminders(9, new Date(now));
    expect(result.sent).toBe(occurrenceYear ? 1 : 0);
    if (occurrenceYear) {
      expect(enqueue).toHaveBeenCalledWith(expect.objectContaining({
        templateId: 45, tenantId: 9, dedupeKey: kind + ':patient:8:' + occurrenceYear,
      }));
    }
  } finally { vi.restoreAllMocks(); Object.assign(prisma, originals); }
});

it.each([['birthday:patient:8:2030', true], ['booking-completed:visit:8:customer', false]])('queues %s only once across overlapping events', async (dedupeKey, annualOccasion) => {
  const claim = vi.fn().mockResolvedValueOnce({ count: 1 }).mockResolvedValueOnce({ count: 1 }).mockResolvedValue({ count: 0 });
  const create = vi.fn().mockResolvedValue({ id: 17 });
  const createJob = vi.fn().mockResolvedValue({ id: 61, status: 'PENDING' });
  const tx = {
    idempotencyRecord: { createMany: claim }, whatsAppMessage: { create },
    whatsAppThread: { upsert: vi.fn().mockResolvedValue({ id: 12 }) }, waOutboundJob: { create: createJob },
  };
  const mocks = {
    whatsAppConfig: { findFirst: vi.fn().mockResolvedValue({ phoneNumberId: 'from' }) },
    whatsAppTemplate: { findFirst: vi.fn().mockResolvedValue({ id: 3, body: 'Happy birthday!' }) },
    whatsAppOptOut: { findUnique: vi.fn().mockResolvedValue(null) },
    whatsAppMessage: { findFirst: vi.fn().mockResolvedValue(null) },
    $transaction: fn => fn(tx),
  };
  const originals = Object.fromEntries(Object.keys(mocks).map(key => [key, prisma[key]]));
  Object.assign(prisma, mocks);
  try {
    const message = {
      tenantId: 9, patient: { id: 8 }, phone: '+919876543210', templateId: 3,
      context: {}, dedupeKey, annualOccasion,
    };
    mocks.whatsAppTemplate.findFirst.mockResolvedValueOnce({ body: 'Order number {{1}}', variableMapping: { 1: 'order.number' } });
    expect(await automationModule.enqueueTemplateMessage({ ...message, dedupeKey: dedupeKey + ':invalid' })).toMatchObject({
      queued: false, reason: expect.stringContaining('{{1}}'),
    });
    expect(create).toHaveBeenCalledWith({ data: expect.objectContaining({ status: 'FAILED', errorMessage: expect.stringContaining('{{1}}') }) });
    expect(createJob).not.toHaveBeenCalled();
    expect(await automationModule.enqueueTemplateMessage(message)).toEqual({ queued: true, messageId: 17, threadId: 12 });
    expect(await automationModule.enqueueTemplateMessage(message)).toEqual({ queued: false, reason: 'already_sent' });
    expect(claim).toHaveBeenCalledWith({
      data: expect.objectContaining({ tenantId: 9, key: dedupeKey }), skipDuplicates: true,
    });
    expect(create).toHaveBeenCalledTimes(2);
    expect(createJob).toHaveBeenCalledTimes(1);
    expect(createJob).toHaveBeenCalledWith({ data: expect.objectContaining({ messageId: 17, tenantId: 9 }) });
  } finally { Object.assign(prisma, originals); }
});

it('schedules independent reminders at the configured organization time and date', async () => {
  const now = new Date('2030-07-05T17:42:00.000Z'); // 10:42 in Los Angeles
  const rule = (id, itemId, templateId) => ({ id, name: id, sendTime: '10:42', days: 2, templateId, enabled: true, itemIds: [itemId] });
  const settings = {
    serviceReminder: { rules: [rule('cut', 10, 51), rule('colour', 11, 52)] },
    productReminder: { rules: [rule('shampoo', 20, 53)] },
    packageExpiry: { rules: [rule('hair', 30, 54)] },
    membershipExpiry: { rules: [rule('monthly', 40, 55)] },
  };
  const patient = { id: 1, name: 'Test patient', phone: '919876543210' };
  const expiry = new Date('2030-07-07T19:00:00.000Z'); // July 7 at noon in Los Angeles
  const originals = {};
  for (const [model, method] of Object.entries({
    tenant: 'findUnique', tenantSetting: 'findUnique', visit: 'findMany', sale: 'findMany', treatmentPlan: 'findMany', membership: 'findMany',
  })) {
    originals[model] = prisma[model];
    prisma[model] = { [method]: vi.fn() };
  }
  try {
    vi.spyOn(prisma.tenant, 'findUnique').mockResolvedValue({ id: 9, vertical: 'wellness' });
    vi.spyOn(prisma.tenantSetting, 'findUnique').mockImplementation(({ where }) => Promise.resolve(
      where.tenantId_key.key === 'wellness.organization.timezone'
        ? { value: 'America/Los_Angeles' }
        : { value: JSON.stringify(settings) },
    ));
    vi.spyOn(prisma.visit, 'findMany').mockResolvedValue([{ id: 1, serviceId: 10, patient }]);
    vi.spyOn(prisma.sale, 'findMany').mockResolvedValue([{ id: 2, invoiceNumber: 'POS-002', patient, lineItems: [{ refId: 20, name: 'Shampoo', quantity: 1 }] }]);
    vi.spyOn(prisma.treatmentPlan, 'findMany').mockResolvedValue([{ id: 3, patient, servicePackageId: 30, nextDueAt: expiry }]);
    vi.spyOn(prisma.membership, 'findMany').mockResolvedValue([
      { id: 4, patient, planId: 40, endDate: expiry }, { id: 5, patient, planId: 40, endDate: now },
    ]);
    const enqueue = vi.spyOn(automationModule, 'enqueueTemplateMessage').mockResolvedValue({ queued: true });
    expect(await automationModule.runScheduledReminders(9, new Date(now.getTime() - 60000))).toEqual({ sent: 0 });
    expect(await automationModule.runScheduledReminders(9, now)).toEqual({ sent: 4 });
    expect(enqueue.mock.calls.map(([message]) => message.templateId)).toEqual([51, 53, 54, 55]);
    const purchase = { name: 'jaspers_market_order_confirmation_v1', body: 'Hi {{1}}, order {{2}}, estimated delivery: {{3}}.' };
    expect(renderTemplateBody(purchase.body, templateParameters(purchase, enqueue.mock.calls[1][0].context)))
      .toBe('Hi Test patient, order POS-002, estimated delivery: To be confirmed.');
    expect(enqueue.mock.calls[0][0].dedupeKey).toBe('service-reminder:visit:1:rule:cut');
    expect(prisma.visit.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ visitDate: {
        gte: new Date('2030-07-03T07:00:00.000Z'),
        lt: new Date('2030-07-04T07:00:00.000Z'),
      } }),
    }));
  } finally { vi.restoreAllMocks(); Object.assign(prisma, originals); }
});
