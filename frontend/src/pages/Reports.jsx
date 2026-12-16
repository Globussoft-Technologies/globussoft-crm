import { useState, useEffect, useContext, useRef } from 'react';
import { createPortal } from 'react-dom';
import { BarChart, Bar, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer, PieChart, Pie, Cell, Legend, Label, LineChart, Line } from 'recharts';
import { fetchApi, getAuthToken } from '../utils/api';
import { formatMoney, formatMoneyCompact, tenantCurrency, tenantLocale } from '../utils/money';
import { convertCurrency } from '../utils/currency';
import { getReportMetricOptions } from '../utils/reportMetrics';
import { formatDateMedium, formatDateTime, formatGenericCrmDateTime, tenantTimezone } from '../utils/date';
import { useNotify } from '../utils/notify';
import { useSearchParams } from "react-router-dom";
import { readDateRange, setDateRangeParams } from '../utils/dateRangeNavigation';
import { genericLeadStatusLabel } from '../utils/genericLeadStatus';
import { AuthContext } from '../App';
import ColumnPicker from '../components/ColumnPicker';
import FilterPanel from '../components/FilterPanel';

import { PieChart as PieChartIcon, CircleDot, Upload, Filter, Calendar, Table, BarChart3, AreaChart as AreaChartIcon, Clock, Mail, ArrowLeft, ChevronDown, RefreshCw, X, Info } from 'lucide-react';

const COLORS = ['#3b82f6', '#a855f7', '#10b981', '#f59e0b', '#ef4444', '#ec4899', '#6366f1', '#14b8a6'];
const GENERIC_DETAIL_LIMIT_OPTIONS = [10, 20, 30, 40, 50, 60, 70, 80, 90, 100];
const STAGE_COLORS = {
  lead: '#3b82f6', 'new-lead': '#3b82f6', contacted: '#0891b2', negotiation: '#7c3aed',
  proposal: '#f59e0b', 'proposal-sent': '#f59e0b', won: '#10b981', 'closed-won': '#10b981',
  lost: '#ef4444', 'closed-lost': '#ef4444',
};

const REPORTS_DESCRIPTION = 'Business intelligence dashboard — real-time revenue, pipeline, and deal analytics.';

function ReportsInfoTooltip() {
  const triggerRef = useRef(null);
  const [tooltipPosition, setTooltipPosition] = useState(null);

  const showTooltip = () => {
    const trigger = triggerRef.current;
    if (!trigger) return;
    const rect = trigger.getBoundingClientRect();
    const width = Math.min(320, Math.max(220, window.innerWidth - 32));
    const left = Math.min(Math.max(16, rect.left), Math.max(16, window.innerWidth - width - 16));
    setTooltipPosition({ top: rect.bottom + 8, left, width });
  };

  const hideTooltip = () => setTooltipPosition(null);

  return (
    <span className="reports-header-info">
      <button
        ref={triggerRef}
        type="button"
        className="reports-header-info-trigger"
        aria-label="Report description"
        aria-expanded={Boolean(tooltipPosition)}
        aria-describedby={tooltipPosition ? 'reports-header-description' : undefined}
        onMouseEnter={showTooltip}
        onMouseLeave={hideTooltip}
        onFocus={showTooltip}
        onBlur={hideTooltip}
      >
        <Info size={18} aria-hidden="true" />
      </button>
      {tooltipPosition && createPortal(
        <span
          id="reports-header-description"
          className="reports-header-info-tooltip"
          role="tooltip"
          style={tooltipPosition}
        >
          {REPORTS_DESCRIPTION}
        </span>,
        document.body,
      )}
    </span>
  );
}

function chartColor(name, index) {
  return STAGE_COLORS[String(name || '').toLowerCase().trim().replace(/\s+/g, '-')] || COLORS[index % COLORS.length];
}
function pieSliceLabel({ cx, cy, midAngle, outerRadius, name }) {
  const angle = (-midAngle * Math.PI) / 180;
  const labelRadius = outerRadius + 18;
  const x = cx + labelRadius * Math.cos(angle);
  const y = cy + labelRadius * Math.sin(angle);
  const text = String(name || 'Unknown');
  const label = text.length > 22 ? `${text.slice(0, 21)}…` : text;

  return (
    <text x={x} y={y} textAnchor={x >= cx ? 'start' : 'end'} dominantBaseline="central" fill="var(--text-primary)" fontSize="11">
      {label}
    </text>
  );
}

function getGenericDetailLimit() {
  if (typeof window === 'undefined') return 10;
  const target = Math.min(100, Math.max(10, Math.ceil((window.innerHeight - 300) / 52)));
  return GENERIC_DETAIL_LIMIT_OPTIONS.reduce((best, option) => (
    option <= target ? option : best
  ), GENERIC_DETAIL_LIMIT_OPTIONS[0]);
}
function normalizeReportStage(name) {
  const key = String(name || '').toLowerCase().trim().replace(/[_\s]+/g, '-');
  if (key === 'proposal' || key === 'proposal-sent') return 'PROPOSAL-SENT';
  if (key === 'won' || key === 'closed-won') return 'WON';
  if (key === 'lost' || key === 'closed-lost') return 'LOST';
  return name;
}
function reportStageKey(name) {
  return String(normalizeReportStage(name) || '').toLowerCase().trim().replace(/[_\s]+/g, '-');
}
const REPORT_STAGE_ORDER = ['NEW-LEAD', 'LEAD', 'CONTACTED', 'NEGOTIATION', 'PROPOSAL-SENT', 'WON', 'LOST'];
const INVOICE_STATUS_VALUES = new Set(['UNPAID', 'PAID', 'OVERDUE', 'VOIDED']);
const REPORT_HIDDEN_COLUMN_KEYS = ['actions'];
const REPORT_LEAD_WIDTHS_STORAGE_KEY = 'reports-generic-leads-column-widths';

function openDatePicker(event) {
  try {
    event.currentTarget.showPicker?.();
  } catch {
    // Unsupported browsers still retain the native calendar button.
  }
}

function preventManualDateEntry(event) {
  if (event.key === 'Tab' || event.key === 'Escape') return;
  if (event.key === 'Enter' || event.key === ' ') {
    event.preventDefault();
    openDatePicker(event);
    return;
  }
  event.preventDefault();
}

const PIE_VISUALIZATION_OPTIONS = [
  { value: 'pie', label: 'Pie Chart', Icon: PieChartIcon },
  { value: 'donut', label: 'Donut Chart', Icon: CircleDot },
];

const VISUALIZATION_OPTIONS_BY_METRIC = {
  revenue: [
    { value: 'bar', label: 'Bar Chart', Icon: BarChart3 },
    { value: 'line', label: 'Line Chart', Icon: AreaChartIcon },
    { value: 'horizontal_bar', label: 'Horizontal Bar', Icon: BarChart3, iconStyle: { transform: 'rotate(90deg)' } },
    ...PIE_VISUALIZATION_OPTIONS,
  ],
  count: [
    { value: 'bar', label: 'Bar Chart', Icon: BarChart3 },
    { value: 'line', label: 'Line Chart', Icon: AreaChartIcon },
    { value: 'horizontal_bar', label: 'Horizontal Bar', Icon: BarChart3, iconStyle: { transform: 'rotate(90deg)' } },
    ...PIE_VISUALIZATION_OPTIONS,
  ],
  win_rate: [
    { value: 'line', label: 'Line Chart', Icon: AreaChartIcon },
    { value: 'bar', label: 'Bar Chart', Icon: BarChart3 },
    ...PIE_VISUALIZATION_OPTIONS,
  ],
  contacts_by_source: [
    { value: 'pie', label: 'Pie Chart', Icon: PieChartIcon },
    { value: 'bar', label: 'Bar Chart', Icon: BarChart3 },
    { value: 'horizontal_bar', label: 'Horizontal Bar', Icon: BarChart3, iconStyle: { transform: 'rotate(90deg)' } },
    { value: 'donut', label: 'Donut Chart', Icon: CircleDot },
  ],
  invoices: [
    { value: 'pie', label: 'Pie Chart', Icon: PieChartIcon },
    { value: 'bar', label: 'Bar Chart', Icon: BarChart3 },
    { value: 'donut', label: 'Donut Chart', Icon: CircleDot },
  ],
};

const DETAIL_TYPES = [
  { value: 'contacts', label: 'Contacts' },
  { value: 'deals', label: 'Deals' },
  { value: 'invoices', label: 'Invoices' },
  { value: 'expenses', label: 'Expenses' },
  { value: 'calls', label: 'Call Logs' },
];

const REPORT_DATE_PRESETS = [
  { value: 'all', label: 'All time' },
  { value: 'last7', label: 'Last 7 days' },
  { value: 'last30', label: 'Last 30 days' },
  { value: 'last90', label: 'Last 90 days' },
  { value: 'thisMonth', label: 'This month' },
  { value: 'thisYear', label: 'This year' },
  { value: 'custom', label: 'Custom range...' },
];

function formatReportDate(date) {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

function formatReportDateLabel(value) {
  if (!value) return '';
  const [year, month, day] = value.split('-');
  return year && month && day ? `${day}-${month}-${year}` : value;
}

function reportPresetRange(preset) {
  if (preset === 'all') return { from: '', to: '' };

  const end = new Date();
  end.setHours(23, 59, 59, 999);
  const start = new Date(end);
  start.setHours(0, 0, 0, 0);

  if (preset === 'last7') start.setDate(start.getDate() - 6);
  if (preset === 'last30') start.setDate(start.getDate() - 29);
  if (preset === 'last90') start.setDate(start.getDate() - 89);
  if (preset === 'thisMonth') start.setDate(1);
  if (preset === 'thisYear') start.setMonth(0, 1);

  return { from: formatReportDate(start), to: formatReportDate(end) };
}

function reportDatePresetForRange(from, to) {
  if (!from && !to) return 'all';
  if (!from || !to) return 'custom';
  const matchingPreset = REPORT_DATE_PRESETS.find(({ value }) => {
    if (value === 'custom') return false;
    const range = reportPresetRange(value);
    return range.from === from && range.to === to;
  });
  return matchingPreset?.value || 'custom';
}

export default function Reports() {
  const notify = useNotify();
  const { tenant } = useContext(AuthContext) || {};
  const isGeneric = !tenant?.vertical || tenant.vertical === 'generic';
  const reportTimeZone = tenantTimezone(tenant) || 'UTC';
  const formatReportTimestamp = value => isGeneric ? formatGenericCrmDateTime(value, reportTimeZone) : fmtDate(value);
  const [searchParams, setSearchParams] = useSearchParams();
  const { from: startDate, to: endDate } = readDateRange(searchParams);
  const [datePreset, setDatePreset] = useState(() => reportDatePresetForRange(startDate, endDate));
  const [showCustomDatePopover, setShowCustomDatePopover] = useState(() => reportDatePresetForRange(startDate, endDate) === 'custom');
  const updateDate = (key, value) => setSearchParams(
    setDateRangeParams(searchParams, { from: startDate, to: endDate, [key]: value }),
    { replace: true },
  );
  const updateDatePreset = (preset) => {
    setDatePreset(preset);
    if (preset === 'custom') {
      setShowCustomDatePopover(true);
      return;
    }
    setShowCustomDatePopover(false);
    setSearchParams(setDateRangeParams(searchParams, reportPresetRange(preset)), { replace: true });
  };
  const [data, setData] = useState([]);
  const [reportRefreshKey, setReportRefreshKey] = useState(0);
  const [metric, setMetric] = useState('revenue');
  const groupBy = 'stage';
  const [pipelineId, setPipelineId] = useState('');
  const [pipelines, setPipelines] = useState([]);
  const defaultPipeline = pipelines.find(pipeline => pipeline.isDefault) || pipelines[0];
  const hasActiveReportFilter = datePreset !== 'all'
    || Boolean(defaultPipeline && pipelineId && String(defaultPipeline.id) !== String(pipelineId));
  const [pipelineStages, setPipelineStages] = useState([]);
  const [currencies, setCurrencies] = useState([]);
  const [displayCurrency, setDisplayCurrency] = useState(() => tenantCurrency());
  const [chartType, setChartType] = useState('bar');
  const [loading, setLoading] = useState(true);
  const [viewMode, setViewMode] = useState('chart'); // chart | table
  const [detailType, setDetailType] = useState('contacts');
  const [detailData, setDetailData] = useState([]);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailPage, setDetailPage] = useState(1);
  const [detailLimit, setDetailLimit] = useState(() => (isGeneric ? getGenericDetailLimit() : 10));
  const [isCustomDetailLimit, setIsCustomDetailLimit] = useState(false);
  const [customDetailLimit, setCustomDetailLimit] = useState('');
  const [detailTotal, setDetailTotal] = useState(0);
  const [detailTotalPages, setDetailTotalPages] = useState(1);
  const [detailFilters, setDetailFilters] = useState({});
  const [reportLeadAdvancedFilters, setReportLeadAdvancedFilters] = useState([]);
  const [reportLeadColumns, setReportLeadColumns] = useState(null);
  const [reportLeadColumnCatalog, setReportLeadColumnCatalog] = useState([]);
  const [callifiedCampaignNames, setCallifiedCampaignNames] = useState(() => new Map());
  const [selectedReportLeadIds, setSelectedReportLeadIds] = useState([]);
  const [reportLeadColumnWidths, setReportLeadColumnWidths] = useState(() => {
    try {
      const saved = JSON.parse(window.localStorage.getItem(REPORT_LEAD_WIDTHS_STORAGE_KEY) || '{}');
      return saved && typeof saved === 'object' ? saved : {};
    } catch (_error) {
      return {};
    }
  });
  const reportLeadResizeRef = useRef(null);
  const detailBodyScrollRef = useRef(null);
  const detailScrollbarRef = useRef(null);
  const [showScheduleModal, setShowScheduleModal] = useState(false);
  const [showScheduledReportsModal, setShowScheduledReportsModal] = useState(false);
  const [showExportMenu, setShowExportMenu] = useState(false);
  const exportMenuRef = useRef(null);
  const [showExportColumnDialog, setShowExportColumnDialog] = useState(false);
  const [pendingExportFormat, setPendingExportFormat] = useState('csv');
  const [selectedExportColumnKeys, setSelectedExportColumnKeys] = useState([]);
  const [exportColumnWarning, setExportColumnWarning] = useState('');
  const [showScheduleReportMenu, setShowScheduleReportMenu] = useState(false);
  const scheduleReportMenuRef = useRef(null);

  useEffect(() => {
    if (!showExportMenu) return undefined;
    const closeOnOutsideClick = (event) => {
      if (!exportMenuRef.current?.contains(event.target)) setShowExportMenu(false);
    };
    document.addEventListener('mousedown', closeOnOutsideClick);
    return () => document.removeEventListener('mousedown', closeOnOutsideClick);
  }, [showExportMenu]);

  useEffect(() => {
    if (!showScheduleReportMenu) return undefined;
    const closeOnOutsideClick = (event) => {
      if (!scheduleReportMenuRef.current?.contains(event.target)) setShowScheduleReportMenu(false);
    };
    document.addEventListener('mousedown', closeOnOutsideClick);
    return () => document.removeEventListener('mousedown', closeOnOutsideClick);
  }, [showScheduleReportMenu]);
  const [schedules, setSchedules] = useState([]);
  const [schedPage, setSchedPage] = useState(1);
  const [schedLimit, setSchedLimit] = useState(10);
  const [schedTotal, setSchedTotal] = useState(0);
  const [schedTotalPages, setSchedTotalPages] = useState(1);
  const [editingScheduleId, setEditingScheduleId] = useState(null);
  const [newSchedule, setNewSchedule] = useState({ name: '', reportTypes: ['deals'], frequency: 'weekly', cronExpression: '', recipients: '', format: 'PDF' });
  const [customCronParts, setCustomCronParts] = useState({ minute: '0', hour: '8', dayOfMonth: '*', month: '*', dayOfWeek: '*' });
  const [useAdvancedCron, setUseAdvancedCron] = useState(false);

  const activeDetailFilters = detailFilters[detailType] || {};
  const detailFilterQuery = isGeneric
    ? Object.entries(activeDetailFilters)
      .filter(([, value]) => String(value || '').trim())
      .map(([key, value]) => `&${encodeURIComponent(key)}=${encodeURIComponent(String(value).trim())}`)
      .join('')
    : '';
  const reportLeadAdvancedFilterQuery = isGeneric && reportLeadAdvancedFilters.length
    ? `&filters=${encodeURIComponent(JSON.stringify(reportLeadAdvancedFilters.map(({ field, operator, values }) => ({ field, operator, values }))))}`
    : '';
  // #117: skip queries entirely if the range is inverted — the backend rejects
  // these now, but bailing on the client also avoids spurious red flashes.
  const rangeInverted = !!(startDate && endDate && new Date(startDate) > new Date(endDate));

  useEffect(() => {
    if (!isGeneric) return undefined;
    fetchApi('/api/pipelines?fields=summary', { silent: true })
      .then(result => {
        const rows = Array.isArray(result) ? result.filter(pipeline => pipeline?.id && pipeline?.name) : [];
        setPipelines(rows);
        const defaultPipeline = rows.find(pipeline => pipeline.isDefault) || rows[0];
        if (defaultPipeline) setPipelineId(current => current || String(defaultPipeline.id));
      })
      .catch(() => setPipelines([]));
    return undefined;
  }, [isGeneric]);

  useEffect(() => {
    if (!isGeneric || !pipelineId) {
      setPipelineStages([]);
      return undefined;
    }
    fetchApi(`/api/pipeline_stages?pipelineId=${encodeURIComponent(pipelineId)}`, { silent: true })
      .then(result => setPipelineStages(Array.isArray(result) ? result : []))
      .catch(() => setPipelineStages([]));
    return undefined;
  }, [isGeneric, pipelineId]);

  useEffect(() => {
    fetchApi('/api/currencies', { silent: true })
      .then(result => {
        const rows = Array.isArray(result) ? result.filter(currency => currency?.code) : [];
        setCurrencies(rows);
        if (rows.length) {
          setDisplayCurrency(current => rows.some(currency => currency.code === current) ? current : rows[0].code);
        }
      })
      .catch(() => setCurrencies([]));
  }, []);

  const dateParams = () => {
    if (rangeInverted) return '';
    // #117: backend reports endpoints accept ?from= / ?to= (and the legacy
    // ?startDate= / ?endDate= aliases). Send both so old + new server builds
    // both filter correctly — sending just startDate/endDate was being
    // ignored on the v3.2.x reports route, which is why the date picker
    // appeared to have no effect.
    let params = '';
    if (startDate) params += `&from=${startDate}&startDate=${startDate}`;
    if (endDate) params += `&to=${endDate}&endDate=${endDate}`;
    return params;
  };

  useEffect(() => {
    const refreshReports = () => setReportRefreshKey(current => current + 1);
    window.addEventListener('deal_deleted', refreshReports);
    return () => window.removeEventListener('deal_deleted', refreshReports);
  }, []);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    const pipelineParam = needsGroupBy && pipelineId ? `&pipelineId=${encodeURIComponent(pipelineId)}` : '';
    const currencyParam = metric === 'revenue' || metric === 'invoices' ? `&currency=${encodeURIComponent(displayCurrency)}` : '';
    fetchApi(`/api/reports/query?metric=${metric}&groupBy=${groupBy}${pipelineParam}${currencyParam}${dateParams()}`)
      .then(res => {
        if (cancelled) return;
        // Pre-fix the empty-response branch injected a fake
        // [Lead, Contacted, Proposal, Won] dataset so the chart looked
        // alive on a new tenant. That fabricated stages the tenant doesn't
        // have (e.g. a Travel tenant whose pipeline is New / Diagnostic
        // Complete / Qualifying / Quoted / Negotiating / Won / Lost /
        // Dormant) — the chart silently lied about its data model.
        // Empty now stays empty; the empty-state placeholder below the
        // chart explains the situation to the user.
        const rows = Array.isArray(res) ? res : [];
        const isDealMetric = metric === 'revenue' || metric === 'count';
        if (groupBy === 'stage' && isDealMetric) {
          const merged = new Map();
          rows.forEach((row) => {
            const stage = normalizeReportStage(row.name);
            const key = reportStageKey(stage);
            const current = merged.get(key) || { ...row, name: stage, value: 0 };
            current.value += Number(row.value || 0);
            merged.set(key, current);
          });
          const configuredStageMap = new Map();
          if (isGeneric && pipelineId) {
            pipelineStages.forEach(stage => {
              const stageName = typeof stage === 'string'
                ? stage
                : (stage?.name || stage?.title || stage?.label || stage?.id);
              const key = reportStageKey(stageName);
              if (stageName && !configuredStageMap.has(key)) {
                configuredStageMap.set(key, { name: normalizeReportStage(stageName), value: 0 });
              }
            });
          }
          const stageData = configuredStageMap.size
            ? [
                ...Array.from(configuredStageMap.entries()).map(([key, stage]) => merged.get(key) || stage),
                ...[...merged.entries()]
                  .filter(([key]) => !configuredStageMap.has(key))
                  .map(([, value]) => value),
              ]
            : [...merged.values()].sort((a, b) => {
            const ai = REPORT_STAGE_ORDER.indexOf(String(a.name).toUpperCase());
            const bi = REPORT_STAGE_ORDER.indexOf(String(b.name).toUpperCase());
            return (ai < 0 ? REPORT_STAGE_ORDER.length : ai) - (bi < 0 ? REPORT_STAGE_ORDER.length : bi);
          });
          setData(stageData);
        } else if (metric === 'invoices') {
          setData(rows.filter(row => INVOICE_STATUS_VALUES.has(String(row.name || '').toUpperCase())));
        } else setData(rows);
        setLoading(false);
      })
      .catch(err => {
        if (cancelled) return;
        console.error(err);
        notify.error(err.message || 'Could not load the report.');
        setData([]);
        setLoading(false);
      });
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- dateParams is derived from the listed state deps
  }, [metric, groupBy, pipelineId, pipelineStages, isGeneric, startDate, endDate, displayCurrency, reportRefreshKey]);

  useEffect(() => {
    if (viewMode === 'table') {
      setDetailLoading(true);
      const offset = (detailPage - 1) * detailLimit;
      fetchApi(`/api/reports/detailed/${detailType}?limit=${detailLimit}&offset=${offset}&page=${detailPage}${dateParams()}${isGeneric && detailType === 'deals' && pipelineId ? `&pipelineId=${encodeURIComponent(pipelineId)}` : ''}${detailFilterQuery}${reportLeadAdvancedFilterQuery}`)
        .then(res => {
          if (res && Array.isArray(res.data)) {
            setDetailData(res.data);
            setDetailTotal(res.total ?? res.data.length);
            setDetailTotalPages(res.totalPages ?? 1);
          } else { setDetailData(Array.isArray(res) ? res : []); setDetailTotal(Array.isArray(res) ? res.length : 0); setDetailTotalPages(1); }
          setDetailLoading(false);
        })
        .catch(() => { setDetailData([]); setDetailTotal(0); setDetailTotalPages(1); setDetailLoading(false); });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- dateParams is derived from the listed state deps
  }, [viewMode, detailType, startDate, endDate, detailPage, detailLimit, pipelineId, isGeneric, detailFilterQuery, reportLeadAdvancedFilterQuery, reportRefreshKey]);

  useEffect(() => {
    if (!(isGeneric && viewMode === 'table' && detailType === 'contacts')) {
      setCallifiedCampaignNames(new Map());
      return undefined;
    }
    let cancelled = false;
    fetchApi('/api/callified/campaigns/with-lead-counts', { silent: true })
      .then(result => {
        if (cancelled) return;
        const campaigns = Array.isArray(result?.campaigns)
          ? result.campaigns
          : (Array.isArray(result) ? result : []);
        setCallifiedCampaignNames(new Map(
          campaigns
            .filter(campaign => campaign?.id !== null && campaign?.id !== undefined && String(campaign?.name || '').trim())
            .map(campaign => [String(campaign.id), String(campaign.name).trim()]),
        ));
      })
      .catch(() => {
        if (!cancelled) setCallifiedCampaignNames(new Map());
      });
    return () => { cancelled = true; };
  }, [isGeneric, viewMode, detailType]);

  const applySchedulesResponse = (data) => {
    if (data && Array.isArray(data.data)) {
      setSchedules(data.data);
      setSchedTotal(data.total ?? data.data.length);
      setSchedTotalPages(data.totalPages ?? 1);
    } else { setSchedules(Array.isArray(data) ? data : []); setSchedTotal(Array.isArray(data) ? data.length : 0); setSchedTotalPages(1); }
  };

  // Schedules
  useEffect(() => {
    const offset = (schedPage - 1) * schedLimit;
    fetchApi(`/api/report-schedules?limit=${schedLimit}&offset=${offset}&page=${schedPage}`).then(d => {
      // Legacy fallback: very old server builds ignore page/limit and tests
      // mock only the bare path — retry it when the paginated shape is null.
      if (d == null && schedPage === 1) {
        fetchApi('/api/report-schedules').then(applySchedulesResponse).catch(() => { });
      } else applySchedulesResponse(d);
    }).catch(() => { fetchApi('/api/report-schedules').then(applySchedulesResponse).catch(() => { }); });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [schedPage, schedLimit]);

  const refreshSchedules = () => {
    const offset = (schedPage - 1) * schedLimit;
    fetchApi(`/api/report-schedules?limit=${schedLimit}&offset=${offset}&page=${schedPage}`).then(applySchedulesResponse).catch(() => { });
  };

  // #127: pragmatic email check — same regex used server-side in report_schedules.js
  const EMAIL_RE = /^[^\s@,;]+@[^\s@,;]+\.[^\s@,;]{2,}$/;

  const handleCreateSchedule = async (e) => {
    e.preventDefault();
    if (!newSchedule.reportTypes.length) {
      notify.error('Select at least one report type.');
      return;
    }
    if (newSchedule.frequency === 'custom' && !newSchedule.cronExpression.trim()) {
      notify.error('Add a cron expression for the custom frequency.');
      return;
    }
    const recipients = newSchedule.recipients.split(',').map(r => r.trim()).filter(Boolean);
    if (recipients.length === 0) {
      notify.error('Add at least one recipient email.');
      return;
    }
    const invalid = recipients.filter(r => !EMAIL_RE.test(r));
    if (invalid.length) {
      notify.error(`Invalid email address(es): ${invalid.join(', ')}\n\nFix these before creating the schedule.`);
      return;
    }
    const isEditing = editingScheduleId !== null;
    try {
      await fetchApi(isEditing ? `/api/report-schedules/${editingScheduleId}` : '/api/report-schedules', {
        method: isEditing ? 'PUT' : 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...newSchedule, reportType: newSchedule.reportTypes, recipients }),
      });
    } catch (err) {
      notify.error(`Failed to create schedule: ${err.message || err}`);
      return;
    }
    setEditingScheduleId(null);
    setNewSchedule({ name: '', reportTypes: ['deals'], frequency: 'weekly', cronExpression: '', recipients: '', format: 'PDF' });
    setUseAdvancedCron(false);
    refreshSchedules();
    setShowScheduleModal(false);
  };

  const handleEditSchedule = (schedule) => {
    let reportTypes = [schedule.reportType || 'deals'];
    try {
      const parsed = typeof schedule.reportType === 'string' && schedule.reportType.trim().startsWith('[')
        ? JSON.parse(schedule.reportType)
        : reportTypes;
      if (Array.isArray(parsed) && parsed.length) reportTypes = parsed;
    } catch { /* keep the legacy scalar type */ }
    let recipients = '';
    try {
      const parsedRecipients = typeof schedule.recipients === 'string' ? JSON.parse(schedule.recipients) : schedule.recipients;
      recipients = Array.isArray(parsedRecipients) ? parsedRecipients.join(', ') : String(schedule.recipients || '');
    } catch { recipients = String(schedule.recipients || ''); }
    setEditingScheduleId(schedule.id);
    setNewSchedule({
      name: schedule.name || '',
      reportTypes,
      frequency: schedule.frequency || 'weekly',
      cronExpression: schedule.cronExpression || '',
      recipients,
      format: schedule.format || 'PDF',
    });
    setUseAdvancedCron(schedule.frequency === 'custom');
    setShowScheduleReportMenu(false);
    setShowScheduleModal(true);
  };

  const openCreateSchedule = () => {
    setEditingScheduleId(null);
    setNewSchedule({ name: '', reportTypes: ['deals'], frequency: 'weekly', cronExpression: '', recipients: '', format: 'PDF' });
    setUseAdvancedCron(false);
    setShowScheduleModal(true);
  };

  const closeScheduleModal = () => {
    setEditingScheduleId(null);
    setShowScheduleModal(false);
  };

  const handleToggleSchedule = async (id) => {
    await fetchApi(`/api/report-schedules/${id}/toggle`, { method: 'PUT' });
    refreshSchedules();
  };

  const handleDeleteSchedule = async (id) => {
    // #129: confirm before destructive action
    const sched = schedules.find(s => s.id === id);
    const name = sched?.name || `schedule #${id}`;
    if (!await notify.confirm(`Delete scheduled email report "${name}"?\n\nThis cancels future deliveries to its recipients. The action cannot be undone.`)) return;
    await fetchApi(`/api/report-schedules/${id}`, { method: 'DELETE' });
    refreshSchedules();
  };

  const totalValue = data.reduce((sum, item) => sum + (item.value || 0), 0);
  const isMoneyMetric = metric === 'revenue' || metric === 'invoices';
  const sourceCurrency = tenantCurrency();
  const conversionCurrencies = (currencies.length ? currencies : [{ code: sourceCurrency, exchangeRate: 1 }])
    .map(currency => ({ ...currency, code: String(currency.code || '').toUpperCase() }))
    .filter(currency => currency.code);
  const formatDetailDealAmount = (deal) => {
    const amount = Number(deal?.amount || 0);
    if (!isGeneric) return formatMoney(amount, { currency: deal?.currency || sourceCurrency });
    const converted = convertCurrency(
      amount,
      deal?.currency || sourceCurrency,
      displayCurrency,
      conversionCurrencies,
    );
    return formatMoney(converted, { currency: displayCurrency, locale: tenantLocale() });
  };
  const convertedTotalValue = totalValue;
  const formattedTotalValue = isMoneyMetric
    ? formatMoney(convertedTotalValue, { currency: displayCurrency, locale: tenantLocale() })
    : totalValue;
  const aggregateTotalValue = isMoneyMetric && formattedTotalValue.length > 15
    ? formatMoneyCompact(convertedTotalValue, { currency: displayCurrency, locale: tenantLocale() })
    : formattedTotalValue;
  const donutTotalValue = isMoneyMetric
    ? formatMoneyCompact(convertedTotalValue, { currency: displayCurrency, locale: tenantLocale() })
    : totalValue;
  const chartMinWidth = 0;
  const stageAxisTick = data.length > 6
    ? { fontSize: 11, angle: -32, textAnchor: 'end' }
    : { fontSize: 11 };

  const exportFile = (format, exportColumnKeys = null) => {
    if (viewMode === 'table' && (detailLoading || detailData.length === 0)) return;
    const token = getAuthToken();
    // Relative path → same-origin via Vite's /api proxy. A VITE_API_URL
    // prefix would make this cross-origin (CORS preflight 401 + mixed-content
    // over HTTPS). See Invoices.jsx downloadPdf for the canonical note.
    const endpoint = format === 'pdf' ? 'export-pdf' : 'export-csv';
    const params = viewMode === 'table'
      ? `type=${detailType}${dateParams()}${isGeneric && detailType === 'deals' && pipelineId ? `&pipelineId=${encodeURIComponent(pipelineId)}` : ''}${detailType === 'deals' ? detailFilterQuery : ''}`
      : `${format === 'pdf' ? 'type=chart&' : ''}metric=${metric}&groupBy=${groupBy}&currency=${encodeURIComponent(displayCurrency)}${needsGroupBy && pipelineId ? `&pipelineId=${encodeURIComponent(pipelineId)}` : ''}${dateParams()}`;
    const selectedIdsQuery = isGeneric && viewMode === 'table' && detailType === 'contacts' && selectedReportLeadIds.length
      ? `&selectedIds=${encodeURIComponent(selectedReportLeadIds.join(','))}`
      : '';
    const visiblePageQuery = viewMode === 'table' && detailType !== 'contacts'
      ? `&pageIds=${encodeURIComponent(detailData.map(row => row.id).filter(Number.isInteger).join(','))}`
      : '';
    const exportColumns = isGeneric && viewMode === 'table' && detailType === 'contacts'
      ? (Array.isArray(exportColumnKeys) ? exportColumnKeys : genericReportLeadColumns.map(column => column.key))
      : [];
    const columnsQuery = exportColumns.length
      ? `&columns=${encodeURIComponent(JSON.stringify(exportColumnOptions.filter(column => exportColumns.includes(column.key)).map(column => ({ key: column.key, label: column.label })) ))}`
      : '';
    const exportParams = `${params}&format=${encodeURIComponent(format)}${selectedIdsQuery}${visiblePageQuery}${columnsQuery}`;
    fetch(`/api/reports/${endpoint}?${exportParams}`, { headers: { Authorization: `Bearer ${token}` } })
      .then(async res => {
        if (!res.ok) {
          let detail = `HTTP ${res.status}`;
          try {
            const body = await res.json();
            if (body?.error) detail = body.error;
          } catch {
            // The failed response was not JSON.
          }
          throw new Error(detail);
        }
        return res.blob();
      })
      .then(blob => {
        const link = document.createElement('a');
        link.href = URL.createObjectURL(blob);
        const tableNames = {
          deals: 'deals',
          contacts: isGeneric ? 'leads' : 'contacts',
          calls: 'call-logs',
          invoices: 'invoices',
          expenses: 'expenses',
          tasks: 'tasks',
          'agent-performance': 'agent-performance',
        };
        const downloadName = viewMode === 'table' ? (tableNames[detailType] || detailType) : 'report';
        link.download = `${downloadName}.${format === 'xlsx' ? 'xlsx' : format}`;
        link.style.display = 'none';
        document.body.appendChild(link);
        link.click();
        setTimeout(() => {
          URL.revokeObjectURL(link.href);
          link.remove();
        }, 0);
      })
      .catch(err => notify.error(`Failed to export ${format.toUpperCase()}: ${err.message}`));
  };

  const requestExport = (format) => {
    if (detailLoading || detailData.length === 0) { setShowExportMenu(false); return; }
    if (!(isGeneric && viewMode === 'table' && detailType === 'contacts')) {
      setShowExportMenu(false);
      exportFile(format);
      return;
    }
    const options = (reportLeadColumnCatalog.length ? reportLeadColumnCatalog : genericReportLeadColumns)
      .filter(column => column?.key && column.key !== 'actions');
    setPendingExportFormat(format);
    setExportColumnWarning('');
    setSelectedExportColumnKeys(genericReportLeadColumns.map(column => column.key));
    setShowExportMenu(false);
    setShowExportColumnDialog(options.length > 0);
    if (options.length === 0) exportFile(format);
  };

  const needsGroupBy = metric === 'revenue' || metric === 'count' || metric === 'win_rate';
  const visualizationOptions = VISUALIZATION_OPTIONS_BY_METRIC[metric] || VISUALIZATION_OPTIONS_BY_METRIC.revenue;
  const isPieVisualization = chartType === 'pie' || chartType === 'donut';
  const visualizationData = isPieVisualization
    ? data.filter(entry => Number(entry.value) > 0)
    : data;
  const aggregateAmountFontSize = `${Math.max(0.65, Math.min(0.9, 9.5 / Math.max(aggregateTotalValue.length, 1)))}rem`;

  useEffect(() => {
    const options = VISUALIZATION_OPTIONS_BY_METRIC[metric] || VISUALIZATION_OPTIONS_BY_METRIC.revenue;
    if (!options.some(option => option.value === chartType)) setChartType(options[0].value);
  }, [metric, chartType]);

  const detailColumnWidths = {
    deals: [22, 16, 16, 16, 16, 14],
    contacts: isGeneric
      ? [18, 15, 14, 12, 12, 11, 8, 10]
      : [20, 16, 16, 14, 14, 12, 8],
    tasks: [24, 16, 16, 20, 24],
    calls: [24, 16, 18, 20, 22],
    invoices: [22, 18, 16, 22, 22],
    expenses: [24, 18, 18, 18, 22],
  };
  const defaultGenericReportLeadColumns = [
    { key: 'name', label: 'Name' },
    { key: 'email', label: 'Email' },
    { key: 'company', label: 'Company' },
    { key: 'status', label: 'Status' },
    { key: 'source', label: 'Source' },
    { key: 'assignedTo', label: 'Sales Owner' },
    { key: 'aiScore', label: 'Lead Score' },
    { key: 'createdAt', label: 'Created' },
    { key: 'lastUpdated', label: 'Last Updated' },
  ];
  const selectedGenericReportLeadKeys = reportLeadColumns?.length
    ? reportLeadColumns.map(column => typeof column === 'string' ? column : column?.key).filter(Boolean)
    : defaultGenericReportLeadColumns.map(column => column.key);
  const genericReportLeadColumns = selectedGenericReportLeadKeys
    .map(key => reportLeadColumnCatalog.find(column => column.key === key) || defaultGenericReportLeadColumns.find(column => column.key === key) || { key, label: key })
    .filter(column => column.key !== 'actions');
  const exportColumnOptions = (reportLeadColumnCatalog.length ? reportLeadColumnCatalog : genericReportLeadColumns)
    .filter(column => column?.key && column.key !== 'actions');
  const confirmColumnExport = () => {
    if (pendingExportFormat === 'pdf' && selectedExportColumnKeys.length > 8) {
      setExportColumnWarning('PDF exports support up to 8 columns so every column stays readable. Remove some columns and try again.');
      return;
    }
    setExportColumnWarning('');
    setShowExportColumnDialog(false);
    exportFile(pendingExportFormat, selectedExportColumnKeys);
  };
  const getReportLeadColumnWidth = key => Math.max(
    120,
    Number(reportLeadColumnWidths[key]) || ({ name: 240, email: 220, phone: 170, company: 190, status: 150, source: 170, assignedTo: 190, aiScore: 140, createdAt: 170 }[key] || 170),
  );
  const reportLeadTableMinWidth = genericReportLeadColumns.reduce(
    (total, column) => total + getReportLeadColumnWidth(column.key),
    0,
  );
  const startReportLeadColumnResize = (key, event) => {
    event.preventDefault();
    event.stopPropagation();
    const startX = event.clientX;
    const headerWidth = event.currentTarget.closest('th')?.getBoundingClientRect().width;
    const startWidth = headerWidth || getReportLeadColumnWidth(key);
    const onMove = moveEvent => {
      const nextWidth = Math.max(120, Math.round(startWidth + moveEvent.clientX - startX));
      setReportLeadColumnWidths(current => ({ ...current, [key]: nextWidth }));
    };
    const onUp = () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
      reportLeadResizeRef.current = null;
    };
    reportLeadResizeRef.current = { onMove, onUp };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  };
  useEffect(() => {
    try {
      window.localStorage.setItem(REPORT_LEAD_WIDTHS_STORAGE_KEY, JSON.stringify(reportLeadColumnWidths));
    } catch (_error) {
      // Column sizing is best-effort when storage is unavailable.
    }
  }, [reportLeadColumnWidths]);
  useEffect(() => {
    const visibleIds = new Set(detailData.map(row => row.id).filter(Boolean));
    setSelectedReportLeadIds(current => current.filter(id => visibleIds.has(id)));
  }, [detailData]);
  const selectedReportLeadIdSet = new Set(selectedReportLeadIds);
  const visibleReportLeadIds = isGeneric
    ? detailData.map(row => row.id).filter(Boolean)
    : [];
  const allReportLeadsSelected = visibleReportLeadIds.length > 0 && visibleReportLeadIds.every(id => selectedReportLeadIdSet.has(id));
  const someReportLeadsSelected = visibleReportLeadIds.some(id => selectedReportLeadIdSet.has(id));
  const toggleReportLeadSelection = id => setSelectedReportLeadIds(current => current.includes(id) ? current.filter(value => value !== id) : [...current, id]);
  const toggleAllReportLeads = () => setSelectedReportLeadIds(current => (
    allReportLeadsSelected
      ? current.filter(id => !visibleReportLeadIds.includes(id))
      : [...new Set([...current, ...visibleReportLeadIds])]
  ));
  const activeDetailColumnWidths = detailType === 'contacts' && isGeneric
    ? genericReportLeadColumns.map(column => getReportLeadColumnWidth(column.key))
    : detailColumnWidths[detailType] || detailColumnWidths.deals;
  const reportLeadCellValue = (row, key) => {
    const customKey = key.startsWith('cf_') ? key.slice(3) : null;
    if (customKey) return row.customFields?.[customKey] ?? '—';
    const values = {
      name: row.name,
      id: row.id,
      email: row.email,
      phone: row.phone,
      whatsappPhone: row.whatsappPhone,
      company: row.company,
      status: row.status,
      aiScore: row.aiScore,
      source: row.source,
      webForm: row.webForm,
      medium: row.medium,
      location: row.location,
      pickupLocation: row.pickupLocation,
      plotAssign: row.plotAssign,
      overallPickupStatus: row.overallPickupStatus,
      tags: Array.isArray(row.tags) ? row.tags.join(', ') : row.tagsJson,
      assignedTo: row.assignedTo?.name,
      createdAt: row.createdAt ? formatReportTimestamp(row.createdAt) : '—',
      createdBy: row.createdBy?.name || row.createdBy,
      updatedBy: row.updatedBy?.name || row.updatedBy,
      campaign: row.callifiedCampaign?.name || (
        row.callifiedCampaignId !== null && row.callifiedCampaignId !== undefined && row.callifiedCampaignId !== ''
          ? callifiedCampaignNames.get(String(row.callifiedCampaignId)) || `Campaign #${row.callifiedCampaignId}`
          : undefined
      ),
      callStatus: row.callifiedLeadStatus,
      callifiedAi: row.callifiedAi,
      callifiedScore: row.callifiedScore,
      title: row.title,
      firstName: row.name?.split(/\s+/)[0],
      lastName: row.name?.split(/\s+/).slice(1).join(' '),
      website: row.website,
      linkedin: row.linkedin,
      industry: row.industry,
      companySize: row.companySize,
      subBrand: row.subBrand,
      note: row.note,
      stateCode: row.stateCode,
      lastUpdated: row.updatedAt ? formatReportTimestamp(row.updatedAt) : '—',
      firstTouchSource: row.firstTouchSource,
      lastTouchSource: row.lastTouchSource,
      pageUrl: row.pageUrl,
      pageTitle: row.pageTitle,
      pageSource: row.pageSource,
      referrerUrl: row.referrerUrl,
      landingPageUrl: row.landingPageUrl,
    };
    const value = values[key];
    if (value === null || value === undefined || value === '') return '—';
    if (typeof value === 'boolean') return value ? 'Yes' : 'No';
    if (Array.isArray(value)) return value.join(', ');
    return String(value);
  };
  const detailHeader = label => label;
  const reportFilterDefinitionsByType = {
    deals: [
      { field: 'title', label: 'Title', kind: 'text' },
      { field: 'amount', label: 'Amount', kind: 'number' },
      { field: 'stage', label: 'Stage', kind: 'text' },
      { field: 'owner', label: 'Owner', kind: 'text' },
      { field: 'contact', label: 'Contact', kind: 'text' },
      { field: 'expectedClose', label: 'Expected Close', kind: 'text' },
      { field: 'createdAt', label: 'Created', kind: 'text' },
    ],
    calls: [
      { field: 'contact', label: 'Contact', kind: 'text' },
      { field: 'duration', label: 'Duration', kind: 'text' },
      { field: 'direction', label: 'Direction', kind: 'text' },
      { field: 'agent', label: 'Agent', kind: 'text' },
      { field: 'createdAt', label: 'Date', kind: 'text' },
    ],
    invoices: [
      { field: 'invoiceNumber', label: 'Invoice #', kind: 'text' },
      { field: 'amount', label: 'Amount', kind: 'number' },
      { field: 'status', label: 'Status', kind: 'text' },
      { field: 'contact', label: 'Contact', kind: 'text' },
      { field: 'issuedDate', label: 'Issued', kind: 'text' },
      { field: 'dueDate', label: 'Due Date', kind: 'text' },
    ],
    expenses: [
      { field: 'title', label: 'Title', kind: 'text' },
      { field: 'amount', label: 'Amount', kind: 'number' },
      { field: 'category', label: 'Category', kind: 'text' },
      { field: 'status', label: 'Status', kind: 'text' },
      { field: 'submittedBy', label: 'Submitted By', kind: 'text' },
    ],
  };
  const reportFilterDefinitions = reportFilterDefinitionsByType[detailType] || [];
  const reportFilterKeys = new Set(reportFilterDefinitions.map(field => field.field));
  const reportFilterValue = (row, field) => ({
    stage: row.stage,
    title: row.title,
    amount: row.amount,
    owner: row.owner?.name,
    contact: row.contact?.name,
    expectedClose: row.expectedClose,
    direction: row.direction,
    agent: row.user?.name,
    status: row.status,
    category: row.category,
    submittedBy: row.user?.name,
    invoiceNumber: row.invoiceNum || row.invoiceNumber,
    dueDate: row.dueDate,
    issuedDate: row.issuedDate,
    duration: row.duration,
    createdAt: row.createdAt,
  }[field]);
  const reportFilterOptions = Object.fromEntries(reportFilterDefinitions.map(field => [
    field.field,
    [...new Set(detailData.map(row => reportFilterValue(row, field.field)).filter(Boolean).map(value => String(value)))]
      .sort((a, b) => a.localeCompare(b))
      .map(value => ({ value, label: value })),
  ]));

  return (
    <div className="reports-page" style={{ padding: isGeneric ? '12px' : 'clamp(1rem, 3vw, 2rem) 2rem 0.5rem', minHeight: isGeneric ? 0 : '100%', height: isGeneric ? 'auto' : undefined, display: 'flex', flexDirection: 'column', animation: 'fadeIn 0.5s ease-out' }}>
      <header className="reports-page__header" style={{ marginBottom: '0.75rem', display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '0.75rem' }}>
        <div>
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
            {isGeneric && <button type="button" aria-label="Go back" onClick={() => window.history.back()} style={{ display: 'inline-flex', alignItems: 'center', justifyContent: 'center', width: 28, height: 28, padding: 0, border: '1px solid var(--border-color)', borderRadius: 6, background: 'var(--surface-color)', color: 'var(--text-primary)', cursor: 'pointer' }}><ArrowLeft size={16} /></button>}
            <BarChart3 size={22} color="var(--primary-color, var(--accent-color))" aria-hidden="true" />
            <h1 style={{ fontSize: '2rem', fontWeight: 'bold', margin: 0 }}>Reports & Analytics</h1>
            {isGeneric && (
              <ReportsInfoTooltip />
            )}
          </div>
          {!isGeneric && <p style={{ color: 'var(--text-secondary)', marginTop: '0.25rem' }}>Business intelligence dashboard — real-time revenue, pipeline, and deal analytics.</p>}
        </div>
        <div className={`reports-page__header-actions ${viewMode === 'table' ? 'reports-page__header-actions--table' : 'reports-page__header-actions--chart'}`} style={{ display: 'flex', alignItems: 'center', gap: '0.75rem', flexWrap: 'wrap' }}>
          {hasActiveReportFilter && !showCustomDatePopover && (
            <button type="button" className="btn-secondary reports-date-clear-button" aria-label="Clear filters" onClick={() => { if (defaultPipeline) setPipelineId(String(defaultPipeline.id)); updateDatePreset('all'); }}>Clear filter</button>
          )}
          {viewMode === 'chart' && needsGroupBy && (
            <div style={{ display: 'flex', alignItems: 'center', gap: '0.6rem' }}>
              <label style={{ fontSize: '0.8rem', color: 'var(--text-secondary)', fontWeight: '600', whiteSpace: 'nowrap' }}>Pipeline</label>
              <select aria-label="Pipeline" className="input-field" value={pipelineId} onChange={e => setPipelineId(e.target.value)} style={{ padding: '0.65rem 0.75rem', background: 'var(--input-bg)', minWidth: '150px', outline: 'none' }}>
                {pipelines.map(pipeline => <option key={pipeline.id} value={pipeline.id}>{pipeline.name}</option>)}
              </select>
            </div>
          )}
          <div className="reports-page__date-group" style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', flexDirection: 'column' }}>
            <select aria-label="Date range" value={datePreset} onChange={e => updateDatePreset(e.target.value)} className="input-field" style={{ padding: '0.5rem', fontSize: '0.8rem', minWidth: '150px' }}>
              {REPORT_DATE_PRESETS.map(option => <option key={option.value} value={option.value}>{option.value === 'custom' && startDate && endDate ? `${formatReportDateLabel(startDate)} to ${formatReportDateLabel(endDate)}` : option.label}</option>)}
            </select>
            {datePreset === 'custom' && (
              <>
                <input type="date" aria-hidden="true" tabIndex={-1} value={startDate} onChange={e => { setDatePreset('custom'); setShowCustomDatePopover(true); updateDate('from', e.target.value); }} style={{ display: 'none' }} />
                <input type="date" aria-hidden="true" tabIndex={-1} value={endDate} onChange={e => { setDatePreset('custom'); setShowCustomDatePopover(true); updateDate('to', e.target.value); }} style={{ display: 'none' }} />
              </>
            )}
          </div>
          {datePreset === 'custom' && showCustomDatePopover && createPortal(
            <div className="reports-custom-date-popover" role="dialog" aria-label="Custom date range">
              <div className="reports-custom-date-popover__header">
                <div className="reports-custom-date-popover__title">Custom range</div>
                <button type="button" className="reports-custom-date-popover__close" aria-label="Close custom date range" onClick={() => setShowCustomDatePopover(false)}>
                  <X size={18} aria-hidden="true" />
                </button>
              </div>
              <div className="reports-page__date-row">
                <Calendar size={16} color="var(--text-secondary)" style={{ flexShrink: 0 }} />
                <input type="date" className="input-field" aria-label="Start date" aria-invalid={rangeInverted} value={startDate} onChange={e => { setDatePreset('custom'); updateDate('from', e.target.value); }} onClick={openDatePicker} onKeyDown={preventManualDateEntry} onPaste={e => e.preventDefault()} onDrop={e => e.preventDefault()} />
                <span>to</span>
                <input type="date" className="input-field" aria-label="End date" aria-invalid={rangeInverted} value={endDate} onChange={e => { setDatePreset('custom'); updateDate('to', e.target.value); }} onClick={openDatePicker} onKeyDown={preventManualDateEntry} onPaste={e => e.preventDefault()} onDrop={e => e.preventDefault()} />
              </div>
              {rangeInverted && <span className="report-error-text">Start date must be on or before end date</span>}
              <button type="button" className="btn-primary reports-custom-date-popover__done" onClick={() => setShowCustomDatePopover(false)}>Done</button>
            </div>,
            document.body,
          )}
          {viewMode === 'table' && (isGeneric ? (
            <div ref={exportMenuRef} style={{ position: 'relative' }}>
              <button type="button" className="btn-primary" disabled={detailLoading || detailData.length === 0} onClick={() => setShowExportMenu(open => !open)} style={{ display: 'flex', alignItems: 'center', gap: '0.45rem' }} aria-haspopup="menu" aria-expanded={showExportMenu}>
                <Upload size={16} /> Export <ChevronDown size={14} />
              </button>
              {showExportMenu && (
                <div role="menu" style={{ position: 'absolute', top: 'calc(100% + 0.35rem)', right: 0, zIndex: 30, minWidth: '150px', padding: '0.35rem', border: '1px solid var(--border-color)', borderRadius: '9px', background: 'var(--popover-bg, var(--modal-bg))', boxShadow: '0 8px 24px rgba(15, 23, 42, 0.16)' }}>
                  <button type="button" role="menuitem" onClick={() => requestExport('xlsx')} style={{ display: 'block', width: '100%', padding: '0.5rem 0.6rem', border: 0, borderRadius: '6px', background: 'transparent', color: 'var(--text-primary)', textAlign: 'left', cursor: 'pointer' }}>Excel (.xlsx)</button>
                  <button type="button" role="menuitem" onClick={() => requestExport('csv')} style={{ display: 'block', width: '100%', padding: '0.5rem 0.6rem', border: 0, borderRadius: '6px', background: 'transparent', color: 'var(--text-primary)', textAlign: 'left', cursor: 'pointer' }}>CSV (.csv)</button>
                  <button type="button" role="menuitem" onClick={() => requestExport('pdf')} style={{ display: 'block', width: '100%', padding: '0.5rem 0.6rem', border: 0, borderRadius: '6px', background: 'transparent', color: 'var(--text-primary)', textAlign: 'left', cursor: 'pointer' }}>PDF (.pdf)</button>
                </div>
              )}
            </div>
          ) : (
            <>
              <div ref={exportMenuRef} style={{ position: 'relative' }}>
                <button type="button" className="btn-secondary" disabled={detailLoading || detailData.length === 0} onClick={() => setShowExportMenu(open => !open)} style={{ display: 'flex', alignItems: 'center', gap: '0.45rem' }} aria-haspopup="menu" aria-expanded={showExportMenu}>
                  <Upload size={16} /> Excel / CSV <ChevronDown size={14} />
                </button>
                {showExportMenu && (
                  <div role="menu" style={{ position: 'absolute', top: 'calc(100% + 0.35rem)', right: 0, zIndex: 30, minWidth: '150px', padding: '0.35rem', border: '1px solid var(--border-color)', borderRadius: '9px', background: 'var(--popover-bg, var(--modal-bg))', boxShadow: '0 8px 24px rgba(15, 23, 42, 0.16)' }}>
                    <button type="button" role="menuitem" onClick={() => { setShowExportMenu(false); exportFile('xlsx'); }} style={{ display: 'block', width: '100%', padding: '0.5rem 0.6rem', border: 0, borderRadius: '6px', background: 'transparent', color: 'var(--text-primary)', textAlign: 'left', cursor: 'pointer' }}>Excel (.xlsx)</button>
                    <button type="button" role="menuitem" onClick={() => { setShowExportMenu(false); exportFile('csv'); }} style={{ display: 'block', width: '100%', padding: '0.5rem 0.6rem', border: 0, borderRadius: '6px', background: 'transparent', color: 'var(--text-primary)', textAlign: 'left', cursor: 'pointer' }}>CSV (.csv)</button>
                  </div>
                )}
              </div>
              <button type="button" className="btn-primary" onClick={() => exportFile('pdf')} style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                <Upload size={16} /> PDF
              </button>
            </>
          ))}
          {isGeneric && viewMode === 'table' && (
            <button type="button" className="btn-secondary" onClick={() => setShowScheduledReportsModal(true)} style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }} aria-expanded={showScheduledReportsModal}>
              <Mail size={16} /> Scheduled Reports
            </button>
          )}
          {viewMode === 'table' && (
            <button type="button" className="btn-secondary" onClick={openCreateSchedule} style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
              <Clock size={16} /> Schedule
            </button>
          )}
        </div>
      </header>

      {/* View Mode Tabs */}
      <div className="reports-page__view-mode-tabs" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '1rem', flexWrap: 'wrap', marginBottom: '1.5rem' }}>
        {viewMode === 'table' ? (
          <div className="reports-page__detail-tabs" style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', flexWrap: 'wrap' }}>
            {DETAIL_TYPES.map(t => (
              <button key={t.value} onClick={() => { setDetailType(t.value); setDetailPage(1); setReportLeadAdvancedFilters([]); setDetailFilters(current => ({ ...current, [t.value]: {} })); }} style={{
                padding: '0.5rem 1rem', borderRadius: '8px', border: 'none', cursor: 'pointer', fontWeight: '500', fontSize: '0.85rem',
                background: detailType === t.value ? 'var(--primary-color, var(--accent-color))' : 'var(--subtle-bg)',
                color: detailType === t.value ? '#fff' : 'var(--text-primary)', transition: 'var(--transition)'
              }}>
                {isGeneric && t.value === 'contacts' ? 'Leads' : t.label}
              </button>
            ))}
            {isGeneric && detailType === 'deals' && (
              <select aria-label="Deal report pipeline" className="input-field" value={pipelineId} onChange={event => { setPipelineId(event.target.value); setDetailPage(1); }}>
                {pipelines.map(pipeline => <option key={pipeline.id} value={pipeline.id}>{pipeline.name}</option>)}
              </select>
            )}
            {isGeneric && Object.values(activeDetailFilters).some(value => String(value || '').trim()) && (
              <button
                type="button"
                className="btn-secondary"
                aria-label="Clear detailed report filters"
                onClick={() => {
                  setDetailFilters(current => ({ ...current, [detailType]: {} }));
                  setDetailPage(1);
                }}
                style={{ display: 'inline-flex', alignItems: 'center', gap: '0.35rem', padding: '0.45rem 0.7rem', fontSize: '0.78rem' }}
              >
                <X size={13} aria-hidden="true" /> Clear filters
              </button>
            )}
          </div>
        ) : <span />}
        <div className="reports-page__view-mode-switch" style={{ display: 'flex', gap: '0.5rem', marginLeft: 'auto' }}>
          <button onClick={() => setViewMode('chart')} style={{ padding: '0.5rem 1.25rem', borderRadius: '8px', border: 'none', cursor: 'pointer', fontWeight: '500', background: viewMode === 'chart' ? 'var(--primary-color, var(--accent-color))' : 'var(--subtle-bg)', color: viewMode === 'chart' ? '#fff' : 'var(--text-primary)', display: 'flex', alignItems: 'center', gap: '0.4rem', transition: 'var(--transition)' }}>
            <BarChart3 size={16} /> Charts
          </button>
          <button onClick={() => setViewMode('table')} style={{ padding: '0.5rem 1.25rem', borderRadius: '8px', border: 'none', cursor: 'pointer', fontWeight: '500', background: viewMode === 'table' ? 'var(--primary-color, var(--accent-color))' : 'var(--subtle-bg)', color: viewMode === 'table' ? '#fff' : 'var(--text-primary)', display: 'flex', alignItems: 'center', gap: '0.4rem', transition: 'var(--transition)' }}>
            <Table size={16} /> Detailed Data
          </button>
        </div>

      </div>

      {showExportColumnDialog && createPortal(
        <div role="dialog" aria-modal="true" aria-labelledby="reports-export-columns-title" onClick={() => setShowExportColumnDialog(false)} style={{ position: 'fixed', inset: 0, zIndex: 1000, display: 'grid', placeItems: 'center', padding: 16, background: 'rgba(15, 23, 42, 0.58)' }}>
          <div onClick={event => event.stopPropagation()} style={{ width: 'min(520px, 100%)', maxHeight: 'min(720px, calc(100vh - 32px))', display: 'flex', flexDirection: 'column', overflow: 'hidden', border: '1px solid var(--border-color)', borderRadius: 12, background: 'var(--modal-bg, #fff)', color: 'var(--text-primary)', boxShadow: '0 18px 45px rgba(0,0,0,.2)' }}>
            <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 12, padding: 20, borderBottom: '1px solid var(--border-color)' }}>
              <div>
                <h2 id="reports-export-columns-title" style={{ margin: 0, fontSize: '1.1rem' }}>Choose export columns</h2>
                <p style={{ margin: '0.35rem 0 0', color: 'var(--text-secondary)', fontSize: '0.85rem' }}>Select the Leads columns to include in this export.</p>
              </div>
              <button type="button" className="btn-secondary" aria-label="Close export column chooser" onClick={() => setShowExportColumnDialog(false)} style={{ padding: '0.3rem 0.55rem' }}>×</button>
            </div>
            <div style={{ display: 'flex', gap: 8, padding: '10px 20px', borderBottom: '1px solid var(--border-color)' }}>
              <button type="button" className="btn-secondary" onClick={() => setSelectedExportColumnKeys(exportColumnOptions.map(column => column.key))}>Select all</button>
              <button type="button" className="btn-secondary" disabled={selectedExportColumnKeys.length === 0} onClick={() => setSelectedExportColumnKeys([])}>Deselect all</button>
            </div>
            <div style={{ padding: '12px 20px', overflowY: 'auto', display: 'grid', gap: 2 }}>
              {[...exportColumnOptions.filter(column => selectedExportColumnKeys.includes(column.key)), ...exportColumnOptions.filter(column => !selectedExportColumnKeys.includes(column.key))].map(column => (
                <label key={column.key} style={{ display: 'flex', alignItems: 'center', gap: 10, minHeight: 38, cursor: 'pointer', fontSize: '0.9rem' }}>
                  <input type="checkbox" checked={selectedExportColumnKeys.includes(column.key)} onChange={() => { setExportColumnWarning(''); setSelectedExportColumnKeys(current => current.includes(column.key) ? current.filter(key => key !== column.key) : [...current, column.key]); }} aria-label={column.label} />
                  <span>{column.label}</span>
                </label>
              ))}
            </div>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, padding: '14px 20px', borderTop: '1px solid var(--border-color)' }}>
              <div>
                <span style={{ color: 'var(--text-secondary)', fontSize: '0.82rem' }}>{selectedExportColumnKeys.length} of {exportColumnOptions.length} columns selected</span>
                {pendingExportFormat === 'pdf' && <div style={{ color: exportColumnWarning ? 'var(--danger-color, #dc2626)' : 'var(--text-secondary)', fontSize: '0.78rem', marginTop: 4 }}>{exportColumnWarning || 'PDF supports up to 8 columns for clear, readable data.'}</div>}
              </div>
              <div style={{ display: 'flex', gap: 8 }}>
                <button type="button" className="btn-secondary" onClick={() => setShowExportColumnDialog(false)}>Cancel</button>
                <button type="button" className="btn-primary" disabled={selectedExportColumnKeys.length === 0} onClick={confirmColumnExport}>Export {pendingExportFormat.toUpperCase()}</button>
              </div>
            </div>
          </div>
        </div>,
        document.body,
      )}

      {viewMode === 'chart' ? (
        <div className="reports-page__overview">
          {/* Controls Sidebar */}
          <div className="card" style={{ minWidth: 0, padding: '1.25rem', display: 'flex', flexDirection: 'column', gap: '1.5rem' }}>
            <h3 style={{ fontSize: '1.25rem', fontWeight: '600', display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
              <Filter size={20} color="var(--primary-color, var(--accent-color))" /> Query Builder
            </h3>

            <div>
              <label style={{ display: 'block', marginBottom: '0.75rem', fontSize: '0.875rem', color: 'var(--text-secondary)', fontWeight: '600' }}>Select Metric</label>
              <div role="group" aria-label="Select Metric" style={{ display: 'grid', gridTemplateColumns: '1fr', gap: '0.5rem' }}>
                {getReportMetricOptions(displayCurrency).map(m => (
                  <button
                    key={m.value}
                    type="button"
                    aria-pressed={metric === m.value}
                    onClick={() => setMetric(m.value)}
                    style={{
                      padding: '0.7rem 0.6rem',
                      borderRadius: '8px',
                      border: `1px solid ${metric === m.value ? 'var(--primary-color, var(--accent-color))' : 'var(--border-color)'}`,
                      background: metric === m.value ? 'var(--primary-color, var(--accent-color))' : 'var(--input-bg)',
                      color: metric === m.value ? '#fff' : 'var(--text-primary)',
                      cursor: 'pointer',
                      fontWeight: metric === m.value ? '600' : '500',
                      fontSize: '0.8rem',
                      minHeight: '42px',
                    }}
                  >
                    {m.label}
                  </button>
                ))}
              </div>
            </div>
            <div className="report-aggregate-card" style={{ '--report-aggregate-font-size': aggregateAmountFontSize, alignSelf: 'stretch', width: '100%', boxSizing: 'border-box', margin: 'auto 0 0', padding: '1.5rem', borderRadius: '12px', textAlign: 'center', overflow: 'hidden' }}>
              <p style={{ color: 'var(--text-secondary)', fontSize: '0.95rem', margin: '0 0 0.75rem', textAlign: 'center' }}>Aggregate Total</p>
              <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: '0.35rem', minWidth: 0, width: '100%' }}>
                {isMoneyMetric && currencies.length > 1 && (
                  <select aria-label="Display currency" value={displayCurrency} onChange={e => setDisplayCurrency(e.target.value)} style={{ display: 'block', alignSelf: 'center', width: '76px', height: '30px', padding: '0 0.3rem', border: '1px solid var(--border-color)', borderRadius: '6px', background: 'var(--input-bg)', color: 'var(--text-primary)', fontSize: '0.68rem' }}>
                    {conversionCurrencies.map(currency => <option key={currency.code} value={currency.code}>{currency.code}</option>)}
                  </select>
                )}
                <h2 style={{ alignSelf: 'center', display: 'block', boxSizing: 'border-box', width: '100%', minWidth: 0, maxWidth: '100%', margin: 0, padding: 0, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'clip', lineHeight: 1.15, fontSize: aggregateAmountFontSize, letterSpacing: '-0.04em', fontWeight: 'bold', color: 'var(--accent-color)', textAlign: 'center' }}>
                  {aggregateTotalValue}
                </h2>
              </div>
            </div>
          </div>

          {/* Chart View */}
          {/* #462: `flex: 1` on the parent card paired with `flexWrap: 'wrap'`
              on the grandparent (so the controls sidebar can wrap on narrow
              viewports) leaves the card's flex-basis ambiguous during the
              first layout pass — Recharts ResponsiveContainer measures parent
              dims and gets width=-1 / height=-1, which it then logs as a
              warning AND draws the SVG outside its bounds (overlapping the
              Scheduled Email Reports table beneath). Fix: pin a deterministic
              pixel height on the chart wrapper instead of `flex: 1` height,
              and add `minWidth: 0` so the card can shrink below its content
              width without forcing a -1 measurement. Mirrors the
              OwnerDashboard.jsx revenue-trend pattern (`<div style={{ height: 220 }}>`). */}
          <div className="card" style={{ minWidth: 0, padding: '2rem', display: 'flex', flexDirection: 'column' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: '2rem' }}>
              <h3 style={{ fontSize: '1.25rem', fontWeight: '600', display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                <PieChartIcon size={20} color="var(--success-color)" /> Data Projection
              </h3>
              <div style={{ display: 'flex', justifyContent: 'flex-end', alignItems: 'flex-start', gap: '1rem', flexWrap: 'wrap' }}>
                <div>
                  <div role="group" aria-label="Visualization" style={{ display: 'flex', gap: '0.5rem' }}>
                    {visualizationOptions.map(({ value, label, Icon, iconStyle }) => (
                      <button
                        key={value}
                        type="button"
                        aria-label={label}
                        aria-pressed={chartType === value}
                        title={label}
                        onClick={() => setChartType(value)}
                        style={{
                          width: '42px',
                          height: '42px',
                          display: 'inline-flex',
                          alignItems: 'center',
                          justifyContent: 'center',
                          borderRadius: '8px',
                          border: `1px solid ${chartType === value ? 'var(--primary-color, var(--accent-color))' : 'var(--border-color)'}`,
                          background: chartType === value ? 'var(--primary-color, var(--accent-color))' : 'var(--input-bg)',
                          color: chartType === value ? '#fff' : 'var(--text-primary)',
                          cursor: 'pointer',
                        }}
                      >
                        <Icon size={18} style={iconStyle} />
                      </button>
                    ))}
                  </div>
                </div>
              </div>
            </div>

            <div className="reports-page__chart-scroll">
            <div className="reports-page__chart-stage" style={{ position: 'relative', height: '450px', minHeight: '350px', minWidth: chartMinWidth }}>
              {loading && data.length > 0 && (
                <div style={{ position: 'absolute', top: '0.5rem', left: '50%', transform: 'translateX(-50%)', zIndex: 2, padding: '0.35rem 0.7rem', borderRadius: '999px', background: 'var(--surface-color)', color: 'var(--text-secondary)', fontSize: '0.75rem', boxShadow: '0 2px 8px rgba(0, 0, 0, 0.08)', pointerEvents: 'none' }}>
                  Refreshing data...
                </div>
              )}
              {loading && data.length === 0 ? (
                <div style={{ position: 'absolute', inset: 0, display: 'flex', alignItems: 'center', justifyContent: 'center', color: 'var(--text-secondary)' }}>Crunching metrics...</div>
              ) : visualizationData.length === 0 ? (
                <div style={{ position: 'absolute', inset: 0, display: 'flex', alignItems: 'center', justifyContent: 'center', color: 'var(--text-secondary)' }}>No data available for this query.</div>
              ) : (
                <ResponsiveContainer width="100%" height="100%" minWidth={0} minHeight={0}>
                  {chartType === 'bar' ? (
                    <BarChart data={data} margin={{ top: 20, right: 75, left: 20, bottom: 20 }}>
                      <CartesianGrid strokeDasharray="3 3" stroke="var(--border-color)" vertical={false} />
                      <XAxis dataKey="name" stroke="var(--text-secondary)" tickLine={false} axisLine={false} interval={0} height={data.length > 6 ? 62 : 30} tick={stageAxisTick} />
                      {/* #462 follow-up: mirror the #439 OwnerDashboard fix —
                          all metrics here (revenue/count/win-rate/expenses) are
                          non-negative; pinning domain=[0,'auto'] silences the
                          Recharts negative-domain warning on all-zero data. */}
                      <YAxis stroke="var(--text-secondary)" tickLine={false} axisLine={false} width={104} tickMargin={8} domain={[0, 'auto']} tickFormatter={val => metric === 'revenue' ? formatMoneyCompact(val, { currency: displayCurrency }) : val} />
                      <Tooltip wrapperStyle={{ zIndex: 9999 }} contentStyle={{ background: 'var(--tooltip-bg)', border: '1px solid var(--border-color)', borderRadius: '8px' }} itemStyle={{ color: 'var(--text-primary)' }} />
                      <Bar dataKey="value" radius={[4, 4, 0, 0]}>
                        {data.map((entry, index) => (
                          <Cell key={`cell-${index}`} fill={chartColor(entry.name, index)} />
                        ))}
                      </Bar>
                    </BarChart>
                  ) : chartType === 'horizontal_bar' ? (
                    <BarChart layout="vertical" data={data} margin={{ top: 20, right: 75, left: 20, bottom: 20 }}>
                      <CartesianGrid strokeDasharray="3 3" stroke="var(--border-color)" horizontal={false} />
                      <XAxis type="number" stroke="var(--text-secondary)" tickLine={false} axisLine={false} domain={[0, 'auto']} tickFormatter={val => metric === 'revenue' ? formatMoneyCompact(val, { currency: displayCurrency }) : val} />
                      <YAxis type="category" dataKey="name" stroke="var(--text-secondary)" tickLine={false} axisLine={false} width={120} />
                      <Tooltip wrapperStyle={{ zIndex: 9999 }} contentStyle={{ background: 'var(--tooltip-bg)', border: '1px solid var(--border-color)', borderRadius: '8px' }} itemStyle={{ color: 'var(--text-primary)' }} />
                      <Bar dataKey="value" radius={[0, 4, 4, 0]}>
                        {data.map((entry, index) => (
                          <Cell key={`cell-${index}`} fill={chartColor(entry.name, index)} />
                        ))}
                      </Bar>
                    </BarChart>
                  ) : chartType === 'pie' || chartType === 'donut' ? (
                    <PieChart>
                      <Pie
                        data={visualizationData}
                        cx="50%"
                        cy="45%"
                        innerRadius={chartType === 'donut' ? '36%' : 0}
                        outerRadius="55%"
                        paddingAngle={0}
                        dataKey="value"
                        nameKey="name"
                        label={visualizationData.length <= 6 ? pieSliceLabel : false}
                        labelLine={visualizationData.length <= 6}
                      >
                        {visualizationData.map((entry, index) => (
                          <Cell key={`cell-${index}`} fill={chartColor(entry.name, index)} />
                        ))}
                      </Pie>
                      {chartType === 'donut' && (
                        <Label
                          position="center"
                          content={({ viewBox }) => {
                            const { cx, cy } = viewBox || {};
                            if (cx == null || cy == null) return null;
                            return (
                              <g>
                                <text x={cx} y={cy - 7} textAnchor="middle" fill="var(--text-secondary)" fontSize="11">Total</text>
                                <text x={cx} y={cy + 15} textAnchor="middle" fill="var(--text-primary)" fontSize="16" fontWeight="700">{donutTotalValue}</text>
                              </g>
                            );
                          }}
                        />
                      )}
                      {visualizationData.length > 0 && (
                        <Legend
                        layout="horizontal"
                        align="center"
                        verticalAlign="bottom"
                        wrapperStyle={{ fontSize: '0.8rem', maxWidth: '92%', overflow: 'hidden' }}
                        formatter={(name) => {
                          const row = visualizationData.find((entry) => String(entry.name) === String(name));
                          const value = Math.max(0, Number(row?.value) || 0);
                          const total = visualizationData.reduce((sum, entry) => sum + Math.max(0, Number(entry.value) || 0), 0);
                          const percent = total > 0 ? Math.round((value / total) * 100) : 0;
                          const groupLabel = 'Deal Stage';
                          const label = `${groupLabel}: ${String(name || 'Unknown')}`;
                          const shortLabel = label.length > 30 ? `${label.slice(0, 29)}…` : label;
                          return `${shortLabel}${total > 0 ? ` (${percent}%)` : ''}`;
                        }}
                      />
                      )}
                      <Tooltip wrapperStyle={{ zIndex: 9999 }} contentStyle={{ background: 'var(--tooltip-bg)', border: '1px solid var(--border-color)', borderRadius: '8px' }} itemStyle={{ color: 'var(--text-primary)' }} />
                    </PieChart>
                  ) : (
                    <LineChart data={data} margin={{ top: 20, right: 75, left: 20, bottom: 20 }}>
                      <CartesianGrid strokeDasharray="3 3" stroke="var(--border-color)" vertical={false} />
                      <XAxis dataKey="name" stroke="var(--text-secondary)" tickLine={false} axisLine={false} interval={0} height={data.length > 6 ? 62 : 30} tick={stageAxisTick} />
                      {/* #462 follow-up: mirror the #439 OwnerDashboard fix —
                          all metrics here (revenue/count/win-rate/expenses) are
                          non-negative; pinning domain=[0,'auto'] silences the
                          Recharts negative-domain warning on all-zero data. */}
                      <YAxis stroke="var(--text-secondary)" tickLine={false} axisLine={false} width={104} tickMargin={8} domain={[0, 'auto']} tickFormatter={val => metric === 'revenue' ? formatMoneyCompact(val, { currency: displayCurrency }) : val} />
                      <Tooltip wrapperStyle={{ zIndex: 9999 }} contentStyle={{ background: 'var(--tooltip-bg)', border: '1px solid var(--border-color)', borderRadius: '8px' }} />
                      <Line type="monotone" dataKey="value" stroke="#10b981" strokeWidth={3} dot={{ r: 4 }} />
                    </LineChart>
                  )}
                </ResponsiveContainer>
              )}
            </div>
            </div>
          </div>
        </div>
      ) : (
        /* Detailed Data Table View */
        <div>
          {!isGeneric && <div style={{ display: 'flex', justifyContent: 'flex-end', marginBottom: '0.6rem' }}>
            <div style={{ display: 'inline-flex', alignItems: 'center', gap: '0.45rem', background: 'var(--subtle-bg)', border: '1px solid var(--border-color)', borderRadius: '10px', padding: '0.3rem 0.4rem 0.3rem 0.7rem', fontSize: '0.75rem', width: 'fit-content', maxWidth: '100%' }}>
              <span style={{ color: 'var(--text-secondary)', whiteSpace: 'nowrap' }}>
                {detailTotal === 0 ? 'No records' : `${(detailPage - 1) * detailLimit + 1}–${Math.min(detailPage * detailLimit, detailTotal)} of ${detailTotal}`}
              </span>
              <select className="input-field" aria-label="Rows per page" value={detailLimit} onChange={e => { setDetailLimit(parseInt(e.target.value) || 10); setDetailPage(1); }} style={{ padding: '0.2rem 0.35rem', fontSize: '0.75rem', borderRadius: '7px', width: 'auto' }}>
                {[5, 10, 20, 50].map(n => <option key={n} value={n}>{n} / page</option>)}
              </select>
              <button className="btn-secondary" aria-label="Previous page" disabled={detailPage <= 1} onClick={() => setDetailPage(p => Math.max(p - 1, 1))} style={{ padding: '0.2rem 0.55rem', fontSize: '0.75rem', borderRadius: '7px', opacity: detailPage <= 1 ? 0.45 : 1, cursor: detailPage <= 1 ? 'not-allowed' : 'pointer' }}>‹ Prev</button>
              <span style={{ fontSize: '0.75rem', color: 'var(--text-primary)', fontWeight: '600', whiteSpace: 'nowrap' }}>{detailPage} / {detailTotalPages}</span>
              <button className="btn-secondary" aria-label="Next page" disabled={detailPage >= detailTotalPages} onClick={() => setDetailPage(p => Math.min(p + 1, detailTotalPages))} style={{ padding: '0.2rem 0.55rem', fontSize: '0.75rem', borderRadius: '7px', opacity: detailPage >= detailTotalPages ? 0.45 : 1, cursor: detailPage >= detailTotalPages ? 'not-allowed' : 'pointer' }}>Next ›</button>
            </div>
          </div>}
          <div className={isGeneric ? `card reports-page__generic-table-card ${detailData.length >= detailLimit ? 'reports-page__generic-table-card--full' : 'reports-page__generic-table-card--partial'}` : undefined}>
          <div className={`reports-page__table-shell${isGeneric ? ' reports-page__table-shell--generic' : ' card'}`}
            style={{
              height: undefined,
              // Let the responsive CSS choose the viewport cap. The previous
              // 560px ceiling prevented large page sizes from using the
              // available height at higher resolutions.
              '--generic-table-height': isGeneric ? `${Math.max(96, Math.min((detailData.length * 52) + 48, 2000))}px` : undefined,
              maxHeight: isGeneric ? 'none' : '400px',
              overflowY: 'hidden',
              overflowX: 'auto',
              position: 'relative',
              isolation: 'isolate',
            }}
          >
            {detailLoading ? (
              <div style={{ padding: '2rem', textAlign: 'center', color: 'var(--text-secondary)' }}>Loading data...</div>
            ) : (
              <table aria-hidden={detailData.length === 0 ? 'true' : undefined} className={`stable-table reports-page__detail-table-fixed${isGeneric && detailType === 'contacts' ? ' reports-page__detail-table-fixed--generic-contacts' : ''}${isGeneric && detailType !== 'contacts' ? ' reports-page__detail-table-fixed--selectable' : ''}`} style={{ display: isGeneric ? 'table' : 'block', width: isGeneric ? 'max-content' : '100%', minWidth: isGeneric ? '100%' : '760px', '--generic-report-table-min-width': isGeneric && detailType === 'contacts' ? `${reportLeadTableMinWidth}px` : undefined, borderCollapse: 'separate', borderSpacing: 0, tableLayout: isGeneric ? 'auto' : 'fixed', textAlign: 'left', fontSize: '0.85rem', backgroundColor: 'var(--surface-color, #fff)' }}>
                <colgroup>
                  {activeDetailColumnWidths.map((width, index) => <col key={`detail-column-${index}`} style={{ width: isGeneric ? 'auto' : `${width}%` }} />)}
                </colgroup>
                <thead style={{ display: isGeneric ? 'table-header-group' : 'table', width: isGeneric ? 'auto' : '100%', tableLayout: 'fixed', backgroundColor: 'var(--modal-bg, #fff)', opacity: 1 }}>
                  <tr style={{ display: isGeneric ? 'table-row' : 'table', width: isGeneric ? 'auto' : '100%', tableLayout: 'fixed', borderBottom: '1px solid var(--border-color)', backgroundColor: 'var(--table-header-bg)' }}>
                    {isGeneric && detailType !== 'contacts' && (
                      <th style={{ ...thStyle, position: 'sticky', top: 0, zIndex: 40, backgroundColor: 'var(--modal-bg)', width: 48, minWidth: 48, textAlign: 'center', verticalAlign: 'middle' }}>
                        <input
                          type="checkbox"
                          style={{ display: 'block', margin: '0 auto' }}
                          checked={allReportLeadsSelected}
                          ref={input => { if (input) input.indeterminate = someReportLeadsSelected && !allReportLeadsSelected; }}
                          onChange={toggleAllReportLeads}
                          aria-label={`Select all report ${detailType}`}
                        />
                      </th>
                    )}
                    {detailType === 'deals' && <>
                      <th
                        style={{
                          ...thStyle,
                          position: 'sticky',
                          top: 0,
                          zIndex: 10,
                          backgroundColor: 'var(--modal-bg)',
                        }}
                      >
                        Title
                      </th>

                      <th
                        style={{
                          ...numericThStyle,
                          position: 'sticky',
                          top: 0,
                          zIndex: 10,
                          backgroundColor: 'var(--modal-bg)',
                        }}
                      >
                        <span style={{ display: 'inline-flex', alignItems: 'center', gap: '0.45rem' }}>
                          <span>Amount</span>
                          {isGeneric && (
                            <select
                              aria-label="Deal amount currency"
                              value={displayCurrency}
                              onChange={event => setDisplayCurrency(event.target.value)}
                              style={{ padding: '0.2rem 0.3rem', border: '1px solid var(--border-color)', borderRadius: '6px', background: 'var(--input-bg)', color: 'var(--text-primary)', fontSize: '0.72rem', fontWeight: 600 }}
                            >
                              {conversionCurrencies.map(currency => <option key={currency.code} value={currency.code}>{currency.code}</option>)}
                            </select>
                          )}
                        </span>
                      </th>
                      <th
                        style={{
                          ...thStyle,
                          position: 'sticky',
                          top: 0,
                          zIndex: 10,
                          backgroundColor: 'var(--modal-bg)',
                        }}
                      >
                        {detailHeader('Stage', 'stage')}
                      </th>

                      <th
                        style={{
                          ...thStyle,
                          position: 'sticky',
                          top: 0,
                          zIndex: 10,
                          backgroundColor: 'var(--modal-bg)',
                        }}
                      >
                        {detailHeader('Owner', 'owner')}
                      </th>
                      <th
                        style={{
                          ...thStyle,
                          position: 'sticky',
                          top: 0,
                          zIndex: 10,
                          backgroundColor: 'var(--modal-bg)',
                        }}
                      >
                        {detailHeader('Contact', 'contact')}
                      </th>

                      {isGeneric && <th
                        style={{
                          ...numericThStyle,
                          position: 'sticky',
                          top: 0,
                          zIndex: 10,
                          backgroundColor: 'var(--modal-bg)',
                        }}
                      >
                        Expected Close
                      </th>}

                      <th
                        style={{
                          ...numericThStyle,
                          position: 'sticky',
                          top: 0,
                          zIndex: 10,
                          backgroundColor: 'var(--modal-bg)',
                        }}
                      >
                        Created
                      </th>
                    </>}
                    {detailType === 'contacts' && isGeneric && <>
                      {genericReportLeadColumns.map(column => (
                        <th key={column.key} style={{ ...thStyle, position: 'sticky', top: 0, zIndex: 10, backgroundColor: 'var(--modal-bg)', borderRight: '1px solid var(--border-color)', minWidth: `${getReportLeadColumnWidth(column.key)}px` }}>
                          <span style={{ display: 'inline-flex', alignItems: 'center', gap: '0.45rem', minWidth: 0 }}>
                            {column.key === 'name' && (
                              <input
                                type="checkbox"
                                checked={allReportLeadsSelected}
                                ref={input => { if (input) input.indeterminate = someReportLeadsSelected && !allReportLeadsSelected; }}
                                onChange={toggleAllReportLeads}
                                onClick={event => event.stopPropagation()}
                                aria-label="Select all report leads"
                              />
                            )}
                            {['status', 'source', 'assignedTo'].includes(column.key)
                              ? detailHeader(column.label, column.key)
                              : <span style={{ display: 'inline-block', flex: '0 0 auto', minWidth: 0, whiteSpace: 'nowrap', color: 'var(--text-primary)' }}>{column.label}</span>}
                            <span role="separator" aria-orientation="vertical" aria-hidden="true" title={`Drag to resize ${column.label}`} onMouseDown={event => startReportLeadColumnResize(column.key, event)} style={{ flex: '0 0 auto', width: 7, height: 28, marginLeft: 'auto', cursor: 'col-resize', touchAction: 'none' }} />
                          </span>
                        </th>
                      ))}
                    </>}
                    {detailType === 'contacts' && !isGeneric && <>
                      {/* #593: "AI Score" column → "Lead Score" — score is rules-based (leadScoringEngine.js). */}
                      <th
                        style={{
                          ...thStyle,
                          position: 'sticky',
                          top: 0,
                          zIndex: 10,
                          backgroundColor: 'var(--modal-bg)',
                        }}
                      >
                        Name
                      </th>

                      <th
                        style={{
                          ...thStyle,
                          position: 'sticky',
                          top: 0,
                          zIndex: 10,
                          backgroundColor: 'var(--modal-bg)',
                        }}
                      >
                        Email
                      </th>
                      <th
                        style={{
                          ...thStyle,
                          position: 'sticky',
                          top: 0,
                          zIndex: 10,
                          backgroundColor: 'var(--modal-bg)',
                        }}
                      >
                        Company
                      </th>

                      <th
                        style={{
                          ...thStyle,
                          position: 'sticky',
                          top: 0,
                          zIndex: 10,
                          backgroundColor: 'var(--modal-bg)',
                        }}
                      >
                        {detailHeader('Status', 'status')}
                      </th>
                      <th
                        style={{
                          ...thStyle,
                          position: 'sticky',
                          top: 0,
                          zIndex: 10,
                          backgroundColor: 'var(--modal-bg)',
                        }}
                      >
                        {detailHeader('Source', 'source')}
                      </th>

                      <th
                        style={{
                          ...thStyle,
                          position: 'sticky',
                          top: 0,
                          zIndex: 10,
                          backgroundColor: 'var(--modal-bg)',
                        }}
                      >
                        {detailHeader(isGeneric ? 'Sales Owner' : 'Assigned To', 'assignedTo')}
                      </th>


                      <th
                        style={{
                          ...numericThStyle,
                          position: 'sticky',
                          top: 0,
                          zIndex: 10,
                          backgroundColor: 'var(--modal-bg)',
                        }}
                      >
                        Lead Score
                      </th>

                      {isGeneric && (
                        <th
                          style={{
                            ...numericThStyle,
                            position: 'sticky',
                            top: 0,
                            zIndex: 10,
                            backgroundColor: 'var(--modal-bg)',
                          }}
                        >
                          Created
                        </th>
                      )}

                    </>}
                    {detailType === 'tasks' && <>
                      <th
                        style={{
                          ...thStyle,
                          position: 'sticky',
                          top: 0,
                          zIndex: 10,
                          backgroundColor: 'var(--modal-bg)',
                        }}
                      >
                        Title
                      </th>

                      <th
                        style={{
                          ...thStyle,
                          position: 'sticky',
                          top: 0,
                          zIndex: 10,
                          backgroundColor: 'var(--modal-bg)',
                        }}
                      >
                        Status
                      </th>

                      <th
                        style={{
                          ...thStyle,
                          position: 'sticky',
                          top: 0,
                          zIndex: 10,
                          backgroundColor: 'var(--modal-bg)',
                        }}
                      >
                        Priority
                      </th>

                      <th
                        style={{
                          ...thStyle,
                          position: 'sticky',
                          top: 0,
                          zIndex: 10,
                          backgroundColor: 'var(--modal-bg)',
                        }}
                      >
                        Assignee
                      </th>

                      <th
                        style={{
                          ...numericThStyle,
                          position: 'sticky',
                          top: 0,
                          zIndex: 10,
                          backgroundColor: 'var(--modal-bg)',
                        }}
                      >
                        Due Date
                      </th>


                    </>}
                    {detailType === 'calls' && <>
                      <th
                        style={{
                          ...thStyle,
                          position: 'sticky',
                          top: 0,
                          zIndex: 10,
                          backgroundColor: 'var(--modal-bg)',
                        }}
                      >
                        Contact
                      </th>

                      <th
                        style={{
                          ...numericThStyle,
                          position: 'sticky',
                          top: 0,
                          zIndex: 10,
                          backgroundColor: 'var(--modal-bg)',
                        }}
                      >
                        Duration
                      </th>

                      <th
                        style={{
                          ...thStyle,
                          position: 'sticky',
                          top: 0,
                          zIndex: 10,
                          backgroundColor: 'var(--modal-bg)',
                        }}
                      >
                        {detailHeader('Direction', 'direction')}
                      </th>

                      <th
                        style={{
                          ...thStyle,
                          position: 'sticky',
                          top: 0,
                          zIndex: 10,
                          backgroundColor: 'var(--modal-bg)',
                        }}
                      >
                        {detailHeader('Agent', 'agent')}
                      </th>

                      <th
                        style={{
                          ...numericThStyle,
                          position: 'sticky',
                          top: 0,
                          zIndex: 10,
                          backgroundColor: 'var(--modal-bg)',
                        }}
                      >
                        Date
                      </th>

                    </>}
                    {detailType === 'invoices' && <>
                      <th
                        style={{
                          ...thStyle,
                          position: 'sticky',
                          top: 0,
                          zIndex: 10,
                          backgroundColor: 'var(--modal-bg)',
                        }}
                      >
                        Invoice #
                      </th>

                      <th
                        style={{
                          ...numericThStyle,
                          position: 'sticky',
                          top: 0,
                          zIndex: 10,
                          backgroundColor: 'var(--modal-bg)',
                        }}
                      >
                        Amount
                      </th>

                      <th
                        style={{
                          ...thStyle,
                          position: 'sticky',
                          top: 0,
                          zIndex: 10,
                          backgroundColor: 'var(--modal-bg)',
                        }}
                      >
                        {detailHeader('Status', 'status')}
                      </th>

                      <th
                        style={{
                          ...thStyle,
                          position: 'sticky',
                          top: 0,
                          zIndex: 10,
                          backgroundColor: 'var(--modal-bg)',
                        }}
                      >
                        {detailHeader('Contact', 'contact')}
                      </th>

                      {isGeneric && <th
                        style={{
                          ...numericThStyle,
                          position: 'sticky',
                          top: 0,
                          zIndex: 10,
                          backgroundColor: 'var(--modal-bg)',
                        }}
                      >
                        Issued
                      </th>}

                      <th
                        style={{
                          ...numericThStyle,
                          position: 'sticky',
                          top: 0,
                          zIndex: 10,
                          backgroundColor: 'var(--modal-bg)',
                        }}
                      >
                        Due Date
                      </th>
                    </>}
                    {detailType === 'expenses' && <>
                      <th
                        style={{
                          ...thStyle,
                          position: 'sticky',
                          top: 0,
                          zIndex: 10,
                          backgroundColor: 'var(--modal-bg)',
                        }}
                      >
                        Title
                      </th>

                      <th
                        style={{
                          ...numericThStyle,
                          position: 'sticky',
                          top: 0,
                          zIndex: 10,
                          backgroundColor: 'var(--modal-bg)',
                        }}
                      >
                        Amount
                      </th>

                      <th
                        style={{
                          ...thStyle,
                          position: 'sticky',
                          top: 0,
                          zIndex: 10,
                          backgroundColor: 'var(--modal-bg)',
                        }}
                      >
                        {detailHeader('Category', 'category')}
                      </th>

                      <th
                        style={{
                          ...thStyle,
                          position: 'sticky',
                          top: 0,
                          zIndex: 10,
                          backgroundColor: 'var(--modal-bg)',
                        }}
                      >
                        {detailHeader('Status', 'status')}
                      </th>

                      <th
                        style={{
                          ...thStyle,
                          position: 'sticky',
                          top: 0,
                          zIndex: 10,
                          backgroundColor: 'var(--modal-bg)',
                        }}
                      >
                        {detailHeader('Submitted By', 'submittedBy')}
                      </th>
                    </>}
                  </tr>
                </thead>
                <tbody
                  ref={isGeneric ? detailBodyScrollRef : undefined}
                  style={{ display: isGeneric ? 'table-row-group' : 'block', width: isGeneric ? 'auto' : '100%', maxHeight: 'calc(400px - 3.5rem)', overflowY: isGeneric ? 'visible' : 'auto', overflowX: 'hidden', scrollbarGutter: 'stable' }}
                >
                  {detailData.length === 0 && (
                    <tr style={{ display: isGeneric ? 'table-row' : 'table', width: isGeneric ? 'auto' : '100%', tableLayout: 'fixed' }}>
                      <td colSpan={activeDetailColumnWidths.length + (isGeneric && detailType !== 'contacts' ? 1 : 0)} style={{ ...tdStyle, padding: '1.5rem', textAlign: 'center', color: 'var(--text-secondary)' }}>
                        No records found for the selected period.
                      </td>
                    </tr>
                  )}
                  {detailData.map((row, i) => (
                    <tr key={row.id || i} style={{ display: isGeneric ? 'table-row' : 'table', width: isGeneric ? 'auto' : '100%', tableLayout: 'fixed', borderBottom: '1px solid var(--border-color)' }} className="table-row-hover">
                      {isGeneric && detailType !== 'contacts' && (
                        <td style={{ ...tdStyle, width: 48, minWidth: 48, textAlign: 'center', verticalAlign: 'middle' }}>
                          <input
                            type="checkbox"
                            style={{ display: 'block', margin: '0 auto' }}
                            checked={selectedReportLeadIdSet.has(row.id)}
                            onChange={() => toggleReportLeadSelection(row.id)}
                            aria-label={`Select report ${detailType} row ${row.id}`}
                          />
                        </td>
                      )}
                      {detailType === 'deals' && <>
                        <td style={tdStyle}>{row.title}</td>
                        <td style={{ ...numericTdStyle, fontWeight: '600', color: 'var(--success-color)' }}>{formatDetailDealAmount(row)}</td>
                        <td style={tdStyle}><StageBadge stage={row.stage} /></td>
                        <td style={tdStyle}>{row.owner?.name || '—'}</td>
                        <td style={tdStyle}>{row.contact?.name || '—'}</td>
                        {isGeneric && <td style={numericTdStyle}>{row.expectedClose ? fmtDateOnly(row.expectedClose) : '—'}</td>}
                        <td style={numericTdStyle}>{formatReportTimestamp(row.createdAt)}</td>
                      </>}
                      {detailType === 'contacts' && isGeneric && <>
                        {genericReportLeadColumns.map(column => {
                          const value = reportLeadCellValue(row, column.key);
                          return (
                            <td key={column.key} style={{ ...(column.key === 'name' ? { ...tdStyle, fontWeight: '500' } : tdStyle), borderRight: '1px solid var(--border-color)', minWidth: `${getReportLeadColumnWidth(column.key)}px`, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                              <span style={{ display: 'inline-flex', alignItems: 'center', gap: '0.45rem', minWidth: 0, maxWidth: '100%' }}>
                                {column.key === 'name' && (
                                  <input
                                    type="checkbox"
                                    checked={selectedReportLeadIdSet.has(row.id)}
                                    onChange={() => toggleReportLeadSelection(row.id)}
                                    onClick={event => event.stopPropagation()}
                                    aria-label={`Select report lead ${row.name || row.id}`}
                                  />
                                )}
                                {column.key === 'status' ? <StatusBadge status={genericLeadStatusLabel(row.status)} /> : value}
                              </span>
                            </td>
                          );
                        })}
                      </>}
                      {detailType === 'contacts' && !isGeneric && <>
                        <td style={{ ...tdStyle, fontWeight: '500' }}>{row.name}</td>
                        <td style={tdStyle}>{row.email}</td>
                        <td style={tdStyle}>{row.company || '—'}</td>
                        <td style={tdStyle}><StatusBadge status={isGeneric ? genericLeadStatusLabel(row.status) : row.status} /></td>
                        <td style={tdStyle}>{row.source || '—'}</td>
                        <td style={tdStyle}>{row.assignedTo?.name || '—'}</td>
                        <td style={numericTdStyle}>{row.aiScore}</td>
                        {isGeneric && <td style={numericTdStyle}>{fmtDate(row.createdAt)}</td>}
                      </>}
                      {detailType === 'tasks' && <>
                        <td style={tdStyle}>{row.title}</td>
                        <td style={tdStyle}><StatusBadge status={row.status} /></td>
                        <td style={tdStyle}>{row.priority}</td>
                        <td style={tdStyle}>{row.user?.name || '—'}</td>
                        <td style={numericTdStyle}>{row.dueDate ? formatReportTimestamp(row.dueDate) : '—'}</td>
                      </>}
                      {detailType === 'calls' && <>
                        <td style={tdStyle}>{row.contact?.name || '—'}</td>
                        <td style={numericTdStyle}>{Math.floor(row.duration / 60)}m {row.duration % 60}s</td>
                        <td style={tdStyle}>{row.direction}</td>
                        <td style={tdStyle}>{row.user?.name || '—'}</td>
                        <td style={numericTdStyle}>{formatReportTimestamp(row.createdAt)}</td>
                      </>}
                      {detailType === 'invoices' && <>
                        <td style={tdStyle}>{row.invoiceNum}</td>
                        <td style={{ ...numericTdStyle, fontWeight: '600' }}>{formatMoney(row.amount || 0)}</td>
                        <td style={tdStyle}><StatusBadge status={row.status} /></td>
                        <td style={tdStyle}>{row.contact?.name || '—'}</td>
                        {isGeneric && <td style={numericTdStyle}>{row.issuedDate ? formatReportTimestamp(row.issuedDate) : '—'}</td>}
                        <td style={numericTdStyle}>{row.dueDate ? fmtDateOnly(row.dueDate) : '—'}</td>
                      </>}
                      {detailType === 'expenses' && <>
                        <td style={tdStyle}>{row.title}</td>
                        <td style={{ ...numericTdStyle, fontWeight: '600' }}>{formatMoney(row.amount || 0)}</td>
                        <td style={tdStyle}>{row.category}</td>
                        <td style={tdStyle}><StatusBadge status={row.status} /></td>
                        <td style={tdStyle}>{row.user?.name || '—'}</td>
                      </>}
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
          {isGeneric && !detailLoading && detailTotal > 0 && (
            <div className="reports-page__generic-pagination">
              <p>
                Showing {(detailPage - 1) * detailLimit + 1}-{Math.min(detailPage * detailLimit, detailTotal)} of {detailTotal} records
                {selectedReportLeadIds.length > 0 && (
                  <span style={{ marginLeft: '0.75rem', fontWeight: 600 }}>
                    {selectedReportLeadIds.length} {selectedReportLeadIds.length === 1 ? 'row' : 'rows'} selected
                  </span>
                )}
              </p>
              <div className="reports-page__generic-pagination-controls">
                {isGeneric && (
                  <FilterPanel
                    fieldsUrl="/api/contacts/filter-fields"
                    valuesUrl={field => `/api/contacts/filter-values/${field}?includeCrmStatuses=true`}
                    filters={reportLeadAdvancedFilters}
                    onChange={filters => { setReportLeadAdvancedFilters(filters); setDetailPage(1); }}
                    triggerLabel="Filter by"
                    triggerIcon={<><Filter size={14} /><ChevronDown size={12} /></>}
                    showSelectedFilters={false}
                    showCountBadge
                    layoutVariant="freshsales"
                    panelClassName="filter-panel-generic"
                    clearSectionsOnReset
                    promoteAddedSections
                    pinSelectedValues
                    preserveDraftsOnClose
                    closeOnOutsideClick={false}
                    allowedFieldKeys={detailType === 'contacts' ? undefined : [...reportFilterKeys]}
                    allowedFieldDefinitions={detailType === 'contacts' ? undefined : reportFilterDefinitions}
                    allowedValueOptions={detailType === 'contacts' ? undefined : reportFilterOptions}
                    buttonStyle={{ display: 'inline-flex', alignItems: 'center', gap: '0.35rem', padding: '0.5rem 0.75rem', border: '1px solid var(--border-color)', borderRadius: '8px', background: 'var(--surface-color)', color: 'var(--text-primary)', cursor: 'pointer', fontWeight: 600, fontSize: '0.82rem' }}
                  />
                )}
                {detailType === 'contacts' && (
                  <div className="reports-page__customize-table-slot" style={{ display: 'inline-flex', alignItems: 'center', flex: '0 0 auto', marginRight: '0.75rem' }}>
                    <ColumnPicker
                      tableKey="leads"
                      triggerLabel="Customize table"
                      hiddenColumnKeys={REPORT_HIDDEN_COLUMN_KEYS}
                      onColumnsChange={columns => setReportLeadColumns(columns)}
                      onAvailableColumnsChange={columns => setReportLeadColumnCatalog(columns)}
                    />
                  </div>
                )}
                <label>
                  <span>Rows per page</span>
                  <select
                    aria-label="Rows per page"
                    value={isCustomDetailLimit ? 'custom' : detailLimit}
                    onChange={e => {
                      if (e.target.value === 'custom') {
                        setCustomDetailLimit(String(detailLimit));
                        setIsCustomDetailLimit(true);
                        return;
                      }
                      setIsCustomDetailLimit(false);
                      setDetailLimit(parseInt(e.target.value, 10) || 10);
                      setDetailPage(1);
                    }}
                  >
                    {GENERIC_DETAIL_LIMIT_OPTIONS.map(n => <option key={n} value={n}>{n}</option>)}
                    <option value="custom">Custom</option>
                  </select>
                  {isCustomDetailLimit && (
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: '0.35rem', marginLeft: '0.4rem' }}>
                      <input
                        type="number"
                        min="1"
                        max="1000"
                        aria-label="Custom rows per page"
                        value={customDetailLimit}
                        onChange={e => setCustomDetailLimit(e.target.value)}
                        style={{ width: '4.5rem' }}
                      />
                      <button
                        type="button"
                        onClick={() => {
                          const value = Math.min(1000, Math.max(1, parseInt(customDetailLimit, 10) || detailLimit));
                          setDetailLimit(value);
                          setCustomDetailLimit(String(value));
                          setDetailPage(1);
                        }}
                      >
                        Apply
                      </button>
                    </span>
                  )}
                </label>
                <button type="button" aria-label="Previous page" disabled={detailPage <= 1} onClick={() => setDetailPage(p => Math.max(p - 1, 1))}>
                  Previous
                </button>
                <span>Page {detailPage} of {detailTotalPages}</span>
                <button type="button" aria-label="Next page" disabled={detailPage >= detailTotalPages} onClick={() => setDetailPage(p => Math.min(p + 1, detailTotalPages))}>
                  Next
                </button>
              </div>
            </div>
          )}
          </div>
        </div>
      )}

      {/* Scheduled Reports Section */}
      {viewMode === 'table' && (!isGeneric || showScheduledReportsModal) && (schedules.length > 0 || schedTotal > 0) && (
        <div
          className={`reports-page__schedule${isGeneric ? ' reports-page__schedule-modal' : ''}`}
          onClick={isGeneric ? event => { if (event.target === event.currentTarget) setShowScheduledReportsModal(false); } : undefined}
          style={isGeneric
            ? { position: 'fixed', inset: 0, zIndex: 120, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '1rem', background: 'var(--overlay-bg)', backdropFilter: 'blur(5px)' }
            : { marginTop: '2rem' }}
        >
          <div
            className={isGeneric ? 'card' : undefined}
            onClick={isGeneric ? event => event.stopPropagation() : undefined}
            style={isGeneric
              ? { width: 'min(1280px, 96vw)', maxHeight: '88vh', overflow: 'auto', padding: '1.25rem' }
              : undefined}
          >
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.75rem', marginBottom: '1rem', flexWrap: 'wrap' }}>
            <h3 style={{ fontSize: '1.1rem', fontWeight: '600', display: 'flex', alignItems: 'center', gap: '0.5rem', margin: 0 }}>
              <Mail size={18} color="var(--accent-color)" /> Scheduled Email Reports
            </h3>
            <div style={{ marginLeft: 'auto', display: 'flex', alignItems: 'center', gap: '0.65rem', flexWrap: 'wrap', justifyContent: 'flex-end' }}>
            <div style={{ display: 'inline-flex', alignItems: 'center', gap: '0.45rem', background: 'var(--subtle-bg)', border: '1px solid var(--border-color)', borderRadius: '10px', padding: '0.3rem 0.4rem 0.3rem 0.7rem', fontSize: '0.75rem', width: 'fit-content' }}>
              <span style={{ color: 'var(--text-secondary)', whiteSpace: 'nowrap' }}>
                {schedTotal === 0 ? 'No schedules' : `${(schedPage - 1) * schedLimit + 1}–${Math.min(schedPage * schedLimit, schedTotal)} of ${schedTotal}`}
              </span>
              <select className="input-field" aria-label="Schedules per page" value={schedLimit} onChange={e => { setSchedLimit(parseInt(e.target.value) || 10); setSchedPage(1); }} style={{ padding: '0.2rem 0.35rem', fontSize: '0.75rem', borderRadius: '7px', width: 'auto' }}>
                {[5, 10, 20, 50].map(n => <option key={n} value={n}>{n} / page</option>)}
              </select>
              <button className="btn-secondary" aria-label="Previous page" disabled={schedPage <= 1} onClick={() => setSchedPage(p => Math.max(p - 1, 1))} style={{ padding: '0.2rem 0.55rem', fontSize: '0.75rem', borderRadius: '7px', opacity: schedPage <= 1 ? 0.45 : 1, cursor: schedPage <= 1 ? 'not-allowed' : 'pointer' }}>‹ Prev</button>
              <span style={{ fontSize: '0.75rem', color: 'var(--text-primary)', fontWeight: '600', whiteSpace: 'nowrap' }}>{schedPage} / {schedTotalPages}</span>
              <button className="btn-secondary" aria-label="Next page" disabled={schedPage >= schedTotalPages} onClick={() => setSchedPage(p => Math.min(p + 1, schedTotalPages))} style={{ padding: '0.2rem 0.55rem', fontSize: '0.75rem', borderRadius: '7px', opacity: schedPage >= schedTotalPages ? 0.45 : 1, cursor: schedPage >= schedTotalPages ? 'not-allowed' : 'pointer' }}>Next ›</button>
            </div>
            {isGeneric && (
              <button type="button" onClick={refreshSchedules} className="btn-secondary" title="Refresh scheduled reports" aria-label="Refresh scheduled reports" style={{ display: 'inline-flex', alignItems: 'center', gap: '0.35rem', padding: '0.35rem 0.65rem' }}>
                <RefreshCw size={14} /> Refresh
              </button>
            )}
            {isGeneric && (
              <button type="button" onClick={() => setShowScheduledReportsModal(false)} className="btn-secondary" style={{ padding: '0.35rem 0.75rem' }}>Close</button>
            )}
            </div>
          </div>
          <div className="reports-page__table-shell card" style={{
            maxHeight: '400px',
            overflowY: 'auto',
            overflowX: 'auto',
            position: 'relative',
            isolation: 'isolate',
          }}>
            <table className="stable-table reports-page__schedule-table" style={{
              borderCollapse: 'separate',
              borderSpacing: 0,
              textAlign: 'left',
              tableLayout: 'fixed',
              fontSize: '0.85rem',
              width: '100%',
              minWidth: 0,
            }}>
              <colgroup>
                <col style={{ width: '13%' }} />
                <col style={{ width: '13%' }} />
                <col style={{ width: '15%' }} />
                <col style={{ width: '7%' }} />
                <col style={{ width: '17%' }} />
                <col style={{ width: '12%' }} />
                <col style={{ width: '8%' }} />
                <col style={{ width: '15%' }} />
              </colgroup>

              <thead style={{
                position: 'sticky',
                top: 0,
                zIndex: 20,
              }}>
                <tr style={{ borderBottom: '1px solid var(--border-color)', backgroundColor: 'var(--table-header-bg)' }}>
                  <th
                    style={{
                      ...thStyle,
                      position: 'sticky',
                      top: 0,
                      zIndex: 21,
                      background: 'var(--modal-bg)',
                      boxShadow: '0 1px 0 var(--border-color)',
                      whiteSpace: 'nowrap',
                    }}
                  >
                    Name
                  </th>

                  <th
                    style={{
                      ...thStyle,
                      position: 'sticky',
                      top: 0,
                      zIndex: 21,
                      background: 'var(--modal-bg)',
                      boxShadow: '0 1px 0 var(--border-color)',
                      whiteSpace: 'nowrap',
                    }}
                  >
                    Type
                  </th>

                  <th
                    style={{
                      ...thStyle,
                      position: 'sticky',
                      top: 0,
                      zIndex: 21,
                      background: 'var(--modal-bg)',
                      boxShadow: '0 1px 0 var(--border-color)',
                      whiteSpace: 'nowrap',
                    }}
                  >
                    Frequency
                  </th>

                  <th
                    style={{
                      ...thStyle,
                      position: 'sticky',
                      top: 0,
                      zIndex: 21,
                      background: 'var(--modal-bg)',
                      boxShadow: '0 1px 0 var(--border-color)',
                      whiteSpace: 'nowrap',
                    }}
                  >
                    Format
                  </th>

                  <th
                    style={{
                      ...thStyle,
                      position: 'sticky',
                      top: 0,
                      zIndex: 21,
                      background: 'var(--modal-bg)',
                      boxShadow: '0 1px 0 var(--border-color)',
                      whiteSpace: 'nowrap',
                    }}
                  >
                    Recipients
                  </th>

                  <th
                    style={{
                      ...numericThStyle,
                      position: 'sticky',
                      top: 0,
                      zIndex: 21,
                      background: 'var(--modal-bg)',
                      boxShadow: '0 1px 0 var(--border-color)',
                      whiteSpace: 'nowrap',
                    }}
                  >
                    Last Run
                  </th>

                  <th
                    style={{
                      ...thStyle,
                      position: 'sticky',
                      top: 0,
                      zIndex: 21,
                      background: 'var(--modal-bg)',
                      boxShadow: '0 1px 0 var(--border-color)',
                      whiteSpace: 'nowrap',
                    }}
                  >
                    Status
                  </th>

                  <th
                    style={{
                      ...thStyle,
                      textAlign: 'center',
                      position: 'sticky',
                      top: 0,
                      zIndex: 21,
                      background: 'var(--modal-bg)',
                      boxShadow: '0 1px 0 var(--border-color)',
                      whiteSpace: 'nowrap',
                    }}
                  >
                    Actions
                  </th>
                </tr>
              </thead>


              <tbody>
                {schedules.map(s => (
                  <tr key={s.id} style={{ borderBottom: '1px solid var(--border-color)' }} className="table-row-hover">
                    <td style={{ ...tdStyle }} title={s.name || ''}>{s.name}</td>
                    <td style={tdStyle} title={formatScheduledReportTypes(s.reportType)}>{formatScheduledReportTypes(s.reportType)}</td>
                    <td style={tdStyle} title={formatScheduleFrequency(s.frequency, s.cronExpression)}>{formatScheduleFrequency(s.frequency, s.cronExpression)}</td>
                    <td style={tdStyle} title={s.format || ''}>{s.format}</td>
                    <td
                      title={formatScheduleRecipients(s.recipients)}
                      style={{
                      ...tdStyle,
                      whiteSpace: 'nowrap',
                      overflow: 'hidden',
                      textOverflow: 'ellipsis',
                    }}>{formatScheduleRecipients(s.recipients)}</td>
                    <td style={numericTdStyle} title={s.lastRunAt ? fmtDateTimeValue(s.lastRunAt) : 'Never'}>{s.lastRunAt ? fmtDateTimeValue(s.lastRunAt) : 'Never'}</td>
                    <td style={tdStyle} title={s.enabled ? 'Active' : 'Paused'}>
                      <span
                        className={`report-schedule-status-badge ${s.enabled ? 'report-schedule-status-badge--active' : 'report-schedule-status-badge--paused'}`}
                        style={{ padding: '0.2rem 0.6rem', borderRadius: '999px', fontSize: '0.7rem', fontWeight: 'bold' }}
                      >
                        {s.enabled ? 'Active' : 'Paused'}
                      </span>
                    </td>
                    {/* #127 polish: was `display: flex` directly on the <td>, which
                        breaks the table layout (the row collapses). Move flex onto a
                        wrapping div so the cell still behaves as a table cell. */}
                    <td style={{ ...tdStyle, paddingLeft: '0.5rem', paddingRight: '0.5rem', textAlign: 'center', verticalAlign: 'middle' }}>
                      <div style={{ display: 'flex', alignItems: 'center', flexWrap: 'nowrap', gap: '0.65rem', justifyContent: 'center', whiteSpace: 'nowrap' }}>
                        <button onClick={() => handleEditSchedule(s)} style={{ display: 'inline-flex', alignItems: 'center', padding: 0, lineHeight: 1.2, background: 'none', border: 'none', cursor: 'pointer', color: 'var(--primary-color, var(--accent-color))', fontSize: '0.8rem', whiteSpace: 'nowrap' }}>
                          Edit
                        </button>
                        <button onClick={() => handleToggleSchedule(s.id)} style={{ display: 'inline-flex', alignItems: 'center', padding: 0, lineHeight: 1.2, background: 'none', border: 'none', cursor: 'pointer', color: 'var(--primary-color, var(--accent-color))', fontSize: '0.8rem', whiteSpace: 'nowrap' }}>
                          {s.enabled ? 'Pause' : 'Enable'}
                        </button>
                        <button onClick={() => handleDeleteSchedule(s.id)} className="report-error-text" style={{ display: 'inline-flex', alignItems: 'center', padding: 0, lineHeight: 1.2, background: 'none', border: 'none', cursor: 'pointer', fontSize: '0.8rem', whiteSpace: 'nowrap' }}>
                          Delete
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>

            </table>
          </div>
          </div>
        </div>
      )}

      {/* Schedule Modal */}
      {showScheduleModal && (
        <div style={{ position: 'fixed', top: 0, left: 0, right: 0, bottom: 0, background: 'var(--overlay-bg)', backdropFilter: 'blur(5px)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 130 }}>
          <div className="card" style={{ padding: '2rem', width: '480px' }}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '1rem', marginBottom: '1.5rem' }}>
              <h3 style={{ margin: 0, fontSize: '1.25rem', fontWeight: 'bold' }}>{editingScheduleId !== null ? 'Edit Scheduled Report' : 'Schedule Email Report'}</h3>
              <button type="button" className="btn-secondary" onClick={closeScheduleModal} aria-label="Close schedule dialog" title="Close" style={{ display: 'inline-flex', alignItems: 'center', justifyContent: 'center', width: 34, height: 34, padding: 0, flex: '0 0 auto' }}>
                <X size={17} aria-hidden="true" />
              </button>
            </div>
            <form onSubmit={handleCreateSchedule} style={{ display: 'flex', flexDirection: 'column', gap: '1rem' }}>
              <div>
                <label style={labelStyle}>
                  Report Name{isGeneric && <span aria-hidden="true" style={{ color: '#ef4444' }}> *</span>}
                </label>
                <input type="text" className="input-field" placeholder="e.g. Weekly Sales Summary" required value={newSchedule.name} onChange={e => setNewSchedule({ ...newSchedule, name: e.target.value })} />
              </div>
              <div>
                <label style={labelStyle}>Report Type</label>
                <div ref={scheduleReportMenuRef} style={{ position: 'relative' }}>
                  <button type="button" className="input-field" aria-haspopup="menu" aria-expanded={showScheduleReportMenu} onClick={() => setShowScheduleReportMenu(open => !open)} style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', width: '100%', textAlign: 'left', cursor: 'pointer' }}>
                    <span>{newSchedule.reportTypes.length === 1 ? formatScheduledReportTypes(newSchedule.reportTypes[0]) : `${newSchedule.reportTypes.length} report types selected`}</span>
                    <ChevronDown size={15} />
                  </button>
                  {showScheduleReportMenu && (
                    <div role="menu" style={{ position: 'absolute', top: 'calc(100% + 0.25rem)', left: 0, right: 0, zIndex: 50, display: 'grid', gap: '0.2rem', padding: '0.45rem', border: '1px solid var(--border-color)', borderRadius: '8px', background: 'var(--popover-bg, var(--modal-bg))', boxShadow: '0 8px 20px rgba(15, 23, 42, 0.18)' }}>
                      {[['deals', 'Deals'], ['contacts', 'Contacts'], ['calls', 'Call Logs'], ['invoices', 'Invoices'], ['expenses', 'Expenses'], ['tasks', 'Tasks']].map(([value, label]) => (
                        <label key={value} style={{ display: 'flex', alignItems: 'center', gap: '0.55rem', padding: '0.35rem 0.4rem', borderRadius: '5px', color: 'var(--text-primary)', cursor: 'pointer' }}>
                          <input type="checkbox" checked={newSchedule.reportTypes.includes(value)} onChange={() => setNewSchedule(current => ({ ...current, reportTypes: current.reportTypes.includes(value) ? current.reportTypes.filter(type => type !== value) : [...current.reportTypes, value] }))} />
                          <span>{label}</span>
                        </label>
                      ))}
                    </div>
                  )}
                </div>
              </div>
              <div>
                <label style={labelStyle}>Frequency</label>
                <select className="input-field" value={newSchedule.frequency} onChange={e => setNewSchedule({ ...newSchedule, frequency: e.target.value, cronExpression: e.target.value === 'custom' ? (newSchedule.cronExpression || '0 8 * * *') : '' })}>
                  <option value="daily">Daily (8am)</option>
                  <option value="weekly">Weekly (Monday 8am)</option>
                  <option value="monthly">Monthly (1st of month)</option>
                  <option value="weekly-last">Weekly (last day of week)</option>
                  <option value="monthly-last">Monthly (last day of month)</option>
                  <option value="quarterly-last">Quarterly (last day of quarter)</option>
                  <option value="custom">Custom frequency</option>
                </select>
              </div>
              {newSchedule.frequency === 'custom' && (
                <div>
                  <label style={labelStyle}>Choose custom frequency</label>
                  {!useAdvancedCron && (
                    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: '0.65rem' }}>
                      {[
                        ['minute', 'Minute', [['0', 'At minute 0'], ['15', 'At minute 15'], ['30', 'At minute 30'], ['45', 'At minute 45'], ['*', 'Every minute']]],
                        ['hour', 'Hour', [['8', '8 AM'], ['9', '9 AM'], ['12', '12 PM'], ['17', '5 PM'], ['*', 'Every hour']]],
                        ['dayOfMonth', 'Day of month', [['*', 'Every day'], ['1', '1st'], ['15', '15th'], ['30', '30th']]],
                        ['month', 'Month', [['*', 'Every month'], ['1-3', 'Jan–Mar'], ['4-6', 'Apr–Jun'], ['7-9', 'Jul–Sep'], ['10-12', 'Oct–Dec']]],
                        ['dayOfWeek', 'Day of week', [['*', 'Every day'], ['1-5', 'Weekdays'], ['0', 'Sunday'], ['1', 'Monday'], ['2', 'Tuesday'], ['3', 'Wednesday'], ['4', 'Thursday'], ['5', 'Friday'], ['6', 'Saturday']]],
                      ].map(([key, label, options]) => (
                        <label key={key} style={{ display: 'flex', flexDirection: 'column', gap: '0.25rem', color: 'var(--text-secondary)', fontSize: '0.78rem' }}>
                          {label}
                          <select
                            className="input-field"
                            value={customCronParts[key]}
                            onChange={e => {
                              const nextParts = { ...customCronParts, [key]: e.target.value };
                              setCustomCronParts(nextParts);
                              setNewSchedule(current => ({ ...current, cronExpression: [nextParts.minute, nextParts.hour, nextParts.dayOfMonth, nextParts.month, nextParts.dayOfWeek].join(' ') }));
                            }}
                          >
                            {options.map(([value, optionLabel]) => <option key={value} value={value}>{optionLabel}</option>)}
                          </select>
                        </label>
                      ))}
                    </div>
                  )}
                  <label style={{ display: 'flex', alignItems: 'center', gap: '0.45rem', marginTop: '0.65rem', color: 'var(--text-secondary)', fontSize: '0.8rem', cursor: 'pointer' }}>
                    <input type="checkbox" checked={useAdvancedCron} onChange={e => {
                      setUseAdvancedCron(e.target.checked);
                      if (e.target.checked === false) {
                        setNewSchedule(current => ({ ...current, cronExpression: [customCronParts.minute, customCronParts.hour, customCronParts.dayOfMonth, customCronParts.month, customCronParts.dayOfWeek].join(' ') }));
                      }
                    }} />
                    Enter advanced cron expression manually
                  </label>
                  {useAdvancedCron && (
                    <input type="text" className="input-field" style={{ marginTop: '0.55rem' }} placeholder="e.g. 0 9 * * 1-5" required value={newSchedule.cronExpression} onChange={e => setNewSchedule({ ...newSchedule, cronExpression: e.target.value })} />
                  )}
                  <small style={{ display: 'block', marginTop: '0.35rem', color: 'var(--text-secondary)' }}>Generated schedule: {newSchedule.cronExpression || 'Choose the timing above'}</small>
                </div>
              )}
              <div>
                <label style={labelStyle}>Format</label>
                <select className="input-field" value={newSchedule.format} onChange={e => setNewSchedule({ ...newSchedule, format: e.target.value })}>
                  <option value="PDF">PDF</option>
                  <option value="CSV">CSV</option>
                </select>
              </div>
              <div>
                <label style={labelStyle}>
                  Recipients (comma-separated emails){isGeneric && <span aria-hidden="true" style={{ color: '#ef4444' }}> *</span>}
                </label>
                <input type="text" className="input-field" placeholder="admin@company.com, manager@company.com" required value={newSchedule.recipients} onChange={e => setNewSchedule({ ...newSchedule, recipients: e.target.value })} />
              </div>
              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '1rem', marginTop: '0.5rem' }}>
                <button
                  type="button"
                  onClick={closeScheduleModal}
                  className={isGeneric ? 'btn-secondary' : undefined}
                  style={isGeneric ? { cursor: 'pointer' } : { background: 'transparent', color: 'var(--text-secondary)', border: 'none', cursor: 'pointer' }}
                >
                  Cancel
                </button>
                <button type="submit" className="btn-primary">{editingScheduleId !== null ? 'Save Changes' : 'Create Schedule'}</button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}

const thStyle = { padding: '0.875rem 1rem', color: 'var(--text-secondary)', fontWeight: '500', fontSize: '0.8rem' };
const tdStyle = { padding: '0.875rem 1rem' };
// #602: numeric / currency / date cells must not wrap mid-number ("₹1,2\n34,567"
// breaks copy-paste + CSV alignment). tabular-nums also keeps digit columns
// vertically aligned across rows. min-width ensures a typical 7-digit currency
// rendered with thousand separators (e.g. "₹12,34,567") always fits on one line.
const numericTdStyle = { ...tdStyle, whiteSpace: 'nowrap', fontVariantNumeric: 'tabular-nums', minWidth: '7.5rem' };
const numericThStyle = { ...thStyle, whiteSpace: 'nowrap' };
const labelStyle = { display: 'block', marginBottom: '0.4rem', fontSize: '0.85rem', color: 'var(--text-secondary)', fontWeight: '500' };

// #627: locale-aware date formatter — was hardcoded en-US.
function fmtDate(d) {
  return formatDateTime(d);
}

function fmtDateOnly(d) {
  return formatDateMedium(d);
}

function fmtDateTimeValue(d) {
  return formatDateTime(d);
}

function formatScheduledReportTypes(value) {
  const labels = { deals: 'Deals', contacts: 'Contacts', calls: 'Call Logs', invoices: 'Invoices', expenses: 'Expenses', tasks: 'Tasks' };
  try {
    const parsed = typeof value === 'string' && value.trim().startsWith('[') ? JSON.parse(value) : [value];
    return parsed.map(type => labels[type] || type).join(', ');
  } catch {
    return value || 'Deals';
  }
}

function formatScheduleRecipients(value) {
  try {
    const parsed = typeof value === 'string' ? JSON.parse(value) : value;
    return Array.isArray(parsed) ? parsed.join(', ') : String(value || '');
  } catch {
    return String(value || '');
  }
}

function formatScheduleFrequency(value, cronExpression) {
  const labels = {
    daily: 'Daily (8am)',
    weekly: 'Weekly (Monday 8am)',
    monthly: 'Monthly (1st of month)',
    quarterly: 'Quarterly (1st month of quarter)',
    'weekly-last': 'Weekly (last day of week)',
    'monthly-last': 'Monthly (last day of month)',
    'quarterly-last': 'Quarterly (last day of quarter)',
    custom: describeCronFrequency(cronExpression),
  };
  return labels[value] || value || 'Weekly (Monday 8am)';
}

function describeCronFrequency(expression) {
  const fields = String(expression || '').trim().split(/\s+/);
  if (fields.length !== 5) return 'Custom schedule';
  const [minute, hour, dayOfMonth, month, dayOfWeek] = fields;
  const weekdays = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
  const formatTime = (hourValue, minuteValue) => {
    const h = Number(hourValue);
    const m = Number(minuteValue);
    if (!Number.isInteger(h) || !Number.isInteger(m) || h < 0 || h > 23 || m < 0 || m > 59) return null;
    const suffix = h >= 12 ? 'PM' : 'AM';
    const displayHour = h % 12 || 12;
    return `${displayHour}:${String(m).padStart(2, '0')} ${suffix}`;
  };
  if (/^\*\/\d+$/.test(minute) && hour === '*' && dayOfMonth === '*' && month === '*' && dayOfWeek === '*') {
    return `Every ${minute.slice(2)} minutes`;
  }
  if (/^\d+$/.test(minute) && /^\*\/\d+$/.test(hour) && dayOfMonth === '*' && month === '*' && dayOfWeek === '*') {
    return `Every ${hour.slice(2)} hours at minute ${minute}`;
  }
  if (minute === '*' && /^\d+$/.test(hour) && dayOfMonth === '*' && month === '*' && dayOfWeek === '*') {
    return `Every minute during the ${formatTime(hour, '0').replace(':00', '')} hour`;
  }
  if (/^\d+$/.test(minute) && hour === '*' && dayOfMonth === '*' && month === '*' && dayOfWeek === '*') {
    return `Every hour at minute ${Number(minute)}`;
  }
  if (minute === '0' && hour === '*' && dayOfMonth === '*' && month === '*' && dayOfWeek === '*') {
    return 'Every hour on the hour';
  }
  if (minute === '*' && hour === '*' && dayOfMonth === '*' && month === '*' && dayOfWeek === '*') {
    return 'Every minute';
  }
  const time = formatTime(hour, minute);
  if (time) {
    if (dayOfWeek === '1-5' && dayOfMonth === '*' && month === '*') return `Every weekday at ${time}`;
    if (/^[0-6]$/.test(dayOfWeek) && dayOfMonth === '*' && month === '*') return `Every ${weekdays[Number(dayOfWeek)]} at ${time}`;
    if (/^\d+$/.test(dayOfMonth) && month === '*' && dayOfWeek === '*') return `Monthly on the ${dayOfMonth}${ordinalSuffix(Number(dayOfMonth))} at ${time}`;
    if (dayOfMonth === '*' && month === '*' && dayOfWeek === '*') return `Every day at ${time}`;
  }
  return `Custom schedule (${fields.join(' ')})`;
}

function ordinalSuffix(value) {
  if (value % 100 >= 11 && value % 100 <= 13) return 'th';
  return ({ 1: 'st', 2: 'nd', 3: 'rd' }[value % 10] || 'th');
}

function StageBadge({ stage }) {
  // Pre-refactor used a stage→hex map with inline RGBA fills; refactored to
  // a `.report-pill report-pill--<variant>` class pair so the wellness/travel
  // dark-mode theme can override the foreground+background tokens. Unknown
  // stages fall through to `.report-pill--neutral`. See #873.
  const variants = { won: 'success', lost: 'danger', lead: 'info', contacted: 'warning', proposal: 'accent' };
  const variant = variants[stage] || 'neutral';
  return <span className={`report-pill report-pill--${variant}`}>{stage}</span>;
}

function StatusBadge({ status }) {
  // Pre-refactor used keyword bucketing → hex map; refactored to the same
  // `.report-pill` variants used by StageBadge so badge styling is single-
  // sourced. Status copy preserved verbatim (only the chrome flexes).
  const s = (status || '').toLowerCase();
  const variant = ['paid', 'completed', 'customer', 'active', 'approved', 'reimbursed'].some(x => s.includes(x)) ? 'success'
    : ['overdue', 'rejected', 'churned', 'lost', 'urgent'].some(x => s.includes(x)) ? 'danger'
      : ['pending', 'lead', 'draft', 'open'].some(x => s.includes(x)) ? 'warning' : 'info';
  return <span className={`report-pill report-pill--${variant}`}>{status}</span>;
}
