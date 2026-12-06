/**
 * 三国霸业 · 即时战略版 —— Cloudflare Worker 入口
 * 路由：
 *   /api/register  POST  注册主公（名号已存在则重置开新局；不带 reset 则续档）
 *   /api/state     POST  获取完整游戏状态（含 config 与离线结算）
 *   /api/action    POST  执行动作（build / demolish / train / deployHero / mine / sync / recruit / conquer）
 *   其他路径        由 ASSETS 静态资源处理（public/）
 */
import { PROVINCES, PROVINCE_BY_ID, BUILDINGS, UNITS, HERO_UNIT, MINES, MAP_W, MAP_H } from './data.js';
import {
  createBase,
  maxHp,
  foodCap,
  foodUsed,
  normalizeBase,
  settleOffline,
  rollGeneral,
} from './game.js';

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET,POST,OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type',
};

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', ...CORS_HEADERS },
  });
}

function ok(data) {
  return json({ ok: true, ...data });
}

function fail(message, status = 400, extra = {}) {
  return json({ ok: false, error: message, ...extra }, status);
}

/** 409：存档版本冲突（别处已更新） */
function conflict(rev) {
  return json({ ok: false, code: 'STALE', error: '存档已在别处更新，请重新同步', rev: Number(rev) || 0 }, 409);
}

/* ---------- P1：rev 列自动检测（老库首次请求时补列） ---------- */
let revReady = false;
let hasRev = false;
let hasBackup = false;
async function ensureRev(db) {
  if (revReady) return hasRev;
  try {
    const info = await db.prepare('PRAGMA table_info(players)').all();
    const names = (info.results || []).map((c) => c.name);
    hasRev = names.includes('rev');
    hasBackup = names.includes('base_backup');
    if (!hasRev) {
      try { await db.prepare('ALTER TABLE players ADD COLUMN rev INTEGER NOT NULL DEFAULT 0').run(); hasRev = true; } catch { /* 并发重复列，忽略 */ }
    }
    if (!hasBackup) {
      try { await db.prepare('ALTER TABLE players ADD COLUMN base_backup TEXT').run(); hasBackup = true; } catch { /* 同上 */ }
    }
    revReady = true;
  } catch {
    revReady = true; // 读不到表结构就降级运行，不再重试
  }
  return hasRev;
}

async function readJson(req) {
  try {
    return await req.json();
  } catch {
    return null;
  }
}

function safeParse(str, fallback) {
  try {
    return JSON.parse(str);
  } catch {
    return fallback;
  }
}

// ==================== 配置下发 ====================
function buildConfig() {
  return { MAP_W, MAP_H, MINES, PROVINCES, BUILDINGS, UNITS, HERO_UNIT };
}

// ==================== 地图位置校验 ====================

function tileFree(base, x, y, size, ignoreId) {
  // 地图边界
  if (x < 1 || y < 1 || x + size > MAP_W - 1 || y + size > MAP_H - 1) return false;
  // 不与现有建筑重叠
  for (const b of base.buildings) {
    if (b.id === ignoreId) continue;
    const s = (BUILDINGS[b.type] && BUILDINGS[b.type].size) || 1;
    if (x < b.x + s && x + size > b.x && y < b.y + s && y + size > b.y) return false;
  }
  // 不在银矿点上（建筑不能压矿）
  for (const m of MINES) {
    if (x <= m.x && m.x < x + size && y <= m.y && m.y < y + size) return false;
  }
  return true;
}

function inOwnedProvince(base, x, y) {
  for (const id of base.provinces) {
    const p = PROVINCE_BY_ID[id];
    if (!p) continue;
    if (x >= p.rect.x && x < p.rect.x + p.rect.w && y >= p.rect.y && y < p.rect.y + p.rect.h) return true;
  }
  return false;
}

// ==================== 状态组装 ====================

async function getFullState(db, playerId, vars) {
  const player = await db.prepare('SELECT * FROM players WHERE id=?').bind(playerId).first();
  if (!player) return null;
  let base = safeParse(player.base, null);
  if (!base || base.version !== 2 || !Array.isArray(base.buildings)) {
    // 旧档 / 空档：重置为新玩法开局（RTS 全新玩法）
    base = createBase(vars);
    await db.prepare('UPDATE players SET base=?, last_updated=? WHERE id=?').bind(JSON.stringify(base), Date.now(), playerId).run();
  } else {
    base = normalizeBase(base);
    settleOffline(base, vars);
    await db.prepare('UPDATE players SET base=?, last_updated=? WHERE id=?').bind(JSON.stringify(base), base.lastUpdated, playerId).run();
  }
  const generals = await db
    .prepare("SELECT id, name, tier, attack, defense, loyalty, cost, created_at FROM generals WHERE player_id=? ORDER BY CASE tier WHEN 'SSR' THEN 1 WHEN 'SR' THEN 2 ELSE 3 END, attack DESC")
    .bind(playerId)
    .all();
  const battles = await db
    .prepare('SELECT city, result, troops_lost, reward, detail, created_at FROM battle_logs WHERE player_id=? ORDER BY id DESC LIMIT 30')
    .bind(playerId)
    .all();

  const provinces = base.provinces;
  return {
    rev: Number(player.rev) || 0,
    player: {
      id: player.id,
      name: player.name,
      provinces,
      provinceCount: provinces.length,
      created_at: player.created_at,
      last_updated: base.lastUpdated,
      production: { silver: 0 }, // RTS 版离线产出已并入 base.silver
    },
    base: {
      silver: base.silver,
      foodCap: foodCap(base),
      foodUsed: foodUsed(base),
      buildings: base.buildings,
      units: base.units,
      enemyHp: base.enemyHp,
      fallen: base.fallen || [],
      provinces,
    },
    generals: generals.results,
    battles: battles.results,
    map: PROVINCES.map((p) => ({
      id: p.id,
      name: p.name,
      garrison: p.garrison,
      reward: p.reward,
      neighbors: p.neighbors,
      status: provinces.includes(p.id) ? 'owned' : 'locked',
      hp: provinces.includes(p.id) ? 0 : base.enemyHp[p.id] || 0,
    })),
    victory: provinces.length >= PROVINCES.length,
    config: buildConfig(),
  };
}

// ==================== 业务动作 ====================

async function handleAction(db, playerId, body, vars) {
  const player = await db.prepare('SELECT * FROM players WHERE id=?').bind(playerId).first();
  if (!player) return fail('主公不存在', 404);
  const rev = Number(player.rev) || 0;
  // 客户端版本对不上 = 它手里的存档已过期，拒绝写入（防止旧页面覆盖新进度）
  if (body.rev !== undefined && Number(body.rev) !== rev) return conflict(rev);
  let base = safeParse(player.base, null);
  if (!base || base.version !== 2) base = createBase(vars);
  else base = normalizeBase(base);
  if (!Array.isArray(base.fallen)) base.fallen = [];
  settleOffline(base, vars);

  const action = body.action;

  // ---- 建造 ----
  if (action === 'build') {
    const def = BUILDINGS[body.bId];
    if (!def) return fail('没有这种建筑');
    if (!def.require || base.buildings.some((b) => b.type === def.require)) {
      // 前置满足
    } else {
      return fail(`需先建造「${BUILDINGS[def.require].name}」`);
    }
    if (base.silver < def.cost) return fail('银两不足');
    const size = def.size;
    const x = Math.floor(Number(body.x));
    const y = Math.floor(Number(body.y));
    if (!inOwnedProvince(base, x, y)) return fail('只能在治下州郡建造');
    if (!tileFree(base, x, y, size)) return fail('此处无法建造（被占或压矿）');
    base.buildings.push({ id: `b_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`, type: body.bId, x, y, hp: def.hp });
    base.silver -= def.cost;
    const c1 = await saveOrConflict(db, playerId, base, rev);
    if (c1) return c1;
    return ok({ message: `${def.name}落成`, base: serializeBase(base), rev: rev + 1 });
  }

  // ---- 拆除（退 50%）----
  if (action === 'demolish') {
    const idx = base.buildings.findIndex((b) => b.id === body.bId);
    if (idx < 0) return fail('没有这座建筑');
    const def = BUILDINGS[base.buildings[idx].type];
    if (!def || def.type === 'camp') return fail('大营不可拆除');
    base.buildings.splice(idx, 1);
    base.silver += Math.floor(def.cost / 2);
    const c2 = await saveOrConflict(db, playerId, base, rev);
    if (c2) return c2;
    return ok({ message: `${def.name}已拆除`, base: serializeBase(base), rev: rev + 1 });
  }

  // ---- 造兵 ----
  if (action === 'train') {
    const def = UNITS[body.uId];
    if (!def) return fail('没有这种兵种');
    const needBuilding = ['spear', 'archer', 'wagon'].includes(body.uId) ? 'barracks' : 'stable';
    if (!base.buildings.some((b) => b.type === needBuilding)) {
      return fail(`需先建造「${BUILDINGS[needBuilding].name}」`);
    }
    if (base.silver < def.cost) return fail('银两不足');
    const cap = foodCap(base);
    if (foodUsed(base) + def.food > cap) return fail('粮草不足，无法维持更多兵马');
    base.units.push({ id: `u_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`, type: body.uId, hp: def.hp });
    base.silver -= def.cost;
    const c3 = await saveOrConflict(db, playerId, base, rev);
    if (c3) return c3;
    return ok({ message: `${def.name}入伍`, base: serializeBase(base), rev: rev + 1 });
  }

  // ---- 部署武将（英雄单位）----
  if (action === 'deployHero') {
    const g = await db.prepare('SELECT * FROM generals WHERE id=? AND player_id=?').bind(Number(body.gId), playerId).first();
    if (!g) return fail('没有这位武将');
    if ((base.fallen || []).map(Number).includes(Number(g.id))) return fail('这位武将已阵亡，此役不能再用');
    if (base.units.some((u) => u.heroId === g.id)) return fail('这位武将已在阵中');
    if (foodUsed(base) + HERO_UNIT.food > foodCap(base)) return fail('粮草不足，无法请出武将');
    const heroAtk = Math.round((Number(g.attack) || 70) * 0.75);
    const heroHp = 400 + Math.round((Number(g.defense) || 70) * 4);
    base.units.push({
      id: `h_${g.id}`,
      type: 'hero',
      heroId: g.id,
      heroName: g.name,
      hp: heroHp,
      maxHp: heroHp,
      atk: heroAtk,
      range: HERO_UNIT.range,
      speed: HERO_UNIT.speed,
    });
    const c4 = await saveOrConflict(db, playerId, base, rev);
    if (c4) return c4;
    return ok({ message: `${g.name}提刀上马，随军出征！`, base: serializeBase(base), rev: rev + 1 });
  }

  // ---- 辎重车交银（固定 30/趟，金额由服务端定，客户端不能报数）----
  if (action === 'mine') {
    const amount = 30;
    base.silver += amount;
    const c5 = await saveOrConflict(db, playerId, base, rev);
    if (c5) return c5;
    return ok({ message: `辎重车缴回银两 ${amount}`, base: serializeBase(base), rev: rev + 1 });
  }

  // ---- 攻占州郡（唯一的占领入口，服务端校验相邻与连通）----
  if (action === 'conquer') {
    const p = PROVINCE_BY_ID[String(body.provinceId || '')];
    if (!p || p.home) return fail('没有这个州郡');
    if (base.provinces.includes(p.id)) return fail('此州已在治下');
    if (!p.neighbors.some((n) => base.provinces.includes(n))) return fail('与治下州郡不相邻，无法出兵');
    const hp = Number(base.enemyHp[p.id]);
    if (!(hp <= 1)) return fail('敌营尚未攻破');
    base.provinces.push(p.id);
    delete base.enemyHp[p.id];
    const reward = Math.floor(p.garrison * 0.3);
    base.silver += reward;
    base.lastUpdated = Date.now();
    const c0 = await saveOrConflict(db, playerId, base, rev);
    if (c0) return c0;
    await db
      .prepare('INSERT INTO battle_logs (player_id, city, result, troops_lost, reward, detail, created_at) VALUES (?,?,?,?,?,?,?)')
      .bind(playerId, p.name, 'win', 0, reward, `攻克${p.name}，州郡归心，缴获银两 ${reward}。`, Date.now())
      .run();
    return ok({ message: `捷报！攻克${p.name}`, reward, base: serializeBase(base), rev: rev + 1 });
  }

  // ---- 战斗结束 / 定期同步（只接受“不会让存档变强”的变化）----
  if (action === 'sync') {
    const incoming = normalizeBase(body.base || {});
    const owned = base.provinces.slice();

    // 1) 州郡只能是已有州的子集：新增州必须走 conquer
    const provinces = incoming.provinces.filter((id) => owned.includes(id));

    // 2) 已阵亡武将只增不减
    const fallen = Array.from(new Set([
      ...(Array.isArray(base.fallen) ? base.fallen.map(Number) : []),
      ...(Array.isArray(incoming.fallen) ? incoming.fallen.map(Number) : []),
    ])).filter((id) => Number.isFinite(id) && id > 0);

    // 3) 建筑：类型合法、落在治下州、不压矿不重叠、血量不超上限、最多 80 座
    const buildings = [];
    for (const b of incoming.buildings) {
      const def = BUILDINGS[b.type];
      if (!def) continue;
      const x = Math.floor(Number(b.x)), y = Math.floor(Number(b.y));
      if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
      const view = { buildings, provinces };
      if (!inOwnedProvince(view, x, y)) continue;
      if (!tileFree(view, x, y, def.size, b.id)) continue;
      buildings.push({
        id: String(b.id || `b_${buildings.length}`),
        type: b.type, x, y,
        hp: Math.max(1, Math.min(def.hp, Math.floor(Number(b.hp) || def.hp))),
      });
      if (buildings.length >= 80) break;
    }

    // 4) 单位：类型合法、血量不超上限、最多 200 支
    //    P3：攻击/射程/速度一律由服务端按「武将卡面 / 兵种表」重算，客户端传什么都不认
    const heroStats = new Map();
    const gro = await db.prepare('SELECT id, name, attack, defense FROM generals WHERE player_id=?').bind(playerId).all();
    for (const g of ((gro && gro.results) || [])) heroStats.set(Number(g.id), g);
    const units = [];
    for (const u of incoming.units) {
      if (u.type === 'hero') {
        const hid = Number(u.heroId);
        if (fallen.includes(hid)) continue; // 已阵亡的武将不许再写回部队
        const g = heroStats.get(hid);
        if (!g) continue; // 没有这位武将，丢弃
        const maxHp = 400 + Math.round((Number(g.defense) || 70) * 4);
        units.push({
          id: String(u.id || `h_${g.id}`),
          type: 'hero', heroId: Number(g.id), heroName: g.name,
          hp: Math.max(1, Math.min(maxHp, Math.floor(Number(u.hp) || 1))),
          maxHp, atk: Math.round((Number(g.attack) || 70) * 0.75),
          range: HERO_UNIT.range, speed: HERO_UNIT.speed,
        });
      } else if (UNITS[u.type]) {
        const def = UNITS[u.type];
        units.push({
          id: String(u.id || `u_${units.length}`),
          type: u.type,
          hp: Math.max(1, Math.min(def.hp, Math.floor(Number(u.hp) || 1))),
          maxHp: def.hp, atk: def.atk, range: def.range, speed: def.speed,
        });
      } else {
        continue;
      }
      if (units.length >= 200) break;
    }

    // 5) 银两只能减少：产出只能走 mine / conquer，不能靠 sync 凭空加钱
    const silver = Math.max(0, Math.min(Math.floor(Number(base.silver) || 0), Math.floor(Number(incoming.silver) || 0)));

    // 6) 敌营血量只降不升、不低于 1；且只有“与治下相邻的州”允许变动，其余保持原值
    const enemyHp = {};
    for (const p of PROVINCES) {
      if (provinces.includes(p.id) || p.garrison <= 0) continue;
      const maxHp0 = p.garrison * 3;
      const old = Number.isFinite(Number(base.enemyHp[p.id])) ? Number(base.enemyHp[p.id]) : maxHp0;
      const inc = Number(incoming.enemyHp[p.id]);
      const isFrontline = (p.neighbors || []).some((n) => provinces.includes(n));
      const next = isFrontline && Number.isFinite(inc) ? Math.min(old, inc) : old;
      enemyHp[p.id] = Math.max(1, Math.floor(next));
    }

    base.silver = silver;
    base.buildings = buildings;
    base.units = units;
    base.provinces = provinces;
    base.fallen = fallen;
    base.enemyHp = enemyHp;
    base.foodUsed = Math.max(0, Math.floor(Number(incoming.foodUsed) || 0));
    base.lastUpdated = Date.now();

    const c7 = await saveOrConflict(db, playerId, base, rev);
    if (c7) return c7;
    return ok({ message: '军情已归档', base: serializeBase(base), rev: rev + 1 });
  }

  // ---- 招募武将（抽卡）----
  if (action === 'recruit') {
    const general = rollGeneral();
    const RECRUIT_COST = 200; // P3：招募固定 200 银，不再按卡面价格抽
    if (base.silver < RECRUIT_COST) return fail('银两不足，招募需 200 两', 400, { recruitCost: RECRUIT_COST });
    await db
      .prepare('INSERT INTO generals (player_id, name, tier, attack, defense, loyalty, cost, created_at) VALUES (?,?,?,?,?,?,?,?)')
      .bind(playerId, general.name, general.tier, general.attack, general.defense, general.loyalty, general.cost, Date.now())
      .run();
    base.silver -= RECRUIT_COST;
    const c6 = await saveOrConflict(db, playerId, base, rev);
    if (c6) return c6;
    return ok({ message: `${general.name}（${general.tier}）愿效犬马之劳！·花银 200 两`, general, base: serializeBase(base), rev: rev + 1 });
  }

  return fail('未知操作');
}

function serializeBase(base) {
  return {
    silver: base.silver,
    foodCap: foodCap(base),
    foodUsed: foodUsed(base),
    buildings: base.buildings,
    units: base.units,
    enemyHp: base.enemyHp,
    fallen: base.fallen || [],
  };
}

/** 乐观锁写入：只有当前 rev 仍等于读档时的 rev 才写入，返回是否成功 */
async function saveBase(db, playerId, base, rev) {
  if (!hasRev) {
    // 降级：库还没补 rev 列（DDL 被拒），退回旧写法
    await db
      .prepare('UPDATE players SET base=?, last_updated=? WHERE id=?')
      .bind(JSON.stringify(base), Date.now(), playerId)
      .run();
    return true;
  }
  const res = await db
    .prepare('UPDATE players SET base=?, last_updated=?, rev=COALESCE(rev,0)+1 WHERE id=? AND COALESCE(rev,0)=?')
    .bind(JSON.stringify(base), Date.now(), playerId, Number(rev) || 0)
    .run();
  return Number(res.meta && res.meta.changes) > 0;
}

/** 写入成功返回 null；失败返回 409 Response（附带最新 rev） */
async function saveOrConflict(db, playerId, base, rev) {
  const saved = await saveBase(db, playerId, base, rev);
  if (saved) return null;
  const cur = await db.prepare('SELECT COALESCE(rev,0) AS rev FROM players WHERE id=?').bind(playerId).first();
  return conflict(cur && cur.rev);
}

// ==================== 路由 ====================
export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: CORS_HEADERS });
    }
    await ensureRev(env.DB);

    // 注册 / 登录
    if (url.pathname === '/api/register' && request.method === 'POST') {
      const body = await readJson(request);
      const name = String(body?.name || '').trim().slice(0, 12);
      if (!name) return fail('请留下主公名号');
      const reset = body?.reset === true;
      const dup = await env.DB.prepare('SELECT id, name, base FROM players WHERE name=?').bind(name).first();

      // 点「入主中原」= 主动重置：旧档写入 base_backup，直接开新局（武将一并清空）
      if (dup && reset) {
        const fresh = createBase(env);
        try { await env.DB.prepare('DELETE FROM generals WHERE player_id=?').bind(dup.id).run(); } catch { /* 表不存在时忽略 */ }
        if (hasRev && hasBackup) {
          await env.DB
            .prepare('UPDATE players SET base=?, base_backup=?, last_updated=?, rev=0 WHERE id=?')
            .bind(JSON.stringify(fresh), dup.base || null, Date.now(), dup.id)
            .run();
        } else {
          await env.DB
            .prepare('UPDATE players SET base=?, last_updated=? WHERE id=?')
            .bind(JSON.stringify(fresh), Date.now(), dup.id)
            .run();
        }
        return ok({ playerId: dup.id, name: dup.name, reset: true });
      }

      if (dup) return ok({ playerId: dup.id, name: dup.name, resumed: true });
      const now = Date.now();
      const base = createBase(env);
      const res = await env.DB
        .prepare('INSERT INTO players (name, silver, grain, troops, morale, capital, provinces, base, last_updated, created_at) VALUES (?,?,?,?,?,?,?,?,?,?)')
        .bind(
          name,
          Number(env.BASE_SILVER) || 1500,
          Number(env.BASE_GRAIN) || 1500,
          Number(env.BASE_TROOPS) || 500,
          Number(env.BASE_MORALE) || 100,
          '许昌',
          JSON.stringify(['yuzhou']),
          JSON.stringify(base),
          now,
          now
        )
        .run();
      return ok({ playerId: res.meta.last_row_id, name, reset: true });
    }

    // 游戏状态
    if (url.pathname === '/api/state' && request.method === 'POST') {
      const body = await readJson(request);
      const playerId = Number(body?.playerId);
      if (!playerId) return fail('参数不完整');
      const state = await getFullState(env.DB, playerId, env);
      if (!state) return fail('主公不存在', 404);
      return ok({ state });
    }

    // 执行动作
    if (url.pathname === '/api/action' && request.method === 'POST') {
      const body = await readJson(request);
      const playerId = Number(body?.playerId);
      if (!playerId || !body?.action) return fail('参数不完整');
      return handleAction(env.DB, playerId, body, env);
    }

    // 其余请求交给静态资源（public/）
    return env.ASSETS.fetch(request);
  },
};
