-- Generic CRM billing/editing metadata. All fields are nullable/additive so
-- existing invoices and expenses retain their current behavior.
ALTER TABLE `Invoice`
  ADD COLUMN `billingNumber` VARCHAR(191) NULL,
  ADD COLUMN `referenceNumber` VARCHAR(191) NULL,
  ADD COLUMN `billDate` DATETIME(3) NULL,
  ADD COLUMN `gstRate` DOUBLE NULL,
  ADD COLUMN `includeGstInPdf` BOOLEAN NOT NULL DEFAULT false;

ALTER TABLE `Expense`
  ADD COLUMN `billingNumber` VARCHAR(191) NULL,
  ADD COLUMN `referenceNumber` VARCHAR(191) NULL,
  ADD COLUMN `billDate` DATETIME(3) NULL,
  ADD COLUMN `gstRate` DOUBLE NULL,
  ADD COLUMN `includeGstInPdf` BOOLEAN NOT NULL DEFAULT false;
