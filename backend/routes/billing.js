const express = require("express");
const { verifyToken } = require("../middleware/auth");
const { roleOrWellnessPermissionForSharedRoute } = require("../middleware/wellnessPermissionGate");
const {
  requirePermission,
  requireAnyPermission,
} = require("../middleware/requirePermission");
const crypto = require("crypto");
const fs = require("fs");
const PDFDocument = require("pdfkit");
// Shared ₹-glyph fix: registers the embedded Poppins family under the Helvetica
// names so the rupee sign renders as ₹ instead of "¹" (built-in WinAnsi gap).
const { applyRupeeCapableFonts } = require("../services/pdfRenderer");
const pdfRenderer = require("../services/pdfRenderer");
const { uploadDocumentSingle, validateDocument } = require("../middleware/uploadHandler");
const { uploadFile } = require("../services/s3Service");

const router = express.Router();
const PAID_INVOICE_VOID_WINDOW_MS = 5 * 24 * 60 * 60 * 1000;
const invoiceExportGate = roleOrWellnessPermissionForSharedRoute(
  ["ADMIN", "MANAGER"],
  [{ module: "invoices", action: "export" }],
);
const invoiceUpdateGate = roleOrWellnessPermissionForSharedRoute(
  ["ADMIN", "MANAGER"],
  [{ module: "invoices", action: "update" }],
);
const invoiceRefundGate = roleOrWellnessPermissionForSharedRoute(
  ["ADMIN", "MANAGER"],
  [{ module: "payments", action: "refund" }],
);
const invoiceManageGate = roleOrWellnessPermissionForSharedRoute(
  ["ADMIN"],
  [{ module: "invoices", action: "manage" }],
);
const invoiceVoidPermission = requireAnyPermission([
  { module: "invoices", action: "update" },
  { module: "invoices", action: "delete" },
]);
const prisma = require("../lib/prisma");
const { writeAudit, diffFields } = require("../lib/audit");
const { formatMoney } = require("../utils/formatMoney");
const { getFrontendUrlFromRequest } = require("../lib/requestOrigin");
const { syncPlotBookingInvoice } = require("../lib/plotBookingInvoice");
const {
  sanitizeText,
  sanitizeJsonForStringColumn,
} = require("../lib/sanitizeJson");
// #577 — wire fieldFilter into Invoice routes so the FieldPermissions UI
// rules are actually enforced (not just stored). Mirrors the deals.js +
// contacts.js adoption pattern from #464.
const {
  filterReadFields,
  filterWriteFields,
} = require("../middleware/fieldFilter");
// PRD §4.4 — CA / Tally file-download exporters. Pure helpers; the
// route handler does the Prisma fetch + shape mapping then delegates.
const { buildTallyXml } = require("../lib/tallyXmlExport");
const { buildCaCsv } = require("../lib/caCsvExport");
const {
  buildVisitInvoiceLineItems,
  resolveServiceAmount,
} = require("../lib/inventoryConsumption");
const { computeCouponDiscount } = require("../lib/walletCodes");
const { loadCouponForApply } = require("../lib/couponApply");

const WELLNESS_PAYMENT_MODES = new Set([
  "cash",
  "card",
  "online",
  "upi",
  "pay_later",
  "wallet",
  "razorpay",
  "stripe",
  "wallet_redemption",
  "cashback_redemption",
  "bank_transfer",
  "other",
]);
const WELLNESS_GSTIN_RE = /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][0-9][Z][0-9A-Z]$/;
const INVOICE_SETTING_KEYS = [
  "invoice.brandName",
  "invoice.brandColor",
  "invoice.themeColor",
  "invoice.logoUrl",
  "invoice.logo",
  "invoice.tagline",
  "invoice.companyAddress",
  "invoice.address",
  "invoice.companyPhone",
  "invoice.companyEmail",
  "invoice.companyWebsite",
  "invoice.documentTitle",
  "invoice.taxRate",
  "invoice.notes",
  "branding.name",
  "branding.color",
  "branding.logoUrl",
  "branding.logo",
  "branding.primaryColor",
  "branding.themeColor",
  "branding.tagline",
  "branding.address",
  "branding.phone",
  "branding.email",
  "branding.website",
  "branding.invoiceNotes",
  "company.name",
  "company.logoUrl",
  "company.address",
  "company.phone",
  "company.email",
  "company.website",
  "company.invoiceTitle",
  "company.tagline",
  "tax.rate",
  "businessAddress",
];

function parseCouponServiceIds(value) {
  if (!value) return [];
  try {
    const parsed = JSON.parse(value);
    return Array.isArray(parsed)
      ? [...new Set(parsed.map(Number).filter((id) => Number.isInteger(id) && id > 0))]
      : [];
  } catch (_error) {
    return [];
  }
}

function isTravelRequest(req) {
  return req.user?.vertical === "travel";
}

function isWellnessRequest(req) {
  return req.user?.vertical === "wellness";
}

function isGenericRequest(req) {
  return !req.user?.vertical || req.user.vertical === "generic";
}

async function loadInvoiceBrandContext(tenantId, tenant) {
  let settings = [];
  let clinic = null;
  try {
    if (prisma.tenantSetting?.findMany) {
      settings = await prisma.tenantSetting.findMany({
        where: { tenantId, key: { in: INVOICE_SETTING_KEYS } },
        select: { key: true, value: true },
      });
    }
  } catch (_e) {
    // Older deployments may not have the optional invoice settings yet.
  }
  try {
    if (prisma.location?.findFirst) {
      clinic = await prisma.location.findFirst({
        where: { tenantId, isActive: true },
        orderBy: { id: "asc" },
      });
      if (!clinic) {
        clinic = await prisma.location.findFirst({
          where: { tenantId },
          orderBy: { id: "asc" },
        });
      }
    }
  } catch (_e) {
    // The tenant branding still renders when a clinic location is unavailable.
  }
  let logoBuffer = null;
  const logoSettingKeys = new Set([
    "invoice.logoUrl",
    "invoice.logo",
    "branding.logoUrl",
    "branding.logo",
    "company.logoUrl",
  ]);
  const logoCandidates = [
    tenant?.logoUrl,
    ...settings
      .filter((row) => logoSettingKeys.has(row?.key))
      .map((row) => row.value),
  ].filter((value, index, values) => value && values.indexOf(value) === index);
  for (const logoUrl of logoCandidates) {
    try {
      logoBuffer = await pdfRenderer.resolveProfessionalInvoiceLogo(logoUrl);
      if (logoBuffer) break;
    } catch (_e) {
      // Try another tenant-scoped branding setting before using text only.
    }
  }
  // Match the Generic CRM shell exactly: a tenant-uploaded logo wins; when it
  // is absent, use the same default brand icon shown in the sidebar. Wellness
  // and Travel retain their independent logo resolution and never use this.
  if (!logoBuffer && (tenant?.vertical || "generic") === "generic") {
    try {
      const fs = require("fs");
      const path = require("path");
      const defaultLogoPath = path.join(__dirname, "..", "..", "frontend", "public", "logo-header-nobg.png");
      if (fs.existsSync(defaultLogoPath)) logoBuffer = fs.readFileSync(defaultLogoPath);
    } catch (_e) {
      // Text-only header remains a safe final fallback if the asset is absent.
    }
  }
  return { settings, clinic, logoBuffer };
}

// Travel fields are intentionally not part of non-travel response shapes.
// Tenant isolation prevents cross-tenant reads, but keeping the vertical-only
// keys out of generic/wellness responses also prevents accidental UI/API
// coupling when shared billing consumers evolve.
function stripTravelFieldsForNonTravel(record, req) {
  if (isTravelRequest(req) || record == null) return record;
  if (Array.isArray(record)) {
    return record.map((row) => stripTravelFieldsForNonTravel(row, req));
  }
  if (typeof record !== "object") return record;
  const safe = { ...record };
  delete safe.subBrand;
  delete safe.legalEntityCode;
  if (safe.contact && typeof safe.contact === "object") {
    safe.contact = { ...safe.contact };
    delete safe.contact.subBrand;
  }
  return safe;
}

function optionalInvoiceText(value, maxLength = 5000) {
  if (value == null || value === "") return null;
  const cleaned = sanitizeText(String(value)).slice(0, maxLength);
  return cleaned || null;
}

function parseInvoiceJson(value, fallback = null) {
  if (value && typeof value === "object") return value;
  if (typeof value !== "string") return fallback;
  try {
    return JSON.parse(value);
  } catch (_err) {
    return fallback;
  }
}

function wellnessPaymentModeFromPayment(payment) {
  const metadata = parseInvoiceJson(payment?.metadata, {}) || {};
  const method = String(
    metadata.paymentMode || metadata.method || payment?.paymentMode || "",
  ).toLowerCase();
  if (method) return method;
  const gateway = String(payment?.gateway || "").toLowerCase();
  if (gateway === "razorpay") return "razorpay";
  if (gateway === "stripe") return "card";
  return gateway || null;
}

function hasInvoiceLineItemSnapshot(invoice) {
  const parsed = parseInvoiceJson(invoice?.lineItemsJson, null);
  return Array.isArray(parsed) || Array.isArray(parsed?.items);
}

function importedWellnessInvoiceLineItems(invoice) {
  const imported = parseInvoiceJson(invoice?.lineItemsJson, null);
  if (!imported || Array.isArray(imported) || typeof imported !== "object") return [];
  if (Array.isArray(imported.items)) return imported.items;
  const source = imported.source && typeof imported.source === "object" && !Array.isArray(imported.source)
    ? imported.source
    : imported;
  const groups = [
    { type: "service", nameKeys: ["services", "Services"], countKeys: ["Total Services Sold", "totalServicesSold"] },
    { type: "product", nameKeys: ["products", "Products"], countKeys: ["Total Products Sold", "totalProductsSold"] },
    { type: "package", nameKeys: ["packages", "Packages"], countKeys: ["Total Packages Sold", "totalPackagesSold"] },
    { type: "membership", nameKeys: ["membership", "Membership"], countKeys: ["Total Memberships Sold", "totalMembershipsSold"] },
    { type: "giftcard", nameKeys: ["giftcard", "gift_card", "Gift Card", "Gift Cards"], countKeys: ["Total Gift Cards Sold", "totalGiftCardsSold"] },
  ];
  const lineItems = [];

  for (const group of groups) {
    const namesValue = group.nameKeys
      .map((key) => imported[key] || source[key])
      .find((value) => value != null && String(value).trim());
    const namesText = String(namesValue || "").trim();
    if (!namesText) continue;

    const countValue = group.countKeys
      .map((key) => source[key] ?? imported[key])
      .find((value) => value != null && String(value).trim() !== "");
    const totalQuantity = Number.parseInt(countValue, 10);
    const parsedNames = namesText.split(/\s*,\s*/).filter(Boolean);
    const canSplitNames = parsedNames.length > 1 &&
      (!Number.isFinite(totalQuantity) || totalQuantity <= 0 || totalQuantity === parsedNames.length);
    const names = canSplitNames ? parsedNames : [namesText];
    const quantityPerName = names.length > 1
      ? 1
      : Number.isFinite(totalQuantity) && totalQuantity > 0
        ? totalQuantity
        : 1;

    for (const name of names) {
      lineItems.push({
        type: group.type,
        itemId: null,
        name: name.trim(),
        quantity: quantityPerName,
        // The import stores category names and aggregate counts, not reliable
        // per-item prices. Keep those unknown rather than inventing amounts.
        unitPrice: null,
        amount: null,
      });
    }
  }

  return lineItems;
}

const WELLNESS_IMPORTED_PAYMENT_FIELDS = [
  "Cash",
  "Card",
  "Online",
  "UPI",
  "Pay Later",
  "Wallet",
  "Other",
  "Razorpay",
  "Stripe",
  "Wallet Redemption",
  "Cashback Redemption",
];

function withWellnessImportedPaymentSplit(invoice) {
  const lineItems = parseInvoiceJson(invoice?.lineItemsJson, null);
  const source =
    lineItems && !Array.isArray(lineItems) && typeof lineItems === "object"
      ? lineItems.source
      : null;
  if (!source || typeof source !== "object" || Array.isArray(source)) {
    return invoice;
  }

  const importedPaymentSplit = {};
  for (const field of WELLNESS_IMPORTED_PAYMENT_FIELDS) {
    const value = source[field];
    if (value != null && String(value).trim() !== "") {
      importedPaymentSplit[field] = value;
    }
  }
  return Object.keys(importedPaymentSplit).length > 0
    ? { ...invoice, importedPaymentSplit }
    : invoice;
}

/**
 * Hydrate wellness visit invoices from the clinical source rows. This is
 * intentionally read-time compatible with legacy invoices whose snapshot was
 * created before ServiceConsumption was added: no migration or backfill is
 * required for the ledger to show the current service/product/drug details.
 */
async function hydrateWellnessInvoiceRows(invoices, tenantId) {
  if (!Array.isArray(invoices) || invoices.length === 0) return invoices;
  // Keep the imported payment split as response metadata before replacing an
  // imported source object with the generated clinical line-item snapshot.
  // This only decorates the response row; it never writes to the invoice.
  const invoicesWithPaymentSplit = invoices.map(withWellnessImportedPaymentSplit);
  const importedItemsByInvoiceId = new Map(
    invoicesWithPaymentSplit.map((invoice) => [
      invoice.id,
      importedWellnessInvoiceLineItems(invoice),
    ]),
  );

  const visitIds = [
    ...new Set(
      invoicesWithPaymentSplit
        .map((invoice) => Number(invoice.visitId))
        .filter((id) => Number.isInteger(id) && id > 0),
    ),
  ];
  let hydrated = invoicesWithPaymentSplit;
  if (
    visitIds.length > 0 &&
    prisma.visit?.findMany &&
    prisma.serviceConsumption?.findMany
  ) {
    const [visits, consumptions] = await Promise.all([
      prisma.visit.findMany({
        where: { tenantId, id: { in: visitIds } },
        select: {
          id: true,
          serviceId: true,
          amountCharged: true,
          couponBreakdown: true,
          service: { select: { id: true, name: true, basePrice: true } },
        },
      }),
      prisma.serviceConsumption.findMany({
        where: { tenantId, visitId: { in: visitIds }, isActive: true },
        select: {
          id: true,
          visitId: true,
          productName: true,
          qty: true,
          unitCost: true,
          usageValue: true,
          salePrice: true,
          productId: true,
          drugId: true,
          unit: true,
          productCode: true,
          transactionType: true,
          sourceType: true,
          prescriptionId: true,
          prescriptionLine: true,
        },
        orderBy: { id: "asc" },
      }),
    ]);

    const visitById = new Map(visits.map((visit) => [visit.id, visit]));
    const consumptionsByVisitId = new Map();
    for (const row of consumptions) {
      const rows = consumptionsByVisitId.get(row.visitId) || [];
      rows.push(row);
      consumptionsByVisitId.set(row.visitId, rows);
    }

    hydrated = invoicesWithPaymentSplit.map((invoice) => {
      // Issued invoices are immutable accounting snapshots. Only legacy rows
      // without a stored lineItemsJson array are hydrated from clinical data.
      if (hasInvoiceLineItemSnapshot(invoice)) return invoice;
      const visit = visitById.get(invoice.visitId);
      if (!visit) return invoice;
      const rows = consumptionsByVisitId.get(visit.id) || [];
      const inventoryTotal = rows.reduce((sum, row) => {
        const qty = Number(row.qty) || 0;
        const value = Number(row.usageValue);
        return sum + (value > 0 ? value : qty * (Number(row.unitCost) || Number(row.salePrice) || 0));
      }, 0);
      const serviceAmount = resolveServiceAmount({
        visit,
        servicePrice: Number(visit.service?.basePrice) || 0,
        inventoryTotal,
        storedAmount: Number(visit.amountCharged) || Number(invoice.amount) || 0,
      });
      const lineItems = buildVisitInvoiceLineItems({
        visit,
        service: visit.service,
        consumptions: rows,
        serviceAmount,
      });
      const importedItems = importedItemsByInvoiceId.get(invoice.id) || [];
      const generatedTypes = new Set(lineItems.map((item) => String(item.type || "").toLowerCase()));
      lineItems.push(...importedItems.filter((item) => !generatedTypes.has(item.type)));
      return lineItems.length > 0
        ? { ...invoice, lineItemsJson: JSON.stringify(lineItems) }
        : invoice;
    });
  }

  // Imported package, membership, and gift-card rows may not have a visit or
  // inventory-consumption record. Still convert their saved source fields to
  // typed response line items so the invoice ledger can display them.
  hydrated = hydrated.map((invoice) => {
    if (hasInvoiceLineItemSnapshot(invoice)) return invoice;
    const importedItems = importedItemsByInvoiceId.get(invoice.id) || [];
    return importedItems.length > 0
      ? { ...invoice, lineItemsJson: JSON.stringify(importedItems) }
      : invoice;
  });

  if (!prisma.payment?.findMany) return hydrated;
  const invoiceIds = hydrated.map((invoice) => invoice.id).filter(Boolean);
  if (invoiceIds.length === 0) return hydrated;
  const payments = await prisma.payment.findMany({
    where: { tenantId, invoiceId: { in: invoiceIds } },
    orderBy: { createdAt: "desc" },
    select: {
      id: true,
      invoiceId: true,
      amount: true,
      currency: true,
      gateway: true,
      gatewayId: true,
      status: true,
      paidAt: true,
      createdAt: true,
      metadata: true,
    },
  });
  const paymentsByInvoiceId = new Map();
  const packageItemByInvoiceId = new Map();
  for (const payment of payments) {
    const rows = paymentsByInvoiceId.get(payment.invoiceId) || [];
    const metadata = parseInvoiceJson(payment.metadata, {}) || {};
    if (metadata.kind === "package_payment") {
      const amount = Number(payment.amount) || 0;
      packageItemByInvoiceId.set(payment.invoiceId, {
        type: "package",
        itemId: Number(metadata.packageId) || null,
        name: metadata.packageName || "Package",
        quantity: 1,
        unitPrice: amount,
        amount,
      });
    }
    const { metadata: _metadata, ...safePayment } = payment;
    rows.push({
      ...safePayment,
      paymentMode: wellnessPaymentModeFromPayment(payment),
    });
    paymentsByInvoiceId.set(payment.invoiceId, rows);
  }
  return hydrated.map((invoice) => {
    // Older package checkout invoices were created before their line item was
    // snapshotted. Reconstruct the display item from that invoice's own payment
    // metadata, without changing either persisted record or current catalogue.
    const packageItem = packageItemByInvoiceId.get(invoice.id);
    const invoiceWithItems = !hasInvoiceLineItemSnapshot(invoice) && packageItem
      ? { ...invoice, lineItemsJson: JSON.stringify([packageItem]) }
      : invoice;
    const paymentDetails = paymentsByInvoiceId.get(invoice.id) || [];
    const successfulPayments = paymentDetails.filter(
      (payment) => String(payment.status || "").toUpperCase() === "SUCCESS",
    );
    const amountByPaymentMode = new Map();
    for (const payment of successfulPayments) {
      const mode = String(payment.paymentMode || "").trim().toLowerCase();
      const amount = Number(payment.amount) || 0;
      if (!mode || amount <= 0) continue;
      amountByPaymentMode.set(mode, (amountByPaymentMode.get(mode) || 0) + amount);
    }
    const paymentBreakdown = [...amountByPaymentMode].map(([mode, amount]) => ({
      mode,
      amount: Math.round((amount + Number.EPSILON) * 100) / 100,
    }));
    return {
      ...invoiceWithItems,
      paymentDetails,
      ...(paymentBreakdown.length > 0 ? { paymentBreakdown } : {}),
      paymentMode: paymentBreakdown.length > 1
        ? "combined"
        : paymentBreakdown[0]?.mode || invoice.paymentMode || null,
    };
  });
}

async function hydrateGenericPlotInvoiceRows(invoices, tenantId, { detailed = false } = {}) {
  if (!Array.isArray(invoices) || invoices.length === 0) return invoices;
  if (
    !prisma.plotInvoiceItem?.findMany ||
    !prisma.plotSite?.findMany ||
    !prisma.plotBooking?.findMany
  ) {
    return invoices;
  }

  try {
    const invoiceIds = invoices.map((invoice) => invoice.id).filter(Boolean);
    if (invoiceIds.length === 0) return invoices;

  const items = await prisma.plotInvoiceItem.findMany({
    where: {
      tenantId,
      invoiceId: { in: invoiceIds },
      itemType: "PLOT",
    },
    select: {
      invoiceId: true,
      plotBookingId: true,
      itemId: true,
      description: true,
      quantity: true,
      unitPrice: true,
      amount: true,
    },
  });
  if (items.length === 0) return invoices;

  const plotIds = [...new Set(
    items
      .map((item) => Number(item.itemId))
      .filter((id) => Number.isInteger(id) && id > 0),
  )];
  const bookingIds = [...new Set(
    items
      .map((item) => Number(item.plotBookingId))
      .filter((id) => Number.isInteger(id) && id > 0),
  )];
  const [plots, bookings] = await Promise.all([
    plotIds.length
      ? prisma.plotSite.findMany({
          where: { tenantId, id: { in: plotIds } },
          select: {
            id: true,
            name: true,
            plotNumber: true,
            block: true,
            referenceCode: true,
            address: true,
            area: true,
            areaUnit: true,
            price: true,
            pickupLocation: { select: { name: true } },
          },
        })
      : [],
    bookingIds.length
      ? prisma.plotBooking.findMany({
          where: { tenantId, id: { in: bookingIds } },
          select: {
            id: true,
            bookingNumber: true,
            plotSiteId: true,
            totalAmount: true,
            amountPaid: true,
            balance: true,
            paymentStatus: true,
            reservedAt: true,
            createdAt: true,
          },
        })
      : [],
  ]);
  const plotById = new Map(plots.map((plot) => [plot.id, plot]));
  const bookingById = new Map(bookings.map((booking) => [booking.id, booking]));
  const itemByInvoiceId = new Map(items.map((item) => [item.invoiceId, item]));

    return invoices.map((invoice) => {
    const item = itemByInvoiceId.get(invoice.id);
    if (!item) return invoice;
    const booking = bookingById.get(item.plotBookingId);
    const plot = plotById.get(Number(item.itemId) || booking?.plotSiteId);
    const basePlotDetails = {
      plotId: plot?.id || item.itemId || booking?.plotSiteId || null,
      plotNumber: plot?.plotNumber || null,
      siteName: plot?.name || null,
      block: plot?.block || null,
      referenceCode: plot?.referenceCode || null,
      bookingId: booking?.id || item.plotBookingId || null,
      bookingNumber: booking?.bookingNumber || null,
      description: item.description || null,
    };
    return {
      ...invoice,
      plotDetails: detailed ? {
        ...basePlotDetails,
        productName: plot?.name || null,
        name: plot?.name || null,
        propertyAddress: plot?.address || null,
        address: plot?.address || null,
        size: plot?.area || null,
        unit: plot?.areaUnit || null,
        quantity: Number(item.quantity || 1),
        unitPrice: Number(item.unitPrice || plot?.price || invoice.amount || 0),
        totalPrice: Number(booking?.totalAmount || invoice.amount || item.amount || 0),
        siteName: plot?.pickupLocation?.name || plot?.referenceCode || plot?.block || null,
        projectName: plot?.pickupLocation?.name || null,
        purchaseDate: booking?.reservedAt || booking?.createdAt || invoice.issuedDate || null,
      } : basePlotDetails,
    };
    });
  } catch (error) {
    // Plot invoicing is an optional Generic CRM extension. Older local/demo
    // databases may not have its tables yet; standard invoices must still
    // load without the optional plot enrichment.
    if (/plotinvoiceitem|plotsite|plotbooking|does not exist|unknown table/i.test(String(error?.message || error))) {
      return invoices;
    }
    throw error;
  }
}

// A wellness visit stores the final amount charged separately from the active
// service catalogue. When an invoice is created from that visit, preserve the
// itemized catalogue rows while reconciling the service row to the persisted
// final bill. This keeps invoice/payment totals consistent without changing
// catalogue prices or historical visit data.
function applyVisitFinalBillToLineItems(lineItems, visit) {
  if (
    visit?.amountCharged == null ||
    visit.amountCharged === "" ||
    !Array.isArray(lineItems)
  ) {
    return lineItems;
  }
  const targetTotal = Number(visit?.amountCharged);
  if (!Number.isFinite(targetTotal) || targetTotal < 0) return null;

  const serviceId = Number(visit?.serviceId);
  const serviceIndex = lineItems.findIndex(
    (item) => item.type === "service" && Number(item.itemId) === serviceId,
  );
  if (serviceIndex < 0) return null;

  const otherItemsCents = lineItems.reduce(
    (total, item, index) =>
      index === serviceIndex ? total : total + Math.round(item.amount * 100),
    0,
  );
  const serviceItem = lineItems[serviceIndex];
  const quantity = Number(serviceItem.quantity) || 1;
  const serviceTotalCents = Math.round(targetTotal * 100) - otherItemsCents;
  if (serviceTotalCents < 0) return null;

  const unitPrice =
    Math.round(((serviceTotalCents / 100) / quantity + Number.EPSILON) * 100) /
    100;
  const reconciledAmountCents = Math.round(quantity * unitPrice * 100);
  // Both quantity and unit price are persisted at fixed precision. Some totals
  // (for example 100.00 / quantity 3) cannot be represented without a one-cent
  // drift. Reject those combinations instead of silently changing the final
  // bill recorded on the visit.
  if (reconciledAmountCents !== serviceTotalCents) return null;

  return lineItems.map((item, index) => {
    if (index !== serviceIndex) return item;
    return {
      ...item,
      unitPrice,
      amount: reconciledAmountCents / 100,
    };
  });
}
// ────────────────────────────────────────────────────────────────
// Shared helpers for the two CA / Tally export endpoints below.
// ────────────────────────────────────────────────────────────────

// Default to the current Indian financial year (Apr 1 → Mar 31). Used
// when the caller doesn't pass ?from / ?to. CA exports are FY-shaped by
// convention; this default matches what an accountant would intuitively
// request mid-year.
function currentFinancialYearRange() {
  const now = new Date();
  const y = now.getFullYear();
  // FY starts in April. Before April → previous calendar year.
  const startYear = now.getMonth() < 3 ? y - 1 : y;
  const from = new Date(startYear, 3, 1, 0, 0, 0, 0);
  const to = new Date(startYear + 1, 2, 31, 23, 59, 59, 999);
  return { from, to };
}

function parseDateRange(query) {
  const { from: defFrom, to: defTo } = currentFinancialYearRange();
  const from = query && query.from ? new Date(query.from) : defFrom;
  const to = query && query.to ? new Date(query.to) : defTo;
  if (!Number.isFinite(from.getTime()) || !Number.isFinite(to.getTime())) {
    return null;
  }
  // If caller passed a date-only "YYYY-MM-DD" for `to`, push to end-of-day
  // so the inclusive range matches user expectation.
  if (query && query.to && /^\d{4}-\d{2}-\d{2}$/.test(String(query.to))) {
    to.setHours(23, 59, 59, 999);
  }
  return { from, to };
}

// Quick ASCII slug for filename use. Avoids smuggling unicode / spaces /
// path separators into the Content-Disposition value where a browser may
// refuse to save the file.
function fileSlug(s) {
  return (
    String(s || "tenant")
      .toLowerCase()
      .replace(/[^a-z0-9-]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 48) || "tenant"
  );
}

// Derive seller-state from tenant.country + locale. The schema doesn't
// store a per-tenant state explicitly today (Tenant.country is the only
// geo column), so for non-IN tenants we leave it empty (CA / Tally
// export is India-shaped; non-IN tenants will see all sales fall to
// the default-intrastate branch which is fine — they don't use GST).
function sellerStateFromTenant(tenant) {
  if (!tenant) return "";
  // If a future migration adds tenant.state, prefer that. For now use
  // locale as a soft hint (en-IN-* → "IN") but leave the actual state
  // empty — accountants typically import per-state separately anyway.
  return "";
}

// Map a Prisma Invoice row (with `contact` included) into the shape both
// helpers consume. GST is NOT stored on the Invoice today — `amount` is
// the gross figure. The exporter treats the full amount as subtotal +
// zero GST so the helper still emits a valid voucher; an accountant can
// post-process in Tally / Excel to break out GST manually until per-line
// GST columns ship. This keeps the export honest (no fabricated tax
// figures) while still unlocking the W5 exit gate today.
function mapInvoiceToExportShape(inv) {
  const total = Number(inv.amount) || 0;
  return {
    id: inv.id,
    invoiceNumber: inv.invoiceNum || `INV-${inv.id}`,
    issueDate: inv.issuedDate,
    contactName: inv.contact ? inv.contact.name || "Unknown" : "Unknown",
    billingAddress: "", // schema has no billing-address column today
    billingState: "", // ditto for state
    buyerState: "", // helper defaults to sellerState (intrastate)
    subtotal: total,
    cgstAmount: 0,
    sgstAmount: 0,
    igstAmount: 0,
    totalAmount: total,
    status: inv.status || "UNPAID",
    subBrand: inv.contact ? inv.contact.subBrand || "" : "",
    notes: inv.legalEntityCode || "",
  };
}

// Build a human-friendly payment description for quote-advance payments.
function buildQuoteAdvanceDescription(quote, paidMajor, total) {
  const cur = quote.currency || "INR";
  const pct = total > 0 ? Math.round((paidMajor / total) * 100) : 0;
  const isFull = paidMajor >= total;
  if (isFull) return `Quote #${quote.id} — final payment received`;
  return `Quote #${quote.id} — ${pct}% advance payment`;
}

// Build the Prisma where clause shared by both export endpoints.
async function buildInvoiceWhere(req, range) {
  const where = {
    tenantId: req.user.tenantId,
    issuedDate: { gte: range.from, lte: range.to },
  };
  if (req.query.legalEntity) {
    where.legalEntityCode = String(req.query.legalEntity).slice(0, 64);
  }
  // subBrand lives on Contact, not Invoice. Use a relational filter so the
  // exporter scopes correctly when a travel tenant wants per-sub-brand
  // exports (e.g. ?subBrand=travelstall).
  if (req.query.subBrand) {
    where.contact = { subBrand: String(req.query.subBrand).slice(0, 32) };
  }
  return where;
}

// ────────────────────────────────────────────────────────────────
// GET /api/billing/export/tally.xml
//
// PRD §4.4 — TallyPrime / Tally.ERP 9 importable envelope. ADMIN or
// MANAGER only (financial data — USER role excluded). Placed BEFORE the
// `/:id` route below so the static path doesn't get parseInt'd.
// ────────────────────────────────────────────────────────────────
router.get(
  "/export/tally.xml",
  verifyToken,
  invoiceExportGate,
  async (req, res) => {
    try {
      const range = parseDateRange(req.query);
      if (!range) {
        return res
          .status(400)
          .json({ error: "invalid from/to date", code: "INVALID_DATE_RANGE" });
      }

      const tenant = await prisma.tenant.findUnique({
        where: { id: req.user.tenantId },
        select: { name: true, slug: true, country: true, locale: true },
      });
      if (!tenant) {
        return res.status(404).json({ error: "Tenant not found" });
      }

      const where = await buildInvoiceWhere(req, range);
      const invoices = await prisma.invoice.findMany({
        where,
        include: {
          contact: { select: { name: true, email: true, subBrand: true } },
        },
        orderBy: { issuedDate: "asc" },
      });

      const xml = buildTallyXml({
        companyName: tenant.name,
        sellerState: sellerStateFromTenant(tenant),
        invoices: invoices.map(mapInvoiceToExportShape),
      });

      const fromIso = range.from.toISOString().slice(0, 10);
      const toIso = range.to.toISOString().slice(0, 10);
      const filename = `tally-export-${fileSlug(tenant.slug)}-${fromIso}-${toIso}.xml`;
      res.setHeader("Content-Type", "application/xml; charset=utf-8");
      res.setHeader(
        "Content-Disposition",
        `attachment; filename="${filename}"`,
      );
      res.status(200).send(xml);
    } catch (err) {
      console.error("[billing/export/tally.xml]", err);
      res.status(500).json({ error: "Failed to generate Tally XML export" });
    }
  },
);

// ────────────────────────────────────────────────────────────────
// GET /api/billing/export/ca-summary.csv
//
// PRD §4.4 — accountant-friendly tabular summary (one row per invoice,
// GST broken out). ADMIN or MANAGER only.
// ────────────────────────────────────────────────────────────────
router.get(
  "/export/ca-summary.csv",
  verifyToken,
  invoiceExportGate,
  async (req, res) => {
    try {
      const range = parseDateRange(req.query);
      if (!range) {
        return res
          .status(400)
          .json({ error: "invalid from/to date", code: "INVALID_DATE_RANGE" });
      }

      const tenant = await prisma.tenant.findUnique({
        where: { id: req.user.tenantId },
        select: { name: true, slug: true },
      });
      if (!tenant) {
        return res.status(404).json({ error: "Tenant not found" });
      }

      const where = await buildInvoiceWhere(req, range);
      const invoices = await prisma.invoice.findMany({
        where,
        include: { contact: { select: { name: true, subBrand: true } } },
        orderBy: { issuedDate: "asc" },
      });

      const csv = buildCaCsv(invoices.map(mapInvoiceToExportShape));

      const fromIso = range.from.toISOString().slice(0, 10);
      const toIso = range.to.toISOString().slice(0, 10);
      const filename = `ca-summary-${fileSlug(tenant.slug)}-${fromIso}-${toIso}.csv`;
      res.setHeader("Content-Type", "text/csv; charset=utf-8");
      res.setHeader(
        "Content-Disposition",
        `attachment; filename="${filename}"`,
      );
      res.status(200).send(csv);
    } catch (err) {
      console.error("[billing/export/ca-summary.csv]", err);
      res.status(500).json({ error: "Failed to generate CA summary CSV" });
    }
  },
);

// Fetch all ledgers for current tenant
// GET /api/billing?fields=summary
// ────────────────────────────────────────────────────────────────
// Invoice-ledger date filtering (?from / ?to / ?dateField)
//
// The ledger renders both an ISSUED and a DUE DATE column, so a date filter
// that could only reach one of them would be half a feature: "invoices raised
// in March" and "invoices falling due in March" are different questions and
// finance asks both. `dateField` picks the column; `from`/`to` bound it.
//
// Filtering happens in SQL, not in the browser. The ledger is unbounded (the
// demo tenant is already at 979 invoices) and the page previously pulled the
// whole table down and filtered status client-side — doing the same for dates
// would keep growing the payload as tenants age.
// ────────────────────────────────────────────────────────────────

// Whitelist, not a passthrough. `dateField` is used as a Prisma `where` KEY,
// so accepting an arbitrary string would let any caller filter (and, via
// error messages, probe) columns the ledger never meant to expose.
const INVOICE_DATE_FIELDS = new Set(["issuedDate", "dueDate", "paidAt"]);

const DATE_ONLY_RE = /^\d{4}-\d{2}-\d{2}$/;

function invoiceCalendarDay(raw, parsed) {
  const value = typeof raw === "string" ? raw.trim() : "";
  const datePrefix = value.match(/^(\d{4}-\d{2}-\d{2})(?:$|T)/);
  return datePrefix ? datePrefix[1] : parsed.toISOString().slice(0, 10);
}

/**
 * Parse one end of the range.
 *
 * A bare `YYYY-MM-DD` is read in the SERVER's local timezone, not UTC.
 * `new Date("2026-08-28")` is UTC midnight, which in IST is 05:30 on the 28th —
 * so a naive `lte` would silently drop the morning's invoices. Date-only upper
 * bounds therefore roll forward to the next local midnight and pair with `lt`,
 * which makes `to=2026-08-28` cover the whole of the 28th as a user expects.
 *
 * A full ISO timestamp is honoured exactly as given (inclusive `lte`), so a
 * caller that wants precision keeps it.
 *
 * @returns {{date: Date, exclusive: boolean}|null} null when unparseable.
 */
function parseLedgerDateBound(raw, { endOfDay = false } = {}) {
  const value = String(raw ?? "").trim();
  if (!value) return null;

  if (DATE_ONLY_RE.test(value)) {
    const [year, month, day] = value.split("-").map(Number);
    // Validate the calendar date BEFORE applying the end-of-day offset.
    // Doing it after cannot distinguish a legitimate roll into the next month
    // (2026-08-31 + 1 day) from a bogus input the constructor silently
    // repaired (2026-02-31 → 2026-03-03), so 31 February would be accepted as
    // a March range the caller never asked for.
    const base = new Date(year, month - 1, day);
    if (
      Number.isNaN(base.getTime()) ||
      base.getFullYear() !== year ||
      base.getMonth() !== month - 1 ||
      base.getDate() !== day
    ) {
      return null;
    }
    if (endOfDay) base.setDate(base.getDate() + 1);
    return { date: base, exclusive: endOfDay };
  }

  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  return { date, exclusive: false };
}

/**
 * Build the Prisma `where` fragment for ?from/?to/?dateField.
 * @returns {{ok: true, where: object}|{ok: false, error: string, code: string}}
 */
function buildLedgerDateWhere(query) {
  const { from, to } = query;
  const rawField = query.dateField ? String(query.dateField) : "issuedDate";

  if (!INVOICE_DATE_FIELDS.has(rawField)) {
    return {
      ok: false,
      error: `dateField must be one of: ${[...INVOICE_DATE_FIELDS].join(", ")}`,
      code: "INVALID_DATE_FIELD",
    };
  }
  if (!from && !to) return { ok: true, where: {} };

  const range = {};
  if (from) {
    const parsed = parseLedgerDateBound(from);
    if (!parsed) {
      return {
        ok: false,
        error: "from must be a valid date (YYYY-MM-DD or ISO)",
        code: "INVALID_DATE_RANGE",
      };
    }
    range.gte = parsed.date;
  }
  if (to) {
    const parsed = parseLedgerDateBound(to, { endOfDay: true });
    if (!parsed) {
      return {
        ok: false,
        error: "to must be a valid date (YYYY-MM-DD or ISO)",
        code: "INVALID_DATE_RANGE",
      };
    }
    range[parsed.exclusive ? "lt" : "lte"] = parsed.date;
  }

  // An inverted range returns zero rows, which reads as "no invoices" rather
  // than "you typed the dates backwards". Say so instead.
  const upper = range.lt ?? range.lte;
  if (range.gte && upper && range.gte > upper) {
    return {
      ok: false,
      error: "from must be on or before to",
      code: "INVALID_DATE_RANGE",
    };
  }

  // paidAt is nullable — an unpaid invoice has no paid date and must not
  // surface in a paid-date-bounded query. Prisma excludes NULLs from
  // gte/lt comparisons already; this is belt-and-braces for readability.
  return { ok: true, where: { [rawField]: range } };
}

router.get("/", verifyToken, async (req, res) => {
  try {
    // #920 slice 31: ?fields=summary slim-shape opt-in. Mirrors slices 1-30.
    // The default list handler eager-loads `contact: true` + `deal: true` —
    // two heavy joins that the Invoices/Payments/Billing pages don't need
    // when rendering ledger chrome (status chip, invoice number, amount,
    // due date). When the caller passes ?fields=summary we drop both joins
    // + tenantId and timestamp fields + the recurrence metadata
    // (isRecurring, recurFrequency, nextRecurDate, parentInvoiceId, paidAt,
    // legalEntityCode, visitId), returning only the columns needed for the
    // ledger row + status filter. Opt-in additive — existing callers (no
    // ?fields, or any non-exact value) get the full nested row shape
    // unchanged. fieldFilter still runs on the slim-shape result so
    // FieldPermissions UI rules continue to strip restricted columns.
    const isSummary = req.query.fields === "summary";
    const findManyArgs = {
      where: { tenantId: req.user.tenantId },
      // Wellness users work from the latest-issued invoice first. Keep the
      // existing status/due-date ordering for Generic and Travel CRM.
      orderBy: isWellnessRequest(req)
        ? [{ issuedDate: "desc" }, { id: "desc" }]
        : [{ status: "desc" }, { dueDate: "asc" }],
    };
    // Travel vertical — optional ?subBrand= filter for the per-brand ledger.
    // Matches invoices explicitly tagged with the brand OR (back-compat with
    // pre-subBrand rows) untagged invoices whose CONTACT is that brand. Other
    // verticals never pass ?subBrand, so this is a no-op for them.
    const sb =
      isTravelRequest(req) && req.query.subBrand
        ? String(req.query.subBrand).slice(0, 32)
        : null;
    if (sb) {
      findManyArgs.where.OR = [
        { subBrand: sb },
        { subBrand: null, contact: { is: { subBrand: sb } } },
      ];
    }
    // Date-range filter. Sits alongside the subBrand OR as a sibling AND
    // condition, so the two compose rather than one clobbering the other.
    const dateWhere = buildLedgerDateWhere(req.query);
    if (!dateWhere.ok) {
      return res
        .status(400)
        .json({ error: dateWhere.error, code: dateWhere.code });
    }
    Object.assign(findManyArgs.where, dateWhere.where);
    if (isSummary) {
      findManyArgs.select = {
        id: true,
        invoiceNum: true,
        amount: true,
        currency: true,
        status: true,
        dueDate: true,
        issuedDate: true,
        contactId: true,
        dealId: true,
      };
    } else {
      findManyArgs.include = { contact: true, deal: true };
    }
    let invoices;
    try {
      invoices = await prisma.invoice.findMany(findManyArgs);
    } catch (e) {
      // Graceful degrade: if the Invoice.subBrand column hasn't been migrated
      // yet (`npx prisma db push` pending), the OR clause referencing it throws.
      // Fall back to filtering by the CONTACT's subBrand (a column that already
      // exists) so the ledger + brand filter keep working; invoice-level tagging
      // lights up once the migration runs. Any other error rethrows to the 500.
      if (sb && /subBrand/i.test(String(e && e.message))) {
        delete findManyArgs.where.OR;
        findManyArgs.where.contact = { is: { subBrand: sb } };
        invoices = await prisma.invoice.findMany(findManyArgs);
      } else {
        throw e;
      }
    }
    if (isWellnessRequest(req) && !isSummary) {
      invoices = await hydrateWellnessInvoiceRows(invoices, req.user.tenantId);
    }
    if (isGenericRequest(req) && !isSummary) {
      invoices = await hydrateGenericPlotInvoiceRows(invoices, req.user.tenantId);
    }
    if (!isSummary && invoices.length > 0) {
      const payments = (await prisma.payment.findMany({
        where: {
          tenantId: req.user.tenantId,
          invoiceId: { in: invoices.map((invoice) => invoice.id) },
          status: "SUCCESS",
        },
        select: { invoiceId: true, amount: true, currency: true },
      })) || [];
      const receivedByInvoice = new Map();
      for (const payment of payments) {
        const byCurrency = receivedByInvoice.get(payment.invoiceId) || new Map();
        const currency = payment.currency || "USD";
        byCurrency.set(currency, (byCurrency.get(currency) || 0) + Number(payment.amount || 0));
        receivedByInvoice.set(payment.invoiceId, byCurrency);
      }
      invoices = invoices.map((invoice) => ({
        ...invoice,
        receivedPayments: [...(receivedByInvoice.get(invoice.id) || new Map())]
          .map(([currency, amount]) => ({ currency, amount })),
      }));
    }
    // #577: strip read-restricted fields per the caller's role.
    const filtered = await filterReadFields(
      invoices,
      req.user.role,
      "Invoice",
      req.user.tenantId,
    );
    res.json(stripTravelFieldsForNonTravel(filtered, req));
  } catch (_err) {
    res.status(500).json({ error: "Failed to locate invoice ledger" });
  }
});

// ────────────────────────────────────────────────────────────────
// GET /api/billing/stats
//
// Wellness/CRM billing polish — first /stats aggregate for the Invoice
// CRUD route. Read-only tenant-wide KPI surface backing the owner
// dashboard's billing tile. Mirrors travel_suppliers.js /stats posture —
// anodyne aggregate, NO audit row written.
//
// Auth follows the GET / list handler above: verifyToken only (USERs
// can read aggregate totals; per-row PHI / restricted columns are
// stripped from list/detail endpoints via fieldFilter, but counts +
// sums of `amount` are not PHI). ADMIN-readable in practice — UI tile
// is gated on the frontend.
//
// Schema notes — actual Invoice columns: amount (Float), status
// (default UNPAID; live values UNPAID/PAID/OVERDUE/VOIDED/REFUNDED/
// CREDIT_NOTE from the surrounding handlers above), dueDate, issuedDate.
// No separate amountPaid column — paid-ness is tracked via status flip.
// totalPaid = sum(amount where status=PAID); totalIssued = sum(amount
// for rows that represent real receivables, excluding VOIDED +
// CREDIT_NOTE which would corrupt the figure with negative amounts).
//
// Query params:
//   ?from / ?to — optional ISO date bounds on issuedDate. Invalid → 400
//                 INVALID_DATE. Both optional and independent.
//
// Response envelope:
//   { total, byStatus, totalIssued, totalPaid, totalOutstanding,
//     overdueCount, lastInvoiceAt }
// ────────────────────────────────────────────────────────────────
router.get("/stats", verifyToken, async (req, res) => {
  try {
    // Validate optional date bounds. Independent validation so a bad
    // ?from doesn't get masked by a missing ?to and vice-versa.
    const issuedDateClause = {};
    if (req.query.from !== undefined) {
      const fromDate = new Date(req.query.from);
      if (Number.isNaN(fromDate.getTime())) {
        return res
          .status(400)
          .json({ error: "invalid from date", code: "INVALID_DATE" });
      }
      issuedDateClause.gte = fromDate;
    }
    if (req.query.to !== undefined) {
      const toDate = new Date(req.query.to);
      if (Number.isNaN(toDate.getTime())) {
        return res
          .status(400)
          .json({ error: "invalid to date", code: "INVALID_DATE" });
      }
      issuedDateClause.lte = toDate;
    }

    const where = { tenantId: req.user.tenantId };
    if (Object.keys(issuedDateClause).length > 0) {
      where.issuedDate = issuedDateClause;
    }

    // Pull just the columns we need to aggregate. Avoids dragging the
    // full row (including contact/deal joins) into memory just to sum.
    const rows = await prisma.invoice.findMany({
      where,
      select: { status: true, amount: true, dueDate: true, issuedDate: true },
    });

    const total = rows.length;
    const byStatus = {};
    let issuedSum = 0;
    let paidSum = 0;
    let overdueCount = 0;
    let lastIssuedDate = null;
    const now = new Date();
    // Statuses that exit the "issued, awaiting payment" funnel — exclude
    // their amounts from totalIssued. VOIDED + CREDIT_NOTE in particular
    // carry negative amounts (credit-note) or write-offs (void).
    const EXCLUDE_FROM_ISSUED = new Set(["VOIDED", "CREDIT_NOTE"]);
    const NOT_OVERDUE_STATUSES = new Set([
      "PAID",
      "VOIDED",
      "REFUNDED",
      "CREDIT_NOTE",
    ]);

    for (const r of rows) {
      const status = r.status || "UNPAID";
      byStatus[status] = (byStatus[status] || 0) + 1;
      const amt = Number(r.amount) || 0;
      if (!EXCLUDE_FROM_ISSUED.has(status)) {
        issuedSum += amt;
      }
      if (status === "PAID") {
        paidSum += amt;
      }
      if (
        r.dueDate &&
        new Date(r.dueDate) < now &&
        !NOT_OVERDUE_STATUSES.has(status)
      ) {
        overdueCount += 1;
      }
      if (
        r.issuedDate &&
        (lastIssuedDate === null || new Date(r.issuedDate) > lastIssuedDate)
      ) {
        lastIssuedDate = new Date(r.issuedDate);
      }
    }

    // Half-up 2dp rounding helper. EPSILON tweak collapses JS float noise
    // (0.1+0.2 type artefacts) so 100.555 rounds to 100.56 not 100.55.
    const round2 = (n) => Math.round((n + Number.EPSILON) * 100) / 100;
    const totalIssued = round2(issuedSum);
    const totalPaid = round2(paidSum);
    // Clamp negative outstanding (over-payment / credit-note artefacts) to 0.
    const totalOutstanding = round2(Math.max(0, totalIssued - totalPaid));

    res.json({
      total,
      byStatus,
      totalIssued,
      totalPaid,
      totalOutstanding,
      overdueCount,
      lastInvoiceAt: lastIssuedDate ? lastIssuedDate.toISOString() : null,
    });
  } catch (err) {
    console.error("[billing/stats]", err);
    res.status(500).json({ error: "Failed to compute billing stats" });
  }
});

// #196: deep-link / portal / SMS-link load — fetch a single invoice by id.
router.get("/:id", verifyToken, async (req, res) => {
  try {
    // #196: validate the path param before letting it reach Prisma —
    // parseInt("foo") returns NaN and findFirst({where:{id:NaN}}) throws,
    // which the catch translated to a generic 500 (caught by the new
    // billing-api spec). Match the pattern already in PATCH /:id and
    // /mark-paid for consistency.
    const id = parseInt(req.params.id);
    if (!Number.isFinite(id) || id <= 0) {
      return res
        .status(400)
        .json({ error: "invalid invoice id", code: "INVALID_ID" });
    }
    let invoice = await prisma.invoice.findFirst({
      where: { id, tenantId: req.user.tenantId },
      include: { contact: true, deal: true },
    });
    if (!invoice) return res.status(404).json({ error: "Invoice not found" });
    if (isWellnessRequest(req)) {
      [invoice] = await hydrateWellnessInvoiceRows(
        [invoice],
        req.user.tenantId,
      );
    }
    // #577: strip read-restricted fields per the caller's role.
    const filtered = await filterReadFields(
      invoice,
      req.user.role,
      "Invoice",
      req.user.tenantId,
    );
    res.json(stripTravelFieldsForNonTravel(filtered, req));
  } catch (_err) {
    res.status(500).json({ error: "Failed to fetch invoice" });
  }
});

// Draft new Invoice
router.post(
  "/",
  verifyToken,
  requirePermission("invoices", "write"),
  async (req, res) => {
    try {
      // #577: strip write-restricted fields BEFORE the field-level validation
      // below so a denied field can't slip through into the create payload.
      req.body = await filterWriteFields(
        req.body,
        req.user.role,
        "Invoice",
        req.user.tenantId,
      );
      const {
        amount,
        issuedDate: rawIssuedDate,
        dueDate,
        contactId,
        dealId,
        visitId: rawVisitId,
      } = req.body;
      const wellness = isWellnessRequest(req);
      let wellnessTaxPercent = 0;
      if (wellness && req.body.taxPercent != null && String(req.body.taxPercent).trim() !== "") {
        wellnessTaxPercent = Number(req.body.taxPercent);
        if (
          !Number.isFinite(wellnessTaxPercent) ||
          wellnessTaxPercent < 0 ||
          wellnessTaxPercent > 100 ||
          Math.abs(wellnessTaxPercent - Math.round(wellnessTaxPercent * 100) / 100) > 1e-9
        ) {
          return res.status(400).json({
            error: "taxPercent must be between 0 and 100, with at most 2 decimal places",
            code: "INVALID_TAX_PERCENT",
          });
        }
      }
      let resolvedInvoiceAmount = null;
      // #158 #177: validate amount > 0 and within sane cap. The due date must
      // be on or after the chosen issue date; both dates may be historical.
      // Wellness amount is derived from its validated product/service rows
      // below, so callers do not need to duplicate that total in the payload.
      const amt = Number(amount);
      if (!wellness && (!Number.isFinite(amt) || amt <= 0)) {
        return res.status(400).json({
          error: "amount must be greater than 0",
          code: "INVALID_AMOUNT",
        });
      }
      if (!wellness && amt > 1e10) {
        return res.status(400).json({
          error: "amount exceeds maximum allowed",
          code: "AMOUNT_TOO_HIGH",
        });
      }
      // #198: reject sub-paise precision. The smallest currency unit is 0.01 —
      // anything finer drifts under aggregation and breaks GST filings. The
      // 1e-9 epsilon swallows JS float noise (0.1+0.2 type artefacts) while
      // still catching genuine 6-decimal inputs like 123.456789.
      if (!wellness && Math.abs(amt - Math.round(amt * 100) / 100) > 1e-9) {
        return res.status(400).json({
          error: "amount must have at most 2 decimal places",
          code: "INVALID_AMOUNT_PRECISION",
        });
      }
      const issued = rawIssuedDate ? new Date(rawIssuedDate) : new Date();
      if (Number.isNaN(issued.getTime())) {
        return res.status(400).json({
          error: "issuedDate must be a valid date",
          code: "INVALID_ISSUED_DATE",
        });
      }
      const due = dueDate ? new Date(dueDate) : null;
      if (!due || Number.isNaN(due.getTime())) {
        return res.status(400).json({
          error: "dueDate is required and must be a valid date",
          code: "INVALID_DUE_DATE",
        });
      }
      if (invoiceCalendarDay(dueDate, due) < invoiceCalendarDay(rawIssuedDate, issued)) {
        const hasExplicitIssueDate = Boolean(rawIssuedDate);
        return res.status(400).json({
          error: hasExplicitIssueDate
            ? "dueDate cannot be before issuedDate"
            : "dueDate cannot be in the past",
          code: hasExplicitIssueDate
            ? "DUE_DATE_BEFORE_ISSUE_DATE"
            : "DUE_DATE_IN_PAST",
        });
      }
      let resolvedContactId = contactId ? parseInt(contactId, 10) : null;
      let wellnessData = {};
      let wellnessPaymentAllocations = [];
      let wellnessCouponIds = [];
      let hasWellnessPaymentAllocations = false;
      let wellnessPaymentTotal = 0;

      if (wellness) {
        // A wellness invoice's contact is derived from the selected patient;
        // never accept a hidden/body-supplied contact id as a cross-tenant
        // shortcut when the patient has no linked CRM contact yet.
        resolvedContactId = null;
        const patientId = parseInt(req.body.patientId, 10);
        if (!Number.isInteger(patientId) || patientId <= 0) {
          return res.status(400).json({
            error: "patientId is required for wellness invoices",
            code: "PATIENT_REQUIRED",
          });
        }

        const patient = await prisma.patient.findFirst({
          where: {
            id: patientId,
            tenantId: req.user.tenantId,
            deletedAt: null,
          },
          select: {
            id: true,
            name: true,
            email: true,
            phone: true,
            gst: true,
            contactId: true,
          },
        });
        if (!patient) {
          return res.status(400).json({
            error: "Selected patient was not found in this clinic",
            code: "PATIENT_NOT_FOUND",
          });
        }

        // A visit is optional for manually composed invoices, but when one is
        // supplied it must belong to the selected patient and this tenant.
        // The browser keeps this id hidden; this server-side check prevents a
        // visit from another patient or clinic being attached accidentally.
        const hasVisitId =
          rawVisitId !== undefined && rawVisitId !== null && rawVisitId !== "";
        const visitId = hasVisitId ? parseInt(rawVisitId, 10) : null;
        if (hasVisitId && (!Number.isInteger(visitId) || visitId <= 0)) {
          return res.status(400).json({
            error: "visitId must be a valid visit",
            code: "INVALID_VISIT",
          });
        }
        let selectedVisit = null;
        if (visitId) {
          selectedVisit = await prisma.visit.findFirst({
            where: {
              id: visitId,
              patientId,
              tenantId: req.user.tenantId,
            },
            select: { id: true, serviceId: true, amountCharged: true },
          });
          if (!selectedVisit) {
            return res.status(400).json({
              error: "Selected visit was not found for this patient",
              code: "VISIT_NOT_FOUND",
            });
          }
        }

        // Patient.contactId is nullable in the wellness model. Reuse a linked
        // Contact when present; otherwise create the missing CRM contact from
        // the invoice snapshot so the existing Invoice.contactId FK remains
        // intact without forcing clinics to repair old patient records first.
        if (patient.contactId) {
          const linkedContact = await prisma.contact.findFirst({
            where: {
              id: patient.contactId,
              tenantId: req.user.tenantId,
            },
            select: { id: true },
          });
          if (linkedContact) resolvedContactId = linkedContact.id;
        }

        const customerName = optionalInvoiceText(
          req.body.customerName || patient.name,
          191,
        );
        if (!customerName) {
          return res.status(400).json({
            error: "customerName is required",
            code: "CUSTOMER_NAME_REQUIRED",
          });
        }
        const customerEmail = optionalInvoiceText(
          req.body.customerEmail || patient.email,
          191,
        );
        if (
          customerEmail &&
          !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(customerEmail)
        ) {
          return res.status(400).json({
            error: "customerEmail must be a valid email address",
            code: "INVALID_CUSTOMER_EMAIL",
          });
        }
        const customerPhone = optionalInvoiceText(
          req.body.customerPhone || patient.phone,
          64,
        );
        const gstinRaw = optionalInvoiceText(req.body.gstin || patient.gst, 15);
        const gstin = gstinRaw ? gstinRaw.toUpperCase() : null;
        if (gstin && !WELLNESS_GSTIN_RE.test(gstin)) {
          return res.status(400).json({
            error: "gstin must be a valid 15-character GSTIN",
            code: "INVALID_GSTIN",
          });
        }
        hasWellnessPaymentAllocations = Object.prototype.hasOwnProperty.call(
          req.body,
          "paymentAllocations",
        );
        let paymentMode;
        if (hasWellnessPaymentAllocations) {
          const requestedPayments = req.body.paymentAllocations;
          if (
            !Array.isArray(requestedPayments) ||
            requestedPayments.length > WELLNESS_PAYMENT_MODES.size
          ) {
            return res.status(400).json({
              error: "paymentAllocations must contain valid payment methods",
              code: "INVALID_PAYMENT_ALLOCATIONS",
            });
          }
          for (const allocation of requestedPayments) {
            const mode = String(allocation?.mode || "").trim().toLowerCase();
            const amount = Number(allocation?.amount);
            if (
              !WELLNESS_PAYMENT_MODES.has(mode) ||
              !Number.isFinite(amount) ||
              amount <= 0 ||
              amount > 1e10 ||
              Math.abs(amount - Math.round(amount * 100) / 100) > 1e-9
            ) {
              return res.status(400).json({
                error: "Each payment allocation needs a valid method and positive amount",
                code: "INVALID_PAYMENT_ALLOCATIONS",
              });
            }
            wellnessPaymentAllocations.push({ mode, amount });
          }
          const selectedModes = [...new Set(wellnessPaymentAllocations.map((item) => item.mode))];
          paymentMode = selectedModes.length > 1
            ? "combined"
            : selectedModes[0] || null;
        } else {
          paymentMode = String(req.body.paymentMode || "cash").toLowerCase();
          if (!WELLNESS_PAYMENT_MODES.has(paymentMode)) {
            return res.status(400).json({
              error: "paymentMode must be a supported wellness payment method",
              code: "INVALID_PAYMENT_MODE",
            });
          }
        }

        let lineItems = req.body.lineItems;
        if (typeof lineItems === "string") {
          try {
            lineItems = JSON.parse(lineItems);
          } catch (_e) {
            lineItems = null;
          }
        }
        if (
          !Array.isArray(lineItems) ||
          lineItems.length === 0 ||
          lineItems.length > 100
        ) {
          return res.status(400).json({
            error: "At least one product or service is required",
            code: "LINE_ITEMS_REQUIRED",
          });
        }

        const requestedItems = lineItems.map((item) => ({
          type: String(item?.type || "").toLowerCase(),
          itemId: parseInt(item?.itemId, 10),
          quantity: Number(item?.quantity),
          unitPrice:
            String(item?.type || "").toLowerCase() === "coupon" || item?.unitPrice === "" || item?.unitPrice == null
              ? null
              : Number(item.unitPrice),
        }));
        const requestedCoupons = requestedItems.filter((item) => item.type === "coupon");
        if (
          requestedItems.some(
            (item) =>
              !["service", "product", "package", "membership", "giftcard", "coupon"].includes(item.type) ||
              !Number.isInteger(item.itemId) ||
              item.itemId <= 0 ||
              !Number.isFinite(item.quantity) ||
              item.quantity <= 0 ||
              item.quantity > 10000 ||
              (item.type === "coupon" && item.quantity !== 1) ||
              (item.unitPrice !== null &&
                (!Number.isFinite(item.unitPrice) || item.unitPrice < 0)),
          )
        ) {
          return res.status(400).json({
            error: "Each line item needs a valid catalog item and quantity",
            code: "INVALID_LINE_ITEM",
          });
        }
        if (requestedCoupons.length > 1) {
          return res.status(400).json({
            error: "Only one coupon can be applied to an invoice",
            code: "MULTIPLE_COUPONS_NOT_ALLOWED",
          });
        }
        if (requestedCoupons.length && selectedVisit) {
          return res.status(400).json({
            error: "A coupon cannot be added to an invoice linked to a visit; the visit total already includes its final charge",
            code: "COUPON_NOT_ALLOWED_WITH_VISIT",
          });
        }

        const serviceIds = [
          ...new Set(
            requestedItems
              .filter((item) => item.type === "service")
              .map((item) => item.itemId),
          ),
        ];
        const productIds = [
          ...new Set(
            requestedItems
              .filter((item) => item.type === "product")
              .map((item) => item.itemId),
          ),
        ];
        const packageIds = [...new Set(requestedItems.filter((item) => item.type === "package").map((item) => item.itemId))];
        const membershipPlanIds = [...new Set(requestedItems.filter((item) => item.type === "membership").map((item) => item.itemId))];
        const giftCardIds = [...new Set(requestedItems.filter((item) => item.type === "giftcard").map((item) => item.itemId))];
        const couponIds = [...new Set(requestedCoupons.map((item) => item.itemId))];
        const now = new Date();
        const [services, products, packages, membershipPlans, giftCards, coupons] = await Promise.all([
          serviceIds.length
            ? prisma.service.findMany({
                where: {
                  tenantId: req.user.tenantId,
                  id: { in: serviceIds },
                  isActive: true,
                },
                select: {
                  id: true,
                  name: true,
                  basePrice: true,
                  discountedPrice: true,
                },
              })
            : [],
          productIds.length
            ? prisma.product.findMany({
                where: {
                  tenantId: req.user.tenantId,
                  id: { in: productIds },
                  isActive: true,
                },
                select: {
                  id: true,
                  name: true,
                  price: true,
                  discountedPrice: true,
                },
              })
            : [],
          packageIds.length
            ? prisma.servicePackage.findMany({
                where: {
                  tenantId: req.user.tenantId,
                  id: { in: packageIds },
                  isActive: true,
                  OR: [{ sellByDate: null }, { sellByDate: { gte: now } }],
                },
                select: { id: true, name: true, price: true, taxPercent: true, currency: true },
              })
            : [],
          membershipPlanIds.length
            ? prisma.membershipPlan.findMany({
                where: { tenantId: req.user.tenantId, id: { in: membershipPlanIds }, isActive: true },
                select: { id: true, name: true, price: true, currency: true },
              })
            : [],
          giftCardIds.length
            ? prisma.giftCard.findMany({
                where: {
                  tenantId: req.user.tenantId,
                  id: { in: giftCardIds },
                  status: "active",
                  issuedTo: null,
                  redeemedAt: null,
                  price: { not: null },
                  OR: [{ expiresAt: null }, { expiresAt: { gt: now } }],
                },
                select: { id: true, name: true, amount: true, price: true, currency: true, expiresAt: true },
              })
            : [],
          couponIds.length
            ? prisma.coupon.findMany({
                where: { tenantId: req.user.tenantId, id: { in: couponIds } },
              })
            : [],
        ]);
        const serviceById = new Map(services.map((item) => [item.id, item]));
        const productById = new Map(products.map((item) => [item.id, item]));
        const packageById = new Map(packages.map((item) => [item.id, item]));
        const membershipById = new Map(membershipPlans.map((item) => [item.id, item]));
        const giftCardById = new Map(giftCards.map((item) => [item.id, item]));
        const couponById = new Map(coupons.map((item) => [item.id, item]));
        const baseRequestedItems = requestedItems.filter((item) => item.type !== "coupon");
        const normalizedBaseItems = baseRequestedItems.map((item) => {
          const mapByType = {
            service: serviceById,
            product: productById,
            package: packageById,
            membership: membershipById,
            giftcard: giftCardById,
          };
          const catalogItem = mapByType[item.type]?.get(item.itemId);
          if (!catalogItem) return null;
          let catalogPrice = catalogItem.price;
          if (item.type === "service") catalogPrice = catalogItem.discountedPrice ?? catalogItem.basePrice;
          if (item.type === "product") catalogPrice = catalogItem.discountedPrice ?? catalogItem.price;
          if (item.type === "package") {
            catalogPrice = Number(catalogItem.price) * (1 + Number(catalogItem.taxPercent || 0) / 100);
          }
          const unitPrice =
            item.unitPrice == null ? Number(catalogPrice) : item.unitPrice;
          if (!Number.isFinite(unitPrice) || unitPrice < 0) return null;
          const normalizedQuantity = Math.round(item.quantity * 1000) / 1000;
          const normalizedUnitPrice = Math.round(unitPrice * 100) / 100;
          return {
            type: item.type,
            itemId: item.itemId,
            name: sanitizeText(catalogItem.name || catalogItem.code || `${item.type} ${item.itemId}`),
            quantity: normalizedQuantity,
            unitPrice: normalizedUnitPrice,
            amount:
              Math.round(normalizedQuantity * normalizedUnitPrice * 100) / 100,
            ...(item.type === "package" && Number(catalogItem.taxPercent) > 0
              ? { taxPercent: Number(catalogItem.taxPercent) }
              : {}),
          };
        });
        if (normalizedBaseItems.some((item) => !item)) {
          return res.status(400).json({
            error: "One or more selected invoice items are unavailable",
            code: "INVALID_LINE_ITEM",
          });
        }
        const reconciledBaseItems = applyVisitFinalBillToLineItems(
          normalizedBaseItems,
          selectedVisit,
        );
        if (!reconciledBaseItems) {
          return res.status(400).json({
            error:
              "The visit final bill cannot be reconciled with these line items at the supported precision",
            code: "FINAL_BILL_RECONCILIATION_FAILED",
          });
        }
        const baseSubtotal = Math.round(
          (reconciledBaseItems.reduce((sum, item) => sum + item.amount, 0) + Number.EPSILON) * 100,
        ) / 100;
        const invoiceTaxAmount = Math.round(
          (baseSubtotal * wellnessTaxPercent / 100 + Number.EPSILON) * 100,
        ) / 100;
        const invoiceTaxLineItems = wellnessTaxPercent > 0
          ? [{
              type: "tax",
              itemId: null,
              name: sanitizeText(`Tax (${wellnessTaxPercent}%)`),
              description: sanitizeText("Invoice tax"),
              quantity: 1,
              unitPrice: invoiceTaxAmount,
              amount: invoiceTaxAmount,
              tax: invoiceTaxAmount,
              taxPercent: wellnessTaxPercent,
            }]
          : [];
        const couponLineItems = [];
        for (const couponItem of requestedCoupons) {
          const selectedCoupon = couponById.get(couponItem.itemId);
          if (!selectedCoupon) {
            return res.status(400).json({
              error: "The selected coupon is unavailable",
              code: "INVALID_COUPON",
            });
          }
          const couponLookup = await loadCouponForApply(req.user.tenantId, selectedCoupon.code);
          if (couponLookup.error) {
            return res.status(couponLookup.error.status).json({
              error: couponLookup.error.message,
              code: couponLookup.error.code,
            });
          }
          const serviceAllowlist = parseCouponServiceIds(couponLookup.coupon.serviceIds);
          const eligibleItems = serviceAllowlist.length
            ? reconciledBaseItems.filter(
                (item) => item.type === "service" && serviceAllowlist.includes(Number(item.itemId)),
              )
            : reconciledBaseItems;
          const eligibleSubtotal = eligibleItems.reduce((sum, item) => sum + item.amount, 0);
          const eligibleTax = Math.round(
            (eligibleSubtotal * wellnessTaxPercent / 100 + Number.EPSILON) * 100,
          ) / 100;
          const couponBase = eligibleSubtotal + eligibleTax;
          const couponServiceId = serviceAllowlist.length ? Number(eligibleItems[0]?.itemId) : null;
          const discount = computeCouponDiscount(
            couponLookup.coupon,
            couponBase,
            couponServiceId,
          );
          if (!discount.applied || discount.discount <= 0) {
            return res.status(409).json({
              error: "The selected coupon does not apply to these invoice items",
              code: "COUPON_NOT_APPLICABLE",
            });
          }
          const discountAmount = Math.round(discount.discount * 100) / 100;
          couponLineItems.push({
            type: "coupon",
            itemId: selectedCoupon.id,
            name: sanitizeText(`Coupon ${couponLookup.coupon.code}`),
            code: couponLookup.coupon.code,
            quantity: 1,
            unitPrice: -discountAmount,
            amount: -discountAmount,
            discount: discountAmount,
          });
          wellnessCouponIds.push(selectedCoupon.id);
        }
        const reconciledItems = [...reconciledBaseItems, ...invoiceTaxLineItems, ...couponLineItems];
        const lineItemsTotal =
          Math.round(
            reconciledItems.reduce((sum, item) => sum + item.amount, 0) * 100,
          ) / 100;
        if (
          !Number.isFinite(lineItemsTotal) ||
          lineItemsTotal <= 0 ||
          lineItemsTotal > 1e10
        ) {
          return res.status(400).json({
            error: "Line item total must be greater than 0",
            code: "INVALID_AMOUNT",
          });
        }
        if (
          Math.abs(lineItemsTotal - Math.round(lineItemsTotal * 100) / 100) >
          1e-9
        ) {
          return res.status(400).json({
            error: "Line item total must have at most 2 decimal places",
            code: "INVALID_AMOUNT_PRECISION",
          });
        }
        if (hasWellnessPaymentAllocations) {
          const requestedPaymentTotal = wellnessPaymentAllocations.reduce(
            (sum, allocation) => sum + allocation.amount,
            0,
          );
          if (
            Math.round((requestedPaymentTotal + Number.EPSILON) * 100) >
            Math.round((lineItemsTotal + Number.EPSILON) * 100)
          ) {
            return res.status(400).json({
              error: "The amount received cannot exceed the invoice total",
              code: "PAYMENT_EXCEEDS_INVOICE_TOTAL",
            });
          }
          wellnessPaymentTotal = Math.round(
            (requestedPaymentTotal + Number.EPSILON) * 100,
          ) / 100;
        }

        if (!resolvedContactId) {
          const contactMatch = [];
          if (customerEmail) contactMatch.push({ email: customerEmail });
          if (customerPhone) contactMatch.push({ phone: customerPhone });
          const matchingContacts = contactMatch.length
            ? await prisma.contact.findMany({
                where: {
                  tenantId: req.user.tenantId,
                  deletedAt: null,
                  OR: contactMatch,
                },
                orderBy: { id: "asc" },
                take: 3,
                select: { id: true },
              })
            : [];
          const matchedContactIds = [
            ...new Set(matchingContacts.map((contact) => contact.id)),
          ];
          if (matchedContactIds.length > 1) {
            return res.status(409).json({
              error:
                "Patient email or phone matches multiple contacts. Link the patient to the correct contact before invoicing.",
              code: "AMBIGUOUS_CONTACT_MATCH",
            });
          }
          const existingContact =
            matchedContactIds.length === 1
              ? { id: matchedContactIds[0] }
              : null;
          const contact =
            existingContact ||
            (await prisma.contact.create({
              data: {
                name: customerName,
                email: customerEmail,
                phone: customerPhone,
                status: "Customer",
                source: "wellness-invoice",
                tenantId: req.user.tenantId,
              },
              select: { id: true },
            }));
          resolvedContactId = contact.id;
        }

        wellnessData = {
          patientId,
          visitId,
          customerName,
          customerPhone,
          customerEmail,
          customerAddress: optionalInvoiceText(req.body.customerAddress),
          gstin,
          billingAddress: optionalInvoiceText(req.body.billingAddress),
          shippingAddress: optionalInvoiceText(req.body.shippingAddress),
          paymentMode,
          lineItemsJson: sanitizeJsonForStringColumn(reconciledItems),
          ...(hasWellnessPaymentAllocations
            ? {
                amountPaid: wellnessPaymentTotal,
                balance: Math.round((lineItemsTotal - wellnessPaymentTotal + Number.EPSILON) * 100) / 100,
              }
            : {}),
        };
        // Wellness totals are derived from the validated rows, with a selected
        // visit's persisted final bill taking precedence over its catalogue
        // service price.
        resolvedInvoiceAmount = lineItemsTotal;
      }

      if (!resolvedContactId) {
        return res
          .status(400)
          .json({ error: "contactId is required", code: "CONTACT_REQUIRED" });
      }
      const invNum = `INV-${crypto.randomBytes(3).toString("hex").toUpperCase()}`;

      // Travel vertical — optional sub-brand tag (tmc | rfu | travelstall |
      // visasure). Validated against the known set; anything else → null. Other
      // verticals don't send it, so it stays null and behaviour is unchanged.
      const subBrandRaw =
        typeof req.body.subBrand === "string"
          ? req.body.subBrand.trim().toLowerCase()
          : "";
      const subBrand =
        isTravelRequest(req) &&
        ["tmc", "rfu", "travelstall", "visasure"].includes(subBrandRaw)
          ? subBrandRaw
          : null;

      const requestedCurrency = req.body.currency == null ? null : String(req.body.currency).trim().toUpperCase();
      if (requestedCurrency && !/^[A-Z]{3}$/.test(requestedCurrency)) {
        return res.status(400).json({ error: "currency must be a 3-letter code", code: "INVALID_CURRENCY" });
      }
      const tenantCurrency = requestedCurrency || (await prisma.tenant.findUnique({
        where: { id: req.user.tenantId }, select: { defaultCurrency: true },
      }))?.defaultCurrency || "USD";
      const genericStatus = req.user.vertical === "generic"
        ? String(req.body.status || "UNPAID").trim().toUpperCase()
        : null;
      if (genericStatus && !["UNPAID", "PAID", "OVERDUE"].includes(genericStatus)) {
        return res.status(400).json({ error: "Invalid invoice status", code: "INVALID_STATUS" });
      }
      const invoiceAmountToSave = Math.round((resolvedInvoiceAmount ?? amt) * 100) / 100;
      const wellnessBalance = Math.round(
        (invoiceAmountToSave - wellnessPaymentTotal + Number.EPSILON) * 100,
      ) / 100;
      const paymentReceivedAt = wellnessPaymentAllocations.length > 0 ? new Date() : null;
      const baseData = {
        invoiceNum: invNum,
        amount: invoiceAmountToSave, // #198: store to-the-paise; reject was above
        currency: tenantCurrency,
        issuedDate: issued,
        dueDate: due,
        contactId: resolvedContactId,
        dealId: dealId ? parseInt(dealId) : null,
        tenantId: req.user.tenantId,
        ...(wellness && hasWellnessPaymentAllocations
          ? {
              status: wellnessBalance <= 0 ? "PAID" : "UNPAID",
              paidAt: wellnessBalance <= 0 ? paymentReceivedAt : null,
            }
          : {}),
        ...wellnessData,
        ...(req.user.vertical === "generic"
          ? {
              status: genericStatus,
              paidAt: genericStatus === "PAID" ? new Date() : null,
              gstRate: req.body.gstRate === undefined || req.body.gstRate === "" || req.body.gstRate === null ? null : Number(req.body.gstRate),
              includeGstInPdf: true,
            }
          : {}),
      };
      const createInvoiceRow = async (client) => {
        try {
          return await client.invoice.create({
            data: { ...baseData, subBrand },
            include: { contact: true, deal: true },
          });
        } catch (e) {
          // Graceful degrade: if Invoice.subBrand isn't migrated yet, create
          // without that optional tag; the contact still carries the brand.
          if (/subBrand/i.test(String(e && e.message))) {
            return client.invoice.create({
              data: baseData,
              include: { contact: true, deal: true },
            });
          }
          throw e;
        }
      };
      let invoice;
      if (wellnessPaymentAllocations.length > 0 || wellnessCouponIds.length > 0) {
        invoice = await prisma.$transaction(async (tx) => {
          const createdInvoice = await createInvoiceRow(tx);
          for (const allocation of wellnessPaymentAllocations) {
            await tx.payment.create({
              data: {
                invoiceId: createdInvoice.id,
                contactId: createdInvoice.contactId,
                description: `Payment received for invoice ${createdInvoice.invoiceNum}`,
                amount: allocation.amount,
                currency: tenantCurrency,
                gateway: "manual",
                status: "SUCCESS",
                paidAt: paymentReceivedAt,
                metadata: sanitizeJsonForStringColumn({ paymentMode: allocation.mode }),
                tenantId: req.user.tenantId,
              },
            });
          }
          for (const couponId of wellnessCouponIds) {
            await tx.coupon.update({
              where: { id: couponId },
              data: { redemptionCount: { increment: 1 } },
            });
          }
          return createdInvoice;
        });
      } else {
        invoice = await createInvoiceRow(prisma);
      }
      // #179: audit invoice creation.
      await writeAudit(
        "Invoice",
        "CREATE",
        invoice.id,
        req.user.userId,
        req.user.tenantId,
        {
          invoiceNum: invoice.invoiceNum,
          amount: invoice.amount,
          contactId: invoice.contactId,
          dealId: invoice.dealId,
          dueDate: invoice.dueDate,
        },
      );
      // PRD Gap §13 wave-6a — emit invoice.created for downstream automations.
      // Wrapped: workflow failures must NEVER fail the invoice creation.
      try {
        require("../lib/eventBus").emitEvent(
          "invoice.created",
          {
            invoiceId: invoice.id,
            invoiceNum: invoice.invoiceNum,
            amount: invoice.amount,
            contactId: invoice.contactId,
            dealId: invoice.dealId,
            dueDate: invoice.dueDate,
            status: invoice.status,
          },
          req.user.tenantId,
          req.io,
        );
      } catch (_e) {}
      res.status(201).json(stripTravelFieldsForNonTravel(invoice, req));
    } catch (err) {
      console.error("[billing.create] invoice issuance failed:", err);
      res
        .status(500)
        .json({
          error: "Invoice compilation and issuance failed",
          code: "INVOICE_CREATE_FAILED",
        });
    }
  },
);

router.post("/:id/pdf-upload", verifyToken, uploadDocumentSingle, validateDocument, async (req, res) => {
  let file = req.file;
  try {
    if (req.user.vertical !== "generic") return res.status(404).json({ error: "Invoice PDF upload not found" });
    const id = parseInt(req.params.id, 10);
    const existing = await prisma.invoice.findFirst({ where: { id, tenantId: req.user.tenantId }, select: { id: true } });
    if (!existing) return res.status(404).json({ error: "Invoice not found" });
    const buffer = await fs.promises.readFile(file.path);
    const url = await uploadFile(buffer, file.originalname, file.mimetype, `generic-crm/tenant-${req.user.tenantId}/invoices/${id}`);
    const updated = await prisma.invoice.update({ where: { id }, data: { pdfUrl: url, pdfFileName: file.originalname, pdfMimeType: file.mimetype, pdfSize: file.size } });
    res.json({ pdfUrl: updated.pdfUrl, pdfFileName: updated.pdfFileName, pdfMimeType: updated.pdfMimeType, pdfSize: updated.pdfSize });
  } catch (err) {
    console.error("[billing.pdf-upload]", err);
    res.status(500).json({ error: "Failed to upload invoice PDF" });
  } finally {
    if (file?.path) await fs.promises.unlink(file.path).catch(() => {});
  }
});

// #202: PATCH /:id — safe field updates on an invoice. Whitelist of mutable
// fields only (the schema has flat `amount`, no line items / taxRate / discount
// / notes columns — see prisma/schema.prisma → model Invoice). Status-machine
// rule per Conventions §1: PAID/VOIDED invoices are terminal — return 422
// INVALID_INVOICE_TRANSITION (also REFUNDED/CREDIT_NOTE for completeness).
// `amount` is intentionally NOT in the whitelist — money corrections happen via
// /refund or /credit-note so the audit trail records *why*, not just *what*.
router.patch(
  "/:id",
  verifyToken,
  invoiceUpdateGate,
  async (req, res) => {
    try {
      const id = parseInt(req.params.id);
      if (!Number.isFinite(id) || id <= 0) {
        return res
          .status(400)
          .json({ error: "invalid invoice id", code: "INVALID_ID" });
      }
      // #577: strip write-restricted fields BEFORE applying the whitelist below.
      req.body = await filterWriteFields(
        req.body,
        req.user.role,
        "Invoice",
        req.user.tenantId,
      );
      const before = await prisma.invoice.findFirst({
        where: { id, tenantId: req.user.tenantId },
      });
      if (!before) return res.status(404).json({ error: "Invoice not found" });

      // Terminal-status guard. PAID + VOIDED + REFUNDED + CREDIT_NOTE are all
      // immutable from the editor's perspective.
      if (
        ["PAID", "VOIDED", "REFUNDED", "CREDIT_NOTE"].includes(before.status)
      ) {
        return res.status(422).json({
          error: `Cannot update invoice in status ${before.status}`,
          code: "INVALID_INVOICE_TRANSITION",
          currentStatus: before.status,
        });
      }

      // Whitelist of mutable fields. Anything not here is silently ignored.
      const data = {};
      if (req.user.vertical === "generic") {
        if (req.body.billingNumber !== undefined) data.billingNumber = req.body.billingNumber ? String(req.body.billingNumber).trim() : null;
        if (req.body.referenceNumber !== undefined) data.referenceNumber = req.body.referenceNumber ? String(req.body.referenceNumber).trim() : null;
        if (req.body.billDate !== undefined) data.billDate = req.body.billDate ? new Date(req.body.billDate) : null;
        if (req.body.gstRate !== undefined) data.gstRate = req.body.gstRate === "" || req.body.gstRate === null ? null : Number(req.body.gstRate);
        if (req.body.includeGstInPdf !== undefined) data.includeGstInPdf = req.body.includeGstInPdf === true;
      }
      if (req.body.dueDate !== undefined) {
        const due = new Date(req.body.dueDate);
        if (Number.isNaN(due.getTime())) {
          return res
            .status(400)
            .json({ error: "dueDate is invalid", code: "INVALID_DUE_DATE" });
        }
        const issued = before.issuedDate ? new Date(before.issuedDate) : null;
        if (
          issued &&
          !Number.isNaN(issued.getTime()) &&
          invoiceCalendarDay(req.body.dueDate, due) < invoiceCalendarDay(before.issuedDate, issued)
        ) {
          return res.status(400).json({
            error: "dueDate cannot be before issuedDate",
            code: "DUE_DATE_BEFORE_ISSUE_DATE",
          });
        }
        data.dueDate = due;
      }
      if (req.body.isRecurring !== undefined) {
        data.isRecurring = !!req.body.isRecurring;
      }
      if (req.body.recurFrequency !== undefined) {
        const allowed = [null, "monthly", "quarterly", "yearly"];
        const v = req.body.recurFrequency || null;
        if (!allowed.includes(v)) {
          return res.status(400).json({
            error: "recurFrequency must be one of monthly/quarterly/yearly",
            code: "INVALID_RECUR_FREQUENCY",
          });
        }
        data.recurFrequency = v;
      }
      // Reject attempts to mutate `amount` directly — money changes go through
      // /refund or /credit-note (which write their own audit trail with reason).
      if (req.body.amount !== undefined) {
        return res.status(400).json({
          error:
            "amount cannot be changed via PATCH — issue a credit-note or refund instead",
          code: "AMOUNT_IMMUTABLE",
        });
      }
      if (Object.keys(data).length === 0) {
        return res
          .status(400)
          .json({ error: "no updatable fields supplied", code: "NO_UPDATES" });
      }

      const after = await prisma.invoice.update({
        where: { id: before.id },
        data,
        include: { contact: true, deal: true },
      });
      // #179: audit the update with a real diff so reviewers see what actually changed.
      await writeAudit(
        "Invoice",
        "INVOICE_UPDATE",
        after.id,
        req.user.userId,
        req.user.tenantId,
        diffFields(before, after, Object.keys(data)),
      );
      res.json(after);
    } catch (err) {
      console.error("[billing] patch error:", err);
      res.status(500).json({ error: "Failed to update invoice" });
    }
  },
);

// #202: POST /:id/mark-paid — explicit, idempotent payment marker. Sister
// route to PUT/POST /:id/pay (kept for back-compat); this one accepts the
// `{ paidAt, paymentMethod, transactionRef }` body and writes a Payment row
// when the schema model exists. Idempotent: re-marking a PAID invoice returns
// 200 { idempotent: true } per Conventions §1, NOT 422. VOIDED/REFUNDED/
// CREDIT_NOTE return 422 INVALID_INVOICE_TRANSITION.
router.post("/:id/mark-paid", verifyToken, async (req, res) => {
  try {
    const id = parseInt(req.params.id);
    if (!Number.isFinite(id) || id <= 0) {
      return res
        .status(400)
        .json({ error: "invalid invoice id", code: "INVALID_ID" });
    }
    const existing = await prisma.invoice.findFirst({
      where: { id, tenantId: req.user.tenantId },
      include: { contact: true },
    });
    if (!existing) return res.status(404).json({ error: "Invoice not found" });

    // Idempotency — re-marking a PAID invoice is a no-op success.
    if (existing.status === "PAID") {
      return res.status(200).json({ idempotent: true, invoice: existing });
    }
    // Terminal non-PAID statuses are not transitionable to PAID.
    if (["VOIDED", "REFUNDED", "CREDIT_NOTE"].includes(existing.status)) {
      return res.status(422).json({
        error: `Cannot mark ${existing.status} invoice as paid`,
        code: "INVALID_INVOICE_TRANSITION",
        currentStatus: existing.status,
      });
    }

    // Body is optional. Default paidAt = now.
    let paidAt = new Date();
    if (req.body && req.body.paidAt) {
      const p = new Date(req.body.paidAt);
      if (Number.isNaN(p.getTime())) {
        return res
          .status(400)
          .json({ error: "paidAt is invalid", code: "INVALID_PAID_AT" });
      }
      paidAt = p;
    }
    const paymentMethod =
      req.body && typeof req.body.paymentMethod === "string"
        ? req.body.paymentMethod.slice(0, 64)
        : null;
    const transactionRef =
      req.body && typeof req.body.transactionRef === "string"
        ? req.body.transactionRef.slice(0, 128)
        : null;

    const invoiceData = { status: "PAID", paidAt };
    if (paymentMethod) invoiceData.paymentMode = paymentMethod;
    const invoice = await prisma.invoice.update({
      where: { id: existing.id },
      data: invoiceData,
      include: { contact: true, deal: true },
    });

    // Write a Payment row if the schema has one. Wrapped because Payment is
    // optional context here — failure to log payment shouldn't unwind the
    // invoice flip (the audit row covers the actual state change).
    let payment = null;
    try {
      payment = await prisma.payment.create({
        data: {
          invoiceId: invoice.id,
          contactId: invoice.contactId,
          amount: Number(invoice.amount),
          currency: existing.currency || invoice.currency || "USD",
          gateway: paymentMethod || "manual",
          gatewayId: transactionRef || null,
          status: "SUCCESS",
          paidAt,
          tenantId: req.user.tenantId,
        },
      });
    } catch (e) {
      console.warn(
        "[billing] mark-paid: Payment row write skipped:",
        e.message,
      );
    }

    // Convention §6 — emit invoice.paid for downstream automations.
    try {
      require("../lib/eventBus").emitEvent(
        "invoice.paid",
        {
          invoiceId: invoice.id,
          amount: invoice.amount,
          contactId: invoice.contactId,
          paidAt: invoice.paidAt,
          paymentMethod,
          transactionRef,
        },
        req.user.tenantId,
        req.io,
      );
    } catch (_e) {}
    // PRD Gap §13 wave-6a — invoice.completed mirrors invoice.paid for the
    // canonical "this invoice has reached its terminal PAID state" lifecycle
    // event used by analytics dashboards (P&L, completion rate). Decoupled
    // from invoice.paid so a workflow author can subscribe to either intent
    // without coupling completion analytics to the payment side.
    try {
      require("../lib/eventBus").emitEvent(
        "invoice.completed",
        {
          invoiceId: invoice.id,
          invoiceNum: invoice.invoiceNum,
          amount: invoice.amount,
          contactId: invoice.contactId,
          dealId: invoice.dealId,
          paidAt: invoice.paidAt,
          status: invoice.status,
        },
        req.user.tenantId,
        req.io,
      );
    } catch (_e) {}
    // PRD Gap §13 wave-6a — emit payment.collected so downstream automations
    // (cashflow KPIs, gateway-by-channel reports) can react to the money-in
    // event, NOT just the invoice flip. Method is the gateway/payment-method
    // enum value (manual/stripe/razorpay/etc.).
    try {
      require("../lib/eventBus").emitEvent(
        "payment.collected",
        {
          invoiceId: invoice.id,
          paymentId: payment ? payment.id : null,
          amount: Number(invoice.amount),
          method: paymentMethod || "manual",
          currency: payment ? payment.currency : null,
          transactionRef,
          paidAt: invoice.paidAt,
        },
        req.user.tenantId,
        req.io,
      );
    } catch (_e) {}

    // #179: audit the transition.
    await writeAudit(
      "Invoice",
      "MARK_PAID",
      invoice.id,
      req.user.userId,
      req.user.tenantId,
      {
        invoiceNum: invoice.invoiceNum,
        amount: invoice.amount,
        paidAt: invoice.paidAt,
        paymentMethod,
        transactionRef,
        paymentId: payment ? payment.id : null,
      },
    );
    res.json({ ...invoice, payment });
  } catch (err) {
    console.error("[billing] mark-paid error:", err);
    res.status(500).json({ error: "Payment reconciliation operation failed" });
  }
});

// #177: POST /:id/pay alias for the existing PUT /:id/pay so older clients
// (and the bug reporter's POST attempts) work without the API contract gymnastics.
router.post("/:id/pay", verifyToken, async (req, res) => {
  try {
    const existing = await prisma.invoice.findFirst({
      where: { id: parseInt(req.params.id), tenantId: req.user.tenantId },
    });
    if (!existing) return res.status(404).json({ error: "Invoice not found" });
    const wasPaid = existing.status === "PAID";
    const data = { status: "PAID" };
    if (!wasPaid) data.paidAt = new Date();
    if (typeof req.body?.paymentMethod === "string" && req.body.paymentMethod.trim()) {
      data.paymentMode = req.body.paymentMethod.slice(0, 64);
    }
    const invoice = await prisma.invoice.update({
      where: { id: existing.id },
      data,
      include: { contact: true },
    });
    if (!wasPaid) {
      try {
        require("../lib/eventBus").emitEvent(
          "invoice.paid",
          {
            invoiceId: invoice.id,
            amount: invoice.amount,
            contactId: invoice.contactId,
            paidAt: invoice.paidAt,
          },
          req.user.tenantId,
          req.io,
        );
      } catch (_e) {}
      // PRD Gap §13 wave-6a — invoice.completed + payment.collected mirror
      // the mark-paid path so all three "money in" routes emit the same trio.
      try {
        require("../lib/eventBus").emitEvent(
          "invoice.completed",
          {
            invoiceId: invoice.id,
            invoiceNum: invoice.invoiceNum,
            amount: invoice.amount,
            contactId: invoice.contactId,
            dealId: invoice.dealId,
            paidAt: invoice.paidAt,
            status: invoice.status,
          },
          req.user.tenantId,
          req.io,
        );
      } catch (_e) {}
      try {
        require("../lib/eventBus").emitEvent(
          "payment.collected",
          {
            invoiceId: invoice.id,
            paymentId: null,
            amount: Number(invoice.amount),
            method: "manual",
            currency: null,
            paidAt: invoice.paidAt,
          },
          req.user.tenantId,
          req.io,
        );
      } catch (_e) {}
      // #179: audit only on the actual UNPAID -> PAID transition.
      await writeAudit(
        "Invoice",
        "MARK_PAID",
        invoice.id,
        req.user.userId,
        req.user.tenantId,
        {
          invoiceNum: invoice.invoiceNum,
          amount: invoice.amount,
          paidAt: invoice.paidAt,
        },
      );
    }
    res.json(invoice);
  } catch (_err) {
    res.status(500).json({ error: "Payment reconciliation operation failed" });
  }
});

// Reconcile Payment (Mark as Paid)
router.put("/:id/pay", verifyToken, async (req, res) => {
  try {
    const existing = await prisma.invoice.findFirst({
      where: { id: parseInt(req.params.id), tenantId: req.user.tenantId },
    });
    if (!existing) return res.status(404).json({ error: "Invoice not found" });
    // #119: stamp paidAt so "Paid This Month" KPI can filter on it. Don't overwrite
    // if already paid (preserves the original payment date).
    const wasPaid = existing.status === "PAID";
    const data = { status: "PAID" };
    if (!wasPaid) data.paidAt = new Date();
    if (typeof req.body?.paymentMethod === "string" && req.body.paymentMethod.trim()) {
      data.paymentMode = req.body.paymentMethod.slice(0, 64);
    }
    const invoice = await prisma.invoice.update({
      where: { id: existing.id },
      data,
      include: { contact: true },
    });
    if (!wasPaid) {
      try {
        require("../lib/eventBus").emitEvent(
          "invoice.paid",
          {
            invoiceId: invoice.id,
            amount: invoice.amount,
            contactId: invoice.contactId,
            paidAt: invoice.paidAt,
          },
          req.user.tenantId,
          req.io,
        );
      } catch (_e) {}
      // PRD Gap §13 wave-6a — invoice.completed + payment.collected mirror
      // the mark-paid path so all three "money in" routes emit the same trio.
      try {
        require("../lib/eventBus").emitEvent(
          "invoice.completed",
          {
            invoiceId: invoice.id,
            invoiceNum: invoice.invoiceNum,
            amount: invoice.amount,
            contactId: invoice.contactId,
            dealId: invoice.dealId,
            paidAt: invoice.paidAt,
            status: invoice.status,
          },
          req.user.tenantId,
          req.io,
        );
      } catch (_e) {}
      try {
        require("../lib/eventBus").emitEvent(
          "payment.collected",
          {
            invoiceId: invoice.id,
            paymentId: null,
            amount: Number(invoice.amount),
            method: "manual",
            currency: null,
            paidAt: invoice.paidAt,
          },
          req.user.tenantId,
          req.io,
        );
      } catch (_e) {}
      // #179: audit only on the actual UNPAID -> PAID transition.
      await writeAudit(
        "Invoice",
        "MARK_PAID",
        invoice.id,
        req.user.userId,
        req.user.tenantId,
        {
          invoiceNum: invoice.invoiceNum,
          amount: invoice.amount,
          paidAt: invoice.paidAt,
        },
      );
    }
    res.json(invoice);
  } catch (_err) {
    res.status(500).json({ error: "Payment reconciliation operation failed" });
  }
});

// Generate Invoice PDF
// Public payment confirmation — no auth. Called by the success page after
// Razorpay redirects back. Verifies the Razorpay callback signature with the
// tenant's own key secret, then marks the Payment + Invoice as PAID.
// This is the localhost/no-webhook fallback; the webhook handler in
// routes/payments.js is the primary reconciler in production.
router.post("/public/confirm-payment", async (req, res) => {
  const crypto = require("crypto");
  const {
    getTenantRazorpayCreds,
    getTenantRazorpayClient,
  } = require("../lib/tenantPaymentGateway");
  try {
    const {
      razorpay_payment_link_id,
      razorpay_payment_link_reference_id,
      razorpay_payment_link_status,
      razorpay_payment_id,
      razorpay_signature,
    } = req.body;

    const completedPaymentLinkStatuses = new Set(["paid", "partially_paid"]);
    if (
      !razorpay_payment_link_id ||
      !completedPaymentLinkStatuses.has(razorpay_payment_link_status)
    ) {
      return res.status(400).json({ error: "Payment not completed" });
    }

    let payment = await prisma.payment.findFirst({
      where: { gateway: "razorpay", gatewayId: razorpay_payment_link_id },
    });
    // The webhook (routes/payments.js) may have already reconciled this row and
    // replaced gatewayId (plink_… → pay_…). When the webhook wins the race the
    // lookup above misses, so fall back to the payment-link id we persist in the
    // row's metadata — otherwise the success page 404s on a payment that did go
    // through.
    if (!payment) {
      payment = await prisma.payment.findFirst({
        where: {
          gateway: "razorpay",
          metadata: { contains: `"plinkId":"${razorpay_payment_link_id}"` },
        },
      });
    }
    if (!payment)
      return res.status(404).json({ error: "Payment record not found" });

    // Verify signature using tenant's own key secret
    const creds = await getTenantRazorpayCreds(payment.tenantId);
    if (creds && razorpay_signature) {
      const body = `${razorpay_payment_link_id}|${razorpay_payment_link_reference_id}|${razorpay_payment_link_status}|${razorpay_payment_id}`;
      const expected = crypto
        .createHmac("sha256", creds.keySecret)
        .update(body)
        .digest("hex");
      if (expected !== razorpay_signature) {
        return res.status(400).json({ error: "Signature verification failed" });
      }
    }

    // Parse metadata once; we need it both for the Payment update and for the
    // travel-vertical reconciliation below.
    let existingMeta = {};
    try {
      existingMeta = JSON.parse(payment.metadata || "{}");
    } catch (_) {}

    const callbackPaymentId = razorpay_payment_id
      ? String(razorpay_payment_id)
      : null;
    const isDifferentCapturedPayment =
      payment.status === "SUCCESS" &&
      callbackPaymentId &&
      payment.gatewayId &&
      payment.gatewayId !== callbackPaymentId;

    const newlyPaid = payment.status !== "SUCCESS";
    if (isDifferentCapturedPayment) {
      const existingCapture = await prisma.payment.findFirst({
        where: {
          tenantId: payment.tenantId,
          gateway: "razorpay",
          gatewayId: callbackPaymentId,
        },
      });
      if (existingCapture) {
        payment = existingCapture;
        try {
          existingMeta = JSON.parse(payment.metadata || "{}");
        } catch (_) {
          existingMeta = {};
        }
      } else {
        payment = await prisma.payment.create({
          data: {
            tenantId: payment.tenantId,
            invoiceId: payment.invoiceId || null,
            contactId: payment.contactId || null,
            description: payment.description || null,
            amount: 0,
            currency: payment.currency || "INR",
            gateway: "razorpay",
            gatewayId: callbackPaymentId,
            status: "SUCCESS",
            paidAt: new Date(),
            metadata: JSON.stringify({
              ...existingMeta,
              mode: "payment_link",
              plinkId: razorpay_payment_link_id,
              razorpayPaymentId: callbackPaymentId,
            }),
          },
        });
      }
    } else if (payment.status !== "SUCCESS") {
      // MERGE into existing metadata so travelInvoiceId / scheduleId set by
      // paymentLink.js are not lost when confirm-payment reconciles the record.
      await prisma.payment.update({
        where: { id: payment.id },
        data: {
          gatewayId: callbackPaymentId || payment.gatewayId,
          status: "SUCCESS",
          paidAt: new Date(),
          metadata: JSON.stringify({
            ...existingMeta,
            mode: "payment_link",
            plinkId: razorpay_payment_link_id,
            razorpayPaymentId: callbackPaymentId,
          }),
        },
      });
      payment = {
        ...payment,
        gatewayId: callbackPaymentId || payment.gatewayId,
        status: "SUCCESS",
      };
    }

    // Reconcile on a verified full-payment replay too: the Payment may already
    // be SUCCESS while its linked Wellness visit still shows unpaid.
    const verifiedFullPayment = Boolean(creds?.keySecret && razorpay_signature && razorpay_payment_link_status === "paid");
    if (payment.invoiceId && (newlyPaid || verifiedFullPayment)) {
      const inv = await prisma.invoice.findFirst({
        where: { id: payment.invoiceId, tenantId: payment.tenantId },
      });
      if (inv && (inv.visitId ? verifiedFullPayment : newlyPaid)) {
        if (inv.status !== "PAID") {
          await prisma.invoice.update({ where: { id: inv.id }, data: { status: "PAID" } });
        }
        await require("../lib/settleWellnessVisit").settleWellnessVisit(inv);
      }
    }

    // Travel invoice reconciliation — the webhook (payments.js) is the primary
    // reconciler in production, but on localhost the webhook never fires. We also
    // run it when the payment is already SUCCESS (e.g. webhook beat the callback)
    // so any missed TravelInvoice status update is corrected when the customer
    // loads the success page.
    // Skip for tmc-instalment payments — those have a travelInvoiceId in metadata
    // (the instalment's invoiceId FK) but must not reconcile as a TravelInvoice
    // payment; the tmc-instalment block above handles them.
    // Plot-booking payment links do not have an invoiceId because the first
    // payment can be smaller than the plot price. The webhook normally
    // reconciles the booking, but localhost payment links return through this
    // callback instead. Rebuild totals from successful payments so retries are
    // idempotent and the remaining installment balance is correct.
    let plotBookingSummary = null;
    if (existingMeta.kind === "plot-booking-payment") {
      try {
        const booking = await require("../lib/plotBookingPayments").reconcilePlotBookingPayment(payment);
        if (booking) plotBookingSummary = { totalDue: booking.totalAmount, balanceDue: booking.balance };
      } catch (e) {
        console.error("[PublicConfirmPayment] plot booking reconcile failed (non-fatal):", e.message);
      }
    }

    const travelInvoiceId = Number(existingMeta.travelInvoiceId);
    if (
      Number.isFinite(travelInvoiceId) &&
      existingMeta.kind !== "tmc-instalment"
    ) {
      try {
        const travelInv = await prisma.travelInvoice.findFirst({
          where: { id: travelInvoiceId },
          select: { id: true, tenantId: true, totalAmount: true, status: true },
        });
        if (travelInv && travelInv.status !== "Paid") {
          // Sum all SUCCESS payments for this travel invoice (includes the one
          // we just committed above — the update is committed before this read).
          const paidRows = await prisma.payment.findMany({
            where: {
              tenantId: travelInv.tenantId,
              status: "SUCCESS",
              OR: [
                { invoiceId: travelInvoiceId },
                {
                  metadata: {
                    contains: `"travelInvoiceId":${travelInvoiceId}`,
                  },
                },
              ],
            },
            select: { amount: true },
          });
          const totalPaid = paidRows.reduce(
            (s, p) => s + Number(p.amount || 0),
            0,
          );
          const totalDue = Number(travelInv.totalAmount || 0);
          const newStatus =
            totalDue > 0 && totalPaid >= totalDue ? "Paid" : "Partial";

          await prisma.travelInvoice.update({
            where: { id: travelInv.id },
            data: {
              status: newStatus,
              ...(newStatus === "Paid" ? { paidAt: new Date() } : {}),
            },
          });

          if (newStatus === "Paid") {
            // Settle all remaining open milestones
            await prisma.travelPaymentSchedule
              .updateMany({
                where: {
                  invoiceId: travelInv.id,
                  tenantId: travelInv.tenantId,
                  status: { in: ["pending", "partial", "overdue"] },
                },
                data: { status: "paid", paidAt: new Date() },
              })
              .catch(() => {});
          } else {
            // Partial: mark the earliest pending milestone paid with this payment's amount
            const earliest = await prisma.travelPaymentSchedule.findFirst({
              where: {
                invoiceId: travelInv.id,
                tenantId: travelInv.tenantId,
                status: { in: ["pending", "partial", "overdue"] },
              },
              orderBy: { milestoneOrder: "asc" },
            });
            if (earliest) {
              await prisma.travelPaymentSchedule
                .update({
                  where: { id: earliest.id },
                  data: {
                    status: "paid",
                    paidAt: new Date(),
                    receivedAmount: String(payment.amount),
                  },
                })
                .catch(() => {});
            }
          }

          // Final check: if every milestone is now paid, upgrade the invoice to
          // Paid regardless of SUCCESS-payment sum. This handles cases where a
          // prior partial payment was processed outside the confirm-payment flow
          // (e.g. old metadata-corrupted links) but the operator already marked
          // that milestone paid separately.
          if (newStatus !== "Paid") {
            const remaining = await prisma.travelPaymentSchedule
              .count({
                where: {
                  invoiceId: travelInv.id,
                  tenantId: travelInv.tenantId,
                  status: { notIn: ["paid"] },
                },
              })
              .catch(() => 1);
            if (remaining === 0) {
              await prisma.travelInvoice
                .update({
                  where: { id: travelInv.id },
                  data: { status: "Paid", paidAt: new Date() },
                })
                .catch(() => {});
            }
          }
        }
      } catch (e) {
        console.error(
          "[PublicConfirmPayment] travel reconcile failed (non-fatal):",
          e.message,
        );
      }
    }

    // Travel quote advance reconciliation — mirrors the webhook path in
    // routes/payments.js but runs on the Razorpay callback (localhost / dev
    // boxes where webhooks cannot be delivered).
    if (existingMeta.type === "travel-quote-advance" && existingMeta.quoteId) {
      try {
        const quoteId = Number(existingMeta.quoteId);
        const tenantId = payment.tenantId;

        // Authoritative amount from Razorpay (callback params don't include it).
        let paidMajor = Number(payment.amount || 0);
        if (razorpay_payment_id) {
          const rp = await getTenantRazorpayClient(tenantId);
          if (rp && rp.client) {
            try {
              const rpPayment =
                await rp.client.payments.fetch(razorpay_payment_id);
              if (rpPayment && rpPayment.amount) {
                paidMajor = Number(rpPayment.amount) / 100;
              }
            } catch (fErr) {
              console.error(
                "[PublicConfirmPayment] razorpay payments.fetch error (non-fatal):",
                fErr && fErr.message,
              );
            }
          }
        }

        console.log(
          `[PublicConfirmPayment] quote advance reconcile start: quoteId=${quoteId}, plinkId=${razorpay_payment_link_id}`,
        );
        const quote = await prisma.travelQuote.findFirst({
          where: { id: quoteId, tenantId },
          select: {
            id: true,
            totalAmount: true,
            status: true,
            contactId: true,
            subBrand: true,
          },
        });
        if (!quote) {
          console.warn(
            `[PublicConfirmPayment] quote not found: quoteId=${quoteId}, tenantId=${tenantId}`,
          );
        }
        if (quote) {
          const newStatus =
            paidMajor > 0 &&
            Number(quote.totalAmount) > 0 &&
            paidMajor >= Number(quote.totalAmount)
              ? "fully_paid"
              : "advance_paid";

          await prisma.travelQuote.update({
            where: { id: quote.id },
            data: {
              advancePaymentId: String(
                razorpay_payment_id || payment.gatewayId,
              ),
              status: newStatus,
            },
          });

          // If the quote has already been converted to an invoice, apply the
          // advance against it so the invoice status reflects the payment.
          let linkedInvoiceId = existingMeta.travelInvoiceId || null;
          const travelInv = await prisma.travelInvoice.findFirst({
            where: { quoteId: quote.id, tenantId },
          });
          console.log(
            `[PublicConfirmPayment] invoice lookup: quoteId=${quote.id}, tenantId=${tenantId}, found=${!!travelInv}, existingInvoiceId=${linkedInvoiceId}`,
          );

          const totalQuote = Number(quote.totalAmount || 0);
          const description = buildQuoteAdvanceDescription(
            quote,
            paidMajor,
            totalQuote,
          );

          if (travelInv) {
            linkedInvoiceId = travelInv.id;
            await prisma.payment.update({
              where: { id: payment.id },
              data: {
                invoiceId: travelInv.id,
                amount: paidMajor,
                description,
                metadata: JSON.stringify({
                  ...existingMeta,
                  mode: "payment_link",
                  plinkId: razorpay_payment_link_id,
                  razorpayPaymentId: razorpay_payment_id,
                  travelInvoiceId: travelInv.id,
                }),
              },
            });

            const paidAgg = await prisma.payment
              .aggregate({
                where: {
                  tenantId,
                  status: "SUCCESS",
                  OR: [
                    { invoiceId: travelInv.id },
                    {
                      metadata: {
                        contains: `"travelInvoiceId":${travelInv.id}`,
                      },
                    },
                  ],
                },
                _sum: { amount: true },
              })
              .catch(() => ({ _sum: { amount: 0 } }));
            const totalPaid = Number(paidAgg._sum.amount || 0);
            const totalDue = Number(travelInv.totalAmount || 0);
            const invoiceStatus =
              totalDue > 0 && totalPaid >= totalDue ? "Paid" : "Partial";
            const cumulativeQuoteStatus =
              totalQuote > 0 && totalPaid >= totalQuote
                ? "fully_paid"
                : "advance_paid";
            await Promise.all([
              prisma.travelInvoice.update({
                where: { id: travelInv.id },
                data: {
                  status: invoiceStatus,
                  ...(invoiceStatus === "Paid" ? { paidAt: new Date() } : {}),
                },
              }),
              prisma.travelQuote.update({
                where: { id: quote.id },
                data: { status: cumulativeQuoteStatus },
              }),
            ]);
          } else if (
            paidMajor > 0 &&
            paidMajor !== Number(payment.amount || 0)
          ) {
            await prisma.payment.update({
              where: { id: payment.id },
              data: { amount: paidMajor, description },
            });
          }

          // Emit automation event so workflow rules and the travel payment
          // admin notification listener can react.
          try {
            require("../lib/eventBus").emitEvent(
              "payment.collected",
              {
                quoteId: quote.id,
                paymentId: payment.id,
                travelInvoiceId: linkedInvoiceId,
                amount: paidMajor,
                method: "razorpay",
                currency: payment.currency,
                paidAt: new Date(),
                contactId: quote.contactId,
                subBrand: quote.subBrand,
              },
              tenantId,
              req.io,
            );
          } catch (_e) {}
        }
      } catch (e) {
        console.error(
          "[PublicConfirmPayment] travel quote advance reconcile failed (non-fatal):",
          e.message,
        );
      }
    }

    // TMC instalment reconciliation — mirrors the webhook path but fires on the
    // Razorpay callback (works on localhost where webhooks can't be delivered).
    // Also runs when the payment is already SUCCESS (e.g. webhook beat the
    // callback) so any missed TripInstalmentPayment update is corrected.
    //
    // Two lookup strategies:
    //  A) existingMeta.instalmentId — set on new links after the paymentLink.js fix.
    //  B) paymentLinkUrl match — for old links where instalmentId was not embedded
    //     in notes; the short URL stored on TripInstalmentPayment.paymentLinkUrl
    //     equals existingMeta.url (both come from Razorpay link.short_url).
    if (existingMeta.kind === "tmc-instalment") {
      try {
        let instalment = null;
        if (existingMeta.instalmentId) {
          const instalmentId = Number(existingMeta.instalmentId);
          if (Number.isFinite(instalmentId)) {
            instalment = await prisma.tripInstalmentPayment.findFirst({
              where: { id: instalmentId },
            });
          }
        } else if (existingMeta.url) {
          // Old link: find the instalment row whose stored paymentLinkUrl matches.
          instalment = await prisma.tripInstalmentPayment.findFirst({
            where: { paymentLinkUrl: existingMeta.url },
          });
        }

        if (instalment && instalment.status !== "paid") {
          const paidAmount = Number(payment.amount || instalment.amount);
          const instalmentAmount = Number(instalment.amount);
          const newStatus = paidAmount >= instalmentAmount ? "paid" : "partial";
          await prisma.tripInstalmentPayment.update({
            where: { id: instalment.id },
            data: {
              status: newStatus,
              paidAmount,
              paidAt: new Date(),
            },
          });
          // Update linked itinerary status + advancePaidAmount so the Leads page
          // Amount column reflects the payment immediately.
          try {
            const participant = await prisma.tripParticipant.findFirst({
              where: { id: instalment.participantId },
              select: { parentEmail: true },
            });
            if (participant?.parentEmail) {
              const itinerary = await prisma.itinerary.findFirst({
                where: {
                  tenantId: payment.tenantId,
                  contact: { email: participant.parentEmail },
                  status: { in: ["draft", "sent", "revised", "advance_paid"] },
                },
                select: { id: true, advancePaidAmount: true },
              });
              if (itinerary) {
                // Recompute from all paid instalments for idempotency
                const paidRows = await prisma.tripInstalmentPayment.findMany({
                  where: {
                    participantId: instalment.participantId,
                    status: "paid",
                  },
                  select: { paidAmount: true, amount: true },
                });
                const trueTotal =
                  paidRows.reduce(
                    (s, r) =>
                      s + (Number(r.paidAmount) || Number(r.amount) || 0),
                    0,
                  ) + paidAmount; // include this instalment (not yet committed)
                await prisma.itinerary.update({
                  where: { id: itinerary.id },
                  data: {
                    status: "advance_paid",
                    advancePaidAmount: trueTotal,
                  },
                });
              }
            }
          } catch (_ie) {
            /* non-fatal */
          }
        }
      } catch (e) {
        console.error(
          "[PublicConfirmPayment] tmc-instalment reconcile failed (non-fatal):",
          e.message,
        );
      }
    }

    // Build a summary for the success page (amount paid, balance due, invoice).
    const summary = {
      amountPaid: 0,
      totalDue: 0,
      balanceDue: 0,
      invoiceNum: null,
      currency: payment.currency || "INR",
    };
    try {
      const refreshed = await prisma.payment.findFirst({
        where: { id: payment.id },
        select: { amount: true, currency: true, metadata: true },
      });
      if (refreshed) {
        summary.amountPaid = Number(refreshed.amount || 0);
        summary.currency = refreshed.currency || "INR";
        if (plotBookingSummary) {
          summary.totalDue = plotBookingSummary.totalDue;
          summary.balanceDue = plotBookingSummary.balanceDue;
        }
        let finalMeta = {};
        try {
          finalMeta = JSON.parse(refreshed.metadata || "{}");
        } catch (_) {}
        const linkedInvoiceId = Number(finalMeta.travelInvoiceId);
        if (Number.isFinite(linkedInvoiceId)) {
          const linkedInv = await prisma.travelInvoice.findFirst({
            where: { id: linkedInvoiceId },
            select: { invoiceNum: true, totalAmount: true },
          });
          if (linkedInv) {
            summary.invoiceNum = linkedInv.invoiceNum;
            summary.totalDue = Number(linkedInv.totalAmount || 0);
            const paidAgg = await prisma.payment
              .aggregate({
                where: {
                  tenantId: payment.tenantId,
                  status: "SUCCESS",
                  OR: [
                    { invoiceId: linkedInvoiceId },
                    {
                      metadata: {
                        contains: `"travelInvoiceId":${linkedInvoiceId}`,
                      },
                    },
                  ],
                },
                _sum: { amount: true },
              })
              .catch(() => ({ _sum: { amount: 0 } }));
            const totalPaid = Number(paidAgg._sum.amount || 0);
            summary.balanceDue = Math.max(0, summary.totalDue - totalPaid);
          }
        }
      }
    } catch (e) {
      console.error(
        "[PublicConfirmPayment] summary build failed (non-fatal):",
        e.message,
      );
    }

    res.json({ ok: true, plinkId: razorpay_payment_link_id, ...summary });
  } catch (err) {
    console.error("[PublicConfirmPayment] error:", err.message);
    res.status(500).json({ error: "Failed to confirm payment" });
  }
});

// Public invoice PDF receipt — no auth. Accessed after a Razorpay payment-link
// callback. The `plinkId` (plink_…) is Razorpay-generated and unguessable; we
// require status=SUCCESS so partial/failed payments can't pull the PDF.
router.get("/public/receipt", async (req, res) => {
  try {
    const { plinkId } = req.query;
    if (!plinkId || !String(plinkId).startsWith("plink_")) {
      return res.status(400).json({ error: "Invalid payment link ID" });
    }
    const payment = await prisma.payment.findFirst({
      where: {
        gateway: "razorpay",
        status: "SUCCESS",
        OR: [{ gatewayId: plinkId }, { metadata: { contains: plinkId } }],
      },
    });
    if (!payment)
      return res
        .status(404)
        .json({ error: "Paid payment not found for this link" });

    // Travel payments are tagged by a travelInvoiceId in metadata and have a
    // NULL Payment.invoiceId so the generic reconciler can't mis-fire. For those
    // we render the real Travel Invoice PDF (the same renderer the operator uses)
    // because a one-line receipt is not useful for a travel customer.
    let meta = {};
    try {
      meta = JSON.parse(payment.metadata || "{}");
    } catch (_) {}

    // TMC instalment payment receipt — renders a simple payment confirmation PDF
    // for the parent/guardian who paid via the instalment payment link.
    if (meta.kind === "tmc-instalment" && meta.instalmentId) {
      const instalmentId = Number(meta.instalmentId);
      const instalment = Number.isFinite(instalmentId)
        ? await prisma.tripInstalmentPayment.findFirst({
            where: { id: instalmentId },
          })
        : null;
      const trip = instalment
        ? await prisma.tmcTrip.findFirst({
            where: { id: instalment.tripId },
            select: { tripCode: true, destination: true, departDate: true },
          })
        : null;
      const participant = instalment
        ? await prisma.tripParticipant.findFirst({
            where: { id: instalment.participantId },
            select: { fullName: true, parentName: true },
          })
        : null;
      const tenant = await prisma.tenant.findUnique({
        where: { id: payment.tenantId },
        select: { name: true },
      });

      const doc = new PDFDocument({ size: "A4", margin: 50 });
      applyRupeeCapableFonts(doc);
      const filename = `instalment-receipt-${instalmentId}.pdf`;
      res.setHeader("Content-Type", "application/pdf");
      res.setHeader(
        "Content-Disposition",
        `attachment; filename="${filename}"`,
      );
      doc.pipe(res);

      const tenantName = tenant?.name || "Travel Stall";
      doc.fontSize(22).font("Helvetica-Bold").text(tenantName, 50, 50);
      doc
        .fontSize(11)
        .font("Helvetica")
        .fillColor("#666")
        .text("Payment Receipt", 50, 78);
      doc.moveTo(50, 95).lineTo(545, 95).strokeColor("#e0e0e0").stroke();

      doc
        .fillColor("#000")
        .fontSize(12)
        .font("Helvetica-Bold")
        .text("Instalment Payment", 50, 110);
      doc.font("Helvetica").fontSize(11).fillColor("#333");
      if (participant?.fullName)
        doc.text(`Student: ${participant.fullName}`, 50, 130);
      if (participant?.parentName)
        doc.text(`Parent / Guardian: ${participant.parentName}`, 50, 148);
      if (trip?.tripCode)
        doc.text(
          `Trip: ${trip.tripCode}${trip.destination ? " — " + trip.destination : ""}`,
          50,
          166,
        );
      if (instalment) {
        const due = instalment.dueDate
          ? new Date(instalment.dueDate).toLocaleDateString("en-IN")
          : "—";
        doc.text(
          `Instalment #${instalment.instalmentIndex + 1}  (Due: ${due})`,
          50,
          184,
        );
      }

      doc.moveTo(50, 210).lineTo(545, 210).strokeColor("#e0e0e0").stroke();
      doc
        .fontSize(13)
        .font("Helvetica-Bold")
        .fillColor("#000")
        .text("Amount Paid", 50, 220);
      const amtStr = `INR ${Number(payment.amount || 0).toLocaleString("en-IN", { minimumFractionDigits: 2 })}`;
      doc.fontSize(20).text(amtStr, 50, 240);

      const paidOn = payment.paidAt
        ? new Date(payment.paidAt).toLocaleString("en-IN")
        : new Date().toLocaleString("en-IN");
      doc
        .fontSize(10)
        .font("Helvetica")
        .fillColor("#666")
        .text(`Paid on: ${paidOn}`, 50, 270);
      doc.text(`Payment ID: ${plinkId}`, 50, 285);
      doc.text(
        "This is a computer-generated receipt and does not require a signature.",
        50,
        320,
      );

      doc.end();
      return;
    }

    const travelInvoiceId = Number(meta.travelInvoiceId);

    if (Number.isFinite(travelInvoiceId)) {
      const travelInv = await prisma.travelInvoice.findFirst({
        where: { id: travelInvoiceId },
      });
      if (!travelInv) {
        return res
          .status(404)
          .json({ error: "Invoice not found for this payment" });
      }

      const [lines, contact, tenant, paidAgg, tripPaymentPlan] = await Promise.all([
        prisma.travelInvoiceLine.findMany({
          where: { invoiceId: travelInv.id, tenantId: travelInv.tenantId },
          orderBy: [{ sortOrder: "asc" }, { id: "asc" }],
        }),
        travelInv.contactId
          ? prisma.contact
              .findFirst({
                where: {
                  id: travelInv.contactId,
                  tenantId: travelInv.tenantId,
                },
                select: { name: true, email: true, phone: true },
              })
              .catch(() => null)
          : null,
        prisma.tenant
          .findUnique({ where: { id: travelInv.tenantId } })
          .catch(() => null),
        prisma.payment
          .aggregate({
            where: {
              tenantId: travelInv.tenantId,
              status: "SUCCESS",
              OR: [
                { invoiceId: travelInv.id },
                { metadata: { contains: `"travelInvoiceId":${travelInv.id}` } },
              ],
            },
            _sum: { amount: true },
          })
          .catch(() => ({ _sum: { amount: 0 } })),
        travelInv.tripId
          ? prisma.tripPaymentPlan.findUnique({ where: { tripId: travelInv.tripId }, select: { gstRate: true } }).catch(() => null)
          : null,
      ]);

      const totalPaid = Number(paidAgg._sum.amount || 0);
      const totalDue = Number(travelInv.totalAmount || 0);
      const isFullyPaid = totalDue > 0 && totalPaid >= totalDue;

      // If the invoice has no line items (e.g. a manually-entered total), show
      // the payable amount as a single line so the PDF doesn't look empty.
      const pdfLines = lines.length
        ? lines
        : totalDue > 0
          ? [
              {
                id: 0,
                invoiceId: travelInv.id,
                tenantId: travelInv.tenantId,
                lineType: "other",
                description: "Invoice amount",
                quantity: 1,
                unitPrice: travelInv.totalAmount,
                amount: travelInv.totalAmount,
                currency: travelInv.currency || "INR",
                sortOrder: 0,
                gstPercent: 0,
              },
            ]
          : lines;

      const pdfBuffer = await pdfRenderer.generateTravelInvoicePdf({
        invoice: {
          ...travelInv,
          status: isFullyPaid ? "Paid" : travelInv.status,
          amountPaid: totalPaid,
          totalPaid,
          balanceDue: Math.max(0, totalDue - totalPaid),
          tripPaymentPlan,
          contactName: contact?.name || null,
          contactEmail: contact?.email || null,
          contactPhone: contact?.phone || null,
        },
        lines: pdfLines,
        tenant,
      });

      const filename = `${travelInv.invoiceNum || "TINV-" + travelInv.id}.pdf`;
      res.setHeader("Content-Type", "application/pdf");
      res.setHeader(
        "Content-Disposition",
        `attachment; filename="${filename}"`,
      );
      return res.status(200).end(pdfBuffer);
    }

    // Generic CRM / wellness invoice receipt.
    const invoice = payment.invoiceId
      ? await prisma.invoice.findFirst({
          where: { id: payment.invoiceId },
          include: { contact: true },
        })
      : null;

    // Last-resort fallback: build a minimal receipt from the payment record.
    const receiptInvoice = invoice || {
      id: payment.id,
      invoiceNum: `PAY-${payment.id}`,
      issuedDate: payment.createdAt || payment.paidAt || new Date(),
      amount: payment.amount,
      contact: payment.contactId
        ? await prisma.contact
            .findFirst({
              where: { id: payment.contactId },
              select: { name: true, email: true },
            })
            .catch(() => null)
        : null,
    };

    const tenant = await prisma.tenant.findUnique({
      where: { id: payment.tenantId },
      select: {
        name: true,
        vertical: true,
        defaultCurrency: true,
        locale: true,
        logoUrl: true,
        brandColor: true,
        themeColor: true,
        ownerEmail: true,
        gstStateCode: true,
      },
    });
    const currency = tenant?.defaultCurrency || "INR";
    const locale = tenant?.locale || undefined;
    const tenantName = tenant?.name || "Your Company";

    // Generic CRM plot payments render a real property invoice using the
    // booking, plot, buyer, branding and payment records. Other Generic CRM
    // receipts keep the legacy fallback below; Wellness and Travel never enter
    // this branch.
    const plotBookingId = Number(meta.plotBookingId);
    if (
      (tenant?.vertical || "generic") === "generic"
      && meta.kind === "plot-booking-payment"
      && Number.isInteger(plotBookingId)
      && plotBookingId > 0
    ) {
      const booking = await prisma.plotBooking.findFirst({
        where: { id: plotBookingId, tenantId: payment.tenantId },
        select: {
          id: true,
          bookingNumber: true,
          plotSiteId: true,
          totalAmount: true,
          amountPaid: true,
          balance: true,
          paymentStatus: true,
          reservedAt: true,
          createdAt: true,
        },
      });
      const plot = booking
        ? await prisma.plotSite.findFirst({
            where: { id: booking.plotSiteId, tenantId: payment.tenantId },
            select: {
              id: true,
              name: true,
              plotNumber: true,
              block: true,
              referenceCode: true,
              address: true,
              area: true,
              areaUnit: true,
              price: true,
              pickupLocation: { select: { name: true } },
            },
          })
        : null;
      if (booking && plot) {
        const context = await loadInvoiceBrandContext(payment.tenantId, tenant);
        const settingMap = new Map(context.settings.map((row) => [row.key, row.value]));
        const configuredTaxRate = Number(settingMap.get("invoice.taxRate") || settingMap.get("tax.rate") || 0);
        const taxRate = Number.isFinite(configuredTaxRate) && configuredTaxRate >= 0 ? configuredTaxRate : 0;
        const totalAmount = Number(booking.totalAmount || receiptInvoice.amount || plot.price || 0);
        const amountPaid = Number(booking.amountPaid || receiptInvoice.amountPaid || payment.amount || 0);
        const balanceDue = Math.max(0, Number(booking.balance ?? receiptInvoice.balance ?? (totalAmount - amountPaid)));
        const dueAt = receiptInvoice.dueDate ? new Date(receiptInvoice.dueDate) : null;
        const paymentStatus = balanceDue <= 0
          ? "Paid"
          : amountPaid > 0
            ? "Partial"
            : dueAt && !Number.isNaN(dueAt.getTime()) && dueAt < new Date()
              ? "Overdue"
              : "Pending";
        const storedTaxTotal = Number(receiptInvoice.taxAmount);
        // Plot prices are stored as the final payable amount. When the tenant
        // configures a GST rate but the legacy invoice has no persisted tax
        // split, derive GST inclusively so the PDF remains mathematically
        // consistent: subtotal + GST = the unchanged booking total.
        const taxTotal = Number.isFinite(storedTaxTotal) && storedTaxTotal > 0
          ? storedTaxTotal
          : taxRate > 0
            ? Math.round(((totalAmount * taxRate) / (100 + taxRate)) * 100) / 100
            : 0;
        const subtotal = Math.max(0, Math.round((totalAmount - taxTotal) * 100) / 100);
        const buyerState = receiptInvoice.contact?.billingStateCode || receiptInvoice.contact?.stateCode || null;
        const isInterstate = Boolean(buyerState && tenant.gstStateCode && buyerState !== tenant.gstStateCode);
        const cgst = isInterstate ? 0 : taxTotal / 2;
        const sgst = isInterstate ? 0 : taxTotal / 2;
        const igst = isInterstate ? taxTotal : 0;
        const plotInvoice = {
          ...receiptInvoice,
          amount: totalAmount,
          amountPaid,
          balance: balanceDue,
          status: paymentStatus.toUpperCase(),
          purchaseDate: booking.reservedAt || booking.createdAt,
          customerName: receiptInvoice.customerName || receiptInvoice.contact?.name,
          customerEmail: receiptInvoice.customerEmail || receiptInvoice.contact?.email,
          customerPhone: receiptInvoice.customerPhone || receiptInvoice.contact?.phone,
          billingAddress: receiptInvoice.billingAddress || receiptInvoice.customerAddress,
          plotDetails: {
            productName: plot.name,
            name: plot.name,
            plotNumber: plot.plotNumber,
            siteName: plot.pickupLocation?.name || plot.referenceCode || plot.block,
            projectName: plot.pickupLocation?.name || null,
            propertyAddress: plot.address,
            address: plot.address,
            size: plot.area,
            unit: plot.areaUnit,
            quantity: 1,
            unitPrice: subtotal,
            subtotal,
            totalPrice: totalAmount,
            bookingNumber: booking.bookingNumber,
            referenceCode: plot.referenceCode,
            purchaseDate: booking.reservedAt || booking.createdAt,
          },
          taxDetails: {
            taxType: "GST",
            taxRate,
            cgst,
            sgst,
            igst,
            totalTax: taxTotal,
          },
          paymentDetails: {
            status: paymentStatus,
            method: meta.method || meta.mode || payment.gateway,
            amountPaid,
            transactionId: meta.razorpayPaymentId || payment.gatewayId || plinkId,
            paymentDate: payment.paidAt || payment.createdAt,
            balanceDue,
          },
        };
        const pdfBuffer = await pdfRenderer.renderGenericPlotInvoicePdf(
          plotInvoice,
          receiptInvoice.contact,
          context.clinic,
          {
            tenant,
            settings: context.settings,
            logoBuffer: context.logoBuffer,
            currency: receiptInvoice.currency || currency,
            locale,
          },
        );
        const filename = `${receiptInvoice.invoiceNum || booking.bookingNumber || `PLOT-${booking.id}`}.pdf`;
        res.setHeader("Content-Type", "application/pdf");
        res.setHeader("Content-Disposition", `inline; filename="${filename}"`);
        return res.status(200).end(pdfBuffer);
      }
    }

    const doc = new PDFDocument({ size: "A4", margin: 50 });
    applyRupeeCapableFonts(doc); // ₹ glyph fix
    const filename = `${receiptInvoice.invoiceNum || "INV-" + receiptInvoice.id}-receipt.pdf`;
    res.setHeader("Content-Type", "application/pdf");
    res.setHeader("Content-Disposition", `attachment; filename="${filename}"`);
    doc.on("error", (err) => {
      console.error("[PublicReceipt] PDF stream error:", err);
      try {
        res.end();
      } catch (_) {}
    });
    doc.pipe(res);

    // Header
    doc.fontSize(24).font("Helvetica-Bold").text(tenantName, 50, 50);
    doc
      .fontSize(10)
      .font("Helvetica")
      .fillColor("#666666")
      .text("Payment Receipt", 50, 80);

    // Invoice details
    doc
      .fillColor("#000000")
      .fontSize(14)
      .font("Helvetica-Bold")
      .text(`Invoice: ${receiptInvoice.invoiceNum || "N/A"}`, 50, 130);
    doc.fontSize(10).font("Helvetica").fillColor("#333333");
    doc.text(`Status: PAID`, 50, 155);
    doc.text(
      `Issue Date: ${new Date(receiptInvoice.issuedDate).toLocaleDateString()}`,
      50,
      172,
    );
    doc.text(
      `Paid On: ${new Date(payment.paidAt || Date.now()).toLocaleDateString()}`,
      50,
      189,
    );

    // Contact
    doc
      .fontSize(12)
      .font("Helvetica-Bold")
      .fillColor("#000000")
      .text("Bill To:", 50, 225);
    doc
      .fontSize(10)
      .font("Helvetica")
      .fillColor("#333333")
      .text(receiptInvoice.contact?.name || "Customer", 50, 245)
      .text(receiptInvoice.contact?.email || "", 50, 260);

    doc.moveTo(50, 300).lineTo(545, 300).strokeColor("#cccccc").stroke();

    // Amount table
    doc.fillColor("#ffffff").rect(50, 315, 495, 30).fill("#10b981");
    doc
      .fillColor("#ffffff")
      .fontSize(10)
      .font("Helvetica-Bold")
      .text("Description", 60, 323)
      .text("Amount", 450, 323, { width: 85, align: "right" });

    doc
      .fillColor("#333333")
      .font("Helvetica")
      .fontSize(10)
      .text("Invoice Charge", 60, 360)
      .text(formatMoney(receiptInvoice.amount, currency, locale), 450, 360, {
        width: 85,
        align: "right",
      });

    doc.moveTo(50, 390).lineTo(545, 390).strokeColor("#cccccc").stroke();
    doc
      .font("Helvetica-Bold")
      .fontSize(12)
      .fillColor("#000000")
      .text("Total Paid:", 350, 405)
      .text(formatMoney(receiptInvoice.amount, currency, locale), 450, 405, {
        width: 85,
        align: "right",
      });

    doc
      .fontSize(8)
      .font("Helvetica")
      .fillColor("#999999")
      .text("Thank you for your payment.", 50, 750, { align: "center" });

    doc.end();
  } catch (err) {
    console.error("[PublicReceipt] error:", err);
    if (res.headersSent) {
      try {
        res.end();
      } catch (_) {}
    } else res.status(500).json({ error: "Failed to generate receipt" });
  }
});

router.get("/:id/pdf", verifyToken, async (req, res) => {
  try {
    const isWellnessInvoice = req.user?.vertical === "wellness";
    let invoice = await prisma.invoice.findFirst({
      where: { id: parseInt(req.params.id), tenantId: req.user.tenantId },
      include: {
        contact: true,
        deal: true,
        ...(isWellnessInvoice
          ? {
              visit: {
                select: {
                  visitDate: true,
                  amountCharged: true,
                  couponBreakdown: true,
                  service: { select: { name: true } },
                },
              },
            }
          : {}),
      },
    });
    if (!invoice) return res.status(404).json({ error: "Invoice not found" });
    if (isWellnessInvoice) {
      [invoice] = await hydrateWellnessInvoiceRows(
        [invoice],
        req.user.tenantId,
      );
    } else {
      [invoice] = await hydrateGenericPlotInvoiceRows(
        [invoice],
        req.user.tenantId,
        { detailed: true },
      );
    }

    // The issued invoice's currency stays fixed even when the tenant changes
    // its reporting currency later.
    const tenant = await prisma.tenant.findUnique({
      where: { id: req.user.tenantId },
      select: {
        vertical: true,
        defaultCurrency: true,
        locale: true,
        name: true,
        logoUrl: true,
        brandColor: true,
        themeColor: true,
        ownerEmail: true,
        gstStateCode: true,
      },
    });
    const currency = invoice.currency || tenant?.defaultCurrency || "USD";
    const locale = tenant?.locale || undefined;

    // Keep the corporate and wellness documents separate. Both receive the
    // same dynamic tenant branding context, but wellness invoices retain their
    // clinical layout while generic/travel legacy invoices use the corporate
    // invoice layout. Travel's dedicated /api/travel/invoices/:id/pdf route is
    // unchanged.
    const context = await loadInvoiceBrandContext(
      req.user.tenantId,
      tenant,
    );
    let renderInvoicePdf = isWellnessInvoice
      ? pdfRenderer.renderProfessionalWellnessInvoicePdf
      : pdfRenderer.renderProfessionalInvoicePdf;
    if (!isWellnessInvoice && isGenericRequest(req) && invoice.plotDetails) {
      // Only property invoices use this single-property layout. Standard
      // invoices retain every stored product/service line in the corporate PDF.
      const baseDetails = invoice.plotDetails;
      const successfulPayments = prisma.payment?.findMany
        ? await prisma.payment.findMany({
            where: {
              tenantId: req.user.tenantId,
              invoiceId: invoice.id,
              status: "SUCCESS",
            },
            orderBy: [{ paidAt: "desc" }, { createdAt: "desc" }],
            select: {
              amount: true,
              gateway: true,
              gatewayId: true,
              paidAt: true,
              createdAt: true,
              metadata: true,
            },
          })
        : [];
      const latestPayment = successfulPayments[0] || null;
      const recordedPaid = invoice.amountPaid == null || invoice.amountPaid === ""
        ? NaN
        : Number(invoice.amountPaid);
      const storedStatus = String(invoice.status || "").toUpperCase();
      const amountPaid = storedStatus === "PAID" ? Number(invoice.amount || 0) : Number.isFinite(recordedPaid)
        ? recordedPaid
        : successfulPayments.reduce((sum, row) => sum + Number(row.amount || 0), 0);
      const totalAmount = Number(invoice.amount || baseDetails.totalPrice || 0);
      const recordedBalance = invoice.balance == null || invoice.balance === ""
        ? NaN
        : Number(invoice.balance);
      const balanceDue = storedStatus === "PAID" ? 0 : Number.isFinite(recordedBalance)
        ? Math.max(0, recordedBalance)
        : Math.max(0, totalAmount - amountPaid);
      const dueAt = invoice.dueDate ? new Date(invoice.dueDate) : null;
      const terminalStatus = { VOIDED: "Voided", REFUNDED: "Refunded", CREDIT_NOTE: "Credit_note" }[storedStatus];
      const paymentStatus = terminalStatus || (balanceDue <= 0
        ? "Paid"
        : amountPaid > 0
          ? "Partial"
          : dueAt && !Number.isNaN(dueAt.getTime()) && dueAt < new Date()
            ? "Overdue"
            : "Pending");
      let paymentMetadata = {};
      try { paymentMetadata = JSON.parse(latestPayment?.metadata || "{}"); } catch (_error) {}
      const settingMap = new Map(context.settings.map((row) => [row.key, row.value]));
      const configuredTaxRate = Number(settingMap.get("invoice.taxRate") || settingMap.get("tax.rate") || 0);
      const taxRate = Number.isFinite(configuredTaxRate) && configuredTaxRate >= 0 ? configuredTaxRate : 0;
      const storedTaxTotal = Number(invoice.taxAmount);
      const taxTotal = Number.isFinite(storedTaxTotal) && storedTaxTotal > 0
        ? storedTaxTotal
        : taxRate > 0
          ? Math.round(((totalAmount * taxRate) / (100 + taxRate)) * 100) / 100
          : 0;
      const subtotal = Math.max(0, Math.round((totalAmount - taxTotal) * 100) / 100);
      const buyerState = invoice.contact?.billingStateCode || invoice.contact?.stateCode || null;
      const isInterstate = Boolean(buyerState && tenant.gstStateCode && buyerState !== tenant.gstStateCode);
      invoice = {
        ...invoice,
        status: paymentStatus.toUpperCase(),
        amountPaid,
        balance: balanceDue,
        purchaseDate: baseDetails.purchaseDate || invoice.issuedDate,
        plotDetails: {
          ...baseDetails,
          unitPrice: subtotal / (Number(baseDetails.quantity) > 0 ? Number(baseDetails.quantity) : 1),
          subtotal,
          totalPrice: totalAmount,
        },
        taxDetails: {
          taxType: "GST",
          taxRate,
          cgst: isInterstate ? 0 : taxTotal / 2,
          sgst: isInterstate ? 0 : taxTotal / 2,
          igst: isInterstate ? taxTotal : 0,
          totalTax: taxTotal,
        },
        paymentDetails: {
          status: paymentStatus,
          method: invoice.paymentMode || paymentMetadata.method || paymentMetadata.mode || latestPayment?.gateway,
          amountPaid,
          transactionId: paymentMetadata.razorpayPaymentId || latestPayment?.gatewayId,
          paymentDate: latestPayment?.paidAt || latestPayment?.createdAt || invoice.paidAt,
          balanceDue,
        },
      };
      renderInvoicePdf = pdfRenderer.renderGenericPlotInvoicePdf;
    }
    const buf = await renderInvoicePdf(
      invoice,
      invoice.contact,
      context.clinic,
      {
        tenant,
        settings: context.settings,
        logoBuffer: context.logoBuffer,
        currency,
        locale,
      },
    );
    const filename = `${invoice.invoiceNum || "INV-" + invoice.id}.pdf`;
    res.setHeader("Content-Type", "application/pdf");
    res.setHeader(
      "Content-Disposition",
      `attachment; filename="${filename}"`,
    );
    res.setHeader("Content-Length", buf.length);
    return res.send(buf);

  } catch (err) {
    console.error("[PDF Generation Error]:", err);
    if (res.headersSent) {
      try {
        res.end();
      } catch (_) {
        /* already destroyed */
      }
    } else {
      res
        .status(500)
        .json({ error: err?.message || "Failed to generate invoice PDF" });
    }
  }
});

// Set invoice as recurring
router.put("/:id/recurring", verifyToken, async (req, res) => {
  try {
    const { isRecurring, recurFrequency } = req.body;
    const invoice = await prisma.invoice.findFirst({
      where: { id: parseInt(req.params.id), tenantId: req.user.tenantId },
    });
    if (!invoice) return res.status(404).json({ error: "Invoice not found" });

    const nextDate = isRecurring ? new Date() : null;
    if (nextDate && recurFrequency) {
      switch (recurFrequency) {
        case "monthly":
          nextDate.setMonth(nextDate.getMonth() + 1);
          break;
        case "quarterly":
          nextDate.setMonth(nextDate.getMonth() + 3);
          break;
        case "yearly":
          nextDate.setFullYear(nextDate.getFullYear() + 1);
          break;
      }
    }

    const updated = await prisma.invoice.update({
      where: { id: invoice.id },
      data: {
        isRecurring: !!isRecurring,
        recurFrequency: recurFrequency || null,
        nextRecurDate: nextDate,
      },
      include: { contact: true },
    });
    res.json(updated);
  } catch (_err) {
    res.status(500).json({ error: "Failed to update recurring status" });
  }
});

// Soft-void: status flips to VOIDED, row + audit trail preserved.
// This is what the UI's "Void" button calls.
async function voidInvoiceHandler(req, res) {
  try {
    const existing = await prisma.invoice.findFirst({
      where: { id: parseInt(req.params.id), tenantId: req.user.tenantId },
    });
    if (!existing) return res.status(404).json({ error: "Invoice not found" });
    if (existing.status === "VOIDED")
      return res.json({ ...existing, idempotent: true });
    const reason = sanitizeText(
      typeof req.body?.reason === "string" ? req.body.reason : "",
    ).trim();
    if (reason.length < 5 || reason.length > 500)
      return res.status(400).json({
        error: "Void reason must be between 5 and 500 characters",
        code: "INVALID_VOID_REASON",
      });
    if (existing.status === "PAID") {
      let paidAt = existing.paidAt;
      if (!paidAt) {
        const latestSuccessfulPayment = await prisma.payment.findFirst({
          where: {
            invoiceId: existing.id,
            tenantId: req.user.tenantId,
            status: "SUCCESS",
          },
          orderBy: [{ paidAt: "desc" }, { createdAt: "desc" }],
          select: { paidAt: true, createdAt: true },
        });
        paidAt = latestSuccessfulPayment?.paidAt || latestSuccessfulPayment?.createdAt;
      }
      const paidAtMs = paidAt ? new Date(paidAt).getTime() : NaN;
      const now = Date.now();
      if (!Number.isFinite(paidAtMs) || paidAtMs > now) {
        return res.status(409).json({
          error: "The payment time could not be verified, so this paid invoice cannot be voided.",
          code: "INVOICE_VOID_WINDOW_UNAVAILABLE",
        });
      }
      if (now - paidAtMs > PAID_INVOICE_VOID_WINDOW_MS) {
        return res.status(409).json({
          error: "Paid invoices can only be voided within 5 days of payment. Use the refund workflow instead.",
          code: "INVOICE_VOID_WINDOW_EXPIRED",
        });
      }
    }
    const invoice = await prisma.invoice.update({
      where: { id: existing.id },
      data: { status: "VOIDED" },
      include: { contact: true, deal: true },
    });
    // #179: keep the required void reason in the audit trail.
    await writeAudit(
      "Invoice",
      "VOID",
      invoice.id,
      req.user?.userId || null,
      req.user.tenantId,
      {
        invoiceNum: invoice.invoiceNum,
        amount: invoice.amount,
        reason,
        via: req.method,
      },
    );
    // PRD Gap §13 wave-6a — emit invoice.voided so downstream automations
    // (write-off analytics, AR adjustments, accounting sync) can react.
    try {
      require("../lib/eventBus").emitEvent(
        "invoice.voided",
        {
          invoiceId: invoice.id,
          invoiceNum: invoice.invoiceNum,
          amount: invoice.amount,
          contactId: invoice.contactId,
          dealId: invoice.dealId,
          reason,
          via: req.method,
          status: invoice.status,
        },
        req.user.tenantId,
        req.io,
      );
    } catch (_e) {}
    res.json(invoice);
  } catch (_err) {
    res.status(500).json({ error: "Failed to void invoice" });
  }
}
router.put(
  "/:id/void",
  verifyToken,
  invoiceVoidPermission,
  voidInvoiceHandler,
);
// #193: POST alias so callers that follow REST conventions (POST for actions) work.
router.post(
  "/:id/void",
  verifyToken,
  invoiceVoidPermission,
  voidInvoiceHandler,
);

// Generate a hosted Razorpay Payment Link for an invoice using the tenant's
// own BYOK keys. Returns { url, gateway } the admin can copy and share.
router.post(
  "/:id/payment-link",
  verifyToken,
  invoiceUpdateGate,
  async (req, res) => {
    const { createInvoicePaymentLink } = require("../lib/paymentLink");
    try {
      const tenantId = req.user.tenantId;
      const [invoice, tenant] = await Promise.all([
        prisma.invoice.findFirst({
          where: { id: parseInt(req.params.id), tenantId },
          include: {
            contact: { select: { name: true, email: true, phone: true } },
          },
        }),
        prisma.tenant.findUnique({
          where: { id: tenantId },
          select: { name: true },
        }),
      ]);
      if (!invoice) return res.status(404).json({ error: "Invoice not found" });
      if (invoice.status === "PAID")
        return res.status(400).json({ error: "Invoice is already paid" });
      if (invoice.status === "VOIDED")
        return res
          .status(400)
          .json({ error: "Cannot generate a link for a voided invoice" });

      const frontendBase = getFrontendUrlFromRequest(req);
      const result = await createInvoicePaymentLink({
        tenantId,
        invoice: {
          id: invoice.id,
          invoiceNum: invoice.invoiceNum,
          amount: invoice.amount,
        },
        contact: invoice.contact || undefined,
        currency: invoice.currency || "INR",
        gatewayPref: "razorpay",
        tenantName: tenant?.name || undefined,
        baseUrl: frontendBase,
      });

      if (result.error)
        return res.status(502).json({ error: result.error, code: result.code });
      res.json({ url: result.url, gateway: result.gateway });
    } catch (err) {
      console.error("[billing] payment-link error:", err.message);
      res.status(500).json({ error: "Failed to generate payment link" });
    }
  },
);

// #193: refund a PAID invoice. Status flips to REFUNDED; original paidAt
// preserved so we still know when money came in. Partial refunds are not
// supported here yet — for partial reversals issue a credit-note instead.
router.post(
  "/:id/refund",
  verifyToken,
  invoiceRefundGate,
  async (req, res) => {
    try {
      const existing = await prisma.invoice.findFirst({
        where: { id: parseInt(req.params.id), tenantId: req.user.tenantId },
      });
      if (!existing)
        return res.status(404).json({ error: "Invoice not found" });
      if (existing.status !== "PAID") {
        return res.status(400).json({
          error: "Only PAID invoices can be refunded",
          code: "INVOICE_NOT_PAID",
        });
      }
      const invoice = await prisma.invoice.update({
        where: { id: existing.id },
        data: { status: "REFUNDED" },
        include: { contact: true, deal: true },
      });
      // #179: audit refund. Original paidAt is preserved on the row, so we don't
      // duplicate it here — caller can read it from the invoice row directly.
      await writeAudit(
        "Invoice",
        "REFUND",
        invoice.id,
        req.user.userId,
        req.user.tenantId,
        {
          invoiceNum: invoice.invoiceNum,
          amount: invoice.amount,
          reason: req.body?.reason || null,
        },
      );
      // PRD Gap §13 wave-6a — emit invoice.refunded so downstream automations
      // (refund-rate KPIs, accounting reversal sync, NPS dampening) can react.
      try {
        require("../lib/eventBus").emitEvent(
          "invoice.refunded",
          {
            invoiceId: invoice.id,
            invoiceNum: invoice.invoiceNum,
            amount: invoice.amount,
            contactId: invoice.contactId,
            dealId: invoice.dealId,
            reason: req.body?.reason || null,
            status: invoice.status,
          },
          req.user.tenantId,
          req.io,
        );
      } catch (_e) {}
      res.json(invoice);
    } catch (err) {
      console.error("[billing] refund error:", err);
      res.status(500).json({ error: "Failed to refund invoice" });
    }
  },
);

// #193: GST-compliant credit note — creates a NEW invoice with a negative
// amount, linked back to the original via parentInvoiceId. The original row
// is left as-is (PAID stays PAID), the credit note carries its own CN- number
// and shows up alongside the original in the ledger.
router.post(
  "/:id/credit-note",
  verifyToken,
  invoiceUpdateGate,
  async (req, res) => {
    try {
      const original = await prisma.invoice.findFirst({
        where: { id: parseInt(req.params.id), tenantId: req.user.tenantId },
      });
      if (!original)
        return res.status(404).json({ error: "Invoice not found" });
      if (original.status === "VOIDED")
        return res.status(400).json({
          error: "Cannot issue credit note against a voided invoice",
          code: "INVOICE_VOIDED",
        });

      const requestedAmount =
        req.body.amount !== undefined
          ? Number(req.body.amount)
          : Number(original.amount);
      if (!Number.isFinite(requestedAmount) || requestedAmount <= 0) {
        return res.status(400).json({
          error: "credit-note amount must be greater than 0",
          code: "INVALID_AMOUNT",
        });
      }
      if (requestedAmount > Number(original.amount) + 1e-9) {
        return res.status(400).json({
          error: "credit-note amount cannot exceed the original invoice amount",
          code: "AMOUNT_EXCEEDS_ORIGINAL",
        });
      }
      const cnAmount = -1 * (Math.round(requestedAmount * 100) / 100);
      const cnNum = `CN-${crypto.randomBytes(3).toString("hex").toUpperCase()}`;

      const creditNote = await prisma.invoice.create({
        data: {
          invoiceNum: cnNum,
          amount: cnAmount,
          dueDate: original.dueDate,
          contactId: original.contactId,
          dealId: original.dealId,
          parentInvoiceId: original.id,
          status: "CREDIT_NOTE",
          tenantId: req.user.tenantId,
        },
        include: { contact: true, deal: true },
      });
      // #179: audit credit note issuance. Two-sided trail — the original gets a
      // CREDIT_NOTE_ISSUED row pointing forward; the new credit-note row gets a
      // CREATE row with via=credit-note so it's clearly distinguished from a
      // standard manual invoice.
      await writeAudit(
        "Invoice",
        "CREDIT_NOTE_ISSUED",
        original.id,
        req.user.userId,
        req.user.tenantId,
        {
          creditNoteId: creditNote.id,
          creditNoteNum: creditNote.invoiceNum,
          amount: cnAmount,
          reason: req.body.reason || null,
        },
      );
      await writeAudit(
        "Invoice",
        "CREATE",
        creditNote.id,
        req.user.userId,
        req.user.tenantId,
        {
          invoiceNum: creditNote.invoiceNum,
          amount: cnAmount,
          parentInvoiceId: original.id,
          via: "credit-note",
        },
      );
      res.status(201).json({
        creditNote,
        originalInvoiceId: original.id,
        reason: req.body.reason || null,
      });
    } catch (err) {
      console.error("[billing] credit-note error:", err);
      res.status(500).json({ error: "Failed to issue credit note" });
    }
  },
);

// #122 reopen: DELETE was a hard delete that destroyed billing records. Now
// it's a soft-void — same code path as PUT/POST /:id/void. The verb stays
// for backwards-compat with any old client, but the data is preserved.
router.delete("/:id", verifyToken, invoiceVoidPermission, voidInvoiceHandler);

// ─── POST /recurring/run ─────────────────────────────────────────
// G-9: Manual trigger for the recurring-invoice cron engine. Mirrors
// POST /api/forecasting/snapshot/run + /api/wellness/ops/run.
// Drives cron/recurringInvoiceEngine.processRecurringInvoices logic, but
// scoped to the requesting tenant only (the cron version is all-tenant).
// Reusing the engine's per-tenant body keeps cron + manual paths aligned
// on field semantics (nextRecurDate window, recurFrequency advancement,
// audit row write). Gated to ADMIN — generating an invoice is a
// money-mutating action.
//
// Returns { success, tenantId, processed, generated, errors } where
// `processed` is the count of due rows we walked, `generated` is the
// count of new Invoice rows created, and `errors` is any per-row
// failures (mirrors the engine's try/catch shape).
function addInterval(date, frequency) {
  const d = new Date(date);
  switch (frequency) {
    case "monthly":
      d.setMonth(d.getMonth() + 1);
      break;
    case "quarterly":
      d.setMonth(d.getMonth() + 3);
      break;
    case "yearly":
      d.setFullYear(d.getFullYear() + 1);
      break;
    default:
      d.setMonth(d.getMonth() + 1);
  }
  return d;
}

router.post(
  "/recurring/run",
  verifyToken,
  invoiceManageGate,
  async (req, res) => {
    try {
      const tenantId = req.user.tenantId;
      const now = new Date();
      // Mirror engine query but scoped to req.user.tenantId. Engine excludes
      // status='VOID'; we follow that contract so paused/voided templates
      // never re-generate. (Engine uses 'VOID' literal — schema supports
      // 'VOIDED' as a synonym in /void route; we accept either by excluding
      // BOTH so any state that the void route writes is honoured.)
      const due = await prisma.invoice.findMany({
        where: {
          tenantId,
          isRecurring: true,
          status: { notIn: ["VOID", "VOIDED"] },
          nextRecurDate: { lte: now },
        },
        include: { contact: true },
      });

      let generated = 0;
      const errors = [];
      for (const inv of due) {
        try {
          const invNum = `INV-${crypto.randomBytes(3).toString("hex").toUpperCase()}`;
          const newDueDate = addInterval(now, inv.recurFrequency);
          await prisma.invoice.create({
            data: {
              invoiceNum: invNum,
              amount: inv.amount,
              status: "UNPAID",
              dueDate: newDueDate,
              contactId: inv.contactId,
              dealId: inv.dealId,
              parentInvoiceId: inv.id,
              tenantId,
            },
          });
          // Advance nextRecurDate by the recurrence interval. Mirror the
          // engine: advance OFF the existing nextRecurDate (not now), so
          // a missed-tick recovery still lands on the correct schedule.
          const nextDate = addInterval(inv.nextRecurDate, inv.recurFrequency);
          await prisma.invoice.update({
            where: { id: inv.id },
            data: { nextRecurDate: nextDate },
          });
          // Audit, mirroring the engine's write so the manual + cron paths
          // emit identical AuditLog rows.
          await prisma.auditLog
            .create({
              data: {
                action: "CREATE",
                entity: "Invoice",
                entityId: inv.id,
                details: JSON.stringify({
                  source: "Recurring",
                  parentInvoice: inv.invoiceNum,
                  newInvoice: invNum,
                  via: "manual",
                }),
                tenantId,
                userId: req.user.userId || null,
              },
            })
            .catch(() => {
              /* best-effort */
            });
          generated++;
        } catch (err) {
          errors.push({ id: inv.id, error: err.message });
        }
      }

      res.json({
        success: true,
        tenantId,
        processed: due.length,
        generated,
        errors,
      });
    } catch (err) {
      console.error("[billing/recurring/run]", err);
      res.status(500).json({
        error: "Failed to run recurring invoice engine",
        detail: err.message,
      });
    }
  },
);

module.exports = router;
