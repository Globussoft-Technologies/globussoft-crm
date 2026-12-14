# Leads by Sales Owner Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Add a generic dashboard card that reports assigned lead totals, connected leads, and remaining Lead/New leads by sales owner, with clickable owner filtering into Leads.

**Architecture:** Extend the existing tenant-scoped `/api/lead-reports/overview` response with a `bySalesOwner` rollup derived from the full generic contact population. Pass that data through the existing Dashboard state and render a dedicated accessible owner table whose rows navigate with the existing `assignedToId` Leads query contract.

**Tech Stack:** Express/CommonJS, Prisma, Vitest, React, React Router, Testing Library, existing dashboard CSS/layout.

**Spec:** `docs/superpowers/specs/2026-12-11-leads-by-sales-owner-design.md`

## Global Constraints

- Generic CRM dashboard only.
- All report data must remain tenant-scoped and server-side aggregated.
- Connected means status is not `Lead` or `New`, case-insensitively; left means status is `Lead` or `New`.
- Owner rows navigate to `/leads?assignedToId=<ownerId>`; unassigned is non-clickable.
- Preserve unrelated user changes in the dirty worktree.

## Review Focus

- Mixed-case and blank statuses classify correctly — backend rollup test.
- Unassigned contacts are retained in a separate row — backend rollup test.
- Owner names fall back to email — backend overview test.
- Click navigation preserves the numeric owner id in the query — frontend test.
- Empty owner data renders a useful empty state — frontend test.

---

### Task 1: Server-side sales-owner lead rollup

**Files:**
- Modify: `backend/lib/leadReportMetrics.js`
- Modify: `backend/routes/lead_reports.js`
- Test: `backend/test/lib/leadReportMetrics.test.js`
- Test: `backend/test/routes/lead-reports-overview.test.js`

**Interfaces:**
- Produces `bySalesOwner: Array<{ ownerId: number|null, name: string, total: number, connected: number, left: number }>` in the generic overview response.
- Uses the existing `users` lookup and `contacts` query; no new endpoint or model.

- [ ] **Step 1: Add failing unit tests** for a pure owner rollup helper covering `Lead`, `New`, mixed casing, connected statuses, and `null` owner.
- [ ] **Step 2: Run the focused backend tests** and confirm they fail because the helper/export is absent.
- [ ] **Step 3: Implement the minimal rollup helper** in `backend/lib/leadReportMetrics.js`, select `assignedToId` in the generic overview contact query, and add named owner rows to the response using name-then-email fallback.
- [ ] **Step 4: Add an overview route assertion** that the response exposes the owner totals and the Prisma contact selection includes `assignedToId`.
- [ ] **Step 5: Run `npm test -- --run backend/test/lib/leadReportMetrics.test.js backend/test/routes/lead-reports-overview.test.js` from `backend`** and confirm pass.

### Task 2: Dashboard card and Leads redirect

**Files:**
- Modify: `frontend/src/pages/Dashboard.jsx`
- Modify: `frontend/src/pages/Dashboard.css` only if the existing table styles do not cover the new columns
- Test: `frontend/src/__tests__/Dashboard.test.jsx`

**Interfaces:**
- Consumes `genericLeadStats.bySalesOwner` from Task 1.
- Renders a “Leads by Sales Owner” card with columns Owner, Email, Assigned, Connected, Left.

- [ ] **Step 1: Add failing frontend tests** for rendering owner counts, empty state, and clicking an owner row to navigate to `/leads?assignedToId=7`.
- [ ] **Step 2: Run the focused Dashboard test** and confirm the new assertions fail.
- [ ] **Step 3: Implement the card** as a focused dashboard component, wire `bySalesOwner` through initial and date-preset lead stats, and render it in the existing generic dashboard layout.
- [ ] **Step 4: Keep row interaction accessible** with button/keyboard semantics and make unassigned rows non-clickable.
- [ ] **Step 5: Run the focused frontend test** and confirm pass.

### Task 3: Full verification

**Files:**
- No additional files.

- [ ] **Step 1: Run backend unit tests** with `npm test` from `backend`.
- [ ] **Step 2: Run frontend unit tests** with `npm run test -- --run` from `frontend`.
- [ ] **Step 3: Run frontend lint/build checks** with `npm run lint` and `npm run build` from `frontend`.
- [ ] **Step 4: Review the diff** to ensure only the approved design, plan, backend rollup, dashboard card, and tests changed.
