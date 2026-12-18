import { describe, expect, it } from "vitest";
import {
  buildTallyMastersXml,
  buildTallyXml,
  buildVoucherRows,
  salesVoucherBreakdown,
} from "./tallyExportBuilder";

const master = {
  companyName: "Test Travel Company",
  from: "2026-09-07",
  to: "2026-09-07",
};

const makeRows = () => buildVoucherRows({
  accounts: [],
  commonRows: [],
  customers: [{
    id: 1,
    reference: "INTERNAL-INVOICE-1",
    paymentReference: "REC-0002",
    name: "Customer One",
    invoiceTotal: 246750.90,
    amount: 246750.90,
    status: "Paid",
    transactionDate: "2026-09-07",
    itineraryId: 1,
    gstRetrieved: true,
    gstAmount: 22431.90,
    tcsAmount: 0,
  }],
  payments: [{ paymentId: 101, invoiceId: 1, amount: 246750.90, paidAt: "2026-09-07", ledger: "bank" }],
  payables: [
    ["Vendor One", 20000, "PAY-0004"],
    ["Vendor Two", 50000, "PAY-0006"],
    ["Vendor Three", 100000, "PAY-0008"],
  ].map(([name, amount, paymentReference], index) => ({
    reference: `INTERNAL-PAYABLE-${index + 1}`,
    name,
    amount,
    status: "paid",
    paidAt: "2026-09-07",
    paymentReference,
    itineraryId: 1,
  })),
  trips: [{ id: 1, destination: "Test Trip" }],
  tripTaxes: {},
  master,
  selectedSubBrandLabel: "Travel",
});

describe("Tally voucher export", () => {
  it("balances separate TMC invoices with inclusive intra-state and inter-state GST", () => {
    const customers = [
      { id: 1, reference: "TMC-1", name: "A", status: "Paid", amount: 30000, invoiceTotal: 30000, gstAmount: 1428.57, cgstAmount: 714.29, sgstAmount: 714.28, tripId: 8 },
      { id: 2, reference: "TMC-2", name: "B", status: "Paid", amount: 30000, invoiceTotal: 30000, gstAmount: 1428.57, igstAmount: 1428.57, tripId: 8 },
    ];
    const rows = buildVoucherRows({ accounts: [], commonRows: [], customers, payments: [], payables: [], trips: [{ id: "tmc-8", tmcTripId: 8, destination: "School" }], tripTaxes: {}, master, selectedSubBrandLabel: "TMC" });
    const salesRows = rows.slice(1).filter((row) => row[1] === "Sales");
    expect(salesRows).toHaveLength(2);
    expect(salesRows.map(salesVoucherBreakdown)).toEqual([
      { gross: 30000, taxable: 28571.43, taxEntries: [{ ledger: "Output CGST", amount: 714.29 }, { ledger: "Output SGST", amount: 714.28 }] },
      { gross: 30000, taxable: 28571.43, taxEntries: [{ ledger: "Output IGST", amount: 1428.57 }] },
    ]);
    const xml = buildTallyXml({ companyName: master.companyName, voucherRows: rows });
    const vouchers = [...xml.matchAll(/<VOUCHER VCHTYPE="Sales"[\s\S]*?<\/VOUCHER>/g)].map((match) => match[0]);
    expect(vouchers).toHaveLength(2);
    for (const voucher of vouchers) {
      expect(voucher).toContain("<COSTCENTREALLOCATIONS.LIST><NAME>School</NAME><AMOUNT>28571.43</AMOUNT>");
      expect(voucher).not.toContain("<LEDGERNAME>GST Payable</LEDGERNAME>");
    }
    expect(vouchers[0]).toContain("<LEDGERNAME>Output CGST</LEDGERNAME>");
    expect(vouchers[0]).toContain("<LEDGERNAME>Output SGST</LEDGERNAME>");
    expect(vouchers[1]).toContain("<LEDGERNAME>Output IGST</LEDGERNAME>");
  });
  it("withholds Sales when GST states are missing while retaining an On Account receipt", () => {
    const rows = buildVoucherRows({ accounts: [], commonRows: [],
      customers: [{ id: 1, reference: "TMC-1", name: "A", status: "Paid", amount: 30000, invoiceTotal: 30000, gstAmount: 1428.57, taxBlockedReason: "Set GST states", tripId: 8 }],
      payments: [{ paymentId: 11, invoiceId: 1, amount: 30000, paidAt: "2026-09-07", ledger: "bank" }],
      payables: [], trips: [{ id: "tmc-8", tmcTripId: 8, destination: "School" }], tripTaxes: {}, master, selectedSubBrandLabel: "TMC" });
    expect(rows.slice(1).map((row) => row[1])).toEqual(["Receipt"]);
    expect(rows[1][10]).toBe("");
    const xml = buildTallyXml({ companyName: master.companyName, voucherRows: rows });
    expect(xml).toContain("<BILLTYPE>On Account</BILLTYPE>");
    expect(xml).not.toContain('VCHTYPE="Sales"');
  });
  it("keeps existing cost-centre identity when a destination is renamed", () => {
    const exported = destination => buildVoucherRows({ accounts: [], commonRows: [], payments: [],
      customers: [{ reference: 'INV-1', name: 'School', invoiceTotal: 1000, amount: 1000, status: 'Paid', itineraryId: 1, tripName: destination }],
      payables: [], trips: [{ id: 1, destination }], tripTaxes: {}, master, selectedSubBrandLabel: 'Travel' });
    const before = buildTallyMastersXml({ companyName: master.companyName, voucherRows: exported('Singapore') });
    const after = buildTallyMastersXml({ companyName: master.companyName, voucherRows: exported('New destination') });
    expect(after).toBe(before);
    expect(after).toContain('<COSTCENTRE NAME="TRIP-1" ACTION="Create">');
  });
  it("posts invoice base and GST inside one balanced Sales voucher", () => {
    const rows = makeRows();
    const xml = buildTallyXml({ companyName: master.companyName, voucherRows: rows });
    const sales = xml.match(/<VOUCHER VCHTYPE="Sales"[\s\S]*?<\/VOUCHER>/)?.[0] || "";
    expect(sales).toContain("<LEDGERNAME>Sales Ledger</LEDGERNAME>");
    expect(sales).toContain("<AMOUNT>224319.00</AMOUNT>");
    expect(sales).toContain("<LEDGERNAME>GST Payable</LEDGERNAME>");
    expect(sales).toContain("<AMOUNT>22431.90</AMOUNT>");
    expect(sales).toContain("<AMOUNT>-246750.90</AMOUNT>");
    expect(xml).not.toContain('<VOUCHER VCHTYPE="Journal"');
  });

  it("keeps exact stable settlement references and dates", () => {
    const rows = makeRows();
    const xml = buildTallyXml({ companyName: master.companyName, voucherRows: rows });
    expect((xml.match(/<BILLTYPE>Agst Ref<\/BILLTYPE>/g) || [])).toHaveLength(4);
    for (const reference of ["INTERNAL-INVOICE-1", "INTERNAL-PAYABLE-1", "INTERNAL-PAYABLE-2", "INTERNAL-PAYABLE-3"]) {
      expect(xml).toContain(`<NAME>${reference}</NAME><BILLTYPE>Agst Ref</BILLTYPE>`);
    }
    expect(xml).toContain("<DATE>20260907</DATE>");
  });

  it("keeps GST Payable under Duties & Taxes and omits the Travel master", () => {
    const xml = buildTallyMastersXml({ companyName: master.companyName, voucherRows: makeRows() });
    expect(xml).toContain('<LEDGER NAME="GST Payable" ACTION="Create"><NAME>GST Payable</NAME><PARENT>Duties &amp; Taxes</PARENT><ISBILLWISEON>No</ISBILLWISEON>');
    expect(xml).not.toContain('<LEDGER NAME="Travel"');
  });

  it("creates one trip cost centre master and enables it on posting ledgers", () => {
    const xml = buildTallyMastersXml({ companyName: master.companyName, voucherRows: makeRows() });
    expect(xml).toContain('<COSTCENTRE NAME="TRIP-1" ACTION="Create">');
    expect(xml.match(/<COSTCENTRE NAME="TRIP-1"/g)).toHaveLength(1);
    expect(xml).toContain("<ISCOSTCENTRESON>Yes</ISCOSTCENTRESON>");
    expect(xml).not.toContain('<LEDGER NAME="TRIP-1"');
  });

  it("allocates sales and customer receipts to the trip without double-counting supplier settlements", () => {
    const xml = buildTallyXml({ companyName: master.companyName, voucherRows: makeRows() });
    const sales = xml.match(/<VOUCHER VCHTYPE="Sales"[\s\S]*?<\/VOUCHER>/)?.[0] || "";
    const purchase = xml.match(/<VOUCHER VCHTYPE="Purchase"[\s\S]*?<\/VOUCHER>/)?.[0] || "";
    const receipt = xml.match(/<VOUCHER VCHTYPE="Receipt"[\s\S]*?<\/VOUCHER>/)?.[0] || "";
    const payment = xml.match(/<VOUCHER VCHTYPE="Payment"[\s\S]*?<\/VOUCHER>/)?.[0] || "";

    for (const voucher of [sales, purchase]) {
      expect(voucher).toContain("<CATEGORYALLOCATIONS.LIST>");
      expect(voucher).toContain("<NAME>TRIP-1</NAME>");
    }
    expect(receipt).toContain("<CATEGORY>Paid Sales</CATEGORY>");
    expect(receipt).toContain("<NAME>Paid - TRIP-1</NAME>");
    expect(payment).not.toContain("COSTCENTREALLOCATIONS.LIST");
  });

  it("creates a separate Paid Sales cost category for customer receipts", () => {
    const xml = buildTallyMastersXml({ companyName: master.companyName, voucherRows: makeRows() });
    expect(xml).toContain('<COSTCATEGORY NAME="Paid Sales" ACTION="Create">');
    expect(xml).toContain('<COSTCENTRE NAME="Paid - TRIP-1" ACTION="Create">');
  });

  it("groups TMC sales and purchase details under the same named trip", () => {
    const rows = buildVoucherRows({
      accounts: [], commonRows: [], payments: [],
      customers: [{ reference: "INV-TMC-8", name: "School", invoiceTotal: 185000, amount: 185000, status: "Paid", tripId: 8, itineraryId: 1 }],
      payables: [{ reference: "PO-TMC-8", name: "Hotel", amount: 65000, tripId: 8, itineraryId: 1 }],
      trips: [{ id: "tmc-8", tmcTripId: 8, tripCode: "SCHOOL-8", destination: "Singapore", ledgerType: "tmc" }],
      tripTaxes: {}, master, selectedSubBrandLabel: "TMC",
    });
    const name = "SCHOOL-8 - Singapore";
    const mastersXml = buildTallyMastersXml({ companyName: master.companyName, voucherRows: rows });
    const vouchersXml = buildTallyXml({ companyName: master.companyName, voucherRows: rows });

    expect(mastersXml).toContain(`<COSTCENTRE NAME="${name}" ACTION="Create">`);
    for (const [type, amount] of [["Sales", "185000.00"], ["Purchase", "-65000.00"]]) {
      const voucher = vouchersXml.match(new RegExp(`<VOUCHER VCHTYPE="${type}"[\\s\\S]*?<\\/VOUCHER>`))?.[0] || "";
      expect(voucher).toContain(`<NAME>${name}</NAME>`);
      expect(voucher).toContain(`<AMOUNT>${amount}</AMOUNT></COSTCENTREALLOCATIONS.LIST>`);
    }
    expect(vouchersXml).toContain("<REFERENCE>INV-TMC-8</REFERENCE>");
    expect(vouchersXml).toContain("<REFERENCE>PO-TMC-8</REFERENCE>");
  });

  it("exports TMC GST from an inclusive invoice without increasing sales", () => {
    const rows = buildVoucherRows({
      accounts: [], commonRows: [], payments: [], payables: [],
      customers: [{ reference: "TINV-8", name: "Parent", tripId: 8, invoiceTotal: 30000, amount: 30000, status: "Paid", gstRetrieved: true, gstAmount: 1428.57, tcsAmount: 0 }],
      trips: [{ id: "tmc-8", tripCode: "SCHOOL-8", destination: "Singapore" }],
      tripTaxes: {}, master, selectedSubBrandLabel: "TMC",
    });
    const xml = buildTallyXml({ companyName: master.companyName, voucherRows: rows });
    const sales = xml.match(/<VOUCHER VCHTYPE="Sales"[\s\S]*?<\/VOUCHER>/)?.[0] || "";
    expect(sales).toContain("<AMOUNT>-30000.00</AMOUNT>");
    expect(sales).toContain("<AMOUNT>28571.43</AMOUNT>");
    expect(sales).toContain("<LEDGERNAME>GST Payable</LEDGERNAME>");
    expect(sales).toContain("<AMOUNT>1428.57</AMOUNT>");
  });

  it("keeps CGST and SGST inside the Sales voucher without adding tax to gross", () => {
    const rows = buildVoucherRows({
      accounts: [], commonRows: [], payments: [], payables: [],
      customers: [{ reference: "INV-SPLIT-1", name: "School", itineraryId: 1, invoiceTotal: 1180, amount: 1180, status: "Paid", gstAmount: 180, cgstAmount: 90, sgstAmount: 90 }],
      trips: [{ id: 1, destination: "Agra" }], tripTaxes: {}, master, selectedSubBrandLabel: "Travel",
    });
    const xml = buildTallyXml({ companyName: master.companyName, voucherRows: rows });
    expect(xml).toContain("<LEDGERNAME>Sales Ledger</LEDGERNAME>");
    expect(xml).toContain("<AMOUNT>1000.00</AMOUNT>");
    expect(xml).toContain("<LEDGERNAME>Output CGST</LEDGERNAME>");
    expect(xml).toContain("<LEDGERNAME>Output SGST</LEDGERNAME>");
    expect(xml).not.toContain("<LEDGERNAME>GST Payable</LEDGERNAME>");
    expect(xml).toContain("<AMOUNT>-1180.00</AMOUNT>");
  });

  it("uses first-of-month dates in Educational Mode and preserves GST accounting", () => {
    const xml = buildTallyXml({ companyName: master.companyName, voucherRows: makeRows(), educationalMode: true });
    expect(xml).toContain("<DATE>20260901</DATE>");
    expect(xml).toContain("Original transaction date: 2026-09-07");
    expect(xml).toContain("<LEDGERNAME>Sales Ledger</LEDGERNAME>");
    expect(xml).toContain("<LEDGERNAME>GST Payable</LEDGERNAME>");
  });

  it("alters existing paid Sales and Receipt vouchers", () => {
    const rows = makeRows();
    const xml = buildTallyXml({
      companyName: master.companyName,
      voucherRows: rows,
      alterExistingReceipts: true,
    });
    const receipt = xml.match(/<VOUCHER VCHTYPE="Receipt"[\s\S]*?<\/VOUCHER>/)?.[0] || "";
    const sales = xml.match(/<VOUCHER VCHTYPE="Sales"[\s\S]*?<\/VOUCHER>/)?.[0] || "";

    expect(receipt).toContain('ACTION="Alter"');
    expect(receipt).toContain('TAGNAME="Voucher Number" TAGVALUE="REC-PAY-101"');
    expect(sales).toContain('ACTION="Alter"');
  });

  it("keeps a partial receipt On Account and emits Sales when its balance clears", () => {
    const rows = buildVoucherRows({
      accounts: [],
      commonRows: [],
      customers: [{
        id: 5,
        reference: "INV-PAID-1",
        paymentReference: "REC-PAID-1",
        name: "Customer One",
        invoiceTotal: 120000,
        amount: 40000,
        status: "Partial",
        transactionDate: "2026-09-07",
        itineraryId: 1,
      }],
      payments: [{ paymentId: 55, invoiceId: 5, amount: 40000, paidAt: "2026-09-07", ledger: "bank" }],
      payables: [],
      trips: [{ id: 1, destination: "Test Trip" }],
      tripTaxes: {},
      master,
      selectedSubBrandLabel: "Travel",
    });
    const xml = buildTallyXml({ companyName: master.companyName, voucherRows: rows });
    const sales = xml.match(/<VOUCHER VCHTYPE="Sales"[\s\S]*?<\/VOUCHER>/)?.[0] || "";
    const receipt = xml.match(/<VOUCHER VCHTYPE="Receipt"[\s\S]*?<\/VOUCHER>/)?.[0] || "";

    expect(sales).toBe("");
    expect(receipt).toContain("<AMOUNT>-40000.00</AMOUNT>");
    expect(receipt).toContain("<AMOUNT>40000.00</AMOUNT>");
    expect(receipt).toContain("<BILLTYPE>On Account</BILLTYPE>");
    expect(receipt).toContain("Invoice INV-PAID-1");
    const settledRows = buildVoucherRows({
      accounts: [], commonRows: [], customers: [{ id: 5, reference: "INV-PAID-1", name: "Customer One", invoiceTotal: 120000, amount: 120000, status: "Paid", itineraryId: 1 }],
      payments: [{ paymentId: 55, invoiceId: 5, amount: 40000, ledger: "bank" }, { paymentId: 56, invoiceId: 5, amount: 80000, ledger: "bank" }],
      payables: [], trips: [{ id: 1, destination: "Test Trip" }], tripTaxes: {}, master, selectedSubBrandLabel: "Travel",
    });
    const settledXml = buildTallyXml({ companyName: master.companyName, voucherRows: settledRows });
    expect((settledXml.match(/<VOUCHER VCHTYPE="Sales"/g) || [])).toHaveLength(1);
    expect((settledXml.match(/<VOUCHER VCHTYPE="Receipt"/g) || [])).toHaveLength(2);
    expect(settledXml).toContain("<NAME>INV-PAID-1</NAME><BILLTYPE>Agst Ref</BILLTYPE>");
  });

  it("allocates trip operating expenses to the same cost centre", () => {
    const rows = buildVoucherRows({
      accounts: [],
      commonRows: [{ reference: "EXP-1", amount: 2500, transactionDate: "2026-09-15", itineraryId: 1, name: "Hotel expense" }],
      customers: [],
      payables: [],
      trips: [],
      tripTaxes: {},
      master,
      selectedSubBrandLabel: "Travel",
    });
    const xml = buildTallyXml({ companyName: master.companyName, voucherRows: rows });
    const expense = xml.match(/<VOUCHER VCHTYPE="Payment"[\s\S]*?<\/VOUCHER>/)?.[0] || "";

    expect(expense).toContain("<DATE>20260915</DATE>");
    expect(expense).toContain("<CATEGORYALLOCATIONS.LIST>");
    expect(expense).toContain("<NAME>TRIP-1</NAME>");
  });

  it("uses a payable transaction date instead of its due date", () => {
    const rows = buildVoucherRows({
      accounts: [],
      commonRows: [],
      customers: [],
      payables: [{ reference: "PUR-1", name: "Supplier", amount: 5000, transactionDate: "2026-09-15", dueDate: "2026-10-01", itineraryId: 1 }],
      trips: [],
      tripTaxes: {},
      master,
      selectedSubBrandLabel: "Travel",
    });
    const xml = buildTallyXml({ companyName: master.companyName, voucherRows: rows });
    const purchase = xml.match(/<VOUCHER VCHTYPE="Purchase"[\s\S]*?<\/VOUCHER>/)?.[0] || "";

    expect(purchase).toContain("<DATE>20260915</DATE>");
    expect(purchase).not.toContain("<DATE>20261001</DATE>");
  });

  it("rejects an Agst Ref with no exact New Ref", () => {
    const rows = makeRows();
    rows.find((row) => row[1] === "Receipt")[10] = "MISSING-BILL";
    expect(() => buildTallyXml({ companyName: master.companyName, voucherRows: rows })).toThrowError(
      expect.objectContaining({ code: "TALLY_BILL_NOT_FOUND" }),
    );
  });
});
