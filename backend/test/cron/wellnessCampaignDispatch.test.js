import { createRequire } from 'node:module';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const requireCJS = createRequire(import.meta.url);
const prisma = requireCJS('../../lib/prisma');
const provider = requireCJS('../../services/whatsappProvider');
const audience = requireCJS('../../lib/wellnessCampaignAudience');
const enginePath = requireCJS.resolve('../../cron/whatsappOutboundEngine');
const syncedAt = '2026-09-12T12:00:00Z';
const config = {
  tenantId: 1, phoneNumberId: 'sender', accessToken: 'dummy', provider: 'meta_cloud',
  businessAccountId: 'account', settings: { templateSync: { businessAccountId: 'account', syncedAt } },
};
const job = { tenantId: 1, message: {
  wellnessCampaignId: 22, templateName: 'offer', to: '919876543210',
  interactiveJson: JSON.stringify({ businessAccountId: 'account', parameters: ['Maya'] }),
} };
const approved = { language: 'en', status: 'APPROVED', lastSyncedAt: new Date(syncedAt) };
let processJob;
let tick;
let send;
let load;
let lookup;
let originalLookup;

beforeAll(() => {
  send = vi.spyOn(provider, 'sendTemplate');
  load = vi.spyOn(audience, 'loadAudience');
  originalLookup = prisma.whatsAppTemplate.findFirst;
  lookup = prisma.whatsAppTemplate.findFirst = vi.fn();
  delete requireCJS.cache[enginePath];
  ({ processJob, tick } = requireCJS(enginePath)._internals);
});
beforeEach(() => {
  send.mockReset().mockResolvedValue({ success: true });
  load.mockReset().mockResolvedValue([{ phone: '+919876543210' }]);
  lookup.mockReset().mockResolvedValue(approved);
});
afterAll(() => {
  vi.restoreAllMocks();
  prisma.whatsAppTemplate.findFirst = originalLookup;
  delete requireCJS.cache[enginePath];
});

describe('Wellness campaign dispatch', () => {
  it('delivers configured automation components using the approved language without loading a campaign audience', async () => {
    const components = [{ type: 'header', parameters: [{ type: 'text', text: 'Reminder' }] }];
    const message = { ...job.message, wellnessCampaignId: null, interactiveJson: JSON.stringify({
      wellnessAutomationKey: 'birthday:patient:7:2030', components, parameters: ['Maya'], businessAccountId: 'account',
    }) };
    expect((await processJob({ ...job, message }, config)).ok).toBe(true);
    expect(load).not.toHaveBeenCalled();
    expect(send).toHaveBeenCalledWith(expect.objectContaining({ parameters: ['Maya'], templateComponents: components, language: 'en' }));
  });
  it('resolves the selected image when dispatching and keeps the approved button parameters', async () => {
    const storage = requireCJS('../../services/s3Service');
    const key = 'whatsapp/1/campaigns/test/image.jpg';
    const extract = vi.spyOn(storage, 'extractKeyFromUrl').mockReturnValue(key);
    const sign = vi.spyOn(storage, 'getSignedUrl').mockResolvedValue('https://files.example/image.jpg?signed');
    const button = { type: 'button', index: '0', sub_type: 'quick_reply', parameters: [{ type: 'payload', payload: 'Confirm' }] };
    const message = { ...job.message, interactiveJson: JSON.stringify({
      ...JSON.parse(job.message.interactiveJson), components: [button],
      attachment: { type: 'image', url: 'https://files.example/' + key },
    }) };
    try {
      expect((await processJob({ ...job, message }, config)).ok).toBe(true);
      expect(sign).toHaveBeenCalledWith(key);
      expect(send).toHaveBeenCalledWith(expect.objectContaining({ parameters: ['Maya'], templateComponents: [
        { type: 'header', parameters: [{ type: 'image', image: { link: 'https://files.example/image.jpg?signed' } }] }, button,
      ] }));
    } finally { sign.mockRestore(); extract.mockRestore(); }
  });
  it('picks the active Meta connection when another provider is also active', async () => {
    const restoreMocks = [];
    function patch(model, method, value) {
      const previous = model[method];
      restoreMocks.push(() => { model[method] = previous; });
      model[method] = value;
    }
    const queued = { ...job, id: 1, messageId: 1, attempts: 0 };
    const update = vi.fn().mockResolvedValue({});
    patch(prisma.tenant, 'findMany', vi.fn().mockResolvedValue([{ id: 1 }]));
    patch(prisma.waOutboundJob, 'findMany', vi.fn().mockResolvedValueOnce([queued]).mockResolvedValueOnce([queued]));
    patch(prisma.waOutboundJob, 'updateMany', update);
    patch(prisma.waOutboundJob, 'update', update);
    patch(prisma.whatsAppMessage, 'update', update);
    patch(prisma.whatsAppConfig, 'findMany', vi.fn().mockResolvedValue([
      config, { ...config, provider: 'twilio_whatsapp', phoneNumberId: 'other-sender' },
    ]));
    try {
      await tick();
      expect(send).toHaveBeenCalledWith(expect.objectContaining({ phoneNumberId: 'sender' }));
      expect(update).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ status: 'DONE' }) }));
    } finally {
      for (const restore of restoreMocks) restore();
    }
  });
  it('rechecks the audience once per tenant per batch and refreshes on the next batch', async () => {
    const batch = new Map();
    expect((await processJob(job, config, batch)).ok).toBe(true);
    expect((await processJob(job, config, batch)).ok).toBe(true);
    expect(load).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledWith(expect.objectContaining({ language: 'en', parameters: ['Maya'] }));
    load.mockResolvedValue([]);
    expect(await processJob(job, config, new Map())).toMatchObject({ ok: false, retryable: false });
    expect(send).toHaveBeenCalledTimes(2);
  });

  it.each([
    ['changed business account', { businessAccountId: 'new' }, approved],
    ['another transport', { provider: 'twilio_whatsapp' }, approved],
    ['revoked approval', {}, { ...approved, status: 'REJECTED' }],
    ['stale sync', {}, { ...approved, lastSyncedAt: new Date(0) }],
    ['deleted template', {}, null],
  ])('suppresses transmission for %s', async (_label, configChanges, template) => {
    lookup.mockResolvedValue(template);
    expect(await processJob(job, { ...config, ...configChanges }, new Map()))
      .toMatchObject({ ok: false, retryable: false });
    expect(send).not.toHaveBeenCalled();
  });

  it('preserves legacy template delivery without a campaign snapshot', async () => {
    const message = { ...job.message, wellnessCampaignId: null, interactiveJson: '["Legacy"]' };
    lookup.mockResolvedValue(null);
    expect((await processJob({ ...job, message }, config)).ok).toBe(true);
    expect(load).not.toHaveBeenCalled();
    expect(send).toHaveBeenCalledWith(expect.objectContaining({ language: 'en_US', parameters: ['Legacy'] }));
  });
});
