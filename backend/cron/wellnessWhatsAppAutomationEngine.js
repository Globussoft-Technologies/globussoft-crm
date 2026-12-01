"use strict";

const cronRegistry = require("../lib/cronRegistry");
const { runScheduledRemindersForAllTenants } = require("../lib/wellnessWhatsAppAutomation");

function initWellnessWhatsAppAutomationCron() {
  cronRegistry.register({
    name: "wellnessWhatsAppAutomationEngine",
    description: "Daily WhatsApp service, product, package, and membership reminders for Wellness tenants",
    defaultSchedule: "0 9 * * *",
    cronOptions: { timezone: "Asia/Kolkata" },
    tickFn: runScheduledRemindersForAllTenants,
  }).catch((error) => {
    console.error("[WellnessWhatsAppAutomation] cron registration failed:", error.message);
  });
}

module.exports = { initWellnessWhatsAppAutomationCron };
