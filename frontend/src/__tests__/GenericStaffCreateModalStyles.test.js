import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import postcss from 'postcss';
import { describe, expect, it } from 'vitest';

const root = postcss.parse(readFileSync(resolve(process.cwd(), 'src/index.css'), 'utf8'));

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

describe('Generic CRM Add Staff modal styles', () => {
  it('keeps the card stationary with only its body scrollable', () => {
    expect(declarationsFor('.staff-create-card--generic')).toMatchObject({
      display: 'flex !important',
      'flex-direction': 'column !important',
      overflow: 'hidden !important',
      transform: 'none !important',
      transition: 'none !important',
    });
    expect(declarationsFor('.staff-create-card--generic:hover')).toMatchObject({
      transform: 'none !important',
      transition: 'none !important',
    });
    expect(declarationsFor('.staff-create-card--generic .staff-create-card__body'))
      .toMatchObject({ 'overflow-y': 'auto', 'min-height': '0' });
    expect(declarationsFor('.staff-create-card--generic .staff-create-card__footer'))
      .toMatchObject({ flex: '0 0 auto' });
  });

  it('keeps the Generic CRM staff availability surface stationary on hover', () => {
    expect(declarationsFor('.staff-availability-panel--generic')).toMatchObject({
      transform: 'none !important',
      transition: 'none !important',
    });
    expect(declarationsFor('.staff-availability-panel--generic:hover')).toMatchObject({
      transform: 'none !important',
      transition: 'none !important',
    });
    expect(declarationsFor('.staff-availability-card--generic')).toMatchObject({
      transform: 'none !important',
      transition: 'none !important',
    });
    expect(declarationsFor('.staff-availability-card--generic:hover')).toMatchObject({
      transform: 'none !important',
      transition: 'none !important',
    });
  });
});
