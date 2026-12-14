import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, useLocation } from 'react-router-dom';

const fetchApiMock = vi.fn();
vi.mock('../utils/api', () => ({
  fetchApi: (...args) => fetchApiMock(...args),
}));

const notifyConfirm = vi.fn(async () => true);
const notifyObj = { error: vi.fn(), success: vi.fn(), confirm: notifyConfirm };
vi.mock('../utils/notify', () => ({ useNotify: () => notifyObj }));

import TravelEmailAutomation from '../pages/travel/EmailAutomation';

const LocationProbe = () => {
  const location = useLocation();
  return <output data-testid="current-route">{location.pathname}</output>;
};
const renderAutomation = () => render(<MemoryRouter initialEntries={['/travel/email-automation']}><LocationProbe /><TravelEmailAutomation /></MemoryRouter>);
const starterHtml = '<html><body style="background-color:#f3f6f8;padding:32px 12px;font-family:Arial,Helvetica,sans-serif"><table role="presentation" style="max-width:600px;border:1px solid #d9e0e5;border-radius:12px"><tr><td><img src="{{branding.logoUrl}}" alt="{{tenant.name}}"></td></tr><tr><td>Hello {{recipient.name}}</td></tr><tr><td>You received this email from {{tenant.name}}. {{sender.email}}</td></tr></table></body></html>';

const template = {
  id: 1,
  name: 'Registration approved',
  eventKey: 'registration.approved',
  eventLabel: 'Registration approved',
  subBrand: 'all',
  subject: 'Your travel registration is approved',
  body: 'Your registration has been approved.',
  isDefault: true,
};

const tmcTemplate = {
  ...template,
  id: 2,
  name: 'TMC registration approved',
  subBrand: 'tmc',
  isDefault: false,
};

const rfuTemplate = {
  ...template,
  id: 3,
  name: 'RFU registration approved',
  subBrand: 'rfu',
  isDefault: true,
};

const activeTemplate = {
  ...template,
  id: 4,
  name: 'Active first template',
  isActive: true,
};

const deliveryLog = {
  id: 11,
  eventKey: 'payment.received',
  recipientEmail: 'parent@example.com',
  subject: 'Payment received for Bangalore trip',
  status: 'SENT',
  createdAt: '2026-11-20T08:09:55.762Z',
  sentAt: '2026-11-20T08:09:55.761Z',
};

beforeEach(() => {
  fetchApiMock.mockClear();
  notifyConfirm.mockReset().mockResolvedValue(true);
  fetchApiMock.mockImplementation((url, options) => {
    if (url.endsWith('/templates/preview-draft')) {
      const draft = JSON.parse(options.body);
      return Promise.resolve({
        subject: draft.subject.replaceAll('{{recipient.name}}', 'Travel Customer'),
        body: draft.body.replaceAll('{{recipient.name}}', 'Travel Customer'),
        templateBody: draft.body,
        sampleLogoUrl: 'https://crm.example.test/globussoft-logo-pdf.png',
      });
    }
    if (url.includes('/templates/1/preview')) return Promise.resolve({ subject: 'Sample subject', body: '<div style="border:1px solid #333">Saved email only</div>' });
    if (url.endsWith('/catalog')) {
      return Promise.resolve({
        essential: [
          { value: 'registration.approved', label: 'Registration approved', body: starterHtml },
          { value: 'lead.created.welcome', label: 'New lead created — welcome email', subject: 'Welcome', body: starterHtml },
        ],
        optional: [
          { value: 'registration.started', label: 'Registration started but not completed', subject: 'Complete your registration', body: 'Hello {{recipient.name}}, please complete your registration.' },
          { value: 'trip.completed', label: 'Trip completed — review request', subject: 'How was your trip?', body: 'Hello {{recipient.name}}, please share your review.' },
          { value: 'payment.failed', label: 'Payment failed or overdue', subject: 'Payment overdue', body: 'Hello {{recipient.name}}, your payment is overdue.' },
        ],
        subBrands: ['tmc', 'rfu', 'travelstall', 'visasure'],
      });
    }
    if (url.endsWith('/templates')) return Promise.resolve([template, tmcTemplate, rfuTemplate, activeTemplate]);
    if (url.endsWith('/delivery-logs/11')) return Promise.resolve({ ...deliveryLog, bodyHtml: '<p>Hello Asha, payment received.</p>' });
    if (url.endsWith('/delivery-logs/bulk-delete')) return Promise.resolve({ deleted: 1 });
    if (url.includes('/delivery-logs')) return Promise.resolve({ logs: [deliveryLog], pagination: { page: 1, limit: 15, total: 16, totalPages: 2 } });
    if (url === '/api/ai/draft') return Promise.resolve({ draft: 'Hello {{recipient.name}},\nYour trip is ready.' });
    return Promise.resolve({});
  });
});

describe('TravelEmailAutomation template triggers', () => {
  it('shows a legacy duplicated signature once and preserves the separate footer link', async () => {
    const signature = '<table><tr><td><img src="/logo.png"></td><td>Warm regards, The Modern Classroom Team</td></tr></table>';
    const contact = '<hr><p>Your Partner in Experiential Learning</p><a href="mailto:demo@example.org">Contact us</a>';
    const card = '<table><tr><td>Dear customer,' + signature + contact + '</td></tr></table>';
    const body = card + signature + contact + '<a href="/unsubscribe">Unsubscribe</a>';
    const original = fetchApiMock.getMockImplementation();
    fetchApiMock.mockImplementation((url, options) => url.endsWith('/templates/preview-draft')
      ? Promise.resolve({ subject: 'Confirmed', body, templateBody: card }) : original(url, options));
    renderAutomation();
    await screen.findByRole('heading', { name: 'Registration approved' });
    fireEvent.click(screen.getByRole('button', { name: /create new template/i }));
    const frame = screen.getByTitle('Email live preview');
    await waitFor(() => expect(frame.getAttribute('srcdoc')).toContain('Unsubscribe'));
    expect(frame.getAttribute('srcdoc').match(/Warm regards/g)).toHaveLength(1);
    expect(frame.getAttribute('srcdoc').match(/Your Partner/g)).toHaveLength(1);
  });
  it('hides configured triggers only for the selected sub-brand', async () => {
    const defaultFetch = fetchApiMock.getMockImplementation();
    fetchApiMock.mockImplementation((url, options) => {
      if (url.endsWith('/templates')) {
        return Promise.resolve([
          template,
          tmcTemplate,
          rfuTemplate,
          activeTemplate,
          { id: 5, eventKey: 'registration.started', subBrand: 'all', isDefault: true },
          { id: 6, eventKey: 'trip.completed', subBrand: 'tmc', isDefault: false },
          { id: 7, eventKey: 'payment.failed', subBrand: 'all', isDefault: false },
        ]);
      }
      return defaultFetch(url, options);
    });

    renderAutomation();
    await screen.findByRole('heading', { name: 'Registration approved' });
    fireEvent.click(screen.getByRole('button', { name: /create new template/i }));

    const trigger = screen.getByRole('combobox', { name: 'Event trigger *' });
    expect(within(trigger).queryByRole('option', { name: 'Registration started but not completed' })).not.toBeInTheDocument();
    expect(within(trigger).getByRole('option', { name: 'Trip completed — review request' })).toBeInTheDocument();
    expect(within(trigger).queryByRole('option', { name: 'Payment failed or overdue' })).not.toBeInTheDocument();

    fireEvent.change(screen.getByRole('combobox', { name: 'Subbrand' }), { target: { value: 'tmc' } });
    expect(within(trigger).getByRole('option', { name: 'Registration started but not completed' })).toBeInTheDocument();
    expect(within(trigger).queryByRole('option', { name: 'Trip completed — review request' })).not.toBeInTheDocument();
    expect(within(trigger).getByRole('option', { name: 'Payment failed or overdue' })).toBeInTheDocument();
  });

  it('shows no available event triggers when all are configured for the selected sub-brand', async () => {
    const defaultFetch = fetchApiMock.getMockImplementation();
    fetchApiMock.mockImplementation((url, options) => {
      if (url.endsWith('/templates')) {
        return Promise.resolve([
          template,
          tmcTemplate,
          rfuTemplate,
          activeTemplate,
          { id: 5, eventKey: 'lead.created.welcome', subBrand: 'all', isDefault: false },
          { id: 6, eventKey: 'registration.started', subBrand: 'all', isDefault: true },
          { id: 7, eventKey: 'trip.completed', subBrand: 'all', isDefault: false },
          { id: 8, eventKey: 'payment.failed', subBrand: 'all', isDefault: false },
        ]);
      }
      return defaultFetch(url, options);
    });

    renderAutomation();
    await screen.findByRole('heading', { name: 'Registration approved' });
    fireEvent.click(screen.getByRole('button', { name: /create new template/i }));

    const trigger = screen.getByRole('combobox', { name: 'Event trigger *' });
    expect(within(trigger).getByRole('option', { name: 'No available event triggers' })).toBeInTheDocument();
    expect(within(trigger).getAllByRole('option')).toHaveLength(1);
    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();

    fireEvent.change(screen.getByRole('combobox', { name: 'Subbrand' }), { target: { value: 'tmc' } });
    expect(within(trigger).queryByRole('option', { name: 'No available event triggers' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Save' })).toBeEnabled();
  });

  it('writes a Travel email message with AI', async () => {
    renderAutomation();

    expect(await screen.findByRole('heading', { name: 'Registration approved' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /create new template/i }));
    expect(screen.getByRole('option', { name: 'Registration started but not completed' })).toBeInTheDocument();
    expect(screen.getByRole('option', { name: 'Trip completed — review request' })).toBeInTheDocument();
    expect(screen.getByRole('option', { name: 'Payment failed or overdue' })).toBeInTheDocument();
    expect(screen.queryByRole('option', { name: 'Lead assigned to staff' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByText('+ Personalization'));
    expect(screen.getByText('+ Personalization').closest('details').querySelector('small')).toHaveTextContent(/\d+ fields/);
    expect(screen.getByRole('button', { name: 'Recipient Name' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Parent Phone' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Student Name' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Registration ID' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Trip Destination' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Payment Amount' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Review Link' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Account Setup Link' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Lead Source' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Industry' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Recipient Name' }));
    expect(screen.getByRole('textbox', { name: 'Email message' })).toHaveTextContent('{{recipient.name}}');
    fireEvent.change(screen.getByPlaceholderText('Template name'), { target: { value: 'Trip welcome' } });
    fireEvent.change(screen.getByPlaceholderText('Subject'), { target: { value: 'Your trip is ready' } });
    fireEvent.click(screen.getByRole('button', { name: 'Write with AI' }));

    await waitFor(() => expect(fetchApiMock).toHaveBeenCalledWith(
      '/api/ai/draft',
      expect.objectContaining({ method: 'POST' }),
    ));
    const aiCall = fetchApiMock.mock.calls.find(([url]) => url === '/api/ai/draft');
    expect(JSON.parse(aiCall[1].body)).toEqual(expect.objectContaining({
      subject: 'Your trip is ready',
      tone: 'professional and warm',
    }));
    await waitFor(() => expect(screen.getByRole('textbox', { name: 'Email message' })).toHaveTextContent(/Hello \{\{recipient\.name\}\},.*Your trip is ready\./));
    expect(notifyObj.success).toHaveBeenCalledWith('AI draft added to the email message.');
  });

  it('starts new templates with editable email design HTML', async () => {
    renderAutomation();
    await screen.findByRole('heading', { name: 'Registration approved' });
    fireEvent.click(screen.getByRole('button', { name: /create new template/i }));
    fireEvent.click(screen.getByRole('button', { name: 'HTML Editor' }));
    expect(screen.getByRole('textbox', { name: 'HTML email message' })).toHaveValue(starterHtml);
    expect(screen.getByRole('button', { name: 'Clear draft' })).toBeInTheDocument();
    fireEvent.change(screen.getByRole('textbox', { name: 'HTML email message' }), { target: { value: '<p>My own design</p>' } });
    expect(screen.getByRole('textbox', { name: 'HTML email message' })).toHaveValue('<p>My own design</p>');
    fireEvent.change(screen.getByPlaceholderText('Template name'), { target: { value: 'Edited' } });
    expect(screen.getByRole('textbox', { name: 'HTML email message' })).toHaveValue('<p>My own design</p>');
    fireEvent.change(screen.getByRole('combobox', { name: 'Event trigger *' }), { target: { value: 'registration.started' } });
    expect(screen.getByRole('textbox', { name: 'HTML email message' })).toHaveValue('<p>My own design</p>');
  });

  it('keeps fullscreen explicit and preserves the editor view', async () => {
    renderAutomation();
    await screen.findByRole('heading', { name: 'Registration approved' });
    fireEvent.click(screen.getByRole('button', { name: /create new template/i }));
    fireEvent.click(screen.getByRole('button', { name: 'HTML Editor' }));

    const editor = screen.getByRole('textbox', { name: 'HTML email message' });
    const expand = screen.getByRole('button', { name: 'Expand fullscreen' });
    editor.setSelectionRange(8, 14);
    editor.scrollTop = 42;
    editor.scrollLeft = 12;

    fireEvent.click(expand);
    expect(editor.closest('.travel-code-editor')).toHaveClass('is-fullscreen');
    expect(screen.getByRole('button', { name: 'Minimize fullscreen' })).toHaveAttribute('aria-pressed', 'true');
    expect(editor.selectionStart).toBe(8);
    expect(editor.selectionEnd).toBe(14);
    expect(editor.scrollTop).toBe(42);
    expect(editor.scrollLeft).toBe(12);

    fireEvent.mouseLeave(editor);
    fireEvent.mouseEnter(document.body);
    expect(editor.closest('.travel-code-editor')).toHaveClass('is-fullscreen');

    fireEvent.keyDown(document, { key: 'Escape' });
    expect(editor.closest('.travel-code-editor')).not.toHaveClass('is-fullscreen');
    expect(screen.getByRole('button', { name: 'Expand fullscreen' })).toHaveAttribute('aria-pressed', 'false');
  });

  it('uses custom HTML without adding the CRM email wrapper', async () => {
    renderAutomation();
    await screen.findByRole('heading', { name: 'Registration approved' });
    fireEvent.click(screen.getByRole('button', { name: /create new template/i }));
    fireEvent.click(screen.getByRole('button', { name: 'HTML Editor' }));

    const fragment = '<header>Custom header</header><main><p>My own layout</p></main><footer>Custom footer</footer>';
    fireEvent.change(screen.getByRole('textbox', { name: 'HTML email message' }), { target: { value: fragment } });
    const standaloneDocument = `<html><body>${fragment}</body></html>`;
    const preview = screen.getByTitle('Email live preview');
    await waitFor(() => expect(preview.getAttribute('srcdoc')).toBe(standaloneDocument));
    expect(preview.getAttribute('srcdoc')).not.toContain('globussoft-logo-pdf.png');
    expect(preview.getAttribute('srcdoc')).not.toContain('You received this email');
    const previewRequests = fetchApiMock.mock.calls.filter(([url]) => url.endsWith('/templates/preview-draft'));
    const previewRequest = previewRequests[previewRequests.length - 1];
    expect(JSON.parse(previewRequest[1].body).body).toBe(standaloneDocument);

    fireEvent.change(screen.getByPlaceholderText('Template name'), { target: { value: 'Custom layout' } });
    fireEvent.change(screen.getByPlaceholderText('Subject'), { target: { value: 'Custom subject' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(fetchApiMock).toHaveBeenCalledWith(
      '/api/travel/email-automation/templates',
      expect.objectContaining({ method: 'POST' }),
    ));
    const [, saveRequest] = fetchApiMock.mock.calls.find(([url, options]) => url === '/api/travel/email-automation/templates' && options?.method === 'POST');
    expect(JSON.parse(saveRequest.body).body).toBe(standaloneDocument);
  });

  it('makes the default structure editable when an existing fragment is opened in HTML mode', async () => {
    renderAutomation();
    await screen.findByRole('heading', { name: 'Registration approved' });
    const card = screen.getByRole('heading', { name: 'Registration approved' }).closest('article');
    fireEvent.click(within(card).getByRole('button', { name: 'Edit' }));
    fireEvent.click(screen.getByRole('button', { name: 'HTML Editor' }));

    const editor = screen.getByRole('textbox', { name: 'HTML email message' });
    await waitFor(() => expect(editor.value).toContain('src="{{branding.logoUrl}}"'));
    expect(editor.value).toContain('You received this email from {{tenant.name}}');
    expect(editor.value).toContain('Your registration has been approved.');
  });

  it('uses the email body typography, spacing, and background in the Visual Editor', async () => {
    renderAutomation();
    await screen.findByRole('heading', { name: 'Registration approved' });
    fireEvent.click(screen.getByRole('button', { name: /create new template/i }));
    const editor = screen.getByRole('textbox', { name: 'Email message' });
    await waitFor(() => expect(editor).toHaveTextContent('Hello {{recipient.name}}'));
    expect(within(editor).getByRole('img', { name: '{{tenant.name}}' })).toHaveAttribute('src', 'https://crm.example.test/globussoft-logo-pdf.png');
    expect(editor).toHaveStyle({ fontSize: '16px', backgroundColor: '#f3f6f8' });
    expect(editor).toHaveStyle({ padding: '32px 12px', fontFamily: 'Arial,Helvetica,sans-serif' });
    const livePreview = screen.getByTitle('Email live preview').getAttribute('srcdoc');
    expect(livePreview).toContain('src="https://crm.example.test/globussoft-logo-pdf.png"');
    expect(livePreview).not.toContain('{{branding.logoUrl}}');
    expect(livePreview).toContain('Hello Travel Customer');
    fireEvent.input(editor, { target: { innerHTML: editor.innerHTML.replace('Hello {{recipient.name}}', 'Hi {{recipient.name}}') } });
    fireEvent.click(screen.getByRole('button', { name: 'HTML Editor' }));
    expect(screen.getByRole('textbox', { name: 'HTML email message' }).value).toContain('src="{{branding.logoUrl}}"');
  });

  it('keeps the caret in place when deleting text in the Visual Editor', async () => {
    renderAutomation();
    await screen.findByRole('heading', { name: 'Registration approved' });
    fireEvent.click(screen.getByRole('button', { name: /create new template/i }));
    const editor = screen.getByRole('textbox', { name: 'Email message' });
    await waitFor(() => expect(editor).toHaveTextContent('Hello {{recipient.name}}'));

    editor.innerHTML = 'Dear travel';
    const textNode = editor.firstChild;
    const selection = window.getSelection();
    selection.collapse(textNode, textNode.textContent.length);
    textNode.deleteData(textNode.textContent.length - 1, 1);
    selection.collapse(textNode, textNode.textContent.length);
    fireEvent.input(editor);

    await waitFor(() => expect(editor).toHaveTextContent('Dear trave'));
    expect(editor.firstChild).toBe(textNode);
    expect(selection.anchorNode).toBe(textNode);
    expect(selection.anchorOffset).toBe(textNode.textContent.length);
  });

  it('offers delete for default templates', async () => {
    renderAutomation();

    expect(await screen.findByRole('heading', { name: 'TMC registration approved' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Delete Registration approved' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Delete RFU registration approved' })).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Delete Registration approved' }));
    const deleteDialog = screen.getByRole('alertdialog', { name: /delete template/i });
    expect(deleteDialog).toBeInTheDocument();
    expect(within(deleteDialog).getByRole('heading', { name: 'Delete email template' })).toBeInTheDocument();
    expect(deleteDialog.querySelector('.travel-delete-template-dialog')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Delete template' }));

    await waitFor(() => expect(fetchApiMock).toHaveBeenCalledWith(
      '/api/travel/email-automation/templates/1',
      { method: 'DELETE' },
    ));
    expect(notifyConfirm).toHaveBeenCalledWith(expect.objectContaining({
      title: 'Delete email template',
      message: 'Delete template "Registration approved"?',
      destructive: true,
    }));
    expect(notifyObj.success).toHaveBeenCalledWith('Template deleted.');
  });

  it('filters template cards by subbrand', async () => {
    renderAutomation();

    expect(await screen.findByRole('heading', { name: 'Registration approved' })).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Filter templates by subbrand'), { target: { value: 'tmc' } });

    expect(screen.getByRole('heading', { name: 'TMC registration approved' })).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Registration approved' })).not.toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'RFU registration approved' })).not.toBeInTheDocument();
    expect(screen.getByText('1 of 4 templates')).toBeInTheDocument();
  });

  it('shows running templates before paused templates', async () => {
    renderAutomation();

    expect(await screen.findByRole('heading', { name: 'Active first template' })).toBeInTheDocument();
    const headings = screen.getAllByRole('heading', { level: 3 }).map(item => item.textContent);
    expect(headings[0]).toBe('Active first template');
  });

  it('shows status-aware action styling and badges', async () => {
    renderAutomation();

    expect(await screen.findByRole('heading', { name: 'Registration approved' })).toBeInTheDocument();
    expect(screen.getAllByText('Running')).toHaveLength(1);
    expect(screen.getAllByText('Paused')).toHaveLength(3);
    expect(screen.getByRole('button', { name: 'Pause' })).toHaveClass('pause');
    expect(screen.getAllByRole('button', { name: 'Run' })[0]).toHaveClass('run');
  });

  it('paginates delivery history and opens the exact sent message', async () => {
    renderAutomation();

    await screen.findByRole('heading', { name: 'Registration approved' });
    fireEvent.click(screen.getByRole('button', { name: 'Delivery history' }));
    expect(screen.getByText('Payment received for Bangalore trip')).toBeInTheDocument();

    fireEvent.click(screen.getByText('Payment received for Bangalore trip'));
    expect(await screen.findByRole('dialog', { name: 'Sent email details' })).toBeInTheDocument();
    expect(screen.getByTitle('Sent email content')).toHaveAttribute('srcdoc', '<p>Hello Asha, payment received.</p>');
    expect(screen.getByTitle('Sent email content')).toHaveAttribute('sandbox', '');
    fireEvent.click(screen.getByRole('button', { name: 'Close sent email details' }));

    fireEvent.click(screen.getByRole('button', { name: 'Next page' }));
    await waitFor(() => expect(fetchApiMock).toHaveBeenCalledWith('/api/travel/email-automation/delivery-logs?page=2&limit=15'));
  });

  it('bulk deletes selected delivery records', async () => {
    renderAutomation();

    await screen.findByRole('heading', { name: 'Registration approved' });
    fireEvent.click(screen.getByRole('button', { name: 'Delivery history' }));
    fireEvent.click(screen.getByRole('checkbox', { name: 'Select delivery to parent@example.com' }));
    fireEvent.click(screen.getByRole('button', { name: /Bulk actions \(1\)/i }));
    fireEvent.click(screen.getByRole('button', { name: 'Delete selected (1)' }));

    await waitFor(() => expect(fetchApiMock).toHaveBeenCalledWith(
      '/api/travel/email-automation/delivery-logs/bulk-delete',
      { method: 'POST', body: JSON.stringify({ ids: [11] }) },
    ));
    expect(notifyConfirm).toHaveBeenCalledWith(expect.objectContaining({
      title: 'Delete delivery records',
      message: 'Delete 1 selected delivery record?',
      destructive: true,
    }));
  });

  it('places delivery selection and deletion inside the Bulk actions menu', async () => {
    renderAutomation();

    await screen.findByRole('heading', { name: 'Registration approved' });
    fireEvent.click(screen.getByRole('button', { name: 'Delivery history' }));
    fireEvent.click(screen.getByRole('button', { name: /^Bulk actions$/i }));

    expect(screen.getByRole('menu', { name: 'Bulk actions' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Select current page' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Delete selected/ })).toBeDisabled();
  });

  it('selects all present delivery records for bulk deletion', async () => {
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    renderAutomation();

    await screen.findByRole('heading', { name: 'Registration approved' });
    fireEvent.click(screen.getByRole('button', { name: 'Delivery history' }));
    fireEvent.click(screen.getByRole('button', { name: /^Bulk actions$/i }));
    fireEvent.click(screen.getByRole('button', { name: 'Select all present' }));
    await waitFor(() => expect(screen.getByRole('button', { name: /Bulk actions \(1\)/i })).toBeInTheDocument());
    fireEvent.click(screen.getByRole('button', { name: /Bulk actions \(1\)/i }));
    fireEvent.click(screen.getByRole('button', { name: 'Delete selected (1)' }));

    await waitFor(() => expect(fetchApiMock).toHaveBeenCalledWith(
      '/api/travel/email-automation/delivery-logs/bulk-delete',
      { method: 'POST', body: JSON.stringify({ ids: [11] }) },
    ));
  });

  it('fills the default name, subject, and message when an optional trigger is selected', async () => {
    renderAutomation();

    expect(await screen.findByRole('heading', { name: 'Registration approved' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /create new template/i }));
    fireEvent.change(screen.getByRole('combobox', { name: 'Event trigger *' }), { target: { value: 'registration.started' } });

    expect(screen.getByPlaceholderText('Template name')).toHaveValue('Registration started but not completed');
    expect(screen.getByPlaceholderText('Subject')).toHaveValue('Complete your registration');
    await waitFor(() => expect(screen.getByRole('textbox', { name: 'Email message' })).toHaveTextContent('Hello {{recipient.name}}, please complete your registration.'));
  });

  it('supports HTML mode, preserves the body when switching modes, and renders a live preview', async () => {
    renderAutomation();
    await screen.findByRole('heading', { name: 'Registration approved' });
    fireEvent.click(screen.getByRole('button', { name: /create new template/i }));
    fireEvent.click(screen.getByRole('button', { name: 'HTML Editor' }));
    const html = '<table><tr><td style="background-color:#265855"><h1>Hello {{recipient.name}}</h1><a href="https://example.com">Open trip</a></td></tr></table>';
    fireEvent.change(screen.getByRole('textbox', { name: 'HTML email message' }), { target: { value: html } });
    expect(screen.getByRole('textbox', { name: 'HTML email message' })).toHaveValue(html);
    fireEvent.click(screen.getByRole('button', { name: 'Visual Editor' }));
    await waitFor(() => expect(screen.getByRole('textbox', { name: 'Email message' }).querySelector('table')).toBeTruthy());
    const preview = screen.getByTitle('Email live preview');
    expect(preview).toHaveAttribute('sandbox', '');
    await waitFor(() => expect(preview.getAttribute('srcdoc')).toContain('Travel Customer'));
    expect(preview.getAttribute('srcdoc')).not.toContain('{{recipient.name}}');
    expect(preview.getAttribute('srcdoc')).not.toContain('GlobusCRM');
  });

  it('shows the saved template HTML in an isolated eye preview without a CRM wrapper', async () => {
    renderAutomation();
    await screen.findByRole('heading', { name: 'Registration approved' });
    fireEvent.click(screen.getByRole('button', { name: 'Preview Registration approved' }));
    const preview = await screen.findByTitle('Rendered Travel email preview');
    expect(preview).toHaveAttribute('sandbox', '');
    expect(preview).toHaveAttribute('srcdoc', '<div style="border:1px solid #333">Saved email only</div>');
    expect(fetchApiMock.mock.calls.find(([url]) => url.includes('/templates/1/preview'))[0]).not.toContain('defaultLogoUrl');
  });

  it('preserves a full HTML document when editing its body in Visual mode', async () => {
    renderAutomation();
    await screen.findByRole('heading', { name: 'Registration approved' });
    fireEvent.click(screen.getByRole('button', { name: /create new template/i }));
    fireEvent.click(screen.getByRole('button', { name: 'HTML Editor' }));
    const documentHtml = '<html><body style="background-color:#123456"><header>Hello {{recipient.name}}</header><footer>Custom signature</footer></body></html>';
    fireEvent.change(screen.getByRole('textbox', { name: 'HTML email message' }), { target: { value: documentHtml } });
    fireEvent.click(screen.getByRole('button', { name: 'Visual Editor' }));
    const visual = screen.getByRole('textbox', { name: 'Email message' });
    await waitFor(() => expect(visual.innerHTML).toContain('<header>Hello {{recipient.name}}</header>'));
    visual.innerHTML = visual.innerHTML.replace('Hello', 'Welcome');
    fireEvent.input(visual);
    fireEvent.click(screen.getByRole('button', { name: 'HTML Editor' }));
    expect(screen.getByRole('textbox', { name: 'HTML email message' })).toHaveValue(documentHtml.replace('Hello', 'Welcome'));
    fireEvent.change(screen.getByPlaceholderText('Template name'), { target: { value: 'Custom document' } });
    fireEvent.change(screen.getByPlaceholderText('Subject'), { target: { value: 'A custom email' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(fetchApiMock).toHaveBeenCalledWith('/api/travel/email-automation/templates', expect.objectContaining({ method: 'POST' })));
    const [, request] = fetchApiMock.mock.calls.find(([url, options]) => url === '/api/travel/email-automation/templates' && options?.method === 'POST');
    expect(JSON.parse(request.body).body).toBe(documentHtml.replace('Hello', 'Welcome'));
  });

  it('inserts personalization into the HTML editor at the current cursor position', async () => {
    renderAutomation();
    await screen.findByRole('heading', { name: 'Registration approved' });
    fireEvent.click(screen.getByRole('button', { name: /create new template/i }));
    fireEvent.click(screen.getByRole('button', { name: 'HTML Editor' }));
    const editor = screen.getByRole('textbox', { name: 'HTML email message' });
    fireEvent.change(editor, { target: { value: '<p>Hello </p>' } });
    fireEvent.select(editor, { target: { selectionStart: 9, selectionEnd: 9 } });
    fireEvent.click(screen.getByText('+ Personalization'));
    fireEvent.click(screen.getByRole('button', { name: 'Recipient Name' }));
    expect(editor).toHaveValue('<p>Hello {{recipient.name}}</p>');
  });

  it('filters the personalization dropdown and closes it after insertion', async () => {
    renderAutomation();
    await screen.findByRole('heading', { name: 'Registration approved' });
    fireEvent.click(screen.getByRole('button', { name: /create new template/i }));
    const dropdown = screen.getByText('+ Personalization').closest('details');
    expect(dropdown).not.toHaveAttribute('open');
    fireEvent.click(screen.getByText('+ Personalization'));
    expect(dropdown).toHaveAttribute('open');
    fireEvent.change(screen.getByRole('textbox', { name: 'Filter merge fields' }), { target: { value: 'catalogue' } });
    expect(screen.getByRole('button', { name: 'Catalogue Name' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Parent Phone' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Catalogue Name' }));
    expect(screen.getByRole('textbox', { name: 'Email message' })).toHaveTextContent('{{catalogue.name}}');
    expect(dropdown).not.toHaveAttribute('open');
  });

  it('clears only unsaved new-template content after CRM confirmation and stays in the modal', async () => {
    renderAutomation();
    await screen.findByRole('heading', { name: 'Registration approved' });
    fireEvent.click(screen.getByRole('button', { name: /create new template/i }));
    expect(screen.getByRole('button', { name: 'Clear draft' })).toBeInTheDocument();
    fireEvent.change(screen.getByPlaceholderText('Template name'), { target: { value: 'Temporary template' } });
    expect(screen.getByRole('button', { name: 'Clear draft' })).toHaveAttribute('type', 'button');

    notifyConfirm.mockResolvedValueOnce(false);
    fireEvent.click(screen.getByRole('button', { name: 'Clear draft' }));
    await waitFor(() => expect(notifyConfirm).toHaveBeenCalledWith(expect.objectContaining({ title: 'Clear email draft', destructive: true })));
    expect(screen.getByPlaceholderText('Template name')).toHaveValue('Temporary template');

    fireEvent.click(screen.getByRole('button', { name: 'Clear draft' }));
    await waitFor(() => expect(screen.getByPlaceholderText('Template name')).toHaveValue(''));
    expect(screen.queryByRole('button', { name: 'Clear draft' })).not.toBeInTheDocument();
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    expect(screen.getByTestId('current-route')).toHaveTextContent('/travel/email-automation');
    fireEvent.click(screen.getByRole('button', { name: 'HTML Editor' }));
    expect(screen.getByRole('textbox', { name: 'HTML email message' })).toHaveValue('');
    fireEvent.change(screen.getByPlaceholderText('Subject'), { target: { value: 'Fresh subject' } });
    expect(screen.getByRole('textbox', { name: 'HTML email message' })).toHaveValue('');
    fireEvent.change(screen.getByRole('combobox', { name: 'Event trigger *' }), { target: { value: 'registration.started' } });
    expect(screen.getByRole('textbox', { name: 'HTML email message' })).toHaveValue('');
    expect(fetchApiMock.mock.calls.some(([url, options]) => /\/templates(?:\/\d+)?$/.test(url) && ['POST', 'PUT', 'DELETE'].includes(options?.method))).toBe(false);
  });

  it.each([
    ['running', 'Active first template', true],
    ['paused', 'Registration approved', false],
  ])('discards changes to a %s template without changing its saved status', async (_status, name, isActive) => {
    renderAutomation();
    await screen.findByRole('heading', { name });
    fireEvent.click(within(screen.getByRole('heading', { name }).closest('article')).getByRole('button', { name: 'Edit' }));
    expect(screen.queryByRole('button', { name: 'Clear draft' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Discard changes' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Save changes' })).toHaveAttribute('type', 'submit');
    expect(screen.getByRole('combobox', { name: 'Event trigger *' })).toBeDisabled();

    fireEvent.change(screen.getByPlaceholderText('Subject'), { target: { value: 'Unsaved subject' } });
    expect(screen.getByRole('button', { name: 'Discard changes' })).toHaveAttribute('type', 'button');
    notifyConfirm.mockResolvedValueOnce(false);
    fireEvent.click(screen.getByRole('button', { name: 'Discard changes' }));
    await waitFor(() => expect(notifyConfirm).toHaveBeenCalledWith(expect.objectContaining({ title: 'Discard template changes', destructive: true })));
    expect(screen.getByPlaceholderText('Subject')).toHaveValue('Unsaved subject');

    fireEvent.click(screen.getByRole('button', { name: 'Discard changes' }));
    await waitFor(() => expect(screen.getByPlaceholderText('Subject')).toHaveValue('Your travel registration is approved'));
    expect(screen.queryByRole('button', { name: 'Discard changes' })).not.toBeInTheDocument();
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    expect(screen.getByTestId('current-route')).toHaveTextContent('/travel/email-automation');
    expect(fetchApiMock.mock.calls.some(([url, options]) => /\/templates(?:\/\d+)?$/.test(url) && ['POST', 'PUT', 'DELETE'].includes(options?.method))).toBe(false);
    expect(within(screen.getByRole('heading', { name }).closest('article')).getByText(isActive ? 'Running' : 'Paused')).toBeInTheDocument();
  });

  it('saves new content through POST and existing running content through PUT without changing status', async () => {
    renderAutomation();
    await screen.findByRole('heading', { name: 'Active first template' });
    fireEvent.click(screen.getByRole('button', { name: /create new template/i }));
    fireEvent.change(screen.getByPlaceholderText('Template name'), { target: { value: 'New trip email' } });
    fireEvent.change(screen.getByPlaceholderText('Subject'), { target: { value: 'Trip news' } });
    fireEvent.input(screen.getByRole('textbox', { name: 'Email message' }), { target: { innerHTML: 'Hello traveller' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(fetchApiMock).toHaveBeenCalledWith('/api/travel/email-automation/templates', expect.objectContaining({ method: 'POST' })));
    const createCall = fetchApiMock.mock.calls.find(([url, options]) => url === '/api/travel/email-automation/templates' && options?.method === 'POST');
    expect(JSON.parse(createCall[1].body)).toEqual(expect.objectContaining({ name: 'New trip email', isActive: false }));

    await screen.findByRole('button', { name: /create new template/i });
    fireEvent.click(within(screen.getByRole('heading', { name: 'Active first template' }).closest('article')).getByRole('button', { name: 'Edit' }));
    fireEvent.change(screen.getByPlaceholderText('Subject'), { target: { value: 'Updated running email' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    await waitFor(() => expect(fetchApiMock).toHaveBeenCalledWith('/api/travel/email-automation/templates/4', expect.objectContaining({ method: 'PUT' })));
    const editCall = fetchApiMock.mock.calls.find(([url, options]) => url === '/api/travel/email-automation/templates/4' && options?.method === 'PUT');
    expect(JSON.parse(editCall[1].body)).toEqual({ name: 'Active first template', subject: 'Updated running email', body: 'Your registration has been approved.', subBrand: 'all' });
    expect(JSON.parse(editCall[1].body)).not.toHaveProperty('isActive');
    expect(fetchApiMock.mock.calls.some(([, options]) => options?.method === 'DELETE')).toBe(false);
    expect(screen.getByTestId('current-route')).toHaveTextContent('/travel/email-automation');
  });

  it('keeps a paused template paused when saving changes', async () => {
    renderAutomation();
    await screen.findByRole('heading', { name: 'Registration approved' });
    fireEvent.click(within(screen.getByRole('heading', { name: 'Registration approved' }).closest('article')).getByRole('button', { name: 'Edit' }));
    fireEvent.change(screen.getByPlaceholderText('Subject'), { target: { value: 'Updated paused email' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    await waitFor(() => expect(fetchApiMock).toHaveBeenCalledWith('/api/travel/email-automation/templates/1', expect.objectContaining({ method: 'PUT' })));
    const [, options] = fetchApiMock.mock.calls.find(([url, request]) => url === '/api/travel/email-automation/templates/1' && request?.method === 'PUT');
    expect(JSON.parse(options.body)).not.toHaveProperty('isActive');
    expect(within(screen.getByRole('heading', { name: 'Registration approved' }).closest('article')).getByText('Paused')).toBeInTheDocument();
    expect(screen.getByTestId('current-route')).toHaveTextContent('/travel/email-automation');
  });


});
