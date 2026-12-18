import { describe, expect, it } from "vitest";
import { getTripLedgerRows } from "./tallyMath";

describe("Tally voucher summary profit/loss", () => {
  it("deducts GST once from cash and accrual profit", () => {
    const [summary] = getTripLedgerRows({
      trips: [{ id: 1, destination: "Singapore" }],
      customers: [{
        itineraryId: 1,
        invoiceTotal: 269052,
        amount: 134526,
        gstRetrieved: true,
        gstAmount: 14413.5,
        tcsAmount: 0,
      }],
      payables: [],
      suppliers: [],
      tripTaxes: {},
    });

    expect(summary.sales).toBe(134526);
    expect(summary.unpaidSales).toBe(134526);
    expect(summary.purchase).toBe(0);
    expect(summary.cashProfit).toBe(120112.5);
    expect(summary.accrualProfit).toBe(254638.5);
  });
});

it("keeps TMC trip GST separate from an itinerary with the same numeric id", () => {
  const rows = getTripLedgerRows({
    trips: [{ id: 8, destination: "Other itinerary" }, { id: "tmc-8", destination: "School trip" }],
    customers: [{ tripId: 8, invoiceTotal: 30000, amount: 0, gstRetrieved: true, gstAmount: 1428.57 }],
  });
  expect(rows[0]).toMatchObject({ invoicedSales: 0, gst: 0 });
  expect(rows[1]).toMatchObject({ invoicedSales: 30000, gst: 1428.57 });
});
