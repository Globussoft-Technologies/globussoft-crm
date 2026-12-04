# Generic Leads Bulk Tags Design

## Intent

Add tags to multiple selected leads from the existing Generic CRM floating bulk-action bar. Applying tags appends them to each lead's current tags; it never replaces or removes existing tags.

## Scope and constraints

- The UI control appears only for `Tenant.vertical === "generic"` and only when the user can update leads.
- The server endpoint independently rejects non-generic tenants, so Wellness and Travel cannot use the feature even through a direct request.
- Tag matching is case-insensitive, existing spelling is preserved, duplicate tags are not added, and the existing per-contact tag count/length/control-character limits remain authoritative.
- Existing bulk campaign, staff, dial, schedule, delete, pagination, permissions, selection, and per-row tag functionality must remain unchanged.
- Work is performed in the current worktree and is not committed, per user instruction.

## Approach

Use one dedicated `PUT /api/contacts/bulk-add-tags` endpoint that reads the selected tenant-scoped contacts, merges validated tags into each `tagsJson` value, and updates only changed rows. The existing `LeadSelectionBar` receives the Generic tag catalog and exposes a compact multi-select picker plus an Apply action. The Leads page batches large selections through its existing `runLeadBatches` helper and refreshes the table after success.

Alternatives rejected: issuing one existing contact update request per lead would be slow and could partially fail across large selections; replacing the tag arrays would violate the requested append-only behavior.

## Success criteria

- Generic users can select one or more saved tags and append them to all selected leads.
- Existing tags survive; case-insensitive duplicates are skipped.
- Empty/invalid requests return the canonical `{ error, code }` envelope.
- Cross-tenant contacts are never read or updated, and non-generic tenants receive a rejection.
- Focused backend, frontend, and Playwright API tests pass, along with relevant lint/build checks.
