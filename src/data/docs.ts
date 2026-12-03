/**
 * 说明站的页面数据：10 个文档页，左侧导航按分组组织。
 * home（工坊总览）与 equipment（设备管理）是两个带真实交互的示例页，
 * 其余页面由通用 DocPageView 渲染结构化内容。
 */

export interface DocBlock {
  type: 'p' | 'list' | 'steps' | 'table' | 'callout';
  text?: string;
  items?: string[];
  head?: string[];
  rows?: string[][];
  tone?: 'tip' | 'warn' | 'note';
  title?: string;
}

export interface DocSection {
  id: string;
  heading: string;
  blocks: DocBlock[];
}

export interface DocPage {
  id: string;
  title: string;
  group: string;
  icon: string;
  summary: string;
  updated: string;
  aliases: string[];
  sections: DocSection[];
}

export const NAV_GROUPS: Array<{ group: string; pageIds: string[] }> = [
  { group: '概览', pageIds: ['home'] },
  { group: '入门', pageIds: ['start'] },
  { group: '规范', pageIds: ['safety', 'equipment'] },
  { group: '流程', pageIds: ['workflow', 'materials'] },
  { group: '服务', pageIds: ['courses', 'maintenance'] },
  { group: '支持', pageIds: ['faq', 'contact'] },
];

export const HOME_SCHEDULE: Array<{
  id: string;
  time: string;
  title: string;
  location: string;
  owner: string;
}> = [
  { id: 'sch-1', time: '09:00–10:30', title: '胡桃木餐桌半成品打磨', location: 'A 区 · 3 号工位', owner: '林师傅' },
  { id: 'sch-2', time: '10:45–12:00', title: '带锯安全操作公开课', location: 'B 区 · 设备演示台', owner: '周安全员' },
  { id: 'sch-3', time: '14:00–16:00', title: '榫卯结构进阶练习', location: 'C 区 · 传统木工间', owner: '陈老师' },
  { id: 'sch-4', time: '16:30–17:30', title: '今日设备巡检与台账更新', location: '全车间', owner: '设备组' },
];

export const DOC_PAGES: Record<string, DocPage> = {
  home: {
    id: 'home',
    title: '工坊总览',
    group: '概览',
    icon: '🏠',
    summary: '匠造工坊的日常入口：今日排程、演示控制台与全部文档导航。',
    updated: '2026-12-01',
    aliases: ['首页', '主页', 'home', 'dashboard', '总览', '工作台'],
    sections: [
      {
        id: 'schedule',
        heading: '今日排程',
        blocks: [
          { type: 'p', text: '这里列出今天四个时段的工坊安排。用命令面板执行「把今日排程全部标为已读」，或直接点击每条排程前的圆点，阅读状态会立刻更新。' },
        ],
      },
      {
        id: 'demo',
        heading: '命令面板验收台',
        blocks: [
          { type: 'p', text: '本页内置了命令面板的专项演示：慢结果迟到的竞态、目录故障样例、以及一对同名但动作不同的「导出手册」命令。也可以随时按 ⌘K / Ctrl+K 打开面板。' },
        ],
      },
      {
        id: 'sitemap',
        heading: '文档导航',
        blocks: [
          { type: 'p', text: '说明站共 10 个页面、6 个分组。不想翻导航时，在命令面板输入页面标题里的一两个字（例如「安全」「材料」），回车即可直达。' },
        ],
      },
    ],
  },

  start: {
    id: 'start',
    title: '快速上手',
    group: '入门',
    icon: '🌱',
    summary: '第一次来工坊？十分钟完成注册、安全交底与工位领用。',
    updated: '2026-11-28',
    aliases: ['入门', '新手', '开始', 'getting started', 'onboarding', '注册'],
    sections: [
      {
        id: 'steps',
        heading: '四步开始',
        blocks: [
          {
            type: 'steps',
            items: [
              '在线预约或到前台登记，领取会员工牌与储物柜钥匙。',
              '完成《安全规范》页的入厂安全交底并签到，未签到不得操作动力设备。',
              '在前台领取基础工具包，或通过「共享工具借用」目录命令预约专业工具。',
              '选择一门体验课程，或在开放工位自行练习，师傅会在巡场时提供指导。',
            ],
          },
        ],
      },
      {
        id: 'first-day',
        heading: '第一天带什么',
        blocks: [
          {
            type: 'list',
            items: [
              '长袖工作服、包脚防滑鞋；长发需束起，不佩戴悬垂饰品。',
              '自己的水杯与防护眼镜（工坊也提供公用防护用品）。',
              '如需自带木料，请提前在《材料清单》页核对可加工尺寸与含水率。',
            ],
          },
        ],
      },
      {
        id: 'palette-tip',
        heading: '更快的方式：命令面板',
        blocks: [
          {
            type: 'callout',
            tone: 'tip',
            title: '记住一两个字就够了',
            text: '按 ⌘K（macOS）或 Ctrl+K（Windows）打开命令面板，输入「预约」「值班」「导出」等片段或英文别称（如 palette、schedule），用 ↑↓ 选择、回车执行，Esc 关闭。所有页面共用同一个面板。',
          },
        ],
      },
    ],
  },

  safety: {
    id: 'safety',
    title: '安全规范',
    group: '规范',
    icon: '🦺',
    summary: '入厂安全红线、防护用品要求与应急处置流程。',
    updated: '2026-11-20',
    aliases: ['安全', '规范', 'safety', '应急', '防护', '急救', '红线'],
    sections: [
      {
        id: 'redlines',
        heading: '六条安全红线',
        blocks: [
          {
            type: 'list',
            items: [
              '未经安全交底与设备授权，不得操作任何动力设备。',
              '设备运转时严禁移除防护罩、严禁戴手套操作旋转机械。',
              '打磨、切割、喷漆区域必须佩戴对应防护装备并开启除尘。',
              '酒后、服药后或明显疲劳时不得进入作业区。',
              '发现异响、异味、漏电立即按下急停并通知设备组。',
              '离场前关闭设备电源、清理木屑、确认火源熄灭。',
            ],
          },
        ],
      },
      {
        id: 'ppe',
        heading: '防护用品对照',
        blocks: [
          {
            type: 'table',
            head: ['作业类型', '必备防护', '存放位置'],
            rows: [
              ['锯切 / 刨削', '护目镜、防噪耳塞、防尘口罩', 'B 区防护柜 1 层'],
              ['打磨 / 雕刻', '护目镜、防尘口罩、防滑手套（仅手工）', 'A 区防护柜 2 层'],
              ['涂装 / 上油', '防毒半面罩、丁腈手套、通风开启', 'D 区喷漆房'],
              ['焊接 / 金属', '焊接面罩、阻燃围裙、绝缘手套', 'E 区金属工位'],
            ],
          },
        ],
      },
      {
        id: 'emergency',
        heading: '应急处置',
        blocks: [
          {
            type: 'callout',
            tone: 'warn',
            title: '紧急电话',
            text: '工坊前台 / 安全员：0571-8888-0119（内线 8119）；急救 120；火警 119。急救箱位于 A 区入口与 B 区设备台旁，AED 位于前台右侧。',
          },
          { type: 'p', text: '发生割伤时先停止作业、按压止血并到前台急救箱处理；较深伤口由安全员陪同前往最近的社区医院（步行 6 分钟）。' },
        ],
      },
    ],
  },

  equipment: {
    id: 'equipment',
    title: '设备管理',
    group: '规范',
    icon: '🛠️',
    summary: '设备台账、状态筛选、巡检清单与巡检日志。',
    updated: '2026-12-03',
    aliases: ['设备', '机器', 'equipment', '巡检', '台账', '带锯', '压刨', '维修状态'],
    sections: [
      {
        id: 'ledger',
        heading: '设备台账',
        blocks: [
          { type: 'p', text: '下表是车间在用设备台账。可以用页面上的筛选按钮按状态过滤，也可以在命令面板里执行「设备列表：只看可用设备」，筛选状态会同步到这里。' },
        ],
      },
      {
        id: 'inspection',
        heading: '巡检清单',
        blocks: [
          { type: 'p', text: '每次巡检按清单逐项核对。通过命令面板执行「开始一轮设备巡检」，页面会播放巡检进度并写入日志；完成后会收到回执。' },
        ],
      },
      {
        id: 'maintenance-rule',
        heading: '保养周期',
        blocks: [
          {
            type: 'table',
            head: ['设备', '日常保养', '专业保养'],
            rows: [
              ['台锯 / 带锯', '每班清洁台面与锯路', '每 200 小时校准皮带与导板'],
              ['压刨 / 平刨', '每班清理刨屑、检查刀片', '每 150 小时磨刀与润滑'],
              ['砂光机', '每班检查砂带磨损', '每 300 小时更换轴承'],
              ['除尘系统', '每日清灰桶', '每月检查风管与压差'],
            ],
          },
        ],
      },
    ],
  },

  workflow: {
    id: 'workflow',
    title: '作业流程',
    group: '流程',
    icon: '📋',
    summary: '从领料、设计到交付的标准作业流程与验收要点。',
    updated: '2026-11-15',
    aliases: ['流程', '工序', 'workflow', '作业', '交付', '验收', '工单'],
    sections: [
      {
        id: 'pipeline',
        heading: '标准流程五步',
        blocks: [
          {
            type: 'steps',
            items: [
              '需求确认：与师傅确认图纸、尺寸、木材与工期，填写作业单。',
              '领料备料：按《材料清单》核对木料，预留 3–5% 加工余量。',
              '下料粗加工：完成开料、平压刨，标注工件编号与方向。',
              '精细加工与组装：榫卯、打磨、试装，关键尺寸由师傅复核。',
              '表面处理与交付：打磨至目标目数，涂装养护，验收签字。',
            ],
          },
        ],
      },
      {
        id: 'quality',
        heading: '验收要点',
        blocks: [
          {
            type: 'list',
            items: [
              '尺寸偏差：长宽 ≤ ±1 mm，对角线差 ≤ 2 mm。',
              '表面：无明显刀痕、毛刺、呛茬；打磨目数符合约定。',
              '结构：拼缝严密，榫卯无松动，五金开合顺畅。',
              '涂装：流挂、颗粒、漏涂为零；养护时间不足不交付。',
            ],
          },
        ],
      },
      {
        id: 'orders',
        heading: '工单与进度',
        blocks: [
          { type: 'p', text: '作业单编号格式为 GSB-WO-年月-序号。在命令面板输入「工单」或「同步目录索引」可以看到目录侧的工单同步入口（模拟）。' },
        ],
      },
    ],
  },

  materials: {
    id: 'materials',
    title: '材料清单',
    group: '流程',
    icon: '🪵',
    summary: '常用木料、辅料规格、库存与领用规则。',
    updated: '2026-12-02',
    aliases: ['材料', '木料', '木材', '库存', 'materials', '采购', '板材', '胡桃木', '榉木'],
    sections: [
      {
        id: 'wood',
        heading: '常用木料',
        blocks: [
          {
            type: 'table',
            head: ['材料', '规格（厚×宽×长）', '库存', '适用场景'],
            rows: [
              ['黑胡桃木', '26 × 150 × 1200 mm', '18 根', '桌面、家具饰面'],
              ['欧洲榉木', '30 × 200 × 1500 mm', '26 根', '椅架、工具柄'],
              ['白蜡木', '24 × 180 × 1800 mm', '12 根', '桌腿、弯曲件'],
              ['桦木多层板', '18 × 1220 × 2440 mm', '9 张', '柜体、背板'],
              ['松木指接板', '20 × 600 × 2400 mm', '15 张', '置物架、练习件'],
            ],
          },
        ],
      },
      {
        id: 'supplies',
        heading: '辅料与耗材',
        blocks: [
          {
            type: 'list',
            items: [
              '砂纸：80 / 120 / 240 / 400 / 800 目，A 区耗材架按目数分格。',
              '胶粘剂：木工白胶（D3）、环氧树脂、瞬间胶，开封后标注日期。',
              '涂装：木蜡油、水性清漆、蜂蜡，喷漆房领用登记。',
              '五金：螺丝、螺母、导轨、铰链按规格在前台五金柜自取并登记。',
            ],
          },
        ],
      },
      {
        id: 'rules',
        heading: '领用规则',
        blocks: [
          {
            type: 'callout',
            tone: 'note',
            title: '先登记，后下料',
            text: '木料按实际下料长度登记，余料超过 30 cm 请放回余料架并标签标注树种与尺寸。库存低于安全线时，设备组会在每周三集中补货；也可以用命令面板里的「材料供应商库存查询」目录命令发起查询（模拟）。',
          },
        ],
      },
    ],
  },

  courses: {
    id: 'courses',
    title: '预约与课程',
    group: '服务',
    icon: '🎓',
    summary: '体验课、系统课与工位预约方式。',
    updated: '2026-11-25',
    aliases: ['课程', '预约', '报名', 'courses', '培训', '体验课', '导师', '工位'],
    sections: [
      {
        id: 'catalog',
        heading: '近期课程',
        blocks: [
          {
            type: 'table',
            head: ['课程', '时长', '适合人群', '时间'],
            rows: [
              ['木作体验：小勺与砧板', '3 小时', '零基础', '周六 14:00'],
              ['榫卯基础：格肩榫', '6 小时', '完成入门课', '周日 09:30'],
              ['带锯与台锯授权课', '4 小时', '会员 + 安全交底', '周三 19:00'],
              ['家具设计与识图', '8 小时', '有基础者', '隔周周六'],
            ],
          },
        ],
      },
      {
        id: 'booking',
        heading: '工位与设备预约',
        blocks: [
          {
            type: 'steps',
            items: [
              '在前台小程序或服务台选择工位与时段，会员可提前 7 天预约。',
              '动力设备工位需持有对应设备授权，未授权可先报授权课。',
              '预约开始前 15 分钟未到场，工位自动释放给排队会员。',
              '取消请提前 2 小时；累计 3 次爽约暂停预约权限 30 天。',
            ],
          },
        ],
      },
      {
        id: 'mentor',
        heading: '导师辅导',
        blocks: [
          { type: 'p', text: '陈老师（传统榫卯）、林师傅（家具制作）、周安全员（设备安全）每周巡场。需要一对一辅导可在命令面板搜索「导师」，使用目录中的「预约工坊导师」条目提交申请（模拟目录动作）。' },
        ],
      },
    ],
  },

  maintenance: {
    id: 'maintenance',
    title: '维修与保养',
    group: '服务',
    icon: '🔧',
    summary: '会员工具维修、设备报修与保养日历。',
    updated: '2026-11-18',
    aliases: ['维修', '保养', '报修', 'maintenance', '工具', '坏了', '售后'],
    sections: [
      {
        id: 'tool-repair',
        heading: '会员工具维修',
        blocks: [
          {
            type: 'list',
            items: [
              '手工工具（凿子、刨子、锯）免费基础打磨与调修，3 个工作日取。',
              '电动工具按故障报价，会员享工时 8 折；维修期间可借用备用工具。',
              '报修请带工具到前台填写维修单，或在命令面板搜索「维修手册」查看目录中的第三方设备手册。',
            ],
          },
        ],
      },
      {
        id: 'report',
        heading: '设备报修流程',
        blocks: [
          {
            type: 'steps',
            items: [
              '发现设备异常立即停机、断电并悬挂「故障停用」牌。',
              '在《设备管理》页核对设备编号，向前台或设备组报修。',
              '设备组 2 小时内响应，一般故障当天修复，需配件时告知预计时间。',
              '修复后试运行并在巡检日志记录，摘除停用牌后方可使用。',
            ],
          },
        ],
      },
      {
        id: 'calendar',
        heading: '保养日历',
        blocks: [
          { type: 'p', text: '每月第一周周一进行除尘系统深度清灰；每月第二周进行压刨 / 平刨刀片检查；每季度校准台锯与带锯。保养日部分设备暂停开放，具体以《设备管理》页台账状态为准。' },
        ],
      },
    ],
  },

  faq: {
    id: 'faq',
    title: '常见问题',
    group: '支持',
    icon: '❓',
    summary: '会员最常问的问题：开放时间、收费、带料与安全。',
    updated: '2026-11-10',
    aliases: ['faq', '问答', '常见问题', '帮助', 'questions', '营业时间', '收费'],
    sections: [
      {
        id: 'hours',
        heading: '开放时间与收费',
        blocks: [
          {
            type: 'list',
            items: [
              '开放时间：周二至周日 09:00–21:00，周一闭馆保养（节假日另行通知）。',
              '会员月卡 ¥399，含 20 小时工位时长与基础工具使用；次卡 ¥60 / 3 小时。',
              '体验课 ¥199 起，含材料与成品带走；青少年寒暑假班另见课程页。',
            ],
          },
        ],
      },
      {
        id: 'materials-faq',
        heading: '可以自带木料吗',
        blocks: [
          { type: 'p', text: '可以。自带木料需为干燥实木板或正规板材，含水率建议 8–12%，单块尺寸不超过设备加工上限（台锯最大切高 80 mm、压刨最大刨宽 300 mm）。未经干燥或带钉、带金属杂物的木料禁止上机。' },
        ],
      },
      {
        id: 'palette-faq',
        heading: '命令面板怎么用',
        blocks: [
          {
            type: 'callout',
            tone: 'tip',
            title: '⌘K 一键直达',
            text: '任意页面按 ⌘K / Ctrl+K 打开面板；输入命令标题的一两个字、别称（如 export、dark）或描述里的词即可搜索。↑↓ 移动高亮，回车执行，Esc 先清空输入再关闭。输入为空时顶部是「最近执行」。',
          },
        ],
      },
    ],
  },

  contact: {
    id: 'contact',
    title: '联系我们',
    group: '支持',
    icon: '📮',
    summary: '地址、交通、联系方式与合作渠道。',
    updated: '2026-11-05',
    aliases: ['联系', '地址', '电话', 'contact', '位置', '交通', '微信', '合作'],
    sections: [
      {
        id: 'reach',
        heading: '联系方式',
        blocks: [
          {
            type: 'table',
            head: ['渠道', '信息', '服务时间'],
            rows: [
              ['前台电话', '0571-8888-0119', '周二至周日 09:00–21:00'],
              ['安全应急', '0571-8888-0119 转 8119', '开放时段内'],
              ['微信公众号', '匠造工坊 WoodCraft', '留言 24 小时内回复'],
              ['邮箱', 'hello@woodcraft.example', '工作日 48 小时内'],
            ],
          },
        ],
      },
      {
        id: 'visit',
        heading: '地址与交通',
        blocks: [
          { type: 'p', text: '杭州市西湖区木匠街 18 号，匠造文创园 3 号楼 1 层。地铁 2 号线「木工桥」站 B 口步行 400 米；园区内有免费自行车位，汽车可停文创园地下停车场（凭会员码减免 2 小时）。' },
        ],
      },
      {
        id: 'partners',
        heading: '社区与合作',
        blocks: [
          { type: 'p', text: '我们与「匠造社区目录」互通课程、工具借用与材料供应商信息——在命令面板里搜索目录分组的命令即可看到模拟目录返回的条目与出处。企业团建、学校研学与品牌合作请邮件联系。' },
        ],
      },
    ],
  },
};

export const PAGE_LIST: DocPage[] = NAV_GROUPS.flatMap((g) => g.pageIds.map((id) => DOC_PAGES[id]));

export function getPageSections(pageId: string): Array<{ id: string; title: string }> {
  const page = DOC_PAGES[pageId];
  return page ? page.sections.map((s) => ({ id: s.id, title: s.heading })) : [];
}

export function pageTitle(pageId: string): string {
  return DOC_PAGES[pageId]?.title ?? pageId;
}
