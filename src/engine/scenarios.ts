import type { FakeFile, Rule, OverrideMap, CaseMode, RenamePlan } from './types';

export interface Scenario {
  id: string;
  title: string;
  description: string;
  /** 一键载入时的提示语 */
  hint: string;
  caseMode: CaseMode;
  files: FakeFile[];
  /** 载入后默认勾选的文件 id */
  selectedIds: string[];
  rules: Rule[];
  overrides: OverrideMap;
  /** 建议注入失败的步骤号（在清单生成后按步数可能被钳制） */
  suggestedFailureStep?: number;
  /** 载入后是否自动把失败注入设好 */
  presetFailure?: number | null;
  /** 推荐的排序 */
  sortKey: 'order' | 'name' | 'size' | 'mtime';
}

let seq = 0;
export function rid(prefix = 'r'): string {
  seq += 1;
  return `${prefix}_${Date.now().toString(36)}_${seq}_${Math.random().toString(36).slice(2, 7)}`;
}

const img = (
  id: string,
  name: string,
  sizeKb: number,
  mtime: string,
  kind: FakeFile['kind'] = 'png',
): FakeFile => ({ id, name, sizeKb, mtime, kind });

/** 场景一：编辑部课件插图，含两张需要对调编号的图 + 一个未选文件占着目标名 */
const swapScenario: Scenario = {
  id: 'swap-pair',
  title: '示例 A · 两张图对调编号',
  description:
    '课件插图 IMG_01.png 与 IMG_02.png 的编号恰好要对调；目录里还有未勾选的 IMG_03.png。预览里已用手工目标名制造对调，直接按从上到下改第一张会覆盖第二张。',
  hint: '点「生成有序执行清单」，可看到 A→临时名→B 的中转顺序；再试「模拟目录外部变化」与失败注入。',
  caseMode: 'insensitive',
  sortKey: 'order',
  files: [
    img('s1-a', 'IMG_01.png', 1842, '2026-11-28 09:12'),
    img('s1-b', 'IMG_02.png', 2096, '2026-11-28 09:13'),
    img('s1-c', 'IMG_03.png', 1733, '2026-11-28 09:15'),
    img('s1-d', '封面_终版.jpg', 3210, '2026-11-30 17:40', 'jpg'),
    img('s1-e', '目录页.webp', 486, '2026-12-01 10:02', 'webp'),
    img('s1-f', '图表-柱状.svg', 24, '2026-12-02 14:20', 'svg'),
  ],
  selectedIds: ['s1-a', 's1-b'],
  rules: [
    { id: rid('rule'), kind: 'stripPrefix', enabled: true, text: 'IMG_' },
    {
      id: rid('rule'),
      kind: 'number',
      enabled: true,
      placement: 'prefix',
      start: 1,
      step: 1,
      pad: 2,
      separator: '_',
    },
  ],
  // 手工把两项的最终目标对调：规则本来会生成 01 / 02，这里改成 02 / 01
  overrides: {
    's1-a': 'IMG_02.png',
    's1-b': 'IMG_01.png',
  },
  presetFailure: null,
};

/** 场景二：三项互相占用 + 中途失败，适合演练回滚与核对 */
const chainFailureScenario: Scenario = {
  id: 'three-cycle-fail',
  title: '示例 B · 三项互占 + 中途失败回滚',
  description:
    '三张页图的新名字彼此占用（A 想要 B 的名、B 想要 C 的名、C 想要 A 的名）。已预置在第 2 步模拟失败：执行会停在中转之后，可查看已动过的项，再撤回并核对。',
  hint: '直接点「开始执行（含失败注入）」：第 2 步会失败；随后点「撤回本次执行」查看核对报告，再点「重新执行」验证无临时名残留。',
  caseMode: 'sensitive',
  sortKey: 'order',
  files: [
    img('s2-a', 'page_A.png', 1204, '2026-12-01 08:00'),
    img('s2-b', 'page_B.png', 1355, '2026-12-01 08:01'),
    img('s2-c', 'page_C.png', 1180, '2026-12-01 08:02'),
    img('s2-d', '备用_合照.jpg', 2890, '2026-12-02 19:30', 'jpg'),
    img('s2-e', '图标集.gif', 96, '2026-12-03 11:05', 'gif'),
  ],
  selectedIds: ['s2-a', 's2-b', 's2-c'],
  rules: [],
  overrides: {
    's2-a': 'page_B.png',
    's2-b': 'page_C.png',
    's2-c': 'page_A.png',
  },
  suggestedFailureStep: 2,
  presetFailure: 2,
};

/** 场景三：大小写规则切换 + 重名/撞未选文件分类说明 */
const caseCollisionScenario: Scenario = {
  id: 'case-collision',
  title: '示例 C · 大小写规则与三类冲突',
  description:
    '同一组图可切换目录的大小写规则：CaseOne.PNG→caseone.png 是仅大小写变化；Dup_a / Dup_b 两项抢同一个 Shared.png；WantTake.jpg 的目标撞到未勾选的 Taken.jpg；目录里还有一对仅大小写不同的 CasePair.A.png / casepair.a.png。',
  hint: '切换右上角「区分大小写 / 不区分」，观察问题分类、级别与清单步骤的变化；把两个重复目标改开后即可生成清单。',
  caseMode: 'insensitive',
  sortKey: 'name',
  files: [
    img('s3-c1', 'CaseOne.PNG', 900, '2026-12-01 09:00'),
    img('s3-c2', 'Dup_a.png', 910, '2026-12-01 09:05'),
    img('s3-c3', 'Dup_b.png', 920, '2026-12-01 09:06'),
    img('s3-c4', 'Taken.jpg', 1500, '2026-12-01 09:10', 'jpg'),
    img('s3-c5', 'WantTake.jpg', 1480, '2026-12-01 09:11', 'jpg'),
    img('s3-c6', 'keep_me.png', 666, '2026-12-01 09:15'),
    img('s3-c7', 'CasePair.A.png', 300, '2026-12-02 10:00'),
    img('s3-c8', 'casepair.a.png', 305, '2026-12-02 10:01'),
    img('s3-c9', '海报A.webp', 420, '2026-12-02 10:05', 'webp'),
  ],
  selectedIds: ['s3-c1', 's3-c2', 's3-c3', 's3-c5'],
  rules: [],
  overrides: {
    // 仅大小写变化（含扩展名大小写）
    's3-c1': 'caseone.png',
    // 两项抢同一个名字 → duplicate-target 错误
    's3-c2': 'Shared.png',
    's3-c3': 'Shared.png',
    // 目标撞上未选文件 s3-c4（不区分大小写时还会被判定为同名）
    's3-c5': 'Taken.jpg',
  },
  presetFailure: null,
};

/** 空白练习场：默认一组中性插图，用户自由配置 */
const freeScenario: Scenario = {
  id: 'free-play',
  title: '自由练习 · 课件插图包',
  description: '一组普通课件插图，可自由勾选、调规则顺序、手改目标名。',
  hint: '试试：勾选全部 → 加「删前缀 IMG_」→ 加「按顺序补编号」→ 拖动规则顺序观察结果差异。',
  caseMode: 'insensitive',
  sortKey: 'order',
  files: [
    img('f-1', 'IMG_cover.png', 2410, '2026-12-01 09:00'),
    img('f-2', 'IMG_slide01.png', 1688, '2026-12-01 09:04'),
    img('f-3', 'IMG_slide02.png', 1702, '2026-12-01 09:08'),
    img('f-4', 'IMG_slide03.png', 1590, '2026-12-01 09:12'),
    img('f-5', 'IMG_chart.png', 842, '2026-12-01 09:20'),
    img('f-6', 'IMG_appendix.jpg', 3050, '2026-12-01 09:31', 'jpg'),
    img('f-7', 'notes.txt', 12, '2026-12-01 09:40', 'txt'),
  ],
  selectedIds: ['f-1', 'f-2', 'f-3', 'f-4', 'f-5', 'f-6'],
  rules: [
    { id: rid('rule'), kind: 'stripPrefix', enabled: true, text: 'IMG_' },
    {
      id: rid('rule'),
      kind: 'number',
      enabled: true,
      placement: 'suffix',
      start: 1,
      step: 1,
      pad: 2,
      separator: '_',
    },
  ],
  overrides: {},
  presetFailure: null,
};

export const SCENARIOS: Scenario[] = [swapScenario, chainFailureScenario, caseCollisionScenario, freeScenario];

export function getScenario(id: string): Scenario {
  return SCENARIOS.find((s) => s.id === id) ?? freeScenario;
}

/**
 * 模拟“预览之后目录被外部改动”的剧本：在清单最后一步要写入的目标名上，
 * 由外部程序新写入一个文件，使计划的目标占用预检失效。
 * 返回对文件列表的变更（追加 / 改名 / 删除），由 App 应用到 dirState。
 */
export type ExternalChange =
  | { type: 'add'; file: FakeFile; reason: string }
  | { type: 'rename'; id: string; name: string; reason: string }
  | { type: 'remove'; id: string; reason: string };

export function makeExternalChange(plan: RenamePlan): ExternalChange {
  const lastStep = plan.steps[plan.steps.length - 1];
  const targetName = lastStep?.to ?? '外部新图.png';
  const suffix = targetName.includes('.') ? targetName.slice(targetName.lastIndexOf('.')) : '.png';
  const base = targetName.includes('.') ? targetName.slice(0, targetName.lastIndexOf('.')) : targetName;
  // 用带“外部写入”标记的新 id，名字严格等于计划目标，制造目标占用冲突
  const file = img(
    `ext-${Date.now().toString(36)}`,
    targetName,
    512,
    '刚刚（外部程序写入）',
    suffix === '.jpg' || suffix === '.jpeg' ? 'jpg' : suffix === '.gif' ? 'gif' : suffix === '.webp' ? 'webp' : suffix === '.svg' ? 'svg' : 'png',
  );
  return {
    type: 'add',
    file,
    reason: `外部程序在预览后新写入了文件「${base}${suffix}」，名字正好是清单第 ${lastStep?.no ?? '?'} 步的目标名`,
  };
}
