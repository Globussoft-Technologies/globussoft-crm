/**
 * The package detail dialog.
 *
 * Two properties, both learned the hard way:
 *
 *   1. It portals to <body>. The app shell's <main> runs `animation: fadeIn
 *      ... forwards`, and that animation's final keyframe leaves a transform
 *      on the element — which makes <main> the containing block for
 *      `position: fixed` descendants. Rendered in place, the overlay anchored
 *      to the scrolling content column instead of the viewport, so clicking a
 *      card near the bottom of the page opened the dialog somewhere else.
 *
 *   2. Services have explicit treatment statuses; the package progress bar is
 *      weighted by each service's session allocation and status.
 */

import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

const fetchApiMock = vi.fn();
vi.mock('../utils/api', () => ({
  fetchApi: (...args) => fetchApiMock(...args),
  getAuthToken: () => 'test-token',
}));

const notifyObj = { error: vi.fn(), success: vi.fn(), info: vi.fn(), confirm: vi.fn() };
vi.mock('../utils/notify', () => ({ useNotify: () => notifyObj }));

import TreatmentDetailModal from '../pages/wellness/services/TreatmentDetailModal';

const PLAN = {
  id: 1436,
  name: '1 Year plan',
  status: 'active',
  totalSessions: 4,
  completedSessions: 0,
  totalPrice: 308418,
  startedAt: '2026-08-27T00:00:00.000Z',
  nextDueAt: '2027-08-27T00:00:00.000Z',
  patient: { id: 5, name: 'Sourav Adak' },
  serviceStatuses: { 10: 'active', 11: 'in_treatment' },
  packageServices: [
    { id: 10, name: 'Hair Botox', category: 'Hair', sessions: 2, status: 'active' },
    { id: 11, name: 'PRP Therapy', category: 'Skin', sessions: 2, status: 'in_treatment' },
  ],
  serviceProgress: { completedUnits: 1, totalUnits: 4, percent: 25 },
};

beforeEach(() => {
  fetchApiMock.mockReset().mockResolvedValue({});
  notifyObj.success.mockReset();
});

describe('<TreatmentDetailModal />', () => {
  it('renders into document.body, not inside the page that opened it', () => {
    // The regression: a fixed overlay inside <main> is trapped by <main>'s
    // transform and lands wherever that column happens to be scrolled to.
    const { container } = render(
      <TreatmentDetailModal treatment={PLAN} onClose={vi.fn()} onChanged={vi.fn()} />
    );

    expect(container).toBeEmptyDOMElement();
    expect(screen.getByText('1 Year plan')).toBeInTheDocument();
  });

  it('does not offer a package-level completion shortcut', async () => {
    render(<TreatmentDetailModal treatment={PLAN} canUpdate onClose={vi.fn()} onChanged={vi.fn()} />);

    expect(screen.queryByRole('button', { name: /mark complete/i })).not.toBeInTheDocument();
    expect(screen.getByText(/in treatment counts as halfway; completed counts fully/i)).toBeInTheDocument();
  });

  it('lists each package service with its current status and session allocation', () => {
    render(<TreatmentDetailModal treatment={PLAN} canUpdate onClose={vi.fn()} onChanged={vi.fn()} />);

    expect(screen.getByRole('dialog', { name: '1 Year plan' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Patient profile' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Package summary' })).toBeInTheDocument();
    expect(screen.getByTestId('treatment-service-10')).toHaveTextContent('Hair Botox');
    expect(screen.getByTestId('treatment-service-10')).toHaveTextContent('2 sessions');
    expect(screen.getByTestId('treatment-service-status-10')).toHaveValue('active');
    expect(screen.getByTestId('treatment-service-status-11')).toHaveValue('in_treatment');
    expect(screen.getByText('Service progress')).toBeInTheDocument();
    expect(screen.getByText('1 of 4 weighted sessions')).toBeInTheDocument();
    expect(screen.getByText('25%')).toBeInTheDocument();
  });

  it('updates one service status and refreshes weighted package progress', async () => {
    const user = userEvent.setup();
    const onChanged = vi.fn();
    const updatedPlan = {
      ...PLAN,
      serviceStatuses: { 10: 'completed', 11: 'in_treatment' },
      packageServices: [
        { ...PLAN.packageServices[0], status: 'completed' },
        PLAN.packageServices[1],
      ],
      serviceProgress: { completedUnits: 3, totalUnits: 4, percent: 75 },
    };
    fetchApiMock.mockResolvedValue({ success: true, data: updatedPlan });
    render(<TreatmentDetailModal treatment={PLAN} canUpdate onClose={vi.fn()} onChanged={onChanged} />);

    await user.selectOptions(screen.getByTestId('treatment-service-status-10'), 'completed');

    await waitFor(() => expect(fetchApiMock).toHaveBeenCalledOnce());
    expect(fetchApiMock.mock.calls[0][0]).toBe('/api/wellness/treatment-plans/1436');
    expect(JSON.parse(fetchApiMock.mock.calls[0][1].body)).toEqual({
      serviceStatuses: { 10: 'completed', 11: 'in_treatment' },
    });
    expect(await screen.findByText('3 of 4 weighted sessions')).toBeInTheDocument();
    expect(screen.getByText('75%')).toBeInTheDocument();
    expect(onChanged).toHaveBeenCalledWith(updatedPlan);
  });

  it('still allows pausing and cancelling', async () => {
    const user = userEvent.setup();
    render(<TreatmentDetailModal treatment={PLAN} canUpdate onClose={vi.fn()} onChanged={vi.fn()} />);

    await user.click(screen.getByRole('button', { name: /pause/i }));

    await waitFor(() => expect(fetchApiMock).toHaveBeenCalledOnce());
    const [url, opts] = fetchApiMock.mock.calls[0];
    expect(url).toBe('/api/wellness/treatment-plans/1436');
    expect(JSON.parse(opts.body)).toEqual({ status: 'paused' });
  });

  it('lets a package closed by mistake be resumed', async () => {
    // With no "Mark complete" button, Resume is the only way back — so it has
    // to be reachable on a completed plan.
    const user = userEvent.setup();
    render(
      <TreatmentDetailModal
        treatment={{ ...PLAN, status: 'completed' }}
        canUpdate
        onClose={vi.fn()}
        onChanged={vi.fn()}
      />
    );

    expect(screen.getByRole('button', { name: /resume package/i })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /resume/i }));

    await waitFor(() => expect(fetchApiMock).toHaveBeenCalledOnce());
    expect(JSON.parse(fetchApiMock.mock.calls[0][1].body)).toEqual({ status: 'active' });
  });

  it('closes on a backdrop click without touching the plan', async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    render(<TreatmentDetailModal treatment={PLAN} onClose={onClose} onChanged={vi.fn()} />);

    await user.click(screen.getByText('1 Year plan'));
    expect(onClose).not.toHaveBeenCalled();

    await user.click(screen.getByRole('button', { name: 'Close package details' }));
    expect(onClose).toHaveBeenCalled();
    expect(fetchApiMock).not.toHaveBeenCalled();
  });
});
