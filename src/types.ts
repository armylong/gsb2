/** 医疗器械售后文档中心 —— 共享业务类型定义（六个构建场景完全一致） */

export type DocCategory = '用户手册' | '维修手册' | '快速指南' | '服务公告' | '召回通知';

export interface DocSection {
  heading: string;
  paragraphs?: string[];
  steps?: string[];
  warning?: string;
}

export interface ServiceDocument {
  id: string;
  title: string;
  category: DocCategory;
  deviceModel: string;
  deviceName: string;
  version: string;
  updatedAt: string;
  summary: string;
  pages: number;
  sections: DocSection[];
}

export interface ServiceNotice {
  id: string;
  level: '紧急' | '重要' | '常规';
  title: string;
  deviceModel: string;
  publishedAt: string;
  body: string;
}

export type FaultSeverity = '提示' | '一般' | '严重' | '致命';

export interface FaultRule {
  code: string;
  deviceModel: string;
  symptom: string;
  severity: FaultSeverity;
  likelyCause: string;
  action: string;
  estimatedMinutes: number;
}

export interface DiagnosisResult {
  code: string;
  matched: boolean;
  severity: FaultSeverity;
  title: string;
  conclusion: string;
  steps: string[];
  requireEngineer: boolean;
}

export interface WarrantyResult {
  serial: string;
  normalizedSerial: string;
  deviceModel: string;
  covered: boolean;
  expiresAt: string;
  plan: string;
}

/** 浏览器错误捕获中心保存的一条压缩报错记录 */
export interface MedCapturedError {
  id: string;
  at: string;
  kind: 'sync' | 'promise' | 'resource';
  message: string;
  stack: string;
  href: string;
  scenarioId: string;
}
