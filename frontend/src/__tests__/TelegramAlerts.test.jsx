import { createContext, StrictMode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
vi.mock('../App', () => ({ AuthContext: createContext({}) }));
vi.mock('../utils/api', () => ({ fetchApi: vi.fn() }));
import { AuthContext } from '../App';
import { fetchApi } from '../utils/api';
import TelegramAlerts from '../pages/TelegramAlerts';
const channel = { channelId: 'abc', name: 'Sales', platformBot: true, enabled: false, events: ['contact.created'], filters: [], matchMode: 'all', template: '{{name}}' };
const data = { channels: [channel], connection: { configured: true, botId: 123456789, username: 'CrmBot', bots: [{ botId: 123456789, username: 'CrmBot' }], code: 'CRM-EXISTING', expiresAt: new Date(Date.now() + 1800000).toISOString() }, fields: [{ key: 'name', label: 'name' }, { key: 'source', label: 'source' }, { key: 'customFields.product', label: 'Product' }], defaultTemplate: '{{name}}' };
function mount(role = 'ADMIN', vertical = 'generic') {
  return render(<AuthContext.Provider value={{ user: { role }, tenant: { vertical } }}><TelegramAlerts /></AuthContext.Provider>);
}
beforeEach(() => { vi.clearAllMocks(); fetchApi.mockResolvedValue(data); });
describe('Telegram Alerts', () => {
  it('moves the Generic page description into a tooltip beside the title', async () => {
    mount();
    await screen.findByText('Sales');
    expect(screen.queryByText('Send lead alerts to the right channels with their own filters and message templates.')).not.toBeInTheDocument();

    const pageInfo = screen.getByRole('button', { name: 'Telegram Alerts help' });
    expect(pageInfo.parentElement).toHaveStyle({ transform: 'translateY(2px)' });
    fireEvent.mouseEnter(pageInfo);
    expect(screen.getByRole('tooltip')).toHaveTextContent('Send lead alerts to the right channels with their own filters and message templates.');
  });

  it('blocks non-admin and other verticals without fetching secrets', () => {
    mount('USER');
    expect(screen.getByText(/Available to generic CRM administrators/)).toBeInTheDocument();
    expect(fetchApi).not.toHaveBeenCalled();
  });
  it('allows admins to configure connected channels with no manual token or chat ID', async () => {
    mount();
    await screen.findByText('Sales');
    fireEvent.click(screen.getByRole('button', { name: 'Edit Sales' }));
    fireEvent.change(screen.getByLabelText('Channel name'), { target: { value: 'CRM leads' } });
    expect(screen.queryByLabelText('Chat ID or @username')).not.toBeInTheDocument();
    expect(screen.queryByLabelText('Bot token')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Add filter' }));
    fireEvent.change(screen.getByLabelText('Filter 1 field'), { target: { value: 'customFields.product' } });
    fireEvent.change(screen.getByLabelText('Filter 1 value'), { target: { value: 'CRM' } });
    fireEvent.change(screen.getByLabelText('Insert lead field'), { target: { value: 'customFields.product' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save channel' }));
    await waitFor(() => expect(fetchApi).toHaveBeenCalledWith('/api/telegram-alerts/abc', expect.objectContaining({ method: 'PUT' })));
    const body = JSON.parse(fetchApi.mock.calls.find(call => call[1]?.method === 'PUT')[1].body);
    expect(body.filters).toEqual([{ field: 'customFields.product', op: 'eq', value: 'CRM' }]);
    expect(body.template).toBe('{{name}}\nProduct: {{customFields.product}}');
    expect(body).not.toHaveProperty('chatId');
    expect(body).not.toHaveProperty('botToken');
  });
  it('surfaces test failures', async () => {
    fetchApi.mockResolvedValue({ ...data, channels: [{ ...data, channelId: 'abc', name: 'Sales', chatId: '-100123', hasBotToken: true, enabled: true, events: ['contact.created'], filters: [], matchMode: 'all', template: '{{name}}' }] });
    mount();
    await screen.findByText('Sales');
    fireEvent.click(screen.getByRole('button', { name: 'Edit Sales' }));
    expect(screen.queryByLabelText('Bot token')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    fetchApi.mockRejectedValueOnce(new Error('Telegram test failed'));
    fireEvent.click(screen.getByRole('button', { name: 'Send test' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Telegram test failed');
  });
  it('generates a connection code and shows bot instructions', async () => {
    fetchApi.mockResolvedValueOnce({ ...data, connection: { ...data.connection, code: null } });
    fetchApi.mockResolvedValueOnce({ configured: true, botId: 123456789, username: 'CrmBot', code: 'CRM-1234567890ABCDEF12345678', expiresAt: new Date(Date.now() + 1800000).toISOString() });
    mount();
    await screen.findByText('Sales');
    expect(await screen.findByText('CRM-1234567890ABCDEF12345678')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: '@CrmBot' })).toHaveAttribute('href', 'https://t.me/CrmBot');
    expect(fetchApi).toHaveBeenCalledWith('/api/telegram-alerts/link', { method: 'POST', body: JSON.stringify({ botId: 123456789, reuse: true }) });
  });
  it('lets admins choose another saved bot and prepares its own code', async () => {
    fetchApi.mockResolvedValueOnce({ ...data, connection: { ...data.connection, bots: [...data.connection.bots, { botId: 987654321, username: 'SecondBot' }] } });
    mount();
    await screen.findByText('Sales');
    fetchApi.mockResolvedValueOnce({ configured: true, botId: 987654321, username: 'SecondBot', code: 'CRM-SECOND', expiresAt: data.connection.expiresAt });
    fireEvent.change(screen.getByLabelText('Choose bot'), { target: { value: '987654321' } });
    expect(await screen.findByText('CRM-SECOND')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: '@SecondBot' })).toHaveAttribute('href', 'https://t.me/SecondBot');
    expect(fetchApi).toHaveBeenCalledWith('/api/telegram-alerts/link', { method: 'POST', body: JSON.stringify({ botId: 987654321, reuse: true }) });
  });
  it('prepares a single code under React Strict Mode and finishes loading', async () => {
    fetchApi.mockImplementation((url, options) => Promise.resolve(options?.method === 'POST'
      ? { ...data.connection, code: 'CRM-STRICT-MODE' }
      : { ...data, connection: { ...data.connection, code: null } }));
    render(<StrictMode><AuthContext.Provider value={{ user: { role: 'ADMIN' }, tenant: { vertical: 'generic' } }}><TelegramAlerts /></AuthContext.Provider></StrictMode>);
    expect(await screen.findByText('CRM-STRICT-MODE')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Generate new code' })).toBeEnabled();
    expect(fetchApi.mock.calls.filter(([url]) => url === '/api/telegram-alerts/link')).toHaveLength(1);
  });
});
