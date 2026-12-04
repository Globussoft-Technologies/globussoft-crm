# Web-form Leads CSV Export Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Download every submission for the selected Generic CRM web form from the leads modal as CSV.

**Architecture:** Add a sibling export route before `/:id` that queries all submissions by tenant, generic scope, and form ID and returns a BOM-prefixed RFC-4180 CSV attachment. The modal performs an authenticated blob download from that route and adds one button without changing its existing data-loading flow.

**Tech Stack:** Express 4, Prisma, React 18, Vitest, Playwright.

**Spec:** `docs/superpowers/specs/2026-12-04-web-form-leads-csv-export-design.md`

## Global Constraints

- Export only the selected web form's submissions and never another tenant's data.
- Export all matching submissions, not only the modal's current page or search results.
- Do not change modal pagination, search, row behavior, or View in Leads.
- Do not create a git commit.

## Review Focus

- CSV values containing commas, quotes, CR, or LF must remain valid cells.
- Spreadsheet formula prefixes must not execute when the CSV is opened.
- Empty and file fields must serialize predictably.
- A duplicate form name must not broaden the export beyond the selected form ID.
- An invalid or cross-tenant form ID must return the existing canonical error behavior.

---

### Task 1: Tenant-scoped CSV endpoint

**Files:**
- Modify: `backend/routes/web_forms.js`
- Test: `e2e/tests/web-form-leads-api.spec.js`

**Interfaces:**
- Produces: `GET /api/forms/:id/leads/export.csv` returning a UTF-8 BOM-prefixed CSV attachment.

- [ ] Add a failing E2E assertion that the selected form export contains all of its submissions, excludes the sibling form, has CSV headers, and is an attachment.
- [ ] Run the focused Playwright spec and confirm the route is missing.
- [ ] Implement tenant/scope/form validation, all-submission lookup, safe CSV escaping, formula neutralization, dynamic headers, and attachment headers.
- [ ] Run the focused Playwright spec and confirm it passes.

### Task 2: Modal export action

**Files:**
- Modify: `frontend/src/components/WebFormLeadsModal.jsx`
- Test: `frontend/src/__tests__/WebFormLeadsModal.test.jsx`

**Interfaces:**
- Consumes: `GET /api/forms/:id/leads/export.csv` from Task 1.
- Produces: an `Export Leads` button that downloads the response blob and exposes an exporting state.

- [ ] Add a failing component test proving the button requests only the selected form export URL with authentication and triggers one blob download.
- [ ] Run the focused Vitest file and confirm the behavior is missing.
- [ ] Implement the authenticated download with disabled/exporting state, cleanup of the object URL, and local error display.
- [ ] Run the focused Vitest file and confirm it passes.

### Task 3: Verification

**Files:**
- Verify only; no additional production files.

- [ ] Run the backend syntax/lint checks for the route.
- [ ] Run the complete modal component test file and the existing web-form E2E spec where the local stack is available.
- [ ] Run frontend lint and production build.
- [ ] Inspect `git diff --check` and confirm no unrelated changes were introduced by this task.

