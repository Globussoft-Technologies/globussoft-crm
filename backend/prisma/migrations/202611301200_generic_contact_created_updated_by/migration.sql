ALTER TABLE `Contact`
  ADD COLUMN `createdById` INTEGER NULL,
  ADD COLUMN `updatedById` INTEGER NULL;

CREATE INDEX `Contact_tenantId_createdById_idx` ON `Contact`(`tenantId`, `createdById`);
CREATE INDEX `Contact_tenantId_updatedById_idx` ON `Contact`(`tenantId`, `updatedById`);

ALTER TABLE `Contact`
  ADD CONSTRAINT `Contact_createdById_fkey`
    FOREIGN KEY (`createdById`) REFERENCES `User`(`id`)
    ON DELETE SET NULL ON UPDATE CASCADE,
  ADD CONSTRAINT `Contact_updatedById_fkey`
    FOREIGN KEY (`updatedById`) REFERENCES `User`(`id`)
    ON DELETE SET NULL ON UPDATE CASCADE;

-- Reuse any legacy tenant custom fields named "created by" / "updated by".
-- Unmatched free-text values remain in the EAV rows; only values that resolve
-- to a same-tenant CRM user are promoted to the canonical relation.
UPDATE `Contact` c
JOIN `Tenant` t ON t.`id` = c.`tenantId` AND t.`vertical` = 'generic'
JOIN `LeadCustomFieldDefinition` d
  ON d.`tenantId` = c.`tenantId` AND d.`fieldKey` IN ('created_by', 'createdby')
JOIN `LeadCustomFieldValue` v ON v.`contactId` = c.`id` AND v.`fieldId` = d.`id`
JOIN `User` u
  ON u.`tenantId` = c.`tenantId`
 AND (
   CONVERT(u.`email` USING utf8mb4) COLLATE utf8mb4_unicode_ci = CONVERT(v.`valueText` USING utf8mb4) COLLATE utf8mb4_unicode_ci
   OR CONVERT(u.`name` USING utf8mb4) COLLATE utf8mb4_unicode_ci = CONVERT(v.`valueText` USING utf8mb4) COLLATE utf8mb4_unicode_ci
   OR CONVERT(CAST(u.`id` AS CHAR) USING utf8mb4) COLLATE utf8mb4_unicode_ci = CONVERT(v.`valueText` USING utf8mb4) COLLATE utf8mb4_unicode_ci
 )
SET c.`createdById` = u.`id`
WHERE c.`createdById` IS NULL;

UPDATE `Contact` c
JOIN `Tenant` t ON t.`id` = c.`tenantId` AND t.`vertical` = 'generic'
JOIN `LeadCustomFieldDefinition` d
  ON d.`tenantId` = c.`tenantId` AND d.`fieldKey` IN ('updated_by', 'updatedby')
JOIN `LeadCustomFieldValue` v ON v.`contactId` = c.`id` AND v.`fieldId` = d.`id`
JOIN `User` u
  ON u.`tenantId` = c.`tenantId`
 AND (
   CONVERT(u.`email` USING utf8mb4) COLLATE utf8mb4_unicode_ci = CONVERT(v.`valueText` USING utf8mb4) COLLATE utf8mb4_unicode_ci
   OR CONVERT(u.`name` USING utf8mb4) COLLATE utf8mb4_unicode_ci = CONVERT(v.`valueText` USING utf8mb4) COLLATE utf8mb4_unicode_ci
   OR CONVERT(CAST(u.`id` AS CHAR) USING utf8mb4) COLLATE utf8mb4_unicode_ci = CONVERT(v.`valueText` USING utf8mb4) COLLATE utf8mb4_unicode_ci
 )
SET c.`updatedById` = u.`id`
WHERE c.`updatedById` IS NULL;
