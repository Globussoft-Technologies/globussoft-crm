# Generic Web Form Name Validation Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Prevent Generic CRM web forms from being saved or autosaved with an empty or whitespace-only name.

**Architecture:** Validate the current form snapshot in the shared frontend save boundary so both autosave and manual save are covered. Add a Generic-only backend validation in `PUT /api/forms/:id` as a persistence safeguard; existing create validation remains unchanged.

**Tech Stack:** React, Vitest/React Testing Library, Express, Supertest, Prisma mocks.

**Spec:** `docs/superpowers/specs/2026-12-04-generic-web-form-name-validation-design.md`

## Global Constraints

- Generic CRM only; do not alter Wellness or Travel behavior.
- Blank means missing, empty, or whitespace-only after trimming.
- Do not change form creation defaults, fields, routing, styling, or unrelated save behavior.
- Follow the repository TDD convention: write and run the failing regression test before production code.

## Review Focus

- Generic autosave after the name is cleared: no PUT and the draft remains unsaved/error.
- Generic manual Save after the name is cleared: no PUT and `Form name is required` is shown.
- Generic API rename to whitespace: 400 `NAME_REQUIRED` and no update.
- Travel API rename behavior: existing behavior remains unchanged.

### Task 1: Frontend generic builder validation

**Files:**
- Modify: `frontend/src/__tests__/WebFormsPage.test.jsx`
- Modify: `frontend/src/pages/WebForms.jsx:10575-10612`

**Interfaces:**
- Consumes: `selectedFormRef.current`, `formScope`, `saveForm({ mode })`.
- Produces: no network save for blank Generic names; manual mode notifies `Form name is required`.

- [ ] **Step 1: Write failing tests** for whitespace-only Generic autosave and manual save. Assert no `/api/forms/:id` PUT, the autosave error state, and the manual notification.
- [ ] **Step 2: Run the focused tests** and confirm they fail because `saveForm` currently permits blank names.
- [ ] **Step 3: Add the minimal Generic-only name guard** immediately after the form snapshot/id check and before duplicate-name or network logic. Keep dirty/error state for autosave; notify only for manual mode.
- [ ] **Step 4: Run the focused WebForms page tests** and confirm the new tests plus the existing file pass.

### Task 2: Generic API rename validation

**Files:**
- Modify: `backend/test/routes/web_forms.test.js` (or the existing web-form route test file if named differently)
- Modify: `backend/routes/web_forms.js:3148-3165`

**Interfaces:**
- Consumes: resolved `scope` from `requestedScope(req)` and the existing `body.name` update branch.
- Produces: `400 { error: "name is required", code: "NAME_REQUIRED" }` for blank Generic renames; all other update behavior unchanged.

- [ ] **Step 1: Add a failing route test** for a whitespace-only Generic rename, asserting 400 `NAME_REQUIRED` and no Prisma update.
- [ ] **Step 2: Run that focused backend test** and confirm it fails because the route currently constructs `data.name = ""`.
- [ ] **Step 3: Add the Generic-only guard** after trimming `body.name` and before duplicate lookup; leave Travel behavior as-is.
- [ ] **Step 4: Run the focused backend route test** and confirm it passes.

### Task 3: Verification

- [ ] **Step 1:** Run the complete frontend unit-test command.
- [ ] **Step 2:** Run the complete backend unit-test command.
- [ ] **Step 3:** Run frontend lint and backend lint for changed files or the project lint commands.
- [ ] **Step 4:** Review `git diff` and confirm only the requested Generic validation plus tests/design/plan changed.
