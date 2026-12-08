import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import postcss from 'postcss';
import { describe, expect, it } from 'vitest';

const root = postcss.parse(readFileSync(resolve(process.cwd(), 'src/pages/RevenueGoals.css'), 'utf8'));

function declarationsFor(selector) {
  let match;
  const wanted = selector.replace(/\s+/g, ' ').trim();
  root.walkRules((rule) => {
    if (rule.selector.replace(/\s+/g, ' ').trim() !== wanted) return;
    match = Object.fromEntries(rule.nodes
      .filter((node) => node.type === 'decl')
      .map((node) => [node.prop, `${node.value}${node.important ? ' !important' : ''}`]));
  });
  return match;
}

describe('Generic CRM Revenue Goals layout', () => {
  it('matches Leads spacing on every side', () => {
    expect(declarationsFor('body[data-vertical="generic"] .app-main > main.generic-page-content:has(> .revenue-goals-page)')).toMatchObject({
      'box-sizing': 'border-box',
      padding: '1rem !important',
    });
    expect(declarationsFor('body[data-vertical="generic"] main.generic-page-content > .revenue-goals-page')).toMatchObject({
      padding: '0 !important',
    });
  });

  it('removes table hover effects', () => {
    expect(declarationsFor('body[data-vertical="generic"] .revenue-goals-table-card.card')).toMatchObject({
      transition: 'none !important',
    });
    expect(declarationsFor('body[data-vertical="generic"] .revenue-goals-table-card.card:hover')).toMatchObject({
      transform: 'none !important',
      'box-shadow': '0 4px 15px rgba(0, 0, 0, 0.2) !important',
      'border-color': 'var(--border-color) !important',
    });
    expect(declarationsFor('body[data-vertical="generic"] .revenue-goals-table-card.card::before')).toMatchObject({
      display: 'none !important',
    });
    expect(declarationsFor('body[data-vertical="generic"] .revenue-goals-table tbody tr:hover')).toMatchObject({
      background: 'transparent !important',
      transform: 'none !important',
    });
  });
});
