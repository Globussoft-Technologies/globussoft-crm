# Generic CRM import built-in fields Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Make every built-in field shown in the Generic CRM lead-field picker import into its existing destination without creating duplicate custom fields.

**Architecture:** Extend the Generic-only native import target registry and add a small attribution persistence helper in `csv_io.js`. Direct Contact fields remain in the current create/update payload; tracking fields use the existing Touchpoint and matching WebFormSubmission storage; Callified Campaign uses `Contact.callifiedCampaignId`. Wellness and Travel stay on their current legacy path.

**Tech Stack:** Express, Prisma, CommonJS, Vitest, existing Contact/Touchpoint/WebForm models.

**Spec:** `docs/superpowers/specs/2026-12-04-generic-import-built-in-fields-design.md`

## Global Constraints

- Generic CRM only: guard all new behavior with `isGeneric` / `req.user.vertical === "generic"`.
- Do not add a schema migration or change the custom-field API.
- Preserve tenant scoping on every Prisma query.
- Preserve existing update/deduplication and import-history behavior.

## Review Focus

- Existing UTM/ad tracking headers must not create `LeadCustomFieldDefinition` rows and must render through the existing tracking reader.
- `Campaign` must update the native Callified campaign ID only when the imported value resolves safely.
- `WebForm` / `FormName` must not invent custom fields or corrupt existing forms.
- `LastUpdated` and `Billing State Code` must update native Contact fields without changing Wellness/Travel handling.
- Rows with empty optional tracking values must not create noisy attribution records.

### Task 1: Pin Generic native target behavior

**Files:**
- Modify: `backend/routes/csv_io.js`
- Test: `backend/test/routes/csv-io.test.js` (extend existing CSV route coverage if present; otherwise create this focused route test)

**Interfaces:**
- Consumes: existing `ensureGenericImportDefinitions`, `buildGenericNativeImportData`, and Generic `/contacts/import.csv` route.
- Produces: native target constants/helper used by the import route.

- [ ] **Step 1: Write failing tests** for a Generic mapping containing `campaign`, all screenshot tracking keys, `formName`, `webForm`, `lastUpdated`, and `billingStateCode`; assert custom-definition creation is not requested for those targets and native payload/attribution writes receive the values.
- [ ] **Step 2: Run the focused route test** and confirm it fails because tracking/Campaign/Web Form targets currently fall through to custom-field creation or are not persisted.
- [ ] **Step 3: Add the screenshot keys to the Generic native-target registry** and add the minimum normalization needed for aliases (`lastUpdated` → `updatedAt`, `webForm`/`FormName` handling) without changing the non-Generic branch.
- [ ] **Step 4: Implement Generic attribution persistence** using tenant-scoped existing Touchpoint/WebFormSubmission records. Reuse an existing WebForm by tenant/name when available; never create a custom lead field for tracking values.
- [ ] **Step 5: Implement safe Campaign resolution** for numeric/native Callified campaign IDs, leaving invalid text as a row-level import error rather than writing an unrelated custom field.
- [ ] **Step 6: Run the focused route tests** and confirm they pass.

### Task 2: Verify field coverage and non-regression

**Files:**
- Modify: `backend/test/routes/csv-io.test.js`
- Test: `frontend/src/__tests__/CsvImportExportToolbar.test.jsx` if mapper behavior needs a frontend regression assertion

**Interfaces:**
- Consumes: Task 1 native target behavior.
- Produces: regression coverage for the complete screenshot field set and the Generic-only guard.

- [ ] **Step 1: Add assertions for each screenshot field group:** UTM/ad IDs, Campaign, FormName/WebForm, LastUpdated, and Billing State Code.
- [ ] **Step 2: Add a non-Generic request case** proving the existing Wellness/Travel import path does not call the Generic attribution/native logic.
- [ ] **Step 3: Run backend focused tests, then the relevant frontend test/build checks** and confirm they pass.

### Task 3: Final verification

**Files:**
- No product files expected.

- [ ] **Step 1: Run `node --check backend/routes/csv_io.js`.**
- [ ] **Step 2: Run the focused backend test file.**
- [ ] **Step 3: Run `npm run lint` in `backend` and the targeted frontend lint/test command if frontend code changed.**
- [ ] **Step 4: Review the diff to confirm only Generic import behavior, tests, and the design/plan docs changed.**
