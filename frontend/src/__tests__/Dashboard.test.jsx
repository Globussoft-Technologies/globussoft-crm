// Use the shared contexts without importing the application's route tree.
vi.mock('../App', () => import('../appContexts'));

/**
 * Dashboard.test.jsx — vitest coverage for the generic Dashboard KPI tiles.
 *
 * #567: pre-fix the page reduced over /api/deals?limit=100 to compute
 * Closed Revenue / Expected Revenue / Total Deals, so on tenants with > 100
 * deals (5,381 on demo, 375 won, $5B aggregate) the newest-100 window often
 * contained 0 won deals → "Closed Revenue $0" permanently. The fix routes
 * KPI numbers through /api/deals/stats (server-side full-population
 * aggregates) and keeps /api/deals?limit=10 only for the Recent Deals
 * widget. These tests pin that contract:
 *
 *  - Remaining KPI tiles use full-population aggregates, not paginated lists.
 *  - Retired KPIs stay absent from Generic default/custom layouts and pickers.
 *  - Travel and Wellness keep their existing overview metrics.
 *  - Recent Deals reads from a separate /api/deals?limit=10 fetchApi call.
 *  - Regression pin: zero deal counts render "0", without NaN.
 */
import React from 'react';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

// Mock fetchApi BEFORE importing the component
vi.mock('../utils/api', () => ({
  fetchApi: vi.fn(),
}));

// Recharts ResponsiveContainer needs a layout it can't get in jsdom; stub it
vi.mock('recharts', async () => {
  const actual = await vi.importActual('recharts');
  return {
    ...actual,
    ResponsiveContainer: ({ children }) => <div data-testid="rc">{children}</div>,
  };
});

import { fetchApi } from '../utils/api';
import Dashboard, { DashboardLeadsBySalesOwner, normalizeDashboardPipelineStageKey } from '../pages/Dashboard';
import { orderDashboardItems } from '../utils/dashboardLayout';
import { AuthContext } from '../App';

// Force USD locale so formatMoney output is stable regardless of host
// localStorage state. Other suites may have written 'tenant' to localStorage
// (the OwnerDashboard suite seeds wellness/INR), which would otherwise leak
// across files because vitest reuses the jsdom global per worker.
beforeEach(() => {
  try {
    localStorage.setItem('tenant', JSON.stringify({ defaultCurrency: 'USD', locale: 'en-US' }));
  } catch {
    /* ignore — some test envs disable localStorage */
  }
});

// These suite-level tests pin the ADMIN variant of the Dashboard (Closed
// deal summaries and Recent Deals — the org-wide view). The page
// now branches its labels + widgets on `user.role` from AuthContext, so
// we wrap with a Provider that supplies an ADMIN user. Pre-fix this suite
// silently relied on the Dashboard's role-fallback defaulting to ADMIN —
// that fallback was changed to 'USER' (least-privilege) after a security
// review, so explicit ADMIN context is now required for these assertions.
function renderDashboard(userOverride, initialEntry = '/dashboard') {
  const authValue = { user: { id: 1, role: 'ADMIN', email: 'admin@test.com' }, ...(userOverride || {}) };
  return render(
    <AuthContext.Provider value={authValue}>
      <MemoryRouter initialEntries={[initialEntry]}>
        <Dashboard />
      </MemoryRouter>
    </AuthContext.Provider>
  );
}

describe('<Dashboard />', () => {
  it('updates the Total Deals tooltip when its initial zero is replaced by the loaded value', async () => {
    const storageKey = 'generic-dashboard-customization:99988:1';
    const widgets = [{ widgetKey: 'generic-total-deals', position: 0, isEnabled: true, datePresets: ['all'] }];
    localStorage.setItem(storageKey, JSON.stringify(widgets));
    localStorage.setItem(`${storageKey}:view-mode`, 'custom');
    let finishStats;
    const pendingStats = new Promise((resolveStats) => { finishStats = resolveStats; });
    fetchApi.mockImplementation((url) => {
      if (url === '/api/widgets/me') return Promise.resolve({ role: { id: 1, key: 'ADMIN' }, widgets, permittedWidgets: [{ key: 'generic-total-deals', title: 'Total Deals' }] });
      if (url.startsWith('/api/deals/stats')) return pendingStats;
      return Promise.resolve([]);
    });
    const { unmount } = renderDashboard({ tenant: { id: 99988, vertical: 'generic' } });
    try {
      const heading = await screen.findByText('Total Deals');
      const card = heading.closest('.card');
      const value = card.querySelector('h2');
      await waitFor(() => expect(value).toHaveAttribute('data-tooltip', '0'));
      finishStats({ totalDeals: 8 });
      await waitFor(() => expect(value).toHaveTextContent(/^8$/));
      expect(value).toHaveAttribute('data-tooltip', '8');
      expect(value).not.toHaveAttribute('title');
    } finally {
      unmount();
      localStorage.removeItem(storageKey);
      localStorage.removeItem(`${storageKey}:view-mode`);
    }
  });

  it.each(['default', 'custom'])('removes retired cards from %s layouts, saved drafts, and customization', async (mode) => {
    const retired = [
      { key: 'generic-expected-revenue', title: 'Expected Revenue' },
      { key: 'generic-total-contacts', title: 'Total Contacts' },
      { key: 'generic-conversion-rate', title: 'Conversion Rate' },
    ];
    const catalog = [...retired, { key: 'generic-total-deals', title: 'Total Deals' }];
    const storageKey = 'generic-dashboard-customization:987:1';
    const widgets = catalog.map((item, position) => ({ widgetKey: item.key, position, isEnabled: true, datePresets: ['all'] }));
    localStorage.setItem(storageKey, JSON.stringify(widgets));
    localStorage.setItem(`${storageKey}:view-mode`, mode);
    fetchApi.mockImplementation((url) => {
      if (url === '/api/widgets/me') return Promise.resolve({ role: { id: 1, key: 'ADMIN' }, widgets, permittedWidgets: catalog });
      if (url.startsWith('/api/deals/stats')) return Promise.resolve({ totalDeals: 8 });
      return Promise.resolve([]);
    });
    const { unmount } = renderDashboard({ tenant: { id: 987, vertical: 'generic' } });
    try {
      expect(await screen.findByText('Total Deals')).toBeInTheDocument();
      for (const widget of retired) expect(screen.queryByText(widget.title)).not.toBeInTheDocument();
      fireEvent.click(screen.getByRole('button', { name: 'Customize layout' }));
      fireEvent.click(await screen.findByRole('button', { name: 'Edit layout' }));
      fireEvent.click(screen.getByRole('button', { name: 'Customize widgets' }));
      const dialog = await screen.findByRole('dialog', { name: 'Customize Dashboard' });
      expect(within(dialog).getByText('Total Deals')).toBeInTheDocument();
      for (const widget of retired) expect(within(dialog).queryByText(widget.title)).not.toBeInTheDocument();
      expect(JSON.parse(localStorage.getItem(storageKey)).map(widget => widget.widgetKey)).toEqual(['generic-total-deals']);
    } finally {
      unmount();
      localStorage.removeItem(storageKey);
      localStorage.removeItem(`${storageKey}:view-mode`);
    }
  });

  it('normalizes New stage labels to the stats API new-lead bucket', () => {
    expect(normalizeDashboardPipelineStageKey('New')).toBe('new-lead');
    expect(normalizeDashboardPipelineStageKey('new-lead')).toBe('new-lead');
    expect(normalizeDashboardPipelineStageKey('New Deal')).toBe('new-lead');
  });

  it.each(['wellness', 'travel'])('preserves the existing %s overview metrics', async (vertical) => {
    fetchApi.mockImplementation((url) => {
      if (url.startsWith('/api/deals/stats')) return Promise.resolve({ totalDeals: 4, wonCount: 1, expectedValue: 1800 });
      if (url.startsWith('/api/contacts?count=1')) return Promise.resolve({ total: 17 });
      return Promise.resolve([]);
    });
    renderDashboard({ tenant: { id: 988, vertical, defaultCurrency: 'USD' } });
    await waitFor(() => expect(screen.getByText('Total Contacts').closest('.card')).toHaveTextContent('17'));
    expect(screen.getByText('Expected Revenue').closest('.card')).toHaveTextContent('$1.8K');
    expect(screen.getByText('Conversion Rate').closest('.card')).toHaveTextContent('25.0%');
  });

  beforeEach(() => {
    fetchApi.mockReset();
    fetchApi.mockResolvedValue([]);
    sessionStorage.clear();
  });

  it('renders sales-owner lead counts and navigates with the owner filter', () => {
    const navigate = vi.fn();
    render(<DashboardLeadsBySalesOwner rows={[
      { ownerId: 7, name: 'Priya Sharma', email: 'priya@example.com', total: 4, connected: 2, left: 2 },
    ]} navigate={navigate} />);

    expect(screen.getByText('Leads by Sales Owner')).toBeInTheDocument();
    expect(screen.getByText('Priya Sharma')).toBeInTheDocument();
    expect(screen.getByText('priya@example.com')).toBeInTheDocument();
    expect(screen.getByRole('region', { name: 'Leads by Sales Owner' })).toHaveClass('dashboard-lead-widget');
    const ownerRow = screen.getByRole('button', { name: 'Filter leads for Priya Sharma' });
    expect(ownerRow).toHaveTextContent('4');
    expect(ownerRow).toHaveTextContent('2');
    const emailText = screen.getByText('priya@example.com');
    vi.spyOn(emailText, 'getBoundingClientRect').mockReturnValue({ left: 10, right: 160, top: 10, bottom: 30, height: 20 });
    fireEvent.pointerEnter(emailText, { clientX: 20, clientY: 20 });
    expect(screen.getByRole('tooltip')).toHaveTextContent('priya@example.com');
    fireEvent.click(ownerRow);
    expect(navigate).toHaveBeenCalledWith('/leads?assignee=7');
    fireEvent.click(screen.getByRole('button', { name: 'View leads for Priya Sharma' }));
    expect(navigate).toHaveBeenCalledWith('/leads?assignee=7');
  });

  it('consistently triggers sales-owner lead tooltips on every heading and value, only over text', () => {
    const navigate = vi.fn();
    render(<DashboardLeadsBySalesOwner rows={[
      { ownerId: 7, name: 'Priya Sharma', email: 'priya@example.com', total: 4, connected: 3, left: 1 },
    ]} navigate={navigate} />);
    const targets = Array.from(document.querySelectorAll('.dashboard-leads-by-owner-tooltip-target'));
    expect(targets).toHaveLength(10);
    for (const target of targets) vi.spyOn(target, 'getBoundingClientRect').mockReturnValue({ left: 100, right: 300, top: 100, bottom: 120, height: 20 });
    const rangeSpy = vi.spyOn(document, 'createRange').mockImplementation(() => ({
      selectNodeContents: vi.fn(),
      getClientRects: () => [{ left: 100, right: 160, top: 104, bottom: 116 }],
    }));
    try {
      for (const target of targets) {
        for (let repeat = 0; repeat < 2; repeat += 1) {
          fireEvent.pointerEnter(target, { clientX: 120, clientY: 110 });
          expect(screen.getByRole('tooltip')).toHaveTextContent(target.textContent);
          fireEvent.pointerLeave(target);
          expect(screen.queryByRole('tooltip')).toBeNull();
          fireEvent.mouseEnter(target, { clientX: 250, clientY: 110 });
          expect(screen.queryByRole('tooltip')).toBeNull();
          fireEvent.mouseMove(target, { clientX: 120, clientY: 110 });
          expect(screen.getByRole('tooltip')).toHaveTextContent(target.textContent);
          fireEvent.mouseMove(target, { clientX: 250, clientY: 110 });
          expect(screen.queryByRole('tooltip')).toBeNull();
        }
        fireEvent.pointerEnter(target, { clientX: 120, clientY: 110 });
        fireEvent.scroll(window);
        expect(screen.queryByRole('tooltip')).toBeNull();
      }
      fireEvent.mouseEnter(targets[0], { clientX: 120, clientY: 110 });
      fireEvent.mouseMove(document.body, { clientX: 500, clientY: 400 });
      expect(screen.queryByRole('tooltip')).toBeNull();
      const row = screen.getByRole('button', { name: 'Filter leads for Priya Sharma' });
      fireEvent.click(row);
      fireEvent.keyDown(row, { key: 'Enter' });
      fireEvent.keyDown(row, { key: ' ' });
      fireEvent.click(screen.getByRole('button', { name: 'View leads for Priya Sharma' }));
      expect(navigate).toHaveBeenCalledTimes(4);
      expect(navigate.mock.calls.every(([path]) => path === '/leads?assignee=7')).toBe(true);
    } finally {
      rangeSpy.mockRestore();
    }
  });

  it('shows an empty state when no sales-owner lead rows exist', () => {
    render(<DashboardLeadsBySalesOwner rows={[]} navigate={vi.fn()} />);
    expect(screen.getByText('No leads by sales owner.')).toBeInTheDocument();
  });

  it('omits unassigned leads from the sales-owner card', () => {
    render(<DashboardLeadsBySalesOwner rows={[
      { ownerId: null, name: 'Unassigned', email: null, total: 3, connected: 1, left: 2 },
      { ownerId: 7, name: 'Priya Sharma', email: 'priya@example.com', total: 4, connected: 2, left: 2 },
    ]} navigate={vi.fn()} />);

    expect(screen.queryByText('Unassigned')).not.toBeInTheDocument();
    expect(screen.getByText('Priya Sharma')).toBeInTheDocument();
  });

  it('keeps saved dashboard cards ahead of cards added during refresh hydration', () => {
    const cards = [
      React.createElement('div', { key: 'card-a' }),
      React.createElement('div', { key: 'card-b' }),
      React.createElement('div', { key: 'card-c' }),
    ];

    expect(orderDashboardItems(cards, ['card-b', 'card-a'])).toEqual([
      cards[1],
      cards[0],
      cards[2],
    ]);
  });

  it('persists the saved grid column count so refresh keeps the same row geometry', () => {
    const source = readFileSync(resolve(__dirname, '../pages/Dashboard.jsx'), 'utf8');
    expect(source).toMatch(/gridColumns/);
    expect(source).toMatch(/data-saved-columns=\{savedGridColumnCount/);
    expect(source).toMatch(/onLayoutChange\(\{ order: orderedKeys, sizes: resizedCards, gridColumns/);
    expect(source).toMatch(/grid-columns:v1/);
  });

  it('does not render the dashboard View Reports header CTA', () => {
    const source = readFileSync(resolve(__dirname, '../pages/Dashboard.jsx'), 'utf8');
    expect(source).not.toMatch(/ctaLabel|ctaPath|View Reports/);
  });

  it('keeps dashboard layout controls compact', () => {
    const css = readFileSync(resolve(__dirname, '../pages/Dashboard.css'), 'utf8');
    expect(css).toMatch(/dashboard-header-actions[\s\S]*height:\s*32px !important/);
    expect(css).toMatch(/dashboard-layout-mode-toggle[\s\S]*width:\s*300px !important/);
    expect(css).toMatch(/dashboard-layout-mode-toggle > button[\s\S]*width:\s*50% !important/);
    expect(css).toMatch(/dashboard-layout-mode-toggle \.btn-secondary[\s\S]*font-size:\s*12px/);
    expect(css).toMatch(/dashboard-layout-mode-toggle > button:nth-child\(2\)::after[\s\S]*content:\s*'▦'/);
  });

  it('shows the layout toggle only outside customize mode', () => {
    const source = readFileSync(resolve(__dirname, '../pages/Dashboard.jsx'), 'utf8');
    expect(source).toMatch(/!isLayoutEditing[\s\S]*dashboard-layout-mode-toggle/);
    expect(source).toMatch(/isLayoutEditing && <DashboardActionButton[^>]+aria-label="Customize widgets"[^>]+tooltip="Customize widgets"/);
    expect(source).toMatch(/isLayoutEditing && <DashboardActionButton[^>]+aria-label=\{customSaving \? 'Saving layout' : 'Save layout'\}[^>]+tooltip=\{customSaving \? 'Saving layout' : 'Save layout'\}/);
    expect(source).toMatch(/isLayoutEditing && <DashboardActionButton[^>]+aria-label="Cancel"[^>]+tooltip="Cancel"/);
  });

  it('uses deterministic dense placement on large Generic CRM layouts', () => {
    const css = readFileSync(resolve(__dirname, '../pages/Dashboard.css'), 'utf8');
    expect(css).toMatch(/@media \(min-width: 1401px\)[\s\S]*dashboard-masonry-grid[\s\S]*grid-auto-flow:\s*dense !important/);
    expect(css).toMatch(/@media \(min-width: 1401px\)[\s\S]*dashboard-masonry-grid[\s\S]*grid-auto-rows:\s*1px !important/);
    expect(css).toMatch(/@media \(min-width: 1401px\)[\s\S]*dashboard-masonry-grid > \[data-dashboard-card\][\s\S]*grid-row:\s*var\(--dashboard-row-span/);
  });

  it('renders injected resize handles inside comparison cards', () => {
    const source = readFileSync(resolve(__dirname, '../pages/Dashboard.jsx'), 'utf8');
    expect(source).toMatch(/function DashboardBreakdownComparisonCard\(\{[^}]*children[^}]*\}/s);
    expect(source).toMatch(/dashboard-comparison-chart[\s\S]*\{children\}/);
    expect(source).toMatch(/style=\{\{\s*\.\.\.cardProps\.style/);
  });

  it('lets status chart content fill a taller resized card', () => {
    const source = readFileSync(resolve(__dirname, '../pages/Dashboard.jsx'), 'utf8');
    const columnsBlock = source.match(/if \(variant === 'columns'\)[\s\S]*?if \(variant === 'funnel'/)?.[0] || '';
    expect(columnsBlock).toMatch(/flex: ['"]1 1 auto['"]/);
    expect(columnsBlock).toMatch(/minHeight: 120/);
    expect(columnsBlock).not.toMatch(/flex: 1, minHeight: 105, height: '100%'/);
    expect(columnsBlock).not.toMatch(/height: 105/);
    expect(columnsBlock).not.toMatch(/\* 58/);
  });

  it('measures the natural card height so resized cards can shrink again', () => {
    const source = readFileSync(resolve(__dirname, '../pages/Dashboard.jsx'), 'utf8');
    expect(source).toMatch(/card\.style\.height = 'auto'/);
    expect(source).toMatch(/const minimumHeight = Math\.max\(110, card\.scrollHeight\)/);
    expect(source).toMatch(/card\.style\.height = originalHeight/);
  });

  it('scales status bars from the resized chart height', () => {
    const source = readFileSync(resolve(__dirname, '../pages/Dashboard.jsx'), 'utf8');
    expect(source).toMatch(/columnsHeight/);
    expect(source).toMatch(/new ResizeObserver/);
    expect(source).toMatch(/columnsHeight - 70/);
    expect(source).toMatch(/flexDirection: 'column'/);
    expect(source).toMatch(/justifyContent: 'flex-end'/);
  });

  it('lets the status chart grow with a taller resized card', () => {
    const source = readFileSync(resolve(__dirname, '../pages/Dashboard.jsx'), 'utf8');
    expect(source).not.toMatch(/const maximumHeight = compact \? 140 : 220/);
    expect(source).toMatch(/setColumnsHeight\(Math\.max\(compact \? 125 : 105, Math\.floor\(measuredHeight\)\)\)/);
  });

  it('keeps the resize-corner decoration visible for Generic CRM cards', () => {
    const css = readFileSync(resolve(__dirname, '../pages/Dashboard.css'), 'utf8');
    expect(css).not.toMatch(/body\[data-vertical="generic"\] \.dashboard-page \.dashboard-card-resize-handle::before,[\s\S]*display:\s*none/);
    expect(css).toMatch(/\.dashboard-card-resize-handle::before,[\s\S]*\.dashboard-card-resize-handle::after/);
  });

  it('removes the card shadow only from Generic CRM dashboard cards', () => {
    const css = readFileSync(resolve(__dirname, '../pages/Dashboard.css'), 'utf8');
    expect(css).toMatch(/body\[data-vertical="generic"\] \.dashboard-page \.dashboard-masonry-grid > \[data-dashboard-card\][\s\S]*box-shadow:\s*none !important/);
    expect(css).toMatch(/body\[data-vertical="generic"\] \.dashboard-page \.dashboard-masonry-grid > a\[data-dashboard-card\] > \.card/);
  });

  it('uses a compact KPI row and full-width widgets on narrow Generic CRM screens', () => {
    const css = readFileSync(resolve(__dirname, '../pages/Dashboard.css'), 'utf8');
    expect(css).toMatch(/@media \(min-width: 901px\) and \(max-width: 1400px\)[\s\S]*body\[data-vertical="generic"\][\s\S]*dashboard-masonry-grid[\s\S]*grid-template-columns:\s*repeat\(3/);
    expect(css).toMatch(/body\[data-vertical="generic"\][\s\S]*dashboard-masonry-grid[\s\S]*grid-column:\s*1 \/ -1 !important/);
    expect(css).toMatch(/body\[data-vertical="generic"\][\s\S]*dashboard-kpi-tile[\s\S]*grid-column:\s*span 1 !important/);
  });

  it('responds to the dashboard container width so saved cards cannot overlap', () => {
    const css = readFileSync(resolve(__dirname, '../pages/Dashboard.css'), 'utf8');
    expect(css).toMatch(/@container dashboard \(max-width: 1200px\)[\s\S]*grid-template-columns:\s*repeat\(3/);
    expect(css).toMatch(/@container dashboard \(max-width: 1200px\)[\s\S]*grid-column:\s*auto !important/);
    expect(css).toMatch(/@container dashboard \(max-width: 1200px\)[\s\S]*dashboard-pipeline-card[\s\S]*grid-column:\s*span 2 !important/);
    expect(css).toMatch(/@container dashboard \(max-width: 1200px\)[\s\S]*width:\s*min\(var\(--dashboard-card-width, 100%\), 100%\) !important/);
    expect(css).toMatch(/@container dashboard \(max-width: 1500px\)[\s\S]*height:\s*auto !important/);
    expect(css).toMatch(/@container dashboard \(max-width: 900px\)[\s\S]*grid-template-columns:\s*minmax\(0, 1fr\)/);
    expect(css).toMatch(/@container dashboard \(max-width: 1200px\)[\s\S]*height:\s*auto !important/);
  });

  it('allows Generic CRM cards to shrink below the desktop resize minimum', () => {
    const source = readFileSync(resolve(__dirname, '../pages/Dashboard.jsx'), 'utf8');
    const css = readFileSync(resolve(__dirname, '../pages/Dashboard.css'), 'utf8');
    expect(source).toMatch(/const minimumWidth = Math\.min\(180, Math\.round\(availableGridWidth\)\)/);
    expect(css).toMatch(/@container dashboard \(max-width: 1500px\)[\s\S]*grid-column:\s*auto !important/);
    expect(css).toMatch(/@container dashboard \(max-width: 900px\)[\s\S]*min-width:\s*0 !important/);
  });

  it('keeps status labels inside their individual columns', () => {
    const source = readFileSync(resolve(__dirname, '../pages/Dashboard.jsx'), 'utf8');
    const columnsBlock = source.match(/if \(variant === 'columns'\)[\s\S]*?if \(variant === 'funnel'/)?.[0] || '';
    expect(columnsBlock).toMatch(/dashboard-bar-column/);
    expect(columnsBlock).toMatch(/whiteSpace: 'nowrap'/);
    expect(columnsBlock).toMatch(/textOverflow: 'ellipsis'/);
  });

  it('reserves responsive space for bar-chart category labels', () => {
    const source = readFileSync(resolve(__dirname, '../pages/Dashboard.jsx'), 'utf8');
    const columnsBlock = source.match(/if \(variant === 'columns'\)[\s\S]*?if \(variant === 'funnel'/)?.[0] || '';
    const funnelBlock = source.match(/if \(variant === 'funnel'\)[\s\S]*?if \(variant === 'customer'/)?.[0] || '';
    const css = readFileSync(resolve(__dirname, '../pages/Dashboard.css'), 'utf8');

    expect(columnsBlock).toMatch(/display: 'flex', flexDirection: 'column'/);
    expect(columnsBlock).toMatch(/flex: '0 1 clamp\(24px, 18%, 36px\)/);
    expect(funnelBlock).toMatch(/width: 'clamp\(64px, 30%, 140px\)'/);
    expect(funnelBlock).toMatch(/flex: 1, display: 'flex'/);
    expect(css).toMatch(/dashboard-status-card \.dashboard-bar-column[\s\S]*display: flex !important/);
    expect(css).toMatch(/dashboard-status-card \.dashboard-bar-list-label[\s\S]*flex: 0 1 clamp\(24px, 18%, 36px\) !important/);
  });

  it('keeps medium labels and counts readable and links labels to filtered leads', () => {
    const source = readFileSync(resolve(__dirname, '../pages/Dashboard.jsx'), 'utf8');
    const css = readFileSync(resolve(__dirname, '../pages/Dashboard.css'), 'utf8');
    expect(source).toMatch(/Filter mediums/);
    expect(source).toMatch(/SlidersHorizontal/);
    expect(source).toMatch(/type="checkbox"/);
    expect(source).toMatch(/dashboard-medium-row/);
    expect(source).toMatch(/navigate\(leadsPathForMedium/);
    expect(source).toMatch(/leadsPathForMedium\(label\)/);
    expect(source).toMatch(/Leads by Form/);
    expect(source).toMatch(/leadsPathForWebForm/);
    expect(source).toMatch(/Recent Leads/);
    expect(source).toMatch(/ContactDetailsDrawer/);
    expect(source).toMatch(/ContactDetailsDrawer contact=\{selectedLead\} hideSeeAllDetails hideActions/);
    expect(source).toMatch(/recentLeads/);
    expect(source).toMatch(/key === 'recentLeads' \? rows\.length > 0/);
    expect(source).toMatch(/Number of recent leads to show/);
    expect(source).toMatch(/\[5, 10, 15\]/);
    expect(source).toMatch(/return `\/leads\?page=1&limit=10&medium=\$\{encodeURIComponent\(label\)\}&filters=/);
    expect(source).toMatch(/DashboardMediumList rows=\{dashboardRowsForPreset/);
    expect(source).toMatch(/filter-values\/medium\?status=Lead/);
    expect(css).toMatch(/dashboard-medium-row[\s\S]*grid-template-columns/);
    expect(css).toMatch(/dashboard-medium-row-count[\s\S]*flex-shrink:\s*0/);
    expect(source).not.toMatch(/dashboard-medium-row-track/);
    expect(css).not.toMatch(/dashboard-medium-row-track|dashboard-medium-row-bar/);
    expect(css).toMatch(/dashboard-medium-row[\s\S]*background: rgba\(139, 92, 246, 0\.08\)/);
    expect(css).toMatch(/dashboard-medium-row-label[\s\S]*font-weight: 600/);
    expect(css).toMatch(/dashboard-medium-filter-menu[\s\S]*z-index: 100/);
    expect(css).toMatch(/dashboard-medium-filter-menu[\s\S]*background: #fff !important/);
    expect(css).toMatch(/dashboard-medium-filter-menu[\s\S]*opacity: 1 !important/);
  });

  it('keeps web-form labels stable while hovering them', () => {
    const source = readFileSync(resolve(__dirname, '../pages/Dashboard.jsx'), 'utf8');
    const css = readFileSync(resolve(__dirname, '../pages/Dashboard.css'), 'utf8');
    expect(source).toMatch(/dashboard-medium-row-label" title=\{label\}/);
    expect(source).toMatch(/dashboard-medium-row-label" title=\{label\} aria-label=\{`View leads from \$\{label\}`\}/);
    expect(source).toMatch(/DashboardWebFormList rows=\{leadWebForms\} navigate=\{navigate\} generic/);
    expect(source).toMatch(/DashboardScrollHint className="dashboard-medium-list dashboard-medium-list-scroll"/);
    const webFormStart = source.indexOf('function DashboardWebFormList');
    const webFormEnd = source.indexOf('function DashboardRecentLeads', webFormStart);
    const webFormBlock = source.slice(webFormStart, webFormEnd);
    expect(webFormBlock).toMatch(/DashboardScrollHint/);
    expect(css).toMatch(/body\[data-vertical="generic"\] \.dashboard-page \.dashboard-web-form-card \.dashboard-medium-list-scroll[\s\S]*overscroll-behavior: contain/);
    expect(css).toMatch(/body\[data-vertical="generic"\] \.dashboard-page \.dashboard-web-form-card::before[\s\S]*display: none !important/);
    expect(css).toMatch(/body\[data-vertical="generic"\] \.dashboard-page \.dashboard-web-form-card:hover[\s\S]*box-shadow: none !important/);
    expect(css).toMatch(/\.dashboard-page \.dashboard-default-medium-panel:hover[\s\S]*box-shadow: none !important/);
    expect(css).toMatch(/\.dashboard-page \.dashboard-default-medium-panel \.dashboard-medium-row[\s\S]*width: 100%/);
    expect(css).toMatch(/\.dashboard-medium-list-scroll[\s\S]*scrollbar-gutter: auto[\s\S]*scrollbar-width: none/);
  });

  it.each(['Form', 'Medium'])('keeps %s label tooltips outside the scroller and anchors the hint to its viewport', async (kind) => {
    fetchApi.mockImplementation((url) => {
      if (url.startsWith('/api/lead-reports/overview')) return Promise.resolve({
        byWebForm: [{ label: 'Priya enquiry', value: 3 }, { label: 'Arjun enquiry', value: 2 }],
        byMedium: [{ label: 'Priya campaign', value: 3 }, { label: 'Arjun campaign', value: 2 }],
      });
      return Promise.resolve([]);
    });
    renderDashboard({ tenant: { id: 99987, vertical: 'generic' } });
    const label = kind === 'Form' ? 'Priya enquiry' : 'Priya campaign';
    const button = await screen.findByRole('button', { name: `View leads from ${label}` });
    const list = button.closest('.dashboard-medium-list-scroll');
    const viewport = list.parentElement;
    expect(viewport).toHaveClass('dashboard-scroll-hint-wrap');
    Object.defineProperty(list, 'clientHeight', { configurable: true, value: 80 });
    vi.spyOn(list, 'getBoundingClientRect').mockImplementation(() => ({ top: 0 }));
    Array.from(list.children).forEach((row, index) => {
      vi.spyOn(row, 'getBoundingClientRect').mockImplementation(() => ({ bottom: (index + 1) * 50 - list.scrollTop }));
    });
    fireEvent.resize(window);
    const hint = within(viewport).getByText('Scroll for more ↓');
    expect(hint.parentElement).toBe(viewport);
    expect(list).not.toContainElement(hint);
    expect(button).not.toHaveAttribute('data-tooltip');
    expect(button).not.toHaveAttribute('title');
    list.scrollTop = 10;
    fireEvent.mouseEnter(button);
    expect(screen.getByRole('tooltip')).toHaveTextContent(label);
    expect(screen.getByRole('tooltip').parentElement).toBe(document.body);
    fireEvent.scroll(list);
    expect(screen.queryByRole('tooltip')).toBeNull();
    expect(list.scrollTop).toBe(10);
    expect(within(viewport).getByText('Scroll for more ↓')).toBe(hint);
    fireEvent.mouseEnter(button);
    fireEvent.scroll(window);
    expect(screen.queryByRole('tooltip')).toBeNull();
    list.scrollTop = 20;
    fireEvent.scroll(list);
    expect(within(viewport).queryByText('Scroll for more ↓')).toBeNull();
  });

  it('keeps medium filter controls interactive while dashboard cards are draggable', () => {
    const source = readFileSync(resolve(__dirname, '../pages/Dashboard.jsx'), 'utf8');
    expect(source).toMatch(/className="dashboard-medium-filter" ref=\{filterRef\} onPointerDown=\{\(event\) => event\.stopPropagation\(\)\} onClick=\{\(event\) => event\.stopPropagation\(\)\} onDragStart=\{\(event\) => event\.stopPropagation\(\)\}/);
  });

  it('sizes status bars from the rendered chart viewport so labels cannot be clipped', () => {
    const source = readFileSync(resolve(__dirname, '../pages/Dashboard.jsx'), 'utf8');
    const columnsBlock = source.match(/if \(variant === 'columns'\)[\s\S]*?if \(variant === 'funnel'/)?.[0] || '';
    const css = readFileSync(resolve(__dirname, '../pages/Dashboard.css'), 'utf8');
    expect(source).toMatch(/element\.getBoundingClientRect\(\)\.height/);
    expect(source).toMatch(/height: columnsHeight \? `\$\{columnsHeight\}px` : 'auto'/);
    expect(columnsBlock).toMatch(/display: 'flex', flexDirection: 'column'/);
    expect(columnsBlock).toMatch(/height: 'auto'/);
    expect(css).toMatch(/height:\s*auto;[\s\S]*min-height:\s*120px !important/);
  });

  it('bottom-aligns generic CRM status labels within their label track', () => {
    const source = readFileSync(resolve(__dirname, '../pages/Dashboard.jsx'), 'utf8');
    const columnsBlock = source.match(/if \(variant === 'columns'\)[\s\S]*?if \(variant === 'funnel'/)?.[0] || '';
    const css = readFileSync(resolve(__dirname, '../pages/Dashboard.css'), 'utf8');
    expect(columnsBlock).toMatch(/dashboard-bar-list-label[\s\S]*alignItems: 'flex-end'/);
    expect(css).toMatch(/dashboard-status-card \.dashboard-bar-list-label[\s\S]*align-items: flex-end !important/);
  });

  it('keeps the status plot from occupying the label track', () => {
    const css = readFileSync(resolve(__dirname, '../pages/Dashboard.css'), 'utf8');
    expect(css).toMatch(/dashboard-status-card \.dashboard-bar-column-plot[\s\S]*height: 100% !important/);
  });

  it('anchors generic CRM status labels inside each bar column', () => {
    const css = readFileSync(resolve(__dirname, '../pages/Dashboard.css'), 'utf8');
    const source = readFileSync(resolve(__dirname, '../pages/Dashboard.jsx'), 'utf8');
    const columnsBlock = source.match(/if \(variant === 'columns'\)[\s\S]*?if \(variant === 'funnel'/)?.[0] || '';
    expect(columnsBlock).toMatch(/display: 'flex', flexDirection: 'column'/);
    expect(columnsBlock).toMatch(/flex: '0 1 clamp\(24px, 18%, 36px\)/);
    expect(css).toMatch(/dashboard-status-card \.dashboard-bar-column[\s\S]*display: flex !important/);
    expect(css).toMatch(/dashboard-status-card \.dashboard-bar-list-label[\s\S]*position: static !important/);
  });

  it('uses measured row spans to remove gaps between generic CRM cards', () => {
    const source = readFileSync(resolve(__dirname, '../pages/Dashboard.jsx'), 'utf8');
    const css = readFileSync(resolve(__dirname, '../pages/Dashboard.css'), 'utf8');
    expect(source).toMatch(/dashboardRowSpans/);
    expect(source).toMatch(/--dashboard-row-span/);
    expect(source).toMatch(/element\.scrollHeight/);
    expect(css).toMatch(/grid-auto-rows: 1px !important/);
    expect(css).toMatch(/grid-row: var\(--dashboard-row-span/);
  });

  it('ignores the saved masonry span when calculating a smaller resize limit', () => {
    const source = readFileSync(resolve(__dirname, '../pages/Dashboard.jsx'), 'utf8');
    expect(source).toMatch(/const gridItem = event\.currentTarget\.closest\('\[data-dashboard-card\]'\)/);
    expect(source).toMatch(/const originalRowSpan = gridItem\.style\.getPropertyValue\('--dashboard-row-span'\)/);
    expect(source).toMatch(/gridItem\.style\.setProperty\('--dashboard-row-span', 'span 1'\)/);
    expect(source).toMatch(/gridItem\.style\.setProperty\('--dashboard-row-span', originalRowSpan\)/);
  });

  it('activates Generic CRM drag and resize only during customization', () => {
    const source = readFileSync(resolve(__dirname, '../pages/Dashboard.jsx'), 'utf8');
    expect(source).toMatch(/<DashboardMasonryGrid[^>]*movable=\{isGenericCrm && isLayoutEditing\}[^>]*applySavedLayout=\{isGenericCrm && dashboardViewMode === 'custom'\}/);
    expect(source).toMatch(/setIsCustomizing\(false\);/);
  });

  it('blocks dashboard card navigation while Generic CRM layout editing is active', () => {
    const source = readFileSync(resolve(__dirname, '../pages/Dashboard.jsx'), 'utf8');
    expect(source).toMatch(/onClick: \(event\) => \{[\s\S]*if \(isLayoutEditing\)[\s\S]*event\.preventDefault\(\)/);
    expect(source).toMatch(/event\.stopPropagation\(\)/);
  });

  it('keeps the dashboard grid mounted when customization is toggled', () => {
    const source = readFileSync(resolve(__dirname, '../pages/Dashboard.jsx'), 'utf8');
    expect(source).not.toMatch(/<DashboardMasonryGrid key=\{`generic-dashboard-grid-/);
    expect(source).toMatch(/<DashboardMasonryGrid movable=\{isGenericCrm && isLayoutEditing\}/);
  });

  it('lets funnel data use the resized card height', () => {
    const source = readFileSync(resolve(__dirname, '../pages/Dashboard.jsx'), 'utf8');
    expect(source).toMatch(/variant === 'funnel'.*flex: 1/s);
    expect(source).toMatch(/dashboard-medium-card[\s\S]*display: 'flex'[\s\S]*flexDirection: 'column'/);
  });

  it('keeps customer data inside a resized card width', () => {
    const source = readFileSync(resolve(__dirname, '../pages/Dashboard.jsx'), 'utf8');
    expect(source).toMatch(/gridTemplateColumns: '30px minmax\(0, 1fr\) minmax\(0, 32%\)'/);
    expect(source).toMatch(/textOverflow: 'ellipsis'[\s\S]*color: 'var\(--primary-color, var\(--accent-color, #7c3aed\)\)'/);
  });

  it('keeps one save action in the widget customization modal', () => {
    const source = readFileSync(resolve(__dirname, '../pages/Dashboard.jsx'), 'utf8');
    expect(source).toMatch(/dashboard-layout-mode-toggle[\s\S]*Customize layout/);
    expect(source).not.toMatch(/Save dashboard/);
    expect(source).toMatch(/customSaving \? 'Saving…' : 'Save layout'/);
    expect(source).toMatch(/if \(hasWidgetDraft\)[\s\S]*saveCustomizer\(\)/);
    expect(source).toMatch(/maxHeight: '85vh'[\s\S]*overflow: 'hidden'[\s\S]*display: 'flex'/);
    expect(source).toMatch(/flex: 1, minHeight: 0, overflowY: 'auto'/);
    expect(source).toMatch(/borderTop: '1px solid var\(--border-color\)'[\s\S]*Cancel/);
  });

  it('groups lead widgets before deal widgets and hides comparison controls from the customizer', () => {
    const source = readFileSync(resolve(__dirname, '../pages/Dashboard.jsx'), 'utf8');
    expect(source).toMatch(/const GENERIC_LEAD_WIDGET_KEYS = new Set\(/);
    expect(source).toMatch(/groupGenericDashboardWidgets\(visibleDraft\)/);
    expect(source).not.toMatch(/Compare two custom date ranges/);
    expect(source).not.toMatch(/Enable comparison/);
  });

  it('hides the add-widget section when every catalog widget is already selected', () => {
    const source = readFileSync(resolve(__dirname, '../pages/Dashboard.jsx'), 'utf8');
    expect(source).toMatch(/const addableWidgets = customCatalog\.filter\(/);
    expect(source).toMatch(/addableWidgets\.length > 0 && <>[\s\S]*<h3/);
    expect(source).toMatch(/addableWidgets\.map\(/);
  });

  it('previews widget visibility without persisting it before Save layout', () => {
    const source = readFileSync(resolve(__dirname, '../pages/Dashboard.jsx'), 'utf8');
    expect(source).toMatch(/const hasWidgetDraft = dashboardViewMode === 'custom' && customLayout\.length > 0/);
    expect(source).toMatch(/const effectiveConfiguredWidgets = hasWidgetDraft && isGenericCrm/);
    expect(source).toMatch(/customLayout[\s\S]*filter\(\(widget\) => widget\.isEnabled !== false\)/);
    expect(source).toMatch(/if \(hasWidgetDraft\)[\s\S]*const savedWidgets = await saveCustomizer\(\)/);
    expect(source).not.toMatch(/setIsLayoutEditing\(false\);\s*setCustomError\(''\)/);
  });

  it('keeps layout customization active after closing the widget modal', () => {
    const source = readFileSync(resolve(__dirname, '../pages/Dashboard.jsx'), 'utf8');
    expect(source).toMatch(/onClick=\{\(\) => setIsCustomizing\(false\)\} aria-label="Close customization"/);
    expect(source).toMatch(/onClick=\{\(\) => setIsCustomizing\(false\)\}>Cancel/);
  });

  it('shows drag behavior only while layout editing is active', () => {
    const source = readFileSync(resolve(__dirname, '../pages/Dashboard.jsx'), 'utf8');
    expect(source).toMatch(/const dashboardDragProps = \(widgetKey\) => \(\{[\s\S]*draggable: isLayoutEditing/);
    expect(source).toMatch(/cursor: isLayoutEditing \? 'grab' : 'default'/);
  });

  it('keeps saved card widths inside the dashboard viewport', () => {
    const css = readFileSync(resolve(__dirname, '../pages/Dashboard.css'), 'utf8');
    expect(css).toMatch(/dashboard-masonry-grid \{[\s\S]*width: 100%;[\s\S]*min-width: 0/);
    expect(css).toMatch(/dashboard-masonry-grid > \[data-dashboard-card\][\s\S]*max-width: 100% !important/);
    expect(css).toMatch(/dashboard-masonry-grid > \[data-dashboard-card\][\s\S]*overflow: hidden !important/);
    expect(css).toMatch(/dashboard-masonry-grid > a\[data-dashboard-card\] > \.card[\s\S]*overflow: hidden !important/);
  });

  it('uses the grid width for Generic CRM responsive card rules', () => {
    const css = readFileSync(resolve(__dirname, '../pages/Dashboard.css'), 'utf8');
    expect(css).toMatch(/@container\s*\(max-width:\s*1199px\)[\s\S]*--dashboard-card-width:\s*100% !important/);
    expect(css).not.toMatch(/@container dashboard\s*\(max-width:\s*1199px\)/);
  });

  it('keeps Generic CRM resize widths available while layout editing', () => {
    const css = readFileSync(resolve(__dirname, '../pages/Dashboard.css'), 'utf8');
    expect(css).toMatch(/dashboard-masonry-grid-editing/);
    expect(css).toMatch(/dashboard-masonry-grid:not\(\.dashboard-masonry-grid-editing\)/);
  });

  it('caps an edited Generic CRM card to the available viewport width', () => {
    const css = readFileSync(resolve(__dirname, '../pages/Dashboard.css'), 'utf8');
    expect(css).toMatch(/width:\s*min\(max\(var\(--dashboard-card-width, 100%\), 260px\), 100%\) !important/);
  });

  it('hides only the Generic CRM dashboard sidebar scrollbar', () => {
    const css = readFileSync(resolve(__dirname, '../pages/Dashboard.css'), 'utf8');
    expect(css).toMatch(/body:has\(\.dashboard-page\) \.app-sidebar > nav\s*\{[\s\S]*scrollbar-width:\s*none/);
    expect(css).toMatch(/body:has\(\.dashboard-page\) \.app-sidebar > nav::-webkit-scrollbar\s*\{[\s\S]*display:\s*none/);
  });

  it('keeps edited Generic CRM cards readable instead of collapsing to slivers', () => {
    const css = readFileSync(resolve(__dirname, '../pages/Dashboard.css'), 'utf8');
    expect(css).toMatch(/width:\s*min\(max\(var\(--dashboard-card-width, 100%\), 260px\), 100%\) !important/);
  });

  it('hides the Generic CRM dashboard page scrollbar without disabling scrolling', () => {
    const css = readFileSync(resolve(__dirname, '../pages/Dashboard.css'), 'utf8');
    expect(css).toMatch(/body:has\(\.dashboard-page\) \.app-main > main\.generic-page-content\s*\{[\s\S]*scrollbar-width:\s*none/);
    expect(css).toMatch(/body:has\(\.dashboard-page\) \.app-main > main\.generic-page-content::-webkit-scrollbar\s*\{[\s\S]*display:\s*none/);
  });

  it('hides the Generic CRM dashboard document scrollbar without disabling page scroll', () => {
    const css = readFileSync(resolve(__dirname, '../pages/Dashboard.css'), 'utf8');
    expect(css).toMatch(/body:has\(\.dashboard-page\)\s*\{[\s\S]*scrollbar-width:\s*none/);
    expect(css).toMatch(/body:has\(\.dashboard-page\)::-webkit-scrollbar\s*\{[\s\S]*display:\s*none/);
    expect(css).toMatch(/html:has\(\.dashboard-page\),\s*body:has\(\.dashboard-page\),\s*body:has\(\.dashboard-page\) \.app-main\s*\{[\s\S]*scrollbar-width:\s*none/);
  });

  it('keeps the Generic CRM editing grid readable on laptop-width containers', () => {
    const css = readFileSync(resolve(__dirname, '../pages/Dashboard.css'), 'utf8');
    expect(css).toMatch(/dashboard-masonry-grid-editing\s*\{[\s\S]*grid-template-columns:\s*repeat\(auto-fit, minmax\(min\(100%, 280px\), 1fr\)\)/);
    expect(css).toMatch(/dashboard-masonry-grid-editing > \[data-dashboard-card\][\s\S]*min-width:\s*min\(260px, 100%\) !important/);
  });

  it('keeps multiple responsive Generic CRM tracks at laptop viewport widths', () => {
    const css = readFileSync(resolve(__dirname, '../pages/Dashboard.css'), 'utf8');
    expect(css).toMatch(/@media \(max-width:\s*1200px\)[\s\S]*\.dashboard-page \.dashboard-masonry-grid\s*\{[\s\S]*grid-template-columns:\s*repeat\(auto-fit, minmax\(min\(100%, 240px\), 1fr\)\) !important/);
    expect(css).toMatch(/dashboard-masonry-grid:not\(\.dashboard-masonry-grid-editing\)[\s\S]*grid-template-columns:\s*repeat\(auto-fit, minmax\(min\(100%, 240px\), 1fr\)\) !important/);
    expect(css).toMatch(/dashboard-masonry-grid\.dashboard-masonry-grid-editing\s*\{[\s\S]*grid-template-columns:\s*repeat\(auto-fit, minmax\(min\(100%, 240px\), 1fr\)\) !important/);
  });

  it('uses content-sized rows for saved layouts at laptop widths', () => {
    const css = readFileSync(resolve(__dirname, '../pages/Dashboard.css'), 'utf8');
    expect(css).toMatch(/@media \(max-width:\s*1200px\)[\s\S]*dashboard-masonry-grid:not\(\.dashboard-masonry-grid-editing\)[\s\S]*grid-auto-rows:\s*max-content !important/);
    expect(css).toMatch(/dashboard-masonry-grid:not\(\.dashboard-masonry-grid-editing\)[\s\S]*grid-row:\s*auto !important/);
  });

  it('keeps saved and editing Generic CRM layouts on the same responsive tracks', () => {
    const css = readFileSync(resolve(__dirname, '../pages/Dashboard.css'), 'utf8');
    expect(css).toMatch(/\.dashboard-page \.dashboard-masonry-grid\s*\{[\s\S]*grid-template-columns:\s*repeat\(auto-fit, minmax\(min\(100%, 280px\), 1fr\)\)/);
  });

  it('uses the compact reference gap for every Generic CRM customized grid', () => {
    const css = readFileSync(resolve(__dirname, '../pages/Dashboard.css'), 'utf8');
    expect(css).toMatch(/body\[data-vertical="generic"\] \.dashboard-page \.dashboard-masonry-grid\s*\{[\s\S]*gap:\s*0\.75rem !important/);
  });

  it('recalculates saved card spans from the current dashboard width', () => {
    const source = readFileSync(resolve(__dirname, '../pages/Dashboard.jsx'), 'utf8');
    expect(source).toMatch(/const gridSpan = size\.gridSpan \|\| currentGridSpan\(size\.width\);/);
  });

  it('does not skip a track when calculating a resized card span', () => {
    const source = readFileSync(resolve(__dirname, '../pages/Dashboard.jsx'), 'utf8');
    expect(source).toMatch(/Math\.floor\(\(width \+ gap \/ 2\) \/ \(columnWidth \+ gap\)\)/);
  });

  it('allows status chart content to stretch with its resized card', () => {
    const css = readFileSync(resolve(__dirname, '../pages/Dashboard.css'), 'utf8');
    expect(css).toMatch(/dashboard-status-card > \.dashboard-bar-list-columns\s*\{[\s\S]*flex:\s*1 1 auto/);
  });

  it('keeps narrow status labels inside their chart columns', () => {
    const source = readFileSync(resolve(__dirname, '../pages/Dashboard.jsx'), 'utf8');
    expect(source).toMatch(/className="dashboard-bar-list-label"/);
    const css = readFileSync(resolve(__dirname, '../pages/Dashboard.css'), 'utf8');
    expect(css).toMatch(/dashboard-bar-list-label\s*\{[\s\S]*white-space:\s*normal/);
  });


  it('keeps the saved Generic CRM layout visible while cards are static', () => {
    const source = readFileSync(resolve(__dirname, '../pages/Dashboard.jsx'), 'utf8');
    expect(source).toMatch(/if \(!movable && !applySavedLayout\) return <div className="dashboard-widget-grid">\{itemsInOrder\}<\/div>/);
    expect(source).toMatch(/if \(!movable && applySavedLayout\) return <div ref=\{gridRef\} className="dashboard-widget-grid dashboard-masonry-grid">/);
    expect(source).toMatch(/\{\s*\.\.\.item\.props\?\.style/);
    expect(source).toMatch(/\.{3}placementStyle/);
  });

  it('refreshes masonry measurements when customization mode or saved sizes change', () => {
    const source = readFileSync(resolve(__dirname, '../pages/Dashboard.jsx'), 'utf8');
    expect(source).toMatch(/\}, \[applySavedLayout, children, keySignature, movable, orderedKeys, resizedCards\]\);/);
  });

  it('marks the grid and cards as editable while customization is active', () => {
    const source = readFileSync(resolve(__dirname, '../pages/Dashboard.jsx'), 'utf8');
    expect(source).toMatch(/className=\{`dashboard-widget-grid dashboard-masonry-grid\$\{movable \? ' dashboard-masonry-grid-editing' : ''\}`\}/);
    expect(source).toMatch(/dashboard-card-drag-handle/);
    expect(source).toMatch(/aria-label="Drag to move dashboard card"/);
  });

  it('keeps editable cards at their natural height while masonry measurements are paused', () => {
    const css = readFileSync(resolve(__dirname, '../pages/Dashboard.css'), 'utf8');
    expect(css).toMatch(/dashboard-masonry-grid-editing\s*\{[\s\S]*grid-auto-rows:\s*max-content !important/);
    expect(css).toMatch(/dashboard-masonry-grid-editing > \[data-dashboard-card\][\s\S]*grid-row:\s*auto !important/);
  });

  it('keeps the Generic CRM drag icon overlaid without affecting card layout', () => {
    const css = readFileSync(resolve(__dirname, '../pages/Dashboard.css'), 'utf8');
    expect(css).toMatch(/\.dashboard-card-drag-handle\s*\{[\s\S]*position:\s*absolute !important/);
    expect(css).toMatch(/\.dashboard-card-drag-handle\s*\{[\s\S]*margin:\s*0 !important/);
  });

  it('groups Generic CRM dashboard mode actions as a toggle', () => {
    const source = readFileSync(resolve(__dirname, '../pages/Dashboard.jsx'), 'utf8');
    const css = readFileSync(resolve(__dirname, '../pages/Dashboard.css'), 'utf8');
    expect(source).toMatch(/className="dashboard-layout-mode-toggle"/);
    expect(source).toMatch(/role="group" aria-label="Dashboard layout mode"/);
    expect(source).toMatch(/aria-pressed=\{dashboardViewMode === 'custom'\}/);
    expect(source).toMatch(/aria-pressed=\{dashboardViewMode === 'default'\}/);
    expect(source).toMatch(/<\/div>\{isLayoutEditing && <button[^>]+onClick=\{openCustomizer\}[^>]*>Customize widgets/s);
    expect(css).toMatch(/\.dashboard-layout-mode-toggle\s*\{[\s\S]*width:\s*fit-content/);
    expect(css).toMatch(/\.dashboard-layout-mode-toggle > button\s*\{[\s\S]*width:\s*auto !important/);
    expect(css).toMatch(/\.dashboard-layout-mode-toggle[^\{]*\[aria-pressed="true"\]/);
    expect(css).toMatch(/dashboard-header-actions[^\{]*> button[\s\S]*height:\s*38px !important/);
    expect(css).toMatch(/dashboard-layout-mode-toggle > button[\s\S]*height:\s*38px !important/);
    expect(source).toMatch(/className="btn-danger"[^>]+onClick=\{cancelDashboardLayout\}/);
  });

  it('keeps narrow Generic CRM widget headings compact on one line', () => {
    const css = readFileSync(resolve(__dirname, '../pages/Dashboard.css'), 'utf8');
    expect(css).toMatch(/dashboard-masonry-grid h3\s*\{[\s\S]*white-space:\s*nowrap[\s\S]*text-overflow:\s*ellipsis/);
    expect(css).toMatch(/dashboard-masonry-grid h3 \+ span\s*\{[\s\S]*max-width:\s*55%[\s\S]*text-overflow:\s*ellipsis/);
    expect(css).toMatch(/:has\(> h3 \+ span\)[\s\S]*font-size:\s*10px !important[\s\S]*font-weight:\s*400 !important/);
  });

  it('keeps KPI values prominent and KPI dates compact below them', () => {
    const source = readFileSync(resolve(__dirname, '../pages/Dashboard.jsx'), 'utf8');
    const css = readFileSync(resolve(__dirname, '../pages/Dashboard.css'), 'utf8');
    expect(source).toMatch(/className="dashboard-kpi-period"/);
    expect(source).toMatch(/className="dashboard-kpi-date-range"/);
    expect(css).toMatch(/dashboard-kpi-period\s*\{[\s\S]*grid-column:\s*3/);
    expect(css).toMatch(/dashboard-kpi-date-range\s*\{[\s\S]*font-size:\s*9px[\s\S]*font-weight:\s*400/);
  });

  it('puts non-all-time periods in Generic CRM widget titles', () => {
    const source = readFileSync(resolve(__dirname, '../pages/Dashboard.jsx'), 'utf8');
    expect(source).toMatch(/function dashboardWidgetHeading\(title, preset\)/);
    expect(source).toMatch(/dashboardWidgetHeading\('Leads by Medium', preset\)/);
    expect(source).toMatch(/dashboardWidgetHeading\('Top Customer by Revenue', preset\)/);
    expect(source).toMatch(/dashboardWidgetHeading\(stat\.label, stat\.widgetDatePreset\)/);
  });

  it('allows Generic CRM widget headers to wrap instead of truncating', () => {
    const css = readFileSync(resolve(__dirname, '../pages/Dashboard.css'), 'utf8');
    expect(css).toMatch(/dashboard-time-label\)[\s\S]*flex-wrap:\s*wrap/);
    expect(css).toMatch(/dashboard-time-label\)[\s\S]*white-space:\s*normal/);
    expect(css).toMatch(/dashboard-time-label\)[\s\S]*overflow-wrap:\s*anywhere/);
  });

  it('matches customized KPI heading and value placement to Won Deals', () => {
    const source = readFileSync(resolve(__dirname, '../pages/Dashboard.jsx'), 'utf8');
    const css = readFileSync(resolve(__dirname, '../pages/Dashboard.css'), 'utf8');
    expect(source).toMatch(/<h3 className="dashboard-kpi-heading"/);
    expect(source).toMatch(/dashboard-kpi-period[\s\S]*dashboard-kpi-date-range[\s\S]*<\/h3>/);
    expect(css).toMatch(/\.dashboard-masonry-grid \.dashboard-kpi-copy > \.dashboard-kpi-heading\s*\{[^}]*font-size:\s*1rem !important[^}]*font-weight:\s*700 !important/);
    expect(css).toMatch(/\.dashboard-masonry-grid \.dashboard-kpi-card > \.dashboard-kpi-copy\s*\{[^}]*display:\s*flex[^}]*flex-direction:\s*column/);
    expect(css).toMatch(/\.dashboard-masonry-grid \.dashboard-kpi-copy > h2\s*\{[^}]*margin:\s*auto 0 0 !important[^}]*text-align:\s*left !important[^}]*font-size:\s*1\.65rem !important/);
    expect(css).toMatch(/\.dashboard-kpi-tile\[data-dashboard-card\] > \.dashboard-kpi-card,\s*[^{}]*\.dashboard-deal-outcome-card\[data-dashboard-card\]\s*\{[^}]*width:\s*100% !important[^}]*min-height:\s*7\.5rem !important/);
  });

  it('keeps KPI icons small and attached to their headings', () => {
    const source = readFileSync(resolve(__dirname, '../pages/Dashboard.jsx'), 'utf8');
    const css = readFileSync(resolve(__dirname, '../pages/Dashboard.css'), 'utf8');
    expect(source).toMatch(/className="dashboard-kpi-icon"/);
    expect(css).toMatch(/dashboard-kpi-icon\s*\{[\s\S]*width:\s*24px !important[\s\S]*height:\s*24px !important/);
  });

  it('separates layout editing from the dashboard settings dialog', () => {
    const source = readFileSync(resolve(__dirname, '../pages/Dashboard.jsx'), 'utf8');
    expect(source).toMatch(/const \[isLayoutEditing, setIsLayoutEditing\] = useState\(false\)/);
    expect(source).toMatch(/movable=\{isGenericCrm && isLayoutEditing\}/);
    expect(source).toMatch(/dashboardViewMode === 'custom' && <div className="dashboard-edit-layout-action">[\s\S]*onClick=\{\(\) => setIsLayoutEditing\(true\)\}/);
    expect(source).toMatch(/Save layout/);
    expect(source).toMatch(/!isLayoutEditing && <button[^>]+>.*Customize/s);
    expect(source).toMatch(/isLayoutEditing && <button[^>]+onClick=\{openCustomizer\}[^>]*>Customize widgets/s);
    expect(source).toMatch(/setIsLayoutEditing\(false\)/);
  });

  it('loads the saved Generic CRM layout even when editing is inactive', () => {
    const source = readFileSync(resolve(__dirname, '../pages/Dashboard.jsx'), 'utf8');
    expect(source).toMatch(/if \(!applySavedLayout \|\| typeof window === 'undefined' \|\| !storageKey\)/);
  });

  it('commits Generic CRM layout drafts only when Save layout is clicked', () => {
    const source = readFileSync(resolve(__dirname, '../pages/Dashboard.jsx'), 'utf8');
    expect(source).toMatch(/onLayoutChange/);
    expect(source).toMatch(/saveDashboardLayout/);
    expect(source).toMatch(/localStorage\.setItem\(`\$\{dashboardCustomizationStorageKey\}:card-order`/);
    expect(source).toMatch(/onClick=\{saveDashboardLayout\}/);
  });

  it('sizes Generic CRM chart content from the resized card height', () => {
    const source = readFileSync(resolve(__dirname, '../pages/Dashboard.jsx'), 'utf8');
    const css = readFileSync(resolve(__dirname, '../pages/Dashboard.css'), 'utf8');
    expect(source).toMatch(/const \[chartHeight, setChartHeight\] = useState\(190\)/);
    expect(source).toMatch(/const \[pipelineChartHeight, setPipelineChartHeight\] = useState\(260\)/);
    expect(source).toMatch(/setChartHeight\(Math\.max\(190/);
    expect(source).toMatch(/setPipelineChartHeight\(Math\.max\(220/);
    expect(css).toMatch(/dashboard-comparison-chart[\s\S]*height: auto !important/);
  });

  it('keeps each Generic CRM chart measurement local to its own card', () => {
    const source = readFileSync(resolve(__dirname, '../pages/Dashboard.jsx'), 'utf8');
    expect(source).toMatch(/function DashboardPipelineChart/);
    expect(source).toMatch(/<DashboardPipelineChart/);
    expect(source).not.toMatch(/pipelineChartRef/);
  });

  it('keeps an empty pipeline chart scoped to the selected pipeline', () => {
    const source = readFileSync(resolve(__dirname, '../pages/Dashboard.jsx'), 'utf8');
    expect(source).toMatch(/const pipelineStatsFor = \(widgetKey, preset\) => preset === 'all'\s*\? dashboardPipelineChartStats\s*:\s*\(widgetPipelineChartStats\[`\$\{selectedDashboardPipelineId\}::\$\{widgetDataKey\(widgetKey, preset\)\}`\] \|\| DEFAULT_STATS\)/);
    expect(source).toMatch(/\[`\$\{selectedDashboardPipelineId\}::\$\{key\}`, data\.pipelineChartStats\]/);
    expect(source).toMatch(/if \(!isGenericCrm \|\| isUser\) return undefined;\s*setWidgetPipelineChartStats\(\{\}\);/);
    expect(source).toMatch(/const customPipelineRows = pipelineChartDataForStats\(dashboardPipelineChartStats\)/);
    expect(source).toMatch(/rows=\{pipelineChartDataForStats\(pipelineStatsFor\('generic-deals-analytics', preset\)\)\}/);
    expect(source).toMatch(/<div style=\{\{ gridColumn: 1, display: 'flex', flexDirection: 'column', alignItems: 'flex-start'[^}]*\}\}><h3[\s\S]*?isGenericCrm && <span style=\{\{ display: 'block', marginTop: 4, color: 'var\(--text-secondary\)', fontSize: 12 \}\}>\{selectedDashboardPipelineName\}<\/span>/);
    expect(source).toMatch(/setDashboardPipelineChartStats\(scopedStats\)/);
    expect(source).toMatch(/const pipelineChartStats = \{ \.\.\.DEFAULT_STATS, \.\.\.\(dealStats \|\| \{\}\) \};/);
    expect(source).toMatch(/pipelineChartStats,\s*leads:/);
    expect(source).not.toContain('pipelineChartStatsFor');
    expect(source).toMatch(/if \(selectedPipeline\?\.isDefault && Number\(scopedStats\.totalDeals \|\| 0\) === 0\)/);
  });

  it('uses the same sales-person aggregates for default and customized deal-owner cards', () => {
    const source = readFileSync(resolve(__dirname, '../pages/Dashboard.jsx'), 'utf8');
    expect(source).toMatch(/dealOwners=\{dashboardPipelineStats\.byOwner \|\| \[\]\}/);
    expect(source).toMatch(/<DashboardDealsByOwner key="generic-deals-by-owner" rows=\{dashboardPipelineStats\.byOwner \|\| \[\]\}/);
  });

  it('sizes the custom Recent Deals widget to its content', () => {
    const source = readFileSync(resolve(__dirname, '../pages/Dashboard.jsx'), 'utf8');
    expect(source.match(/key === 'generic-recent-deals' \? \{ height: 'auto' \}/g)).toHaveLength(2);
    expect(source).not.toMatch(/data-dashboard-size-key="generic-recent-deals"[^\n]*minHeight:/);
  });

  it('labels the five-row deals widget Recent 5 Deals', () => {
    const source = readFileSync(resolve(__dirname, '../pages/Dashboard.jsx'), 'utf8');
    expect(source).toContain("dashboardWidgetHeading(isUser && !appliesConfiguredLayout ? 'My Pending Tasks' : 'Recent 5 Deals', preset)");
  });

  it('uses the styled dashboard tooltip for editing actions', () => {
    const source = readFileSync(resolve(__dirname, '../pages/Dashboard.jsx'), 'utf8');
    const css = readFileSync(resolve(__dirname, '../pages/Dashboard.css'), 'utf8');
    expect(source).toMatch(/tooltip="Customize widgets" tooltipClassName="dashboard-header-action-tooltip" inlineTooltip/);
    expect(source).toMatch(/tooltip=\{customSaving \? 'Saving layout' : 'Save layout'\} tooltipClassName="dashboard-header-action-tooltip" inlineTooltip/);
    expect(source).toMatch(/aria-label="Cancel" tooltip="Cancel" tooltipClassName="dashboard-header-action-tooltip" inlineTooltip/);
    expect(source).toMatch(/data-tooltip=\{inlineTooltip \? tooltip : undefined\}/);
    expect(source).toMatch(/className=\{tooltipClassName \|\| 'dashboard-header-action-tooltip'\} role="tooltip"/);
    expect(css).toMatch(/\.dashboard-action-tooltip,\s*\.dashboard-header-action-tooltip\s*\{[\s\S]*background: linear-gradient\(135deg, #312e81, #4f46e5\);[\s\S]*border-radius: 8px;/);
    expect(css).toMatch(/\.dashboard-page \.dashboard-header-actions > button\[data-tooltip\]\s*\{\s*position: relative;/);
    expect(css).toMatch(/\.dashboard-page \.dashboard-header-actions > button\.btn-secondary\[aria-pressed\],[\s\S]*?button\.btn-danger\s*\{\s*clip-path: none !important;\s*overflow: visible !important;/);
    const editorTooltipHideRule = css.match(/body:has\(\.dashboard-masonry-grid-editing\) \.dashboard-recent-lead-tooltip,[\s\S]*?\.dashboard-new-leads-info-tooltip \{/)?.[0] || '';
    expect(editorTooltipHideRule).not.toContain('.dashboard-header-action-tooltip');
  });

  it('positions card heading tooltips below or above the hovered heading within the viewport', () => {
    const source = readFileSync(resolve(__dirname, '../pages/Dashboard.jsx'), 'utf8');
    const marqueeSource = source.match(/function DashboardMarqueeText\([\s\S]*?function DashboardBarList/)?.[0] || '';
    expect(marqueeSource).toContain('const rect = viewportRef.current?.getBoundingClientRect()');
    expect(marqueeSource).toContain('left: rect.left');
    expect(marqueeSource).toContain('top: rect.bottom + 8');
    expect(marqueeSource).toContain('tooltipPosition.aboveTop - tooltipRect.height');
    expect(marqueeSource).toContain('window.innerWidth - margin - tooltipRect.width');
  });

  it('uses CSS-only info bubbles in the default layout and preserves inline widget tooltips', () => {
    const source = readFileSync(resolve(__dirname, '../pages/Dashboard.jsx'), 'utf8');
    const css = readFileSync(resolve(__dirname, '../pages/Dashboard.css'), 'utf8');
    expect(source).toMatch(/const showTooltip = \(\) => \{\s*setVisible\(true\);\s*if \(!portal\) return;\s*const rect = iconRef\.current\?\.getBoundingClientRect\(\)/);
    expect(source).toMatch(/onPointerEnter=\{showTooltip\} onPointerLeave=\{hideTooltip\} onMouseEnter=\{showTooltip\} onMouseLeave=\{hideTooltip\}/);
    expect(source).toMatch(/!\(infoTooltipMode === 'css' && stage === 'won'\) && <DashboardInfoTooltip text=\{stage === 'won' \? 'Won deals in selected pipeline' : 'Lost deals in selected pipeline'\} cssOnly=\{infoTooltipMode === 'css'\} \/>/);
    expect(source).toMatch(/id="dashboard-default-new-leads-title"[\s\S]*?Math\.min\(newLeadsNotContacted\.length, 10\)\}<\/h2>/);
    expect(source).toMatch(/className="dashboard-new-leads-card-head"[\s\S]*?Sorted by oldest leads first" \/>/);
    expect(css).toMatch(/\.dashboard-page \.dashboard-deal-outcome-info--css-tooltip::after\s*\{\s*content: attr\(data-info-tooltip\) !important;\s*display: block !important;/);
    expect(css).toMatch(/\.dashboard-page \.dashboard-deal-outcome-info--css-tooltip\s*\{[\s\S]*?pointer-events: auto !important;[\s\S]*?cursor: help !important;/);
    expect(css).toMatch(/\.dashboard-page \.dashboard-deal-outcome-info--css-tooltip:hover::after,[\s\S]*?\.dashboard-deal-outcome-info--css-tooltip:focus-visible::after\s*\{[\s\S]*?opacity: 1 !important;[\s\S]*?visibility: visible !important;/);
    const editorTooltipHideRule = css.match(/body:has\(\.dashboard-masonry-grid-editing\) \.dashboard-recent-lead-tooltip,[\s\S]*?\.dashboard-new-leads-info-tooltip \{/)?.[0] || '';
    expect(editorTooltipHideRule).not.toContain('.dashboard-info-tooltip-inline');
    expect(css).toMatch(/\.dashboard-page \.dashboard-new-leads-card-head h3,[\s\S]*?\.dashboard-default-panel-head h2#dashboard-default-new-leads-title\s*\{\s*overflow: visible !important;/);
  });

  it('uses the standard bold card-title size for the Lead Status header in both layouts', () => {
    const css = readFileSync(resolve(__dirname, '../pages/Dashboard.css'), 'utf8');
    expect(css).toMatch(/\.dashboard-default-panel-head h2#dashboard-default-new-leads-title,[\s\S]*?\.dashboard-new-leads-card-head h3\s*\{\s*font-size: 1\.25rem !important;\s*font-weight: 700 !important;/);
    expect(css).toMatch(/body\[data-vertical="generic"\] \.dashboard-page \.dashboard-new-leads-card-head h3,[\s\S]*?h2#dashboard-default-new-leads-title\s*\{\s*font-size: 1\.25rem !important;\s*font-weight: 700 !important;/);
    expect(css).toContain('.dashboard-default-panel-head > div > span {');
    expect(css).not.toContain('.dashboard-default-panel-head span {');
  });

  it('measures masonry cards before applying their row span', () => {
    const source = readFileSync(resolve(__dirname, '../pages/Dashboard.jsx'), 'utf8');
    expect(source).toMatch(/const previousRowSpan = element\.style\.getPropertyValue\('--dashboard-row-span'\)/);
    expect(source).toMatch(/element\.style\.removeProperty\('--dashboard-row-span'\)/);
    expect(source).toMatch(/element\.style\.setProperty\('--dashboard-row-span', previousRowSpan\)/);
  });

  it('remeasures masonry rows after viewport or saved-size changes', () => {
    const source = readFileSync(resolve(__dirname, '../pages/Dashboard.jsx'), 'utf8');
    expect(source).toMatch(/window\.addEventListener\('resize', updateRowSpans\)/);
    expect(source).toMatch(/\[applySavedLayout, children, keySignature, movable, orderedKeys, resizedCards\]/);
  });

  it('uses fine masonry rows so mixed-height cards do not create visible gaps', () => {
    const source = readFileSync(resolve(__dirname, '../pages/Dashboard.jsx'), 'utf8');
    const css = readFileSync(resolve(__dirname, '../pages/Dashboard.css'), 'utf8');
    expect(source).toMatch(/const rowHeight = 1/);
    expect(css).toMatch(/dashboard-masonry-grid \{[\s\S]*grid-auto-rows: 1px !important/);
  });

  it('shows the enabled role widgets when USER selects the default dashboard', async () => {
    fetchApi.mockImplementation((url) => {
      if (url === '/api/widgets/me') return Promise.resolve({
        role: { id: 3, key: 'USER', name: 'User' },
        widgets: [
          {
            widgetKey: 'generic-total-contacts',
            position: 10,
            isEnabled: true,
            settings: null,
            meta: { title: 'Total Contacts', description: 'Role contacts' },
          },
          {
            widgetKey: 'generic-deals-analytics',
            position: 20,
            isEnabled: true,
            settings: null,
            meta: { title: 'Deals Analytics', description: 'Pipeline analytics' },
          },
          {
            widgetKey: 'generic-recent-deals',
            position: 30,
            isEnabled: true,
            settings: null,
            meta: { title: 'Recent Deals', description: 'Recent deals' },
          },
        ],
      });
      if (url.startsWith('/api/contacts?count=1')) return Promise.resolve({ total: 7 });
      if (url.startsWith('/api/deals/stats')) return Promise.resolve({
        totalDeals: 3,
        byStage: [{ stage: 'won', value: 10 }],
      });
      if (url.startsWith('/api/deals?')) return Promise.resolve([
        { id: 9, title: 'Configured Deal', stage: 'won' },
      ]);
      return Promise.resolve([]);
    });

    renderDashboard({ user: { id: 2, role: 'USER' } });

    expect(screen.queryByText('My Closed Revenue')).not.toBeInTheDocument();
    expect(await screen.findByText('Open Pipeline by Stage')).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Recent 5 Deals' })).toBeInTheDocument();
    expect(screen.queryByRole('combobox', { name: 'Dashboard date preset' })).not.toBeInTheDocument();
  });

  it('does not apply the Generic CRM widget mapping to another vertical', async () => {
    fetchApi.mockImplementation((url) => {
      if (url === '/api/widgets/me') return Promise.resolve({
        role: { id: 3, key: 'USER', name: 'User' },
        widgets: [{ widgetKey: 'generic-total-contacts', position: 10, isEnabled: true }],
      });
      if (url.startsWith('/api/deals/stats')) return Promise.resolve({ totalDeals: 3 });
      return Promise.resolve([]);
    });

    renderDashboard({
      user: { id: 2, role: 'USER' },
      tenant: { id: 8, vertical: 'wellness', defaultCurrency: 'INR' },
    });

    expect((await screen.findAllByText('My Pending Tasks')).length).toBeGreaterThan(0);
    expect(screen.getByText('My Work')).toBeInTheDocument();
    expect(screen.queryByText('Total Contacts')).not.toBeInTheDocument();
  });

  it('uses the fixed default dashboard when the custom role layout is empty', async () => {
    fetchApi.mockImplementation((url) => {
      if (url === '/api/widgets/me') return Promise.resolve({
        role: { id: 3, key: 'USER', name: 'User' },
        widgets: [],
      });
      return Promise.resolve([]);
    });

    renderDashboard({ user: { id: 2, role: 'USER' } });

    expect(screen.queryByText('My Closed Revenue')).not.toBeInTheDocument();
    expect(screen.queryByText(/No dashboard widgets are configured/i)).not.toBeInTheDocument();
    expect(screen.queryByRole('combobox', { name: 'Dashboard date preset' })).not.toBeInTheDocument();
  });

  it('loads dashboard totals without a date filter', async () => {
    fetchApi.mockImplementation((url) => {
      if (url.startsWith('/api/deals/stats')) return Promise.resolve({ totalDeals: 3, wonValue: 300000 });
      if (url.startsWith('/api/deals?')) return Promise.resolve([]);
      if (url.startsWith('/api/contacts?count=1')) return Promise.resolve({ total: 2 });
      return Promise.resolve([]);
    });
    renderDashboard();

    await waitFor(() => {
      const urls = fetchApi.mock.calls.map(([url]) => url);
      expect(urls).toContain('/api/deals/stats?currency=USD');
      expect(urls).toContain('/api/deals?limit=10&orderBy=createdAt:desc');
      expect(urls).not.toContain('/api/contacts?count=1');
    });
    expect(screen.getByText('Total Deals').closest('h3').nextElementSibling).toHaveTextContent('3');
    expect(screen.queryByText('Total Contacts')).not.toBeInTheDocument();
  });

  it('makes the missed Callified card link to the canonical Leads filter without an eye action', async () => {
    fetchApi.mockImplementation((url) => {
      if (url === `/api/contacts?count=1&status=Lead&includeCrmStatuses=true&filters=${encodeURIComponent(JSON.stringify([{ field: 'callifiedLeadStatus', operator: 'contains', values: ['yet_to_call'] }]))}`) return Promise.resolve({ total: 4 });
      if (url.startsWith('/api/deals/stats')) return Promise.resolve({ totalDeals: 0 });
      if (url.startsWith('/api/deals?')) return Promise.resolve([]);
      if (url.startsWith('/api/contacts?count=1')) return Promise.resolve({ total: 0 });
      return Promise.resolve([]);
    });

    renderDashboard();

    expect(await screen.findByText('Leads Not Yet Called')).toBeInTheDocument();
    const leadsCard = screen.getByText('Leads Not Yet Called').closest('.card');
    expect(leadsCard).toHaveTextContent('4');
    expect(leadsCard.closest('a')).toHaveAttribute(
      'href',
      `/leads?page=1&limit=10&callStatus=yet_to_call&filters=${encodeURIComponent(JSON.stringify([{ field: 'callifiedLeadStatus', operator: 'contains', values: ['yet_to_call'] }]))}`,
    );
    expect(screen.queryByRole('button', { name: 'View leads missed from Callified calls' })).not.toBeInTheDocument();
  });

  it('shows Generic CRM New leads with age and a filtered Leads eye link', async () => {
    const createdAt = new Date(Date.now() - 4 * 86400000).toISOString();
    const olderCreatedAt = new Date(Date.now() - 12 * 86400000).toISOString();
    const newLeadsFilter = [{ field: 'status', operator: 'contains', values: ['New'] }];
    const newLeadsUrl = `/api/contacts?status=Lead&includeCrmStatuses=true&page=1&limit=10&sortBy=createdAt&sortDirection=asc&filters=${encodeURIComponent(JSON.stringify(newLeadsFilter))}`;
    fetchApi.mockImplementation((url) => {
      if (url === newLeadsUrl) return Promise.resolve([
        { id: 11, name: 'New Lead', email: 'new@example.com', createdAt },
        { id: 12, name: 'Older Lead', email: 'older@example.com', createdAt: olderCreatedAt },
      ]);
      if (url.startsWith('/api/deals/stats')) return Promise.resolve({ totalDeals: 0 });
      if (url.startsWith('/api/deals?')) return Promise.resolve([]);
      if (url.startsWith('/api/contacts?count=1')) return Promise.resolve({ total: 0 });
      return Promise.resolve([]);
    });

    renderDashboard();

    expect(await screen.findByText('Lead Status: New')).toBeInTheDocument();
    expect(screen.queryByLabelText('Lead Status: New. Sorted by oldest leads first')).not.toBeInTheDocument();
    expect(screen.getByText('New Lead')).toBeInTheDocument();
    expect(screen.getByText('new@example.com')).toBeInTheDocument();
    expect(screen.getByText('4 days')).toBeInTheDocument();
    const newLeadsTable = screen.getByText('Older Lead').closest('table');
    expect(newLeadsTable).toHaveTextContent('#.');
    expect(newLeadsTable.querySelectorAll('tbody tr')[0].firstElementChild).toHaveTextContent('1.');
    expect(newLeadsTable.querySelectorAll('tbody tr')[1].firstElementChild).toHaveTextContent('2.');
    const emailCell = screen.getByText('new@example.com', { selector: 'span' });
    fireEvent.pointerEnter(emailCell);
    expect(await screen.findByRole('tooltip')).toHaveTextContent('new@example.com');
    fireEvent.pointerLeave(emailCell);
    const daysHeading = screen.getByRole('columnheader', { name: 'Days since created' }).firstChild;
    const textLeft = window.innerWidth - 120;
    const headingRectSpy = vi.spyOn(daysHeading, 'getBoundingClientRect').mockReturnValue({ left: textLeft, top: 300 });
    let tooltipWidth = 100;
    const originalRect = HTMLElement.prototype.getBoundingClientRect;
    const tooltipRectSpy = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function () {
      return this.matches('.dashboard-recent-lead-tooltip') ? { width: tooltipWidth } : originalRect.call(this);
    });
    try {
      for (const width of [100, 160]) {
        tooltipWidth = width;
        fireEvent.pointerEnter(daysHeading);
        expect(await screen.findByRole('tooltip')).toHaveTextContent('Days since created');
        expect(screen.getByRole('tooltip')).toHaveStyle({ left: `${Math.min(textLeft, window.innerWidth - width - 8)}px`, top: '292px' });
        fireEvent.pointerLeave(daysHeading);
      }
    } finally {
      headingRectSpy.mockRestore();
      tooltipRectSpy.mockRestore();
    }
    const tableRows = screen.getByText('Older Lead').closest('tbody').querySelectorAll('tr');
    expect(tableRows[0]).toHaveTextContent('Older Lead');
    expect(screen.getByRole('button', { name: 'View new leads' })).toHaveAttribute(
      'data-href',
      `/leads?page=1&limit=10&filters=${encodeURIComponent(JSON.stringify(newLeadsFilter))}`,
    );
  });

  it('keeps the missed Callified widget scoped and non-duplicated', () => {
    const source = readFileSync(resolve(__dirname, '../pages/Dashboard.jsx'), 'utf8');
    expect(source).toMatch(/setMissedCallifiedLeadCount\(Number\.isFinite\(d\?\.total\) \? d\.total : 0\)/);
    expect(source).toMatch(/if \(active\) setMissedCallifiedLeadCount\(0\)/);
    expect(source).toMatch(/configuredDefaultWidgetKeys[\s\S]*widget\.widgetKey/);
    expect(source).toMatch(/if \(widgetKey === 'generic-missed-callified-leads'\) return \['all'\]/);
    expect(source).toMatch(/const Tile = Link/);
  });

  it('does not render global dashboard date filter controls', () => {
    renderDashboard();
    expect(screen.queryByRole('combobox', { name: 'Dashboard date preset' })).not.toBeInTheDocument();
    expect(screen.queryByLabelText('Dashboard date range')).not.toBeInTheDocument();
  });

  it('keeps date filtering out of the dashboard header', () => {
    renderDashboard();
    expect(screen.queryByRole('combobox', { name: 'Dashboard date preset' })).not.toBeInTheDocument();
    expect(screen.queryByLabelText('Dashboard date range')).not.toBeInTheDocument();
  });

  it('does not show an incomplete forecast as zero when an exchange rate is missing', async () => {
    fetchApi.mockImplementation((url) => {
      if (url.startsWith('/api/deals/stats')) return Promise.resolve({
        totalDeals: 2, wonCount: 1, wonValue: 100, expectedValue: null,
        fx: { missingRateCount: 1 }, byStage: [],
      });
      return Promise.resolve([]);
    });
    renderDashboard();
    await waitFor(() => expect(screen.getByText(/Affected revenue totals are unavailable/)).toBeInTheDocument());
    expect(screen.queryByText('Closed Revenue')).not.toBeInTheDocument();
  });

  it('counts only non-closed deals in the My Open Deals tile', async () => {
    fetchApi.mockImplementation((url) => {
      if (url.startsWith('/api/deals/stats')) return Promise.resolve({
        totalDeals: 8, wonCount: 2, lostCount: 1, winRate: 67, wonValue: 100, expectedValue: 50, byStage: [],
      });
      return Promise.resolve([]);
    });
    renderDashboard({ user: { id: 2, role: 'USER' }, tenant: { id: 8, vertical: 'wellness' } });
    await waitFor(() => expect(screen.getByText('My Open Deals').closest('h3').nextElementSibling).toHaveTextContent('5'));
    expect(screen.getByText('My Win Rate').closest('h3').nextElementSibling).toHaveTextContent('67.0%');
  });

  it('ignores stale global date parameters for the Generic CRM dashboard', async () => {
    fetchApi.mockImplementation((url) => {
      if (url.startsWith('/api/deals/stats')) return Promise.resolve({ totalDeals: 1 });
      if (url.startsWith('/api/deals?')) return Promise.resolve([]);
      return Promise.resolve([]);
    });
    renderDashboard(null, '/dashboard?from=2026-10-15&to=2026-10-20');

    await waitFor(() => expect(fetchApi.mock.calls.some(([url]) => url === '/api/deals/stats?currency=USD')).toBe(true));
    expect(screen.getByText('Total Deals').closest('a').getAttribute('href')).toBe('/pipeline');
  });

  it('keeps removed Generic CRM forecasts absent even with old global filters', async () => {
    fetchApi.mockImplementation((url) => {
      if (url.startsWith('/api/deals/stats')) {
        const params = new URL(url, 'http://localhost').searchParams;
        return Promise.resolve({
          totalDeals: params.has('from') ? 1 : 10,
          wonValue: params.has('from') ? 0 : 900,
          expectedValue: params.has('from') ? 125 : 900,
        });
      }
      return Promise.resolve([]);
    });

    renderDashboard(null, '/dashboard?from=2026-10-15&to=2026-10-20');

    await waitFor(() => {
      expect(screen.getByText('Total Deals').closest('.card')).toHaveTextContent('10');
    });
    expect(fetchApi.mock.calls.some(([url]) => url === '/api/deals/stats?currency=USD')).toBe(true);
  });

  it('does not render the removed Closed Revenue widget in Generic CRM', async () => {
    // The exact $5B-on-demo scenario from #567. The stats endpoint reports
    // 375 won / $5B even though the newest-10 list has no won deals — pre-fix,
    // the page rendered "$0". Post-fix, it must show the wonValue from /stats.
    fetchApi.mockImplementation((url) => {
      if (url.startsWith('/api/deals/stats')) {
        return Promise.resolve({
          totalDeals: 5381,
          totalValue: 7_500_000_000,
          wonCount: 375,
          wonValue: 5_000_000_000,
          lostCount: 200,
          lostValue: 800_000_000,
          expectedValue: 1_200_000_000,
          winRate: 65,
          byStage: [
            { stage: 'lead', count: 2000, value: 100_000_000 },
            { stage: 'contacted', count: 1500, value: 200_000_000 },
            { stage: 'proposal', count: 1306, value: 1_400_000_000 },
            { stage: 'won', count: 375, value: 5_000_000_000 },
            { stage: 'lost', count: 200, value: 800_000_000 },
          ],
        });
      }
      if (url.startsWith('/api/deals?')) {
        // Recent Deals list — newest 10. None are won (this is the demo scenario).
        return Promise.resolve([
          { id: 1, title: 'Recent A', stage: 'lead', amount: 1000, createdAt: new Date().toISOString() },
          { id: 2, title: 'Recent B', stage: 'contacted', amount: 2000, createdAt: new Date().toISOString() },
        ]);
      }
      if (url.startsWith('/api/contacts?count=1')) return Promise.resolve({ total: 3 });
      return Promise.resolve([]);
    });

    renderDashboard();

    await waitFor(() => expect(screen.getByText('Total Leads')).toBeInTheDocument());
    expect(screen.queryByText('Closed Revenue')).not.toBeInTheDocument();
    // Retired conversion metrics stay absent even with non-zero aggregates.
    expect(screen.queryByText('Conversion Rate')).not.toBeInTheDocument();
    expect(screen.queryByText('7.0%')).not.toBeInTheDocument();
  });

  it('drops removed widgets from stale Generic CRM customization drafts', () => {
    const source = readFileSync(resolve(__dirname, '../pages/Dashboard.jsx'), 'utf8');
    expect(source).toMatch(/const validWidgetKeys = new Set\(customizationCatalog\.map\(\(item\) => item\.key\)\)/);
    expect(source).toMatch(/savedDraft\.filter\(\(widget\) => validWidgetKeys\.has\(widget\.widgetKey\)\)/);
  });

  it('shows Generic CRM Won and Lost Deal cards with pipeline filters', async () => {
    fetchApi.mockImplementation((url) => {
      if (url === '/api/pipelines?fields=summary') return Promise.resolve([
        { id: 7, name: 'Sales Pipeline', isDefault: true },
        { id: 8, name: 'Renewals Pipeline', isDefault: false },
      ]);
      if (url.startsWith('/api/deals/stats')) return Promise.resolve({ totalDeals: 10, wonCount: 3, lostCount: 2 });
      if (url.startsWith('/api/pipeline_stages')) return Promise.resolve([]);
      return Promise.resolve([]);
    });

    renderDashboard();

    await waitFor(() => {
      expect(screen.getByText('Won Deals')).toBeInTheDocument();
      expect(screen.getByText('Lost Deals')).toBeInTheDocument();
      expect(screen.getByText('Won Deals').closest('.card')).toHaveTextContent('3');
      expect(screen.getByText('Lost Deals').closest('.card')).toHaveTextContent('2');
    });
    screen.getAllByRole('button', { name: /Filter (won|lost) deals by pipeline/i }).forEach((button) => fireEvent.click(button));
    expect(screen.getAllByRole('combobox', { name: 'Deal card pipeline' })).toHaveLength(2);
    expect(screen.queryByLabelText('Won deals in selected pipeline')).not.toBeInTheDocument();
    const lostDealsInfo = screen.getByLabelText('Lost deals in selected pipeline');
    expect(lostDealsInfo).toHaveAttribute('title', 'Lost deals in selected pipeline');
    expect(lostDealsInfo).toHaveClass('dashboard-deal-outcome-info--css-tooltip');
    expect(lostDealsInfo).toHaveRole('button');
    fireEvent.pointerEnter(lostDealsInfo);
    expect(lostDealsInfo).toHaveAttribute('data-info-tooltip', 'Lost deals in selected pipeline');
    expect(screen.getByRole('button', { name: 'View won deals' })).toHaveAttribute('data-href', '/pipeline?pipelineId=7&stage=won');
    expect(screen.getByRole('button', { name: 'View lost deals' })).toHaveAttribute('data-href', '/pipeline?pipelineId=7&stage=lost');
  });

  it('shows deals by sales owner with pipeline selection and owner filters', async () => {
    fetchApi.mockImplementation((url) => {
      if (url === '/api/pipelines?fields=summary') return Promise.resolve([{ id: 7, name: 'Sales Pipeline', isDefault: true }]);
      if (url.startsWith('/api/deals/stats')) return Promise.resolve({
        totalDeals: 4,
        byOwner: [{ ownerId: 11, name: 'Alex Sales', count: 3, totalAmount: 12500 }],
      });
      if (url.startsWith('/api/pipeline_stages')) return Promise.resolve([]);
      return Promise.resolve([]);
    });

    renderDashboard();

    await waitFor(() => {
      expect(screen.getByText('Deals by Sales Owner')).toBeInTheDocument();
      expect(screen.getByText('Alex Sales')).toBeInTheDocument();
      expect(screen.getByText('$12.5K')).toBeInTheDocument();
    });
    expect(screen.getByLabelText('Deal count and total amount by owner')).toBeInTheDocument();
    expect(screen.queryByText('Deal count and total amount by owner')).not.toBeInTheDocument();
    expect(document.querySelector('.dashboard-deals-by-owner-card .dashboard-default-panel-head > div > span'))
      .toHaveTextContent('Sales Pipeline');
    expect(screen.getByRole('combobox', { name: 'Sales owner pipeline' })).toHaveValue('7');
    expect(screen.getByRole('button', { name: 'View deals for Alex Sales' })).toHaveAttribute('data-href', '/pipeline?pipelineId=7&ownerId=11');
    const table = document.querySelector('.dashboard-deals-by-owner-table');
    const nameHeading = within(table).getByText('Name');
    const nameCell = nameHeading.closest('th');
    const dealsHeading = within(table).getByText('Deals');
    const amountHeading = within(table).getByText('Total amount');
    const ownerText = within(table).getByText('Alex Sales');
    const textRects = new Map([
      [nameHeading, { left: 100, right: 132, top: 108, bottom: 122 }],
      [dealsHeading, { left: 410, right: 444, top: 108, bottom: 122 }],
      [ownerText, { left: 100, right: 170, top: 148, bottom: 162 }],
      [amountHeading, { left: window.innerWidth - 90, right: window.innerWidth - 12, top: 108, bottom: 122 }],
    ]);
    for (const [element, rect] of textRects) {
      // Deliberately wider than the text, so whitespace must not trigger a tip.
      vi.spyOn(element, 'getBoundingClientRect').mockReturnValue({ left: rect.left, right: rect.left + 300, top: rect.top - 8, bottom: rect.bottom + 8 });
    }
    const rangeSpy = vi.spyOn(document, 'createRange').mockImplementation(() => {
      let element;
      return { selectNodeContents: (node) => { element = node; }, getClientRects: () => [textRects.get(element)] };
    });
    let tooltipWidth = 80;
    const originalRect = HTMLElement.prototype.getBoundingClientRect;
    const tooltipRectSpy = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function () {
      return this.matches('.dashboard-recent-lead-tooltip') ? { width: tooltipWidth } : originalRect.call(this);
    });
    try {
      for (const width of [80, 140]) {
        tooltipWidth = width;
        const textLeft = textRects.get(amountHeading).left;
        fireEvent.mouseEnter(amountHeading, { clientX: textLeft + 5, clientY: 115 });
        expect(screen.getByRole('tooltip')).toHaveTextContent(/^Total amount$/);
        expect(screen.getByRole('tooltip')).toHaveStyle({ left: `${Math.min(textLeft, window.innerWidth - width - 8)}px`, top: '92px' });
        fireEvent.mouseLeave(amountHeading);
      }
      fireEvent.mouseEnter(nameCell);
      fireEvent.focus(nameCell);
      expect(screen.queryByRole('tooltip')).toBeNull();
      fireEvent.mouseEnter(nameHeading, { clientX: 250, clientY: 115 });
      expect(screen.queryByRole('tooltip')).toBeNull();
      fireEvent.mouseMove(nameHeading, { clientX: 120, clientY: 128 });
      expect(screen.queryByRole('tooltip')).toBeNull();
      fireEvent.mouseMove(nameHeading, { clientX: 120, clientY: 115 });
      expect(screen.getByRole('tooltip')).toHaveTextContent(/^Name$/);
      fireEvent.mouseMove(nameHeading, { clientX: 250, clientY: 115 });
      expect(screen.queryByRole('tooltip')).toBeNull();
      fireEvent.mouseEnter(nameHeading, { clientX: 120, clientY: 115 });
      fireEvent.mouseLeave(nameHeading, { relatedTarget: nameCell });
      expect(screen.queryByRole('tooltip')).toBeNull();
      fireEvent.pointerEnter(dealsHeading, { clientX: 425, clientY: 115 });
      expect(screen.getByRole('tooltip')).toHaveTextContent(/^Deals$/);
      fireEvent.pointerLeave(dealsHeading, { relatedTarget: nameCell });
      fireEvent.pointerEnter(nameCell);
      expect(screen.queryByRole('tooltip')).toBeNull();
      fireEvent.mouseEnter(ownerText.closest('td'));
      expect(screen.queryByRole('tooltip')).toBeNull();
      fireEvent.mouseEnter(ownerText, { clientX: 120, clientY: 155 });
      expect(screen.getByRole('tooltip')).toHaveTextContent(/^Alex Sales$/);
      fireEvent.scroll(table.closest('.dashboard-scroll-hint'));
      expect(screen.queryByRole('tooltip')).toBeNull();
      fireEvent.mouseEnter(nameHeading, { clientX: 120, clientY: 115 });
      fireEvent.scroll(window);
      expect(screen.queryByRole('tooltip')).toBeNull();
      fireEvent.mouseEnter(nameHeading, { clientX: 120, clientY: 115 });
      fireEvent.mouseMove(document.body, { clientX: 600, clientY: 400 });
      expect(screen.queryByRole('tooltip')).toBeNull();
      fireEvent.mouseEnter(nameHeading, { clientX: 120, clientY: 115 });
      fireEvent.mouseLeave(document);
      expect(screen.queryByRole('tooltip')).toBeNull();
      fireEvent.mouseEnter(nameHeading, { clientX: 120, clientY: 115 });
      fireEvent.blur(window);
      expect(screen.queryByRole('tooltip')).toBeNull();
    } finally {
      rangeSpy.mockRestore();
      tooltipRectSpy.mockRestore();
    }
  });

  it('keeps the missed-call lead aggregate while skipping the removed contact summary request', async () => {
    fetchApi.mockImplementation((url) => {
      if (url.startsWith('/api/deals/stats')) return Promise.resolve({});
      if (url.startsWith('/api/deals?')) return Promise.resolve([]);
      if (url.startsWith('/api/contacts?count=1')) return Promise.resolve({ total: 2105 });
      return Promise.resolve([]);
    });

    renderDashboard();
    await waitFor(() => expect(screen.getByText('2,105')).toBeInTheDocument());
    expect(screen.getByText('Leads Not Yet Called').closest('.card')).toHaveTextContent('2,105');
    expect(fetchApi.mock.calls.some(([url]) => url === '/api/contacts?count=1')).toBe(false);
    expect(fetchApi).not.toHaveBeenCalledWith('/api/contacts');
  });

  it('Recent Deals widget reads from /api/deals?limit=10 (separate fetchApi call)', async () => {
    fetchApi.mockImplementation((url) => {
      if (url.startsWith('/api/deals/stats')) {
        return Promise.resolve({
          totalDeals: 100, totalValue: 500_000, wonCount: 10, wonValue: 50_000,
          expectedValue: 75_000, winRate: 50, byStage: [],
        });
      }
      if (url.startsWith('/api/deals?')) {
        return Promise.resolve([
          { id: 100, title: 'Most-recent X', stage: 'lead', amount: 1000, createdAt: new Date().toISOString() },
          { id: 101, title: 'Most-recent Y', stage: 'won', amount: 2000, createdAt: new Date().toISOString() },
        ]);
      }
      if (url.startsWith('/api/contacts?count=1')) return Promise.resolve({ total: 0 });
      return Promise.resolve([]);
    });

    renderDashboard();

    // Verify the SEPARATE fetchApi call to /api/deals?limit=10 happened.
    await waitFor(() => {
      const calls = fetchApi.mock.calls.map((c) => c[0]);
      expect(calls.some((u) => u.startsWith('/api/deals/stats'))).toBe(true);
      expect(calls.some((u) => /^\/api\/deals\?.*limit=10/.test(u))).toBe(true);
    });

    // Recent Deals widget shows the rows the limit=10 call returned.
    await waitFor(() => expect(screen.getByText('Most-recent X')).toBeInTheDocument());
    expect(screen.getByText('Most-recent Y')).toBeInTheDocument();
  });

  it('renders 0 (not "—" or NaN) when /api/deals/stats returns all-zero aggregates', async () => {
    // Regression pin: a brand-new tenant with zero deals must render "0" /
    // "$0" / "0%", not "—" or "NaN" or empty strings. The pre-fix code path
    // had a divide-by-zero guard that emitted em-dash for the conversion-rate
    // tile when there were no deals; the new path renders plain 0.
    fetchApi.mockImplementation((url) => {
      if (url.startsWith('/api/deals/stats')) {
        return Promise.resolve({
          totalDeals: 0, totalValue: 0, wonCount: 0, wonValue: 0,
          lostCount: 0, lostValue: 0, expectedValue: 0, winRate: 0, byStage: [],
        });
      }
      if (url.startsWith('/api/deals?')) return Promise.resolve([]);
      if (url.startsWith('/api/contacts?count=1')) return Promise.resolve({ total: 0 });
      return Promise.resolve([]);
    });

    renderDashboard();

    await waitFor(() => expect(screen.getByText('Total Deals')).toBeInTheDocument());
    expect(screen.getByText('Total Deals').closest('.card')).toHaveTextContent('0');
    expect(screen.queryByText('Expected Revenue')).not.toBeInTheDocument();
    expect(screen.queryByText('Total Contacts')).not.toBeInTheDocument();
    expect(screen.queryByText('Conversion Rate')).not.toBeInTheDocument();
    expect(screen.queryByText(/NaN/)).not.toBeInTheDocument();
  });

  it('Recent Deals widget shows "No deals in pipeline." when /api/deals returns []', async () => {
    fetchApi.mockImplementation((url) => {
      if (url.startsWith('/api/deals/stats')) {
        return Promise.resolve({
          totalDeals: 0, totalValue: 0, wonCount: 0, wonValue: 0,
          expectedValue: 0, winRate: 0, byStage: [],
        });
      }
      if (url.startsWith('/api/deals?')) return Promise.resolve([]);
      if (url.startsWith('/api/contacts?count=1')) return Promise.resolve({ total: 0 });
      return Promise.resolve([]);
    });

    renderDashboard();
    await waitFor(() => expect(screen.getByText('No deals in pipeline.')).toBeInTheDocument());
  });

  it('keeps the fixed all-time default layout independent from customization', () => {
    const source = readFileSync(resolve(__dirname, '../pages/Dashboard.jsx'), 'utf8');
    expect(source).toMatch(/const DEFAULT_GENERIC_DASHBOARD_WIDGET_KEYS = \[/);
    expect(source).toMatch(/const \[dashboardViewMode, setDashboardViewMode\] = useState\(\(\) => readDashboardViewMode\(dashboardCustomizationStorageKey\)\)/);
    expect(source).toMatch(/dashboardViewMode === 'default'[\s\S]*datePresets.*\['all'\]/);
    expect(source).toMatch(/applySavedLayout=\{isGenericCrm && dashboardViewMode === 'custom'\}/);
    expect(source).toMatch(/dashboardViewMode === 'custom'[\s\S]*Default layout/);
  });

  it('persists custom widget visibility and restores it after reload without changing role defaults', () => {
    const source = readFileSync(resolve(__dirname, '../pages/Dashboard.jsx'), 'utf8');
    expect(source).toMatch(/const \[customLayout, setCustomLayout\] = useState\(\(\) => \{[\s\S]*localStorage\.getItem\(dashboardCustomizationStorageKey\)/);
    expect(source).toMatch(/localStorage\.setItem\(dashboardCustomizationStorageKey, JSON\.stringify\(customLayout\)\)/);
    expect(source).toMatch(/const addableWidgets = customCatalog\.filter\(\(item\) => !customLayout\.some\(\(widget\) => widget\.widgetKey === item\.key\)\)/);
    expect(source).toMatch(/const saveCustomizer = async \(\) => \{[\s\S]*localStorage\.setItem\(dashboardCustomizationStorageKey, JSON\.stringify\(customLayout\)\)/);
    expect(source).toMatch(/const effectiveConfiguredWidgets = hasWidgetDraft && isGenericCrm/);
  });

  it('returns to the fixed default without deleting the customized layout', () => {
    const source = readFileSync(resolve(__dirname, '../pages/Dashboard.jsx'), 'utf8');
    expect(source).toMatch(/const useDefaultDashboardLayout = \(\) => \{[\s\S]*setDashboardViewMode\('default'\)/);
    expect(source).toMatch(/useDefaultDashboardLayout[\s\S]*setLayoutResetVersion/);
    expect(source).toMatch(/useDefaultDashboardLayout[\s\S]*setDashboardLayoutDraft\(null\)/);
    expect(source).toMatch(/useDefaultDashboardLayout[\s\S]*setIsCustomizing\(false\)/);
    expect(source).not.toMatch(/useDefaultDashboardLayout[\s\S]*removeItem\(dashboardCustomizationStorageKey\)/);
  });

  it('keeps customized comparison cards out of the fixed default layout', () => {
    const source = readFileSync(resolve(__dirname, '../pages/Dashboard.jsx'), 'utf8');
    expect(source).toMatch(/dashboardViewMode === 'custom' && comparisonConfig\.enabled/);
  });

  it('uses the reference dashboard structure only for the fixed default layout', () => {
    const source = readFileSync(resolve(__dirname, '../pages/Dashboard.jsx'), 'utf8');
    const css = readFileSync(resolve(__dirname, '../pages/Dashboard.css'), 'utf8');
    expect(source).toMatch(/function DefaultGenericDashboardLayout\(/);
    expect(source).toMatch(/className="dashboard-default-layout"/);
    expect(source).toMatch(/Deals by Stage/);
    expect(source).toMatch(/Change pipeline/);
    expect(source).toMatch(/Open Pipeline by Stage/);
    expect(source).toMatch(/Leads by Status/);
    expect(source).toMatch(/Recent 5 Deals/);
    expect(source).toMatch(/RecentDealsTable deals=\{recentDeals\.slice\(0, 5\)\}/);
    expect(source).toMatch(/<DashboardPipelineSelect ariaLabel="Change pipeline" value=\{selectedPipelineId\}/);
    expect(source).toMatch(/const pipelineQuery = selectedDashboardPipelineId/);
    expect(source).toMatch(/function DashboardPipelineSelect\(/);
    expect(source).not.toMatch(/dashboard-pipeline-select-button"[^>]*title=\{ariaLabel\}/);
    expect(css).toMatch(/dashboard-pipeline-select-button::after[\s\S]*display: none !important/);
    expect(source).toMatch(/role="listbox" aria-label=\{ariaLabel\}/);
    expect(source).toMatch(/dashboard-pipeline-select-list--upward/);
    expect(source).toMatch(/cardRect\.bottom - buttonRect\.bottom/);
    expect(source).toMatch(/generic \? \['SL No\.', 'Deal name'/);
    expect(source).toMatch(/deals\.slice\(0, 5\)\.map\(\(deal, index\)/);
    expect(source).toMatch(/<th>SL No\.<\/th><th>Name<\/th><th>Deals<\/th><th>Total amount<\/th>/);
    expect(source).toMatch(/rows\.map\(\(row, index\)/);
    expect(source).toMatch(/Recent 5 Leads/);
    expect(source).not.toMatch(/Your next actions/);
    expect(source).toMatch(/dashboardViewMode === 'default' && isGenericCrm/);
    expect(source).toMatch(/view-mode/);
    expect(source).toMatch(/isAvailableGenericDashboardWidget/);
    expect(css).toMatch(/\.dashboard-default-kpis[\s\S]*grid-template-columns/);
    expect(css).toMatch(/\.dashboard-default-main-grid[\s\S]*grid-template-columns/);
  });

});
