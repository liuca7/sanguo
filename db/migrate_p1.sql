-- ============================================================
-- P1 迁移：乐观锁 rev + 旧档备份列
-- 已有库执行一次：
--   wrangler d1 execute sanguo-db --remote --file=./db/migrate_p1.sql
-- 若提示 duplicate column 说明已迁移过，忽略即可。
-- 代码里也会在首次请求时自动检测并补列（见 src/index.js ensureRev）
-- ============================================================

ALTER TABLE players ADD COLUMN rev INTEGER NOT NULL DEFAULT 0;
ALTER TABLE players ADD COLUMN base_backup TEXT;
