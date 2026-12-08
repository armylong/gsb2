/**
 * 本地模拟水质数据（确定性生成，无外部依赖）。
 * 延迟与故障由 server.mjs 按 delay-config 注入。
 */

export const SAMPLES = [
  {
    id: 'qinghe-01',
    name: '清河取水点',
    location: '清河上游断面 · 平水期',
    turbidityNtu: 0.62,
    ph: 7.24,
    residualChlorine: 0.45,
    temperature: 18.6,
    measuredAt: '2026-12-09 08:30',
    conclusion: '浊度 0.62 NTU，优于 GB 5749-2022 的 1 NTU 限值，悬浮颗粒控制良好，可正常进入常规处理工艺。'
  },
  {
    id: 'reservoir-02',
    name: '水库出口',
    location: '青岭水库输水出口 · 雨季',
    turbidityNtu: 1.35,
    ph: 7.08,
    residualChlorine: 0.32,
    temperature: 21.2,
    measuredAt: '2026-12-09 08:45',
    conclusion: '浊度 1.35 NTU，超过 1 NTU 常规限值但低于 3 NTU 放宽线；雨季径流携带颗粒，建议加强混凝与过滤巡检。'
  },
  {
    id: 'tap-03',
    name: '管网末梢',
    location: '城东片区管网末梢龙头',
    turbidityNtu: 0.48,
    ph: 7.31,
    residualChlorine: 0.28,
    temperature: 19.8,
    measuredAt: '2026-12-09 09:05',
    conclusion: '浊度 0.48 NTU，达标且感官良好；余氯 0.28 mg/L 仍在末梢有效区间，注意二次供水水箱清洗周期。'
  },
  {
    id: 'broken',
    name: '废弃排污口',
    location: '老排污渠入河口 · 数据源故障演练',
    turbidityNtu: null,
    ph: null,
    residualChlorine: null,
    temperature: null,
    measuredAt: null,
    conclusion: ''
  }
];

function seededSeries(sampleId, base) {
  // 由 sampleId 派生稳定的 12 点序列，避免每次刷新数据跳动
  let seed = 0;
  for (const ch of sampleId) seed = (seed * 31 + ch.charCodeAt(0)) >>> 0;
  const rand = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 4294967296;
  };
  const labels = ['D-11', 'D-10', 'D-09', 'D-08', 'D-07', 'D-06', 'D-05', 'D-04', 'D-03', 'D-02', 'D-01', '今日'];
  return labels.map((label, i) => {
    const wave = Math.sin(i / 1.7) * base * 0.12;
    const value = Math.max(0.05, +(base * (0.82 + rand() * 0.36) + wave).toFixed(2));
    return { label, value };
  });
}

export function getSample(id) {
  return SAMPLES.find((s) => s.id === id) || SAMPLES[0];
}

export function buildAnalysis(sampleId, indicator) {
  const s = getSample(sampleId);
  if (s.id === 'broken' || s.turbidityNtu == null) {
    const err = new Error('采样数据源 UPSTREAM_SAMPLE_SOURCE_OFFLINE：废弃排污口监测设备离线，最近 2 小时无有效报文');
    err.code = 'UPSTREAM_SAMPLE_SOURCE_OFFLINE';
    err.status = 500;
    err.body = {
      ok: false,
      error: {
        code: 'UPSTREAM_SAMPLE_SOURCE_OFFLINE',
        message: '采样数据服务暂时不可用（演练故障样本 broken）',
        sampleId: s.id,
        retriable: true
      }
    };
    throw err;
  }
  return {
    ok: true,
    schema: 'wq-analysis/1',
    indicator: indicator || 'turbidity',
    sampleId: s.id,
    sampleName: s.name,
    location: s.location,
    measuredAt: s.measuredAt,
    turbidityNtu: s.turbidityNtu,
    ph: s.ph,
    residualChlorine: s.residualChlorine,
    temperature: s.temperature,
    standard: 'GB 5749-2022 浊度限值 1 NTU（特殊情况放宽至 3 NTU）',
    series: seededSeries(s.id, s.turbidityNtu),
    conclusion: s.conclusion,
    serverTime: new Date().toISOString()
  };
}

export function buildCompare(aId, bId) {
  const a = getSample(aId);
  const b = getSample(bId);
  if (a.id === 'broken' || b.id === 'broken') {
    const err = new Error('比对包含故障样本');
    err.status = 500;
    err.body = { ok: false, error: { code: 'COMPARE_SOURCE_BROKEN', message: '比对中包含离线采样点' } };
    throw err;
  }
  const pairs = [
    {
      label: '浊度 NTU',
      a: { turbidityNtu: a.turbidityNtu },
      b: { turbidityNtu: b.turbidityNtu },
      delta: +(b.turbidityNtu - a.turbidityNtu).toFixed(2),
      verdict: b.turbidityNtu > 1 ? 'B 点偏高，关注径流影响' : '两点均在限值内'
    },
    {
      label: 'pH',
      a: { turbidityNtu: a.ph },
      b: { turbidityNtu: b.ph },
      delta: +(b.ph - a.ph).toFixed(2),
      verdict: 'pH 均在 6.5–8.5 区间'
    },
    {
      label: '余氯 mg/L',
      a: { turbidityNtu: a.residualChlorine },
      b: { turbidityNtu: b.residualChlorine },
      delta: +(b.residualChlorine - a.residualChlorine).toFixed(2),
      verdict: '余氯均有效'
    }
  ];
  return {
    ok: true,
    schema: 'wq-compare/1',
    aName: a.name,
    bName: b.name,
    pairs,
    note: '比对数据与单样本分析走同一慢服务；第二个入口引用的检视核心脚本本身命中缓存。',
    serverTime: new Date().toISOString()
  };
}
