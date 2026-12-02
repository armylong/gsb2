import type { BatchInfo, SheetRow, SheetTemplate } from '../types';

interface RowSeed {
  batchId: string;
  jobName: string;
  paper: string;
  spec: string;
  color: string;
  qty: number;
  remark?: string;
}

const BATCHES_A: BatchInfo[] = [
  { id: 'B-A', code: '2603-A', customer: '晨光文具', due: '2026-03-12', process: '胶印 · 骑订' },
  { id: 'B-B', code: '2603-B', customer: '海澜印务', due: '2026-03-13', process: '胶印 · 胶装' },
  { id: 'B-C', code: '2603-C', customer: '青禾食品', due: '2026-03-14', process: '胶印 · 折页' },
  { id: 'B-D', code: '2603-D', customer: '启明教育', due: '2026-03-16', process: '数码 · 骑马钉' },
  { id: 'B-E', code: '2603-E', customer: '北辰医药', due: '2026-03-17', process: '胶印 · 覆膜' },
  { id: 'B-F', code: '2603-F', customer: '云图科技', due: '2026-03-18', process: '数码 · 精装' },
];

const SEEDS: RowSeed[] = [
  // ---- 2603-A ----
  { batchId: 'B-A', jobName: '产品样本 春夏季', paper: '铜版纸 128g', spec: '889×1194', color: '四色', qty: 4800, remark: '封面覆哑膜' },
  { batchId: 'B-A', jobName: '产品样本 春夏季', paper: '铜版纸 128g', spec: '889×1194', color: '四色', qty: 4800 },
  { batchId: 'B-A', jobName: '吊牌 8×12cm', paper: '白卡纸 250g', spec: '787×1092', color: '四色+专金', qty: 12000, remark: '打孔 3mm' },
  { batchId: 'B-A', jobName: '手提袋 小号', paper: '白卡纸 250g', spec: '787×1092', color: '四色', qty: 3600 },
  { batchId: 'B-A', jobName: '手提袋 小号', paper: '白卡纸 250g', spec: '787×1092', color: '四色', qty: 3600, remark: '穿绳' },
  { batchId: 'B-A', jobName: '不干胶标签 40×60', paper: '铜版纸 128g', spec: '700×1000', color: '四色', qty: 26000 },
  { batchId: 'B-A', jobName: '礼盒衬纸', paper: '哑粉纸 157g', spec: '787×1092', color: '单黑', qty: 2200 },
  { batchId: 'B-A', jobName: '礼盒衬纸', paper: '哑粉纸 157g', spec: '787×1092', color: '单黑', qty: 2200 },

  // ---- 2603-B ----
  { batchId: 'B-B', jobName: '服装吊牌 长条', paper: '白卡纸 250g', spec: '700×1000', color: '四色', qty: 9800 },
  { batchId: 'B-B', jobName: '服装吊牌 长条', paper: '白卡纸 250g', spec: '700×1000', color: '四色', qty: 9800 },
  { batchId: 'B-B', jobName: '织唛袋 15×22', paper: '哑粉纸 157g', spec: '787×1092', color: '双色', qty: 5400, remark: '开窗' },
  { batchId: 'B-B', jobName: '织唛袋 15×22', paper: '哑粉纸 157g', spec: '787×1092', color: '双色', qty: 5400 },
  { batchId: 'B-B', jobName: '洗护说明卡', paper: '胶版纸 80g', spec: '787×1092', color: '单黑', qty: 15000 },
  { batchId: 'B-B', jobName: '购物袋 中号', paper: '白卡纸 250g', spec: '889×1194', color: '四色', qty: 4200, remark: '哑膜' },
  { batchId: 'B-B', jobName: '购物袋 中号', paper: '白卡纸 250g', spec: '889×1194', color: '四色', qty: 4200 },
  { batchId: 'B-B', jobName: '封套 23×32', paper: '哑粉纸 157g', spec: '889×1194', color: '四色', qty: 3000 },

  // ---- 2603-C ----
  { batchId: 'B-C', jobName: '食品标签 背面', paper: '铜版纸 128g', spec: '700×1000', color: '四色', qty: 32000 },
  { batchId: 'B-C', jobName: '食品标签 背面', paper: '铜版纸 128g', spec: '700×1000', color: '四色', qty: 32000, remark: '卷筒分切' },
  { batchId: 'B-C', jobName: '年货礼盒外裱', paper: '哑粉纸 157g', spec: '889×1194', color: '四色+专金', qty: 6800 },
  { batchId: 'B-C', jobName: '年货礼盒内衬', paper: '白卡纸 250g', spec: '787×1092', color: '单黑', qty: 6800 },
  { batchId: 'B-C', jobName: '促销单页 A4', paper: '胶版纸 80g', spec: '889×1194', color: '四色', qty: 45000 },
  { batchId: 'B-C', jobName: '促销单页 A4', paper: '胶版纸 80g', spec: '889×1194', color: '四色', qty: 45000 },
  { batchId: 'B-C', jobName: '封口贴', paper: '铜版纸 128g', spec: '700×1000', color: '双色', qty: 18000 },
  { batchId: 'B-C', jobName: '手提袋 大号', paper: '白卡纸 250g', spec: '889×1194', color: '四色', qty: 2800 },

  // ---- 2603-D ----
  { batchId: 'B-D', jobName: '招生简章 16P', paper: '哑粉纸 157g', spec: '889×1194', color: '四色', qty: 6200, remark: '骑订 16P' },
  { batchId: 'B-D', jobName: '招生简章 16P', paper: '哑粉纸 157g', spec: '889×1194', color: '四色', qty: 6200 },
  { batchId: 'B-D', jobName: '课程表 双面', paper: '胶版纸 80g', spec: '787×1092', color: '双色', qty: 12000 },
  { batchId: 'B-D', jobName: '录取通知书', paper: '哑粉纸 157g', spec: '787×1092', color: '四色+专金', qty: 1800, remark: '烫金' },
  { batchId: 'B-D', jobName: '录取通知书', paper: '哑粉纸 157g', spec: '787×1092', color: '四色+专金', qty: 1800 },
  { batchId: 'B-D', jobName: '信封 C5', paper: '胶版纸 80g', spec: '700×1000', color: '单黑', qty: 9000 },
  { batchId: 'B-D', jobName: '作业本 封面', paper: '白卡纸 250g', spec: '787×1092', color: '四色', qty: 15000 },
  { batchId: 'B-D', jobName: '奖状 A3', paper: '哑粉纸 157g', spec: '889×1194', color: '四色', qty: 2400 },

  // ---- 2603-E ----
  { batchId: 'B-E', jobName: '说明书 双折', paper: '胶版纸 80g', spec: '700×1000', color: '单黑', qty: 52000 },
  { batchId: 'B-E', jobName: '说明书 双折', paper: '胶版纸 80g', spec: '700×1000', color: '单黑', qty: 52000 },
  { batchId: 'B-E', jobName: '药盒外裱 中号', paper: '白卡纸 250g', spec: '889×1194', color: '四色', qty: 7600, remark: '覆光膜' },
  { batchId: 'B-E', jobName: '药盒外裱 中号', paper: '白卡纸 250g', spec: '889×1194', color: '四色', qty: 7600 },
  { batchId: 'B-E', jobName: '药盒内托', paper: '白卡纸 250g', spec: '787×1092', color: '单黑', qty: 7600 },
  { batchId: 'B-E', jobName: '防伪封签', paper: '铜版纸 128g', spec: '700×1000', color: '五色', qty: 21000, remark: '易碎刀线' },
  { batchId: 'B-E', jobName: '冷链标签', paper: '铜版纸 128g', spec: '700×1000', color: '双色', qty: 14000 },
  { batchId: 'B-E', jobName: '宣传折页 三折', paper: '哑粉纸 157g', spec: '889×1194', color: '四色', qty: 8800 },

  // ---- 2603-F ----
  { batchId: 'B-F', jobName: '精装画册 内页', paper: '哑粉纸 157g', spec: '889×1194', color: '四色', qty: 3200, remark: '锁线' },
  { batchId: 'B-F', jobName: '精装画册 内页', paper: '哑粉纸 157g', spec: '889×1194', color: '四色', qty: 3200 },
  { batchId: 'B-F', jobName: '精装画册 封面', paper: '铜版纸 128g', spec: '889×1194', color: '四色+专金', qty: 1600, remark: '裱糊' },
  { batchId: 'B-F', jobName: '发布会邀请函', paper: '白卡纸 250g', spec: '787×1092', color: '四色', qty: 900 },
  { batchId: 'B-F', jobName: '发布会邀请函', paper: '白卡纸 250g', spec: '787×1092', color: '四色', qty: 900 },
  { batchId: 'B-F', jobName: '桌牌 双面', paper: '白卡纸 250g', spec: '700×1000', color: '四色', qty: 1200 },
  { batchId: 'B-F', jobName: '易拉宝画面', paper: '哑粉纸 157g', spec: '889×1194', color: '四色', qty: 400 },
  { batchId: 'B-F', jobName: '工牌内芯', paper: '哑粉纸 157g', spec: '700×1000', color: '四色', qty: 2600 },
];

function buildRows(seeds: RowSeed[]): SheetRow[] {
  return seeds.map((seed, index) => ({
    id: `R-${String(index + 1).padStart(3, '0')}`,
    lineNo: index + 1,
    batchId: seed.batchId,
    jobName: seed.jobName,
    paper: seed.paper,
    spec: seed.spec,
    color: seed.color,
    qty: seed.qty,
    remark: seed.remark ?? '',
  }));
}

export const TEMPLATES: SheetTemplate[] = [
  {
    id: 'T-2603',
    title: '印刷批次交接单 2603 期',
    sheetNo: 'JH-2603-07',
    sheetDate: '2026-03-11',
    company: '示例印务 · 生产二部',
    note: '本单为练习用假数据。按批次交接，数量以印张计；更正须注明来源。',
    batches: BATCHES_A,
    rows: buildRows(SEEDS),
  },
  {
    id: 'T-SHORT',
    title: '印刷批次交接单 短单 2604',
    sheetNo: 'JH-2604-02',
    sheetDate: '2026-04-02',
    company: '示例印务 · 生产二部',
    note: '短单模板，用于快速练习粘贴与更正。',
    batches: [
      { id: 'S-A', code: '2604-A', customer: '样本客户甲', due: '2026-04-06', process: '胶印' },
      { id: 'S-B', code: '2604-B', customer: '样本客户乙', due: '2026-04-08', process: '数码' },
    ],
    rows: buildRows(
      SEEDS.slice(0, 2).map((seed) => ({ ...seed, batchId: 'S-A' })).concat(
        SEEDS.slice(8, 10).map((seed) => ({ ...seed, batchId: 'S-B' })),
      ),
    ),
  },
];

export function getTemplate(id: string): SheetTemplate {
  const found = TEMPLATES.find((template) => template.id === id);
  if (!found) throw new Error(`未知模板：${id}`);
  return found;
}

export function cloneTemplate(id: string): SheetTemplate {
  const template = getTemplate(id);
  return {
    ...template,
    batches: template.batches.map((batch) => ({ ...batch })),
    rows: template.rows.map((row) => ({ ...row })),
  };
}
