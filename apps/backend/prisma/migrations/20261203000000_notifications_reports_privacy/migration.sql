-- Notification preferences: email on/off per category (in-app is always kept).
CREATE TABLE `notification_preferences` (
    `tenant_id` CHAR(36) NOT NULL,
    `user_id` CHAR(36) NOT NULL,
    `category` VARCHAR(30) NOT NULL,
    `email` BOOLEAN NOT NULL,
    `updated_at` DATETIME(3) NOT NULL,

    PRIMARY KEY (`tenant_id`, `user_id`, `category`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- Exports built by the worker into private storage.
CREATE TABLE `report_exports` (
    `id` CHAR(36) NOT NULL,
    `tenant_id` CHAR(36) NOT NULL,
    `requested_by` CHAR(36) NOT NULL,
    `report_key` VARCHAR(60) NOT NULL,
    `params` JSON NOT NULL,
    `status` ENUM('QUEUED', 'RUNNING', 'READY', 'FAILED', 'EXPIRED') NOT NULL DEFAULT 'QUEUED',
    `row_count` INTEGER NULL,
    `storage_key` VARCHAR(300) NULL,
    `bytes` INTEGER NULL,
    `sha256` CHAR(64) NULL,
    `error` VARCHAR(300) NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `finished_at` DATETIME(3) NULL,
    `expires_at` DATETIME(3) NULL,

    UNIQUE INDEX `report_exports_tenant_id_id_key`(`tenant_id`, `id`),
    INDEX `report_exports_tenant_id_requested_by_created_at_idx`(`tenant_id`, `requested_by`, `created_at`),
    INDEX `report_exports_status_expires_at_idx`(`status`, `expires_at`),
    PRIMARY KEY (`id`),
    -- A ready export has its file; a finished one has a finish time.
    CONSTRAINT `report_exports_ready_chk` CHECK (`status` <> 'READY' OR (`storage_key` IS NOT NULL AND `sha256` IS NOT NULL AND `expires_at` IS NOT NULL)),
    CONSTRAINT `report_exports_finished_chk` CHECK (`status` NOT IN ('READY', 'FAILED') OR `finished_at` IS NOT NULL)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

ALTER TABLE `notification_preferences` ADD CONSTRAINT `notification_preferences_tenant_id_fkey` FOREIGN KEY (`tenant_id`) REFERENCES `tenants`(`id`) ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE `report_exports` ADD CONSTRAINT `report_exports_tenant_id_fkey` FOREIGN KEY (`tenant_id`) REFERENCES `tenants`(`id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- Data-subject requests: who asked, who handled it, the outcome and the export for access requests.
ALTER TABLE `data_subject_requests`
  ADD COLUMN `details` TEXT NULL,
  ADD COLUMN `subject_user_id` CHAR(36) NULL,
  ADD COLUMN `created_by` CHAR(36) NULL,
  ADD COLUMN `handled_by` CHAR(36) NULL,
  ADD COLUMN `outcome` VARCHAR(40) NULL,
  ADD COLUMN `decision_note` TEXT NULL,
  ADD COLUMN `export_id` CHAR(36) NULL,
  -- A closed request says when and how it ended.
  ADD CONSTRAINT `dsr_closed_chk` CHECK (`status` NOT IN ('COMPLETED', 'REJECTED') OR (`closed_at` IS NOT NULL AND `outcome` IS NOT NULL));
CREATE INDEX `data_subject_requests_tenant_id_subject_user_id_idx` ON `data_subject_requests`(`tenant_id`, `subject_user_id`);
