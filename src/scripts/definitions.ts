import { lab } from '../lib/bridge';
import { ledger } from '../lib/ledger';
import type { OverrideMode } from '../lib/timing';

/**
 * 可逐步走的演示脚本（需求 6）。
 * 每一步都是一个真实动作序列，通过 LabBridge 驱动六个栏位与探针，
 * 与鼠标 / 键盘操作走同一套协议；`cue` 告诉观察者这一步该对照看什么。
 * 四串脚本覆盖：视图重播、展开竞速与关闭后马上再打开、设置中途切换、
 * 提示阅读时长与重置清场。
 */

export interface ScriptApi {
  sleep: (ms: number) => Promise<void>;
  setOverride: (mode: OverrideMode) => void;
}

export interface ScriptStep {
  id: string;
  title: string;
  cue: string;
  run: (api: ScriptApi) => Promise<void> | void;
}

export interface DemoScript {
  id: string;
  name: string;
  tagline: string;
  steps: ScriptStep[];
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export const SCRIPTS: DemoScript[] = [
  {
    id: 'views',
    name: '视图切换 · 重播',
    tagline: '同步切换、连切三格、重播进场，对照两栏到达同一视图',
    steps: [
      {
        id: 'views-compare',
        title: '同步切到「数据对照」',
        cue: '左栏有 300ms 滑入，右栏即时到位；表格五行参数两栏完全相同。',
        run: async ({ sleep: wait }) => {
          lab.dispatchPair('views', { type: 'select', view: 'compare' });
          await wait(780);
        },
      },
      {
        id: 'views-settings',
        title: '同步切到「设置说明」',
        cue: '注意标签焦点与面板标题；右栏没有动画但内容一字不少。',
        run: async ({ sleep: wait }) => {
          lab.dispatchPair('views', { type: 'select', view: 'settings' });
          await wait(780);
        },
      },
      {
        id: 'views-race',
        title: '同一拍连切三格（最后为准）',
        cue: '概览→数据→设置在同一个任务里连发；记录里会出现每栏的过期进场通知。',
        run: async ({ sleep: wait }) => {
          lab.dispatchPair('views', { type: 'select', view: 'overview' });
          lab.dispatchPair('views', { type: 'select', view: 'compare' });
          lab.dispatchPair('views', { type: 'select', view: 'settings' });
          await wait(950);
        },
      },
      {
        id: 'views-replay',
        title: '重播当前视图进场动画',
        cue: '重播不改变视图，只重放进场；左栏重新动画，右栏瞬间重渲染。',
        run: async ({ sleep: wait }) => {
          lab.dispatchPair('views', { type: 'replay' });
          await wait(720);
        },
      },
      {
        id: 'views-home',
        title: '回到「概览」收束',
        cue: '两栏最终都停在概览；就绪矩阵七个单元全部绿色。',
        run: async ({ sleep: wait }) => {
          lab.dispatchPair('views', { type: 'select', view: 'overview' });
          await wait(520);
        },
      },
    ],
  },
  {
    id: 'expand',
    name: '展开竞速 · 反向',
    tagline: '三连点、关闭后马上再打开、全展全收，验证最后操作落状态与 stale 守卫',
    steps: [
      {
        id: 'expand-reset',
        title: '先重置展开例子',
        cue: '两栏四条全部收起，所有旧代际与待发通知作废。',
        run: async ({ sleep: wait }) => {
          lab.resetExample('expand');
          await wait(380);
        },
      },
      {
        id: 'expand-open-info',
        title: '同步展开第一条「信息完整性」',
        cue: '两栏同一段问答；左栏高度过渡，右栏直接显示全文。',
        run: async ({ sleep: wait }) => {
          lab.dispatchPair('expand', { type: 'set', id: 'faq-info', open: true });
          await wait(780);
        },
      },
      {
        id: 'expand-race',
        title: '对「快速连点」竞态三连（开→关→开）',
        cue: '同一拍三次切换；最终该条在两栏都保持展开，记录中可见 4 条左右的过期丢弃。',
        run: async ({ sleep: wait }) => {
          lab.dispatchPair('expand', { type: 'race', id: 'faq-race' });
          await wait(980);
        },
      },
      {
        id: 'expand-reopen',
        title: '关闭后马上再打开「中途切换」条',
        cue: '先展开等落点，再同一拍发收起 + 展开；旧的收起完成通知不能关掉新内容。',
        run: async ({ sleep: wait }) => {
          lab.dispatchPair('expand', { type: 'set', id: 'faq-switch', open: true });
          await wait(720);
          lab.dispatchPair('expand', { type: 'toggle', id: 'faq-switch' });
          lab.dispatchPair('expand', { type: 'toggle', id: 'faq-switch' });
          await wait(980);
        },
      },
      {
        id: 'expand-all-open',
        title: '同步全部展开（两栏共 8 条）',
        cue: '每条目独立通道并行过渡；矩阵显示展开 4/4 后回到可操作。',
        run: async ({ sleep: wait }) => {
          lab.dispatchPair('expand', { type: 'setAll', open: true });
          await wait(980);
        },
      },
      {
        id: 'expand-all-close',
        title: '同步全部收起',
        cue: '收起动画结束后内容不可聚焦（inert），键盘焦点不会落进隐藏面板。',
        run: async ({ sleep: wait }) => {
          lab.dispatchPair('expand', { type: 'setAll', open: false });
          await wait(880);
        },
      },
      {
        id: 'expand-reset-end',
        title: '重置本例，回到起点',
        cue: '准备下一串脚本；注意重置不会影响其他例子。',
        run: async ({ sleep: wait }) => {
          lab.resetExample('expand');
          await wait(320);
        },
      },
    ],
  },
  {
    id: 'motion',
    name: '设置中途切换',
    tagline: '1.6s 探针走到一半切减少动态；真实展开条中途换剖面；最后恢复系统跟随',
    steps: [
      {
        id: 'motion-full',
        title: '把本页覆盖设为「完整动效」',
        cue: '顶部设置面板高亮「完整动效」，探针剖面变为 1600ms。',
        run: async ({ setOverride, sleep: wait }) => {
          setOverride('full');
          await wait(280);
        },
      },
      {
        id: 'motion-probe-play',
        title: '播放设置探针',
        cue: '观察探针圆点从起点向终点移动（全程 1.6 秒）。',
        run: async ({ sleep: wait }) => {
          lab.dispatch('probe', { type: 'play' });
          await wait(560);
        },
      },
      {
        id: 'motion-switch-reduced',
        title: '动画中途切到「减少动态」',
        cue: '此刻补间约走了三分之一：探针应立即跳到终点，记录出现 mode-switch 落点，矩阵显示「已到终点 · 可操作」。',
        run: async ({ setOverride, sleep: wait }) => {
          setOverride('reduced');
          await wait(950);
        },
      },
      {
        id: 'motion-probe-replay',
        title: '在减少剖面下重播探针',
        cue: '零时长剖面下播放即时到终点；证明切换之后操作照常。',
        run: async ({ sleep: wait }) => {
          lab.dispatch('probe', { type: 'play' });
          await wait(520);
        },
      },
      {
        id: 'motion-pane-switch',
        title: '真实展开条：过渡中途把左栏切为减少',
        cue: '先让普通栏展开「中途切换」条，约 180ms 后拨动该栏剖面小开关：高度过渡立即落点并记录。',
        run: async ({ sleep: wait }) => {
          lab.get('expand:full')?.setProfile?.('full');
          lab.dispatch('expand:full', { type: 'set', id: 'faq-switch', open: true });
          await wait(190);
          lab.get('expand:full')?.setProfile?.('reduced');
          await wait(760);
        },
      },
      {
        id: 'motion-restore',
        title: '恢复「跟随系统」并复位探针与展开',
        cue: '覆盖回到跟随系统（本机若无系统减少偏好则生效普通动效）；所有通道回到初始就绪。',
        run: async ({ setOverride, sleep: wait }) => {
          setOverride('system');
          lab.resetExample('expand');
          lab.dispatch('probe', { type: 'reset' });
          await wait(420);
        },
      },
    ],
  },
  {
    id: 'toast',
    name: '提示阅读 · 重置清场',
    tagline: '同文案同时长、三连排队、等满 5.2s 推进、重置连排队一起清、清后立即恢复',
    steps: [
      {
        id: 'toast-reset',
        title: '重置提示两栏',
        cue: '两栏提示区回到空态，旧计时器全部取消。',
        run: async ({ sleep: wait }) => {
          lab.resetExample('toast');
          await wait(360);
        },
      },
      {
        id: 'toast-one',
        title: '同步发一条「保存成功」',
        cue: '两栏各出现一条，阅读时长芯片都显示 5.2s，正文长度一致。',
        run: async ({ sleep: wait }) => {
          lab.dispatchPair('toast', { type: 'send', preset: 0 });
          await wait(950);
        },
      },
      {
        id: 'toast-burst',
        title: '同步连发 3 条进入排队',
        cue: '当前条仍在阅读，两栏队列徽章都显示「排队 3」并列出标题。',
        run: async ({ sleep: wait }) => {
          lab.dispatchPair('toast', { type: 'burst', presets: [1, 2, 3] });
          await wait(650);
        },
      },
      {
        id: 'toast-read-wait',
        title: '留足 5.2s 阅读时间，观察队列推进',
        cue: '不要打断：第一条读完后（含退场）第二条自动展示，两栏节奏一致；减少动态只省掉进出动画，不省阅读时间。',
        run: async ({ sleep: wait }) => {
          await wait(5500);
        },
      },
      {
        id: 'toast-reset-clear',
        title: '重置：正在展示与排队未显示的一起清',
        cue: '点击重置后两栏立即空态；此前排队的 3 条不会在之后弹出来。',
        run: async ({ sleep: wait }) => {
          lab.resetExample('toast');
          await wait(520);
        },
      },
      {
        id: 'toast-recover',
        title: '重置后立即再发一条，功能恢复',
        cue: '控制器没有被重置弄坏：两栏立刻各出一条新提示。',
        run: async ({ sleep: wait }) => {
          lab.dispatchPair('toast', { type: 'send', preset: 0 });
          await wait(950);
        },
      },
    ],
  },
];

/** 运行器写脚本步骤日志的统一入口。 */
export function logScriptStep(script: DemoScript, index: number): void {
  const step = script.steps[index];
  ledger.log({
    example: 'global',
    side: 'global',
    kind: 'script',
    text: `脚本「${script.name}」第 ${index + 1}/${script.steps.length} 步：${step.title}`,
  });
}

export { sleep };
