/**
 * 两份内置样稿通过 Vite 的 `?raw` 以原文形式打包进页面，
 * 保证离线 / 直接打开构建产物时也能一键载入；samples/ 目录下同时保留同名 .csv 供文件载入与脚本验证。
 */
import sampleA from '../../samples/measured-a.csv?raw';
import sampleB from '../../samples/measured-b.csv?raw';
import type { SourceId } from './model';

export interface BuiltinSample {
  id: SourceId;
  title: string;
  summary: string;
  text: string;
  expectedDelimiter: string;
  trickyPoints: string[];
}

export const BUILTIN_SAMPLES: Record<SourceId, BuiltinSample> = {
  A: {
    id: 'A',
    title: '样稿甲 · 逗号表',
    summary: '逗号分隔；表头有两个同名「读数」列；含引号内 4 行（其中一行是空行）的备注；含一个完全空白行；日期有三种写法；读数有空值、真零和看不懂的文字。',
    text: sampleA,
    expectedDelimiter: ',',
    trickyPoints: ['重复列名「读数」×2，需按列位选', '引号内跨行且含空行', '独立空白行', '日期格式混用', '空值 / 0 / 文字读数并存'],
  },
  B: {
    id: 'B',
    title: '样稿乙 · 分号表',
    summary: '英文分号分隔（自动猜测可能与逗号方案竞争）；最前面多了「记录人」一列，列位与甲稿不对齐；含 3 行引号备注和一个空白行；同样有日期混用与异常读数。',
    text: sampleB,
    expectedDelimiter: ';',
    trickyPoints: ['分号分隔，需确认猜测', '比甲稿多前置列，旧列位会错位', '引号内换行', '空白行', '「空?」与空读数'],
  },
};
