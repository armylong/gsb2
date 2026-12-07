import { bodyFor, DocVersion } from '../data/fixtures';

// 每台器材可选择的模拟行为：
// normal      正常回（200，带当前版本全文）
// slow        慢回（2.5s 后才回 200）
// fail        暂时失败（500）
// notModified 没改版（304）
// modified    改了版（服务器版本 +1，回 200 新稿）
export type Behavior = 'normal' | 'slow' | 'fail' | 'notModified' | 'modified';

export const BEHAVIOR_LABELS: Record<Behavior, string> = {
  normal: '正常回',
  slow: '慢回',
  fail: '暂时失败',
  notModified: '没改版 (304)',
  modified: '改了版 (200)',
};

export interface MockResponse {
  status: 200 | 304;
  version?: number;
  body?: DocVersion;
  newServerVersion: number;
}

const DELAYS: Record<Behavior, number> = {
  normal: 400,
  slow: 2500,
  fail: 700,
  notModified: 300,
  modified: 600,
};

// 模拟一次对"说明服务"的校验请求。knownVersion 是客户端持有的版本（条件请求）。
export function mockFetch(
  id: string,
  knownVersion: number | null,
  behavior: Behavior,
  serverVersion: number,
): Promise<MockResponse> {
  return new Promise((resolve, reject) => {
    setTimeout(() => {
      if (behavior === 'fail') {
        reject(new Error('500 服务暂时失败'));
        return;
      }
      if (behavior === 'notModified') {
        resolve({ status: 304, newServerVersion: serverVersion });
        return;
      }
      const sv = behavior === 'modified' ? serverVersion + 1 : serverVersion;
      if (behavior !== 'modified' && knownVersion === sv) {
        // 正常回且客户端已是最新：仍然 200 全量（用于和 304 对照）
        resolve({ status: 200, version: sv, body: bodyFor(id, sv), newServerVersion: sv });
        return;
      }
      resolve({ status: 200, version: sv, body: bodyFor(id, sv), newServerVersion: sv });
    }, DELAYS[behavior]);
  });
}

// 仅供"回执乱序"演示：手工指定版本与延迟的一次应答
export function mockFetchScripted(
  id: string,
  version: number,
  delayMs: number,
): Promise<MockResponse> {
  return new Promise((resolve) => {
    setTimeout(() => {
      resolve({ status: 200, version, body: bodyFor(id, version), newServerVersion: version });
    }, delayMs);
  });
}
