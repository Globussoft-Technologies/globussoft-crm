const express = require('express');
const PDFDocument = require('pdfkit');
const prisma = require('../lib/prisma');
const { verifyToken, verifyRole } = require('../middleware/auth');
const razorpayService = require('../services/razorpayService');
const { reconcileSubscriptions, fulfillSubscriptionOrder } = require('../lib/subscriptionFulfillment');
const { notifySubscriptionAdmins } = require('../lib/subscriptionAdminNotice');
const { formatMoney } = require('../utils/formatMoney');
const { filterDuplicatePlans } = require('../lib/subscriptionPlanCatalog');
const { resolveSubscriptionAccess } = require('../lib/subscriptionAccess');
// Shared rupee-glyph fix: registers the embedded Poppins family under the Helvetica
// names so the rupee sign renders as rupee instead of "AA1" (built-in WinAnsi gap).
const { applyRupeeCapableFonts } = require('../services/pdfRenderer');

const router = express.Router();

// Catalog editing (POST/PUT/DELETE plans) is platform-level - only the
// Globussoft owner (User.userType === 'OWNER', surfaces as req.user.isOwner)
// may change prices/features. Tenant ADMINs see /pricing and BUY plans, but
// cannot edit the catalog.
const requireOwner = (req, res, next) => {
  if (!req.user || !req.user.isOwner) {
    return res.status(403).json({
      error: "Catalog editing is restricted to the platform owner.",
      code: 'RBAC_DENIED',
    });
  }
  next();
};

// Subscription lifecycle states stored in Subscription.status:
//   ACTIVE    - the period currently being consumed (startDate <= now < endDate)
//   SCHEDULED - bought while another period was still running; queued to begin
//               when the prior period ends (startDate is in the future)
//   EXPIRED   - period fully elapsed
//   CANCELLED - cancelled by the admin
//
// Stacking model: when a user buys again while a paid period is still running
// (intentionally or by mistake), we DON'T overwrite or run two periods at once.
// The new period is queued to start the instant the current one ends, so two
// back-to-back one-month buys give two consecutive months, never overlapping.
//
// reconcileSubscriptions + fulfillSubscriptionOrder now live in
// lib/subscriptionFulfillment.js, shared with the /webhook/razorpay handler
// in routes/payments.js so a Subscription row is created exactly once
// whichever path (client callback or Razorpay webhook) reports the payment
// first. See that file for the state-machine/stacking-model comment.

// Minimal access state for every authenticated staff member. Billing details
// remain on the admin-only /status endpoint below.
router.get('/access', verifyToken, async (req, res) => {
  try {
    const access = await resolveSubscriptionAccess(req.user);
    if (!access) return res.status(401).json({ error: 'Subscription context missing' });
    return res.json({
      subscriptionStatus: access.subscriptionStatus,
      daysRemaining: access.daysRemaining,
    });
  } catch (err) {
    console.error('[subscriptions.get/access] Error:', err.message);
    return res.status(500).json({ error: 'Failed to fetch subscription access' });
  }
});

// Get current user's subscription status. ADMIN-only - the tenant admin is
// the one who buys + manages the subscription. Managers/staff don't see
// billing state.
router.get('/status', verifyToken, verifyRole(['ADMIN']), async (req, res) => {
  try {
    const { userId, tenantId } = req.user;

    if (!userId || !tenantId) {
      return res.status(401).json({ error: 'User context missing', received: { userId, tenantId } });
    }

    const user = await prisma.user.findUnique({
      where: { id: userId },
      select: {
        id: true,
        trialStartDate: true,
        trialEndsAt: true,
        subscriptionStatus: true
      }
    });

    if (!user) {
      return res.status(404).json({ error: 'User not found' });
    }

    // Settle the timeline on read: expire elapsed periods and promote the next
    // queued (SCHEDULED) period once its start arrives. This is what makes a
    // queued purchase "automatically apply" when the current period ends, with
    // no cron job required.
    await reconcileSubscriptions(userId, tenantId);

    // Get active subscription if exists
    const subscription = await prisma.subscription.findFirst({
      where: {
        userId,
        tenantId,
        status: 'ACTIVE'
      }
    });

    // Surface the next queued period (if the admin bought ahead) so the UI can
    // show "next plan starts on <startDate>".
    const upcoming = await prisma.subscription.findFirst({
      where: {
        userId,
        tenantId,
        status: 'SCHEDULED'
      },
      orderBy: { startDate: 'asc' }
    });

    const daysRemaining = user.trialEndsAt
      ? Math.ceil((new Date(user.trialEndsAt) - new Date()) / (1000 * 60 * 60 * 24))
      : 0;
    const resolvedSubscriptionStatus = subscription
      ? 'ACTIVE'
      : (user.subscriptionStatus === 'ACTIVE' ? 'EXPIRED' : user.subscriptionStatus);

    return res.json({
      subscriptionStatus: resolvedSubscriptionStatus,
      trialStartDate: user.trialStartDate,
      trialEndsAt: user.trialEndsAt,
      trialDaysRemaining: Math.max(0, daysRemaining),
      daysRemaining: Math.max(0, daysRemaining),
      subscription: subscription ? {
        id: subscription.id,
        planName: subscription.planName,
        status: subscription.status,
        startDate: subscription.startDate,
        endDate: subscription.endDate,
        renewalDate: subscription.renewalDate,
        amount: subscription.amount,
        currency: subscription.currency,
        billingIntervalDays: subscription.billingIntervalDays
      } : null,
      // The queued period waiting behind the active one (null if none). Begins
      // automatically the instant the active period's endDate passes.
      upcomingSubscription: upcoming ? {
        id: upcoming.id,
        planName: upcoming.planName,
        status: upcoming.status,
        startDate: upcoming.startDate,
        endDate: upcoming.endDate,
        renewalDate: upcoming.renewalDate,
        amount: upcoming.amount,
        currency: upcoming.currency,
        billingIntervalDays: upcoming.billingIntervalDays
      } : null
    });
  } catch (err) {
    console.error('[subscriptions.get/status] Error:', err.message, err.stack);
    res.status(500).json({ error: 'Failed to fetch subscription status', details: err.message });
  }
});

// Helper - formats a SubscriptionPlan row for the public catalog response.
// `pricing` is stored as a JSON string in MySQL Text; parse on read so the
// frontend doesn't have to. Anything missing falls back to the legacy
// `price`+`currency` columns (one canonical price), so plans seeded before
// the multi-currency upgrade still render.
function formatPlan(p) {
  let pricing = null;
  if (p.pricing) {
    try { pricing = JSON.parse(p.pricing); } catch { pricing = null; }
  }
  return {
    id: p.id,
    planKey: p.planKey,
    name: p.name,
    description: p.description,
    price: parseFloat(p.price),
    currency: p.currency,
    billingIntervalDays: p.billingIntervalDays,
    features: p.features ? (() => { try { return JSON.parse(p.features); } catch { return []; } })() : [],
    pricing,
    displayOrder: p.displayOrder ?? 0,
    popular: !!p.popular,
    accentColor: p.accentColor,
    cta: p.cta,
    featuresLabel: p.featuresLabel,
    isActive: p.isActive,
  };
}

// Public catalog - anonymous visitors hit this from the /pricing page.
// Auth is intentionally NOT required here; the server.js global guard
// has a method-aware exception (GET /subscriptions/plans only).
// Admin CRUD endpoints below stay gated.
router.get('/plans', async (req, res) => {
  try {
    const plans = await prisma.subscriptionPlan.findMany({
      where: { isActive: true },
      orderBy: [{ displayOrder: 'asc' }, { price: 'asc' }],
      take: 200,
    });
    res.json(filterDuplicatePlans(plans).map(formatPlan));
  } catch (err) {
    console.error('[subscriptions.get/plans]', err);
    res.status(500).json({ error: 'Failed to fetch plans' });
  }
});

// Owner-only: list ALL plans including inactive, for the Manage Plans UI.
router.get('/plans/admin', verifyToken, requireOwner, async (req, res) => {
  try {
    const plans = await prisma.subscriptionPlan.findMany({
      orderBy: [{ displayOrder: 'asc' }, { price: 'asc' }],
      take: 200,
    });
    res.json(plans.map(formatPlan));
  } catch (err) {
    console.error('[subscriptions.get/plans/admin]', err);
    res.status(500).json({ error: 'Failed to fetch plans' });
  }
});

// Owner-only: create a new plan.
router.post('/plans', verifyToken, requireOwner, async (req, res) => {
  try {
    const {
      name, description, price, currency, billingIntervalDays,
      features, pricing, planKey, displayOrder, popular,
      accentColor, cta, featuresLabel, isActive
    } = req.body;

    if (!name || price == null) {
      return res.status(400).json({ error: 'name and price are required' });
    }

    const plan = await prisma.subscriptionPlan.create({
      data: {
        name,
        description: description ?? null,
        price,
        currency: currency || 'INR',
        billingIntervalDays: billingIntervalDays ?? 30,
        features: Array.isArray(features) ? JSON.stringify(features) : (features ?? null),
        pricing: pricing && typeof pricing === 'object' ? JSON.stringify(pricing) : (typeof pricing === 'string' ? pricing : null),
        planKey: planKey || null,
        displayOrder: displayOrder ?? 0,
        popular: !!popular,
        accentColor: accentColor || null,
        cta: cta || null,
        featuresLabel: featuresLabel || null,
        isActive: isActive !== false,
      }
    });
    res.status(201).json(formatPlan(plan));
  } catch (err) {
    console.error('[subscriptions.post/plans]', err);
    if (err.code === 'P2002') {
      return res.status(409).json({ error: 'A plan with that key or (name, billing interval) already exists' });
    }
    res.status(500).json({ error: 'Failed to create plan' });
  }
});

// Owner-only: update an existing plan.
router.put('/plans/:id', verifyToken, requireOwner, async (req, res) => {
  try {
    const planId = parseInt(req.params.id);
    if (!Number.isInteger(planId)) return res.status(400).json({ error: 'Invalid plan id' });

    const {
      name, description, price, currency, billingIntervalDays,
      features, pricing, planKey, displayOrder, popular,
      accentColor, cta, featuresLabel, isActive
    } = req.body;

    const data = {};
    if (name !== undefined) data.name = name;
    if (description !== undefined) data.description = description;
    if (price !== undefined) data.price = price;
    if (currency !== undefined) data.currency = currency;
    if (billingIntervalDays !== undefined) data.billingIntervalDays = billingIntervalDays;
    if (features !== undefined) data.features = Array.isArray(features) ? JSON.stringify(features) : features;
    if (pricing !== undefined) data.pricing = pricing && typeof pricing === 'object' ? JSON.stringify(pricing) : (typeof pricing === 'string' ? pricing : null);
    if (planKey !== undefined) data.planKey = planKey;
    if (displayOrder !== undefined) data.displayOrder = displayOrder;
    if (popular !== undefined) data.popular = !!popular;
    if (accentColor !== undefined) data.accentColor = accentColor;
    if (cta !== undefined) data.cta = cta;
    if (featuresLabel !== undefined) data.featuresLabel = featuresLabel;
    if (isActive !== undefined) data.isActive = !!isActive;

    const plan = await prisma.subscriptionPlan.update({
      where: { id: planId },
      data
    });
    res.json(formatPlan(plan));
  } catch (err) {
    console.error('[subscriptions.put/plans]', err);
    if (err.code === 'P2025') return res.status(404).json({ error: 'Plan not found' });
    if (err.code === 'P2002') return res.status(409).json({ error: 'A plan with that key or (name, billing interval) already exists' });
    res.status(500).json({ error: 'Failed to update plan' });
  }
});

// Owner-only: soft-delete (set isActive=false). Hard-delete is avoided
// because existing Subscription rows reference SubscriptionPlan.
router.delete('/plans/:id', verifyToken, requireOwner, async (req, res) => {
  try {
    const planId = parseInt(req.params.id);
    if (!Number.isInteger(planId)) return res.status(400).json({ error: 'Invalid plan id' });

    const plan = await prisma.subscriptionPlan.update({
      where: { id: planId },
      data: { isActive: false }
    });
    res.json({ success: true, id: plan.id });
  } catch (err) {
    console.error('[subscriptions.delete/plans]', err);
    if (err.code === 'P2025') return res.status(404).json({ error: 'Plan not found' });
    res.status(500).json({ error: 'Failed to delete plan' });
  }
});

// Create a Razorpay order.
//
// Accepts optional `currency` ('usd'|'inr') + `billingPeriod` ('annual'|'monthly')
// from the body so the user gets charged the price they actually saw on the
// /pricing card (currency toggle Aa annual/monthly toggle). Falls back to the
// plan's legacy single `price`+`currency` columns when those toggles aren't
// passed or when the plan has no `pricing` JSON populated yet.
router.post('/create-order', verifyToken, verifyRole(['ADMIN']), async (req, res) => {
  try {
    const { userId, tenantId } = req.user;
    const { planId, currency: bodyCurrency, billingPeriod } = req.body;

    if (!planId) {
      return res.status(400).json({ error: 'planId is required' });
    }

    const plan = await prisma.subscriptionPlan.findUnique({
      where: { id: parseInt(planId) }
    });

    if (!plan) {
      return res.status(404).json({ error: 'Plan not found' });
    }

    // Resolve the actual charge amount from the plan's pricing JSON when the
    // client passed a currency+period; fall back to the legacy columns.
    let chargeAmount = parseFloat(plan.price);
    let chargeCurrency = plan.currency;
    if (plan.pricing && bodyCurrency && billingPeriod) {
      try {
        const parsed = JSON.parse(plan.pricing);
        const cur = String(bodyCurrency).toLowerCase();
        const per = String(billingPeriod).toLowerCase() === 'annual' ? 'annual' : 'monthly';
        const bucket = parsed[cur];
        if (bucket && bucket[per] != null) {
          // Pricing JSON stores amounts as numbers OR comma-formatted strings
          // (e.g. "1,499"). Strip commas before parsing.
          const raw = String(bucket[per]).replace(/,/g, '').trim();
          const parsedAmount = parseFloat(raw);
          if (!Number.isNaN(parsedAmount) && parsedAmount > 0) {
            // For annual billing, the stored value is the per-month rate.
            // Charge the full annual total (per-month Aa 12).
            chargeAmount = per === 'annual' ? parsedAmount * 12 : parsedAmount;
            chargeCurrency = cur === 'usd' ? 'USD' : 'INR';
          }
        }
      } catch {
        // bad JSON - silently keep the legacy fallback
      }
    }

    // Stamp tenant/user/billing context into the Razorpay order's notes so
    // the /webhook/razorpay handler (server-to-server, no req.user) can
    // fulfill the subscription on its own if the browser never calls back to
    // /verify-payment (tab closed, network drop, JS error after payment).
    const order = await razorpayService.createOrder(
      chargeAmount,
      parseInt(planId),
      chargeCurrency,
      {
        kind: 'subscription',
        planId: String(plan.id),
        tenantId: String(tenantId),
        userId: String(userId),
        billingPeriod: billingPeriod ? String(billingPeriod) : '',
        requestedCurrency: bodyCurrency ? String(bodyCurrency) : '',
      }
    );

    res.json({
      orderId: order.id,
      amount: order.amount,
      currency: order.currency,
      planId: plan.id,
      planName: plan.name
    });
  } catch (err) {
    console.error('[subscriptions.post/create-order]', err);
    res.status(500).json({ error: 'Failed to create order' });
  }
});

// Verify payment and create subscription - ADMIN-only (the tenant admin is
// the buyer). Owner doesn't subscribe; owner is platform staff.
router.post('/verify-payment', verifyToken, verifyRole(['ADMIN']), async (req, res) => {
  try {
    const { userId, tenantId } = req.user;
    const { razorpayOrderId, razorpayPaymentId, razorpaySignature, planId, currency: bodyCurrency, billingPeriod } = req.body;

    if (!razorpayOrderId || !razorpayPaymentId || !razorpaySignature || !planId) {
      return res.status(400).json({ error: 'Missing payment details' });
    }

    // Verify signature
    console.log('[subscriptions.verify-payment] Verifying signature:', { razorpayOrderId, razorpayPaymentId, razorpaySignature: razorpaySignature.slice(0, 20) + '...' });
    const isValid = razorpayService.verifySignature(
      razorpayOrderId,
      razorpayPaymentId,
      razorpaySignature
    );

    console.log('[subscriptions.verify-payment] Signature valid:', isValid);
    if (!isValid) {
      return res.status(400).json({ error: 'Invalid payment signature' });
    }

    // fulfillSubscriptionOrder is idempotent on razorpayOrderId - if the
    // /webhook/razorpay handler already fulfilled this order (e.g. it beat
    // this client callback to it), this just returns alreadyExists: true
    // instead of creating a duplicate Subscription row.
    let result;
    try {
      result = await fulfillSubscriptionOrder({
        tenantId,
        userId,
        planId,
        razorpayOrderId,
        razorpayPaymentId,
        currency: bodyCurrency,
        billingPeriod,
      });
    } catch (e) {
      if (e.message === 'Plan not found') {
        return res.status(404).json({ error: 'Plan not found' });
      }
      throw e;
    }

    if (result.alreadyExists) {
      return res.status(400).json({ error: 'Subscription already exists for this order' });
    }

    const { subscription, expenseRecorded, posExpenseRecorded } = result;

    res.json({
      success: true,
      subscription: {
        id: subscription.id,
        planName: subscription.planName,
        status: subscription.status,
        startDate: subscription.startDate,
        endDate: subscription.endDate
      },
      // True when the purchase was queued behind a still-running period rather
      // than activated immediately - lets the UI say "starts on <startDate>".
      scheduled: subscription.status === 'SCHEDULED',
      // Kept for existing clients; subscriptions no longer enter Expense Management.
      // POS movements still depend on an open drawer.
      expenseRecorded,
      posExpenseRecorded,
    });
  } catch (err) {
    console.error('[subscriptions.post/verify-payment] Error:', err.message, err.stack);
    res.status(500).json({ error: 'Failed to verify payment', details: err.message });
  }
});

// Cancel subscription - ADMIN-only (only the admin who bought it can cancel).
router.patch('/:id/cancel', verifyToken, verifyRole(['ADMIN']), async (req, res) => {
  try {
    const { userId, tenantId } = req.user;
    const { id } = req.params;

    const subscription = await prisma.subscription.findFirst({
      where: {
        id: parseInt(id),
        userId,
        tenantId
      }
    });

    if (!subscription) {
      return res.status(404).json({ error: 'Subscription not found' });
    }

    const updated = await prisma.subscription.update({
      where: { id: parseInt(id) },
      data: { status: 'CANCELLED' }
    });

    // Settle the timeline: if the cancelled period was the live one and a queued
    // period is already due to start, promote it. Then decide the user's status
    // from what coverage remains - a still-running period OR a queued one the
    // admin already paid for both keep the account ACTIVE.
    await reconcileSubscriptions(userId, tenantId);

    const remainingCoverage = await prisma.subscription.findFirst({
      where: {
        userId,
        tenantId,
        status: { in: ['ACTIVE', 'SCHEDULED'] }
      }
    });

    if (!remainingCoverage) {
      await prisma.user.update({
        where: { id: userId },
        data: { subscriptionStatus: 'CANCELLED' }
      });
    }

    await notifySubscriptionAdmins({
      tenantId, subscriptionId: updated.id,
      title: 'CRM subscription cancelled',
      message: `Your organization's ${subscription.planName} subscription has been cancelled.`,
      emailEvent: 'cancelled', subscription: updated,
      accessUntil: remainingCoverage?.endDate || null,
    });

    res.json({
      success: true,
      subscription: {
        id: updated.id,
        status: updated.status
      }
    });
  } catch (err) {
    console.error('[subscriptions.patch/cancel]', err);
    res.status(500).json({ error: 'Failed to cancel subscription' });
  }
});

// List every subscription record (including scheduled, cancelled, and
// expired) the current admin has on this tenant, newest first. Feeds the
// Settings subscription history. ADMIN-only because rows are owned by the buyer; a
// MANAGER/USER on the same tenant should not see their admin's payments.
router.get('/invoices', verifyToken, verifyRole(['ADMIN']), async (req, res) => {
  try {
    const { userId, tenantId } = req.user;
    const subs = await prisma.subscription.findMany({
      where: { userId, tenantId },
      orderBy: { createdAt: 'desc' },
      select: {
        id: true, planName: true, status: true, amount: true, currency: true,
        billingIntervalDays: true, startDate: true, endDate: true,
        razorpayOrderId: true, razorpayPaymentId: true, createdAt: true,
      },
    });
    res.json(subs.map((s) => ({
      ...s,
      amount: parseFloat(s.amount),
      invoiceNum: `SUB-${String(s.id).padStart(6, '0')}`,
    })));
  } catch (err) {
    console.error('[subscriptions.get/invoices]', err);
    res.status(500).json({ error: 'Failed to fetch invoices' });
  }
});

// Generate + stream a PDF invoice for a specific subscription payment.
// Mirrors the billing.js invoice PDF template (same layout / fonts /
// colors) so customer-facing PDFs feel like one consistent product.
// Scoped to the current admin's own subscriptions (userId + tenantId in
// the where clause) - an admin cannot pull another tenant's invoice by
// guessing IDs.
router.get('/:id/invoice.pdf', verifyToken, verifyRole(['ADMIN']), async (req, res) => {
  try {
    const subId = parseInt(req.params.id);
    if (!Number.isInteger(subId)) return res.status(400).json({ error: 'Invalid subscription id' });

    const { userId, tenantId } = req.user;
    const sub = await prisma.subscription.findFirst({
      where: { id: subId, userId, tenantId },
      include: {
        user: { select: { name: true, email: true } },
        tenant: { select: { name: true, slug: true, defaultCurrency: true, locale: true } },
        plan: { select: { name: true, description: true } },
      },
    });
    if (!sub) return res.status(404).json({ error: 'Subscription not found' });

    const invoiceNum = `SUB-${String(sub.id).padStart(6, '0')}`;
    const currency = sub.currency || sub.tenant?.defaultCurrency || 'INR';
    const locale = sub.tenant?.locale || undefined;
    const amount = parseFloat(sub.amount);

    const billingPeriodLabel = (() => {
      const days = sub.billingIntervalDays;
      if (days === 30) return 'Monthly';
      if (days === 90) return 'Quarterly';
      if (days === 365) return 'Annual';
      if (days) return `${days}-day cycle`;
      return 'One-time';
    })();

    const doc = new PDFDocument({ size: 'A4', margin: 50 });
    applyRupeeCapableFonts(doc); // rupee glyph fix
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename=${invoiceNum}.pdf`);
    doc.pipe(res);

    // Header
    doc.fontSize(24).font('Helvetica-Bold').fillColor('#000000').text('Globussoft CRM', 50, 50);
    doc.fontSize(10).font('Helvetica').fillColor('#666666').text('Subscription Invoice', 50, 80);

    // Invoice meta
    doc.fillColor('#000000').fontSize(14).font('Helvetica-Bold')
      .text(`Invoice: ${invoiceNum}`, 50, 130);
    doc.fontSize(10).font('Helvetica').fillColor('#333333');
    doc.text(`Status: ${sub.status}`, 50, 155);
    doc.text(`Issue Date: ${new Date(sub.startDate).toLocaleDateString()}`, 50, 172);
    if (sub.endDate) {
      doc.text(`Covers Through: ${new Date(sub.endDate).toLocaleDateString()}`, 50, 189);
    }
    if (sub.razorpayPaymentId) {
      doc.text(`Payment Ref: ${sub.razorpayPaymentId}`, 50, 206);
    }

    // Bill To
    doc.fontSize(12).font('Helvetica-Bold').fillColor('#000000').text('Bill To:', 50, 240);
    doc.fontSize(10).font('Helvetica').fillColor('#333333')
      .text(sub.user?.name || 'Unknown', 50, 260)
      .text(sub.user?.email || '', 50, 275)
      .text(sub.tenant?.name || '', 50, 290);

    // Line item table
    doc.moveTo(50, 325).lineTo(545, 325).strokeColor('#cccccc').stroke();
    doc.fillColor('#ffffff').rect(50, 340, 495, 30).fill('#4f46e5');
    doc.fillColor('#ffffff').fontSize(10).font('Helvetica-Bold')
      .text('Description', 60, 348)
      .text('Billing', 320, 348, { width: 90, align: 'left' })
      .text('Amount', 450, 348, { width: 85, align: 'right' });

    const planLine = sub.planName || sub.plan?.name || 'Subscription Plan';
    doc.fillColor('#333333').font('Helvetica').fontSize(10)
      .text(`${planLine} plan`, 60, 385, { width: 250 })
      .text(billingPeriodLabel, 320, 385, { width: 90, align: 'left' })
      .text(formatMoney(amount, currency, locale), 450, 385, { width: 85, align: 'right' });

    // Total
    doc.moveTo(50, 415).lineTo(545, 415).strokeColor('#cccccc').stroke();
    doc.font('Helvetica-Bold').fontSize(12).fillColor('#000000')
      .text('Total Paid:', 350, 430)
      .text(formatMoney(amount, currency, locale), 450, 430, { width: 85, align: 'right' });

    // Notes
    doc.fontSize(9).font('Helvetica').fillColor('#666666')
      .text(
        sub.plan?.description ||
          'Thank you for your subscription. Your access continues through the covers-through date above.',
        50, 480, { width: 495, align: 'left' }
      );

    // Footer
    doc.fontSize(8).font('Helvetica').fillColor('#999999')
      .text('Generated by Globussoft CRM', 50, 760, { align: 'center' })
      .text('For billing questions, contact your Globussoft account manager.', 50, 775, { align: 'center' });

    doc.end();
  } catch (err) {
    console.error('[subscriptions.get/:id/invoice.pdf]', err);
    res.status(500).json({ error: 'Failed to generate invoice PDF' });
  }
});

module.exports = router;

