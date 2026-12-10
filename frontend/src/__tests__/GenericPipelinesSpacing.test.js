import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import postcss from 'postcss';
import { describe, expect, it } from 'vitest';

const root = postcss.parse(readFileSync(resolve(process.cwd(), 'src/index.css'), 'utf8'));
const source = readFileSync(resolve(process.cwd(), 'src/pages/Pipelines.jsx'), 'utf8');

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

describe('Generic CRM Sales Pipelines spacing', () => {
  it('matches Leads with one equal shell inset on every side', () => {
    expect(declarationsFor(
      'body[data-vertical="generic"] .app-main > main.generic-page-content:has(.generic-pipelines-page)',
    )).toMatchObject({
      'box-sizing': 'border-box',
      padding: '1rem !important',
    });

    expect(declarationsFor(
      'body[data-vertical="generic"] .generic-pipelines-page',
    )).toMatchObject({
      padding: '0 !important',
    });
  });

  it('keeps the header fixed and scrolls only the pipeline cards', () => {
    expect(source).toContain('className="generic-pipelines-header"');
    expect(source).toContain('className="generic-pipelines-scroll-region"');
    expect(declarationsFor(
      'body[data-vertical="generic"] .generic-pipelines-page',
    )).toMatchObject({ display: 'flex', 'flex-direction': 'column', overflow: 'hidden' });
    expect(declarationsFor(
      'body[data-vertical="generic"] .generic-pipelines-header',
    )).toMatchObject({ flex: '0 0 auto' });
    expect(declarationsFor(
      'body[data-vertical="generic"] .generic-pipelines-scroll-region',
    )).toMatchObject({ flex: '1 1 auto', 'min-height': '0', 'overflow-y': 'auto' });
  });
});
