import type { ProfileId } from '../types';

/** 顺序差异条目: 某组在某版面顺序中相对共同布局的位置变化 */
export interface OrderDiffEntry {
  groupId: string;
  title: string;
  /** 在共同布局中的下标; 找不到为 -1 */
  from: number;
  /** 在该版面中的下标 */
  to: number;
  /** to - from; null 表示共同布局里没有该组 */
  delta: number | null;
  moved: boolean;
}

export type AuditStatus = 'inherit' | 'review';

export interface AuditItem {
  key: string;
  profileId: ProfileId;
  groupId: string;
  status: AuditStatus;
  /** cover-missing = 引用的封面照片失效; layout = 角色化排版可继承 */
  kind: 'cover-missing' | 'layout';
  title: string;
  detail: string;
}

/** 最近一次公共内容变更(用于审计面板顶部的影响提示) */
export interface LastContentChange {
  kind: 'add' | 'remove';
  groupId: string;
  groupTitle: string;
  photoNo?: number;
  at: number;
}

/** 跨面板定位请求(审计条目 / 选择同步) */
export interface LocateRequest {
  profileId: ProfileId;
  groupId: string;
  nonce: number;
  /** soft = 选择同步的轻微定位; strong = 审计核对, 带闪烁 */
  tone: 'soft' | 'strong';
}

export interface Toast {
  id: number;
  kind: 'info' | 'success' | 'warn' | 'error';
  text: string;
}
