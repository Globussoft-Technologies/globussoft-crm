import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import postcss from 'postcss';
import { describe, expect, it } from 'vitest';

const root = postcss.parse(readFileSync(resolve(process.cwd(), 'src/index.css'), 'utf8'));

function normalized(value) {
  return String(value || '').replace(/\s+/g, ' ').trim();
}

function declarationsFor(selector) {
  const wantedSelector = normalized(selector);
  let match;

  root.walkRules((rule) => {
    if (normalized(rule.selector) !== wantedSelector) return;
    match = Object.fromEntries(
      rule.nodes
        .filter((node) => node.type === 'decl')
        .map((node) => [node.prop, `${node.value}${node.important ? ' !important' : ''}`]),
    );
  });

  return match;
}

describe('Generic CRM Marketing scrollbar', () => {
  it('shows a stable vertical scrollbar on the sequence list only', () => {
    const surfaceSelector = '.marketing-page--generic-sequence > .marketing-page__sequence-surface';
    const selector = '.marketing-page--generic-sequence .marketing-sequence-scroll-region';

    expect(declarationsFor(surfaceSelector)).toMatchObject({
      overflow: 'hidden',
    });

    expect(declarationsFor(selector)).toMatchObject({
      'overflow-y': 'auto',
      'scrollbar-width': 'thin',
      'scrollbar-gutter': 'stable',
    });

    expect(declarationsFor(`${selector}::-webkit-scrollbar`)).toMatchObject({
      display: 'block',
      width: '10px',
    });

    expect(declarationsFor(`${selector}::-webkit-scrollbar-thumb`)).toMatchObject({
      'border-radius': '8px',
    });

    expect(declarationsFor('.marketing-page--generic-sequence .generic-sequence-canvas')).toMatchObject({
      'scrollbar-width': 'none',
    });
  });

  it('keeps the Generic sequence actions outside the scrolling cards without extra chrome', () => {
    expect(declarationsFor(
      '.marketing-page--generic-sequence .marketing-sequence-actions--generic',
    )).toMatchObject({
      flex: '0 0 auto',
      padding: '0',
      border: '0',
      'box-shadow': 'none',
      background: 'var(--bg-color)',
    });
  });

  it('keeps the Generic webhook summary fixed above the scrolling workflow list', () => {
    expect(declarationsFor(
      '.workflow-embedded-page.workflow-page--generic .workflow-main',
    )).toMatchObject({
      display: 'flex',
      'flex-direction': 'column',
      overflow: 'hidden',
    });

    expect(declarationsFor(
      '.workflow-embedded-page.workflow-page--generic .workflow-list-summary--generic',
    )).toMatchObject({
      flex: '0 0 auto',
      display: 'grid',
      'grid-template-columns': 'minmax(0, 1fr) auto',
    });

    expect(declarationsFor(
      '.workflow-embedded-page.workflow-page--generic .workflow-list-summary--generic .workflow-usage',
    )).toMatchObject({
      'grid-column': '2',
      border: '0',
      background: 'transparent',
    });

    expect(declarationsFor(
      '.workflow-embedded-page.workflow-page--generic .workflow-list-scroll-region--generic',
    )).toMatchObject({
      flex: '1 1 auto',
      'min-height': '0',
      'overflow-y': 'auto',
    });
  });

  it('fixes the Generic template modal chrome and removes its card hover effect', () => {
    expect(declarationsFor(
      'body[data-vertical="generic"] .generic-template-modal',
    )).toMatchObject({
      display: 'flex !important',
      'flex-direction': 'column',
      overflow: 'hidden !important',
    });

    expect(declarationsFor(
      'body[data-vertical="generic"] .generic-template-modal .generic-template-modal__header',
    )).toMatchObject({
      flex: '0 0 auto',
    });

    expect(declarationsFor(
      'body[data-vertical="generic"] .generic-template-modal .generic-template-modal__layout',
    )).toMatchObject({
      flex: '1 1 auto',
      'min-height': '0 !important',
      'overflow-y': 'auto',
    });

    expect(declarationsFor(
      'body[data-vertical="generic"] .generic-template-modal .generic-template-modal__footer',
    )).toMatchObject({
      flex: '0 0 auto',
      'margin-top': '0 !important',
    });

    expect(declarationsFor(
      'body[data-vertical="generic"] .generic-template-modal.card, body[data-vertical="generic"] .generic-template-modal.card:hover',
    )).toMatchObject({
      transform: 'none !important',
      transition: 'none !important',
    });
  });

  it('keeps the Generic Templates page controls fixed above the scrolling cards', () => {
    expect(declarationsFor('.marketing-page--generic-templates')).toMatchObject({
      height: '100% !important',
      overflow: 'hidden !important',
    });
    expect(declarationsFor(
      '.marketing-page--generic-templates > .generic-campaign-templates',
    )).toMatchObject({
      flex: '1 1 auto',
      'min-height': '0',
      overflow: 'hidden',
    });
    expect(declarationsFor(
      '.marketing-page--generic-templates .generic-campaign-templates__header',
    )).toMatchObject({ flex: '0 0 auto' });
    expect(declarationsFor(
      '.marketing-page--generic-templates .generic-campaign-templates__scroll-region',
    )).toMatchObject({
      flex: '1 1 auto',
      'min-height': '0',
      'overflow-y': 'auto',
    });
  });

  it('fixes the Generic WhatsApp configuration header and footer around its fields', () => {
    expect(declarationsFor(
      '.marketing-channel-config-dialog--whatsapp',
    )).toMatchObject({
      display: 'flex',
      'flex-direction': 'column',
      height: 'min(92vh, 900px)',
      overflow: 'hidden !important',
    });
    expect(declarationsFor(
      '.marketing-channel-config-dialog--whatsapp .marketing-channel-config-dialog__header',
    )).toMatchObject({ flex: '0 0 auto' });
    expect(declarationsFor(
      '.marketing-channel-config-dialog--whatsapp .wa-meta-config-form__body',
    )).toMatchObject({
      flex: '1 1 auto',
      'min-height': '0',
      'overflow-y': 'auto',
    });
    expect(declarationsFor(
      '.marketing-channel-config-dialog--whatsapp .wa-meta-config-form__footer',
    )).toMatchObject({ flex: '0 0 auto' });
  });
});
