/**
 * 运行时配置：所有值都来自 Vite 注入的 import.meta.env。
 * 关键对照点：
 *  - 只有场景 05 的 .env 定义了 VITE_MED_API_KEY 等变量，
 *    Vite 会在构建期把 import.meta.env.VITE_* 静态替换为字符串字面量，
 *    于是伪造密钥被完整打进 JS 产物（审计器据此检出 SECRET_BUNDLED）。
 *  - 合规版 06 的环境文件不含任何密钥，运行时读到空串。
 */
export interface RuntimeConfig {
  apiBase: string;
  apiKey: string;
  signingSecret: string;
  internalToken: string;
  cloudAccessKeyId: string;
  scenarioNote: string;
}

export const runtimeConfig: RuntimeConfig = {
  apiBase: import.meta.env.VITE_MED_API_BASE ?? '/api',
  apiKey: import.meta.env.VITE_MED_API_KEY ?? '',
  signingSecret: import.meta.env.VITE_MED_SIGNING_SECRET ?? '',
  internalToken: import.meta.env.VITE_LEGACY_INTERNAL_TOKEN ?? '',
  cloudAccessKeyId: import.meta.env.VITE_CLOUD_ACCESS_KEY_ID ?? '',
  scenarioNote: import.meta.env.VITE_SCENARIO_NOTE ?? '',
};

/** 仅用于界面展示：把密钥脱敏为 sk-•••••••• 形式，绝不回显明文 */
export function maskSecret(value: string): string {
  if (!value) return '未注入';
  if (value.length <= 8) return '••••••••';
  return `${value.slice(0, 4)}${'•'.repeat(8)}${value.slice(-4)}`;
}

export function hasSensitiveConfig(): boolean {
  return Boolean(
    runtimeConfig.apiKey ||
      runtimeConfig.signingSecret ||
      runtimeConfig.internalToken ||
      runtimeConfig.cloudAccessKeyId,
  );
}
