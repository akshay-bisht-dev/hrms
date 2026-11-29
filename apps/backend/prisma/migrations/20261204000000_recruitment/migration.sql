-- Requisitions: who decided, when, why.
ALTER TABLE `job_requisitions`
  ADD COLUMN `decided_by` CHAR(36) NULL,
  ADD COLUMN `decided_at` DATETIME(3) NULL,
  ADD COLUMN `decision_note` VARCHAR(500) NULL,
  ADD CONSTRAINT `job_requisitions_headcount_chk` CHECK (`headcount` BETWEEN 1 AND 1000),
  ADD CONSTRAINT `job_requisitions_budget_chk` CHECK (`budget_min` IS NULL OR `budget_max` IS NULL OR `budget_min` <= `budget_max`),
  ADD CONSTRAINT `job_requisitions_budget_positive_chk` CHECK ((`budget_min` IS NULL OR `budget_min` >= 0) AND (`budget_max` IS NULL OR `budget_max` >= 0));

-- Candidates: resume file name and malware-scan status.
ALTER TABLE `candidates`
  ADD COLUMN `resume_file_name` VARCHAR(255) NULL,
  ADD COLUMN `resume_scan_status` ENUM('PENDING', 'CLEAN', 'INFECTED', 'FAILED') NULL;

-- Applications: source, cover note, stage timing, decision time (retention counts from it).
ALTER TABLE `job_applications`
  ADD COLUMN `source` VARCHAR(20) NOT NULL DEFAULT 'CAREERS',
  ADD COLUMN `cover_note` TEXT NULL,
  ADD COLUMN `stage_changed_at` DATETIME(3) NULL,
  ADD COLUMN `decided_at` DATETIME(3) NULL,
  ADD CONSTRAINT `job_applications_decided_chk` CHECK (`status` = 'ACTIVE' OR `decided_at` IS NOT NULL);

-- Offers: who made and approved it, the response link (hashed), the letter, the hired employee.
ALTER TABLE `offers`
  ADD COLUMN `created_by` CHAR(36) NULL,
  ADD COLUMN `approved_by` CHAR(36) NULL,
  ADD COLUMN `decline_reason` VARCHAR(255) NULL,
  ADD COLUMN `response_token_hash` CHAR(64) NULL,
  ADD COLUMN `letter_sha256` CHAR(64) NULL,
  ADD COLUMN `employee_id` CHAR(36) NULL,
  ADD CONSTRAINT `offers_ctc_chk` CHECK (`annual_ctc` > 0),
  ADD CONSTRAINT `offers_approver_chk` CHECK (`approved_by` IS NULL OR `created_by` IS NULL OR `approved_by` <> `created_by`);
CREATE UNIQUE INDEX `offers_response_token_hash_key` ON `offers`(`response_token_hash`);

ALTER TABLE `interviews` ADD CONSTRAINT `interviews_time_chk` CHECK (`scheduled_end` > `scheduled_start`);
ALTER TABLE `interview_feedbacks` ADD CONSTRAINT `interview_feedbacks_rating_chk` CHECK (`rating` IS NULL OR `rating` BETWEEN 1 AND 5);

-- Application history (append-only).
CREATE TABLE `application_activities` (
    `id` CHAR(36) NOT NULL,
    `tenant_id` CHAR(36) NOT NULL,
    `application_id` CHAR(36) NOT NULL,
    `type` VARCHAR(20) NOT NULL,
    `from_stage` VARCHAR(40) NULL,
    `to_stage` VARCHAR(40) NULL,
    `note` TEXT NULL,
    `actor_user_id` CHAR(36) NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `application_activities_tenant_id_application_id_created_at_idx`(`tenant_id`, `application_id`, `created_at`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
ALTER TABLE `application_activities` ADD CONSTRAINT `application_activities_tenant_id_application_id_fkey` FOREIGN KEY (`tenant_id`, `application_id`) REFERENCES `job_applications`(`tenant_id`, `id`) ON DELETE CASCADE ON UPDATE RESTRICT;
CREATE TRIGGER application_activities_no_update BEFORE UPDATE ON application_activities FOR EACH ROW
BEGIN
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'IMMUTABLE: application_activities is append-only';
END;

-- Careers page per company (off by default).
CREATE TABLE `careers_pages` (
    `tenant_id` CHAR(36) NOT NULL,
    `enabled` BOOLEAN NOT NULL DEFAULT false,
    `headline` VARCHAR(150) NULL,
    `intro` TEXT NULL,
    `privacy_notice` TEXT NOT NULL,
    `updated_at` DATETIME(3) NOT NULL,

    PRIMARY KEY (`tenant_id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
ALTER TABLE `careers_pages` ADD CONSTRAINT `careers_pages_tenant_id_fkey` FOREIGN KEY (`tenant_id`) REFERENCES `tenants`(`id`) ON DELETE RESTRICT ON UPDATE RESTRICT;
