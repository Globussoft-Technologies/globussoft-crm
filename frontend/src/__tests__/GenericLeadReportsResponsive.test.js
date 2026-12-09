import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import postcss from 'postcss';
import { describe, expect, it } from 'vitest';

const root = postcss.parse(readFileSync(resolve(process.cwd(), 'src/index.css'), 'utf8'));

function normalized(value) {
  return String(value || '').replace(/\s+/g, ' ').trim();
}

function declarationsFor(selector, media = null) {
  const wantedSelector = normalized(selector);
  const wantedMedia = media && normalized(media);
  let match;

  root.walkRules((rule) => {
    if (normalized(rule.selector) !== wantedSelector) return;
    const parentMedia = rule.parent?.type === 'atrule' && rule.parent.name === 'media'
      ? normalized(rule.parent.params)
      : null;
    if (parentMedia !== wantedMedia) return;
    match = Object.fromEntries(
      rule.nodes
        .filter((node) => node.type === 'decl')
        .map((node) => [node.prop, `${node.value}${node.important ? ' !important' : ''}`]),
    );
  });

  return match;
}

describe('Generic CRM Lead Reports responsive workspace', () => {
  it('keeps the route inside the fixed Generic main pane instead of creating page scrollbars', () => {
    expect(declarationsFor(
      'body[data-vertical="generic"] .app-main > main.generic-page-content:has(.lead-reports-page)',
    )).toMatchObject({
      padding: '1rem !important',
      'overflow-x': 'hidden !important',
      'overflow-y': 'hidden !important',
    });

    expect(declarationsFor(
      'body[data-vertical="generic"] .lead-reports-page',
    )).toMatchObject({
      height: '100%',
      'min-height': '0',
      padding: '0',
      gap: 'clamp(0.5rem, 1.25vh, 0.75rem)',
      overflow: 'hidden',
    });
  });

  it('lets the overview workspace and chart shrink to the available viewport height', () => {
    expect(declarationsFor(
      'body[data-vertical="generic"] .lead-reports-page__sections',
    )).toMatchObject({
      flex: '1 1 auto',
      'min-height': '0',
      overflow: 'hidden',
    });
    expect(declarationsFor(
      'body[data-vertical="generic"] .lead-reports-page__overview-workspace',
    )).toMatchObject({
      height: '100%',
      'min-height': '0',
      overflow: 'hidden',
    });
    expect(declarationsFor(
      'body[data-vertical="generic"] .lead-reports-page__overview-workspace .lead-reports-page__chart',
    )).toMatchObject({
      flex: '1 1 auto',
      height: 'auto !important',
      'min-height': '180px',
    });
  });

  it('uses a compact contained metric strip at tablet and phone widths', () => {
    expect(declarationsFor(
      'body[data-vertical="generic"] .lead-reports-page__overview-workspace',
      '(max-width: 820px)',
    )).toMatchObject({
      'grid-template-columns': 'minmax(0, 1fr)',
      'grid-template-rows': 'auto minmax(0, 1fr)',
    });
    expect(declarationsFor(
      'body[data-vertical="generic"] .lead-reports-page__metric-list',
      '(max-width: 820px)',
    )).toMatchObject({
      display: 'flex',
      'flex-direction': 'row',
      'overflow-x': 'auto',
      'overflow-y': 'hidden',
    });
    expect(declarationsFor(
      'body[data-vertical="generic"] .lead-reports-page__metric-button',
      '(max-width: 820px)',
    )).toMatchObject({
      flex: '0 0 auto',
      width: 'auto',
    });
    expect(declarationsFor(
      'body[data-vertical="generic"] .lead-reports-page__header',
      '(max-width: 520px)',
    )).toMatchObject({
      display: 'grid',
      'grid-template-columns': 'minmax(0, 1fr)',
    });
  });

  it('switches short screens to a landscape-efficient workspace without clipping the chart', () => {
    expect(declarationsFor(
      'body[data-vertical="generic"] .lead-reports-page__overview-workspace',
      '(max-height: 500px) and (min-width: 521px)',
    )).toMatchObject({
      'grid-template-columns': 'minmax(160px, 210px) minmax(0, 1fr)',
      'grid-template-rows': 'minmax(0, 1fr)',
    });
    expect(declarationsFor(
      'body[data-vertical="generic"] .lead-reports-page__query-builder',
      '(max-height: 500px) and (min-width: 521px)',
    )).toMatchObject({
      display: 'flex',
      'flex-direction': 'column',
      'overflow-y': 'auto',
    });
    expect(declarationsFor(
      'body[data-vertical="generic"] .lead-reports-page__overview-workspace .lead-reports-page__chart',
      '(max-height: 620px)',
    )).toMatchObject({
      'min-height': '80px',
    });
    expect(declarationsFor(
      'body[data-vertical="generic"] .lead-reports-page__panel-sub',
      '(max-height: 500px)',
    )).toMatchObject({
      display: 'none',
    });
  });

  it('does not apply the viewport lock to wellness or travel report pages', () => {
    const routeLockSelectors = [];
    root.walkRules((rule) => {
      if (rule.nodes.some((node) => node.type === 'decl' && node.prop === 'height' && node.value === '100%')
        && rule.selector.includes('lead-reports-page')) {
        routeLockSelectors.push(normalized(rule.selector));
      }
    });

    expect(routeLockSelectors).toContain('body[data-vertical="generic"] .lead-reports-page');
    expect(routeLockSelectors.some((selector) => /data-vertical="(?:wellness|travel)"/.test(selector))).toBe(false);
  });
});
