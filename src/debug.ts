import { DEBUG_API_VERSION } from './config';
import { activity } from './net/activity';
import { viewStateRegistry } from './state/ViewStateRegistry';
import type { PaneView } from './ui/PaneView';
import type { TablePhase } from './types';

/** 暴露给真实浏览器基准/验证脚本的只读 + 少量操作钩子。
 *  自动化脚本通过 window.__archivePreview 读取各窗格独立状态与下载台账。 */

export interface PaneDebugInfo {
  slot: string;
  accent: string;
  archiveId: string;
  archiveTitle: string | null;
  pageIndex: number;
  pageCount: number;
  pageKind: string;
  zoomMode: 'fit' | 'fixed';
  scale: number;
  ratios: Record<string, { x: number; y: number }>;
  tablePages: number[];
  currentTable: {
    tableId: string;
    code: string;
    url: string;
    phase: TablePhase | null;
  } | null;
}

export interface ArchivePreviewDebugApi {
  version: string;
  panes: () => PaneDebugInfo[];
  activity: () => ReturnType<typeof activity.snapshot>;
  viewStates: () => Record<string, unknown>;
  gotoPage: (slot: string, index: number) => void;
  zoomBy: (slot: string, factor: number) => void;
  focusViewport: (slot: string) => void;
}

declare global {
  interface Window {
    __archivePreview?: ArchivePreviewDebugApi;
  }
}

export function installDebugApi(getPanes: () => PaneView[]): void {
  const api: ArchivePreviewDebugApi = {
    version: DEBUG_API_VERSION,
    panes: () => getPanes().map((p) => p.debugSnapshot()),
    activity: () => activity.snapshot(),
    viewStates: () => viewStateRegistry.snapshot(),
    gotoPage: (slot, index) => {
      const pane = getPanes().find((p) => p.debugSnapshot().slot === slot);
      pane?.gotoPage(index);
    },
    zoomBy: (slot, factor) => {
      const pane = getPanes().find((p) => p.debugSnapshot().slot === slot);
      // 复用公开的缩放行为：通过合成键盘之外的直接入口
      pane?.debugZoomBy(factor);
    },
    focusViewport: (slot) => {
      const pane = getPanes().find((p) => p.debugSnapshot().slot === slot);
      pane?.debugFocusViewport();
    },
  };
  window.__archivePreview = api;
}
