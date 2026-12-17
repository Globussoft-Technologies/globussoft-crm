import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

const fetchApiMock = vi.fn();
vi.mock('../utils/api', () => ({ fetchApi: (...args) => fetchApiMock(...args) }));
vi.mock('../hooks/usePermissions', () => ({
  usePermissions: () => ({
    isReady: true,
    hasPermission: (module, action) => (
      module === 'wellness_whatsapp_automations' && ['read', 'write'].includes(action)
    ) || (module === 'whatsapp' && action === 'read'),
  }),
}));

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

function prepareApi(settings = SETTINGS, category = 'bookingConfirmation', organizationTimezone = 'Asia/Kolkata') {
  fetchApiMock.mockImplementation(async (url, options = {}) => {
    if (url === '/api/wellness/whatsapp-automations' && !options.method) return { settings, organizationTimezone };
    if (url === '/api/wellness/whatsapp-automations/catalogue/serviceReminder') return [
      { id: 11, name: 'Haircut', serviceCategory: { name: 'Hair' } },
      { id: 12, name: 'Facial', category: 'Skin' },
    ];
    if (url === '/api/whatsapp/templates') return [
      ...TEMPLATES.map(t => ({ ...t, purpose: 'AUTOMATION', purposeCategoryKey: category })),
      { id: 54, name: 'different_category', status: 'APPROVED', purpose: 'AUTOMATION', purposeCategoryKey: 'productReminder' },
      { id: 55, name: 'campaign_only', status: 'APPROVED', purpose: 'CAMPAIGN', purposeCategoryKey: category },
    ];
    if (url === '/api/wellness/whatsapp-automations' && options.method === 'PUT') {
      return { settings: JSON.parse(options.body).settings };
    }
    throw new Error(`Unexpected API request: ${url}`);
  });
}

function renderPage() {
  return render(<MemoryRouter><WellnessWhatsAppAutomation /></MemoryRouter>);
}

it('saves patient and fixed values for the selected birthday template', async () => {
  prepareApi(SETTINGS, 'birthday');
  const api = fetchApiMock.getMockImplementation();
  fetchApiMock.mockImplementation(async (url, options) => {
    const result = await api(url, options);
    if (url === '/api/whatsapp/templates') result[0].automationFields = {
      inputs: [{ key: 'body1', label: 'Body {{1}}', type: 'text' }, { key: 'body2', label: 'Body {{2}}', type: 'text' }],
      sources: [{ key: 'patient.name', label: 'Patient name' }],
    };
    return result;
  });
  renderPage();
  fireEvent.click(await screen.findByRole('switch', { name: 'Enable Birthday' }));
  const editor = within(screen.getByRole('dialog'));
  fireEvent.change(editor.getByLabelText('WhatsApp template'), { target: { value: '51' } });
  fireEvent.change(editor.getByLabelText('Body {{1}}'), { target: { value: 'patient.name' } });
  fireEvent.change(editor.getByLabelText('Body {{2}}'), { target: { value: 'text' } });
  fireEvent.change(editor.getByLabelText('Body {{2}} value'), { target: { value: 'Happy birthday!' } });
  fireEvent.click(editor.getByRole('button', { name: /save settings/i }));
  await screen.findByRole('switch', { name: 'Pause Birthday' });
  const [, request] = fetchApiMock.mock.calls.find(([, options]) => options?.method === 'PUT');
  expect(JSON.parse(request.body).settings.birthday.bindings).toEqual({
    body1: { source: 'patient.name', value: '' }, body2: { source: 'text', value: 'Happy birthday!' },
  });
});

it.each([
  ['Birthday', 'before', 5],
  ['Anniversary', 'after', 2],
  ['Birthday', 'on', 0],
])('enables %s messages %s the date with an approved template', async (title, timing, days) => {
  prepareApi(SETTINGS, title.toLowerCase());
  renderPage();
  fireEvent.click(await screen.findByRole('switch', { name: 'Enable ' + title }));
  const editor = within(screen.getByRole('dialog'));
  expect(editor.getByRole('switch', { name: 'Send to patient' })).toBeChecked();
  expect(editor.queryByRole('switch', { name: /owner/i })).toBeNull();
  expect(editor.getByRole('button', { name: /save settings/i })).toBeDisabled();
  expect(editor.queryByRole('option', { name: /still_pending/ })).toBeNull();
  fireEvent.change(editor.getByLabelText('WhatsApp template'), { target: { value: '52' } });
  fireEvent.change(editor.getByLabelText('Send time (Asia/Kolkata)'), { target: { value: '17:15' } });
  fireEvent.change(editor.getByLabelText('Send message'), { target: { value: timing } });
  if (days) fireEvent.change(editor.getByLabelText('Number of days'), { target: { value: String(days) } });
  fireEvent.click(editor.getByRole('button', { name: /save settings/i }));
  expect(await screen.findByRole('switch', { name: 'Pause ' + title })).toBeChecked();
  const [, options] = fetchApiMock.mock.calls.find(([, opts]) => opts?.method === 'PUT');
  expect(JSON.parse(options.body).settings).toEqual({
    [title.toLowerCase()]: { enabled: true, templateId: 52, timing, days, sendTime: '17:15' },
  });
});

it('uses the saved organization timezone for appointment, occasion, and retention send times', async () => {
  prepareApi(SETTINGS, 'bookingReminder', 'Europe/London');
  renderPage();

  fireEvent.click(await screen.findByRole('button', { name: 'Configure Upcoming booking reminder' }));
  let dialog = within(screen.getByRole('dialog'));
  expect(dialog.getByLabelText('Send time (Europe/London)')).toBeInTheDocument();
  fireEvent.click(dialog.getByRole('button', { name: 'Close settings' }));

  fireEvent.click(screen.getByRole('button', { name: 'Configure Birthday' }));
  dialog = within(screen.getByRole('dialog'));
  expect(dialog.getByLabelText('Send time (Europe/London)')).toBeInTheDocument();
  fireEvent.click(dialog.getByRole('button', { name: 'Close settings' }));

  fireEvent.click(screen.getByRole('button', { name: 'Add reminder for Service reminder' }));
  expect(within(screen.getByRole('dialog')).getByLabelText('Send time (Europe/London)')).toBeInTheDocument();
});

it('pages through eligible patients and retries a failed page', async () => {
  prepareApi();
  const original = fetchApiMock.getMockImplementation();
  let fail = true;
  fetchApiMock.mockImplementation(async (url, options) => {
    const path = '/api/wellness/whatsapp-automations/occasions/anniversary/patients';
    if (!url.startsWith(path)) return original(url, options);
    const params = new URL(url, 'http://localhost').searchParams;
    const page = params.get('page');
    if (params.get('q') === 'Missing' && page === '1') return { total: 0, patients: [] };
    if (page === '2' && fail) { fail = false; throw new Error('Request failed'); }
    return { total: 21, patients: [{ id: Number(page), name: 'Patient ' + page, date: '2000-01-02' }] };
  });
  renderPage();
  fireEvent.click(await screen.findByRole('button', { name: 'View eligible patients for Anniversary' }));
  expect(await screen.findByText('Patient 1')).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: 'Next' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('Request failed');
  fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
  expect(await screen.findByText('Patient 2')).toBeVisible();
  expect(screen.getByRole('button', { name: 'Next' })).toBeDisabled();
  const search = screen.getByRole('searchbox', { name: 'Search eligible patients by name' });
  fireEvent.change(search, { target: { value: 'Missing' } });
  expect(await screen.findByText('No patients match your search.')).toBeVisible();
  fireEvent.change(search, { target: { value: '' } });
  expect(await screen.findByText('Patient 1')).toBeVisible();
});

beforeEach(() => {
  fetchApiMock.mockReset();
  notifyObj.error.mockReset();
  notifyObj.success.mockReset();
  notifyObj.info.mockReset();
});

describe('Wellness WhatsApp automations', () => {
  it('shows the clinic automations and approved-template workflow', async () => {
    prepareApi();
    renderPage();

    expect(await screen.findByRole('heading', { name: 'Patient messaging automations' })).toBeInTheDocument();
    for (const title of [
      'Booking confirmation', 'Booking cancellation', 'Booking completed', 'Upcoming booking reminder',
      'Service reminder', 'Product reminder', 'Package expiry', 'Membership expiry',
      'Birthday', 'Anniversary',
    ]) {
      expect(screen.getByRole('heading', { name: title })).toBeInTheDocument();
    }
    expect(screen.getByText('3 approved templates available')).toBeInTheDocument();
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
    const choices = within(within(dialog).getAllByLabelText('Patient message template')[0]).getAllByRole('option');
    expect(choices.map(option => option.value)).toEqual(['', '51', '52']);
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
    prepareApi(SETTINGS, 'cancellation');
    renderPage();
    fireEvent.click(await screen.findByRole('button', { name: 'Configure Booking cancellation' }));

    const dialog = screen.getByRole('dialog');
    expect(within(dialog).getByText(/when the patient cancels, the clinic owner is notified/i)).toBeInTheDocument();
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
    prepareApi({ ...SETTINGS, cancellation: { enabled: true, templateId: 51 } }, 'cancellation');
    renderPage();
    fireEvent.click(await screen.findByRole('button', { name: 'Configure Booking cancellation' }));

    const dialog = screen.getByRole('dialog');
    expect(within(dialog).getByRole('switch', { name: 'Send to patient' })).toBeChecked();
    expect(within(dialog).getByRole('switch', { name: 'Send to clinic owner' })).not.toBeChecked();
    expect(within(dialog).getByLabelText('Patient message template')).toHaveValue('51');
  });

  it('enables and persists a configured automation from its card switch', async () => {
    prepareApi({ ...SETTINGS, serviceReminder: { enabled: false, daysAfterService: 21, templateId: 51 } }, 'serviceReminder');
    renderPage();
    fireEvent.click(await screen.findByRole('switch', { name: 'Enable Service reminder' }));

    await waitFor(() => expect(fetchApiMock).toHaveBeenCalledWith('/api/wellness/whatsapp-automations', expect.objectContaining({ method: 'PUT' })));
    const saveCall = fetchApiMock.mock.calls.find(([url, options]) => url.endsWith('whatsapp-automations') && options?.method === 'PUT');
    expect(JSON.parse(saveCall[1].body).settings.serviceReminder).toMatchObject({ enabled: true, daysAfterService: 21, templateId: 51 });
  });
});

it('shows four add buttons and saves a targeted reminder alongside the existing rule', async () => {
  prepareApi({ ...SETTINGS, serviceReminder: { enabled: true, daysAfterService: 20, templateId: 51 } }, 'serviceReminder');
  renderPage();
  expect(await screen.findAllByRole('button', { name: /^Add reminder for/ })).toHaveLength(4);
  fireEvent.click(screen.getByRole('button', { name: 'Add reminder for Service reminder' }));
  fireEvent.change(screen.getByLabelText('Reminder name'), { target: { value: 'Haircare' } });
  fireEvent.change(screen.getByRole('combobox', { name: 'WhatsApp template' }), { target: { value: 'owner' } });
  expect(screen.queryByRole('option', { name: /appointment_confirmed/ })).toBeNull();
  fireEvent.click(screen.getByRole('option', { name: /owner_booking_alert/ }));
  fireEvent.click(screen.getByText('Select services'));
  const category = await screen.findByRole('combobox', { name: 'Category' });
  fireEvent.change(category, { target: { value: 'Skin' } });
  expect(screen.queryByRole('checkbox', { name: /Haircut/ })).toBeNull();
  fireEvent.click(await screen.findByRole('checkbox', { name: /Facial/ }));
  fireEvent.click(screen.getByRole('button', { name: 'Apply' }));
  fireEvent.click(screen.getByLabelText('Enable reminder'));
  fireEvent.click(screen.getByRole('button', { name: 'Save reminder' }));
  await screen.findByText('Haircare');
  const call = fetchApiMock.mock.calls.find(([, opts]) => opts?.method === 'PUT');
  expect(JSON.parse(call[1].body).settings.serviceReminder.rules).toEqual([
    expect.objectContaining({ id: 'legacy', days: 20, templateId: 51, itemIds: null, enabled: true }),
    expect.objectContaining({ name: 'Haircare', templateId: 52, itemIds: [11], enabled: true }),
  ]);
});
it.each([
  ['Product reminder', 'productReminder', 'products'],
  ['Package expiry', 'packageExpiry', 'packages'],
  ['Membership expiry', 'membershipExpiry', 'memberships'],
])('opens the %s catalogue and discards unapplied changes', async (title, key, label) => {
  prepareApi();
  const original = fetchApiMock.getMockImplementation();
  const path = '/api/wellness/whatsapp-automations/catalogue/' + key;
  fetchApiMock.mockImplementation((url, options) => url === path ? Promise.resolve([
    { id: 1, name: 'First', price: 20 }, { id: 2, name: 'Second', price: 30 },
  ]) : original(url, options));
  renderPage();
  fireEvent.click(await screen.findByRole('button', { name: 'Add reminder for ' + title }));
  fireEvent.click(screen.getByRole('button', { name: 'Select ' + label }));
  fireEvent.click(await screen.findByRole('checkbox', { name: /First/ }));
  fireEvent.click(screen.getByRole('button', { name: 'Selected ' + label }));
  expect(screen.queryByRole('checkbox', { name: /First/ })).toBeNull();
  expect(screen.getByRole('checkbox', { name: /Second/ })).toBeChecked();
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
  expect(within(screen.getByRole('dialog')).getByText('All ' + label)).toBeInTheDocument();
  expect(fetchApiMock.mock.calls.some(([, options]) => options?.method === 'PUT')).toBe(false);
});

it('pauses a named reminder and deletes only the confirmed rule', async () => {
  const rule = { id: 'facial', name: 'Facial', days: 30, templateId: 51, itemIds: null, enabled: true };
  prepareApi({ ...SETTINGS, serviceReminder: { ...SETTINGS.serviceReminder, enabled: true, rules: [
    rule, { ...rule, id: 'hair', name: 'Hair' },
  ] } }, 'serviceReminder');
  renderPage();
  fireEvent.click(await screen.findByRole('button', { name: 'Configure Service reminder' }));
  fireEvent.click(screen.getByRole('switch', { name: 'Enable Facial' }));
  await waitFor(() => expect(screen.getByRole('switch', { name: 'Enable Facial' })).not.toBeChecked());
  fireEvent.click(screen.getByRole('button', { name: 'Delete Facial' }));
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
  expect(screen.getByText('Facial')).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: 'Delete Facial' }));
  fireEvent.click(screen.getByRole('button', { name: 'Confirm delete' }));
  await waitFor(() => expect(screen.queryByText('Facial')).toBeNull());
  expect(screen.getByRole('switch', { name: 'Enable Hair' })).toBeChecked();
});

it('uses the active reminders to show the master state and pauses the entire tile in one save', async () => {
  const rules = [true, false, true].map((enabled, index) => ({
    id: String(index), name: 'Reminder ' + index, templateId: 51, days: 7, itemIds: [index + 1], enabled,
  }));
  prepareApi({ ...SETTINGS, serviceReminder: { ...SETTINGS.serviceReminder, enabled: true, rules } }, 'serviceReminder');
  renderPage();
  const master = await screen.findByRole('switch', { name: 'Pause Service reminder' });
  expect(master).toBeChecked();
  expect(screen.getAllByRole('switch')).toHaveLength(10);
  fireEvent.click(master);
  const paused = await screen.findByRole('switch', { name: 'Enable Service reminder' });
  expect(paused).not.toBeChecked();
  const writes = () => fetchApiMock.mock.calls.filter(([, opts]) => opts?.method === 'PUT');
  expect(writes()).toHaveLength(1);
  expect(JSON.parse(writes()[0][1].body).settings.serviceReminder.rules)
    .toEqual(rules.map(rule => ({ ...rule, enabled: false })));
  fireEvent.click(paused);
  expect(await screen.findByRole('switch', { name: 'Pause Service reminder' })).toBeChecked();
  expect(JSON.parse(writes()[1][1].body).settings.serviceReminder.rules)
    .toEqual(rules.map(rule => ({ ...rule, enabled: true })));
});

it('enables an owner-only booking automation without enabling the unconfigured patient branch', async () => {
  prepareApi({ ...SETTINGS, bookingConfirmation: {
    ...SETTINGS.bookingConfirmation, owner: { enabled: false, templateId: 52, recipientPhone: '+919876543210' },
  } });
  renderPage();
  fireEvent.click(await screen.findByRole('switch', { name: 'Enable Booking confirmation' }));
  expect(await screen.findByRole('switch', { name: 'Pause Booking confirmation' })).toBeChecked();
  const [, options] = fetchApiMock.mock.calls.find(([, opts]) => opts?.method === 'PUT');
  expect(JSON.parse(options.body).settings.bookingConfirmation).toMatchObject({
    customer: { enabled: false }, owner: { enabled: true, templateId: 52 },
  });
});
