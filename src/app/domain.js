// 浮标观测数据录入 —— 领域规则。一级页（即时校验/改值）与二级页（导入/批量复核）共用。
// 样例数据不写死在这里，而是放在 samples/ 目录，页面与覆盖率脚本都读同一份文件。

// BUOY: domain-constants
export const STATIONS = [
  { code: 'B-017', name: '青岛外海 17 号' },
  { code: 'B-042', name: '东海 42 号' },
  { code: 'B-088', name: '南海 88 号' },
];

export const VARIABLES = ['气温', '气压', '风速', '浪高'];

export const UNITS = {
  气温: '°C',
  气压: 'hPa',
  风速: 'm/s',
  浪高: 'm',
};

// 各变量的物理量程，用于即时校验与导入检测。
export const RANGES = {
  气温: [-40, 55],
  气压: [850, 1080],
  风速: [0, 60],
  浪高: [0, 20],
};

export const REQUIRED_FIELDS = ['station', 'observedAt', 'variable', 'value'];

// BUOY: validate-record
// 单条记录的即时校验：返回问题码与可读说明。
export function validateRecord(record) {
  const problems = [];
  for (const field of REQUIRED_FIELDS) {
    if (record[field] === '' || record[field] == null) problems.push({ field, code: 'required' });
  }
  if (record.variable && record.value !== '' && record.value != null) {
    const num = Number(record.value);
    if (!Number.isFinite(num)) {
      problems.push({ field: 'value', code: 'not-number' });
    } else {
      const range = RANGES[record.variable];
      if (range && (num < range[0] || num > range[1])) {
        problems.push({ field: 'value', code: 'out-of-range', range });
      }
    }
  }
  if (record.observedAt) {
    const t = new Date(record.observedAt);
    if (Number.isNaN(t.getTime())) problems.push({ field: 'observedAt', code: 'bad-time' });
  }
  return problems;
}

// BUOY: coerce-value
// 改值：按变量规则把输入归一化（取两位小数并截到量程内）。
export function coerceValue(variable, raw) {
  const num = Number(raw);
  if (!Number.isFinite(num)) return raw;
  const range = RANGES[variable];
  let v = Math.round(num * 100) / 100;
  if (range) {
    if (v < range[0]) v = range[0];
    if (v > range[1]) v = range[1];
  }
  return v;
}

// BUOY: describe-problems
// 把问题码翻译成表单提示。一级页即时展示，二级页导入检测结果也复用。
export function describeProblem(problem) {
  switch (problem.code) {
    case 'required':
      return `「${FIELD_LABELS[problem.field] ?? problem.field}」不能为空`;
    case 'not-number':
      return '数值需要是数字';
    case 'out-of-range':
      return `数值需在 ${problem.range[0]} ~ ${problem.range[1]} 之间`;
    case 'bad-time':
      return '观测时间格式不正确';
    default:
      return `未知问题：${problem.code}`;
  }
}

// BUOY: field-labels
export const FIELD_LABELS = {
  station: '站号',
  observedAt: '观测时间',
  variable: '要素',
  value: '数值',
};

// 这些字段在已保存记录中被改动时需要「改值留痕」，二级页批量复核逐条确认。
// BUOY: audited-fields
export const AUDITED_FIELDS = ['value', 'observedAt', 'variable'];

// BUOY: is-known-station
export function isKnownStation(code) {
  return STATIONS.some((s) => s.code === code);
}

// BUOY: format-record
export function formatRecord(record) {
  return `${record.station} ${record.observedAt} ${record.variable} ${record.value}${UNITS[record.variable] ?? ''}`;
}
