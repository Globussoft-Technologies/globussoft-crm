import { describe, expect, it } from 'vitest';
import { buildAutomationPayload, templateFields } from '../../lib/wellnessAutomationTemplate';

const context = { patient: { name: 'Test patient' }, membership: { name: 'Annual' } };
const text = value => ({ source: 'text', value });
describe('Wellness template delivery values', () => {
  it('sends a static greeting without invented parameters', () => {
    expect(buildAutomationPayload({ body: 'Happy anniversary!' }, {}, context, []))
      .toEqual({ parameters: [], components: [] });
  });

  it('resolves event fields, fixed text, media and buttons at send time', () => {
    const template = { body: 'Hi {{1}}, {{2}} expires soon.', headerType: 'IMAGE', purposeCategoryKey: 'membershipExpiry',
      buttons: [{ type: 'QUICK_REPLY', text: 'Renew' }, { type: 'URL', url: 'https://example.org/{{1}}', text: 'Details' }] };
    const bindings = { body1: { source: 'patient.name' }, body2: { source: 'membership.name' },
      media: text('https://example.org/header.jpg'), button1: text('renew') };
    expect(templateFields(template).inputs.map(i => i.key)).toEqual(['body1', 'body2', 'media', 'button1']);
    expect(buildAutomationPayload(template, bindings, context, [])).toEqual({
      parameters: [{ type: 'text', text: 'Test patient' }, { type: 'text', text: 'Annual' }],
      components: [
        { type: 'header', parameters: [{ type: 'image', image: { link: 'https://example.org/header.jpg' } }] },
        { type: 'button', sub_type: 'quick_reply', index: '0', parameters: [{ type: 'payload', payload: 'Renew' }] },
        { type: 'button', sub_type: 'url', index: '1', parameters: [{ type: 'text', text: 'renew' }] },
      ],
    });
    expect(() => buildAutomationPayload(template, { ...bindings, media: undefined }, context, [])).toThrow('HTTPS link');
  });

  it('requires each carousel card to have its own configured media and variables', () => {
    const template = { body: 'See our services', carouselCards: JSON.stringify([
      { headerType: 'IMAGE', body: 'Hello {{1}}' }, { headerType: 'VIDEO', body: '' },
    ]) };
    const bindings = { 'card1.media': text('https://example.org/1.png'), 'card1.body1': { source: 'patient.name' },
      'card2.media': text('https://example.org/2.mp4') };
    const { components } = buildAutomationPayload(template, bindings, context, []);
    expect(components[0].cards.map(c => [c.card_index, c.components.map(v => v.type)]))
      .toEqual([[0, ['header', 'body']], [1, ['header']]]);
    expect(() => buildAutomationPayload(template, { ...bindings, 'card1.body1': undefined }, context, []))
      .toThrow('card1.body');
  });
});
