import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const FILTER_PANEL_CSS = fs.readFileSync(
  path.resolve(__dirname, '../components/FilterPanel.css'),
  'utf8',
);
const redesignStart = FILTER_PANEL_CSS.indexOf('/* Leads drawer redesign:');
const redesignEnd = FILTER_PANEL_CSS.indexOf('@media (prefers-reduced-motion: reduce)', redesignStart);
const LEADS_FILTER_THEME_CSS = FILTER_PANEL_CSS.slice(redesignStart, redesignEnd);

describe('Leads filter drawer theme styles', () => {
  it('uses theme surfaces and text colors for filter content', () => {
    expect(LEADS_FILTER_THEME_CSS).toContain(
      '--filter-surface: var(--modal-bg, var(--surface-color, #fff));',
    );
    expect(LEADS_FILTER_THEME_CSS).toContain('--filter-ink: var(--text-primary');
    expect(LEADS_FILTER_THEME_CSS).toContain('--filter-muted: var(--text-secondary');
    expect(LEADS_FILTER_THEME_CSS).toContain('background: var(--filter-surface);');
    expect(LEADS_FILTER_THEME_CSS).toContain('background: var(--filter-control-surface) !important;');
  });

  it('sets a matching native control color scheme for both themes', () => {
    expect(LEADS_FILTER_THEME_CSS).toContain('html[data-theme="dark"] .filter-panel-drawer--freshsales.filter-panel-leads-redesign');
    expect(LEADS_FILTER_THEME_CSS).toContain('color-scheme: dark;');
    expect(LEADS_FILTER_THEME_CSS).toContain('html[data-theme="light"] .filter-panel-drawer--freshsales.filter-panel-leads-redesign');
    expect(LEADS_FILTER_THEME_CSS).toContain('color-scheme: light;');
  });

  it('does not paint filter cards with a hard-coded white background', () => {
    const hardCodedWhiteSurfaces = [...LEADS_FILTER_THEME_CSS.matchAll(/(?:background|background-color)\s*:\s*([^;]+);/g)]
      .map(([, value]) => value.trim())
      .filter((value) => /^#(?:fff|ffffff)\b/i.test(value));

    expect(hardCodedWhiteSurfaces).toEqual([]);
  });
});
