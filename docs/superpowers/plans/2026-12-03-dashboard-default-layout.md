# Dashboard Default Layout Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Add a fixed Generic CRM dashboard Default mode that shows each widget in its all-time view while preserving customized layout settings independently.

**Architecture:** Keep the existing server-backed customization and local card layout persistence intact. Add a separate `dashboardViewMode` state with `default` and `custom` values; Default mode uses the fixed baseline widget order and one `all` preset, while Custom mode uses the existing saved/draft configuration. Returning to Default changes only the active view and resets transient card placement, never deleting customization data.

**Tech Stack:** React 18, Vite, Vitest, React Testing Library, browser localStorage.

**Spec:** `docs/superpowers/specs/2026-12-03-dashboard-default-layout-design.md`

## Global Constraints

- Do not change date-range controls or API data aggregation.
- Do not change non-Generic dashboard verticals.
- Do not remove or overwrite a user’s saved customized layout.
- Add frontend regression coverage for the new mode behavior.

## Review Focus

- First load with an existing customized layout must still show the fixed Default mode.
- Default mode must render one all-time div per default widget, not saved custom date presets.
- Entering customization must reveal the existing custom draft without mutating Default mode.
- Returning to Default must preserve the saved custom layout for a later return to Custom.
- Non-Generic dashboards must retain their current rendering path.

### Task 1: Pin default/custom mode behavior

**Files:**
- Modify: `frontend/src/__tests__/Dashboard.test.jsx`
- Reference: `frontend/src/pages/Dashboard.jsx`

**Interfaces:**
- Produces test expectations for `dashboardViewMode`, Default-mode all-time rendering, and non-destructive `Use default layout` behavior.

- [ ] **Step 1: Write the failing source-contract tests**

  Add tests that require: an explicit default/custom mode state; a fixed default widget definition; a `Use default layout` control; Default mode forcing `['all']`; and switching back to Custom without removing the saved customization key.

- [ ] **Step 2: Run the focused tests and verify they fail for the missing behavior**

  Run: `npm run test -- --run src/__tests__/Dashboard.test.jsx` from `frontend`.

  Expected: the new assertions fail because the mode state and default-layout action do not exist.

### Task 2: Implement the independent fixed Default mode

**Files:**
- Modify: `frontend/src/pages/Dashboard.jsx`

**Interfaces:**
- Consumes: current `configuredWidgets`, `customLayout`, `isLayoutEditing`, `DashboardMasonryGrid`, and Generic CRM widget render branches.
- Produces: `dashboardViewMode` state, fixed default widget/preset selection, and `Use default layout` / `Customize` transitions.

- [ ] **Step 1: Add the fixed Default-mode definition and state**

  Define the baseline Generic CRM widget keys in their established dashboard order. Initialize Generic CRM in `default` mode; retain existing mode behavior for other verticals.

- [ ] **Step 2: Route widget visibility, ordering, and date presets through the active mode**

  In Default mode, use the baseline widget set/order and return `['all']` from the panel preset resolver. In Custom mode, preserve the current `configuredWidgets`/`customLayout` behavior. Keep card order/size customization inactive in Default mode.

- [ ] **Step 3: Add the mode controls without changing existing customization persistence**

  Keep the existing `Customize` action as the entry to Custom mode. Add `Use default layout` while Custom mode is active; it should close editing, clear only transient draft state, increment the existing layout reset version, and leave the customization local-storage draft/server data untouched. Add a way to re-enter Custom mode so the saved customization remains available.

- [ ] **Step 4: Run the focused tests and fix only regressions caused by this change**

  Run: `npm run test -- --run src/__tests__/Dashboard.test.jsx` from `frontend`.

  Expected: all Dashboard tests pass, including the new mode tests.

### Task 3: Verify the frontend artifact

**Files:**
- Modify: none

- [ ] **Step 1: Run frontend lint for the changed page and tests**

  Run: `npm run lint -- --quiet` from `frontend`.

- [ ] **Step 2: Run the frontend production build**

  Run: `npm run build` from `frontend`.

- [ ] **Step 3: Review the diff for scope**

  Confirm only the design/plan docs, Dashboard implementation, and Dashboard tests changed; confirm no customization storage is removed when selecting Default.
