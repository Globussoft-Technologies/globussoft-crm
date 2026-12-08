import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import postcss from 'postcss';
import { describe, expect, it } from 'vitest';

const root = postcss.parse(
  readFileSync(resolve(process.cwd(), 'src/pages/Tickets.css'), 'utf8'),
);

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

describe('Generic CRM Support Tickets layout', () => {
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
});
