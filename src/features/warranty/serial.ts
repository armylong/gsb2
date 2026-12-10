import type { WarrantyResult } from '../../types';
import { parseLegacySerial, LEGACY_WIDGET_VERSION } from '../../../packages/legacy-med-widget/dist/legacy-widget.js';

/**
 * 保修查询：业务功能在六个场景中完全一致，
 * 内部通过遗留第三方组件 @med/legacy-widget 归一化序列号
 * （该依赖的残留 source map 是场景 04 的泄漏主角）。
 */

const WARRANTY_TABLE: Array<{ model: string; expiresAt: string; plan: string }> = [
  { model: 'PM9000', expiresAt: '2028-03-31', plan: '金牌保修（含上门）' },
  { model: 'DV300', expiresAt: '2027-12-15', plan: '标准保修' },
  { model: 'IP7', expiresAt: '2026-12-31', plan: '标准保修' },
  { model: 'EC120', expiresAt: '2029-06-30', plan: '延保服务' },
];

export function queryWarranty(rawSerial: string): WarrantyResult {
  const parts = parseLegacySerial(rawSerial);
  const match = WARRANTY_TABLE.find((item) => parts.model.startsWith(item.model));
  const now = new Date('2026-12-10T00:00:00Z');
  const expiresAt = match?.expiresAt ?? '2027-01-01';
  const covered = new Date(`${expiresAt}T00:00:00Z`).getTime() > now.getTime();

  return {
    serial: rawSerial,
    normalizedSerial: parts.normalized,
    deviceModel: parts.model,
    covered,
    expiresAt,
    plan: match?.plan ?? '未登记（请联系售后建档）',
  };
}

export function legacyWidgetVersion(): string {
  return LEGACY_WIDGET_VERSION;
}
