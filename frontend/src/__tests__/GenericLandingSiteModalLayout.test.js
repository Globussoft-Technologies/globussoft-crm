import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import postcss from 'postcss';
import { describe, expect, it } from 'vitest';

const root = postcss.parse(readFileSync(resolve(process.cwd(), 'src/index.css'), 'utf8'));

function declarationsFor(selector) {
  const wanted = selector.replace(/\s+/g, ' ').trim();
  let match;
  root.walkRules((rule) => {
    if (rule.selector.replace(/\s+/g, ' ').trim() !== wanted) return;
    match = Object.fromEntries(rule.nodes
      .filter((node) => node.type === 'decl')
      .map((node) => [node.prop, `${node.value}${node.important ? ' !important' : ''}`]));
  });
  return match;
}

describe('Generic CRM Landing Site generate modal', () => {
  it('fixes the header and footer around a scrolling form body', () => {
    expect(declarationsFor(
      'body[data-vertical="generic"] .landing-site-generate-modal--generic',
    )).toMatchObject({
      display: 'flex',
      'flex-direction': 'column',
      overflow: 'hidden !important',
    });
    expect(declarationsFor(
      'body[data-vertical="generic"] .landing-site-generate-modal--generic .landing-site-generate-modal__header',
    )).toMatchObject({ flex: '0 0 auto' });
    expect(declarationsFor(
      'body[data-vertical="generic"] .landing-site-generate-modal--generic .landing-site-generate-modal__body',
    )).toMatchObject({
      flex: '1 1 auto',
      'min-height': '0',
      'overflow-y': 'auto',
    });
    expect(declarationsFor(
      'body[data-vertical="generic"] .landing-site-generate-modal--generic .landing-site-generate-modal__footer',
    )).toMatchObject({
      flex: '0 0 auto',
      'margin-top': '0 !important',
    });
  });
});
