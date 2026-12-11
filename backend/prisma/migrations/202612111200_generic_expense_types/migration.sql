-- Generic CRM custom expense types and historical expense-type snapshots.
ALTER TABLE `Expense`
  ADD COLUMN `expenseType` VARCHAR(191) NULL;

CREATE TABLE `ExpenseType` (
  `id` INT NOT NULL AUTO_INCREMENT,
  `name` VARCHAR(191) NOT NULL,
  `tenantId` INT NOT NULL,
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updatedAt` DATETIME(3) NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE INDEX `ExpenseType_tenantId_name_key` (`tenantId`, `name`),
  INDEX `ExpenseType_tenantId_idx` (`tenantId`),
  CONSTRAINT `ExpenseType_tenantId_fkey`
    FOREIGN KEY (`tenantId`) REFERENCES `Tenant` (`id`) ON DELETE CASCADE ON UPDATE CASCADE
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
