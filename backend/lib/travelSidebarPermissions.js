/**
 * Travel CRM sidebar -> permission-module contract.
 *
 * Each independently rendered Travel destination owns one module. The legacy
 * permission is retained only for migration and API-route compatibility.
 */
const TRAVEL_SIDEBAR_PERMISSION_SPECS = [
  ['/travel', 'travel_dashboard', 'reports'],
  ['/leads', 'leads', 'leads'],
  ['/contacts', 'contacts', 'contacts'],
  ['/travel/diagnostics', 'diagnostics', 'diagnostics'],
  ['/travel/trip-knowledge', 'travel_knowledge', 'diagnostics'],
  ['/travel/itineraries', 'itineraries', 'itineraries'],
  ['/travel/trips', 'trips', 'trips'],
  ['/travel/tmc/catalogue', 'tmc_catalogue', 'tmc_catalogue'],
  // Teacher onboarding access is intentionally independently assigned. Do
  // not migrate the broad legacy roles.read grant to this TMC surface.
  ['/travel/tmc/teachers', 'teacher_onboarding', null],
  ['/travel/web-checkins', 'web_checkins', 'web_checkins'],
  ['/travel/passport-verification', 'passport', 'passport'],
  ['/travel/cost-master', 'cost_master', 'cost_master'],
  ['/travel/sightseeing', 'sightseeing', 'sightseeing'],
  ['/travel/itinerary-templates', 'itinerary_templates', 'itinerary_templates'],
  ['/travel/pricing-rules', 'pricing', 'pricing'],
  ['/travel/reports', 'reports', 'reports'],
  ['/travel/reviews', 'travel_reviews', 'reports'],
  ['/travel/suppliers-admin', 'suppliers', 'suppliers'],
  ['/travel/commission-profiles', 'commission_profiles', 'commission_profiles'],
  ['/travel/quotes-admin', 'quotes', 'quotes'],
  ['/travel/flights/quote', 'flight_quotes', 'flight_quotes'],
  ['/travel/quotes/builder', 'quote_builder', 'quotes'],
  ['/travel/quote-templates', 'quote_templates', 'quote_templates'],
  ['/travel/cancellation-policies', 'cancellation_policies', 'cancellation_policies'],
  ['/travel/suppliers', 'supplier_credentials', 'suppliers'],
  ['/travel/religious-packets', 'religious_packets', 'religious_packets'],
  ['/travel/curriculum-mappings', 'curriculum', 'curriculum'],
  ['/travel/school-terms', 'school_terms', 'school_terms'],
  ['/travel/email-automation', 'email_automation', 'marketing'],
  ['/travel/brochures', 'brochure_engine', 'marketing'],
  ['/travel/forms', 'travel_web_forms', 'marketing'],
  ['/travel/meeting-forms', 'meeting_forms', 'marketing'],
  ['/landing-pages', 'landing_pages', 'marketing'],
  ['/inbox', 'travel_inbox', 'communications'],
  ['/tasks', 'tasks', 'tasks'],
  ['/calendar-sync', 'travel_calendar', 'integrations'],
  ['/gmail', 'gmail', 'communications'],
  ['/travel/invoices-admin', 'invoices', 'invoices'],
  ['/travel/tally', 'tally', 'invoices'],
  ['/travel/payables', 'payables', 'payables'],
  ['/payments', 'payments', 'payments'],
  ['/expenses', 'expenses', 'expenses'],
  ['/staff', 'staff', 'staff'],
  ['/settings', 'settings', 'settings'],
  ['/settings/roles', 'roles', 'roles'],
  ['/audit-log', 'audit', 'audit'],
  ['/developer', 'developer', 'developer'],
  ['/privacy', 'travel_privacy', 'settings'],
  ['/admin/brand-kits', 'brand_kits', 'settings'],
  ['/travel/visa/applications', 'visa_applications', 'visa'],
  ['/travel/visa/checklists', 'visa_checklists', 'visa'],
  ['/travel/visa/embassy-rules', 'embassy_rules', 'visa'],
];

const TARGET_ACTION_OVERRIDES = {
  '/travel/trip-knowledge': 'write',
  '/travel/passport-verification': 'manage',
  '/travel/pricing-rules': 'manage',
  '/travel/quotes/builder': 'write',
  '/travel/suppliers': 'manage',
  '/travel/tally': 'export',
  '/privacy': 'manage',
  '/admin/brand-kits': 'manage',
  '/travel/visa/embassy-rules': 'manage',
};

const LEGACY_ACTION_OVERRIDES = {
  '/travel/passport-verification': 'manage',
  '/travel/trip-knowledge': 'write',
  '/travel/pricing-rules': 'manage',
  '/travel/quotes/builder': 'write',
  '/travel/suppliers': 'manage',
  '/travel/tally': 'export',
  '/privacy': 'manage',
  '/admin/brand-kits': 'manage',
  '/travel/visa/embassy-rules': 'manage',
};

const TRAVEL_SIDEBAR_PERMISSION_BY_PATH = Object.fromEntries(
  TRAVEL_SIDEBAR_PERMISSION_SPECS.map(([path, module]) => [
    path,
    { module, action: TARGET_ACTION_OVERRIDES[path] || 'read' },
  ]),
);

const TRAVEL_SIDEBAR_LEGACY_PERMISSION_BY_PATH = Object.fromEntries(
  TRAVEL_SIDEBAR_PERMISSION_SPECS.map(([path, , legacyModule]) => [
    path,
    legacyModule
      ? { module: legacyModule, action: LEGACY_ACTION_OVERRIDES[path] || 'read' }
      : null,
  ]).filter(([, permission]) => permission),
);

const TRAVEL_SIDEBAR_DESCRIPTION_BY_PATH = {
  '/travel': 'Travel sales, operations, and performance overview.',
  '/leads': 'Travel enquiries and prospects before conversion.',
  '/contacts': 'Traveller, customer, and partner contact directory.',
  '/travel/diagnostics': 'TMC readiness diagnostics, scoring, and results.',
  '/travel/trip-knowledge': 'Travel knowledge documents and operational guidance.',
  '/travel/itineraries': 'Customer itineraries and day-by-day trip plans.',
  '/travel/trips': 'TMC school-trip instances and participant operations.',
  '/travel/tmc/catalogue': 'TMC school-trip catalogue and package templates.',
  '/travel/tmc/teachers': 'TMC teacher registration, profiles, trips, and parent registrations.',
  '/travel/web-checkins': 'Airline web check-in tracking and status.',
  '/travel/passport-verification': 'Passport OCR verification and approval queue.',
  '/travel/cost-master': 'Supplier cost catalogue for travel services.',
  '/travel/sightseeing': 'Sightseeing and attraction master catalogue.',
  '/travel/itinerary-templates': 'Reusable itinerary templates and trip structures.',
  '/travel/pricing-rules': 'Travel pricing, markup, and seasonal rules.',
  '/travel/reports': 'Travel sales and operational reports.',
  '/travel/reviews': 'Traveller feedback, ratings, and reviews.',
  '/travel/suppliers-admin': 'Supplier directory and supplier records.',
  '/travel/commission-profiles': 'Supplier commission rates and tiered profiles.',
  '/travel/quotes-admin': 'Travel quotations and proposal records.',
  '/travel/flights/quote': 'Flight quote requests and supplier responses.',
  '/travel/quotes/builder': 'Build detailed customer travel quotations.',
  '/travel/quote-templates': 'Reusable travel quote templates.',
  '/travel/cancellation-policies': 'Cancellation and refund policy configuration.',
  '/travel/suppliers': 'Supplier integration credentials and access settings.',
  '/travel/religious-packets': 'Religious travel packets and group bookings.',
  '/travel/curriculum-mappings': 'School-trip curriculum and learning-outcome mappings.',
  '/travel/school-terms': 'School terms, holidays, and academic calendar.',
  '/travel/email-automation': 'Travel email templates, delivery rules, and history.',
  '/travel/brochures': 'Create and manage travel brochures.',
  '/travel/forms': 'Embedded travel lead-capture forms.',
  '/travel/meeting-forms': 'Travel appointment, meeting, and booking forms.',
  '/landing-pages': 'Travel campaign landing pages and lead capture.',
  '/inbox': 'Unified Travel CRM customer communications inbox.',
  '/tasks': 'Travel follow-ups, reminders, and assigned tasks.',
  '/calendar-sync': 'Travel calendar and external calendar synchronization.',
  '/gmail': 'Connected Gmail mailbox for Travel CRM.',
  '/travel/invoices-admin': 'Travel customer invoices and payment links.',
  '/travel/tally': 'Travel accounting workspace and Tally exports.',
  '/travel/payables': 'Supplier payables, batches, and settlement tracking.',
  '/payments': 'Customer payments received and transaction history.',
  '/expenses': 'Travel expense submissions and reimbursement tracking.',
  '/staff': 'Travel staff accounts, assignments, and access.',
  '/settings': 'Travel CRM organization settings and configuration.',
  '/settings/roles': 'Travel roles and permission assignments.',
  '/audit-log': 'Travel CRM compliance and activity audit trail.',
  '/developer': 'Travel API keys, webhooks, and developer tools.',
  '/privacy': 'Travel data privacy, retention, and DSAR controls.',
  '/admin/brand-kits': 'Travel logos, colours, and brand assets.',
  '/travel/visa/applications': 'Visa applications and applicant case tracking.',
  '/travel/visa/checklists': 'Visa document checklists and completion tracking.',
  '/travel/visa/embassy-rules': 'Embassy requirements and country-specific visa rules.',
};

module.exports = {
  TRAVEL_SIDEBAR_PERMISSION_SPECS,
  TRAVEL_SIDEBAR_PERMISSION_BY_PATH,
  TRAVEL_SIDEBAR_LEGACY_PERMISSION_BY_PATH,
  TRAVEL_SIDEBAR_DESCRIPTION_BY_PATH,
};
