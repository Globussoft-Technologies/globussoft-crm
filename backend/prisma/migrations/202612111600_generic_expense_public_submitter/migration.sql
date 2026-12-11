ALTER TABLE `Expense`
  ADD COLUMN `submitterName` VARCHAR(191) NULL;

ALTER TABLE `ExpensePublicLink`
  ADD COLUMN `usedAt` DATETIME(3) NULL;
