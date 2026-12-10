import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import postcss from 'postcss';
import { describe, expect, it } from 'vitest';

const root = postcss.parse(
  readFileSync(resolve(process.cwd(), 'src/styles/viewport-density.css'), 'utf8'),
);
const staffSource = readFileSync(resolve(process.cwd(), 'src/pages/Staff.jsx'), 'utf8');

const normalized = (value) => String(value || '').replace(/\s+/g, ' ').trim();

function declarationsFor(selector, media) {
  const wantedSelector = normalized(selector);
  const wantedMedia = normalized(media);
  let match;

  root.walkRules((rule) => {
    if (normalized(rule.selector) !== wantedSelector) return;
    const parentMedia = rule.parent?.type === 'atrule' && rule.parent.name === 'media'
      ? normalized(rule.parent.params)
      : '';
    if (parentMedia !== wantedMedia) return;
    match = Object.fromEntries(
      rule.nodes
        .filter((node) => node.type === 'decl')
        .map((node) => [node.prop, `${node.value}${node.important ? ' !important' : ''}`]),
    );
  });

  return match;
}

describe('Generic CRM Staff short-screen layout', () => {
  it('keeps the search icon separate from a correctly encoded placeholder', () => {
    expect(staffSource).toContain('placeholder="Search by name or email…"');
    expect(staffSource).toContain('"staff-team-search staff-team-search--generic"');
    expect(declarationsFor(
      '.staff-team-search--generic',
      null,
    )).toMatchObject({
      display: 'flex !important',
      'align-items': 'center',
    });
    expect(declarationsFor(
      '.staff-team-search--generic > svg',
      null,
    )).toMatchObject({
      position: 'static !important',
      transform: 'none !important',
    });
    expect(declarationsFor(
      '.staff-team-search--generic > input.staff-search-input',
      null,
    )).toMatchObject({
      'padding-left': '0 !important',
      'text-indent': '0 !important',
      border: '0 !important',
    });
  });

  it('keeps the page fixed while the table owns both scroll directions on desktop laptops', () => {
    const media = '(min-width: 901px)';

    expect(declarationsFor(
      'body[data-vertical="generic"] .app-main > main.generic-page-content:has(.staff-directory-page--generic)',
      media,
    )).toMatchObject({
      'overflow-y': 'hidden !important',
    });

    expect(declarationsFor(
      'body[data-vertical="generic"] .staff-directory-page--generic',
      media,
    )).toMatchObject({
      display: 'flex',
      'flex-direction': 'column',
      'min-height': '0',
      overflow: 'hidden !important',
    });

    expect(declarationsFor(
      'body[data-vertical="generic"] .staff-directory-page--generic .staff-team-card',
      media,
    )).toMatchObject({
      display: 'flex',
      'flex-direction': 'column',
      flex: '1 1 auto',
      'min-height': '0',
    });

    expect(declarationsFor(
      'body[data-vertical="generic"] .staff-directory-page--generic .staff-team-table-scroll--generic',
      media,
    )).toMatchObject({
      flex: '1 1 auto',
      'min-height': '0',
      'max-height': 'none !important',
      'overflow-x': 'auto !important',
      'overflow-y': 'auto !important',
    });

    expect(declarationsFor(
      '.app-main > main:has(.staff-directory-page)',
      media,
    )).toBeUndefined();
  });
});
