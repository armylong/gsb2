import type { ViewId } from '../content/content';
import type { MotionProfile } from './timing';

/** 三个例子的动作协议。同步工具条与分步脚本都通过同一套动作驱动两栏。 */

export type ViewsAction =
  | { type: 'select'; view: ViewId }
  | { type: 'replay' };

export type ExpandAction =
  | { type: 'toggle'; id: string }
  | { type: 'set'; id: string; open: boolean }
  | { type: 'setAll'; open: boolean }
  /** 同一拍对同一条目连切三次（开→关→开），验证最后操作落状态。 */
  | { type: 'race'; id: string };

export type ToastAction =
  | { type: 'send'; preset?: number }
  | { type: 'burst'; presets: number[] };

export type ProbeAction = { type: 'play' } | { type: 'reset' };

export type StageAction = ViewsAction | ExpandAction | ToastAction | ProbeAction;

/** 每个对照栏 / 探针向桥接注册表暴露的句柄。 */
export interface StageHandle {
  id: string;
  dispatch: (action: StageAction) => void;
  reset: () => void;
  setProfile?: (profile: MotionProfile) => void;
}
