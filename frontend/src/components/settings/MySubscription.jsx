import { lazy, Suspense, useContext, useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { Download, FileText, X } from 'lucide-react';
import { AuthContext } from '../../App';
import { fetchApi, getAuthToken } from '../../utils/api';
import { useNotify } from '../../utils/notify';

const Pricing = lazy(() => import('../../pages/Pricing'));

export default function MySubscription() {
  const { subscription } = useContext(AuthContext);
  const notify = useNotify();
  const [currentSubscription, setCurrentSubscription] = useState(subscription);
  const [plans, setPlans] = useState([]);
  const [cancelling, setCancelling] = useState(false);
  const [invoices, setInvoices] = useState([]);
  const [invoicesLoaded, setInvoicesLoaded] = useState(false);
  const [downloadingId, setDownloadingId] = useState(null);
  const [showUpgradePricing, setShowUpgradePricing] = useState(false);
  const [upgradeVisiblePlanCount, setUpgradeVisiblePlanCount] = useState(0);
  const trialStartDate = currentSubscription?.trialStartDate;
  const paidActiveInvoice = invoices.find((invoice) => invoice.status === 'ACTIVE' && new Date(invoice.endDate) > new Date());
  const latestPaidInvoice = invoices.find((invoice) => invoice.razorpayPaymentId);
  const displaySubscription = paidActiveInvoice && currentSubscription?.subscriptionStatus !== 'ACTIVE'
    ? { subscriptionStatus: 'ACTIVE', subscription: paidActiveInvoice }
    : currentSubscription;
  const activePlan = displaySubscription?.subscriptionStatus === 'ACTIVE' ? displaySubscription.subscription : null;
  const billingCurrency = String(activePlan?.currency || latestPaidInvoice?.currency || 'INR').toLowerCase();
  const annualBilling = Number(activePlan?.billingIntervalDays) === 365;
  const planRate = (plan) => {
    const configured = plan?.pricing?.[billingCurrency]?.[annualBilling ? 'annual' : 'monthly'];
    const raw = configured ?? (String(plan?.currency || '').toLowerCase() === billingCurrency ? plan.price : null);
    if (raw == null || raw === '') return NaN;
    return Number(String(raw ?? '').replace(/[^\d.]/g, ''));
  };
  const currentRate = Number(activePlan?.amount) > 0
    ? Number(activePlan.amount) / (annualBilling ? 12 : 1)
    : planRate(plans.find((plan) => plan.name === activePlan?.planName));
  const higherPlans = activePlan && Number.isFinite(currentRate) ? plans.filter((plan) =>
    plan.name !== activePlan.planName && planRate(plan) > currentRate) : [];
  const hasHigherPlan = higherPlans.length > 0;

  useEffect(() => { loadInvoices(); }, []);
  useEffect(() => {
    fetchApi('/api/subscriptions/status', { silent: true }).then((data) => {
      if (data?.subscriptionStatus) setCurrentSubscription(data);
    }).catch(() => {});
    fetchApi('/api/subscriptions/plans', { silent: true }).then((data) => {
      if (Array.isArray(data)) setPlans(data);
    }).catch(() => {});
  }, []);

  const cancelPlan = async () => {
    if (!activePlan?.id) return;
    const confirmed = await notify.confirm({
      title: 'Cancel plan',
      message: 'Cancelling this plan ends access immediately. You will not receive a refund. If you need help, contact customer care before cancelling. Do you still want to cancel?',
      confirmText: 'Yes, cancel plan',
      cancelText: 'Keep my plan',
      destructive: true,
    });
    if (!confirmed) return;
    setCancelling(true);
    try {
      await fetchApi(`/api/subscriptions/${activePlan.id}/cancel`, { method: 'PATCH' });
      window.dispatchEvent(new Event('subscription:changed'));
      const nextStatus = await fetchApi('/api/subscriptions/status', { silent: true });
      if (nextStatus?.subscriptionStatus) setCurrentSubscription(nextStatus);
      await loadInvoices();
      notify.success('Plan cancelled');
    } catch (error) {
      notify.error(error?.message || 'Could not cancel plan');
    } finally {
      setCancelling(false);
    }
  };

  const loadInvoices = async () => {
    try {
      const data = await fetchApi('/api/subscriptions/invoices', { silent: true });
      setInvoices(Array.isArray(data) ? data : []);
    } catch {
      // Non-admin role gets 403  just leave invoices empty, hide the
      // section. Network errors also silently no-op.
      setInvoices([]);
    } finally {
      setInvoicesLoaded(true);
    }
  };

  const downloadInvoicePdf = async (subId, invoiceNum) => {
    setDownloadingId(subId);
    try {
      const token = getAuthToken();
      // Relative path  same-origin via Vite's /api proxy. A VITE_API_URL
      // prefix would make this cross-origin (CORS preflight 401 + mixed-content
      // over HTTPS). See Invoices.jsx downloadPdf for the canonical note.
      const url = `/api/subscriptions/${subId}/invoice.pdf`;
      const res = await fetch(url, { headers: { Authorization: `Bearer ${token}` } });
      if (!res.ok) throw new Error(`Download failed (${res.status})`);
      const blob = await res.blob();
      const link = document.createElement('a');
      link.href = URL.createObjectURL(blob);
      link.download = `${invoiceNum || `subscription-${subId}`}.pdf`;
      link.click();
      URL.revokeObjectURL(link.href);
    } catch (err) {
      notify.error(`Could not download invoice: ${err.message || 'unknown error'}`);
    } finally {
      setDownloadingId(null);
    }
  };

  const describeBillingCycle = (days) => {
    if (days === 365) return 'Annual';
    if (days === 30) return 'Monthly';
    if (days === 90) return 'Quarterly';
    if (days) return `${days}-day cycle`;
    return 'One-time';
  };
  const formatDate = (date) => {
    if (!date) return '';
    return new Date(date).toLocaleDateString('en-IN', {
      year: 'numeric',
      month: 'long',
      day: 'numeric'
    });
  };

  return (
    <div className="my-subscription-page" data-testid="my-subscription">
      {/* Subscription Info Badge */}
      {displaySubscription?.subscriptionStatus === 'TRIAL' && invoicesLoaded ? (
        <div style={{
          background: 'rgba(255, 193, 7, 0.1)',
          border: '1px solid #ffc107',
          borderRadius: '8px',
          padding: '12px 16px',
          marginBottom: '1.5rem'
        }}>
          <div style={{ fontSize: '12px', color: '#ffc107', fontWeight: 'bold', marginBottom: '6px' }}>
            ⏱ FREE TRIAL
          </div>
          <div style={{ fontSize: '14px', color: 'var(--text-primary)', fontWeight: '500', marginBottom: '4px' }}>
            {displaySubscription.trialDaysRemaining || 0} days remaining
          </div>
          {displaySubscription.trialEndsAt && (
            <div style={{ fontSize: '12px', color: 'var(--text-secondary)', marginBottom: '8px' }}>
              Trial ends {formatDate(displaySubscription.trialEndsAt)}
            </div>
          )}
          <a href="/pricing" style={{
            color: '#ffc107',
            fontSize: '12px',
            textDecoration: 'none',
            fontWeight: '600',
            display: 'inline-block'
          }}>
            Upgrade Now →
          </a>
        </div>
      ) : displaySubscription?.subscriptionStatus === 'ACTIVE' && displaySubscription?.subscription ? (
        <div style={{
          background: 'rgba(34, 197, 94, 0.1)',
          border: '1px solid #22c55e',
          borderRadius: '8px',
          padding: '12px 16px',
          marginBottom: '1.5rem',
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          gap: 12,
          flexWrap: 'wrap',
        }}>
          <div>
            <div style={{ fontSize: '12px', color: '#888' }}>Current Plan</div>
            <div style={{ fontSize: '16px', fontWeight: 'bold', color: 'var(--text-primary)' }}>
              {displaySubscription.subscription.planName}
            </div>
            <div style={{ fontSize: '12px', color: '#6b7280', marginTop: 4 }}>
              {describeBillingCycle(displaySubscription.subscription.billingIntervalDays)} billing
            </div>
          </div>
          <div style={{ textAlign: 'right', display: 'flex', alignItems: 'center', gap: 16 }}>
            <div>
              <div style={{ fontSize: '12px', color: '#888' }}>Expires</div>
              <div style={{ fontSize: '16px', color: '#22c55e', fontWeight: '600' }}>
                {formatDate(displaySubscription.subscription.endDate)}
              </div>
            </div>
            {/* Download the most recent paid invoice. Invoices list is
                pre-sorted newest-first so [0] is always the latest payment
                that produced the current ACTIVE subscription. Hidden for
                non-admin roles (the invoices fetch silently 403s for them
                and `invoices` stays empty). */}
            {latestPaidInvoice && (
              <button
                onClick={() => downloadInvoicePdf(latestPaidInvoice.id, latestPaidInvoice.invoiceNum)}
                disabled={downloadingId === latestPaidInvoice.id}
                title="Download the latest invoice as PDF"
                style={{
                  display: 'inline-flex', alignItems: 'center', gap: 6,
                  padding: '8px 14px', fontSize: '13px', fontWeight: 600,
                  background: '#22c55e', color: '#fff', border: 'none',
                  borderRadius: 6, cursor: downloadingId === latestPaidInvoice.id ? 'wait' : 'pointer',
                  opacity: downloadingId === latestPaidInvoice.id ? 0.7 : 1,
                  fontFamily: 'inherit',
                }}
              >
                <Download size={14} />
                {downloadingId === latestPaidInvoice.id ? 'Generating...' : 'Invoice PDF'}
              </button>
            )}
            {hasHigherPlan && <button type="button" className="btn-primary" onClick={() => { setUpgradeVisiblePlanCount(higherPlans.length); setShowUpgradePricing(true); }}>Upgrade plan</button>}
            {activePlan?.id && <button type="button" className="btn-secondary" onClick={cancelPlan} disabled={cancelling}>{cancelling ? 'Cancelling...' : 'Cancel plan'}</button>}
          </div>
        </div>
      ) : null}

      <section aria-labelledby="subscription-history-title" style={{ padding: 20, borderRadius: 10, border: '1px solid var(--border-color)', background: 'var(--modal-bg, #fff)', color: 'var(--text-primary)' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, marginBottom: 16 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <FileText size={18} color="var(--accent-color)" />
            <h3 id="subscription-history-title" style={{ margin: 0, fontSize: '1rem', fontWeight: 600 }}>Subscription History</h3>
          </div>
          </div>
          {!invoicesLoaded ? <p>Loading history...</p> : invoices.length === 0 && !trialStartDate ? <p>No subscription history yet.</p> : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            {trialStartDate && <div style={{ padding: '12px 14px', borderRadius: 8, border: '1px solid var(--border-color)', background: 'var(--subtle-bg-1, transparent)' }}>
              <div style={{ fontSize: '0.9rem', fontWeight: 600 }}>Free trial</div>
              <div style={{ fontSize: '0.75rem', color: 'var(--text-secondary)', marginTop: 2 }}>
                Started {formatDate(trialStartDate)}{subscription?.trialEndsAt ? ` → ${formatDate(subscription.trialEndsAt)}` : ''} · {invoices.length > 0 ? 'Completed' : subscription?.subscriptionStatus === 'TRIAL' ? 'Active' : 'Ended'}
              </div>
            </div>}
            {invoices.map((inv) => (
              <div
                key={inv.id}
                style={{
                  display: 'flex', alignItems: 'center', justifyContent: 'space-between',
                  padding: '12px 14px', borderRadius: 8,
                  border: '1px solid var(--border-color)',
                  background: 'var(--subtle-bg-1, transparent)',
                  gap: 12, flexWrap: 'wrap',
                }}
              >
                <div style={{ minWidth: 0, flex: 1 }}>
                  <div style={{ fontSize: '0.9rem', fontWeight: 600, color: 'var(--text-primary)' }}>
                    {inv.invoiceNum} - {inv.planName} - {describeBillingCycle(inv.billingIntervalDays)}
                  </div>
                  <div style={{ fontSize: '0.75rem', color: 'var(--text-secondary)', marginTop: 2 }}>
                    {formatDate(inv.startDate)}
                    {inv.endDate ? ` → ${formatDate(inv.endDate)}` : ''} · {inv.status === 'SCHEDULED' ? 'Pending (scheduled)' : inv.status}
                  </div>
                </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
                  <div style={{ fontSize: '0.9rem', fontWeight: 600, color: 'var(--text-primary)' }}>
                    {inv.currency === 'INR' ? '₹' : (inv.currency === 'USD' ? '$' : '')}
                    {Number(inv.amount).toLocaleString()}
                  </div>
                  {inv.razorpayPaymentId && <button
                    onClick={() => downloadInvoicePdf(inv.id, inv.invoiceNum)}
                    disabled={downloadingId === inv.id}
                    style={{
                      display: 'inline-flex', alignItems: 'center', gap: 6,
                      padding: '6px 12px', fontSize: '0.78rem', fontWeight: 600,
                      background: 'transparent', color: 'var(--accent-color)',
                      border: '1px solid var(--accent-color)', borderRadius: 6,
                      cursor: downloadingId === inv.id ? 'wait' : 'pointer',
                      opacity: downloadingId === inv.id ? 0.7 : 1,
                      fontFamily: 'inherit',
                    }}
                  >
                    <Download size={12} />
                    {downloadingId === inv.id ? 'Generating...' : 'PDF'}
                  </button>}
                </div>
              </div>
            ))}
          </div>
          )}
      </section>

      {showUpgradePricing && createPortal(
        <div role="dialog" aria-modal="true" aria-labelledby="upgrade-pricing-title" onClick={() => setShowUpgradePricing(false)} style={{ position: 'fixed', inset: 0, zIndex: 20000, display: 'grid', placeItems: 'center', padding: 16, background: 'rgba(15, 23, 42, 0.58)', backdropFilter: 'blur(6px)' }}>
          <div style={{ width: upgradeVisiblePlanCount > 2 ? 'min(1040px, 100%)' : upgradeVisiblePlanCount > 1 ? 'min(920px, 100%)' : 'min(560px, 100%)', maxHeight: '84vh', overflow: 'hidden', display: 'flex', flexDirection: 'column', borderRadius: 14, background: 'var(--modal-bg, #fff)', boxShadow: '0 18px 45px rgba(0,0,0,.25)' }} onClick={(event) => event.stopPropagation()}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, padding: '16px 20px', borderBottom: '1px solid var(--border-color)' }}>
              <div><h2 id="upgrade-pricing-title" style={{ margin: 0, fontSize: '1.2rem' }}>Upgrade your plan</h2><p style={{ margin: '4px 0 0', color: 'var(--text-secondary)', fontSize: '0.85rem' }}>Compare all plans. Your current plan and lower tiers are unavailable; Annual and Monthly only change the billing price.</p></div>
              <button type="button" className="btn-secondary" aria-label="Close upgrade plans" title="Close upgrade plans" onClick={() => setShowUpgradePricing(false)}><X size={18} /></button>
            </div>
            <div style={{ overflowY: 'auto', minHeight: 0 }}>
              <Suspense fallback={<p style={{ padding: 24 }}>Loading upgrade plans...</p>}>
                <Pricing embedded upgradeMinRate={currentRate} upgradeCurrentPlanName={activePlan?.planName} upgradeCurrency={billingCurrency} upgradeAnnual={annualBilling} onVisiblePlansChange={setUpgradeVisiblePlanCount} />
              </Suspense>
            </div>
          </div>
        </div>, document.body
      )}

    </div>
  );
}
