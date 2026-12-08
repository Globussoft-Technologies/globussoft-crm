import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';

const fetchApiMock = vi.fn();
const confirmMock = vi.fn();
const notifyObj = { confirm: confirmMock };

vi.mock('../utils/api', () => ({
  fetchApi: (...args) => fetchApiMock(...args),
}));

vi.mock('../utils/notify', () => ({
  useNotify: () => notifyObj,
}));

import RazorpayGatewayCard from '../components/RazorpayGatewayCard';

const configuredGateway = {
  provider: 'razorpay',
  keyId: 'rzp_test_1234',
  keySecret: { configured: true },
  isActive: true,
};

describe('<RazorpayGatewayCard /> — remove configuration', () => {
  beforeEach(() => {
    fetchApiMock.mockReset();
    confirmMock.mockReset();
    fetchApiMock.mockImplementation((url) => {
      if (url === '/api/payment-gateways') return Promise.resolve([configuredGateway]);
      if (url === '/api/payment-gateways/razorpay') return Promise.resolve({});
      return Promise.resolve(null);
    });
    confirmMock.mockResolvedValue(true);
  });

  it('uses the shared destructive confirmation modal before removing the configuration', async () => {
    render(<RazorpayGatewayCard />);

    const removeButton = await screen.findByRole('button', { name: 'Remove' });
    fireEvent.click(removeButton);

    await waitFor(() => expect(confirmMock).toHaveBeenCalledWith({
      title: 'Remove Razorpay configuration?',
      message: 'Customer payments (invoices, memberships, gift cards) will stop working until you add keys again. Your past payment history is preserved.',
      confirmText: 'Remove configuration',
      cancelText: 'Cancel',
      destructive: true,
    }));
    await waitFor(() => expect(fetchApiMock).toHaveBeenCalledWith(
      '/api/payment-gateways/razorpay',
      { method: 'DELETE' },
    ));
  });

  it('does not remove the configuration when the shared modal is cancelled', async () => {
    confirmMock.mockResolvedValue(false);
    render(<RazorpayGatewayCard />);

    fireEvent.click(await screen.findByRole('button', { name: 'Remove' }));

    await waitFor(() => expect(confirmMock).toHaveBeenCalled());
    expect(fetchApiMock).not.toHaveBeenCalledWith(
      '/api/payment-gateways/razorpay',
      { method: 'DELETE' },
    );
  });
});
