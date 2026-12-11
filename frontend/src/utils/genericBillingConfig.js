export const DEFAULT_GENERIC_BILLING_CONFIG = {
  invoices: { billingNumber: true, billDate: false, gstTax: true, uploadPdf: false },
  expenses: { billingNumber: true, billDate: true, gstTax: false, uploadPdf: true },
};
export const EMPTY_GENERIC_BILLING_CONFIG = {
  invoices: { billingNumber: false, billDate: false, gstTax: false, uploadPdf: false },
  expenses: { billingNumber: false, billDate: false, gstTax: false, uploadPdf: false },
};

export function parseGenericBillingConfig(value) {
  try {
    const parsed = typeof value === "string" ? JSON.parse(value) : value;
    return {
      // Bill Date was removed from Generic CRM invoice settings. Override any
      // legacy saved value so old tenant JSON cannot bring the field back.
      invoices: { ...DEFAULT_GENERIC_BILLING_CONFIG.invoices, ...(parsed?.invoices || {}), billDate: false },
      expenses: { ...DEFAULT_GENERIC_BILLING_CONFIG.expenses, ...(parsed?.expenses || {}) },
    };
  } catch {
    return DEFAULT_GENERIC_BILLING_CONFIG;
  }
}
