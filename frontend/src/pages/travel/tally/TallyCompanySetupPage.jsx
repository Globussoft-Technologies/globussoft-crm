import { useEffect, useRef, useState } from "react";
import { Pencil } from "lucide-react";
import { useNavigate } from "react-router-dom";
import TallyMasterSection from "./TallyMasterSection";
import TallySectionNav, { TallyWriteGate } from "./TallySectionNav";
import { useTravelTallyMaster } from "./useTravelTallyMaster";
import { fetchApi } from "../../../utils/api";

export default function TallyCompanySetupPage() {
  const navigate = useNavigate();
  const { master, updateMaster, validateMasterStep, saveMaster, cancelEdit, isConfigured, masterHydrated } =
    useTravelTallyMaster();
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  // Start locked while the saved database record is being hydrated. This
  // prevents a saved setup from briefly rendering as editable on reload.
  const [editing, setEditing] = useState(false);
  const initializedEditing = useRef(false);

  useEffect(() => {
    if (!masterHydrated || initializedEditing.current) return;
    initializedEditing.current = true;
    setEditing(!isConfigured);
  }, [masterHydrated, isConfigured]);

  // Keep the Tally company identity aligned with the shared Travel
  // Organization profile. Accounting-only fields remain Tally-specific.
  useEffect(() => {
    if (!masterHydrated) return;
    fetchApi("/api/travel/company-profile", { silent: true })
      .then((data) => {
        const profile = data?.companyProfile || {};
        if (!master.companyName.trim() && profile.companyName) updateMaster("companyName")(profile.companyName);
        if (!master.address.trim() && profile.address) updateMaster("address")(profile.address);
        if (!master.gstin.trim() && profile.gstin) updateMaster("gstin")(profile.gstin);
      })
      .catch(() => {
        // Keep Tally's saved values if the shared profile cannot be read.
      });
    // updateMaster is a render-scoped setter factory from the existing hook.
    // The hydration flag is the intended one-time trigger here.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    // master is intentionally read from the hydrated snapshot; this effect
    // must run once so later edits in Company Setup are not overwritten.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [masterHydrated]);

  const persistCompanySetup = async () => {
    const validationError = validateMasterStep();
    if (validationError) {
      setMessage("");
      setError(validationError);
      return false;
    }
    try {
      await saveMaster();
      setError("");
      setMessage("Company setup saved.");
      setEditing(false);
      return true;
    } catch {
      setMessage("");
      setError("Company setup could not be saved. Please try again.");
      return false;
    }
  };

  const save = persistCompanySetup;

  const continueToLedgers = async () => {
    // A configured read-only user may inspect the company setup and continue
    // to ledger screens, but cannot PUT tally/master-details. Only persist
    // when the form is actively being edited.
    if (!editing) {
      navigate("/travel/tally/ledger");
      return;
    }
    if (await persistCompanySetup()) navigate("/travel/tally/ledger");
  };

  return (
    <main style={{ padding: 24, maxWidth: 1100, margin: "0 auto" }}>
      <TallySectionNav showBack />
      <section
        style={{
          padding: 20,
          border: "1px solid var(--border-color, rgba(148,163,184,.2))",
          borderRadius: 14,
        }}
      >
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12 }}>
          <h1 style={{ margin: "0 0 6px" }}>Company Setup</h1>
          {!editing && <TallyWriteGate><button type="button" onClick={() => { setEditing(true); setMessage(""); }} aria-label="Edit Company Setup" title="Edit Company Setup" style={iconButtonStyle}><Pencil size={18} /></button></TallyWriteGate>}
        </div>
        <p style={{ color: "var(--text-secondary)", marginTop: 0 }}>
          Maintain the accounting company information used by the Tally module.
        </p>
        <fieldset disabled={!editing} style={{ border: 0, padding: 0, margin: 0, minWidth: 0 }}>
          <TallyMasterSection master={master} updateMaster={updateMaster} />
        </fieldset>
        {error && (
          <p
            role="alert"
            style={{
              margin: "16px 0 0",
              color: "#b91c1c",
              fontSize: 13,
              fontWeight: 600,
              lineHeight: 1.45,
            }}
          >
            {error}
          </p>
        )}
        {message && <p style={{ color: "#10b981", fontWeight: 700 }}>{message}</p>}
        <div style={{ display: "flex", flexWrap: "wrap", gap: 10, marginTop: 18 }}>
          {editing && <><TallyWriteGate><button type="button" onClick={save} style={buttonStyle}>Save Company Setup</button></TallyWriteGate>{isConfigured && <button type="button" onClick={() => { cancelEdit(); setEditing(false); setError(""); setMessage(""); }} style={secondaryButtonStyle}>Cancel Edit</button>}</>}
          <button
            type="button"
            onClick={continueToLedgers}
            style={secondaryButtonStyle}
          >
            Continue to Ledgers
          </button>
        </div>
      </section>
    </main>
  );
}

const buttonStyle = {
  border: "0",
  borderRadius: 8,
  padding: "10px 14px",
  background: "var(--primary-color, var(--accent-color))",
  color: "white",
  fontWeight: 700,
  cursor: "pointer",
};

const iconButtonStyle = {
  border: "1px solid var(--border-color, rgba(148,163,184,.3))",
  borderRadius: 8,
  padding: 9,
  background: "transparent",
  color: "var(--text-primary)",
  cursor: "pointer",
  display: "inline-flex",
  alignItems: "center",
  justifyContent: "center",
};

const secondaryButtonStyle = {
  border: "1px solid var(--border-color, rgba(148,163,184,.3))",
  borderRadius: 8,
  padding: "10px 14px",
  background: "transparent",
  color: "var(--text-primary)",
  fontWeight: 700,
  cursor: "pointer",
};
