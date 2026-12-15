-- M8.2 应用订阅计费：安装付费应用可按月订阅，费用从租户钱包扣除并写入账本。
ALTER TABLE app_installs
    ADD COLUMN IF NOT EXISTS subscription_status text NOT NULL DEFAULT 'none',
    ADD COLUMN IF NOT EXISTS subscribed_price_cents integer NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS current_period_start timestamptz,
    ADD COLUMN IF NOT EXISTS current_period_end timestamptz;

DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'app_installs_subscription_check') THEN
        ALTER TABLE app_installs ADD CONSTRAINT app_installs_subscription_check
            CHECK (subscription_status IN ('none', 'trialing', 'active', 'canceled', 'expired'));
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'app_installs_price_check') THEN
        ALTER TABLE app_installs ADD CONSTRAINT app_installs_price_check
            CHECK (subscribed_price_cents >= 0);
    END IF;
END $$;

-- 存量安装：试用中标记 trialing，其余保持 none；不追溯扣费。
UPDATE app_installs i SET
    subscription_status = CASE
        WHEN i.trial_ends_at IS NOT NULL AND i.trial_ends_at > now() THEN 'trialing'
        WHEN i.trial_ends_at IS NOT NULL THEN 'expired'
        ELSE 'none'
    END,
    current_period_start = CASE
        WHEN i.trial_ends_at IS NOT NULL THEN i.installed_at
        ELSE NULL
    END,
    current_period_end = i.trial_ends_at
WHERE i.subscription_status = 'none';

CREATE INDEX IF NOT EXISTS app_installs_subscription_idx
    ON app_installs (org_id, subscription_status, current_period_end);
