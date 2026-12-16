import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { AuthContext } from '../App';
import { formatGenericCrmDateTime } from '../utils/date';

const notifyObj = {
  error: vi.fn(),
  success: vi.fn(),
  info: vi.fn(),
  confirm: vi.fn(),
};

vi.mock('../utils/notify', () => ({ useNotify: () => notifyObj }));
vi.mock('../utils/api', () => ({ fetchApi: vi.fn(), getAuthToken: () => 'test-token' }));
vi.mock('socket.io-client', () => ({
  io: () => ({ on: vi.fn(), emit: vi.fn(), disconnect: vi.fn() }),
}));
vi.mock('../utils/money', () => ({
  formatMoney: (value) => `$${Number(value || 0).toLocaleString('en-US')}`,
}));
vi.mock('../components/DealModal', () => ({ default: () => null }));
vi.mock('../components/contact/ActionModals', () => ({
  DealModal: ({ onClose }) => (
    <div role="dialog" aria-label="Add deal dialog">
      <button type="button" onClick={onClose}>Cancel</button>
    </div>
  ),
}));

import { fetchApi } from '../utils/api';
import Pipeline, { KANBAN_COLUMN_MIN_WIDTH, normalizePipelineStages, slugifyStageName, VIRTUALIZATION_THRESHOLD } from '../pages/Pipeline';

const STAGES = [
  { id: 1, name: 'New Lead', color: '#3b82f6', position: 0 },
  { id: 2, name: 'Won', color: '#10b981', position: 1 },
  { id: 3, name: 'Lost', color: '#ef4444', position: 2 },
];

const DEALS = [
  { id: 1, title: 'Acme Corp Renewal', company: 'Acme', contactName: 'Alice', ownerId: 11, ownerName: 'Anita', amount: 50000, probability: 25, stage: 'new-lead', expectedClose: '2026-09-01T00:00:00.000Z' },
  { id: 2, title: 'Globex Expansion', company: 'Globex', contactName: 'Bob', ownerId: 12, ownerName: 'Vikram', amount: 90000, probability: 100, stage: 'won', expectedClose: null },
  { id: 3, title: 'Initech Deal', company: 'Initech', contactName: 'Carol', ownerId: 11, ownerName: 'Anita', amount: 30000, probability: 10, stage: 'lost', expectedClose: null },
];

function deferred() {
  let resolve;
  const promise = new Promise((done) => { resolve = done; });
  return { promise, resolve };
}

function mockApi({ deals = DEALS, stages = STAGES, pipelines = [], pipelineStagesById = {}, stats } = {}) {
  fetchApi.mockImplementation((url, options) => {
    if (options?.method === 'DELETE') return Promise.resolve({ ok: true });
    if (options?.method === 'PUT') return Promise.resolve({ ok: true });
    if (url.startsWith('/api/ai_scoring/score/')) return Promise.resolve({ probability: 73 });
    if (url.startsWith('/api/deals/stats')) return Promise.resolve(stats || { totalDeals: deals.length, byStage: [] });
    if (url.startsWith('/api/deals?')) {
      const params = new URL(url, 'http://localhost').searchParams;
      const query = String(params.get('search') || '').toLowerCase();
      const filtered = deals.filter((deal) =>
        (!query || [deal.title, deal.company, deal.contactName, deal.ownerName].some((value) => String(value || '').toLowerCase().includes(query)))
        && (!params.get('stage') || deal.stage === params.get('stage'))
        && (!params.get('ownerId') || String(deal.ownerId) === params.get('ownerId'))
        && (!params.get('dealKind') || deal.dealKind === params.get('dealKind')),
      );
      return Promise.resolve({ data: filtered, total: filtered.length, page: 1, limit: 50, totalPages: 1 });
    }
    if (url.startsWith('/api/deals/')) return Promise.resolve(deals.find((deal) => String(deal.id) === url.split('/').pop()) || deals[0]);
    if (url.startsWith('/api/pipeline_stages')) {
      const selectedPipelineId = new URL(url, 'http://localhost').searchParams.get('pipelineId');
      return Promise.resolve(selectedPipelineId && pipelineStagesById[selectedPipelineId]
        ? pipelineStagesById[selectedPipelineId]
        : stages);
    }
    if (url.startsWith('/api/pipelines')) return Promise.resolve(pipelines);
    if (url.startsWith('/api/staff')) return Promise.resolve([{ id: 11, name: 'Anita' }, { id: 12, name: 'Vikram' }]);
    if (url.startsWith('/api/contacts')) return Promise.resolve([{ id: 77, name: 'Alice' }]);
    return Promise.resolve([]);
  });
}

function renderPipeline(initialEntry = '/pipeline') {
  return render(
    <AuthContext.Provider value={{ user: { tenant: { vertical: 'generic' } } }}>
      <MemoryRouter initialEntries={[initialEntry]}><Pipeline /></MemoryRouter>
    </AuthContext.Provider>,
  );
}

function renderGenericPipeline(initialEntry = '/pipeline') {
  document.body.dataset.vertical = 'generic';
  return render(
    <main className="generic-page-content">
      <AuthContext.Provider value={{ user: { id: 1 }, tenant: { vertical: 'generic' } }}>
        <MemoryRouter initialEntries={[initialEntry]}><Pipeline /></MemoryRouter>
      </AuthContext.Provider>
    </main>,
  );
}

function expectedRange(days) {
  const today = new Date();
  const start = new Date(today.getFullYear(), today.getMonth(), today.getDate() - days + 1);
  const asDate = (date) => [date.getFullYear(), String(date.getMonth() + 1).padStart(2, '0'), String(date.getDate()).padStart(2, '0')].join('-');
  return { from: asDate(start), to: asDate(today) };
}

function hasRange(url, range) {
  const params = new URL(url, 'http://localhost').searchParams;
  return params.get('from') === range.from && params.get('to') === `${range.to}T23:59:59.999Z`;
}

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  sessionStorage.clear();
  notifyObj.confirm.mockResolvedValue(true);
  mockApi();
});

describe('Deals and Pipelines page', () => {
  it('shows deals in legacy stages even when the configured stages do not include them', async () => {
    mockApi({ deals: [{ ...DEALS[0], title: 'Legacy proposal deal', stage: 'proposal' }] });
    render(
      <AuthContext.Provider value={{ user: { tenantId: 1 }, tenant: { id: 1, vertical: 'generic' } }}>
        <MemoryRouter initialEntries={['/pipeline']}><Pipeline /></MemoryRouter>
      </AuthContext.Provider>,
    );
    expect(await screen.findByText('Legacy proposal deal')).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'proposal' })).toBeInTheDocument();
  });
  it('keeps unconfigured legacy-stage deals visible while searching', async () => {
    mockApi({ deals: [{ ...DEALS[0], title: 'Legacy discovery deal', stage: 'retired-stage' }] });
    render(
      <AuthContext.Provider value={{ user: { tenantId: 1 }, tenant: { id: 1, vertical: 'generic' } }}>
        <MemoryRouter initialEntries={['/pipeline']}><Pipeline /></MemoryRouter>
      </AuthContext.Provider>,
    );
    expect(await screen.findByText('Legacy discovery deal')).toBeInTheDocument();
    fireEvent.change(screen.getByRole('textbox', { name: /search deals/i }), { target: { value: 'legacy' } });
    await waitFor(() => expect(fetchApi).toHaveBeenCalledWith(expect.stringContaining('search=legacy')));
    expect(screen.getByText('Legacy discovery deal')).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'retired-stage' })).toBeInTheDocument();
  });

  it('maps legacy closed stage aliases into the configured Won and Lost columns', async () => {
    mockApi({
      deals: [
        { ...DEALS[1], stage: 'closed-won' },
        { ...DEALS[2], stage: 'closed-lost' },
      ],
    });
    render(
      <AuthContext.Provider value={{ user: { tenantId: 1 }, tenant: { id: 1, vertical: 'generic' } }}>
        <MemoryRouter initialEntries={['/pipeline']}><Pipeline /></MemoryRouter>
      </AuthContext.Provider>,
    );
    expect(await screen.findByRole('heading', { name: 'Won' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Lost' })).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'closed-won' })).not.toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'closed-lost' })).not.toBeInTheDocument();
  });

  it('maps the legacy Generic CRM winner stage into the configured Won column', async () => {
    mockApi({ deals: [{ ...DEALS[1], stage: 'winner' }] });

    renderGenericPipeline();

    expect(await screen.findByText('Globex Expansion')).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Won' })).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'winner' })).not.toBeInTheDocument();
  });

  it('preserves distinct configured Closed Won and won labels in Generic CRM', async () => {
    mockApi({
      stages: [
        { id: 1, name: 'Closed Won', color: '#10b981', position: 0 },
        { id: 2, name: 'won', color: '#4f6df5', position: 1 },
      ],
      deals: [
        { ...DEALS[0], id: 51, title: 'Configured closed-won deal', stage: 'closed-won' },
        { ...DEALS[1], id: 52, title: 'Lowercase won deal', stage: 'won' },
      ],
    });

    renderGenericPipeline();

    expect(await screen.findByRole('heading', { name: 'Closed Won' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'won' })).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Won' })).not.toBeInTheDocument();
  });
  it('defaults to All time for deals and totals', async () => {
    renderPipeline();
    await waitFor(() => {
      const urls = fetchApi.mock.calls.map(([url]) => url);
      expect(urls.some((url) => url.startsWith('/api/deals?') && !new URL(url, 'http://localhost').searchParams.has('from'))).toBe(true);
      expect(urls.some((url) => url.startsWith('/api/deals/stats?') && !new URL(url, 'http://localhost').searchParams.has('from'))).toBe(true);
    });
    expect(screen.getByRole('combobox', { name: 'Date range' })).toHaveValue('all');
  });

  it('changes the date range preset for deals and totals', async () => {
    renderPipeline();
    fireEvent.change(screen.getByRole('combobox', { name: 'Date range' }), { target: { value: 'last30' } });
    const range = expectedRange(30);
    await waitFor(() => {
      const urls = fetchApi.mock.calls.map(([url]) => url);
      expect(urls.some((url) => url.startsWith('/api/deals?') && hasRange(url, range))).toBe(true);
      expect(urls.some((url) => url.startsWith('/api/deals/stats?') && hasRange(url, range))).toBe(true);
    });
    expect(screen.getByRole('combobox', { name: 'Date range' })).toHaveValue('last30');
    expect(screen.getByRole('status')).toHaveTextContent(/^Created .+ to .+$/);
  });

  it('hides the duplicate calculated date summary in Generic CRM', async () => {
    renderGenericPipeline();
    fireEvent.change(screen.getByRole('combobox', { name: 'Date range' }), { target: { value: 'last7' } });

    await waitFor(() => expect(fetchApi.mock.calls.some(([url]) =>
      url.startsWith('/api/deals?') && hasRange(url, expectedRange(7)),
    )).toBe(true));
    expect(screen.getByRole('combobox', { name: 'Date range' })).toHaveValue('last7');
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
  });

  it('opens an empty custom range after switching from a preset', async () => {
    renderPipeline();
    const dateRange = screen.getByRole('combobox', { name: 'Date range' });
    fireEvent.change(dateRange, { target: { value: 'lastQuarter' } });
    await waitFor(() => expect(dateRange).toHaveValue('lastQuarter'));
    fireEvent.change(dateRange, { target: { value: 'custom' } });
    await waitFor(() => expect(dateRange).toHaveValue('custom'));
    expect(screen.getByLabelText('Created from')).toHaveValue('');
    expect(screen.getByLabelText('Created to')).toHaveValue('');
  });

  it('preserves URL date filters on load and allows switching to Last 7 days', async () => {
    renderPipeline('/pipeline?from=2026-10-15&to=2026-10-20');
    await waitFor(() => {
      const urls = fetchApi.mock.calls.map(([url]) => url);
      for (const prefix of ['/api/deals?', '/api/deals/stats?']) {
        expect(urls.some((url) => {
          if (!url.startsWith(prefix)) return false;
          const params = new URL(url, 'http://localhost').searchParams;
          return params.get('from') === '2026-10-15' && params.get('to') === '2026-10-20T23:59:59.999Z';
        })).toBe(true);
      }
    });
    expect(screen.getByRole('combobox', { name: 'Date range' })).toHaveValue('custom');
    fireEvent.change(screen.getByRole('combobox', { name: 'Date range' }), { target: { value: 'last7' } });
    await waitFor(() => expect(fetchApi.mock.calls.some(([url]) => url.startsWith('/api/deals?') && hasRange(url, expectedRange(7)))).toBe(true));
    expect(screen.getByRole('combobox', { name: 'Date range' })).toHaveValue('last7');
  });

  it('renders the current page heading and primary actions', async () => {
    renderGenericPipeline();
    expect(await screen.findByRole('heading', { name: 'Deals and Pipelines' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Go back' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: /refresh/i })).toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: /add deal/i }).length).toBeGreaterThan(0);
  });

  it('shows Next as unavailable on the last Generic CRM deals page', async () => {
    renderGenericPipeline();
    expect(await screen.findByText('Page 1 of 1')).toBeInTheDocument();
    const next = screen.getByRole('button', { name: 'Next' });
    expect(next).toBeDisabled();
    expect(next).toHaveStyle({ opacity: '0.45', cursor: 'not-allowed' });
    fireEvent.click(next);
    expect(screen.getByText('Page 1 of 1')).toBeInTheDocument();
  });

  it('shows the Generic CRM Deals description from an info tooltip instead of inline copy', async () => {
    renderGenericPipeline();

    const description = 'Track and manage your deals across different stages';
    const infoButton = await screen.findByRole('button', { name: 'About this page' });
    expect(infoButton.querySelector('svg')).toBeInTheDocument();
    expect(screen.queryByText(description)).not.toBeInTheDocument();

    vi.spyOn(infoButton, 'getBoundingClientRect').mockReturnValue({
      left: 12,
      width: 18,
      top: 12,
      bottom: 30,
    });
    fireEvent.mouseEnter(infoButton);

    expect(screen.getByRole('tooltip')).toHaveTextContent(description);
    expect(screen.getByRole('tooltip')).toHaveClass('page-header-info-popover');
  });

  it('keeps the Deals description inline outside Generic CRM', async () => {
    render(
      <AuthContext.Provider value={{ tenant: { vertical: 'travel' } }}>
        <MemoryRouter initialEntries={['/pipeline']}><Pipeline /></MemoryRouter>
      </AuthContext.Provider>,
    );

    const description = 'Track and manage your deals across different stages';
    expect(await screen.findByText(description)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'About this page' })).not.toBeInTheDocument();
  });

  it('reduces the Generic CRM gap between the Deals header and toolbar', async () => {
    renderGenericPipeline();

    const heading = await screen.findByRole('heading', { name: 'Deals and Pipelines' });
    expect(heading.closest('header')).toHaveStyle({ marginBottom: '12px' });
  });

  it('uses one visible control height across the Generic CRM deals toolbar', async () => {
    renderGenericPipeline();

    const kanban = await screen.findByRole('button', { name: 'Kanban' });
    const viewToggle = kanban.parentElement;
    const pipeline = screen.getByRole('button', { name: 'Pipeline' });
    const moreFilters = screen.getByRole('button', { name: /More filters/i });
    const dateRange = screen.getByRole('combobox', { name: 'Date range' });
    const search = screen.getByRole('textbox', { name: 'Search deals' });

    expect(viewToggle).toHaveStyle({ height: '38px', boxSizing: 'border-box' });
    expect(kanban).toHaveStyle({
      height: '30px',
      minHeight: '30px',
      boxSizing: 'border-box',
      paddingBlock: '0px',
    });
    expect(screen.getByRole('button', { name: 'List' })).toHaveStyle({
      height: '30px',
      minHeight: '30px',
      boxSizing: 'border-box',
      paddingBlock: '0px',
    });
    const scopedOverride = Array.from(document.querySelectorAll('style')).find((style) =>
      style.textContent.includes('.generic-deals-toolbar > div:first-child > button'),
    );
    expect(scopedOverride?.textContent).toContain(
      'body[data-vertical="generic"] main.generic-page-content .generic-deals-pipeline',
    );
    for (const control of [pipeline, moreFilters, dateRange, search]) {
      expect(control).toHaveStyle({ height: '38px', minHeight: '38px' });
    }
  });

  it('opens Generic CRM advanced filters when navigation includes a filter', async () => {
    renderGenericPipeline('/pipeline?pipelineId=7&ownerId=11');

    expect(await screen.findByText('Acme Corp Renewal')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Owner selector' })).toBeInTheDocument();
  });

  it('shows a toast after refreshing deals successfully', async () => {
    renderPipeline();
    await screen.findByText('Acme Corp Renewal');

    fireEvent.click(screen.getByRole('button', { name: /refresh/i }));

    await waitFor(() => expect(notifyObj.success).toHaveBeenCalledWith('Deals refreshed'));
  });

  it('shows the loading state while the API requests are pending', () => {
    fetchApi.mockImplementation(() => new Promise(() => {}));
    renderPipeline();
    expect(screen.getByText(/loading deals/i)).toBeInTheDocument();
  });

  it('renders deals in their pipeline stages', async () => {
    renderPipeline();
    expect(await screen.findByText('Acme Corp Renewal')).toBeInTheDocument();
    expect(screen.getByText('Globex Expansion')).toBeInTheDocument();
    expect(screen.getByText('Initech Deal')).toBeInTheDocument();
    expect(screen.getByText('Alice')).toBeInTheDocument();
    expect(screen.getAllByText('Anita').length).toBeGreaterThan(0);
  });

  it('lets each phone stage open and close independently', async () => {
    renderPipeline();
    await screen.findByText('Acme Corp Renewal');

    const newLead = screen.getByRole('button', { name: 'Toggle New Lead deals' });
    const won = screen.getByRole('button', { name: 'Toggle Won deals' });
    expect(newLead).toHaveAttribute('aria-expanded', 'false');
    expect(won).toHaveAttribute('aria-expanded', 'false');

    fireEvent.click(newLead);
    expect(newLead).toHaveAttribute('aria-expanded', 'true');
    expect(newLead.closest('.deals-pipeline-stage')).toHaveClass('is-expanded');
    expect(won).toHaveAttribute('aria-expanded', 'false');

    fireEvent.click(won);
    expect(won).toHaveAttribute('aria-expanded', 'true');
    fireEvent.click(newLead);
    expect(newLead).toHaveAttribute('aria-expanded', 'false');
    expect(won).toHaveAttribute('aria-expanded', 'true');
  });

  it('keeps a ten-stage board readable with horizontal scrolling and removes duplicate stage columns', async () => {
    const manyStages = Array.from({ length: 10 }, (_, index) => ({
      id: index + 1,
      name: `Stage ${index + 1}`,
      color: '#3b82f6',
      position: index,
    }));
    manyStages.push({ id: 99, name: ' Stage 1 ', color: '#ef4444', position: 99 });
    mockApi({ stages: manyStages });

    renderPipeline();
    const board = await screen.findByLabelText('Deal pipeline board');

    expect(board).toHaveStyle({
      gridTemplateColumns: `repeat(10, minmax(${KANBAN_COLUMN_MIN_WIDTH}px, 1fr))`,
      overflowX: 'auto',
      overflowY: 'hidden',
    });
    expect(screen.getAllByRole('heading', { name: 'Stage 1' })).toHaveLength(1);
  });

  it('selects the default pipeline when the URL does not specify one', async () => {
    mockApi({ pipelines: [
      { id: 41, name: 'Default Sales', isDefault: true },
      { id: 42, name: 'Secondary', isDefault: false },
    ] });

    renderPipeline();

    await waitFor(() => expect(screen.getByRole('combobox', { name: /pipeline/i })).toHaveValue('41'));
    await waitFor(() => expect(fetchApi).toHaveBeenCalledWith(expect.stringMatching(/^\/api\/deals\?.*pipelineId=41/)));
    expect(screen.queryByRole('button', { name: 'All pipelines' })).not.toBeInTheDocument();
  });

  it('loads only the selected pipeline stages for Generic CRM', async () => {
    const allStages = [
      { id: 1, name: 'New Lead', color: '#3b82f6', position: 0 },
      { id: 2, name: 'Proposal Sent', color: '#a855f7', position: 1 },
      { id: 3, name: 'Won', color: '#10b981', position: 2 },
      { id: 4, name: 'Lost', color: '#ef4444', position: 3 },
    ];
    mockApi({
      stages: allStages,
      pipelines: [{ id: 41, name: 'Default Sales', isDefault: true }],
      pipelineStagesById: { 41: allStages.filter((stage) => stage.name !== 'Proposal Sent') },
    });

    renderGenericPipeline();

    expect(await screen.findByRole('heading', { name: 'New Lead' })).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByRole('heading', { name: 'Proposal Sent' })).not.toBeInTheDocument());
    expect(fetchApi.mock.calls.some(([url]) => url === '/api/pipeline_stages?pipelineId=41')).toBe(true);
  });

  it('matches the new-lead stats bucket to the New stage total', async () => {
    mockApi({
      deals: [{ ...DEALS[0], stage: 'New' }],
      stages: [{ id: 1, name: 'New', color: '#3b82f6', position: 0 }],
      stats: { totalDeals: 1, byStage: [{ stage: 'new-lead', count: 1, value: 50000, expectedValue: 12500 }] },
    });

    renderGenericPipeline();

    expect(await screen.findByRole('heading', { name: 'New' })).toBeInTheDocument();
    expect(await screen.findByText('$50,000')).toBeInTheDocument();
  });

  it('shows Generic CRM amount and lead filters and sends them to the deals API', async () => {
    renderGenericPipeline();
    fireEvent.click(await screen.findByRole('button', { name: /more filters/i }));

    expect(screen.getByRole('button', { name: 'Lead selector' })).toBeInTheDocument();
    fireEvent.change(screen.getByRole('spinbutton', { name: 'Minimum amount' }), { target: { value: '1000' } });
    await waitFor(() => expect(fetchApi.mock.calls.some(([url]) => String(url).includes('minAmount=1000'))).toBe(true));
  });

  it('shows one toast and keeps the page error-free for an inverted Generic CRM amount range', async () => {
    renderGenericPipeline();
    expect(await screen.findByText('Acme Corp Renewal')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /more filters/i }));

    fireEvent.change(screen.getByRole('spinbutton', { name: 'Minimum amount' }), { target: { value: '1245' } });
    await waitFor(() => expect(fetchApi.mock.calls.some(([url]) => String(url).includes('minAmount=1245'))).toBe(true));
    fetchApi.mockClear();
    notifyObj.error.mockClear();

    fireEvent.change(screen.getByRole('spinbutton', { name: 'Maximum amount' }), { target: { value: '23' } });

    await waitFor(() => expect(notifyObj.error).toHaveBeenCalledTimes(1));
    expect(notifyObj.error).toHaveBeenCalledWith('Minimum amount cannot be greater than maximum amount.');
    expect(fetchApi.mock.calls.some(([url]) => String(url).includes('minAmount=1245') && String(url).includes('maxAmount=23'))).toBe(false);
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(screen.getByText('Acme Corp Renewal')).toBeInTheDocument();
  });

  it('preserves an explicitly selected pipeline from the URL', async () => {
    mockApi({ pipelines: [
      { id: 41, name: 'Default Sales', isDefault: true },
      { id: 42, name: 'Secondary', isDefault: false },
    ] });

    renderPipeline('/pipeline?pipelineId=42');

    await waitFor(() => expect(screen.getByRole('combobox', { name: /pipeline/i })).toHaveValue('42'));
    expect(fetchApi).toHaveBeenCalledWith(expect.stringMatching(/^\/api\/deals\?.*pipelineId=42/));
  });

  it('switches to List view and renders the list columns', async () => {
    const createdAt = '2026-12-08T10:30:00.000Z';
    mockApi({ deals: [{ ...DEALS[0], createdAt }] });
    renderPipeline();
    await screen.findByText('Acme Corp Renewal');
    fireEvent.click(screen.getByRole('button', { name: /list/i }));
    expect(screen.getByText('Deal')).toBeInTheDocument();
    expect(screen.getByText('Contact')).toBeInTheDocument();
    expect(screen.getByText('Stage')).toBeInTheDocument();
    expect(screen.getByText('Owner')).toBeInTheDocument();
    expect(screen.getByText('Created')).toBeInTheDocument();
    expect(screen.getByText(formatGenericCrmDateTime(createdAt))).toBeInTheDocument();
    expect(screen.getByText('Probability')).toBeInTheDocument();
  });

  it('restores the chosen view after leaving and returning to the page', async () => {
    const firstVisit = renderPipeline();
    await screen.findByLabelText('Deal pipeline board');
    fireEvent.click(screen.getByRole('button', { name: 'List' }));
    expect(screen.getByText('Deal')).toBeInTheDocument();

    firstVisit.unmount();
    const returnVisit = renderPipeline();
    expect(await screen.findByText('Deal')).toBeInTheDocument();
    expect(screen.queryByLabelText('Deal pipeline board')).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Kanban' }));
    returnVisit.unmount();
    renderPipeline();
    expect(await screen.findByLabelText('Deal pipeline board')).toBeInTheDocument();
  });

  it('filters deals by title and company search', async () => {
    renderPipeline();
    await screen.findByText('Acme Corp Renewal');
    const search = screen.getByRole('textbox', { name: /search deals/i });
    fireEvent.change(search, { target: { value: 'globex' } });
    await waitFor(() => expect(screen.queryByText('Acme Corp Renewal')).not.toBeInTheDocument());
    expect(screen.getByText('Globex Expansion')).toBeInTheDocument();
    fireEvent.change(search, { target: { value: 'initech' } });
    await waitFor(() => expect(screen.queryByText('Globex Expansion')).not.toBeInTheDocument());
    expect(screen.getByText('Initech Deal')).toBeInTheDocument();
  });

  it('filters Generic CRM deals by pipeline', async () => {
    mockApi({
      pipelines: [{ id: 7, name: 'Sales Pipeline', isDefault: true }],
      deals: [
        { ...DEALS[0], pipelineId: 7 },
        { ...DEALS[1], pipelineId: 8 },
      ],
    });
    renderGenericPipeline();
    await screen.findByText('Acme Corp Renewal');

    fireEvent.click(screen.getByRole('button', { name: 'Pipeline' }));
    fireEvent.click(screen.getAllByRole('option', { name: 'Sales Pipeline' }).find((option) => option.tagName === 'BUTTON'));

    await waitFor(() => {
      const urls = fetchApi.mock.calls.map(([url]) => url);
      expect(urls.some((url) => url.startsWith('/api/deals?') && new URL(url, 'http://localhost').searchParams.get('pipelineId') === '7')).toBe(true);
      expect(urls.some((url) => url.startsWith('/api/deals/stats?') && new URL(url, 'http://localhost').searchParams.get('pipelineId') === '7')).toBe(true);
      expect(urls).toContain('/api/pipeline_stages?pipelineId=7');
    });
    expect(screen.getByText('Acme Corp Renewal')).toBeInTheDocument();
  });

  it('keeps the configured stage columns stable while searching legacy-stage deals', async () => {
    mockApi({
      stages: [
        { id: 1, name: 'New Lead', color: '#3b82f6', position: 0 },
        { id: 2, name: 'Contracted', color: '#10b981', position: 1 },
        { id: 3, name: 'Negotiation', color: '#7c3aed', position: 2 },
        { id: 4, name: 'Won', color: '#10b981', position: 3 },
        { id: 5, name: 'Lost', color: '#ef4444', position: 4 },
      ],
      deals: [{ ...DEALS[0], title: 'Legacy contacted deal', stage: 'contacted' }],
    });
    render(
      <AuthContext.Provider value={{ user: { tenantId: 1 }, tenant: { id: 1, vertical: 'generic' } }}>
        <MemoryRouter initialEntries={['/pipeline']}><Pipeline /></MemoryRouter>
      </AuthContext.Provider>,
    );
    expect(await screen.findByText('Legacy contacted deal')).toBeInTheDocument();
    fireEvent.change(screen.getByRole('textbox', { name: /search deals/i }), { target: { value: 'legacy' } });
    await waitFor(() => expect(screen.getByText('Legacy contacted deal')).toBeInTheDocument());
    expect(screen.getAllByRole('heading', { name: /.+/ })).toEqual(expect.arrayContaining([
      screen.getByRole('heading', { name: 'New Lead' }),
      screen.getByRole('heading', { name: 'Contracted' }),
      screen.getByRole('heading', { name: 'Negotiation' }),
      screen.getByRole('heading', { name: 'Won' }),
      screen.getByRole('heading', { name: 'Lost' }),
    ]));
    expect(screen.queryByRole('heading', { name: 'contacted' })).not.toBeInTheDocument();
  });

  it('filters deals by stage and owner', async () => {
    renderPipeline();
    await screen.findByText('Acme Corp Renewal');
    fireEvent.click(screen.getByRole('button', { name: /more filters/i }));
    fireEvent.change(screen.getByRole('combobox', { name: /stage/i }), { target: { value: 'won' } });
    await waitFor(() => expect(screen.queryByText('Acme Corp Renewal')).not.toBeInTheDocument());
    expect(screen.getByText('Globex Expansion')).toBeInTheDocument();
    fireEvent.change(screen.getByRole('combobox', { name: /owner/i }), { target: { value: '12' } });
    expect(screen.getByText('Globex Expansion')).toBeInTheDocument();
  });

  it('deletes a deal only after CRM confirmation', async () => {
    renderPipeline();
    await screen.findByText('Acme Corp Renewal');
    fireEvent.click(screen.getByRole('button', { name: /delete deal Acme Corp Renewal/i }));
    await waitFor(() => expect(notifyObj.confirm).toHaveBeenCalled());
    await waitFor(() => expect(fetchApi).toHaveBeenCalledWith('/api/deals/1', expect.objectContaining({ method: 'DELETE' })));
    expect(notifyObj.success).toHaveBeenCalledWith('Deal deleted');
  });

  it('updates the displayed probability when a deal score is generated', async () => {
    renderPipeline();
    await screen.findByText('Acme Corp Renewal');
    fireEvent.click(screen.getByRole('button', { name: /generate deal score for Acme Corp Renewal/i }));
    await waitFor(() => expect(fetchApi).toHaveBeenCalledWith('/api/ai_scoring/score/1'));
    expect(notifyObj.success).toHaveBeenCalledWith('Deal score updated');
  });

  it('hides deal score and probability controls in Generic CRM', async () => {
    renderGenericPipeline();
    await screen.findByText('Acme Corp Renewal');

    expect(screen.queryByRole('button', { name: /generate deal score/i })).not.toBeInTheDocument();
    expect(screen.queryByText('25%')).not.toBeInTheDocument();
  });

  it('opens and closes the Add Deal dialog', async () => {
    renderPipeline();
    await screen.findByText('Acme Corp Renewal');
    fireEvent.click(screen.getAllByRole('button', { name: /add deal/i })[0]);
    expect(screen.getByRole('dialog', { name: /add deal dialog/i })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /cancel/i }));
    expect(screen.queryByRole('dialog', { name: /add deal dialog/i })).not.toBeInTheDocument();
  });

  it('pages through the complete server result instead of capping at 500 rows', async () => {
    fetchApi.mockImplementation((url) => {
      if (url.startsWith('/api/deals/stats')) return Promise.resolve({ totalDeals: 75, byStage: [] });
      if (url.startsWith('/api/deals?')) {
        const page = new URL(url, 'http://localhost').searchParams.get('page');
        const data = page === '2' ? [{ ...DEALS[0], id: 75, title: 'Deal on page two' }] : DEALS;
        return Promise.resolve({ data, total: 75, page: Number(page), limit: 50, totalPages: 2 });
      }
      if (url.startsWith('/api/pipeline_stages')) return Promise.resolve(STAGES);
      if (url.startsWith('/api/pipelines')) return Promise.resolve([]);
      if (url.startsWith('/api/staff')) return Promise.resolve([]);
      return Promise.resolve([]);
    });

    renderPipeline();
    expect(await screen.findByText('Showing 1–50 of 75 deals')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    expect(await screen.findByText('Deal on page two')).toBeInTheDocument();
    expect(screen.getByText('Showing 51–75 of 75 deals')).toBeInTheDocument();
  });

  it('ignores an older pipeline response that arrives after the latest selection', async () => {
    const older = deferred();
    const newer = deferred();
    fetchApi.mockImplementation((url) => {
      if (url.startsWith('/api/deals/stats')) return Promise.resolve({ totalDeals: 1, byStage: [] });
      if (url.startsWith('/api/deals?')) {
        const selected = new URL(url, 'http://localhost').searchParams.get('pipelineId');
        if (selected === '1') return older.promise;
        if (selected === '2') return newer.promise;
        return Promise.resolve({ data: DEALS, total: 3, page: 1, limit: 50, totalPages: 1 });
      }
      if (url.startsWith('/api/pipeline_stages')) return Promise.resolve(STAGES);
      if (url.startsWith('/api/pipelines')) return Promise.resolve([{ id: 1, name: 'Older' }, { id: 2, name: 'Latest' }]);
      if (url.startsWith('/api/staff')) return Promise.resolve([]);
      return Promise.resolve([]);
    });

    renderPipeline();
    await screen.findByText('Acme Corp Renewal');
    const pipeline = screen.getByRole('combobox', { name: /pipeline/i });
    fireEvent.change(pipeline, { target: { value: '1' } });
    await waitFor(() => expect(fetchApi).toHaveBeenCalledWith(expect.stringContaining('pipelineId=1')));
    fireEvent.change(pipeline, { target: { value: '2' } });
    await waitFor(() => expect(fetchApi).toHaveBeenCalledWith(expect.stringContaining('pipelineId=2')));

    await act(async () => newer.resolve({ data: [{ ...DEALS[0], id: 202, title: 'Latest pipeline deal' }], total: 1, page: 1, limit: 50, totalPages: 1 }));
    expect(await screen.findByText('Latest pipeline deal')).toBeInTheDocument();
    await act(async () => older.resolve({ data: [{ ...DEALS[0], id: 101, title: 'Stale pipeline deal' }], total: 1, page: 1, limit: 50, totalPages: 1 }));
    expect(screen.queryByText('Stale pipeline deal')).not.toBeInTheDocument();
    expect(screen.getByText('Latest pipeline deal')).toBeInTheDocument();
  });

  it('exports the stage-name utility and virtualization threshold', () => {
    expect(slugifyStageName('New Lead')).toBe('new-lead');
    expect(slugifyStageName('WON')).toBe('won');
    expect(slugifyStageName(null)).toBe('');
    expect(normalizePipelineStages([{ id: 1, name: 'New Lead' }, { id: 2, name: ' new lead ' }])).toHaveLength(1);
    expect(normalizePipelineStages([{ id: 3, name: 'Closed Won' }], true)[0].title).toBe('Closed Won');
    expect(normalizePipelineStages([{ id: 3, name: 'Closed Won' }])[0].title).toBe('Won');
    expect(VIRTUALIZATION_THRESHOLD).toBe(100);
  });
});
