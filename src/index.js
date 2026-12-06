/**
 * 三国霸业 · 即时战略版 —— Cloudflare Worker 入口
 * 路由：
 *   /api/register  POST  注册主公（名号已存在则直接登录继续；旧档自动重置为新玩法）
 *   /api/state     POST  获取完整游戏状态（含 config 与离线结算）
 *   /api/action    POST  执行动作（build / demolish / train / deployHero / mine / sync / recruit）
 *   /api/leaderboard GET 天下排行榜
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
  let base = safeParse(player.base, null);
  if (!base || base.version !== 2) base = createBase(vars);
  else base = normalizeBase(base);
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
    await saveBase(db, playerId, base);
    return ok({ message: `${def.name}落成`, base: serializeBase(base) });
  }

  // ---- 拆除（退 50%）----
  if (action === 'demolish') {
    const idx = base.buildings.findIndex((b) => b.id === body.bId);
    if (idx < 0) return fail('没有这座建筑');
    const def = BUILDINGS[base.buildings[idx].type];
    if (!def || def.type === 'camp') return fail('大营不可拆除');
    base.buildings.splice(idx, 1);
    base.silver += Math.floor(def.cost / 2);
    await saveBase(db, playerId, base);
    return ok({ message: `${def.name}已拆除`, base: serializeBase(base) });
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
    await saveBase(db, playerId, base);
    return ok({ message: `${def.name}入伍`, base: serializeBase(base) });
  }

  // ---- 部署武将（英雄单位）----
  if (action === 'deployHero') {
    const g = await db.prepare('SELECT * FROM generals WHERE id=? AND player_id=?').bind(Number(body.gId), playerId).first();
    if (!g) return fail('没有这位武将');
    if (base.units.some((u) => u.heroId === g.id)) return fail('这位武将已在阵中');
    if (foodUsed(base) + HERO_UNIT.food > foodCap(base)) return fail('粮草不足，无法请出武将');
    base.units.push({
      id: `h_${g.id}`,
      type: 'hero',
      heroId: g.id,
      heroName: g.name,
      hp: HERO_UNIT.hp,
      atk: HERO_UNIT.atk,
      range: HERO_UNIT.range,
      speed: HERO_UNIT.speed,
    });
    await saveBase(db, playerId, base);
    return ok({ message: `${g.name}提刀上马，随军出征！`, base: serializeBase(base) });
  }

  // ---- 辎重车交银（每趟 1~50）----
  if (action === 'mine') {
    const amount = Math.min(50, Math.max(1, Math.floor(Number(body.amount) || 0)));
    base.silver += amount;
    await saveBase(db, playerId, base);
    return ok({ message: `辎重车缴回银两 ${amount}`, base: serializeBase(base) });
  }

  // ---- 战斗结束 / 定期同步（全量覆盖本地状态）----
  if (action === 'sync') {
    const incoming = normalizeBase(body.base || {});
    const prevProvinces = new Set(base.provinces);
    base = incoming;
    base.silver = Math.max(0, base.silver);
    base.lastUpdated = Date.now();
    // 占领检测：与旧存档相比新增的州（需相邻，防越级占领）
    const newly = [];
    for (const id of base.provinces) {
      if (prevProvinces.has(id)) continue;
      const p = PROVINCE_BY_ID[id];
      if (!p || p.home) continue;
      if (p.neighbors.some((n) => prevProvinces.has(n) || base.provinces.includes(n))) {
        newly.push(p);
      }
    }
    // enemyHp 中也可能存在 hp<=0 的待归附州（兼容旧同步格式）
    for (const id of Object.keys(incoming.enemyHp || {})) {
      const p = PROVINCE_BY_ID[id];
      if (p && (incoming.enemyHp[id] || 0) <= 0 && !base.provinces.includes(id)) {
        if (p.neighbors.some((n) => base.provinces.includes(n))) {
          base.provinces.push(id);
          newly.push(p);
        }
      }
    }
    delete base.enemyHp;
    base.enemyHp = {};
    for (const p of PROVINCES) {
      if (!base.provinces.includes(p.id) && p.garrison > 0) {
        base.enemyHp[p.id] = Math.max(1, Math.floor(Number(incoming.enemyHp[p.id]) || p.garrison * 3));
      }
    }
    await saveBase(db, playerId, base);
    if (newly.length) {
      for (const p of newly) {
        const reward = Math.floor(p.garrison * 0.3);
        await db
          .prepare('INSERT INTO battle_logs (player_id, city, result, troops_lost, reward, detail, created_at) VALUES (?,?,?,?,?,?,?)')
          .bind(playerId, `${p.name}`, 'win', 0, reward, `攻克${p.name}，州郡归心，缴获银两 ${reward}。`, Date.now())
          .run();
      }
    }
    return ok({ message: newly.length ? `捷报！新据 ${newly.map((p) => p.name).join('、')}` : '军情已归档', base: serializeBase(base) });
  }

  // ---- 招募武将（抽卡）----
  if (action === 'recruit') {
    const general = rollGeneral();
    if (base.silver < general.cost) return fail('银两不足，招募失败', 400, { recruitCost: general.cost });
    await db
      .prepare('INSERT INTO generals (player_id, name, tier, attack, defense, loyalty, cost, created_at) VALUES (?,?,?,?,?,?,?,?)')
      .bind(playerId, general.name, general.tier, general.attack, general.defense, general.loyalty, general.cost, Date.now())
      .run();
    base.silver -= general.cost;
    await saveBase(db, playerId, base);
    return ok({ message: `${general.name}（${general.tier}）愿效犬马之劳！`, general, base: serializeBase(base) });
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
  };
}

async function saveBase(db, playerId, base) {
  await db
    .prepare('UPDATE players SET base=?, last_updated=? WHERE id=?')
    .bind(JSON.stringify(base), Date.now(), playerId)
    .run();
}

// ==================== 路由 ====================
export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: CORS_HEADERS });
    }

    // 注册 / 登录
    if (url.pathname === '/api/register' && request.method === 'POST') {
      const body = await readJson(request);
      const name = String(body?.name || '').trim().slice(0, 12);
      if (!name) return fail('请留下主公名号');
      const dup = await env.DB.prepare('SELECT id, name FROM players WHERE name=?').bind(name).first();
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
      return ok({ playerId: res.meta.last_row_id, name });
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

    // 排行榜
    if (url.pathname === '/api/leaderboard' && request.method === 'GET') {
      const rows = await env.DB
        .prepare('SELECT id, name, base FROM players')
        .all();
      const list = rows.results
        .map((r) => {
          const base = safeParse(r.base, null);
          const provinces = base && Array.isArray(base.provinces) ? base.provinces.length : 0;
          return { id: r.id, name: r.name, provinces, silver: base ? base.silver : 0 };
        })
        .sort((a, b) => b.provinces - a.provinces || b.silver - a.silver)
        .slice(0, 20)
        .map((r, i) => ({ rank: i + 1, ...r }));
      return ok({ list });
    }

    // 其余请求交给静态资源（public/）
    return env.ASSETS.fetch(request);
  },
};
