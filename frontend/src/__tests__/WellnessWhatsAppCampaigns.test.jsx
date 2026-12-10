import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Routes, Route } from 'react-router-dom';
import WellnessWhatsAppCampaigns from '../pages/wellness/WellnessWhatsAppCampaigns';
import { fetchApi } from '../utils/api';

vi.mock('../utils/api', () => ({ fetchApi: vi.fn() }));
vi.mock('../hooks/usePermissions', () => ({ usePermissions: () => ({ hasPermission: () => true }) }));
vi.mock('../pages/wellness/WellnessCampaignComposer', () => ({
  default: ({ onSaved }) => <button onClick={() => onSaved(7)}>Save mock campaign</button>,
}));
const base = '/wellness/whatsapp/campaigns';
const api = '/api/marketing/wellness-whatsapp/campaigns';
const campaign = { id: 7, name: 'Spring event', status: 'Completed', categoryKey: 'campaign:announcement', templateName: 'clinic_news', createdAt: '2026-05-21T10:00:00Z', counts: { all: 80, pending: 0, sent: 78, delivered: 64, read: 42, failed: 2 } };
const recipient = { id: 5, name: 'Jane Doe', phone: '+919123456781', body: 'Welcome Jane', status: 'failed', errorMessage: 'Delivery unavailable' };

function open(path = base) {
  render(<MemoryRouter initialEntries={[path]}><Routes><Route path={base + '/*'} element={<WellnessWhatsAppCampaigns />} /></Routes></MemoryRouter>);
}
beforeEach(() => {
  fetchApi.mockReset();
  fetchApi.mockImplementation(async url => url === api ? { items: [campaign] } : { campaign, items: [recipient], total: 2, pageSize: 1 });
});
describe('Wellness WhatsApp campaigns', () => {
  it('opens campaign details when clicking a cell outside the campaign name', async () => {
    open();
    fireEvent.click(await screen.findByRole('cell', { name: 'WhatsApp' }));
    expect(await screen.findByRole('heading', { name: 'Spring event' })).toBeInTheDocument();
  });

  it('opens a full-page recipient report from a campaign and keeps server counts across filters', async () => {
    open();
    fireEvent.click(await screen.findByRole('link', { name: 'Spring event' }));
    expect(await screen.findByRole('heading', { name: 'Spring event' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /failed.*2/i }));
    await waitFor(() => expect(fetchApi.mock.calls.at(-1)[0]).toContain('status=failed'));
    const row = (await screen.findByText('Jane Doe')).closest('tr');
    expect(within(row).getByText('Delivery unavailable')).toBeInTheDocument();
    expect(within(row).getByText('Welcome Jane')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    await waitFor(() => expect(fetchApi.mock.calls.at(-1)[0]).toContain('page=2'));
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'Jane' } });
    await waitFor(() => expect(fetchApi.mock.calls.at(-1)[0]).toContain('q=Jane'));
    expect(fetchApi.mock.calls.at(-1)[0]).toContain('page=1');
    expect(await screen.findByRole('button', { name: /sent.*78/i })).toBeInTheDocument();
  });

  it('filters the overview and opens the saved campaign from the composer', async () => {
    open();
    await screen.findByRole('link', { name: 'Spring event' });
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'absent' } });
    expect(screen.queryByText('Spring event')).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: /legacy campaigns/i })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /create campaign/i }));
    fireEvent.click(screen.getByRole('button', { name: 'Save mock campaign' }));
    expect(await screen.findByRole('heading', { name: 'Spring event' })).toBeInTheDocument();
  });

  it('sorts and filters complete campaign records and shows percentages of the full audience', async () => {
    const scheduled = { ...campaign, id: 8, name: 'Autumn event', status: 'Scheduled', createdAt: '2026-08-01T10:00:00Z' };
    fetchApi.mockResolvedValueOnce({ items: [campaign, scheduled] });
    open();
    const first = await screen.findByRole('link', { name: 'Autumn event' });
    const rows = () => screen.getAllByRole('row').slice(1);
    expect(rows()[0]).toContainElement(first);
    fireEvent.change(screen.getByLabelText('Sort campaigns'), { target: { value: 'oldest' } });
    expect(within(rows()[0]).getByRole('link')).toHaveTextContent('Spring event');
    fireEvent.change(screen.getByLabelText('Filter by status'), { target: { value: 'Scheduled' } });
    expect(rows()).toHaveLength(1);
    expect(within(rows()[0]).getByText('97.5%')).toBeInTheDocument();
  });

  it('retries a failed deep-linked report', async () => {
    fetchApi.mockRejectedValueOnce(new Error('Unable to load this campaign'));
    open(base + '/7');
    expect(await screen.findByRole('alert')).toHaveTextContent('Unable to load this campaign');
    fireEvent.click(screen.getByRole('button', { name: /refresh/i }));
    expect(await screen.findByRole('heading', { name: 'Spring event' })).toBeInTheDocument();
  });
});
