/**
 * 模拟的「工坊知识目录」远端检索服务。
 * - 数据是内置静态目录，检索过程用 Promise + setTimeout 模拟网络延迟；
 * - 普通查询 420–660ms；空查询（打开面板时的目录推荐）约 460ms；
 * - 内置失败样例：查询词含 fail / error / 失败 / 宕机 时返回失败；
 * - 内置慢结果样例：查询词含 slow / race-slow / 慢 时延迟 2600ms，
 *   专门用来演示「慢结果比下一次搜索更晚回来」且被轮次守卫丢弃；
 * - store.directoryFault 打开时，所有目录请求一律失败（故障开关），
 *   面板的「重试」只重跑目录这一组，本站命令不受影响。
 */
import type { Command } from '../types';
import { matchQuery } from '../search/match';

/** 竞态演示使用的两个查询词与慢查询延迟，供 actions / 测试共用。 */
export const SLOW_QUERY = 'race-slow';
export const FAST_QUERY = '设备';
export const SLOW_DELAY_MS = 2600;
export const NORMAL_DELAY_BASE_MS = 420;
export const EMPTY_DELAY_MS = 460;
export const FAIL_DELAY_MS = 520;
export const FAULT_DELAY_MS = 380;

export type DirectoryProfile = 'recommend' | 'normal' | 'slow' | 'fail';

export class DirectoryError extends Error {
  code: 'SAMPLE_FAIL' | 'DIRECTORY_DOWN';
  constructor(code: 'SAMPLE_FAIL' | 'DIRECTORY_DOWN', message: string) {
    super(message);
    this.name = 'DirectoryError';
    this.code = code;
  }
}

interface DirectoryEntry {
  id: string;
  name: string;
  aliases: string[];
  keywords: string[];
  description: string;
  catalog: string;
  icon: string;
  taskSummary: string;
  recommended?: boolean;
}

/** 目录条目。注意 dir-export-handbook 与本站 common-export-handbook 同名「导出手册」，动作不同。 */
export const DIRECTORY_ENTRIES: DirectoryEntry[] = [
  {
    id: 'dir-export-handbook',
    name: '导出手册',
    aliases: ['export handbook', 'export', 'pdf 知识库', '手册导出', '导出到社区'],
    keywords: ['导出', '手册', 'pdf', '知识库', '分享'],
    description: '在外部目录创建导出任务，把《工坊说明站》手册打包提交到匠造社区知识库（模拟任务 DIR-2048）。',
    catalog: '匠造社区目录',
    icon: '📚',
    taskSummary: '目录导出任务已创建：DIR-2048（《工坊手册》→ 社区知识库）',
    recommended: true,
  },
  {
    id: 'dir-sync-index',
    name: '同步目录索引',
    aliases: ['sync', 'synchronize', '同步', '索引', '更新目录'],
    keywords: ['同步', '目录', '索引', '工单', '云端'],
    description: '把本站工单与文档索引推送到社区目录，返回同步批次号（模拟）。',
    catalog: '匠造社区目录',
    icon: '🔄',
    taskSummary: '目录索引同步完成：批次 SYNC-0127，更新 10 个页面、58 条本站命令',
    recommended: true,
  },
  {
    id: 'dir-find-mentor',
    name: '预约工坊导师',
    aliases: ['mentor', 'teacher', '导师', '老师', '一对一', '辅导'],
    keywords: ['课程', '辅导', '预约', '陈老师', '林师傅'],
    description: '向目录中的导师日历提交辅导预约，可选榫卯 / 家具 / 设备安全方向（模拟）。',
    catalog: '匠造社区目录',
    icon: '🧑‍🏫',
    taskSummary: '辅导预约已提交：陈老师 · 周六 15:00 · 榫卯（申请号 MNT-331）',
    recommended: true,
  },
  {
    id: 'dir-safety-cases',
    name: '安全事故案例库',
    aliases: ['safety cases', '事故案例', '案例库', '安全', '警示'],
    keywords: ['安全', '事故', '案例', '应急', '红线', '培训'],
    description: '检索社区共享的木工车间安全案例与整改清单，用于安全交底（模拟返回 12 条）。',
    catalog: '社区安全知识库',
    icon: '🚨',
    taskSummary: '案例库检索完成：命中 12 条案例，已加入本次安全交底资料包',
  },
  {
    id: 'dir-equipment-manual',
    name: '设备维修手册',
    aliases: ['equipment manual', 'manual', '说明书', '维修手册', '带锯说明书'],
    keywords: ['设备', '维修', '手册', '带锯', '压刨', '保养', '说明书'],
    description: '查询第三方设备的官方维修手册与配件图，支持按设备型号检索（模拟）。',
    catalog: '工具厂商开放目录',
    icon: '📘',
    taskSummary: '已打开「HW-带锯 350」维修手册条目：润滑点 4 处、皮带型号 A-1250',
    recommended: true,
  },
  {
    id: 'dir-material-stock',
    name: '材料供应商库存查询',
    aliases: ['supplier stock', '供应商', '库存', '木材库存', '买木料'],
    keywords: ['材料', '木料', '木材', '库存', '供应商', '胡桃木', '榉木'],
    description: '查询合作供应商的实时库存与到货周期（模拟数据：黑胡桃 26mm 有货 42 根）。',
    catalog: '木链供应商目录',
    icon: '🪵',
    taskSummary: '库存查询完成：黑胡桃 26×150 现货 42 根，下单后 2 日内到店',
  },
  {
    id: 'dir-course-enroll',
    name: '社区课程报名',
    aliases: ['course enroll', '报名课程', '课程报名', 'enroll', '培训报名'],
    keywords: ['课程', '报名', '培训', '体验课', '榫卯课'],
    description: '报名社区联办的木作课程，名额与候补状态由目录侧返回（模拟）。',
    catalog: '匠造社区目录',
    icon: '🎟️',
    taskSummary: '报名成功：《榫卯基础：格肩榫》周日 09:30，候补号已转正式（ENR-882）',
  },
  {
    id: 'dir-tool-borrow',
    name: '共享工具借用',
    aliases: ['tool library', 'borrow', '借工具', '工具借用', '租借'],
    keywords: ['工具', '借用', '租借', '凿子', '电钻', '共享'],
    description: '从社区共享工具库预约专业工具，支持跨工坊取还（模拟借用单）。',
    catalog: '邻里工具库',
    icon: '🧰',
    taskSummary: '借用单已创建：木工凿套装 6 支 · 明日 10:00 取 · 借期 2 天（TLB-556）',
    recommended: true,
  },
  {
    id: 'dir-community-qa',
    name: '社区问答：木作疑难',
    aliases: ['community qa', '问答', '提问', '疑难', 'q&a', '论坛'],
    keywords: ['faq', '问答', '问题', '粘不住', '打磨', '涂装'],
    description: '在社区问答中检索相似问题与老师傅回答（模拟命中 5 个帖子）。',
    catalog: '匠造社区论坛',
    icon: '💬',
    taskSummary: '问答检索完成：命中 5 个帖子，首条「白胶多久干透」被 38 人采纳',
  },
  {
    id: 'dir-slow-archive',
    name: '慢递归档条目（迟到的旧搜索）',
    aliases: ['slow', 'slow result', 'race-slow', '慢车', '慢查询', '迟到'],
    keywords: ['慢', '归档', '历史', 'race', '演示'],
    description: '这是一个故意延迟 2.6 秒返回的目录条目，仅用于竞态演示：它属于更早发出的那一轮搜索。',
    catalog: '目录归档库（演示）',
    icon: '🐢',
    taskSummary: '慢递归档条目已查看：它本该出现在 race-slow 那一轮，而不是当前结果里',
  },
  {
    id: 'dir-failure-sample',
    name: '目录健康检查（失败样例）',
    aliases: ['fail sample', '失败样例', 'error', '故障', '健康检查'],
    keywords: ['失败', '故障', 'error', 'fail', '样例', '重试'],
    description: '内置的失败样例条目本身不会被普通搜索命中；输入「失败」或 fail 会让整个目录请求失败，用来验证错误态与重试。',
    catalog: '目录运维（模拟）',
    icon: '🧪',
    taskSummary: '健康检查：目录服务当前为内置故障样例状态',
  },
];

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function toCommand(entry: DirectoryEntry): Command {
  return {
    id: entry.id,
    title: entry.name,
    aliases: entry.aliases,
    keywords: entry.keywords,
    description: entry.description,
    icon: entry.icon,
    source: { kind: 'directory', label: `目录 · ${entry.catalog}`, catalog: entry.catalog },
    action: { type: 'directory-task', entryId: entry.id, taskSummary: entry.taskSummary },
    hint: '目录',
  };
}

export interface DirectorySearchResult {
  items: Command[];
  delayMs: number;
  profile: DirectoryProfile;
}

export interface DirectorySearchOptions {
  fault?: boolean;
}

/**
 * 模拟目录检索。注意：本函数不做轮次守卫——守卫在 useDirectorySearch 里，
 * 这样「旧响应晚到」在任何调用方式下都由调用方负责丢弃。
 */
export async function searchDirectory(rawQuery: string, options: DirectorySearchOptions = {}): Promise<DirectorySearchResult> {
  const query = rawQuery.trim();
  const startedAt = typeof performance !== 'undefined' ? performance.now() : Date.now();

  if (options.fault) {
    await delay(FAULT_DELAY_MS);
    throw new DirectoryError(
      'DIRECTORY_DOWN',
      '模拟目录服务不可用：故障开关已打开（关闭「模拟目录服务故障」命令或点重试前，目录组会保持错误态）',
    );
  }

  if (/fail|error|失败|宕机|故障样例/i.test(query)) {
    await delay(FAIL_DELAY_MS);
    throw new DirectoryError(
      'SAMPLE_FAIL',
      '目录查询失败（内置失败样例：查询词包含「失败 / fail / error」）。本站命令不受影响，可点「重试目录」。',
    );
  }

  const isSlow = /slow|race-slow|慢车|慢查询|迟到/i.test(query);
  let profile: DirectoryProfile;
  if (isSlow) {
    profile = 'slow';
    await delay(SLOW_DELAY_MS);
  } else if (query === '') {
    profile = 'recommend';
    await delay(EMPTY_DELAY_MS);
  } else {
    profile = 'normal';
    await delay(NORMAL_DELAY_BASE_MS + (query.length % 5) * 60);
  }

  let entries: DirectoryEntry[];
  if (query === '') {
    entries = DIRECTORY_ENTRIES.filter((e) => e.recommended);
  } else {
    const ranked = DIRECTORY_ENTRIES.map((entry) => ({
      entry,
      match: matchQuery(query, {
        title: entry.name,
        aliases: entry.aliases,
        keywords: entry.keywords,
        description: entry.description,
        sourceLabel: entry.catalog,
      }),
    }))
      .filter((x): x is { entry: DirectoryEntry; match: NonNullable<ReturnType<typeof matchQuery>> } => x.match !== null)
      .sort((a, b) => b.match.score - a.match.score);
    entries = ranked.map((x) => x.entry);
  }

  const elapsed = Math.round((typeof performance !== 'undefined' ? performance.now() : Date.now()) - startedAt);
  return { items: entries.map(toCommand), delayMs: elapsed, profile };
}
