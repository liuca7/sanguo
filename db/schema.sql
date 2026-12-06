-- ============================================================
-- 三国霸业 · 即时战略版 · D1 数据库初始化脚本
-- 执行方式（二选一）：
--   远程库：wrangler d1 execute sanguo-db --remote --file=./db/schema.sql
--   本地库：wrangler d1 execute sanguo-db --local  --file=./db/schema.sql
-- 可重复执行（全部使用 IF NOT EXISTS）
-- 注意：RTS 版新增 base 列（基地存档 JSON），老表自动 ALTER 补列
-- ============================================================

-- 主公表：核心资源与占领状态
-- base 存基地完整存档 JSON：
--   { silver, buildings:[], units:[], provinces:[], enemyHp:{}, lastUpdated }
CREATE TABLE IF NOT EXISTS players (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  name         TEXT    NOT NULL UNIQUE,              -- 主公名号
  silver       INTEGER NOT NULL DEFAULT 1500,        -- 银两（旧字段，RTS 版以 base.silver 为准）
  grain        INTEGER NOT NULL DEFAULT 1500,        -- 粮草（旧字段，保留兼容）
  troops       INTEGER NOT NULL DEFAULT 500,         -- 兵力（旧字段，保留兼容）
  morale       INTEGER NOT NULL DEFAULT 100,         -- 士气（旧字段，保留兼容）
  capital      TEXT    NOT NULL DEFAULT '许昌',      -- 初始治所
  provinces    TEXT    NOT NULL DEFAULT '["yuzhou"]',-- 已占领州（JSON 数组）
  base         TEXT    NOT NULL DEFAULT '',          -- 基地存档 JSON（RTS 版核心）
  base_backup  TEXT,                                 -- 重置前留下的旧档（P1）
  rev          INTEGER NOT NULL DEFAULT 0,           -- 存档版本号（乐观锁，P1）
  last_updated INTEGER NOT NULL,                     -- 上次结算时间（ms）
  created_at   INTEGER NOT NULL                      -- 创建时间（ms）
);

-- 老表补列：仅当 players 表已存在且无 base 列时执行一次（新库无需执行）
--   ALTER TABLE players ADD COLUMN base TEXT NOT NULL DEFAULT '';
-- 推荐做法：RTS 版旧档直接重置，最简单是重建数据库：
--   wrangler d1 execute sanguo-db --remote --command "DROP TABLE IF EXISTS players; DROP TABLE IF EXISTS generals; DROP TABLE IF EXISTS battle_logs;"

-- 武将表：每位主公麾下武将（英雄单位来源）
CREATE TABLE IF NOT EXISTS generals (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  player_id  INTEGER NOT NULL,
  name       TEXT    NOT NULL,
  tier       TEXT    NOT NULL,                       -- SSR 名将 / SR 良将 / R 勇将
  attack     INTEGER NOT NULL,
  defense    INTEGER NOT NULL,
  loyalty    INTEGER NOT NULL,                       -- 忠诚 0-100
  cost       INTEGER NOT NULL,                       -- 招募花费
  created_at INTEGER NOT NULL,
  FOREIGN KEY (player_id) REFERENCES players(id) ON DELETE CASCADE
);

-- 战报表：攻城记录
CREATE TABLE IF NOT EXISTS battle_logs (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  player_id   INTEGER NOT NULL,
  city        TEXT    NOT NULL,                      -- 城名
  result      TEXT    NOT NULL,                      -- win / lose
  troops_lost INTEGER NOT NULL,
  reward      INTEGER NOT NULL DEFAULT 0,            -- 缴获
  detail      TEXT    NOT NULL DEFAULT '',           -- 战况详情
  created_at  INTEGER NOT NULL,
  FOREIGN KEY (player_id) REFERENCES players(id) ON DELETE CASCADE
);

-- 索引
CREATE INDEX IF NOT EXISTS idx_generals_player ON generals(player_id);
CREATE INDEX IF NOT EXISTS idx_battles_player  ON battle_logs(player_id);
