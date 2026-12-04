import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  Package,
  Search,
  Eye,
  EyeOff,
  Archive,
  RotateCcw,
  AlertTriangle,
  CalendarClock,
  CalendarDays,
  ShoppingBag,
  Loader,
  CheckCircle2,
  CalendarPlus,
  Pencil,
  Save,
  X,
} from 'lucide-react';
import { fetchApi } from '../../../utils/api';
import { useNotify } from '../../../utils/notify';
import { formatDate } from '../../../utils/date';
import SingleSelectDropdown from './SingleSelectDropdown';
import { isPastDateInput, todayDateInput } from './shared';

// Day counts the builder offers, spelled back out. Anything else falls back to
// a plain day count rather than guessing at a name for it.
const VALIDITY_LABELS = { 1: 'Today', 7: '1 week', 14: '2 weeks', 30: '1 month', 180: '6 months', 365: '1 year' };

function validityLabel(days) {
  if (!days) return null;
  return VALIDITY_LABELS[days] || `${days} days`;
}

/** True once the sell-by date has passed — the package can no longer be sold. */
function pastSellBy(sellByDate) {
  if (!sellByDate) return false;
  const when = new Date(sellByDate);
  return !Number.isNaN(when.getTime()) && when.getTime() < Date.now();
}

// Same slabs the builder offers, so a package edited here and one built there
// can only ever carry the same set.
const TAX_OPTIONS = [
  { value: 0, label: 'No Tax' },
  { value: 5, label: 'GST 5%' },
  { value: 18, label: 'GST 18%' },
];

// Matches MAX_SESSIONS in routes/wellness_packages.js — the server rejects
// anything outside this, and a field that lets you type a doomed value is a
// worse experience than one that doesn't.
const MIN_SESSIONS = 1;
const MAX_SESSIONS = 60;

/**
 * Still has sessions on it, and still in time to use them — the state in which
 * buying the same package again would charge for something unused.
 */
function holdsUsableSessions(plan) {
  if (!plan) return false;
  if (plan.completedSessions >= plan.totalSessions) return false;
  return !planLapsed(plan);
}

/** True once a plan's use-by date has gone. */
function planLapsed(plan) {
  if (!plan?.nextDueAt) return false;
  const when = new Date(plan.nextDueAt);
  return !Number.isNaN(when.getTime()) && when.getTime() < Date.now();
}

/** Stored ISO timestamp → the YYYY-MM-DD a <input type="date"> expects. */
function toDateInput(value) {
  if (!value) return '';
  const when = new Date(value);
  return Number.isNaN(when.getTime()) ? '' : when.toISOString().slice(0, 10);
}

/**
 * Saved service packages.
 *
 * Lists the commercial bundles the clinic sells. Not to be confused with the
 * "Active Packages" TAB, which is backed by TreatmentPlan rows (what a patient
 * has bought and is working through) — that is per-patient clinical data, this
 * is catalog config.
 *
 * Two surfaces render this: the staff "Packages you offer" tab (mutable),
 * and the customer-facing Packages tab (`readOnly`).
 *
 * `isActive` = offered at all. `isPublic` = listed on the customer catalog.
 * Both are toggled here, because "built but not yet published" is the normal
 * state of a package while pricing is still being agreed.
 *
 * Read-only for customers (`readOnly`), which is how the same component backs
 * the customer-facing Packages tab without a second implementation.
 */
export default function ActivePackagesTab({ packages, loading, onChanged, readOnly = false, onBuy = null, buyingId = null, onRequestSession = null }) {
  const notify = useNotify();
  const [busyId, setBusyId] = useState(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [editingId, setEditingId] = useState(null);
  const [editDraft, setEditDraft] = useState(null);
  const dialogRef = useRef(null);
  const editTriggerRef = useRef(null);
  const sellByInputRef = useRef(null);
  // What the card should show while a toggle is in flight. Publishing is a PUT
  // plus the parent's refetch — roughly half a second — and a badge that only
  // flips at the end of that reads as a dead click, so the card shows the
  // outcome straight away and the request catches up behind it.
  const [optimistic, setOptimistic] = useState({});
  const minSellByDate = todayDateInput();
  const normalizedSearch = searchQuery.trim().toLocaleLowerCase();
  const filteredPackages = useMemo(() => packages.filter((pkg) => {
    if (!normalizedSearch) return true;
    const searchableFields = [
      pkg.name,
      pkg.description,
      ...(pkg.services || []).map((service) => service.name),
    ];
    return searchableFields
      .filter((value) => value !== null && value !== undefined)
      .some((value) => String(value).toLocaleLowerCase().includes(normalizedSearch));
  }), [normalizedSearch, packages]);
  const beginEdit = (pkg, trigger) => {
    editTriggerRef.current = trigger;
    setEditingId(pkg.id);
    setEditDraft({
      sessions: String(pkg.sessions ?? ''),
      discountPercent: String(pkg.discountPercent ?? 0),
      taxPercent: Number(pkg.taxPercent) || 0,
      sellByDate: toDateInput(pkg.sellByDate),
      serviceSessions: pkg.serviceSessions
        ? Object.fromEntries(pkg.services.map((service) => [
            service.id,
            String(pkg.serviceSessions[service.id] ?? ''),
          ]))
        : null,
    });
  };

  const updateEditDraft = (changes) => {
    setEditDraft((current) => current ? { ...current, ...changes } : current);
  };

  const cancelEdit = () => {
    setEditingId(null);
    setEditDraft(null);
  };

  const openSellByPicker = () => {
    const input = sellByInputRef.current;
    if (!input) return;
    if (typeof input.showPicker === 'function') {
      try {
        input.showPicker();
      } catch {
        input.focus();
        input.click();
      }
    } else {
      input.focus();
      input.click();
    }
  };

  useEffect(() => {
    if (editingId == null) {
      editTriggerRef.current?.focus();
      return undefined;
    }

    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    dialogRef.current?.focus();

    const handleKeyDown = (event) => {
      if (event.key === 'Escape') {
        setEditingId(null);
        setEditDraft(null);
        return;
      }
      if (event.key !== 'Tab') return;

      const focusable = dialogRef.current?.querySelectorAll(
        'button:not(:disabled), input:not(:disabled), [tabindex]:not([tabindex="-1"])',
      );
      if (!focusable?.length) return;
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    };
    window.addEventListener('keydown', handleKeyDown);

    return () => {
      document.body.style.overflow = previousOverflow;
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [editingId]);

  const saveEdit = async (pkg) => {
    if (!editDraft || editingId !== pkg.id) return;

    const discount = Number(editDraft.discountPercent);
    if (editDraft.discountPercent === '' || !Number.isInteger(discount) || discount < 0 || discount > 100) {
      notify.error('Discount must be a whole number between 0 and 100');
      updateEditDraft({ discountPercent: String(pkg.discountPercent ?? 0) });
      return;
    }

    const body = {};
    let splitTotal = 0;
    if (editDraft.serviceSessions) {
      const serviceSessions = {};
      for (const service of pkg.services) {
        const raw = editDraft.serviceSessions[service.id] ?? '';
        const sessions = Number(raw);
        if (raw === '' || !Number.isInteger(sessions) || sessions < 1 || sessions > MAX_SESSIONS) {
          notify.error(`Sessions must be a whole number between 1 and ${MAX_SESSIONS}`);
          updateEditDraft({
            serviceSessions: {
              ...editDraft.serviceSessions,
              [service.id]: String(pkg.serviceSessions?.[service.id] ?? 1),
            },
          });
          return;
        }
        serviceSessions[service.id] = sessions;
        splitTotal += sessions;
      }
      const splitChanged = pkg.services.some((service) =>
        serviceSessions[service.id] !== Number(pkg.serviceSessions?.[service.id] ?? 0),
      );
      if (splitChanged) body.serviceSessions = serviceSessions;
    } else {
      const sessions = Number(editDraft.sessions);
      if (editDraft.sessions === '' || !Number.isInteger(sessions) || sessions < MIN_SESSIONS || sessions > MAX_SESSIONS) {
        notify.error(`Sessions must be a whole number between ${MIN_SESSIONS} and ${MAX_SESSIONS}`);
        updateEditDraft({ sessions: String(pkg.sessions ?? '') });
        return;
      }
      if (sessions !== Number(pkg.sessions)) body.sessions = sessions;
    }

    if (discount !== Number(pkg.discountPercent ?? 0)) body.discountPercent = discount;
    if (Number(editDraft.taxPercent) !== (Number(pkg.taxPercent) || 0)) {
      body.taxPercent = Number(editDraft.taxPercent);
    }
    if (editDraft.sellByDate !== toDateInput(pkg.sellByDate)) {
      if (isPastDateInput(editDraft.sellByDate, minSellByDate)) {
        notify.error('Sell-by date cannot be in the past');
        updateEditDraft({ sellByDate: toDateInput(pkg.sellByDate) });
        return;
      }
      body.sellByDate = editDraft.sellByDate || null;
    }

    if (Object.keys(body).length === 0) {
      cancelEdit();
      return;
    }

    const successMessage = body.serviceSessions
      ? `"${pkg.name}" now ${splitTotal} sessions`
      : `"${pkg.name}" updated`;
    if (await patch(pkg, body, successMessage)) cancelEdit();
  };

  // Drop an optimistic flag once the reloaded list actually carries it. Doing
  // this on arrival rather than when the PUT resolves is what stops the badge
  // snapping back to its old value for the frame between the two.
  useEffect(() => {
    setOptimistic((current) => {
      const ids = Object.keys(current);
      if (ids.length === 0) return current;
      const next = {};
      for (const id of ids) {
        const live = packages.find((p) => String(p.id) === id);
        const caughtUp = live && Object.entries(current[id]).every(([k, v]) => live[k] === v);
        if (!caughtUp) next[id] = current[id];
      }
      return Object.keys(next).length === ids.length ? current : next;
    });
  }, [packages]);

  const forget = (pkgId) => setOptimistic((current) => {
    if (!(pkgId in current)) return current;
    const { [pkgId]: _dropped, ...rest } = current;
    return rest;
  });

  const patch = async (pkg, body, successMessage, showAsIfDone = null) => {
    if (Object.prototype.hasOwnProperty.call(body, 'sellByDate') && isPastDateInput(body.sellByDate, minSellByDate)) {
      notify.error('Sell-by date cannot be in the past');
      return false;
    }
    setBusyId(pkg.id);
    if (showAsIfDone) {
      setOptimistic((current) => ({ ...current, [pkg.id]: { ...(current[pkg.id] || {}), ...showAsIfDone } }));
    }
    try {
      await fetchApi(`/api/wellness/packages/${pkg.id}`, {
        method: 'PUT',
        body: JSON.stringify(body),
      });
      notify.success(successMessage);
      onChanged?.();
      return true;
    } catch (err) {
      // The card is showing something that did not happen — put it back.
      forget(pkg.id);
      notify.error(err?.message || 'Could not update the package');
      return false;
    } finally {
      setBusyId(null);
    }
  };

  const remove = async (pkg) => {
    // Retire, not delete — anything already quoted against this package must
    // keep resolving. A hard delete is a separate, deliberate action.
    // notify.confirm, not window.confirm: the native dialog is chrome outside
    // the app ("localhost:5173 says…"), unstyled and unthemeable, and it blocks
    // the automated QA tooling that drives these flows.
    const confirmed = await notify.confirm({
      title: `Retire "${pkg.name}"?`,
      message: 'It stops being offered to customers but stays on record, so anything already sold against it keeps resolving. You can restore it later.',
      confirmText: 'Retire package',
      cancelText: 'Keep it live',
      destructive: true,
    });
    if (!confirmed) return;
    setBusyId(pkg.id);
    try {
      await fetchApi(`/api/wellness/packages/${pkg.id}`, { method: 'DELETE' });
      notify.success(`"${pkg.name}" retired`);
      onChanged?.();
    } catch (err) {
      notify.error(err?.message || 'Could not retire the package');
    } finally {
      setBusyId(null);
    }
  };

  if (loading) {
    return <div style={{ color: 'var(--text-secondary)', padding: '2rem', textAlign: 'center' }}>Loading packages…</div>;
  }

  if (!packages.length) {
    return (
      <div className="glass" style={{ padding: '2.5rem', textAlign: 'center', color: 'var(--text-secondary)' }}>
        <Package size={28} style={{ color: 'var(--accent-color)', marginBottom: '0.6rem' }} />
        <div style={{ fontWeight: 600, color: 'var(--text-primary)', marginBottom: '0.3rem' }}>
          {readOnly ? 'No packages available yet' : 'No packages saved yet'}
        </div>
        <div style={{ fontSize: '0.85rem' }}>
          {readOnly
            ? 'Your clinic has not published any packages. Check back soon.'
            : 'Build one on the Packages tab and save it to see it here.'}
        </div>
      </div>
    );
  }

  const editingPackage = !readOnly && editingId != null
    ? packages.find((pkg) => pkg.id === editingId) || null
    : null;
  const editingBusy = editingPackage ? busyId === editingPackage.id : false;

  return (
    <>
    <div style={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: '0.65rem', marginBottom: '0.85rem' }}>
      <label style={{ position: 'relative', flex: '1 1 280px', minWidth: 0 }}>
        <span style={{ position: 'absolute', width: 1, height: 1, padding: 0, margin: -1, overflow: 'hidden', clip: 'rect(0, 0, 0, 0)', whiteSpace: 'nowrap', border: 0 }}>
          Search offered packages
        </span>
        <Search
          size={16}
          aria-hidden="true"
          style={{ position: 'absolute', left: 12, top: '50%', transform: 'translateY(-50%)', color: 'var(--text-secondary)', pointerEvents: 'none' }}
        />
        <input
          type="search"
          aria-label="Search offered packages"
          placeholder="Search packages or included services…"
          value={searchQuery}
          onChange={(event) => setSearchQuery(event.target.value)}
          style={{ width: '100%', minHeight: 40, boxSizing: 'border-box', padding: '0.55rem 0.75rem 0.55rem 2.25rem', border: '1px solid var(--border-color)', borderRadius: 9, background: 'var(--bg-color)', color: 'var(--text-primary)', fontSize: '0.82rem', outlineColor: 'var(--primary-color, var(--accent-color))' }}
        />
      </label>
      <span role="status" aria-live="polite" style={{ flex: '1 0 auto', color: 'var(--text-secondary)', fontSize: '0.75rem', textAlign: 'right' }}>
        {filteredPackages.length} {filteredPackages.length === 1 ? 'package' : 'packages'}
      </span>
    </div>
    <div
      data-testid="active-packages-list"
      style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(min(100%, 270px), 1fr))', gap: '0.8rem' }}
    >
      {filteredPackages.length === 0 ? (
        <div style={{ gridColumn: '1 / -1', padding: '2rem 1rem', textAlign: 'center', color: 'var(--text-secondary)' }}>
          <div style={{ color: 'var(--text-primary)', fontWeight: 600 }}>No matching packages</div>
          <div style={{ marginTop: '0.3rem', fontSize: '0.82rem' }}>Try another package or service name.</div>
        </div>
      ) : filteredPackages.map((pkg) => {
        const busy = busyId === pkg.id;
        // What the card shows: the row as loaded, with an in-flight toggle
        // applied on top so the badge and the button label change on click.
        const view = optimistic[pkg.id] ? { ...pkg, ...optimistic[pkg.id] } : pkg;
        return (
          <div
            key={pkg.id}
            className="glass"
            data-testid={`package-card-${pkg.id}`}
            style={{
              padding: '0.95rem',
              borderRadius: 12,
              display: 'flex',
              flexDirection: 'column',
              gap: '0.6rem',
              opacity: busy ? 0.72 : view.isActive ? 1 : 0.6,
              transition: 'opacity 180ms ease',
            }}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', gap: '0.6rem', alignItems: 'flex-start' }}>
              <div style={{ minWidth: 0 }}>
                <div style={{ fontWeight: 650, fontSize: '0.94rem', lineHeight: 1.35, color: 'var(--text-primary)' }}>{pkg.name}</div>
                {pkg.description && (
                  <div style={{ marginTop: '0.2rem', fontSize: '0.76rem', lineHeight: 1.4, color: 'var(--text-secondary)', display: '-webkit-box', WebkitLineClamp: 2, WebkitBoxOrient: 'vertical', overflow: 'hidden' }}>
                    {pkg.description}
                  </div>
                )}
              </div>
              <div style={{ display: 'flex', justifyContent: 'flex-end', flexWrap: 'wrap', gap: '0.25rem', flexShrink: 0, maxWidth: '42%' }}>
                {!view.isActive && <Badge tone="muted">Retired</Badge>}
                {view.isActive && view.isPublic && <Badge tone="success">Live</Badge>}
                {view.isActive && !view.isPublic && <Badge tone="warn">Draft</Badge>}
                {/* A package past its sell-by is already gone from the customer
                    catalog — say so here rather than leaving staff to wonder
                    why a "Live" package isn't showing up. */}
                {view.isActive && pastSellBy(pkg.sellByDate) && <Badge tone="warn">Past sell-by</Badge>}
              </div>
            </div>

            <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.3rem' }}>
              {pkg.services.slice(0, 3).map((s) => (
                <span
                  key={s.id}
                  style={{
                    fontSize: '0.68rem',
                    padding: '0.15rem 0.4rem',
                    borderRadius: 999,
                    background: 'var(--subtle-bg-3)',
                    border: '1px solid var(--border-color)',
                  }}
                >
                  {s.name}
                  {pkg.serviceSessions?.[s.id] ? ` × ${pkg.serviceSessions[s.id]}` : ''}
                </span>
              ))}
              {pkg.services.length > 3 && (
                <span style={{ fontSize: '0.68rem', padding: '0.15rem 0.4rem', borderRadius: 999, color: 'var(--text-secondary)', background: 'var(--subtle-bg)' }}>
                  +{pkg.services.length - 3} more
                </span>
              )}
            </div>

            {/* The stored price is a snapshot. If a bundled service has since
                been deleted, say so rather than quietly showing a total that
                no longer adds up from the catalog. */}
            {pkg.missingServiceIds?.length > 0 && (
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: '0.35rem',
                  fontSize: '0.72rem',
                  color: '#f59e0b',
                }}
              >
                <AlertTriangle size={12} />
                {pkg.missingServiceIds.length} bundled service(s) no longer in the catalog
              </div>
            )}

            <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.35rem 0.7rem', fontSize: '0.74rem', color: 'var(--text-secondary)' }}>
              {/* `sessions` is the number of VISITS the patient books, which
                  is what the counter counts down. With services sharing a
                  sitting that is fewer than the treatment runs they cover, so
                  both numbers are printed — 4 visits is not 7 runs. */}
              <span>
                {pkg.sessions} {pkg.sessions === 1 ? 'visit' : 'visits'}
                {pkg.serviceSessions && pkg.services.length > 1
                  ? ` · ${pkg.services.map((s) => pkg.serviceSessions[s.id] ?? 0).join(' + ')} = ${
                      pkg.serviceSessionTotal ?? pkg.sessions
                    } sessions`
                  : ''}
              </span>
              {pkg.sessionMode === 'separate' && <span>One service per visit</span>}
              {pkg.discountPercent > 0 && <span>{pkg.discountPercent}% off</span>}
              {pkg.taxPercent > 0 && <span>+{pkg.taxPercent}% tax</span>}
            </div>

            {(pkg.validityDays || pkg.sellByDate) && (
              <div
                style={{
                  display: 'flex',
                  flexWrap: 'wrap',
                  alignItems: 'center',
                  gap: '0.5rem',
                  fontSize: '0.72rem',
                  color: pastSellBy(pkg.sellByDate) ? '#f59e0b' : 'var(--text-secondary)',
                }}
              >
                <CalendarClock size={12} />
                {pkg.validityDays && <span>Valid {validityLabel(pkg.validityDays)} after purchase</span>}
                {pkg.sellByDate && (
                  <span>
                    {!pastSellBy(pkg.sellByDate)
                      ? `Sell by ${formatDate(pkg.sellByDate)}`
                      /* Published but past its sell-by is the confusing state:
                         the card says "Live" while the customer catalog has
                         already dropped it. Spell out the consequence. */
                      : pkg.isPublic
                        ? `Hidden from customers — sell-by ${formatDate(pkg.sellByDate)} has passed`
                        : `Sell-by ${formatDate(pkg.sellByDate)} has passed`}
                  </span>
                )}
              </div>
            )}

            <div style={{ display: 'flex', alignItems: 'baseline', gap: '0.5rem', marginTop: '0.1rem', paddingTop: '0.55rem', borderTop: '1px solid var(--border-color)' }}>
              <span style={{ fontSize: '1.2rem', fontWeight: 700, color: 'var(--accent-color)' }}>
                ₹{Math.round(pkg.price).toLocaleString('en-IN')}
              </span>
              {pkg.grossPrice > pkg.price && (
                <span style={{ fontSize: '0.8rem', color: 'var(--text-secondary)', textDecoration: 'line-through' }}>
                  ₹{Math.round(pkg.grossPrice).toLocaleString('en-IN')}
                </span>
              )}
            </div>

            {/* What a buyer needs after paying: that it is theirs, how much
                of it is left, and the date it stops being usable. Without this
                the card looked identical before and after the purchase. */}
            {readOnly && pkg.ownedPlan && (
              <div
                data-testid={`package-owned-${pkg.id}`}
                style={{
                  marginTop: '0.5rem',
                  padding: '0.6rem 0.7rem',
                  borderRadius: 8,
                  background: 'rgba(16,185,129,0.10)',
                  border: '1px solid rgba(16,185,129,0.28)',
                  display: 'grid',
                  gap: '0.25rem',
                  fontSize: '0.75rem',
                }}
              >
                <span style={{ display: 'flex', alignItems: 'center', gap: '0.35rem', color: '#10b981', fontWeight: 600 }}>
                  <CheckCircle2 size={13} /> You bought this
                </span>
                <span style={{ color: 'var(--text-secondary)' }}>
                  {Math.max(0, pkg.ownedPlan.totalSessions - pkg.ownedPlan.completedSessions)} of{' '}
                  {pkg.ownedPlan.totalSessions} sessions left
                  {pkg.ownedPlan.startedAt ? ` · bought ${formatDate(pkg.ownedPlan.startedAt)}` : ''}
                </span>
                {pkg.ownedPlan.nextDueAt && (
                  <span style={{ color: planLapsed(pkg.ownedPlan) ? '#f59e0b' : 'var(--text-secondary)' }}>
                    {planLapsed(pkg.ownedPlan)
                      ? `Ran out on ${formatDate(pkg.ownedPlan.nextDueAt)} — ask the clinic before booking`
                      : `Book your sessions by ${formatDate(pkg.ownedPlan.nextDueAt)}`}
                  </span>
                )}
                {pkg.ownedPlan.nextDueAt && !planLapsed(pkg.ownedPlan) && (
                  <span
                    data-testid={`package-valid-till-${pkg.id}`}
                    style={{ fontSize: '0.68rem', color: 'var(--text-secondary)', lineHeight: 1.45 }}
                  >
                    Package valid till {formatDate(pkg.ownedPlan.nextDueAt)}.
                  </span>
                )}
                {!pkg.ownedPlan.nextDueAt && (
                  <span style={{ color: 'var(--text-secondary)' }}>No expiry — book whenever suits you</span>
                )}

                {/* Owning sessions is only useful if you can ask to use one.
                    Hidden once they are all spent — there is nothing left to
                    book, and the Buy again button below is the real action. */}
                {onRequestSession
                  && pkg.ownedPlan.completedSessions < pkg.ownedPlan.totalSessions
                  && !planLapsed(pkg.ownedPlan) && (
                  <>
                    <button
                      type="button"
                      onClick={() => onRequestSession(pkg)}
                      data-testid={`package-request-session-${pkg.id}`}
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        gap: '0.35rem',
                        marginTop: '0.35rem',
                        padding: '0.45rem 0.75rem',
                        background: 'rgba(16,185,129,0.16)',
                        border: '1px solid rgba(16,185,129,0.4)',
                        borderRadius: 7,
                        color: '#10b981',
                        fontSize: '0.75rem',
                        fontWeight: 600,
                        cursor: 'pointer',
                      }}
                    >
                      <CalendarPlus size={13} /> Request a session
                    </button>
                    {pkg.ownedPlan.nextDueAt && (
                      <span
                        data-testid={`package-valid-till-${pkg.id}`}
                        style={{ fontSize: '0.68rem', color: 'var(--text-secondary)', lineHeight: 1.45 }}
                      >
                        Package valid till {formatDate(pkg.ownedPlan.nextDueAt)}.
                      </span>
                    )}
                  </>
                )}
              </div>
            )}

            {/* The customer's only action. Price and tax are recomputed
                server-side at checkout — this button carries no amount.
                Hidden while they still hold usable sessions from this package:
                the server refuses that purchase, and offering a button that
                cannot work is worse than offering none. It returns once the
                sessions are spent or the window has closed. */}
            {readOnly && onBuy && view.isActive && !holdsUsableSessions(pkg.ownedPlan) && (
              <button
                type="button"
                disabled={buyingId != null}
                onClick={() => onBuy(pkg)}
                data-testid={`package-buy-${pkg.id}`}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: '0.4rem',
                  marginTop: '0.6rem',
                  padding: '0.55rem 1rem',
                  width: '100%',
                  background: pkg.ownedPlan ? 'transparent' : 'var(--accent-color)',
                  border: pkg.ownedPlan ? '1px solid var(--border-color)' : 'none',
                  borderRadius: 8,
                  color: pkg.ownedPlan ? 'var(--text-secondary)' : '#fff',
                  fontSize: '0.85rem',
                  fontWeight: 600,
                  cursor: buyingId != null ? 'not-allowed' : 'pointer',
                  opacity: buyingId != null && buyingId !== pkg.id ? 0.6 : 1,
                }}
              >
                {buyingId === pkg.id ? (
                  <>
                    <Loader size={14} style={{ animation: 'spin 1s linear infinite' }} /> Opening checkout…
                  </>
                ) : (
                  <>
                    <ShoppingBag size={14} /> {pkg.ownedPlan ? 'Buy again' : 'Buy package'}
                  </>
                )}
              </button>
            )}

            {!readOnly && (
              <div style={{ display: 'flex', alignItems: 'center', gap: '0.4rem', marginTop: '0.1rem', flexWrap: 'wrap' }}>
                {view.isActive && (
                  <ActionBtn
                    disabled={busy}
                    onClick={(event) => beginEdit(pkg, event.currentTarget)}
                    testId={`package-edit-${pkg.id}`}
                    icon={<Pencil size={13} />}
                  >
                    Edit
                  </ActionBtn>
                )}
                {view.isActive && (
                  <ActionBtn
                    disabled={busy}
                    onClick={() => patch(
                      pkg,
                      { isPublic: !view.isPublic },
                      view.isPublic ? `"${pkg.name}" hidden from customers` : `"${pkg.name}" published`,
                      { isPublic: !view.isPublic },
                    )}
                    testId={`package-publish-${pkg.id}`}
                    icon={view.isPublic ? <EyeOff size={13} /> : <Eye size={13} />}
                  >
                    {view.isPublic ? 'Unpublish' : 'Publish'}
                  </ActionBtn>
                )}
                {view.isActive ? (
                  <ActionBtn
                    disabled={busy}
                    onClick={() => remove(pkg)}
                    testId={`package-retire-${pkg.id}`}
                    icon={<Archive size={13} />}
                  >
                    Retire
                  </ActionBtn>
                ) : (
                  <ActionBtn
                    disabled={busy}
                    onClick={() => patch(pkg, { isActive: true }, `"${pkg.name}" restored`, { isActive: true })}
                    testId={`package-restore-${pkg.id}`}
                    icon={<RotateCcw size={13} />}
                  >
                    Restore
                  </ActionBtn>
                )}
              </div>
            )}
          </div>
        );
      })}
    </div>
    {editingPackage && editDraft && createPortal(
      <div
        data-testid={`package-edit-overlay-${editingPackage.id}`}
        onMouseDown={(event) => {
          if (event.target === event.currentTarget) cancelEdit();
        }}
        style={{
          position: 'fixed',
          inset: 0,
          zIndex: 1400,
          display: 'grid',
          placeItems: 'center',
          padding: '1rem',
          background: 'rgba(18, 22, 20, 0.54)',
          backdropFilter: 'blur(3px)',
        }}
      >
        <section
          ref={dialogRef}
          role="dialog"
          aria-modal="true"
          aria-labelledby={`package-edit-title-${editingPackage.id}`}
          tabIndex={-1}
          data-testid={`package-terms-${editingPackage.id}`}
          style={{
            width: 'min(100%, 540px)',
            maxHeight: 'min(88vh, 760px)',
            overflowY: 'auto',
            padding: '1.25rem',
            border: '1px solid var(--border-color)',
            borderRadius: 14,
            background: 'var(--surface-color, var(--subtle-bg))',
            color: 'var(--text-primary)',
            boxShadow: '0 24px 70px rgba(0,0,0,0.28)',
            outline: 'none',
          }}
        >
          <header style={{ display: 'flex', alignItems: 'flex-start', gap: '0.9rem', marginBottom: '1.1rem' }}>
            <div style={{ minWidth: 0 }}>
              <h2 id={`package-edit-title-${editingPackage.id}`} style={{ margin: 0, fontSize: '1.05rem', fontWeight: 650 }}>
                Edit package settings
              </h2>
              <div style={{ marginTop: '0.2rem', fontSize: '0.82rem', color: 'var(--text-secondary)' }}>
                {editingPackage.name}
              </div>
            </div>
            <button
              type="button"
              aria-label="Close package editor"
              disabled={editingBusy}
              onClick={cancelEdit}
              style={{ marginLeft: 'auto', flexShrink: 0, display: 'grid', placeItems: 'center', width: 32, height: 32, border: '1px solid var(--border-color)', borderRadius: 8, background: 'transparent', color: 'var(--text-secondary)', cursor: 'pointer' }}
            >
              <X size={16} />
            </button>
          </header>

          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: '0.85rem' }}>
            {editDraft.serviceSessions ? (
              <div style={{ ...termFieldStyle, gridColumn: '1 / -1' }}>
                Sessions per service
                <span style={{ fontWeight: 400, textTransform: 'none', letterSpacing: 0, color: 'var(--text-secondary)' }}>
                  {editingPackage.sessionMode === 'separate' ? 'Each service is its own visit.' : 'Services share a visit.'}
                </span>
                <div data-testid={`package-split-${editingPackage.id}`} style={{ display: 'grid', gap: '0.55rem', marginTop: '0.3rem' }}>
                  {editingPackage.services.map((service) => (
                    <label key={service.id} style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr) 5rem', alignItems: 'center', gap: '0.65rem', textTransform: 'none', letterSpacing: 0 }}>
                      <span style={{ color: 'var(--text-primary)', fontSize: '0.82rem' }}>{service.name}</span>
                      <input
                        type="number"
                        min={1}
                        max={MAX_SESSIONS}
                        step={1}
                        value={editDraft.serviceSessions[service.id] ?? ''}
                        disabled={editingBusy}
                        data-testid={`package-split-${editingPackage.id}-${service.id}`}
                        onChange={(event) => updateEditDraft({
                          serviceSessions: { ...editDraft.serviceSessions, [service.id]: event.target.value },
                        })}
                        style={termInputStyle}
                      />
                    </label>
                  ))}
                </div>
              </div>
            ) : (
              <label style={termFieldStyle}>
                Visits
                <input
                  type="number"
                  min={MIN_SESSIONS}
                  max={MAX_SESSIONS}
                  step={1}
                  value={editDraft.sessions}
                  disabled={editingBusy}
                  data-testid={`package-sessions-${editingPackage.id}`}
                  onChange={(event) => updateEditDraft({ sessions: event.target.value })}
                  style={termInputStyle}
                />
              </label>
            )}

            <label style={termFieldStyle}>
              Discount %
              <input
                type="number"
                min={0}
                max={100}
                step={1}
                value={editDraft.discountPercent}
                disabled={editingBusy}
                data-testid={`package-discount-${editingPackage.id}`}
                onChange={(event) => updateEditDraft({ discountPercent: event.target.value })}
                style={termInputStyle}
              />
            </label>

            <div style={termFieldStyle}>
              Tax
              <div data-testid={`package-tax-${editingPackage.id}`}>
                <SingleSelectDropdown
                  value={editDraft.taxPercent}
                  onChange={(value) => updateEditDraft({ taxPercent: Number(value) })}
                  options={TAX_OPTIONS}
                  disabled={editingBusy}
                  buttonStyle={{ height: 42, boxSizing: 'border-box', padding: '0.55rem 0.7rem', fontSize: '0.86rem' }}
                />
              </div>
            </div>

            <label style={{ ...termFieldStyle, gridColumn: '1 / -1' }}>
              Sell by
              <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr) 42px', gap: '0.45rem' }}>
                <input
                  ref={sellByInputRef}
                  type="date"
                  value={editDraft.sellByDate}
                  min={minSellByDate}
                  disabled={editingBusy}
                  aria-label="Sell-by date"
                  data-testid={`package-sellby-${editingPackage.id}`}
                  onChange={(event) => updateEditDraft({ sellByDate: event.target.value })}
                  style={{ ...termInputStyle, colorScheme: 'dark light' }}
                />
                <button
                  type="button"
                  onClick={openSellByPicker}
                  disabled={editingBusy}
                  aria-label="Choose sell-by date"
                  data-testid={`package-open-date-picker-${editingPackage.id}`}
                  style={{ display: 'grid', placeItems: 'center', width: 42, height: 42, padding: 0, border: '1px solid var(--border-color)', borderRadius: 7, background: 'var(--surface-color, var(--subtle-bg-3))', color: 'var(--text-secondary)', cursor: editingBusy ? 'not-allowed' : 'pointer' }}
                >
                  <CalendarDays size={17} />
                </button>
              </div>
            </label>
          </div>

          <p style={{ margin: '0.9rem 0', fontSize: '0.74rem', lineHeight: 1.5, color: 'var(--text-secondary)' }}>
            Changing sessions or discount re-prices this package at today&rsquo;s service prices. Packages already bought keep the price they were sold at.
          </p>
          <footer style={{ display: 'flex', justifyContent: 'flex-end', gap: '0.55rem', paddingTop: '0.85rem', borderTop: '1px solid var(--border-color)' }}>
            <ActionBtn
              disabled={editingBusy}
              onClick={cancelEdit}
              testId={`package-cancel-edit-${editingPackage.id}`}
              icon={<X size={13} />}
            >
              Cancel
            </ActionBtn>
            <button
              type="button"
              onClick={() => saveEdit(editingPackage)}
              disabled={editingBusy}
              data-testid={`package-save-${editingPackage.id}`}
              style={{ display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: '0.35rem', padding: '0.48rem 0.8rem', border: 0, borderRadius: 7, background: 'var(--primary-color, var(--accent-color))', color: '#fff', fontSize: '0.78rem', fontWeight: 600, cursor: editingBusy ? 'not-allowed' : 'pointer' }}
            >
              <Save size={14} /> {editingBusy ? 'Saving...' : 'Save changes'}
            </button>
          </footer>
        </section>
      </div>,
      document.body,
    )}
    </>
  );
}

const termFieldStyle = {
  display: 'grid',
  gap: '0.35rem',
  fontSize: '0.78rem',
  fontWeight: 600,
  textTransform: 'none',
  letterSpacing: 0,
  color: 'var(--text-secondary)',
};

const termInputStyle = {
  minWidth: 0,
  height: 42,
  padding: '0.55rem 0.7rem',
  background: 'var(--subtle-bg-3)',
  border: '1px solid var(--border-color)',
  borderRadius: 6,
  color: 'var(--text-primary)',
  fontSize: '0.86rem',
  width: '100%',
  boxSizing: 'border-box',
};

function Badge({ tone, children }) {
  const palette = {
    success: { fg: '#10b981', bg: 'rgba(16,185,129,0.12)' },
    warn: { fg: '#f59e0b', bg: 'rgba(245,158,11,0.12)' },
    muted: { fg: 'var(--text-secondary)', bg: 'var(--subtle-bg-3)' },
  }[tone];
  return (
    <span
      style={{
        fontSize: '0.65rem',
        fontWeight: 600,
        padding: '0.15rem 0.45rem',
        borderRadius: 999,
        color: palette.fg,
        background: palette.bg,
        whiteSpace: 'nowrap',
        // Live ⇄ Draft is a state change worth seeing happen, not a snap.
        transition: 'color 180ms ease, background 180ms ease',
        animation: 'fadeIn 180ms ease-out',
      }}
    >
      {children}
    </span>
  );
}

function ActionBtn({ children, icon, onClick, disabled, testId }) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      data-testid={testId}
      className="btn-secondary"
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        gap: '0.3rem',
        padding: '0.3rem 0.6rem',
        fontSize: '0.75rem',
      }}
    >
      {icon} {children}
    </button>
  );
}
