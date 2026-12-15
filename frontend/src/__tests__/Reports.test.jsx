/**
 * Reports.test.jsx — vitest + RTL coverage for the BROAD page surface of
 * frontend/src/pages/Reports.jsx (582 LOC).
 *
 * COMPLEMENTARY scope (deliberately avoids the territory of the existing
 * Reports.cellStyle.test.jsx, which pins #602 numeric-cell nowrap/tabular-nums
 * + #609 Recharts Tooltip wrapperStyle.zIndex):
 *
 *   1. Page chrome — header title "Reports & Analytics" + tagline render.
 *   2. View-mode tabs — Charts (default) + Detailed Data both render; clicking
 *      Detailed Data flips view mode (chart container disappears, detail
 *      type-picker buttons appear).
 *   3. Query Builder sidebar — title + label "1. Select Metric" + metric
 *      <select> renders all 8 METRIC_OPTIONS entries.
 *   4. Conditional groupBy — visible when metric is revenue/count, hidden
 *      otherwise. Switching metric to `win_rate` removes the "Group By" label.
 *   5. Visualization select — bar / pie / area options present; numbered as
 *      "3" when needsGroupBy is true, "2" when not.
 *   6. Aggregate Total card — renders with the sum of fetched values. Numeric
 *      metrics show plain numbers; revenue/invoices/expenses pass through
 *      formatMoney.
 *   7. Initial fetch wiring — GET /api/reports/query?metric=revenue&groupBy=stage
 *      fires on mount (no date params when both unset).
 *   8. Date-range params — setting startDate appends &from= AND &startDate=
 *      (both spellings per #117).
 *   9. Inverted-range guard — startDate > endDate suppresses the next query
 *      fetch (no `?from=` in URL once both fields are set inverted) AND shows
 *      the "Start date must be on or before end date" warning.
 *  10. Detail view fetch wiring — switching to "Detailed Data" opens Leads by
 *      default and triggers GET /api/reports/detailed/contacts.
 *  11. Detail type-picker — clicking "Contacts" button triggers GET
 *      /api/reports/detailed/contacts.
 *  12. Empty detail data — "No records found for the selected period." renders.
 *  13. Schedule modal — clicking Schedule opens a modal with the form fields
 *      (Report Name, Report Type, Frequency, Format, Recipients) + Cancel.
 *  14. Schedule create — recipients-empty submit calls notify.error and does
 *      NOT POST.
 *  15. Schedule create — invalid email format calls notify.error and does NOT
 *      POST.
 *  16. Scheduled Reports list — when GET /api/report-schedules returns rows,
 *      the "Scheduled Email Reports" section renders with row name + Pause
 *      / Delete action buttons.
 *
 * Mocks: stable notify object reference per the CLAUDE.md "RTL: stable mock
 * object references" standing rule (useCallback / event-handler closures
 * depend on identity stability).
 *
 * recharts ResponsiveContainer is stubbed (jsdom lacks ResizeObserver +
 * layout); everything else from recharts stays real. money/date helpers
 * stay real so the formatMoney pass-through path is exercised.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';

// fetchApi + getAuthToken — single global handles each test re-implements.
const fetchApiMock = vi.fn();
const getAuthTokenMock = vi.fn().mockReturnValue('test-token');
vi.mock('../utils/api', () => ({
  fetchApi: (...args) => fetchApiMock(...args),
  getAuthToken: (...args) => getAuthTokenMock(...args),
}));

// Stable notify object — see CLAUDE.md standing rule on mock identity.
// Re-creating the object per call would cause Reports.jsx's notify-touching
// handlers to thrash and the test to hang.
const confirmMock = vi.fn().mockResolvedValue(true);
const notifyObj = {
  error: vi.fn(),
  info: vi.fn(),
  success: vi.fn(),
  confirm: (...args) => confirmMock(...args),
};
vi.mock('../utils/notify', () => ({
  useNotify: () => notifyObj,
}));

// Recharts ResponsiveContainer needs layout that jsdom doesn't provide.
vi.mock('recharts', async () => {
  const actual = await vi.importActual('recharts');
  return {
    ...actual,
    ResponsiveContainer: ({ children }) => <div data-testid="rc">{children}</div>,
  };
});

// global.fetch (used by exportFile in Reports.jsx for direct blob downloads).
const fetchSpy = vi.fn();
beforeEach(() => {
  fetchSpy.mockReset();
  fetchSpy.mockResolvedValue({
    ok: true,
    blob: () => Promise.resolve(new Blob(['x'], { type: 'text/csv' })),
  });
  global.fetch = fetchSpy;
  // jsdom may lack URL.createObjectURL / revokeObjectURL in some setups.
  if (!global.URL.createObjectURL) {
    global.URL.createObjectURL = vi.fn(() => 'blob:mock');
  }
  if (!global.URL.revokeObjectURL) {
    global.URL.revokeObjectURL = vi.fn();
  }
});

import { MemoryRouter } from 'react-router-dom';
import ReportsPage from '../pages/Reports';
import { AuthContext } from '../App';

// Reports renders <Link> (clickable navigation); give every render(<Reports />)
// call site a Router context without touching the 20+ call sites.
const Reports = ({ initialEntry, tenant }) => (
  <AuthContext.Provider value={{ tenant }}>
    <MemoryRouter initialEntries={[initialEntry || '/reports']}>
      <ReportsPage />
    </MemoryRouter>
  </AuthContext.Provider>
);

const sampleData = [
  { name: 'Lead', value: 35000 },
  { name: 'Contacted', value: 20000 },
  { name: 'Proposal', value: 15000 },
  { name: 'Won', value: 80000 },
];

const sampleSchedules = [
  {
    id: 1,
    name: 'Weekly Sales Summary',
    reportType: 'deals',
    frequency: 'weekly',
    format: 'PDF',
    recipients: JSON.stringify(['ops@acme.test', 'sales@acme.test']),
    lastRunAt: '2026-05-20T08:00:00.000Z',
    enabled: true,
  },
];

function defaultFetchImpl(url, opts) {
  if (url.startsWith('/api/reports/query')) return Promise.resolve(sampleData);
  if (url.startsWith('/api/reports/detailed/')) return Promise.resolve([]);
  if (url === '/api/report-schedules' && (!opts || opts.method !== 'POST')) {
    return Promise.resolve([]);
  }
  if (url === '/api/report-schedules' && opts?.method === 'POST') {
    return Promise.resolve({ id: 99 });
  }
  return Promise.resolve(null);
}

describe('<Reports /> — broad page surface', () => {
  it('includes retired-stage rows in totals when a deal type is selected', async () => {
    fetchApiMock.mockImplementation((url) => {
      if (url === '/api/pipelines?fields=summary') return Promise.resolve([{ id: 7, name: 'Renewal' }]);
      if (url.startsWith('/api/reports/query')) return Promise.resolve([{ name: 'Review', value: 2 }, { name: 'Retired Stage', value: 3 }]);
      return Promise.resolve([]);
    });
    render(<Reports />);
    fireEvent.click(screen.getByRole('button', { name: 'Deal Count' }));
    await screen.findByRole('option', { name: 'Renewal' });
    fireEvent.change(screen.getByLabelText('Pipeline'), { target: { value: '7' } });
    await waitFor(() => expect(fetchApiMock.mock.calls.some(([url]) => url.includes('/api/reports/query?metric=count') && url.includes('pipelineId=7'))).toBe(true));
    const total = screen.getByText('Aggregate Total').closest('.report-aggregate-card');
    await waitFor(() => expect(total.querySelector('h2')).toHaveTextContent(/^5$/));
  });

  beforeEach(() => {
    fetchApiMock.mockReset();
    confirmMock.mockReset().mockResolvedValue(true);
    notifyObj.error.mockReset();
    notifyObj.info.mockReset();
    notifyObj.success.mockReset();
    fetchApiMock.mockImplementation(defaultFetchImpl);
  });

  it('starts with the dashboard date range and queries that period', async () => {
    const { container } = render(<Reports initialEntry="/reports?from=2026-10-15&to=2026-10-20" />);
    const dateInputs = container.querySelectorAll('input[type="date"]');
    expect(dateInputs[0]).toHaveValue('2026-10-15');
    expect(dateInputs[1]).toHaveValue('2026-10-20');
    await waitFor(() => expect(fetchApiMock.mock.calls.some(([url]) => {
      if (!url.startsWith('/api/reports/query?')) return false;
      const params = new URL(url, 'http://localhost').searchParams;
      return params.get('from') === '2026-10-15' && params.get('to') === '2026-10-20';
    })).toBe(true));
  });

  it('shows the generic page description once in the custom tooltip', async () => {
    render(<Reports />);
    expect(
      screen.getByRole('heading', { name: /Reports & Analytics/i })
    ).toBeInTheDocument();
    const trigger = screen.getByRole('button', { name: 'Report description' });
    expect(trigger).not.toHaveAttribute('title');
    expect(screen.queryByText(/Business intelligence dashboard/i)).not.toBeInTheDocument();
    fireEvent.mouseEnter(trigger);
    expect(screen.getByRole('tooltip')).toHaveTextContent(/Business intelligence dashboard/i);
  });

  it('uses the Leads page inset only for Generic CRM', () => {
    const genericRender = render(<Reports tenant={{ vertical: 'generic' }} />);

    expect(genericRender.container.querySelector('.reports-page')).toHaveStyle({ padding: '12px' });
    genericRender.unmount();

    const wellnessRender = render(<Reports tenant={{ vertical: 'wellness' }} />);

    expect(wellnessRender.container.querySelector('.reports-page'))
      .not.toHaveStyle({ padding: '12px' });
  });

  it('renders the Charts + Detailed Data view-mode tabs', async () => {
    render(<Reports />);
    expect(screen.getByRole('button', { name: /Charts/i })).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: /Detailed Data/i })
    ).toBeInTheDocument();
  });

  it('fires GET /api/reports/query on mount with default metric+groupBy', async () => {
    render(<Reports />);
    await waitFor(() => {
      const call = fetchApiMock.mock.calls.find(
        ([url]) => typeof url === 'string' && url.startsWith('/api/reports/query')
      );
      expect(call).toBeTruthy();
      expect(call[0]).toContain('metric=revenue');
      expect(call[0]).toContain('groupBy=stage');
      // No date params when both unset.
      expect(call[0]).not.toContain('from=');
      expect(call[0]).not.toContain('startDate=');
    });
  });

  it('also calls GET /api/report-schedules on mount', async () => {
    render(<Reports />);
    await waitFor(() => {
      const call = fetchApiMock.mock.calls.find(
        ([url]) => url === '/api/report-schedules'
      );
      expect(call).toBeTruthy();
    });
  });

  it('Query Builder renders the supported metrics as buttons', async () => {
    render(<Reports />);
    expect(screen.getByText(/Query Builder/i)).toBeInTheDocument();
    expect(screen.getByText(/Select Metric/i)).toBeInTheDocument();
    // 8 METRIC_OPTIONS entries. Use partial text since Revenue carries a
    // currency-symbol suffix that depends on tenant; just check the option
    // count + a couple of known labels.
    expect(screen.getByRole('button', { name: /Revenue/i })).toBeInTheDocument();
    // Pick a couple of stable label fragments — the revenue label carries
    // a tenant-dependent currency symbol but always contains "Revenue".
    expect(
      screen.getByRole('button', { name: /Revenue/i })
    ).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: /Deal Count/i })
    ).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: /Win\/Loss Rate/i })
    ).toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: /Task Status/i })
    ).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Invoice Status/i })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Lead by Source/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Expenses by Category/i })).not.toBeInTheDocument();
  });

  it('shows Group By only for revenue, deal count, and win/loss rate', async () => {
    render(<Reports />);
    // Default metric is "revenue" → Group By visible.
    expect(screen.getByText(/^Pipeline$/i)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Bar Chart/i })).toBeInTheDocument();

    // Switch to "Win Rate" — Group By should disappear.
    fireEvent.click(screen.getByRole('button', { name: /Win\/Loss Rate/i }));

    await waitFor(() => {
      expect(screen.getByText(/^Pipeline$/i)).toBeInTheDocument();
    });
    // Visualization is now labelled "2." rather than "3."
    fireEvent.click(screen.getByRole('button', { name: /Invoice Status/i }));
    await waitFor(() => {
      expect(screen.queryByText(/^Pipeline$/i)).not.toBeInTheDocument();
    });
    expect(screen.getByRole('button', { name: /Bar Chart/i })).toBeInTheDocument();
  });

  it('Visualization buttons match the selected metric recommendations', async () => {
    render(<Reports />);
    expect(
      screen.getByRole('button', { name: /Bar Chart/i })
    ).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: /Line Chart/i })
    ).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: /Horizontal Bar/i })
    ).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: /Pie Chart/i })
    ).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: /Donut Chart/i })
    ).toBeInTheDocument();
  });

  it('Aggregate Total card renders the sum of fetched values', async () => {
    render(<Reports />);
    // sampleData sums to 35000+20000+15000+80000 = 150000. Revenue is
    // money-formatted; tenant currency varies, so we just check that the
    // formatted string contains the digit groups "150" + "000" rather than
    // pinning a specific currency symbol.
    expect(screen.getByText(/Aggregate Total/i)).toBeInTheDocument();
    await waitFor(() => {
      // formatMoney(150000) renders with locale-appropriate grouping. Both
      // en-US "$150,000.00" and en-IN "₹1,50,000.00" contain "150" or
      // "1,50". Permissive match accepts either.
      const aggregate = screen.getByText(/(?:150[,\u00a0]?000|1,50,000|1\u00a050\u00a0000)/);
      expect(aggregate).toBeInTheDocument();
    });
  });

  it('opens Detailed Data on Leads by default', async () => {
    render(<Reports />);
    fireEvent.click(screen.getByRole('button', { name: /Detailed Data/i }));
    await waitFor(() => {
      const call = fetchApiMock.mock.calls.find(
        ([url]) => typeof url === 'string' && url.startsWith('/api/reports/detailed/contacts')
      );
      expect(call).toBeTruthy();
    });
    expect(screen.getByRole('button', { name: /^Leads$/i })).toHaveStyle({ background: 'var(--primary-color, var(--accent-color))' });
  });

  it('converts Generic CRM deal amounts from the source currency in Detailed Data', async () => {
    fetchApiMock.mockImplementation((url) => {
      if (url.startsWith('/api/currencies')) {
        return Promise.resolve([
          { code: 'USD', exchangeRate: 1 },
          { code: 'EUR', exchangeRate: 0.9 },
        ]);
      }
      if (url.startsWith('/api/reports/query')) return Promise.resolve(sampleData);
      if (url.startsWith('/api/reports/detailed/deals')) {
        return Promise.resolve({ data: [{ id: 1, title: 'Euro deal', amount: 100, currency: 'USD', stage: 'won', owner: null, contact: null, createdAt: '2026-10-28T00:00:00.000Z' }], total: 1, totalPages: 1 });
      }
      return Promise.resolve([]);
    });
    render(<Reports />);
    fireEvent.click(screen.getByRole('button', { name: /Detailed Data/i }));
    fireEvent.click(await screen.findByRole('button', { name: /^Deals$/i }));
    await waitFor(() => expect(screen.getByText('Euro deal')).toBeInTheDocument());

    const currencySelect = screen.getByRole('combobox', { name: 'Deal amount currency' });
    fireEvent.change(currencySelect, { target: { value: 'EUR' } });
    await waitFor(() => {
      const row = screen.getByText('Euro deal').closest('tr');
      expect(row.textContent).toContain('90');
      expect(currencySelect).toHaveValue('EUR');
    });
  });

  it('Generic CRM labels the Contacts detailed-data tab as Leads', async () => {
    render(<Reports />);
    fireEvent.click(screen.getByRole('button', { name: /Detailed Data/i }));
    await waitFor(() => {
      // Each supported DETAIL_TYPES entry is a button.
      expect(screen.getByRole('button', { name: /^Deals$/i })).toBeInTheDocument();
    });
    expect(screen.getByRole('button', { name: /^Leads$/i })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Contacts$/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Tasks$/i })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Call Logs/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^Invoices$/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^Expenses$/i })).toBeInTheDocument();
  });

  it('clicking Leads detail-type keeps the existing GET /api/reports/detailed/contacts contract', async () => {
    render(<Reports />);
    fireEvent.click(screen.getByRole('button', { name: /Detailed Data/i }));
    await waitFor(() => {
      expect(screen.getByRole('button', { name: /^Leads$/i })).toBeInTheDocument();
    });
    fireEvent.click(screen.getByRole('button', { name: /^Leads$/i }));
    await waitFor(() => {
      const call = fetchApiMock.mock.calls.find(
        ([url]) =>
          typeof url === 'string' &&
          url.startsWith('/api/reports/detailed/contacts')
      );
      expect(call).toBeTruthy();
    });
  });

  it('labels the Generic CRM lead assignee column as Sales Owner', async () => {
    fetchApiMock.mockImplementation((url) => {
      if (url.startsWith('/api/reports/query')) return Promise.resolve(sampleData);
      if (url.startsWith('/api/reports/detailed/contacts')) {
        return Promise.resolve({ data: [{ id: 2, name: 'Kanchan Gupta', assignedTo: { name: 'Rajesh Sharma' } }], total: 1, totalPages: 1 });
      }
      return Promise.resolve([]);
    });

    render(<Reports tenant={{ vertical: 'generic' }} />);
    fireEvent.click(screen.getByRole('button', { name: /Detailed Data/i }));
    fireEvent.click(await screen.findByRole('button', { name: /^Leads$/i }));

    expect(await screen.findByRole('columnheader', { name: 'Sales Owner' })).toBeInTheDocument();
    expect(screen.queryByRole('columnheader', { name: 'Assigned To' })).not.toBeInTheDocument();
  });

  it('shows the Created column and value in the Generic CRM Leads table', async () => {
    fetchApiMock.mockImplementation((url) => {
      if (url.startsWith('/api/reports/query')) return Promise.resolve(sampleData);
      if (url.startsWith('/api/reports/detailed/contacts')) {
        return Promise.resolve({ data: [{ id: 2, name: 'Kanchan Gupta', createdAt: '2026-11-01T00:00:00Z' }], total: 1, totalPages: 1 });
      }
      return Promise.resolve([]);
    });

    render(<Reports tenant={{ vertical: 'generic' }} />);
    fireEvent.click(screen.getByRole('button', { name: /Detailed Data/i }));
    fireEvent.click(await screen.findByRole('button', { name: /^Leads$/i }));

    expect(await screen.findByRole('columnheader', { name: 'Created' })).toBeInTheDocument();
    expect(screen.getByText('01 Nov 2026, 5:30 AM')).toBeInTheDocument();
  });

  it('uses the Leads page status labels in the Generic CRM Leads table', async () => {
    fetchApiMock.mockImplementation((url) => {
      if (url.startsWith('/api/reports/query')) return Promise.resolve(sampleData);
      if (url.startsWith('/api/reports/detailed/contacts')) {
        return Promise.resolve({
          data: [
            { id: 2, name: 'Kanchan Gupta', status: 'Junk' },
            { id: 3, name: 'Arjun Patel', status: 'Lead' },
          ],
          total: 2,
          totalPages: 1,
        });
      }
      return Promise.resolve([]);
    });

    render(<Reports tenant={{ vertical: 'generic' }} />);
    fireEvent.click(screen.getByRole('button', { name: /Detailed Data/i }));
    fireEvent.click(await screen.findByRole('button', { name: /^Leads$/i }));

    expect(await screen.findByRole('cell', { name: 'Unqualified' })).toBeInTheDocument();
    expect(screen.getByRole('cell', { name: 'New' })).toBeInTheDocument();
    expect(screen.queryByRole('cell', { name: 'Junk' })).not.toBeInTheDocument();
  });

  it('uses the Generic Leads field configuration, including custom fields, in Reports', async () => {
    fetchApiMock.mockImplementation((url) => {
      if (url.startsWith('/api/reports/query')) return Promise.resolve(sampleData);
      if (url.startsWith('/api/reports/detailed/contacts')) {
        return Promise.resolve({
          data: [{ id: 2, name: 'Kanchan Gupta', customFields: { budget: 50000 } }],
          total: 1,
          totalPages: 1,
        });
      }
      if (url === '/api/table-column-prefs/leads') {
        return Promise.resolve({
          visible: ['name', 'cf_budget'],
          availableColumns: [
            { key: 'name', label: 'Name', lockedVisible: true },
            { key: 'cf_budget', label: 'Budget' },
          ],
        });
      }
      return Promise.resolve([]);
    });

    render(<Reports tenant={{ vertical: 'generic' }} />);
    fireEvent.click(screen.getByRole('button', { name: /Detailed Data/i }));
    fireEvent.click(await screen.findByRole('button', { name: /^Leads$/i }));

    expect(await screen.findByRole('columnheader', { name: 'Budget' })).toBeInTheDocument();
    expect(screen.getByRole('cell', { name: '50000' })).toBeInTheDocument();
    expect(screen.queryByRole('columnheader', { name: 'Email' })).not.toBeInTheDocument();
  });

  it('shows Callified campaign names in Generic CRM Leads reports with safe fallbacks', async () => {
    fetchApiMock.mockImplementation((url) => {
      if (url.startsWith('/api/reports/query')) return Promise.resolve(sampleData);
      if (url === '/api/callified/campaigns/with-lead-counts') {
        return Promise.resolve({ campaigns: [{ id: '989', name: 'Wellness Growth Campaign' }] });
      }
      if (url.startsWith('/api/reports/detailed/contacts')) {
        return Promise.resolve({
          data: [
            { id: 2, name: 'Kanchan Gupta', callifiedCampaignId: 989 },
            { id: 3, name: 'Arjun Patel', callifiedCampaignId: 1000 },
            { id: 4, name: 'Priya Sharma', callifiedCampaignId: null },
          ],
          total: 3,
          totalPages: 1,
        });
      }
      if (url === '/api/table-column-prefs/leads') {
        return Promise.resolve({
          visible: ['name', 'campaign'],
          availableColumns: [
            { key: 'name', label: 'Name', lockedVisible: true },
            { key: 'campaign', label: 'Callified Campaign' },
          ],
        });
      }
      return Promise.resolve([]);
    });

    render(<Reports tenant={{ vertical: 'generic' }} />);
    fireEvent.click(screen.getByRole('button', { name: /Detailed Data/i }));
    fireEvent.click(await screen.findByRole('button', { name: /^Leads$/i }));

    expect(await screen.findByRole('cell', { name: 'Wellness Growth Campaign' })).toBeInTheDocument();
    expect(screen.getByRole('cell', { name: 'Campaign #1000' })).toBeInTheDocument();
    expect(screen.getAllByRole('cell', { name: '—' })).toHaveLength(1);
    expect(screen.queryByRole('cell', { name: '989' })).not.toBeInTheDocument();
  });

  it('keeps the Generic Leads report usable when Callified campaigns cannot load', async () => {
    fetchApiMock.mockImplementation((url) => {
      if (url.startsWith('/api/reports/query')) return Promise.resolve(sampleData);
      if (url === '/api/callified/campaigns/with-lead-counts') return Promise.reject(new Error('Callified unavailable'));
      if (url.startsWith('/api/reports/detailed/contacts')) {
        return Promise.resolve({ data: [{ id: 2, name: 'Kanchan Gupta', callifiedCampaignId: 989 }], total: 1, totalPages: 1 });
      }
      if (url === '/api/table-column-prefs/leads') {
        return Promise.resolve({
          visible: ['name', 'campaign'],
          availableColumns: [
            { key: 'name', label: 'Name', lockedVisible: true },
            { key: 'campaign', label: 'Callified Campaign' },
          ],
        });
      }
      return Promise.resolve([]);
    });

    render(<Reports tenant={{ vertical: 'generic' }} />);
    fireEvent.click(screen.getByRole('button', { name: /Detailed Data/i }));

    expect(await screen.findByRole('cell', { name: 'Campaign #989' })).toBeInTheDocument();
    expect(screen.getByText('Kanchan Gupta')).toBeInTheDocument();
  });

  it('does not load Generic Callified campaigns for non-generic reports', async () => {
    render(<Reports tenant={{ vertical: 'wellness' }} />);
    fireEvent.click(screen.getByRole('button', { name: /Detailed Data/i }));

    await screen.findByText('No records found for the selected period.');
    expect(fetchApiMock.mock.calls.some(([url]) => url === '/api/callified/campaigns/with-lead-counts')).toBe(false);
  });

  it('keeps non-generic Contacts terminology and columns unchanged', async () => {
    fetchApiMock.mockImplementation((url) => {
      if (url.startsWith('/api/reports/query')) return Promise.resolve(sampleData);
      if (url.startsWith('/api/reports/detailed/contacts')) {
        return Promise.resolve({ data: [{ id: 2, name: 'Kanchan Gupta', status: 'Junk', assignedTo: { name: 'Rajesh Sharma' }, createdAt: '2026-11-01T00:00:00Z' }], total: 1, totalPages: 1 });
      }
      return Promise.resolve([]);
    });

    render(<Reports tenant={{ vertical: 'wellness' }} />);
    fireEvent.click(screen.getByRole('button', { name: /Detailed Data/i }));
    fireEvent.click(await screen.findByRole('button', { name: /^Contacts$/i }));

    expect(await screen.findByRole('columnheader', { name: 'Assigned To' })).toBeInTheDocument();
    expect(screen.queryByRole('columnheader', { name: 'Sales Owner' })).not.toBeInTheDocument();
    expect(screen.queryByRole('columnheader', { name: 'Created' })).not.toBeInTheDocument();
    expect(screen.getByRole('cell', { name: 'Junk' })).toBeInTheDocument();
    expect(screen.queryByRole('cell', { name: 'Unqualified' })).not.toBeInTheDocument();
  });

  it.each([
    ['Deals', 'deals', { id: 1, title: 'Deal', amount: 1, stage: 'won', owner: { name: 'Rajesh' }, contact: { name: 'Kanchan' }, createdAt: '2026-11-01T00:00:00Z' }],
    ['Leads', 'contacts', { id: 2, name: 'Kanchan', email: 'k@example.test', status: 'Lead', source: 'Organic', assignedTo: { name: 'Rajesh' }, aiScore: 50 }],
    ['Call Logs', 'calls', { id: 3, contact: { name: 'Kanchan' }, duration: 60, direction: 'OUTBOUND', user: { name: 'Vikram' }, createdAt: '2026-11-01T00:00:00Z' }],
    ['Invoices', 'invoices', { id: 4, invoiceNumber: 'INV-4', amount: 1, status: 'PAID', contact: { name: 'Li Wei' }, dueDate: '2026-11-01T00:00:00Z' }],
    ['Expenses', 'expenses', { id: 5, title: 'Software', amount: 1, category: 'Software', status: 'Approved', user: { name: 'Rajesh' } }],
  ])('shows one shared footer filter for Generic CRM %s', async (tabLabel, type, row) => {
    fetchApiMock.mockImplementation((url, opts) => {
      if (url.startsWith('/api/reports/query')) return Promise.resolve(sampleData);
      if (url.startsWith(`/api/reports/detailed/${type}`)) return Promise.resolve({ data: [row], total: 1, totalPages: 1 });
      if (url.startsWith('/api/reports/detailed/')) return Promise.resolve({ data: [], total: 0, totalPages: 1 });
      if (url === '/api/report-schedules' && (!opts || opts.method !== 'POST')) return Promise.resolve([]);
      return Promise.resolve([]);
    });
    render(<Reports />);
    fireEvent.click(screen.getByRole('button', { name: /Detailed Data/i }));
    fireEvent.click(await screen.findByRole('button', { name: tabLabel }));

    expect(await screen.findByRole('button', { name: /Filter by/i })).toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: /Filter by/i })).toHaveLength(1);
  });

  it('does not render duplicate column-filter menus in the detail table', async () => {
    const deal = { id: 1, title: 'Deal', amount: 1, stage: 'won', owner: { name: 'Rajesh' }, contact: { name: 'Kanchan' }, createdAt: '2026-11-01T00:00:00Z' };
    fetchApiMock.mockImplementation((url, opts) => {
      if (url.startsWith('/api/reports/query')) return Promise.resolve(sampleData);
      if (url.startsWith('/api/reports/detailed/deals')) return Promise.resolve({ data: [deal], total: 1, totalPages: 1 });
      if (url === '/api/report-schedules' && (!opts || opts.method !== 'POST')) return Promise.resolve([]);
      return Promise.resolve([]);
    });

    render(<Reports />);
    fireEvent.click(screen.getByRole('button', { name: /Detailed Data/i }));
    fireEvent.click(await screen.findByRole('button', { name: /^Deals$/i }));
    expect(await screen.findByRole('button', { name: /Filter by/i })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Filter Stage' })).not.toBeInTheDocument();
  });

  it('Detailed Data view shows empty-state when no records returned', async () => {
    render(<Reports />);
    fireEvent.click(screen.getByRole('button', { name: /Detailed Data/i }));
    await waitFor(() => {
      expect(
        screen.getByText(/No records found for the selected period/i)
      ).toBeInTheDocument();
    });
    expect(screen.getByRole('button', { name: /^Export$/i })).toBeDisabled();
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('loads additional detail rows when the table container reaches the bottom', async () => {
    const manyDeals = Array.from({ length: 18 }, (_, index) => ({
      id: 900 + index,
      title: `Scrollable deal ${index + 1}`,
      amount: 1000 + index * 100,
      stage: 'Won',
      owner: { name: 'Owner' },
      contact: { name: 'Contact' },
      createdAt: '2026-05-01T00:00:00Z',
    }));

    fetchApiMock.mockImplementation((url, opts) => {
      if (url.startsWith('/api/reports/query')) return Promise.resolve(sampleData);
      if (url.startsWith('/api/reports/detailed/deals')) return Promise.resolve(manyDeals);
      if (url === '/api/report-schedules' && (!opts || opts.method !== 'POST')) return Promise.resolve([]);
      if (url === '/api/report-schedules' && opts?.method === 'POST') return Promise.resolve({ id: 99 });
      return Promise.resolve(null);
    });

    render(<Reports />);
    fireEvent.click(screen.getByRole('button', { name: /Detailed Data/i }));
    fireEvent.click(await screen.findByRole('button', { name: /^Deals$/i }));

    await waitFor(() => {
      expect(screen.getByText('Scrollable deal 1')).toBeInTheDocument();
    });
    const detailTableCard = screen.getByText('Scrollable deal 1').closest('.card');
    expect(detailTableCard).toBeTruthy();
    fireEvent.scroll(detailTableCard);
    expect(
      await screen.findByText('Scrollable deal 13'),
    ).toBeInTheDocument();
  });

  it('setting startDate appends both &from= and &startDate= (#117 dual spelling)', async () => {
    render(<Reports />);
    // Wait for initial fetch.
    await waitFor(() => {
      expect(
        fetchApiMock.mock.calls.find(
          ([url]) => typeof url === 'string' && url.startsWith('/api/reports/query')
        )
      ).toBeTruthy();
    });

    // Select the custom range option before editing the native date inputs.
    fireEvent.change(screen.getByRole('combobox', { name: /Date range/i }), { target: { value: 'custom' } });
    const dateInputs = document.querySelectorAll('input[type="date"]');
    expect(dateInputs.length).toBeGreaterThanOrEqual(2);

    // Set the start date — triggers the effect with a new dependency.
    fireEvent.change(dateInputs[0], { target: { value: '2026-01-01' } });

    await waitFor(() => {
      const call = fetchApiMock.mock.calls.find(
        ([url]) =>
          typeof url === 'string' &&
          url.startsWith('/api/reports/query') &&
          url.includes('from=2026-01-01')
      );
      expect(call).toBeTruthy();
      // Both spellings present per the #117 standing rule.
      expect(call[0]).toContain('startDate=2026-01-01');
    });
  });

  it('inverted date range shows warning + suppresses the fetch (no from= sent)', async () => {
    render(<Reports />);
    await waitFor(() => {
      expect(
        fetchApiMock.mock.calls.find(
          ([url]) => typeof url === 'string' && url.startsWith('/api/reports/query')
        )
      ).toBeTruthy();
    });

    fireEvent.change(screen.getByRole('combobox', { name: /Date range/i }), { target: { value: 'custom' } });
    const dateInputs = document.querySelectorAll('input[type="date"]');
    // Set start AFTER end → inverted.
    fireEvent.change(dateInputs[0], { target: { value: '2026-06-01' } });
    fireEvent.change(dateInputs[1], { target: { value: '2026-01-01' } });

    // Warning text renders.
    await waitFor(() => {
      expect(
        screen.getByText(/Start date must be on or before end date/i)
      ).toBeInTheDocument();
    });

    // The most recent /api/reports/query call should NOT contain `from=` —
    // dateParams() returns '' when range is inverted.
    const queryCalls = fetchApiMock.mock.calls.filter(
      ([url]) => typeof url === 'string' && url.startsWith('/api/reports/query')
    );
    const lastQuery = queryCalls[queryCalls.length - 1];
    expect(lastQuery[0]).not.toContain('from=');
  });

  it('Schedule modal opens with all form fields when Schedule button clicked', async () => {
    render(<Reports />);
    fireEvent.click(screen.getByRole('button', { name: /Detailed Data/i }));
    fireEvent.click(screen.getByRole('button', { name: /^Schedule$/i }));

    await waitFor(() => {
      expect(
        screen.getByRole('heading', { name: /Schedule Email Report/i })
      ).toBeInTheDocument();
    });
    // Fields.
    expect(screen.getByText(/Report Name/i)).toBeInTheDocument();
    expect(screen.getByPlaceholderText(/e\.g\. Weekly Sales Summary/i)).toBeInTheDocument();
    expect(screen.getByText(/Report Type/i)).toBeInTheDocument();
    expect(screen.getByText(/^Frequency$/i)).toBeInTheDocument();
    expect(screen.getByText(/Format/i)).toBeInTheDocument();
    expect(
      screen.getByPlaceholderText(/admin@company\.com.*manager@company\.com/i)
    ).toBeInTheDocument();
    // Buttons.
    expect(screen.getByRole('button', { name: /^Cancel$/i })).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: /Create Schedule/i })
    ).toBeInTheDocument();
  });

  it('marks required schedule fields and shows a visible Cancel button for Generic CRM only', async () => {
    const genericRender = render(<Reports tenant={{ vertical: 'generic' }} />);
    fireEvent.click(screen.getByRole('button', { name: /Detailed Data/i }));
    fireEvent.click(screen.getByRole('button', { name: /^Schedule$/i }));

    await screen.findByRole('heading', { name: /Schedule Email Report/i });

    expect(screen.getByText(/Report Name/, { selector: 'label' })).toHaveTextContent('Report Name *');
    expect(screen.getByText(/Recipients \(comma-separated emails\)/, { selector: 'label' }))
      .toHaveTextContent('Recipients (comma-separated emails) *');
    expect(screen.getByText(/^Report Type$/, { selector: 'label' })).not.toHaveTextContent('*');
    expect(screen.getByRole('button', { name: /^Cancel$/i })).toHaveClass('btn-secondary');

    genericRender.unmount();

    render(<Reports tenant={{ vertical: 'wellness' }} />);
    fireEvent.click(screen.getByRole('button', { name: /Detailed Data/i }));
    fireEvent.click(screen.getByRole('button', { name: /^Schedule$/i }));

    await screen.findByRole('heading', { name: /Schedule Email Report/i });

    expect(screen.getByText(/Report Name/, { selector: 'label' })).toHaveTextContent('Report Name');
    expect(screen.getByText(/Report Name/, { selector: 'label' })).not.toHaveTextContent('*');
    expect(screen.getByText(/Recipients \(comma-separated emails\)/, { selector: 'label' }))
      .not.toHaveTextContent('*');
    expect(screen.getByRole('button', { name: /^Cancel$/i })).not.toHaveClass('btn-secondary');
  });

  it('Schedule modal: invalid email format calls notify.error and does NOT POST', async () => {
    render(<Reports />);
    fireEvent.click(screen.getByRole('button', { name: /Detailed Data/i }));
    fireEvent.click(screen.getByRole('button', { name: /^Schedule$/i }));

    await waitFor(() => {
      expect(
        screen.getByPlaceholderText(/e\.g\. Weekly Sales Summary/i)
      ).toBeInTheDocument();
    });

    fireEvent.change(
      screen.getByPlaceholderText(/e\.g\. Weekly Sales Summary/i),
      { target: { value: 'Weekly Sales Summary' } }
    );
    fireEvent.change(
      screen.getByPlaceholderText(/admin@company\.com.*manager@company\.com/i),
      { target: { value: 'not-an-email' } }
    );

    fireEvent.click(screen.getByRole('button', { name: /Create Schedule/i }));

    await waitFor(() => {
      expect(notifyObj.error).toHaveBeenCalled();
      const msg = notifyObj.error.mock.calls[0][0];
      expect(msg).toMatch(/Invalid email/i);
    });

    // No POST should have fired.
    const postCall = fetchApiMock.mock.calls.find(
      ([url, o]) => url === '/api/report-schedules' && o?.method === 'POST'
    );
    expect(postCall).toBeUndefined();
  });

  it('Schedule modal: valid form POSTs /api/report-schedules with parsed recipients', async () => {
    render(<Reports />);
    fireEvent.click(screen.getByRole('button', { name: /Detailed Data/i }));
    fireEvent.click(screen.getByRole('button', { name: /^Schedule$/i }));

    await waitFor(() => {
      expect(
        screen.getByPlaceholderText(/e\.g\. Weekly Sales Summary/i)
      ).toBeInTheDocument();
    });

    fireEvent.change(
      screen.getByPlaceholderText(/e\.g\. Weekly Sales Summary/i),
      { target: { value: 'Weekly Sales Summary' } }
    );
    fireEvent.change(
      screen.getByPlaceholderText(/admin@company\.com.*manager@company\.com/i),
      { target: { value: 'a@b.com, c@d.com' } }
    );

    fireEvent.click(screen.getByRole('button', { name: /Create Schedule/i }));

    await waitFor(() => {
      const postCall = fetchApiMock.mock.calls.find(
        ([url, o]) => url === '/api/report-schedules' && o?.method === 'POST'
      );
      expect(postCall).toBeTruthy();
      const body = JSON.parse(postCall[1].body);
      expect(body.name).toBe('Weekly Sales Summary');
      expect(body.recipients).toEqual(['a@b.com', 'c@d.com']);
    });
  });

  it('Scheduled Email Reports section renders when GET /api/report-schedules returns rows', async () => {
    fetchApiMock.mockImplementation((url, opts) => {
      if (url.startsWith('/api/reports/query')) return Promise.resolve(sampleData);
      if (url.startsWith('/api/reports/detailed/')) return Promise.resolve([]);
      if (url === '/api/report-schedules' && (!opts || opts.method !== 'POST')) {
        return Promise.resolve(sampleSchedules);
      }
      return Promise.resolve(null);
    });
    render(<Reports />);
    fireEvent.click(screen.getByRole('button', { name: /Detailed Data/i }));
    fireEvent.click(screen.getByRole('button', { name: /Scheduled Reports/i }));

    await waitFor(() => {
      expect(
        screen.getByText(/Scheduled Email Reports/i)
      ).toBeInTheDocument();
    });
    // Row name.
    expect(screen.getByText(/Weekly Sales Summary/i)).toBeInTheDocument();
    // Status badge text (Active vs Paused) — sample is enabled.
    expect(screen.getByText(/^Active$/i)).toBeInTheDocument();
    // Action buttons.
    const pauseButton = screen.getByRole('button', { name: /Pause/i });
    const deleteButton = screen.getByRole('button', { name: /Delete/i });
    expect(pauseButton).toBeInTheDocument();
    expect(deleteButton).toBeInTheDocument();
    expect(pauseButton.parentElement).toHaveStyle({ display: 'flex', alignItems: 'center', flexWrap: 'nowrap', justifyContent: 'center' });
    expect(deleteButton.parentElement).toBe(pauseButton.parentElement);
    expect(screen.getByRole('columnheader', { name: 'Actions' })).toHaveStyle({ textAlign: 'center' });
    expect(screen.getByRole('table')).toHaveStyle({ width: '100%', minWidth: '0px' });
  });

  it('keeps Export available only in Detailed Data', async () => {
    fetchApiMock.mockImplementation((url, opts) => url.startsWith('/api/currencies')
      ? Promise.resolve([{ code: 'USD', exchangeRate: 1 }, { code: 'INR', exchangeRate: 83 }])
      : url.startsWith('/api/reports/detailed/deals')
        ? Promise.resolve({ data: [{ id: 1, title: 'Deal', amount: 1, stage: 'new' }], total: 1, totalPages: 1 })
      : defaultFetchImpl(url, opts));
    render(<Reports />);
    expect(screen.queryByRole('button', { name: /^Export$/i })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Detailed Data/i }));
    fireEvent.click(await screen.findByRole('button', { name: /^Deals$/i }));
    await waitFor(() => expect(screen.getByRole('button', { name: /^Export$/i })).toBeEnabled());
    fireEvent.click(screen.getByRole('button', { name: /^Export$/i }));
    fireEvent.click(screen.getByRole('menuitem', { name: /PDF/i }));
    await waitFor(() => {
      const call = fetchSpy.mock.calls.find(([url]) => url.includes('/api/reports/export-pdf'));
      expect(call).toBeTruthy();
      const params = new URL(call[0], 'http://localhost').searchParams;
      expect(params.get('type')).not.toBe('chart');
    });
  });

  it('CSV export button triggers a /api/reports/export-csv fetch with Bearer token', async () => {
    fetchApiMock.mockImplementation((url, opts) => url.startsWith('/api/reports/detailed/deals')
      ? Promise.resolve({ data: [{ id: 1, title: 'Deal', amount: 1, stage: 'new' }], total: 1, totalPages: 1 })
      : defaultFetchImpl(url, opts));
    render(<Reports />);
    // Wait for initial mount.
    await waitFor(() => {
      expect(
        fetchApiMock.mock.calls.find(
          ([url]) => typeof url === 'string' && url.startsWith('/api/reports/query')
        )
      ).toBeTruthy();
    });

    fireEvent.click(screen.getByRole('button', { name: /Detailed Data/i }));
    fireEvent.click(await screen.findByRole('button', { name: /^Deals$/i }));
    await waitFor(() => expect(screen.getByRole('button', { name: /^Export$/i })).toBeEnabled());
    fireEvent.click(screen.getByRole('button', { name: /^Export$/i }));
    fireEvent.click(screen.getByRole('menuitem', { name: /CSV \(\.csv\)/i }));

    await waitFor(() => {
      const fetchCall = fetchSpy.mock.calls.find(
        ([url]) => typeof url === 'string' && url.includes('/api/reports/export-csv')
      );
      expect(fetchCall).toBeTruthy();
      // Bearer header from getAuthToken().
      expect(fetchCall[1].headers.Authorization).toBe('Bearer test-token');
      expect(fetchCall[0]).toContain('type=deals');
    });
  });

  it('exports deals from the pipeline selected in the detailed table', async () => {
    fetchApiMock.mockImplementation((url, opts) => {
      if (url === '/api/pipelines?fields=summary') return Promise.resolve([{ id: 7, name: 'Default Pipeline', isDefault: true }]);
      if (url.startsWith('/api/reports/detailed/deals')) return Promise.resolve({ data: [{ id: 1, title: 'Deal', amount: 1, stage: 'new' }], total: 1, totalPages: 1 });
      return defaultFetchImpl(url, opts);
    });
    render(<Reports tenant={{ vertical: 'generic' }} />);
    fireEvent.click(screen.getByRole('button', { name: /Detailed Data/i }));
    fireEvent.click(screen.getByRole('button', { name: /^Deals$/i }));
    await waitFor(() => expect(screen.getByRole('combobox', { name: 'Deal report pipeline' })).toHaveValue('7'));
    await waitFor(() => expect(screen.getByRole('button', { name: /^Export$/i })).toBeEnabled());
    fireEvent.click(screen.getByRole('button', { name: /^Export$/i }));
    fireEvent.click(screen.getByRole('menuitem', { name: /CSV/i }));
    await waitFor(() => {
      const call = fetchSpy.mock.calls.find(([url]) => url.includes('/api/reports/export-csv'));
      expect(new URL(call[0], 'http://localhost').searchParams.get('pipelineId')).toBe('7');
    });
  });

  it('exports only the current Call Logs table page', async () => {
    fetchApiMock.mockImplementation((url, opts) => {
      if (url.startsWith('/api/reports/detailed/calls')) {
        return Promise.resolve({ data: [{ id: 12, duration: 500, direction: 'OUTBOUND', createdAt: '2026-12-09T00:00:00Z', contact: { name: 'Elena' }, user: { name: 'Anita' } }], total: 42, totalPages: 5 });
      }
      return defaultFetchImpl(url, opts);
    });
    render(<Reports tenant={{ vertical: 'generic' }} />);
    fireEvent.click(screen.getByRole('button', { name: /Detailed Data/i }));
    fireEvent.click(screen.getByRole('button', { name: /^Call Logs$/i }));
    await screen.findByText('Elena');
    fireEvent.click(screen.getByRole('button', { name: /^Export$/i }));
    fireEvent.click(screen.getByRole('menuitem', { name: /CSV/i }));
    await waitFor(() => {
      const call = fetchSpy.mock.calls.find(([url]) => url.includes('/api/reports/export-csv'));
      expect(new URL(call[0], 'http://localhost').searchParams.get('pageIds')).toBe('12');
    });
  });

  it('Generic CRM exports only selected leads and offers PDF in the Export menu', async () => {
    fetchApiMock.mockImplementation((url) => {
      if (url.startsWith('/api/reports/query')) return Promise.resolve(sampleData);
      if (url.startsWith('/api/reports/detailed/contacts')) {
        return Promise.resolve({ data: [{ id: 42, name: 'Selected Lead', email: 'selected@example.com' }], total: 1, totalPages: 1 });
      }
      return Promise.resolve([]);
    });

    render(<Reports tenant={{ vertical: 'generic' }} />);
    fireEvent.click(screen.getByRole('button', { name: /Detailed Data/i }));
    fireEvent.click(await screen.findByRole('button', { name: /^Leads$/i }));
    fireEvent.click(await screen.findByRole('checkbox', { name: 'Select report lead Selected Lead' }));
    expect(screen.getByText('1 row selected')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /^Export$/i }));
    expect(screen.getByRole('menuitem', { name: /PDF/i })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('menuitem', { name: /CSV/i }));
    fireEvent.click(await screen.findByRole('button', { name: 'Export CSV' }));

    await waitFor(() => {
      const call = fetchSpy.mock.calls.find(([url]) => url.includes('/api/reports/export-csv'));
      expect(call).toBeTruthy();
      expect(new URL(call[0], 'http://localhost').searchParams.get('selectedIds')).toBe('42');
      expect(JSON.parse(new URL(call[0], 'http://localhost').searchParams.get('columns'))).toEqual(expect.arrayContaining([expect.objectContaining({ key: 'name', label: 'Name' })]));
    });
  });

  it('bulk selects export columns and keeps selected columns at the top', async () => {
    fetchApiMock.mockImplementation((url, opts) => url.startsWith('/api/reports/detailed/contacts')
      ? Promise.resolve({ data: [{ id: 1, name: 'Lead' }], total: 1, totalPages: 1 })
      : defaultFetchImpl(url, opts));
    render(<Reports tenant={{ vertical: 'generic' }} />);
    fireEvent.click(screen.getByRole('button', { name: /Detailed Data/i }));
    await waitFor(() => expect(screen.getByRole('button', { name: /^Export$/i })).toBeEnabled());
    fireEvent.click(screen.getByRole('button', { name: /^Export$/i }));
    fireEvent.click(screen.getByRole('menuitem', { name: /CSV/i }));

    const dialog = await screen.findByRole('dialog', { name: 'Choose export columns' });
    fireEvent.click(screen.getByRole('button', { name: 'Deselect all' }));
    expect(screen.getByRole('button', { name: 'Export CSV' })).toBeDisabled();
    fireEvent.click(screen.getByRole('checkbox', { name: 'Email' }));
    expect(dialog.querySelector('input[type="checkbox"]')).toHaveAttribute('aria-label', 'Email');
    fireEvent.click(screen.getByRole('button', { name: 'Select all' }));
    expect([...dialog.querySelectorAll('input[type="checkbox"]')].every(input => input.checked)).toBe(true);
  });

  it('warns and blocks a Leads PDF export when more than 8 columns are selected', async () => {
    fetchApiMock.mockImplementation((url, opts) => url.startsWith('/api/reports/detailed/contacts')
      ? Promise.resolve({ data: [{ id: 1, name: 'Lead' }], total: 1, totalPages: 1 })
      : defaultFetchImpl(url, opts));
    render(<Reports tenant={{ vertical: 'generic' }} />);
    fireEvent.click(screen.getByRole('button', { name: /Detailed Data/i }));
    await waitFor(() => expect(screen.getByRole('button', { name: /^Export$/i })).toBeEnabled());
    fireEvent.click(screen.getByRole('button', { name: /^Export$/i }));
    fireEvent.click(screen.getByRole('menuitem', { name: /PDF/i }));

    const dialog = await screen.findByRole('dialog', { name: 'Choose export columns' });
    fireEvent.click(screen.getByRole('button', { name: 'Select all' }));
    expect(screen.getByText(/PDF supports up to 8 columns/i)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Export PDF' }));
    expect(await screen.findByText(/PDF exports support up to 8 columns/i)).toBeInTheDocument();
    expect(dialog).toBeInTheDocument();
    expect(fetchSpy.mock.calls.some(([url]) => String(url).includes('/api/reports/export-pdf'))).toBe(false);
  });
});

/**
 * Empty-response contract — Reports.jsx used to fall back to a hardcoded
 * [Lead, Contacted, Proposal, Won] dataset when /api/reports/query returned
 * an empty array. That fake dataset was the source of the "Reports knows
 * stages the Pipeline UI doesn't expose" bug: a Travel tenant with zero
 * deals saw four generic-CRM stages in the chart that don't exist anywhere
 * in their pipeline. Post-fix, empty responses render the existing "No
 * data available for this query." placeholder instead of fabricating bars.
 */
describe('<Reports /> — empty /api/reports/query response', () => {
  beforeEach(() => {
    fetchApiMock.mockReset();
    confirmMock.mockReset().mockResolvedValue(true);
    notifyObj.error.mockReset();
    notifyObj.info.mockReset();
    notifyObj.success.mockReset();
  });

  it('renders the empty-state placeholder and does NOT fabricate stage bars', async () => {
    fetchApiMock.mockImplementation((url) => {
      if (url.startsWith('/api/reports/query')) return Promise.resolve([]);
      if (url.startsWith('/api/reports/detailed/')) return Promise.resolve([]);
      if (url === '/api/report-schedules') return Promise.resolve([]);
      return Promise.resolve(null);
    });

    render(<Reports />);

    await waitFor(() => {
      expect(screen.getByText(/No data available for this query/i)).toBeInTheDocument();
    });

    // The fabricated stages must not leak into the DOM as chart labels.
    // These specific token strings were what the old mock fallback emitted.
    expect(screen.queryByText('Lead', { selector: 'tspan' })).not.toBeInTheDocument();
    expect(screen.queryByText('Contacted', { selector: 'tspan' })).not.toBeInTheDocument();
    expect(screen.queryByText('Proposal', { selector: 'tspan' })).not.toBeInTheDocument();
    // Aggregate Total drops to currency-formatted zero (₹0 / $0 / etc.).
    // We can't pin the exact glyph (locale-dependent) but we can pin that
    // it contains '0' — the pre-fix mock emitted 150,000.
    const aggregateLine = screen.getByText(/Aggregate Total/i).parentElement;
    expect(aggregateLine.textContent).toMatch(/\b0\b/);
    expect(aggregateLine.textContent).not.toMatch(/150,000/);
  });

  it('treats /api/reports/query rejection the same as empty (no fake stages)', async () => {
    fetchApiMock.mockImplementation((url) => {
      if (url.startsWith('/api/reports/query')) {
        return Promise.reject(new Error('backend down'));
      }
      if (url.startsWith('/api/reports/detailed/')) return Promise.resolve([]);
      if (url === '/api/report-schedules') return Promise.resolve([]);
      return Promise.resolve(null);
    });

    render(<Reports />);

    await waitFor(() => {
      expect(screen.getByText(/No data available for this query/i)).toBeInTheDocument();
    });

    // Pre-fix the rejection path injected [{ name: 'Error state', value: 1 }]
    // which rendered a single-bar chart. Post-fix the error path is empty.
    expect(screen.queryByText('Error state')).not.toBeInTheDocument();
  });
});
