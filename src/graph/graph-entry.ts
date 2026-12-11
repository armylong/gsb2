// graph 动态导入边界：main 入口只有在用户首次展开关系图时才会 import 本模块，
// 从而拉取 graph chunk、graph CSS 与 graph-worker chunk。

import { GraphController } from './graph-controller';
import type { GraphControllerDeps } from './graph-controller';
import './graph.css';

export function mountGraph(mount: HTMLElement, deps: GraphControllerDeps): GraphController {
  return new GraphController(mount, deps);
}

export type { GraphController, GraphControllerDeps, GraphReadyStats } from './graph-controller';
