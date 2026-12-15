"use strict";

const cronRegistry = require("../lib/cronRegistry");
const { runScheduledRemindersForAllTenants } = require("../lib/wellnessWhatsAppAutomation");

async function initWellnessWhatsAppAutomationCron() {
  try {
    // The registry retains persisted schedules on restart. Upgrade its previous
    // daily default while preserving the administrator's enabled/paused state.
    await require("../lib/prisma").cronConfig.updateMany({
      where: { name: "wellnessWhatsAppAutomationEngine", schedule: "0 9 * * *" },
      data: { schedule: "* * * * *" },
    });
  } catch (error) {
    console.error("[WellnessWhatsAppAutomation] schedule upgrade failed:", error.message);
  }
  cronRegistry.register({
    name: "wellnessWhatsAppAutomationEngine",
    description: "Daily Wellness WhatsApp appointment and retention reminders, birthday greetings, and anniversary greetings",
    defaultSchedule: "* * * * *",
    tickFn: runScheduledRemindersForAllTenants,
  }).catch((error) => {
    console.error("[WellnessWhatsAppAutomation] cron registration failed:", error.message);
  });
}

module.exports = { initWellnessWhatsAppAutomationCron };
