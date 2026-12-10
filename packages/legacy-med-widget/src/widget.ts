/**
 * @med/legacy-widget —— 遗留设备序列号格式化组件（教学模拟的第三方旧依赖）
 *
 * 事故背景：该包在构建时开启了 sourcemap，且 map 的 sources 保留了
 * 构建机上的绝对路径（/Users/<engineer>/.../packages/legacy-med-widget/src/widget.ts）。
 * 发版时其 dist 目录连同 .map 被一并拷入前端静态目录，形成
 * 「第三方依赖残留源码映射 + 本机绝对路径泄漏」。
 */

export interface LegacySerialParts {
  vendor: string;
  model: string;
  batch: string;
  sequence: string;
  normalized: string;
}

const SERIAL_RE = /^([A-Z]{2,4})-([A-Z0-9]{2,5})-(\d{2}Q\d)-(\d{3,5})$/i;

/**
 * 将机身序列号归一化为售后系统格式：PM9000/25Q3/0001。
 * 旧版实现保留了对小写与连字符的兼容。
 */
export function formatLegacySerial(raw: string): string {
  if (typeof raw !== 'string') {
    throw new TypeError('legacy-widget: serial must be a string');
  }
  const compact = raw.trim().toUpperCase().replace(/\s+/g, '');
  const match = SERIAL_RE.exec(compact);
  if (!match) {
    // 兼容不带批次的老序列号：PM9000-0001
    const legacy = /^([A-Z]{2,4})([A-Z0-9]{2,5})-(\d{3,5})$/.exec(compact);
    if (legacy) {
      return `${legacy[1]}${legacy[2]}/LEGACY/${legacy[3]}`;
    }
    throw new Error(`legacy-widget: 无法识别的序列号格式: ${raw}`);
  }
  const [, vendor, model, batch, sequence] = match;
  return `${vendor}${model}/${batch}/${sequence.padStart(4, '0')}`;
}

/** 解析序列号各组成部分，供保修查询使用 */
export function parseLegacySerial(raw: string): LegacySerialParts {
  const normalized = formatLegacySerial(raw);
  const [head, batch, sequence] = normalized.split('/');
  const vendorMatch = /^([A-Z]{2,4})([A-Z0-9]+)$/.exec(head);
  return {
    vendor: vendorMatch?.[1] ?? 'UNKNOWN',
    model: vendorMatch?.[2] ?? head,
    batch,
    sequence,
    normalized,
  };
}

/** 遗留包版本号（会出现在页面「组件版本」信息中，保证各场景功能一致） */
export const LEGACY_WIDGET_VERSION = '1.4.2-legacy';
