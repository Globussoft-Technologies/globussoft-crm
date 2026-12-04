import { beforeEach, expect, test, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import SuperAdminTelegram from '../pages/superadmin/SuperAdminTelegram';
import { superAdminFetch } from '../utils/superAdminApi';
vi.mock('../utils/superAdminApi', () => ({ superAdminFetch: vi.fn() }));
beforeEach(() => { vi.clearAllMocks(); });
test('Super Admin configures the shared bot and its public webhook', async () => {
  superAdminFetch.mockResolvedValue({ configured: false, username: '', webhookUrl: '' });
  render(<SuperAdminTelegram />);
  await screen.findByText('No bots connected yet');
  fireEvent.change(screen.getByLabelText('Bot token'), { target: { value: '123456789:ABCDEFGHIJKLMNOPQRSTUVWXYZ123456' } });
  fireEvent.change(screen.getByLabelText('Public HTTPS webhook URL'), { target: { value: 'https://crm.example.com/api/telegram-alerts/webhook' } });
  superAdminFetch.mockResolvedValueOnce({ configured: true, botId: 123456789, username: 'CrmBot', webhookUrl: 'https://crm.example.com/api/telegram-alerts/webhook/123456789' });
  fireEvent.click(screen.getByRole('button', { name: 'Save and connect bot' }));
  await waitFor(() => expect(superAdminFetch).toHaveBeenCalledWith('/telegram', expect.objectContaining({ method: 'PUT' })));
  expect(await screen.findByRole('link', { name: '@CrmBot' })).toBeInTheDocument();
  expect(screen.queryByLabelText('Bot token')).not.toBeInTheDocument();
});
test('saved tokens stay blank and registration errors are visible', async () => {
  superAdminFetch.mockResolvedValue({ configured: true, botId: 123456789, username: 'CrmBot', webhookUrl: 'https://crm.example.com/api/telegram-alerts/webhook' });
  render(<SuperAdminTelegram />);
  await screen.findByRole('link', { name: '@CrmBot' });
  fireEvent.click(screen.getByRole('button', { name: 'Edit @CrmBot' }));
  expect(screen.getByLabelText('Bot token')).not.toBeRequired();
  superAdminFetch.mockRejectedValueOnce(new Error('Telegram could not complete the request'));
  fireEvent.click(screen.getByRole('button', { name: 'Save and connect bot' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('Telegram could not complete');
});
test('lists saved bots and lets Super Admin add another without replacing them', async () => {
  superAdminFetch.mockResolvedValue({ bots: [{ botId: 1, username: 'FirstBot', configured: true, webhookUrl: 'https://crm.example.com/api/telegram-alerts/webhook/1' }, { botId: 2, username: 'SecondBot', configured: true, webhookUrl: 'https://crm.example.com/api/telegram-alerts/webhook/2' }] });
  render(<SuperAdminTelegram />);
  await screen.findByRole('link', { name: '@FirstBot' });
  expect(screen.getByRole('link', { name: '@SecondBot' })).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Add bot' }));
  expect(screen.getByLabelText('Bot token')).toBeRequired();
  expect(screen.getByLabelText('Public HTTPS webhook URL')).toHaveValue('https://crm.example.com/api/telegram-alerts/webhook');
  expect(screen.getByRole('link', { name: '@FirstBot' })).toBeInTheDocument();
});
test('deleting a bot requires confirmation and removes it from the directory', async () => {
  superAdminFetch.mockResolvedValue({ bots: [{ botId: 123456789, username: 'CrmBot', configured: true, webhookUrl: 'https://crm.example.com/api/telegram-alerts/webhook/123456789' }] });
  render(<SuperAdminTelegram />);
  await screen.findByRole('link', { name: '@CrmBot' });

  fireEvent.click(screen.getByRole('button', { name: 'Delete @CrmBot' }));
  expect(screen.getByRole('group', { name: 'Confirm deletion of @CrmBot' })).toHaveTextContent('deletes CRM channel configurations');
  superAdminFetch.mockResolvedValueOnce({ deleted: true, botId: 123456789, username: 'CrmBot', disconnectedChannels: 2 });
  fireEvent.click(screen.getByRole('button', { name: 'Delete bot' }));

  await waitFor(() => expect(superAdminFetch).toHaveBeenCalledWith('/telegram/123456789', { method: 'DELETE' }));
  expect(screen.queryByRole('link', { name: '@CrmBot' })).not.toBeInTheDocument();
  expect(await screen.findByRole('status')).toHaveTextContent('2 linked CRM channels were disconnected');
});
