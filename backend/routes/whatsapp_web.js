/**
 * Legacy URL retained for Travel's thread-to-lead sync action.
 *
 * The former vertical-agnostic QR connection, import, profile, and send
 * endpoints have been removed. Travel's WhatsApp connection remains in
 * routes/travel_whatsapp.js and services/whatsappWebClient.js.
 */

const express = require("express");
const router = express.Router();
const { verifyToken } = require("../middleware/auth");
const { roleOrWellnessPermissionForSharedRoute } = require("../middleware/wellnessPermissionGate");

const leadUpdateGate = roleOrWellnessPermissionForSharedRoute(
  ["ADMIN", "MANAGER", "USER"],
  [{ module: "leads", action: "update" }],
);

// Travel's WhatsApp chat still calls this existing URL when syncing a thread
// summary into its linked lead. Keep this action independent of QR transport.
router.post("/threads/:id/sync-lead", verifyToken, leadUpdateGate, async (req, res) => {
  try {
    const id = parseInt(req.params.id);
    if (!Number.isFinite(id)) return res.status(400).json({ error: "invalid id" });
    const leadConversationSummary = require("../lib/leadConversationSummary");
    const result = await leadConversationSummary.syncLeadDescription({
      tenantId: req.user.tenantId,
      threadId: id,
    });
    if (result.skipped === "thread-not-found") {
      return res.status(404).json({ error: "Thread not found" });
    }
    if (result.skipped === "no-linked-contact") {
      return res.status(409).json({ error: "This chat isn't linked to a lead yet.", code: "WA_NO_LINKED_LEAD" });
    }
    res.json(result);
  } catch (e) {
    console.error("[whatsapp-web route] sync-lead error:", e.message);
    res.status(500).json({ error: "Failed to sync lead", code: "WA_SYNC_LEAD_FAILED" });
  }
});

module.exports = router;
