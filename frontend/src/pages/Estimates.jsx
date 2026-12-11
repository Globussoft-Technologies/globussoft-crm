import React, { useState, useEffect, useMemo, useCallback, useRef, useContext } from 'react';
import { FileSpreadsheet, Plus, Trash2, IndianRupee, ArrowRightLeft, X, Download, Mail } from 'lucide-react';
import { fetchApi, getAuthToken } from '../utils/api';
import { useNotify } from '../utils/notify';
import { usePermissions } from '../hooks/usePermissions';
import { AuthContext } from '../appContexts';

const STATUS_CONFIG = {
  Draft:     { color: '#94a3b8', bg: 'rgba(148,163,184,0.15)' },
  Sent:      { color: '#3b82f6', bg: 'rgba(59,130,246,0.15)' },
  Accepted:  { color: '#10b981', bg: 'rgba(16,185,129,0.15)' },
  Rejected:  { color: '#ef4444', bg: 'rgba(239,68,68,0.15)' },
  Converted: { color: '#a855f7', bg: 'rgba(168,85,247,0.15)' },
};

function StatusBadge({ status }) {
  const cfg = STATUS_CONFIG[status] || STATUS_CONFIG.Draft;
  return (
    <span style={{
      padding: '0.2rem 0.7rem', borderRadius: '999px', fontSize: '0.75rem',
      fontWeight: 'bold', backgroundColor: cfg.bg, color: cfg.color,
      border: `1px solid ${cfg.color}33`,
    }}>
      {status}
    </span>
  );
}

import { formatMoney, currencySymbol } from '../utils/money';
import { formatDate } from '../utils/date';
const formatCurrency = (v) => formatMoney(v, { maximumFractionDigits: 2, minimumFractionDigits: 2 });

// #333: every numeric field on a line item now has a sane range. The
// caps were chosen to fit a clinic / SMB CRM (₹9,999,999.99 unit price is
// already 1 crore — anyone needing more than this should be using Deals
// with multi-currency line items, not the lightweight Estimates form),
// and to fit comfortably in the ledger column without overflow.
const QTY_MIN = 1;
const QTY_MAX = 9999;
const UNIT_PRICE_MIN = 0;
const UNIT_PRICE_MAX = 9_999_999.99;
const DISCOUNT_MIN = 0;
const DISCOUNT_MAX = 100;

const EMPTY_LINE_ITEM = { description: '', quantity: 1, unitPrice: 0, discount: 0 };

const INITIAL_FORM = {
  title: '',
  contactId: '',
  dealId: '',
  validUntil: '',
  notes: '',
};

export default function Estimates() {
  const notify = useNotify();
  const { user, tenant } = useContext(AuthContext) || {};
  const { hasPermission, isReady: permissionsReady } = usePermissions();
  const isWellnessTenant = (tenant?.vertical || user?.tenant?.vertical) === 'wellness';
  const canDeleteEstimate = isWellnessTenant
    ? permissionsReady && hasPermission('estimates', 'delete')
    : user?.role === 'ADMIN';
  const [estimates, setEstimates] = useState([]);
  const [estimateStats, setEstimateStats] = useState({ total: null, byStatus: null, totalValue: null });
  const [contacts, setContacts] = useState([]);
  const [deals, setDeals] = useState([]);
  const [form, setForm] = useState(INITIAL_FORM);
  const [lineItems, setLineItems] = useState([{ ...EMPTY_LINE_ITEM }]);
  const [isCreateFormOpen, setIsCreateFormOpen] = useState(false);
  // #257: status pills now actually filter the ledger ('all' | 'Draft' | 'Sent').
  const [statusFilter, setStatusFilter] = useState('all');
  const [pageSize, setPageSize] = useState(10);
  const [currentPage, setCurrentPage] = useState(1);
  const [total, setTotal] = useState(0);
  const [totalPages, setTotalPages] = useState(1);
  const [loading, setLoading] = useState(true);
  const [tableError, setTableError] = useState(null);
  const [reloadTick, setReloadTick] = useState(0);
  const requestId = useRef(0);

  const fetchEstimates = useCallback(async () => {
    const id = ++requestId.current;
    setLoading(true);
    setTableError(null);

    try {
      const qs = new URLSearchParams();
      qs.set('page', String(currentPage));
      qs.set('limit', String(pageSize));
      if (statusFilter !== 'all') qs.set('status', statusFilter);

      const res = await fetchApi(`/api/estimates?${qs.toString()}`);
      if (id !== requestId.current) return;
      const nextRows = Array.isArray(res) ? res : (res?.data || []);
      setEstimates(nextRows);
      const pagination = Array.isArray(res) ? null : res?.pagination;
      if (pagination) {
        setTotal(Number(pagination.total) || 0);
        setTotalPages(Number(pagination.totalPages) || 0);
      } else {
        setTotal(nextRows.length);
        setTotalPages(nextRows.length > 0 ? 1 : 0);
      }
    } catch (err) {
      if (id !== requestId.current) return;
      setTableError(err?.message || 'Failed to load estimates');
    } finally {
      if (id === requestId.current) setLoading(false);
    }
  }, [currentPage, pageSize, statusFilter]);

  const loadStats = useCallback(async () => {
    try {
      const stats = await fetchApi('/api/estimates/stats');
      setEstimateStats({
        total: stats?.total != null ? Number(stats.total) : null,
        byStatus: stats?.byStatus || null,
        totalValue: stats?.totalValue != null ? Number(stats.totalValue) : null,
      });
    } catch {
      // handled by fetchApi
    }
  }, []);

  const loadContactsAndDeals = useCallback(async () => {
    try {
      const [c, d] = await Promise.all([
        fetchApi('/api/contacts'),
        fetchApi('/api/deals'),
      ]);
      setContacts(Array.isArray(c) ? c : []);
      setDeals(Array.isArray(d) ? d : []);
    } catch {
      // handled by fetchApi
    }
  }, []);

  useEffect(() => {
    loadStats();
    loadContactsAndDeals();
  }, [loadStats, loadContactsAndDeals]);

  useEffect(() => {
    fetchEstimates();
  }, [fetchEstimates, reloadTick]);

  const refreshAll = () => {
    loadStats();
    setCurrentPage(1);
    setReloadTick((n) => n + 1);
  };

  const stats = useMemo(() => {
    const byStatus = estimateStats.byStatus || {};
    const draftCount = Number(byStatus.Draft) || estimates.filter((e) => e.status === 'Draft').length;
    const sentCount = Number(byStatus.Sent) || estimates.filter((e) => e.status === 'Sent').length;
    return { draftCount, sentCount };
  }, [estimateStats, estimates]);

  const visibleEstimates = useMemo(() => {
    if (statusFilter === 'all') return estimates;
    return estimates.filter((e) => e.status === statusFilter);
  }, [estimates, statusFilter]);

  // #255 / #288 (dupes): Total Value pill must reflect what the user is
  // actually looking at. Previously this summed the full `estimates` array, so
  // when a status filter (e.g. 'Sent') was applied the pill still totaled
  // every Draft/Rejected/Converted estimate in the DB — e.g. ₹56,010 shown
  // while the 13 visible rows only added up to ~₹1,300. Sum visibleEstimates
  // so the header pill always matches the rendered ledger rows.
  const visibleTotalValue = useMemo(
    () => visibleEstimates.reduce((sum, e) => sum + (Number(e.totalAmount) || 0), 0),
    [visibleEstimates]
  );

  const totalValue = useMemo(
    () => (estimateStats.totalValue != null ? estimateStats.totalValue : visibleTotalValue),
    [estimateStats.totalValue, visibleTotalValue],
  );

  // #333: include a percent discount in the per-line total so the grand
  // total reflects what the customer actually pays.
  const grandTotal = useMemo(() =>
    lineItems.reduce((sum, item) => {
      const q = Number(item.quantity) || 0;
      const p = Number(item.unitPrice) || 0;
      const d = Math.min(Math.max(Number(item.discount) || 0, 0), 100);
      return sum + q * p * (1 - d / 100);
    }, 0),
    [lineItems]
  );

  // #123 / #333: any out-of-range qty / unit price / discount taints the
  // estimate. Block submit + flag totals red whenever any line is bad.
  // Two negatives can multiply to a fake-positive total, so each side is
  // checked independently. NaN / Infinity (e.g. someone pasting a 24-digit
  // price) also fails Number.isFinite and is rejected.
  const hasInvalidLine = useMemo(() =>
    lineItems.some(item => {
      const q = Number(item.quantity);
      const p = Number(item.unitPrice);
      const d = Number(item.discount ?? 0);
      if (!Number.isFinite(q) || q < QTY_MIN || q > QTY_MAX) return true;
      if (!Number.isFinite(p) || p < UNIT_PRICE_MIN || p > UNIT_PRICE_MAX) return true;
      if (!Number.isFinite(d) || d < DISCOUNT_MIN || d > DISCOUNT_MAX) return true;
      return false;
    }),
    [lineItems]
  );

  const handleFormChange = (field, value) => {
    setForm(prev => ({ ...prev, [field]: value }));
  };

  const handleLineItemChange = (index, field, value) => {
    setLineItems(prev => prev.map((item, i) =>
      i === index ? { ...item, [field]: value } : item
    ));
  };

  const addLineItem = () => {
    setLineItems(prev => [...prev, { ...EMPTY_LINE_ITEM }]);
  };

  const removeLineItem = (index) => {
    setLineItems(prev => prev.length <= 1 ? prev : prev.filter((_, i) => i !== index));
  };

  const createEstimate = async (e) => {
    e.preventDefault();
    // #333: re-validate at submit since browser min/max can be bypassed by
    // paste. Reject the create with an inline-style error message that
    // points at exactly which bound was tripped.
    if (hasInvalidLine) {
      notify.error(
        `Each line item needs a quantity in [${QTY_MIN}, ${QTY_MAX}], a unit price in [${UNIT_PRICE_MIN}, ${UNIT_PRICE_MAX.toLocaleString()}], and a discount in [${DISCOUNT_MIN}%, ${DISCOUNT_MAX}%]. Fix them before saving.`
      );
      return;
    }
    try {
      // #333: backend doesn't yet persist a per-line discount column, so
      // fold any Disc% into the unit price before submitting. This keeps
      // the saved totalAmount in sync with the grand total the user sees
      // on screen (otherwise a 10% discount would look applied on the
      // form but disappear when reloaded from the ledger).
      const submittableLineItems = lineItems
        .filter(item => item.description.trim())
        .map(item => {
          const q = Number(item.quantity) || 1;
          const p = Number(item.unitPrice) || 0;
          const d = Math.min(Math.max(Number(item.discount) || 0, 0), 100);
          return {
            description: item.description,
            quantity: q,
            unitPrice: Number((p * (1 - d / 100)).toFixed(2)),
          };
        });
      await fetchApi('/api/estimates', {
        method: 'POST',
        body: JSON.stringify({
          title: form.title,
          contactId: form.contactId || undefined,
          dealId: form.dealId || undefined,
          validUntil: form.validUntil || undefined,
          notes: form.notes || undefined,
          lineItems: submittableLineItems,
        }),
      });
      setForm(INITIAL_FORM);
      setLineItems([{ ...EMPTY_LINE_ITEM }]);
      refreshAll();
    } catch {
      notify.error('Failed to create estimate');
    }
  };

  const convertToInvoice = async (id) => {
    if (!await notify.confirm('Convert this estimate to an invoice?')) return;
    try {
      // #273: surface backend errors (since fetchApi already auto-toasts the
      // server message; a page-level catch would duplicate). On success show a
      // confirmation so the click is never silent.
      const result = await fetchApi(`/api/estimates/${id}/convert`, { method: 'PUT', silent: true });
      const invNum = result?.invoiceNum || result?.invoice?.invoiceNum;
      notify.success(invNum ? `Converted to invoice ${invNum}` : 'Converted to invoice');
      refreshAll();
    } catch (err) {
      // fetchApi auto-toasted the server error; add hint when 400 (likely
      // missing contact/line items) without duplicating the underlying msg.
      if (err.status === 400) {
        notify.info('Tip: make sure the estimate has a contact and at least one line item.');
      }
    }
  };

  // #603: per-row PDF download. Mirrors the Invoices.jsx pattern — fetch
  // with auth header, download blob, trigger anchor click. Pre-fix the
  // user had to navigate into the row to reach the PDF action.
  const downloadPdf = (id, estimateNum) => {
    const token = getAuthToken();
    // Use a relative path so the request stays same-origin and goes through
    // Vite's /api proxy (same as fetchApi). Prefixing with VITE_API_URL turns
    // this into a cross-origin call → CORS preflight that the global auth
    // guard 401s, plus mixed-content blocking when the page is served over
    // HTTPS (devtunnel / prod). Mirrors the Invoices.jsx fix.
    fetch(`/api/estimates/${id}/pdf`, {
      headers: token ? { Authorization: `Bearer ${token}` } : {},
    })
      .then(async (res) => {
        if (!res.ok) {
          let detail = `HTTP ${res.status}`;
          try {
            const body = await res.json();
            if (body?.error) detail = body.error;
          } catch { /* response wasn't JSON — keep the HTTP status */ }
          throw new Error(detail);
        }
        return res.blob();
      })
      .then((blob) => {
        const link = document.createElement('a');
        link.href = URL.createObjectURL(blob);
        link.download = `${estimateNum || 'estimate'}.pdf`;
        link.click();
        URL.revokeObjectURL(link.href);
      })
      .catch((err) => notify.error(`Failed to download PDF: ${err.message}`));
  };

  // #603: per-row email send. Hits the new POST /:id/email endpoint which
  // emails the estimate to its linked contact, persists an EmailMessage
  // (when retention is on per #611) and flips status from Draft → Sent.
  const emailEstimate = async (est) => {
    const num = est.estimateNum || `#${est.id}`;
    const recipient = est.contact?.email;
    if (!recipient) {
      notify.error('Cannot email — link a contact with an email address first.');
      return;
    }
    if (!await notify.confirm({
      title: `Email estimate ${num}?`,
      message: `Send "${est.title}" to ${recipient}?`,
      confirmText: 'Send',
    })) return;
    try {
      const r = await fetchApi(`/api/estimates/${est.id}/email`, {
        method: 'POST',
        body: JSON.stringify({}),
        silent: true,
      });
      if (r?.delivered) notify.success(`Estimate emailed to ${recipient}`);
      else notify.info(`Estimate logged but delivery is pending (no SMTP configured).`);
      refreshAll();
    } catch {
      notify.error('Failed to email estimate');
    }
  };

  const deleteEstimate = async (id) => {
    if (!await notify.confirm({
      title: 'Delete estimate',
      message: 'Delete this estimate? This cannot be undone.',
      confirmText: 'Delete',
      destructive: true,
    })) return;
    try {
      await fetchApi(`/api/estimates/${id}`, { method: 'DELETE' });
      refreshAll();
    } catch {
      notify.error('Failed to delete estimate');
    }
  };

  return (
    <div className="estimates-page" style={{ padding: '2rem', minHeight: '100%', boxSizing: 'border-box', animation: 'fadeIn 0.5s ease-out' }}>
      <header style={{ marginBottom: '2rem' }}>
        <h1 style={{ fontSize: '2rem', fontWeight: 'bold', display: 'flex', alignItems: 'center', gap: '0.75rem' }}>
          <FileSpreadsheet size={26} color="var(--accent-color)" /> Estimates
        </h1>
        <p style={{ color: 'var(--text-secondary)', marginTop: '0.25rem' }}>
          Create estimates, manage line items, and convert to invoices.
        </p>
      </header>

      {/* Summary Stats — pills filter the ledger (#257) */}
      <div className="estimates-toolbar" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '1rem', marginBottom: '1.75rem', flexWrap: 'wrap' }}>
        <div style={{ display: 'flex', gap: '0.75rem', flexWrap: 'wrap' }}>
        <button
          type="button"
          onClick={() => { setStatusFilter('all'); setCurrentPage(1); }}
          aria-pressed={statusFilter === 'all'}
          style={{
            padding: '0.4rem 1rem', borderRadius: '999px', fontSize: '0.8rem', fontWeight: '600',
            background: statusFilter === 'all' ? 'rgba(99,102,241,0.18)' : 'rgba(255,255,255,0.04)',
            color: statusFilter === 'all' ? 'var(--accent-color)' : 'var(--text-secondary)',
            border: `1px solid ${statusFilter === 'all' ? 'rgba(99,102,241,0.35)' : 'var(--border-color)'}`,
            cursor: 'pointer', display: 'flex', alignItems: 'center', gap: '0.4rem',
          }}
        >
          {estimateStats.total ?? estimates.length} All
        </button>
        <button
          type="button"
          onClick={() => { setStatusFilter(statusFilter === 'Draft' ? 'all' : 'Draft'); setCurrentPage(1); }}
          aria-pressed={statusFilter === 'Draft'}
          style={{
            padding: '0.4rem 1rem', borderRadius: '999px', fontSize: '0.8rem', fontWeight: '600',
            background: statusFilter === 'Draft' ? 'rgba(148,163,184,0.25)' : 'rgba(148,163,184,0.1)',
            color: '#94a3b8',
            border: `1px solid ${statusFilter === 'Draft' ? 'rgba(148,163,184,0.6)' : 'rgba(148,163,184,0.3)'}`,
            cursor: 'pointer', display: 'flex', alignItems: 'center', gap: '0.4rem',
          }}
        >
          {stats.draftCount} Drafts
        </button>
        <button
          type="button"
          onClick={() => { setStatusFilter(statusFilter === 'Sent' ? 'all' : 'Sent'); setCurrentPage(1); }}
          aria-pressed={statusFilter === 'Sent'}
          style={{
            padding: '0.4rem 1rem', borderRadius: '999px', fontSize: '0.8rem', fontWeight: '600',
            background: statusFilter === 'Sent' ? 'rgba(59,130,246,0.25)' : 'rgba(59,130,246,0.1)',
            color: '#3b82f6',
            border: `1px solid ${statusFilter === 'Sent' ? 'rgba(59,130,246,0.6)' : 'rgba(59,130,246,0.3)'}`,
            cursor: 'pointer', display: 'flex', alignItems: 'center', gap: '0.4rem',
          }}
        >
          {stats.sentCount} Sent
        </button>
        <span style={{
          padding: '0.4rem 1rem', borderRadius: '999px', fontSize: '0.8rem', fontWeight: '600',
          background: 'rgba(16,185,129,0.1)', color: '#10b981', border: '1px solid rgba(16,185,129,0.3)',
          display: 'flex', alignItems: 'center', gap: '0.4rem',
        }}>
          <IndianRupee size={14} /> Total Value: {formatCurrency(totalValue)}
        </span>
        </div>
        <button
          type="button"
          className="btn-primary"
          onClick={() => setIsCreateFormOpen(true)}
          style={{ display: 'flex', alignItems: 'center', gap: '0.45rem', padding: '0.65rem 1rem', whiteSpace: 'nowrap' }}
        >
          <Plus size={16} /> Create Estimate
        </button>
      </div>

      {isCreateFormOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Create Estimate"
          onClick={(e) => {
            if (e.target === e.currentTarget) setIsCreateFormOpen(false);
          }}
          style={{
            position: 'fixed',
            inset: 0,
            zIndex: 1000,
            background: 'var(--overlay-bg, rgba(0,0,0,0.6))',
            backdropFilter: 'blur(4px)',
            WebkitBackdropFilter: 'blur(4px)',
            display: 'flex',
            alignItems: 'flex-start',
            justifyContent: 'center',
            padding: '2rem 1rem',
            overflowY: 'auto',
          }}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            style={{
                 padding: '1.25rem',
                 width: '600px',
                 maxWidth: '100%',
                 height: 'max-content',
                 minHeight: 0,
                 maxHeight: 'none',
                 overflowY: 'visible',
                 margin: 'auto 0',
                 boxSizing: 'border-box',
                 background: 'var(--modal-bg, var(--bg-color))',
                 backgroundColor: 'var(--modal-bg, var(--bg-color))',
                 borderRadius: '16px',
                 border: '1px solid var(--border-color)',
                 boxShadow: '0 25px 50px -12px rgba(0,0,0,0.28)',
               }}
          >
            <h3 style={{ fontSize: '1.15rem', fontWeight: '600', marginBottom: '1rem', display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '0.5rem' }}>
              <span style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                <Plus size={20} color="var(--accent-color)" /> Create Estimate
              </span>
              <button
                type="button"
                onClick={() => setIsCreateFormOpen(false)}
                style={{
                  background: 'transparent', border: '1px solid var(--border-color)', cursor: 'pointer',
                  color: 'var(--text-secondary)', padding: '0.45rem', borderRadius: '6px',
                  display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
                }}
                aria-label="Close create estimate form"
              >
                <X size={18} />
              </button>
            </h3>
            <form onSubmit={createEstimate} style={{ display: 'flex', flexDirection: 'column', gap: '1rem' }}>

            <div>
              <label style={{ display: 'block', fontSize: '0.875rem', marginBottom: '0.5rem', color: 'var(--text-secondary)' }}>Title</label>
              <input
                type="text"
                className="input-field"
                required
                placeholder="Estimate title"
                value={form.title}
                onChange={e => handleFormChange('title', e.target.value)}
                aria-label="Estimate title"
              />
            </div>

            <div>
              <label style={{ display: 'block', fontSize: '0.875rem', marginBottom: '0.5rem', color: 'var(--text-secondary)' }}>Contact</label>
              <select
                className="input-field"
                value={form.contactId}
                onChange={e => handleFormChange('contactId', e.target.value)}
                style={{ background: 'var(--input-bg)' }}
                aria-label="Contact"
              >
                <option value="">-- Select Contact --</option>
                {contacts.map(c => (
                  <option key={c.id} value={c.id}>{c.name} ({c.email})</option>
                ))}
              </select>
            </div>

            <div>
              <label style={{ display: 'block', fontSize: '0.875rem', marginBottom: '0.5rem', color: 'var(--text-secondary)' }}>Deal (Optional)</label>
              <select
                className="input-field"
                value={form.dealId}
                onChange={e => handleFormChange('dealId', e.target.value)}
                style={{ background: 'var(--input-bg)' }}
                aria-label="Associated deal"
              >
                <option value="">-- No Deal --</option>
                {deals.map(d => (
                  <option key={d.id} value={d.id}>{d.title} - {formatCurrency(d.amount)}</option>
                ))}
              </select>
            </div>

            <div>
              <label style={{ display: 'block', fontSize: '0.875rem', marginBottom: '0.5rem', color: 'var(--text-secondary)' }}>Valid Until</label>
              <input
                type="date"
                className="input-field"
                value={form.validUntil}
                onChange={e => handleFormChange('validUntil', e.target.value)}
                aria-label="Valid until date"
              />
            </div>

            <div>
              <label style={{ display: 'block', fontSize: '0.875rem', marginBottom: '0.5rem', color: 'var(--text-secondary)' }}>Notes</label>
              <textarea
                className="input-field"
                rows={3}
                placeholder="Additional notes..."
                value={form.notes}
                onChange={e => handleFormChange('notes', e.target.value)}
                style={{ resize: 'vertical' }}
                aria-label="Estimate notes"
              />
            </div>

            {/* Line Items */}
            <div>
              <label style={{ display: 'block', fontSize: '0.875rem', marginBottom: '0.75rem', color: 'var(--text-secondary)' }}>Line Items</label>
              <div style={{ display: 'flex', flexDirection: 'column', gap: '1rem' }}>
                {lineItems.map((item, index) => (
                  <div key={index} style={{
                    display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '1rem',
                    padding: '0.8rem', borderRadius: '8px',
                    background: 'rgba(255,255,255,0.02)', border: '1px solid var(--border-color)',
                  }}>
                    <div style={{ gridColumn: '1 / -1' }}>
                      <label style={{ display: 'block', fontSize: '0.7rem', marginBottom: '0.25rem', color: 'var(--text-secondary)' }}>Description</label>
                      <input
                        type="text"
                        className="input-field"
                        placeholder="Item description"
                        value={item.description}
                        onChange={e => handleLineItemChange(index, 'description', e.target.value)}
                        aria-label={`Line item ${index + 1} description`}
                      />
                    </div>
                    <div>
                      <label style={{ display: 'block', fontSize: '0.7rem', marginBottom: '0.25rem', color: 'var(--text-secondary)' }}>Qty</label>
                      <input
                        type="number"
                        min={QTY_MIN}
                        max={QTY_MAX}
                        step="1"
                        className="input-field"
                        value={item.quantity}
                        onChange={e => handleLineItemChange(index, 'quantity', e.target.value)}
                        style={{ color: '#000 !important', colorScheme: 'light', textAlign: 'center' }}
                        aria-label={`Line item ${index + 1} quantity`}
                      />
                    </div>
                    <div>
                      <label style={{ display: 'block', fontSize: '0.7rem', marginBottom: '0.25rem', color: 'var(--text-secondary)' }}>Unit Price</label>
                      <input
                        type="number"
                        step="0.01"
                        min={UNIT_PRICE_MIN}
                        max={UNIT_PRICE_MAX}
                        className="input-field"
                        value={item.unitPrice}
                        onChange={e => handleLineItemChange(index, 'unitPrice', e.target.value)}
                        style={{ color: '#000 !important', colorScheme: 'light', textAlign: 'right' }}
                        aria-label={`Line item ${index + 1} unit price`}
                      />
                    </div>
                    <div>
                      <label style={{ display: 'block', fontSize: '0.7rem', marginBottom: '0.25rem', color: 'var(--text-secondary)' }}>Disc %</label>
                      <input
                        type="number"
                        min={DISCOUNT_MIN}
                        max={DISCOUNT_MAX}
                        step="0.5"
                        className="input-field"
                        value={item.discount ?? 0}
                        onChange={e => handleLineItemChange(index, 'discount', e.target.value)}
                        style={{ color: '#000 !important', colorScheme: 'light', textAlign: 'center' }}
                        aria-label={`Line item ${index + 1} discount percent`}
                      />
                    </div>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-end', gridColumn: '1 / -1' }}>
                      <div style={{ textAlign: 'right', flex: 1 }}>
                        <label style={{ display: 'block', fontSize: '0.7rem', marginBottom: '0.25rem', color: 'var(--text-secondary)' }}>Total</label>
                        {(() => {
                          const q = Number(item.quantity);
                          const p = Number(item.unitPrice);
                          const d = Number(item.discount ?? 0);
                          const lineInvalid =
                            !Number.isFinite(q) || q < QTY_MIN || q > QTY_MAX ||
                            !Number.isFinite(p) || p < UNIT_PRICE_MIN || p > UNIT_PRICE_MAX ||
                            !Number.isFinite(d) || d < DISCOUNT_MIN || d > DISCOUNT_MAX;
                          const lineTotal = lineInvalid
                            ? 0
                            : q * p * (1 - d / 100);
                          return (
                            <span style={{ fontSize: '0.95rem', fontWeight: '600', color: lineInvalid ? '#ef4444' : '#10b981' }}>
                              {formatCurrency(lineTotal)}
                            </span>
                          );
                        })()}
                      </div>
                      <button
                        type="button"
                        onClick={() => removeLineItem(index)}
                        style={{
                          background: 'transparent', border: 'none', cursor: 'pointer',
                          color: 'var(--text-secondary)', padding: '0.5rem', marginLeft: '1rem',
                        }}
                        aria-label={`Remove line item ${index + 1}`}
                      >
                        <X size={18} />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
              <button
                type="button"
                onClick={addLineItem}
                style={{
                  marginTop: '0.75rem', background: 'transparent',
                  border: '1px dashed var(--border-color)', color: 'var(--accent-color)',
                  padding: '0.5rem 1rem', borderRadius: '6px', cursor: 'pointer',
                  fontSize: '0.8rem', width: '100%',
                }}
              >
                + Add Line Item
              </button>

              {/* Grand Total — red whenever any line is invalid (negative qty/price) */}
              <div style={{
                marginTop: '0.8rem', padding: '0.7rem 0.9rem', borderRadius: '8px',
                background: hasInvalidLine ? 'rgba(239,68,68,0.08)' : 'rgba(16,185,129,0.08)',
                border: `1px solid ${hasInvalidLine ? 'rgba(239,68,68,0.3)' : 'rgba(16,185,129,0.2)'}`,
                display: 'flex', justifyContent: 'space-between', alignItems: 'center',
              }}>
                <span style={{ fontWeight: '600', fontSize: '0.9rem' }}>Grand Total</span>
                <span style={{ fontWeight: 'bold', fontSize: '1.1rem', color: hasInvalidLine ? '#ef4444' : '#10b981' }}>
                  {formatCurrency(grandTotal)}
                </span>
              </div>
              {hasInvalidLine && (
                <div style={{ marginTop: '0.5rem', padding: '0.5rem 0.75rem', background: 'rgba(239,68,68,0.08)', border: '1px solid rgba(239,68,68,0.3)', borderRadius: '6px', color: '#ef4444', fontSize: '0.75rem' }}>
                  One or more line items is out of range. Quantity must be {QTY_MIN}–{QTY_MAX}, unit price {UNIT_PRICE_MIN}–{UNIT_PRICE_MAX.toLocaleString()}, discount {DISCOUNT_MIN}–{DISCOUNT_MAX}%.
                </div>
              )}
            </div>

            <div style={{ display: 'flex', gap: '0.75rem', marginTop: '0.25rem', flexWrap: 'wrap' }}>
              <button
                type="button"
                onClick={() => setIsCreateFormOpen(false)}
                style={{
                  padding: '0.9rem 1rem', flex: '1 1 140px',
                  background: 'transparent', border: '1px solid var(--border-color)',
                  color: 'var(--text-secondary)', borderRadius: '6px', cursor: 'pointer',
                }}
              >
                Cancel
              </button>
            <button
              type="submit"
              className="btn-primary"
              disabled={hasInvalidLine}
              title={hasInvalidLine ? `Each line needs qty ${QTY_MIN}–${QTY_MAX}, unit price ≤ ${UNIT_PRICE_MAX.toLocaleString()}, discount ${DISCOUNT_MIN}–${DISCOUNT_MAX}%` : ''}
              style={{
                padding: '0.9rem 1rem', flex: '2 1 220px',
                opacity: hasInvalidLine ? 0.5 : 1,
                cursor: hasInvalidLine ? 'not-allowed' : 'pointer',
              }}
            >
              Create Estimate
              </button>
            </div>
            </form>
          </div>
        </div>
      )}

      {/* Estimates Table */}
      <div className="card estimate-ledger-card" style={{ padding: '2rem' }}>
          <h3 style={{ fontSize: '1.15rem', fontWeight: '600', marginBottom: '1.5rem', display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
            <FileSpreadsheet size={20} color="var(--success-color)" /> Estimate Ledger
          </h3>

          {tableError && (
            <div
              role="alert"
              style={{
                background: 'rgba(239,68,68,0.08)',
                color: '#ef4444',
                padding: '0.75rem',
                borderRadius: 8,
                marginBottom: '1rem',
              }}
            >
              {tableError}
            </div>
          )}

          {loading ? (
            <div style={{ textAlign: 'center', padding: '4rem 2rem', background: 'rgba(255,255,255,0.01)', border: '1px dashed var(--border-color)', borderRadius: '8px' }}>
              <FileSpreadsheet size={48} style={{ opacity: 0.2, margin: '0 auto 1rem', color: 'var(--accent-color)' }} />
              <p style={{ color: 'var(--text-secondary)' }}>Loading estimates...</p>
            </div>
          ) : estimates.length === 0 ? (
            <div style={{ textAlign: 'center', padding: '4rem 2rem', background: 'rgba(255,255,255,0.01)', border: '1px dashed var(--border-color)', borderRadius: '8px' }}>
              <FileSpreadsheet size={48} style={{ opacity: 0.2, margin: '0 auto 1rem', color: 'var(--accent-color)' }} />
              <p style={{ color: 'var(--text-secondary)' }}>No estimates yet. Create one to get started.</p>
            </div>
          ) : (
            <div
              className="estimates-ledger-scroll"
              role="region"
              aria-label="Estimate ledger columns"
              tabIndex={0}
              style={{
                overflowX: 'auto',
                maxWidth: '100%',
                border: '1px solid var(--border-color)',
                borderRadius: 4,
                background: 'var(--surface-color)',
              }}
            >
              <table
                className="estimates-ledger-table"
                style={{ width: '100%', minWidth: 0, tableLayout: 'fixed', borderCollapse: 'separate', borderSpacing: 0, fontSize: '0.875rem' }}
                role="table"
                aria-label="Estimates table"
              >
                <colgroup>
                  <col style={{ width: '10%' }} />
                  <col style={{ width: '18%' }} />
                  <col style={{ width: '11%' }} />
                  <col style={{ width: '10%' }} />
                  <col style={{ width: '9%' }} />
                  <col style={{ width: '10%' }} />
                  <col style={{ width: '6%' }} />
                  <col style={{ width: '26%' }} />
                </colgroup>
                <thead>
                  <tr style={{ textAlign: 'left' }}>
                    {['Est #', 'Title', 'Contact', 'Total', 'Status', 'Valid Until', 'Items', 'Actions'].map(h => (
                      <th key={h} style={{
                        position: 'sticky',
                        top: 0,
                        zIndex: 3,
                        padding: '0.75rem 0.5rem', color: 'var(--text-secondary)', fontWeight: '600',
                        fontSize: '0.75rem', textTransform: 'uppercase', letterSpacing: '0.05em',
                        background: 'var(--bg-color)',
                        backgroundClip: 'padding-box',
                        boxShadow: 'inset 0 -1px 0 var(--border-color)',
                        // ...(h === 'Actions' ? { textAlign: 'right' } : {}),
                      }}>{h}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {visibleEstimates.map(est => (
                    <tr
                      key={est.id}
                      style={{ borderBottom: '1px solid var(--border-color)', transition: 'background 0.15s' }}
                      onMouseOver={e => e.currentTarget.style.background = 'rgba(255,255,255,0.03)'}
                      onMouseOut={e => e.currentTarget.style.background = 'transparent'}
                    >
                      <td title={est.estimateNum} style={{ padding: '1rem 0.5rem', fontSize: '0.75rem', fontWeight: '600', letterSpacing: '0.03em' }}>
                        {est.estimateNum}
                      </td>
                      <td title={est.title} style={{ padding: '1rem 0.5rem' }}>{est.title}</td>
                      <td title={est.contact?.name || '-'} style={{ padding: '1rem 0.5rem', color: 'var(--text-secondary)' }}>
                        {est.contact?.name || '-'}
                      </td>
                      <td style={{ padding: '1rem 0.5rem' }}>
                        {/* #256: removed the hardcoded $ IndianRupee — formatCurrency()
                            already prefixes the right symbol from tenant.defaultCurrency,
                            so wellness/India tenants no longer see '$ ₹100.00'. Mirrors
                            the same fix applied in Invoices.jsx (#242). */}
                        <span style={{ color: 'var(--success-color)', fontWeight: 600 }}>{formatCurrency(est.totalAmount)}</span>
                      </td>
                      <td style={{ padding: '1rem 0.5rem' }}>
                        <StatusBadge status={est.status} />
                      </td>
                      <td style={{ padding: '1rem 0.5rem', color: 'var(--text-secondary)' }}>
                        {est.validUntil ? formatDate(est.validUntil) : '-'}
                      </td>
                      <td style={{ padding: '1rem 0.5rem', color: 'var(--text-secondary)' }}>
                        {est.lineItems?.length || 0}
                      </td>
                      <td style={{ padding: '1rem 0.5rem', textAlign: 'right' }}>
                        {/* #603: per-row PDF / Email / Convert / Delete actions.
                            Mirrors the row-action set already in Invoices.jsx
                            so estimates work matches user expectation. */}
                        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '0.4rem', flexWrap: 'nowrap' }}>
                          <button
                            onClick={() => downloadPdf(est.id, est.estimateNum)}
                            style={{
                              display: 'flex', alignItems: 'center', gap: '0.3rem',
                              background: 'rgba(59,130,246,0.15)', color: '#3b82f6', border: '1px solid rgba(59,130,246,0.3)',
                              padding: '0.4rem 0.5rem', fontSize: '0.8rem', borderRadius: '6px',
                              cursor: 'pointer',
                            }}
                            aria-label={`Download PDF for estimate ${est.estimateNum}`}
                          >
                            <Download size={14} /><span>PDF</span>
                          </button>
                          <button
                            onClick={() => emailEstimate(est)}
                            disabled={!est.contact?.email}
                            title={est.contact?.email ? `Email to ${est.contact.email}` : 'Link a contact with an email address first'}
                            style={{
                              display: 'flex', alignItems: 'center', gap: '0.3rem',
                              background: 'rgba(16,185,129,0.12)', color: '#10b981', border: '1px solid rgba(16,185,129,0.3)',
                              padding: '0.4rem 0.5rem', fontSize: '0.8rem', borderRadius: '6px',
                              cursor: est.contact?.email ? 'pointer' : 'not-allowed',
                              opacity: est.contact?.email ? 1 : 0.5,
                            }}
                            aria-label={`Email estimate ${est.estimateNum}`}
                          >
                            <Mail size={14} /><span>Email</span>
                          </button>
                          {est.status !== 'Converted' && (
                            <button
                              onClick={() => convertToInvoice(est.id)}
                              style={{
                                display: 'flex', alignItems: 'center', gap: '0.3rem',
                                background: 'rgba(168,85,247,0.15)', color: '#a855f7', border: '1px solid rgba(168,85,247,0.3)',
                                padding: '0.4rem 0.5rem', fontSize: '0.8rem', borderRadius: '6px',
                                cursor: 'pointer',
                              }}
                              aria-label={`Convert estimate ${est.estimateNum} to invoice`}
                            >
                              <ArrowRightLeft size={14} /><span>Convert</span>
                            </button>
                          )}
                          {canDeleteEstimate && (
                            <button
                              onClick={() => deleteEstimate(est.id)}
                              style={{
                                background: 'transparent', border: '1px solid rgba(239,68,68,0.3)',
                                color: 'var(--text-secondary)', cursor: 'pointer',
                                display: 'flex', alignItems: 'center', gap: '0.3rem',
                                fontSize: '0.8rem', padding: '0.4rem 0.5rem', borderRadius: '6px',
                              }}
                              onMouseOver={e => e.currentTarget.style.color = '#ef4444'}
                              onMouseOut={e => e.currentTarget.style.color = 'var(--text-secondary)'}
                              aria-label={`Delete estimate ${est.estimateNum}`}
                            >
                              <Trash2 size={14} /><span>Delete</span>
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {!loading && estimates.length > 0 && (
            <div style={{ display: 'flex', justifyContent: 'center', alignItems: 'center', gap: '1rem', marginTop: '1rem', flexWrap: 'wrap' }}>
              <button
                type="button"
                onClick={() => setCurrentPage((page) => Math.max(1, page - 1))}
                disabled={currentPage === 1}
                style={{ padding: '0.5rem 1rem', borderRadius: 6, border: '1px solid var(--border-color)', background: 'var(--surface-color)', color: 'var(--text-primary)', cursor: currentPage === 1 ? 'not-allowed' : 'pointer', opacity: currentPage === 1 ? 0.5 : 1 }}
              >
                Previous
              </button>
              <span style={{ color: 'var(--text-secondary)', fontSize: '0.875rem' }}>Page {currentPage} of {Math.max(totalPages, 1)}{total > 0 ? ` (${total} total)` : ''}</span>
              <button
                type="button"
                onClick={() => setCurrentPage((page) => Math.min(Math.max(totalPages, 1), page + 1))}
                disabled={currentPage >= Math.max(totalPages, 1)}
                style={{ padding: '0.5rem 1rem', borderRadius: 6, border: '1px solid var(--border-color)', background: 'var(--surface-color)', color: 'var(--text-primary)', cursor: currentPage >= Math.max(totalPages, 1) ? 'not-allowed' : 'pointer', opacity: currentPage >= Math.max(totalPages, 1) ? 0.5 : 1 }}
              >
                Next
              </button>
              <label style={{ color: 'var(--text-secondary)', fontSize: '0.875rem', display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                Rows per page
                <select
                  value={pageSize}
                  onChange={(e) => { setPageSize(Number(e.target.value) || 10); setCurrentPage(1); }}
                  aria-label="Rows per page"
                  style={{ padding: '0.5rem', borderRadius: 6, border: '1px solid var(--border-color)', background: 'var(--surface-color)', color: 'var(--text-primary)' }}
                >
                  <option value={10}>10</option>
                  <option value={25}>25</option>
                  <option value={50}>50</option>
                </select>
              </label>
            </div>
          )}
        </div>
      <style>{`
        @keyframes fadeIn { from { opacity: 0; transform: translateY(8px); } to { opacity: 1; transform: none; } }
        .estimate-ledger-card:hover {
          transform: none;
          box-shadow: 0 4px 15px rgba(0, 0, 0, 0.2);
          border-color: var(--border-color);
        }
        .estimate-ledger-card::before { display: none; }
        /* Estimates visual refresh: use a calmer dashboard hierarchy and keep
           the dense ledger readable without making the surrounding page feel
           like one oversized white block. */
        .estimates-page {
          max-width: 1480px;
          margin: 0 auto;
          padding: clamp(1rem, 2.2vw, 2.25rem) !important;
        }
        .estimates-page > header {
          margin-bottom: clamp(1rem, 2vw, 1.75rem) !important;
        }
        .estimates-page > header h1 {
          font-size: clamp(1.35rem, 2.15vw, 2rem) !important;
          letter-spacing: -0.025em;
          gap: 0.55rem !important;
        }
        .estimates-page > header h1 svg { width: 20px; height: 20px; }
        .estimates-page > header p {
          margin-top: 0.4rem !important;
          font-size: clamp(0.72rem, 0.9vw, 0.875rem) !important;
        }
        .estimates-toolbar {
          align-items: stretch !important;
          gap: 0.85rem !important;
          margin-bottom: 1.25rem !important;
        }
        .estimates-toolbar > div:first-child {
          gap: 0.5rem !important;
          align-items: center;
        }
        .estimates-toolbar > div:first-child > button,
        .estimates-toolbar > div:first-child > span {
          min-height: 34px;
          padding: 0.45rem 0.75rem !important;
          border-radius: 10px !important;
          font-size: 0.75rem !important;
          letter-spacing: 0.01em;
        }
        .estimates-toolbar > div:first-child > span svg {
          width: 14px;
          height: 14px;
        }
        .estimates-toolbar > .btn-primary {
          min-height: 36px;
          align-self: center;
          border-radius: 10px !important;
          padding: 0.55rem 0.9rem !important;
          box-shadow: 0 7px 16px rgba(79, 70, 229, 0.2);
        }
        .estimates-toolbar > .btn-primary svg { width: 15px; height: 15px; }
        .estimate-ledger-card {
          padding: clamp(0.85rem, 1.5vw, 1.45rem) !important;
          border: 1px solid color-mix(in srgb, var(--border-color) 82%, transparent);
          border-radius: 16px !important;
          box-shadow: 0 12px 30px rgba(15, 23, 42, 0.09) !important;
        }
        .estimate-ledger-card > h3 {
          margin-bottom: 1rem !important;
          padding: 0 0.15rem;
          font-size: 0.95rem !important;
          letter-spacing: -0.01em;
        }
        .estimate-ledger-card > h3 svg { width: 16px; height: 16px; }
        .estimates-ledger-scroll {
          container: estimates-ledger / inline-size;
          display: block;
          width: 100%;
          min-width: 0;
          max-width: 100%;
          overflow-x: auto !important;
          overflow-y: hidden;
          border-radius: 10px !important;
          scrollbar-width: auto;
          scrollbar-color: var(--scrollbar-thumb) color-mix(in srgb, var(--border-color) 55%, transparent);
          overscroll-behavior-x: contain;
        }
        .estimates-ledger-scroll::-webkit-scrollbar {
          height: 10px;
        }
        .estimates-ledger-scroll::-webkit-scrollbar-track {
          background: color-mix(in srgb, var(--border-color) 45%, transparent);
          border-radius: 999px;
        }
        .estimates-ledger-scroll::-webkit-scrollbar-thumb {
          background: var(--scrollbar-thumb);
          border-radius: 999px;
        }
        .estimates-ledger-scroll::-webkit-scrollbar-thumb:hover {
          background: var(--scrollbar-thumb-hover);
        }
        .estimates-ledger-table {
          min-width: clamp(760px, 78vw, 1120px) !important;
        }
        .estimates-ledger-table th {
          background: color-mix(in srgb, var(--bg-color) 88%, var(--surface-color)) !important;
          color: var(--text-secondary) !important;
          padding: 0.55rem 0.6rem !important;
          font-size: 0.68rem !important;
          letter-spacing: 0.055em !important;
        }
        .estimates-ledger-table td {
          padding: 0.62rem 0.6rem !important;
          font-size: 0.78rem !important;
          line-height: 1.25;
          border-bottom: 1px solid color-mix(in srgb, var(--border-color) 75%, transparent);
        }
        .estimates-ledger-table tbody tr:last-child td { border-bottom: 0; }
        .estimates-ledger-table tbody tr:hover td {
          background: color-mix(in srgb, var(--accent-color) 5%, transparent) !important;
        }
        .estimates-ledger-table td:last-child > div {
          gap: 0.32rem !important;
          justify-content: flex-start !important;
        }
        .estimates-ledger-table td:last-child {
          text-align: left !important;
        }
        .estimates-ledger-table td:last-child button {
          min-height: 30px;
          padding: 0.3rem 0.48rem !important;
          border-radius: 8px !important;
          font-size: 0.72rem !important;
          line-height: 1.1;
        }
        .estimates-ledger-table td:last-child button svg {
          width: 13px !important;
          height: 13px !important;
        }
        @container estimates-ledger (max-width: 780px) {
          .estimates-ledger-scroll {
            overflow-x: auto !important;
          }
          .estimates-ledger-table {
            min-width: 760px !important;
            width: 100% !important;
          }
          .estimates-ledger-table col:nth-child(1) { width: 11% !important; }
          .estimates-ledger-table col:nth-child(2) { width: 11% !important; }
          .estimates-ledger-table col:nth-child(3) { width: 11% !important; }
          .estimates-ledger-table col:nth-child(4) { width: 11% !important; }
          .estimates-ledger-table col:nth-child(5) { width: 12% !important; }
          .estimates-ledger-table col:nth-child(6) { width: 12% !important; }
          .estimates-ledger-table col:nth-child(7) { width: 7% !important; }
          .estimates-ledger-table col:nth-child(8) { width: 25% !important; }
          .estimates-ledger-table td:nth-child(5) > span {
            padding: 0.18rem 0.4rem !important;
            font-size: 0.62rem !important;
            white-space: nowrap;
          }
          .estimates-ledger-table td:last-child > div {
            gap: clamp(0.08rem, 0.35cqw, 0.25rem) !important;
            flex-wrap: nowrap !important;
          }
          .estimates-ledger-table td:last-child button {
            min-width: 0 !important;
            flex: 0 0 auto !important;
            width: 30px !important;
            height: 28px !important;
            justify-content: center !important;
            padding: 0 !important;
            gap: 0 !important;
            font-size: 0 !important;
          }
          .estimates-ledger-table td:last-child button > span {
            display: none !important;
          }
          .estimates-ledger-table td:last-child button svg {
            width: clamp(9px, 1.45cqw, 12px) !important;
            height: clamp(9px, 1.45cqw, 12px) !important;
          }
        }
        .estimate-ledger-card > div:last-child {
          margin-top: 1rem !important;
          gap: 0.6rem !important;
        }
        .estimate-ledger-card > div:last-child > button {
          min-height: 34px;
          padding: 0.4rem 0.72rem !important;
          border-radius: 8px !important;
          font-size: 0.75rem !important;
        }
        .estimate-ledger-card > div:last-child > span,
        .estimate-ledger-card > div:last-child > label {
          font-size: 0.75rem !important;
        }
        .estimate-ledger-card > div:last-child select {
          min-height: 34px;
          padding: 0.35rem 0.55rem !important;
          border-radius: 8px !important;
        }
        .estimates-ledger-table th,
        .estimates-ledger-table td {
          white-space: nowrap;
          overflow: hidden;
          text-overflow: ellipsis;
        }
        .estimates-ledger-table td:last-child button {
          flex-shrink: 0;
          white-space: nowrap;
        }
        }
        /* #513: collapse the 1fr 2fr two-column layout to a single stack on mobile.
           Same pattern as #478 (Tickets) and #480 (Tasks). minmax(0, ...) on the
           desktop grid prevents form-field min-content from forcing the column
           wider than 1fr would allow. */
        @media (max-width: 768px) {
          .estimates-page { padding: 1rem !important; }
          .estimates-grid { grid-template-columns: 1fr !important; gap: 1.25rem !important; }
          .estimates-page .card { padding: 1.25rem !important; }
        }
      `}</style>
    </div>
  );
}
