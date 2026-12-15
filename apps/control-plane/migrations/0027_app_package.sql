-- 应用商店交付协议：应用清单声明最低核心版本与分发方式。
-- 默认值保证历史应用与旧数据无需回填即可继续工作。

ALTER TABLE apps ADD COLUMN IF NOT EXISTS min_core_version text NOT NULL DEFAULT '0.0.0';
ALTER TABLE apps ADD COLUMN IF NOT EXISTS distribution text NOT NULL DEFAULT 'builtin';

ALTER TABLE apps DROP CONSTRAINT IF EXISTS apps_distribution_check;
ALTER TABLE apps ADD CONSTRAINT apps_distribution_check
    CHECK (distribution IN ('builtin', 'remote'));

-- 汇报中心依赖 M10.6 的汇报接口，声明需要 0.26.0 及以上核心。
UPDATE apps
SET min_core_version = '0.26.0'
WHERE id = 'report' AND min_core_version = '0.0.0';
