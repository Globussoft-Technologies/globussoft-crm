/**
 * Boot-time RBAC backfill (idempotent).
 *
 * Runs before server.js starts listening. On every server start, walks
 * the DB and ensures the canonical RBAC shape exists:
 *   - Platform-level OWNER role (tenantId = null), with every OWNER user
 *     assigned to it.
 *   - Per-tenant ADMIN / MANAGER / CUSTOMER / USER system roles, with the
 *     correct permission grants attached.
 *   - UserRole assignments for every staff/customer user, derived from the
 *     legacy User.role and User.userType columns.
 *
 * Mirrors the logic of scripts/seed-rbac-only.js (which stays as a manual CLI
 * tool for operators who want to run it explicitly) — but kept self-contained
 * so a refactor of one file can't silently break server boot. Both files are
 * idempotent: find-first → create, never TRUNCATE, never UPSERT, never touch
 * existing rows. The unique constraints (@@unique([tenantId, key]) on Role,
 * @@unique([roleId, module, action]) on RolePermission, @@unique([userId,
 * roleId]) on UserRole) guarantee no duplicates ever land.
 *
 * Set DISABLE_RBAC_BOOT_SYNC=1 to skip (useful for the side-by-side coverage
 * instance that already runs with DISABLE_CRONS=1).
 */

const prisma = require('../lib/prisma');
const {
  PERMISSION_CATALOG,
  getCatalogForVertical,
} = require('../lib/permissionCatalog');
const {
  GENERIC_SIDEBAR_PERMISSION_SPECS,
  GENERIC_SIDEBAR_PERMISSION_BY_PATH,
  GENERIC_SIDEBAR_LEGACY_PERMISSION_BY_PATH,
} = require('../lib/genericSidebarPermissions');
const {
  TRAVEL_SIDEBAR_PERMISSION_SPECS,
  TRAVEL_SIDEBAR_PERMISSION_BY_PATH,
  TRAVEL_SIDEBAR_LEGACY_PERMISSION_BY_PATH,
} = require('../lib/travelSidebarPermissions');
const {
  WELLNESS_SIDEBAR_PERMISSION_SPECS,
  WELLNESS_SIDEBAR_PERMISSION_BY_PATH,
  WELLNESS_SIDEBAR_LEGACY_PERMISSION_BY_PATH,
} = require('../lib/wellnessSidebarPermissions');
const {
  getCatalogForVertical: getWidgetCatalogForVertical,
} = require('../lib/widgetCatalog');

const GENERIC_SIDEBAR_PERMISSION_MIGRATION_KEY = 'rbac.genericSidebarPermissions.v1';
const GENERIC_ROLE_BASELINES_MIGRATION_KEY = 'rbac.genericRoleBaselines.v1';
const GENERIC_WIDGET_DEFAULTS_MIGRATION_KEY = 'rbac.genericWidgetDefaults.v1';
const GENERIC_ADMIN_DEFAULT_WIDGETS_MIGRATION_KEY = 'rbac.genericAdminDefaultWidgets.v1';
const GENERIC_ADMIN_DEFAULT_ONLY_WIDGET_KEYS = [
  'generic-expected-revenue',
  'generic-total-contacts',
  'generic-conversion-rate',
];
const GENERIC_ROLE_BASELINE_PERMISSIONS = ['dashboards.read'];
const NOTIFICATION_SETTINGS_BASELINE_PERMISSIONS = [
  'settings.read',
  'settings_sections.notification_settings',
  'notification_settings.read',
];
const NOTIFICATION_SETTINGS_DEFAULTS_MIGRATION_KEY = 'rbac.notificationSettingsDefaults.v1';
const TRAVEL_SIDEBAR_PERMISSION_MIGRATION_KEY = 'rbac.travelSidebarPermissions.v1';
const TRAVEL_PUBLIC_LINKS_PERMISSION_MIGRATION_KEY = 'rbac.travelPublicLinksPermission.v1';
const WELLNESS_SIDEBAR_PERMISSION_MIGRATION_KEY = 'rbac.wellnessSidebarPermissions.v2';
const WELLNESS_TELECALLER_PERMISSION_MIGRATION_KEY = 'rbac.wellnessTelecallerPermissions.v1';
const WELLNESS_ROUTE_PERMISSION_MIGRATION_KEY = 'rbac.wellnessRoutePermissions.v1';
const WELLNESS_WHATSAPP_AUTOMATION_PERMISSION_MIGRATION_KEY = 'rbac.wellnessWhatsAppAutomationPermission.v1';
const WELLNESS_MY_PACKAGES_CUSTOMER_PERMISSION_MIGRATION_KEY = 'rbac.wellnessMyPackagesCustomerPermission.v1';
const WELLNESS_FEATURE_PERMISSION_MIGRATION_KEY = 'rbac.wellnessFeaturePermissions.v1';
const WELLNESS_TELECALLER_VISITS_PERMISSION_MIGRATION_KEY = 'rbac.wellnessTelecallerClinicalReadPermission.v2';
const WELLNESS_EXPLICIT_PAGE_DEFAULTS_MIGRATION_KEY = 'rbac.wellnessExplicitPageDefaults.v2';
const WELLNESS_DEFAULT_ROLE_KEYS = [
  'ADMIN', 'MANAGER', 'USER', 'CUSTOMER', 'DOCTOR', 'PROFESSIONAL',
  'NURSE', 'RECEPTIONIST', 'TELECALLER', 'HELPER',
];
const WELLNESS_DRUGS_READ_ROLE_KEYS = new Set(['ADMIN', 'MANAGER', 'DOCTOR']);
const WELLNESS_WHATSAPP_AUTOMATION_READ_ROLE_KEYS = new Set(['ADMIN', 'MANAGER']);
const WELLNESS_SENSITIVE_REPORT_MODULES = new Set([
  'wellness_owner_dashboard',
  'wellness_reports',
  'wellness_per_location',
]);
const WELLNESS_NON_FINANCIAL_ROLE_KEYS = [
  'USER', 'CUSTOMER', 'DOCTOR', 'PROFESSIONAL', 'NURSE',
  'RECEPTIONIST', 'TELECALLER', 'HELPER',
];
const WELLNESS_SENSITIVE_REPORT_PERMISSION_SOURCES = [
  { module: 'wellness_owner_dashboard', action: 'read', source: 'reports.read' },
  ...['read', 'write', 'delete', 'export'].flatMap((action) => [
    { module: 'wellness_reports', action, source: `reports.${action}` },
    { module: 'wellness_per_location', action, source: `reports.${action}` },
  ]),
];

const MANAGER_PERMISSIONS = [
  'contacts.read', 'contacts.write', 'contacts.update',
  'deals.read', 'deals.write', 'deals.update',
  'leads.read', 'leads.write', 'leads.update', 'leads.delete', 'leads.export',
  'tasks.read', 'tasks.write', 'tasks.update',
  'projects.read', 'projects.write', 'projects.update',
  'pipeline.read', 'pipeline.write', 'pipeline.update',
  'quotes.read', 'quotes.write', 'quotes.update',
  'reports.read', 'reports.export',
  'dashboards.read',
  'analytics.read', 'analytics.export',
  // `billing` was decomposed in v3.8.x → invoices / gift_cards /
  // patient_wallets. MANAGER inherits read across all three.
  'invoices.read',
  'gift_cards.read',
  'patient_wallets.read',
  'staff.read',
  // Roles read-only — Manager can SEE the role matrix (audit trail / who
  // has what) but cannot grant or revoke (manage stays with Admin).
  'roles.read',
  'communications.read', 'communications.write',
  'email.read', 'email.write',
  'sms.read', 'sms.write',
  'whatsapp.read', 'whatsapp.write',
  'marketing.read', 'marketing.write', 'marketing.update',
  'tickets.read', 'tickets.write', 'tickets.update',
  'surveys.read', 'surveys.write', 'surveys.update',
  'documents.read', 'documents.write', 'documents.update',
  'contracts.read', 'contracts.write', 'contracts.update',
  'estimates.read', 'estimates.write', 'estimates.update', 'estimates.export',
  // Wellness oversight surfaces — Manager needs READ on clinical / inventory
  // / POS to triage and report, but no clinical-mutation rights (that's
  // Doctor / Nurse / Receptionist). Spec §2 MANAGER row.
  'patients.read',
  'appointments.read', 'appointments.assign',
  // Preserve the call access MANAGER had before appointment calling was
  // split into explicit RBAC actions.
  'appointments.ai_call', 'appointments.manual_call',
  'services.read',
  // Preserve the former ADMIN/MANAGER service-catalogue management routes
  // as explicit grants now that catalog writes use page permissions.
  'services.write', 'services.update',
  // Applying a purchased gift card remains part of the manager's front-desk
  // workflow; the route now checks the exact permission rather than role.
  'gift_cards.update',
  'inventory.read',
  'pos.read',
  // Wellness master catalog — Manager curates products + auto-consumption
  // rules so they can keep what's billable in sync with what's actually
  // delivered. (Inventory ledger ops are still admin-only by default.)
  'products.read', 'products.write', 'products.update',
  // Staff self-service — Manager clocks in/out, submits their own leave,
  // and has manage-tier on both surfaces (view other staff's attendance,
  // approve/reject leave requests).
  'attendance.read', 'attendance.write', 'attendance.manage',
  'leave.read', 'leave.write', 'leave.manage',
  // Travel vertical — preserves the access contract MANAGER held under
  // the prior verifyRole(['ADMIN','MANAGER']) gates before the RBAC
  // migration to requirePermission(). Every entry below corresponds to a
  // route previously reachable by MANAGER; delete-tier and manage-tier
  // actions that were gated on verifyRole(['ADMIN']) stay admin-only
  // (e.g. trips.delete, suppliers.manage, tmc_catalogue.manage,
  // visa.delete).
  'trips.read', 'trips.write', 'trips.update', 'trips.export',
  'tmc_catalogue.read', 'tmc_catalogue.write', 'tmc_catalogue.update', 'tmc_catalogue.delete',
  'itineraries.read', 'itineraries.update',
  'itinerary_templates.read', 'itinerary_templates.write', 'itinerary_templates.update',
  'quote_templates.write', 'quote_templates.update',
  'quotes.delete', 'quotes.export',
  'invoices.write', 'invoices.update', 'invoices.delete', 'invoices.export',
  'cost_master.write', 'cost_master.update', 'cost_master.delete',
  'pricing.write', 'pricing.update',
  'sightseeing.write', 'sightseeing.update',
  'payables.write', 'payables.update', 'payables.export',
  'tally.read', 'tally.write', 'tally.update', 'tally.export',
  'cancellation_policies.write', 'cancellation_policies.update',
  'suppliers.read', 'suppliers.write', 'suppliers.update', 'suppliers.delete',
  'commission_profiles.write', 'commission_profiles.update',
  'web_checkins.write', 'web_checkins.update',
  'passport.read', 'passport.update',
  'visa.read', 'visa.write', 'visa.update',
  'diagnostics.read', 'diagnostics.update',
  'pois.read',
  'curriculum.read', 'curriculum.write',
  'flyer_studio.write',
  'flyer_templates.read', 'flyer_templates.write', 'flyer_templates.update',
  // Call History — MANAGER oversees the whole clinic's calling, so both
  // `read` (open the page) and `read_all` (see every staff member's
  // calls). Wellness-only; the vertical filter drops it on generic/travel.
  'call_history.read', 'call_history.read_all',
  // Prescription renewal queue — manager triages and dispositions it.
  // Wellness-only; the vertical filter drops it on generic/travel.
  'prescription_requests.read', 'prescription_requests.update',
  'wellness_telecaller.read', 'wellness_telecaller.update',
  // Manager remains a default clinic-wide operator, but receives scoped
  // Wellness grants instead of inheriting clinic financial access from the
  // generic CRM reports card.
  'visits.read',
  'visits.read_all',
  'wellness_drugs.read',
  'wellness_treatment_plans.read',
  'wellness_locations.manage',
  'wellness_owner_dashboard.read',
  'wellness_reports.read', 'wellness_reports.export',
  'wellness_per_location.read',
  'wellness_whatsapp_automations.read',
];

// Generic-only manager additions live outside the shared preset. A catalog
// filter alone is insufficient because names such as `calendar` also exist on
// wellness; explicit vertical selection keeps those role matrices unchanged.
const GENERIC_MANAGER_PERMISSIONS = [
  'playbooks.read', 'playbooks.write', 'playbooks.update',
  'territories.read', 'territories.write', 'territories.update',
  'live_chat.read', 'live_chat.write', 'live_chat.update',
  'support.read', 'support.write', 'support.update',
  'sla.read', 'sla.write', 'sla.update',
  'social.read', 'social.write', 'social.update',
  'document_templates.read', 'document_templates.write', 'document_templates.update',
  'lead_scoring.read', 'lead_scoring.write', 'lead_scoring.update',
  'deal_insights.read', 'deal_insights.write', 'deal_insights.update',
  'calendar.read', 'calendar.write', 'calendar.update',
  'ab_tests.read', 'ab_tests.write', 'ab_tests.update',
  'booking_pages.read', 'booking_pages.write', 'booking_pages.update',
  'web_forms.read', 'web_forms.write', 'web_forms.update',
  'forecasting.read', 'quotas.read', 'sequences.read', 'settings.read',
];

const CUSTOMER_PERMISSIONS = [
  // Spec §2 CUSTOMER row — patient/customer portal access. LEADS-read so a
  // customer can view their own enquiry record. VISITS + PAYMENTS read so
  // they can see prior visits and what they've paid. CONSENTS write is the
  // sign-on-canvas action — needed for the patient-portal consent flow.
  // `my_prescriptions.read` is the patient-scoped counterpart to staff-
  // wide `prescriptions.read`; CUSTOMER never gets the tenant-wide grant.
  'leads.read',
  'appointments.read',
  'services.read',
  // `billing` decomposed in v3.8.x; CUSTOMER gets invoices.read so they
  // can still see their own invoice list.
  'invoices.read',
  'payments.read',
  'documents.read',
  'my_prescriptions.read',
  // `my_bookings.read` gates the /wellness/my-bookings patient
  // appointment management page (upcoming / pending / completed /
  // cancelled with Cancel + Reschedule actions). Distinct from staff-
  // facing `my_appointments.read` (practitioner's own schedule).
  'my_bookings.read',
  'wellness_my_packages.read',
  // `my_prescription_requests.*` gates the Android app's renewal flow —
  // raising a request against your OWN prescription and listing your own
  // request history. The patient-scoped counterpart to staff-wide
  // `prescription_requests.*`; CUSTOMER never gets the staff grant. The
  // portal handlers additionally scope every query by
  // `patientId: req.patient.id`.
  'my_prescription_requests.read', 'my_prescription_requests.write',
  'consents.read', 'consents.write',
  'visits.read',
];

const USER_PERMISSIONS = [
  'contacts.read',
  'deals.read',
  'leads.read',
  'tasks.read',
  'projects.read',
  'pipeline.read',
  'quotes.read',
  'dashboards.read',
  'analytics.read',
  'communications.read',
  'email.read',
  'sms.read',
  'tickets.read',
  'surveys.read',
  'documents.read',
  'contracts.read',
  'estimates.read',
  // Spec §2 USER row — base staff member needs to view + create their own
  // appointments. Roles.read is intentionally omitted (spec asks to remove
  // it from USER); was never granted here anyway, so this stays clean.
  'appointments.read', 'appointments.write',
  // Staff self-service — every staff USER needs to clock in and request
  // leave for themselves. Approval-tier (`.manage`) stays with manager/
  // admin via verifyRole in routes/leave.js + routes/attendance.js.
  'attendance.read', 'attendance.write',
  'leave.read', 'leave.write',
  // Call History — OWN calls only. `read_all` is a deliberate grant that
  // stays with ADMIN / MANAGER, because a recording is a real patient
  // discussing real treatment.
  'call_history.read',
];

// Wellness vertical-specific custom roles. Each one carries the
// permissions its day-to-day workflow needs — defined here so the seed
// + boot-time ensure script + admin UI all converge on the same starting
// state. Admins can pare these back per-tenant via the Roles &
// Permissions UI; the ensure step won't overwrite existing roles, only
// create-if-missing.

const DOCTOR_PERMISSIONS = [
  // Spec §2 DOCTOR row — clinical owner. R/W/U/D on patients +
  // appointments + visits + prescriptions so the doctor can fully manage
  // their patient records. Delete is intentional: a doctor may need to
  // void an erroneous prescription / cancel a visit they own.
  'patients.read', 'patients.write', 'patients.update', 'patients.delete',
  'appointments.read', 'appointments.write', 'appointments.update', 'appointments.delete',
  // `appointments` was split into per-page modules in v3.8.x —
  // `my_appointments` for the practitioner's own-slot view (the page
  // doctors actually use day-to-day) and `waitlist` for the open-slot
  // queue. Doctors get both .read grants since they were implied by the
  // pre-split contract. `book_appointment` is intentionally omitted —
  // doctors don't book on behalf of patients (that's receptionist /
  // telecaller work); admins can grant it later if a clinic flips that
  // convention.
  'my_appointments.read',
  'waitlist.read',
  // `calendar` is a sibling-permission to `appointments` — separated so
  // admins can grant view-only Calendar access independently of the
  // Appointments list / Book Appointment form. Doctors get both since
  // they live in the Calendar day-grid view.
  'calendar.read', 'calendar.write',
  'visits.read', 'visits.write', 'visits.update', 'visits.delete',
  'wellness_drugs.read',
  'wellness_treatment_plans.read',
  'prescriptions.read', 'prescriptions.write', 'prescriptions.update', 'prescriptions.delete',
  // The prescribing doctor is notified whenever a patient asks to renew an
  // Rx they wrote — they need to open that request and action it.
  'prescription_requests.read', 'prescription_requests.update',
  'consents.read', 'consents.write',
  'services.read',
  // Doctor sees the product catalog (to know what's available to order)
  // and the inventory level (to know what's in stock), but doesn't write
  // either — that's Nurse + storeroom work.
  'products.read',
  'inventory.read',
  'documents.read', 'documents.write',
  // Spec §2 DOCTOR row — read-only access to reports / dashboards /
  // contacts. No reports.write/delete (those stay with manager-tier).
  'reports.read',
  'dashboards.read',
  'contacts.read',
  // Staff self-service — doctor clocks in/out + manages their own leave.
  // Approval is manager-tier and stays with verifyRole(ADMIN/MANAGER).
  'attendance.read', 'attendance.write',
  'leave.read', 'leave.write',
  // Call History — OWN calls only. `read_all` is a deliberate grant that
  // stays with ADMIN / MANAGER, because a recording is a real patient
  // discussing real treatment.
  'call_history.read',
];

// Professional is a distinct Wellness staff preset. The shared USER role's
// appointment grants are intentionally not enough to create clinical visits
// or capture consent forms; those actions require these exact grants.
const PROFESSIONAL_PERMISSIONS = [
  'patients.read', 'patients.update',
  'wellness_treatment_plans.read',
  'appointments.read', 'appointments.write', 'appointments.update',
  'calendar.read',
  'visits.read', 'visits.write', 'visits.update',
  'consents.read', 'consents.write',
  'services.read',
];

const NURSE_PERMISSIONS = [
  'patients.read', 'patients.update',
  'wellness_treatment_plans.read',
  'appointments.read', 'appointments.update',
  // Post-split (v3.8.x): nurse keeps waitlist visibility (queue is a
  // viewing surface — promote / disposition is gated separately on
  // `waitlist.write` which nurse doesn't get). No `my_appointments` or
  // `book_appointment` — nurses don't own slots or book on behalf of
  // patients.
  'waitlist.read',
  // Nurse views the Calendar day-grid for context but doesn't book or
  // reschedule (that's Doctor / Receptionist work). Read-only on calendar.
  'calendar.read',
  'visits.read', 'visits.write', 'visits.update',
  // Nurse manages BOTH catalog (recording new products as they arrive)
  // AND ledger (logging receipts + adjustments on consumption). They're
  // the day-to-day stockroom operator. Manage-tier (category taxonomy,
  // vendor master, auto-consumption rules) stays with admin.
  'products.read', 'products.write', 'products.update',
  'inventory.read', 'inventory.write', 'inventory.update',
  'services.read',
  // Spec §2 NURSE row — nurse witnesses and helps obtain consent
  // signatures during procedures, and needs prescription read so they
  // can prep medication ordered by the doctor.
  'consents.read', 'consents.write',
  'prescriptions.read',
  // Nurse sees the renewal queue (they prep medication) but does not
  // disposition it — that decision is doctor / manager tier.
  'prescription_requests.read',
  // Staff self-service.
  'attendance.read', 'attendance.write',
  'leave.read', 'leave.write',
  // Call History — OWN calls only. `read_all` is a deliberate grant that
  // stays with ADMIN / MANAGER, because a recording is a real patient
  // discussing real treatment.
  'call_history.read',
];

const RECEPTIONIST_PERMISSIONS = [
  'patients.read', 'patients.write',
  'appointments.read', 'appointments.write', 'appointments.update', 'appointments.delete', 'appointments.assign',
  'appointments.ai_call', 'appointments.manual_call',
  // Post-split (v3.8.x): receptionist runs the booking workflow end-to-
  // end. `book_appointment.write` for the booking form, `waitlist.*` for
  // queue management (promote / disposition), `my_appointments.read` for
  // their own follow-ups when listed as the assigned point-of-contact.
  'book_appointment.write',
  'waitlist.read', 'waitlist.write',
  'my_appointments.read',
  // Receptionist is THE primary calendar user — books slots, reschedules,
  // cancels via drag-to-reschedule and right-click-cancel.
  'calendar.read', 'calendar.write',
  'services.read',
  // Receptionist views the product catalog to look up items for POS
  // sales but doesn't edit it; no stock-ledger access.
  'products.read',
  // `billing` decomposed in v3.8.x. Receptionist needs read+write on
  // invoices (they raise + collect them at the front desk). Gift cards
  // + patient wallets stay read-only by default — the front-desk POS
  // flow handles top-ups through the dedicated POS surface, not direct
  // ledger writes.
  'invoices.read', 'invoices.write',
  'gift_cards.read',
  'patient_wallets.read',
  // Spec §2 RECEPTIONIST row — payments visibility for "pending payments
  // at POS" widget + reconciliation. Payments catalog only has read +
  // export (no .write), so .read is the full grant available.
  'payments.read',
  'pos.read', 'pos.write', 'pos.manage',
  // Front desk fields renewal requests and rings the patient back; the
  // accept / reject decision stays with `prescription_requests.update`,
  // which receptionist does NOT get.
  'prescription_requests.read',
  'contacts.read', 'contacts.write',
  'leads.read', 'leads.write',
  'communications.read', 'communications.write',
  'email.read', 'email.write',
  'sms.read', 'sms.write',
  'whatsapp.read', 'whatsapp.write',
  // Staff self-service.
  'attendance.read', 'attendance.write',
  'leave.read', 'leave.write',
  // Call History — OWN calls only. `read_all` is a deliberate grant that
  // stays with ADMIN / MANAGER, because a recording is a real patient
  // discussing real treatment.
  'call_history.read',
];

const TELECALLER_PERMISSIONS = [
  'wellness_telecaller.read', 'wellness_telecaller.update',
  'visits.read',
  'patients.read', 'wellness_patients.read',
  'patients.export_masked',
  'leads.read', 'leads.write', 'leads.update',
  'contacts.read', 'contacts.write',
  'appointments.read', 'appointments.write', 'appointments.assign',
  'appointments.ai_call', 'appointments.manual_call',
  // Post-split (v3.8.x): telecaller books from outbound calls and works
  // the waitlist queue. `book_appointment.write` for the booking form,
  // `waitlist.*` for queue dispositioning (their primary surface).
  // `my_appointments.read` preserves the pre-split practical access —
  // telecallers occasionally show up as the assigned contact and want
  // to see those follow-ups.
  'book_appointment.write',
  'waitlist.read', 'waitlist.write',
  'my_appointments.read',
  // Telecaller books appointments from outbound calls — they need
  // calendar read+write to pick a slot during the call.
  'calendar.read', 'calendar.write',
  'communications.read', 'communications.write',
  'sms.read', 'sms.write',
  'whatsapp.read', 'whatsapp.write',
  'email.read', 'email.write',
  'reports.read',
  // Spec §2 TELECALLER row — tasks read/write so the telecaller can log
  // and pick up follow-up tasks tied to each lead they're working.
  'tasks.read', 'tasks.write',
  // Staff self-service.
  'attendance.read', 'attendance.write',
  'leave.read', 'leave.write',
  // Call History — OWN calls only. `read_all` is a deliberate grant that
  // stays with ADMIN / MANAGER, because a recording is a real patient
  // discussing real treatment.
  'call_history.read',
];

async function ensureRole(stats, { tenantId, key, name, description, isSystem, userType, landingPath }) {
  const existing = await prisma.role.findFirst({ where: { tenantId, key } });
  if (existing) {
    stats.rolesExisting++;
    // PRINCIPLE: never touch existing rows. An operator who has cleared
    // landingPath (or edited it via the Roles & Permissions UI) should
    // keep their choice across boots. A null landingPath is now safe
    // anyway — Login.jsx's smart-fallback resolves it via /api/pages/me
    // → first accessible page → /home. No backfill needed.
    return { role: existing, wasCreated: false };
  }
  try {
    const created = await prisma.role.create({
      data: { tenantId, key, name, description, isSystem, isCustom: false, isActive: true, userType, landingPath: landingPath || null },
    });
    stats.rolesCreated++;
    return { role: created, wasCreated: true };
  } catch (err) {
    if (err && err.code === 'P2002') {
      const raced = await prisma.role.findFirst({ where: { tenantId, key } });
      if (raced) {
        stats.rolesExisting++;
        return { role: raced, wasCreated: false };
      }
    }
    throw err;
  }
}

async function ensureRolePermission(stats, roleId, module, action) {
  const existing = await prisma.rolePermission.findFirst({
    where: { roleId, module, action },
  });
  if (existing) {
    stats.permsExisting++;
    return;
  }
  try {
    await prisma.rolePermission.create({ data: { roleId, module, action } });
    stats.permsCreated++;
  } catch (err) {
    if (err && err.code === 'P2002') {
      stats.permsExisting++;
      return;
    }
    throw err;
  }
}

async function ensureUserRole(stats, userId, roleId) {
  // Backfill semantics only: if the user has ANY UserRole row already,
  // leave it alone — admins may have re-assigned them to a custom role
  // via the Roles & Permissions UI, and silently overwriting that would
  // destroy their work. Single-role-per-user enforcement happens at the
  // assign endpoint (routes/roles.js delete-then-create), not here.
  const existingCount = await prisma.userRole.count({ where: { userId } });
  if (existingCount > 0) {
    stats.assignmentsExisting++;
    return;
  }
  try {
    await prisma.userRole.create({ data: { userId, roleId } });
    stats.assignmentsCreated++;
  } catch (err) {
    if (err && err.code === 'P2002') {
      stats.assignmentsExisting++;
      return;
    }
    throw err;
  }
}

/**
 * Grants every permission in a vertical-filtered catalog snapshot to the
 * given role. Used at first-creation of the ADMIN role only — subsequent
 * boots leave the existing grants alone so tenant admins can pare ADMIN
 * back via the Roles & Permissions UI and our re-runs won't undo the
 * customization.
 *
 * Vertical-aware (2026-06-15): previously iterated the UNION
 * PERMISSION_CATALOG which seeded wellness modules onto travel tenants
 * (patients, appointments, prescriptions, etc.) and travel modules onto
 * wellness tenants (itineraries, suppliers, etc.). Now scoped to the
 * tenant's vertical so a travel ADMIN gets COMMON + TRAVEL perms only
 * and a wellness ADMIN gets COMMON + WELLNESS perms only.
 *
 * NEW permissions added to the catalog AFTER this snapshot are NOT
 * auto-granted. New permissions must be explicitly assigned via the
 * Roles & Permissions UI — per the "Admin is not magic" contract,
 * Admin is a regular role whose grants are the rows in RolePermission.
 *
 * @param {object} stats — accumulator passed by caller
 * @param {number} roleId
 * @param {'wellness'|'travel'|'generic'|null|undefined} vertical
 */
async function grantAllPermissions(stats, roleId, vertical) {
  const catalog = getCatalogForVertical(vertical);
  for (const [module, actions] of Object.entries(catalog)) {
    for (const action of actions) {
      await ensureRolePermission(stats, roleId, module, action);
    }
  }
}

async function grantPermissionList(stats, roleId, perms) {
  for (const perm of perms) {
    const [module, action] = perm.split('.');
    if (!module || !action) continue;
    await ensureRolePermission(stats, roleId, module, action);
  }
}

// Plan from the already-loaded grants, keeping legacy grants immutable so
// newly mapped grants cannot cascade into additional permissions.
function sidebarGrantBatch(stats) {
  const pending = new Map();
  return {
    add(roleId, existing, module, action) {
      const permission = `${module}.${action}`;
      if (!existing.has(permission)) {
        pending.set(`${roleId}:${permission}`, { roleId, module, action });
      }
    },
    async flush() {
      const data = [...pending.values()];
      for (let index = 0; index < data.length; index += 500) {
        const { count } = await prisma.rolePermission.createMany({
          data: data.slice(index, index + 500),
          skipDuplicates: true,
        });
        stats.permsCreated += count;
      }
    },
  };
}

/**
 * Split legacy shared Generic grants into their page-specific equivalents.
 * A persistent marker makes this a true one-time compatibility migration:
 * later admin revocations are never silently re-granted on server restart.
 */
async function migrateGenericSidebarPermissions(stats, tenantId) {
  const marker = await prisma.tenantSetting.findUnique({
    where: {
      tenantId_key: {
        tenantId,
        key: GENERIC_SIDEBAR_PERMISSION_MIGRATION_KEY,
      },
    },
    select: { id: true },
  });
  if (marker) return;

  const catalog = getCatalogForVertical('generic');
  const grants = sidebarGrantBatch(stats);
  const roles = await prisma.role.findMany({
    where: { tenantId },
    include: { permissions: true },
  });

  for (const role of roles) {
    const existing = new Set(
      (role.permissions || []).map((permission) => `${permission.module}.${permission.action}`),
    );

    for (const [path, targetModule] of GENERIC_SIDEBAR_PERMISSION_SPECS) {
      const target = GENERIC_SIDEBAR_PERMISSION_BY_PATH[path];
      const legacy = GENERIC_SIDEBAR_LEGACY_PERMISSION_BY_PATH[path];
      if (!target || !catalog[targetModule]) continue;

      // Home and personal Notification Settings were intentionally ungated
      // before this split, so every existing role keeps its previous access.
      if (!legacy) {
        grants.add(role.id, existing, target.module, target.action);
        continue;
      }

      if (existing.has(`${legacy.module}.${legacy.action}`)) {
        grants.add(role.id, existing, target.module, target.action);
      }

      // Preserve mutation/export scope where the old and new cards expose the
      // same action name, without inventing broader access.
      for (const action of catalog[target.module]) {
        if (existing.has(`${legacy.module}.${action}`)) {
          grants.add(role.id, existing, target.module, action);
        }
      }
    }
  }

  await grants.flush();
  await prisma.tenantSetting.upsert({
    where: {
      tenantId_key: {
        tenantId,
        key: GENERIC_SIDEBAR_PERMISSION_MIGRATION_KEY,
      },
    },
    update: { value: '1', category: 'migration' },
    create: {
      tenantId,
      key: GENERIC_SIDEBAR_PERMISSION_MIGRATION_KEY,
      value: '1',
      category: 'migration',
    },
  });
}

/**
 * Give every existing Generic CRM role the complete dashboard layout once.
 * The tenant marker is essential: after this compatibility backfill, an
 * administrator can remove or disable widgets without a later restart adding
 * them back. New custom roles receive the same defaults in routes/roles.js.
 */
async function migrateGenericWidgetDefaults(stats, tenantId) {
  const marker = await prisma.tenantSetting.findUnique({
    where: {
      tenantId_key: {
        tenantId,
        key: GENERIC_WIDGET_DEFAULTS_MIGRATION_KEY,
      },
    },
    select: { id: true },
  });
  if (marker) return;

  const catalog = getWidgetCatalogForVertical('generic');
  const roles = await prisma.role.findMany({
    where: { tenantId },
    include: { widgets: true },
  });

  for (const role of roles) {
    const existing = new Set(
      (role.widgets || []).map((widget) => widget.widgetKey),
    );
    for (let index = 0; index < catalog.length; index++) {
      const widget = catalog[index];
      if (existing.has(widget.key)) continue;
      await prisma.roleWidget.create({
        data: {
          roleId: role.id,
          widgetKey: widget.key,
          position: (index + 1) * 10,
          isEnabled: true,
        },
      });
      stats.widgetsCreated = (stats.widgetsCreated || 0) + 1;
    }
  }

  await prisma.tenantSetting.upsert({
    where: {
      tenantId_key: {
        tenantId,
        key: GENERIC_WIDGET_DEFAULTS_MIGRATION_KEY,
      },
    },
    update: { value: '1', category: 'migration' },
    create: {
      tenantId,
      key: GENERIC_WIDGET_DEFAULTS_MIGRATION_KEY,
      value: '1',
      category: 'migration',
    },
  });
}

/**
 * Add the three dashboard KPIs that were previously omitted from the Generic
 * CRM widget picker to the Admin role once. Other roles and later Admin
 * layout edits remain untouched.
 */
async function migrateGenericAdminDefaultWidgets(stats, tenantId) {
  const marker = await prisma.tenantSetting.findUnique({
    where: {
      tenantId_key: {
        tenantId,
        key: GENERIC_ADMIN_DEFAULT_WIDGETS_MIGRATION_KEY,
      },
    },
    select: { id: true },
  });
  if (marker) return;

  const catalogKeys = new Set(
    getWidgetCatalogForVertical('generic').map((widget) => widget.key),
  );
  const adminRoles = await prisma.role.findMany({
    where: { tenantId, key: 'ADMIN' },
    include: { widgets: true },
  });

  for (const role of adminRoles) {
    const existing = new Set((role.widgets || []).map((widget) => widget.widgetKey));
    let position = Math.max(0, ...(role.widgets || []).map((widget) => Number(widget.position) || 0));
    for (const widgetKey of GENERIC_ADMIN_DEFAULT_ONLY_WIDGET_KEYS) {
      if (!catalogKeys.has(widgetKey) || existing.has(widgetKey)) continue;
      position += 10;
      await prisma.roleWidget.create({
        data: { roleId: role.id, widgetKey, position, isEnabled: true },
      });
      stats.widgetsCreated = (stats.widgetsCreated || 0) + 1;
    }
  }

  await prisma.tenantSetting.upsert({
    where: {
      tenantId_key: {
        tenantId,
        key: GENERIC_ADMIN_DEFAULT_WIDGETS_MIGRATION_KEY,
      },
    },
    update: { value: '1', category: 'migration' },
    create: {
      tenantId,
      key: GENERIC_ADMIN_DEFAULT_WIDGETS_MIGRATION_KEY,
      value: '1',
      category: 'migration',
    },
  });
}

/**
 * One-time Generic CRM baseline for existing roles. Dashboard access and the
 * personal Notification Settings surface are available by default; later
 * administrator changes remain authoritative because the marker prevents
 * re-granting on subsequent boots.
 */
async function migrateGenericRoleBaselines(stats, tenantId) {
  const marker = await prisma.tenantSetting.findUnique({
    where: {
      tenantId_key: {
        tenantId,
        key: GENERIC_ROLE_BASELINES_MIGRATION_KEY,
      },
    },
    select: { id: true },
  });
  if (marker) return;

  const grants = sidebarGrantBatch(stats);
  const roles = await prisma.role.findMany({
    where: { tenantId },
    include: { permissions: true },
  });
  for (const role of roles) {
    const existing = new Set(
      (role.permissions || []).map((permission) => `${permission.module}.${permission.action}`),
    );
    for (const permission of GENERIC_ROLE_BASELINE_PERMISSIONS) {
      const [module, action] = permission.split('.');
      grants.add(role.id, existing, module, action);
    }
  }
  await grants.flush();

  await prisma.tenantSetting.upsert({
    where: {
      tenantId_key: {
        tenantId,
        key: GENERIC_ROLE_BASELINES_MIGRATION_KEY,
      },
    },
    update: { value: '1', category: 'migration' },
    create: {
      tenantId,
      key: GENERIC_ROLE_BASELINES_MIGRATION_KEY,
      value: '1',
      category: 'migration',
    },
  });
}

/**
 * Every role in every CRM vertical can manage its own notification settings.
 * ADMIN additionally receives every permission exposed by the Settings
 * container for that vertical (tenant settings, all section switches, and the
 * personal notifications inbox). This is a one-time default, not a boot-time
 * override of later administrator choices.
 */
async function migrateNotificationSettingsDefaults(stats, tenantId, vertical) {
  const marker = await prisma.tenantSetting.findUnique({
    where: {
      tenantId_key: {
        tenantId,
        key: NOTIFICATION_SETTINGS_DEFAULTS_MIGRATION_KEY,
      },
    },
    select: { id: true },
  });
  if (marker) return;

  const catalog = getCatalogForVertical(vertical);
  const grants = sidebarGrantBatch(stats);
  const roles = await prisma.role.findMany({
    where: { tenantId },
    include: { permissions: true },
  });
  for (const role of roles) {
    const existing = new Set(
      (role.permissions || []).map((permission) => `${permission.module}.${permission.action}`),
    );
    const defaults = [...NOTIFICATION_SETTINGS_BASELINE_PERMISSIONS];
    if (role.key === 'ADMIN') {
      for (const module of ['settings', 'settings_sections', 'notification_settings', 'notifications']) {
        for (const action of catalog[module] || []) defaults.push(`${module}.${action}`);
      }
    }
    for (const permission of defaults) {
      const [module, action] = permission.split('.');
      if (!catalog[module]?.includes(action)) continue;
      grants.add(role.id, existing, module, action);
    }
  }
  await grants.flush();

  await prisma.tenantSetting.upsert({
    where: {
      tenantId_key: {
        tenantId,
        key: NOTIFICATION_SETTINGS_DEFAULTS_MIGRATION_KEY,
      },
    },
    update: { value: '1', category: 'migration' },
    create: {
      tenantId,
      key: NOTIFICATION_SETTINGS_DEFAULTS_MIGRATION_KEY,
      value: '1',
      category: 'migration',
    },
  });
}

async function migrateTravelSidebarPermissions(stats, tenantId) {
  const marker = await prisma.tenantSetting.findUnique({
    where: {
      tenantId_key: {
        tenantId,
        key: TRAVEL_SIDEBAR_PERMISSION_MIGRATION_KEY,
      },
    },
    select: { id: true },
  });
  if (marker) return;

  const catalog = getCatalogForVertical('travel');
  const grants = sidebarGrantBatch(stats);
  const roles = await prisma.role.findMany({
    where: { tenantId },
    include: { permissions: true },
  });

  for (const role of roles) {
    const existing = new Set(
      (role.permissions || []).map((permission) => `${permission.module}.${permission.action}`),
    );
    for (const [path, targetModule] of TRAVEL_SIDEBAR_PERMISSION_SPECS) {
      const target = TRAVEL_SIDEBAR_PERMISSION_BY_PATH[path];
      const legacy = TRAVEL_SIDEBAR_LEGACY_PERMISSION_BY_PATH[path];
      if (!target || !legacy || !catalog[targetModule]) continue;

      if (existing.has(`${legacy.module}.${legacy.action}`)) {
        grants.add(role.id, existing, target.module, target.action);
      }
      for (const action of catalog[target.module]) {
        if (existing.has(`${legacy.module}.${action}`)) {
          grants.add(role.id, existing, target.module, action);
        }
      }
    }
  }

  await grants.flush();
  await prisma.tenantSetting.upsert({
    where: {
      tenantId_key: {
        tenantId,
        key: TRAVEL_SIDEBAR_PERMISSION_MIGRATION_KEY,
      },
    },
    update: { value: '1', category: 'migration' },
    create: {
      tenantId,
      key: TRAVEL_SIDEBAR_PERMISSION_MIGRATION_KEY,
      value: '1',
      category: 'migration',
    },
  });
}

/**
 * Keep existing Travel marketing roles able to use the reusable Links page.
 * The general Travel sidebar migration may already have run before Links was
 * introduced, so this uses its own one-time marker. Existing marketing.read
 * grants are the compatibility source for public_links.read.
 */
async function migrateTravelPublicLinksPermission(stats, tenantId) {
  const marker = await prisma.tenantSetting.findUnique({
    where: {
      tenantId_key: {
        tenantId,
        key: TRAVEL_PUBLIC_LINKS_PERMISSION_MIGRATION_KEY,
      },
    },
    select: { id: true },
  });
  if (marker) return;

  const grants = sidebarGrantBatch(stats);
  const roles = await prisma.role.findMany({
    where: { tenantId },
    include: { permissions: true },
  });

  for (const role of roles) {
    if (role.key === 'CUSTOMER' || role.userType === 'CUSTOMER') continue;
    const existing = new Set(
      (role.permissions || []).map((permission) => `${permission.module}.${permission.action}`),
    );
    if (existing.has('marketing.read')) {
      grants.add(role.id, existing, 'public_links', 'read');
    }
  }

  await grants.flush();
  await prisma.tenantSetting.upsert({
    where: {
      tenantId_key: {
        tenantId,
        key: TRAVEL_PUBLIC_LINKS_PERMISSION_MIGRATION_KEY,
      },
    },
    update: { value: '1', category: 'migration' },
    create: {
      tenantId,
      key: TRAVEL_PUBLIC_LINKS_PERMISSION_MIGRATION_KEY,
      value: '1',
      category: 'migration',
    },
  });
}

async function migrateWellnessSidebarPermissions(stats, tenantId) {
  const marker = await prisma.tenantSetting.findUnique({
    where: {
      tenantId_key: {
        tenantId,
        key: WELLNESS_SIDEBAR_PERMISSION_MIGRATION_KEY,
      },
    },
    select: { id: true },
  });
  if (marker) return;

  const catalog = getCatalogForVertical('wellness');
  const grants = sidebarGrantBatch(stats);
  const roles = await prisma.role.findMany({
    where: { tenantId },
    include: { permissions: true },
  });

  for (const role of roles) {
    const existing = new Set(
      (role.permissions || []).map((permission) => `${permission.module}.${permission.action}`),
    );
    for (const [path, targetModule] of WELLNESS_SIDEBAR_PERMISSION_SPECS) {
      const target = WELLNESS_SIDEBAR_PERMISSION_BY_PATH[path];
      const legacy = WELLNESS_SIDEBAR_LEGACY_PERMISSION_BY_PATH[path];
      if (!target || !catalog[targetModule]) continue;

      // Generic reports.read is broader than Wellness P&L, owner dashboard,
      // and per-location financial data. Those pages require dedicated grants;
      // the default Admin/Manager grants are provisioned separately.
      if (WELLNESS_SENSITIVE_REPORT_MODULES.has(target.module)) continue;

      // `leads.read` is intentionally broader than the Telecaller queue.
      // That page now has its own explicit permission and built-in role
      // presets receive it directly below.
      if (target.module === 'wellness_telecaller') continue;

      // My Packages is specifically a patient/customer surface, not a new
      // default for every staff role. Its one-time customer grant is handled
      // by migrateWellnessMyPackagesCustomerPermission below.
      if (targetModule === 'wellness_my_packages') continue;

      // These pages were previously available without a permission grant.
      if (!legacy) {
        // These sensitive pages now use their own curated default grants.
        // Do not turn a missing legacy capability into access for every role.
        if (targetModule === 'wellness_drugs' || targetModule === 'wellness_whatsapp_automations') {
          continue;
        }
        grants.add(role.id, existing, target.module, target.action);
        continue;
      }
      if (existing.has(`${legacy.module}.${legacy.action}`)) {
        grants.add(role.id, existing, target.module, target.action);
      }
      // Drug catalogue management is deliberately separate from prescribing.
      // Preserve the old read access on the new Drugs page, but do not turn
      // `prescriptions.write` into `wellness_drugs.write`: doctors use the
      // narrower /drugs/quick-add endpoint for that workflow.
      const migratedActions = targetModule === 'wellness_drugs'
        ? [target.action]
        : catalog[target.module];
      for (const action of migratedActions) {
        if (existing.has(`${legacy.module}.${action}`)) {
          grants.add(role.id, existing, target.module, action);
        }
      }
    }
  }

  await grants.flush();
  await prisma.tenantSetting.upsert({
    where: {
      tenantId_key: {
        tenantId,
        key: WELLNESS_SIDEBAR_PERMISSION_MIGRATION_KEY,
      },
    },
    update: { value: '1', category: 'migration' },
    create: {
      tenantId,
      key: WELLNESS_SIDEBAR_PERMISSION_MIGRATION_KEY,
      value: '1',
      category: 'migration',
    },
  });
}

async function migrateWellnessTelecallerUserRolePermission(tenantId) {
  const marker = await prisma.tenantSetting.findUnique({
    where: {
      tenantId_key: {
        tenantId,
        key: WELLNESS_TELECALLER_PERMISSION_MIGRATION_KEY,
      },
    },
    select: { id: true },
  });
  if (marker) return;

  // The previous sidebar migration copied the shared USER role's broad
  // `leads.read` grant onto the Telecaller queue card. Remove only that
  // default-role grant; custom roles' exact grants remain operator-managed.
  const userRole = await prisma.role.findFirst({
    where: { tenantId, key: 'USER' },
    select: { id: true },
  });
  if (userRole) {
    await prisma.rolePermission.deleteMany({
      where: { roleId: userRole.id, module: 'wellness_telecaller' },
    });
  }

  await prisma.tenantSetting.upsert({
    where: {
      tenantId_key: {
        tenantId,
        key: WELLNESS_TELECALLER_PERMISSION_MIGRATION_KEY,
      },
    },
    update: { value: '1', category: 'migration' },
    create: {
      tenantId,
      key: WELLNESS_TELECALLER_PERMISSION_MIGRATION_KEY,
      value: '1',
      category: 'migration',
    },
  });
}

async function migrateWellnessRoutePermissions(stats, tenantId) {
  const marker = await prisma.tenantSetting.findUnique({
    where: {
      tenantId_key: {
        tenantId,
        key: WELLNESS_ROUTE_PERMISSION_MIGRATION_KEY,
      },
    },
    select: { id: true },
  });
  if (marker) return;

  const catalog = getCatalogForVertical('wellness');
  const grants = sidebarGrantBatch(stats);
  const roles = await prisma.role.findMany({
    where: { tenantId },
    include: { permissions: true },
  });
  const settingsRoutePermissions = [
    ['wellness_holidays', 'write'],
    ['wellness_holidays', 'delete'],
    ['wellness_working_hours', 'update'],
  ];

  for (const role of roles) {
    const existing = new Set(
      (role.permissions || []).map((permission) => `${permission.module}.${permission.action}`),
    );
    if (!existing.has('settings.manage')) continue;
    for (const [module, action] of settingsRoutePermissions) {
      if (catalog[module]?.includes(action)) {
        grants.add(role.id, existing, module, action);
      }
    }
  }

  await grants.flush();
  await prisma.tenantSetting.upsert({
    where: {
      tenantId_key: {
        tenantId,
        key: WELLNESS_ROUTE_PERMISSION_MIGRATION_KEY,
      },
    },
    update: { value: '1', category: 'migration' },
    create: {
      tenantId,
      key: WELLNESS_ROUTE_PERMISSION_MIGRATION_KEY,
      value: '1',
      category: 'migration',
    },
  });
}

/**
 * Give existing roles that manage tenant settings the dedicated permission
 * for changing patient WhatsApp automation settings. The shared Wellness
 * `whatsapp` card remains read-only; write access is scoped to this feature.
 */
async function migrateWellnessWhatsAppAutomationPermission(stats, tenantId) {
  const marker = await prisma.tenantSetting.findUnique({
    where: {
      tenantId_key: {
        tenantId,
        key: WELLNESS_WHATSAPP_AUTOMATION_PERMISSION_MIGRATION_KEY,
      },
    },
    select: { id: true },
  });
  if (marker) return;

  const catalog = getCatalogForVertical('wellness');
  const grants = sidebarGrantBatch(stats);
  const roles = await prisma.role.findMany({
    where: { tenantId },
    include: { permissions: true },
  });

  for (const role of roles) {
    const existing = new Set(
      (role.permissions || []).map((permission) => `${permission.module}.${permission.action}`),
    );
    if (!existing.has('settings.manage')) continue;
    if (catalog.wellness_whatsapp_automations?.includes('write')) {
      grants.add(role.id, existing, 'wellness_whatsapp_automations', 'write');
    }
  }

  await grants.flush();
  await prisma.tenantSetting.upsert({
    where: {
      tenantId_key: {
        tenantId,
        key: WELLNESS_WHATSAPP_AUTOMATION_PERMISSION_MIGRATION_KEY,
      },
    },
    update: { value: '1', category: 'migration' },
    create: {
      tenantId,
      key: WELLNESS_WHATSAPP_AUTOMATION_PERMISSION_MIGRATION_KEY,
      value: '1',
      category: 'migration',
    },
  });
}

/**
 * Separate broad legacy grants from sensitive Wellness pages once. The
 * generic `reports.read` grant used to populate page permissions for every
 * role, and the Visits API accepted unrelated schedule-read grants. Remove
 * only those inherited page grants from the built-in non-finance presets;
 * custom roles retain any exact permissions configured by their tenant.
 * Also backfill the Manager's scoped operational grants on existing tenants.
 */
async function migrateWellnessFeaturePermissions(stats, tenantId) {
  const marker = await prisma.tenantSetting.findUnique({
    where: {
      tenantId_key: {
        tenantId,
        key: WELLNESS_FEATURE_PERMISSION_MIGRATION_KEY,
      },
    },
    select: { id: true },
  });
  if (marker) return;

  const defaultRoles = await prisma.role.findMany({
    where: { tenantId, key: { in: WELLNESS_NON_FINANCIAL_ROLE_KEYS } },
    include: { permissions: true },
  });
  const inheritedPermissions = defaultRoles
    .filter((role) => WELLNESS_NON_FINANCIAL_ROLE_KEYS.includes(String(role.key || '').toUpperCase()))
    .flatMap((role) => {
      const existing = new Set(
        (role.permissions || []).map((permission) => `${permission.module}.${permission.action}`),
      );
      return WELLNESS_SENSITIVE_REPORT_PERMISSION_SOURCES
        .filter(({ module, action, source }) =>
          existing.has(source) && existing.has(`${module}.${action}`),
        )
        .map(({ module, action }) => ({ roleId: role.id, module, action }));
    });
  if (inheritedPermissions.length > 0) {
    await prisma.rolePermission.deleteMany({
      where: { OR: inheritedPermissions },
    });
  }

  const managerRole = await prisma.role.findFirst({
    where: { tenantId, key: 'MANAGER' },
    include: { permissions: true },
  });
  if (managerRole) {
    const existing = new Set(
      (managerRole.permissions || []).map((permission) => `${permission.module}.${permission.action}`),
    );
    const grants = sidebarGrantBatch(stats);
    // Manager's former route-level access is now expressed as exact grants.
    grants.add(managerRole.id, existing, 'wellness_locations', 'manage');
    if (existing.has('appointments.read')) {
      grants.add(managerRole.id, existing, 'visits', 'read');
    }
    if (existing.has('appointments.read') || existing.has('visits.read')) {
      grants.add(managerRole.id, existing, 'visits', 'read_all');
    }
    if (existing.has('services.read')) {
      grants.add(managerRole.id, existing, 'services', 'write');
      grants.add(managerRole.id, existing, 'services', 'update');
    }
    if (existing.has('gift_cards.read')) {
      grants.add(managerRole.id, existing, 'gift_cards', 'update');
    }
    if (existing.has('reports.read')) {
      grants.add(managerRole.id, existing, 'wellness_owner_dashboard', 'read');
      grants.add(managerRole.id, existing, 'wellness_reports', 'read');
      grants.add(managerRole.id, existing, 'wellness_per_location', 'read');
    }
    if (existing.has('reports.export')) {
      grants.add(managerRole.id, existing, 'wellness_reports', 'export');
    }
    if (existing.has('whatsapp.read')) {
      grants.add(managerRole.id, existing, 'wellness_whatsapp_automations', 'read');
    }
    await grants.flush();
  }

  await prisma.tenantSetting.upsert({
    where: {
      tenantId_key: {
        tenantId,
        key: WELLNESS_FEATURE_PERMISSION_MIGRATION_KEY,
      },
    },
    update: { value: '1', category: 'migration' },
    create: {
      tenantId,
      key: WELLNESS_FEATURE_PERMISSION_MIGRATION_KEY,
      value: '1',
      category: 'migration',
    },
  });
}

/**
 * Add the documented default reads for the sensitive Wellness catalogue
 * pages. Existing role grants are left intact so administrator choices remain
 * authoritative; new roles no longer receive these permissions by fallback.
 */
async function migrateWellnessExplicitPageDefaults(stats, tenantId) {
  const marker = await prisma.tenantSetting.findUnique({
    where: {
      tenantId_key: {
        tenantId,
        key: WELLNESS_EXPLICIT_PAGE_DEFAULTS_MIGRATION_KEY,
      },
    },
    select: { id: true },
  });
  if (marker) return;

  const roles = await prisma.role.findMany({
    where: { tenantId, key: { in: WELLNESS_DEFAULT_ROLE_KEYS } },
    include: { permissions: true },
  });
  const grants = sidebarGrantBatch(stats);

  for (const role of roles) {
    const roleKey = String(role.key || '').toUpperCase();
    if (!WELLNESS_DEFAULT_ROLE_KEYS.includes(roleKey)) continue;
    const existing = new Set(
      (role.permissions || []).map((permission) => `${permission.module}.${permission.action}`),
    );

    if (WELLNESS_DRUGS_READ_ROLE_KEYS.has(roleKey)) {
      grants.add(role.id, existing, 'wellness_drugs', 'read');
    }

    if (WELLNESS_WHATSAPP_AUTOMATION_READ_ROLE_KEYS.has(roleKey)) {
      grants.add(role.id, existing, 'wellness_whatsapp_automations', 'read');
    }
    if (['ADMIN', 'MANAGER', 'DOCTOR', 'PROFESSIONAL', 'NURSE'].includes(roleKey)) {
      grants.add(role.id, existing, 'wellness_treatment_plans', 'read');
    }
  }

  await grants.flush();
  await prisma.tenantSetting.upsert({
    where: {
      tenantId_key: {
        tenantId,
        key: WELLNESS_EXPLICIT_PAGE_DEFAULTS_MIGRATION_KEY,
      },
    },
    update: { value: '1', category: 'migration' },
    create: {
      tenantId,
      key: WELLNESS_EXPLICIT_PAGE_DEFAULTS_MIGRATION_KEY,
      value: '1',
      category: 'migration',
    },
  });
}

/** Backfill the Telecaller preset's visit and masked patient read permissions. */
async function migrateWellnessTelecallerVisitsPermission(stats, tenantId) {
  const marker = await prisma.tenantSetting.findUnique({
    where: {
      tenantId_key: {
        tenantId,
        key: WELLNESS_TELECALLER_VISITS_PERMISSION_MIGRATION_KEY,
      },
    },
    select: { id: true },
  });
  if (marker) return;

  const telecallerRole = await prisma.role.findFirst({
    where: { tenantId, key: 'TELECALLER' },
    include: { permissions: true },
  });
  if (telecallerRole) {
    const existing = new Set(
      (telecallerRole.permissions || []).map((permission) => `${permission.module}.${permission.action}`),
    );
    const grants = sidebarGrantBatch(stats);
    grants.add(telecallerRole.id, existing, 'visits', 'read');
    grants.add(telecallerRole.id, existing, 'patients', 'read');
    grants.add(telecallerRole.id, existing, 'wellness_patients', 'read');
    grants.add(telecallerRole.id, existing, 'patients', 'export_masked');
    await grants.flush();
  }

  await prisma.tenantSetting.upsert({
    where: {
      tenantId_key: {
        tenantId,
        key: WELLNESS_TELECALLER_VISITS_PERMISSION_MIGRATION_KEY,
      },
    },
    update: { value: '1', category: 'migration' },
    create: {
      tenantId,
      key: WELLNESS_TELECALLER_VISITS_PERMISSION_MIGRATION_KEY,
      value: '1',
      category: 'migration',
    },
  });
}

/**
 * Give existing customer roles the new patient-scoped My Packages grant once.
 * The general Wellness sidebar migration may already have run on a tenant,
 * so this feature gets its own marker instead of relying on that older marker.
 */
async function migrateWellnessMyPackagesCustomerPermission(stats, tenantId) {
  const marker = await prisma.tenantSetting.findUnique({
    where: {
      tenantId_key: {
        tenantId,
        key: WELLNESS_MY_PACKAGES_CUSTOMER_PERMISSION_MIGRATION_KEY,
      },
    },
    select: { id: true },
  });
  if (marker) return;

  const grants = sidebarGrantBatch(stats);
  const roles = await prisma.role.findMany({
    where: { tenantId, OR: [{ key: 'CUSTOMER' }, { userType: 'CUSTOMER' }] },
    include: { permissions: true },
  });
  for (const role of roles) {
    if (role.key !== 'CUSTOMER' && role.userType !== 'CUSTOMER') continue;
    const existing = new Set(
      (role.permissions || []).map((permission) => `${permission.module}.${permission.action}`),
    );
    grants.add(role.id, existing, 'wellness_my_packages', 'read');
  }
  await grants.flush();

  await prisma.tenantSetting.upsert({
    where: {
      tenantId_key: {
        tenantId,
        key: WELLNESS_MY_PACKAGES_CUSTOMER_PERMISSION_MIGRATION_KEY,
      },
    },
    update: { value: '1', category: 'migration' },
    create: {
      tenantId,
      key: WELLNESS_MY_PACKAGES_CUSTOMER_PERMISSION_MIGRATION_KEY,
      value: '1',
      category: 'migration',
    },
  });
}

// Separate a cross-vertical preset (e.g. MANAGER_PERMISSIONS, which spans
// common + wellness + travel) into the slice valid for ONE vertical's catalog.
// COMMON_MODULES survive for every vertical; wellness-only modules survive only
// on wellness; travel-only modules only on travel. So a travel MANAGER gets
// common + travel perms (incl. visa/trips/dashboard reads), a wellness MANAGER
// common + wellness, a generic MANAGER common only — with no cross-vertical leak.
function filterPermsToVertical(perms, vertical) {
  const catalog = getCatalogForVertical(vertical);
  return perms.filter((perm) => {
    const [module, action] = perm.split('.');
    return module && action && Array.isArray(catalog[module]) && catalog[module].includes(action);
  });
}

async function ensureRbacOnBoot() {
  if (process.env.DISABLE_RBAC_BOOT_SYNC === '1') return null;

  const stats = {
    rolesCreated: 0,
    rolesExisting: 0,
    permsCreated: 0,
    permsExisting: 0,
    assignmentsCreated: 0,
    assignmentsExisting: 0,
    usersSkipped: 0,
  };

  const { role: ownerRole } = await ensureRole(stats, {
    tenantId: null,
    key: 'OWNER',
    name: 'Platform Owner',
    description: 'Unrestricted access across all organizations',
    isSystem: true,
    userType: 'OWNER',
    landingPath: '/dashboard',
  });

  // OWNER users get the platform OWNER role. The role itself carries no
  // RolePermission rows because requirePermission.js short-circuits on
  // req.user.isOwner before consulting the permission set.
  const owners = await prisma.user.findMany({ where: { userType: 'OWNER' } });
  for (const u of owners) {
    await ensureUserRole(stats, u.id, ownerRole.id);
  }

  const tenants = await prisma.tenant.findMany({
    select: { id: true },
    orderBy: { id: 'asc' },
  });

  // Per-tenant default landing paths. Only set for ADMIN + MANAGER because
  // those map cleanly to a single page (owner dashboard, travel home, or
  // generic dash). CUSTOMER + USER stay null so the App.jsx fallback can
  // keep using legacy wellnessRole-based routing — a wellness telecaller
  // is currently User.role='USER' + wellnessRole='telecaller' and routes
  // to /wellness/telecaller; pinning USER.landingPath would silently
  // break that. Once admins create per-function roles with their own
  // landingPath and reassign users, this fallback drops out naturally.
  //
  // Vertical resolution — single round-trip pull every tenant's vertical
  // so each provision call can pick the right catalog snapshot for ADMIN
  // and the right landing path bucket. Previously only flagged wellness
  // (boolean), generic + travel were lumped together at /dashboard.
  const tenantVerticals = new Map(
    (
      await prisma.tenant.findMany({
        select: { id: true, vertical: true },
      })
    ).map((t) => [t.id, t.vertical || 'generic']),
  );

  for (const t of tenants) {
    const vertical = tenantVerticals.get(t.id) || 'generic';
    await provisionTenantRbacInternal(stats, t.id, vertical);
  }

  return stats;
}

/**
 * Provision the canonical role set for a single tenant.
 *
 *   - ADMIN  (all permissions)
 *   - MANAGER, CUSTOMER, USER (preset permission lists)
 *   - if wellness: DOCTOR, PROFESSIONAL, NURSE, RECEPTIONIST, TELECALLER + widgets
 *
 * Idempotent — uses ensureRole / ensureRolePermission find-first-then-create
 * semantics. After this returns, every staff/customer user assigned to
 * the tenant gets a UserRole row matching their legacy User.role string
 * (so existing users immediately resolve to the right grant set).
 *
 * Exposed so the /api/auth/register + /api/auth/signup endpoints can
 * provision a new tenant's RBAC inline at signup time — without this,
 * the boot script's per-tenant loop only fires on server start, leaving
 * brand-new signup admins with ZERO permissions until the next reboot.
 * That was the canonical "I created an admin account and the sidebar is
 * almost empty" symptom — the user holds User.role='ADMIN' (so the
 * legacy isAdmin gate passes for hardcoded items) but the resolver
 * returns an empty Set (so /api/pages/me returns nothing and the
 * catalog-driven sidebar collapses).
 *
 * Returns the stats object (created counts) so callers can log.
 */
async function provisionTenantRbac(tenantId, opts = {}) {
  const stats = {
    rolesCreated: 0,
    rolesExisting: 0,
    permsCreated: 0,
    permsExisting: 0,
    assignmentsCreated: 0,
    assignmentsExisting: 0,
    usersSkipped: 0,
  };

  // Resolve vertical — caller may pass explicit `opts.vertical` (preferred)
  // or legacy `opts.isWellness` (boolean, kept for back-compat). If neither
  // is provided, look it up from Tenant.vertical. Default 'generic' when
  // tenant has no vertical column set.
  let vertical = opts.vertical;
  if (typeof vertical !== 'string') {
    if (typeof opts.isWellness === 'boolean') {
      vertical = opts.isWellness ? 'wellness' : 'generic';
    } else {
      const t = await prisma.tenant.findUnique({
        where: { id: tenantId },
        select: { vertical: true },
      });
      vertical = t?.vertical || 'generic';
    }
  }

  await provisionTenantRbacInternal(stats, tenantId, vertical);
  return stats;
}

/**
 * Inner provisioning routine — shared by the boot loop and the inline
 * signup path. Mutates the passed-in `stats` accumulator so the boot
 * script can report aggregate counts.
 */
async function provisionTenantRbacInternal(stats, tenantId, vertical) {
  {
    // Vertical-aware landing paths. Wellness tenants land admins on the
    // Owner Dashboard (/wellness); travel tenants on the travel dashboard
    // (/travel); generic tenants on /dashboard.
    const adminLanding =
      vertical === 'wellness' ? '/wellness'
        : vertical === 'travel' ? '/travel'
          : '/dashboard';
    const managerLanding = adminLanding;
    const isWellness = vertical === 'wellness';

    // Seed-on-creation only: permissions are granted to a system role
    // ONLY the FIRST time we provision it. On subsequent boots, we leave
    // the role's existing grants alone — operators can fine-tune them
    // through Roles & Permissions and our scheduled re-runs won't undo
    // their edits. This was a real bug: removing inventory.read from
    // ADMIN, restarting the backend, then refreshing the browser would
    // show inventory back because the boot script re-granted everything.
    // The seed (`prisma/seed.js`) handles the first-time provisioning
    // for the demo seed; this script handles tenants that pre-date the
    // RBAC migration by creating the role then backfilling perms once.
    const { role: adminRole, wasCreated: adminCreated } = await ensureRole(stats, {
      tenantId,
      key: 'ADMIN',
      name: 'Admin',
      description: 'Full access to all features within the organization',
      isSystem: true,
      userType: 'STAFF',
      landingPath: adminLanding,
    });
    if (adminCreated) {
      await grantAllPermissions(stats, adminRole.id, vertical);
    } else if (vertical === 'generic' || vertical === 'travel') {
      // Generic and travel ADMIN are full-access system roles. Keep existing
      // roles aligned with their vertical catalog so deployments that add
      // modules do not leave only the new permission-gated sidebar groups
      // empty after the next login. ensureRolePermission is additive and
      // idempotent, so already-current tenants incur no writes.
      await grantAllPermissions(stats, adminRole.id, vertical);
    }

    const { role: managerRole, wasCreated: managerCreated } = await ensureRole(stats, {
      tenantId,
      key: 'MANAGER',
      name: 'Manager',
      description: 'Manager role with broad staff access',
      isSystem: false,
      userType: 'STAFF',
      landingPath: managerLanding,
    });
    // MANAGER gets the vertical-appropriate slice of its preset only on first
    // creation. Subsequent boots leave the grant matrix alone so tenant admins'
    // revocations survive server restarts.
    if (managerCreated) {
      const managerPreset = vertical === 'generic'
        ? [...MANAGER_PERMISSIONS, ...GENERIC_MANAGER_PERMISSIONS]
        : MANAGER_PERMISSIONS;
      await grantPermissionList(stats, managerRole.id, filterPermsToVertical(managerPreset, vertical));
    }

    const { role: customerRole, wasCreated: customerCreated } = await ensureRole(stats, {
      tenantId,
      key: 'CUSTOMER',
      name: 'Customer',
      description: 'Customer access to booking and appointments only',
      isSystem: true,
      userType: 'CUSTOMER',
      landingPath: null, // fallback to vertical default (wellness: book-appointment, generic: dashboard)
    });
    // Same rationale as MANAGER — wellness CUSTOMER keeps its patient-
    // portal baseline (clinical perms grounded in real wellness pages);
    // travel + generic CUSTOMER are empty containers until the tenant
    // admin configures them. Avoids leaking wellness PHI perms onto
    // travel customers and prevents inventing travel bundles before
    // the customer-portal surfaces exist.
    if (customerCreated && isWellness) {
      await grantPermissionList(stats, customerRole.id, CUSTOMER_PERMISSIONS);
    }

    const { role: userRole, wasCreated: userCreated } = await ensureRole(stats, {
      tenantId,
      key: 'USER',
      name: 'User',
      description: 'Basic user role with limited CRM access',
      isSystem: false,
      userType: 'STAFF',
      landingPath: null, // fallback honours legacy wellnessRole-based routing
    });
    // Same: wellness USER baseline preserved; travel + generic USER are
    // empty containers — the tenant admin assigns perms.
    if (userCreated && isWellness) {
      await grantPermissionList(stats, userRole.id, USER_PERMISSIONS);
    }
    if (vertical === 'generic') {
      await grantPermissionList(stats, userRole.id, ['tasks.read', 'tasks.write']);
    }

    // Generic pickup/plot workflow role. Billing staff use a dedicated
    // /home workspace and the route itself verifies this role, so no broad
    // CRM permissions are granted here.
    if (vertical === 'generic') {
      await ensureRole(stats, {
        tenantId,
        key: 'BILLING',
        name: 'Billing Department',
        description: 'Handles interested plot customers from invoice preparation through payment completion',
        isSystem: false,
        userType: 'STAFF',
        landingPath: '/home',
      });
    }

    if (vertical === 'generic') {
      await migrateGenericSidebarPermissions(stats, tenantId);
      await migrateGenericRoleBaselines(stats, tenantId);
      await migrateGenericWidgetDefaults(stats, tenantId);
      await migrateGenericAdminDefaultWidgets(stats, tenantId);
    }
    if (vertical === 'travel') {
      await migrateTravelSidebarPermissions(stats, tenantId);
      await migrateTravelPublicLinksPermission(stats, tenantId);
    }

    // Wellness-vertical custom roles. Auto-provisioned only for wellness
    // tenants so a generic CRM tenant doesn't end up with empty Doctor /
    // Nurse roles cluttering its Roles & Permissions matrix. Admins can
    // still create them manually via the UI.
    if (isWellness) {
      const { role: doctorRole, wasCreated: doctorCreated } = await ensureRole(stats, {
        tenantId,
        key: 'DOCTOR',
        name: 'Doctor',
        description: 'Clinical practitioner — patients, prescriptions, consents, visits',
        isSystem: false,
        userType: 'STAFF',
        landingPath: '/home',
      });
      if (doctorCreated) await grantPermissionList(stats, doctorRole.id, DOCTOR_PERMISSIONS);

      const { role: professionalRole, wasCreated: professionalCreated } = await ensureRole(stats, {
        tenantId,
        key: 'PROFESSIONAL',
        name: 'Professional',
        description: 'Wellness practitioner — visits, appointments, and consent capture',
        isSystem: false,
        userType: 'STAFF',
        landingPath: '/home',
      });
      if (professionalCreated) {
        await grantPermissionList(stats, professionalRole.id, PROFESSIONAL_PERMISSIONS);
      }

      const { role: nurseRole, wasCreated: nurseCreated } = await ensureRole(stats, {
        tenantId,
        key: 'NURSE',
        name: 'Nurse',
        description: 'Clinical assistant — patient prep, procedures, inventory',
        isSystem: false,
        userType: 'STAFF',
        landingPath: '/home',
      });
      if (nurseCreated) await grantPermissionList(stats, nurseRole.id, NURSE_PERMISSIONS);

      const { role: receptionistRole, wasCreated: receptionistCreated } = await ensureRole(stats, {
        tenantId,
        key: 'RECEPTIONIST',
        name: 'Receptionist',
        description: 'Front desk — calendar, walk-ins, POS, birthdays',
        isSystem: false,
        userType: 'STAFF',
        landingPath: '/home',
      });
      if (receptionistCreated) await grantPermissionList(stats, receptionistRole.id, RECEPTIONIST_PERMISSIONS);

      const { role: telecallerRole, wasCreated: telecallerCreated } = await ensureRole(stats, {
        tenantId,
        key: 'TELECALLER',
        name: 'Telecaller',
        description: 'Outbound calls + lead conversion',
        isSystem: false,
        userType: 'STAFF',
        landingPath: '/home',
      });
      if (telecallerCreated) await grantPermissionList(stats, telecallerRole.id, TELECALLER_PERMISSIONS);

      // Seed default home widget layout for each clinical role only if it
      // has none. Admins can re-arrange via the Widgets modal — we won't
      // overwrite an existing layout. Picks widgets whose
      // catalogue.defaultRoleKeys list contains this role's key.
      //
      // Wrapped in try/catch because the RoleWidget table is new — if a
      // tenant deploy lands this code BEFORE `prisma db push` runs, the
      // table won't exist and the create() throws. We don't want server
      // boot to fail over a deferred feature; log once and continue. The
      // next boot after the migration applies will pick up the seeding.
      try {
        const { WIDGET_CATALOG } = require('../lib/widgetCatalog');
        // Same wasCreated discipline as role permissions: seed default
        // widgets ONLY on first creation of the role. If an operator has
        // ever curated the home layout (including deleting every widget),
        // their choice sticks across boots — we don't re-seed.
        const seedDefaultWidgets = async (role, wasCreated) => {
          if (!wasCreated) return;
          const defaults = WIDGET_CATALOG.filter((w) =>
            w.defaultRoleKeys.includes(role.key),
          );
          for (let i = 0; i < defaults.length; i++) {
            await prisma.roleWidget.create({
              data: {
                roleId: role.id,
                widgetKey: defaults[i].key,
                position: (i + 1) * 10,
                isEnabled: true,
              },
            });
          }
          if (defaults.length > 0) {
            stats.widgetsCreated = (stats.widgetsCreated || 0) + defaults.length;
          }
        };
        await seedDefaultWidgets(doctorRole, doctorCreated);
        await seedDefaultWidgets(professionalRole, professionalCreated);
        await seedDefaultWidgets(nurseRole, nurseCreated);
        await seedDefaultWidgets(receptionistRole, receptionistCreated);
        await seedDefaultWidgets(telecallerRole, telecallerCreated);
        await seedDefaultWidgets(adminRole, adminCreated);
        await seedDefaultWidgets(managerRole, managerCreated);
        await seedDefaultWidgets(customerRole, customerCreated);
      } catch (err) {
        console.warn(
          '[ensureRbacOnBoot] widget seeding skipped — RoleWidget table missing? ' +
            'Run `npx prisma db push` to apply the new schema. ' +
            (err && err.message ? `Cause: ${err.message}` : ''),
        );
        stats.widgetsSkipped = (stats.widgetsSkipped || 0) + 1;
      }
    }

    if (isWellness) {
      await migrateWellnessSidebarPermissions(stats, tenantId);
      await migrateWellnessExplicitPageDefaults(stats, tenantId);
      await migrateWellnessTelecallerUserRolePermission(tenantId);
      await migrateWellnessRoutePermissions(stats, tenantId);
      await migrateWellnessWhatsAppAutomationPermission(stats, tenantId);
      await migrateWellnessFeaturePermissions(stats, tenantId);
      await migrateWellnessTelecallerVisitsPermission(stats, tenantId);
      await migrateWellnessMyPackagesCustomerPermission(stats, tenantId);
    }
    await migrateNotificationSettingsDefaults(stats, tenantId, vertical);

    const users = await prisma.user.findMany({ where: { tenantId } });
    for (const u of users) {
      if (u.userType === 'OWNER') continue;
      const legacy = String(u.role || '').toUpperCase();
      let target = null;
      // userType is authoritative for portal accounts. Some legacy customer
      // rows still carry role='USER' (the User column default), and checking
      // the legacy role first strands them on the staff USER role forever.
      if (u.userType === 'CUSTOMER') target = customerRole;
      else if (legacy === 'ADMIN') target = adminRole;
      else if (legacy === 'MANAGER') target = managerRole;
      else if (legacy === 'USER') target = userRole;
      if (!target) {
        stats.usersSkipped++;
        continue;
      }
      await ensureUserRole(stats, u.id, target.id);
    }
  }
}

module.exports = { ensureRbacOnBoot, provisionTenantRbac };
