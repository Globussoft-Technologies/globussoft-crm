# Dashboard Bar Labels Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Keep Dashboard bar-chart category labels visible and responsive at all card sizes without changing chart functionality.

**Architecture:** Preserve the existing `DashboardBarList` custom renderers. Add explicit responsive sizing contracts for the status-chart label track and funnel-chart label/bar split, with scoped CSS only where existing inline styles need to be reinforced.

**Tech Stack:** React, inline styles, scoped CSS, Vitest source-contract tests.

**Spec:** `docs/superpowers/specs/2026-12-03-dashboard-bar-labels-design.md`

## Global Constraints

- Preserve existing chart data, values, colors, tooltips, and dashboard functionality.
- Preserve unrelated user changes already in the worktree.
- No new dependencies.

## Review Focus

- Narrow cards: labels remain present without forcing horizontal overflow.
- Long labels: text wraps or clips within its assigned area and remains inspectable via title.
- Tall/short resized cards: status labels retain a dedicated visible track.
- Multiple bars: each category stays associated with its own bar.

### Task 1: Responsive label layout regression and implementation

**Files:**
- Modify: `frontend/src/__tests__/Dashboard.test.jsx`
- Modify: `frontend/src/pages/Dashboard.jsx`
- Modify: `frontend/src/pages/Dashboard.css`

- [ ] Write a failing source-contract test asserting that status columns reserve a non-collapsible label row and funnel rows reserve a responsive label area while allowing the bar area to shrink.
- [ ] Run the focused Dashboard test and confirm it fails because the new layout contracts are absent.
- [ ] Implement only the label sizing/overflow changes in `DashboardBarList` and the scoped Dashboard CSS.
- [ ] Run the focused Dashboard test and confirm it passes.
- [ ] Run the frontend build to verify the changed JSX/CSS compiles.
