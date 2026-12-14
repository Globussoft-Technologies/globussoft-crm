import { useEffect, useState } from "react";
import {
  AlertTriangle,
  Check,
  Copy,
  Link2Off,
  MessageCircle,
  ShieldCheck,
} from "lucide-react";
import { fetchApi } from "../utils/api";
import SettingsHelp from "./settings/SettingsHelp";
import "./WhatsAppMetaConfigCard.css";

// Per-tenant WhatsApp (Meta Cloud API) configuration.
//
// Every organization brings its OWN Meta app + WhatsApp Business Account —
// there is no shared platform number. Credentials are validated against Meta
// before the integration is marked connected, encrypted at rest, and returned
// masked (`****1234`); the plaintext access token never comes back to the
// browser after it is saved.
//
// The three field groups below are deliberate: operators consistently get
// stuck not knowing which value they invent, which value Meta issues, and
// which value we generate. See docs/WHATSAPP_TENANT_SETUP.md.
//
// THEMING — this app is dark-first: bare `:root` in index.css holds the DARK
// palette and `[data-theme="light"]` overrides it. So every colour here comes
// from a token that is defined in all three blocks (:root / [data-theme=dark] /
// [data-theme=light]) and carries NO hex fallback — a literal fallback would
// silently pin one mode's colour and break the other. (This card originally
// used `var(--card-bg, #fff)`; `--card-bg` is not a token in this codebase, so
// it resolved to white and the inherited white text became invisible.)
// Status/alert tints are translucent rgba over the surface plus a token text
// colour, so they read correctly on either background.

const S = {
  text: "var(--text-primary)",
  muted: "var(--text-secondary)",
  border: "var(--border-color)",
  surface: "var(--surface-color)",
  inputBg: "var(--input-bg)",
  subtle: "var(--hover-bg)",
};

function CardFrame({ embedded, children, ...props }) {
  const className = `wa-meta-config-card${embedded ? " wa-meta-config-card--embedded" : ""}${!embedded && props.className ? ` ${props.className}` : ""}`;
  return <div {...props} className={className}>{children}</div>;
}

// Severity → translucent tint + token text colour. Works on light and dark
// because the tint is an alpha wash over whatever the surface happens to be.
const SEVERITY_STYLES = {
  ok: { bg: "rgba(16, 185, 129, 0.14)", fg: "var(--success-color)", dot: "var(--success-color)" },
  info: { bg: "var(--hover-bg)", fg: "var(--text-secondary)", dot: "var(--text-secondary)" },
  warn: { bg: "rgba(245, 158, 11, 0.16)", fg: "var(--warning-color)", dot: "var(--warning-color)" },
  error: { bg: "rgba(239, 68, 68, 0.14)", fg: "var(--danger-color)", dot: "var(--danger-color)" },
};

// Fields the tenant types in. `secret` fields render as password inputs and
// are pre-filled with the masked sentinel so an untouched save keeps the
// stored value (the backend treats a masked echo as "unchanged").
const META_FIELDS = [
  {
    key: "phoneNumberId",
    label: "Phone Number ID",
    required: true,
    hint: "Meta Business Manager → WhatsApp Accounts → your WABA → API Setup. A numeric id, NOT the phone number itself.",
    placeholder: "123456789012345",
  },
  {
    key: "businessAccountId",
    label: "WhatsApp Business Account ID (WABA ID)",
    required: true,
    hint: "Same API Setup screen, directly above the phone number id.",
    placeholder: "987654321098765",
  },
  {
    key: "businessId",
    label: "Meta Business ID",
    required: false,
    hint: "Business Settings → Business Info. Optional — stored for reference only.",
    placeholder: "Optional",
  },
  {
    key: "appId",
    label: "Meta App ID",
    required: true,
    hint: "Meta for Developers → My Apps → your app → Settings → Basic → App ID.",
    placeholder: "123456789012345",
  },
  {
    key: "appSecret",
    label: "Meta App Secret",
    required: true,
    secret: true,
    hint: "Meta for Developers → your app → Settings → Basic → App Secret. It is encrypted and never displayed again.",
    placeholder: "Paste the full App Secret",
  },
  {
    key: "accessToken",
    label: "Access token (System User token)",
    required: true,
    secret: true,
    hint: "Business Settings → Users → System Users → Generate token, with whatsapp_business_messaging + whatsapp_business_management. Use a permanent System User token — a 24-hour test token will disconnect overnight.",
    placeholder: "EAAG...",
  },
];

const labelStyle = {
  display: "block",
  fontSize: "0.8rem",
  fontWeight: 600,
  marginBottom: 0,
  color: S.text,
};

const hintStyle = {
  margin: "0.1rem 0 0",
  fontSize: "0.75rem",
  color: S.muted,
  lineHeight: 1.5,
};

function StatusBadge({ status }) {
  const c = SEVERITY_STYLES[status?.severity] || SEVERITY_STYLES.info;
  return (
    <span
      style={{
        display: "inline-flex",
        alignItems: "center",
        gap: "0.4rem",
        padding: "0.2rem 0.6rem",
        borderRadius: "999px",
        background: c.bg,
        color: c.fg,
        fontSize: "0.78rem",
        fontWeight: 600,
        whiteSpace: "nowrap",
      }}
    >
      <span style={{ width: 7, height: 7, borderRadius: "50%", background: c.dot }} />
      {status?.label || "Not connected"}
    </span>
  );
}

function FieldLabel({ label, htmlFor, hint, required, compactHints }) {
  const content = <label htmlFor={htmlFor} style={labelStyle}>{label}{required && <span style={{ color: "var(--danger-color)" }}> *</span>}</label>;
  return compactHints ? <div className="gs-field-label">{content}<SettingsHelp label={label}>{hint}</SettingsHelp></div> : content;
}

function ConfigSection({ number, title, description, children }) {
  const headingId = `wa-config-section-${number}`;
  return (
    <section className="wa-config-section" aria-labelledby={headingId}>
      <div className="wa-config-section-heading">
        <span className="wa-config-section-number" aria-hidden="true">{number}</span>
        <div>
          <h4 id={headingId}>{title}</h4>
          <p>{description}</p>
        </div>
      </div>
      {children}
    </section>
  );
}

function CopyRow({ label, value, hint, compactHints }) {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      /* clipboard blocked (non-HTTPS origin) — the value is selectable anyway */
    }
  };
  return (
    <div className="wa-config-copy-row">
      <FieldLabel label={label} hint={hint} compactHints={compactHints} />
      <div className="wa-config-copy-controls">
        <input
          readOnly
          value={value}
          onFocus={(e) => e.target.select()}
          style={{
            flex: 1,
            minWidth: 0,
            padding: "0.65rem 0.75rem",
            border: `1px solid ${S.border}`,
            borderRadius: 9,
            background: S.subtle,
            color: S.text,
            fontFamily: "monospace",
            fontSize: "0.8rem",
          }}
        />
        <button
          type="button"
          onClick={copy}
          style={{
            display: "inline-flex",
            alignItems: "center",
            gap: "0.3rem",
            padding: "0.65rem 0.8rem",
            border: `1px solid ${S.border}`,
            borderRadius: 9,
            background: "transparent",
            color: S.text,
            cursor: "pointer",
            fontSize: "0.8rem",
            whiteSpace: "nowrap",
          }}
        >
          {copied ? <Check size={14} /> : <Copy size={14} />}
          {copied ? "Copied" : "Copy"}
        </button>
      </div>
      {hint && !compactHints && <p style={hintStyle}>{hint}</p>}
    </div>
  );
}

export default function WhatsAppMetaConfigCard({ embedded = false, compactHints = false, onConnectionStatusChange, onCancel }) {
  const [loading, setLoading] = useState(true);
  const [connecting, setConnecting] = useState(false);
  const [disconnecting, setDisconnecting] = useState(false);
  const [state, setState] = useState(null);
  const [statusLoadFailed, setStatusLoadFailed] = useState(false);

  useEffect(() => {
    onConnectionStatusChange?.({
      ready: !statusLoadFailed && typeof state?.status?.status === "string" ? state.status.status === "CONNECTED" : null,
      loading,
    });
  }, [onConnectionStatusChange, state, loading, statusLoadFailed]);
  const [error, setError] = useState("");
  const [errorFields, setErrorFields] = useState([]);
  const [success, setSuccess] = useState("");
  const [form, setForm] = useState({
    phoneNumberId: "",
    businessAccountId: "",
    businessId: "",
    appId: "",
    appSecret: "",
    accessToken: "",
    webhookVerifyToken: "",
  });

  const load = async () => {
    setLoading(true);
    setStatusLoadFailed(false);
    try {
      // This card renders its own inline error state.  Keep a transient load
      // failure from also triggering the global "Something went wrong" toast
      // while the Settings page is mounting or being refreshed.
      const res = await fetchApi("/api/whatsapp/config/status", { silent: true });
      setState(res);
      setForm({
        phoneNumberId: res?.config?.phoneNumberId || "",
        businessAccountId: res?.config?.businessAccountId || "",
        businessId: res?.meta?.metaBusinessId || "",
        appId: res?.config?.appId || "",
        appSecret: res?.config?.appSecret?.last4 || "",
        // Secrets come back as {configured, last4}. Seed the input with the
        // masked sentinel so an untouched save means "keep current value".
        accessToken: res?.config?.accessToken?.last4 || "",
        webhookVerifyToken: res?.config?.webhookVerifyToken?.last4 || "",
      });
    } catch (err) {
      setStatusLoadFailed(true);
      setError(err.message || "Failed to load WhatsApp configuration.");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    load();
  }, []);

  const handleConnect = async (e) => {
    e.preventDefault();
    setConnecting(true);
    setError("");
    setErrorFields([]);
    setSuccess("");
    try {
      const res = await fetchApi("/api/whatsapp/config/meta_cloud/connect", {
        method: "POST",
        // Feedback is rendered inline (with per-field highlighting), so skip
        // fetchApi's automatic toast to avoid saying it twice.
        silent: true,
        body: JSON.stringify({
          phoneNumberId: form.phoneNumberId.trim(),
          businessAccountId: form.businessAccountId.trim(),
          businessId: form.businessId.trim() || null,
          appId: form.appId.trim(),
          appSecret: form.appSecret,
          accessToken: form.accessToken,
          webhookVerifyToken: form.webhookVerifyToken,
        }),
      });
      setSuccess(
        res?.meta?.displayPhoneNumber
          ? `Connected ${res.meta.displayPhoneNumber}${res.meta.verifiedName ? ` (${res.meta.verifiedName})` : ""}.`
          : "WhatsApp connected.",
      );
      await load();
    } catch (err) {
      // The backend returns {error, code, fields?}; fetchApi hangs the parsed
      // body on err.data. Surface the field list so the admin knows exactly
      // which value Meta rejected.
      setError(err.message || "Meta rejected these credentials.");
      setErrorFields(Array.isArray(err.data?.fields) ? err.data.fields : []);
    } finally {
      setConnecting(false);
    }
  };

  const handleDisconnect = async () => {
    if (
      !window.confirm(
        "Disconnect WhatsApp? Sending stops immediately. Your credentials and message history are kept, so reconnecting only needs a re-validation.",
      )
    ) {
      return;
    }
    setDisconnecting(true);
    setError("");
    setSuccess("");
    try {
      await fetchApi("/api/whatsapp/config/meta_cloud/disconnect", {
        method: "POST",
        silent: true,
        body: JSON.stringify({}),
      });
      setSuccess("WhatsApp disconnected.");
      await load();
    } catch (err) {
      setError(err.message || "Failed to disconnect.");
    } finally {
      setDisconnecting(false);
    }
  };

  const inputStyle = (invalid) => ({
    width: "100%",
    boxSizing: "border-box",
    padding: "0.68rem 0.75rem",
    border: `1px solid ${invalid ? "var(--danger-color)" : S.border}`,
    borderRadius: 9,
    background: S.inputBg,
    color: S.text,
    fontSize: "0.85rem",
  });

  const banner = (severity) => ({
    display: "flex",
    gap: "0.5rem",
    padding: "0.6rem 0.75rem",
    borderRadius: 6,
    background: SEVERITY_STYLES[severity].bg,
    color: SEVERITY_STYLES[severity].fg,
    fontSize: "0.82rem",
    lineHeight: 1.45,
    marginBottom: "0.85rem",
  });

  const connected = state?.status?.status === "CONNECTED";
  const renderMetaField = (f, wide = false) => (
    <div key={f.key} className={`wa-config-field${wide ? " wa-config-field--wide" : ""}`}>
      <FieldLabel htmlFor={`wa-${f.key}`} label={f.label} required={f.required} hint={f.hint} compactHints={compactHints} />
      <input
        id={`wa-${f.key}`}
        type={f.secret ? "password" : "text"}
        required={f.required}
        value={form[f.key]}
        placeholder={f.placeholder}
        autoComplete={f.secret ? "new-password" : "off"}
        onChange={(e) => setForm((p) => ({ ...p, [f.key]: e.target.value }))}
        style={inputStyle(errorFields.includes(f.key))}
      />
      {!compactHints && <p className="wa-config-field-hint" style={hintStyle}>{f.hint}</p>}
    </div>
  );

  return (
    <CardFrame
      embedded={embedded}
      className="card"
      style={{
        color: S.text,
      }}
    >
      <div className="wa-meta-config-card-header">
        <h3 className="wa-meta-config-card-title">
          <MessageCircle size={18} /> WhatsApp / Meta Configuration
        </h3>
        <StatusBadge status={state?.status} />
      </div>
      <p className="wa-meta-config-card-intro">
        Connect your organization&apos;s own WhatsApp Business account. These credentials are used only for
        your account — messages, templates, and webhooks are never shared with another organization.
      </p>

      {loading ? (
        <p style={{ fontSize: "0.85rem", color: S.muted }}>Loading…</p>
      ) : (
        <>
          {state?.status?.reason && !connected && (
            <p style={{ margin: "0 0 0.75rem", fontSize: "0.8rem", color: S.muted }}>
              {state.status.reason}
            </p>
          )}

          {error && (
            <div role="alert" style={banner("error")}>
              <AlertTriangle size={16} style={{ flexShrink: 0, marginTop: 2 }} />
              <span>{error}</span>
            </div>
          )}
          {success && (
            <div style={banner("ok")}>
              <ShieldCheck size={16} style={{ flexShrink: 0, marginTop: 2 }} />
              <span>{success}</span>
            </div>
          )}

          <form className="wa-meta-config-form" onSubmit={handleConnect}>
            <div className="wa-meta-config-form__body">
            <ConfigSection
              number="01"
              title="WhatsApp Business account"
              description="Enter the account identifiers shown in your Meta Business settings."
            >
              <div className="wa-config-field-grid">
                {META_FIELDS.slice(0, 2).map((field) => renderMetaField(field))}
                {renderMetaField(META_FIELDS[2], true)}
              </div>
            </ConfigSection>

            <ConfigSection
              number="02"
              title="Meta app credentials"
              description="Use the app and permanent System User token connected to this WhatsApp account."
            >
              <div className="wa-config-field-grid">
                {META_FIELDS.slice(3, 5).map((field) => renderMetaField(field))}
                {renderMetaField(META_FIELDS[5], true)}
              </div>
            </ConfigSection>

            <ConfigSection
              number="03"
              title="Webhook setup"
              description="Create a verify token, then copy our callback URL into your Meta webhook settings."
            >
              <div className="wa-config-field-grid">
                <div className="wa-config-field wa-config-field--wide">
                  <FieldLabel htmlFor="wa-verify-token" label="Webhook verify token" required compactHints={compactHints}
                    hint="Pick any random string. Paste the identical value into Meta → WhatsApp → Configuration → Webhook → ‘Verify token’. Meta uses it once, to prove the callback URL below is really ours." />
                  <input
                    id="wa-verify-token"
                    type="password"
                    required
                    value={form.webhookVerifyToken}
                    placeholder="Any random string you invent"
                    autoComplete="new-password"
                    onChange={(e) => setForm((p) => ({ ...p, webhookVerifyToken: e.target.value }))}
                    style={inputStyle(errorFields.includes("webhookVerifyToken"))}
                  />
                  {!compactHints && <p className="wa-config-field-hint" style={hintStyle}>
                    Pick any random string. Paste the identical value into Meta → WhatsApp → Configuration →
                    Webhook → &ldquo;Verify token&rdquo;. Meta uses it once, to prove the callback URL below is really ours.
                  </p>}
                </div>
                <div className="wa-config-field wa-config-field--wide">
                  <CopyRow
                    compactHints={compactHints}
                    label="Callback URL"
                    value={state?.ours?.callbackUrl || ""}
                    hint={
                      state?.ours?.callbackUrlConfigured
                        ? "Meta → WhatsApp → Configuration → Webhook → Edit → Callback URL."
                        : "Incomplete: ask your administrator to set WEBHOOK_BASE_URL on the server, otherwise Meta cannot reach this CRM."
                    }
                  />
                </div>
              </div>
            </ConfigSection>
            </div>

            <div className="wa-meta-config-form__footer">
            <div className="wa-config-actions">
              {onCancel && (
                <button
                  type="button"
                  className="wa-config-secondary-button"
                  onClick={onCancel}
                >
                  Cancel
                </button>
              )}
              <button
                type="submit"
                className="wa-config-primary-button"
                disabled={connecting}
                style={{
                  display: "inline-flex",
                  alignItems: "center",
                  gap: "0.4rem",
                  padding: "0.65rem 1rem",
                  border: "none",
                  borderRadius: 9,
                  // Primary action buttons in this app keep a fixed saturated
                  // fill with white text in BOTH themes (see .btn-primary in
                  // index.css, which uses a constant blue gradient). Tokenising
                  // this would swap in --success-color's lighter dark-mode
                  // value (#10b981), dropping white-on-green contrast to
                  // ~2.4:1; the darker stop here keeps it legible.
                  background: "linear-gradient(135deg, #10b981, #059669)",
                  color: "#ffffff",
                  fontWeight: 600,
                  fontSize: "0.85rem",
                  cursor: connecting ? "wait" : "pointer",
                  opacity: connecting ? 0.7 : 1,
                }}
              >
                <ShieldCheck size={15} />
                {connecting ? "Validating with Meta…" : connected ? "Re-validate & Save" : "Validate & Connect"}
              </button>
              {state?.configured && (
                <button
                  type="button"
                  className="wa-config-secondary-button"
                  onClick={handleDisconnect}
                  disabled={disconnecting}
                  style={{
                    display: "inline-flex",
                    alignItems: "center",
                    gap: "0.4rem",
                    padding: "0.65rem 1rem",
                    border: `1px solid ${S.border}`,
                    borderRadius: 9,
                    background: "transparent",
                    color: S.text,
                    fontSize: "0.85rem",
                    cursor: disconnecting ? "wait" : "pointer",
                  }}
                >
                  <Link2Off size={15} />
                  {disconnecting ? "Disconnecting…" : "Disconnect"}
                </button>
              )}
            </div>
            <p className="wa-config-security-note" style={{ ...hintStyle, marginTop: "0.7rem" }}>
              Nothing is activated until Meta confirms these credentials. Saved tokens are encrypted and only
              ever shown masked.
            </p>
            </div>
          </form>

          {connected && (
            <div
              style={{
                marginTop: "1rem",
                paddingTop: "0.85rem",
                borderTop: `1px solid ${S.border}`,
                fontSize: "0.8rem",
                color: S.muted,
                display: "grid",
                gap: "0.25rem",
              }}
            >
              {state?.meta?.displayPhoneNumber && (
                <span>
                  Business number:{" "}
                  <strong style={{ color: S.text }}>{state.meta.displayPhoneNumber}</strong>
                  {state.meta.verifiedName ? ` — ${state.meta.verifiedName}` : ""}
                </span>
              )}
              <span>Webhooks subscribed: {state?.config?.webhookVerified ? "yes" : "no"}</span>
              {state?.config?.qualityRating && <span>Number quality: {state.config.qualityRating}</span>}
              {state?.config?.tokenExpiresAt ? (
                <span>Token expires: {new Date(state.config.tokenExpiresAt).toLocaleDateString()}</span>
              ) : (
                <span>Token expiry: never (System User token)</span>
              )}
            </div>
          )}
        </>
      )}
    </CardFrame>
  );
}
