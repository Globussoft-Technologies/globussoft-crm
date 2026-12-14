import { describe, expect, it } from "vitest";
import { parseGenericBillingConfig } from "../utils/genericBillingConfig";

describe("parseGenericBillingConfig", () => {
  it("keeps selected invoice and expense fields from tenant settings", () => {
    const config = parseGenericBillingConfig(JSON.stringify({ invoices: { billingNumber: false }, expenses: { gstTax: false } }));
    expect(config.invoices.billingNumber).toBe(false);
    expect(config.invoices.billDate).toBe(false);
    expect(config.expenses.gstTax).toBe(false);
  });
});
