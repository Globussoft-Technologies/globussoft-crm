/**
 * Permission Catalog — Enterprise RBAC
 *
 * Defines all module × action permissions that can be granted to roles.
 * This is the source of truth for the RBAC system: only permissions listed
 * here can be assigned to roles. If a route checks a permission not in this
 * catalog, the middleware will reject it at validation time.
 *
 * Format: module (snake_case) → [ actions ]
 * Actions: read, write, update, delete, export, manage
 *
 * Multi-tenant: Each module is assumed tenant-scoped unless explicitly marked.
 *
 * Vertical-aware (Phase 1, 2026-06-15): the catalog is split into a COMMON
 * core + per-vertical extension maps (WELLNESS_MODULES / TRAVEL_MODULES).
 * `GET /api/roles/catalog` returns only the vertical-relevant subset so the
 * Roles & Permissions matrix on a travel tenant doesn't show wellness-only
 * surfaces (patients / prescriptions / inventory / etc.) and vice-versa.
 *
 * Backward compatibility:
 *   • PERMISSION_CATALOG (the UNION of common + wellness + travel) remains
 *     the route-declaration validation surface — isValidPermission accepts
 *     any catalog entry so modules can be wired into routes independently.
 *     Role-permission writes must additionally use
 *     validatePermissionForVertical. Existing cross-vertical rows are
 *     retained for audit/history, but are filtered from active permission
 *     reads and cannot be newly granted or restored.
 *   • Existing exports (getCatalog / getGroupedCatalog / PERMISSION_DOMAINS)
 *     keep returning the union shape every legacy caller already expects.
 *   • New helpers — getCatalogForVertical(v) / getGroupedCatalogForVertical(v)
 *     — give the vertical-filtered shape used by the catalog endpoint.
 *
 * Phase 1 explicitly does NOT decorate travel routes with requirePermission().
 * The travel-vertical perms below are display-only on the matrix; gating is
 * still verifyRole() at the route layer. Phase 2 will sweep in incremental
 * route-decoration partner-spec by partner-spec.
 */

const {
  WELLNESS_SIDEBAR_PERMISSION_SPECS,
} = require("./wellnessSidebarPermissions");

// ─────────────────────────────────────────────────────────────────────
// COMMON_MODULES — shared by every vertical (generic / wellness / travel).
// Anything an admin can grant on EVERY tenant goes here.
// ─────────────────────────────────────────────────────────────────────
const COMMON_MODULES = {
  // CRM Core
  contacts: ["read", "write", "update", "delete", "export"],
  deals: ["read", "write", "update", "delete", "export", "manage"],
  leads: ["read", "write", "update", "delete", "export"],
  tasks: ["read", "write", "update", "delete"],
  projects: ["read", "write", "update", "delete"],
  pipeline: ["read", "write", "update", "delete", "manage"],
  quotes: ["read", "write", "update", "delete", "export"],
  forecasting: ["read", "write", "export"],
  quotas: ["read", "write", "update", "delete"],

  // Communications
  communications: ["read", "write", "update", "delete", "export"],
  email: ["read", "write", "delete", "export"],
  sms: ["read", "write"],
  whatsapp: ["read", "write", "update", "delete", "manage"],
  // Personal, user-scoped settings surfaces. The Roles UI nests these
  // beneath the single Settings card instead of presenting extra modules.
  notifications: ["read"],
  notification_settings: ["read"],

  // Marketing
  marketing: ["read", "write", "update", "delete", "export", "manage"],

  // Service & Support
  tickets: ["read", "write", "update", "delete", "export"],
  knowledge_base: ["read", "write", "update", "delete"],
  surveys: ["read", "write", "update", "delete", "export"],
  chatbots: ["read", "write", "delete", "manage"],

  // Financial (shared subset — gift_cards + patient_wallets stay
  // wellness-only because they're the wellness-vertical surfaces from the
  // v3.8.x billing decomposition; Invoices is the cross-vertical surface).
  invoices: ["read", "write", "update", "delete", "export", "manage"],
  accounting: ["read", "write", "export"],
  payments: ["read", "write", "refund", "export"],
  expenses: ["read", "write", "update", "delete", "manage"],

  // Analytics
  reports: ["read", "write", "delete", "export"],
  dashboards: ["read", "write", "delete"],
  analytics: ["read", "export"],

  // Automation
  sequences: ["read", "write", "update", "delete"],

  // Documents
  documents: ["read", "write", "update", "delete", "export"],
  contracts: ["read", "write", "update", "delete"],
  signatures: ["read", "manage"],
  estimates: ["read", "write", "update", "delete", "export"],

  // Admin & Platform
  staff: ["read", "write", "update", "delete", "manage"],
  roles: ["read", "manage"],
  settings: ["read", "manage"],

  // Fine-grained visibility inside the single Settings workspace. These
  // grants never create extra sidebar modules; RolesAdmin nests them under
  // Settings > Configure. `settings.read` remains the API access baseline.
  settings_sections: [
    "general",
    "my_subscription",
    "branding",
    "billing",
    "pdf",
    "product_tours",
    "appearance",
    "notification_settings",
    "notifications_inbox",
    "members",
    "role_recovery",
    "integrations",
    "ai_generation",
    "forms_tracking",
    "api_webhooks",
    "website_hosting",
    "consent_templates",
    "clinical_role_types",
  ],
  audit: ["read", "export"],
  integrations: ["read", "write", "update", "delete", "manage"],
  developer: ["read", "manage"],
};

// Generic-only page permissions. These modules correspond to pages in the
// generic page catalog that are not shared by the wellness/travel products.
// Keep this separate from COMMON_MODULES so adding a generic page never
// changes another vertical's permission matrix.
const GENERIC_MODULES = {
  // One independently grantable module per Generic CRM sidebar destination.
  // Existing shared modules remain the route-level compatibility surface;
  // these page modules control navigation and page access independently.
  home: ["read"],
  adsgpt: ["read"],
  callified: ["read"],
  lead_reports: ["read", "write", "delete", "export"],
  lead_trash: ["read", "update"],
  field_config: ["read", "manage"],
  inbox: ["read", "write", "delete", "export"],
  landing_sites: ["read", "write", "update", "delete", "export", "manage"],
  web_visitors: ["read", "export"],
  commissions: ["read", "export"],
  agent_reports: ["read", "write", "delete", "export"],
  revenue_goals: ["read", "write", "delete", "export"],
  sales_teams: ["read", "write", "update", "delete", "manage"],
  pickup_plot_inventory: ["read", "write", "update", "delete", "manage"],
  pickup_inventory: ["read", "write", "update", "delete", "manage"],
  customer_workflows: ["read", "update"],
  transport_persons: ["read", "write", "update", "delete", "manage"],
  sales_executives: ["read", "write", "update", "delete", "manage"],
  billing_persons: ["read", "write", "update", "delete", "manage"],
  work_assignments: ["read", "write", "update", "delete", "manage"],
  site_visits: ["read", "update"],
  privacy: ["read", "manage"],
  csp_violations: ["read", "manage"],
  embed_allowlist: ["read", "manage"],
  admin_status: ["read", "manage"],

  // `commission_profiles` is also a Travel module. Reusing the key keeps the
  // permission name stable while each vertical receives only its own catalog.
  commission_profiles: ["read", "write", "update", "delete", "manage"],
  commission_data: ["read", "export"],
  channels: ["read", "write", "update", "delete", "manage"],
  industry_templates: ["read", "manage"],
  currencies: ["read", "manage"],
  data_import_export: ["read", "manage"],
  zapier: ["read", "write", "update", "delete", "manage"],
  workflows: ["read", "write", "update", "delete", "manage"],

  // Pickup/plot operational workspaces. These are deliberately independent
  // of role keys/names: a tenant admin can grant any custom role one or more
  // work queues without renaming the role.
  transport_workspace: ["read", "update"],
  broker_workspace: ["read", "update"],
  billing_workspace: ["read", "update"],
  playbooks: ["read", "write", "update", "delete"],
  territories: ["read", "write", "update", "delete"],
  live_chat: ["read", "write", "update", "delete"],
  support: ["read", "write", "update", "delete"],
  sla: ["read", "write", "update", "delete"],
  social: ["read", "write", "update", "delete"],
  field_permissions: ["read", "write", "update", "delete"],
  sandbox: ["read", "write", "update", "delete"],
  document_templates: ["read", "write", "update", "delete"],
  custom_objects: ["read", "write", "update", "delete"],
  lead_scoring: ["read", "write", "update", "delete"],
  deal_insights: ["read", "write", "update", "delete"],
  calendar: ["read", "write", "update", "delete"],
  ab_tests: ["read", "write", "update", "delete"],
  booking_pages: ["read", "write", "update", "delete"],
  web_forms: ["read", "write", "update", "delete"],
};

// ─────────────────────────────────────────────────────────────────────
// WELLNESS_MODULES — clinical, inventory, attendance, leave, and the
// wellness-specific financial split (gift_cards / patient_wallets).
// ─────────────────────────────────────────────────────────────────────
const WELLNESS_MODULES = {
  // `billing` was split into three per-surface modules in v3.8.x so
  // admins can grant Invoices access without also granting Gift Cards or
  // Patient Wallets (and vice-versa). Invoices is in COMMON_MODULES; the
  // other two stay wellness-only. Identical six-action surface.
  gift_cards: ["read", "write", "update", "delete", "export", "manage"],
  patient_wallets: ["read", "write", "update", "delete", "export", "manage"],
  // Tenant-wide clinic reports and imported report snapshots. This is a
  // separate grant from generic CRM reports so custom Wellness roles can be
  // given exactly the report actions they need.
  wellness_reports: ["read", "write", "delete", "export"],

  patients: ["read", "write", "update", "delete", "export", "export_masked", "manage"],
  wellness_treatment_plans: ["read"],
  // Tenant-wide Appointments LIST page (/wellness/appointments) — read/
  // write the every-appointment-in-the-clinic view. Owners / managers /
  // receptionists who triage the global queue need this; doctors who
  // only work their own slots do NOT (they use `my_appointments`).
  // Callified actions stay on the Appointments card because that is where
  // clinic staff initiate these calls. Keeping AI and manual calling
  // separate lets a tenant grant either mode independently.
  appointments: [
    "read",
    "write",
    "update",
    "delete",
    "export",
    "assign",
    "ai_call",
    "manual_call",
  ],
  // `my_appointments` gates /wellness/my-appointments — the per-practitioner
  // view that's intentionally distinct from the tenant-wide list. Split out
  // so a doctor / nurse can be granted "see my own appointments" without
  // unlocking the whole-clinic list, and conversely so an admin can be
  // granted the tenant-wide list without polluting their nav with a
  // "My Appointments" page they'd never use (admins aren't assigned slots).
  my_appointments: ["read"],
  // `call_history` gates /wellness/call-history (wellness vertical only).
  //
  //   read      — open the page at all. Everyone with it sees THEIR OWN calls.
  //   read_all  — see every staff member's calls, not just your own.
  //
  // Split the same way appointments / my_appointments is, and for the same
  // reason: a telecaller should be able to review their own conversations
  // without being handed the whole clinic's call log, which is a recording of
  // real patients discussing real treatment. ADMIN and MANAGER get read_all
  // implicitly — they already have clinic-wide oversight everywhere else.
  call_history: ["read", "read_all"],
  // `book_appointment` gates /wellness/book-appointment — the staff/
  // patient booking form. Telecallers / receptionists and admins/managers
  // use this to create appointments on behalf of patients. Split out so the
  // booking surface is independently grantable to other staff roles.
  book_appointment: ["write"],
  // `waitlist` gates /wellness/waitlist — the open-slot queue. Read
  // grants viewing the queue; write grants promote / disposition. Split
  // out so a telecaller can be granted waitlist management without also
  // getting the tenant-wide Appointments list.
  waitlist: ["read", "write"],
  // `calendar` is intentionally separate from `appointments` so admins
  // can grant view-only access to the Calendar day-grid surface
  // (`calendar.read`) without also unlocking the Appointments list
  // (`appointments.read`), the Book Appointment form
  // (`book_appointment.write`), and the My Appointments page
  // (`my_appointments.read`). Calendar mutations (drag-to-reschedule,
  // slot-click-to-book, right-click-cancel) gate on `calendar.write`.
  // The backend's PHI gates accept any of these permission sets for the
  // underlying /api/wellness/visits endpoint so every grant flow works
  // end-to-end.
  calendar: ["read", "write"],
  services: ["read", "write", "update", "delete"],
  prescriptions: ["read", "write", "update", "delete", "export"],
  // `my_prescriptions` gates the patient-portal Prescriptions tab — the
  // per-patient view that lists ONLY the logged-in patient's own Rx and
  // lets them download their own PDFs. Distinct from `prescriptions.read`
  // (which is the staff-wide tenant view) so the patient-facing surface
  // can be granted / revoked independently. `.read` covers both list and
  // PDF download — no separate export action. Granted to the CUSTOMER
  // system role by default; backend enforcement at the portal handler
  // ALSO scopes by `patientId: req.patient.id` so cross-patient access
  // is structurally impossible even if RBAC misconfigures the grant.
  my_prescriptions: ["read"],
  // `prescription_requests` gates the STAFF side of the renewal workflow —
  // the Prescription Requests admin page (list + review + accept / reject /
  // complete). Split out from `prescriptions` on purpose: a renewal request
  // is inbox work a receptionist or manager triages, whereas
  // `prescriptions.write` is the medico-legal act of prescribing and stays
  // doctor-only. A clinic can therefore staff the queue without handing out
  // prescribing rights.
  //   .read   — open the page + read a request
  //   .update — accept / reject / complete a request
  // There is no `.write`: staff never author a request, patients do.
  prescription_requests: ["read", "update"],
  // `my_prescription_requests` is the PATIENT-portal counterpart — raising
  // and listing your OWN renewal requests from the Android app. Mirrors the
  // my_prescriptions / prescriptions split above. Granted to the CUSTOMER
  // system role by default; the portal handlers ALSO scope every query by
  // `patientId: req.patient.id`, so cross-patient access stays structurally
  // impossible even if RBAC misconfigures the grant.
  my_prescription_requests: ["read", "write"],
  // `my_bookings` gates /wellness/my-bookings — the patient-facing
  // appointment management page (upcoming / pending / completed /
  // cancelled, with View / Cancel / Reschedule actions). Distinct from
  // both `appointments.read` (staff-wide list) and `my_appointments.read`
  // (practitioner's own schedule) so the patient surface can be granted /
  // revoked independently. Granted to the CUSTOMER system role by
  // default. Backend enforcement at /portal/appointments handlers ALSO
  // scopes by `patientId: req.patient.id` so cross-patient access is
  // structurally impossible even if RBAC misconfigures the grant.
  my_bookings: ["read"],
  consents: ["read", "write", "update", "delete"],
  visits: ["read", "read_all", "write", "update", "delete"],
  // `products` and `inventory` are deliberately separate modules.
  // `products` covers the master catalog (Product Categories, Product
  // master, Auto-consumption rules) — the "what" you can sell or
  // consume. `inventory` covers operational stock-movement (Vendors,
  // Receipts, Adjustments) — the "how much you have and how it
  // changed". A clinic might grant store managers `products.*`
  // (curating the catalogue) without giving them write access to the
  // stock ledger, or vice-versa.
  products: ["read", "write", "update", "delete", "manage"],
  inventory: ["read", "write", "update", "delete", "manage"],
  pos: ["read", "write", "manage"],

  // `attendance` gates /wellness/attendance — the clock-in / clock-out
  // + personal timesheet page. `.read` = view your own timesheet,
  // `.write` = clock in / out, `.manage` = view + edit other staff's
  // attendance and manage biometric devices (admin/manager only).
  // Split out so a CUSTOMER (patient) role can be denied this surface
  // entirely — the sidebar entry hides when the role lacks
  // `attendance.read`.
  attendance: ["read", "write", "manage"],
  // `leave` gates /wellness/leave — the leave-request + balance page.
  // `.read` = view your own balance + requests, `.write` = submit /
  // cancel your own requests, `.manage` = approve / reject and manage
  // leave policies + carry-forward runs (admin/manager only). Split out
  // so non-staff roles (CUSTOMER) can be denied; the API enforces
  // approval-tier gating via verifyRole independently of `.manage`.
  leave: ["read", "write", "manage"],
  // Policy authoring is a narrower HR/admin capability than approving
  // ordinary requests. Custom HR roles can receive this without granting
  // the general leave.manage permission to every manager.
  leave_policies: ["read", "manage"],
};

// ─────────────────────────────────────────────────────────────────────
// TRAVEL_MODULES — travel-vertical surfaces derived from actual code.
// Source of truth: backend/routes/travel_*.js + Sidebar.jsx's
// renderTravelNav(). Generic CRM modules (contacts / deals / leads /
// quotes / invoices / payments / reports / etc.) come from
// COMMON_MODULES; entries here are travel-only surfaces with no
// analogue in wellness or generic.
//
// Phase 1 scope: NOT yet decorated on routes (verifyRole + sub-brand
// guards still gate the API surface). The matrix shows these so admins
// can pre-configure RBAC posture for the Phase 2 sweep that adds
// requirePermission() per-route.
// ─────────────────────────────────────────────────────────────────────
const TRAVEL_MODULES = {
  // Page-specific Travel sidebar modules. Existing shared modules stay valid
  // as the route-level compatibility surface, but do not render as extra
  // Travel permission cards.
  travel_dashboard: ["read", "export"],
  travel_knowledge: ["read", "write", "update", "delete", "export"],
  travel_reviews: ["read", "write", "update", "delete"],
  quote_builder: ["read", "write", "update", "delete", "export", "manage"],
  supplier_credentials: ["read", "write", "update", "delete", "manage"],
  brochure_engine: ["read", "write", "update", "delete", "manage"],
  email_automation: ["read", "write", "update", "delete", "manage"],
  travel_web_forms: ["read", "write", "update", "delete"],
  public_links: ["read"],
  meeting_forms: ["read", "write", "update", "delete", "manage"],
  landing_pages: ["read", "write", "update", "delete", "manage"],
  travel_inbox: ["read", "write", "delete", "export"],
  travel_calendar: ["read", "write", "update", "delete"],
  gmail: ["read", "write", "delete"],
  travel_privacy: ["read", "manage"],
  brand_kits: ["read", "write", "update", "delete", "manage"],
  visa_applications: ["read", "write", "update", "delete", "manage"],
  visa_checklists: ["read", "write", "update", "delete", "manage"],
  embassy_rules: ["read", "write", "update", "delete", "manage"],
  // Sales & inbound funnel
  // `inbound_leads` gates the webhook-ingested operator queue at
  // /travel/inbound-leads (#904). Distinct from common `leads` because
  // the surface is the upstream ingestion view (raw webhook payloads
  // pre-conversion) — converted records land in `leads`.
  inbound_leads: ["read", "write", "manage"],
  diagnostics: ["read", "write", "update", "delete", "export"],
  // `pois` covers POI master + rep-suggested pending-approval queue
  // (#S99). `manage` gates the approve/reject actions on the queue.
  pois: ["read", "write", "update", "delete", "manage"],

  // Itineraries / templates / trips
  itineraries: ["read", "write", "update", "delete", "export"],
  itinerary_templates: ["read", "write", "update", "delete"],
  quote_templates: ["read", "write", "update", "delete"],
  // `trips` covers TMC sub-brand trip instances (school trips spawned
  // from `tmc_catalogue` templates).
  trips: ["read", "write", "update", "delete", "export"],
  tmc_catalogue: ["read", "write", "update", "delete", "manage"],

  // Pricing & costing
  cost_master: ["read", "write", "update", "delete", "manage"],
  pricing: ["read", "write", "update", "delete", "manage"],
  flight_quotes: ["read", "write", "update", "delete", "export"],
  sightseeing: ["read", "write", "update", "delete"],

  // Suppliers & payables
  suppliers: ["read", "write", "update", "delete", "manage"],
  commission_profiles: ["read", "write", "update", "delete", "manage"],
  // `payables` covers the cross-supplier A/P review surface
  // (/travel/payables, #903) plus payable-batch ops + settlement
  // timeline. Includes `export` for CSV/Excel exports the operator
  // surface offers.
  payables: ["read", "write", "update", "export"],
  // `tally` gates the local travel accounting workspace. Live connector
  // operations remain deferred, but configuration, mappings, previews,
  // queue preparation, history, and retry actions are independently
  // grantable from the broader invoice module.
  tally: ["read", "write", "update", "export", "manage"],
  cancellation_policies: ["read", "write", "update", "delete", "manage"],

  // Operations
  // `delete` added 2026-06-15 — required for DELETE /webcheckins/:id
  // (admin-only destruction of a stale check-in row). Mirrors the
  // delete-tier action available on other operational modules.
  web_checkins: ["read", "write", "update", "delete"],
  // `passport` covers the OCR verification queue (/travel/passport-verification)
  // — read = view queue, write = upload + scan, update = correct OCR
  // output, manage = approve / reject (admin/manager).
  passport: ["read", "write", "update", "manage"],
  // `visa` covers the Visa Sure sub-brand surfaces (dashboard, applications,
  // checklists, embassy rules). Phase 3 — most pages are scaffold shells.
  visa: ["read", "write", "update", "delete", "manage"],
  // Sub-brand specific (TMC school trips / RFU Umrah)
  // TMC vertical school-trip planning surfaces
  // Independently assigned access to the TMC teacher registration and
  // profile directory. This key exists in the Travel catalog only.
  teacher_onboarding: ["read", "update"],
  curriculum: ["read", "write", "update", "delete"],
  school_terms: ["read", "write", "update", "delete"],
  // RFU Umrah sub-brand surfaces
  religious_packets: ["read", "write", "update", "delete"],
  rfu_profiles: ["read", "write", "update", "delete"],

  // Marketing flyer surfaces (#908)
  flyer_studio: ["read", "write", "manage"],
  flyer_templates: ["read", "write", "update", "delete"],
};

// ─────────────────────────────────────────────────────────────────────
// Give every Wellness sidebar destination its own permission card while
// preserving the legacy module's action surface. Ungated personal pages use
// a read-only card because their visibility is page-level, not API-level.
for (const [
  ,
  targetModule,
  legacyModule,
  targetAction,
] of WELLNESS_SIDEBAR_PERMISSION_SPECS) {
  const sourceActions = legacyModule
    ? WELLNESS_MODULES[legacyModule] ||
      COMMON_MODULES[legacyModule] || [targetAction]
    : [targetAction];
  WELLNESS_MODULES[targetModule] = [...sourceActions];
}

// Loyalty rules and referral rewards have update endpoints in the Wellness
// API, while the page's legacy `reports` permission set does not include the
// `update` action. Keep the page's existing action set and add the API action
// so permission middleware validation does not abort backend startup.
WELLNESS_MODULES.wellness_loyalty = [...COMMON_MODULES.reports, "update"];

// The Holidays and Working Hours route contracts use mutation verbs rather
// than the generic Settings card's `manage` action. Keep those exact route
// permissions grantable while preserving their read-only source card.
WELLNESS_MODULES.wellness_holidays = ["read", "write", "delete"];
WELLNESS_MODULES.wellness_working_hours = ["read", "update"];
WELLNESS_MODULES.wellness_revenue_goals = ["read", "write", "update", "delete", "export"];
// These sensitive report pages do not inherit from generic reports, but
// still expose their full explicit Wellness action sets in the role editor.
WELLNESS_MODULES.wellness_reports = ["read", "write", "delete", "export"];
WELLNESS_MODULES.wellness_per_location = ["read", "write", "delete", "export"];

// Field-Level Permissions is shared into Wellness from the generic page
// catalog. Keep its complete mutation surface available to Wellness roles.
WELLNESS_MODULES.wellness_field_permissions = [...GENERIC_MODULES.field_permissions];

// Automation settings can trigger patient messaging. Its permission stays
// separate from the shared WhatsApp and Marketing API permissions.
WELLNESS_MODULES.wellness_whatsapp_automations = ["read", "write"];

// The Drug Catalogue has full CRUD endpoints guarded by the independent
// `wellness_drugs` page permission. Prescribers continue to use the separate
// `prescriptions.write` quick-add route; it does not grant catalogue writes.
WELLNESS_MODULES.wellness_drugs = ["read", "write"];

// Attendance page tabs are independently assignable. The first two modules
// are generated from the sidebar page specs above; narrow their inherited
// legacy action sets to the actual tab controls. Regularization review is a
// separate tab, with manage reserved for approve/reject actions.
WELLNESS_MODULES.wellness_attendance = ["read", "write"];
WELLNESS_MODULES.wellness_attendance_dashboard = ["read"];
WELLNESS_MODULES.wellness_attendance_regularization = ["read", "manage"];

// Per-vertical catalogs (what the matrix renders for each tenant type)
// ─────────────────────────────────────────────────────────────────────
const PERMISSION_CATALOG_GENERIC = { ...COMMON_MODULES, ...GENERIC_MODULES };
const PERMISSION_CATALOG_WELLNESS = { ...COMMON_MODULES, ...WELLNESS_MODULES };
// Wellness uses four dedicated page permissions for the current Meta
// WhatsApp workspace. The shared WhatsApp module remains valid for Generic
// and Travel, but is not part of the Wellness role editor/API grant set.
delete PERMISSION_CATALOG_WELLNESS.whatsapp;
const PERMISSION_CATALOG_TRAVEL = { ...COMMON_MODULES, ...TRAVEL_MODULES };

// Union — the validation surface. isValidPermission accepts ANY entry
// here so DB rows referencing cross-vertical permissions (e.g. a travel
// tenant carrying a legacy `patients.read` grant from a misconfigured
// import) don't blow up at the validator. The UI hides cross-vertical
// entries via the vertical-filtered catalog endpoint — no destructive
// migration is needed.
const PERMISSION_CATALOG = {
  ...COMMON_MODULES,
  ...GENERIC_MODULES,
  ...WELLNESS_MODULES,
  ...TRAVEL_MODULES,
  // Generic Calendar supports update/delete. The vertical module maps also
  // define `calendar`; keep the union validator aware of every valid action
  // instead of letting the later spread overwrite the Generic actions.
  calendar: ["read", "write", "update", "delete"],
  // Wellness exposes the WhatsApp page as read-only, while Generic CRM also
  // grants message/template writes. Keep both actions valid in the union so
  // the generic role editor can round-trip `whatsapp.write`.
  whatsapp: ["read", "write", "update", "delete", "manage"],
};

// ─────────────────────────────────────────────────────────────────────
// Domain groupings — render order on the Roles & Permissions matrix.
// Split into common head + per-vertical body + shared Admin trailer so
// the Admin & Platform section always sits at the bottom regardless of
// vertical.
// ─────────────────────────────────────────────────────────────────────
const COMMON_DOMAINS_HEAD = [
  {
    domain: "CRM Core",
    modules: [
      "contacts",
      "deals",
      "leads",
      "tasks",
      "projects",
      "pipeline",
      "quotes",
      "forecasting",
      "quotas",
    ],
  },
  {
    domain: "Communications",
    modules: ["communications", "email", "sms", "whatsapp"],
  },
  {
    domain: "Marketing",
    modules: ["marketing"],
  },
  {
    domain: "Service & Support",
    modules: ["tickets", "knowledge_base", "surveys", "chatbots"],
  },
  {
    domain: "Financial",
    modules: ["invoices", "accounting", "payments", "expenses"],
  },
  {
    domain: "Analytics",
    modules: ["reports", "dashboards", "analytics"],
  },
  {
    domain: "Automation",
    modules: ["workflows", "sequences"],
  },
  {
    domain: "Documents",
    modules: ["documents", "contracts", "signatures", "estimates"],
  },
];

const ADMIN_DOMAIN = {
  domain: "Admin & Platform",
  modules: [
    "staff",
    "roles",
    "settings",
    "settings_sections",
    "notifications",
    "notification_settings",
    "audit",
    "integrations",
    "developer",
  ],
};

const WELLNESS_DOMAINS_BODY = [
  {
    domain: "WhatsApp",
    modules: [
      "wellness_whatsapp_chatbox",
      "wellness_whatsapp_campaigns",
      "wellness_whatsapp_templates",
      "wellness_whatsapp_automations",
    ],
  },
  {
    domain: "Wellness Financial",
    modules: ["gift_cards", "patient_wallets"],
  },
  {
    domain: "Wellness Reports",
    modules: ["wellness_reports"],
  },
  {
    domain: "Wellness Clinical",
    modules: [
      "patients",
      "wellness_treatment_plans",
      "appointments",
      "my_appointments",
      "book_appointment",
      "waitlist",
      "calendar",
      "services",
      "prescriptions",
      "my_prescriptions",
      "prescription_requests",
      "my_prescription_requests",
      "my_bookings",
      "consents",
      "visits",
    ],
  },
  {
    domain: "Catalog",
    modules: ["wellness_packages", "wellness_my_packages"],
  },
  {
    domain: "Wellness Inventory",
    modules: ["products", "inventory", "pos"],
  },
  {
    domain: "Attendance",
    modules: [
      "wellness_attendance",
      "wellness_attendance_dashboard",
      "wellness_attendance_regularization",
    ],
  },
  {
    domain: "Staff Self-Service",
    modules: [
      "attendance",
      "leave",
      "leave_policies",
    ],
  },
];

const TRAVEL_DOMAINS_BODY = [
  {
    domain: "Travel Sales",
    modules: ["inbound_leads", "diagnostics", "pois"],
  },
  {
    domain: "Travel Itineraries & Trips",
    modules: [
      "itineraries",
      "itinerary_templates",
      "quote_templates",
      "trips",
      "tmc_catalogue",
    ],
  },
  {
    domain: "Travel Pricing",
    modules: ["cost_master", "pricing", "flight_quotes", "sightseeing"],
  },
  {
    domain: "Travel Suppliers",
    modules: [
      "suppliers",
      "commission_profiles",
      "payables",
      "cancellation_policies",
    ],
  },
  {
    domain: "Travel Accounting",
    modules: ["tally"],
  },
  {
    domain: "Travel Operations",
    modules: ["web_checkins", "passport", "visa"],
  },
  {
    domain: "Travel Sub-brand",
    modules: [
      "curriculum",
      "school_terms",
      "religious_packets",
      "rfu_profiles",
    ],
  },
  {
    domain: "Travel Administration",
    modules: ["teacher_onboarding", "public_links"],
  },
  {
    domain: "Travel Marketing",
    modules: ["flyer_studio", "flyer_templates"],
  },
];

const PERMISSION_DOMAINS_GENERIC = [
  ...COMMON_DOMAINS_HEAD,
  { domain: "Generic CRM Pages", modules: Object.keys(GENERIC_MODULES) },
  ADMIN_DOMAIN,
];
const PERMISSION_DOMAINS_WELLNESS = [
  ...COMMON_DOMAINS_HEAD,
  ...WELLNESS_DOMAINS_BODY,
  ADMIN_DOMAIN,
];
const PERMISSION_DOMAINS_TRAVEL = [
  ...COMMON_DOMAINS_HEAD,
  ...TRAVEL_DOMAINS_BODY,
  ADMIN_DOMAIN,
];

// Union — preserved for back-compat with the legacy getGroupedCatalog()
// callers (the matrix's pre-fetch fallback path uses this union shape).
const PERMISSION_DOMAINS = [
  ...COMMON_DOMAINS_HEAD,
  ...WELLNESS_DOMAINS_BODY,
  ...TRAVEL_DOMAINS_BODY,
  ADMIN_DOMAIN,
];

// Build a grouped catalog (matrix-render shape) for an arbitrary
// (catalog, domains) pair. Pulled out so getGroupedCatalog (union) and
// getGroupedCatalogForVertical (filtered) share one implementation.
function buildGroupedCatalog(catalog, domains) {
  const moduleToDomain = new Map();
  for (const { domain, modules } of domains) {
    for (const m of modules) moduleToDomain.set(m, domain);
  }
  const groups = new Map();
  for (const { domain } of domains) groups.set(domain, []);
  groups.set("Other", []);
  for (const [module, actions] of Object.entries(catalog)) {
    const domain = moduleToDomain.get(module) || "Other";
    groups.get(domain).push({ module, actions: [...actions] });
  }
  return Array.from(groups.entries())
    .filter(([, modules]) => modules.length > 0)
    .map(([domain, modules]) => ({ domain, modules }));
}

/**
 * Returns the union catalog grouped by domain — back-compat shape used
 * by callers that don't yet know about verticals (the legacy fallback
 * path, audit tooling, validation tests).
 */
function getGroupedCatalog() {
  return buildGroupedCatalog(PERMISSION_CATALOG, PERMISSION_DOMAINS);
}

function deepCloneCatalog(source) {
  return Object.fromEntries(
    Object.entries(source).map(([module, actions]) => [module, [...actions]]),
  );
}

/**
 * Returns the per-vertical catalog (module → [actions]) as a fresh
 * object so callers can mutate without poisoning the source.
 * Unknown / null vertical falls through to the generic catalog (safe
 * default — no wellness/travel-only modules surface in the matrix).
 */
function getCatalogForVertical(vertical) {
  // Deep clone (not a shallow spread) so callers can mutate the returned
  // catalog — including the per-module action arrays — without poisoning the
  // shared PERMISSION_CATALOG_* sources.
  switch (vertical) {
    case "wellness":
      return structuredClone(PERMISSION_CATALOG_WELLNESS);
    case "travel":
      return structuredClone(PERMISSION_CATALOG_TRAVEL);
    default:
      return structuredClone(PERMISSION_CATALOG_GENERIC);
  }
}

/**
 * Returns the per-vertical catalog grouped by domain (matrix-render
 * shape). Used by GET /api/roles/catalog so the Roles & Permissions
 * page on a travel tenant only shows COMMON + TRAVEL modules and on a
 * wellness tenant only shows COMMON + WELLNESS modules.
 */
function getGroupedCatalogForVertical(vertical) {
  const catalog = getCatalogForVertical(vertical);
  const domains =
    vertical === "wellness"
      ? PERMISSION_DOMAINS_WELLNESS
      : vertical === "travel"
        ? PERMISSION_DOMAINS_TRAVEL
        : PERMISSION_DOMAINS_GENERIC;
  return buildGroupedCatalog(catalog, domains);
}

/**
 * Validate a (module, action) pair against the UNION catalog.
 * Stays union-based deliberately so a role row referencing a cross-
 * vertical perm (e.g. legacy import noise) doesn't reject at validate
 * time — the UI hides such rows, the DB preserves them.
 */
function isValidPermission(module, action) {
  const actions = PERMISSION_CATALOG[module];
  if (!actions) return false;
  return actions.includes(action);
}

/**
 * Validate a (module, action) pair against the per-vertical catalog
 * (Bug 4 — Catalog Validation). Returns one of:
 *
 *   { ok: true }                               — module + action valid for vertical
 *   { ok: false, code: 'INVALID_MODULE', error } — module not in vertical catalog
 *   { ok: false, code: 'INVALID_ACTION', error } — module valid, action not
 *
 * Distinct from isValidPermission (union surface) so the role-write
 * endpoints can enforce vertical isolation at their write boundary.
 *
 * Error messages match the exact strings the QA spec requested so
 * test assertions and frontend toast copy can pin them verbatim.
 */
function validatePermissionForVertical(module, action, vertical) {
  const catalog = getCatalogForVertical(vertical);
  const actions = catalog[module];
  if (!actions) {
    return {
      ok: false,
      code: "INVALID_MODULE",
      error: `Module '${module}' is not valid for this tenant`,
    };
  }
  if (!actions.includes(action)) {
    return {
      ok: false,
      code: "INVALID_ACTION",
      error: `Action '${action}' is not valid for module '${module}'`,
    };
  }
  return { ok: true };
}

/**
 * Convenience boolean form for call sites that don't need the error
 * detail. Use validatePermissionForVertical when you need to return
 * the user-facing message (which is most of the time inside route
 * handlers — keep the rich form).
 */
function isValidPermissionForVertical(module, action, vertical) {
  return validatePermissionForVertical(module, action, vertical).ok;
}

function getModules() {
  return Object.keys(PERMISSION_CATALOG);
}

function getActions(module) {
  return PERMISSION_CATALOG[module] || [];
}

function getCatalog() {
  // Deep clone — a shallow `{ ...PERMISSION_CATALOG }` shares the per-module
  // action ARRAYS, so a caller doing `catalog.contacts.push(...)` would poison
  // the source. structuredClone gives callers a fully-isolated copy.
  return structuredClone(PERMISSION_CATALOG);
}

module.exports = {
  PERMISSION_CATALOG,
  PERMISSION_DOMAINS,
  COMMON_MODULES,
  GENERIC_MODULES,
  WELLNESS_MODULES,
  TRAVEL_MODULES,
  PERMISSION_CATALOG_GENERIC,
  PERMISSION_CATALOG_WELLNESS,
  PERMISSION_CATALOG_TRAVEL,
  PERMISSION_DOMAINS_GENERIC,
  PERMISSION_DOMAINS_WELLNESS,
  PERMISSION_DOMAINS_TRAVEL,
  isValidPermission,
  isValidPermissionForVertical,
  validatePermissionForVertical,
  getModules,
  getActions,
  getCatalog,
  getGroupedCatalog,
  getCatalogForVertical,
  getGroupedCatalogForVertical,
};
