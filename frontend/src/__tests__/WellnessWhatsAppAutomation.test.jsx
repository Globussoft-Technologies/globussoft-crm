import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

const fetchApiMock = vi.fn();
vi.mock('../utils/api', () => ({ fetchApi: (...args) => fetchApiMock(...args) }));

const notifyObj = { error: vi.fn(), success: vi.fn(), info: vi.fn() };
vi.mock('../utils/notify', () => ({ useNotify: () => notifyObj }));

import WellnessWhatsAppAutomation from '../pages/wellness/WhatsAppAutomation';

const SETTINGS = {
  serviceReminder: { enabled: false, daysAfterService: 30, templateId: null },
  productReminder: { enabled: false, daysAfterPurchase: 30, templateId: null },
  bookingConfirmation: {
    customer: { enabled: false, templateId: null },
    owner: { enabled: false, recipientPhone: '', templateId: null },
  },
  cancellation: {
    customer: { enabled: false, templateId: null },
    owner: { enabled: false, recipientPhone: '', templateId: null },
  },
  bookingCompleted: {
    customer: { enabled: false, templateId: null },
    owner: { enabled: false, recipientPhone: '', templateId: null },
  },
  packageExpiry: { enabled: false, daysBeforeExpiry: 7, templateId: null },
  membershipExpiry: { enabled: false, daysBeforeExpiry: 7, templateId: null },
};

const TEMPLATES = [
  { id: 51, name: 'appointment_confirmed', language: 'en_US', status: 'APPROVED' },
  { id: 52, name: 'owner_booking_alert', language: 'en_US', status: 'APPROVED' },
  { id: 53, name: 'still_pending', language: 'en_US', status: 'PENDING' },
];

function prepareApi(settings = SETTINGS) {
  fetchApiMock.mockImplementation(async (url, options = {}) => {
    if (url === '/api/wellness/whatsapp-automations' && !options.method) return { settings };
    if (url === '/api/whatsapp/templates') return TEMPLATES;
    if (url === '/api/wellness/whatsapp-automations' && options.method === 'PUT') {
      return { settings: JSON.parse(options.body).settings };
    }
    throw new Error(`Unexpected API request: ${url}`);
  });
}

function renderPage() {
  return render(<MemoryRouter><WellnessWhatsAppAutomation /></MemoryRouter>);
}

beforeEach(() => {
  fetchApiMock.mockReset();
  notifyObj.error.mockReset();
  notifyObj.success.mockReset();
  notifyObj.info.mockReset();
});

describe('Wellness WhatsApp automations', () => {
  it('shows the seven clinic automations and approved-template workflow', async () => {
    prepareApi();
    renderPage();

    expect(await screen.findByRole('heading', { name: 'Patient messaging automations' })).toBeInTheDocument();
    for (const title of [
      'Booking confirmation', 'Booking cancellation', 'Booking completed',
      'Service reminder', 'Product reminder', 'Package expiry', 'Membership expiry',
    ]) {
      expect(screen.getByRole('heading', { name: title })).toBeInTheDocument();
    }
    expect(screen.getByText('2 approved templates available')).toBeInTheDocument();
    expect(screen.queryByText(/ZAP/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/create sequence|react flow/i)).not.toBeInTheDocument();
  });

  it('configures patient and owner booking messages with separate templates and owner phone', async () => {
    prepareApi();
    renderPage();
    fireEvent.click(await screen.findByRole('button', { name: 'Configure Booking confirmation' }));

    const dialog = screen.getByRole('dialog');
    expect(within(dialog).getByText(/online bookings and when a new patient is added manually/i)).toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole('switch', { name: 'Send to patient' }));
    fireEvent.change(within(dialog).getAllByLabelText('Patient message template')[0], { target: { value: '51' } });
    fireEvent.click(within(dialog).getByRole('switch', { name: 'Send to clinic owner' }));
    fireEvent.change(within(dialog).getByLabelText('Owner recipient number'), { target: { value: '+91 98765 43210' } });
    fireEvent.change(within(dialog).getAllByLabelText('Owner message template')[0], { target: { value: '52' } });
    fireEvent.click(within(dialog).getByRole('button', { name: /save settings/i }));

    await waitFor(() => expect(fetchApiMock).toHaveBeenCalledWith('/api/wellness/whatsapp-automations', expect.objectContaining({ method: 'PUT' })));
    const saveCall = fetchApiMock.mock.calls.find(([url, options]) => url.endsWith('whatsapp-automations') && options?.method === 'PUT');
    const saved = JSON.parse(saveCall[1].body).settings.bookingConfirmation;
    expect(saved.customer).toMatchObject({ enabled: true, templateId: 51 });
    expect(saved.owner).toMatchObject({ enabled: true, recipientPhone: '+91 98765 43210', templateId: 52 });
    expect(await screen.findByText('Booking confirmation')).toBeInTheDocument();
    expect(notifyObj.success).toHaveBeenCalledWith('Automation settings saved.');
  });

  it('configures cancellation messages for both the patient and clinic owner', async () => {
    prepareApi();
    renderPage();
    fireEvent.click(await screen.findByRole('button', { name: 'Configure Booking cancellation' }));

    const dialog = screen.getByRole('dialog');
    expect(within(dialog).getByText(/previously booked appointment is cancelled/i)).toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole('switch', { name: 'Send to patient' }));
    fireEvent.change(within(dialog).getByLabelText('Patient message template'), { target: { value: '51' } });
    fireEvent.click(within(dialog).getByRole('switch', { name: 'Send to clinic owner' }));
    fireEvent.change(within(dialog).getByLabelText('Owner recipient number'), { target: { value: '+91 98765 43210' } });
    fireEvent.change(within(dialog).getByLabelText('Owner message template'), { target: { value: '52' } });
    fireEvent.click(within(dialog).getByRole('button', { name: /save settings/i }));

    await waitFor(() => expect(fetchApiMock).toHaveBeenCalledWith('/api/wellness/whatsapp-automations', expect.objectContaining({ method: 'PUT' })));
    const saveCall = fetchApiMock.mock.calls.find(([url, options]) => url.endsWith('whatsapp-automations') && options?.method === 'PUT');
    expect(JSON.parse(saveCall[1].body).settings.cancellation).toEqual({
      customer: { enabled: true, templateId: 51 },
      owner: { enabled: true, recipientPhone: '+91 98765 43210', templateId: 52 },
    });
  });

  it('loads legacy cancellation settings as a patient notification while leaving owner notification off', async () => {
    prepareApi({ ...SETTINGS, cancellation: { enabled: true, templateId: 51 } });
    renderPage();
    fireEvent.click(await screen.findByRole('button', { name: 'Configure Booking cancellation' }));

    const dialog = screen.getByRole('dialog');
    expect(within(dialog).getByRole('switch', { name: 'Send to patient' })).toBeChecked();
    expect(within(dialog).getByRole('switch', { name: 'Send to clinic owner' })).not.toBeChecked();
    expect(within(dialog).getByLabelText('Patient message template')).toHaveValue('51');
  });

  it('enables and persists a configured automation from its card switch', async () => {
    prepareApi({ ...SETTINGS, serviceReminder: { enabled: false, daysAfterService: 21, templateId: 51 } });
    renderPage();
    fireEvent.click(await screen.findByRole('switch', { name: 'Enable Service reminder' }));

    await waitFor(() => expect(fetchApiMock).toHaveBeenCalledWith('/api/wellness/whatsapp-automations', expect.objectContaining({ method: 'PUT' })));
    const saveCall = fetchApiMock.mock.calls.find(([url, options]) => url.endsWith('whatsapp-automations') && options?.method === 'PUT');
    expect(JSON.parse(saveCall[1].body).settings.serviceReminder).toMatchObject({ enabled: true, daysAfterService: 21, templateId: 51 });
  });
});
