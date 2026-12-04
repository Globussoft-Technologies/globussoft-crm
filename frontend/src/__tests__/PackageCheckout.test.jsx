import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';

const { fetchApiMock, loadRazorpaySdkMock, notifyMock } = vi.hoisted(() => ({
  fetchApiMock: vi.fn(),
  loadRazorpaySdkMock: vi.fn(),
  notifyMock: { success: vi.fn(), error: vi.fn(), info: vi.fn(), confirm: vi.fn(), prompt: vi.fn() },
}));

vi.mock('../utils/api', () => ({ fetchApi: (...args) => fetchApiMock(...args) }));
vi.mock('../utils/notify', () => ({ useNotify: () => notifyMock }));
vi.mock('../utils/razorpay', () => ({ loadRazorpaySdk: (...args) => loadRazorpaySdkMock(...args) }));

import usePackageCheckout from '../pages/wellness/services/usePackageCheckout';

const ASSIGNED_PACKAGE = {
  id: 7,
  name: 'Assigned Glow Package',
  ownedPlan: { id: 301, paymentStatus: 'unpaid', totalPrice: 1380 },
};

function CheckoutButton({ onPurchased }) {
  const { buy } = usePackageCheckout({ onPurchased, clinicName: 'Test Clinic' });
  return <button type="button" onClick={() => buy(ASSIGNED_PACKAGE)}>Pay package</button>;
}

describe('usePackageCheckout for assigned packages', () => {
  let razorpayOptions;
  let previousRazorpay;

  beforeEach(() => {
    fetchApiMock.mockReset();
    loadRazorpaySdkMock.mockReset().mockResolvedValue(undefined);
    notifyMock.success.mockReset();
    notifyMock.error.mockReset();
    razorpayOptions = null;
    previousRazorpay = window.Razorpay;
    window.Razorpay = function RazorpayMock(options) {
      razorpayOptions = options;
      this.open = vi.fn();
      this.on = vi.fn();
    };
    fetchApiMock.mockImplementation((url) => {
      if (url === '/api/wellness/packages/7/buy') {
        return Promise.resolve({
          orderId: 'order_assigned_301',
          paymentId: 401,
          key: 'test-key',
          amount: 138000,
          currency: 'INR',
          package: { id: 7, name: 'Assigned Glow Package', sessions: 4 },
        });
      }
      return Promise.resolve({ success: true, treatmentPlanId: 301 });
    });
  });

  afterEach(() => {
    if (previousRazorpay === undefined) delete window.Razorpay;
    else window.Razorpay = previousRazorpay;
  });

  it('sends the assigned plan to checkout and confirms payment against that same plan', async () => {
    const onPurchased = vi.fn();
    render(<CheckoutButton onPurchased={onPurchased} />);

    fireEvent.click(screen.getByRole('button', { name: 'Pay package' }));

    await waitFor(() => expect(fetchApiMock).toHaveBeenCalledWith(
      '/api/wellness/packages/7/buy',
      { method: 'POST', body: JSON.stringify({ assignedPlanId: 301 }) },
    ));
    await waitFor(() => expect(razorpayOptions).toBeTruthy());
    expect(razorpayOptions).toMatchObject({
      order_id: 'order_assigned_301',
      amount: 138000,
      currency: 'INR',
      name: 'Test Clinic',
    });

    await act(async () => {
      await razorpayOptions.handler({
        razorpay_order_id: 'order_assigned_301',
        razorpay_payment_id: 'pay_assigned_301',
        razorpay_signature: 'verified-signature',
      });
    });

    expect(fetchApiMock).toHaveBeenCalledWith('/api/wellness/packages/confirm-payment', {
      method: 'POST',
      body: JSON.stringify({
        paymentId: 401,
        assignedPlanId: 301,
        razorpay_order_id: 'order_assigned_301',
        razorpay_payment_id: 'pay_assigned_301',
        razorpay_signature: 'verified-signature',
      }),
    });
    expect(onPurchased).toHaveBeenCalledWith({ success: true, treatmentPlanId: 301 });
    expect(notifyMock.success).toHaveBeenCalledWith('Payment complete for "Assigned Glow Package".');
  });
});
