const express = require("express");
const router = express.Router();
const { verifyToken } = require("../middleware/auth");
const { roleOrWellnessPermissionForSharedRoute } = require("../middleware/wellnessPermissionGate");
const { updateCalendarEvent, deleteCalendarEvent } = require("../controllers/calendarEventController");
const calendarWriteGate = roleOrWellnessPermissionForSharedRoute(
  ["ADMIN", "MANAGER", "USER"],
  [{ module: "calendar", action: "write" }],
);

// PUT /events/:id - Update calendar event
router.put("/:id", verifyToken, calendarWriteGate, updateCalendarEvent);

// DELETE /events/:id - Delete calendar event
router.delete("/:id", verifyToken, calendarWriteGate, deleteCalendarEvent);

module.exports = router;
