import type { FormDefinition } from './types';

/**
 * 两份内置表单：一份差旅申请单的两个版本。
 * 字段 id 跨版本稳定；v2 相对 v1 的改动包括：
 *  - age 改名且区间收紧（18-65 -> 21-60）
 *  - amount 改名且上限收紧（5000 -> 3000，新增下限 100）
 *  - endDate 新增与 startDate 至少间隔 3 天
 *  - invoiceChannels 新增最多 2 项
 *  - companion 显隐条件变化（hotel -> flight）
 *  - budget 隐藏值策略由 keep 改为 clear
 * 同一个输入在 v1 可进下一页、在 v2 被拦的冲突点即来源于此。
 */

const sections = [
  { index: 1, title: '第一段 · 行程信息' },
  { index: 2, title: '第二段 · 费用与确认' },
];

export const formV1: FormDefinition = {
  versionId: 'v1',
  versionLabel: '旧版 v1（2025 规则）',
  sections,
  fields: [
    {
      id: 'age',
      label: '年龄',
      type: 'number',
      section: 1,
      defaultValue: null,
      rule: { kind: 'number', min: 18, max: 65, integer: true },
      helpText: '整数，18~65',
    },
    {
      id: 'travelType',
      label: '出差方式（复选）',
      type: 'checkboxGroup',
      section: 1,
      defaultValue: [],
      rule: {
        kind: 'checkboxGroup',
        minCount: 1,
        options: [
          { value: 'flight', label: '飞机' },
          { value: 'train', label: '火车' },
          { value: 'hotel', label: '住宿' },
          { value: 'none', label: '不出差' },
        ],
        exclusive: [
          ['none', 'flight'],
          ['none', 'train'],
          ['none', 'hotel'],
        ],
      },
    },
    {
      id: 'startDate',
      label: '出发日期',
      type: 'date',
      section: 1,
      defaultValue: '',
      rule: { kind: 'date', min: '2026-01-01', max: '2026-12-31' },
    },
    {
      id: 'endDate',
      label: '返程日期',
      type: 'date',
      section: 1,
      defaultValue: '',
      rule: {
        kind: 'date',
        min: '2026-01-01',
        max: '2026-12-31',
        compare: { fieldId: 'startDate', op: 'after' },
      },
    },
    {
      id: 'budget',
      label: '机票预算',
      type: 'number',
      section: 2,
      defaultValue: null,
      hiddenValuePolicy: 'keep',
      visibleWhen: { selected: { fieldId: 'travelType', values: ['flight'] } },
      rule: {
        kind: 'number',
        min: 0,
        max: 10000,
        compare: { fieldId: 'amount', op: 'gte' },
      },
      helpText: '选飞机时出现；隐藏后保留已填值',
    },
    {
      id: 'amount',
      label: '金额',
      type: 'number',
      section: 2,
      defaultValue: null,
      rule: { kind: 'number', min: 0, max: 5000 },
    },
    {
      id: 'companion',
      label: '含同住人（需勾选确认）',
      type: 'singleCheckbox',
      section: 2,
      defaultValue: false,
      visibleWhen: { selected: { fieldId: 'travelType', values: ['hotel'] } },
      rule: { kind: 'singleCheckbox', mustBeChecked: true },
    },
    {
      id: 'invoiceChannels',
      label: '发票推送方式（复选）',
      type: 'checkboxGroup',
      section: 2,
      defaultValue: [],
      rule: {
        kind: 'checkboxGroup',
        minCount: 1,
        options: [
          { value: 'email', label: '邮件' },
          { value: 'sms', label: '短信' },
          { value: 'paper', label: '纸质' },
          { value: 'none', label: '不要发票' },
        ],
        exclusive: [
          ['none', 'email'],
          ['none', 'sms'],
          ['none', 'paper'],
        ],
      },
    },
    {
      id: 'agreeTerms',
      label: '我已阅读并同意制度',
      type: 'singleCheckbox',
      section: 2,
      defaultValue: false,
      rule: { kind: 'singleCheckbox', mustBeChecked: true },
    },
  ],
};

export const formV2: FormDefinition = {
  versionId: 'v2',
  versionLabel: '新版 v2（2026 规则）',
  sections,
  fields: [
    {
      id: 'age',
      // 改名：id 不变，两侧仍对齐
      label: '申请人年龄',
      type: 'number',
      section: 1,
      defaultValue: null,
      rule: { kind: 'number', min: 21, max: 60, integer: true },
      helpText: '整数，21~60（v2 收紧）',
    },
    {
      id: 'travelType',
      label: '出差方式（复选）',
      type: 'checkboxGroup',
      section: 1,
      defaultValue: [],
      rule: {
        kind: 'checkboxGroup',
        minCount: 1,
        options: [
          { value: 'flight', label: '飞机' },
          { value: 'train', label: '火车' },
          { value: 'hotel', label: '住宿' },
          { value: 'none', label: '不出差' },
        ],
        exclusive: [
          ['none', 'flight'],
          ['none', 'train'],
          ['none', 'hotel'],
        ],
      },
    },
    {
      id: 'startDate',
      label: '出发日期',
      type: 'date',
      section: 1,
      defaultValue: '',
      rule: { kind: 'date', min: '2026-01-01', max: '2026-12-31' },
    },
    {
      id: 'endDate',
      label: '返程日期',
      type: 'date',
      section: 1,
      defaultValue: '',
      rule: {
        kind: 'date',
        min: '2026-01-01',
        max: '2026-12-31',
        compare: { fieldId: 'startDate', op: 'onOrAfter' },
        // v2 新增：返程至少在出发 3 天之后
        minDeltaDays: 3,
      },
      helpText: 'v2 新增：与出发日至少间隔 3 天',
    },
    {
      id: 'budget',
      label: '机票预算',
      type: 'number',
      section: 2,
      defaultValue: null,
      // v2 改为隐藏即清空
      hiddenValuePolicy: 'clear',
      visibleWhen: { selected: { fieldId: 'travelType', values: ['flight'] } },
      rule: {
        kind: 'number',
        min: 0,
        max: 10000,
        compare: { fieldId: 'amount', op: 'gte' },
      },
      helpText: '选飞机时出现；v2 隐藏后清空',
    },
    {
      id: 'amount',
      label: '申请金额(元)',
      type: 'number',
      section: 2,
      defaultValue: null,
      // v2 收紧：100~3000
      rule: { kind: 'number', min: 100, max: 3000 },
    },
    {
      id: 'companion',
      label: '含同住人（需勾选确认）',
      type: 'singleCheckbox',
      section: 2,
      defaultValue: false,
      // v2 显隐条件改为飞机
      visibleWhen: { selected: { fieldId: 'travelType', values: ['flight'] } },
      rule: { kind: 'singleCheckbox', mustBeChecked: true },
    },
    {
      id: 'invoiceChannels',
      label: '发票推送方式（复选）',
      type: 'checkboxGroup',
      section: 2,
      defaultValue: [],
      rule: {
        kind: 'checkboxGroup',
        minCount: 1,
        // v2 新增最多 2 项
        maxCount: 2,
        options: [
          { value: 'email', label: '邮件' },
          { value: 'sms', label: '短信' },
          { value: 'paper', label: '纸质' },
          { value: 'none', label: '不要发票' },
        ],
        exclusive: [
          ['none', 'email'],
          ['none', 'sms'],
          ['none', 'paper'],
        ],
      },
    },
    {
      id: 'agreeTerms',
      label: '我已阅读并同意差旅制度 v2',
      type: 'singleCheckbox',
      section: 2,
      defaultValue: false,
      rule: { kind: 'singleCheckbox', mustBeChecked: true },
    },
  ],
};

export const builtinForms: FormDefinition[] = [formV1, formV2];
