/**
 * 三国霸业 · 即时战略版 —— 世界静态数据（单一权威来源）
 * 地图 / 十三州敌营 / 建筑 / 兵种 / 武将卡池
 * 前端通过 /api/state 的 config 字段获取本文件数据，避免双份维护
 */

// 地图尺寸（格子数）
export const MAP_W = 100;
export const MAP_H = 70;

// 银矿点（辎重车采集目标），坐标为格子坐标
export const MINES = [
  { x: 20, y: 40 }, { x: 26, y: 48 }, { x: 30, y: 36 },
  { x: 44, y: 20 }, { x: 52, y: 52 }, { x: 70, y: 16 },
  { x: 74, y: 50 }, { x: 88, y: 40 }, { x: 12, y: 20 },
];

// 十三州：区域 rect（格）、敌营锚点、守军强度、相邻州
// garrison 沿用原数据：400~2400，敌营建筑 HP 与守军规模由它折算
export const PROVINCES = [
  { id: 'liangzhou', name: '凉州', rect: { x: 4, y: 4, w: 18, h: 15 }, camp: { x: 13, y: 12 }, garrison: 2000, reward: 140, neighbors: ['sili', 'bingzhou', 'yizhou'] },
  { id: 'bingzhou',  name: '并州', rect: { x: 24, y: 4, w: 18, h: 13 }, camp: { x: 33, y: 11 }, garrison: 1400, reward: 90,  neighbors: ['sili', 'jizhou', 'youzhou', 'liangzhou'] },
  { id: 'youzhou',   name: '幽州', rect: { x: 44, y: 4, w: 16, h: 13 }, camp: { x: 52, y: 11 }, garrison: 1800, reward: 120, neighbors: ['jizhou', 'bingzhou', 'qingzhou'] },
  { id: 'jizhou',    name: '冀州', rect: { x: 62, y: 4, w: 16, h: 13 }, camp: { x: 70, y: 11 }, garrison: 1600, reward: 110, neighbors: ['yanzhou', 'bingzhou', 'youzhou', 'qingzhou'] },
  { id: 'qingzhou',  name: '青州', rect: { x: 80, y: 4, w: 14, h: 13 }, camp: { x: 87, y: 11 }, garrison: 1000, reward: 80,  neighbors: ['jizhou', 'yanzhou', 'xuzhou', 'youzhou'] },
  { id: 'sili',      name: '司隶', rect: { x: 24, y: 21, w: 18, h: 15 }, camp: { x: 33, y: 29 }, garrison: 2400, reward: 150, neighbors: ['yuzhou', 'yanzhou', 'bingzhou', 'liangzhou', 'jingzhou'] },
  { id: 'yanzhou',   name: '兖州', rect: { x: 44, y: 21, w: 16, h: 13 }, camp: { x: 52, y: 28 }, garrison: 900,  reward: 70,  neighbors: ['sili', 'yuzhou', 'jizhou', 'qingzhou', 'xuzhou'] },
  { id: 'xuzhou',    name: '徐州', rect: { x: 62, y: 21, w: 16, h: 13 }, camp: { x: 70, y: 28 }, garrison: 800,  reward: 60,  neighbors: ['yanzhou', 'yuzhou', 'qingzhou', 'yangzhou'] },
  { id: 'yangzhou',  name: '扬州', rect: { x: 80, y: 21, w: 14, h: 15 }, camp: { x: 87, y: 29 }, garrison: 1500, reward: 100, neighbors: ['yuzhou', 'xuzhou', 'jingzhou', 'jiaozhou'] },
  { id: 'yuzhou',    name: '豫州', rect: { x: 24, y: 40, w: 18, h: 15 }, camp: { x: 33, y: 48 }, garrison: 0,    reward: 40,  neighbors: ['sili', 'yanzhou', 'xuzhou', 'yangzhou', 'jingzhou'], home: true },
  { id: 'jingzhou',  name: '荆州', rect: { x: 24, y: 58, w: 18, h: 14 }, camp: { x: 33, y: 66 }, garrison: 1700, reward: 115, neighbors: ['sili', 'yuzhou', 'yangzhou', 'yizhou', 'jiaozhou'] },
  { id: 'yizhou',    name: '益州', rect: { x: 46, y: 56, w: 16, h: 13 }, camp: { x: 54, y: 63 }, garrison: 1900, reward: 130, neighbors: ['jingzhou', 'liangzhou', 'jiaozhou'] },
  { id: 'jiaozhou',  name: '交州', rect: { x: 64, y: 56, w: 16, h: 13 }, camp: { x: 72, y: 63 }, garrison: 1300, reward: 85,  neighbors: ['yangzhou', 'jingzhou', 'yizhou'] },
];

export const PROVINCE_BY_ID = Object.fromEntries(PROVINCES.map((p) => [p.id, p]));

// 建筑
// foodBonus：军屯/大营提供的粮草上限（类比红警电力）
// size：占地边长（格），2=2x2，3=3x3
// require：前置建筑类型（已建过任意一座即解锁）
export const BUILDINGS = {
  camp:     { name: '大营',   cost: 0,   hp: 4000, size: 3, foodBonus: 100, require: null,     desc: '一方基业，被毁则前功尽弃', icon: '营' },
  grain:    { name: '军屯',   cost: 200, hp: 900,  size: 2, foodBonus: 50,  require: null,     desc: '广积粮草，粮草上限 +50', icon: '屯' },
  mine:     { name: '屯田所', cost: 300, hp: 1000, size: 2, foodBonus: 50,  require: 'grain',  desc: '积谷屯粮，粮草上限 +50（辎重车已自行寻矿）', icon: '田' },
  barracks: { name: '校场',   cost: 250, hp: 1100, size: 2, foodBonus: 0,   require: null,     desc: '训练枪兵、弓兵、辎重车', icon: '校' },
  stable:   { name: '马厩',   cost: 450, hp: 1300, size: 2, foodBonus: 0,   require: 'barracks', desc: '训练骑兵、冲车、投石车', icon: '厩' },
  tower:    { name: '箭楼',   cost: 150, hp: 800,  size: 1, foodBonus: 0,   require: 'barracks', desc: '自动御敌', icon: '箭', atk: 48, range: 6 },
};

// 兵种
// food：占用粮草（红警电力）
// vs：克制目标类型，对克制目标伤害 ×strongMul
// vsBuilding：对建筑伤害倍率
export const UNITS = {
  spear:    { name: '枪兵',   cost: 80,  hp: 130, atk: 16, range: 1, speed: 1.7, food: 1, vs: ['cavalry'], strongMul: 2,    vsBuilding: 0.6, icon: '枪' },
  archer:   { name: '弓兵',   cost: 120, hp: 85,  atk: 20, range: 5, speed: 1.4, food: 1, vs: ['spear'],   strongMul: 2,    vsBuilding: 0.5, icon: '弓' },
  cavalry:  { name: '骑兵',   cost: 220, hp: 170, atk: 24, range: 1, speed: 3.1, food: 2, vs: ['archer'],  strongMul: 2,    vsBuilding: 0.7, icon: '骑' },
  ram:      { name: '冲车',   cost: 320, hp: 520, atk: 36, range: 1, speed: 1.0, food: 2, vs: [],          strongMul: 1,    vsBuilding: 3,   icon: '冲' },
  catapult: { name: '投石车', cost: 280, hp: 170, atk: 42, range: 7, speed: 0.9, food: 2, vs: [],          strongMul: 1,    vsBuilding: 2,   icon: '投' },
  wagon:    { name: '辎重车', cost: 200, hp: 300, atk: 0,  range: 0, speed: 1.5, food: 1, vs: [],          strongMul: 1,    vsBuilding: 0.1, icon: '辎', miner: true },
};

// 英雄（武将）单位基础数值：由武将卡生成
export const HERO_UNIT = { hp: 650, atk: 55, range: 2, speed: 2.2, food: 5, vsBuilding: 0.4 };

// 武将卡池（保留抽卡系统）
export const GENERAL_POOL = [
  { name: '吕布',   tier: 'SSR', attack: 100, defense: 78, loyalty: 50, cost: 1500 },
  { name: '关羽',   tier: 'SSR', attack: 97,  defense: 93, loyalty: 95, cost: 1200 },
  { name: '张飞',   tier: 'SSR', attack: 95,  defense: 88, loyalty: 90, cost: 1000 },
  { name: '赵云',   tier: 'SSR', attack: 96,  defense: 95, loyalty: 96, cost: 1200 },
  { name: '马超',   tier: 'SSR', attack: 96,  defense: 84, loyalty: 80, cost: 1000 },
  { name: '典韦',   tier: 'SSR', attack: 93,  defense: 96, loyalty: 98, cost: 1000 },
  { name: '诸葛亮', tier: 'SSR', attack: 82,  defense: 99, loyalty: 99, cost: 1400 },
  { name: '周瑜',   tier: 'SSR', attack: 94,  defense: 92, loyalty: 90, cost: 1200 },
  { name: '曹操',   tier: 'SSR', attack: 92,  defense: 94, loyalty: 88, cost: 1300 },
  { name: '司马懿', tier: 'SSR', attack: 90,  defense: 97, loyalty: 60, cost: 1400 },
  { name: '张辽',   tier: 'SR', attack: 90, defense: 85, loyalty: 88, cost: 600 },
  { name: '孙策',   tier: 'SR', attack: 92, defense: 80, loyalty: 85, cost: 600 },
  { name: '黄忠',   tier: 'SR', attack: 90, defense: 80, loyalty: 90, cost: 550 },
  { name: '夏侯惇', tier: 'SR', attack: 89, defense: 82, loyalty: 92, cost: 550 },
  { name: '太史慈', tier: 'SR', attack: 88, defense: 86, loyalty: 88, cost: 550 },
  { name: '徐晃',   tier: 'SR', attack: 88, defense: 84, loyalty: 86, cost: 500 },
  { name: '甘宁',   tier: 'SR', attack: 89, defense: 78, loyalty: 82, cost: 500 },
  { name: '张郃',   tier: 'SR', attack: 86, defense: 86, loyalty: 85, cost: 500 },
  { name: '姜维',   tier: 'SR', attack: 86, defense: 88, loyalty: 90, cost: 550 },
  { name: '吕蒙',   tier: 'SR', attack: 85, defense: 85, loyalty: 84, cost: 500 },
  { name: '陆逊',   tier: 'SR', attack: 84, defense: 90, loyalty: 89, cost: 550 },
  { name: '庞统',   tier: 'SR', attack: 80, defense: 92, loyalty: 87, cost: 500 },
  { name: '魏延',   tier: 'SR', attack: 87, defense: 80, loyalty: 75, cost: 450 },
  { name: '郭嘉',   tier: 'SR', attack: 78, defense: 93, loyalty: 93, cost: 500 },
  { name: '颜良',   tier: 'R', attack: 82, defense: 60, loyalty: 70, cost: 210 },
  { name: '华雄',   tier: 'R', attack: 79, defense: 62, loyalty: 72, cost: 180 },
  { name: '高览',   tier: 'R', attack: 78, defense: 66, loyalty: 74, cost: 190 },
  { name: '关平',   tier: 'R', attack: 76, defense: 74, loyalty: 92, cost: 200 },
  { name: '关兴',   tier: 'R', attack: 76, defense: 70, loyalty: 90, cost: 190 },
  { name: '张苞',   tier: 'R', attack: 75, defense: 68, loyalty: 88, cost: 180 },
  { name: '乐进',   tier: 'R', attack: 75, defense: 72, loyalty: 85, cost: 190 },
  { name: '马岱',   tier: 'R', attack: 74, defense: 72, loyalty: 87, cost: 180 },
  { name: '文聘',   tier: 'R', attack: 74, defense: 72, loyalty: 84, cost: 180 },
  { name: '陈到',   tier: 'R', attack: 74, defense: 76, loyalty: 90, cost: 200 },
  { name: '曹洪',   tier: 'R', attack: 73, defense: 70, loyalty: 80, cost: 170 },
  { name: '徐盛',   tier: 'R', attack: 72, defense: 74, loyalty: 83, cost: 170 },
  { name: '周仓',   tier: 'R', attack: 72, defense: 70, loyalty: 95, cost: 150 },
  { name: '严颜',   tier: 'R', attack: 72, defense: 72, loyalty: 89, cost: 170 },
  { name: '丁奉',   tier: 'R', attack: 73, defense: 68, loyalty: 82, cost: 160 },
  { name: '王平',   tier: 'R', attack: 70, defense: 74, loyalty: 88, cost: 160 },
  { name: '李典',   tier: 'R', attack: 70, defense: 73, loyalty: 85, cost: 160 },
  { name: '廖化',   tier: 'R', attack: 68, defense: 66, loyalty: 90, cost: 120 },
  { name: '凌统',   tier: 'R', attack: 76, defense: 70, loyalty: 85, cost: 180 },
  { name: '潘凤',   tier: 'R', attack: 80, defense: 50, loyalty: 60, cost: 150 },
];
