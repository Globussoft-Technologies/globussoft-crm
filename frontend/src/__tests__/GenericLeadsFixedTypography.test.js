import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import postcss from 'postcss';
import { describe, expect, it } from 'vitest';

const cssSource = readFileSync(
  resolve(process.cwd(), 'src/pages/generic-list-laptop.css'),
  'utf8',
);
const root = postcss.parse(cssSource);
const leadsSource = readFileSync(resolve(process.cwd(), 'src/pages/Leads.jsx'), 'utf8');

const normalized = (value) => String(value || '')
  .replace(/\s+/g, ' ')
  .replace(/\(\s+/g, '(')
  .replace(/\s+\)/g, ')')
  .trim();

const leadTableTextSelector = [
  'body[data-vertical="generic"] .leads-page-root--generic ',
  'table.leads-table :is(thead th, tbody td), ',
  'body[data-vertical="generic"] .leads-page-root--generic ',
  'table.leads-table :is(thead th, tbody td) *',
].join('');

function declarationsFor(selector, media) {
  let match;
  root.walkRules((rule) => {
    if (normalized(rule.selector) !== normalized(selector)) return;
    const parentMedia = rule.parent?.type === 'atrule' && rule.parent.name === 'media'
      ? normalized(rule.parent.params)
      : null;
    if (parentMedia !== normalized(media)) return;
    match = Object.fromEntries(
      rule.nodes
        .filter((node) => node.type === 'decl')
        .map((node) => [node.prop, `${node.value}${node.important ? ' !important' : ''}`]),
    );
  });
  return match;
}

describe('Generic CRM Leads small-screen table typography', () => {
  it('sets every column header and data cell to exactly 14px below 1600px', () => {
    expect(declarationsFor(leadTableTextSelector, '(max-width: 899px)')).toEqual({
      'font-size': '14px !important',
    });
    expect(declarationsFor(
      leadTableTextSelector,
      '(min-width: 900px) and (max-width: 1599px)',
    )).toEqual({
      'font-size': '14px !important',
    });
  });

  it('does not apply the override to the whole page', () => {
    expect(cssSource).not.toContain('--generic-leads-text-font-size');
    expect(cssSource).not.toContain('calc(0.875rem / 0.85)');
  });

  it('does not require per-column markers', () => {
    expect(leadsSource).not.toContain('data-column-key="id"');
    expect(leadsSource).not.toContain('data-column-key="createdAt"');
    expect(leadsSource).not.toContain('data-column-key={column.key}');
    expect(leadsSource).not.toContain('data-column-key={field}');
  });
});
