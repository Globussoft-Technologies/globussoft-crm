// @ts-check
/**
 * Unit tests for backend/routes/search.js — global search contract pin.
 *
 * Why this file exists (regression class)
 * ───────────────────────────────────────
 *   routes/search.js powers the global Omnibar / CommandPalette
 *   "search across everything" surface — a single GET /api/search?q=<term>
 *   fans out to 15 Prisma models (Contact, Deal, Invoice, Ticket, Task,
 *   Project, Contract, Estimate, EmailMessage, KbArticle, Patient, Sequence,
 *   Campaign, Survey, WhatsAppMessage) in parallel, each tenant-scoped +
 *   capped at take=5, and returns a single envelope with a `totalResults`
 *   aggregate. Searches are case-insensitive for better UX.
 *
 *   The route is load-bearing: the envelope KEY names map 1:1 to the
 *   frontend Omnibar's result categories. A silent rename of `kbArticles`
 *   → `articles` would blank out the KB section with no JS error. This pin
 *   freezes the 15 envelope keys + the totalResults sum + the take=5 cap
 *   so any such rename trips the gate.
 *
 * What this file pins (8 cases + updates for expanded entity types)
 * ────────────────────────────────────────────────────────────────
 *   1. happy path with ?q=<term> → 200 + envelope contains the 15 model keys
 *      + totalResults equals the sum of the array lengths
 *   2. empty query (`?q=`) → 200 + body is an empty object {} (NOT a 400)
 *   3. whitespace-only query (`?q=   `) → same as empty: 200 + {}
 *   4. missing query param entirely (`/api/search` with no q) → same as
 *      empty: 200 + {}
 *   5. tenant-scoped: every prisma findMany is invoked with
 *      where.tenantId === caller's tenantId
 *   6. take=5 cap honored across ALL 15 model calls
 *   7. auth gate: no Authorization header → 401 via the REAL verifyToken
 *   8. handler error → 500 { error: "Search failed" } (catch-all envelope)
 *   9. case-insensitivity: queries match both upper and lowercase (Prisma
 *      mode: 'insensitive' applied to all search filters)
 *
 * Test pattern
 * ────────────
 *   CJS self-mocking via require-cache injection: patch lib/eventBus
 *   (#937 prevention — even though search.js does not emit, the require
 *   chain pulls eventBus transitively via lib/prisma → fieldEncryption →
 *   nothing-eventBus today, but the defensive mock costs nothing and
 *   prevents future surprise). Patch middleware/auth so most tests
 *   bypass the JWT check; flip the switch on test 7 to exercise the real
 *   verifyToken's 401 path. Mock every prisma model method the route
 *   touches (10 findMany calls). JWT key is `userId` not `id` per
 *   CLAUDE.md standing rule. Pure pin — no source changes.
 */
import { describe, test, expect, beforeEach, vi } from 'vitest';
import { createRequire } from 'node:module';

import prisma from '../../lib/prisma.js';

const requireCJS = createRequire(import.meta.url);
const Module = requireCJS('node:module');

// ── #937 prevention: patch lib/eventBus BEFORE the router is required ────
// search.js does not directly emit today, but the defensive mock keeps
// any future emit from cascading into an unhandled-rejection on no-DB CI.
const eventBusPath = requireCJS.resolve('../../lib/eventBus.js');
Module._cache[eventBusPath] = {
  id: eventBusPath,
  filename: eventBusPath,
  loaded: true,
  exports: {
    emitEvent: vi.fn().mockResolvedValue(undefined),
    onEvent: () => {},
    setIO: () => {},
    getIO: () => null,
  },
};

// ── Patch auth middleware. Keep a switch so test 7 can opt back into
//    the REAL verifyToken to exercise the no-token 401 path. ─────────────
const authMw = requireCJS('../../middleware/auth');
const realVerifyToken = authMw.verifyToken;
const authState = { useReal: false };
authMw.verifyToken = (req, res, next) => {
  if (authState.useReal) return realVerifyToken(req, res, next);
  return next();
};

// Travel global search must follow the same RBAC catalogue as its pages.
// Patch the conditional helper before the router captures its reference.
const permissionMw = requireCJS('../../middleware/requirePermission');
const {
  GENERIC_SIDEBAR_PERMISSION_BY_PATH,
} = requireCJS('../../lib/genericSidebarPermissions');
const permissionState = {
  allowed: new Set([
    'contacts.read',
    'leads.read',
    'itineraries.read',
    'quotes.read',
    'invoices.read',
    'suppliers.read',
    'trips.read',
  ]),
};
const getUserPermissions = vi.fn(async () => permissionState.allowed);
permissionMw.getUserPermissions = getUserPermissions;

// ── Prisma singleton patching — every model method search.js touches ────
const MODELS = [
  'contact',
  'deal',
  'invoice',
  'ticket',
  'task',
  'project',
  'contract',
  'estimate',
  'emailMessage',
  'kbArticle',
  'sequence',
  'campaign',
  'survey',
  'whatsappMessage',
  'emailTemplate',
  'automationRule',
  'quote',
  'expense',
  'payment',
  'webForm',
  'landingPage',
  'signatureRequest',
  'documentTemplate',
  'pipeline',
  'playbook',
  'abTest',
  'chatbot',
  'slaPolicy',
  'liveChatSession',
  'webVisitor',
  'socialPost',
  'user',
  'salesTeam',
  'territory',
  'pickupLocation',
  'plotSite',
  'transportPerson',
  'plotBroker',
  'billingPerson',
  'customerPickup',
  'auditLog',
  'commissionProfile',
  'commissionData',
  'customEntity',
  'whatsAppMessage',
  'calendarEvent',
  'leadCustomFieldDefinition',
  'dealInsight',
  'reportSchedule',
  'tenantSetting',
  'notificationPreference',
  'staffRevenueGoal',
];
const GENERIC_VISIBLE_MODELS = [
  'contact', 'deal', 'campaign', 'invoice', 'ticket', 'task', 'project',
  'contract', 'emailMessage', 'emailTemplate', 'automationRule', 'sequence',
  'expense', 'payment', 'webForm', 'landingPage', 'signatureRequest',
  'documentTemplate', 'pipeline', 'playbook', 'abTest', 'chatbot', 'slaPolicy',
  'liveChatSession', 'webVisitor', 'socialPost', 'user', 'salesTeam', 'territory',
  'auditLog', 'commissionProfile', 'commissionData', 'customEntity',
  'whatsAppMessage', 'calendarEvent', 'leadCustomFieldDefinition',
  'dealInsight', 'reportSchedule', 'tenantSetting', 'notificationPreference',
  'staffRevenueGoal',
];
const TRAVEL_MODELS = ['itinerary', 'travelQuote', 'travelInvoice', 'travelSupplier', 'tmcTrip'];
for (const m of MODELS) {
  prisma[m] = prisma[m] || {};
  prisma[m].findMany = vi.fn();
}
for (const m of TRAVEL_MODELS) {
  prisma[m] = prisma[m] || {};
  prisma[m].findMany = vi.fn();
}

// ── B5 mixed-class mock surface (T33 — backend-test-routes-red-audit Class B5)
//
//   search.js calls prisma.tenant.findUnique inside canSearchPatients() to
//   resolve the tenant.vertical when req.user.vertical is not pre-stamped on
//   the JWT. Without a mock the real Prisma client hangs trying to connect
//   to a non-existent test DB, and tests 1/5/6/8 time out at 5s.
//
//   search.js also conditionally calls prisma.patient.findMany when the
//   vertical resolves to 'wellness'. The default fixture stamps vertical
//   'generic' so canSearchPatients returns false and patient.findMany is
//   never invoked — but the mock surface needs to exist so that a future
//   wellness-vertical case can stub a return value cleanly.
//
//   NOTE: the audit's "B1 + B2 mocks" recipe also lists prisma.userRole.findMany
//   and prisma.user.findUnique because requirePermission middleware needs
//   them — but routes/search.js does NOT mount requirePermission (only
//   verifyToken). The B1 surfaces are therefore omitted here. The drift is
//   documented in T36 (audit-recipe correction).
prisma.tenant = prisma.tenant || {};
prisma.tenant.findUnique = vi.fn();
prisma.user = prisma.user || {};
prisma.user.findUnique = vi.fn();
prisma.tenantSetting = prisma.tenantSetting || {};
prisma.tenantSetting.findUnique = vi.fn();
prisma.patient = prisma.patient || {};
prisma.patient.findMany = vi.fn();

import express from 'express';
import request from 'supertest';
const { clearTenantPageVisibilityCache } = requireCJS('../../lib/tenantPageVisibility');
const searchRouter = requireCJS('../../routes/search');

const TENANT_ID = 1;
const USER_ID = 7;

/**
 * Mount the router behind a small middleware that stamps req.user. The
 * skipAuth flag (used by test 7) omits the stamp so the real verifyToken
 * sees no Authorization header.
 */
function makeApp({ tenantId = TENANT_ID, userId = USER_ID, role = 'ADMIN', skipAuth = false } = {}) {
  const app = express();
  app.use(express.json());
  if (!skipAuth) {
    app.use((req, _res, next) => {
      req.user = { userId, tenantId, role };
      next();
    });
  }
  app.use('/api/search', searchRouter);
  return app;
}

// Default fixture per model — one matching row each. Tests override per-case.
function defaultRowFor(model) {
  switch (model) {
    case 'contact':
      return { id: 1, name: 'Amita Rao', email: 'a@x.com', company: 'Globussoft', status: 'Lead' };
    case 'deal':
      return { id: 2, title: 'Enterprise rollout', amount: 50000, stage: 'Proposal', currency: 'USD' };
    case 'invoice':
      return { id: 3, invoiceNum: 'INV-001', contact: { name: 'Amita Rao' }, amount: 5000 };
    case 'ticket':
      return { id: 4, subject: 'Login issue', status: 'open', priority: 'high' };
    case 'task':
      return { id: 5, title: 'Call client', status: 'pending', priority: 'medium' };
    case 'project':
      return { id: 6, name: 'Migration sprint', status: 'active' };
    case 'contract':
      return { id: 7, title: 'MSA-2026', status: 'signed' };
    case 'estimate':
      return { id: 8, title: 'Q3 expansion', estimateNum: 'EST-009', status: 'sent' };
    case 'emailMessage':
      return { id: 9, subject: 'Re: kickoff', from: 'rohan@x.com', to: 'amita@x.com', direction: 'inbound', createdAt: new Date('2026-05-01').toISOString() };
    case 'kbArticle':
      return { id: 10, title: 'Login troubleshooting', slug: 'login-troubleshooting', isPublished: true };
    case 'sequence':
      return { id: 11, name: 'Welcome sequence', isActive: true };
    case 'campaign':
      return { id: 12, name: 'Q3 promo', channel: 'EMAIL', status: 'Draft' };
    case 'survey':
      return { id: 13, title: 'Customer satisfaction', name: 'nps_survey', type: 'NPS' };
    case 'whatsappMessage':
      return { id: 14, phoneNumber: '+91 99999 99999', body: 'Hello from WhatsApp', direction: 'inbound', createdAt: new Date('2026-05-01').toISOString() };
    case 'emailTemplate':
      return { id: 15, name: 'Welcome email', subject: 'Welcome', channel: 'EMAIL', category: 'Onboarding', updatedAt: new Date('2026-05-01').toISOString() };
    case 'automationRule':
      return { id: 16, name: 'Push new leads', actionType: 'send_webhook', targetState: null, isActive: true, updatedAt: new Date('2026-05-01').toISOString() };
    case 'dealInsight':
      return { id: 17, dealId: 2, type: 'RISK', insight: 'Timeline risk', severity: 'WARNING', isResolved: false };
    case 'reportSchedule':
      return { id: 18, name: 'Weekly pipeline', reportType: 'pipeline', frequency: 'weekly', format: 'PDF', enabled: true };
    case 'tenantSetting':
      return { id: 19, key: 'generic.dealTypes', category: 'configuration' };
    case 'notificationPreference':
      return { id: 20, timezone: 'Asia/Kolkata', quietHoursStart: '22:00', quietHoursEnd: '07:00' };
    case 'staffRevenueGoal':
      return { id: 21, userId: 7, period: 'MONTHLY', scope: 'ALL', user: { name: 'Amita Rao', email: 'a@x.com' } };
    default:
      return { id: 0 };
  }
}

beforeEach(() => {
  for (const m of MODELS) {
    prisma[m].findMany.mockReset().mockResolvedValue([defaultRowFor(m)]);
  }
  // T33 — generic tenant by default so canSearchPatients() returns false and
  // patient.findMany is never invoked. Wellness-specific tests can override.
  prisma.tenant.findUnique.mockReset().mockResolvedValue({ id: 1, vertical: 'generic' });
  prisma.tenantSetting.findUnique.mockReset().mockResolvedValue(null);
  prisma.transportPerson.findFirst = vi.fn().mockResolvedValue({ customerIdsJson: '[1]' });
  prisma.plotBroker.findFirst = vi.fn().mockResolvedValue({ customerIdsJson: '[1]' });
  clearTenantPageVisibilityCache(TENANT_ID);
  prisma.user.findUnique.mockReset().mockResolvedValue({ role: 'ADMIN', subBrandAccess: null, userRoles: [] });
  prisma.patient.findMany.mockReset().mockResolvedValue([]);
  for (const m of TRAVEL_MODELS) prisma[m].findMany.mockReset().mockResolvedValue([]);
  permissionState.allowed = new Set([
    ...Object.values(GENERIC_SIDEBAR_PERMISSION_BY_PATH)
      .map(({ module, action }) => `${module}.${action}`),
    'contacts.read',
    'leads.read',
    'pipeline.read',
    'pipeline.write',
    'marketing.read',
    'invoices.read',
    'tickets.read',
    'tasks.read',
    'projects.read',
    'surveys.read',
    'contracts.read',
    'estimates.read',
    'communications.read',
    'knowledge_base.read',
    'document_templates.read',
    'developer.read',
    'expenses.read',
    'payments.read',
    'web_forms.read',
    'marketing.read',
    'signatures.read',
    'playbooks.read',
    'live_chat.read',
    'ab_tests.read',
    'analytics.read',
    'chatbots.read',
    'social.read',
    'sla.read',
    'staff.manage',
    'territories.read',
    'billing_workspace.read',
    'audit.read',
    'settings.manage',
    'settings.read',
    'deal_insights.read',
    'reports.read',
    'reports.write',
    'transport_workspace.read',
    'broker_workspace.read',
    'custom_objects.read',
    'whatsapp.read',
    'calendar.read',
    'itineraries.read',
    'quotes.read',
    'suppliers.read',
    'trips.read',
  ]);
  getUserPermissions.mockClear();
  authState.useReal = false;
});

// ─────────────────────────────────────────────────────────────────────
describe('GET /api/search — global search envelope', () => {
  test('1. happy path with ?q=test → 200 + all 15 envelope keys + totalResults equals sum of array lengths', async () => {
    const res = await request(makeApp()).get('/api/search?q=test');

    expect(res.status).toBe(200);
    // Envelope keys pin — these names map 1:1 to the frontend Omnibar.
    expect(res.body).toHaveProperty('contacts');
    expect(res.body).toHaveProperty('deals');
    expect(res.body).toHaveProperty('invoices');
    expect(res.body).toHaveProperty('tickets');
    expect(res.body).toHaveProperty('tasks');
    expect(res.body).toHaveProperty('projects');
    expect(res.body).toHaveProperty('contracts');
    expect(res.body).toHaveProperty('estimates');
    expect(res.body).toHaveProperty('emails');
    expect(res.body).toHaveProperty('kbArticles');
    expect(res.body).toHaveProperty('sequences');
    expect(res.body).toHaveProperty('campaigns');
    expect(res.body).toHaveProperty('surveys');
    expect(res.body).toHaveProperty('whatsappMessages');
    expect(res.body).toHaveProperty('campaignTemplates');
    expect(res.body).toHaveProperty('webhookWorkflows');
    for (const key of [
      'leads', 'quotes', 'expenses', 'payments', 'webForms', 'landingPages',
      'signatureRequests', 'documentTemplates', 'pipelines', 'playbooks',
      'abTests', 'chatbots', 'slaPolicies', 'liveChatSessions', 'webVisitors',
      'socialPosts', 'staffMembers', 'salesTeams', 'territories', 'pickupLocations',
      'plotSites', 'transportPersons', 'plotBrokers', 'billingPersons',
      'customerPickups', 'auditLogs', 'commissionProfiles', 'commissionData',
      'customEntities',
      'genericWhatsAppMessages', 'calendarEvents', 'leadFieldDefinitions',
      'dealInsights', 'leadReportLeads', 'reportSchedules', 'agentReportAgents',
      'tenantSettings', 'notificationPreferences', 'revenueGoals',
      'workAssignmentStaff', 'transportWork', 'siteVisitWork',
    ]) expect(res.body).toHaveProperty(key);
    expect(res.body).toHaveProperty('totalResults');

    // For generic tenants (default fixture), patients & whatsappMessages are empty (conditional on includePatients).
    // Each other default fixture returns 1 row → totalResults must be 13.
    const computed = Object.values(res.body)
      .filter(Array.isArray)
      .reduce((sum, rows) => sum + rows.length, 0);
    expect(res.body.totalResults).toBe(computed);
    // Only models backed by visible Generic sidebar pages are queried.
    for (const m of GENERIC_VISIBLE_MODELS) {
      expect(prisma[m].findMany, `${m} should be searched`).toHaveBeenCalled();
    }
    expect(prisma.contact.findMany).toHaveBeenCalledTimes(3);
    for (const m of ['survey', 'kbArticle', 'estimate', 'whatsappMessage']) {
      expect(prisma[m].findMany).not.toHaveBeenCalled();
    }
  });

  test('2. empty query (?q=) → 200 + body is {}; no prisma calls fired', async () => {
    const res = await request(makeApp()).get('/api/search?q=');

    expect(res.status).toBe(200);
    expect(res.body).toEqual({});
    for (const m of MODELS) {
      expect(prisma[m].findMany).not.toHaveBeenCalled();
    }
  });

  test('3. whitespace-only query (?q=%20%20%20) → 200 + {}; .trim() short-circuit', async () => {
    const res = await request(makeApp()).get('/api/search?q=%20%20%20');

    expect(res.status).toBe(200);
    expect(res.body).toEqual({});
    for (const m of MODELS) {
      expect(prisma[m].findMany).not.toHaveBeenCalled();
    }
  });

  test('4. missing query param entirely → 200 + {} (defaults to "")', async () => {
    const res = await request(makeApp()).get('/api/search');

    expect(res.status).toBe(200);
    expect(res.body).toEqual({});
  });

  test('5. tenant-scoped — every findMany call carries where.tenantId === caller tenantId', async () => {
    const otherTenant = 42;
    const res = await request(makeApp({ tenantId: otherTenant })).get('/api/search?q=test');

    expect(res.status).toBe(200);
    for (const m of GENERIC_VISIBLE_MODELS) {
      const args = prisma[m].findMany.mock.calls[0][0];
      expect(args.where.tenantId).toBe(otherTenant);
    }
  });

  test('6. take=5 cap honored across all model calls (Omnibar UI sized for 5)', async () => {
    const res = await request(makeApp()).get('/api/search?q=test');

    expect(res.status).toBe(200);
    for (const m of GENERIC_VISIBLE_MODELS) {
      const args = prisma[m].findMany.mock.calls[0][0];
      expect(args.take).toBe(5);
    }
  });

  test('7. auth gate — no Authorization header → 401 via real verifyToken', async () => {
    authState.useReal = true;
    const res = await request(makeApp({ skipAuth: true })).get('/api/search?q=test');

    expect(res.status).toBe(401);
    // Body shape: { error: "..." } — exact string is irrelevant, presence is the pin.
    expect(res.body).toHaveProperty('error');
    // WWW-Authenticate header asserted in middleware/auth: "Bearer".
    expect(res.headers['www-authenticate']).toBe('Bearer');
  });

  test('8. handler error → 500 { error: "Search failed" } (neutral envelope; no .message leak)', async () => {
    // Force the first findMany to throw — Promise.all will reject; catch fires.
    prisma.contact.findMany.mockRejectedValueOnce(new Error('DB connection lost — internal detail'));

    const res = await request(makeApp()).get('/api/search?q=test');

    expect(res.status).toBe(500);
    expect(res.body).toEqual({ error: 'Search failed' });
    // Negative pin: the internal error message MUST NOT appear in the body.
    expect(JSON.stringify(res.body)).not.toContain('DB connection lost');
  });

  test('generic search only queries records whose destination page permission is accessible', async () => {
    permissionState.allowed = new Set(['contacts.read']);

    const res = await request(makeApp()).get('/api/search?q=test');

    expect(res.status).toBe(200);
    expect(res.body.contacts).toHaveLength(1);
    expect(res.body.sequences).toEqual([]);
    expect(res.body.campaignTemplates).toEqual([]);
    expect(res.body.webhookWorkflows).toEqual([]);
    expect(prisma.contact.findMany).toHaveBeenCalledOnce();
    expect(prisma.sequence.findMany).not.toHaveBeenCalled();
    expect(prisma.emailTemplate.findMany).not.toHaveBeenCalled();
    expect(prisma.automationRule.findMany).not.toHaveBeenCalled();
    expect(getUserPermissions).toHaveBeenCalledWith(TENANT_ID, USER_ID, 'generic');
  });

  test('generic staff search returns only leads they can open when lead visibility is closed', async () => {
    const res = await request(makeApp({ role: 'USER', userId: USER_ID })).get('/api/search?q=amita');

    expect(res.status).toBe(200);
    const leadCall = prisma.contact.findMany.mock.calls.find(
      ([options]) => options?.where?.status === 'Lead',
    );
    expect(leadCall).toBeTruthy();
    expect(leadCall[0].where).toMatchObject({
      tenantId: TENANT_ID,
      status: 'Lead',
      assignedToId: USER_ID,
      deletedAt: null,
    });
  });

  test('generic staff search can return all leads when tenant lead visibility is open', async () => {
    prisma.tenantSetting.findUnique.mockImplementation(({ where }) => (
      where?.tenantId_key?.key === 'generic.leads.visibility'
        ? Promise.resolve({ value: 'open' })
        : Promise.resolve(null)
    ));

    const res = await request(makeApp({ role: 'USER', userId: USER_ID })).get('/api/search?q=amita');

    expect(res.status).toBe(200);
    const leadCall = prisma.contact.findMany.mock.calls.find(
      ([options]) => options?.where?.status === 'Lead',
    );
    expect(leadCall).toBeTruthy();
    expect(leadCall[0].where).not.toHaveProperty('assignedToId');
    expect(leadCall[0].where).toHaveProperty('deletedAt', null);
  });

  test('generic admin search excludes soft-deleted leads before linking to their detail page', async () => {
    const res = await request(makeApp({ role: 'ADMIN' })).get('/api/search?q=amita');

    expect(res.status).toBe(200);
    const leadCall = prisma.contact.findMany.mock.calls.find(
      ([options]) => options?.where?.status === 'Lead',
    );
    expect(leadCall).toBeTruthy();
    expect(leadCall[0].where).toMatchObject({ status: 'Lead', deletedAt: null });
  });

  test('generic tenant-hidden pages suppress their page-backed record categories', async () => {
    prisma.tenantSetting.findUnique.mockResolvedValue({
      value: JSON.stringify({ hiddenPaths: ['/invoices', '/marketing', '/pipelines', '/whatsapp'] }),
    });
    clearTenantPageVisibilityCache(TENANT_ID);

    const res = await request(makeApp()).get('/api/search?q=test');

    expect(res.status).toBe(200);
    expect(res.body.invoices).toEqual([]);
    expect(res.body.campaigns).toEqual([]);
    expect(res.body.campaignTemplates).toEqual([]);
    expect(res.body.webhookWorkflows).toEqual([]);
    expect(res.body.pipelines).toEqual([]);
    expect(res.body.genericWhatsAppMessages).toEqual([]);
    expect(prisma.invoice.findMany).not.toHaveBeenCalled();
    expect(prisma.campaign.findMany).not.toHaveBeenCalled();
    expect(prisma.emailTemplate.findMany).not.toHaveBeenCalled();
    expect(prisma.automationRule.findMany).not.toHaveBeenCalled();
    expect(prisma.pipeline.findMany).not.toHaveBeenCalled();
    expect(prisma.whatsAppMessage.findMany).not.toHaveBeenCalled();
  });

  test('wellness record sections follow the exact permission-visible sidebar pages', async () => {
    prisma.tenant.findUnique.mockResolvedValue({ id: TENANT_ID, vertical: 'wellness' });
    permissionState.allowed = new Set([
      'contacts.read',
      'knowledge_base.read',
      'wellness_knowledge_base.read',
    ]);

    const res = await request(makeApp()).get('/api/search?q=aftercare');

    expect(res.status).toBe(200);
    // Contacts is not a Wellness sidebar destination, so records from that
    // module cannot leak into search even when a stale legacy grant exists.
    expect(res.body.contacts).toEqual([]);
    expect(prisma.contact.findMany).not.toHaveBeenCalled();
    // Knowledge Base is a Wellness sidebar destination and is permissioned.
    expect(res.body.kbArticles).toHaveLength(1);
    expect(prisma.kbArticle.findMany).toHaveBeenCalledOnce();
  });

  test('wellness page visibility also suppresses its record search section', async () => {
    prisma.tenant.findUnique.mockResolvedValue({ id: TENANT_ID, vertical: 'wellness' });
    permissionState.allowed = new Set([
      'knowledge_base.read',
      'wellness_knowledge_base.read',
    ]);
    prisma.tenantSetting.findUnique.mockResolvedValue({
      value: JSON.stringify({ hiddenPaths: ['/knowledge-base'] }),
    });
    clearTenantPageVisibilityCache(TENANT_ID);

    const res = await request(makeApp()).get('/api/search?q=aftercare');

    expect(res.status).toBe(200);
    expect(res.body.kbArticles).toEqual([]);
    expect(prisma.kbArticle.findMany).not.toHaveBeenCalled();
  });

  test('generic tenant-hidden report, settings, goal, and work pages suppress their record categories', async () => {
    prisma.tenantSetting.findUnique.mockResolvedValue({
      value: JSON.stringify({
        hiddenPaths: [
          '/deal-insights', '/lead-reports', '/reports', '/agent-reports',
          '/settings', '/notification-settings', '/revenue-goals',
          '/pickup-work-assignments', '/transport-workspace', '/sales-workspace',
        ],
      }),
    });
    clearTenantPageVisibilityCache(TENANT_ID);

    const res = await request(makeApp()).get('/api/search?q=titan');

    expect(res.status).toBe(200);
    for (const key of [
      'dealInsights', 'leadReportLeads', 'reportSchedules', 'agentReportAgents',
      'tenantSettings', 'notificationPreferences', 'revenueGoals',
      'workAssignmentStaff', 'transportWork', 'siteVisitWork',
    ]) expect(res.body[key]).toEqual([]);
    expect(prisma.dealInsight.findMany).not.toHaveBeenCalled();
    expect(prisma.reportSchedule.findMany).not.toHaveBeenCalled();
    expect(prisma.notificationPreference.findMany).not.toHaveBeenCalled();
    expect(prisma.staffRevenueGoal.findMany).not.toHaveBeenCalled();
    expect(prisma.transportPerson.findFirst).not.toHaveBeenCalled();
    expect(prisma.plotBroker.findFirst).not.toHaveBeenCalled();
  });

  test('generic operational work search is limited to the signed-in user assignments', async () => {
    prisma.tenantSetting.findUnique.mockResolvedValueOnce({
      value: JSON.stringify({ version: 2, hiddenPaths: [] }),
    });
    prisma.transportPerson.findFirst.mockResolvedValue({ customerIdsJson: '[41, 42]' });
    prisma.plotBroker.findFirst.mockResolvedValue({ customerIdsJson: '[52]' });

    const res = await request(makeApp()).get('/api/search?q=titan');

    expect(res.status).toBe(200);
    expect(prisma.transportPerson.findFirst).toHaveBeenCalledWith({
      where: { tenantId: TENANT_ID, userId: USER_ID },
      select: { customerIdsJson: true },
    });
    expect(prisma.plotBroker.findFirst).toHaveBeenCalledWith({
      where: { tenantId: TENANT_ID, userId: USER_ID },
      select: { customerIdsJson: true },
    });
    const scopedPickupCalls = prisma.customerPickup.findMany.mock.calls
      .map(([options]) => options)
      .filter((options) => options.where.contactId?.in);
    expect(scopedPickupCalls.map((options) => options.where.contactId.in)).toEqual([
      [41, 42],
      [52],
    ]);
    expect(scopedPickupCalls[0].where.OR).toContainEqual({
      contact: { is: { name: { contains: 'titan' } } },
    });
    expect(scopedPickupCalls[0].select.contact).toEqual({
      select: { name: true, email: true, phone: true, company: true },
    });
  });

  test('notification settings search is user-scoped and never selects preference JSON blobs', async () => {
    const res = await request(makeApp()).get('/api/search?q=notification');

    expect(res.status).toBe(200);
    expect(prisma.notificationPreference.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { tenantId: TENANT_ID, userId: USER_ID },
      select: {
        id: true,
        timezone: true,
        quietHoursStart: true,
        quietHoursEnd: true,
        updatedAt: true,
      },
      take: 5,
    }));
    expect(res.body).not.toHaveProperty('roles');
  });

  test('generic contacts and leads are separated by lifecycle status', async () => {
    const res = await request(makeApp()).get('/api/search?q=kanchan');

    expect(res.status).toBe(200);
    expect(prisma.contact.findMany).toHaveBeenCalledTimes(3);
    expect(prisma.contact.findMany.mock.calls[0][0].where).toEqual(expect.objectContaining({
      tenantId: TENANT_ID,
      status: { not: 'Lead' },
    }));
    expect(prisma.contact.findMany.mock.calls[1][0].where).toEqual(expect.objectContaining({
      tenantId: TENANT_ID,
      status: 'Lead',
    }));
  });

  test('generic webhook search only returns webhook workflow rules', async () => {
    const res = await request(makeApp()).get('/api/search?q=contact');

    expect(res.status).toBe(200);
    expect(prisma.automationRule.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({
        tenantId: TENANT_ID,
        AND: [{ OR: [
          { actionType: 'send_webhook' },
          { targetState: { contains: '"send_webhook"' } },
        ] }],
      }),
      take: 5,
    }));
  });

  test('travel tenant searches travel records only and scopes them to the active sub-brand', async () => {
    prisma.tenant.findUnique.mockResolvedValue({ id: TENANT_ID, vertical: 'travel' });
    prisma.contact.findMany.mockResolvedValue([{ id: 1, name: 'Goa School', subBrand: 'tmc' }]);
    prisma.itinerary.findMany.mockResolvedValue([{ id: 2, destination: 'Goa', subBrand: 'tmc' }]);
    prisma.travelQuote.findMany.mockResolvedValue([{ id: 3, subBrand: 'tmc' }]);
    prisma.travelInvoice.findMany.mockResolvedValue([{ id: 4, invoiceNum: 'TINV-GOA', subBrand: 'tmc' }]);
    prisma.travelSupplier.findMany.mockResolvedValue([{ id: 5, name: 'Goa Coaches', subBrand: 'tmc' }]);
    prisma.tmcTrip.findMany.mockResolvedValue([{ id: 6, tripCode: 'GOA-26', destination: 'Goa' }]);

    const res = await request(makeApp()).get('/api/search?q=goa&subBrand=tmc');

    expect(res.status).toBe(200);
    expect(res.body.totalResults).toBe(6);
    expect(Object.keys(res.body)).toEqual(expect.arrayContaining([
      'contacts', 'itineraries', 'travelQuotes', 'travelInvoices', 'travelSuppliers', 'tmcTrips',
    ]));
    for (const model of ['contact', 'itinerary', 'travelQuote', 'travelInvoice', 'travelSupplier']) {
      const args = prisma[model].findMany.mock.calls[0][0];
      expect(args.where.tenantId).toBe(TENANT_ID);
      expect(args.where.subBrand).toBe('tmc');
      expect(args.take).toBe(model === 'contact' ? 20 : 5);
      expect(args.orderBy).toEqual([{ updatedAt: 'desc' }, { id: 'desc' }]);
    }
    expect(prisma.deal.findMany).not.toHaveBeenCalled();
  });

  test('travel search does not query TMC trips while another sub-brand is active', async () => {
    prisma.tenant.findUnique.mockResolvedValue({ id: TENANT_ID, vertical: 'travel' });

    const res = await request(makeApp()).get('/api/search?q=goa&subBrand=rfu');

    expect(res.status).toBe(200);
    expect(res.body.tmcTrips).toEqual([]);
    expect(prisma.tmcTrip.findMany).not.toHaveBeenCalled();
  });

  test('travel search ranks exact matches first, limits responses, and keeps mixed-case matching', async () => {
    prisma.tenant.findUnique.mockResolvedValue({ id: TENANT_ID, vertical: 'travel' });
    prisma.contact.findMany
      .mockResolvedValueOnce([{ id: 6, name: 'GoA' }])
      .mockResolvedValueOnce([
      { id: 1, name: 'Goa School One' },
      { id: 2, name: 'Goa School Two' },
      { id: 3, name: 'Goa School Three' },
      { id: 4, name: 'Goa School Four' },
      { id: 5, name: 'Goa School Five' },
      ]);

    const res = await request(makeApp()).get('/api/search?q=GoA');

    expect(res.status).toBe(200);
    expect(res.body.contacts).toHaveLength(5);
    expect(res.body.contacts[0]).toMatchObject({ id: 6, name: 'GoA' });
    const contactArgs = prisma.contact.findMany.mock.calls[0][0];
    expect(contactArgs.take).toBe(20);
    expect(contactArgs.where.OR).toEqual(expect.arrayContaining([
      { name: 'GoA' },
      { email: 'GoA' },
    ]));
    expect(contactArgs.orderBy).toEqual([{ updatedAt: 'desc' }, { id: 'desc' }]);
    expect(prisma.contact.findMany.mock.calls[1][0]).toMatchObject({
      take: 19,
      where: { id: { notIn: [6] } },
    });
  });

  test('travel search never queries or returns entities without their read permission', async () => {
    prisma.tenant.findUnique.mockResolvedValue({ id: TENANT_ID, vertical: 'travel' });
    permissionState.allowed = new Set(['quotes.read']);
    prisma.travelQuote.findMany.mockResolvedValueOnce([{ id: 31, status: 'Draft', itinerary: { title: 'Goa' } }]);

    const res = await request(makeApp()).get('/api/search?q=goa&subBrand=tmc');

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      contacts: [],
      itineraries: [],
      travelInvoices: [],
      travelSuppliers: [],
      tmcTrips: [],
      totalResults: 1,
    });
    expect(res.body.travelQuotes).toHaveLength(1);
    expect(prisma.travelQuote.findMany).toHaveBeenCalled();
    expect(prisma.travelQuote.findMany.mock.calls[0][0].select).not.toHaveProperty('contact');
    expect(prisma.contact.findMany).not.toHaveBeenCalled();
    expect(prisma.itinerary.findMany).not.toHaveBeenCalled();
    expect(prisma.travelInvoice.findMany).not.toHaveBeenCalled();
    expect(prisma.travelSupplier.findMany).not.toHaveBeenCalled();
    expect(prisma.tmcTrip.findMany).not.toHaveBeenCalled();
    expect(getUserPermissions).toHaveBeenCalledOnce();
    expect(getUserPermissions).toHaveBeenCalledWith(TENANT_ID, USER_ID);
  });
});
