import { describe, expect, it } from "vitest";
import {
  DEFAULT_GENERIC_BILLING_CONFIG,
  parseGenericBillingConfig,
} from "../utils/genericBillingConfig";

describe("Generic CRM billing defaults", () => {
  it("matches the Generic CRM Billing & PDF defaults", () => {
    expect(DEFAULT_GENERIC_BILLING_CONFIG).toEqual({
      invoices: { billingNumber: true, billDate: false, gstTax: true, uploadPdf: false },
      expenses: { billingNumber: true, billDate: true, gstTax: false, uploadPdf: true },
    });
  });

  it("preserves explicit saved values while filling missing fields from the new defaults", () => {
    expect(parseGenericBillingConfig(JSON.stringify({
      invoices: { billDate: true, uploadPdf: true },
      expenses: { billDate: false },
    }))).toEqual({
      invoices: { billingNumber: true, billDate: false, gstTax: true, uploadPdf: true },
      expenses: { billingNumber: true, billDate: false, gstTax: false, uploadPdf: true },
    });
  });
});
