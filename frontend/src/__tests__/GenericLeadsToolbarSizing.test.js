import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const LEADS_JSX = fs.readFileSync(
  path.resolve(__dirname, '../pages/Leads.jsx'),
  'utf8',
);
const WORKSPACE_CSS = fs.readFileSync(
  path.resolve(__dirname, '../components/LeadWorkspaceControls.css'),
  'utf8',
);

describe('Generic Leads toolbar sizing', () => {
  it('keeps the search field and filter trigger at 40px tall', () => {
    expect(LEADS_JSX).toMatch(/className=\{isGeneric \? "generic-leads-search-field"[\s\S]*?height: 40,/);
    expect(LEADS_JSX).toMatch(/buttonStyle=\{\{[\s\S]*?height: 40,[\s\S]*?boxSizing: "border-box"/);
    expect(WORKSPACE_CSS).toContain('.leads-page-root--generic .leads-controls-search > button');
  });

  it('matches selected-action buttons to the search and filter control height and text size', () => {
    expect(WORKSPACE_CSS).toContain('.leads-page-root--generic .lead-selection-bar--inline > button');
    expect(WORKSPACE_CSS).toContain('.leads-page-root--generic .lead-selection-bar--inline .lead-selection-picker');
    expect(WORKSPACE_CSS).toContain('height: 40px;');
    expect(WORKSPACE_CSS).toContain('min-height: 40px;');
    expect(WORKSPACE_CSS).toContain('font-size: 0.85rem;');
  });
});
