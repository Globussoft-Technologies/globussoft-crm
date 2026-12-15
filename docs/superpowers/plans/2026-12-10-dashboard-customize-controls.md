# Dashboard Customize Controls Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Show the dashboard layout toggle only outside customize mode and show the three editing controls only inside customize mode.

**Architecture:** Reuse `isLayoutEditing` in `frontend/src/pages/Dashboard.jsx` to conditionally render the existing control groups. Add source-level regression assertions to the existing dashboard test suite.

**Tech Stack:** React, Vitest, Testing Library.

**Spec:** `docs/superpowers/specs/2026-12-10-dashboard-customize-controls-design.md`

## Global Constraints

- Preserve existing dashboard handlers, labels, accessibility attributes, and styling.
- Keep edits scoped to the dashboard component and its focused test.
- Do not alter layout persistence or API behavior.

## Review Focus

- Normal mode must retain the two-option layout toggle.
- Customize mode must render all three icon controls and no layout toggle.
- Save and close paths must continue to clear `isLayoutEditing`, restoring the toggle.

### Task 1: Gate dashboard header controls by editing mode

**Files:**
- Modify: `frontend/src/pages/Dashboard.jsx` (dashboard header actions)
- Test: `frontend/src/__tests__/Dashboard.test.jsx`

- [ ] Write failing source assertions that the layout toggle is conditional on `!isLayoutEditing` while the three icon controls remain conditional on `isLayoutEditing`.
- [ ] Run the focused dashboard test and verify the new assertions fail against the current markup.
- [ ] Wrap the existing layout toggle in the normal-mode condition without changing its buttons or handlers.
- [ ] Keep the existing three editing controls under the editing-mode condition.
- [ ] Run the focused dashboard test and verify it passes.
- [ ] Run the frontend lint check for the changed component/test and inspect the diff.
