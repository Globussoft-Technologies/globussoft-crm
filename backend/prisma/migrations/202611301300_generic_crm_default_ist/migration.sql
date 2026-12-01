-- Generic CRM workspaces now use India Standard Time by default. Convert the
-- former seeded/default UTC value once; UTC remains a valid explicit choice
-- after this migration.
INSERT INTO `TenantSetting` (`tenantId`, `key`, `value`, `category`, `createdAt`, `updatedAt`)
SELECT `id`, 'feature.callified.retry.timezone', 'Asia/Kolkata', 'feature-flag', CURRENT_TIMESTAMP(3), CURRENT_TIMESTAMP(3)
FROM `Tenant`
WHERE `vertical` = 'generic'
ON DUPLICATE KEY UPDATE
  `TenantSetting`.`updatedAt` = IF(`TenantSetting`.`value` = 'UTC', CURRENT_TIMESTAMP(3), `TenantSetting`.`updatedAt`),
  `TenantSetting`.`value` = IF(`TenantSetting`.`value` = 'UTC', 'Asia/Kolkata', `TenantSetting`.`value`);
