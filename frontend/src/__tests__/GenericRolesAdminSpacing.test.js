import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import postcss from 'postcss';
import { describe, expect, it } from 'vitest';

const cssRoot = postcss.parse(readFileSync(resolve(process.cwd(), 'src/index.css'), 'utf8'));
const rolesAdminSource = readFileSync(resolve(process.cwd(), 'src/pages/RolesAdmin.jsx'), 'utf8');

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

describe('Generic CRM Roles & Permissions spacing', () => {
  it('matches Leads with one equal shell inset on every side', () => {
    expect(rolesAdminSource).toContain('roles-admin-page--generic');
    expect(declarationsFor(
      'body[data-vertical="generic"] .app-main > main.generic-page-content:has(.roles-admin-page--generic)',
    )).toMatchObject({
      'box-sizing': 'border-box',
      padding: '1rem !important',
    });
    expect(declarationsFor(
      'body[data-vertical="generic"] .roles-admin-page--generic',
    )).toMatchObject({
      padding: '0 !important',
    });
  });
});
