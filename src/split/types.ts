export type Dir = 'row' | 'column';

export interface PaneNode {
  kind: 'pane';
  id: string;
  paneId: string;
}

export interface SplitNode {
  kind: 'split';
  id: string;
  dir: Dir;
  children: Child[];
}

export type Node = PaneNode | SplitNode;

export interface Child {
  node: Node;
  /** 权重，未折叠时参与按比例分配 */
  size: number;
  /** 折叠前最后一次的权重，展开时找回 */
  savedSize: number;
  collapsed: boolean;
}

export interface Size {
  w: number;
  h: number;
}
