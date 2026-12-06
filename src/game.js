/**
 * 三国霸业 · 即时战略版 —— 纯游戏逻辑（不依赖运行时，可单测）
 * 基地初始化 / 敌营折算 / 离线产出 / 状态序列化校验
 */
import { PROVINCES, PROVINCE_BY_ID, BUILDINGS, UNITS, GENERAL_POOL } from './data.js';

// ==================== 初始化 ====================

/**
 * 生成新玩家的基地存档（base JSON）
 * @param vars wrangler [vars]
 */
export function createBase(vars = {}) {
  const camp = BUILDINGS.camp;
  const home = PROVINCES.find((p) => p.home);
  const cx = home.camp.x, cy = home.camp.y;
  const size = camp.size;
  const bId = (t, x, y) => ({ id: `${t}_${x}_${y}_${Math.random().toString(36).slice(2, 6)}`, type: t, x, y, hp: maxHp(t) });

  const buildings = [
    bId('camp', cx - Math.floor(size / 2), cy - Math.floor(size / 2)),
    bId('grain', cx - 5, cy + 3),
    bId('barracks', cx + 3, cy - 1),
  ];

  // 初始辎重车 2 辆（矿车），出生在大营旁
  const units = [
    { id: `u_w1`, type: 'wagon', hp: maxHp('wagon') },
    { id: `u_w2`, type: 'wagon', hp: maxHp('wagon') },
  ];

  const provinces = [home.id];
  const enemyHp = {};
  for (const p of PROVINCES) {
    if (!p.home && p.garrison > 0) enemyHp[p.id] = p.garrison * 3; // 大营 HP
  }

  return {
    silver: Number(vars.BASE_SILVER) || 1500,
    foodUsed: 0,
    buildings,
    units,
    provinces,
    enemyHp,
    fallen: [], // 本局已阵亡的武将 id（不可复活）
    lastUpdated: Date.now(),
    version: 2,
  };
}

export function maxHp(type) {
  const b = BUILDINGS[type];
  if (b) return b.hp;
  const u = UNITS[type];
  if (u) return u.hp;
  return 100;
}

export function foodCap(base) {
  let cap = 0;
  for (const b of base.buildings) {
    const def = BUILDINGS[b.type];
    if (def && def.foodBonus) cap += def.foodBonus;
  }
  return cap;
}

export function foodUsed(base) {
  let used = 0;
  for (const u of base.units) {
    const def = UNITS[u.type];
    if (def) used += def.food;
    else used += 5; // 英雄单位占粮 5
  }
  return used;
}

// ==================== 敌营折算 ====================

/**
 * 由州 garrison 折算敌营守军配置（前端战场实例化用）
 * 大营 HP 由持久化 enemyHp 决定，这里给守军编制
 */
export function enemyGarrison(province) {
  const g = province.garrison;
  const towers = Math.max(1, Math.min(4, Math.round(g / 800)));
  const soldiers = Math.max(2, Math.min(8, Math.round(g / 350)));
  return { towers, soldiers, spear: Math.ceil(soldiers * 0.6), archer: Math.floor(soldiers * 0.4) };
}

// ==================== 离线产出 ====================

/**
 * 离线期间已占州的产出（沿用原公式），12 小时上限
 */
export function computeProduction(provinceIds, hours, vars = {}) {
  const sBase = Number(vars.SILVER_PER_PROVINCE_PER_HOUR) || 20;
  const gBase = Number(vars.GRAIN_PER_PROVINCE_PER_HOUR) || 15;
  const tBase = Number(vars.TROOPS_PER_PROVINCE_PER_HOUR) || 2;
  let silver = 0, grain = 0, troops = 0;
  for (const id of provinceIds) {
    const p = PROVINCE_BY_ID[id];
    if (!p) continue;
    silver += sBase + p.reward / 5;
    grain += gBase + p.reward / 5;
    troops += tBase + p.reward / 40;
  }
  return {
    silver: Math.floor(silver * hours),
    grain: Math.floor(grain * hours),
    troops: Math.floor(troops * hours),
  };
}

/**
 * 结算离线产出并写回 base；返回结算后的 base
 * 离线只产银两（粮草由军屯供给、兵力靠在线造兵），保持简单
 */
export function settleOffline(base, vars = {}) {
  const now = Date.now();
  const capHours = Number(vars.PRODUCTION_HOURS_CAP) || 12;
  const capMs = capHours * 3600 * 1000;
  const elapsed = Math.max(0, Math.min(now - (base.lastUpdated || now), capMs));
  if (elapsed < 1000) return base;
  const hours = elapsed / 3600000;
  const prod = computeProduction(base.provinces, hours, vars);
  base.silver = Math.max(0, base.silver + prod.silver);
  base.lastUpdated = now;
  return base;
}

// ==================== 校验 / 归一化 ====================

/**
 * 对来自前端/数据库的 base 做基本归一化，防止脏数据
 */
export function normalizeBase(raw) {
  const b = raw && typeof raw === 'object' ? raw : {};
  return {
    silver: Math.max(0, Math.floor(Number(b.silver) || 0)),
    foodUsed: Math.max(0, Math.floor(Number(b.foodUsed) || 0)),
    buildings: Array.isArray(b.buildings) ? b.buildings.filter((x) => x && x.type) : [],
    units: Array.isArray(b.units) ? b.units.filter((x) => x && x.type) : [],
    provinces: Array.isArray(b.provinces) ? b.provinces.filter((id) => PROVINCE_BY_ID[id]) : [],
    enemyHp: b.enemyHp && typeof b.enemyHp === 'object' ? b.enemyHp : {},
    fallen: Array.isArray(b.fallen) ? b.fallen.map(Number).filter((n) => Number.isFinite(n)) : [],
    lastUpdated: Number(b.lastUpdated) || Date.now(),
    version: 2,
  };
}

// 导出供抽卡用
export function rollGeneral(rand = Math.random) {
  const r = rand();
  let tier = 'R';
  const w = { SSR: 0.05, SR: 0.25, R: 0.7 };
  if (r < w.SSR) tier = 'SSR';
  else if (r < w.SSR + w.SR) tier = 'SR';
  const pool = GENERAL_POOL.filter((g) => g.tier === tier);
  const g = pool[Math.floor(rand() * pool.length)];
  return { ...g };
}
