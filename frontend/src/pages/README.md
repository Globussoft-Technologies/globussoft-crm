# Generic CRM hidden and disabled pages

This directory contains page components that are not currently exposed in the
Generic CRM sidebar. The components have intentionally been kept in the
repository so they can be restored without rebuilding the features. This file
covers the complete `Sidebar.jsx` history from the repository's first CRM
commit, not only the most recent group of commented pages.

Last verified: 2026-12-01.

## History from the beginning

The repository history starts on 2026-03-23. There were no commented-out
Generic CRM page links in `Sidebar.jsx` between that initial version and
2026-10-26. The complete Generic CRM comment history on the current `main`
lineage is:

| Date | Commit | Change |
|---|---|---|
| 2026-03-23 to 2026-10-26 | `0426cfac` onward | No Generic CRM page link was commented out. Role and permission gates changed during this period, but those are not disabled pages. |
| 2026-10-27 | `9cb5eba5` | Lead Routing was commented out of the Generic CRM sidebar. It remains disabled today. |
| 2026-10-27 | `f8b5e70b` | Pipelines was commented out. Win/Loss and Funnel were removed from the sidebar together and marked temporarily hidden. |
| 2026-10-28 | `e56b33d5` | Estimates was commented out. It remains disabled today. |
| 2026-11-03 | `4b4abdb4` | Pipelines was restored to the Generic CRM sidebar. It is the only historically commented Generic CRM page that has since been re-enabled. |
| 2026-11-04 | `2600f6a8` | Workflows was commented out while its embedded Marketing Sequences webhook functionality was preserved. |
| 2026-11-26 | `d09ce95e` | The remaining 18 current sidebar links were commented out: Sequences, A/B Tests, Web Visitors, Chatbots, Social Media, Contacts, Playbooks, SLA Policies, E-Signatures, Doc Templates, Contracts, Projects, CSP Violations, Status, Commission Profiles, Commission Data, Channels, and Industry Templates. |

The dates above are derived from `git log --follow` for
`frontend/src/components/Sidebar.jsx`. Travel and Wellness comments are not
included.

## Status definitions

- **Disabled for Generic CRM**: the sidebar and search entries are hidden, and
  the route redirects a Generic CRM user to their landing page. The same page
  may remain available to another vertical.
- **Hidden from navigation**: the sidebar and global page search omit the page,
  but an authorized user can still open its URL directly.
- **Temporarily hidden**: the route is active, but no Generic CRM sidebar or
  page-search entry is currently registered.

## Disabled for Generic CRM

| First hidden | Page | Route | Component | Current behavior |
|---|---|---|---|---|
| 2026-10-27 | Lead Routing | `/lead-routing` | [LeadRouting.jsx](LeadRouting.jsx) | `NonGenericLeadRoutingOnly` in `App.jsx` redirects Generic CRM users. The sidebar link and page-search entry are commented out. The API and component remain intact. This does not affect Callified's separate assigning-staff controls. |
| 2026-10-28 | Estimates | `/estimates` | [Estimates.jsx](Estimates.jsx) | `NonGenericEstimatesOnly` in `App.jsx` redirects Generic CRM users. The sidebar link and page-search entry are commented out, and Omnibar estimate results are suppressed for Generic CRM. |

## Hidden from Generic CRM navigation

These routes remain active for direct links. The access shown below is the
access rule recorded by the commented sidebar link and the page-search catalog.

| First hidden | Sidebar group | Page | Route | Component | Intended access |
|---|---|---|---|---|---|
| 2026-11-26 | Marketing & Automation | Sequences | `/sequences` | [Sequences.jsx](Sequences.jsx) | Manager; `marketing.read` |
| 2026-11-26 | Marketing & Automation | A/B Tests | `/ab-tests` | [AbTests.jsx](AbTests.jsx) | Manager; `ab_tests.read` |
| 2026-11-26 | Marketing & Automation | Web Visitors | `/web-visitors` | [WebVisitors.jsx](WebVisitors.jsx) | Manager; `analytics.read` |
| 2026-11-26 | Marketing & Automation | Chatbots | `/chatbots` | [Chatbots.jsx](Chatbots.jsx) | Manager; `chatbots.read` |
| 2026-11-26 | Marketing & Automation | Social Media | `/social` | [Social.jsx](Social.jsx) | Manager; `social.read` |
| 2026-11-26 | Sales | Contacts | `/contacts` | [Contacts.jsx](Contacts.jsx) | `contacts.read` |
| 2026-11-26 | Sales | Playbooks | `/playbooks` | [Playbooks.jsx](Playbooks.jsx) | `playbooks.read` |
| 2026-11-04 | Work Management | Workflows | `/workflows` | [Workflows.jsx](Workflows.jsx) | `workflows.read` |
| 2026-11-26 | Customer Support | SLA Policies | `/sla` | [SLA.jsx](SLA.jsx) | Manager; `sla.read` |
| 2026-11-26 | Documents & Delivery | E-Signatures | `/signatures` | [Signatures.jsx](Signatures.jsx) | `signatures.read` |
| 2026-11-26 | Documents & Delivery | Doc Templates | `/document-templates` | [DocumentTemplates.jsx](DocumentTemplates.jsx) | `document_templates.read` |
| 2026-11-26 | Documents & Delivery | Contracts | `/contracts` | [Contracts.jsx](Contracts.jsx) | `contracts.read` |
| 2026-11-26 | Documents & Delivery | Projects | `/projects` | [Projects.jsx](Projects.jsx) | `projects.read` |
| 2026-11-26 | Administration | CSP Violations | `/admin/csp-violations` | [admin/CSPViolations.jsx](admin/CSPViolations.jsx) | Admin |
| 2026-11-26 | Administration | Status | `/admin/status` | [admin/StatusAdmin.jsx](admin/StatusAdmin.jsx) | Admin |
| 2026-11-26 | Administration | Commission Profiles | `/commission-profiles` | [CommissionProfiles.jsx](CommissionProfiles.jsx) | Admin; `staff.manage` |
| 2026-11-26 | Administration | Commission Data | `/commission-data` | [CommissionData.jsx](CommissionData.jsx) | Admin; `payments.read` |
| 2026-11-26 | Administration | Channels | `/channels` | [Channels.jsx](Channels.jsx) | Admin; `integrations.manage` |
| 2026-11-26 | Administration | Industry Templates | `/industry-templates` | [IndustryTemplates.jsx](IndustryTemplates.jsx) | Admin; `settings.read` |

### Contacts page detail

The commented sidebar entry is the Contacts list at `/contacts`, implemented by
[Contacts.jsx](Contacts.jsx). It was hidden from Generic CRM navigation on
2026-11-26, but an authorized user can still open the route directly.

The individual contact page at `/contacts/:id`, implemented by
[ContactDetail.jsx](ContactDetail.jsx), was never a separate sidebar entry and
therefore was not itself commented out. Its route remains active for deep links
and navigation from list or related-record surfaces.

## Temporarily hidden analytics pages

The Generic CRM sidebar has an explicit note that these pages are temporarily
hidden. Their `GenericOnly` routes remain active, but they have no sidebar or
page-search entry.

| First hidden | Page | Route | Component |
|---|---|---|---|
| 2026-10-27 | Win/Loss | `/win-loss` | [WinLoss.jsx](WinLoss.jsx) |
| 2026-10-27 | Funnel | `/funnel` | [Funnel.jsx](Funnel.jsx) |

## Historically commented, now restored

| Hidden | Restored | Page | Route | Component | Current behavior |
|---|---|---|---|---|---|
| 2026-10-27 (`f8b5e70b`) | 2026-11-03 (`4b4abdb4`) | Pipelines | `/pipelines` | [Pipelines.jsx](Pipelines.jsx) | Visible in the Generic CRM Sales group for managers with `pipeline.write`. |

## Source of truth

The visibility state is spread across several files:

- `frontend/src/components/Sidebar.jsx` contains the commented Generic CRM
  `<Link>` elements.
- `frontend/src/utils/sidebarSearch.js` marks navigation-only pages with
  `sidebarHidden: true` and omits Lead Routing and Estimates entirely.
- `frontend/src/App.jsx` registers the routes and contains the
  `NonGenericLeadRoutingOnly` and `NonGenericEstimatesOnly` redirect guards.
- `frontend/src/components/Omnibar.jsx` additionally suppresses estimate entity
  results for Generic CRM.

## Re-enabling a page

Do not restore only the sidebar link. Keep navigation, search, routing, RBAC,
and tests aligned.

1. Uncomment or add the page's `<Link>` in the Generic CRM section of
   `Sidebar.jsx`, preserving its role and permission requirements.
2. In `sidebarSearch.js`, remove `sidebarHidden: true` from the matching page.
   Lead Routing and Estimates instead need their commented catalog entries
   restored.
3. For Lead Routing or Estimates, replace the `NonGeneric*Only` route guard in
   `App.jsx` with the intended Generic CRM access guard.
4. For Estimates, remove the Generic CRM result suppression in `Omnibar.jsx`.
5. Update the relevant tests in `frontend/src/__tests__/Sidebar.test.jsx`,
   `sidebarSearch.test.js`, `App.authSync.test.jsx`, and `Omnibar.test.jsx`.
6. Run the focused frontend tests and then the frontend build and lint gates.

This README documents only Generic CRM page visibility. Travel-only commented
links and the separately disabled public Explore feature are outside its scope.
