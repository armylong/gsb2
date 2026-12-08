#!/usr/bin/env node
/**
 * 生成三份说明页的独立内容：
 *  - 每页一个 data.json（结构不同，供各页独立渲染）
 *  - 每页三张独特 SVG 插图
 *  - 每页一个 manifest（资产清单 + 字节数，供预热预算使用）
 *  - public/docs/manifest.json 汇总
 * 生成结果确定、可重复；体积足够在慢网下观察预热收益与浪费。
 */
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const publicDir = join(root, 'public');

function rand(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

const DOCS = {
  install: {
    title: '安装说明',
    short: '开箱、就位与首次通电',
    summary: '从木箱取出到首次抽真空，含接口扭矩、气路检漏与上电检查。',
    accent: '#0f766e',
    accentSoft: '#ccfbf1',
    updated: '2026-11-18',
    revision: 'R4.2',
    instrument: 'ZL-900 精密检漏仪',
    line: '第 1 章 / 安装与首次通电',
  },
  calibration: {
    title: '校准说明',
    short: '标准件比对与漂移判定',
    summary: '用参考漏孔建立响应曲线，记录零点、跨度与重复性偏差。',
    accent: '#b45309',
    accentSoft: '#fef3c7',
    updated: '2026-12-02',
    revision: 'C7.1',
    instrument: 'ZL-900 精密检漏仪',
    line: '第 4 章 / 计量校准',
  },
  maintenance: {
    title: '保养说明',
    short: '日检、周检与季度耗材',
    summary: '按班次清洁进气口，按季度更换滤芯并核对真空泵油位。',
    accent: '#4338ca',
    accentSoft: '#e0e7ff',
    updated: '2026-10-29',
    revision: 'M3.6',
    instrument: 'ZL-900 精密检漏仪',
    line: '第 6 章 / 周期保养',
  },
};
export { DOCS };

// ---------- 内容数据 ----------
function installData() {
  const r = rand(2401);
  const steps = [];
  const stepText = [
    ['拆除外包装', '沿木箱侧面虚线切开防潮膜，保留随机文件袋与四个减震垫。'],
    ['核对装箱单', '主机、电源线、USB 线、检漏软管、标准漏孔、备用滤芯共 6 项。'],
    ['选择台位', '台面承重不低于 80 kg，机身背面留出 150 mm 散热间隙。'],
    ['调平机脚', '旋转四个调平脚，使气泡水平仪居中，误差小于 0.5°。'],
    ['连接气路', '快插接头插入后回拉 2 mm 确认锁止，软管弯曲半径大于 60 mm。'],
    ['接入参考漏孔', '标准漏孔垂直安装，避免油脂进入毛细管，接口扭矩 12 N·m。'],
    ['连接排气管', '排气管引至通风处，末端不得浸水，管长不超过 3 m。'],
    ['检查电源', '确认接地电阻小于 4 Ω，电压波动在额定值 ±10% 以内。'],
    ['首次上电', '按下电源键，等待自检进度条完成，屏幕显示 STANDBY。'],
    ['预热电路', '连续通电 30 min，环境温度稳定后进入测量模式。'],
    ['抽真空', '关闭进气阀，启动真空泵，观察真空度下降至 5 Pa 以下。'],
    ['保压检漏', '关闭泵阀保持 60 s，压升不超过 0.8 Pa 判定气路密封。'],
    ['零点确认', '未接工件时读数在 ±2 Pa 内，否则执行零点校正。'],
    ['通气复压', '缓慢打开进气阀，避免冲击传感器，复压时间不少于 5 s。'],
    ['安装滤芯', '按箭头方向装入进气滤芯，旋紧至刻度线，不得徒手硬拧。'],
    ['登记序列号', '将设备序列号与台位编号写入设备台账并粘贴二维码。'],
    ['保存验收单', '记录环境温湿度、真空曲线与零点读数，双方签字。'],
    ['移交培训', '向操作员演示启停、清零与急停位置，保留培训签到表。'],
  ];
  for (let i = 0; i < stepText.length; i++) {
    steps.push({
      no: i + 1,
      title: stepText[i][0],
      detail: stepText[i][1],
      minutes: Math.round(3 + r() * 24),
      owner: i < 8 ? '安装工程师' : '现场操作员',
      evidence: `IMG-${String(i + 1).padStart(3, '0')}`,
    });
  }
  const torques = [
    ['参考漏孔接口', 'M12 × 1.5', 12, 10, 14],
    ['进气快插', 'G1/4', 8, 6, 10],
    ['排气管接头', 'G1/2', 18, 15, 21],
    ['真空泵法兰', 'M8 × 8', 22, 19, 25],
    ['滤芯压盖', 'M10 × 1', 9, 7, 11],
    ['机脚固定', 'M6 × 12', 5, 4, 6],
    ['前面板螺钉', 'M4 × 8', 2.5, 2, 3],
    ['传感器护罩', 'M6 × 10', 6, 5, 7],
    ['接地端子', 'M5 × 8', 4, 3, 5],
    ['软管卡箍', '带宽 12', 3, 2.5, 3.5],
    ['机柜连接', 'M8 × 20', 20, 17, 23],
    ['搬运吊环', 'M10 × 20', 30, 26, 34],
  ].map(([part, spec, nominal, min, max], i) => ({
    part, spec, nominalNm: nominal, minNm: min, maxNm: max,
    material: ['不锈钢 304', '黄铜镀镍', '铝合金 6061'][i % 3],
    note: i % 4 === 0 ? '使用扭矩扳手复紧，画线标记。' : '按对角顺序分两次拧紧。',
  }));
  const leakRuns = [];
  for (let i = 0; i < 384; i++) {
    const vacuum = Math.round((2.2 + r() * 1.7) * 10) / 10;
    const rise = Math.round((0.12 + r() * 0.62) * 100) / 100;
    const temp = Math.round((19 + r() * 7) * 10) / 10;
    leakRuns.push({
      run: `L-${String(i + 1).padStart(3, '0')}`,
      vacuumPa: vacuum,
      risePa: rise,
      temperatureC: temp,
      holdSeconds: 60,
      verdict: rise <= 0.8 ? '合格' : '复检',
      operator: ['周工', '林工', '陈工'][i % 3],
      timestamp: `2026-11-${String(3 + (i % 24)).padStart(2, '0')}T${String(8 + (i % 10)).padStart(2, '0')}:${String((i * 7) % 60).padStart(2, '0')}:00+08:00`,
    });
  }
  const checklist = [
    '木箱外观无倾倒标签', '防潮膜完整', '随机文件袋齐全',
    '水平仪气泡居中', '接口无划伤', '软管无折痕',
    '接地标识清晰', '电源线无破损', '急停按钮可复位',
    '真空泵油位在刻度内', '滤芯方向正确', '排气口畅通',
    '自检无错误码', '零点在 ±2 Pa 内', '保压压升小于 0.8 Pa',
    '序列号已登记', '验收单已签字', '培训记录已归档',
  ].map((item, i) => ({
    item,
    category: ['外观', '机械', '电气', '气路', '文件'][i % 5],
    required: i % 5 !== 4,
    result: i % 7 === 0 ? '待复核' : '通过',
  }));
  return {
    meta: DOCS.install,
    steps,
    torque: { unit: 'N·m', rows: torques },
    leakTest: { sampleCount: leakRuns.length, limitPa: 0.8, rows: leakRuns },
    checklist,
    notes: [
      '抽真空前必须确认所有快插接头已回拉锁止，否则压升曲线会在第 20 秒后异常上翘。',
      '首次通电自检若出现 E-31，先检查参考漏孔是否被运输保护帽堵住，不要直接更换传感器。',
      '运输后至少静置 4 小时再上电，避免冷凝水在真空腔内聚集。',
      '设备移动到新台位后应重新执行保压检漏与零点确认，历史曲线不能替代现场验收。',
    ],
  };
}

function calibrationData() {
  const r = rand(7717);
  const points = [];
  const ranges = [0.1, 0.5, 1, 5, 10, 50, 100, 500, 1000, 5000];
  for (let i = 0; i < 480; i++) {
    const range = ranges[i % ranges.length];
    const ref = Math.round((range * (0.2 + r() * 0.8)) * 1000) / 1000;
    // 大多数点应落在 ±0.5% 内；约 6% 超差，才像真实校准记录。
    const errRaw = r() < 0.06
      ? (0.5 + r() * 0.5) * (r() < 0.5 ? -1 : 1)
      : r() * 0.98 - 0.49;
    const errorPct = Math.round(errRaw * 1000) / 1000;
    points.push({
      id: `P-${String(i + 1).padStart(3, '0')}`,
      range,
      reference: ref,
      reading: Math.round((ref * (1 + errorPct / 100)) * 1000) / 1000,
      errorPct,
      repeatability: Math.round((0.03 + r() * 0.32) * 1000) / 1000,
      temperatureC: Math.round((21 + r() * 3) * 10) / 10,
      cycle: 1 + (i % 5),
      verdict: Math.abs(errorPct) <= 0.5 ? '合格' : '超差',
    });
  }
  const drift = [];
  const refs = ['L-10', 'L-100', 'L-1000', 'L-5000'];
  for (let day = 0; day < 180; day++) {
    const d = new Date(Date.UTC(2026, 5, 1 + day));
    const item = { day: `D-${String(day + 1).padStart(3, '0')}`, date: d.toISOString().slice(0, 10) };
    for (const ref of refs) {
      item[ref] = Math.round((r() * 0.9 - 0.15) * 1000) / 1000;
    }
    item.zeroDriftPa = Math.round((r() * 0.5 - 0.25) * 100) / 100;
    item.spanDriftPct = Math.round((r() * 0.6 - 0.3) * 100) / 100;
    drift.push(item);
  }
  const uncertainty = [
    ['参考漏孔证书不确定度', 0.22, 'B 类', '标准件证书'],
    ['重复性', 0.18, 'A 类', '10 次读数标准差'],
    ['环境温度影响', 0.06, 'B 类', '20–24 °C 区间'],
    ['大气压修正', 0.05, 'B 类', '逐时记录'],
    ['读数分辨力', 0.03, 'B 类', '末位量化'],
    ['管路吸附效应', 0.11, 'B 类', '稳定 30 s 后取值'],
    ['操作者装夹差异', 0.08, 'A 类', '三人交叉'],
  ].map(([source, value, type, basis]) => ({ source, value, type, basis }));
  return {
    meta: DOCS.calibration,
    points,
    drift: { references: refs, rows: drift },
    uncertainty: {
      components: uncertainty,
      expanded: 0.53,
      coverageFactor: 2.0,
      confidence: '95%',
      decisionRule: '简单接受：|误差| ≤ 0.5% 且扩展不确定度覆盖后不超过 0.6%。',
    },
    standardLeaks: [
      { id: 'L-10', nominal: 10, unit: 'mL/min', certificate: 'CN-2026-8841', validUntil: '2027-03-14', k: 2 },
      { id: 'L-100', nominal: 100, unit: 'mL/min', certificate: 'CN-2026-8842', validUntil: '2027-03-14', k: 2 },
      { id: 'L-1000', nominal: 1000, unit: 'mL/min', certificate: 'CN-2026-8843', validUntil: '2027-03-14', k: 2 },
      { id: 'L-5000', nominal: 5000, unit: 'mL/min', certificate: 'CN-2026-8844', validUntil: '2027-03-14', k: 2 },
    ],
    notes: [
      '每换一个量程先通标准气体冲洗管路 3 次，避免上一量程残留影响低量程零点。',
      '重复性连续 10 次读数的极差超过 0.35% 时，应检查装夹与参考漏孔温度，而不是直接调整跨度。',
      '校准环境温度偏离 23 ± 2 °C 时，需按温度系数修正后再判断是否超差。',
      '漂移板允许连续 3 天超出警戒线但未超出控制线，第 4 天必须复校。',
    ],
  };
}

function maintenanceData() {
  const r = rand(9133);
  const tasks = [];
  const names = [
    ['进气口除尘', '用无绒布擦拭进气口外沿，检查是否有粉尘堆积。', '每班'],
    ['真空泵油位', '油位应位于视窗中线上下 3 mm，低于下线立即补充。', '每日'],
    ['管路外观', '检查软管无裂纹、无压扁，卡箍无松动。', '每日'],
    ['零点漂移', '空载读数记录到点检表，超过 ±3 Pa 安排复校。', '每日'],
    ['滤芯压差', '压差超过 12 kPa 或使用满 90 天即更换。', '每周'],
    ['散热风道', '清理机背风道积尘，风扇运转无异响。', '每周'],
    ['参考漏孔温度', '记录标准件表面温度，偏离 23 °C 超过 3 °C 需恒温。', '每周'],
    ['密封圈检查', '快插密封圈无切口、无永久变形，必要时更换。', '每月'],
    ['真空泵油更换', '首次 500 h 更换，之后每 2000 h 或 12 个月。', '季度'],
    ['传感器零点校正', '执行内置零点程序并保存前后读数。', '季度'],
    ['蓄电池自检', '断电后维持时钟与日志，电压低于 3.0 V 更换。', '半年'],
    ['整机计量复校', '送第三方实验室或使用候选标准件现场复校。', '年度'],
  ];
  const cadence = { 每班: 1, 每日: 2, 每周: 4, 每月: 8, 季度: 13, 半年: 26, 年度: 52 };
  for (let week = 0; week < 104; week++) {
    for (let t = 0; t < names.length; t++) {
      const [name, detail, interval] = names[t];
      const period = cadence[interval];
      if (week % period !== 0) continue;
      tasks.push({
        id: `W${String(week + 1).padStart(2, '0')}-T${String(t + 1).padStart(2, '0')}`,
        week: week + 1,
        date: new Date(Date.UTC(2023, 0, 1 + week * 7)).toISOString().slice(0, 10),
        task: name,
        detail,
        interval,
        minutes: Math.round(2 + r() * 18),
        owner: ['早班', '中班', '设备科'][t % 3],
        result: r() > 0.12 ? '完成' : '顺延',
        recordNo: `MR-${String(week + 1).padStart(3, '0')}-${String(t + 1).padStart(2, '0')}`,
        signedBy: ['王某', '李某', '赵某', '设备科'][(week + t) % 4],
        note: r() > 0.8 ? '现场湿度偏高，复核后记录。' : '',
      });
    }
  }
  const consumables = [
    ['进气滤芯', 'F-100', 90, '压差 > 12 kPa 或 90 天', 6, 2],
    ['真空泵油', 'OIL-46', 365, '首次 500 h，后续 2000 h', 2, 1],
    ['快插密封圈', 'O-12', 180, '出现切口或变形', 12, 4],
    ['参考漏孔保护帽', 'CAP-10', 365, '丢失或开裂', 4, 2],
    ['排气过滤器', 'EF-20', 180, '压差 > 8 kPa', 3, 1],
    ['防尘网', 'MESH-8', 30, '肉眼可见积尘', 10, 3],
    ['蓄电池', 'BAT-3V', 730, '电压 < 3.0 V', 1, 1],
    ['触摸屏保护膜', 'FILM-7', 180, '划痕影响读数', 5, 2],
  ].map(([name, code, lifeDays, rule, stock, min]) => ({
    name, code, lifeDays, rule, stock, min,
    status: stock <= min ? '需补货' : '库存充足',
  }));
  const inspections = [
    ['进气口', 3, '看、擦', '无粉尘、无异物'],
    ['真空泵', 5, '看、听', '油位正常、无异常噪声'],
    ['软管与卡箍', 4, '拉、看', '无裂纹、无松动'],
    ['显示屏', 2, '看', '无报警、读数稳定'],
    ['急停按钮', 1, '按、复位', '动作可靠、标识清晰'],
    ['接地线', 2, '看', '连接牢固、无锈蚀'],
    ['排气管', 3, '看', '无折弯、出口畅通'],
    ['滤芯压差', 3, '读', '低于 12 kPa'],
    ['参考漏孔', 2, '看、记', '温度 23 ± 3 °C、无油污'],
    ['设备台账', 1, '记', '当班记录完整'],
  ].map(([point, minutes, method, criterion], i) => ({
    point, minutes, method, criterion,
    zone: ['进气', '真空', '气路', '电气', '文件'][i % 5],
    order: i + 1,
  }));
  const ledger = [];
  for (let i = 0; i < 300; i++) {
    const c = consumables[i % consumables.length];
    const d = new Date(Date.UTC(2023, 0, 3 + i * 2));
    ledger.push({
      batch: `B-${String(2300 + i).padStart(5, '0')}`,
      item: c.name,
      code: c.code,
      qty: 1 + (i % 3),
      action: i % 5 === 0 ? '入库' : '领用',
      date: d.toISOString().slice(0, 10),
      operator: ['仓库', '早班', '中班', '设备科'][i % 4],
      location: ['A-03', 'B-11', 'C-07', 'D-02'][i % 4],
      note: i % 9 === 0 ? '季度盘点时核对' : '',
    });
  }
  return {
    meta: DOCS.maintenance,
    tasks,
    ledger,
    consumables,
    inspections,
    notes: [
      '更换滤芯前先关闭进气阀并泄压，避免未过滤空气瞬间进入真空腔。',
      '保养记录必须写清批次与耗材编号，季度审核会抽查滤芯更换与压差记录的对应关系。',
      '真空泵油颜色变为乳白或深黑时，不论小时数都应提前更换并检查进气是否含水。',
      '点检路线按进气→真空→气路→电气→文件的顺序执行，减少往返走动。',
    ],
  };
}

// ---------- SVG 插图 ----------
function svgWrap(w, h, title, bg, fg, body) {
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${w} ${h}" width="${w}" height="${h}" role="img" aria-label="${esc(title)}">
  <title>${esc(title)}</title>
  <rect width="${w}" height="${h}" fill="${bg}"/>
  <g font-family="ui-sans-serif, system-ui, -apple-system, 'PingFang SC', sans-serif" fill="${fg}">
${body}
  </g>
</svg>`;
}

function installSvg(kind) {
  const r = rand(kind === 'rig' ? 55 : kind === 'torque' ? 77 : 99);
  const bg = '#f0fdfa', fg = '#134e4a', accent = '#0f766e';
  if (kind === 'rig') {
    let pipes = '';
    for (let i = 0; i < 260; i++) {
      const x = 60 + (i % 26) * 22, y = 120 + Math.floor(i / 26) * 38;
      pipes += `<rect x="${x}" y="${y}" width="16" height="16" rx="3" fill="${i % 3 ? '#99f6e4' : '#5eead4'}"/>`;
    }
    const boxes = [
      [70, 90, 150, 90, '主机'], [260, 90, 120, 90, '参考漏孔'], [420, 90, 110, 90, '真空泵'],
      [70, 250, 150, 70, '进气阀'], [260, 250, 120, 70, '滤芯'], [420, 250, 110, 70, '排气'],
    ].map(([x, y, w, h, label]) => `
      <rect x="${x}" y="${y}" width="${w}" height="${h}" rx="10" fill="#ffffff" stroke="${accent}" stroke-width="2"/>
      <text x="${x + w / 2}" y="${y + h / 2 + 5}" font-size="15" text-anchor="middle">${label}</text>`).join('');
    let paths = '';
    for (let i = 0; i < 120; i++) {
      const x = 30 + r() * 520, y = 30 + r() * 340;
      paths += `<circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="${(r() * 2.4 + .6).toFixed(1)}" fill="${accent}" opacity="${(0.05 + r() * 0.12).toFixed(2)}"/>`;
    }
    return svgWrap(600, 400, '安装台架与气路布置', bg, fg, `${paths}
      <text x="30" y="42" font-size="22" font-weight="700">台架与气路布置</text>
      <text x="30" y="66" font-size="12" opacity=".7">ZL-900 / 建议台位 1.8 m × 0.9 m / 背面留出 150 mm</text>
      ${boxes}
      <path d="M220 135 H260" stroke="${accent}" stroke-width="4" marker-end="url(#a)"/>
      <path d="M380 135 H420" stroke="${accent}" stroke-width="4" marker-end="url(#a)"/>
      <path d="M145 180 V250" stroke="${accent}" stroke-width="4"/>
      <path d="M220 285 H260" stroke="${accent}" stroke-width="4"/>
      <path d="M380 285 H420" stroke="${accent}" stroke-width="4"/>
      <path d="M95 250 V180" stroke="${accent}" stroke-width="4"/>
      <defs><marker id="a" markerWidth="8" markerHeight="8" refX="7" refY="4" orient="auto"><path d="M0 0 L8 4 L0 8z" fill="${accent}"/></marker></defs>
      <text x="30" y="382" font-size="11" opacity=".65">实线为气路方向；虚线区域需保留检修空间</text>`);
  }
  if (kind === 'torque') {
    let bars = '';
    for (let i = 0; i < 12; i++) {
      const x = 95 + i * 42, nominal = 2.5 + i * 2.4;
      const h = nominal * 6;
      bars += `<rect x="${x}" y="${300 - h}" width="20" height="${h}" rx="3" fill="${i % 2 ? '#2dd4bf' : '#14b8a6'}"/>
        <text x="${x + 10}" y="${318}" font-size="10" text-anchor="middle" transform="rotate(-40 ${x + 10} 318)">M${(i % 4) + 4}</text>`;
    }
    return svgWrap(600, 400, '接口扭矩分区', bg, fg, `
      <text x="30" y="42" font-size="22" font-weight="700">接口扭矩分区</text>
      <text x="30" y="66" font-size="12" opacity=".7">单位 N·m / 阴影带为允许区间</text>
      <rect x="85" y="102" width="500" height="210" rx="8" fill="#ffffff" stroke="#99f6e4"/>
      ${bars}
      <path d="M85 300 H585" stroke="#0f766e" stroke-width="1.5"/>
      <path d="M85 300 V102" stroke="#0f766e" stroke-width="1.5"/>
      <text x="30" y="350" font-size="12">扭矩复紧顺序：参考漏孔 → 真空泵法兰 → 进气快插 → 其余附件</text>
      <text x="30" y="372" font-size="12" opacity=".7">超过上限 10% 必须拆下检查螺纹，不得用生料带补偿</text>`);
  }
  let pts = '';
  for (let i = 0; i <= 180; i++) {
    const x = 70 + i * 2.9;
    const y = 330 - (i < 35 ? i * 6.5 : 205 + Math.sin(i / 22) * 6 - Math.log(i - 30) * 7);
    pts += `${x.toFixed(1)},${Math.max(70, y).toFixed(1)} `;
  }
  return svgWrap(600, 400, '首次抽真空曲线', bg, fg, `
    <text x="30" y="42" font-size="22" font-weight="700">首次抽真空曲线</text>
    <text x="30" y="66" font-size="12" opacity=".7">起点 101.3 kPa → 目标 ≤ 5 Pa / 记录 180 s</text>
    <rect x="60" y="92" width="520" height="250" rx="8" fill="#ffffff" stroke="#99f6e4"/>
    <path d="${pts}" fill="none" stroke="${accent}" stroke-width="2.5"/>
    <path d="M60 150 H580" stroke="#f59e0b" stroke-dasharray="6 6"/>
    <text x="468" y="143" font-size="11" fill="#b45309">保压判定线</text>
    <path d="M60 330 H580" stroke="#99f6e4"/>
    <path d="M60 330 V92" stroke="#99f6e4"/>
    <text x="60" y="366" font-size="11" opacity=".7">0 s</text>
    <text x="550" y="366" font-size="11" opacity=".7">180 s</text>
    <text x="26" y="100" font-size="11" opacity=".7" transform="rotate(-90 26 100)">真空度</text>`);
}

function calibrationSvg(kind) {
  const r = rand(kind === 'scatter' ? 111 : kind === 'drift' ? 222 : 333);
  const bg = '#fffbeb', fg = '#78350f', accent = '#b45309';
  if (kind === 'scatter') {
    let dots = '';
    for (let i = 0; i < 480; i++) {
      const x = 70 + r() * 500, y = 320 - r() * 210;
      dots += `<circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="${(1.2 + r() * 1.8).toFixed(1)}" fill="${i % 7 === 0 ? '#dc2626' : accent}" opacity="${(0.35 + r() * 0.5).toFixed(2)}"/>`;
    }
    return svgWrap(600, 400, '参考漏孔响应曲线', bg, fg, `
      <text x="30" y="42" font-size="22" font-weight="700">参考漏孔响应曲线</text>
      <text x="30" y="66" font-size="12" opacity=".7">横轴 lg(参考值) / 纵轴 相对误差 % / 320 个读数</text>
      <rect x="60" y="92" width="520" height="250" rx="8" fill="#ffffff" stroke="#fde68a"/>
      <path d="M60 217 H580" stroke="#f59e0b" stroke-width="1"/>
      <path d="M60 190 H580" stroke="#fde68a" stroke-dasharray="4 4"/>
      <path d="M60 244 H580" stroke="#fde68a" stroke-dasharray="4 4"/>
      <text x="470" y="204" font-size="10" opacity=".7">+0.5%</text>
      <text x="470" y="258" font-size="10" opacity=".7">−0.5%</text>
      ${dots}
      <text x="60" y="366" font-size="11" opacity=".7">0.1</text>
      <text x="530" y="366" font-size="11" opacity=".7">5000 mL/min</text>`);
  }
  if (kind === 'drift') {
    let tiles = '';
    for (let i = 0; i < 90; i++) {
      const x = 70 + (i % 30) * 16, y = 100 + Math.floor(i / 30) * 55;
      const v = r();
      tiles += `<rect x="${x}" y="${y}" width="14" height="14" rx="2" fill="${v > .72 ? '#dc2626' : v > .5 ? '#f59e0b' : '#fcd34d'}" opacity="${(0.35 + v * 0.6).toFixed(2)}"/>`;
    }
    return svgWrap(600, 400, '零点与跨度漂移板', bg, fg, `
      <text x="30" y="42" font-size="22" font-weight="700">180 天零点与跨度漂移板</text>
      <text x="30" y="66" font-size="12" opacity=".7">每格一天，颜色越深偏差越大 / 红色为控制线</text>
      <rect x="60" y="88" width="510" height="220" rx="8" fill="#ffffff" stroke="#fde68a"/>
      ${tiles}
      <text x="60" y="340" font-size="12">零点漂移控制限 ±0.25 Pa，跨度漂移控制限 ±0.30%</text>
      <text x="60" y="364" font-size="12" opacity=".7">连续 3 天越过警戒线需第 4 天复校</text>`);
  }
  let bars = '';
  for (let i = 0; i < 7; i++) {
    const w = 40 + i * 38 + r() * 30;
    bars += `<rect x="240" y="${105 + i * 34}" width="${w}" height="18" rx="3" fill="${i === 0 || i === 1 ? '#f59e0b' : '#fcd34d'}"/>
      <text x="${234}" y="${118 + i * 34}" font-size="11" text-anchor="end">${['参考证书', '重复性', '温度', '气压', '分辨力', '吸附', '装夹'][i]}</text>`;
  }
  return svgWrap(600, 400, '不确定度分量', bg, fg, `
    <text x="30" y="42" font-size="22" font-weight="700">不确定度分量</text>
    <text x="30" y="66" font-size="12" opacity=".7">合成标准不确定度 0.27%，扩展 0.53%（k = 2）</text>
    <rect x="60" y="88" width="510" height="260" rx="8" fill="#ffffff" stroke="#fde68a"/>
    ${bars}
    <text x="60" y="372" font-size="12">参考漏孔证书与重复性占主导，优先改善标准件与装夹一致性</text>`);
}

function maintenanceSvg(kind) {
  const r = rand(kind === 'schedule' ? 444 : kind === 'filter' ? 555 : 666);
  const bg = '#eef2ff', fg = '#312e81', accent = '#4338ca';
  if (kind === 'schedule') {
    let cells = '';
    for (let week = 0; week < 52; week++) {
      const x = 40 + (week % 26) * 20, y = 110 + Math.floor(week / 26) * 110;
      const v = r();
      cells += `<rect x="${x}" y="${y}" width="16" height="84" rx="3" fill="${v > .7 ? '#4338ca' : v > .35 ? '#818cf8' : '#c7d2fe'}"/>`;
    }
    return svgWrap(600, 400, '保养周期板', bg, fg, `
      <text x="30" y="42" font-size="22" font-weight="700">52 周保养周期板</text>
      <text x="30" y="66" font-size="12" opacity=".7">每列一周，色块高度为该周保养工时</text>
      <rect x="30" y="88" width="540" height="240" rx="8" fill="#ffffff" stroke="#c7d2fe"/>
      ${cells}
      <text x="30" y="356" font-size="12">颜色：深 = 含季度耗材更换，中间 = 周检，浅 = 日常点检</text>
      <text x="30" y="380" font-size="12" opacity=".7">全年累计保养工时 86 h，其中季度项占 41%</text>`);
  }
  if (kind === 'filter') {
    const nodes = [
      [70, 150, '进气口'], [210, 150, '预滤网'], [350, 150, '主滤芯'], [490, 150, '真空腔'],
      [350, 275, '压差表'], [210, 275, '泄压阀'],
    ].map(([x, y, label]) => `<rect x="${x}" y="${y}" width="100" height="60" rx="12" fill="#ffffff" stroke="${accent}" stroke-width="2"/>
      <text x="${x + 50}" y="${y + 36}" font-size="13" text-anchor="middle">${label}</text>`).join('');
    return svgWrap(600, 400, '滤芯与气路走向', bg, fg, `
      <text x="30" y="42" font-size="22" font-weight="700">滤芯与气路走向</text>
      <text x="30" y="66" font-size="12" opacity=".7">箭头为正常进气方向，更换滤芯时先关阀泄压</text>
      <rect x="40" y="88" width="530" height="250" rx="8" fill="#ffffff" stroke="#c7d2fe"/>
      ${nodes}
      <path d="M170 180 H210" stroke="${accent}" stroke-width="3"/>
      <path d="M310 180 H350" stroke="${accent}" stroke-width="3"/>
      <path d="M450 180 H490" stroke="${accent}" stroke-width="3"/>
      <path d="M400 210 V275" stroke="${accent}" stroke-width="2" stroke-dasharray="4 4"/>
      <path d="M260 275 H350" stroke="${accent}" stroke-width="2" stroke-dasharray="4 4"/>
      <text x="30" y="356" font-size="12">压差 > 12 kPa：主滤芯堵塞；滤芯寿命到期也必须更换，不能只看压差</text>
      <text x="30" y="380" font-size="12" opacity=".7">更换后执行 3 次通气循环并记录新压差</text>`);
  }
  let route = '';
  const pts = [[100, 150], [230, 150], [230, 230], [360, 230], [360, 310], [500, 310]];
  for (let i = 0; i < pts.length - 1; i++) {
    route += `<path d="M${pts[i][0]} ${pts[i][1]} H${pts[i + 1][0]} V${pts[i + 1][1]}" stroke="${accent}" stroke-width="3" fill="none"/>`;
  }
  let check = '';
  for (let i = 0; i < 10; i++) {
    const x = 60 + (i % 5) * 105, y = 80 + Math.floor(i / 5) * 45;
    check += `<circle cx="${x}" cy="${y}" r="7" fill="${accent}"/><text x="${x + 14}" y="${y + 4}" font-size="11">${['进气', '真空泵', '软管', '屏幕', '急停', '接地', '排气', '压差', '漏孔', '台账'][i]}</text>`;
  }
  return svgWrap(600, 400, '点检路线', bg, fg, `
    <text x="30" y="42" font-size="22" font-weight="700">点检路线</text>
    <text x="30" y="66" font-size="12" opacity=".7">顺序：进气 → 真空 → 气路 → 电气 → 文件</text>
    <rect x="30" y="100" width="540" height="260" rx="8" fill="#ffffff" stroke="#c7d2fe"/>
    ${check}
    ${route}
    <circle cx="500" cy="310" r="11" fill="#4338ca"/><text x="516" y="315" font-size="12">终点</text>
    <text x="30" y="380" font-size="12" opacity=".7">单项平均 3 min，整条路线 26 min，减少往返走动</text>`);
}

const pages = {
  install: {
    data: installData,
    svgs: {
      'rig-layout.svg': () => installSvg('rig'),
      'torque.svg': () => installSvg('torque'),
      'vacuum-curve.svg': () => installSvg('curve'),
    },
    assets: ['page.css', 'page.js'],
  },
  calibration: {
    data: calibrationData,
    svgs: {
      'reference-curve.svg': () => calibrationSvg('scatter'),
      'drift-board.svg': () => calibrationSvg('drift'),
      'uncertainty.svg': () => calibrationSvg('bars'),
    },
    assets: ['page.css', 'page.js'],
  },
  maintenance: {
    data: maintenanceData,
    svgs: {
      'service-schedule.svg': () => maintenanceSvg('schedule'),
      'filter-path.svg': () => maintenanceSvg('filter'),
      'inspection.svg': () => maintenanceSvg('inspection'),
    },
    assets: ['page.css', 'page.js'],
  },
};

async function main() {
  // 内容字节数写进 manifest，供预热预算与面板展示；每次生成后必须与磁盘一致。
  const manifest = { generatedAt: 'deterministic', docs: {} };
  for (const [id, page] of Object.entries(pages)) {
    const dir = join(publicDir, 'docs', id);
    await mkdir(join(dir, 'assets'), { recursive: true });
    const data = page.data();
    const json = JSON.stringify(data, null, 2);
    await writeFile(join(dir, 'data.json'), json);
    const entries = [
      { url: `/docs/${id}/data.json`, type: 'data', bytes: Buffer.byteLength(json) },
    ];
    for (const [name, make] of Object.entries(page.svgs)) {
      const svg = make();
      await writeFile(join(dir, 'assets', name), svg);
      entries.push({ url: `/docs/${id}/assets/${name}`, type: 'image', bytes: Buffer.byteLength(svg) });
    }
    const html = await readFile(join(publicDir, 'docs', id, 'index.html'));
    entries.push({ url: `/docs/${id}/`, type: 'shell', bytes: html.byteLength });
    for (const name of page.assets) {
      const buf = await readFile(join(publicDir, 'docs', id, name));
      entries.push({ url: `/docs/${id}/${name}`, type: name.endsWith('.js') ? 'script' : 'style', bytes: buf.byteLength });
    }
    manifest.docs[id] = { entry: `/docs/${id}/`, assets: entries };
  }
  await mkdir(join(publicDir, 'docs'), { recursive: true });
  await writeFile(join(publicDir, 'docs', 'manifest.json'), JSON.stringify(manifest, null, 2));
  const total = Object.values(manifest.docs).reduce((n, d) => n + d.assets.reduce((m, a) => m + a.bytes, 0), 0);
  console.log('生成完成：');
  for (const [id, d] of Object.entries(manifest.docs)) {
    console.log(`  ${id}: ${d.assets.length} 个资产，${(d.assets.reduce((m, a) => m + a.bytes, 0) / 1024).toFixed(1)} KB`);
  }
  console.log(`  合计 ${(total / 1024).toFixed(1)} KB`);
}

main().catch((err) => { console.error(err); process.exit(1); });
