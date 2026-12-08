import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import postcss from 'postcss';
import { describe, expect, it } from 'vitest';

const root = postcss.parse(
  readFileSync(resolve(process.cwd(), 'src/styles/generic-laptop-density.css'), 'utf8'),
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

describe('Generic CRM Deals spacing', () => {
  it('matches the Leads page with one equal shell inset on every side', () => {
    expect(declarationsFor(
      'body[data-vertical="generic"] main.generic-page-content:has(> .generic-deals-pipeline)',
    )).toMatchObject({
      'box-sizing': 'border-box',
      padding: '1rem !important',
    });
  });

  it('extends the Kanban board through the remaining page height', () => {
    expect(declarationsFor(
      'body[data-vertical="generic"] main.generic-page-content > .generic-deals-pipeline > .deals-pipeline-board',
    )).toMatchObject({
      flex: '1 1 auto',
      height: 'auto !important',
    });
  });
});
