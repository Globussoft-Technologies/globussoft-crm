import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import postcss from 'postcss';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import PickupPlotWorkAssignments from '../pages/PickupPlotWorkAssignments';

const fetchApiMock = vi.fn();
const notifySuccess = vi.fn();
const notifyError = vi.fn();
const notify = { success: notifySuccess, error: notifyError };

vi.mock('../utils/api', () => ({ fetchApi: (...args) => fetchApiMock(...args) }));
vi.mock('../utils/notify', () => ({
  useNotify: () => notify,
}));

describe('PickupPlotWorkAssignments', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    fetchApiMock.mockResolvedValue({
      staff: [{
        id: 12,
        name: 'Asha Rao',
        email: 'asha@example.com',
        phone: '9000012345',
        workTypes: ['transport'],
      }],
    });
  });

  it('lets an admin assign multiple work types to a person in any role', async () => {
    render(<PickupPlotWorkAssignments />);

    expect(await screen.findByText('Asha Rao')).toBeInTheDocument();
    expect(screen.queryByText('Sales Executive')).not.toBeInTheDocument();
    expect(screen.getByRole('checkbox', { name: 'Transport for Asha Rao' })).toBeChecked();

    fireEvent.click(screen.getByRole('checkbox', { name: 'Site Visits for Asha Rao' }));
    fireEvent.click(screen.getByRole('checkbox', { name: 'Billing for Asha Rao' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(fetchApiMock).toHaveBeenCalledWith(
      '/api/pickup-plot-inventory/work-assignments',
      {
        method: 'PUT',
        body: JSON.stringify({ targetUserId: 12, workTypes: ['transport', 'broker', 'billing'] }),
      },
    ));
    expect(notifySuccess).toHaveBeenCalledWith('Work assignments updated for Asha Rao.');
  });

  it('filters the staff list without changing assignments', async () => {
    render(<PickupPlotWorkAssignments />);
    await screen.findByText('Asha Rao');

    fireEvent.change(screen.getByRole('searchbox', { name: 'Search staff' }), { target: { value: 'billing manager' } });

    expect(screen.queryByText('Asha Rao')).not.toBeInTheDocument();
    expect(screen.getByText('No staff members match your search.')).toBeInTheDocument();
    expect(fetchApiMock).toHaveBeenCalledTimes(1);
  });

  it('keeps the page fixed and scrolls only the table data area', async () => {
    render(<PickupPlotWorkAssignments />);
    await screen.findByText('Asha Rao');

    const headerActions = screen.getByTestId('staff-work-assignment-header-actions');
    expect(headerActions).toContainElement(screen.getByRole('searchbox', { name: 'Search staff' }));
    expect(headerActions).toContainElement(screen.getByText('staff with assigned work'));
    expect(headerActions).toHaveStyle({
      flex: '1 1 640px', justifyContent: 'flex-end', minWidth: '0',
    });
    expect(screen.getByTestId('staff-work-assignment-count')).toHaveStyle({ height: '44px', boxSizing: 'border-box' });
    expect(screen.getByTestId('staff-work-assignment-page')).toHaveStyle({ overflow: 'hidden', minHeight: '0' });
    expect(screen.getByTestId('staff-work-assignment-table-scroll')).toHaveClass('pickup-plot-table-scroll', 'pickup-plot-table-body-scroll');
    expect(screen.getByTestId('staff-work-assignment-table-scroll')).toHaveStyle({
      flex: '0 0 auto', maxHeight: 'calc(100vh - 260px)', overflow: 'auto', minHeight: '0',
    });
    expect(screen.getByRole('table', { name: 'Staff work assignments' })).toHaveStyle({ display: 'block', tableLayout: 'fixed', borderCollapse: 'separate', borderSpacing: '0px' });
    expect(screen.getByRole('columnheader', { name: 'Staff' })).toHaveStyle({ position: 'sticky', top: '0px' });
  });

  it('uses only the outer table viewport for Generic CRM scrolling', async () => {
    const selector = 'body[data-vertical="generic"] .staff-work-assignment-page .pickup-plot-table-body-scroll > table.pickup-plot-leads-table > tbody';
    const cssRoot = postcss.parse(readFileSync(resolve(process.cwd(), 'src/index.css'), 'utf8'));
    let scrollRule;
    cssRoot.walkRules((rule) => {
      if (rule.selector.replace(/\s+/g, ' ').trim() === selector) scrollRule = rule;
    });

    const style = document.createElement('style');
    style.textContent = scrollRule?.toString() || '';
    document.head.appendChild(style);
    document.body.dataset.vertical = 'generic';

    render(<PickupPlotWorkAssignments />);
    await screen.findByText('Asha Rao');

    const viewport = screen.getByTestId('staff-work-assignment-table-scroll');
    const tableBody = screen.getByRole('table', { name: 'Staff work assignments' }).querySelector('tbody');
    expect(getComputedStyle(viewport).overflowY).toBe('auto');
    expect(getComputedStyle(tableBody).overflowY).toBe('visible');

    document.body.dataset.vertical = 'wellness';
    expect(getComputedStyle(tableBody).overflowY).toBe('auto');

    document.body.removeAttribute('data-vertical');
    style.remove();
  });

  it('distinguishes an empty staff directory from a search with no matches', async () => {
    fetchApiMock.mockResolvedValueOnce({ staff: [] });

    render(<PickupPlotWorkAssignments />);

    expect(await screen.findByText('No active staff accounts are available.')).toBeInTheDocument();
    expect(screen.queryByText('No staff members match your search.')).not.toBeInTheDocument();
  });

  it('shows a retry action when loading staff fails', async () => {
    fetchApiMock
      .mockRejectedValueOnce(new Error('Staff API unavailable'))
      .mockResolvedValueOnce({ staff: [] });

    render(<PickupPlotWorkAssignments />);

    expect(await screen.findByText('Staff API unavailable')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));

    expect(await screen.findByText('No active staff accounts are available.')).toBeInTheDocument();
    expect(fetchApiMock).toHaveBeenCalledTimes(2);
  });
});
