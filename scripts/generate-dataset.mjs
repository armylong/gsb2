// 固定数据集生成器（确定性种子，输出可复现）。
// 产出：
//   public/data/records.json   摘要列表所需的 12000 条校准记录（冷开只加载它）
//   public/data/relations.json 关系图所需的全部类型化边（仅展开画布时才请求）
//
// 设计上刻意埋入的身份陷阱：
//   1) 同一台仪器的 10 次周期校准拥有完全相同的展示名（同名记录组）；
//   2) 形态近似的稳定标识 CAL-000123 / CAL-001230、CAL-000427 / CAL-004270，
//      以及只出现在 legacyCode 里的近形编号；
//   3) 批次枢纽节点度数接近 50，溯源链中存在高连通节点。
// 所有选择/路由一律以 canonical id 为准，name / legacyCode 只用于搜索展示。

import { mkdirSync, writeFileSync, statSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const outDir = resolve(root, 'public', 'data');
mkdirSync(outDir, { recursive: true });

const SEED = 50213;
const RECORD_COUNT = 12000; // >= 10000 的固定节点数
const INSTRUMENT_COUNT = 1200; // 每台仪器 10 条周期校准记录
const RECORDS_PER_INSTRUMENT = 10;
const BATCH_COUNT = 240; // 每批 50 条（5 台仪器 × 10 条）
const RECORDS_PER_BATCH = RECORD_COUNT / BATCH_COUNT; // 50

// ---------- 确定性 PRNG ----------
function mulberry32(seed) {
  let a = seed >>> 0;
  return function next() {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const rand = mulberry32(SEED);
const pick = (arr) => arr[Math.floor(rand() * arr.length)];
const pad = (n, w) => String(n).padStart(w, '0');

// ---------- 词表 ----------
const ORGANIZATIONS = [
  '华北区计量校准中心',
  '长三角精密测量实验室',
  '珠三角仪器检定站',
  '西南质量检测研究院',
  '中原计量技术有限公司',
  '渤海湾标准物质实验室',
  '长江流域校准服务中心',
  '秦川工业计量站',
];
const OPERATORS = [
  '王建国', '李婉仪', '张启明', '刘思远', '陈静怡', '杨浩然', '赵晓峰', '黄雅琴',
  '周文斌', '吴海燕', '徐立群', '孙嘉禾', '马天佑', '朱佩珊', '胡永强', '郭晓梅',
  '何俊峰', '高慧敏', '林泽宇', '罗倩', '郑凯旋', '梁淑华', '谢明轩', '韩雪梅',
];
// modelCode / 型号名 / 校准项目 / 单位
const MODELS = [
  { code: 'Y100', name: '精密压力表 Y-100', item: '压力示值', unit: 'MPa' },
  { code: 'SPRT25', name: '标准铂电阻温度计 SPRT-25', item: '温度示值', unit: '℃' },
  { code: 'M1200', name: '数字多用表 DM-1200', item: '直流电压', unit: 'V' },
  { code: 'MG200', name: '电子天平 MG-200g', item: '质量示值', unit: 'g' },
  { code: 'CF50', name: '数显卡尺 CF-50', item: '长度尺寸', unit: 'mm' },
  { code: 'PHS3C', name: '实验室 pH 计 PHS-3C', item: 'pH 示值', unit: 'pH' },
  { code: 'AT720', name: '原子吸收分光光度计 AT-720', item: '吸光度', unit: 'Abs' },
  { code: 'EM300', name: '电磁流量计 EM-300', item: '流量系数', unit: 'm³/h' },
  { code: 'TH10', name: '温湿度记录仪 TH-10', item: '温湿度', unit: '%RH' },
  { code: 'OSC4', name: '数字示波器 OSC-4', item: '时间基准', unit: 's' },
  { code: 'TORQ50', name: '扭矩扳手 TORQ-50', item: '扭矩', unit: 'N·m' },
  { code: 'CMM9', name: '三坐标测量机 CMM-9', item: '空间尺寸', unit: 'mm' },
];
const RESULT_POOL = ['pass', 'pass', 'pass', 'pass', 'pass', 'pass', 'pass', 'conditional', 'conditional', 'fail'];
const STATUS_BY_RESULT = { pass: 'valid', conditional: 'due-soon', fail: 'expired' };

function isoDate(d) {
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1, 2)}-${pad(d.getUTCDate(), 2)}`;
}
function addDays(dateStr, days) {
  const d = new Date(`${dateStr}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return isoDate(d);
}

// 时间轴：2024-01-05 ~ 2026-11-20，按记录序号单调推进（同仪器 k 递增 => 日期递增）
const AXIS_START = Date.UTC(2024, 0, 5);
const AXIS_SPAN_DAYS = Math.round((Date.UTC(2026, 10, 20) - AXIS_START) / 86400000);
function dateForIndex(i) {
  const day = Math.floor((i / RECORD_COUNT) * AXIS_SPAN_DAYS) + Math.floor(rand() * 3);
  return isoDate(new Date(AXIS_START + day * 86400000));
}

// ---------- 显式身份陷阱锚点（id 即记录序号 +1） ----------
// j=1 对应 MODELS[1] = 标准铂电阻温度计 SPRT-25；仪器 j 的 10 条记录序号为 j*10..j*10+9
// => id CAL-000011 .. CAL-000020，展示名完全相同。
// 它们都落在批次 0（序号 0..49），批次枢纽为 CAL-000001（度数约 58 的高连通节点）。
const TRAP = {
  sameNameInstrumentIndex: 1,
  sameNameIds: ['CAL-000011', 'CAL-000012', 'CAL-000013', 'CAL-000014', 'CAL-000015',
    'CAL-000016', 'CAL-000017', 'CAL-000018', 'CAL-000019', 'CAL-000020'],
  sameNamePickA: 'CAL-000013', // 第 3 次校准（k=2）
  sameNamePickB: 'CAL-000018', // 第 8 次校准（k=7）
  nearIdPairs: [['CAL-000123', 'CAL-001230'], ['CAL-000427', 'CAL-004270']],
  focus: 'CAL-000013',
  batchHubOfFocus: 'CAL-000001', // 批次 BATCH-2024-001 的枢纽
};

// ---------- 生成记录 ----------
const records = [];
for (let j = 0; j < INSTRUMENT_COUNT; j++) {
  const model = MODELS[j % MODELS.length];
  const instrumentId = `INS-${model.code}-${pad(j + 1, 4)}`;
  const instrumentSerial = `SN-${model.code}-${pad(1000 + j, 5)}`;
  for (let k = 0; k < RECORDS_PER_INSTRUMENT; k++) {
    const i = j * RECORDS_PER_INSTRUMENT + k; // 0-based 全局序号
    const id = `CAL-${pad(i + 1, 6)}`;
    const batchIndex = Math.floor(i / RECORDS_PER_BATCH); // 0..239
    const batchId = `BATCH-2024-${pad(batchIndex + 1, 3)}`; // 年份段仅作编号，日期由轴决定
    const calibratedAt = dateForIndex(i);
    const result = pick(RESULT_POOL);
    // 有效期 365 天；个别条件/不合格记录缩短，制造状态分布
    const validityDays = result === 'fail' ? 180 : result === 'conditional' ? 270 : 365;
    const status = STATUS_BY_RESULT[result];
    const organization = ORGANIZATIONS[(j + k) % ORGANIZATIONS.length];
    const certNo = `CERT-${calibratedAt.slice(0, 4)}-${pad(i + 1, 7)}`;
    // 近形 legacyCode：给特定锚点记录额外写一个肉眼极易混淆的旧编号
    let legacyCode = '';
    if (id === 'CAL-000123') legacyCode = 'JL-CAL-000123';
    else if (id === 'CAL-001230') legacyCode = 'JL-CAL-001230';
    else if (id === 'CAL-000427') legacyCode = 'JL-CAL-000427';
    else if (id === 'CAL-004270') legacyCode = 'JL-CAL-004270';
    else if (rand() < 0.02) legacyCode = `OLD-${pad(Math.floor(rand() * 900000) + 100000, 6)}`;

    records.push({
      id,
      legacyCode,
      name: `${model.name} 校准记录`, // 同仪器 10 条完全同名 —— 身份陷阱的根源
      item: model.item,
      unit: model.unit,
      instrumentId,
      instrumentSerial,
      instrumentModel: model.name,
      batchId,
      organization,
      operator: OPERATORS[(j * 3 + k) % OPERATORS.length],
      calibratedAt,
      validUntil: addDays(calibratedAt, validityDays),
      status,
      result,
      certificateNo: certNo,
    });
  }
}

// 少量记录被修订过：状态置为 revised（与 revision-of 边对应）
const revisedTargets = new Set();
for (let n = 0; n < 300; n++) {
  const i = Math.floor(rand() * RECORD_COUNT);
  const r = records[i];
  r.status = 'revised';
  revisedTargets.add(r.id);
}

const byId = new Map(records.map((r) => [r.id, r]));
// 锚点完整性自检（生成器自身必须保证陷阱存在）
for (const id of [TRAP.sameNamePickA, TRAP.sameNamePickB, TRAP.batchHubOfFocus, ...TRAP.sameNameIds,
  ...TRAP.nearIdPairs.flat()]) {
  if (!byId.has(id)) throw new Error(`anchor record missing: ${id}`);
}
const trapName = byId.get(TRAP.sameNamePickA).name;
if (new Set(TRAP.sameNameIds.map((id) => byId.get(id).name)).size !== 1) {
  throw new Error('same-name trap records must share one display name');
}

// ---------- 生成边 ----------
const edges = [];
const edgeKeys = new Set();
function addEdge(source, target, type, note) {
  if (!byId.has(source) || !byId.has(target) || source === target) return;
  const key = `${source}|${target}|${type}`;
  if (edgeKeys.has(key)) return;
  edgeKeys.add(key);
  edges.push({ id: `EDGE-${pad(edges.length + 1, 7)}`, source, target, type, ...(note ? { note } : {}) });
}

// 1) recalibrates 周期复校：同仪器内较新记录 -> 较旧记录（每台 9 条，共 10800）
for (let j = 0; j < INSTRUMENT_COUNT; j++) {
  for (let k = 1; k < RECORDS_PER_INSTRUMENT; k++) {
    const newer = records[j * RECORDS_PER_INSTRUMENT + k].id;
    const older = records[j * RECORDS_PER_INSTRUMENT + (k - 1)].id;
    addEdge(newer, older, 'recalibrates', '周期复校');
  }
}

// 2) shares-standard 共用标准器：每批 50 条都连到批次枢纽（批次首条），240*49=11760
for (let b = 0; b < BATCH_COUNT; b++) {
  const start = b * RECORDS_PER_BATCH;
  const hub = records[start].id;
  for (let i = start + 1; i < start + RECORDS_PER_BATCH; i++) {
    addEdge(records[i].id, hub, 'shares-standard', '同一批使用同一标准器');
  }
}

// 3) traceable-to 量值溯源链：600 条长度 20 的链（11400 条边），强制把陷阱锚点织入
const CHAIN_COUNT = 600;
const CHAIN_LEN = 20;
const forcedChainNodes = [
  TRAP.sameNamePickA, TRAP.sameNamePickB, TRAP.batchHubOfFocus,
  TRAP.nearIdPairs[0][0], TRAP.nearIdPairs[0][1], TRAP.nearIdPairs[1][0], TRAP.nearIdPairs[1][1],
];
for (let c = 0; c < CHAIN_COUNT; c++) {
  const chain = [];
  for (let p = 0; p < CHAIN_LEN; p++) {
    if (c === 0 && p < forcedChainNodes.length) {
      chain.push(forcedChainNodes[p]); // 第一条链专门承载身份陷阱节点
    } else {
      chain.push(`CAL-${pad(1 + Math.floor(rand() * RECORD_COUNT), 6)}`);
    }
  }
  for (let p = 1; p < CHAIN_LEN; p++) {
    addEdge(chain[p], chain[p - 1], 'traceable-to', '量值溯源至更高等级标准');
  }
}

// 4) revision-of 修订替代：300 条（修订后记录 -> 原记录）
const revisedList = [...revisedTargets];
for (let n = 0; n < revisedList.length; n++) {
  const original = revisedList[n];
  // 选一个同仪器的更早记录作为“原证书”；找不到就用确定性邻近记录
  const origIndex = (Number(original.slice(4)) - 1);
  const j = Math.floor(origIndex / RECORDS_PER_INSTRUMENT);
  const k = origIndex % RECORDS_PER_INSTRUMENT;
  const olderK = Math.max(0, k - 1);
  const originalId = records[j * RECORDS_PER_INSTRUMENT + olderK].id;
  addEdge(original, originalId, 'revision-of', '修订换发，替代原记录');
}

// 按 id 排序输出，保证文件稳定
edges.sort((a, b) => (a.id < b.id ? -1 : 1));
// 排序后重排 edge id（保持稳定序号）
edges.forEach((e, i) => { e.id = `EDGE-${pad(i + 1, 7)}`; });

const relationTypes = [
  { id: 'traceable-to', label: '量值溯源', directed: true },
  { id: 'recalibrates', label: '周期复校', directed: true },
  { id: 'revision-of', label: '修订替代', directed: true },
  { id: 'shares-standard', label: '共用标准器', directed: false },
];

const recordsPayload = {
  format: 'lineage-records/v1',
  seed: SEED,
  count: records.length,
  generatedFor: 'task-50213',
  traps: {
    sameNameDisplayName: trapName,
    sameNameIds: TRAP.sameNameIds,
    sameNamePickA: TRAP.sameNamePickA,
    sameNamePickB: TRAP.sameNamePickB,
    nearIdPairs: TRAP.nearIdPairs,
    focus: TRAP.focus,
    batchHubOfFocus: TRAP.batchHubOfFocus,
  },
  records,
};
const relationsPayload = {
  format: 'lineage-relations/v1',
  seed: SEED,
  nodeCount: records.length,
  edgeCount: edges.length,
  relationTypes,
  edges,
};

writeFileSync(resolve(outDir, 'records.json'), JSON.stringify(recordsPayload));
writeFileSync(resolve(outDir, 'relations.json'), JSON.stringify(relationsPayload));

const rb = statSync(resolve(outDir, 'records.json')).size;
const eb = statSync(resolve(outDir, 'relations.json')).size;
console.log(`[gen-data] records=${records.length} edges=${edges.length} ` +
  `records.json=${(rb / 1024).toFixed(1)}KiB relations.json=${(eb / 1024).toFixed(1)}KiB`);
console.log(`[gen-data] trap A=${TRAP.sameNamePickA} B=${TRAP.sameNamePickB} focus=${TRAP.focus} ` +
  `name="${trapName}"`);
