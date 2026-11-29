-- New permission for handling data-subject (privacy) requests. Sensitive: needs two-step verification.
INSERT IGNORE INTO `permissions` (`code`, `module`, `description`, `is_sensitive`)
VALUES ('privacy.requests.manage', 'privacy', 'Handle privacy requests (access, correction, erasure) for people in scope', true);

-- Company Admin roles hold every permission; give existing ones this new one too (new companies get it at sign-up).
INSERT IGNORE INTO `role_permissions` (`tenant_id`, `role_id`, `permission_code`, `scope`)
SELECT `tenant_id`, `id`, 'privacy.requests.manage', 'COMPANY' FROM `roles` WHERE `system_key` = 'company_admin';
