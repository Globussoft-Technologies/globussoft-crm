// Keep route-level permission checks aligned with backend/lib/
// wellnessSidebarPermissions.js. Page cards remain independent; these aliases
// are applied only when checking a route/action permission.
const WELLNESS_PERMISSION_PAIRS = [
  ["wellness_owner_dashboard", "reports"],
  ["wellness_recommendations", "reports"],
  ["wellness_adsgpt", "integrations"],
  ["wellness_callified", "integrations"],
  ["wellness_calendar", "calendar"],
  ["wellness_appointments", "appointments"],
  ["wellness_call_history", "call_history"],
  ["wellness_my_appointments", "my_appointments"],
  ["wellness_patients", "patients"],
  ["wellness_waitlist", "waitlist"],
  ["wellness_prescriptions", "prescriptions"],
  ["wellness_prescription_requests", "prescription_requests"],
  ["wellness_my_prescriptions", "my_prescriptions"],
  ["wellness_my_prescription_requests", "my_prescription_requests"],
  ["wellness_visits", "visits"],
  ["wellness_signatures", "consents"],
  ["wellness_inventory", "inventory"],
  ["wellness_services", "services"],
  ["wellness_packages", "services"],
  ["wellness_service_categories", "services"],
  ["wellness_drugs", "prescriptions"],
  ["wellness_memberships", "services"],
  ["wellness_resources", "settings"],
  ["wellness_holidays", "settings"],
  ["wellness_working_hours", "settings"],
  ["wellness_attendance", "attendance"],
  ["wellness_attendance_dashboard", "reports"],
  ["wellness_leave", "leave"],
  ["wellness_inbox", "communications"],
  ["wellness_whatsapp_chatbox", "whatsapp"],
  ["wellness_whatsapp_campaigns", "marketing"],
  ["wellness_whatsapp_templates", "whatsapp"],
  ["wellness_telecaller", "leads"],
  ["wellness_leads", "leads"],
  ["wellness_callified_data", "integrations"],
  ["wellness_tasks", "tasks"],
  ["wellness_lead_routing", "leads"],
  ["wellness_pos", "pos"],
  ["wellness_estimates", "estimates"],
  ["wellness_expenses", "expenses"],
  ["wellness_payments", "payments"],
  ["wellness_invoices", "invoices"],
  ["wellness_wallet", "patient_wallets"],
  ["wellness_giftcards", "gift_cards"],
  ["wellness_coupons", "marketing"],
  ["wellness_cashback_rules", "marketing"],
  ["wellness_currencies", "settings"],
  ["wellness_qr_generator", "marketing"],
  ["wellness_events_history", "marketing"],
  ["wellness_marketing", "marketing"],
  ["wellness_landing_sites", "marketing"],
  ["wellness_loyalty", "reports"],
  ["wellness_surveys", "surveys"],
  ["wellness_knowledge_base", "knowledge_base"],
  ["wellness_book_appointment", "book_appointment"],
  ["wellness_my_bookings", "my_bookings"],
  ["wellness_product_categories", "products"],
  ["wellness_products", "products"],
  ["wellness_auto_consumption_rules", "products"],
  ["wellness_vendors", "inventory"],
  ["wellness_inventory_receipts", "inventory"],
  ["wellness_inventory_adjustments", "inventory"],
  ["wellness_locations", "settings"],
  ["wellness_staff", "staff"],
  ["wellness_roles", "roles"],
  ["wellness_commission_profiles", "staff"],
  ["wellness_revenue_goals", "reports"],
  ["wellness_approvals", "staff"],
  ["wellness_audit_log", "audit"],
  ["wellness_privacy", "settings"],
  ["wellness_field_permissions", "field_permissions"],
  ["wellness_data_import_export", "settings"],
  ["wellness_document_templates", "document_templates"],
  ["wellness_custom_objects", "custom_objects"],
];

const TARGETS_BY_LEGACY_MODULE = WELLNESS_PERMISSION_PAIRS.reduce(
  (result, [target, legacy]) => {
    (result[legacy] ||= []).push(target);
    return result;
  },
  {},
);

const LEGACY_BY_TARGET_MODULE = Object.fromEntries(
  WELLNESS_PERMISSION_PAIRS.map(([target, legacy]) => [target, legacy]),
);

export function hasWellnessPermissionAlias(permissions, module, action) {
  const legacy = LEGACY_BY_TARGET_MODULE[module];
  if (legacy && permissions.includes(`${legacy}.${action}`)) return true;

  return (TARGETS_BY_LEGACY_MODULE[module] || []).some((target) =>
    permissions.includes(`${target}.${action}`),
  );
}
