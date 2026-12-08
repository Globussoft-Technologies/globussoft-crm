import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import postcss from 'postcss';
import { describe, expect, it } from 'vitest';

const genericScalingRoot = postcss.parse(
  readFileSync(resolve(process.cwd(), 'src/styles/generic-global-scaling.css'), 'utf8'),
);
const responsiveRoot = postcss.parse(
  readFileSync(resolve(process.cwd(), 'src/styles/responsive.css'), 'utf8'),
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

describe('Generic CRM Inbox spacing', () => {
  it('matches the Leads page with one equal shell inset on every side', () => {
    expect(declarationsFor(
      genericScalingRoot,
      'body[data-vertical="generic"] .app-main > main.generic-page-content:has(.inbox-page-shell--generic)',
    )).toMatchObject({
      'box-sizing': 'border-box',
      padding: '1rem !important',
    });
  });

  it('keeps the full Inbox table card visually unchanged on hover', () => {
    expect(declarationsFor(
      responsiveRoot,
      'body[data-vertical="generic"] .inbox-list-card--generic.card:hover',
    )).toMatchObject({
      transform: 'none !important',
      'box-shadow': '0 4px 15px rgba(0, 0, 0, 0.2) !important',
      'border-color': 'var(--border-color) !important',
    });
  });
});
