import { useEffect, useState } from "react";
import { MessageCircle, Settings as SettingsIcon, X } from "lucide-react";
import WhatsAppMetaConfigCard from "../../../components/WhatsAppMetaConfigCard";
import { fetchApi } from "../../../utils/api";

// Meta Cloud API connection bar for the agent inbox.
//
// The Meta counterpart to WhatsAppWebConnect (the QR-scan bar). There is no
// QR here: a Meta Cloud number is connected once, in Settings → WhatsApp / Meta
// Configuration, by validating the tenant's own credentials against Graph. The
// status bar opens that existing configuration card in-place so an admin does
// not lose the active inbox context.
//
// Deliberately NOT WhatsAppEmbeddedSignup: that panel drives Meta's Embedded
// Signup popup, which needs Meta App Review plus VITE_META_APP_ID /
// VITE_META_ES_CONFIG_ID. The manual-credential path works today without any
// of that.
//
// Colours come from theme tokens only (this app is dark-first: bare `:root` is
// the dark palette), so no hex fallbacks — see WhatsAppMetaConfigCard.jsx.

const SEVERITY = {
  ok: { bg: "rgba(16, 185, 129, 0.14)", fg: "var(--success-color)" },
  info: { bg: "var(--hover-bg)", fg: "var(--text-secondary)" },
  warn: { bg: "rgba(245, 158, 11, 0.16)", fg: "var(--warning-color)" },
  error: { bg: "rgba(239, 68, 68, 0.14)", fg: "var(--danger-color)" },
};

export default function WhatsAppMetaConnectBar({ isAdmin, isGeneric = false }) {
  const [state, setState] = useState(null);
  const [loaded, setLoaded] = useState(false);
  const [configOpen, setConfigOpen] = useState(false);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        // Roles without settings.manage get 403 from the protected status route — that is not an
        // error worth a toast on an inbox page, so stay silent and just render
        // the neutral bar.
        const res = await fetchApi("/api/whatsapp/config/status", { silent: true });
        if (!cancelled) setState(res);
      } catch {
        /* non-fatal — the inbox itself works regardless of config visibility */
      } finally {
        if (!cancelled) setLoaded(true);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  if (!loaded) return null;

  const status = state?.status;
  const tone = SEVERITY[status?.severity] || SEVERITY.info;
  const number = state?.meta?.displayPhoneNumber;
  const connected = status?.status === "CONNECTED";

  return (
    <>
      <div
        className="whatsapp-meta-status"
        style={{
          display: "flex",
          alignItems: "center",
          gap: "0.75rem",
          flexWrap: "wrap",
          padding: "0.6rem 1rem",
          borderBottom: "1px solid var(--border-color)",
          background: "var(--surface-color)",
          color: "var(--text-primary)",
          fontSize: "0.83rem",
        }}
      >
      <span className="whatsapp-meta-status-brand">
        <MessageCircle size={17} />
        <span>WhatsApp Business</span>
      </span>

      <span
        className={`whatsapp-meta-status-label${connected ? " is-connected" : ""}`}
        style={{
          padding: "0.15rem 0.55rem",
          borderRadius: 999,
          background: tone.bg,
          color: tone.fg,
          fontWeight: 600,
          fontSize: "0.76rem",
          whiteSpace: "nowrap",
        }}
      >
        {status?.label || "Not connected"}
      </span>

      {number && <span style={{ color: "var(--text-secondary)" }}>{number}</span>}

      {!connected && (
        <span className="whatsapp-meta-status-copy" style={{ color: "var(--text-secondary)" }}>
          {isAdmin
            ? "Connect your Meta credentials to send and receive."
            : "Ask an admin to connect the WhatsApp Business account."}
        </span>
      )}

        {isAdmin && (
          <button
            type="button"
            className="whatsapp-meta-config-button"
            onClick={() => setConfigOpen(true)}
          style={{
            marginLeft: "auto",
            display: "inline-flex",
            alignItems: "center",
            gap: "0.35rem",
            padding: "0.3rem 0.7rem",
            border: "1px solid var(--border-color)",
            borderRadius: 6,
            background: "transparent",
            color: "var(--text-primary)",
            whiteSpace: "nowrap",
            cursor: "pointer",
          }}
          >
            <SettingsIcon size={14} />
            {connected ? "Manage" : "Configure"}
          </button>
        )}
      </div>

      {isAdmin && configOpen && (
        <div
          className="wa-config-backdrop"
          onClick={() => setConfigOpen(false)}
          style={{
            position: "fixed",
            inset: 0,
            zIndex: 1000,
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            padding: "1rem",
            background: "rgba(15, 23, 42, 0.72)",
          }}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-label={isGeneric ? "Configure WhatsApp" : undefined}
            aria-labelledby={isGeneric ? undefined : "whatsapp-inbox-config-title"}
            className={`modal wa-config-dialog${isGeneric ? " wa-config-dialog--generic" : ""}`}
            onClick={(event) => event.stopPropagation()}
            style={{
              background: "var(--modal-bg)",
              color: "var(--text-primary)",
            }}
          >
            {!isGeneric && (
              <div className="wa-config-dialog-header">
                <div>
                  <h2 id="whatsapp-inbox-config-title">Configure WhatsApp</h2>
                  <p>
                    Connect the WhatsApp Business account used by your Wellness CRM messages and automations.
                  </p>
                </div>
                <button
                  type="button"
                  className="btn-secondary wa-config-close"
                  onClick={() => setConfigOpen(false)}
                  aria-label="Close WhatsApp configuration"
                >
                  <X size={18} />
                </button>
              </div>
            )}
            <WhatsAppMetaConfigCard
              embedded
              onCancel={isGeneric ? () => setConfigOpen(false) : undefined}
            />
          </div>
        </div>
      )}
    </>
  );
}
