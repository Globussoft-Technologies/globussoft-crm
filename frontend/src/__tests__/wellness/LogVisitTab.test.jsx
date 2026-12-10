/**
 * wellness/LogVisitTab.test.jsx  vitest + RTL coverage for the Log Visit tab
 * payment-link surface.
 *
 * Pins the following invariants:
 *   1. A completed visit with a payment link renders the link and a Copy button.
 *   2. Clicking Copy writes the URL to the clipboard and shows a transient
 *      "Copied!" label.
 *   3. A completed visit with a charge but no payment link renders a
 *      "Generate payment link" button.
 *   4. Clicking Generate calls the backend endpoint and refreshes the patient.
 *   5. Marking a pending appointment as visited with a charge returns the
 *      payment link in the PUT response and surfaces it in the UI after refresh.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';

const fetchApiMock = vi.fn();
vi.mock('../../utils/api', () => ({
  fetchApi: (...args) => fetchApiMock(...args),
  getAuthToken: () => 'fake-token',
}));

const notifyObj = {
  error: vi.fn(),
  info: vi.fn(),
  success: vi.fn(),
  confirm: () => Promise.resolve(true),
};
vi.mock('../../utils/notify', () => ({
  useNotify: () => notifyObj,
}));

vi.mock('../../utils/date', () => ({
  formatDate: (d) => (d ? new Date(d).toISOString().slice(0, 10) : '-'),
}));

vi.mock('../../hooks/usePermissions', () => ({
  usePermissions: () => ({ isReady: true, hasPermission: () => true }),
}));

import LogVisitTab from '../../pages/wellness/patientDetail/tabs/LogVisitTab';

const sampleServices = [
  { id: 1, name: 'Botox Treatment', basePrice: 25000, durationMin: 60 },
];

function renderTab(props = {}) {
  const onSaved = vi.fn();
  const defaultProps = {
    patient: { id: 1, visits: [] },
    services: sampleServices,
    doctors: [],
    onSaved,
  };
  return {
    ...render(<LogVisitTab {...defaultProps} {...props} />),
    onSaved,
  };
}

describe('<wellness/LogVisitTab />  payment link surface', () => {
  beforeEach(() => {
    fetchApiMock.mockReset();
    notifyObj.error.mockReset?.();
    notifyObj.success.mockReset?.();

    // Stub clipboard for the copy-button test.
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.assign(navigator, { clipboard: { writeText } });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('renders a Copy button for a completed visit that already has a payment link', () => {
    const patient = {
      id: 1,
      visits: [
        {
          id: 10,
          status: 'completed',
          visitDate: '2026-07-20T10:00:00.000Z',
          serviceId: 1,
          service: sampleServices[0],
          doctor: { name: 'Anita Das' },
          amountCharged: 25000,
          paymentLinkUrl: 'https://rzp.io/l/visit-10',
        },
      ],
    };

    renderTab({ patient });

    expect(screen.getByDisplayValue('https://rzp.io/l/visit-10')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Copy/i })).toBeInTheDocument();
  });

  it('copies the payment link to the clipboard when Copy is clicked', async () => {
    const patient = {
      id: 1,
      visits: [
        {
          id: 10,
          status: 'completed',
          visitDate: '2026-07-20T10:00:00.000Z',
          serviceId: 1,
          service: sampleServices[0],
          doctor: { name: 'Anita Das' },
          amountCharged: 25000,
          paymentLinkUrl: 'https://rzp.io/l/visit-10',
        },
      ],
    };

    renderTab({ patient });

    const copyBtn = screen.getByRole('button', { name: /Copy/i });
    fireEvent.click(copyBtn);

    await waitFor(() => {
      expect(navigator.clipboard.writeText).toHaveBeenCalledWith('https://rzp.io/l/visit-10');
      expect(screen.getByRole('button', { name: /Copied payment link/i })).toBeInTheDocument();
    });
  });

  it('renders a Regenerate button for a completed visit that already has a payment link', () => {
    const patient = {
      id: 1,
      visits: [
        {
          id: 10,
          status: 'completed',
          visitDate: '2026-07-20T10:00:00.000Z',
          serviceId: 1,
          service: sampleServices[0],
          doctor: { name: 'Anita Das' },
          amountCharged: 25000,
          paymentLinkUrl: 'https://rzp.io/l/visit-10',
        },
      ],
    };

    renderTab({ patient });

    expect(screen.getByRole('button', { name: /Copy/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Regenerate/i })).toBeInTheDocument();
  });

  it('clicking Regenerate calls the payment-link endpoint and refreshes the patient', async () => {
    fetchApiMock.mockResolvedValue({ url: 'https://rzp.io/l/visit-10-new', gateway: 'razorpay' });

    const patient = {
      id: 1,
      visits: [
        {
          id: 10,
          status: 'completed',
          visitDate: '2026-07-20T10:00:00.000Z',
          serviceId: 1,
          service: sampleServices[0],
          doctor: { name: 'Anita Das' },
          amountCharged: 25000,
          paymentLinkUrl: 'https://rzp.io/l/visit-10',
        },
      ],
    };

    const { onSaved } = renderTab({ patient });

    fireEvent.click(screen.getByRole('button', { name: /Regenerate/i }));

    await waitFor(() => {
      expect(fetchApiMock).toHaveBeenCalledWith(
        '/api/wellness/visits/10/payment-link',
        expect.objectContaining({ method: 'POST' }),
      );
      expect(onSaved).toHaveBeenCalled();
      expect(notifyObj.success).toHaveBeenCalledWith('Payment link generated and copied');
      expect(navigator.clipboard.writeText).toHaveBeenCalledWith('https://rzp.io/l/visit-10-new');
    });
    expect(screen.getByDisplayValue('https://rzp.io/l/visit-10-new')).toBeInTheDocument();
  });

  it('renders a Generate payment link button for a charged completed visit with no link', () => {
    const patient = {
      id: 1,
      visits: [
        {
          id: 11,
          status: 'completed',
          visitDate: '2026-07-19T10:00:00.000Z',
          serviceId: 1,
          service: sampleServices[0],
          doctor: { name: 'Dr. Manose' },
          amountCharged: 18000,
          paymentLinkUrl: null,
        },
      ],
    };

    renderTab({ patient });

    expect(screen.getByRole('button', { name: /Generate payment link/i })).toBeInTheDocument();
  });

  it('calls the payment-link endpoint, refreshes the patient, and shows the link immediately', async () => {
    fetchApiMock.mockResolvedValue({ url: 'https://rzp.io/l/visit-11', gateway: 'razorpay' });

    const patient = {
      id: 1,
      visits: [
        {
          id: 11,
          status: 'completed',
          visitDate: '2026-07-19T10:00:00.000Z',
          serviceId: 1,
          service: sampleServices[0],
          doctor: { name: 'Dr. Manose' },
          amountCharged: 18000,
          paymentLinkUrl: null,
        },
      ],
    };

    const { onSaved } = renderTab({ patient });

    const generateBtn = screen.getByRole('button', { name: /Generate payment link/i });
    fireEvent.click(generateBtn);

    await waitFor(() => {
      expect(fetchApiMock).toHaveBeenCalledWith(
        '/api/wellness/visits/11/payment-link',
        expect.objectContaining({ method: 'POST' }),
      );
      expect(onSaved).toHaveBeenCalled();
      expect(notifyObj.success).toHaveBeenCalledWith('Payment link generated and copied');
      expect(navigator.clipboard.writeText).toHaveBeenCalledWith('https://rzp.io/l/visit-11');
    });
    // The link surface should render immediately from the POST response,
    // without waiting for the parent re-fetch to complete.
    expect(screen.getByDisplayValue('https://rzp.io/l/visit-11')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Copied payment link/i })).toBeInTheDocument();
  });

  it('sends the payment link to the patient via the send action and refreshes the link', async () => {
    fetchApiMock.mockResolvedValue({
      url: 'https://rzp.io/l/visit-11-send',
      gateway: 'razorpay',
      email: 'SENT',
      whatsapp: 'SENT',
      channel: 'email+whatsapp',
    });

    const patient = {
      id: 1,
      visits: [
        {
          id: 11,
          status: 'completed',
          visitDate: '2026-07-19T10:00:00.000Z',
          serviceId: 1,
          service: sampleServices[0],
          doctor: { name: 'Dr. Manose' },
          amountCharged: 18000,
          paymentLinkUrl: null,
        },
      ],
    };

    const { onSaved } = renderTab({ patient });

    fireEvent.click(screen.getByRole('button', { name: /Send payment link/i }));

    await waitFor(() => {
      expect(fetchApiMock).toHaveBeenCalledWith(
        '/api/wellness/visits/11/payment-link/send',
        expect.objectContaining({ method: 'POST' }),
      );
      expect(onSaved).toHaveBeenCalled();
      expect(notifyObj.success).toHaveBeenCalledWith('Payment link sent via email + WhatsApp');
    });
    expect(screen.getByDisplayValue('https://rzp.io/l/visit-11-send')).toBeInTheDocument();
    expect(navigator.clipboard.writeText).not.toHaveBeenCalledWith('https://rzp.io/l/visit-11-send');
  });
  it('reflects the payment link returned by mark-as-visited after the patient refreshes', async () => {
    fetchApiMock
      .mockResolvedValueOnce({ id: 10, status: 'completed', paymentLinkUrl: 'https://rzp.io/l/visit-10' })
      .mockResolvedValueOnce([]); // auto-consumption rules

    const patient = {
      id: 1,
      visits: [
        {
          id: 10,
          status: 'booked',
          visitDate: '2026-07-20T10:00:00.000Z',
          serviceId: 1,
          service: sampleServices[0],
          doctor: { name: 'Anita Das' },
        },
      ],
    };

    const { onSaved } = renderTab({ patient });

    fireEvent.click(screen.getByText(/2026-07-20 - Botox Treatment/));
    fireEvent.click(screen.getByRole('button', { name: /Mark as visited/i }));

    await waitFor(() => {
      expect(fetchApiMock).toHaveBeenCalledWith(
        '/api/wellness/visits/10',
        expect.objectContaining({
          method: 'PUT',
          body: JSON.stringify({ status: 'completed', notes: '', amountCharged: 25000 }),
        }),
      );
      expect(onSaved).toHaveBeenCalled();
    });

    // Simulate the parent re-fetching the patient with the newly populated link.
    const refreshedPatient = {
      ...patient,
      visits: [
        {
          ...patient.visits[0],
          status: 'completed',
          amountCharged: 25000,
          paymentLinkUrl: 'https://rzp.io/l/visit-10',
        },
      ],
    };

    // Re-render with the refreshed patient to assert the link surface.
    renderTab({ patient: refreshedPatient });
    expect(await screen.findByDisplayValue('https://rzp.io/l/visit-10')).toBeInTheDocument();
  });

  it('loads linked prescription/product usage and includes it in the default bill', async () => {
    fetchApiMock
      .mockResolvedValueOnce([]) // auto-consumption rules
      .mockResolvedValueOnce([
        {
          id: 91,
          productName: 'LE PROGRES Hair Growth Serum',
          qty: 1,
          quantity: '1 ml',
          usageValue: 37.7,
        },
      ]);

    const patient = {
      id: 1,
      visits: [
        {
          id: 18,
          status: 'booked',
          visitDate: '2026-07-22T10:00:00.000Z',
          serviceId: 1,
          service: sampleServices[0],
          doctor: { name: 'Anita Das' },
        },
      ],
    };

    renderTab({ patient });
    fireEvent.click(screen.getByText(/2026-07-22 - Botox Treatment/));

    await waitFor(() => {
      expect(fetchApiMock).toHaveBeenCalledWith('/api/wellness/visits/18/consumptions');
      expect(screen.getByText(/LE PROGRES Hair Growth Serum/)).toBeInTheDocument();
      expect(screen.getByDisplayValue('25037.7')).toBeInTheDocument();
    });
  });

  it('submits a final bill above the service price without applying a service-price ceiling', async () => {
    fetchApiMock.mockResolvedValue([]);

    const patient = {
      id: 1,
      visits: [
        {
          id: 15,
          status: 'booked',
          visitDate: '2026-07-21T10:00:00.000Z',
          serviceId: 1,
          service: sampleServices[0],
          doctor: { name: 'Anita Das' },
        },
      ],
    };

    renderTab({ patient });

    fireEvent.click(screen.getByText(/2026-07-21 - Botox Treatment/));
    const billInput = await screen.findByPlaceholderText('Enter total treatment bill...');
    fireEvent.change(billInput, { target: { value: '30000' } });
    fireEvent.click(screen.getByRole('button', { name: /Mark as visited/i }));

    await waitFor(() => {
      expect(fetchApiMock).toHaveBeenCalledWith(
        '/api/wellness/visits/15',
        expect.objectContaining({
          method: 'PUT',
          body: JSON.stringify({ status: 'completed', notes: '', amountCharged: 30000 }),
        }),
      );
    });
    expect(screen.queryByText(/Amount cannot be more than/i)).not.toBeInTheDocument();
  });

  it('renders the coupon-adjusted balance and coupon name when couponBreakdown is present', () => {
    const patient = {
      id: 1,
      visits: [
        {
          id: 13,
          status: 'completed',
          visitDate: '2026-07-17T10:00:00.000Z',
          serviceId: 1,
          service: sampleServices[0],
          doctor: { name: 'Anita Das' },
          amountCharged: 7500,
          paymentLinkUrl: 'https://rzp.io/l/visit-13',
          couponBreakdown: {
            baseAmount: 7500,
            discount: 2500,
            excess: 0,
            lockingFee: 0,
            balance: 5000,
            couponCode: 'FLAT2500',
          },
        },
      ],
    };

    renderTab({ patient });

    expect(screen.getByText(/₹7,500/)).toBeInTheDocument();
    expect(screen.getByText(/Coupon FLAT2500/)).toBeInTheDocument();
    expect(screen.getByText(/₹2,500 deducted/)).toBeInTheDocument();
    expect(screen.getByText(/Balance due:/)).toBeInTheDocument();
    expect(screen.getByText(/₹5,000/)).toBeInTheDocument();
  });

  it('renders the coupon-adjusted balance from a string couponBreakdown payload', () => {
    const patient = {
      id: 1,
      visits: [
        {
          id: 14,
          status: 'completed',
          visitDate: '2026-07-16T10:00:00.000Z',
          serviceId: 1,
          service: sampleServices[0],
          doctor: { name: 'Anita Das' },
          amountCharged: 7500,
          paymentLinkUrl: 'https://rzp.io/l/visit-14',
          couponBreakdown: JSON.stringify({
            baseAmount: 7500,
            discount: 2500,
            excess: 0,
            lockingFee: 0,
            balance: 5000,
            couponCode: 'FLAT2500',
          }),
        },
      ],
    };

    renderTab({ patient });

    expect(screen.getByText(/Coupon FLAT2500/)).toBeInTheDocument();
    expect(screen.getByText(/Balance due:/)).toBeInTheDocument();
  });

  it('shows a Paid badge and keeps Copy enabled for a paid completed visit', () => {
    const patient = {
      id: 1,
      visits: [
        {
          id: 12,
          status: 'completed',
          visitDate: '2026-07-18T10:00:00.000Z',
          serviceId: 1,
          service: sampleServices[0],
          doctor: { name: 'Anita Das' },
          amountCharged: 25000,
          paymentLinkUrl: 'https://rzp.io/l/visit-12',
          invoice: { id: 77, status: 'PAID', paidAt: '2026-07-18T10:00:00.000Z' },
        },
      ],
    };

    renderTab({ patient });

    expect(screen.getByText(/Paid/i)).toBeInTheDocument();
    expect(screen.getByDisplayValue('https://rzp.io/l/visit-12')).toBeDisabled();
    expect(screen.getByRole('button', { name: /Copy/i })).toBeEnabled();
    expect(screen.queryByRole('button', { name: /Generate payment link/i })).not.toBeInTheDocument();
  });

  it('handles a backend response that returns paymentLinkUrl instead of url', async () => {
    fetchApiMock.mockResolvedValue({ paymentLinkUrl: 'https://rzp.io/l/visit-11-alt', gateway: 'razorpay' });

    const patient = {
      id: 1,
      visits: [
        {
          id: 11,
          status: 'completed',
          visitDate: '2026-07-19T10:00:00.000Z',
          serviceId: 1,
          service: sampleServices[0],
          doctor: { name: 'Dr. Manose' },
          amountCharged: 18000,
          paymentLinkUrl: null,
        },
      ],
    };

    const { onSaved } = renderTab({ patient });

    fireEvent.click(screen.getByRole('button', { name: /Generate payment link/i }));

    await waitFor(() => {
      expect(onSaved).toHaveBeenCalled();
      expect(notifyObj.success).toHaveBeenCalledWith('Payment link generated and copied');
      expect(navigator.clipboard.writeText).toHaveBeenCalledWith('https://rzp.io/l/visit-11-alt');
    });
    expect(screen.getByDisplayValue('https://rzp.io/l/visit-11-alt')).toBeInTheDocument();
  });

  it('notifies the user when the backend response does not contain a link URL', async () => {
    fetchApiMock.mockResolvedValue({ gateway: 'razorpay' });

    const patient = {
      id: 1,
      visits: [
        {
          id: 11,
          status: 'completed',
          visitDate: '2026-07-19T10:00:00.000Z',
          serviceId: 1,
          service: sampleServices[0],
          doctor: { name: 'Dr. Manose' },
          amountCharged: 18000,
          paymentLinkUrl: null,
        },
      ],
    };

    renderTab({ patient });

    fireEvent.click(screen.getByRole('button', { name: /Generate payment link/i }));

    await waitFor(() => {
      expect(notifyObj.error).toHaveBeenCalledWith(
        'Payment link could not be generated. Please check the gateway configuration.'
      );
    });
    expect(screen.getByRole('button', { name: /Generate payment link/i })).toBeInTheDocument();
  });
});
