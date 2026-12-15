import React from 'react';
import { describe, expect, it, beforeEach, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { formatDateTime } from '../utils/date';

const fetchApiMock = vi.fn();
vi.mock('../utils/api', () => ({ fetchApi: (...args) => fetchApiMock(...args) }));

import DealDetails from '../pages/DealDetails';

const deal = {
  id: 42,
  title: 'Acme Expansion',
  amount: 5600,
  currency: 'USD',
  probability: 40,
  dealKind: 'one-time',
  stage: 'proposal',
  expectedClose: '2026-11-15T00:00:00.000Z',
  createdAt: '2026-08-15T00:00:00.000Z',
  contact: { id: 7, name: 'Alice Example', company: 'Acme Corp', source: 'Web Form' },
  owner: { name: 'Ravi Owner' },
  activities: [{ id: 1, type: 'Note', description: 'Follow up after the proposal.', createdAt: '2026-09-01T00:00:00.000Z' }],
  quotes: [],
};

const manyNotes = Array.from({ length: 12 }, (_, index) => ({
  id: index + 1,
  type: 'Note',
  description: `Note ${index + 1}`,
  createdAt: '2026-09-01T00:00:00.000Z',
}));

function renderPage(path = '/deals/42') {
  return render(<MemoryRouter initialEntries={[path]}><Routes><Route path="/deals/:dealId" element={<DealDetails />} /></Routes></MemoryRouter>);
}

describe('<DealDetails />', () => {
  beforeEach(() => {
    fetchApiMock.mockReset();
    fetchApiMock.mockImplementation((url) => {
      if (url === '/api/deals/42') return Promise.resolve(deal);
      if (url === '/api/pipeline_stages') return Promise.resolve([{ id: 1, name: 'Lead' }, { id: 2, name: 'Proposal' }, { id: 3, name: 'Won' }]);
      if (url.startsWith('/api/pipelines')) return Promise.resolve([{ id: 7, name: 'Enterprise', isDefault: true }]);
      return Promise.resolve([]);
    });
  });

  it('loads the selected deal and renders dynamic summary data', async () => {
    renderPage();
    expect(await screen.findByRole('heading', { name: 'Acme Expansion' })).toBeInTheDocument();
    expect(screen.getAllByText('Acme Corp').length).toBeGreaterThan(0);
    expect(screen.getAllByText('Ravi Owner').length).toBeGreaterThan(0);
    expect(screen.getAllByText('Follow up after the proposal.').length).toBeGreaterThan(0);
    expect(fetchApiMock).toHaveBeenCalledWith('/api/deals/42');
  });

  it('shows the deal creation timestamp in Deal details', async () => {
    renderPage();
    expect(await screen.findByText('Created date')).toBeInTheDocument();
    expect(screen.getByText(formatDateTime(deal.createdAt))).toBeInTheDocument();
  });

  it('edits Generic CRM deal type using the deal kind options', async () => {
    fetchApiMock.mockImplementation((url, options) => {
      if (url === '/api/deals/42') {
        const update = options?.method === 'PUT' ? JSON.parse(options.body) : {};
        return Promise.resolve({ ...deal, ...update });
      }
      if (url === '/api/pipeline_stages') return Promise.resolve([{ id: 1, name: 'Lead' }]);
      if (url.startsWith('/api/pipelines')) return Promise.resolve([]);
      return Promise.resolve([]);
    });

    renderPage();
    expect(await screen.findByText('One-Time Deal')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Edit Deal type' }));

    const editor = await screen.findByRole('dialog', { name: 'Edit Deal type' });
    const select = within(editor).getByRole('combobox');
    expect(within(select).getByRole('option', { name: 'One-Time Deal' })).toBeInTheDocument();
    expect(within(select).getByRole('option', { name: 'Recurring Deal' })).toBeInTheDocument();
    expect(within(select).queryByRole('option', { name: 'New Business' })).toBeNull();

    fireEvent.change(select, { target: { value: 'recurring' } });
    fireEvent.click(within(editor).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(fetchApiMock).toHaveBeenCalledWith('/api/deals/42', {
      method: 'PUT', body: JSON.stringify({ dealKind: 'recurring' }),
    }));
  });

  it('shows Generic CRM deal amounts with the same ISO currency code used by the editor', async () => {
    fetchApiMock.mockImplementation((url) => url === '/api/deals/42'
      ? Promise.resolve({ ...deal, amount: 8300, currency: 'INR', displayAmount: 100, displayCurrency: 'USD' })
      : Promise.resolve([]));
    renderPage();
    expect(await screen.findByText('Amount: USD 100')).toBeInTheDocument();
    expect(screen.getByText('USD 100')).toBeInTheDocument();
    expect(screen.queryByRole('combobox', { name: 'Deal currency' })).not.toBeInTheDocument();
  });

  it('shows INR beside the saved Generic CRM deal amount instead of the rupee symbol', async () => {
    fetchApiMock.mockImplementation((url) => url === '/api/deals/42'
      ? Promise.resolve({ ...deal, amount: 1200, currency: 'INR' })
      : Promise.resolve([]));

    renderPage();

    expect(await screen.findByText('Amount: INR 1,200')).toBeInTheDocument();
    expect(screen.getByText('INR 1,200')).toBeInTheDocument();
    expect(screen.queryByText('₹1,200')).not.toBeInTheDocument();
  });

  it('converts the generic deal amount locally without saving the deal', async () => {
    fetchApiMock.mockImplementation((url) => {
      if (url === '/api/deals/42') return Promise.resolve({ ...deal, amount: 8300, currency: 'INR', displayAmount: 100, displayCurrency: 'USD' });
      if (url === '/api/currencies') return Promise.resolve([{ code: 'USD', exchangeRate: 1 }, { code: 'CAD', exchangeRate: 1.36 }]);
      return Promise.resolve([]);
    });
    renderPage();
    await screen.findByRole('heading', { name: deal.title });
    await act(async () => {});
    fireEvent.click(screen.getByRole('button', { name: 'Convert deal amount currency' }));
    const converter = await screen.findByRole('dialog', { name: 'Convert deal amount' });
    fireEvent.change(within(converter).getByRole('combobox', { name: 'Conversion currency' }), { target: { value: 'CAD' } });
    expect(await within(converter).findByLabelText('Converted deal amount')).toHaveTextContent('CA$136');
    expect(fetchApiMock.mock.calls.some(([, options]) => options?.method === 'PUT')).toBe(false);
  });

  it('uses the same tenant currency options in the Generic CRM amount editor and converter', async () => {
    fetchApiMock.mockImplementation((url) => {
      if (url === '/api/deals/42') return Promise.resolve({ ...deal, amount: 1100, currency: 'INR' });
      if (url === '/api/currencies') return Promise.resolve([
        { code: 'INR', exchangeRate: 1 },
        { code: 'DKK', exchangeRate: 0.08 },
        { code: 'EUR', exchangeRate: 0.09 },
        { code: 'GBP', exchangeRate: 0.1 },
        { code: 'USD', exchangeRate: 0.12 },
      ]);
      return Promise.resolve([]);
    });
    renderPage();
    await screen.findByRole('heading', { name: deal.title });

    fireEvent.click(screen.getByRole('button', { name: 'Edit Deal amount' }));
    const editor = await screen.findByRole('dialog', { name: 'Edit Amount' });
    const editorCurrency = within(editor).getByRole('combobox', { name: 'Currency for deal amount' });
    await waitFor(() => expect(within(editorCurrency).getByRole('option', { name: 'DKK' })).toBeInTheDocument());
    const editorCodes = within(editorCurrency).getAllByRole('option').map((option) => option.value);

    fireEvent.click(within(editor).getByRole('button', { name: 'Cancel' }));
    fireEvent.click(screen.getByRole('button', { name: 'Convert deal amount currency' }));
    const converter = await screen.findByRole('dialog', { name: 'Convert deal amount' });
    const converterCurrency = within(converter).getByRole('combobox', { name: 'Conversion currency' });
    await waitFor(() => expect(within(converterCurrency).getByRole('option', { name: 'DKK' })).toBeInTheDocument());
    const converterCodes = within(converterCurrency).getAllByRole('option').map((option) => option.value);

    expect(editorCodes).toEqual(converterCodes);
  });

  it('saves only the amount from the amount pencil editor', async () => {
    fetchApiMock.mockImplementation((url, options) => url === '/api/deals/42'
      ? Promise.resolve({ ...deal, amount: options?.method === 'PUT' ? JSON.parse(options.body).amount : 8300, currency: 'INR' }) : Promise.resolve([]));
    renderPage();
    await screen.findByRole('heading', { name: deal.title });
    act(() => window.dispatchEvent(new CustomEvent('deal-details-edit', { detail: { field: 'amount', anchor: { bottom: 100, left: 10 } } })));
    const dialog = screen.getByRole('dialog', { name: 'Edit Amount' });
    fireEvent.change(within(dialog).getByRole('spinbutton'), { target: { value: '9000' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(fetchApiMock).toHaveBeenCalledWith('/api/deals/42', {
      method: 'PUT', body: JSON.stringify({ amount: 9000 }),
    }));
    expect(fetchApiMock.mock.calls.find(([, options]) => options?.method === 'PUT')?.[1].body).not.toContain('currency');
  });

  it('immediately refreshes both Generic CRM amount labels after saving a new amount', async () => {
    fetchApiMock.mockImplementation((url, options) => {
      if (url !== '/api/deals/42') return Promise.resolve([]);
      if (options?.method === 'PUT') return Promise.resolve({ ...deal, amount: 2500, currency: 'INR' });
      return Promise.resolve({ ...deal, amount: 1100, currency: 'INR', displayAmount: 1100, displayCurrency: 'INR' });
    });

    renderPage();
    expect(await screen.findByText('Amount: INR 1,100')).toBeInTheDocument();
    expect(screen.getByText('INR 1,100')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Edit Deal amount' }));
    const dialog = await screen.findByRole('dialog', { name: 'Edit Amount' });
    fireEvent.change(within(dialog).getByRole('spinbutton'), { target: { value: '2500' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save' }));

    expect(await screen.findByText('Amount: INR 2,500')).toBeInTheDocument();
    expect(screen.getByText('INR 2,500')).toBeInTheDocument();
    expect(screen.queryByText('Amount: INR 1,100')).not.toBeInTheDocument();
  });

  it('blocks the inline currency editor from saving without exchange rates', async () => {
    fetchApiMock.mockImplementation((url) => url === '/api/deals/42'
      ? Promise.resolve({ ...deal, amount: 8300, currency: 'INR' }) : Promise.resolve([]));
    renderPage();
    await screen.findByRole('heading', { name: deal.title });
    act(() => window.dispatchEvent(new CustomEvent('deal-details-edit', { detail: { field: 'currency', anchor: { bottom: 100, left: 10 } } })));
    const dialog = screen.getByRole('dialog', { name: 'Edit Currency' });
    fireEvent.change(within(dialog).getByRole('combobox'), { target: { value: 'USD' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent(/Exchange rates unavailable/);
    expect(fetchApiMock.mock.calls.some(([, options]) => options?.method === 'PUT')).toBe(false);
  });

  it('loads every stage from the selected Generic CRM pipeline and highlights only the deal stage', async () => {
    fetchApiMock.mockImplementation((url) => {
      if (url === '/api/deals/42') return Promise.resolve({ ...deal, pipelineId: 7 });
      if (url === '/api/pipeline_stages?pipelineId=7') {
        return Promise.resolve([
          { id: 1, name: 'Lead' },
          { id: 2, name: 'Contacted' },
          { id: 3, name: 'Proposal' },
          { id: 4, name: 'Won' },
          { id: 5, name: 'Lost' },
        ]);
      }
      if (url.startsWith('/api/pipelines')) return Promise.resolve([{ id: 7, name: 'Enterprise', isDefault: true }]);
      return Promise.resolve([]);
    });

    renderPage();

    expect(await screen.findByText('Lead')).toBeInTheDocument();
    const tracker = within(document.querySelector('.deal-reference-tracker'));
    expect(tracker.getByText('Contacted')).toBeInTheDocument();
    expect(tracker.getByText('Proposal')).toBeInTheDocument();
    const terminalStage = tracker.getByRole('button', { name: /Won \/ Lost/i });
    expect(terminalStage).toBeInTheDocument();
    fireEvent.click(terminalStage);
    expect(tracker.getByRole('menuitem', { name: 'Won' })).toBeInTheDocument();
    expect(tracker.getByRole('menuitem', { name: 'Lost' })).toBeInTheDocument();
    expect(fetchApiMock).toHaveBeenCalledWith('/api/pipeline_stages?pipelineId=7', { silent: true });
    expect(tracker.getByText('Proposal')).toHaveClass('current');
    expect(tracker.getByText('Lead')).not.toHaveClass('current');
  });

  it('does not render the removed Overview / Deal details workspace', async () => {
    renderPage();
    await screen.findByRole('heading', { name: 'Acme Expansion' });
    expect(document.querySelector('.deal-reference-workspace')).not.toBeInTheDocument();
    expect(screen.queryByText('Click to add tags')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Add tag' })).not.toBeInTheDocument();
    expect(screen.queryByRole('textbox', { name: 'Search fields' })).not.toBeInTheDocument();
    expect(screen.queryByText('Overview')).not.toBeInTheDocument();
  });

  it('opens Add note only from the note entry area', async () => {
    renderPage();
    await screen.findByRole('heading', { name: 'Acme Expansion' });
    fireEvent.focus(screen.getByPlaceholderText('Type your note here...'));
    const dialog = screen.getByRole('dialog', { name: 'Add note' });
    expect(within(dialog).getByText('Lead:')).toBeInTheDocument();
    expect(within(dialog).queryByText('Contact:')).toBeNull();
    expect(within(dialog).queryByRole('button', { name: 'Bulleted list' })).toBeNull();
    expect(within(dialog).queryByRole('button', { name: 'Numbered list' })).toBeNull();
    expect(within(dialog).getByRole('button', { name: 'Align right' })).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: 'Insert image' })).toBeInTheDocument();
  });

  it('saves a Generic CRM deal note with the same rich-note payload as the lead page', async () => {
    fetchApiMock.mockImplementation((url, options) => {
      if (url === '/api/deals/42') return Promise.resolve(deal);
      if (url === '/api/pipeline_stages') return Promise.resolve([{ id: 1, name: 'Lead' }]);
      if (url.startsWith('/api/pipelines')) return Promise.resolve([]);
      if (url === '/api/contacts/7/activities' && options?.method === 'POST') {
        return Promise.resolve({ id: 2, type: 'Note', description: 'Deal follow-up note' });
      }
      return Promise.resolve([]);
    });

    renderPage();
    await screen.findByRole('heading', { name: 'Acme Expansion' });
    fireEvent.focus(screen.getByPlaceholderText('Type your note here...'));
    const dialog = screen.getByRole('dialog', { name: 'Add note' });
    const editor = within(dialog).getByRole('textbox', { name: 'Note content' });
    editor.textContent = 'Deal follow-up note';
    fireEvent.input(editor);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Done' }));

    await waitFor(() => expect(fetchApiMock).toHaveBeenCalledWith(
      '/api/contacts/7/activities',
      {
        method: 'POST',
        body: JSON.stringify({
          type: 'Note',
          description: 'Deal follow-up note',
          richDescriptionBase64: 'RGVhbCBmb2xsb3ctdXAgbm90ZQ==',
        }),
      },
    ));
  });

  it('keeps many notes in an independently scrollable list', async () => {
    fetchApiMock.mockImplementation((url) => {
      if (url === '/api/deals/42') return Promise.resolve({ ...deal, activities: manyNotes });
      if (url === '/api/pipeline_stages') return Promise.resolve([{ id: 1, name: 'Lead' }]);
      if (url.startsWith('/api/pipelines')) return Promise.resolve([]);
      return Promise.resolve([]);
    });

    renderPage();
    await screen.findByText('Note 12');

    const notesCard = document.querySelector('.deal-reference-notes');
    const notesList = notesCard?.querySelector('.deal-notes-list');
    expect(notesCard).toHaveStyle({ overflow: 'hidden' });
    expect(notesList).toHaveStyle({ overflowY: 'auto', minHeight: '0px' });
    expect(notesList?.children).toHaveLength(12);
  });

  it('decodes legacy HTML entities in Generic CRM deal notes', async () => {
    fetchApiMock.mockImplementation((url) => {
      if (url === '/api/deals/42') {
        return Promise.resolve({
          ...deal,
          activities: [{
            id: 2,
            type: 'Note',
            description: 'deal &amp;amp; donot',
            createdAt: '2026-09-02T00:00:00.000Z',
          }],
        });
      }
      if (url === '/api/pipeline_stages') return Promise.resolve([{ id: 1, name: 'Lead' }]);
      if (url.startsWith('/api/pipelines')) return Promise.resolve([]);
      return Promise.resolve([]);
    });

    renderPage();

    let notesList;
    await waitFor(() => {
      notesList = document.querySelector('.deal-reference-notes .deal-notes-list');
      expect(notesList).not.toBeNull();
      expect(within(notesList).getByText('deal & donot')).toBeInTheDocument();
    });
    expect(within(notesList).getByText('deal & donot')).toBeInTheDocument();
    expect(within(notesList).queryByText('deal &amp;amp; donot')).not.toBeInTheDocument();
  });

  it('decodes legacy HTML entities in the Generic CRM latest-note summary', async () => {
    fetchApiMock.mockImplementation((url) => {
      if (url === '/api/deals/42') {
        return Promise.resolve({
          ...deal,
          activities: [{
            id: 2,
            type: 'Note',
            description: 'deal &amp;amp; donot',
            createdAt: '2026-09-02T00:00:00.000Z',
          }],
        });
      }
      if (url === '/api/pipeline_stages') return Promise.resolve([{ id: 1, name: 'Lead' }]);
      if (url.startsWith('/api/pipelines')) return Promise.resolve([]);
      return Promise.resolve([]);
    });

    renderPage();

    const postedAt = await screen.findByText(/Posted by CRM user/);
    const summaryNote = postedAt.closest('.deal-note');
    expect(within(summaryNote).getByText('deal & donot')).toBeInTheDocument();
    expect(within(summaryNote).queryByText('deal &amp;amp; donot')).not.toBeInTheDocument();
  });

  it('decodes legacy HTML entities in the Generic CRM Activities modal', async () => {
    const encodedNote = {
      id: 2,
      type: 'Note',
      description: 'deal &amp;amp; donot',
      createdAt: '2026-09-02T00:00:00.000Z',
    };
    fetchApiMock.mockImplementation((url) => {
      if (url === '/api/deals/42') return Promise.resolve({ ...deal, activities: [encodedNote] });
      if (url === '/api/deals/42/activities?limit=100&page=1') {
        return Promise.resolve({ data: [encodedNote], totalPages: 1 });
      }
      if (url === '/api/pipeline_stages') return Promise.resolve([{ id: 1, name: 'Lead' }]);
      if (url.startsWith('/api/pipelines')) return Promise.resolve([]);
      return Promise.resolve([]);
    });

    renderPage();
    await screen.findByRole('heading', { name: 'Acme Expansion' });
    fireEvent.click(await screen.findByRole('button', { name: 'View all notes' }));

    const dialog = await screen.findByRole('dialog', { name: 'Notes, activities and meetings' });
    expect(await within(dialog).findByText('deal & donot')).toBeInTheDocument();
    expect(within(dialog).queryByText('deal &amp;amp; donot')).not.toBeInTheDocument();
  });

  it('keeps the Generic CRM page vertically scrollable for content below the viewport', async () => {
    renderPage();
    await screen.findByRole('heading', { name: 'Acme Expansion' });

    const pageScrollStyle = Array.from(document.querySelectorAll('style'))
      .map((style) => style.textContent)
      .find((css) => css.includes('.generic-deal-details-page') && css.includes('overflow-y:auto !important'));
    expect(pageScrollStyle).toContain('overflow-y:auto !important');
  });

  it('uses theme-aware Generic deal page backgrounds in light and dark mode', async () => {
    renderPage();
    await screen.findByRole('heading', { name: 'Acme Expansion' });
    const pageStyle = Array.from(document.querySelectorAll('style'))
      .map((style) => style.textContent)
      .find((css) => css.includes('.generic-deal-details-page{background:var(--surface-color) !important;padding:18px'));
    expect(pageStyle).toContain('background:var(--surface-color) !important;padding:clamp');
    expect(pageStyle).not.toContain('#f1f3f6');
  });

  it('uses theme tokens for the activities modal surface and text', async () => {
    fetchApiMock.mockImplementation((url) => {
      if (url === '/api/deals/42') return Promise.resolve({ ...deal, activities: [deal.activities[0]] });
      if (url === '/api/deals/42/activities?limit=100&page=1') return Promise.resolve({ data: [deal.activities[0]], totalPages: 1 });
      if (url === '/api/pipeline_stages') return Promise.resolve([{ id: 1, name: 'Lead' }]);
      if (url.startsWith('/api/pipelines')) return Promise.resolve([]);
      return Promise.resolve([]);
    });
    renderPage();
    await screen.findByRole('heading', { name: 'Acme Expansion' });
    fireEvent.click(screen.getByRole('button', { name: 'View all notes' }));

    const modalStyle = Array.from(document.querySelectorAll('style'))
      .map((style) => style.textContent)
      .find((css) => css.includes('.deal-activity-modal{'));
    expect(modalStyle).toContain('background:var(--modal-bg,#fff) !important');
    expect(modalStyle).toContain('color:var(--text-primary)');
    expect(modalStyle).toContain('.deal-activity-modal-list>.deal-empty{display:grid;place-items:center');
    expect(modalStyle).not.toContain('background:#fff !important');
  });

  it('opens Activities only from View all notes', async () => {
    renderPage();
    await screen.findByRole('heading', { name: 'Acme Expansion' });
    fireEvent.click(screen.getByRole('button', { name: 'View all notes' }));
    expect(screen.getByRole('heading', { name: 'Activities' })).toBeInTheDocument();
    expect(screen.queryByRole('dialog', { name: 'Add note' })).not.toBeInTheDocument();
  });

});
