import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import postcss from 'postcss';
import { describe, expect, it } from 'vitest';

const root = postcss.parse(readFileSync(resolve(process.cwd(), 'src/index.css'), 'utf8'));

function declarationsFor(selector) {
  let declarations;
  root.walkRules((rule) => {
    const selectors = rule.selectors || [];
    if (!selectors.includes(selector)) return;
    declarations = Object.fromEntries(
      rule.nodes
        .filter((node) => node.type === 'decl')
        .map((node) => [node.prop, `${node.value}${node.important ? ' !important' : ''}`]),
    );
  });
  return declarations;
}

describe('Generic CRM invoice modal presentation', () => {
  it('keeps the PDF preview stationary without the shared card shimmer', () => {
    expect(declarationsFor('.invoice-pdf-preview--generic.card:hover')).toMatchObject({
      transform: 'none !important',
      transition: 'none !important',
    });
    expect(declarationsFor('.invoice-pdf-preview--generic.card:hover::before')).toMatchObject({
      display: 'none !important',
      content: 'none !important',
    });
  });

  it('keeps the recurring dialog opaque and visually unchanged on hover', () => {
    const base = declarationsFor('.invoice-recurring-modal--generic.card');
    const hover = declarationsFor('.invoice-recurring-modal--generic.card:hover');
    expect(base).toMatchObject({ opacity: '1 !important', transform: 'none !important' });
    expect(hover).toMatchObject({
      opacity: '1 !important',
      transform: 'none !important',
      transition: 'none !important',
      'box-shadow': '0 18px 45px rgba(15, 23, 42, 0.24) !important',
    });
    expect(declarationsFor('.invoice-recurring-modal--generic.card:hover::before')).toMatchObject({
      display: 'none !important',
      content: 'none !important',
    });
    expect(declarationsFor('.invoice-recurring-backdrop--generic:hover')).toMatchObject({
      opacity: '1 !important',
      'backdrop-filter': 'none !important',
      '-webkit-backdrop-filter': 'none !important',
      transition: 'none !important',
    });
  });
});
