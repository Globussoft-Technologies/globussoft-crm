import { describe, it, expect } from 'vitest';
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

// This module's exported helpers are pure; loading the existing singleton is
// safe and keeps its CJS require('./prisma') on Vitest's canonical instance.
void prisma;

describe('Wellness WhatsApp automation settings', () => {
  it('starts with seven disabled tenant automations', () => {
    const defaults = cloneDefaultConfig();
    expect(CONFIG_KEY).toBe('wellness.whatsapp.automations');
    expect(Object.keys(defaults)).toHaveLength(7);
    expect(Object.values(defaults).every((automation) => (
      automation.customer ? !automation.customer.enabled && !automation.owner.enabled : !automation.enabled
    ))).toBe(true);
  });

  it('requires an approved template choice before enabling a reminder', () => {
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

  it('uses clinic-local day boundaries for service and purchase reminder windows', () => {
    const now = new Date('2026-11-30T07:30:00.000Z'); // 13:00 IST
    const window = dateWindowForDaysAgo(now, 3);
    expect(window.gte.toISOString()).toBe('2026-11-26T18:30:00.000Z');
    expect(window.lt.toISOString()).toBe('2026-11-27T18:30:00.000Z');
    expect(daysUntil(new Date('2026-12-07T20:00:00.000Z'), now)).toBe(8);
  });
});
