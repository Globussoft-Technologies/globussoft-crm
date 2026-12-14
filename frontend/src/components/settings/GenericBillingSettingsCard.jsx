import React, { useEffect, useState } from "react";
import { Receipt } from "lucide-react";
import { fetchApi } from "../../utils/api";
import { useNotify } from "../../utils/notify";

const CONFIG_KEY = "generic.billing.fieldConfig";
const FIELD_LABELS = [
  ["billingNumber", "Billing / Reference No."],
  ["gstTax", "GST / Tax"],
  ["uploadPdf", "Upload PDF"],
];
const DEFAULT_CONFIG = {
  invoices: { billingNumber: true, billDate: false, gstTax: true, uploadPdf: false },
  expenses: { billingNumber: true, billDate: true, gstTax: false, uploadPdf: true },
};

export default function GenericBillingSettingsCard() {
  const notify = useNotify();
  const [form, setForm] = useState(DEFAULT_CONFIG);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    let active = true;
    fetchApi("/api/tenant-settings", { silent: true })
      .then((data) => {
        if (!active) return;
        const rows = new Map((data?.settings || []).map((row) => [row.key, row.value]));
        const defaults = data?.defaults || {};
        let config = DEFAULT_CONFIG;
        try { config = JSON.parse(rows.get(CONFIG_KEY) ?? defaults[CONFIG_KEY] ?? JSON.stringify(DEFAULT_CONFIG)); } catch { /* use defaults */ }
        if (active) setForm({ invoices: { ...DEFAULT_CONFIG.invoices, ...(config.invoices || {}) }, expenses: { ...DEFAULT_CONFIG.expenses, ...(config.expenses || {}) } });
      })
      .catch((error) => notify.error(error?.message || "Failed to load billing settings"))
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [notify]);

  const save = async (event) => {
    event.preventDefault();
    setSaving(true);
    try {
      await fetchApi(`/api/tenant-settings/${encodeURIComponent(CONFIG_KEY)}`, { method: "PUT", body: JSON.stringify({ value: JSON.stringify(form), category: "billing" }) });
      notify.success("Billing settings saved");
    } catch (error) {
      notify.error(error?.message || "Failed to save billing settings");
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="card" data-testid="generic-billing-settings-card" style={{ padding: "clamp(1.25rem, 3vw, 2rem)" }}>
      <h3 style={{ fontSize: "1.25rem", fontWeight: 600, marginBottom: "0.5rem", display: "flex", alignItems: "center", gap: "0.5rem" }}>
        <Receipt size={20} color="var(--accent-color)" /> Billing &amp; PDF
      </h3>
      <p style={{ color: "var(--text-secondary)", margin: "0 0 1.25rem", lineHeight: 1.5 }}>
        Configure the defaults used when editing Generic CRM invoices and expenses. Each record can override these values.
      </p>
      {loading ? <p style={{ color: "var(--text-secondary)" }}>Loading billing settings…</p> : (
        <form onSubmit={save} style={{ display: "grid", gap: "1rem" }}>
          <div style={{ overflowX: "auto", border: "1px solid var(--border-color)", borderRadius: 10 }}>
            <div style={{ display: "grid", gridTemplateColumns: "minmax(150px, 1fr) repeat(3, minmax(110px, 1fr))", minWidth: 500, background: "var(--subtle-bg-2)" }}>
              <strong style={{ padding: "0.8rem" }}>Billing page</strong>
              {FIELD_LABELS.map(([, label]) => <strong key={label} style={{ padding: "0.8rem", textAlign: "center", fontSize: "0.8rem" }}>{label}</strong>)}
              {["invoices", "expenses"].map((page) => <React.Fragment key={page}>
                <strong style={{ padding: "0.8rem", borderTop: "1px solid var(--border-color)" }}>{page === "invoices" ? "Invoices" : "Expenses"}</strong>
                {FIELD_LABELS.map(([field, label]) => <label key={`${page}-${field}`} style={{ padding: "0.8rem", textAlign: "center", borderTop: "1px solid var(--border-color)" }}><input type="checkbox" aria-label={`${page} ${label}`} checked={Boolean(form[page][field])} onChange={(e) => setForm({ ...form, [page]: { ...form[page], [field]: e.target.checked } })} /></label>)}
              </React.Fragment>)}
            </div>
          </div>
          <button type="submit" className="btn-primary" disabled={saving}>{saving ? "Saving…" : "Save Billing Settings"}</button>
        </form>
      )}
    </div>
  );
}
