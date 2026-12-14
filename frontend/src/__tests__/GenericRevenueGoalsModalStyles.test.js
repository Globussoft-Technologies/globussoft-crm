import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import postcss from 'postcss';
import { describe, expect, it } from 'vitest';

const root = postcss.parse(
  readFileSync(resolve(process.cwd(), 'src/pages/RevenueGoals.css'), 'utf8'),
);

function declarationsFor(selector) {
  let declarations;
  root.walkRules((rule) => {
    if ((rule.selectors || []).includes(selector)) {
      declarations = Object.fromEntries(
        rule.nodes
          .filter((node) => node.type === 'decl')
          .map((node) => [node.prop, `${node.value}${node.important ? ' !important' : ''}`]),
      );
    }
  });
  return declarations;
}

describe('Generic CRM revenue-goal modal styles', () => {
  it('uses an opaque surface without hover motion or shadow', () => {
    expect(declarationsFor('body[data-vertical="generic"] .revenue-goal-modal--generic.card'))
      .toMatchObject({
        opacity: '1 !important',
        background: 'var(--modal-bg, var(--surface-color, #fff)) !important',
        transform: 'none !important',
        transition: 'none !important',
        'box-shadow': 'none !important',
      });
    expect(declarationsFor('body[data-vertical="generic"] .revenue-goal-modal-backdrop--generic'))
      .toMatchObject({
        opacity: '1 !important',
        'backdrop-filter': 'none !important',
      });
  });

  it('keeps the Generic CRM progress card stationary on hover', () => {
    expect(declarationsFor('body[data-vertical="generic"] .revenue-goals-progress-card.card'))
      .toMatchObject({ transform: 'none !important', transition: 'none !important' });
    expect(declarationsFor('body[data-vertical="generic"] .revenue-goals-progress-card.card:hover'))
      .toMatchObject({ transform: 'none !important', transition: 'none !important' });
  });
});
