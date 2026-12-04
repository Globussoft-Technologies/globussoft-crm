import { describe, it, expect, vi, beforeEach } from 'vitest';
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

beforeEach(() => {
  fetchApiMock.mockReset();
  notify.error.mockReset();
  notify.info.mockReset();
  notify.success.mockReset();
  notify.confirm.mockReset();
  notify.confirm.mockResolvedValue(true);
});

describe('Wellness WhatsApp template library', () => {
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
    const campaignPicker = screen.getByLabelText('WhatsApp campaign');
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
    expect(screen.getByText('Create a WhatsApp campaign first; it will appear here automatically.')).toBeInTheDocument();

    campaignRows = [{ id: 41, name: 'Spring skin-care follow-up', channel: 'WHATSAPP' }];
    window.dispatchEvent(new Event('crm:whatsapp-campaigns-updated'));
    expect(await within(screen.getByRole('dialog')).findByRole('option', { name: 'Spring skin-care follow-up' })).toBeInTheDocument();
  });

  it('submits new templates with a dynamic campaign category and Meta fields', async () => {
    setupApi();
    renderWellnessPage();
    fireEvent.click(await screen.findByRole('button', { name: 'Create template' }));
    fireEvent.change(within(screen.getByRole('dialog')).getByLabelText('Purpose'), { target: { value: 'CAMPAIGN' } });
    fireEvent.change(screen.getByLabelText('WhatsApp campaign'), { target: { value: 'campaign:31' } });
    fireEvent.change(screen.getByLabelText('Template name'), { target: { value: 'winter_follow_up' } });
    fireEvent.change(screen.getByLabelText('Message body'), { target: { value: 'Hello {{1}}, enjoy your wellness visit.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add button' }));
    fireEvent.change(screen.getByLabelText('Button text'), { target: { value: 'Book now' } });
    fireEvent.click(screen.getByRole('button', { name: /submit for approval/i }));

    await waitFor(() => expect(fetchApiMock).toHaveBeenCalledWith('/api/whatsapp/templates', expect.objectContaining({ method: 'POST' })));
    const submission = fetchApiMock.mock.calls.find(([url, options]) => url === '/api/whatsapp/templates' && options?.method === 'POST');
    expect(JSON.parse(submission[1].body)).toMatchObject({
      name: 'winter_follow_up',
      purpose: 'CAMPAIGN',
      purposeCategoryKey: 'campaign:31',
      category: 'MARKETING',
      buttons: [{ type: 'QUICK_REPLY', text: 'Book now' }],
    });
    expect(notify.success).toHaveBeenCalledWith('Template submitted to Meta for approval.');
  });

  it('offers all seven automation categories when reclassifying a template', async () => {
    setupApi();
    renderWellnessPage();
    fireEvent.click(await screen.findByRole('button', { name: 'Edit category for service_follow_up' }));
    const categoryPicker = screen.getByLabelText('Automation category');
    expect(within(categoryPicker).getAllByRole('option')).toHaveLength(8);
    expect(within(categoryPicker).getByRole('option', { name: 'Booking confirmation' })).toBeInTheDocument();
    expect(within(categoryPicker).getByRole('option', { name: 'Membership expiry' })).toBeInTheDocument();
    expect(screen.getByText(/submitted Meta message stays unchanged/i)).toBeInTheDocument();
  });
});
