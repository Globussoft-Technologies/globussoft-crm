import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import postcss from 'postcss';
import { describe, expect, it } from 'vitest';

const root = postcss.parse(readFileSync(resolve(process.cwd(), 'src/index.css'), 'utf8'));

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

describe('Generic CRM Landing Sites spacing', () => {
  it('matches the Leads page with one equal shell inset on every side', () => {
    expect(declarationsFor(
      'body[data-vertical="generic"] .app-main > main.generic-page-content:has(.landing-sites-page--generic)',
    )).toMatchObject({
      padding: '1rem !important',
    });

    expect(declarationsFor(
      'body[data-vertical="generic"] .landing-sites-page--generic',
    )).toMatchObject({
      padding: '0 !important',
    });
  });

  it('keeps only the Generic CRM header controls at the heading text height', () => {
    expect(declarationsFor(
      'body[data-vertical="generic"] .app-main > main.generic-page-content > .landing-sites-page--generic.landing-sites-page--generic .landing-sites-page__header-actions > button.landing-sites-page__header-control',
    )).toMatchObject({
      height: '28px !important',
      'min-height': '28px !important',
    });

    expect(declarationsFor(
      'body[data-vertical="generic"] .app-main > main.generic-page-content > .landing-sites-page--generic.landing-sites-page--generic .landing-sites-page__header-actions select.landing-sites-page__date-filter',
    )).toMatchObject({
      height: '28px !important',
      'min-height': '28px !important',
      border: '1px solid var(--border-color) !important',
      'box-shadow': 'none !important',
    });

    expect(declarationsFor(
      'body[data-vertical="generic"] .app-main > main.generic-page-content > .landing-sites-page--generic.landing-sites-page--generic .landing-sites-page__header-actions select.landing-sites-page__date-filter:is(:hover, :focus-visible)',
    )).toMatchObject({
      'border-color': 'var(--primary-color, var(--accent-color)) !important',
      'box-shadow': '0 0 0 3px color-mix(in srgb, var(--primary-color, var(--accent-color)) 14%, transparent) !important',
    });
  });
});
