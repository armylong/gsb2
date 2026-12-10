import type { DiagnosisResult } from '../../types';
import { FAULT_RULES } from '../../data/documents';

/**
 * 故障诊断引擎（纯本地规则）。
 * 特殊代码 E-DIAG-001 用于「可控报错触发」：
 * 抛出位置带有唯一标记注释 @audit-expect: diagnose-throw，
 * 离线堆栈还原校验器据此在原始 TS 源码中定位期望行列。
 */

export class DiagnosisEngineError extends Error {
  readonly code = 'MED-DIAG-001';
  constructor(message: string) {
    super(message);
    this.name = 'DiagnosisEngineError';
  }
}

function runDiagnosisEngine(code: string): DiagnosisResult {
  const rule = FAULT_RULES.find((item) => item.code === code);

  if (code === 'E-DIAG-001') {
    // @audit-expect: diagnose-throw
    throw new DiagnosisEngineError(
      'MED-DIAG-001: 诊断内核句柄未初始化，空指针中断（可控故障演练）',
    );
  }

  if (!rule) {
    return {
      code,
      matched: false,
      severity: '提示',
      title: '未收录的故障代码',
      conclusion: `诊断库中没有代码 ${code}，请核对设备标签或联系售后。`,
      steps: ['核对故障代码拼写', '确认设备型号', '拨打 400 售后热线'],
      requireEngineer: false,
    };
  }

  return {
    code: rule.code,
    matched: true,
    severity: rule.severity,
    title: rule.symptom,
    conclusion: `可能原因：${rule.likelyCause}。`,
    steps: [rule.action, `预计处理时长约 ${rule.estimatedMinutes} 分钟`, '处理完成后在诊断页执行复测'],
    requireEngineer: rule.severity === '严重' || rule.severity === '致命',
  };
}

export function diagnoseFault(code: string): DiagnosisResult {
  const normalized = code.trim().toUpperCase();
  if (!normalized) {
    return {
      code: '',
      matched: false,
      severity: '提示',
      title: '请输入故障代码',
      conclusion: '例如 E-PWR-01、E-SPO2-07，或演练代码 E-DIAG-001。',
      steps: [],
      requireEngineer: false,
    };
  }
  return runDiagnosisEngine(normalized);
}
