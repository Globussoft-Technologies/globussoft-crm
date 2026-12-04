# Generic Web Form Name Validation

## Intent

Prevent the Generic CRM Web Forms builder from persisting a form when its name is empty or whitespace-only. The normal create flow already assigns a generated name and the API already rejects blank creates; this change closes the blank-name update/autosave path.

## Scope

- Goal: block Generic CRM autosave and manual save for blank/whitespace-only names, and reject the same invalid rename at the Generic CRM API boundary.
- Non-goals: no changes to Wellness or Travel forms, generated-name behavior, form fields, routing, styling, or other save behavior.
- Validation message: use the existing UI notification pattern with `Form name is required` for manual saves; autosave must remain blocked and retain the unsaved/error state.

## Approach

- Frontend-only validation would stop the usual UI path but would leave direct/stale clients able to blank a saved form.
- Generic frontend plus API validation is the selected approach: guard `saveForm` before any PUT (covering autosave and manual save), and guard `PUT /api/forms/:id` only when the requested scope is `generic`. This is the smallest defense-in-depth change and leaves other verticals unchanged.

## Verification

Add frontend regression coverage for whitespace-only autosave/manual save and backend route coverage for a blank Generic rename. Run the focused frontend/backend tests, then the relevant lint/build checks.
