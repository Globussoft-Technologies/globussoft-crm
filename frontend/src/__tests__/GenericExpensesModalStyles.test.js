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

describe('Generic CRM expense modal layout', () => {
  it('centers the create modal without a visible scrollbar', () => {
    expect(declarationsFor('.expense-create-backdrop--generic')).toMatchObject({
      'align-items': 'center !important',
      overflow: 'hidden !important',
      'backdrop-filter': 'none !important',
      '-webkit-backdrop-filter': 'none !important',
    });
    expect(declarationsFor('.expense-create-modal--generic')).toMatchObject({
      height: 'auto !important',
      display: 'flex',
      'flex-direction': 'column',
      overflow: 'hidden !important',
    });
    expect(declarationsFor('.expense-create-modal--generic .expense-create-modal__body'))
      .toMatchObject({ flex: '1 1 auto', 'overflow-y': 'auto', 'scrollbar-width': 'none' });
    expect(declarationsFor('.expense-create-modal--generic .expense-create-modal__footer'))
      .toMatchObject({ flex: '0 0 auto' });
  });

  it('uses an unblurred Generic CRM backdrop for expense details', () => {
    expect(declarationsFor('.expense-details-backdrop--generic')).toMatchObject({
      background: 'rgba(15, 23, 42, 0.5) !important',
      'backdrop-filter': 'none !important',
      '-webkit-backdrop-filter': 'none !important',
    });
    expect(declarationsFor('.expense-details-modal--generic'))
      .toMatchObject({
        transform: 'none !important',
        transition: 'none !important',
        'box-shadow': 'none !important',
      });
  });
});
