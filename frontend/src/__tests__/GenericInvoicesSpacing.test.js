import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import postcss from 'postcss';
import { describe, expect, it } from 'vitest';

const indexRoot = postcss.parse(readFileSync(resolve(process.cwd(), 'src/index.css'), 'utf8'));
const financeRoot = postcss.parse(
  readFileSync(resolve(process.cwd(), 'src/styles/finance.css'), 'utf8'),
);

function normalized(value) {
  return String(value || '').replace(/\s+/g, ' ').trim();
}

function declarationsFor(root, selector) {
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

describe('Generic CRM Invoices spacing and hover behavior', () => {
  it('matches the Leads page with one equal shell inset on every side', () => {
    expect(declarationsFor(
      indexRoot,
      'body[data-vertical="generic"] .app-main > main.generic-page-content:has(.invoices-generic-page)',
    )).toMatchObject({
      'box-sizing': 'border-box',
      padding: '1rem !important',
    });

    expect(declarationsFor(
      indexRoot,
      'body[data-vertical="generic"] .invoices-mobile-page.invoices-generic-page',
    )).toMatchObject({
      padding: '0 !important',
    });
  });

  it('keeps the Generic CRM invoice ledger card visually still on hover', () => {
    expect(declarationsFor(
      financeRoot,
      'html[data-vertical="generic"] .invoices-mobile-page.invoices-generic-page > .invoice-ledger-card:hover',
    )).toMatchObject({
      transform: 'none',
      'box-shadow': 'var(--card-shadow, 0 2px 8px rgba(15, 23, 42, 0.08))',
      'border-color': 'var(--border-color)',
    });
  });
});
