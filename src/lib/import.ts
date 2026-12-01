import type { PendingField, SampleField, SampleValues } from '../types';

export interface FieldCheck {
  field: SampleField;
  ok: boolean;
  value?: string | number;
  reason?: string;
  warning?: string;
}

export interface ImportResult {
  label: string;
  accepted: Partial<SampleValues>;
  checks: FieldCheck[];
  pending: PendingField[];
  ignoredKeys: string[];
  fatal: string | null;
}

const KNOWN_FIELDS: SampleField[] = ['name', 'count', 'address'];

export function validateField(field: SampleField, value: unknown): FieldCheck {
  if (field === 'name') return checkName(value);
  if (field === 'count') return checkCount(value);
  return checkAddress(value);
}

function checkName(value: unknown): FieldCheck {
  if (typeof value !== 'string' || value.trim().length === 0) {
    return { field: 'name', ok: false, reason: '姓名需要是非空字符串；当前预览先用缺省姓名「朋友 / friend / друг」。' };
  }
  const warning =
    value.length > 20
      ? '姓名超过 20 个字符：可以预览，但请确认长姓名在各语言里不被截断。'
      : undefined;
  return { field: 'name', ok: true, value, warning };
}

function checkCount(value: unknown): FieldCheck {
  if (typeof value !== 'number' || !Number.isFinite(value) || !Number.isInteger(value)) {
    return {
      field: 'count',
      ok: false,
      reason: '数量需要是整数（JSON 里不加引号）；字符串或小数会先留在待修正区。',
    };
  }
  if (value < 0) {
    return { field: 'count', ok: false, reason: '数量不能为负数；请改成 0 或更大的整数。' };
  }
  if (value > 999999) {
    return { field: 'count', ok: false, reason: '数量超出预览上限 999999，先留在待修正区。' };
  }
  const warning =
    value === 0 || value === 1 || value === 21
      ? `数量 ${value} 是复数边界值，核对清单会提示该语言命中的版本。`
      : undefined;
  return { field: 'count', ok: true, value, warning };
}

function checkAddress(value: unknown): FieldCheck {
  if (value === undefined || value === null) {
    return {
      field: 'address',
      ok: true,
      value: '',
      warning: '没有提供补充地址；预览会用缺省文本，并标注原因。',
    };
  }
  if (typeof value !== 'string') {
    return { field: 'address', ok: false, reason: '补充地址需要是字符串；留空请写 "" 或直接省略。' };
  }
  if (value.trim().length === 0) {
    return {
      field: 'address',
      ok: true,
      value: '',
      warning: '补充地址为空；预览会用缺省文本，并标注原因。',
    };
  }
  const warning =
    value.length > 30 ? '补充地址较长：可以预览，但请确认换行与括号位置。' : undefined;
  return { field: 'address', ok: true, value, warning };
}

export function parseAndValidate(payloadText: string): ImportResult {
  const empty = (fatal: string): ImportResult => ({
    label: '',
    accepted: {},
    checks: [],
    pending: [],
    ignoredKeys: [],
    fatal,
  });

  let parsed: unknown;
  try {
    parsed = JSON.parse(payloadText);
  } catch (error) {
    return empty(`JSON 解析失败：${(error as Error).message}`);
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    return empty('最外层需要是一个对象，例如 { "name": "...", "count": 2, "address": "..." }。');
  }

  const record = parsed as Record<string, unknown>;
  const source =
    typeof record.samples === 'object' && record.samples !== null && !Array.isArray(record.samples)
      ? (record.samples as Record<string, unknown>)
      : record;
  const ignoredKeys = Object.keys(source).filter((key) => !KNOWN_FIELDS.includes(key as SampleField));
  const label = typeof record.label === 'string' && record.label.trim() ? record.label.trim() : '未命名示例';

  const checks: FieldCheck[] = [checkName(source.name), checkCount(source.count), checkAddress(source.address)];
  const accepted: Partial<SampleValues> = {};
  const pending: PendingField[] = [];

  for (const check of checks) {
    if (check.ok) {
      if (check.field === 'name') accepted.name = String(check.value);
      if (check.field === 'count') accepted.count = Number(check.value);
      if (check.field === 'address') accepted.address = String(check.value ?? '');
    } else {
      pending.push({
        field: check.field,
        raw: source[check.field],
        message: check.reason ?? '字段未通过检查。',
      });
    }
  }

  return { label, accepted, checks, pending, ignoredKeys, fatal: null };
}

export interface ImportExample {
  id: string;
  label: string;
  blurb: string;
  payload: string;
}

export const IMPORT_EXAMPLES: ImportExample[] = [
  {
    id: 'long-name',
    label: '长姓名 + 长地址',
    blurb: '字段全部通过；核对长姓名是否完整、重复替换位是否一致。',
    payload: JSON.stringify(
      {
        label: '冬季场次 · 长姓名',
        samples: {
          name: '欧阳娜娜·阿卜杜拉赫曼·冯·霍亨索伦·施密特',
          count: 3,
          address: '西区三号门自助取票厅（二层扶梯右手边，靠近行李寄存处）',
        },
      },
      null,
      2,
    ),
  },
  {
    id: 'boundaries',
    label: '数量边界（含坏字段）',
    blurb: '数量写成字符串 "21"，会留在待修正区；姓名可用，预览照常运行。',
    payload: JSON.stringify(
      {
        label: '数量边界 · 待修正',
        samples: {
          name: '周洋',
          count: '21',
          address: '东门取票处',
          ticketType: 'student',
        },
      },
      null,
      2,
    ),
  },
  {
    id: 'missing-address',
    label: '漏了地址',
    blurb: '没有 address 字段；预览会显示缺省文本，并解释原因。',
    payload: JSON.stringify(
      {
        label: '漏地址 · 常规姓名',
        samples: { name: '陈晨', count: 4 },
      },
      null,
      2,
    ),
  },
];

export interface ChecklistStep {
  id: string;
  group: string;
  title: string;
  detail: string;
  messageId: string;
  language: 'zh-CN' | 'en-US' | 'ru-RU';
  values: SampleValues;
}

/** A fixed click-through script: each step carries the sample it needs, so it works after any import. */
export function buildChecklist(): ChecklistStep[] {
  return [
    {
      id: 'long-name-zh',
      group: '长姓名',
      title: '订票确认 · 简体中文：长姓名出现两次',
      detail: '观察两处 {name} 是否都完整、括号「（…）」是否仍是普通括号。',
      messageId: 'booking-confirmed',
      language: 'zh-CN',
      values: {
        name: '欧阳娜娜·阿卜杜拉赫曼·冯·霍亨索伦·施密特',
        count: 3,
        address: '西区三号门自助取票厅（二层扶梯右手边）',
      },
    },
    {
      id: 'long-name-ru',
      group: '长姓名',
      title: '订票确认 · Русский：长姓名与重复替换位',
      detail: '俄文同样重复 {name}；确认长姓名不会挤乱句末标点。',
      messageId: 'booking-confirmed',
      language: 'ru-RU',
      values: {
        name: '欧阳娜娜·阿卜杜拉赫曼·冯·霍亨索伦·施密特',
        count: 3,
        address: '西区三号门自助取票厅',
      },
    },
    {
      id: 'boundary-0',
      group: '数量边界',
      title: '退款进度 · Русский：数量 0 命中 many',
      detail: '0 在俄文属 many，英文属 other；检查回退说明和版本标签。',
      messageId: 'refund-progress',
      language: 'ru-RU',
      values: { name: '韩梅梅', count: 0, address: '北门团体窗口' },
    },
    {
      id: 'boundary-1',
      group: '数量边界',
      title: '退款进度 · English：数量 1 命中 one',
      detail: '{count} 在这一版出现两次，确认两处都变成 1。',
      messageId: 'refund-progress',
      language: 'en-US',
      values: { name: '李雷', count: 1, address: '南门服务台' },
    },
    {
      id: 'boundary-3',
      group: '数量边界',
      title: '退款进度 · Русский：数量 3 命中 few',
      detail: '3 在俄文属 few；同时检查 {count} 两次出现的位置。',
      messageId: 'refund-progress',
      language: 'ru-RU',
      values: { name: '周洋', count: 3, address: '东门取票处' },
    },
    {
      id: 'boundary-21',
      group: '数量边界',
      title: '退款进度 · Русский：数量 21 命中 one',
      detail: '21 末位是 1 且不是 11，俄文命中 one；英文命中 other。',
      messageId: 'refund-progress',
      language: 'ru-RU',
      values: { name: '王芳', count: 21, address: '北门团体窗口' },
    },
    {
      id: 'missing-address-zh',
      group: '漏了地址',
      title: '订票确认 · 简体中文：地址为空',
      detail: '地址栏留空；预览应显示缺省文本「票务窗口」，并在下方说明原因。',
      messageId: 'booking-confirmed',
      language: 'zh-CN',
      values: { name: '陈晨', count: 4, address: '' },
    },
    {
      id: 'missing-address-en',
      group: '漏了地址',
      title: '订票确认 · English：地址为空',
      detail: '英文缺省文本是「the ticket desk」，用脚注标出替换位置。',
      messageId: 'booking-confirmed',
      language: 'en-US',
      values: { name: 'Chen Chen', count: 4, address: '' },
    },
    {
      id: 'missing-slot-ru',
      group: '漏了地址',
      title: '活动提醒 · Русский：正文漏了 {address}',
      detail: '地址有值，但俄文 other 版本没写 {address}；全量检查应报出来。',
      messageId: 'event-reminder',
      language: 'ru-RU',
      values: { name: 'Иван', count: 5, address: '东门取票处' },
    },
    {
      id: 'rename-venue',
      group: '改名',
      title: '场地变更 · Русский：把误写的 {venue} 改成 {address}',
      detail: '打开编辑器里的 {venue} 芯片，输入 address；俄文可自动改名，英文因已含 {address} 需要确认。',
      messageId: 'venue-change',
      language: 'ru-RU',
      values: { name: '赵六', count: 1, address: '西门临时入口' },
    },
  ];
}
