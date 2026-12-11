// Travel CRM — Quotes admin page.
//
// Lands at /travel/quotes-admin. Operator-facing list of TravelQuote rows —
// Draft / Sent / Accepted / Rejected. CRUD wires to the
// /api/travel/quotes endpoints (commit b02c091):
//   GET    /api/travel/quotes                      list (filters: subBrand / status)
//   POST   /api/travel/quotes                      create (ADMIN+MANAGER)
//   PUT    /api/travel/quotes/:id                  edit   (ADMIN+MANAGER)
//   DELETE /api/travel/quotes/:id                  hard-delete (returns 204)
//
// Template: cloned from frontend/src/pages/travel/SuppliersAdmin.jsx
// (commit 08ebe5e) — the canonical pattern for operator admin pages on
// the travel-vertical fork models (Quote / Billing / Supplier trio).
// Empty-state honors the #829 permission-denied vs no-rows distinction.
//
// Backend validation:
// - contactId (required, integer), totalAmount (required), currency (required)
// - status ∈ { Draft, Sent, Accepted, Rejected } (default "Draft")
// - validUntil — optional, must be today-or-future (parseable date)
// - subBrand — optional, defaults to "tmc"; sub-brand isolation enforced
//   server-side via getSubBrandAccessSet.

import { useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { Link, useLocation, useNavigate, useSearchParams } from "react-router-dom";
import {
  Receipt,
  Pencil,
  Trash2,
  Calculator,
  UserPlus,
  ArrowUpDown,
  ChevronUp,
  ChevronDown,
  Search,
} from "lucide-react";
import { fetchApi } from "../../utils/api";
import { useNotify } from "../../utils/notify";
import { usePermissions } from "../../hooks/usePermissions";
import { formatMoney } from "../../utils/money";
import {
  SUB_BRAND_BG,
  accessibleSubBrands,
  subBrandShortLabel,
} from "../../utils/travelSubBrand";
import { useActiveSubBrand } from "../../utils/subBrand";
import { AuthContext } from "../../App";
import TopScrollSync from "../../components/TopScrollSync";
import CountBadge from "../../components/CountBadge";

const SUB_BRANDS = [
  { value: "all", label: "All sub-brands" },
  { value: "tmc", label: "TMC (schools)" },
  { value: "rfu", label: "RFU (Umrah)" },
  { value: "travelstall", label: "Travel Stall" },
  { value: "visasure", label: "Visa Sure" },
];

const QUOTE_STATUSES = [
  { value: "", label: "All statuses" },
  { value: "Draft", label: "Draft" },
  { value: "Sent", label: "Sent" },
  { value: "Accepted", label: "Accepted" },
  { value: "advance_paid", label: "Advance paid" },
  { value: "fully_paid", label: "Fully paid" },
  { value: "Rejected", label: "Rejected" },
  { value: "Expired", label: "Expired" },
];

const QUOTE_STATUS_SORT_ORDER = [
  "Draft",
  "Sent",
  "Accepted",
  "advance_paid",
  "fully_paid",
  "Rejected",
  "Expired",
];

const QUOTE_SORT_KEYS = [
  "contact", "status", "total", "currency", "validUntil", "subBrand", "assignedTo", "created",
];
const LAST_LIST_URL_KEY = "travel.quotes.lastListUrl";

// SUB_BRAND_BG now imported from ../../utils/travelSubBrand (rule-of-3
// promotion 2026-05-24 tick #99 — inline copy was a verbatim mirror of
// SuppliersAdmin's; promoted once InvoicesAdmin landed as the third caller).

// Status pill background — matches the lightweight badge palette used
// elsewhere in the travel admin pages.
const STATUS_BG = {
  Draft: "rgba(148, 163, 184, 0.18)",     // slate
  Sent: "rgba(59, 130, 246, 0.18)",       // blue
  Accepted: "rgba(34, 197, 94, 0.18)",    // green
  Rejected: "rgba(244, 63, 94, 0.18)",    // rose
  Expired: "rgba(245, 158, 11, 0.18)",     // amber
};
const STATUS_COLOR = {
  Draft: "var(--text-secondary)",
  Sent: "#3b82f6",
  Accepted: "var(--success-color, #22c55e)",
  Rejected: "var(--danger-color, #f43f5e)",
  Expired: "var(--warning-color, #f59e0b)",
};

const EMPTY_FORM = {
  contactId: "",
  totalAmount: "",
  currency: "INR",
  status: "Draft",
  validUntil: "",
  subBrand: "tmc",
};
const PAGE_SIZE = 50;

// Tomorrow as min for the validUntil date picker. Backend accepts
// "today or future" but using tomorrow eliminates the TZ-window flake
// class (see CLAUDE.md standing rule on date-boundary tests).
function tomorrowISO() {
  const d = new Date(Date.now() + 86_400_000);
  return d.toISOString().slice(0, 10);
}

function formatDate(iso) {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "—";
  return d.toISOString().slice(0, 10);
}

export default function QuotesAdmin() {
  const notify = useNotify();
  const location = useLocation();
  const navigate = useNavigate();
  const { user } = useContext(AuthContext) || {};
  const { activeSubBrand } = useActiveSubBrand();
  const [searchParams, setSearchParams] = useSearchParams();
  // G102: BrandKit lookup. Module-level cache means re-mounts of QuotesAdmin
  // never re-fetch; safe to call unconditionally here.
  // Permission-driven action visibility. Backend routes already gate
  // each action with requirePermission(quotes, <action>); the UI checks
  // mirror those gates so buttons hide entirely when the role lacks the
  // grant. The legacy `canWrite = user.role === 'ADMIN' || …` check
  // was replaced 2026-06-15 — role-name gates can't reflect custom
  // roles configured via Roles & Permissions.
  const { hasPermission } = usePermissions();
  const canCreate = hasPermission("quotes", "write");
  const canEdit = hasPermission("quotes", "update");
  const canDelete = hasPermission("quotes", "delete");
  // Combined for table-column rendering — show the Actions column if
  // ANY mutation is permitted.
  const canAssign = user?.role === "ADMIN" && canEdit;
  const canWrite = canCreate || canEdit || canDelete || canAssign;

  // Sub-brand the create/edit form may assign. Single-brand users are locked
  // to their one brand (field rendered read-only); multi-brand users get a
  // dropdown limited to THEIR brands. Mirrors Leads.jsx.
  const myBrands = accessibleSubBrands(user);
  const lockedBrand = myBrands.length === 1 ? myBrands[0] : null;

  const [quotes, setQuotes] = useState([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [offset, setOffset] = useState(0);
  const [hasMore, setHasMore] = useState(true);
  const [reachedEnd, setReachedEnd] = useState(false);
  // #829 — distinguish 403 from genuine empty so the empty-state copy
  // honestly says "Access restricted" instead of "No quotes match."
  const [permissionDenied, setPermissionDenied] = useState(false);
  const [assignableUsers, setAssignableUsers] = useState([]);

  const initialQuery = new URLSearchParams(location.search);
  const openedFromReports = initialQuery.get("source") === "reports";
  const reportsBackTo = "/travel/reports";
  const quotesListPath = `${location.pathname}${location.search}`;
  const [subBrand, setSubBrand] = useState(initialQuery.get("subBrand") || (openedFromReports ? "" : activeSubBrand || ""));
  const [status, setStatus] = useState(initialQuery.get("status") || "");
  const [nameFilter, setNameFilter] = useState(initialQuery.get("name") || "");
  const initialSortDirection = initialQuery.get("sortDirection") === "desc" ? "desc" : "asc";
  const [sortKey, setSortKey] = useState(
    QUOTE_SORT_KEYS.includes(initialQuery.get("sortKey")) ? initialQuery.get("sortKey") : null,
  );
  const [sortDirection, setSortDirection] = useState(
    QUOTE_SORT_KEYS.includes(initialQuery.get("sortKey")) ? initialSortDirection : null,
  );
  const updateSubBrandFilter = (value) => {
    setSubBrand(value);
    const next = new URLSearchParams(searchParams);
    if (value) next.set("subBrand", value);
    else next.delete("subBrand");
    setSearchParams(next, { replace: true });
  };

  const updateListParam = (key, value) => {
    const next = new URLSearchParams(searchParams);
    if (value) next.set(key, value); else next.delete(key);
    setSearchParams(next, { replace: true });
  };

  const resetFilters = () => {
    const next = new URLSearchParams(searchParams);
    ["subBrand", "status", "name", "sortKey", "sortDirection"].forEach((key) => next.delete(key));
    setSubBrand(activeSubBrand || "");
    setStatus("");
    setNameFilter("");
    setSortKey(null);
    setSortDirection(null);
    setSearchParams(next, { replace: true });
    load({ reset: true });
  };

  const handleSort = (key) => {
    const next = new URLSearchParams(searchParams);
    if (sortKey !== key) {
      setSortKey(key);
      setSortDirection("asc");
      next.set("sortKey", key);
      next.set("sortDirection", "asc");
    } else if (sortDirection === "asc") {
      setSortDirection("desc");
      next.set("sortDirection", "desc");
    } else {
      setSortKey(null);
      setSortDirection(null);
      next.delete("sortKey");
      next.delete("sortDirection");
    }
    setSearchParams(next, { replace: true });
  };

  const sortHeader = (label, key) => {
    const active = sortKey === key;
    const Icon = active
      ? sortDirection === "asc" ? ChevronUp : ChevronDown
      : ArrowUpDown;
    const sortStateLabel = !active
      ? "default"
      : sortDirection === "desc" ? "descending" : "ascending";
    return (
      <button
        type="button"
        onClick={() => handleSort(key)}
        aria-label={`Sort ${label} ${sortStateLabel}`}
        style={{
          ...sortButtonStyle,
          ...(active ? sortButtonActiveStyle : null),
        }}
      >
        <span>{label}</span>
        <Icon size={14} aria-hidden />
      </button>
    );
  };

  const statusSortHeader = () => sortHeader("Status", "status");

  const [showForm, setShowForm] = useState(false);
  const [editingId, setEditingId] = useState(null);
  const [form, setForm] = useState(EMPTY_FORM);
  const [saving, setSaving] = useState(false);
  const listRef = useRef(null);
  const quotesRef = useRef([]);
  const loadingRef = useRef(true);
  const loadingMoreRef = useRef(false);
  const offsetRef = useRef(0);
  const hasMoreRef = useRef(true);

  useEffect(() => {
    quotesRef.current = quotes;
  }, [quotes]);

  useEffect(() => {
    loadingRef.current = loading;
  }, [loading]);

  useEffect(() => {
    loadingMoreRef.current = loadingMore;
  }, [loadingMore]);

  useEffect(() => {
    offsetRef.current = offset;
  }, [offset]);

  useEffect(() => {
    hasMoreRef.current = hasMore;
  }, [hasMore]);

  const load = useCallback(async ({ reset = false } = {}) => {
    const startOffset = reset ? 0 : offsetRef.current;
    if (reset) {
      setLoading(true);
      setLoadingMore(false);
      setQuotes([]);
      quotesRef.current = [];
      setTotal(0);
      setOffset(0);
      setHasMore(true);
      setPermissionDenied(false);
      setReachedEnd(false);
      if (listRef.current) listRef.current.scrollTop = 0;
    } else {
      if (loadingRef.current || loadingMoreRef.current || !hasMoreRef.current) return;
      setLoadingMore(true);
    }
    const qs = new URLSearchParams();
    if (subBrand && subBrand !== "all") qs.set("subBrand", subBrand);
    if (status && status !== "Expired") qs.set("status", status);
    const pageSize = status === "Expired" ? 200 : PAGE_SIZE;
    qs.set("limit", String(pageSize));
    qs.set("offset", String(startOffset));
    const baseUrl = status === "Expired" ? "/api/travel/quotes/expired" : "/api/travel/quotes";
    const url = `${baseUrl}?${qs.toString()}`;
    try {
      const d = await fetchApi(url);
      const rows = (Array.isArray(d?.quotes) ? d.quotes : [])
        .map((q) => (status === "Expired" ? { ...q, status: "Expired" } : q));
      const totalCount = Number.isFinite(Number(d?.total)) ? Number(d.total) : rows.length;
      const nextQuotes = reset ? rows : [...quotesRef.current, ...rows];
      const nextOffset = startOffset + rows.length;
      const nextHasMore = Number.isFinite(totalCount)
        ? nextOffset < totalCount
        : rows.length === pageSize;
      quotesRef.current = nextQuotes;
      setQuotes(nextQuotes);
      setTotal(totalCount);
      setOffset(nextOffset);
      setHasMore(nextHasMore);
      offsetRef.current = nextOffset;
      hasMoreRef.current = nextHasMore;
      setPermissionDenied(false);
    } catch (err) {
      if (reset) {
        setQuotes([]);
        quotesRef.current = [];
        setTotal(0);
        setOffset(0);
        setHasMore(false);
        offsetRef.current = 0;
        hasMoreRef.current = false;
        setPermissionDenied(err?.status === 403);
      }
    } finally {
      setLoading(false);
      setLoadingMore(false);
    }
  }, [subBrand, status]);

  // Name filter is a derived client-side view over the raw fetched rows.
  // The backend now joins contact.name, so we filter directly on it.
  const visibleQuotes = useMemo(() => {
    const needle = nameFilter.trim().toLowerCase();
    const filtered = !needle ? quotes : quotes.filter((q) =>
      (q.contact?.name || "").toLowerCase().includes(needle),
    );
    if (!sortKey) return filtered;
    const direction = sortDirection === "desc" ? -1 : 1;
    return [...filtered].sort((left, right) => {
      if (sortKey === "status") {
        const leftRank = QUOTE_STATUS_SORT_ORDER.indexOf(left.status);
        const rightRank = QUOTE_STATUS_SORT_ORDER.indexOf(right.status);
        return ((leftRank === -1 ? QUOTE_STATUS_SORT_ORDER.length : leftRank)
          - (rightRank === -1 ? QUOTE_STATUS_SORT_ORDER.length : rightRank)) * direction;
      }
      const getValue = (quote) => {
        if (sortKey === "contact") return quote.contact?.name || "";
        if (sortKey === "total") return Number(quote.totalAmount || 0);
        if (sortKey === "assignedTo") return quote.assignedToUser?.name || quote.assignedToUser?.email || "Unassigned";
        if (sortKey === "created") return quote.createdAt || "";
        return quote[sortKey] || "";
      };
      const leftValue = getValue(left);
      const rightValue = getValue(right);
      const result = sortKey === "total"
        ? leftValue - rightValue
        : String(leftValue).localeCompare(String(rightValue), undefined, { numeric: true, sensitivity: "base" });
      return result * direction;
    });
  }, [quotes, nameFilter, sortKey, sortDirection]);

  // Sync the global sub-brand selector (sidebar) into the local filter so this
  // list re-scopes when the user switches brand — consistent with InvoicesAdmin
  // and the other travel modules. Without this the page ignored the global
  // selector entirely (only the in-page dropdown filtered).
  useEffect(() => {
    const query = new URLSearchParams(location.search);
    if (query.get("source") === "reports") {
      setSubBrand(query.get("subBrand") || "");
      setStatus(query.get("status") || "");
      return;
    }
    if (!query.get("subBrand")) setSubBrand(activeSubBrand || "");
  }, [activeSubBrand, location.search]);

  useEffect(() => {
    load({ reset: true });
  }, [load]);

  useEffect(() => {
    if (location.pathname !== "/travel/quotes-admin") return;
    try { window.sessionStorage.setItem(LAST_LIST_URL_KEY, `${location.pathname}${location.search}`); } catch { /* URL remains authoritative. */ }
  }, [location.pathname, location.search]);
  useEffect(() => {
    if (!canAssign) {
      setAssignableUsers([]);
      return;
    }
    fetchApi("/api/auth/users", { silent: true })
      .then((rows) => {
        const users = Array.isArray(rows) ? rows : [];
        setAssignableUsers(users.filter((u) => u?.id && u.role !== "ADMIN"));
      })
      .catch(() => setAssignableUsers([]));
  }, [canAssign]);

  useEffect(() => {
    const el = listRef.current;
    if (!el || loading || loadingMore || !hasMore) return;
    const threshold = 72;
    if (el.scrollHeight <= el.clientHeight + threshold) {
      load({ reset: false });
    }
  }, [quotes, hasMore, loading, loadingMore, load]);

  const resetForm = () => {
    setForm(EMPTY_FORM);
    setEditingId(null);
  };

  const openEdit = (q) => {
    setForm({
      contactId: q.contactId == null ? "" : String(q.contactId),
      totalAmount: q.totalAmount == null ? "" : String(q.totalAmount),
      currency: q.currency || "INR",
      status: q.status || "Draft",
      validUntil: q.validUntil ? q.validUntil.slice(0, 10) : "",
      subBrand: q.subBrand || "tmc",
    });
    setEditingId(q.id);
    setShowForm(true);
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    const contactIdInt = parseInt(form.contactId, 10);
    if (!Number.isFinite(contactIdInt)) {
      notify.error("Contact ID is required (must be a number)");
      return;
    }
    const totalAmountNum = parseFloat(form.totalAmount);
    if (!Number.isFinite(totalAmountNum)) {
      notify.error("Total amount is required (must be a number)");
      return;
    }
    if (!form.currency) {
      notify.error("Currency is required");
      return;
    }
    setSaving(true);
    try {
      const payload = {
        contactId: contactIdInt,
        totalAmount: totalAmountNum,
        currency: form.currency,
        status: form.status || "Draft",
        subBrand: form.subBrand || "tmc",
        // Empty string -> omit so backend treats as "no change" on PUT
        // and as "no validUntil" on POST.
        validUntil: form.validUntil || null,
      };
      if (editingId) {
        await fetchApi(`/api/travel/quotes/${editingId}`, {
          method: "PUT",
          body: JSON.stringify(payload),
        });
        notify.success(`Quote #${editingId} updated`);
      } else {
        await fetchApi("/api/travel/quotes", {
          method: "POST",
          body: JSON.stringify(payload),
        });
        notify.success(`Quote for contact ${contactIdInt} created`);
      }
      setShowForm(false);
      resetForm();
      load({ reset: true });
    } catch (err) {
      notify.error(err?.body?.error || err?.message || "Save failed");
    } finally {
      setSaving(false);
    }
  };


  const handleAssign = async (q, assignedToUserId) => {
    try {
      const resp = await fetchApi(`/api/travel/quotes/${q.id}/assignment`, {
        method: "PUT",
        body: JSON.stringify({ assignedToUserId: assignedToUserId || null }),
      });
      const nextQuote = resp?.quote;
      setQuotes((prev) => prev.map((row) => (row.id === q.id ? { ...row, ...nextQuote } : row)));
      notify.success(assignedToUserId ? `Quote #${q.id} assigned` : `Quote #${q.id} unassigned`);
    } catch (err) {
      notify.error(err?.body?.error || err?.message || "Assignment failed");
    }
  };
  const handleDelete = async (q) => {
    const contactName = q.contact?.name || "this contact";
    if (!confirm(`Delete quote #${q.id} for ${contactName}? (Hard delete — no undo.)`)) return;
    try {
      await fetchApi(`/api/travel/quotes/${q.id}`, { method: "DELETE" });
      notify.success(`Quote #${q.id} deleted`);
      load({ reset: true });
    } catch (err) {
      notify.error(err?.body?.error || err?.message || "Delete failed");
    }
  };

  const handleListScroll = useCallback((e) => {
    const el = e.currentTarget;
    if (!el || loadingRef.current || loadingMoreRef.current || !hasMoreRef.current) return;
    const threshold = 72;
    const atBottom = el.scrollTop + el.clientHeight >= el.scrollHeight - threshold;
    setReachedEnd(atBottom);
    if (atBottom) {
      load({ reset: false });
    }
  }, [load]);
  return (
    <div style={{ padding: 24, width: "100%", maxWidth: 1480, margin: "0 auto", boxSizing: "border-box", animation: "fadeIn 0.4s ease-out" }}>
      <header
        style={{
          display: "flex",
          justifyContent: "space-between",
          alignItems: "flex-start",
          flexWrap: "wrap",
          gap: 12,
          marginBottom: 16,
        }}
      >
        <div>
          {openedFromReports && (
            <button type="button" onClick={() => navigate(reportsBackTo)} style={{ ...secondaryBtn, marginBottom: 10 }}>
              Back to reports
            </button>
          )}
          <h1 style={{ display: "flex", alignItems: "center", gap: 10, margin: 0, fontSize: "1.75rem", fontWeight: 600 }}>
            <Receipt size={26} aria-hidden /> Travel Quotes
            <CountBadge count={visibleQuotes.length} title={`${visibleQuotes.length.toLocaleString()} quotes in view`} />
          </h1>
          <p style={{ color: "var(--text-secondary)", marginTop: 4, fontSize: "0.9rem" }}>
            Customer quotes — Draft / Sent / Accepted / Rejected.
          </p>
        </div>
        {/* Quotes are created in the Quote Builder (/travel/quotes/builder),
            not here — this page is the read/edit admin list. The "New Quote"
            button was intentionally removed so there's one creation path. */}
      </header>

      <div
        className="glass"
        style={{
          padding: 12,
          marginBottom: 16,
          display: "flex",
          alignItems: "center",
          gap: 12,
          flexWrap: "wrap",
        }}
      >
        <select value={subBrand} onChange={(e) => updateSubBrandFilter(e.target.value)} style={selectStyle} aria-label="Filter by sub-brand">
          {SUB_BRANDS.map((s) => <option key={s.value} value={s.value}>{s.label}</option>)}
        </select>
        <select value={status} onChange={(e) => { setStatus(e.target.value); updateListParam("status", e.target.value); }} style={selectStyle} aria-label="Filter by status">
          {QUOTE_STATUSES.map((s) => <option key={s.value} value={s.value}>{s.label}</option>)}
        </select>
        <div className="travel-customer-search">
          <Search size={16} aria-hidden="true" />
          <input
            type="text"
            placeholder="Filter by customer name…"
            value={nameFilter}
            onChange={(e) => { setNameFilter(e.target.value); updateListParam("name", e.target.value); }}
            style={selectStyle}
            aria-label="Filter by customer name"
          />
        </div>
        <button type="button" onClick={() => load({ reset: true })} style={secondaryBtn}>Refresh</button>
        <button type="button" onClick={resetFilters} style={secondaryBtn}>Reset filters</button>
      </div>

      {showForm && (
        <form
          onSubmit={handleSubmit}
          className="glass"
          style={{
            padding: 16,
            marginBottom: 16,
            display: "grid",
            gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 220px), 1fr))",
            gap: 10,
            alignItems: "end",
          }}
        >
          <input
            placeholder="Contact ID *"
            required
            type="number"
            value={form.contactId}
            onChange={(e) => setForm({ ...form, contactId: e.target.value })}
            style={inputStyle}
            aria-label="Contact ID"
          />
          <input
            placeholder="Total amount *"
            required
            type="number"
            step="0.01"
            value={form.totalAmount}
            onChange={(e) => setForm({ ...form, totalAmount: e.target.value })}
            style={inputStyle}
            aria-label="Total amount"
          />
          <input
            placeholder="Currency *"
            required
            type="text"
            maxLength={3}
            value={form.currency}
            onChange={(e) => setForm({ ...form, currency: e.target.value.toUpperCase() })}
            style={inputStyle}
            aria-label="Currency"
          />
          <select
            value={form.status}
            onChange={(e) => setForm({ ...form, status: e.target.value })}
            style={inputStyle}
            aria-label="Status"
          >
            {QUOTE_STATUSES.filter((s) => s.value).map((s) => (
              <option key={s.value} value={s.value}>{s.label}</option>
            ))}
          </select>
          <input
            type="date"
            min={tomorrowISO()}
            value={form.validUntil}
            onChange={(e) => setForm({ ...form, validUntil: e.target.value })}
            style={inputStyle}
            aria-label="Valid until"
          />
          {lockedBrand ? (
            <input
              type="text"
              value={subBrandShortLabel(lockedBrand)}
              readOnly
              disabled
              aria-label="Sub-brand (locked to your assigned brand)"
              style={{ ...inputStyle, opacity: 0.7, cursor: "not-allowed" }}
            />
          ) : (
            <select
              value={form.subBrand}
              onChange={(e) => setForm({ ...form, subBrand: e.target.value })}
              style={inputStyle}
              aria-label="Sub-brand"
            >
              {myBrands.map((b) => (
                <option key={b} value={b}>{subBrandShortLabel(b)}</option>
              ))}
            </select>
          )}
          <div style={{ display: "flex", gap: 8 }}>
            <button type="submit" disabled={saving} style={{ ...primaryBtn, background: "var(--success-color, var(--primary-color))" }}>
              {saving ? "Saving…" : editingId ? "Save Changes" : "Save"}
            </button>
            <button
              type="button"
              onClick={() => { setShowForm(false); resetForm(); }}
              style={secondaryBtn}
            >
              Cancel
            </button>
          </div>
        </form>
      )}

      <div
        className="glass"
        style={{ padding: 0, overflow: "visible" }}
      >
        {loading ? (
          <div style={empty}>Loading&hellip;</div>
        ) : (
          <div
            ref={listRef}
            data-testid="quotes-admin-table-scroll"
            className="quotes-admin-table-scroll"
            onScroll={handleListScroll}
            style={{ maxHeight: "68vh", overflowY: "auto", overflowX: "hidden" }}
          >
          <TopScrollSync disabled>
          <table className="quotes-admin-table" style={{ width: "100%", borderCollapse: "collapse", tableLayout: "fixed" }}>
            <colgroup>
              <col style={{ width: "8%" }} />
              <col style={{ width: "16%" }} />
              <col style={{ width: "8%" }} />
              <col style={{ width: "10%" }} />
              <col style={{ width: "6%" }} />
              <col style={{ width: "10%" }} />
              <col style={{ width: "9%" }} />
              <col style={{ width: "14%" }} />
              <col style={{ width: "10%" }} />
              {canWrite && <col style={{ width: "9%" }} />}
            </colgroup>
            <thead>
              <tr>
                <th style={{ ...th, whiteSpace: "nowrap" }}>Quote ID</th>
                <th style={{ ...th, whiteSpace: "nowrap" }}>{sortHeader("Contact", "contact")}</th>
                <th style={th}>{statusSortHeader()}</th>
                <th style={th}>{sortHeader("Total", "total")}</th>
                <th style={th}>{sortHeader("Currency", "currency")}</th>
                <th style={{ ...th, whiteSpace: "nowrap" }}>{sortHeader("Valid Until", "validUntil")}</th>
                <th style={th}>{sortHeader("Sub-brand", "subBrand")}</th>
                <th style={th}>{sortHeader("Assigned to", "assignedTo")}</th>
                <th style={{ ...th, whiteSpace: "nowrap" }}>{sortHeader("Created", "created")}</th>
                {canWrite && <th style={{ ...th, textAlign: "center" }}>Actions</th>}
              </tr>
            </thead>
            <tbody>
              {visibleQuotes.map((q) => (
                <tr key={q.id} style={{ borderTop: "1px solid rgba(255,255,255,0.04)" }}>
                  <td style={{ ...td, whiteSpace: "nowrap" }}>
                    <strong>QT-{String(q.id).padStart(4, "0")}</strong>
                  </td>
                  <td style={{ ...td, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>
                    <strong>{q.contact?.name || "—"}</strong>
                  </td>
                  <td style={td}>
                    <span
                      style={{
                        ...statusBadge,
                        background: STATUS_BG[q.status] || "rgba(255,255,255,0.08)",
                        color: STATUS_COLOR[q.status] || "var(--text-primary)",
                      }}
                    >
                      {q.status || "—"}
                    </span>
                  </td>
                  <td style={td}>{formatMoney(q.totalAmount, { currency: q.currency || "INR" })}</td>
                  <td style={td}>{q.currency || "—"}</td>
                  <td style={{ ...td, whiteSpace: "nowrap" }}>{formatDate(q.validUntil)}</td>
                  <td style={td}>
                    <span style={{ ...brandBadge, background: SUB_BRAND_BG[q.subBrand] || "rgba(255,255,255,0.08)" }}>
                      {q.subBrand || "—"}
                    </span>
                  </td>
                  <td style={td}>
                    {canAssign ? (
                      <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                        <UserPlus size={14} aria-hidden />
                        <select
                          value={q.assignedToUserId || ""}
                          onChange={(e) => handleAssign(q, e.target.value)}
                          style={{ ...selectStyle, minWidth: 150, padding: "4px 8px" }}
                          aria-label={`Assign quote #${q.id}`}
                        >
                          <option value="">Unassigned</option>
                          {assignableUsers.map((u) => (
                            <option key={u.id} value={u.id}>{u.name || u.email || `User #${u.id}`}</option>
                          ))}
                        </select>
                      </span>
                    ) : (
                      q.assignedToUser?.name || q.assignedToUser?.email || "Unassigned"
                    )}
                  </td>
                  <td style={{ ...td, whiteSpace: "nowrap" }}>{formatDate(q.createdAt)}</td>
                  {canWrite && (
                    <td style={{ ...td, textAlign: "center", whiteSpace: "nowrap" }}>
                      <Link
                        to={`/travel/quotes/builder/${q.id}`}
                        state={{ backTo: quotesListPath, backLabel: openedFromReports ? "Back to report results" : "Back to quotes" }}
                        title={`Open quote #${q.id} in the builder`}
                        aria-label={`Open quote #${q.id} in the builder`}
                        style={{ ...iconBtn, display: "inline-flex", textDecoration: "none", color: "var(--primary-color, var(--accent-color))" }}
                      >
                        <Calculator size={16} />
                      </Link>
                      {canEdit && (
                        <button
                          type="button"
                          onClick={() => openEdit(q)}
                          title={`Quick-edit quote #${q.id} header`}
                          aria-label={`Quick-edit quote #${q.id} header`}
                          style={iconBtn}
                        >
                          <Pencil size={16} />
                        </button>
                      )}
                      {canDelete && (
                        <button
                          type="button"
                          onClick={() => handleDelete(q)}
                          title={`Delete quote #${q.id}`}
                          aria-label={`Delete quote #${q.id}`}
                          style={{ ...iconBtn, color: "var(--danger-color, #f43f5e)" }}
                        >
                          <Trash2 size={16} />
                        </button>
                      )}
                    </td>
                  )}
                </tr>
              ))}
              {visibleQuotes.length === 0 && (
                <tr>
                  <td
                    colSpan={canWrite ? 9 : 8}
                    style={{
                      ...td,
                      textAlign: "center",
                      color: permissionDenied ? "var(--warning-color, #f59e0b)" : "var(--text-secondary)",
                      padding: permissionDenied ? "2rem 1rem" : "1.5rem 1rem",
                    }}
                  >
                    {permissionDenied ? (
                      <>
                        <strong>Access restricted.</strong>
                        <div style={{ fontSize: "0.85rem", marginTop: "0.5rem", color: "var(--text-secondary)" }}>
                          Your role does not have permission to view travel quotes. Ask an Admin to grant access if you need it.
                        </div>
                      </>
                    ) : (
                      <>
                        <Receipt size={20} style={{ opacity: 0.4, marginBottom: 6 }} />
                        <div>No quotes match.</div>
                      </>
                    )}
                  </td>
                </tr>
              )}
            </tbody>
          </table>
          </TopScrollSync>
          {loadingMore && (
            <div style={{ padding: "10px 16px", fontSize: 12, color: "var(--text-secondary)", borderTop: "1px solid var(--border-color)" }}>
              Loading more&hellip;
            </div>
          )}
          {!loadingMore && hasMore && (
            <div data-testid="quotes-admin-scroll-sentinel" style={{ height: 1 }} />
          )}
          {reachedEnd && !hasMore && total > 0 && (
            <div style={{ padding: "12px 0", textAlign: "center", color: "var(--text-secondary)", fontSize: 12 }}>
              You&apos;ve reached the end of the quotes.
            </div>
          )}
          </div>
        )}
      </div>
    </div>
  );
}

const th = {
  position: "sticky",
  top: 0,
  zIndex: 3,
  textAlign: "left",
  padding: "10px 12px",
  fontSize: 12,
  textTransform: "uppercase",
  letterSpacing: 0.5,
  color: "var(--text-secondary)",
  borderBottom: "1px solid var(--border-color)",
  background: "var(--bg-color)",
  backgroundClip: "padding-box",
  boxShadow: "inset 0 -1px 0 var(--border-color)",
  fontWeight: 600,
};
const sortButtonStyle = {
  display: "inline-flex",
  alignItems: "center",
  justifyContent: "space-between",
  gap: 6,
  width: "100%",
  padding: "4px 8px",
  border: "none",
  borderRadius: 999,
  background: "transparent",
  color: "inherit",
  font: "inherit",
  textTransform: "inherit",
  letterSpacing: "inherit",
  cursor: "pointer",
  textAlign: "left",
  transition: "background-color 0.15s ease, color 0.15s ease, border-color 0.15s ease, box-shadow 0.15s ease",
};
const sortButtonActiveStyle = {
  color: "var(--primary-color)",
  background: "transparent",
};
const td = { padding: "10px 12px", fontSize: 14, color: "var(--text-primary)" };
const empty = { padding: 32, textAlign: "center", color: "var(--text-secondary)", fontSize: 14 };
const inputStyle = {
  padding: "8px 10px",
  borderRadius: 6,
  border: "1px solid var(--border-color)",
  background: "var(--bg-color, rgba(255,255,255,0.05))",
  color: "var(--text-primary)",
  fontSize: 13,
  outline: "none",
};
const selectStyle = {
  padding: "6px 10px",
  borderRadius: 6,
  border: "1px solid var(--border-color)",
  background: "var(--surface-color)",
  color: "var(--text-primary)",
  minWidth: 160,
  fontSize: 13,
};
const primaryBtn = {
  display: "inline-flex",
  alignItems: "center",
  gap: 6,
  padding: "8px 14px",
  borderRadius: 6,
  fontWeight: 600,
  fontSize: 13,
  background: "var(--primary-color, var(--accent-color))",
  color: "#fff",
  border: "none",
  cursor: "pointer",
};
const secondaryBtn = {
  display: "inline-flex",
  alignItems: "center",
  gap: 6,
  padding: "8px 14px",
  borderRadius: 6,
  fontWeight: 600,
  fontSize: 13,
  background: "var(--surface-color)",
  color: "var(--text-primary)",
  border: "1px solid var(--border-color)",
  cursor: "pointer",
};
const iconBtn = {
  padding: 6,
  borderRadius: 4,
  background: "transparent",
  color: "var(--text-secondary)",
  border: "none",
  cursor: "pointer",
  marginRight: 4,
};
const brandBadge = {
  display: "inline-block",
  padding: "2px 8px",
  borderRadius: 10,
  fontSize: 11,
  fontWeight: 600,
  textTransform: "uppercase",
  letterSpacing: 0.4,
  color: "var(--text-primary)",
};
const statusBadge = {
  display: "inline-block",
  padding: "2px 8px",
  borderRadius: 10,
  fontSize: 11,
  fontWeight: 600,
};
