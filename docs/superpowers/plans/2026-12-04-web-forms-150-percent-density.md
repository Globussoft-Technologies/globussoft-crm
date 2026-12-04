# Web Forms 150% Density Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Reduce Generic CRM web-form card titles at 150% browser zoom and use the empty space above the build footer.

**Architecture:** Adjust `.wf-library-card-title` through the named `generic-main` container rather than detecting browser zoom, so the sidebar-reduced content width is measured correctly. Focused regression tests pin the title-only scope and both sources of unused bottom space.

**Tech Stack:** React 18, CSS media queries, Vitest, jsdom

**Spec:** `docs/superpowers/specs/2026-12-04-web-forms-150-percent-density-design.md`

## Global Constraints

- Preserve browser zoom and accessibility behavior.
- Scope the production change to `.wf-library-card-title` under `@container generic-main (max-width: 1199px)`.
- Scope the height change to the Generic page and wrapper only while `.wf-library-page-header` is present, retaining `0.5rem` page padding and zero wrapper bottom padding.
- Keep page headings, descriptions, metadata, status pills, and action controls unchanged.
- Preserve the existing uncommitted edits in all touched files.
- Add no dependencies.

## Review Focus

- At widths above 1199 CSS pixels, the existing desktop typography must remain unchanged.
- At compact desktop widths, card titles must use `0.70rem`.
- Descriptions, metadata, status pills, and action buttons must retain their current values.
- Mobile card stacking below existing container breakpoints must remain unchanged.
- Wellness and travel pages must not inherit these Generic CRM overrides.
- Builder mode must retain its existing page spacing.

---

### Task 1: Compact Web Forms typography

**Files:**
- Modify: `frontend/src/pages/WebForms.jsx:14785-14790`
- Test: `frontend/src/__tests__/WebFormsPage.test.jsx`

**Interfaces:**
- Consumes: Existing `.wf-library-card-title` class and its `@media (max-width: 1199px)` Generic CRM rule.
- Produces: A title-only compact size of `0.70rem`.

- [ ] **Step 1: Write the failing regression test**

Add a test named `uses a smaller card title in the compact Web Forms layout` that verifies the component's compact Generic CRM rule sets `.wf-library-card-title` to `0.70rem` and does not include description, metadata, status, or action selectors in that declaration.

- [ ] **Step 2: Run the focused test and verify RED**

Run: `npm run test -- --run src/__tests__/WebFormsPage.test.jsx`

Expected: FAIL because the current compact title is `0.78rem`.

- [ ] **Step 3: Implement the minimal CSS change**

Change only the compact `.wf-library-card-title` font size from `0.78rem` to `0.70rem`. Do not change any other typography, layout breakpoint, or browser zoom behavior.

- [ ] **Step 4: Run the focused test and verify GREEN**

Run: `npm run test -- --run src/__tests__/WebFormsPage.test.jsx`

Expected: PASS.

- [ ] **Step 5: Verify frontend regressions and build**

Run: `npm run build`

Expected: Vite completes a production build.

- [ ] **Step 6: Review the final diff**

Confirm only the new documentation, regression assertion, and compact Web Forms card-title value were added by this task, with all pre-existing uncommitted edits preserved.

### Task 2: Use the available library height

**Files:**
- Modify: `frontend/src/pages/WebForms.jsx:14195-14205`
- Test: `frontend/src/__tests__/WebFormsPage.test.jsx`

**Interfaces:**
- Consumes: Existing library-mode `:has(> .web-form-builder > .wf-library-page-header)` page selector and flexible library rows.
- Produces: A library-only page bottom inset of `0.5rem`, allowing the panel to grow while leaving the build footer unobstructed.

- [ ] **Step 1: Write a failing layout regression test**

Render Web Forms inside the real `.app-main > main.generic-page-content` structure and assert library mode computes a `0.5rem` bottom inset without applying the rule to the panel or builder controls.

- [ ] **Step 2: Run the focused test and verify RED**

Run: `npm run test -- --run src/__tests__/WebFormsPage.test.jsx -t "uses the available space above the build footer"`

Expected: FAIL because the library-mode main pane still inherits the shared large responsive bottom inset.

- [ ] **Step 3: Implement the minimal layout change**

Add `padding-bottom: 0.5rem !important` to the existing library-mode Generic main-pane selector. Do not change fixed heights, footer positioning, builder mode, or other verticals.

- [ ] **Step 4: Run the focused test and verify GREEN**

Run the same focused command and expect PASS.

- [ ] **Step 5: Run the production build and review the scoped diff**

Run: `npm run build`

Expected: Vite completes a production build; the only production changes are the compact card-title value and library-mode bottom inset.

