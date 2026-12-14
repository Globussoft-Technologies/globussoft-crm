import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const source = (name) => readFileSync(resolve(process.cwd(), `src/pages/${name}.jsx`), 'utf8');

describe('Generic CRM page header descriptions', () => {
  it.each([
    ['LiveChat', 'Real-time visitor conversations'],
    ['Quotes', 'Create, organize, and track professional customer quotes from one workspace.'],
    ['Invoices', 'Create, track, and manage all invoices across your accounts.'],
    ['Expenses', 'Track, approve, and reimburse team expenses.'],
    ['Payments', 'Customer payment UI is implemented at the invoice level'],
    ['PlotPayouts', 'Set plot collection thresholds, assign commission rules'],
    ['AgentReports', 'Performance analytics by sales agent'],
    ['RevenueGoals', 'Per-staff revenue targets. Achievement is computed live from completed sales.'],
    ['SalesTeams', 'Teams help you bring all team members together.'],
    ['Staff', 'Manage team members, roles, and access levels.'],
    ['RolesAdmin', 'Manage RBAC roles and their permission grants for this tenant.'],
    ['Territories', 'Define geographic territories and assign sales teams.'],
    ['PickupPlotInventory', 'Track the availability, area, price, and location of plots and sites.'],
    ['PickupInventory', 'Track pickup-address capacity, assignments, dates, and map locations.'],
    ['PickupCustomers', 'Select a customer to review their plot, deposit, and installment details.'],
    ['BillingPersons', 'Create billing logins and manage the people responsible for invoices and payments.'],
    ['PickupPlotWorkAssignments', 'Give staff Transport, Site Visit, or Billing work'],
    ['AuditLog', 'Tenant-wide activity history. Admin only.'],
    ['Privacy', 'Manage your personal data, exercise your GDPR rights'],
    ['Currencies', 'Manage currencies, FX rates, and per-deal currency conversion'],
    ['Sandbox', 'Capture, restore, and reset tenant data safely.'],
    ['CustomObjects', 'Visually prototype custom SQL-level CRM schema objects'],
    ['Zapier', 'Connect Globussoft CRM to 6,000+ apps'],
    ['Developer', 'REST Extensibility, Bearer API Keys, and Outbound Webhook Streams.'],
    ['Settings', 'Manage team members, roles, and administrative security.'],
  ])('%s uses the shared white page-header tooltip for "%s"', (page, description) => {
    const pageSource = source(page);

    expect(pageSource).toMatch(/import PageHeaderInfo from ["']\.\.\/components\/PageHeaderInfo["']/);
    expect(pageSource).toContain('<PageHeaderInfo');
    expect(pageSource).toContain(description);
  });

  it('uses tooltip mode for the generic Import / Export page header', () => {
    expect(source('DataImportExport')).toContain('descriptionTooltip={isGeneric}');
  });

  it('uses the shared tooltip on the generic Embed Allowlist page', () => {
    const pageSource = readFileSync(resolve(process.cwd(), 'src/pages/admin/EmbedAllowlist.jsx'), 'utf8');
    expect(pageSource).toContain('PageHeaderInfo');
    expect(pageSource).toContain('Which partner websites are allowed to iframe-embed your CRM widgets.');
  });

  it.each([
    ['PickupPlotPeopleDirectory', 'Add drivers and transport contacts'],
    ['PickupPlotPeopleDirectory', 'Maintain sales executive contacts'],
    ['TransportDriverWorkspace', 'Manage assigned pickup and drop-off trips.'],
    ['BrokerCustomerWorkspace', 'Manage customer visits, attendance, and plot selection.'],
  ])('%s exposes "%s" through the shared tooltip', (component, description) => {
    const componentSource = readFileSync(resolve(process.cwd(), `src/components/${component}.jsx`), 'utf8');
    expect(componentSource).toContain('PageHeaderInfo');
    expect(componentSource).toContain(description);
  });

  it('keeps multi-vertical descriptions inline outside generic CRM', () => {
    expect(source('LiveChat')).toMatch(/!isGeneric\s*&&[\s\S]*Real-time visitor conversations/);
    expect(source('Invoices')).toMatch(/!isGeneric\s*&&[\s\S]*Create, track, and manage all invoices/);
    expect(source('Expenses')).toMatch(/!isGeneric\s*&&[\s\S]*Track, approve, and reimburse team expenses/);
    expect(source('Payments')).toMatch(/!isGenericCrm[\s\S]*finance-page__subtitle/);
    expect(source('RevenueGoals')).toMatch(/!isGeneric[\s\S]*Per-staff revenue targets/);
    expect(source('Staff')).toMatch(/!isGeneric[\s\S]*Manage team members, roles, and access levels/);
    expect(source('RolesAdmin')).toMatch(/tenantVertical !== 'generic'[\s\S]*Manage RBAC roles/);
    expect(source('Territories')).toMatch(/!isGeneric[\s\S]*Define geographic territories/);
    expect(source('PickupPlotInventory')).toMatch(/!isGeneric[\s\S]*Track the availability/);
  });
});
