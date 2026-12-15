import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

const fetchApiMock = vi.fn();
vi.mock('../utils/api', () => ({ fetchApi: (...args) => fetchApiMock(...args) }));

const notify = {
  error: vi.fn(),
  info: vi.fn(),
  success: vi.fn(),
  confirm: vi.fn().mockResolvedValue(true),
};
vi.mock('../utils/notify', () => ({ useNotify: () => notify }));

import WhatsAppTemplates from '../pages/wellness/WhatsAppTemplates';

const TEMPLATES = [
  {
    id: 11,
    name: 'service_follow_up',
    language: 'en_US',
    category: 'UTILITY',
    purpose: 'AUTOMATION',
    purposeCategoryKey: 'serviceReminder',
    purposeCategoryName: 'Service reminder',
    body: 'Hello {{1}}, it is time for your next service.',
    status: 'APPROVED',
    isAvailableForCurrentAccount: true,
    requiresMetaSync: false,
    createdAt: '2026-11-20T10:00:00.000Z',
  },
];

const CAMPAIGNS = [
  { id: 31, name: 'Winter wellness follow-up', channel: 'WHATSAPP', status: 'Draft' },
  { id: 32, name: 'Membership renewal', channel: 'WHATSAPP', status: 'Draft' },
];

function setupApi() {
  fetchApiMock.mockImplementation(async (url, options = {}) => {
    if (url === '/api/whatsapp/templates' && !options.method) return TEMPLATES;
    if (url === '/api/marketing/campaigns?channel=WHATSAPP') return CAMPAIGNS;
    if (url === '/api/whatsapp/templates' && options.method === 'POST') return { id: 50, status: 'PENDING' };
    if (/^\/api\/whatsapp\/templates\/\d+$/.test(url) && options.method === 'PUT') return { ...TEMPLATES[0], ...JSON.parse(options.body) };
    throw new Error(`Unexpected API request ${options.method || 'GET'} ${url}`);
  });
}

function renderWellnessPage() {
  return render(<MemoryRouter initialEntries={['/wellness/whatsapp/templates']}><WhatsAppTemplates /></MemoryRouter>);
}

// jsdom does not implement the native dialog methods.
beforeAll(() => {
  HTMLDialogElement.prototype.showModal = function () { this.open = true; };
  HTMLDialogElement.prototype.close = function () { this.open = false; };
});
afterAll(() => {
  delete HTMLDialogElement.prototype.showModal;
  delete HTMLDialogElement.prototype.close;
});

beforeEach(() => {
  fetchApiMock.mockReset();
  notify.error.mockReset();
  notify.info.mockReset();
  notify.success.mockReset();
  notify.confirm.mockReset();
  notify.confirm.mockResolvedValue(true);
});

describe('Wellness WhatsApp template library', () => {
  it('previews the selected header image and releases it when the header changes', async () => {
    const create = vi.fn(() => 'blob:sample-header');
    const revoke = vi.fn();
    class PreviewURL extends URL {
      static createObjectURL = create;
      static revokeObjectURL = revoke;
    }
    vi.stubGlobal('URL', PreviewURL);
    try {
      setupApi();
      renderWellnessPage();
      fireEvent.click(await screen.findByRole('button', { name: 'Create template' }));
      const format = screen.getByLabelText('Header format');
      fireEvent.change(format, { target: { value: 'IMAGE' } });
      const file = new File(['sample'], 'birthday.png', { type: 'image/png' });
      fireEvent.change(screen.getByLabelText(/Upload sample/i), { target: { files: [file] } });
      expect(create).toHaveBeenCalledWith(file);
      expect(screen.getByRole('img', { name: 'Header preview: birthday.png' })).toHaveAttribute('src', 'blob:sample-header');
      fireEvent.change(format, { target: { value: 'TEXT' } });
      expect(screen.queryByRole('img', { name: /Header preview/ })).toBeNull();
      expect(revoke).toHaveBeenCalledWith('blob:sample-header');
    } finally { vi.unstubAllGlobals(); }
  });
  it('offers a matching file picker for each media header', async () => {
    setupApi();
    renderWellnessPage();
    fireEvent.click(await screen.findByRole('button', { name: 'Create template' }));
    for (const [format, accept] of [['IMAGE', 'image/jpeg,image/png'], ['VIDEO', 'video/mp4'], ['DOCUMENT', 'application/pdf']]) {
      fireEvent.change(screen.getByLabelText('Header format'), { target: { value: format } });
      const picker = screen.getByLabelText(/Upload sample/i);
      expect(picker).toHaveAttribute('type', 'file');
      expect(picker).toHaveAttribute('accept', accept);
    }
  });
  it('expands the saved message including the full body, header, footer and buttons', async () => {
    const body = 'A long reminder for {{1}}. '.repeat(6).trim();
    fetchApiMock.mockImplementation(async url => url === '/api/whatsapp/templates' ? [{
      ...TEMPLATES[0], body, headerType: 'TEXT', headerContent: 'Visit reminder',
      footer: 'See you soon', buttons: JSON.stringify([{ type: 'QUICK_REPLY', text: 'Confirm' }]),
    }] : CAMPAIGNS);
    renderWellnessPage();
    const toggle = await screen.findByRole('button', { name: 'Preview service_follow_up' });
    fireEvent.click(toggle);
    const preview = within(screen.getByLabelText('Template preview'));
    for (const text of ['Visit reminder', body, 'See you soon', 'Confirm']) {
      expect(preview.getByText(text)).toBeVisible();
    }
    fireEvent.click(toggle);
    expect(screen.queryByLabelText('Template preview')).toBeNull();
  });

  it('marks saved approvals that need verification against the active Meta account', async () => {
    fetchApiMock.mockImplementation(async (url) => {
      if (url === '/api/whatsapp/templates') return [{
        ...TEMPLATES[0],
        isAvailableForCurrentAccount: false,
        requiresMetaSync: true,
      }];
      if (url === '/api/marketing/campaigns?channel=WHATSAPP') return CAMPAIGNS;
      throw new Error(`Unexpected API request ${url}`);
    });

    renderWellnessPage();

    expect(await screen.findByText('Sync required')).toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent(/saved approval needs verification/i);
    expect(screen.getByText(/sync from meta to confirm their names, languages, and approval status/i)).toBeInTheDocument();
  });

  it('loads campaign categories dynamically and shows template purpose separately from Meta status', async () => {
    setupApi();
    renderWellnessPage();

    expect(await screen.findByRole('heading', { name: 'WhatsApp templates' })).toBeInTheDocument();
    expect(screen.getByText('service_follow_up')).toBeInTheDocument();
    expect(screen.getAllByText('Service reminder')[0]).toBeInTheDocument();
    expect(screen.getAllByText('Approved')[0]).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Create template' }));
    fireEvent.change(within(screen.getByRole('dialog')).getByLabelText('Purpose'), { target: { value: 'CAMPAIGN' } });
    fireEvent.focus(screen.getByRole('combobox', { name: 'Campaign category' }));
    const campaignPicker = within(screen.getByRole('dialog')).getByRole('listbox');
    expect(within(campaignPicker).getByRole('option', { name: 'Winter wellness follow-up' })).toBeInTheDocument();
    expect(within(campaignPicker).getByRole('option', { name: 'Membership renewal' })).toBeInTheDocument();
    expect(screen.queryByText(/ZAP/i)).not.toBeInTheDocument();
  });

  it('adds newly created WhatsApp campaigns to the category choices while the page is open', async () => {
    let campaignRows = [];
    fetchApiMock.mockImplementation(async (url) => {
      if (url === '/api/whatsapp/templates') return TEMPLATES;
      if (url === '/api/marketing/campaigns?channel=WHATSAPP') return campaignRows;
      throw new Error(`Unexpected API request ${url}`);
    });
    renderWellnessPage();
    fireEvent.click(await screen.findByRole('button', { name: 'Create template' }));
    fireEvent.change(within(screen.getByRole('dialog')).getByLabelText('Purpose'), { target: { value: 'CAMPAIGN' } });
    fireEvent.focus(screen.getByRole('combobox', { name: 'Campaign category' }));
    const picker = within(screen.getByRole('dialog')).getByRole('listbox');
    expect(within(picker).getAllByRole('option').map((option) => option.textContent)).toEqual([
      'Announcement', 'Inactive Customer', 'Internal', 'Prepaid',
      'Promotion – General', 'Promotion – Services', 'Referral', 'Reminders', 'Special Occasion',
    ]);

    campaignRows = [{ id: 41, name: 'Spring skin-care follow-up', channel: 'WHATSAPP' }];
    window.dispatchEvent(new Event('crm:whatsapp-campaigns-updated'));
    expect(await within(screen.getByRole('dialog')).findByRole('option', { name: 'Spring skin-care follow-up' })).toBeInTheDocument();
  });

  it('submits new templates with a reusable campaign category and Meta fields', async () => {
    setupApi();
    renderWellnessPage();
    fireEvent.click(await screen.findByRole('button', { name: 'Create template' }));
    fireEvent.change(within(screen.getByRole('dialog')).getByLabelText('Purpose'), { target: { value: 'CAMPAIGN' } });
    const picker = screen.getByRole('combobox', { name: 'Campaign category' });
    fireEvent.change(picker, { target: { value: 'general' } });
    expect(within(screen.getByRole('listbox')).getAllByRole('option')).toHaveLength(1);
    fireEvent.keyDown(picker, { key: 'Enter' });
    fireEvent.change(screen.getByLabelText('Template name'), { target: { value: 'winter_follow_up' } });
    fireEvent.change(screen.getByLabelText('Message body'), { target: { value: 'Hello {{1}}, enjoy your wellness visit.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add button' }));
    fireEvent.click(screen.getByRole('button', { name: /Quick reply.*total limit/i }));
    fireEvent.change(screen.getByLabelText('Button text'), { target: { value: 'Book now' } });
    fireEvent.click(screen.getByRole('button', { name: /submit for approval/i }));

    await waitFor(() => expect(fetchApiMock).toHaveBeenCalledWith('/api/whatsapp/templates', expect.objectContaining({ method: 'POST' })));
    const submission = fetchApiMock.mock.calls.find(([url, options]) => url === '/api/whatsapp/templates' && options?.method === 'POST');
    expect(JSON.parse(submission[1].body)).toMatchObject({
      name: 'winter_follow_up',
      purpose: 'CAMPAIGN',
      purposeCategoryKey: 'campaign:promotion-general',
      category: 'MARKETING',
      buttons: [{ type: 'QUICK_REPLY', text: 'Book now' }],
    });
    expect(notify.success).toHaveBeenCalledWith('Template submitted to Meta for approval.');
  });

  it('enforces website and phone limits and releases a slot when an action is removed', async () => {
    setupApi();
    renderWellnessPage();
    fireEvent.click(await screen.findByRole('button', { name: 'Create template' }));
    const openMenu = () => fireEvent.click(screen.getByRole('button', { name: 'Add button' }));
    const website = () => screen.getByRole('button', { name: /visit website.*maximum/i });
    openMenu();
    fireEvent.click(website());
    openMenu();
    fireEvent.click(website());
    openMenu();
    expect(website()).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: /call phone number.*maximum/i }));
    const actions = within(screen.getByRole('list', { name: 'Message actions' }));
    expect(actions.getAllByText('Visit website')).toHaveLength(2);
    expect(actions.getByText('Call phone number')).toBeInTheDocument();
    fireEvent.change(screen.getAllByLabelText('Button text')[0], { target: { value: 'Book online' } });
    expect(actions.getByText('Book online')).toBeInTheDocument();
    expect(screen.getAllByLabelText('Website URL')).toHaveLength(2);
    expect(screen.getByLabelText('Phone number')).toBeRequired();
    openMenu();
    expect(screen.getByRole('button', { name: /call phone number.*maximum/i })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: 'Remove button 1' }));
    expect(website()).toBeEnabled();
  });

  it('suggests a Meta category and keeps an explicit choice when editing the draft', async () => {
    setupApi();
    renderWellnessPage();
    fireEvent.click(await screen.findByRole('button', { name: 'Create template' }));
    const help = screen.getByRole('button', { name: 'Meta template category help' });
    fireEvent.focus(help);
    expect(within(screen.getByRole('dialog')).getByRole('tooltip')).toHaveTextContent('one-time verification codes');
    fireEvent.keyDown(help, { key: 'Escape' });
    expect(screen.queryByRole('tooltip')).toBeNull();
    const automation = screen.getByRole('combobox', { name: 'Automation category' });
    const change = () => screen.getByRole('button', { name: 'Change Meta template category' });
    const select = (picker, name) => {
      fireEvent.focus(picker);
      fireEvent.click(within(screen.getByRole('listbox')).getByRole('option', { name }));
    };
    select(automation, 'Service reminder');
    expect(change().parentElement).toHaveTextContent('Marketing');
    select(automation, 'Booking confirmation');
    expect(change().parentElement).toHaveTextContent('Utility');
    fireEvent.click(change());
    select(screen.getByRole('combobox', { name: 'Meta template category' }), 'Authentication');
    select(automation, 'Product reminder');
    expect(change().parentElement).toHaveTextContent('Authentication');
  });

  it('offers appointment, retention and special occasion categories when reclassifying a template', async () => {
    setupApi();
    renderWellnessPage();
    fireEvent.click(await screen.findByRole('button', { name: 'Edit category for service_follow_up' }));
    fireEvent.focus(screen.getByRole('combobox', { name: 'Automation category' }));
    expect(screen.queryByRole('button', { name: 'Change Meta template category' })).toBeNull();
    const categoryPicker = within(screen.getByRole('dialog')).getByRole('listbox');
    expect(within(categoryPicker).getByRole('option', { name: 'Booking confirmation' })).toBeInTheDocument();
    expect(within(categoryPicker).getByRole('option', { name: 'Membership expiry' })).toBeInTheDocument();
    expect(within(categoryPicker).getByRole('option', { name: 'Birthday greeting' })).toBeInTheDocument();
    expect(within(categoryPicker).getByRole('option', { name: 'Anniversary greeting' })).toBeInTheDocument();
    expect(screen.getByText(/submitted Meta message stays unchanged/i)).toBeInTheDocument();
  });
});

it('keeps the actions outside the scrolling fields and dismisses on Escape', async () => {
  setupApi();
  renderWellnessPage();
  const create = await screen.findByRole('button', { name: 'Create template' });
  create.focus();
  fireEvent.click(create);
  const dialog = screen.getByRole('dialog', { name: 'Create a template' });
  const body = within(dialog).getByRole('textbox', { name: 'Message body' });
  const preview = within(dialog).getByLabelText('Template preview');
  expect(within(preview).getByText('Start writing to preview your message.')).toBeInTheDocument();
  fireEvent.change(body, { target: { value: 'Your appointment is confirmed.' } });
  expect(within(preview).getByText('Your appointment is confirmed.')).toBeInTheDocument();
  expect(within(preview).queryByText('Start writing to preview your message.')).toBeNull();
  expect(body.closest('.wa-tpl-scroll')).toBeTruthy();
  expect(within(dialog).getByRole('button', { name: 'Submit for approval' }).closest('.wa-tpl-scroll')).toBeNull();
  fireEvent(dialog, new Event('cancel', { cancelable: true }));
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(create).toHaveFocus();
});
