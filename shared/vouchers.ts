/**
 * 档案室借阅凭证：领域类型与确定性模拟数据集。
 * 合规版前端（esbuild 打包）与 Node 侧脚本共用同一份数据口径。
 */

export type VoucherStatus = 'borrowing' | 'returned' | 'overdue';

export interface VoucherRecord {
  /** 借阅凭证号，如 JY-2026-0001 */
  voucherNo: string;
  /** 借阅人 */
  borrower: string;
  /** 借阅人所在部门 */
  department: string;
  /** 档案号 */
  archiveCode: string;
  /** 档案名称（案卷标题） */
  archiveTitle: string;
  /** 档案门类 */
  category: '文书档案' | '会计档案' | '人事档案' | '科技档案' | '声像档案';
  /** 借阅日期 YYYY-MM-DD */
  borrowDate: string;
  /** 应还日期 YYYY-MM-DD */
  dueDate: string;
  /** 实际归还日期（未归还为 null） */
  returnDate: string | null;
  /** 状态 */
  status: VoucherStatus;
  /** 借阅用途 */
  purpose: string;
  /** 库房管理员 */
  keeper: string;
}

export const STATUS_LABELS: Record<VoucherStatus, string> = {
  borrowing: '借阅中',
  returned: '已归还',
  overdue: '逾期',
};

export const STATUS_BADGE_CLASS: Record<VoucherStatus, string> = {
  borrowing: 'badge-borrowing',
  returned: 'badge-returned',
  overdue: 'badge-overdue',
};

export const VOUCHERS: VoucherRecord[] = [
  { voucherNo: 'JY-2026-0101', borrower: '沈砚秋', department: '办公室', archiveCode: 'WS-2018-0117', archiveTitle: '2018年度局务会议纪要汇编（全宗12）', category: '文书档案', borrowDate: '2026-09-02', dueDate: '2026-09-16', returnDate: '2026-09-15', status: 'returned', purpose: '编修局志查阅', keeper: '周慕云' },
  { voucherNo: 'JY-2026-0102', borrower: '陆则明', department: '财务科', archiveCode: 'KJ-2021-0304', archiveTitle: '2021年基建项目付款凭证册（第3册）', category: '会计档案', borrowDate: '2026-09-18', dueDate: '2026-10-02', returnDate: null, status: 'borrowing', purpose: '审计复核', keeper: '林晚照' },
  { voucherNo: 'JY-2026-0103', borrower: '苏婉清', department: '人事科', archiveCode: 'RS-1999-0088', archiveTitle: '1999年干部任免审批表（第一批）', category: '人事档案', borrowDate: '2026-08-21', dueDate: '2026-09-04', returnDate: null, status: 'overdue', purpose: '工龄认定核查', keeper: '周慕云' },
  { voucherNo: 'JY-2026-0104', borrower: '顾长舟', department: '工程技术科', archiveCode: 'KJ-2022-0156', archiveTitle: '中心机房建设工程竣工验收图纸', category: '科技档案', borrowDate: '2026-10-08', dueDate: '2026-10-22', returnDate: null, status: 'borrowing', purpose: '机房改造参考', keeper: '陈景行' },
  { voucherNo: 'JY-2026-0105', borrower: '叶知秋', department: '宣传科', archiveCode: 'SX-2019-0042', archiveTitle: '2019年档案室开放日活动照片合集', category: '声像档案', borrowDate: '2026-09-27', dueDate: '2026-10-11', returnDate: '2026-10-10', status: 'returned', purpose: '展厅布展', keeper: '林晚照' },
  { voucherNo: 'JY-2026-0106', borrower: '程亦白', department: '政策法规科', archiveCode: 'WS-2020-0233', archiveTitle: '2020年行政执法案卷评查材料', category: '文书档案', borrowDate: '2026-10-12', dueDate: '2026-10-26', returnDate: null, status: 'borrowing', purpose: '执法规范性审查', keeper: '陈景行' },
  { voucherNo: 'JY-2026-0107', borrower: '韩梅', department: '财务科', archiveCode: 'KJ-2019-0771', archiveTitle: '2019年度总账与明细账（十二本）', category: '会计档案', borrowDate: '2026-08-30', dueDate: '2026-09-13', returnDate: null, status: 'overdue', purpose: '巡视整改对账', keeper: '林晚照' },
  { voucherNo: 'JY-2026-0108', borrower: '罗启明', department: '后勤保障科', archiveCode: 'WS-2017-0064', archiveTitle: '2017年办公楼修缮工程合同及验收单', category: '文书档案', borrowDate: '2026-09-10', dueDate: '2026-09-24', returnDate: '2026-09-23', status: 'returned', purpose: '维修预算编制', keeper: '周慕云' },
  { voucherNo: 'JY-2026-0109', borrower: '高翔', department: '信息技术科', archiveCode: 'KJ-2023-0099', archiveTitle: '档案数字化外包项目验收报告及光盘', category: '科技档案', borrowDate: '2026-10-09', dueDate: '2026-10-23', returnDate: null, status: 'borrowing', purpose: '数字化质量抽检', keeper: '陈景行' },
  { voucherNo: 'JY-2026-0110', borrower: '唐雨桐', department: '人事科', archiveCode: 'RS-2005-0210', archiveTitle: '2005年事业单位岗位聘用名册', category: '人事档案', borrowDate: '2026-09-05', dueDate: '2026-09-19', returnDate: '2026-09-18', status: 'returned', purpose: '职称评审佐证', keeper: '周慕云' },
  { voucherNo: 'JY-2026-0111', borrower: '冯远', department: '办公室', archiveCode: 'WS-2022-0301', archiveTitle: '2022年党组民主生活会材料汇编', category: '文书档案', borrowDate: '2026-10-15', dueDate: '2026-10-29', returnDate: null, status: 'borrowing', purpose: '年度总结参考', keeper: '周慕云' },
  { voucherNo: 'JY-2026-0112', borrower: '董洁', department: '宣传科', archiveCode: 'SX-2021-0018', archiveTitle: '红色档案主题宣传片素材母带', category: '声像档案', borrowDate: '2026-08-12', dueDate: '2026-08-26', returnDate: null, status: 'overdue', purpose: '宣传片剪辑', keeper: '林晚照' },
  { voucherNo: 'JY-2026-0113', borrower: '萧山河', department: '政策法规科', archiveCode: 'WS-2016-0455', archiveTitle: '2016年行政复议决定书汇编', category: '文书档案', borrowDate: '2026-09-22', dueDate: '2026-10-06', returnDate: '2026-10-05', status: 'returned', purpose: '复议案件复盘', keeper: '陈景行' },
  { voucherNo: 'JY-2026-0114', borrower: '田甜', department: '财务科', archiveCode: 'KJ-2024-0112', archiveTitle: '2024年部门预算批复及明细表', category: '会计档案', borrowDate: '2026-10-18', dueDate: '2026-11-01', returnDate: null, status: 'borrowing', purpose: '预算执行分析', keeper: '林晚照' },
  { voucherNo: 'JY-2026-0115', borrower: '袁立群', department: '工程技术科', archiveCode: 'KJ-2020-0288', archiveTitle: '地下管网测绘成果图（GIS 数据）', category: '科技档案', borrowDate: '2026-09-14', dueDate: '2026-09-28', returnDate: '2026-09-27', status: 'returned', purpose: '管网改造设计', keeper: '陈景行' },
  { voucherNo: 'JY-2026-0116', borrower: '邓文博', department: '人事科', archiveCode: 'RS-2012-0134', archiveTitle: '2012年公务员录用考试录用审批材料', category: '人事档案', borrowDate: '2026-10-07', dueDate: '2026-10-21', returnDate: null, status: 'borrowing', purpose: '干部档案专项审核', keeper: '周慕云' },
  { voucherNo: 'JY-2026-0117', borrower: '许晴', department: '办公室', archiveCode: 'WS-2023-0077', archiveTitle: '2023年档案工作年度报告及上级批复', category: '文书档案', borrowDate: '2026-10-20', dueDate: '2026-11-03', returnDate: null, status: 'borrowing', purpose: '迎检材料准备', keeper: '周慕云' },
  { voucherNo: 'JY-2026-0118', borrower: '傅明', department: '后勤保障科', archiveCode: 'KJ-2018-0520', archiveTitle: '2018年公务用车采购凭证册', category: '会计档案', borrowDate: '2026-08-05', dueDate: '2026-08-19', returnDate: '2026-08-18', status: 'returned', purpose: '公车改革核查', keeper: '林晚照' },
  { voucherNo: 'JY-2026-0119', borrower: '沈佳宜', department: '宣传科', archiveCode: 'SX-2022-0066', archiveTitle: '馆藏珍贵档案数字化展览VR素材', category: '声像档案', borrowDate: '2026-10-11', dueDate: '2026-10-25', returnDate: null, status: 'borrowing', purpose: '线上展厅开发', keeper: '林晚照' },
  { voucherNo: 'JY-2026-0120', borrower: '曾宪达', department: '政策法规科', archiveCode: 'WS-2019-0198', archiveTitle: '2019年合同合法性审查台账', category: '文书档案', borrowDate: '2026-09-01', dueDate: '2026-09-15', returnDate: '2026-09-14', status: 'returned', purpose: '合同模板修订', keeper: '陈景行' },
  { voucherNo: 'JY-2026-0121', borrower: '彭蕾', department: '财务科', archiveCode: 'KJ-2023-0445', archiveTitle: '2023年专项资金决算报表', category: '会计档案', borrowDate: '2026-09-25', dueDate: '2026-10-09', returnDate: null, status: 'overdue', purpose: '绩效评价', keeper: '林晚照' },
  { voucherNo: 'JY-2026-0122', borrower: '吕洞宾', department: '信息技术科', archiveCode: 'KJ-2024-0033', archiveTitle: '档案管理系统等保测评报告', category: '科技档案', borrowDate: '2026-10-16', dueDate: '2026-10-30', returnDate: null, status: 'borrowing', purpose: '等保整改', keeper: '陈景行' },
  { voucherNo: 'JY-2026-0123', borrower: '苏蔓', department: '人事科', archiveCode: 'RS-2008-0057', archiveTitle: '2008年专业技术职务任职资格评审表', category: '人事档案', borrowDate: '2026-09-12', dueDate: '2026-09-26', returnDate: '2026-09-25', status: 'returned', purpose: '退休待遇核算', keeper: '周慕云' },
  { voucherNo: 'JY-2026-0124', borrower: '卢俊', department: '工程技术科', archiveCode: 'WS-2021-0129', archiveTitle: '2021年档案库房恒温恒湿改造资料', category: '文书档案', borrowDate: '2026-10-22', dueDate: '2026-11-05', returnDate: null, status: 'borrowing', purpose: '库房环境评估', keeper: '陈景行' },
];

export type SortKey =
  | 'voucherNo'
  | 'borrower'
  | 'archiveCode'
  | 'archiveTitle'
  | 'borrowDate'
  | 'dueDate'
  | 'status';

export type SortDirection = 'asc' | 'desc';

export interface QueryState {
  keyword: string;
  status: VoucherStatus | 'all';
  sortKey: SortKey;
  sortDirection: SortDirection;
}

export const DEFAULT_QUERY: QueryState = {
  keyword: '',
  status: 'all',
  sortKey: 'voucherNo',
  sortDirection: 'asc',
};

/** 关键词命中凭证号 / 借阅人 / 部门 / 档案号 / 档案名称 / 用途。 */
export function matchesKeyword(record: VoucherRecord, keyword: string): boolean {
  const kw = keyword.trim().toLowerCase();
  if (!kw) return true;
  const haystack = [
    record.voucherNo,
    record.borrower,
    record.department,
    record.archiveCode,
    record.archiveTitle,
    record.category,
    record.purpose,
    record.keeper,
  ]
    .join(' ')
    .toLowerCase();
  return haystack.includes(kw);
}

const STATUS_RANK: Record<VoucherStatus, number> = { borrowing: 1, returned: 0, overdue: 2 };

/** 查询 + 状态过滤 + 排序的纯函数，便于单测与前端复用。 */
export function queryVouchers(records: readonly VoucherRecord[], state: QueryState): VoucherRecord[] {
  const filtered = records.filter(
    (r) => matchesKeyword(r, state.keyword) && (state.status === 'all' || r.status === state.status),
  );
  const dir = state.sortDirection === 'asc' ? 1 : -1;
  return [...filtered].sort((a, b) => {
    let cmp = 0;
    if (state.sortKey === 'status') {
      cmp = STATUS_RANK[a.status] - STATUS_RANK[b.status];
    } else {
      const av = a[state.sortKey];
      const bv = b[state.sortKey];
      cmp = typeof av === 'string' && typeof bv === 'string' ? av.localeCompare(bv, 'zh-Hans-CN') : 0;
    }
    if (cmp === 0) {
      // 稳定的次级排序：凭证号
      cmp = a.voucherNo.localeCompare(b.voucherNo);
    }
    return cmp * dir;
  });
}
