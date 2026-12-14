# Leads by Sales Owner — Design

## Intent

Add a generic CRM dashboard card showing how assigned leads are distributed across sales owners. Each owner row shows total assigned leads, connected leads, and leads left to work. Selecting an owner opens the Leads page with that owner applied as the filter.

## Definitions

- **Total:** all non-deleted contacts assigned to the owner.
- **Connected:** total minus contacts whose status is `Lead` or `New` (case-insensitive).
- **Left:** contacts whose status is `Lead` or `New` (case-insensitive).
- **Unassigned:** displayed as a separate row and not clickable because there is no owner filter to apply.
- Each assigned owner row includes both the owner name and email.

## Scope and constraints

- Generic CRM dashboard only.
- Counts must be server-side and tenant-scoped; do not aggregate the paginated Leads response in the browser.
- Reuse the existing Leads query contract: `/leads?assignedToId=<ownerId>`.
- Keep the existing dashboard widget/layout system intact; the card is additive and follows the existing sales-owner table pattern.

## Approach

The chosen approach is an additive server-side owner rollup returned by the existing generic lead-report overview response. The dashboard already loads this response and already has owner-row navigation patterns for deals, so this keeps the request count and dashboard architecture stable. Frontend-only aggregation was rejected because the Leads list is paginated; a separate endpoint was rejected because it would add another request for data already fetched by the overview.

## Implementation notes

- Extend the overview query to select `assignedToId` and status for the full generic lead population, group rows by owner, and include owner names from the tenant user lookup.
- Render a new “Leads by Sales Owner” card in the dashboard’s lower widget area.
- Make owner rows keyboard accessible and navigate to `/leads?assignedToId=<id>`.
- Add backend unit coverage for case-insensitive `Lead`/`New` classification and frontend coverage for row rendering/navigation.

## Non-goals

- Changing the meaning of lead statuses.
- Adding a new Leads filter or changing existing Leads filtering behavior.
- Tracking communications or introducing a new database model.
