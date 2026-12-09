import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import postcss from 'postcss';
import { describe, expect, it } from 'vitest';

const cssRoot = postcss.parse(readFileSync(resolve(process.cwd(), 'src/index.css'), 'utf8'));
const agentReportsSource = readFileSync(
  resolve(process.cwd(), 'src/pages/AgentReports.jsx'),
  'utf8',
);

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

describe('Generic CRM Agent Reports table layout', () => {
  it('keeps the date and export controls at one shared height', () => {
    expect(declarationsFor(
      'body[data-vertical="generic"] .agent-reports-actions :is(input[type="date"], button)',
    )).toMatchObject({
      'box-sizing': 'border-box',
      height: '40px !important',
      'min-height': '40px !important',
    });
  });

  it('matches Leads with one equal shell inset on every side', () => {
    expect(declarationsFor(
      'body[data-vertical="generic"] .app-main > main.generic-page-content:has(.agent-reports-page)',
    )).toMatchObject({
      'box-sizing': 'border-box',
      padding: '1rem !important',
    });
    expect(declarationsFor(
      'body[data-vertical="generic"] .agent-reports-page',
    )).toMatchObject({
      padding: '0 !important',
    });
  });

  it('keeps the performance table stationary and removes row hover styling', () => {
    expect(agentReportsSource).not.toContain('className="table-row-hover"');
    expect(declarationsFor(
      'body[data-vertical="generic"] .agent-reports-table-card.card:hover',
    )).toMatchObject({
      transform: 'none',
      'border-color': 'var(--border-color)',
    });
    expect(declarationsFor(
      'body[data-vertical="generic"] .agent-reports-table-card.card:hover::before',
    )).toMatchObject({
      display: 'none',
      content: 'none',
    });
  });

  it('removes leaderboard card hover effects without suppressing the chart tooltip', () => {
    expect(agentReportsSource).toMatch(/<Tooltip[^/]*wrapperStyle=\{\{\s*zIndex:\s*9999/);
    expect(declarationsFor(
      'body[data-vertical="generic"] .agent-reports-leaderboard.card:hover',
    )).toMatchObject({
      transform: 'none',
      'box-shadow': '0 4px 15px rgba(0, 0, 0, 0.2)',
      'border-color': 'var(--border-color)',
    });
    expect(declarationsFor(
      'body[data-vertical="generic"] .agent-reports-leaderboard.card:hover::before',
    )).toMatchObject({
      display: 'none',
      content: 'none',
    });
  });
});
