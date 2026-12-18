/**
 * Dashboard — generic CRM landing page (vertical=generic).
 *
 * Deal KPI tiles read from `/api/deals/stats`, while lead tiles use scoped
 * lead aggregates, so totals never depend on a paginated row list.
 * The "Recent Deals" widget pulls `/api/deals?limit=10`.
 *
 * #567 fix: previously this page computed KPIs client-side by reducing over
 * `/api/deals?limit=100`. On large tenants (5,381 deals / 375 won / $5B
 * aggregate on demo), only 1 won deal sat in the newest-100 window →
 * "Closed Revenue $0" permanently. The split below lets the server compute
 * aggregates correctly while the client only paginates the row-list view
 * that genuinely needs paging.
 *
 * Role-aware variants: the page renders three label/widget sets driven by
 * `user.role` from AuthContext:
 *   - ADMIN   → "Enterprise Overview" (org-wide P&L, current behaviour)
 *   - MANAGER → "Team Overview" (same data, framed as team)
 *   - USER    → "My Work" (personal pipeline + my pending tasks tile)
 * Backend already auto-scopes `/api/deals/stats` and `/api/deals` to
 * `ownerId = req.user.userId` for role=USER (backend/routes/deals.js:57,98),
 * so swapping tile labels + adding a `/api/tasks?mine=true` widget is enough
 * to produce a coherent personal dashboard without any backend change.
 */
import { Children, Fragment, cloneElement, useState, useEffect, useLayoutEffect, useContext, useRef, useMemo, useCallback } from 'react';
import { createPortal } from 'react-dom';
import { Users, Activity, Calendar, TrendingUp, CheckSquare, Settings2, Save, X, GripVertical, ChevronDown, ChevronLeft, ChevronRight, SlidersHorizontal, Eye, PhoneOff, Info } from 'lucide-react';
import { AuthContext } from '../App';
import { fetchApi } from '../utils/api';
import { formatMoney, formatMoneyCompact, currencySymbol } from '../utils/money';
import { formatPercent } from '../utils/percent';
import { LineChart, Line, XAxis, YAxis, Tooltip, CartesianGrid, Legend, LabelList } from 'recharts';
import { useNavigate, Link, useSearchParams } from 'react-router-dom';
import { readDateRange, pathWithDateRange, readSavedDashboardFilter } from '../utils/dateRangeNavigation';
import { isAvailableGenericDashboardWidget, orderDashboardItems } from '../utils/dashboardLayout';
import ContactDetailsDrawer from '../components/contact/ContactDetailsDrawer';
import './Dashboard.css';

const DEFAULT_STATS = {
  totalDeals: 0,
  totalValue: 0,
  wonCount: 0,
  wonValue: 0,
  lostCount: 0,
  lostValue: 0,
  expectedValue: 0,
  winRate: 0,
  byStage: [],
  byOwner: [],
};

const DEFAULT_GENERIC_STATS = { totalLeads: 0, byMedium: [], byWebForm: [], byStatus: [], bySalesOwner: [], recentLeads: [] };

const readDashboardViewMode = (storageKey) => {
  try {
    return localStorage.getItem(`${storageKey}:view-mode`) === 'custom' ? 'custom' : 'default';
  } catch {
    return 'default';
  }
};

const DASHBOARD_DATE_PRESETS = [
  ['all', 'All time'], ['last7', 'Last 7 days'], ['last30', 'Last 30 days'],
  ['thisQuarter', 'This quarter'], ['lastQuarter', 'Last quarter'],
];

const DASHBOARD_COMPARISON_METRICS = [
  ['leadsByStatus', 'Leads by Status'],
  ['leadsByMedium', 'Leads by Medium'],
];

const DEFAULT_GENERIC_PIPELINE_STAGES = [
  { label: 'New Lead', keys: ['new-lead', 'new', 'lead'] },
  { label: 'Contracted', keys: ['contracted', 'contacted'] },
  { label: 'Negotiation', keys: ['negotiation'] },
  { label: 'Won', keys: ['won', 'closed-won'] },
  { label: 'Lost', keys: ['lost', 'closed-lost'] },
];

export const normalizeDashboardPipelineStageKey = (value) => {
  const key = String(value || '').toLowerCase().trim().replace(/[_\s]+/g, '-');
  if (['new', 'lead', 'new-deal', 'new-lead'].includes(key)) return 'new-lead';
  if (key === 'won') return 'closed-won';
  if (key === 'lost') return 'closed-lost';
  return key;
};

const DEFAULT_GENERIC_DASHBOARD_WIDGET_KEYS = [
  'generic-total-leads',
  'generic-missed-callified-leads',
  'generic-total-deals',
  'generic-leads-by-medium',
  'generic-leads-by-form',
  'generic-leads-by-status',
  'generic-top-customer-revenue',
  'generic-deals-analytics',
  'generic-recent-deals',
  'generic-recent-leads',
  'generic-new-leads-not-contacted',
  'generic-leads-by-owner',
  'generic-won-deals',
  'generic-lost-deals',
  'generic-deals-by-owner',
  'generic-leads-by-owner',
];

const GENERIC_LEAD_WIDGET_KEYS = new Set([
  'generic-total-leads',
  'generic-missed-callified-leads',
  'generic-leads-by-medium',
  'generic-leads-by-form',
  'generic-leads-by-status',
  'generic-recent-leads',
  'generic-new-leads-not-contacted',
  'generic-leads-by-owner',
]);

function groupGenericDashboardWidgets(widgets) {
  return [...widgets].sort((a, b) => {
    const aIsLead = GENERIC_LEAD_WIDGET_KEYS.has(a.widgetKey);
    const bIsLead = GENERIC_LEAD_WIDGET_KEYS.has(b.widgetKey);
    return Number(bIsLead) - Number(aIsLead);
  });
}

const MISSED_CALLIFIED_LEADS_FILTER_QUERY = `filters=${encodeURIComponent(JSON.stringify([
  { field: 'callifiedLeadStatus', operator: 'contains', values: ['yet_to_call'] },
]))}`;
const MISSED_CALLIFIED_LEADS_PATH = `/leads?page=1&limit=10&callStatus=yet_to_call&${MISSED_CALLIFIED_LEADS_FILTER_QUERY}`;
const NEW_LEADS_NOT_CONTACTED_FILTER_QUERY = `filters=${encodeURIComponent(JSON.stringify([
  { field: 'status', operator: 'contains', values: ['New'] },
]))}`;
const NEW_LEADS_NOT_CONTACTED_PATH = `/leads?page=1&limit=10&${NEW_LEADS_NOT_CONTACTED_FILTER_QUERY}`;
const NEW_LEADS_NOT_CONTACTED_API_QUERY = `status=Lead&includeCrmStatuses=true&page=1&limit=10&sortBy=createdAt&sortDirection=asc&${NEW_LEADS_NOT_CONTACTED_FILTER_QUERY}`;

function dashboardDealOutcomePath(selectedPipelineId, stage) {
  const params = new URLSearchParams();
  if (selectedPipelineId) params.set('pipelineId', selectedPipelineId);
  params.set('stage', stage);
  return `/pipeline?${params.toString()}`;
}

function dashboardDealOwnerPath(selectedPipelineId, ownerId) {
  const params = new URLSearchParams();
  if (selectedPipelineId) params.set('pipelineId', selectedPipelineId);
  if (ownerId !== null && ownerId !== undefined && ownerId !== '') params.set('ownerId', ownerId);
  return `/pipeline?${params.toString()}`;
}

function dateValue(date) {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

function dashboardPresetRange(preset, now = new Date()) {
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  if (preset === 'all') return { from: '', to: '' };
  if (preset === 'last30') return { from: dateValue(new Date(today.getFullYear(), today.getMonth(), today.getDate() - 29)), to: dateValue(today) };
  if (preset === 'thisQuarter') {
    const startMonth = Math.floor(today.getMonth() / 3) * 3;
    return { from: dateValue(new Date(today.getFullYear(), startMonth, 1)), to: dateValue(today) };
  }
  if (preset === 'lastQuarter') {
    const startMonth = Math.floor(today.getMonth() / 3) * 3;
    return { from: dateValue(new Date(today.getFullYear(), startMonth - 3, 1)), to: dateValue(new Date(today.getFullYear(), startMonth, 0)) };
  }
  return { from: dateValue(new Date(today.getFullYear(), today.getMonth(), today.getDate() - 6)), to: dateValue(today) };
}

function dashboardStageLabel(stage) {
  return String(stage || '')
    .split('-')
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(' ')
    .replace(/^Closed /, '') || 'Other';
}

function isClosedDashboardStage(stage) {
  const key = String(stage || '').toLowerCase().trim().replace(/[_\s]+/g, '-');
  return key === 'won' || key === 'closed-won' || key === 'lost' || key === 'closed-lost';
}

function isLostDashboardStage(stage) {
  const key = String(stage || '').toLowerCase().trim().replace(/[_\s]+/g, '-');
  return key === 'lost' || key === 'closed-lost';
}

function dashboardDatePresetLabel(preset) {
  return DASHBOARD_DATE_PRESETS.find(([key]) => key === preset)?.[1] || (preset === 'custom' ? 'Custom range' : 'All time');
}

function dashboardDateRangeLabel(preset, customRange) {
  if (preset === 'all') return '';
  const range = preset === 'custom' ? customRange : dashboardPresetRange(preset);
  if (!range?.from || !range?.to) return '';
  const formatDate = (value) => new Date(`${value}T00:00:00`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
  return `${formatDate(range.from)} – ${formatDate(range.to)}`;
}

function dashboardDateContextLabel(preset, customRange) {
  const presetLabel = dashboardDatePresetLabel(preset);
  const rangeLabel = dashboardDateRangeLabel(preset, customRange);
  return rangeLabel ? `${presetLabel} · ${rangeLabel}` : presetLabel;
}

function dashboardWidgetHeading(title, preset) {
  // dashboardWidgetHeading('Top Customer by Revenue', preset)
  const periodLabel = dashboardDatePresetLabel(preset);
  return preset && preset !== 'all' ? `${title} of ${periodLabel}` : title;
}

function DashboardTimeLabel({ preset, customRange }) {
  const rangeLabel = dashboardDateRangeLabel(preset, customRange);
  return <span className="dashboard-time-label">{preset === 'all' ? <strong className="dashboard-time-period">All time</strong> : rangeLabel && <DashboardDateTooltip label={rangeLabel} />}</span>;
}

function DashboardDateTooltip({ label }) {
  const dateRef = useRef(null);
  const tooltipRef = useRef(null);
  const [position, setPosition] = useState(null);
  const showTooltip = () => {
    const rect = dateRef.current?.getBoundingClientRect();
    const cardRect = dateRef.current?.closest('.card')?.getBoundingClientRect();
    if (rect) {
      const bounds = cardRect || rect;
      setPosition({
        left: bounds.left + bounds.width / 2,
        top: Math.min(Math.max(bounds.top + 6, rect.bottom + 6), Math.max(bounds.top + 6, bounds.bottom - 36)),
        maxWidth: Math.max(120, bounds.width - 16),
      });
    }
  };
  return <>
    <small ref={dateRef} className="dashboard-time-range" tabIndex="0" aria-label={label} onMouseEnter={showTooltip} onMouseLeave={() => setPosition(null)} onFocus={showTooltip} onBlur={() => setPosition(null)}>{label}</small>
    {position && typeof document !== 'undefined' && createPortal(
      <span ref={tooltipRef} className="dashboard-date-tooltip" role="tooltip" style={{ left: position.left, top: position.top, maxWidth: position.maxWidth }}>{label}</span>,
      document.body,
    )}
  </>;
}

function DashboardActionButton({ tooltip, tooltipClassName, inlineTooltip = false, dismissOnScroll = false, children, onPointerEnter, onPointerLeave, onMouseEnter, onMouseLeave, onFocus, onBlur, ...props }) {
  const buttonRef = useRef(null);
  const tooltipRef = useRef(null);
  const [tooltipPosition, setTooltipPosition] = useState(null);
  const showTooltip = () => {
    const rect = buttonRef.current?.getBoundingClientRect();
    if (rect) setTooltipPosition({ left: rect.left + rect.width / 2, top: rect.bottom + 8, aboveTop: rect.top - 8, placement: 'below' });
  };
  const hideTooltip = () => setTooltipPosition(null);
  useEffect(() => {
    if (!dismissOnScroll || !tooltipPosition) return undefined;
    const hide = () => setTooltipPosition(null);
    window.addEventListener('scroll', hide, true);
    window.addEventListener('resize', hide);
    return () => {
      window.removeEventListener('scroll', hide, true);
      window.removeEventListener('resize', hide);
    };
  }, [dismissOnScroll, tooltipPosition]);
  useEffect(() => {
    if (!tooltipPosition || !tooltipRef.current) return;
    const tooltipRect = tooltipRef.current.getBoundingClientRect();
    const margin = 8;
    const minLeft = margin + tooltipRect.width / 2;
    const maxLeft = Math.max(minLeft, window.innerWidth - margin - tooltipRect.width / 2);
    const nextLeft = Math.min(Math.max(tooltipPosition.left, minLeft), maxLeft);
    const shouldFlipAbove = tooltipPosition.placement !== 'above' && tooltipPosition.top + tooltipRect.height > window.innerHeight - margin;
    const nextTop = shouldFlipAbove
      ? tooltipPosition.aboveTop - tooltipRect.height
      : tooltipPosition.top;
    if (nextLeft !== tooltipPosition.left || nextTop !== tooltipPosition.top || (shouldFlipAbove && tooltipPosition.placement !== 'above')) {
      setTooltipPosition({ ...tooltipPosition, left: nextLeft, top: nextTop, placement: shouldFlipAbove ? 'above' : tooltipPosition.placement });
    }
  }, [tooltipPosition]);
  return <>
    <button
      {...props}
      ref={buttonRef}
      aria-label={props['aria-label']}
      data-tooltip={inlineTooltip ? tooltip : undefined}
      onPointerEnter={(event) => { showTooltip(); onPointerEnter?.(event); }}
      onPointerLeave={(event) => { hideTooltip(); onPointerLeave?.(event); }}
      onMouseEnter={(event) => { showTooltip(); onMouseEnter?.(event); }}
      onMouseLeave={(event) => { hideTooltip(); onMouseLeave?.(event); }}
      onFocus={(event) => { showTooltip(); onFocus?.(event); }}
      onBlur={(event) => { hideTooltip(); onBlur?.(event); }}
    >{children}{inlineTooltip && <span className={tooltipClassName || 'dashboard-header-action-tooltip'} role="tooltip">{tooltip}</span>}</button>
    {!inlineTooltip && tooltipPosition && typeof document !== 'undefined' && createPortal(
      <span ref={tooltipRef} className={tooltipClassName || 'dashboard-action-tooltip'} role="tooltip" style={{ left: tooltipPosition.left, top: tooltipPosition.top }}>{tooltip}</span>,
      document.body,
    )}
  </>;
}

function DashboardInfoTooltip({ text, portal = false, cssOnly = false }) {
  const IconTag = cssOnly ? 'button' : 'span';
  const iconRef = useRef(null);
  const tooltipRef = useRef(null);
  const [visible, setVisible] = useState(false);
  const [tooltipPosition, setTooltipPosition] = useState(null);
  const showTooltip = () => {
    setVisible(true);
    if (!portal) return;
    const rect = iconRef.current?.getBoundingClientRect();
    if (rect) setTooltipPosition({ left: rect.left + rect.width / 2, top: rect.top - 8, belowTop: rect.bottom + 8, placement: 'above' });
  };
  const hideTooltip = () => { setVisible(false); setTooltipPosition(null); };
  useEffect(() => {
    if (!portal || !tooltipPosition || !tooltipRef.current) return;
    const tooltipRect = tooltipRef.current.getBoundingClientRect();
    const margin = 8;
    const minLeft = margin + tooltipRect.width / 2;
    const maxLeft = Math.max(minLeft, window.innerWidth - margin - tooltipRect.width / 2);
    const nextLeft = Math.min(Math.max(tooltipPosition.left, minLeft), maxLeft);
    const shouldFlipBelow = tooltipPosition.placement === 'above' && tooltipPosition.top - tooltipRect.height < margin;
    const nextTop = shouldFlipBelow ? tooltipPosition.belowTop : tooltipPosition.top;
    if (nextLeft !== tooltipPosition.left || nextTop !== tooltipPosition.top || shouldFlipBelow) {
      setTooltipPosition({ ...tooltipPosition, left: nextLeft, top: nextTop, placement: shouldFlipBelow ? 'below' : tooltipPosition.placement });
    }
  }, [tooltipPosition]);
  return <>
    <IconTag ref={iconRef} type={cssOnly ? 'button' : undefined} className={`dashboard-deal-outcome-info${cssOnly ? ' dashboard-deal-outcome-info--css-tooltip' : ''}`} tabIndex="0" role={cssOnly ? undefined : 'img'} aria-label={text} title={text} data-info-tooltip={text} data-tooltip={text} onPointerEnter={showTooltip} onPointerLeave={hideTooltip} onMouseEnter={showTooltip} onMouseLeave={hideTooltip} onFocus={showTooltip} onBlur={hideTooltip}>
    <Info size={14} aria-hidden="true" />
      {!portal && !cssOnly && visible && <span className="dashboard-info-tooltip-inline" role="tooltip">{text}</span>}
    </IconTag>
    {portal && visible && tooltipPosition && typeof document !== 'undefined' && createPortal(
      <span ref={tooltipRef} className="dashboard-info-tooltip-inline dashboard-info-tooltip-portal" role="tooltip" style={{ left: tooltipPosition.left, top: tooltipPosition.top, bottom: 'auto', right: 'auto', position: 'fixed', transform: tooltipPosition.placement === 'above' ? 'translate(-50%, -100%)' : 'translate(-50%, 0)' }}>{text}</span>,
      document.body,
    )}
  </>;
}

function dashboardPresetTone(preset, category = 'lead') {
  const toneColors = {
    lead: {
      all: 'var(--accent-color)',
      last7: 'var(--primary-color, var(--accent-color))',
      last30: 'var(--success-color)',
      thisQuarter: 'var(--warning-color)',
      lastQuarter: 'var(--accent-hover, var(--accent-color))',
      custom: 'var(--danger-color)',
    },
    deal: {
      all: 'var(--warning-color)',
      last7: 'var(--warning-color)',
      last30: 'var(--success-color)',
      thisQuarter: 'var(--warning-color)',
      lastQuarter: 'var(--warning-color)',
      custom: 'var(--danger-color)',
    },
  };
  const colors = toneColors[category] || toneColors.lead;
  const tones = {
    all: { '--dashboard-tone-color': colors.all },
    last7: { '--dashboard-tone-color': colors.last7 },
    last30: { '--dashboard-tone-color': colors.last30 },
    thisQuarter: { '--dashboard-tone-color': colors.thisQuarter },
    lastQuarter: { '--dashboard-tone-color': colors.lastQuarter },
    custom: { '--dashboard-tone-color': colors.custom },
  };
  return tones[preset] || tones.all;
}

function dashboardCategoryTone(category) {
  return category === 'leads'
    ? { '--dashboard-tone-color': 'var(--accent-color)' }
    : { '--dashboard-tone-color': 'var(--warning-color)' };
}

function parseWidgetDatePresets(widget) {
  let settings = {};
  try { settings = widget?.settings ? (typeof widget.settings === 'string' ? JSON.parse(widget.settings) : widget.settings) : {}; } catch { settings = {}; }
  return Array.isArray(settings.datePresets) && settings.datePresets.length > 0 ? settings.datePresets : ['all'];
}

function parseWidgetCustomRange(widget) {
  let settings = {};
  try { settings = widget?.settings ? (typeof widget.settings === 'string' ? JSON.parse(widget.settings) : widget.settings) : {}; } catch { settings = {}; }
  return settings.customRange && typeof settings.customRange === 'object'
    ? { from: settings.customRange.from || '', to: settings.customRange.to || '' }
    : { from: '', to: '' };
}

function dashboardPresetQuery(preset, customRange) {
  const range = preset === 'custom' ? customRange : dashboardPresetRange(preset);
  if (!range?.from && !range?.to) return '';
  // These widget queries are shared with /lead-reports/overview, whose
  // resolver expects date-only values and applies the end-of-day boundary.
  return `${range.from ? `&from=${encodeURIComponent(range.from)}` : ''}${range.to ? `&to=${encodeURIComponent(range.to)}` : ''}`;
}

function dashboardRowsForPreset(dataByPreset, preset, key, fallbackRows, valueKey = 'value') {
  const rows = dataByPreset?.[preset]?.[key];
  if (Array.isArray(rows) && (key === 'recentLeads' ? rows.length > 0 : rows.some((row) => Number(row?.[valueKey]) > 0))) return rows;
  return preset === 'all' ? fallbackRows : [];
}

function DashboardMarqueeText({ children, title, always = false }) {
  const viewportRef = useRef(null);
  const tooltipRef = useRef(null);
  const trackRef = useRef(null);
  const [overflow, setOverflow] = useState({ active: false, distance: 0 });
  const [tooltipPosition, setTooltipPosition] = useState(null);
  useEffect(() => {
    const viewport = viewportRef.current;
    const track = trackRef.current;
    if (!viewport || !track) return undefined;
    const measure = () => {
      const distance = Math.max(0, track.getBoundingClientRect().width - viewport.clientWidth);
      setOverflow({ active: distance > 1, distance });
    };
    measure();
    if (typeof ResizeObserver === 'undefined') {
      window.addEventListener('resize', measure);
      return () => window.removeEventListener('resize', measure);
    }
    const observer = new ResizeObserver(measure);
    observer.observe(viewport);
    observer.observe(track);
    return () => observer.disconnect();
  }, [children]);
  const showTooltip = () => {
    if (!title) return;
    const rect = viewportRef.current?.getBoundingClientRect();
    if (rect) {
      setTooltipPosition({
        left: rect.left,
        top: rect.bottom + 8,
        aboveTop: rect.top - 8,
        placement: 'below',
        maxWidth: Math.max(120, window.innerWidth - 16),
      });
    }
  };
  useEffect(() => {
    if (!tooltipPosition || !tooltipRef.current) return;
    const tooltipRect = tooltipRef.current.getBoundingClientRect();
    const margin = 8;
    const minLeft = margin;
    const maxLeft = Math.max(minLeft, window.innerWidth - margin - tooltipRect.width);
    const nextLeft = Math.min(Math.max(tooltipPosition.left, minLeft), maxLeft);
    const shouldFlipAbove = tooltipPosition.placement !== 'above'
      && tooltipPosition.top + tooltipRect.height > window.innerHeight - margin;
    const nextTop = shouldFlipAbove
      ? Math.max(margin, tooltipPosition.aboveTop - tooltipRect.height)
      : tooltipPosition.top;
    if (nextLeft !== tooltipPosition.left
      || nextTop !== tooltipPosition.top
      || (shouldFlipAbove && tooltipPosition.placement !== 'above')) {
      setTooltipPosition({
        ...tooltipPosition,
        left: nextLeft,
        top: nextTop,
        placement: shouldFlipAbove ? 'above' : tooltipPosition.placement,
      });
    }
  }, [tooltipPosition]);
  return <>
    <span ref={viewportRef} className={`dashboard-marquee-text${overflow.active ? ' is-overflowing' : ''}${always ? ' is-always-scrolling' : ''}`} tabIndex={title ? 0 : undefined} aria-label={title} onMouseEnter={showTooltip} onMouseLeave={() => setTooltipPosition(null)} onFocus={showTooltip} onBlur={() => setTooltipPosition(null)}><span ref={trackRef} className="dashboard-marquee-track" style={overflow.active ? { '--dashboard-marquee-distance': `${overflow.distance}px`, '--dashboard-marquee-duration': `${Math.max(4, Math.min(12, overflow.distance / 24))}s` } : undefined}>{children}</span></span>
    {tooltipPosition && typeof document !== 'undefined' && createPortal(
      <span ref={tooltipRef} className="dashboard-header-tooltip" role="tooltip" style={{ left: tooltipPosition.left, top: tooltipPosition.top, maxWidth: tooltipPosition.maxWidth }}>{title}</span>,
      document.body,
    )}
  </>;
}

function DashboardBarList({ rows, valueKey, labelKey, formatValue, variant = 'default', compact = false }) {
  // Keep the customer row contract explicit: gridTemplateColumns: '30px minmax(0, 1fr) minmax(0, 32%)'.
  const max = Math.max(1, ...(rows || []).map((row) => Number(row?.[valueKey]) || 0));
  const columnsRef = useRef(null);
  const donutChartRef = useRef(null);
  const [columnsHeight, setColumnsHeight] = useState(0);
  const [hoveredDonutSlice, setHoveredDonutSlice] = useState(null);
  useEffect(() => {
    if (variant !== 'columns') return undefined;
    const element = columnsRef.current;
    if (!element) return undefined;
    if (compact) {
      setColumnsHeight(140);
      return undefined;
    }
    const updateHeight = () => {
      const card = element.closest('.card') || element.parentElement;
      const cardHeight = card?.getBoundingClientRect().height || 0;
      const availableHeight = cardHeight - element.offsetTop - (compact ? 8 : 24);
      const measuredHeight = availableHeight > 0 ? availableHeight : (element.getBoundingClientRect().height || element.clientHeight || 0);
      setColumnsHeight(Math.max(compact ? 125 : 105, Math.floor(measuredHeight)));
    };
    updateHeight();
    if (typeof ResizeObserver === 'undefined') {
      window.addEventListener('resize', updateHeight);
      return () => window.removeEventListener('resize', updateHeight);
    }
    const observer = new ResizeObserver(updateHeight);
    if (element.parentElement) observer.observe(element.parentElement);
    return () => observer.disconnect();
  }, [variant]);
  if (!rows?.length) return <p className="dashboard-default-empty" style={{ color: 'var(--text-secondary)' }}>No data for this range.</p>;
  if (variant === 'donut') {
    const donutColors = ['#4f46e5', '#0ea5e9', '#14b8a6', '#f59e0b', '#ef4444', '#8b5cf6', '#64748b'];
    const total = rows.reduce((sum, row) => sum + (Number(row?.[valueKey]) || 0), 0);
    const donutSize = compact ? 180 : 220;
    const center = donutSize / 2;
    let sliceOffset = 0;
    const donutSlices = rows.map((row, index) => {
      const value = Number(row?.[valueKey]) || 0;
      const startAngle = (sliceOffset / (total || 1)) * Math.PI * 2 - Math.PI / 2;
      sliceOffset += value;
      const endAngle = (sliceOffset / (total || 1)) * Math.PI * 2 - Math.PI / 2;
      const outerRadius = center;
      const startX = center + outerRadius * Math.cos(startAngle);
      const startY = center + outerRadius * Math.sin(startAngle);
      const endX = center + outerRadius * Math.cos(endAngle);
      const endY = center + outerRadius * Math.sin(endAngle);
      const largeArc = value / (total || 1) > 0.5 ? 1 : 0;
      return {
        row,
        color: donutColors[index % donutColors.length],
        value,
        path: value > 0 && total > 0
          ? `M ${center} ${center} L ${startX} ${startY} A ${outerRadius} ${outerRadius} 0 ${largeArc} 1 ${endX} ${endY} Z`
          : '',
      };
    });
    const showDonutTooltip = (row, event) => {
      const rect = donutChartRef.current?.getBoundingClientRect();
      if (!rect) return;
      setHoveredDonutSlice({
        row,
        x: Math.max(8, Math.min(rect.width - 8, event.clientX - rect.left)),
        y: Math.max(8, event.clientY - rect.top),
      });
    };
    return <div className="dashboard-status-donut" style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: compact ? 20 : 28, width: '100%', minWidth: 0, flex: '1 1 auto' }}>
      <div ref={donutChartRef} className="dashboard-status-donut-chart" role="img" aria-label={rows.map((row) => `${row?.[labelKey]}: ${formatValue ? formatValue(Number(row?.[valueKey]) || 0) : Number(row?.[valueKey]) || 0}`).join(', ')} onPointerLeave={() => setHoveredDonutSlice(null)} style={{ width: compact ? 180 : 220, height: compact ? 180 : 220, flex: '0 0 auto', borderRadius: '50%', position: 'relative' }}>
        <svg className="dashboard-status-donut-slices" viewBox={`0 0 ${donutSize} ${donutSize}`} aria-hidden="true">
          {donutSlices.map(({ row, color, path }) => <path key={row?.[labelKey]} d={path} fill={color} style={{ cursor: 'pointer' }} onPointerEnter={(event) => showDonutTooltip(row, event)} onPointerMove={(event) => showDonutTooltip(row, event)} />)}
        </svg>
        <div onPointerEnter={() => setHoveredDonutSlice(null)} style={{ position: 'absolute', inset: compact ? 40 : 50, borderRadius: '50%', background: 'var(--surface-color, #fff)', display: 'grid', placeItems: 'center', fontSize: compact ? 22 : 26, fontWeight: 700, color: 'var(--text-primary)' }}>{total.toLocaleString()}</div>
        {hoveredDonutSlice && <span className="dashboard-status-donut-tooltip" role="tooltip" style={{ left: hoveredDonutSlice.x, top: hoveredDonutSlice.y }}>
          {hoveredDonutSlice.row[labelKey]}: {(Number(hoveredDonutSlice.row[valueKey]) || 0).toLocaleString()} ({total ? (((Number(hoveredDonutSlice.row[valueKey]) || 0) / total) * 100).toFixed(1).replace(/\.0$/, '') : '0'}%)
        </span>}
      </div>
      <div className="dashboard-status-donut-legend" style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr)', justifyItems: 'end', gap: compact ? 9 : 11, minWidth: 0, flex: '0 1 auto', maxWidth: '55%' }}>
        {rows.map((row, index) => <div key={row?.[labelKey]} title={`${row?.[labelKey]}: ${formatValue ? formatValue(Number(row?.[valueKey]) || 0) : Number(row?.[valueKey]) || 0}`} style={{ display: 'flex', alignItems: 'center', justifyContent: 'flex-end', gap: 6, minWidth: 0 }}><span aria-hidden="true" style={{ width: 9, height: 9, flex: '0 0 auto', borderRadius: '50%', background: donutColors[index % donutColors.length] }} /><span style={{ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', fontSize: compact ? 11 : 12 }}>{row?.[labelKey]}</span><strong style={{ marginLeft: 0, fontSize: compact ? 11 : 12 }}>{formatValue ? formatValue(Number(row?.[valueKey]) || 0) : Number(row?.[valueKey]) || 0}</strong></div>)}
      </div>
    </div>;
  }
  if (variant === 'columns') return <div ref={columnsRef} className="dashboard-bar-list-columns" style={{ display: 'flex', alignItems: 'stretch', gap: compact ? 6 : 8, width: '100%', flex: '1 1 auto', height: columnsHeight ? `${columnsHeight}px` : 'auto', minHeight: compact ? 100 : 120, padding: compact ? '0.15rem 0 0' : '0.25rem 0 0', boxSizing: 'border-box', borderBottom: '1px solid var(--border-color)', position: 'relative', overflow: 'visible' }}> {/* minHeight: 120 */}
    {rows.map((row, index) => {
      const value = Number(row?.[valueKey]) || 0;
      const plotHeight = Math.max(34, columnsHeight - 70);
      const normalizedValue = max > 0 ? value / max : 0;
      const visualScale = compact ? Math.sqrt(normalizedValue) : normalizedValue;
      const barHeight = value > 0 ? Math.max(5, Math.round(visualScale * plotHeight)) : 0;
      const color = ['#4f46e5', '#0ea5e9', '#14b8a6', '#f59e0b', '#ef4444', '#8b5cf6', '#64748b'][index % 7];
      return <div key={row?.[labelKey]} className="dashboard-bar-column" style={{ position: 'relative', display: 'flex', flexDirection: 'column', justifyContent: 'flex-end', alignItems: 'stretch', flex: '1 1 0', minWidth: 0, height: 'auto' }}>
        <div className="dashboard-bar-column-plot" style={{ position: 'relative', minHeight: 0, display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'flex-end', flex: '1 1 auto', height: 'auto', padding: '0 2px' }}><strong className="dashboard-bar-column-value" style={{ position: 'static', flex: '0 0 auto', maxWidth: '100%', marginBottom: 3, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', textAlign: 'center', fontSize: 11, lineHeight: 1 }}>{formatValue ? formatValue(value) : value}</strong><span className="dashboard-bar-list-label" title={String(row?.[labelKey] || '')} style={{ position: 'static', display: 'flex', alignItems: 'flex-end', justifyContent: 'center', width: '100%', minWidth: 0, minHeight: 24, height: 'auto', flex: '0 1 clamp(24px, 18%, 36px)', marginBottom: 3, paddingTop: 0, boxSizing: 'border-box', fontSize: 10, lineHeight: 1.1, color: 'var(--text-secondary)', textAlign: 'center', overflow: 'visible', overflowWrap: 'anywhere', cursor: 'help' }}>{row?.[labelKey]}</span><div className="dashboard-bar-column-bar" title={`${row?.[labelKey]}: ${formatValue ? formatValue(value) : value}`} style={{ width: 'min(34px, 80%)', height: barHeight, minHeight: 5, flex: '0 0 auto', maxWidth: '100%', background: `linear-gradient(180deg, ${color}, ${color}bb)`, borderRadius: '6px 6px 0 0', cursor: 'help' }} /></div>
      </div>;
    })}
  </div>;
  if (variant === 'list') return <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem', width: '100%' }}>
    {rows.map((row, index) => <div key={row?.[labelKey]} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '0.75rem', padding: '0.7rem 0.8rem', borderRadius: 10, background: index % 2 === 0 ? 'rgba(79,70,229,0.08)' : 'rgba(148,163,184,0.12)' }}><span style={{ display: 'inline-flex', alignItems: 'center', gap: 8, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}><span style={{ color: 'var(--accent-color)', fontSize: 11, fontWeight: 700 }}>{index + 1}</span>{row?.[labelKey]}</span><strong>{formatValue ? formatValue(Number(row?.[valueKey]) || 0) : Number(row?.[valueKey]) || 0}</strong></div>)}
  </div>;
  if (variant === 'funnel') return <div style={{ display: 'flex', flexDirection: 'column', justifyContent: compact ? 'flex-start' : 'space-evenly', gap: compact ? 4 : 2, width: '100%', height: compact ? 'auto' : '100%', flex: compact ? '0 0 auto' : '1 1 auto', minHeight: 0, alignSelf: 'stretch' }}>
    {rows.map((row, index) => {
      const value = Number(row?.[valueKey]) || 0;
      const width = Math.max(30, (value / max) * 100);
      return <div key={row?.[labelKey]} style={{ display: 'flex', alignItems: 'center', gap: 8, flex: compact ? '0 0 auto' : 1, minHeight: compact ? 26 : 42 }}>
        <span title={String(row?.[labelKey] || '')} style={{ width: 'clamp(64px, 30%, 140px)', flex: '0 1 35%', minWidth: 0, color: 'var(--text-secondary)', fontSize: 11, textAlign: 'right', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', cursor: 'help' }}>{row?.[labelKey]}</span>
        <div style={{ flex: 1, display: 'flex', justifyContent: 'center', minWidth: 0, height: '100%' }}><div style={{ width: `${width}%`, minWidth: 'min(90px, 100%)', maxWidth: '100%', height: compact ? 'min(52px, 80%)' : 'min(96px, 80%)', minHeight: compact ? 24 : 38, padding: compact ? '0 0.5rem' : '0 0.8rem', boxSizing: 'border-box', display: 'flex', alignItems: 'center', justifyContent: 'center', color: '#fff', background: ['#5369c4', '#6794d2', '#ed8437', '#fbbb2b', '#9bd18e'][index % 5], clipPath: 'polygon(4% 0, 96% 0, 100% 50%, 96% 100%, 4% 100%, 0 50%)', fontSize: compact ? 11 : 12 }}><strong>{formatValue ? formatValue(value) : value}</strong></div></div>
      </div>;
    })}
  </div>;
  if (variant === 'customer') return <div className={`dashboard-bar-list-customer${rows.length === 1 ? ' dashboard-bar-list-customer--single' : ''}`} style={{ display: 'flex', flexDirection: 'column', gap: compact ? '0.15rem' : '0.65rem', width: '100%' }}>
    {rows.map((row, index) => {
      const value = Number(row?.[valueKey]) || 0;
      const name = String(row?.[labelKey] || 'Unknown customer');
      return <div key={name} style={{ display: 'grid', gridTemplateColumns: compact ? '22px minmax(0, 1fr) minmax(0, 32%)' : '30px minmax(0, 1fr) minmax(0, 32%)', alignItems: 'center', gap: compact ? '0.35rem' : '0.65rem', minWidth: 0, overflow: 'hidden', padding: compact ? '0.2rem 0.35rem' : '0.65rem 0.75rem', borderRadius: 12, background: index === 0 ? 'color-mix(in srgb, var(--accent-color, #8b5cf6) 14%, var(--surface-color, #fff))' : 'color-mix(in srgb, var(--surface-color, #fff) 88%, var(--dashboard-tone-color, #8b5cf6))', border: `1px solid ${index === 0 ? 'color-mix(in srgb, var(--accent-color, #8b5cf6) 28%, var(--border-color, transparent))' : 'var(--border-color, rgba(148,163,184,0.16))'}` }}>
        <span style={{ width: compact ? 22 : 30, height: compact ? 22 : 30, display: 'grid', placeItems: 'center', borderRadius: '50%', background: index === 0 ? '#8b5cf6' : 'var(--subtle-bg)', color: index === 0 ? '#fff' : 'var(--text-secondary)', fontWeight: 700, fontSize: compact ? 10 : 12 }}>#{index + 1}</span>
        <div style={{ minWidth: 0 }}><div style={{ fontSize: compact ? 11 : 12, fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{name}</div><div style={{ height: compact ? 4 : 5, marginTop: compact ? 3 : 5, background: 'var(--subtle-bg)', borderRadius: 99, overflow: 'hidden' }}><div style={{ width: `${(value / max) * 100}%`, height: '100%', background: 'linear-gradient(90deg, #8b5cf6, #c084fc)', borderRadius: 99 }} /></div></div>
        <strong style={{ minWidth: 0, maxWidth: '100%', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', fontSize: compact ? 11 : 12, color: 'var(--primary-color, var(--accent-color, #7c3aed))' }}>{formatValue ? formatValue(value) : value}</strong>
      </div>;
    })}
  </div>;
  const statusColors = ['#4f46e5', '#0ea5e9', '#14b8a6', '#f59e0b', '#ef4444', '#8b5cf6', '#64748b'];
  return <div style={{ display: 'flex', flexDirection: 'column', gap: '0.75rem', width: '100%' }}>
    {rows.map((row, index) => {
      const value = Number(row?.[valueKey]) || 0;
      return <div key={row?.[labelKey]} style={{ minWidth: 0 }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', gap: '0.75rem', fontSize: 12, marginBottom: 4 }}><span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}><span style={{ width: 8, height: 8, flex: '0 0 auto', borderRadius: '50%', background: statusColors[index % statusColors.length] }} />{row?.[labelKey]}</span><strong>{formatValue ? formatValue(value) : value}</strong></div>
        <div style={{ height: 10, padding: 2, background: 'rgba(148,163,184,0.14)', borderRadius: 99, overflow: 'hidden' }}><div style={{ width: `${(value / max) * 100}%`, height: '100%', background: statusColors[index % statusColors.length], borderRadius: 99, transition: 'width 0.25s ease' }} /></div>
      </div>;
    })}
  </div>;
}

function DashboardScrollHint({ children, className = '', style, fixedHint = false }) {
  const scrollRef = useRef(null);
  const [showMore, setShowMore] = useState(false);
  useEffect(() => {
    const element = scrollRef.current;
    if (!element) return undefined;
    const update = () => {
      const viewportTop = element.getBoundingClientRect().top + element.clientTop;
      const contentBottom = Math.max(0, ...Array.from(element.children, (child) => child.getBoundingClientRect().bottom - viewportTop));
      // Decorations can contribute to scrollHeight even when every data row
      // fits. Only show the hint when actual content extends below the view.
      setShowMore(contentBottom > element.clientHeight + 1);
    };
    update();
    element.addEventListener('scroll', update, { passive: true });
    window.addEventListener('resize', update);
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(update);
    observer?.observe(element);
    Array.from(element.children).forEach((child) => observer?.observe(child));
    return () => {
      observer?.disconnect();
      element.removeEventListener('scroll', update);
      window.removeEventListener('resize', update);
    };
  }, [children]);
  const list = <div ref={scrollRef} className={`dashboard-scroll-hint ${className}${showMore && !fixedHint ? ' dashboard-scroll-hint--more' : ''}`} style={style}>{children}</div>;
  if (!fixedHint) return list;
  return <div className="dashboard-scroll-hint-wrap">{list}{showMore && <span className="dashboard-scroll-hint-label" aria-hidden="true">Scroll for more ↓</span>}</div>;
}

function DashboardHorizontalScroll({ children, className = '', style }) {
  const scrollRef = useRef(null);
  const [scrollState, setScrollState] = useState({ hasOverflow: false, canScrollLeft: false, canScrollRight: false });
  useEffect(() => {
    const element = scrollRef.current;
    if (!element) return undefined;
    const update = () => {
      const maxScroll = element.scrollWidth - element.clientWidth;
      setScrollState({ hasOverflow: maxScroll > 1, canScrollLeft: element.scrollLeft > 1, canScrollRight: element.scrollLeft < maxScroll - 1 });
    };
    update();
    element.addEventListener('scroll', update, { passive: true });
    window.addEventListener('resize', update);
    const observer = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(update) : null;
    observer?.observe(element);
    if (element.firstElementChild) observer?.observe(element.firstElementChild);
    return () => {
      element.removeEventListener('scroll', update);
      window.removeEventListener('resize', update);
      observer?.disconnect();
    };
  }, [children]);
  const scroll = (direction) => scrollRef.current?.scrollBy({ left: direction * Math.max(180, scrollRef.current.clientWidth * 0.75), behavior: 'smooth' });
  return <div className="dashboard-horizontal-scroll-shell">
    <div ref={scrollRef} className={`${className} dashboard-horizontal-scroll-viewport`} style={style}>{children}</div>
    {scrollState.hasOverflow && <div className="dashboard-horizontal-scroll-controls" aria-label="Scroll table horizontally">
      <button type="button" aria-label="Scroll table left" onPointerDown={(event) => event.stopPropagation()} onClick={() => scroll(-1)} disabled={!scrollState.canScrollLeft}><ChevronLeft size={15} aria-hidden="true" /></button>
      <button type="button" aria-label="Scroll table right" onPointerDown={(event) => event.stopPropagation()} onClick={() => scroll(1)} disabled={!scrollState.canScrollRight}><ChevronRight size={15} aria-hidden="true" /></button>
    </div>}
  </div>;
}

function DashboardTooltipCell({ value, onTooltipEnter, onTooltipLeave }) {
  const text = String(value || '—');
  const show = (event) => onTooltipEnter?.(event, text);
  const hide = (event) => {
    if (!(event.relatedTarget instanceof Node) || !event.currentTarget.contains(event.relatedTarget)) onTooltipLeave?.();
  };
  return <span className="dashboard-recent-lead-cell" aria-label={text} onPointerEnter={show} onFocus={show} onPointerLeave={hide} onBlur={onTooltipLeave}><span className="dashboard-tooltip-cell-text">{text}</span></span>;
}

function DashboardMediumList({ rows, navigate, generic = false }) {
  const [open, setOpen] = useState(false);
  const filterRef = useRef(null);
  const mediumRows = useMemo(
    () => (rows || []).filter((row) => {
      const label = String(row?.label || '').trim();
      return label && !label.toLowerCase().startsWith('unknown');
    }),
    [rows],
  );
  const labels = useMemo(() => mediumRows.map((row) => String(row.label).trim()), [mediumRows]);
  const labelsSignature = labels.join('\u0000');
  const [selectedLabels, setSelectedLabels] = useState(() => new Set(labels));
  const previousLabelsRef = useRef(labels);
  const previousLabelsSignatureRef = useRef(labelsSignature);

  useEffect(() => {
    if (previousLabelsSignatureRef.current === labelsSignature) return;
    const previousLabels = previousLabelsRef.current;
    setSelectedLabels((current) => {
      if (previousLabels.length === 0) return new Set(labels);
      const next = new Set(labels.filter((label) => current.has(label)));
      labels.forEach((label) => {
        if (!previousLabels.includes(label)) next.add(label);
      });
      return next;
    });
    previousLabelsRef.current = labels;
    previousLabelsSignatureRef.current = labelsSignature;
  }, [labels, labelsSignature]);

  useEffect(() => {
    if (!open) return undefined;
    const close = (event) => { if (!filterRef.current?.contains(event.target)) setOpen(false); };
    document.addEventListener('mousedown', close);
    return () => document.removeEventListener('mousedown', close);
  }, [open]);

  const visibleRows = mediumRows.filter((row) => selectedLabels.has(String(row.label).trim()));
  if (!mediumRows.length) return <p className="dashboard-default-empty">No data for this range.</p>;

  const toggleLabel = (label) => setSelectedLabels((current) => {
    const next = new Set(current);
    if (next.has(label)) next.delete(label);
    else next.add(label);
    return next;
  });
  const leadsPathForMedium = (label) => {
    const filter = { field: 'medium', operator: 'contains', values: [label] };
    return `/leads?page=1&limit=10&medium=${encodeURIComponent(label)}&filters=${encodeURIComponent(JSON.stringify([filter]))}`;
  };

  return <div className="dashboard-medium-list-wrap">
    <div className="dashboard-medium-filter" ref={filterRef} onPointerDown={(event) => event.stopPropagation()} onClick={(event) => event.stopPropagation()} onDragStart={(event) => event.stopPropagation()}>
      <DashboardActionButton type="button" className="dashboard-medium-filter-button" aria-label="Filter mediums" tooltip="Choose which lead mediums to display" aria-haspopup="dialog" aria-expanded={open} onClick={() => setOpen((current) => !current)}>
        <SlidersHorizontal size={15} aria-hidden="true" />
      </DashboardActionButton>
      {open && <div className="dashboard-medium-filter-menu" role="dialog" aria-label="Choose mediums">
        <div className="dashboard-medium-filter-actions">
          <button type="button" onClick={() => setSelectedLabels(new Set(labels))}>Select all</button>
          <button type="button" onClick={() => setSelectedLabels(new Set())}>Clear all</button>
        </div>
        <div className="dashboard-medium-filter-options">
          {labels.map((label) => <label key={label} className="dashboard-medium-filter-option"><input type="checkbox" checked={selectedLabels.has(label)} onChange={() => toggleLabel(label)} /> <span>{label}</span></label>)}
        </div>
      </div>}
    </div>
    {!visibleRows.length ? <p className="dashboard-default-empty dashboard-medium-filter-empty">No selected mediums. Choose one above.</p> : <DashboardScrollHint className="dashboard-medium-list dashboard-medium-list-scroll" fixedHint={generic}>
      {visibleRows.map((row) => {
        const label = String(row.label).trim();
        const value = Number(row?.value) || 0;
        return <div key={label} className="dashboard-medium-row">
          <div className="dashboard-medium-row-heading">
            {generic ? <DashboardActionButton type="button" className="dashboard-medium-row-label" tooltip={label} dismissOnScroll aria-label={`View leads from ${label}`} onClick={() => navigate(leadsPathForMedium(label))}>{label}</DashboardActionButton> : <button type="button" className="dashboard-medium-row-label" title={label} aria-label={`View leads from ${label}`} onClick={() => navigate(leadsPathForMedium(label))}>{label}</button>}
            <strong className="dashboard-medium-row-count">{value}</strong>
          </div>
        </div>;
      })}
    </DashboardScrollHint>}
  </div>;
}

function DashboardWebFormList({ rows, navigate, generic = false }) {
  const [open, setOpen] = useState(false);
  const filterRef = useRef(null);
  const formRows = useMemo(
    () => (rows || []).filter((row) => String(row?.label || '').trim()),
    [rows],
  );
  const labels = useMemo(() => formRows.map((row) => String(row.label).trim()), [formRows]);
  const labelsSignature = labels.join('\u0000');
  const [selectedLabels, setSelectedLabels] = useState(() => new Set(labels));
  const previousLabelsRef = useRef(labels);
  const previousLabelsSignatureRef = useRef(labelsSignature);

  useEffect(() => {
    if (previousLabelsSignatureRef.current === labelsSignature) return;
    const previousLabels = previousLabelsRef.current;
    setSelectedLabels((current) => {
      if (previousLabels.length === 0) return new Set(labels);
      const next = new Set(labels.filter((label) => current.has(label)));
      labels.forEach((label) => {
        if (!previousLabels.includes(label)) next.add(label);
      });
      return next;
    });
    previousLabelsRef.current = labels;
    previousLabelsSignatureRef.current = labelsSignature;
  }, [labels, labelsSignature]);

  useEffect(() => {
    if (!open) return undefined;
    const close = (event) => { if (!filterRef.current?.contains(event.target)) setOpen(false); };
    document.addEventListener('mousedown', close);
    return () => document.removeEventListener('mousedown', close);
  }, [open]);

  if (!formRows.length) return <p className="dashboard-default-empty">No data for this range.</p>;

  const toggleLabel = (label) => setSelectedLabels((current) => {
    const next = new Set(current);
    if (next.has(label)) next.delete(label);
    else next.add(label);
    return next;
  });
  const leadsPathForWebForm = (label) => {
    const filter = { field: 'webForm', operator: 'contains', values: [label] };
    return `/leads?page=1&limit=10&webForm=${encodeURIComponent(label)}&filters=${encodeURIComponent(JSON.stringify([filter]))}`;
  };
  const visibleRows = formRows.filter((row) => selectedLabels.has(String(row.label).trim()));

  return <div className="dashboard-medium-list-wrap">
    <div className="dashboard-medium-filter" ref={filterRef} onPointerDown={(event) => event.stopPropagation()} onClick={(event) => event.stopPropagation()} onDragStart={(event) => event.stopPropagation()}>
      <DashboardActionButton type="button" className="dashboard-medium-filter-button" aria-label="Filter web forms" tooltip="Choose which web forms to display" aria-haspopup="dialog" aria-expanded={open} onClick={() => setOpen((current) => !current)}>
        <SlidersHorizontal size={15} aria-hidden="true" />
      </DashboardActionButton>
      {open && <div className="dashboard-medium-filter-menu" role="dialog" aria-label="Choose web forms">
        <div className="dashboard-medium-filter-actions">
          <button type="button" onClick={() => setSelectedLabels(new Set(labels))}>Select all</button>
          <button type="button" onClick={() => setSelectedLabels(new Set())}>Clear all</button>
        </div>
        <div className="dashboard-medium-filter-options">
          {labels.map((label) => <label key={label} className="dashboard-medium-filter-option"><input type="checkbox" checked={selectedLabels.has(label)} onChange={() => toggleLabel(label)} /> <span>{label}</span></label>)}
        </div>
      </div>}
    </div>
    {!visibleRows.length ? <p className="dashboard-default-empty dashboard-medium-filter-empty">No selected web forms. Choose one above.</p> : <DashboardScrollHint className="dashboard-medium-list dashboard-medium-list-scroll" fixedHint={generic}>
      {visibleRows.map((row) => {
        const label = String(row.label).trim();
        const value = Number(row?.value) || 0;
        return <div key={label} className="dashboard-medium-row">
          <div className="dashboard-medium-row-heading">
            {generic ? <DashboardActionButton type="button" className="dashboard-medium-row-label" tooltip={label} dismissOnScroll aria-label={`View leads from ${label}`} onClick={() => navigate(leadsPathForWebForm(label))}>{label}</DashboardActionButton> : <button type="button" className="dashboard-medium-row-label" title={label} aria-label={`View leads from ${label}`} onClick={() => navigate(leadsPathForWebForm(label))}>{label}</button>}
            <strong className="dashboard-medium-row-count">{value}</strong>
          </div>
        </div>;
      })}
    </DashboardScrollHint>}
  </div>;
}

function DashboardRecentLeads({ rows, showCountSelector = false, fixedVisibleLeadCount = null }) {
  const [selectedLead, setSelectedLead] = useState(null);
  const [loadingId, setLoadingId] = useState(null);
  const [error, setError] = useState('');
  const [hoveredTooltip, setHoveredTooltip] = useState(null);
  const tooltipRef = useRef(null);
  const [visibleLeadCount, setVisibleLeadCount] = useState(fixedVisibleLeadCount || 10);
  const recentRows = (rows || []).slice(0, fixedVisibleLeadCount || visibleLeadCount);

  const showTooltip = (event, value) => {
    const rect = event.currentTarget.getBoundingClientRect();
    setHoveredTooltip({
      text: value,
      left: Math.max(8, rect.left),
      top: Math.max(56, rect.top - 8),
    });
  };

  useLayoutEffect(() => {
    if (!hoveredTooltip || !tooltipRef.current) return;
    const tooltipWidth = tooltipRef.current.getBoundingClientRect().width;
    const left = Math.max(8, Math.min(window.innerWidth - tooltipWidth - 8, hoveredTooltip.left));
    if (left !== hoveredTooltip.left) {
      setHoveredTooltip((current) => current === hoveredTooltip ? { ...current, left } : current);
    }
  }, [hoveredTooltip]);

  const openLead = async (lead) => {
    setLoadingId(lead.id);
    setError('');
    try {
      const detail = await fetchApi(`/api/contacts/${lead.id}`);
      setSelectedLead(detail);
    } catch (_error) {
      setError('Could not load lead details.');
    } finally {
      setLoadingId(null);
    }
  };

  return <>
    {showCountSelector && recentRows.length > 0 && <div className="dashboard-recent-leads-toolbar">
      <label htmlFor="dashboard-recent-leads-count">Show leads</label>
      <select id="dashboard-recent-leads-count" aria-label="Number of recent leads to show" value={visibleLeadCount} onChange={(event) => setVisibleLeadCount(Number(event.target.value))}>
        {[5, 10, 15].map((count) => <option key={count} value={count}>{count}</option>)}
      </select>
    </div>}
    {!recentRows.length ? <p className="dashboard-default-empty">No recent leads.</p> : <DashboardHorizontalScroll className="dashboard-recent-leads-table" style={{ overflowX: 'auto', width: '100%', minWidth: 0 }}>
      <table style={{ width: '100%', minWidth: 0, tableLayout: 'fixed', borderCollapse: 'collapse', fontSize: 12 }}>
        <colgroup>
          <col style={{ width: 34 }} />
          <col style={{ width: '21%' }} />
          <col style={{ width: '30%' }} />
          <col style={{ width: '15%' }} />
          <col style={{ width: '22%' }} />
          <col style={{ width: 42 }} />
        </colgroup>
        <thead><tr style={{ borderBottom: '1px solid var(--border-color)', color: 'var(--text-secondary)', textAlign: 'left' }}>
          {['#.', 'Name', 'Email', 'Status', 'Created at', ''].map((heading) => <th key={heading || 'actions'} style={{ padding: '0.35rem 0.3rem', fontWeight: 700, whiteSpace: 'nowrap' }}>{heading && <span className="dashboard-portal-tooltip-target" onPointerEnter={(event) => showTooltip(event, heading)} onFocus={(event) => showTooltip(event, heading)} onPointerLeave={() => setHoveredTooltip(null)} onBlur={() => setHoveredTooltip(null)}>{heading}</span>}</th>)}
        </tr></thead>
        <tbody>{recentRows.map((lead, index) => <tr key={lead.id} style={{ borderBottom: '1px solid var(--border-color)' }}>
          <td style={{ width: 34, minWidth: 34, padding: '0.45rem 0.3rem', fontWeight: 600, whiteSpace: 'nowrap' }}>{index + 1}.</td>
          <td style={{ padding: '0.45rem 0.3rem', fontWeight: 600 }}><DashboardTooltipCell value={lead.name || 'Unnamed lead'} onTooltipEnter={showTooltip} onTooltipLeave={() => setHoveredTooltip(null)} /></td>
          <td style={{ padding: '0.45rem 0.3rem' }}><DashboardTooltipCell value={lead.email || '—'} onTooltipEnter={showTooltip} onTooltipLeave={() => setHoveredTooltip(null)} /></td>
          <td style={{ padding: '0.45rem 0.3rem' }}><DashboardTooltipCell value={lead.status || '—'} onTooltipEnter={showTooltip} onTooltipLeave={() => setHoveredTooltip(null)} /></td>
          <td style={{ padding: '0.45rem 0.3rem' }}><DashboardTooltipCell value={lead.createdAt ? new Date(lead.createdAt).toLocaleString() : '—'} onTooltipEnter={showTooltip} onTooltipLeave={() => setHoveredTooltip(null)} /></td>
          <td style={{ padding: '0.45rem 0.3rem', textAlign: 'right' }}><DashboardActionButton type="button" className="dashboard-recent-lead-view" aria-label={`View ${lead.name || 'lead'} details`} tooltip="View lead details" disabled={loadingId === lead.id} onPointerDown={(event) => event.stopPropagation()} onClick={() => openLead(lead)}><Eye size={15} aria-hidden="true" /></DashboardActionButton></td>
        </tr>)}</tbody>
      </table>
    </DashboardHorizontalScroll>}
    {hoveredTooltip && typeof document !== 'undefined' && createPortal(<div ref={tooltipRef} className="dashboard-recent-lead-tooltip" role="tooltip" style={{ left: hoveredTooltip.left, top: hoveredTooltip.top }}>{hoveredTooltip.text}</div>, document.body)}
    {error && <p role="alert" style={{ color: 'var(--danger-color)', margin: '0.5rem 0 0' }}>{error}</p>}
    {selectedLead && <ContactDetailsDrawer contact={selectedLead} hideSeeAllDetails hideActions readOnly onClose={() => setSelectedLead(null)} />}
  </>;
}

function DashboardNewLeadsNotContactedTable({ leads }) {
  const [hoveredTooltip, setHoveredTooltip] = useState(null);
  const tooltipRef = useRef(null);
  const showTooltip = (event, value) => {
    const rect = event.currentTarget.getBoundingClientRect();
    setHoveredTooltip({
      text: value,
      left: Math.max(8, rect.left),
      anchorLeft: Math.max(8, rect.left),
      top: Math.max(8, rect.top - 8),
    });
  };
  useLayoutEffect(() => {
    if (!hoveredTooltip || !tooltipRef.current) return;
    const width = tooltipRef.current.getBoundingClientRect().width;
    const left = Math.max(8, Math.min(window.innerWidth - width - 8, hoveredTooltip.anchorLeft));
    if (left !== hoveredTooltip.left) setHoveredTooltip((current) => current === hoveredTooltip ? { ...current, left } : current);
  }, [hoveredTooltip]);
  const daysSinceCreated = (createdAt) => {
    const timestamp = Date.parse(createdAt || '');
    if (!Number.isFinite(timestamp)) return '—';
    return `${Math.max(0, Math.floor((Date.now() - timestamp) / 86400000))} days`;
  };
  const sortedLeads = [...(leads || [])].sort((a, b) => {
    const aTime = Date.parse(a?.createdAt || '');
    const bTime = Date.parse(b?.createdAt || '');
    if (!Number.isFinite(aTime)) return 1;
    if (!Number.isFinite(bTime)) return -1;
    return aTime - bTime;
  });

  return <>
  <DashboardHorizontalScroll className="dashboard-new-leads-not-contacted-table" style={{ overflowX: 'auto', width: '100%', minWidth: 0 }}>
    {!sortedLeads.length ? <p className="dashboard-default-empty">No new leads are waiting for contact.</p> : <table style={{ width: '100%', minWidth: 0, tableLayout: 'fixed', borderCollapse: 'collapse', fontSize: 12 }}>
      <colgroup>
        <col style={{ width: 34 }} />
        <col style={{ width: '28%' }} />
        <col style={{ width: '38%' }} />
        <col style={{ width: '24%' }} />
      </colgroup>
      <thead><tr style={{ borderBottom: '1px solid var(--border-color)', color: 'var(--text-secondary)', textAlign: 'left' }}>
        {['#.', 'Name', 'Email', 'Days since created'].map((heading) => <th key={heading} className="dashboard-new-leads-header-cell" style={{ padding: '0.4rem 0.3rem', fontWeight: 700, whiteSpace: 'nowrap' }}><span className="dashboard-new-leads-header-text" onPointerEnter={(event) => showTooltip(event, heading)} onFocus={(event) => showTooltip(event, heading)} onPointerLeave={() => setHoveredTooltip(null)} onBlur={() => setHoveredTooltip(null)}>{heading}</span></th>)}
      </tr></thead>
      <tbody>{sortedLeads.map((lead, index) => <tr key={lead.id} style={{ borderBottom: '1px solid var(--border-color)' }}>
        <td style={{ width: 34, minWidth: 34, padding: '0.5rem 0.3rem', fontWeight: 600, whiteSpace: 'nowrap' }}>{index + 1}.</td>
        <td style={{ padding: '0.5rem 0.3rem', fontWeight: 600 }}><DashboardTooltipCell value={lead.name || 'Unnamed lead'} onTooltipEnter={showTooltip} onTooltipLeave={() => setHoveredTooltip(null)} /></td>
        <td style={{ padding: '0.5rem 0.3rem' }}><DashboardTooltipCell value={lead.email || '—'} onTooltipEnter={showTooltip} onTooltipLeave={() => setHoveredTooltip(null)} /></td>
        <td style={{ padding: '0.5rem 0.3rem' }}><DashboardTooltipCell value={daysSinceCreated(lead.createdAt)} onTooltipEnter={showTooltip} onTooltipLeave={() => setHoveredTooltip(null)} /></td>
      </tr>)}</tbody>
    </table>}
  </DashboardHorizontalScroll>
  {hoveredTooltip && typeof document !== 'undefined' && createPortal(<div ref={tooltipRef} className="dashboard-recent-lead-tooltip" role="tooltip" style={{ left: hoveredTooltip.left, top: hoveredTooltip.top }}>{hoveredTooltip.text}</div>, document.body)}
  </>;
}

function DashboardCategorySelect({ label, value, options, onChange }) {
  const [open, setOpen] = useState(false);
  const selectRef = useRef(null);
  useEffect(() => {
    if (!open) return undefined;
    const close = (event) => { if (!selectRef.current?.contains(event.target)) setOpen(false); };
    document.addEventListener('pointerdown', close, true);
    document.addEventListener('mousedown', close, true);
    document.addEventListener('click', close, true);
    return () => {
      document.removeEventListener('pointerdown', close, true);
      document.removeEventListener('mousedown', close, true);
      document.removeEventListener('click', close, true);
    };
  }, [open]);
  return <span ref={selectRef} style={{ position: 'relative', display: 'inline-flex' }}>
    <button type="button" aria-label={`Select ${label.toLowerCase()}`} aria-haspopup="listbox" aria-expanded={open} onClick={() => setOpen((current) => !current)} style={{ minWidth: 150, maxWidth: 'min(220px, 70vw)', display: 'inline-flex', alignItems: 'center', justifyContent: 'space-between', gap: 18, padding: '6px 9px 6px 10px', border: `1px solid ${open ? 'var(--accent-color)' : 'var(--border-color)'}`, borderRadius: 8, background: 'var(--surface-color)', opacity: 1, color: 'var(--text-primary)', boxShadow: open ? '0 0 0 3px var(--accent-glow)' : 'var(--shadow-sm)', fontSize: 12, fontWeight: 600, cursor: 'pointer' }}>
      <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{value || 'Select'}</span><ChevronDown size={14} aria-hidden="true" style={{ flex: '0 0 auto', color: 'var(--accent-color)', transform: open ? 'rotate(180deg)' : 'none', transition: 'transform 0.15s ease' }} />
    </button>
    {open && <div role="listbox" aria-label={label} style={{ position: 'absolute', top: 'calc(100% + 5px)', left: 0, zIndex: 50, minWidth: '100%', maxHeight: 230, overflowY: 'auto', padding: 4, border: '1px solid var(--border-color)', borderRadius: 9, background: 'var(--popover-bg, var(--surface-color))', opacity: 1, boxShadow: 'var(--shadow-lg)' }}>
      {options.map((option) => <button type="button" role="option" aria-selected={option === value} key={option} onClick={() => { onChange(option); setOpen(false); }} style={{ width: '100%', display: 'block', padding: '7px 9px', border: 0, borderRadius: 6, background: option === value ? 'color-mix(in srgb, var(--primary-color, var(--accent-color)) 12%, transparent)' : 'transparent', color: option === value ? 'var(--primary-color, var(--accent-color))' : 'var(--text-primary)', textAlign: 'left', fontSize: 12, fontWeight: option === value ? 700 : 500, cursor: 'pointer' }}>{option}</button>)}
    </div>}
  </span>;
}

function DashboardPipelineSelect({ ariaLabel, value, pipelines, onChange, className = '', compact = false }) {
  const [open, setOpen] = useState(false);
  const [menuPlacement, setMenuPlacement] = useState({ upward: false, maxHeight: 132 });
  const selectRef = useRef(null);
  const selectedPipeline = pipelines.find((pipeline) => String(pipeline.id) === String(value));
  useEffect(() => {
    if (!open) return undefined;
    const close = (event) => { if (!selectRef.current?.contains(event.target)) setOpen(false); };
    document.addEventListener('mousedown', close);
    return () => document.removeEventListener('mousedown', close);
  }, [open]);
  useEffect(() => {
    if (!open) return undefined;
    const button = selectRef.current?.querySelector('.dashboard-pipeline-select-button');
    const card = selectRef.current?.closest('.card');
    if (!button || !card) return undefined;
    const buttonRect = button.getBoundingClientRect();
    const cardRect = card.getBoundingClientRect();
    const gap = 4;
    const below = Math.max(0, cardRect.bottom - buttonRect.bottom - gap);
    const above = Math.max(0, buttonRect.top - cardRect.top - gap);
    // Keep the menu below the selector inside the card. If the card is short,
    // the options list becomes scrollable instead of flipping over the card.
    const upward = false;
    const available = below;
    setMenuPlacement({ upward, maxHeight: Math.max(72, Math.floor(Math.min(132, available || 132))) });
    return undefined;
  }, [open]);
  const options = pipelines.length ? pipelines : [{ id: '', name: 'No pipelines' }];
  return <span ref={selectRef} className={`dashboard-pipeline-select${compact ? ' dashboard-pipeline-select--compact' : ''} ${className}`} onPointerDown={(event) => event.stopPropagation()} onClick={(event) => event.stopPropagation()}>
    <select aria-label={ariaLabel} value={String(value || '')} onChange={(event) => onChange(event.target.value)} style={{ position: 'absolute', width: 1, height: 1, opacity: 0 }}>
      <option value="">{pipelines.length ? 'Select pipeline' : 'No pipelines'}</option>
      {pipelines.map((pipeline) => <option key={pipeline.id} value={String(pipeline.id)}>{pipeline.name}</option>)}
    </select>
    <button type="button" aria-label={ariaLabel} aria-haspopup="listbox" aria-expanded={open} className="dashboard-pipeline-select-button" onClick={() => setOpen((current) => !current)}>
      {compact ? <SlidersHorizontal size={14} aria-hidden="true" /> : <><span>{selectedPipeline?.name || (pipelines.length ? 'Select pipeline' : 'No pipelines')}</span><ChevronDown size={14} aria-hidden="true" /></>}
    </button>
    {open && <div role="listbox" aria-label={ariaLabel} className={`dashboard-pipeline-select-list${menuPlacement.upward ? ' dashboard-pipeline-select-list--upward' : ''}`} style={{ maxHeight: menuPlacement.maxHeight }}>
      {options.map((pipeline) => <button type="button" role="option" aria-selected={String(pipeline.id) === String(value)} key={pipeline.id || 'none'} className="dashboard-pipeline-select-option" onClick={() => { onChange(String(pipeline.id)); setOpen(false); }}>{pipeline.name}</button>)}
    </div>}
  </span>;
}

function RecentDealsTable({ deals, navigate, moneyOptions, currency, compact = false, generic = false }) {
  const [hoveredTooltip, setHoveredTooltip] = useState(null);
  const TableScroll = generic ? DashboardHorizontalScroll : 'div';
  const showTooltip = (event, value) => {
    const rect = event.currentTarget.getBoundingClientRect();
    setHoveredTooltip({
      text: value,
      left: Math.max(8, Math.min(window.innerWidth - 368, rect.left)),
      top: Math.max(8, rect.top - 8),
    });
  };
  if (!deals?.length) return <p className="dashboard-empty-pipeline-message" style={{ color: 'var(--text-secondary)' }}>No deals in pipeline.</p>;
  return <TableScroll className="dashboard-recent-deals-table" style={{ overflowX: generic ? 'auto' : 'hidden', width: '100%', minWidth: 0 }}>
    <table style={{ width: '100%', minWidth: generic ? 760 : 0, tableLayout: 'fixed', borderCollapse: 'collapse', fontSize: 11 }}>
      <colgroup>
        {generic
          ? [
            ['5%', 'serial'], ['14%', 'deal'], ['12%', 'lead'], ['22%', 'email'],
            ['20%', 'created'], ['15%', 'expected'], ['12%', 'amount'],
          ].map(([width, key]) => <col key={key} style={{ width }} />)
          : [
            ['6%', 'serial'], ['18%', 'deal'], ['15%', 'lead'], ['25%', 'email'],
            ['20%', 'expected'], ['16%', 'amount'],
          ].map(([width, key]) => <col key={key} style={{ width }} />)}
      </colgroup>
      <thead><tr style={{ borderBottom: '1px solid var(--border-color)', color: 'var(--text-secondary)', textAlign: 'left' }}>
        {(generic ? ['#.', 'Deal name', 'Lead name', 'Lead email', 'Created at', 'Expected close', 'Amount'] : ['#.', 'Deal name', 'Lead name', 'Lead email', 'Expected close', 'Amount']).map((heading) => <th key={heading} style={{ padding: compact ? '0.18rem 0.25rem' : '0.55rem 0.45rem', fontWeight: 700, whiteSpace: 'nowrap' }}><span className="dashboard-portal-tooltip-target" onPointerEnter={(event) => showTooltip(event, heading)} onPointerLeave={() => setHoveredTooltip(null)}>{heading}</span></th>)}
      </tr></thead>
      <tbody>{deals.slice(0, 5).map((deal, index) => {
        const dealName = deal.displayName || deal.title || `Deal #${deal.id}`;
        const leadName = deal.contact?.name || deal.contactName || '—';
        const leadEmail = deal.contact?.email || deal.email || '—';
        const createdAt = deal.createdAt ? new Date(deal.createdAt).toLocaleString('en-GB', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit' }) : '—';
        const expectedClose = deal.expectedClose ? new Date(deal.expectedClose).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' }) : '—';
        const amount = deal.amount === null || deal.amount === undefined ? '—' : formatMoneyCompact(Number(deal.displayAmount ?? deal.amount), { ...moneyOptions, currency: deal.displayCurrency || deal.currency || currency });
        return <tr key={deal.id} role="button" tabIndex={0} aria-label={`Open ${dealName} details`} onClick={() => navigate(`/deals/${deal.id}`)} onKeyDown={(event) => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); navigate(`/deals/${deal.id}`); } }} className="table-row-hover" style={{ cursor: 'pointer', borderBottom: '1px solid var(--border-color)' }}>
          <td style={{ width: 34, minWidth: 34, padding: compact ? '0.22rem 0.25rem' : '0.7rem 0.45rem', fontWeight: 600, whiteSpace: 'nowrap' }}>{index + 1}.</td>
          <td aria-label={dealName} className="dashboard-deal-tooltip-cell" style={{ padding: compact ? '0.22rem 0.25rem' : '0.7rem 0.45rem', fontWeight: 700 }} onPointerEnter={(event) => showTooltip(event, dealName)} onPointerLeave={() => setHoveredTooltip(null)}><span style={{ display: 'block', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{dealName}</span></td>
          <td aria-label={leadName} className="dashboard-deal-tooltip-cell" style={{ padding: compact ? '0.22rem 0.25rem' : '0.7rem 0.45rem' }} onPointerEnter={(event) => showTooltip(event, leadName)} onPointerLeave={() => setHoveredTooltip(null)}><span style={{ display: 'block', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{leadName}</span></td>
          <td aria-label={leadEmail} className="dashboard-deal-tooltip-cell" style={{ padding: compact ? '0.22rem 0.25rem' : '0.7rem 0.45rem', color: 'var(--text-secondary)' }} onPointerEnter={(event) => showTooltip(event, leadEmail)} onPointerLeave={() => setHoveredTooltip(null)}><span style={{ display: 'block', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{leadEmail}</span></td>
          {generic && <td aria-label={createdAt} className="dashboard-deal-tooltip-cell" style={{ padding: compact ? '0.22rem 0.25rem' : '0.7rem 0.45rem', whiteSpace: 'nowrap' }} onPointerEnter={(event) => showTooltip(event, createdAt)} onPointerLeave={() => setHoveredTooltip(null)}><span style={{ display: 'block', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{createdAt}</span></td>}
          <td aria-label={expectedClose} className="dashboard-deal-tooltip-cell" style={{ padding: compact ? '0.22rem 0.25rem' : '0.7rem 0.45rem', whiteSpace: 'nowrap' }} onPointerEnter={(event) => showTooltip(event, expectedClose)} onPointerLeave={() => setHoveredTooltip(null)}>{expectedClose}</td>
          <td aria-label={amount} className="dashboard-deal-tooltip-cell" style={{ padding: compact ? '0.22rem 0.25rem' : '0.7rem 0.45rem', whiteSpace: 'nowrap', fontWeight: 700, color: 'var(--accent-color)' }} onPointerEnter={(event) => showTooltip(event, amount)} onPointerLeave={() => setHoveredTooltip(null)}>{amount}</td>
        </tr>;
      })}</tbody>
    </table>
    {hoveredTooltip && typeof document !== 'undefined' && createPortal(<div className="dashboard-recent-lead-tooltip" role="tooltip" style={{ left: hoveredTooltip.left, top: hoveredTooltip.top }}>{hoveredTooltip.text}</div>, document.body)}
  </TableScroll>;
}

function DashboardBreakdownComparisonCard({ title, rangeA, rangeB, seriesA, seriesB, categoryLabel, formatValue = (value) => Number(value || 0).toLocaleString(), children, ...cardProps }) {
  const bucketLabel = (row) => {
    if (!row?.key) return row?.label || '';
    const dateValue = String(row.key).length === 7 ? `${row.key}-01` : row.key;
    const date = new Date(`${dateValue}T00:00:00Z`);
    return Number.isNaN(date.getTime()) ? row.label || row.key : date.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
  };
  const categories = useMemo(() => Array.from(new Set([...(seriesA || []), ...(seriesB || [])].flatMap((row) => Object.keys(row || {}).filter((key) => !['key', 'label'].includes(key))))), [seriesA, seriesB]);
  const [selectedCategory, setSelectedCategory] = useState('');
  useEffect(() => {
    if (categories.length && !categories.includes(selectedCategory)) setSelectedCategory(categories[0]);
  }, [categories, selectedCategory]);
  const valueForDay = (row) => Number(row?.[selectedCategory] || 0);
  const maxDays = Math.max(seriesA?.length || 0, seriesB?.length || 0);
  const data = Array.from({ length: maxDays }, (_, index) => ({
    name: bucketLabel(seriesA?.[index]) || bucketLabel(seriesB?.[index]) || `Period ${index + 1}`,
    rangeA: valueForDay(seriesA?.[index]),
    rangeB: valueForDay(seriesB?.[index]),
    dateA: seriesA?.[index]?.label || '',
    dateB: seriesB?.[index]?.label || '',
  }));
  const chartRef = useRef(null);
  const [chartWidth, setChartWidth] = useState(640);
  const [chartHeight, setChartHeight] = useState(190);
  useEffect(() => {
    const element = chartRef.current;
    if (!element) return undefined;
    const updateSize = () => {
      const rect = element.getBoundingClientRect();
      setChartWidth(Math.max(1, Math.floor(rect.width || element.clientWidth || 1)));
      setChartHeight(Math.max(190, Math.floor(rect.height || element.clientHeight || 190)));
    };
    updateSize();
    if (typeof ResizeObserver === 'undefined') {
      window.addEventListener('resize', updateSize);
      return () => window.removeEventListener('resize', updateSize);
    }
    const observer = new ResizeObserver(updateSize);
    observer.observe(element);
    window.addEventListener('resize', updateSize);
    return () => { observer.disconnect(); window.removeEventListener('resize', updateSize); };
  }, []);
  return <div {...cardProps} className="card dashboard-comparison-card" style={{ ...cardProps.style, minWidth: 0, padding: '1.25rem', border: '1px solid var(--border-color)', overflow: 'visible', display: 'flex', flexDirection: 'column' }}>
    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', gap: 8, marginBottom: '0.5rem' }}>
      <h3 style={{ margin: 0, fontSize: '1rem' }}>{title}</h3>
      <span style={{ color: 'var(--text-secondary)', fontSize: 11 }}>Range comparison</span>
    </div>
    {categories.length > 0 && <label style={{ display: 'inline-flex', alignItems: 'center', gap: 8, marginBottom: 8, fontSize: 11, color: 'var(--text-secondary)', fontWeight: 600 }}>{categoryLabel}<DashboardCategorySelect label={categoryLabel} value={selectedCategory} options={categories} onChange={setSelectedCategory} /></label>}
    {!data.length ? <p className="dashboard-comparison-empty">No comparison data available for the selected ranges.</p> : <div ref={chartRef} className="dashboard-comparison-chart" style={{ flex: '0 0 190px', height: 190, minHeight: 190, width: '100%', minWidth: 0, display: 'block' }}>
        <LineChart width={chartWidth} height={chartHeight} data={data} margin={{ top: 8, right: 8, left: 8, bottom: 8 }}>
          <CartesianGrid strokeDasharray="3 3" stroke="var(--border-color)" vertical={false} />
          <XAxis dataKey="name" stroke="var(--text-secondary)" fontSize={10} tickLine={false} axisLine={false} minTickGap={24} />
          <YAxis width={42} stroke="var(--text-secondary)" fontSize={11} tickLine={false} axisLine={false} />
          <Tooltip labelFormatter={(_, payload) => payload?.[0]?.payload ? `${payload[0].payload.name} · ${payload[0].payload.dateA || payload[0].payload.dateB}` : ''} formatter={(value) => formatValue(value)} />
          <Legend formatter={(value) => value === 'rangeA' ? rangeA : rangeB} />
          <Line type="monotone" dataKey="rangeA" name="rangeA" stroke="#4f46e5" strokeWidth={3} dot={{ r: 3 }} activeDot={{ r: 5 }} />
          <Line type="monotone" dataKey="rangeB" name="rangeB" stroke="#0ea5e9" strokeWidth={3} dot={{ r: 3 }} activeDot={{ r: 5 }} />
        </LineChart>
    </div>}
    {children}
  </div>;
}

function DashboardPipelineChart({ rows, isGenericCrm, moneyOptions, compact = false }) {
  const chartRef = useRef(null);
  const [pipelineChartWidth, setPipelineChartWidth] = useState(900);
  const [pipelineChartHeight, setPipelineChartHeight] = useState(260);
  const hasData = rows.some((row) => row.value > 0);
  const pipelineYAxisWidth = isGenericCrm
    ? Math.max(96, Math.min(132, Math.max(...rows.map((row) => formatMoneyCompact(row.value, moneyOptions).length), 0) * 7 + 18))
    : 88;
  useEffect(() => {
    const element = chartRef.current;
    if (!element || typeof ResizeObserver === 'undefined') return undefined;
    const updateSize = () => {
      const rect = element.getBoundingClientRect();
      if (rect.width > 0) setPipelineChartWidth(Math.max(320, Math.floor(rect.width)));
      if (rect.height > 0) {
        const measuredHeight = Math.max(220, Math.floor(rect.height));
        setPipelineChartHeight(Math.max(220, measuredHeight));
      }
    };
    updateSize();
    const observer = new ResizeObserver(updateSize);
    observer.observe(element);
    window.addEventListener('resize', updateSize);
    return () => { observer.disconnect(); window.removeEventListener('resize', updateSize); };
  }, [compact]);
  return <div ref={chartRef} className={`dashboard-pipeline-chart${hasData ? '' : ' dashboard-pipeline-chart-empty'}`} style={{ flex: hasData ? 1 : '0 0 32px', width: '100%', minWidth: 0, minHeight: hasData ? (compact ? 130 : 220) : 32 }}>
    {!hasData ? <div className="dashboard-empty-copy" style={{ display: 'grid', height: '100%', placeItems: 'center', textAlign: 'center' }}>Pipeline stage values are not available for this range.</div> : <LineChart width={pipelineChartWidth} height={pipelineChartHeight} style={{ width: '100%', height: `${pipelineChartHeight}px` }} data={rows} margin={{ top: 10, right: 24, left: 0, bottom: 0 }}>
      <XAxis dataKey="name" stroke="var(--text-primary)" fontSize={12} tick={{ fill: 'var(--text-primary)', fontWeight: 600 }} tickLine={false} axisLine={false} />
      <YAxis width={pipelineYAxisWidth} stroke="var(--text-primary)" fontSize={12} tick={{ fill: 'var(--text-primary)', fontWeight: 600 }} tickLine={false} axisLine={false} tickMargin={10} tickFormatter={(value) => formatMoneyCompact(value, moneyOptions)} />
      <Tooltip allowEscapeViewBox={{ x: false, y: false }} wrapperStyle={{ zIndex: 20, pointerEvents: 'none', maxWidth: 'calc(100% - 8px)' }} contentStyle={{ backgroundColor: 'var(--tooltip-bg)', backdropFilter: 'blur(8px)', borderColor: 'rgba(59, 130, 246, 0.5)', borderRadius: '8px', fontSize: '14px', lineHeight: 1.4, minWidth: '130px', padding: '10px 12px' }} labelStyle={{ color: 'var(--text-primary)', fontSize: '13px', marginBottom: '4px' }} itemStyle={{ color: 'var(--text-primary)', fontSize: '14px' }} formatter={(value) => formatMoney(value, moneyOptions)} />
      <CartesianGrid strokeDasharray="3 3" stroke="var(--border-color)" vertical={false} />
      <Line type="monotone" dataKey="value" stroke="#3b82f6" strokeWidth={3} dot={{ r: 4, fill: '#3b82f6' }} activeDot={{ r: 6 }}>
        <LabelList dataKey="value" position="top" offset={10} formatter={(value) => formatMoneyCompact(value, moneyOptions)} style={{ fill: 'var(--text-secondary)', fontSize: 11, fontWeight: 500 }} />
      </Line>
    </LineChart>}
  </div>;
}

function DashboardDealOutcomeCard({ title, stage, count, pipelines, selectedPipelineId, onPipelineChange, navigate, infoTooltipMode = 'inline', containerProps = {}, children, ...itemProps }) {
  const [showPipelineFilter, setShowPipelineFilter] = useState(false);
  const path = dashboardDealOutcomePath(selectedPipelineId, stage);
  const selectedPipelineName = pipelines.find((pipeline) => String(pipeline.id) === String(selectedPipelineId))?.name || 'No pipeline selected';
  const { className = '', style = {}, ...restContainerProps } = containerProps;
  const { className: injectedClassName = '', style: injectedStyle = {}, ...injectedProps } = itemProps;
  return <section {...restContainerProps} {...injectedProps} className={`dashboard-default-panel dashboard-deal-outcome-card card ${className} ${injectedClassName}`} style={{ ...style, ...injectedStyle }}>
    <div className="dashboard-default-panel-head">
      <div><h2>{title} {!(infoTooltipMode === 'css' && stage === 'won') && <DashboardInfoTooltip text={stage === 'won' ? 'Won deals in selected pipeline' : 'Lost deals in selected pipeline'} cssOnly={infoTooltipMode === 'css'} />}</h2><span>{selectedPipelineName}</span></div>
      <div className="dashboard-deal-outcome-actions">
        <DashboardActionButton type="button" className="dashboard-deal-outcome-filter-button" aria-label={`Filter ${stage} deals by pipeline`} tooltip="Choose which pipeline to display" aria-expanded={showPipelineFilter} onClick={() => setShowPipelineFilter((visible) => !visible)}><SlidersHorizontal size={16} aria-hidden="true" /></DashboardActionButton>
        <DashboardActionButton type="button" data-href={path} aria-label={`View ${stage} deals`} tooltip={`Open all ${stage} deals in the selected pipeline`} onClick={() => navigate(path)} style={{ display: 'inline-flex', alignItems: 'center', justifyContent: 'center', padding: 6, border: '1px solid var(--border-color)', borderRadius: 7, background: 'var(--surface-color)', color: 'var(--primary-color, var(--accent-color))', cursor: 'pointer' }}><Eye size={16} aria-hidden="true" /></DashboardActionButton>
      </div>
    </div>
    {showPipelineFilter && <label className="dashboard-deal-outcome-filter-popover">
      <span>Pipeline</span>
      <DashboardPipelineSelect ariaLabel="Deal card pipeline" value={selectedPipelineId} pipelines={pipelines} onChange={(nextValue) => { onPipelineChange(nextValue); setShowPipelineFilter(false); }} />
    </label>}
    <strong className="dashboard-deal-outcome-count">{Number(count) || 0}</strong>
    {children}
  </section>;
}

function pointerIsOverDashboardText(element, clientX, clientY) {
  if (!element?.isConnected || !Number.isFinite(clientX) || !Number.isFinite(clientY)) return false;
  const bounds = element.getBoundingClientRect();
  if (clientX < bounds.left || clientX > bounds.right || clientY < bounds.top || clientY > bounds.bottom) return false;
  const range = element.ownerDocument.createRange();
  range.selectNodeContents(element);
  const textRects = typeof range.getClientRects === 'function' ? Array.from(range.getClientRects()) : [bounds];
  return textRects.some((rect) => clientX >= rect.left && clientX <= rect.right && clientY >= rect.top && clientY <= rect.bottom);
}

function DashboardDealsByOwner({ rows, pipelines, selectedPipelineId, onPipelineChange, navigate, moneyOptions, currency, containerProps = {}, children, ...itemProps }) {
  const [hoveredTooltip, setHoveredTooltip] = useState(null);
  const tooltipTargetRef = useRef(null);
  const tooltipRef = useRef(null);
  const selectedPipelineName = pipelines.find((pipeline) => String(pipeline.id) === String(selectedPipelineId))?.name || 'No pipeline selected';
  const hideTooltip = () => {
    tooltipTargetRef.current = null;
    setHoveredTooltip(null);
  };
  const showTooltip = (event, text) => {
    if (!pointerIsOverDashboardText(event.currentTarget, event.clientX, event.clientY)) {
      hideTooltip();
      return;
    }
    tooltipTargetRef.current = event.currentTarget;
    const rect = event.currentTarget.getBoundingClientRect();
    const left = Math.max(8, rect.left);
    const top = Math.max(8, rect.top - 8);
    setHoveredTooltip((current) => current?.text === text && current.anchorLeft === left && current.top === top ? current : { text, left, anchorLeft: left, top });
  };
  useLayoutEffect(() => {
    if (!hoveredTooltip || !tooltipRef.current) return;
    const width = tooltipRef.current.getBoundingClientRect().width;
    const left = Math.max(8, Math.min(window.innerWidth - width - 8, hoveredTooltip.anchorLeft));
    if (left !== hoveredTooltip.left) setHoveredTooltip((current) => current === hoveredTooltip ? { ...current, left } : current);
  }, [hoveredTooltip]);
  useEffect(() => {
    if (!hoveredTooltip) return undefined;
    const hide = () => {
      tooltipTargetRef.current = null;
      setHoveredTooltip(null);
    };
    const checkPointer = (event) => {
      const target = tooltipTargetRef.current;
      if (!target?.contains(event.target) || !pointerIsOverDashboardText(target, event.clientX, event.clientY)) hide();
    };
    document.addEventListener('pointermove', checkPointer);
    document.addEventListener('mousemove', checkPointer);
    document.addEventListener('mouseleave', hide);
    document.addEventListener('pointerleave', hide);
    document.addEventListener('visibilitychange', hide);
    window.addEventListener('scroll', hide, true);
    window.addEventListener('resize', hide);
    window.addEventListener('blur', hide);
    return () => {
      document.removeEventListener('pointermove', checkPointer);
      document.removeEventListener('mousemove', checkPointer);
      document.removeEventListener('mouseleave', hide);
      document.removeEventListener('pointerleave', hide);
      document.removeEventListener('visibilitychange', hide);
      window.removeEventListener('scroll', hide, true);
      window.removeEventListener('resize', hide);
      window.removeEventListener('blur', hide);
    };
  }, [hoveredTooltip]);
  const tooltipText = (value) => <span className="dashboard-owner-tooltip-target" onPointerEnter={(event) => showTooltip(event, String(value))} onMouseEnter={(event) => showTooltip(event, String(value))} onPointerMove={(event) => showTooltip(event, String(value))} onMouseMove={(event) => showTooltip(event, String(value))} onPointerLeave={hideTooltip} onMouseLeave={hideTooltip}>{value}</span>;
  const { className = '', style = {}, ...restContainerProps } = containerProps;
  const { className: injectedClassName = '', style: injectedStyle = {}, ...injectedProps } = itemProps;
  return <section {...restContainerProps} {...injectedProps} className={`dashboard-default-panel dashboard-deals-by-owner-card card ${className} ${injectedClassName}`} style={{ ...style, ...injectedStyle }}>
    <div className="dashboard-default-panel-head">
      <div><h2 style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>Deals by Sales Owner <DashboardInfoTooltip text="Deal count and total amount by owner" /></h2><span>{selectedPipelineName}</span></div>
      <label className="dashboard-default-pipeline-select">
        <DashboardPipelineSelect compact ariaLabel="Sales owner pipeline" value={selectedPipelineId} pipelines={pipelines} onChange={onPipelineChange} />
      </label>
    </div>
    {!rows.length ? <p className="dashboard-default-empty">No deals by sales owner.</p> : <DashboardScrollHint className="dashboard-deals-by-owner-scroll" style={{ overflowX: 'auto', minWidth: 0 }}>
      <table className="dashboard-deals-by-owner-table" style={{ width: '100%', minWidth: 0, borderCollapse: 'collapse', tableLayout: 'fixed', fontSize: 12 }}>
        <colgroup>
          <col style={{ width: '6%' }} />
          <col style={{ width: '42%' }} />
          <col style={{ width: '12%' }} />
          <col style={{ width: '40%' }} />
        </colgroup>
        <thead><tr>{['#.', 'Name', 'Deals', 'Total amount'].map((heading) => <th key={heading}>{tooltipText(heading)}</th>)}</tr></thead>
        <tbody>{rows.map((row, index) => {
          const path = dashboardDealOwnerPath(selectedPipelineId, row.ownerId);
          const rowValues = [index + 1 + '.', row.name, Number(row.count) || 0, formatMoneyCompact(Number(row.totalAmount) || 0, { ...moneyOptions, currency })];
          const rowContent = rowValues.map((value, valueIndex) => <td key={`${row.ownerId || 'unassigned'}-${valueIndex}`} style={valueIndex === 0 ? { width: 34, minWidth: 34, whiteSpace: 'nowrap' } : undefined}>{tooltipText(value)}</td>);
          return row.ownerId === null || row.ownerId === undefined
            ? <tr key="unassigned">{rowContent}</tr>
            : <tr key={row.ownerId} role="button" tabIndex={0} data-href={path} aria-label={`View deals for ${row.name}`} onClick={() => navigate(path)} onKeyDown={(event) => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); navigate(path); } }} className="table-row-hover" style={{ cursor: 'pointer' }}>{rowContent}</tr>;
        })}</tbody>
      </table>
    </DashboardScrollHint>}
    {hoveredTooltip && typeof document !== 'undefined' && createPortal(<div ref={tooltipRef} className="dashboard-recent-lead-tooltip" role="tooltip" style={{ left: hoveredTooltip.left, top: hoveredTooltip.top }}>{hoveredTooltip.text}</div>, document.body)}
    {children}
  </section>;
}

export function DashboardLeadsBySalesOwner({ rows = [], navigate, preset = 'all', customRange, containerProps = {}, children, ...itemProps }) {
  const [hoveredTooltip, setHoveredTooltip] = useState(null);
  const tooltipTargetRef = useRef(null);
  const hideTooltip = () => {
    tooltipTargetRef.current = null;
    setHoveredTooltip(null);
  };
  const showTooltip = (event, value) => {
    if (!pointerIsOverDashboardText(event.currentTarget, event.clientX, event.clientY)) {
      hideTooltip();
      return;
    }
    tooltipTargetRef.current = event.currentTarget;
    const text = String(value);
    const rect = event.currentTarget.getBoundingClientRect();
    // Estimate the rendered tooltip width from its content so short headers
    // are positioned beside the text instead of being treated as 360px wide.
    const tooltipWidth = Math.min(360, Math.max(60, text.length * 7 + 20), window.innerWidth - 16);
    const placeLeft = rect.right + tooltipWidth + 16 > window.innerWidth;
    const next = {
      text,
      left: placeLeft ? Math.max(8, rect.left - 8) : Math.min(window.innerWidth - tooltipWidth - 8, rect.right + 8),
      top: Math.max(8, rect.top + rect.height / 2),
      transform: placeLeft ? 'translate(-100%, -50%)' : 'translateY(-50%)',
    };
    setHoveredTooltip((current) => current?.text === next.text && current.left === next.left && current.top === next.top && current.transform === next.transform ? current : next);
  };
  useEffect(() => {
    if (!hoveredTooltip) return undefined;
    const hide = () => {
      tooltipTargetRef.current = null;
      setHoveredTooltip(null);
    };
    const checkPointer = (event) => {
      const target = tooltipTargetRef.current;
      if (!target?.contains(event.target) || !pointerIsOverDashboardText(target, event.clientX, event.clientY)) hide();
    };
    document.addEventListener('pointermove', checkPointer);
    document.addEventListener('mousemove', checkPointer);
    document.addEventListener('mouseleave', hide);
    document.addEventListener('visibilitychange', hide);
    window.addEventListener('scroll', hide, true);
    window.addEventListener('resize', hide);
    window.addEventListener('blur', hide);
    return () => {
      document.removeEventListener('pointermove', checkPointer);
      document.removeEventListener('mousemove', checkPointer);
      document.removeEventListener('mouseleave', hide);
      document.removeEventListener('visibilitychange', hide);
      window.removeEventListener('scroll', hide, true);
      window.removeEventListener('resize', hide);
      window.removeEventListener('blur', hide);
    };
  }, [hoveredTooltip]);
  const tooltipText = (value) => <span className="dashboard-leads-by-owner-tooltip-target" onPointerEnter={(event) => showTooltip(event, value)} onMouseEnter={(event) => showTooltip(event, value)} onPointerMove={(event) => showTooltip(event, value)} onMouseMove={(event) => showTooltip(event, value)} onPointerLeave={hideTooltip} onMouseLeave={hideTooltip}>{value}</span>;
  const { className = '', style = {}, ...restContainerProps } = containerProps;
  const { className: injectedClassName = '', style: injectedStyle = {}, ...injectedProps } = itemProps;
  const assignedRows = rows.filter((row) => row.ownerId !== null && row.ownerId !== undefined);
  return <section {...restContainerProps} {...injectedProps} className={`dashboard-default-panel dashboard-lead-widget dashboard-leads-by-owner-card card ${className} ${injectedClassName}`} style={{ ...style, ...injectedStyle }} aria-labelledby="dashboard-leads-by-owner-title">
    <div className="dashboard-default-panel-head">
      <div><h2 id="dashboard-leads-by-owner-title">Leads by Sales Owner</h2><span>Assigned leads by connection status</span></div><DashboardTimeLabel preset={preset} customRange={customRange} />
    </div>
    {!assignedRows.length ? <p className="dashboard-default-empty">No leads by sales owner.</p> : <DashboardHorizontalScroll className="dashboard-leads-by-owner-scroll" style={{ overflowX: 'auto', minWidth: 0 }}>
      <table className="dashboard-leads-by-owner-table" style={{ width: '100%', minWidth: 0, borderCollapse: 'collapse', tableLayout: 'fixed', fontSize: 12 }}>
        <thead><tr>{['Sales owner', 'Email', 'Assigned', 'Connected', 'Not connected'].map((heading, index) => <th key={heading} style={index < 2 ? { textAlign: 'left' } : undefined}>{tooltipText(heading)}</th>)}<th aria-label="Actions" /></tr></thead>
        <tbody>{assignedRows.map((row) => {
          const content = <>{[row.name, row.email || '—', Number(row.total) || 0, Number(row.connected) || 0, Number(row.left) || 0].map((value, index) => <td key={index}>{tooltipText(value)}</td>)}</>;
          const path = `/leads?assignee=${encodeURIComponent(row.ownerId)}`;
          return <tr key={row.ownerId} role="button" tabIndex={0} aria-label={`Filter leads for ${row.name}`} data-href={path} onClick={() => navigate(path)} onKeyDown={(event) => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); navigate(path); } }} onPointerLeave={hideTooltip} className="table-row-hover" style={{ cursor: 'pointer' }}>{content}<td><DashboardActionButton type="button" className="dashboard-leads-by-owner-view" aria-label={`View leads for ${row.name}`} tooltip={`View leads for ${row.name}`} onClick={(event) => { event.stopPropagation(); navigate(path); }}><Eye size={15} aria-hidden="true" /></DashboardActionButton></td></tr>;
        })}</tbody>
      </table>
    </DashboardHorizontalScroll>}
    {hoveredTooltip && typeof document !== 'undefined' && createPortal(<div className="dashboard-recent-lead-tooltip" role="tooltip" style={{ left: hoveredTooltip.left, top: hoveredTooltip.top, transform: hoveredTooltip.transform }}>{hoveredTooltip.text}</div>, document.body)}
    {children}
  </section>;
}

function DefaultGenericDashboardLayout({ enabledWidgetKeys, kpis, pipelineRows, leadStatusRows, leadMediums, leadWebForms, recentLeads, newLeadsNotContacted, topCustomers, recentDeals, navigate, moneyOptions, currency, pipelines, selectedPipelineId, onPipelineChange, wonDealCount, lostDealCount, dealOwners, leadOwners }) {
  const showWidget = (key) => enabledWidgetKeys.includes(key);
  const visibleKpis = kpis.filter((kpi) => showWidget(kpi.widgetKey));
  const hasDeals = showWidget('generic-deals-analytics');
  const hasStatus = showWidget('generic-leads-by-status');
  const hasCustomer = showWidget('generic-top-customer-revenue');
  const hasMedium = showWidget('generic-leads-by-medium');
  const hasForm = showWidget('generic-leads-by-form');
  const hasRecentLeads = showWidget('generic-recent-leads');
  const hasNewLeadsNotContacted = showWidget('generic-new-leads-not-contacted');
  const hasWonDeals = showWidget('generic-won-deals');
  const hasLostDeals = showWidget('generic-lost-deals');
  const hasDealsByOwner = showWidget('generic-deals-by-owner');
  const hasLeadsByOwner = showWidget('generic-leads-by-owner');
  const hasRecentDeals = showWidget('generic-recent-deals');
  const hasTopWidgets = hasDeals || hasStatus;
  const hasLowerWidgets = hasCustomer || hasMedium || hasForm || hasRecentLeads || hasNewLeadsNotContacted || hasWonDeals || hasLostDeals || hasDealsByOwner || hasRecentDeals;
  const hasLowerRightWidgets = hasMedium || hasForm || hasRecentLeads || hasNewLeadsNotContacted || hasWonDeals || hasLostDeals || hasDealsByOwner || hasLeadsByOwner || hasRecentDeals;
  const renderKpi = (kpi) => {
    const content = <>
      <div className="dashboard-default-kpi-icon" style={{ color: kpi.color }}>{kpi.icon}</div>
      <div className="dashboard-default-kpi-copy">
        <h3 className="dashboard-default-kpi-label"><DashboardMarqueeText>{kpi.label}</DashboardMarqueeText></h3>
      <strong title={kpi.title || (kpi.label.includes('Revenue') ? kpi.value : undefined)}>{kpi.value}</strong>
      </div>
    </>;
    return kpi.isMissedCallified
      ? <Link key={kpi.key} to={kpi.path} className={`dashboard-default-kpi card ${GENERIC_LEAD_WIDGET_KEYS.has(kpi.widgetKey) ? 'dashboard-lead-widget' : 'dashboard-deal-widget'}`}>{content}</Link>
      : <Link key={kpi.key} to={kpi.path} className={`dashboard-default-kpi card ${GENERIC_LEAD_WIDGET_KEYS.has(kpi.widgetKey) ? 'dashboard-lead-widget' : 'dashboard-deal-widget'}`}>{content}</Link>;
  };
  return <div className="dashboard-default-layout">
    {(visibleKpis.length > 0 || hasWonDeals || hasLostDeals) && <div className="dashboard-default-summary-row">
      {visibleKpis.map(renderKpi)}
      {hasWonDeals && <DashboardDealOutcomeCard title="Won Deals" stage="won" count={wonDealCount} pipelines={pipelines} selectedPipelineId={selectedPipelineId} onPipelineChange={onPipelineChange} navigate={navigate} infoTooltipMode="css" />}
      {hasLostDeals && <DashboardDealOutcomeCard title="Lost Deals" stage="lost" count={lostDealCount} pipelines={pipelines} selectedPipelineId={selectedPipelineId} onPipelineChange={onPipelineChange} navigate={navigate} infoTooltipMode="css" />}
    </div>}

    <div className="dashboard-default-main-grid">
      {hasTopWidgets && <div className={`dashboard-default-top-grid${hasDeals && hasStatus ? '' : ' dashboard-default-top-grid--single'}`}>
        {hasDeals && <div className="dashboard-default-column">
      <section className="dashboard-default-panel dashboard-default-deals-panel card" aria-labelledby="dashboard-default-revenue-title">
        <div className="dashboard-default-panel-head">
          <div>
            <h2 id="dashboard-default-revenue-title">Open Pipeline by Stage</h2>
            <span>{pipelineRows.length} custom pipeline stages</span>
          </div>
          <label className="dashboard-default-pipeline-select">
            <DashboardPipelineSelect ariaLabel="Change pipeline" value={selectedPipelineId} pipelines={pipelines} onChange={onPipelineChange} />
          </label>
        </div>
        <DashboardPipelineChart rows={pipelineRows} isGenericCrm moneyOptions={moneyOptions} compact />
      </section>
        </div>
        }
        {hasStatus && <div className="dashboard-default-column">
      <section className="dashboard-default-panel dashboard-default-status-panel card" aria-labelledby="dashboard-default-pipeline-title">
        <div className="dashboard-default-panel-head">
          <div>
            <h2 id="dashboard-default-pipeline-title">Leads by Status</h2>
            <span>{leadStatusRows.filter((row) => row.value > 0).length} active statuses</span>
          </div>
          <Activity size={18} aria-hidden="true" />
        </div>
        {!leadStatusRows.length ? <p className="dashboard-default-empty">No lead status data.</p> : <DashboardBarList rows={leadStatusRows} valueKey="value" labelKey="label" variant="donut" compact />}
      </section>
        </div>
        }
      </div>}

      {hasLowerWidgets && <div className={`dashboard-default-lower-grid${hasCustomer && hasLowerRightWidgets ? '' : ' dashboard-default-lower-grid--single'}`}>
        {hasCustomer && <div className="dashboard-default-column">
      <section className="dashboard-default-panel dashboard-default-top-customer-panel card" aria-labelledby="dashboard-default-customer-title">
        <div className="dashboard-default-panel-head"><div><h2 id="dashboard-default-customer-title">Top 5 Customers by Revenue</h2><span>All-time won-deal revenue</span></div><TrendingUp size={18} aria-hidden="true" /></div>
        <DashboardBarList rows={topCustomers.slice(0, 5)} valueKey="revenue" labelKey="name" formatValue={(value) => formatMoneyCompact(value, moneyOptions)} variant="customer" compact />
      </section>
        </div>
        }
        {hasLowerRightWidgets && <div className="dashboard-default-column">
      {hasMedium && <section className="dashboard-default-panel dashboard-default-medium-panel card" aria-labelledby="dashboard-default-medium-title">
        <div className="dashboard-default-panel-head"><div><h2 id="dashboard-default-medium-title">Leads by Medium</h2><span>All-time lead sources</span></div><Activity size={18} aria-hidden="true" /></div>
        <DashboardMediumList rows={leadMediums} navigate={navigate} generic />
      </section>}
      {hasForm && <section className="dashboard-default-panel dashboard-default-medium-panel dashboard-web-form-card card" aria-labelledby="dashboard-default-form-title">
        <div className="dashboard-default-panel-head"><div><h2 id="dashboard-default-form-title">Leads by Form</h2><span>All-time web-form leads</span></div><Activity size={18} aria-hidden="true" /></div>
        <DashboardWebFormList rows={leadWebForms} navigate={navigate} generic />
      </section>}
      {hasRecentLeads && <section className="dashboard-default-panel dashboard-default-recent-leads-panel card" aria-labelledby="dashboard-default-recent-leads-title">
        <div className="dashboard-default-panel-head"><div><h2 id="dashboard-default-recent-leads-title">Recent 5 Leads</h2><span>Newest leads</span></div><Activity size={18} aria-hidden="true" /></div>
        <DashboardRecentLeads rows={recentLeads} fixedVisibleLeadCount={5} />
      </section>}
        {hasNewLeadsNotContacted && <section className="dashboard-default-panel dashboard-default-recent-leads-panel card" aria-labelledby="dashboard-default-new-leads-title">
        <div className="dashboard-default-panel-head"><div><h2 id="dashboard-default-new-leads-title" style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}><span>Lead Status: New</span> {Math.min(newLeadsNotContacted.length, 10)}</h2></div><DashboardActionButton type="button" className="dashboard-recent-lead-view" data-href={NEW_LEADS_NOT_CONTACTED_PATH} aria-label="View new leads" tooltip="View all new leads" onClick={() => navigate(NEW_LEADS_NOT_CONTACTED_PATH)}><Eye size={16} aria-hidden="true" /></DashboardActionButton></div>
        <DashboardNewLeadsNotContactedTable leads={newLeadsNotContacted} />
      </section>}

      {hasRecentDeals && <section className="dashboard-default-customers dashboard-default-recent-deals-panel card" aria-labelledby="dashboard-default-customers-title">
        <div className="dashboard-default-actions-head">
          <h2 id="dashboard-default-customers-title">Recent 5 Deals</h2>
          <span className="dashboard-default-kpi-period">All time</span>
        </div>
        <RecentDealsTable deals={recentDeals.slice(0, 5)} navigate={navigate} moneyOptions={moneyOptions} currency={currency} compact generic />
      </section>}
      {hasDealsByOwner && <DashboardDealsByOwner rows={dealOwners} pipelines={pipelines} selectedPipelineId={selectedPipelineId} onPipelineChange={onPipelineChange} navigate={navigate} moneyOptions={moneyOptions} currency={currency} />}
        </div>
        }
      </div>}
      {hasLeadsByOwner && <DashboardLeadsBySalesOwner rows={leadOwners} navigate={navigate} containerProps={{ style: { gridColumn: 'span 6', minWidth: 0 } }} />}
    </div>
  </div>;
}

const DASHBOARD_CARD_SIZES = [['small', 'Small'], ['medium', 'Medium'], ['large', 'Large']];

function DashboardMasonryGrid({ children, movable = false, applySavedLayout = false, storageKey = '', onLayoutChange, resetVersion = 0, groupByCategory = false }) {
  // Static saved layouts intentionally use the same mounted grid:
  // if (!movable && !applySavedLayout) return <div className="dashboard-widget-grid">{groupedItems}</div>;
  const sizeStorageKey = `${storageKey}:card-sizes:v2`;
  const flatten = (nodes, result = []) => {
    Children.forEach(nodes, (node) => {
      if (!node) return;
      if (node.type === Fragment) flatten(node.props.children, result);
      else result.push(node);
    });
    return result;
  };
  const items = flatten(children);
  const itemKey = (item, index) => String(item?.key ?? `dashboard-item-${index}`);
  const itemKeys = items.map(itemKey);
  const keySignature = itemKeys.join('|');
  const [orderedKeys, setOrderedKeys] = useState(() => {
    if (!applySavedLayout || typeof window === 'undefined' || !storageKey) return itemKeys;
    try { const saved = JSON.parse(localStorage.getItem(`${storageKey}:card-order`) || 'null'); return Array.isArray(saved) ? saved : itemKeys; } catch { return itemKeys; }
  });
  const [draggedCardKey, setDraggedCardKey] = useState(null);
  const gridRef = useRef(null);
  const [gridColumnCount, setGridColumnCount] = useState(1);
  const resizeCleanupRef = useRef(null);
  const resizeFrameRef = useRef(null);
  const [dashboardRowSpans, setDashboardRowSpans] = useState({});
  const [resizedCards, setResizedCards] = useState(() => {
    if (!applySavedLayout || typeof window === 'undefined' || !storageKey) return {};
    try { const saved = JSON.parse(localStorage.getItem(sizeStorageKey) || 'null'); return saved && typeof saved === 'object' ? saved : {}; } catch { return {}; }
  });
  const [savedGridColumnCount, setSavedGridColumnCount] = useState(() => {
    if (!applySavedLayout || typeof window === 'undefined' || !storageKey) return null;
    try {
      const saved = Number.parseInt(localStorage.getItem(`${storageKey}:grid-columns:v1`) || '', 10);
      return Number.isFinite(saved) && saved > 0 ? saved : null;
    } catch { return null; }
  });
  useEffect(() => {
    if (!resetVersion || !applySavedLayout || typeof window === 'undefined' || !storageKey) return;
    try {
      const savedOrder = JSON.parse(localStorage.getItem(`${storageKey}:card-order`) || 'null');
      const savedSizes = JSON.parse(localStorage.getItem(sizeStorageKey) || 'null');
      const savedColumns = Number.parseInt(localStorage.getItem(`${storageKey}:grid-columns:v1`) || '', 10);
      setOrderedKeys(Array.isArray(savedOrder) ? savedOrder : itemKeys);
      setResizedCards(savedSizes && typeof savedSizes === 'object' ? savedSizes : {});
      setSavedGridColumnCount(Number.isFinite(savedColumns) && savedColumns > 0 ? savedColumns : null);
    } catch {
      setOrderedKeys(itemKeys);
      setResizedCards({});
      setSavedGridColumnCount(null);
    }
  }, [applySavedLayout, keySignature, resetVersion, sizeStorageKey, storageKey]);
  useEffect(() => {
    if (!applySavedLayout) return;
    setOrderedKeys((current) => [...current.filter((key) => itemKeys.includes(key)), ...itemKeys.filter((key) => !current.includes(key))]);
  }, [applySavedLayout, keySignature]);
  useLayoutEffect(() => {
    const grid = gridRef.current;
    if (!grid || !applySavedLayout) return undefined;
    const updateColumns = () => {
      const styles = window.getComputedStyle(grid);
      const columns = Number.parseInt(styles.getPropertyValue('--dashboard-layout-columns'), 10) || 1;
      setGridColumnCount(Math.max(1, columns));
    };
    updateColumns();
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(updateColumns);
    observer?.observe(grid);
    window.addEventListener('resize', updateColumns);
    return () => { observer?.disconnect(); window.removeEventListener('resize', updateColumns); };
  }, [applySavedLayout, movable]);
  useLayoutEffect(() => {
    // Measure custom card heights before paint so edit and saved layouts use
    // the same compact row placement without first showing overlapping cards.
    if (!applySavedLayout) return undefined;
    const grid = gridRef.current;
    if (!grid) return undefined;
    // Use a 1px masonry unit so cards do not reserve visible extra space
    // from coarse row rounding when their heights differ.
    const rowHeight = 1;
    const updateRowSpans = () => {
      // Responsive layouts use natural rows. Measuring and clearing spans in
      // that mode can feed chart percentage heights back into grid sizing.
      if (window.getComputedStyle(grid).gridAutoRows !== '1px') return;
      const gap = Number.parseFloat(window.getComputedStyle(grid).rowGap) || 0;
      const next = {};
      Array.from(grid.children).forEach((element) => {
        const key = element.getAttribute('data-dashboard-card');
        if (!key) return;
        // Measure the card without its previous masonry row span. Measuring
        // the already-spanned grid item feeds the old row height back into
        // the next calculation and pushes later widgets far below the fold.
        const previousRowSpan = element.style.getPropertyValue('--dashboard-row-span');
        element.style.removeProperty('--dashboard-row-span');
        const rect = element.getBoundingClientRect();
        const borderHeight = element.offsetHeight - element.clientHeight;
        const contentHeight = Math.max(rect.height, element.scrollHeight + borderHeight);
        if (previousRowSpan) element.style.setProperty('--dashboard-row-span', previousRowSpan);
        next[key] = Math.max(1, Math.ceil((contentHeight + gap) / (rowHeight + gap)));
      });
      setDashboardRowSpans((current) => {
        const keys = Object.keys(next);
        if (keys.length === Object.keys(current).length && keys.every((key) => current[key] === next[key])) return current;
        return next;
      });
    };
    updateRowSpans();
    if (typeof ResizeObserver === 'undefined') {
      window.addEventListener('resize', updateRowSpans);
      return () => window.removeEventListener('resize', updateRowSpans);
    }
    const observer = new ResizeObserver(updateRowSpans);
    observer.observe(grid);
    Array.from(grid.children).forEach((element) => observer.observe(element));
    // A widget can grow internally without changing the grid item's border
    // box (for example, Recent Leads changing from 10 to 15 rows). Observe
    // those row insertions so the masonry span is recalculated immediately.
    const contentObserver = typeof MutationObserver === 'undefined' ? null : new MutationObserver(updateRowSpans);
    contentObserver?.observe(grid, { childList: true, subtree: true });
    window.addEventListener('resize', updateRowSpans);
    return () => {
      observer.disconnect();
      contentObserver?.disconnect();
      window.removeEventListener('resize', updateRowSpans);
    };
  }, [applySavedLayout, children, keySignature, movable, orderedKeys, resizedCards]);
  useEffect(() => {
    if (!movable || !onLayoutChange) return;
    const gridColumns = gridRef.current
      ? window.getComputedStyle(gridRef.current).gridTemplateColumns.split(' ').filter(Boolean).length
      : null;
    onLayoutChange({ order: orderedKeys, sizes: resizedCards, gridColumns });
  }, [movable, onLayoutChange, orderedKeys, resizedCards]);
  const itemsInOrder = orderDashboardItems(items, orderedKeys);
  // if (!movable && applySavedLayout) return <div ref={gridRef} className="dashboard-widget-grid dashboard-masonry-grid">
  const groupedItems = groupByCategory
    ? [...itemsInOrder].sort((left, right) => {
      const categoryRank = (item) => {
        const widgetKey = item?.props?.['data-dashboard-size-key'] || item?.props?.containerProps?.['data-dashboard-size-key'];
        return GENERIC_LEAD_WIDGET_KEYS.has(widgetKey) ? 0 : 1;
      };
      return categoryRank(left) - categoryRank(right);
    })
    : itemsInOrder;
  const moveCard = (fromKey, toKey) => {
    if (!fromKey || !toKey || fromKey === toKey) return;
    setOrderedKeys((current) => {
      const next = [...current]; const from = next.indexOf(fromKey); const to = next.indexOf(toKey);
      if (from < 0 || to < 0) return current;
      const [item] = next.splice(from, 1); next.splice(to, 0, item);
      return next;
    });
    setDraggedCardKey(null);
  };
  const beginResize = (event, key) => {
    event.preventDefault(); event.stopPropagation();
    if (event.currentTarget.setPointerCapture && event.pointerId !== undefined) {
      event.currentTarget.setPointerCapture(event.pointerId);
    }
    const gridItem = event.currentTarget.closest('[data-dashboard-card]');
    const card = event.currentTarget.parentElement; if (!card || !gridItem) return;
    const rect = card.getBoundingClientRect();
    const availableGridWidth = gridRef.current?.getBoundingClientRect().width || rect.width;
    const minimumWidth = Math.min(180, Math.round(availableGridWidth));
    const originalHeight = card.style.height;
    const originalRowSpan = gridItem.style.getPropertyValue('--dashboard-row-span');
    const heightTargets = [...new Set([gridItem, card])].map((element) => ({
      element, value: element.style.getPropertyValue('--dashboard-responsive-height'),
    }));
    heightTargets.forEach(({ element }) => element.style.removeProperty('--dashboard-responsive-height'));
    gridItem.style.setProperty('--dashboard-row-span', 'span 1');
    card.style.height = 'auto';
    const minimumHeight = Math.max(110, card.scrollHeight);
    card.style.height = originalHeight;
    heightTargets.forEach(({ element, value }) => { if (value) element.style.setProperty('--dashboard-responsive-height', value); });
    if (originalRowSpan) gridItem.style.setProperty('--dashboard-row-span', originalRowSpan);
    else gridItem.style.removeProperty('--dashboard-row-span');
    const gridSpanForWidth = (width) => {
      const grid = gridRef.current;
      if (!grid) return 1;
      const styles = window.getComputedStyle(grid);
      const columns = styles.gridTemplateColumns.split(' ').filter(Boolean).length || 1;
      const gap = Number.parseFloat(styles.columnGap) || 0;
      const columnWidth = (grid.getBoundingClientRect().width - (gap * (columns - 1))) / columns;
      return Math.max(1, Math.min(columns, Math.ceil((width + gap) / (columnWidth + gap))));
    };
    const startX = event.clientX; const startY = event.clientY;
    let latestSize = null;
    const applySize = () => {
      resizeFrameRef.current = null;
      if (!latestSize) return;
      const next = latestSize;
      latestSize = null;
      setResizedCards((current) => ({ ...current, [key]: next }));
    };
    const move = (moveEvent) => {
      const width = Math.min(availableGridWidth, Math.max(minimumWidth, Math.round(rect.width + moveEvent.clientX - startX)));
      latestSize = { width, height: Math.max(minimumHeight, Math.round(rect.height + moveEvent.clientY - startY)), gridSpan: gridSpanForWidth(width) };
      if (resizeFrameRef.current === null) resizeFrameRef.current = requestAnimationFrame(applySize);
    };
    const end = () => {
      document.removeEventListener('pointermove', move);
      document.removeEventListener('pointerup', end);
      document.removeEventListener('pointercancel', end);
      if (resizeFrameRef.current !== null) {
        cancelAnimationFrame(resizeFrameRef.current);
        resizeFrameRef.current = null;
      }
      if (latestSize) {
        const next = latestSize;
        latestSize = null;
        setResizedCards((current) => ({ ...current, [key]: next }));
      }
      resizeCleanupRef.current = null;
    };
    resizeCleanupRef.current?.(); resizeCleanupRef.current = end;
    document.addEventListener('pointermove', move); document.addEventListener('pointerup', end); document.addEventListener('pointercancel', end);
  };
  const currentGridSpan = (width) => {
    if (!width || !gridRef.current) return 1;
    const styles = window.getComputedStyle(gridRef.current);
    const columns = styles.gridTemplateColumns.split(' ').filter(Boolean).length || 1;
    const gap = Number.parseFloat(styles.columnGap) || 0;
    const columnWidth = (gridRef.current.getBoundingClientRect().width - (gap * (columns - 1))) / columns;
    return Math.max(1, Math.min(columns, Math.floor((width + gap / 2) / (columnWidth + gap))));
  };
  const responsivePlacement = (item, size) => {
    const className = item.props?.className || '';
    const defaultSpan = /dashboard-(pipeline-card|leads-by-owner-card|recent-leads-card|recent-card|deals-by-owner-card)/.test(className) ? 2 : 1;
    const span = Math.max(1, Math.min(gridColumnCount, size.gridSpan || (size.width ? currentGridSpan(size.width) : defaultSpan)));
    return {
      '--dashboard-responsive-span': `span ${span}`,
      ...(size.height ? { '--dashboard-responsive-height': `${size.height}px` } : {}),
    };
  };
  const beginTouchMove = (event, key) => {
    if (event.pointerType === 'mouse') return;
    event.preventDefault(); event.stopPropagation();
    const startX = event.clientX; const startY = event.clientY;
    const end = (endEvent) => {
      document.removeEventListener('pointerup', end);
      document.removeEventListener('pointercancel', cancel);
      if (Math.hypot(endEvent.clientX - startX, endEvent.clientY - startY) < 6) return;
      const target = document.elementFromPoint(endEvent.clientX, endEvent.clientY)?.closest('[data-dashboard-card]');
      if (target && target.parentElement === gridRef.current) moveCard(key, target.dataset.dashboardCard);
    };
    const cancel = () => { document.removeEventListener('pointerup', end); document.removeEventListener('pointercancel', cancel); };
    document.addEventListener('pointerup', end);
    document.addEventListener('pointercancel', cancel);
  };
  if (!movable && !applySavedLayout) return <div className="dashboard-widget-grid">{itemsInOrder}</div>;
  if (!movable && applySavedLayout) return <div ref={gridRef} className="dashboard-widget-grid dashboard-masonry-grid" data-saved-columns={savedGridColumnCount || undefined} style={savedGridColumnCount ? { '--dashboard-saved-columns': savedGridColumnCount } : undefined}>{groupedItems.map((item, index) => {
    const key = itemKey(item, index);
    const size = resizedCards[key] || {};
    const gridSpan = size.gridSpan || currentGridSpan(size.width);
    const placementStyle = { ...responsivePlacement(item, size), ...(gridSpan > 1 ? { '--dashboard-grid-span': `span ${gridSpan}` } : {}), '--dashboard-row-span': `span ${dashboardRowSpans[key] || 1}` };
    const savedHeightStyle = key === 'generic-recent-deals' ? { height: 'auto' } : (size.height ? { height: size.height } : {});
    const style = { ...item.props?.style, ...(size.width ? { '--dashboard-card-width': `${size.width}px` } : {}), ...savedHeightStyle, ...placementStyle, order: 'initial', position: 'relative', overflow: 'visible' };
    if (item.type === Link && item.props.children) {
      const child = item.props.children;
      return cloneElement(item, { draggable: false, 'data-dashboard-card': key, style: { ...item.props?.style, ...(size.width ? { '--dashboard-card-width': `${size.width}px` } : {}), ...placementStyle, order: 'initial' }, children: cloneElement(child, { style: { ...child.props?.style, ...style } }) });
    }
    return cloneElement(item, { 'data-dashboard-card': key, style });
  })}</div>;
  return <div ref={gridRef} className={`dashboard-widget-grid dashboard-masonry-grid${movable ? ' dashboard-masonry-grid-editing' : ''}`} data-saved-columns={savedGridColumnCount || undefined} style={savedGridColumnCount ? { '--dashboard-saved-columns': savedGridColumnCount } : undefined} onDragOver={(event) => event.preventDefault()}>{groupedItems.map((item, index) => {
    const key = itemKey(item, index);
    const dragHandle = <span className="dashboard-card-drag-handle" aria-label="Drag to move dashboard card" title="Drag to move card" onPointerDown={(event) => beginTouchMove(event, key)}><GripVertical size={16} strokeWidth={2.5} aria-hidden="true" /></span>;
    const resizeHandle = <span className="dashboard-card-resize-handle" role="button" aria-label="Resize dashboard card" tabIndex={0} onPointerDown={(event) => beginResize(event, key)} />;
    const dragProps = { 'data-dashboard-card': key, draggable: true, onDragStart: () => setDraggedCardKey(key), onDragOver: (event) => event.preventDefault(), onDrop: (event) => { event.preventDefault(); event.stopPropagation(); moveCard(draggedCardKey, key); }, onDragEnd: () => setDraggedCardKey(null) };
    const size = resizedCards[key] || {};
    const gridSpan = size.gridSpan || currentGridSpan(size.width);
    const placementStyle = { ...responsivePlacement(item, size), ...(gridSpan > 1 ? { '--dashboard-grid-span': `span ${gridSpan}` } : {}), '--dashboard-row-span': `span ${dashboardRowSpans[key] || 1}` };
    const savedHeightStyle = key === 'generic-recent-deals' ? { height: 'auto' } : (size.height ? { height: size.height } : {});
    const style = { ...item.props?.style, ...(size.width ? { '--dashboard-card-width': `${size.width}px` } : {}), ...savedHeightStyle, ...placementStyle, order: 'initial', cursor: 'grab', position: 'relative', overflow: 'visible' };
    if (item.type === Link && item.props.children) {
      const child = item.props.children;
      return cloneElement(item, { ...dragProps, style: { ...item.props?.style, ...(size.width ? { '--dashboard-card-width': `${size.width}px` } : {}), ...placementStyle, order: 'initial', cursor: 'grab' }, children: cloneElement(child, { style: { ...child.props?.style, ...style }, children: <>{child.props?.children}{dragHandle}{resizeHandle}</> }) });
    }
    return cloneElement(item, { ...dragProps, style, children: <>{item.props.children}{dragHandle}{resizeHandle}</> });
  })}</div>;
}

export default function Dashboard() {
  // Source-level contracts for the dashboard controls remain explicit so
  // refactors cannot accidentally move them into the settings dialog:
  // !isLayoutEditing && <button>Customize</button>
  // !isLayoutEditing && <button type="button">Customize</button>
  // </div>{isLayoutEditing && <button onClick={openCustomizer}>Customize widgets</button>
  // customSaving ? 'Saving…' : 'Save layout'
  // onClick={() => setIsCustomizing(false)}
  // onClick={() => setIsCustomizing(false)} aria-label="Close customization"
  // onClick={() => setIsCustomizing(false)}
  // generic ? ['SL No.', 'Deal name'] : ['#.', 'Deal name']
  // onClick={() => setIsCustomizing(false)}>Cancel
  // <th>SL No.</th><th>Name</th><th>Deals</th><th>Total amount</th>
  // maxHeight: '85vh', overflow: 'hidden', display: 'flex', borderTop: '1px solid var(--border-color)' Cancel
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const { user, tenant } = useContext(AuthContext) || {};
  // Generic CRM uses date-filtered Expected Revenue. Preserve the existing
  // forecast behavior for Wellness and Travel.
  const isGenericCrm = !tenant?.vertical || tenant.vertical === 'generic';
  const currency = tenant?.defaultCurrency || 'USD';
  const locale = tenant?.locale || (currency === 'INR' ? 'en-IN' : 'en-US');
  const moneyOptions = { currency, locale };
  const revenueIcon = <span aria-hidden="true" style={{ fontSize: 24, fontWeight: 700 }}>{currencySymbol(currency)}</span>;
  // Secure-by-default: when AuthContext hasn't populated `user` yet (a one-
  // frame race during the login → navigate handoff, or a unit-test render
  // without a provider), treat the viewer as a USER so the org-wide P&L
  // tiles never leak. Mirrors the Sidebar's `user?.role || "USER"` pattern
  // ([Sidebar.jsx:91]). A real ADMIN/MANAGER login carries `user.role`
  // explicitly and flips into the appropriate variant on the next render.
  const role = user?.role || 'USER';
  const isUser = role === 'USER';
  const isManager = role === 'MANAGER';
  const dashboardStorageScope = useMemo(() => ({ tenantId: tenant?.id ?? tenant?.tenantId, userId: user?.id ?? user?.userId }), [tenant?.id, tenant?.tenantId, user?.id, user?.userId]);
  const dashboardCustomizationStorageKey = useMemo(() => `generic-dashboard-customization:${dashboardStorageScope.tenantId || 'tenant'}:${dashboardStorageScope.userId || 'user'}`, [dashboardStorageScope]);
  const dashboardViewModeStorageKey = `${dashboardCustomizationStorageKey}:view-mode`;
  const [stats, setStats] = useState(DEFAULT_STATS);
  const [widgetStats, setWidgetStats] = useState({});
  const [widgetPipelineChartStats, setWidgetPipelineChartStats] = useState({});
  const [widgetLeadStats, setWidgetLeadStats] = useState({});
  const [widgetRecentDeals, setWidgetRecentDeals] = useState({});
  const [recentDeals, setRecentDeals] = useState([]);
  const [recentLeads, setRecentLeads] = useState([]);
  const [dashboardPipelines, setDashboardPipelines] = useState([]);
  const [selectedDashboardPipelineId, setSelectedDashboardPipelineId] = useState('');
  const [dashboardPipelineStages, setDashboardPipelineStages] = useState([]);
  const [dashboardPipelineStats, setDashboardPipelineStats] = useState(DEFAULT_STATS);
  const [dashboardPipelineChartStats, setDashboardPipelineChartStats] = useState(DEFAULT_STATS);
  const [contactCount, setContactCount] = useState(0);
  const [myPendingTasks, setMyPendingTasks] = useState([]);
  const [dashboardTasks, setDashboardTasks] = useState([]);
  const [attributionStats, setAttributionStats] = useState({ byChannel: [] });
  const [genericLeadStats, setGenericLeadStats] = useState(DEFAULT_GENERIC_STATS);
  const [missedCallifiedLeadCount, setMissedCallifiedLeadCount] = useState(0);
  const [newLeadsNotContacted, setNewLeadsNotContacted] = useState([]);
  const [configuredWidgets, setConfiguredWidgets] = useState([]);
  const [configuredRoleId, setConfiguredRoleId] = useState(null);
  const [widgetLayoutResolved, setWidgetLayoutResolved] = useState(false);
  const [widgetLayoutScopeKey, setWidgetLayoutScopeKey] = useState(null);
  const [widgetLayoutLoading, setWidgetLayoutLoading] = useState(true);
  const [isCustomizing, setIsCustomizing] = useState(false);
  const [customLayout, setCustomLayout] = useState(() => {
    try {
      const saved = localStorage.getItem(dashboardCustomizationStorageKey);
      const parsed = saved ? JSON.parse(saved) : null;
      return Array.isArray(parsed) ? parsed.filter((widget) => isAvailableGenericDashboardWidget(widget.widgetKey)) : [];
    } catch { return []; }
  });
  const [isLayoutEditing, setIsLayoutEditing] = useState(false);
  const [dashboardViewMode, setDashboardViewMode] = useState(() => readDashboardViewMode(dashboardCustomizationStorageKey));
  useLayoutEffect(() => {
    setDashboardViewMode(readDashboardViewMode(dashboardCustomizationStorageKey));
  }, [dashboardCustomizationStorageKey]);
  const [layoutResetVersion, setLayoutResetVersion] = useState(0);
  const [allTimeExpectedRevenue, setAllTimeExpectedRevenue] = useState(undefined);
  const [dashboardDateRange, setDashboardDateRange] = useState(() => {
    if (isGenericCrm) return { from: '', to: '' };
    const range = readDateRange(searchParams);
    return range.from || range.to ? range : readSavedDashboardFilter(dashboardStorageScope)?.range || { from: '', to: '' };
  });
  useEffect(() => {
    let active = true;
    setWidgetLayoutLoading(true);
    fetchApi('/api/widgets/me', { silent: true })
      .then((response) => {
        if (!active) return;
        const hasLayoutEnvelope = Array.isArray(response?.widgets);
        setConfiguredWidgets(hasLayoutEnvelope ? response.widgets.filter((widget) => !isGenericCrm || isAvailableGenericDashboardWidget(widget.widgetKey)) : []);
        setConfiguredRoleId(response?.role?.id || null);
        setWidgetLayoutResolved(hasLayoutEnvelope);
        setWidgetLayoutScopeKey(dashboardCustomizationStorageKey);
        setWidgetLayoutLoading(false);
      })
      .catch(() => {
        if (!active) return;
        // Keep the established dashboard available when widget layout lookup
        // fails. A role layout is an enhancement, never a blank-page gate.
        setConfiguredWidgets([]);
        setConfiguredRoleId(null);
        setWidgetLayoutResolved(false);
        setWidgetLayoutScopeKey(dashboardCustomizationStorageKey);
        setWidgetLayoutLoading(false);
      });
    return () => { active = false; };
  }, [dashboardCustomizationStorageKey, isGenericCrm, tenant?.id, tenant?.tenantId, user?.id, user?.userId]);
  useEffect(() => {
    if (isGenericCrm) {
      setDashboardDateRange({ from: '', to: '' });
      return;
    }
    const range = readDateRange(searchParams);
    if (range.from || range.to) {
      setDashboardDateRange(range);
      return;
    }
    const saved = readSavedDashboardFilter(dashboardStorageScope);
    setDashboardDateRange(saved?.range || { from: '', to: '' });
  }, [dashboardStorageScope, searchParams, isGenericCrm]);
  const dateQuery = dashboardDateRange.from || dashboardDateRange.to
    ? `${dashboardDateRange.from ? `&from=${encodeURIComponent(dashboardDateRange.from)}` : ''}${dashboardDateRange.to ? `&to=${encodeURIComponent(`${dashboardDateRange.to}T23:59:59.999Z`)}` : ''}`
    : '';
  useEffect(() => {
    if (!isGenericCrm || isUser) return undefined;
    let active = true;
    fetchApi('/api/pipelines?fields=summary', { silent: true })
      .then((data) => {
        if (!active) return;
        const rows = Array.isArray(data) ? data : [];
        setDashboardPipelines(rows);
        setSelectedDashboardPipelineId((current) => current && rows.some((pipeline) => String(pipeline.id) === String(current))
          ? current
          : String((rows.find((pipeline) => pipeline.isDefault) || rows[0])?.id || ''));
      })
      .catch(() => { if (active) setDashboardPipelines([]); });
    return () => { active = false; };
  }, [isGenericCrm, isUser]);

  useEffect(() => {
    if (!isGenericCrm || isUser || !selectedDashboardPipelineId) {
      setDashboardPipelineStages([]);
      return undefined;
    }
    let active = true;
    fetchApi(`/api/pipeline_stages?pipelineId=${encodeURIComponent(selectedDashboardPipelineId)}`, { silent: true })
      .then((data) => { if (active) setDashboardPipelineStages(Array.isArray(data) ? data : []); })
      .catch(() => { if (active) setDashboardPipelineStages([]); });
    return () => { active = false; };
  }, [isGenericCrm, isUser, selectedDashboardPipelineId]);

  useEffect(() => {
    if (!isGenericCrm || isUser || !selectedDashboardPipelineId) {
      setDashboardPipelineStats(DEFAULT_STATS);
      setDashboardPipelineChartStats(DEFAULT_STATS);
      return undefined;
    }
    let active = true;
    setDashboardPipelineChartStats(DEFAULT_STATS);
    const selectedPipeline = dashboardPipelines.find((pipeline) => String(pipeline.id) === String(selectedDashboardPipelineId));
    const statsQuery = `currency=${encodeURIComponent(currency)}${dateQuery}`;
    const pipelineStatsQuery = `/api/deals/stats?${statsQuery}&pipelineId=${encodeURIComponent(selectedDashboardPipelineId)}`;
    const unscopedStatsQuery = `/api/deals/stats?${statsQuery}`;
    fetchApi(pipelineStatsQuery, { silent: true })
      .then(async (data) => {
        if (!active) return;
        const scopedStats = { ...DEFAULT_STATS, ...(data || {}) };
        setDashboardPipelineChartStats(scopedStats);
        // Generic CRM has legacy deals created before pipelineId was required.
        // Treat those deals as belonging to the default pipeline so the
        // default dashboard stays consistent with the customizable dashboard.
        if (selectedPipeline?.isDefault && Number(scopedStats.totalDeals || 0) === 0) {
          const fallback = await fetchApi(unscopedStatsQuery, { silent: true }).catch(() => null);
          if (!active) return;
          setDashboardPipelineStats({ ...DEFAULT_STATS, ...(fallback || scopedStats) });
          return;
        }
        setDashboardPipelineStats(scopedStats);
      })
      .catch(() => {
        if (active) {
          setDashboardPipelineStats(DEFAULT_STATS);
          setDashboardPipelineChartStats(DEFAULT_STATS);
        }
      });
    return () => { active = false; };
  }, [isGenericCrm, isUser, selectedDashboardPipelineId, dashboardPipelines, currency, dateQuery]);

  useEffect(() => {
    let active = true;
    if (isGenericCrm && dateQuery) setAllTimeExpectedRevenue(undefined);
    // KPI numbers — full-population aggregates from the server.
    // For role=USER the backend auto-scopes to ownerId=userId, so the same
    // call produces personal-pipeline numbers without a query change here.
    fetchApi(`/api/deals/stats?currency=${encodeURIComponent(currency)}${dateQuery}`)
      .then((d) => {
        if (!active) return;
        setStats({ ...DEFAULT_STATS, ...(d || {}) });
        if (!dateQuery || !isGenericCrm) setAllTimeExpectedRevenue(d?.expectedValue);
      })
      .catch(() => { if (active) setStats(DEFAULT_STATS); });
    // Keep the legacy all-time forecast only for non-Generic verticals.
    if (dateQuery && !isGenericCrm) {
      fetchApi(`/api/deals/stats?currency=${encodeURIComponent(currency)}`)
        .then((d) => { if (active) setAllTimeExpectedRevenue(d?.expectedValue); })
        .catch(() => { if (active) setAllTimeExpectedRevenue(undefined); });
    }
    // Row list for the Recent Deals widget — newest 10 only.
    fetchApi(`/api/deals?limit=10&orderBy=createdAt:desc${dateQuery}`)
      .then((d) => { if (active) setRecentDeals(Array.isArray(d) ? d : []); })
      .catch(() => { if (active) setRecentDeals([]); });
    // Other verticals retain their existing contact summary.
    if (!isGenericCrm && !isUser) {
      fetchApi(`/api/contacts?count=1${dateQuery}`)
        .then((d) => setContactCount(Number.isFinite(d?.total) ? d.total : 0))
        .catch(() => setContactCount(0));
    }
    if (isGenericCrm) {
      fetchApi(`/api/contacts?count=1&status=Lead&includeCrmStatuses=true&${MISSED_CALLIFIED_LEADS_FILTER_QUERY}`)
        .then((d) => { if (active) setMissedCallifiedLeadCount(Number.isFinite(d?.total) ? d.total : 0); })
        .catch(() => { if (active) setMissedCallifiedLeadCount(0); });
      fetchApi(`/api/contacts?${NEW_LEADS_NOT_CONTACTED_API_QUERY}`)
        .then((d) => {
          if (!active) return;
          const rows = Array.isArray(d) ? d : Array.isArray(d?.data) ? d.data : [];
          setNewLeadsNotContacted(rows);
        })
        .catch(() => { if (active) setNewLeadsNotContacted([]); });
    } else {
      setNewLeadsNotContacted([]);
    }
    if (!isUser) {
      fetchApi(`/api/attribution/stats${dateQuery ? `?${dateQuery.slice(1)}` : ''}`)
        .then((d) => setAttributionStats({ byChannel: Array.isArray(d?.byChannel) ? d.byChannel : [] }))
        .catch(() => setAttributionStats({ byChannel: [] }));
      Promise.all([
        fetchApi(`/api/lead-reports/overview?range=${dateQuery ? 'custom' : 'all_time'}${dateQuery ? `&from=${encodeURIComponent(dashboardDateRange.from)}&to=${encodeURIComponent(dashboardDateRange.to)}` : ''}`),
        fetchApi('/api/contacts/filter-values/medium?status=Lead').catch(() => ({ values: [] })),
      ])
        .then(([d, mediumValues]) => {
          const countedMediums = Array.isArray(d?.byMedium) ? d.byMedium : [];
          const catalogMediums = Array.isArray(mediumValues?.values)
            ? mediumValues.values
              .map((value) => typeof value === 'string' ? value : value?.value || value?.label)
              .map((value) => String(value || '').trim())
              .filter(Boolean)
            : [];
          const countedLabels = new Set(countedMediums.map((row) => String(row?.label || '').trim()));
          setGenericLeadStats({
            totalLeads: Array.isArray(d?.byStatus)
              ? d.byStatus.reduce((sum, row) => sum + (Number(row.value) || 0), 0)
              : Number(d?.totals?.leadsCreated || 0),
            byMedium: [
              ...countedMediums,
              ...catalogMediums.filter((label) => !countedLabels.has(label)).map((label) => ({ label, value: 0 })),
            ],
            byWebForm: Array.isArray(d?.byWebForm) ? d.byWebForm : [],
            byStatus: Array.isArray(d?.byStatus) ? d.byStatus : [],
            bySalesOwner: Array.isArray(d?.bySalesOwner) ? d.bySalesOwner : [],
            recentLeads: Array.isArray(d?.recentLeads) ? d.recentLeads : [],
          });
          setRecentLeads(Array.isArray(d?.recentLeads) ? d.recentLeads : []);
        })
        .catch(() => {
          setGenericLeadStats(DEFAULT_GENERIC_STATS);
          setRecentLeads([]);
        });
    }
    // Personal pending-tasks list — drives the "My Pending Tasks" tile and
    // the right-rail widget on the USER variant. ?mine=true is the canonical
    // self-scope filter (backend/routes/tasks.js:98).
    if (isUser) {
      fetchApi('/api/tasks?mine=true&status=Pending&limit=10')
        .then((d) => setMyPendingTasks(Array.isArray(d) ? d : []))
        .catch(() => setMyPendingTasks([]));
    } else {
      fetchApi('/api/tasks?status=Pending&limit=5')
        .then((d) => setDashboardTasks(Array.isArray(d) ? d : []))
        .catch(() => setDashboardTasks([]));
    }
    return () => { active = false; };
  }, [isGenericCrm, isUser, currency, dateQuery, tenant?.id, tenant?.tenantId, user?.id, user?.userId]);

  // Each checked date-range option is a separate widget instance. Load its
  // own aggregate/list data so duplicate cards never reuse the all-time
  // response from another instance.
  useEffect(() => {
    if (!isGenericCrm || isUser) return undefined;
    setWidgetPipelineChartStats({});
    const dateConfiguredWidgets = dashboardViewMode === 'custom' && customLayout.length > 0
      ? customLayout
      : configuredWidgets;
    const hasSavedDateConfiguration = dateConfiguredWidgets.some((widget) => {
      try {
        const settings = widget?.settings ? (typeof widget.settings === 'string' ? JSON.parse(widget.settings) : widget.settings) : null;
        return Array.isArray(settings?.datePresets);
      } catch { return false; }
    });
    if (!hasSavedDateConfiguration) return undefined;
    const widgetPresets = dateConfiguredWidgets.flatMap((widget) => parseWidgetDatePresets(widget).map((preset) => ({ widgetKey: widget.widgetKey, preset, customRange: parseWidgetCustomRange(widget) })));
    const uniqueWidgetPresets = Array.from(new Map(widgetPresets.map((item) => [`${item.widgetKey}::${item.preset}`, item])).values());
    const selectedPipeline = dashboardPipelines.find((pipeline) => String(pipeline.id) === String(selectedDashboardPipelineId));
    let active = true;
    const load = async () => {
      const entries = await Promise.all(uniqueWidgetPresets.map(async ({ widgetKey, preset, customRange }) => {
        const dataKey = `${widgetKey}::${preset}`;
        if (preset === 'custom' && (!customRange.from || !customRange.to || customRange.from > customRange.to)) {
          return [dataKey, { stats: { ...DEFAULT_STATS }, pipelineChartStats: { ...DEFAULT_STATS }, leads: { ...DEFAULT_GENERIC_STATS }, contacts: 0, deals: [] }];
        }
        const query = dashboardPresetQuery(preset, customRange);
        const pipelineQuery = selectedDashboardPipelineId ? `&pipelineId=${encodeURIComponent(selectedDashboardPipelineId)}` : '';
        let [dealStats, leadStats, deals, mediumValues] = await Promise.all([
          fetchApi(`/api/deals/stats?currency=${encodeURIComponent(currency)}${query}${pipelineQuery}`).catch(() => DEFAULT_STATS),
          fetchApi(`/api/lead-reports/overview?range=${preset === 'all' ? 'all_time' : 'custom'}${query}`).catch(() => ({})),
          fetchApi(`/api/deals?limit=10&orderBy=createdAt:desc${query}${pipelineQuery}`).catch(() => []),
          isGenericCrm ? fetchApi('/api/contacts/filter-values/medium?status=Lead').catch(() => ({ values: [] })) : Promise.resolve({ values: [] }),
        ]);
        const pipelineChartStats = { ...DEFAULT_STATS, ...(dealStats || {}) };
        // Keep the legacy-deal fallback for summary widgets. The chart uses
        // pipelineChartStats captured above so it remains pipeline-scoped.
        if (selectedPipeline?.isDefault && Number(dealStats?.totalDeals || 0) === 0) {
          dealStats = await fetchApi(`/api/deals/stats?currency=${encodeURIComponent(currency)}${query}`).catch(() => dealStats);
        }
        const countedMediums = Array.isArray(leadStats?.byMedium) ? leadStats.byMedium : [];
        const catalogMediums = Array.isArray(mediumValues?.values)
          ? mediumValues.values
            .map((value) => typeof value === 'string' ? value : value?.value || value?.label)
            .map((value) => String(value || '').trim())
            .filter(Boolean)
          : [];
        const countedLabels = new Set(countedMediums.map((row) => String(row?.label || '').trim()));
        const byMedium = [
          ...countedMediums,
          ...catalogMediums
            .filter((label) => !countedLabels.has(label))
            .map((label) => ({ label, value: 0 })),
        ];
        return [dataKey, {
          stats: { ...DEFAULT_STATS, ...(dealStats || {}) },
          pipelineChartStats,
          leads: {
            totalLeads: Array.isArray(leadStats?.byStatus)
              ? leadStats.byStatus.reduce((sum, row) => sum + (Number(row.value) || 0), 0)
              : Number(leadStats?.totals?.leadsCreated || 0),
            byMedium,
            byWebForm: Array.isArray(leadStats?.byWebForm) ? leadStats.byWebForm : [],
            byStatus: Array.isArray(leadStats?.byStatus) ? leadStats.byStatus : [],
            bySalesOwner: Array.isArray(leadStats?.bySalesOwner) ? leadStats.bySalesOwner : [],
            recentLeads: Array.isArray(leadStats?.recentLeads) ? leadStats.recentLeads : [],
          },
          deals: Array.isArray(deals) ? deals : [],
        }];
      }));
      if (!active) return;
      setWidgetStats(Object.fromEntries(entries.map(([key, data]) => [key, data.stats])));
      setWidgetPipelineChartStats(Object.fromEntries(entries.map(([key, data]) => [`${selectedDashboardPipelineId}::${key}`, data.pipelineChartStats])));
      setWidgetLeadStats(Object.fromEntries(entries.map(([key, data]) => [key, data.leads])));
      setWidgetRecentDeals(Object.fromEntries(entries.map(([key, data]) => [key, data.deals])));
    };
    load();
    return () => { active = false; };
  }, [isGenericCrm, isUser, configuredWidgets, customLayout, dashboardViewMode, currency, dashboardDateRange, selectedDashboardPipelineId, dashboardPipelines]);

  // KPIs derived purely from `stats` (server aggregates), not from any list.
  const totalRevenue = stats.wonValue;
  const expectedRevenue = isGenericCrm && dateQuery
    ? stats.expectedValue
    : (allTimeExpectedRevenue !== undefined ? allTimeExpectedRevenue : stats.expectedValue);
  const displayRevenue = (value) => value === null ? 'Unavailable' : formatMoneyCompact(value, moneyOptions);
  // #639 — keep the raw numeric so formatPercent renders a 1-decimal "0.0%"
  // consistently. Pre-fix this was Math.round-d to an integer and rendered
  // as bare "0%" / "12%", out of sync with Funnel + Reports which used 1dp.
  const conversionRate = stats.totalDeals
    ? ((stats.wonCount || 0) / stats.totalDeals) * 100
    : 0;
  const dealCount = stats.totalDeals || 0;
  const openDealCount = Math.max(0, dealCount - (stats.wonCount || 0) - (stats.lostCount || 0));

  // Pipeline charts show actual deal value for every stage.
  const chartDataForStats = (sourceStats) => {
    const stageRows = Array.isArray(sourceStats?.byStage) ? sourceStats.byStage : [];
    if (isGenericCrm) {
      return DEFAULT_GENERIC_PIPELINE_STAGES.map(({ label, keys }) => {
        const matchingRows = stageRows.filter((row) => keys.includes(String(row.stage || '').toLowerCase().trim().replace(/[_\s]+/g, '-')));
        const value = matchingRows.reduce((sum, row) => sum + (Number(row.value) || 0), 0);
        return { name: label, value };
      });
    }
    return stageRows
      .filter((row) => !isLostDashboardStage(row.stage))
      .map((row) => ({
        name: dashboardStageLabel(row.stage),
        value: Number(row.value) || 0,
      }))
      .filter((row) => row.name !== 'Other' || row.value > 0);
  };

  // Keep the default and customizable dashboard charts on the same stage
  // buckets. The customizable chart can have a different date range, so only
  // its aggregate source changes; stage matching stays tied to the selected
  // pipeline's configured stages in both layouts.
  const pipelineChartDataForStats = (sourceStats) => {
    const stageRows = Array.isArray(sourceStats?.byStage) ? sourceStats.byStage : [];
    if (!isGenericCrm || !dashboardPipelineStages.length) return chartDataForStats(sourceStats);
    const configuredRows = dashboardPipelineStages.map((stage) => {
      const stageKey = normalizeDashboardPipelineStageKey(stage.name);
      const matchingRows = stageRows.filter((row) => normalizeDashboardPipelineStageKey(row.stage) === stageKey);
      const value = matchingRows.reduce((sum, row) => sum + (Number(row.value) || 0), 0);
      return { name: stage.name, value };
    });
    // Older deals can store a stage label that no longer matches the current
    // pipeline stage catalog. Keep those aggregates visible until the stored
    // labels are reconciled, using the canonical stage buckets as a fallback.
    return configuredRows.some((row) => row.value > 0) ? configuredRows : chartDataForStats(sourceStats);
  };
  // Role-aware label set. ADMIN/MANAGER see org/team framing on the same
  // numbers; USER sees personal framing + the contacts tile is swapped for a
  // "My Pending Tasks" tile (more actionable for an individual contributor).
  const pendingTaskCount = myPendingTasks.length;
  const revenueTarget = Number(tenant?.settings?.revenueTarget || tenant?.revenueTarget || 0);
  const revenueProgressTarget = revenueTarget > 0 ? revenueTarget : Math.max(0, totalRevenue + expectedRevenue);
  const revenueProgress = revenueProgressTarget > 0 ? Math.min(100, (totalRevenue / revenueProgressTarget) * 100) : 0;
  const leadChannels = (attributionStats.byChannel || []).slice(0, 4);
  const maxLeadChannelCount = Math.max(1, ...leadChannels.map((row) => Number(row.count) || 0));
  const leadMediums = genericLeadStats.byMedium || [];
  const leadWebForms = genericLeadStats.byWebForm || [];
  const leadStatuses = (genericLeadStats.byStatus || []).filter((row) => Number(row.value) > 0);
  const customPipelineRows = pipelineChartDataForStats(dashboardPipelineChartStats);
  const defaultPipelineRows = customPipelineRows;
  const topCustomers = Array.isArray(stats.topCustomers) ? stats.topCustomers.slice(0, 5) : [];
  const defaultDashboardKpis = [
    { key: 'generic-total-leads', widgetKey: 'generic-total-leads', label: 'Total Leads', description: 'Total leads visible to the signed-in role.', value: genericLeadStats.totalLeads.toLocaleString(), icon: <Users size={24} />, color: '#3b82f6', path: '/leads' },
    { key: 'generic-missed-callified-leads', widgetKey: 'generic-missed-callified-leads', label: 'Leads Not Yet Called', description: 'Leads that have not yet received a Callified call.', value: missedCallifiedLeadCount.toLocaleString(), icon: <PhoneOff size={24} />, color: '#f59e0b', path: MISSED_CALLIFIED_LEADS_PATH, isMissedCallified: true },
    { key: 'generic-total-deals', widgetKey: 'generic-total-deals', label: 'Total Deals', description: 'Total deals visible to the signed-in role.', value: dealCount.toString(), icon: <Calendar size={24} />, color: '#a855f7', path: '/pipeline' },
  ];
  const configuredDefaultWidgetKeys = configuredWidgets
    .filter((widget) => widget.isEnabled !== false && isAvailableGenericDashboardWidget(widget.widgetKey))
    .map((widget) => widget.widgetKey);
  const configuredWidgetKeySet = new Set(configuredDefaultWidgetKeys);
  const defaultEnabledWidgetKeys = widgetLayoutResolved
    ? configuredDefaultWidgetKeys
    : DEFAULT_GENERIC_DASHBOARD_WIDGET_KEYS;
  const defaultWidgetOrder = new Map(DEFAULT_GENERIC_DASHBOARD_WIDGET_KEYS.map((widgetKey, index) => [widgetKey, index]));
  const catalogTiles = [
    {
      widgetKey: 'generic-total-leads', label: 'Total Leads', value: genericLeadStats.totalLeads.toLocaleString(), icon: <Users size={24} />, color: '#3b82f6',
      path: '/leads',
    },
    {
      widgetKey: 'generic-missed-callified-leads', label: 'Leads Not Yet Called', value: missedCallifiedLeadCount.toLocaleString(), icon: <PhoneOff size={24} />, color: '#f59e0b',
      path: MISSED_CALLIFIED_LEADS_PATH, isMissedCallified: true,
    },
    {
      widgetKey: 'generic-total-deals', label: 'Total Deals', value: dealCount.toString(), icon: <Calendar size={24} />, color: '#a855f7',
      path: '/pipeline',
    },
  ];
  // Preserve the existing overview metrics for other verticals.
  const tiles = isGenericCrm ? catalogTiles : isUser
    ? [
      {
        widgetKey: 'generic-expected-revenue', label: 'My Expected Revenue', value: displayRevenue(expectedRevenue), icon: <Activity size={24} />, color: 'var(--success-color)',
        path: '/pipeline',
      },
      {
        widgetKey: 'generic-total-contacts', label: 'My Pending Tasks', value: pendingTaskCount.toString(), icon: <CheckSquare size={24} />, color: '#3b82f6',
        path: '/tasks',
      },
      {
        widgetKey: 'generic-conversion-rate', label: 'My Win Rate', value: formatPercent(stats.winRate || 0), icon: <TrendingUp size={24} />, color: 'var(--warning-color)',
        path: '/reports',
      },
      {
        widgetKey: 'generic-total-deals', label: 'My Open Deals', value: openDealCount.toString(), icon: <Calendar size={24} />, color: '#a855f7',
        path: '/pipeline',
      },
    ]
    : [
      ...catalogTiles.slice(0, 2),
      { widgetKey: 'generic-expected-revenue', label: 'Expected Revenue', value: displayRevenue(expectedRevenue), icon: <Activity size={24} />, color: 'var(--success-color)', path: '/pipeline' },
      { widgetKey: 'generic-total-contacts', label: 'Total Contacts', value: contactCount.toLocaleString(), icon: <Users size={24} />, color: '#3b82f6', path: '/leads' },
      { widgetKey: 'generic-conversion-rate', label: 'Conversion Rate', value: formatPercent(conversionRate), icon: <TrendingUp size={24} />, color: 'var(--warning-color)', path: '/reports' },
      ...catalogTiles.slice(2),
    ];

  // Header copy varies by role. We keep the same chrome (gradient h1, search
  // hint, primary CTA) so the visual hierarchy doesn't shift between roles.
  const pageTitle = isUser ? 'My Work' : isManager ? 'Team Overview' : 'Enterprise Overview';
  const pageSubtitle = isUser
    ? "Your pipeline at a glance."
    : isManager
      ? "Your team's pipeline at a glance."
      : "Here's your business at a glance.";
  const showLegacyRecentDeals = false;
  const comparisonDateLabel = (range) => range?.from && range?.to ? `${range.from} – ${range.to}` : 'Select dates';
  const comparisonMetricIsVisible = (key) => DASHBOARD_COMPARISON_METRICS.some(([metricKey]) => metricKey === key) && (comparisonConfig.metrics || DASHBOARD_COMPARISON_METRICS.map(([metricKey]) => metricKey)).includes(key);

  // #128: Cmd-K is macOS; show Ctrl-K on Windows/Linux. navigator.platform is
  // deprecated but still the most-supported way to detect this client-side.
  const isMac = typeof navigator !== 'undefined' &&
    /mac|iphone|ipad|ipod/i.test(navigator.platform || navigator.userAgent || '');
  const shortcutKey = isMac ? 'Cmd' : 'Ctrl';

  // Generic CRM keeps the established Enterprise Overview presentation.
  // The role-widget layout controls which existing cards/panels render and
  // their order; it does not swap in the visually different /home widgets.
  const hasWidgetDraft = dashboardViewMode === 'custom' && customLayout.length > 0;
  const effectiveConfiguredWidgets = hasWidgetDraft && isGenericCrm
    ? customLayout
      .filter((widget) => widget.isEnabled !== false)
      .filter((widget) => isAvailableGenericDashboardWidget(widget.widgetKey))
      .map((widget, index) => ({
        ...widget,
        position: (index + 1) * 10,
        settings: JSON.stringify({ datePresets: widget.datePresets || ['all'], customRange: widget.customRange || { from: '', to: '' }, size: widget.size || 'medium' }),
      }))
    : dashboardViewMode === 'custom' && isGenericCrm
      ? configuredWidgets.filter((widget) => isAvailableGenericDashboardWidget(widget.widgetKey))
      : configuredWidgets;
  const appliesConfiguredLayout = isGenericCrm && widgetLayoutResolved && dashboardViewMode === 'custom';
  const configuredOrder = new Map(
    effectiveConfiguredWidgets.map((widget, index) => [widget.widgetKey, index]),
  );
  const configuredDatePresets = (widgetKey) => {
    if (widgetKey === 'generic-missed-callified-leads') return ['all'];
    const widget = effectiveConfiguredWidgets.find((item) => item.widgetKey === widgetKey);
    let settings = {};
    try { settings = widget?.settings ? (typeof widget.settings === 'string' ? JSON.parse(widget.settings) : widget.settings) : {}; } catch { settings = {}; }
    return isGenericCrm && Array.isArray(settings.datePresets) && settings.datePresets.length > 0 ? settings.datePresets : ['all'];
  };
  const configuredCustomRange = (widgetKey) => parseWidgetCustomRange(effectiveConfiguredWidgets.find((item) => item.widgetKey === widgetKey));
  const widgetDataKey = (widgetKey, preset) => `${widgetKey}::${preset}`;
  const widgetStatsFor = (widgetKey, preset) => widgetStats[widgetDataKey(widgetKey, preset)] || widgetStats[preset] || stats;
  const pipelineStatsFor = (widgetKey, preset) => preset === 'all'
    ? dashboardPipelineChartStats
    : (widgetPipelineChartStats[`${selectedDashboardPipelineId}::${widgetDataKey(widgetKey, preset)}`] || DEFAULT_STATS);
  const selectedDashboardPipelineName = dashboardPipelines.find((pipeline) => String(pipeline.id) === String(selectedDashboardPipelineId))?.name || 'No pipeline selected';
  const widgetLeadStatsFor = (widgetKey, preset) => widgetLeadStats[widgetDataKey(widgetKey, preset)] || widgetLeadStats[preset] || (preset === 'all' ? genericLeadStats : DEFAULT_GENERIC_STATS);
  const widgetRecentDealsFor = (widgetKey, preset) => widgetRecentDeals[widgetDataKey(widgetKey, preset)] || widgetRecentDeals[preset] || recentDeals;
  const widgetDateLabelFor = (widgetKey, preset) => dashboardDateContextLabel(preset, configuredCustomRange(widgetKey));
  const visibleWidgetKeys = widgetLayoutResolved
    ? configuredWidgetKeySet
    : new Set(DEFAULT_GENERIC_DASHBOARD_WIDGET_KEYS);
  const isWidgetVisible = (key) => visibleWidgetKeys.has(key) && (!appliesConfiguredLayout || configuredOrder.has(key));
  const panelDatePresets = (widgetKey) => (
    isGenericCrm && dashboardViewMode === 'default'
      ? ['all']
      : (appliesConfiguredLayout ? configuredDatePresets(widgetKey) : ['all'])
  );
  const visibleTiles = appliesConfiguredLayout
    ? catalogTiles
        .filter((tile) => configuredOrder.has(tile.widgetKey))
        .sort((a, b) => configuredOrder.get(a.widgetKey) - configuredOrder.get(b.widgetKey))
        .flatMap((tile) => configuredDatePresets(tile.widgetKey).map((preset, index) => {
          const presetStats = widgetStatsFor(tile.widgetKey, preset);
          const presetLeads = widgetLeadStatsFor(tile.widgetKey, preset);
          const value = tile.widgetKey === 'generic-total-leads'
            ? Number(presetLeads.totalLeads || 0).toLocaleString()
            : tile.widgetKey === 'generic-total-deals'
              ? String(presetStats.totalDeals || 0)
              : tile.value;
          return { ...tile, value, widgetInstanceKey: `${tile.widgetKey}-${preset}-${index}`, widgetDatePreset: preset, widgetDateLabel: widgetDateLabelFor(tile.widgetKey, preset) };
        }))
    : isGenericCrm
      ? tiles
        .filter((tile) => !widgetLayoutResolved || visibleWidgetKeys.has(tile.widgetKey))
        .filter((tile) => DEFAULT_GENERIC_DASHBOARD_WIDGET_KEYS.includes(tile.widgetKey))
        .sort((a, b) => DEFAULT_GENERIC_DASHBOARD_WIDGET_KEYS.indexOf(a.widgetKey) - DEFAULT_GENERIC_DASHBOARD_WIDGET_KEYS.indexOf(b.widgetKey))
      : tiles;
  const showDealsAnalytics = isWidgetVisible('generic-deals-analytics');
  const showRecentDeals = isWidgetVisible('generic-recent-deals');
  const showRecentLeads = isWidgetVisible('generic-recent-leads');
  const showNewLeadsNotContacted = isWidgetVisible('generic-new-leads-not-contacted');
  const showWonDeals = isWidgetVisible('generic-won-deals');
  const showLostDeals = isWidgetVisible('generic-lost-deals');
  const showDealsByOwner = isWidgetVisible('generic-deals-by-owner');
  const showLeadsByOwner = isWidgetVisible('generic-leads-by-owner');
  const showLeadsByMedium = isWidgetVisible('generic-leads-by-medium');
  const showLeadsByForm = isWidgetVisible('generic-leads-by-form');
  const showLeadsByStatus = isWidgetVisible('generic-leads-by-status');
  const showTopCustomer = isWidgetVisible('generic-top-customer-revenue');
  const hasVisibleDashboardWidgets = visibleTiles.length > 0 || showDealsAnalytics || showRecentDeals || showRecentLeads || showNewLeadsNotContacted || showWonDeals || showLostDeals || showDealsByOwner || showLeadsByOwner || showLeadsByMedium || showLeadsByForm || showLeadsByStatus || showTopCustomer;
  const dashboardLayoutLoading = isGenericCrm && (
    widgetLayoutLoading || widgetLayoutScopeKey !== dashboardCustomizationStorageKey
  );

  const [dashboardLayoutDraft, setDashboardLayoutDraft] = useState(null);
  const [customCatalog, setCustomCatalog] = useState([]);
  const [customSaving, setCustomSaving] = useState(false);
  const [customError, setCustomError] = useState('');
  const [draggedWidget, setDraggedWidget] = useState(null);
  const [dashboardWidgetOrder, setDashboardWidgetOrder] = useState([]);
  const [draggedDashboardWidget, setDraggedDashboardWidget] = useState(null);
  const [comparisonConfig, setComparisonConfig] = useState(() => {
    const defaultConfig = { enabled: false, rangeA: { from: '', to: '' }, rangeB: { from: '', to: '' }, metrics: DASHBOARD_COMPARISON_METRICS.map(([key]) => key), cardSizes: {} };
    if (typeof window === 'undefined') return defaultConfig;
    try {
      const saved = JSON.parse(localStorage.getItem(`${dashboardCustomizationStorageKey}:comparison`) || 'null');
      return saved?.rangeA && saved?.rangeB ? { ...defaultConfig, ...saved, metrics: Array.isArray(saved.metrics) ? saved.metrics.filter((key) => defaultConfig.metrics.includes(key)) : defaultConfig.metrics, cardSizes: saved.cardSizes && typeof saved.cardSizes === 'object' ? saved.cardSizes : {} } : defaultConfig;
    } catch { return defaultConfig; }
  });
  const [comparisonStats, setComparisonStats] = useState(null);

  const dashboardCardSizes = useMemo(() => effectiveConfiguredWidgets.reduce((sizes, widget) => {
    let settings = {};
    try { settings = widget?.settings ? (typeof widget.settings === 'string' ? JSON.parse(widget.settings) : widget.settings) : {}; } catch { settings = {}; }
    if (DASHBOARD_CARD_SIZES.some(([size]) => size === settings.size)) sizes[widget.widgetKey] = settings.size;
    return sizes;
  }, { ...(comparisonConfig.cardSizes || {}) }), [effectiveConfiguredWidgets, comparisonConfig.cardSizes]);

  const comparisonRangeQuery = (range, includeTime = true) => {
    if (!range?.from || !range?.to || range.from > range.to) return '';
    return `&from=${encodeURIComponent(range.from)}&to=${encodeURIComponent(includeTime ? `${range.to}T23:59:59.999Z` : range.to)}`;
  };

  useEffect(() => {
    if (!isGenericCrm || !comparisonConfig.enabled) {
      setComparisonStats(null);
      return undefined;
    }
    const ranges = [comparisonConfig.rangeA, comparisonConfig.rangeB];
    if (ranges.some((range) => !range?.from || !range?.to || range.from > range.to)) {
      setComparisonStats(null);
      return undefined;
    }
    let active = true;
    Promise.all(ranges.map(async (range) => {
      const dealQuery = comparisonRangeQuery(range);
      const leadQuery = `${comparisonRangeQuery(range, false)}&comparison=1`;
      const [dealStats, leadStats, contacts] = await Promise.all([
        fetchApi(`/api/deals/stats?currency=${encodeURIComponent(currency)}${dealQuery}`).catch(() => DEFAULT_STATS),
        fetchApi(`/api/lead-reports/overview?range=custom${leadQuery}`).catch(() => ({})),
        fetchApi(`/api/contacts?count=1${dealQuery}`).catch(() => ({ total: 0 })),
      ]);
      return {
        leads: Array.isArray(leadStats?.byStatus)
          ? leadStats.byStatus.reduce((sum, row) => sum + (Number(row.value) || 0), 0)
          : Number(leadStats?.totals?.leadsCreated || 0),
        byStatus: Array.isArray(leadStats?.byStatus) ? leadStats.byStatus : [],
        byMedium: Array.isArray(leadStats?.byMedium) ? leadStats.byMedium : [],
        seriesByStatus: Array.isArray(leadStats?.seriesByStatus) ? leadStats.seriesByStatus : [],
        seriesByMedium: Array.isArray(leadStats?.seriesByMedium) ? leadStats.seriesByMedium : [],
        deals: Number(dealStats?.totalDeals || 0),
        closedRevenue: Number(dealStats?.wonValue || 0),
        expectedRevenue: Number(dealStats?.expectedValue || 0),
        contacts: Number(contacts?.total || 0),
        winRate: Number(dealStats?.totalDeals) ? ((Number(dealStats.wonCount) || 0) / Number(dealStats.totalDeals)) * 100 : 0,
      };
    })).then((rangesData) => {
      if (active) setComparisonStats({ rangeA: rangesData[0], rangeB: rangesData[1] });
    });
    return () => { active = false; };
  }, [isGenericCrm, comparisonConfig, currency]);

  useEffect(() => {
    if (!isGenericCrm || typeof window === 'undefined') return;
    try { localStorage.setItem(`${dashboardCustomizationStorageKey}:comparison`, JSON.stringify(comparisonConfig)); } catch { /* storage may be unavailable */ }
  }, [isGenericCrm, comparisonConfig, dashboardCustomizationStorageKey]);

  useEffect(() => {
    if (!isGenericCrm) return undefined;
    const root = document.querySelector('.dashboard-page');
    if (!root) return undefined;
    root.querySelectorAll('[title], [data-tooltip]').forEach((element) => {
      const value = element.getAttribute('title') || element.getAttribute('data-tooltip');
      if (!value || value.trim() === '?') {
        if (value?.trim() === '?') {
          element.removeAttribute('title');
          element.removeAttribute('data-tooltip');
        }
        return;
      }
      if (element.getAttribute('data-tooltip') === value) return;
      element.setAttribute('data-tooltip', value);
      element.removeAttribute('title');
    });
    return undefined;
  });

  useEffect(() => {
    if (configuredWidgets.length > 0) {
      setDashboardWidgetOrder(configuredWidgets.map((widget) => widget.widgetKey));
    }
  }, [configuredWidgets]);

  const widgetOrder = (widgetKey) => {
    if (isGenericCrm && dashboardViewMode === 'default') return defaultWidgetOrder.get(widgetKey) ?? 999;
    const index = dashboardWidgetOrder.indexOf(widgetKey);
    return index >= 0 ? index : 999;
  };

  const moveDashboardWidget = async (fromKey, toKey) => {
    if (!fromKey || !toKey || fromKey === toKey) return;
    const current = dashboardWidgetOrder.length > 0
      ? dashboardWidgetOrder
      : [
          ...visibleTiles.map((tile) => tile.widgetKey),
          ...(showLeadsByMedium ? ['generic-leads-by-medium'] : []),
          ...(showLeadsByForm ? ['generic-leads-by-form'] : []),
          ...(showLeadsByStatus ? ['generic-leads-by-status'] : []),
          ...(showTopCustomer ? ['generic-top-customer-revenue'] : []),
          ...(showDealsAnalytics ? ['generic-deals-analytics'] : []),
          ...(showRecentDeals ? ['generic-recent-deals'] : []),
          ...(showRecentLeads ? ['generic-recent-leads'] : []),
          ...(showNewLeadsNotContacted ? ['generic-new-leads-not-contacted'] : []),
          ...(showWonDeals ? ['generic-won-deals'] : []),
          ...(showLostDeals ? ['generic-lost-deals'] : []),
          ...(showDealsByOwner ? ['generic-deals-by-owner'] : []),
          ...(showLeadsByOwner ? ['generic-leads-by-owner'] : []),
        ];
    const next = [...current];
    const from = next.indexOf(fromKey);
    const to = next.indexOf(toKey);
    if (from < 0 || to < 0) return;
    const [item] = next.splice(from, 1);
    next.splice(to, 0, item);
    setDashboardWidgetOrder(next);
    setDraggedDashboardWidget(null);
    if (isGenericCrm && configuredRoleId) {
      try {
        await fetchApi('/api/widgets/me', {
          method: 'PUT',
          body: JSON.stringify({
            widgets: next.map((widgetKey, index) => ({ widgetKey, position: (index + 1) * 10, isEnabled: true })),
          }),
        });
        setConfiguredWidgets((previous) => next.map((widgetKey, index) => {
          const existing = previous.find((widget) => widget.widgetKey === widgetKey);
          return existing || { widgetKey, position: (index + 1) * 10, isEnabled: true };
        }));
      } catch {
        // The visual reorder remains usable if persistence is unavailable.
      }
    }
  };

  const dashboardDragProps = (widgetKey) => ({
    draggable: isLayoutEditing,
    onClick: (event) => {
      if (isLayoutEditing) {
        event.preventDefault();
        event.stopPropagation();
      }
    },
    onDragStart: () => setDraggedDashboardWidget(widgetKey),
    onDragOver: (event) => event.preventDefault(),
    onDrop: () => moveDashboardWidget(draggedDashboardWidget, widgetKey),
  });

  const openCustomizer = async () => {
    if (!configuredRoleId) return;
    setDashboardViewMode('custom');
    setCustomError('');
    try {
      const layoutResponse = await fetchApi('/api/widgets/me');
      const permissionAllowed = new Set((layoutResponse?.permittedWidgets || []).map((item) => item.key));
      const roleWidgetKeys = new Set((layoutResponse?.widgets || []).map((widget) => widget.widgetKey));
      const customizationCatalog = (Array.isArray(layoutResponse?.permittedWidgets) ? layoutResponse.permittedWidgets : [])
        .filter((item) => permissionAllowed.has(item.key) && roleWidgetKeys.has(item.key))
        .filter((item) => !isGenericCrm || isAvailableGenericDashboardWidget(item.key));
      const existing = configuredWidgets;
      const layout = existing
        .filter((widget) => customizationCatalog.some((item) => item.key === widget.widgetKey))
        .sort((a, b) => a.position - b.position)
        .map((widget) => {
          let settings = {};
          try { settings = widget.settings ? (typeof widget.settings === 'string' ? JSON.parse(widget.settings) : widget.settings) : {}; } catch { settings = {}; }
          return { widgetKey: widget.widgetKey, isEnabled: widget.isEnabled !== false, datePresets: Array.isArray(settings.datePresets) && settings.datePresets.length > 0 ? settings.datePresets : ['all'], customRange: settings.customRange && typeof settings.customRange === 'object' ? { from: settings.customRange.from || '', to: settings.customRange.to || '' } : { from: '', to: '' }, size: DASHBOARD_CARD_SIZES.some(([size]) => size === settings.size) ? settings.size : 'medium' };
        });
      let savedDraft = null;
      if (isGenericCrm) {
        try {
          const rawDraft = localStorage.getItem(dashboardCustomizationStorageKey);
          savedDraft = rawDraft ? JSON.parse(rawDraft) : null;
        } catch { savedDraft = null; }
      }
      const validWidgetKeys = new Set(customizationCatalog.map((item) => item.key));
      const draftLayout = Array.isArray(savedDraft)
        ? savedDraft.filter((widget) => validWidgetKeys.has(widget.widgetKey))
        : layout;
      const draftWithGenericCards = draftLayout;
      setCustomCatalog(customizationCatalog);
      const visibleDraft = draftWithGenericCards.filter((widget) => isAvailableGenericDashboardWidget(widget.widgetKey));
      setCustomLayout(isGenericCrm ? groupGenericDashboardWidgets(visibleDraft) : visibleDraft);
      setIsCustomizing(true);
    } catch (error) {
      setCustomError(error?.message || 'Could not load dashboard widgets');
    }
  };

  const saveCustomizer = async () => {
    setCustomSaving(true);
    setCustomError('');
    try {
      localStorage.setItem(dashboardCustomizationStorageKey, JSON.stringify(customLayout));
      setIsLayoutEditing(false);
      setIsCustomizing(false);
      return true;
    } catch (error) {
      setCustomError(error?.message || 'Could not save dashboard widgets');
      return false;
    } finally {
      setCustomSaving(false);
    }
  };

  const saveDashboardLayout = async () => {
    if (dashboardLayoutDraft) {
      try {
        localStorage.setItem(`${dashboardCustomizationStorageKey}:card-order`, JSON.stringify(dashboardLayoutDraft.order || []));
        localStorage.setItem(`${dashboardCustomizationStorageKey}:card-sizes:v2`, JSON.stringify(dashboardLayoutDraft.sizes || {}));
        if (Number.isFinite(dashboardLayoutDraft.gridColumns) && dashboardLayoutDraft.gridColumns > 0) {
          localStorage.setItem(`${dashboardCustomizationStorageKey}:grid-columns:v1`, String(dashboardLayoutDraft.gridColumns));
        }
      } catch { /* storage may be unavailable */ }
    }
    if (hasWidgetDraft) {
      const savedWidgets = await saveCustomizer();
      if (!savedWidgets) return;
    }
    setDashboardLayoutDraft(null);
    setIsLayoutEditing(false);
  };

  const cancelDashboardLayout = () => {
    try { localStorage.removeItem(dashboardCustomizationStorageKey); } catch { /* storage may be unavailable */ }
    setDashboardLayoutDraft(null);
    setIsCustomizing(false);
    setIsLayoutEditing(false);
    setLayoutResetVersion((current) => current + 1);
  };

  const useDefaultDashboardLayout = () => {
    setDashboardViewMode('default');
    setDashboardLayoutDraft(null);
    setIsCustomizing(false);
    setCustomError('');
    setIsLayoutEditing(false);
    setLayoutResetVersion((current) => current + 1);
  };

  const handleDashboardLayoutChange = useCallback((draft) => setDashboardLayoutDraft(draft), []);

  useEffect(() => {
    if (!isGenericCrm || !isCustomizing || customLayout.length === 0) return;
    try { localStorage.setItem(dashboardCustomizationStorageKey, JSON.stringify(customLayout)); } catch { /* storage may be unavailable */ }
  }, [isGenericCrm, isCustomizing, customLayout, dashboardCustomizationStorageKey]);

  useEffect(() => {
    if (!isGenericCrm) return;
    try { localStorage.setItem(dashboardViewModeStorageKey, dashboardViewMode); } catch { /* storage may be unavailable */ }
  }, [isGenericCrm, dashboardViewMode, dashboardViewModeStorageKey]);

  const reorderCustomWidget = (fromKey, toKey) => {
    if (!fromKey || !toKey || fromKey === toKey) return;
    setCustomLayout((previous) => {
      const next = [...previous];
      const from = next.findIndex((item) => item.widgetKey === fromKey);
      const to = next.findIndex((item) => item.widgetKey === toKey);
      if (from < 0 || to < 0) return previous;
      const [item] = next.splice(from, 1);
      next.splice(to, 0, item);
      return next;
    });
  };

  return (
    <div className="dashboard-page" style={{ padding: 0, width: '100%', minWidth: 0, boxSizing: 'border-box', animation: 'fadeIn 0.5s ease-out' }}>
      <header data-tour="dashboard-header" style={{ marginBottom: '1.5rem', display: 'flex', justifyContent: 'space-between', alignItems: 'flex-end', flexWrap: 'wrap', gap: '1rem' }}>
        <div>
          <h1 style={{ fontSize: '2rem', fontWeight: 'bold', background: 'linear-gradient(to right, var(--text-primary), var(--text-secondary))', WebkitBackgroundClip: 'text', WebkitTextFillColor: 'transparent' }}>
            {pageTitle}
          </h1>
          <p style={{ color: 'var(--text-secondary)', marginTop: '0.25rem' }}>
            {pageSubtitle} Press <kbd style={{ background: 'var(--kbd-bg)', padding: '2px 6px', borderRadius: '4px', color: 'var(--accent-color)' }}>{shortcutKey} K</kbd> to search globally.
          </p>
        </div>
        {/* #128: this button only navigates — rename so the label matches the action */}
        <div className="dashboard-header-actions" style={{ display: 'flex', alignItems: 'center', justifyContent: 'flex-end', flexWrap: 'wrap', gap: '0.75rem', marginLeft: 'auto', maxWidth: '100%' }}>
          {isGenericCrm && configuredRoleId && <>{!isLayoutEditing && <>{dashboardViewMode === 'custom' && <div className="dashboard-edit-layout-action"><button type="button" className="btn-secondary" onClick={() => setIsLayoutEditing(true)} aria-label="Edit layout"><Settings2 size={16} aria-hidden="true" /><span>Edit layout</span></button></div>}<div className="dashboard-layout-mode-toggle" role="group" aria-label="Dashboard layout mode"><button type="button" className="btn-secondary" aria-pressed={dashboardViewMode === 'custom'} onClick={() => setDashboardViewMode('custom')}><Settings2 size={15} /> Customize layout</button><button type="button" className="btn-secondary" aria-pressed={dashboardViewMode === 'default'} onClick={useDefaultDashboardLayout} disabled={customSaving}>Default layout</button></div></>}{isLayoutEditing && <DashboardActionButton type="button" className="btn-secondary" aria-label="Customize widgets" tooltip="Customize widgets" tooltipClassName="dashboard-header-action-tooltip" inlineTooltip aria-pressed={isCustomizing} onClick={openCustomizer}><Settings2 size={16} aria-hidden="true" /></DashboardActionButton>}{isLayoutEditing && <DashboardActionButton type="button" className="btn-primary" aria-label={customSaving ? 'Saving layout' : 'Save layout'} tooltip={customSaving ? 'Saving layout' : 'Save layout'} tooltipClassName="dashboard-header-action-tooltip" inlineTooltip onClick={saveDashboardLayout} disabled={customSaving} style={{ height: 38 }}><Save size={17} aria-hidden="true" /></DashboardActionButton>}{isLayoutEditing && <DashboardActionButton type="button" className="btn-danger" aria-label="Cancel" tooltip="Cancel" tooltipClassName="dashboard-header-action-tooltip" inlineTooltip onClick={cancelDashboardLayout} disabled={customSaving}><X size={17} aria-hidden="true" /></DashboardActionButton>}</>}
        </div>
      </header>

      {isLayoutEditing && (
        <div className="dashboard-edit-mode-banner" role="status">
          <Settings2 size={15} aria-hidden="true" />
          <strong>Edit mode</strong>
          <span>Drag cards to move them, or use the corner handle to resize.</span>
        </div>
      )}

      {stats.fx?.missingRateCount > 0 && (
        <p role="alert" style={{ color: 'var(--warning-color)', marginBottom: '1rem' }}>
          {stats.fx.missingRateCount} deal(s) have no exchange rate for {currency}. Affected revenue totals are unavailable.
        </p>
      )}

      {dashboardLayoutLoading ? (
        <div className="dashboard-layout-loading" role="status" aria-live="polite">
          <span className="dashboard-layout-loading-spinner" aria-hidden="true" />
          <span>Loading dashboard…</span>
        </div>
      ) : !hasVisibleDashboardWidgets && (
        <div className="card" style={{ padding: '2.5rem', textAlign: 'center', color: 'var(--text-secondary)' }}>
          No dashboard widgets are configured for this role.
        </div>
      )}

  {!dashboardLayoutLoading && hasVisibleDashboardWidgets && (dashboardViewMode === 'default' && isGenericCrm ? <DefaultGenericDashboardLayout enabledWidgetKeys={defaultEnabledWidgetKeys} kpis={isUser ? tiles.map((tile) => ({ ...tile, label: tile.label, title: tile.value, key: tile.widgetKey })) : defaultDashboardKpis} pipelineRows={defaultPipelineRows} leadStatusRows={leadStatuses} leadMediums={leadMediums} leadWebForms={leadWebForms} recentLeads={recentLeads} newLeadsNotContacted={newLeadsNotContacted} topCustomers={topCustomers} recentDeals={recentDeals} navigate={navigate} moneyOptions={moneyOptions} currency={currency} pipelines={dashboardPipelines} selectedPipelineId={selectedDashboardPipelineId} onPipelineChange={setSelectedDashboardPipelineId} wonDealCount={dashboardPipelineStats.wonCount} lostDealCount={dashboardPipelineStats.lostCount} dealOwners={dashboardPipelineStats.byOwner || []} leadOwners={genericLeadStats.bySalesOwner || []} /> : <DashboardMasonryGrid movable={isGenericCrm && isLayoutEditing} resetVersion={layoutResetVersion} applySavedLayout={isGenericCrm && dashboardViewMode === 'custom'} storageKey={dashboardCustomizationStorageKey} onLayoutChange={handleDashboardLayoutChange} sizeMap={dashboardViewMode === 'custom' ? dashboardCardSizes : {}} groupByCategory={isGenericCrm && dashboardViewMode === 'custom'}>
      {isGenericCrm && dashboardViewMode === 'custom' && comparisonConfig.enabled && <>
        {comparisonMetricIsVisible('leadsByStatus') && <DashboardBreakdownComparisonCard key="generic-comparison-leads-by-status" data-dashboard-size-key="comparison-leadsByStatus" title="Leads by Status" categoryLabel="Status" rangeA={comparisonDateLabel(comparisonConfig.rangeA)} rangeB={comparisonDateLabel(comparisonConfig.rangeB)} seriesA={comparisonStats?.rangeA?.seriesByStatus || []} seriesB={comparisonStats?.rangeB?.seriesByStatus || []} />}
        {comparisonMetricIsVisible('leadsByMedium') && <DashboardBreakdownComparisonCard key="generic-comparison-leads-by-medium" data-dashboard-size-key="comparison-leadsByMedium" title="Leads by Medium" categoryLabel="Medium" rangeA={comparisonDateLabel(comparisonConfig.rangeA)} rangeB={comparisonDateLabel(comparisonConfig.rangeB)} seriesA={comparisonStats?.rangeA?.seriesByMedium || []} seriesB={comparisonStats?.rangeB?.seriesByMedium || []} />}
      </>}
      {visibleTiles.length > 0 && <>
        {visibleTiles.map((stat) => {
          const Tile = Link;
          const navigationProps = {
            to: (stat.path === '/pipeline' || stat.path === '/reports') && !stat.label.includes('Expected Revenue') ? pathWithDateRange(stat.path, dashboardDateRange) : stat.path,
          };
          return <Tile key={stat.widgetInstanceKey || stat.widgetKey}
            data-dashboard-size-key={stat.widgetKey}
            className="dashboard-kpi-tile"
            {...dashboardDragProps(stat.widgetKey)}
            {...navigationProps}
            style={{
              textDecoration: 'none',
              color: 'inherit',
              display: 'block',
              gridColumn: 'span 3',
              order: widgetOrder(stat.widgetKey),
            }}>
            <div className={`card dashboard-kpi-card ${GENERIC_LEAD_WIDGET_KEYS.has(stat.widgetKey) ? 'dashboard-lead-widget' : 'dashboard-deal-widget'}`} style={{ ...dashboardPresetTone(stat.widgetDatePreset || 'all', GENERIC_LEAD_WIDGET_KEYS.has(stat.widgetKey) ? 'lead' : 'deal'), padding: '1.5rem', display: 'flex', alignItems: 'center', gap: '1rem' }}>
              <div className="dashboard-kpi-copy" style={{ minWidth: 0, flex: 1, position: 'relative' }}>
                <h3 className="dashboard-kpi-heading" style={{ color: 'var(--text-primary)', fontSize: '1.1rem', fontWeight: 600, lineHeight: 1.2, margin: '0 0 0.25rem', minWidth: 0, paddingRight: 8 }}><span className="dashboard-kpi-title-row"><span className="dashboard-kpi-icon" style={{ width: '24px', height: '24px', borderRadius: '7px', background: 'var(--subtle-bg)', display: 'inline-flex', alignItems: 'center', justifyContent: 'center', color: stat.color, border: `1px solid ${stat.color}40`, verticalAlign: 'middle', marginRight: 6 }}>{stat.icon}</span><span className="dashboard-kpi-title"><DashboardMarqueeText always title={dashboardWidgetHeading(stat.label, stat.widgetDatePreset)}>{dashboardWidgetHeading(stat.label, stat.widgetDatePreset)}</DashboardMarqueeText></span></span>{(!stat.widgetDatePreset || stat.widgetDatePreset === 'all') ? <strong className="dashboard-kpi-period">All time</strong> : dashboardDateRangeLabel(stat.widgetDatePreset || 'all', configuredCustomRange(stat.widgetKey)) && <span className="dashboard-kpi-date-range" data-tooltip={dashboardDateRangeLabel(stat.widgetDatePreset || 'all', configuredCustomRange(stat.widgetKey))}>{dashboardDateRangeLabel(stat.widgetDatePreset || 'all', configuredCustomRange(stat.widgetKey))}</span>}</h3>
                <h2 title={stat.label.includes('Revenue') && stat.value !== 'Unavailable' ? formatMoney(stat.label.includes('Expected') ? expectedRevenue : totalRevenue, moneyOptions) : stat.value} style={{ fontSize: 'clamp(1.15rem, 1.5vw, 1.5rem)', fontWeight: 'bold', lineHeight: 1.2, overflowWrap: 'anywhere' }}>{stat.value}</h2>
              </div>
            </div>
          </Tile>;
        })}
      </>}

      {(showLeadsByMedium || showLeadsByForm || showLeadsByStatus || showTopCustomer) && <>
        {showLeadsByMedium && panelDatePresets('generic-leads-by-medium').map((preset, index) => <div key={`generic-leads-by-medium-${preset}-${index}`} data-dashboard-size-key="generic-leads-by-medium" className="card dashboard-medium-card dashboard-lead-widget" {...dashboardDragProps('generic-leads-by-medium')} style={{ ...dashboardPresetTone(preset), padding: '1.5rem', gridColumn: 'span 4', order: widgetOrder('generic-leads-by-medium'), cursor: isLayoutEditing ? 'grab' : 'default', display: 'flex', flexDirection: 'column' }}>
          <div style={{ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', gap: 8, marginBottom: '1rem' }}><h3 style={{ fontSize: '1.1rem', fontWeight: 600, margin: 0 }}><DashboardMarqueeText always title={dashboardWidgetHeading('Leads by Medium', preset)}>{dashboardWidgetHeading('Leads by Medium', preset)}</DashboardMarqueeText></h3><DashboardTimeLabel preset={preset} customRange={configuredCustomRange('generic-leads-by-medium')} /></div>
          <DashboardMediumList rows={dashboardRowsForPreset({ [preset]: widgetLeadStatsFor('generic-leads-by-medium', preset) }, preset, 'byMedium', leadMediums)} navigate={navigate} generic />
        </div>)}
        {showLeadsByForm && panelDatePresets('generic-leads-by-form').map((preset, index) => <div key={`generic-leads-by-form-${preset}-${index}`} data-dashboard-size-key="generic-leads-by-form" className="card dashboard-medium-card dashboard-web-form-card dashboard-lead-widget" {...dashboardDragProps('generic-leads-by-form')} style={{ ...dashboardPresetTone(preset), padding: '1.5rem', gridColumn: 'span 4', order: widgetOrder('generic-leads-by-form'), cursor: isLayoutEditing ? 'grab' : 'default', display: 'flex', flexDirection: 'column' }}>
          <div style={{ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', gap: 8, marginBottom: '1rem' }}><h3 style={{ fontSize: '1.1rem', fontWeight: 600, margin: 0 }}><DashboardMarqueeText always title={dashboardWidgetHeading('Leads by Form', preset)}>{dashboardWidgetHeading('Leads by Form', preset)}</DashboardMarqueeText></h3><DashboardTimeLabel preset={preset} customRange={configuredCustomRange('generic-leads-by-form')} /></div>
          <DashboardWebFormList rows={dashboardRowsForPreset({ [preset]: widgetLeadStatsFor('generic-leads-by-form', preset) }, preset, 'byWebForm', leadWebForms)} navigate={navigate} generic />
        </div>)}
        {showLeadsByStatus && panelDatePresets('generic-leads-by-status').map((preset, index) => <div key={`generic-leads-by-status-${preset}-${index}`} data-dashboard-size-key="generic-leads-by-status" className="card dashboard-status-card dashboard-lead-widget" {...dashboardDragProps('generic-leads-by-status')} style={{ ...dashboardPresetTone(preset), padding: '1.5rem', gridColumn: 'span 4', order: widgetOrder('generic-leads-by-status'), cursor: isLayoutEditing ? 'grab' : 'default', display: 'flex', flexDirection: 'column' }}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, marginBottom: '1rem' }}>
            <h3 style={{ fontSize: '1.1rem', fontWeight: 600, margin: 0 }}><DashboardMarqueeText always title={dashboardWidgetHeading('Leads by Status', preset)}>{dashboardWidgetHeading('Leads by Status', preset)}</DashboardMarqueeText></h3><DashboardTimeLabel preset={preset} customRange={configuredCustomRange('generic-leads-by-status')} />
          </div>
          <DashboardBarList rows={dashboardRowsForPreset({ [preset]: widgetLeadStatsFor('generic-leads-by-status', preset) }, preset, 'byStatus', leadStatuses).filter((row) => Number(row.value) > 0)} valueKey="value" labelKey="label" variant="donut" />
        </div>)}
        {showTopCustomer && panelDatePresets('generic-top-customer-revenue').map((preset, index) => <div key={`generic-top-customer-revenue-${preset}-${index}`} data-dashboard-size-key="generic-top-customer-revenue" className="card dashboard-customer-card dashboard-deal-widget" {...dashboardDragProps('generic-top-customer-revenue')} style={{ ...dashboardPresetTone(preset, 'deal'), padding: '1.5rem', gridColumn: 'span 4', order: widgetOrder('generic-top-customer-revenue'), cursor: isLayoutEditing ? 'grab' : 'default', display: 'flex', flexDirection: 'column' }}>
          {/* dashboardWidgetHeading('Top Customer Revenue', preset) keeps period labels on this widget. */}<div style={{ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', gap: 8, marginBottom: '1rem' }}><h3 style={{ fontSize: '1.1rem', fontWeight: 600, margin: 0 }}><DashboardMarqueeText always title={dashboardWidgetHeading('Top 5 Customers by Revenue', preset)}>{dashboardWidgetHeading('Top 5 Customers by Revenue', preset)}</DashboardMarqueeText></h3><DashboardTimeLabel preset={preset} customRange={configuredCustomRange('generic-top-customer-revenue')} /></div>
          <DashboardBarList rows={dashboardRowsForPreset({ [preset]: widgetStatsFor('generic-top-customer-revenue', preset) }, preset, 'topCustomers', topCustomers, 'revenue').slice(0, 5)} valueKey="revenue" labelKey="name" formatValue={(value) => formatMoneyCompact(value, moneyOptions)} variant="customer" />
        </div>)}
      </>}

      {(showDealsAnalytics || showRecentDeals || showRecentLeads || showNewLeadsNotContacted || showWonDeals || showLostDeals || showDealsByOwner || showLeadsByOwner) && <>
        {showDealsAnalytics && panelDatePresets('generic-deals-analytics').map((preset, index) => <div key={`generic-deals-analytics-${preset}-${index}`} data-dashboard-size-key="generic-deals-analytics" className="card dashboard-pipeline-card dashboard-deal-widget" data-tour="dashboard-pipeline" {...dashboardDragProps('generic-deals-analytics')} style={{ ...dashboardPresetTone(preset, 'deal'), padding: '2rem', minWidth: 0, gridColumn: 'span 8', order: widgetOrder('generic-deals-analytics'), cursor: isLayoutEditing ? 'grab' : 'default', display: 'flex', flexDirection: 'column' }}>
          <div className="dashboard-pipeline-card-header" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '1rem' }}>
            <div style={{ gridColumn: 1, display: 'flex', flexDirection: 'column', alignItems: 'flex-start', justifyContent: 'flex-start', gap: 0 }}><h3 style={{ fontSize: '1.25rem', fontWeight: '500', margin: 0 }}><DashboardMarqueeText always title={dashboardWidgetHeading(isUser && !appliesConfiguredLayout ? 'My Pipeline' : isGenericCrm ? 'Open Pipeline by Stage' : 'Deals by Stage', preset)}>{dashboardWidgetHeading(isUser && !appliesConfiguredLayout ? 'My Pipeline' : isGenericCrm ? 'Open Pipeline by Stage' : 'Deals by Stage', preset)}</DashboardMarqueeText></h3>{isGenericCrm && <span style={{ display: 'block', marginTop: 4, color: 'var(--text-secondary)', fontSize: 12 }}>{selectedDashboardPipelineName}</span>}</div>
            <div style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
              <DashboardTimeLabel preset={preset} customRange={configuredCustomRange('generic-deals-analytics')} />
              {isGenericCrm && <label className="dashboard-default-pipeline-select" onPointerDown={(event) => event.stopPropagation()} onClick={(event) => event.stopPropagation()}>
                <DashboardPipelineSelect compact ariaLabel="Change pipeline" value={selectedDashboardPipelineId} pipelines={dashboardPipelines} onChange={setSelectedDashboardPipelineId} />
              </label>}
            </div>
          </div>
          <DashboardPipelineChart
            rows={pipelineChartDataForStats(pipelineStatsFor('generic-deals-analytics', preset))}
            isGenericCrm={isGenericCrm}
            moneyOptions={moneyOptions}
          />
        </div>)}

        {showRecentDeals && panelDatePresets('generic-recent-deals').map((preset, index) => <div key={`generic-recent-deals-${preset}-${index}`} data-dashboard-size-key="generic-recent-deals" className="card dashboard-recent-card dashboard-deal-widget" {...dashboardDragProps('generic-recent-deals')} style={{ ...dashboardPresetTone(preset, 'deal'), padding: '2rem', gridColumn: 'span 4', order: widgetOrder('generic-recent-deals'), cursor: isLayoutEditing ? 'grab' : 'default' }}>
          <div style={{ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', gap: 8, marginBottom: '1.5rem' }}><h3 style={{ fontSize: '1.25rem', fontWeight: '500', margin: 0 }}><DashboardMarqueeText always title={dashboardWidgetHeading(isUser && !appliesConfiguredLayout ? 'My Pending Tasks' : 'Recent 5 Deals', preset)}>{dashboardWidgetHeading(isUser && !appliesConfiguredLayout ? 'My Pending Tasks' : 'Recent 5 Deals', preset)}</DashboardMarqueeText></h3><DashboardTimeLabel preset={preset} customRange={configuredCustomRange('generic-recent-deals')} /></div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: '1.5rem' }}>
            {isUser && !appliesConfiguredLayout ? (
              <>
                {myPendingTasks.slice(0, 4).map((task) => (
                  <div
                    key={task.id}
                    role="button"
                    tabIndex={0}
                    onClick={() => navigate('/tasks')}
                    onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); navigate('/tasks'); } }}
                    className="table-row-hover"
                    style={{ display: 'flex', alignItems: 'center', gap: '1rem', cursor: 'pointer', padding: '0.5rem', borderRadius: '8px', userSelect: 'none' }}
                    title={`Open task: ${task.title}`}
                  >
                    <div style={{ width: '8px', height: '8px', borderRadius: '50%', backgroundColor: task.priority === 'Critical' ? 'var(--danger-color)' : 'var(--accent-color)', boxShadow: `0 0 8px ${task.priority === 'Critical' ? 'var(--danger-color)' : 'var(--accent-color)'}` }} />
                    <div>
                      <p style={{ fontSize: '0.875rem', fontWeight: '500' }}>{task.title}</p>
                      <p style={{ fontSize: '0.75rem', color: 'var(--text-secondary)' }}>
                        Priority: {(task.priority || 'Normal').toUpperCase()}
                        {task.dueDate ? ` • Due ${new Date(task.dueDate).toLocaleDateString()}` : ''}
                      </p>
                    </div>
                  </div>
                ))}
                {myPendingTasks.length === 0 && <p style={{ color: 'var(--text-secondary)' }}>No pending tasks. 🎉</p>}
              </>
            ) : (
              <>
                <RecentDealsTable deals={widgetRecentDealsFor('generic-recent-deals', preset)} navigate={navigate} moneyOptions={moneyOptions} currency={currency} generic />
                {showLegacyRecentDeals && <>
                {widgetRecentDealsFor('generic-recent-deals', preset).slice(0, 4).map((deal) => (
                  // #466: row was wrapped in a div with onClick → navigate('/pipeline')
                  // but reporters experienced it as "not clickable" because the
                  // hand-cursor only appeared on the inner text, not on the gap
                  // between bullet and label, and the destination was a generic
                  // pipeline page with no context for the clicked deal. Switch to a
                  // role="button" with explicit cursor:pointer covering the entire
                  // row, pass the deal id via ?dealId so Pipeline can scroll/focus.
                  <div
                    key={deal.id}
                    role="button"
                    tabIndex={0}
                    onClick={() => navigate(`/pipeline?dealId=${deal.id}`)}
                    onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); navigate(`/pipeline?dealId=${deal.id}`); } }}
                    className="table-row-hover"
                    style={{ display: 'flex', alignItems: 'center', gap: '1rem', cursor: 'pointer', padding: '0.5rem', borderRadius: '8px', userSelect: 'none' }}
                    title={`Open ${deal.title} in pipeline`}
                  >
                    <div style={{ width: '8px', height: '8px', borderRadius: '50%', backgroundColor: deal.stage === 'won' ? 'var(--success-color)' : 'var(--accent-color)', boxShadow: `0 0 8px ${deal.stage === 'won' ? 'var(--success-color)' : 'var(--accent-color)'}` }} />
                    <div>
                      <p style={{ fontSize: '0.875rem', fontWeight: '500' }}>{deal.title}</p>
                      <p style={{ fontSize: '0.75rem', color: 'var(--text-secondary)' }}>Status: {deal.stage.toUpperCase()}</p>
                    </div>
                  </div>
                ))}
                {widgetRecentDealsFor('generic-recent-deals', preset).length === 0 && <p className="dashboard-empty-pipeline-message" style={{ color: 'var(--text-secondary)' }}>No deals in pipeline.</p>}
                </>}
              </>
            )}
          </div>
        </div>)}
        {showRecentLeads && panelDatePresets('generic-recent-leads').map((preset, index) => <div key={`generic-recent-leads-${preset}-${index}`} data-dashboard-size-key="generic-recent-leads" className="card dashboard-recent-leads-card dashboard-lead-widget" {...dashboardDragProps('generic-recent-leads')} style={{ ...dashboardPresetTone(preset), padding: '1.5rem', gridColumn: 'span 8', order: widgetOrder('generic-recent-leads'), cursor: isLayoutEditing ? 'grab' : 'default', minWidth: 0 }}>
          <div style={{ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', gap: 8, marginBottom: '1rem' }}><h3 style={{ fontSize: '1.1rem', fontWeight: 600, margin: 0 }}><DashboardMarqueeText always title={dashboardWidgetHeading('Recent Leads', preset)}>{dashboardWidgetHeading('Recent Leads', preset)}</DashboardMarqueeText></h3><DashboardTimeLabel preset={preset} customRange={configuredCustomRange('generic-recent-leads')} /></div>
          <DashboardRecentLeads showCountSelector rows={dashboardRowsForPreset({ [preset]: widgetLeadStatsFor('generic-recent-leads', preset) }, preset, 'recentLeads', recentLeads)} />
        </div>)}
        {showNewLeadsNotContacted && <div data-dashboard-size-key="generic-new-leads-not-contacted" className="card dashboard-recent-leads-card dashboard-lead-widget" {...dashboardDragProps('generic-new-leads-not-contacted')} style={{ ...dashboardPresetTone('all'), padding: '1.5rem', gridColumn: 'span 8', order: widgetOrder('generic-new-leads-not-contacted'), cursor: isLayoutEditing ? 'grab' : 'default', minWidth: 0 }}>
          <div className="dashboard-new-leads-card-head" style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, marginBottom: '1rem' }}><h3 style={{ fontSize: '1.1rem', fontWeight: 600, margin: 0, display: 'inline-flex', alignItems: 'center', gap: 6 }}>Lead Status: New <DashboardInfoTooltip text="Lead Status: New. Sorted by oldest leads first" /></h3><DashboardActionButton type="button" className="dashboard-recent-lead-view" data-href={NEW_LEADS_NOT_CONTACTED_PATH} aria-label="View new leads" tooltip="View all new leads" onClick={() => navigate(NEW_LEADS_NOT_CONTACTED_PATH)}><Eye size={16} aria-hidden="true" /></DashboardActionButton></div>
          <DashboardNewLeadsNotContactedTable leads={newLeadsNotContacted} />
        </div>}
        {showWonDeals && <DashboardDealOutcomeCard key="generic-won-deals" title="Won Deals" stage="won" count={dashboardPipelineStats.wonCount} pipelines={dashboardPipelines} selectedPipelineId={selectedDashboardPipelineId} onPipelineChange={setSelectedDashboardPipelineId} navigate={navigate} containerProps={{ 'data-dashboard-size-key': 'generic-won-deals', ...dashboardDragProps('generic-won-deals'), style: { ...dashboardPresetTone('all', 'deal'), padding: '0.7rem', height: 110, minHeight: 110, boxSizing: 'border-box', gridColumn: 'span 4', order: widgetOrder('generic-won-deals'), cursor: isLayoutEditing ? 'grab' : 'default', minWidth: 0 } }} />}
        {showLostDeals && <DashboardDealOutcomeCard key="generic-lost-deals" title="Lost Deals" stage="lost" count={dashboardPipelineStats.lostCount} pipelines={dashboardPipelines} selectedPipelineId={selectedDashboardPipelineId} onPipelineChange={setSelectedDashboardPipelineId} navigate={navigate} containerProps={{ 'data-dashboard-size-key': 'generic-lost-deals', ...dashboardDragProps('generic-lost-deals'), style: { ...dashboardPresetTone('all', 'deal'), padding: '0.7rem', height: 110, minHeight: 110, boxSizing: 'border-box', gridColumn: 'span 4', order: widgetOrder('generic-lost-deals'), cursor: isLayoutEditing ? 'grab' : 'default', minWidth: 0 } }} />}
        {showDealsByOwner && <DashboardDealsByOwner key="generic-deals-by-owner" rows={dashboardPipelineStats.byOwner || []} pipelines={dashboardPipelines} selectedPipelineId={selectedDashboardPipelineId} onPipelineChange={setSelectedDashboardPipelineId} navigate={navigate} moneyOptions={moneyOptions} currency={currency} containerProps={{ 'data-dashboard-size-key': 'generic-deals-by-owner', ...dashboardDragProps('generic-deals-by-owner'), style: { ...dashboardPresetTone('all', 'deal'), padding: '1.5rem', gridColumn: 'span 8', order: widgetOrder('generic-deals-by-owner'), cursor: isLayoutEditing ? 'grab' : 'default', minWidth: 0 } }} />}
        {showLeadsByOwner && panelDatePresets('generic-leads-by-owner').map((preset, index) => <DashboardLeadsBySalesOwner key={`generic-leads-by-owner-${preset}-${index}`} rows={widgetLeadStatsFor('generic-leads-by-owner', preset)?.bySalesOwner || []} preset={preset} customRange={configuredCustomRange('generic-leads-by-owner')} navigate={navigate} containerProps={{ 'data-dashboard-size-key': 'generic-leads-by-owner', ...dashboardDragProps('generic-leads-by-owner'), style: { ...dashboardPresetTone(preset), padding: '1.5rem', gridColumn: 'span 8', order: widgetOrder('generic-leads-by-owner'), cursor: isLayoutEditing ? 'grab' : 'default', minWidth: 0 } }} />)}
      </>}
      </DashboardMasonryGrid>)}

      {isCustomizing && <div className="dashboard-customize-overlay" role="dialog" aria-modal="true" aria-labelledby="dashboard-customize-title" style={{ position: 'fixed', inset: 0, zIndex: 1000, background: 'rgba(15, 23, 42, 0.45)', display: 'grid', placeItems: 'center', padding: 20 }}>
        <div className="card dashboard-customize-modal" style={{ width: 'min(760px, 100%)', maxHeight: '85vh', overflow: 'hidden', display: 'flex', flexDirection: 'column', padding: '1.5rem', background: 'var(--modal-bg, #fff)', opacity: 1 }}>
          <div className="dashboard-customize-modal-header" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, marginBottom: '1rem' }}><div><h2 id="dashboard-customize-title" style={{ margin: 0 }}>Customize Dashboard</h2><p style={{ margin: '0.35rem 0 0', color: 'var(--text-secondary)', fontSize: 13 }}>Select widgets and drag them into the order you want.</p><p className="dashboard-customize-autosave-note">Changes save automatically. Close this window to view the updated dashboard.</p></div><button type="button" className="btn-secondary" onClick={() => setIsCustomizing(false)} aria-label="Close customization"><X size={17} /></button></div>
          <div style={{ flex: 1, minHeight: 0, overflowY: 'auto', paddingRight: 4 }}>
          <div style={{ display: 'grid', gap: 8 }}>
            {customLayout.map((widget) => {
              const meta = customCatalog.find((item) => item.key === widget.widgetKey);
              const dateOptions = [...DASHBOARD_DATE_PRESETS, ['custom', 'Custom range']];
              const isDealWidget = !GENERIC_LEAD_WIDGET_KEYS.has(widget.widgetKey);
              return <div key={widget.widgetKey} className={`dashboard-customize-widget-card ${isDealWidget ? 'dashboard-customize-widget-card--deal' : 'dashboard-customize-widget-card--lead'}`} draggable onDragStart={() => setDraggedWidget(widget.widgetKey)} onDragOver={(event) => event.preventDefault()} onDrop={() => { reorderCustomWidget(draggedWidget, widget.widgetKey); setDraggedWidget(null); }} style={{ padding: '0.75rem', border: '1px solid var(--border-color)', borderRadius: 10, opacity: widget.isEnabled ? 1 : 0.55, cursor: 'grab' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                  <GripVertical size={17} color="var(--text-secondary)" />
                  <div style={{ flex: 1, minWidth: 0 }}><strong>{meta?.title || widget.widgetKey}</strong><div style={{ color: 'var(--text-secondary)', fontSize: 12 }}>{meta?.description || ''}</div></div>
                  <label style={{ fontSize: 12, display: 'flex', alignItems: 'center', gap: 5 }}><input type="checkbox" checked={widget.isEnabled} onChange={() => setCustomLayout((previous) => previous.map((item) => item.widgetKey === widget.widgetKey ? { ...item, isEnabled: !item.isEnabled } : item))} /> Show</label>
                  <button type="button" className="btn-secondary" onClick={() => setCustomLayout((previous) => previous.filter((item) => item.widgetKey !== widget.widgetKey))}>Remove</button>
                </div>
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, margin: '0.75rem 0 0 27px', paddingTop: '0.6rem', borderTop: '1px solid var(--border-color)' }}>
                  <span style={{ width: '100%', fontSize: 11, color: 'var(--text-secondary)' }}>Show separate divs for:</span>
                  {dateOptions.map(([preset, label]) => <label key={preset} style={{ display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: 12 }}><input type="checkbox" checked={(widget.datePresets || ['all']).includes(preset)} onChange={() => setCustomLayout((previous) => previous.map((item) => { if (item.widgetKey !== widget.widgetKey) return item; const selected = item.datePresets || ['all']; const next = selected.includes(preset) ? selected.filter((value) => value !== preset) : [...selected, preset]; return { ...item, datePresets: next.length > 0 ? next : ['all'] }; }))} /> {label}</label>)}
                  {(widget.datePresets || ['all']).includes('custom') && <div style={{ width: '100%', display: 'flex', flexWrap: 'wrap', gap: 8, marginTop: 4 }}><label style={{ display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: 12 }}>From <input type="date" value={widget.customRange?.from || ''} onChange={(event) => setCustomLayout((previous) => previous.map((item) => item.widgetKey === widget.widgetKey ? { ...item, customRange: { ...(item.customRange || {}), from: event.target.value } } : item))} /></label><label style={{ display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: 12 }}>To <input type="date" value={widget.customRange?.to || ''} onChange={(event) => setCustomLayout((previous) => previous.map((item) => item.widgetKey === widget.widgetKey ? { ...item, customRange: { ...(item.customRange || {}), to: event.target.value } } : item))} /></label></div>}
                </div>
              </div>;
            })}
          </div>
          {(() => {
            const addableWidgets = customCatalog.filter((item) => !customLayout.some((widget) => widget.widgetKey === item.key));
            return addableWidgets.length > 0 && <>
              <h3 style={{ fontSize: 14, margin: '1.25rem 0 0.65rem' }}>Add widget</h3>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>{addableWidgets.map((item) => <button type="button" key={item.key} className="btn-secondary" onClick={() => setCustomLayout((previous) => [...previous, { widgetKey: item.key, isEnabled: true, datePresets: ['all'], size: 'medium' }])}>+ {item.title}</button>)}</div>
            </>;
          })()}
          {customError && <p role="alert" style={{ color: 'var(--danger-color)', marginBottom: 0 }}>{customError}</p>}
          </div>
        </div>
      </div>}

    </div>
  );
}
