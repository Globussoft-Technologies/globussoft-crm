import { useCallback, useEffect, useRef, useState } from "react";
import { Eye } from "lucide-react";
import TallySectionNav, { TallyWriteGate } from "./TallySectionNav";
import { fetchApi } from "../../../utils/api";

const formatAmount = (amount) => Number(amount || 0).toLocaleString();

function FinancialRecordsDialog({ source, summary, invoices, participants, loading, onClose }) {
  const participantTotals = participants.reduce((totals, participant) => ({
    total: totals.total + Number(participant.totalAmount || 0),
    paid: totals.paid + Number(participant.paidAmount || 0),
    balance: totals.balance + Number(participant.balance || 0),
  }), { total: 0, paid: 0, balance: 0 });

  return (
    <div className="tally-cost-centres-dialog-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}>
      <section role="dialog" aria-modal="true" aria-labelledby="trip-financial-records-title" className="tally-cost-centres-financials">
        <header className="tally-cost-centres-financials-header">
          <div>
            <span className="tally-cost-centres-eyebrow">TRIP FINANCES</span>
            <h2 id="trip-financial-records-title">{source.name}</h2>
            <p>Status: {summary?.status || "—"}</p>
          </div>
          <button type="button" onClick={onClose} aria-label="Close financial records">Close</button>
        </header>
        {loading ? <p>Loading financial records…</p> : <>
          {participants.length > 0 && <>
            <div className="tally-cost-centres-financials-totals">
              <div><span>Trip total</span><strong>₹{formatAmount(participantTotals.total)}</strong></div>
              <div><span>Paid</span><strong>₹{formatAmount(participantTotals.paid)}</strong></div>
              <div><span>Balance</span><strong>₹{formatAmount(participantTotals.balance)}</strong></div>
            </div>
            <div className="tally-cost-centres-financials-table-wrap">
              <table className="tally-cost-centres-financials-table">
                <thead><tr><th>Participant</th><th>Trip invoice</th><th>Total</th><th>Paid</th><th>Balance</th><th>Status</th></tr></thead>
                <tbody>{participants.map((participant) => <tr key={participant.id}>
                  <td><strong>{participant.fullName}</strong><small>{participant.parentName || participant.parentEmail || ""}</small></td>
                  <td>{participant.invoiceNum || "—"}</td>
                  <td>{participant.currency} {formatAmount(participant.totalAmount)}</td>
                  <td>{participant.currency} {formatAmount(participant.paidAmount)}</td>
                  <td>{participant.currency} {formatAmount(participant.balance)}</td>
                  <td><span className={`tally-cost-centres-payment-status tally-cost-centres-payment-status--${participant.status.toLowerCase()}`}>{participant.status}</span></td>
                </tr>)}</tbody>
              </table>
            </div>
          </>}
          {summary?.totalAmount != null && <p className="tally-cost-centres-financials-summary">Quote total: {summary.currency || "INR"} {formatAmount(summary.totalAmount)}{summary.validUntil ? ` · Valid until ${new Date(summary.validUntil).toLocaleDateString()}` : ""}</p>}
          {summary?.advancePaidAmount != null && <p className="tally-cost-centres-financials-summary">Advance paid: {summary.currency} {formatAmount(summary.advancePaidAmount)}</p>}
          {summary?.lines?.length > 0 && <ul className="tally-cost-centres-financials-lines">{summary.lines.map((line) => <li key={line.id}>{line.description}: {summary.currency} {formatAmount(line.amount)}</li>)}</ul>}
          {invoices.map((invoice) => <article className="tally-cost-centres-invoice" key={invoice.id}>
            <h3>{invoice.invoiceNum} · {invoice.status}</h3>
            <p>Total: {invoice.currency} {formatAmount(invoice.totalAmount)} · Due: {invoice.dueDate ? new Date(invoice.dueDate).toLocaleDateString() : "—"} · Paid: {invoice.paidAt ? new Date(invoice.paidAt).toLocaleDateString() : "—"}</p>
            {invoice.lines?.length > 0 && <ul>{invoice.lines.map((line) => <li key={line.id}>{line.description}: {invoice.currency} {formatAmount(line.amount)}</li>)}</ul>}
            {invoice.schedule?.length > 0 && <ul>{invoice.schedule.map((milestone) => <li key={milestone.id}>Payment {milestone.milestoneOrder}: {milestone.status} · received {milestone.expectedCurrency} {formatAmount(milestone.receivedAmount)} of {formatAmount(milestone.expectedAmount)}</li>)}</ul>}
          </article>)}
          {!participants.length && !invoices.length && !summary?.lines?.length && summary?.totalAmount == null && <p>No invoices or payment schedules are recorded for this trip or quote yet.</p>}
        </>}
      </section>
    </div>
  );
}

export default function TallyCostCentresPage() {
  const [rows, setRows] = useState([]);
  const [sources, setSources] = useState([]);
  const [selectedSource, setSelectedSource] = useState("");
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [page, setPage] = useState(1);
  const [hasMoreRows, setHasMoreRows] = useState(false);
  const [sourcePage, setSourcePage] = useState(1);
  const [hasMoreSources, setHasMoreSources] = useState(false);
  const [preparing, setPreparing] = useState(false);
  const [loadingSources, setLoadingSources] = useState(false);
  const [financialSource, setFinancialSource] = useState(null);
  const [financialSummary, setFinancialSummary] = useState(null);
  const [financialRecords, setFinancialRecords] = useState([]);
  const [financialParticipants, setFinancialParticipants] = useState([]);
  const [loadingFinancials, setLoadingFinancials] = useState(false);
  const loadRequestId = useRef(0);

  const load = useCallback(async ({ nextPage, nextSourcePage, appendSources = false }) => {
    const requestId = ++loadRequestId.current;
    const params = new URLSearchParams({ page: String(nextPage), limit: "50", sourcePage: String(nextSourcePage), sourceLimit: "100" });
    const data = await fetchApi(`/api/travel/tally/cost-centres?${params}`);
    if (requestId !== loadRequestId.current) return false;
    setRows(data?.costCentres || []);
    setHasMoreRows(Boolean(data?.pagination?.hasMore));
    setSources((current) => {
      const combined = appendSources ? [...current, ...(data?.sources || [])] : (data?.sources || []);
      return [...new Map(combined.map((source) => [`${source.sourceType}:${source.sourceId}`, source])).values()];
    });
    setHasMoreSources(Boolean(data?.sourcePagination?.hasMore));
    return true;
  }, []);

  useEffect(() => { load({ nextPage: 1, nextSourcePage: 1 }).catch((loadError) => setError(loadError.message || "Could not load cost centre data.")); }, [load]);

  const changePage = async (nextPage) => {
    setError("");
    try { if (await load({ nextPage, nextSourcePage: 1 })) { setPage(nextPage); setSourcePage(1); } }
    catch (loadError) { setError(loadError.message || "Could not load cost centres."); }
  };

  const loadMoreSources = async () => {
    const nextSourcePage = sourcePage + 1;
    setLoadingSources(true); setError("");
    try { if (await load({ nextPage: page, nextSourcePage, appendSources: true })) setSourcePage(nextSourcePage); }
    catch (loadError) { setError(loadError.message || "Could not load more trips and quotes."); }
    finally { setLoadingSources(false); }
  };

  const save = async (event) => {
    event.preventDefault(); setError(""); setMessage("");
    try {
      const [sourceType, sourceId] = selectedSource.split(":");
      await fetchApi("/api/travel/tally/cost-centres", { method: "POST", body: JSON.stringify({ sourceType, sourceId: Number(sourceId) }), headers: { "Content-Type": "application/json" } });
      setSelectedSource(""); setMessage("Cost centre saved.");
      await load({ nextPage: page, nextSourcePage: 1 }); setSourcePage(1);
    } catch (saveError) { setError(saveError.message || "Could not save cost centre."); }
  };

  const createMissing = async () => {
    setError(""); setMessage(""); setPreparing(true);
    try {
      let created = 0;
      for (const sourceType of ["ITINERARY", "TMC_TRIP", "QUOTE"]) {
        let afterSourceId = 0; let done = false;
        while (!done) {
          const result = await fetchApi("/api/travel/tally/cost-centres/prepare-missing", { method: "POST", body: JSON.stringify({ sourceType, afterSourceId, limit: 100 }), headers: { "Content-Type": "application/json" } });
          created += Number(result?.created || 0); done = Boolean(result?.done);
          const nextAfterSourceId = Number(result?.nextAfterSourceId || 0);
          if (!done && nextAfterSourceId <= afterSourceId) throw new Error("Cost-centre preparation did not advance");
          afterSourceId = nextAfterSourceId;
        }
      }
      setMessage(created ? `${created} cost centre(s) prepared.` : "All itineraries, TMC trips, and quote-only trips already have cost centres.");
      setPage(1); setSourcePage(1); await load({ nextPage: 1, nextSourcePage: 1 });
    } catch (saveError) { setError(saveError.message || "Could not prepare missing cost centres."); }
    finally { setPreparing(false); }
  };

  const viewFinancialRecords = async (row) => {
    setFinancialSource(row); setFinancialSummary(null); setFinancialRecords([]); setFinancialParticipants([]); setLoadingFinancials(true); setError("");
    try {
      const result = await fetchApi(`/api/travel/tally/cost-centres/${encodeURIComponent(row.sourceType)}/${row.sourceId}/financial-records`);
      setFinancialSummary(result?.sourceRecord || null); setFinancialRecords(result?.invoices || []); setFinancialParticipants(result?.participants || []);
      if (row.sourceType === "TMC_TRIP") {
        const ledger = await fetchApi(`/api/travel/tally/ledger?subBrand=tmc&itineraryId=tmc-${row.sourceId}`);
        const ledgerParticipants = (ledger?.customerDetails || []).map((customer) => ({
          id: customer.id,
          fullName: customer.participantName || customer.name || "Customer",
          parentName: customer.name,
          parentEmail: customer.email,
          invoiceNum: customer.reference,
          totalAmount: customer.invoiceTotal,
          paidAmount: customer.amount,
          balance: customer.outstandingAmount,
          currency: customer.currency || "INR",
          status: Number(customer.outstandingAmount || 0) <= 0 ? "Paid" : Number(customer.amount || 0) > 0 ? "Partial" : "Pending",
        }));
        if (ledgerParticipants.length) setFinancialParticipants(ledgerParticipants);
      }
    } catch (loadError) { setError(loadError.message || "Could not load trip financial records."); }
    finally { setLoadingFinancials(false); }
  };

  const tripLabel = (row) => row.itinerary?.destination || (row.tmcTrip ? `${row.tmcTrip.tripCode} - ${row.tmcTrip.destination}` : null) || (row.quote ? `Quote for ${row.quote.contact?.name || `#${row.quote.id}`}` : null) || `${row.sourceType} #${row.sourceId}`;

  return (
    <main className="tally-cost-centres-page">
      <TallySectionNav />
      <div className="tally-cost-centres-eyebrow">FINANCE / TALLY</div>
      <h1>Trip Cost Centres</h1>
      <p className="tally-cost-centres-description">Cost centres are tracked for itineraries, TMC trips, and quote-only trips, then exported to Tally with their transactions.</p>
      <TallyWriteGate><form onSubmit={save} className="tally-cost-centres-form">
        <label><span>Trip / Quote</span><select value={selectedSource} onChange={(event) => setSelectedSource(event.target.value)} required><option value="">Select trip or quote</option>{sources.map((source) => <option key={`${source.sourceType}:${source.sourceId}`} value={`${source.sourceType}:${source.sourceId}`}>{source.code} - {source.label}</option>)}</select>{hasMoreSources && <button type="button" onClick={loadMoreSources} disabled={loadingSources}>{loadingSources ? "Loading…" : "Load more trips / quotes"}</button>}</label>
        <button type="submit">Create or Refresh</button><button type="button" onClick={createMissing} disabled={preparing}>{preparing ? "Preparing…" : "Prepare Missing"}</button>
      </form></TallyWriteGate>
      {message && <p className="tally-cost-centres-message">{message}</p>}{error && <p role="alert" className="tally-cost-centres-error">{error}</p>}
      <div className="tally-cost-centres-table-wrap"><table className="tally-cost-centres-table"><thead><tr><th>Code</th><th>Name</th><th>Trip / Quote</th><th>Status</th><th>Sync status</th><th>Action</th></tr></thead><tbody>{rows.length ? rows.map((row) => <tr key={row.id}><td>{row.code}</td><td>{row.name}</td><td>{tripLabel(row)}</td><td><span className="tally-cost-centres-badge tally-cost-centres-badge--active">{row.status}</span></td><td><span className="tally-cost-centres-badge tally-cost-centres-badge--sync">{row.syncStatus}</span></td><td><div className="tally-cost-centres-action-cell"><button type="button" className="tally-cost-centres-view-button" onClick={() => viewFinancialRecords(row)} aria-label={`View financial records for ${row.name}`} title="View financial records"><Eye size={16} aria-hidden="true" /></button></div></td></tr>) : <tr><td colSpan="6">No trip cost centres yet.</td></tr>}</tbody></table></div>
      <nav aria-label="Cost centre pages" className="tally-cost-centres-pagination"><button type="button" disabled={page <= 1} onClick={() => changePage(page - 1)}>Previous</button><span>Page {page}</span><button type="button" disabled={!hasMoreRows} onClick={() => changePage(page + 1)}>Next</button></nav>
      {financialSource && <FinancialRecordsDialog source={financialSource} summary={financialSummary} invoices={financialRecords} participants={financialParticipants} loading={loadingFinancials} onClose={() => setFinancialSource(null)} />}
    </main>
  );
}
