import React, { useState, useEffect, useMemo, useRef, useCallback, useContext } from 'react';
import { createPortal } from 'react-dom';
import { fetchApi } from '../utils/api';
import { useNotify } from '../utils/notify';
import { AuthContext } from '../appContexts';
import { usePermissions } from '../hooks/usePermissions';
import { formatMoney, currencySymbol } from '../utils/money';
import { formatDate, formatGenericCrmDateTime, todayDateInput } from '../utils/date';
import { Receipt, Plus, Eye, Trash2, CheckCircle2, XCircle, IndianRupee, Filter, Link2, Copy } from 'lucide-react';
import { DateRangeFilter, resolveDateRange, EMPTY_DATE_FILTER } from '../components/wellness/DateRangeFilter';
import SearchableSelect from '../components/ui/SearchableSelect';
import PageHeaderInfo from '../components/PageHeaderInfo';
import { EMPTY_GENERIC_BILLING_CONFIG, parseGenericBillingConfig } from '../utils/genericBillingConfig';
import useResizableColumnWidths from '../utils/useResizableColumnWidths';

const CATEGORY_OPTIONS = [
  'Building Rent',
  'Business Loan Repayment',
  'Electricity Bill',
  'Employee Commission',
  'Employee Salary',
  'Equipment Purchase',
  'Insurance Expenses',
  'Internet Bill',
  'Janitorial Expenses',
  'Marketing Expenses',
  'Miscellaneous',
  'Pantry',
  'Phone Bill',
  'Product Purchase',
  'Repair & Maintenance',
  'Software/Tech Expenses',
  'Staff Rent Expenses',
  'Stationery',
  'Supplier Payment',
  'Tips for Staff',
  'Travel',
];
const ADD_CATEGORY_OPTION = '__add_category__';

function formatGenericExpenseDateTime(transactionDate, createdAt, timezone) {
  const isDateOnly = typeof transactionDate === 'string'
    && (/^\d{4}-\d{2}-\d{2}$/.test(transactionDate) || /T00:00:00(?:\.000)?Z$/.test(transactionDate));
  if (!isDateOnly || !createdAt) return formatGenericCrmDateTime(transactionDate, timezone);
  const dateLabel = new Intl.DateTimeFormat('en-GB', {
    day: '2-digit', month: 'short', year: 'numeric', timeZone: 'UTC',
  }).format(new Date(transactionDate));
  const timeLabel = new Intl.DateTimeFormat('en-US', {
    hour: 'numeric', minute: '2-digit', hour12: true, timeZone: timezone || 'Asia/Kolkata',
  }).format(new Date(createdAt));
  return `${dateLabel}, ${timeLabel}`;
}

function formatGenericCreatedAt(value, timezone) {
  if (!value) return '—';
  try {
    return new Intl.DateTimeFormat('en-GB', {
      day: 'numeric', month: 'short', year: 'numeric',
      hour: 'numeric', minute: '2-digit', hour12: true,
      timeZone: timezone || 'Asia/Kolkata',
    }).format(new Date(value))
      .replace(' at ', ', ')
      .replace(/\b(am|pm)\b/gi, (period) => period.toUpperCase());
  } catch {
    return '—';
  }
}

const PAYMENT_METHODS = ['cash', 'card', 'online', 'upi'];
const EXPENSE_SOURCE_TYPES = [
  { value: 'OFFICE', label: 'Office' },
  { value: 'TRIP', label: 'Trip' },
];
const EXPENSE_SUB_BRANDS = [
  { value: 'travelstall', label: 'Travel Stall' },
  { value: 'rfu', label: 'RFU' },
  { value: 'visasure', label: 'Visa Sure' },
  { value: 'tmc', label: 'TMC' },
];

const STATUS_CONFIG = {
  Draft:      { color: '#6b7280', bg: 'rgba(107,114,128,0.1)', border: 'rgba(107,114,128,0.3)' },
  Pending:    { color: '#f59e0b', bg: 'rgba(245,158,11,0.1)', border: 'rgba(245,158,11,0.3)' },
  Approved:   { color: '#10b981', bg: 'rgba(16,185,129,0.1)', border: 'rgba(16,185,129,0.3)' },
  Rejected:   { color: '#ef4444', bg: 'rgba(239,68,68,0.1)', border: 'rgba(239,68,68,0.3)' },
  Reimbursed: { color: '#3b82f6', bg: 'rgba(59,130,246,0.1)', border: 'rgba(59,130,246,0.3)' },
};

// Generic category palette — categories that aren't explicitly listed fall back
// to a stable hash-based hue so any new category renders consistently.
const CATEGORY_COLORS = {
  Travel:                  { color: '#8b5cf6', bg: 'rgba(139,92,246,0.1)' },
  'Software/Tech Expenses':{ color: '#3b82f6', bg: 'rgba(59,130,246,0.1)' },
  'Marketing Expenses':    { color: '#ec4899', bg: 'rgba(236,72,153,0.1)' },
  'Product Purchase':      { color: '#10b981', bg: 'rgba(16,185,129,0.1)' },
  'Employee Salary':       { color: '#f59e0b', bg: 'rgba(245,158,11,0.1)' },
  'Employee Commission':   { color: '#f59e0b', bg: 'rgba(245,158,11,0.1)' },
  Pantry:                  { color: '#84cc16', bg: 'rgba(132,204,22,0.1)' },
  'Electricity Bill':      { color: '#eab308', bg: 'rgba(234,179,8,0.1)' },
  'Internet Bill':         { color: '#06b6d4', bg: 'rgba(6,182,212,0.1)' },
  'Phone Bill':            { color: '#06b6d4', bg: 'rgba(6,182,212,0.1)' },
  'Building Rent':         { color: '#a855f7', bg: 'rgba(168,85,247,0.1)' },
  'Staff Rent Expenses':   { color: '#a855f7', bg: 'rgba(168,85,247,0.1)' },
  Miscellaneous:           { color: '#6b7280', bg: 'rgba(107,114,128,0.1)' },
};
function categoryStyle(category) {
  if (CATEGORY_COLORS[category]) return CATEGORY_COLORS[category];
  // Hash-based fallback — same category → same color across reloads.
  let h = 0;
  for (let i = 0; i < (category || '').length; i++) h = (h * 31 + category.charCodeAt(i)) >>> 0;
  const hue = h % 360;
  return { color: `hsl(${hue}, 55%, 50%)`, bg: `hsla(${hue}, 55%, 50%, 0.12)` };
}

// Payment methods are persisted as a JSON object in Expense.notes (no schema
// migration). Encoder + decoder live here so the read path (table) and the
// write path (create) stay in sync.
function encodePayment(payment) {
  const filtered = {};
  for (const k of PAYMENT_METHODS) {
    const n = parseFloat(payment[k]);
    if (Number.isFinite(n) && n > 0) filtered[k] = n;
  }
  if (Object.keys(filtered).length === 0) return null;
  return JSON.stringify({ payment: filtered });
}

function encodeExpenseNotes(payment) {
  return encodePayment(payment);
}

function paymentModeLabel(notes, formatAmount = formatMoney) {
  if (!notes) return '\u2014';

  try {
    const parsed = typeof notes === 'string' ? JSON.parse(notes) : notes;
    const payment = parsed?.payment;
    if (!payment || typeof payment !== 'object') return '\u2014';

    const entries = PAYMENT_METHODS
      .filter(method => Number(payment[method]) > 0)
      .map(method => `${method === 'upi' ? 'UPI' : method[0].toUpperCase() + method.slice(1)} (${formatAmount(payment[method])})`);

    return entries.length ? entries.join(' + ') : '\u2014';
  } catch {
    return '\u2014';
  }
}

function paymentHistoryModeLabel(payments, formatAmount) {
  const totals = new Map();
  for (const payment of payments || []) {
    if (payment.status === 'CANCELLED') continue;
    const amount = Number(payment.amount);
    if (!Number.isFinite(amount) || amount <= 0) continue;
    totals.set(payment.method, (totals.get(payment.method) || 0) + Math.round(amount * 100));
  }
  return [...totals].map(([method, amount]) => `${method === 'upi' ? 'UPI' : method[0].toUpperCase() + method.slice(1)} (${formatAmount(amount / 100)})`).join(' + ') || '—';
}

function paymentModeOnlyLabel(notes) {
  if (!notes) return '\u2014';

  try {
    const parsed = typeof notes === 'string' ? JSON.parse(notes) : notes;
    const payment = parsed?.payment;
    if (!payment || typeof payment !== 'object') return '\u2014';

    const methods = PAYMENT_METHODS
      .filter(method => Number(payment[method]) > 0)
      .map(method => method === 'upi' ? 'UPI' : method[0].toUpperCase() + method.slice(1));

    return methods.length ? methods.join(', ') : '\u2014';
  } catch {
    return '\u2014';
  }
}

function expenseMetadata(notes) {
  try {
    const parsed = typeof notes === 'string' ? JSON.parse(notes) : notes;
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function StatusBadge({ status }) {
  const cfg = STATUS_CONFIG[status] || STATUS_CONFIG.Pending;
  return (
    <span style={{
      padding: '0.2rem 0.6rem', borderRadius: '999px', fontSize: '0.7rem',
      fontWeight: 'bold', backgroundColor: cfg.bg, color: cfg.color,
      border: `1px solid ${cfg.border}`,
    }}>
      {status}
    </span>
  );
}

function PaymentStatusBadge({ status }) {
  const label = ['Unpaid', 'Partially Paid', 'Paid'].includes(status) ? status : 'Unpaid';
  const cfg = label === 'Paid' ? STATUS_CONFIG.Approved : label === 'Partially Paid' ? STATUS_CONFIG.Pending : STATUS_CONFIG.Rejected;
  return (
    <span style={{ display: 'inline-flex', alignItems: 'center', maxWidth: '100%', boxSizing: 'border-box', padding: '0.2rem 0.6rem', borderRadius: '999px', fontSize: '0.7rem', fontWeight: 700, whiteSpace: 'nowrap', backgroundColor: cfg.bg, color: cfg.color, border: `1px solid ${cfg.border}` }}>
      {label}
    </span>
  );
}

function CategoryBadge({ category }) {
  const cfg = categoryStyle(category);
  return (
    <span title={category} style={{
      padding: '0.2rem 0.6rem', borderRadius: '999px', fontSize: '0.7rem',
      fontWeight: '600', backgroundColor: cfg.bg, color: cfg.color,
      border: `1px solid ${cfg.color}33`,
      display: 'inline-block', maxWidth: '100%', boxSizing: 'border-box',
      whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis',
      verticalAlign: 'middle',
    }}>
      {category}
    </span>
  );
}

const EMPTY_FORM = {
  // Office is the legacy/default expense source. Keeping it selected makes
  // the common expense fields available immediately while still allowing
  // operators to switch to a trip expense explicitly.
  expenseType: 'OFFICE',
  subBrand: '',
  quoteId: '',
  tmcTripId: '',
  expenseTypeId: '',
  recipientName: '',
  description: '',
  category: CATEGORY_OPTIONS[0],
  amount: '',
  expenseDate: '',
  payment: { cash: '', card: '', online: '', upi: '' },
  billingNumber: '',
  referenceNumber: '',
  includeGstInPdf: false,
  pdfFile: null,
};

const PAGE_SIZE = 25;
const GENERIC_EXPENSE_COLUMNS = [
  { key: 'count', width: 52, minWidth: 44 },
  { key: 'title', width: 180, minWidth: 130 },
  { key: 'amount', width: 120, minWidth: 90 },
  { key: 'paymentMode', width: 145, minWidth: 110 },
  { key: 'category', width: 120, minWidth: 100 },
  { key: 'expenseType', width: 130, minWidth: 110 },
  { key: 'status', width: 105, minWidth: 90 },
  { key: 'user', width: 150, minWidth: 120 },
  { key: 'date', width: 120, minWidth: 100 },
  { key: 'actions', width: 340, minWidth: 300 },
];

export default function Expenses() {
  const notify = useNotify();
  const { user, tenant } = useContext(AuthContext) || {};
  const tenantVertical = tenant?.vertical || user?.tenant?.vertical || null;
  const { hasPermission, isReady: permissionsReady } = usePermissions();
  const canReviewExpenses = tenantVertical === 'wellness'
    ? permissionsReady && hasPermission('expenses', 'update')
    : user?.role === 'ADMIN';
  const isTravel = tenantVertical === 'travel';
  const canRecordPayment = isTravel && ['ADMIN', 'MANAGER'].includes(user?.role);
  const isGeneric = !isTravel && tenantVertical !== 'wellness';
  const { columnWidths: genericExpenseColumnWidths, resizeColumn: resizeGenericExpenseColumn, tableMinWidth: genericExpenseTableMinWidth } = useResizableColumnWidths(
    GENERIC_EXPENSE_COLUMNS,
    isGeneric ? 'generic-expense-column-widths' : null,
  );
  const expenseResizeRef = useRef(null);
  const handleExpenseTableMouseDown = useCallback((event) => {
    if (!isGeneric || event.button !== 0) return;
    const header = event.target.closest('th');
    if (!header || !event.currentTarget.contains(header)) return;
    const rect = header.getBoundingClientRect();
    if (event.clientX < rect.right - 10) return;
    const index = header.cellIndex;
    const startWidth = genericExpenseColumnWidths[index];
    if (!Number.isFinite(startWidth)) return;
    event.preventDefault();
    const onMove = (moveEvent) => resizeGenericExpenseColumn(index, Math.max(GENERIC_EXPENSE_COLUMNS[index].minWidth, startWidth + moveEvent.clientX - event.clientX));
    const onUp = () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
      expenseResizeRef.current = null;
    };
    expenseResizeRef.current = { onMove, onUp };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  }, [genericExpenseColumnWidths, isGeneric, resizeGenericExpenseColumn]);
  useEffect(() => () => expenseResizeRef.current?.onUp(), []);
  const [expenses, setExpenses] = useState([]);
  const [expenseStats, setExpenseStats] = useState({
    total: null,
    totalAmount: null,
    approvedAmount: null,
    pendingAmount: null,
  });
  const [form, setForm] = useState(EMPTY_FORM);
  const [quotes, setQuotes] = useState([]);
  const [tmcTrips, setTmcTrips] = useState([]);
  const [expenseTypes, setExpenseTypes] = useState([]);
  const [publicExpenseLink, setPublicExpenseLink] = useState(null);
  const [isCreateFormOpen, setIsCreateFormOpen] = useState(false);
  const [selectedExpense, setSelectedExpense] = useState(null);
  const [paymentExpense, setPaymentExpense] = useState(null);
  const [paymentForm, setPaymentForm] = useState({ amount: '', method: 'cash', paidAt: new Date().toISOString().slice(0, 10), transactionRef: '', proofs: [], idempotencyKey: crypto.randomUUID() });
  const [paymentSaving, setPaymentSaving] = useState(false);
  const [paymentStatusFilter, setPaymentStatusFilter] = useState('all');
  const [dateFilter, setDateFilter] = useState(EMPTY_DATE_FILTER);
  const [statusFilter, setStatusFilter] = useState('all');
  const [rangeStart, rangeEnd] = resolveDateRange(dateFilter);
  const tableScrollRef = useRef(null);
  const requestSeqRef = useRef(0);
  const requestInFlightRef = useRef(false);
  const hasMoreRef = useRef(true);
  const expensesRef = useRef([]);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [hasMore, setHasMore] = useState(true);
  const [tableError, setTableError] = useState(null);
  const [reloadTick, setReloadTick] = useState(0);
  const [availableCurrencies, setAvailableCurrencies] = useState([]);
  const [currencyFilter, setCurrencyFilter] = useState('ALL');
  const [currencyFilterOpen, setCurrencyFilterOpen] = useState(false);
  const [currencyFilterMenuPosition, setCurrencyFilterMenuPosition] = useState({ top: 0, left: 0 });
  const [billingConfig, setBillingConfig] = useState(EMPTY_GENERIC_BILLING_CONFIG);
  const currencyFilterRef = useRef(null);
  const currencyFilterMenuRef = useRef(null);

  useEffect(() => {
    if (!isCreateFormOpen) return undefined;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = previousOverflow;
    };
  }, [isCreateFormOpen]);

  useEffect(() => {
    if (!currencyFilterOpen) return undefined;
    const closeOnOutsideClick = (event) => {
      if (!currencyFilterRef.current?.contains(event.target) && !currencyFilterMenuRef.current?.contains(event.target)) {
        setCurrencyFilterOpen(false);
      }
    };
    document.addEventListener('mousedown', closeOnOutsideClick);
    return () => document.removeEventListener('mousedown', closeOnOutsideClick);
  }, [currencyFilterOpen]);

  useEffect(() => {
    if (!isGeneric || !isCreateFormOpen) return undefined;
    let cancelled = false;
    fetchApi('/api/currencies?fields=summary', { silent: true })
      .then((rows) => {
        if (!cancelled) setAvailableCurrencies(Array.isArray(rows) ? rows : []);
      })
      .catch(() => {
        if (!cancelled) setAvailableCurrencies([]);
      });
    return () => {
      cancelled = true;
    };
  }, [isGeneric, isCreateFormOpen]);

  useEffect(() => {
    if (!isGeneric || !isCreateFormOpen) return undefined;
    let active = true;
    fetchApi('/api/tenant-settings/generic.billing.fieldConfig', { silent: true })
      .then((setting) => { if (active) setBillingConfig(setting?.value !== undefined ? parseGenericBillingConfig(setting.value) : EMPTY_GENERIC_BILLING_CONFIG); })
      .catch(() => { if (active) setBillingConfig(EMPTY_GENERIC_BILLING_CONFIG); });
    return () => { active = false; };
  }, [isGeneric, isCreateFormOpen]);

  useEffect(() => {
    if (!isGeneric) return undefined;
    let cancelled = false;
    fetchApi('/api/expenses/types', { silent: true })
      .then((rows) => {
        if (!cancelled) {
          const nextTypes = Array.isArray(rows) ? rows : [];
          setExpenseTypes(nextTypes);
          if (nextTypes.length) setForm((current) => current.expenseTypeId ? current : { ...current, expenseTypeId: String(nextTypes[0].id) });
        }
      })
      .catch(() => {
        if (!cancelled) setExpenseTypes([]);
      });
    return () => { cancelled = true; };
  }, [isGeneric, reloadTick]);

  useEffect(() => {
    if (!isTravel) {
      setQuotes([]);
      setTmcTrips([]);
      return undefined;
    }

    let cancelled = false;
    Promise.all([
      fetchApi('/api/travel/quotes?limit=500&fields=summary', { silent: true }).catch(() => ({ quotes: [] })),
      fetchApi('/api/travel/trips?limit=500&fields=summary', { silent: true }).catch(() => ({ trips: [] })),
    ]).then(([quoteData, tripData]) => {
      if (cancelled) return;
      setQuotes(Array.isArray(quoteData?.quotes) ? quoteData.quotes : []);
      setTmcTrips(Array.isArray(tripData?.trips) ? tripData.trips : []);
    });
    return () => {
      cancelled = true;
    };
  }, [isTravel]);

  useEffect(() => {
    expensesRef.current = expenses;
  }, [expenses]);

  useEffect(() => {
    hasMoreRef.current = hasMore;
  }, [hasMore]);

  const loadExpenses = useCallback(async ({ reset = false } = {}) => {
    if (!reset && (requestInFlightRef.current || !hasMoreRef.current)) return;

    const requestId = ++requestSeqRef.current;
    const nextOffset = reset ? 0 : expensesRef.current.length;
    requestInFlightRef.current = true;

    if (reset) {
      setLoading(true);
      setTableError(null);
      setExpenses([]);
      expensesRef.current = [];
      setHasMore(true);
      hasMoreRef.current = true;
      const el = tableScrollRef.current;
      if (el && typeof el.scrollTo === 'function') el.scrollTo({ top: 0 });
    } else {
      setLoadingMore(true);
    }

    try {
      const qs = new URLSearchParams();
      if (isTravel || nextOffset > 0) {
        qs.set('limit', String(PAGE_SIZE));
      }
      if (nextOffset > 0) {
        qs.set('offset', String(nextOffset));
      }
      if (isTravel && statusFilter !== 'all') {
        qs.set('status', statusFilter);
      }
      if (isTravel && paymentStatusFilter !== 'all') qs.set('paymentStatus', paymentStatusFilter);
      const queryString = qs.toString();
      const rows = await fetchApi(`/api/expenses${queryString ? `?${queryString}` : ''}`);
      if (requestSeqRef.current !== requestId) return;

      const nextRows = Array.isArray(rows) ? rows : [];
      const combined = reset ? nextRows : [...expensesRef.current, ...nextRows];
      const nextHasMore = nextRows.length === PAGE_SIZE;

      expensesRef.current = combined;
      setExpenses(combined);
      setHasMore(nextHasMore);
      hasMoreRef.current = nextHasMore;
    } catch (err) {
      if (requestSeqRef.current !== requestId) return;
      setTableError(err?.message || 'Failed to load expenses');
    } finally {
      if (requestSeqRef.current === requestId) {
        requestInFlightRef.current = false;
        setLoading(false);
        setLoadingMore(false);
      }
    }
  }, [isTravel, statusFilter, paymentStatusFilter]);

  const loadStats = useCallback(async () => {
    try {
      const stats = await fetchApi('/api/expenses/stats');
      setExpenseStats({
        total: stats?.total != null ? Number(stats.total) : null,
        totalAmount: stats?.totalAmount != null ? Number(stats.totalAmount) : null,
        approvedAmount: stats?.approvedAmount != null ? Number(stats.approvedAmount) : null,
        pendingAmount: stats?.pendingAmount != null ? Number(stats.pendingAmount) : null,
      });
    } catch (err) {
      console.error(err);
    }
  }, []);

  useEffect(() => {
    loadStats();
    loadExpenses({ reset: true });
  }, [loadStats, loadExpenses, reloadTick]);

  useEffect(() => {
    if (!tableScrollRef.current || loading || loadingMore || !hasMore) return;
    const el = tableScrollRef.current;
    if (el.scrollHeight <= el.clientHeight + 24) {
      loadExpenses({ reset: false });
    }
  }, [expenses, loading, loadingMore, hasMore, statusFilter, loadExpenses]);

  const handleTableScroll = useCallback((e) => {
    const el = e.currentTarget;
    if (!el || requestInFlightRef.current || !hasMoreRef.current) return;
    const threshold = 96;
    if (el.scrollTop + el.clientHeight >= el.scrollHeight - threshold) {
      loadExpenses({ reset: false });
    }
  }, [loadExpenses]);

  const refreshExpenses = () => {
    const el = tableScrollRef.current;
    if (el && typeof el.scrollTo === 'function') el.scrollTo({ top: 0 });
    setReloadTick((n) => n + 1);
  };

  const addExpenseType = async () => {
    const name = await notify.prompt({
      title: 'Add Expense Type',
      message: 'Enter the new expense type name.',
      placeholder: 'Enter the expense type',
      confirmText: 'Add type',
    });
    const trimmed = String(name || '').trim();
    if (!trimmed) return;
    try {
      const created = await fetchApi('/api/expenses/types', {
        method: 'POST',
        body: JSON.stringify({ name: trimmed }),
      });
      setExpenseTypes((current) => [...current, created].sort((a, b) => a.name.localeCompare(b.name)));
      setForm((current) => ({ ...current, expenseTypeId: String(created.id) }));
      notify.success('Expense type added');
    } catch (err) {
      notify.error(err?.message || 'Failed to add expense type');
    }
  };

  const addCategory = async () => {
    const name = await notify.prompt({
      title: 'Add Category',
      message: 'Enter the new expense category name.',
      placeholder: 'e.g. Client Events',
      confirmText: 'Add category',
    });
    const trimmed = String(name || '').trim();
    if (!trimmed) return;
    setForm((current) => ({ ...current, category: trimmed }));
  };

  const generateExpenseUrl = async () => {
    try {
      const result = await fetchApi('/api/expenses/public-links', { method: 'POST' });
      setPublicExpenseLink(result);
      notify.success('Expense URL generated. It expires in 2 days.');
    } catch (err) {
      notify.error(err?.message || 'Failed to generate expense URL');
    }
  };

  const copyPublicExpenseLink = async () => {
    if (!publicExpenseLink?.url) return;
    await navigator.clipboard?.writeText(publicExpenseLink.url);
    notify.success('Expense URL copied');
  };

  const toggleCurrencyFilter = (event) => {
    const nextOpen = !currencyFilterOpen;
    setCurrencyFilterOpen(nextOpen);
    // Opening the header control must not leave the table horizontally
    // scrolled to the Amount column. This is scoped to Generic CRM only
    // because the currency control is rendered only for that vertical.
    if (nextOpen) {
      const filterButton = event.currentTarget;
      requestAnimationFrame(() => {
        if (tableScrollRef.current) tableScrollRef.current.scrollLeft = 0;
        const rect = filterButton.getBoundingClientRect();
        setCurrencyFilterMenuPosition({ top: rect.bottom + 6, left: rect.left });
      });
    }
  };

  // Filter by expenseDate when set, fall back to createdAt for legacy rows
  // that haven't backfilled expenseDate.
  const visibleExpenses = useMemo(() => (
    expenses.filter((exp) => {
      const matchesStatus = !(isTravel || isGeneric) || statusFilter === 'all'
        || String(exp.status || 'Pending').toLowerCase() === statusFilter.toLowerCase();
      if (!matchesStatus) return false;

      if (!rangeStart || !rangeEnd) return true;
      const d = exp.expenseDate || exp.createdAt;
      if (!d) return false;
      const ts = new Date(d).getTime();
      return ts >= rangeStart.getTime() && ts <= rangeEnd.getTime();
    })
  ), [expenses, isGeneric, isTravel, rangeStart, rangeEnd, statusFilter]);

  const availableExpenseCategories = useMemo(() => {
    if (!isGeneric) return CATEGORY_OPTIONS;
    const usedCategories = expenses
      .map((expense) => String(expense.category || '').trim())
      .filter(Boolean)
      .filter((category) => !CATEGORY_OPTIONS.includes(category));
    return [...CATEGORY_OPTIONS, ...new Set(usedCategories)];
  }, [expenses, isGeneric]);

  const createExpense = async (e, status = 'Pending') => {
    e.preventDefault();
    if (!form.recipientName.trim()) return notify.error('Title is required');
    if (!form.amount || parseFloat(form.amount) <= 0) return notify.error('Amount is required');
    if (!form.expenseDate) return notify.error('Transaction date is required');
    if (isGeneric && form.expenseDate > todayDateInput(tenant?.timezone)) return notify.error('Transaction date cannot be in the future');
    if (isGeneric && !form.expenseTypeId) return notify.error('Expense type is required');

    const paymentTotal = PAYMENT_METHODS.reduce((s, k) => s + (parseFloat(form.payment[k]) || 0), 0);
    if (isTravel && PAYMENT_METHODS.some(k => form.payment[k] !== '' && (!Number.isFinite(Number(form.payment[k])) || Number(form.payment[k]) < 0))) return notify.error('Payment amounts cannot be negative');
    if (isTravel && paymentTotal <= 0) return notify.error('Enter at least one payment amount for a Travel expense');
    if (isTravel && paymentTotal > parseFloat(form.amount) + 0.001) return notify.error('Payments cannot exceed the expense amount');
    if (!isTravel && paymentTotal > 0 && Math.abs(paymentTotal - parseFloat(form.amount)) > 0.01) return notify.error(`Payment-method total (${paymentTotal.toFixed(2)}) doesn't match Amount (${parseFloat(form.amount).toFixed(2)}).`);

    let expenseCreated = false;
    try {
      const createdExpense = await fetchApi('/api/expenses', {
        method: 'POST',
        silent: true,
        body: JSON.stringify({
          title: form.recipientName.trim(),
          description: form.description.trim() || null,
          amount: parseFloat(form.amount),
          category: form.category,
          expenseDate: form.expenseDate,
          notes: encodeExpenseNotes(form.payment),
          status,
          expenseType: form.expenseType,
          subBrand: form.subBrand,
          quoteId: form.quoteId || null,
          tmcTripId: form.tmcTripId || null,
          ...(isGeneric && { expenseTypeId: Number(form.expenseTypeId) }),
          ...(isGeneric && billingConfig.expenses.billingNumber && { billingNumber: form.billingNumber.trim() || null, referenceNumber: form.referenceNumber.trim() || null }),
          ...(isGeneric && { includeGstInPdf: true }),
        }),
      });
      expenseCreated = true;
      const shouldUploadBill = (isGeneric && billingConfig.expenses.uploadPdf) || isTravel;
      if (shouldUploadBill && form.pdfFile && createdExpense?.id) {
        const uploadBody = new FormData();
        uploadBody.append('document', form.pdfFile);
        await fetchApi(`/api/expenses/${createdExpense.id}/pdf`, { method: 'POST', silent: true, body: uploadBody });
      }
      setForm(EMPTY_FORM);
      setIsCreateFormOpen(false);
      notify.success(`Expense created as ${isTravel ? (createdExpense?.status || (user?.role === 'ADMIN' ? 'Approved' : 'Pending')) : status}`);
      refreshExpenses();
    } catch (err) {
      notify.error(expenseCreated
        ? (isTravel
          ? 'Expense created, but the bill upload failed. You can upload the bill from the expense row.'
          : 'Expense created, but the PDF upload failed. You can upload the PDF from the expense row.')
        : `Failed to create expense${err?.message ? `: ${err.message}` : ''}`);
    }
  };

  const submitExpense = async (id) => {
    try {
      await fetchApi(`/api/expenses/${id}/submit`, {
        method: 'PATCH',
      });
      notify.success('Expense submitted for approval');
      refreshExpenses();
    } catch (err) {
      console.error('[Expenses] Submit error:', err);
      notify.error(err.message || 'Failed to submit expense');
    }
  };

  const approveExpense = async (id) => {
    try {
      const result = await fetchApi(`/api/expenses/${id}/approve`, {
        method: 'PATCH',
      });
      notify.success('Expense approved');
      refreshExpenses();
    } catch (err) {
      console.error('[Expenses] Approve error:', err);
      notify.error(err.message || 'Failed to approve expense');
    }
  };

  const rejectExpense = async (id) => {
    const reason = await notify.prompt({
      title: 'Reject expense',
      message: 'Enter rejection reason (optional):',
      confirmText: 'Reject',
    });
    if (reason === null) return; // User cancelled
    try {
      const result = await fetchApi(`/api/expenses/${id}/reject`, {
        method: 'PATCH',
        body: JSON.stringify({ reason: reason || '' }),
      });
      notify.success('Expense rejected');
      refreshExpenses();
    } catch (err) {
      console.error('[Expenses] Reject error:', err);
      notify.error(err.message || 'Failed to reject expense');
    }
  };

  const updateStatus = async (id, status) => {
    try {
      await fetchApi(`/api/expenses/${id}`, {
        method: 'PUT',
        body: JSON.stringify({ status }),
      });
      refreshExpenses();
    } catch (err) {
      console.error(err);
    }
  };

  const deleteExpense = async (id) => {
    if (!await notify.confirm('Delete this expense? This action cannot be undone.')) return;
    try {
      await fetchApi(`/api/expenses/${id}`, { method: 'DELETE' });
      refreshExpenses();
    } catch (err) {
      console.error(err);
    }
  };

  const openExpenseDetails = async (expense) => {
    setSelectedExpense(expense);
    if (isTravel) {
      try { setSelectedExpense(await fetchApi(`/api/expenses/${expense.id}`, { silent: true })); }
      catch (error) { notify.error(error.message || 'Failed to load payment history'); }
    }
  };
  const uploadPaymentProofs = async (expenseId, paymentId, files, replace = false) => {
    if (!files.length || files.length > 5 || files.some(file => file.type !== 'application/pdf' || !/\.pdf$/i.test(file.name))) {
      notify.error('Choose 1 to 5 PDF files');
      return false;
    }
    const body = new FormData();
    files.forEach(file => body.append('documents', file));
    await fetchApi(`/api/expenses/${expenseId}/payments/${paymentId}/proofs${replace ? '/replace' : ''}`, { method: 'POST', body });
    return true;
  };
  const replacePaymentProofs = async (expense, payment, files) => {
    try {
      if (!await uploadPaymentProofs(expense.id, payment.id, files, Boolean(payment.proofs?.length || payment.proofUrl))) return;
      await openExpenseDetails(expense);
      notify.success('Payment proofs updated');
    } catch (error) { notify.error(error.message || 'Failed to replace payment proofs'); }
  };
  const recordPayment = async (event) => {
    event.preventDefault();
    if (!paymentExpense || paymentSaving) return;
    const amount = Number(paymentForm.amount);
    if (!Number.isFinite(amount) || amount <= 0 || amount > Number(paymentExpense.balanceDue) + 0.001) return notify.error('Enter an amount within the outstanding balance');
    if (paymentForm.proofs.length > 5 || paymentForm.proofs.some(file => file.type !== 'application/pdf' || !/\.pdf$/i.test(file.name))) return notify.error('Choose up to 5 PDF files');
    setPaymentSaving(true);
    try {
      const result = await fetchApi(`/api/expenses/${paymentExpense.id}/payments`, { method: 'POST', body: JSON.stringify({ amount, method: paymentForm.method, paidAt: paymentForm.paidAt, transactionRef: paymentForm.transactionRef, idempotencyKey: paymentForm.idempotencyKey }) });
      setPaymentExpense(null);
      if (selectedExpense?.id === paymentExpense.id) openExpenseDetails(paymentExpense);
      refreshExpenses();
      if (paymentForm.proofs.length) {
        try { await uploadPaymentProofs(paymentExpense.id, result.payment.id, paymentForm.proofs); if (selectedExpense?.id === paymentExpense.id) await openExpenseDetails(paymentExpense); }
        catch (error) { notify.error(`Payment recorded, but proof upload failed: ${error.message}`); return; }
      }
      notify.success('Payment recorded');
    } catch (error) { notify.error(error.message || 'Failed to record payment'); }
    finally { setPaymentSaving(false); }
  };
  const selectedExpenseMeta = selectedExpense ? expenseMetadata(selectedExpense.notes) : {};
  const selectedQuote = selectedExpenseMeta.quoteId
    ? quotes.find((quote) => Number(quote.id) === Number(selectedExpenseMeta.quoteId))
    : null;
  const selectedTmcTrip = selectedExpenseMeta.tmcTripId
    ? tmcTrips.find((trip) => Number(trip.id) === Number(selectedExpenseMeta.tmcTripId))
    : null;

  const currencyRateByCode = useMemo(
    () => new Map(availableCurrencies.map((currency) => [
      String(currency.code || '').toUpperCase(),
      Number(currency.exchangeRate),
    ])),
    [availableCurrencies],
  );
  const defaultExpenseCurrency = tenant?.defaultCurrency || user?.tenant?.defaultCurrency || 'INR';
  const formatExpenseAmount = useCallback((amount, sourceCurrency) => {
    const source = String(sourceCurrency || defaultExpenseCurrency).toUpperCase();
    const target = currencyFilter === 'ALL' ? source : currencyFilter.toUpperCase();
    if (!isGeneric || target === source) return formatMoney(amount, { currency: source });
    const sourceRate = currencyRateByCode.get(source);
    const targetRate = currencyRateByCode.get(target);
    if (!Number.isFinite(sourceRate) || sourceRate <= 0 || !Number.isFinite(targetRate) || targetRate <= 0) {
      return formatMoney(amount, { currency: source });
    }
    return formatMoney((Number(amount || 0) / sourceRate) * targetRate, { currency: target });
  }, [currencyFilter, currencyRateByCode, defaultExpenseCurrency, isGeneric]);
  const totalExpenseAmount = useCallback((status) => {
    const rows = expenses.filter((expense) => expense.status === status);
    if (currencyFilter === 'ALL') {
      const totals = new Map();
      rows.forEach((expense) => {
        const currency = String(expense.currency || defaultExpenseCurrency).toUpperCase();
        totals.set(currency, (totals.get(currency) || 0) + Number(expense.amount || 0));
      });
      return totals.size
        ? [...totals].map(([currency, amount]) => formatMoney(amount, { currency })).join(' · ')
        : formatMoney(0, { currency: defaultExpenseCurrency });
    }
    const targetRate = currencyRateByCode.get(currencyFilter.toUpperCase());
    const total = rows.reduce((sum, expense) => {
      const source = String(expense.currency || defaultExpenseCurrency).toUpperCase();
      const amount = Number(expense.amount || 0);
      if (source === currencyFilter.toUpperCase()) return sum + amount;
      const sourceRate = currencyRateByCode.get(source);
      if (!Number.isFinite(sourceRate) || sourceRate <= 0 || !Number.isFinite(targetRate) || targetRate <= 0) return sum;
      return sum + (amount / sourceRate) * targetRate;
    }, 0);
    const hasMissingRate = rows.some((expense) => {
      const source = String(expense.currency || defaultExpenseCurrency).toUpperCase();
      return source !== currencyFilter.toUpperCase()
        && (!Number.isFinite(currencyRateByCode.get(source)) || currencyRateByCode.get(source) <= 0
          || !Number.isFinite(targetRate) || targetRate <= 0);
    });
    return hasMissingRate
      ? 'Unavailable (missing exchange rate)'
      : formatMoney(total, { currency: currencyFilter });
  }, [currencyFilter, currencyRateByCode, defaultExpenseCurrency, expenses]);
  const totalPending = totalExpenseAmount('Pending');
  const totalApproved = totalExpenseAmount('Approved');
  const totalReimbursed = totalExpenseAmount('Reimbursed');
  const expenseCurrencyOptions = useMemo(() => [...new Set([
    defaultExpenseCurrency,
    ...availableCurrencies.map((row) => row.code),
  ])], [availableCurrencies, defaultExpenseCurrency]);
  const genericSummaryCardStyle = {
    flex: '1 1 0', minWidth: 170, padding: '1rem 1.1rem', borderRadius: 12,
    border: '1px solid var(--border-color)', background: 'var(--surface-color, var(--card-bg))',
    boxShadow: '0 2px 8px rgba(15, 23, 42, 0.05)',
  };
  const genericSummaryLabelStyle = {
    display: 'block', color: 'var(--text-secondary)', fontSize: '0.72rem', fontWeight: 700,
    letterSpacing: '0.06em', textTransform: 'uppercase', marginBottom: '0.35rem',
  };
  const genericSummaryValueStyle = { display: 'block', fontSize: '1.25rem', fontWeight: 700 };
  const genericSummaryHintStyle = { display: 'block', marginTop: '0.25rem', color: 'var(--text-secondary)', fontSize: '0.75rem' };
  const newExpenseButton = (
    <button
      type="button"
      className="btn-primary finance-page__primary-action"
      onClick={() => setIsCreateFormOpen(true)}
      style={{ display: 'flex', alignItems: 'center', gap: '0.45rem', padding: '0.65rem 1rem', whiteSpace: 'nowrap' }}
    >
      <Plus size={16} /> New Expense
    </button>
  );

  return (
    <div className={`expenses-page finance-page${isGeneric ? ' expenses-page--generic' : ''}`} style={{ padding: isGeneric ? '1.5rem clamp(1.25rem, 3vw, 3rem)' : '2rem', height: isGeneric ? 'auto' : '100%', maxHeight: isGeneric ? 'none' : '100%', minHeight: isGeneric ? 'max-content' : 0, boxSizing: 'border-box', overflow: isGeneric ? 'visible' : 'hidden', ...(isGeneric ? { overflowY: 'visible' } : {}), display: 'flex', flexDirection: 'column', animation: 'fadeIn 0.5s ease-out' }}>
      <header className="finance-page__header" style={{ marginBottom: isGeneric ? '1rem' : '2rem', ...(isGeneric ? { display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: '1rem' } : {}) }}>
        <div>
        <h1 className="finance-page__title" style={{ fontSize: '2rem', fontWeight: 'bold', display: 'flex', alignItems: 'center', gap: '0.75rem' }}>
          <Receipt size={26} color="var(--accent-color)" /> Expense Management
          {isGeneric && <PageHeaderInfo popover description="Track, approve, and reimburse team expenses." />}
        </h1>
        {!isGeneric && <p className="finance-page__subtitle" style={{ color: 'var(--text-secondary)', marginTop: '0.25rem' }}>
          Track, approve, and reimburse team expenses.
        </p>}
        </div>
        {isGeneric && (
          <div className="expenses-header-actions" style={{ display: 'flex', alignItems: 'center', justifyContent: 'flex-end', gap: '0.65rem', flexWrap: 'wrap' }}>
            {expenses.length > 0 && (
              <>
                <DateRangeFilter value={dateFilter} onChange={setDateFilter} label={null} />
                {visibleExpenses.length !== expenses.length && (
                  <span style={{ fontSize: '0.75rem', color: 'var(--text-secondary)', whiteSpace: 'nowrap' }}>
                    {visibleExpenses.length} of {expenses.length}
                  </span>
                )}
              </>
            )}
            {newExpenseButton}
            {isGeneric && <button type="button" className="btn-secondary" onClick={generateExpenseUrl} style={{ display: 'flex', alignItems: 'center', gap: '0.45rem', padding: '0.65rem 1rem', whiteSpace: 'nowrap' }}><Link2 size={16} /> Generate Expense URL</button>}
          </div>
        )}
      </header>
      {isGeneric && publicExpenseLink && (
        <div
          className="expense-link-backdrop--generic"
          role="dialog"
          aria-modal="true"
          aria-label="Expense URL generated"
          onClick={(e) => {
            if (e.target === e.currentTarget) setPublicExpenseLink(null);
          }}
          style={{
            position: 'fixed',
            inset: 0,
            zIndex: 1100,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            padding: '1rem',
            background: 'rgba(15, 23, 42, 0.5)',
          }}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            style={{
              width: 'min(680px, 100%)',
              padding: '1.5rem',
              borderRadius: '16px',
              border: '1px solid var(--border-color)',
              background: 'var(--modal-bg, var(--bg-color))',
              boxShadow: '0 25px 50px -12px rgba(0,0,0,0.28)',
            }}
          >
            <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: '1rem', marginBottom: '1rem' }}>
              <div>
                <h2 style={{ margin: 0, fontSize: '1.25rem', fontWeight: 700 }}>Expense URL generated</h2>
                <p style={{ margin: '0.35rem 0 0', color: 'var(--text-secondary)', fontSize: '0.9rem' }}>Share this link to collect an expense using the same fields as the public expense form.</p>
              </div>
              <button type="button" className="btn-secondary" onClick={() => setPublicExpenseLink(null)} aria-label="Close expense URL dialog" style={{ padding: '0.45rem 0.7rem' }}>×</button>
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', padding: '0.65rem 0.75rem', border: '1px solid var(--border-color)', borderRadius: 8, background: 'var(--surface-color)' }}>
              <input readOnly aria-label="Generated expense URL" value={publicExpenseLink.url} style={{ flex: 1, minWidth: 0, border: 0, outline: 0, background: 'transparent', color: 'var(--text-primary)' }} />
              <button type="button" className="btn-secondary" onClick={copyPublicExpenseLink} title="Copy expense URL" aria-label="Copy expense URL"><Copy size={15} /></button>
            </div>
            <small style={{ display: 'block', marginTop: '0.55rem', color: 'var(--text-secondary)' }}>This link expires in 2 days.</small>
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '0.65rem', marginTop: '1.25rem', flexWrap: 'wrap' }}>
              <button type="button" className="btn-secondary" onClick={() => setPublicExpenseLink(null)}>Close</button>
            </div>
          </div>
        </div>
      )}

      {/* Summary Stats */}
      <div className="expenses-summary-row" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '1rem', marginBottom: isGeneric ? '1rem' : '1.75rem', flexWrap: 'wrap' }}>
        <div style={{ display: 'flex', gap: '0.75rem', flexWrap: 'wrap', ...(isGeneric ? { flex: '1 1 auto', minWidth: 0 } : {}) }}>
          {(isTravel || isGeneric) ? <button
              type="button"
              aria-label={`Show pending expenses (${totalPending})`}
              aria-pressed={statusFilter === 'Pending'}
              onClick={() => setStatusFilter(statusFilter === 'Pending' ? 'all' : 'Pending')}
              style={{
                padding: '0.4rem 1rem', borderRadius: '999px', fontSize: '0.8rem', fontWeight: '600',
                background: 'rgba(245,158,11,0.1)', color: '#f59e0b', border: '1px solid rgba(245,158,11,0.3)',
                height: 38, boxSizing: 'border-box', display: 'flex', alignItems: 'center', gap: '0.4rem', cursor: 'pointer',
                outline: statusFilter === 'Pending' ? '2px solid #f59e0b' : 'none', outlineOffset: '2px',
              }}
            ><IndianRupee size={12} /> Pending: {totalPending}</button> : <span style={{ ...genericSummaryCardStyle, color: '#f59e0b', borderColor: 'rgba(245,158,11,0.35)' }}>
            <span style={genericSummaryLabelStyle}>Total pending</span><span style={genericSummaryValueStyle}>{totalPending}</span><span style={genericSummaryHintStyle}>Pending expenses</span></span>}
          {(isTravel || isGeneric) ? <button
              type="button"
              aria-label={`Show approved expenses (${totalApproved})`}
              aria-pressed={statusFilter === 'Approved'}
              onClick={() => setStatusFilter(statusFilter === 'Approved' ? 'all' : 'Approved')}
              style={{
                padding: '0.4rem 1rem', borderRadius: '999px', fontSize: '0.8rem', fontWeight: '600',
                background: 'rgba(16,185,129,0.1)', color: '#10b981', border: '1px solid rgba(16,185,129,0.3)',
                height: 38, boxSizing: 'border-box', display: 'flex', alignItems: 'center', gap: '0.4rem', cursor: 'pointer',
                outline: statusFilter === 'Approved' ? '2px solid #10b981' : 'none', outlineOffset: '2px',
              }}
            ><CheckCircle2 size={12} /> Approved: {totalApproved}</button> : <span style={{ ...genericSummaryCardStyle, color: '#10b981', borderColor: 'rgba(16,185,129,0.35)' }}>
            <span style={genericSummaryLabelStyle}>Total approved</span><span style={genericSummaryValueStyle}>{totalApproved}</span><span style={genericSummaryHintStyle}>Approved expenses</span></span>}
          {(isTravel || isGeneric) ? <button
              type="button"
              aria-label={`Show paid-back expenses (${totalReimbursed})`}
              aria-pressed={statusFilter === 'Reimbursed'}
              onClick={() => setStatusFilter(statusFilter === 'Reimbursed' ? 'all' : 'Reimbursed')}
              style={{
                padding: '0.4rem 1rem', borderRadius: '999px', fontSize: '0.8rem', fontWeight: '600',
                background: 'rgba(59,130,246,0.1)', color: '#3b82f6', border: '1px solid rgba(59,130,246,0.3)',
                height: 38, boxSizing: 'border-box', display: 'flex', alignItems: 'center', gap: '0.4rem', cursor: 'pointer',
                outline: statusFilter === 'Reimbursed' ? '2px solid #3b82f6' : 'none', outlineOffset: '2px',
              }}
            ><IndianRupee size={12} /> Reimbursed: {totalReimbursed}</button> : <span style={{ ...genericSummaryCardStyle, color: '#3b82f6', borderColor: 'rgba(59,130,246,0.35)' }}>
            <span style={genericSummaryLabelStyle}>Total reimbursed</span><span style={genericSummaryValueStyle}>{totalReimbursed}</span><span style={genericSummaryHintStyle}>Reimbursed expenses</span></span>}
          {(isTravel || isGeneric) ? <button
              type="button"
              aria-label={`Show all expenses (${expenseStats.total ?? expenses.length})`}
              aria-pressed={statusFilter === 'all'}
              onClick={() => setStatusFilter('all')}
              style={{
                padding: '0.4rem 1rem', borderRadius: '999px', fontSize: '0.8rem', fontWeight: '600',
                background: 'var(--subtle-bg-4)', color: 'var(--text-secondary)', border: '1px solid var(--border-color)',
                height: 38, boxSizing: 'border-box', cursor: 'pointer', outline: statusFilter === 'all' ? '2px solid var(--accent-color)' : 'none', outlineOffset: '2px',
              }}
            >{expenseStats.total ?? expenses.length} total expenses</button> : <span style={genericSummaryCardStyle}>
            <span style={genericSummaryLabelStyle}>Total expenses</span><span style={genericSummaryValueStyle}>{expenseStats.total ?? expenses.length}</span><span style={genericSummaryHintStyle}>All expense records</span></span>}
        </div>
        {!isGeneric && newExpenseButton}
      </div>

      {isCreateFormOpen && createPortal((
        <div
          className={isGeneric ? 'expense-create-backdrop--generic' : undefined}
          role="dialog"
          aria-modal="true"
          aria-label="Create Expense"
          style={{
            position: 'fixed',
            inset: 0,
            zIndex: 1000,
            background: isGeneric ? 'rgba(15, 23, 42, 0.5)' : 'var(--catalogue-modal-backdrop)',
            backdropFilter: isGeneric ? 'none' : 'blur(4px)',
            WebkitBackdropFilter: isGeneric ? 'none' : 'blur(4px)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            padding: '1rem',
            boxSizing: 'border-box',
            overflow: 'hidden',
          }}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className={`expense-create-modal${isGeneric ? ' expense-create-modal--generic' : ''}${isTravel ? ' expense-create-modal--travel' : ''}`}
            style={{
              padding: 0,
              width: 'min(720px, calc(100vw - 2rem))',
              maxWidth: '100%',
              height: 'auto',
              minHeight: 0,
              maxHeight: 'calc(100dvh - 2rem)',
              overflow: 'hidden',
              margin: 0,
              boxSizing: 'border-box',
              display: 'flex',
              flexDirection: 'column',
              background: 'var(--modal-bg, var(--bg-color))',
              backgroundColor: 'var(--modal-bg, var(--bg-color))',
              borderRadius: '16px',
              border: '1px solid var(--border-color)',
              boxShadow: '0 25px 50px -12px rgba(0,0,0,0.28)',
            }}
          >
            <h3 className="expense-create-modal__header" style={{ fontSize: '1.15rem', fontWeight: '600', marginBottom: '1rem', display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '0.5rem' }}>
              <span style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                <Plus size={20} color="var(--accent-color)" /> New Expense
              </span>
              <button
                type="button"
                onClick={() => setIsCreateFormOpen(false)}
                style={{
                  background: 'transparent', border: '1px solid var(--border-color)', cursor: 'pointer',
                  color: 'var(--text-secondary)', padding: '0.45rem', borderRadius: '6px',
                  display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
                }}
                aria-label="Close create expense form"
              >
                <XCircle size={18} />
              </button>
            </h3>
            <form className="expense-create-modal__form" onSubmit={(e) => createExpense(e, 'Pending')} style={{ display: 'flex', flexDirection: 'column', gap: 0, flex: '1 1 auto', minHeight: 0, overflow: 'hidden' }}>
              <div className="expense-create-modal__body">
              {isTravel && <div>
                <label style={{ display: 'block', fontSize: '0.875rem', marginBottom: '0.5rem', color: 'var(--text-secondary)' }}>
                  Expense For <span style={{ color: '#ef4444' }}>*</span>
                </label>
                <select required className="input-field" value={form.expenseType}
                  onChange={e => setForm({ ...EMPTY_FORM, expenseType: e.target.value })}
                  style={{ background: 'var(--input-bg)' }}>
                  {isTravel && <option value="">Select Office or Trip</option>}
                  {EXPENSE_SOURCE_TYPES.map(type => <option key={type.value} value={type.value}>{type.label}</option>)}
                </select>
              </div>}

              {form.expenseType === 'TRIP' && <div>
                <label style={{ display: 'block', fontSize: '0.875rem', marginBottom: '0.5rem', color: 'var(--text-secondary)' }}>
                  Sub-brand <span style={{ color: '#ef4444' }}>*</span>
                </label>
                <select required className="input-field" value={form.subBrand}
                  onChange={e => setForm({ ...form, subBrand: e.target.value, quoteId: '', tmcTripId: '' })}
                  style={{ background: 'var(--input-bg)' }}>
                  <option value="">Select sub-brand</option>
                  {EXPENSE_SUB_BRANDS.map(brand => <option key={brand.value} value={brand.value}>{brand.label}</option>)}
                </select>
              </div>}

              {form.subBrand && form.subBrand === 'tmc' && <div>
                <label style={{ display: 'block', fontSize: '0.875rem', marginBottom: '0.5rem', color: 'var(--text-secondary)' }}>
                  TMC Trip <span style={{ color: '#ef4444' }}>*</span>
                </label>
                <SearchableSelect
                  required
                  value={form.tmcTripId}
                  onChange={tmcTripId => setForm({ ...form, tmcTripId })}
                  options={tmcTrips.map(trip => ({
                    value: String(trip.id),
                    label: `${trip.tripCode} — ${trip.destination}`,
                    keywords: `${trip.tripCode || ''} ${trip.destination || ''}`,
                  }))}
                  placeholder="Search TMC trips..."
                  emptyLabel="No TMC trips found"
                  ariaLabel="TMC Trip"
                  allowClear={false}
                  boundarySelector=".expense-create-modal"
                />
              </div>}

              {form.subBrand && form.subBrand !== 'tmc' && <div>
                <label style={{ display: 'block', fontSize: '0.875rem', marginBottom: '0.5rem', color: 'var(--text-secondary)' }}>
                  Quote ID <span style={{ color: '#ef4444' }}>*</span>
                </label>
                <select required className="input-field" value={form.quoteId}
                  onChange={e => setForm({ ...form, quoteId: e.target.value })}
                  style={{ background: 'var(--input-bg)' }}>
                  <option value="">Select quote</option>
                  {quotes.filter(quote => quote.subBrand === form.subBrand).map(quote => <option key={quote.id} value={quote.id}>#{quote.id} — {quote.contact?.name || `Quote ${quote.id}`}</option>)}
                </select>
              </div>}

              {form.expenseType && (
                <>
              <div>
                <label style={{ display: 'block', fontSize: '0.875rem', marginBottom: '0.5rem', color: 'var(--text-secondary)' }}>
                  Title <span style={{ color: '#ef4444' }}>*</span>
                </label>
                <input type="text" required className="input-field" placeholder="Enter expense title"
                  value={form.recipientName} onChange={e => setForm({ ...form, recipientName: e.target.value })} />
              </div>

              <div>
                <label style={{ display: 'block', fontSize: '0.875rem', marginBottom: '0.5rem', color: 'var(--text-secondary)' }}>Description</label>
                <input type="text" className="input-field" placeholder="Enter description"
                  value={form.description} onChange={e => setForm({ ...form, description: e.target.value })} />
              </div>

              {isGeneric && billingConfig.expenses.billingNumber && <label style={{ display: 'grid', gap: '0.35rem', fontSize: '0.875rem', color: 'var(--text-secondary)' }}>Billing / Reference No.
                <input className="input-field" placeholder="Billing or reference number" value={form.billingNumber} onChange={e => setForm({ ...form, billingNumber: e.target.value, referenceNumber: e.target.value })} />
              </label>}

              {form.expenseType !== 'TRIP' && <div>
                <label style={{ display: 'block', fontSize: '0.875rem', marginBottom: '0.5rem', color: 'var(--text-secondary)' }}>
                  Category <span style={{ color: '#ef4444' }}>*</span>
                </label>
                <SearchableSelect
                  value={form.category}
                  onChange={category => category === ADD_CATEGORY_OPTION ? addCategory() : setForm({ ...form, category })}
                  options={[
                    { value: ADD_CATEGORY_OPTION, label: '＋ Add Category' },
                    ...availableExpenseCategories.map(category => ({ value: category, label: category })),
                    ...(!availableExpenseCategories.includes(form.category) && form.category ? [{ value: form.category, label: form.category }] : []),
                  ]}
                  placeholder="Search expense categories..."
                  ariaLabel="Category"
                  allowClear={false}
                  boundarySelector=".expense-create-modal"
                />
              </div>}

              {isGeneric && <div>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '0.5rem', marginBottom: '0.5rem' }}>
                  <label style={{ fontSize: '0.875rem', color: 'var(--text-secondary)' }}>
                    Expense Type <span style={{ color: '#ef4444' }}>*</span>
                  </label>
                </div>
                <select required className="input-field" value={form.expenseTypeId} onChange={async (e) => {
                  if (e.target.value === '__add_expense_type__') {
                    await addExpenseType();
                    return;
                  }
                  setForm({ ...form, expenseTypeId: e.target.value });
                }}>
                  <option value="__add_expense_type__">＋ Add Expense Type</option>
                  <option value="">Select expense type</option>
                  {expenseTypes.map(type => <option key={type.id} value={type.id}>{type.name}</option>)}
                </select>
              </div>}

              <div>
                <label style={{ display: 'block', fontSize: '0.875rem', marginBottom: '0.5rem', color: 'var(--text-secondary)' }}>
                  Amount ({currencySymbol()}) <span style={{ color: '#ef4444' }}>*</span>
                </label>
                <input type="number" step="0.01" min="0" required className="input-field" placeholder="Enter amount"
                  value={form.amount} onChange={e => setForm({ ...form, amount: e.target.value })} />
              </div>

              {isTravel && <div className="expense-bill-upload">
                <span className="expense-bill-upload__label">Upload bill</span>
                <label className="expense-bill-upload__control" htmlFor="expense-bill-file">
                  <span className="expense-bill-upload__button">Choose PDF</span>
                  <span className="expense-bill-upload__filename">{form.pdfFile?.name || 'No file selected'}</span>
                </label>
                <input
                  id="expense-bill-file"
                  type="file"
                  accept="application/pdf,.pdf"
                  className="expense-bill-upload__input"
                  aria-label="Upload bill"
                  onChange={e => setForm({ ...form, pdfFile: e.target.files?.[0] || null })}
                />
              </div>}
              {isGeneric && billingConfig.expenses.uploadPdf && <label style={{ display: 'grid', gap: '0.35rem', fontSize: '0.875rem', color: 'var(--text-secondary)' }}>Upload PDF
                <input type="file" accept="application/pdf,.pdf" className="input-field" aria-label="Upload PDF" onChange={e => setForm({ ...form, pdfFile: e.target.files?.[0] || null })} />
              </label>}

              <div>
                <label style={{ display: 'block', fontSize: '0.875rem', marginBottom: '0.5rem', color: 'var(--text-secondary)' }}>
                  Transaction Date <span style={{ color: '#ef4444' }}>*</span>
                </label>
                <input type="date" required className="input-field" value={form.expenseDate}
                  max={isGeneric ? todayDateInput(tenant?.timezone) : undefined}
                  onChange={e => setForm({ ...form, expenseDate: e.target.value })} />
              </div>

              <div className="expense-payment-methods">
                <label style={{ display: 'block', fontSize: '0.875rem', marginBottom: '0.75rem', color: 'var(--text-secondary)' }}>
                  Payment Method {isGeneric && <span style={{ color: '#ef4444' }}>*</span>}
                  {!isTravel && <span style={{ fontSize: '0.75rem', color: 'var(--text-secondary)', marginLeft: '0.5rem' }}>(split across one or more — total must equal Amount)</span>}
                </label>
                <div className="expense-payment-method-grid" style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '0.75rem' }}>
                  {PAYMENT_METHODS.map(method => (
                    <div key={method}>
                      <label style={{ display: 'block', fontSize: '0.75rem', marginBottom: '0.3rem', color: 'var(--text-secondary)', textTransform: 'capitalize' }}>
                        {method === 'upi' ? 'UPI' : method}
                      </label>
                      <input type="number" step="0.01" min="0" className="input-field" placeholder="0.00"
                        value={form.payment[method]}
                        onChange={e => setForm({ ...form, payment: { ...form.payment, [method]: e.target.value } })} />
                    </div>
                  ))}
                </div>
                {isTravel && <div role="status" style={{ marginTop: '0.65rem', fontSize: '0.8rem', color: 'var(--text-secondary)' }}>
                  Paid: {formatMoney(PAYMENT_METHODS.reduce((sum, method) => sum + (Number(form.payment[method]) || 0), 0))} · Balance: {formatMoney(Math.max(0, (Number(form.amount) || 0) - PAYMENT_METHODS.reduce((sum, method) => sum + (Number(form.payment[method]) || 0), 0)))} · {PAYMENT_METHODS.reduce((sum, method) => sum + (Number(form.payment[method]) || 0), 0) === 0 ? 'Unpaid' : PAYMENT_METHODS.reduce((sum, method) => sum + (Number(form.payment[method]) || 0), 0) >= Number(form.amount) ? 'Paid' : 'Partially Paid'}
                </div>}
                {isTravel && PAYMENT_METHODS.every(method => !(Number(form.payment[method]) > 0)) && <small>Enter a payment amount to create this expense.</small>}
              </div>

                </>
              )}

              </div>

              {form.expenseType && (
              <div className="expense-create-modal__footer" style={{ display: 'flex', gap: '0.75rem', flexWrap: 'wrap' }}>
                <button
                  type="button"
                  onClick={() => setIsCreateFormOpen(false)}
                  className="btn-secondary"
                  style={{ flex: '1 1 180px', padding: '1rem' }}
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="btn-primary"
                  disabled={isTravel && PAYMENT_METHODS.every(method => !(Number(form.payment[method]) > 0))}
                  style={{ flex: '2 1 240px', padding: '1rem', width: '100%' }}
                >
                  {(isGeneric || isTravel) && user?.role === 'ADMIN' ? 'Create Expense' : 'Submit for Approval'}
                </button>
              </div>
              )}
            </form>
          </div>
        </div>
      ), document.body)}

      {isTravel && paymentExpense && createPortal(
        <div role="dialog" aria-modal="true" aria-label="Record Payment" className="expense-record-payment-backdrop">
          <form onSubmit={recordPayment} className="expense-record-payment-modal">
            <div className="expense-record-payment-header">
              <div><h3>Record Payment</h3><span>Balance due: <strong>{formatExpenseAmount(paymentExpense.balanceDue, paymentExpense.currency)}</strong></span></div>
              <button type="button" className="expense-record-payment-close" aria-label="Close Record Payment" onClick={() => setPaymentExpense(null)}><XCircle size={18} /></button>
            </div>
            <div className="expense-record-payment-body">
              <div className="expense-record-payment-grid">
                <label>Amount <span aria-hidden="true">*</span><input aria-label="Payment amount" className="input-field" type="number" step="0.01" min="0.01" max={paymentExpense.balanceDue} required value={paymentForm.amount} onChange={e => setPaymentForm({ ...paymentForm, amount: e.target.value })} /></label>
                <label>Method <span aria-hidden="true">*</span><select aria-label="Payment method" className="input-field" value={paymentForm.method} onChange={e => setPaymentForm({ ...paymentForm, method: e.target.value })}>{PAYMENT_METHODS.map(method => <option key={method} value={method}>{method === 'upi' ? 'UPI' : method[0].toUpperCase() + method.slice(1)}</option>)}</select></label>
                <label>Payment date <span aria-hidden="true">*</span><input aria-label="Payment date" className="input-field" type="date" required value={paymentForm.paidAt} onChange={e => setPaymentForm({ ...paymentForm, paidAt: e.target.value })} /></label>
                <label>Transaction reference<input aria-label="Transaction reference" className="input-field" value={paymentForm.transactionRef} onChange={e => setPaymentForm({ ...paymentForm, transactionRef: e.target.value })} /></label>
              </div>
              <div className="expense-record-payment-proof">
                <span>Payment proofs <small>(optional, up to 5 PDFs)</small></span>
                <label htmlFor="expense-payment-proof-file" className="expense-record-payment-proof-control"><span>Choose PDFs</span><span>{paymentForm.proofs.length ? paymentForm.proofs.length === 1 ? paymentForm.proofs[0].name : `${paymentForm.proofs.length} PDFs selected` : 'No files selected'}</span></label>
                <input id="expense-payment-proof-file" aria-label="Payment proofs" type="file" accept="application/pdf,.pdf" multiple onChange={e => setPaymentForm({ ...paymentForm, proofs: Array.from(e.target.files || []) })} />
              </div>
            </div>
            <div className="expense-record-payment-footer"><button type="button" className="expense-record-payment-cancel" onClick={() => setPaymentExpense(null)}>Cancel</button><button type="submit" className="expense-record-payment-submit" disabled={paymentSaving}>{paymentSaving ? 'Saving...' : 'Record Payment'}</button></div>
          </form>
        </div>, document.body)}

      {selectedExpense && (
        <div
          className={isGeneric ? 'expense-details-backdrop--generic' : undefined}
          role="dialog"
          aria-modal="true"
          aria-label={`Expense details for ${selectedExpense.title || 'expense'}`}
          onClick={(e) => {
            if (e.target === e.currentTarget) setSelectedExpense(null);
          }}
          style={{
            position: 'fixed',
            inset: 0,
            zIndex: 1000,
            background: isGeneric ? 'rgba(15, 23, 42, 0.5)' : 'var(--catalogue-modal-backdrop)',
            backdropFilter: isGeneric ? 'none' : 'blur(4px)',
            WebkitBackdropFilter: isGeneric ? 'none' : 'blur(4px)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            padding: '1rem',
            overflowY: 'auto',
          }}
        >
          <div
            className={isGeneric ? 'expense-details-modal--generic' : undefined}
            onClick={(e) => e.stopPropagation()}
            style={{
              width: 'min(620px, 100%)',
              maxHeight: 'calc(100vh - 2rem)',
              overflowY: 'auto',
              padding: '1.5rem',
              boxSizing: 'border-box',
              background: 'var(--modal-bg, var(--bg-color))',
              border: '1px solid var(--border-color)',
              borderRadius: 16,
              boxShadow: '0 25px 50px -12px rgba(0,0,0,0.28)',
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '1rem', marginBottom: '1.25rem' }}>
              <h3 style={{ margin: 0, fontSize: '1.15rem', fontWeight: 600 }}>Expense Details</h3>
              <button
                type="button"
                onClick={() => setSelectedExpense(null)}
                aria-label="Close expense details"
                title="Close"
                style={{ background: 'transparent', border: '1px solid var(--border-color)', cursor: 'pointer', color: 'var(--text-secondary)', padding: '0.4rem', borderRadius: 6, display: 'inline-flex' }}
              >
                <XCircle size={18} />
              </button>
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: 'minmax(120px, 0.7fr) minmax(0, 1.3fr)', gap: '0.75rem 1rem', fontSize: '0.9rem' }}>
              <strong>Title</strong><span>{selectedExpense.title || '—'}</span>
              <strong>Amount</strong><span style={{ color: '#10b981', fontWeight: 600 }}>{formatExpenseAmount(selectedExpense.amount, selectedExpense.currency)}</span>
              {isTravel && <><strong>Paid Amount</strong><span>{formatExpenseAmount(selectedExpense.paidAmount || 0, selectedExpense.currency)}</span><strong>Balance Due</strong><span>{formatExpenseAmount(selectedExpense.balanceDue ?? selectedExpense.amount, selectedExpense.currency)}</span><strong>Payment Status</strong><span><PaymentStatusBadge status={selectedExpense.paymentStatus} /></span></>}
              <strong>Payment Mode</strong><span style={{ overflowWrap: 'anywhere' }}>{isTravel && selectedExpense.payments ? paymentHistoryModeLabel(selectedExpense.payments, amount => formatExpenseAmount(amount, selectedExpense.currency)) : paymentModeLabel(selectedExpense.notes, isGeneric ? (amount) => formatExpenseAmount(amount, selectedExpense.currency) : formatMoney)}</span>
              <strong>Category</strong><span><CategoryBadge category={selectedExpense.category} /></span>
              <strong>Status</strong><span><StatusBadge status={selectedExpense.status} /></span>
              <strong>{isGeneric ? 'Created By' : 'User'}</strong><span>{selectedExpense.user?.name || selectedExpense.user?.email || selectedExpense.submitterName || '—'}</span>
              <strong>{isGeneric ? 'Transaction Date' : 'Date'}</strong><span>{selectedExpense.expenseDate ? (isGeneric ? formatGenericExpenseDateTime(selectedExpense.expenseDate, selectedExpense.createdAt, tenant?.timezone) : formatDate(selectedExpense.expenseDate)) : '—'}</span>
              <strong>Expense Type</strong><span>{isGeneric ? (selectedExpense.expenseType || '—') : (selectedExpenseMeta.expenseType || selectedExpense.expenseType || 'OFFICE').toUpperCase()}</span>
              {!isGeneric && String(selectedExpenseMeta.expenseType || selectedExpense.expenseType || 'OFFICE').toUpperCase() === 'TRIP' && (
                <>
                  <strong>Sub-brand</strong><span>{selectedExpenseMeta.subBrand || selectedExpense.subBrand || '—'}</span>
                  <strong>Quote ID</strong>
                  <span>
                    {selectedExpenseMeta.quoteId
                      ? `#${selectedExpenseMeta.quoteId}${selectedQuote?.contact?.name ? ` — ${selectedQuote.contact.name}` : ''}`
                      : '—'}
                  </span>
                  <strong>TMC Trip ID</strong>
                  <span>
                    {selectedExpenseMeta.tmcTripId
                      ? `${selectedExpenseMeta.tmcTripId}${selectedTmcTrip?.tripCode ? ` — ${selectedTmcTrip.tripCode}` : ''}${selectedTmcTrip?.destination ? ` — ${selectedTmcTrip.destination}` : ''}`
                      : '—'}
                  </span>
                </>
              )}
              <strong>Description</strong><span style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{selectedExpense.description || '—'}</span>
              <strong>Created</strong><span>{isGeneric ? formatGenericCreatedAt(selectedExpense.createdAt, tenant?.timezone) : (selectedExpense.createdAt ? formatDate(selectedExpense.createdAt) : '—')}</span>
              {isTravel && <><strong>Payment History</strong><div className="expense-payment-history">
                {selectedExpense.payments?.length ? selectedExpense.payments.map((payment, paymentIndex) => {
                  const proofs = payment.proofs?.length ? payment.proofs : payment.proofUrl ? [{ url: payment.proofUrl, name: 'Payment proof' }] : paymentIndex === 0 && selectedExpense.pdfUrl ? [{ url: selectedExpense.pdfUrl, name: selectedExpense.pdfFileName || 'Payment proof' }] : [];
                  return <div key={payment.id} className={`expense-payment-history__entry${payment.status === 'CANCELLED' ? ' expense-payment-history__entry--cancelled' : ''}`}>
                    <div className="expense-payment-history__main"><strong>{formatExpenseAmount(payment.amount, selectedExpense.currency)}</strong><span>{payment.method === 'upi' ? 'UPI' : payment.method[0].toUpperCase() + payment.method.slice(1)} · {formatDate(payment.paidAt)}</span>{payment.status === 'CANCELLED' && <span className="expense-payment-history__cancelled">Cancelled</span>}</div>
                    {payment.transactionRef && <div className="expense-payment-history__meta">Ref: {payment.transactionRef}</div>}
                    {proofs.length > 0 && <div className="expense-payment-history__proofs">
                      {proofs.map((proof, index) => <a key={`${proof.url}-${index}`} href={proof.url} target="_blank" rel="noreferrer" title={proof.name || 'Payment proof'}>{`View payment proof${proofs.length > 1 ? ` ${index + 1}` : ''}`}</a>)}
                      {canRecordPayment && payment.status === 'ACTIVE' && !payment.legacy && <label className="expense-payment-history__upload">Replace PDFs<input type="file" accept="application/pdf,.pdf" multiple aria-label={`Replace proofs for payment ${payment.id}`} onChange={event => { const files = Array.from(event.target.files || []); event.target.value = ''; if (files.length) replacePaymentProofs(selectedExpense, payment, files); }} /></label>}
                    </div>}
                    {payment.cancelReason && <div className="expense-payment-history__meta">Reason: {payment.cancelReason}</div>}
                  </div>;
                }) : <span className="expense-payment-history__empty">No payments recorded</span>}
              </div></>}
              {isGeneric && selectedExpense.pdfUrl && (
                <>
                  <strong>PDF</strong>
                  <div style={{ minWidth: 0 }}>
                    <a
                      href={selectedExpense.pdfUrl}
                      target="_blank"
                      rel="noreferrer"
                      style={{ display: 'inline-block', marginBottom: '0.5rem', color: 'var(--primary-color, var(--accent-color))', overflowWrap: 'anywhere' }}
                    >
                      {selectedExpense.pdfFileName || 'View uploaded PDF'}
                    </a>
                    <iframe
                      src={selectedExpense.pdfUrl}
                      title="Expense PDF preview"
                      style={{ display: 'block', width: '100%', height: 260, border: '1px solid var(--border-color)', borderRadius: 8, background: '#fff' }}
                    />
                  </div>
                </>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Expenses Table */}
        <div className="card finance-page__table-card" style={{ padding: isGeneric ? 0 : '2rem', flex: isGeneric ? '0 0 auto' : 1, minHeight: 0, overflow: isGeneric ? 'visible' : 'hidden', display: 'flex', flexDirection: 'column' }}>
          {!isGeneric && <div className="finance-page__section-header" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '0.5rem', marginBottom: '1.5rem' }}>
            <h3 style={{ fontSize: '1.15rem', fontWeight: '600', margin: 0, display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
              <Receipt size={20} color="var(--accent-color)" />
              {statusFilter === 'all' ? 'All Expenses' : `${statusFilter} Expenses`}
            </h3>
            {isTravel && <div className="expense-travel-table-filters">
              <label className="expense-travel-table-filters__payment">Payment status<select aria-label="Filter by payment status" className="input-field" value={paymentStatusFilter} onChange={e => setPaymentStatusFilter(e.target.value)}><option value="all">All</option><option value="Unpaid">Unpaid</option><option value="Partially Paid">Partially Paid</option><option value="Paid">Paid</option></select></label>
              {expenses.length > 0 && <DateRangeFilter value={dateFilter} onChange={setDateFilter} label={null} />}
              {expenses.length > 0 && visibleExpenses.length !== expenses.length && <span style={{ fontSize: '0.75rem', color: 'var(--text-secondary)' }}>{visibleExpenses.length} of {expenses.length}</span>}
            </div>}
          {!isTravel && expenses.length > 0 && (
              <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', flexWrap: 'wrap' }}>
                <DateRangeFilter value={dateFilter} onChange={setDateFilter} label={null} />
                {visibleExpenses.length !== expenses.length && (
                  <span style={{ fontSize: '0.75rem', color: 'var(--text-secondary)' }}>
                    {visibleExpenses.length} of {expenses.length}
                  </span>
                )}
              </div>
            )}
          </div>}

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
            <p style={{ color: 'var(--text-secondary)', textAlign: 'center', padding: '2rem' }}>
              Loading expenses...
            </p>
          ) : expenses.length === 0 ? (
            <p style={{ color: 'var(--text-secondary)', textAlign: 'center', padding: '2rem' }}>
              No expenses recorded yet.
            </p>
          ) : visibleExpenses.length === 0 ? (
            <p style={{ color: 'var(--text-secondary)', textAlign: 'center', padding: '2rem' }}>
              No {statusFilter === 'all' ? 'expenses' : `${statusFilter.toLowerCase()} expenses`}
              {rangeStart && rangeEnd ? ' in the selected range.' : '.'}
            </p>
          ) : (
            <div
              className="expenses-table-scroll"
              ref={tableScrollRef}
              onScroll={handleTableScroll}
              style={{
                overflow: 'auto',
                overflowX: 'auto',
                scrollbarGutter: 'stable',
                minHeight: 0,
                maxHeight: isGeneric ? 520 : 'none',
                height: isGeneric ? 'auto' : undefined,
                flex: isGeneric ? '0 1 auto' : 1,
                marginLeft: isGeneric ? '1rem' : undefined,
                border: '1px solid var(--border-color)',
                borderRadius: 8,
                background: 'var(--surface-color)',
              }}
            >
              <table className={`expenses-table${isGeneric ? ' expenses-table--generic' : ''}`} style={{ width: '100%', minWidth: isGeneric ? `${genericExpenseTableMinWidth}px` : isTravel ? '2177px' : '1540px', borderCollapse: 'separate', borderSpacing: 0, fontSize: '0.875rem', tableLayout: 'fixed' }} onMouseDown={handleExpenseTableMouseDown}>
                <colgroup>
                  {isGeneric ? genericExpenseColumnWidths.map((width, index) => <col key={GENERIC_EXPENSE_COLUMNS[index].key} style={{ width: `${width}px` }} />) : <col style={{ width: '220px' }} />}
                  {!isGeneric && <>
                    <col style={{ width: '140px' }} /> {/* Amount */}
                    {isTravel && <><col style={{ width: '140px' }} /><col style={{ width: '140px' }} /><col style={{ width: '145px' }} /></>}
                    <col style={{ width: '190px' }} /> {/* Payment Mode */}
                    <col style={{ width: '150px' }} /> {/* Category */}
                    <col style={{ width: '130px' }} /> {/* Status */}
                    <col style={{ width: '220px' }} /> {/* User */}
                    <col style={{ width: '150px' }} /> {/* Date */}
                    <col style={{ width: isTravel ? '552px' : '340px' }} /> {/* Actions */}
                  </>}
                </colgroup>
                <thead>
                  <tr style={{ textAlign: 'left' }}>
                    {isGeneric && <th style={{ position: 'sticky', top: 0, zIndex: 3, padding: '0.75rem 0.5rem', color: 'var(--text-secondary)', fontWeight: '600', background: 'var(--bg-color)', backgroundClip: 'padding-box', boxShadow: 'inset 0 -1px 0 var(--border-color)', textAlign: 'center', cursor: 'col-resize' }}>#</th>}
                    <th style={{ position: 'sticky', top: 0, zIndex: 3, padding: '0.75rem 0.5rem', color: 'var(--text-secondary)', fontWeight: '600', background: 'var(--bg-color)', backgroundClip: 'padding-box', boxShadow: 'inset 0 -1px 0 var(--border-color)' }}>Title</th>
                    <th style={{ position: 'sticky', top: 0, zIndex: 3, padding: '0.75rem 0.5rem', color: 'var(--text-secondary)', fontWeight: '600', background: 'var(--bg-color)', backgroundClip: 'padding-box', boxShadow: 'inset 0 -1px 0 var(--border-color)' }}>
                      {isGeneric ? (
                        <span ref={currencyFilterRef} style={{ position: 'relative', display: 'inline-flex', alignItems: 'center', gap: '0.35rem' }}>
                          <span>Amount</span>
                          <button
                            type="button"
                            aria-label="Filter expenses by currency"
                            title="Filter by currency"
                            onClick={toggleCurrencyFilter}
                            style={{ display: 'inline-flex', alignItems: 'center', justifyContent: 'center', width: 26, height: 26, padding: 0, border: `1px solid ${currencyFilter !== 'ALL' ? 'var(--primary-color, var(--accent-color))' : 'var(--border-color)'}`, borderRadius: 5, background: currencyFilter !== 'ALL' ? 'var(--subtle-bg-4)' : 'var(--surface-color)', color: currencyFilter !== 'ALL' ? 'var(--primary-color, var(--accent-color))' : 'var(--text-secondary)', cursor: 'pointer' }}
                          >
                            <Filter size={14} aria-hidden="true" />
                          </button>
                          {currencyFilterOpen && (
                            createPortal(
                              <div ref={currencyFilterMenuRef} role="listbox" aria-label="Filter expenses by currency" style={{ position: 'fixed', top: currencyFilterMenuPosition.top, left: currencyFilterMenuPosition.left, zIndex: 2000, minWidth: 190, overflow: 'hidden', background: 'var(--modal-bg, #fff)', border: '1px solid var(--border-color)', borderRadius: 8, boxShadow: '0 10px 24px rgba(0,0,0,0.18)' }}>
                                {[['ALL', 'Original currency'], ...expenseCurrencyOptions.map((currency) => [currency, currency])].map(([value, label]) => (
                                  <button
                                    key={value}
                                    type="button"
                                    role="option"
                                    aria-selected={currencyFilter === value}
                                    onClick={() => {
                                      setCurrencyFilter(value);
                                      setCurrencyFilterOpen(false);
                                    }}
                                    style={{ display: 'block', width: '100%', padding: '0.45rem 0.65rem', border: 0, background: currencyFilter === value ? 'var(--primary-color, var(--accent-color))' : 'transparent', color: currencyFilter === value ? '#fff' : 'var(--text-primary)', textAlign: 'left', font: 'inherit', fontSize: '0.8rem', cursor: 'pointer' }}
                                  >
                                    {label}
                                  </button>
                                ))}
                              </div>,
                              document.body,
                            )
                          )}
                        </span>
                      ) : 'Total Amount'}
                    </th>
                    {isTravel && <><th style={{ position: 'sticky', top: 0, zIndex: 3, padding: '0.75rem 0.5rem', color: 'var(--text-secondary)', fontWeight: 600, background: 'var(--bg-color)' }}>Paid Amount</th><th style={{ position: 'sticky', top: 0, zIndex: 3, padding: '0.75rem 0.5rem', color: 'var(--text-secondary)', fontWeight: 600, background: 'var(--bg-color)' }}>Balance Due</th><th style={{ position: 'sticky', top: 0, zIndex: 3, padding: '0.75rem 0.5rem', color: 'var(--text-secondary)', fontWeight: 600, background: 'var(--bg-color)' }}>Payment Status</th></>}
                    <th style={{ position: 'sticky', top: 0, zIndex: 3, padding: '0.75rem 0.5rem', color: 'var(--text-secondary)', fontWeight: '600', background: 'var(--bg-color)', backgroundClip: 'padding-box', boxShadow: 'inset 0 -1px 0 var(--border-color)' }}>Payment Mode</th>
                    <th style={{ position: 'sticky', top: 0, zIndex: 3, padding: '0.75rem 0.5rem', color: 'var(--text-secondary)', fontWeight: '600', background: 'var(--bg-color)', backgroundClip: 'padding-box', boxShadow: 'inset 0 -1px 0 var(--border-color)' }}>Category</th>
                    {isGeneric && <th style={{ position: 'sticky', top: 0, zIndex: 3, padding: '0.75rem 0.5rem', color: 'var(--text-secondary)', fontWeight: '600', background: 'var(--bg-color)', backgroundClip: 'padding-box', boxShadow: 'inset 0 -1px 0 var(--border-color)' }}>Expense Type</th>}
                    <th style={{ position: 'sticky', top: 0, zIndex: 3, padding: '0.75rem 0.5rem', color: 'var(--text-secondary)', fontWeight: '600', background: 'var(--bg-color)', backgroundClip: 'padding-box', boxShadow: 'inset 0 -1px 0 var(--border-color)' }}>Status</th>
                    <th style={{ position: 'sticky', top: 0, zIndex: 3, padding: '0.75rem 0.5rem', color: 'var(--text-secondary)', fontWeight: '600', background: 'var(--bg-color)', backgroundClip: 'padding-box', boxShadow: 'inset 0 -1px 0 var(--border-color)' }}>{isGeneric ? 'Created By' : 'User'}</th>
                    <th style={{ position: 'sticky', top: 0, zIndex: 3, padding: '0.75rem 0.5rem', color: 'var(--text-secondary)', fontWeight: '600', background: 'var(--bg-color)', backgroundClip: 'padding-box', boxShadow: 'inset 0 -1px 0 var(--border-color)' }}>{isGeneric ? 'Transaction Date' : 'Date'}</th>
                    <th className="expenses-table__actions-header" style={{ position: 'sticky', top: 0, zIndex: 3, padding: '0.75rem 0.5rem', color: 'var(--text-secondary)', fontWeight: '600', background: 'var(--bg-color)', backgroundClip: 'padding-box', boxShadow: 'inset 0 -1px 0 var(--border-color)' }}>Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {visibleExpenses.map((exp, index) => {
                    const paymentLabel = isTravel && exp.payments?.length ? [...new Set(exp.payments.filter(payment => payment.status === 'ACTIVE').map(payment => payment.method === 'upi' ? 'UPI' : payment.method[0].toUpperCase() + payment.method.slice(1)))].join(', ') || '—' : paymentModeOnlyLabel(exp.notes);
                    return (
                    <tr key={exp.id} style={{ borderBottom: '1px solid var(--border-color)', transition: '0.15s' }}
                      onMouseEnter={e => e.currentTarget.style.background = 'var(--subtle-bg-2)'}
                      onMouseLeave={e => e.currentTarget.style.background = 'transparent'}>
                      {isGeneric && <td style={{ padding: '0.75rem 0.5rem', color: 'var(--text-secondary)', fontWeight: '600', textAlign: 'center' }}>{index + 1}</td>}
                      <td style={{ padding: '0.75rem 0.5rem', fontWeight: '500' }}>{exp.title}</td>
                      <td style={{ padding: '0.75rem 0.5rem', fontWeight: '600', color: '#10b981' }}>
                        {formatExpenseAmount(exp.amount, exp.currency)}
                      </td>
                      {isTravel && <><td style={{ padding: '0.75rem 0.5rem' }}>{formatExpenseAmount(exp.paidAmount || 0, exp.currency)}</td><td style={{ padding: '0.75rem 0.5rem' }}>{formatExpenseAmount(exp.balanceDue ?? exp.amount, exp.currency)}</td><td style={{ padding: '0.75rem 0.5rem' }}><PaymentStatusBadge status={exp.paymentStatus} /></td></>}
                      <td style={{ padding: '0.75rem 0.5rem', color: 'var(--text-secondary)', overflow: 'hidden' }}>
                        <button
                          type="button"
                          onClick={() => openExpenseDetails(exp)}
                          aria-label={`View details for ${exp.title || 'expense'}`}
                          title="View expense details"
                          style={{ display: 'block', width: '100%', maxWidth: '100%', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', padding: 0, border: 0, background: 'transparent', color: 'inherit', font: 'inherit', textAlign: 'left', cursor: 'pointer' }}
                        >
                          {paymentLabel}
                        </button>
                      </td>
                      <td style={{ padding: '0.75rem 0.5rem', whiteSpace: 'nowrap', overflow: 'hidden' }}>
                        <CategoryBadge category={exp.category} />
                      </td>
                      {isGeneric && <td style={{ padding: '0.75rem 0.5rem', whiteSpace: 'nowrap', overflow: 'hidden' }}>
                        <CategoryBadge category={exp.expenseType || '—'} />
                      </td>}
                      <td style={{ padding: '0.75rem 0.5rem' }}>
                        <StatusBadge status={exp.status} />
                      </td>
                      <td style={{ padding: '0.75rem 0.5rem', color: 'var(--text-secondary)' }}>
                        {exp.user ? exp.user.name || exp.user.email : (exp.submitterName || '—')}
                      </td>
                      <td style={{ padding: '0.75rem 0.5rem', color: 'var(--text-secondary)' }}>
                        {isGeneric ? formatGenericExpenseDateTime(exp.expenseDate, exp.createdAt, tenant?.timezone) : formatDate(exp.expenseDate)}
                      </td>
                      <td className="expenses-table__actions-cell" style={{ padding: '0.75rem 0.5rem', whiteSpace: 'nowrap' }}>
                        <div className="expenses-table__actions" style={{ display: 'flex', gap: '0.35rem', flexWrap: 'nowrap' }}>
                          <button
                            type="button"
                            onClick={() => openExpenseDetails(exp)}
                            title="View details"
                            aria-label={`View details for ${exp.title || 'expense'}`}
                            style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', background: 'var(--subtle-bg)', color: 'var(--text-secondary)', border: '1px solid var(--border-color)', borderRadius: '6px', padding: '0.3rem 0.45rem', cursor: 'pointer', transition: '0.15s' }}
                          >
                            <Eye size={14} />
                          </button>
                          {canRecordPayment && Number(exp.balanceDue) > 0 && <button type="button" className="expense-record-payment-action" onClick={() => { setPaymentExpense(exp); setPaymentForm({ amount: '', method: 'cash', paidAt: new Date().toISOString().slice(0, 10), transactionRef: '', proofs: [], idempotencyKey: crypto.randomUUID() }); }}>Record Payment</button>}
                          {exp.status === 'Draft' && (
                            <>
                              <button
                                onClick={() => submitExpense(exp.id)}
                                title="Submit"
                                style={{
                                  display: 'flex', alignItems: 'center', gap: '0.25rem',
                                  background: 'rgba(245,158,11,0.15)', color: '#f59e0b',
                                  border: '1px solid rgba(245,158,11,0.3)', borderRadius: '6px',
                                  padding: '0.3rem 0.6rem', fontSize: '0.7rem', fontWeight: '600',
                                  cursor: 'pointer', transition: '0.15s',
                                }}>
                                Submit
                              </button>
                            </>
                          )}
                          {exp.status === 'Pending' && canReviewExpenses && (
                            <>
                              <button
                                onClick={() => approveExpense(exp.id)}
                                title="Approve"
                                style={{
                                  display: 'flex', alignItems: 'center', gap: '0.25rem',
                                  background: 'rgba(16,185,129,0.15)', color: '#10b981',
                                  border: '1px solid rgba(16,185,129,0.3)', borderRadius: '6px',
                                  padding: '0.3rem 0.6rem', fontSize: '0.7rem', fontWeight: '600',
                                  cursor: 'pointer', transition: '0.15s',
                                }}>
                                <CheckCircle2 size={12} /> Approve
                              </button>
                              <button
                                onClick={() => rejectExpense(exp.id)}
                                title="Reject"
                                style={{
                                  display: 'flex', alignItems: 'center', gap: '0.25rem',
                                  background: 'rgba(239,68,68,0.15)', color: '#ef4444',
                                  border: '1px solid rgba(239,68,68,0.3)', borderRadius: '6px',
                                  padding: '0.3rem 0.6rem', fontSize: '0.7rem', fontWeight: '600',
                                  cursor: 'pointer', transition: '0.15s',
                                }}>
                                <XCircle size={12} /> Reject
                              </button>
                            </>
                          )}
                          {!isGeneric && exp.status === 'Approved' && canReviewExpenses && (
                            <button
                              onClick={() => updateStatus(exp.id, 'Reimbursed')}
                              title="Mark Reimbursed"
                              style={{
                                display: 'flex', alignItems: 'center', gap: '0.25rem',
                                background: 'rgba(59,130,246,0.15)', color: '#3b82f6',
                                border: '1px solid rgba(59,130,246,0.3)', borderRadius: '6px',
                                padding: '0.3rem 0.6rem', fontSize: '0.7rem', fontWeight: '600',
                                cursor: 'pointer', transition: '0.15s',
                              }}>
                              <IndianRupee size={12} /> Reimburse
                            </button>
                          )}
                          <button
                            onClick={() => deleteExpense(exp.id)}
                            title="Delete"
                            style={{
                              display: 'flex', alignItems: 'center', gap: '0.25rem',
                              background: 'rgba(239,68,68,0.08)', color: '#ef4444',
                              border: '1px solid rgba(239,68,68,0.2)', borderRadius: '6px',
                              padding: '0.3rem 0.6rem', fontSize: '0.7rem', fontWeight: '600',
                              cursor: 'pointer', transition: '0.15s',
                            }}>
                            <Trash2 size={12} /> Delete
                          </button>
                        </div>
                      </td>
                    </tr>
                    );
                  })}
                  {loadingMore && (
                    <tr>
                      <td colSpan={7} style={{ padding: '1rem 0.5rem', textAlign: 'center', color: 'var(--text-secondary)' }}>
                        Loading more expenses...
                      </td>
                    </tr>
                  )}
                  {!loading && !loadingMore && hasMore && visibleExpenses.length > 0 && (
                    <tr>
                      <td colSpan={7} style={{ padding: '1rem 0.5rem', textAlign: 'center', color: 'var(--text-secondary)' }}>
                        Scroll to load more expenses.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          )}
        </div>

      <style>{`
        @keyframes fadeIn { from { opacity: 0; transform: translateY(8px); } to { opacity: 1; transform: none; } }
        .finance-page__table-card:hover {
          transform: none;
          box-shadow: 0 4px 15px rgba(0, 0, 0, 0.2);
          border-color: var(--border-color);
        }
        .expenses-page--generic .finance-page__table-card.card,
        .expenses-page--generic .finance-page__table-card.card:hover {
          padding: 0 !important;
          transform: none !important;
          transition: none !important;
          box-shadow: none !important;
          border-color: var(--border-color) !important;
        }
        .expenses-page--generic .finance-page__table-card.card::before,
        .expenses-page--generic .finance-page__table-card.card:hover::before {
          display: none !important;
          content: none !important;
        }
        .expenses-page--generic .expenses-table tbody tr {
          transition: none !important;
        }
        .expenses-page--generic .expenses-table tbody tr:hover,
        .expenses-page--generic .expenses-table tbody tr:hover > td {
          background: transparent !important;
          box-shadow: none !important;
          transition: none !important;
        }
        .finance-page__table-card::before { display: none; }
        /* Keep the action controls intact when a row has View plus three
           status actions. The table still owns horizontal scrolling on
           smaller viewports, but the last button is never clipped inside
           the Expenses card. */
        .expenses-page .expenses-table__actions-header,
        .expenses-page .expenses-table__actions-cell {
          min-width: 340px;
        }
        .expenses-page .expenses-table__actions-cell {
          overflow: visible !important;
        }
        .expenses-page .expenses-table__actions {
          width: max-content;
          min-width: 100%;
        }
        .expenses-page .expenses-table__actions > button {
          flex: 0 0 auto;
        }
        /* Generic CRM keeps the full actions column available, but uses a
           smaller footprint on compact desktop viewports so the data columns
           remain readable before horizontal scrolling is needed. */
        .expenses-page .expenses-table--generic .expenses-table__actions-header,
        .expenses-page .expenses-table--generic .expenses-table__actions-cell {
          min-width: 340px;
        }
        .expenses-page--generic .expenses-table-scroll { margin-right: 1rem; }
        .expenses-page--generic .expenses-table--generic :is(th, td) {
          border-right: 1px solid #c4ccd8;
        }
        .expenses-page--generic .expenses-table--generic :is(th, td):last-child {
          border-right: 0;
        }
        .expenses-page--generic .expenses-table--generic thead th { position: relative; }
        .expenses-page--generic .expenses-table--generic thead th::after {
          content: "";
          position: absolute;
          top: 0;
          right: 0;
          width: 8px;
          height: 100%;
          cursor: col-resize;
          border-right: 2px solid transparent;
        }
        .expenses-page--generic .expenses-table--generic thead th:hover::after { border-right-color: var(--primary-color, var(--accent-color)); }
        @media (min-width: 1201px) {
          .expenses-page--generic {
            height: 100% !important;
            max-height: 100% !important;
            min-height: 0 !important;
            overflow: hidden !important;
          }
          .expenses-page--generic .finance-page__table-card {
            flex: 1 1 auto !important;
            min-height: 0 !important;
            overflow: hidden !important;
          }
          body[data-vertical="generic"] .app-main > main.generic-expenses-page-content .expenses-page--generic .finance-page__table-card.card {
            padding-bottom: 0 !important;
          }
          .expenses-page--generic .expenses-table-scroll {
            flex: 1 1 auto !important;
            min-height: 0 !important;
            max-height: none !important;
            height: auto !important;
          }
        }
        @media (max-width: 1200px) {
          body[data-vertical="generic"] .app-main > main.generic-page-content:has(.expenses-page--generic) {
            height: auto !important;
            min-height: 0 !important;
            overflow-y: visible !important;
            scrollbar-gutter: auto;
            scrollbar-width: auto;
          }
          body[data-vertical="generic"] .app-main > main.generic-page-content:has(.expenses-page--generic)::-webkit-scrollbar {
            width: 12px;
          }
          body[data-vertical="generic"] .app-main > main.generic-page-content:has(.expenses-page--generic)::-webkit-scrollbar-track {
            background: var(--subtle-bg-2, #f1f3f6);
          }
          body[data-vertical="generic"] .app-main > main.generic-page-content:has(.expenses-page--generic)::-webkit-scrollbar-thumb {
            background: var(--border-color, #aab1bd);
            border-radius: 8px;
            border: 3px solid var(--subtle-bg-2, #f1f3f6);
          }
          .expenses-page--generic {
            height: max-content !important;
            max-height: none !important;
            min-height: calc(100vh + 1px) !important;
            flex: 0 0 auto !important;
            overflow-y: visible !important;
            touch-action: pan-y;
            overscroll-behavior-y: auto;
          }
          .expenses-page--generic .finance-page__table-card {
            flex: 0 0 auto !important;
            margin-bottom: 3rem !important;
            overflow: visible !important;
          }
          .expenses-page .expenses-table--generic th,
          .expenses-page .expenses-table--generic td {
            padding-left: 0.4rem !important;
            padding-right: 0.4rem !important;
            font-size: 0.8rem;
          }
          .expenses-page--generic {
            padding-bottom: 4rem !important;
          }
        }
        /* #513: collapse the 1fr 2fr two-column layout to a single stack on mobile.
           Same pattern as #478 (Tickets) and #480 (Tasks). minmax(0, ...) on the
           desktop grid prevents form-field min-content from forcing the column
           wider than 1fr would allow. */
        @media (max-width: 768px) {
          .expenses-page { padding: 1rem !important; }
          .expenses-grid { grid-template-columns: 1fr !important; gap: 1.25rem !important; }
          .expenses-page .card { padding: 1.25rem !important; }
        }
      `}</style>
    </div>
  );
}
