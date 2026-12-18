import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { LeadCampaignDial, LeadSelectionBar } from '../components/LeadWorkspaceControls';

it('requires an explicit campaign status selection before dialing', async () => {
  const dial = vi.fn(); const select = vi.fn();
  render(<LeadCampaignDial campaigns={[{ id: 10, name: 'Fresher outreach', leadCount: 40 }]} selectedIds={['10']} onSelection={select} onDial={dial} />);
  fireEvent.click(screen.getByRole('button', { name: 'Bulk dial' }));
  const dialog = await screen.findByRole('dialog', { name: 'Bulk dial options' });
  expect(within(dialog).getByLabelText(/Fresher outreach/)).toBeChecked();
  expect(dial).not.toHaveBeenCalled();
  fireEvent.click(within(dialog).getByRole('button', { name: /Choose lead statuses/ }));
  const confirm = within(dialog).getByRole('button', { name: 'Start campaign calls' });
  expect(confirm).toBeDisabled();
  expect(within(dialog).getAllByRole('checkbox')).toHaveLength(4);
  expect(within(dialog).queryByRole('checkbox', { name: /qualified/i })).toBeNull();
  fireEvent.click(within(dialog).getByRole('checkbox', { name: /^DNP/ }));
  fireEvent.click(within(dialog).getByRole('checkbox', { name: /^Junk/ }));
  fireEvent.click(confirm);
  expect(dial).toHaveBeenCalledExactlyOnceWith(['dnp', 'junk']);
});

it('assigns a selected staff member directly from the floating bar', async () => {
  const assign = vi.fn();
  render(<LeadSelectionBar count={2} canUpdate staff={[{ id: 8, name: 'Priya Nair' }]} campaigns={[]} onAssignStaff={assign} />);
  fireEvent.click(screen.getByRole('button', { name: 'Assign staff to selected leads' }));
  const options = await screen.findByRole('listbox', { name: 'Assign staff to selected leads' });
  fireEvent.click(within(options).getByRole('option', { name: 'Priya Nair' }));
  expect(assign).toHaveBeenCalledWith('8');
});

it('shows generic bulk edit actions directly in the selected row', () => {
  render(<LeadSelectionBar inline iconOnlyDelete count={2} canUpdate campaigns={[{ id: 10, name: 'Growth' }]} staff={[{ id: 8, name: 'Priya Nair' }]} onAssignCampaign={vi.fn()} onAssignStaff={vi.fn()} onAddTags={vi.fn()} />);
  const toolbar = screen.getByRole('toolbar', { name: 'Selected lead actions' });
  expect(within(toolbar).getByRole('button', { name: 'Assign campaign to selected leads' })).toBeInTheDocument();
  expect(within(toolbar).getByRole('button', { name: 'Add tags to selected leads' })).toBeInTheDocument();
  expect(within(toolbar).getByRole('button', { name: 'Assign staff to selected leads' })).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Bulk edit selected leads' })).not.toBeInTheDocument();
});

it('shows an icon-only delete action for generic selected leads', () => {
  render(<LeadSelectionBar inline iconOnlyDelete count={2} canDelete onDelete={vi.fn()} />);
  const button = screen.getByRole('button', { name: 'Delete selected leads' });
  expect(button).toHaveAttribute('title', 'Delete selected leads');
  expect(button.querySelector('.lead-tablet-action-label')).toHaveTextContent('Delete');
});

it('adds multiple saved tags between campaign and staff actions without replacing either action', async () => {
  const addTags = vi.fn();
  render(<LeadSelectionBar
    count={2}
    canUpdate
    staff={[{ id: 8, name: 'Priya Nair' }]}
    campaigns={[{ id: 10, name: 'Growth' }]}
    tags={['VIP', 'Strategic']}
    tagColors={{ vip: '#2563eb', strategic: '#059669' }}
    onAddTags={addTags}
  />);

  const campaign = screen.getByRole('button', { name: 'Assign campaign to selected leads' });
  const tagButton = screen.getByRole('button', { name: 'Add tags to selected leads' });
  const staff = screen.getByRole('button', { name: 'Assign staff to selected leads' });
  expect(campaign).toHaveAttribute('title', 'Assign campaign to selected leads');
  expect(campaign).toHaveStyle({ width: '155px' });
  expect(campaign.parentElement).toHaveStyle({ flex: '0 0 auto' });
  expect(tagButton).toHaveAttribute('title', 'Add tags to selected leads');
  expect(staff).toHaveAttribute('title', 'Assign staff to selected leads');
  expect(campaign.compareDocumentPosition(tagButton) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(tagButton.compareDocumentPosition(staff) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

  fireEvent.click(tagButton);
  const dialog = await screen.findByRole('dialog', { name: 'Add tags to selected leads' });
  fireEvent.click(within(dialog).getByRole('checkbox', { name: 'VIP' }));
  fireEvent.click(within(dialog).getByRole('checkbox', { name: 'Strategic' }));
  fireEvent.click(within(dialog).getByRole('button', { name: 'Add tags' }));

  expect(addTags).toHaveBeenCalledExactlyOnceWith(['VIP', 'Strategic']);
  expect(screen.queryByRole('dialog', { name: 'Add tags to selected leads' })).toBeNull();
});

it('provides tooltips for selected-lead header actions', () => {
  render(<LeadSelectionBar
    count={2}
    totalResults={20}
    onSelectAll={vi.fn()}
    canDial
    onDial={vi.fn()}
    onSchedule={vi.fn()}
    canUpdate
    campaigns={[]}
    staff={[]}
    tags={[]}
    onAddTags={vi.fn()}
    canDelete
    onDelete={vi.fn()}
    onClear={vi.fn()}
  />);

  expect(screen.getByRole('button', { name: 'Select all 20 results' })).toHaveAttribute('title', 'Select all 20 results');
  expect(screen.getByRole('button', { name: 'Clear lead selection' })).toHaveAttribute('title', 'Clear selection');
  expect(screen.getByRole('button', { name: 'Dial' })).toHaveAttribute('title', 'Dial selected leads');
  expect(screen.getByRole('button', { name: 'Schedule' })).toHaveAttribute('title', 'Schedule selected leads');
  expect(screen.getByRole('button', { name: 'Delete' })).toHaveAttribute('title', 'Delete selected leads');
});

it('opens the bulk tag picker below its trigger when there is room', async () => {
  render(<LeadSelectionBar count={1} canUpdate tags={['VIP']} onAddTags={vi.fn()} />);
  const trigger = screen.getByRole('button', { name: 'Add tags to selected leads' });
  const rectSpy = vi.spyOn(trigger, 'getBoundingClientRect').mockReturnValue({
    left: 700, right: 820, top: 90, bottom: 126, width: 120, height: 36,
  });

  fireEvent.click(trigger);
  const dialog = await screen.findByRole('dialog', { name: 'Add tags to selected leads' });

  expect(dialog.style.top).toBe('132px');
  expect(dialog.style.bottom).toBe('');
  expect(dialog.style.width).toBe('280px');
  expect(dialog.style.maxHeight).toBe('420px');
  rectSpy.mockRestore();
});

it('keeps the bulk tag picker at its original width and its inner buttons compact', async () => {
  render(<LeadSelectionBar count={1} canUpdate tags={[]} onAddTags={vi.fn()} onCreateTag={vi.fn()} />);
  fireEvent.click(screen.getByRole('button', { name: 'Add tags to selected leads' }));
  const dialog = await screen.findByRole('dialog', { name: 'Add tags to selected leads' });

  expect(dialog).toHaveStyle({ width: '280px' });
  expect(within(dialog).getByRole('button', { name: 'Create tag' })).toHaveStyle({ padding: '0.6rem 0.75rem' });
  expect(within(dialog).getByRole('button', { name: 'Cancel' })).toHaveStyle({ padding: '0.6rem 0.75rem' });
  expect(within(dialog).getByRole('button', { name: 'Add tags' })).toHaveStyle({ padding: '8px 0.75rem' });
  expect(dialog.querySelector('.lead-bulk-tag-create')).toHaveStyle({ gap: '8px', marginBottom: '8px' });
  expect(dialog.querySelector('.lead-bulk-tag-actions')).toHaveStyle({ gap: '8px', marginTop: '8px' });
});

it('opens the bulk tag picker above its trigger when the lower viewport is short', async () => {
  render(<LeadSelectionBar count={1} canUpdate tags={['VIP']} onAddTags={vi.fn()} />);
  const trigger = screen.getByRole('button', { name: 'Add tags to selected leads' });
  const rectSpy = vi.spyOn(trigger, 'getBoundingClientRect').mockReturnValue({
    left: 700, right: 820, top: 690, bottom: 726, width: 120, height: 36,
  });

  fireEvent.click(trigger);
  const dialog = await screen.findByRole('dialog', { name: 'Add tags to selected leads' });

  expect(dialog.style.top).toBe('');
  expect(dialog.style.bottom).toBe('84px');
  expect(dialog.style.maxHeight).toBe('420px');
  rectSpy.mockRestore();
});

it('creates a new saved tag from the bulk picker and selects it for applying', async () => {
  const addTags = vi.fn();
  const createTag = vi.fn().mockResolvedValue({ name: 'Priority', color: '#6366f1' });
  render(<LeadSelectionBar
    count={1}
    canUpdate
    tags={[]}
    onCreateTag={createTag}
    onAddTags={addTags}
  />);

  fireEvent.click(screen.getByRole('button', { name: 'Add tags to selected leads' }));
  const dialog = await screen.findByRole('dialog', { name: 'Add tags to selected leads' });
  fireEvent.change(within(dialog).getByRole('textbox', { name: 'New tag name' }), {
    target: { value: 'Priority' },
  });
  fireEvent.click(within(dialog).getByRole('button', { name: 'Create tag' }));

  await waitFor(() => expect(createTag).toHaveBeenCalledExactlyOnceWith('Priority', '#6366f1'));
  expect(await within(dialog).findByRole('checkbox', { name: 'Priority' })).toBeChecked();
  fireEvent.click(within(dialog).getByRole('button', { name: 'Add tags' }));
  expect(addTags).toHaveBeenCalledExactlyOnceWith(['Priority']);
});

it('deletes a saved tag from the bulk picker and removes it from the available options', async () => {
  const deleteTag = vi.fn().mockResolvedValue(true);
  render(<LeadSelectionBar
    count={1}
    canUpdate
    tags={['hello', 'me']}
    onAddTags={vi.fn()}
    onDeleteTag={deleteTag}
  />);

  fireEvent.click(screen.getByRole('button', { name: 'Add tags to selected leads' }));
  const dialog = await screen.findByRole('dialog', { name: 'Add tags to selected leads' });
  fireEvent.click(within(dialog).getByRole('button', { name: 'Delete saved tag hello' }));

  await waitFor(() => expect(deleteTag).toHaveBeenCalledExactlyOnceWith('hello'));
  await waitFor(() => expect(within(dialog).queryByRole('checkbox', { name: 'hello' })).toBeNull());
  expect(within(dialog).getByRole('checkbox', { name: 'me' })).toBeInTheDocument();
});

it('shows accurate compact progress without a native full-width loading banner', async () => {
  render(<LeadSelectionBar count={100} busy progress={{ done: 20, total: 100 }} staff={[]} campaigns={[]} />);
  const progress = screen.getByRole('progressbar', { name: 'Bulk action progress' });
  expect(progress).toHaveAttribute('aria-valuenow', '20');
  expect(progress).toHaveAttribute('aria-valuemax', '100');
  expect(progress.firstChild).toHaveStyle({ width: '20%' });
  await waitFor(() => expect(screen.getByText('Updating 20 / 100')).toBeInTheDocument());
});
it('dials multiple statuses without selecting a campaign', async () => {
  const dial = vi.fn();
  render(<LeadCampaignDial campaigns={[]} selectedIds={[]} onDial={dial} />);
  fireEvent.click(screen.getByRole('button', { name: 'Bulk dial' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Choose status' }));
  const start = screen.getByRole('button', { name: 'Start bulk calls' });
  expect(start).toBeDisabled();
  fireEvent.click(screen.getByRole('checkbox', { name: /^DNP/ }));
  fireEvent.click(screen.getByRole('checkbox', { name: /^Pending/ }));
  fireEvent.click(start);
  expect(dial).toHaveBeenCalledExactlyOnceWith(['dnp', 'pending'], true);
});
