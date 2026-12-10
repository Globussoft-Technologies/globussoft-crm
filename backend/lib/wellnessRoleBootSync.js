const {
  backfillWellnessRolesOnBoot,
  backfillRbacRolesFromWellnessRolesOnBoot,
} = require('./wellnessRoleSync');

async function runWellnessRoleBootSync({
  forward = backfillWellnessRolesOnBoot,
  reverse = backfillRbacRolesFromWellnessRolesOnBoot,
  log = console,
} = {}) {
  const results = {};
  for (const [label, sync] of [['forward', forward], ['reverse', reverse]]) {
    try {
      results[label] = await sync();
      if (results[label]) log.log(`[wellness-role-boot] ${label} — ${JSON.stringify(results[label])}`);
    } catch (err) {
      results[label] = null;
      log.error(`[wellness-role-boot] ${label} non-fatal error:`, err?.message || err);
    }
  }
  return results;
}

module.exports = { runWellnessRoleBootSync };
