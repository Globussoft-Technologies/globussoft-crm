import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

vi.mock('../components/home/useWidgetData.js', () => ({ useWidgetData: vi.fn() }));
vi.mock('../utils/money.js', () => ({
  formatMoneyCompact: (value, options) => `${options.currency} ${value}`,
}));

import { useWidgetData } from '../components/home/useWidgetData.js';
import {
  GenericClosedRevenue,
  GenericDealsAnalytics,
  GenericRecentDeals,
  GenericTotalDeals,
} from '../components/home/widgets/GenericCrmWidgets.jsx';

function renderWidget(Component, title) {
  return render(
    <MemoryRouter>
      <Component meta={{ title, description: `${title} description` }} />
    </MemoryRouter>,
  );
}

beforeEach(() => useWidgetData.mockReset());

describe('generic CRM Enterprise Overview widgets', () => {
  it.each([
    [GenericClosedRevenue, 'Closed Revenue', 'INR 1200'],
  ])('renders the %s money KPI from deal stats', (Component, title, expected) => {
    useWidgetData.mockReturnValue({
      data: { wonValue: 1200, wonCount: 1, expectedValue: 1800, currency: 'INR' },
      loading: false,
      error: null,
    });
    renderWidget(Component, title);
    expect(useWidgetData).toHaveBeenCalledWith('/api/deals/stats');
    expect(screen.getByText(expected)).toBeInTheDocument();
  });

  it('renders the total deal count', () => {
    useWidgetData.mockReturnValue({ data: { totalDeals: 4 }, loading: false, error: null });
    renderWidget(GenericTotalDeals, 'Total Deals');
    expect(screen.getByText('4')).toBeInTheDocument();
  });

  it('renders Deals Analytics stages and values', () => {
    useWidgetData.mockReturnValue({
      data: { byStage: [{ stage: 'new-lead', value: 1800 }, { stage: 'closed-won', value: 1200 }], currency: 'INR' },
      loading: false,
      error: null,
    });
    renderWidget(GenericDealsAnalytics, 'Deals Analytics');
    expect(screen.getByText('New Lead')).toBeInTheDocument();
    expect(screen.getByText('Won')).toBeInTheDocument();
    expect(screen.getByText('INR 1800')).toBeInTheDocument();
  });

  it('renders Recent Deals with contextual pipeline links', () => {
    useWidgetData.mockReturnValue({
      data: [{ id: 37, title: 'Deal-37', stage: 'won' }],
      loading: false,
      error: null,
    });
    renderWidget(GenericRecentDeals, 'Recent Deals');
    expect(useWidgetData).toHaveBeenCalledWith('/api/deals?limit=4&orderBy=createdAt:desc');
    expect(screen.getByRole('link', { name: /Deal-37/i })).toHaveAttribute('href', '/pipeline?dealId=37');
  });
});
