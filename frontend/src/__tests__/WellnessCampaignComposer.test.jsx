import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import WellnessCampaignComposer from '../pages/wellness/WellnessCampaignComposer';
import { WELLNESS_CAMPAIGN_CATEGORIES } from '../utils/wellnessCampaignCategories';
import { fetchApi } from '../utils/api';

vi.mock('../utils/api', () => ({ fetchApi: vi.fn() }));

const category = WELLNESS_CAMPAIGN_CATEGORIES[0];
const template = {
  id: 19, name: 'clinic_news', status: 'APPROVED', purpose: 'CAMPAIGN',
  purposeCategoryKey: category.key, isAvailableForCurrentAccount: true,
  body: 'Hi {{1}}, join us for {{2}}.', language: 'en_US',
  headerType: 'TEXT', headerContent: 'Clinic news', footer: 'Your wellness team',
  buttons: JSON.stringify([{ type: 'QUICK_REPLY', text: 'Interested' }]),
};
const priya = { name: 'Priya Sharma', phone: '+919111111111', sources: ['patient', 'contact'] };
const arjun = { name: 'Arjun Patel', phone: '+919222222222', sources: ['contact'] };
const audienceUrl = '/api/marketing/wellness-whatsapp/audience';
const postUrl = '/api/marketing/wellness-whatsapp/campaigns';

beforeAll(() => {
  HTMLDialogElement.prototype.showModal = function () { this.open = true; };
  HTMLDialogElement.prototype.close = function () { this.open = false; };
});
afterAll(() => {
  delete HTMLDialogElement.prototype.showModal;
  delete HTMLDialogElement.prototype.close;
});

beforeEach(() => {
  fetchApi.mockReset();
  fetchApi.mockImplementation(async (url) => {
    if (url === '/api/whatsapp/templates') return [
      template,
      { ...template, id: 2, status: 'PENDING' },
      { ...template, id: 3, isAvailableForCurrentAccount: false },
      { ...template, id: 4, purpose: 'AUTOMATION' },
      { ...template, id: 5, purposeCategoryKey: 'campaign:123' },
      { ...template, id: 6, name: 'clinic_photo', headerType: 'IMAGE', headerContent: null, body: 'Our clinic' },
      { ...template, id: 7, body: 'Hi {{first_name}}' },
      { ...template, id: 8, name: 'clinic_link', buttons: '[{"type":"URL","url":"https://example.com/{{1}}"}]' },
    ];
    if (url.startsWith(audienceUrl)) {
      const params = new URL(url, 'https://local.test').searchParams;
      return { items: [params.get('q') || params.get('page') === '2' ? arjun : priya], total: params.get('q') ? 1 : 2, pageSize: 1 };
    }
    if (url === postUrl) return { id: 42 };
    throw new Error('Unexpected request');
  });
});

async function chooseMessage(onSaved = vi.fn()) {
  render(<WellnessCampaignComposer onClose={vi.fn()} onSaved={onSaved} />);
  fireEvent.change(screen.getByLabelText('Campaign name'), { target: { value: 'Clinic open day' } });
  fireEvent.change(screen.getByLabelText('Campaign category'), { target: { value: category.key } });
  const picker = screen.getByLabelText('Approved template');
  await within(picker).findByText(/clinic_news/);
  expect(within(picker).getAllByRole('option')).toHaveLength(4);
  fireEvent.change(picker, { target: { value: '19' } });
  fireEvent.change(screen.getByLabelText('Variable 1'), { target: { value: 'name' } });
  fireEvent.change(screen.getByLabelText('Variable 2'), { target: { value: 'text' } });
  fireEvent.change(screen.getByLabelText('Text for variable 2'), { target: { value: 'Skin care week' } });
  fireEvent.click(screen.getByRole('button', { name: 'Choose audience' }));
}

describe('Wellness campaign composer', () => {
  it('requires the campaign image and submits it with the approved template', async () => {
    render(<WellnessCampaignComposer onClose={vi.fn()} onSaved={vi.fn()} />);
    fireEvent.change(screen.getByLabelText('Campaign name'), { target: { value: 'Clinic photo' } });
    fireEvent.change(screen.getByLabelText('Campaign category'), { target: { value: category.key } });
    await screen.findByRole('option', { name: /clinic_photo/ });
    fireEvent.change(screen.getByLabelText('Approved template'), { target: { value: '6' } });
    expect(screen.getByText('Interested')).toBeVisible();
    expect(screen.getByText('Choose audience')).toBeDisabled();
    const file = new File(['photo'], 'clinic.jpg', { type: 'image/jpeg' });
    fireEvent.change(screen.getByLabelText('Campaign image'), { target: { files: [file] } });
    fireEvent.click(screen.getByText('Choose audience'));
    fireEvent.click(await screen.findByRole('checkbox', { name: /Priya/ }));
    fireEvent.click(screen.getByText('Review campaign'));
    fireEvent.click(screen.getByText('Send now'));
    const request = fetchApi.mock.calls.find(([url]) => url === postUrl);
    expect(request[1].body.get('file')).toBe(file);
    expect(JSON.parse(request[1].body.get('campaign')).templateId).toBe(6);
  });
  it('selects every filtered match across pages and preserves earlier selections', async () => {
    const fallback = fetchApi.getMockImplementation();
    fetchApi.mockImplementation(async (url, options) => {
      if (!url.startsWith(audienceUrl)) return fallback(url, options);
      const params = new URL(url, 'https://local.test').searchParams;
      const items = params.has('all') ? [arjun, priya] : [priya];
      return { items, total: 2, pageSize: 1, filterOptions: { tags: ['VIP'], staff: [{ id: 7, name: 'Dr Mehta' }] } };
    });
    await chooseMessage();
    fireEvent.click(await screen.findByRole('checkbox', { name: /Priya/ }));
    const change = (label, value) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
    fireEvent.click(screen.getByRole('button', { name: 'Filters' }));
    change('Customer group', 'staff');
    expect(screen.getByRole('status')).toHaveTextContent('Choose a staff member');
    change('Staff member', '7');
    change('From date', '2026-04-01');
    change('To date', '2026-04-30');
    change('Gender', 'female');
    change('Customer tag', 'VIP');
    change('Sort by', 'visits');
    change('Sort direction', 'desc');
    const bulk = screen.getByRole('button', { name: /Select all matching/i });
    await waitFor(() => expect(bulk).toBeEnabled());
    fireEvent.click(bulk);
    await screen.findByText('2 selected');
    const bulkUrl = fetchApi.mock.calls.find(([url]) => url.includes('all=1'))[0];
    expect(Object.fromEntries(new URL(bulkUrl, 'https://local.test').searchParams)).toMatchObject({
      group: 'staff', staff: '7', from: '2026-04-01', to: '2026-04-30',
      gender: 'female', tag: 'VIP', sort: 'visits', direction: 'desc',
    });
    change('Customer group', 'wallet');
    expect(screen.queryByLabelText('From date')).toBeNull();
    await waitFor(() => expect(fetchApi.mock.calls.at(-1)[0]).toContain('group=wallet'));
    expect(fetchApi.mock.calls.at(-1)[0]).not.toMatch(/[?&](staff|from|to)=/);
    fireEvent.click(screen.getByRole('button', { name: 'Reset filters' }));
    expect(screen.getByLabelText('Gender')).toHaveValue('');
    expect(screen.getByLabelText('Customer group')).toHaveValue('all');
    fireEvent.click(screen.getByRole('button', { name: 'Show selected' }));
    expect(screen.getByRole('checkbox', { name: /Arjun/ })).toBeChecked();
  });

  it('discards a bulk response when the operator changes the search', async () => {
    await chooseMessage();
    await screen.findByRole('checkbox', { name: /Priya/ });
    let complete;
    fetchApi.mockImplementationOnce(() => new Promise(resolve => { complete = resolve; }));
    fireEvent.click(screen.getByRole('button', { name: 'Select all matching' }));
    fireEvent.change(screen.getByLabelText('Search patients and contacts'), { target: { value: 'Arjun' } });
    complete({ items: [priya], total: 1 });
    expect(await screen.findByRole('checkbox', { name: /Arjun/ })).not.toBeChecked();
    expect(screen.getByText('0 selected')).toBeInTheDocument();
  });

  it('rejects the entire bulk selection when its union exceeds the limit', async () => {
    await chooseMessage();
    fireEvent.click(await screen.findByRole('checkbox', { name: /Priya/ }));
    const items = Array.from({ length: 1000 }, (_, index) => ({ ...arjun, phone: String(index) }));
    fetchApi.mockResolvedValueOnce({ items, total: 1000 });
    fireEvent.click(screen.getByRole('button', { name: /Select all matching/i }));
    expect(await screen.findByRole('alert')).toHaveTextContent('1,000');
    expect(screen.getByText('1 selected')).toBeInTheDocument();
  });
  it('retains unique selections across pages and searches and queues after review', async () => {
    const onSaved = vi.fn();
    await chooseMessage(onSaved);
    fireEvent.click(await screen.findByRole('checkbox', { name: /Priya Sharma/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Next page' }));
    fireEvent.click(await screen.findByRole('checkbox', { name: /Arjun Patel/ }));
    fireEvent.change(screen.getByLabelText('Search patients and contacts'), { target: { value: 'Arjun' } });
    await waitFor(() => expect(fetchApi.mock.calls.some(([url]) => url.includes('q=Arjun'))).toBe(true));
    expect(await screen.findByRole('checkbox', { name: /Arjun Patel/ })).toBeChecked();
    fireEvent.click(screen.getByRole('button', { name: /Show selected/ }));
    expect(screen.getByRole('checkbox', { name: /Priya Sharma/ })).toBeChecked();
    fireEvent.click(screen.getByRole('button', { name: 'Review campaign' }));
    expect(screen.getByText('Hi Priya Sharma, join us for Skin care week.')).toBeInTheDocument();
    expect(fetchApi.mock.calls.some(([url]) => url === postUrl)).toBe(false);
    fireEvent.click(screen.getByRole('button', { name: 'Send now' }));
    await waitFor(() => expect(onSaved).toHaveBeenCalledWith(42));
    const post = fetchApi.mock.calls.find(([url]) => url === postUrl)[1];
    expect(JSON.parse(post.body)).toEqual({
      name: 'Clinic open day', categoryKey: category.key, templateId: 19,
      variables: [{ source: 'name' }, { source: 'text', value: 'Skin care week' }],
      phones: [priya.phone, arjun.phone], scheduledAt: null, requestKey: expect.any(String),
    });
  });

  it('clears selection and validates scheduled delivery in local time', async () => {
    await chooseMessage();
    const recipient = await screen.findByRole('checkbox', { name: /Priya Sharma/ });
    fireEvent.click(recipient);
    fireEvent.click(screen.getByRole('button', { name: 'Clear selection' }));
    expect(recipient).not.toBeChecked();
    expect(screen.getByRole('button', { name: 'Review campaign' })).toBeDisabled();
    fireEvent.click(recipient);
    fireEvent.click(screen.getByRole('button', { name: 'Review campaign' }));
    fireEvent.click(screen.getByLabelText('Schedule for later'));
    const submit = screen.getByRole('button', { name: 'Schedule campaign' });
    expect(submit).toBeDisabled();
    const deliveryField = screen.getByLabelText(/Delivery date and time/);
    deliveryField.showPicker = vi.fn();
    fireEvent.click(deliveryField);
    expect(deliveryField.showPicker).toHaveBeenCalledOnce();
    fireEvent.change(deliveryField, { target: { value: '2099-03-22T14:00' } });
    fireEvent.click(submit);
    await waitFor(() => expect(fetchApi.mock.calls.find(([url]) => url === postUrl)).toBeTruthy());
    expect(JSON.parse(fetchApi.mock.calls.find(([url]) => url === postUrl)[1].body).scheduledAt)
      .toBe(new Date('2099-03-22T14:00').toISOString());
  });

  it('reuses the submission key on retry and changes it after editing the campaign', async () => {
    const onSaved = vi.fn();
    await chooseMessage(onSaved);
    fireEvent.click(await screen.findByRole('checkbox', { name: /Priya Sharma/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Review campaign' }));
    const submit = screen.getByRole('button', { name: 'Send now' });
    fetchApi.mockRejectedValueOnce(new Error('Connection lost'));
    fireEvent.click(submit);
    await screen.findByText('Connection lost');
    fetchApi.mockRejectedValueOnce(new Error('Connection interrupted'));
    fireEvent.click(submit);
    await screen.findByText('Connection interrupted');
    fireEvent.click(screen.getByLabelText('Schedule for later'));
    fireEvent.change(screen.getByLabelText(/Delivery date and time/), { target: { value: '2099-03-22T14:00' } });
    fireEvent.click(screen.getByRole('button', { name: 'Schedule campaign' }));
    await waitFor(() => expect(onSaved).toHaveBeenCalledWith(42));
    const keys = fetchApi.mock.calls.filter(([url]) => url === postUrl).map(([, options]) => JSON.parse(options.body).requestKey);
    expect(keys[1]).toEqual(keys[0]);
    expect(keys[2]).not.toEqual(keys[0]);
  });
});
