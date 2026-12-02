/**
 * 临时提示（Toast）队列的纯状态模型。
 *
 * 关键保证：
 * - 两条剖面看到的消息文案、顺序、阅读时长完全一致（阅读时长在组件层取 TIMING.toastReadMs，与剖面无关）；
 * - 同一时间只展示一条，其余排队；每条都有足够的阅读时间；
 * - reset 会把「正在展示」和「还没显示的排队消息」一并清空（需求 5 最后一条）。
 */

export interface ToastMessage {
  id: number;
  title: string;
  body: string;
  /** 入队序号，用于记录与自测 */
  seq: number;
  tone: 'info' | 'success' | 'warning';
}

export interface ToastQueueState {
  /** 正在展示的消息（进入/退场动画由组件层按 profile 处理） */
  active: ToastMessage | null;
  /** 尚未显示的排队消息 */
  waiting: ToastMessage[];
  /** 已手动关闭 / 自然读完的消息 id（记录用） */
  dismissed: number[];
  nextId: number;
}

export const INITIAL_TOAST_QUEUE: ToastQueueState = {
  active: null,
  waiting: [],
  dismissed: [],
  nextId: 1,
};

export type ToastQueueAction =
  | { type: 'enqueue'; message: Omit<ToastMessage, 'id' | 'seq'> }
  | { type: 'advance' } // 当前条读完/关闭后，把队首升为 active
  | { type: 'dismiss'; id: number } // 关闭指定条（仅当它是 active 时生效）
  | { type: 'reset' };

export function toastQueueReducer(
  state: ToastQueueState,
  action: ToastQueueAction,
): ToastQueueState {
  switch (action.type) {
    case 'enqueue': {
      const id = state.nextId;
      const message: ToastMessage = { ...action.message, id, seq: id };
      if (state.active === null) {
        return { ...state, active: message, nextId: id + 1 };
      }
      return { ...state, waiting: [...state.waiting, message], nextId: id + 1 };
    }
    case 'advance': {
      if (state.active === null) return state;
      const [next, ...rest] = state.waiting;
      return {
        ...state,
        active: next ?? null,
        waiting: rest,
        dismissed: [...state.dismissed, state.active.id],
      };
    }
    case 'dismiss': {
      if (state.active?.id !== action.id) return state;
      const [next, ...rest] = state.waiting;
      return {
        ...state,
        active: next ?? null,
        waiting: rest,
        dismissed: [...state.dismissed, action.id],
      };
    }
    case 'reset':
      // 连排队中尚未显示的消息一起丢弃
      return { ...INITIAL_TOAST_QUEUE, nextId: state.nextId };
    default:
      return state;
  }
}

/** 演示用的提示文案：信息密度足以验证「减少动态并没有少给内容」 */
export const TOAST_PRESETS: Array<Omit<ToastMessage, 'id' | 'seq'>> = [
  {
    tone: 'success',
    title: '保存成功',
    body: '对照结果已记录：两栏到达同一状态，减少动态下内容完整无缺失。',
  },
  {
    tone: 'info',
    title: '已同步到两边',
    body: '本次操作同时发给「普通动效」与「减少动态」两栏，状态令牌各自校验。',
  },
  {
    tone: 'warning',
    title: '检测到快速连点',
    body: '已按最后一次操作落定；过时的动画完成通知被丢弃，不会改写当前内容。',
  },
  {
    tone: 'info',
    title: '阅读时间未缩短',
    body: '减少动态只移除位移与过渡，这条提示仍会停留 5.2 秒，足够读完。',
  },
];
