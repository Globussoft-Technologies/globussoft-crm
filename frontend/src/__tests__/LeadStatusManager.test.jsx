import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import LeadStatusManager from '../components/LeadStatusManager';
import { DEFAULT_LEAD_STATUS_STAGES, LEAD_STATUSES_CHANGED } from '../hooks/useGenericLeadStatuses';

const fetchApi = vi.fn();
vi.mock('../utils/api', () => ({ fetchApi: (...args) => fetchApi(...args) }));
const notify = { success: vi.fn(), error: vi.fn(), confirm: vi.fn() };
vi.mock('../utils/notify', () => ({ useNotify: () => notify }));
beforeEach(() => { fetchApi.mockReset().mockResolvedValue({}); notify.error.mockReset(); notify.confirm.mockReset().mockResolvedValue(true); });
afterEach(() => { vi.restoreAllMocks(); });

// jsdom has no layout; give the real drag sensors measurable stage cards.
function measureStageCards() {
  const original = Element.prototype.getBoundingClientRect;
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function () {
    if (this.classList.contains('cp-stage-manager-row')) {
      const index = Array.from(this.parentElement.children).indexOf(this);
      return new DOMRect(0, index * 180, 650, 160);
    }
    return original.call(this);
  });
}

describe('LeadStatusManager', () => {
  it.each([
    ['Delete stage Contacted', 'Contacted', true],
    ['Delete stage Contacted', 'Contacted', false],
    ['Delete status Unqualified', 'Unqualified', true],
    ['Delete status Unqualified', 'Unqualified', false],
    ['Delete stage Qualified / Unqualified', 'Qualified', true],
    ['Delete stage Qualified / Unqualified', 'Qualified', false],
  ])('requests confirmation for %s and honors the answer %s %s', async (button, label, confirmed) => {
    let resolveConfirmation;
    notify.confirm.mockImplementation(() => new Promise((resolve) => { resolveConfirmation = resolve; }));
    render(<LeadStatusManager stages={DEFAULT_LEAD_STATUS_STAGES} scope="tenant-5" onClose={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: button, exact: true }));
    expect(notify.confirm).toHaveBeenCalledWith(expect.objectContaining({
      title: button === 'Delete stage Qualified / Unqualified' ? 'Delete status stage' : 'Delete status',
      message: expect.stringContaining(label), confirmText: 'Delete', cancelText: 'Cancel', destructive: true,
    }));
    expect(screen.getByDisplayValue(label)).toBeInTheDocument();
    expect(fetchApi).not.toHaveBeenCalled();
    await act(async () => resolveConfirmation(confirmed));
    if (confirmed) expect(screen.queryByDisplayValue(label)).not.toBeInTheDocument();
    else expect(screen.getByDisplayValue(label)).toBeInTheDocument();
    if (button === 'Delete status Unqualified') expect(screen.getByDisplayValue('Qualified')).toBeInTheDocument();
    expect(fetchApi).not.toHaveBeenCalled();
  });

  it.each(['lord', 'LORD', 'LoRd'])('treats custom status name %s as the existing Lord status', (name) => {
    const stages = [...DEFAULT_LEAD_STATUS_STAGES, {
      id: 'lord', title: 'Lord', options: [{ id: 'lord', label: 'Lord', backend: 'Lord', negative: false }],
    }];
    render(<LeadStatusManager stages={stages} scope="tenant-5" onClose={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: 'Add status', exact: true }));
    fireEvent.change(screen.getByLabelText('Stage 8 status 1 name'), { target: { value: name } });
    fireEvent.click(screen.getByRole('button', { name: 'Save statuses' }));
    expect(notify.error).toHaveBeenCalledWith(`The status “${name}” already exists. Please choose a different name.`);
    expect(fetchApi).not.toHaveBeenCalled();
  });

  it('saves win and junk as custom names without confusing junk with the legacy Unqualified status', async () => {
    render(<LeadStatusManager stages={DEFAULT_LEAD_STATUS_STAGES} scope="tenant-5" onClose={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: 'Add status', exact: true }));
    fireEvent.change(screen.getByLabelText('Stage 7 status 1 name'), { target: { value: 'win' } });
    fireEvent.click(screen.getAllByRole('button', { name: 'Add status to this stage' })[6]);
    fireEvent.change(screen.getByLabelText('Stage 7 status 2 name'), { target: { value: 'junk' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save statuses' }));
    await waitFor(() => expect(fetchApi).toHaveBeenCalledOnce());
    const stages = JSON.parse(JSON.parse(fetchApi.mock.calls[0][1].body).value);
    expect(stages[6].options[0]).toMatchObject({ label: 'win', status: 'win' });
    expect(stages[6].options[1]).toMatchObject({ label: 'junk', status: stages[6].options[1].id });
    expect(stages[6].options[1].status).not.toBe('Unqualified');
  });

  it('drags a whole grouped stage to a new position and saves that order', async () => {
    measureStageCards();
    const user = userEvent.setup();
    render(<LeadStatusManager stages={DEFAULT_LEAD_STATUS_STAGES} scope="tenant-5" onClose={vi.fn()} />);
    const handle = screen.getByRole('button', { name: 'Drag stage Qualified / Unqualified' });
    handle.focus();
    await user.keyboard('[Space]');
    await waitFor(() => expect(handle).toHaveAttribute('aria-pressed', 'true'));
    await user.keyboard('[ArrowUp]');
    await user.keyboard('[Space]');
    await waitFor(() => expect(screen.getByLabelText('Stage 3 status 1 name')).toHaveValue('Qualified'));
    expect(screen.getByLabelText('Stage 3 status 2 name')).toHaveValue('Unqualified');
    expect(fetchApi).not.toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: 'Save statuses' }));
    await waitFor(() => expect(fetchApi).toHaveBeenCalledOnce());
    const stages = JSON.parse(JSON.parse(fetchApi.mock.calls[0][1].body).value);
    expect(stages.map((stage) => stage.id)).toEqual(['new', 'contacted', 'qualified-unqualified', 'interested', 'lost', 'won-churned']);
    expect(stages[2].options.map((option) => option.status)).toEqual(['Qualified', 'Unqualified']);
  });

  it('cancels a drag with Escape without closing the editor or changing the order', async () => {
    measureStageCards();
    const user = userEvent.setup();
    const close = vi.fn();
    render(<LeadStatusManager stages={DEFAULT_LEAD_STATUS_STAGES} scope="tenant-5" onClose={close} />);
    const handle = screen.getByRole('button', { name: 'Drag stage Contacted' });
    handle.focus();
    await user.keyboard('[Space]');
    await waitFor(() => expect(handle).toHaveAttribute('aria-pressed', 'true'));
    await user.keyboard('[ArrowDown]');
    await user.keyboard('[Escape]');
    expect(close).not.toHaveBeenCalled();
    expect(screen.getByLabelText('Stage 2 status 1 name')).toHaveValue('Contacted');
    expect(fetchApi).not.toHaveBeenCalled();
  });

  it('scrolls to, highlights, and focuses a newly added status', () => {
    const originalScroll = Element.prototype.scrollIntoView;
    const scroll = vi.fn();
    Element.prototype.scrollIntoView = scroll;
    try {
      render(<LeadStatusManager stages={DEFAULT_LEAD_STATUS_STAGES} scope="tenant-5" onClose={vi.fn()} />);
      expect(screen.queryByRole('button', { name: 'Move status Interested up' })).toBeNull();
      expect(screen.getByRole('button', { name: 'Move Qualified / Unqualified up' })).toBeInTheDocument();
      fireEvent.click(screen.getByRole('button', { name: 'Add status', exact: true }));
      const input = screen.getByLabelText('Stage 7 status 1 name');
      expect(input).toHaveFocus();
      expect(input.closest('.cp-stage-manager-row')).toHaveClass('cp-status-manager-new-stage');
      expect(scroll).toHaveBeenCalledWith({ behavior: 'smooth', block: 'nearest' });
      expect(fetchApi).not.toHaveBeenCalled();
    } finally { Element.prototype.scrollIntoView = originalScroll; }
  });

  it('adds, deletes, reorders, and saves the lead configuration without modifying lead records', async () => {
    const close = vi.fn();
    const changed = vi.fn();
    window.addEventListener(LEAD_STATUSES_CHANGED, changed);
    render(<LeadStatusManager stages={DEFAULT_LEAD_STATUS_STAGES} scope="tenant-5" onClose={close} />);
    fireEvent.click(screen.getByRole('button', { name: 'Delete stage Contacted' }));
    await waitFor(() => expect(screen.queryByDisplayValue('Contacted')).not.toBeInTheDocument());
    fireEvent.click(screen.getByRole('button', { name: 'Add status', exact: true }));
    fireEvent.change(screen.getByLabelText('Stage 6 status 1 name'), { target: { value: 'Follow up' } });
    fireEvent.click(screen.getByRole('button', { name: 'Move Follow up up' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save statuses' }));
    await waitFor(() => expect(close).toHaveBeenCalledOnce());
    expect(fetchApi).toHaveBeenCalledOnce();
    expect(fetchApi.mock.calls[0][0]).toBe('/api/tenant-settings/generic.leadStatusStages');
    const stages = JSON.parse(JSON.parse(fetchApi.mock.calls[0][1].body).value);
    expect(stages.map((stage) => stage.title)).toEqual(['New', 'Interested', 'Qualified / Unqualified', 'Lost', 'Follow up', 'Won / Churned']);
    expect(stages[4].options[0]).toMatchObject({ label: 'Follow up', status: 'Follow up', negative: false });
    expect(changed.mock.calls[0][0].detail.scope).toBe('tenant-5');
    window.removeEventListener(LEAD_STATUSES_CHANGED, changed);
  });

  it('keeps changes unsaved on cancel and refuses duplicate names', async () => {
    const close = vi.fn();
    render(<LeadStatusManager stages={DEFAULT_LEAD_STATUS_STAGES} scope="tenant-5" onClose={close} />);
    fireEvent.change(screen.getByLabelText('Stage 2 status 1 name'), { target: { value: 'New' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save statuses' }));
    expect(notify.error).toHaveBeenCalledWith('The status “New” already exists. Please choose a different name.');
    expect(screen.queryByRole('alert')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(close).toHaveBeenCalledOnce();
    expect(fetchApi).not.toHaveBeenCalled();
  });

  it.each(['won', ' WON '])('identifies the duplicate name %s in its toast', (name) => {
    render(<LeadStatusManager stages={DEFAULT_LEAD_STATUS_STAGES} scope="tenant-5" onClose={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: 'Add status', exact: true }));
    fireEvent.change(screen.getByLabelText('Stage 7 status 1 name'), { target: { value: name } });
    fireEvent.click(screen.getByRole('button', { name: 'Save statuses' }));
    expect(notify.error).toHaveBeenCalledWith(`The status “${name.trim()}” already exists. Please choose a different name.`);
    expect(fetchApi).not.toHaveBeenCalled();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('keeps the editor open and shows a failed save in one toast', async () => {
    fetchApi.mockRejectedValue(new Error('Unable to save'));
    const close = vi.fn();
    render(<LeadStatusManager stages={DEFAULT_LEAD_STATUS_STAGES} scope="tenant-5" onClose={close} />);
    fireEvent.click(screen.getByRole('button', { name: 'Save statuses' }));
    await waitFor(() => expect(notify.error).toHaveBeenCalledWith('Unable to save'));
    expect(notify.error).toHaveBeenCalledOnce();
    expect(fetchApi).toHaveBeenCalledWith('/api/tenant-settings/generic.leadStatusStages', expect.objectContaining({ silent: true }));
    expect(screen.queryByRole('alert')).toBeNull();
    expect(close).not.toHaveBeenCalled();
  });
});
