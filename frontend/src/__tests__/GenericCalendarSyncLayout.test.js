import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import postcss from 'postcss';
import { describe, expect, it } from 'vitest';

const cssRoot = postcss.parse(readFileSync(resolve(process.cwd(), 'src/index.css'), 'utf8'));
const calendarSyncSource = readFileSync(resolve(process.cwd(), 'src/pages/CalendarSync.jsx'), 'utf8');

function normalized(value) {
  return String(value || '').replace(/\s+/g, ' ').trim();
}

function declarationsFor(selector) {
  const wantedSelector = normalized(selector);
  let match;

  cssRoot.walkRules((rule) => {
    if (normalized(rule.selector) !== wantedSelector) return;
    match = Object.fromEntries(
      rule.nodes
        .filter((node) => node.type === 'decl')
        .map((node) => [node.prop, `${node.value}${node.important ? ' !important' : ''}`]),
    );
  });

  return match;
}

describe('Generic CRM Calendar Sync layout', () => {
  it('matches Leads with one equal shell inset on every side', () => {
    expect(calendarSyncSource).toContain('calendar-sync-page--generic');
    expect(declarationsFor(
      'body[data-vertical="generic"] .app-main > main.generic-page-content:has(.calendar-sync-page--generic)',
    )).toMatchObject({
      'box-sizing': 'border-box',
      padding: '1rem !important',
    });
    expect(declarationsFor(
      'body[data-vertical="generic"] .calendar-sync-page--generic',
    )).toMatchObject({
      padding: '0 !important',
    });
  });

  it('keeps the three generic Calendar Sync content cards stationary on hover', () => {
    expect(calendarSyncSource.match(/className="card calendar-sync-main-card"/g)).toHaveLength(2);
    expect(declarationsFor(
      'body[data-vertical="generic"] .calendar-sync-page--generic .calendar-sync-main-card.card:hover',
    )).toMatchObject({
      transform: 'none !important',
      'border-color': 'var(--border-color) !important',
    });
    expect(declarationsFor(
      'body[data-vertical="generic"] .calendar-sync-page--generic .calendar-sync-main-card.card:hover::before',
    )).toMatchObject({
      display: 'none',
      content: 'none',
    });
  });
});
