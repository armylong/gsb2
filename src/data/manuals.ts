import type { Manual, TocNode, FixedRule } from '../types'

/** 构造一张普通短页 */
function page(id: string, title: string, summary?: string): TocNode {
  return { id, kind: 'page', title, summary }
}

/** 构造一张规则固定页（开篇 / 紧急联络 / 固定分隔页） */
function fixedPage(id: string, title: string, rule: FixedRule, summary?: string): TocNode {
  return { id, kind: 'page', title, summary, fixed: rule }
}

/** 构造一个章 */
function chapter(id: string, title: string, children: TocNode[]): TocNode {
  return { id, kind: 'chapter', title, children }
}

const openingRuleM1: FixedRule = {
  ruleId: 'rule-opening-m1',
  kind: 'opening',
  name: '开篇固定页规则',
  description:
    '「开篇 · 欢迎来到工坊」是手册的开篇固定页，必须始终排在全书第一位：它本身不可移动，也不允许任何页面插到它之前。',
}

const emergencyRuleM1: FixedRule = {
  ruleId: 'rule-emergency-m1',
  kind: 'emergency',
  name: '紧急联络固定页规则',
  description:
    '「紧急联络与疏散路线」是结尾固定页，必须始终排在全书最后，确保每次发布时读者最后看到的都是联络与疏散信息；任何页面都不能放到它后面。',
}

const dividerRuleM1Fd1: FixedRule = {
  ruleId: 'rule-divider-m1-fd1',
  kind: 'divider',
  name: '固定分隔页规则',
  description:
    '「固定分隔页：安全红线十条」是夹在第一章里的固定分隔页，位置不可移动。它把本章划成两个内容区：分隔页之前是「开放时间 / 着装防护」，之后是「登记流程 / 设备认知 / 离场检查」。两个区的页面不能互相跨越这张分隔页。',
}

const openingRuleM2: FixedRule = {
  ruleId: 'rule-opening-m2',
  kind: 'opening',
  name: '开篇固定页规则',
  description:
    '「卷首语 · 社团工坊章程」是手册的开篇固定页，必须始终排在全书第一位：它本身不可移动，也不允许任何页面插到它之前。',
}

const emergencyRuleM2: FixedRule = {
  ruleId: 'rule-emergency-m2',
  kind: 'emergency',
  name: '紧急联络固定页规则',
  description:
    '「24 小时紧急电话」是结尾固定页，必须始终排在全书最后；任何页面都不能越过它放到手册末尾之后。',
}

const dividerRuleM2Fd1: FixedRule = {
  ruleId: 'rule-divider-m2-fd1',
  kind: 'divider',
  name: '固定分隔页规则',
  description:
    '「固定分隔页：责任分工表」是第一章里的固定分隔页，位置不可移动。它之前是「报名 / 预约」，之后是「值班签到 / 预算物料」，两侧页面不能互相跨越。',
}

const dividerRuleM2Fd2: FixedRule = {
  ruleId: 'rule-divider-m2-fd2',
  kind: 'divider',
  name: '固定分隔页规则',
  description:
    '「固定分隔页：事故处置流程」是第二章里的固定分隔页，位置不可移动。它之前是「消防器材 / 灭火器」，之后是「受伤应急 / 事件上报」，两侧页面不能互相跨越。',
}

/** 手册一：校内工坊安全指引（基础版）—— 含 3 层章节、2 张章内固定分隔页规则位 */
const manualSafety: Manual = {
  id: 'm1-safety',
  name: '工坊安全指引 · 基础版',
  tagline: '面向新生的入场、设备与实操安全手册',
  defaultExpanded: ['m1-c1', 'm1-c1-1', 'm1-c2', 'm1-c2-1', 'm1-c2-2'],
  tree: [
    fixedPage(
      'm1-opening',
      '开篇 · 欢迎来到工坊',
      openingRuleM1,
      '工坊定位、开放理念与本手册的使用方法。',
    ),
    chapter('m1-c1', '第一章 入场与基本规范', [
      page('m1-p1', '工坊开放时间与预约', '工作日 / 周末开放时段，以及工位预约入口。'),
      page('m1-p2', '着装与个人防护', '长裤、包头鞋、护目镜与长发约束要求。'),
      fixedPage('m1-fd1', '固定分隔页：安全红线十条', dividerRuleM1Fd1, '十条不可协商的安全红线，发布时作为章内分隔。'),
      page('m1-p3', '入场登记流程', '签到、安全承诺签署与访客陪同规则。'),
      chapter('m1-c1-1', '1.1 设备认知', [
        page('m1-p4', '常见机床一览', '车床、铣床、砂带机等设备的用途与标识。'),
        page('m1-p5', '急停按钮位置', '各区域急停按钮的位置与使用时机。'),
      ]),
      page('m1-p6', '离场检查清单', '断电、清场、工具归位与登记的逐项清单。'),
    ]),
    chapter('m1-c2', '第二章 实操项目', [
      chapter('m1-c2-1', '2.1 木工区', [
        page('m1-p7', '锯床安全操作', '推料姿势、夹具使用与锯条更换规范。'),
        chapter('m1-c2-1-1', '2.1.1 切割与打磨', [
          page('m1-p8', '推料与夹具使用', '短料必须使用推料杆，禁止徒手靠近锯条。'),
          page('m1-p8b', '打磨防尘与木屑清理', '除尘设备开启顺序与木屑清理周期。'),
        ]),
      ]),
      chapter('m1-c2-2', '2.2 电子焊台区', [
        page('m1-p9', '烙铁使用规范', '温度设定、架放位置与烫伤应急。'),
        page('m1-p10', '焊烟通风与防护', '排烟臂对位、口罩佩戴与通风检查。'),
      ]),
      page('m1-p11', '项目验收与离场', '作品验收标准、工具归还与工位拍照留档。'),
    ]),
    fixedPage(
      'm1-emergency',
      '紧急联络与疏散路线',
      emergencyRuleM1,
      '值班电话、校医院电话、集合点与疏散路线图。',
    ),
  ],
}

/** 手册二：社团工坊活动手册（进阶版）—— 不同结构，含两张章内分隔页 */
const manualClub: Manual = {
  id: 'm2-club',
  name: '社团工坊活动手册 · 进阶版',
  tagline: '社团组织活动、安全处置与成果归档流程',
  defaultExpanded: ['m2-c1', 'm2-c1-1', 'm2-c2', 'm2-c3'],
  tree: [
    fixedPage(
      'm2-opening',
      '卷首语 · 社团工坊章程',
      openingRuleM2,
      '社团工坊的宗旨、成员权利与义务。',
    ),
    chapter('m2-c1', '一、活动组织', [
      page('m2-p1', '活动报名流程', '报名表字段、人数上限与候补规则。'),
      page('m2-p2', '场地预约规则', '提前天数、审批链路与场地容量。'),
      fixedPage('m2-fd1', '固定分隔页：责任分工表', dividerRuleM2Fd1, '活动负责人、安全员与物料员的分工边界。'),
      page('m2-p3', '值班与签到', '值班表、签到二维码与迟到处理。'),
      chapter('m2-c1-1', '1.1 预算与物料', [
        page('m2-p4', '物料申领流程', '申领单填写、导师审批与领取时间。'),
        chapter('m2-c1-1-1', '1.1.1 耗材台账', [
          page('m2-p5', '台账填写规范', '入库 / 出库记录与单价登记要求。'),
          page('m2-p6', '库存盘点周期', '月度盘点、损耗登记与补货阈值。'),
        ]),
      ]),
    ]),
    chapter('m2-c2', '二、活动安全', [
      page('m2-p7', '消防器材位置', '灭火器、消火栓与急救箱分布图。'),
      page('m2-p8', '灭火器使用四步', '提、拔、握、压与上风站位。'),
      fixedPage('m2-fd2', '固定分隔页：事故处置流程', dividerRuleM2Fd2, '事故分级、现场处置与上报时限。'),
      page('m2-p9', '受伤应急步骤', '断屑、烫伤、触电的首处置与送医流程。'),
      page('m2-p10', '事件上报模板', '时间线、 witness 与照片的上报模板。'),
    ]),
    chapter('m2-c3', '三、成果与归档', [
      page('m2-p11', '作品拍照规范', '白底、角度、尺寸与命名规则。'),
      page('m2-p12', '文档与源码归档', '仓库目录、README 要求与归档分支。'),
    ]),
    fixedPage(
      'm2-emergency',
      '24 小时紧急电话',
      emergencyRuleM2,
      '保卫处、校医院与社团指导老师的 24 小时电话。',
    ),
  ],
}

export const BUILTIN_MANUALS: Manual[] = [manualSafety, manualClub]

export function getManual(id: string): Manual {
  const m = BUILTIN_MANUALS.find((x) => x.id === id)
  if (!m) throw new Error(`未知手册 id: ${id}`)
  return m
}
