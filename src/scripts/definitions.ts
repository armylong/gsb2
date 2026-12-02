/**
 * 可逐步走的演示脚本。
 * 每一步都是对真实舞台注册表 / 设置上下文的操作，与用户手动点击走同一套代码路径；
 * 脚本不直接改 React state，因此脚本演练与手工操作的竞态保证完全一致。
 */

import type { ExampleId } from '../engine/timing';
import type { ExampleAction } from '../examples/actions';
import type { OverrideChoice } from '../motion/MotionSettings';

export interface ScriptContext {
  wait: (ms: number) => Promise<void>;
  /** 向某例子两栏同步派发动作，但不等待结算（用于需要在动画中途插入反向的步骤） */
  firePair: (example: ExampleId, action: ExampleAction) => void;
  /** 派发并等待两栏过渡落定 */
  runPair: (example: ExampleId, action: ExampleAction) => Promise<void>;
  /** 等待某例子两栏空闲 */
  settlePair: (example: ExampleId) => Promise<void>;
  fireStage: (id: string, action: { type: string } & Record<string, unknown>) => void;
  runStage: (id: string, action: { type: string } & Record<string, unknown>) => Promise<void>;
  setOverride: (choice: OverrideChoice) => void;
  resetAll: () => void;
  scrollTo: (anchor: string) => void;
  log: (text: string) => void;
}

export type Motif = 'sync' | 'replay' | 'race' | 'switch' | 'reset' | 'toast';

export interface ScriptStep {
  id: string;
  title: string;
  detail: string;
  motifs?: Motif[];
  /** 自动连播时本步完成后的观察停留 ms */
  holdMs?: number;
  run?: (ctx: ScriptContext) => void | Promise<void>;
}

export interface DemoScript {
  id: string;
  name: string;
  tagline: string;
  description: string;
  steps: ScriptStep[];
}

const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export const DEMO_SCRIPTS: DemoScript[] = [
  {
    id: 'views-replay',
    name: '视图切换 · 同拍与重播',
    tagline: '同步切换三个标签 + 重播进场',
    description:
      '用同步工具条等价的动作协议同时驱动左右两栏，依次切换视图并重播过渡，核对两栏最终停在同一视图、信息完整。',
    steps: [
      {
        id: 'v-reset',
        title: '恢复初始状态',
        detail: '两栏视图回到「概览」，所有旧过渡令牌作废。',
        motifs: ['reset'],
        holdMs: 700,
        run: (ctx) => ctx.resetAll(),
      },
      {
        id: 'v-data',
        title: '两栏同步切到「数据」',
        detail: '左栏播放 280ms 位移淡入，右栏即时呈现；两者最终都是数据视图，表格与统计卡一致。',
        motifs: ['sync'],
        holdMs: 1500,
        run: (ctx) => ctx.runPair('views', { type: 'select', index: 1, source: '脚本·同步切换' }),
      },
      {
        id: 'v-settings',
        title: '两栏同步切到「设置」',
        detail: '再次同拍切换，观察每次切换都开启新令牌，旧完成通知不会影响新视图。',
        motifs: ['sync'],
        holdMs: 1500,
        run: (ctx) => ctx.runPair('views', { type: 'select', index: 2, source: '脚本·同步切换' }),
      },
      {
        id: 'v-replay',
        title: '同步重播「设置」的进场过渡',
        detail: '内容不变、动画再播一次：左栏重新位移淡入，右栏仍为即时落点，结果完全相同。',
        motifs: ['replay'],
        holdMs: 1300,
        run: (ctx) => ctx.runPair('views', { type: 'replay', source: '脚本·重播' }),
      },
      {
        id: 'v-next',
        title: '同步执行「下一个视图」（等价键盘 →）',
        detail: '设置 → 概览循环回到第一项。也可以手动 Tab 到标签页，用 ←/→/Home/End 验证键盘路径。',
        motifs: ['sync'],
        holdMs: 1300,
        run: (ctx) => ctx.runPair('views', { type: 'next', source: '脚本·下一视图' }),
      },
      {
        id: 'v-ledger',
        title: '到状态记录核对落点',
        detail: '筛选「视图」，两栏各有一条 ready 的 settle：落点相同、耗时分别对应各自剖面。',
        motifs: ['sync'],
        holdMs: 1600,
        run: (ctx) => ctx.scrollTo('status-ledger'),
      },
    ],
  },
  {
    id: 'expand-race',
    name: '展开竞速 · 连点与反向',
    tagline: '中途反向、关闭即开、三连点',
    description:
      '在展开例子上制造最快的操作序列：动画途中反向、关闭后背靠背立刻再打开、快速连点三次。验证一切按最后操作落状态，过时完成通知被丢弃且不会收回新内容。',
    steps: [
      {
        id: 'e-reset',
        title: '恢复初始并定位到展开例子',
        detail: '四个条目全部收起，所有未触发的高度过渡通知取消。',
        motifs: ['reset'],
        holdMs: 700,
        run: (ctx) => {
          ctx.resetAll();
          ctx.scrollTo('example-expand');
        },
      },
      {
        id: 'e-open-first',
        title: '同步展开第一条「核心问题」',
        detail: '左栏 340ms 高度过渡 + 箭头旋转，右栏 0ms 即时展开；两栏段落、列表完全一致。',
        motifs: ['sync'],
        holdMs: 1000,
        run: (ctx) => ctx.runPair('expand', { id: 'faq-motion', open: true, type: 'set', source: '脚本·展开第一条' }),
      },
      {
        id: 'e-reverse-mid',
        title: '展开第二条，120ms 后中途反向收起',
        detail: '第二条的展开过渡进行到约三分之一时收到反向操作：新令牌接管，旧完成通知稍后到达只会被记为 stale。',
        motifs: ['race'],
        holdMs: 1000,
        run: async (ctx) => {
          ctx.firePair('expand', { id: 'faq-race', open: true, type: 'set', source: '脚本·展开第二条' });
          await wait(120);
          ctx.firePair('expand', { id: 'faq-race', type: 'toggle', source: '脚本·中途反向' });
          await ctx.settlePair('expand');
        },
      },
      {
        id: 'e-close-reopen',
        title: '第一条：关闭后马上再打开',
        detail: '两次派发在同一拍内背靠背发出（收起 → 展开）。最终第一条保持展开；记录里能看到过期通知与最后 settle 的配对。',
        motifs: ['race', 'replay'],
        holdMs: 1300,
        run: async (ctx) => {
          ctx.firePair('expand', { id: 'faq-motion', type: 'toggle', source: '脚本·关闭' });
          ctx.firePair('expand', { id: 'faq-motion', type: 'toggle', source: '脚本·立即再打开' });
          await ctx.settlePair('expand');
        },
      },
      {
        id: 'e-triple',
        title: '第四条快速连点 3 次（开→关→开）',
        detail: '三连点不排队、不锁死，按最后一次操作落为「展开」；过时的完成通知不能收掉它。',
        motifs: ['race'],
        holdMs: 1300,
        run: async (ctx) => {
          for (let i = 0; i < 3; i += 1) {
            ctx.firePair('expand', { id: 'faq-keyboard', type: 'toggle', source: `脚本·连点第 ${i + 1} 次` });
          }
          await ctx.settlePair('expand');
        },
      },
      {
        id: 'e-collapse-all',
        title: '同步全部收起',
        detail: '所有条目按各自通道播放/即时收起，两栏落点都是 0/4。',
        motifs: ['sync'],
        holdMs: 1100,
        run: (ctx) => ctx.runPair('expand', { type: 'collapseAll', source: '脚本·全部收起' }),
      },
      {
        id: 'e-ledger',
        title: '重置并查看 stale 记录',
        detail: '重置后到状态记录筛选「展开」：红色 stale 行证明过时通知被拦截，绿色 settle 行是最后落点。',
        motifs: ['reset'],
        holdMs: 1600,
        run: (ctx) => {
          ctx.resetAll();
          ctx.scrollTo('status-ledger');
        },
      },
    ],
  },
  {
    id: 'motion-switch',
    name: '设置中途切换 · 明确落点',
    tagline: '探针动画中途切换覆盖开关',
    description:
      '先把覆盖固定为完整动效，播放 1.4 秒位移探针，在动画中途切到减少动态，验证进行中的操作立即落到终点并产生 mode-switch 结算；随后在减少剖面下重播，并回到系统跟随、继续操作业务例子。',
    steps: [
      {
        id: 'm-prepare',
        title: '覆盖先设为「完整动效」并重置',
        detail: '保证下一步探针一定以 1400ms 完整动画运行，不受当前系统偏好影响。',
        motifs: ['switch', 'reset'],
        holdMs: 800,
        run: (ctx) => {
          ctx.setOverride('full');
          ctx.resetAll();
          ctx.scrollTo('settings');
        },
      },
      {
        id: 'm-play',
        title: '播放探针位移（不等待播完）',
        detail: '标记从起点向终点移动，进度条与百分比实时变化。',
        motifs: ['sync'],
        holdMs: 250,
        run: (ctx) => ctx.fireStage('system:probe', { type: 'play' }),
      },
      {
        id: 'm-mid-switch',
        title: '动画约 1/4 时切到「减少动态」',
        detail: '本步会自行重播探针并在 360ms 后切换覆盖：补间引擎立即把进行中的位移落到目标终点，记录出现 mode-switch 结算——当前操作有明确落点。',
        motifs: ['switch'],
        holdMs: 1400,
        run: async (ctx) => {
          ctx.fireStage('system:probe', { type: 'play' });
          await wait(360);
          ctx.setOverride('reduced');
          await wait(700);
        },
      },
      {
        id: 'm-replay-reduced',
        title: '在减少动态下重播探针',
        detail: '探针 0ms 即时到终点，没有位移过程；信息（终点状态、进度 100%、记录）一点不少。',
        motifs: ['replay', 'switch'],
        holdMs: 1200,
        run: async (ctx) => {
          ctx.fireStage('system:probe', { type: 'play' });
          await wait(250);
        },
      },
      {
        id: 'm-follow-system',
        title: '覆盖切回「跟随系统」',
        detail: '设置恢复默认；系统偏好的后续变化仍会被实时监听。',
        motifs: ['switch'],
        holdMs: 900,
        run: (ctx) => ctx.setOverride('system'),
      },
      {
        id: 'm-business-after',
        title: '切换之后继续操作展开例子',
        detail: '滚动到展开例子，同步展开第一条再收起：设置切换没有留下任何卡死状态，后续操作照常按最后意图落定。',
        motifs: ['sync'],
        holdMs: 1400,
        run: async (ctx) => {
          ctx.scrollTo('example-expand');
          await ctx.runPair('expand', { id: 'faq-motion', open: true, type: 'set', source: '脚本·切换后展开' });
          await ctx.runPair('expand', { id: 'faq-motion', type: 'toggle', source: '脚本·切换后收起' });
        },
      },
      {
        id: 'm-ledger',
        title: '查看设置相关记录',
        detail: '状态记录中「system」作用域包含覆盖切换、探针 mode-switch 落点与后续 settle。',
        motifs: ['switch'],
        holdMs: 1500,
        run: (ctx) => ctx.scrollTo('status-ledger'),
      },
    ],
  },
  {
    id: 'toast-queue-reset',
    name: '临时提示 · 阅读时长与清场',
    tagline: '同文案、同时长、排队、重置清掉未显示',
    description:
      '验证临时提示在两栏内容与阅读时间完全一致；连发制造排队后立即重置，确认还没显示的排队消息被一并清除；重置后提示功能立刻恢复。',
    steps: [
      {
        id: 't-reset',
        title: '恢复初始并定位到提示例子',
        detail: '两栏提示队列清空、计时器取消。',
        motifs: ['reset'],
        holdMs: 700,
        run: (ctx) => {
          ctx.resetAll();
          ctx.scrollTo('example-toast');
        },
      },
      {
        id: 't-one',
        title: '两栏同步发同一条提示',
        detail: '两边都出现「保存成功」，标题正文相同，阅读停留均为 5.2s；右栏无滑入但倒计时条照常。',
        motifs: ['toast', 'sync'],
        holdMs: 1800,
        run: (ctx) =>
          ctx.runPair('toast', { type: 'show', preset: 0, source: '脚本·同步提示' }),
      },
      {
        id: 't-burst',
        title: '连发 3 条制造排队',
        detail: '第一条仍在 5.2s 阅读期内，3 条新消息进入等待队列；两栏排队数一致，每条都会获得完整阅读时间。',
        motifs: ['toast'],
        holdMs: 1200,
        run: (ctx) => ctx.firePair('toast', { type: 'burst', count: 3, source: '脚本·连发' }),
      },
      {
        id: 't-reset-queue',
        title: '立即重置：连未显示的提示一起处理',
        detail: '不等排队消息展示：当前提示关闭、waiting 队列清空、阅读/退场计时器全部取消；两栏提示区回到空态。',
        motifs: ['reset', 'toast'],
        holdMs: 1400,
        run: (ctx) => ctx.resetAll(),
      },
      {
        id: 't-after-reset',
        title: '重置后马上再发一条',
        detail: '功能立即恢复：两栏同步出现新提示并完整停留；证明重置没有破坏后续操作。',
        motifs: ['toast', 'replay'],
        holdMs: 1600,
        run: (ctx) =>
          ctx.runPair('toast', { type: 'show', preset: 3, source: '脚本·重置后再发' }),
      },
      {
        id: 't-close-ledger',
        title: '手动关闭并核对记录',
        detail: '同步关闭当前提示后到状态记录：toast 事件记录了展示时长、关闭与重置清场。',
        motifs: ['toast'],
        holdMs: 1600,
        run: async (ctx) => {
          ctx.firePair('toast', { type: 'close' });
          await wait(450);
          ctx.scrollTo('status-ledger');
        },
      },
    ],
  },
];

export const MOTIF_LABEL: Record<NonNullable<ScriptStep['motifs']>[number], string> = {
  sync: '同步对照',
  replay: '重播',
  race: '连点反向',
  switch: '中途切换',
  reset: '重置清场',
  toast: '提示队列',
};
