import type { LanguageCode, SampleField } from '../types';

export const LANGUAGE_LABELS: Record<LanguageCode, string> = {
  'zh-CN': '简体中文',
  'en-US': 'English',
  'ru-RU': 'Русский',
};

export const LANGUAGE_SHORT: Record<LanguageCode, string> = {
  'zh-CN': '中',
  'en-US': 'EN',
  'ru-RU': 'RU',
};

export const FIELD_LABELS: Record<SampleField, string> = {
  name: '姓名',
  count: '数量',
  address: '补充地址',
};

export const FIELD_HINTS: Record<SampleField, string> = {
  name: '姓名会填进 {name}；留空时用缺省称呼',
  count: '整数；按各语言规则决定命中哪个正文版本',
  address: '可以为空；为空时预览用缺省文本并说明原因',
};
