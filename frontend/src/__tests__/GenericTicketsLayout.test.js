import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import postcss from 'postcss';
import { describe, expect, it } from 'vitest';

const root = postcss.parse(
  readFileSync(resolve(process.cwd(), 'src/pages/Tickets.css'), 'utf8'),
);
const source = readFileSync(resolve(process.cwd(), 'src/pages/Tickets.jsx'), 'utf8');

function normalized(value) {
  return String(value || '').replace(/\s+/g, ' ').trim();
}

function declarationsFor(selector) {
  const wantedSelector = normalized(selector);
  let match = {};

  root.walkRules((rule) => {
    if (normalized(rule.selector) !== wantedSelector) return;
    match = {
      ...match,
      ...Object.fromEntries(
      rule.nodes
        .filter((node) => node.type === 'decl')
        .map((node) => [node.prop, `${node.value}${node.important ? ' !important' : ''}`]),
      ),
    };
  });

  return Object.keys(match).length ? match : undefined;
}

describe('Generic CRM Support Tickets layout', () => {
  it('fits ticket details to their content and keeps the modal still on hover', () => {
    expect(declarationsFor('body[data-vertical="generic"] .tickets-detail-modal')).toMatchObject({
      height: 'auto !important',
      'block-size': 'fit-content !important',
      'max-height': 'calc(100dvh - 2rem)',
    });
    expect(declarationsFor('.tickets-detail-content')).toMatchObject({ flex: 'none' });
    expect(declarationsFor('body[data-vertical="generic"] .tickets-detail-modal--compact')).toMatchObject({
      display: 'block !important',
      height: 'fit-content !important',
    });
    expect(declarationsFor('body[data-vertical="generic"] .tickets-detail-content--compact')).toMatchObject({
      display: 'block',
      height: 'fit-content !important',
      flex: '0 0 auto !important',
      overflow: 'visible',
    });
    expect(declarationsFor('body[data-vertical="generic"] .tickets-detail-backdrop')).toMatchObject({ 'overflow-y': 'auto' });
    expect(declarationsFor('body[data-vertical="generic"] .tickets-detail-modal.card:hover')).toMatchObject({
      transform: 'none !important',
      'border-color': 'var(--border-color) !important',
    });
    expect(declarationsFor('body[data-vertical="generic"] .tickets-detail-modal.card::before')).toMatchObject({ display: 'none !important' });
  });

  it('matches the Leads page with one equal shell inset on every side', () => {
    expect(declarationsFor(
      'body[data-vertical="generic"] .app-main > main.generic-page-content:has(.tickets-page)',
    )).toMatchObject({
      'box-sizing': 'border-box',
      padding: '1rem !important',
    });

    expect(declarationsFor(
      'body[data-vertical="generic"] .tickets-page',
    )).toMatchObject({
      padding: '0 !important',
    });
  });

  it('keeps the ticket table card and rows visually unchanged on hover', () => {
    expect(declarationsFor(
      'body[data-vertical="generic"] .tickets-list-card.card:hover',
    )).toMatchObject({
      transform: 'none !important',
      'box-shadow': '0 4px 15px rgba(0, 0, 0, 0.2) !important',
      'border-color': 'var(--border-color) !important',
    });

    expect(declarationsFor(
      'body[data-vertical="generic"] .tickets-list-card.card:hover::before',
    )).toMatchObject({
      left: '-100% !important',
      transition: 'none !important',
    });

    expect(declarationsFor(
      'body[data-vertical="generic"] .tickets-page .tickets-table tbody tr',
    )).toMatchObject({
      transition: 'none !important',
    });
  });

  it('keeps all compact ticket summary filters on one horizontal line', () => {
    expect(declarationsFor(
      'body[data-vertical="generic"] .tickets-summary-cards',
    )).toMatchObject({
      display: 'flex',
      'flex-wrap': 'nowrap',
      'overflow-x': 'auto',
    });
  });

  it('keeps the create-ticket modal opaque and stationary', () => {
    expect(source).toContain('className="tickets-modal-backdrop tickets-create-ticket-backdrop"');
    expect(source).toContain('className="card tickets-create-modal tickets-create-ticket-modal"');
    expect(source).toContain('Subject <span className="tickets-required-marker" aria-hidden="true">*</span>');
    expect(declarationsFor(
      'body[data-vertical="generic"] .tickets-create-ticket-backdrop',
    )).toMatchObject({ 'align-items': 'center' });
    expect(declarationsFor(
      'body[data-vertical="generic"] .tickets-create-ticket-modal.card',
    )).toMatchObject({ opacity: '1 !important', transform: 'none !important' });
    expect(declarationsFor(
      'body[data-vertical="generic"] .tickets-create-ticket-modal.card:hover',
    )).toMatchObject({ opacity: '1 !important', transform: 'none !important' });
    expect(declarationsFor(
      'body[data-vertical="generic"] .tickets-create-ticket-modal.card:hover::before',
    )).toMatchObject({ display: 'none !important', content: 'none !important' });
  });
});
