-- Additive fields needed to retain the latest wellness Zylu fields and
-- staff-to-visit assignments. Existing records remain nullable/unmodified.
ALTER TABLE `Patient`
  ADD COLUMN `secondaryPhone` VARCHAR(191) NULL;

ALTER TABLE `User`
  ADD COLUMN `monthlySalary` DOUBLE NULL,
  ADD COLUMN `dateOfJoining` DATETIME(3) NULL;

CREATE TABLE `VisitStaffAssignment` (
  `id` INT NOT NULL AUTO_INCREMENT,
  `tenantId` INT NOT NULL,
  `visitId` INT NOT NULL,
  `userId` INT NOT NULL,
  `serviceId` INT NULL,
  `allocationAmount` DOUBLE NULL,
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`id`),
  UNIQUE INDEX `VisitStaffAssignment_tenantId_visitId_userId_serviceId_key` (`tenantId`, `visitId`, `userId`, `serviceId`),
  INDEX `VisitStaffAssignment_tenantId_visitId_idx` (`tenantId`, `visitId`),
  INDEX `VisitStaffAssignment_tenantId_userId_idx` (`tenantId`, `userId`),
  INDEX `VisitStaffAssignment_serviceId_idx` (`serviceId`),
  CONSTRAINT `VisitStaffAssignment_tenantId_fkey`
    FOREIGN KEY (`tenantId`) REFERENCES `Tenant` (`id`) ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT `VisitStaffAssignment_visitId_fkey`
    FOREIGN KEY (`visitId`) REFERENCES `Visit` (`id`) ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT `VisitStaffAssignment_userId_fkey`
    FOREIGN KEY (`userId`) REFERENCES `User` (`id`) ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT `VisitStaffAssignment_serviceId_fkey`
    FOREIGN KEY (`serviceId`) REFERENCES `Service` (`id`) ON DELETE SET NULL ON UPDATE CASCADE
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
