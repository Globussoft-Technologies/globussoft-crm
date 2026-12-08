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
    const selector = '.marketing-page--generic-sequence > .marketing-page__sequence-surface';

    expect(declarationsFor(selector)).toMatchObject({
      'overflow-y': 'scroll',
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
});
