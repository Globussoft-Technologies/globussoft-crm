# CRM HTTP endpoint catalog

See the [CRM API guide](CRM_API.md) for authentication, examples, and integration-specific references.

The catalog contains **2642 API method/path pairs** and **23 other explicit HTTP operations**. **563** API operations also have entries in the [OpenAPI spec](../backend/swagger.yaml). Replace placeholders in braces with URL-encoded values.

- **Staff JWT** identifies operations that pass through the CRM staff authentication gate. Tenant, role, permission, or subscription checks may also apply.
- **Route-level** identifies operations whose access depends on their own handlers. Follow the source link to distinguish public endpoints from endpoints that require an API key, signature, share token, or separate session.
- **Contract** shows the OpenAPI summary where available. **Handler details** records visible field names and explicit status codes. Check the linked handler and middleware for required fields, types, defaults, response bodies, and additional status codes.
- Scope covers explicit HTTP handlers. Express-generated HEAD and OPTIONS behavior, static assets, and SPA fallback are excluded. The guide covers file and realtime entry points.

## Namespaces

- [api/ab-tests](#apiab-tests) (10)
- [api/accounting](#apiaccounting) (9)
- [api/admin](#apiadmin) (7)
- [api/adsgpt](#apiadsgpt) (2)
- [api/ai](#apiai) (3)
- [api/ai_scoring](#apiai_scoring) (4)
- [api/ai-provider-management](#apiai-provider-management) (7)
- [api/ai-subscriptions](#apiai-subscriptions) (5)
- [api/approvals](#apiapprovals) (8)
- [api/attendance](#apiattendance) (23)
- [api/attribution](#apiattribution) (7)
- [api/audit](#apiaudit) (1)
- [api/audit-viewer](#apiaudit-viewer) (4)
- [api/auth](#apiauth) (34)
- [api/billing](#apibilling) (21)
- [api/booking-expedia](#apibooking-expedia) (4)
- [api/booking-pages](#apibooking-pages) (11)
- [api/brand-kits](#apibrand-kits) (14)
- [api/calendar](#apicalendar) (19)
- [api/callified](#apicallified) (33)
- [api/canned-responses](#apicanned-responses) (4)
- [api/chatbots](#apichatbots) (10)
- [api/commissions](#apicommissions) (5)
- [api/communications](#apicommunications) (10)
- [api/contact-views](#apicontact-views) (5)
- [api/contacts](#apicontacts) (34)
- [api/contracts](#apicontracts) (6)
- [api/csp](#apicsp) (4)
- [api/csv](#apicsv) (15)
- [api/currencies](#apicurrencies) (9)
- [api/custom_objects](#apicustom_objects) (7)
- [api/custom-reports](#apicustom-reports) (7)
- [api/dashboards](#apidashboards) (8)
- [api/data-enrichment](#apidata-enrichment) (4)
- [api/deal-insights](#apideal-insights) (7)
- [api/deals](#apideals) (12)
- [api/deals_documents](#apideals_documents) (4)
- [api/developer](#apideveloper) (8)
- [api/diagnostic-pages](#apidiagnostic-pages) (2)
- [api/document-templates](#apidocument-templates) (9)
- [api/document-views](#apidocument-views) (6)
- [api/email](#apiemail) (8)
- [api/email_templates](#apiemail_templates) (9)
- [api/email-scheduling](#apiemail-scheduling) (8)
- [api/email-templates](#apiemail-templates) (9)
- [api/email-threading](#apiemail-threading) (8)
- [api/embassy-rules](#apiembassy-rules) (9)
- [api/estimates](#apiestimates) (10)
- [api/expenses](#apiexpenses) (9)
- [api/field-permissions](#apifield-permissions) (9)
- [api/forecasting](#apiforecasting) (6)
- [api/forms](#apiforms) (15)
- [api/funnel](#apifunnel) (5)
- [api/fx](#apifx) (2)
- [api/gdpr](#apigdpr) (8)
- [api/generic](#apigeneric) (3)
- [api/generic-landing-chat](#apigeneric-landing-chat) (7)
- [api/geocode](#apigeocode) (1)
- [api/gmail](#apigmail) (9)
- [api/health](#apihealth) (1)
- [api/industry-templates](#apiindustry-templates) (4)
- [api/integrations](#apiintegrations) (13)
- [api/knowledge-base](#apiknowledge-base) (16)
- [api/landing-form-config](#apilanding-form-config) (5)
- [api/landing-pages](#apilanding-pages) (35)
- [api/landing-sites](#apilanding-sites) (8)
- [api/lead-custom-fields](#apilead-custom-fields) (5)
- [api/lead-reports](#apilead-reports) (10)
- [api/lead-routing](#apilead-routing) (6)
- [api/lead-sla](#apilead-sla) (3)
- [api/leads](#apileads) (2)
- [api/leads-assistant](#apileads-assistant) (3)
- [api/leave](#apileave) (15)
- [api/legal](#apilegal) (3)
- [api/live-chat](#apilive-chat) (10)
- [api/marketing](#apimarketing) (15)
- [api/marketplace-leads](#apimarketplace-leads) (11)
- [api/me](#apime) (1)
- [api/notifications](#apinotifications) (16)
- [api/pages](#apipages) (12)
- [api/payment-gateways](#apipayment-gateways) (3)
- [api/payments](#apipayments) (12)
- [api/permissions](#apipermissions) (1)
- [api/pickup-plot-inventory](#apipickup-plot-inventory) (53)
- [api/pickup-plot-payouts](#apipickup-plot-payouts) (32)
- [api/pipeline_stages](#apipipeline_stages) (5)
- [api/pipelines](#apipipelines) (10)
- [api/playbooks](#apiplaybooks) (9)
- [api/portal](#apiportal) (89)
- [api/pos](#apipos) (22)
- [api/projects](#apiprojects) (6)
- [api/push](#apipush) (12)
- [api/quotas](#apiquotas) (6)
- [api/quotes](#apiquotes) (15)
- [api/ratehawk](#apiratehawk) (4)
- [api/report-schedules](#apireport-schedules) (5)
- [api/reports](#apireports) (7)
- [api/roles](#apiroles) (23)
- [api/sales-teams](#apisales-teams) (4)
- [api/sandbox](#apisandbox) (7)
- [api/scim](#apiscim) (9)
- [api/search](#apisearch) (1)
- [api/security](#apisecurity) (4)
- [api/sentiment](#apisentiment) (5)
- [api/sequences](#apisequences) (16)
- [api/settings](#apisettings) (11)
- [api/shared-inbox](#apishared-inbox) (7)
- [api/signatures](#apisignatures) (10)
- [api/sla](#apisla) (10)
- [api/sms](#apisms) (12)
- [api/social](#apisocial) (10)
- [api/sso](#apisso) (6)
- [api/staff](#apistaff) (19)
- [api/status](#apistatus) (8)
- [api/subscriptions](#apisubscriptions) (12)
- [api/super-admin/ai-management](#apisuper-adminai-management) (14)
- [api/super-admin/api-analytics](#apisuper-adminapi-analytics) (5)
- [api/super-admin/auth](#apisuper-adminauth) (3)
- [api/super-admin/cron](#apisuper-admincron) (16)
- [api/super-admin/cron-analytics](#apisuper-admincron-analytics) (1)
- [api/super-admin/tenant-management](#apisuper-admintenant-management) (21)
- [api/support](#apisupport) (7)
- [api/support-chat](#apisupport-chat) (2)
- [api/surveys](#apisurveys) (21)
- [api/table-column-prefs](#apitable-column-prefs) (2)
- [api/tasks](#apitasks) (8)
- [api/telephony](#apitelephony) (6)
- [api/tenant](#apitenant) (2)
- [api/tenant-settings](#apitenant-settings) (5)
- [api/tenants](#apitenants) (4)
- [api/territories](#apiterritories) (6)
- [api/tickets](#apitickets) (6)
- [api/tours](#apitours) (7)
- [api/travel-curriculum](#apitravel-curriculum) (22)
- [api/travel-personalised-destinations](#apitravel-personalised-destinations) (3)
- [api/travel-school-terms](#apitravel-school-terms) (10)
- [api/travel-tmc-catalogue](#apitravel-tmc-catalogue) (8)
- [api/travel/automation-health](#apitravelautomation-health) (1)
- [api/travel/brochures](#apitravelbrochures) (16)
- [api/travel/cancellation-policies](#apitravelcancellation-policies) (5)
- [api/travel/commission-profiles](#apitravelcommission-profiles) (18)
- [api/travel/commissions](#apitravelcommissions) (1)
- [api/travel/contact-profiles](#apitravelcontact-profiles) (7)
- [api/travel/cost-master](#apitravelcost-master) (11)
- [api/travel/dashboard](#apitraveldashboard) (3)
- [api/travel/destination-photos](#apitraveldestination-photos) (1)
- [api/travel/diagnostic-banks](#apitraveldiagnostic-banks) (8)
- [api/travel/diagnostic-public-forms](#apitraveldiagnostic-public-forms) (4)
- [api/travel/diagnostics](#apitraveldiagnostics) (34)
- [api/travel/disputes](#apitraveldisputes) (1)
- [api/travel/email-automation](#apitravelemail-automation) (15)
- [api/travel/email-provider](#apitravelemail-provider) (3)
- [api/travel/engine-weights](#apitravelengine-weights) (2)
- [api/travel/flyer-templates](#apitravelflyer-templates) (24)
- [api/travel/health](#apitravelhealth) (1)
- [api/travel/inbound](#apitravelinbound) (6)
- [api/travel/invoices](#apitravelinvoices) (52)
- [api/travel/item-types](#apitravelitem-types) (3)
- [api/travel/itineraries](#apitravelitineraries) (51)
- [api/travel/itinerary-templates](#apitravelitinerary-templates) (21)
- [api/travel/knowledge-base](#apitravelknowledge-base) (24)
- [api/travel/markup-rules](#apitravelmarkup-rules) (8)
- [api/travel/meeting-forms](#apitravelmeeting-forms) (23)
- [api/travel/passport](#apitravelpassport) (13)
- [api/travel/payable-batches](#apitravelpayable-batches) (11)
- [api/travel/payables](#apitravelpayables) (2)
- [api/travel/payment-portal](#apitravelpayment-portal) (6)
- [api/travel/payment-schedules](#apitravelpayment-schedules) (2)
- [api/travel/pois](#apitravelpois) (6)
- [api/travel/pricing](#apitravelpricing) (5)
- [api/travel/promotional-website](#apitravelpromotional-website) (3)
- [api/travel/purchase-orders](#apitravelpurchase-orders) (12)
- [api/travel/quote](#apitravelquote) (1)
- [api/travel/quote-templates](#apitravelquote-templates) (7)
- [api/travel/quotes](#apitravelquotes) (33)
- [api/travel/religious-packets](#apitravelreligious-packets) (8)
- [api/travel/reports](#apitravelreports) (10)
- [api/travel/reviews](#apitravelreviews) (3)
- [api/travel/rfu-profiles](#apitravelrfu-profiles) (11)
- [api/travel/search](#apitravelsearch) (3)
- [api/travel/seasons](#apitravelseasons) (8)
- [api/travel/session](#apitravelsession) (2)
- [api/travel/settlements](#apitravelsettlements) (1)
- [api/travel/sightseeing](#apitravelsightseeing) (12)
- [api/travel/supplier-credentials](#apitravelsupplier-credentials) (7)
- [api/travel/suppliers](#apitravelsuppliers) (67)
- [api/travel/tally](#apitraveltally) (38)
- [api/travel/teacher-reviews](#apitravelteacher-reviews) (1)
- [api/travel/tmc](#apitraveltmc) (2)
- [api/travel/tmc-catalogue-responses](#apitraveltmc-catalogue-responses) (1)
- [api/travel/travelstall](#apitraveltravelstall) (1)
- [api/travel/trip-billing](#apitraveltrip-billing) (3)
- [api/travel/trips](#apitraveltrips) (54)
- [api/travel/utils](#apitravelutils) (3)
- [api/travel/visa](#apitravelvisa) (44)
- [api/travel/webcheckins](#apitravelwebcheckins) (13)
- [api/travel/whatsapp](#apitravelwhatsapp) (18)
- [api/uploads](#apiuploads) (5)
- [api/user](#apiuser) (2)
- [api/users](#apiusers) (4)
- [api/v1/external](#apiv1external) (24)
- [api/v1/flight-plugin](#apiv1flight-plugin) (4)
- [api/v1/flyers](#apiv1flyers) (4)
- [api/v1/invoices](#apiv1invoices) (23)
- [api/v1/voyagr](#apiv1voyagr) (1)
- [api/voice](#apivoice) (6)
- [api/voice-transcription](#apivoice-transcription) (5)
- [api/wallet](#apiwallet) (12)
- [api/web-visitors](#apiweb-visitors) (5)
- [api/wellness/activetreatment](#apiwellnessactivetreatment) (1)
- [api/wellness/ai-provider-config](#apiwellnessai-provider-config) (4)
- [api/wellness/appointments](#apiwellnessappointments) (10)
- [api/wellness/audit](#apiwellnessaudit) (2)
- [api/wellness/auto-consumption-rules](#apiwellnessauto-consumption-rules) (4)
- [api/wellness/block-times](#apiwellnessblock-times) (5)
- [api/wellness/branding](#apiwellnessbranding) (5)
- [api/wellness/callified](#apiwellnesscallified) (11)
- [api/wellness/cashback-rules](#apiwellnesscashback-rules) (4)
- [api/wellness/consent-templates](#apiwellnessconsent-templates) (4)
- [api/wellness/consents](#apiwellnessconsents) (5)
- [api/wellness/coupons](#apiwellnesscoupons) (6)
- [api/wellness/csv](#apiwellnesscsv) (6)
- [api/wellness/dashboard](#apiwellnessdashboard) (1)
- [api/wellness/doctors](#apiwellnessdoctors) (2)
- [api/wellness/drugs](#apiwellnessdrugs) (6)
- [api/wellness/geofence-zone-assignments](#apiwellnessgeofence-zone-assignments) (3)
- [api/wellness/geofence-zones](#apiwellnessgeofence-zones) (4)
- [api/wellness/giftcards](#apiwellnessgiftcards) (8)
- [api/wellness/holidays](#apiwellnessholidays) (3)
- [api/wellness/inventory](#apiwellnessinventory) (10)
- [api/wellness/invoices](#apiwellnessinvoices) (1)
- [api/wellness/location-assignments](#apiwellnesslocation-assignments) (5)
- [api/wellness/locations](#apiwellnesslocations) (4)
- [api/wellness/loyalty](#apiwellnessloyalty) (6)
- [api/wellness/membership-plans](#apiwellnessmembership-plans) (7)
- [api/wellness/memberships](#apiwellnessmemberships) (4)
- [api/wellness/my-prescriptions](#apiwellnessmy-prescriptions) (2)
- [api/wellness/my-transactions](#apiwellnessmy-transactions) (1)
- [api/wellness/no-show-risk](#apiwellnessno-show-risk) (1)
- [api/wellness/ops](#apiwellnessops) (1)
- [api/wellness/orchestrator](#apiwellnessorchestrator) (1)
- [api/wellness/packages](#apiwellnesspackages) (10)
- [api/wellness/patients](#apiwellnesspatients) (23)
- [api/wellness/patients.csv](#apiwellnesspatients.csv) (1)
- [api/wellness/portal](#apiwellnessportal) (24)
- [api/wellness/prescription-requests](#apiwellnessprescription-requests) (3)
- [api/wellness/prescriptions](#apiwellnessprescriptions) (4)
- [api/wellness/product-categories](#apiwellnessproduct-categories) (4)
- [api/wellness/products](#apiwellnessproducts) (4)
- [api/wellness/public](#apiwellnesspublic) (6)
- [api/wellness/qr-events](#apiwellnessqr-events) (6)
- [api/wellness/recommendations](#apiwellnessrecommendations) (4)
- [api/wellness/referrals](#apiwellnessreferrals) (3)
- [api/wellness/reminders](#apiwellnessreminders) (1)
- [api/wellness/reports](#apiwellnessreports) (42)
- [api/wellness/resources](#apiwellnessresources) (4)
- [api/wellness/role-types](#apiwellnessrole-types) (4)
- [api/wellness/service-categories](#apiwellnessservice-categories) (4)
- [api/wellness/services](#apiwellnessservices) (3)
- [api/wellness/staff](#apiwellnessstaff) (2)
- [api/wellness/telecaller](#apiwellnesstelecaller) (2)
- [api/wellness/treatment-plans](#apiwellnesstreatment-plans) (4)
- [api/wellness/treatments](#apiwellnesstreatments) (2)
- [api/wellness/upload](#apiwellnessupload) (4)
- [api/wellness/vendors](#apiwellnessvendors) (4)
- [api/wellness/visits](#apiwellnessvisits) (14)
- [api/wellness/waitlist](#apiwellnesswaitlist) (4)
- [api/wellness/wallet](#apiwellnesswallet) (2)
- [api/wellness/whatsapp-automations](#apiwellnesswhatsapp-automations) (2)
- [api/wellness/working-hours](#apiwellnessworking-hours) (2)
- [api/whatsapp](#apiwhatsapp) (42)
- [api/whatsapp-web](#apiwhatsapp-web) (13)
- [api/widgets](#apiwidgets) (2)
- [api/win-loss](#apiwin-loss) (5)
- [api/workflows](#apiworkflows) (19)
- [api/zapier](#apizapier) (8)
- [Other HTTP endpoints](#other-http-endpoints) (23)

## api/ab-tests

| Method | Path | Access | Contract | Handler details | Source |
| --- | --- | --- | --- | --- | --- |
| GET | `/api/ab-tests` | Staff JWT | List A/B tests | Query `fields`<br>Status `500` | [Source](../backend/routes/ab_tests.js#L84) |
| POST | `/api/ab-tests` | Staff JWT | Create an A/B test | Body `campaignId`, `name`, `variantA`, `variantB`<br>Status `201`, `400`, `500` | [Source](../backend/routes/ab_tests.js#L122) |
| DELETE | `/api/ab-tests/{id}` | Staff JWT |  | Status `404`, `500` | [Source](../backend/routes/ab_tests.js#L293) |
| GET | `/api/ab-tests/{id}` | Staff JWT |  | Status `404`, `500` | [Source](../backend/routes/ab_tests.js#L245) |
| PUT | `/api/ab-tests/{id}` | Staff JWT |  | Body `campaignId`, `name`, `status`, `variantA`, `variantB`, `winningVariant`<br>Status `404`, `500` | [Source](../backend/routes/ab_tests.js#L260) |
| POST | `/api/ab-tests/{id}/declare-winner` | Staff JWT |  | Body `winner`<br>Status `400`, `404`, `500` | [Source](../backend/routes/ab_tests.js#L363) |
| POST | `/api/ab-tests/{id}/start` | Staff JWT |  | Status `404`, `500` | [Source](../backend/routes/ab_tests.js#L309) |
| GET | `/api/ab-tests/{id}/stats` | Staff JWT |  | Status `404`, `500` | [Source](../backend/routes/ab_tests.js#L387) |
| POST | `/api/ab-tests/{id}/track` | Staff JWT |  | Body `action`, `variant`<br>Status `400`, `404`, `500` | [Source](../backend/routes/ab_tests.js#L329) |
| GET | `/api/ab-tests/stats` | Staff JWT |  | Query `from`, `to`<br>Status `400`, `500` | [Source](../backend/routes/ab_tests.js#L176) |

## api/accounting

| Method | Path | Access | Contract | Handler details | Source |
| --- | --- | --- | --- | --- | --- |
| POST | `/api/accounting/{provider}/connect` | Staff JWT |  | Body `accessToken`, `companyName`, `port`, `realmId`, `refreshToken`, `url`, `xeroTenantId`<br>Status `400`, `500` | [Source](../backend/routes/accounting.js#L217) |
| POST | `/api/accounting/{provider}/disconnect` | Staff JWT |  | Status `404`, `500` | [Source](../backend/routes/accounting.js#L270) |
| POST | `/api/accounting/{provider}/sync/all` | Staff JWT |  | Status `500` | [Source](../backend/routes/accounting.js#L373) |
| POST | `/api/accounting/{provider}/sync/expense/{id}` | Staff JWT |  | Status `400`, `404`, `500` | [Source](../backend/routes/accounting.js#L342) |
| POST | `/api/accounting/{provider}/sync/invoice/{id}` | Staff JWT |  | Status `400`, `404`, `500` | [Source](../backend/routes/accounting.js#L312) |
| GET | `/api/accounting/{provider}/synced` | Staff JWT |  | Query `page`, `pageSize`<br>Status `500` | [Source](../backend/routes/accounting.js#L413) |
| GET | `/api/accounting/providers` | Staff JWT |  | Status `500` | [Source](../backend/routes/accounting.js#L180) |
| GET | `/api/accounting/stats` | Staff JWT |  | Query `from`, `to`<br>Status `400`, `500` | [Source](../backend/routes/accounting.js#L99) |
| POST | `/api/accounting/webhook/{provider}` | Route-level |  | Status `400`, `500` | [Source](../backend/routes/accounting.js#L445) |

## api/admin

| Method | Path | Access | Contract | Handler details | Source |
| --- | --- | --- | --- | --- | --- |
| GET | `/api/admin/backup/file/{name}` | Staff JWT |  | Status `400`, `404`, `500` | [Source](../backend/routes/admin.js#L137) |
| GET | `/api/admin/backup/list` | Staff JWT |  | Query `limit`<br>Status `500` | [Source](../backend/routes/admin.js#L118) |
| POST | `/api/admin/backup/run` | Staff JWT |  | Status `500` | [Source](../backend/routes/admin.js#L70) |
| GET | `/api/admin/llm-spend` | Staff JWT |  | Query `days`<br>Status `400`, `500` | [Source](../backend/routes/admin.js#L209) |
| GET | `/api/admin/tenants/{id}/embed-allowlist` | Staff JWT |  | Status `400`, `403`, `404`, `500` | [Source](../backend/routes/admin.js#L535) |
| PATCH | `/api/admin/tenants/{id}/embed-allowlist` | Staff JWT |  | Body `origins`<br>Status `400`, `403`, `404`, `500` | [Source](../backend/routes/admin.js#L639) |
| POST | `/api/admin/wellness/run-backfill-last-visit` | Staff JWT |  | Status `500` | [Source](../backend/routes/admin.js#L423) |

## api/adsgpt

| Method | Path | Access | Contract | Handler details | Source |
| --- | --- | --- | --- | --- | --- |
| GET | `/api/adsgpt/cap-status` | Staff JWT |  | Status `402`, `500` | [Source](../backend/routes/adsgpt.js#L123) |
| GET | `/api/adsgpt/reports/ads` | Staff JWT |  | Query `fromDate`, `platform`, `subBrand`, `toDate`<br>Status `402`, `403`, `500` | [Source](../backend/routes/adsgpt.js#L56) |

## api/ai

| Method | Path | Access | Contract | Handler details | Source |
| --- | --- | --- | --- | --- | --- |
| POST | `/api/ai/draft` | Staff JWT |  | Body `contactId`, `context`, `maxWords`, `mode`, `recipientEmail`, `subject`, `tone`<br>Status `400`, `500` | [Source](../backend/routes/ai.js#L79) |
| POST | `/api/ai/reply` | Staff JWT |  | Body `originalEmail`, `tone`<br>Status `400` | [Source](../backend/routes/ai.js#L177) |
| POST | `/api/ai/subject-lines` | Staff JWT |  | Body `context`, `count`<br>Status `400` | [Source](../backend/routes/ai.js#L222) |

## api/ai_scoring

| Method | Path | Access | Contract | Handler details | Source |
| --- | --- | --- | --- | --- | --- |
| GET | `/api/ai_scoring/contact/{contactId}` | Staff JWT |  | Status `400`, `404`, `500` | [Source](../backend/routes/ai_scoring.js#L77) |
| POST | `/api/ai_scoring/contacts` | Staff JWT |  | Body `contactIds`<br>Status `400`, `500` | [Source](../backend/routes/ai_scoring.js#L138) |
| GET | `/api/ai_scoring/score/{dealId}` | Staff JWT |  | Status `404`, `500` | [Source](../backend/routes/ai_scoring.js#L15) |
| POST | `/api/ai_scoring/trigger` | Staff JWT |  | Status `500` | [Source](../backend/routes/ai_scoring.js#L158) |

## api/ai-provider-management

| Method | Path | Access | Contract | Handler details | Source |
| --- | --- | --- | --- | --- | --- |
| DELETE | `/api/ai-provider-management/byok` | Staff JWT |  | Status `204`, `500` | [Source](../backend/routes/ai_provider_management.js#L96) |
| POST | `/api/ai-provider-management/byok` | Staff JWT |  |  | [Source](../backend/routes/ai_provider_management.js#L40) |
| POST | `/api/ai-provider-management/byok/discover-models` | Staff JWT |  | Status `502` | [Source](../backend/routes/ai_provider_management.js#L78) |
| POST | `/api/ai-provider-management/byok/test` | Staff JWT |  | Status `502` | [Source](../backend/routes/ai_provider_management.js#L59) |
| POST | `/api/ai-provider-management/crm-access/cancel` | Staff JWT |  |  | [Source](../backend/routes/ai_provider_management.js#L114) |
| GET | `/api/ai-provider-management/providers` | Staff JWT |  |  | [Source](../backend/routes/ai_provider_management.js#L15) |
| GET | `/api/ai-provider-management/status` | Staff JWT |  | Status `500` | [Source](../backend/routes/ai_provider_management.js#L30) |

## api/ai-subscriptions

| Method | Path | Access | Contract | Handler details | Source |
| --- | --- | --- | --- | --- | --- |
| POST | `/api/ai-subscriptions/create-order` | Staff JWT |  | Body `planId`<br>Status `400` | [Source](../backend/routes/ai_subscriptions.js#L22) |
| GET | `/api/ai-subscriptions/orders` | Staff JWT |  | Status `500` | [Source](../backend/routes/ai_subscriptions.js#L138) |
| GET | `/api/ai-subscriptions/plans` | Staff JWT |  | Status `500` | [Source](../backend/routes/ai_subscriptions.js#L12) |
| GET | `/api/ai-subscriptions/usage` | Staff JWT |  | Status `500` | [Source](../backend/routes/ai_subscriptions.js#L75) |
| POST | `/api/ai-subscriptions/verify-payment` | Staff JWT |  | Body `razorpayOrderId`, `razorpayPaymentId`, `razorpaySignature` | [Source](../backend/routes/ai_subscriptions.js#L44) |

## api/approvals

| Method | Path | Access | Contract | Handler details | Source |
| --- | --- | --- | --- | --- | --- |
| GET | `/api/approvals` | Staff JWT | List approval requests | Query `entity`, `fields`, `status`<br>Status `500` | [Source](../backend/routes/approvals.js#L69) |
| POST | `/api/approvals` | Staff JWT |  | Body `entity`, `entityId`, `reason`<br>Status `201`, `400`, `500` | [Source](../backend/routes/approvals.js#L176) |
| DELETE | `/api/approvals/{id}` | Staff JWT |  | Status `400`, `404`, `500` | [Source](../backend/routes/approvals.js#L447) |
| POST | `/api/approvals/{id}/approve` | Staff JWT |  | Body `comment`<br>Status `400`, `404`, `422`, `500` | [Source](../backend/routes/approvals.js#L238) |
| POST | `/api/approvals/{id}/reject` | Staff JWT |  | Body `comment`<br>Status `400`, `404`, `422`, `500` | [Source](../backend/routes/approvals.js#L348) |
| GET | `/api/approvals/my-requests` | Staff JWT |  | Query `entity`, `status`<br>Status `500` | [Source](../backend/routes/approvals.js#L128) |
| GET | `/api/approvals/pending-count` | Staff JWT |  | Status `500` | [Source](../backend/routes/approvals.js#L111) |
| GET | `/api/approvals/to-approve` | Staff JWT |  | Query `entity`<br>Status `500` | [Source](../backend/routes/approvals.js#L151) |

## api/attendance

| Method | Path | Access | Contract | Handler details | Source |
| --- | --- | --- | --- | --- | --- |
| DELETE | `/api/attendance/{id}` | Staff JWT | Delete an attendance row (ADMIN) | Status `400`, `404`, `500` | [Source](../backend/routes/attendance.js#L1795) |
| PUT | `/api/attendance/{id}` | Staff JWT | Edit an attendance row (ADMIN — manual correction) | Body `clockInAt`, `clockOutAt`, `notes`, `status`<br>Status `400`, `404`, `500` | [Source](../backend/routes/attendance.js#L1746) |
| POST | `/api/attendance/biometric/webhook` | Route-level | [PUBLIC] Biometric device → CRM clock-event ingest | Body `deviceId`, `eventType`, `timestamp`, `userExternalId`<br>Header `x-api-key`<br>Status `200`, `201`, `400`, `401`, `404`, `409`, `500` | [Source](../backend/routes/attendance.js#L1948) |
| GET | `/api/attendance/by-month` | Staff JWT | Per-month attendance rollup (ADMIN/MANAGER) | Query `from`, `limit`, `offset`, `orderBy`, `to`, `userId`<br>Status `400`, `500` | [Source](../backend/routes/attendance.js#L1101) |
| POST | `/api/attendance/clock-in` | Staff JWT | Clock the caller in | Body `locationId`<br>Status `201`, `403`, `409`, `500` | [Source](../backend/routes/attendance.js#L324) |
| POST | `/api/attendance/clock-out` | Staff JWT | Clock the caller out | Body `locationId`<br>Status `403`, `409`, `500` | [Source](../backend/routes/attendance.js#L417) |
| GET | `/api/attendance/context` | Staff JWT |  | Status `500` | [Source](../backend/routes/attendance.js#L766) |
| GET | `/api/attendance/devices` | Staff JWT | List biometric devices (ADMIN/MANAGER) | Status `500` | [Source](../backend/routes/attendance.js#L1821) |
| POST | `/api/attendance/devices` | Staff JWT | Register a biometric device (ADMIN) | Body `deviceId`, `isActive`, `locationId`, `vendor`<br>Status `201`, `400`, `409`, `500` | [Source](../backend/routes/attendance.js#L1842) |
| DELETE | `/api/attendance/devices/{id}` | Staff JWT | Delete a biometric device (ADMIN) | Status `204`, `404`, `500` | [Source](../backend/routes/attendance.js#L1916) |
| PUT | `/api/attendance/devices/{id}` | Staff JWT | Update a biometric device (ADMIN) | Body `isActive`, `locationId`, `vendor`<br>Status `404`, `500` | [Source](../backend/routes/attendance.js#L1887) |
| GET | `/api/attendance/export` | Staff JWT |  | Query `from`, `to`<br>Status `500` | [Source](../backend/routes/attendance.js#L1458) |
| POST | `/api/attendance/import` | Staff JWT |  | Status `400`, `413`, `500`<br>Upload `file` | [Source](../backend/routes/attendance.js#L1489) |
| GET | `/api/attendance/import-meta` | Staff JWT |  |  | [Source](../backend/routes/attendance.js#L1419) |
| GET | `/api/attendance/import-template` | Staff JWT |  | Status `500` | [Source](../backend/routes/attendance.js#L1436) |
| GET | `/api/attendance/list` | Staff JWT | List attendance rows (ADMIN/MANAGER) | Query `from`, `to`, `userId`<br>Status `500` | [Source](../backend/routes/attendance.js#L1040) |
| GET | `/api/attendance/me` | Staff JWT | Read the caller's own attendance history | Query `from`, `to`<br>Status `500` | [Source](../backend/routes/attendance.js#L740) |
| GET | `/api/attendance/regularization-requests` | Staff JWT |  | Query `status`<br>Status `400`, `500` | [Source](../backend/routes/attendance.js#L630) |
| POST | `/api/attendance/regularization-requests` | Staff JWT |  | Status `201`, `400`, `409`, `500` | [Source](../backend/routes/attendance.js#L586) |
| PATCH | `/api/attendance/regularization-requests/{requestId}` | Staff JWT |  | Body `decision`, `reviewNote`<br>Status `400`, `403`, `404`, `409`, `500` | [Source](../backend/routes/attendance.js#L650) |
| GET | `/api/attendance/regularization-requests/me` | Staff JWT |  | Status `500` | [Source](../backend/routes/attendance.js#L571) |
| GET | `/api/attendance/staff/{userId}` | Staff JWT | Read another user's attendance (ADMIN/MANAGER) | Query `from`, `to`<br>Status `400`, `404`, `500` | [Source](../backend/routes/attendance.js#L784) |
| GET | `/api/attendance/summary` | Staff JWT | Tenant attendance rollup (ADMIN/MANAGER) | Query `from`, `to`, `userId`<br>Status `400`, `500` | [Source](../backend/routes/attendance.js#L826) |

## api/attribution

| Method | Path | Access | Contract | Handler details | Source |
| --- | --- | --- | --- | --- | --- |
| GET | `/api/attribution/contact/{id}` | Staff JWT |  | Status `404`, `500` | [Source](../backend/routes/attribution.js#L243) |
| GET | `/api/attribution/first-touch-revenue` | Staff JWT |  | Status `500` | [Source](../backend/routes/attribution.js#L383) |
| GET | `/api/attribution/multi-touch-revenue` | Staff JWT |  | Status `500` | [Source](../backend/routes/attribution.js#L444) |
| GET | `/api/attribution/report` | Staff JWT |  | Query `from`, `to`<br>Status `500` | [Source](../backend/routes/attribution.js#L274) |
| GET | `/api/attribution/stats` | Staff JWT |  | Query `from`, `to`<br>Status `400`, `500` | [Source](../backend/routes/attribution.js#L126) |
| POST | `/api/attribution/track` | Staff JWT |  | Body `campaignId`, `channel`, `contactId`, `medium`, `source`, `url`<br>Status `201`, `400`, `404`, `500` | [Source](../backend/routes/attribution.js#L37) |
| GET | `/api/attribution/voyagr/summary` | Staff JWT |  | Query `days`<br>Status `400`, `500` | [Source](../backend/routes/attribution.js#L562) |

## api/audit

| Method | Path | Access | Contract | Handler details | Source |
| --- | --- | --- | --- | --- | --- |
| GET | `/api/audit` | Staff JWT | List audit-log entries | Query `action`, `entity`<br>Status `403`, `500` | [Source](../backend/routes/audit.js#L13) |

## api/audit-viewer

| Method | Path | Access | Contract | Handler details | Source |
| --- | --- | --- | --- | --- | --- |
| GET | `/api/audit-viewer` | Staff JWT | Browse the cross-entity audit log | Query `fields`, `from`, `limit`, `page`, `to`<br>Status `403`, `500` | [Source](../backend/routes/audit_viewer.js#L142) |
| GET | `/api/audit-viewer/entity/{entity}/{id}` | Staff JWT | Audit history for a specific entity row | Status `400`, `403`, `500` | [Source](../backend/routes/audit_viewer.js#L281) |
| GET | `/api/audit-viewer/export.csv` | Staff JWT | Export audit log as CSV (ADMIN) | Query `from`, `to`<br>Status `403`, `500` | [Source](../backend/routes/audit_viewer.js#L329) |
| GET | `/api/audit-viewer/stats` | Staff JWT | Audit-log rollup | Status `403`, `500` | [Source](../backend/routes/audit_viewer.js#L218) |

## api/auth

| Method | Path | Access | Contract | Handler details | Source |
| --- | --- | --- | --- | --- | --- |
| POST | `/api/auth/2fa/disable` | Staff JWT | Disable TOTP 2FA for the caller | Body `code`, `password`<br>Status `400`, `404`, `500` | [Source](../backend/routes/auth_2fa.js#L116) |
| POST | `/api/auth/2fa/enable` | Staff JWT | Begin TOTP 2FA enrollment | Body `code`<br>Status `400`, `404`, `500` | [Source](../backend/routes/auth_2fa.js#L82) |
| POST | `/api/auth/2fa/setup` | Staff JWT |  | Status `404`, `500` | [Source](../backend/routes/auth_2fa.js#L55) |
| POST | `/api/auth/2fa/verify` | Route-level | Verify TOTP code and activate 2FA | Body `code`, `tempToken`<br>Status `400`, `401`, `500` | [Source](../backend/routes/auth_2fa.js#L155) |
| POST | `/api/auth/check-email` | Route-level |  | Body `email`, `registrationTenantId`, `registrationVertical`<br>Status `500` | [Source](../backend/routes/auth.js#L398) |
| POST | `/api/auth/check-organization-name` | Route-level |  | Body `name`<br>Status `500` | [Source](../backend/routes/auth.js#L462) |
| POST | `/api/auth/customer/register` | Route-level |  | Body `email`, `name`, `password`, `phone`, `registrationTenantId`, `verificationToken`<br>Status `201`, `400`, `403`, `409`, `500` | [Source](../backend/routes/auth.js#L1435) |
| GET | `/api/auth/customer/tenants` | Staff JWT |  | Status `500` | [Source](../backend/routes/auth.js#L1418) |
| POST | `/api/auth/email-otp/request` | Route-level |  | Body `email`, `purpose`, `registrationTenantId`<br>Status `201`, `400`, `429`, `500` | [Source](../backend/routes/auth.js#L667) |
| POST | `/api/auth/email-otp/verify` | Route-level |  | Body `code`, `email`, `purpose`<br>Status `400`, `429`, `500` | [Source](../backend/routes/auth.js#L752) |
| POST | `/api/auth/forgot-password` | Route-level | Request password-reset email | Body `email`, `resetTenantId`<br>Header `host`, `origin`<br>Status `400`, `500` | [Source](../backend/routes/auth.js#L2147) |
| POST | `/api/auth/login` | Route-level | Authenticate and receive a JWT | Body `email`, `loginTenantId`, `password`<br>Status `400`, `401`, `409`, `500` | [Source](../backend/routes/auth.js#L1783) |
| POST | `/api/auth/logout` | Staff JWT |  | Status `500` | [Source](../backend/routes/auth.js#L3182) |
| GET | `/api/auth/me` | Staff JWT |  | Status `404`, `500` | [Source](../backend/routes/auth.js#L2349) |
| PUT | `/api/auth/me` | Staff JWT |  | Body `currentPassword`, `email`, `name`, `newPassword`, `phone`<br>Status `400`, `500` | [Source](../backend/routes/auth.js#L2532) |
| DELETE | `/api/auth/me/account` | Staff JWT |  | Body `code`, `confirmDestructive`, `password`, `successorAdminId`<br>Status `400`, `404`, `409`, `500` | [Source](../backend/routes/auth.js#L2920) |
| GET | `/api/auth/me/permissions` | Staff JWT |  | Status `404`, `500` | [Source](../backend/routes/auth.js#L2450) |
| DELETE | `/api/auth/me/profile-picture` | Staff JWT |  | Status `404`, `500` | [Source](../backend/routes/auth.js#L2790) |
| POST | `/api/auth/me/profile-picture` | Staff JWT |  | Status `400`, `404`, `415`, `500`, `503` | [Source](../backend/routes/auth.js#L2694) |
| POST | `/api/auth/phone-otp/request` | Staff JWT |  | Body `phone`, `purpose`<br>Status `201`, `400`, `429`, `500` | [Source](../backend/routes/auth.js#L810) |
| POST | `/api/auth/phone-otp/verify` | Staff JWT |  | Body `code`, `phone`, `purpose`<br>Status `400`, `429`, `500` | [Source](../backend/routes/auth.js#L862) |
| POST | `/api/auth/public/lead-inquiry` | Route-level |  | Body `company`, `companySize`, `email`, `name`, `phone`<br>Status `200`, `201`, `400`, `500`, `503` | [Source](../backend/routes/auth.js#L218) |
| GET | `/api/auth/public/tenants` | Route-level |  | Status `500` | [Source](../backend/routes/auth.js#L196) |
| POST | `/api/auth/register` | Route-level | Self-serve user registration | Body `email`, `name`, `organizationName`, `password`, `phone`, `themePreference`, `verificationToken`, `vertical`<br>Status `201`, `400`, `403`, `409`, `500` | [Source](../backend/routes/auth.js#L920) |
| POST | `/api/auth/reset-password` | Route-level | Reset password with one-time token | Body `newPassword`, `token`<br>Status `400`, `500` | [Source](../backend/routes/auth.js#L2290) |
| GET | `/api/auth/sessions` | Staff JWT |  | Status `500` | [Source](../backend/routes/auth.js#L3246) |
| DELETE | `/api/auth/sessions/{jti}` | Staff JWT |  | Status `400`, `500` | [Source](../backend/routes/auth.js#L3282) |
| POST | `/api/auth/signup` | Route-level | Register a new tenant + admin user | Body `email`, `name`, `organizationName`, `password`, `phone`, `themePreference`, `verificationToken`, `vertical`<br>Status `201`, `400`, `403`, `409`, `500` | [Source](../backend/routes/auth.js#L1172) |
| POST | `/api/auth/step-up` | Staff JWT | Issue a short-lived elevated session | Body `password`, `totpCode`<br>Status `400`, `401`, `500` | [Source](../backend/routes/auth_stepup.js#L78) |
| POST | `/api/auth/tenant-switch` | Staff JWT |  | Status `410` | [Source](../backend/routes/auth.js#L3150) |
| GET | `/api/auth/tenants` | Staff JWT |  | Status `500` | [Source](../backend/routes/auth.js#L3122) |
| GET | `/api/auth/users` | Staff JWT |  | Status `500` | [Source](../backend/routes/auth.js#L2031) |
| DELETE | `/api/auth/users/{id}` | Staff JWT |  | Status `404`, `500` | [Source](../backend/routes/auth.js#L2098) |
| PUT | `/api/auth/users/{id}/role` | Staff JWT |  | Body `role`<br>Status `404`, `500` | [Source](../backend/routes/auth.js#L2054) |

## api/billing

| Method | Path | Access | Contract | Handler details | Source |
| --- | --- | --- | --- | --- | --- |
| GET | `/api/billing` | Staff JWT | List invoices | Query `fields`, `subBrand`<br>Status `400`, `500` | [Source](../backend/routes/billing.js#L1052) |
| POST | `/api/billing` | Staff JWT | Create an invoice | Body `amount`, `billingAddress`, `contactId`, `currency`, `customerAddress`, `customerEmail`, `customerName`, `customerPhone`, `dealId`, `dueDate`, `gstin`, `issuedDate`, `lineItems`, `patientId`, `paymentAllocations`, `paymentMode`, `shippingAddress`, `subBrand`, `visitId`<br>Status `201`, `400`, `409`, `500` | [Source](../backend/routes/billing.js#L1342) |
| DELETE | `/api/billing/{id}` | Staff JWT |  |  | [Source](../backend/routes/billing.js#L4207) |
| GET | `/api/billing/{id}` | Staff JWT | Get an invoice | Status `400`, `404`, `500` | [Source](../backend/routes/billing.js#L1304) |
| PATCH | `/api/billing/{id}` | Staff JWT |  | Body `amount`, `dueDate`, `isRecurring`, `recurFrequency`<br>Status `400`, `404`, `422`, `500` | [Source](../backend/routes/billing.js#L2102) |
| POST | `/api/billing/{id}/credit-note` | Staff JWT | Issue a credit note against an invoice | Body `amount`, `reason`<br>Status `201`, `400`, `404`, `500` | [Source](../backend/routes/billing.js#L4113) |
| POST | `/api/billing/{id}/mark-paid` | Staff JWT | Mark an invoice as paid (manual / offline payment) | Body `paidAt`, `paymentMethod`, `transactionRef`<br>Status `200`, `400`, `404`, `422`, `500` | [Source](../backend/routes/billing.js#L2217) |
| POST | `/api/billing/{id}/pay` | Staff JWT | Charge an invoice via configured payment gateway | Body `paymentMethod`<br>Status `404`, `500` | [Source](../backend/routes/billing.js#L2380) |
| PUT | `/api/billing/{id}/pay` | Staff JWT |  | Body `paymentMethod`<br>Status `404`, `500` | [Source](../backend/routes/billing.js#L2465) |
| POST | `/api/billing/{id}/payment-link` | Staff JWT |  | Status `400`, `404`, `500`, `502` | [Source](../backend/routes/billing.js#L3991) |
| GET | `/api/billing/{id}/pdf` | Staff JWT | Download invoice PDF | Status `404`, `500` | [Source](../backend/routes/billing.js#L3682) |
| PUT | `/api/billing/{id}/recurring` | Staff JWT |  | Body `isRecurring`, `recurFrequency`<br>Status `404`, `500` | [Source](../backend/routes/billing.js#L3878) |
| POST | `/api/billing/{id}/refund` | Staff JWT | Refund a paid invoice (ADMIN/MANAGER) | Body `reason`<br>Status `400`, `404`, `500` | [Source](../backend/routes/billing.js#L4047) |
| POST | `/api/billing/{id}/void` | Staff JWT |  |  | [Source](../backend/routes/billing.js#L3982) |
| PUT | `/api/billing/{id}/void` | Staff JWT | Void an invoice (ADMIN/MANAGER) |  | [Source](../backend/routes/billing.js#L3975) |
| GET | `/api/billing/export/ca-summary.csv` | Staff JWT |  | Status `200`, `400`, `404`, `500` | [Source](../backend/routes/billing.js#L876) |
| GET | `/api/billing/export/tally.xml` | Staff JWT |  | Status `200`, `400`, `404`, `500` | [Source](../backend/routes/billing.js#L818) |
| POST | `/api/billing/public/confirm-payment` | Route-level |  | Body `razorpay_payment_id`, `razorpay_payment_link_id`, `razorpay_payment_link_reference_id`, `razorpay_payment_link_status`, `razorpay_signature`<br>Status `400`, `404`, `500` | [Source](../backend/routes/billing.js#L2557) |
| GET | `/api/billing/public/receipt` | Route-level |  | Query `plinkId`<br>Status `200`, `400`, `404`, `500` | [Source](../backend/routes/billing.js#L3176) |
| POST | `/api/billing/recurring/run` | Staff JWT | Manually trigger the recurring-invoice engine (ADMIN) | Status `500` | [Source](../backend/routes/billing.js#L4241) |
| GET | `/api/billing/stats` | Staff JWT | Aggregate invoice statistics | Query `from`, `to`<br>Status `400`, `500` | [Source](../backend/routes/billing.js#L1201) |

## api/booking-expedia

| Method | Path | Access | Contract | Handler details | Source |
| --- | --- | --- | --- | --- | --- |
| POST | `/api/booking-expedia/book` | Staff JWT |  | Body `checkInDate`, `checkOutDate`, `guestNames`, `hotelId`, `provider`, `roomType`, `subBrand`<br>Status `400` | [Source](../backend/routes/booking_expedia.js#L157) |
| POST | `/api/booking-expedia/cancel/{bookingId}` | Staff JWT |  | Body `provider`, `reason` | [Source](../backend/routes/booking_expedia.js#L242) |
| GET | `/api/booking-expedia/cap-status` | Staff JWT |  | Status `402`, `500` | [Source](../backend/routes/booking_expedia.js#L283) |
| POST | `/api/booking-expedia/search` | Staff JWT | [TRAVEL] Search Booking.com / Expedia inventory | Body `checkInDate`, `checkOutDate`, `destinationCity`, `guests`, `provider`, `rooms`, `subBrand`<br>Status `400` | [Source](../backend/routes/booking_expedia.js#L99) |

## api/booking-pages

| Method | Path | Access | Contract | Handler details | Source |
| --- | --- | --- | --- | --- | --- |
| GET | `/api/booking-pages` | Staff JWT | List booking pages | Query `fields`<br>Status `500` | [Source](../backend/routes/booking_pages.js#L147) |
| POST | `/api/booking-pages` | Staff JWT | Create a booking page | Body `availability`, `bufferMins`, `contactEmail`, `contactPhone`, `description`, `durationMins`, `featuredServiceIds`, `heroHeadline`, `heroImageUrl`, `heroSubheadline`, `hoursJson`, `isActive`, `logoUrl`, `title`<br>Status `201`, `400`, `500` | [Source](../backend/routes/booking_pages.js#L200) |
| DELETE | `/api/booking-pages/{id}` | Staff JWT | Delete a booking page | Status `404`, `500` | [Source](../backend/routes/booking_pages.js#L417) |
| PUT | `/api/booking-pages/{id}` | Staff JWT | Update a booking page | Body `availability`, `bufferMins`, `contactEmail`, `contactPhone`, `description`, `durationMins`, `featuredServiceIds`, `heroHeadline`, `heroImageUrl`, `heroSubheadline`, `hoursJson`, `isActive`, `logoUrl`, `title`<br>Status `404`, `500` | [Source](../backend/routes/booking_pages.js#L375) |
| GET | `/api/booking-pages/{id}/bookings` | Staff JWT | List bookings against a page | Status `404`, `500` | [Source](../backend/routes/booking_pages.js#L432) |
| POST | `/api/booking-pages/{id}/cancel/{bookingId}` | Staff JWT | Cancel a specific booking | Status `404`, `500` | [Source](../backend/routes/booking_pages.js#L450) |
| POST | `/api/booking-pages/{id}/upload` | Staff JWT | Upload a page-banner image (multipart) | Query `kind`<br>Body `kind`<br>Status `201`, `400`, `404`, `500`<br>Upload `file` | [Source](../backend/routes/booking_pages.js#L478) |
| GET | `/api/booking-pages/public/{slug}` | Route-level | [PUBLIC] Render a booking page by slug | Status `404`, `500` | [Source](../backend/routes/booking_pages.js#L505) |
| POST | `/api/booking-pages/public/{slug}/book` | Route-level | [PUBLIC] Create a booking against a public page | Body `contactEmail`, `contactName`, `contactPhone`, `notes`, `scheduledAt`<br>Status `201`, `400`, `404`, `409`, `500` | [Source](../backend/routes/booking_pages.js#L572) |
| GET | `/api/booking-pages/public/{slug}/slots` | Route-level | [PUBLIC] Available slots for a booking page | Query `date`<br>Status `400`, `404`, `500` | [Source](../backend/routes/booking_pages.js#L554) |
| GET | `/api/booking-pages/stats` | Staff JWT | Booking-page KPIs | Query `from`, `to`<br>Status `400`, `500` | [Source](../backend/routes/booking_pages.js#L282) |

## api/brand-kits

| Method | Path | Access | Contract | Handler details | Source |
| --- | --- | --- | --- | --- | --- |
| GET | `/api/brand-kits` | Staff JWT | List brand kits for the tenant | Query `fields`, `isActive`, `subBrand`<br>Status `500` | [Source](../backend/routes/brand_kits.js#L327) |
| POST | `/api/brand-kits` | Staff JWT |  | Status `201`, `403`, `409`, `500` | [Source](../backend/routes/brand_kits.js#L453) |
| DELETE | `/api/brand-kits/{id}` | Staff JWT |  | Status `204`, `400`, `403`, `404`, `422`, `500` | [Source](../backend/routes/brand_kits.js#L695) |
| GET | `/api/brand-kits/{id}` | Staff JWT | Read a brand kit by id | Status `400`, `403`, `404`, `500` | [Source](../backend/routes/brand_kits.js#L424) |
| PUT | `/api/brand-kits/{id}` | Staff JWT |  | Status `400`, `403`, `404`, `500` | [Source](../backend/routes/brand_kits.js#L530) |
| POST | `/api/brand-kits/{id}/copy-from/{sourceId}` | Staff JWT |  | Status `201`, `400`, `403`, `404`, `500` | [Source](../backend/routes/brand_kits.js#L1021) |
| DELETE | `/api/brand-kits/{id}/logo` | Staff JWT |  | Status `200`, `400`, `403`, `404`, `500` | [Source](../backend/routes/brand_kits.js#L647) |
| POST | `/api/brand-kits/{id}/revert/{version}` | Staff JWT |  | Status `201`, `400`, `403`, `404`, `500` | [Source](../backend/routes/brand_kits.js#L917) |
| POST | `/api/brand-kits/{id}/set-default` | Staff JWT |  | Status `400`, `403`, `404`, `500` | [Source](../backend/routes/brand_kits.js#L1144) |
| GET | `/api/brand-kits/{id}/versions` | Staff JWT | Read a brand kit's version history | Status `400`, `403`, `404`, `500` | [Source](../backend/routes/brand_kits.js#L874) |
| GET | `/api/brand-kits/active/{subBrand}` | Staff JWT | Read the active brand kit for a sub-brand (authenticated) | Status `403`, `500` | [Source](../backend/routes/brand_kits.js#L398) |
| GET | `/api/brand-kits/by-subbrand/{subBrand}` | Staff JWT | [PUBLIC] Read the public-safe brand kit for a sub-brand | Query `tenantId`<br>Status `400`, `404`, `500` | [Source](../backend/routes/brand_kits.js#L268) |
| GET | `/api/brand-kits/effective/{subBrand}` | Staff JWT |  | Status `403`, `500` | [Source](../backend/routes/brand_kits.js#L1113) |
| POST | `/api/brand-kits/upload` | Staff JWT |  | Body `assetType`, `subBrand`<br>Status `201`, `400`, `403`, `500` | [Source](../backend/routes/brand_kits.js#L777) |

## api/calendar

| Method | Path | Access | Contract | Handler details | Source |
| --- | --- | --- | --- | --- | --- |
| GET | `/api/calendar/events` | Staff JWT | List unified calendar events (CRM + Google + Outlook) | Query `limit`<br>Status `500` | [Source](../backend/routes/calendar.js#L7) |
| DELETE | `/api/calendar/events/{id}` | Staff JWT |  |  | [Source](../backend/routes/calendar_events.js#L10) |
| PUT | `/api/calendar/events/{id}` | Staff JWT |  |  | [Source](../backend/routes/calendar_events.js#L7) |
| GET | `/api/calendar/google/callback` | Route-level |  | Query `code`, `error`, `state` | [Source](../backend/routes/calendar_google.js#L176) |
| GET | `/api/calendar/google/connect` | Staff JWT | OAuth-2 connect for Google Calendar | Status `500` | [Source](../backend/routes/calendar_google.js#L147) |
| DELETE | `/api/calendar/google/disconnect` | Staff JWT |  | Status `500` | [Source](../backend/routes/calendar_google.js#L920) |
| GET | `/api/calendar/google/events` | Staff JWT |  | Status `404`, `500` | [Source](../backend/routes/calendar_google.js#L414) |
| POST | `/api/calendar/google/events` | Staff JWT |  | Body `allDay`, `attendees`, `conferencing`, `contactId`, `createMeet`, `createZoom`, `crmEventType`, `dealId`, `description`, `endDate`, `endTime`, `location`, `recurrence`, `startDate`, `startTime`, `title`<br>Status `201`, `400`, `401`, `409` | [Source](../backend/routes/calendar_google.js#L446) |
| GET | `/api/calendar/google/slots` | Staff JWT |  | Status `400`, `401` | [Source](../backend/routes/calendar_google.js#L772) |
| POST | `/api/calendar/google/sync` | Staff JWT |  | Status `401`, `500`, `503` | [Source](../backend/routes/calendar_google.js#L256) |
| GET | `/api/calendar/integrations` | Staff JWT |  | Status `500` | [Source](../backend/routes/calendar.js#L20) |
| GET | `/api/calendar/outlook/callback` | Route-level |  | Query `code`, `state`<br>Status `400`, `500` | [Source](../backend/routes/calendar_outlook.js#L112) |
| GET | `/api/calendar/outlook/connect` | Staff JWT | OAuth-2 connect for Outlook Calendar | Status `500` | [Source](../backend/routes/calendar_outlook.js#L91) |
| DELETE | `/api/calendar/outlook/disconnect` | Staff JWT |  | Status `500` | [Source](../backend/routes/calendar_outlook.js#L579) |
| GET | `/api/calendar/outlook/events` | Staff JWT |  | Status `404`, `500` | [Source](../backend/routes/calendar_outlook.js#L293) |
| POST | `/api/calendar/outlook/events` | Staff JWT |  | Body `attendees`, `conferencing`, `contactId`, `createMeet`, `createZoom`, `dealId`, `description`, `endTime`, `startTime`, `title`<br>Status `201`, `400`, `401`, `404`, `409`, `500`, `502` | [Source](../backend/routes/calendar_outlook.js#L323) |
| GET | `/api/calendar/outlook/slots` | Staff JWT |  | Status `400`, `401`, `404`, `500`, `502` | [Source](../backend/routes/calendar_outlook.js#L502) |
| POST | `/api/calendar/outlook/sync` | Staff JWT |  | Status `401`, `404`, `500`, `502` | [Source](../backend/routes/calendar_outlook.js#L187) |
| GET | `/api/calendar/upcoming` | Staff JWT |  | Status `500` | [Source](../backend/routes/calendar.js#L32) |

## api/callified

| Method | Path | Access | Contract | Handler details | Source |
| --- | --- | --- | --- | --- | --- |
| GET | `/api/callified/auto-campaign-rules` | Staff JWT |  | Status `500` | [Source](../backend/routes/callified.js#L1254) |
| PUT | `/api/callified/auto-campaign-rules` | Staff JWT |  | Status `400`, `500` | [Source](../backend/routes/callified.js#L1318) |
| GET | `/api/callified/calls` | Staff JWT |  | Query `from`, `limit`, `mode`, `page`, `search`, `status`, `to`, `userId`<br>Status `500` | [Source](../backend/routes/callified.js#L635) |
| GET | `/api/callified/calls/{callId}/details` | Staff JWT |  | Status `500`, `503` | [Source](../backend/routes/callified.js#L558) |
| GET | `/api/callified/calls/{callId}/result` | Staff JWT |  | Status `500` | [Source](../backend/routes/callified.js#L183) |
| GET | `/api/callified/calls/agents` | Staff JWT |  | Status `500` | [Source](../backend/routes/callified.js#L749) |
| POST | `/api/callified/calls/initiate` | Staff JWT |  | Body `intent`, `leadId`, `persona`, `subBrand`, `toPhone`<br>Status `400`, `402`, `403`, `500` | [Source](../backend/routes/callified.js#L104) |
| GET | `/api/callified/calls/lead/{leadId}/attempts` | Staff JWT |  | Status `500` | [Source](../backend/routes/callified.js#L801) |
| GET | `/api/callified/calls/lead/{leadId}/latest` | Staff JWT |  | Status `500` | [Source](../backend/routes/callified.js#L852) |
| GET | `/api/callified/campaigns` | Staff JWT |  | Status `500`, `503` | [Source](../backend/routes/callified.js#L292) |
| POST | `/api/callified/campaigns/{campaignId}/dial-all` | Staff JWT |  | Status `400`, `402`, `403`, `500`, `503` | [Source](../backend/routes/callified.js#L1403) |
| GET | `/api/callified/campaigns/with-lead-counts` | Staff JWT |  | Status `500`, `503` | [Source](../backend/routes/callified.js#L1354) |
| GET | `/api/callified/cap-status` | Staff JWT |  | Status `402`, `500` | [Source](../backend/routes/callified.js#L207) |
| GET | `/api/callified/dial-jobs` | Staff JWT |  | Query `history`, `includeQueues`, `toolbar` | [Source](../backend/routes/generic_lead_dial_jobs.js#L49) |
| POST | `/api/callified/dial-jobs` | Staff JWT |  | Body `startStoppedId`<br>Status `202`, `400`, `409` | [Source](../backend/routes/generic_lead_dial_jobs.js#L214) |
| GET | `/api/callified/dial-jobs/{id}/details` | Staff JWT |  | Query `audience`, `history`, `page`<br>Status `400`, `404` | [Source](../backend/routes/generic_lead_dial_jobs.js#L125) |
| POST | `/api/callified/dial-jobs/{jobId}/cancel` | Staff JWT |  | Status `404` | [Source](../backend/routes/generic_lead_dial_jobs.js#L243) |
| GET | `/api/callified/dial-jobs/control` | Staff JWT |  |  | [Source](../backend/routes/generic_lead_dial_jobs.js#L24) |
| PUT | `/api/callified/dial-jobs/control` | Staff JWT |  | Body `paused`<br>Status `400`, `403` | [Source](../backend/routes/generic_lead_dial_jobs.js#L30) |
| POST | `/api/callified/dial-jobs/preview` | Staff JWT |  |  | [Source](../backend/routes/generic_lead_dial_jobs.js#L209) |
| GET | `/api/callified/enabled` | Staff JWT |  | Status `500` | [Source](../backend/routes/callified.js#L246) |
| POST | `/api/callified/leads/{leadId}/browser-call` | Staff JWT |  | Body `campaignId`, `exotelAccountId`, `interest`, `scheduledCallId`<br>Status `400`, `429` | [Source](../backend/routes/callified.js#L421) |
| POST | `/api/callified/leads/{leadId}/call` | Staff JWT |  | Body `campaignId`, `interest`<br>Status `400`, `402`, `403`, `404`, `429`, `500`, `503` | [Source](../backend/routes/callified.js#L321) |
| POST | `/api/callified/leads/{leadId}/classify` | Staff JWT |  | Status `400`, `404`, `500` | [Source](../backend/routes/callified.js#L903) |
| POST | `/api/callified/leads/{leadId}/ensure-hot-assigned` | Staff JWT |  | Status `400`, `404`, `500` | [Source](../backend/routes/callified.js#L1185) |
| PUT | `/api/callified/leads/{leadId}/lead-status` | Staff JWT |  | Body `status`<br>Status `400`, `404`, `500` | [Source](../backend/routes/callified.js#L970) |
| DELETE | `/api/callified/leads/call-status-history` | Staff JWT |  | Status `500` | [Source](../backend/routes/callified.js#L1158) |
| GET | `/api/callified/leads/call-status-history` | Staff JWT |  | Status `500` | [Source](../backend/routes/callified.js#L1102) |
| GET | `/api/callified/leads/call-summary` | Staff JWT |  | Query `contactIds`<br>Status `500` | [Source](../backend/routes/callified.js#L1530) |
| POST | `/api/callified/leads/ensure-assigned` | Staff JWT |  | Body `contactIds`<br>Status `500` | [Source](../backend/routes/callified.js#L1045) |
| POST | `/api/callified/leads/sync-call-statuses` | Staff JWT |  | Status `500` | [Source](../backend/routes/callified.js#L1233) |
| GET | `/api/callified/recordings/*` | Staff JWT |  | Header `range`<br>Status `413` | [Source](../backend/routes/callified.js#L493) |
| GET | `/api/callified/status` | Staff JWT |  | Status `500` | [Source](../backend/routes/callified.js#L263) |

## api/canned-responses

| Method | Path | Access | Contract | Handler details | Source |
| --- | --- | --- | --- | --- | --- |
| GET | `/api/canned-responses` | Staff JWT | List canned-response snippets | Query `category`, `fields`<br>Status `500` | [Source](../backend/routes/canned_responses.js#L16) |
| POST | `/api/canned-responses` | Staff JWT |  | Body `category`, `content`, `name`<br>Status `201`, `400`, `500` | [Source](../backend/routes/canned_responses.js#L50) |
| DELETE | `/api/canned-responses/{id}` | Staff JWT |  | Status `204`, `400`, `404`, `500` | [Source](../backend/routes/canned_responses.js#L101) |
| PUT | `/api/canned-responses/{id}` | Staff JWT |  | Body `category`, `content`, `name`<br>Status `400`, `404`, `500` | [Source](../backend/routes/canned_responses.js#L74) |

## api/chatbots

| Method | Path | Access | Contract | Handler details | Source |
| --- | --- | --- | --- | --- | --- |
| GET | `/api/chatbots` | Staff JWT | List chatbots | Query `fields`<br>Status `500` | [Source](../backend/routes/chatbots.js#L124) |
| POST | `/api/chatbots` | Staff JWT |  | Body `flow`, `name`<br>Status `400`, `500` | [Source](../backend/routes/chatbots.js#L180) |
| DELETE | `/api/chatbots/{id}` | Staff JWT |  | Status `404`, `500` | [Source](../backend/routes/chatbots.js#L363) |
| GET | `/api/chatbots/{id}` | Staff JWT |  | Status `404`, `500` | [Source](../backend/routes/chatbots.js#L329) |
| PUT | `/api/chatbots/{id}` | Staff JWT |  | Body `flow`, `isActive`, `name`<br>Status `404`, `500` | [Source](../backend/routes/chatbots.js#L343) |
| POST | `/api/chatbots/{id}/activate` | Staff JWT |  | Status `404`, `500` | [Source](../backend/routes/chatbots.js#L379) |
| GET | `/api/chatbots/{id}/conversations` | Staff JWT |  | Status `404`, `500` | [Source](../backend/routes/chatbots.js#L409) |
| POST | `/api/chatbots/{id}/deactivate` | Staff JWT |  | Status `404`, `500` | [Source](../backend/routes/chatbots.js#L394) |
| POST | `/api/chatbots/chat/{botId}` | Route-level |  | Body `message`, `previewTenantId`, `visitorId`<br>Status `400`, `403`, `404`, `500` | [Source](../backend/routes/chatbots.js#L432) |
| GET | `/api/chatbots/stats` | Staff JWT |  | Query `from`, `to`<br>Status `400`, `500` | [Source](../backend/routes/chatbots.js#L235) |

## api/commissions

| Method | Path | Access | Contract | Handler details | Source |
| --- | --- | --- | --- | --- | --- |
| PUT | `/api/commissions/plots/{plotSiteId}/rules` | Staff JWT |  | Body `rules` | [Source](../backend/routes/plot_commissions.js#L457) |
| GET | `/api/commissions/records` | Staff JWT |  | Query `plotSiteId` | [Source](../backend/routes/plot_commissions.js#L281) |
| POST | `/api/commissions/records/{plotSiteId}/complete-payment` | Staff JWT |  | Body `amount`, `paymentMode`, `transactionRef` | [Source](../backend/routes/plot_commissions.js#L356) |
| POST | `/api/commissions/records/{plotSiteId}/invoice` | Staff JWT |  | Body `invoiceNote`, `note`, `proofScreenshotFilename`, `proofScreenshotUrl`, `screenshotFilename`, `screenshotUrl` | [Source](../backend/routes/plot_commissions.js#L291) |
| GET | `/api/commissions/workspace` | Staff JWT |  |  | [Source](../backend/routes/plot_commissions.js#L273) |

## api/communications

| Method | Path | Access | Contract | Handler details | Source |
| --- | --- | --- | --- | --- | --- |
| GET | `/api/communications/calls` | Staff JWT | List call logs (ADMIN/MANAGER) | Query `limit`, `page`<br>Status `403`, `500` | [Source](../backend/routes/communications.js#L774) |
| GET | `/api/communications/inbox` | Staff JWT | Read the unified inbox (email + SMS + WhatsApp + call logs) | Query `dateFrom`, `dateTo`, `folder`, `limit`, `page`, `q`<br>Status `400`, `403`, `500` | [Source](../backend/routes/communications.js#L321) |
| POST | `/api/communications/inbox/{id}/read` | Staff JWT |  | Status `400`, `403`, `404`, `500` | [Source](../backend/routes/communications.js#L444) |
| POST | `/api/communications/inbox/mark-all-read` | Staff JWT |  | Status `403`, `500` | [Source](../backend/routes/communications.js#L408) |
| POST | `/api/communications/inbox/mark-all-unread` | Staff JWT |  | Status `403`, `500` | [Source](../backend/routes/communications.js#L428) |
| POST | `/api/communications/log-call` | Staff JWT | Log a call against a contact (ADMIN/MANAGER) | Body `contactId`, `direction`, `duration`, `notes`, `recordingUrl`<br>Status `201`, `403`, `500` | [Source](../backend/routes/communications.js#L818) |
| POST | `/api/communications/send-email` | Staff JWT | Send an email from the unified inbox composer (ADMIN/MANAGER) | Body `bcc`, `body`, `cc`, `contactId`, `subject`, `to`<br>Status `200`, `400`, `401`, `403`, `500`, `503` | [Source](../backend/routes/communications.js#L503) |
| GET | `/api/communications/track/{trackingId}/click` | Route-level | [PUBLIC] Click-tracking redirect | Query `url` | [Source](../backend/routes/communications.js#L871) |
| GET | `/api/communications/track/{trackingId}/open.gif` | Route-level | [PUBLIC] 1x1 open-tracking pixel | Header `user-agent` | [Source](../backend/routes/communications.js#L848) |
| GET | `/api/communications/tracking/{emailId}` | Staff JWT | Tracking history for one email (ADMIN/MANAGER) | Status `403`, `500` | [Source](../backend/routes/communications.js#L903) |

## api/contact-views

| Method | Path | Access | Contract | Handler details | Source |
| --- | --- | --- | --- | --- | --- |
| GET | `/api/contact-views` | Staff JWT |  | Status `500` | [Source](../backend/routes/contact_views.js#L56) |
| POST | `/api/contact-views` | Staff JWT |  | Body `contactIds`, `name`<br>Status `201`, `400`, `409`, `413`, `500` | [Source](../backend/routes/contact_views.js#L113) |
| DELETE | `/api/contact-views/{id}` | Staff JWT |  | Status `400`, `403`, `404`, `500` | [Source](../backend/routes/contact_views.js#L266) |
| PUT | `/api/contact-views/{id}` | Staff JWT |  | Body `contactIds`, `name`<br>Status `400`, `403`, `404`, `409`, `413`, `500` | [Source](../backend/routes/contact_views.js#L182) |
| GET | `/api/contact-views/{id}/members` | Staff JWT |  | Status `400`, `404`, `500` | [Source](../backend/routes/contact_views.js#L88) |

## api/contacts

| Method | Path | Access | Contract | Handler details | Source |
| --- | --- | --- | --- | --- | --- |
| GET | `/api/contacts` | Staff JWT | List contacts | Query `afterId`, `assignedToId`, `callifiedCampaignId`, `callifiedCampaignIds`, `callifiedLeadStatus`, `count`, `fields`, `filters`, `from`, `includeCrmStatuses`, `includeDealCount`, `includeDeleted`, `leadSource`, `limit`, `nameStartsWith`, `offset`, `page`, `q`, `scoreMax`, `scoreMin`, `sortBy`, `sortDirection`, `source`, `status`, `to`, `unassigned`, `viewId`<br>Status `400`, `404`, `500` | [Source](../backend/routes/contacts.js#L1637) |
| POST | `/api/contacts` | Staff JWT | Create a contact | Query `force`<br>Body `createdBy`, `createdById`, `customFields`, `email`, `name`, `skipInitialAssignee`, `tags`, `tagsJson`, `updatedBy`, `updatedById`<br>Status `201`, `409`, `500` | [Source](../backend/routes/contacts.js#L3106) |
| DELETE | `/api/contacts/{id}` | Staff JWT | Soft-delete a contact (ADMIN only) | Body `deletionReason`<br>Status `404`, `500` | [Source](../backend/routes/contacts.js#L5337) |
| GET | `/api/contacts/{id}` | Staff JWT | Get one contact | Query `includeDeleted`<br>Status `400`, `404`, `500` | [Source](../backend/routes/contacts.js#L3030) |
| PATCH | `/api/contacts/{id}` | Staff JWT | Partially update a contact | Body `callifiedCampaignId`, `createdBy`, `createdById`, `customFields`, `lifecycleTransitionReason`, `tags`, `tagsJson`, `updatedBy`, `updatedById`<br>Status `400`, `404`, `500` | [Source](../backend/routes/contacts.js#L4420) |
| PUT | `/api/contacts/{id}` | Staff JWT | Update a contact | Body `callifiedCampaignId`, `createdBy`, `createdById`, `customFields`, `lifecycleTransitionReason`, `tags`, `tagsJson`, `updatedBy`, `updatedById`<br>Status `400`, `404`, `500` | [Source](../backend/routes/contacts.js#L4419) |
| GET | `/api/contacts/{id}/activities` | Staff JWT |  | Query `excludeType`, `limit`, `page`, `type`<br>Status `400`, `404`, `500` | [Source](../backend/routes/contacts.js#L3667) |
| POST | `/api/contacts/{id}/activities` | Staff JWT | Log an activity (call / note / meeting) on a contact | Body `description`, `richDescriptionBase64`, `type`<br>Status `201`, `400`, `404`, `500` | [Source](../backend/routes/contacts.js#L3789) |
| DELETE | `/api/contacts/{id}/activities/{activityId}` | Staff JWT |  | Status `400`, `404`, `500` | [Source](../backend/routes/contacts.js#L3884) |
| PATCH | `/api/contacts/{id}/activities/{activityId}` | Staff JWT |  | Body `description`, `richDescriptionBase64`<br>Status `400`, `404`, `500` | [Source](../backend/routes/contacts.js#L3835) |
| PUT | `/api/contacts/{id}/assign` | Staff JWT |  | Body `assignedToId`<br>Status `400`, `403`, `404`, `409`, `500` | [Source](../backend/routes/contacts.js#L4576) |
| GET | `/api/contacts/{id}/attachments` | Staff JWT |  | Status `404`, `500` | [Source](../backend/routes/contacts.js#L5139) |
| POST | `/api/contacts/{id}/attachments` | Staff JWT |  | Header `content-type`<br>Status `201`, `400`, `404`, `500` | [Source](../backend/routes/contacts.js#L5209) |
| GET | `/api/contacts/{id}/attachments/{attachId}/preview` | Staff JWT |  | Status `404` | [Source](../backend/routes/contacts.js#L5166) |
| GET | `/api/contacts/{id}/lifecycle-history` | Staff JWT |  | Status `400`, `404`, `500` | [Source](../backend/routes/contacts.js#L2905) |
| POST | `/api/contacts/{id}/restore` | Staff JWT |  | Status `410` | [Source](../backend/routes/contacts.js#L5403) |
| POST | `/api/contacts/{id}/resummarize-capture` | Staff JWT |  | Status `400`, `404`, `409`, `500` | [Source](../backend/routes/contacts.js#L3951) |
| POST | `/api/contacts/{id}/summarize-chat` | Staff JWT |  | Status `400`, `404`, `409`, `500` | [Source](../backend/routes/contacts.js#L3908) |
| GET | `/api/contacts/assignees` | Staff JWT |  | Status `404`, `500` | [Source](../backend/routes/contacts.js#L1614) |
| DELETE | `/api/contacts/attachments/{attachId}` | Staff JWT |  | Status `404`, `500` | [Source](../backend/routes/contacts.js#L5308) |
| PUT | `/api/contacts/bulk-assign` | Staff JWT |  | Body `assignedToId`, `contactIds`<br>Status `400`, `500` | [Source](../backend/routes/contacts.js#L3458) |
| PUT | `/api/contacts/bulk-assign-campaign` | Staff JWT |  | Body `callifiedCampaignId`, `contactIds`<br>Status `400`, `500` | [Source](../backend/routes/contacts.js#L3558) |
| DELETE | `/api/contacts/bulk-delete` | Staff JWT |  | Body `contactIds`, `deletionReason`<br>Status `400`, `500` | [Source](../backend/routes/contacts.js#L3598) |
| GET | `/api/contacts/by-status` | Staff JWT | Bucketed counts by status |  | [Source](../backend/routes/contacts.js#L1610) |
| POST | `/api/contacts/duplicates/dismiss` | Staff JWT |  | Body `contactIds`, `groupKey`, `primaryId`, `reason`, `secondaryIds`<br>Status `400`, `404`, `500` | [Source](../backend/routes/contacts.js#L5061) |
| GET | `/api/contacts/duplicates/find` | Staff JWT | Find probable-duplicate contact clusters | Status `500` | [Source](../backend/routes/contacts.js#L4714) |
| GET | `/api/contacts/filter-fields` | Staff JWT |  | Status `500` | [Source](../backend/routes/contacts.js#L2221) |
| GET | `/api/contacts/filter-values/{field}` | Staff JWT |  | Query `includeCrmStatuses`, `q`, `ruleValues`, `status`<br>Status `404`, `500` | [Source](../backend/routes/contacts.js#L2298) |
| POST | `/api/contacts/import-csv` | Staff JWT | Bulk-import contacts from a CSV upload | Body `contacts`<br>Status `400`, `413`, `500` | [Source](../backend/routes/contacts.js#L4459) |
| POST | `/api/contacts/merge` | Staff JWT | Merge two contacts (one survives, the other is soft-deleted) | Body `primaryId`, `secondaryIds`<br>Status `400`, `404`, `500` | [Source](../backend/routes/contacts.js#L4885) |
| DELETE | `/api/contacts/tags` | Staff JWT |  | Body `status`, `tag`<br>Status `400`, `500` | [Source](../backend/routes/contacts.js#L2752) |
| GET | `/api/contacts/tags` | Staff JWT |  | Status `500` | [Source](../backend/routes/contacts.js#L2838) |
| POST | `/api/contacts/tags` | Staff JWT |  | Body `color`, `name`<br>Status `201`, `400`, `500` | [Source](../backend/routes/contacts.js#L2848) |
| PATCH | `/api/contacts/tags/{tagName}` | Staff JWT |  | Body `color`<br>Status `400`, `500` | [Source](../backend/routes/contacts.js#L2867) |

## api/contracts

| Method | Path | Access | Contract | Handler details | Source |
| --- | --- | --- | --- | --- | --- |
| GET | `/api/contracts` | Staff JWT | List contracts | Query `count`, `fields`, `limit`, `offset`, `status`<br>Status `500` | [Source](../backend/routes/contracts.js#L8) |
| POST | `/api/contracts` | Staff JWT |  | Body `contactId`, `dealId`, `endDate`, `startDate`, `status`, `terms`, `title`, `value`<br>Status `201`, `400`, `500` | [Source](../backend/routes/contracts.js#L199) |
| DELETE | `/api/contracts/{id}` | Staff JWT |  | Status `204`, `400`, `404`, `500` | [Source](../backend/routes/contracts.js#L258) |
| GET | `/api/contracts/{id}` | Staff JWT |  | Status `400`, `404`, `500` | [Source](../backend/routes/contracts.js#L181) |
| PUT | `/api/contracts/{id}` | Staff JWT |  | Body `contactId`, `dealId`, `endDate`, `startDate`, `status`, `terms`, `title`, `value`<br>Status `400`, `404`, `500` | [Source](../backend/routes/contracts.js#L226) |
| GET | `/api/contracts/stats` | Staff JWT |  | Query `from`, `to`<br>Status `400`, `500` | [Source](../backend/routes/contracts.js#L102) |

## api/csp

| Method | Path | Access | Contract | Handler details | Source |
| --- | --- | --- | --- | --- | --- |
| POST | `/api/csp/report` | Route-level | [PUBLIC] Browser CSP violation report ingest | Header `host`<br>Status `204`, `413` | [Source](../backend/routes/csp.js#L89) |
| GET | `/api/csp/violations` | Staff JWT |  | Query `directive`, `from`, `limit`, `offset`, `to`<br>Status `500` | [Source](../backend/routes/csp.js#L253) |
| GET | `/api/csp/violations/by-day` | Staff JWT |  | Query `from`, `limit`, `offset`, `orderBy`, `to`<br>Status `400`, `500` | [Source](../backend/routes/csp.js#L600) |
| GET | `/api/csp/violations/stats` | Staff JWT |  | Query `from`, `to`<br>Status `400`, `500` | [Source](../backend/routes/csp.js#L417) |

## api/csv

| Method | Path | Access | Contract | Handler details | Source |
| --- | --- | --- | --- | --- | --- |
| GET | `/api/csv/{entity}` | Staff JWT |  |  | [Source](../backend/routes/csv_io.js#L1769) |
| GET | `/api/csv/{entity}/template.csv` | Staff JWT |  |  | [Source](../backend/routes/csv_io.js#L1761) |
| GET | `/api/csv/bookings/export.csv` | Staff JWT | Export bookings (read-only — no import) | Status `500` | [Source](../backend/routes/csv_io.js#L1662) |
| GET | `/api/csv/contacts` | Staff JWT |  |  | [Source](../backend/routes/csv_io.js#L871) |
| GET | `/api/csv/contacts/export.csv` | Staff JWT |  | Status `500` | [Source](../backend/routes/csv_io.js#L889) |
| GET | `/api/csv/contacts/import-history` | Staff JWT |  | Status `404`, `503` | [Source](../backend/routes/csv_io.js#L218) |
| GET | `/api/csv/contacts/import-history/{id}/report` | Staff JWT |  | Query `format`, `scope`<br>Status `400`, `404`, `503` | [Source](../backend/routes/csv_io.js#L259) |
| POST | `/api/csv/contacts/import.csv` | Staff JWT |  | Body `mapping`, `mappingFieldTypes`<br>Status `400`, `413`, `500` | [Source](../backend/routes/csv_io.js#L933) |
| GET | `/api/csv/contacts/template.csv` | Staff JWT |  | Status `500` | [Source](../backend/routes/csv_io.js#L916) |
| GET | `/api/csv/membership-plans/export.csv` | Staff JWT | Export membership plans as CSV | Status `500` | [Source](../backend/routes/csv_io.js#L1550) |
| POST | `/api/csv/membership-plans/import.csv` | Staff JWT | Import membership plans from CSV (multipart) | Query `errorReport`<br>Status `400`, `413`, `500`<br>Upload `file` | [Source](../backend/routes/csv_io.js#L1565) |
| GET | `/api/csv/products/export.csv` | Staff JWT | Export products catalog as CSV | Status `500` | [Source](../backend/routes/csv_io.js#L1444) |
| POST | `/api/csv/products/import.csv` | Staff JWT | Import products from CSV (multipart) | Query `errorReport`<br>Status `400`, `413`, `500`<br>Upload `file` | [Source](../backend/routes/csv_io.js#L1459) |
| GET | `/api/csv/services/export.csv` | Staff JWT | Export wellness services as CSV | Status `500` | [Source](../backend/routes/csv_io.js#L1352) |
| POST | `/api/csv/services/import.csv` | Staff JWT | Import wellness services from CSV (multipart) | Query `errorReport`<br>Status `400`, `413`, `500`<br>Upload `file` | [Source](../backend/routes/csv_io.js#L1367) |

## api/currencies

| Method | Path | Access | Contract | Handler details | Source |
| --- | --- | --- | --- | --- | --- |
| GET | `/api/currencies` | Staff JWT | List enabled currencies + FX rates | Query `fields`<br>Status `500` | [Source](../backend/routes/currencies.js#L51) |
| POST | `/api/currencies` | Staff JWT |  | Body `code`, `exchangeRate`, `isBase`, `name`, `symbol`<br>Status `201`, `400`, `409`, `500` | [Source](../backend/routes/currencies.js#L138) |
| DELETE | `/api/currencies/{id}` | Staff JWT |  | Status `204`, `400`, `404`, `500` | [Source](../backend/routes/currencies.js#L276) |
| PUT | `/api/currencies/{id}` | Staff JWT |  | Body `code`, `exchangeRate`, `isBase`, `name`, `symbol`<br>Status `400`, `404`, `500` | [Source](../backend/routes/currencies.js#L238) |
| POST | `/api/currencies/{id}/set-base` | Staff JWT |  | Status `400`, `404`, `500` | [Source](../backend/routes/currencies.js#L297) |
| GET | `/api/currencies/catalog` | Staff JWT |  | Status `502` | [Source](../backend/routes/currencies.js#L98) |
| POST | `/api/currencies/convert` | Staff JWT |  | Body `amount`, `from`, `to`<br>Status `400`, `404`, `500` | [Source](../backend/routes/currencies.js#L343) |
| GET | `/api/currencies/pivot/deals` | Staff JWT |  | Status `500` | [Source](../backend/routes/currencies.js#L384) |
| POST | `/api/currencies/seed` | Staff JWT |  | Status `201`, `400`, `500` | [Source](../backend/routes/currencies.js#L197) |

## api/custom_objects

| Method | Path | Access | Contract | Handler details | Source |
| --- | --- | --- | --- | --- | --- |
| GET | `/api/custom_objects/entities` | Staff JWT | List custom-entity definitions | Status `500` | [Source](../backend/routes/custom_objects.js#L82) |
| POST | `/api/custom_objects/entities` | Staff JWT | Create a custom-entity definition | Body `description`, `fields`, `name`<br>Status `201`, `409`, `500` | [Source](../backend/routes/custom_objects.js#L92) |
| DELETE | `/api/custom_objects/entities/{id}` | Staff JWT | Delete a custom-entity definition | Status `400`, `404`, `409`, `500` | [Source](../backend/routes/custom_objects.js#L222) |
| GET | `/api/custom_objects/entities/{id}` | Staff JWT | Read one custom-entity definition | Status `400`, `404`, `500` | [Source](../backend/routes/custom_objects.js#L135) |
| PUT | `/api/custom_objects/entities/{id}` | Staff JWT | Update a custom-entity definition | Body `description`, `name`<br>Status `400`, `404`, `409`, `500` | [Source](../backend/routes/custom_objects.js#L155) |
| GET | `/api/custom_objects/records/{entityName}` | Staff JWT | List records of a custom entity | Status `404`, `500` | [Source](../backend/routes/custom_objects.js#L266) |
| POST | `/api/custom_objects/records/{entityName}` | Staff JWT | Create a record of a custom entity | Status `201`, `404`, `500` | [Source](../backend/routes/custom_objects.js#L298) |

## api/custom-reports

| Method | Path | Access | Contract | Handler details | Source |
| --- | --- | --- | --- | --- | --- |
| GET | `/api/custom-reports` | Staff JWT | List custom-report definitions | Query `fields`<br>Status `500` | [Source](../backend/routes/custom_reports.js#L122) |
| POST | `/api/custom-reports` | Staff JWT |  | Body `config`, `description`, `name`<br>Status `201`, `400`, `500` | [Source](../backend/routes/custom_reports.js#L177) |
| DELETE | `/api/custom-reports/{id}` | Staff JWT |  | Status `204`, `400`, `404`, `500` | [Source](../backend/routes/custom_reports.js#L227) |
| GET | `/api/custom-reports/{id}` | Staff JWT |  | Status `400`, `404`, `500` | [Source](../backend/routes/custom_reports.js#L161) |
| PUT | `/api/custom-reports/{id}` | Staff JWT |  | Body `config`, `description`, `name`<br>Status `400`, `404`, `500` | [Source](../backend/routes/custom_reports.js#L200) |
| POST | `/api/custom-reports/{id}/run` | Staff JWT |  | Status `400`, `404` | [Source](../backend/routes/custom_reports.js#L258) |
| POST | `/api/custom-reports/run` | Staff JWT |  | Body `config`<br>Status `400` | [Source](../backend/routes/custom_reports.js#L245) |

## api/dashboards

| Method | Path | Access | Contract | Handler details | Source |
| --- | --- | --- | --- | --- | --- |
| GET | `/api/dashboards` | Staff JWT | List dashboards | Status `500` | [Source](../backend/routes/dashboards.js#L29) |
| POST | `/api/dashboards` | Staff JWT |  | Body `layout`, `name`<br>Status `201`, `400`, `500` | [Source](../backend/routes/dashboards.js#L198) |
| DELETE | `/api/dashboards/{id}` | Staff JWT |  | Status `400`, `404`, `500` | [Source](../backend/routes/dashboards.js#L243) |
| GET | `/api/dashboards/{id}` | Staff JWT |  | Status `400`, `404`, `500` | [Source](../backend/routes/dashboards.js#L184) |
| PUT | `/api/dashboards/{id}` | Staff JWT |  | Body `layout`, `name`<br>Status `400`, `404`, `500` | [Source](../backend/routes/dashboards.js#L220) |
| GET | `/api/dashboards/{id}/data` | Staff JWT |  | Status `400`, `404`, `500` | [Source](../backend/routes/dashboards.js#L401) |
| POST | `/api/dashboards/{id}/set-default` | Staff JWT |  | Status `400`, `404`, `500` | [Source](../backend/routes/dashboards.js#L258) |
| GET | `/api/dashboards/stats` | Staff JWT |  | Query `from`, `to`<br>Status `400`, `500` | [Source](../backend/routes/dashboards.js#L87) |

## api/data-enrichment

| Method | Path | Access | Contract | Handler details | Source |
| --- | --- | --- | --- | --- | --- |
| POST | `/api/data-enrichment/auto-enrich-new` | Staff JWT | Toggle auto-enrich for newly-created contacts (ADMIN) | Status `500` | [Source](../backend/routes/data_enrichment.js#L168) |
| POST | `/api/data-enrichment/bulk` | Staff JWT | Bulk-enrich a list of contacts | Body `contactIds`<br>Status `400`, `500` | [Source](../backend/routes/data_enrichment.js#L142) |
| POST | `/api/data-enrichment/contact/{id}` | Staff JWT | Enrich one contact via the configured provider | Status `400`, `404`, `500` | [Source](../backend/routes/data_enrichment.js#L116) |
| GET | `/api/data-enrichment/providers` | Staff JWT | List enrichment providers | Status `500` | [Source](../backend/routes/data_enrichment.js#L100) |

## api/deal-insights

| Method | Path | Access | Contract | Handler details | Source |
| --- | --- | --- | --- | --- | --- |
| GET | `/api/deal-insights` | Staff JWT | List Gemini-generated deal insights | Query `count`, `dealId`, `fields`, `isResolved`, `limit`, `offset`, `severity`<br>Status `500` | [Source](../backend/routes/deal_insights.js#L45) |
| DELETE | `/api/deal-insights/{id}` | Staff JWT |  | Status `400`, `404`, `500` | [Source](../backend/routes/deal_insights.js#L456) |
| POST | `/api/deal-insights/{id}/resolve` | Staff JWT |  | Status `400`, `404`, `500` | [Source](../backend/routes/deal_insights.js#L436) |
| GET | `/api/deal-insights/deal/{dealId}` | Staff JWT |  | Status `400`, `404`, `500` | [Source](../backend/routes/deal_insights.js#L118) |
| POST | `/api/deal-insights/generate/{dealId}` | Staff JWT |  | Status `400`, `404`, `500` | [Source](../backend/routes/deal_insights.js#L364) |
| POST | `/api/deal-insights/run` | Staff JWT |  | Status `500` | [Source](../backend/routes/deal_insights.js#L493) |
| GET | `/api/deal-insights/stats` | Staff JWT |  | Status `500` | [Source](../backend/routes/deal_insights.js#L96) |

## api/deals

| Method | Path | Access | Contract | Handler details | Source |
| --- | --- | --- | --- | --- | --- |
| GET | `/api/deals` | Staff JWT | List deals (pipeline) | Query `channel`, `contactId`, `currency`, `dealKind`, `dealType`, `fields`, `from`, `includeDeleted`, `limit`, `maxAmount`, `minAmount`, `offset`, `ownerId`, `page`, `pipelineId`, `search`, `stage`, `subBrand`, `to`<br>Status `400`, `500` | [Source](../backend/routes/deals.js#L147) |
| POST | `/api/deals` | Staff JWT | Create a deal | Body `amount`, `billingPeriod`, `contactId`, `contactType`, `currency`, `dealKind`, `dealType`, `expectedClose`, `lostReason`, `notes`, `paymentInfo`, `pipelineId`, `probability`, `stage`, `subBrand`, `title`, `winLossReasonId`<br>Status `201`, `400`, `409`, `500` | [Source](../backend/routes/deals.js#L727) |
| DELETE | `/api/deals/{id}` | Staff JWT |  | Status `404`, `500` | [Source](../backend/routes/deals.js#L1166) |
| GET | `/api/deals/{id}` | Staff JWT | Get a deal | Query `currency`, `includeDeleted`<br>Status `404`, `500` | [Source](../backend/routes/deals.js#L551) |
| PUT | `/api/deals/{id}` | Staff JWT | Update a deal | Body `amount`, `billingPeriod`, `contactId`, `contactType`, `currency`, `dealKind`, `dealType`, `expectedClose`, `lostReason`, `notes`, `paymentInfo`, `pipelineId`, `probability`, `stage`, `subBrand`, `title`, `winLossReasonId`<br>Status `400`, `404`, `409`, `422`, `500` | [Source](../backend/routes/deals.js#L821) |
| GET | `/api/deals/{id}/activities` | Staff JWT |  | Query `includeDeleted`, `limit`, `page`<br>Status `404`, `500` | [Source](../backend/routes/deals.js#L509) |
| POST | `/api/deals/{id}/lost` | Staff JWT | Mark a deal as lost | Body `lostReason`, `winLossReasonId`<br>Status `404`, `500` | [Source](../backend/routes/deals.js#L1120) |
| POST | `/api/deals/{id}/restore` | Staff JWT |  | Status `404`, `500` | [Source](../backend/routes/deals.js#L1192) |
| PUT | `/api/deals/{id}/stage` | Staff JWT | Move a deal to a new pipeline stage | Body `lostReason`, `stage`<br>Status `400`, `404`, `500` | [Source](../backend/routes/deals.js#L1004) |
| GET | `/api/deals/{id}/timeline` | Staff JWT | Get a deal's activity timeline | Status `404`, `500` | [Source](../backend/routes/deals.js#L1216) |
| POST | `/api/deals/{id}/won` | Staff JWT | Mark a deal as won | Status `404`, `500` | [Source](../backend/routes/deals.js#L1078) |
| GET | `/api/deals/stats` | Staff JWT | Aggregate deal counters | Query `contactId`, `currency`, `dealType`, `from`, `maxAmount`, `minAmount`, `ownerId`, `pipelineId`, `search`, `stage`, `subBrand`, `to`<br>Status `400`, `500` | [Source](../backend/routes/deals.js#L359) |

## api/deals_documents

| Method | Path | Access | Contract | Handler details | Source |
| --- | --- | --- | --- | --- | --- |
| GET | `/api/deals_documents/{dealId}/attachments` | Staff JWT |  | Status `500` | [Source](../backend/routes/deals_documents.js#L152) |
| POST | `/api/deals_documents/{dealId}/generate-quote` | Staff JWT |  | Status `200`, `404`, `500` | [Source](../backend/routes/deals_documents.js#L78) |
| POST | `/api/deals_documents/{dealId}/upload` | Staff JWT |  | Status `201`, `400`, `500`<br>Upload `file` | [Source](../backend/routes/deals_documents.js#L41) |
| GET | `/api/deals_documents/download/{attachmentId}` | Staff JWT |  | Status `404`, `500` | [Source](../backend/routes/deals_documents.js#L167) |

## api/developer

| Method | Path | Access | Contract | Handler details | Source |
| --- | --- | --- | --- | --- | --- |
| GET | `/api/developer/agent-activity` | Staff JWT |  | Query `limit`<br>Status `500` | [Source](../backend/routes/developer.js#L32) |
| POST | `/api/developer/agent-activity` | Staff JWT | Append an agent-activity log entry (Developer page live view) | Body `action`, `agent`, `commit`, `file`, `message`, `status`<br>Status `201`, `400`, `500` | [Source](../backend/routes/developer.js#L58) |
| GET | `/api/developer/apikeys` | Staff JWT |  | Status `500` | [Source](../backend/routes/developer.js#L164) |
| POST | `/api/developer/apikeys` | Staff JWT |  | Body `name`, `purpose`, `subBrand`<br>Status `201`, `400`, `500` | [Source](../backend/routes/developer.js#L104) |
| DELETE | `/api/developer/apikeys/{id}` | Staff JWT |  | Status `404`, `500` | [Source](../backend/routes/developer.js#L177) |
| GET | `/api/developer/webhooks` | Staff JWT |  | Status `500` | [Source](../backend/routes/developer.js#L283) |
| POST | `/api/developer/webhooks` | Staff JWT |  | Body `event`, `targetUrl`<br>Status `201`, `400`, `500` | [Source](../backend/routes/developer.js#L259) |
| DELETE | `/api/developer/webhooks/{id}` | Staff JWT |  | Status `404`, `500` | [Source](../backend/routes/developer.js#L296) |

## api/diagnostic-pages

| Method | Path | Access | Contract | Handler details | Source |
| --- | --- | --- | --- | --- | --- |
| GET | `/api/diagnostic-pages/public/by-id/{id}` | Route-level |  | Status `400`, `404`, `500` | [Source](../backend/routes/diagnostic_pages_public.js#L74) |
| GET | `/api/diagnostic-pages/public/featured-full` | Route-level |  | Query `subBrand`<br>Status `400`, `404`, `500` | [Source](../backend/routes/diagnostic_pages_public.js#L29) |

## api/document-templates

| Method | Path | Access | Contract | Handler details | Source |
| --- | --- | --- | --- | --- | --- |
| GET | `/api/document-templates` | Staff JWT | List document templates | Query `fields`, `type`<br>Status `500` | [Source](../backend/routes/document_templates.js#L143) |
| POST | `/api/document-templates` | Staff JWT | Create a document template | Body `content`, `name`, `type`, `variables`<br>Status `201`, `400`, `500` | [Source](../backend/routes/document_templates.js#L178) |
| DELETE | `/api/document-templates/{id}` | Staff JWT |  | Status `404`, `500` | [Source](../backend/routes/document_templates.js#L310) |
| GET | `/api/document-templates/{id}` | Staff JWT |  | Status `404`, `500` | [Source](../backend/routes/document_templates.js#L269) |
| PUT | `/api/document-templates/{id}` | Staff JWT |  | Body `content`, `name`, `type`, `variables`<br>Status `404`, `500` | [Source](../backend/routes/document_templates.js#L282) |
| POST | `/api/document-templates/{id}/render` | Staff JWT |  | Body `contactId`, `dealId`, `variables`<br>Status `404`, `500` | [Source](../backend/routes/document_templates.js#L325) |
| POST | `/api/document-templates/{id}/render-pdf` | Staff JWT |  | Body `contactId`, `dealId`, `variables`<br>Status `404`, `500` | [Source](../backend/routes/document_templates.js#L349) |
| POST | `/api/document-templates/{id}/send-email` | Staff JWT |  | Body `contactId`, `dealId`, `subject`, `to`, `variables`<br>Status `400`, `404`, `500` | [Source](../backend/routes/document_templates.js#L384) |
| GET | `/api/document-templates/stats` | Staff JWT |  | Query `from`, `to`<br>Status `400`, `500` | [Source](../backend/routes/document_templates.js#L220) |

## api/document-views

| Method | Path | Access | Contract | Handler details | Source |
| --- | --- | --- | --- | --- | --- |
| GET | `/api/document-views` | Staff JWT | List document view events | Query `documentId`, `documentType`, `fields`<br>Status `500` | [Source](../backend/routes/document_views.js#L157) |
| POST | `/api/document-views/create` | Staff JWT |  | Body `documentId`, `documentType`, `viewerEmail`<br>Status `201`, `400`, `500` | [Source](../backend/routes/document_views.js#L118) |
| GET | `/api/document-views/document/{type}/{id}` | Staff JWT |  | Status `400`, `500` | [Source](../backend/routes/document_views.js#L195) |
| GET | `/api/document-views/stats` | Staff JWT |  | Status `500` | [Source](../backend/routes/document_views.js#L241) |
| GET | `/api/document-views/track/{trackingId}` | Route-level |  | Header `user-agent`<br>Status `404`, `500` | [Source](../backend/routes/document_views.js#L26) |
| POST | `/api/document-views/track/{trackingId}/duration` | Route-level |  | Body `duration`<br>Status `400`, `404`, `500` | [Source](../backend/routes/document_views.js#L86) |

## api/email

| Method | Path | Access | Contract | Handler details | Source |
| --- | --- | --- | --- | --- | --- |
| GET | `/api/email` | Staff JWT |  | Query `folder`, `unread` | [Source](../backend/routes/email.js#L85) |
| POST | `/api/email/inbound` | Route-level | Mailgun / SMTP inbound-email webhook |  | [Source](../backend/routes/email_inbound.js#L116) |
| POST | `/api/email/inbound/test` | Route-level |  |  | [Source](../backend/routes/email_inbound.js#L131) |
| POST | `/api/email/inbound/verify` | Route-level |  |  | [Source](../backend/routes/email_inbound.js#L146) |
| GET | `/api/email/scheduled` | Staff JWT |  | Status `500` | [Source](../backend/routes/email.js#L141) |
| POST | `/api/email/scheduled/run` | Staff JWT |  | Status `500` | [Source](../backend/routes/email.js#L198) |
| GET | `/api/email/stats` | Staff JWT |  | Status `500` | [Source](../backend/routes/email.js#L126) |
| GET | `/api/email/threads` | Staff JWT |  | Status `500` | [Source](../backend/routes/email.js#L104) |

## api/email_templates

| Method | Path | Access | Contract | Handler details | Source |
| --- | --- | --- | --- | --- | --- |
| GET | `/api/email_templates` | Staff JWT | List email templates | Query `channel`, `fields`, `limit`, `page`, `paginate`<br>Status `500` | [Source](../backend/routes/email_templates.js#L285) |
| POST | `/api/email_templates` | Staff JWT | Create an email template | Body `body`, `category`, `channel`, `name`, `subject`<br>Status `201`, `400`, `409`, `500` | [Source](../backend/routes/email_templates.js#L420) |
| DELETE | `/api/email_templates/{id}` | Staff JWT | Delete an email template | Status `404`, `500` | [Source](../backend/routes/email_templates.js#L503) |
| GET | `/api/email_templates/{id}` | Staff JWT | Read one email template | Status `404`, `500` | [Source](../backend/routes/email_templates.js#L406) |
| PUT | `/api/email_templates/{id}` | Staff JWT | Update an email template | Body `body`, `category`, `channel`, `name`, `subject`<br>Status `400`, `404`, `409`, `500` | [Source](../backend/routes/email_templates.js#L456) |
| POST | `/api/email_templates/ai-draft` | Staff JWT |  | Body `category`, `channel`, `includePickupPlotLink`, `subject`, `templateName`<br>Status `400`, `503` | [Source](../backend/routes/email_templates.js#L235) |
| GET | `/api/email_templates/personalization-fields` | Staff JWT |  | Status `500` | [Source](../backend/routes/email_templates.js#L50) |
| POST | `/api/email_templates/preview` | Staff JWT |  | Body `body`, `contactId`, `subject`<br>Status `500` | [Source](../backend/routes/email_templates.js#L133) |
| PUT | `/api/email_templates/reorder` | Staff JWT |  | Body `channel`, `orderedIds`<br>Status `400`, `409`, `500` | [Source](../backend/routes/email_templates.js#L356) |

## api/email-scheduling

| Method | Path | Access | Contract | Handler details | Source |
| --- | --- | --- | --- | --- | --- |
| GET | `/api/email-scheduling` | Staff JWT |  | Query `all`, `fields`, `status`<br>Status `500` | [Source](../backend/routes/email_scheduling.js#L127) |
| POST | `/api/email-scheduling` | Staff JWT | Schedule an email for future send | Body `body`, `contactId`, `scheduledFor`, `subject`, `to`<br>Status `201`, `400`, `500` | [Source](../backend/routes/email_scheduling.js#L178) |
| DELETE | `/api/email-scheduling/{id}` | Staff JWT |  | Status `404`, `500` | [Source](../backend/routes/email_scheduling.js#L235) |
| GET | `/api/email-scheduling/{id}` | Staff JWT |  | Status `404`, `500` | [Source](../backend/routes/email_scheduling.js#L222) |
| POST | `/api/email-scheduling/{id}/cancel` | Staff JWT |  | Status `400`, `404`, `500` | [Source](../backend/routes/email_scheduling.js#L249) |
| POST | `/api/email-scheduling/{id}/send-now` | Staff JWT |  | Status `200`, `400`, `404`, `500` | [Source](../backend/routes/email_scheduling.js#L289) |
| GET | `/api/email-scheduling/signature` | Staff JWT |  | Status `500` | [Source](../backend/routes/email_scheduling.js#L92) |
| PUT | `/api/email-scheduling/signature` | Staff JWT |  | Body `signature`<br>Status `400`, `500` | [Source](../backend/routes/email_scheduling.js#L106) |

## api/email-templates

| Method | Path | Access | Contract | Handler details | Source |
| --- | --- | --- | --- | --- | --- |
| GET | `/api/email-templates` | Staff JWT |  | Query `channel`, `fields`, `limit`, `page`, `paginate`<br>Status `500` | [Source](../backend/routes/email_templates.js#L285) |
| POST | `/api/email-templates` | Staff JWT |  | Body `body`, `category`, `channel`, `name`, `subject`<br>Status `201`, `400`, `409`, `500` | [Source](../backend/routes/email_templates.js#L420) |
| DELETE | `/api/email-templates/{id}` | Staff JWT |  | Status `404`, `500` | [Source](../backend/routes/email_templates.js#L503) |
| GET | `/api/email-templates/{id}` | Staff JWT |  | Status `404`, `500` | [Source](../backend/routes/email_templates.js#L406) |
| PUT | `/api/email-templates/{id}` | Staff JWT |  | Body `body`, `category`, `channel`, `name`, `subject`<br>Status `400`, `404`, `409`, `500` | [Source](../backend/routes/email_templates.js#L456) |
| POST | `/api/email-templates/ai-draft` | Staff JWT |  | Body `category`, `channel`, `includePickupPlotLink`, `subject`, `templateName`<br>Status `400`, `503` | [Source](../backend/routes/email_templates.js#L235) |
| GET | `/api/email-templates/personalization-fields` | Staff JWT |  | Status `500` | [Source](../backend/routes/email_templates.js#L50) |
| POST | `/api/email-templates/preview` | Staff JWT |  | Body `body`, `contactId`, `subject`<br>Status `500` | [Source](../backend/routes/email_templates.js#L133) |
| PUT | `/api/email-templates/reorder` | Staff JWT |  | Body `channel`, `orderedIds`<br>Status `400`, `409`, `500` | [Source](../backend/routes/email_templates.js#L356) |

## api/email-threading

| Method | Path | Access | Contract | Handler details | Source |
| --- | --- | --- | --- | --- | --- |
| POST | `/api/email-threading/auto-thread` | Staff JWT | Re-thread an email message into its conversation | Status `500` | [Source](../backend/routes/email_threading.js#L94) |
| GET | `/api/email-threading/messages` | Staff JWT | List individual email messages (advanced filter) | Query `contactId`, `direction`, `limit`<br>Status `400`, `500` | [Source](../backend/routes/email_threading.js#L397) |
| POST | `/api/email-threading/reply` | Staff JWT | Reply inside an existing thread | Body `body`, `subject`, `threadId`<br>Status `400`, `404`, `500` | [Source](../backend/routes/email_threading.js#L332) |
| GET | `/api/email-threading/stats` | Staff JWT | Email-thread KPIs | Status `500` | [Source](../backend/routes/email_threading.js#L427) |
| GET | `/api/email-threading/threads` | Staff JWT | List email threads | Query `contactId`, `includeArchived`, `limit`, `offset`<br>Status `500` | [Source](../backend/routes/email_threading.js#L123) |
| GET | `/api/email-threading/threads/{threadId}` | Staff JWT | Read one email thread (subject, participants, messages) | Query `limit`, `offset`<br>Status `400`, `404`, `500` | [Source](../backend/routes/email_threading.js#L192) |
| POST | `/api/email-threading/threads/{threadId}/archive` | Staff JWT | Archive a thread | Status `404`, `500` | [Source](../backend/routes/email_threading.js#L284) |
| POST | `/api/email-threading/threads/{threadId}/mark-read` | Staff JWT | Mark a thread as read | Status `500` | [Source](../backend/routes/email_threading.js#L257) |

## api/embassy-rules

| Method | Path | Access | Contract | Handler details | Source |
| --- | --- | --- | --- | --- | --- |
| GET | `/api/embassy-rules` | Staff JWT | [TRAVEL][Visa Sure] List embassy rule definitions | Query `fields`, `limit`, `offset`<br>Status `500` | [Source](../backend/routes/embassy_rules.js#L206) |
| POST | `/api/embassy-rules` | Staff JWT |  | Body `actionLabel`, `applicationType`, `conditionJson`, `destinationCountry`, `isActive`, `ruleType`, `severity`<br>Status `201`, `400`, `409`, `500` | [Source](../backend/routes/embassy_rules.js#L496) |
| DELETE | `/api/embassy-rules/{id}` | Staff JWT |  | Status `400`, `404`, `500` | [Source](../backend/routes/embassy_rules.js#L647) |
| GET | `/api/embassy-rules/{id}` | Staff JWT |  | Status `400`, `404`, `500` | [Source](../backend/routes/embassy_rules.js#L471) |
| PUT | `/api/embassy-rules/{id}` | Staff JWT |  | Body `actionLabel`, `applicationType`, `conditionJson`, `destinationCountry`, `isActive`, `ruleType`, `severity`<br>Status `400`, `404`, `409`, `500` | [Source](../backend/routes/embassy_rules.js#L556) |
| GET | `/api/embassy-rules/export` | Staff JWT |  | Status `500` | [Source](../backend/routes/embassy_rules.js#L288) |
| POST | `/api/embassy-rules/import` | Staff JWT |  | Status `400`, `413`, `500`<br>Upload `file` | [Source](../backend/routes/embassy_rules.js#L324) |
| GET | `/api/embassy-rules/import-meta` | Staff JWT |  |  | [Source](../backend/routes/embassy_rules.js#L252) |
| GET | `/api/embassy-rules/import-template` | Staff JWT |  | Status `500` | [Source](../backend/routes/embassy_rules.js#L264) |

## api/estimates

| Method | Path | Access | Contract | Handler details | Source |
| --- | --- | --- | --- | --- | --- |
| GET | `/api/estimates` | Staff JWT | List estimates / quotes | Query `fields`, `includeDeleted`, `limit`, `offset`, `page`, `status`<br>Status `500` | [Source](../backend/routes/estimates.js#L101) |
| POST | `/api/estimates` | Staff JWT | Create an estimate | Body `contactId`, `dealId`, `items`, `lineItems`, `name`, `notes`, `title`, `validUntil`<br>Status `201`, `400`, `500` | [Source](../backend/routes/estimates.js#L301) |
| DELETE | `/api/estimates/{id}` | Staff JWT |  | Status `400`, `404`, `500` | [Source](../backend/routes/estimates.js#L504) |
| GET | `/api/estimates/{id}` | Staff JWT |  | Query `includeDeleted`<br>Status `400`, `404`, `500` | [Source](../backend/routes/estimates.js#L276) |
| PUT | `/api/estimates/{id}` | Staff JWT |  | Body `contactId`, `dealId`, `notes`, `status`, `title`, `validUntil`<br>Status `400`, `404`, `500` | [Source](../backend/routes/estimates.js#L392) |
| PUT | `/api/estimates/{id}/convert` | Staff JWT |  | Status `400`, `404`, `500` | [Source](../backend/routes/estimates.js#L436) |
| POST | `/api/estimates/{id}/email` | Staff JWT |  | Body `body`, `subject`, `to`<br>Status `400`, `404`, `500` | [Source](../backend/routes/estimates.js#L651) |
| GET | `/api/estimates/{id}/pdf` | Staff JWT |  | Status `400`, `404`, `500` | [Source](../backend/routes/estimates.js#L562) |
| POST | `/api/estimates/{id}/restore` | Staff JWT |  | Status `400`, `404`, `500` | [Source](../backend/routes/estimates.js#L530) |
| GET | `/api/estimates/stats` | Staff JWT |  | Query `from`, `to`<br>Status `400`, `500` | [Source](../backend/routes/estimates.js#L200) |

## api/expenses

| Method | Path | Access | Contract | Handler details | Source |
| --- | --- | --- | --- | --- | --- |
| GET | `/api/expenses` | Staff JWT | List expenses | Query `category`, `fields`, `limit`, `offset`, `status`<br>Status `500` | [Source](../backend/routes/expenses.js#L16) |
| POST | `/api/expenses` | Staff JWT | Create an expense | Body `amount`, `category`, `contactId`, `description`, `expenseDate`, `expenseType`, `itineraryId`, `notes`, `quoteId`, `receiptUrl`, `subBrand`, `title`, `tmcTripId`<br>Status `201`, `400`, `404`, `500` | [Source](../backend/routes/expenses.js#L192) |
| DELETE | `/api/expenses/{id}` | Staff JWT |  | Status `204`, `400`, `404`, `500` | [Source](../backend/routes/expenses.js#L346) |
| GET | `/api/expenses/{id}` | Staff JWT |  | Status `400`, `404`, `500` | [Source](../backend/routes/expenses.js#L173) |
| PUT | `/api/expenses/{id}` | Staff JWT |  | Body `amount`, `category`, `contactId`, `description`, `expenseDate`, `notes`, `receiptUrl`, `status`, `title`<br>Status `400`, `404`, `500` | [Source](../backend/routes/expenses.js#L292) |
| PATCH | `/api/expenses/{id}/approve` | Staff JWT |  | Status `400`, `404`, `500` | [Source](../backend/routes/expenses.js#L402) |
| PATCH | `/api/expenses/{id}/reject` | Staff JWT |  | Body `reason`<br>Status `400`, `404`, `500` | [Source](../backend/routes/expenses.js#L440) |
| PATCH | `/api/expenses/{id}/submit` | Staff JWT |  | Status `400`, `404`, `500` | [Source](../backend/routes/expenses.js#L363) |
| GET | `/api/expenses/stats` | Staff JWT |  | Query `from`, `to`<br>Status `400`, `500` | [Source](../backend/routes/expenses.js#L95) |

## api/field-permissions

| Method | Path | Access | Contract | Handler details | Source |
| --- | --- | --- | --- | --- | --- |
| GET | `/api/field-permissions` | Staff JWT | List field-level permission rules | Status `500` | [Source](../backend/routes/field_permissions.js#L127) |
| POST | `/api/field-permissions` | Staff JWT |  | Body `action`, `canRead`, `canWrite`, `entity`, `field`, `role`<br>Status `201`, `400`, `500` | [Source](../backend/routes/field_permissions.js#L164) |
| DELETE | `/api/field-permissions/{id}` | Staff JWT |  | Status `204`, `400`, `404`, `500` | [Source](../backend/routes/field_permissions.js#L297) |
| PUT | `/api/field-permissions/{id}` | Staff JWT |  | Body `canRead`, `canWrite`<br>Status `400`, `404`, `500` | [Source](../backend/routes/field_permissions.js#L272) |
| GET | `/api/field-permissions/actions` | Staff JWT |  |  | [Source](../backend/routes/field_permissions.js#L92) |
| POST | `/api/field-permissions/bulk-update` | Staff JWT |  | Body `rules`<br>Status `400`, `500` | [Source](../backend/routes/field_permissions.js#L218) |
| GET | `/api/field-permissions/effective` | Staff JWT |  | Query `action`, `entity`, `role`<br>Status `400`, `500` | [Source](../backend/routes/field_permissions.js#L58) |
| GET | `/api/field-permissions/entities` | Staff JWT |  |  | [Source](../backend/routes/field_permissions.js#L50) |
| GET | `/api/field-permissions/matrix` | Staff JWT |  | Status `500` | [Source](../backend/routes/field_permissions.js#L100) |

## api/forecasting

| Method | Path | Access | Contract | Handler details | Source |
| --- | --- | --- | --- | --- | --- |
| GET | `/api/forecasting/current` | Staff JWT |  | Query `period`<br>Status `500` | [Source](../backend/routes/forecasting.js#L128) |
| GET | `/api/forecasting/history` | Staff JWT |  | Status `500` | [Source](../backend/routes/forecasting.js#L455) |
| GET | `/api/forecasting/pipeline` | Staff JWT |  | Query `period`<br>Status `500` | [Source](../backend/routes/forecasting.js#L180) |
| POST | `/api/forecasting/save` | Staff JWT |  | Body `bestCaseRevenue`, `closedRevenue`, `committedRevenue`, `expectedRevenue`, `period`, `userId`<br>Status `201`, `400`, `500` | [Source](../backend/routes/forecasting.js#L421) |
| POST | `/api/forecasting/snapshot/run` | Staff JWT |  | Status `500` | [Source](../backend/routes/forecasting.js#L287) |
| GET | `/api/forecasting/trend` | Staff JWT |  | Query `months`<br>Status `500` | [Source](../backend/routes/forecasting.js#L231) |

## api/forms

| Method | Path | Access | Contract | Handler details | Source |
| --- | --- | --- | --- | --- | --- |
| GET | `/api/forms` | Staff JWT |  |  | [Source](../backend/routes/web_forms.js#L2607) |
| POST | `/api/forms` | Staff JWT |  | Header `host`<br>Status `201`, `400`, `404`, `409` | [Source](../backend/routes/web_forms.js#L2624) |
| DELETE | `/api/forms/{id}` | Staff JWT |  | Status `400`, `404` | [Source](../backend/routes/web_forms.js#L2991) |
| GET | `/api/forms/{id}` | Staff JWT |  | Header `host`<br>Status `400`, `404` | [Source](../backend/routes/web_forms.js#L2867) |
| PUT | `/api/forms/{id}` | Staff JWT |  | Header `host`<br>Status `400`, `404`, `409` | [Source](../backend/routes/web_forms.js#L2901) |
| PUT | `/api/forms/{id}/folder` | Staff JWT |  | Body `folderId`<br>Status `400`, `404` | [Source](../backend/routes/web_forms.js#L2584) |
| GET | `/api/forms/{id}/leads` | Staff JWT |  | Query `limit`, `page`, `search`<br>Status `400`, `403`, `404` | [Source](../backend/routes/web_forms.js#L2764) |
| GET | `/api/forms/folders` | Staff JWT |  | Status `404` | [Source](../backend/routes/web_forms.js#L2508) |
| POST | `/api/forms/folders` | Staff JWT |  | Body `name`<br>Status `201`, `400`, `404`, `409` | [Source](../backend/routes/web_forms.js#L2523) |
| DELETE | `/api/forms/folders/{id}` | Staff JWT |  | Body `deleteForms`<br>Status `400`, `404` | [Source](../backend/routes/web_forms.js#L2559) |
| PUT | `/api/forms/folders/{id}` | Staff JWT |  | Body `name`<br>Status `400`, `404`, `409` | [Source](../backend/routes/web_forms.js#L2540) |
| POST | `/api/forms/generic-logo-upload` | Staff JWT |  | Status `201`, `400` | [Source](../backend/routes/web_forms.js#L2735) |
| POST | `/api/forms/logo-upload` | Staff JWT |  | Status `201`, `400` | [Source](../backend/routes/web_forms.js#L2703) |
| GET | `/api/forms/public/{slug}` | Route-level |  | Query `scope`<br>Header `host`<br>Status `400`, `404`, `500` | [Source](../backend/routes/web_forms.js#L1635) |
| POST | `/api/forms/public/{slug}/submit` | Route-level |  | Query `scope`<br>Body `phoneCountry`<br>Header `host`, `origin`, `referer`, `user-agent`, `x-gbs-tracking`<br>Status `201`, `400`, `404`, `413`, `500` | [Source](../backend/routes/web_forms.js#L1663) |

## api/funnel

| Method | Path | Access | Contract | Handler details | Source |
| --- | --- | --- | --- | --- | --- |
| GET | `/api/funnel/by-rep` | Staff JWT |  | Query `dealType`, `from`, `pipelineId`, `to`<br>Status `500` | [Source](../backend/routes/funnel.js#L223) |
| GET | `/api/funnel/conversion-by-source` | Staff JWT |  | Query `dealType`, `from`, `pipelineId`, `to`<br>Status `500` | [Source](../backend/routes/funnel.js#L181) |
| GET | `/api/funnel/stages` | Staff JWT |  | Query `consistent`, `dealType`, `from`, `pipelineId`, `to`<br>Header `x-funnel-mode`<br>Status `500` | [Source](../backend/routes/funnel.js#L61) |
| GET | `/api/funnel/trend` | Staff JWT |  | Query `dealType`, `months`, `pipelineId`<br>Status `500` | [Source](../backend/routes/funnel.js#L328) |
| GET | `/api/funnel/velocity` | Staff JWT |  | Query `dealType`, `pipelineId`<br>Status `500` | [Source](../backend/routes/funnel.js#L292) |

## api/fx

| Method | Path | Access | Contract | Handler details | Source |
| --- | --- | --- | --- | --- | --- |
| GET | `/api/fx/history` | Staff JWT | Historical FX rate series for a currency pair | Query `from`, `to`<br>Status `400`, `500` | [Source](../backend/routes/travel_fx.js#L77) |
| GET | `/api/fx/latest` | Staff JWT | Latest cached FX rate for a currency pair | Status `404`, `500` | [Source](../backend/routes/travel_fx.js#L50) |

## api/gdpr

| Method | Path | Access | Contract | Handler details | Source |
| --- | --- | --- | --- | --- | --- |
| POST | `/api/gdpr/consent` | Staff JWT |  | Body `contactId`, `granted`, `source`, `type`<br>Header `user-agent`, `x-forwarded-for`<br>Status `201`, `400`, `500` | [Source](../backend/routes/gdpr.js#L442) |
| GET | `/api/gdpr/consent/{contactId}` | Staff JWT |  | Query `fields`<br>Status `400`, `500` | [Source](../backend/routes/gdpr.js#L400) |
| DELETE | `/api/gdpr/contact/{id}` | Staff JWT |  | Status `400`, `404`, `500` | [Source](../backend/routes/gdpr.js#L333) |
| POST | `/api/gdpr/export/contact/{id}` | Staff JWT |  | Status `400`, `404`, `500` | [Source](../backend/routes/gdpr.js#L33) |
| POST | `/api/gdpr/export/me` | Staff JWT |  | Status `400`, `500` | [Source](../backend/routes/gdpr.js#L166) |
| GET | `/api/gdpr/retention-policies` | Staff JWT |  | Status `500` | [Source](../backend/routes/gdpr.js#L473) |
| PUT | `/api/gdpr/retention-policies` | Staff JWT |  | Status `400`, `500` | [Source](../backend/routes/gdpr.js#L495) |
| POST | `/api/gdpr/retention/run` | Staff JWT |  | Body `confirmDestructive`<br>Status `400`, `500` | [Source](../backend/routes/gdpr.js#L615) |

## api/generic

| Method | Path | Access | Contract | Handler details | Source |
| --- | --- | --- | --- | --- | --- |
| DELETE | `/api/generic/email-provider` | Staff JWT |  | Status `500` | [Source](../backend/routes/generic_email_provider.js#L62) |
| GET | `/api/generic/email-provider` | Staff JWT |  |  | [Source](../backend/routes/generic_email_provider.js#L20) |
| PUT | `/api/generic/email-provider` | Staff JWT |  |  | [Source](../backend/routes/generic_email_provider.js#L43) |

## api/generic-landing-chat

| Method | Path | Access | Contract | Handler details | Source |
| --- | --- | --- | --- | --- | --- |
| POST | `/api/generic-landing-chat` | Route-level |  | Body `message`, `requesterEmail`, `requesterName`, `saveOnly`, `visitorId`<br>Status `400`, `503` | [Source](../backend/routes/generic_landing_chat.js#L174) |
| GET | `/api/generic-landing-chat/agent/conversations` | Route-level |  | Status `500` | [Source](../backend/routes/generic_landing_chat.js#L381) |
| GET | `/api/generic-landing-chat/agent/conversations/{id}` | Route-level |  | Status `404`, `500` | [Source](../backend/routes/generic_landing_chat.js#L398) |
| POST | `/api/generic-landing-chat/agent/conversations/{id}/close` | Route-level |  | Status `404`, `500` | [Source](../backend/routes/generic_landing_chat.js#L445) |
| POST | `/api/generic-landing-chat/agent/conversations/{id}/messages` | Route-level |  | Body `body`<br>Status `400`, `404`, `500` | [Source](../backend/routes/generic_landing_chat.js#L414) |
| GET | `/api/generic-landing-chat/availability` | Route-level |  |  | [Source](../backend/routes/generic_landing_chat.js#L363) |
| GET | `/api/generic-landing-chat/conversation/{visitorId}` | Route-level |  | Status `404`, `500` | [Source](../backend/routes/generic_landing_chat.js#L465) |

## api/geocode

| Method | Path | Access | Contract | Handler details | Source |
| --- | --- | --- | --- | --- | --- |
| GET | `/api/geocode` | Staff JWT |  | Query `bbox`, `lat`, `limit`, `lng`, `provider`, `q`, `reverse`<br>Status `400`, `502` | [Source](../backend/routes/geocode.js#L39) |

## api/gmail

| Method | Path | Access | Contract | Handler details | Source |
| --- | --- | --- | --- | --- | --- |
| GET | `/api/gmail/callback` | Route-level |  | Query `code`, `error`, `state` | [Source](../backend/routes/gmail.js#L211) |
| GET | `/api/gmail/connect` | Staff JWT |  | Status `500` | [Source](../backend/routes/gmail.js#L183) |
| DELETE | `/api/gmail/disconnect` | Staff JWT |  | Status `500` | [Source](../backend/routes/gmail.js#L325) |
| GET | `/api/gmail/messages` | Staff JWT |  | Query `maxResults`, `q`<br>Status `400`, `401`, `500` | [Source](../backend/routes/gmail.js#L350) |
| GET | `/api/gmail/messages/{messageId}` | Staff JWT |  | Status `400`, `401`, `404`, `500` | [Source](../backend/routes/gmail.js#L687) |
| POST | `/api/gmail/messages/{messageId}/read` | Staff JWT |  | Status `400`, `401`, `404`, `500` | [Source](../backend/routes/gmail.js#L733) |
| POST | `/api/gmail/messages/{messageId}/webcheckin` | Staff JWT |  | Status `201`, `400`, `401`, `402`, `404`, `500`, `502` | [Source](../backend/routes/gmail.js#L439) |
| POST | `/api/gmail/send` | Staff JWT |  | Body `bcc`, `cc`, `contactId`, `html`, `subject`, `text`, `to`<br>Status `201`, `400`, `401`, `500`<br>Upload `attachments` | [Source](../backend/routes/gmail.js#L777) |
| GET | `/api/gmail/status` | Staff JWT |  | Status `500` | [Source](../backend/routes/gmail.js#L299) |

## api/health

| Method | Path | Access | Contract | Handler details | Source |
| --- | --- | --- | --- | --- | --- |
| GET | `/api/health` | Route-level | Liveness + version probe | Header `authorization` | [Source](../backend/server.js#L2185) |

## api/industry-templates

| Method | Path | Access | Contract | Handler details | Source |
| --- | --- | --- | --- | --- | --- |
| GET | `/api/industry-templates` | Staff JWT | List industry-specific config templates | Query `fields`<br>Status `500` | [Source](../backend/routes/industry_templates.js#L244) |
| POST | `/api/industry-templates` | Staff JWT |  | Body `config`, `description`, `industry`, `name`<br>Status `201`, `400`, `409`, `500` | [Source](../backend/routes/industry_templates.js#L480) |
| DELETE | `/api/industry-templates/{id}` | Staff JWT |  | Status `400`, `404`, `500` | [Source](../backend/routes/industry_templates.js#L513) |
| POST | `/api/industry-templates/apply/{industry}` | Staff JWT |  | Status `404`, `500` | [Source](../backend/routes/industry_templates.js#L318) |

## api/integrations

| Method | Path | Access | Contract | Handler details | Source |
| --- | --- | --- | --- | --- | --- |
| GET | `/api/integrations` | Staff JWT | List enabled integrations | Query `fields`<br>Status `500` | [Source](../backend/routes/integrations.js#L184) |
| GET | `/api/integrations/adsgpt/config` | Staff JWT |  | Status `404`, `500` | [Source](../backend/routes/integrations.js#L637) |
| PUT | `/api/integrations/adsgpt/config` | Staff JWT |  | Body `adsgptLogin`<br>Status `400`, `500` | [Source](../backend/routes/integrations.js#L656) |
| GET | `/api/integrations/adsgpt/sso-url` | Staff JWT |  | Query `login`<br>Status `400`, `500` | [Source](../backend/routes/integrations.js#L698) |
| GET | `/api/integrations/callified/auth-url` | Staff JWT |  | Status `401`, `500`, `503` | [Source](../backend/routes/integrations.js#L405) |
| GET | `/api/integrations/callified/config` | Staff JWT |  | Status `500` | [Source](../backend/routes/integrations.js#L766) |
| PUT | `/api/integrations/callified/config` | Staff JWT |  | Body `apiKey`, `baseUrl`, `email`, `password`, `webhookSecret`<br>Status `500` | [Source](../backend/routes/integrations.js#L804) |
| GET | `/api/integrations/callified/external-transcripts` | Staff JWT |  | Status `401`, `503` | [Source](../backend/routes/integrations.js#L556) |
| GET | `/api/integrations/callified/sso` | Staff JWT |  | Status `401`, `500`, `503` | [Source](../backend/routes/integrations.js#L484) |
| POST | `/api/integrations/connect` | Staff JWT |  | Body `provider`, `settings`, `token`<br>Status `400`, `500` | [Source](../backend/routes/integrations.js#L235) |
| POST | `/api/integrations/disconnect` | Staff JWT |  | Body `provider`<br>Status `500` | [Source](../backend/routes/integrations.js#L267) |
| GET | `/api/integrations/marketplace/status` | Staff JWT |  | Status `500` | [Source](../backend/routes/integrations.js#L342) |
| POST | `/api/integrations/toggle` | Staff JWT |  | Body `isActive`, `provider`<br>Status `500` | [Source](../backend/routes/integrations.js#L294) |

## api/knowledge-base

| Method | Path | Access | Contract | Handler details | Source |
| --- | --- | --- | --- | --- | --- |
| GET | `/api/knowledge-base/articles` | Staff JWT | List KB articles | Query `categoryId`, `fields`, `published`<br>Status `500` | [Source](../backend/routes/knowledge_base.js#L306) |
| POST | `/api/knowledge-base/articles` | Staff JWT | Publish a KB article | Body `categoryId`, `content`, `isPublished`, `title`<br>Status `201`, `400`, `500` | [Source](../backend/routes/knowledge_base.js#L366) |
| DELETE | `/api/knowledge-base/articles/{id}` | Staff JWT |  | Status `204`, `400`, `404`, `500` | [Source](../backend/routes/knowledge_base.js#L424) |
| GET | `/api/knowledge-base/articles/{id}` | Staff JWT |  | Status `400`, `404`, `500` | [Source](../backend/routes/knowledge_base.js#L350) |
| PUT | `/api/knowledge-base/articles/{id}` | Staff JWT |  | Body `categoryId`, `content`, `isPublished`, `slug`, `title`<br>Status `400`, `404`, `500` | [Source](../backend/routes/knowledge_base.js#L392) |
| POST | `/api/knowledge-base/articles/{id}/publish` | Staff JWT |  | Status `400`, `404`, `500` | [Source](../backend/routes/knowledge_base.js#L441) |
| POST | `/api/knowledge-base/articles/{id}/unpublish` | Staff JWT |  | Status `400`, `404`, `500` | [Source](../backend/routes/knowledge_base.js#L462) |
| POST | `/api/knowledge-base/articles/{id}/view` | Staff JWT |  | Status `400`, `404`, `500` | [Source](../backend/routes/knowledge_base.js#L483) |
| GET | `/api/knowledge-base/categories` | Staff JWT |  | Status `500` | [Source](../backend/routes/knowledge_base.js#L209) |
| POST | `/api/knowledge-base/categories` | Staff JWT |  | Body `name`, `parentId`<br>Status `201`, `400`, `500` | [Source](../backend/routes/knowledge_base.js#L231) |
| DELETE | `/api/knowledge-base/categories/{id}` | Staff JWT |  | Status `204`, `400`, `404`, `500` | [Source](../backend/routes/knowledge_base.js#L282) |
| PUT | `/api/knowledge-base/categories/{id}` | Staff JWT |  | Body `name`, `parentId`<br>Status `400`, `404`, `500` | [Source](../backend/routes/knowledge_base.js#L254) |
| GET | `/api/knowledge-base/public/{tenantSlug}/article/{slug}` | Route-level |  | Status `404`, `500` | [Source](../backend/routes/knowledge_base.js#L88) |
| GET | `/api/knowledge-base/public/{tenantSlug}/articles` | Route-level |  | Query `categoryId`<br>Status `404`, `500` | [Source](../backend/routes/knowledge_base.js#L64) |
| GET | `/api/knowledge-base/public/{tenantSlug}/categories` | Route-level |  | Status `404`, `500` | [Source](../backend/routes/knowledge_base.js#L37) |
| GET | `/api/knowledge-base/stats` | Staff JWT |  | Query `from`, `to`<br>Status `400`, `500` | [Source](../backend/routes/knowledge_base.js#L147) |

## api/landing-form-config

| Method | Path | Access | Contract | Handler details | Source |
| --- | --- | --- | --- | --- | --- |
| GET | `/api/landing-form-config` | Route-level |  |  | [Source](../backend/routes/landing_form_config.js#L96) |
| PUT | `/api/landing-form-config` | Staff JWT |  | Body `webFormId`<br>Status `400`, `403`, `500` | [Source](../backend/routes/landing_form_config.js#L133) |
| GET | `/api/landing-form-config/access` | Staff JWT |  | Status `500` | [Source](../backend/routes/landing_form_config.js#L109) |
| GET | `/api/landing-form-config/embed` | Route-level |  | Header `host` | [Source](../backend/routes/landing_form_config.js#L66) |
| GET | `/api/landing-form-config/mine` | Staff JWT |  | Status `500` | [Source](../backend/routes/landing_form_config.js#L119) |

## api/landing-pages

| Method | Path | Access | Contract | Handler details | Source |
| --- | --- | --- | --- | --- | --- |
| GET | `/api/landing-pages` | Staff JWT | List landing pages | Query `fields`, `subBrand`<br>Status `500` | [Source](../backend/routes/landing_pages.js#L539) |
| POST | `/api/landing-pages` | Staff JWT | Create a landing page | Body `content`, `destination`, `generatedAt`, `generatedByAi`, `slug`, `subBrand`, `templateType`, `title`<br>Status `201`, `400`, `409`, `500` | [Source](../backend/routes/landing_pages.js#L3416) |
| DELETE | `/api/landing-pages/{id}` | Staff JWT |  | Status `404`, `500` | [Source](../backend/routes/landing_pages.js#L3912) |
| GET | `/api/landing-pages/{id}` | Staff JWT |  | Status `404`, `500` | [Source](../backend/routes/landing_pages.js#L3356) |
| PUT | `/api/landing-pages/{id}` | Staff JWT |  | Query `confirmSlugChange`<br>Body `content`, `cssOverrides`, `destination`, `linkIfUnassigned`, `metaDescription`, `metaTitle`, `slug`, `subBrand`, `templateType`, `title`, `tripId`<br>Status `400`, `404`, `409`, `500` | [Source](../backend/routes/landing_pages.js#L3596) |
| GET | `/api/landing-pages/{id}/analytics` | Staff JWT |  | Status `404`, `500` | [Source](../backend/routes/landing_pages.js#L5847) |
| POST | `/api/landing-pages/{id}/duplicate` | Staff JWT |  | Status `201`, `404`, `500` | [Source](../backend/routes/landing_pages.js#L5609) |
| POST | `/api/landing-pages/{id}/feature` | Staff JWT |  | Status `404`, `409`, `500` | [Source](../backend/routes/landing_pages.js#L5465) |
| GET | `/api/landing-pages/{id}/preview` | Staff JWT |  | Query `version`<br>Status `400`, `401`, `404`, `500` | [Source](../backend/routes/landing_pages.js#L5035) |
| POST | `/api/landing-pages/{id}/preview-token` | Staff JWT |  | Status `400`, `404`, `500` | [Source](../backend/routes/landing_pages.js#L4857) |
| POST | `/api/landing-pages/{id}/publish` | Staff JWT |  | Query `force`<br>Body `force`<br>Status `404`, `409`, `500`, `502` | [Source](../backend/routes/landing_pages.js#L5296) |
| GET | `/api/landing-pages/{id}/publish-check` | Staff JWT |  | Status `404`, `500` | [Source](../backend/routes/landing_pages.js#L5274) |
| POST | `/api/landing-pages/{id}/submit` | Staff JWT |  | Body `audience`, `brochureRequest`, `cfTurnstileToken`, `subBrand`, `type`<br>Status `400`, `404`, `409`, `500`, `503` | [Source](../backend/routes/landing_pages.js#L8265) |
| POST | `/api/landing-pages/{id}/sync-investment` | Staff JWT |  | Status `400`, `404`, `500` | [Source](../backend/routes/landing_pages.js#L3947) |
| POST | `/api/landing-pages/{id}/tee/reclassify` | Staff JWT |  | Body `_teeOverrides`, `audience`, `destination`, `durationDays`, `subBrand`, `travelMonth`, `tripType`<br>Status `400`, `404`, `500` | [Source](../backend/routes/landing_pages.js#L3266) |
| POST | `/api/landing-pages/{id}/unfeature` | Staff JWT |  | Status `404`, `500` | [Source](../backend/routes/landing_pages.js#L5570) |
| POST | `/api/landing-pages/{id}/unpublish` | Staff JWT |  | Status `404`, `500`, `502` | [Source](../backend/routes/landing_pages.js#L5387) |
| GET | `/api/landing-pages/{id}/versions` | Staff JWT |  | Status `400`, `404`, `500` | [Source](../backend/routes/landing_pages.js#L5683) |
| POST | `/api/landing-pages/{id}/versions/{versionId}/restore` | Staff JWT |  | Status `400`, `404`, `500` | [Source](../backend/routes/landing_pages.js#L5743) |
| POST | `/api/landing-pages/generate-from-destination` | Staff JWT |  | Body `audience`, `autoCreate`, `destination`, `durationDays`, `style`, `subBrand`, `themeId`, `themeOverrides`, `tripId`, `tripType`<br>Status `201`, `400`, `403`, `404`, `429`, `500`, `502`, `503` | [Source](../backend/routes/landing_pages.js#L2227) |
| POST | `/api/landing-pages/generate-with-tee` | Staff JWT |  | Body `_teeOverrides`, `audience`, `autoCreate`, `destination`, `durationDays`, `skipImages`, `subBrand`, `travelMonth`, `tripType`<br>Status `201`, `400`, `429`, `500` | [Source](../backend/routes/landing_pages.js#L2935) |
| GET | `/api/landing-pages/public/by-id/{id}` | Route-level |  | Status `400`, `404`, `500` | [Source](../backend/routes/landing_pages.js#L1822) |
| GET | `/api/landing-pages/public/by-slug/{slug}` | Route-level |  | Status `404`, `500` | [Source](../backend/routes/landing_pages.js#L1726) |
| GET | `/api/landing-pages/public/by-trip/{tripId}` | Route-level |  | Status `400`, `404`, `500` | [Source](../backend/routes/landing_pages.js#L1931) |
| GET | `/api/landing-pages/public/featured` | Route-level |  | Query `customerId`, `subBrand`, `vertical`<br>Status `400`, `404`, `500` | [Source](../backend/routes/landing_pages.js#L1315) |
| GET | `/api/landing-pages/public/featured-full` | Route-level |  | Query `customerId`, `subBrand`, `vertical`<br>Status `400`, `404`, `500` | [Source](../backend/routes/landing_pages.js#L1579) |
| GET | `/api/landing-pages/public/featured-html` | Route-level |  | Query `subBrand`, `vertical`<br>Status `404`, `500` | [Source](../backend/routes/landing_pages.js#L2040) |
| GET | `/api/landing-pages/public/status/{id}` | Route-level |  | Status `400`, `404`, `500` | [Source](../backend/routes/landing_pages.js#L1296) |
| GET | `/api/landing-pages/stats` | Staff JWT |  | Query `from`, `to`<br>Status `400`, `500` | [Source](../backend/routes/landing_pages.js#L1121) |
| GET | `/api/landing-pages/template-catalogue` | Staff JWT |  |  | [Source](../backend/routes/landing_pages.js#L693) |
| GET | `/api/landing-pages/templates/list` | Staff JWT |  |  | [Source](../backend/routes/landing_pages.js#L629) |
| POST | `/api/landing-pages/upload` | Staff JWT |  | Status `201`, `400`, `500`, `503`<br>Upload `image` | [Source](../backend/routes/landing_pages.js#L781) |
| POST | `/api/landing-pages/upload-document` | Staff JWT |  | Status `201`, `400`, `500`, `503`<br>Upload `document` | [Source](../backend/routes/landing_pages.js#L987) |
| POST | `/api/landing-pages/upload-video` | Staff JWT |  | Status `201`, `400`, `500`, `503`<br>Upload `video` | [Source](../backend/routes/landing_pages.js#L887) |
| GET | `/api/landing-pages/wanderlux-static/support.js` | Route-level |  | Status `404` | [Source](../backend/routes/landing_pages.js#L653) |

## api/landing-sites

| Method | Path | Access | Contract | Handler details | Source |
| --- | --- | --- | --- | --- | --- |
| GET | `/api/landing-sites` | Staff JWT |  | Query `createdAfter`, `createdBefore`, `limit`, `page`<br>Status `500` | [Source](../backend/routes/landing_sites.js#L49) |
| GET | `/api/landing-sites/config` | Staff JWT |  | Status `500` | [Source](../backend/routes/landing_sites.js#L150) |
| POST | `/api/landing-sites/generate` | Staff JWT |  | Body `audience`, `autoCreate`, `businessName`, `campaignGoal`, `campaignName`, `ctaText`, `eventDate`, `eventLocation`, `eventTime`, `imageMode`, `location`, `sectorKey`, `sectorLabel`, `tone`, `wellnessCustomBaseThemeId`, `wellnessCustomColors`, `wellnessLayout`, `wellnessTheme`<br>Status `201`, `409`, `429`, `500`, `503` | [Source](../backend/routes/landing_sites.js#L168) |
| GET | `/api/landing-sites/public/{slug}` | Route-level |  | Status `404` | [Source](../backend/routes/landing_sites.js#L350) |
| GET | `/api/landing-sites/public/{vertical}/{tenantId}/{slug}` | Route-level |  | Status `400`, `404`, `500` | [Source](../backend/routes/landing_sites.js#L264) |
| POST | `/api/landing-sites/public/{vertical}/{tenantId}/{slug}/submit` | Route-level |  | Status `400`, `404`, `500` | [Source](../backend/routes/landing_sites.js#L303) |
| GET | `/api/landing-sites/public/{vertical}/{tenantId}/{slug}/track` | Route-level |  | Query `event`<br>Header `user-agent`<br>Status `204` | [Source](../backend/routes/landing_sites.js#L336) |
| GET | `/api/landing-sites/sectors` | Staff JWT |  |  | [Source](../backend/routes/landing_sites.js#L130) |

## api/lead-custom-fields

| Method | Path | Access | Contract | Handler details | Source |
| --- | --- | --- | --- | --- | --- |
| GET | `/api/lead-custom-fields` | Staff JWT |  | Query `limit`, `offset`, `page`<br>Status `500` | [Source](../backend/routes/lead_custom_fields.js#L90) |
| POST | `/api/lead-custom-fields` | Staff JWT |  | Body `fieldType`, `isRequired`, `label`, `options`, `placeholder`, `tooltip`<br>Status `201`, `400`, `409`, `500` | [Source](../backend/routes/lead_custom_fields.js#L128) |
| DELETE | `/api/lead-custom-fields/{id}` | Staff JWT |  | Status `400`, `404`, `500` | [Source](../backend/routes/lead_custom_fields.js#L322) |
| PUT | `/api/lead-custom-fields/{id}` | Staff JWT |  | Body `displayOrder`, `isRequired`, `label`, `options`, `placeholder`, `tooltip`<br>Status `400`, `404`, `500` | [Source](../backend/routes/lead_custom_fields.js#L267) |
| POST | `/api/lead-custom-fields/{id}/move` | Staff JWT |  | Body `direction`<br>Status `400`, `404`, `500` | [Source](../backend/routes/lead_custom_fields.js#L224) |

## api/lead-reports

| Method | Path | Access | Contract | Handler details | Source |
| --- | --- | --- | --- | --- | --- |
| GET | `/api/lead-reports/follow-up-tracking` | Staff JWT |  | Query `staleDays`<br>Status `500` | [Source](../backend/routes/lead_reports.js#L743) |
| GET | `/api/lead-reports/lead-quality` | Staff JWT |  | Status `500` | [Source](../backend/routes/lead_reports.js#L606) |
| GET | `/api/lead-reports/overview` | Staff JWT |  | Status `500` | [Source](../backend/routes/lead_reports.js#L208) |
| GET | `/api/lead-reports/productivity` | Staff JWT |  | Query `period`<br>Status `500` | [Source](../backend/routes/lead_reports.js#L465) |
| GET | `/api/lead-reports/source-analysis` | Staff JWT |  | Status `500` | [Source](../backend/routes/lead_reports.js#L933) |
| GET | `/api/lead-reports/stage-funnel` | Staff JWT |  | Status `500` | [Source](../backend/routes/lead_reports.js#L1078) |
| GET | `/api/lead-reports/stages` | Staff JWT |  | Status `500` | [Source](../backend/routes/lead_reports.js#L416) |
| PUT | `/api/lead-reports/stages` | Staff JWT |  | Body `stages`<br>Status `400`, `500` | [Source](../backend/routes/lead_reports.js#L427) |
| GET | `/api/lead-reports/visit-done-not-booked` | Staff JWT |  | Status `500` | [Source](../backend/routes/lead_reports.js#L1296) |
| GET | `/api/lead-reports/visits` | Staff JWT |  | Query `scope`<br>Status `500` | [Source](../backend/routes/lead_reports.js#L1165) |

## api/lead-routing

| Method | Path | Access | Contract | Handler details | Source |
| --- | --- | --- | --- | --- | --- |
| GET | `/api/lead-routing` | Staff JWT | List lead-routing rules | Query `fields`<br>Status `500` | [Source](../backend/routes/lead_routing.js#L179) |
| POST | `/api/lead-routing` | Staff JWT |  | Body `assignTo`, `assignType`, `channel`, `conditions`, `fallbackUserId`, `isActive`, `name`, `priority`, `subBrand`<br>Status `201`, `400`, `500` | [Source](../backend/routes/lead_routing.js#L241) |
| DELETE | `/api/lead-routing/{id}` | Staff JWT |  | Status `400`, `404`, `500` | [Source](../backend/routes/lead_routing.js#L370) |
| PUT | `/api/lead-routing/{id}` | Staff JWT |  | Body `assignTo`, `assignType`, `channel`, `conditions`, `fallbackUserId`, `isActive`, `name`, `priority`, `subBrand`<br>Status `400`, `404`, `500` | [Source](../backend/routes/lead_routing.js#L298) |
| POST | `/api/lead-routing/apply-all` | Staff JWT |  | Status `500` | [Source](../backend/routes/lead_routing.js#L433) |
| POST | `/api/lead-routing/apply/{contactId}` | Staff JWT |  | Status `400`, `404`, `500` | [Source](../backend/routes/lead_routing.js#L386) |

## api/lead-sla

| Method | Path | Access | Contract | Handler details | Source |
| --- | --- | --- | --- | --- | --- |
| GET | `/api/lead-sla/breaches` | Staff JWT |  | Status `500` | [Source](../backend/routes/lead_sla.js#L33) |
| POST | `/api/lead-sla/check-breaches` | Staff JWT |  | Status `500` | [Source](../backend/routes/lead_sla.js#L129) |
| GET | `/api/lead-sla/stats` | Staff JWT |  | Status `500` | [Source](../backend/routes/lead_sla.js#L84) |

## api/leads

| Method | Path | Access | Contract | Handler details | Source |
| --- | --- | --- | --- | --- | --- |
| POST | `/api/leads/extension-capture` | Staff JWT |  | Status `201`, `400`, `500` | [Source](../backend/routes/leads_extension_capture.js#L202) |
| POST | `/api/leads/intake` | Staff JWT | Canonical body-channel lead intake alias | Body `channel`<br>Status `400` | [Source](../backend/routes/leads_intake.js#L45) |

## api/leads-assistant

| Method | Path | Access | Contract | Handler details | Source |
| --- | --- | --- | --- | --- | --- |
| POST | `/api/leads-assistant/confirm` | Staff JWT |  | Body `action`<br>Status `500` | [Source](../backend/routes/generic_leads_assistant.js#L133) |
| POST | `/api/leads-assistant/message` | Staff JWT |  | Status `400`, `429`, `502`, `503` | [Source](../backend/routes/generic_leads_assistant.js#L58) |
| POST | `/api/leads-assistant/report/export` | Staff JWT |  | Status `400`, `500` | [Source](../backend/routes/generic_leads_assistant.js#L103) |

## api/leave

| Method | Path | Access | Contract | Handler details | Source |
| --- | --- | --- | --- | --- | --- |
| GET | `/api/leave/availability` | Staff JWT | Day-by-day leave availability view | Query `date`<br>Status `400`, `500` | [Source](../backend/routes/leave.js#L735) |
| GET | `/api/leave/balances/{userId}` | Staff JWT | Read another user's leave balances (ADMIN/MANAGER) | Status `400`, `404`, `500` | [Source](../backend/routes/leave.js#L381) |
| GET | `/api/leave/balances/me` | Staff JWT | Read the caller's leave balances | Status `500` | [Source](../backend/routes/leave.js#L364) |
| GET | `/api/leave/policies` | Staff JWT | List leave policies | Query `includeInactive`<br>Status `500` | [Source](../backend/routes/leave.js#L233) |
| POST | `/api/leave/policies` | Staff JWT | Create a leave policy (ADMIN) | Body `accrualPattern`, `annualEntitlement`, `carryForwardCap`, `encashable`, `isActive`, `leaveType`, `name`<br>Status `201`, `400`, `500` | [Source](../backend/routes/leave.js#L248) |
| DELETE | `/api/leave/policies/{id}` | Staff JWT | Delete a leave policy (ADMIN) | Status `204`, `404`, `500` | [Source](../backend/routes/leave.js#L342) |
| PUT | `/api/leave/policies/{id}` | Staff JWT | Update a leave policy (ADMIN) | Body `accrualPattern`, `annualEntitlement`, `carryForwardCap`, `encashable`, `isActive`, `leaveType`, `name`<br>Status `400`, `404`, `500` | [Source](../backend/routes/leave.js#L300) |
| POST | `/api/leave/policy-carry-forward/run` | Staff JWT | Trigger leave-policy carry-forward sweep (ADMIN) | Body `now`<br>Status `400`, `500` | [Source](../backend/routes/leave.js#L705) |
| GET | `/api/leave/requests` | Staff JWT | List leave requests (caller's own + team's if MANAGER) | Query `status`, `userId`<br>Status `500` | [Source](../backend/routes/leave.js#L490) |
| POST | `/api/leave/requests` | Staff JWT | Create a leave request | Body `days`, `endDate`, `policyId`, `reason`, `startDate`<br>Status `201`, `400`, `404`, `409`, `500` | [Source](../backend/routes/leave.js#L411) |
| GET | `/api/leave/requests/{id}` | Staff JWT | Read one leave request | Status `403`, `404`, `500` | [Source](../backend/routes/leave.js#L519) |
| POST | `/api/leave/requests/{id}/approve` | Staff JWT | Approve a leave request (ADMIN/MANAGER) | Body `notes`<br>Status `500` | [Source](../backend/routes/leave.js#L538) |
| POST | `/api/leave/requests/{id}/cancel` | Staff JWT | Cancel a pending leave request (request owner) | Status `500` | [Source](../backend/routes/leave.js#L638) |
| POST | `/api/leave/requests/{id}/reject` | Staff JWT | Reject a leave request (ADMIN/MANAGER) | Body `notes`<br>Status `500` | [Source](../backend/routes/leave.js#L588) |
| GET | `/api/leave/stats` | Staff JWT | Tenant-wide leave usage rollup (ADMIN/MANAGER) | Query `from`, `to`<br>Status `400`, `500` | [Source](../backend/routes/leave.js#L140) |

## api/legal

| Method | Path | Access | Contract | Handler details | Source |
| --- | --- | --- | --- | --- | --- |
| GET | `/api/legal/deleted-account-policy` | Route-level | [PUBLIC] Account-deletion policy as JSON |  | [Source](../backend/routes/legal.js#L284) |
| GET | `/api/legal/privacy-policy` | Route-level | [PUBLIC] Privacy policy as JSON (API consumer) |  | [Source](../backend/routes/legal.js#L283) |
| GET | `/api/legal/terms-and-conditions` | Route-level | [PUBLIC] Terms & conditions as JSON |  | [Source](../backend/routes/legal.js#L282) |

## api/live-chat

| Method | Path | Access | Contract | Handler details | Source |
| --- | --- | --- | --- | --- | --- |
| GET | `/api/live-chat` | Staff JWT |  | Query `fields`<br>Status `500` | [Source](../backend/routes/live_chat.js#L152) |
| GET | `/api/live-chat/{id}` | Staff JWT |  | Status `404`, `500` | [Source](../backend/routes/live_chat.js#L224) |
| POST | `/api/live-chat/{id}/assign` | Staff JWT |  | Body `agentId`<br>Status `404`, `500` | [Source](../backend/routes/live_chat.js#L245) |
| POST | `/api/live-chat/{id}/close` | Staff JWT |  | Body `rating`<br>Status `404`, `500` | [Source](../backend/routes/live_chat.js#L319) |
| POST | `/api/live-chat/{id}/messages` | Staff JWT |  | Body `body`<br>Status `400`, `404`, `500` | [Source](../backend/routes/live_chat.js#L285) |
| GET | `/api/live-chat/stats` | Staff JWT |  | Status `500` | [Source](../backend/routes/live_chat.js#L202) |
| POST | `/api/live-chat/visitor/{sessionId}/message` | Route-level |  | Body `body`<br>Status `400`, `404`, `500` | [Source](../backend/routes/live_chat.js#L64) |
| GET | `/api/live-chat/visitor/{sessionId}/messages` | Route-level |  | Status `404`, `500` | [Source](../backend/routes/live_chat.js#L96) |
| POST | `/api/live-chat/visitor/{sessionId}/rate` | Route-level |  | Body `rating`<br>Status `404`, `500` | [Source](../backend/routes/live_chat.js#L115) |
| POST | `/api/live-chat/visitor/start` | Route-level |  | Body `siteTenantId`, `visitorEmail`, `visitorId`, `visitorName`<br>Status `400`, `500` | [Source](../backend/routes/live_chat.js#L12) |

## api/marketing

| Method | Path | Access | Contract | Handler details | Source |
| --- | --- | --- | --- | --- | --- |
| GET | `/api/marketing/campaigns` | Staff JWT | List campaigns | Query `campaignType`, `channel`, `createdFrom`, `createdTo`, `limit`, `page`, `paginate`, `sequenceTrigger`, `status`<br>Status `400`, `500` | [Source](../backend/routes/marketing.js#L521) |
| POST | `/api/marketing/campaigns` | Staff JWT | Create a campaign | Body `budget`, `channel`, `name`, `sequenceId`<br>Status `201`, `400`, `500` | [Source](../backend/routes/marketing.js#L649) |
| DELETE | `/api/marketing/campaigns/{id}` | Staff JWT |  | Status `204`, `404`, `500` | [Source](../backend/routes/marketing.js#L795) |
| GET | `/api/marketing/campaigns/{id}` | Staff JWT |  | Status `404`, `500` | [Source](../backend/routes/marketing.js#L692) |
| PUT | `/api/marketing/campaigns/{id}` | Staff JWT |  | Body `budget`, `channel`, `name`, `sequenceId`, `status`<br>Status `400`, `404`, `500` | [Source](../backend/routes/marketing.js#L706) |
| POST | `/api/marketing/campaigns/{id}/audience` | Staff JWT |  | Body `filters`<br>Status `404`, `500` | [Source](../backend/routes/marketing.js#L813) |
| GET | `/api/marketing/campaigns/{id}/audience/count` | Staff JWT |  | Status `404`, `500` | [Source](../backend/routes/marketing.js#L840) |
| POST | `/api/marketing/campaigns/{id}/pause` | Staff JWT |  | Status `404`, `500` | [Source](../backend/routes/marketing.js#L956) |
| POST | `/api/marketing/campaigns/{id}/schedule` | Staff JWT |  | Body `filters`, `scheduledAt`<br>Status `400`, `404`, `500` | [Source](../backend/routes/marketing.js#L892) |
| POST | `/api/marketing/campaigns/{id}/send` | Staff JWT |  | Body `filters`<br>Status `404`, `409`, `500` | [Source](../backend/routes/marketing.js#L862) |
| DELETE | `/api/marketing/campaigns/bulk` | Staff JWT |  | Body `allDrafts`, `channel`, `createdFrom`, `createdTo`, `ids`<br>Status `400`, `409`, `500` | [Source](../backend/routes/marketing.js#L755) |
| PUT | `/api/marketing/campaigns/reorder` | Staff JWT |  | Body `channel`, `orderedIds`<br>Status `400`, `404`, `409`, `500` | [Source](../backend/routes/marketing.js#L606) |
| POST | `/api/marketing/campaigns/run` | Staff JWT |  | Status `500` | [Source](../backend/routes/marketing.js#L997) |
| GET | `/api/marketing/generic-condition-metadata` | Staff JWT |  | Status `404`, `500` | [Source](../backend/routes/marketing.js#L63) |
| POST | `/api/marketing/submit` | Route-level |  | Body `company_name`, `email`, `formId`, `full_name`, `name`<br>Status `201`, `500` | [Source](../backend/routes/marketing.js#L1082) |

## api/marketplace-leads

| Method | Path | Access | Contract | Handler details | Source |
| --- | --- | --- | --- | --- | --- |
| GET | `/api/marketplace-leads` | Staff JWT |  | Query `fields`, `from`, `limit`, `page`, `provider`, `status`, `to`<br>Status `500` | [Source](../backend/routes/marketplace_leads.js#L23) |
| GET | `/api/marketplace-leads/config` | Staff JWT |  | Status `500` | [Source](../backend/routes/marketplace_leads.js#L265) |
| PUT | `/api/marketplace-leads/config/{provider}` | Staff JWT |  | Body `apiKey`, `apiSecret`, `glueCrmKey`, `isActive`, `settings`<br>Status `500` | [Source](../backend/routes/marketplace_leads.js#L281) |
| PUT | `/api/marketplace-leads/dismiss/{id}` | Staff JWT |  | Status `404`, `500` | [Source](../backend/routes/marketplace_leads.js#L249) |
| POST | `/api/marketplace-leads/import-bulk` | Staff JWT |  | Body `leadIds`<br>Status `400`, `500` | [Source](../backend/routes/marketplace_leads.js#L174) |
| POST | `/api/marketplace-leads/import/{id}` | Staff JWT |  | Status `400`, `404`, `500` | [Source](../backend/routes/marketplace_leads.js#L93) |
| GET | `/api/marketplace-leads/stats` | Staff JWT |  | Status `500` | [Source](../backend/routes/marketplace_leads.js#L64) |
| POST | `/api/marketplace-leads/sync/{provider}` | Staff JWT |  | Status `500` | [Source](../backend/routes/marketplace_leads.js#L305) |
| POST | `/api/marketplace-leads/webhook/indiamart` | Route-level |  | Body `RESPONSE`<br>Status `500` | [Source](../backend/routes/marketplace_leads.js#L320) |
| POST | `/api/marketplace-leads/webhook/justdial` | Route-level |  | Status `500` | [Source](../backend/routes/marketplace_leads.js#L363) |
| POST | `/api/marketplace-leads/webhook/tradeindia` | Route-level |  | Status `500` | [Source](../backend/routes/marketplace_leads.js#L406) |

## api/me

| Method | Path | Access | Contract | Handler details | Source |
| --- | --- | --- | --- | --- | --- |
| GET | `/api/me` | Staff JWT | Get the authenticated user's session | Status `404`, `500` | [Source](../backend/routes/me.js#L48) |

## api/notifications

| Method | Path | Access | Contract | Handler details | Source |
| --- | --- | --- | --- | --- | --- |
| GET | `/api/notifications` | Staff JWT | List the caller's notifications | Query `entityType`, `fields`, `fromDate`, `limit`, `notificationType`, `page`, `priority`, `status`, `toDate`, `unread`<br>Status `400`, `500` | [Source](../backend/routes/notifications.js#L105) |
| POST | `/api/notifications` | Staff JWT |  | Body `channels`, `entityId`, `entityType`, `link`, `message`, `targetUserId`, `title`, `type`<br>Status `201`, `400`, `403`, `500` | [Source](../backend/routes/notifications.js#L339) |
| DELETE | `/api/notifications/{id}` | Staff JWT |  | Status `204`, `404`, `500` | [Source](../backend/routes/notifications.js#L302) |
| PATCH | `/api/notifications/{id}` | Staff JWT |  |  | [Source](../backend/routes/notifications.js#L283) |
| POST | `/api/notifications/{id}/read` | Staff JWT | Mark a notification as read |  | [Source](../backend/routes/notifications.js#L254) |
| PUT | `/api/notifications/{id}/read` | Staff JWT |  |  | [Source](../backend/routes/notifications.js#L253) |
| PATCH | `/api/notifications/{id}/resolve` | Staff JWT |  | Status `400`, `404`, `500` | [Source](../backend/routes/notifications.js#L257) |
| GET | `/api/notifications/email-cc-recipients` | Staff JWT |  | Status `500` | [Source](../backend/routes/notifications.js#L433) |
| PUT | `/api/notifications/email-cc-recipients` | Staff JWT |  | Status `400`, `500` | [Source](../backend/routes/notifications.js#L482) |
| POST | `/api/notifications/mark-all-read` | Staff JWT |  |  | [Source](../backend/routes/notifications.js#L298) |
| GET | `/api/notifications/preferences` | Staff JWT |  | Status `500` | [Source](../backend/routes/notifications.js#L550) |
| PUT | `/api/notifications/preferences` | Staff JWT |  | Body `categoryToggles`, `channels`, `quietHoursEnd`, `quietHoursStart`, `timezone`<br>Status `400`, `500` | [Source](../backend/routes/notifications.js#L574) |
| POST | `/api/notifications/preferences/reset` | Staff JWT |  | Status `500` | [Source](../backend/routes/notifications.js#L626) |
| POST | `/api/notifications/read-all` | Staff JWT |  |  | [Source](../backend/routes/notifications.js#L299) |
| PUT | `/api/notifications/read-all` | Staff JWT |  | Status `500` | [Source](../backend/routes/notifications.js#L217) |
| GET | `/api/notifications/unread-count` | Staff JWT |  | Status `500` | [Source](../backend/routes/notifications.js#L204) |

## api/pages

| Method | Path | Access | Contract | Handler details | Source |
| --- | --- | --- | --- | --- | --- |
| GET | `/api/pages/{slug}` | Route-level |  | Header `referer`, `user-agent`<br>Status `404`, `500` | [Source](../backend/routes/landing_pages.js#L6644) |
| GET | `/api/pages/{slug}/json` | Route-level |  | Status `404`, `500` | [Source](../backend/routes/landing_pages.js#L6017) |
| GET | `/api/pages/{slug}/payment-balance` | Route-level |  | Query `draftToken`<br>Status `400`, `404`, `409`, `500` | [Source](../backend/routes/landing_pages.js#L6194) |
| POST | `/api/pages/{slug}/payment-order` | Route-level |  | Body `draftToken`, `fields`, `regStep`<br>Status `200`, `201`, `400`, `404`, `409`, `500`, `502`, `503` | [Source](../backend/routes/landing_pages.js#L6227) |
| GET | `/api/pages/{slug}/payment-status` | Route-level |  | Query `draftToken`<br>Status `404`, `500` | [Source](../backend/routes/landing_pages.js#L6579) |
| POST | `/api/pages/{slug}/registration-draft` | Route-level |  | Body `draftToken`, `fields`<br>Status `200`, `201`, `404`, `409`, `500` | [Source](../backend/routes/landing_pages.js#L6102) |
| POST | `/api/pages/{slug}/submit` | Route-level |  | Body `audience`, `brochureRequest`, `cfTurnstileToken`, `subBrand`, `type`<br>Status `400`, `404`, `409`, `500`, `503` | [Source](../backend/routes/landing_pages.js#L8586) |
| GET | `/api/pages/{slug}/track` | Route-level |  | Query `event`<br>Header `user-agent` | [Source](../backend/routes/landing_pages.js#L8945) |
| GET | `/api/pages/catalog` | Route-level | List the full page catalog | Status `500`, `503` | [Source](../backend/routes/pages.js#L52) |
| ALL | `/api/pages/itinerary/{shareToken}/payment-success` | Route-level |  | Query `razorpay_order_id`, `razorpay_payment_id`, `razorpay_signature`<br>Body `razorpay_order_id`, `razorpay_payment_id`, `razorpay_signature` | [Source](../backend/routes/landing_pages.js#L5901) |
| GET | `/api/pages/me` | Route-level | List pages the caller is allowed to render | Query `q`<br>Status `500`, `503` | [Source](../backend/routes/pages.js#L74) |
| GET | `/api/pages/published/json` | Route-level |  | Query `subBrand`, `vertical`<br>Status `404`, `500` | [Source](../backend/routes/landing_pages.js#L5943) |

## api/payment-gateways

| Method | Path | Access | Contract | Handler details | Source |
| --- | --- | --- | --- | --- | --- |
| GET | `/api/payment-gateways` | Staff JWT | List configured payment gateways for the tenant | Status `500` | [Source](../backend/routes/payment_gateways.js#L45) |
| DELETE | `/api/payment-gateways/{provider}` | Staff JWT |  | Status `400`, `500` | [Source](../backend/routes/payment_gateways.js#L160) |
| PUT | `/api/payment-gateways/{provider}` | Staff JWT |  | Body `isActive`, `keyId`<br>Status `400`, `500` | [Source](../backend/routes/payment_gateways.js#L66) |

## api/payments

| Method | Path | Access | Contract | Handler details | Source |
| --- | --- | --- | --- | --- | --- |
| GET | `/api/payments` | Staff JWT | List payments | Query `dateBasis`, `from`, `gateway`, `invoiceId`, `limit`, `page`, `status`, `to`<br>Status `400`, `500` | [Source](../backend/routes/payments.js#L1221) |
| GET | `/api/payments/{id}` | Staff JWT |  | Status `404`, `500` | [Source](../backend/routes/payments.js#L1856) |
| POST | `/api/payments/{id}/refund` | Staff JWT |  | Body `amount`, `reason`<br>Status `400`, `403`, `404`, `500` | [Source](../backend/routes/payments.js#L2278) |
| GET | `/api/payments/config` | Staff JWT |  |  | [Source](../backend/routes/payments.js#L1696) |
| POST | `/api/payments/confirm-razorpay` | Staff JWT |  | Body `paymentId`, `razorpay_order_id`, `razorpay_payment_id`, `razorpay_signature`<br>Status `400`, `404`, `500`, `503` | [Source](../backend/routes/payments.js#L2127) |
| POST | `/api/payments/confirm-stripe-session` | Staff JWT |  | Body `sessionId`<br>Status `400`, `404`, `500`, `503` | [Source](../backend/routes/payments.js#L2205) |
| POST | `/api/payments/create-razorpay-order` | Staff JWT |  | Body `amount`, `currency`, `invoiceId`<br>Status `400`, `500`, `503` | [Source](../backend/routes/payments.js#L2049) |
| POST | `/api/payments/create-stripe-checkout-session` | Staff JWT |  | Body `amount`, `currency`, `invoiceId`<br>Status `400`, `500`, `503` | [Source](../backend/routes/payments.js#L1961) |
| POST | `/api/payments/create-stripe-intent` | Staff JWT |  | Body `amount`, `currency`, `invoiceId`<br>Status `400`, `500`, `503` | [Source](../backend/routes/payments.js#L1878) |
| GET | `/api/payments/stats` | Staff JWT |  | Query `dateBasis`, `from`, `gateway`, `to`<br>Status `400`, `500` | [Source](../backend/routes/payments.js#L1763) |
| POST | `/api/payments/webhook/razorpay` | Route-level |  | Body `toString`<br>Header `x-razorpay-signature`<br>Status `400`, `500`, `503` | [Source](../backend/routes/payments.js#L635) |
| POST | `/api/payments/webhook/stripe` | Route-level |  | Header `stripe-signature`<br>Status `400`, `500`, `503` | [Source](../backend/routes/payments.js#L512) |

## api/permissions

| Method | Path | Access | Contract | Handler details | Source |
| --- | --- | --- | --- | --- | --- |
| GET | `/api/permissions` | Staff JWT | List the permission catalog | Status `503` | [Source](../backend/routes/me.js#L180) |

## api/pickup-plot-inventory

| Method | Path | Access | Contract | Handler details | Source |
| --- | --- | --- | --- | --- | --- |
| GET | `/api/pickup-plot-inventory` | Staff JWT |  | Status `500` | [Source](../backend/routes/pickup_plot_inventory.js#L4748) |
| GET | `/api/pickup-plot-inventory/billing-persons` | Staff JWT |  | Status `500` | [Source](../backend/routes/pickup_plot_inventory.js#L5956) |
| POST | `/api/pickup-plot-inventory/billing-persons` | Staff JWT |  | Body `email`, `password`, `staffUserId`<br>Status `201`, `400`, `409`, `500` | [Source](../backend/routes/pickup_plot_inventory.js#L6081) |
| PUT | `/api/pickup-plot-inventory/billing-persons/{id}` | Staff JWT |  | Status `400`, `404`, `500` | [Source](../backend/routes/pickup_plot_inventory.js#L6148) |
| PATCH | `/api/pickup-plot-inventory/billing-persons/{id}/status` | Staff JWT |  | Body `isActive`<br>Status `400`, `404`, `500` | [Source](../backend/routes/pickup_plot_inventory.js#L6175) |
| GET | `/api/pickup-plot-inventory/billing/me` | Staff JWT |  | Status `403`, `500` | [Source](../backend/routes/pickup_plot_inventory.js#L2702) |
| PATCH | `/api/pickup-plot-inventory/billing/me/assignments/{assignmentKey}/assign` | Staff JWT |  | Body `targetProfileId`<br>Status `400`, `404`, `409`, `500` | [Source](../backend/routes/pickup_plot_inventory.js#L2867) |
| PATCH | `/api/pickup-plot-inventory/billing/me/assignments/{assignmentKey}/status` | Staff JWT |  | Body `amount`, `paymentMethod`, `status`, `transactionRef`<br>Status `400`, `404`, `409`, `500`, `502` | [Source](../backend/routes/pickup_plot_inventory.js#L2914) |
| GET | `/api/pickup-plot-inventory/brokers` | Staff JWT |  | Status `500` | [Source](../backend/routes/pickup_plot_inventory.js#L5702) |
| POST | `/api/pickup-plot-inventory/brokers` | Staff JWT |  | Body `email`, `password`, `staffUserId`<br>Status `201`, `400`, `409`, `500` | [Source](../backend/routes/pickup_plot_inventory.js#L5829) |
| PUT | `/api/pickup-plot-inventory/brokers/{id}` | Staff JWT |  | Status `400`, `404`, `500` | [Source](../backend/routes/pickup_plot_inventory.js#L5914) |
| PATCH | `/api/pickup-plot-inventory/brokers/{id}/status` | Staff JWT |  | Body `isActive`<br>Status `400`, `404`, `500` | [Source](../backend/routes/pickup_plot_inventory.js#L5940) |
| GET | `/api/pickup-plot-inventory/brokers/me` | Staff JWT |  | Status `403`, `500` | [Source](../backend/routes/pickup_plot_inventory.js#L2252) |
| PATCH | `/api/pickup-plot-inventory/brokers/me/assignments/{assignmentKey}/assign` | Staff JWT |  | Body `targetProfileId`<br>Status `400`, `404`, `409`, `500` | [Source](../backend/routes/pickup_plot_inventory.js#L2408) |
| PATCH | `/api/pickup-plot-inventory/brokers/me/assignments/{assignmentKey}/workflow` | Staff JWT |  | Body `plotId`, `status`, `visitScheduledAt`<br>Status `400`, `403`, `404`, `409`, `500` | [Source](../backend/routes/pickup_plot_inventory.js#L2459) |
| PATCH | `/api/pickup-plot-inventory/brokers/me/customers/{customerId}/workflow` | Staff JWT |  | Body `plotId`, `status`, `visitScheduledAt`<br>Status `400`, `403`, `404`, `409`, `500` | [Source](../backend/routes/pickup_plot_inventory.js#L2459) |
| GET | `/api/pickup-plot-inventory/calling/campaigns` | Staff JWT |  | Status `403` | [Source](../backend/routes/pickup_plot_inventory.js#L1350) |
| POST | `/api/pickup-plot-inventory/calling/customers/{contactId}/ai-call` | Staff JWT |  | Body `campaignId`<br>Status `400`, `404`, `429` | [Source](../backend/routes/pickup_plot_inventory.js#L1383) |
| GET | `/api/pickup-plot-inventory/calling/customers/{contactId}/context` | Staff JWT |  | Status `404` | [Source](../backend/routes/pickup_plot_inventory.js#L1363) |
| POST | `/api/pickup-plot-inventory/calling/customers/{contactId}/manual-call` | Staff JWT |  | Body `campaignId`<br>Status `400`, `404`, `429` | [Source](../backend/routes/pickup_plot_inventory.js#L1425) |
| PATCH | `/api/pickup-plot-inventory/commissions/{id}/amount` | Staff JWT |  | Status `403` | [Source](../backend/routes/pickup_plot_inventory.js#L4274) |
| PATCH | `/api/pickup-plot-inventory/commissions/{id}/rate` | Staff JWT |  | Status `403` | [Source](../backend/routes/pickup_plot_inventory.js#L4274) |
| PATCH | `/api/pickup-plot-inventory/commissions/{id}/status` | Staff JWT |  | Body `status`<br>Status `400`, `404`, `500` | [Source](../backend/routes/pickup_plot_inventory.js#L4280) |
| GET | `/api/pickup-plot-inventory/customer-pickups` | Staff JWT |  | Status `500` | [Source](../backend/routes/pickup_plot_inventory.js#L4355) |
| PUT | `/api/pickup-plot-inventory/customer-pickups/{contactId}` | Staff JWT |  | Body `pickupAddress`, `sourceExcerpt`, `sourceTranscriptId`<br>Status `400`, `404`, `409`, `500` | [Source](../backend/routes/pickup_plot_inventory.js#L4659) |
| POST | `/api/pickup-plot-inventory/customer-pickups/{contactId}/initial-payment` | Staff JWT |  | Body `amount`, `installmentId`, `method`, `paidAt`, `plotBookingId`, `transactionRef`<br>Status `400`, `404`, `409`, `500`, `502` | [Source](../backend/routes/pickup_plot_inventory.js#L4023) |
| POST | `/api/pickup-plot-inventory/customer-pickups/{contactId}/installments` | Staff JWT |  | Body `amount`, `firstMonth`, `firstPaymentDate`, `firstYear`, `frequency`, `paymentCount`, `plotBookingId`<br>Status `201`, `400`, `404`, `500` | [Source](../backend/routes/pickup_plot_inventory.js#L3836) |
| PUT | `/api/pickup-plot-inventory/customer-pickups/{contactId}/installments` | Staff JWT |  | Body `amount`, `firstPaymentDate`, `frequency`, `paymentCount`, `plotBookingId`<br>Status `400`, `404`, `409`, `500` | [Source](../backend/routes/pickup_plot_inventory.js#L3914) |
| POST | `/api/pickup-plot-inventory/customer-pickups/{contactId}/plots` | Staff JWT |  | Body `plotSiteIds`, `replacePlotSiteId`<br>Status `400`, `404`, `409`, `500` | [Source](../backend/routes/pickup_plot_inventory.js#L3485) |
| DELETE | `/api/pickup-plot-inventory/customer-pickups/{contactId}/plots/{plotSiteId}` | Staff JWT |  | Status `400`, `404`, `409`, `500` | [Source](../backend/routes/pickup_plot_inventory.js#L3740) |
| GET | `/api/pickup-plot-inventory/lead-status` | Staff JWT |  | Query `contactIds`, `historyPage`<br>Status `400`, `413`, `500` | [Source](../backend/routes/pickup_plot_inventory.js#L3293) |
| POST | `/api/pickup-plot-inventory/locations` | Staff JWT |  | Body `address`, `googleMapsLink`, `isActive`, `maxAssignments`, `name`, `notes`<br>Status `201`, `400`, `500` | [Source](../backend/routes/pickup_plot_inventory.js#L4918) |
| PUT | `/api/pickup-plot-inventory/locations/{id}` | Staff JWT |  | Body `address`, `googleMapsLink`, `isActive`, `maxAssignments`, `name`, `notes`<br>Status `400`, `404`, `500` | [Source](../backend/routes/pickup_plot_inventory.js#L4955) |
| PATCH | `/api/pickup-plot-inventory/locations/{id}/status` | Staff JWT |  | Body `isActive`<br>Status `400`, `404`, `500` | [Source](../backend/routes/pickup_plot_inventory.js#L4997) |
| POST | `/api/pickup-plot-inventory/locations/import` | Staff JWT |  | Status `400`, `500` | [Source](../backend/routes/pickup_plot_inventory.js#L4848) |
| GET | `/api/pickup-plot-inventory/people/me` | Staff JWT |  | Status `404`, `500` | [Source](../backend/routes/pickup_plot_inventory.js#L1756) |
| PUT | `/api/pickup-plot-inventory/people/me` | Staff JWT |  | Body `agency`, `alternatePhone`, `assignments`, `notes`, `pickupLocationIds`, `plotSiteIds`, `roleType`, `vehicleNumber`, `vehicleType`<br>Status `400`, `403`, `404`, `409`, `500` | [Source](../backend/routes/pickup_plot_inventory.js#L1831) |
| POST | `/api/pickup-plot-inventory/plots` | Staff JWT |  | Body `address`, `area`, `areaUnit`, `availability`, `block`, `boundary`, `facing`, `isActive`, `name`, `notes`, `pickupLocationId`, `pickupLocationIds`, `plotNumber`, `price`, `propertyType`, `referenceCode`, `roadWidth`<br>Status `201`, `400`, `409`, `500` | [Source](../backend/routes/pickup_plot_inventory.js#L5141) |
| DELETE | `/api/pickup-plot-inventory/plots/{id}` | Staff JWT |  | Status `400`, `404`, `409`, `500` | [Source](../backend/routes/pickup_plot_inventory.js#L5330) |
| PUT | `/api/pickup-plot-inventory/plots/{id}` | Staff JWT |  | Body `address`, `area`, `areaUnit`, `availability`, `block`, `boundary`, `facing`, `isActive`, `name`, `notes`, `pickupLocationId`, `pickupLocationIds`, `plotNumber`, `price`, `propertyType`, `referenceCode`, `roadWidth`<br>Status `400`, `404`, `409`, `500` | [Source](../backend/routes/pickup_plot_inventory.js#L5232) |
| PATCH | `/api/pickup-plot-inventory/plots/{id}/status` | Staff JWT |  | Body `isActive`<br>Status `400`, `404`, `500` | [Source](../backend/routes/pickup_plot_inventory.js#L5369) |
| POST | `/api/pickup-plot-inventory/plots/import` | Staff JWT |  | Status `400`, `500` | [Source](../backend/routes/pickup_plot_inventory.js#L5020) |
| GET | `/api/pickup-plot-inventory/public/selection/{token}` | Route-level |  | Status `400`, `404` | [Source](../backend/routes/pickup_plot_inventory.js#L1240) |
| POST | `/api/pickup-plot-inventory/public/selection/{token}` | Route-level |  | Body `pickupLocationId`, `plotSiteId`<br>Status `200`, `400`, `404`, `409`, `500` | [Source](../backend/routes/pickup_plot_inventory.js#L1258) |
| GET | `/api/pickup-plot-inventory/transport-persons` | Staff JWT |  | Status `500` | [Source](../backend/routes/pickup_plot_inventory.js#L5385) |
| POST | `/api/pickup-plot-inventory/transport-persons` | Staff JWT |  | Body `email`, `password`, `staffUserId`<br>Status `201`, `400`, `409`, `500` | [Source](../backend/routes/pickup_plot_inventory.js#L5553) |
| PUT | `/api/pickup-plot-inventory/transport-persons/{id}` | Staff JWT |  | Status `400`, `404`, `500` | [Source](../backend/routes/pickup_plot_inventory.js#L5646) |
| PATCH | `/api/pickup-plot-inventory/transport-persons/{id}/status` | Staff JWT |  | Body `isActive`<br>Status `400`, `404`, `500` | [Source](../backend/routes/pickup_plot_inventory.js#L5686) |
| GET | `/api/pickup-plot-inventory/transport-persons/me` | Staff JWT |  | Status `403`, `500` | [Source](../backend/routes/pickup_plot_inventory.js#L2011) |
| PATCH | `/api/pickup-plot-inventory/transport-persons/me/assignments/{assignmentKey}/schedule` | Staff JWT |  | Body `scheduledDropOffAt`, `scheduledPickupAt`<br>Status `400`, `403`, `404`, `409`, `500` | [Source](../backend/routes/pickup_plot_inventory.js#L2079) |
| PATCH | `/api/pickup-plot-inventory/transport-persons/me/assignments/{assignmentKey}/status` | Staff JWT |  | Body `status`<br>Status `403`, `404`, `409`, `500` | [Source](../backend/routes/pickup_plot_inventory.js#L2165) |
| GET | `/api/pickup-plot-inventory/work-assignments` | Staff JWT |  | Status `500` | [Source](../backend/routes/pickup_plot_inventory.js#L1498) |
| PUT | `/api/pickup-plot-inventory/work-assignments` | Staff JWT |  | Body `targetUserId`, `workTypes`<br>Status `400`, `404`, `500` | [Source](../backend/routes/pickup_plot_inventory.js#L1563) |

## api/pickup-plot-payouts

| Method | Path | Access | Contract | Handler details | Source |
| --- | --- | --- | --- | --- | --- |
| GET | `/api/pickup-plot-payouts/bookings` | Staff JWT |  | Query `limit` | [Source](../backend/routes/pickup_plot_payouts.js#L439) |
| POST | `/api/pickup-plot-payouts/bookings` | Staff JWT |  | Status `201` | [Source](../backend/routes/pickup_plot_payouts.js#L689) |
| POST | `/api/pickup-plot-payouts/bookings/{bookingId}/approve` | Staff JWT |  |  | [Source](../backend/routes/pickup_plot_payouts.js#L725) |
| POST | `/api/pickup-plot-payouts/bookings/{bookingId}/cancel` | Staff JWT |  | Body `reason` | [Source](../backend/routes/pickup_plot_payouts.js#L770) |
| GET | `/api/pickup-plot-payouts/bookings/{bookingId}/distribution` | Staff JWT |  |  | [Source](../backend/routes/pickup_plot_payouts.js#L742) |
| POST | `/api/pickup-plot-payouts/bookings/{bookingId}/payments` | Staff JWT |  | Body `installmentNumber`, `mode`, `proofDocumentId`, `receivedInAccount`, `receivedOn`, `referenceNo`<br>Status `201` | [Source](../backend/routes/pickup_plot_payouts.js#L802) |
| POST | `/api/pickup-plot-payouts/bookings/{bookingId}/release-hold` | Staff JWT |  |  | [Source](../backend/routes/pickup_plot_payouts.js#L757) |
| POST | `/api/pickup-plot-payouts/bookings/preview` | Staff JWT |  |  | [Source](../backend/routes/pickup_plot_payouts.js#L673) |
| POST | `/api/pickup-plot-payouts/customer-bookings` | Staff JWT |  | Body `contactId`, `plotSiteId`<br>Status `201` | [Source](../backend/routes/pickup_plot_payouts.js#L514) |
| GET | `/api/pickup-plot-payouts/customers` | Staff JWT |  | Query `limit` | [Source](../backend/routes/pickup_plot_payouts.js#L500) |
| POST | `/api/pickup-plot-payouts/distribution-lines/approve` | Staff JWT |  | Body `lineIds`, `stage` | [Source](../backend/routes/pickup_plot_payouts.js#L927) |
| GET | `/api/pickup-plot-payouts/distribution-lines/queue` | Staff JWT |  |  | [Source](../backend/routes/pickup_plot_payouts.js#L922) |
| POST | `/api/pickup-plot-payouts/documents` | Staff JWT |  | Body `fileName`, `fileUrl`, `kind`, `mimeType`, `sizeBytes`<br>Status `201` | [Source](../backend/routes/pickup_plot_payouts.js#L1094) |
| GET | `/api/pickup-plot-payouts/feature` | Staff JWT |  |  | [Source](../backend/routes/pickup_plot_payouts.js#L318) |
| PUT | `/api/pickup-plot-payouts/feature` | Staff JWT |  | Body `enabled` | [Source](../backend/routes/pickup_plot_payouts.js#L323) |
| GET | `/api/pickup-plot-payouts/partners` | Staff JWT |  | Query `type` | [Source](../backend/routes/pickup_plot_payouts.js#L565) |
| POST | `/api/pickup-plot-payouts/partners` | Staff JWT |  | Body `bankAccount`, `email`, `gstin`, `ifsc`, `mobile`, `name`, `pan`, `partnerType`, `plotBrokerId`<br>Status `201` | [Source](../backend/routes/pickup_plot_payouts.js#L570) |
| PUT | `/api/pickup-plot-payouts/partners/{id}` | Staff JWT |  | Body `bankAccount` | [Source](../backend/routes/pickup_plot_payouts.js#L597) |
| POST | `/api/pickup-plot-payouts/partners/{id}/verify-bank` | Staff JWT |  |  | [Source](../backend/routes/pickup_plot_payouts.js#L622) |
| POST | `/api/pickup-plot-payouts/payments/{receiptId}/verify` | Staff JWT |  |  | [Source](../backend/routes/pickup_plot_payouts.js#L848) |
| POST | `/api/pickup-plot-payouts/payouts` | Staff JWT |  | Body `bankProofDocumentId`, `lineIds`, `paidOn`, `payoutPartnerId`, `utr`<br>Status `201` | [Source](../backend/routes/pickup_plot_payouts.js#L949) |
| GET | `/api/pickup-plot-payouts/payouts/{payoutId}/advice.pdf` | Staff JWT |  | Status `200` | [Source](../backend/routes/pickup_plot_payouts.js#L1004) |
| POST | `/api/pickup-plot-payouts/payouts/{payoutId}/confirm` | Staff JWT |  | Body `otp` | [Source](../backend/routes/pickup_plot_payouts.js#L1068) |
| POST | `/api/pickup-plot-payouts/payouts/{payoutId}/send-confirmation` | Staff JWT |  |  | [Source](../backend/routes/pickup_plot_payouts.js#L1045) |
| GET | `/api/pickup-plot-payouts/plots` | Staff JWT |  | Query `limit` | [Source](../backend/routes/pickup_plot_payouts.js#L468) |
| GET | `/api/pickup-plot-payouts/plots/{plotSiteId}/owners` | Staff JWT |  |  | [Source](../backend/routes/pickup_plot_payouts.js#L636) |
| PUT | `/api/pickup-plot-payouts/plots/{plotSiteId}/owners` | Staff JWT |  | Body `owners` | [Source](../backend/routes/pickup_plot_payouts.js#L646) |
| GET | `/api/pickup-plot-payouts/public/advice.pdf` | Route-level |  | Query `token`<br>Status `200` | [Source](../backend/routes/pickup_plot_payouts.js#L373) |
| POST | `/api/pickup-plot-payouts/public/confirm` | Route-level |  | Query `token`<br>Body `otp`, `token` | [Source](../backend/routes/pickup_plot_payouts.js#L348) |
| GET | `/api/pickup-plot-payouts/public/details` | Route-level |  | Query `token` | [Source](../backend/routes/pickup_plot_payouts.js#L332) |
| GET | `/api/pickup-plot-payouts/settings` | Staff JWT |  | Query `plotSiteId` | [Source](../backend/routes/pickup_plot_payouts.js#L411) |
| PUT | `/api/pickup-plot-payouts/settings` | Staff JWT |  | Body `plotSiteId` | [Source](../backend/routes/pickup_plot_payouts.js#L420) |

## api/pipeline_stages

| Method | Path | Access | Contract | Handler details | Source |
| --- | --- | --- | --- | --- | --- |
| GET | `/api/pipeline_stages` | Staff JWT | List stages across all pipelines | Query `assigned`, `pipelineId`<br>Status `400`, `404`, `500` | [Source](../backend/routes/pipeline_stages.js#L43) |
| POST | `/api/pipeline_stages` | Staff JWT | Create a stage | Body `color`, `name`, `pipelineId`, `position`, `stageId`<br>Status `201`, `400`, `404`, `409`, `500` | [Source](../backend/routes/pipeline_stages.js#L78) |
| DELETE | `/api/pipeline_stages/{id}` | Staff JWT |  | Query `pipelineId`<br>Status `204`, `400`, `404`, `500` | [Source](../backend/routes/pipeline_stages.js#L229) |
| PUT | `/api/pipeline_stages/{id}` | Staff JWT |  | Body `color`, `name`, `position`<br>Status `400`, `404`, `500` | [Source](../backend/routes/pipeline_stages.js#L211) |
| PUT | `/api/pipeline_stages/reorder` | Staff JWT |  | Body `pipelineId`, `stages`<br>Status `400`, `404`, `500` | [Source](../backend/routes/pipeline_stages.js#L168) |

## api/pipelines

| Method | Path | Access | Contract | Handler details | Source |
| --- | --- | --- | --- | --- | --- |
| GET | `/api/pipelines` | Staff JWT | List pipelines | Query `fields`<br>Status `500` | [Source](../backend/routes/pipelines.js#L166) |
| POST | `/api/pipelines` | Staff JWT | Create a pipeline | Body `description`, `isDefault`, `name`, `stages`<br>Status `201`, `400`, `409`, `500` | [Source](../backend/routes/pipelines.js#L225) |
| DELETE | `/api/pipelines/{id}` | Staff JWT |  | Status `400`, `404`, `500` | [Source](../backend/routes/pipelines.js#L522) |
| PUT | `/api/pipelines/{id}` | Staff JWT |  | Body `description`, `name`<br>Status `400`, `404`, `500` | [Source](../backend/routes/pipelines.js#L479) |
| GET | `/api/pipelines/{id}/deals` | Staff JWT |  | Status `400`, `404`, `500` | [Source](../backend/routes/pipelines.js#L603) |
| POST | `/api/pipelines/{id}/remove-default` | Staff JWT |  | Status `400`, `404`, `500` | [Source](../backend/routes/pipelines.js#L586) |
| POST | `/api/pipelines/{id}/set-default` | Staff JWT |  | Status `400`, `404`, `500` | [Source](../backend/routes/pipelines.js#L563) |
| GET | `/api/pipelines/{id}/stats` | Staff JWT |  | Status `400`, `404`, `500` | [Source](../backend/routes/pipelines.js#L628) |
| POST | `/api/pipelines/ensure-default` | Staff JWT |  | Status `400`, `500` | [Source](../backend/routes/pipelines.js#L348) |
| GET | `/api/pipelines/stats` | Staff JWT |  | Query `from`, `to`<br>Status `400`, `500` | [Source](../backend/routes/pipelines.js#L408) |

## api/playbooks

| Method | Path | Access | Contract | Handler details | Source |
| --- | --- | --- | --- | --- | --- |
| GET | `/api/playbooks` | Staff JWT | List sales playbooks | Query `fields`, `isActive`, `stage`<br>Status `500` | [Source](../backend/routes/playbooks.js#L98) |
| POST | `/api/playbooks` | Staff JWT | Create a playbook (ADMIN/MANAGER) | Body `isActive`, `name`, `stage`, `steps`<br>Status `201`, `400`, `500` | [Source](../backend/routes/playbooks.js#L237) |
| DELETE | `/api/playbooks/{id}` | Staff JWT | Delete a playbook | Status `204`, `400`, `404`, `500` | [Source](../backend/routes/playbooks.js#L301) |
| GET | `/api/playbooks/{id}` | Staff JWT | Read one playbook | Status `400`, `404`, `500` | [Source](../backend/routes/playbooks.js#L260) |
| PUT | `/api/playbooks/{id}` | Staff JWT | Update a playbook | Body `isActive`, `name`, `stage`, `steps`<br>Status `400`, `404`, `500` | [Source](../backend/routes/playbooks.js#L276) |
| POST | `/api/playbooks/{id}/duplicate` | Staff JWT | Duplicate a playbook | Status `201`, `400`, `404`, `500` | [Source](../backend/routes/playbooks.js#L320) |
| GET | `/api/playbooks/deal/{dealId}` | Staff JWT | Per-deal playbook progress | Status `400`, `404`, `500` | [Source](../backend/routes/playbooks.js#L146) |
| POST | `/api/playbooks/deal/{dealId}/step` | Staff JWT | Mark a playbook step complete for a deal | Body `completed`, `playbookId`, `stepIndex`<br>Status `400`, `404`, `500` | [Source](../backend/routes/playbooks.js#L182) |
| GET | `/api/playbooks/stats` | Staff JWT | Playbook usage KPIs | Status `500` | [Source](../backend/routes/playbooks.js#L58) |

## api/portal

| Method | Path | Access | Contract | Handler details | Source |
| --- | --- | --- | --- | --- | --- |
| GET | `/api/portal/contracts` | Route-level |  | Header `authorization`<br>Status `401`, `500` | [Source](../backend/routes/portal.js#L612) |
| POST | `/api/portal/forgot` | Route-level |  | Body `email`, `resetTenantId`<br>Status `400`, `500` | [Source](../backend/routes/portal.js#L402) |
| GET | `/api/portal/invoices` | Route-level |  | Query `fields`<br>Header `authorization`<br>Status `401`, `500` | [Source](../backend/routes/portal.js#L576) |
| POST | `/api/portal/kyc/callback` | Route-level |  | Body `code`, `state`<br>Header `authorization`<br>Status `400`, `401`, `404`, `409`, `410`, `500`, `502` | [Source](../backend/routes/portal.js#L2794) |
| POST | `/api/portal/kyc/initiate` | Route-level |  | Body `redirectUri`<br>Header `authorization`<br>Status `400`, `401`, `404`, `409`, `500` | [Source](../backend/routes/portal.js#L2749) |
| GET | `/api/portal/kyc/status` | Route-level |  | Header `authorization`<br>Status `401`, `404`, `500` | [Source](../backend/routes/portal.js#L2874) |
| POST | `/api/portal/login` | Route-level |  | Body `email`, `password`, `portalRole`<br>Status `400`, `401`, `500` | [Source](../backend/routes/portal.js#L114) |
| GET | `/api/portal/me` | Route-level |  | Header `authorization`<br>Status `401`, `404`, `500` | [Source](../backend/routes/portal.js#L501) |
| POST | `/api/portal/register` | Route-level |  | Body `email`, `name`, `password`, `registrationTenantId`, `verificationToken`<br>Status `201`, `400`, `409`, `500` | [Source](../backend/routes/portal.js#L176) |
| POST | `/api/portal/reset` | Route-level |  | Body `newPassword`, `token`<br>Status `400`, `500` | [Source](../backend/routes/portal.js#L470) |
| POST | `/api/portal/set-password` | Staff JWT |  | Body `currentPassword`, `email`, `newPassword`<br>Status `400`, `401`, `404`, `500` | [Source](../backend/routes/portal.js#L360) |
| GET | `/api/portal/tickets` | Route-level |  | Header `authorization`<br>Status `401`, `500` | [Source](../backend/routes/portal.js#L519) |
| POST | `/api/portal/tickets` | Route-level |  | Body `description`, `priority`, `subject`<br>Header `authorization`<br>Status `201`, `400`, `401`, `500` | [Source](../backend/routes/portal.js#L534) |
| GET | `/api/portal/tmc/parent/consent-forms/{tripId}` | Route-level |  | Status `400`, `404`, `500` | [Source](../backend/routes/tmc_portal.js#L3808) |
| GET | `/api/portal/tmc/parent/consent-forms/{tripId}/file` | Route-level |  | Query `download`<br>Status `400`, `404`, `500` | [Source](../backend/routes/tmc_portal.js#L3835) |
| POST | `/api/portal/tmc/parent/consents` | Route-level |  | Body `agreedToTerms`, `documentRequirementId`, `tripId`<br>Status `201`, `400`, `404`, `500` | [Source](../backend/routes/tmc_portal.js#L3868) |
| GET | `/api/portal/tmc/parent/documents` | Route-level |  | Status `500` | [Source](../backend/routes/tmc_portal.js#L4060) |
| POST | `/api/portal/tmc/parent/documents` | Route-level |  | Body `documentRequirementId`, `tripId`<br>Status `201`, `400`, `404`, `500`, `502`<br>Upload `file` | [Source](../backend/routes/tmc_portal.js#L4177) |
| GET | `/api/portal/tmc/parent/documents/{documentId}/consent` | Route-level |  | Status `400`, `404`, `500` | [Source](../backend/routes/tmc_portal.js#L4134) |
| GET | `/api/portal/tmc/parent/documents/{documentId}/file` | Route-level |  | Query `download`<br>Status `400`, `404`, `500` | [Source](../backend/routes/tmc_portal.js#L4290) |
| GET | `/api/portal/tmc/parent/documents/{documentId}/view-url` | Route-level |  | Status `400`, `404`, `500` | [Source](../backend/routes/tmc_portal.js#L4357) |
| GET | `/api/portal/tmc/parent/me` | Route-level |  |  | [Source](../backend/routes/tmc_portal.js#L3423) |
| GET | `/api/portal/tmc/parent/reviews` | Route-level |  | Status `500` | [Source](../backend/routes/tmc_portal.js#L4430) |
| GET | `/api/portal/tmc/parent/reviews/{tripId}` | Route-level |  | Status `500` | [Source](../backend/routes/tmc_portal.js#L4512) |
| GET | `/api/portal/tmc/parent/trips` | Route-level |  | Status `500` | [Source](../backend/routes/tmc_portal.js#L3437) |
| POST | `/api/portal/tmc/parent/trips/{tripId}/review` | Route-level |  | Body `answers`<br>Status `201`, `400`, `409`, `500` | [Source](../backend/routes/tmc_portal.js#L4549) |
| GET | `/api/portal/tmc/parent/visa-letters` | Route-level |  | Status `500` | [Source](../backend/routes/tmc_portal.js#L3590) |
| GET | `/api/portal/tmc/parent/visa-letters/{letterId}/generated` | Route-level |  | Query `download`<br>Status `400`, `404`, `500` | [Source](../backend/routes/tmc_portal.js#L3653) |
| GET | `/api/portal/tmc/parent/visa-letters/{letterId}/signed` | Route-level |  | Query `download`<br>Status `400`, `404`, `500` | [Source](../backend/routes/tmc_portal.js#L3679) |
| POST | `/api/portal/tmc/parent/visa-letters/{letterId}/signed-upload` | Route-level |  | Status `201`, `400`, `404`, `500`, `502`<br>Upload `file` | [Source](../backend/routes/tmc_portal.js#L3707) |
| GET | `/api/portal/tmc/registration-context` | Route-level |  | Query `draftToken`, `registrationType`, `token`<br>Status `400` | [Source](../backend/routes/tmc_portal.js#L1848) |
| GET | `/api/portal/tmc/staff/teachers` | Route-level |  | Status `500` | [Source](../backend/routes/tmc_portal.js#L1485) |
| GET | `/api/portal/tmc/staff/teachers/{teacherId}/overview` | Route-level |  | Status `400`, `404`, `500` | [Source](../backend/routes/tmc_portal.js#L1607) |
| POST | `/api/portal/tmc/staff/trips/{tripId}/parent-link` | Route-level |  | Status `400`, `404`, `409`, `500` | [Source](../backend/routes/tmc_portal.js#L1535) |
| GET | `/api/portal/tmc/teacher/catalogues` | Route-level |  | Status `500`, `503` | [Source](../backend/routes/tmc_portal.js#L1974) |
| GET | `/api/portal/tmc/teacher/catalogues/{fileId}/file` | Route-level |  | Status `400`, `404` | [Source](../backend/routes/tmc_portal.js#L2196) |
| GET | `/api/portal/tmc/teacher/catalogues/{fileId}/thumbnail` | Route-level |  | Status `400`, `404` | [Source](../backend/routes/tmc_portal.js#L2171) |
| POST | `/api/portal/tmc/teacher/catalogues/response` | Route-level |  | Body `selectedFileIds`<br>Status `201`, `400`, `500`, `503` | [Source](../backend/routes/tmc_portal.js#L2022) |
| GET | `/api/portal/tmc/teacher/diagnostic` | Route-level |  | Status `404`, `500` | [Source](../backend/routes/tmc_portal.js#L2230) |
| GET | `/api/portal/tmc/teacher/diagnostics` | Route-level |  | Query `limit`, `page`<br>Status `500` | [Source](../backend/routes/tmc_portal.js#L2617) |
| POST | `/api/portal/tmc/teacher/diagnostics` | Route-level |  | Body `answers`<br>Status `201`, `400`, `404`, `500` | [Source](../backend/routes/tmc_portal.js#L2289) |
| GET | `/api/portal/tmc/teacher/diagnostics/{id}` | Route-level |  | Status `400`, `404`, `500` | [Source](../backend/routes/tmc_portal.js#L2694) |
| POST | `/api/portal/tmc/teacher/diagnostics/{id}/interests` | Route-level |  | Body `interests`<br>Status `400`, `404`, `500` | [Source](../backend/routes/tmc_portal.js#L2783) |
| GET | `/api/portal/tmc/teacher/me` | Route-level |  |  | [Source](../backend/routes/tmc_portal.js#L1956) |
| GET | `/api/portal/tmc/teacher/reviews` | Route-level |  | Status `500` | [Source](../backend/routes/tmc_portal.js#L2907) |
| GET | `/api/portal/tmc/teacher/trips` | Route-level |  | Status `500` | [Source](../backend/routes/tmc_portal.js#L2855) |
| GET | `/api/portal/tmc/teacher/trips/{tripId}/instalments` | Route-level |  | Query `participantId`<br>Status `500` | [Source](../backend/routes/tmc_portal.js#L3222) |
| GET | `/api/portal/tmc/teacher/trips/{tripId}/landing-page` | Route-level |  | Status `404`, `500` | [Source](../backend/routes/tmc_portal.js#L3380) |
| GET | `/api/portal/tmc/teacher/trips/{tripId}/participants` | Route-level |  | Status `500` | [Source](../backend/routes/tmc_portal.js#L3108) |
| GET | `/api/portal/tmc/teacher/trips/{tripId}/payment-plan` | Route-level |  | Status `404`, `500` | [Source](../backend/routes/tmc_portal.js#L3203) |
| GET | `/api/portal/tmc/teacher/trips/{tripId}/registrations` | Route-level |  | Status `500` | [Source](../backend/routes/tmc_portal.js#L3047) |
| GET | `/api/portal/tmc/teacher/trips/{tripId}/review` | Route-level |  | Status `409`, `500` | [Source](../backend/routes/tmc_portal.js#L2966) |
| PUT | `/api/portal/tmc/teacher/trips/{tripId}/review` | Route-level |  | Status `400`, `409`, `500` | [Source](../backend/routes/tmc_portal.js#L2997) |
| GET | `/api/portal/tmc/teacher/trips/{tripId}/rooming` | Route-level |  | Status `500` | [Source](../backend/routes/tmc_portal.js#L3249) |
| POST | `/api/portal/tmc/teacher/trips/{tripId}/rooming` | Route-level |  | Status `403`, `500` | [Source](../backend/routes/tmc_portal.js#L3272) |
| DELETE | `/api/portal/tmc/teacher/trips/{tripId}/rooming/{roomId}` | Route-level |  | Status `403`, `500` | [Source](../backend/routes/tmc_portal.js#L3337) |
| PATCH | `/api/portal/tmc/teacher/trips/{tripId}/rooming/{roomId}` | Route-level |  | Status `400`, `403`, `404`, `409`, `500` | [Source](../backend/routes/tmc_portal.js#L3292) |
| POST | `/api/portal/tmc/teacher/trips/{tripId}/rooming/auto` | Route-level |  | Status `403`, `500` | [Source](../backend/routes/tmc_portal.js#L3357) |
| POST | `/api/portal/travel/avatar` | Route-level |  | Header `authorization`<br>Status `400`, `401`, `404`, `415`, `500`, `503`<br>Upload `file` | [Source](../backend/routes/portal.js#L1393) |
| GET | `/api/portal/travel/bookings` | Route-level |  | Header `authorization`<br>Status `401`, `500` | [Source](../backend/routes/portal.js#L655) |
| GET | `/api/portal/travel/diagnostic-bank` | Route-level |  | Query `subBrand`<br>Header `authorization`<br>Status `401`, `500` | [Source](../backend/routes/portal.js#L1810) |
| GET | `/api/portal/travel/diagnostic-brands` | Route-level |  | Header `authorization`<br>Status `401`, `500` | [Source](../backend/routes/portal.js#L1785) |
| GET | `/api/portal/travel/diagnostics` | Route-level |  | Header `authorization`<br>Status `401`, `500` | [Source](../backend/routes/portal.js#L1849) |
| POST | `/api/portal/travel/diagnostics` | Route-level |  | Body `answers`, `subBrand`<br>Header `authorization`<br>Status `201`, `400`, `401`, `404`, `409`, `500` | [Source](../backend/routes/portal.js#L1939) |
| POST | `/api/portal/travel/diagnostics/{id}/interests` | Route-level |  | Body `interests`<br>Header `authorization`<br>Status `400`, `401`, `404`, `500` | [Source](../backend/routes/portal.js#L2091) |
| GET | `/api/portal/travel/itineraries` | Route-level |  | Header `authorization`<br>Status `401`, `500` | [Source](../backend/routes/portal.js#L655) |
| POST | `/api/portal/travel/itineraries/{id}/accept` | Route-level |  | Header `authorization`<br>Status `401`, `409`, `500` | [Source](../backend/routes/portal.js#L1026) |
| POST | `/api/portal/travel/itineraries/{id}/decline` | Route-level |  | Body `reason`<br>Header `authorization`<br>Status `401`, `409`, `500` | [Source](../backend/routes/portal.js#L1060) |
| POST | `/api/portal/travel/itineraries/{id}/preferred-dates` | Route-level |  | Header `authorization`<br>Status `400`, `401`, `409`, `500` | [Source](../backend/routes/portal.js#L1175) |
| POST | `/api/portal/travel/itineraries/{id}/request-cancellation` | Route-level |  | Body `reason`<br>Header `authorization`<br>Status `400`, `401`, `409`, `500` | [Source](../backend/routes/portal.js#L1103) |
| GET | `/api/portal/travel/itineraries/{id}/review` | Route-level |  | Header `authorization`<br>Status `401`, `500` | [Source](../backend/routes/portal.js#L1251) |
| POST | `/api/portal/travel/itineraries/{id}/review` | Route-level |  | Body `answers`<br>Header `authorization`<br>Status `201`, `400`, `401`, `409`, `500` | [Source](../backend/routes/portal.js#L1278) |
| POST | `/api/portal/travel/itineraries/{id}/webcheckin-confirm` | Route-level |  | Header `authorization`<br>Status `401`, `500` | [Source](../backend/routes/portal.js#L1229) |
| GET | `/api/portal/travel/notifications` | Route-level |  | Query `limit`, `unreadOnly`<br>Header `authorization`<br>Status `401`, `500` | [Source](../backend/routes/portal.js#L1323) |
| PUT | `/api/portal/travel/notifications/{id}/read` | Route-level |  | Header `authorization`<br>Status `400`, `401`, `404`, `500` | [Source](../backend/routes/portal.js#L1342) |
| POST | `/api/portal/travel/notifications/mark-all-read` | Route-level |  | Header `authorization`<br>Status `401`, `500` | [Source](../backend/routes/portal.js#L1356) |
| GET | `/api/portal/travel/profile` | Route-level |  | Header `authorization`<br>Status `401`, `404`, `500` | [Source](../backend/routes/portal.js#L1369) |
| GET | `/api/portal/travel/travellers` | Route-level |  | Header `authorization`<br>Status `401`, `500` | [Source](../backend/routes/portal.js#L1524) |
| POST | `/api/portal/travel/travellers` | Route-level |  | Body `fullName`, `relationship`<br>Header `authorization`<br>Status `201`, `400`, `401`, `429`, `500` | [Source](../backend/routes/portal.js#L1549) |
| POST | `/api/portal/travel/travellers/{id}/passport-upload` | Route-level |  | Header `authorization`<br>Status `201`, `400`, `401`, `404`, `409`, `413`, `415`, `500`, `502`, `503`<br>Upload `file` | [Source](../backend/routes/portal.js#L1605) |
| GET | `/api/portal/travel/visa/applications` | Route-level |  | Header `authorization`<br>Status `401`, `500` | [Source](../backend/routes/portal.js#L2249) |
| POST | `/api/portal/travel/visa/applications` | Route-level |  | Header `authorization`<br>Status `201`, `400`, `401`, `500` | [Source](../backend/routes/portal.js#L2273) |
| DELETE | `/api/portal/travel/visa/applications/{id}` | Route-level |  | Header `authorization`<br>Status `400`, `401`, `404`, `409`, `500` | [Source](../backend/routes/portal.js#L2685) |
| GET | `/api/portal/travel/visa/checklist-preview` | Route-level |  | Query `applicationType`, `destinationCountry`<br>Header `authorization`<br>Status `400`, `401`, `500` | [Source](../backend/routes/portal.js#L2227) |
| POST | `/api/portal/travel/visa/documents/{itemId}/upload` | Route-level |  | Header `authorization`<br>Status `201`, `400`, `401`, `404`, `409`, `500`, `502`<br>Upload `file` | [Source](../backend/routes/portal.js#L2362) |
| GET | `/api/portal/travel/visa/documents/{itemId}/view-url` | Route-level |  | Header `authorization`<br>Status `400`, `401`, `404`, `500` | [Source](../backend/routes/portal.js#L2472) |
| GET | `/api/portal/travel/visa/letters/{letterId}/generated` | Route-level |  | Query `download`<br>Header `authorization`<br>Status `400`, `401`, `404`, `500` | [Source](../backend/routes/portal.js#L2509) |
| GET | `/api/portal/travel/visa/letters/{letterId}/signed` | Route-level |  | Query `download`<br>Header `authorization`<br>Status `400`, `401`, `404`, `500` | [Source](../backend/routes/portal.js#L2536) |
| POST | `/api/portal/travel/visa/letters/{letterId}/signed-upload` | Route-level |  | Header `authorization`<br>Status `201`, `400`, `401`, `404`, `500`, `502`<br>Upload `file` | [Source](../backend/routes/portal.js#L2563) |

## api/pos

| Method | Path | Access | Contract | Handler details | Source |
| --- | --- | --- | --- | --- | --- |
| GET | `/api/pos/registers` | Staff JWT | List POS registers (POS surface) | Query `isActive`<br>Status `500` | [Source](../backend/routes/pos.js#L195) |
| POST | `/api/pos/registers` | Staff JWT |  | Body `isActive`, `locationId`, `name`, `openingFloat`<br>Status `201`, `400`, `500` | [Source](../backend/routes/pos.js#L234) |
| DELETE | `/api/pos/registers/{id}` | Staff JWT |  | Status `204`, `400`, `404`, `409`, `500` | [Source](../backend/routes/pos.js#L365) |
| GET | `/api/pos/registers/{id}` | Staff JWT |  | Status `400`, `404`, `500` | [Source](../backend/routes/pos.js#L214) |
| PUT | `/api/pos/registers/{id}` | Staff JWT |  | Status `400`, `404`, `500` | [Source](../backend/routes/pos.js#L293) |
| GET | `/api/pos/sale-context/{patientId}` | Staff JWT |  | Status `400`, `404`, `500` | [Source](../backend/routes/pos.js#L900) |
| GET | `/api/pos/sales` | Staff JWT |  | Query `from`, `patientId`, `shiftId`, `status`, `to`<br>Status `500` | [Source](../backend/routes/pos.js#L1449) |
| POST | `/api/pos/sales` | Staff JWT | Record a POS sale | Body `couponCode`, `discountTotal`, `lineItems`, `managerOverride`, `notes`, `paidAmount`, `patientId`, `paymentBreakdownJson`, `paymentMethod`, `shiftId`, `taxTotal`<br>Status `201`, `400`, `403`, `404`, `409`, `500` | [Source](../backend/routes/pos.js#L997) |
| GET | `/api/pos/sales/{id}` | Staff JWT |  | Status `400`, `403`, `404`, `500` | [Source](../backend/routes/pos.js#L1808) |
| POST | `/api/pos/sales/{id}/refund` | Staff JWT |  | Body `amountCents`, `reason`<br>Status `400`, `404`, `409`, `500` | [Source](../backend/routes/pos.js#L2713) |
| POST | `/api/pos/sales/{id}/void` | Staff JWT |  | Body `reason`<br>Status `400`, `404`, `409`, `500` | [Source](../backend/routes/pos.js#L2509) |
| GET | `/api/pos/sales/by-month` | Staff JWT |  | Query `from`, `limit`, `offset`, `orderBy`, `to`<br>Status `400`, `500` | [Source](../backend/routes/pos.js#L1686) |
| POST | `/api/pos/sales/finalize` | Staff JWT |  | Body `discountCents`, `items`, `patientId`, `payments`, `taxCents`<br>Status `201`, `400`, `404`, `500` | [Source](../backend/routes/pos.js#L1925) |
| GET | `/api/pos/sales/stats` | Staff JWT |  | Query `from`, `to`<br>Status `400`, `500` | [Source](../backend/routes/pos.js#L1538) |
| GET | `/api/pos/shifts` | Staff JWT |  | Query `from`, `registerId`, `status`, `to`<br>Status `500` | [Source](../backend/routes/pos.js#L647) |
| GET | `/api/pos/shifts/{id}` | Staff JWT |  | Status `400`, `403`, `404`, `500` | [Source](../backend/routes/pos.js#L675) |
| POST | `/api/pos/shifts/{id}/close` | Staff JWT |  | Body `closingTotal`, `notes`<br>Status `400`, `403`, `404`, `409`, `500` | [Source](../backend/routes/pos.js#L497) |
| POST | `/api/pos/shifts/{id}/deposit` | Staff JWT |  |  | [Source](../backend/routes/pos.js#L827) |
| GET | `/api/pos/shifts/{id}/petty-cash` | Staff JWT |  | Status `400`, `403`, `404`, `500` | [Source](../backend/routes/pos.js#L838) |
| POST | `/api/pos/shifts/{id}/withdraw` | Staff JWT |  |  | [Source](../backend/routes/pos.js#L831) |
| GET | `/api/pos/shifts/current` | Staff JWT |  | Status `500` | [Source](../backend/routes/pos.js#L631) |
| POST | `/api/pos/shifts/open` | Staff JWT | Open a POS shift | Body `openingFloat`, `registerId`<br>Status `201`, `400`, `404`, `409`, `500` | [Source](../backend/routes/pos.js#L410) |

## api/projects

| Method | Path | Access | Contract | Handler details | Source |
| --- | --- | --- | --- | --- | --- |
| GET | `/api/projects` | Staff JWT | List projects | Query `count`, `fields`, `limit`, `offset`, `status`<br>Status `500` | [Source](../backend/routes/projects.js#L12) |
| POST | `/api/projects` | Staff JWT | Create a project | Body `budget`, `contactId`, `dealId`, `description`, `endDate`, `name`, `priority`, `startDate`<br>Status `201`, `400`, `500` | [Source](../backend/routes/projects.js#L202) |
| DELETE | `/api/projects/{id}` | Staff JWT | Delete a project | Status `204`, `400`, `404`, `500` | [Source](../backend/routes/projects.js#L263) |
| GET | `/api/projects/{id}` | Staff JWT | Read a project | Status `400`, `404`, `500` | [Source](../backend/routes/projects.js#L184) |
| PUT | `/api/projects/{id}` | Staff JWT | Update a project | Body `budget`, `contactId`, `dealId`, `description`, `endDate`, `name`, `priority`, `startDate`, `status`<br>Status `400`, `404`, `500` | [Source](../backend/routes/projects.js#L230) |
| GET | `/api/projects/stats` | Staff JWT | Project-rollup KPIs | Query `from`, `to`<br>Status `400`, `500` | [Source](../backend/routes/projects.js#L95) |

## api/push

| Method | Path | Access | Contract | Handler details | Source |
| --- | --- | --- | --- | --- | --- |
| POST | `/api/push/send` | Staff JWT | Send a web-push notification | Body `body`, `icon`, `title`, `url`, `userIds`<br>Status `400`, `500` | [Source](../backend/routes/push.js#L62) |
| POST | `/api/push/send-campaign` | Staff JWT |  | Body `body`, `icon`, `title`, `url`<br>Status `400`, `500` | [Source](../backend/routes/push.js#L138) |
| POST | `/api/push/send-test` | Staff JWT |  | Body `body`, `icon`, `title`, `url`<br>Status `500` | [Source](../backend/routes/push.js#L109) |
| GET | `/api/push/stats` | Staff JWT |  | Status `500` | [Source](../backend/routes/push.js#L204) |
| POST | `/api/push/subscribe` | Staff JWT |  | Body `auth`, `endpoint`, `p256dh`<br>Header `user-agent`<br>Status `400`, `500` | [Source](../backend/routes/push.js#L10) |
| POST | `/api/push/subscribe/visitor` | Route-level |  | Body `auth`, `contactId`, `endpoint`, `p256dh`<br>Header `user-agent`<br>Status `400`, `500` | [Source](../backend/routes/push.js#L28) |
| GET | `/api/push/templates` | Staff JWT |  | Status `500` | [Source](../backend/routes/push.js#L166) |
| POST | `/api/push/templates` | Staff JWT |  | Body `body`, `category`, `icon`, `name`, `title`, `url`<br>Status `201`, `500` | [Source](../backend/routes/push.js#L172) |
| DELETE | `/api/push/templates/{id}` | Staff JWT |  | Status `404`, `500` | [Source](../backend/routes/push.js#L188) |
| PUT | `/api/push/templates/{id}` | Staff JWT |  | Body `body`, `category`, `icon`, `name`, `title`, `url`<br>Status `404`, `500` | [Source](../backend/routes/push.js#L179) |
| DELETE | `/api/push/unsubscribe` | Staff JWT |  | Body `endpoint`<br>Status `500` | [Source](../backend/routes/push.js#L51) |
| GET | `/api/push/vapid-key` | Route-level |  |  | [Source](../backend/routes/push.js#L198) |

## api/quotas

| Method | Path | Access | Contract | Handler details | Source |
| --- | --- | --- | --- | --- | --- |
| GET | `/api/quotas` | Staff JWT | List sales quotas | Query `fields`, `period`, `userId`<br>Status `500` | [Source](../backend/routes/quotas.js#L32) |
| POST | `/api/quotas` | Staff JWT |  | Query `userId`<br>Body `period`, `target`, `userId`<br>Status `201`, `400`, `500` | [Source](../backend/routes/quotas.js#L87) |
| DELETE | `/api/quotas/{id}` | Staff JWT |  | Status `204`, `404`, `500` | [Source](../backend/routes/quotas.js#L153) |
| PUT | `/api/quotas/{id}` | Staff JWT |  | Body `target`<br>Status `400`, `404`, `500` | [Source](../backend/routes/quotas.js#L129) |
| GET | `/api/quotas/attainment` | Staff JWT |  | Query `period`<br>Status `400`, `500` | [Source](../backend/routes/quotas.js#L221) |
| GET | `/api/quotas/leaderboard` | Staff JWT |  | Query `period`<br>Status `400`, `500` | [Source](../backend/routes/quotas.js#L234) |

## api/quotes

| Method | Path | Access | Contract | Handler details | Source |
| --- | --- | --- | --- | --- | --- |
| GET | `/api/quotes` | Staff JWT |  | Query `limit`, `page`, `search`, `status`<br>Status `500` | [Source](../backend/routes/quotes.js#L876) |
| POST | `/api/quotes` | Staff JWT |  | Status `201`, `400`, `409`, `500` | [Source](../backend/routes/quotes.js#L922) |
| DELETE | `/api/quotes/{id}` | Staff JWT |  | Status `400`, `404`, `500` | [Source](../backend/routes/quotes.js#L986) |
| GET | `/api/quotes/{id}` | Staff JWT |  | Status `400`, `404`, `500` | [Source](../backend/routes/quotes.js#L909) |
| PATCH | `/api/quotes/{id}` | Staff JWT |  | Status `400`, `404`, `409`, `500` | [Source](../backend/routes/quotes.js#L934) |
| GET | `/api/quotes/{id}/pdf` | Staff JWT |  | Status `400`, `404`, `500` | [Source](../backend/routes/quotes.js#L611) |
| PATCH | `/api/quotes/{id}/status` | Staff JWT |  | Body `status`<br>Status `400`, `404`, `500` | [Source](../backend/routes/quotes.js#L969) |
| GET | `/api/quotes/catalog` | Staff JWT |  | Status `500` | [Source](../backend/routes/quotes.js#L413) |
| GET | `/api/quotes/export.csv` | Staff JWT |  | Status `500` | [Source](../backend/routes/quotes.js#L452) |
| GET | `/api/quotes/export.xlsx` | Staff JWT |  | Status `500` | [Source](../backend/routes/quotes.js#L493) |
| POST | `/api/quotes/import.csv` | Staff JWT |  | Body `csv`<br>Status `400`<br>Upload `file` | [Source](../backend/routes/quotes.js#L504) |
| POST | `/api/quotes/import.xlsx` | Staff JWT |  | Status `400`<br>Upload `file` | [Source](../backend/routes/quotes.js#L564) |
| GET | `/api/quotes/stats` | Staff JWT |  | Status `500` | [Source](../backend/routes/quotes.js#L577) |
| GET | `/api/quotes/template.csv` | Staff JWT |  |  | [Source](../backend/routes/quotes.js#L440) |
| GET | `/api/quotes/template.xlsx` | Staff JWT |  |  | [Source](../backend/routes/quotes.js#L446) |

## api/ratehawk

| Method | Path | Access | Contract | Handler details | Source |
| --- | --- | --- | --- | --- | --- |
| POST | `/api/ratehawk/book` | Staff JWT |  | Body `checkInDate`, `checkOutDate`, `guestNames`, `hotelId`, `roomType`, `subBrand`<br>Status `400`, `402`, `500` | [Source](../backend/routes/ratehawk.js#L115) |
| POST | `/api/ratehawk/cancel/{bookingId}` | Staff JWT |  | Body `reason`<br>Status `402`, `500` | [Source](../backend/routes/ratehawk.js#L209) |
| GET | `/api/ratehawk/cap-status` | Staff JWT |  | Status `402`, `500` | [Source](../backend/routes/ratehawk.js#L259) |
| POST | `/api/ratehawk/search` | Staff JWT | [TRAVEL] Search RateHawk hotel inventory | Body `checkInDate`, `checkOutDate`, `destinationCity`, `guests`, `rooms`, `subBrand`<br>Status `400`, `402`, `500` | [Source](../backend/routes/ratehawk.js#L48) |

## api/report-schedules

| Method | Path | Access | Contract | Handler details | Source |
| --- | --- | --- | --- | --- | --- |
| GET | `/api/report-schedules` | Staff JWT | List scheduled report exports | Query `fields`, `limit`, `offset`, `page`<br>Status `500` | [Source](../backend/routes/report_schedules.js#L31) |
| POST | `/api/report-schedules` | Staff JWT | Create a scheduled report export | Body `cronExpression`, `enabled`, `format`, `frequency`, `groupBy`, `metrics`, `name`, `recipients`, `reportType`<br>Status `201`, `400`, `500` | [Source](../backend/routes/report_schedules.js#L150) |
| DELETE | `/api/report-schedules/{id}` | Staff JWT |  | Status `204`, `404`, `500` | [Source](../backend/routes/report_schedules.js#L280) |
| PUT | `/api/report-schedules/{id}` | Staff JWT |  | Body `cronExpression`, `enabled`, `format`, `frequency`, `groupBy`, `metrics`, `name`, `recipients`, `reportType`<br>Status `400`, `404`, `500` | [Source](../backend/routes/report_schedules.js#L214) |
| PUT | `/api/report-schedules/{id}/toggle` | Staff JWT |  | Status `404`, `500` | [Source](../backend/routes/report_schedules.js#L292) |

## api/reports

| Method | Path | Access | Contract | Handler details | Source |
| --- | --- | --- | --- | --- | --- |
| GET | `/api/reports/agent-performance` | Staff JWT |  | Query `endDate`, `startDate`<br>Status `500` | [Source](../backend/routes/reports.js#L191) |
| GET | `/api/reports/agent/{userId}` | Staff JWT |  | Query `endDate`, `startDate`<br>Status `404`, `500` | [Source](../backend/routes/reports.js#L237) |
| GET | `/api/reports/detailed/{type}` | Staff JWT |  | Query `endDate`, `limit`, `offset`, `ownerId`, `page`, `startDate`, `status`<br>Status `400`, `500` | [Source](../backend/routes/reports.js#L303) |
| GET | `/api/reports/export-csv` | Staff JWT |  | Query `endDate`, `format`, `ownerId`, `startDate`, `status`, `type`<br>Status `400` | [Source](../backend/routes/reports.js#L381) |
| GET | `/api/reports/export-pdf` | Staff JWT |  | Query `currency`, `endDate`, `groupBy`, `metric`, `startDate`, `type` | [Source](../backend/routes/reports.js#L556) |
| GET | `/api/reports/leaderboard` | Staff JWT |  | Query `endDate`, `metric`, `startDate`<br>Status `500` | [Source](../backend/routes/reports.js#L267) |
| GET | `/api/reports/query` | Staff JWT |  |  | [Source](../backend/routes/reports.js#L181) |

## api/roles

| Method | Path | Access | Contract | Handler details | Source |
| --- | --- | --- | --- | --- | --- |
| GET | `/api/roles` | Staff JWT | List role definitions + permissions | Query `limit`, `page`, `tenantId`<br>Header `x-active-tenant`<br>Status `500` | [Source](../backend/routes/roles.js#L389) |
| POST | `/api/roles` | Staff JWT |  | Body `dataScope`, `description`, `key`, `landingPath`, `name`, `permissions`, `subBrandScope`, `userType`<br>Status `201`, `400`, `404`, `409`, `500` | [Source](../backend/routes/roles.js#L741) |
| DELETE | `/api/roles/{id}` | Staff JWT |  | Status `403`, `404`, `409`, `500` | [Source](../backend/routes/roles.js#L1138) |
| GET | `/api/roles/{id}` | Staff JWT |  | Status `403`, `404`, `500` | [Source](../backend/routes/roles.js#L698) |
| PUT | `/api/roles/{id}` | Staff JWT |  | Body `dataScope`, `description`, `key`, `landingPath`, `name`, `subBrandScope`<br>Status `400`, `403`, `404`, `409`, `500` | [Source](../backend/routes/roles.js#L977) |
| GET | `/api/roles/{id}/accessible-pages` | Staff JWT |  | Status `403`, `404`, `500` | [Source](../backend/routes/roles.js#L2474) |
| DELETE | `/api/roles/{id}/assign/{userId}` | Staff JWT |  | Status `403`, `404`, `409`, `500` | [Source](../backend/routes/roles.js#L2056) |
| POST | `/api/roles/{id}/assign/{userId}` | Staff JWT |  | Status `201`, `403`, `404`, `409`, `500` | [Source](../backend/routes/roles.js#L1810) |
| DELETE | `/api/roles/{id}/members/{userId}` | Staff JWT |  | Status `400`, `403`, `404`, `409`, `500` | [Source](../backend/routes/roles.js#L1932) |
| GET | `/api/roles/{id}/permissions` | Staff JWT |  | Status `403`, `404`, `500` | [Source](../backend/routes/roles.js#L1210) |
| POST | `/api/roles/{id}/permissions` | Staff JWT |  | Body `action`, `module`<br>Status `201`, `400`, `403`, `404`, `409`, `500` | [Source](../backend/routes/roles.js#L1245) |
| PUT | `/api/roles/{id}/permissions` | Staff JWT |  | Body `note`, `permissions`<br>Status `400`, `403`, `404`, `500` | [Source](../backend/routes/roles.js#L1446) |
| DELETE | `/api/roles/{id}/permissions/{module}/{action}` | Staff JWT |  | Status `403`, `404`, `500` | [Source](../backend/routes/roles.js#L1338) |
| POST | `/api/roles/{id}/permissions/restore` | Staff JWT |  | Body `note`, `versionId`<br>Status `400`, `403`, `404`, `500` | [Source](../backend/routes/roles.js#L2612) |
| GET | `/api/roles/{id}/permissions/versions` | Staff JWT |  | Query `skip`, `take`<br>Status `403`, `404`, `500` | [Source](../backend/routes/roles.js#L2515) |
| GET | `/api/roles/{id}/permissions/versions/{versionId}` | Staff JWT |  | Status `403`, `404`, `500` | [Source](../backend/routes/roles.js#L2560) |
| GET | `/api/roles/{id}/users` | Staff JWT |  | Query `limit`, `page`<br>Status `403`, `404`, `500` | [Source](../backend/routes/roles.js#L1717) |
| GET | `/api/roles/{id}/widgets` | Staff JWT |  | Status `403`, `404`, `500` | [Source](../backend/routes/roles.js#L2339) |
| PUT | `/api/roles/{id}/widgets` | Staff JWT |  | Body `widgets`<br>Status `400`, `403`, `404`, `500` | [Source](../backend/routes/roles.js#L2372) |
| GET | `/api/roles/catalog` | Staff JWT |  | Status `503` | [Source](../backend/routes/roles.js#L645) |
| GET | `/api/roles/lead-visibility` | Staff JWT |  | Status `404`, `500` | [Source](../backend/routes/roles.js#L551) |
| PUT | `/api/roles/lead-visibility` | Staff JWT |  | Body `visibility`<br>Status `400`, `404`, `500` | [Source](../backend/routes/roles.js#L578) |
| POST | `/api/roles/users/{userId}/roles` | Staff JWT |  | Body `roleIds`<br>Status `400`, `403`, `404`, `409`, `500` | [Source](../backend/routes/roles.js#L2164) |

## api/sales-teams

| Method | Path | Access | Contract | Handler details | Source |
| --- | --- | --- | --- | --- | --- |
| GET | `/api/sales-teams` | Staff JWT |  | Status `500` | [Source](../backend/routes/sales_teams.js#L79) |
| POST | `/api/sales-teams` | Staff JWT |  | Body `managerId`, `memberIds`, `name`<br>Status `201`, `400`, `500` | [Source](../backend/routes/sales_teams.js#L86) |
| DELETE | `/api/sales-teams/{id}` | Staff JWT |  | Status `404`, `500` | [Source](../backend/routes/sales_teams.js#L125) |
| PUT | `/api/sales-teams/{id}` | Staff JWT |  | Body `managerId`, `memberIds`, `name`<br>Status `400`, `404`, `500` | [Source](../backend/routes/sales_teams.js#L101) |

## api/sandbox

| Method | Path | Access | Contract | Handler details | Source |
| --- | --- | --- | --- | --- | --- |
| GET | `/api/sandbox` | Staff JWT |  | Status `500` | [Source](../backend/routes/sandbox.js#L24) |
| POST | `/api/sandbox` | Staff JWT |  | Body `description`, `name`<br>Status `201`, `400`, `500` | [Source](../backend/routes/sandbox.js#L65) |
| DELETE | `/api/sandbox/{id}` | Staff JWT |  | Status `204`, `400`, `404`, `500` | [Source](../backend/routes/sandbox.js#L233) |
| GET | `/api/sandbox/{id}` | Staff JWT |  | Status `400`, `404`, `500` | [Source](../backend/routes/sandbox.js#L178) |
| GET | `/api/sandbox/{id}/download` | Staff JWT |  | Status `400`, `404`, `500` | [Source](../backend/routes/sandbox.js#L209) |
| POST | `/api/sandbox/{id}/restore` | Staff JWT |  | Status `400`, `404`, `500` | [Source](../backend/routes/sandbox.js#L275) |
| POST | `/api/sandbox/reset` | Staff JWT |  | Body `confirm`<br>Status `400`, `500` | [Source](../backend/routes/sandbox.js#L450) |

## api/scim

| Method | Path | Access | Contract | Handler details | Source |
| --- | --- | --- | --- | --- | --- |
| GET | `/api/scim/tokens` | Staff JWT |  | Status `401`, `500` | [Source](../backend/routes/scim.js#L19) |
| POST | `/api/scim/tokens` | Staff JWT |  | Body `name`<br>Status `201`, `400`, `401`, `500` | [Source](../backend/routes/scim.js#L42) |
| DELETE | `/api/scim/tokens/{id}` | Staff JWT |  | Status `401`, `404`, `500` | [Source](../backend/routes/scim.js#L73) |
| GET | `/api/scim/v2/Groups` | Route-level |  |  | [Source](../backend/routes/scim.js#L335) |
| GET | `/api/scim/v2/Users` | Route-level | List provisioned users (SCIM 2.0) | Query `count`, `filter`, `startIndex`<br>Status `500` | [Source](../backend/routes/scim.js#L161) |
| POST | `/api/scim/v2/Users` | Route-level |  | Status `201`, `400`, `409`, `500` | [Source](../backend/routes/scim.js#L196) |
| DELETE | `/api/scim/v2/Users/{id}` | Route-level |  | Status `204`, `404`, `500` | [Source](../backend/routes/scim.js#L319) |
| GET | `/api/scim/v2/Users/{id}` | Route-level |  | Status `404`, `500` | [Source](../backend/routes/scim.js#L244) |
| PATCH | `/api/scim/v2/Users/{id}` | Route-level |  | Body `Operations`<br>Status `404`, `500` | [Source](../backend/routes/scim.js#L265) |

## api/search

| Method | Path | Access | Contract | Handler details | Source |
| --- | --- | --- | --- | --- | --- |
| GET | `/api/search` | Staff JWT | Global free-text search | Query `q` | [Source](../backend/routes/search.js#L456) |

## api/security

| Method | Path | Access | Contract | Handler details | Source |
| --- | --- | --- | --- | --- | --- |
| POST | `/api/security/csp-report` | Route-level |  | Header `host`, `user-agent`<br>Status `204`, `413` | [Source](../backend/routes/security_reports.js#L151) |
| GET | `/api/security/incidents` | Staff JWT |  | Query `limit`, `offset`, `since`, `type`<br>Status `500` | [Source](../backend/routes/security_reports.js#L241) |
| POST | `/api/security/incidents/{id}/review` | Staff JWT |  | Body `reviewNote`, `severity`<br>Status `400`, `404`, `500` | [Source](../backend/routes/security_reports.js#L398) |
| GET | `/api/security/violations` | Staff JWT |  | Query `limit`, `since`<br>Status `500` | [Source](../backend/routes/security_reports.js#L331) |

## api/sentiment

| Method | Path | Access | Contract | Handler details | Source |
| --- | --- | --- | --- | --- | --- |
| POST | `/api/sentiment/analyze` | Staff JWT |  | Body `text`<br>Status `400`, `500` | [Source](../backend/routes/sentiment.js#L26) |
| POST | `/api/sentiment/analyze-batch` | Staff JWT |  | Body `emailIds`<br>Status `400`, `500` | [Source](../backend/routes/sentiment.js#L78) |
| POST | `/api/sentiment/analyze-message/{emailId}` | Staff JWT |  | Status `400`, `404`, `500` | [Source](../backend/routes/sentiment.js#L44) |
| GET | `/api/sentiment/negative-recent` | Staff JWT |  | Query `limit`<br>Status `500` | [Source](../backend/routes/sentiment.js#L193) |
| GET | `/api/sentiment/stats` | Staff JWT |  | Status `500` | [Source](../backend/routes/sentiment.js#L121) |

## api/sequences

| Method | Path | Access | Contract | Handler details | Source |
| --- | --- | --- | --- | --- | --- |
| GET | `/api/sequences` | Staff JWT | List drip sequences | Query `fields`<br>Status `500` | [Source](../backend/routes/sequences.js#L213) |
| POST | `/api/sequences` | Staff JWT | Create a sequence | Body `edges`, `isActive`, `name`, `nodes`<br>Status `201`, `400`, `500` | [Source](../backend/routes/sequences.js#L255) |
| DELETE | `/api/sequences/{id}` | Staff JWT |  | Status `400`, `404`, `500` | [Source](../backend/routes/sequences.js#L367) |
| PATCH | `/api/sequences/{id}` | Staff JWT |  | Body `edges`, `isActive`, `name`, `nodes`<br>Status `400`, `404`, `500` | [Source](../backend/routes/sequences.js#L324) |
| POST | `/api/sequences/{id}/enroll` | Staff JWT | Enroll a contact (or list of contacts) into a sequence | Body `contactId`<br>Status `400`, `404`, `500` | [Source](../backend/routes/sequences.js#L383) |
| GET | `/api/sequences/{id}/steps` | Staff JWT |  | Status `404`, `500` | [Source](../backend/routes/sequences.js#L618) |
| POST | `/api/sequences/{id}/steps` | Staff JWT |  | Body `attachmentRefsJson`, `conditionJson`, `delayMinutes`, `emailTemplateId`, `falseNextPosition`, `kind`, `name`, `pauseOnReply`, `position`, `smsBody`, `trueNextPosition`<br>Status `201`, `400`, `404`, `500` | [Source](../backend/routes/sequences.js#L636) |
| PATCH | `/api/sequences/{id}/toggle` | Staff JWT |  | Body `isActive`<br>Status `404`, `500` | [Source](../backend/routes/sequences.js#L308) |
| POST | `/api/sequences/debug/tick` | Staff JWT |  | Status `500` | [Source](../backend/routes/sequences.js#L851) |
| DELETE | `/api/sequences/enrollments/{id}` | Staff JWT |  | Status `404`, `500` | [Source](../backend/routes/sequences.js#L467) |
| PATCH | `/api/sequences/enrollments/{id}/pause` | Staff JWT |  | Status `404`, `500` | [Source](../backend/routes/sequences.js#L432) |
| PATCH | `/api/sequences/enrollments/{id}/resume` | Staff JWT |  | Status `404`, `500` | [Source](../backend/routes/sequences.js#L449) |
| GET | `/api/sequences/stats` | Staff JWT |  | Query `from`, `to`<br>Status `400`, `500` | [Source](../backend/routes/sequences.js#L87) |
| DELETE | `/api/sequences/steps/{id}` | Staff JWT |  | Status `400`, `404`, `500` | [Source](../backend/routes/sequences.js#L817) |
| PUT | `/api/sequences/steps/{id}` | Staff JWT |  | Body `attachmentRefsJson`, `conditionJson`, `delayMinutes`, `emailTemplateId`, `falseNextPosition`, `kind`, `name`, `pauseOnReply`, `smsBody`, `trueNextPosition`<br>Status `400`, `404`, `500` | [Source](../backend/routes/sequences.js#L738) |
| GET | `/api/sequences/triggers` | Staff JWT |  |  | [Source](../backend/routes/sequences.js#L37) |

## api/settings

| Method | Path | Access | Contract | Handler details | Source |
| --- | --- | --- | --- | --- | --- |
| GET | `/api/settings/google-maps` | Staff JWT |  | Status `500` | [Source](../backend/routes/google_maps_settings.js#L32) |
| PUT | `/api/settings/google-maps` | Staff JWT |  | Body `apiKey` | [Source](../backend/routes/google_maps_settings.js#L42) |
| GET | `/api/settings/lead-capture` | Staff JWT | Read the tenant's multi-channel lead-capture config (ADMIN) | Status `404`, `500` | [Source](../backend/routes/lead_capture_settings.js#L167) |
| PUT | `/api/settings/lead-capture` | Staff JWT | Update the channel-toggle / cooldown maps (ADMIN) | Body `channels`, `cooldowns`<br>Status `400`, `404`, `500` | [Source](../backend/routes/lead_capture_settings.js#L208) |
| POST | `/api/settings/lead-capture/form-routing-mappings` | Staff JWT | Create a form-ID → sub-brand routing mapping (ADMIN) | Body `assignedTeamId`, `channel`, `externalFormId`, `isActive`, `notes`, `subBrand`<br>Status `201`, `400`, `409`, `500` | [Source](../backend/routes/lead_capture_settings.js#L270) |
| DELETE | `/api/settings/lead-capture/form-routing-mappings/{id}` | Staff JWT | Delete a form-routing mapping (ADMIN) | Status `204`, `400`, `404`, `500` | [Source](../backend/routes/lead_capture_settings.js#L421) |
| PUT | `/api/settings/lead-capture/form-routing-mappings/{id}` | Staff JWT | Update a form-routing mapping (ADMIN) | Body `assignedTeamId`, `channel`, `externalFormId`, `isActive`, `notes`, `subBrand`<br>Status `400`, `404`, `409`, `500` | [Source](../backend/routes/lead_capture_settings.js#L336) |
| DELETE | `/api/settings/webhook-credential` | Staff JWT | Revoke the tenant's webhook credential (ADMIN) | Status `404`, `500` | [Source](../backend/routes/settings.js#L184) |
| GET | `/api/settings/webhook-credential` | Staff JWT | Read tenant webhook signing config (ADMIN) | Status `500` | [Source](../backend/routes/settings.js#L60) |
| POST | `/api/settings/webhook-credential` | Staff JWT | Create or replace the tenant's webhook credential (ADMIN) | Status `201`, `402`, `409`, `500` | [Source](../backend/routes/settings.js#L81) |
| POST | `/api/settings/webhook-credential/rotate` | Staff JWT | Rotate the webhook credential (ADMIN) | Status `402`, `404`, `500` | [Source](../backend/routes/settings.js#L135) |

## api/shared-inbox

| Method | Path | Access | Contract | Handler details | Source |
| --- | --- | --- | --- | --- | --- |
| GET | `/api/shared-inbox` | Staff JWT | List shared-inbox threads | Query `fields`<br>Status `500` | [Source](../backend/routes/shared_inbox.js#L29) |
| POST | `/api/shared-inbox` | Staff JWT |  | Body `emailAddress`, `members`, `name`<br>Status `201`, `400`, `409`, `500` | [Source](../backend/routes/shared_inbox.js#L57) |
| DELETE | `/api/shared-inbox/{id}` | Staff JWT |  | Status `404`, `500` | [Source](../backend/routes/shared_inbox.js#L113) |
| PUT | `/api/shared-inbox/{id}` | Staff JWT |  | Body `emailAddress`, `members`, `name`<br>Status `404`, `409`, `500` | [Source](../backend/routes/shared_inbox.js#L84) |
| POST | `/api/shared-inbox/{id}/assign-message` | Staff JWT |  | Body `messageId`, `targetUserId`<br>Status `400`, `404`, `500` | [Source](../backend/routes/shared_inbox.js#L232) |
| POST | `/api/shared-inbox/{id}/members` | Staff JWT |  | Body `action`, `targetUserId`<br>Status `400`, `404`, `500` | [Source](../backend/routes/shared_inbox.js#L130) |
| GET | `/api/shared-inbox/{id}/messages` | Staff JWT |  | Status `404`, `500` | [Source](../backend/routes/shared_inbox.js#L176) |

## api/signatures

| Method | Path | Access | Contract | Handler details | Source |
| --- | --- | --- | --- | --- | --- |
| GET | `/api/signatures` | Staff JWT | List e-signature requests | Query `documentType`, `fields`, `patientId`, `status`<br>Status `400`, `500` | [Source](../backend/routes/signatures.js#L800) |
| POST | `/api/signatures` | Staff JWT | Create an e-signature request | Body `documentId`, `documentName`, `documentType`, `expiresInDays`, `serviceIds`, `signerEmail`, `signerName`, `targetPatientId`, `visitId`<br>Status `201`, `400`, `404`, `500` | [Source](../backend/routes/signatures.js#L921) |
| DELETE | `/api/signatures/{id}` | Staff JWT |  | Status `400`, `404`, `409`, `500` | [Source](../backend/routes/signatures.js#L1041) |
| GET | `/api/signatures/{id}` | Staff JWT |  | Status `400`, `404`, `500` | [Source](../backend/routes/signatures.js#L1021) |
| GET | `/api/signatures/{id}/pdf` | Staff JWT |  | Status `400`, `404`, `409`, `500` | [Source](../backend/routes/signatures.js#L870) |
| POST | `/api/signatures/{id}/resend` | Staff JWT |  | Status `400`, `404`, `409`, `500` | [Source](../backend/routes/signatures.js#L1066) |
| POST | `/api/signatures/decline/{token}` | Staff JWT |  | Status `404`, `409`, `500` | [Source](../backend/routes/signatures.js#L773) |
| GET | `/api/signatures/sign/{token}` | Route-level |  | Status `404`, `410`, `500` | [Source](../backend/routes/signatures.js#L475) |
| POST | `/api/signatures/sign/{token}` | Route-level |  | Body `signature`<br>Status `400`, `404`, `409`, `410`, `500` | [Source](../backend/routes/signatures.js#L646) |
| GET | `/api/signatures/sign/{token}/pdf` | Route-level |  | Status `404`, `410`, `500` | [Source](../backend/routes/signatures.js#L516) |

## api/sla

| Method | Path | Access | Contract | Handler details | Source |
| --- | --- | --- | --- | --- | --- |
| POST | `/api/sla/_test/backdate-ticket/{id}` | Staff JWT |  | Body `resolveOffsetMinutes`, `responseOffsetMinutes`<br>Status `400`, `404`, `500` | [Source](../backend/routes/sla.js#L399) |
| POST | `/api/sla/apply-all` | Staff JWT |  | Query `force`<br>Body `force`<br>Status `500` | [Source](../backend/routes/sla.js#L217) |
| POST | `/api/sla/apply/{ticketId}` | Staff JWT |  | Status `400`, `404`, `500` | [Source](../backend/routes/sla.js#L178) |
| GET | `/api/sla/breaches` | Staff JWT |  | Status `500` | [Source](../backend/routes/sla.js#L266) |
| POST | `/api/sla/check-breaches` | Staff JWT |  | Status `500` | [Source](../backend/routes/sla.js#L367) |
| GET | `/api/sla/policies` | Staff JWT |  | Query `fields`<br>Status `500` | [Source](../backend/routes/sla.js#L35) |
| POST | `/api/sla/policies` | Staff JWT |  | Body `isActive`, `name`, `priority`, `resolveMinutes`, `responseMinutes`<br>Status `201`, `400`, `500` | [Source](../backend/routes/sla.js#L70) |
| DELETE | `/api/sla/policies/{id}` | Staff JWT |  | Status `204`, `400`, `404`, `500` | [Source](../backend/routes/sla.js#L157) |
| PUT | `/api/sla/policies/{id}` | Staff JWT |  | Body `isActive`, `name`, `priority`, `resolveMinutes`, `responseMinutes`<br>Status `400`, `404`, `500` | [Source](../backend/routes/sla.js#L112) |
| GET | `/api/sla/stats` | Staff JWT |  | Status `500` | [Source](../backend/routes/sla.js#L309) |

## api/sms

| Method | Path | Access | Contract | Handler details | Source |
| --- | --- | --- | --- | --- | --- |
| GET | `/api/sms/config` | Staff JWT |  | Status `500` | [Source](../backend/routes/sms.js#L615) |
| PUT | `/api/sms/config/{provider}` | Staff JWT |  | Body `apiKey`, `authToken`, `dltEntityId`, `isActive`, `senderId`, `settings`<br>Status `400`, `500` | [Source](../backend/routes/sms.js#L645) |
| POST | `/api/sms/drain` | Staff JWT |  | Status `500` | [Source](../backend/routes/sms.js#L753) |
| GET | `/api/sms/messages` | Staff JWT |  | Query `contactId`, `direction`, `limit`, `page`, `status`<br>Status `500` | [Source](../backend/routes/sms.js#L469) |
| POST | `/api/sms/send` | Staff JWT | Send an SMS | Body `body`, `contactId`, `sendContext`, `templateId`, `to`<br>Status `400`, `500`, `502` | [Source](../backend/routes/sms.js#L52) |
| POST | `/api/sms/send-bulk` | Staff JWT |  | Body `body`, `contactId`, `templateId`, `to`<br>Status `200`, `400`, `500` | [Source](../backend/routes/sms.js#L199) |
| GET | `/api/sms/stats` | Staff JWT |  | Query `from`, `to`<br>Status `400`, `500` | [Source](../backend/routes/sms.js#L372) |
| GET | `/api/sms/templates` | Staff JWT |  | Status `500` | [Source](../backend/routes/sms.js#L524) |
| POST | `/api/sms/templates` | Staff JWT |  | Body `body`, `category`, `dltTemplateId`, `name`<br>Status `201`, `400`, `500` | [Source](../backend/routes/sms.js#L538) |
| DELETE | `/api/sms/templates/{id}` | Staff JWT |  | Status `404`, `500` | [Source](../backend/routes/sms.js#L591) |
| PUT | `/api/sms/templates/{id}` | Staff JWT |  | Body `body`, `category`, `dltTemplateId`, `name`<br>Status `404`, `500` | [Source](../backend/routes/sms.js#L564) |
| POST | `/api/sms/webhook/{provider}` | Route-level |  | Body `Body`, `From`, `MessageSid`, `MessageStatus`, `SmsStatus`, `To`<br>Status `200`, `400` | [Source](../backend/routes/sms.js#L852) |

## api/social

| Method | Path | Access | Contract | Handler details | Source |
| --- | --- | --- | --- | --- | --- |
| GET | `/api/social/accounts` | Staff JWT | List connected social accounts | Status `500` | [Source](../backend/routes/social.js#L375) |
| DELETE | `/api/social/accounts/{platform}` | Staff JWT | Disconnect a social account | Status `400`, `500` | [Source](../backend/routes/social.js#L438) |
| POST | `/api/social/accounts/{platform}/connect` | Staff JWT | Connect a social account (OAuth callback handler) | Body `accessSecret`, `accessToken`<br>Status `400`, `500` | [Source](../backend/routes/social.js#L394) |
| GET | `/api/social/mentions` | Staff JWT | List inbound social mentions | Query `contactId`, `platform`, `sentiment`<br>Status `500` | [Source](../backend/routes/social.js#L285) |
| POST | `/api/social/mentions/{id}/link-contact` | Staff JWT | Link a mention to a contact | Body `contactId`<br>Status `400`, `404`, `500` | [Source](../backend/routes/social.js#L343) |
| POST | `/api/social/mentions/fetch/{platform}` | Staff JWT | Fetch fresh mentions from the connected platform | Body `keywords`<br>Status `400`, `500` | [Source](../backend/routes/social.js#L305) |
| GET | `/api/social/posts` | Staff JWT | List scheduled / published social posts | Query `fields`, `platform`, `status`<br>Status `500` | [Source](../backend/routes/social.js#L164) |
| POST | `/api/social/posts` | Staff JWT | Create a social post (draft or scheduled) | Body `content`, `mediaUrl`, `platform`, `scheduledFor`<br>Status `400`, `500` | [Source](../backend/routes/social.js#L197) |
| DELETE | `/api/social/posts/{id}` | Staff JWT | Delete a social post | Status `404`, `500` | [Source](../backend/routes/social.js#L264) |
| POST | `/api/social/posts/{id}/publish` | Staff JWT | Publish a draft / scheduled post now | Status `404`, `500` | [Source](../backend/routes/social.js#L229) |

## api/sso

| Method | Path | Access | Contract | Handler details | Source |
| --- | --- | --- | --- | --- | --- |
| GET | `/api/sso/config` | Staff JWT |  | Status `500` | [Source](../backend/routes/sso.js#L315) |
| PUT | `/api/sso/config/{provider}` | Staff JWT |  | Body `clientId`, `clientSecret`, `isActive`, `redirectUri`<br>Status `400`, `500` | [Source](../backend/routes/sso.js#L338) |
| GET | `/api/sso/google/callback` | Route-level |  | Query `code`, `error` | [Source](../backend/routes/sso.js#L177) |
| GET | `/api/sso/google/start` | Route-level |  | Status `500` | [Source](../backend/routes/sso.js#L156) |
| GET | `/api/sso/microsoft/callback` | Route-level |  | Query `code`, `error`, `error_description` | [Source](../backend/routes/sso.js#L235) |
| GET | `/api/sso/microsoft/start` | Route-level |  | Status `500` | [Source](../backend/routes/sso.js#L212) |

## api/staff

| Method | Path | Access | Contract | Handler details | Source |
| --- | --- | --- | --- | --- | --- |
| GET | `/api/staff` | Staff JWT | List staff (users with optional commission + revenue-goal joins) | Query `fields`<br>Status `500` | [Source](../backend/routes/staff.js#L376) |
| POST | `/api/staff` | Staff JWT | Create a staff user (ADMIN) | Query `import`<br>Body `dateOfJoining`, `defaultPipelineId`, `email`, `jobTitle`, `mobileNumber`, `monthlySalary`, `name`, `password`, `rbacRoleId`, `reportingToId`, `role`, `subBrandAccess`, `wellnessRole`, `workNumber`<br>Status `201`, `400`, `404`, `409`, `500` | [Source](../backend/routes/staff.js#L570) |
| DELETE | `/api/staff/{id}` | Staff JWT | Soft-delete a staff user (ADMIN) | Status `204`, `400`, `403`, `404`, `500` | [Source](../backend/routes/staff.js#L1431) |
| PATCH | `/api/staff/{id}` | Staff JWT |  | Body `active`<br>Status `400`, `404`, `500` | [Source](../backend/routes/staff.js#L1259) |
| PUT | `/api/staff/{id}` | Staff JWT | Update a staff user (ADMIN) | Body `commissionProfileId`, `dateOfJoining`, `defaultPipelineId`, `email`, `jobTitle`, `mobileNumber`, `monthlySalary`, `name`, `password`, `rbacRoleId`, `reportingToId`, `role`, `subBrandAccess`, `wellnessRole`, `workNumber`<br>Status `400`, `404`, `409`, `500` | [Source](../backend/routes/staff.js#L889) |
| POST | `/api/staff/{id}/resend-invite` | Staff JWT | Resend the welcome / invite email (ADMIN) | Status `400`, `404`, `500` | [Source](../backend/routes/staff.js#L1386) |
| POST | `/api/staff/{id}/reset-password` | Staff JWT | Trigger a password reset for a staff user (ADMIN) | Status `400`, `404`, `500` | [Source](../backend/routes/staff.js#L1326) |
| PUT | `/api/staff/{id}/role` | Staff JWT | Change a staff user's role (ADMIN) | Body `role`<br>Status `400`, `404`, `500` | [Source](../backend/routes/staff.js#L838) |
| GET | `/api/staff/commission-data` | Staff JWT | Tenant-wide commission payout data (ADMIN) | Query `employeeName`, `endDate`, `startDate`<br>Status `500` | [Source](../backend/routes/staff.js#L2357) |
| GET | `/api/staff/commission-data/{id}` | Staff JWT | Per-user commission payout detail (ADMIN) | Status `400`, `404`, `500` | [Source](../backend/routes/staff.js#L2429) |
| GET | `/api/staff/commission-data/summary/by-employee` | Staff JWT |  | Status `500` | [Source](../backend/routes/staff.js#L2450) |
| GET | `/api/staff/commission-profiles` | Staff JWT | List commission profiles (ADMIN) | Status `500` | [Source](../backend/routes/staff.js#L1583) |
| POST | `/api/staff/commission-profiles` | Staff JWT | Create a commission profile (ADMIN) | Body `appliesToCategory`, `appliesToProduct`, `basis`, `flatAmount`, `isActive`, `name`, `percentage`, `period`, `periodEnd`, `periodStart`<br>Status `201`, `400`, `409`, `500` | [Source](../backend/routes/staff.js#L1597) |
| DELETE | `/api/staff/commission-profiles/{id}` | Staff JWT |  | Status `204`, `400`, `404`, `500` | [Source](../backend/routes/staff.js#L1727) |
| PUT | `/api/staff/commission-profiles/{id}` | Staff JWT |  | Body `appliesToCategory`, `appliesToProduct`, `basis`, `flatAmount`, `isActive`, `name`, `percentage`, `period`, `periodEnd`, `periodStart`<br>Status `400`, `404`, `409`, `500` | [Source](../backend/routes/staff.js#L1645) |
| GET | `/api/staff/revenue-goals` | Staff JWT | List per-user revenue goals | Query `userId`<br>Status `403`, `500` | [Source](../backend/routes/staff.js#L2118) |
| POST | `/api/staff/revenue-goals` | Staff JWT | Create a revenue goal (ADMIN) | Body `notes`, `period`, `periodEnd`, `periodStart`, `scope`, `scopeFilter`, `targetAmount`, `targetUserId`, `userId`<br>Status `201`, `400`, `404`, `409`, `500` | [Source](../backend/routes/staff.js#L2172) |
| DELETE | `/api/staff/revenue-goals/{id}` | Staff JWT | Delete a revenue goal (ADMIN) | Status `204`, `400`, `404`, `500` | [Source](../backend/routes/staff.js#L2291) |
| PUT | `/api/staff/revenue-goals/{id}` | Staff JWT | Update a revenue goal (ADMIN) | Body `notes`, `period`, `periodEnd`, `periodStart`, `scope`, `scopeFilter`, `targetAmount`<br>Status `400`, `404`, `500` | [Source](../backend/routes/staff.js#L2239) |

## api/status

| Method | Path | Access | Contract | Handler details | Source |
| --- | --- | --- | --- | --- | --- |
| GET | `/api/status` | Route-level |  |  | [Source](../backend/routes/status.js#L100) |
| GET | `/api/status/feed.atom` | Route-level |  |  | [Source](../backend/routes/status.js#L264) |
| GET | `/api/status/feed.rss` | Route-level |  |  | [Source](../backend/routes/status.js#L221) |
| GET | `/api/status/history` | Route-level |  | Query `days` | [Source](../backend/routes/status.js#L147) |
| GET | `/api/status/incidents` | Route-level |  | Query `active`, `limit` | [Source](../backend/routes/status.js#L185) |
| POST | `/api/status/incidents` | Route-level |  | Body `componentIds`, `impact`, `message`, `status`, `title` | [Source](../backend/routes/status.js#L350) |
| PATCH | `/api/status/incidents/{id}` | Route-level |  | Body `componentIds`, `impact`, `status`, `title` | [Source](../backend/routes/status.js#L391) |
| POST | `/api/status/incidents/{id}/updates` | Route-level |  | Body `message`, `status` | [Source](../backend/routes/status.js#L428) |

## api/subscriptions

| Method | Path | Access | Contract | Handler details | Source |
| --- | --- | --- | --- | --- | --- |
| PATCH | `/api/subscriptions/{id}/cancel` | Staff JWT |  | Status `404`, `500` | [Source](../backend/routes/subscriptions.js#L478) |
| GET | `/api/subscriptions/{id}/invoice.pdf` | Staff JWT |  | Status `400`, `404`, `500` | [Source](../backend/routes/subscriptions.js#L569) |
| GET | `/api/subscriptions/access` | Route-level |  | Status `401`, `500` | [Source](../backend/routes/subscriptions.js#L50) |
| POST | `/api/subscriptions/create-order` | Route-level |  | Body `billingPeriod`, `currency`, `planId`<br>Status `400`, `404`, `500` | [Source](../backend/routes/subscriptions.js#L328) |
| GET | `/api/subscriptions/invoices` | Route-level |  | Status `500` | [Source](../backend/routes/subscriptions.js#L539) |
| GET | `/api/subscriptions/plans` | Route-level |  | Status `500` | [Source](../backend/routes/subscriptions.js#L192) |
| POST | `/api/subscriptions/plans` | Staff JWT |  | Body `accentColor`, `billingIntervalDays`, `cta`, `currency`, `description`, `displayOrder`, `features`, `featuresLabel`, `isActive`, `name`, `planKey`, `popular`, `price`, `pricing`<br>Status `201`, `400`, `403`, `409`, `500` | [Source](../backend/routes/subscriptions.js#L221) |
| DELETE | `/api/subscriptions/plans/{id}` | Staff JWT |  | Status `400`, `403`, `404`, `500` | [Source](../backend/routes/subscriptions.js#L304) |
| PUT | `/api/subscriptions/plans/{id}` | Staff JWT |  | Body `accentColor`, `billingIntervalDays`, `cta`, `currency`, `description`, `displayOrder`, `features`, `featuresLabel`, `isActive`, `name`, `planKey`, `popular`, `price`, `pricing`<br>Status `400`, `403`, `404`, `409`, `500` | [Source](../backend/routes/subscriptions.js#L262) |
| GET | `/api/subscriptions/plans/admin` | Staff JWT |  | Status `403`, `500` | [Source](../backend/routes/subscriptions.js#L207) |
| GET | `/api/subscriptions/status` | Route-level |  | Status `401`, `404`, `500` | [Source](../backend/routes/subscriptions.js#L67) |
| POST | `/api/subscriptions/verify-payment` | Route-level |  | Body `billingPeriod`, `currency`, `planId`, `razorpayOrderId`, `razorpayPaymentId`, `razorpaySignature`<br>Status `400`, `404`, `500` | [Source](../backend/routes/subscriptions.js#L404) |

## api/super-admin/ai-management

| Method | Path | Access | Contract | Handler details | Source |
| --- | --- | --- | --- | --- | --- |
| GET | `/api/super-admin/ai-management/api-keys` | Route-level |  | Status `500` | [Source](../backend/routes/super_admin_ai_provider_management.js#L183) |
| POST | `/api/super-admin/ai-management/api-keys` | Route-level |  | Status `201` | [Source](../backend/routes/super_admin_ai_provider_management.js#L193) |
| DELETE | `/api/super-admin/ai-management/api-keys/{keyId}` | Route-level |  | Status `400` | [Source](../backend/routes/super_admin_ai_provider_management.js#L217) |
| PUT | `/api/super-admin/ai-management/api-keys/{keyId}` | Route-level |  | Status `400` | [Source](../backend/routes/super_admin_ai_provider_management.js#L204) |
| GET | `/api/super-admin/ai-management/plans` | Route-level |  | Status `500` | [Source](../backend/routes/super_admin_ai_provider_management.js#L18) |
| POST | `/api/super-admin/ai-management/plans` | Route-level |  | Status `201` | [Source](../backend/routes/super_admin_ai_provider_management.js#L28) |
| DELETE | `/api/super-admin/ai-management/plans/{planId}` | Route-level |  | Status `400` | [Source](../backend/routes/super_admin_ai_provider_management.js#L71) |
| PUT | `/api/super-admin/ai-management/plans/{planId}` | Route-level |  | Status `400` | [Source](../backend/routes/super_admin_ai_provider_management.js#L58) |
| GET | `/api/super-admin/ai-management/plans/{planId}/subscribers` | Route-level |  | Query `from`, `to`<br>Status `400` | [Source](../backend/routes/super_admin_ai_provider_management.js#L39) |
| GET | `/api/super-admin/ai-management/tenants` | Route-level |  | Query `from`, `requestStatus`, `search`, `to`<br>Status `500` | [Source](../backend/routes/super_admin_ai_provider_management.js#L86) |
| GET | `/api/super-admin/ai-management/tenants/{tenantId}` | Route-level |  | Query `from`, `to`<br>Status `400` | [Source](../backend/routes/super_admin_ai_provider_management.js#L101) |
| POST | `/api/super-admin/ai-management/tenants/{tenantId}/credits/adjust` | Route-level |  | Status `400` | [Source](../backend/routes/super_admin_ai_provider_management.js#L124) |
| POST | `/api/super-admin/ai-management/tenants/{tenantId}/resume` | Route-level |  | Status `400` | [Source](../backend/routes/super_admin_ai_provider_management.js#L163) |
| POST | `/api/super-admin/ai-management/tenants/{tenantId}/suspend` | Route-level |  | Status `400` | [Source](../backend/routes/super_admin_ai_provider_management.js#L146) |

## api/super-admin/api-analytics

| Method | Path | Access | Contract | Handler details | Source |
| --- | --- | --- | --- | --- | --- |
| GET | `/api/super-admin/api-analytics/calls` | Route-level |  | Query `from`, `model`, `page`, `pageSize`, `planId`, `provider`, `search`, `status`, `to`<br>Status `400`, `500` | [Source](../backend/routes/super_admin_api_analytics.js#L341) |
| GET | `/api/super-admin/api-analytics/filters` | Route-level |  | Query `provider`<br>Status `500` | [Source](../backend/routes/super_admin_api_analytics.js#L308) |
| GET | `/api/super-admin/api-analytics/overview` | Route-level |  | Query `days`, `from`, `model`, `planId`, `provider`, `to`<br>Status `400`, `500` | [Source](../backend/routes/super_admin_api_analytics.js#L72) |
| GET | `/api/super-admin/api-analytics/settings/log-retention` | Route-level |  | Status `500` | [Source](../backend/routes/super_admin_api_analytics.js#L460) |
| PUT | `/api/super-admin/api-analytics/settings/log-retention` | Route-level |  | Body `retainDays`<br>Status `400`, `500` | [Source](../backend/routes/super_admin_api_analytics.js#L471) |

## api/super-admin/auth

| Method | Path | Access | Contract | Handler details | Source |
| --- | --- | --- | --- | --- | --- |
| POST | `/api/super-admin/auth/login` | Route-level |  | Body `password`, `username`<br>Status `400`, `401`, `503` | [Source](../backend/routes/super_admin_auth.js#L46) |
| POST | `/api/super-admin/auth/logout` | Route-level |  |  | [Source](../backend/routes/super_admin_auth.js#L117) |
| GET | `/api/super-admin/auth/me` | Route-level |  |  | [Source](../backend/routes/super_admin_auth.js#L110) |

## api/super-admin/cron

| Method | Path | Access | Contract | Handler details | Source |
| --- | --- | --- | --- | --- | --- |
| GET | `/api/super-admin/cron/cron-handlers` | Route-level |  | Status `500` | [Source](../backend/routes/super_admin_cron.js#L57) |
| GET | `/api/super-admin/cron/crons` | Route-level |  | Status `500` | [Source](../backend/routes/super_admin_cron.js#L28) |
| POST | `/api/super-admin/cron/crons` | Route-level |  | Body `description`, `enabled`, `handlerKey`, `metadataJson`, `name`, `schedule`<br>Status `201`, `400`, `409`, `500` | [Source](../backend/routes/super_admin_cron.js#L80) |
| DELETE | `/api/super-admin/cron/crons/{name}` | Route-level |  | Status `403`, `404`, `500` | [Source](../backend/routes/super_admin_cron.js#L201) |
| GET | `/api/super-admin/cron/crons/{name}` | Route-level |  | Status `404`, `500` | [Source](../backend/routes/super_admin_cron.js#L66) |
| PUT | `/api/super-admin/cron/crons/{name}` | Route-level |  | Body `description`, `handlerKey`, `metadataJson`<br>Status `400`, `403`, `404`, `500` | [Source](../backend/routes/super_admin_cron.js#L145) |
| POST | `/api/super-admin/cron/crons/{name}/disable` | Route-level |  |  | [Source](../backend/routes/super_admin_cron.js#L225) |
| POST | `/api/super-admin/cron/crons/{name}/enable` | Route-level |  |  | [Source](../backend/routes/super_admin_cron.js#L221) |
| POST | `/api/super-admin/cron/crons/{name}/run-now` | Route-level |  | Status `409`, `500` | [Source](../backend/routes/super_admin_cron.js#L272) |
| PUT | `/api/super-admin/cron/crons/{name}/schedule` | Route-level |  | Body `schedule`<br>Status `400`, `404`, `500` | [Source](../backend/routes/super_admin_cron.js#L247) |
| GET | `/api/super-admin/cron/logs` | Route-level |  | Query `cronName`, `from`, `page`, `pageSize`, `search`, `status`, `to`<br>Status `400`, `500` | [Source](../backend/routes/super_admin_cron.js#L290) |
| DELETE | `/api/super-admin/cron/logs/{id}` | Route-level |  | Status `400`, `404`, `500` | [Source](../backend/routes/super_admin_cron.js#L358) |
| GET | `/api/super-admin/cron/logs/{id}` | Route-level |  | Status `400`, `404`, `500` | [Source](../backend/routes/super_admin_cron.js#L345) |
| POST | `/api/super-admin/cron/logs/clear` | Route-level |  | Body `cronName`<br>Status `500` | [Source](../backend/routes/super_admin_cron.js#L373) |
| GET | `/api/super-admin/cron/settings/log-retention` | Route-level |  | Status `500` | [Source](../backend/routes/super_admin_cron.js#L387) |
| PUT | `/api/super-admin/cron/settings/log-retention` | Route-level |  | Body `retainDays`<br>Status `400`, `500` | [Source](../backend/routes/super_admin_cron.js#L398) |

## api/super-admin/cron-analytics

| Method | Path | Access | Contract | Handler details | Source |
| --- | --- | --- | --- | --- | --- |
| GET | `/api/super-admin/cron-analytics/overview` | Route-level |  | Query `days`<br>Status `500` | [Source](../backend/routes/super_admin_cron_analytics.js#L24) |

## api/super-admin/tenant-management

| Method | Path | Access | Contract | Handler details | Source |
| --- | --- | --- | --- | --- | --- |
| GET | `/api/super-admin/tenant-management/generic-chat-knowledge` | Route-level |  | Status `500` | [Source](../backend/routes/super_admin_tenant_management.js#L500) |
| POST | `/api/super-admin/tenant-management/generic-chat-knowledge` | Route-level |  | Body `content`<br>Status `400`, `500`<br>Upload `file` | [Source](../backend/routes/super_admin_tenant_management.js#L509) |
| GET | `/api/super-admin/tenant-management/generic-chat-settings` | Route-level |  | Status `500` | [Source](../backend/routes/super_admin_tenant_management.js#L531) |
| POST | `/api/super-admin/tenant-management/generic-chat-settings` | Route-level |  | Body `aiUnavailableFallback`, `businessFallback`, `generalResponsesEnabled`, `unrelatedFallback`<br>Status `500` | [Source](../backend/routes/super_admin_tenant_management.js#L542) |
| GET | `/api/super-admin/tenant-management/landing-form` | Route-level |  | Status `500` | [Source](../backend/routes/super_admin_tenant_management.js#L445) |
| PUT | `/api/super-admin/tenant-management/landing-form` | Route-level |  | Body `emails`, `siteTenantId`, `webFormId`<br>Status `400`, `500` | [Source](../backend/routes/super_admin_tenant_management.js#L460) |
| PUT | `/api/super-admin/tenant-management/landing-form/emails` | Route-level |  | Body `emails`<br>Status `400`, `500` | [Source](../backend/routes/super_admin_tenant_management.js#L475) |
| GET | `/api/super-admin/tenant-management/organization-audit-log` | Route-level |  | Query `limit`, `offset`, `q`, `status`<br>Status `500` | [Source](../backend/routes/super_admin_tenant_management.js#L394) |
| POST | `/api/super-admin/tenant-management/organizations` | Route-level |  | Body `email`, `name`, `organizationName`, `password`, `themePreference`, `vertical`<br>Status `201`, `400`, `409`, `500` | [Source](../backend/routes/super_admin_tenant_management.js#L165) |
| POST | `/api/super-admin/tenant-management/organizations/{tenantId}/hard-delete` | Route-level |  | Body `confirmationName`, `reason`<br>Status `400`, `404`, `409`, `500` | [Source](../backend/routes/super_admin_tenant_management.js#L295) |
| GET | `/api/super-admin/tenant-management/organizations/search` | Route-level |  | Query `limit`, `offset`, `q`<br>Status `500` | [Source](../backend/routes/super_admin_tenant_management.js#L244) |
| GET | `/api/super-admin/tenant-management/plans` | Route-level |  | Status `500` | [Source](../backend/routes/super_admin_tenant_management.js#L709) |
| GET | `/api/super-admin/tenant-management/revenue/summary` | Route-level |  | Query `from`, `to`<br>Status `500` | [Source](../backend/routes/super_admin_tenant_management.js#L773) |
| GET | `/api/super-admin/tenant-management/role-limits` | Route-level |  | Query `search`<br>Status `500` | [Source](../backend/routes/super_admin_tenant_management.js#L563) |
| GET | `/api/super-admin/tenant-management/tenants` | Route-level |  | Query `from`, `search`, `to`<br>Status `500` | [Source](../backend/routes/super_admin_tenant_management.js#L428) |
| GET | `/api/super-admin/tenant-management/tenants/{tenantId}` | Route-level |  | Status `400` | [Source](../backend/routes/super_admin_tenant_management.js#L689) |
| GET | `/api/super-admin/tenant-management/tenants/{tenantId}/page-visibility` | Route-level |  | Status `400`, `404`, `500` | [Source](../backend/routes/super_admin_tenant_management.js#L605) |
| PUT | `/api/super-admin/tenant-management/tenants/{tenantId}/page-visibility` | Route-level |  | Body `hiddenPaths`<br>Status `400`, `404`, `500` | [Source](../backend/routes/super_admin_tenant_management.js#L629) |
| PUT | `/api/super-admin/tenant-management/tenants/{tenantId}/role-limit` | Route-level |  | Body `maxCustomRoles`<br>Status `400` | [Source](../backend/routes/super_admin_tenant_management.js#L573) |
| POST | `/api/super-admin/tenant-management/tenants/{tenantId}/subscription/cancel` | Route-level |  | Status `400` | [Source](../backend/routes/super_admin_tenant_management.js#L751) |
| POST | `/api/super-admin/tenant-management/tenants/{tenantId}/subscription/grant` | Route-level |  | Status `201`, `400` | [Source](../backend/routes/super_admin_tenant_management.js#L724) |

## api/support

| Method | Path | Access | Contract | Handler details | Source |
| --- | --- | --- | --- | --- | --- |
| GET | `/api/support` | Staff JWT | List support tickets (lightweight surface) | Query `assigneeId`, `priority`, `status`<br>Status `500` | [Source](../backend/routes/support.js#L7) |
| POST | `/api/support` | Staff JWT | Create a support ticket | Body `assigneeId`, `description`, `priority`, `subject`<br>Status `201`, `500` | [Source](../backend/routes/support.js#L53) |
| DELETE | `/api/support/{id}` | Staff JWT | Delete a ticket | Status `404`, `500` | [Source](../backend/routes/support.js#L167) |
| GET | `/api/support/{id}` | Staff JWT | Read one ticket | Status `404`, `500` | [Source](../backend/routes/support.js#L40) |
| PUT | `/api/support/{id}` | Staff JWT | Update a ticket | Body `status`<br>Status `404`, `500` | [Source](../backend/routes/support.js#L92) |
| PUT | `/api/support/{id}/assign` | Staff JWT | Assign a ticket to a user | Body `assigneeId`<br>Status `404`, `500` | [Source](../backend/routes/support.js#L152) |
| GET | `/api/support/stats` | Staff JWT | Support-ticket KPIs | Status `500` | [Source](../backend/routes/support.js#L24) |

## api/support-chat

| Method | Path | Access | Contract | Handler details | Source |
| --- | --- | --- | --- | --- | --- |
| GET | `/api/support-chat/analytics` | Staff JWT |  | Status `500` | [Source](../backend/routes/support_chat.js#L99) |
| POST | `/api/support-chat/message` | Staff JWT |  | Status `400`, `502`, `503` | [Source](../backend/routes/support_chat.js#L58) |

## api/surveys

| Method | Path | Access | Contract | Handler details | Source |
| --- | --- | --- | --- | --- | --- |
| GET | `/api/surveys` | Staff JWT | List surveys / NPS | Query `fields`, `isActive`, `type`<br>Status `500` | [Source](../backend/routes/surveys.js#L510) |
| POST | `/api/surveys` | Staff JWT |  | Body `name`, `question`, `relatedEntityId`, `title`, `type`<br>Status `201`, `400`, `403`, `500` | [Source](../backend/routes/surveys.js#L649) |
| DELETE | `/api/surveys/{id}` | Staff JWT |  | Status `404`, `500` | [Source](../backend/routes/surveys.js#L1126) |
| GET | `/api/surveys/{id}` | Staff JWT |  | Status `400`, `404`, `500` | [Source](../backend/routes/surveys.js#L615) |
| PUT | `/api/surveys/{id}` | Staff JWT |  | Body `isActive`, `name`, `question`, `relatedEntityId`, `title`, `type`<br>Status `403`, `404`, `500` | [Source](../backend/routes/surveys.js#L694) |
| GET | `/api/surveys/{id}/aggregate` | Staff JWT |  | Status `400`, `404`, `500` | [Source](../backend/routes/surveys.js#L1321) |
| GET | `/api/surveys/{id}/answers` | Staff JWT |  | Status `400`, `404`, `500` | [Source](../backend/routes/surveys.js#L784) |
| GET | `/api/surveys/{id}/export.csv` | Staff JWT |  | Status `400`, `404`, `500` | [Source](../backend/routes/surveys.js#L1376) |
| GET | `/api/surveys/{id}/questions` | Staff JWT |  | Status `400`, `404`, `500` | [Source](../backend/routes/surveys.js#L746) |
| POST | `/api/surveys/{id}/questions` | Staff JWT |  | Body `fieldType`, `isActive`, `isRequired`, `maxRating`, `minRating`, `options`, `order`, `question`<br>Status `201`, `400`, `404`, `500` | [Source](../backend/routes/surveys.js#L904) |
| GET | `/api/surveys/{id}/responses` | Staff JWT |  | Status `404`, `500` | [Source](../backend/routes/surveys.js#L1283) |
| POST | `/api/surveys/{id}/send` | Staff JWT |  | Body `contactIds`, `patientIds`<br>Status `400`, `404`, `500` | [Source](../backend/routes/surveys.js#L1157) |
| GET | `/api/surveys/{id}/stats` | Staff JWT |  | Status `404`, `500` | [Source](../backend/routes/surveys.js#L1428) |
| POST | `/api/surveys/{id}/submit` | Staff JWT |  | Body `answers`<br>Status `201`, `400`, `404`, `410`, `500` | [Source](../backend/routes/surveys.js#L1041) |
| GET | `/api/surveys/public/{id}` | Route-level |  | Status `404`, `410`, `500` | [Source](../backend/routes/surveys.js#L419) |
| POST | `/api/surveys/public/{id}/respond` | Route-level |  | Query `p`<br>Body `comment`, `p`, `score`<br>Status `400`, `404`, `410`, `500` | [Source](../backend/routes/surveys.js#L451) |
| DELETE | `/api/surveys/questions/{qid}` | Staff JWT |  | Status `204`, `400`, `404`, `500` | [Source](../backend/routes/surveys.js#L1013) |
| PUT | `/api/surveys/questions/{qid}` | Staff JWT |  | Body `fieldType`, `isActive`, `isRequired`, `maxRating`, `minRating`, `options`, `order`, `question`<br>Status `400`, `404`, `500` | [Source](../backend/routes/surveys.js#L955) |
| GET | `/api/surveys/respond/{token}` | Route-level |  | Status `404`, `410`, `500` | [Source](../backend/routes/surveys.js#L227) |
| POST | `/api/surveys/respond/{token}` | Route-level |  | Body `comment`, `score`<br>Status `400`, `404`, `410`, `500` | [Source](../backend/routes/surveys.js#L264) |
| POST | `/api/surveys/respond/{token}/submit` | Route-level |  | Body `answers`<br>Status `201`, `400`, `404`, `410`, `500` | [Source](../backend/routes/surveys.js#L308) |

## api/table-column-prefs

| Method | Path | Access | Contract | Handler details | Source |
| --- | --- | --- | --- | --- | --- |
| GET | `/api/table-column-prefs/{tableKey}` | Staff JWT |  | Status `400`, `500` | [Source](../backend/routes/table_column_preferences.js#L259) |
| PUT | `/api/table-column-prefs/{tableKey}` | Staff JWT |  | Body `visible`<br>Status `400`, `500` | [Source](../backend/routes/table_column_preferences.js#L299) |

## api/tasks

| Method | Path | Access | Contract | Handler details | Source |
| --- | --- | --- | --- | --- | --- |
| GET | `/api/tasks` | Staff JWT | List the caller's tasks | Query `contactId`, `count`, `fields`, `includeDeleted`, `limit`, `mine`, `offset`, `overdue`, `page`, `priority`, `section`, `status`<br>Status `500` | [Source](../backend/routes/tasks.js#L539) |
| POST | `/api/tasks` | Staff JWT | Create a task | Body `completedAt`, `contactId`, `dueDate`, `notes`, `outcome`, `priority`, `sourceDiagnosticId`, `status`, `targetUserId`, `title`, `type`<br>Status `201`, `400`, `500` | [Source](../backend/routes/tasks.js#L731) |
| DELETE | `/api/tasks/{id}` | Staff JWT | Soft-delete a task (ADMIN) | Status `400`, `404`, `500` | [Source](../backend/routes/tasks.js#L1042) |
| PUT | `/api/tasks/{id}` | Staff JWT | Update a task | Body `dueDate`, `notes`, `outcome`, `priority`, `status`, `targetUserId`, `title`, `type`<br>Status `400`, `403`, `404`, `500` | [Source](../backend/routes/tasks.js#L864) |
| PUT | `/api/tasks/{id}/complete` | Staff JWT | Mark a task complete | Body `notes`, `outcome`<br>Status `400`, `403`, `404`, `500` | [Source](../backend/routes/tasks.js#L965) |
| POST | `/api/tasks/{id}/restore` | Staff JWT | Restore a soft-deleted task (ADMIN) | Status `400`, `404`, `500` | [Source](../backend/routes/tasks.js#L1068) |
| GET | `/api/tasks/assignment-readiness` | Staff JWT |  | Status `500` | [Source](../backend/routes/tasks.js#L672) |
| POST | `/api/tasks/extension-summary` | Staff JWT |  | Status `400`, `500` | [Source](../backend/routes/tasks.js#L699) |

## api/telephony

| Method | Path | Access | Contract | Handler details | Source |
| --- | --- | --- | --- | --- | --- |
| POST | `/api/telephony/click-to-call` | Staff JWT | Initiate a click-to-call session | Body `contactId`, `to`<br>Status `400`, `500`, `502` | [Source](../backend/routes/telephony.js#L19) |
| GET | `/api/telephony/config` | Staff JWT |  | Status `500` | [Source](../backend/routes/telephony.js#L212) |
| PUT | `/api/telephony/config/{provider}` | Staff JWT |  | Body `agentNumber`, `isActive`, `settings`, `virtualNumber`<br>Status `400`, `500` | [Source](../backend/routes/telephony.js#L231) |
| GET | `/api/telephony/recordings/{callLogId}` | Staff JWT |  | Status `404`, `500` | [Source](../backend/routes/telephony.js#L297) |
| POST | `/api/telephony/webhook/knowlarity` | Route-level |  | Status `500` | [Source](../backend/routes/telephony.js#L144) |
| POST | `/api/telephony/webhook/myoperator` | Route-level |  | Status `500` | [Source](../backend/routes/telephony.js#L74) |

## api/tenant

| Method | Path | Access | Contract | Handler details | Source |
| --- | --- | --- | --- | --- | --- |
| GET | `/api/tenant/sub-brand-themes` | Staff JWT | [TRAVEL] List sub-brand theme overrides | Status `404`, `500` | [Source](../backend/routes/sub_brand_themes.js#L125) |
| PUT | `/api/tenant/sub-brand-themes` | Staff JWT |  | Status `404`, `500` | [Source](../backend/routes/sub_brand_themes.js#L151) |

## api/tenant-settings

| Method | Path | Access | Contract | Handler details | Source |
| --- | --- | --- | --- | --- | --- |
| GET | `/api/tenant-settings` | Staff JWT | Get the caller's tenant settings (theme, features, defaults) | Status `500` | [Source](../backend/routes/tenant_settings.js#L278) |
| DELETE | `/api/tenant-settings/{key}` | Staff JWT |  | Status `204`, `404`, `500` | [Source](../backend/routes/tenant_settings.js#L587) |
| GET | `/api/tenant-settings/{key}` | Staff JWT |  | Status `500` | [Source](../backend/routes/tenant_settings.js#L415) |
| PUT | `/api/tenant-settings/{key}` | Staff JWT |  | Status `400`, `404`, `409`, `500` | [Source](../backend/routes/tenant_settings.js#L476) |
| PUT | `/api/tenant-settings/callified` | Staff JWT |  | Body `settings`<br>Status `400`, `404`, `500` | [Source](../backend/routes/tenant_settings.js#L308) |

## api/tenants

| Method | Path | Access | Contract | Handler details | Source |
| --- | --- | --- | --- | --- | --- |
| GET | `/api/tenants/current` | Staff JWT |  | Status `404`, `500` | [Source](../backend/routes/tenants.js#L10) |
| PUT | `/api/tenants/current` | Staff JWT |  | Body `defaultCurrency`, `emailRetention`, `isActive`, `name`, `ownerEmail`, `plan`, `timezone`<br>Status `400`, `500` | [Source](../backend/routes/tenants.js#L23) |
| GET | `/api/tenants/users` | Staff JWT |  | Status `500` | [Source](../backend/routes/tenants.js#L90) |
| POST | `/api/tenants/users` | Staff JWT |  | Body `email`, `name`, `password`, `role`<br>Status `201`, `400`, `500` | [Source](../backend/routes/tenants.js#L104) |

## api/territories

| Method | Path | Access | Contract | Handler details | Source |
| --- | --- | --- | --- | --- | --- |
| GET | `/api/territories` | Staff JWT | List territories (geo / account assignment) | Query `fields`<br>Status `500` | [Source](../backend/routes/territories.js#L90) |
| POST | `/api/territories` | Staff JWT |  | Body `assignedUserIds`, `country`, `managerId`, `name`, `regions`<br>Status `201`, `400` | [Source](../backend/routes/territories.js#L181) |
| DELETE | `/api/territories/{id}` | Staff JWT |  | Status `400`, `404`, `500` | [Source](../backend/routes/territories.js#L270) |
| PUT | `/api/territories/{id}` | Staff JWT |  | Body `assignedUserIds`, `country`, `managerId`, `name`, `regions`<br>Status `400`, `404`, `409` | [Source](../backend/routes/territories.js#L209) |
| POST | `/api/territories/{id}/assign-contact` | Staff JWT |  | Body `contactId`<br>Status `400`, `404`, `500` | [Source](../backend/routes/territories.js#L293) |
| GET | `/api/territories/{id}/contacts` | Staff JWT |  | Status `400`, `404`, `500` | [Source](../backend/routes/territories.js#L321) |

## api/tickets

| Method | Path | Access | Contract | Handler details | Source |
| --- | --- | --- | --- | --- | --- |
| GET | `/api/tickets` | Staff JWT | List support tickets | Query `fields`, `limit`, `page`<br>Status `500` | [Source](../backend/routes/tickets.js#L35) |
| POST | `/api/tickets` | Staff JWT | Open a ticket | Body `assigneeId`, `description`, `priority`, `subject`<br>Status `201`, `400`, `500` | [Source](../backend/routes/tickets.js#L336) |
| DELETE | `/api/tickets/{id}` | Staff JWT |  | Status `204`, `404`, `500` | [Source](../backend/routes/tickets.js#L533) |
| GET | `/api/tickets/{id}` | Staff JWT | Get a ticket | Status `404`, `500` | [Source](../backend/routes/tickets.js#L279) |
| PUT | `/api/tickets/{id}` | Staff JWT | Update a ticket | Body `assigneeId`, `priority`, `resolutionEmailTemplate`, `resolutionNotes`, `status`<br>Status `400`, `404`, `422`, `500`, `502` | [Source](../backend/routes/tickets.js#L391) |
| GET | `/api/tickets/stats` | Staff JWT |  | Query `from`, `to`<br>Status `400`, `500` | [Source](../backend/routes/tickets.js#L166) |

## api/tours

| Method | Path | Access | Contract | Handler details | Source |
| --- | --- | --- | --- | --- | --- |
| GET | `/api/tours/organization-preferences` | Staff JWT |  | Status `404`, `500` | [Source](../backend/routes/tour_progress.js#L229) |
| PUT | `/api/tours/organization-preferences` | Staff JWT |  | Body `organizationEnabled`<br>Status `400`, `404`, `500` | [Source](../backend/routes/tour_progress.js#L239) |
| PUT | `/api/tours/preferences` | Staff JWT |  | Status `400`, `404`, `500` | [Source](../backend/routes/tour_progress.js#L180) |
| DELETE | `/api/tours/progress` | Staff JWT |  | Status `404`, `500` | [Source](../backend/routes/tour_progress.js#L215) |
| PUT | `/api/tours/progress/{tourKey}` | Staff JWT |  | Status `400`, `404`, `500` | [Source](../backend/routes/tour_progress.js#L198) |
| GET | `/api/tours/state` | Staff JWT |  | Status `404`, `500` | [Source](../backend/routes/tour_progress.js#L148) |
| PUT | `/api/tours/state` | Staff JWT |  | Body `preferences`, `progress`, `progressResetAt`<br>Status `400`, `404`, `500` | [Source](../backend/routes/tour_progress.js#L158) |

## api/travel-curriculum

| Method | Path | Access | Contract | Handler details | Source |
| --- | --- | --- | --- | --- | --- |
| GET | `/api/travel-curriculum` | Staff JWT | List TMC curriculum mappings | Query `academicYear`, `curriculum`, `grade`, `isActive`, `limit`, `offset`, `subject`<br>Status `500` | [Source](../backend/routes/travel_curriculum.js#L279) |
| POST | `/api/travel-curriculum` | Staff JWT | Create a curriculum mapping (ADMIN) | Body `academicYear`, `brochurePdfUrl`, `confidenceScore`, `curriculum`, `destinationId`, `destinationLabel`, `fitRationale`, `fitScore`, `grade`, `isActive`, `learningOutcome`, `learningOutcomeCode`, `subject`<br>Status `201`, `400`, `409`, `500` | [Source](../backend/routes/travel_curriculum.js#L1859) |
| DELETE | `/api/travel-curriculum/{id}` | Staff JWT | Soft-delete a curriculum mapping (sets isActive=false) | Status `400`, `404`, `500` | [Source](../backend/routes/travel_curriculum.js#L2058) |
| GET | `/api/travel-curriculum/{id}` | Staff JWT | Read one curriculum mapping | Status `400`, `404`, `500` | [Source](../backend/routes/travel_curriculum.js#L1833) |
| PUT | `/api/travel-curriculum/{id}` | Staff JWT | Update a curriculum mapping (ADMIN) | Body `academicYear`, `brochurePdfUrl`, `confidenceScore`, `curriculum`, `destinationId`, `destinationLabel`, `fitRationale`, `fitScore`, `grade`, `isActive`, `learningOutcome`, `learningOutcomeCode`, `subject`<br>Status `400`, `404`, `409`, `500` | [Source](../backend/routes/travel_curriculum.js#L1938) |
| POST | `/api/travel-curriculum/brochure/upload` | Staff JWT |  | Status `201`, `400`, `500`<br>Upload `file` | [Source](../backend/routes/travel_curriculum.js#L1462) |
| GET | `/api/travel-curriculum/by-month` | Staff JWT | Per-month mapping rollup | Query `from`, `limit`, `offset`, `orderBy`, `to`<br>Status `400`, `500` | [Source](../backend/routes/travel_curriculum.js#L540) |
| GET | `/api/travel-curriculum/by-quarter` | Staff JWT | Per-quarter mapping rollup | Query `from`, `limit`, `offset`, `orderBy`, `to`<br>Status `400`, `500` | [Source](../backend/routes/travel_curriculum.js#L705) |
| GET | `/api/travel-curriculum/coverage` | Staff JWT | Per-(curriculum, grade) coverage map | Status `500` | [Source](../backend/routes/travel_curriculum.js#L1080) |
| GET | `/api/travel-curriculum/documents` | Staff JWT |  | Query `subBrand`<br>Status `500` | [Source](../backend/routes/travel_curriculum.js#L1716) |
| POST | `/api/travel-curriculum/documents` | Staff JWT |  | Body `board`, `gradeBand`, `notes`, `subBrand`, `subjects`, `title`<br>Status `201`, `400`, `500`<br>Upload `file` | [Source](../backend/routes/travel_curriculum.js#L1580) |
| DELETE | `/api/travel-curriculum/documents/{documentId}` | Staff JWT |  | Status `204`, `404`, `500` | [Source](../backend/routes/travel_curriculum.js#L1808) |
| GET | `/api/travel-curriculum/documents/{documentId}` | Staff JWT |  | Status `404`, `500` | [Source](../backend/routes/travel_curriculum.js#L1738) |
| POST | `/api/travel-curriculum/documents/{documentId}/reindex` | Staff JWT |  | Status `404`, `500`, `503` | [Source](../backend/routes/travel_curriculum.js#L1763) |
| GET | `/api/travel-curriculum/export.csv` | Staff JWT | Export curriculum mappings as CSV | Query `academicYear`, `curriculum`, `grade`, `subject`<br>Status `500` | [Source](../backend/routes/travel_curriculum.js#L994) |
| POST | `/api/travel-curriculum/import.csv` | Staff JWT | Import curriculum mappings from CSV (multipart) | Status `400`, `500`<br>Upload `file` | [Source](../backend/routes/travel_curriculum.js#L855) |
| GET | `/api/travel-curriculum/proposals` | Staff JWT |  | Status `500` | [Source](../backend/routes/travel_curriculum.js#L1197) |
| POST | `/api/travel-curriculum/proposals/{id}/approve` | Staff JWT |  | Body `reviewNotes`<br>Status `400`, `404`, `500` | [Source](../backend/routes/travel_curriculum.js#L1392) |
| POST | `/api/travel-curriculum/proposals/{id}/reject` | Staff JWT |  | Body `reviewNotes`<br>Status `400`, `404`, `500` | [Source](../backend/routes/travel_curriculum.js#L1428) |
| POST | `/api/travel-curriculum/proposals/bulk-approve` | Staff JWT |  | Body `ids`, `minConfidence`<br>Status `400`, `500` | [Source](../backend/routes/travel_curriculum.js#L1344) |
| POST | `/api/travel-curriculum/proposals/generate` | Staff JWT |  | Body `academicYear`, `curriculum`, `grade`, `learningOutcome`, `learningOutcomeCode`, `subject`<br>Status `201`, `400`, `500` | [Source](../backend/routes/travel_curriculum.js#L1221) |
| GET | `/api/travel-curriculum/stats` | Staff JWT | Curriculum-mapping rollup | Query `from`, `to`<br>Status `400`, `500` | [Source](../backend/routes/travel_curriculum.js#L376) |

## api/travel-personalised-destinations

| Method | Path | Access | Contract | Handler details | Source |
| --- | --- | --- | --- | --- | --- |
| GET | `/api/travel-personalised-destinations/by-month` | Staff JWT | Per-month recommendation rollup | Query `from`, `limit`, `offset`, `orderBy`, `to`<br>Status `400`, `500` | [Source](../backend/routes/travel_personalised_destinations.js#L446) |
| POST | `/api/travel-personalised-destinations/recommend` | Staff JWT | Recommend personalised destinations (Travel Stall LLM) | Status `200`, `429`, `502` | [Source](../backend/routes/travel_personalised_destinations.js#L180) |
| GET | `/api/travel-personalised-destinations/stats` | Staff JWT | Personalised destination recommender KPIs | Query `from`, `to`<br>Status `400`, `500` | [Source](../backend/routes/travel_personalised_destinations.js#L293) |

## api/travel-school-terms

| Method | Path | Access | Contract | Handler details | Source |
| --- | --- | --- | --- | --- | --- |
| GET | `/api/travel-school-terms` | Staff JWT | List school-term calendar rows | Query `board`, `isActive`, `kind`, `limit`, `offset`, `schoolName`<br>Status `500` | [Source](../backend/routes/travel_school_terms.js#L165) |
| POST | `/api/travel-school-terms` | Staff JWT | Create a school-term row | Body `board`, `endDate`, `kind`, `label`, `schoolName`, `source`, `startDate`<br>Status `201`, `400`, `500` | [Source](../backend/routes/travel_school_terms.js#L500) |
| DELETE | `/api/travel-school-terms/{id}` | Staff JWT | Delete a school-term row | Status `400`, `404`, `500` | [Source](../backend/routes/travel_school_terms.js#L573) |
| PUT | `/api/travel-school-terms/{id}` | Staff JWT | Update a school-term row | Body `board`, `endDate`, `isActive`, `kind`, `label`, `schoolName`, `startDate`<br>Status `400`, `404`, `500` | [Source](../backend/routes/travel_school_terms.js#L536) |
| GET | `/api/travel-school-terms/check` | Staff JWT | Check whether a date falls inside a school term | Query `date`, `schoolName`<br>Status `400`, `500` | [Source](../backend/routes/travel_school_terms.js#L190) |
| POST | `/api/travel-school-terms/import` | Staff JWT |  | Status `400`, `413`, `500`<br>Upload `file` | [Source](../backend/routes/travel_school_terms.js#L274) |
| GET | `/api/travel-school-terms/template` | Staff JWT |  | Query `format`<br>Status `400`, `500` | [Source](../backend/routes/travel_school_terms.js#L253) |
| GET | `/api/travel-school-terms/uploads` | Staff JWT |  | Status `500` | [Source](../backend/routes/travel_school_terms.js#L370) |
| POST | `/api/travel-school-terms/uploads` | Staff JWT |  | Body `board`, `label`, `schoolName`<br>Status `201`, `400`, `413`, `415`, `500`, `502`<br>Upload `file` | [Source](../backend/routes/travel_school_terms.js#L379) |
| DELETE | `/api/travel-school-terms/uploads/{uploadId}` | Staff JWT |  | Status `400`, `404`, `500` | [Source](../backend/routes/travel_school_terms.js#L466) |

## api/travel-tmc-catalogue

| Method | Path | Access | Contract | Handler details | Source |
| --- | --- | --- | --- | --- | --- |
| GET | `/api/travel-tmc-catalogue` | Staff JWT | [TRAVEL][TMC] List human-verified TMC trip catalogue entries | Query `limit`, `offset`, `status`<br>Status `400`, `500` | [Source](../backend/routes/travel_tmc_catalogue.js#L168) |
| POST | `/api/travel-tmc-catalogue` | Staff JWT |  | Body `anchorExperiencesJson`, `boardsSupportedJson`, `curriculumHooksJson`, `durationDays`, `durationNights`, `imageUrl`, `indicativePricePerStudent`, `maxGradeBand`, `minGradeBand`, `minGroupSize`, `priceBand`, `primaryOutcomesJson`, `region`, `reportSkillBlurb`, `skillsDevelopedJson`, `sourceItineraryId`, `subjectsTouchedJson`, `summaryForBrief`, `tagline`, `tier`, `title`, `tripId`<br>Status `201`, `400`, `409`, `500` | [Source](../backend/routes/travel_tmc_catalogue.js#L283) |
| DELETE | `/api/travel-tmc-catalogue/{id}` | Staff JWT |  | Status `400`, `404`, `500` | [Source](../backend/routes/travel_tmc_catalogue.js#L648) |
| GET | `/api/travel-tmc-catalogue/{id}` | Staff JWT |  | Status `400`, `404`, `500` | [Source](../backend/routes/travel_tmc_catalogue.js#L245) |
| PATCH | `/api/travel-tmc-catalogue/{id}` | Staff JWT |  | Body `anchorExperiencesJson`, `boardsSupportedJson`, `curriculumHooksJson`, `durationDays`, `durationNights`, `imageUrl`, `indicativePricePerStudent`, `maxGradeBand`, `minGradeBand`, `minGroupSize`, `priceBand`, `primaryOutcomesJson`, `region`, `reportSkillBlurb`, `skillsDevelopedJson`, `subjectsTouchedJson`, `summaryForBrief`, `tagline`, `tier`, `title`, `tripId`<br>Status `400`, `404`, `409`, `500` | [Source](../backend/routes/travel_tmc_catalogue.js#L512) |
| POST | `/api/travel-tmc-catalogue/{id}/promote-to-active` | Staff JWT |  | Status `400`, `404`, `500` | [Source](../backend/routes/travel_tmc_catalogue.js#L689) |
| POST | `/api/travel-tmc-catalogue/import` | Staff JWT |  | Status `400`, `413`, `500`<br>Upload `file` | [Source](../backend/routes/travel_tmc_catalogue.js#L409) |
| GET | `/api/travel-tmc-catalogue/import-template` | Staff JWT |  | Query `format`<br>Status `400`, `500` | [Source](../backend/routes/travel_tmc_catalogue.js#L215) |

## api/travel/automation-health

| Method | Path | Access | Contract | Handler details | Source |
| --- | --- | --- | --- | --- | --- |
| GET | `/api/travel/automation-health/per-airline` | Staff JWT |  | Query `windowHours`<br>Status `500` | [Source](../backend/routes/travel_webcheckin.js#L1067) |

## api/travel/brochures

| Method | Path | Access | Contract | Handler details | Source |
| --- | --- | --- | --- | --- | --- |
| GET | `/api/travel/brochures` | Staff JWT |  | Query `itineraryId`, `status`, `tripId`<br>Status `500` | [Source](../backend/routes/travel_brochures.js#L681) |
| DELETE | `/api/travel/brochures/{id}` | Staff JWT |  | Status `400`, `404`, `500` | [Source](../backend/routes/travel_brochures.js#L1171) |
| GET | `/api/travel/brochures/{id}` | Staff JWT |  | Status `400`, `404` | [Source](../backend/routes/travel_brochures.js#L1049) |
| GET | `/api/travel/brochures/{id}/download` | Staff JWT |  | Query `inline`<br>Status `400`, `404`, `502` | [Source](../backend/routes/travel_brochures.js#L1075) |
| DELETE | `/api/travel/brochures/brand-images/file` | Staff JWT |  | Body `url`<br>Status `400`, `500` | [Source](../backend/routes/travel_brochures.js#L918) |
| POST | `/api/travel/brochures/brand-images/upload` | Staff JWT |  | Status `400`, `500`<br>Upload `images` | [Source](../backend/routes/travel_brochures.js#L831) |
| GET | `/api/travel/brochures/brand-profiles` | Staff JWT |  | Status `500` | [Source](../backend/routes/travel_brochures.js#L936) |
| POST | `/api/travel/brochures/brand-profiles` | Staff JWT |  | Body `brand`, `name`<br>Status `400`, `500` | [Source](../backend/routes/travel_brochures.js#L962) |
| DELETE | `/api/travel/brochures/brand-profiles/{id}` | Staff JWT |  | Status `400`, `404`, `500` | [Source](../backend/routes/travel_brochures.js#L1017) |
| GET | `/api/travel/brochures/models` | Staff JWT |  | Status `503` | [Source](../backend/routes/travel_brochures.js#L643) |
| POST | `/api/travel/brochures/reference-files/upload` | Staff JWT |  | Status `400`, `500`<br>Upload `files` | [Source](../backend/routes/travel_brochures.js#L879) |
| POST | `/api/travel/brochures/runs` | Staff JWT |  | Body `brand`, `existingBrandKitId`, `goal`, `itineraryId`, `models`, `sectorKey`, `strategy`, `styleKey`, `tmcBrandKitId`, `tripId`, `tripInput`<br>Status `400`, `403`, `500` | [Source](../backend/routes/travel_brochures.js#L251) |
| GET | `/api/travel/brochures/runs/{runId}` | Staff JWT |  | Status `404` | [Source](../backend/routes/travel_brochures.js#L502) |
| POST | `/api/travel/brochures/runs/{runId}/cancel` | Staff JWT |  | Status `404` | [Source](../backend/routes/travel_brochures.js#L536) |
| GET | `/api/travel/brochures/runs/{runId}/stream` | Staff JWT |  | Status `404` | [Source](../backend/routes/travel_brochures.js#L559) |
| GET | `/api/travel/brochures/sectors` | Staff JWT |  | Status `500` | [Source](../backend/routes/travel_brochures.js#L619) |

## api/travel/cancellation-policies

| Method | Path | Access | Contract | Handler details | Source |
| --- | --- | --- | --- | --- | --- |
| GET | `/api/travel/cancellation-policies` | Staff JWT | [TRAVEL] List cancellation-policy templates | Query `active`, `limit`, `offset`, `subBrand`<br>Status `500` | [Source](../backend/routes/travel_cancellation_policies.js#L166) |
| POST | `/api/travel/cancellation-policies` | Staff JWT |  | Body `description`, `isActive`, `itineraryId`, `name`, `subBrand`, `tiersJson`<br>Status `201`, `400`, `403`, `409`, `500` | [Source](../backend/routes/travel_cancellation_policies.js#L246) |
| DELETE | `/api/travel/cancellation-policies/{id}` | Staff JWT |  | Status `204`, `400`, `404`, `500` | [Source](../backend/routes/travel_cancellation_policies.js#L475) |
| GET | `/api/travel/cancellation-policies/{id}` | Staff JWT |  | Status `400`, `404`, `500` | [Source](../backend/routes/travel_cancellation_policies.js#L212) |
| PATCH | `/api/travel/cancellation-policies/{id}` | Staff JWT |  | Status `400`, `403`, `404`, `409`, `500` | [Source](../backend/routes/travel_cancellation_policies.js#L348) |

## api/travel/commission-profiles

| Method | Path | Access | Contract | Handler details | Source |
| --- | --- | --- | --- | --- | --- |
| GET | `/api/travel/commission-profiles` | Staff JWT | [TRAVEL] List supplier commission profiles | Query `activeOn`, `agentUserId`, `category`, `isActive`, `limit`, `offset`, `profileType`, `releaseMode`, `subBrand`<br>Status `500` | [Source](../backend/routes/travel_commission_profiles.js#L242) |
| POST | `/api/travel/commission-profiles` | Staff JWT |  | Body `agentUserId`, `category`, `isActive`, `name`, `notes`, `profileJson`, `profileType`, `releaseMode`, `subBrand`, `validFrom`, `validTo`<br>Status `201`, `400`, `403`, `500` | [Source](../backend/routes/travel_commission_profiles.js#L1493) |
| DELETE | `/api/travel/commission-profiles/{id}` | Staff JWT |  | Status `204`, `400`, `403`, `404`, `500` | [Source](../backend/routes/travel_commission_profiles.js#L1714) |
| GET | `/api/travel/commission-profiles/{id}` | Staff JWT |  | Status `400`, `403`, `404`, `500` | [Source](../backend/routes/travel_commission_profiles.js#L1451) |
| PUT | `/api/travel/commission-profiles/{id}` | Staff JWT |  | Body `agentUserId`, `category`, `isActive`, `name`, `notes`, `profileJson`, `profileType`, `releaseMode`, `subBrand`, `validFrom`, `validTo`<br>Status `400`, `403`, `404`, `500` | [Source](../backend/routes/travel_commission_profiles.js#L1594) |
| POST | `/api/travel/commission-profiles/{id}/assign` | Staff JWT |  | Body `contactIds`<br>Status `400`, `403`, `404`, `500` | [Source](../backend/routes/travel_commission_profiles.js#L1786) |
| POST | `/api/travel/commission-profiles/{id}/duplicate` | Staff JWT |  | Body `name`, `subBrand`<br>Status `201`, `400`, `403`, `404`, `500` | [Source](../backend/routes/travel_commission_profiles.js#L2409) |
| GET | `/api/travel/commission-profiles/{id}/ledger` | Staff JWT |  | Query `limit`, `offset`, `stage`<br>Status `400`, `403`, `404`, `500` | [Source](../backend/routes/travel_commission_profiles.js#L2055) |
| GET | `/api/travel/commission-profiles/{id}/ledger.csv` | Staff JWT |  | Query `stage`<br>Status `200`, `400`, `403`, `404`, `500` | [Source](../backend/routes/travel_commission_profiles.js#L2226) |
| POST | `/api/travel/commission-profiles/{id}/preview` | Staff JWT |  | Body `paxCount`, `saleAmount`<br>Status `400`, `403`, `404`, `500` | [Source](../backend/routes/travel_commission_profiles.js#L1907) |
| GET | `/api/travel/commission-profiles/{id}/summary/by-contact` | Staff JWT |  | Query `limit`, `offset`, `orderBy`, `stage`<br>Status `400`, `403`, `404`, `500` | [Source](../backend/routes/travel_commission_profiles.js#L2555) |
| GET | `/api/travel/commission-profiles/{id}/summary/by-month` | Staff JWT |  | Query `from`, `limit`, `offset`, `orderBy`, `stage`, `to`<br>Status `400`, `403`, `404`, `500` | [Source](../backend/routes/travel_commission_profiles.js#L2778) |
| GET | `/api/travel/commission-profiles/{id}/summary/by-quarter` | Staff JWT |  | Query `from`, `limit`, `offset`, `orderBy`, `stage`, `to`<br>Status `400`, `403`, `404`, `500` | [Source](../backend/routes/travel_commission_profiles.js#L3027) |
| GET | `/api/travel/commission-profiles/{id}/summary/by-year` | Staff JWT |  | Query `from`, `limit`, `offset`, `orderBy`, `stage`, `to`<br>Status `400`, `403`, `404`, `500` | [Source](../backend/routes/travel_commission_profiles.js#L3227) |
| GET | `/api/travel/commission-profiles/by-month` | Staff JWT |  | Query `from`, `limit`, `offset`, `orderBy`, `to`<br>Status `400`, `500` | [Source](../backend/routes/travel_commission_profiles.js#L626) |
| GET | `/api/travel/commission-profiles/by-quarter` | Staff JWT |  | Query `from`, `limit`, `offset`, `orderBy`, `to`<br>Status `400`, `500` | [Source](../backend/routes/travel_commission_profiles.js#L931) |
| GET | `/api/travel/commission-profiles/by-year` | Staff JWT |  | Query `from`, `limit`, `offset`, `orderBy`, `to`<br>Status `400`, `500` | [Source](../backend/routes/travel_commission_profiles.js#L1221) |
| GET | `/api/travel/commission-profiles/stats` | Staff JWT |  | Query `from`, `to`<br>Status `400`, `500` | [Source](../backend/routes/travel_commission_profiles.js#L366) |

## api/travel/commissions

| Method | Path | Access | Contract | Handler details | Source |
| --- | --- | --- | --- | --- | --- |
| GET | `/api/travel/commissions/stats` | Staff JWT | Tenant-wide commission rollup across all suppliers | Query `fiscalYear`<br>Status `500` | [Source](../backend/routes/travel_supplier_commissions.js#L610) |

## api/travel/contact-profiles

| Method | Path | Access | Contract | Handler details | Source |
| --- | --- | --- | --- | --- | --- |
| GET | `/api/travel/contact-profiles/by-contact/{contactId}` | Staff JWT |  | Status `400`, `404`, `500` | [Source](../backend/routes/travel_contact_profiles.js#L730) |
| PUT | `/api/travel/contact-profiles/by-contact/{contactId}` | Staff JWT |  | Status `400`, `404`, `500` | [Source](../backend/routes/travel_contact_profiles.js#L747) |
| GET | `/api/travel/contact-profiles/by-contact/{contactId}/documents` | Staff JWT |  | Status `400`, `500` | [Source](../backend/routes/travel_contact_profiles.js#L767) |
| POST | `/api/travel/contact-profiles/by-contact/{contactId}/documents` | Staff JWT |  | Body `category`, `documentType`, `expiresAt`, `label`<br>Status `201`, `400`, `404`, `500`<br>Upload `files` | [Source](../backend/routes/travel_contact_profiles.js#L780) |
| DELETE | `/api/travel/contact-profiles/documents/{documentId}` | Staff JWT |  | Status `404`, `500` | [Source](../backend/routes/travel_contact_profiles.js#L858) |
| POST | `/api/travel/contact-profiles/import` | Staff JWT |  | Status `400`, `500`<br>Upload `file` | [Source](../backend/routes/travel_contact_profiles.js#L663) |
| GET | `/api/travel/contact-profiles/template` | Staff JWT |  | Query `format`<br>Status `400`, `500` | [Source](../backend/routes/travel_contact_profiles.js#L642) |

## api/travel/cost-master

| Method | Path | Access | Contract | Handler details | Source |
| --- | --- | --- | --- | --- | --- |
| GET | `/api/travel/cost-master` | Staff JWT | [TRAVEL] List cost-master line items (pricing components) | Query `active`, `category`, `floorLevel`, `limit`, `offset`, `roomCategory`, `routeOrSku`, `subBrand`, `supplierId`, `view`<br>Status `500` | [Source](../backend/routes/travel_cost_master.js#L242) |
| POST | `/api/travel/cost-master` | Staff JWT |  | Body `attributes`, `attributesJson`, `baseRate`, `category`, `currency`, `isActive`, `routeOrSku`, `seasonId`, `seasonName`, `subBrand`, `supplierId`, `supplierName`, `validFrom`, `validTo`<br>Status `201`, `400`, `403`, `500` | [Source](../backend/routes/travel_cost_master.js#L330) |
| DELETE | `/api/travel/cost-master/{id}` | Staff JWT |  | Status `400`, `404`, `500` | [Source](../backend/routes/travel_cost_master.js#L903) |
| GET | `/api/travel/cost-master/{id}` | Staff JWT |  | Status `400`, `403`, `404`, `500` | [Source](../backend/routes/travel_cost_master.js#L782) |
| PATCH | `/api/travel/cost-master/{id}` | Staff JWT |  | Status `400`, `403`, `404`, `500` | [Source](../backend/routes/travel_cost_master.js#L804) |
| GET | `/api/travel/cost-master/by-month` | Staff JWT |  | Query `from`, `limit`, `offset`, `orderBy`, `to`<br>Status `400`, `500` | [Source](../backend/routes/travel_cost_master.js#L591) |
| GET | `/api/travel/cost-master/export.csv` | Staff JWT |  | Query `category`, `subBrand`<br>Status `400`, `500` | [Source](../backend/routes/travel_csv_io.js#L329) |
| GET | `/api/travel/cost-master/import-template` | Staff JWT |  | Query `format`<br>Status `400`, `500` | [Source](../backend/routes/travel_csv_io.js#L290) |
| POST | `/api/travel/cost-master/import.csv` | Staff JWT |  | Query `errorReport`<br>Status `400`, `413`, `500`<br>Upload `file` | [Source](../backend/routes/travel_csv_io.js#L364) |
| GET | `/api/travel/cost-master/stats` | Staff JWT |  | Query `from`, `to`<br>Status `400`, `500` | [Source](../backend/routes/travel_cost_master.js#L450) |
| GET | `/api/travel/cost-master/suggest-from-itineraries` | Staff JWT |  | Status `500` | [Source](../backend/routes/travel_cost_master.js#L708) |

## api/travel/dashboard

| Method | Path | Access | Contract | Handler details | Source |
| --- | --- | --- | --- | --- | --- |
| GET | `/api/travel/dashboard` | Staff JWT | [TRAVEL] Travel CRM owner dashboard | Query `subBrand`<br>Status `500` | [Source](../backend/routes/travel_dashboard.js#L124) |
| GET | `/api/travel/dashboard/readiness` | Staff JWT |  | Status `500` | [Source](../backend/routes/travel_dashboard.js#L299) |
| GET | `/api/travel/dashboard/workload` | Staff JWT |  | Query `subBrand`<br>Status `500` | [Source](../backend/routes/travel_dashboard.js#L440) |

## api/travel/destination-photos

| Method | Path | Access | Contract | Handler details | Source |
| --- | --- | --- | --- | --- | --- |
| GET | `/api/travel/destination-photos/public` | Route-level |  | Query `limit`, `q` | [Source](../backend/routes/travel_destination_photos.js#L82) |

## api/travel/diagnostic-banks

| Method | Path | Access | Contract | Handler details | Source |
| --- | --- | --- | --- | --- | --- |
| GET | `/api/travel/diagnostic-banks` | Staff JWT |  | Query `active`, `subBrand`<br>Status `500` | [Source](../backend/routes/travel_diagnostics.js#L191) |
| POST | `/api/travel/diagnostic-banks` | Staff JWT |  | Body `isActive`, `questionsJson`, `scoringRulesJson`, `subBrand`, `templateName`<br>Status `201`, `400`, `500` | [Source](../backend/routes/travel_diagnostics.js#L275) |
| DELETE | `/api/travel/diagnostic-banks/{id}` | Staff JWT |  | Status `400`, `403`, `404`, `500` | [Source](../backend/routes/travel_diagnostics.js#L409) |
| GET | `/api/travel/diagnostic-banks/{id}` | Staff JWT |  | Status `400`, `403`, `404`, `500` | [Source](../backend/routes/travel_diagnostics.js#L234) |
| PATCH | `/api/travel/diagnostic-banks/{id}/template-name` | Staff JWT |  | Body `templateName`<br>Status `400`, `404`, `500` | [Source](../backend/routes/travel_diagnostics.js#L367) |
| GET | `/api/travel/diagnostic-banks/export.csv` | Staff JWT |  | Query `subBrand`<br>Status `500` | [Source](../backend/routes/travel_csv_io.js#L567) |
| POST | `/api/travel/diagnostic-banks/import.csv` | Staff JWT |  | Query `errorReport`<br>Status `400`, `413`, `500`<br>Upload `file` | [Source](../backend/routes/travel_csv_io.js#L632) |
| GET | `/api/travel/diagnostic-banks/template.csv` | Staff JWT |  |  | [Source](../backend/routes/travel_csv_io.js#L599) |

## api/travel/diagnostic-public-forms

| Method | Path | Access | Contract | Handler details | Source |
| --- | --- | --- | --- | --- | --- |
| GET | `/api/travel/diagnostic-public-forms` | Staff JWT |  | Status `500` | [Source](../backend/routes/travel_diagnostics_public.js#L74) |
| POST | `/api/travel/diagnostic-public-forms` | Staff JWT |  | Status `400`, `403`, `500` | [Source](../backend/routes/travel_diagnostics_public.js#L105) |
| GET | `/api/travel/diagnostic-public-forms/{subBrand}` | Staff JWT |  | Status `403`, `404`, `500` | [Source](../backend/routes/travel_diagnostics_public.js#L162) |
| POST | `/api/travel/diagnostic-public-forms/{subBrand}/toggle` | Staff JWT |  | Status `403`, `404`, `500` | [Source](../backend/routes/travel_diagnostics_public.js#L197) |

## api/travel/diagnostics

| Method | Path | Access | Contract | Handler details | Source |
| --- | --- | --- | --- | --- | --- |
| GET | `/api/travel/diagnostics` | Staff JWT | [TRAVEL][TMC] List diagnostic submissions | Query `classification`, `contactId`, `fromDate`, `limit`, `offset`, `sortBy`, `sortOrder`, `subBrand`, `toDate`<br>Status `500` | [Source](../backend/routes/travel_diagnostics.js#L1468) |
| POST | `/api/travel/diagnostics` | Staff JWT |  | Body `answers`, `bankId`, `consentCapturedAt`, `contactId`, `curriculum`, `grade`, `leadId`, `subject`<br>Status `201`, `400`, `403`, `404`, `409`, `500` | [Source](../backend/routes/travel_diagnostics.js#L972) |
| GET | `/api/travel/diagnostics/{id}` | Staff JWT | [TRAVEL][TMC] Get a diagnostic submission | Status `400`, `403`, `404`, `500` | [Source](../backend/routes/travel_diagnostics.js#L2451) |
| PATCH | `/api/travel/diagnostics/{id}` | Staff JWT |  | Body `humanPick`<br>Status `400`, `403`, `404`, `500` | [Source](../backend/routes/travel_diagnostics.js#L2510) |
| POST | `/api/travel/diagnostics/{id}/brief-reveal` | Staff JWT |  | Body `sectionKey`<br>Status `400`, `404`, `500` | [Source](../backend/routes/travel_diagnostics.js#L4285) |
| POST | `/api/travel/diagnostics/{id}/form-vs-call/compare` | Staff JWT |  | Body `callAnswers`, `callTranscript`<br>Status `400`, `403`, `404`, `500` | [Source](../backend/routes/travel_diagnostics.js#L2749) |
| GET | `/api/travel/diagnostics/{id}/readiness-report.pdf` | Staff JWT |  | Status `400`, `404`, `500` | [Source](../backend/routes/travel_diagnostics.js#L3979) |
| POST | `/api/travel/diagnostics/{id}/report-pdf/regen` | Staff JWT |  | Status `400`, `403`, `404`, `500` | [Source](../backend/routes/travel_diagnostics.js#L1168) |
| POST | `/api/travel/diagnostics/{id}/share` | Staff JWT |  | Body `channel`, `email`, `frontendBase`, `phone`<br>Status `400`, `403`, `404`, `500` | [Source](../backend/routes/travel_diagnostics.js#L1237) |
| POST | `/api/travel/diagnostics/{id}/talking-points/regen` | Staff JWT |  | Status `201`, `400`, `403`, `404`, `500` | [Source](../backend/routes/travel_diagnostics.js#L2609) |
| POST | `/api/travel/diagnostics/banks/{id}/request-change` | Staff JWT |  | Body `details`, `proposedChangesJson`, `summary`<br>Status `201`, `400`, `403`, `404`, `500` | [Source](../backend/routes/travel_diagnostics.js#L733) |
| DELETE | `/api/travel/diagnostics/bulk` | Staff JWT |  | Body `ids`<br>Status `400`, `404`, `500` | [Source](../backend/routes/travel_diagnostics.js#L1572) |
| GET | `/api/travel/diagnostics/by-month` | Staff JWT |  | Query `from`, `limit`, `offset`, `orderBy`, `to`<br>Status `400`, `500` | [Source](../backend/routes/travel_diagnostics.js#L1881) |
| GET | `/api/travel/diagnostics/by-quarter` | Staff JWT |  | Query `from`, `limit`, `offset`, `orderBy`, `to`<br>Status `400`, `500` | [Source](../backend/routes/travel_diagnostics.js#L2090) |
| GET | `/api/travel/diagnostics/by-year` | Staff JWT |  | Query `from`, `limit`, `offset`, `orderBy`, `to`<br>Status `400`, `500` | [Source](../backend/routes/travel_diagnostics.js#L2300) |
| GET | `/api/travel/diagnostics/embed-settings` | Staff JWT |  | Query `subBrand`<br>Status `500` | [Source](../backend/routes/travel_diagnostics.js#L663) |
| PUT | `/api/travel/diagnostics/embed-settings` | Staff JWT |  | Body `config`, `subBrand`<br>Status `500` | [Source](../backend/routes/travel_diagnostics.js#L685) |
| GET | `/api/travel/diagnostics/notification-settings` | Staff JWT |  | Query `subBrand`<br>Status `500` | [Source](../backend/routes/travel_diagnostics.js#L531) |
| PUT | `/api/travel/diagnostics/notification-settings` | Staff JWT |  | Body `recipients`, `subBrand`<br>Status `400`, `500` | [Source](../backend/routes/travel_diagnostics.js#L582) |
| POST | `/api/travel/diagnostics/notification-settings/test` | Staff JWT |  | Body `subBrand`<br>Status `500` | [Source](../backend/routes/travel_diagnostics.js#L629) |
| POST | `/api/travel/diagnostics/playground` | Staff JWT |  | Body `answers`, `bankId`, `curriculum`, `grade`, `subject`<br>Status `400`, `403`, `404`, `500` | [Source](../backend/routes/travel_diagnostics.js#L842) |
| GET | `/api/travel/diagnostics/public/banks` | Route-level |  | Query `subBrand`, `tenantSlug`<br>Status `400`, `404`, `500` | [Source](../backend/routes/travel_diagnostics.js#L2963) |
| GET | `/api/travel/diagnostics/public/embed-config/{tenantSlug}/{subBrand}` | Route-level |  | Status `400`, `404`, `500` | [Source](../backend/routes/travel_diagnostics_public.js#L367) |
| GET | `/api/travel/diagnostics/public/form/{tenantSlug}/{subBrand}` | Route-level |  | Status `400`, `404`, `500` | [Source](../backend/routes/travel_diagnostics_public.js#L250) |
| POST | `/api/travel/diagnostics/public/form/{tenantSlug}/{subBrand}/submit` | Route-level |  | Body `answers`, `catalogueInterest`, `email`, `identity`, `interestOnly`, `name`, `phone`<br>Status `201`, `400`, `404`, `500` | [Source](../backend/routes/travel_diagnostics_public.js#L406) |
| GET | `/api/travel/diagnostics/public/readiness-report/{slug}` | Route-level |  | Status `200`, `404`, `500` | [Source](../backend/routes/travel_diagnostics.js#L4070) |
| GET | `/api/travel/diagnostics/public/readiness-report/{slug}.pdf` | Route-level |  | Status `404`, `500` | [Source](../backend/routes/travel_diagnostics.js#L4014) |
| GET | `/api/travel/diagnostics/public/report/{slug}` | Route-level |  | Status `400`, `404`, `500` | [Source](../backend/routes/travel_diagnostics_public.js#L762) |
| POST | `/api/travel/diagnostics/public/report/{slug}/interests` | Route-level |  | Body `interests`<br>Header `host`<br>Status `400`, `404`, `500` | [Source](../backend/routes/travel_diagnostics_public.js#L894) |
| POST | `/api/travel/diagnostics/public/submit` | Route-level |  | Body `answers`, `bankId`, `email`, `name`, `phone`, `subBrand`, `tenantSlug`<br>Status `201`, `400`, `404`, `500` | [Source](../backend/routes/travel_diagnostics.js#L3054) |
| POST | `/api/travel/diagnostics/public/submit-tmc` | Route-level |  | Status `201`, `400`, `404`, `500` | [Source](../backend/routes/travel_diagnostics.js#L3520) |
| GET | `/api/travel/diagnostics/recommendation-settings` | Staff JWT |  | Query `subBrand`<br>Status `500` | [Source](../backend/routes/travel_diagnostics.js#L473) |
| PUT | `/api/travel/diagnostics/recommendation-settings` | Staff JWT |  | Body `subBrand`, `topK`<br>Status `500` | [Source](../backend/routes/travel_diagnostics.js#L500) |
| GET | `/api/travel/diagnostics/stats` | Staff JWT |  | Query `from`, `to`<br>Status `400`, `500` | [Source](../backend/routes/travel_diagnostics.js#L1688) |

## api/travel/disputes

| Method | Path | Access | Contract | Handler details | Source |
| --- | --- | --- | --- | --- | --- |
| GET | `/api/travel/disputes/stats` | Staff JWT |  | Status `500` | [Source](../backend/routes/travel_suppliers.js#L6562) |

## api/travel/email-automation

| Method | Path | Access | Contract | Handler details | Source |
| --- | --- | --- | --- | --- | --- |
| GET | `/api/travel/email-automation/catalog` | Staff JWT |  | Status `500` | [Source](../backend/routes/travel_email_automation.js#L36) |
| GET | `/api/travel/email-automation/delivery-logs` | Staff JWT |  | Query `contactId`, `limit`, `page`<br>Status `500` | [Source](../backend/routes/travel_email_automation.js#L192) |
| GET | `/api/travel/email-automation/delivery-logs/{id}` | Staff JWT |  | Status `404` | [Source](../backend/routes/travel_email_automation.js#L244) |
| POST | `/api/travel/email-automation/delivery-logs/{id}/resend` | Staff JWT |  | Status `400`, `404` | [Source](../backend/routes/travel_email_automation.js#L228) |
| POST | `/api/travel/email-automation/delivery-logs/bulk-delete` | Staff JWT |  | Body `ids`<br>Status `400`, `500` | [Source](../backend/routes/travel_email_automation.js#L216) |
| GET | `/api/travel/email-automation/sequences` | Staff JWT |  | Status `500` | [Source](../backend/routes/travel_email_automation.js#L140) |
| POST | `/api/travel/email-automation/sequences` | Staff JWT |  | Body `name`, `steps`, `subBrand`<br>Status `201`, `400` | [Source](../backend/routes/travel_email_automation.js#L147) |
| DELETE | `/api/travel/email-automation/sequences/{id}` | Staff JWT |  | Status `204`, `404` | [Source](../backend/routes/travel_email_automation.js#L182) |
| PUT | `/api/travel/email-automation/sequences/{id}` | Staff JWT |  | Body `isActive`, `name`, `steps`, `subBrand`<br>Status `400`, `404` | [Source](../backend/routes/travel_email_automation.js#L161) |
| GET | `/api/travel/email-automation/templates` | Staff JWT |  | Query `eventKey`<br>Status `500` | [Source](../backend/routes/travel_email_automation.js#L55) |
| POST | `/api/travel/email-automation/templates` | Staff JWT |  | Body `body`, `eventKey`, `isActive`, `name`, `subBrand`, `subject`<br>Status `201`, `400`, `409` | [Source](../backend/routes/travel_email_automation.js#L69) |
| DELETE | `/api/travel/email-automation/templates/{id}` | Staff JWT |  | Status `204`, `404`, `409` | [Source](../backend/routes/travel_email_automation.js#L97) |
| PUT | `/api/travel/email-automation/templates/{id}` | Staff JWT |  | Body `body`, `isActive`, `name`, `subBrand`, `subject`<br>Status `404` | [Source](../backend/routes/travel_email_automation.js#L81) |
| GET | `/api/travel/email-automation/templates/{id}/preview` | Staff JWT |  | Query `defaultLogoUrl`, `subBrand`<br>Status `400`, `404` | [Source](../backend/routes/travel_email_automation.js#L117) |
| POST | `/api/travel/email-automation/test-event` | Staff JWT |  | Body `eventKey`, `payload`<br>Status `400` | [Source](../backend/routes/travel_email_automation.js#L253) |

## api/travel/email-provider

| Method | Path | Access | Contract | Handler details | Source |
| --- | --- | --- | --- | --- | --- |
| DELETE | `/api/travel/email-provider` | Staff JWT |  | Status `500` | [Source](../backend/routes/travel_email_provider.js#L58) |
| GET | `/api/travel/email-provider` | Staff JWT |  |  | [Source](../backend/routes/travel_email_provider.js#L20) |
| PUT | `/api/travel/email-provider` | Staff JWT |  |  | [Source](../backend/routes/travel_email_provider.js#L38) |

## api/travel/engine-weights

| Method | Path | Access | Contract | Handler details | Source |
| --- | --- | --- | --- | --- | --- |
| GET | `/api/travel/engine-weights` | Staff JWT | Read TMC diagnostic engine weights | Status `500` | [Source](../backend/routes/travel_engine_weights.js#L192) |
| PUT | `/api/travel/engine-weights` | Staff JWT | Update TMC diagnostic engine weights (ADMIN) | Status `500` | [Source](../backend/routes/travel_engine_weights.js#L221) |

## api/travel/flyer-templates

| Method | Path | Access | Contract | Handler details | Source |
| --- | --- | --- | --- | --- | --- |
| GET | `/api/travel/flyer-templates` | Staff JWT | List travel flyer templates | Query `isActive`, `limit`, `offset`, `subBrand`<br>Status `500` | [Source](../backend/routes/travel_flyer_templates.js#L436) |
| POST | `/api/travel/flyer-templates` | Staff JWT | Create a flyer template | Body `assetsJson`, `isActive`, `layoutJson`, `name`, `notes`, `paletteJson`, `subBrand`<br>Status `201`, `400`, `403`, `500` | [Source](../backend/routes/travel_flyer_templates.js#L1723) |
| DELETE | `/api/travel/flyer-templates/{id}` | Staff JWT | Delete a flyer template | Status `204`, `400`, `403`, `404`, `500` | [Source](../backend/routes/travel_flyer_templates.js#L2850) |
| GET | `/api/travel/flyer-templates/{id}` | Staff JWT | Read one flyer template | Status `400`, `403`, `404`, `500` | [Source](../backend/routes/travel_flyer_templates.js#L1681) |
| PUT | `/api/travel/flyer-templates/{id}` | Staff JWT | Update a flyer template | Body `assetsJson`, `isActive`, `layoutJson`, `name`, `notes`, `paletteJson`, `subBrand`<br>Status `400`, `403`, `404`, `500` | [Source](../backend/routes/travel_flyer_templates.js#L1814) |
| POST | `/api/travel/flyer-templates/{id}/archive` | Staff JWT | Archive a single template | Status `200`, `400`, `403`, `404`, `500` | [Source](../backend/routes/travel_flyer_templates.js#L2115) |
| GET | `/api/travel/flyer-templates/{id}/audit-trail` | Staff JWT | Per-template audit history | Query `action`, `limit`, `offset`<br>Status `400`, `403`, `404`, `500` | [Source](../backend/routes/travel_flyer_templates.js#L2743) |
| GET | `/api/travel/flyer-templates/{id}/clone-history` | Staff JWT | Per-template clone history | Query `from`, `limit`, `orderBy`, `to`<br>Status `400`, `403`, `404`, `500` | [Source](../backend/routes/travel_flyer_templates.js#L2975) |
| POST | `/api/travel/flyer-templates/{id}/duplicate` | Staff JWT | Duplicate a flyer template | Body `name`, `subBrand`<br>Status `201`, `400`, `403`, `404`, `500` | [Source](../backend/routes/travel_flyer_templates.js#L1997) |
| POST | `/api/travel/flyer-templates/{id}/export` | Staff JWT | Export a template (PDF or PNG render) | Query `inline`<br>Body `aspect`, `format`<br>Status `200`, `202`, `400`, `403`, `404`, `500` | [Source](../backend/routes/travel_flyer_templates.js#L2283) |
| GET | `/api/travel/flyer-templates/{id}/preview.pdf` | Staff JWT | Stream a PDF preview | Query `aspect`<br>Status `200`, `400`, `403`, `404`, `500` | [Source](../backend/routes/travel_flyer_templates.js#L2442) |
| POST | `/api/travel/flyer-templates/{id}/render` | Staff JWT | Render a flyer with variable substitution | Body `data`, `format`<br>Status `200`, `400`, `403`, `404`, `500` | [Source](../backend/routes/travel_flyer_templates.js#L3155) |
| POST | `/api/travel/flyer-templates/{id}/unarchive` | Staff JWT | Unarchive a single template | Status `200`, `400`, `403`, `404`, `500` | [Source](../backend/routes/travel_flyer_templates.js#L2190) |
| GET | `/api/travel/flyer-templates/{id}/usage-stats` | Staff JWT | Per-template usage stats | Status `400`, `403`, `404`, `500` | [Source](../backend/routes/travel_flyer_templates.js#L2582) |
| POST | `/api/travel/flyer-templates/bulk-archive` | Staff JWT | Archive a batch of flyer templates | Body `ids`<br>Status `200`, `400`, `500` | [Source](../backend/routes/travel_flyer_templates.js#L829) |
| POST | `/api/travel/flyer-templates/bulk-unarchive` | Staff JWT | Unarchive a batch of flyer templates | Body `ids`<br>Status `200`, `400`, `500` | [Source](../backend/routes/travel_flyer_templates.js#L985) |
| GET | `/api/travel/flyer-templates/by-month` | Staff JWT | Per-month flyer rollup | Query `from`, `limit`, `offset`, `orderBy`, `to`<br>Status `400`, `500` | [Source](../backend/routes/travel_flyer_templates.js#L1152) |
| GET | `/api/travel/flyer-templates/by-quarter` | Staff JWT | Per-quarter flyer rollup | Query `from`, `limit`, `offset`, `orderBy`, `to`<br>Status `400`, `500` | [Source](../backend/routes/travel_flyer_templates.js#L1352) |
| GET | `/api/travel/flyer-templates/by-year` | Staff JWT | Per-year flyer creation rollup | Query `from`, `limit`, `offset`, `orderBy`, `to`<br>Status `400`, `500` | [Source](../backend/routes/travel_flyer_templates.js#L1542) |
| GET | `/api/travel/flyer-templates/global-stats` | Staff JWT | Tenant-wide flyer KPIs | Status `500` | [Source](../backend/routes/travel_flyer_templates.js#L664) |
| GET | `/api/travel/flyer-templates/sub-brands` | Staff JWT | Per-sub-brand template-count rollup | Query `isActive`<br>Status `500` | [Source](../backend/routes/travel_flyer_templates.js#L533) |
| POST | `/api/travel/flyer-templates/suggest-copy` | Staff JWT | AI-suggest flyer copy (LLM) | Body `destination`, `subBrand`, `targetAudience`, `themeJson`<br>Status `200`, `400`, `403`, `429`, `500` | [Source](../backend/routes/travel_flyer_templates.js#L292) |
| POST | `/api/travel/flyer-templates/suggest-image` | Staff JWT | AI-suggest flyer images | Body `aspectRatio`, `destination`, `subBrand`, `themeJson`<br>Status `200`, `400`, `403`, `429`, `500` | [Source](../backend/routes/travel_flyer_templates.js#L370) |
| POST | `/api/travel/flyer-templates/upload` | Staff JWT | Upload a flyer image asset (multipart) | Status `201`, `400`, `500`<br>Upload `image` | [Source](../backend/routes/travel_flyer_templates.js#L244) |

## api/travel/health

| Method | Path | Access | Contract | Handler details | Source |
| --- | --- | --- | --- | --- | --- |
| GET | `/api/travel/health` | Staff JWT | [TRAVEL] Vertical health probe + tenant identity |  | [Source](../backend/routes/travel.js#L34) |

## api/travel/inbound

| Method | Path | Access | Contract | Handler details | Source |
| --- | --- | --- | --- | --- | --- |
| POST | `/api/travel/inbound/leads/{channel}` | Route-level | [PUBLIC] Legacy per-channel lead intake | Body `advertiserId`, `callId`, `email`, `externalLeadId`, `firstName`, `formId`, `idempotencyKey`, `landingPage`, `lastName`, `leadgen_id`, `medium`, `metaJson`, `name`, `phone`, `referrerContactId`, `siteSlug`, `source`, `sourceUrl`, `subBrand`, `tenantSlug`, `utmCampaign`, `utmContent`, `utmTerm`<br>Header `x-voyagr-signature`<br>Status `200`, `201`, `400`, `404`, `429`, `500` | [Source](../backend/routes/travel_inbound_leads.js#L252) |
| GET | `/api/travel/inbound/leads/by-channel` | Route-level | Per-channel lead-counts | Query `since`, `tenantSlug`, `until`<br>Status `200`, `400`, `404`, `500` | [Source](../backend/routes/travel_inbound_leads.js#L1040) |
| GET | `/api/travel/inbound/leads/by-month` | Route-level | Per-month inbound-lead rollup | Query `channel`, `from`, `limit`, `offset`, `orderBy`, `tenantSlug`, `to`<br>Status `200`, `400`, `404`, `500` | [Source](../backend/routes/travel_inbound_leads.js#L1454) |
| GET | `/api/travel/inbound/leads/by-quarter` | Route-level | Per-quarter inbound-lead rollup | Query `channel`, `from`, `limit`, `offset`, `orderBy`, `tenantSlug`, `to`<br>Status `200`, `400`, `404`, `500` | [Source](../backend/routes/travel_inbound_leads.js#L1722) |
| GET | `/api/travel/inbound/leads/by-year` | Route-level | Per-year inbound-lead rollup | Query `channel`, `from`, `limit`, `offset`, `orderBy`, `tenantSlug`, `to`<br>Status `200`, `400`, `404`, `500` | [Source](../backend/routes/travel_inbound_leads.js#L2013) |
| GET | `/api/travel/inbound/leads/stats` | Route-level | Inbound-lead KPI rollup | Query `from`, `tenantSlug`, `to`<br>Status `200`, `400`, `404`, `500` | [Source](../backend/routes/travel_inbound_leads.js#L1215) |

## api/travel/invoices

| Method | Path | Access | Contract | Handler details | Source |
| --- | --- | --- | --- | --- | --- |
| GET | `/api/travel/invoices` | Staff JWT | [TRAVEL] List travel invoices | Query `contactId`, `docType`, `fields`, `limit`, `offset`, `quoteId`, `status`, `subBrand`, `tripId`<br>Status `400`, `500` | [Source](../backend/routes/travel_invoices.js#L469) |
| POST | `/api/travel/invoices` | Staff JWT | [TRAVEL] Create a travel invoice (Draft) | Body `contactId`, `currency`, `docType`, `dueDate`, `quoteId`, `status`, `subBrand`, `totalAmount`, `tripId`<br>Status `201`, `400`, `403`, `409`, `422`, `500` | [Source](../backend/routes/travel_invoices.js#L4613) |
| DELETE | `/api/travel/invoices/{id}` | Staff JWT | [TRAVEL] Hard-delete a Draft travel invoice | Status `204`, `400`, `403`, `404`, `422`, `500` | [Source](../backend/routes/travel_invoices.js#L5057) |
| GET | `/api/travel/invoices/{id}` | Staff JWT | [TRAVEL] Get a travel invoice | Query `include`<br>Status `400`, `403`, `404`, `500` | [Source](../backend/routes/travel_invoices.js#L4553) |
| PUT | `/api/travel/invoices/{id}` | Staff JWT | [TRAVEL] Update a travel invoice | Body `contactId`, `currency`, `docType`, `dueDate`, `paidAt`, `quoteId`, `status`, `subBrand`, `totalAmount`, `tripId`<br>Status `400`, `403`, `404`, `422`, `500` | [Source](../backend/routes/travel_invoices.js#L4852) |
| POST | `/api/travel/invoices/{id}/apply-penalty` | Staff JWT |  | Status `200`, `201`, `400`, `409`, `500` | [Source](../backend/routes/travel_invoices.js#L9400) |
| POST | `/api/travel/invoices/{id}/apply-tcs` | Staff JWT |  | Status `200`, `409`, `500` | [Source](../backend/routes/travel_invoices.js#L8089) |
| GET | `/api/travel/invoices/{id}/cancel-preview` | Staff JWT | [TRAVEL] Preview the cancellation-policy outcome that POST /:id/void would apply | Status `200`, `409`, `500` | [Source](../backend/routes/travel_invoices.js#L9933) |
| POST | `/api/travel/invoices/{id}/clone-as-recurring` | Staff JWT |  | Body `clearTcs`, `dueDate`<br>Status `201`, `400`, `500` | [Source](../backend/routes/travel_invoices.js#L9086) |
| POST | `/api/travel/invoices/{id}/convert-to-tax-invoice` | Staff JWT |  | Status `200`, `400`, `500` | [Source](../backend/routes/travel_invoices.js#L9659) |
| POST | `/api/travel/invoices/{id}/credit-note` | Staff JWT |  | Body `amount`, `lineDescription`, `reason`<br>Status `201`, `400`, `500` | [Source](../backend/routes/travel_invoices.js#L8258) |
| POST | `/api/travel/invoices/{id}/debit-note` | Staff JWT |  | Body `amount`, `lineDescription`, `reason`<br>Status `201`, `400`, `500` | [Source](../backend/routes/travel_invoices.js#L8413) |
| POST | `/api/travel/invoices/{id}/issue` | Staff JWT | [TRAVEL] Promote Draft → Issued; reassign customer-facing invoiceNum | Status `200`, `400`, `403`, `404`, `500` | [Source](../backend/routes/travel_invoices.js#L5158) |
| GET | `/api/travel/invoices/{id}/late-penalty` | Staff JWT |  | Query `asOf`, `mode`<br>Status `200`, `400`, `500` | [Source](../backend/routes/travel_invoices.js#L9262) |
| GET | `/api/travel/invoices/{id}/lines` | Staff JWT |  | Status `500` | [Source](../backend/routes/travel_invoices.js#L5401) |
| POST | `/api/travel/invoices/{id}/lines` | Staff JWT |  | Body `bookingRef`, `currency`, `description`, `fxRateToBase`, `lineType`, `notes`, `pnr`, `quantity`, `serviceEndDate`, `serviceStartDate`, `sortOrder`, `unitPrice`<br>Status `201`, `400`, `500` | [Source](../backend/routes/travel_invoices.js#L5428) |
| DELETE | `/api/travel/invoices/{id}/lines/{lineId}` | Staff JWT |  | Status `204`, `400`, `404`, `500` | [Source](../backend/routes/travel_invoices.js#L5682) |
| PUT | `/api/travel/invoices/{id}/lines/{lineId}` | Staff JWT |  | Body `bookingRef`, `currency`, `description`, `fxRateToBase`, `lineType`, `notes`, `pnr`, `quantity`, `serviceEndDate`, `serviceStartDate`, `sortOrder`, `unitPrice`<br>Status `400`, `404`, `500` | [Source](../backend/routes/travel_invoices.js#L5524) |
| POST | `/api/travel/invoices/{id}/manual-payment` | Staff JWT |  | Body `amount`, `method`, `paidAt`, `reference`<br>Status `201`, `400`, `409`, `500` | [Source](../backend/routes/travel_invoices.js#L6536) |
| POST | `/api/travel/invoices/{id}/payment-link` | Staff JWT |  | Status `400`, `409`, `500` | [Source](../backend/routes/travel_invoices.js#L7633) |
| GET | `/api/travel/invoices/{id}/pdf` | Staff JWT | [TRAVEL] Download a rendered PDF for the invoice | Header `user-agent`<br>Status `200`, `400`, `403`, `404`, `500` | [Source](../backend/routes/travel_invoices.js#L5749) |
| GET | `/api/travel/invoices/{id}/schedule` | Staff JWT |  | Status `500` | [Source](../backend/routes/travel_invoices.js#L6050) |
| POST | `/api/travel/invoices/{id}/schedule` | Staff JWT |  | Body `anchorOffset`, `anchorType`, `dueDate`, `expectedAmount`, `expectedCurrency`, `milestoneOrder`, `notes`, `paidAt`, `receivedAmount`, `status`<br>Status `201`, `400`, `500` | [Source](../backend/routes/travel_invoices.js#L6079) |
| DELETE | `/api/travel/invoices/{id}/schedule/{milestoneId}` | Staff JWT |  | Status `204`, `400`, `404`, `500` | [Source](../backend/routes/travel_invoices.js#L6472) |
| PUT | `/api/travel/invoices/{id}/schedule/{milestoneId}` | Staff JWT |  | Body `anchorOffset`, `anchorType`, `dueDate`, `expectedAmount`, `expectedCurrency`, `milestoneOrder`, `notes`, `paidAt`, `receivedAmount`, `status`<br>Status `400`, `404`, `500` | [Source](../backend/routes/travel_invoices.js#L6251) |
| POST | `/api/travel/invoices/{id}/schedule/{milestoneId}/mark-paid` | Staff JWT |  | Body `amount`, `method`, `paidAt`, `reference`<br>Status `200`, `400`, `404`, `500` | [Source](../backend/routes/travel_invoices.js#L6719) |
| POST | `/api/travel/invoices/{id}/tax-persist` | Staff JWT |  | Body `customerStateCode`, `operatorStateCode`<br>Status `400`, `500` | [Source](../backend/routes/travel_invoices.js#L8787) |
| GET | `/api/travel/invoices/{id}/tax-preview` | Staff JWT |  | Query `customerStateCode`, `operatorStateCode`<br>Status `400`, `500` | [Source](../backend/routes/travel_invoices.js#L8580) |
| GET | `/api/travel/invoices/{id}/tcs-preview` | Staff JWT |  | Query `customerCountryCode`, `isNonFiler`, `isOverseasPackage`<br>Status `200`, `500` | [Source](../backend/routes/travel_invoices.js#L7962) |
| GET | `/api/travel/invoices/{id}/timeline` | Staff JWT |  | Query `includeLines`, `limit`<br>Status `200`, `400`, `500` | [Source](../backend/routes/travel_invoices.js#L10171) |
| GET | `/api/travel/invoices/{id}/transactions` | Staff JWT |  | Status `500` | [Source](../backend/routes/travel_invoices.js#L7753) |
| POST | `/api/travel/invoices/{id}/void` | Staff JWT | [TRAVEL] Void an invoice + auto-issue cancellation-policy credit note | Body `reason`<br>Status `200`, `400`, `500` | [Source](../backend/routes/travel_invoices.js#L9755) |
| GET | `/api/travel/invoices/aged-payable-report` | Staff JWT |  | Query `asOfDate`, `subBrand`<br>Status `500` | [Source](../backend/routes/travel_invoices.js#L1865) |
| GET | `/api/travel/invoices/aged-receivable` | Staff JWT |  | Query `asOf`, `contactId`, `limit`, `offset`, `subBrand`<br>Status `400`, `500` | [Source](../backend/routes/travel_invoices.js#L1527) |
| GET | `/api/travel/invoices/aged-receivable-report` | Staff JWT |  | Query `asOfDate`, `subBrand`<br>Status `500` | [Source](../backend/routes/travel_invoices.js#L1749) |
| GET | `/api/travel/invoices/by-month` | Staff JWT |  | Query `from`, `limit`, `offset`, `orderBy`, `status`, `to`<br>Status `400`, `500` | [Source](../backend/routes/travel_invoices.js#L2306) |
| GET | `/api/travel/invoices/by-quarter` | Staff JWT |  | Query `from`, `limit`, `offset`, `orderBy`, `status`, `to`<br>Status `400`, `500` | [Source](../backend/routes/travel_invoices.js#L2604) |
| GET | `/api/travel/invoices/by-year` | Staff JWT |  | Query `from`, `limit`, `offset`, `orderBy`, `status`, `to`<br>Status `400`, `500` | [Source](../backend/routes/travel_invoices.js#L2906) |
| GET | `/api/travel/invoices/commission-ledger` | Staff JWT | Commission ledger (G032 / FR-3.4.7) | Query `format`, `fy`, `type`<br>Status `400`, `500` | [Source](../backend/routes/travel_invoice_ledgers.js#L329) |
| GET | `/api/travel/invoices/customer-ledger` | Staff JWT | GST customer ledger (G030 / FR-3.4.4) | Query `contactId`, `format`, `fy`, `gstin`<br>Status `400`, `404`, `500` | [Source](../backend/routes/travel_invoice_ledgers.js#L74) |
| GET | `/api/travel/invoices/expired-summary` | Staff JWT |  | Status `500` | [Source](../backend/routes/travel_invoices.js#L4369) |
| GET | `/api/travel/invoices/export/accounting.xlsx` | Staff JWT |  | Status `200`, `500` | [Source](../backend/routes/travel_invoices.js#L1413) |
| GET | `/api/travel/invoices/export/ca.csv` | Staff JWT |  | Status `200`, `500` | [Source](../backend/routes/travel_invoices.js#L1378) |
| GET | `/api/travel/invoices/export/tally.xml` | Staff JWT |  | Status `200`, `500` | [Source](../backend/routes/travel_invoices.js#L1350) |
| GET | `/api/travel/invoices/gstr-3b` | Staff JWT |  | Query `format`, `month`, `subBrand`<br>Status `200`, `400`, `500` | [Source](../backend/routes/travel_invoices.js#L3500) |
| GET | `/api/travel/invoices/gstr1-export` | Staff JWT |  | Query `month`, `subBrand`<br>Status `200`, `500` | [Source](../backend/routes/travel_invoices.js#L787) |
| GET | `/api/travel/invoices/hsn-summary` | Staff JWT |  | Query `docType`, `format`, `month`, `subBrand`<br>Status `200`, `400`, `500` | [Source](../backend/routes/travel_invoices.js#L3193) |
| POST | `/api/travel/invoices/reconcile/excel-software` | Staff JWT |  | Query `subBrand`<br>Status `200`, `400`, `500`<br>Upload `file` | [Source](../backend/routes/travel_invoices.js#L580) |
| GET | `/api/travel/invoices/stats` | Staff JWT |  | Query `from`, `to`<br>Status `400`, `500` | [Source](../backend/routes/travel_invoices.js#L4146) |
| GET | `/api/travel/invoices/tax-summary` | Staff JWT |  | Query `currency`, `from`, `subBrand`, `to`<br>Status `200`, `400`, `500` | [Source](../backend/routes/travel_invoices.js#L3924) |
| GET | `/api/travel/invoices/tcs/27eq` | Staff JWT |  | Query `format`, `fy`, `quarter`<br>Status `200`, `500` | [Source](../backend/routes/travel_invoices.js#L2099) |
| GET | `/api/travel/invoices/tds-register` | Staff JWT | TDS register / Form 26Q export (G031 / FR-3.4.6) | Query `format`, `fy`, `section`<br>Status `400`, `500` | [Source](../backend/routes/travel_invoice_ledgers.js#L260) |

## api/travel/item-types

| Method | Path | Access | Contract | Handler details | Source |
| --- | --- | --- | --- | --- | --- |
| GET | `/api/travel/item-types` | Staff JWT |  | Query `active`, `subBrand`<br>Status `500` | [Source](../backend/routes/travel_item_types.js#L38) |
| POST | `/api/travel/item-types` | Staff JWT |  | Body `label`, `subBrand`<br>Status `201`, `400`, `403`, `409`, `500` | [Source](../backend/routes/travel_item_types.js#L68) |
| DELETE | `/api/travel/item-types/{id}` | Staff JWT |  | Status `204`, `400`, `404`, `500` | [Source](../backend/routes/travel_item_types.js#L127) |

## api/travel/itineraries

| Method | Path | Access | Contract | Handler details | Source |
| --- | --- | --- | --- | --- | --- |
| GET | `/api/travel/itineraries` | Staff JWT | [TRAVEL] List itineraries | Query `contact`, `contactId`, `destination`, `fields`, `from`, `limit`, `offset`, `q`, `search`, `sortDirection`, `sortKey`, `status`, `subBrand`, `to`<br>Status `400`, `500` | [Source](../backend/routes/travel_itineraries.js#L731) |
| POST | `/api/travel/itineraries` | Staff JWT | [TRAVEL] Create an itinerary | Body `clonedFromTemplateId`, `contactId`, `currency`, `destination`, `endDate`, `items`, `leadId`, `pax`, `pricingJson`, `productTier`, `shareToken`, `startDate`, `status`, `subBrand`, `totalAmount`<br>Status `201`, `400`, `403`, `404`, `409`, `500` | [Source](../backend/routes/travel_itineraries.js#L1026) |
| DELETE | `/api/travel/itineraries/{id}` | Staff JWT |  | Status `400`, `404`, `500` | [Source](../backend/routes/travel_itineraries.js#L2922) |
| GET | `/api/travel/itineraries/{id}` | Staff JWT | [TRAVEL] Get an itinerary | Status `400`, `403`, `404`, `500` | [Source](../backend/routes/travel_itineraries.js#L2374) |
| PATCH | `/api/travel/itineraries/{id}` | Staff JWT | [TRAVEL] Partial-update an itinerary | Body `cancellationPolicyId`, `clonedFromTemplateId`, `currency`, `destination`, `endDate`, `exclusions`, `inclusions`, `introText`, `moneyEnabled`, `otherDetails`, `pax`, `pdfTemplateId`, `pdfUrl`, `pricingJson`, `shareExpiresAt`, `shareToken`, `startDate`, `staticPageText`, `status`, `templateData`, `termsText`, `title`, `totalAmount`<br>Status `400`, `403`, `404`, `409`, `500` | [Source](../backend/routes/travel_itineraries.js#L2682) |
| PUT | `/api/travel/itineraries/{id}` | Staff JWT | [TRAVEL] Replace an itinerary | Body `currency`, `destination`, `endDate`, `items`, `pricingJson`, `startDate`, `totalAmount`<br>Status `201`, `400`, `403`, `404`, `500` | [Source](../backend/routes/travel_itineraries.js#L5280) |
| POST | `/api/travel/itineraries/{id}/accept` | Staff JWT | [TRAVEL] Mark an itinerary as accepted by the lead | Status `409`, `500` | [Source](../backend/routes/travel_itineraries.js#L4346) |
| POST | `/api/travel/itineraries/{id}/add-to-catalogue` | Staff JWT |  | Status `400`, `401`, `404`, `500` | [Source](../backend/routes/travel_itineraries.js#L5920) |
| PATCH | `/api/travel/itineraries/{id}/cancellation` | Staff JWT |  | Body `decision`, `note`<br>Status `400`, `403`, `404`, `409`, `500` | [Source](../backend/routes/travel_itineraries.js#L2519) |
| POST | `/api/travel/itineraries/{id}/clone-day` | Staff JWT |  | Body `sourceDayOffset`, `sourceItineraryId`, `targetDayOffset`<br>Status `201`, `400`, `403`, `404`, `500` | [Source](../backend/routes/travel_itineraries.js#L7609) |
| GET | `/api/travel/itineraries/{id}/cost-breakdown.csv` | Staff JWT |  | Query `tripStart`<br>Status `404`, `500` | [Source](../backend/routes/travel_itineraries.js#L8063) |
| DELETE | `/api/travel/itineraries/{id}/cover-image` | Staff JWT |  | Status `500` | [Source](../backend/routes/travel_itineraries.js#L5844) |
| POST | `/api/travel/itineraries/{id}/cover-image` | Staff JWT |  | Status `201`, `400`, `500`<br>Upload `file` | [Source](../backend/routes/travel_itineraries.js#L5796) |
| GET | `/api/travel/itineraries/{id}/day-costs` | Staff JWT |  | Query `tripStart`<br>Status `404`, `500` | [Source](../backend/routes/travel_itineraries.js#L7508) |
| POST | `/api/travel/itineraries/{id}/draft/regen` | Staff JWT |  | Status `201`, `404`, `500` | [Source](../backend/routes/travel_itineraries.js#L4956) |
| POST | `/api/travel/itineraries/{id}/duplicate` | Staff JWT |  | Body `destination`<br>Status `201`, `400`, `403`, `404`, `500` | [Source](../backend/routes/travel_itineraries.js#L4123) |
| POST | `/api/travel/itineraries/{id}/extract-to-tmc-catalogue` | Staff JWT |  | Status `404`, `500`, `502` | [Source](../backend/routes/travel_itineraries.js#L6067) |
| POST | `/api/travel/itineraries/{id}/items` | Staff JWT | [TRAVEL] Add an item (flight / hotel / activity) to an itinerary | Body `dayNumber`, `description`, `detailsJson`, `direction`, `draftedByAi`, `endTime`, `gstAmount`, `itemType`, `latitude`, `locationName`, `longitude`, `markup`, `position`, `quantity`, `startTime`, `supplierId`, `unit`, `unitCost`<br>Status `201`, `400`, `500` | [Source](../backend/routes/travel_itineraries.js#L3697) |
| DELETE | `/api/travel/itineraries/{id}/items/{itemId}` | Staff JWT | [TRAVEL] Remove an itinerary item | Status `400`, `404`, `500` | [Source](../backend/routes/travel_itineraries.js#L3953) |
| PATCH | `/api/travel/itineraries/{id}/items/{itemId}` | Staff JWT | [TRAVEL] Update an itinerary item | Body `dayNumber`, `description`, `detailsJson`, `direction`, `endTime`, `gstAmount`, `itemType`, `latitude`, `locationName`, `longitude`, `markup`, `position`, `quantity`, `startTime`, `supplierId`, `totalPrice`, `unit`, `unitCost`<br>Status `400`, `404`, `500` | [Source](../backend/routes/travel_itineraries.js#L3815) |
| POST | `/api/travel/itineraries/{id}/items/{itemId}/duplicate` | Staff JWT |  | Body `description`<br>Status `201`, `400`, `404`, `500` | [Source](../backend/routes/travel_itineraries.js#L4007) |
| POST | `/api/travel/itineraries/{id}/items/bulk-delete` | Staff JWT |  | Body `itemIds`<br>Status `400`, `500` | [Source](../backend/routes/travel_itineraries.js#L3161) |
| POST | `/api/travel/itineraries/{id}/items/bulk-reorder` | Staff JWT |  | Body `updates`<br>Status `400`, `500` | [Source](../backend/routes/travel_itineraries.js#L3010) |
| POST | `/api/travel/itineraries/{id}/items/preview-pricing` | Staff JWT |  | Body `itemType`, `routeOrSku`, `supplierId`, `tripDate`<br>Status `400`, `500` | [Source](../backend/routes/travel_itineraries.js#L3467) |
| GET | `/api/travel/itineraries/{id}/items/search` | Staff JWT |  | Query `dayOffset`, `itemType`, `q`<br>Status `400`, `500` | [Source](../backend/routes/travel_itineraries.js#L3284) |
| GET | `/api/travel/itineraries/{id}/pdf` | Staff JWT | [TRAVEL] Download branded PDF | Header `user-agent`<br>Status `404`, `500` | [Source](../backend/routes/travel_itineraries.js#L5671) |
| POST | `/api/travel/itineraries/{id}/record-advance-payment` | Staff JWT |  | Body `amount`, `paymentMethod`, `paymentReference`<br>Status `201`, `400`, `404`, `409`, `500` | [Source](../backend/routes/travel_itineraries.js#L6375) |
| POST | `/api/travel/itineraries/{id}/record-balance-payment` | Staff JWT |  | Body `amount`, `paymentMethod`, `paymentReference`<br>Status `201`, `400`, `404`, `409`, `500` | [Source](../backend/routes/travel_itineraries.js#L6682) |
| POST | `/api/travel/itineraries/{id}/reject` | Staff JWT | [TRAVEL] Mark an itinerary as rejected | Body `reason`<br>Status `409`, `500` | [Source](../backend/routes/travel_itineraries.js#L5050) |
| POST | `/api/travel/itineraries/{id}/save-as-template` | Staff JWT |  | Status `201`, `404`, `500` | [Source](../backend/routes/travel_itineraries.js#L5110) |
| POST | `/api/travel/itineraries/{id}/share` | Staff JWT | [TRAVEL] Generate a public share-token URL + WhatsApp/email | Body `channel`, `expiryDays`<br>Header `origin`, `user-agent`<br>Status `404`, `409`, `500` | [Source](../backend/routes/travel_itineraries.js#L5390) |
| POST | `/api/travel/itineraries/{id}/share/revoke` | Staff JWT |  | Status `404`, `409`, `500` | [Source](../backend/routes/travel_itineraries.js#L5616) |
| GET | `/api/travel/itineraries/{id}/static-page-preview` | Staff JWT |  | Status `500` | [Source](../backend/routes/travel_itineraries.js#L5766) |
| GET | `/api/travel/itineraries/{id}/supplier-rollup` | Staff JWT |  | Status `500` | [Source](../backend/routes/travel_itineraries.js#L7760) |
| GET | `/api/travel/itineraries/{id}/template-schema` | Staff JWT |  | Status `500` | [Source](../backend/routes/travel_itineraries.js#L5872) |
| GET | `/api/travel/itineraries/{id}/totals` | Staff JWT |  | Query `itemType`<br>Status `400`, `404`, `500` | [Source](../backend/routes/travel_itineraries.js#L8246) |
| GET | `/api/travel/itineraries/{id}/versions` | Staff JWT |  | Status `404`, `500` | [Source](../backend/routes/travel_itineraries.js#L7944) |
| POST | `/api/travel/itineraries/build` | Staff JWT |  | Status `201`, `400`, `403`, `404`, `500` | [Source](../backend/routes/travel_itineraries.js#L897) |
| GET | `/api/travel/itineraries/by-month` | Staff JWT |  | Query `from`, `limit`, `offset`, `orderBy`, `status`, `to`<br>Status `400`, `500` | [Source](../backend/routes/travel_itineraries.js#L1369) |
| GET | `/api/travel/itineraries/by-quarter` | Staff JWT |  | Query `from`, `limit`, `offset`, `orderBy`, `status`, `to`<br>Status `400`, `500` | [Source](../backend/routes/travel_itineraries.js#L1643) |
| GET | `/api/travel/itineraries/by-year` | Staff JWT |  | Query `from`, `limit`, `offset`, `orderBy`, `status`, `to`<br>Status `400`, `500` | [Source](../backend/routes/travel_itineraries.js#L1913) |
| POST | `/api/travel/itineraries/from-suggestion` | Staff JWT |  | Body `contactId`, `destination`, `startDate`, `subBrand`, `suggestionJson`<br>Status `201`, `400`, `403`, `404`, `500` | [Source](../backend/routes/travel_itineraries.js#L8448) |
| GET | `/api/travel/itineraries/public/{shareToken}` | Route-level | [TRAVEL][PUBLIC] Public itinerary view (share-token gated) | Header `user-agent`<br>Status `400`, `404`, `410`, `500` | [Source](../backend/routes/travel_itineraries.js#L6170) |
| POST | `/api/travel/itineraries/public/{shareToken}/create-payment-order` | Route-level | [TRAVEL][PUBLIC] Create a Razorpay/Stripe payment order from public share | Body `itineraryItemId`, `kind`<br>Status `400`, `404`, `409`, `500`, `502`, `503` | [Source](../backend/routes/travel_itineraries.js#L7002) |
| POST | `/api/travel/itineraries/public/{shareToken}/preferred-dates` | Route-level |  | Status `400`, `404`, `409`, `410`, `500` | [Source](../backend/routes/travel_itineraries.js#L6299) |
| GET | `/api/travel/itineraries/public/{shareToken}/receipt` | Route-level |  | Status `400`, `404`, `409`, `500` | [Source](../backend/routes/travel_itineraries.js#L7361) |
| POST | `/api/travel/itineraries/public/{shareToken}/record-advance-payment` | Route-level |  | Body `amount`, `paymentReference`<br>Status `201`, `400`, `404`, `409`, `500` | [Source](../backend/routes/travel_itineraries.js#L6520) |
| POST | `/api/travel/itineraries/public/{shareToken}/record-balance-payment` | Route-level |  | Body `amount`, `paymentReference`<br>Status `201`, `400`, `404`, `409`, `500` | [Source](../backend/routes/travel_itineraries.js#L6834) |
| POST | `/api/travel/itineraries/public/{shareToken}/verify-payment` | Route-level | [TRAVEL][PUBLIC] Verify payment callback signature | Body `itineraryItemId`, `kind`, `razorpay_order_id`, `razorpay_payment_id`, `razorpay_signature`<br>Header `content-type`, `origin`<br>Status `201`, `400`, `404`, `409`, `500`, `502`, `503` | [Source](../backend/routes/travel_itineraries.js#L7085) |
| GET | `/api/travel/itineraries/stats` | Staff JWT |  | Query `from`, `to`<br>Status `400`, `500` | [Source](../backend/routes/travel_itineraries.js#L2150) |
| POST | `/api/travel/itineraries/suggest` | Staff JWT |  | Body `budgetPerPax`, `budgetTier`, `days`, `departureCity`, `destination`, `interests`, `pace`, `subBrand`, `transportPreference`, `travellerProfile`<br>Status `200`, `400`, `403`, `429`, `500` | [Source](../backend/routes/travel_itineraries.js#L4776) |

## api/travel/itinerary-templates

| Method | Path | Access | Contract | Handler details | Source |
| --- | --- | --- | --- | --- | --- |
| GET | `/api/travel/itinerary-templates` | Staff JWT | [TRAVEL] List itinerary templates | Query `budgetTier`, `category`, `destinationName`, `includeAllVersions`, `includeArchived`, `isActive`, `isPdfTemplate`, `limit`, `offset`, `subBrand`<br>Status `403`, `500` | [Source](../backend/routes/travel_itinerary_templates.js#L1100) |
| POST | `/api/travel/itinerary-templates` | Staff JWT |  | Status `201`, `400`, `403`, `500` | [Source](../backend/routes/travel_itinerary_templates.js#L1214) |
| DELETE | `/api/travel/itinerary-templates/{id}` | Staff JWT | Delete an itinerary template | Status `400`, `403`, `404`, `500` | [Source](../backend/routes/travel_itinerary_templates.js#L2723) |
| GET | `/api/travel/itinerary-templates/{id}` | Staff JWT |  | Status `400`, `403`, `404`, `500` | [Source](../backend/routes/travel_itinerary_templates.js#L2344) |
| PATCH | `/api/travel/itinerary-templates/{id}` | Staff JWT | Update an itinerary template | Status `400`, `403`, `404`, `500` | [Source](../backend/routes/travel_itinerary_templates.js#L2405) |
| POST | `/api/travel/itinerary-templates/{id}/archive` | Staff JWT | Archive an itinerary template | Status `400`, `403`, `404`, `500` | [Source](../backend/routes/travel_itinerary_templates.js#L2610) |
| DELETE | `/api/travel/itinerary-templates/{id}/html-template` | Staff JWT |  | Status `400`, `404`, `500` | [Source](../backend/routes/travel_itinerary_templates.js#L1047) |
| GET | `/api/travel/itinerary-templates/{id}/html-template` | Staff JWT |  | Status `400`, `404`, `500` | [Source](../backend/routes/travel_itinerary_templates.js#L913) |
| PUT | `/api/travel/itinerary-templates/{id}/html-template` | Staff JWT |  | Status `400`, `404`, `409`, `500` | [Source](../backend/routes/travel_itinerary_templates.js#L956) |
| GET | `/api/travel/itinerary-templates/{id}/pdf-pages` | Staff JWT |  | Status `400`, `404`, `500` | [Source](../backend/routes/travel_itinerary_templates.js#L767) |
| POST | `/api/travel/itinerary-templates/{id}/propose-html-template` | Staff JWT |  | Status `400`, `404`, `500`, `502` | [Source](../backend/routes/travel_itinerary_templates.js#L852) |
| POST | `/api/travel/itinerary-templates/{id}/restore` | Staff JWT | Restore an archived itinerary template | Status `400`, `403`, `404`, `500` | [Source](../backend/routes/travel_itinerary_templates.js#L2669) |
| GET | `/api/travel/itinerary-templates/analytics.csv` | Staff JWT | Itinerary-template analytics CSV | Query `includeAllVersions`, `includeArchived`, `isActive`<br>Status `500` | [Source](../backend/routes/travel_itinerary_templates.js#L2212) |
| POST | `/api/travel/itinerary-templates/analyze-pdf` | Staff JWT |  | Body `pdfTemplateUrl`<br>Status `400`, `500`, `502` | [Source](../backend/routes/travel_itinerary_templates.js#L634) |
| POST | `/api/travel/itinerary-templates/analyze-structure` | Staff JWT |  | Body `pdfTemplateUrl`<br>Status `400`, `500`, `502` | [Source](../backend/routes/travel_itinerary_templates.js#L692) |
| GET | `/api/travel/itinerary-templates/by-month` | Staff JWT | Per-month template-usage rollup | Query `from`, `limit`, `offset`, `orderBy`, `to`<br>Status `400`, `500` | [Source](../backend/routes/travel_itinerary_templates.js#L1796) |
| GET | `/api/travel/itinerary-templates/by-quarter` | Staff JWT | Per-quarter template-usage rollup | Query `from`, `limit`, `offset`, `orderBy`, `to`<br>Status `400`, `500` | [Source](../backend/routes/travel_itinerary_templates.js#L2002) |
| GET | `/api/travel/itinerary-templates/by-year` | Staff JWT | Per-year template-usage rollup | Query `from`, `limit`, `offset`, `orderBy`, `to`<br>Status `400`, `500` | [Source](../backend/routes/travel_itinerary_templates.js#L1592) |
| GET | `/api/travel/itinerary-templates/stats` | Staff JWT | Itinerary-template KPIs | Query `from`, `to`<br>Status `400`, `500` | [Source](../backend/routes/travel_itinerary_templates.js#L1362) |
| POST | `/api/travel/itinerary-templates/upload-image` | Staff JWT |  | Status `201`, `400`, `500`<br>Upload `file` | [Source](../backend/routes/travel_itinerary_templates.js#L433) |
| POST | `/api/travel/itinerary-templates/upload-pdf` | Staff JWT |  | Status `201`, `400`, `500`<br>Upload `file` | [Source](../backend/routes/travel_itinerary_templates.js#L599) |

## api/travel/knowledge-base

| Method | Path | Access | Contract | Handler details | Source |
| --- | --- | --- | --- | --- | --- |
| GET | `/api/travel/knowledge-base/browse` | Staff JWT |  | Query `parentId`<br>Status `401`, `500` | [Source](../backend/routes/travel_knowledge_base.js#L770) |
| GET | `/api/travel/knowledge-base/config` | Staff JWT |  | Status `500` | [Source](../backend/routes/travel_knowledge_base.js#L71) |
| POST | `/api/travel/knowledge-base/config` | Staff JWT |  | Body `rootFolderId`<br>Status `500` | [Source](../backend/routes/travel_knowledge_base.js#L91) |
| GET | `/api/travel/knowledge-base/files` | Staff JWT |  | Query `limit`, `offset`, `subBrand`<br>Status `500` | [Source](../backend/routes/travel_knowledge_base.js#L447) |
| DELETE | `/api/travel/knowledge-base/files/{id}` | Staff JWT |  | Status `400`, `403`, `404`, `500` | [Source](../backend/routes/travel_knowledge_base.js#L478) |
| POST | `/api/travel/knowledge-base/files/bulk-delete` | Staff JWT |  | Body `ids`<br>Status `400`, `403`, `404`, `500` | [Source](../backend/routes/travel_knowledge_base.js#L516) |
| GET | `/api/travel/knowledge-base/folders` | Staff JWT |  | Query `parentId`<br>Status `401`, `500` | [Source](../backend/routes/travel_knowledge_base.js#L744) |
| GET | `/api/travel/knowledge-base/jobs` | Staff JWT |  | Query `limit`, `offset`<br>Status `500` | [Source](../backend/routes/travel_knowledge_base.js#L379) |
| GET | `/api/travel/knowledge-base/jobs/{jobId}` | Staff JWT |  | Status `400`, `404`, `500` | [Source](../backend/routes/travel_knowledge_base.js#L265) |
| POST | `/api/travel/knowledge-base/jobs/bulk-delete` | Staff JWT |  | Body `ids`<br>Status `400`, `404`, `409`, `500` | [Source](../backend/routes/travel_knowledge_base.js#L405) |
| GET | `/api/travel/knowledge-base/oauth/auth-url` | Staff JWT |  | Header `origin`, `referer`<br>Status `500`, `503` | [Source](../backend/routes/travel_knowledge_base.js#L588) |
| GET | `/api/travel/knowledge-base/oauth/callback` | Route-level |  | Query `code`, `error`, `state` | [Source](../backend/routes/travel_knowledge_base.js#L678) |
| POST | `/api/travel/knowledge-base/oauth/disconnect` | Staff JWT |  | Status `500` | [Source](../backend/routes/travel_knowledge_base.js#L725) |
| POST | `/api/travel/knowledge-base/oauth/exchange` | Staff JWT |  | Body `code`, `error`, `state`<br>Status `400`, `500` | [Source](../backend/routes/travel_knowledge_base.js#L703) |
| GET | `/api/travel/knowledge-base/oauth/status` | Staff JWT |  | Status `500` | [Source](../backend/routes/travel_knowledge_base.js#L561) |
| GET | `/api/travel/knowledge-base/status` | Staff JWT |  | Status `500` | [Source](../backend/routes/travel_knowledge_base.js#L346) |
| POST | `/api/travel/knowledge-base/sync` | Staff JWT |  | Body `rootFolderId`<br>Status `201`, `400`, `500` | [Source](../backend/routes/travel_knowledge_base.js#L112) |
| POST | `/api/travel/knowledge-base/sync/{jobId}/stop` | Staff JWT |  | Status `400`, `404`, `500` | [Source](../backend/routes/travel_knowledge_base.js#L288) |
| POST | `/api/travel/knowledge-base/sync/jobs` | Staff JWT |  | Body `rootFolderId`<br>Status `202`, `400`, `500`, `503` | [Source](../backend/routes/travel_knowledge_base.js#L144) |
| POST | `/api/travel/knowledge-base/sync/stop-all` | Staff JWT |  | Status `500` | [Source](../backend/routes/travel_knowledge_base.js#L319) |
| POST | `/api/travel/knowledge-base/sync/wipe-and-resync` | Staff JWT |  | Body `rootFolderId`<br>Status `202`, `400`, `500`, `503` | [Source](../backend/routes/travel_knowledge_base.js#L197) |
| DELETE | `/api/travel/knowledge-base/tmc-catalogue/drive-files/{fileId}` | Staff JWT |  | Status `400`, `401`, `403`, `500` | [Source](../backend/routes/travel_knowledge_base.js#L844) |
| GET | `/api/travel/knowledge-base/tmc-catalogue/drive-files/{fileId}/thumbnail` | Staff JWT |  | Status `404` | [Source](../backend/routes/travel_knowledge_base.js#L820) |
| POST | `/api/travel/knowledge-base/tmc-catalogue/upload` | Staff JWT |  | Status `201`, `400`, `401`, `500`<br>Upload `file` | [Source](../backend/routes/travel_knowledge_base.js#L794) |

## api/travel/markup-rules

| Method | Path | Access | Contract | Handler details | Source |
| --- | --- | --- | --- | --- | --- |
| GET | `/api/travel/markup-rules` | Staff JWT |  | Query `active`, `limit`, `offset`, `scope`, `subBrand`<br>Status `500` | [Source](../backend/routes/travel_pricing.js#L269) |
| POST | `/api/travel/markup-rules` | Staff JWT |  | Body `markupFlat`, `markupPct`, `matchKeyJson`, `minPax`, `ownerUserId`, `priority`, `scope`, `subBrand`<br>Status `201`, `400`, `403`, `500` | [Source](../backend/routes/travel_pricing.js#L307) |
| DELETE | `/api/travel/markup-rules/{id}` | Staff JWT |  | Status `400`, `404`, `500` | [Source](../backend/routes/travel_pricing.js#L452) |
| GET | `/api/travel/markup-rules/{id}` | Staff JWT |  | Status `400`, `404`, `500` | [Source](../backend/routes/travel_pricing.js#L378) |
| PATCH | `/api/travel/markup-rules/{id}` | Staff JWT |  | Body `isActive`, `markupFlat`, `markupPct`, `matchKeyJson`, `minPax`, `priority`, `scope`<br>Status `400`, `404`, `500` | [Source](../backend/routes/travel_pricing.js#L393) |
| GET | `/api/travel/markup-rules/export.csv` | Staff JWT |  | Query `scope`, `subBrand`<br>Status `400`, `500` | [Source](../backend/routes/travel_csv_io.js#L1047) |
| GET | `/api/travel/markup-rules/import-template` | Staff JWT |  | Query `format`<br>Status `400`, `500` | [Source](../backend/routes/travel_csv_io.js#L1008) |
| POST | `/api/travel/markup-rules/import.csv` | Staff JWT |  | Query `errorReport`<br>Status `400`, `413`, `500`<br>Upload `file` | [Source](../backend/routes/travel_csv_io.js#L1087) |

## api/travel/meeting-forms

| Method | Path | Access | Contract | Handler details | Source |
| --- | --- | --- | --- | --- | --- |
| GET | `/api/travel/meeting-forms` | Staff JWT |  |  | [Source](../backend/routes/travel_meeting_forms.js#L871) |
| POST | `/api/travel/meeting-forms` | Staff JWT |  | Status `201` | [Source](../backend/routes/travel_meeting_forms.js#L933) |
| DELETE | `/api/travel/meeting-forms/{id}` | Staff JWT |  | Status `404`, `409` | [Source](../backend/routes/travel_meeting_forms.js#L990) |
| GET | `/api/travel/meeting-forms/{id}` | Staff JWT |  | Status `404` | [Source](../backend/routes/travel_meeting_forms.js#L1026) |
| PUT | `/api/travel/meeting-forms/{id}` | Staff JWT |  | Status `404` | [Source](../backend/routes/travel_meeting_forms.js#L1032) |
| GET | `/api/travel/meeting-forms/{id}/bookings` | Staff JWT |  | Query `page`, `pageSize`<br>Status `400`, `404` | [Source](../backend/routes/travel_meeting_forms.js#L1057) |
| DELETE | `/api/travel/meeting-forms/{id}/bookings/{bookingId}` | Staff JWT |  | Status `404` | [Source](../backend/routes/travel_meeting_forms.js#L1080) |
| POST | `/api/travel/meeting-forms/{id}/bookings/{bookingId}/resend-confirmation` | Staff JWT |  | Status `404`, `409`, `502` | [Source](../backend/routes/travel_meeting_forms.js#L1110) |
| POST | `/api/travel/meeting-forms/{id}/bookings/{bookingId}/retry-calendar` | Staff JWT |  | Status `409` | [Source](../backend/routes/travel_meeting_forms.js#L1096) |
| DELETE | `/api/travel/meeting-forms/{id}/email-logo` | Staff JWT |  | Status `404` | [Source](../backend/routes/travel_meeting_forms.js#L977) |
| POST | `/api/travel/meeting-forms/{id}/email-logo` | Staff JWT |  | Status `201`, `400`, `404` | [Source](../backend/routes/travel_meeting_forms.js#L950) |
| POST | `/api/travel/meeting-forms/{id}/rotate-api-key` | Staff JWT |  | Status `404` | [Source](../backend/routes/travel_meeting_forms.js#L1048) |
| GET | `/api/travel/meeting-forms/hosts` | Staff JWT |  |  | [Source](../backend/routes/travel_meeting_forms.js#L880) |
| GET | `/api/travel/meeting-forms/public/{publicKey}` | Route-level |  | Status `404` | [Source](../backend/routes/travel_meeting_forms.js#L1126) |
| GET | `/api/travel/meeting-forms/public/{publicKey}/availability` | Route-level |  | Query `days`, `start`<br>Status `400`, `404`, `409` | [Source](../backend/routes/travel_meeting_forms.js#L1132) |
| POST | `/api/travel/meeting-forms/public/{publicKey}/book` | Route-level |  | Body `contactEmail`, `email`<br>Header `idempotency-key`<br>Status `200`, `201`, `400`, `403`, `409` | [Source](../backend/routes/travel_meeting_forms.js#L1205) |
| GET | `/api/travel/meeting-forms/public/{publicKey}/bookings/{confirmationToken}` | Route-level |  | Status `404` | [Source](../backend/routes/travel_meeting_forms.js#L1366) |
| GET | `/api/travel/meeting-forms/public/{publicKey}/bookings/{confirmationToken}/calendar.ics` | Route-level |  | Status `404` | [Source](../backend/routes/travel_meeting_forms.js#L1374) |
| POST | `/api/travel/meeting-forms/public/{publicKey}/external-bookings` | Route-level |  | Body `contactEmail`, `email`<br>Header `idempotency-key`<br>Status `200`, `201`, `403`, `409` | [Source](../backend/routes/travel_meeting_forms.js#L1166) |
| POST | `/api/travel/meeting-forms/public/{publicKey}/validate-slot` | Route-level |  | Status `400`, `403` | [Source](../backend/routes/travel_meeting_forms.js#L1147) |
| GET | `/api/travel/meeting-forms/zoom-config` | Staff JWT |  |  | [Source](../backend/routes/travel_meeting_forms.js#L897) |
| PUT | `/api/travel/meeting-forms/zoom-config` | Staff JWT |  | Body `accountId`, `clientId`, `clientSecret`, `zoomHostUserId` | [Source](../backend/routes/travel_meeting_forms.js#L905) |
| POST | `/api/travel/meeting-forms/zoom-config/disconnect` | Staff JWT |  | Status `409` | [Source](../backend/routes/travel_meeting_forms.js#L921) |

## api/travel/passport

| Method | Path | Access | Contract | Handler details | Source |
| --- | --- | --- | --- | --- | --- |
| POST | `/api/travel/passport/bulk-upload` | Staff JWT |  | Status `400`, `500` | [Source](../backend/routes/travel_passport.js#L853) |
| GET | `/api/travel/passport/contact-search` | Staff JWT |  | Query `limit`, `q`<br>Status `500` | [Source](../backend/routes/travel_passport.js#L816) |
| POST | `/api/travel/passport/customer-travellers/{id}/assign-contact` | Staff JWT |  | Body `contactId`, `relationship`<br>Status `400`, `404`, `409`, `500` | [Source](../backend/routes/travel_passport.js#L1449) |
| DELETE | `/api/travel/passport/customer-travellers/{id}/passport-extraction` | Staff JWT |  | Status `500` | [Source](../backend/routes/travel_passport.js#L1629) |
| POST | `/api/travel/passport/customer-travellers/{id}/passport-verify` | Staff JWT |  | Body `approved`, `editedFields`, `reason`<br>Status `400`, `409`, `422`, `500` | [Source](../backend/routes/travel_passport.js#L1514) |
| GET | `/api/travel/passport/customer-travellers/{id}/view-url` | Staff JWT |  | Status `500` | [Source](../backend/routes/travel_passport.js#L1431) |
| DELETE | `/api/travel/passport/participants/{id}/passport-extraction` | Staff JWT |  | Status `500` | [Source](../backend/routes/travel_passport.js#L1331) |
| POST | `/api/travel/passport/participants/{id}/passport-upload` | Staff JWT |  | Status `201`, `400`, `500`, `503` | [Source](../backend/routes/travel_passport.js#L631) |
| POST | `/api/travel/passport/participants/{id}/passport-verify` | Staff JWT |  | Body `approved`, `editedFields`, `reason`<br>Status `400`, `409`, `422`, `500` | [Source](../backend/routes/travel_passport.js#L1175) |
| POST | `/api/travel/passport/participants/{id}/requeue-registration-docs` | Staff JWT |  | Status `404`, `409`, `422`, `500` | [Source](../backend/routes/travel_passport.js#L1039) |
| GET | `/api/travel/passport/participants/{id}/view-url` | Staff JWT |  | Status `500` | [Source](../backend/routes/travel_passport.js#L1412) |
| GET | `/api/travel/passport/passport-list` | Staff JWT |  | Query `page`, `pageSize`, `q`, `source`, `status`<br>Status `500` | [Source](../backend/routes/travel_passport.js#L782) |
| GET | `/api/travel/passport/verification-queue` | Staff JWT |  | Status `500` | [Source](../backend/routes/travel_passport.js#L931) |

## api/travel/payable-batches

| Method | Path | Access | Contract | Handler details | Source |
| --- | --- | --- | --- | --- | --- |
| GET | `/api/travel/payable-batches` | Staff JWT | List supplier-payable batches | Query `limit`, `offset`, `status`<br>Status `500` | [Source](../backend/routes/travel_payable_batches.js#L145) |
| POST | `/api/travel/payable-batches` | Staff JWT | Create a draft batch from a set of payable IDs (ADMIN/MANAGER) | Body `bankAccount`, `notes`, `payableIds`, `paymentMethod`, `scheduledFor`<br>Status `201`, `403`, `404`, `409`, `500` | [Source](../backend/routes/travel_payable_batches.js#L181) |
| GET | `/api/travel/payable-batches/{id}` | Staff JWT | Read a payable batch with linked payables | Status `500` | [Source](../backend/routes/travel_payable_batches.js#L282) |
| PUT | `/api/travel/payable-batches/{id}` | Staff JWT | Update a draft batch (ADMIN/MANAGER) | Body `bankAccount`, `notes`, `paymentMethod`, `scheduledFor`<br>Status `400`, `409`, `500` | [Source](../backend/routes/travel_payable_batches.js#L309) |
| POST | `/api/travel/payable-batches/{id}/add-payable` | Staff JWT | Attach a payable to a draft batch | Body `payableId`<br>Status `400`, `403`, `404`, `409`, `500` | [Source](../backend/routes/travel_payable_batches.js#L359) |
| POST | `/api/travel/payable-batches/{id}/approve` | Staff JWT | Approve a draft batch (ADMIN) |  | [Source](../backend/routes/travel_payable_batches.js#L503) |
| POST | `/api/travel/payable-batches/{id}/cancel` | Staff JWT | Cancel the batch — releases children back to free payables (ADMIN) | Body `cancelReason`<br>Status `400`, `409`, `500` | [Source](../backend/routes/travel_payable_batches.js#L559) |
| GET | `/api/travel/payable-batches/{id}/payment-csv` | Staff JWT | Export the batch as a bank-friendly CSV (RFC 4180) | Status `500` | [Source](../backend/routes/travel_payable_batches.js#L624) |
| POST | `/api/travel/payable-batches/{id}/remove-payable` | Staff JWT | Detach a payable from a draft batch | Body `payableId`<br>Status `400`, `404`, `409`, `500` | [Source](../backend/routes/travel_payable_batches.js#L425) |
| POST | `/api/travel/payable-batches/{id}/send-to-bank` | Staff JWT | Mark the batch as sent to bank (ADMIN) |  | [Source](../backend/routes/travel_payable_batches.js#L511) |
| POST | `/api/travel/payable-batches/{id}/settle` | Staff JWT | Settle a sent batch — auto-flips every child payable to paid | Status `409`, `500` | [Source](../backend/routes/travel_payable_batches.js#L521) |

## api/travel/payables

| Method | Path | Access | Contract | Handler details | Source |
| --- | --- | --- | --- | --- | --- |
| GET | `/api/travel/payables` | Staff JWT |  | Query `dueAfter`, `dueBefore`, `limit`, `offset`, `status`, `subBrand`, `supplierCategory`<br>Status `500` | [Source](../backend/routes/travel_suppliers.js#L5038) |
| GET | `/api/travel/payables/aging` | Staff JWT |  | Query `asOf`, `subBrand`, `supplierCategory`<br>Status `400`, `500` | [Source](../backend/routes/travel_suppliers.js#L5262) |

## api/travel/payment-portal

| Method | Path | Access | Contract | Handler details | Source |
| --- | --- | --- | --- | --- | --- |
| POST | `/api/travel/payment-portal/confirm-razorpay` | Route-level |  | Body `razorpay_order_id`, `razorpay_payment_id`, `razorpay_signature`, `token`<br>Status `400`, `404`, `500`, `503` | [Source](../backend/routes/travel_payment_portal.js#L662) |
| POST | `/api/travel/payment-portal/create-order` | Route-level |  | Body `installmentId`, `token`<br>Status `400`, `404`, `409`, `500`, `503` | [Source](../backend/routes/travel_payment_portal.js#L475) |
| POST | `/api/travel/payment-portal/request-otp` | Route-level |  | Body `email`, `installmentId`, `tripId`<br>Status `400`, `500` | [Source](../backend/routes/travel_payment_portal.js#L402) |
| GET | `/api/travel/payment-portal/session/{token}` | Route-level |  | Status `403`, `410`, `500` | [Source](../backend/routes/travel_payment_portal.js#L375) |
| POST | `/api/travel/payment-portal/submit-bank-transfer` | Route-level |  | Body `installmentId`, `proofFileName`, `proofReference`, `token`<br>Status `400`, `404`, `409`, `500` | [Source](../backend/routes/travel_payment_portal.js#L599) |
| POST | `/api/travel/payment-portal/verify-otp` | Route-level |  | Body `code`, `email`, `installmentId`, `tripId`<br>Status `400`, `500` | [Source](../backend/routes/travel_payment_portal.js#L430) |

## api/travel/payment-schedules

| Method | Path | Access | Contract | Handler details | Source |
| --- | --- | --- | --- | --- | --- |
| POST | `/api/travel/payment-schedules/{scheduleId}/remind` | Staff JWT |  | Status `400`, `403`, `404`, `422`, `500` | [Source](../backend/routes/travel_invoices.js#L7346) |
| GET | `/api/travel/payment-schedules/upcoming` | Staff JWT |  | Query `allDates`, `limit`, `offset`, `overdueOnly`, `status`, `subBrand`, `within`<br>Status `500` | [Source](../backend/routes/travel_invoices.js#L7114) |

## api/travel/pois

| Method | Path | Access | Contract | Handler details | Source |
| --- | --- | --- | --- | --- | --- |
| GET | `/api/travel/pois` | Staff JWT | List points-of-interest | Query `category`, `destinationSlug`, `limit`, `offset`, `q`, `subBrand`<br>Status `400`, `500` | [Source](../backend/routes/travel_pois.js#L251) |
| POST | `/api/travel/pois` | Staff JWT | Submit a new POI | Query `force`<br>Status `201`, `409`, `500` | [Source](../backend/routes/travel_pois.js#L405) |
| POST | `/api/travel/pois/{id}/approve` | Staff JWT | Approve a pending POI (ADMIN) | Status `404`, `500` | [Source](../backend/routes/travel_pois.js#L583) |
| POST | `/api/travel/pois/{id}/reject` | Staff JWT | Reject a pending POI (ADMIN) | Status `404`, `500` | [Source](../backend/routes/travel_pois.js#L632) |
| GET | `/api/travel/pois/geocode` | Staff JWT |  | Query `lat`, `limit`, `lng`, `q`, `reverse`<br>Status `400`, `502` | [Source](../backend/routes/travel_pois.js#L539) |
| GET | `/api/travel/pois/pending` | Staff JWT | List POIs awaiting moderation (ADMIN) | Query `limit`, `offset`<br>Status `500` | [Source](../backend/routes/travel_pois.js#L487) |

## api/travel/pricing

| Method | Path | Access | Contract | Handler details | Source |
| --- | --- | --- | --- | --- | --- |
| GET | `/api/travel/pricing/by-month` | Staff JWT |  | Query `from`, `limit`, `offset`, `orderBy`, `to`<br>Status `400`, `500` | [Source](../backend/routes/travel_pricing.js#L717) |
| GET | `/api/travel/pricing/by-quarter` | Staff JWT |  | Query `from`, `limit`, `offset`, `orderBy`, `to`<br>Status `400`, `500` | [Source](../backend/routes/travel_pricing.js#L1133) |
| GET | `/api/travel/pricing/by-year` | Staff JWT |  | Query `from`, `limit`, `offset`, `orderBy`, `to`<br>Status `400`, `500` | [Source](../backend/routes/travel_pricing.js#L924) |
| POST | `/api/travel/pricing/quote` | Staff JWT | [TRAVEL] Compute a price quote (pure pricing engine) | Body `category`, `ownerUserId`, `paxCount`, `routeOrSku`, `subBrand`, `supplierId`, `tripDate`<br>Status `400`, `403`, `404`, `500` | [Source](../backend/routes/travel_pricing.js#L1281) |
| GET | `/api/travel/pricing/stats` | Staff JWT |  | Query `from`, `to`<br>Status `400`, `500` | [Source](../backend/routes/travel_pricing.js#L517) |

## api/travel/promotional-website

| Method | Path | Access | Contract | Handler details | Source |
| --- | --- | --- | --- | --- | --- |
| GET | `/api/travel/promotional-website` | Staff JWT |  |  | [Source](../backend/routes/travel_promotional_website.js#L110) |
| PUT | `/api/travel/promotional-website` | Staff JWT |  | Body `sftp`, `websiteUrl` | [Source](../backend/routes/travel_promotional_website.js#L125) |
| POST | `/api/travel/promotional-website/test` | Staff JWT |  | Body `sftp` | [Source](../backend/routes/travel_promotional_website.js#L176) |

## api/travel/purchase-orders

| Method | Path | Access | Contract | Handler details | Source |
| --- | --- | --- | --- | --- | --- |
| GET | `/api/travel/purchase-orders` | Staff JWT | List supplier purchase orders | Query `bookingId`, `limit`, `offset`, `status`, `supplierId`<br>Status `400`, `500` | [Source](../backend/routes/travel_purchase_orders.js#L194) |
| POST | `/api/travel/purchase-orders` | Staff JWT | Create a draft purchase order (ADMIN/MANAGER) | Body `bookingId`, `currency`, `notes`, `supplierId`<br>Status `201`, `400`, `403`, `404`, `409`, `500` | [Source](../backend/routes/travel_purchase_orders.js#L256) |
| GET | `/api/travel/purchase-orders/{id}` | Staff JWT | Read one PO with lines + supplier | Status `500` | [Source](../backend/routes/travel_purchase_orders.js#L320) |
| PUT | `/api/travel/purchase-orders/{id}` | Staff JWT | Update a draft PO (ADMIN/MANAGER) | Body `bookingId`, `currency`, `notes`<br>Status `400`, `409`, `500` | [Source](../backend/routes/travel_purchase_orders.js#L340) |
| POST | `/api/travel/purchase-orders/{id}/acknowledge` | Staff JWT | Transition PO sent → acknowledged |  | [Source](../backend/routes/travel_purchase_orders.js#L663) |
| POST | `/api/travel/purchase-orders/{id}/cancel` | Staff JWT | Cancel a PO (ADMIN) | Body `cancelReason`<br>Status `400`, `409`, `500` | [Source](../backend/routes/travel_purchase_orders.js#L733) |
| POST | `/api/travel/purchase-orders/{id}/fulfill` | Staff JWT | Transition PO acknowledged → fulfilled + auto-create payables (G037) | Status `409`, `500` | [Source](../backend/routes/travel_purchase_orders.js#L675) |
| POST | `/api/travel/purchase-orders/{id}/lines` | Staff JWT | Add a PO line item (ADMIN/MANAGER) | Body `bookingRef`, `description`, `lineType`, `pnr`, `quantity`, `sortOrder`, `unitPrice`<br>Status `201`, `400`, `409`, `500` | [Source](../backend/routes/travel_purchase_orders.js#L390) |
| DELETE | `/api/travel/purchase-orders/{id}/lines/{lineId}` | Staff JWT | Delete a PO line item (ADMIN/MANAGER) | Status `204`, `400`, `404`, `409`, `500` | [Source](../backend/routes/travel_purchase_orders.js#L528) |
| PUT | `/api/travel/purchase-orders/{id}/lines/{lineId}` | Staff JWT | Update a PO line item (ADMIN/MANAGER) | Body `bookingRef`, `description`, `lineType`, `pnr`, `quantity`, `sortOrder`, `unitPrice`<br>Status `400`, `404`, `409`, `500` | [Source](../backend/routes/travel_purchase_orders.js#L449) |
| GET | `/api/travel/purchase-orders/{id}/pdf` | Staff JWT | Render the PO as a PDF (G036) | Status `500` | [Source](../backend/routes/travel_purchase_orders.js#L776) |
| POST | `/api/travel/purchase-orders/{id}/send` | Staff JWT | Transition PO draft → sent | Body `overrideCreditLimit`<br>Status `409`, `500` | [Source](../backend/routes/travel_purchase_orders.js#L603) |

## api/travel/quote

| Method | Path | Access | Contract | Handler details | Source |
| --- | --- | --- | --- | --- | --- |
| POST | `/api/travel/quote/unified-search` | Staff JWT |  | Status `400`, `403`, `500` | [Source](../backend/routes/travel_quotes.js#L4966) |

## api/travel/quote-templates

| Method | Path | Access | Contract | Handler details | Source |
| --- | --- | --- | --- | --- | --- |
| GET | `/api/travel/quote-templates` | Staff JWT | List travel quote templates | Query `category`, `isActive`, `limit`, `offset`, `subBrand`<br>Status `403`, `500` | [Source](../backend/routes/travel_quote_templates.js#L163) |
| POST | `/api/travel/quote-templates` | Staff JWT | Create a quote template | Status `201`, `400`, `403`, `500` | [Source](../backend/routes/travel_quote_templates.js#L229) |
| DELETE | `/api/travel/quote-templates/{id}` | Staff JWT | Delete a quote template | Status `400`, `403`, `404`, `500` | [Source](../backend/routes/travel_quote_templates.js#L408) |
| GET | `/api/travel/quote-templates/{id}` | Staff JWT | Read one quote template | Status `400`, `403`, `404`, `500` | [Source](../backend/routes/travel_quote_templates.js#L292) |
| PATCH | `/api/travel/quote-templates/{id}` | Staff JWT | Update a quote template | Status `400`, `403`, `404`, `500` | [Source](../backend/routes/travel_quote_templates.js#L327) |
| POST | `/api/travel/quote-templates/{id}/apply` | Staff JWT | Apply a quote template into a TravelQuote | Body `quoteId`<br>Status `201`, `400`, `403`, `404`, `409`, `500` | [Source](../backend/routes/travel_quote_templates.js#L470) |
| POST | `/api/travel/quote-templates/generate` | Staff JWT |  | Body `category`, `currency`, `prompt`<br>Status `400`, `402`, `500`, `502` | [Source](../backend/routes/travel_quote_templates.js#L649) |

## api/travel/quotes

| Method | Path | Access | Contract | Handler details | Source |
| --- | --- | --- | --- | --- | --- |
| GET | `/api/travel/quotes` | Staff JWT | [TRAVEL] List quotes | Query `contactId`, `fields`, `limit`, `offset`, `status`, `subBrand`<br>Status `400`, `500` | [Source](../backend/routes/travel_quotes.js#L778) |
| POST | `/api/travel/quotes` | Staff JWT | [TRAVEL] Create a quote | Body `contactId`, `currency`, `gstTcsAmount`, `gstTcsPercent`, `quoteMode`, `status`, `subBrand`, `totalAmount`, `tripDate`, `validUntil`<br>Status `201`, `400`, `403`, `500` | [Source](../backend/routes/travel_quotes.js#L2743) |
| DELETE | `/api/travel/quotes/{id}` | Staff JWT |  | Status `204`, `400`, `403`, `404`, `500` | [Source](../backend/routes/travel_quotes.js#L3011) |
| GET | `/api/travel/quotes/{id}` | Staff JWT |  | Status `400`, `403`, `404`, `500` | [Source](../backend/routes/travel_quotes.js#L2697) |
| PUT | `/api/travel/quotes/{id}` | Staff JWT |  | Body `contactId`, `currency`, `gstTcsAmount`, `gstTcsPercent`, `status`, `subBrand`, `totalAmount`, `tripDate`, `validUntil`<br>Status `400`, `403`, `404`, `500` | [Source](../backend/routes/travel_quotes.js#L2884) |
| POST | `/api/travel/quotes/{id}/accept` | Staff JWT |  | Status `200`, `400`, `403`, `404`, `409`, `500` | [Source](../backend/routes/travel_quotes.js#L4074) |
| PUT | `/api/travel/quotes/{id}/assignment` | Staff JWT |  | Body `assignedToUserId`<br>Status `400`, `403`, `404`, `500` | [Source](../backend/routes/travel_quotes.js#L2620) |
| GET | `/api/travel/quotes/{id}/audit-trail` | Staff JWT |  | Query `limit`<br>Status `500` | [Source](../backend/routes/travel_quotes.js#L4777) |
| POST | `/api/travel/quotes/{id}/convert-to-invoice` | Staff JWT |  | Status `200`, `201`, `400`, `403`, `404`, `500` | [Source](../backend/routes/travel_quotes.js#L3841) |
| POST | `/api/travel/quotes/{id}/create-trip` | Staff JWT |  | Body `tripName`<br>Status `200`, `400`, `403`, `404`, `500` | [Source](../backend/routes/travel_quotes.js#L2529) |
| POST | `/api/travel/quotes/{id}/decline` | Staff JWT |  | Body `reason`<br>Status `200`, `400`, `403`, `404`, `409`, `500` | [Source](../backend/routes/travel_quotes.js#L4170) |
| POST | `/api/travel/quotes/{id}/duplicate` | Staff JWT |  | Query `marginPercent`<br>Body `contactId`, `marginPercent`, `subBrand`<br>Status `201`, `400`, `403`, `404`, `500` | [Source](../backend/routes/travel_quotes.js#L3461) |
| POST | `/api/travel/quotes/{id}/extend` | Staff JWT |  | Status `200`, `400`, `403`, `404`, `409`, `500` | [Source](../backend/routes/travel_quotes.js#L4599) |
| GET | `/api/travel/quotes/{id}/lines` | Staff JWT |  | Status `500` | [Source](../backend/routes/travel_quotes.js#L3115) |
| POST | `/api/travel/quotes/{id}/lines` | Staff JWT |  | Body `currency`, `description`, `dimension`, `discountPercent`, `hsnSac`, `isAddOn`, `lineType`, `notes`, `quantity`, `sortOrder`, `supplierId`, `taxPercent`, `unitPrice`<br>Status `201`, `400`, `500` | [Source](../backend/routes/travel_quotes.js#L3151) |
| DELETE | `/api/travel/quotes/{id}/lines/{lineId}` | Staff JWT |  | Status `204`, `400`, `404`, `500` | [Source](../backend/routes/travel_quotes.js#L3397) |
| PUT | `/api/travel/quotes/{id}/lines/{lineId}` | Staff JWT |  | Body `currency`, `description`, `dimension`, `discountPercent`, `hsnSac`, `isAddOn`, `lineType`, `notes`, `quantity`, `sortOrder`, `supplierId`, `taxPercent`, `unitPrice`<br>Status `400`, `404`, `500` | [Source](../backend/routes/travel_quotes.js#L3252) |
| GET | `/api/travel/quotes/{id}/pdf` | Staff JWT |  | Status `200`, `400`, `403`, `404`, `500` | [Source](../backend/routes/travel_quotes.js#L3682) |
| GET | `/api/travel/quotes/{id}/pricing-preview` | Staff JWT |  | Status `500` | [Source](../backend/routes/travel_quotes.js#L4293) |
| POST | `/api/travel/quotes/{id}/share` | Staff JWT |  | Body `expiryDays`, `frontendBase`<br>Header `origin`<br>Status `400`, `403`, `404`, `500` | [Source](../backend/routes/travel_quotes.js#L5189) |
| GET | `/api/travel/quotes/{id}/tax-preview` | Staff JWT |  | Query `customerStateCode`, `operatorStateCode`<br>Status `400`, `500` | [Source](../backend/routes/travel_quotes.js#L4403) |
| GET | `/api/travel/quotes/analytics` | Staff JWT |  | Query `from`, `subBrand`, `to`<br>Status `400`, `500` | [Source](../backend/routes/travel_quotes.js#L1185) |
| POST | `/api/travel/quotes/bulk-decline-expired` | Staff JWT |  | Status `200`, `400`, `403`, `500` | [Source](../backend/routes/travel_quotes.js#L2378) |
| GET | `/api/travel/quotes/by-month` | Staff JWT |  | Query `from`, `limit`, `offset`, `orderBy`, `status`, `to`<br>Status `400`, `500` | [Source](../backend/routes/travel_quotes.js#L1341) |
| GET | `/api/travel/quotes/by-quarter` | Staff JWT |  | Query `from`, `limit`, `offset`, `orderBy`, `status`, `to`<br>Status `400`, `500` | [Source](../backend/routes/travel_quotes.js#L1628) |
| GET | `/api/travel/quotes/by-year` | Staff JWT |  | Query `from`, `limit`, `offset`, `orderBy`, `status`, `to`<br>Status `400`, `500` | [Source](../backend/routes/travel_quotes.js#L1917) |
| GET | `/api/travel/quotes/expired` | Staff JWT |  | Query `limit`, `subBrand`<br>Status `403`, `500` | [Source](../backend/routes/travel_quotes.js#L887) |
| GET | `/api/travel/quotes/expired-summary` | Staff JWT |  | Status `500` | [Source](../backend/routes/travel_quotes.js#L1003) |
| GET | `/api/travel/quotes/public/quote/{shareToken}` | Staff JWT |  | Header `user-agent`<br>Status `404`, `500` | [Source](../backend/routes/travel_quotes_public.js#L642) |
| POST | `/api/travel/quotes/public/quote/{shareToken}/accept` | Staff JWT |  | Body `customerName`, `customerNote`<br>Status `200`, `404`, `409`, `500` | [Source](../backend/routes/travel_quotes_public.js#L709) |
| POST | `/api/travel/quotes/public/quote/{shareToken}/counter` | Staff JWT |  | Body `comments`, `proposedTotal`<br>Status `200`, `400`, `404`, `409`, `500` | [Source](../backend/routes/travel_quotes_public.js#L902) |
| POST | `/api/travel/quotes/public/quote/{shareToken}/reject` | Staff JWT |  | Body `rejectionReason`<br>Status `200`, `400`, `404`, `409`, `500` | [Source](../backend/routes/travel_quotes_public.js#L829) |
| GET | `/api/travel/quotes/stats` | Staff JWT |  | Query `from`, `to`<br>Status `400`, `500` | [Source](../backend/routes/travel_quotes.js#L2184) |

## api/travel/religious-packets

| Method | Path | Access | Contract | Handler details | Source |
| --- | --- | --- | --- | --- | --- |
| GET | `/api/travel/religious-packets` | Staff JWT | [TRAVEL][RFU Umrah] List religious-trip packets | Query `isActive`, `limit`, `offset`, `subBrand`<br>Status `400`, `500` | [Source](../backend/routes/travel_religious_packets.js#L67) |
| POST | `/api/travel/religious-packets` | Staff JWT |  | Body `channels`, `contentHtml`, `dayOffset`, `isActive`, `subBrand`, `title`<br>Status `201`, `400`, `403`, `500` | [Source](../backend/routes/travel_religious_packets.js#L127) |
| DELETE | `/api/travel/religious-packets/{id}` | Staff JWT |  | Status `400`, `403`, `404`, `500` | [Source](../backend/routes/travel_religious_packets.js#L860) |
| GET | `/api/travel/religious-packets/{id}` | Staff JWT |  | Status `400`, `403`, `404`, `500` | [Source](../backend/routes/travel_religious_packets.js#L731) |
| PATCH | `/api/travel/religious-packets/{id}` | Staff JWT |  | Status `400`, `403`, `404`, `500` | [Source](../backend/routes/travel_religious_packets.js#L759) |
| GET | `/api/travel/religious-packets/by-month` | Staff JWT |  | Query `from`, `limit`, `offset`, `orderBy`, `to`<br>Status `400`, `500` | [Source](../backend/routes/travel_religious_packets.js#L425) |
| GET | `/api/travel/religious-packets/by-quarter` | Staff JWT |  | Query `from`, `limit`, `offset`, `orderBy`, `to`<br>Status `400`, `500` | [Source](../backend/routes/travel_religious_packets.js#L598) |
| GET | `/api/travel/religious-packets/stats` | Staff JWT |  | Query `from`, `to`<br>Status `400`, `500` | [Source](../backend/routes/travel_religious_packets.js#L243) |

## api/travel/reports

| Method | Path | Access | Contract | Handler details | Source |
| --- | --- | --- | --- | --- | --- |
| GET | `/api/travel/reports/agents` | Staff JWT |  | Status `500` | [Source](../backend/routes/travel_reports.js#L2678) |
| GET | `/api/travel/reports/brand-tours` | Staff JWT |  | Status `500` | [Source](../backend/routes/travel_reports.js#L2667) |
| GET | `/api/travel/reports/cross-brand` | Staff JWT |  | Status `500` | [Source](../backend/routes/travel_reports.js#L1146) |
| GET | `/api/travel/reports/export-pdf` | Staff JWT |  | Query `tab`, `tripId`<br>Status `403`, `500` | [Source](../backend/routes/travel_reports.js#L1163) |
| GET | `/api/travel/reports/leads` | Staff JWT |  | Status `500` | [Source](../backend/routes/travel_reports.js#L2689) |
| GET | `/api/travel/reports/pnl` | Staff JWT |  | Status `500` | [Source](../backend/routes/travel_reports.js#L2700) |
| GET | `/api/travel/reports/rfu` | Staff JWT |  | Status `403`, `500` | [Source](../backend/routes/travel_reports.js#L1032) |
| GET | `/api/travel/reports/summary` | Staff JWT |  | Status `500` | [Source](../backend/routes/travel_reports.js#L2710) |
| GET | `/api/travel/reports/tmc` | Staff JWT |  | Query `tripId`<br>Status `403`, `500` | [Source](../backend/routes/travel_reports.js#L892) |
| GET | `/api/travel/reports/trends` | Staff JWT |  | Query `groupBy`, `grouping`<br>Status `500` | [Source](../backend/routes/travel_reports.js#L1657) |

## api/travel/reviews

| Method | Path | Access | Contract | Handler details | Source |
| --- | --- | --- | --- | --- | --- |
| GET | `/api/travel/reviews` | Staff JWT | List submitted reviews (advisor, sub-brand-scoped) | Status `500` | [Source](../backend/routes/travel_reviews.js#L182) |
| GET | `/api/travel/reviews/public/{token}` | Route-level | [PUBLIC] Read a post-trip review form by token | Status `404`, `500` | [Source](../backend/routes/travel_reviews.js#L42) |
| POST | `/api/travel/reviews/public/{token}/submit` | Route-level | [PUBLIC] Submit a post-trip review by token | Body `answers`<br>Status `201`, `400`, `404`, `409`, `500` | [Source](../backend/routes/travel_reviews.js#L78) |

## api/travel/rfu-profiles

| Method | Path | Access | Contract | Handler details | Source |
| --- | --- | --- | --- | --- | --- |
| GET | `/api/travel/rfu-profiles` | Staff JWT |  | Query `fields`, `limit`, `offset`, `productTier`<br>Status `400`, `500` | [Source](../backend/routes/travel_rfu_profiles.js#L61) |
| POST | `/api/travel/rfu-profiles` | Staff JWT |  | Body `contactId`, `passportNumber`, `productTier`<br>Status `201`, `400`, `409`, `500` | [Source](../backend/routes/travel_rfu_profiles.js#L109) |
| DELETE | `/api/travel/rfu-profiles/{id}` | Staff JWT |  | Status `400`, `404`, `500` | [Source](../backend/routes/travel_rfu_profiles.js#L1052) |
| GET | `/api/travel/rfu-profiles/{id}` | Staff JWT |  | Status `400`, `404`, `500` | [Source](../backend/routes/travel_rfu_profiles.js#L967) |
| PATCH | `/api/travel/rfu-profiles/{id}` | Staff JWT |  | Status `400`, `404`, `409`, `500` | [Source](../backend/routes/travel_rfu_profiles.js#L984) |
| GET | `/api/travel/rfu-profiles/by-contact/{contactId}` | Staff JWT |  | Status `400`, `404`, `500` | [Source](../backend/routes/travel_rfu_profiles.js#L942) |
| GET | `/api/travel/rfu-profiles/by-month` | Staff JWT |  | Query `from`, `limit`, `offset`, `orderBy`, `to`<br>Status `400`, `500` | [Source](../backend/routes/travel_rfu_profiles.js#L427) |
| GET | `/api/travel/rfu-profiles/by-quarter` | Staff JWT |  | Query `from`, `limit`, `offset`, `orderBy`, `to`<br>Status `400`, `500` | [Source](../backend/routes/travel_rfu_profiles.js#L596) |
| GET | `/api/travel/rfu-profiles/by-year` | Staff JWT |  | Query `from`, `limit`, `offset`, `orderBy`, `to`<br>Status `400`, `500` | [Source](../backend/routes/travel_rfu_profiles.js#L767) |
| POST | `/api/travel/rfu-profiles/check-duplicate` | Staff JWT |  | Body `email`, `passportNumber`, `phone`<br>Status `400`, `500` | [Source](../backend/routes/travel_rfu_profiles.js#L897) |
| GET | `/api/travel/rfu-profiles/stats` | Staff JWT |  | Query `from`, `to`<br>Status `400`, `500` | [Source](../backend/routes/travel_rfu_profiles.js#L239) |

## api/travel/search

| Method | Path | Access | Contract | Handler details | Source |
| --- | --- | --- | --- | --- | --- |
| POST | `/api/travel/search/flights` | Staff JWT |  | Status `400`, `500` | [Source](../backend/routes/travel_search.js#L27) |
| POST | `/api/travel/search/hotels` | Staff JWT |  | Status `400`, `500` | [Source](../backend/routes/travel_search.js#L72) |
| POST | `/api/travel/search/transfers` | Staff JWT |  | Status `400`, `500` | [Source](../backend/routes/travel_search.js#L103) |

## api/travel/seasons

| Method | Path | Access | Contract | Handler details | Source |
| --- | --- | --- | --- | --- | --- |
| GET | `/api/travel/seasons` | Staff JWT |  | Query `limit`, `offset`, `subBrand`<br>Status `500` | [Source](../backend/routes/travel_pricing.js#L90) |
| POST | `/api/travel/seasons` | Staff JWT |  | Body `endDate`, `multiplier`, `seasonName`, `startDate`, `subBrand`<br>Status `201`, `400`, `403`, `500` | [Source](../backend/routes/travel_pricing.js#L120) |
| DELETE | `/api/travel/seasons/{id}` | Staff JWT |  | Status `400`, `404`, `500` | [Source](../backend/routes/travel_pricing.js#L245) |
| GET | `/api/travel/seasons/{id}` | Staff JWT |  | Status `400`, `404`, `500` | [Source](../backend/routes/travel_pricing.js#L176) |
| PATCH | `/api/travel/seasons/{id}` | Staff JWT |  | Body `endDate`, `multiplier`, `seasonName`, `startDate`<br>Status `400`, `404`, `500` | [Source](../backend/routes/travel_pricing.js#L191) |
| GET | `/api/travel/seasons/export.csv` | Staff JWT |  | Query `subBrand`<br>Status `500` | [Source](../backend/routes/travel_csv_io.js#L829) |
| GET | `/api/travel/seasons/import-template` | Staff JWT |  | Query `format`<br>Status `400`, `500` | [Source](../backend/routes/travel_csv_io.js#L790) |
| POST | `/api/travel/seasons/import.csv` | Staff JWT |  | Query `errorReport`<br>Status `400`, `413`, `500`<br>Upload `file` | [Source](../backend/routes/travel_csv_io.js#L857) |

## api/travel/session

| Method | Path | Access | Contract | Handler details | Source |
| --- | --- | --- | --- | --- | --- |
| GET | `/api/travel/session/active-brand` | Staff JWT | Read the caller's currently-active travel sub-brand | Status `500` | [Source](../backend/routes/travel_session.js#L46) |
| POST | `/api/travel/session/switch-brand` | Staff JWT | Switch the caller's active sub-brand | Body `subBrand`<br>Status `403`, `500` | [Source](../backend/routes/travel_session.js#L64) |

## api/travel/settlements

| Method | Path | Access | Contract | Handler details | Source |
| --- | --- | --- | --- | --- | --- |
| GET | `/api/travel/settlements/timeline` | Staff JWT | Unified inflow + outflow settlement timeline (Gantt) | Query `from`, `subBrand`, `to`<br>Status `400`, `403`, `500` | [Source](../backend/routes/travel_settlement_timeline.js#L46) |

## api/travel/sightseeing

| Method | Path | Access | Contract | Handler details | Source |
| --- | --- | --- | --- | --- | --- |
| GET | `/api/travel/sightseeing` | Staff JWT | List travel sightseeing entries | Query `category`, `destinationName`, `includeTenantWide`, `isActive`, `limit`, `offset`, `q`, `subBrand`<br>Status `403`, `500` | [Source](../backend/routes/travel_sightseeing.js#L448) |
| POST | `/api/travel/sightseeing` | Staff JWT | Create a sightseeing entry (ADMIN/MANAGER) | Status `201`, `400`, `403`, `500` | [Source](../backend/routes/travel_sightseeing.js#L544) |
| DELETE | `/api/travel/sightseeing/{id}` | Staff JWT | Delete a sightseeing entry | Status `400`, `403`, `404`, `500` | [Source](../backend/routes/travel_sightseeing.js#L1487) |
| GET | `/api/travel/sightseeing/{id}` | Staff JWT | Read one sightseeing entry | Status `400`, `403`, `404`, `500` | [Source](../backend/routes/travel_sightseeing.js#L1349) |
| PATCH | `/api/travel/sightseeing/{id}` | Staff JWT | Update a sightseeing entry | Status `400`, `403`, `404`, `500` | [Source](../backend/routes/travel_sightseeing.js#L1384) |
| GET | `/api/travel/sightseeing/by-month` | Staff JWT | Per-month sightseeing rollup | Query `from`, `limit`, `offset`, `orderBy`, `to`<br>Status `400`, `500` | [Source](../backend/routes/travel_sightseeing.js#L995) |
| GET | `/api/travel/sightseeing/by-quarter` | Staff JWT | Per-quarter sightseeing rollup | Query `from`, `limit`, `offset`, `orderBy`, `to`<br>Status `400`, `500` | [Source](../backend/routes/travel_sightseeing.js#L1181) |
| GET | `/api/travel/sightseeing/by-year` | Staff JWT | Per-year sightseeing rollup | Query `from`, `limit`, `offset`, `orderBy`, `to`<br>Status `400`, `500` | [Source](../backend/routes/travel_sightseeing.js#L812) |
| GET | `/api/travel/sightseeing/import-template` | Staff JWT |  | Query `format`<br>Status `400`, `500` | [Source](../backend/routes/travel_sightseeing.js#L233) |
| POST | `/api/travel/sightseeing/import.csv` | Staff JWT |  | Query `errorReport`<br>Status `400`, `413`, `500`<br>Upload `file` | [Source](../backend/routes/travel_sightseeing.js#L280) |
| GET | `/api/travel/sightseeing/stats` | Staff JWT | Sightseeing catalog KPIs | Query `from`, `to`<br>Status `400`, `500` | [Source](../backend/routes/travel_sightseeing.js#L637) |
| POST | `/api/travel/sightseeing/upload-image` | Staff JWT |  | Status `201`, `400`, `500`<br>Upload `file` | [Source](../backend/routes/travel_sightseeing.js#L419) |

## api/travel/supplier-credentials

| Method | Path | Access | Contract | Handler details | Source |
| --- | --- | --- | --- | --- | --- |
| GET | `/api/travel/supplier-credentials` | Staff JWT |  | Query `category`<br>Status `500` | [Source](../backend/routes/travel_suppliers.js#L124) |
| POST | `/api/travel/supplier-credentials` | Staff JWT |  | Body `category`, `loginId`, `metadata`, `ownerUserId`, `password`, `portalUrl`, `supplierName`<br>Status `201`, `400`, `500` | [Source](../backend/routes/travel_suppliers.js#L151) |
| DELETE | `/api/travel/supplier-credentials/{id}` | Staff JWT |  | Status `400`, `404`, `500` | [Source](../backend/routes/travel_suppliers.js#L338) |
| GET | `/api/travel/supplier-credentials/{id}` | Staff JWT |  | Status `400`, `404`, `500` | [Source](../backend/routes/travel_suppliers.js#L195) |
| PATCH | `/api/travel/supplier-credentials/{id}` | Staff JWT |  | Body `category`, `loginId`, `metadata`, `ownerUserId`, `password`, `portalUrl`, `supplierName`<br>Status `400`, `404`, `500` | [Source](../backend/routes/travel_suppliers.js#L275) |
| GET | `/api/travel/supplier-credentials/{id}/access-log` | Staff JWT |  | Status `400`, `404`, `500` | [Source](../backend/routes/travel_suppliers.js#L377) |
| POST | `/api/travel/supplier-credentials/{id}/reveal` | Staff JWT |  | Header `x-forwarded-for`<br>Status `400`, `404`, `500` | [Source](../backend/routes/travel_suppliers.js#L221) |

## api/travel/suppliers

| Method | Path | Access | Contract | Handler details | Source |
| --- | --- | --- | --- | --- | --- |
| GET | `/api/travel/suppliers` | Staff JWT | [TRAVEL] List suppliers | Query `fields`, `includeInactive`, `limit`, `offset`, `subBrand`, `supplierCategory`<br>Status `500` | [Source](../backend/routes/travel_suppliers.js#L718) |
| POST | `/api/travel/suppliers` | Staff JWT | [TRAVEL] Create a supplier | Body `addressLine`, `bankAccountNumber`, `bankName`, `beneficiaryName`, `commissionPercent`, `contactPerson`, `creditCurrency`, `creditLimit`, `email`, `gstin`, `ifscCode`, `name`, `notes`, `paymentTermsDays`, `paymentTermsKind`, `phone`, `primaryContactRole`, `status`, `subBrand`, `supplierCategory`, `taxRegimeCode`, `upiId`<br>Status `201`, `400`, `403`, `500` | [Source](../backend/routes/travel_suppliers.js#L3599) |
| DELETE | `/api/travel/suppliers/{id}` | Staff JWT |  | Status `204`, `400`, `403`, `404`, `500` | [Source](../backend/routes/travel_suppliers.js#L3879) |
| GET | `/api/travel/suppliers/{id}` | Staff JWT |  | Status `400`, `403`, `404`, `500` | [Source](../backend/routes/travel_suppliers.js#L3571) |
| PUT | `/api/travel/suppliers/{id}` | Staff JWT |  | Body `addressLine`, `bankAccountNumber`, `bankName`, `beneficiaryName`, `commissionPercent`, `contactPerson`, `creditCurrency`, `creditLimit`, `email`, `gstin`, `ifscCode`, `isActive`, `name`, `notes`, `paymentTermsDays`, `paymentTermsKind`, `phone`, `primaryContactRole`, `status`, `subBrand`, `supplierCategory`, `taxRegimeCode`, `upiId`<br>Status `400`, `403`, `404`, `500` | [Source](../backend/routes/travel_suppliers.js#L3713) |
| GET | `/api/travel/suppliers/{id}/access-trail` | Staff JWT |  | Query `action`, `limit`, `offset`<br>Status `400`, `403`, `404`, `500` | [Source](../backend/routes/travel_suppliers.js#L2685) |
| POST | `/api/travel/suppliers/{id}/archive` | Staff JWT |  |  | [Source](../backend/routes/travel_suppliers.js#L4025) |
| POST | `/api/travel/suppliers/{id}/block` | Staff JWT |  |  | [Source](../backend/routes/travel_suppliers.js#L4017) |
| GET | `/api/travel/suppliers/{id}/commission-entries` | Staff JWT | List commission entries for a supplier | Query `fiscalYear`, `limit`, `offset`, `status`<br>Status `500` | [Source](../backend/routes/travel_supplier_commissions.js#L287) |
| POST | `/api/travel/suppliers/{id}/commission-entries` | Staff JWT | Accrue a new supplier commission entry | Body `accruedAt`, `baseAmount`, `bookingId`, `commissionAmount`, `commissionPercent`, `currency`, `entryType`, `fiscalYear`, `invoiceId`, `notes`, `purchaseOrderId`, `tdsAmount`, `tdsPercent`<br>Status `201`, `400`, `500` | [Source](../backend/routes/travel_supplier_commissions.js#L159) |
| GET | `/api/travel/suppliers/{id}/commission-entries/{entryId}` | Staff JWT | Read one commission entry | Status `400`, `404`, `500` | [Source](../backend/routes/travel_supplier_commissions.js#L328) |
| POST | `/api/travel/suppliers/{id}/commission-entries/{entryId}/reverse` | Staff JWT | Reverse a commission entry (ADMIN) | Body `reversalReason`<br>Status `400`, `404`, `409`, `500` | [Source](../backend/routes/travel_supplier_commissions.js#L406) |
| POST | `/api/travel/suppliers/{id}/commission-entries/{entryId}/settle` | Staff JWT | Flip accrued → settled (ADMIN/MANAGER) | Status `400`, `404`, `409`, `500` | [Source](../backend/routes/travel_supplier_commissions.js#L356) |
| GET | `/api/travel/suppliers/{id}/commission-statement` | Staff JWT | Per-FY commission rollup for a supplier | Query `fiscalYear`<br>Status `500` | [Source](../backend/routes/travel_supplier_commissions.js#L465) |
| GET | `/api/travel/suppliers/{id}/commission-statement.csv` | Staff JWT | Per-FY commission statement as CSV | Query `fiscalYear`<br>Status `500` | [Source](../backend/routes/travel_supplier_commissions.js#L528) |
| GET | `/api/travel/suppliers/{id}/credentials` | Staff JWT |  | Status `400`, `403`, `404`, `500` | [Source](../backend/routes/travel_suppliers.js#L2353) |
| POST | `/api/travel/suppliers/{id}/credentials/{credId}/rotate` | Staff JWT |  | Status `400`, `403`, `404`, `500` | [Source](../backend/routes/travel_suppliers.js#L2522) |
| GET | `/api/travel/suppliers/{id}/credit-status` | Staff JWT |  | Status `400`, `403`, `404`, `500` | [Source](../backend/routes/travel_suppliers.js#L4061) |
| GET | `/api/travel/suppliers/{id}/disputes` | Staff JWT |  | Query `direction`, `limit`, `offset`, `status`, `type`<br>Status `400`, `500` | [Source](../backend/routes/travel_suppliers.js#L6291) |
| POST | `/api/travel/suppliers/{id}/disputes` | Staff JWT |  | Body `amount`, `currency`, `description`, `direction`, `evidenceUrls`, `invoiceId`, `payableId`, `type`<br>Status `201`, `400`, `500` | [Source](../backend/routes/travel_suppliers.js#L6188) |
| GET | `/api/travel/suppliers/{id}/disputes/{disputeId}` | Staff JWT |  | Status `400`, `404`, `500` | [Source](../backend/routes/travel_suppliers.js#L6345) |
| PUT | `/api/travel/suppliers/{id}/disputes/{disputeId}` | Staff JWT |  | Body `amount`, `description`, `evidenceUrls`, `status`, `type`<br>Status `400`, `404`, `409`, `500` | [Source](../backend/routes/travel_suppliers.js#L6372) |
| POST | `/api/travel/suppliers/{id}/disputes/{disputeId}/escalate` | Staff JWT |  | Status `400`, `404`, `409`, `500` | [Source](../backend/routes/travel_suppliers.js#L6516) |
| POST | `/api/travel/suppliers/{id}/disputes/{disputeId}/resolve` | Staff JWT |  | Body `refundedAmount`, `rejected`, `resolution`<br>Status `400`, `404`, `409`, `500` | [Source](../backend/routes/travel_suppliers.js#L6456) |
| GET | `/api/travel/suppliers/{id}/invoice-uploads` | Staff JWT | List supplier invoice uploads | Query `limit`, `matchStatus`, `offset` | [Source](../backend/routes/travel_supplier_reconciliation.js#L908) |
| POST | `/api/travel/suppliers/{id}/invoice-uploads` | Staff JWT | Upload a supplier invoice PDF / CSV / image | Body `currency`, `invoiceAmount`, `invoiceDate`, `notes`, `supplierInvoiceNumber`<br>Status `201`, `400` | [Source](../backend/routes/travel_supplier_reconciliation.js#L793) |
| DELETE | `/api/travel/suppliers/{id}/invoice-uploads/{uploadId}` | Staff JWT | Delete a supplier invoice upload (ADMIN) | Status `400`, `404` | [Source](../backend/routes/travel_supplier_reconciliation.js#L1016) |
| POST | `/api/travel/suppliers/{id}/invoice-uploads/{uploadId}/match` | Staff JWT | Link an uploaded invoice to a payable | Body `payableId`<br>Status `400`, `404` | [Source](../backend/routes/travel_supplier_reconciliation.js#L942) |
| GET | `/api/travel/suppliers/{id}/kyc` | Staff JWT |  | Status `500` | [Source](../backend/routes/travel_suppliers.js#L5710) |
| POST | `/api/travel/suppliers/{id}/kyc` | Staff JWT |  | Status `201`, `500` | [Source](../backend/routes/travel_suppliers.js#L5739) |
| PUT | `/api/travel/suppliers/{id}/kyc` | Staff JWT |  | Body `bankAccountVerified`, `contractDocumentUrl`, `contractSigned`, `contractSignedAt`, `gstinVerified`, `iataExpiry`, `iataNumber`, `notes`, `panNumber`, `tafiNumber`<br>Status `400`, `404`, `500` | [Source](../backend/routes/travel_suppliers.js#L5801) |
| PUT | `/api/travel/suppliers/{id}/kyc/checklist/{itemId}` | Staff JWT |  | Body `documentUrl`, `notes`, `status`<br>Status `400`, `403`, `404`, `500` | [Source](../backend/routes/travel_suppliers.js#L6028) |
| POST | `/api/travel/suppliers/{id}/kyc/reject` | Staff JWT |  | Body `rejectionReason`<br>Status `400`, `404`, `409`, `500` | [Source](../backend/routes/travel_suppliers.js#L5973) |
| POST | `/api/travel/suppliers/{id}/kyc/submit` | Staff JWT |  | Status `404`, `409`, `500` | [Source](../backend/routes/travel_suppliers.js#L5871) |
| POST | `/api/travel/suppliers/{id}/kyc/verify` | Staff JWT |  | Status `404`, `409`, `500` | [Source](../backend/routes/travel_suppliers.js#L5922) |
| POST | `/api/travel/suppliers/{id}/pause` | Staff JWT |  |  | [Source](../backend/routes/travel_suppliers.js#L4009) |
| GET | `/api/travel/suppliers/{id}/payables` | Staff JWT |  | Query `limit`, `offset`, `status`<br>Status `500` | [Source](../backend/routes/travel_suppliers.js#L4190) |
| POST | `/api/travel/suppliers/{id}/payables` | Staff JWT |  | Body `amount`, `currency`, `description`, `dueDate`, `notes`, `poNumber`, `quoteId`, `status`, `tripId`<br>Status `201`, `400`, `404`, `500` | [Source](../backend/routes/travel_suppliers.js#L4602) |
| DELETE | `/api/travel/suppliers/{id}/payables/{payableId}` | Staff JWT |  | Status `204`, `400`, `404`, `500` | [Source](../backend/routes/travel_suppliers.js#L4878) |
| PUT | `/api/travel/suppliers/{id}/payables/{payableId}` | Staff JWT |  | Body `amount`, `currency`, `description`, `dueDate`, `notes`, `paidAt`, `paymentMode`, `paymentReference`, `poNumber`, `status`<br>Status `400`, `404`, `500` | [Source](../backend/routes/travel_suppliers.js#L4704) |
| GET | `/api/travel/suppliers/{id}/payables/aging` | Staff JWT |  | Query `asOf`<br>Status `400`, `500` | [Source](../backend/routes/travel_suppliers.js#L4277) |
| GET | `/api/travel/suppliers/{id}/payables/monthly` | Staff JWT |  | Query `from`, `to`<br>Status `400`, `500` | [Source](../backend/routes/travel_suppliers.js#L4369) |
| GET | `/api/travel/suppliers/{id}/payables/quarterly` | Staff JWT |  | Query `from`, `to`<br>Status `400`, `500` | [Source](../backend/routes/travel_suppliers.js#L4502) |
| GET | `/api/travel/suppliers/{id}/payables/yearly` | Staff JWT |  | Query `from`, `limit`, `offset`, `orderBy`, `to`<br>Status `400`, `500` | [Source](../backend/routes/travel_suppliers.js#L5444) |
| POST | `/api/travel/suppliers/{id}/reactivate` | Staff JWT |  |  | [Source](../backend/routes/travel_suppliers.js#L4033) |
| GET | `/api/travel/suppliers/{id}/reconciliation-batches` | Staff JWT | List reconciliation batches for a supplier | Query `limit`, `offset`, `statementMonth`, `status`<br>Status `400` | [Source](../backend/routes/travel_supplier_reconciliation.js#L296) |
| POST | `/api/travel/suppliers/{id}/reconciliation-batches` | Staff JWT | Create a draft reconciliation batch (ADMIN/MANAGER) | Body `notes`, `statementMonth`, `statementUrl`, `tolerancePct`<br>Status `201`, `400` | [Source](../backend/routes/travel_supplier_reconciliation.js#L238) |
| GET | `/api/travel/suppliers/{id}/reconciliation-batches/{batchId}` | Staff JWT | Read one reconciliation batch with lines |  | [Source](../backend/routes/travel_supplier_reconciliation.js#L339) |
| POST | `/api/travel/suppliers/{id}/reconciliation-batches/{batchId}/auto-match` | Staff JWT | Run the auto-matcher on the batch's lines | Status `409` | [Source](../backend/routes/travel_supplier_reconciliation.js#L462) |
| POST | `/api/travel/suppliers/{id}/reconciliation-batches/{batchId}/dispute` | Staff JWT | Flag the batch as disputed |  | [Source](../backend/routes/travel_supplier_reconciliation.js#L773) |
| POST | `/api/travel/suppliers/{id}/reconciliation-batches/{batchId}/lines/{lineId}/manual-match` | Staff JWT | Operator-picked manual match for a line | Body `payableId`, `poLineId`<br>Status `400`, `404`, `409` | [Source](../backend/routes/travel_supplier_reconciliation.js#L597) |
| POST | `/api/travel/suppliers/{id}/reconciliation-batches/{batchId}/lines/bulk` | Staff JWT | Bulk-add lines parsed from a supplier statement | Status `201`, `400`, `409`, `413` | [Source](../backend/routes/travel_supplier_reconciliation.js#L368) |
| POST | `/api/travel/suppliers/{id}/reconciliation-batches/{batchId}/reconcile` | Staff JWT | Transition batch reviewed → reconciled |  | [Source](../backend/routes/travel_supplier_reconciliation.js#L761) |
| POST | `/api/travel/suppliers/{id}/reconciliation-batches/{batchId}/review` | Staff JWT | Transition batch draft → reviewed |  | [Source](../backend/routes/travel_supplier_reconciliation.js#L749) |
| GET | `/api/travel/suppliers/{id}/scorecard` | Staff JWT |  | Query `from`, `to`<br>Status `400`, `403`, `404`, `500` | [Source](../backend/routes/travel_suppliers.js#L2889) |
| GET | `/api/travel/suppliers/{id}/timeline` | Staff JWT |  | Query `limit`, `since`<br>Status `400`, `500` | [Source](../backend/routes/travel_suppliers.js#L3458) |
| GET | `/api/travel/suppliers/by-month` | Staff JWT |  | Query `from`, `limit`, `offset`, `orderBy`, `to`<br>Status `400`, `500` | [Source](../backend/routes/travel_suppliers.js#L1709) |
| GET | `/api/travel/suppliers/by-quarter` | Staff JWT |  | Query `from`, `limit`, `offset`, `orderBy`, `to`<br>Status `400`, `500` | [Source](../backend/routes/travel_suppliers.js#L1919) |
| GET | `/api/travel/suppliers/by-year` | Staff JWT |  | Query `from`, `limit`, `offset`, `orderBy`, `to`<br>Status `400`, `500` | [Source](../backend/routes/travel_suppliers.js#L2131) |
| GET | `/api/travel/suppliers/compare` | Staff JWT |  | Query `from`, `ids`, `to`<br>Status `400`, `403`, `404`, `500` | [Source](../backend/routes/travel_suppliers.js#L3172) |
| GET | `/api/travel/suppliers/export.csv` | Staff JWT |  | Query `includeInactive`, `subBrand`, `supplierCategory`<br>Status `500` | [Source](../backend/routes/travel_suppliers.js#L853) |
| GET | `/api/travel/suppliers/export.xlsx` | Staff JWT |  | Query `includeInactive`, `subBrand`, `supplierCategory`<br>Status `500` | [Source](../backend/routes/travel_suppliers.js#L913) |
| GET | `/api/travel/suppliers/exposure` | Staff JWT |  | Query `includeInactive`, `nearLimitOnly`, `subBrand`, `supplierCategory`<br>Status `500` | [Source](../backend/routes/travel_suppliers.js#L1265) |
| GET | `/api/travel/suppliers/import-template` | Staff JWT |  | Query `format`<br>Status `400`, `500` | [Source](../backend/routes/travel_suppliers.js#L824) |
| POST | `/api/travel/suppliers/import.csv` | Staff JWT |  | Status `400`, `413`, `500`<br>Upload `file` | [Source](../backend/routes/travel_suppliers.js#L973) |
| GET | `/api/travel/suppliers/search` | Staff JWT |  | Query `limit`, `q`, `subBrand`, `supplierCategory`<br>Status `400`, `500` | [Source](../backend/routes/travel_suppliers.js#L1103) |
| GET | `/api/travel/suppliers/stats` | Staff JWT |  | Query `from`, `to`<br>Status `400`, `500` | [Source](../backend/routes/travel_suppliers.js#L1479) |

## api/travel/tally

| Method | Path | Access | Contract | Handler details | Source |
| --- | --- | --- | --- | --- | --- |
| GET | `/api/travel/tally/accounting-masters` | Staff JWT |  | Query `subBrand`<br>Status `500` | [Source](../backend/routes/travel_tally.js#L424) |
| GET | `/api/travel/tally/connector/binary` | Staff JWT |  | Status `500`, `503` | [Source](../backend/routes/travel_tally_connector.js#L382) |
| POST | `/api/travel/tally/connector/credentials` | Staff JWT |  | Status `201`, `500` | [Source](../backend/routes/travel_tally_connector.js#L357) |
| GET | `/api/travel/tally/connector/deployment-files` | Staff JWT |  | Status `503` | [Source](../backend/routes/travel_tally_connector.js#L403) |
| POST | `/api/travel/tally/connector/push` | Staff JWT |  | Body `forceRepush`, `mastersXml`, `updateExisting`, `vouchersXml`<br>Status `400`, `409`, `503` | [Source](../backend/routes/travel_tally_connector.js#L420) |
| GET | `/api/travel/tally/connector/status` | Staff JWT |  | Status `500` | [Source](../backend/routes/travel_tally_connector.js#L332) |
| GET | `/api/travel/tally/cost-centres` | Staff JWT |  | Query `limit`, `page`, `sourceLimit`, `sourcePage`<br>Status `500` | [Source](../backend/routes/travel_tally.js#L501) |
| POST | `/api/travel/tally/cost-centres` | Staff JWT |  | Body `itineraryId`, `sourceId`, `sourceType`<br>Status `201`, `400`, `404`, `500` | [Source](../backend/routes/travel_tally.js#L546) |
| POST | `/api/travel/tally/cost-centres/prepare-missing` | Staff JWT |  | Body `afterSourceId`, `limit`, `sourceType`<br>Status `201`, `400`, `500` | [Source](../backend/routes/travel_tally.js#L574) |
| GET | `/api/travel/tally/ledger` | Staff JWT |  | Query `from`, `itineraryId`, `paymentMode`, `quoteId`, `subBrand`, `to`<br>Status `400`, `500` | [Source](../backend/routes/travel_tally.js#L1245) |
| GET | `/api/travel/tally/ledger-groups` | Staff JWT |  | Query `subBrand`<br>Status `500` | [Source](../backend/routes/travel_tally.js#L443) |
| POST | `/api/travel/tally/ledger-groups` | Staff JWT |  | Status `201`, `400`, `500` | [Source](../backend/routes/travel_tally.js#L478) |
| POST | `/api/travel/tally/ledgers` | Staff JWT |  | Status `201`, `400`, `409`, `500` | [Source](../backend/routes/travel_tally.js#L364) |
| DELETE | `/api/travel/tally/ledgers/{id}` | Staff JWT |  | Status `400`, `404`, `500` | [Source](../backend/routes/travel_tally.js#L733) |
| PUT | `/api/travel/tally/ledgers/{id}` | Staff JWT |  | Status `400`, `404`, `500` | [Source](../backend/routes/travel_tally.js#L694) |
| GET | `/api/travel/tally/mapping-sources` | Staff JWT |  | Status `500` | [Source](../backend/routes/travel_tally.js#L825) |
| GET | `/api/travel/tally/mappings` | Staff JWT |  | Query `subBrand`<br>Status `500` | [Source](../backend/routes/travel_tally.js#L759) |
| POST | `/api/travel/tally/mappings` | Staff JWT |  | Status `201`, `400`, `404`, `500` | [Source](../backend/routes/travel_tally.js#L782) |
| PUT | `/api/travel/tally/mappings/{id}` | Staff JWT |  | Body `tallyLedgerId`<br>Status `400`, `404`, `500` | [Source](../backend/routes/travel_tally.js#L840) |
| GET | `/api/travel/tally/master-bank-details` | Staff JWT |  | Status `500` | [Source](../backend/routes/travel_tally.js#L217) |
| PUT | `/api/travel/tally/master-bank-details` | Staff JWT |  | Body `bankDetails`<br>Status `400`, `500` | [Source](../backend/routes/travel_tally.js#L249) |
| GET | `/api/travel/tally/master-details` | Staff JWT |  | Status `500` | [Source](../backend/routes/travel_tally.js#L283) |
| PUT | `/api/travel/tally/master-details` | Staff JWT |  | Body `masterDetails`<br>Status `400`, `500` | [Source](../backend/routes/travel_tally.js#L308) |
| GET | `/api/travel/tally/masters` | Staff JWT |  | Query `subBrand`<br>Status `500` | [Source](../backend/routes/travel_tally.js#L341) |
| POST | `/api/travel/tally/payment-accounts` | Staff JWT |  | Status `201`, `400`, `404`, `500` | [Source](../backend/routes/travel_tally.js#L643) |
| GET | `/api/travel/tally/reconciliation` | Staff JWT |  | Status `500` | [Source](../backend/routes/travel_reconciliation.js#L588) |
| POST | `/api/travel/tally/reconciliation/statements` | Staff JWT |  | Status `400`, `422`, `500`<br>Upload `statement` | [Source](../backend/routes/travel_reconciliation.js#L627) |
| POST | `/api/travel/tally/reconciliation/sync-razorpay` | Staff JWT |  | Status `500` | [Source](../backend/routes/travel_reconciliation.js#L608) |
| GET | `/api/travel/tally/sync-errors` | Staff JWT |  | Status `500` | [Source](../backend/routes/travel_tally.js#L1065) |
| GET | `/api/travel/tally/sync-history` | Staff JWT |  | Status `500` | [Source](../backend/routes/travel_tally.js#L1044) |
| GET | `/api/travel/tally/sync-queue` | Staff JWT |  | Query `mappingStatus`, `status`<br>Status `500` | [Source](../backend/routes/travel_tally.js#L1020) |
| POST | `/api/travel/tally/sync-queue/{id}/create-ledger` | Staff JWT |  | Status `404`, `500` | [Source](../backend/routes/travel_tally.js#L1173) |
| GET | `/api/travel/tally/sync-queue/{id}/preview` | Staff JWT |  | Status `404`, `422`, `500` | [Source](../backend/routes/travel_tally.js#L1086) |
| POST | `/api/travel/tally/sync-queue/{id}/retry` | Staff JWT |  | Status `404`, `500` | [Source](../backend/routes/travel_tally.js#L1220) |
| POST | `/api/travel/tally/sync-queue/prepare` | Staff JWT |  | Body `subBrand`<br>Status `500` | [Source](../backend/routes/travel_tally.js#L867) |
| POST | `/api/travel/tally/sync-queue/validate` | Staff JWT |  | Status `500` | [Source](../backend/routes/travel_tally.js#L965) |
| POST | `/api/travel/tally/tax-masters` | Staff JWT |  | Status `201`, `400`, `404`, `500` | [Source](../backend/routes/travel_tally.js#L668) |
| POST | `/api/travel/tally/voucher-types` | Staff JWT |  | Status `201`, `400`, `404`, `500` | [Source](../backend/routes/travel_tally.js#L619) |

## api/travel/teacher-reviews

| Method | Path | Access | Contract | Handler details | Source |
| --- | --- | --- | --- | --- | --- |
| GET | `/api/travel/teacher-reviews` | Staff JWT |  | Status `500` | [Source](../backend/routes/travel_reviews.js#L121) |

## api/travel/tmc

| Method | Path | Access | Contract | Handler details | Source |
| --- | --- | --- | --- | --- | --- |
| GET | `/api/travel/tmc/booking-link-config` | Staff JWT |  | Status `500` | [Source](../backend/routes/travel.js#L277) |
| PUT | `/api/travel/tmc/booking-link-config` | Staff JWT |  | Status `400`, `500` | [Source](../backend/routes/travel.js#L308) |

## api/travel/tmc-catalogue-responses

| Method | Path | Access | Contract | Handler details | Source |
| --- | --- | --- | --- | --- | --- |
| GET | `/api/travel/tmc-catalogue-responses` | Staff JWT |  | Query `limit`, `offset`, `teacherId`<br>Status `400`, `500` | [Source](../backend/routes/travel_diagnostics.js#L1410) |

## api/travel/travelstall

| Method | Path | Access | Contract | Handler details | Source |
| --- | --- | --- | --- | --- | --- |
| POST | `/api/travel/travelstall/personalised-pdf/regen` | Staff JWT |  | Status `201`, `400`, `404`, `500` | [Source](../backend/routes/travel_travelstall.js#L67) |

## api/travel/trip-billing

| Method | Path | Access | Contract | Handler details | Source |
| --- | --- | --- | --- | --- | --- |
| GET | `/api/travel/trip-billing/by-month` | Staff JWT |  | Query `from`, `limit`, `offset`, `orderBy`, `to`<br>Status `400`, `500` | [Source](../backend/routes/travel_trip_billing.js#L488) |
| GET | `/api/travel/trip-billing/paid-by-contact` | Staff JWT |  | Status `500` | [Source](../backend/routes/travel_trip_billing.js#L191) |
| GET | `/api/travel/trip-billing/stats` | Staff JWT |  | Query `from`, `to`<br>Status `400`, `500` | [Source](../backend/routes/travel_trip_billing.js#L290) |

## api/travel/trips

| Method | Path | Access | Contract | Handler details | Source |
| --- | --- | --- | --- | --- | --- |
| GET | `/api/travel/trips` | Staff JWT | [TRAVEL][TMC] List trips | Query `contactId`, `departFrom`, `departTo`, `family`, `fields`, `limit`, `maxParticipants`, `maxPerStudent`, `minParticipants`, `minPerStudent`, `offset`, `q`, `schoolContactId`, `schoolName`, `search`, `status`, `tripType`<br>Status `400`, `500` | [Source](../backend/routes/travel_trips.js#L338) |
| POST | `/api/travel/trips` | Staff JWT | [TRAVEL][TMC] Create a trip | Body `departDate`, `destination`, `driveFolderId`, `familyParentId`, `legalEntity`, `pricePerStudent`, `returnDate`, `schoolContactId`, `schoolName`, `status`, `tripCode`, `tripType`<br>Status `201`, `400`, `409`, `500` | [Source](../backend/routes/travel_trips.js#L611) |
| DELETE | `/api/travel/trips/{id}` | Staff JWT | [TRAVEL][TMC] Cancel a trip | Status `400`, `404`, `409`, `500` | [Source](../backend/routes/travel_trips.js#L2389) |
| GET | `/api/travel/trips/{id}` | Staff JWT | [TRAVEL][TMC] Get a trip | Status `400`, `404`, `500` | [Source](../backend/routes/travel_trips.js#L1555) |
| PATCH | `/api/travel/trips/{id}` | Staff JWT | [TRAVEL][TMC] Update a trip | Body `consentTerms`, `departDate`, `destination`, `driveFolderId`, `familyParentId`, `legalEntity`, `overrideCreditLimit`, `pricePerStudent`, `returnDate`, `status`, `supplierId`, `teacherContactId`, `teacherContactIds`, `totalAmount`, `tripType`<br>Status `400`, `404`, `409`, `500` | [Source](../backend/routes/travel_trips.js#L2010) |
| GET | `/api/travel/trips/{id}/documents` | Staff JWT | [TRAVEL][TMC] List trip-attached documents | Status `500` | [Source](../backend/routes/travel_trips.js#L4332) |
| POST | `/api/travel/trips/{id}/documents` | Staff JWT | [TRAVEL][TMC] Attach a document to a trip | Body `acceptedFileTypes`, `captureMode`, `consentTerms`, `docType`, `required`<br>Status `201`, `400`, `409`, `500` | [Source](../backend/routes/travel_trips.js#L4363) |
| DELETE | `/api/travel/trips/{id}/documents/{docId}` | Staff JWT |  | Status `400`, `404`, `500` | [Source](../backend/routes/travel_trips.js#L4487) |
| PATCH | `/api/travel/trips/{id}/documents/{docId}` | Staff JWT |  | Status `400`, `404`, `409`, `500` | [Source](../backend/routes/travel_trips.js#L4415) |
| DELETE | `/api/travel/trips/{id}/landing-page` | Staff JWT |  | Status `404`, `500` | [Source](../backend/routes/travel_trips.js#L2641) |
| GET | `/api/travel/trips/{id}/landing-page` | Staff JWT |  | Status `404`, `500` | [Source](../backend/routes/travel_trips.js#L2532) |
| POST | `/api/travel/trips/{id}/landing-page` | Staff JWT |  | Status `201`, `500` | [Source](../backend/routes/travel_trips.js#L2563) |
| GET | `/api/travel/trips/{id}/ops-dashboard` | Staff JWT |  | Status `400`, `404`, `500` | [Source](../backend/routes/travel_trips.js#L1753) |
| GET | `/api/travel/trips/{id}/participants` | Staff JWT | [TRAVEL][TMC] List participants on a trip | Query `fields`<br>Status `500` | [Source](../backend/routes/travel_trips.js#L3099) |
| POST | `/api/travel/trips/{id}/participants` | Staff JWT | [TRAVEL][TMC] Add a participant | Body `aadhaarLast4`, `aadhaarTokenId`, `consentCapturedAt`, `fullName`, `medicalNotes`, `parentEmail`, `parentName`, `parentPhone`, `passportDocId`, `passportExpiry`, `passportNumber`<br>Status `201`, `400`, `500` | [Source](../backend/routes/travel_trips.js#L3339) |
| DELETE | `/api/travel/trips/{id}/participants/{pid}` | Staff JWT |  | Status `400`, `404`, `500` | [Source](../backend/routes/travel_trips.js#L3645) |
| PATCH | `/api/travel/trips/{id}/participants/{pid}` | Staff JWT |  | Status `400`, `404`, `500` | [Source](../backend/routes/travel_trips.js#L3439) |
| POST | `/api/travel/trips/{id}/participants/{pid}/approve` | Staff JWT |  |  | [Source](../backend/routes/travel_trips.js#L3629) |
| GET | `/api/travel/trips/{id}/participants/{pid}/consent-form/file` | Staff JWT |  | Status `400`, `404`, `500` | [Source](../backend/routes/travel_trips.js#L3131) |
| GET | `/api/travel/trips/{id}/participants/{pid}/parent-documents/{documentId}/file` | Staff JWT |  | Status `400`, `404`, `500` | [Source](../backend/routes/travel_trips.js#L3275) |
| GET | `/api/travel/trips/{id}/participants/{pid}/parent-documents/{documentId}/view-url` | Staff JWT |  | Status `400`, `404`, `500` | [Source](../backend/routes/travel_trips.js#L3211) |
| POST | `/api/travel/trips/{id}/participants/{pid}/reject` | Staff JWT |  |  | [Source](../backend/routes/travel_trips.js#L3637) |
| POST | `/api/travel/trips/{id}/participants/import` | Staff JWT |  | Status `200`, `400`, `413`, `500`<br>Upload `file` | [Source](../backend/routes/travel_trips.js#L2921) |
| GET | `/api/travel/trips/{id}/participants/import-template` | Staff JWT |  | Query `format`<br>Status `400`, `500` | [Source](../backend/routes/travel_trips.js#L2867) |
| GET | `/api/travel/trips/{id}/registrations` | Staff JWT |  | Query `status`<br>Status `400`, `500` | [Source](../backend/routes/travel_trips.js#L3684) |
| POST | `/api/travel/trips/{id}/registrations/{rid}/approve` | Staff JWT |  | Body `reviewNotes`<br>Status `409`, `500` | [Source](../backend/routes/travel_trips.js#L3873) |
| GET | `/api/travel/trips/{id}/registrations/{rid}/consent-form/file` | Staff JWT |  | Status `404`, `500` | [Source](../backend/routes/travel_trips.js#L3177) |
| GET | `/api/travel/trips/{id}/registrations/{rid}/documents/{docType}/view-url` | Staff JWT |  | Status `400`, `404`, `500` | [Source](../backend/routes/travel_trips.js#L3779) |
| GET | `/api/travel/trips/{id}/registrations/{rid}/parent-documents/{documentId}/file` | Staff JWT |  | Status `400`, `404`, `500` | [Source](../backend/routes/travel_trips.js#L3311) |
| GET | `/api/travel/trips/{id}/registrations/{rid}/parent-documents/{documentId}/view-url` | Staff JWT |  | Status `400`, `404`, `500` | [Source](../backend/routes/travel_trips.js#L3247) |
| POST | `/api/travel/trips/{id}/registrations/{rid}/reject` | Staff JWT |  | Body `reviewNotes`<br>Status `400`, `409`, `500` | [Source](../backend/routes/travel_trips.js#L4092) |
| GET | `/api/travel/trips/{id}/report.csv` | Staff JWT |  | Status `400`, `404`, `500` | [Source](../backend/routes/travel_trips.js#L1511) |
| GET | `/api/travel/trips/{tripId}/instalments` | Staff JWT |  | Query `participantId`, `status`<br>Status `400`, `500` | [Source](../backend/routes/travel_trip_billing.js#L1193) |
| POST | `/api/travel/trips/{tripId}/instalments` | Staff JWT |  | Body `amount`, `dueDate`, `instalmentIndex`, `participantId`<br>Status `201`, `400`, `500` | [Source](../backend/routes/travel_trip_billing.js#L1262) |
| DELETE | `/api/travel/trips/{tripId}/instalments/{id}` | Staff JWT |  | Status `400`, `404`, `500` | [Source](../backend/routes/travel_trip_billing.js#L1410) |
| PATCH | `/api/travel/trips/{tripId}/instalments/{id}` | Staff JWT |  | Body `amount`, `invoiceId`, `paidAmount`, `paidAt`, `status`<br>Status `400`, `404`, `500` | [Source](../backend/routes/travel_trip_billing.js#L1353) |
| POST | `/api/travel/trips/{tripId}/instalments/{id}/payment-link` | Staff JWT |  | Status `400`, `404`, `500`, `502` | [Source](../backend/routes/travel_trip_billing.js#L1456) |
| POST | `/api/travel/trips/{tripId}/instalments/{id}/sync-payment` | Staff JWT |  | Status `400`, `404`, `500` | [Source](../backend/routes/travel_trip_billing.js#L1552) |
| POST | `/api/travel/trips/{tripId}/instalments/from-plan` | Staff JWT |  | Status `201`, `500` | [Source](../backend/routes/travel_trip_billing.js#L1326) |
| POST | `/api/travel/trips/{tripId}/participants/{participantId}/digilocker/callback` | Staff JWT |  | Body `code`, `state`<br>Status `200`, `400`, `404`, `409`, `410`, `500` | [Source](../backend/routes/travel_trips.js#L4236) |
| POST | `/api/travel/trips/{tripId}/participants/{participantId}/digilocker/initiate` | Staff JWT |  | Body `redirectUri`<br>Status `200`, `400`, `500` | [Source](../backend/routes/travel_trips.js#L4195) |
| DELETE | `/api/travel/trips/{tripId}/payment-plan` | Staff JWT |  | Status `404`, `500` | [Source](../backend/routes/travel_trip_billing.js#L1170) |
| GET | `/api/travel/trips/{tripId}/payment-plan` | Staff JWT |  | Status `404`, `500` | [Source](../backend/routes/travel_trip_billing.js#L1084) |
| PUT | `/api/travel/trips/{tripId}/payment-plan` | Staff JWT |  | Body `graceDays`, `instalmentsJson`<br>Status `400`, `500` | [Source](../backend/routes/travel_trip_billing.js#L1103) |
| GET | `/api/travel/trips/{tripId}/rooming` | Staff JWT |  | Status `500` | [Source](../backend/routes/travel_trip_billing.js#L637) |
| POST | `/api/travel/trips/{tripId}/rooming` | Staff JWT |  | Body `roomNumber`, `sharingCapacity`<br>Status `201`, `400`, `403`, `409`, `500` | [Source](../backend/routes/travel_trip_billing.js#L652) |
| DELETE | `/api/travel/trips/{tripId}/rooming/{roomId}` | Staff JWT |  | Status `400`, `404`, `409`, `500` | [Source](../backend/routes/travel_trip_billing.js#L801) |
| PATCH | `/api/travel/trips/{tripId}/rooming/{roomId}` | Staff JWT |  | Status `400`, `403`, `404`, `409`, `500` | [Source](../backend/routes/travel_trip_billing.js#L716) |
| POST | `/api/travel/trips/{tripId}/rooming/auto` | Staff JWT |  | Status `403`, `500` | [Source](../backend/routes/travel_trip_billing.js#L944) |
| GET | `/api/travel/trips/{tripId}/rooming/export.pdf` | Staff JWT |  | Status `500` | [Source](../backend/routes/travel_trip_billing.js#L969) |
| GET | `/api/travel/trips/{tripId}/rooming/export.xlsx` | Staff JWT |  | Status `500` | [Source](../backend/routes/travel_trip_billing.js#L863) |
| GET | `/api/travel/trips/by-month` | Staff JWT | [TRAVEL][TMC] Trips bucketed by month (operations calendar) | Query `from`, `limit`, `offset`, `orderBy`, `status`, `to`<br>Status `400`, `500` | [Source](../backend/routes/travel_trips.js#L898) |
| GET | `/api/travel/trips/by-quarter` | Staff JWT | [TRAVEL][TMC] Trips bucketed by quarter | Query `from`, `limit`, `offset`, `orderBy`, `status`, `to`<br>Status `400`, `500` | [Source](../backend/routes/travel_trips.js#L1121) |
| GET | `/api/travel/trips/by-year` | Staff JWT | [TRAVEL][TMC] Trips bucketed by year | Query `from`, `limit`, `offset`, `orderBy`, `status`, `to`<br>Status `400`, `500` | [Source](../backend/routes/travel_trips.js#L1346) |

## api/travel/utils

| Method | Path | Access | Contract | Handler details | Source |
| --- | --- | --- | --- | --- | --- |
| GET | `/api/travel/utils/hsn-lookup` | Staff JWT |  | Query `q`<br>Status `400` | [Source](../backend/routes/travel.js#L171) |
| GET | `/api/travel/utils/state-code-lookup` | Staff JWT |  | Query `q`<br>Status `400` | [Source](../backend/routes/travel.js#L226) |
| GET | `/api/travel/utils/validate-gstin` | Staff JWT | [TRAVEL] Validate / lookup an Indian GSTIN | Query `gstin`<br>Status `400` | [Source](../backend/routes/travel.js#L75) |

## api/travel/visa

| Method | Path | Access | Contract | Handler details | Source |
| --- | --- | --- | --- | --- | --- |
| GET | `/api/travel/visa/analytics/by-month` | Staff JWT |  | Query `from`, `limit`, `offset`, `orderBy`, `status`, `to`<br>Status `400`, `500` | [Source](../backend/routes/travel_visa_analytics.js#L470) |
| GET | `/api/travel/visa/analytics/by-quarter` | Staff JWT |  | Query `from`, `limit`, `offset`, `orderBy`, `status`, `to`<br>Status `400`, `500` | [Source](../backend/routes/travel_visa_analytics.js#L738) |
| GET | `/api/travel/visa/analytics/by-year` | Staff JWT |  | Query `from`, `limit`, `offset`, `orderBy`, `status`, `to`<br>Status `400`, `500` | [Source](../backend/routes/travel_visa_analytics.js#L1006) |
| GET | `/api/travel/visa/analytics/conversion-by-readiness` | Staff JWT |  | Status `500` | [Source](../backend/routes/travel_visa_analytics.js#L205) |
| GET | `/api/travel/visa/analytics/lead-source-rate` | Staff JWT |  | Status `500` | [Source](../backend/routes/travel_visa_analytics.js#L310) |
| GET | `/api/travel/visa/analytics/rejection-recovery` | Staff JWT |  | Status `500` | [Source](../backend/routes/travel_visa_analytics.js#L107) |
| GET | `/api/travel/visa/applications` | Staff JWT |  | Query `applicationType`, `from`, `limit`, `offset`, `search`, `status`, `to`<br>Status `400`, `500` | [Source](../backend/routes/travel_visa.js#L660) |
| POST | `/api/travel/visa/applications` | Staff JWT |  | Status `201`, `400`, `404`, `500` | [Source](../backend/routes/travel_visa.js#L2060) |
| GET | `/api/travel/visa/applications/{id}` | Staff JWT |  | Status `400`, `404`, `500` | [Source](../backend/routes/travel_visa.js#L1877) |
| PATCH | `/api/travel/visa/applications/{id}` | Staff JWT |  | Status `400`, `404`, `500` | [Source](../backend/routes/travel_visa.js#L2310) |
| POST | `/api/travel/visa/applications/{id}/checklist` | Staff JWT |  | Status `201`, `400`, `500` | [Source](../backend/routes/travel_visa.js#L3694) |
| DELETE | `/api/travel/visa/applications/{id}/checklist/{itemId}` | Staff JWT |  | Status `400`, `404`, `500` | [Source](../backend/routes/travel_visa.js#L3813) |
| PATCH | `/api/travel/visa/applications/{id}/checklist/{itemId}` | Staff JWT |  | Status `400`, `404`, `500` | [Source](../backend/routes/travel_visa.js#L3751) |
| POST | `/api/travel/visa/applications/{id}/enrol-recovery` | Staff JWT |  | Status `400`, `404`, `500` | [Source](../backend/routes/travel_visa.js#L3118) |
| GET | `/api/travel/visa/applications/{id}/letters` | Staff JWT |  |  | [Source](../backend/routes/travel_visa.js#L3922) |
| DELETE | `/api/travel/visa/applications/{id}/letters/{letterId}` | Staff JWT |  | Status `404` | [Source](../backend/routes/travel_visa.js#L4282) |
| GET | `/api/travel/visa/applications/{id}/letters/download-all` | Staff JWT |  | Query `generationId`<br>Status `404` | [Source](../backend/routes/travel_visa.js#L4346) |
| POST | `/api/travel/visa/applications/{id}/letters/generate` | Staff JWT |  | Body `participantId`, `passportNumber`, `tripId`<br>Status `201`, `400`, `404`, `500` | [Source](../backend/routes/travel_visa.js#L3957) |
| POST | `/api/travel/visa/applications/{id}/letters/send` | Staff JWT |  | Body `generationId`<br>Status `404`, `500` | [Source](../backend/routes/travel_visa.js#L4178) |
| GET | `/api/travel/visa/applications/{id}/status-history` | Staff JWT |  | Query `from`, `limit`, `to`<br>Status `400`, `404`, `500` | [Source](../backend/routes/travel_visa.js#L2568) |
| GET | `/api/travel/visa/applications/by-month` | Staff JWT |  | Query `from`, `limit`, `offset`, `orderBy`, `status`, `to`<br>Status `400`, `500` | [Source](../backend/routes/travel_visa.js#L1131) |
| GET | `/api/travel/visa/applications/by-quarter` | Staff JWT |  | Query `from`, `limit`, `offset`, `orderBy`, `status`, `to`<br>Status `400`, `500` | [Source](../backend/routes/travel_visa.js#L1394) |
| GET | `/api/travel/visa/applications/by-year` | Staff JWT |  | Query `from`, `limit`, `offset`, `orderBy`, `status`, `to`<br>Status `400`, `500` | [Source](../backend/routes/travel_visa.js#L1660) |
| GET | `/api/travel/visa/applications/stats` | Staff JWT |  | Query `from`, `to`<br>Status `400`, `500` | [Source](../backend/routes/travel_visa.js#L887) |
| GET | `/api/travel/visa/checklists` | Staff JWT |  | Query `applicationType`, `destinationCountry`<br>Status `500` | [Source](../backend/routes/travel_visa.js#L3241) |
| POST | `/api/travel/visa/checklists` | Staff JWT |  | Status `201`, `400`, `500` | [Source](../backend/routes/travel_visa.js#L3314) |
| DELETE | `/api/travel/visa/checklists/{id}` | Staff JWT |  | Status `400`, `404`, `500` | [Source](../backend/routes/travel_visa.js#L3402) |
| PUT | `/api/travel/visa/checklists/{id}` | Staff JWT |  | Status `400`, `404`, `500` | [Source](../backend/routes/travel_visa.js#L3356) |
| GET | `/api/travel/visa/checklists/import-template` | Staff JWT |  | Query `format`<br>Status `500` | [Source](../backend/routes/travel_visa.js#L3425) |
| POST | `/api/travel/visa/checklists/import.csv` | Staff JWT |  | Status `400`, `500`<br>Upload `file` | [Source](../backend/routes/travel_visa.js#L3456) |
| POST | `/api/travel/visa/checklists/sources` | Staff JWT |  | Status `201`, `400`, `500` | [Source](../backend/routes/travel_visa.js#L3584) |
| DELETE | `/api/travel/visa/checklists/sources/{id}` | Staff JWT |  | Status `400`, `404`, `500` | [Source](../backend/routes/travel_visa.js#L3644) |
| GET | `/api/travel/visa/checklists/template` | Staff JWT |  | Query `applicationType`, `destinationCountry`<br>Status `400`, `500` | [Source](../backend/routes/travel_visa.js#L3287) |
| GET | `/api/travel/visa/documents/{itemId}/view-url` | Staff JWT |  | Status `400`, `403`, `404`, `500` | [Source](../backend/routes/travel_visa.js#L4616) |
| GET | `/api/travel/visa/letters/{letterId}/generated` | Staff JWT |  | Query `download`<br>Status `404` | [Source](../backend/routes/travel_visa.js#L4238) |
| GET | `/api/travel/visa/letters/{letterId}/signed` | Staff JWT |  | Query `download`<br>Status `404` | [Source](../backend/routes/travel_visa.js#L4260) |
| GET | `/api/travel/visa/quotation-templates` | Staff JWT |  | Query `applicationType`<br>Status `500` | [Source](../backend/routes/travel_visa.js#L4444) |
| POST | `/api/travel/visa/quotation-templates` | Staff JWT |  | Status `201`, `400`, `500` | [Source](../backend/routes/travel_visa.js#L4471) |
| DELETE | `/api/travel/visa/quotation-templates/{id}` | Staff JWT |  | Status `400`, `404`, `500` | [Source](../backend/routes/travel_visa.js#L4585) |
| PUT | `/api/travel/visa/quotation-templates/{id}` | Staff JWT |  | Status `400`, `404`, `500` | [Source](../backend/routes/travel_visa.js#L4523) |
| GET | `/api/travel/visa/recovery-programs` | Staff JWT |  | Query `active`, `country`, `limit`, `offset`<br>Status `500` | [Source](../backend/routes/travel_visa.js#L2978) |
| POST | `/api/travel/visa/recovery-programs` | Staff JWT |  | Status `201`, `400`, `500` | [Source](../backend/routes/travel_visa.js#L2926) |
| GET | `/api/travel/visa/recovery-programs/{id}` | Staff JWT |  | Status `400`, `404`, `500` | [Source](../backend/routes/travel_visa.js#L3017) |
| PUT | `/api/travel/visa/recovery-programs/{id}` | Staff JWT |  | Status `400`, `404`, `500` | [Source](../backend/routes/travel_visa.js#L3058) |

## api/travel/webcheckins

| Method | Path | Access | Contract | Handler details | Source |
| --- | --- | --- | --- | --- | --- |
| GET | `/api/travel/webcheckins` | Staff JWT |  | Query `contactId`, `itineraryId`, `limit`, `offset`, `status`<br>Status `400`, `500` | [Source](../backend/routes/travel_webcheckin.js#L120) |
| POST | `/api/travel/webcheckins` | Staff JWT |  | Body `airlineCode`, `assignedAgentId`, `contactId`, `departureAt`, `flightNumber`, `itineraryId`, `mealPref`, `passengerName`, `pnr`, `seatPref`, `windowOpenAt`<br>Status `201`, `400`, `403`, `500` | [Source](../backend/routes/travel_webcheckin.js#L1140) |
| DELETE | `/api/travel/webcheckins/{id}` | Staff JWT |  | Status `204`, `400`, `404`, `500` | [Source](../backend/routes/travel_webcheckin.js#L1495) |
| GET | `/api/travel/webcheckins/{id}` | Staff JWT |  | Status `400`, `404`, `500` | [Source](../backend/routes/travel_webcheckin.js#L1119) |
| PATCH | `/api/travel/webcheckins/{id}` | Staff JWT |  | Body `assignedAgentId`, `attemptsJson`, `automationSkipped`, `boardingPassUrl`, `mealPref`, `seatPref`, `status`<br>Status `400`, `404`, `500` | [Source](../backend/routes/travel_webcheckin.js#L1237) |
| POST | `/api/travel/webcheckins/{id}/automation/retry` | Staff JWT |  | Status `409` | [Source](../backend/routes/travel_webcheckin.js#L1481) |
| POST | `/api/travel/webcheckins/{id}/deliver` | Staff JWT |  | Header `host`<br>Status `400`, `404`, `409`, `500` | [Source](../backend/routes/travel_webcheckin.js#L1387) |
| POST | `/api/travel/webcheckins/{id}/upload-boarding-pass` | Staff JWT |  | Status `400`, `404`, `500`, `502` | [Source](../backend/routes/travel_webcheckin.js#L1308) |
| GET | `/api/travel/webcheckins/by-month` | Staff JWT |  | Query `from`, `limit`, `offset`, `orderBy`, `to`<br>Status `400`, `500` | [Source](../backend/routes/travel_webcheckin.js#L450) |
| GET | `/api/travel/webcheckins/by-quarter` | Staff JWT |  | Query `from`, `limit`, `offset`, `orderBy`, `to`<br>Status `400`, `500` | [Source](../backend/routes/travel_webcheckin.js#L664) |
| GET | `/api/travel/webcheckins/by-year` | Staff JWT |  | Query `from`, `limit`, `offset`, `orderBy`, `to`<br>Status `400`, `500` | [Source](../backend/routes/travel_webcheckin.js#L891) |
| GET | `/api/travel/webcheckins/stats` | Staff JWT |  | Query `from`, `to`<br>Status `400`, `500` | [Source](../backend/routes/travel_webcheckin.js#L236) |
| GET | `/api/travel/webcheckins/upcoming` | Staff JWT |  | Status `500` | [Source](../backend/routes/travel_webcheckin.js#L163) |

## api/travel/whatsapp

| Method | Path | Access | Contract | Handler details | Source |
| --- | --- | --- | --- | --- | --- |
| POST | `/api/travel/whatsapp/connect` | Staff JWT |  | Body `deviceId`, `reset`<br>Status `409`, `500` | [Source](../backend/routes/travel_whatsapp.js#L276) |
| POST | `/api/travel/whatsapp/disconnect` | Staff JWT |  | Body `deviceId`, `logout`<br>Status `500` | [Source](../backend/routes/travel_whatsapp.js#L476) |
| POST | `/api/travel/whatsapp/heartbeat` | Staff JWT |  | Body `deviceId`<br>Status `500` | [Source](../backend/routes/travel_whatsapp.js#L356) |
| POST | `/api/travel/whatsapp/import` | Staff JWT |  | Status `500` | [Source](../backend/routes/travel_whatsapp.js#L413) |
| GET | `/api/travel/whatsapp/me` | Staff JWT |  | Status `500` | [Source](../backend/routes/travel_whatsapp.js#L517) |
| PUT | `/api/travel/whatsapp/me` | Staff JWT |  | Body `about`, `name` | [Source](../backend/routes/travel_whatsapp.js#L535) |
| DELETE | `/api/travel/whatsapp/me/avatar` | Staff JWT |  |  | [Source](../backend/routes/travel_whatsapp.js#L590) |
| POST | `/api/travel/whatsapp/me/avatar` | Staff JWT |  | Status `400`<br>Upload `file` | [Source](../backend/routes/travel_whatsapp.js#L561) |
| GET | `/api/travel/whatsapp/media` | Route-level | [PUBLIC] Proxy media download from Wati | Query `fileName`<br>Status `400`, `404`, `502` | [Source](../backend/routes/travel_whatsapp.js#L208) |
| GET | `/api/travel/whatsapp/qr` | Staff JWT |  |  | [Source](../backend/routes/travel_whatsapp.js#L336) |
| POST | `/api/travel/whatsapp/send` | Staff JWT | Send a WhatsApp template message via Wati | Body `body`, `parameters`, `templateName`, `to`<br>Status `201`, `400`, `422`, `500`, `502` | [Source](../backend/routes/travel_whatsapp.js#L767) |
| POST | `/api/travel/whatsapp/send-media` | Staff JWT | Send a WhatsApp media message (image, doc, etc.) | Body `caption`, `to`<br>Status `201`, `400`, `422`, `500`, `502`<br>Upload `file` | [Source](../backend/routes/travel_whatsapp.js#L924) |
| GET | `/api/travel/whatsapp/status` | Staff JWT | Read the travel WhatsApp connection status |  | [Source](../backend/routes/travel_whatsapp.js#L249) |
| POST | `/api/travel/whatsapp/sync` | Staff JWT | Trigger a Wati conversation sync (operator manual) |  | [Source](../backend/routes/travel_whatsapp.js#L1064) |
| GET | `/api/travel/whatsapp/templates` | Staff JWT | List Wati-side approved templates | Status `502` | [Source](../backend/routes/travel_whatsapp.js#L736) |
| POST | `/api/travel/whatsapp/threads/{id}/backfill-history` | Staff JWT |  | Status `400`, `404`, `500` | [Source](../backend/routes/travel_whatsapp.js#L441) |
| GET | `/api/travel/whatsapp/webhook` | Route-level | [PUBLIC] Wati webhook verification handshake |  | [Source](../backend/routes/travel_whatsapp.js#L1287) |
| POST | `/api/travel/whatsapp/webhook` | Route-level | [PUBLIC] Wati inbound webhook | Query `token`<br>Status `401` | [Source](../backend/routes/travel_whatsapp.js#L1292) |

## api/uploads

| Method | Path | Access | Contract | Handler details | Source |
| --- | --- | --- | --- | --- | --- |
| POST | `/api/uploads/document` | Staff JWT |  | Status `500` | [Source](../backend/routes/file-uploads.js#L122) |
| POST | `/api/uploads/documents` | Staff JWT |  | Status `500` | [Source](../backend/routes/file-uploads.js#L167) |
| DELETE | `/api/uploads/file/{fileKey}` | Staff JWT |  | Status `500` | [Source](../backend/routes/file-uploads.js#L218) |
| POST | `/api/uploads/image` | Staff JWT |  | Body `purpose`<br>Status `400`, `500` | [Source](../backend/routes/file-uploads.js#L42) |
| POST | `/api/uploads/images` | Staff JWT |  | Status `500` | [Source](../backend/routes/file-uploads.js#L88) |

## api/user

| Method | Path | Access | Contract | Handler details | Source |
| --- | --- | --- | --- | --- | --- |
| GET | `/api/user/theme` | Staff JWT | Get the caller's saved theme preference | Status `404`, `500` | [Source](../backend/routes/user_preferences.js#L43) |
| PUT | `/api/user/theme` | Staff JWT | Update the caller's theme preference | Body `theme`<br>Status `400`, `404`, `500` | [Source](../backend/routes/user_preferences.js#L63) |

## api/users

| Method | Path | Access | Contract | Handler details | Source |
| --- | --- | --- | --- | --- | --- |
| PUT | `/api/users/{userId}/availability` | Staff JWT |  | Body `isAvailable`<br>Status `400`, `403`, `404`, `500` | [Source](../backend/routes/users.js#L215) |
| GET | `/api/users/{userId}/permissions` | Staff JWT |  | Status `400`, `403`, `404`, `500` | [Source](../backend/routes/users.js#L32) |
| POST | `/api/users/{userId}/roles` | Staff JWT |  |  | [Source](../backend/routes/users.js#L148) |
| PUT | `/api/users/me/availability` | Staff JWT |  | Body `isAvailable`<br>Status `400`, `500` | [Source](../backend/routes/users.js#L185) |

## api/v1/external

| Method | Path | Access | Contract | Handler details | Source |
| --- | --- | --- | --- | --- | --- |
| GET | `/api/v1/external/appointments` | Route-level | [EXTERNAL][WELLNESS] List wellness appointments visible to the API key | Query `date`, `from`, `limit`, `locationId`, `offset`, `status`, `to`<br>Status `500` | [Source](../backend/routes/external.js#L1269) |
| POST | `/api/v1/external/appointments` | Route-level | [EXTERNAL][WELLNESS] Book a wellness appointment from the partner | Body `doctorId`, `locationId`, `notes`, `patientId`, `serviceId`, `slotStart`, `status`<br>Status `201`, `400`, `500` | [Source](../backend/routes/external.js#L1305) |
| POST | `/api/v1/external/calls` | Route-level | [EXTERNAL] Record a call session (placement + recording metadata) | Body `agentUserId`, `calleeNumber`, `callerNumber`, `contactId`, `direction`, `durationSec`, `notes`, `phone`, `provider`, `providerCallId`, `recordingUrl`, `status`<br>Status `201`, `400`, `500` | [Source](../backend/routes/external.js#L845) |
| PATCH | `/api/v1/external/calls/{id}` | Route-level | [EXTERNAL] Late-bind a transcript / sentiment to an existing call | Body `durationSec`, `status`, `transcriptUrl`<br>Status `404`, `500` | [Source](../backend/routes/external.js#L913) |
| GET | `/api/v1/external/contacts` | Route-level | [EXTERNAL] List contacts visible to this API key | Query `createdSince`, `limit`, `offset`, `q`, `source`, `status`<br>Status `400`, `500` | [Source](../backend/routes/external.js#L276) |
| GET | `/api/v1/external/contacts/{id}` | Route-level |  | Status `404`, `500` | [Source](../backend/routes/external.js#L346) |
| GET | `/api/v1/external/contacts/lookup` | Route-level | [EXTERNAL] Lookup contact by phone or email | Query `email`, `phone`<br>Status `400`, `404`, `500` | [Source](../backend/routes/external.js#L322) |
| GET | `/api/v1/external/health` | Route-level | [EXTERNAL] API-key liveness probe |  | [Source](../backend/routes/external.js#L43) |
| GET | `/api/v1/external/leads` | Route-level | [EXTERNAL] Poll for newly-assigned leads (long-polling friendly) | Query `limit`, `since`, `source`<br>Status `500` | [Source](../backend/routes/external.js#L425) |
| POST | `/api/v1/external/leads` | Route-level | [EXTERNAL] Push a new lead into the CRM | Body `billingStateCode`, `callifiedCampaignId`, `company`, `companySize`, `email`, `externalId`, `industry`, `leadgen_id`, `linkedin`, `metaJson`, `name`, `note`, `phone`, `phoneCountry`, `stateCode`, `title`, `treatmentOfInterest`, `utm`, `website`<br>Status `200`, `400`, `403`, `500` | [Source](../backend/routes/external.js#L450) |
| PATCH | `/api/v1/external/leads/{id}/stage` | Route-level | [EXTERNAL] Move a lead to a new pipeline stage | Body `stage`, `status`<br>Status `400`, `404`, `500` | [Source](../backend/routes/external.js#L769) |
| GET | `/api/v1/external/locations` | Route-level | [EXTERNAL][WELLNESS] List clinic locations | Status `500` | [Source](../backend/routes/external.js#L1110) |
| GET | `/api/v1/external/me` | Route-level | [EXTERNAL] Get the partner identity tied to the API key |  | [Source](../backend/routes/external.js#L253) |
| POST | `/api/v1/external/messages` | Route-level | [EXTERNAL] Push an SMS / WhatsApp message into the CRM thread | Body `body`, `channel`, `contactId`, `content`, `direction`, `from`, `mediaType`, `mediaUrl`, `phone`, `providerMsgId`, `status`, `text`, `to`<br>Status `201`, `400`, `500` | [Source](../backend/routes/external.js#L1027) |
| GET | `/api/v1/external/patients/{id}` | Route-level |  | Status `404`, `500` | [Source](../backend/routes/external.js#L395) |
| GET | `/api/v1/external/patients/lookup` | Route-level | [EXTERNAL][WELLNESS] Lookup patient by phone (wellness tenants only) | Query `email`, `phone`<br>Status `400`, `404`, `500` | [Source](../backend/routes/external.js#L366) |
| GET | `/api/v1/external/plot-inventory` | Route-level | [EXTERNAL][GENERIC] List safe plot/site inventory | Query `availability`, `limit`, `offset`, `pickupLocationId`, `q`<br>Status `400`, `500` | [Source](../backend/routes/external.js#L1133) |
| GET | `/api/v1/external/services` | Route-level | [EXTERNAL][WELLNESS] List service catalog | Query `category`, `limit`, `offset`, `tier`<br>Status `500` | [Source](../backend/routes/external.js#L1077) |
| GET | `/api/v1/external/staff` | Route-level | [EXTERNAL][WELLNESS] List staff (doctors / professionals) | Status `500` | [Source](../backend/routes/external.js#L1096) |
| GET | `/api/v1/external/transcripts` | Route-level |  | Query `callId`, `from`, `limit`, `offset`, `to`<br>Status `500` | [Source](../backend/routes/external.js#L939) |
| POST | `/api/v1/external/transcripts` | Route-level |  | Body `callId`, `transcript`, `transcriptUrl`<br>Status `400`, `404`, `500` | [Source](../backend/routes/external.js#L995) |
| GET | `/api/v1/external/webhooks` | Route-level |  | Status `500` | [Source](../backend/routes/external.js#L1382) |
| POST | `/api/v1/external/webhooks` | Route-level |  | Body `event`, `events`, `url`<br>Status `201`, `400`, `500` | [Source](../backend/routes/external.js#L1340) |
| DELETE | `/api/v1/external/webhooks/{id}` | Route-level |  | Status `404`, `500` | [Source](../backend/routes/external.js#L1395) |

## api/v1/flight-plugin

| Method | Path | Access | Contract | Handler details | Source |
| --- | --- | --- | --- | --- | --- |
| POST | `/api/v1/flight-plugin/agent-quotes` | Route-level |  | Status `201`, `400`, `403`, `404`, `500` | [Source](../backend/routes/travel_flight_quotes.js#L254) |
| POST | `/api/v1/flight-plugin/extract-hotel-prices` | Route-level |  | Status `200`, `500` | [Source](../backend/routes/travel_flight_quotes.js#L133) |
| POST | `/api/v1/flight-plugin/extract-prices` | Route-level |  | Body `tripType`<br>Status `200`, `500`, `504` | [Source](../backend/routes/travel_flight_quotes.js#L111) |
| POST | `/api/v1/flight-plugin/quotes` | Route-level |  | Status `201`, `400`, `404`, `500` | [Source](../backend/routes/travel_flight_quotes.js#L143) |

## api/v1/flyers

| Method | Path | Access | Contract | Handler details | Source |
| --- | --- | --- | --- | --- | --- |
| POST | `/api/v1/flyers/{id}/revoke-share` | Staff JWT |  | Status `200`, `400`, `403`, `404`, `500` | [Source](../backend/routes/travel_flyer_public.js#L353) |
| POST | `/api/v1/flyers/{id}/share` | Staff JWT |  | Body `expiresInSec`<br>Status `200`, `400`, `403`, `404`, `500` | [Source](../backend/routes/travel_flyer_public.js#L222) |
| GET | `/api/v1/flyers/public/{slug}` | Route-level |  | Query `embed`, `format`, `t`<br>Status `200`, `400`, `401`, `500` | [Source](../backend/routes/travel_flyer_public.js#L509) |
| GET | `/api/v1/flyers/public/{slug}/meta` | Route-level |  | Query `embed`, `t`<br>Status `200`, `401`, `500` | [Source](../backend/routes/travel_flyer_public.js#L613) |

## api/v1/invoices

| Method | Path | Access | Contract | Handler details | Source |
| --- | --- | --- | --- | --- | --- |
| GET | `/api/v1/invoices` | Staff JWT | List invoices (v1 — modern envelope) | Query `fields`, `subBrand`<br>Status `400`, `500` | [Source](../backend/routes/billing.js#L1052) |
| POST | `/api/v1/invoices` | Staff JWT |  | Body `amount`, `billingAddress`, `contactId`, `currency`, `customerAddress`, `customerEmail`, `customerName`, `customerPhone`, `dealId`, `dueDate`, `gstin`, `issuedDate`, `lineItems`, `patientId`, `paymentAllocations`, `paymentMode`, `shippingAddress`, `subBrand`, `visitId`<br>Status `201`, `400`, `409`, `500` | [Source](../backend/routes/billing.js#L1342) |
| DELETE | `/api/v1/invoices/{id}` | Staff JWT |  |  | [Source](../backend/routes/billing.js#L4207) |
| GET | `/api/v1/invoices/{id}` | Staff JWT |  | Status `400`, `404`, `500` | [Source](../backend/routes/billing.js#L1304) |
| PATCH | `/api/v1/invoices/{id}` | Staff JWT |  | Body `amount`, `dueDate`, `isRecurring`, `recurFrequency`<br>Status `400`, `404`, `422`, `500` | [Source](../backend/routes/billing.js#L2102) |
| POST | `/api/v1/invoices/{id}/complete` | Staff JWT |  |  | [Source](../backend/routes/v1_invoices.js#L233) |
| POST | `/api/v1/invoices/{id}/credit-note` | Staff JWT |  | Body `amount`, `reason`<br>Status `201`, `400`, `404`, `500` | [Source](../backend/routes/billing.js#L4113) |
| POST | `/api/v1/invoices/{id}/mark-paid` | Staff JWT |  | Body `paidAt`, `paymentMethod`, `transactionRef`<br>Status `200`, `400`, `404`, `422`, `500` | [Source](../backend/routes/billing.js#L2217) |
| POST | `/api/v1/invoices/{id}/pay` | Staff JWT |  | Body `paymentMethod`<br>Status `404`, `500` | [Source](../backend/routes/billing.js#L2380) |
| PUT | `/api/v1/invoices/{id}/pay` | Staff JWT |  | Body `paymentMethod`<br>Status `404`, `500` | [Source](../backend/routes/billing.js#L2465) |
| POST | `/api/v1/invoices/{id}/payment-link` | Staff JWT |  | Status `400`, `404`, `500`, `502` | [Source](../backend/routes/billing.js#L3991) |
| POST | `/api/v1/invoices/{id}/payments` | Staff JWT |  | Body `amount`, `currency`, `gateway`, `method`, `reference`<br>Status `201`, `400`, `404`, `409`, `500` | [Source](../backend/routes/v1_invoices.js#L61) |
| GET | `/api/v1/invoices/{id}/pdf` | Staff JWT |  | Status `404`, `500` | [Source](../backend/routes/billing.js#L3682) |
| PUT | `/api/v1/invoices/{id}/recurring` | Staff JWT |  | Body `isRecurring`, `recurFrequency`<br>Status `404`, `500` | [Source](../backend/routes/billing.js#L3878) |
| POST | `/api/v1/invoices/{id}/refund` | Staff JWT |  | Body `reason`<br>Status `400`, `404`, `500` | [Source](../backend/routes/billing.js#L4047) |
| POST | `/api/v1/invoices/{id}/void` | Staff JWT |  |  | [Source](../backend/routes/billing.js#L3982) |
| PUT | `/api/v1/invoices/{id}/void` | Staff JWT |  |  | [Source](../backend/routes/billing.js#L3975) |
| GET | `/api/v1/invoices/export/ca-summary.csv` | Staff JWT |  | Status `200`, `400`, `404`, `500` | [Source](../backend/routes/billing.js#L876) |
| GET | `/api/v1/invoices/export/tally.xml` | Staff JWT |  | Status `200`, `400`, `404`, `500` | [Source](../backend/routes/billing.js#L818) |
| POST | `/api/v1/invoices/public/confirm-payment` | Staff JWT |  | Body `razorpay_payment_id`, `razorpay_payment_link_id`, `razorpay_payment_link_reference_id`, `razorpay_payment_link_status`, `razorpay_signature`<br>Status `400`, `404`, `500` | [Source](../backend/routes/billing.js#L2557) |
| GET | `/api/v1/invoices/public/receipt` | Staff JWT |  | Query `plinkId`<br>Status `200`, `400`, `404`, `500` | [Source](../backend/routes/billing.js#L3176) |
| POST | `/api/v1/invoices/recurring/run` | Staff JWT |  | Status `500` | [Source](../backend/routes/billing.js#L4241) |
| GET | `/api/v1/invoices/stats` | Staff JWT |  | Query `from`, `to`<br>Status `400`, `500` | [Source](../backend/routes/billing.js#L1201) |

## api/v1/voyagr

| Method | Path | Access | Contract | Handler details | Source |
| --- | --- | --- | --- | --- | --- |
| POST | `/api/v1/voyagr/leads` | Route-level |  | Body `email`<br>Status `200`, `201`, `500` | [Source](../backend/routes/voyagr.js#L258) |

## api/voice

| Method | Path | Access | Contract | Handler details | Source |
| --- | --- | --- | --- | --- | --- |
| POST | `/api/voice/call` | Staff JWT |  | Body `contactId`, `to`<br>Status `400`, `500` | [Source](../backend/routes/voice.js#L84) |
| POST | `/api/voice/end/{sessionId}` | Staff JWT |  | Status `403`, `404`, `500` | [Source](../backend/routes/voice.js#L219) |
| GET | `/api/voice/sessions` | Staff JWT |  | Status `500` | [Source](../backend/routes/voice.js#L204) |
| POST | `/api/voice/token` | Staff JWT |  | Status `500` | [Source](../backend/routes/voice.js#L46) |
| POST | `/api/voice/webhook/status` | Route-level |  | Body `CallDuration`, `CallSid`, `CallStatus`, `Duration`, `From`, `RecordingUrl`, `To`<br>Status `400`, `500` | [Source](../backend/routes/voice.js#L122) |
| POST | `/api/voice/webhook/twiml` | Route-level |  | Body `To`, `to` | [Source](../backend/routes/voice.js#L191) |

## api/voice-transcription

| Method | Path | Access | Contract | Handler details | Source |
| --- | --- | --- | --- | --- | --- |
| POST | `/api/voice-transcription/call/{callLogId}` | Staff JWT |  | Status `400`, `404`, `429`, `500` | [Source](../backend/routes/voice_transcription.js#L257) |
| GET | `/api/voice-transcription/providers` | Staff JWT |  | Status `500` | [Source](../backend/routes/voice_transcription.js#L223) |
| POST | `/api/voice-transcription/summarize/{callLogId}` | Staff JWT |  | Status `400`, `404`, `429`, `500` | [Source](../backend/routes/voice_transcription.js#L313) |
| POST | `/api/voice-transcription/transcribe-url` | Staff JWT |  | Body `audioUrl`<br>Status `400`, `429`, `500` | [Source](../backend/routes/voice_transcription.js#L241) |
| POST | `/api/voice-transcription/voice-session/{sessionId}` | Staff JWT |  | Status `400`, `404`, `429`, `500` | [Source](../backend/routes/voice_transcription.js#L286) |

## api/wallet

| Method | Path | Access | Contract | Handler details | Source |
| --- | --- | --- | --- | --- | --- |
| GET | `/api/wallet/{patientId}/balance` | Staff JWT |  | Status `400`, `404`, `500` | [Source](../backend/routes/wallet.js#L417) |
| POST | `/api/wallet/{patientId}/redeem` | Staff JWT |  | Body `amountCents`, `sourceId`, `sourceType`<br>Status `400`, `404`, `500` | [Source](../backend/routes/wallet.js#L848) |
| POST | `/api/wallet/{patientId}/topup` | Staff JWT |  | Body `amountCents`, `paymentMethod`<br>Status `400`, `404`, `500` | [Source](../backend/routes/wallet.js#L608) |
| GET | `/api/wallet/{patientId}/transactions` | Staff JWT |  | Query `limit`, `offset`<br>Status `400`, `404`, `500` | [Source](../backend/routes/wallet.js#L485) |
| POST | `/api/wallet/admin/run-expiry` | Staff JWT |  | Body `confirmDestructive`<br>Status `400`, `500` | [Source](../backend/routes/wallet_admin.js#L72) |
| GET | `/api/wallet/by-month` | Staff JWT |  | Query `from`, `limit`, `offset`, `orderBy`, `to`<br>Status `400`, `500` | [Source](../backend/routes/wallet.js#L279) |
| GET | `/api/wallet/rules` | Staff JWT | List wallet bonus rules | Query `includeInactive`<br>Status `401`, `403`, `500` | [Source](../backend/routes/wallet_rules.js#L144) |
| POST | `/api/wallet/rules` | Staff JWT | Create a wallet bonus rule (ADMIN) | Body `active`, `bonusPercent`, `minAmountCents`, `name`, `validFrom`, `validTo`, `validityMonths`<br>Status `201`, `400`, `500` | [Source](../backend/routes/wallet_rules.js#L301) |
| DELETE | `/api/wallet/rules/{id}` | Staff JWT | Delete a wallet bonus rule (ADMIN) | Status `400`, `404`, `500` | [Source](../backend/routes/wallet_rules.js#L410) |
| PUT | `/api/wallet/rules/{id}` | Staff JWT | Update a wallet bonus rule (ADMIN) | Body `active`, `bonusPercent`, `minAmountCents`, `name`, `validFrom`, `validTo`, `validityMonths`<br>Status `400`, `404`, `500` | [Source](../backend/routes/wallet_rules.js#L348) |
| GET | `/api/wallet/rules/stats` | Staff JWT | Wallet bonus rule rollup | Query `from`, `to`<br>Status `400`, `401`, `403`, `500` | [Source](../backend/routes/wallet_rules.js#L197) |
| GET | `/api/wallet/stats` | Staff JWT |  | Query `from`, `to`<br>Status `400`, `500` | [Source](../backend/routes/wallet.js#L135) |

## api/web-visitors

| Method | Path | Access | Contract | Handler details | Source |
| --- | --- | --- | --- | --- | --- |
| GET | `/api/web-visitors` | Staff JWT | List anonymous web visitors (pixel events) | Query `days`, `fields`<br>Status `500` | [Source](../backend/routes/web_visitors.js#L147) |
| GET | `/api/web-visitors/{id}` | Staff JWT |  | Status `404`, `500` | [Source](../backend/routes/web_visitors.js#L220) |
| POST | `/api/web-visitors/identify` | Staff JWT |  | Body `email`, `sessionId`<br>Status `400`, `404`, `500` | [Source](../backend/routes/web_visitors.js#L82) |
| GET | `/api/web-visitors/stats` | Staff JWT |  | Status `500` | [Source](../backend/routes/web_visitors.js#L116) |
| POST | `/api/web-visitors/track` | Route-level |  | Body `country`, `ipAddress`, `sessionId`, `url`, `userAgent`<br>Header `user-agent`, `x-forwarded-for`<br>Status `400`, `500` | [Source](../backend/routes/web_visitors.js#L24) |

## api/wellness/activetreatment

| Method | Path | Access | Contract | Handler details | Source |
| --- | --- | --- | --- | --- | --- |
| GET | `/api/wellness/activetreatment` | Staff JWT |  |  | [Source](../backend/routes/wellness.js#L1203) |

## api/wellness/ai-provider-config

| Method | Path | Access | Contract | Handler details | Source |
| --- | --- | --- | --- | --- | --- |
| DELETE | `/api/wellness/ai-provider-config` | Staff JWT |  | Status `204`, `500` | [Source](../backend/routes/wellness_ai_config.js#L140) |
| GET | `/api/wellness/ai-provider-config` | Staff JWT |  | Status `500` | [Source](../backend/routes/wellness_ai_config.js#L41) |
| POST | `/api/wellness/ai-provider-config` | Staff JWT |  |  | [Source](../backend/routes/wellness_ai_config.js#L65) |
| POST | `/api/wellness/ai-provider-config/test` | Staff JWT |  | Status `404`, `502` | [Source](../backend/routes/wellness_ai_config.js#L91) |

## api/wellness/appointments

| Method | Path | Access | Contract | Handler details | Source |
| --- | --- | --- | --- | --- | --- |
| POST | `/api/wellness/appointments/{id}/cancel` | Staff JWT |  | Status `404`, `500` | [Source](../backend/routes/wellness.js#L21629) |
| POST | `/api/wellness/appointments/book` | Staff JWT |  |  | [Source](../backend/routes/wellness.js#L21155) |
| POST | `/api/wellness/appointments/book-and-pay` | Staff JWT |  | Body `appointmentDate`, `appointmentTime`, `bookingType`, `doctorId`, `membershipId`, `patientId`, `reason`, `serviceId`<br>Status `201`, `400`, `404`, `409`, `500`, `502`, `503` | [Source](../backend/routes/wellness.js#L21182) |
| POST | `/api/wellness/appointments/book-for-patient` | Staff JWT |  |  | [Source](../backend/routes/wellness.js#L21159) |
| GET | `/api/wellness/appointments/booking-patients` | Staff JWT |  | Query `q`<br>Status `500` | [Source](../backend/routes/wellness.js#L20851) |
| POST | `/api/wellness/appointments/booking-patients` | Staff JWT |  | Body `email`, `name`, `phone`<br>Status `201`, `500` | [Source](../backend/routes/wellness.js#L20884) |
| GET | `/api/wellness/appointments/booking-patients/{patientId}/context` | Staff JWT |  | Status `400`, `404`, `500` | [Source](../backend/routes/wellness.js#L20988) |
| POST | `/api/wellness/appointments/confirm-payment` | Staff JWT |  | Body `paymentId`, `razorpay_order_id`, `razorpay_payment_id`, `razorpay_signature`<br>Status `400`, `404`, `500`, `503` | [Source](../backend/routes/wellness.js#L21328) |
| GET | `/api/wellness/appointments/my` | Staff JWT |  | Status `500` | [Source](../backend/routes/wellness.js#L21520) |
| GET | `/api/wellness/appointments/my-memberships` | Staff JWT |  | Status `500` | [Source](../backend/routes/wellness.js#L21573) |

## api/wellness/audit

| Method | Path | Access | Contract | Handler details | Source |
| --- | --- | --- | --- | --- | --- |
| ALL | `/api/wellness/audit` | Staff JWT |  |  | [Source](../backend/routes/wellness.js#L647) |
| ALL | `/api/wellness/audit/*` | Staff JWT |  |  | [Source](../backend/routes/wellness.js#L648) |

## api/wellness/auto-consumption-rules

| Method | Path | Access | Contract | Handler details | Source |
| --- | --- | --- | --- | --- | --- |
| GET | `/api/wellness/auto-consumption-rules` | Staff JWT |  | Query `isActive`, `serviceId`<br>Status `500` | [Source](../backend/routes/inventory.js#L1388) |
| POST | `/api/wellness/auto-consumption-rules` | Staff JWT |  | Body `isActive`, `productId`, `quantityPerVisit`, `serviceId`, `unit`<br>Status `201`, `400`, `409`, `500` | [Source](../backend/routes/inventory.js#L1441) |
| DELETE | `/api/wellness/auto-consumption-rules/{id}` | Staff JWT |  | Status `204`, `404`, `500` | [Source](../backend/routes/inventory.js#L1558) |
| PUT | `/api/wellness/auto-consumption-rules/{id}` | Staff JWT |  | Body `isActive`, `quantityPerVisit`, `unit`<br>Status `400`, `404`, `500` | [Source](../backend/routes/inventory.js#L1509) |

## api/wellness/block-times

| Method | Path | Access | Contract | Handler details | Source |
| --- | --- | --- | --- | --- | --- |
| GET | `/api/wellness/block-times` | Staff JWT | [WELLNESS] List non-bookable time blocks per doctor | Query `endDate`, `startDate`, `userId`<br>Status `500` | [Source](../backend/routes/block-times.js#L8) |
| POST | `/api/wellness/block-times` | Staff JWT |  | Body `endAt`, `reason`, `recurring`, `startAt`, `targetUserId`<br>Status `201`, `400`, `404`, `500` | [Source](../backend/routes/block-times.js#L83) |
| DELETE | `/api/wellness/block-times/{id}` | Staff JWT |  | Status `404`, `500` | [Source](../backend/routes/block-times.js#L183) |
| PATCH | `/api/wellness/block-times/{id}` | Staff JWT |  | Body `endAt`, `reason`, `recurring`, `startAt`<br>Status `400`, `404`, `500` | [Source](../backend/routes/block-times.js#L136) |
| GET | `/api/wellness/block-times/user/{userId}` | Staff JWT |  | Query `endDate`, `startDate`<br>Status `500` | [Source](../backend/routes/block-times.js#L48) |

## api/wellness/branding

| Method | Path | Access | Contract | Handler details | Source |
| --- | --- | --- | --- | --- | --- |
| GET | `/api/wellness/branding` | Staff JWT |  | Status `404`, `500` | [Source](../backend/routes/wellness.js#L17270) |
| PUT | `/api/wellness/branding/color` | Staff JWT |  | Body `brandColor`<br>Status `400`, `500` | [Source](../backend/routes/wellness.js#L17213) |
| DELETE | `/api/wellness/branding/logo` | Staff JWT |  | Status `500` | [Source](../backend/routes/wellness.js#L17192) |
| POST | `/api/wellness/branding/logo` | Staff JWT |  | Status `400`, `500`<br>Upload `logo` | [Source](../backend/routes/wellness.js#L17113) |
| PUT | `/api/wellness/branding/theme-color` | Staff JWT |  | Body `themeColor`<br>Status `400`, `500`, `503` | [Source](../backend/routes/wellness.js#L17236) |

## api/wellness/callified

| Method | Path | Access | Contract | Handler details | Source |
| --- | --- | --- | --- | --- | --- |
| GET | `/api/wellness/callified/campaigns` | Staff JWT |  |  | [Source](../backend/routes/wellness_callified.js#L284) |
| POST | `/api/wellness/callified/leads/{leadId}/ai-call` | Staff JWT |  |  | [Source](../backend/routes/wellness_callified.js#L563) |
| GET | `/api/wellness/callified/leads/{leadId}/context` | Staff JWT |  |  | [Source](../backend/routes/wellness_callified.js#L558) |
| POST | `/api/wellness/callified/leads/{leadId}/manual-call` | Staff JWT |  |  | [Source](../backend/routes/wellness_callified.js#L568) |
| POST | `/api/wellness/callified/patients/{patientId}/ai-call` | Staff JWT |  |  | [Source](../backend/routes/wellness_callified.js#L540) |
| GET | `/api/wellness/callified/patients/{patientId}/context` | Staff JWT |  |  | [Source](../backend/routes/wellness_callified.js#L535) |
| POST | `/api/wellness/callified/patients/{patientId}/manual-call` | Staff JWT |  |  | [Source](../backend/routes/wellness_callified.js#L545) |
| GET | `/api/wellness/callified/status` | Staff JWT |  |  | [Source](../backend/routes/wellness_callified.js#L262) |
| POST | `/api/wellness/callified/visits/{visitId}/ai-call` | Staff JWT |  |  | [Source](../backend/routes/wellness_callified.js#L517) |
| GET | `/api/wellness/callified/visits/{visitId}/context` | Staff JWT |  |  | [Source](../backend/routes/wellness_callified.js#L512) |
| POST | `/api/wellness/callified/visits/{visitId}/manual-call` | Staff JWT |  |  | [Source](../backend/routes/wellness_callified.js#L522) |

## api/wellness/cashback-rules

| Method | Path | Access | Contract | Handler details | Source |
| --- | --- | --- | --- | --- | --- |
| GET | `/api/wellness/cashback-rules` | Staff JWT |  | Query `isActive`<br>Status `500` | [Source](../backend/routes/wellness.js#L20167) |
| POST | `/api/wellness/cashback-rules` | Staff JWT |  | Body `earnPercent`, `expiresAt`, `isActive`, `minSpend`, `name`, `serviceIds`<br>Status `201`, `400`, `500` | [Source](../backend/routes/wellness.js#L20187) |
| DELETE | `/api/wellness/cashback-rules/{id}` | Staff JWT |  | Status `204`, `404`, `500` | [Source](../backend/routes/wellness.js#L20309) |
| PUT | `/api/wellness/cashback-rules/{id}` | Staff JWT |  | Status `400`, `404`, `500` | [Source](../backend/routes/wellness.js#L20232) |

## api/wellness/consent-templates

| Method | Path | Access | Contract | Handler details | Source |
| --- | --- | --- | --- | --- | --- |
| GET | `/api/wellness/consent-templates` | Staff JWT |  | Status `500` | [Source](../backend/routes/wellness.js#L5702) |
| POST | `/api/wellness/consent-templates` | Staff JWT |  | Body `body`, `isActive`, `key`, `label`, `language`<br>Status `201`, `400`, `409`, `500` | [Source](../backend/routes/wellness.js#L5716) |
| DELETE | `/api/wellness/consent-templates/{id}` | Staff JWT |  | Status `400`, `404`, `500` | [Source](../backend/routes/wellness.js#L5792) |
| PUT | `/api/wellness/consent-templates/{id}` | Staff JWT |  | Body `body`, `isActive`, `label`, `language`<br>Status `400`, `404`, `500` | [Source](../backend/routes/wellness.js#L5759) |

## api/wellness/consents

| Method | Path | Access | Contract | Handler details | Source |
| --- | --- | --- | --- | --- | --- |
| GET | `/api/wellness/consents` | Staff JWT | [WELLNESS] List consent forms | Query `limit`, `patientId`<br>Status `500` | [Source](../backend/routes/wellness.js#L5374) |
| POST | `/api/wellness/consents` | Staff JWT | [WELLNESS] Record a consent (signature canvas → PDF) | Body `captureMethod`, `patientId`, `serviceId`, `signatureSvg`, `templateName`<br>Status `201`, `400`, `500` | [Source](../backend/routes/wellness.js#L5431) |
| PUT | `/api/wellness/consents/{id}` | Staff JWT |  | Body `serviceId`, `signatureSvg`, `signedPdfBlob`, `templateName`<br>Status `400`, `403`, `404`, `500` | [Source](../backend/routes/wellness.js#L5602) |
| POST | `/api/wellness/consents/{id}/archive` | Staff JWT |  | Status `200`, `400`, `404`, `500` | [Source](../backend/routes/wellness.js#L15488) |
| GET | `/api/wellness/consents/{id}/pdf` | Staff JWT |  | Status `404`, `500` | [Source](../backend/routes/wellness.js#L15396) |

## api/wellness/coupons

| Method | Path | Access | Contract | Handler details | Source |
| --- | --- | --- | --- | --- | --- |
| GET | `/api/wellness/coupons` | Staff JWT |  | Query `isActive`, `limit`, `skip`<br>Status `500` | [Source](../backend/routes/wellness.js#L19875) |
| POST | `/api/wellness/coupons` | Staff JWT |  | Body `code`, `discountType`, `discountValue`, `isActive`, `maxRedemptions`, `serviceIds`, `validFrom`, `validUntil`<br>Status `201`, `400`, `409`, `500` | [Source](../backend/routes/wellness.js#L19896) |
| DELETE | `/api/wellness/coupons/{id}` | Staff JWT |  | Status `204`, `404`, `500` | [Source](../backend/routes/wellness.js#L20026) |
| PUT | `/api/wellness/coupons/{id}` | Staff JWT |  | Status `400`, `404`, `500` | [Source](../backend/routes/wellness.js#L19955) |
| POST | `/api/wellness/coupons/apply` | Staff JWT |  | Body `baseAmount`, `code`, `invoiceId`, `serviceId`<br>Status `400`, `409`, `500` | [Source](../backend/routes/wellness.js#L20091) |
| POST | `/api/wellness/coupons/preview` | Staff JWT |  | Body `baseAmount`, `code`, `serviceId`, `visitId`<br>Status `400`, `500` | [Source](../backend/routes/wellness.js#L20049) |

## api/wellness/csv

| Method | Path | Access | Contract | Handler details | Source |
| --- | --- | --- | --- | --- | --- |
| GET | `/api/wellness/csv/{entity}` | Staff JWT | Entity metadata for the CSV UI |  | [Source](../backend/routes/wellnessCsv.js#L505) |
| GET | `/api/wellness/csv/{entity}/export` | Staff JWT | Export a wellness entity as CSV | Status `500` | [Source](../backend/routes/wellnessCsv.js#L268) |
| POST | `/api/wellness/csv/{entity}/import` | Staff JWT | Import a wellness entity from CSV (sync) | Status `400`, `413`, `500`<br>Upload `file` | [Source](../backend/routes/wellnessCsv.js#L317) |
| POST | `/api/wellness/csv/{entity}/import/async` | Staff JWT | Import a wellness entity from CSV (async, returns jobId) | Status `202`, `400`, `413`<br>Upload `file` | [Source](../backend/routes/wellnessCsv.js#L395) |
| GET | `/api/wellness/csv/{entity}/template` | Staff JWT | Download a CSV template for a wellness entity |  | [Source](../backend/routes/wellnessCsv.js#L253) |
| GET | `/api/wellness/csv/jobs/{jobId}` | Staff JWT | Poll a CSV import job | Status `404` | [Source](../backend/routes/wellnessCsv.js#L484) |

## api/wellness/dashboard

| Method | Path | Access | Contract | Handler details | Source |
| --- | --- | --- | --- | --- | --- |
| GET | `/api/wellness/dashboard` | Staff JWT | [WELLNESS] Owner-dashboard KPIs | Query `locationId`<br>Status `500` | [Source](../backend/routes/wellness.js#L13045) |

## api/wellness/doctors

| Method | Path | Access | Contract | Handler details | Source |
| --- | --- | --- | --- | --- | --- |
| GET | `/api/wellness/doctors/{doctorId}/time-slots` | Staff JWT |  | Query `date`, `durationMin`, `serviceId`<br>Status `404`, `500` | [Source](../backend/routes/wellness.js#L20649) |
| GET | `/api/wellness/doctors/availability` | Staff JWT |  | Query `date`, `durationMin`, `excludeVisitId`, `serviceId`, `time`, `withSlots`<br>Status `400`, `500` | [Source](../backend/routes/wellness.js#L20440) |

## api/wellness/drugs

| Method | Path | Access | Contract | Handler details | Source |
| --- | --- | --- | --- | --- | --- |
| GET | `/api/wellness/drugs` | Staff JWT | [WELLNESS] List drug catalog (formulary) | Query `fields`, `isActive`, `limit`, `page`, `q`<br>Status `500` | [Source](../backend/routes/drugs.js#L73) |
| POST | `/api/wellness/drugs` | Staff JWT |  | Body `defaultDosage`, `defaultDuration`, `defaultFrequency`, `dosageForm`, `genericName`, `isActive`, `lowStockThreshold`, `name`, `notes`, `productCode`, `quantity`, `salePrice`, `strengthUnit`, `strengthValue`, `unit`<br>Status `201`, `400`, `500` | [Source](../backend/routes/drugs.js#L233) |
| DELETE | `/api/wellness/drugs/{id}` | Staff JWT |  | Status `204`, `400`, `404`, `500` | [Source](../backend/routes/drugs.js#L458) |
| GET | `/api/wellness/drugs/{id}` | Staff JWT |  | Status `400`, `404`, `500` | [Source](../backend/routes/drugs.js#L143) |
| PUT | `/api/wellness/drugs/{id}` | Staff JWT |  | Status `400`, `404`, `500` | [Source](../backend/routes/drugs.js#L379) |
| POST | `/api/wellness/drugs/quick-add` | Staff JWT |  | Body `dosageForm`, `name`, `strengthUnit`, `strengthValue`<br>Status `201`, `400`, `500` | [Source](../backend/routes/drugs.js#L315) |

## api/wellness/geofence-zone-assignments

| Method | Path | Access | Contract | Handler details | Source |
| --- | --- | --- | --- | --- | --- |
| POST | `/api/wellness/geofence-zone-assignments/bulk` | Staff JWT |  | Body `mode`, `userIds`, `zoneId`<br>Status `400`, `404`, `500` | [Source](../backend/routes/wellness_geofence_zones.js#L322) |
| GET | `/api/wellness/geofence-zone-assignments/by-zone/{zoneId}` | Staff JWT |  | Status `400`, `404`, `500` | [Source](../backend/routes/wellness_geofence_zones.js#L268) |
| GET | `/api/wellness/geofence-zone-assignments/counts` | Staff JWT |  | Status `500` | [Source](../backend/routes/wellness_geofence_zones.js#L252) |

## api/wellness/geofence-zones

| Method | Path | Access | Contract | Handler details | Source |
| --- | --- | --- | --- | --- | --- |
| GET | `/api/wellness/geofence-zones` | Staff JWT |  | Status `500` | [Source](../backend/routes/wellness_geofence_zones.js#L115) |
| POST | `/api/wellness/geofence-zones` | Staff JWT |  | Status `201`, `400`, `500` | [Source](../backend/routes/wellness_geofence_zones.js#L136) |
| DELETE | `/api/wellness/geofence-zones/{id}` | Staff JWT |  | Status `400`, `404`, `500` | [Source](../backend/routes/wellness_geofence_zones.js#L211) |
| PUT | `/api/wellness/geofence-zones/{id}` | Staff JWT |  | Status `400`, `404`, `500` | [Source](../backend/routes/wellness_geofence_zones.js#L172) |

## api/wellness/giftcards

| Method | Path | Access | Contract | Handler details | Source |
| --- | --- | --- | --- | --- | --- |
| GET | `/api/wellness/giftcards` | Staff JWT |  | Query `issuedTo`, `limit`, `offset`, `status`<br>Status `400`, `500` | [Source](../backend/routes/wellness.js#L18366) |
| POST | `/api/wellness/giftcards` | Staff JWT |  | Body `amount`, `color`, `currency`, `expiresAt`, `issuedTo`, `name`, `price`, `validityDays`<br>Status `201`, `400`, `404`, `500` | [Source](../backend/routes/wellness.js#L18417) |
| PATCH | `/api/wellness/giftcards/{id}` | Staff JWT |  | Body `status`<br>Status `400`, `404`, `409`, `500` | [Source](../backend/routes/wellness.js#L18594) |
| POST | `/api/wellness/giftcards/{id}/apply` | Staff JWT |  | Body `patientId`<br>Status `201`, `400`, `404`, `409`, `410`, `500` | [Source](../backend/routes/wellness.js#L19724) |
| POST | `/api/wellness/giftcards/{id}/purchase/confirm` | Staff JWT |  | Body `paymentId`, `razorpay_order_id`, `razorpay_payment_id`, `razorpay_signature`<br>Status `400`, `404`, `500`, `503` | [Source](../backend/routes/wellness.js#L19075) |
| POST | `/api/wellness/giftcards/{id}/purchase/order` | Staff JWT |  | Body `patientId`<br>Status `400`, `404`, `500`, `502`, `503` | [Source](../backend/routes/wellness.js#L18944) |
| POST | `/api/wellness/giftcards/redeem` | Staff JWT |  | Body `code`, `patientId`<br>Status `201`, `400`, `404`, `409`, `410`, `500` | [Source](../backend/routes/wellness.js#L18656) |
| GET | `/api/wellness/giftcards/storefront` | Staff JWT |  | Status `500` | [Source](../backend/routes/wellness.js#L18822) |

## api/wellness/holidays

| Method | Path | Access | Contract | Handler details | Source |
| --- | --- | --- | --- | --- | --- |
| GET | `/api/wellness/holidays` | Staff JWT |  | Query `from`, `to`<br>Status `500` | [Source](../backend/routes/wellness.js#L9034) |
| POST | `/api/wellness/holidays` | Staff JWT |  | Body `date`, `doctorId`, `locationId`, `name`, `recurringAnnually`<br>Status `201`, `400`, `500` | [Source](../backend/routes/wellness.js#L9127) |
| DELETE | `/api/wellness/holidays/{id}` | Staff JWT |  | Status `204`, `404`, `500` | [Source](../backend/routes/wellness.js#L9185) |

## api/wellness/inventory

| Method | Path | Access | Contract | Handler details | Source |
| --- | --- | --- | --- | --- | --- |
| GET | `/api/wellness/inventory/adjustments` | Staff JWT |  | Query `from`, `limit`, `productId`, `to`<br>Status `500` | [Source](../backend/routes/inventory.js#L1277) |
| POST | `/api/wellness/inventory/adjustments` | Staff JWT | [WELLNESS] Record a stock adjustment (write-off, expired, recount) | Body `notes`, `productId`, `quantityDelta`, `reason`<br>Status `201`, `400`, `404`, `500` | [Source](../backend/routes/inventory.js#L1308) |
| POST | `/api/wellness/inventory/low-stock/run` | Staff JWT |  | Status `404`, `500` | [Source](../backend/routes/wellness.js#L8026) |
| GET | `/api/wellness/inventory/movements` | Staff JWT |  | Query `productId`<br>Status `400`, `404`, `500` | [Source](../backend/routes/inventory.js#L1581) |
| GET | `/api/wellness/inventory/receipts` | Staff JWT |  | Query `from`, `limit`, `productId`, `to`, `vendorId`<br>Status `500` | [Source](../backend/routes/inventory.js#L933) |
| POST | `/api/wellness/inventory/receipts` | Staff JWT | [WELLNESS] Record a stock receipt (PO delivery) | Body `batchNumber`, `expiryDate`, `notes`, `productId`, `quantity`, `supplierInvoiceNumber`, `unitCost`, `vendorId`<br>Status `201`, `400`, `404`, `500` | [Source](../backend/routes/inventory.js#L976) |
| DELETE | `/api/wellness/inventory/receipts/{id}` | Staff JWT |  | Status `204`, `404`, `409`, `500` | [Source](../backend/routes/inventory.js#L1163) |
| PUT | `/api/wellness/inventory/receipts/{id}` | Staff JWT |  | Body `productId`, `quantity`, `unitCost`<br>Status `400`, `404`, `409`, `500` | [Source](../backend/routes/inventory.js#L1060) |
| POST | `/api/wellness/inventory/receipts/{id}/reverse` | Staff JWT |  | Body `notes`<br>Status `201`, `404`, `409`, `500` | [Source](../backend/routes/inventory.js#L1217) |
| GET | `/api/wellness/inventory/stats` | Staff JWT |  | Query `from`, `to`<br>Status `400`, `500` | [Source](../backend/routes/inventory.js#L830) |

## api/wellness/invoices

| Method | Path | Access | Contract | Handler details | Source |
| --- | --- | --- | --- | --- | --- |
| GET | `/api/wellness/invoices/{id}/branded-pdf` | Staff JWT |  | Status `404`, `500` | [Source](../backend/routes/wellness.js#L16996) |

## api/wellness/location-assignments

| Method | Path | Access | Contract | Handler details | Source |
| --- | --- | --- | --- | --- | --- |
| GET | `/api/wellness/location-assignments/{userId}` | Staff JWT |  | Status `404`, `500` | [Source](../backend/routes/wellness.js#L8737) |
| PUT | `/api/wellness/location-assignments/{userId}` | Staff JWT |  | Body `locationIds`<br>Status `400`, `404`, `500` | [Source](../backend/routes/wellness.js#L8761) |
| POST | `/api/wellness/location-assignments/bulk` | Staff JWT |  | Body `locationId`, `mode`, `userIds`<br>Status `400`, `404`, `500` | [Source](../backend/routes/wellness.js#L8610) |
| GET | `/api/wellness/location-assignments/by-location/{locationId}` | Staff JWT |  | Status `400`, `404`, `500` | [Source](../backend/routes/wellness.js#L8540) |
| GET | `/api/wellness/location-assignments/counts` | Staff JWT |  | Status `500` | [Source](../backend/routes/wellness.js#L8520) |

## api/wellness/locations

| Method | Path | Access | Contract | Handler details | Source |
| --- | --- | --- | --- | --- | --- |
| GET | `/api/wellness/locations` | Staff JWT | [WELLNESS] List clinic locations (multi-clinic) | Status `500` | [Source](../backend/routes/wellness.js#L8162) |
| POST | `/api/wellness/locations` | Staff JWT |  | Body `addressLine`, `city`, `country`, `email`, `geofenceRadiusM`, `hours`, `latitude`, `longitude`, `name`, `phone`, `pincode`, `state`<br>Status `201`, `400`, `500` | [Source](../backend/routes/wellness.js#L8203) |
| DELETE | `/api/wellness/locations/{id}` | Staff JWT |  | Status `404`, `409`, `500` | [Source](../backend/routes/wellness.js#L8407) |
| PUT | `/api/wellness/locations/{id}` | Staff JWT |  | Status `400`, `404`, `500` | [Source](../backend/routes/wellness.js#L8303) |

## api/wellness/loyalty

| Method | Path | Access | Contract | Handler details | Source |
| --- | --- | --- | --- | --- | --- |
| GET | `/api/wellness/loyalty/{patientId}` | Staff JWT |  | Status `400`, `404`, `500` | [Source](../backend/routes/wellness.js#L17418) |
| POST | `/api/wellness/loyalty/{patientId}/credit` | Staff JWT |  | Body `points`, `reason`<br>Status `201`, `400`, `404`, `500` | [Source](../backend/routes/wellness.js#L17468) |
| POST | `/api/wellness/loyalty/{patientId}/redeem` | Staff JWT |  | Body `points`, `reason`<br>Status `201`, `400`, `404`, `500` | [Source](../backend/routes/wellness.js#L17522) |
| GET | `/api/wellness/loyalty/leaderboard/month` | Staff JWT |  | Status `500` | [Source](../backend/routes/wellness.js#L17688) |
| GET | `/api/wellness/loyalty/rules` | Staff JWT |  | Status `500` | [Source](../backend/routes/wellness.js#L17349) |
| PUT | `/api/wellness/loyalty/rules` | Staff JWT |  | Status `400`, `500` | [Source](../backend/routes/wellness.js#L17359) |

## api/wellness/membership-plans

| Method | Path | Access | Contract | Handler details | Source |
| --- | --- | --- | --- | --- | --- |
| GET | `/api/wellness/membership-plans` | Staff JWT |  | Query `includeInactive`, `includeTeardown`<br>Status `500` | [Source](../backend/routes/wellness.js#L6827) |
| POST | `/api/wellness/membership-plans` | Staff JWT |  | Body `currency`, `description`, `durationDays`, `entitlements`, `name`, `price`<br>Status `201`, `400`, `500` | [Source](../backend/routes/wellness.js#L6917) |
| DELETE | `/api/wellness/membership-plans/{id}` | Staff JWT |  | Status `404`, `409`, `500` | [Source](../backend/routes/wellness.js#L7102) |
| GET | `/api/wellness/membership-plans/{id}` | Staff JWT |  | Status `404`, `500` | [Source](../backend/routes/wellness.js#L6900) |
| PUT | `/api/wellness/membership-plans/{id}` | Staff JWT |  | Body `currency`, `description`, `durationDays`, `entitlements`, `isActive`, `name`, `price`<br>Status `400`, `404`, `500` | [Source](../backend/routes/wellness.js#L7009) |
| POST | `/api/wellness/membership-plans/{id}/purchase/confirm` | Staff JWT |  | Body `paymentId`, `razorpay_order_id`, `razorpay_payment_id`, `razorpay_signature`<br>Status `400`, `404`, `409`, `410`, `500`, `503` | [Source](../backend/routes/wellness.js#L19458) |
| POST | `/api/wellness/membership-plans/{id}/purchase/order` | Staff JWT |  | Status `400`, `404`, `409`, `410`, `500`, `502`, `503` | [Source](../backend/routes/wellness.js#L19288) |

## api/wellness/memberships

| Method | Path | Access | Contract | Handler details | Source |
| --- | --- | --- | --- | --- | --- |
| GET | `/api/wellness/memberships/{id}` | Staff JWT |  | Status `404`, `500` | [Source](../backend/routes/wellness.js#L7352) |
| POST | `/api/wellness/memberships/{id}/cancel` | Staff JWT |  | Body `reason`<br>Status `200`, `404`, `500` | [Source](../backend/routes/wellness.js#L7642) |
| POST | `/api/wellness/memberships/{id}/redeem` | Staff JWT |  | Body `serviceId`, `visitId`<br>Status `400`, `404`, `409`, `410`, `500` | [Source](../backend/routes/wellness.js#L7393) |
| GET | `/api/wellness/memberships/dashboard` | Staff JWT |  | Status `500` | [Source](../backend/routes/wellness.js#L7562) |

## api/wellness/my-prescriptions

| Method | Path | Access | Contract | Handler details | Source |
| --- | --- | --- | --- | --- | --- |
| GET | `/api/wellness/my-prescriptions` | Staff JWT |  | Status `500` | [Source](../backend/routes/wellness.js#L14841) |
| GET | `/api/wellness/my-prescriptions/{id}/pdf` | Staff JWT |  | Status `400`, `404`, `500` | [Source](../backend/routes/wellness.js#L14922) |

## api/wellness/my-transactions

| Method | Path | Access | Contract | Handler details | Source |
| --- | --- | --- | --- | --- | --- |
| GET | `/api/wellness/my-transactions` | Staff JWT |  | Query `from`, `to`<br>Status `401`, `500` | [Source](../backend/routes/wellness.js#L16126) |

## api/wellness/no-show-risk

| Method | Path | Access | Contract | Handler details | Source |
| --- | --- | --- | --- | --- | --- |
| POST | `/api/wellness/no-show-risk/run` | Staff JWT |  | Status `500` | [Source](../backend/routes/wellness.js#L7982) |

## api/wellness/ops

| Method | Path | Access | Contract | Handler details | Source |
| --- | --- | --- | --- | --- | --- |
| POST | `/api/wellness/ops/run` | Staff JWT |  | Status `500` | [Source](../backend/routes/wellness.js#L8001) |

## api/wellness/orchestrator

| Method | Path | Access | Contract | Handler details | Source |
| --- | --- | --- | --- | --- | --- |
| POST | `/api/wellness/orchestrator/run` | Staff JWT | [WELLNESS] Manually trigger the daily orchestrator engine | Status `500` | [Source](../backend/routes/wellness.js#L7939) |

## api/wellness/packages

| Method | Path | Access | Contract | Handler details | Source |
| --- | --- | --- | --- | --- | --- |
| GET | `/api/wellness/packages` | Staff JWT |  | Query `isActive`, `limit`, `publicOnly`, `sellableOnly`<br>Status `500` | [Source](../backend/routes/wellness_packages.js#L730) |
| POST | `/api/wellness/packages` | Staff JWT |  | Body `patientId`<br>Status `201`, `400`, `404`, `500` | [Source](../backend/routes/wellness_packages.js#L773) |
| DELETE | `/api/wellness/packages/{id}` | Staff JWT |  | Query `hard`<br>Status `404`, `500` | [Source](../backend/routes/wellness_packages.js#L1007) |
| PUT | `/api/wellness/packages/{id}` | Staff JWT |  | Status `404`, `500` | [Source](../backend/routes/wellness_packages.js#L918) |
| POST | `/api/wellness/packages/{id}/buy` | Staff JWT |  | Status `201`, `403`, `404`, `409`, `500`, `503` | [Source](../backend/routes/wellness_packages.js#L1054) |
| POST | `/api/wellness/packages/confirm-payment` | Staff JWT |  | Body `paymentId`, `razorpay_order_id`, `razorpay_payment_id`, `razorpay_signature`<br>Status `400`, `404`, `500`, `503` | [Source](../backend/routes/wellness_packages.js#L1257) |
| POST | `/api/wellness/packages/plans/{planId}/request-session` | Staff JWT |  | Body `note`, `preferredDate`<br>Status `201`, `400`, `404`, `409`, `500` | [Source](../backend/routes/wellness_packages.js#L1464) |
| GET | `/api/wellness/packages/session-requests` | Staff JWT |  | Status `500` | [Source](../backend/routes/wellness_packages.js#L1554) |
| POST | `/api/wellness/packages/session-requests/{visitId}/accept` | Staff JWT |  | Body `doctorId`, `visitDate`<br>Status `400`, `404`, `500` | [Source](../backend/routes/wellness_packages.js#L1586) |
| POST | `/api/wellness/packages/session-requests/{visitId}/decline` | Staff JWT |  | Body `reason`<br>Status `404`, `500` | [Source](../backend/routes/wellness_packages.js#L1647) |

## api/wellness/patients

| Method | Path | Access | Contract | Handler details | Source |
| --- | --- | --- | --- | --- | --- |
| GET | `/api/wellness/patients` | Staff JWT | [WELLNESS] List patients (PHI gated) | Query `addedFrom`, `addedTo`, `contactId`, `gender`, `includeDeleted`, `limit`, `locationId`, `offset`, `q`, `source`, `tags`<br>Status `400`, `500` | [Source](../backend/routes/wellness.js#L1224) |
| POST | `/api/wellness/patients` | Staff JWT | [WELLNESS] Register a new patient | Body `allergies`, `anniversary`, `bloodGroup`, `contactId`, `dob`, `email`, `firstName`, `gender`, `instagramHandle`, `lastName`, `name`, `notes`, `phone`, `secondaryPhone`, `source`, `taxType`<br>Status `201`, `409`, `500` | [Source](../backend/routes/wellness.js#L2682) |
| DELETE | `/api/wellness/patients/{id}` | Staff JWT | [WELLNESS] Hard-delete a patient (ADMIN only, DSAR-style) | Status `400`, `404`, `409`, `500` | [Source](../backend/routes/wellness.js#L3046) |
| GET | `/api/wellness/patients/{id}` | Staff JWT | [WELLNESS] Get one patient (PHI gated) | Query `includeDeleted`<br>Status `404`, `500` | [Source](../backend/routes/wellness.js#L2098) |
| PUT | `/api/wellness/patients/{id}` | Staff JWT | [WELLNESS] Update a patient | Body `anniversary`, `dob`, `instagramHandle`, `phone`, `secondaryPhone`, `taxType`<br>Status `400`, `404`, `409`, `500` | [Source](../backend/routes/wellness.js#L2885) |
| POST | `/api/wellness/patients/{id}/activities` | Staff JWT |  | Status `201`, `400`, `404`, `500` | [Source](../backend/routes/wellness.js#L2281) |
| GET | `/api/wellness/patients/{id}/consents` | Staff JWT | [WELLNESS] List a patient's consent forms | Status `404`, `500` | [Source](../backend/routes/wellness.js#L2384) |
| GET | `/api/wellness/patients/{id}/memberships` | Staff JWT |  | Status `404`, `500` | [Source](../backend/routes/wellness.js#L7317) |
| POST | `/api/wellness/patients/{id}/memberships` | Staff JWT |  | Body `invoiceId`, `planId`, `startDate`<br>Status `201`, `400`, `404`, `409`, `410`, `500` | [Source](../backend/routes/wellness.js#L7148) |
| GET | `/api/wellness/patients/{id}/prescriptions` | Staff JWT | [WELLNESS] List a patient's prescriptions | Status `404`, `500` | [Source](../backend/routes/wellness.js#L2342) |
| POST | `/api/wellness/patients/{id}/restore` | Staff JWT |  | Status `200`, `400`, `404`, `409`, `500` | [Source](../backend/routes/wellness.js#L3144) |
| GET | `/api/wellness/patients/{id}/summary.pdf` | Staff JWT |  | Status `400`, `404`, `500` | [Source](../backend/routes/wellness.js#L15173) |
| POST | `/api/wellness/patients/{id}/tags` | Staff JWT | [WELLNESS] Add a tag to a patient | Body `color`, `name`, `tagId`<br>Status `400`, `404`, `500` | [Source](../backend/routes/wellness.js#L2015) |
| DELETE | `/api/wellness/patients/{id}/tags/{tagId}` | Staff JWT |  | Status `400`, `404`, `500` | [Source](../backend/routes/wellness.js#L2072) |
| GET | `/api/wellness/patients/{id}/treatment-plans` | Staff JWT | [WELLNESS] List a patient's treatment plans | Status `404`, `500` | [Source](../backend/routes/wellness.js#L2433) |
| GET | `/api/wellness/patients/{id}/visits` | Staff JWT | [WELLNESS] List a patient's visit history | Status `404`, `500` | [Source](../backend/routes/wellness.js#L2218) |
| GET | `/api/wellness/patients/{id}/wallet` | Staff JWT |  | Status `404`, `500` | [Source](../backend/routes/wellness.js#L18203) |
| GET | `/api/wellness/patients/export` | Staff JWT | [WELLNESS] Export patients (CSV / XLSX) | Query `format`<br>Status `400`, `500` | [Source](../backend/routes/wellness.js#L1885) |
| GET | `/api/wellness/patients/import-template` | Staff JWT |  | Query `format`<br>Status `400`, `500` | [Source](../backend/routes/wellness.js#L1951) |
| GET | `/api/wellness/patients/tags` | Staff JWT |  | Status `500` | [Source](../backend/routes/wellness.js#L1636) |
| POST | `/api/wellness/patients/tags` | Staff JWT |  | Body `color`, `name`<br>Status `201`, `400`, `500` | [Source](../backend/routes/wellness.js#L1659) |
| DELETE | `/api/wellness/patients/tags/bulk` | Staff JWT |  | Body `patientIds`, `tagIds`<br>Status `400`, `500` | [Source](../backend/routes/wellness.js#L1769) |
| POST | `/api/wellness/patients/tags/bulk` | Staff JWT |  | Body `patientIds`, `tagIds`<br>Status `400`, `404`, `500` | [Source](../backend/routes/wellness.js#L1696) |

## api/wellness/patients.csv

| Method | Path | Access | Contract | Handler details | Source |
| --- | --- | --- | --- | --- | --- |
| GET | `/api/wellness/patients.csv` | Staff JWT |  | Query `includeDeleted`, `limit`, `locationId`, `masked`, `offset`, `q`<br>Status `500` | [Source](../backend/routes/wellness.js#L1421) |

## api/wellness/portal

| Method | Path | Access | Contract | Handler details | Source |
| --- | --- | --- | --- | --- | --- |
| GET | `/api/wellness/portal/appointments` | Route-level |  | Query `bucket`<br>Status `500` | [Source](../backend/routes/wellness.js#L21667) |
| POST | `/api/wellness/portal/appointments/{id}/cancel` | Route-level |  | Status `500` | [Source](../backend/routes/wellness.js#L21724) |
| PATCH | `/api/wellness/portal/appointments/{id}/reschedule` | Route-level |  | Body `appointmentDate`, `appointmentTime`<br>Status `500` | [Source](../backend/routes/wellness.js#L21754) |
| POST | `/api/wellness/portal/appointments/book` | Route-level |  | Body `appointmentDate`, `appointmentTime`, `bookingType`, `doctorId`, `membershipId`, `reason`, `serviceId`<br>Status `201`, `500` | [Source](../backend/routes/wellness.js#L21688) |
| GET | `/api/wellness/portal/consents` | Route-level |  | Status `500` | [Source](../backend/routes/wellness.js#L16511) |
| GET | `/api/wellness/portal/consents/{id}/pdf` | Route-level |  | Status `400`, `404`, `500` | [Source](../backend/routes/wellness.js#L16761) |
| POST | `/api/wellness/portal/export` | Route-level |  | Status `404`, `500` | [Source](../backend/routes/wellness.js#L16864) |
| GET | `/api/wellness/portal/health` | Route-level |  |  | [Source](../backend/routes/wellness.js#L15694) |
| POST | `/api/wellness/portal/login` | Route-level | [WELLNESS] Patient-portal phone+OTP login | Body `otp`, `phone`<br>Status `400`, `401`, `500` | [Source](../backend/routes/wellness.js#L15708) |
| POST | `/api/wellness/portal/login/request-otp` | Route-level |  | Body `phone`<br>Status `400`, `500` | [Source](../backend/routes/wellness.js#L18015) |
| POST | `/api/wellness/portal/login/verify-otp` | Route-level |  | Body `otp`, `phone`<br>Status `400`, `401`, `500` | [Source](../backend/routes/wellness.js#L18081) |
| GET | `/api/wellness/portal/me` | Route-level | [WELLNESS] Patient-portal session | Status `404`, `500` | [Source](../backend/routes/wellness.js#L15777) |
| GET | `/api/wellness/portal/me/notifications` | Route-level |  | Query `limit`, `unreadOnly`<br>Status `500` | [Source](../backend/routes/wellness.js#L15848) |
| PUT | `/api/wellness/portal/me/notifications/{id}/read` | Route-level |  | Status `400`, `404`, `500` | [Source](../backend/routes/wellness.js#L15867) |
| POST | `/api/wellness/portal/me/notifications/mark-all-read` | Route-level |  | Status `500` | [Source](../backend/routes/wellness.js#L15887) |
| GET | `/api/wellness/portal/me/permissions` | Route-level |  | Status `500` | [Source](../backend/routes/wellness.js#L15828) |
| GET | `/api/wellness/portal/prescription-requests` | Route-level | [WELLNESS] Patient-portal - my renewal requests | Query `limit`, `status`<br>Status `500` | [Source](../backend/routes/wellness.js#L16081) |
| POST | `/api/wellness/portal/prescription-requests` | Route-level | [WELLNESS] Patient-portal - request a prescription renewal | Status `201`, `500` | [Source](../backend/routes/wellness.js#L16047) |
| GET | `/api/wellness/portal/prescriptions` | Route-level | [WELLNESS] Patient-portal prescription history | Status `500` | [Source](../backend/routes/wellness.js#L15952) |
| GET | `/api/wellness/portal/prescriptions/{id}/pdf` | Route-level |  | Status `400`, `404`, `500` | [Source](../backend/routes/wellness.js#L16430) |
| GET | `/api/wellness/portal/product-categories` | Route-level |  | Status `500` | [Source](../backend/routes/wellness.js#L16389) |
| GET | `/api/wellness/portal/products` | Route-level |  | Status `500` | [Source](../backend/routes/wellness.js#L16351) |
| GET | `/api/wellness/portal/signatures/{id}/pdf` | Route-level |  | Status `400`, `404`, `500` | [Source](../backend/routes/wellness.js#L16643) |
| GET | `/api/wellness/portal/visits` | Route-level | [WELLNESS] Patient-portal visit history | Query `upcoming`<br>Status `500` | [Source](../backend/routes/wellness.js#L15897) |

## api/wellness/prescription-requests

| Method | Path | Access | Contract | Handler details | Source |
| --- | --- | --- | --- | --- | --- |
| GET | `/api/wellness/prescription-requests` | Staff JWT | [WELLNESS] List prescription renewal / medicine requests | Query `doctorId`, `limit`, `patientId`, `q`, `skip`, `status` | [Source](../backend/routes/wellness_prescription_requests.js#L94) |
| GET | `/api/wellness/prescription-requests/{id}` | Staff JWT | [WELLNESS] Review one prescription renewal request | Status `404` | [Source](../backend/routes/wellness_prescription_requests.js#L153) |
| PATCH | `/api/wellness/prescription-requests/{id}/status` | Staff JWT | [WELLNESS] Accept / reject / complete a renewal request | Body `fulfilledPrescriptionId`, `note`, `status` | [Source](../backend/routes/wellness_prescription_requests.js#L230) |

## api/wellness/prescriptions

| Method | Path | Access | Contract | Handler details | Source |
| --- | --- | --- | --- | --- | --- |
| GET | `/api/wellness/prescriptions` | Staff JWT | [WELLNESS] List prescriptions | Query `limit`, `patientId`, `q`, `skip`<br>Status `500` | [Source](../backend/routes/wellness.js#L4973) |
| POST | `/api/wellness/prescriptions` | Staff JWT | [WELLNESS] Issue a prescription (clinical role required) | Body `doctorId`, `drugs`, `instructions`, `patientId`, `validityDays`, `visitId`<br>Status `201`, `400`, `500` | [Source](../backend/routes/wellness.js#L5111) |
| PUT | `/api/wellness/prescriptions/{id}` | Staff JWT | [WELLNESS] Update a prescription (clinical role required; only the original prescriber) | Body `drugs`, `instructions`, `validityDays`<br>Status `400`, `403`, `404`, `500` | [Source](../backend/routes/wellness.js#L5259) |
| GET | `/api/wellness/prescriptions/{id}/pdf` | Staff JWT |  | Status `404`, `500` | [Source](../backend/routes/wellness.js#L14640) |

## api/wellness/product-categories

| Method | Path | Access | Contract | Handler details | Source |
| --- | --- | --- | --- | --- | --- |
| GET | `/api/wellness/product-categories` | Staff JWT |  | Status `500` | [Source](../backend/routes/inventory.js#L117) |
| POST | `/api/wellness/product-categories` | Staff JWT |  | Body `color`, `imageUrl`, `isActive`, `name`, `parentId`<br>Status `201`, `400`, `500` | [Source](../backend/routes/inventory.js#L150) |
| DELETE | `/api/wellness/product-categories/{id}` | Staff JWT |  | Status `204`, `404`, `500` | [Source](../backend/routes/inventory.js#L242) |
| PUT | `/api/wellness/product-categories/{id}` | Staff JWT |  | Status `400`, `404`, `500` | [Source](../backend/routes/inventory.js#L193) |

## api/wellness/products

| Method | Path | Access | Contract | Handler details | Source |
| --- | --- | --- | --- | --- | --- |
| GET | `/api/wellness/products` | Staff JWT |  | Query `categoryId`, `limit`, `page`, `paginate`, `q`<br>Status `400`, `500` | [Source](../backend/routes/inventory.js#L358) |
| POST | `/api/wellness/products` | Staff JWT |  | Body `barcode`, `brandName`, `categoryId`, `currentStock`, `dealerPrice`, `description`, `discountedPrice`, `hsnCode`, `imageUrl`, `isActive`, `isTaxIncluded`, `manufacturer`, `name`, `price`, `productCode`, `productType`, `purchasePrice`, `sku`, `tax`, `threshold`, `unit`, `volume`<br>Status `201`, `400`, `500` | [Source](../backend/routes/inventory.js#L484) |
| DELETE | `/api/wellness/products/{id}` | Staff JWT |  | Status `204`, `404`, `500` | [Source](../backend/routes/inventory.js#L644) |
| PUT | `/api/wellness/products/{id}` | Staff JWT |  | Status `400`, `404`, `500` | [Source](../backend/routes/inventory.js#L566) |

## api/wellness/public

| Method | Path | Access | Contract | Handler details | Source |
| --- | --- | --- | --- | --- | --- |
| POST | `/api/wellness/public/book` | Route-level | [WELLNESS] Public booking — book a visit from the clinic's public page | Body `atHomeAddress`, `atHomeCity`, `atHomePincode`, `bookingType`, `email`, `locationId`, `name`, `notes`, `phone`, `preferredSlot`, `referrer`, `resourceId`, `serviceId`, `tenantSlug`, `utm`<br>Header `referer`<br>Status `201`, `400`, `404`, `422`, `500` | [Source](../backend/routes/wellness.js#L13681) |
| POST | `/api/wellness/public/book/confirm` | Route-level |  | Body `paymentId`, `razorpay_order_id`, `razorpay_payment_id`, `razorpay_signature`<br>Status `400`, `404`, `500`, `503` | [Source](../backend/routes/wellness.js#L14447) |
| POST | `/api/wellness/public/book/order` | Route-level |  | Body `atHomeAddress`, `atHomeCity`, `atHomePincode`, `bookingType`, `email`, `locationId`, `name`, `notes`, `phone`, `preferredSlot`, `referrer`, `resourceId`, `serviceId`, `tenantSlug`, `utm`<br>Header `referer`<br>Status `400`, `404`, `422`, `500`, `502`, `503` | [Source](../backend/routes/wellness.js#L14117) |
| GET | `/api/wellness/public/book/receipt` | Route-level |  | Query `paymentId`<br>Status `400`, `404`, `500` | [Source](../backend/routes/wellness.js#L14548) |
| POST | `/api/wellness/public/enquiry` | Route-level |  | Body `email`, `firstName`, `lastName`, `message`, `name`, `phone`, `service`, `tenantSlug`<br>Status `201`, `400`, `404`, `500` | [Source](../backend/routes/wellness.js#L14753) |
| GET | `/api/wellness/public/tenant/{slug}` | Route-level | [WELLNESS] Public clinic page (unauthenticated) | Status `404`, `500` | [Source](../backend/routes/wellness.js#L13422) |

## api/wellness/qr-events

| Method | Path | Access | Contract | Handler details | Source |
| --- | --- | --- | --- | --- | --- |
| GET | `/api/wellness/qr-events` | Staff JWT |  | Status `403`, `500` | [Source](../backend/routes/wellness.js#L21793) |
| POST | `/api/wellness/qr-events` | Staff JWT |  | Body `name`<br>Status `201`, `400`, `403`, `500` | [Source](../backend/routes/wellness.js#L21811) |
| DELETE | `/api/wellness/qr-events/{id}` | Staff JWT |  | Status `403`, `404`, `500` | [Source](../backend/routes/wellness.js#L21837) |
| POST | `/api/wellness/qr-events/{id}/qrs` | Staff JWT |  | Body `bgColor`, `errorLevel`, `fgColor`, `name`, `size`, `text`<br>Status `201`, `403`, `404`, `500` | [Source](../backend/routes/wellness.js#L21863) |
| DELETE | `/api/wellness/qr-events/{id}/qrs/{qrId}` | Staff JWT |  | Status `403`, `404`, `500` | [Source](../backend/routes/wellness.js#L21932) |
| PUT | `/api/wellness/qr-events/{id}/qrs/{qrId}` | Staff JWT |  | Body `bgColor`, `errorLevel`, `fgColor`, `name`, `size`, `text`<br>Status `403`, `404`, `500` | [Source](../backend/routes/wellness.js#L21899) |

## api/wellness/recommendations

| Method | Path | Access | Contract | Handler details | Source |
| --- | --- | --- | --- | --- | --- |
| GET | `/api/wellness/recommendations` | Staff JWT | [WELLNESS] List orchestrator-generated recommendations | Query `status`<br>Status `500` | [Source](../backend/routes/wellness.js#L7711) |
| PUT | `/api/wellness/recommendations/{id}` | Staff JWT |  | Status `400`, `403`, `404`, `422`, `500` | [Source](../backend/routes/wellness.js#L7776) |
| POST | `/api/wellness/recommendations/{id}/approve` | Staff JWT |  | Status `404`, `422`, `500` | [Source](../backend/routes/wellness.js#L7850) |
| POST | `/api/wellness/recommendations/{id}/reject` | Staff JWT |  | Body `reason`<br>Status `200`, `404`, `422`, `500` | [Source](../backend/routes/wellness.js#L8048) |

## api/wellness/referrals

| Method | Path | Access | Contract | Handler details | Source |
| --- | --- | --- | --- | --- | --- |
| GET | `/api/wellness/referrals` | Staff JWT |  | Query `limit`, `offset`, `status`<br>Status `500` | [Source](../backend/routes/wellness.js#L17585) |
| POST | `/api/wellness/referrals` | Staff JWT |  | Body `referredEmail`, `referredName`, `referredPhone`, `referrerPatientId`<br>Status `201`, `400`, `404`, `500` | [Source](../backend/routes/wellness.js#L17609) |
| PUT | `/api/wellness/referrals/{id}/reward` | Staff JWT |  | Body `rewardPoints`<br>Status `400`, `404`, `500` | [Source](../backend/routes/wellness.js#L17642) |

## api/wellness/reminders

| Method | Path | Access | Contract | Handler details | Source |
| --- | --- | --- | --- | --- | --- |
| POST | `/api/wellness/reminders/run` | Staff JWT |  | Status `500` | [Source](../backend/routes/wellness.js#L7958) |

## api/wellness/reports

| Method | Path | Access | Contract | Handler details | Source |
| --- | --- | --- | --- | --- | --- |
| GET | `/api/wellness/reports/attribution` | Staff JWT | [WELLNESS] Patient-source attribution | Status `500` | [Source](../backend/routes/wellness.js#L11296) |
| GET | `/api/wellness/reports/attribution.csv` | Staff JWT |  | Status `500` | [Source](../backend/routes/wellness.js#L12388) |
| GET | `/api/wellness/reports/attribution.pdf` | Staff JWT |  | Status `500` | [Source](../backend/routes/wellness.js#L12435) |
| GET | `/api/wellness/reports/attribution.xlsx` | Staff JWT |  | Status `500` | [Source](../backend/routes/wellness.js#L12502) |
| GET | `/api/wellness/reports/expense-summary` | Staff JWT |  | Status `500` | [Source](../backend/routes/wellness.js#L11173) |
| GET | `/api/wellness/reports/expense-summary.csv` | Staff JWT |  | Status `500` | [Source](../backend/routes/wellness.js#L11188) |
| GET | `/api/wellness/reports/expense-summary.pdf` | Staff JWT |  | Status `500` | [Source](../backend/routes/wellness.js#L11224) |
| GET | `/api/wellness/reports/expense-summary.xlsx` | Staff JWT |  | Status `500` | [Source](../backend/routes/wellness.js#L11206) |
| GET | `/api/wellness/reports/payments-by-mode` | Staff JWT |  | Status `500` | [Source](../backend/routes/wellness.js#L11173) |
| GET | `/api/wellness/reports/payments-by-mode.csv` | Staff JWT |  | Status `500` | [Source](../backend/routes/wellness.js#L11188) |
| GET | `/api/wellness/reports/payments-by-mode.pdf` | Staff JWT |  | Status `500` | [Source](../backend/routes/wellness.js#L11224) |
| GET | `/api/wellness/reports/payments-by-mode.xlsx` | Staff JWT |  | Status `500` | [Source](../backend/routes/wellness.js#L11206) |
| GET | `/api/wellness/reports/per-location` | Staff JWT | [WELLNESS] Per-location revenue + utilisation | Status `500` | [Source](../backend/routes/wellness.js#L11313) |
| GET | `/api/wellness/reports/per-location.csv` | Staff JWT |  | Status `500` | [Source](../backend/routes/wellness.js#L12228) |
| GET | `/api/wellness/reports/per-location.pdf` | Staff JWT |  | Status `500` | [Source](../backend/routes/wellness.js#L12272) |
| GET | `/api/wellness/reports/per-location.xlsx` | Staff JWT |  | Status `500` | [Source](../backend/routes/wellness.js#L12335) |
| GET | `/api/wellness/reports/per-product` | Staff JWT | [WELLNESS] Per-product sales (POS, or an imported snapshot) | Status `500` | [Source](../backend/routes/wellness.js#L12587) |
| GET | `/api/wellness/reports/per-product.csv` | Staff JWT |  | Status `500` | [Source](../backend/routes/wellness.js#L12604) |
| GET | `/api/wellness/reports/per-product.pdf` | Staff JWT |  | Status `500` | [Source](../backend/routes/wellness.js#L12628) |
| GET | `/api/wellness/reports/per-product.xlsx` | Staff JWT |  | Status `500` | [Source](../backend/routes/wellness.js#L12667) |
| GET | `/api/wellness/reports/per-product/import-template` | Staff JWT | [WELLNESS] Download the product-sales import template | Query `format` | [Source](../backend/routes/wellness.js#L12802) |
| GET | `/api/wellness/reports/per-product/imports` | Staff JWT | [WELLNESS] List imported product-sales snapshots | Status `500` | [Source](../backend/routes/wellness.js#L12783) |
| POST | `/api/wellness/reports/per-product/imports` | Staff JWT | [WELLNESS] Import a product-sales snapshot (CSV or XLSX) | Status `201`, `400`, `409`, `500`<br>Upload `file` | [Source](../backend/routes/wellness.js#L12847) |
| DELETE | `/api/wellness/reports/per-product/imports/{id}` | Staff JWT | [WELLNESS] Delete an imported product-sales snapshot | Status `404`, `500` | [Source](../backend/routes/wellness.js#L13009) |
| GET | `/api/wellness/reports/per-professional` | Staff JWT | [WELLNESS] Per-professional revenue + utilisation | Status `500` | [Source](../backend/routes/wellness.js#L11277) |
| GET | `/api/wellness/reports/per-professional.csv` | Staff JWT |  | Status `500` | [Source](../backend/routes/wellness.js#L12113) |
| GET | `/api/wellness/reports/per-professional.pdf` | Staff JWT |  | Status `500` | [Source](../backend/routes/wellness.js#L12143) |
| GET | `/api/wellness/reports/per-professional.xlsx` | Staff JWT |  | Status `500` | [Source](../backend/routes/wellness.js#L12189) |
| GET | `/api/wellness/reports/pnl-by-service` | Staff JWT | [WELLNESS] P&L attribution by service | Status `500` | [Source](../backend/routes/wellness.js#L11256) |
| GET | `/api/wellness/reports/pnl-by-service.csv` | Staff JWT |  | Status `500` | [Source](../backend/routes/wellness.js#L11953) |
| GET | `/api/wellness/reports/pnl-by-service.pdf` | Staff JWT |  | Status `500` | [Source](../backend/routes/wellness.js#L11997) |
| GET | `/api/wellness/reports/pnl-by-service.xlsx` | Staff JWT |  | Status `500` | [Source](../backend/routes/wellness.js#L12060) |
| GET | `/api/wellness/reports/product-summary` | Staff JWT |  | Status `500` | [Source](../backend/routes/wellness.js#L11173) |
| GET | `/api/wellness/reports/product-summary.csv` | Staff JWT |  | Status `500` | [Source](../backend/routes/wellness.js#L11188) |
| GET | `/api/wellness/reports/product-summary.pdf` | Staff JWT |  | Status `500` | [Source](../backend/routes/wellness.js#L11224) |
| GET | `/api/wellness/reports/product-summary.xlsx` | Staff JWT |  | Status `500` | [Source](../backend/routes/wellness.js#L11206) |
| GET | `/api/wellness/reports/sales-by-customer` | Staff JWT |  | Status `500` | [Source](../backend/routes/wellness.js#L11173) |
| GET | `/api/wellness/reports/sales-by-customer.csv` | Staff JWT |  | Status `500` | [Source](../backend/routes/wellness.js#L11188) |
| GET | `/api/wellness/reports/sales-by-customer.pdf` | Staff JWT |  | Status `500` | [Source](../backend/routes/wellness.js#L11224) |
| GET | `/api/wellness/reports/sales-by-customer.xlsx` | Staff JWT |  | Status `500` | [Source](../backend/routes/wellness.js#L11206) |
| GET | `/api/wellness/reports/visit` | Staff JWT |  |  | [Source](../backend/routes/wellness.js#L1219) |
| GET | `/api/wellness/reports/visit/{id}` | Staff JWT |  |  | [Source](../backend/routes/wellness.js#L1220) |

## api/wellness/resources

| Method | Path | Access | Contract | Handler details | Source |
| --- | --- | --- | --- | --- | --- |
| GET | `/api/wellness/resources` | Staff JWT |  | Query `activeOnly`, `limit`, `locationId`, `offset`<br>Status `500` | [Source](../backend/routes/wellness.js#L8834) |
| POST | `/api/wellness/resources` | Staff JWT |  | Body `isActive`, `locationId`, `name`, `serviceIds`, `type`<br>Status `201`, `400`, `500` | [Source](../backend/routes/wellness.js#L8884) |
| DELETE | `/api/wellness/resources/{id}` | Staff JWT |  | Status `204`, `404`, `500` | [Source](../backend/routes/wellness.js#L9002) |
| PUT | `/api/wellness/resources/{id}` | Staff JWT |  | Status `400`, `404`, `500` | [Source](../backend/routes/wellness.js#L8945) |

## api/wellness/role-types

| Method | Path | Access | Contract | Handler details | Source |
| --- | --- | --- | --- | --- | --- |
| GET | `/api/wellness/role-types` | Staff JWT |  | Query `activeOnly`<br>Status `500` | [Source](../backend/routes/wellness.js#L6467) |
| POST | `/api/wellness/role-types` | Staff JWT |  | Body `canTakeVisits`, `color`, `icon`, `key`, `label`, `sortOrder`<br>Status `201`, `409`, `500` | [Source](../backend/routes/wellness.js#L6487) |
| DELETE | `/api/wellness/role-types/{id}` | Staff JWT |  | Status `404`, `409`, `500` | [Source](../backend/routes/wellness.js#L6635) |
| PUT | `/api/wellness/role-types/{id}` | Staff JWT |  | Body `canTakeVisits`, `color`, `icon`, `isActive`, `key`, `label`, `sortOrder`<br>Status `404`, `409`, `500` | [Source](../backend/routes/wellness.js#L6547) |

## api/wellness/service-categories

| Method | Path | Access | Contract | Handler details | Source |
| --- | --- | --- | --- | --- | --- |
| GET | `/api/wellness/service-categories` | Staff JWT | [WELLNESS] List service categories (used in reports/per-category) | Query `fields`, `isActive`, `page`, `pageSize`, `q`<br>Status `500` | [Source](../backend/routes/service_categories.js#L40) |
| POST | `/api/wellness/service-categories` | Staff JWT |  | Body `color`, `description`, `displayOrder`, `imageUrl`, `isActive`, `name`, `parentId`<br>Status `201`, `400`, `409`, `500` | [Source](../backend/routes/service_categories.js#L95) |
| DELETE | `/api/wellness/service-categories/{id}` | Staff JWT |  | Status `204`, `400`, `404`, `500` | [Source](../backend/routes/service_categories.js#L184) |
| PUT | `/api/wellness/service-categories/{id}` | Staff JWT |  | Status `400`, `404`, `409`, `500` | [Source](../backend/routes/service_categories.js#L138) |

## api/wellness/services

| Method | Path | Access | Contract | Handler details | Source |
| --- | --- | --- | --- | --- | --- |
| GET | `/api/wellness/services` | Staff JWT | [WELLNESS] List catalog services + packages | Query `page`, `pageSize`, `q`, `sortBy`<br>Status `500` | [Source](../backend/routes/wellness.js#L6030) |
| POST | `/api/wellness/services` | Staff JWT | [WELLNESS] Create a service or package | Body `basePrice`, `category`, `description`, `durationMin`, `imageUrls`, `isTaxIncluded`, `name`, `supportedBookingTypes`, `targetRadiusKm`, `tax`, `ticketTier`<br>Status `201`, `400`, `500` | [Source](../backend/routes/wellness.js#L6136) |
| PUT | `/api/wellness/services/{id}` | Staff JWT |  | Body `imageUrls`, `isTaxIncluded`, `supportedBookingTypes`, `tax`<br>Status `400`, `404`, `500` | [Source](../backend/routes/wellness.js#L6292) |

## api/wellness/staff

| Method | Path | Access | Contract | Handler details | Source |
| --- | --- | --- | --- | --- | --- |
| ALL | `/api/wellness/staff` | Staff JWT |  |  | [Source](../backend/routes/wellness.js#L645) |
| ALL | `/api/wellness/staff/*` | Staff JWT |  |  | [Source](../backend/routes/wellness.js#L646) |

## api/wellness/telecaller

| Method | Path | Access | Contract | Handler details | Source |
| --- | --- | --- | --- | --- | --- |
| POST | `/api/wellness/telecaller/dispose` | Staff JWT |  | Body `contactId`, `disposition`, `notes`<br>Status `400`, `404`, `500` | [Source](../backend/routes/wellness.js#L15634) |
| GET | `/api/wellness/telecaller/queue` | Staff JWT | [WELLNESS] Telecaller work queue (open leads + SLA timer) | Status `500` | [Source](../backend/routes/wellness.js#L15581) |

## api/wellness/treatment-plans

| Method | Path | Access | Contract | Handler details | Source |
| --- | --- | --- | --- | --- | --- |
| GET | `/api/wellness/treatment-plans` | Staff JWT | [WELLNESS] List treatment plans | Query `patientId`, `status`<br>Status `500` | [Source](../backend/routes/wellness.js#L5829) |
| POST | `/api/wellness/treatment-plans` | Staff JWT | [WELLNESS] Create a treatment plan (clinical role) | Body `name`, `nextDueAt`, `patientId`, `serviceId`, `totalPrice`, `totalSessions`<br>Status `201`, `400`, `409`, `500` | [Source](../backend/routes/wellness.js#L5913) |
| GET | `/api/wellness/treatment-plans/{id}` | Staff JWT |  | Status `404`, `500` | [Source](../backend/routes/wellness.js#L5872) |
| PUT | `/api/wellness/treatment-plans/{id}` | Staff JWT | [WELLNESS] Update a treatment plan |  | [Source](../backend/routes/wellness.js#L1216) |

## api/wellness/treatments

| Method | Path | Access | Contract | Handler details | Source |
| --- | --- | --- | --- | --- | --- |
| ALL | `/api/wellness/treatments` | Staff JWT |  | Status `410` | [Source](../backend/routes/wellness.js#L6025) |
| ALL | `/api/wellness/treatments/*` | Staff JWT |  | Status `410` | [Source](../backend/routes/wellness.js#L6026) |

## api/wellness/upload

| Method | Path | Access | Contract | Handler details | Source |
| --- | --- | --- | --- | --- | --- |
| POST | `/api/wellness/upload/category-image` | Staff JWT |  | Status `201`, `400`, `500`<br>Upload `file` | [Source](../backend/routes/inventory.js#L269) |
| POST | `/api/wellness/upload/product-image` | Staff JWT |  | Status `201`, `400`, `500`<br>Upload `file` | [Source](../backend/routes/inventory.js#L290) |
| POST | `/api/wellness/upload/service-category-image` | Staff JWT |  | Status `201`, `400`, `500`<br>Upload `file` | [Source](../backend/routes/inventory.js#L335) |
| POST | `/api/wellness/upload/service-image` | Staff JWT |  | Status `201`, `400`, `500`<br>Upload `file` | [Source](../backend/routes/inventory.js#L314) |

## api/wellness/vendors

| Method | Path | Access | Contract | Handler details | Source |
| --- | --- | --- | --- | --- | --- |
| GET | `/api/wellness/vendors` | Staff JWT |  | Query `isActive`<br>Status `500` | [Source](../backend/routes/inventory.js#L675) |
| POST | `/api/wellness/vendors` | Staff JWT |  | Body `addressLine`, `contactPerson`, `email`, `gstin`, `isActive`, `name`, `phone`<br>Status `201`, `400`, `500` | [Source](../backend/routes/inventory.js#L692) |
| DELETE | `/api/wellness/vendors/{id}` | Staff JWT |  | Status `204`, `404`, `500` | [Source](../backend/routes/inventory.js#L753) |
| PUT | `/api/wellness/vendors/{id}` | Staff JWT |  | Status `400`, `404`, `500` | [Source](../backend/routes/inventory.js#L727) |

## api/wellness/visits

| Method | Path | Access | Contract | Handler details | Source |
| --- | --- | --- | --- | --- | --- |
| GET | `/api/wellness/visits` | Staff JWT | [WELLNESS] List visits / appointments | Query `contactId`, `displayStatus`, `doctorId`, `from`, `fromPackage`, `limit`, `offset`, `page`, `paginate`, `patientId`, `q`, `sortBy`, `status`, `to`, `upcoming`<br>Status `400`, `404`, `500` | [Source](../backend/routes/wellness.js#L3271) |
| POST | `/api/wellness/visits` | Staff JWT | [WELLNESS] Book a visit (booking gate: no doctor double-book within the same UTC hour) | Body `amountCharged`, `doctorId`, `locationId`, `notes`, `patientId`, `resourceId`, `serviceId`, `status`, `treatmentPlanId`, `visitDate`, `vitals`<br>Status `201`, `400`, `403`, `409`, `500` | [Source](../backend/routes/wellness.js#L3608) |
| GET | `/api/wellness/visits/{id}` | Staff JWT | [WELLNESS] Get a visit | Status `404`, `500` | [Source](../backend/routes/wellness.js#L3552) |
| PUT | `/api/wellness/visits/{id}` | Staff JWT | [WELLNESS] Update a visit (status, notes, charge) | Body `couponCode`, `visitDate`<br>Status `400`, `403`, `404`, `409`, `422`, `500` | [Source](../backend/routes/wellness.js#L3890) |
| POST | `/api/wellness/visits/{id}/apply-cashback` | Staff JWT |  | Status `201`, `404`, `409`, `500` | [Source](../backend/routes/wellness.js#L20337) |
| PATCH | `/api/wellness/visits/{id}/assign-doctor` | Staff JWT | [WELLNESS] Reassign visit doctor | Body `doctorId`<br>Status `403`, `500` | [Source](../backend/routes/wellness.js#L3864) |
| GET | `/api/wellness/visits/{id}/consumptions` | Staff JWT | [WELLNESS] List consumable items used during a visit (decrements inventory) | Status `500` | [Source](../backend/routes/wellness.js#L4592) |
| POST | `/api/wellness/visits/{id}/consumptions` | Staff JWT | [WELLNESS] Add a consumption (auto-decrements drug / consumable stock) | Body `productId`, `productName`, `qty`, `unit`, `unitCost`<br>Status `201`, `400`, `404`, `500` | [Source](../backend/routes/wellness.js#L4663) |
| PUT | `/api/wellness/visits/{id}/consumptions/{consumptionId}` | Staff JWT |  | Body `productName`, `qty`, `unitCost`<br>Status `400`, `404`, `500` | [Source](../backend/routes/wellness.js#L4798) |
| POST | `/api/wellness/visits/{id}/payment-link` | Staff JWT |  | Status `400`, `404`, `500`, `502` | [Source](../backend/routes/wellness.js#L4336) |
| POST | `/api/wellness/visits/{id}/payment-link/send` | Staff JWT |  | Status `400`, `404`, `500`, `502` | [Source](../backend/routes/wellness.js#L4380) |
| DELETE | `/api/wellness/visits/{id}/photos` | Staff JWT |  | Body `kind`, `url`<br>Status `404`, `500` | [Source](../backend/routes/wellness.js#L4555) |
| POST | `/api/wellness/visits/{id}/photos` | Staff JWT | [WELLNESS] Upload before/after photos for a visit | Body `kind`<br>Status `201`, `404`, `415`, `500`<br>Upload `photos` | [Source](../backend/routes/wellness.js#L4481) |
| GET | `/api/wellness/visits/{id}/photos/{filename}` | Staff JWT |  | Status `400`, `404`, `415`, `500` | [Source](../backend/routes/wellness.js#L4436) |

## api/wellness/waitlist

| Method | Path | Access | Contract | Handler details | Source |
| --- | --- | --- | --- | --- | --- |
| GET | `/api/wellness/waitlist` | Staff JWT |  | Query `limit`, `offset`, `status`<br>Status `500` | [Source](../backend/routes/wellness.js#L17789) |
| POST | `/api/wellness/waitlist` | Staff JWT |  | Body `locationId`, `notes`, `patientId`, `preferredDateRange`, `serviceId`<br>Status `201`, `400`, `404`, `500` | [Source](../backend/routes/wellness.js#L17812) |
| DELETE | `/api/wellness/waitlist/{id}` | Staff JWT |  | Status `204`, `404`, `500` | [Source](../backend/routes/wellness.js#L17950) |
| PUT | `/api/wellness/waitlist/{id}` | Staff JWT |  | Body `expiresAt`, `offeredAt`, `preferredSlot`, `visitDate`<br>Status `404`, `500` | [Source](../backend/routes/wellness.js#L17844) |

## api/wellness/wallet

| Method | Path | Access | Contract | Handler details | Source |
| --- | --- | --- | --- | --- | --- |
| POST | `/api/wellness/wallet/{walletId}/credit` | Staff JWT |  | Body `amount`, `reason`<br>Status `201`, `400`, `404`, `500` | [Source](../backend/routes/wellness.js#L18224) |
| POST | `/api/wellness/wallet/{walletId}/debit` | Staff JWT |  | Body `amount`, `reason`<br>Status `201`, `400`, `404`, `409`, `500` | [Source](../backend/routes/wellness.js#L18288) |

## api/wellness/whatsapp-automations

| Method | Path | Access | Contract | Handler details | Source |
| --- | --- | --- | --- | --- | --- |
| GET | `/api/wellness/whatsapp-automations` | Staff JWT |  | Status `500` | [Source](../backend/routes/wellness_whatsapp_automations.js#L32) |
| PUT | `/api/wellness/whatsapp-automations` | Staff JWT |  | Body `settings`<br>Status `400`, `500` | [Source](../backend/routes/wellness_whatsapp_automations.js#L42) |

## api/wellness/working-hours

| Method | Path | Access | Contract | Handler details | Source |
| --- | --- | --- | --- | --- | --- |
| GET | `/api/wellness/working-hours` | Staff JWT |  | Query `doctorId`<br>Status `500` | [Source](../backend/routes/wellness.js#L9217) |
| PUT | `/api/wellness/working-hours/{doctorId}` | Staff JWT |  | Body `schedule`<br>Status `400`, `404`, `500` | [Source](../backend/routes/wellness.js#L9254) |

## api/whatsapp

| Method | Path | Access | Contract | Handler details | Source |
| --- | --- | --- | --- | --- | --- |
| GET | `/api/whatsapp/config` | Staff JWT |  | Status `500` | [Source](../backend/routes/whatsapp.js#L2801) |
| PUT | `/api/whatsapp/config/{provider}` | Staff JWT |  | Body `businessAccountId`, `isActive`, `phoneNumberId`, `settings`<br>Status `409`, `500` | [Source](../backend/routes/whatsapp.js#L2821) |
| POST | `/api/whatsapp/config/{provider}/connect` | Staff JWT |  | Body `accessToken`, `appId`, `appSecret`, `businessAccountId`, `businessId`, `phoneNumberId`, `subscribeWebhooks`, `webhookVerifyToken`<br>Status `400`, `409`, `500` | [Source](../backend/routes/whatsapp.js#L2712) |
| POST | `/api/whatsapp/config/{provider}/disconnect` | Staff JWT |  | Body `unsubscribe`<br>Status `400`, `404`, `500` | [Source](../backend/routes/whatsapp.js#L2767) |
| GET | `/api/whatsapp/config/status` | Staff JWT |  | Status `500` | [Source](../backend/routes/whatsapp.js#L2699) |
| GET | `/api/whatsapp/messages` | Staff JWT |  | Query `contactId`, `direction`, `limit`, `page`, `status`<br>Status `500` | [Source](../backend/routes/whatsapp.js#L575) |
| DELETE | `/api/whatsapp/messages/{id}` | Staff JWT |  | Status `400`, `404`, `500` | [Source](../backend/routes/whatsapp.js#L1433) |
| POST | `/api/whatsapp/messages/{id}/react` | Staff JWT |  | Body `emoji`<br>Status `400`, `404`, `422`, `500`, `502` | [Source](../backend/routes/whatsapp.js#L1265) |
| DELETE | `/api/whatsapp/messages/dispatch-log` | Staff JWT |  | Status `500` | [Source](../backend/routes/whatsapp.js#L625) |
| GET | `/api/whatsapp/onboard/config` | Staff JWT |  | Status `500` | [Source](../backend/routes/whatsapp_onboard.js#L282) |
| POST | `/api/whatsapp/onboard/debug` | Staff JWT |  | Body `payload`, `tag` | [Source](../backend/routes/whatsapp_onboard.js#L302) |
| POST | `/api/whatsapp/onboard/disconnect` | Staff JWT |  | Body `alsoUnsubscribeFromMeta`<br>Status `500` | [Source](../backend/routes/whatsapp_onboard.js#L207) |
| POST | `/api/whatsapp/onboard/exchange` | Staff JWT |  | Body `code`, `phoneNumberId`, `redirectUri`, `wabaId`<br>Status `202`, `400`, `422`, `500` | [Source](../backend/routes/whatsapp_onboard.js#L91) |
| POST | `/api/whatsapp/onboard/finalize` | Staff JWT |  | Body `handoffId`, `registerPin`<br>Status `201`, `400`, `403`, `404`, `422`, `500` | [Source](../backend/routes/whatsapp_onboard.js#L138) |
| GET | `/api/whatsapp/onboard/numbers` | Staff JWT |  | Status `404`, `500`, `502` | [Source](../backend/routes/whatsapp_onboard.js#L258) |
| GET | `/api/whatsapp/onboard/status` | Staff JWT |  | Status `500` | [Source](../backend/routes/whatsapp_onboard.js#L230) |
| GET | `/api/whatsapp/opt-outs` | Staff JWT |  | Query `limit`, `page`, `phone`<br>Status `500` | [Source](../backend/routes/whatsapp.js#L1987) |
| POST | `/api/whatsapp/opt-outs` | Staff JWT |  | Body `contactPhone`, `notes`, `reason`<br>Status `201`, `400`, `500` | [Source](../backend/routes/whatsapp.js#L1921) |
| DELETE | `/api/whatsapp/opt-outs/{id}` | Staff JWT |  | Body `reason`<br>Status `400`, `404`, `500` | [Source](../backend/routes/whatsapp.js#L2040) |
| POST | `/api/whatsapp/send` | Staff JWT | Send a WhatsApp message | Body `body`, `contactId`, `parameters`, `templateName`, `to`<br>Status `202`, `400`, `404`, `422`, `500`, `503` | [Source](../backend/routes/whatsapp.js#L229) |
| POST | `/api/whatsapp/send-media` | Staff JWT |  | Body `caption`, `to`<br>Status `201`, `400`, `500`, `502`<br>Upload `file` | [Source](../backend/routes/whatsapp.js#L1099) |
| GET | `/api/whatsapp/stats` | Staff JWT |  | Query `from`, `to`<br>Status `400`, `500` | [Source](../backend/routes/whatsapp.js#L674) |
| GET | `/api/whatsapp/templates` | Staff JWT |  | Status `500` | [Source](../backend/routes/whatsapp.js#L2092) |
| POST | `/api/whatsapp/templates` | Staff JWT |  | Body `body`, `buttons`, `category`, `footer`, `headerContent`, `headerType`, `language`, `name`, `purpose`, `purposeCategoryKey`, `variableMapping`<br>Status `201`, `400`, `409`, `422`, `500` | [Source](../backend/routes/whatsapp.js#L2316) |
| DELETE | `/api/whatsapp/templates/{id}` | Staff JWT |  | Status `404`, `409`, `500`, `502` | [Source](../backend/routes/whatsapp.js#L2533) |
| PUT | `/api/whatsapp/templates/{id}` | Staff JWT |  | Body `body`, `buttons`, `category`, `footer`, `headerContent`, `headerType`, `language`, `name`, `purpose`, `purposeCategoryKey`, `variableMapping`<br>Status `400`, `404`, `409`, `500` | [Source](../backend/routes/whatsapp.js#L2454) |
| POST | `/api/whatsapp/templates/{id}/sync` | Staff JWT |  | Status `400`, `404`, `500` | [Source](../backend/routes/whatsapp.js#L2614) |
| POST | `/api/whatsapp/templates/{id}/use-for-generic-web-forms` | Staff JWT |  | Status `400`, `403`, `404`, `500` | [Source](../backend/routes/whatsapp.js#L2285) |
| POST | `/api/whatsapp/templates/generic-web-form-send-all` | Staff JWT |  | Body `afterId`, `campaignKey`<br>Status `400`, `403`, `409`, `500` | [Source](../backend/routes/whatsapp.js#L2198) |
| POST | `/api/whatsapp/templates/generic-web-form-status` | Staff JWT |  | Body `status`, `templateId`<br>Status `400`, `403`, `404`, `500` | [Source](../backend/routes/whatsapp.js#L2150) |
| POST | `/api/whatsapp/templates/sync` | Staff JWT |  | Status `500` | [Source](../backend/routes/whatsapp.js#L2578) |
| GET | `/api/whatsapp/threads` | Staff JWT |  | Query `assignedToId`, `limit`, `page`, `q`, `status`, `unread`<br>Status `500` | [Source](../backend/routes/whatsapp.js#L786) |
| DELETE | `/api/whatsapp/threads/{id}` | Staff JWT |  | Status `400`, `404`, `500` | [Source](../backend/routes/whatsapp.js#L1870) |
| GET | `/api/whatsapp/threads/{id}` | Staff JWT |  | Query `before`<br>Status `400`, `404`, `500` | [Source](../backend/routes/whatsapp.js#L910) |
| POST | `/api/whatsapp/threads/{id}/assign` | Staff JWT |  | Body `targetUserId`<br>Status `400`, `403`, `404`, `500` | [Source](../backend/routes/whatsapp.js#L999) |
| POST | `/api/whatsapp/threads/{id}/close` | Staff JWT |  | Status `400`, `404`, `500` | [Source](../backend/routes/whatsapp.js#L1629) |
| POST | `/api/whatsapp/threads/{id}/mark-read` | Staff JWT |  | Status `400`, `404`, `500` | [Source](../backend/routes/whatsapp.js#L1711) |
| POST | `/api/whatsapp/threads/{id}/rename-contact` | Staff JWT |  | Body `name`<br>Status `400`, `404`, `500` | [Source](../backend/routes/whatsapp.js#L1547) |
| POST | `/api/whatsapp/threads/{id}/snooze` | Staff JWT |  | Body `until`<br>Status `400`, `404`, `500` | [Source](../backend/routes/whatsapp.js#L1664) |
| POST | `/api/whatsapp/threads/bulk-delete` | Staff JWT |  | Body `ids`<br>Status `400`, `500` | [Source](../backend/routes/whatsapp.js#L1763) |
| GET | `/api/whatsapp/webhook` | Route-level |  | Query `hub.challenge`, `hub.mode`, `hub.verify_token`<br>Status `200`, `403`, `500` | [Source](../backend/routes/whatsapp_webhook.js#L96), [Source](../backend/routes/whatsapp.js#L2979) |
| POST | `/api/whatsapp/webhook` | Route-level | WhatsApp Cloud API webhook (inbound + status callbacks) |  | [Source](../backend/routes/whatsapp_webhook.js#L193), [Source](../backend/routes/whatsapp.js#L2993) |

## api/whatsapp-web

| Method | Path | Access | Contract | Handler details | Source |
| --- | --- | --- | --- | --- | --- |
| POST | `/api/whatsapp-web/connect` | Staff JWT |  | Body `reset`<br>Status `500` | [Source](../backend/routes/whatsapp_web.js#L107) |
| POST | `/api/whatsapp-web/disconnect` | Staff JWT |  | Body `logout`<br>Status `500` | [Source](../backend/routes/whatsapp_web.js#L198) |
| POST | `/api/whatsapp-web/import` | Staff JWT |  | Status `409`, `500` | [Source](../backend/routes/whatsapp_web.js#L132) |
| GET | `/api/whatsapp-web/me` | Staff JWT |  | Status `500` | [Source](../backend/routes/whatsapp_web.js#L211) |
| PUT | `/api/whatsapp-web/me` | Staff JWT |  | Body `about`, `name` | [Source](../backend/routes/whatsapp_web.js#L216) |
| DELETE | `/api/whatsapp-web/me/avatar` | Staff JWT |  |  | [Source](../backend/routes/whatsapp_web.js#L237) |
| POST | `/api/whatsapp-web/me/avatar` | Staff JWT |  | Status `400`<br>Upload `file` | [Source](../backend/routes/whatsapp_web.js#L226) |
| GET | `/api/whatsapp-web/qr` | Staff JWT |  |  | [Source](../backend/routes/whatsapp_web.js#L127) |
| POST | `/api/whatsapp-web/send` | Staff JWT |  | Body `body`, `parameters`, `templateName`, `to`<br>Status `201`, `400`, `422`, `500`, `502` | [Source](../backend/routes/whatsapp_web.js#L243) |
| POST | `/api/whatsapp-web/send-media` | Staff JWT |  | Body `caption`, `to`<br>Status `201`, `400`, `422`, `500`, `502`<br>Upload `file` | [Source](../backend/routes/whatsapp_web.js#L278) |
| GET | `/api/whatsapp-web/status` | Staff JWT |  |  | [Source](../backend/routes/whatsapp_web.js#L94) |
| POST | `/api/whatsapp-web/threads/{id}/backfill-history` | Staff JWT |  | Status `400`, `404`, `409`, `500` | [Source](../backend/routes/whatsapp_web.js#L152) |
| POST | `/api/whatsapp-web/threads/{id}/sync-lead` | Staff JWT |  | Status `400`, `404`, `409`, `500` | [Source](../backend/routes/whatsapp_web.js#L176) |

## api/widgets

| Method | Path | Access | Contract | Handler details | Source |
| --- | --- | --- | --- | --- | --- |
| GET | `/api/widgets/catalog` | Staff JWT | List the full widget catalog | Status `503` | [Source](../backend/routes/widgets.js#L55) |
| GET | `/api/widgets/me` | Staff JWT | List widgets the caller is allowed to render | Status `500`, `503` | [Source](../backend/routes/widgets.js#L69) |

## api/win-loss

| Method | Path | Access | Contract | Handler details | Source |
| --- | --- | --- | --- | --- | --- |
| GET | `/api/win-loss/analysis` | Staff JWT |  | Query `from`, `to`<br>Status `500` | [Source](../backend/routes/win_loss.js#L59) |
| PUT | `/api/win-loss/deals/{dealId}/reason` | Staff JWT |  | Body `lostReason`, `winLossReasonId`<br>Status `400`, `404`, `500` | [Source](../backend/routes/win_loss.js#L162) |
| GET | `/api/win-loss/reasons` | Staff JWT |  | Status `500` | [Source](../backend/routes/win_loss.js#L9) |
| POST | `/api/win-loss/reasons` | Staff JWT |  | Body `reason`, `type`<br>Status `201`, `400`, `500` | [Source](../backend/routes/win_loss.js#L23) |
| DELETE | `/api/win-loss/reasons/{id}` | Staff JWT |  | Status `204`, `404`, `500` | [Source](../backend/routes/win_loss.js#L43) |

## api/workflows

| Method | Path | Access | Contract | Handler details | Source |
| --- | --- | --- | --- | --- | --- |
| GET | `/api/workflows` | Staff JWT | List automation workflows | Query `fields`<br>Status `500` | [Source](../backend/routes/workflows.js#L317) |
| POST | `/api/workflows` | Staff JWT | Create a workflow | Body `actionType`, `condition`, `isActive`, `name`, `scheduleConfig`, `targetState`, `triggerType`<br>Status `201`, `400`, `409` | [Source](../backend/routes/workflows.js#L581) |
| DELETE | `/api/workflows/{id}` | Staff JWT |  | Status `404`, `500` | [Source](../backend/routes/workflows.js#L757) |
| GET | `/api/workflows/{id}` | Staff JWT |  | Status `400`, `404`, `500` | [Source](../backend/routes/workflows.js#L467) |
| PUT | `/api/workflows/{id}` | Staff JWT |  | Body `actionType`, `condition`, `isActive`, `name`, `scheduleConfig`, `targetState`, `triggerType`<br>Status `400`, `404`, `409` | [Source](../backend/routes/workflows.js#L657) |
| GET | `/api/workflows/{id}/health` | Staff JWT |  | Status `400`, `404`, `500` | [Source](../backend/routes/workflows.js#L971) |
| POST | `/api/workflows/{id}/run-now` | Staff JWT |  | Body `dryRun`, `limit`<br>Status `400`, `404`, `500` | [Source](../backend/routes/workflows.js#L874) |
| POST | `/api/workflows/{id}/test` | Staff JWT |  | Body `email`, `payload`, `phone`<br>Status `404`, `500` | [Source](../backend/routes/workflows.js#L802) |
| PUT | `/api/workflows/{id}/toggle` | Staff JWT |  | Status `404`, `500` | [Source](../backend/routes/workflows.js#L774) |
| GET | `/api/workflows/actions` | Staff JWT |  | Query `module` | [Source](../backend/routes/workflows.js#L165) |
| GET | `/api/workflows/assignees` | Staff JWT |  | Status `500` | [Source](../backend/routes/workflows.js#L222) |
| GET | `/api/workflows/email-templates` | Staff JWT |  | Status `500` | [Source](../backend/routes/workflows.js#L192) |
| GET | `/api/workflows/history` | Staff JWT |  | Query `contactId`, `days`, `limit`, `offset`, `status`, `workflowId`<br>Status `500` | [Source](../backend/routes/workflows.js#L248) |
| PUT | `/api/workflows/order` | Staff JWT |  | Body `workflowIds`<br>Status `400`, `500` | [Source](../backend/routes/workflows.js#L369) |
| GET | `/api/workflows/schema` | Staff JWT |  |  | [Source](../backend/routes/workflows.js#L173) |
| GET | `/api/workflows/sequences` | Staff JWT |  | Status `500` | [Source](../backend/routes/workflows.js#L207) |
| GET | `/api/workflows/stats/actions` | Staff JWT |  | Status `500` | [Source](../backend/routes/workflows.js#L401) |
| POST | `/api/workflows/test-webhook` | Staff JWT |  | Body `config`, `event`, `payload`, `workflowId`<br>Status `404` | [Source](../backend/routes/workflows.js#L424) |
| GET | `/api/workflows/triggers` | Staff JWT |  | Query `module` | [Source](../backend/routes/workflows.js#L158) |

## api/zapier

| Method | Path | Access | Contract | Handler details | Source |
| --- | --- | --- | --- | --- | --- |
| GET | `/api/zapier/actions` | Staff JWT |  |  | [Source](../backend/routes/zapier.js#L137) |
| POST | `/api/zapier/actions/{key}/execute` | Staff JWT |  | Status `201`, `400`, `401`, `404` | [Source](../backend/routes/zapier.js#L233) |
| POST | `/api/zapier/subscribe` | Staff JWT |  | Body `event`, `targetUrl`<br>Status `201`, `400`, `500` | [Source](../backend/routes/zapier.js#L345) |
| DELETE | `/api/zapier/subscribe/{id}` | Staff JWT |  | Status `404`, `500` | [Source](../backend/routes/zapier.js#L367) |
| GET | `/api/zapier/subscriptions` | Staff JWT |  | Status `500` | [Source](../backend/routes/zapier.js#L332) |
| GET | `/api/zapier/test/{trigger}` | Staff JWT |  | Status `404` | [Source](../backend/routes/zapier.js#L141) |
| GET | `/api/zapier/triggers` | Staff JWT | Zapier-discoverable trigger list |  | [Source](../backend/routes/zapier.js#L133) |
| POST | `/api/zapier/webhook` | Route-level |  | Body `apiKey`, `payload`, `triggerKey`<br>Status `201`, `400`, `401`, `403`, `500` | [Source](../backend/routes/zapier.js#L262) |

## Other HTTP endpoints

| Method | Path | Access | Contract | Handler details | Source |
| --- | --- | --- | --- | --- | --- |
| GET | `/` | Route-level |  | Header `authorization` | [Source](../backend/server.js#L2209) |
| GET | `/api-docs/swagger.json` | Route-level |  |  | [Source](../backend/server.js#L1062) |
| GET | `/deleted-account-policy` | Route-level |  |  | [Source](../backend/routes/legal.js#L261) |
| GET | `/embed/lead-form.html` | Route-level |  | Query `key`<br>Status `404` | [Source](../backend/server.js#L2003) |
| GET | `/embed/meeting-form.html` | Route-level |  | Query `form`<br>Status `404` | [Source](../backend/server.js#L2044) |
| POST | `/internal/whatsapp/internal/whatsapp/events` | Route-level |  | Body `tenantId`, `type`<br>Status `400`, `500` | [Source](../backend/routes/whatsapp_gateway_webhook.js#L43) |
| GET | `/logo-header-nobg.png` | Route-level |  | Status `404` | [Source](../backend/server.js#L2139) |
| GET | `/p/{slug}` | Route-level |  | Header `referer`, `user-agent`<br>Status `404`, `500` | [Source](../backend/routes/landing_pages.js#L6644) |
| GET | `/p/{slug}/json` | Route-level |  | Status `404`, `500` | [Source](../backend/routes/landing_pages.js#L6017) |
| GET | `/p/{slug}/payment-balance` | Route-level |  | Query `draftToken`<br>Status `400`, `404`, `409`, `500` | [Source](../backend/routes/landing_pages.js#L6194) |
| POST | `/p/{slug}/payment-order` | Route-level |  | Body `draftToken`, `fields`, `regStep`<br>Status `200`, `201`, `400`, `404`, `409`, `500`, `502`, `503` | [Source](../backend/routes/landing_pages.js#L6227) |
| GET | `/p/{slug}/payment-status` | Route-level |  | Query `draftToken`<br>Status `404`, `500` | [Source](../backend/routes/landing_pages.js#L6579) |
| POST | `/p/{slug}/registration-draft` | Route-level |  | Body `draftToken`, `fields`<br>Status `200`, `201`, `404`, `409`, `500` | [Source](../backend/routes/landing_pages.js#L6102) |
| POST | `/p/{slug}/submit` | Route-level |  | Body `audience`, `brochureRequest`, `cfTurnstileToken`, `subBrand`, `type`<br>Status `400`, `404`, `409`, `500`, `503` | [Source](../backend/routes/landing_pages.js#L8586) |
| GET | `/p/{slug}/track` | Route-level |  | Query `event`<br>Header `user-agent` | [Source](../backend/routes/landing_pages.js#L8945) |
| ALL | `/p/itinerary/{shareToken}/payment-success` | Route-level |  | Query `razorpay_order_id`, `razorpay_payment_id`, `razorpay_signature`<br>Body `razorpay_order_id`, `razorpay_payment_id`, `razorpay_signature` | [Source](../backend/routes/landing_pages.js#L5901) |
| GET | `/p/published/json` | Route-level |  | Query `subBrand`, `vertical`<br>Status `404`, `500` | [Source](../backend/routes/landing_pages.js#L5943) |
| GET | `/privacy-policy` | Route-level |  |  | [Source](../backend/routes/legal.js#L260) |
| GET | `/terms-and-conditions` | Route-level |  |  | [Source](../backend/routes/legal.js#L262) |
| GET | `/trips` | Route-level |  | Status `500` | [Source](../backend/routes/trips_public.js#L116) |
| GET | `/trips/{idOrSlug}` | Route-level |  | Status `404`, `500` | [Source](../backend/routes/trips_public.js#L130) |
| ALL | `/ws/callified-agent` | Route-level |  | Status `426` | [Source](../backend/server.js#L566) |
| ALL | `/ws/tally-connector` | Route-level |  | Status `426` | [Source](../backend/server.js#L573) |
