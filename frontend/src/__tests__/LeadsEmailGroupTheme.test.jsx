import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const LEADS_CSS = fs.readFileSync(
  path.resolve(__dirname, '../pages/Leads.css'),
  'utf8',
);

describe('expanded lead group theme styles', () => {
  it('uses theme surfaces and readable text for expanded child rows', () => {
    const childRowRule = LEADS_CSS.match(/\.leads-email-group-child td\s*\{([^}]*)\}/)?.[1] || '';

    expect(childRowRule).toContain('var(--modal-bg, var(--surface-color, #fff))');
    expect(childRowRule).toContain('color: var(--text-primary) !important;');
    expect(childRowRule).not.toContain('#f5f2ff');
  });

  it('keeps the email-group count control theme-aware', () => {
    const toggleRule = LEADS_CSS.match(/\.leads-email-group-toggle\s*\{([^}]*)\}/)?.[1] || '';

    expect(toggleRule).toContain('var(--modal-bg, var(--surface-color, #fff))');
    expect(toggleRule).toContain('color: var(--accent-color, #5149f3);');
  });
});
