import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import postcss from 'postcss';
import { describe, expect, it } from 'vitest';

const root = postcss.parse(
  readFileSync(resolve(process.cwd(), 'src/index.css'), 'utf8'),
);
const source = readFileSync(resolve(process.cwd(), 'src/pages/Tasks.jsx'), 'utf8');

function normalized(value) {
  return String(value || '').replace(/\s+/g, ' ').trim();
}

function declarationsFor(selector) {
  const wantedSelector = normalized(selector);
  let match;

  root.walkRules((rule) => {
    if (rule.parent.type !== 'root' || normalized(rule.selector) !== wantedSelector) return;
    match = Object.fromEntries(
      rule.nodes
        .filter((node) => node.type === 'decl')
        .map((node) => [node.prop, `${node.value}${node.important ? ' !important' : ''}`]),
    );
  });

  return match;
}

describe('Generic CRM Agent Task Queue layout', () => {
  it('wraps task stats and filters so none are clipped', () => {
    expect(declarationsFor(
      'body[data-vertical="generic"] .tasks-controls-row--generic',
    )).toMatchObject({
      display: 'flex',
      'flex-wrap': 'wrap',
      overflow: 'visible',
    });

    expect(declarationsFor(
      'body[data-vertical="generic"] .tasks-summary-chips--generic',
    )).toMatchObject({
      display: 'flex',
      'flex-wrap': 'wrap',
      flex: '1 1 780px',
      'min-width': '0',
    });

    expect(declarationsFor(
      'body[data-vertical="generic"] .tasks-summary-chips--generic > .compact-stat-chip',
    )).toMatchObject({ flex: '0 0 auto', 'min-width': 'max-content' });

    expect(declarationsFor(
      'body[data-vertical="generic"] .tasks-filterbar--generic',
    )).toMatchObject({
      'flex-wrap': 'wrap',
      'margin-left': 'auto',
      'justify-content': 'flex-end',
      gap: '0.4rem',
    });

    expect(declarationsFor(
      'body[data-vertical="generic"] .tasks-filterbar--generic .input-field',
    )).toMatchObject({ 'box-sizing': 'border-box', 'min-width': '0' });
  });

  it('hides the Generic CRM task-details body scrollbar', () => {
    expect(declarationsFor('.generic-task-details-dialog')).toMatchObject({
      overflow: 'hidden !important',
      'overflow-y': 'hidden !important',
      'scrollbar-gutter': 'auto !important',
    });
    expect(declarationsFor(
      '.generic-task-details-body',
    )).toMatchObject({
      'scrollbar-width': 'none !important',
      'scrollbar-gutter': 'auto !important',
      '-ms-overflow-style': 'none !important',
    });
    expect(declarationsFor(
      '.generic-task-details-body::-webkit-scrollbar',
    )).toMatchObject({
      display: 'none !important',
      width: '0 !important',
      height: '0 !important',
    });
  });

  it('keeps the rule modal header and footer fixed without card hover motion', () => {
    expect(source).toContain('className="task-rules-modal__header"');
    expect(source).toContain('className="task-rules-modal__body"');
    expect(source).toContain('className="task-rules-modal__footer"');
    expect(declarationsFor('body[data-vertical="generic"] .task-rules-modal'))
      .toMatchObject({ display: 'flex', 'flex-direction': 'column', overflow: 'hidden', transform: 'none' });
    expect(declarationsFor('body[data-vertical="generic"] .task-rules-modal__body'))
      .toMatchObject({ flex: '1 1 auto', 'min-height': '0', 'overflow-y': 'auto' });
    expect(declarationsFor('body[data-vertical="generic"] .task-rules-modal:hover'))
      .toMatchObject({ transform: 'none' });
  });

  it('keeps the completed-log modal stationary without the shared card shimmer', () => {
    expect(source).toContain('className="card task-history-modal"');
    expect(declarationsFor('body[data-vertical="generic"] .task-history-modal.card:hover'))
      .toMatchObject({ transform: 'none', 'border-color': 'var(--border-color)' });
    expect(declarationsFor('body[data-vertical="generic"] .task-history-modal.card:hover::before'))
      .toMatchObject({ display: 'none', content: 'none' });
  });
});
