import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import postcss from 'postcss';
import { describe, expect, it } from 'vitest';

const css = readFileSync(resolve(process.cwd(), 'src/index.css'), 'utf8');
const root = postcss.parse(css);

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

const pages = [
  '.territories-page--generic',
  '.pickup-plot-inventory-page',
  '.pickup-inventory-page',
  '.pickup-customers-page',
  '.pickup-person-directory-page',
  '.billing-directory-page',
  '[data-testid="staff-work-assignment-page"]',
  '.transport-workspace',
  '.travel-audit-page',
  '.privacy-page',
  '[data-testid="embed-allowlist-page"]',
  '.currencies-page',
  '.data-import-export-page',
  '.sandbox-page',
  '.custom-objects-page',
  '.zapier-page',
  '.developer-page',
  '.gs-page',
];

describe('Generic CRM Territories and Pickup module spacing', () => {
  it.each(pages)('%s matches Leads with one equal shell inset on every side', (pageSelector) => {
    expect(declarationsFor(
      `body[data-vertical="generic"] .app-main > main.generic-page-content:has(${pageSelector})`,
    )).toMatchObject({
      'box-sizing': 'border-box',
      padding: '1rem !important',
    });

    expect(declarationsFor(
      `body[data-vertical="generic"] ${pageSelector}`,
    )).toMatchObject({
      padding: '0 !important',
    });
  });

  it('keeps the Audit Log table card stationary on hover', () => {
    expect(css).toMatch(/body\[data-vertical="generic"\] \.travel-audit-page \.audit-log-table-card\.card,[\s\S]*?\.audit-log-table-card\.card:hover\s*\{[^}]*transform:\s*none\s*!important[^}]*transition:\s*none\s*!important[^}]*box-shadow:\s*0 4px 15px rgba\(0, 0, 0, 0\.2\)[^}]*border-color:\s*var\(--border-color\)/s);
    expect(css).toMatch(/body\[data-vertical="generic"\] \.travel-audit-page \.audit-log-table-card\.card::before,[\s\S]*?\.audit-log-table-card\.card:hover::before\s*\{[^}]*display:\s*none\s*!important[^}]*content:\s*none\s*!important/s);
  });

  it('keeps Embed Allowlist cards stationary on hover', () => {
    expect(css).toMatch(/body\[data-vertical="generic"\] \[data-testid="embed-allowlist-page"\] > \.card,[\s\S]*?\[data-testid="embed-allowlist-page"\] > \.card:hover\s*\{[^}]*transform:\s*none\s*!important[^}]*transition:\s*none\s*!important[^}]*box-shadow:\s*0 4px 15px rgba\(0, 0, 0, 0\.2\)[^}]*border-color:\s*var\(--border-color\)/s);
    expect(css).toMatch(/body\[data-vertical="generic"\] \[data-testid="embed-allowlist-page"\] > \.card::before,[\s\S]*?\[data-testid="embed-allowlist-page"\] > \.card:hover::before\s*\{[^}]*display:\s*none\s*!important[^}]*content:\s*none\s*!important/s);
  });

  it('keeps the Generic Embed Allowlist page from creating a bottom scrollbar', () => {
    expect(declarationsFor(
      'body[data-vertical="generic"] [data-testid="embed-allowlist-page"]',
    )).toMatchObject({
      'box-sizing': 'border-box',
      width: '100%',
      'max-width': '100%',
      'overflow-x': 'hidden !important',
    });
  });

  it('keeps the Generic Sandbox snapshots card stationary on hover', () => {
    expect(css).toMatch(/body\[data-vertical="generic"\] \.sandbox-snapshots-card\.card,[\s\S]*?\.sandbox-snapshots-card\.card:hover\s*\{[^}]*transform:\s*none\s*!important[^}]*transition:\s*none\s*!important[^}]*box-shadow:\s*0 4px 15px rgba\(0, 0, 0, 0\.2\)[^}]*border-color:\s*var\(--border-color\)/s);
    expect(css).toMatch(/body\[data-vertical="generic"\] \.sandbox-snapshots-card\.card::before,[\s\S]*?\.sandbox-snapshots-card\.card:hover::before\s*\{[^}]*display:\s*none\s*!important[^}]*content:\s*none\s*!important/s);
  });

  it('keeps Generic Sandbox modals opaque and stationary', () => {
    expect(css).toMatch(/body\[data-vertical="generic"\] \.sandbox-modal-backdrop,[\s\S]*?\.sandbox-modal-backdrop:hover\s*\{[^}]*opacity:\s*1\s*!important[^}]*backdrop-filter:\s*none\s*!important[^}]*transition:\s*none\s*!important/s);
    expect(css).toMatch(/body\[data-vertical="generic"\] \.sandbox-modal-card\.card,[\s\S]*?\.sandbox-modal-card\.card:hover\s*\{[^}]*opacity:\s*1\s*!important[^}]*transform:\s*none\s*!important[^}]*transition:\s*none\s*!important[^}]*background:\s*var\(--modal-bg, #fff\)\s*!important/s);
    expect(css).toMatch(/body\[data-vertical="generic"\] \.sandbox-modal-card\.card::before,[\s\S]*?\.sandbox-modal-card\.card:hover::before\s*\{[^}]*display:\s*none\s*!important[^}]*content:\s*none\s*!important/s);
  });
});
