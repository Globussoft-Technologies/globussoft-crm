import { useState, useEffect, useMemo, useRef, useContext } from 'react';
import { useNavigate } from 'react-router-dom';
import { fetchApi } from '../utils/api';
import { formatMoney } from '../utils/money';
import {
  Eye, AlertTriangle, Lightbulb, ArrowRight, Check,
  RefreshCw, Sparkles, CheckCircle2,
} from 'lucide-react';
import { AuthContext } from '../appContexts';
import PageHeaderInfo from '../components/PageHeaderInfo';
import CompactStatChip from '../components/CompactStatChip';

const SEVERITY_COLORS = {
  CRITICAL: { fg: '#ef4444', bg: 'rgba(239,68,68,0.12)', border: 'rgba(239,68,68,0.35)' },
  WARNING:  { fg: '#f59e0b', bg: 'rgba(245,158,11,0.12)', border: 'rgba(245,158,11,0.35)' },
  INFO:     { fg: '#3b82f6', bg: 'rgba(59,130,246,0.12)', border: 'rgba(59,130,246,0.35)' },
};

const TYPE_TABS = ['All', 'RISK', 'OPPORTUNITY', 'NEXT_BEST_ACTION', 'OPEN_DEALS'];

function TypeIcon({ type, size = 16 }) {
  if (type === 'RISK') return <AlertTriangle size={size} color="#ef4444" />;
  if (type === 'OPPORTUNITY') return <Sparkles size={size} color="#22c55e" />;
  return <Lightbulb size={size} color="#3b82f6" />;
}

function timeAgo(dateStr) {
  const d = new Date(dateStr);
  const sec = Math.floor((Date.now() - d.getTime()) / 1000);
  if (sec < 60) return `${sec}s ago`;
  if (sec < 3600) return `${Math.floor(sec / 60)}m ago`;
  if (sec < 86400) return `${Math.floor(sec / 3600)}h ago`;
  return `${Math.floor(sec / 86400)}d ago`;
}

export default function DealInsights() {
  const navigate = useNavigate();
  const { tenant } = useContext(AuthContext) || {};
  const isGeneric = !tenant?.vertical || tenant.vertical === 'generic';
  const [insights, setInsights] = useState([]);
  // #587: dealStats replaces the prior /api/deals?limit=100 parallel fetch.
  // The old shape powered (a) the "Generate Insights (N open)" button count
  // and (b) a client-side dealById fallback when ins.dealContext was missing.
  // (a) needs a full-population aggregate, not a paginated window — /stats
  // returns byStage so we can compute openCount accurately even on tenants
  // with 5k+ deals. (b) is now obsolete because the server guarantees
  // dealContext is always a non-null envelope (see attachDealContext in
  // backend/routes/deal_insights.js — orphan FKs surface with
  // isMissing=true). Removing the broken fallback eliminates the regression
  // class entirely.
  const [openDealCount, setOpenDealCount] = useState(0);
  // openDeals holds ONLY the current OPEN_DEALS page, server-paged via
  // /api/deals?limit=&offset= (see the chunk effect below) — never the full
  // list. The bulk-generate loop fetches its own capped window instead.
  const [openDeals, setOpenDeals] = useState([]);
  const [dealsLoading, setDealsLoading] = useState(false);
  // Authoritative insight totals from /api/deal-insights/stats (exact beyond
  // any list window). Null until loaded or when the shape is unexpected —
  // KPI cards then fall back to the summary window below.
  const [insightStats, setInsightStats] = useState(null);
  // Server-paged insight ROWS for the list (browse mode) or capped filtered
  // rows (type tabs). `insightTotal` is the backend ?count=1 (browse) or the
  // filtered length (type tabs).
  const [insightTotal, setInsightTotal] = useState(0);
  // Lightweight ?fields=summary window (ids + severity flags only — no text,
  // no dealContext enrichment): backbone for scanned chips + open-only
  // severity KPIs. Exact for tenants with <=500 insights.
  const [insightSummary, setInsightSummary] = useState([]);
  // Detail modal owns its data: fetched per deal on open (see effect below).
  const [modalInsights, setModalInsights] = useState([]);
  const [modalLoading, setModalLoading] = useState(false);
  const [loading, setLoading] = useState(true);
  const [generating, setGenerating] = useState(false);
  const [filter, setFilter] = useState('All');
  const [showResolved, setShowResolved] = useState(false);
  const [kpiFilter, setKpiFilter] = useState('OPEN');
  const [selectedDealId, setSelectedDealId] = useState(null);
  const [currentPage, setCurrentPage] = useState(1);
  const [pageSize, setPageSize] = useState(5);
  const dealsRequestId = useRef(0);
  const rowsRequestId = useRef(0);

  // Insight rows for the list. Browse (All tab) pages rows server-side via
  // ?limit=&offset= with ?isResolved=false synced whenever the toggle is
  // off, and the footer total comes from ?count=1 under the same filter.
  // Type tabs have no backend primitive, so they pull a capped window
  // (limit=500) and filter client-side — exact for tenants with <=500
  // insights. Stale rows stay visible across page turns (never cleared
  // before the next window lands).
  const loadInsightRows = async () => {
    const myId = ++rowsRequestId.current;
    const isCurrent = () => myId === rowsRequestId.current;
    const resParam = showResolved ? '' : '&isResolved=false';
    setLoading(true);
    try {
      const needsKpiWindow = isGeneric && ['CRITICAL', 'WARNING', 'RESOLVED'].includes(kpiFilter);
      if (filter === 'All' && !needsKpiWindow) {
        const offset = (Math.max(1, currentPage) - 1) * pageSize;
        const [rows, cnt] = await Promise.all([
          fetchApi(`/api/deal-insights?limit=${pageSize}&offset=${offset}${resParam}`),
          fetchApi(`/api/deal-insights?count=1${showResolved ? '' : '&isResolved=false'}`).catch(() => null),
        ]);
        if (!isCurrent()) return;
        const list = Array.isArray(rows) ? rows : [];
        setInsights(list);
        setInsightTotal(cnt && typeof cnt.total === 'number' ? cnt.total : list.length);
      } else if (filter !== 'OPEN_DEALS') {
        const rows = await fetchApi(`/api/deal-insights?limit=500${resParam}`).catch(() => []);
        if (!isCurrent()) return;
        const list = Array.isArray(rows) ? rows : [];
        const typed = filter === 'All' ? list : list.filter(i => i.type === filter);
        setInsightTotal(typed.length);
        setInsights(typed);
      }
    } catch (e) {
      console.error(e);
      if (!isCurrent()) return;
      setInsights([]);
      setInsightTotal(0);
    } finally {
      if (isCurrent()) setLoading(false);
    }
  };

  const loadSummary = async () => {
    try {
      const rows = await fetchApi('/api/deal-insights?fields=summary&limit=500').catch(() => []);
      setInsightSummary(Array.isArray(rows) ? rows : []);
    } catch (e) {
      console.error(e);
    }
  };

  const loadMeta = async () => {
    try {
      // /api/deals/stats — full-population stats (byStage gives openCount).
      // /api/deal-insights/stats — authoritative open/resolved insight counts.
      const [stats, insStats] = await Promise.all([
        fetchApi('/api/deals/stats').catch(() => null),
        fetchApi('/api/deal-insights/stats').catch(() => null),
      ]);
      // Open count = sum of stages that aren't won/lost. byStage entries
      // shape: { stage, count, value }.
      let count = 0;
      if (stats && Array.isArray(stats.byStage)) {
        for (const s of stats.byStage) {
          if (s.stage !== 'won' && s.stage !== 'lost') count += s.count || 0;
        }
      }
      setOpenDealCount(count);
      setInsightStats(insStats && typeof insStats === 'object' && !Array.isArray(insStats) ? insStats : null);
    } catch (e) {
      console.error(e);
    }
  };

  useEffect(() => { loadSummary(); loadMeta(); }, []);

  // Rows effect also fires on mount, so no separate initial call.

  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { loadInsightRows(); }, [filter, showResolved, currentPage, pageSize, kpiFilter]);

  // Reset to first page on filter/toggle/size change (NOT on rows reload —
  // resolving or generating must not yank the user back to page 1).
  useEffect(() => { setCurrentPage(1); }, [filter, showResolved, pageSize, kpiFilter]);

  const filtered = useMemo(() => {
    let list = insights;
    if (!showResolved) list = list.filter(i => !i.isResolved);
    if (filter !== 'All') list = list.filter(i => i.type === filter);
    if (isGeneric && kpiFilter === 'CRITICAL') list = list.filter(i => !i.isResolved && i.severity === 'CRITICAL');
    if (isGeneric && kpiFilter === 'WARNING') list = list.filter(i => !i.isResolved && i.severity === 'WARNING');
    if (isGeneric && kpiFilter === 'RESOLVED') list = list.filter(i => i.isResolved);
    return list;
  }, [insights, filter, showResolved, isGeneric, kpiFilter]);

  const grouped = useMemo(() => {
    const g = {};
    filtered.forEach(ins => {
      if (!g[ins.dealId]) g[ins.dealId] = [];
      g[ins.dealId].push(ins);
    });
    return g;
  }, [filtered]);

  const dealById = useMemo(() => {
    const m = {};
    insights.forEach(ins => {
      if (ins.dealContext && !m[ins.dealId]) {
        m[ins.dealId] = ins.dealContext;
      }
    });
    return m;
  }, [insights]);

  // Scanned chips (OPEN_DEALS "✓ N" + modal): insight counts per deal from
  // the light summary window, honoring the resolved toggle client-side.
  const chipCounts = useMemo(() => {
    const m = {};
    for (const i of insightSummary) {
      if (!showResolved && i.isResolved) continue;
      m[i.dealId] = (m[i.dealId] || 0) + 1;
    }
    return m;
  }, [insightSummary, showResolved]);

  // Open-only severity split from the summary window (the /stats endpoint
  // has no open-only severity breakdown). Exact for tenants with <=500
  // insights. Open/Resolved tiles prefer authoritative /stats (see below).
  const summaryStats = useMemo(() => {
    const open = insightSummary.filter(i => !i.isResolved);
    return {
      open: open.length,
      critical: open.filter(i => i.severity === 'CRITICAL').length,
      warnings: open.filter(i => i.severity === 'WARNING').length,
      resolved: insightSummary.filter(i => i.isResolved).length,
    };
  }, [insightSummary]);

  // Pagination units differ per view (footer labels match): the insights
  // list pages ROWS server-side in browse mode (deal cards group the page's
  // rows — a card's chip counts its VISIBLE insights, same convention the
  // type tabs always used), while type tabs slice the capped filtered set
  // and OPEN_DEALS pages deals. The same pageSize drives all three.
  const groupedEntries = useMemo(() => Object.entries(grouped), [grouped]);
  const isOpenDealsView = filter === 'OPEN_DEALS';
  const isBrowsing = !isOpenDealsView && filter === 'All' && (!isGeneric || kpiFilter === 'OPEN' || kpiFilter === 'ALL');
  // Backend totals (stats / ?count=1); fall back to loaded rows so footers
  // never read "of 0" with rows on screen.
  const dealsTotal = openDealCount > 0 ? openDealCount : openDeals.length;
  const totalItems = isOpenDealsView ? dealsTotal : isBrowsing ? insightTotal : filtered.length;
  const totalPages = Math.max(1, Math.ceil(totalItems / pageSize));
  const safePage = Math.min(Math.max(1, currentPage), totalPages);
  const startIndex = (safePage - 1) * pageSize;
  const visibleEntries = isBrowsing ? groupedEntries : groupedEntries.slice(startIndex, startIndex + pageSize);
  const startItem = totalItems === 0 ? 0 : startIndex + 1;
  const endItem = Math.min(startIndex + pageSize, totalItems);

  // Step back when the total shrinks under the current page (resolves or
  // backend drift); the deals effect below refetches and converges.
  useEffect(() => {
    if (!loading && currentPage > totalPages) setCurrentPage(totalPages);
  }, [loading, currentPage, totalPages]);

  // OPEN_DEALS server paging: /api/deals has limit/offset but no open-only
  // scope (single ?stage= only), so pages are pulled as raw chunks and
  // won/lost rows are skipped client-side until the page is full or the
  // server runs dry. Raw offset advances by CONSUMED rows (not open rows),
  // which keeps pages stable under the backend's createdAt-desc ordering.
  // Total comes from stats, so the footer stays exact without downloading
  // the whole pipeline. NOTE: /api/deals/stats is tenant-wide while the
  // list is role-scoped (#588) — USER-role callers may see a total above
  // their visible rows; short trailing pages are expected there.
  useEffect(() => {
    if (filter !== 'OPEN_DEALS') return;
    let cancelled = false;
    const myId = ++dealsRequestId.current;
    const isCurrent = () => !cancelled && myId === dealsRequestId.current;
    setDealsLoading(true);
    const load = async () => {
      try {
        const need = pageSize;
        let rawOffset = (safePage - 1) * pageSize;
        const collected = [];
        for (let attempt = 0; attempt < 6 && collected.length < need; attempt++) {
          const chunkLimit = Math.min(500, Math.max(pageSize * 2, need - collected.length));
          const chunk = await fetchApi(`/api/deals?limit=${chunkLimit}&offset=${rawOffset}`);
          if (!isCurrent()) return;
          const arr = Array.isArray(chunk) ? chunk : [];
          rawOffset += arr.length;
          for (const d of arr) {
            if (d.stage !== 'won' && d.stage !== 'lost') {
              collected.push(d);
              if (collected.length >= need) break;
            }
          }
          if (arr.length < chunkLimit) break; // server exhausted
        }
        if (!isCurrent()) return;
        setOpenDeals(collected);
      } catch (e) {
        console.error(e);
        if (isCurrent()) setOpenDeals([]);
      } finally {
        if (isCurrent()) setDealsLoading(false);
      }
    };
    load();
    return () => { cancelled = true; };
  }, [filter, safePage, pageSize]);

  // Footer unit follows the pagination unit: insight ROWS in the insights
  // list (browse pages backend row windows), deals in OPEN_DEALS.
  const pageUnit = isOpenDealsView ? 'deal' : 'insight';
  const paginationBar = totalItems > 0 ? (
    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '1rem', flexWrap: 'wrap', marginTop: '1.5rem', padding: '1rem 1.25rem', border: '1px solid var(--border-color)', borderRadius: '12px', background: isGeneric ? 'var(--surface-color, #fff)' : 'var(--card-bg, #fff)' }}>
      <p style={{ color: 'var(--text-secondary)', fontSize: '0.875rem', margin: 0 }}>
        Showing {startItem}-{endItem} of {totalItems} {pageUnit}{totalItems !== 1 ? 's' : ''}
      </p>
      <div style={{ display: 'flex', alignItems: 'center', gap: '0.75rem', flexWrap: 'wrap' }}>
        <label style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', color: 'var(--text-secondary)', fontSize: '0.875rem' }}>
          <span>{isOpenDealsView ? 'Deals per page' : 'Rows per page'}</span>
          <select
            aria-label={isOpenDealsView ? 'Deals per page' : 'Rows per page'}
            value={String(pageSize)}
            onChange={e => { setPageSize(Number(e.target.value)); setCurrentPage(1); }}
            style={{ padding: '0.5rem 0.6rem', borderRadius: '8px', border: '1px solid var(--border-color)', background: 'var(--input-bg, #fff)', color: 'var(--text-primary)' }}
          >
            {[5, 10, 15, 25].map(size => (
              <option key={size} value={size}>{size}</option>
            ))}
          </select>
        </label>
        <button
          type="button"
          className="btn-secondary"
          onClick={() => setCurrentPage(prev => Math.max(1, Math.min(prev, totalPages) - 1))}
          disabled={safePage <= 1}
          aria-label="Previous page"
          style={{ padding: '0.6rem 1rem', opacity: safePage <= 1 ? 0.6 : 1, cursor: safePage <= 1 ? 'not-allowed' : 'pointer' }}
        >
          Previous
        </button>
        <span style={{ color: 'var(--text-secondary)', fontSize: '0.875rem' }}>
          Page {safePage} of {totalPages}
        </span>
        <button
          type="button"
          className="btn-secondary"
          onClick={() => setCurrentPage(prev => Math.min(totalPages, Math.min(prev, totalPages) + 1))}
          disabled={safePage >= totalPages}
          aria-label="Next page"
          style={{ padding: '0.6rem 1rem', opacity: safePage >= totalPages ? 0.6 : 1, cursor: safePage >= totalPages ? 'not-allowed' : 'pointer' }}
        >
          Next
        </button>
      </div>
    </div>
  ) : null;

  const generateForAll = async () => {
    setGenerating(true);
    try {
      // Own capped window for the POST loop — independent of whatever
      // OPEN_DEALS page is on screen (openDeals holds one page only now).
      const sample = await fetchApi('/api/deals?limit=50').catch(() => []);
      const all = Array.isArray(sample) ? sample : [];
      const targets = all.filter(d => d.stage !== 'won' && d.stage !== 'lost').slice(0, 50); // safety cap
      let success = 0;
      let failed = 0;
      for (const d of targets) {
        try {
          const result = await fetchApi(`/api/deal-insights/generate/${d.id}`, { method: 'POST' });
          console.log(`✓ Generated ${result.generated} insights for deal ${d.id}: ${d.title}`);
          success++;
        } catch (e) {
          console.error(`✗ Generate failed for deal ${d.id} (${d.title}):`, e.message);
          failed++;
        }
      }
      console.log(`[DealInsights] Completed: ${success} success, ${failed} failed out of ${targets.length}`);
      setCurrentPage(1);
      await loadInsightRows();
      await loadSummary();
      await loadMeta();
    } finally {
      setGenerating(false);
    }
  };

  const resolveOne = async (id) => {
    try {
      await fetchApi(`/api/deal-insights/${id}/resolve`, { method: 'POST' });
      // Optimistic everywhere (list rows, modal rows, summary backbone);
      // loadMeta re-pulls authoritative Open/Resolved totals underneath.
      // No rows refetch — the resolved row drops out via the toggle filter,
      // same as before.
      setInsights(prev => prev.map(i => i.id === id ? { ...i, isResolved: true } : i));
      setModalInsights(prev => prev.map(i => i.id === id ? { ...i, isResolved: true } : i));
      setInsightSummary(prev => prev.map(i => i.id === id ? { ...i, isResolved: true } : i));
      loadMeta(); // backend totals (Open/Resolved tiles) stay in sync
    } catch (e) {
      console.error(e);
    }
  };

  // Detail modal owns its data: exact per-deal fetch on open (the list only
  // holds one page/capped window, so shared state can't serve it).
  useEffect(() => {
    if (!selectedDealId) { setModalInsights([]); setModalLoading(false); return; }
    let cancelled = false;
    setModalLoading(true);
    fetchApi(`/api/deal-insights/deal/${selectedDealId}`)
      .then(data => { if (!cancelled) setModalInsights(Array.isArray(data) ? data : []); })
      .catch(() => { if (!cancelled) setModalInsights([]); })
      .finally(() => { if (!cancelled) setModalLoading(false); });
    return () => { cancelled = true; };
  }, [selectedDealId]);

  // Tiles prefer authoritative backend stats (exact beyond any window);
  // every tile falls back to the summary window so unexpected shapes never
  // blank them. Critical/Warnings MUST come from the summary — /stats has
  // no open-only severity breakdown, and list rows hold one page only.
  const openTileValue = insightStats && typeof insightStats.openCount === 'number' ? insightStats.openCount : summaryStats.open;
  const resolvedTileValue = insightStats && typeof insightStats.resolvedCount === 'number' ? insightStats.resolvedCount : summaryStats.resolved;
  const KPI_CARDS = [
    { key: 'OPEN', label: 'Open Insights', value: openTileValue, color: 'var(--accent-color)', Icon: Eye, icon: <Eye size={18} color="var(--accent-color)" /> },
    { key: 'CRITICAL', label: 'Critical', value: summaryStats.critical, color: '#ef4444', Icon: AlertTriangle, icon: <AlertTriangle size={18} color="#ef4444" /> },
    { key: 'WARNING', label: 'Warnings', value: summaryStats.warnings, color: '#f59e0b', Icon: AlertTriangle, icon: <AlertTriangle size={18} color="#f59e0b" /> },
    { key: 'RESOLVED', label: 'Resolved', value: resolvedTileValue, color: '#22c55e', Icon: CheckCircle2, icon: <CheckCircle2 size={18} color="#22c55e" /> },
  ];

  const selectKpiFilter = (key) => {
    const next = key !== 'OPEN' && kpiFilter === key ? 'OPEN' : key;
    setKpiFilter(next);
    setShowResolved(next === 'RESOLVED');
    setCurrentPage(1);
  };

  return (
    <div className="deal-insights-page" style={{ padding: '2rem', minHeight: '100%', animation: 'fadeIn 0.4s ease-out' }}>
      <div className="deal-insights-fixed-header">
      {/* Header */}
      <header style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: isGeneric ? '0.75rem' : '1.75rem', gap: '1rem', flexWrap: 'wrap' }}>
        <div>
          <h1 style={{ fontSize: '2rem', fontWeight: 'bold', display: 'flex', alignItems: 'center', gap: '0.75rem' }}>
            <Eye size={28} color="var(--accent-color)" /> Deal Insights
            {isGeneric && <PageHeaderInfo description="Rules-based risk detection, opportunities, and next-best-actions across your open pipeline." />}
          </h1>
          {!isGeneric && (
            <p style={{ color: 'var(--text-secondary)', marginTop: '0.25rem' }}>
              Rules-based risk detection, opportunities, and next-best-actions across your open pipeline.
            </p>
          )}
        </div>
        <button
          onClick={generateForAll}
          disabled={generating || openDealCount === 0}
          className="btn-primary"
          style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', opacity: generating ? 0.7 : 1 }}
        >
          <RefreshCw size={16} style={{ animation: generating ? 'spin 1s linear infinite' : 'none' }} />
          {generating ? 'Generating...' : `Generate Insights (${openDealCount} open)`}
        </button>
      </header>

      <div className="deal-insights-toolbar" style={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: '0.75rem 1rem' }}>
        {/* KPI Cards */}
        <div className="deal-insights-kpi-grid" style={{ display: isGeneric ? 'flex' : 'grid', gridTemplateColumns: isGeneric ? undefined : 'repeat(4, 1fr)', gap: isGeneric ? '0.65rem' : '1.25rem', flex: isGeneric ? '0 1 auto' : '1 0 100%', flexWrap: isGeneric ? 'wrap' : undefined, marginBottom: isGeneric ? '1rem' : '1.75rem' }}>
          {KPI_CARDS.map(k => (
            isGeneric ? (
              <CompactStatChip key={k.key} icon={k.Icon} label={k.label} value={k.value} color={k.color} active={kpiFilter === k.key} onClick={() => selectKpiFilter(k.key)} className="card deal-insights-kpi-card" />
            ) : <div key={k.label} className="card deal-insights-kpi-card" style={{ padding: '1.5rem' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.75rem' }}>
                <span style={{ fontSize: '0.75rem', color: 'var(--text-secondary)', textTransform: 'uppercase', letterSpacing: '0.05em' }}>{k.label}</span>
                {k.icon}
              </div>
              <div style={{ fontSize: '2rem', fontWeight: 'bold', color: k.color }}>{k.value}</div>
            </div>
          ))}
        </div>

        {/* Filter tabs */}
        <div className="deal-insights-filter-tabs" style={{ display: 'flex', flex: '1 1 32rem', gap: '0.5rem', marginBottom: isGeneric ? '0.75rem' : '1.25rem', alignItems: 'center', justifyContent: isGeneric ? 'flex-end' : undefined, flexWrap: 'wrap' }}>
          {isGeneric ? (
            <select
              aria-label="Filter insights"
              value={filter}
              onChange={e => setFilter(e.target.value)}
              style={{
                height: '36px',
                minHeight: '36px',
                maxHeight: '36px',
                width: '180px',
                flex: '0 0 180px',
                boxSizing: 'border-box',
                padding: '0 2.25rem 0 0.85rem',
                borderRadius: '10px',
                border: '1px solid var(--border-color)',
                background: 'var(--input-bg, var(--surface-color, #fff))',
                color: 'var(--text-primary)',
                fontSize: '0.85rem',
                fontWeight: 500,
                cursor: 'pointer',
              }}
            >
              {TYPE_TABS.map(tab => (
                <option key={tab} value={tab}>{tab.replace(/_/g, ' ')}</option>
              ))}
            </select>
          ) : TYPE_TABS.map(tab => (
              <button
                key={tab}
                onClick={() => setFilter(tab)}
                style={{
                  padding: '0.5rem 1.1rem',
                  borderRadius: '999px',
                  fontSize: '0.85rem',
                  fontWeight: 500,
                  border: '1px solid var(--border-color)',
                  background: filter === tab ? 'var(--accent-color)' : 'transparent',
                  color: filter === tab ? '#fff' : 'var(--text-primary)',
                  cursor: 'pointer',
                  transition: 'all 0.2s',
                }}
              >
                {tab.replace(/_/g, ' ')}
              </button>
            ))}
          <label style={{ marginLeft: isGeneric ? 0 : 'auto', width: isGeneric ? 'auto' : undefined, height: isGeneric ? '36px' : undefined, minHeight: isGeneric ? '36px' : undefined, maxHeight: isGeneric ? '36px' : undefined, flex: isGeneric ? '0 0 auto' : undefined, padding: 0, border: 'none', borderRadius: 0, background: 'transparent', display: 'flex', alignItems: 'center', gap: '0.4rem', fontSize: '0.85rem', color: 'var(--text-secondary)', cursor: 'pointer' }}>
            <input
              type="checkbox"
              style={isGeneric ? { width: '18px', height: '18px', margin: 0, flexShrink: 0 } : undefined}
              checked={showResolved}
              onChange={e => {
                setShowResolved(e.target.checked);
                if (isGeneric) setKpiFilter(e.target.checked ? 'ALL' : 'OPEN');
              }}
            />
            {isGeneric ? (
              <span>Show resolved</span>
            ) : 'Show resolved'}
          </label>
        </div>
      </div>
      </div>

      {/* Show Open Deals list OR Insights based on filter */}
      <div className="deal-insights-scroll-region">
      {loading ? (
        <div className="card" style={{ padding: '3rem', textAlign: 'center', color: 'var(--text-secondary)' }}>
          Loading...
        </div>
      ) : filter === 'OPEN_DEALS' ? (
        // OPEN DEALS view — rows are the server-paged current page.
        dealsLoading && openDeals.length === 0 ? (
          <div className="card" style={{ padding: '3rem', textAlign: 'center', color: 'var(--text-secondary)' }}>
            Loading deals...
          </div>
        ) : openDeals.length === 0 ? (
          <div className="card" style={{ padding: '3rem', textAlign: 'center', color: 'var(--text-secondary)' }}>
            <Lightbulb size={40} color="var(--text-secondary)" style={{ marginBottom: '1rem', opacity: 0.6 }} />
            <div style={{ fontSize: '1.1rem', fontWeight: 600, marginBottom: '0.5rem', color: 'var(--text-primary)' }}>No open deals</div>
            <div style={{ fontSize: '0.9rem', marginBottom: '1.5rem' }}>
              Create deals in Pipeline to get started.
            </div>
            <button
              onClick={() => navigate('/pipeline')}
              className="btn-primary"
              style={{ display: 'inline-flex', alignItems: 'center', gap: '0.5rem' }}
            >
              <ArrowRight size={16} /> Go to Pipeline
            </button>
          </div>
        ) : (
          <>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(300px, 1fr))', gap: '1.25rem' }}>
            {openDeals.map(deal => {
              const scannedCount = chipCounts[deal.id] || 0;
              const hasInsight = scannedCount > 0;
              return (
                <div
                  key={deal.id}
                  onClick={() => setFilter('All')}
                  className="card"
                  style={{
                    padding: '1.5rem',
                    cursor: 'pointer',
                    border: hasInsight ? '2px solid #22c55e' : '1px solid var(--border-color)',
                    transition: 'all 0.2s',
                  }}
                  onMouseOver={(e) => {
                    e.currentTarget.style.boxShadow = '0 4px 12px rgba(59,130,246,0.15)';
                    e.currentTarget.style.transform = 'translateY(-2px)';
                  }}
                  onMouseOut={(e) => {
                    e.currentTarget.style.boxShadow = 'none';
                    e.currentTarget.style.transform = 'none';
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', marginBottom: '0.75rem', gap: '0.5rem' }}>
                    <div style={{ fontWeight: 700, color: 'var(--text-primary)', fontSize: '1rem', flex: 1 }}>
                      {deal.title}
                    </div>
                    <span style={{
                      fontSize: '0.7rem',
                      padding: '0.35rem 0.75rem',
                      background: hasInsight ? '#22c55e' : '#f59e0b',
                      color: '#fff',
                      borderRadius: '6px',
                      fontWeight: 600,
                      whiteSpace: 'nowrap',
                      textTransform: 'uppercase'
                    }}>
                      {hasInsight ? `✓ ${scannedCount}` : 'Not Scanned'}
                    </span>
                  </div>
                  <div style={{ fontSize: '0.9rem', color: 'var(--text-secondary)', display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
                    <div><span style={{ fontSize: '0.75rem', fontWeight: 600, textTransform: 'uppercase', color: 'var(--text-secondary)' }}>Amount:</span> <span style={{ color: 'var(--text-primary)', fontWeight: 500 }}>{formatMoney(deal.amount || 0, { currency: deal.currency })}</span></div>
                    <div><span style={{ fontSize: '0.75rem', fontWeight: 600, textTransform: 'uppercase', color: 'var(--text-secondary)' }}>Stage:</span> <span style={{ color: 'var(--text-primary)', fontWeight: 500 }}>{deal.stage}</span></div>
                    <div><span style={{ fontSize: '0.75rem', fontWeight: 600, textTransform: 'uppercase', color: 'var(--text-secondary)' }}>Contact:</span> <span style={{ color: 'var(--text-primary)' }}>{deal.contact?.name || 'N/A'}</span></div>
                  </div>
                  <div style={{ marginTop: '1rem', paddingTop: '1rem', borderTop: '1px solid var(--border-color)', display: 'flex', gap: '0.75rem' }}>
                    <button
                      onClick={(e) => {
                        e.stopPropagation();
                        setSelectedDealId(deal.id);
                      }}
                      style={{
                        flex: 1,
                        fontSize: '0.8rem',
                        padding: '0.5rem 0.8rem',
                        background: 'var(--accent-color)',
                        color: '#fff',
                        border: 'none',
                        borderRadius: '6px',
                        cursor: 'pointer',
                        fontWeight: 500,
                        transition: 'all 0.2s',
                      }}
                      onMouseOver={(e) => e.currentTarget.style.opacity = '0.9'}
                      onMouseOut={(e) => e.currentTarget.style.opacity = '1'}
                    >
                      See Insights
                    </button>
                    <button
                      onClick={(e) => {
                        e.stopPropagation();
                        navigate(`/pipeline?dealId=${deal.id}`);
                      }}
                      style={{
                        flex: 1,
                        fontSize: '0.8rem',
                        padding: '0.5rem 0.8rem',
                        background: 'transparent',
                        color: 'var(--accent-color)',
                        border: '1px solid var(--accent-color)',
                        borderRadius: '6px',
                        cursor: 'pointer',
                        fontWeight: 500,
                        transition: 'all 0.2s',
                      }}
                      onMouseOver={(e) => {
                        e.currentTarget.style.background = 'rgba(59,130,246,0.1)';
                      }}
                      onMouseOut={(e) => {
                        e.currentTarget.style.background = 'transparent';
                      }}
                    >
                      View Pipeline
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
          {paginationBar}
          </>
        )
      ) : Object.keys(grouped).length === 0 ? (
        <div className="card" style={{ padding: '3rem', textAlign: 'center', color: 'var(--text-secondary)' }}>
          <Lightbulb size={40} color="var(--text-secondary)" style={{ marginBottom: '1rem', opacity: 0.6 }} />
          <div style={{ fontSize: '1.1rem', fontWeight: 600, marginBottom: '0.5rem', color: 'var(--text-primary)' }}>No insights yet</div>
          <div style={{ fontSize: '0.9rem', marginBottom: '1.5rem' }}>
            {openDealCount > 0
              ? 'Click "Generate Insights" to scan your open deals for risks, opportunities, and next-best-actions.'
              : 'Create deals in Pipeline first, then generate insights.'}
          </div>
          {openDealCount === 0 && (
            <button
              onClick={() => navigate('/pipeline')}
              className="btn-primary"
              style={{ display: 'inline-flex', alignItems: 'center', gap: '0.5rem' }}
            >
              <ArrowRight size={16} /> Go to Pipeline
            </button>
          )}
        </div>
      ) : (
        <>
          {visibleEntries.map(([dealId, items]) => {
            const deal = dealById[dealId];
            return (
              <div key={dealId} className="card deal-insights-group-card" style={{ padding: '2rem', marginBottom: isGeneric ? '1rem' : '1.5rem', border: '1px solid var(--border-color)' }}>
                {/* Deal header */}
                <div
                  className="deal-insights-group-header"
                  role="button"
                  tabIndex={0}
                  onClick={() => navigate(`/pipeline?dealId=${dealId}`)}
                  onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); navigate(`/pipeline?dealId=${dealId}`); } }}
                  title={deal ? `Open ${deal.title} in pipeline` : `Open deal #${dealId} in pipeline`}
                  style={{
                    display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start',
                    marginBottom: '1.5rem', cursor: 'pointer', userSelect: 'none',
                    paddingBottom: '1rem', borderBottom: '2px solid var(--border-color)',
                  }}
                >
                  <div className="deal-insights-group-main" style={{ flex: 1 }}>
                    <div className="deal-insights-group-title" style={{ fontSize: '1.25rem', fontWeight: 700, display: 'flex', alignItems: 'center', gap: '0.75rem', marginBottom: '0.5rem' }}>
                      <span>{deal ? deal.title : `Deal #${dealId}`}</span>
                      <ArrowRight size={18} color="var(--accent-color)" style={{ opacity: 0.7 }} />
                    </div>
                    <div style={{ fontSize: '0.9rem', color: 'var(--text-secondary)', display: 'flex', gap: '1.5rem', flexWrap: 'wrap' }}>
                      {deal && (
                        <>
                          <span style={{ display: 'flex', alignItems: 'center', gap: '0.4rem' }}>
                            <span style={{ fontSize: '0.75rem', textTransform: 'uppercase', letterSpacing: '0.05em' }}>Stage:</span>
                            <span style={{ fontWeight: 500, color: 'var(--text-primary)' }}>{deal.stage}</span>
                          </span>
                          <span style={{ display: 'flex', alignItems: 'center', gap: '0.4rem' }}>
                            <span style={{ fontSize: '0.75rem', textTransform: 'uppercase', letterSpacing: '0.05em' }}>Amount:</span>
                            <span style={{ fontWeight: 600, color: 'var(--text-primary)' }}>{formatMoney(deal.amount || 0, { currency: deal.currency })}</span>
                          </span>
                          <span style={{ display: 'flex', alignItems: 'center', gap: '0.4rem' }}>
                            <span style={{ fontSize: '0.75rem', textTransform: 'uppercase', letterSpacing: '0.05em' }}>Contact:</span>
                            <span style={{ color: 'var(--text-primary)' }}>{deal.contact?.name || 'No contact'}</span>
                          </span>
                        </>
                      )}
                    </div>
                  </div>
                  <span className="deal-insights-group-count" style={{
                    fontSize: '0.8rem', padding: '0.4rem 0.9rem', fontWeight: 600,
                    background: 'var(--accent-color)', color: '#fff', borderRadius: '8px',
                    whiteSpace: 'nowrap',
                  }}>
                    {items.length} insight{items.length !== 1 ? 's' : ''}
                  </span>
                </div>

                {/* Insights list */}
                <div style={{ display: 'flex', flexDirection: 'column', gap: '1rem' }}>
                  {items.map(ins => {
                    const sev = SEVERITY_COLORS[ins.severity] || SEVERITY_COLORS.INFO;
                    return (
                      <div
                        key={ins.id}
                        style={{
                          display: 'flex', alignItems: 'flex-start', gap: '1rem',
                          padding: '1.25rem',
                          background: sev.bg, border: `1px solid ${sev.border}`,
                          borderRadius: '12px',
                          opacity: ins.isResolved ? 0.6 : 1,
                          transition: 'all 0.2s',
                        }}
                      >
                        <div style={{ marginTop: '0.2rem', flexShrink: 0 }}>
                          <TypeIcon type={ins.type} size={20} />
                        </div>
                        <div style={{ flex: 1, minWidth: 0 }}>
                          <div style={{ display: 'flex', gap: '0.75rem', alignItems: 'center', marginBottom: '0.6rem', flexWrap: 'wrap' }}>
                            <span style={{
                              fontSize: '0.75rem', fontWeight: 700, padding: '0.35rem 0.7rem',
                              borderRadius: '6px', background: sev.fg, color: '#fff',
                              letterSpacing: '0.04em',
                              textTransform: 'uppercase',
                            }}>
                              {ins.severity}
                            </span>
                            <span style={{ fontSize: '0.8rem', color: 'var(--text-secondary)', textTransform: 'uppercase', letterSpacing: '0.05em', fontWeight: 500 }}>
                              {ins.type.replace(/_/g, ' ')}
                            </span>
                            <span style={{ fontSize: '0.8rem', color: 'var(--text-secondary)', marginLeft: 'auto' }}>
                              {timeAgo(ins.generatedAt)}
                            </span>
                          </div>
                          <div style={{ fontSize: '1rem', color: 'var(--text-primary)', lineHeight: 1.6, marginBottom: '0.5rem' }}>
                            {ins.insight}
                          </div>
                        </div>
                        {!ins.isResolved && (
                          <button
                            onClick={() => resolveOne(ins.id)}
                            title="Mark resolved"
                            style={{
                              display: 'flex', alignItems: 'center', gap: '0.5rem',
                              padding: '0.6rem 1rem', fontSize: '0.85rem', fontWeight: 500,
                              background: 'rgba(34,197,94,0.12)', color: '#22c55e',
                              border: '1px solid rgba(34,197,94,0.3)',
                              borderRadius: '8px', cursor: 'pointer', transition: 'all 0.2s',
                              flexShrink: 0,
                            }}
                            onMouseOver={(e) => { e.currentTarget.style.background = 'rgba(34,197,94,0.2)'; }}
                            onMouseOut={(e) => { e.currentTarget.style.background = 'rgba(34,197,94,0.12)'; }}
                          >
                            <Check size={16} /> Resolve
                          </button>
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>
            );
          })}
          {paginationBar}
        </>
      )}
      </div>

      {/* Insights Detail Modal */}
      {selectedDealId && (
        <div style={{ position: 'fixed', top: 0, left: 0, right: 0, bottom: 0, background: 'rgba(0,0,0,0.5)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 9999 }} onClick={() => setSelectedDealId(null)}>
          <div className="card" style={{ width: '90%', maxWidth: '700px', maxHeight: '85vh', overflowY: 'auto', padding: '2rem', position: 'relative' }} onClick={(e) => e.stopPropagation()}>
            {/* Close button */}
            <button
              onClick={() => setSelectedDealId(null)}
              style={{
                position: 'absolute',
                top: '1.5rem',
                right: '1.5rem',
                background: 'none',
                border: 'none',
                fontSize: '1.5rem',
                cursor: 'pointer',
                color: 'var(--text-secondary)',
              }}
            >
              ✕
            </button>

            {/* Deal header */}
            {(() => {
              const deal = openDeals.find(d => String(d.id) === String(selectedDealId))
                || dealById[selectedDealId]
                || (modalInsights.length > 0 ? modalInsights[0].dealContext : null)
                || null;
              const dealInsights = modalInsights.filter(i => showResolved || !i.isResolved);
              const isScanned = dealInsights.length > 0;

              return (
                <>
                  <div style={{ marginBottom: '2rem' }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '1rem', marginBottom: '0.75rem' }}>
                      <h2 style={{ fontSize: '1.5rem', fontWeight: 700, color: 'var(--text-primary)' }}>
                        {deal ? deal.title : `Deal #${selectedDealId}`}
                      </h2>
                      <span style={{
                        fontSize: '0.75rem',
                        padding: '0.4rem 0.9rem',
                        background: isScanned ? '#22c55e' : '#f59e0b',
                        color: '#fff',
                        borderRadius: '8px',
                        fontWeight: 600,
                        textTransform: 'uppercase',
                      }}>
                        {isScanned ? '✓ Scanned' : '○ Not Scanned'}
                      </span>
                    </div>
                    {deal && (
                      <div style={{ fontSize: '0.9rem', color: 'var(--text-secondary)', display: 'flex', gap: '1.5rem', flexWrap: 'wrap' }}>
                        <span><strong style={{ color: 'var(--text-primary)' }}>{formatMoney(deal.amount || 0, { currency: deal.currency })}</strong> • {deal.stage}</span>
                        <span><strong style={{ color: 'var(--text-primary)' }}>{deal.contact?.name || 'N/A'}</strong> • {deal.contact?.company || 'N/A'}</span>
                      </div>
                    )}
                  </div>

                  {/* Insights list */}
                  <div style={{ display: 'flex', flexDirection: 'column', gap: '1.25rem' }}>
                    {modalLoading && dealInsights.length === 0 ? (
                      <div style={{ padding: '2rem', textAlign: 'center', color: 'var(--text-secondary)' }}>
                        Loading insights...
                      </div>
                    ) : dealInsights.length === 0 ? (
                      <div style={{ padding: '2rem', textAlign: 'center', background: 'var(--subtle-bg-2)', borderRadius: '12px', color: 'var(--text-secondary)' }}>
                        <Lightbulb size={32} style={{ marginBottom: '0.5rem', opacity: 0.5 }} />
                        <div style={{ fontWeight: 500 }}>No insights yet</div>
                        <div style={{ fontSize: '0.9rem', marginTop: '0.5rem' }}>Generate insights from the main view to see analysis.</div>
                      </div>
                    ) : (
                      dealInsights.map(ins => {
                        const sev = SEVERITY_COLORS[ins.severity] || SEVERITY_COLORS.INFO;
                        return (
                          <div
                            key={ins.id}
                            style={{
                              padding: '1.5rem',
                              background: sev.bg,
                              border: `1px solid ${sev.border}`,
                              borderRadius: '12px',
                              opacity: ins.isResolved ? 0.6 : 1,
                            }}
                          >
                            <div style={{ display: 'flex', gap: '0.75rem', alignItems: 'center', marginBottom: '0.75rem', flexWrap: 'wrap' }}>
                              <span style={{
                                fontSize: '0.75rem',
                                fontWeight: 700,
                                padding: '0.35rem 0.7rem',
                                borderRadius: '6px',
                                background: sev.fg,
                                color: '#fff',
                                textTransform: 'uppercase',
                              }}>
                                {ins.severity}
                              </span>
                              <span style={{ fontSize: '0.8rem', fontWeight: 500, textTransform: 'uppercase', color: 'var(--text-secondary)' }}>
                                {ins.type.replace(/_/g, ' ')}
                              </span>
                              <span style={{ fontSize: '0.8rem', color: 'var(--text-secondary)', marginLeft: 'auto' }}>
                                {timeAgo(ins.generatedAt)}
                              </span>
                            </div>
                            <div style={{ fontSize: '1rem', color: 'var(--text-primary)', lineHeight: 1.6, marginBottom: '1rem' }}>
                              {ins.insight}
                            </div>
                            {!ins.isResolved && (
                              <button
                                onClick={() => resolveOne(ins.id)}
                                style={{
                                  display: 'flex',
                                  alignItems: 'center',
                                  gap: '0.5rem',
                                  padding: '0.6rem 1rem',
                                  fontSize: '0.85rem',
                                  fontWeight: 500,
                                  background: 'rgba(34,197,94,0.12)',
                                  color: '#22c55e',
                                  border: '1px solid rgba(34,197,94,0.3)',
                                  borderRadius: '8px',
                                  cursor: 'pointer',
                                  transition: 'all 0.2s',
                                }}
                                onMouseOver={(e) => { e.currentTarget.style.background = 'rgba(34,197,94,0.2)'; }}
                                onMouseOut={(e) => { e.currentTarget.style.background = 'rgba(34,197,94,0.12)'; }}
                              >
                                <Check size={16} /> Resolve
                              </button>
                            )}
                          </div>
                        );
                      })
                    )}
                  </div>
                </>
              );
            })()}
          </div>
        </div>
      )}

      <style>{`
        @keyframes spin { to { transform: rotate(360deg); } }
        @keyframes fadeIn { from { opacity: 0; transform: translateY(8px); } to { opacity: 1; transform: none; } }
      `}</style>
    </div>
  );
}
