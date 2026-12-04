# Web-form leads CSV export design

## Intent

Add an **Export Leads** button beside **View in Leads** in the Generic CRM web-form leads modal. Clicking it downloads every submission belonging to that selected web form as CSV, independent of modal pagination and search.

## Scope

- Add one authenticated, tenant-scoped CSV endpoint under the existing web-form route.
- Export the form's dynamic fields plus `Created` and `Last Updated`.
- Keep the existing modal search, pagination, row interactions, and **View in Leads** behavior unchanged.
- Use the form ID for scoping so forms with duplicate names cannot leak into one another's exports.
- Preserve the existing role visibility of the leads modal; no new permission model is introduced.

## Approach

The selected approach is server-side CSV generation. It guarantees the download includes all submissions without browser-side page looping or the API's 100-row page limit. The existing paginated JSON endpoint remains unchanged.

