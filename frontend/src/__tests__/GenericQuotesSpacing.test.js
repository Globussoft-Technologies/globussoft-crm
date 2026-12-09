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

describe('Generic CRM Quotes spacing', () => {
  it('matches the Leads page with one equal shell inset on every side', () => {
    expect(declarationsFor(
      'body[data-vertical="generic"] .app-main > main.generic-page-content:has(.quotes-page)',
    )).toMatchObject({
      'box-sizing': 'border-box',
      padding: '1rem !important',
    });

    expect(declarationsFor(
      'body[data-vertical="generic"] .quotes-page',
    )).toMatchObject({
      padding: '0 !important',
    });

    expect(declarationsFor(
      'body[data-vertical="generic"] .quotes-page :is(.quotes-page-header, .quotes-stat-grid, .quotes-list-card)',
    )).toMatchObject({
      'max-width': 'none',
      width: '100%',
    });
  });

  it('does not change Quotes spacing for wellness or travel tenants', () => {
    const quoteSpacingSelectors = [];
    root.walkRules((rule) => {
      if (rule.selector.includes('quotes-page') && rule.nodes.some(
        (node) => node.type === 'decl' && node.prop === 'padding',
      )) {
        quoteSpacingSelectors.push(normalized(rule.selector));
      }
    });

    expect(quoteSpacingSelectors).toContain('body[data-vertical="generic"] .quotes-page');
    expect(quoteSpacingSelectors.some((selector) => /data-vertical="(?:wellness|travel)"/.test(selector))).toBe(false);

    const quoteWidthSelectors = [];
    root.walkRules((rule) => {
      if (rule.selector.includes('quotes-page') && rule.nodes.some(
        (node) => node.type === 'decl' && node.prop === 'max-width' && node.value === 'none',
      )) {
        quoteWidthSelectors.push(normalized(rule.selector));
      }
    });

    expect(quoteWidthSelectors.some((selector) => /data-vertical="(?:wellness|travel)"/.test(selector))).toBe(false);
  });
});
