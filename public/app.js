/**
 * 三国霸业 · 即时战略版 —— 前端 Canvas RTS 引擎
 * 玩法：红警式基地经营 + 兵种克制实时战斗 + 推平十三州敌营
 * 架构：单人 PvE，实时模拟全在前端；后端 Worker 仅负责存档（D1）
 */
'use strict';

/* ==================== 工具 ==================== */
const $ = (sel) => document.querySelector(sel);
const dist = (ax, ay, bx, by) => Math.hypot(ax - bx, ay - by);

async function post(url, body) {
  const r = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  return r.json();
}

/* ==================== 全局状态 ==================== */
const CELL = 32;
const state = {
  playerId: null,
  name: null,
  rev: 0,          // 存档版本号（服务端乐观锁）
  config: null,
  base: null,
  generals: [],
  battles: [],
  provinces: [],
  victory: false,
  // 运行时实体
  buildings: [],   // 玩家建筑 {id,type,x,y,hp,maxHp,side:'player'}
  units: [],       // 玩家单位（含英雄）{id,type,x,y,hp,maxHp,side:'player',...}
  camps: [],       // 敌营 {provinceId,x,y,hp,maxHp,active,towers:[],guards:[],p}
  projectiles: [],
  particles: [],
};

const ui = {
  selected: [],        // 选中单位
  selectedBuilding: null,
  placeMode: null,     // {type,size}
  camera: { ox: 0, oy: 0, zoom: 0.5, initialized: false },
  dragStart: null,
  dragEnd: null,
  panning: false,
  lastPan: null,
  mouseX: 0,
  mouseY: 0,
  syncTimer: null,
};

/* ==================== 存档版本（P1 乐观锁） ==================== */
function adoptRev(r) {
  if (r && Number.isFinite(Number(r.rev))) state.rev = Number(r.rev);
}
let staleShownAt = 0;
function onStale(r) {
  if (r && r.code === 'STALE') {
    // 写请求已串行化，正常不会再撞车；真撞上就静默重载，20 秒内最多提示一次
    const now = Date.now();
    if (now - staleShownAt > 20000) { toast('刚同步过存档，正在刷新…'); staleShownAt = now; }
    loadState();
    return true;
  }
  return false;
}

/* 所有写请求排成一队：同一时刻只有一个在飞，且用最新的 rev，避免互相踩 */
let writeChain = Promise.resolve();
function enqueueWrite(fn) {
  const p = writeChain.then(fn, fn);
  writeChain = p.catch(() => {});
  return p;
}
function act(body) {
  return enqueueWrite(() => post('/api/action', { playerId: state.playerId, rev: state.rev, ...body }));
}

/* ==================== 配置 ==================== */
function cfgBuildings() { return state.config.BUILDINGS; }
function cfgUnits() { return state.config.UNITS; }
function cfgProvince(id) { return state.config.PROVINCES.find((p) => p.id === id); }

/* ==================== 登录 ==================== */
async function enterGame() {
  const name = $('#player-name').value.trim();
  if (!name) { $('#login-msg').textContent = '请留下主公名号'; return; }
  // 点「入主中原」= 主动开新局（刷新页面不会重置）
  const r = await post('/api/register', { name, reset: true });
  if (!r.ok) { $('#login-msg').textContent = r.error || '进入失败'; return; }
  state.playerId = r.playerId;
  state.name = r.name;
  localStorage.setItem('sg_player', JSON.stringify({ id: r.playerId, name: r.name }));
  await loadState();
  $('#login-overlay').classList.add('hidden');
  $('#game').classList.remove('hidden');
  resizeCanvas();
  startLoop();
  if (r.reset) setTimeout(() => toast('新的一局，汉室待兴', 5000), 300);
}

async function loadState() {
  const r = await post('/api/state', { playerId: state.playerId });
  if (!r.ok || !r.state) return;
  const s = r.state;
  state.rev = Number(s.rev) || 0;
  state.config = s.config;
  state.base = s.base;
  state.generals = s.generals;
  state.battles = s.battles;
  state.provinces = s.player.provinces;
  state.victory = s.victory;
  state.fallen = Array.isArray(s.base && s.base.fallen) ? s.base.fallen.map(Number) : (state.fallen || []);
  rebuildWorld();
  renderUI();
}

/* ==================== 音效（Web Audio 合成，无需音频文件） ==================== */
let AC = null;
let lastHitSfx = 0;
function ensureAudio() {
  if (AC) return AC;
  const Ctx = window.AudioContext || window.webkitAudioContext;
  if (!Ctx) return null;
  try { AC = new Ctx(); } catch (e) { AC = null; }
  return AC;
}
function beep(freq, dur, type = 'sine', vol = 0.05, delay = 0, slideTo = 0) {
  const ac = ensureAudio();
  if (!ac) return;
  if (ac.state === 'suspended') ac.resume();
  const t0 = ac.currentTime + delay;
  const o = ac.createOscillator();
  const g = ac.createGain();
  o.type = type;
  o.frequency.setValueAtTime(freq, t0);
  if (slideTo) o.frequency.exponentialRampToValueAtTime(slideTo, t0 + dur);
  g.gain.setValueAtTime(vol, t0);
  g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
  o.connect(g);
  g.connect(ac.destination);
  o.start(t0);
  o.stop(t0 + dur + 0.02);
}
function sfx(kind) {
  try {
  switch (kind) {
    case 'enter': beep(392, 0.12, 'triangle', 0.06); beep(523, 0.18, 'triangle', 0.06, 0.1); break;
    case 'click': beep(660, 0.05, 'square', 0.03); break;
    case 'build': beep(180, 0.16, 'square', 0.05); beep(240, 0.12, 'square', 0.045, 0.12); break;
    case 'train': beep(440, 0.1, 'triangle', 0.05); beep(560, 0.1, 'triangle', 0.045, 0.09); break;
    case 'coin': beep(1180, 0.07, 'sine', 0.05); beep(1560, 0.1, 'sine', 0.04, 0.07); break;
    case 'hit': {
      const now = performance.now();
      if (now - lastHitSfx < 120) return;
      lastHitSfx = now;
      beep(120 + Math.random() * 40, 0.05, 'sawtooth', 0.035);
      break;
    }
    case 'death': beep(220, 0.3, 'sawtooth', 0.05, 0, 70); break;
    case 'conquer':
      beep(523, 0.12, 'triangle', 0.06);
      beep(659, 0.12, 'triangle', 0.06, 0.12);
      beep(784, 0.2, 'triangle', 0.07, 0.24);
      break;
    case 'win':
      beep(523, 0.15, 'triangle', 0.06); beep(659, 0.15, 'triangle', 0.06, 0.15);
      beep(784, 0.15, 'triangle', 0.07, 0.3); beep(1046, 0.35, 'triangle', 0.08, 0.45);
      break;
  }
  } catch (e) { /* 没有声卡或浏览器禁播放时静默跳过，绝不打断游戏 */ }
}
document.addEventListener('pointerdown', () => { ensureAudio(); }, { once: true });

/* ==================== 世界构建 ==================== */
function homePos() {
  const home = state.config.PROVINCES.find((p) => p.home);
  return { x: home.camp.x, y: home.camp.y };
}

function spawnAroundCamp(idx) {
  const camp = state.buildings.find((b) => b.type === 'camp');
  if (!camp) return homePos();
  const size = (cfgBuildings().camp && cfgBuildings().camp.size) || 3;
  if (obstacleGrid === null) obstacleGrid = buildObstacleGrid();
  const { MAP_W, MAP_H } = state.config;
  const cx = camp.x + size / 2, cy = camp.y + size / 2;
  // 从大营外圈向外找空地：营地本身是障碍，单位绝不放在营里（否则出不来）
  for (let r = size / 2 + 1.2; r < size / 2 + 8; r += 0.9) {
    for (let k = 0; k < 8; k++) {
      const a = (k / 8) * Math.PI * 2 + idx * 0.7;
      const x = cx + Math.cos(a) * r, y = cy + Math.sin(a) * r;
      const gx = Math.floor(x), gy = Math.floor(y);
      if (gx < 0 || gy < 0 || gx >= MAP_W || gy >= MAP_H) continue;
      if (obstacleGrid[gy * MAP_W + gx]) continue;
      return { x, y };
    }
  }
  return { x: cx, y: cy + size / 2 + 1.2 };
}

function rebuildWorld() {
  const cfgB = cfgBuildings();
  const cfgU = cfgUnits();
  const home = homePos();

  state.buildings = (state.base.buildings || []).map((b) => {
    const def = cfgB[b.type];
    return { ...b, maxHp: def ? def.hp : 100, side: 'player' };
  });

  // 玩家单位：放到大营外圈的空地（营里是障碍，放里面就出不来）
  rebuildCamps();
  obstacleGrid = buildObstacleGrid();
  state.units = (state.base.units || [])
    .filter((u) => u.type !== 'hero' || !(state.fallen || []).includes(Number(u.heroId)))
    .map((u, i) => {
    const def = cfgU[u.type];
    const spot = spawnAroundCamp(i);
    return {
      ...u,
      maxHp: u.type === 'hero' ? (Number(u.maxHp) || u.hp || state.config.HERO_UNIT.hp) : def ? def.hp : 100,
      atk: u.type === 'hero' ? (Number(u.atk) || state.config.HERO_UNIT.atk) : def ? def.atk : 0,
      range: u.type === 'hero' ? state.config.HERO_UNIT.range : def ? def.range : 0,
      speed: u.type === 'hero' ? state.config.HERO_UNIT.speed : def ? def.speed : 1,
      food: u.type === 'hero' ? state.config.HERO_UNIT.food : def ? def.food : 0,
      vs: def ? def.vs || [] : [],
      strongMul: def ? def.strongMul || 1 : 1,
      vsBuilding: def ? def.vsBuilding || 1 : state.config.HERO_UNIT.vsBuilding,
      miner: !!(def && def.miner),
      x: spot.x,
      y: spot.y,
      side: 'player',
      cd: 0,
      target: null,
      order: null,
      path: null,
      pathIdx: 0,
      dead: false,
      mineKey: null,
      minePhase: 'go',
      mineTimer: 0,
    };
  });
}

function rebuildCamps() {
  state.camps = [];
  for (const p of state.config.PROVINCES) {
    if (p.home || state.provinces.includes(p.id)) continue;
    const maxHp = p.garrison * 3;
    const hp = Math.max(1, Math.floor((state.base.enemyHp || {})[p.id] || maxHp));
    const active = (p.neighbors || []).some((n) => state.provinces.includes(n));
    const camp = {
      provinceId: p.id,
      p,
      x: p.camp.x,
      y: p.camp.y,
      hp,
      maxHp,
      active,
      towers: [],
      guards: [],
    };
    const nTower = Math.max(1, Math.min(4, Math.round(p.garrison / 800)));
    const offsets = [[-3, -3], [3, -3], [-3, 3], [3, 3]];
    for (let i = 0; i < nTower; i++) {
      camp.towers.push({
        id: `t_${p.id}_${i}`, type: 'tower', x: p.camp.x + offsets[i][0], y: p.camp.y + offsets[i][1],
        hp: 800, maxHp: 800, side: 'enemy', campId: p.id, cd: 0, atk: 48, range: 6,
      });
    }
    const spear = Math.max(1, Math.ceil(p.garrison / 550));
    const archer = Math.max(1, Math.ceil(p.garrison / 800));
    let idx = 0;
    const mkGuard = (type, atk, hp, range, speed, vs) => ({
      id: `g_${p.id}_${idx++}`, type, x: p.camp.x + (idx % 2 ? 2 : -2), y: p.camp.y + (idx % 3 ? 2 : -2),
      hp, maxHp: hp, atk, range, speed, vs: vs || [], strongMul: 2, vsBuilding: 0.6,
      side: 'enemy', campId: p.id, cd: 0, target: null, order: null,
      path: null, pathIdx: 0, pathDirty: false,
      patrolX: p.camp.x + (Math.random() * 6 - 3), patrolY: p.camp.y + (Math.random() * 6 - 3),
      patrolTimer: 0,
    });
    const uSpear = cfgUnits().spear, uArcher = cfgUnits().archer;
    for (let i = 0; i < spear; i++) camp.guards.push(mkGuard('spear', uSpear.atk, uSpear.hp, uSpear.range, uSpear.speed, uSpear.vs));
    for (let i = 0; i < archer; i++) camp.guards.push(mkGuard('archer', uArcher.atk, uArcher.hp, uArcher.range, uArcher.speed, uArcher.vs));
    state.camps.push(camp);
  }
}

/* ==================== 寻路（BFS） ==================== */
let obstacleGrid = null;
function buildObstacleGrid() {
  const { MAP_W, MAP_H } = state.config;
  const grid = new Uint8Array(MAP_W * MAP_H);
  const mark = (x, y, s) => {
    for (let dx = 0; dx < s; dx++) for (let dy = 0; dy < s; dy++) {
      const gx = x + dx, gy = y + dy;
      if (gx >= 0 && gy >= 0 && gx < MAP_W && gy < MAP_H) grid[gy * MAP_W + gx] = 1;
    }
  };
  for (const b of state.buildings) {
    const def = cfgBuildings()[b.type];
    mark(Math.floor(b.x), Math.floor(b.y), def ? def.size : 1);
  }
  for (const c of state.camps) {
    mark(c.x - 1, c.y - 1, 3); // 敌营大营占地
    for (const t of c.towers) mark(Math.floor(t.x), Math.floor(t.y), 1);
  }
  return grid;
}

const SQRT2 = 1.4142135623730951;

function findPath(sx, sy, tx, ty) {
  const { MAP_W, MAP_H } = state.config;
  if (obstacleGrid === null) obstacleGrid = buildObstacleGrid();
  const sx0 = Math.floor(sx), sy0 = Math.floor(sy);
  let tx0 = Math.floor(tx), ty0 = Math.floor(ty);
  if (tx0 < 0 || ty0 < 0 || tx0 >= MAP_W || ty0 >= MAP_H) return null;
  if (obstacleGrid[ty0 * MAP_W + tx0]) {
    const found = nearestFree(tx0, ty0, 4);
    if (!found) return null;
    tx0 = found.x; ty0 = found.y;
  }
  if (sx0 === tx0 && sy0 === ty0) return [];

  const N = MAP_W * MAP_H;
  const distArr = new Float64Array(N).fill(Infinity);
  const prev = new Int32Array(N).fill(-2);
  const startIdx = sy0 * MAP_W + sx0;
  const target = ty0 * MAP_W + tx0;
  distArr[startIdx] = 0;

  // 小根堆（八方向带权，等权 BFS 会把斜走算便宜，路径会贴墙角）
  const heap = [[0, startIdx]];
  const push = (d, n) => {
    heap.push([d, n]);
    let i = heap.length - 1;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (heap[p][0] <= heap[i][0]) break;
      const t = heap[p]; heap[p] = heap[i]; heap[i] = t;
      i = p;
    }
  };
  const pop = () => {
    const top = heap[0];
    const last = heap.pop();
    if (heap.length) {
      heap[0] = last;
      let i = 0;
      while (true) {
        const l = 2 * i + 1, r = l + 1;
        let m = i;
        if (l < heap.length && heap[l][0] < heap[m][0]) m = l;
        if (r < heap.length && heap[r][0] < heap[m][0]) m = r;
        if (m === i) break;
        const t = heap[m]; heap[m] = heap[i]; heap[i] = t;
        i = m;
      }
    }
    return top;
  };

  const dirs = [
    [1, 0, 1], [-1, 0, 1], [0, 1, 1], [0, -1, 1],
    [1, 1, SQRT2], [1, -1, SQRT2], [-1, 1, SQRT2], [-1, -1, SQRT2],
  ];
  let guard = 0;
  while (heap.length && guard++ < N * 8) {
    const [d0, cur] = pop();
    if (d0 > distArr[cur]) continue;
    if (cur === target) break;
    const cx = cur % MAP_W, cy = Math.floor(cur / MAP_W);
    for (const [dx, dy, cost] of dirs) {
      const nx = cx + dx, ny = cy + dy;
      if (nx < 0 || ny < 0 || nx >= MAP_W || ny >= MAP_H) continue;
      const ni = ny * MAP_W + nx;
      if (obstacleGrid[ni]) continue;
      if (dx && dy) {
        // 斜走不许从两堵墙的夹缝里钻过去
        if (obstacleGrid[cy * MAP_W + nx] || obstacleGrid[ny * MAP_W + cx]) continue;
      }
      const nd = d0 + cost;
      if (nd < distArr[ni]) {
        distArr[ni] = nd;
        prev[ni] = cur;
        push(nd, ni);
      }
    }
  }
  if (!Number.isFinite(distArr[target])) return null;

  const path = [];
  let cur = target, child = -1;
  while (cur !== startIdx && cur >= 0) {
    const gx = cur % MAP_W, gy = Math.floor(cur / MAP_W);
    let diag = false;
    if (child >= 0) {
      const cx0 = child % MAP_W, cy0 = Math.floor(child / MAP_W);
      diag = Math.abs(cx0 - gx) === 1 && Math.abs(cy0 - gy) === 1;
    }
    path.push({ x: gx, y: gy, diag });
    child = cur;
    cur = prev[cur];
    if (cur === -2) break;
  }
  path.reverse();
  return path;
}

function nearestFree(x, y, radius) {
  const { MAP_W, MAP_H } = state.config;
  for (let r = 0; r <= radius; r++) {
    for (let dx = -r; dx <= r; dx++) for (let dy = -r; dy <= r; dy++) {
      const nx = x + dx, ny = y + dy;
      if (nx < 0 || ny < 0 || nx >= MAP_W || ny >= MAP_H) continue;
      if (!obstacleGrid[ny * MAP_W + nx]) return { x: nx, y: ny };
    }
  }
  return null;
}

/* ==================== 命令 ==================== */
function commandMove(units, tx, ty, attackTarget) {
  obstacleGrid = buildObstacleGrid();
  for (const u of units) {
    u.order = attackTarget ? { kind: 'attack', targetId: attackTarget.id } : { kind: 'move', tx, ty };
    u.target = attackTarget || null;
    if (!attackTarget) {
      u.path = findPath(u.x, u.y, tx, ty);
      u.pathIdx = 0;
    }
  }
}

function commandAttack(units, target) {
  for (const u of units) {
    u.order = { kind: 'attack', targetId: target.id };
    u.target = target;
  }
}

/* ==================== 伤害 ==================== */
function damageOf(attacker, target) {
  let dmg = attacker.atk || 0;
  if (target.type && (attacker.vs || []).includes(target.type)) dmg *= attacker.strongMul || 2;
  if (target.isBuilding || target.tower) dmg *= attacker.vsBuilding || 1;
  return dmg;
}

/* ==================== 敌人查找 ==================== */
function enemyTargetsFor(unit, maxRange) {
  const list = [];
  for (const c of state.camps) {
    if (!c.active) continue;
    for (const g of c.guards) {
      if (g.hp <= 0) continue;
      const d = dist(unit.x, unit.y, g.x, g.y);
      if (d <= maxRange + 0.5) list.push(Object.assign(g, { dist: d }));
    }
    const dC = dist(unit.x, unit.y, c.x, c.y);
    if (dC <= maxRange + 2) list.push(Object.assign(c, { isBuilding: true, isCamp: true, id: `camp_${c.provinceId}`, type: 'camp', dist: dC }));
    for (const t of c.towers) {
      const dT = dist(unit.x, unit.y, t.x, t.y);
      if (dT <= maxRange + 1) list.push(Object.assign(t, { isBuilding: true, tower: true, dist: dT }));
    }
  }
  return list.sort((a, b) => a.dist - b.dist);
}

/* ==================== 战斗执行 ==================== */
function attackTarget(attacker, target) {
  if (!target || target.hp <= 0) return;
  const dmg = damageOf(attacker, target);
  target.hp = Math.max(0, target.hp - dmg);
  addParticle(target.x, target.y, dmg > 20 ? '#ff7043' : '#ffd54f');
  sfx('hit');
  if (target.hp <= 0) {
    if (target.isCamp) {
      conquerCamp(target);
    } else if (target.isBuilding || target.tower) {
      if (target.tower) {
        const camp = state.camps.find((c) => c.provinceId === target.campId);
        if (camp) camp.towers = camp.towers.filter((t) => t.id !== target.id);
      } else if (target.side === 'player') {
        state.buildings = state.buildings.filter((b) => b.id !== target.id);
        toast('我方建筑被毁！', 3000);
      }
    } else if (target.side === 'player') {
      killPlayerUnit(target);
    } else if (target.side === 'enemy') {
      const camp = state.camps.find((c) => c.provinceId === target.campId);
      if (camp) camp.guards = camp.guards.filter((g) => g.id !== target.id);
    }
  }
}

function killPlayerUnit(unit) {
  if (unit.type === 'hero') {
    // P3：武将阵亡不可复活，直接进阵亡名单并立刻归档
    const hid = Number(unit.heroId);
    if (hid && !(state.fallen || []).includes(hid)) {
      state.fallen = state.fallen || [];
      state.fallen.push(hid);
    }
    unit.dead = true;
    state.units = state.units.filter((u) => u.id !== unit.id);
    sfx('death');
    toast(`${unit.heroName || '武将'}阵亡！此将不能再上阵`, 4000);
    if (state.playerId) syncNow();
  } else {
    unit.dead = true;
    state.units = state.units.filter((u) => u.id !== unit.id);
  }
  ui.selected = ui.selected.filter((u) => u.id !== unit.id);
}

async function conquerCamp(camp) {
  if (camp.conquering) return; // 15 个英雄同时把血打空会重复触发，只认第一次
  camp.conquering = true;
  camp.hp = 1; // 不能给 0：sync 只允许存到 1，清零必须由服务端 conquer 完成
  camp.active = false;
  await syncNow(); // 先把“敌营已破”落库
  const r = await act({ action: 'conquer', provinceId: camp.provinceId });
  if (onStale(r)) return;
  if (!r.ok) { camp.conquering = false; toast(r.error || '占领失败'); loadState(); return; }
  adoptRev(r);
  state.base.silver = r.base.silver;
  state.provinces.push(camp.provinceId);
  state.camps = state.camps.filter((c) => c.provinceId !== camp.provinceId);
  sfx('conquer');
  toast(`捷报！攻克${camp.p.name}，州郡归心，缴获银两 ${r.reward}`, 6000);
  if (state.provinces.length >= state.config.PROVINCES.length) {
    state.victory = true;
    sfx('win');
    toast('天下归一！主公一统十三州！', 10000);
  }
  for (const c of state.camps) {
    c.active = (c.p.neighbors || []).some((n) => state.provinces.includes(n));
  }
  pushBattle('win', camp.p);
  renderUI();
}

/* ==================== 粒子 ==================== */
function addParticle(x, y, color) {
  state.particles.push({ x, y, color, t: 0.35, vy: -0.02 });
}

/* ==================== 主循环 ==================== */
let lastTs = 0;
let elapsed = 0;
let loopStarted = false;
function startLoop() {
  if (loopStarted) return;
  loopStarted = true;
  lastTs = performance.now();
  requestAnimationFrame(frame);
  ui.syncTimer = setInterval(() => syncNow(), 60000);
}

function frame(ts) {
  const dt = Math.min(0.1, (ts - lastTs) / 1000);
  lastTs = ts;
  elapsed += dt;
  update(dt);
  render();
  requestAnimationFrame(frame);
}

/* ==================== 更新逻辑 ==================== */
function update(dt) {
  obstacleGrid = null;
  updatePlayerUnits(dt);
  updateGuards(dt);
  updateTowers(dt);
  updateProjectiles(dt);
  updateParticles(dt);
}

function updatePlayerUnits(dt) {
  for (const u of state.units) {
    if (u.dead) continue;
    if (u.cd > 0) u.cd -= dt;
    // 索敌：无目标或目标死亡 → 找射程内敌人（移动中也自动停下开火）
    if (!u.target || u.target.hp <= 0) {
      u.target = null;
      if (u.range > 0) {
        const near = enemyTargetsFor(u, u.range);
        if (near.length) {
          u.target = near[0];
          u.path = null;
        }
      }
    }
    // 攻击目标
    if (u.target) {
      const t = u.target;
      const dx = t.x - u.x, dy = t.y - u.y;
      const d = Math.hypot(dx, dy);
      const range = u.range + (t.isBuilding ? (t.def ? t.def.size / 2 : 1) : 0.3);
      if (d <= Math.max(range, 1.0)) {
        if (u.cd <= 0) {
          attackTarget(u, t);
          u.cd = 1.0;
          if (u.range > 1.5) addProjectile(u, t);
        }
        continue;
      }
      // 追击（超出射程：沿路径接近目标，进入射程后停下开火）
      u.order = { kind: 'attack', targetId: t.id };
      if (!u.path || u.path.length === 0) {
        u.path = findPath(u.x, u.y, t.x, t.y);
        u.pathIdx = 0;
      }
      stepPath(u, dt);
      continue;
    }
    // 移动指令
    if (u.order && u.order.kind === 'move') {
      stepPath(u, dt);
    } else if (u.order && u.order.kind === 'attack' && !u.target) {
      u.order = null;
    } else if (!u.order && !u.target) {
      if (u.miner) updateMiner(u, dt);
    }
  }
}

function stepPath(u, dt) {
  if (!u.path || u.path.length === 0) { u.order = null; return; }
  const wp = u.path[u.pathIdx];
  if (!wp) { u.path = null; u.pathIdx = 0; u.order = null; return; }
  const dx = wp.x + 0.5 - u.x, dy = wp.y + 0.5 - u.y;
  const d = Math.hypot(dx, dy);
  const sp = (u.speed || 1) * dt * 1.4 * (wp.diag ? 0.7071 : 1);
  if (d <= sp) {
    u.x = wp.x + 0.5; u.y = wp.y + 0.5;
    u.pathIdx++;
    if (u.pathIdx >= u.path.length) { u.path = null; u.pathIdx = 0; u.order = null; }
  } else {
    u.x += (dx / d) * sp;
    u.y += (dy / d) * sp;
  }
}

/* ---- 辎重车：自己找最近的银矿，拉一趟回来交 30 银 ---- */
const WAGON_TRIP_SILVER = 30; // 与后端 mine 接口一致

function mineSlotsUsed(key, self) {
  let n = 0;
  for (const v of state.units) {
    if (v === self || v.dead || !v.miner) continue;
    if (v.mineKey === key && (v.minePhase === 'go' || v.minePhase === 'mining')) n++;
  }
  return n;
}

function pickMineTarget(u) {
  const mines = (state.config && state.config.MINES) || [];
  if (!mines.length) return null;
  if (u.mineKey) {
    const keep = mines.find((m) => `${m.x},${m.y}` === u.mineKey);
    if (keep && mineSlotsUsed(u.mineKey, u) < 2) return keep;
    u.mineKey = null;
    u.path = null;
  }
  let best = null, bestD = Infinity;
  for (const m of mines) {
    const key = `${m.x},${m.y}`;
    if (mineSlotsUsed(key, u) >= 2) continue; // 每座矿最多 2 辆，多的去别处
    const d = dist(u.x, u.y, m.x + 0.5, m.y + 0.5);
    if (d < bestD) { bestD = d; best = m; }
  }
  if (best) u.mineKey = `${best.x},${best.y}`;
  return best;
}

function wagonHome() {
  const camp = state.buildings.find((b) => b.type === 'camp');
  if (!camp) return homePos();
  const size = (cfgBuildings().camp && cfgBuildings().camp.size) || 3;
  if (obstacleGrid === null) obstacleGrid = buildObstacleGrid();
  const { MAP_W } = state.config;
  // 大营四周外侧找一个空地当卸货点，不再把卸货点放在营里（营里进不去）
  const cands = [
    { x: camp.x + size / 2, y: camp.y + size + 0.6 },
    { x: camp.x + size + 0.6, y: camp.y + size / 2 },
    { x: camp.x - 0.6, y: camp.y + size / 2 },
    { x: camp.x + size / 2, y: camp.y - 0.6 },
  ];
  for (const c of cands) {
    const gx = Math.floor(c.x), gy = Math.floor(c.y);
    if (gx >= 0 && gy >= 0 && gx < MAP_W && !obstacleGrid[gy * MAP_W + gx]) return c;
  }
  return cands[0];
}

function updateMiner(u, dt) {
  if (u.minePhase === 'mining') {
    u.mineTimer -= dt;
    if (u.mineTimer <= 0) { u.minePhase = 'back'; u.order = null; u.path = null; }
    return;
  }
  if (u.minePhase === 'rest') {
    u.mineTimer -= dt;
    if (u.mineTimer <= 0) { u.minePhase = 'go'; u.mineKey = null; u.path = null; }
    return;
  }

  const home = wagonHome();

  if (u.minePhase === 'unload') {
    u.minePhase = 'rest';
    u.mineTimer = 1; // 每趟结束停 1 秒，当作刹车
    act({ action: 'mine' }).then((r) => {
      if (onStale(r)) return;
      if (r.ok) {
        adoptRev(r);
        state.base.silver = r.base.silver;
        renderResources();
        addParticle(home.x, home.y, '#ffd54f');
        sfx('coin');
      }
    });
    return;
  }

  if (u.minePhase === 'back') {
    if (dist(u.x, u.y, home.x, home.y) <= 2.0) {
      u.minePhase = 'unload';
      u.order = null; u.path = null; u.stuckT = 0;
      return;
    }
    if (!u.path || u.path.length === 0 || u.pathIdx >= u.path.length) moveTo(u, home.x, home.y);
    if (!u.path || u.path.length === 0) {
      // 找不到路：最多僵 2 秒，然后当作已到家卸货，绝不永生卡住
      u.stuckT = (u.stuckT || 0) + dt;
      if (u.stuckT > 2) { u.stuckT = 0; u.minePhase = 'unload'; u.order = null; }
      return;
    }
    u.stuckT = 0;
    stepPath(u, dt);
    return;
  }

  // 'go'：开向矿点
  const mine = pickMineTarget(u);
  if (!mine) return;
  const mx = mine.x + 0.5, my = mine.y + 0.5;
  if (dist(u.x, u.y, mx, my) <= 1.2) {
    u.minePhase = 'mining';
    u.mineTimer = 3;
    u.order = null; u.path = null; u.stuckT = 0;
    return;
  }
  if (!u.path || u.path.length === 0 || u.pathIdx >= u.path.length) moveTo(u, mx, my);
  if (!u.path || u.path.length === 0) {
    // 去不了就换一座矿，2 秒一换
    u.stuckT = (u.stuckT || 0) + dt;
    if (u.stuckT > 2) { u.stuckT = 0; u.mineKey = null; u.path = null; }
    return;
  }
  u.stuckT = 0;
  stepPath(u, dt);
}

function moveTo(u, tx, ty) {
  if (!u.path || u.path.length === 0 || u.pathIdx >= u.path.length) {
    obstacleGrid = buildObstacleGrid();
    u.path = findPath(u.x, u.y, tx, ty);
    u.pathIdx = 0;
  }
  u.order = { kind: 'move' };
}

/* ---- 敌营守军 ---- */
function updateGuards(dt) {
  for (const c of state.camps) {
    if (!c.active) continue;
    for (const g of c.guards) {
      if (g.hp <= 0) continue;
      if (g.cd > 0) g.cd -= dt;
      if (!g.target || g.target.dead || g.target.hp <= 0) {
        g.target = null;
        let best = null, bestD = 12;
        for (const u of state.units) {
          if (u.dead || u.hp <= 0) continue;
          const d = dist(g.x, g.y, u.x, u.y);
          if (d < bestD) { bestD = d; best = u; }
        }
        g.target = best;
      }
      if (g.target) {
        const t = g.target;
        const d = dist(g.x, g.y, t.x, t.y);
        if (d > g.range) {
          if (!g.path || g.path.length === 0 || g.pathDirty) {
            obstacleGrid = buildObstacleGrid();
            g.path = findPath(g.x, g.y, t.x, t.y);
            g.pathIdx = 0;
            g.pathDirty = false;
          }
          stepPath(g, dt);
        } else if (g.cd <= 0) {
          attackTarget(g, t);
          g.cd = 1.1;
        }
      } else {
        g.patrolTimer -= dt;
        if (g.patrolTimer <= 0) {
          g.patrolTimer = 3 + Math.random() * 3;
          g.patrolX = c.x + (Math.random() * 8 - 4);
          g.patrolY = c.y + (Math.random() * 8 - 4);
        }
        if (dist(g.x, g.y, g.patrolX, g.patrolY) > 0.5) {
          if (!g.path || g.path.length === 0 || g.pathDirty) {
            obstacleGrid = buildObstacleGrid();
            g.path = findPath(g.x, g.y, g.patrolX, g.patrolY);
            g.pathIdx = 0;
            g.pathDirty = false;
          }
          stepPath(g, dt);
        }
      }
    }
  }
}

/* ---- 箭楼 ---- */
function updateTowers(dt) {
  for (const c of state.camps) {
    if (!c.active) continue;
    for (const t of c.towers) {
      if (t.hp <= 0) continue;
      if (t.cd > 0) t.cd -= dt;
      let best = null, bestD = t.range;
      for (const u of state.units) {
        if (u.dead || u.hp <= 0) continue;
        const d = dist(t.x + 0.5, t.y + 0.5, u.x, u.y);
        if (d < bestD) { bestD = d; best = u; }
      }
      if (best && t.cd <= 0) {
        attackTarget(t, best);
        t.cd = 1.2;
        addProjectile({ x: t.x + 0.5, y: t.y + 0.5 }, best);
      }
    }
  }
  for (const b of state.buildings) {
    if (b.type !== 'tower') continue;
    if (b.cd === undefined) b.cd = 0;
    if (b.cd > 0) b.cd -= dt;
    const def = cfgBuildings().tower;
    let best = null, bestD = def.range;
    for (const c of state.camps) {
      if (!c.active) continue;
      for (const g of c.guards) {
        if (g.hp <= 0) continue;
        const d = dist(b.x + 0.5, b.y + 0.5, g.x, g.y);
        if (d < bestD) { bestD = d; best = g; }
      }
    }
    if (best && b.cd <= 0) {
      attackTarget({ ...b, atk: def.atk, vs: [], strongMul: 1, vsBuilding: 1, x: b.x + 0.5, y: b.y + 0.5 }, best);
      b.cd = 1.2;
      addProjectile({ x: b.x + 0.5, y: b.y + 0.5 }, best);
    }
  }
}

/* ---- 弹道 / 粒子 ---- */
function addProjectile(from, to) {
  state.projectiles.push({ x: from.x, y: from.y, tx: to.x, ty: to.y, t: 0, dur: 0.25 });
}

function updateProjectiles(dt) {
  state.projectiles = state.projectiles.filter((p) => {
    p.t += dt;
    return p.t < p.dur;
  });
}

function updateParticles(dt) {
  state.particles = state.particles.filter((p) => {
    p.t -= dt;
    p.y += p.vy * dt;
    return p.t > 0;
  });
}

/* ==================== 渲染 ==================== */
const canvas = $('#map');
const ctx = canvas.getContext('2d');
let canvasW = 0, canvasH = 0;

function resizeCanvas() {
  const wrap = $('#map-wrap');
  const dpr = window.devicePixelRatio || 1;
  canvasW = Math.max(200, wrap.clientWidth);
  canvasH = Math.max(200, wrap.clientHeight);
  canvas.width = canvasW * dpr;
  canvas.height = canvasH * dpr;
  canvas.style.width = canvasW + 'px';
  canvas.style.height = canvasH + 'px';
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  // 注意：config 未加载时不能把 initialized 置位，否则 loadState 后永远不再 fit（曾导致开局看不到基地）
  if (state.config && !ui.camera.initialized) fitCamera();
}

function fitCamera(focusHome = true) {
  const { MAP_W, MAP_H } = state.config;
  const fitZoom = Math.min(canvasW / (MAP_W * CELL), canvasH / (MAP_H * CELL)) * 0.92;
  // 开局比全图更近，先看清自家营地（小地图在 P4 再加）
  ui.camera.zoom = Math.max(0.12, Math.min(0.62, Math.max(fitZoom, 0.5)));
  const focus = (state.config.PROVINCES.find((p) => p.home) || { camp: { x: MAP_W / 2, y: MAP_H / 2 } }).camp;
  const wx = focusHome ? focus.x : MAP_W / 2;
  const wy = focusHome ? focus.y : MAP_H / 2;
  ui.camera.ox = canvasW / 2 - wx * CELL * ui.camera.zoom;
  ui.camera.oy = canvasH / 2 - wy * CELL * ui.camera.zoom;
  ui.camera.initialized = true;
}

function toScreen(wx, wy) {
  return { x: wx * CELL * ui.camera.zoom + ui.camera.ox, y: wy * CELL * ui.camera.zoom + ui.camera.oy };
}
function toWorld(sx, sy) {
  return { x: (sx - ui.camera.ox) / (CELL * ui.camera.zoom), y: (sy - ui.camera.oy) / (CELL * ui.camera.zoom) };
}

function render() {
  if (!state.config) return;
  ctx.clearRect(0, 0, canvasW, canvasH);
  ctx.fillStyle = '#2b2416';
  ctx.fillRect(0, 0, canvasW, canvasH);
  const { MAP_W, MAP_H } = state.config;
  const z = ui.camera.zoom * CELL;
  ctx.strokeStyle = 'rgba(255,255,255,0.04)';
  ctx.lineWidth = 1;
  const x0 = Math.max(0, Math.floor(-ui.camera.ox / z)), x1 = Math.min(MAP_W, Math.ceil((canvasW - ui.camera.ox) / z));
  const y0 = Math.max(0, Math.floor(-ui.camera.oy / z)), y1 = Math.min(MAP_H, Math.ceil((canvasH - ui.camera.oy) / z));
  ctx.beginPath();
  for (let gx = x0; gx <= x1; gx++) {
    const sx = gx * z + ui.camera.ox;
    ctx.moveTo(sx, 0); ctx.lineTo(sx, canvasH);
  }
  for (let gy = y0; gy <= y1; gy++) {
    const sy = gy * z + ui.camera.oy;
    ctx.moveTo(0, sy); ctx.lineTo(canvasW, sy);
  }
  ctx.stroke();

  renderProvinces();
  renderMines();
  renderCamps();
  renderBuildings();
  renderUnits();
  renderProjectiles();
  renderParticles();
  renderSelection();
  renderPlacePreview();
}

function renderProvinces() {
  for (const p of state.config.PROVINCES) {
    const owned = state.provinces.includes(p.id);
    const s = toScreen(p.rect.x, p.rect.y);
    const sz = p.rect.w * CELL * ui.camera.zoom;
    const sh = p.rect.h * CELL * ui.camera.zoom;
    ctx.fillStyle = owned ? 'rgba(70,120,70,0.22)' : 'rgba(140,60,50,0.13)';
    ctx.fillRect(s.x, s.y, sz, sh);
    ctx.strokeStyle = owned ? 'rgba(120,180,110,0.5)' : 'rgba(190,110,90,0.35)';
    ctx.lineWidth = 1;
    ctx.strokeRect(s.x, s.y, sz, sh);
    const c = toScreen(p.rect.x + p.rect.w / 2, p.rect.y + p.rect.h / 2);
    ctx.fillStyle = owned ? '#a8d8a0' : 'rgba(230,200,160,0.55)';
    ctx.font = `bold ${Math.max(11, p.rect.w * 0.16 * ui.camera.zoom * CELL)}px "Noto Serif SC", serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(owned ? `${p.name}✓` : p.name, c.x, c.y);
  }
}

function renderMines() {
  const r = 0.4 * CELL * ui.camera.zoom;
  for (const m of state.config.MINES) {
    const s = toScreen(m.x + 0.5, m.y + 0.5);
    ctx.fillStyle = '#8a8f9e';
    ctx.beginPath();
    ctx.arc(s.x, s.y, Math.max(3, r), 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#3a3f4e';
    ctx.font = `${Math.max(8, r * 0.9)}px serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('银', s.x, s.y);
  }
}

function renderCamps() {
  for (const c of state.camps) {
    const s = toScreen(c.x, c.y);
    const r = 1.4 * CELL * ui.camera.zoom;
    ctx.fillStyle = c.active ? '#7a2e22' : '#5a4a3a';
    ctx.fillRect(s.x - r, s.y - r, r * 2, r * 2);
    ctx.strokeStyle = c.active ? '#d8a060' : '#8a7a60';
    ctx.lineWidth = 2;
    ctx.strokeRect(s.x - r, s.y - r, r * 2, r * 2);
    ctx.fillStyle = '#ffe0b0';
    ctx.font = `bold ${Math.max(10, r * 0.8)}px "Noto Serif SC", serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(c.p.name.slice(0, 2), s.x, s.y - r * 0.4);
    ctx.fillStyle = 'rgba(0,0,0,0.5)';
    ctx.fillRect(s.x - r, s.y + r + 2, r * 2, 3);
    ctx.fillStyle = c.active ? '#e8554a' : '#8a8a8a';
    ctx.fillRect(s.x - r, s.y + r + 2, r * 2 * (c.hp / c.maxHp), 3);
    if (!c.active) {
      ctx.fillStyle = 'rgba(230,220,200,0.6)';
      ctx.font = `${Math.max(9, r * 0.45)}px "Noto Serif SC", serif`;
      ctx.fillText('未开战', s.x, s.y + r * 0.9);
    }
    for (const t of c.towers) {
      const ts = toScreen(t.x + 0.5, t.y + 0.5);
      ctx.fillStyle = c.active ? '#9a5a3a' : '#6a5a4a';
      ctx.fillRect(ts.x - r * 0.45, ts.y - r * 0.45, r * 0.9, r * 0.9);
      ctx.fillStyle = '#ffe0b0';
      ctx.font = `${Math.max(8, r * 0.4)}px serif`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText('箭', ts.x, ts.y);
    }
  }
}

function renderBuildings() {
  for (const b of state.buildings) {
    const def = cfgBuildings()[b.type];
    if (!def) continue;
    const s = toScreen(b.x, b.y);
    const sz = def.size * CELL * ui.camera.zoom;
    ctx.globalAlpha = b.type === 'camp' ? 1 : 0.88;
    ctx.fillStyle = b.type === 'camp' ? '#5a3a20' : '#4a4a20';
    ctx.fillRect(s.x, s.y, sz, sz);
    ctx.strokeStyle = '#c9a227';
    ctx.lineWidth = 1.5;
    ctx.strokeRect(s.x, s.y, sz, sz);
    if (b.hp < b.maxHp) {
      ctx.fillStyle = 'rgba(0,0,0,0.5)';
      ctx.fillRect(s.x, s.y - 4, sz, 3);
      ctx.fillStyle = '#e8554a';
      ctx.fillRect(s.x, s.y - 4, sz * (b.hp / b.maxHp), 3);
    }
    ctx.fillStyle = '#f5e6c0';
    ctx.font = `bold ${Math.max(10, sz * 0.45)}px "Noto Serif SC", serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(def.icon, s.x + sz / 2, s.y + sz / 2 - 2);
    ctx.font = `${Math.max(8, sz * 0.22)}px "Noto Serif SC", serif`;
    ctx.fillStyle = '#d8c8a0';
    ctx.fillText(def.name, s.x + sz / 2, s.y + sz + 10);
    ctx.globalAlpha = 1;
    if (ui.selectedBuilding && ui.selectedBuilding.id === b.id) {
      ctx.strokeStyle = '#fff';
      ctx.lineWidth = 2;
      ctx.strokeRect(s.x - 2, s.y - 2, sz + 4, sz + 4);
    }
  }
}

const UNIT_LOOK = {
  spear:    ['#4a6a7a', '#9fc3d4', false],
  archer:   ['#3f6b3a', '#a9d18e', true],
  cavalry:  ['#7a3b2e', '#e0a080', false],
  wagon:    ['#6b5a2a', '#d6c46a', false],
  ram:      ['#4a4a4a', '#b8b8b8', false],
  catapult: ['#5a4a6a', '#b9a7c9', true],
  hero:     ['#2e6b8a', '#ffd54f', false],
};
function renderUnits() {
  const cfgU = cfgUnits();
  for (const u of state.units) {
    if (u.dead) continue;
    const s = toScreen(u.x, u.y);
    const r = Math.max(5, 0.5 * CELL * ui.camera.zoom);
    const look = UNIT_LOOK[u.type] || UNIT_LOOK.spear;
    ctx.fillStyle = look[0];
    ctx.beginPath();
    ctx.arc(s.x, s.y, r, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = look[1];
    ctx.lineWidth = 1.5;
    ctx.stroke();
    // 色环：一眼分清兵种（枪青 / 弓绿 / 骑红 / 辎黄 / 车灰 / 炮紫）
    ctx.beginPath();
    ctx.arc(s.x, s.y, r + 2.6, 0, Math.PI * 2);
    ctx.strokeStyle = look[1];
    ctx.lineWidth = Math.max(1.2, r * 0.16);
    ctx.stroke();
    if (look[2]) {
      // 远程单位右上角一个小橙点
      ctx.beginPath();
      ctx.arc(s.x + r * 0.95, s.y - r * 0.95, Math.max(1.6, r * 0.24), 0, Math.PI * 2);
      ctx.fillStyle = '#ffb74d';
      ctx.fill();
    }
    const icon = u.type === 'hero' ? (u.heroName || '将').slice(0, 1) : (cfgU[u.type] ? cfgU[u.type].icon : '兵');
    ctx.fillStyle = '#fff';
    ctx.font = `bold ${Math.max(8, r * 0.95)}px "Noto Serif SC", serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(icon, s.x, s.y + 1);
    if (u.hp < u.maxHp) {
      ctx.fillStyle = 'rgba(0,0,0,0.5)';
      ctx.fillRect(s.x - r, s.y - r - 5, r * 2, 3);
      ctx.fillStyle = u.hp <= 0.3 * u.maxHp ? '#e8554a' : '#7bc96f';
      ctx.fillRect(s.x - r, s.y - r - 5, r * 2 * (u.hp / u.maxHp), 3);
    }
    if (u.type === 'hero') {
      ctx.fillStyle = '#ffd54f';
      ctx.font = `${Math.max(8, r * 0.5)}px serif`;
      ctx.fillText(u.heroName || '武将', s.x, s.y - r - 9);
    }
  }
  for (const c of state.camps) {
    if (!c.active) continue;
    for (const g of c.guards) {
      if (g.hp <= 0) continue;
      const s = toScreen(g.x, g.y);
      const r = Math.max(5, 0.5 * CELL * ui.camera.zoom);
      ctx.fillStyle = '#7a2e22';
      ctx.beginPath();
      ctx.arc(s.x, s.y, r, 0, Math.PI * 2);
      ctx.fill();
      const gLook = g.type === 'archer' ? '#c9a227' : '#b06a5a';
      ctx.beginPath();
      ctx.arc(s.x, s.y, r + 2.4, 0, Math.PI * 2);
      ctx.strokeStyle = gLook;
      ctx.lineWidth = Math.max(1.2, r * 0.16);
      ctx.stroke();
      if (g.type === 'archer') {
        ctx.beginPath();
        ctx.arc(s.x + r * 0.95, s.y - r * 0.95, Math.max(1.6, r * 0.24), 0, Math.PI * 2);
        ctx.fillStyle = '#ffb74d';
        ctx.fill();
      }
      ctx.fillStyle = '#fff';
      ctx.font = `bold ${Math.max(8, r * 0.9)}px serif`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(g.type === 'spear' ? '枪' : '弓', s.x, s.y + 1);
      if (g.hp < g.maxHp) {
        ctx.fillStyle = 'rgba(0,0,0,0.5)';
        ctx.fillRect(s.x - r, s.y - r - 5, r * 2, 3);
        ctx.fillStyle = '#e8554a';
        ctx.fillRect(s.x - r, s.y - r - 5, r * 2 * (g.hp / g.maxHp), 3);
      }
    }
  }
}

function renderProjectiles() {
  for (const p of state.projectiles) {
    const a = toScreen(p.x, p.y);
    const b = toScreen(p.tx, p.ty);
    const t = p.t / p.dur;
    const x = a.x + (b.x - a.x) * t;
    const y = a.y + (b.y - a.y) * t;
    ctx.strokeStyle = 'rgba(255,220,140,0.9)';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(a.x, a.y);
    ctx.lineTo(x, y);
    ctx.stroke();
  }
}

function renderParticles() {
  for (const p of state.particles) {
    const s = toScreen(p.x, p.y);
    ctx.fillStyle = p.color;
    ctx.globalAlpha = Math.min(1, p.t / 0.2);
    ctx.beginPath();
    ctx.arc(s.x, s.y, 3 + (0.35 - p.t) * 20, 0, Math.PI * 2);
    ctx.fill();
    ctx.globalAlpha = 1;
  }
}

function renderSelection() {
  for (const u of ui.selected) {
    if (u.dead) continue;
    const s = toScreen(u.x, u.y);
    ctx.strokeStyle = '#ffd54f';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.arc(s.x, s.y, Math.max(6, 0.6 * CELL * ui.camera.zoom), 0, Math.PI * 2);
    ctx.stroke();
  }
  if (ui.dragStart) {
    ctx.strokeStyle = '#ffd54f';
    ctx.setLineDash([4, 3]);
    ctx.strokeRect(ui.dragStart.x, ui.dragStart.y, ui.dragEnd.x - ui.dragStart.x, ui.dragEnd.y - ui.dragStart.y);
    ctx.setLineDash([]);
  }
}

function renderPlacePreview() {
  if (!ui.placeMode) return;
  const m = toWorld(ui.mouseX, ui.mouseY);
  const gx = Math.floor(m.x), gy = Math.floor(m.y);
  const def = cfgBuildings()[ui.placeMode.type];
  const ok = canPlace(gx, gy, def.size, ui.placeMode.type);
  const s = toScreen(gx, gy);
  const sz = def.size * CELL * ui.camera.zoom;
  ctx.globalAlpha = 0.5;
  ctx.fillStyle = ok ? 'rgba(80,180,80,0.4)' : 'rgba(220,80,60,0.4)';
  ctx.fillRect(s.x, s.y, sz, sz);
  ctx.globalAlpha = 1;
  ctx.strokeStyle = ok ? '#7bc96f' : '#e8554a';
  ctx.strokeRect(s.x, s.y, sz, sz);
}

function canPlace(gx, gy, size, type) {
  const { MAP_W, MAP_H } = state.config;
  if (gx < 1 || gy < 1 || gx + size > MAP_W - 1 || gy + size > MAP_H - 1) return false;
  const inOwn = state.provinces.some((id) => {
    const p = cfgProvince(id);
    return p && gx >= p.rect.x && gx < p.rect.x + p.rect.w && gy >= p.rect.y && gy < p.rect.y + p.rect.h;
  });
  if (!inOwn) return false;
  for (const b of state.buildings) {
    const bd = cfgBuildings()[b.type];
    const bs = bd ? bd.size : 1;
    if (gx < b.x + bs && gx + size > b.x && gy < b.y + bs && gy + size > b.y) return false;
  }
  for (const m of state.config.MINES) {
    if (gx <= m.x && m.x < gx + size && gy <= m.y && m.y < gy + size) return false;
  }
  if (type === 'mine') {
    const hasNear = state.config.MINES.some((m) => dist(gx + size / 2, gy + size / 2, m.x + 0.5, m.y + 0.5) <= 3.2);
    if (!hasNear) return false;
  }
  return true;
}

/* ==================== 输入 ==================== */
function setupInput() {
  canvas.addEventListener('mousedown', (e) => {
    const rect = canvas.getBoundingClientRect();
    const mx = e.clientX - rect.left, my = e.clientY - rect.top;
    ui.mouseX = mx; ui.mouseY = my;
    if (e.button === 0) {
      const w = toWorld(mx, my);
      if (ui.placeMode) {
        const def = cfgBuildings()[ui.placeMode.type];
        const gx = Math.floor(w.x), gy = Math.floor(w.y);
        if (canPlace(gx, gy, def.size, ui.placeMode.type)) {
          doBuild(ui.placeMode.type, gx, gy);
        } else {
          toast('此处不可营建');
        }
        return;
      }
      const bHit = hitBuilding(w.x, w.y);
      if (bHit) {
        ui.selectedBuilding = bHit;
        ui.selected = [];
        setStatus(`${cfgBuildings()[bHit.type].name} · HP ${Math.floor(bHit.hp)}/${bHit.maxHp} · 点「拆除选中建筑」可拆除`);
        return;
      }
      ui.selectedBuilding = null;
      const uHit = hitUnit(w.x, w.y);
      if (uHit) {
        ui.selected = [uHit];
        setStatus(unitDesc(uHit));
        return;
      }
      ui.dragStart = { x: mx, y: my };
      ui.dragEnd = { x: mx, y: my };
    } else if (e.button === 1) {
      ui.panning = true;
      ui.lastPan = { x: mx, y: my };
      e.preventDefault();
    } else if (e.button === 2) {
      if (ui.placeMode) { ui.placeMode = null; toast('取消营建'); return; }
      if (ui.selected.length) {
        const w = toWorld(mx, my);
        const guard = hitEnemyGuard(w.x, w.y);
        const camp = hitEnemyCamp(w.x, w.y);
        const target = guard || camp;
        if (target) {
          commandAttack(ui.selected, target);
          setStatus('全军出击！');
        } else {
          commandMove(ui.selected, w.x, w.y);
          setStatus('急行军！');
        }
      }
    }
  });

  canvas.addEventListener('mousemove', (e) => {
    const rect = canvas.getBoundingClientRect();
    const mx = e.clientX - rect.left, my = e.clientY - rect.top;
    ui.mouseX = mx; ui.mouseY = my;
    if (ui.panning && ui.lastPan) {
      ui.camera.ox += mx - ui.lastPan.x;
      ui.camera.oy += my - ui.lastPan.y;
      ui.lastPan = { x: mx, y: my };
    }
    if (ui.dragStart) {
      ui.dragEnd = { x: mx, y: my };
    }
  });

  canvas.addEventListener('mouseup', (e) => {
    const rect = canvas.getBoundingClientRect();
    const mx = e.clientX - rect.left, my = e.clientY - rect.top;
    if (e.button === 0) {
      if (ui.dragStart) {
        const dx = (ui.dragEnd.x || mx) - ui.dragStart.x, dy = (ui.dragEnd.y || my) - ui.dragStart.y;
        if (Math.abs(dx) > 8 || Math.abs(dy) > 8) {
          const box = {
            x0: Math.min(ui.dragStart.x, ui.dragEnd.x), y0: Math.min(ui.dragStart.y, ui.dragEnd.y),
            x1: Math.max(ui.dragStart.x, ui.dragEnd.x), y1: Math.max(ui.dragStart.y, ui.dragEnd.y),
          };
          ui.selected = state.units.filter((u) => !u.dead && !u.miner).filter((u) => {
            const s = toScreen(u.x, u.y);
            return s.x >= box.x0 && s.x <= box.x1 && s.y >= box.y0 && s.y <= box.y1;
          });
          if (ui.selected.length) setStatus(`选中 ${ui.selected.length} 支兵马`);
        }
        ui.dragStart = null;
        ui.dragEnd = null;
      }
    } else if (e.button === 1) {
      ui.panning = false;
      ui.lastPan = null;
    }
  });

  canvas.addEventListener('wheel', (e) => {
    e.preventDefault();
    const rect = canvas.getBoundingClientRect();
    const mx = e.clientX - rect.left, my = e.clientY - rect.top;
    const w = toWorld(mx, my);
    const factor = e.deltaY < 0 ? 1.15 : 0.87;
    const z = Math.min(2.5, Math.max(0.12, ui.camera.zoom * factor));
    ui.camera.zoom = z;
    ui.camera.ox = mx - w.x * CELL * z;
    ui.camera.oy = my - w.y * CELL * z;
  }, { passive: false });

  canvas.addEventListener('contextmenu', (e) => e.preventDefault());
}

function hitBuilding(wx, wy) {
  for (let i = state.buildings.length - 1; i >= 0; i--) {
    const b = state.buildings[i];
    const def = cfgBuildings()[b.type];
    if (!def) continue;
    if (wx >= b.x && wx < b.x + def.size && wy >= b.y && wy < b.y + def.size) return b;
  }
  return null;
}

function hitUnit(wx, wy) {
  for (let i = state.units.length - 1; i >= 0; i--) {
    const u = state.units[i];
    if (u.dead) continue;
    if (dist(wx, wy, u.x, u.y) <= 0.7) return u;
  }
  return null;
}

function hitEnemyGuard(wx, wy) {
  for (const c of state.camps) {
    if (!c.active) continue;
    for (const g of c.guards) {
      if (g.hp <= 0) continue;
      if (dist(wx, wy, g.x, g.y) <= 0.8) return { ...g, isEnemy: true };
    }
  }
  return null;
}

function hitEnemyCamp(wx, wy) {
  for (const c of state.camps) {
    if (!c.active) continue;
    if (dist(wx, wy, c.x, c.y) <= 1.6) {
      // 必须返回营地本体：副本的 hp 是快照，打空了也扣不到真血条上
      return Object.assign(c, { isBuilding: true, isCamp: true, id: `camp_${c.provinceId}` });
    }
  }
  return null;
}

function unitDesc(u) {
  const cfgU = cfgUnits();
  const def = cfgU[u.type];
  if (u.type === 'hero') return `${u.heroName} · 英雄 · 攻${u.atk} 血${Math.floor(u.hp)}/${u.maxHp}`;
  return `${def.name} · 攻${def.atk} 射程${def.range} 占粮${def.food}${def.vs.length ? ` · 克${def.vs.map((v) => cfgU[v].name).join('/')}` : ''}`;
}

/* ==================== 建造/造兵/部署 ==================== */
async function doBuild(type, gx, gy) {
  const r = await act({ action: 'build', bId: type, x: gx, y: gy });
  if (onStale(r)) return;
  if (!r.ok) { toast(r.error || '建造失败'); return; }
  adoptRev(r);
  const def = cfgBuildings()[type];
  state.buildings.push({ id: `local_${Date.now()}`, type, x: gx, y: gy, hp: def.hp, maxHp: def.hp, side: 'player' });
  state.base.silver = r.base.silver;
  sfx('build');
  toast(`${def.name}落成！`);
  ui.placeMode = null;
  renderUI();
}

async function doTrain(type) {
  const r = await act({ action: 'train', uId: type });
  if (onStale(r)) return;
  if (!r.ok) { toast(r.error || '无法募兵'); return; }
  adoptRev(r);
  const def = cfgUnits()[type];
  const camp = state.buildings.find((b) => b.type === 'camp');
  const bx = camp ? camp.x + 0.5 : homePos().x;
  const by = camp ? camp.y + 0.5 : homePos().y;
  const u = {
    id: `local_${Date.now()}_${Math.random().toString(36).slice(2, 5)}`,
    type, hp: def.hp, maxHp: def.hp,
    atk: def.atk, range: def.range, speed: def.speed, food: def.food,
    vs: def.vs || [], strongMul: def.strongMul || 1, vsBuilding: def.vsBuilding || 1,
    miner: !!def.miner, side: 'player',
    x: bx + (Math.random() * 3 - 1.5), y: by + (Math.random() * 3 - 1.5),
    cd: 0, target: null, order: null, path: null, pathIdx: 0, dead: false,
  };
  state.units.push(u);
  state.base.silver = r.base.silver;
  sfx('train');
  toast(`${def.name}入伍！`);
  renderUI();
}

async function doDeploy(gId) {
  const r = await act({ action: 'deployHero', gId });
  if (onStale(r)) return;
  if (!r.ok) { toast(r.error || '无法请出武将'); return; }
  adoptRev(r);
  const g = state.generals.find((x) => x.id === gId);
  obstacleGrid = buildObstacleGrid();
  const spot = spawnAroundCamp(state.units.length);
  const u = {
    id: `h_${gId}`, type: 'hero', heroId: gId, heroName: g.name,
    hp: 400 + Math.round((Number(g.defense) || 70) * 4),
    maxHp: 400 + Math.round((Number(g.defense) || 70) * 4),
    atk: Math.round((Number(g.attack) || 70) * 0.75),
    range: state.config.HERO_UNIT.range,
    speed: state.config.HERO_UNIT.speed, food: state.config.HERO_UNIT.food,
    vs: [], strongMul: 1, vsBuilding: state.config.HERO_UNIT.vsBuilding,
    side: 'player',
    x: spot.x, y: spot.y,
    cd: 0, target: null, order: null, path: null, pathIdx: 0, dead: false,
  };
  state.units.push(u);
  state.base.silver = r.base.silver;
  sfx('train');
  toast(`${g.name}提刀上马，随军出征！攻${u.atk} 血${u.maxHp}`, 3000);
  loadState();
}

async function doDemolish() {
  if (!ui.selectedBuilding) { toast('请先选中要拆除的建筑'); return; }
  const b = ui.selectedBuilding;
  if (b.type === 'camp') { toast('大营不可拆除'); return; }
  const r = await act({ action: 'demolish', bId: b.id });
  if (onStale(r)) return;
  if (!r.ok) { toast(r.error || '拆除失败'); return; }
  adoptRev(r);
  state.buildings = state.buildings.filter((x) => x.id !== b.id);
  state.base.silver = r.base.silver;
  ui.selectedBuilding = null;
  toast('建筑已拆除');
  renderUI();
}

async function doRecruit() {
  const r = await act({ action: 'recruit' });
  if (onStale(r)) return;
  if (!r.ok) { toast(r.error || '招募失败'); return; }
  adoptRev(r);
  state.base.silver = r.base.silver;
  state.generals.push(r.general);
  toast(`${r.general.name}（${r.general.tier}）愿效犬马之劳！`, 6000);
  renderUI();
}

function syncNow() {
  if (!state.playerId || !state.base || !state.config) return Promise.resolve();
  const base = {
    silver: state.base.silver,
    foodUsed: getFoodUsed(),
    buildings: state.buildings.map((b) => ({ id: b.id, type: b.type, x: b.x, y: b.y, hp: Math.max(1, Math.floor(b.hp)) })),
    units: state.units.filter((u) => !u.dead).map((u) => ({
      id: u.id, type: u.type, hp: Math.max(1, Math.floor(u.hp)), maxHp: Math.floor(u.maxHp || u.hp),
      heroId: u.heroId, heroName: u.heroName,
      atk: u.atk, range: u.range, speed: u.speed,
    })),
    provinces: state.provinces,
    enemyHp: Object.fromEntries(state.camps.map((c) => [c.provinceId, Math.max(1, Math.floor(c.hp))])),
    fallen: state.fallen || [],
  };
  return act({ action: 'sync', base }).then((r) => {
    if (onStale(r)) return r;
    if (r.ok) adoptRev(r);
    else toast('军情归档失败：' + (r.error || '未知'));
    return r;
  });
}

function pushBattle(result, p) {
  state.battles.unshift({ city: p.name, result, troops_lost: 0, reward: 0, detail: `攻克${p.name}，州郡归心`, created_at: Date.now() });
  $('#battle-feed').textContent = `【捷报】攻克${p.name} · 州郡归心`;
}

/* ==================== UI 渲染 ==================== */
function renderUI() {
  renderResources();
  renderBuildButtons();
  renderTrainButtons();
  renderHeroList();
}

function getFoodUsed() {
  const cfgU = cfgUnits();
  let used = 0;
  for (const u of state.units) {
    if (u.dead) continue;
    used += u.type === 'hero' ? state.config.HERO_UNIT.food : (cfgU[u.type] ? cfgU[u.type].food : 0);
  }
  return used;
}

function renderResources() {
  const base = state.base;
  $('#res-silver b').textContent = Math.floor(base.silver);
  $('#food-used').textContent = getFoodUsed();
  $('#food-cap').textContent = base.foodCap;
  $('#res-provinces b').textContent = state.provinces.length;
  $('#res-heroes b').textContent = state.generals.length;
}

function renderBuildButtons() {
  const wrap = $('#build-buttons');
  wrap.innerHTML = '';
  const cfgB = cfgBuildings();
  const order = ['grain', 'mine', 'barracks', 'stable', 'tower'];
  for (const id of order) {
    const def = cfgB[id];
    const hasReq = !def.require || state.buildings.some((b) => b.type === def.require);
    const afford = state.base.silver >= def.cost;
    const btn = document.createElement('button');
    btn.className = 'b-btn';
    btn.innerHTML = `${def.name}<small>${def.cost}银${def.require ? '·需' + cfgB[def.require].name : ''}</small>`;
    btn.disabled = !hasReq || !afford;
    btn.onclick = () => {
      ui.placeMode = { type: id, size: def.size };
      setStatus(`放置「${def.name}」：左键确认，右键取消`);
      $('#build-hint').textContent = def.desc;
    };
    wrap.appendChild(btn);
  }
}

function renderTrainButtons() {
  const wrap = $('#train-buttons');
  wrap.innerHTML = '';
  const cfgU = cfgUnits();
  const order = ['spear', 'archer', 'wagon', 'cavalry', 'ram', 'catapult'];
  for (const id of order) {
    const def = cfgU[id];
    const needBuilding = ['spear', 'archer', 'wagon'].includes(id) ? 'barracks' : 'stable';
    const hasB = state.buildings.some((b) => b.type === needBuilding);
    const afford = state.base.silver >= def.cost;
    const foodOk = getFoodUsed() + def.food <= state.base.foodCap;
    const btn = document.createElement('button');
    btn.className = 'b-btn';
    btn.innerHTML = `${def.name}<small>${def.cost}银·粮${def.food}</small>`;
    btn.title = `${def.name}：攻${def.atk} 射程${def.range}${def.vs.length ? ' 克' + def.vs.map((v) => cfgU[v].name).join('/') : ''}`;
    btn.disabled = !hasB || !afford || !foodOk;
    btn.onclick = () => doTrain(id);
    wrap.appendChild(btn);
  }
}

function renderHeroList() {
  const wrap = $('#hero-list');
  wrap.innerHTML = '';
  if (!state.generals.length) {
    wrap.innerHTML = '<p class="hint">暂无武将，点击右上角「招募武将」</p>';
    return;
  }
  const deployed = new Set(state.units.filter((u) => u.type === 'hero').map((u) => u.heroId));
  const dead = new Set((state.fallen || []).map(Number));
  for (const g of state.generals) {
    const item = document.createElement('div');
    const isDead = dead.has(Number(g.id));
    item.className = 'hero-item' + (deployed.has(g.id) ? ' deployed' : '') + (isDead ? ' fallen' : '');
    const stat = isDead ? '已阵亡' : deployed.has(g.id) ? '出战中' : `攻${g.attack}`;
    item.innerHTML = `<span class="tier">${g.tier}</span>${g.name}<span class="stat">${stat}</span>`;
    item.title = isDead ? '此将已阵亡，不能再上阵'
      : `攻${g.attack} 防${g.defense} 忠${g.loyalty} · 点击部署（出战攻${Math.round(g.attack*0.75)} 血${400+Math.round(g.defense*4)}）`;
    if (!deployed.has(g.id) && !isDead) {
      item.onclick = () => doDeploy(g.id);
    }
    wrap.appendChild(item);
  }
}

function setStatus(text) { $('#status-text').textContent = text; }

let toastTimer = null;
function toast(msg, ms = 3000) {
  const el = $('#toast');
  el.textContent = msg;
  el.classList.remove('hidden');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.add('hidden'), ms);
}

/* ==================== 初始化 ==================== */
function init() {
  const saved = localStorage.getItem('sg_player');
  if (saved) {
    try {
      const p = JSON.parse(saved);
      state.playerId = p.id;
      state.name = p.name;
      loadState().then(() => {
        $('#login-overlay').classList.add('hidden');
        $('#game').classList.remove('hidden');
        resizeCanvas();
        startLoop();
      }).catch(() => {
        localStorage.removeItem('sg_player');
      });
    } catch { /* ignore */ }
  }

  $('#btn-enter').addEventListener('click', enterGame);
  $('#player-name').addEventListener('keydown', (e) => { if (e.key === 'Enter') enterGame(); });
  $('#btn-recruit').addEventListener('click', doRecruit);
  $('#btn-demolish').addEventListener('click', doDemolish);
  $('#btn-logout').addEventListener('click', () => {
    localStorage.removeItem('sg_player');
    location.reload();
  });

  setupInput();
  window.addEventListener('resize', resizeCanvas);
  resizeCanvas();
}

init();
