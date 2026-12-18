import { toTallyAmount } from "./tallyMath";

const dateOnly = (value) => {
  if (!value) return "";
  const raw = String(value).trim();
  const dayFirst = raw.match(/^(\d{2})[-/](\d{2})[-/](\d{4})/);
  if (dayFirst) {
    const candidate = `${dayFirst[3]}-${dayFirst[2]}-${dayFirst[1]}`;
    return isValidIsoDate(candidate) ? candidate : "";
  }
  const yearFirst = raw.match(/^(\d{4})[-/](\d{2})[-/](\d{2})/);
  if (yearFirst) {
    const candidate = `${yearFirst[1]}-${yearFirst[2]}-${yearFirst[3]}`;
    return isValidIsoDate(candidate) ? candidate : "";
  }
  return "";
};
const isValidIsoDate = (value) => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
};
const accountAmount = (accounts, id) =>
  toTallyAmount(accounts.find((account) => account.id === id)?.amount);
const csvCell = (value) => `"${String(value ?? "").replace(/"/g, '""')}"`;
const xmlCell = (value) =>
  String(value ?? "").replace(
    /[&<>"]/g,
    (character) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[character],
  );
const PAID_SALES_CATEGORY = "Paid Sales";
const paidSalesCostCentreName = (costCentre) => costCentre ? `Paid - ${costCentre}` : "";
const getVoucherDefinition = (voucherTypes = [], id, fallbackLabel) =>
  voucherTypes.find((voucher) => voucher.id === id) || {
    label: ({ sales: "Sales", receipt: "Receipt", purchase: "Purchase", payment: "Payment", taxJournal: "Journal" }[fallbackLabel] || fallbackLabel),
    prefix: ({ sales: "SAL", receipt: "REC", purchase: "PUR", payment: "PAY", taxJournal: "JRN" }[fallbackLabel] || fallbackLabel.slice(0, 4).toUpperCase()),
    narrationTemplate: ({ sales: "Sales", receipt: "Receipt", purchase: "Purchase", payment: "Payment", taxJournal: "Journal" }[fallbackLabel] || fallbackLabel),
    enabled: true,
    numberingMode: "auto",
  };
export const getVoucherNumberPreview = (voucher, sampleReference = "MANUAL-001") => {
  if (voucher.numberingMode === "manual") return sampleReference;
  if (voucher.numberingMode === "auto-manual") {
    return `${voucher.prefix || "TRV"}-0001 or ${sampleReference}`;
  }
  return `${voucher.prefix || "TRV"}-0001`;
};
const buildVoucherReference = ({ voucher, reference, index, useReference = false }) => {
  if (useReference && reference) return reference;
  if (reference && voucher.numberingMode !== "auto") return reference;
  if (reference && voucher.numberingMode === "auto-manual") return reference;
  return `${voucher.prefix || "TRV"}-${String(index + 1).padStart(4, "0")}`;
};

export const buildBaseFileName = (master) => {
  const company = (master.companyName || "travel-tally")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");
  const period = [master.from, master.to].filter(Boolean).join("_");
  return `${company || "travel-tally"}${period ? `_${period}` : ""}`;
};

export const buildCsv = (rows) =>
  rows.map((row) => row.map(csvCell).join(",")).join("\n");

const tallyDate = (value) => dateOnly(value).replace(/-/g, "");
const ledgerEntryXml = ({ ledger, amount, isParty = false, billReference = "", billType = "On Account", costCentre = "", costCentreCategory = "Primary Cost Category" }) => {
  const isDebit = amount < 0;
  const billAllocation = isParty
    ? `<BILLALLOCATIONS.LIST><NAME>${xmlCell(billReference || "On Account")}</NAME><BILLTYPE>${billType}</BILLTYPE><AMOUNT>${amount.toFixed(2)}</AMOUNT></BILLALLOCATIONS.LIST>`
    : "";
  const costCentreAllocation = costCentre
    ? `<CATEGORYALLOCATIONS.LIST><CATEGORY>${xmlCell(costCentreCategory)}</CATEGORY><ISDEEMEDPOSITIVE>${isDebit ? "Yes" : "No"}</ISDEEMEDPOSITIVE><COSTCENTREALLOCATIONS.LIST><NAME>${xmlCell(costCentre)}</NAME><AMOUNT>${amount.toFixed(2)}</AMOUNT></COSTCENTREALLOCATIONS.LIST></CATEGORYALLOCATIONS.LIST>`
    : "";

  return `<LEDGERENTRIES.LIST><LEDGERNAME>${xmlCell(ledger)}</LEDGERNAME><ISDEEMEDPOSITIVE>${isDebit ? "Yes" : "No"}</ISDEEMEDPOSITIVE><ISPARTYLEDGER>${isParty ? "Yes" : "No"}</ISPARTYLEDGER><ISLASTDEEMEDPOSITIVE>${isDebit ? "Yes" : "No"}</ISLASTDEEMEDPOSITIVE><AMOUNT>${amount.toFixed(2)}</AMOUNT>${billAllocation}${costCentreAllocation}</LEDGERENTRIES.LIST>`;
};

const masterLedgerXml = ({ name, parent, billWise = false, costCentres = false }) =>
  `<TALLYMESSAGE xmlns:UDF="TallyUDF"><LEDGER NAME="${xmlCell(name)}" ACTION="Create"><NAME>${xmlCell(name)}</NAME><PARENT>${xmlCell(parent)}</PARENT><ISBILLWISEON>${billWise ? "Yes" : "No"}</ISBILLWISEON><ISCOSTCENTRESON>${costCentres ? "Yes" : "No"}</ISCOSTCENTRESON></LEDGER></TALLYMESSAGE>`;

const masterVoucherTypeXml = (name) => {
  const parent = ({ Sales: "Sales", Receipt: "Receipt", Purchase: "Purchase", Payment: "Payment", Journal: "Journal" }[name] || "Journal");
  return `<TALLYMESSAGE xmlns:UDF="TallyUDF"><VOUCHERTYPE NAME="${xmlCell(name)}" ACTION="Create"><NAME>${xmlCell(name)}</NAME><PARENT>${xmlCell(parent)}</PARENT><NUMBERINGMETHOD>Manual</NUMBERINGMETHOD><ISOPTIONAL>No</ISOPTIONAL></VOUCHERTYPE></TALLYMESSAGE>`;
};

const masterCostCentreXml = (name, category = "Primary Cost Category") =>
  `<TALLYMESSAGE xmlns:UDF="TallyUDF"><COSTCENTRE NAME="${xmlCell(name)}" ACTION="Create"><NAME>${xmlCell(name)}</NAME><PARENT></PARENT><CATEGORY>${xmlCell(category)}</CATEGORY></COSTCENTRE></TALLYMESSAGE>`;

const masterCostCategoryXml = (name) =>
  `<TALLYMESSAGE xmlns:UDF="TallyUDF"><COSTCATEGORY NAME="${xmlCell(name)}" ACTION="Create"><NAME>${xmlCell(name)}</NAME><ISADDABLE>Yes</ISADDABLE><ALLOCATEREVENUE>Yes</ALLOCATEREVENUE><ALLOCATENONREVENUE>Yes</ALLOCATENONREVENUE><AFFECTSSTOCK>No</AFFECTSSTOCK></COSTCATEGORY></TALLYMESSAGE>`;

const tripCostCentreCode = ({ itineraryId, tripId, quoteId } = {}) => {
  if (Number(tripId) > 0) return `TMC-TRIP-${Number(tripId)}`;
  if (Number(itineraryId) > 0) return `TRIP-${Number(itineraryId)}`;
  if (Number(quoteId) > 0) return `QUOTE-${Number(quoteId)}`;
  return "";
};

const tripDisplayCostCentreName = (trip = {}) => {
  if (trip.ledgerType === "tmc" || trip.tmcTripId) {
    const tripCode = String(trip.tripCode || "").trim();
    const destination = String(trip.destination || "").trim();
    if (tripCode && destination) {
      // The preview page combines these fields for display. Avoid duplicating
      // the trip code when that combined label is passed through here.
      if (destination.startsWith(`${tripCode} —`) || destination.startsWith(`${tripCode} -`)) {
        return destination;
      }
      return `${tripCode} - ${destination}`;
    }
    return tripCode || destination || tripCostCentreCode({ tripId: trip.tmcTripId });
  }
  if (trip.ledgerType === "quote" || trip.quoteId) {
    return trip.destination || tripCostCentreCode({ quoteId: trip.quoteId });
  }
  return tripCostCentreCode({
    itineraryId: trip.itineraryId || trip.id,
    tripId: trip.tripId,
    quoteId: trip.quoteId,
  });
};

const findTripForRow = (row = {}, trips = []) => trips.find((trip) => {
  if (trip.ledgerType === "tmc" || trip.tmcTripId) {
    return String(row.tripId || "") === String(trip.tmcTripId || String(trip.id || "").replace(/^tmc-/, ""));
  }
  if (trip.ledgerType === "quote" || trip.quoteId) {
    return String(row.quoteId || "") === String(trip.quoteId || String(trip.id || "").replace(/^quote-/, ""));
  }
  return Number(row.itineraryId) === Number(trip.id);
});

const tripCostCentreNameForRow = (row, trips) =>
  tripDisplayCostCentreName(findTripForRow(row, trips) || row);

const shouldAllocateCostCentre = (sourceTag) =>
  !/supplier payment/i.test(String(sourceTag || ""));

export const salesVoucherBreakdown = (row) => {
  const grossCents = Math.round(toTallyAmount(row[7] || row[6]) * 100);
  const split = [
    ["Output CGST", row[13]], ["Output SGST", row[14]], ["Output IGST", row[15]],
  ].map(([ledger, amount]) => ({ ledger, cents: Math.round(toTallyAmount(amount) * 100) }));
  const splitCents = split.reduce((sum, entry) => sum + entry.cents, 0);
  const totalGstCents = Math.round(toTallyAmount(row[11]) * 100);
  if (splitCents > totalGstCents) throw new Error(`GST components exceed total GST for ${row[5] || "invoice"}`);
  const taxEntries = [
    { ledger: "GST Payable", cents: totalGstCents - splitCents },
    ...split,
    { ledger: "TCS Collected", cents: Math.round(toTallyAmount(row[12]) * 100) },
  ].filter((entry) => entry.cents > 0);
  const taxableCents = grossCents - taxEntries.reduce((sum, entry) => sum + entry.cents, 0);
  if (taxableCents < 0) throw new Error(`Tax exceeds invoice total for ${row[5] || "invoice"}`);
  return { gross: grossCents / 100, taxable: taxableCents / 100, taxEntries: taxEntries.map((entry) => ({ ledger: entry.ledger, amount: entry.cents / 100 })) };
};

const voucherRowToXml = (row, index, { educationalMode = false, alterExistingReceipts = false } = {}) => {
  const [
    date,
    voucherType,
    ledger,
    party,
    trip,
    reference,
    debit,
    credit,
    narration,
    sourceTag,
    billReference,
  ] = row;
  const debitAmount = toTallyAmount(debit);
  const creditAmount = toTallyAmount(credit);
  const amount = debitAmount || creditAmount;
  const primaryAmount = debitAmount ? -amount : amount;
  const counterLedger = party || "Bank Ledger";
  const voucherNumber = reference || `TRAVEL-${index + 1}`;
  const originalDate = dateOnly(date);
  const educationalDate = originalDate ? `${originalDate.slice(0, 8)}01` : "";
  const dateNote = educationalMode && originalDate && !originalDate.endsWith("-01")
    ? ` | Original transaction date: ${originalDate}`
    : "";
  const fullNarration = `${narration}${trip ? ` | ${trip}` : ""}${dateNote}`;
  const billType = voucherType === "Sales" || voucherType === "Purchase"
    ? "New Ref"
    : billReference
      ? "Agst Ref"
      : "On Account";
  // Educational Mode remains available for test companies that only accept
  // first-of-month dates. Regular exports use the source accounting date.
  const safeDate = educationalMode
    ? tallyDate(educationalDate || `${dateOnly(new Date().toISOString()).slice(0, 8)}01`)
    : tallyDate(date) || tallyDate(new Date().toISOString());
  const counterIsParty = voucherType !== "Journal";
  // Customer receipts are allocated to the trip so paid amounts can be
  // reported from Tally's cost-centre view. Supplier settlements stay out of
  // cost-centre reports because the supplier purchase already carries the
  // trip expense.
  const allocatePrimaryLedger = shouldAllocateCostCentre(sourceTag);
  const isCustomerReceipt = sourceTag === "Customer receipt";
  const costCentreCategory = isCustomerReceipt ? PAID_SALES_CATEGORY : "Primary Cost Category";
  const allocatedCostCentre = isCustomerReceipt ? paidSalesCostCentreName(trip) : trip;
  const shouldAlter = alterExistingReceipts && (voucherType === "Sales" || voucherType === "Receipt");
  const actionAttributes = shouldAlter
    ? ` DATE="${xmlCell(originalDate || dateOnly(new Date().toISOString()))}" TAGNAME="Voucher Number" TAGVALUE="${xmlCell(voucherNumber)}" ACTION="Alter"`
    : ` DATE="${safeDate}" ACTION="Create"`;
  const breakdown = voucherType === "Sales" ? salesVoucherBreakdown(row) : null;
  const base = breakdown?.taxable ?? amount;
  const primaryLedger = ledgerEntryXml({ ledger, amount: debitAmount ? -amount : base, costCentre: allocatePrimaryLedger ? allocatedCostCentre : "", costCentreCategory });
  const taxLedgers = (breakdown?.taxEntries || []).map(({ ledger: taxLedger, amount: value }) => ledgerEntryXml({ ledger: taxLedger, amount: value })).join("");
  return `<TALLYMESSAGE xmlns:UDF="TallyUDF"><VOUCHER VCHTYPE="${xmlCell(voucherType)}"${actionAttributes} OBJVIEW="Accounting Voucher View"><DATE>${safeDate}</DATE><VOUCHERTYPENAME>${xmlCell(voucherType)}</VOUCHERTYPENAME><VOUCHERNUMBER>${xmlCell(voucherNumber)}</VOUCHERNUMBER><PERSISTEDVIEW>Accounting Voucher View</PERSISTEDVIEW><ISINVOICE>No</ISINVOICE><REFERENCE>${xmlCell(reference)}</REFERENCE><NARRATION>${xmlCell(fullNarration)}</NARRATION>${primaryLedger}${taxLedgers}${ledgerEntryXml({ ledger: counterLedger, amount: -primaryAmount, isParty: counterIsParty, billReference: billReference || (voucherType === "Sales" || voucherType === "Purchase" ? voucherNumber : ""), billType })}</VOUCHER></TALLYMESSAGE>`;
};

export const buildTallyXml = ({ companyName, voucherRows, educationalMode = false, alterExistingReceipts = false }) => {
  validateBillAllocations({ voucherRows });
  const voucherXml = voucherRows.slice(1).map((row, index) => voucherRowToXml(row, index, { educationalMode, alterExistingReceipts })).join("");
  return `<?xml version="1.0" encoding="UTF-8"?><ENVELOPE><HEADER><TALLYREQUEST>Import Data</TALLYREQUEST></HEADER><BODY><IMPORTDATA><REQUESTDESC><REPORTNAME>Vouchers</REPORTNAME><STATICVARIABLES><SVCURRENTCOMPANY>${xmlCell(companyName || "")}</SVCURRENTCOMPANY></STATICVARIABLES></REQUESTDESC><REQUESTDATA>${voucherXml}</REQUESTDATA></IMPORTDATA></BODY></ENVELOPE>`;
};

export const validateBillAllocations = ({ voucherRows = [] }) => {
  const billNames = new Set(
    voucherRows
      .slice(1)
      .filter((row) => row[1] === "Sales" || row[1] === "Purchase")
      .map((row) => String(row[5] || "").trim())
      .filter(Boolean),
  );
  voucherRows.slice(1).forEach((row) => {
    const voucherType = row[1];
    const billType = voucherType === "Receipt" || voucherType === "Payment" ? (row[10] ? "Agst Ref" : "On Account") : "New Ref";
    const billName = String(row[10] || "").trim();
    if (billType === "Agst Ref" && !billNames.has(billName)) {
      const error = new Error(`No exact New Ref bill exists for ${voucherType} ${row[5] || "(unnumbered)"}: ${billName}`);
      error.code = "TALLY_BILL_NOT_FOUND";
      throw error;
    }
  });
  return true;
};

export const buildTallyMastersXml = ({ companyName, voucherRows }) => {
  const rows = voucherRows.slice(1);
  const ledgerParents = new Map();
  rows.forEach((row) => {
    const source = String(row[9] || "").toLowerCase();
    if (row[2]) ledgerParents.set(row[2], null);
    if (row[1] === "Sales" && toTallyAmount(row[11]) > toTallyAmount(row[13]) + toTallyAmount(row[14]) + toTallyAmount(row[15]) + 0.005) ledgerParents.set("GST Payable", "Duties & Taxes");
    if (row[1] === "Sales" && toTallyAmount(row[12]) > 0) ledgerParents.set("TCS Collected", "Duties & Taxes");
    if (row[1] === "Sales" && toTallyAmount(row[13]) > 0) ledgerParents.set("Output CGST", "Duties & Taxes");
    if (row[1] === "Sales" && toTallyAmount(row[14]) > 0) ledgerParents.set("Output SGST", "Duties & Taxes");
    if (row[1] === "Sales" && toTallyAmount(row[15]) > 0) ledgerParents.set("Output IGST", "Duties & Taxes");
    if (row[3]) {
      if (source.includes("supplier")) ledgerParents.set(row[3], "Sundry Creditors");
      else if (source.includes("customer")) ledgerParents.set(row[3], "Sundry Debtors");
      else if (!ledgerParents.has(row[3])) ledgerParents.set(row[3], null);
    }
  });
  const ledgerXml = [...ledgerParents.keys()].map((name) => {
    const normalized = String(name).toLowerCase();
    const parent = ledgerParents.get(name) || (normalized.includes("cash") || normalized.includes("bank")
      ? "Cash-in-Hand"
      : normalized.includes("gst") || normalized.includes("tcs") || normalized.includes("tax")
        ? "Duties & Taxes"
        : normalized.includes("purchase") || normalized.includes("expense")
          ? "Purchase Accounts"
          : "Sales Accounts");
    const costCentres = rows.some((row) =>
      row[2] === name && String(row[4] || "").trim() && shouldAllocateCostCentre(row[9]));
    return masterLedgerXml({ name, parent, billWise: ["Sundry Debtors", "Sundry Creditors"].includes(ledgerParents.get(name)), costCentres });
  }).join("");
  const builtInVoucherTypes = new Set(["Sales", "Receipt", "Purchase", "Payment", "Journal", "Credit Note", "Debit Note"]);
  const voucherTypeXml = [...new Set(rows.map((row) => row[1]).filter((name) => name && !builtInVoucherTypes.has(name)))].map(masterVoucherTypeXml).join("");
  const costCategoryXml = rows.some((row) => row[9] === "Customer receipt") ? masterCostCategoryXml(PAID_SALES_CATEGORY) : "";
  const costCentreEntries = new Map();
  rows.forEach((row) => {
    const originalName = String(row[4] || "").trim();
    const name = row[9] === "Customer receipt" ? paidSalesCostCentreName(originalName) : originalName;
    if (!name) return;
    const category = row[9] === "Customer receipt" ? PAID_SALES_CATEGORY : "Primary Cost Category";
    costCentreEntries.set(`${category}\u0000${name}`, { name, category });
  });
  const costCentreXml = [...costCentreEntries.values()].map(({ name, category }) => masterCostCentreXml(name, category)).join("");
  return `<?xml version="1.0" encoding="UTF-8"?><ENVELOPE><HEADER><TALLYREQUEST>Import Data</TALLYREQUEST></HEADER><BODY><IMPORTDATA><REQUESTDESC><REPORTNAME>All Masters</REPORTNAME><STATICVARIABLES><SVCURRENTCOMPANY>${xmlCell(companyName || "")}</SVCURRENTCOMPANY><IMPORTDUPS>@@DUPMODIFY</IMPORTDUPS></STATICVARIABLES></REQUESTDESC><REQUESTDATA>${ledgerXml}${voucherTypeXml}${costCategoryXml}${costCentreXml}</REQUESTDATA></IMPORTDATA></BODY></ENVELOPE>`;
};

const createLedgerResolver = ({ ledgerRows = [], ledgerMappings = [] }) => {
  const ledgerNameById = Object.fromEntries(
    ledgerRows.map((ledger) => [ledger.id, ledger.name]),
  );
  const mappedLedgerIdByType = Object.fromEntries(
    ledgerMappings.map((mapping) => [mapping.id, mapping.ledgerId]),
  );

  return (mappingId, fallback) =>
    ledgerNameById[mappedLedgerIdByType[mappingId]] || fallback;
};

export const validateExport = ({ master, voucherRows }) => {
  const warnings = [];

  if (!String(master.companyName || "").trim()) {
    warnings.push("Company name is missing.");
  }
  if (!master.from || !master.to) {
    warnings.push("Transaction date range is incomplete.");
  }
  if (voucherRows.length <= 1) {
    warnings.push("No voucher rows are available for export.");
  }

  const dataRows = voucherRows.slice(1);
  let missingDateCount = 0;
  let missingLedgerCount = 0;
  let missingPartyCount = 0;
  let invalidAmountCount = 0;
  let invalidTypeCount = 0;
  let unbalancedRows = 0;

  dataRows.forEach((row) => {
    const [date, voucherType, ledger, party, , , debit, credit] = row;
    const debitAmount = toTallyAmount(debit);
    const creditAmount = toTallyAmount(credit);
    const hasDebit = debit !== "" && debit != null;
    const hasCredit = credit !== "" && credit != null;

    if (!String(date || "").trim()) missingDateCount += 1;
    if (!String(voucherType || "").trim()) invalidTypeCount += 1;
    if (!String(ledger || "").trim()) missingLedgerCount += 1;
    if (!String(party || "").trim()) missingPartyCount += 1;

    const invalidDebit = hasDebit && debitAmount <= 0;
    const invalidCredit = hasCredit && creditAmount <= 0;
    if ((!hasDebit && !hasCredit) || invalidDebit || invalidCredit) {
      invalidAmountCount += 1;
    }

    if ((hasDebit && hasCredit) || (!hasDebit && !hasCredit)) {
      unbalancedRows += 1;
    }
  });

  if (missingDateCount) {
    warnings.push(`${missingDateCount} voucher row(s) are missing a date.`);
  }
  if (missingLedgerCount) {
    warnings.push(`${missingLedgerCount} voucher row(s) are missing a ledger.`);
  }
  if (missingPartyCount) {
    warnings.push(`${missingPartyCount} voucher row(s) are missing a party.`);
  }
  if (invalidTypeCount) {
    warnings.push(`${invalidTypeCount} voucher row(s) are missing a voucher type.`);
  }
  if (invalidAmountCount) {
    warnings.push(
      `${invalidAmountCount} voucher row(s) have an empty or non-positive debit/credit amount.`,
    );
  }
  if (unbalancedRows) {
    warnings.push(
      `${unbalancedRows} voucher row(s) have invalid debit/credit structure.`,
    );
  }

  return warnings;
};

export const buildVoucherRows = ({
  accounts,
  commonRows,
  customers,
  payments = [],
  payables,
  trips,
  master,
  selectedSubBrandLabel,
  ledgerRows,
  ledgerMappings,
  voucherTypes = [],
}) => {
  const ledgerName = createLedgerResolver({ ledgerRows, ledgerMappings });
  const tripCostCentreName = (row) => tripCostCentreNameForRow(row, trips);
  const fallbackTripCostCentreName = master.tripId
    ? `TRIP-${master.tripId}`
    : "";
  const rows = [
    [
      "Voucher Date",
      "Voucher Type",
      "Ledger",
      "Party",
      "Cost Centre",
      "Reference",
      "Debit",
      "Credit",
      "Narration",
      "Source",
    ],
  ];
  let voucherIndex = 0;
  const exportDate = dateOnly(master.to || master.from || new Date().toISOString());
  const cashLedgerName = ledgerName("cashEntry", "Cash Ledger");
  const pushVoucherRow = ({
    voucherId,
    date,
    ledger,
    party,
    trip,
    reference,
    debit = "",
    credit = "",
    narration,
    sourceTag = "",
    billReference = "",
    gstAmount = 0,
    tcsAmount = 0,
    cgstAmount = 0,
    sgstAmount = 0,
    igstAmount = 0,
    useReference = false,
  }) => {
    const voucher = getVoucherDefinition(voucherTypes, voucherId, voucherId);
    if (!voucher.enabled) return;
    const voucherReference = buildVoucherReference({
      voucher,
      reference,
      index: voucherIndex,
      useReference,
    });
    voucherIndex += 1;
    rows.push([
      dateOnly(date) || exportDate,
      voucher.label,
      ledger,
      party,
      trip,
      voucherReference,
      debit,
      credit,
      narration || voucher.narrationTemplate,
      sourceTag,
      billReference,
      gstAmount,
      tcsAmount,
      cgstAmount,
      sgstAmount,
      igstAmount,
    ]);
    return voucherReference;
  };

  customers.forEach((row) => {
    const receivedAmount = toTallyAmount(row.amount);
    // Post the full invoice so Tally maintains the receivable. The receipt
    // below remains limited to money actually received and settles this bill.
    // Keep the received amount as a fallback for legacy rows without totals,
    // and never let the exported bill be smaller than an already received sum.
    const invoiceAmount = toTallyAmount(row.invoiceTotal ?? row.invoiceAmount ?? receivedAmount);
    const tripName = tripCostCentreName(row);
    const customerName = row.name || "Customer";
    const invoiceReference = row.reference || "";
    let salesBillReference = "";
    const fullyPaid = String(row.status || "").toLowerCase() === "paid" &&
      receivedAmount + 0.005 >= invoiceAmount;
    if (invoiceAmount && fullyPaid && !row.taxBlockedReason) {
      salesBillReference = pushVoucherRow({
        voucherId: "sales",
        date: dateOnly(row.transactionDate || master.to || master.from),
        ledger: ledgerName("travelInvoice", "Sales Ledger"),
        party: customerName,
        trip: tripName,
        reference: invoiceReference,
        credit: invoiceAmount.toFixed(2),
        narration: `${selectedSubBrandLabel} sales invoice`,
        sourceTag: "Customer invoice",
        gstAmount: toTallyAmount(row.gstAmount),
        tcsAmount: toTallyAmount(row.tcsAmount),
        cgstAmount: toTallyAmount(row.cgstAmount),
        sgstAmount: toTallyAmount(row.sgstAmount),
        igstAmount: toTallyAmount(row.igstAmount),
        useReference: true,
      });
    }

    const invoicePayments = payments
      .filter((payment) => Number(payment.invoiceId) === Number(row.id) && Number(payment.amount) > 0)
      .sort((a, b) => new Date(a.paidAt || 0).getTime() - new Date(b.paidAt || 0).getTime());
    const receiptEvents = invoicePayments.length
      ? invoicePayments.map((payment) => ({
        amount: toTallyAmount(payment.amount),
        date: payment.paidAt,
        reference: `REC-PAY-${payment.paymentId}`,
        ledger: payment.ledger === "cash" ? cashLedgerName : ledgerName("customerPayment", "Bank Ledger"),
      }))
      : [];

    receiptEvents.forEach((receipt) => {
      pushVoucherRow({
        voucherId: "receipt",
        date: dateOnly(receipt.date || master.to || master.from),
        ledger: receipt.ledger,
        party: customerName,
        trip: tripName,
        reference: receipt.reference,
        debit: receipt.amount.toFixed(2),
        narration: `${selectedSubBrandLabel} customer receipt | Invoice ${invoiceReference}`,
        sourceTag: "Customer receipt",
        billReference: salesBillReference || "",
        useReference: true,
      });
    });
  });

  payables.forEach((row) => {
    const amount = toTallyAmount(row.amount);
    const paidAmount = toTallyAmount(
      row.paidAmount != null
        ? row.paidAmount
        : String(row.status || "").toLowerCase() === "paid"
          ? row.amount
          : 0,
    );
    if (!amount) return;

    const purchaseReference = row.reference || row.paymentReference || `SUP-BILL-${row.id || "UNKNOWN"}`;
    const purchaseBillReference = pushVoucherRow({
      voucherId: "purchase",
      date: dateOnly(row.transactionDate || row.dueDate || row.paidDate || master.to || master.from),
      ledger: ledgerName("supplierPayable", "Purchase Ledger"),
      party: row.name || row.supplierName || "Supplier",
      trip: tripCostCentreName(row),
      reference: purchaseReference,
      debit: amount.toFixed(2),
      narration: `${selectedSubBrandLabel} supplier payable`,
      sourceTag: "Supplier payable",
      useReference: true,
    });

    if (paidAmount > 0) {
      pushVoucherRow({
        voucherId: "payment",
        date: dateOnly(row.paidAt || row.paidDate || master.to || master.from),
        ledger: String(row.paymentMode || "").toLowerCase() === "cash"
          ? cashLedgerName
          : ledgerName("customerPayment", "Bank Ledger"),
        party: row.name || row.supplierName || "Supplier",
        trip: tripCostCentreName(row),
        reference: `SUP-PAY-${row.id || "UNKNOWN"}`,
        credit: paidAmount.toFixed(2),
        narration: `${selectedSubBrandLabel} supplier payment`,
        sourceTag: "Supplier payment",
        billReference: purchaseBillReference,
        useReference: true,
      });
    }
  });

  const exportedCommonTotal = commonRows.reduce(
    (sum, row) => sum + toTallyAmount(row.amount),
    0,
  );

  commonRows.forEach((row) => {
    const amount = toTallyAmount(row.amount);
    if (!amount) return;

    pushVoucherRow({
      voucherId: "payment",
      date: dateOnly(
        row.transactionDate || row.createdAt || row.date || master.to || master.from,
      ),
      ledger: ledgerName("officeExpense", "Common Ledger"),
      party: row.name || "Office Expenses",
      trip: tripCostCentreName(row) || fallbackTripCostCentreName,
      reference: row.reference || row.category || "COMMON-EXPENSE",
      debit: amount.toFixed(2),
      narration: row.description || `${selectedSubBrandLabel} common expense`,
      sourceTag: "Common expense",
    });
  });

  const commonExpenses = accountAmount(accounts, "officeExpenses");
  const remainingCommonExpenses = commonExpenses - exportedCommonTotal;
  if (remainingCommonExpenses > 0.01) {
    pushVoucherRow({
      voucherId: "payment",
      date: dateOnly(master.to || master.from),
      ledger: ledgerName("officeExpense", "Common Ledger"),
      party: "Office Expenses",
      trip: fallbackTripCostCentreName,
      reference: "COMMON-EXPENSES-BALANCE",
      debit: remainingCommonExpenses.toFixed(2),
      narration: `${selectedSubBrandLabel} common expenses balance`,
      sourceTag: "Common expense balance",
    });
  }

  return rows;
};
