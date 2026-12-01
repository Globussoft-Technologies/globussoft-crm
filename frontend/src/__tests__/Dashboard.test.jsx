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
 *  - KPI tiles reflect stats.wonValue / stats.expectedValue / stats.totalDeals
 *    (not a list-reduce over /api/deals).
 *  - Recent Deals reads from a separate /api/deals?limit=10 fetchApi call.
 *  - Regression pin: zero aggregates render "0" / "0%" / "$0", not "—" or NaN.
 */
import React from 'react';
import { formatMoneyCompact } from '../utils/money';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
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
import Dashboard from '../pages/Dashboard';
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
// Revenue / Total Contacts / Recent Deals — the org-wide view). The page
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
  beforeEach(() => {
    fetchApi.mockReset();
    fetchApi.mockResolvedValue([]);
    sessionStorage.clear();
  });

  it('keeps configured Generic CRM widget titles and metrics consistent for USER', async () => {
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

    expect(await screen.findByText('Total Contacts')).toBeInTheDocument();
    await waitFor(() => expect(screen.getByText('Total Contacts').nextElementSibling).toHaveTextContent('7'));
    expect(screen.getByText('Deals Analytics')).toBeInTheDocument();
    expect(screen.getByText('Recent Deals')).toBeInTheDocument();
    expect(screen.getByText('Configured Deal')).toBeInTheDocument();
    expect(screen.queryByText('My Pending Tasks')).not.toBeInTheDocument();
    expect(screen.queryByText('My Pipeline')).not.toBeInTheDocument();
    expect(screen.getByRole('combobox', { name: 'Dashboard date preset' })).toBeInTheDocument();
    expect(screen.queryByText('My Closed Revenue')).not.toBeInTheDocument();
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
    expect(screen.getByText('My Pipeline')).toBeInTheDocument();
    expect(screen.queryByText('Total Contacts')).not.toBeInTheDocument();
  });

  it('keeps an explicitly empty role layout empty instead of restoring the fixed dashboard', async () => {
    fetchApi.mockImplementation((url) => {
      if (url === '/api/widgets/me') return Promise.resolve({
        role: { id: 3, key: 'USER', name: 'User' },
        widgets: [],
      });
      return Promise.resolve([]);
    });

    renderDashboard({ user: { id: 2, role: 'USER' } });

    expect(await screen.findByText(/No dashboard widgets are configured/i)).toBeInTheDocument();
    expect(screen.queryByText('My Closed Revenue')).not.toBeInTheDocument();
    expect(screen.getByRole('combobox', { name: 'Dashboard date preset' })).toBeInTheDocument();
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
      expect(urls).toContain('/api/contacts?count=1');
    });
    expect(screen.getByRole('combobox', { name: 'Dashboard date preset' })).toHaveValue('all');
    expect(screen.getByText('Total Deals').nextElementSibling).toHaveTextContent('3');
    expect(screen.getByText('Total Contacts').nextElementSibling).toHaveTextContent('2');
    expect(screen.getByText('Total Contacts').closest('a')).toHaveAttribute('href', '/leads');
  });

  it('renders dashboard date controls with All time as the default', () => {
    renderDashboard();
    expect(screen.getByRole('combobox', { name: 'Dashboard date preset' })).toHaveValue('all');
    expect(screen.getByLabelText('Dashboard date range')).toBeInTheDocument();
  });

  it('keeps selected presets in queries and links and can return to All time', async () => {
    renderDashboard();
    fireEvent.change(screen.getByLabelText('Dashboard date preset'), { target: { value: 'last30' } });
    await waitFor(() => {
      expect(screen.getByLabelText('Dashboard date preset')).toHaveValue('last30');
      const link = screen.getByText('Total Deals').closest('a').getAttribute('href');
      const params = new URL(link, 'http://localhost').searchParams;
      expect(params.get('from')).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      expect(params.get('to')).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      expect(fetchApi.mock.calls.some(([url]) => url.startsWith('/api/contacts?count=1&from='))).toBe(true);
    });
    fireEvent.change(screen.getByLabelText('Dashboard date preset'), { target: { value: 'all' } });
    await waitFor(() => expect(screen.getByLabelText('Dashboard date preset')).toHaveValue('all'));
    expect(screen.getByText('Total Deals').closest('a')).toHaveAttribute('href', '/pipeline');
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
    expect(screen.getByText('Expected Revenue').nextElementSibling).toHaveTextContent('Unavailable');
    expect(screen.getByText('Closed Revenue').nextElementSibling).toHaveTextContent('$100');
  });

  it('counts only non-closed deals in the My Open Deals tile', async () => {
    fetchApi.mockImplementation((url) => {
      if (url.startsWith('/api/deals/stats')) return Promise.resolve({
        totalDeals: 8, wonCount: 2, lostCount: 1, winRate: 67, wonValue: 100, expectedValue: 50, byStage: [],
      });
      return Promise.resolve([]);
    });
    renderDashboard({ user: { id: 2, role: 'USER' } });
    await waitFor(() => expect(screen.getByText('My Open Deals').nextElementSibling).toHaveTextContent('5'));
    expect(screen.getByText('My Win Rate').nextElementSibling).toHaveTextContent('67.0%');
  });

  it('honors URL date parameters and keeps the range in deal links', async () => {
    fetchApi.mockImplementation((url) => {
      if (url.startsWith('/api/deals/stats')) return Promise.resolve({ totalDeals: 1 });
      if (url.startsWith('/api/deals?')) return Promise.resolve([]);
      return Promise.resolve([]);
    });
    renderDashboard(null, '/dashboard?from=2026-10-15&to=2026-10-20');

    await waitFor(() => expect(fetchApi.mock.calls.some(([url]) => {
      if (!url.startsWith('/api/deals/stats?')) return false;
      const params = new URL(url, 'http://localhost').searchParams;
      return params.get('from') === '2026-10-15' && params.get('to') === '2026-10-20T23:59:59.999Z';
    })).toBe(true));
    expect(screen.getByText('Total Deals').closest('a').getAttribute('href')).toBe('/pipeline?from=2026-10-15&to=2026-10-20');
  });

  it('uses the selected date range for Generic CRM Expected Revenue', async () => {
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
      expect(screen.getByText('Expected Revenue').nextElementSibling).toHaveAttribute('title', '$125');
    });
    expect(fetchApi.mock.calls.some(([url]) => url === '/api/deals/stats?currency=USD')).toBe(false);
  });

  it('renders Closed Revenue from stats.wonValue (not a list reduce of /api/deals)', async () => {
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

    // Closed Revenue tile reflects stats.wonValue ($5B), not a sum over the
    // newest-10 list (which would render $0).
    await waitFor(() => expect(screen.getByText('Closed Revenue')).toBeInTheDocument());
    // Revenue tiles display compact amounts and expose the full value in their title.
    await waitFor(() => expect(screen.getByText('Closed Revenue').nextElementSibling).toHaveTextContent(formatMoneyCompact(5_000_000_000, { currency: 'USD', locale: 'en-US' })));
    expect(screen.getByText('Closed Revenue').nextElementSibling).toHaveAttribute('title', '$5,000,000,000');
    // Expected Revenue tile reflects stats.expectedValue.
    expect(screen.getByText('Expected Revenue').nextElementSibling).toHaveTextContent('$1.2B');
    expect(screen.getByText('Expected Revenue').nextElementSibling).toHaveAttribute('title', '$1,200,000,000');
    // Total Deals tile reflects stats.totalDeals.
    expect(screen.getByText('5381')).toBeInTheDocument();
    // #639 — Conversion Rate is now formatted by formatPercent (1 decimal,
    // canonical "0.0%"). 375/5381 * 100 ≈ 6.97 → "7.0%". Pre-#639 this was
    // Math.round-d to "7%".
    expect(screen.getByText('7.0%')).toBeInTheDocument();
  });

  it('shows the full contact count instead of the first 100 contacts', async () => {
    fetchApi.mockImplementation((url) => {
      if (url.startsWith('/api/deals/stats')) return Promise.resolve({});
      if (url.startsWith('/api/deals?')) return Promise.resolve([]);
      if (url.startsWith('/api/contacts?count=1')) return Promise.resolve({ total: 2105 });
      return Promise.resolve([]);
    });

    renderDashboard();
    await waitFor(() => expect(screen.getByText('2,105')).toBeInTheDocument());
    expect(fetchApi.mock.calls.some(([url]) => url === '/api/contacts?count=1')).toBe(true);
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

    await waitFor(() => expect(screen.getByText('Closed Revenue')).toBeInTheDocument());
    // $0 (USD) — Closed Revenue + Expected Revenue.
    expect(screen.getAllByText(formatMoneyCompact(0, { currency: 'USD', locale: 'en-US' })).length).toBeGreaterThanOrEqual(2);
    // Total Contacts + Total Deals — plain "0".
    expect(screen.getAllByText('0').length).toBeGreaterThanOrEqual(2);
    // Conversion Rate. #639 canonical 1-decimal format → "0.0%".
    expect(screen.getByText('0.0%')).toBeInTheDocument();
    // No NaN leaked into the KPI tiles. Note: em-dash IS the canonical
    // formatPercent fallback for null/undefined, but a zero-deals tenant
    // computes a real numeric 0 (not null) so we still expect "0.0%".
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
});
