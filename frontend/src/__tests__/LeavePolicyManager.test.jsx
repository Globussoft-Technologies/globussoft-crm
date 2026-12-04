import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

const fetchApiMock = vi.fn();
vi.mock('../utils/api', () => ({ fetchApi: (...args) => fetchApiMock(...args) }));

const notifyError = vi.fn();
const notifySuccess = vi.fn();
vi.mock('../utils/notify', () => ({
  useNotify: () => ({ error: notifyError, success: notifySuccess }),
}));

import LeavePolicyManager from '../components/wellness/LeavePolicyManager';

const OPTIONS = {
  employees: [
    { id: 10, name: 'Priya Sharma', email: 'priya@example.test' },
    { id: 11, name: 'Arjun Patel', email: 'arjun@example.test' },
  ],
  teams: [{ id: 2, name: 'Wellness Operations' }],
};

function renderManager(props = {}) {
  return render(<LeavePolicyManager canManage onSaved={vi.fn()} {...props} />);
}

beforeEach(() => {
  fetchApiMock.mockReset();
  fetchApiMock.mockImplementation((url) => {
    if (url === '/api/leave/policy-groups') return Promise.resolve([]);
    if (url === '/api/leave/policy-groups/options') return Promise.resolve(OPTIONS);
    return Promise.resolve([]);
  });
  notifyError.mockReset();
  notifySuccess.mockReset();
});

describe('<LeavePolicyManager />', () => {
  it('shows the basic-policy action only to users with policy management access', async () => {
    const view = renderManager();
    await waitFor(() => expect(screen.getByRole('button', { name: /Create a basic leave policy/i })).toBeInTheDocument());

    view.unmount();
    render(<LeavePolicyManager canManage={false} />);
    expect(screen.queryByRole('button', { name: /Create a basic leave policy/i })).not.toBeInTheDocument();
  });

  it('creates an all-staff policy with explicit organization-configured days and no national defaults', async () => {
    const user = userEvent.setup();
    const groups = [];
    fetchApiMock.mockImplementation((url, opts) => {
      if (url === '/api/leave/policy-groups' && opts?.method === 'POST') {
        const body = JSON.parse(opts.body);
        groups.splice(0, groups.length, {
          id: 31,
          ...body,
          isActive: true,
          assignments: [],
          approver: null,
          policies: body.leaveTypes.map((item, index) => ({ id: 41 + index, ...item })),
        });
        return Promise.resolve(groups[0]);
      }
      if (url === '/api/leave/policy-groups') return Promise.resolve(groups);
      if (url === '/api/leave/policy-groups/options') return Promise.resolve(OPTIONS);
      return Promise.resolve([]);
    });

    renderManager();
    await user.click(await screen.findByRole('button', { name: /Create a basic leave policy/i }));
    const dialog = screen.getByRole('dialog', { name: /Create Leave Policy/i });
    await user.type(within(dialog).getByLabelText(/Policy name/i), ' for clinic staff');
    await user.type(within(dialog).getByLabelText(/Casual allowed days/i), '10');
    await user.type(within(dialog).getByLabelText(/Sick allowed days/i), '6');
    await user.type(within(dialog).getByLabelText(/Annual \/ Earned allowed days/i), '18');
    await user.click(within(dialog).getByRole('button', { name: /Save & Activate/i }));

    await waitFor(() => {
      const call = fetchApiMock.mock.calls.find(
        ([url, opts]) => url === '/api/leave/policy-groups' && opts?.method === 'POST',
      );
      expect(call).toBeDefined();
      expect(JSON.parse(call[1].body)).toEqual({
        name: 'Basic Leave Policy for clinic staff',
        scopeType: 'ALL',
        targetIds: [],
        approverMode: 'MANAGER',
        approverId: null,
        leaveTypes: [
          { leaveType: 'CASUAL', annualEntitlement: 10, carryForwardCap: null },
          { leaveType: 'SICK', annualEntitlement: 6, carryForwardCap: null },
          { leaveType: 'EARNED', annualEntitlement: 18, carryForwardCap: null },
        ],
      });
    });
    expect(notifySuccess).toHaveBeenCalledWith('Leave policy saved and activated');
    expect(await screen.findByText('Basic Leave Policy for clinic staff')).toBeInTheDocument();
    expect(screen.getByText(/Casual: 10 days\/year/i)).toBeInTheDocument();
  });

  it('supports team assignment and a named approver', async () => {
    const user = userEvent.setup();
    renderManager();
    await user.click(await screen.findByRole('button', { name: /Create Policy/i }));

    const dialog = screen.getByRole('dialog', { name: /Create Leave Policy/i });
    await user.type(within(dialog).getByLabelText(/Policy name/i), 'Operations Leave');
    await user.click(within(dialog).getByLabelText(/Include Casual/i));
    await user.type(within(dialog).getByLabelText(/Casual allowed days/i), '8');
    await user.selectOptions(within(dialog).getByLabelText(/Applies to/i), 'TEAM');
    await user.click(within(dialog).getByLabelText(/Wellness Operations/i));
    const appliesTo = within(dialog).getByLabelText(/Applies to/i);
    const approver = within(dialog).getByLabelText(/Approver/i);
    expect(appliesTo).toHaveClass('leave-select');
    expect(approver).toHaveClass('leave-select');
    await user.click(approver);
    const approverSearch = screen.getByRole('searchbox', { name: /Search approvers/i });
    await user.type(approverSearch, 'priya@example.test');
    const approverOptions = within(screen.getByRole('listbox', { name: /Approver options/i }));
    expect(approverOptions.queryByRole('option', { name: /Arjun Patel/i })).not.toBeInTheDocument();
    await user.click(approverOptions.getByRole('option', { name: /Priya Sharma/i }));
    await user.click(within(dialog).getByRole('button', { name: /Save & Activate/i }));

    await waitFor(() => {
      const call = fetchApiMock.mock.calls.find(
        ([url, opts]) => url === '/api/leave/policy-groups' && opts?.method === 'POST',
      );
      expect(call).toBeDefined();
      expect(JSON.parse(call[1].body)).toMatchObject({
        name: 'Operations Leave',
        scopeType: 'TEAM',
        targetIds: [2],
        approverMode: 'USER',
        approverId: 10,
        leaveTypes: [{ leaveType: 'CASUAL', annualEntitlement: 8, carryForwardCap: null }],
      });
    });
  });

  it('lets admins add and save a custom leave type', async () => {
    const user = userEvent.setup();
    renderManager();
    await user.click(await screen.findByRole('button', { name: /Create Policy/i }));

    const dialog = screen.getByRole('dialog', { name: /Create Leave Policy/i });
    await user.type(within(dialog).getByLabelText(/Policy name/i), 'Clinic Leave');
    await user.click(within(dialog).getByRole('button', { name: /Add leave type/i }));
    await user.type(within(dialog).getByLabelText(/Custom leave type name/i), 'Bereavement');
    await user.type(within(dialog).getByLabelText(/Bereavement allowed days/i), '5');
    await user.type(within(dialog).getByLabelText(/Bereavement carry-forward cap/i), '1');
    await user.click(within(dialog).getByRole('button', { name: /Save & Activate/i }));

    await waitFor(() => {
      const call = fetchApiMock.mock.calls.find(
        ([url, opts]) => url === '/api/leave/policy-groups' && opts?.method === 'POST',
      );
      expect(call).toBeDefined();
      expect(JSON.parse(call[1].body)).toMatchObject({
        name: 'Clinic Leave',
        leaveTypes: [{
          leaveType: 'CUSTOM:bereavement',
          displayName: 'Bereavement',
          annualEntitlement: 5,
          carryForwardCap: 1,
        }],
      });
    });
  });

  it('lists configured policies and loads them into the edit flow', async () => {
    const user = userEvent.setup();
    fetchApiMock.mockImplementation((url) => {
      if (url === '/api/leave/policy-groups') return Promise.resolve([{
        id: 5,
        name: 'Clinic Staff',
        scopeType: 'ALL',
        approverMode: 'MANAGER',
        approverId: null,
        assignments: [],
        policies: [
          { id: 9, leaveType: 'CASUAL', annualEntitlement: 12, carryForwardCap: null },
          { id: 10, leaveType: 'CUSTOM:bereavement', displayName: 'Bereavement', annualEntitlement: 5, carryForwardCap: 1 },
        ],
      }]);
      if (url === '/api/leave/policy-groups/options') return Promise.resolve(OPTIONS);
      return Promise.resolve([]);
    });

    renderManager();
    expect(await screen.findByText(/Casual: 12 days\/year/i)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /Edit Clinic Staff/i }));
    const dialog = screen.getByRole('dialog', { name: /Edit Leave Policy/i });
    expect(within(dialog).getByLabelText(/Policy name/i)).toHaveValue('Clinic Staff');
    expect(within(dialog).getByLabelText(/Casual allowed days/i)).toHaveValue(12);
    expect(within(dialog).getByLabelText(/Custom leave type name/i)).toHaveValue('Bereavement');
    expect(within(dialog).getByLabelText(/Bereavement allowed days/i)).toHaveValue(5);
  });

  it('shows existing standalone policies instead of a false empty state', async () => {
    fetchApiMock.mockImplementation((url) => {
      if (url === '/api/leave/policy-groups') return Promise.resolve([]);
      if (url === '/api/leave/policy-groups/options') return Promise.resolve(OPTIONS);
      if (url === '/api/leave/policies') return Promise.resolve([{
        id: 20,
        name: 'Legacy Casual',
        leaveType: 'CASUAL',
        annualEntitlement: 8,
        policyGroupId: null,
      }]);
      return Promise.resolve([]);
    });

    renderManager();
    expect(await screen.findByText(/Existing leave policies/i)).toBeInTheDocument();
    expect(screen.getByText(/Legacy Casual · Casual: 8 days\/year/i)).toBeInTheDocument();
    expect(screen.queryByText(/No leave policy is active/i)).not.toBeInTheDocument();
  });
});
