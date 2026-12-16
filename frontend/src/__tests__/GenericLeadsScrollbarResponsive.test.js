import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import postcss from 'postcss';
import { describe, expect, it } from 'vitest';

const root = postcss.parse(readFileSync(resolve(process.cwd(), 'src/index.css'), 'utf8'));

const normalized = (value) => String(value || '').replace(/\s+/g, ' ').trim();

function declarationsFor(selector, media) {
  const wantedSelector = normalized(selector);
  const wantedMedia = normalized(media);
  let match;

  root.walkRules((rule) => {
    if (normalized(rule.selector) !== wantedSelector) return;
    const parentMedia = rule.parent?.type === 'atrule' && rule.parent.name === 'media'
      ? normalized(rule.parent.params)
      : null;
    if (parentMedia !== wantedMedia) return;
    match = Object.fromEntries(
      rule.nodes
        .filter((node) => node.type === 'decl')
        .map((node) => [node.prop, `${node.value}${node.important ? ' !important' : ''}`]),
    );
  });

  return match;
}

describe('Generic CRM Leads responsive scrollbar', () => {
  it('keeps the records grid bounded so the bottom scrollbar remains visible on small screens', () => {
    expect(declarationsFor(
      'body[data-vertical="generic"] .leads-page-root--generic .leads-split-table--no-topbar:not(.leads-split-table--compact-count)',
      '(max-width: 899px)',
    )).toMatchObject({
      height: 'clamp(300px, calc(100dvh - 19rem), 640px) !important',
      'min-height': '300px !important',
      'overflow-y': 'auto !important',
      'overscroll-behavior': 'contain',
    });
  });
});
