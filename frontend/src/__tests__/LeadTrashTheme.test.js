import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const LEAD_TRASH_CSS = fs.readFileSync(
  path.resolve(__dirname, '../pages/LeadTrash.css'),
  'utf8',
);

describe('Lead Trash theme styles', () => {
  it('uses dark theme surfaces and readable text for the table and pinned columns', () => {
    expect(LEAD_TRASH_CSS).toContain('html[data-theme="dark"] .lead-trash-card');
    expect(LEAD_TRASH_CSS).toContain('background: var(--modal-bg, var(--surface-muted))');
    expect(LEAD_TRASH_CSS).toContain('html[data-theme="dark"] .lead-trash-table tbody tr td { background: var(--modal-bg, var(--surface-muted)); color: var(--text-primary); }');
    expect(LEAD_TRASH_CSS).toContain('html[data-theme="dark"] .lead-trash-table th:first-child');
    expect(LEAD_TRASH_CSS).toContain('html[data-theme="dark"] .lead-trash-table th:last-child');
    expect(LEAD_TRASH_CSS).toContain('html[data-theme="dark"] .lead-trash-group-child td');
    expect(LEAD_TRASH_CSS).not.toContain('html[data-theme="dark"] .lead-trash-table tbody tr td { background: #fff');
  });

  it('keeps search, date and pagination controls legible in dark mode', () => {
    expect(LEAD_TRASH_CSS).toContain('html[data-theme="dark"] .lead-trash-search');
    expect(LEAD_TRASH_CSS).toContain('html[data-theme="dark"] .lead-trash-date-filter');
    expect(LEAD_TRASH_CSS).toContain('html[data-theme="dark"] .lead-trash-pagination select');
    expect(LEAD_TRASH_CSS).toContain('background: var(--input-bg, var(--surface-muted))');
    expect(LEAD_TRASH_CSS).toContain('color: var(--text-primary);');
  });
});
