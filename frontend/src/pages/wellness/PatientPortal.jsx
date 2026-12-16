import { useEffect, useState, useCallback, useMemo } from 'react';
import {
  HeartPulse,
  Phone,
  LogOut,
  FileText,
  Pill,
  ClipboardList,
  ShieldCheck,
  Download,
  Calendar as CalendarIcon,
  ShoppingBag,
  Bell,
  CheckCheck,
} from 'lucide-react';
import { useNotify } from '../../utils/notify';
import { formatDate } from '../../utils/date';
import MyBookings from './MyBookings';

const PORTAL_TOKEN_KEY = 'patientPortalToken';
const PORTAL_NAME_KEY = 'patientPortalName';
const CLINIC_ACCESS_EXPIRED_EVENT = 'wellness:clinic-subscription-expired';

// Standalone portal fetch — uses its own Bearer token, not the staff CRM token.
const portalFetch = async (url, token, options = {}) => {
  const headers = {
    'Content-Type': 'application/json',
    ...(options.headers || {}),
  };
  if (token) headers['Authorization'] = `Bearer ${token}`;
  const r = await fetch(url, { ...options, headers });
  if (!r.ok) {
    const data = await r.json().catch(() => ({}));
    if (r.status === 402 && data.code === 'CLINIC_SUBSCRIPTION_EXPIRED') {
      window.dispatchEvent(new Event(CLINIC_ACCESS_EXPIRED_EVENT));
    }
    throw new Error(data.error || data.message || 'Request failed');
  }
  if (r.status === 204) return true;
  // For binary responses (PDFs) caller handles separately.
  const ct = r.headers.get('content-type') || '';
  if (ct.includes('application/json')) return r.json();
  return r;
};

function Login({ onSuccess }) {
  const [phone, setPhone] = useState('');
  const [otp, setOtp] = useState('');
  const [stage, setStage] = useState('phone'); // phone, otp
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  // Agent B: real SMS-based OTP — resend cooldown (seconds remaining).
  const [resendIn, setResendIn] = useState(0);

  // T1.2: probe whether the SMS provider is configured before showing the
  // OTP form. If not, the request-otp endpoint silently queues a message
  // that's never delivered; better to render a graceful-degrade notice
  // that points patients at their clinic. null = still loading.
  const [smsConfigured, setSmsConfigured] = useState(null);
  useEffect(() => {
    let cancelled = false;
    fetch('/api/wellness/portal/health')
      .then((r) => (r.ok ? r.json() : { smsConfigured: false }))
      .then((d) => { if (!cancelled) setSmsConfigured(!!d?.smsConfigured); })
      .catch(() => { if (!cancelled) setSmsConfigured(false); });
    return () => { cancelled = true; };
  }, []);

  // Tick the resend cooldown.
  useEffect(() => {
    if (resendIn <= 0) return;
    const t = setTimeout(() => setResendIn((s) => Math.max(0, s - 1)), 1000);
    return () => clearTimeout(t);
  }, [resendIn]);

  const requestOtp = async () => {
    setErr('');
    const digits = phone.replace(/\D/g, '');
    if (digits.length < 10) {
      setErr('Enter a valid 10-digit phone number');
      return false;
    }
    setBusy(true);
    try {
      await portalFetch('/api/wellness/portal/login/request-otp', null, {
        method: 'POST',
        body: JSON.stringify({ phone }),
      });
      setResendIn(30);
      return true;
    } catch (ex) {
      setErr(ex.message || 'Failed to send code');
      return false;
    } finally {
      setBusy(false);
    }
  };

  const sendOtp = async (e) => {
    e.preventDefault();
    const ok = await requestOtp();
    if (ok) setStage('otp');
  };

  const resend = async () => {
    if (resendIn > 0 || busy) return;
    setOtp('');
    await requestOtp();
  };

  const verify = async (e) => {
    e.preventDefault();
    if (!/^\d{4}$/.test(otp)) {
      setErr('Enter the 4-digit code');
      return;
    }
    setBusy(true);
    setErr('');
    try {
      const d = await portalFetch('/api/wellness/portal/login/verify-otp', null, {
        method: 'POST',
        body: JSON.stringify({ phone, otp }),
      });
      localStorage.setItem(PORTAL_TOKEN_KEY, d.token);
      localStorage.setItem(PORTAL_NAME_KEY, d.patient?.name || '');
      onSuccess(d.token, d.patient);
    } catch (ex) {
      // Friendly message for the most common failure modes.
      const msg = ex.message || '';
      if (/expired|invalid/i.test(msg)) {
        setErr('Invalid or expired code. Try resending.');
      } else {
        setErr(msg || 'Login failed');
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      style={{
        minHeight: '100vh',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: '2rem',
        background: 'var(--bg-color, #0b1220)',
      }}
    >
      <div
        className="glass"
        style={{ padding: '2rem', width: '100%', maxWidth: 420, borderRadius: 16 }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', marginBottom: '0.5rem' }}>
          <HeartPulse size={24} color="#ef4444" />
          <h1 style={{ fontSize: '1.5rem', fontWeight: 600 }}>Patient Portal</h1>
        </div>
        <p style={{ color: 'var(--text-secondary)', fontSize: '0.9rem', marginBottom: '1.5rem' }}>
          Access your visits, prescriptions, and treatment plans securely.
        </p>

        {smsConfigured === false && (
          <div
            role="alert"
            data-testid="portal-sms-unavailable"
            style={{
              background: 'rgba(239, 68, 68, 0.08)',
              border: '1px solid rgba(239, 68, 68, 0.35)',
              color: 'var(--text-primary, #1f2937)',
              padding: '1rem',
              borderRadius: 10,
              fontSize: '0.85rem',
              lineHeight: 1.5,
            }}
          >
            <strong style={{ display: 'block', marginBottom: '0.35rem' }}>
              Phone-OTP login is temporarily unavailable.
            </strong>
            Please contact your clinic for help accessing your records.
          </div>
        )}

        {smsConfigured !== false && stage === 'phone' && (
          <form onSubmit={sendOtp}>
            <label
              style={{
                fontSize: '0.8rem',
                color: 'var(--text-secondary)',
                display: 'block',
                marginBottom: '0.35rem',
              }}
            >
              Phone number
            </label>
            <input
              autoFocus
              placeholder="10-digit mobile number"
              value={phone}
              onChange={(e) => setPhone(e.target.value)}
              style={inputStyle}
            />
            {err && <div style={errStyle}>{err}</div>}
            <button type="submit" disabled={busy} style={btnStyle}>
              {busy ? 'Sending…' : 'Send code'}
            </button>
          </form>
        )}

        {stage === 'otp' && (
          <form onSubmit={verify}>
            <div style={{ fontSize: '0.85rem', color: 'var(--text-secondary)', marginBottom: '0.5rem' }}>
              Enter the 4-digit code we sent to <strong>{phone}</strong>.
            </div>
            <label
              style={{
                fontSize: '0.8rem',
                color: 'var(--text-secondary)',
                display: 'block',
                marginBottom: '0.35rem',
              }}
            >
              Verification code
            </label>
            <input
              autoFocus
              maxLength={4}
              placeholder="4-digit code"
              value={otp}
              onChange={(e) => setOtp(e.target.value.replace(/\D/g, ''))}
              style={{ ...inputStyle, letterSpacing: '0.5em', textAlign: 'center', fontSize: '1.2rem' }}
            />
            {err && <div style={errStyle}>{err}</div>}
            <button type="submit" disabled={busy} style={btnStyle}>
              {busy ? 'Verifying…' : 'Verify & enter'}
            </button>
            {/* Agent B: Resend OTP with 30s cooldown */}
            <button
              type="button"
              onClick={resend}
              disabled={resendIn > 0 || busy}
              style={{
                marginTop: '0.5rem',
                width: '100%',
                padding: '0.5rem',
                background: 'transparent',
                border: 'none',
                color: resendIn > 0 ? 'var(--text-secondary)' : 'var(--accent-color)',
                fontSize: '0.85rem',
                cursor: resendIn > 0 || busy ? 'not-allowed' : 'pointer',
              }}
            >
              {resendIn > 0 ? `Resend in ${resendIn}s` : 'Resend OTP'}
            </button>
            <button
              type="button"
              onClick={() => {
                setStage('phone');
                setOtp('');
                setErr('');
              }}
              style={{
                marginTop: '0.25rem',
                width: '100%',
                padding: '0.5rem',
                background: 'transparent',
                border: 'none',
                color: 'var(--text-secondary)',
                fontSize: '0.85rem',
                cursor: 'pointer',
              }}
            >
              Change phone number
            </button>
          </form>
        )}
      </div>
    </div>
  );
}

function Dashboard({ token, onLogout }) {
  const notify = useNotify();
  const [tab, setTab] = useState('visits');
  const [me, setMe] = useState(null);
  const [prescriptions, setPrescriptions] = useState([]);
  const [consents, setConsents] = useState([]);
  const [consentViewing, setConsentViewing] = useState(null);
  const [products, setProducts] = useState([]);
  const [productCategories, setProductCategories] = useState([]);
  const [productCategoryFilter, setProductCategoryFilter] = useState('');
  // Patient permission set resolved from /portal/me/permissions. Driven by
  // the tenant's CUSTOMER role permissions (see backend/lib/portalPermissions.js).
  // Tabs that require a permission render only when that permission is in
  // this set — the backend still enforces the same gate, this is just
  // sidebar/tab visibility.
  const [permissions, setPermissions] = useState(null);
  const [loading, setLoading] = useState(true);
  // Patient notification inbox (Option A). Always available to a logged-in
  // patient — no permission gate — so no hasPerm dependency here.
  const [notifications, setNotifications] = useState([]);
  const [unreadCount, setUnreadCount] = useState(0);

  const hasPerm = useCallback(
    (key) => Array.isArray(permissions) && permissions.includes(key),
    [permissions],
  );

  const loadAll = useCallback(async ({ signal } = {}) => {
    setLoading(true);
    try {
      // Always-permitted fetches first (profile + permissions). Without
      // permissions resolved we can't decide whether to attempt the Rx
      // fetch, so this MUST resolve before the gated calls below.
      const [m, perms] = await Promise.all([
        portalFetch('/api/wellness/portal/me', token),
        portalFetch('/api/wellness/portal/me/permissions', token),
      ]);
      if (signal?.aborted) return;
      const permList = Array.isArray(perms?.permissions) ? perms.permissions : [];
      setMe(m);
      setPermissions(permList);

      // Notification inbox — ungated (any logged-in patient). Non-fatal: a
      // failure leaves the inbox empty without breaking the rest of the portal.
      try {
        const n = await portalFetch('/api/wellness/portal/me/notifications', token);
        if (!signal?.aborted) {
          setNotifications(Array.isArray(n?.notifications) ? n.notifications : []);
          setUnreadCount(typeof n?.unreadCount === 'number' ? n.unreadCount : 0);
        }
      } catch (_nEx) {
        if (!signal?.aborted) {
          setNotifications([]);
          setUnreadCount(0);
        }
      }

      // Visits/appointments fetching moved into the embedded
      // <MyBookings /> component which hits the new
      // /portal/appointments endpoints. Rx fetch stays gated on
      // `my_prescriptions.read` so we don't surface a 403 toast on
      // tenants where the permission is revoked.
      if (permList.includes('my_prescriptions.read')) {
        try {
          const p = await portalFetch('/api/wellness/portal/prescriptions', token);
          if (!signal?.aborted) setPrescriptions(p || []);
        } catch (rxEx) {
          if (signal?.aborted) return;
          // 403 here means the permission was revoked between the perms
          // fetch and the Rx fetch (rare race). Treat as "no access" and
          // leave the list empty; the tab is already hidden by hasPerm.
          if (!/forbidden|denied/i.test(rxEx.message || '')) throw rxEx;
        }
      } else if (!signal?.aborted) {
        setPrescriptions([]);
      }

      // Signed consent forms are gated by the CUSTOMER role and remain
      // patient-scoped in the portal endpoint.
      if (permList.includes('consents.read')) {
        try {
          const c = await portalFetch('/api/wellness/portal/consents', token);
          if (!signal?.aborted) setConsents(Array.isArray(c) ? c : []);
        } catch (consentEx) {
          if (signal?.aborted) return;
          if (!/forbidden|denied/i.test(consentEx.message || '')) throw consentEx;
        }
      } else if (!signal?.aborted) {
        setConsents([]);
      }

      // Shop catalogue — gated on products.read against the CUSTOMER role.
      // Backend filters to active, sale-only products; we render only safe
      // fields (no SKU / stock / purchase price) so even a misconfigured
      // grant can't leak internal inventory data.
      if (permList.includes('products.read')) {
        try {
          const [shop, cats] = await Promise.all([
            portalFetch('/api/wellness/portal/products', token),
            portalFetch('/api/wellness/portal/product-categories', token),
          ]);
          if (!signal?.aborted) {
            setProducts(Array.isArray(shop) ? shop : []);
            setProductCategories(Array.isArray(cats) ? cats : []);
          }
        } catch (shopEx) {
          if (signal?.aborted) return;
          if (!/forbidden|denied/i.test(shopEx.message || '')) throw shopEx;
        }
      } else if (!signal?.aborted) {
        setProducts([]);
        setProductCategories([]);
      }
    } catch (ex) {
      if (!signal?.aborted && /token/i.test(ex.message)) onLogout();
    } finally {
      if (!signal?.aborted) setLoading(false);
    }
  }, [token, onLogout]);

  useEffect(() => {
    const ctrl = new AbortController();
    loadAll({ signal: ctrl.signal });
    return () => ctrl.abort();
  }, [loadAll]);

  // Mark ONE notification read (optimistic; backend is the source of truth).
  // No-op if already read so the unread count never drifts negative.
  const markNotificationRead = useCallback(async (id) => {
    setNotifications((prev) => {
      const item = prev.find((n) => n.id === id);
      if (!item || item.isRead) return prev;
      setUnreadCount((c) => Math.max(0, c - 1));
      return prev.map((n) => (n.id === id ? { ...n, isRead: true } : n));
    });
    try {
      await portalFetch(`/api/wellness/portal/me/notifications/${id}/read`, token, { method: 'PUT' });
    } catch (_e) {
      /* optimistic UI already applied; a transient failure self-heals on next load */
    }
  }, [token]);

  const markAllNotificationsRead = useCallback(async () => {
    setNotifications((prev) => prev.map((n) => ({ ...n, isRead: true })));
    setUnreadCount(0);
    try {
      await portalFetch('/api/wellness/portal/me/notifications/mark-all-read', token, { method: 'POST' });
    } catch (_e) {
      /* optimistic; self-heals on next load */
    }
  }, [token]);

  const downloadRx = async (rxId) => {
    try {
      // Patient-portal tokens carry { patientId } not { userId }, so the
      // staff endpoint /api/wellness/prescriptions/:id/pdf rejects them.
      // The portal-specific endpoint at /api/wellness/portal/prescriptions/
      // :id/pdf uses verifyPatientToken and scopes to req.patient.id (so
      // patients can only fetch THEIR OWN prescriptions).
      const r = await fetch(`/api/wellness/portal/prescriptions/${rxId}/pdf`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (!r.ok) throw new Error('PDF download failed');
      const blob = await r.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `prescription-${rxId}.pdf`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
    } catch (ex) {
      notify.error(`Could not download: ${ex.message}`);
    }
  };

  const fetchConsentPdf = async (consent) => {
    const consentId = typeof consent === 'object' ? consent.id : consent;
    const path = consent?.source === 'signature'
      ? `/api/wellness/portal/signatures/${consent.signatureRequestId || consentId}/pdf`
      : `/api/wellness/portal/consents/${consentId}/pdf`;
    const r = await fetch(path, {
      headers: { Authorization: `Bearer ${token}` },
    });
    if (!r.ok) {
      const body = await r.json().catch(() => ({}));
      throw new Error(body.error || 'PDF download failed');
    }
    return URL.createObjectURL(await r.blob());
  };

  const downloadConsent = async (consent) => {
    try {
      const consentId = typeof consent === 'object' ? consent.id : consent;
      const url = await fetchConsentPdf(consent);
      const a = document.createElement('a');
      a.href = url;
      a.download = `consent-${consentId}.pdf`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
    } catch (ex) {
      notify.error(`Could not download: ${ex.message}`);
    }
  };

  const viewConsent = async (consent) => {
    try {
      const url = await fetchConsentPdf(consent);
      setConsentViewing({ consent, url });
    } catch (ex) {
      notify.error(`Could not view consent form: ${ex.message}`);
    }
  };

  const closeConsentViewer = () => {
    if (consentViewing?.url) URL.revokeObjectURL(consentViewing.url);
    setConsentViewing(null);
  };

  // Tab list — each entry can declare a `permission` it depends on.
  // Filter out tabs the patient lacks permission for so the nav doesn't
  // show a link the backend will 403 on. `permissions === null` (still
  // loading) hides gated tabs to avoid a flash of unavailable UI.
  // useMemo'd so the array reference stays stable across renders — the
  // useEffect below depends on `tabs` and would re-run every render
  // otherwise.
  const tabs = useMemo(() => {
    const allTabs = [
      { key: 'visits', label: 'My Visits', icon: CalendarIcon },
      { key: 'notifications', label: 'Notifications', icon: Bell },
      {
        key: 'prescriptions',
        label: 'Prescriptions',
        icon: Pill,
        permission: 'my_prescriptions.read',
      },
      {
        key: 'shop',
        label: 'Shop',
        icon: ShoppingBag,
        permission: 'products.read',
      },
      { key: 'plan', label: 'Treatment Plan', icon: ClipboardList },
      {
        key: 'consent',
        label: 'Consent Forms',
        icon: ShieldCheck,
        permission: 'consents.read',
      },
    ];
    return allTabs.filter((t) => !t.permission || hasPerm(t.permission));
  }, [hasPerm]);

  const filteredProducts = useMemo(() => {
    if (!productCategoryFilter) return products;
    const cid = parseInt(productCategoryFilter, 10);
    return products.filter((p) => p.category && p.category.id === cid);
  }, [products, productCategoryFilter]);

  // If the currently-selected tab got filtered out (permission revoked
  // mid-session, or initial load resolved without the grant), fall back
  // to the first visible tab so the main panel never tries to render a
  // hidden tab's content.
  useEffect(() => {
    if (permissions === null) return;
    if (!tabs.find((t) => t.key === tab)) {
      setTab(tabs[0]?.key || 'visits');
    }
  }, [permissions, tab, tabs]);

  return (
    <div style={{ minHeight: '100vh', background: 'var(--bg-color, #0b1220)' }}>
      <header
        style={{
          padding: '1rem 2rem',
          borderBottom: '1px solid rgba(255,255,255,0.08)',
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          flexWrap: 'wrap',
          gap: '1rem',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: '0.6rem' }}>
          <HeartPulse size={22} color="#ef4444" />
          <div>
            <div style={{ fontSize: '1.1rem', fontWeight: 600 }}>Patient Portal</div>
            {me && (
              <div style={{ fontSize: '0.8rem', color: 'var(--text-secondary)' }}>
                Welcome, {me.name}
                {me.phone && (
                  <>
                    {' '}
                    · <Phone size={10} style={{ verticalAlign: 'middle' }} /> {me.phone}
                  </>
                )}
              </div>
            )}
          </div>
        </div>
        <button
          onClick={onLogout}
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: '0.3rem',
            padding: '0.5rem 1rem',
            background: 'rgba(255,255,255,0.05)',
            border: '1px solid rgba(255,255,255,0.08)',
            borderRadius: 8,
            color: 'var(--text-primary)',
            cursor: 'pointer',
            fontSize: '0.85rem',
          }}
        >
          <LogOut size={14} /> Log out
        </button>
      </header>

      <div
        style={{
          display: 'flex',
          gap: '0.5rem',
          padding: '1rem 2rem 0 2rem',
          borderBottom: '1px solid rgba(255,255,255,0.06)',
          overflowX: 'auto',
        }}
      >
        {tabs.map((t) => {
          const Icon = t.icon;
          const active = tab === t.key;
          return (
            <button
              key={t.key}
              onClick={() => setTab(t.key)}
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: '0.35rem',
                padding: '0.6rem 1rem',
                background: active ? 'rgba(59, 130, 246, 0.15)' : 'transparent',
                border: 'none',
                borderBottom: active ? '2px solid #3b82f6' : '2px solid transparent',
                color: active ? 'var(--text-primary)' : 'var(--text-secondary)',
                cursor: 'pointer',
                fontSize: '0.9rem',
                fontWeight: 500,
                whiteSpace: 'nowrap',
              }}
            >
              <Icon size={15} /> {t.label}
              {t.key === 'notifications' && unreadCount > 0 && (
                <span
                  data-testid="portal-notif-badge"
                  style={{
                    marginLeft: 2,
                    minWidth: 18,
                    textAlign: 'center',
                    fontSize: '0.7rem',
                    fontWeight: 700,
                    background: '#ef4444',
                    color: '#fff',
                    borderRadius: 10,
                    padding: '0 0.35rem',
                    lineHeight: '1.5',
                  }}
                >
                  {unreadCount}
                </span>
              )}
            </button>
          );
        })}
      </div>

      <main style={{ padding: '1.5rem 2rem' }}>
        {loading && <div>Loading…</div>}

        {!loading && tab === 'visits' && (
          // Shared MyBookings component — same UI as /wellness/my-bookings
          // for authenticated CUSTOMER users. The portal shell passes a
          // fetcher bound to its own phone+OTP token so the component
          // hits /api/wellness/portal/appointments/* via verifyPatientToken
          // Path A. The Book CTA is hidden here — the phone+OTP shell
          // doesn't currently embed a booking flow.
          <MyBookings
            fetcher={(url, options = {}) => portalFetch(url, token, options)}
            hideBookCta={true}
          />
        )}

        {!loading && tab === 'notifications' && (
          <div style={{ display: 'grid', gap: '0.75rem' }}>
            {unreadCount > 0 && (
              <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
                <button
                  onClick={markAllNotificationsRead}
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: '0.3rem',
                    padding: '0.4rem 0.8rem',
                    background: 'rgba(255,255,255,0.05)',
                    border: '1px solid rgba(255,255,255,0.08)',
                    borderRadius: 6,
                    color: 'var(--text-primary)',
                    cursor: 'pointer',
                    fontSize: '0.8rem',
                  }}
                >
                  <CheckCheck size={14} /> Mark all read
                </button>
              </div>
            )}

            {notifications.length === 0 && (
              <div
                className="glass"
                style={{ padding: '1.5rem', textAlign: 'center', color: 'var(--text-secondary)' }}
              >
                No notifications yet.
              </div>
            )}

            {notifications.map((n) => (
              <div
                key={n.id}
                className="glass"
                style={{
                  padding: '1rem',
                  display: 'flex',
                  gap: '0.75rem',
                  alignItems: 'flex-start',
                  // Unread rows get an accent left-stripe + slightly stronger tint.
                  borderLeft: n.isRead ? '3px solid transparent' : '3px solid var(--accent-color)',
                  opacity: n.isRead ? 0.8 : 1,
                }}
              >
                {/* Unread dot */}
                <span
                  style={{
                    marginTop: 6,
                    width: 8,
                    height: 8,
                    borderRadius: '50%',
                    flexShrink: 0,
                    background: n.isRead ? 'transparent' : 'var(--accent-color)',
                    border: n.isRead ? '1px solid rgba(255,255,255,0.2)' : 'none',
                  }}
                />
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', gap: '1rem', flexWrap: 'wrap' }}>
                    <div style={{ fontWeight: 600, display: 'flex', alignItems: 'center', gap: '0.4rem' }}>
                      <Bell size={14} /> {n.title}
                    </div>
                    <span style={{ fontSize: '0.75rem', color: 'var(--text-secondary)', whiteSpace: 'nowrap' }}>
                      {formatDate(n.createdAt)}
                    </span>
                  </div>
                  <p style={{ fontSize: '0.85rem', color: 'var(--text-secondary)', marginTop: '0.35rem', lineHeight: 1.5 }}>
                    {n.message}
                  </p>
                  {!n.isRead && (
                    <button
                      onClick={() => markNotificationRead(n.id)}
                      style={{
                        marginTop: '0.5rem',
                        padding: '0.25rem 0.6rem',
                        background: 'transparent',
                        border: '1px solid rgba(255,255,255,0.12)',
                        borderRadius: 6,
                        color: 'var(--text-secondary)',
                        cursor: 'pointer',
                        fontSize: '0.75rem',
                      }}
                    >
                      Mark read
                    </button>
                  )}
                </div>
              </div>
            ))}
          </div>
        )}

        {!loading && tab === 'prescriptions' && (
          <div style={{ display: 'grid', gap: '0.75rem' }}>
            {prescriptions.length === 0 && (
              <div
                className="glass"
                style={{ padding: '1.5rem', textAlign: 'center', color: 'var(--text-secondary)' }}
              >
                No prescriptions yet.
              </div>
            )}
            {prescriptions.map((rx) => {
              let drugs = rx.drugs;
              if (typeof drugs === 'string') {
                try { drugs = JSON.parse(drugs || '[]'); } catch { drugs = []; }
              }
              if (!Array.isArray(drugs)) drugs = [];
              let products = rx.products;
              if (typeof products === 'string') {
                try { products = JSON.parse(products || '[]'); } catch { products = []; }
              }
              if (!Array.isArray(products)) products = [];
              return (
                <div key={rx.id} className="glass" style={{ padding: '1rem' }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: '1rem', flexWrap: 'wrap' }}>
                    <div>
                      <div style={{ fontWeight: 600, display: 'flex', alignItems: 'center', gap: '0.4rem' }}>
                        <Pill size={15} /> Prescription #{rx.id}
                      </div>
                      <div style={{ fontSize: '0.8rem', color: 'var(--text-secondary)', marginTop: '0.2rem' }}>
                        {formatDate(rx.createdAt)}
                        {rx.doctor?.name && ` · Dr ${rx.doctor.name}`}
                        {rx.visit?.service?.name && ` · ${rx.visit.service.name}`}
                      </div>
                    </div>
                    <button
                      onClick={() => downloadRx(rx.id)}
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        gap: '0.3rem',
                        padding: '0.4rem 0.8rem',
                        background: 'var(--accent-color)',
                        border: 'none',
                        borderRadius: 6,
                        color: '#fff',
                        cursor: 'pointer',
                        fontSize: '0.8rem',
                      }}
                    >
                      <Download size={13} /> PDF
                    </button>
                  </div>
                  {drugs.length > 0 && (
                    <ul
                      style={{
                        listStyle: 'none',
                        padding: 0,
                        marginTop: '0.75rem',
                        display: 'grid',
                        gap: '0.35rem',
                      }}
                    >
                      {drugs.map((d, i) => (
                        <li
                          key={i}
                          style={{
                            fontSize: '0.85rem',
                            padding: '0.4rem 0.6rem',
                            background: 'rgba(255,255,255,0.04)',
                            borderRadius: 6,
                          }}
                        >
                          <strong>{d.name}</strong>
                          {d.dosage && ` — ${d.dosage}`}
                          {d.frequency && `, ${d.frequency}`}
                          {d.duration && ` for ${d.duration}`}
                        </li>
                      ))}
                    </ul>
                  )}
                  {products.length > 0 && (
                    <div style={{ marginTop: drugs.length > 0 ? '0.5rem' : '0.75rem' }}>
                      <div style={{ fontSize: '0.75rem', color: 'var(--text-secondary)', marginBottom: '0.3rem' }}>Products</div>
                      <ul style={{ listStyle: 'none', padding: 0, margin: 0, display: 'grid', gap: '0.35rem' }}>
                        {products.map((product, i) => (
                          <li key={`${product.productId || product.name}-${i}`} style={{ fontSize: '0.85rem', padding: '0.4rem 0.6rem', background: 'rgba(255,255,255,0.04)', borderRadius: 6 }}>
                            <strong>{product.name}</strong>
                            {product.quantity && ` — Qty ${product.quantity}`}
                            {(product.volume || product.unit) && ` · ${[product.volume, product.unit].filter(Boolean).join(' ')}`}
                            {product.instructions && ` · ${product.instructions}`}
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}
                  {rx.instructions && (
                    <p style={{ fontSize: '0.85rem', color: 'var(--text-secondary)', marginTop: '0.6rem', lineHeight: 1.5 }}>
                      {rx.instructions}
                    </p>
                  )}
                </div>
              );
            })}
          </div>
        )}

        {!loading && tab === 'shop' && (
          <div>
            {productCategories.length > 0 && (
              <div
                style={{
                  display: 'flex',
                  gap: '0.5rem',
                  flexWrap: 'wrap',
                  marginBottom: '1rem',
                }}
              >
                <button
                  onClick={() => setProductCategoryFilter('')}
                  style={{
                    padding: '0.4rem 0.85rem',
                    borderRadius: 999,
                    border: '1px solid rgba(255,255,255,0.12)',
                    background: productCategoryFilter === '' ? 'rgba(59,130,246,0.2)' : 'transparent',
                    color: 'var(--text-primary)',
                    cursor: 'pointer',
                    fontSize: '0.8rem',
                  }}
                >
                  All
                </button>
                {productCategories.map((c) => (
                  <button
                    key={c.id}
                    onClick={() => setProductCategoryFilter(String(c.id))}
                    style={{
                      padding: '0.4rem 0.85rem',
                      borderRadius: 999,
                      border: '1px solid rgba(255,255,255,0.12)',
                      background:
                        productCategoryFilter === String(c.id)
                          ? 'rgba(59,130,246,0.2)'
                          : 'transparent',
                      color: 'var(--text-primary)',
                      cursor: 'pointer',
                      fontSize: '0.8rem',
                    }}
                  >
                    {c.name}
                  </button>
                ))}
              </div>
            )}

            {filteredProducts.length === 0 ? (
              <div
                className="glass"
                style={{
                  padding: '1.5rem',
                  textAlign: 'center',
                  color: 'var(--text-secondary)',
                }}
              >
                <ShoppingBag size={28} style={{ marginBottom: '0.5rem', opacity: 0.5 }} />
                <div>No products available right now.</div>
              </div>
            ) : (
              <div
                style={{
                  display: 'grid',
                  gridTemplateColumns:
                    'repeat(auto-fill, minmax(min(100%, 220px), 1fr))',
                  gap: '1rem',
                }}
              >
                {filteredProducts.map((p) => {
                  const onSale =
                    p.discountedPrice != null && p.discountedPrice < p.price;
                  return (
                    <div
                      key={p.id}
                      className="glass"
                      style={{
                        padding: '1rem',
                        display: 'flex',
                        flexDirection: 'column',
                        gap: '0.5rem',
                      }}
                    >
                      {p.imageUrl ? (
                        <img
                          src={p.imageUrl}
                          alt={p.name}
                          style={{
                            width: '100%',
                            aspectRatio: '1 / 1',
                            objectFit: 'cover',
                            borderRadius: 8,
                            background: 'rgba(255,255,255,0.04)',
                          }}
                        />
                      ) : (
                        <div
                          aria-hidden="true"
                          style={{
                            width: '100%',
                            aspectRatio: '1 / 1',
                            borderRadius: 8,
                            background: 'rgba(255,255,255,0.04)',
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'center',
                            color: 'var(--text-secondary)',
                          }}
                        >
                          <ShoppingBag size={32} opacity={0.4} />
                        </div>
                      )}
                      <div style={{ fontWeight: 600, lineHeight: 1.25 }}>{p.name}</div>
                      {p.brandName && (
                        <div
                          style={{
                            fontSize: '0.75rem',
                            color: 'var(--text-secondary)',
                          }}
                        >
                          {p.brandName}
                        </div>
                      )}
                      {p.description && (
                        <div
                          style={{
                            fontSize: '0.8rem',
                            color: 'var(--text-secondary)',
                            display: '-webkit-box',
                            WebkitLineClamp: 2,
                            WebkitBoxOrient: 'vertical',
                            overflow: 'hidden',
                          }}
                        >
                          {p.description}
                        </div>
                      )}
                      <div style={{ marginTop: 'auto', display: 'flex', alignItems: 'baseline', gap: '0.5rem' }}>
                        <span style={{ fontWeight: 700, fontSize: '1rem' }}>
                          ₹{(onSale ? p.discountedPrice : p.price).toFixed(2)}
                        </span>
                        {onSale && (
                          <span
                            style={{
                              fontSize: '0.8rem',
                              color: 'var(--text-secondary)',
                              textDecoration: 'line-through',
                            }}
                          >
                            ₹{p.price.toFixed(2)}
                          </span>
                        )}
                        {p.volume && p.unit && (
                          <span
                            style={{
                              fontSize: '0.75rem',
                              color: 'var(--text-secondary)',
                              marginLeft: 'auto',
                            }}
                          >
                            {p.volume} {p.unit}
                          </span>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        )}

        {!loading && tab === 'plan' && (
          <div
            className="glass"
            style={{ padding: '1.5rem', textAlign: 'center', color: 'var(--text-secondary)' }}
          >
            <ClipboardList size={28} style={{ marginBottom: '0.5rem', opacity: 0.5 }} />
            <div>Your treatment plan will appear here once your doctor shares one.</div>
          </div>
        )}

        {!loading && tab === 'consent' && (
          <div style={{ display: 'grid', gap: '0.75rem' }}>
            {consents.length === 0 && (
              <div className="glass" style={{ padding: '1.5rem', textAlign: 'center', color: 'var(--text-secondary)' }}>
                <FileText size={28} style={{ marginBottom: '0.5rem', opacity: 0.5 }} />
                <div>No signed consent forms yet.</div>
              </div>
            )}
            {consents.map((consent) => (
              <div key={consent.id} className="glass" style={{ padding: '1rem', display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '1rem', flexWrap: 'wrap' }}>
                <div>
                  <div style={{ fontWeight: 600, display: 'flex', alignItems: 'center', gap: '0.4rem' }}>
                    <ShieldCheck size={15} /> {consent.templateName || `Consent #${consent.id}`}
                  </div>
                  <div style={{ fontSize: '0.8rem', color: 'var(--text-secondary)', marginTop: '0.2rem' }}>
                    {consent.service?.name || 'Clinic consent'}
                    {consent.signedAt && ` · ${formatDate(consent.signedAt)}`}
                  </div>
                </div>
                <div style={{ display: 'flex', gap: '0.4rem' }}>
                  <button type="button" onClick={() => viewConsent(consent)} style={portalActionStyle}>
                    <FileText size={13} /> View
                  </button>
                  <button type="button" onClick={() => downloadConsent(consent)} style={portalActionStyle}>
                    <Download size={13} /> PDF
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </main>

      {consentViewing && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Consent form PDF"
          onClick={closeConsentViewer}
          style={{ position: 'fixed', inset: 0, zIndex: 1000, background: 'rgba(0,0,0,0.65)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '1rem' }}
        >
          <div className="glass" onClick={(e) => e.stopPropagation()} style={{ width: '100%', maxWidth: 900, height: '90vh', padding: '1rem', display: 'flex', flexDirection: 'column', gap: '0.75rem' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <strong>Consent form — {consentViewing.consent.templateName || `#${consentViewing.consent.id}`}</strong>
              <button type="button" onClick={closeConsentViewer} style={portalActionStyle}>Close</button>
            </div>
            <iframe title="Consent form PDF" src={consentViewing.url} style={{ flex: 1, width: '100%', border: '1px solid rgba(255,255,255,0.12)', borderRadius: 8 }} />
          </div>
        </div>
      )}
    </div>
  );
}

export default function PatientPortal() {
  const [token, setToken] = useState(() => localStorage.getItem(PORTAL_TOKEN_KEY));
  const [clinicUnavailable, setClinicUnavailable] = useState(false);

  useEffect(() => {
    const markUnavailable = () => setClinicUnavailable(true);
    window.addEventListener(CLINIC_ACCESS_EXPIRED_EVENT, markUnavailable);
    return () => window.removeEventListener(CLINIC_ACCESS_EXPIRED_EVENT, markUnavailable);
  }, []);

  const handleSuccess = (t) => setToken(t);
  const handleLogout = () => {
    localStorage.removeItem(PORTAL_TOKEN_KEY);
    localStorage.removeItem(PORTAL_NAME_KEY);
    setToken(null);
  };

  if (clinicUnavailable) {
    return (
      <div role="alert" style={{ minHeight: '100vh', display: 'grid', placeItems: 'center', padding: '2rem', textAlign: 'center' }}>
        <div>
          <h1>Patient portal temporarily unavailable</h1>
          <p>Please contact your clinic for assistance.</p>
        </div>
      </div>
    );
  }

  if (!token) return <Login onSuccess={handleSuccess} />;
  return <Dashboard token={token} onLogout={handleLogout} />;
}

const inputStyle = {
  width: '100%',
  padding: '0.65rem 0.85rem',
  background: 'rgba(255,255,255,0.05)',
  border: '1px solid rgba(255,255,255,0.08)',
  borderRadius: 8,
  color: 'var(--text-primary)',
  fontSize: '0.95rem',
  outline: 'none',
  boxSizing: 'border-box',
};

const btnStyle = {
  marginTop: '1rem',
  width: '100%',
  padding: '0.7rem',
  background: 'var(--accent-color)',
  color: '#fff',
  border: 'none',
  borderRadius: 8,
  fontSize: '0.95rem',
  fontWeight: 600,
  cursor: 'pointer',
};

const portalActionStyle = {
  display: 'inline-flex',
  alignItems: 'center',
  gap: '0.3rem',
  padding: '0.4rem 0.8rem',
  background: 'transparent',
  color: 'var(--primary-color, var(--accent-color))',
  border: '1px solid rgba(255,255,255,0.12)',
  borderRadius: 6,
  cursor: 'pointer',
  fontSize: '0.8rem',
};

const errStyle = {
  marginTop: '0.6rem',
  fontSize: '0.8rem',
  color: '#ef4444',
};
