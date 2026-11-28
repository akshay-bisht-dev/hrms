-- AlterTable: billing state on the company.
ALTER TABLE `tenants`
  ADD COLUMN `past_due_since` DATETIME(3) NULL,
  ADD COLUMN `status_reason` VARCHAR(200) NULL,
  ADD COLUMN `billing_customer_id` VARCHAR(120) NULL;
CREATE UNIQUE INDEX `tenants_billing_customer_id_key` ON `tenants`(`billing_customer_id`);

-- AlterTable: newest applied provider event per subscription; one row per provider subscription.
ALTER TABLE `subscriptions` ADD COLUMN `provider_updated_at` DATETIME(3) NULL;
CREATE UNIQUE INDEX `subscriptions_provider_provider_subscription_id_key` ON `subscriptions`(`provider`, `provider_subscription_id`);

-- Guards -----------------------------------------------------------------------
ALTER TABLE `subscriptions`
  ADD CONSTRAINT `subscriptions_seats_chk` CHECK (`seats` >= 1),
  ADD CONSTRAINT `subscriptions_period_chk` CHECK (`current_period_end` >= `current_period_start`);
ALTER TABLE `invoices` ADD CONSTRAINT `invoices_amounts_chk` CHECK (`subtotal` >= 0 AND `tax` >= 0 AND `total` >= 0);
ALTER TABLE `plan_prices` ADD CONSTRAINT `plan_prices_amount_chk` CHECK (`unit_amount` >= 0);
ALTER TABLE `tenants` ADD CONSTRAINT `tenants_past_due_chk` CHECK (`status` <> 'PAST_DUE' OR `past_due_since` IS NOT NULL);
