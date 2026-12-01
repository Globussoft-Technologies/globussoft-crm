import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { BarChart3, TrendingUp, Stethoscope, MapPin, Package, Upload, Loader2, Database, AlertTriangle, Info, Users, Layers, CreditCard, Receipt } from 'lucide-react';
import { fetchApi, getAuthToken } from '../../utils/api';
import { formatMoney } from '../../utils/money';
import { formatPercent } from '../../utils/percent';
import Avatar from '../../components/Avatar';
import { DateRangeFilter, resolveDateRangeYmd } from '../../components/wellness/DateRangeFilter';
import ProductSalesImportModal from '../../components/wellness/ProductSalesImportModal';
import { DashboardBackLink } from '../../components/PageHeader';

const TABS = [
  { key: 'pnl', label: 'Sales by Services', icon: BarChart3 },
  { key: 'pro', label: 'Sales by Staff', icon: Stethoscope },
  { key: 'prod', label: 'Sales by Products', icon: Package },
  { key: 'cust', label: 'Sales by Customers', icon: Users },
  { key: 'summary', label: 'Product Summary', icon: Layers },
  { key: 'pay', label: 'Payments by Mode', icon: CreditCard },
  { key: 'exp', label: 'Expense Summary', icon: Receipt },
  { key: 'loc', label: 'Per Location', icon: MapPin },
  { key: 'att', label: 'Marketing Attribution', icon: TrendingUp },
];

const ENDPOINTS = {
  pnl: '/api/wellness/reports/pnl-by-service',
  pro: '/api/wellness/reports/per-professional',
  prod: '/api/wellness/reports/per-product',
  cust: '/api/wellness/reports/sales-by-customer',
  summary: '/api/wellness/reports/product-summary',
  pay: '/api/wellness/reports/payments-by-mode',
  exp: '/api/wellness/reports/expense-summary',
  loc: '/api/wellness/reports/per-location',
  att: '/api/wellness/reports/attribution',
};

// #227: each tab maps to a base export filename and the same backend endpoint
// stem; we just append .csv / .pdf to the JSON endpoint to hit the export
// siblings.
const EXPORT_BASENAMES = {
  pnl: 'pnl-by-service',
  pro: 'per-professional',
  prod: 'per-product',
  cust: 'sales-by-customer',
  summary: 'product-summary',
  pay: 'payments-by-mode',
  exp: 'expense-summary',
  loc: 'per-location',
  att: 'attribution',
};

const REPORT_PAGE_SIZE = 10;

// YYYY-MM-DD from an ISO timestamp, for naming an imported snapshot's period.
const ymdLabel = (value) => {
  if (!value) return '?';
  try {
    return new Date(value).toISOString().slice(0, 10);
  } catch {
    return '?';
  }
};

function getRowKey(tab, row) {
  if (tab === 'att') return row?.source || JSON.stringify(row);
  // Per-product rows are keyed on a synthetic `key` ("p:<productId>" or
  // "n:<name>") because an imported snapshot can name a product the
  // catalogue has never heard of — there is no id to dedupe on.
  if (tab === 'prod') return row?.key || row?.name || JSON.stringify(row);
  return row?.id ?? JSON.stringify(row);
}

const TABLE_CARD_STYLE = {
  padding: 0,
  overflow: 'hidden',
  minHeight: 0,
  display: 'flex',
  flexDirection: 'column',
  borderRadius: '16px',
};

const TABLE_SCROLL_STYLE = {
  overflow: 'auto',
  minHeight: 0,
  maxHeight: 'calc(100vh - 360px)',
};

const STICKY_TH_STYLE = {
  position: 'sticky',
  top: 0,
  zIndex: 2,
  background: 'var(--surface-color)',
  backdropFilter: 'blur(10px)',
};

function ReportTableShell({ scrollRef, sentinelRef, loadingMore, hasMore, children }) {
  return (
    <div className="glass wellness-reports-table-shell" style={TABLE_CARD_STYLE}>
      <div ref={scrollRef} style={TABLE_SCROLL_STYLE}>
        {children}
        <div ref={sentinelRef} aria-hidden="true" style={{ height: '1px' }} />
        {loadingMore && (
          <div style={{ textAlign: 'center', padding: '0.9rem 0', color: 'var(--text-secondary)', fontSize: '0.85rem' }}>
            Loading more report rows...
          </div>
        )}
        {!hasMore && (
          <div style={{ textAlign: 'center', padding: '0.5rem 0 0', color: 'var(--text-secondary)', fontSize: '0.8rem' }}>
            End of results
          </div>
        )}
      </div>
    </div>
  );
}

export default function Reports() {
  const navigate = useNavigate();
  const [tab, setTab] = useState('pnl');
  // Reports require a window — opt out of "All time" and default to last30
  // (matches the prior 30-day default).
  const [filter, setFilter] = useState({ preset: 'last30', start: '', end: '' });
  const [from, to] = resolveDateRangeYmd(filter);
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [hasMore, setHasMore] = useState(true);
  // #227: a single in-flight flag covers all export buttons — clicking one
  // disables the others for the same tab while we wait, mirroring the UX of
  // the prescription-PDF button in PatientDetail.jsx.
  const [exporting, setExporting] = useState(null); // 'csv' | 'xlsx' | 'pdf' | null
  const [exportError, setExportError] = useState(null);
  // Per Product only — the snapshot importer that backfills product sales
  // from the clinic's previous system until POS has history of its own.
  const [importOpen, setImportOpen] = useState(false);
  const scrollContainerRef = useRef(null);
  const sentinelRef = useRef(null);
  const requestSeqRef = useRef(0);
  const cursorRef = useRef(null);
  const loadingRef = useRef(true);
  const loadingMoreRef = useRef(false);
  const hasMoreRef = useRef(true);

  const resetReportState = () => {
    cursorRef.current = null;
    loadingRef.current = true;
    loadingMoreRef.current = false;
    hasMoreRef.current = true;
    setData(null);
    setLoading(true);
    setLoadingMore(false);
    setHasMore(true);
  };

  const handleTabChange = (nextTab) => {
    if (nextTab === tab) return;
    requestSeqRef.current += 1;
    resetReportState();
    setTab(nextTab);
  };

  const load = ({ reset = false } = {}) => {
    if (!from || !to) return; // 'custom' preset with no dates yet — skip fetch
    const requestId = ++requestSeqRef.current;
    if (reset) {
      resetReportState();
    } else {
      loadingMoreRef.current = true;
      setLoadingMore(true);
    }

    const params = new URLSearchParams({
      from: `${from}T00:00:00`,
      to: `${to}T23:59:59`,
      limit: String(REPORT_PAGE_SIZE),
    });
    if (!reset && cursorRef.current) params.set('cursor', cursorRef.current);

    fetchApi(`${ENDPOINTS[tab]}?${params.toString()}`)
      .then((response) => {
        if (requestId !== requestSeqRef.current) return;
        const rows = Array.isArray(response?.rows) ? response.rows : [];
        const pagination = response?.pagination || {
          limit: REPORT_PAGE_SIZE,
          total: rows.length,
          hasMore: rows.length === REPORT_PAGE_SIZE,
          nextCursor: null,
        };
        const nextCursor = typeof pagination.nextCursor === 'string' ? pagination.nextCursor : null;
        const hasMore = !!pagination.hasMore;
        cursorRef.current = nextCursor;
        hasMoreRef.current = hasMore;
        setHasMore(hasMore);
        setData((current) => {
          const existingRows = reset ? [] : (Array.isArray(current?.rows) ? current.rows : []);
          const mergedRows = Array.from(
            new Map([...existingRows, ...rows].map((row) => [getRowKey(tab, row), row])).values(),
          );
          return {
            ...response,
            rows: mergedRows,
            pagination: {
              ...pagination,
              nextCursor,
              hasMore,
            },
          };
        });
      })
      .catch(() => {
        if (requestId !== requestSeqRef.current) return;
        if (reset) setData(null);
        cursorRef.current = null;
        hasMoreRef.current = false;
        setHasMore(false);
      })
      .finally(() => {
        if (requestId !== requestSeqRef.current) return;
        loadingRef.current = false;
        loadingMoreRef.current = false;
        setLoading(false);
        setLoadingMore(false);
      });
  };
  // #433: debounce the date-range driven re-fetch. Pre-fix every keystroke
  // in the From/To input (`type=date`) refired `load()`; typing a full
  // ISO date `2026-04-01` produced ~10 in-flight requests, log spam, and
  // racy state transitions. tab changes still fire immediately (debounce
  // only the date side); the cleanup function cancels the timer so a new
  // keystroke restarts the wait.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => {
    // tab changes have no debounce-worthy spam pattern (single click)
    const t = setTimeout(() => load({ reset: true }), 350);
    return () => clearTimeout(t);
  }, [tab, from, to]);

  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (loading || loadingMore || !hasMore) return undefined;
    const node = sentinelRef.current;
    const root = scrollContainerRef.current;
    if (!node || typeof IntersectionObserver === 'undefined') return undefined;

    const observer = new IntersectionObserver((entries) => {
      if (!entries.some((entry) => entry.isIntersecting)) return;
      if (loadingRef.current || loadingMoreRef.current || !hasMoreRef.current) return;
      load({ reset: false });
    }, { root, rootMargin: '300px 0px' });

    observer.observe(node);
    return () => observer.disconnect();
  }, [loading, loadingMore, hasMore, tab, from, to]);
// #227: export downloader. We use raw fetch so we can stream the binary
  // body into a blob URL — fetchApi assumes JSON. Same pattern used by the
  // RxDetailModal "Download PDF" button in PatientDetail.jsx.
  const downloadExport = async (format) => {
    if (!from || !to) {
      setExportError('Pick a date range before exporting.');
      return;
    }
    setExporting(format);
    setExportError(null);
    try {
      const token = getAuthToken();
      const url = `${ENDPOINTS[tab]}.${format}?from=${from}T00:00:00&to=${to}T23:59:59`;
      const res = await fetch(url, {
        headers: token ? { Authorization: `Bearer ${token}` } : {},
      });
      if (!res.ok) {
        let msg = `Export failed (${res.status})`;
        try {
          const err = await res.json();
          if (err?.error) msg = err.error;
        } catch { /* binary body, leave default */ }
        throw new Error(msg);
      }
      const blob = await res.blob();
      const blobUrl = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = blobUrl;
      a.download = `${EXPORT_BASENAMES[tab]}-${from}-to-${to}.${format}`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      // Same 60s revoke as the Rx download — gives the browser time to
      // actually persist the file before we drop the reference.
      setTimeout(() => URL.revokeObjectURL(blobUrl), 60_000);
    } catch (err) {
      setExportError(err.message || 'Export failed');
    } finally {
      setExporting(null);
    }
  };

  const exportActions = (
    <>
      {exportError && (
        <div role="alert" style={{ color: 'var(--danger-color)', fontSize: '0.8rem', marginRight: 'auto' }}>
          {exportError}
        </div>
      )}
      {tab === 'prod' && (
        <button
          type="button"
          onClick={() => setImportOpen(true)}
          aria-label="Import product sales from a CSV or Excel file"
          style={exportBtn(false)}
        >
          <Database size={14} /> Import sales data
        </button>
      )}
      <button
        type="button"
        onClick={() => downloadExport('csv')}
        disabled={loading || !!exporting}
        aria-label="Export this report as CSV"
        style={exportBtn(exporting === 'csv')}
      >
        {exporting === 'csv'
          ? <Loader2 size={14} style={{ animation: 'spin 1s linear infinite' }} />
          : <Upload size={14} />}
        Export CSV
      </button>
      <button
        type="button"
        onClick={() => downloadExport('xlsx')}
        disabled={loading || !!exporting}
        aria-label="Export this report as Excel"
        style={exportBtn(exporting === 'xlsx')}
      >
        {exporting === 'xlsx'
          ? <Loader2 size={14} style={{ animation: 'spin 1s linear infinite' }} />
          : <Upload size={14} />}
        Export Excel
      </button>
      <button
        type="button"
        onClick={() => downloadExport('pdf')}
        disabled={loading || !!exporting}
        aria-label="Export this report as PDF"
        style={exportBtn(exporting === 'pdf')}
      >
        {exporting === 'pdf'
          ? <Loader2 size={14} style={{ animation: 'spin 1s linear infinite' }} />
          : <Upload size={14} />}
        Export PDF
      </button>
    </>
  );

  return (
    <div className="wellness-reports-page" style={{ padding: '2rem', animation: 'fadeIn 0.5s ease-out' }}>
      <DashboardBackLink />
      <header style={{ marginBottom: '1.25rem' }}>
        <h1 style={{ fontSize: '1.75rem', fontWeight: 600, display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
          <BarChart3 size={24} /> Reports
        </h1>
        <p style={{ color: 'var(--text-secondary)', marginTop: '0.25rem' }}>
          Profit, contribution, and team performance — filterable by date.
        </p>
      </header>

      <div className="wellness-reports-tabs" data-testid="reports-tabs" style={{ display: 'flex', gap: '0.5rem', marginBottom: '1.5rem', flexWrap: 'wrap', alignItems: 'center' }}>
        {TABS.map((t) => {
          const Icon = t.icon;
          return (
            <button key={t.key} onClick={() => handleTabChange(t.key)}
              style={{ display: 'flex', alignItems: 'center', gap: '0.4rem', padding: '0.5rem 1rem',
                minHeight: 36,
                background: tab === t.key ? 'var(--accent-color)' : 'var(--surface-color)',
                color: tab === t.key ? 'var(--accent-text, #fff)' : 'var(--text-primary)',
                border: `1px solid ${tab === t.key ? 'var(--accent-color)' : 'var(--border-color)'}`,
                borderRadius: 8, cursor: 'pointer', fontSize: '0.85rem', fontWeight: tab === t.key ? 600 : 500,
                boxShadow: 'var(--shadow-sm, none)' }}>
              <Icon size={14} /> {t.label}
            </button>
          );
        })}
      </div>

      <div
        className="wellness-reports-controls"
        data-testid="reports-controls"
        style={{ display: 'flex', alignItems: 'center', gap: '1rem', marginTop: 0, marginBottom: '1.5rem', flexWrap: 'wrap' }}
      >
        <DateRangeFilter value={filter} onChange={setFilter} label={null} includeAllOption={false} className="reports-date-filter" />
        <div className="wellness-reports-export-actions" style={{ display: 'flex', alignItems: 'center', justifyContent: 'flex-end', gap: '0.5rem', marginLeft: 'auto', flexWrap: 'wrap' }}>
          {exportActions}
        </div>
      </div>


      {loading && <div>Loading…</div>}
      {!loading && data && tab === 'pnl' && (
        <PnlTable
          data={data}
          onNavigate={navigate}
          scrollRef={scrollContainerRef}
          sentinelRef={sentinelRef}
          loadingMore={loadingMore}
          hasMore={hasMore}
        />
      )}
      {!loading && data && tab === 'pro' && (
        <ProTable
          data={data}
          onNavigate={navigate}
          scrollRef={scrollContainerRef}
          sentinelRef={sentinelRef}
          loadingMore={loadingMore}
          hasMore={hasMore}
        />
      )}
      {!loading && data && tab === 'loc' && (
        <LocTable
          data={data}
          onNavigate={navigate}
          scrollRef={scrollContainerRef}
          sentinelRef={sentinelRef}
          loadingMore={loadingMore}
          hasMore={hasMore}
        />
      )}
      {!loading && data && tab === 'prod' && (
        <ProdTable
          data={data}
          onNavigate={navigate}
          onImport={() => setImportOpen(true)}
          scrollRef={scrollContainerRef}
          sentinelRef={sentinelRef}
          loadingMore={loadingMore}
          hasMore={hasMore}
        />
      )}
      {!loading && data && tab === 'cust' && (
        <CustomerTable
          data={data}
          onNavigate={navigate}
          scrollRef={scrollContainerRef}
          sentinelRef={sentinelRef}
          loadingMore={loadingMore}
          hasMore={hasMore}
        />
      )}
      {!loading && data && tab === 'summary' && (
        <ProductSummaryTable
          data={data}
          onNavigate={navigate}
          scrollRef={scrollContainerRef}
          sentinelRef={sentinelRef}
          loadingMore={loadingMore}
          hasMore={hasMore}
        />
      )}
      {!loading && data && tab === 'pay' && (
        <PaymentsTable
          data={data}
          onNavigate={navigate}
          scrollRef={scrollContainerRef}
          sentinelRef={sentinelRef}
          loadingMore={loadingMore}
          hasMore={hasMore}
        />
      )}
      {!loading && data && tab === 'exp' && (
        <ExpensesTable
          data={data}
          scrollRef={scrollContainerRef}
          sentinelRef={sentinelRef}
          loadingMore={loadingMore}
          hasMore={hasMore}
        />
      )}
      {!loading && data && tab === 'att' && (
        <AttTable
          data={data}
          onNavigate={navigate}
          scrollRef={scrollContainerRef}
          sentinelRef={sentinelRef}
          loadingMore={loadingMore}
          hasMore={hasMore}
        />
      )}
      {!loading && !data && <div className="glass" style={{ padding: '2rem', textAlign: 'center' }}>No data.</div>}
      {importOpen && (
        <ProductSalesImportModal
          defaultFrom={from}
          defaultTo={to}
          onClose={() => setImportOpen(false)}
          // An upload (or delete) changes what the window resolves to, so
          // re-run the report rather than leaving stale rows on screen.
          onImported={() => load({ reset: true })}
        />
      )}
      <style>{`@keyframes spin { from { transform: rotate(0deg); } to { transform: rotate(360deg); } }`}</style>
    </div>
  );
}

function Totals({ items, onVisitsClick }) {
  // #523: className-based responsive hook (was
  // [style*="repeat("][style*=", 1fr)"] attribute selector). Mobile
  // collapses the N-col strip to 2-up at <=899px, 1-up at <=380px.
  return (
    <div className="reports-totals-grid" style={{ display: 'grid', gridTemplateColumns: `repeat(${items.length}, 1fr)`, gap: '0.75rem', marginBottom: '1rem' }}>
      {items.map((it) => (
        <div key={it.label} className="glass" style={{ padding: '1rem', cursor: it.label === 'Visits' && onVisitsClick ? 'pointer' : 'default', transition: 'background 0.2s' }} onClick={() => it.label === 'Visits' && onVisitsClick && onVisitsClick()}>
          <div style={{ fontSize: '0.75rem', color: 'var(--text-secondary)', textTransform: 'uppercase', letterSpacing: '0.05em' }}>{it.label}</div>
          <div style={{ fontSize: '1.5rem', fontWeight: 600, marginTop: '0.25rem' }}>{it.value}</div>
        </div>
      ))}
    </div>
  );
}

function PnlTable({ data, onNavigate, scrollRef, sentinelRef, loadingMore, hasMore }) {
  const colWidths = ['25%', '18%', '10%', '10%', '12%', '12%', '13%'];
  const headers = ['Service', 'Category', 'Tier', 'Units', 'Revenue', 'Product cost', 'Contribution'];
  const totals = data?.totals || { visits: 0, revenue: 0, productCost: 0, contribution: 0 };
  const rows = Array.isArray(data?.rows) ? data.rows : [];
  const servicesSummary = Array.isArray(data?.servicesSummary) ? data.servicesSummary : [];
  const servicesCount = servicesSummary.length;

  return (
    <>
      <Totals items={[
        { label: 'Visits', value: (totals.visits || 0).toLocaleString('en-IN') },
        { label: 'Service units', value: (totals.units || 0).toLocaleString('en-IN') },
        { label: 'Revenue', value: formatMoney(totals.revenue || 0) },
        { label: 'Product cost', value: formatMoney(totals.productCost || 0) },
        { label: 'Contribution', value: formatMoney(totals.contribution || 0) },
        { label: 'Services', value: (servicesCount || 0).toLocaleString('en-IN') },
      ]} onVisitsClick={() => onNavigate && onNavigate('/wellness/visits')} />
      <ReportTableShell scrollRef={scrollRef} sentinelRef={sentinelRef} loadingMore={loadingMore} hasMore={hasMore}>
        <table style={tableStyle}>
          <colgroup>
            {colWidths.map((w, i) => <col key={i} style={{ width: w }} />)}
          </colgroup>
          <thead>
            <tr>{headers.map((h, i) => <th key={h} style={{ ...STICKY_TH_STYLE, ...th, width: colWidths[i], textAlign: 'left' }}>{h}</th>)}</tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.id}>
                <td style={{ ...td, width: colWidths[0] }}>
                  <div>{r.name}</div>
                  <InvoiceDrilldown invoiceIds={r.invoiceIds} onNavigate={onNavigate} />
                </td>
                <td style={{ ...td, width: colWidths[1] }}>{r.category}</td>
                <td style={{ ...td, width: colWidths[2] }}>
                  <span style={{ background: tierBg(r.ticketTier), padding: '0.15rem 0.45rem', borderRadius: 4, fontSize: '0.7rem', textTransform: 'uppercase', fontWeight: 600 }}>
                    {r.ticketTier}
                  </span>
                </td>
                <td style={{ ...tdR, width: colWidths[3] }}>{r.count}</td>
                <td style={{ ...tdR, width: colWidths[4] }}>{formatMoney(r.revenue)}</td>
                <td style={{ ...tdR, width: colWidths[5] }}>{formatMoney(r.productCost)}</td>
                <td style={{ ...tdR, width: colWidths[6], color: r.contribution > 0 ? 'var(--success-color)' : 'var(--danger-color)', fontWeight: 600 }}>
                  {formatMoney(r.contribution)}
                </td>
              </tr>
            ))}
            {rows.length === 0 && <tr><td colSpan={7} style={{ ...td, textAlign: 'left', color: 'var(--text-secondary)' }}>No services with revenue in this window.</td></tr>}
          </tbody>
        </table>
      </ReportTableShell>
    </>
  );
}

function ProTable({ data, onNavigate, scrollRef, sentinelRef, loadingMore, hasMore }) {
  const colWidths = ['40%', '20%', '20%', '20%'];
  const headers = ['Staff', 'Role', 'Visits', 'Revenue'];
  const totals = data?.totals || { visits: 0, revenue: 0 };
  const rows = Array.isArray(data?.rows) ? data.rows : [];

  return (
    <>
      <Totals items={[
        { label: 'Visits', value: (totals.visits || 0).toLocaleString('en-IN') },
        { label: 'Revenue', value: formatMoney(totals.revenue || 0) },
      ]} />
      <ReportTableShell scrollRef={scrollRef} sentinelRef={sentinelRef} loadingMore={loadingMore} hasMore={hasMore}>
        <table style={tableStyle}>
          <colgroup>
            {colWidths.map((w, i) => <col key={i} style={{ width: w }} />)}
          </colgroup>
          {/* #236: drop the orthogonal RBAC role column (it always says USER for
              doctors/professionals/etc) and surface wellnessRole as the primary
              "Role" instead — that's the meaningful one for clinics. */}
          <thead>
            <tr>{headers.map((h, i) => <th key={h} style={{ ...STICKY_TH_STYLE, ...th, width: colWidths[i], textAlign: 'left' }}>{h}</th>)}</tr>
          </thead>
          <tbody>
            {/* #637: per-practitioner avatar with hashed colour so each name
                is visually distinct in the staff column. The colour is
                deterministic — same name → same swatch across pages. */}
            {rows.map((r) => (
              <tr key={r.id}>
                <td style={{ ...td, width: colWidths[0] }}>
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: '0.6rem' }}>
                    <Avatar name={r.name || ''} size={28} />
                    <span>
                      <span style={{ display: 'block' }}>{r.name}</span>
                      <InvoiceDrilldown invoiceIds={r.invoiceIds} onNavigate={onNavigate} />
                    </span>
                  </span>
                </td>
                <td style={{ ...td, width: colWidths[1], textTransform: 'capitalize' }}>{r.wellnessRole || r.role || '—'}</td>
                <td style={{ ...tdR, width: colWidths[2] }}>{r.visits}</td>
                <td style={{ ...tdR, width: colWidths[3] }}>{formatMoney(r.revenue)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </ReportTableShell>
    </>
  );
}

function LocTable({ data, onNavigate, scrollRef, sentinelRef, loadingMore, hasMore }) {
  const colWidths = ['20%', '18%', '13%', '13%', '18%', '18%'];
  const headers = ['Location', 'City', 'Patients', 'Visits', 'Revenue', 'Status'];
  const totals = data?.totals || { visits: 0, revenue: 0 };
  const rows = Array.isArray(data?.rows) ? data.rows : [];
  const activeCount = Number.isFinite(data?.locationSummary?.activeCount)
    ? data.locationSummary.activeCount
    : rows.filter((r) => r.isActive).length;
  const inactiveCount = Number.isFinite(data?.locationSummary?.inactiveCount)
    ? data.locationSummary.inactiveCount
    : rows.filter((r) => !r.isActive).length;

  return (
    <>
      <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', marginBottom: '0.75rem', flexWrap: 'wrap' }}>
        <h2 style={{ fontSize: '1rem', fontWeight: 600, margin: 0 }}>
          {activeCount} active location{activeCount === 1 ? '' : 's'}
        </h2>
        {inactiveCount > 0 && (
          <span
            title="Inactive locations are listed below for completeness but are excluded from operational counts."
            style={{
              background: 'rgba(100,116,139,0.18)',
              color: 'var(--text-secondary)',
              padding: '0.15rem 0.5rem',
              borderRadius: 999,
              fontSize: '0.7rem',
              fontWeight: 600,
              textTransform: 'uppercase',
              letterSpacing: '0.04em',
            }}
          >
            inactive: {inactiveCount}
          </span>
        )}
      </div>
      <Totals items={[
        { label: 'Visits', value: (totals.visits || 0).toLocaleString('en-IN') },
        { label: 'Revenue', value: formatMoney(totals.revenue || 0) },
      ]} />
      <ReportTableShell scrollRef={scrollRef} sentinelRef={sentinelRef} loadingMore={loadingMore} hasMore={hasMore}>
        <table style={tableStyle}>
          <colgroup>
            {colWidths.map((w, i) => <col key={i} style={{ width: w }} />)}
          </colgroup>
          <thead>
            <tr>{headers.map((h, i) => <th key={h} style={{ ...STICKY_TH_STYLE, ...th, width: colWidths[i], textAlign: 'left' }}>{h}</th>)}</tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.id}>
                <td style={{ ...td, width: colWidths[0] }}>
                  <div>{r.name}</div>
                  <InvoiceDrilldown invoiceIds={r.invoiceIds} onNavigate={onNavigate} />
                </td>
                <td style={{ ...td, width: colWidths[1] }}>{r.city}{r.state ? `, ${r.state}` : ''}</td>
                <td style={{ ...tdR, width: colWidths[2] }}>{r.patients}</td>
                <td style={{ ...tdR, width: colWidths[3] }}>{r.visits}</td>
                <td style={{ ...tdR, width: colWidths[4] }}>{formatMoney(r.revenue)}</td>
                <td style={{ ...td, width: colWidths[5] }}>{r.isActive ? '🟢 Active' : '⚪ Inactive'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </ReportTableShell>
    </>
  );
}

// Per Product — product sales for the window, from POS or from an imported
// snapshot. Which one produced these numbers is stated on the page (the
// `source` badge) rather than left to be inferred: the same tab silently
// changes source as a clinic onboards, and a figure whose provenance is
// invisible is a figure nobody trusts.
function ProdTable({ data, onNavigate, onImport, scrollRef, sentinelRef, loadingMore, hasMore }) {
  const colWidths = ['26%', '10%', '9%', '13%', '11%', '13%', '9%', '13%'];
  const headers = ['Product', 'HSN', 'Count', 'Gross sales', 'Discount', 'Net sales', 'Tax', 'Total sales'];
  const totals = data?.totals || {
    productCount: 0, grossSales: 0, discount: 0, netSales: 0, tax: 0, totalSales: 0, products: 0,
  };
  const rows = Array.isArray(data?.rows) ? data.rows : [];
  const source = data?.source || 'none';
  const productsCount = Number.isFinite(data?.pagination?.total)
    ? data.pagination.total
    : (totals.products || rows.length);
  const batches = Array.isArray(data?.importBatches) ? data.importBatches : [];
  const partialBatches = Array.isArray(data?.partialImportBatches) ? data.partialImportBatches : [];
  const excludedBatches = Array.isArray(data?.excludedImportBatches) ? data.excludedImportBatches : [];
  // An imported snapshot is a single pre-aggregated total for its whole
  // period — it carries no per-day breakdown, so it cannot be sliced to the
  // selected window and is reported whole whenever the two overlap. When the
  // snapshot's period reaches outside the window (e.g. an 8-month export
  // shown under a "Last 30 days" filter) the figures are NOT what the filter
  // says, so the page states the period the numbers actually cover instead of
  // leaving the reader to assume the filter applied.

  return (
    <>
      <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', marginBottom: '0.75rem', flexWrap: 'wrap' }}>
        <span style={sourceBadge(source)}>
          {source === 'live' && 'Live — POS sales'}
          {source === 'import' && 'Imported snapshot'}
          {source === 'invoice' && 'Dated invoice lines'}
          {source === 'mixed' && (data?.sourceSummary || 'Multiple sales sources')}
          {source === 'none' && 'No data for this window'}
        </span>
        {(source === 'import' || source === 'mixed') && batches.length > 0 && (
          <span style={{ color: 'var(--text-secondary)', fontSize: '0.78rem' }}>
            {source === 'mixed' ? 'plus ' : 'from '}
            {batches.map((b) => `${b.fileName || `import #${b.id}`} (${ymdLabel(b.periodStart)} → ${ymdLabel(b.periodEnd)})`).join(', ')}
          </span>
        )}
        {source === 'live' && (
          <span style={{ color: 'var(--text-secondary)', fontSize: '0.78rem' }}>
            Counted from completed POS sales in this window.
          </span>
        )}
        {source === 'invoice' && (
          <span style={{ color: 'var(--text-secondary)', fontSize: '0.78rem' }}>
            Counted from dated, itemized invoice lines.
          </span>
        )}
      </div>
      {partialBatches.length > 0 && (
        <div
          role="note"
          style={{
            display: 'flex', alignItems: 'flex-start', gap: '0.5rem',
            border: '1px solid rgba(245,158,11,0.45)', borderRadius: 8,
            padding: '0.6rem 0.8rem', marginBottom: '0.75rem',
            fontSize: '0.8rem', color: 'var(--text-secondary)',
          }}
        >
          <AlertTriangle size={14} style={{ flexShrink: 0, marginTop: 2, color: 'rgba(245,158,11,1)' }} />
          <span>
            {partialBatches.length} aggregate snapshot{partialBatches.length === 1 ? ' was' : 's were'}
            {' '}left out because {partialBatches.length === 1 ? 'it extends' : 'they extend'} beyond
            the selected dates and cannot be split by day. Dated invoice lines are used where
            available.
          </span>
        </div>
      )}
      {excludedBatches.length > 0 && (
        <div
          role="note"
          style={{
            display: 'flex', alignItems: 'flex-start', gap: '0.5rem',
            border: '1px solid var(--border-color)', borderRadius: 8,
            padding: '0.6rem 0.8rem', marginBottom: '0.75rem',
            fontSize: '0.8rem', color: 'var(--text-secondary)',
          }}
        >
          <Info size={14} style={{ flexShrink: 0, marginTop: 2 }} />
          <span>
            {excludedBatches.length} overlapping aggregate snapshot{excludedBatches.length === 1 ? ' was' : 's were'}
            {' '}left out to prevent duplicate sales; dated invoice lines cover those product sales.
          </span>
        </div>
      )}
      <Totals items={[
        { label: 'Products', value: (productsCount || 0).toLocaleString('en-IN') },
        { label: 'Units sold', value: (totals.productCount || 0).toLocaleString('en-IN') },
        { label: 'Gross sales', value: formatMoney(totals.grossSales || 0) },
        { label: 'Discount', value: formatMoney(totals.discount || 0) },
        { label: 'Tax', value: formatMoney(totals.tax || 0) },
        { label: 'Total sales', value: formatMoney(totals.totalSales || 0) },
      ]} />
      <ReportTableShell scrollRef={scrollRef} sentinelRef={sentinelRef} loadingMore={loadingMore} hasMore={hasMore}>
        <table style={tableStyle}>
          <colgroup>
            {colWidths.map((w, i) => <col key={i} style={{ width: w }} />)}
          </colgroup>
          <thead>
            <tr>{headers.map((h, i) => <th key={h} style={{ ...STICKY_TH_STYLE, ...th, width: colWidths[i], textAlign: 'left' }}>{h}</th>)}</tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.key || r.name}>
                <td style={{ ...td, width: colWidths[0] }}>
                  <div>{r.name}</div>
                  <InvoiceDrilldown invoiceIds={r.invoiceIds} onNavigate={onNavigate} />
                </td>
                <td style={{ ...td, width: colWidths[1], color: r.hsnCode ? 'inherit' : 'var(--text-secondary)' }}>{r.hsnCode || '--'}</td>
                <td style={{ ...tdR, width: colWidths[2] }}>{r.productCount}</td>
                <td style={{ ...tdR, width: colWidths[3] }}>{formatMoney(r.grossSales)}</td>
                <td style={{ ...tdR, width: colWidths[4], color: r.discount > 0 ? 'var(--danger-color)' : 'var(--text-secondary)' }}>{formatMoney(r.discount)}</td>
                <td style={{ ...tdR, width: colWidths[5] }}>{formatMoney(r.netSales)}</td>
                <td style={{ ...tdR, width: colWidths[6] }}>{formatMoney(r.tax)}</td>
                <td style={{ ...tdR, width: colWidths[7], color: 'var(--success-color)', fontWeight: 600 }}>{formatMoney(r.totalSales)}</td>
              </tr>
            ))}
            {rows.length === 0 && (
              <tr>
                <td colSpan={8} style={{ ...td, textAlign: 'left', color: 'var(--text-secondary)', padding: '2rem 1rem' }}>
                  No product sales in this window.
                  {onImport && (
                    <>
                      {' '}
                      <button
                        type="button"
                        onClick={onImport}
                        style={{ background: 'transparent', border: 'none', color: 'var(--accent-color)', cursor: 'pointer', textDecoration: 'underline', padding: 0, font: 'inherit' }}
                      >
                        Import sales data
                      </button>
                      {' '}from your previous system, or ring product sales through POS.
                    </>
                  )}
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </ReportTableShell>
    </>
  );
}

function AttTable({ data, onNavigate, scrollRef, sentinelRef, loadingMore, hasMore }) {
  // #156: defensive defaults — if the API ever returns a partial response (e.g.
  // missing totals or rows), render "No data" instead of crashing the whole page
  // on `undefined.toLocaleString()`. Reproducer wasn't found in dry-runs, but
  // the cost of guarding is zero.
  const totals = data?.totals || { leads: 0, junk: 0, qualified: 0, revenue: 0 };
  const rows = Array.isArray(data?.rows) ? data.rows : [];
  const colWidths = ['20%', '15%', '15%', '15%', '18%', '17%'];
  const headers = ['Source', 'Leads', 'Junk %', 'Conv %', 'Revenue', 'Rev / Lead'];

  return (
    <>
      <Totals items={[
        { label: 'Total leads', value: (totals.leads || 0).toLocaleString('en-IN') },
        { label: 'Junk', value: (totals.junk || 0).toLocaleString('en-IN') },
        { label: 'Qualified', value: (totals.qualified || 0).toLocaleString('en-IN') },
        { label: 'Revenue', value: formatMoney(totals.revenue || 0) },
      ]} />
      <ReportTableShell scrollRef={scrollRef} sentinelRef={sentinelRef} loadingMore={loadingMore} hasMore={hasMore}>
        <table style={tableStyle}>
          <colgroup>
            {colWidths.map((w, i) => <col key={i} style={{ width: w }} />)}
          </colgroup>
          <thead>
            <tr>{headers.map((h, i) => <th key={h} style={{ ...STICKY_TH_STYLE, ...th, width: colWidths[i], textAlign: 'left' }}>{h}</th>)}</tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.source}>
                <td style={{ ...td, width: colWidths[0] }}>
                  <strong>{r.source}</strong>
                  <InvoiceDrilldown invoiceIds={r.invoiceIds} onNavigate={onNavigate} />
                </td>
                <td style={{ ...tdR, width: colWidths[1] }}>{r.leads}</td>
                <td style={{ ...tdR, width: colWidths[2], color: r.junkRate > 70 ? 'var(--danger-color)' : 'var(--text-secondary)' }}>{formatPercent(r.junkRate)}</td>
                <td style={{ ...tdR, width: colWidths[3], color: r.conversionRate > 10 ? 'var(--success-color)' : 'var(--text-secondary)', fontWeight: r.conversionRate > 10 ? 600 : 400 }}>{formatPercent(r.conversionRate)}</td>
                <td style={{ ...tdR, width: colWidths[4] }}>{formatMoney(r.revenue)}</td>
                <td style={{ ...tdR, width: colWidths[5] }}>{formatMoney(r.revenuePerLead)}</td>
              </tr>
            ))}
            {rows.length === 0 && <tr><td colSpan={6} style={{ ...td, textAlign: 'left', color: 'var(--text-secondary)' }}>No leads in this window.</td></tr>}
          </tbody>
        </table>
      </ReportTableShell>
    </>
  );
}

function InvoiceDrilldown({ invoiceIds, onNavigate }) {
  const ids = Array.isArray(invoiceIds)
    ? [...new Set(invoiceIds.map(Number).filter(Number.isFinite))]
    : [];
  if (ids.length === 0 || !onNavigate) return null;
  return (
    <button
      type="button"
      onClick={() => onNavigate(`/invoices?invoiceIds=${encodeURIComponent(ids.join(','))}`)}
      aria-label={`View ${ids.length} underlying invoice${ids.length === 1 ? '' : 's'}`}
      style={{
        marginTop: '0.25rem',
        padding: 0,
        border: 0,
        background: 'transparent',
        color: 'var(--primary-color, var(--accent-color))',
        cursor: 'pointer',
        fontSize: '0.72rem',
      }}
    >
      View invoice{ids.length === 1 ? '' : 's'} ({ids.length})
    </button>
  );
}

function CustomerTable({ data, onNavigate, scrollRef, sentinelRef, loadingMore, hasMore }) {
  const totals = data?.totals || { customers: 0, invoices: 0, visits: 0, sales: 0 };
  const rows = Array.isArray(data?.rows) ? data.rows : [];
  const colWidths = ['40%', '15%', '15%', '15%', '15%'];
  const headers = ['Customer', 'Invoices', 'Visits', 'Sales', 'Average sale'];

  return (
    <>
      <Totals items={[
        { label: 'Customers', value: (totals.customers || 0).toLocaleString('en-IN') },
        { label: 'Invoices', value: (totals.invoices || 0).toLocaleString('en-IN') },
        { label: 'Visits', value: (totals.visits || 0).toLocaleString('en-IN') },
        { label: 'Sales', value: formatMoney(totals.sales || 0) },
      ]} />
      <ReportTableShell scrollRef={scrollRef} sentinelRef={sentinelRef} loadingMore={loadingMore} hasMore={hasMore}>
        <table style={tableStyle}>
          <colgroup>{colWidths.map((width, index) => <col key={index} style={{ width }} />)}</colgroup>
          <thead>
            <tr>{headers.map((header, index) => <th key={header} style={{ ...STICKY_TH_STYLE, ...th, width: colWidths[index], textAlign: 'left' }}>{header}</th>)}</tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.id}>
                <td style={{ ...td, width: colWidths[0] }}>
                  <div>{row.name}</div>
                  <InvoiceDrilldown invoiceIds={row.invoiceIds} onNavigate={onNavigate} />
                </td>
                <td style={{ ...tdR, width: colWidths[1] }}>{row.invoices}</td>
                <td style={{ ...tdR, width: colWidths[2] }}>{row.visits}</td>
                <td style={{ ...tdR, width: colWidths[3] }}>{formatMoney(row.sales)}</td>
                <td style={{ ...tdR, width: colWidths[4] }}>{formatMoney(row.averageSale)}</td>
              </tr>
            ))}
            {rows.length === 0 && <tr><td colSpan={5} style={{ ...td, textAlign: 'left', color: 'var(--text-secondary)' }}>No customer sales in this window.</td></tr>}
          </tbody>
        </table>
      </ReportTableShell>
    </>
  );
}

function ProductSummaryTable({ data, onNavigate, scrollRef, sentinelRef, loadingMore, hasMore }) {
  const totals = data?.totals || { products: 0, unitsSold: 0, sales: 0, stockValue: 0, lowStock: 0 };
  const rows = Array.isArray(data?.rows) ? data.rows : [];
  const colWidths = ['25%', '12%', '15%', '12%', '10%', '12%', '12%', '10%'];
  const headers = ['Product', 'SKU', 'Category', 'Stock on hand', 'Units sold', 'Sales', 'Stock value', 'Status'];

  return (
    <>
      <Totals items={[
        { label: 'Products', value: (totals.products || 0).toLocaleString('en-IN') },
        { label: 'Units sold', value: (totals.unitsSold || 0).toLocaleString('en-IN') },
        { label: 'Sales', value: formatMoney(totals.sales || 0) },
        { label: 'Stock value', value: formatMoney(totals.stockValue || 0) },
        { label: 'Low stock', value: (totals.lowStock || 0).toLocaleString('en-IN') },
      ]} />
      <ReportTableShell scrollRef={scrollRef} sentinelRef={sentinelRef} loadingMore={loadingMore} hasMore={hasMore}>
        <table style={tableStyle}>
          <colgroup>{colWidths.map((width, index) => <col key={index} style={{ width }} />)}</colgroup>
          <thead>
            <tr>{headers.map((header, index) => <th key={header} style={{ ...STICKY_TH_STYLE, ...th, width: colWidths[index], textAlign: 'left' }}>{header}</th>)}</tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.id}>
                <td style={{ ...td, width: colWidths[0] }}>
                  <div>{row.name}</div>
                  <InvoiceDrilldown invoiceIds={row.invoiceIds} onNavigate={onNavigate} />
                </td>
                <td style={{ ...td, width: colWidths[1] }}>{row.sku}</td>
                <td style={{ ...td, width: colWidths[2] }}>{row.category}</td>
                <td style={{ ...tdR, width: colWidths[3] }}>{row.stockOnHand}</td>
                <td style={{ ...tdR, width: colWidths[4] }}>{row.unitsSold}</td>
                <td style={{ ...tdR, width: colWidths[5] }}>{formatMoney(row.sales)}</td>
                <td style={{ ...tdR, width: colWidths[6] }}>{formatMoney(row.stockValue)}</td>
                <td style={{ ...td, width: colWidths[7], color: row.lowStock ? 'var(--danger-color)' : 'var(--success-color)', fontWeight: 600 }}>{row.lowStock ? 'Low stock' : 'In stock'}</td>
              </tr>
            ))}
            {rows.length === 0 && <tr><td colSpan={8} style={{ ...td, textAlign: 'left', color: 'var(--text-secondary)' }}>No products found.</td></tr>}
          </tbody>
        </table>
      </ReportTableShell>
    </>
  );
}

function PaymentsTable({ data, onNavigate, scrollRef, sentinelRef, loadingMore, hasMore }) {
  const totals = data?.totals || { transactions: 0, amount: 0, posAmount: 0, invoiceAmount: 0 };
  const rows = Array.isArray(data?.rows) ? data.rows : [];
  const colWidths = ['22%', '16%', '16%', '16%', '15%', '15%'];
  const headers = ['Payment mode', 'Transactions', 'Amount', 'Average amount', 'POS amount', 'Invoice amount'];

  return (
    <>
      <Totals items={[
        { label: 'Transactions', value: (totals.transactions || 0).toLocaleString('en-IN') },
        { label: 'Amount collected', value: formatMoney(totals.amount || 0) },
        { label: 'POS amount', value: formatMoney(totals.posAmount || 0) },
        { label: 'Invoice amount', value: formatMoney(totals.invoiceAmount || 0) },
      ]} />
      <ReportTableShell scrollRef={scrollRef} sentinelRef={sentinelRef} loadingMore={loadingMore} hasMore={hasMore}>
        <table style={tableStyle}>
          <colgroup>{colWidths.map((width, index) => <col key={index} style={{ width }} />)}</colgroup>
          <thead>
            <tr>{headers.map((header, index) => <th key={header} style={{ ...STICKY_TH_STYLE, ...th, width: colWidths[index], textAlign: 'left' }}>{header}</th>)}</tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.id}>
                <td style={{ ...td, width: colWidths[0] }}>
                  <div>{row.mode}</div>
                  <InvoiceDrilldown invoiceIds={row.invoiceIds} onNavigate={onNavigate} />
                </td>
                <td style={{ ...tdR, width: colWidths[1] }}>{row.transactions}</td>
                <td style={{ ...tdR, width: colWidths[2] }}>{formatMoney(row.amount)}</td>
                <td style={{ ...tdR, width: colWidths[3] }}>{formatMoney(row.averageAmount)}</td>
                <td style={{ ...tdR, width: colWidths[4] }}>{formatMoney(row.posAmount)}</td>
                <td style={{ ...tdR, width: colWidths[5] }}>{formatMoney(row.invoiceAmount)}</td>
              </tr>
            ))}
            {rows.length === 0 && <tr><td colSpan={6} style={{ ...td, textAlign: 'left', color: 'var(--text-secondary)' }}>No payments in this window.</td></tr>}
          </tbody>
        </table>
      </ReportTableShell>
    </>
  );
}

function ExpensesTable({ data, scrollRef, sentinelRef, loadingMore, hasMore }) {
  const totals = data?.totals || { expenses: 0, amount: 0, approvedAmount: 0, pendingAmount: 0 };
  const rows = Array.isArray(data?.rows) ? data.rows : [];
  const colWidths = ['30%', '17%', '18%', '18%', '17%'];
  const headers = ['Category', 'Expenses', 'Amount', 'Approved', 'Pending'];

  return (
    <>
      <Totals items={[
        { label: 'Expenses', value: (totals.expenses || 0).toLocaleString('en-IN') },
        { label: 'Total amount', value: formatMoney(totals.amount || 0) },
        { label: 'Approved', value: formatMoney(totals.approvedAmount || 0) },
        { label: 'Pending', value: formatMoney(totals.pendingAmount || 0) },
      ]} />
      <ReportTableShell scrollRef={scrollRef} sentinelRef={sentinelRef} loadingMore={loadingMore} hasMore={hasMore}>
        <table style={tableStyle}>
          <colgroup>{colWidths.map((width, index) => <col key={index} style={{ width }} />)}</colgroup>
          <thead>
            <tr>{headers.map((header, index) => <th key={header} style={{ ...STICKY_TH_STYLE, ...th, width: colWidths[index], textAlign: 'left' }}>{header}</th>)}</tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.id}>
                <td style={{ ...td, width: colWidths[0] }}>{row.category}</td>
                <td style={{ ...tdR, width: colWidths[1] }}>{row.expenses}</td>
                <td style={{ ...tdR, width: colWidths[2] }}>{formatMoney(row.amount)}</td>
                <td style={{ ...tdR, width: colWidths[3] }}>{formatMoney(row.approvedAmount)}</td>
                <td style={{ ...tdR, width: colWidths[4] }}>{formatMoney(row.pendingAmount)}</td>
              </tr>
            ))}
            {rows.length === 0 && <tr><td colSpan={5} style={{ ...td, textAlign: 'left', color: 'var(--text-secondary)' }}>No expenses in this window.</td></tr>}
          </tbody>
        </table>
      </ReportTableShell>
    </>
  );
}

const tierBg = (t) => ({ high: 'rgba(239,68,68,0.2)', medium: 'rgba(245,158,11,0.2)', low: 'rgba(100,116,139,0.2)' }[t] || 'rgba(100,116,139,0.2)');
// Per Product source badge — green for live POS, amber for an imported
// snapshot, blue while the window spans both sides of the POS cutover, grey
// when neither covers the window.
const sourceBadge = (source) => ({
  background: {
    live: 'rgba(34,197,94,0.18)',
    import: 'rgba(245,158,11,0.18)',
    mixed: 'rgba(59,130,246,0.18)',
  }[source] || 'rgba(100,116,139,0.18)',
  color: 'var(--text-primary)',
  padding: '0.2rem 0.6rem',
  borderRadius: 999,
  fontSize: '0.7rem',
  fontWeight: 600,
  textTransform: 'uppercase',
  letterSpacing: '0.04em',
});
const tableStyle = { width: '100%', borderCollapse: 'collapse', tableLayout: 'fixed' };
const th = { textAlign: 'left', padding: '0.65rem 1rem', fontSize: '0.7rem', fontWeight: 600, color: 'var(--text-secondary)', textTransform: 'uppercase', letterSpacing: '0.05em', borderBottom: '1px solid rgba(255,255,255,0.06)', overflow: 'hidden', textOverflow: 'ellipsis' };
const td = { textAlign: 'left', padding: '0.65rem 1rem', fontSize: '0.85rem', borderBottom: '1px solid rgba(255,255,255,0.04)', overflow: 'hidden', textOverflow: 'ellipsis', wordBreak: 'break-word' };
// #602: right-aligned cells are always numeric / currency / count in this
// page's report tables. Forbid mid-number wrap (`₹1,2\n34,567` breaks
// copy-paste + CSV alignment) and use tabular-nums so digit columns line up.
// wordBreak overrides the inherited break-word from `td`.
// All report tables intentionally use one alignment convention. Numeric
// values stay tabular/nowrap for readability, but their content aligns with
// the labels and neighboring columns instead of switching to right alignment.
const tdR = { ...td, textAlign: 'left', whiteSpace: 'nowrap', wordBreak: 'normal', fontVariantNumeric: 'tabular-nums' };
// #227: export buttons sit next to the date picker — wait state shows a
// spinner and dims the button without removing it from the layout.
const exportBtn = (busy) => ({
  display: 'inline-flex', alignItems: 'center', gap: '0.35rem',
  padding: '0.45rem 0.85rem',
  minHeight: 36,
  background: busy ? 'var(--surface-hover, var(--surface-color))' : 'var(--surface-color)',
  border: '1px solid var(--border-color)',
  borderRadius: 8, color: 'var(--text-primary)', fontSize: '0.8rem',
  cursor: busy ? 'wait' : 'pointer', opacity: busy ? 0.7 : 1,
  boxShadow: 'var(--shadow-sm, none)',
});



