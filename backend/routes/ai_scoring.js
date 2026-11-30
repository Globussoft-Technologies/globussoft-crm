const express = require("express");
const { verifyToken } = require("../middleware/auth");

const router = express.Router();
const prisma = require("../lib/prisma");

// Internal Algorithmic Weight Configurations (Deal-based scoring)
const weights = {
  stage: { lead: 10, contacted: 25, proposal: 50, won: 100, lost: 0 },
  budgetMultiplier: 0.0005,
  baseConfidence: 0.2,
};

// ─── Deal-based scoring ────────────────────────────────────────────────────
router.get("/score/:dealId", async (req, res) => {
  try {
    const { dealId } = req.params;

    const deal = await prisma.deal.findFirst({
      where: { id: parseInt(dealId), tenantId: req.user.tenantId },
      include: { contact: { include: { activities: true } } },
    });

    if (!deal) return res.status(404).json({ error: "Deal not found" });

    const stageKey = String(deal.stage || '')
      .trim()
      .toLowerCase()
      .replace(/[_\s]+/g, '-');
    const isLostStage = stageKey === "lost" || stageKey === "closed-lost";
    // A zero stage weight is meaningful for terminal lost deals; do not
    // replace it with the generic fallback.
    let probabilityScore = weights.stage[stageKey] ?? 10;
    const budgetBonus = isLostStage ? 0 : Math.min(deal.amount * weights.budgetMultiplier, 20);
    probabilityScore += budgetBonus;

    const engagementMetrics = deal.contact?.activities?.length || 0;
    if (!isLostStage) {
      if (engagementMetrics > 5) probabilityScore += 15;
      else if (engagementMetrics > 0) probabilityScore += 5;
    }

    if (!isLostStage && deal.expectedClose) {
      const daysUntilClose =
        (new Date(deal.expectedClose) - new Date()) / (1000 * 3600 * 24);
      if (daysUntilClose < 0) probabilityScore -= 30;
      else if (daysUntilClose <= 7) probabilityScore += 10;
    }

    // Lost is a terminal outcome, so no engagement or commercial signal may
    // turn it back into a plausible open opportunity. Keep this cap explicit
    // as a defense-in-depth guard if scoring bonuses are added later.
    if (isLostStage) probabilityScore = Math.min(probabilityScore, 1);
    probabilityScore = Math.max(1, Math.min(Math.round(probabilityScore), 99));

    let confidence = "Low";
    if (probabilityScore > 75) confidence = "Extremely High";
    else if (probabilityScore > 50) confidence = "Moderate";

    res.json({
      dealId: deal.id,
      title: deal.title,
      predictiveVariables: {
        stageWeight: weights.stage[stageKey] || 0,
        budgetBonus: Math.round(budgetBonus),
        engagementLevel: engagementMetrics,
      },
      probability: probabilityScore,
      confidence,
    });
  } catch (_error) {
    res.status(500).json({ error: "Predictive AI Model crashed" });
  }
});

// ─── Contact-level score breakdown ─────────────────────────────────────────
router.get("/contact/:contactId", verifyToken, async (req, res) => {
  try {
    const contactId = parseInt(req.params.contactId);
    if (isNaN(contactId)) return res.status(400).json({ error: "Invalid contactId" });

    const contact = await prisma.contact.findFirst({
      where: { id: contactId, tenantId: req.user.tenantId },
      include: {
        deals: true,
        activities: true,
        sequenceEnrollments: true,
      },
    });

    if (!contact) return res.status(404).json({ error: "Contact not found" });

    const { computeScore } = require("../cron/leadScoringEngine");
    const score = computeScore(contact);

    // Generic CRM keeps the contact header and AI Insights on the same
    // persisted score. Wellness and Travel retain their existing
    // stored-vs-live comparison behavior.
    if (req.user?.vertical === "generic" && Number(contact.aiScore) !== Number(score)) {
      await prisma.contact.update({
        where: { id: contact.id },
        data: { aiScore: score, aiScoreLastComputedAt: new Date() },
      });
      contact.aiScore = score;
    }

    const thirtyDaysAgo = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);
    const recentActivityCount = contact.activities.filter(
      (a) => new Date(a.createdAt) > thirtyDaysAgo
    ).length;

    res.json({
      contactId: contact.id,
      name: contact.name,
      currentStoredScore: contact.aiScore,
      liveComputedScore: score,
      factors: {
        status: contact.status,
        totalDeals: contact.deals.length,
        wonDeals: contact.deals.filter((d) => d.stage === "won").length,
        proposalDeals: contact.deals.filter((d) => d.stage === "proposal").length,
        recentActivities: recentActivityCount,
        activeSequences: contact.sequenceEnrollments.filter(
          (e) => e.status === "Active"
        ).length,
      },
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "Failed to get contact score" });
  }
});

// ─── Batch contact scoring ────────────────────────────────────────────────
// POST /api/ai_scoring/contacts
// Body: { contactIds: number[] }
// Scores up to 100 contacts sequentially for the current tenant.
router.post("/contacts", verifyToken, async (req, res) => {
  try {
    const { contactIds } = req.body || {};
    if (!Array.isArray(contactIds) || contactIds.length === 0) {
      return res.status(400).json({ error: "contactIds array is required", code: "MISSING_CONTACT_IDS" });
    }
    if (contactIds.length > 100) {
      return res.status(400).json({ error: "At most 100 contacts can be scored at once", code: "TOO_MANY_CONTACT_IDS" });
    }

    const { scoreContactsByIds } = require("../cron/leadScoringEngine");
    const result = await scoreContactsByIds(req.user.tenantId, contactIds, req.io);
    res.json({ success: true, ...result });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "Failed to score contacts" });
  }
});

// ─── Debug trigger endpoint ─────────────────────────────────────────────────
router.post("/trigger", async (req, res) => {
  try {
    const { tickLeadScoringEngine } = require("../cron/leadScoringEngine");
    const result = await tickLeadScoringEngine(req.io);
    res.json({ success: true, ...result });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "Scoring trigger failed" });
  }
});

module.exports = router;
