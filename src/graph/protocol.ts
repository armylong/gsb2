// 图形主线程 <-> 布局 Worker 的消息协议（graph chunk 与 worker chunk 共用）。

import type { RelationEdge, RelationTypeId } from '../core/types';
import type { CameraState } from '../core/state';

export interface InitWorkerMessage {
  kind: 'init';
  edges: RelationEdge[];
}

export interface ComputeWorkerMessage {
  kind: 'compute';
  reqId: number;
  focusId: string;
  depth: number;
  /** 用户手动展开分支的节点 id；焦点始终展开一层 */
  expanded: string[];
  hiddenTypes: RelationTypeId[];
  /** 上一次布局的节点坐标，用于折叠/切换时暖启动，减少跳动 */
  previous?: Record<string, { x: number; y: number }>;
}

export type WorkerRequest = InitWorkerMessage | ComputeWorkerMessage;

export interface LayoutNode {
  id: string;
  x: number;
  y: number;
  /** 全量索引中的度数（含未展开邻居） */
  degree: number;
  /** 当前视图中未包含的直接邻居数（折叠 + 深度/容量截断） */
  hiddenNeighbors: number;
  layer: number;
}

export interface LayoutEdge {
  id: string;
  source: string;
  target: string;
  type: RelationTypeId;
}

export interface GraphViewData {
  reqId: number;
  focusId: string;
  nodes: LayoutNode[];
  edges: LayoutEdge[];
  truncated: boolean;
  /** 焦点的全量直接邻居数 */
  focusDegree: number;
  computeMs: number;
  layoutMs: number;
}

export type WorkerReply =
  | { kind: 'ready'; edgeCount: number; nodeCount: number }
  | { kind: 'view'; view: GraphViewData }
  | { kind: 'error'; reqId?: number; message: string };

export type { CameraState };
