-- Generic CRM public expense submission links, valid for two days by default.
CREATE TABLE `ExpensePublicLink` (
  `id` INT NOT NULL AUTO_INCREMENT,
  `token` VARCHAR(191) NOT NULL,
  `tenantId` INT NOT NULL,
  `expiresAt` DATETIME(3) NOT NULL,
  `revokedAt` DATETIME(3) NULL,
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`id`),
  UNIQUE INDEX `ExpensePublicLink_token_key` (`token`),
  INDEX `ExpensePublicLink_tenantId_expiresAt_idx` (`tenantId`, `expiresAt`),
  INDEX `ExpensePublicLink_token_expiresAt_idx` (`token`, `expiresAt`),
  CONSTRAINT `ExpensePublicLink_tenantId_fkey`
    FOREIGN KEY (`tenantId`) REFERENCES `Tenant` (`id`) ON DELETE CASCADE ON UPDATE CASCADE
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
