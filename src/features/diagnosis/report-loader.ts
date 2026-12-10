import type { DiagnosisResult } from '../../types';
import { runtimeConfig } from '../../config/runtime';

/**
 * 异步诊断报告加载器：先请求本地 mock API（由审计用静态服务器提供 /api/*），
 * 再对返回载荷做归一化。代码 E-ASYNC-002 在 await 之后触发可控异常，
 * 用于验证压缩异步堆栈（含 await 帧）的离线还原。
 */

export class ReportParseError extends Error {
  readonly code = 'MED-ASYNC-002';
  constructor(message: string) {
    super(message);
    this.name = 'ReportParseError';
  }
}

async function fetchReportPayload(code: string): Promise<unknown> {
  // runtimeConfig.apiBase 已包含 API 前缀（本地场景为 '/api'，场景 05 为外部地址）
  const apiRoot = runtimeConfig.apiBase.replace(/\/$/, '');
  const url = `${apiRoot}/diagnosis/report?code=${encodeURIComponent(code)}`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 4000);
  try {
    const response = await fetch(url, {
      headers: { Accept: 'application/json' },
      signal: controller.signal,
    });
    if (!response.ok) {
      throw new Error(`诊断报告接口返回 HTTP ${response.status}`);
    }
    return await response.json();
  } finally {
    clearTimeout(timer);
  }
}

export async function loadDiagnosisReport(code: string): Promise<DiagnosisResult> {
  const payload = await fetchReportPayload(code);
  const data = (payload ?? {}) as Partial<DiagnosisResult> & { kernelOk?: boolean };

  if (code === 'E-ASYNC-002') {
    // @audit-expect: async-report-throw
    throw new ReportParseError(
      'MED-ASYNC-002: 异步诊断报告载荷缺少 kernelOk 字段，解析中断（可控故障演练）',
    );
  }

  return {
    code,
    matched: Boolean(data.matched),
    severity: data.severity ?? '提示',
    title: data.title ?? '异步报告',
    conclusion: data.conclusion ?? '报告已加载。',
    steps: Array.isArray(data.steps) ? data.steps : [],
    requireEngineer: Boolean(data.requireEngineer),
  };
}
