import { useState, useEffect, useLayoutEffect, useMemo, useContext, useCallback, useRef } from "react";
import { createPortal } from "react-dom";
import {
  Receipt,
  Plus,
  CheckCircle2,
  Trash2,
  Clock,
  AlertTriangle,
  Download,
  RefreshCw,
  CreditCard,
  Link2,
  Eye,
  ChevronDown,
  X,
  Filter,
  CalendarRange,
  UserRound,
  Package,
  ChevronLeft,
  ChevronRight,
  Search,
} from "lucide-react";
import { fetchApi, getAuthToken } from "../utils/api";
import { useNotify } from "../utils/notify";
import { AuthContext } from "../App";
import { useSearchParams } from "react-router-dom";
import { useActiveSubBrand } from "../utils/subBrand";
import { getImportedInvoicePaymentBreakdown } from "../utils/wellnessImportDetails";
import { SUB_BRAND_IDS, subBrandShortLabel } from "../utils/travelSubBrand";
import TopScrollSync from "../components/TopScrollSync";
import useResizableColumnWidths from "../utils/useResizableColumnWidths";
import SearchableSingleSelect from "./wellness/services/SearchableSingleSelect";
import SearchableDropdownSelect from "./wellness/services/SearchableDropdownSelect";
import PageHeaderInfo from '../components/PageHeaderInfo';
import { EMPTY_GENERIC_BILLING_CONFIG, parseGenericBillingConfig } from "../utils/genericBillingConfig";
import { formatGenericCrmDateTime } from "../utils/date";
const STATUS_CONFIG = {
  PAID: { color: "#10b981", bg: "rgba(16,185,129,0.15)", label: "Paid" },
  UNPAID: { color: "#f59e0b", bg: "rgba(245,158,11,0.15)", label: "Unpaid" },
  OVERDUE: { color: "#ef4444", bg: "rgba(239,68,68,0.15)", label: "Overdue" },
  VOIDED: { color: "#6b7280", bg: "rgba(107,114,128,0.15)", label: "Voided" },
};

function StatusBadge({ status, borderless = false, label = null }) {
  const cfg = STATUS_CONFIG[status] || STATUS_CONFIG.UNPAID;
  return (
    <span
      style={{
        padding: "0.2rem 0.7rem",
        borderRadius: "999px",
        fontSize: "0.75rem",
        fontWeight: "bold",
        backgroundColor: cfg.bg,
        color: cfg.color,
        // Use a zero-width transparent border for Wellness so browsers do not
        // add a visible status outline while the shared Generic/Travel badge
        // keeps its existing colored border.
        border: borderless ? "0 solid transparent" : `1px solid ${cfg.color}33`,
      }}
    >
      {label || cfg.label}
    </span>
  );
}

function RequiredMark() {
  return (
    <span
      className="invoice-required-mark"
      aria-hidden="true"
      title="Required"
      style={{ marginLeft: "0.2rem", color: "var(--danger-color, #ef4444)", fontWeight: 700 }}
    >
      *
    </span>
  );
}

function InvoiceSummaryChip({ interactive, active = false, onClick, style, children }) {
  if (!interactive) return <span style={style}>{children}</span>;
  return (
    <button
      type="button"
      className={`invoice-summary-filter-chip${active ? " is-active" : ""}`}
      onClick={onClick}
      aria-pressed={active}
      style={style}
    >
      {children}
    </button>
  );
}

const INVOICE_PAGE_SIZE_OPTIONS = [10, 25, 50];
const EMPTY_INVOICE_COLUMN_FILTERS = {
  currency: "ALL",
  status: "ALL",
  dueDatePreset: "ALL",
  dueDateFrom: "",
  dueDateTo: "",
  issuedDatePreset: "ALL",
  issuedDateFrom: "",
  issuedDateTo: "",
  contact: "",
};

function InvoiceHeaderFilter({ label, filterKey, activeFilter, hasValue, onToggle, children }) {
  const isOpen = activeFilter === filterKey;
  const triggerRef = useRef(null);
  const [popoverPosition, setPopoverPosition] = useState({ top: 0, left: 0 });

  useLayoutEffect(() => {
    if (!isOpen) return undefined;
    const positionPopover = () => {
      const rect = triggerRef.current?.getBoundingClientRect();
      if (!rect) return;
      const popupWidth = 210;
      setPopoverPosition({
        top: rect.bottom + 8,
        left: Math.max(8, Math.min(rect.left, window.innerWidth - popupWidth - 8)),
      });
    };
    positionPopover();
    window.addEventListener("resize", positionPopover);
    window.addEventListener("scroll", positionPopover, true);
    return () => {
      window.removeEventListener("resize", positionPopover);
      window.removeEventListener("scroll", positionPopover, true);
    };
  }, [isOpen]);

  return (
    <div className="invoice-header-filter" data-invoice-column-filter>
      <span>{label}</span>
      <button
        ref={triggerRef}
        type="button"
        className={`invoice-header-filter-button${hasValue ? " is-active" : ""}`}
        onClick={() => onToggle(isOpen ? null : filterKey)}
        aria-label={`Filter ${label}`}
        aria-expanded={isOpen}
      >
        <Filter size={14} aria-hidden="true" />
      </button>
      {isOpen && createPortal(
        <div
          className="invoice-header-filter-popover"
          data-invoice-column-filter
          style={{ top: popoverPosition.top, left: popoverPosition.left }}
        >
          {children}
        </div>,
        document.body,
      )}
    </div>
  );
}

function getInvoicePaginationPages(currentPage, totalPages) {
  if (totalPages <= 7) {
    return Array.from({ length: totalPages }, (_, index) => index + 1);
  }

  const pages = [1];
  const start = Math.max(2, currentPage - 1);
  const end = Math.min(totalPages - 1, currentPage + 1);

  if (start > 2) pages.push("ellipsis-start");
  for (let page = start; page <= end; page += 1) pages.push(page);
  if (end < totalPages - 1) pages.push("ellipsis-end");
  pages.push(totalPages);
  return pages;
}

function InvoicePagination({
  page,
  pageSize,
  pageSizeSelection,
  customPageSize,
  total,
  onPageChange,
  onPageSizeSelectionChange,
  onCustomPageSizeChange,
}) {
  if (total === 0) return null;

  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const firstRow = (page - 1) * pageSize + 1;
  const lastRow = Math.min(page * pageSize, total);
  const pages = getInvoicePaginationPages(page, totalPages);

  return (
    <nav
      className="invoice-pagination"
      aria-label="Invoice pagination"
      data-testid="invoice-pagination"
    >
      <div
        className="invoice-pagination-summary"
        aria-label={`Showing ${firstRow}-${lastRow} of ${total}`}
      >
        Showing <strong>{firstRow}-{lastRow}</strong> of <strong>{total}</strong>
        <label className="invoice-page-size-control">
          <span>Rows per page</span>
          <select
            value={pageSizeSelection}
            onChange={(event) => onPageSizeSelectionChange(event.target.value)}
            aria-label="Invoices per page"
          >
            {INVOICE_PAGE_SIZE_OPTIONS.map((option) => (
              <option key={option} value={String(option)}>
                {option}
              </option>
            ))}
            <option value="custom">Custom</option>
          </select>
          {pageSizeSelection === "custom" && (
            <input
              type="number"
              min="1"
              step="1"
              inputMode="numeric"
              value={customPageSize}
              onChange={(event) => onCustomPageSizeChange(event.target.value)}
              aria-label="Custom invoices per page"
              placeholder="Limit"
            />
          )}
        </label>
      </div>

      <div className="invoice-pagination-controls">
        <button
          type="button"
          className="invoice-page-button invoice-page-button--arrow"
          onClick={() => onPageChange(page - 1)}
          disabled={page === 1}
          aria-label="Previous invoice page"
        >
          <ChevronLeft size={15} aria-hidden="true" />
          <span>Previous</span>
        </button>
        {pages.map((pageNumber) =>
          typeof pageNumber === "string" ? (
            <span
              key={pageNumber}
              className="invoice-page-ellipsis"
              aria-hidden="true"
            >
              ...
            </span>
          ) : (
            <button
              key={pageNumber}
              type="button"
              className={`invoice-page-button${pageNumber === page ? " is-active" : ""}`}
              onClick={() => onPageChange(pageNumber)}
              aria-current={pageNumber === page ? "page" : undefined}
              aria-label={`Invoice page ${pageNumber}`}
            >
              {pageNumber}
            </button>
          ),
        )}
        <button
          type="button"
          className="invoice-page-button invoice-page-button--arrow"
          onClick={() => onPageChange(page + 1)}
          disabled={page === totalPages}
          aria-label="Next invoice page"
        >
          <span>Next</span>
          <ChevronRight size={15} aria-hidden="true" />
        </button>
      </div>
    </nav>
  );
}

import { formatMoney, currencySymbol } from "../utils/money";
import { formatDate, formatDateTime } from "../utils/date";
const formatCurrency = (value, currency = "USD") =>
  formatMoney(value, { currency, maximumFractionDigits: 2, minimumFractionDigits: 2 });

function totalsByCurrency(rows, fallbackCurrency, amountForRow = (row) => Number(row.amount || 0)) {
  const totals = new Map();
  for (const row of rows) {
    const currency = row.currency || fallbackCurrency;
    totals.set(currency, (totals.get(currency) || 0) + amountForRow(row));
  }
  return totals.size
    ? [...totals].map(([currency, amount]) => formatCurrency(amount, currency)).join(" · ")
    : formatCurrency(0, fallbackCurrency);
}

function totalInCurrency(rows, targetCurrency, rateByCode, amountForRow = (row) => Number(row.amount || 0)) {
  const target = String(targetCurrency || "USD").toUpperCase();
  const targetRate = rateByCode.get(target);
  let missingRate = false;
  const total = rows.reduce((sum, row) => {
    const amount = amountForRow(row);
    const source = String(row.currency || target).toUpperCase();
    if (source === target) return sum + amount;
    const sourceRate = rateByCode.get(source);
    if (!Number.isFinite(sourceRate) || sourceRate <= 0 || !Number.isFinite(targetRate) || targetRate <= 0) {
      missingRate = true;
      return sum;
    }
    return sum + ((amount / sourceRate) * targetRate);
  }, 0);
  return missingRate ? `Unavailable (missing exchange rate): ${totalsByCurrency(rows, target, amountForRow)}` : formatCurrency(total, target);
}

function getOutstandingAmount(invoice) {
  const amount = Number(invoice.amount) || 0;
  const balance = Number(invoice.balance);
  const amountPaid = Number(invoice.amountPaid) || 0;
  if (Number.isFinite(balance) && balance > 0) return balance;
  if (Number.isFinite(balance) && balance === 0 && amountPaid > 0) return 0;
  return Math.max(0, amount - amountPaid);
}

function getInvoiceLineItems(invoice) {
  if (Array.isArray(invoice?.lineItems)) return invoice.lineItems;
  if (typeof invoice?.lineItemsJson !== "string") return [];
  try {
    const parsed = JSON.parse(invoice.lineItemsJson);
    if (Array.isArray(parsed)) return parsed;
    return parsed && Array.isArray(parsed.items) ? parsed.items : [];
  } catch {
    return [];
  }
}

function getPlotInvoiceDetails(invoice) {
  if (invoice?.plotDetails) return invoice.plotDetails;
  const plotItem = getInvoiceLineItems(invoice).find(
    (item) => String(item?.type || "").toLowerCase() === "plot",
  );
  if (!plotItem) return null;
  return {
    plotId: plotItem.itemId || null,
    plotNumber: null,
    siteName: null,
    block: null,
    referenceCode: null,
    bookingNumber: null,
    description: plotItem.name || null,
  };
}

function getPlotInvoiceDisplayNumber(invoice, plotDetails) {
  if (!plotDetails) return invoice?.invoiceNum || "";
  const plotName = String(
    plotDetails.siteName || plotDetails.description || "PLT",
  );
  const plotCode = plotName.replace(/[^a-z0-9]/gi, "").slice(0, 3).toUpperCase() || "PLT";
  const plotNumber = String(plotDetails.plotNumber || "")
    .trim()
    .replace(/\s+/g, "-")
    .toUpperCase();
  return plotNumber
    ? `PLOT-${plotCode}-${plotNumber}`
    : invoice?.invoiceNum || `PLOT-${plotCode}`;
}

function formatInvoiceQuantity(item) {
  const quantity = Number(item?.quantity);
  if (!Number.isFinite(quantity) || quantity <= 0) return "No quantity recorded";
  const unit = String(item?.unit || "").trim();
  // Older snapshots could contain a numeric package size in `unit` (for
  // example "100"). It is not a measurement unit and must not turn qty 1
  // into the misleading display "1 100".
  const displayUnit = unit && !/^\d+(?:\.\d+)?$/.test(unit) ? unit : "";
  return displayUnit ? `${quantity} ${displayUnit}` : String(quantity);
}

function formatPaymentMode(mode, invoiceAmount) {
  const labels = {
    manual: "Manual",
    razorpay: "Razorpay",
    stripe: "Stripe",
    netbanking: "Net banking",
    wallet: "Wallet",
    emi: "EMI",
    online: "Online",
    paylater: "Pay later",
    combined: "Mixed payment",
    wallet_redemption: "Wallet redemption",
    cashback_redemption: "Cashback redemption",
    cashback: "Cashback",
  };
  const hasZeroAmount = invoiceAmount !== null
    && invoiceAmount !== undefined
    && Number.isFinite(Number(invoiceAmount))
    && Number(invoiceAmount) === 0;
  return WELLNESS_PAYMENT_MODES.find((option) => option.value === mode)?.label
    || labels[String(mode || "").toLowerCase()]
    || mode
    || (hasZeroAmount ? "No payment required" : "Payment not received");
}

const WELLNESS_PAYMENT_MODES = [
  { value: "cash", label: "Cash" },
  { value: "upi", label: "UPI" },
  { value: "card", label: "Card" },
  { value: "online", label: "Online" },
  { value: "pay_later", label: "Pay later" },
  { value: "wallet", label: "Wallet" },
  { value: "razorpay", label: "Razorpay" },
  { value: "stripe", label: "Stripe" },
  { value: "wallet_redemption", label: "Wallet redemption" },
  { value: "cashback_redemption", label: "Cashback redemption" },
  { value: "bank_transfer", label: "Bank transfer" },
  { value: "other", label: "Other" },
];

const INVOICE_ITEM_TYPE_LABELS = {
  service: { singular: "service", plural: "services" },
  product: { singular: "product", plural: "products" },
  package: { singular: "package", plural: "packages" },
  membership: { singular: "membership", plural: "memberships" },
  giftcard: { singular: "gift card", plural: "gift cards" },
  coupon: { singular: "coupon", plural: "coupons" },
};

const createEmptyLineItem = () => ({
  type: "service",
  itemId: "",
  quantity: 1,
  unitPrice: "",
});

function invoiceCouponServiceIds(coupon) {
  if (!coupon?.serviceIds) return [];
  try {
    const parsed = JSON.parse(coupon.serviceIds);
    return Array.isArray(parsed)
      ? parsed.map(Number).filter((id) => Number.isInteger(id) && id > 0)
      : [];
  } catch {
    return [];
  }
}

function invoiceItemsSubtotal(lineItems) {
  if (!Array.isArray(lineItems)) return 0;
  return lineItems.reduce((total, item) => {
    if (item.type === "coupon") return total;
    const amount = (Number(item.quantity) || 0) * (Number(item.unitPrice) || 0);
    return total + Math.round(amount * 100) / 100;
  }, 0);
}

function invoiceTaxAmount(lineItems, taxPercent) {
  const rate = Number(taxPercent) || 0;
  if (rate <= 0) return 0;
  return Math.round((invoiceItemsSubtotal(lineItems) * rate / 100 + Number.EPSILON) * 100) / 100;
}

function invoiceCouponDiscount(coupon, lineItems, taxPercent = 0) {
  if (!coupon || !Array.isArray(lineItems)) return 0;
  const serviceIds = invoiceCouponServiceIds(coupon);
  const eligibleSubtotal = lineItems.reduce((total, item) => {
    if (item.type === "coupon") return total;
    if (serviceIds.length && (item.type !== "service" || !serviceIds.includes(Number(item.itemId)))) {
      return total;
    }
    const amount = (Number(item.quantity) || 0) * (Number(item.unitPrice) || 0);
    return total + Math.round(amount * 100) / 100;
  }, 0);
  const eligibleTaxRate = Math.max(0, Number(taxPercent) || 0);
  const eligibleTax = Math.round((eligibleSubtotal * eligibleTaxRate / 100 + Number.EPSILON) * 100) / 100;
  const baseAmount = eligibleSubtotal + eligibleTax;
  const value = Number(coupon.discountValue) || 0;
  if (baseAmount <= 0 || value <= 0) return 0;
  const discount = String(coupon.discountType).toUpperCase() === "PERCENT"
    ? baseAmount * Math.min(100, value) / 100
    : Math.min(value, baseAmount);
  return Math.round(discount * 100) / 100;
}

function invoiceItemsTotal(lineItems, coupons, taxPercent = 0) {
  if (!Array.isArray(lineItems)) return 0;
  const subtotal = invoiceItemsSubtotal(lineItems);
  const tax = invoiceTaxAmount(lineItems, taxPercent);
  const discount = lineItems.reduce((total, item) => {
    if (item.type !== "coupon") return total;
    const coupon = coupons.find((row) => String(row.id) === String(item.itemId));
    return total + invoiceCouponDiscount(coupon, lineItems, taxPercent);
  }, 0);
  return Math.round((subtotal + tax - discount + Number.EPSILON) * 100) / 100;
}

function invoiceCatalogPrice(type, item) {
  if (!item) return null;
  if (type === "service") return item.discountedPrice ?? item.basePrice;
  if (type === "product") return item.discountedPrice ?? item.price;
  if (type === "package") {
    const price = Number(item.price) || 0;
    const taxPercent = Number(item.taxPercent) || 0;
    return Math.round(price * (1 + taxPercent / 100) * 100) / 100;
  }
  return item.price;
}

function invoiceLineTypeLabel(type) {
  const labels = {
    service: "service",
    product: "product",
    package: "package",
    membership: "membership",
    membershipplan: "membership",
    giftcard: "gift card",
    coupon: "discount",
    discount: "discount",
    tax: "tax",
  };
  const rawType = String(type || "").trim();
  const normalizedType = rawType.toLowerCase().replace(/[_-]+/g, "");
  return labels[normalizedType] || rawType || "item";
}

// A completed visit can have a final bill that differs from the service
// catalogue price (for example, after additional charges or taxes). Keep the
// catalogue price untouched and reconcile the service line to that persisted
// visit total when the invoice is composed from the visit.
function applyVisitFinalBill(lineItems, finalBill) {
  if (finalBill == null || finalBill === '' || !Array.isArray(lineItems)) {
    return lineItems;
  }
  const targetTotal = Number(finalBill);
  if (!Number.isFinite(targetTotal) || targetTotal < 0) {
    return lineItems;
  }

  const serviceIndex = lineItems.findIndex((item) => item.type === "service");
  if (serviceIndex < 0) return lineItems;

  const otherItemsTotal = lineItems.reduce(
    (total, item, index) => {
      if (index === serviceIndex) return total;
      return total + (Number(item.quantity) || 0) * (Number(item.unitPrice) || 0);
    },
    0,
  );
  const serviceItem = lineItems[serviceIndex];
  const quantity = Number(serviceItem.quantity) || 1;
  const serviceTotal = targetTotal - otherItemsTotal;
  if (serviceTotal < 0) return lineItems;

  const unitPrice = Math.round(((serviceTotal / quantity) + Number.EPSILON) * 100) / 100;
  return lineItems.map((item, index) => (
    index === serviceIndex ? { ...item, unitPrice: String(unitPrice) } : item
  ));
}

const createInvoiceForm = (subBrand = "", currency = "USD") => ({
  invoiceNum: "",
  contactId: "",
  dealId: "",
  amount: "",
  currency,
  issuedDate: "",
  dueDate: "",
  status: "UNPAID",
  subBrand,
  patientId: "",
  visitId: "",
  customerName: "",
  customerPhone: "",
  customerEmail: "",
  customerAddress: "",
  gstin: "",
  billingAddress: "",
  shippingAddress: "",
  paymentMode: "",
  taxPercent: "0",
  paymentAllocations: [{ mode: "cash", amount: "" }],
  lineItems: [createEmptyLineItem()],
  billingNumber: "",
  referenceNumber: "",
  billDate: "",
  gstRate: "",
  includeGstInPdf: false,
  pdfFile: null,
});

const INVOICE_TABLE_MIN_WIDTH = 930;
const WELLNESS_INVOICE_TABLE_MIN_WIDTH = 1540;
const WELLNESS_INVOICE_PRODUCTS_COLUMN_WIDTH = "250px";
const WELLNESS_INVOICE_QTY_COLUMN_WIDTH = "130px";
const GENERIC_INVOICE_COLUMNS = [
  { key: "count", width: 52, minWidth: 44 },
  { key: "invoice", width: 160, minWidth: 120 },
  { key: "amount", width: 110, minWidth: 90 },
  { key: "status", width: 105, minWidth: 90 },
  { key: "dueDate", width: 120, minWidth: 100 },
  { key: "issued", width: 170, minWidth: 130 },
  { key: "contact", width: 180, minWidth: 130 },
  { key: "actions", width: 220, minWidth: 180 },
];

/**
 * Date-range presets for the invoice ledger filter.
 *
 * `days: null` means "no lower bound" (All time). Everything else is resolved
 * against the LOCAL day so the boundaries line up with what the user sees in
 * the DUE DATE / ISSUED columns; the backend parses bare YYYY-MM-DD in the
 * server's local timezone for the same reason.
 */
const DATE_RANGE_PRESETS = [
  { value: "ALL", label: "All time" },
  { value: "7", label: "Last 7 days", days: 7 },
  { value: "30", label: "Last 30 days", days: 30 },
  { value: "90", label: "Last 90 days", days: 90 },
  { value: "MTD", label: "This month" },
  { value: "YTD", label: "This year" },
  { value: "CUSTOM", label: "Custom range…" },
];

/** Local-midnight YYYY-MM-DD. `toISOString()` would shift the day in any
 *  timezone behind UTC and silently offset every preset by one. */
function toLocalDateInput(date) {
  const pad = (n) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

function todayDateInput() {
  return toLocalDateInput(new Date());
}

function invoiceDateKey(value) {
  if (!value) return "";
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? "" : toLocalDateInput(parsed);
}

function invoiceDateMatchesRange(value, preset, customFrom, customTo) {
  if (preset === "ALL") return true;
  const date = invoiceDateKey(value);
  if (!date) return false;
  const resolved = resolveDateRange(preset, customFrom, customTo);
  const from = resolved.from;
  const to = resolved.to || (preset === "CUSTOM" ? "" : todayDateInput());
  return (!from || date >= from) && (!to || date <= to);
}

function openNativeDatePicker(event) {
  try {
    event.currentTarget.showPicker?.();
  } catch {
    // Some browsers open the native picker automatically and reject an
    // explicit showPicker() call. The normal input click still works there.
  }
}

/**
 * Turn the preset + custom inputs into the {from, to} the API expects.
 * Returns an empty object for "All time" so no date params are sent at all.
 */
function resolveDateRange(preset, customFrom, customTo) {
  if (preset === "ALL") return {};
  if (preset === "CUSTOM") {
    const range = {};
    if (customFrom) range.from = customFrom;
    if (customTo) range.to = customTo;
    return range;
  }

  const today = new Date();
  if (preset === "MTD") {
    return { from: toLocalDateInput(new Date(today.getFullYear(), today.getMonth(), 1)) };
  }
  if (preset === "YTD") {
    return { from: toLocalDateInput(new Date(today.getFullYear(), 0, 1)) };
  }

  const days = Number(preset);
  if (!Number.isFinite(days) || days <= 0) return {};
  const from = new Date(today);
  // Inclusive of today: "last 7 days" is today plus the 6 before it, which is
  // what a 7-day window means to the person reading the ledger.
  from.setDate(from.getDate() - (days - 1));
  return { from: toLocalDateInput(from) };
}

export default function Invoices() {
  const notify = useNotify();
  // Travel vertical only — invoices get tagged + filtered by sub-brand. For
  // generic/wellness tenants isTravel is false and none of this UI renders, so
  // their Invoices page is unchanged.
  // AuthContext exposes `tenant` at the top level (same source the Sidebar uses
  // to switch to the travel nav); fall back to user.tenant for safety.
  const { user, tenant } = useContext(AuthContext) || {};
  const vertical = tenant?.vertical || user?.tenant?.vertical || "generic";
  const isGeneric = vertical === "generic";
  const isTravel = vertical === "travel";
  const isWellness = vertical === "wellness";
  const invoicePartyLabel = isGeneric ? "Lead" : "Contact";
  const { columnWidths: genericInvoiceColumnWidths, resizeColumn: resizeGenericInvoiceColumn, tableMinWidth: genericInvoiceTableMinWidth } = useResizableColumnWidths(
    GENERIC_INVOICE_COLUMNS,
    isGeneric ? "generic-invoice-column-widths" : null,
  );
  const invoiceResizeRef = useRef(null);
  const handleInvoiceTableMouseDown = useCallback((event) => {
    if (!isGeneric || event.button !== 0) return;
    const header = event.target.closest("th");
    if (!header || !event.currentTarget.contains(header)) return;
    const rect = header.getBoundingClientRect();
    if (event.clientX < rect.right - 10) return;
    const index = header.cellIndex;
    const startWidth = genericInvoiceColumnWidths[index];
    if (!Number.isFinite(startWidth)) return;
    event.preventDefault();
    const onMove = (moveEvent) => resizeGenericInvoiceColumn(index, Math.max(GENERIC_INVOICE_COLUMNS[index].minWidth, startWidth + moveEvent.clientX - event.clientX));
    const onUp = () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
      invoiceResizeRef.current = null;
    };
    invoiceResizeRef.current = { onMove, onUp };
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
  }, [genericInvoiceColumnWidths, isGeneric, resizeGenericInvoiceColumn]);
  useEffect(() => () => invoiceResizeRef.current?.onUp(), []);
  const invoiceDisplayCurrency = isGeneric ? tenant?.defaultCurrency || user?.tenant?.defaultCurrency : undefined;
  const { activeSubBrand, setActiveSubBrand } = useActiveSubBrand() || {};
  const [invoices, setInvoices] = useState([]);
  const [contacts, setContacts] = useState([]);
  const [deals, setDeals] = useState([]);
  const [availableCurrencies, setAvailableCurrencies] = useState([]);
  const [patients, setPatients] = useState([]);
  const [visits, setVisits] = useState([]);
  const [services, setServices] = useState([]);
  const [products, setProducts] = useState([]);
  const [servicePackages, setServicePackages] = useState([]);
  const [membershipPlans, setMembershipPlans] = useState([]);
  const [giftCards, setGiftCards] = useState([]);
  const [coupons, setCoupons] = useState([]);
  const [patientInvoiceAssets, setPatientInvoiceAssets] = useState({ memberships: [], packages: [], giftCards: [] });
  const [isLoadingInvoiceCatalogs, setIsLoadingInvoiceCatalogs] = useState(false);
  const [patientSearch, setPatientSearch] = useState("");
  const [productSearch, setProductSearch] = useState("");
  const [isLoadingPatients, setIsLoadingPatients] = useState(false);
  const [isLoadingProducts, setIsLoadingProducts] = useState(false);
  const [isLoadingVisits, setIsLoadingVisits] = useState(false);
  const [isLoadingVisitItems, setIsLoadingVisitItems] = useState(false);
  const [isLoadingInvoices, setIsLoadingInvoices] = useState(true);
  const [isRefreshingInvoices, setIsRefreshingInvoices] = useState(false);
  const [invoiceRefreshError, setInvoiceRefreshError] = useState(false);
  const visitRequestRef = useRef(0);
  const invoiceLoadRequestRef = useRef(0);
  const invoicesLoadedRef = useRef(false);
  const patientLookupRequestRef = useRef(0);
  const productLookupRequestRef = useRef(0);
  const invoiceCatalogRequestRef = useRef(0);
  const patientInvoiceAssetsRequestRef = useRef(0);
  const selectedPatientIdRef = useRef("");
  const selectedProductIdsRef = useRef(new Set());
  const [linkModal, setLinkModal] = useState(null); // { inv, url } | null
  const [linkCopied, setLinkCopied] = useState(false);
  const [openActionMenuId, setOpenActionMenuId] = useState(null);
  const actionMenuButtonRef = useRef(null);
  const actionMenuRef = useRef(null);
  const [actionMenuPosition, setActionMenuPosition] = useState(null);
  const [pdfPreview, setPdfPreview] = useState(null); // { url, invoiceNum } | null
  const [isCreateFormOpen, setIsCreateFormOpen] = useState(false);
  const [billingConfig, setBillingConfig] = useState(EMPTY_GENERIC_BILLING_CONFIG);
  const [newInvoice, setNewInvoice] = useState(() => createInvoiceForm("", tenant?.defaultCurrency || "USD"));

  useEffect(() => {
    if (!isGeneric || !isCreateFormOpen) return undefined;
    let active = true;
    fetchApi("/api/tenant-settings/generic.billing.fieldConfig", { silent: true })
      .then((setting) => { if (active) setBillingConfig(setting?.value !== undefined ? parseGenericBillingConfig(setting.value) : EMPTY_GENERIC_BILLING_CONFIG); })
      .catch(() => { if (active) setBillingConfig(EMPTY_GENERIC_BILLING_CONFIG); });
    return () => { active = false; };
  }, [isGeneric, isCreateFormOpen]);
  // #124: replace the old prompt() flow with a proper modal so the user can
  // pick frequency, see what they're about to activate, and stop recurring
  // explicitly instead of guessing the toggle.
  const [recurInvoice, setRecurInvoice] = useState(null);
  const [recurFreq, setRecurFreq] = useState("monthly");
  const [statusFilter, setStatusFilter] = useState("ALL");
  const [invoiceSearch, setInvoiceSearch] = useState("");
  const [summaryFilter, setSummaryFilter] = useState("ALL");
  const [columnFilters, setColumnFilters] = useState(EMPTY_INVOICE_COLUMN_FILTERS);
  const [activeColumnFilter, setActiveColumnFilter] = useState(null);
  const currencyRateByCode = useMemo(
    () => new Map(availableCurrencies.map((currency) => [
      String(currency.code || "").toUpperCase(),
      Number(currency.exchangeRate),
    ])),
    [availableCurrencies],
  );
  const convertLedgerAmount = useCallback((value, sourceCurrency) => {
    const source = String(sourceCurrency || tenant?.defaultCurrency || "USD").toUpperCase();
    const selected = columnFilters.currency;
    if (!isGeneric || selected === "ALL" || selected === source) {
      return { amount: Number(value || 0), currency: source };
    }
    const sourceRate = currencyRateByCode.get(source);
    const targetRate = currencyRateByCode.get(selected);
    if (!Number.isFinite(sourceRate) || sourceRate <= 0 || !Number.isFinite(targetRate) || targetRate <= 0) {
      return { amount: Number(value || 0), currency: source };
    }
    return {
      amount: (Number(value || 0) / sourceRate) * targetRate,
      currency: selected,
    };
  }, [columnFilters.currency, currencyRateByCode, isGeneric, tenant?.defaultCurrency]);
  const [invoicePage, setInvoicePage] = useState(1);
  const [invoicePageSize, setInvoicePageSize] = useState(INVOICE_PAGE_SIZE_OPTIONS[0]);
  const [invoicePageSizeSelection, setInvoicePageSizeSelection] = useState("10");
  const [customInvoicePageSize, setCustomInvoicePageSize] = useState("");
  // Reports link to one or more invoice ids with this query parameter. Keep
  // the filter client-side because the billing ledger already returns the
  // tenant-scoped rows needed for the table and existing callers remain
  // unchanged.
  const [searchParams] = useSearchParams();
  const reportInvoiceIds = useMemo(() => {
    const raw = searchParams.get("invoiceIds") || searchParams.get("invoiceId") || "";
    return new Set(
      raw
        .split(",")
        .map((value) => Number(value.trim()))
        .filter((value) => Number.isInteger(value) && value > 0),
    );
  }, [searchParams]);
  const hasReportInvoiceFilter = reportInvoiceIds.size > 0;

  // Date-range filter. Unlike `statusFilter` (which slices the already-loaded
  // array), this is applied SERVER-SIDE via ?from/?to on GET /api/billing —
  // the API uses the issued date by default. The ledger is unbounded (979
  // invoices on the demo tenant already) so narrowing it in the browser would
  // keep downloading the whole table just to hide most of it.
  const [dateRange, setDateRange] = useState("ALL");
  const [customFrom, setCustomFrom] = useState("");
  const [customTo, setCustomTo] = useState("");

  useEffect(() => {
    if (!isCreateFormOpen && !pdfPreview) return undefined;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = previousOverflow;
    };
  }, [isCreateFormOpen, pdfPreview]);

  useEffect(() => {
    if (!activeColumnFilter) return undefined;
    const closeColumnFilter = (event) => {
      if (event.key === "Escape") {
        setActiveColumnFilter(null);
        return;
      }
      if (event.type === "pointerdown" && !event.target.closest?.("[data-invoice-column-filter]")) {
        setActiveColumnFilter(null);
      }
    };
    document.addEventListener("pointerdown", closeColumnFilter);
    document.addEventListener("keydown", closeColumnFilter);
    return () => {
      document.removeEventListener("pointerdown", closeColumnFilter);
      document.removeEventListener("keydown", closeColumnFilter);
    };
  }, [activeColumnFilter]);

  useEffect(() => {
    if (openActionMenuId == null) return undefined;
    const closeOnOutsideClick = (event) => {
      const target = event.target;
      if (
        target instanceof Element &&
        (actionMenuButtonRef.current?.contains(target) ||
          actionMenuRef.current?.contains(target))
      ) {
        return;
      }
      setOpenActionMenuId(null);
    };
    const closeOnEscape = (event) => {
      if (event.key === "Escape") setOpenActionMenuId(null);
    };
    document.addEventListener("pointerdown", closeOnOutsideClick);
    document.addEventListener("keydown", closeOnEscape);
    return () => {
      document.removeEventListener("pointerdown", closeOnOutsideClick);
      document.removeEventListener("keydown", closeOnEscape);
    };
  }, [openActionMenuId]);

  useLayoutEffect(() => {
    if (openActionMenuId == null) return undefined;
    const updatePosition = () => {
      const button = actionMenuButtonRef.current;
      const menu = actionMenuRef.current;
      if (!button || !menu) return;
      const rect = button.getBoundingClientRect();
      const menuWidth = menu.offsetWidth;
      const menuHeight = menu.offsetHeight;
      const gap = 7;
      const viewportPadding = 8;
      const below = rect.bottom + gap;
      const above = rect.top - gap - menuHeight;
      setActionMenuPosition({
        top: below + menuHeight > window.innerHeight - viewportPadding && above >= viewportPadding
          ? above
          : Math.max(viewportPadding, Math.min(below, window.innerHeight - menuHeight - viewportPadding)),
        left: Math.max(viewportPadding, Math.min(rect.right - menuWidth, window.innerWidth - menuWidth - viewportPadding)),
      });
    };
    updatePosition();
    window.addEventListener("resize", updatePosition);
    // Capture scrolls from the table as well as from the page.
    window.addEventListener("scroll", updatePosition, true);
    return () => {
      window.removeEventListener("resize", updatePosition);
      window.removeEventListener("scroll", updatePosition, true);
    };
  }, [openActionMenuId]);

  useEffect(
    () => () => {
      if (pdfPreview?.url) URL.revokeObjectURL(pdfPreview.url);
    },
    [pdfPreview],
  );



  // Re-fetch when the travel sub-brand filter changes (no-op for other
  // verticals — activeSubBrand stays undefined there).
  const loadData = useCallback(async () => {
    const requestId = ++invoiceLoadRequestRef.current;
    const isInitialLoad = !invoicesLoadedRef.current;
    if (isInitialLoad) setIsLoadingInvoices(true);
    else setIsRefreshingInvoices(true);
    setInvoiceRefreshError(false);
    try {
      // One query string for both filters. URLSearchParams rather than manual
      // concatenation so adding the date params cannot produce a stray `&`
      // when the travel sub-brand filter is absent.
      const params = new URLSearchParams();
      if (isTravel && activeSubBrand) params.set("subBrand", activeSubBrand);
      const range = resolveDateRange(dateRange, customFrom, customTo);
      if (range.from) params.set("from", range.from);
      if (range.to) params.set("to", range.to);
      const qs = params.toString() ? `?${params.toString()}` : "";
      const [invoiceResult, contactResult, dealResult] = await Promise.allSettled([
        fetchApi(`/api/billing${qs}`, { silent: !isInitialLoad, retryTransient: true }),
        fetchApi(isGeneric ? "/api/contacts?status=Lead" : "/api/contacts", { silent: true }),
        fetchApi("/api/deals", { silent: true }),
      ]);
      if (requestId !== invoiceLoadRequestRef.current) return;
      if (invoiceResult.status === "rejected") throw invoiceResult.reason;
      const nextInvoices =
        invoiceResult.status === "fulfilled" && Array.isArray(invoiceResult.value)
          ? invoiceResult.value
          : [];
      const nextContacts =
        contactResult.status === "fulfilled" && Array.isArray(contactResult.value)
          ? contactResult.value
          : [];
      const nextDeals =
        dealResult.status === "fulfilled" && Array.isArray(dealResult.value)
          ? dealResult.value
          : [];

      let nextServices = [];
      if (isWellness) {
        const [serviceResult] = await Promise.allSettled([
          fetchApi("/api/wellness/services", { silent: true }),
        ]);
        nextServices =
          serviceResult.status === "fulfilled" && Array.isArray(serviceResult.value)
            ? serviceResult.value
            : [];
      }
      if (requestId !== invoiceLoadRequestRef.current) return;

      // Commit the ledger and its lookup data together. Existing rows remain
      // mounted while requests are in flight, then the completed response is
      // applied as one stable update.
      setInvoices(nextInvoices);
      setContacts(nextContacts);
      setDeals(nextDeals);
      if (isWellness) setServices(nextServices);
      else {
        // Do not retain vertical-specific catalog data if the same SPA session
        // changes tenant context or a stale component render completes later.
        setPatients([]);
        setVisits([]);
        setServices([]);
        setProducts([]);
      }
    } catch (_err) {
      if (requestId === invoiceLoadRequestRef.current) {
        // Keep the last successful ledger visible during a background refresh.
        if (isInitialLoad) {
          setInvoices([]);
          setContacts([]);
          setDeals([]);
        } else setInvoiceRefreshError(true);
      }
    } finally {
      if (requestId === invoiceLoadRequestRef.current) {
        invoicesLoadedRef.current = true;
        setIsLoadingInvoices(false);
        setIsRefreshingInvoices(false);
      }
    }
  }, [activeSubBrand, isGeneric, isTravel, isWellness, dateRange, customFrom, customTo]);

  useEffect(() => {
    loadData();
  }, [loadData]);

  useEffect(() => {
    if (!isGeneric) return undefined;
    const refreshAfterPayment = () => {
      if (document.visibilityState === "visible") loadData();
    };
    window.addEventListener("focus", refreshAfterPayment);
    document.addEventListener("visibilitychange", refreshAfterPayment);
    return () => {
      window.removeEventListener("focus", refreshAfterPayment);
      document.removeEventListener("visibilitychange", refreshAfterPayment);
    };
  }, [isGeneric, loadData]);

  useEffect(() => {
    let active = true;
    fetchApi("/api/currencies?fields=summary", { silent: true })
      .then((rows) => { if (active) setAvailableCurrencies(Array.isArray(rows) ? rows : []); })
      .catch(() => { if (active) setAvailableCurrencies([]); });
    return () => { active = false; };
  }, []);

  // Patient and product selectors use bounded backend searches. This keeps
  // the invoice screen responsive for large clinics and avoids downloading
  // every patient record (including PHI) just to populate a combobox.
  useEffect(() => {
    if (!isWellness) return undefined;
    const requestId = ++patientLookupRequestRef.current;
    setIsLoadingPatients(true);
    const timer = window.setTimeout(async () => {
      try {
        const params = new URLSearchParams({ limit: "50", offset: "0", fields: "full" });
        if (patientSearch.trim()) params.set("q", patientSearch.trim());
        const response = await fetchApi(`/api/wellness/patients?${params.toString()}`, { silent: true });
        if (requestId !== patientLookupRequestRef.current) return;
        const incoming = Array.isArray(response)
          ? response
          : Array.isArray(response?.patients)
            ? response.patients
            : [];
        setPatients((current) => {
          const selected = current.filter(
            (patient) => String(patient.id) === String(selectedPatientIdRef.current),
          );
          return [...new Map([...selected, ...incoming].map((patient) => [patient.id, patient])).values()];
        });
      } catch (_err) {
        if (requestId === patientLookupRequestRef.current) setPatients([]);
      } finally {
        if (requestId === patientLookupRequestRef.current) setIsLoadingPatients(false);
      }
    }, patientSearch.trim() ? 250 : 0);
    return () => window.clearTimeout(timer);
  }, [isWellness, patientSearch]);

  useEffect(() => {
    if (!isWellness) return undefined;
    const requestId = ++productLookupRequestRef.current;
    setIsLoadingProducts(true);
    const timer = window.setTimeout(async () => {
      try {
        const params = new URLSearchParams({ paginate: "true", page: "1", limit: "100" });
        if (productSearch.trim()) params.set("q", productSearch.trim());
        const response = await fetchApi(`/api/wellness/products?${params.toString()}`);
        if (requestId !== productLookupRequestRef.current) return;
        const incoming = Array.isArray(response)
          ? response
          : Array.isArray(response?.items)
            ? response.items
            : [];
        setProducts((current) => {
          const selected = current.filter((product) => selectedProductIdsRef.current.has(String(product.id)));
          return [...new Map([...selected, ...incoming].map((product) => [product.id, product])).values()];
        });
      } catch (_err) {
        if (requestId === productLookupRequestRef.current) setProducts([]);
      } finally {
        if (requestId === productLookupRequestRef.current) setIsLoadingProducts(false);
      }
    }, productSearch.trim() ? 250 : 0);
    return () => window.clearTimeout(timer);
  }, [isWellness, productSearch]);

  selectedPatientIdRef.current = newInvoice.patientId;
  selectedProductIdsRef.current = new Set(
    newInvoice.lineItems
      .filter((item) => item.type === "product" && item.itemId)
      .map((item) => String(item.itemId)),
  );

  // Default the create-form brand to the currently-active sub-brand (travel).
  useEffect(() => {
    if (isTravel && activeSubBrand) {
      setNewInvoice((p) =>
        p.subBrand ? p : { ...p, subBrand: activeSubBrand },
      );
    }
  }, [isTravel, activeSubBrand]);

  const stats = useMemo(() => {
    const now = new Date();
    const startOfMonth = new Date(now.getFullYear(), now.getMonth(), 1);

    const outstanding = invoices.filter((inv) => inv.status !== "PAID" && inv.status !== "VOIDED");

    // #119: filter on paidAt (set by /pay route). Fall back to issuedDate for legacy
    // rows from before paidAt existed — at worst they count toward the issuance month
    // rather than the (unknown) payment month.
    const paidThisMonth = invoices.filter(
        (inv) =>
          inv.status === "PAID" &&
          new Date(inv.paidAt || inv.issuedDate) >= startOfMonth,
      );

    const overdueCount = invoices.filter(
      (inv) => inv.status === "OVERDUE",
    ).length;

    const fallbackCurrency = tenant?.defaultCurrency || user?.tenant?.defaultCurrency || "USD";
    const hasSelectedCurrency = isGeneric && columnFilters.currency !== "ALL";
    const selectedCurrency = hasSelectedCurrency
      ? columnFilters.currency
      : fallbackCurrency;
    return {
      totalOutstanding: isGeneric
        ? hasSelectedCurrency
          ? totalInCurrency(outstanding, selectedCurrency, currencyRateByCode, getOutstandingAmount)
          : totalInCurrency(outstanding, fallbackCurrency, currencyRateByCode, getOutstandingAmount)
        : totalsByCurrency(outstanding, fallbackCurrency, getOutstandingAmount),
      totalPaidThisMonth: isGeneric
        ? hasSelectedCurrency
          ? totalInCurrency(
            paidThisMonth.flatMap((invoice) => invoice.receivedPayments?.length ? invoice.receivedPayments : [invoice]),
            selectedCurrency,
            currencyRateByCode,
          )
          : totalInCurrency(
            paidThisMonth.flatMap((invoice) => invoice.receivedPayments?.length ? invoice.receivedPayments : [invoice]),
            fallbackCurrency,
            currencyRateByCode,
          )
        : totalsByCurrency(
          paidThisMonth.flatMap((invoice) => invoice.receivedPayments?.length ? invoice.receivedPayments : [invoice]),
          fallbackCurrency,
        ),
      overdueCount,
    };
  }, [columnFilters.currency, invoices, isGeneric, tenant?.defaultCurrency, user?.tenant?.defaultCurrency, currencyRateByCode]);

  const filteredInvoices = useMemo(() => {
    let rows = invoices;
    const searchQuery = invoiceSearch.trim().toLowerCase();
    if (hasReportInvoiceFilter) {
      rows = rows.filter((inv) => reportInvoiceIds.has(Number(inv.id)));
    }
    if (searchQuery) {
      rows = rows.filter((inv) => {
        const lineItemText = getInvoiceLineItems(inv)
          .flatMap((item) => [item.name, item.type, item.code])
          .filter(Boolean)
          .join(" ");
        const searchableText = [
          inv.invoiceNum,
          inv.id,
          inv.customerName,
          inv.customerPhone,
          inv.customerEmail,
          inv.contact?.name,
          inv.contact?.email,
          inv.contact?.phone,
          inv.deal?.title,
          inv.paymentMode,
          inv.status,
          lineItemText,
        ].filter(Boolean).join(" ").toLowerCase();
        return searchableText.includes(searchQuery);
      });
    }
    if (statusFilter !== "ALL") {
      rows = rows.filter((inv) => inv.status === statusFilter);
    }
    if (isGeneric) {
      if (summaryFilter === "OUTSTANDING") {
        rows = rows.filter((inv) => inv.status !== "PAID" && inv.status !== "VOIDED");
      } else if (summaryFilter === "PAID_MONTH") {
        const startOfMonth = new Date();
        startOfMonth.setDate(1);
        startOfMonth.setHours(0, 0, 0, 0);
        rows = rows.filter((inv) => (
          inv.status === "PAID" && new Date(inv.paidAt || inv.issuedDate) >= startOfMonth
        ));
      } else if (summaryFilter === "OVERDUE") {
        rows = rows.filter((inv) => inv.status === "OVERDUE");
      }
      const contactQuery = columnFilters.contact.trim().toLowerCase();
      rows = rows.filter((inv) => {
        const amountPaid = Number(inv.amountPaid || 0);
        const balanceDue = Number(inv.balance ?? inv.amount ?? 0);
        const effectiveStatus = inv.status === "UNPAID" && amountPaid > 0 && balanceDue > 0
          ? "PARTIAL"
          : inv.status;
        const contactName = inv.customerName || inv.contact?.name || "";
        return (
          (columnFilters.status === "ALL" || effectiveStatus === columnFilters.status) &&
          invoiceDateMatchesRange(inv.dueDate, columnFilters.dueDatePreset, columnFilters.dueDateFrom, columnFilters.dueDateTo) &&
          invoiceDateMatchesRange(inv.issuedDate, columnFilters.issuedDatePreset, columnFilters.issuedDateFrom, columnFilters.issuedDateTo) &&
          (!contactQuery || contactName.toLowerCase().includes(contactQuery))
        );
      });
      rows = [...rows].sort((a, b) => {
        const aTime = Date.parse(a.issuedDate || a.createdAt || "");
        const bTime = Date.parse(b.issuedDate || b.createdAt || "");
        if (Number.isNaN(aTime) && Number.isNaN(bTime)) return 0;
        if (Number.isNaN(aTime)) return 1;
        if (Number.isNaN(bTime)) return -1;
        return bTime - aTime;
      });
    }
    return rows;
  }, [invoices, invoiceSearch, statusFilter, summaryFilter, hasReportInvoiceFilter, reportInvoiceIds, isGeneric, columnFilters]);

  const hasColumnFilters = isGeneric && Object.entries(columnFilters).some(
    ([key, value]) => ["status", "currency", "dueDatePreset", "issuedDatePreset"].includes(key)
      ? value !== "ALL"
      : Boolean(value),
  );
  const hasAnyInvoiceFilter = hasColumnFilters || summaryFilter !== "ALL" || statusFilter !== "ALL" || dateRange !== "ALL" || Boolean(invoiceSearch.trim());

  const invoiceTotalPages = Math.max(
    1,
    Math.ceil(filteredInvoices.length / invoicePageSize),
  );
  const currentInvoicePage = Math.min(invoicePage, invoiceTotalPages);

  // A filter change should always show the first page. Clamping also handles
  // rows being removed while the user is on the last page.
  useEffect(() => {
    setInvoicePage(1);
  }, [invoiceSearch, statusFilter, summaryFilter, dateRange, customFrom, customTo, reportInvoiceIds, columnFilters]);

  useEffect(() => {
    setInvoicePage((page) => Math.min(Math.max(page, 1), invoiceTotalPages));
  }, [invoiceTotalPages]);

  const visibleInvoices = useMemo(() => {
    const start = (currentInvoicePage - 1) * invoicePageSize;
    return filteredInvoices.slice(start, start + invoicePageSize);
  }, [currentInvoicePage, filteredInvoices, invoicePageSize]);


  const nextInvoiceNum = useMemo(() => {
    if (invoices.length === 0) return "INV-001";
    const nums = invoices
      .map((inv) => {
        const match = (inv.invoiceNum || "").match(/INV-(\d+|[A-F0-9]+)/i);
        return match ? parseInt(match[1], 16) : 0;
      })
      .filter((n) => !isNaN(n));
    const max = nums.length > 0 ? Math.max(...nums) : 0;
    return `INV-${String(max + 1).padStart(3, "0")}`;
  }, [invoices]);

  const handleFieldChange = (field, value) => {
    setNewInvoice((prev) => ({ ...prev, [field]: value }));
  };

  const handlePaymentAllocationChange = (index, field, value) => {
    setNewInvoice((prev) => {
      const paymentAllocations = [...(prev.paymentAllocations || [])];
      const allocation = { ...paymentAllocations[index], [field]: value };
      if (field === "amount" && value !== "") {
        const invoiceTotal = invoiceItemsTotal(prev.lineItems || [], coupons, prev.taxPercent);
        const otherPayments = paymentAllocations.reduce(
          (total, item, itemIndex) =>
            itemIndex === index ? total : total + Math.max(0, Number(item.amount) || 0),
          0,
        );
        const remaining = Math.max(0, invoiceTotal - otherPayments);
        const requestedAmount = Number(value);
        if (Number.isFinite(requestedAmount) && requestedAmount > remaining) {
          allocation.amount = remaining.toFixed(2);
        }
      }
      paymentAllocations[index] = allocation;
      return { ...prev, paymentAllocations };
    });
  };

  const addPaymentAllocation = () => {
    setNewInvoice((prev) => {
      const paymentAllocations = prev.paymentAllocations || [];
      const usedModes = new Set(paymentAllocations.map((allocation) => allocation.mode));
      const nextMode = WELLNESS_PAYMENT_MODES.find((mode) => !usedModes.has(mode.value))?.value;
      if (!nextMode) return prev;
      return {
        ...prev,
        paymentAllocations: [...paymentAllocations, { mode: nextMode, amount: "" }],
      };
    });
  };

  const removePaymentAllocation = (index) => {
    setNewInvoice((prev) => {
      const paymentAllocations = (prev.paymentAllocations || []).filter((_, itemIndex) => itemIndex !== index);
      return {
        ...prev,
        paymentAllocations: paymentAllocations.length
          ? paymentAllocations
          : [{ mode: "cash", amount: "" }],
      };
    });
  };

  const loadInvoiceCatalogs = useCallback(async () => {
    const requestId = ++invoiceCatalogRequestRef.current;
    setIsLoadingInvoiceCatalogs(true);
    const endpoints = [
      ["packages", "/api/wellness/packages?isActive=true&sellableOnly=true"],
      ["membership plans", "/api/wellness/membership-plans"],
      ["gift cards", "/api/wellness/giftcards/storefront"],
      ["coupons", "/api/wellness/coupons?isActive=true&limit=200"],
    ];
    const results = await Promise.allSettled(
      endpoints.map(([, url]) => fetchApi(url, { silent: true })),
    );
    if (requestId !== invoiceCatalogRequestRef.current) return;

    const unpack = (result, key) => {
      if (result.status !== "fulfilled") return [];
      const value = result.value;
      if (Array.isArray(value)) return value;
      return Array.isArray(value?.[key]) ? value[key] : [];
    };
    setServicePackages(unpack(results[0], "packages"));
    setMembershipPlans(unpack(results[1], "plans"));
    setGiftCards(unpack(results[2], "giftCards"));
    setCoupons(unpack(results[3], "coupons"));
    const failed = results.flatMap((result, index) =>
      result.status === "rejected" && result.reason?.status !== 403
        ? [endpoints[index][0]]
        : [],
    );
    if (failed.length) notify.error(`Could not load invoice options: ${failed.join(", ")}`);
    setIsLoadingInvoiceCatalogs(false);
  }, [notify]);

  const loadPatientInvoiceAssets = useCallback(async (patientId) => {
    const requestId = ++patientInvoiceAssetsRequestRef.current;
    const endpoints = [
      ["patient memberships", `/api/wellness/patients/${encodeURIComponent(patientId)}/memberships`],
      ["patient packages", `/api/wellness/treatment-plans?patientId=${encodeURIComponent(patientId)}`],
      ["patient gift cards", `/api/wellness/giftcards?issuedTo=${encodeURIComponent(patientId)}&limit=500`],
    ];
    const results = await Promise.allSettled(
      endpoints.map(([, url]) => fetchApi(url, { silent: true })),
    );
    if (requestId !== patientInvoiceAssetsRequestRef.current) return;

    const unpack = (result, key) => {
      if (result.status !== "fulfilled") return [];
      const value = result.value;
      if (Array.isArray(value)) return value;
      return Array.isArray(value?.[key]) ? value[key] : [];
    };
    setPatientInvoiceAssets({
      memberships: unpack(results[0], "memberships"),
      packages: unpack(results[1], "treatmentPlans"),
      giftCards: unpack(results[2], "giftCards"),
    });
    const failed = results.flatMap((result, index) =>
      result.status === "rejected" && result.reason?.status !== 403
        ? [endpoints[index][0]]
        : [],
    );
    if (failed.length) notify.error(`Could not load invoice options: ${failed.join(", ")}`);
  }, [notify]);

  useEffect(() => {
    if (!isWellness) {
      invoiceCatalogRequestRef.current += 1;
      setServicePackages([]);
      setMembershipPlans([]);
      setGiftCards([]);
      setCoupons([]);
      setIsLoadingInvoiceCatalogs(false);
      return undefined;
    }
    loadInvoiceCatalogs();
    return () => {
      invoiceCatalogRequestRef.current += 1;
    };
  }, [isWellness, loadInvoiceCatalogs]);

  const catalogForType = (type) => {
    switch (type) {
      case "product": return products;
      case "package": return servicePackages;
      case "membership": return membershipPlans;
      case "giftcard": return giftCards;
      case "coupon": return coupons;
      default: return services;
    }
  };

  const patientAssignedInvoiceAssetLabels = [
    ...(patientInvoiceAssets.memberships || []).map((membership) =>
      `${membership.plan?.name || "Membership"} (${membership.status || "assigned"})`,
    ),
    ...(patientInvoiceAssets.packages || [])
      .filter((plan) => plan.servicePackageId)
      .map((plan) => `${plan.name || "Package"} (${plan.status || "assigned"})`),
    ...(patientInvoiceAssets.giftCards || []).map((giftCard) =>
      `${giftCard.name || "Gift card"} (${giftCard.status || "issued"})`,
    ),
  ];

  const invoiceCatalogOptionLabel = (type, option) => {
    if (type === "coupon") {
      return `${option.code} (${option.discountType === "PERCENT" ? `${option.discountValue}% off` : `${formatCurrency(option.discountValue, newInvoice.currency)} off`})`;
    }
    const alreadyAssigned = type === "membership"
      ? patientInvoiceAssets.memberships.some((membership) =>
          Number(membership.planId) === Number(option.id) && membership.status === "active",
        )
      : type === "package"
        ? patientInvoiceAssets.packages.some((plan) =>
            Number(plan.servicePackageId) === Number(option.id) && ["active", "paused"].includes(plan.status),
          )
        : false;
    const priceDetails = type === "giftcard"
      ? ` · Gift value ${formatCurrency(option.amount, option.currency || newInvoice.currency)} · Price ${formatCurrency(option.price, option.currency || newInvoice.currency)}`
      : type === "package" && Number(option.taxPercent) > 0
        ? ` · ${Number(option.taxPercent)}% tax included in price`
        : "";
    return `${option.name || option.code || `${type} #${option.id}`}${priceDetails}${alreadyAssigned ? " · Already assigned" : ""}`;
  };

  const wellnessInvoiceSubtotal = useMemo(
    () => invoiceItemsSubtotal(newInvoice.lineItems || []),
    [newInvoice.lineItems],
  );
  const wellnessTaxAmount = useMemo(
    () => invoiceTaxAmount(newInvoice.lineItems || [], newInvoice.taxPercent),
    [newInvoice.lineItems, newInvoice.taxPercent],
  );
  const wellnessInvoiceTotal = useMemo(
    () => invoiceItemsTotal(newInvoice.lineItems || [], coupons, newInvoice.taxPercent),
    [newInvoice.lineItems, coupons, newInvoice.taxPercent],
  );
  const wellnessDiscountTotal = Math.round(
    (wellnessInvoiceSubtotal + wellnessTaxAmount - wellnessInvoiceTotal + Number.EPSILON) * 100,
  ) / 100;
  const wellnessPaymentTotal = useMemo(
    () =>
      (newInvoice.paymentAllocations || []).reduce(
        (total, allocation) => total + Math.max(0, Number(allocation.amount) || 0),
        0,
      ),
    [newInvoice.paymentAllocations],
  );

  const handlePatientChange = async (value) => {
    const patient = patients.find((item) => String(item.id) === String(value));
    const requestId = ++visitRequestRef.current;
    if (value) {
      setPatientInvoiceAssets({ memberships: [], packages: [], giftCards: [] });
      loadPatientInvoiceAssets(value);
    } else {
      patientInvoiceAssetsRequestRef.current += 1;
      setPatientInvoiceAssets({ memberships: [], packages: [], giftCards: [] });
    }
    setVisits([]);
    setIsLoadingVisits(Boolean(value));
    setNewInvoice((prev) => ({
      ...prev,
      patientId: value,
      visitId: "",
      contactId: patient?.contactId ? String(patient.contactId) : "",
      customerName: patient?.name || "",
      customerPhone: patient?.phone || "",
      customerEmail: patient?.email || "",
      customerAddress: patient?.address || "",
      gstin: patient?.gst || "",
      billingAddress: patient?.billingAddress || patient?.address || "",
      shippingAddress: patient?.shippingAddress || "",
      paymentMode: "",
      paymentAllocations: [{ mode: "cash", amount: "" }],
      lineItems: [createEmptyLineItem()],
    }));

    if (!value) {
      setIsLoadingVisits(false);
      return;
    }

    try {
      const response = await fetchApi(`/api/wellness/patients/${encodeURIComponent(value)}/visits`);
      if (requestId !== visitRequestRef.current) return;
      setVisits(Array.isArray(response) ? response : Array.isArray(response?.visits) ? response.visits : []);
    } catch (_err) {
      if (requestId === visitRequestRef.current) {
        notify.error("Failed to load visits for this patient");
      }
    } finally {
      if (requestId === visitRequestRef.current) setIsLoadingVisits(false);
    }
  };

  const handleVisitChange = async (value) => {
    const visit = visits.find((item) => String(item.id) === String(value));
    const requestId = ++visitRequestRef.current;
    setNewInvoice((prev) => ({ ...prev, visitId: value }));

    if (!value) {
      setIsLoadingVisitItems(false);
      setNewInvoice((prev) => ({ ...prev, lineItems: [createEmptyLineItem()] }));
      return;
    }

    setIsLoadingVisitItems(true);
    try {
      const response = await fetchApi(`/api/wellness/visits/${encodeURIComponent(value)}/consumptions`);
      if (requestId !== visitRequestRef.current) return;
      const consumptions = Array.isArray(response)
        ? response
        : Array.isArray(response?.items)
          ? response.items
          : [];
      const nextLineItems = [];
      const skippedItems = [];

      const visitService = visit?.service;
      if (visitService?.id || visitService?.name) {
        const service = services.find(
          (item) =>
            (visitService.id && String(item.id) === String(visitService.id))
            || (visitService.name && item.name?.toLowerCase() === visitService.name.toLowerCase()),
        );
        if (service) {
          const price = service.discountedPrice ?? service.basePrice;
          nextLineItems.push({
            type: "service",
            itemId: String(service.id),
            quantity: 1,
            unitPrice: String(Number(price) || 0),
          });
        } else {
          skippedItems.push(visitService.name || "Visit service");
        }
      }

      consumptions.forEach((consumption) => {
        const product = products.find(
          (item) =>
            (consumption.productId && String(item.id) === String(consumption.productId))
            || (consumption.productName && item.name?.toLowerCase() === consumption.productName.toLowerCase()),
        );
        if (!product) {
          skippedItems.push(consumption.productName || "Visit product");
          return;
        }
        const price = product.discountedPrice ?? product.price;
        const quantity = Number(consumption.qty);
        nextLineItems.push({
          type: "product",
          itemId: String(product.id),
          quantity: Number.isFinite(quantity) && quantity > 0 ? quantity : 1,
          unitPrice: String(Number(price) || 0),
        });
      });

      const adjustedLineItems = applyVisitFinalBill(nextLineItems, visit?.amountCharged);

      setNewInvoice((prev) => ({
        ...prev,
        lineItems: adjustedLineItems.length ? adjustedLineItems : [createEmptyLineItem()],
      }));
      if (skippedItems.length) {
        notify.info(`${skippedItems.join(", ")} could not be matched to the active catalogue.`);
      }
      if (!nextLineItems.length) {
        notify.info("No catalogue items were recorded for this visit. Add an item manually.");
      }
    } catch (_err) {
      if (requestId === visitRequestRef.current) {
        notify.error("Failed to load products and services for this visit");
      }
    } finally {
      if (requestId === visitRequestRef.current) setIsLoadingVisitItems(false);
    }
  };

  const handleLineItemChange = (index, field, value) => {
    setNewInvoice((prev) => {
      const lineItems = [...(prev.lineItems || [])];
      const current = { ...lineItems[index], [field]: value };
      if (field === "type") {
        current.itemId = "";
        current.unitPrice = "";
        if (value === "coupon") current.quantity = 1;
      }
      if (field === "itemId") {
        const catalogItem = catalogForType(current.type).find(
          (item) => String(item.id) === String(value),
        );
        const price = invoiceCatalogPrice(current.type, catalogItem);
        current.unitPrice = current.type === "coupon"
          ? ""
          : catalogItem ? String(Number(price) || 0) : "";
      }
      lineItems[index] = current;
      return { ...prev, lineItems };
    });
  };

  const addLineItem = () => {
    setNewInvoice((prev) => ({
      ...prev,
      lineItems: [...(prev.lineItems || []), createEmptyLineItem()],
    }));
  };

  const removeLineItem = (index) => {
    setNewInvoice((prev) => {
      const remaining = (prev.lineItems || []).filter((_, i) => i !== index);
      return {
        ...prev,
        lineItems: remaining.length ? remaining : [createEmptyLineItem()],
      };
    });
  };

  const createInvoice = async (e) => {
    e.preventDefault();
    const enteredPayments = isWellness
      ? (newInvoice.paymentAllocations || []).filter(
          (allocation) => String(allocation.amount ?? "").trim() !== "",
        )
      : [];
    if (!newInvoice.issuedDate) {
      notify.error("Please select an issue date");
      return;
    }
    if (isGeneric && newInvoice.issuedDate > todayDateInput()) {
      notify.error("Issue date cannot be in the future");
      return;
    }
    if (!newInvoice.dueDate) {
      notify.error("Please select a due date");
      return;
    }
    if (newInvoice.dueDate < newInvoice.issuedDate) {
      notify.error("Due date cannot be before the issue date");
      return;
    }
    // Travel: sub-brand is required so every invoice is brand-attributed for
    // analytics (the whole point of this feature).
    if (isTravel && !newInvoice.subBrand) {
      notify.error("Please pick a sub-brand for this invoice");
      return;
    }
    const taxPercent = isWellness ? Number(newInvoice.taxPercent) : 0;
    if (isWellness) {
      if (
        !Number.isFinite(taxPercent) ||
        taxPercent < 0 ||
        taxPercent > 100 ||
        Math.abs(taxPercent - Math.round(taxPercent * 100) / 100) > 1e-9
      ) {
        notify.error("Tax percentage must be between 0 and 100, with up to 2 decimal places");
        return;
      }
      if (!newInvoice.patientId) {
        notify.error("Please select a customer or patient");
        return;
      }
      if (!newInvoice.customerName.trim()) {
        notify.error("Please enter the customer's full name");
        return;
      }
      if (!newInvoice.lineItems.some((item) => item.itemId)) {
        notify.error("Add at least one product or service");
        return;
      }
      if (wellnessInvoiceTotal <= 0) {
        notify.error("The invoice total must be greater than zero");
        return;
      }
      if (enteredPayments.some((allocation) => {
        const amount = Number(allocation.amount);
        return !Number.isFinite(amount) || amount <= 0
          || Math.abs(amount - Math.round(amount * 100) / 100) > 1e-9;
      })) {
        notify.error("Each received payment must be a positive amount with up to 2 decimal places");
        return;
      }
      const receivedNow = enteredPayments.reduce(
        (total, allocation) => total + Number(allocation.amount),
        0,
      );
      if (Math.round((receivedNow + Number.EPSILON) * 100) > Math.round((wellnessInvoiceTotal + Number.EPSILON) * 100)) {
        notify.error("The amount received cannot exceed the invoice total");
        return;
      }
      const selectedVisit = visits.find(
        (visit) => String(visit.id) === String(newInvoice.visitId),
      );
      if (
        selectedVisit?.amountCharged != null &&
        selectedVisit.amountCharged !== "" &&
        Math.abs(
          wellnessInvoiceSubtotal - Number(selectedVisit.amountCharged),
        ) > 0.009
      ) {
        notify.error(
          "The invoice line items must add up exactly to the visit final bill",
        );
        return;
      }
    }
    try {
      const createdInvoice = await fetchApi("/api/billing", {
        method: "POST",
        body: JSON.stringify({
          amount: isWellness ? wellnessInvoiceTotal : newInvoice.amount,
          currency: newInvoice.currency,
          issuedDate: isGeneric && newInvoice.issuedDate === todayDateInput()
            ? new Date().toISOString()
            : newInvoice.issuedDate,
          dueDate: newInvoice.dueDate,
          ...(isGeneric ? { status: newInvoice.status } : {}),
          contactId: newInvoice.contactId || undefined,
          dealId: newInvoice.dealId || undefined,
          subBrand: isTravel ? newInvoice.subBrand : undefined,
          ...(isWellness
            ? {
                patientId: newInvoice.patientId,
                visitId: newInvoice.visitId || undefined,
                customerName: newInvoice.customerName,
                customerPhone: newInvoice.customerPhone,
                customerEmail: newInvoice.customerEmail,
                customerAddress: newInvoice.customerAddress,
                gstin: newInvoice.gstin,
                billingAddress: newInvoice.billingAddress,
                shippingAddress: newInvoice.shippingAddress,
                taxPercent,
                paymentMode: enteredPayments.length > 0
                  ? [...new Set(enteredPayments.map((allocation) => allocation.mode))].length > 1
                    ? "combined"
                    : enteredPayments[0].mode
                  : newInvoice.paymentAllocations?.[0]?.mode,
                paymentAllocations: enteredPayments.map((allocation) => ({
                  mode: allocation.mode,
                  amount: Number(allocation.amount),
                })),
                lineItems: newInvoice.lineItems
                  .filter((item) => item.itemId)
                  .map((item) => item.type === "coupon" ? { ...item, unitPrice: null, quantity: 1 } : item),
              }
            : {}),
          ...(isGeneric && billingConfig.invoices.billingNumber ? { billingNumber: newInvoice.billingNumber.trim() || null, referenceNumber: newInvoice.referenceNumber.trim() || null } : {}),
          ...(isGeneric && billingConfig.invoices.billDate ? { billDate: newInvoice.billDate || null } : {}),
          ...(isGeneric ? { gstRate: newInvoice.gstRate === "" ? null : Number(newInvoice.gstRate), includeGstInPdf: true } : {}),
        }),
      });
      if (isGeneric && billingConfig.invoices.uploadPdf && newInvoice.pdfFile && createdInvoice?.id) {
        const uploadBody = new FormData();
        uploadBody.append("document", newInvoice.pdfFile);
        const uploadResponse = await fetch(`/api/billing/${createdInvoice.id}/pdf-upload`, { method: "POST", headers: { Authorization: `Bearer ${getAuthToken()}` }, body: uploadBody });
        if (!uploadResponse.ok) throw new Error("Failed to upload invoice PDF");
      }
      setNewInvoice(createInvoiceForm(isTravel ? activeSubBrand || "" : "", tenant?.defaultCurrency || "USD"));
      setVisits([]);
      setIsLoadingVisits(false);
      setIsLoadingVisitItems(false);
      setIsCreateFormOpen(false);
      notify.success("Invoice created successfully");
      await loadData();
    } catch (err) {
      // fetchApi already displays structured HTTP and network failures. Avoid
      // replacing its useful message with a second generic invoice toast.
      if (err?.status || err?.network || err?.name === "AbortError") return;
      notify.error(err?.message || "Failed to create invoice");
    }
  };

  const markPaid = async (id) => {
    try {
      await fetchApi(`/api/billing/${id}/pay`, { method: "PUT" });
      // #119: must refetch so the "Paid This Month" KPI memo recomputes from
      // the freshly-paid row (with paidAt populated server-side). Awaiting the
      // refetch keeps the Outstanding/Paid totals consistent with what the
      // user sees in the table.
      await loadData();
    } catch (_err) {
      notify.error("Failed to mark invoice as paid");
    }
  };

  const downloadPdf = (id, invoiceNum) => {
    const token = getAuthToken();
    // Use a relative path so the request stays same-origin and goes through
    // Vite's /api proxy (same as fetchApi). Prefixing with VITE_API_URL turns
    // this into a cross-origin call → triggers a CORS preflight → backend's
    // global auth guard 401s the unauthenticated OPTIONS → browser blocks
    // the GET as a CORS error.
    const url = `/api/billing/${id}/pdf`;
    fetch(url, { headers: { Authorization: `Bearer ${token}` } })
      .then(async (res) => {
        if (!res.ok) {
          let detail = `HTTP ${res.status}`;
          try {
            const body = await res.json();
            if (body?.error) detail = body.error;
          } catch {
            /* response wasn't JSON — keep the HTTP status */
          }
          throw new Error(detail);
        }
        return res.blob();
      })
      .then((blob) => {
        const link = document.createElement("a");
        link.href = URL.createObjectURL(blob);
        link.download = `${invoiceNum || "invoice"}.pdf`;
        link.click();
        URL.revokeObjectURL(link.href);
      })
      .catch((err) => notify.error(`Failed to download PDF: ${err.message}`));
  };

  const viewInvoicePdf = (id, invoiceNum) => {
    const token = getAuthToken();
    fetch(`/api/billing/${id}/pdf`, {
      headers: { Authorization: `Bearer ${token}` },
    })
      .then(async (res) => {
        if (!res.ok) {
          let detail = `HTTP ${res.status}`;
          try {
            const body = await res.json();
            if (body?.error) detail = body.error;
          } catch {
            /* response wasn't JSON — keep the HTTP status */
          }
          throw new Error(detail);
        }
        return res.blob();
      })
      .then((blob) => {
        const url = URL.createObjectURL(blob);
        setPdfPreview({ url, invoiceNum: invoiceNum || "Invoice" });
      })
      .catch((err) => notify.error(`Failed to open invoice preview: ${err.message}`));
  };

  const voidInvoice = async (inv) => {
    const num = inv.invoiceNum || `#${inv.id}`;
    const isPaid = String(inv.status || "").toUpperCase() === "PAID";
    const enteredReason = await notify.prompt({
      title: `Void invoice ${num}`,
      message: isPaid
        ? "Paid invoices can only be voided within 5 days of payment. Enter a reason (5–500 characters):"
        : "Enter a reason for voiding this invoice (5–500 characters):",
      placeholder: "Reason for voiding",
      confirmText: "Continue",
    });
    if (enteredReason === null) return;
    const reason = String(enteredReason).trim();
    if (reason.length < 5 || reason.length > 500) {
      notify.error("Void reason must be between 5 and 500 characters");
      return;
    }
    if (
      !(await notify.confirm({
        title: `Void invoice ${num}?`,
        message:
          `This marks the invoice as VOIDED and removes it from Outstanding totals. ` +
          `The invoice row, payment records, and audit trail are preserved. ` +
          `Voiding does not refund money already received.`,
        confirmText: "Void",
        destructive: true,
      }))
    )
      return;
    try {
      await fetchApi(`/api/billing/${inv.id}/void`, {
        method: "PUT",
        body: JSON.stringify({ reason }),
        silent: true,
      });
      loadData();
    } catch (err) {
      notify.error(err?.message || "Failed to void invoice");
    }
  };

  const generatePaymentLink = async (inv) => {
    try {
      const result = await fetchApi(`/api/billing/${inv.id}/payment-link`, {
        method: "POST",
      });
      setLinkCopied(false);
      setLinkModal({ inv, url: result.url });
    } catch (err) {
      const isGenericGatewaySetupNotice = isGeneric && (
        String(err?.code || "").toUpperCase() === "NO_GATEWAY" ||
        /razorpay is not configured|payment gateway/i.test(String(err?.message || ""))
      );
      // fetchApi already shows the actionable blue setup notice for this
      // Generic CRM error. Avoid stacking a duplicate red toast above it.
      if (!isGenericGatewaySetupNotice) {
        notify.error(err?.message || "Failed to generate payment link");
      }
    }
  };

  const invoiceSearchControl = (
    <div className="invoice-ledger-search" role="search">
      <Search size={16} aria-hidden="true" />
      <input
        className="naked-input"
        type="text"
        value={invoiceSearch}
        onChange={(event) => setInvoiceSearch(event.target.value)}
        placeholder="Search invoice #, customer, phone, or item"
        aria-label="Search invoices by invoice number, customer, phone, or item"
      />
      {invoiceSearch && (
        <button type="button" onClick={() => setInvoiceSearch("")} aria-label="Clear invoice search">
          <X size={14} aria-hidden="true" />
        </button>
      )}
    </div>
  );

  return (
    <div
      className={`invoices-mobile-page generic-billing-page${
        isWellness
          ? " invoices-wellness-page"
          : !isTravel
            ? " invoices-generic-page"
            : ""
      }`}
      style={{
        padding: isGeneric ? "1.5rem clamp(1.25rem, 3vw, 3rem)" : "2rem",
        minHeight: "100%",
        boxSizing: "border-box",
        animation: isGeneric ? undefined : "fadeIn 0.5s ease-out",
      }}
    >
      <header style={{ marginBottom: isGeneric ? "1rem" : "2rem" }}>
        <h1
          style={{
            fontSize: "2rem",
            fontWeight: "bold",
            display: "flex",
            alignItems: "center",
            gap: "0.75rem",
          }}
        >
          <Receipt size={26} color="var(--accent-color)" /> Invoices
          {isGeneric && <PageHeaderInfo popover description="Create, track, and manage all invoices across your accounts." />}
        </h1>
        {!isGeneric && <p style={{ color: "var(--text-secondary)", marginTop: "0.25rem" }}>
          Create, track, and manage all invoices across your accounts.
        </p>}
      </header>

      {/* Summary Stats */}
      <div className="invoice-summary-controls">
      <div className="invoice-summary-badges">
        <InvoiceSummaryChip
          interactive={isGeneric}
          active={summaryFilter === "OUTSTANDING"}
          onClick={() => setSummaryFilter((current) => current === "OUTSTANDING" ? "ALL" : "OUTSTANDING")}
          style={{
            padding: "0.4rem 1rem",
            borderRadius: "999px",
            fontSize: "0.75rem",
            fontWeight: "600",
            background: "rgba(245,158,11,0.1)",
            color: "#f59e0b",
            border: "1px solid rgba(245,158,11,0.3)",
            display: "flex",
            alignItems: "center",
            gap: "0.4rem",
          }}
        >
          <Receipt size={14} /> Outstanding:{" "}
          {stats.totalOutstanding}
        </InvoiceSummaryChip>
        <InvoiceSummaryChip
          interactive={isGeneric}
          active={summaryFilter === "PAID_MONTH"}
          onClick={() => setSummaryFilter((current) => current === "PAID_MONTH" ? "ALL" : "PAID_MONTH")}
          style={{
            padding: "0.4rem 1rem",
            borderRadius: "999px",
            fontSize: "0.75rem",
            fontWeight: "600",
            background: "rgba(16,185,129,0.1)",
            color: "#10b981",
            border: "1px solid rgba(16,185,129,0.3)",
            display: "flex",
            alignItems: "center",
            gap: "0.4rem",
          }}
        >
          <CheckCircle2 size={14} /> Paid This Month:{" "}
          {stats.totalPaidThisMonth}
        </InvoiceSummaryChip>
        {stats.overdueCount > 0 && (
          <InvoiceSummaryChip
            interactive={isGeneric}
            active={summaryFilter === "OVERDUE"}
            onClick={() => setSummaryFilter((current) => current === "OVERDUE" ? "ALL" : "OVERDUE")}
            style={{
              padding: "0.4rem 1rem",
              borderRadius: "999px",
              fontSize: "0.75rem",
              fontWeight: "600",
              background: "rgba(239,68,68,0.1)",
              color: "#ef4444",
              border: "1px solid rgba(239,68,68,0.3)",
              display: "flex",
              alignItems: "center",
              gap: "0.4rem",
            }}
          >
            <AlertTriangle size={14} /> {stats.overdueCount} Overdue
          </InvoiceSummaryChip>
        )}
        {!isGeneric && <span
          style={{
            padding: "0.4rem 1rem",
            borderRadius: "999px",
            fontSize: "0.75rem",
            background: "var(--subtle-bg-4)",
            color: "var(--text-secondary)",
            border: "1px solid var(--border-color)",
          }}
        >
          {/* Every KPI chip above is derived from `invoices`, which is now a
              DATE-FILTERED set. Saying "total invoices" while a range is
              active would read as a tenant-wide count and quietly misreport
              the ledger, so the wording follows the filter. */}
          {invoices.length}{dateRange === "ALL" ? " total invoices" : " invoices in range"}
        </span>}
        {hasReportInvoiceFilter && (
          <span
            style={{
              padding: "0.4rem 1rem",
              borderRadius: "999px",
              fontSize: "0.75rem",
              background: "rgba(59,130,246,0.12)",
              color: "var(--text-secondary)",
              border: "1px solid rgba(59,130,246,0.25)",
            }}
          >
            Report drill-down: {reportInvoiceIds.size} invoice{reportInvoiceIds.size === 1 ? "" : "s"}
          </span>
        )}
      </div>

        {/* Travel vertical — Sub-brand filter for the ledger. Bound to the
            shared active-sub-brand context (same source the sidebar selector
            uses), so picking here filters the ledger AND keeps the whole travel
            vertical in sync. Hidden for generic/wellness. */}
      <div className="invoice-filters">
        {isTravel && (
          <div
            className="invoice-filter-pill invoice-subbrand-filter"
            style={{
              marginLeft: "auto",
              display: "flex",
              alignItems: "center",
              gap: "0.5rem",
              padding: "0.25rem 0.75rem",
              borderRadius: "999px",
              background: "var(--subtle-bg-4)",
              border: "1px solid var(--border-color)",
            }}
          >
            <Filter size={14} color="var(--text-secondary)" />
            <label
              htmlFor="invoice-subbrand-filter"
              style={{
                fontSize: "0.75rem",
                color: "var(--text-secondary)",
                fontWeight: 600,
              }}
            >
              Sub-brand:
            </label>
            <select
              id="invoice-subbrand-filter"
              value={activeSubBrand || ""}
              onChange={(e) =>
                setActiveSubBrand && setActiveSubBrand(e.target.value || null)
              }
              aria-label="Filter invoices by sub-brand"
              style={{
                background: "transparent",
                border: "none",
                color: "var(--text-primary)",
                fontSize: "0.75rem",
                fontWeight: 600,
                cursor: "pointer",
                outline: "none",
                padding: "0.25rem 0.25rem",
              }}
            >
              <option
                value=""
                style={{
                  background: "var(--bg-color, #0b0c10)",
                  color: "var(--text-primary, #fff)",
                }}
              >
                All sub-brands
              </option>
              {SUB_BRAND_IDS.map((id) => (
                <option
                  key={id}
                  value={id}
                  style={{
                    background: "var(--bg-color, #0b0c10)",
                    color: "var(--text-primary, #fff)",
                  }}
                >
                  {subBrandShortLabel(id)}
                </option>
              ))}
            </select>
          </div>
        )}

        {/* Date-range filter. Applied on the server (?from/?to on GET
            /api/billing); the API's default issued-date scope is the only
            date basis exposed by this ledger control. */}
        {!isGeneric && (
          <>
        <div
          className="invoice-filter-pill invoice-date-filter"
          style={{
            marginLeft: isTravel ? "0.5rem" : "auto",
            display: "flex",
            alignItems: "center",
            gap: "0.5rem",
            padding: "0.25rem 0.75rem",
            borderRadius: "999px",
            background: "var(--subtle-bg-4)",
            border: "1px solid var(--border-color)",
            flexWrap: "wrap",
          }}
        >
          <CalendarRange size={14} color="var(--text-secondary)" />
          <select
            id="invoice-date-range"
            className="invoice-date-range-filter"
            value={dateRange}
            onChange={(e) => setDateRange(e.target.value)}
            aria-label="Filter invoices by date range"
            style={{
              background: "transparent",
              border: "none",
              color: "var(--text-primary)",
              fontSize: "0.75rem",
              fontWeight: 600,
              cursor: "pointer",
              outline: "none",
              padding: "0.25rem 0.25rem",
            }}
          >
            {DATE_RANGE_PRESETS.map((preset) => (
              <option key={preset.value} value={preset.value}>
                {preset.label}
              </option>
            ))}
          </select>
          {dateRange === "CUSTOM" && (
            <>
              <input
                type="date"
                value={customFrom}
                max={customTo || undefined}
                onChange={(e) => setCustomFrom(e.target.value)}
                aria-label="From date"
                style={{
                  background: "transparent",
                  border: "1px solid var(--border-color)",
                  borderRadius: "6px",
                  color: "var(--text-primary)",
                  fontSize: "0.75rem",
                  fontWeight: 600,
                  outline: "none",
                  padding: "0.2rem 0.35rem",
                  // NO inline `colorScheme` here. index.css already drives
                  // `color-scheme` off [data-theme] for every date/time input
                  // so the browser's native picker indicator stays visible in
                  // both themes. An inline value beats that stylesheet rule,
                  // and pinning "dark" rendered a light indicator on light
                  // mode's light input — an invisible calendar button.
                }}
              />
              <span style={{ fontSize: "0.7rem", color: "var(--text-secondary)" }}>to</span>
              <input
                type="date"
                value={customTo}
                min={customFrom || undefined}
                onChange={(e) => setCustomTo(e.target.value)}
                aria-label="To date"
                style={{
                  background: "transparent",
                  border: "1px solid var(--border-color)",
                  borderRadius: "6px",
                  color: "var(--text-primary)",
                  fontSize: "0.75rem",
                  fontWeight: 600,
                  outline: "none",
                  padding: "0.2rem 0.35rem",
                  // NO inline `colorScheme` here. index.css already drives
                  // `color-scheme` off [data-theme] for every date/time input
                  // so the browser's native picker indicator stays visible in
                  // both themes. An inline value beats that stylesheet rule,
                  // and pinning "dark" rendered a light indicator on light
                  // mode's light input — an invisible calendar button.
                }}
              />
            </>
          )}
        </div>

        <div
          className="invoice-filter-pill invoice-status-filter"
          style={{
            marginLeft: "0.5rem",
            display: "flex",
            alignItems: "center",
            gap: "0.5rem",
            padding: "0.25rem 0.75rem",
            borderRadius: "999px",
            background: "var(--subtle-bg-4)",
            border: "1px solid var(--border-color)",
          }}
        >
          <Filter size={14} color="var(--text-secondary)" />
          <label
            htmlFor="invoice-status-filter"
            style={{
              fontSize: "0.75rem",
              color: "var(--text-secondary)",
              fontWeight: 600,
            }}
          >
            Status:
          </label>
          <select
            id="invoice-status-filter"
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value)}
            aria-label="Filter invoices by status"
            className="invoice-status-filter-select"
            ref={(el) => {
              if (el) {
                el.style.setProperty(
                  "background",
                  "var(--subtle-bg-4)",
                  "important"
                );
              }
            }}
            style={{
              background: "var(--subtle-bg-4)",
              border: "none",
              color: "var(--text-primary)",
              fontSize: "0.75rem",
              fontWeight: 600,
              cursor: "pointer",
              outline: "none",
              padding: "0.25rem 0.25rem",
            }}
          >
            {/* Options need explicit bg/color — the dropdown popup is rendered
                by the OS/browser and inherits the select's transparent bg,
                making the menu unreadable on the generic CRM dark theme. */}
            <option
              value="ALL"
              style={{
                background: "var(--bg-color, #0b0c10)",
                color: "var(--text-primary, #fff)",
              }}
            >
              All
            </option>
            <option
              value="PAID"
              style={{
                background: "var(--bg-color, #0b0c10)",
                color: "var(--text-primary, #fff)",
              }}
            >
              Paid
            </option>
            <option
              value="UNPAID"
              style={{
                background: "var(--bg-color, #0b0c10)",
                color: "var(--text-primary, #fff)",
              }}
            >
              Unpaid
            </option>
            <option
              value="OVERDUE"
              style={{
                background: "var(--bg-color, #0b0c10)",
                color: "var(--text-primary, #fff)",
              }}
            >
              Overdue
            </option>
            <option
              value="VOIDED"
              style={{
                background: "var(--bg-color, #0b0c10)",
                color: "var(--text-primary, #fff)",
              }}
            >
              Voided
            </option>
          </select>
        </div>
          </>
        )}

        {isGeneric && invoiceSearchControl}
        <button
          type="button"
          className="btn-primary invoice-create-button"
          onClick={() => setIsCreateFormOpen(true)}
          style={{
            display: "flex",
            alignItems: "center",
            gap: "0.45rem",
            padding: "0.65rem 1rem",
            whiteSpace: "nowrap",
            color: "#FFFFFF",
    opacity: 1,
        background: isGeneric || isWellness
          ? "var(--primary-color, var(--accent-color))"
          : "linear-gradient(135deg, #d99f7b 0%, #b98a4d 100%)",

          }}
        >
          <Plus size={16} /> Create Invoice
        </button>
      </div>
      </div>

      {isCreateFormOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Create Invoice"
          onClick={(e) => {
            if (e.target === e.currentTarget) setIsCreateFormOpen(false);
          }}
          style={{
            position: "fixed",
            inset: 0,
            zIndex: 1000,
            background: "var(--overlay-bg, rgba(0,0,0,0.6))",
            backdropFilter: "blur(4px)",
            WebkitBackdropFilter: "blur(4px)",
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            padding: "1rem",
            overflow: "hidden",
          }}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            style={{
              padding: "1.5rem",
              width: isWellness ? "960px" : "720px",
              maxWidth: "100%",
              height: isGeneric ? "auto" : "min(92vh, 900px)",
              minHeight: 0,
              maxHeight: "calc(100vh - 2rem)",
              overflow: "hidden",
              margin: 0,
              boxSizing: "border-box",
              display: "flex",
              flexDirection: "column",
              background: "var(--modal-bg, var(--bg-color))",
              backgroundColor: "var(--modal-bg, var(--bg-color))",
              borderRadius: "16px",
              border: "1px solid var(--border-color)",
              boxShadow: "0 25px 50px -12px rgba(0,0,0,0.28)",
            }}
          >
            <h3
              style={{
                fontSize: "1.15rem",
                fontWeight: "600",
                marginBottom: "1rem",
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
                gap: "0.5rem",
                flexShrink: 0,
              }}
            >
              <span style={{ display: "flex", alignItems: "center", gap: "0.5rem" }}>
                <Plus size={20} color="var(--accent-color)" /> Create Invoice
              </span>
              <button
                type="button"
                onClick={() => setIsCreateFormOpen(false)}
                style={{
                  background: "transparent",
                  border: "1px solid var(--border-color)",
                  cursor: "pointer",
                  color: "var(--text-secondary)",
                  padding: "0.45rem",
                  borderRadius: "6px",
                  display: "inline-flex",
                  alignItems: "center",
                  justifyContent: "center",
                }}
                aria-label="Close create invoice form"
              >
                <X size={18} />
              </button>
            </h3>
            <form
              onSubmit={createInvoice}
              style={{
                display: "flex",
                flexDirection: "column",
                gap: "1.25rem",
                minHeight: 0,
                flex: isGeneric ? "0 1 auto" : 1,
                overflow: "hidden",
              }}
            >
              <div
                className={`invoice-create-form-scroll${isGeneric ? " invoice-create-form-scroll--generic" : ""}`}
                style={{
                  display: isGeneric ? "grid" : "flex",
                  gridTemplateColumns: isGeneric ? "repeat(2, minmax(0, 1fr))" : undefined,
                  alignContent: isGeneric ? "start" : undefined,
                  flexDirection: "column",
                  gap: "1.25rem",
                  minHeight: 0,
                  flex: isGeneric ? "0 1 auto" : 1,
                  overflowY: "auto",
                  overflowX: "hidden",
                  paddingRight: "0.35rem",
                  overscrollBehavior: "contain",
                  scrollbarGutter: "stable",
                }}
              >
              {/* #314: Invoice # is server-generated and was being silently
                  overwritten on save, leaving the user confused about why their
                  custom number didn't stick. Make the field read-only and surface
                  the next number that will be assigned, so what the user sees
                  up-front matches what the backend writes. Custom numbering is an
                  admin-only feature and isn't part of this form. */}
              <div>
                <label
                  style={{
                    display: "block",
                    fontSize: "0.875rem",
                    marginBottom: "0.5rem",
                    color: "var(--text-secondary)",
                  }}
                >
                  Invoice #
                </label>
                <input
                  type="text"
                  className="input-field"
                  placeholder="Auto-generated on save"
                  value={nextInvoiceNum}
                  readOnly
                  aria-label="Invoice number (auto-generated on save)"
                  style={{ opacity: 0.75, cursor: "not-allowed" }}
                />
                <span
                  style={{
                    fontSize: "0.7rem",
                    color: "var(--text-secondary)",
                    marginTop: "0.25rem",
                    display: "block",
                  }}
                >
                  Auto-generated on save
                </span>
              </div>

              {isWellness ? (
                <section
                  aria-labelledby="invoice-customer-details-heading"
                  style={{
                    padding: "1rem",
                    borderRadius: "12px",
                    border: "1px solid var(--border-color)",
                    background: "var(--subtle-bg-2)",
                    display: "flex",
                    flexDirection: "column",
                    gap: "1rem",
                  }}
                >
                  <div>
                    <h4
                      id="invoice-customer-details-heading"
                      style={{
                        margin: 0,
                        display: "flex",
                        alignItems: "center",
                        gap: "0.45rem",
                        fontSize: "1rem",
                        color: "var(--text-primary)",
                      }}
                    >
                      <UserRound size={18} color="var(--primary-color, var(--accent-color))" />
                      Customer Details
                    </h4>
                    <p
                      style={{
                        margin: "0.35rem 0 0",
                        color: "var(--text-secondary)",
                        fontSize: "0.78rem",
                      }}
                    >
                      Select a patient from the master database. The details below
                      are saved as an invoice snapshot.
                    </p>
                  </div>

                  <div>
                    <label
                      style={{
                        display: "block",
                        fontSize: "0.875rem",
                        marginBottom: "0.5rem",
                        color: "var(--text-secondary)",
                      }}
                    >
                      Customer / Patient <RequiredMark />
                    </label>
                    <SearchableSingleSelect
                      value={newInvoice.patientId}
                      onChange={handlePatientChange}
                      options={patients.map((patient) => ({
                        value: String(patient.id),
                        label: `${patient.name || "Unnamed patient"}${patient.phone ? ` · ${patient.phone}` : ""}`,
                      }))}
                      placeholder="Search patient by name or phone..."
                      onSearchChange={setPatientSearch}
                      loading={isLoadingPatients}
                      aria-label="Customer or patient"
                    />
                  </div>

                  <div>
                    <label
                      htmlFor="invoice-patient-visit"
                      style={{
                        display: "block",
                        fontSize: "0.78rem",
                        marginBottom: "0.35rem",
                        color: "var(--text-secondary)",
                      }}
                    >
                      Visit (Optional)
                    </label>
                    <select
                      id="invoice-patient-visit"
                      className="input-field"
                      value={newInvoice.visitId}
                      onChange={(e) => handleVisitChange(e.target.value)}
                      disabled={!newInvoice.patientId || isLoadingVisits}
                      aria-label="Patient visit"
                      style={{ background: "var(--input-bg)" }}
                    >
                      <option value="">
                        {!newInvoice.patientId
                          ? "Select a patient first"
                          : isLoadingVisits
                            ? "Loading visits..."
                            : visits.length
                              ? "-- Select a visit --"
                              : "No visits found"}
                      </option>
                      {visits.map((visit) => (
                        <option key={visit.id} value={visit.id}>
                          {formatDate(visit.visitDate)} · {visit.service?.name || "Visit"} · {visit.status || "recorded"}
                        </option>
                      ))}
                    </select>
                    {isLoadingVisitItems && (
                      <span style={{ display: "block", fontSize: "0.7rem", color: "var(--text-secondary)", marginTop: "0.3rem" }}>
                        Loading items recorded for this visit...
                      </span>
                    )}
                    {newInvoice.patientId && !isLoadingInvoiceCatalogs && patientAssignedInvoiceAssetLabels.length > 0 && (
                      <div style={{ marginTop: "0.55rem", fontSize: "0.72rem", color: "var(--text-secondary)" }}>
                        Patient's existing items: {patientAssignedInvoiceAssetLabels.join(", ")}
                      </div>
                    )}
                  </div>

                  <div
                    style={{
                      display: "grid",
                      gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 220px), 1fr))",
                      gap: "0.85rem",
                    }}
                  >
                    <div>
                      <label
                        style={{ display: "block", fontSize: "0.78rem", marginBottom: "0.35rem", color: "var(--text-secondary)" }}
                      >
                        Full Name <RequiredMark />
                      </label>
                      <input
                        type="text"
                        className="input-field"
                        required
                        value={newInvoice.customerName}
                        onChange={(e) => handleFieldChange("customerName", e.target.value)}
                        placeholder="Customer full name"
                        aria-label="Full name"
                      />
                    </div>
                    <div>
                      <label
                        style={{ display: "block", fontSize: "0.78rem", marginBottom: "0.35rem", color: "var(--text-secondary)" }}
                      >
                        Phone Number
                      </label>
                      <input
                        type="tel"
                        className="input-field"
                        value={newInvoice.customerPhone}
                        onChange={(e) => handleFieldChange("customerPhone", e.target.value)}
                        placeholder="Phone number"
                        aria-label="Phone number"
                      />
                    </div>
                    <div>
                      <label
                        style={{ display: "block", fontSize: "0.78rem", marginBottom: "0.35rem", color: "var(--text-secondary)" }}
                      >
                        Email Address
                      </label>
                      <input
                        type="email"
                        className="input-field"
                        value={newInvoice.customerEmail}
                        onChange={(e) => handleFieldChange("customerEmail", e.target.value)}
                        placeholder="name@example.com"
                        aria-label="Email address"
                      />
                    </div>
                    <div>
                      <label
                        style={{ display: "block", fontSize: "0.78rem", marginBottom: "0.35rem", color: "var(--text-secondary)" }}
                      >
                        GSTIN <span style={{ fontWeight: 400 }}>(Optional)</span>
                      </label>
                      <input
                        type="text"
                        className="input-field"
                        maxLength={15}
                        value={newInvoice.gstin}
                        onChange={(e) => handleFieldChange("gstin", e.target.value.toUpperCase())}
                        placeholder="15-character GSTIN"
                        aria-label="GSTIN"
                      />
                    </div>
                  </div>

                  <div
                    style={{
                      display: "grid",
                      gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 260px), 1fr))",
                      gap: "0.85rem",
                    }}
                  >
                    <div>
                      <label
                        style={{ display: "block", fontSize: "0.78rem", marginBottom: "0.35rem", color: "var(--text-secondary)" }}
                      >
                        Address
                      </label>
                      <textarea
                        className="input-field"
                        rows={2}
                        value={newInvoice.customerAddress}
                        onChange={(e) => handleFieldChange("customerAddress", e.target.value)}
                        placeholder="Customer address"
                        aria-label="Address"
                        style={{ resize: "vertical" }}
                      />
                    </div>
                    <div>
                      <label
                        style={{ display: "block", fontSize: "0.78rem", marginBottom: "0.35rem", color: "var(--text-secondary)" }}
                      >
                        Billing Address
                      </label>
                      <textarea
                        className="input-field"
                        rows={2}
                        value={newInvoice.billingAddress}
                        onChange={(e) => handleFieldChange("billingAddress", e.target.value)}
                        placeholder="Billing address"
                        aria-label="Billing address"
                        style={{ resize: "vertical" }}
                      />
                    </div>
                    <div>
                      <label
                        style={{ display: "block", fontSize: "0.78rem", marginBottom: "0.35rem", color: "var(--text-secondary)" }}
                      >
                        Shipping / Service Address
                      </label>
                      <textarea
                        className="input-field"
                        rows={2}
                        value={newInvoice.shippingAddress}
                        onChange={(e) => handleFieldChange("shippingAddress", e.target.value)}
                        placeholder="Where the service is delivered, if different"
                        aria-label="Shipping or service address"
                        style={{ resize: "vertical" }}
                      />
                    </div>
                  </div>
                </section>
              ) : (
                <div>
                  <label
                    style={{
                      display: "block",
                      fontSize: "0.875rem",
                      marginBottom: "0.5rem",
                      color: "var(--text-secondary)",
                    }}
                  >
                    {invoicePartyLabel} <RequiredMark />
                  </label>
                  <SearchableSingleSelect
                    value={newInvoice.contactId}
                    onChange={(value) => handleFieldChange("contactId", value)}
                    options={(contacts || []).map((c) => ({
                      value: String(c.id),
                      label: `${c.name} (${c.email})`,
                    }))}
                    placeholder={`Search ${invoicePartyLabel.toLowerCase()}...`}
                    aria-label={invoicePartyLabel}
                  />
                </div>
              )}

              {isTravel && (
                <div>
                  <label
                    style={{
                      display: "block",
                      fontSize: "0.875rem",
                      marginBottom: "0.5rem",
                      color: "var(--text-secondary)",
                    }}
                  >
                    Sub-brand <RequiredMark />
                  </label>
                  <select
                    className="input-field"
                    required
                    value={newInvoice.subBrand}
                    onChange={(e) =>
                      handleFieldChange("subBrand", e.target.value)
                    }
                    style={{ background: "var(--input-bg)" }}
                    aria-label="Sub-brand"
                  >
                    <option value="">-- Select Sub-brand --</option>
                    {SUB_BRAND_IDS.map((id) => (
                      <option key={id} value={id}>
                        {subBrandShortLabel(id)}
                      </option>
                    ))}
                  </select>
                </div>
              )}

              {!isWellness && (
                <div>
                <label
                  style={{
                    display: "block",
                    fontSize: "0.875rem",
                    marginBottom: "0.5rem",
                    color: "var(--text-secondary)",
                  }}
                >
                  Deal (Optional)
                </label>
                <select
                  className="input-field"
                  value={newInvoice.dealId}
                  onChange={(e) => {
                    const dealId = e.target.value;
                    const deal = deals.find((row) => String(row.id) === dealId);
                    setNewInvoice((current) => ({
                      ...current,
                      dealId,
                      currency: deal?.currency || current.currency,
                    }));
                  }}
                  style={{ background: "var(--input-bg)" }}
                  aria-label="Associated deal"
                >
                  <option value="">-- No Deal --</option>
                    {deals.map((d) => (
                    <option key={d.id} value={d.id}>
                      {d.title} - {formatCurrency(d.amount, d.currency || invoiceDisplayCurrency || tenant?.defaultCurrency || "USD")}
                    </option>
                    ))}
                  </select>
                </div>
              )}

              {isGeneric && (
                <div className="invoice-status-field">
                  <label
                    style={{
                      display: "block",
                      fontSize: "0.875rem",
                      marginBottom: "0.5rem",
                      color: "var(--text-secondary)",
                    }}
                  >
                    Status <RequiredMark />
                  </label>
                  <select
                    className="input-field"
                    value={newInvoice.status}
                    onChange={(e) => handleFieldChange("status", e.target.value)}
                    style={{ background: "var(--input-bg)" }}
                    aria-label="Invoice status"
                  >
                    <option value="UNPAID">Unpaid</option>
                    <option value="PAID">Paid</option>
                    <option value="OVERDUE">Overdue</option>
                  </select>
                </div>
              )}

              {isWellness && (
                <section
                  aria-labelledby="invoice-products-services-heading"
                  style={{
                    padding: "1rem",
                    borderRadius: "12px",
                    border: "1px solid var(--border-color)",
                    background: "var(--subtle-bg-2)",
                    display: "flex",
                    flexDirection: "column",
                    gap: "0.85rem",
                  }}
                >
                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "0.75rem" }}>
                    <h4
                      id="invoice-products-services-heading"
                      style={{ margin: 0, display: "flex", alignItems: "center", gap: "0.45rem", fontSize: "1rem" }}
                    >
                      <Package size={18} color="var(--primary-color, var(--accent-color))" />
                      Invoice items <RequiredMark />
                    </h4>
                    <button
                      type="button"
                      className="btn-secondary"
                      onClick={addLineItem}
                      style={{ display: "inline-flex", alignItems: "center", gap: "0.35rem", padding: "0.45rem 0.65rem", fontSize: "0.78rem" }}
                    >
                      <Plus size={14} /> Add item
                    </button>
                  </div>

                  <div className="invoice-line-items-list" style={{ display: "flex", flexDirection: "column", gap: "0.65rem" }}>
                    {newInvoice.lineItems.map((item, index) => {
                      const options = catalogForType(item.type);
                      const itemTypeLabel = INVOICE_ITEM_TYPE_LABELS[item.type] || { singular: item.type, plural: `${item.type}s` };
                      const searchableOptions = options.map((option) => ({
                        value: String(option.id),
                        label: invoiceCatalogOptionLabel(item.type, option),
                      }));
                      const catalogIsLoading = ["package", "membership", "giftcard", "coupon"].includes(item.type)
                        && isLoadingInvoiceCatalogs;
                      const selectedCoupon = item.type === "coupon"
                        ? coupons.find((coupon) => String(coupon.id) === String(item.itemId))
                        : null;
                      const lineTotal = item.type === "coupon"
                        ? -invoiceCouponDiscount(selectedCoupon, newInvoice.lineItems || [], newInvoice.taxPercent)
                        : (Number(item.quantity) || 0) * (Number(item.unitPrice) || 0);
                      const hasCouponLine = (newInvoice.lineItems || []).some(
                        (line, lineIndex) => lineIndex !== index && line.type === "coupon",
                      );
                      return (
                        <div
                          key={`invoice-line-${index}`}
                          className="invoice-line-item-row"
                        >
                          <div>
                            <label style={{ display: "block", fontSize: "0.72rem", marginBottom: "0.3rem", color: "var(--text-secondary)" }}>
                              Type
                            </label>
                            <select
                              className="input-field"
                              value={item.type}
                              onChange={(e) => handleLineItemChange(index, "type", e.target.value)}
                              aria-label={`Line item ${index + 1} type`}
                              style={{ background: "var(--input-bg)", padding: "0.55rem 0.45rem" }}
                            >
                              <option value="service">Service</option>
                              <option value="product">Product</option>
                              <option value="package">Package</option>
                              <option value="membership">Membership</option>
                              <option value="giftcard">Gift card</option>
                              <option value="coupon" disabled={Boolean(newInvoice.visitId) || hasCouponLine}>Coupon / discount</option>
                            </select>
                          </div>
                          <div>
                            <label style={{ display: "block", fontSize: "0.72rem", marginBottom: "0.3rem", color: "var(--text-secondary)" }}>
                              {item.type === "coupon" ? "Coupon" : "Item"}
                            </label>
                            <SearchableDropdownSelect
                              value={item.itemId}
                              onChange={(value) => handleLineItemChange(index, "itemId", value)}
                              options={searchableOptions}
                              placeholder={`Select ${itemTypeLabel.singular}`}
                              searchPlaceholder={`Search ${itemTypeLabel.plural}...`}
                              noneLabel={`Select ${itemTypeLabel.singular}`}
                              emptyMessage={`No ${itemTypeLabel.plural} available`}
                              loading={item.type === "product"
                                ? isLoadingProducts
                                : catalogIsLoading}
                              onSearchChange={item.type === "product" ? setProductSearch : undefined}
                              aria-label={`Line item ${index + 1} product or service`}
                            />
                          </div>
                          <div>
                            <label style={{ display: "block", fontSize: "0.72rem", marginBottom: "0.3rem", color: "var(--text-secondary)" }}>
                              Qty {item.type !== "coupon" && <RequiredMark />}
                            </label>
                            <input
                              type="number"
                              min="1"
                              step="0.01"
                              required
                              className="input-field"
                              value={item.type === "coupon" ? 1 : item.quantity}
                              disabled={item.type === "coupon"}
                              onChange={(e) => handleLineItemChange(index, "quantity", e.target.value)}
                              aria-label={`Line item ${index + 1} quantity`}
                            />
                          </div>
                          <div>
                            <label style={{ display: "block", fontSize: "0.72rem", marginBottom: "0.3rem", color: "var(--text-secondary)" }}>
                              Unit price {item.type !== "coupon" && <RequiredMark />}
                            </label>
                            <input
                              type="number"
                              min={item.type === "coupon" ? undefined : "0"}
                              step="0.01"
                              required
                              className="input-field"
                              value={item.type === "coupon" ? lineTotal.toFixed(2) : item.unitPrice}
                              readOnly={item.type === "coupon"}
                              disabled={item.type === "coupon"}
                              onChange={(e) => handleLineItemChange(index, "unitPrice", e.target.value)}
                              aria-label={`Line item ${index + 1} unit price`}
                            />
                            <span style={{ display: "block", fontSize: "0.68rem", color: "var(--text-secondary)", marginTop: "0.2rem" }}>
                              {item.type === "coupon" ? `Discount ${formatCurrency(Math.abs(lineTotal), newInvoice.currency)}` : formatCurrency(lineTotal, newInvoice.currency)}
                            </span>
                          </div>
                          <button
                            type="button"
                            onClick={() => removeLineItem(index)}
                            aria-label={`Remove line item ${index + 1}`}
                            style={{ background: "transparent", border: "1px solid rgba(239,68,68,0.3)", color: "var(--text-secondary)", cursor: "pointer", padding: "0.55rem", borderRadius: "6px", display: "inline-flex", marginTop: "1.55rem", alignSelf: "start" }}
                          >
                            <Trash2 size={15} />
                          </button>
                        </div>
                      );
                    })}
                  </div>

                  <div style={{ display: "grid", gridTemplateColumns: "minmax(180px, 1fr) minmax(220px, 1fr)", gap: "1rem", borderTop: "1px solid var(--border-color)", paddingTop: "0.85rem" }}>
                    <div>
                      <label htmlFor="invoice-tax-percent" style={{ display: "block", fontSize: "0.78rem", marginBottom: "0.35rem", color: "var(--text-secondary)" }}>
                        Tax percentage
                      </label>
                      <div style={{ display: "flex", alignItems: "center", gap: "0.5rem", maxWidth: "250px" }}>
                        <input
                          id="invoice-tax-percent"
                          type="number"
                          min="0"
                          max="100"
                          step="0.01"
                          className="input-field"
                          value={newInvoice.taxPercent}
                          onChange={(event) => handleFieldChange("taxPercent", event.target.value)}
                          aria-label="Invoice tax percentage"
                        />
                        <span style={{ color: "var(--text-secondary)" }}>%</span>
                      </div>
                    </div>
                    <div style={{ display: "grid", gap: "0.3rem", justifySelf: "end", minWidth: "220px", width: "100%", maxWidth: "360px", fontSize: "0.83rem" }}>
                      <div style={{ display: "flex", justifyContent: "space-between", gap: "1rem", color: "var(--text-secondary)" }}>
                        <span>Subtotal</span>
                        <span>{formatCurrency(wellnessInvoiceSubtotal, newInvoice.currency)}</span>
                      </div>
                      <div style={{ display: "flex", justifyContent: "space-between", gap: "1rem", color: "var(--text-secondary)" }}>
                        <span>Tax ({Number(newInvoice.taxPercent) || 0}%)</span>
                        <span>{formatCurrency(wellnessTaxAmount, newInvoice.currency)}</span>
                      </div>
                      {wellnessDiscountTotal > 0 && (
                        <div style={{ display: "flex", justifyContent: "space-between", gap: "1rem", color: "var(--text-secondary)" }}>
                          <span>Discount / coupon</span>
                          <span>-{formatCurrency(wellnessDiscountTotal, newInvoice.currency)}</span>
                        </div>
                      )}
                      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "1rem", borderTop: "1px solid var(--border-color)", paddingTop: "0.4rem" }}>
                        <span style={{ color: "var(--text-secondary)" }}>Invoice total</span>
                        <strong style={{ color: "var(--success-color)", fontSize: "1.1rem" }}>{formatCurrency(wellnessInvoiceTotal, newInvoice.currency)}</strong>
                      </div>
                    </div>
                  </div>
                </section>
              )}

              <div className={isGeneric ? "invoice-date-fields" : undefined} style={{ display: isGeneric ? "grid" : "flex", gridTemplateColumns: isGeneric ? "repeat(2, minmax(0, 1fr))" : undefined, gap: "1rem", flexWrap: "wrap" }}>
                {!isWellness && (
                  <div style={{ flex: 1 }}>
                    <label htmlFor="invoice-currency" style={{ display: "block", fontSize: "0.875rem", marginBottom: "0.5rem", color: "var(--text-secondary)" }}>
                      Currency {isGeneric && <RequiredMark />}
                    </label>
                    <select
                      id="invoice-currency"
                      className="input-field"
                      aria-label="Invoice currency"
                      value={newInvoice.currency}
                      onChange={(e) => handleFieldChange("currency", e.target.value)}
                    >
                      {[...new Set([newInvoice.currency, tenant?.defaultCurrency || "USD", ...availableCurrencies.map((row) => row.code)])]
                        .filter(Boolean)
                        .map((code) => <option key={code} value={code}>{code}</option>)}
                    </select>
                  </div>
                )}
                {!isWellness && (
                  <div style={{ flex: 1 }}>
                  <label
                    style={{
                      display: "block",
                      fontSize: "0.875rem",
                      marginBottom: "0.5rem",
                      color: "var(--text-secondary)",
                    }}
                  >
                    Amount ({currencySymbol(newInvoice.currency)}) <RequiredMark />
                  </label>
                  <input
                    type="number"
                    step="0.01"
                    min="0.01"
                    required
                    className="input-field"
                    placeholder="0.00"
                    value={newInvoice.amount}
                    onChange={(e) => handleFieldChange("amount", e.target.value)}
                    aria-label="Invoice amount"
                  />
                  </div>
                )}
                <div style={{ flex: 1 }}>
                  <label
                    style={{
                      display: "block",
                      fontSize: "0.875rem",
                      marginBottom: "0.5rem",
                      color: "var(--text-secondary)",
                    }}
                  >
                    Issue Date <RequiredMark />
                  </label>
                  <input
                    type="date"
                    required
                    max={isGeneric ? todayDateInput() : undefined}
                    className="input-field"
                    value={newInvoice.issuedDate}
                    onChange={(e) => handleFieldChange("issuedDate", e.target.value)}
                    onClick={openNativeDatePicker}
                    aria-label="Issue date"
                  />
                </div>
                <div style={{ flex: 1 }}>
                  <label
                    style={{
                      display: "block",
                      fontSize: "0.875rem",
                      marginBottom: "0.5rem",
                      color: "var(--text-secondary)",
                    }}
                  >
                    Due Date <RequiredMark />
                  </label>
                  <input
                    type="date"
                    required
                    min={newInvoice.issuedDate || (isGeneric ? todayDateInput() : undefined)}
                    className="input-field"
                    value={newInvoice.dueDate}
                    onChange={(e) => handleFieldChange("dueDate", e.target.value)}
                    onClick={openNativeDatePicker}
                    aria-label="Due date"
                  />
                </div>
              </div>

              {isGeneric && (billingConfig.invoices.billingNumber || billingConfig.invoices.billDate || billingConfig.invoices.gstTax || billingConfig.invoices.uploadPdf) && (
                <div className="invoice-generic-extra-fields" style={{ display: "grid", gridTemplateColumns: "repeat(2, minmax(0, 1fr))", gap: "0.85rem" }}>
                  {billingConfig.invoices.billingNumber && <label style={{ display: "grid", gap: "0.35rem", fontSize: "0.8rem", color: "var(--text-secondary)" }}>Billing / Reference No.
                    <input className="input-field" value={newInvoice.billingNumber} onChange={(e) => handleFieldChange("billingNumber", e.target.value)} placeholder="Billing number" />
                  </label>}
                  {billingConfig.invoices.billDate && <label style={{ display: "grid", gap: "0.35rem", fontSize: "0.8rem", color: "var(--text-secondary)" }}>Bill Date
                    <input type="date" className="input-field" value={newInvoice.billDate} onChange={(e) => handleFieldChange("billDate", e.target.value)} onClick={openNativeDatePicker} />
                  </label>}
                  {billingConfig.invoices.gstTax && <label style={{ display: "grid", gap: "0.35rem", fontSize: "0.8rem", color: "var(--text-secondary)" }}>GST / Tax (%)
                    <input type="number" min="0" max="100" step="0.01" className="input-field" value={newInvoice.gstRate} onChange={(e) => handleFieldChange("gstRate", e.target.value)} placeholder="0" />
                  </label>}
                  {billingConfig.invoices.uploadPdf && <label style={{ display: "grid", gap: "0.35rem", fontSize: "0.8rem", color: "var(--text-secondary)" }}>Upload PDF
                    <input type="file" accept="application/pdf,.pdf" className="input-field" aria-label="Upload PDF" onChange={(e) => handleFieldChange("pdfFile", e.target.files?.[0] || null)} />
                  </label>}
                </div>
              )}

              {isWellness && (
                <section
                  aria-labelledby="invoice-payment-allocation-heading"
                  style={{
                    padding: "1rem",
                    borderRadius: "12px",
                    border: "1px solid var(--border-color)",
                    background: "var(--subtle-bg-2)",
                    display: "flex",
                    flexDirection: "column",
                    gap: "0.7rem",
                  }}
                >
                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "0.75rem", flexWrap: "wrap" }}>
                    <h4 id="invoice-payment-allocation-heading" style={{ margin: 0, fontSize: "1rem" }}>
                      Payments received now
                    </h4>
                    <button
                      type="button"
                      className="btn-secondary"
                      onClick={addPaymentAllocation}
                      disabled={(newInvoice.paymentAllocations || []).length >= WELLNESS_PAYMENT_MODES.length}
                      style={{ display: "inline-flex", alignItems: "center", gap: "0.35rem", padding: "0.45rem 0.65rem", fontSize: "0.78rem" }}
                    >
                      <Plus size={14} /> Add another payment method
                    </button>
                  </div>
                  {(newInvoice.paymentAllocations || []).map((allocation, index) => {
                    const selectedMode = WELLNESS_PAYMENT_MODES.find((mode) => mode.value === allocation.mode);
                    const otherPayments = newInvoice.paymentAllocations.reduce(
                      (total, item, itemIndex) => itemIndex === index
                        ? total
                        : total + Math.max(0, Number(item.amount) || 0),
                      0,
                    );
                    const remainingForMethod = Math.max(0, wellnessInvoiceTotal - otherPayments);
                    return (
                      <div
                        key={`invoice-payment-${index}`}
                        style={{ display: "grid", gridTemplateColumns: "minmax(140px, 1fr) minmax(140px, 1fr) auto", gap: "0.65rem", alignItems: "end" }}
                      >
                        <div>
                          <label htmlFor={`invoice-payment-mode-${index}`} style={{ display: "block", fontSize: "0.72rem", marginBottom: "0.3rem", color: "var(--text-secondary)" }}>
                            Payment mode
                          </label>
                          <select
                            id={`invoice-payment-mode-${index}`}
                            className="input-field"
                            value={allocation.mode}
                            onChange={(e) => handlePaymentAllocationChange(index, "mode", e.target.value)}
                            style={{ background: "var(--input-bg)", padding: "0.55rem 0.45rem" }}
                            aria-label={`Payment mode ${index + 1}`}
                          >
                            {WELLNESS_PAYMENT_MODES.map((mode) => (
                              <option
                                key={mode.value}
                                value={mode.value}
                                disabled={(newInvoice.paymentAllocations || []).some(
                                  (other, otherIndex) => otherIndex !== index && other.mode === mode.value,
                                )}
                              >
                                {mode.label}
                              </option>
                            ))}
                          </select>
                        </div>
                        <div>
                          <label htmlFor={`invoice-payment-amount-${index}`} style={{ display: "block", fontSize: "0.72rem", marginBottom: "0.3rem", color: "var(--text-secondary)" }}>
                            Amount received
                          </label>
                          <input
                            id={`invoice-payment-amount-${index}`}
                            type="number"
                            min="0"
                            max={remainingForMethod.toFixed(2)}
                            step="0.01"
                            className="input-field"
                            placeholder="0.00"
                            value={allocation.amount}
                            onChange={(e) => handlePaymentAllocationChange(index, "amount", e.target.value)}
                            aria-label={`Amount received by ${selectedMode?.label || "payment method"}`}
                          />
                        </div>
                        {(newInvoice.paymentAllocations || []).length > 1 && (
                          <button
                            type="button"
                            className="btn-secondary"
                            onClick={() => removePaymentAllocation(index)}
                            aria-label={`Remove ${selectedMode?.label || "payment method"}`}
                            style={{ padding: "0.55rem 0.7rem" }}
                          >
                            Remove
                          </button>
                        )}
                      </div>
                    );
                  })}
                  <div style={{ color: wellnessPaymentTotal > wellnessInvoiceTotal ? "var(--danger-color, #b42318)" : "var(--text-secondary)", fontSize: "0.82rem" }}>
                    Received {formatCurrency(wellnessPaymentTotal, newInvoice.currency)} of {formatCurrency(wellnessInvoiceTotal, newInvoice.currency)}
                    {" · "}Balance due {formatCurrency(Math.max(0, wellnessInvoiceTotal - wellnessPaymentTotal), newInvoice.currency)}
                  </div>
                  <div style={{ color: "var(--text-secondary)", fontSize: "0.75rem" }}>
                    Leave the amount blank when no payment is received yet. The received total cannot exceed the invoice total.
                  </div>
                </section>
              )}

              {!isGeneric && <div>
                <label
                  style={{
                    display: "block",
                    fontSize: "0.875rem",
                    marginBottom: "0.5rem",
                    color: "var(--text-secondary)",
                  }}
                >
                  Status {isGeneric && <RequiredMark />}
                </label>
                <select
                  className="input-field"
                  value={newInvoice.status}
                  onChange={(e) => handleFieldChange("status", e.target.value)}
                  style={{ background: "var(--input-bg)" }}
                  aria-label="Invoice status"
                >
                  <option value="UNPAID">Unpaid</option>
                  <option value="PAID">Paid</option>
                  <option value="OVERDUE">Overdue</option>
                </select>
              </div>}

              </div>

              <div style={{ display: "flex", gap: "0.75rem", flexWrap: "wrap" }}>
                <button
                  type="button"
                  onClick={() => setIsCreateFormOpen(false)}
                  className="btn-secondary"
                  style={{ flex: "1 1 180px", padding: "1rem" }}
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="btn-primary"
                  style={{ flex: "2 1 240px", padding: "1rem" }}
                >
                  Issue Invoice
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Invoice Table */}
      <div className="card invoice-ledger-card" style={{ padding: "1.5rem", minWidth: 0, overflowX: "hidden" }}>
        {(!isGeneric || isRefreshingInvoices || invoiceRefreshError) && (
        <div className="invoice-ledger-heading">
          {!isGeneric && <h3
            style={{
              fontSize: "1.15rem",
              fontWeight: "600",
              margin: 0,
              display: "flex",
              alignItems: "center",
              gap: "0.5rem",
            }}
          >
            <Receipt size={20} color="var(--success-color)" /> Invoice Ledger
            {isRefreshingInvoices && <span className="pickup-module-refresh-status" role="status">Refreshing data…</span>}
          </h3>}
          {isGeneric && isRefreshingInvoices && (
            <span className="pickup-module-refresh-status" role="status">Refreshing data…</span>
          )}
          {invoiceRefreshError && !isRefreshingInvoices && (
            <span className="pickup-module-refresh-status" role="status">Could not refresh invoices. Showing the last loaded data.</span>
          )}
          <div className="invoice-ledger-heading-actions">
            {!isGeneric && invoiceSearchControl}
          </div>
        </div>
        )}

        {isLoadingInvoices ? (
          <div className="invoice-ledger-loading" role="status">
            Loading billing data…
          </div>
        ) : invoices.length === 0 && dateRange === "ALL" ? (
          <div
            style={{
              textAlign: "center",
              padding: "2.5rem 1.5rem",
              background: "var(--subtle-bg-2)",
              border: "1px dashed var(--border-color)",
              borderRadius: "8px",
            }}
          >
            <Receipt
              size={48}
              style={{
                opacity: 0.2,
                margin: "0 auto 1rem",
                color: "var(--accent-color)",
              }}
            />
            <p style={{ color: "var(--text-secondary)" }}>
              No invoices yet. Create one to get started.
            </p>
          </div>
        ) : (
          <>
            <div className="invoice-table-scroll">
              <TopScrollSync
                hideTopBar
                verticalOverflow={isGeneric ? "auto" : "visible"}
                scrollWidth={`${isWellness ? WELLNESS_INVOICE_TABLE_MIN_WIDTH : isGeneric ? genericInvoiceTableMinWidth : INVOICE_TABLE_MIN_WIDTH}px`}
              >
              {/* #243: table-layout fixed + per-column widths so the Contact
                  cell can no longer expand past its allotted space and bleed
                  on top of the sticky Actions column. The Contact cell itself
                  also truncates with ellipsis (see <td> below). */}
              <table
                className="stable-table"
                data-wellness-invoice={isWellness ? "true" : undefined}
                style={{
                  width: "100%",
                  minWidth: `${isWellness ? WELLNESS_INVOICE_TABLE_MIN_WIDTH : isGeneric ? genericInvoiceTableMinWidth : INVOICE_TABLE_MIN_WIDTH}px`,
                  borderCollapse: "collapse",
                  fontSize: "0.875rem",
                  tableLayout: "fixed",
                }}
                role="table"
                aria-label="Invoices table"
                onMouseDown={handleInvoiceTableMouseDown}
              >
                <colgroup>
                  {isGeneric ? genericInvoiceColumnWidths.map((width, index) => <col key={GENERIC_INVOICE_COLUMNS[index].key} style={{ width: `${width}px` }} />) : <col style={{ width: isWellness ? "180px" : "160px" }} />}
                  {!isGeneric && <>
                    {isWellness && <col style={{ width: "190px" }} />}
                    {isWellness && <col style={{ width: WELLNESS_INVOICE_PRODUCTS_COLUMN_WIDTH }} />}
                    {isWellness && <col style={{ width: WELLNESS_INVOICE_QTY_COLUMN_WIDTH }} />}
                    <col style={{ width: isWellness ? "105px" : "100px" }} />
                    {isWellness && <col style={{ width: "125px" }} />}
                    <col style={{ width: isWellness ? "100px" : "90px" }} />
                    <col style={{ width: isWellness ? "105px" : "100px" }} />
                    <col style={{ width: isWellness ? "105px" : "100px" }} />
                    {!isWellness && <col style={{ width: "160px" }} />}
                    <col style={{ width: isWellness ? "250px" : "220px" }} />
                  </>}
                </colgroup>
                <thead className="invoice-table-header">
                  <tr
                    style={{
                      borderBottom: "1px solid var(--border-color)",
                      textAlign: "left",
                    }}
                  >
                    {isGeneric && <th style={{ padding: "0.65rem 0.4rem", color: "var(--text-secondary)", fontWeight: "600", fontSize: "0.75rem", textTransform: "uppercase", letterSpacing: "0.05em", textAlign: "center", cursor: "col-resize" }}>#</th>}
                    <th
                      style={{
                        padding: "0.65rem 0.4rem",
                        color: "var(--text-secondary)",
                        fontWeight: "600",
                        fontSize: "0.75rem",
                        textTransform: "uppercase",
                        letterSpacing: "0.05em",
                      }}
                    >
                      Invoice #
                    </th>
                    {isWellness && (
                      <>
                        <th
                          style={{
                            padding: "0.65rem 0.4rem",
                            color: "var(--text-secondary)",
                            fontWeight: "600",
                            fontSize: "0.75rem",
                            textTransform: "uppercase",
                            letterSpacing: "0.05em",
                          }}
                        >
                          Customer / Patient
                        </th>
                        <th
                          style={{
                            padding: "0.65rem 0.4rem",
                            color: "var(--text-secondary)",
                            fontWeight: "600",
                            fontSize: "0.75rem",
                            textTransform: "uppercase",
                            letterSpacing: "0.05em",
                          }}
                        >
                          Invoice Items
                        </th>
                        <th
                          style={{
                            padding: "0.65rem 0.4rem",
                            color: "var(--text-secondary)",
                            fontWeight: "600",
                            fontSize: "0.75rem",
                            textTransform: "uppercase",
                            letterSpacing: "0.05em",
                          }}
                        >
                          Qty
                        </th>
                      </>
                    )}
                    <th
                      style={{
                        padding: "0.65rem 0.4rem",
                        color: "var(--text-secondary)",
                        fontWeight: "600",
                        fontSize: "0.75rem",
                        textTransform: "uppercase",
                        letterSpacing: "0.05em",
                      }}
                    >
                      {isGeneric ? (
                        <InvoiceHeaderFilter
                          label="Amount"
                          filterKey="amount"
                          activeFilter={activeColumnFilter}
                          hasValue={columnFilters.currency !== "ALL"}
                          onToggle={setActiveColumnFilter}
                        >
                          <select
                            value={columnFilters.currency}
                            onChange={(event) => {
                              setColumnFilters((current) => ({ ...current, currency: event.target.value }));
                            }}
                            aria-label="Filter by currency"
                            autoFocus
                          >
                            <option value="ALL">Original currency</option>
                            {[...new Set([
                              tenant?.defaultCurrency || "USD",
                              ...availableCurrencies.map((row) => row.code),
                            ])].map((currency) => (
                              <option key={currency} value={currency}>{currency}</option>
                            ))}
                          </select>
                        </InvoiceHeaderFilter>
                      ) : "Amount"}
                    </th>
                    {isWellness && (
                      <th
                        style={{
                          padding: "0.65rem 0.4rem",
                          color: "var(--text-secondary)",
                          fontWeight: "600",
                          fontSize: "0.75rem",
                          textTransform: "uppercase",
                          letterSpacing: "0.05em",
                        }}
                      >
                        Payment Mode
                      </th>
                    )}
                    <th
                      style={{
                        padding: "0.65rem 0.4rem",
                        color: "var(--text-secondary)",
                        fontWeight: "600",
                        fontSize: "0.75rem",
                        textTransform: "uppercase",
                        letterSpacing: "0.05em",
                      }}
                    >
                      {isGeneric ? (
                        <InvoiceHeaderFilter
                          label="Status"
                          filterKey="status"
                          activeFilter={activeColumnFilter}
                          hasValue={columnFilters.status !== "ALL"}
                          onToggle={setActiveColumnFilter}
                        >
                          <select
                            value={columnFilters.status}
                            onChange={(event) => setColumnFilters((current) => ({ ...current, status: event.target.value }))}
                            aria-label="Filter table by status"
                            autoFocus
                          >
                            <option value="ALL">All statuses</option>
                            <option value="PAID">Paid</option>
                            <option value="UNPAID">Unpaid</option>
                            <option value="PARTIAL">Partially paid</option>
                            <option value="OVERDUE">Overdue</option>
                            <option value="VOIDED">Voided</option>
                          </select>
                        </InvoiceHeaderFilter>
                      ) : "Status"}
                    </th>
                    <th
                      style={{
                        padding: "0.65rem 0.4rem",
                        color: "var(--text-secondary)",
                        fontWeight: "600",
                        fontSize: "0.75rem",
                        textTransform: "uppercase",
                        letterSpacing: "0.05em",
                      }}
                    >
                      {isGeneric ? (
                        <InvoiceHeaderFilter
                          label="Due date"
                          filterKey="dueDate"
                          activeFilter={activeColumnFilter}
                          hasValue={columnFilters.dueDatePreset !== "ALL"}
                          onToggle={setActiveColumnFilter}
                        >
                          <select
                            value={columnFilters.dueDatePreset}
                            onChange={(event) => setColumnFilters((current) => ({ ...current, dueDatePreset: event.target.value }))}
                            aria-label="Filter by due date range"
                            autoFocus
                          >
                            {DATE_RANGE_PRESETS.map((preset) => (
                              <option key={preset.value} value={preset.value}>{preset.label}</option>
                            ))}
                          </select>
                          {columnFilters.dueDatePreset === "CUSTOM" && (
                            <div className="invoice-header-custom-range">
                              <label>From<input type="date" value={columnFilters.dueDateFrom} onClick={openNativeDatePicker} onChange={(event) => setColumnFilters((current) => ({ ...current, dueDateFrom: event.target.value }))} aria-label="Filter due date from" /></label>
                              <label>To<input type="date" value={columnFilters.dueDateTo} min={columnFilters.dueDateFrom || undefined} onClick={openNativeDatePicker} onChange={(event) => setColumnFilters((current) => ({ ...current, dueDateTo: event.target.value }))} aria-label="Filter due date to" /></label>
                            </div>
                          )}
                        </InvoiceHeaderFilter>
                      ) : "Due Date"}
                    </th>
                    <th
                      style={{
                        padding: "0.65rem 0.4rem",
                        color: "var(--text-secondary)",
                        fontWeight: "600",
                        fontSize: "0.75rem",
                        textTransform: "uppercase",
                        letterSpacing: "0.05em",
                      }}
                    >
                      {isGeneric ? (
                        <InvoiceHeaderFilter
                          label="Issued"
                          filterKey="issuedDate"
                          activeFilter={activeColumnFilter}
                          hasValue={columnFilters.issuedDatePreset !== "ALL"}
                          onToggle={setActiveColumnFilter}
                        >
                          <select
                            value={columnFilters.issuedDatePreset}
                            onChange={(event) => setColumnFilters((current) => ({ ...current, issuedDatePreset: event.target.value }))}
                            aria-label="Filter by issued date range"
                            autoFocus
                          >
                            {DATE_RANGE_PRESETS.map((preset) => (
                              <option key={preset.value} value={preset.value}>{preset.label}</option>
                            ))}
                          </select>
                          {columnFilters.issuedDatePreset === "CUSTOM" && (
                            <div className="invoice-header-custom-range">
                              <label>From<input type="date" value={columnFilters.issuedDateFrom} onClick={openNativeDatePicker} onChange={(event) => setColumnFilters((current) => ({ ...current, issuedDateFrom: event.target.value }))} aria-label="Filter issued date from" /></label>
                              <label>To<input type="date" value={columnFilters.issuedDateTo} min={columnFilters.issuedDateFrom || undefined} onClick={openNativeDatePicker} onChange={(event) => setColumnFilters((current) => ({ ...current, issuedDateTo: event.target.value }))} aria-label="Filter issued date to" /></label>
                            </div>
                          )}
                        </InvoiceHeaderFilter>
                      ) : "Issued"}
                    </th>
                    {!isWellness && <th
                      style={{
                        padding: "0.65rem 0.4rem",
                        color: "var(--text-secondary)",
                        fontWeight: "600",
                        fontSize: "0.75rem",
                        textTransform: "uppercase",
                        letterSpacing: "0.05em",
                      }}
                    >
                      {isGeneric ? (
                        <InvoiceHeaderFilter
                          label={invoicePartyLabel}
                          filterKey="contact"
                          activeFilter={activeColumnFilter}
                          hasValue={Boolean(columnFilters.contact)}
                          onToggle={setActiveColumnFilter}
                        >
                          <input
                            value={columnFilters.contact}
                            onChange={(event) => setColumnFilters((current) => ({ ...current, contact: event.target.value }))}
                            placeholder={`Search ${invoicePartyLabel.toLowerCase()}`}
                            aria-label={`Filter by ${invoicePartyLabel.toLowerCase()}`}
                            autoFocus
                          />
                        </InvoiceHeaderFilter>
                      ) : "Contact"}
                    </th>}
                    {/* #119 polish: sticky right-edge so action buttons are always
                        visible regardless of horizontal scroll position. */}
                    <th
                      className="invoice-actions-cell"
                      style={{
                        padding: "0.65rem 0.4rem",
                        color: "var(--text-secondary)",
                        fontWeight: "600",
                        fontSize: "0.75rem",
                        textTransform: "uppercase",
                        letterSpacing: "0.05em",
                        textAlign: "left",
                      }}
                    >
                      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: "0.5rem" }}>
                        <span>Actions</span>
                        {isGeneric && hasAnyInvoiceFilter && (
                          <button
                            type="button"
                            className="btn-secondary invoice-ledger-clear-filters"
                            onClick={() => {
                              setStatusFilter("ALL");
                              setSummaryFilter("ALL");
                              setDateRange("ALL");
                              setCustomFrom("");
                              setCustomTo("");
                              setInvoiceSearch("");
                              setColumnFilters(EMPTY_INVOICE_COLUMN_FILTERS);
                              setActiveColumnFilter(null);
                            }}
                          >
                            <X size={14} aria-hidden="true" />
                            Clear filters
                          </button>
                        )}
                      </div>
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {visibleInvoices.length === 0 && (
                    <tr>
                      <td colSpan={isWellness ? 10 : isGeneric ? 8 : 7} className="invoice-filter-empty-cell">
                        <Filter size={28} aria-hidden="true" />
                        <span>
                          {hasReportInvoiceFilter
                            ? "No invoices from this report drill-down are available."
                            : "No invoices match the selected filters."}
                        </span>
                      </td>
                    </tr>
                  )}
                  {visibleInvoices.map((inv, index) => {
                    const wellnessLineItems = getInvoiceLineItems(inv);
                    const importedPaymentBreakdown = getImportedInvoicePaymentBreakdown(inv);
                    const plotDetails = isGeneric ? getPlotInvoiceDetails(inv) : null;
                    const issuedDateIsDateOnly = typeof inv.issuedDate === "string"
                      && (/^\d{4}-\d{2}-\d{2}$/.test(inv.issuedDate) || /T00:00:00(?:\.000)?Z$/.test(inv.issuedDate));
                    const isPlotInvoice = Boolean(plotDetails) || /^PLOT-/i.test(inv.invoiceNum || "");
                    const displayInvoiceNum = isPlotInvoice
                      ? getPlotInvoiceDisplayNumber(inv, plotDetails)
                      : inv.invoiceNum;
                    const customerName = inv.customerName || inv.contact?.name || "No customer data";
                    const customerContact = inv.customerPhone || inv.customerEmail || "";
                    const amountPaid = Number(inv.amountPaid || 0);
                    const balanceDue = Number(inv.balance ?? inv.amount ?? 0);
                    const invoiceCurrency = inv.currency || invoiceDisplayCurrency || tenant?.defaultCurrency || "USD";
                    const displayAmount = convertLedgerAmount(inv.amount, invoiceCurrency);
                    const displayAmountPaid = convertLedgerAmount(amountPaid, invoiceCurrency);
                    const displayBalanceDue = convertLedgerAmount(balanceDue, invoiceCurrency);
                    const isPartiallyPaid = (isGeneric || isWellness)
                      && inv.status === "UNPAID"
                      && amountPaid > 0
                      && balanceDue > 0;
                    return (
                    <tr
                      key={inv.id}
                      style={{
                        borderBottom: "1px solid var(--border-color)",
                        transition: "background 0.15s",
                      }}
                      onMouseOver={isGeneric ? undefined : (e) =>
                        (e.currentTarget.style.background = "var(--hover-bg)")
                      }
                      onMouseOut={isGeneric ? undefined : (e) =>
                        (e.currentTarget.style.background = "transparent")
                      }
                    >
                      {isGeneric && <td style={{ padding: "0.75rem 0.4rem", color: "var(--text-secondary)", fontWeight: "600", textAlign: "center" }}>{index + 1}</td>}
                      <td
                        style={{
                          padding: "0.75rem 0.4rem",
                          fontWeight: "600",
                          letterSpacing: "0.03em",
                        }}
                      >
                        <span
                          className={isPlotInvoice ? "plot-invoice-number" : undefined}
                          title={isPlotInvoice && displayInvoiceNum !== inv.invoiceNum
                            ? `Stored invoice ID: ${inv.invoiceNum}`
                            : undefined}
                        >
                          {displayInvoiceNum}
                        </span>
                      </td>
                      {isWellness && (
                        <td
                          style={{
                            padding: "0.75rem 0.4rem",
                            color: "var(--text-secondary)",
                            whiteSpace: "nowrap",
                            overflow: "hidden",
                            textOverflow: "ellipsis",
                          }}
                          title={[customerName, customerContact].filter(Boolean).join(" · ")}
                        >
                          <div style={{ fontWeight: 600, overflow: "hidden", textOverflow: "ellipsis" }}>
                            {customerName}
                          </div>
                          {customerContact && (
                            <div style={{ fontSize: "0.72rem", marginTop: "0.2rem", overflow: "hidden", textOverflow: "ellipsis" }}>
                              {customerContact}
                            </div>
                          )}
                        </td>
                      )}
                      {isWellness && (
                        <td
                          style={{
                            padding: "0.75rem 0.4rem",
                            color: "var(--text-secondary)",
                            overflow: "hidden",
                            textOverflow: "ellipsis",
                          }}
                          title={wellnessLineItems.map((item) => item.name).filter(Boolean).join(", ") || "No line items"}
                        >
                          {wellnessLineItems.length > 0 ? (
                            wellnessLineItems.map((item, index) => (
                              <div key={`${item.type || "item"}-${item.itemId || index}`} style={{ overflow: "hidden", textOverflow: "ellipsis" }}>
                                {item.name || "Unnamed inventory item"}
                                <span style={{ fontSize: "0.7rem", marginLeft: "0.35rem" }}>
                                  ({invoiceLineTypeLabel(item.type)})
                                </span>
                              </div>
                            ))
                          ) : (
                            "No invoice items"
                          )}
                        </td>
                      )}
                      {isWellness && (
                        <td
                          className="invoice-quantity-cell"
                          style={{
                            padding: "0.75rem 0.4rem",
                            color: "var(--text-secondary)",
                            whiteSpace: "normal",
                            overflow: "visible",
                            overflowWrap: "anywhere",
                          }}
                        >
                          {wellnessLineItems.length > 0 ? (
                            wellnessLineItems.map((item, index) => (
                              <div key={`${item.type || "item"}-qty-${item.itemId || index}`}>
                                {formatInvoiceQuantity(item)}
                              </div>
                            ))
                          ) : (
                            "No quantity recorded"
                          )}
                        </td>
                      )}
                      <td style={{ padding: "0.75rem 0.4rem" }}>
                        <span
                          style={{
                            color: "var(--success-color)",
                            fontWeight: 600,
                          }}
                        >
                          {formatCurrency(displayAmount.amount, displayAmount.currency)}
                        </span>
                        {isPartiallyPaid && (
                          <div
                            data-testid={`invoice-payment-progress-${inv.id}`}
                            style={{ marginTop: "0.2rem", fontSize: "0.68rem", lineHeight: 1.35, color: "var(--text-secondary)" }}
                          >
                            <div>Paid {formatCurrency(displayAmountPaid.amount, displayAmountPaid.currency)}</div>
                            <div>Balance {formatCurrency(displayBalanceDue.amount, displayBalanceDue.currency)}</div>
                          </div>
                        )}
                        {inv.status === "PAID" && inv.receivedPayments?.some((payment) => payment.currency !== (inv.currency || invoiceDisplayCurrency || tenant?.defaultCurrency || "USD")) && (
                          <div style={{ marginTop: 3, color: "var(--text-secondary)", fontSize: "0.72rem" }}>
                            Received: {inv.receivedPayments.map((payment) => {
                              const converted = convertLedgerAmount(payment.amount, payment.currency || invoiceCurrency);
                              return formatCurrency(converted.amount, converted.currency);
                            }).join(" · ")}
                          </div>
                        )}
                      </td>
                      {isWellness && (
                        <td style={{ padding: "0.75rem 0.4rem", color: "var(--text-secondary)", whiteSpace: "normal", overflowWrap: "anywhere" }}>
                          <div>{importedPaymentBreakdown.length > 0 ? "Mixed payment" : formatPaymentMode(inv.paymentMode, inv.amount)}</div>
                          {importedPaymentBreakdown.length > 0 && (
                            <div
                              title={importedPaymentBreakdown.map((item) => `${item.mode}: ${formatCurrency(item.amount, invoiceCurrency)}`).join("\n")}
                              style={{ maxWidth: 210, marginTop: "0.2rem", fontSize: "0.68rem", lineHeight: 1.3, display: "flex", flexDirection: "column", alignItems: "flex-start" }}
                            >
                              {importedPaymentBreakdown.map((item) => (
                                <div key={item.mode}>
                                  {item.mode}: {formatCurrency(item.amount, invoiceCurrency)}
                                </div>
                              ))}
                            </div>
                          )}
                        </td>
                      )}
                      <td style={{ padding: "0.75rem 0.4rem" }}>
                        <StatusBadge
                          status={inv.status}
                          borderless={isWellness}
                          label={isPartiallyPaid ? "Partially paid" : null}
                        />
                      </td>
                      <td
                        style={{
                          padding: "0.75rem 0.4rem",
                          color: "var(--text-secondary)",
                        }}
                      >
                        {isWellness ? (
                          inv.dueDate ? formatDate(inv.dueDate) : "No due date"
                        ) : (
                          <span
                            style={{
                              display: "flex",
                              alignItems: "center",
                              gap: "0.25rem",
                            }}
                          >
                            <Clock size={13} />
                            {formatDate(inv.dueDate)}
                          </span>
                        )}
                      </td>
                      <td
                        style={{
                          padding: "0.75rem 0.4rem",
                          color: "var(--text-secondary)",
                        }}
                      >
                        {/* #111: Invoice schema uses issuedDate, not createdAt. */}
                        {inv.issuedDate ? (isGeneric && !issuedDateIsDateOnly ? formatGenericCrmDateTime(inv.issuedDate, tenant?.timezone) : formatDate(inv.issuedDate)) : "No issue date"}
                      </td>
                      {!isWellness && <td
                        style={{
                          padding: "0.75rem 0.4rem",
                          color: "var(--text-secondary)",
                          whiteSpace: "nowrap",
                          overflow: "hidden",
                          textOverflow: "ellipsis",
                        }}
                         title={customerName}
                       >
                         {customerName}
                        {isTravel &&
                          (inv.subBrand || inv.contact?.subBrand) && (
                            <span
                              style={{
                                display: "inline-block",
                                marginLeft: 8,
                                padding: "1px 7px",
                                borderRadius: 999,
                                fontSize: "0.65rem",
                                fontWeight: 700,
                                textTransform: "uppercase",
                                letterSpacing: 0.3,
                                background: "rgba(79,70,229,0.16)",
                                color: "#818cf8",
                                verticalAlign: "middle",
                              }}
                            >
                              {subBrandShortLabel(
                                inv.subBrand || inv.contact?.subBrand,
                              )}
                            </span>
                          )}
                      </td>}
                      <td
                        className={`invoice-actions-cell${openActionMenuId === inv.id ? " invoice-actions-cell--menu-open" : ""}`}
                        style={{
                          padding: "0.75rem 0.4rem",
                          textAlign: "left",
                        }}
                      >
                        <div
                          className="invoice-actions-toolbar"
                          data-invoice-action-menu={String(inv.id)}
                        >
                          <button
                            type="button"
                            className="invoice-action-button invoice-action-button--view"
                            onClick={() => {
                              setOpenActionMenuId(null);
                              viewInvoicePdf(inv.id, displayInvoiceNum);
                            }}
                            aria-label={`View invoice ${inv.invoiceNum}`}
                          >
                            <Eye size={15} aria-hidden="true" />
                            <span>View</span>
                          </button>
                          <span
                            className="invoice-action-divider"
                            aria-hidden="true"
                          />
                          <div className="invoice-more-action">
                            <button
                              ref={openActionMenuId === inv.id ? actionMenuButtonRef : null}
                              type="button"
                              className="invoice-action-button invoice-action-button--more"
                              onClick={() => {
                                setActionMenuPosition(null);
                                setOpenActionMenuId((current) =>
                                  current === inv.id ? null : inv.id,
                                );
                              }}
                              aria-haspopup="menu"
                              aria-expanded={openActionMenuId === inv.id}
                              aria-controls={`invoice-actions-menu-${inv.id}`}
                              aria-label={`More actions for invoice ${inv.invoiceNum}`}
                            >
                              <span>More</span>
                              <ChevronDown size={14} aria-hidden="true" />
                            </button>
                            {openActionMenuId === inv.id && createPortal(
                              <div
                                ref={actionMenuRef}
                                id={`invoice-actions-menu-${inv.id}`}
                                className="invoice-actions-menu"
                                role="menu"
                                aria-label={`Actions for invoice ${inv.invoiceNum}`}
                                style={actionMenuPosition || { visibility: "hidden" }}
                              >
                                {inv.status !== "PAID" && inv.status !== "VOIDED" && (
                                  <>
                                    <button
                                      type="button"
                                      className="invoice-action-menu-item"
                                      role="menuitem"
                                      onClick={() => {
                                        setOpenActionMenuId(null);
                                        generatePaymentLink(inv);
                                      }}
                                      aria-label={`Generate payment link for invoice ${inv.invoiceNum}`}
                                    >
                                      <Link2 size={16} aria-hidden="true" />
                                      <span>Generate Payment Link</span>
                                    </button>
                                    <button
                                      type="button"
                                      className="invoice-action-menu-item"
                                      role="menuitem"
                                      onClick={() => {
                                        setOpenActionMenuId(null);
                                        markPaid(inv.id);
                                      }}
                                      aria-label={`Mark invoice ${inv.invoiceNum} as paid`}
                                    >
                                      <CheckCircle2 size={16} aria-hidden="true" />
                                      <span>Mark as Paid</span>
                                    </button>
                                  </>
                                )}
                                <button
                                  type="button"
                                  className="invoice-action-menu-item"
                                  role="menuitem"
                                  onClick={() => {
                                    setOpenActionMenuId(null);
                                    downloadPdf(inv.id, inv.invoiceNum);
                                  }}
                                  aria-label={`Download PDF for invoice ${inv.invoiceNum}`}
                                >
                                  <Download size={16} aria-hidden="true" />
                                  <span>Download PDF</span>
                                </button>
                                {inv.status !== "VOIDED" && !isPlotInvoice && (
                                  <>
                                    <button
                                      type="button"
                                      className="invoice-action-menu-item invoice-action-menu-item--danger"
                                      role="menuitem"
                                      onClick={() => {
                                        setOpenActionMenuId(null);
                                        voidInvoice(inv);
                                      }}
                                      aria-label={`Void invoice ${inv.invoiceNum}`}
                                    >
                                      <Trash2 size={16} aria-hidden="true" />
                                      <span>Mark as Void</span>
                                    </button>
                                    <button
                                      type="button"
                                      className="invoice-action-menu-item"
                                      role="menuitem"
                                      onClick={() => {
                                        setOpenActionMenuId(null);
                                        setRecurInvoice(inv);
                                        setRecurFreq(inv.recurFrequency || "monthly");
                                      }}
                                    >
                                      <RefreshCw size={16} aria-hidden="true" />
                                      <span>
                                        {inv.isRecurring
                                          ? `Recurring: ${inv.recurFrequency}`
                                          : "Create Recurring"}
                                      </span>
                                    </button>
                                  </>
                                )}
                              </div>,
                              document.body,
                            )}
                          </div>
                          {/* #304: a voided invoice should never offer recurring
                              billing — the user already cancelled it, and
                              activating recurrence on a voided row would silently
                              auto-generate live invoices from a cancelled
                              template. Hide the button entirely for VOIDED. */}
                        </div>
                      </td>
                    </tr>
                    );
                  })}
                </tbody>
              </table>
              </TopScrollSync>
            </div>
            <InvoicePagination
              page={currentInvoicePage}
              pageSize={invoicePageSize}
              pageSizeSelection={invoicePageSizeSelection}
              customPageSize={customInvoicePageSize}
              total={filteredInvoices.length}
              onPageChange={(nextPage) => {
                setInvoicePage(Math.min(Math.max(nextPage, 1), invoiceTotalPages));
              }}
              onPageSizeSelectionChange={(selection) => {
                setInvoicePageSizeSelection(selection);
                if (selection === "custom") {
                  setCustomInvoicePageSize(String(invoicePageSize));
                } else {
                  setInvoicePageSize(Number(selection));
                }
                setInvoicePage(1);
              }}
              onCustomPageSizeChange={(value) => {
                const nextValue = value.replace(/\D/g, "");
                setCustomInvoicePageSize(nextValue);
                const nextPageSize = Number(nextValue);
                if (Number.isInteger(nextPageSize) && nextPageSize > 0) {
                  setInvoicePageSize(nextPageSize);
                }
                setInvoicePage(1);
              }}
            />
          </>
        )}
      </div>

      {/* #124: Recur modal — replaces the old prompt(). */}
      {recurInvoice && (
        <div
          className={isGeneric ? "invoice-recurring-backdrop--generic" : undefined}
          onClick={() => setRecurInvoice(null)}
          style={{
            position: "fixed",
            inset: 0,
            background: "rgba(0,0,0,0.5)",
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            zIndex: 1000,
          }}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className={`card${isGeneric ? " invoice-recurring-modal--generic" : ""}`}
            style={{
              background: "var(--surface-color)",
              color: "var(--text-primary)",
              padding: "1.5rem",
              borderRadius: "12px",
              minWidth: "380px",
              maxWidth: "460px",
              border: "1px solid var(--border-color)",
              backdropFilter: "blur(12px)",
            }}
          >
            <h3
              style={{
                fontSize: "1.1rem",
                fontWeight: 600,
                marginBottom: "0.5rem",
              }}
            >
              {recurInvoice.isRecurring
                ? "Stop recurring billing"
                : "Set up recurring billing"}
            </h3>
            <p
              style={{
                color: "var(--text-secondary)",
                fontSize: "0.85rem",
                marginBottom: "1rem",
              }}
            >
              Invoice {recurInvoice.invoiceNum} ·{" "}
              {formatCurrency(recurInvoice.amount, recurInvoice.currency || invoiceDisplayCurrency || tenant?.defaultCurrency || "USD")}
            </p>

            {recurInvoice.isRecurring ? (
              <p style={{ fontSize: "0.85rem", marginBottom: "1.25rem" }}>
                This invoice currently recurs{" "}
                <strong>{recurInvoice.recurFrequency}</strong>. Stopping it will
                prevent any further auto-generated invoices.
              </p>
            ) : (
              <>
                <label
                  style={{
                    display: "block",
                    fontSize: "0.75rem",
                    color: "var(--text-secondary)",
                    textTransform: "uppercase",
                    letterSpacing: "0.05em",
                    marginBottom: "0.25rem",
                  }}
                >
                  Frequency
                </label>
                <select
                  value={recurFreq}
                  onChange={(e) => setRecurFreq(e.target.value)}
                  className="input-field"
                  style={{
                    width: "100%",
                    padding: "0.55rem",
                    marginBottom: "1rem",
                  }}
                >
                  <option value="monthly">Monthly</option>
                  <option value="quarterly">Quarterly</option>
                  <option value="yearly">Yearly</option>
                </select>
                <p
                  style={{
                    fontSize: "0.75rem",
                    color: "var(--text-secondary)",
                    marginBottom: "1rem",
                  }}
                >
                  A new invoice will be auto-generated every{" "}
                  {recurFreq.replace("ly", "")} starting from this invoice due
                  date.
                </p>
              </>
            )}

            <div
              style={{
                display: "flex",
                justifyContent: "flex-end",
                gap: "0.5rem",
              }}
            >
              <button
                onClick={() => setRecurInvoice(null)}
                style={{
                  padding: "0.5rem 1rem",
                  background: "transparent",
                  border: "1px solid var(--border-color)",
                  color: "var(--text-primary)",
                  borderRadius: "6px",
                  cursor: "pointer",
                }}
              >
                Cancel
              </button>
              <button
                onClick={async () => {
                  const isStopping = recurInvoice.isRecurring;
                  try {
                    await fetchApi(
                      `/api/billing/${recurInvoice.id}/recurring`,
                      {
                        method: "PUT",
                        headers: { "Content-Type": "application/json" },
                        body: JSON.stringify({
                          isRecurring: !isStopping,
                          recurFrequency: isStopping ? null : recurFreq,
                        }),
                      },
                    );
                    setRecurInvoice(null);
                    loadData();
                  } catch (err) {
                    notify.error(
                      `Failed to ${isStopping ? "stop" : "activate"} recurring billing: ${err.message || err}`,
                    );
                  }
                }}
                style={{
                  padding: "0.5rem 1rem",
                  background: recurInvoice.isRecurring
                    ? "#ef4444"
                    : "var(--accent-color)",
                  color: "#fff",
                  border: "none",
                  borderRadius: "6px",
                  cursor: "pointer",
                  fontWeight: 500,
                }}
              >
                {recurInvoice.isRecurring
                  ? "Stop recurring"
                  : `Activate ${recurFreq}`}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Invoice preview */}
      {pdfPreview && (
        <div
          onClick={() => setPdfPreview(null)}
          style={{
            position: "fixed",
            inset: 0,
            zIndex: 1000,
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            padding: "1.5rem",
            background: "rgba(15, 23, 42, 0.55)",
          }}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className={`card${isGeneric ? " invoice-pdf-preview--generic" : ""}`}
            role="dialog"
            aria-modal="true"
            aria-label={`Invoice preview ${pdfPreview.invoiceNum}`}
            style={{
              display: "flex",
              flexDirection: "column",
              width: "min(1180px, 100%)",
              height: "min(94vh, 1040px)",
              overflow: "hidden",
              padding: 0,
              background: "var(--surface-color)",
              border: "1px solid var(--border-color)",
              boxShadow: "0 24px 70px rgba(15, 23, 42, 0.28)",
            }}
          >
            <div
              className="invoice-pdf-preview__toolbar"
              style={{
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
                gap: "1.25rem",
                flexWrap: "wrap",
                padding: "0.8rem 1.1rem",
                borderBottom: "1px solid var(--border-color)",
                background: "var(--surface-color)",
              }}
            >
              <div style={{ display: "flex", alignItems: "center", gap: "0.8rem", minWidth: 0 }}>
                <span
                  aria-hidden="true"
                  style={{
                    display: "inline-flex",
                    alignItems: "center",
                    justifyContent: "center",
                    width: "2.65rem",
                    height: "2.65rem",
                    flex: "0 0 auto",
                    borderRadius: "12px",
                    color: "var(--primary-color, var(--accent-color))",
                    background: "color-mix(in srgb, var(--primary-color, var(--accent-color)) 12%, transparent)",
                  }}
                >
                  <Receipt size={20} />
                </span>
                <div style={{ minWidth: 0 }}>
                  <div style={{ color: "var(--text-secondary)", fontSize: "0.72rem", fontWeight: 700, letterSpacing: "0.08em", textTransform: "uppercase" }}>
                    Invoice PDF
                  </div>
                  <strong style={{ display: "block", color: "var(--text-primary)", fontSize: "1rem", overflowWrap: "anywhere" }}>
                    {pdfPreview.invoiceNum}
                  </strong>
                </div>
              </div>
              <div style={{ display: "flex", alignItems: "center", gap: "0.55rem", marginLeft: "auto" }}>
                <a
                  href={pdfPreview.url}
                  download={`${pdfPreview.invoiceNum || "invoice"}.pdf`}
                  aria-label={`Download invoice ${pdfPreview.invoiceNum}`}
                  style={{
                    display: "inline-flex",
                    alignItems: "center",
                    justifyContent: "center",
                    gap: "0.45rem",
                    minHeight: "2.35rem",
                    padding: "0.4rem 0.75rem",
                    border: "1px solid var(--border-color)",
                    borderRadius: "9px",
                    background: "var(--surface-color)",
                    color: "var(--text-primary)",
                    textDecoration: "none",
                    fontSize: "0.84rem",
                    fontWeight: 600,
                  }}
                >
                  <Download size={15} />
                  <span>Download PDF</span>
                </a>
                <button
                  type="button"
                  onClick={() => setPdfPreview(null)}
                  aria-label="Close invoice preview"
                  style={{
                    display: "inline-flex",
                    alignItems: "center",
                    justifyContent: "center",
                    width: "2.35rem",
                    height: "2.35rem",
                    padding: 0,
                    border: "1px solid var(--border-color)",
                    borderRadius: "9px",
                    background: "transparent",
                    color: "var(--text-secondary)",
                    cursor: "pointer",
                  }}
                >
                  <X size={17} />
                </button>
              </div>
            </div>
            <iframe
              src={pdfPreview.url}
              title={`Invoice preview ${pdfPreview.invoiceNum}`}
              style={{
                width: "100%",
                flex: 1,
                minHeight: 0,
                border: 0,
                background: "#fff",
              }}
            />
          </div>
        </div>
      )}

      {/* Payment Link Modal */}
      {linkModal && (
        <div
          onClick={() => setLinkModal(null)}
          style={{
            position: "fixed",
            inset: 0,
            background: "rgba(0,0,0,0.5)",
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            zIndex: 1000,
          }}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="card"
            style={{
              background: "var(--surface-color)",
              color: "var(--text-primary)",
              padding: "2rem",
              borderRadius: "12px",
              minWidth: "420px",
              maxWidth: "520px",
              border: "1px solid var(--border-color)",
              backdropFilter: "blur(12px)",
            }}
          >
            <div
              style={{
                display: "flex",
                justifyContent: "space-between",
                alignItems: "center",
                marginBottom: "1.25rem",
              }}
            >
              <h3
                style={{
                  fontSize: "1.1rem",
                  fontWeight: 600,
                  margin: 0,
                  display: "flex",
                  alignItems: "center",
                  gap: "0.5rem",
                }}
              >
                <CreditCard size={18} /> Payment Link
              </h3>
              <button
                onClick={() => setLinkModal(null)}
                aria-label="Close payment dialog"
                style={{
                  background: "none",
                  border: "none",
                  cursor: "pointer",
                  color: "var(--text-secondary)",
                }}
              >
                <X size={18} />
              </button>
            </div>
            <p
              style={{
                fontSize: "0.85rem",
                color: "var(--text-secondary)",
                marginBottom: "1rem",
              }}
            >
              Share this link with{" "}
              <strong>{linkModal.inv.contact?.name || "the customer"}</strong>{" "}
              to collect payment for invoice{" "}
              <strong>{linkModal.inv.invoiceNum}</strong> (
              {formatCurrency(linkModal.inv.amount, linkModal.inv.currency || invoiceDisplayCurrency || tenant?.defaultCurrency || "USD")}).
            </p>
            <div
              style={{
                display: "flex",
                gap: "0.5rem",
                alignItems: "center",
                background: "var(--subtle-bg-2)",
                border: "1px solid var(--border-color)",
                borderRadius: "8px",
                padding: "0.6rem 0.75rem",
              }}
            >
              <span
                style={{
                  flex: 1,
                  fontSize: "0.82rem",
                  overflow: "hidden",
                  textOverflow: "ellipsis",
                  whiteSpace: "nowrap",
                  color: "var(--text-primary)",
                }}
              >
                {linkModal.url}
              </span>
              <button
                onClick={async () => {
                  await navigator.clipboard.writeText(linkModal.url);
                  setLinkCopied(true);
                  setTimeout(() => setLinkCopied(false), 2500);
                }}
                style={{
                  flexShrink: 0,
                  padding: "0.35rem 0.75rem",
                  background: linkCopied
                    ? "var(--success-color)"
                    : "var(--accent-color)",
                  color: "#fff",
                  border: "none",
                  borderRadius: "6px",
                  cursor: "pointer",
                  fontSize: "0.78rem",
                  fontWeight: 600,
                  transition: "background 0.2s",
                }}
              >
                {linkCopied ? "Copied!" : "Copy"}
              </button>
            </div>
            <p
              style={{
                fontSize: "0.75rem",
                color: "var(--text-secondary)",
                marginTop: "0.75rem",
                marginBottom: 0,
              }}
            >
              Powered by Razorpay · Payment is processed via your configured
              gateway keys.
            </p>
          </div>
        </div>
      )}

      <style>{`
        @keyframes fadeIn { from { opacity: 0; transform: translateY(8px); } to { opacity: 1; transform: none; } }
        body[data-vertical="generic"] main.generic-page-content .invoices-generic-page
          .invoice-filters > :is(.invoice-ledger-search, .invoice-create-button) {
          height: 38px !important;
          min-height: 38px !important;
          box-sizing: border-box !important;
          padding-block: 0 !important;
        }
        .invoice-ledger-card:hover {
          transform: none;
          box-shadow: 0 4px 15px rgba(0, 0, 0, 0.2);
          border-color: var(--border-color);
        }
        .invoice-ledger-card::before { display: none; }
        .invoices-grid { display: grid; grid-template-columns: minmax(360px, 420px) minmax(0, 1fr); gap: 1.5rem; align-items: start; }
        .invoices-grid > .card { align-self: start; }
        .invoice-create-form-scroll {
          scrollbar-width: thin;
          scrollbar-color: var(--border-color) transparent;
        }
        .invoice-create-form-scroll::-webkit-scrollbar {
          width: 8px;
        }
        .invoice-create-form-scroll::-webkit-scrollbar-track {
          background: transparent;
        }
        .invoice-create-form-scroll::-webkit-scrollbar-thumb {
          background: var(--border-color);
          border-radius: 999px;
        }
        .invoice-line-items-list {
          min-width: 0;
          overflow-x: auto;
          padding-bottom: 0.15rem;
        }
        .invoice-line-item-row {
          display: grid;
          grid-template-columns: minmax(112px, 0.9fr) minmax(220px, 1.8fr) minmax(72px, 0.55fr) minmax(150px, 1fr) 40px;
          gap: 0.75rem;
          align-items: start;
          min-width: 650px;
        }
        .invoice-line-item-row > * {
          min-width: 0;
        }
        .invoice-line-item-row .input-field {
          width: 100%;
          min-width: 0;
          box-sizing: border-box;
        }
        .invoice-table-scroll .top-scroll-sync__bottom {
          max-height: none;
          min-height: 0;
          overflow-y: visible;
        }
        .invoice-pagination {
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 1rem;
          flex-wrap: wrap;
          padding-top: 1rem;
          margin-top: 1rem;
          border-top: 1px solid var(--border-color);
          color: var(--text-secondary);
          font-size: 0.78rem;
        }
        .invoice-pagination-summary,
        .invoice-pagination-controls,
        .invoice-page-size-control {
          display: flex;
          align-items: center;
          gap: 0.45rem;
        }
        .invoice-pagination-summary strong {
          color: var(--text-primary);
          font-weight: 700;
        }
        .invoice-page-size-control {
          margin-left: 0.75rem;
          color: var(--text-secondary);
        }
        .invoice-page-size-control select {
          min-height: 2rem;
          padding: 0.25rem 1.7rem 0.25rem 0.5rem;
          border: 1px solid var(--border-color);
          border-radius: 7px;
          background: var(--surface-color);
          color: var(--text-primary);
          font: inherit;
          cursor: pointer;
        }
        .invoice-page-size-control input {
          width: 4.5rem;
          min-height: 2rem;
          box-sizing: border-box;
          padding: 0.25rem 0.45rem;
          border: 1px solid var(--border-color);
          border-radius: 7px;
          background: var(--surface-color);
          color: var(--text-primary);
          font: inherit;
        }
        .invoice-page-button {
          display: inline-flex;
          align-items: center;
          justify-content: center;
          min-width: 2rem;
          min-height: 2rem;
          padding: 0.25rem 0.55rem;
          border: 1px solid var(--border-color);
          border-radius: 7px;
          background: var(--surface-color);
          color: var(--text-primary);
          font: inherit;
          font-size: 0.78rem;
          font-weight: 600;
          cursor: pointer;
          transition: background 0.15s ease, border-color 0.15s ease, color 0.15s ease;
        }
        .invoice-page-button:hover:not(:disabled),
        .invoice-page-button:focus-visible {
          border-color: var(--accent-color);
          color: var(--accent-color);
          outline: none;
        }
        .invoice-page-button.is-active {
          border-color: var(--accent-color);
          background: var(--accent-color);
          color: #fff;
        }
        .invoice-page-button--arrow {
          gap: 0.25rem;
        }
        .invoice-page-button:disabled {
          cursor: not-allowed;
          opacity: 0.45;
        }
        .invoice-page-ellipsis {
          min-width: 1rem;
          text-align: center;
          color: var(--text-secondary);
        }
        .invoice-table-header th {
          position: sticky;
          top: 0;
          z-index: 3;
          background: var(--bg-color, #15171c) !important;
          background-color: var(--bg-color, #15171c) !important;
          background-clip: border-box;
          box-shadow: inset 0 -1px 0 var(--border-color);
        }
        .invoice-ledger-heading {
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 1rem;
          min-height: 32px;
          margin-bottom: 1rem;
        }
        .invoice-summary-filter-chip {
          margin: 0;
          font-family: inherit;
          line-height: inherit;
          cursor: pointer;
          transition: box-shadow 0.15s ease, filter 0.15s ease;
        }
        .invoice-summary-filter-chip:hover {
          filter: brightness(0.97);
        }
        .invoice-summary-filter-chip.is-active {
          box-shadow: inset 0 0 0 1px currentColor;
        }
        .invoice-ledger-clear-filters {
          display: inline-flex;
          align-items: center;
          justify-content: center;
          gap: 0.35rem;
          flex: 0 0 auto;
          padding: 0.45rem 0.7rem;
          color: var(--text-secondary);
          font-size: 0.75rem;
          line-height: 1;
        }
        .invoices-generic-page .invoice-header-filter {
          position: relative;
          display: flex;
          align-items: center;
          gap: 0.35rem;
          min-width: 0;
        }
        .invoices-generic-page .invoice-header-filter-button {
          display: inline-flex;
          align-items: center;
          justify-content: center;
          flex: 0 0 auto;
          width: 25px;
          height: 25px;
          padding: 0;
          border: 1px solid transparent;
          border-radius: 5px;
          background: transparent;
          color: var(--text-secondary);
          cursor: pointer;
        }
        .invoices-generic-page .invoice-header-filter-button:hover,
        .invoices-generic-page .invoice-header-filter-button[aria-expanded="true"],
        .invoices-generic-page .invoice-header-filter-button.is-active {
          border-color: color-mix(in srgb, var(--primary-color, var(--accent-color)) 35%, transparent);
          background: color-mix(in srgb, var(--primary-color, var(--accent-color)) 10%, transparent);
          color: var(--primary-color, var(--accent-color));
        }
        .invoices-generic-page table.stable-table thead th { position: relative; }
        .invoices-generic-page table.stable-table :is(th, td) {
          border-right: 1px solid #c4ccd8;
        }
        .invoices-generic-page table.stable-table :is(th, td):last-child {
          border-right: 0;
        }
        .invoices-generic-page table.stable-table tbody tr:hover,
        .invoices-generic-page table.stable-table tbody tr:hover > td {
          background: transparent !important;
          box-shadow: none !important;
        }
        .invoices-generic-page table.stable-table thead th::after {
          content: "";
          position: absolute;
          top: 0;
          right: 0;
          width: 8px;
          height: 100%;
          cursor: col-resize;
          border-right: 2px solid transparent;
        }
        .invoices-generic-page table.stable-table thead th:hover::after { border-right-color: var(--primary-color, var(--accent-color)); }
        .invoice-header-filter-popover {
          position: fixed;
          display: flex;
          flex-direction: column;
          gap: 0.55rem;
          z-index: 10020;
          width: 210px;
          padding: 0.65rem;
          border: 1px solid var(--border-color);
          border-radius: 8px;
          background: var(--popover-bg, #fff);
          opacity: 1;
          backdrop-filter: none;
          box-shadow: 0 10px 28px rgba(15, 23, 42, 0.18);
          text-transform: none;
          letter-spacing: normal;
        }
        .invoice-header-custom-range {
          display: grid;
          grid-template-columns: 1fr;
          gap: 0.45rem;
        }
        .invoice-header-custom-range label {
          display: grid;
          gap: 0.25rem;
          color: var(--text-secondary);
          font-size: 0.68rem;
          font-weight: 600;
          text-transform: none;
          letter-spacing: normal;
        }
        .invoice-header-filter-popover input,
        .invoice-header-filter-popover select {
          width: 100%;
          min-width: 0;
          height: 36px;
          box-sizing: border-box;
          padding: 0 0.65rem;
          border: 1px solid var(--border-color);
          border-radius: 6px;
          outline: none;
          background: var(--surface-color);
          color: var(--text-primary);
          font: inherit;
          font-size: 0.78rem;
          font-weight: 400;
        }
        .invoice-header-filter-popover input:focus,
        .invoice-header-filter-popover select:focus {
          border-color: var(--primary-color, var(--accent-color));
          box-shadow: 0 0 0 2px color-mix(in srgb, var(--primary-color, var(--accent-color)) 14%, transparent);
        }
        .invoice-filter-empty-cell {
          height: 180px;
          padding: 2rem !important;
          text-align: center;
          color: var(--text-secondary);
          background: var(--bg-color);
        }
        .invoice-filter-empty-cell > svg {
          display: block;
          margin: 0 auto 0.6rem;
          color: var(--text-secondary);
        }
        .invoice-filter-empty-cell > span {
          display: block;
          margin-bottom: 0.85rem;
        }
        [data-wellness-invoice="true"] th,
        [data-wellness-invoice="true"] td {
          vertical-align: middle;
          padding: 0.75rem !important;
          line-height: 1.35;
          box-sizing: border-box;
          text-align: left;
        }
        [data-wellness-invoice="true"] th {
          white-space: nowrap;
        }
        [data-wellness-invoice="true"] td:nth-child(1) {
          overflow-wrap: anywhere;
        }
        [data-wellness-invoice="true"] td:nth-child(2) > div,
        [data-wellness-invoice="true"] td:nth-child(3) > div {
          min-width: 0;
          overflow: hidden;
          text-overflow: ellipsis;
        }
        [data-wellness-invoice="true"] td.invoice-quantity-cell {
          white-space: normal;
          overflow: visible;
          overflow-wrap: anywhere;
        }
        [data-wellness-invoice="true"] .invoice-actions-cell > div {
          display: flex;
          align-items: center;
          justify-content: flex-start;
          flex-wrap: wrap;
          column-gap: 0.35rem;
          row-gap: 0.4rem;
        }
        .invoice-actions-toolbar,
        .wellness-invoice-table .invoice-actions-cell > div.invoice-actions-toolbar {
          position: relative;
          display: inline-flex;
          align-items: center;
          justify-content: flex-start;
          gap: 0.6rem;
          min-width: max-content;
          flex-wrap: nowrap;
        }
        .invoice-action-button {
          display: inline-flex;
          align-items: center;
          justify-content: center;
          gap: 0.4rem;
          min-height: 2rem;
          padding: 0.4rem 0.7rem;
          border: 1px solid var(--border-color);
          border-radius: 10px;
          background: var(--surface-color);
          color: var(--text-primary);
          cursor: pointer;
          font: inherit;
          font-size: 0.75rem;
          font-weight: 600;
          line-height: 1;
          transition: background 0.18s ease, border-color 0.18s ease, color 0.18s ease, box-shadow 0.18s ease;
        }
        .invoice-action-button:hover,
        .invoice-action-button:focus-visible {
          border-color: var(--accent-color);
          background: color-mix(in srgb, var(--accent-color) 8%, var(--surface-color));
          box-shadow: 0 2px 8px rgba(15, 23, 42, 0.08);
          outline: none;
        }
        .invoice-action-button--view svg {
          color: var(--accent-color);
        }
        .invoice-action-button--more {
          min-width: 5.25rem;
          justify-content: center;
          text-align: center;
        }
        .invoice-action-divider {
          width: 1px;
          height: 1.5rem;
          flex: 0 0 1px;
          background: var(--border-color);
        }
        .invoice-more-action {
          position: relative;
          display: inline-flex;
        }
        .invoice-actions-menu {
          position: fixed;
          z-index: 1000;
          width: 14.5rem;
          max-width: calc(100vw - 2rem);
          padding: 0.4rem;
          border: 1px solid var(--border-color);
          border-radius: 12px;
          background: var(--surface-color);
          box-shadow: 0 12px 28px rgba(15, 23, 42, 0.16);
          text-align: left;
        }
        .invoice-action-menu-item {
          display: flex;
          align-items: center;
          width: 100%;
          gap: 0.65rem;
          padding: 0.6rem 0.65rem;
          border: 0;
          border-radius: 8px;
          background: transparent;
          color: var(--text-primary);
          cursor: pointer;
          font: inherit;
          font-size: 0.78rem;
          line-height: 1.2;
          text-align: left;
        }
        .invoice-action-menu-item:hover,
        .invoice-action-menu-item:focus-visible {
          background: var(--hover-bg);
          outline: none;
        }
        .invoice-action-menu-item svg {
          flex: 0 0 auto;
          color: var(--accent-color);
        }
        .invoice-action-menu-item--danger,
        .invoice-action-menu-item--danger svg {
          color: var(--danger-color, #dc2626);
        }
        .invoice-actions-cell {
          white-space: nowrap;
          overflow: visible;
          text-align: left;
        }
        .invoice-actions-cell--menu-open {
          position: relative;
          z-index: 50;
          overflow: visible !important;
        }
        .invoice-actions-cell button {
          flex-shrink: 0;
          white-space: nowrap;
        }
        @media (max-width: 768px) {
          .invoices-grid { grid-template-columns: 1fr; gap: 1.25rem; }
          .invoice-table-scroll .top-scroll-sync__bottom {
            max-height: none;
          }
          .invoice-pagination {
            align-items: stretch;
            flex-direction: column;
          }
          .invoice-pagination-summary,
          .invoice-pagination-controls {
            justify-content: space-between;
            flex-wrap: wrap;
          }
        }
      `}</style>
    </div>
  );
}
