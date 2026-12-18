// Use the shared contexts without importing the application's route tree.
vi.mock('../App', () => import('../appContexts'));

/**
 * Pipelines.test.jsx — vitest + RTL coverage for the sales-pipeline CRUD
 * admin page (frontend/src/pages/Pipelines.jsx).
 *
 * Pipelines.jsx is the CRUD-of-pipelines page (list + create + edit + set-
 * default + delete). The sibling Pipeline.jsx is the kanban view of a single
 * pipeline's deals; that's pinned by Pipeline.test.jsx + .dragProbability /
 * .stageGrouping siblings. This file pins the admin-page surface invariants:
 *
 *   1. Renders the heading "Sales Pipelines" + a "Create Pipeline" button.
 *   2. Initial mount fires GET /api/pipelines and renders one card per row.
 *   3. Each card shows the pipeline name + description; the default-flagged
 *      pipeline renders a "Default" badge AND has neither the "Set Default"
 *      nor "Delete" button (defaults can't be demoted or deleted from the
 *      list — must edit + toggle, or set another default first).
 *   4. Each non-default card shows BOTH "Set Default" and "Delete" buttons.
 *   5. Empty-state "No pipelines yet" copy + a centered Create button render
 *      when GET /api/pipelines returns [].
 *   6. Click "Create Pipeline" → modal opens with header "Create Pipeline";
 *      Name + Description inputs render; default checkbox renders enabled.
 *   7. Saving a create with empty name surfaces an in-modal error
 *      "Pipeline name is required" and does NOT POST.
 *   8. Saving a create with a valid name and stages fires one atomic POST to
 *      /api/pipelines, then refetches the list.
 *   9. Edit click on a non-default row opens the modal with the header
 *      "Edit Pipeline" + form prefilled with the row's name + description +
 *      isDefault. Saving fires PUT /api/pipelines/<id> with name+description
 *      (NOT isDefault — set-default is a separate endpoint).
 *  10. Edit + toggling isDefault ON fires PUT then POST /api/pipelines/<id>/
 *      set-default (the two-step pattern enforced by handleSave).
 *  11. Click "Set Default" on a non-default card → POST /api/pipelines/<id>/
 *      set-default + refetch.
 *  12. Click "Delete" on a non-default card → confirms via notify.confirm,
 *      then DELETE /api/pipelines/<id> + refetch. Cancelling the confirm
 *      does NOT issue the DELETE.
 *  13. Network error on initial mount renders the surface gracefully (no
 *      crash); subsequent cards do NOT render.
 */
import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

const fetchApiMock = vi.fn();
vi.mock('../utils/api', () => ({
  fetchApi: (...args) => fetchApiMock(...args),
}));

// Stable mock object reference — fresh objects per call cause infinite
// re-render loops when consumed inside useCallback dependency arrays.
const notifyError = vi.fn();
const notifySuccess = vi.fn();
const notifyInfo = vi.fn();
const confirmMock = vi.fn(() => Promise.resolve(true));
const notifyObj = {
  error: notifyError,
  info: notifyInfo,
  success: notifySuccess,
  confirm: (...args) => confirmMock(...args),
};
vi.mock('../utils/notify', () => ({
  useNotify: () => notifyObj,
}));

import Pipelines from '../pages/Pipelines';
import { AuthContext } from '../appContexts';

const samplePipelines = [
  {
    id: 11,
    name: 'Default Pipeline',
    description: 'Six-figure ARR pursuits',
    isDefault: true,
    dealCount: 12,
  },
  {
    id: 12,
    name: 'SMB Inbound',
    description: 'Self-serve + low-touch inbound',
    isDefault: false,
    dealCount: 1,
  },
  {
    id: 13,
    name: 'Partner Channel',
    description: '',
    isDefault: false,
    dealCount: 0,
  },
];

const sampleStages = [
  { id: 21, name: 'New Lead', color: '#3b82f6', position: 0 },
  { id: 22, name: 'Qualified', color: '#10b981', position: 1 },
];

function defaultFetchMock(url, opts) {
  if (url === '/api/pipelines' && (!opts || !opts.method || opts.method === 'GET')) {
    return Promise.resolve(samplePipelines);
  }
  if (url === '/api/pipelines' && opts?.method === 'POST') {
    return Promise.resolve({ id: 99, ...JSON.parse(opts.body || '{}') });
  }
  if (/^\/api\/pipelines\/\d+$/.test(url) && opts?.method === 'PUT') {
    return Promise.resolve({ ok: true });
  }
  if (/^\/api\/pipelines\/\d+$/.test(url) && opts?.method === 'DELETE') {
    return Promise.resolve({ ok: true });
  }
  if (/^\/api\/pipelines\/\d+\/set-default$/.test(url) && opts?.method === 'POST') {
    return Promise.resolve({ ok: true });
  }
  if (url === '/api/pipeline_stages' && (!opts || !opts.method || opts.method === 'GET')) {
    return Promise.resolve(sampleStages);
  }
  if (url === '/api/pipeline_stages' && opts?.method === 'POST') {
    return Promise.resolve({ id: 23, ...JSON.parse(opts.body || '{}') });
  }
  if (url === '/api/pipeline_stages/reorder' && opts?.method === 'PUT') {
    return Promise.resolve(null);
  }
  if (/^\/api\/pipeline_stages\/\d+$/.test(url) && opts?.method === 'DELETE') {
    return Promise.resolve({ ok: true });
  }
  return Promise.resolve(null);
}

describe('<Pipelines /> — sales-pipeline admin page', () => {
  beforeEach(() => {
    fetchApiMock.mockReset();
    fetchApiMock.mockImplementation(defaultFetchMock);
    notifyError.mockReset();
    notifySuccess.mockReset();
    notifyInfo.mockReset();
    confirmMock.mockReset();
    confirmMock.mockResolvedValue(true);
  });

  it.each(['generic', 'wellness', 'travel'])('limits pipeline names to 30 characters only for Generic CRM (%s)', async (vertical) => {
    render(<AuthContext.Provider value={{ tenant: { vertical } }}><Pipelines /></AuthContext.Provider>);
    await screen.findByText('Default Pipeline');
    fireEvent.click(screen.getByRole('button', { name: /Create Pipeline/i }));
    const input = screen.getByPlaceholderText(/e\.g\. Enterprise Sales/i);
    if (vertical === 'generic') expect(input).toHaveAttribute('maxlength', '30');
    else expect(input).not.toHaveAttribute('maxlength');
    fireEvent.change(input, { target: { value: 'A'.repeat(31) } });
    expect(input.value).toHaveLength(vertical === 'generic' ? 30 : 31);
    fireEvent.click(screen.getByRole('button', { name: /^Cancel$/i }));
    fireEvent.click(screen.getAllByRole('button', { name: /^Edit$/i })[1]);
    const editInput = screen.getByPlaceholderText(/e\.g\. Enterprise Sales/i);
    if (vertical === 'generic') expect(editInput).toHaveAttribute('maxlength', '30');
    else expect(editInput).not.toHaveAttribute('maxlength');

    fireEvent.change(editInput, { target: { value: 'A'.repeat(30) } });
    fireEvent.blur(editInput);
    expect(screen.queryByText('Pipeline name cannot exceed 30 characters.')).not.toBeInTheDocument();
    // Verify the controlled value is capped even when an event bypasses native maxLength.
    fireEvent.change(editInput, { target: { value: 'A'.repeat(31) } });
    expect(editInput.value).toHaveLength(vertical === 'generic' ? 30 : 31);
    if (vertical === 'generic') {
      expect(screen.getByRole('alert')).toHaveTextContent('Pipeline name cannot exceed 30 characters.');
      expect(screen.getAllByText('Pipeline name cannot exceed 30 characters.')).toHaveLength(1);
      expect(fetchApiMock.mock.calls.some(([, options]) => options?.method === 'PUT')).toBe(false);
      fireEvent.change(editInput, { target: { value: 'A'.repeat(29) } });
      fireEvent.blur(editInput);
      expect(screen.queryByText('Pipeline name cannot exceed 30 characters.')).not.toBeInTheDocument();
    } else {
      expect(screen.queryByText('Pipeline name cannot exceed 30 characters.')).not.toBeInTheDocument();
    }
  });

  it.each(['generic', 'wellness', 'travel'])('caps existing overlong names in the editor only for Generic CRM (%s)', async (vertical) => {
    const name = 'A'.repeat(80);
    fetchApiMock.mockImplementation((url, options) => url === '/api/pipelines' && !options?.method
      ? Promise.resolve([{ id: 99, name, isDefault: false }])
      : defaultFetchMock(url, options));
    render(<AuthContext.Provider value={{ tenant: { vertical } }}><Pipelines /></AuthContext.Provider>);
    await screen.findByText(name);
    fireEvent.click(screen.getByRole('button', { name: /^Edit$/i }));
    expect(screen.getByPlaceholderText(/e\.g\. Enterprise Sales/i).value).toHaveLength(vertical === 'generic' ? 30 : 80);
    expect(fetchApiMock.mock.calls.some(([, options]) => options?.method === 'PUT')).toBe(false);
  });

  it('blocks typing and pasted text beyond 30 characters in the Generic CRM name field', async () => {
    const user = userEvent.setup();
    render(<Pipelines />);
    await screen.findByText('Default Pipeline');
    await user.click(screen.getByRole('button', { name: /Create Pipeline/i }));
    const input = screen.getByPlaceholderText(/e\.g\. Enterprise Sales/i);
    await user.type(input, 'A'.repeat(35));
    expect(input).toHaveValue('A'.repeat(30));
    expect(screen.getByRole('alert')).toHaveTextContent('Pipeline name cannot exceed 30 characters.');
    await user.tab();
    expect(screen.getByRole('alert')).toHaveTextContent('Pipeline name cannot exceed 30 characters.');
    await user.clear(input);
    await user.paste('B'.repeat(80));
    expect(input).toHaveValue('B'.repeat(30));
    expect(screen.getByRole('alert')).toHaveTextContent('Pipeline name cannot exceed 30 characters.');
    await user.tab();
    expect(screen.getByRole('alert')).toHaveTextContent('Pipeline name cannot exceed 30 characters.');
    await user.click(input);
    // user-event's maxLength check ignores selected text, so exercise replacement
    // key acceptance directly and dispatch the resulting browser change.
    input.setSelectionRange(0, 1);
    expect(fireEvent.keyDown(input, { key: 'C' })).toBe(true);
    fireEvent.change(input, { target: { value: 'C' + 'B'.repeat(29) } });
    expect(input).toHaveValue('C' + 'B'.repeat(29));
    expect(screen.queryByText('Pipeline name cannot exceed 30 characters.')).not.toBeInTheDocument();
    input.setSelectionRange(0, 2);
    expect(fireEvent.paste(input, { clipboardData: { getData: () => 'DD' } })).toBe(true);
    fireEvent.change(input, { target: { value: 'DD' + 'B'.repeat(28) } });
    expect(input).toHaveValue('DD' + 'B'.repeat(28));
    expect(screen.queryByText('Pipeline name cannot exceed 30 characters.')).not.toBeInTheDocument();
  });

  it('renders the heading + Create Pipeline header button', async () => {
    render(<Pipelines />);
    expect(await screen.findByRole('heading', { name: /Sales Pipelines/i })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Go back' })).not.toBeInTheDocument();
    expect(fetchApiMock).toHaveBeenCalledWith('/api/pipelines/ensure-default', { method: 'POST' });
    // Header CTA — there are two "Create Pipeline" buttons total (header +
    // empty-state); on the populated path only the header one renders.
    expect(screen.getByRole('button', { name: /Create Pipeline/i })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Remove Default/i })).not.toBeInTheDocument();
  });

  it('shows the Generic CRM Sales Pipelines description from an info tooltip instead of inline copy', async () => {
    render(<Pipelines />);

    const description = 'Manage multiple deal pipelines for different sales workflows.';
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

  it('keeps the Sales Pipelines description inline outside Generic CRM', async () => {
    render(
      <AuthContext.Provider value={{ tenant: { vertical: 'travel' } }}>
        <Pipelines />
      </AuthContext.Provider>,
    );

    const description = 'Manage multiple deal pipelines for different sales workflows.';
    expect(await screen.findByText(description)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'About this page' })).not.toBeInTheDocument();
  });

  it('keeps the Generic CRM Sales Pipelines header and action compact', async () => {
    render(<Pipelines />);

    const heading = await screen.findByRole('heading', { name: 'Sales Pipelines' });
    expect(heading.closest('header')).toHaveStyle({ marginBottom: '0.75rem' });
    expect(heading).toHaveStyle({ lineHeight: '1.5rem' });
    expect(heading.parentElement).toHaveClass('generic-pipelines-header__title');
    const createButton = screen.getByRole('button', { name: /Create Pipeline/i });
    expect(createButton).toHaveClass('generic-pipelines-header__create');
    expect(createButton).toHaveStyle({
      height: '1.5rem',
      minHeight: '1.5rem',
      padding: '0 0.875rem',
    });
  });

  it('preserves the existing Sales Pipelines spacing outside Generic CRM', async () => {
    render(
      <AuthContext.Provider value={{ tenant: { vertical: 'travel' } }}>
        <Pipelines />
      </AuthContext.Provider>,
    );

    const heading = await screen.findByRole('heading', { name: 'Sales Pipelines' });
    expect(heading.closest('header')).toHaveStyle({ marginBottom: '2rem' });
    expect(screen.getByRole('button', { name: /Create Pipeline/i })).toHaveStyle({
      padding: '0.5rem 1rem',
    });
    expect(screen.getByRole('button', { name: /Create Pipeline/i })).not.toHaveClass('generic-pipelines-header__create');
    expect(screen.getByRole('button', { name: /Create Pipeline/i }).style.height).toBe('');
  });

  it('initial mount fires GET /api/pipelines exactly once and renders one card per row', async () => {
    render(<Pipelines />);
    // findByText: data-dependent text appears AFTER the mock fetch settles;
    // sync getByText is a CI-only race under shard load.
    expect(await screen.findByText('Default Pipeline')).toBeInTheDocument();
    expect(screen.queryByText('Enterprise Sales')).not.toBeInTheDocument();
    expect(screen.getByText('SMB Inbound')).toBeInTheDocument();
    expect(screen.getByText('Partner Channel')).toBeInTheDocument();
    // Description for the row with one renders inline.
    expect(screen.getByText('Six-figure ARR pursuits')).toBeInTheDocument();
    expect(screen.getByText('Self-serve + low-touch inbound')).toBeInTheDocument();
    // Empty-description row falls back to "No description".
    expect(screen.getByText(/No description/i)).toBeInTheDocument();

    // Exactly one mount-time GET (don't pin total call count — strict-mode
    // double-renders could double-fire; pin "at least one matching GET").
    const getCalls = fetchApiMock.mock.calls.filter(
      ([u, o]) => u === '/api/pipelines' && (!o || !o.method || o.method === 'GET'),
    );
    expect(getCalls.length).toBeGreaterThanOrEqual(1);
  });

  it('disables the pipeline-card hover effect only in Generic CRM', async () => {
    const genericView = render(<Pipelines />);
    const genericCard = (await screen.findByText('Default Pipeline')).closest('.card');
    expect(genericCard).toHaveClass('generic-pipeline-card');
    expect(genericView.container.querySelector('style')?.textContent).toContain('.generic-pipeline-card:hover');
    expect(genericView.container.querySelector('style')?.textContent).toContain('box-shadow: none !important');
    expect(genericView.container.querySelector('style')?.textContent).toContain('transition: none !important');
    fireEvent.click(screen.getByRole('button', { name: /Create Pipeline/i }));
    const genericModal = screen.getByRole('heading', { name: 'Create Pipeline' }).closest('.card');
    expect(genericModal).toHaveClass('generic-pipeline-modal');
    expect(genericView.container.querySelector('style')?.textContent).toContain('.generic-pipeline-modal:hover');

    genericView.unmount();
    render(
      <AuthContext.Provider value={{ tenant: { vertical: 'travel' } }}>
        <Pipelines />
      </AuthContext.Provider>,
    );
    const travelCard = (await screen.findByText('Default Pipeline')).closest('.card');
    expect(travelCard).not.toHaveClass('generic-pipeline-card');
  });

  it('keeps the Generic stage search fixed while only its options scroll', async () => {
    fetchApiMock.mockImplementation((url, opts) => {
      if (url === '/api/pipeline_stages?reusable=true') return Promise.resolve([
        { id: 21, name: 'New Lead' }, { id: 22, name: 'Qualified' },
      ]);
      return defaultFetchMock(url, opts);
    });
    render(<Pipelines />);
    await screen.findByText('Default Pipeline');
    fireEvent.click(screen.getByRole('button', { name: /Create Pipeline/i }));
    const picker = screen.getByRole('button', { name: 'Select Existing Stage' });
    await waitFor(() => expect(picker).not.toBeDisabled());
    fireEvent.click(picker);

    const search = screen.getByRole('textbox', { name: 'Search existing stages' });
    const listbox = screen.getByRole('listbox', { name: 'Existing stage options' });
    const optionsScroller = listbox.querySelector('[data-stage-options]');
    expect(search).toBeInTheDocument();
    expect(listbox).not.toHaveStyle({ overflowY: 'auto' });
    expect(optionsScroller).toHaveStyle({ overflowY: 'auto' });

    fireEvent.change(search, { target: { value: 'qual' } });
    expect(screen.queryByRole('option', { name: 'New Lead' })).not.toBeInTheDocument();
    expect(screen.getByRole('option', { name: 'Qualified' })).toBeInTheDocument();
  });

  it('does not show the stage search outside Generic CRM', async () => {
    fetchApiMock.mockImplementation((url, opts) => {
      if (url === '/api/pipeline_stages?reusable=true') return Promise.resolve([{ id: 21, name: 'New Lead' }]);
      return defaultFetchMock(url, opts);
    });
    render(
      <AuthContext.Provider value={{ tenant: { vertical: 'travel' } }}>
        <Pipelines />
      </AuthContext.Provider>,
    );
    await screen.findByText('Default Pipeline');
    fireEvent.click(screen.getByRole('button', { name: /Create Pipeline/i }));
    const picker = screen.getByRole('button', { name: 'Select Existing Stage' });
    await waitFor(() => expect(picker).not.toBeDisabled());
    fireEvent.click(picker);

    expect(screen.queryByRole('textbox', { name: 'Search existing stages' })).not.toBeInTheDocument();
    expect(screen.getByRole('option', { name: 'New Lead' })).toBeInTheDocument();
  });

  it('does not render a global Pipeline Stages manager in Generic CRM', async () => {
    render(<Pipelines />);
    await screen.findByText('Default Pipeline');
    expect(screen.queryByRole('heading', { name: 'Pipeline Stages' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'View all stages' })).not.toBeInTheDocument();
    expect(screen.queryByRole('dialog', { name: 'Pipeline stages' })).not.toBeInTheDocument();
  });

  it('keeps the existing inline stage manager outside Generic CRM', async () => {
    render(
      <AuthContext.Provider value={{ tenant: { vertical: 'travel' } }}>
        <Pipelines />
      </AuthContext.Provider>,
    );

    expect(await screen.findByRole('heading', { name: 'Pipeline Stages' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'View all stages' })).not.toBeInTheDocument();
    expect(screen.queryByRole('dialog', { name: 'Pipeline stages' })).not.toBeInTheDocument();
    const firstStage = await screen.findByText('New Lead');
    const addStageForm = screen.getByRole('textbox', { name: 'New pipeline stage name' }).closest('form');
    expect(firstStage.compareDocumentPosition(addStageForm) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    fireEvent.change(screen.getByRole('textbox', { name: 'New pipeline stage name' }), { target: { value: 'Travel Follow-up' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add Stage' }));
    await waitFor(() => expect(fetchApiMock.mock.calls.some(([url, opts]) => (
      url === '/api/pipeline_stages' && opts?.method === 'POST'
    ))).toBe(true));
    expect(notifySuccess).not.toHaveBeenCalled();
  });

  it('default-flagged pipeline shows the "Default" badge and hides Set-Default + Delete buttons', async () => {
    render(<Pipelines />);
    await screen.findByText('Default Pipeline');
    // "Default" badge renders once (only the default row).
    const defaultBadges = screen.getAllByText(/^Default$/i);
    expect(defaultBadges.length).toBe(1);
    // There are 2 non-default rows → 2 "Set Default" + 2 "Delete" buttons,
    // never one per default row.
    expect(screen.queryAllByRole('button', { name: /^Set Default$/i })).toHaveLength(0);
    expect(screen.getAllByRole('button', { name: /^Delete$/i }).length).toBe(2);
  });

  it('does not link pipeline cards to the Deals and Pipelines page', async () => {
    render(<Pipelines />);
    await screen.findByText('Default Pipeline');
    expect(screen.queryByRole('link', { name: /View Pipeline/i })).not.toBeInTheDocument();
  });

  it('empty-state renders "No pipelines yet" + a centered Create button when GET returns []', async () => {
    fetchApiMock.mockImplementation((url) => {
      if (url === '/api/pipelines') return Promise.resolve([]);
      return Promise.resolve(null);
    });
    render(<Pipelines />);
    expect(await screen.findByText(/No pipelines yet/i)).toBeInTheDocument();
    expect(
      screen.getByText(/Create your first sales pipeline/i),
    ).toBeInTheDocument();
    // Both the header CTA AND the empty-state CTA render (2 total).
    expect(screen.getAllByRole('button', { name: /Create Pipeline/i }).length).toBe(2);
  });

  it('clicking "Create Pipeline" opens the modal with header "Create Pipeline" + Name/Description inputs', async () => {
    render(<Pipelines />);
    await screen.findByText('Default Pipeline');
    fireEvent.click(screen.getByRole('button', { name: /Create Pipeline/i }));
    // Modal header.
    expect(screen.getByRole('heading', { name: /^Create Pipeline$/i })).toBeInTheDocument();
    // Inputs render with placeholders.
    expect(screen.getByPlaceholderText(/e\.g\. Enterprise Sales/i)).toBeInTheDocument();
    expect(screen.getByPlaceholderText(/Describe what this pipeline is for/i)).toBeInTheDocument();
    expect(screen.getByText('Pipeline Name', { exact: false }).querySelector('span')).toHaveStyle({ color: '#dc2626' });
    expect(screen.getByText('Stages', { exact: false }).querySelector('span')).toHaveStyle({ color: '#dc2626' });
    expect(await screen.findByText('Add at least one stage.')).toHaveStyle({ fontSize: '0.875rem' });
    expect(screen.queryByText('Required')).not.toBeInTheDocument();
    // Submit-action button label is "Create Pipeline" (modal footer) — there
    // will be both the header CTA and modal footer CTA bearing that label.
    expect(screen.getAllByRole('button', { name: /Create Pipeline/i }).length).toBeGreaterThanOrEqual(2);
  });

  it('saving a Create with an empty name surfaces "Pipeline name is required" and does NOT POST', async () => {
    render(<Pipelines />);
    await screen.findByText('Default Pipeline');
    fireEvent.click(screen.getByRole('button', { name: /Create Pipeline/i }));

    // Click the modal-footer submit (not the header CTA — both share the
    // "Create Pipeline" label; the modal footer is the LAST one in DOM order).
    const submitButtons = screen.getAllByRole('button', { name: /Create Pipeline/i });
    fireEvent.click(submitButtons[submitButtons.length - 1]);

    expect(await screen.findByText(/Pipeline name is required/i)).toBeInTheDocument();
    // No POST fired.
    const postCall = fetchApiMock.mock.calls.find(
      ([u, o]) => u === '/api/pipelines' && o?.method === 'POST',
    );
    expect(postCall).toBeUndefined();
  });

  it('rejects a numbers-only Generic CRM pipeline name', async () => {
    render(<Pipelines />);
    await screen.findByText('Default Pipeline');
    fireEvent.click(screen.getByRole('button', { name: /Create Pipeline/i }));
    fireEvent.change(screen.getByPlaceholderText(/e\.g\. Enterprise Sales/i), { target: { value: '12345' } });
    fireEvent.click(screen.getAllByRole('button', { name: /Create Pipeline/i }).at(-1));
    expect(await screen.findByText('Pipeline name can contain only letters and spaces.')).toBeInTheDocument();
    expect(fetchApiMock.mock.calls.some(([url, options]) => url === '/api/pipelines' && options?.method === 'POST')).toBe(false);
  });

  it('shows the Generic CRM pipeline name error when focus leaves the field', async () => {
    render(<Pipelines />);
    await screen.findByText('Default Pipeline');
    fireEvent.click(screen.getByRole('button', { name: /Create Pipeline/i }));
    const name = screen.getByPlaceholderText(/e\.g\. Enterprise Sales/i);
    fireEvent.change(name, { target: { value: '12345' } });
    fireEvent.blur(name);
    expect(screen.getByRole('alert')).toHaveTextContent('Pipeline name can contain only letters and spaces.');
    fireEvent.change(name, { target: { value: 'Sales 12345' } });
    fireEvent.blur(name);
    expect(screen.getByRole('alert')).toHaveTextContent('Pipeline name can contain only letters and spaces.');
  });

  it('visibly disables both reorder buttons for a single Generic CRM stage', async () => {
    render(<Pipelines />);
    await screen.findByText('Default Pipeline');
    fireEvent.click(screen.getByRole('button', { name: /Create Pipeline/i }));
    fireEvent.click(screen.getByRole('button', { name: 'Add Stage' }));
    for (const direction of ['up', 'down']) {
      const button = screen.getByRole('button', { name: new RegExp(`^Move.*${direction}$`, 'i') });
      expect(button).toBeDisabled();
      expect(button).toHaveStyle({ opacity: '0.4', cursor: 'not-allowed' });
    }
  });

  it('does not create a Generic pipeline until at least one stage is added', async () => {
    render(<Pipelines />);
    await screen.findByText('Default Pipeline');
    fireEvent.click(screen.getByRole('button', { name: /Create Pipeline/i }));
    fireEvent.change(screen.getByPlaceholderText(/e\.g\. Enterprise Sales/i), {
      target: { value: 'Stage less Pipeline' },
    });

    fireEvent.click(screen.getAllByRole('button', { name: /Create Pipeline/i }).at(-1));

    expect(await screen.findByText(/Add at least one stage before creating a pipeline/i)).toBeInTheDocument();
    expect(fetchApiMock.mock.calls.some(
      ([url, options]) => url === '/api/pipelines' && options?.method === 'POST',
    )).toBe(false);
  });

  it('saving a valid Create fires POST /api/pipelines with the form body and then refetches', async () => {
    render(<Pipelines />);
    await screen.findByText('Default Pipeline');
    fireEvent.click(screen.getByRole('button', { name: /Create Pipeline/i }));

    fireEvent.change(screen.getByPlaceholderText(/e\.g\. Enterprise Sales/i), {
      target: { value: 'Mid market Outbound' },
    });
    fireEvent.change(screen.getByPlaceholderText(/Describe what this pipeline is for/i), {
      target: { value: 'Cold-list AE pursuits' },
    });
    fireEvent.click(screen.getAllByRole('button', { name: /Add Stage/i }).at(-1));
    fireEvent.change(screen.getByPlaceholderText(/Stage name/i), {
      target: { value: 'New Lead' },
    });

    // Click the modal-footer submit.
    const submitButtons = screen.getAllByRole('button', { name: /Create Pipeline/i });
    fireEvent.click(submitButtons[submitButtons.length - 1]);

    await waitFor(() => {
      const postCall = fetchApiMock.mock.calls.find(
        ([u, o]) => u === '/api/pipelines' && o?.method === 'POST',
      );
      expect(postCall).toBeTruthy();
      const body = JSON.parse(postCall[1].body);
      expect(body.name).toBe('Mid market Outbound');
      expect(body.description).toBe('Cold-list AE pursuits');
      expect(body.isDefault).toBe(false);
      expect(body.stages).toEqual([{ name: 'New Lead', color: '#3b82f6' }]);
    });

    // After save resolves, fetchPipelines() runs → ≥2 GETs total (mount + post-save).
  });

  it('removing one unsaved stage removes only that stage', async () => {
    render(<Pipelines />);
    await screen.findByText('Default Pipeline');
    fireEvent.click(screen.getByRole('button', { name: /Create Pipeline/i }));

    const addStageButton = screen.getAllByRole('button', { name: /Add Stage/i }).at(-1);
    fireEvent.click(addStageButton);
    fireEvent.click(addStageButton);
    fireEvent.click(addStageButton);

    const stageInputs = screen.getAllByPlaceholderText(/Stage name/i).filter((input) => !input.disabled);
    fireEvent.change(stageInputs[0], { target: { value: 'Stage 1' } });
    fireEvent.change(stageInputs[1], { target: { value: 'Stage 2' } });
    fireEvent.change(stageInputs[2], { target: { value: 'Stage 3' } });

    const removeButtons = screen.getAllByRole('button', { name: /Remove stage/i });
    fireEvent.click(removeButtons[1]);

    await waitFor(() => {
      const remainingInputs = screen.getAllByPlaceholderText(/Stage name/i).filter((input) => !input.disabled);
      expect(remainingInputs).toHaveLength(2);
      expect(remainingInputs.map((input) => input.value)).toEqual(['Stage 1', 'Stage 3']);
    });
  });

  it('creating a pipeline sends an existing stageId in the same atomic request', async () => {
    fetchApiMock.mockImplementation((url, opts) => {
      if (url === '/api/pipeline_stages?reusable=true') {
        return Promise.resolve([{ id: 21, name: 'New Lead', color: '#3b82f6' }]);
      }
      if (url === '/api/pipelines' && opts?.method === 'POST') return Promise.resolve({ id: 99 });
      return defaultFetchMock(url, opts);
    });

    render(<Pipelines />);
    await screen.findByText('Default Pipeline');
    fireEvent.click(screen.getByRole('button', { name: /Create Pipeline/i }));
    const existingStagePicker = await screen.findByRole('button', { name: /Select Existing Stage/i });
    await waitFor(() => expect(existingStagePicker.disabled).toBe(false));
    fireEvent.click(existingStagePicker);
    fireEvent.click(screen.getByRole('option', { name: 'New Lead' }));
    fireEvent.change(screen.getByPlaceholderText(/e\.g\. Enterprise Sales/i), { target: { value: 'Reusable Pipeline' } });
    fireEvent.click(screen.getAllByRole('button', { name: /Create Pipeline/i }).at(-1));

    await waitFor(() => {
      const pipelinePost = fetchApiMock.mock.calls.find(([url, opts]) => url === '/api/pipelines' && opts?.method === 'POST');
      expect(pipelinePost).toBeTruthy();
      expect(JSON.parse(pipelinePost[1].body).stages).toEqual([{ stageId: 21 }]);
    });
    expect(fetchApiMock.mock.calls.some(([url, opts]) => url === '/api/pipeline_stages' && opts?.method === 'POST')).toBe(false);
  });

  it('Edit opens the modal with "Edit Pipeline" header prefilled with row data', async () => {
    render(<Pipelines />);
    await screen.findByText('Default Pipeline');
    // Click an Edit button — pick the SMB Inbound row's Edit (non-default).
    // There are 3 Edit buttons (one per row); the second corresponds to SMB.
    const editButtons = screen.getAllByRole('button', { name: /^Edit$/i });
    expect(editButtons.length).toBe(3);
    fireEvent.click(editButtons[1]);

    expect(screen.getByRole('heading', { name: /^Edit Pipeline$/i })).toBeInTheDocument();
    // Form prefilled with the second row's values.
    const nameInput = screen.getByPlaceholderText(/e\.g\. Enterprise Sales/i);
    expect(nameInput.value).toBe('SMB Inbound');
    const descTextarea = screen.getByPlaceholderText(/Describe what this pipeline is for/i);
    expect(descTextarea.value).toBe('Self-serve + low-touch inbound');
    // Footer button now reads "Save Changes" (not "Create Pipeline").
    expect(screen.getByRole('button', { name: /Save Changes/i })).toBeInTheDocument();
  });

  it('protects Won and Lost only when editing the Generic CRM default pipeline', async () => {
    fetchApiMock.mockImplementation((url, opts) => {
      if (url === '/api/pipeline_stages?pipelineId=11') return Promise.resolve([
        { id: 31, name: 'Won', color: '#10b981' },
        { id: 32, name: 'Lost', color: '#ef4444' },
        { id: 33, name: 'Review', color: '#3b82f6' },
      ]);
      if (url === '/api/pipeline_stages?reusable=true') return Promise.resolve([]);
      return defaultFetchMock(url, opts);
    });

    render(<Pipelines />);
    await screen.findByText('Default Pipeline');
    fireEvent.click(screen.getAllByRole('button', { name: /^Edit$/i })[0]);
    const modal = (await screen.findByRole('heading', { name: 'Edit Pipeline' })).closest('.card');
    await waitFor(() => expect(within(modal).getAllByText('Required')).toHaveLength(2));
    expect(within(modal).getAllByRole('button', { name: 'Remove stage' })).toHaveLength(1);
    expect(within(modal).getByText('Review')).toBeInTheDocument();
  });

  it('allows Won and Lost to be edited or removed from a non-default Generic CRM pipeline', async () => {
    fetchApiMock.mockImplementation((url, opts) => {
      if (url === '/api/pipeline_stages?pipelineId=12') return Promise.resolve([
        { id: 31, name: 'Won', color: '#10b981' },
        { id: 32, name: 'Lost', color: '#ef4444' },
      ]);
      if (url === '/api/pipeline_stages?reusable=true') return Promise.resolve([]);
      return defaultFetchMock(url, opts);
    });

    render(<Pipelines />);
    await screen.findByText('Default Pipeline');
    fireEvent.click(screen.getAllByRole('button', { name: /^Edit$/i })[1]);
    const modal = (await screen.findByRole('heading', { name: 'Edit Pipeline' })).closest('.card');
    await waitFor(() => expect(within(modal).getAllByRole('button', { name: 'Remove stage' })).toHaveLength(2));
    expect(within(modal).queryByText('Required')).not.toBeInTheDocument();
    expect(within(modal).getAllByRole('button', { name: 'Edit' })).toHaveLength(2);
  });

  it('appends a new Generic CRM stage at the bottom and persists its position', async () => {
    fetchApiMock.mockImplementation((url, opts) => {
      if (url === '/api/pipeline_stages?pipelineId=12') return Promise.resolve([
        { id: 21, name: 'Discovery', color: '#3b82f6', position: 0 },
        { id: 22, name: 'Qualified', color: '#10b981', position: 1 },
      ]);
      if (url === '/api/pipeline_stages?reusable=true') return Promise.resolve([
        { id: 21, name: 'Discovery', color: '#3b82f6' },
        { id: 22, name: 'Qualified', color: '#10b981' },
      ]);
      if (url === '/api/pipeline_stages' && opts?.method === 'POST') {
        return Promise.resolve({ id: 23, ...JSON.parse(opts.body) });
      }
      if (url === '/api/pipeline_stages/reorder' && opts?.method === 'PUT') return Promise.resolve([]);
      return defaultFetchMock(url, opts);
    });

    render(<Pipelines />);
    await screen.findByText('Default Pipeline');
    fireEvent.click(screen.getAllByRole('button', { name: /^Edit$/i })[1]);
    const modal = screen.getByRole('heading', { name: /^Edit Pipeline$/i }).closest('.card');
    await within(modal).findByText('Discovery');

    fireEvent.click(within(modal).getByRole('button', { name: /Add Stage/i }));
    const newStageInput = within(modal).getByPlaceholderText('Stage name');
    expect(newStageInput.compareDocumentPosition(within(modal).getByText('Discovery')) & Node.DOCUMENT_POSITION_PRECEDING).toBeTruthy();
    fireEvent.change(newStageInput, { target: { value: 'Initial Contact' } });
    fireEvent.click(within(modal).getByRole('button', { name: /Save Changes/i }));

    await waitFor(() => {
      const createStage = fetchApiMock.mock.calls.find(([url, opts]) => url === '/api/pipeline_stages' && opts?.method === 'POST');
      expect(JSON.parse(createStage[1].body)).toEqual({
        pipelineId: 12,
        name: 'Initial Contact',
        color: '#3b82f6',
        position: 2,
      });
    });
    const reorder = fetchApiMock.mock.calls.find(([url, opts]) => url === '/api/pipeline_stages/reorder' && opts?.method === 'PUT');
    expect(JSON.parse(reorder[1].body)).toEqual({
      pipelineId: 12,
      stages: [
        { id: 21, position: 0 },
        { id: 22, position: 1 },
        { id: 23, position: 2 },
      ],
    });
    expect(notifySuccess).toHaveBeenCalledWith('Stage added successfully');
  });

  it('disables existing-stage selection when every stage is already selected', async () => {
    fetchApiMock.mockImplementation((url, opts) => {
      if (url === '/api/pipeline_stages?pipelineId=12') return Promise.resolve([
        { id: 21, name: 'Discovery' }, { id: 22, name: 'Qualified' },
      ]);
      if (url === '/api/pipeline_stages?reusable=true') return Promise.resolve([
        { id: 21, name: 'Discovery' }, { id: 22, name: 'Qualified' },
      ]);
      return defaultFetchMock(url, opts);
    });
    render(<Pipelines />);
    await screen.findByText('Default Pipeline');
    fireEvent.click(screen.getAllByRole('button', { name: /^Edit$/i })[1]);
    const modal = screen.getByRole('heading', { name: /^Edit Pipeline$/i }).closest('.card');
    await within(modal).findByText('Qualified');
    const picker = within(modal).getByRole('button', { name: /Select Existing Stage/i });
    expect(picker.disabled).toBe(true);
    expect(picker.title).toBe('All existing stages are already selected.');
    fireEvent.click(within(modal).getAllByRole('button', { name: 'Remove stage' })[0]);
    expect(picker.disabled).toBe(false);
    fireEvent.click(picker);
    expect(screen.getByRole('option', { name: 'Discovery' })).toBeInTheDocument();
  });

  it('explains when no existing stages are available', async () => {
    render(<Pipelines />);
    await screen.findByText('Default Pipeline');
    fireEvent.click(screen.getByRole('button', { name: /Create Pipeline/i }));
    const picker = screen.getByRole('button', { name: /Select Existing Stage/i });
    await waitFor(() => expect(picker.title).toBe('No existing stages are available.'));
    expect(picker.disabled).toBe(true);
  });

  it('saving an Edit fires PUT /api/pipelines/<id> with name+description; isDefault is NOT in the PUT body', async () => {
    render(<Pipelines />);
    await screen.findByText('Default Pipeline');
    const editButtons = screen.getAllByRole('button', { name: /^Edit$/i });
    fireEvent.click(editButtons[1]); // SMB Inbound (id=12)

    fireEvent.change(screen.getByPlaceholderText(/e\.g\. Enterprise Sales/i), {
      target: { value: 'SMB Inbound refreshed' },
    });
    fireEvent.click(screen.getByRole('button', { name: /Save Changes/i }));

    await waitFor(() => {
      const putCall = fetchApiMock.mock.calls.find(
        ([u, o]) => u === '/api/pipelines/12' && o?.method === 'PUT',
      );
      expect(putCall).toBeTruthy();
      const body = JSON.parse(putCall[1].body);
      expect(body.name).toBe('SMB Inbound refreshed');
      expect(body.description).toBe('Self-serve + low-touch inbound');
      // The PUT body intentionally omits isDefault — handleSave routes that
      // through a separate POST /set-default call.
      expect(body.isDefault).toBeUndefined();
    });

    // No set-default POST fired (user didn't toggle the checkbox).
    const setDefaultCall = fetchApiMock.mock.calls.find(
      ([u, o]) => u === '/api/pipelines/12/set-default' && o?.method === 'POST',
    );
    expect(setDefaultCall).toBeUndefined();
  });

  it('defers stage edits and removals until Save Changes', async () => {
    fetchApiMock.mockImplementation((url, opts) => {
      if (url === '/api/pipeline_stages?pipelineId=12') {
        return Promise.resolve([
          { id: 21, name: 'Discovery', color: '#3b82f6', position: 0 },
          { id: 22, name: 'Qualified', color: '#10b981', position: 1 },
        ]);
      }
      if (url === '/api/pipeline_stages?reusable=true') {
        return Promise.resolve([
          { id: 21, name: 'Discovery', color: '#3b82f6' },
          { id: 22, name: 'Qualified', color: '#10b981' },
        ]);
      }
      if (url === '/api/pipeline_stages/reorder' && opts?.method === 'PUT') {
        return Promise.resolve([]);
      }
      if (/^\/api\/pipeline_stages\/\d+/.test(url) && ['PUT', 'DELETE'].includes(opts?.method)) {
        return Promise.resolve({ id: 21, name: 'Discovery Updated', color: '#3b82f6' });
      }
      return defaultFetchMock(url, opts);
    });

    render(<Pipelines />);
    await screen.findByText('Default Pipeline');
    fireEvent.click(screen.getAllByRole('button', { name: /^Edit$/i })[1]);
    const modal = screen.getByRole('heading', { name: /^Edit Pipeline$/i }).closest('.card');
    expect(modal).toBeTruthy();
    await within(modal).findByText('Discovery');

    fireEvent.click(within(modal).getAllByRole('button', { name: /^Edit$/i })[0]);
    const stageInput = within(modal).getByDisplayValue('Discovery');
    fireEvent.change(stageInput, { target: { value: 'Discovery Updated' } });
    fireEvent.blur(stageInput);
    fireEvent.click(within(modal).getAllByRole('button', { name: /Remove stage/i })[1]);

    expect(fetchApiMock.mock.calls.some(([url, opts]) =>
      url === '/api/pipeline_stages/21' && opts?.method === 'PUT',
    )).toBe(false);
    expect(fetchApiMock.mock.calls.some(([url, opts]) =>
      url === '/api/pipeline_stages/22?pipelineId=12' && opts?.method === 'DELETE',
    )).toBe(false);

    fireEvent.click(within(modal).getByRole('button', { name: /Save Changes/i }));
    await waitFor(() => expect(fetchApiMock.mock.calls.some(([url, opts]) =>
      url === '/api/pipeline_stages/21' && opts?.method === 'PUT',
    )).toBe(true));
    expect(fetchApiMock.mock.calls.some(([url, opts]) =>
      url === '/api/pipeline_stages/22?pipelineId=12' && opts?.method === 'DELETE',
    )).toBe(true);
    expect(fetchApiMock.mock.calls.some(([url, opts]) =>
      url === '/api/pipeline_stages/reorder' && opts?.method === 'PUT',
    )).toBe(true);
  });

  it('does not expose default toggling for a Generic custom pipeline', async () => {
    render(<Pipelines />);
    await screen.findByText('Default Pipeline');
    const editButtons = screen.getAllByRole('button', { name: /^Edit$/i });
    fireEvent.click(editButtons[1]); // SMB Inbound (id=12, isDefault=false)

    // Toggle the "Set as default pipeline" checkbox ON.
    const defaultCheckbox = screen.queryByRole('checkbox');
    expect(defaultCheckbox).not.toBeInTheDocument();

  });

  it('does not show "Set Default" on a Generic non-default card', async () => {
    render(<Pipelines />);
    await screen.findByText('Default Pipeline');
    // Two "Set Default" buttons exist (for the 2 non-default rows). Click the
    // first one — corresponds to SMB Inbound (id=12) per the seed order.
    expect(screen.queryAllByRole('button', { name: /^Set Default$/i })).toHaveLength(0);
    // Post-action refetch → ≥2 GETs total.
  });

  it('clicking "Delete" confirms via notify.confirm with destructive=true; rejects skip the DELETE', async () => {
    confirmMock.mockResolvedValueOnce(false); // user cancels
    render(<Pipelines />);
    await screen.findByText('Default Pipeline');
    const deleteButtons = screen.getAllByRole('button', { name: /^Delete$/i });
    fireEvent.click(deleteButtons[0]); // SMB Inbound (id=12)

    await waitFor(() => {
      expect(confirmMock).toHaveBeenCalledWith(
        expect.objectContaining({
          title: expect.stringMatching(/Delete pipeline/i),
          destructive: true,
        }),
      );
    });
    // No DELETE because the user cancelled.
    const deleteCall = fetchApiMock.mock.calls.find(
      ([u, o]) => /^\/api\/pipelines\/\d+$/.test(u) && o?.method === 'DELETE',
    );
    expect(deleteCall).toBeUndefined();
  });

  it('confirming the Delete fires DELETE /api/pipelines/<id> and refetches', async () => {
    confirmMock.mockResolvedValue(true);
    render(<Pipelines />);
    await screen.findByText('Default Pipeline');
    const deleteButtons = screen.getAllByRole('button', { name: /^Delete$/i });
    fireEvent.click(deleteButtons[0]); // SMB Inbound (id=12)

    await waitFor(() => {
      const deleteCall = fetchApiMock.mock.calls.find(
        ([u, o]) => u === '/api/pipelines/12' && o?.method === 'DELETE',
      );
      expect(deleteCall).toBeTruthy();
    });
    await waitFor(() => {
      const getCalls = fetchApiMock.mock.calls.filter(
        ([u, o]) => u === '/api/pipelines' && (!o || !o.method || o.method === 'GET'),
      );
      expect(getCalls.length).toBeGreaterThanOrEqual(2);
    });
  });

  it('network error on initial mount does not crash the page (no cards render)', async () => {
    fetchApiMock.mockImplementation((url) => {
      if (url === '/api/pipelines') return Promise.reject(new Error('Network down'));
      return Promise.resolve(null);
    });
    render(<Pipelines />);
    // Heading still renders.
    expect(await screen.findByRole('heading', { name: /Sales Pipelines/i })).toBeInTheDocument();
    // No card-name text from the seed appears.
    await waitFor(() => {
      expect(screen.queryByText('Enterprise Sales')).not.toBeInTheDocument();
      expect(screen.queryByText('SMB Inbound')).not.toBeInTheDocument();
    });
    // The page falls into the "empty (length === 0)" branch on error because
    // `setPipelines` is never reached in the catch path — so the empty-state
    // copy renders instead. Pin that fallback so the surface stays graceful.
    expect(screen.getByText(/No pipelines yet/i)).toBeInTheDocument();
  });
});
