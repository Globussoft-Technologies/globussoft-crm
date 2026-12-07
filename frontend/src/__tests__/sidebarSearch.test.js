import { describe, expect, it } from 'vitest';
import {
  filterSidebarPages,
  canUseGenericSidebarPage,
  genericRoleGuardProps,
  getGenericAccessByPath,
  getGenericAccessForLocation,
  getGenericSidebarPages,
  isTenantPageHidden,
  TRAVEL_SIDEBAR_PAGE_SPECS,
} from '../utils/sidebarSearch';

describe('filterSidebarPages', () => {
  it('filters tenant-hidden pages and their descendants from navigation search', () => {
    expect(isTenantPageHidden('/travel/tally/company-setup', ['/travel/tally'])).toBe(true);
    expect(filterSidebarPages([
      { path: '/contacts', label: 'Contacts' },
      { path: '/settings', label: 'Settings' },
      { path: '/travel/tally/company-setup', label: 'Company Setup' },
    ], { vertical: 'generic', hiddenPagePaths: ['/contacts', '/travel/tally'] }))
      .toEqual([{ path: '/settings', label: 'Settings' }]);
  });

  it('does not surface a hidden generic page in the local sidebar search catalogue', () => {
    const pages = getGenericSidebarPages({
      isAdmin: true,
      isManager: true,
      permissionsReady: true,
      hasPermission: () => true,
      hiddenPagePaths: ['/marketing'],
    });
    expect(pages.some((page) => page.path === '/marketing')).toBe(false);
  });

  it('keeps Lead Routing out of Generic CRM search, including server-provided pages', () => {
    const localPages = getGenericSidebarPages({
      isAdmin: true,
      isManager: true,
      permissionsReady: true,
      hasPermission: () => true,
    });
    expect(localPages.some((page) => page.path === '/lead-routing')).toBe(false);

    const filtered = filterSidebarPages([
      { path: '/lead-routing', label: 'Lead Routing' },
      { path: '/leads', label: 'Leads' },
    ], { vertical: 'generic' });
    expect(filtered.map((page) => page.path)).toEqual(['/leads']);
  });

  it('keeps Estimates out of Generic CRM search, including server-provided pages', () => {
    const localPages = getGenericSidebarPages({
      isAdmin: true,
      isManager: true,
      permissionsReady: true,
      hasPermission: () => true,
    });
    expect(localPages.some((page) => page.path === '/estimates')).toBe(false);

    const filtered = filterSidebarPages([
      { path: '/estimates', label: 'Estimates' },
      { path: '/invoices', label: 'Invoices' },
    ], { vertical: 'generic' });
    expect(filtered.map((page) => page.path)).toEqual(['/invoices']);
  });

  it('uses the shared sidebar visibility flag for generic navigation and search', () => {
    const pages = getGenericSidebarPages({
      isAdmin: true,
      isManager: true,
      permissionsReady: true,
      hasPermission: () => true,
    });

    expect(getGenericAccessByPath('/clients')).toMatchObject({ sidebarHidden: true });
    expect(pages.some((page) => page.path === '/clients')).toBe(false);
    expect(getGenericAccessByPath('/contacts')).toMatchObject({
      sidebarHidden: true,
      requiredPermission: { module: 'contacts', action: 'read' },
    });
    expect(pages.some((page) => page.path === '/contacts')).toBe(false);
    expect(getGenericAccessByPath('/sequences')).toMatchObject({ sidebarHidden: true });
    expect(pages.some((page) => page.path === '/sequences')).toBe(false);
    expect(getGenericAccessByPath('/web-visitors')).toMatchObject({ sidebarHidden: true });
    expect(pages.some((page) => page.path === '/web-visitors')).toBe(false);
    const newlyHiddenPaths = [
      '/ab-tests', '/chatbots', '/social', '/playbooks', '/sla', '/contracts',
      '/admin/csp-violations', '/admin/status', '/commission-profiles',
      '/commission-data', '/channels', '/industry-templates',
      '/signatures', '/document-templates', '/projects',
    ];
    for (const path of newlyHiddenPaths) {
      expect(getGenericAccessByPath(path)).toMatchObject({ sidebarHidden: true });
      expect(pages.some((page) => page.path === path)).toBe(false);
    }
    expect(filterSidebarPages(
      newlyHiddenPaths.map((path) => ({ path, label: path })),
      { vertical: 'generic' },
    )).toEqual([]);
    expect(getGenericAccessByPath('/landing-sites')).not.toMatchObject({ sidebarHidden: true });
    expect(pages.some((page) => page.path === '/landing-sites')).toBe(true);
  });

  it('uses one access contract for routes, sidebar search, and tours', () => {
    expect(getGenericAccessByPath('/settings')).toMatchObject({ requiredPermission: { module: 'settings', action: 'read' } });
    expect(genericRoleGuardProps('/settings')).toEqual({ requiredPermission: { module: 'settings', action: 'read' } });
    expect(genericRoleGuardProps('/data-import-export')).toEqual({
      requiredPermission: { module: 'data_import_export', action: 'read' },
    });
    expect(genericRoleGuardProps('/revenue-goals')).toEqual({
      requiredPermission: { module: 'revenue_goals', action: 'read' },
    });
    expect(getGenericAccessForLocation('/settings/lead-capture')?.path).toBe('/settings');
    expect(getGenericAccessForLocation('/settings/roles')?.path).toBe('/settings/roles');

    const hasPermission = () => true;
    const regular = getGenericSidebarPages({ isAdmin: false, isManager: false, permissionsReady: true, hasPermission });
    const manager = getGenericSidebarPages({ isAdmin: false, isManager: true, permissionsReady: true, hasPermission });
    expect(regular.some((page) => page.path === '/revenue-goals')).toBe(true);
    expect(regular.some((page) => page.path === '/data-import-export')).toBe(true);
    expect(manager.some((page) => page.path === '/data-import-export')).toBe(true);
    expect(manager.some((page) => page.path === '/settings')).toBe(true);
  });

  it('uses quote permissions for the canonical quote workspace', () => {
    const page = getGenericAccessByPath('/quotes');
    expect(canUseGenericSidebarPage(page, {
      isManager: false,
      permissionsReady: true,
      hasPermission: () => false,
    })).toBe(false);
    expect(canUseGenericSidebarPage(page, {
      isManager: false,
      permissionsReady: true,
      hasPermission: (module, action) => module === 'quotes' && action === 'read',
    })).toBe(true);
  });

  it('uses separate matching permissions for Deals and Pipelines', () => {
    expect(getGenericAccessByPath('/pipeline')).toMatchObject({
      label: 'Deals',
      requiredPermission: { module: 'deals', action: 'read' },
    });
    expect(getGenericAccessByPath('/pipelines')).toMatchObject({
      label: 'Pipelines',
      requiredPermission: { module: 'pipeline', action: 'write' },
    });
  });

  it('uses canonical permissions for forms, calendar, and document templates', () => {
    expect(genericRoleGuardProps('/forms')).toEqual({
      requiredPermission: { module: 'web_forms', action: 'read' },
    });
    expect(genericRoleGuardProps('/calendar-sync')).toEqual({
      requiredPermission: { module: 'calendar', action: 'read' },
    });
    expect(genericRoleGuardProps('/document-templates')).toEqual({
      requiredPermission: { module: 'document_templates', action: 'read' },
    });
    expect(genericRoleGuardProps('/transport-workspace')).toEqual({
      requiredPermission: { module: 'transport_workspace', action: 'read' },
    });
    expect(genericRoleGuardProps('/sales-workspace')).toEqual({
      requiredPermission: { module: 'site_visits', action: 'read' },
    });
  });

  it('includes navigable pages and external launchers in the searchable catalogue', () => {
    const manager = getGenericSidebarPages({ isAdmin: true, isManager: true, permissionsReady: true, hasPermission: () => true });
    expect(manager).toEqual(expect.arrayContaining([
      expect.objectContaining({ path: '/whatsapp' }),
      expect.objectContaining({ path: '/lead-reports' }),
      expect.objectContaining({ path: '/commissions', label: 'Commissions', aliases: expect.arrayContaining(['plot payouts']) }),
      expect.objectContaining({ path: '/field-config', label: 'Field Config' }),
      expect.objectContaining({ id: 'adsgpt', actionTarget: '[data-tour-feature="adsgpt"]' }),
      expect.objectContaining({ id: 'callified', actionTarget: '[data-tour-feature="callified"]' }),
    ]));
    expect(manager.some((page) => page.path === '/commissions')).toBe(true);
    expect(getGenericSidebarPages({ isAdmin: false, isManager: false, permissionsReady: true, hasPermission: () => true }).some((page) => page.path === '/commissions')).toBe(true);
    expect(manager.some((page) => page.path === '/contacts')).toBe(false);
    expect(manager.some((page) => page.path === '/workflows')).toBe(false);
    expect(manager.some((page) => page.path === '/sequences')).toBe(false);
    expect(genericRoleGuardProps('/workflows')).toEqual({
      requiredPermission: { module: 'workflows', action: 'read' },
    });
  });

  it('uses the Field Config permission and respects tenant page visibility', () => {
    const hasPermission = () => true;
    const adminPages = getGenericSidebarPages({ isAdmin: true, isManager: true, permissionsReady: true, hasPermission });
    const userPages = getGenericSidebarPages({ isAdmin: false, isManager: false, permissionsReady: true, hasPermission });
    const hiddenPages = getGenericSidebarPages({
      isAdmin: true,
      isManager: true,
      permissionsReady: true,
      hasPermission,
      hiddenPagePaths: ['/field-config'],
    });
    expect(adminPages.some((page) => page.path === '/field-config')).toBe(true);
    expect(userPages.some((page) => page.path === '/field-config')).toBe(true);
    expect(hiddenPages.some((page) => page.path === '/field-config')).toBe(false);
  });

  it('keeps permission pages aligned with the visible Generic sidebar and RBAC', () => {
    const adminPages = getGenericSidebarPages({
      isAdmin: true,
      isManager: true,
      permissionsReady: true,
      hasPermission: () => true,
    });
    const deniedPages = getGenericSidebarPages({
      isAdmin: false,
      isManager: false,
      permissionsReady: true,
      hasPermission: () => false,
    });
    const tenantHiddenPages = getGenericSidebarPages({
      isAdmin: true,
      isManager: true,
      permissionsReady: true,
      hasPermission: () => true,
      hiddenPagePaths: ['/settings/roles'],
    });

    expect(adminPages.some((page) => page.path === '/settings/roles')).toBe(true);
    expect(adminPages.some((page) => page.path === '/field-permissions')).toBe(false);
    expect(deniedPages.some((page) => page.path === '/settings/roles')).toBe(false);
    expect(tenantHiddenPages.some((page) => page.path === '/settings/roles')).toBe(false);
  });

  it('keeps only travel sidebar-visible pages and rewrites their labels', () => {
    const pages = [
      { path: '/leads', label: 'Travel Leads', description: 'Lead pipeline across all travel sub-brands' },
      { path: '/travel/leads', label: 'All Leads', description: 'Inbound + open leads' },
      { path: '/travel/inbound-leads', label: 'Inbound Leads', description: 'Webhook-ingested raw leads pre-conversion' },
      { path: '/travel/visa', label: 'Visa Dashboard', description: 'Visa Sure sub-brand overview' },
      { path: '/travel-stall', label: 'Travel Stall Dashboard', description: 'Travel Stall sub-brand overview' },
      { path: '/travel/forms', label: 'Web Forms', description: 'Embedded travel lead capture forms' },
      { path: '/travel/meeting-forms', label: 'Meeting Forms', description: 'Booking forms' },
      { path: '/landing-pages', label: 'Landing Pages', description: 'Lead-capture landing pages' },
      { path: '/developer', label: 'Developer', description: 'API + webhook console' },
      { path: '/lead-routing', label: 'Routing Rules', description: 'Rules that auto-assign incoming leads' },
    ];

    const filtered = filterSidebarPages(pages, {
      vertical: 'travel',
      activeSubBrand: 'travelstall',
    });

    expect(filtered.map((page) => page.path)).toEqual(['/leads', '/travel/forms', '/travel/meeting-forms', '/landing-pages', '/developer']);
    expect(filtered.find((page) => page.path === '/leads')?.label).toBe('Leads');
    expect(filtered.find((page) => page.path === '/travel/forms')?.label).toBe('Web Forms');
    expect(filtered.find((page) => page.path === '/travel/meeting-forms')?.aliases).toContain('zoom meeting');
    expect(filtered.find((page) => page.path === '/developer')?.label).toBe('Developer');
    expect(filtered.some((page) => page.path === '/travel/leads')).toBe(false);
    expect(filtered.some((page) => page.path === '/travel/inbound-leads')).toBe(false);
    expect(filtered.some((page) => page.path === '/travel/visa')).toBe(false);
    expect(filtered.some((page) => page.path === '/travel-stall')).toBe(false);
    expect(filtered.some((page) => page.path === '/lead-routing')).toBe(false);
  });

  it('keeps travel brand pages when the matching sub-brand is active', () => {
    const pages = [
      { path: '/travel/visa', label: 'Visa Dashboard', description: 'Visa Sure sub-brand overview' },
      { path: '/travel/visa/applications', label: 'Applications', description: 'Applicant tracker for Visa Sure' },
      { path: '/travel/visa/checklists', label: 'Checklists', description: 'Applicant checklist' },
      { path: '/travel/visa/embassy-rules', label: 'Embassy Rules', description: 'Visa requirements' },
      { path: '/travel/trips', label: 'TMC Trips', description: 'School educational trip instances' },
    ];

    const filtered = filterSidebarPages(pages, {
      vertical: 'travel',
      activeSubBrand: 'visasure',
    });

    expect(filtered.map((page) => page.path)).toEqual([
      '/travel/visa/applications',
      '/travel/visa/checklists',
      '/travel/visa/embassy-rules',
    ]);
    expect(filtered.every((page) => page.path.startsWith('/travel/visa/'))).toBe(true);
  });

  it('keeps hidden travel WhatsApp Web page out of the filtered travel pages', () => {
    const pages = [
      { path: '/travel/whatsapp', label: 'WhatsApp', description: 'WhatsApp Web QR chat' },
      { path: '/developer', label: 'Developer', description: 'API + webhook console' },
    ];

    const filtered = filterSidebarPages(pages, {
      vertical: 'travel',
      activeSubBrand: 'travelstall',
    });

    expect(filtered.map((page) => page.path)).toEqual(['/developer']);
  });

  it('hides non-TMC travel pages and Gmail from travel page search when TMC is active', () => {
    const pages = [
      { path: '/travel/web-checkins', label: 'Web Check-ins', description: 'Queue' },
      { path: '/travel/sightseeing', label: 'Sightseeing Master', description: 'POI catalog' },
      { path: '/travel/suppliers', label: 'Supplier credentials', description: 'Supplier vault' },
      { path: '/travel/quotes-admin', label: 'Quotes', description: 'Quote list' },
      { path: '/travel/flights/quote', label: 'Flight Quick-quote', description: 'Flight quote' },
      { path: '/travel/quotes/builder', label: 'Quote Builder', description: 'Quote builder' },
      { path: '/travel/quote-templates', label: 'Quote Templates', description: 'Quote templates' },
      { path: '/gmail', label: 'Gmail Sync', description: 'Gmail inbox integration' },
      { path: '/travel/forms', label: 'Web Forms', description: 'Travel forms' },
      { path: '/developer', label: 'Developer', description: 'API + webhook console' },
    ];

    const filtered = filterSidebarPages(pages, {
      vertical: 'travel',
      activeSubBrand: 'tmc',
    });

    expect(filtered.map((page) => page.path)).toEqual(['/travel/forms', '/developer']);
  });

  it('shows Teacher OnBoarding only while the TMC sub-brand is active', () => {
    const page = { path: '/travel/tmc/teachers', label: 'Teacher OnBoarding', brand: 'tmc' };

    expect(filterSidebarPages([page], { vertical: 'travel', activeSubBrand: 'tmc' }))
      .toMatchObject([{ path: '/travel/tmc/teachers', label: 'Teacher OnBoarding' }]);
    expect(filterSidebarPages([page], { vertical: 'travel', activeSubBrand: 'rfu' })).toEqual([]);
    expect(filterSidebarPages([page], { vertical: 'travel' })).toEqual([]);
  });

  it('mirrors granted sub-brand access while All is selected', () => {
    const pages = [
      { path: '/travel/trips', label: 'TMC Trips' },
      { path: '/travel/religious-packets', label: 'Religious Packets' },
      { path: '/travel/visa/applications', label: 'Applications' },
      { path: '/travel/forms', label: 'Web Forms' },
    ];

    const filtered = filterSidebarPages(pages, {
      vertical: 'travel',
      subBrandAccess: '["tmc"]',
    });

    expect(filtered.map((page) => page.path)).toEqual(['/travel/trips', '/travel/forms']);
  });

  it('keeps the search catalog in sync with the current travel sidebar route inventory', () => {
    expect(TRAVEL_SIDEBAR_PAGE_SPECS.map((page) => page.path)).toEqual([
      '/travel',
      '/leads',
      // '/travel/pipeline',
      '/contacts',
      '/travel/diagnostics',
      '/travel/links',
      '/travel/trip-knowledge',
      '/travel/itineraries',
      '/travel/trips',
      '/travel/tmc/catalogue',
      '/travel/tmc/teachers',
      '/travel/web-checkins',
      '/travel/passport-verification',
      '/travel/cost-master',
      '/travel/sightseeing',
      '/travel/itinerary-templates',
      '/travel/pricing-rules',
      '/travel/reports',
      '/travel/reviews',
      '/travel/suppliers-admin',
      '/travel/commission-profiles',
      '/travel/quotes-admin',
      '/travel/flights/quote',
      '/travel/quotes/builder',
      '/travel/quote-templates',
      '/travel/cancellation-policies',
      '/travel/suppliers',
      '/travel/religious-packets',
      '/travel/curriculum-mappings',
      '/travel/school-terms',
      '/travel/email-automation',
      '/travel/brochures',
      '/travel/forms',
      '/travel/meeting-forms',
      '/travel/email-automation',
      '/landing-pages',
      '/inbox',
      '/tasks',
      '/calendar-sync',
      '/gmail',
      '/travel/invoices-admin',
      '/travel/tally',
      // '/travel/milestones',
      '/travel/payables',
      '/payments',
      '/expenses',
      '/staff',
      '/settings',
      '/settings/roles',
      '/audit-log',
      '/notifications',
      '/developer',
      '/privacy',
      '/admin/brand-kits',
      '/travel/visa/applications',
      '/travel/visa/checklists',
      '/travel/visa/embassy-rules',
    ]);
  });
});
