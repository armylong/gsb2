import type { ServiceDocument, ServiceNotice, FaultRule, DocCategory } from '../types';

/**
 * 虚构的医疗器械售后文档数据（教学/对照工程专用，不对应真实产品）。
 * 六个构建场景共用本文件，保证业务功能与页面内容完全一致。
 */

export const DEVICES = [
  { model: 'PM-9000', name: '多参数监护仪', vendor: '康泰医疗' },
  { model: 'DV-300', name: '便携式彩色超声诊断仪', vendor: '康泰医疗' },
  { model: 'IP-7', name: '智能输液泵', vendor: '康泰医疗' },
  { model: 'EC-120', name: '十二道心电图机', vendor: '康泰医疗' },
] as const;

export const DOCUMENTS: ServiceDocument[] = [
  {
    id: 'DOC-PM9000-UM-204',
    title: 'PM-9000 多参数监护仪 用户手册（V4.2）',
    category: '用户手册',
    deviceModel: 'PM-9000',
    deviceName: '多参数监护仪',
    version: 'V4.2',
    updatedAt: '2026-09-18',
    pages: 128,
    summary: '涵盖开机自检、心电/血氧/血压/体温参数监测、报警阈值设置与日常清洁消毒流程。',
    sections: [
      {
        heading: '1. 开机与自检',
        paragraphs: [
          '连接主机电源与后备电池，长按电源键 3 秒开机。设备进入约 45 秒的自动自检，期间请勿断开传感器。',
          '自检完成后若屏幕出现「SYSTEM SELF-TEST PASSED」，表示主机、按键与存储模块正常。',
        ],
        steps: [
          '确认电源适配器指示灯为绿色常亮',
          '长按电源键直至屏幕点亮',
          '等待自检进度条完成',
          '核对日期时间与院内系统一致',
        ],
        warning: '自检失败时请勿用于临床监测，记录错误码并联系售后工程师。',
      },
      {
        heading: '2. 血氧探头佩戴',
        paragraphs: ['将指夹式血氧探头夹于患者食指，指甲面朝上，探头线缆沿手背方向引出。'],
        steps: ['选择血氧测量通道', '正确佩戴探头并遮光', '等待波形与 SpO₂ 数值稳定', '核对脉搏率与触诊脉搏一致'],
      },
      {
        heading: '3. 日常清洁与消毒',
        paragraphs: ['每次使用后使用 75% 医用酒精湿巾擦拭外壳与线缆，避免液体进入接口。'],
        steps: ['关机并断开电源', '用软布蘸取中性清洁剂擦拭', '传感器按说明书单独消毒', '干燥后归位充电'],
        warning: '禁止使用含氯消毒剂长时间擦拭显示屏，以免涂层损伤。',
      },
    ],
  },
  {
    id: 'DOC-PM9000-RM-117',
    title: 'PM-9000 维修手册：主板与电源模块',
    category: '维修手册',
    deviceModel: 'PM-9000',
    deviceName: '多参数监护仪',
    version: 'V3.0',
    updatedAt: '2026-08-02',
    pages: 216,
    summary: '面向授权工程师的板级维修资料：电源时序、主板接口定义、常见错误码与校准流程。',
    sections: [
      {
        heading: '故障码 E-PWR-01：开机无显示',
        paragraphs: [
          '该故障通常由电源适配器、电池过放或电源板输出异常引起。维修前必须佩戴防静电手环。',
        ],
        steps: [
          '测量适配器输出应为 19V±0.5V',
          '拆除电池后使用适配器直供复测',
          '测量电源板 3.3V/5V/12V 输出轨',
          '若输出轨缺失，更换电源模块 PWR-PM9K-REV2',
          '更换后执行电源校准并写入校准证书',
        ],
        warning: '机内存在大容量储能电容，断电后需等待 5 分钟再操作。',
      },
      {
        heading: '主板更换与固件恢复',
        steps: [
          '备份设备配置与校准参数（服务模式 → 维护 → 导出）',
          '断电并拆除后盖，拔下所有排线并记录位置',
          '更换主板 MB-PM9K-MAIN-V5',
          '通过售后 U 盘执行固件恢复 PM9000_FW_4.2.17',
          '重新导入校准参数并完成整机测试',
        ],
      },
    ],
  },
  {
    id: 'DOC-DV300-QG-063',
    title: 'DV-300 便携超声 快速上手指南',
    category: '快速指南',
    deviceModel: 'DV-300',
    deviceName: '便携式彩色超声诊断仪',
    version: 'V2.8',
    updatedAt: '2026-10-11',
    pages: 24,
    summary: '10 页图文快速指南：探头连接、预设选择、图像冻结与测量、报告导出。',
    sections: [
      {
        heading: '三分钟完成一次腹部检查',
        steps: [
          '插入凸阵探头，开机后选择「腹部」预设',
          '涂抹耦合剂，将探头垂直置于肋缘下',
          '使用轨迹球调整深度与增益',
          '按 Freeze 冻结图像，执行距离/面积测量',
          '连接 WiFi 或 U 盘导出 DICOM 与报告',
        ],
      },
    ],
  },
  {
    id: 'DOC-IP7-UM-088',
    title: 'IP-7 智能输液泵 用户手册',
    category: '用户手册',
    deviceModel: 'IP-7',
    deviceName: '智能输液泵',
    version: 'V5.1',
    updatedAt: '2026-07-25',
    pages: 96,
    summary: '流速/剂量模式设置、气泡与阻塞报警处理、输液历史查询及定期维护要求。',
    sections: [
      {
        heading: '设置输液参数',
        paragraphs: ['IP-7 支持 ml/h 流速模式与 mg/kg/h 剂量模式，切换剂量模式需先选择药物库条目。'],
        steps: [
          '将门夹式泵固定于输液杆',
          '安装专用输液器并排气',
          '选择模式并输入流速或剂量',
          '核对告警限与累计量',
          '按启动键开始输注',
        ],
        warning: '必须使用康泰认证的一次性输液器 SET-IP7-01，否则精度无法保证。',
      },
      {
        heading: '阻塞报警处理',
        steps: ['暂停输注并检查管路是否弯折', '检查针头是否脱出或凝血', '排除阻塞后按消警键', '重新启动并观察 2 分钟'],
      },
    ],
  },
  {
    id: 'DOC-EC120-SB-031',
    title: '服务公告 SB-2026-014：EC-120 打印头批次检查',
    category: '服务公告',
    deviceModel: 'EC-120',
    deviceName: '十二道心电图机',
    version: '公告第 2 版',
    updatedAt: '2026-11-02',
    pages: 6,
    summary: '针对 2025 年第三季度生产的 EC-120 批次，免费检查并更换热敏打印头组件。',
    sections: [
      {
        heading: '涉及范围与识别方法',
        paragraphs: ['序列号区间 EC120-25Q3-0001 至 EC120-25Q3-4820 的设备在公告范围内。序列号可在机身底部标签或「设置 → 关于」中查看。'],
        steps: ['核对机身序列号', '在售后系统登记巡检工单', '工程师上门检测打印浓度', '符合条件者更换打印头 PH-EC120-V3'],
        warning: '请勿在未登记工单的情况下自行拆机，以免影响保修。',
      },
    ],
  },
  {
    id: 'DOC-PM9000-RC-009',
    title: '召回通知 RC-2026-003：PM-9000 可选血氧模组',
    category: '召回通知',
    deviceModel: 'PM-9000',
    deviceName: '多参数监护仪',
    version: '召回第 1 版',
    updatedAt: '2026-05-14',
    pages: 4,
    summary: '部分选配 SpO₂ 模组在极端低温下可能读数漂移，厂商提供免费固件升级与模组检测。',
    sections: [
      {
        heading: '用户行动建议',
        paragraphs: ['请立即联系康泰售后服务热线 400-820-xxxx 登记，工程师将在 5 个工作日内上门完成免费升级。'],
        steps: ['停止将受影响模组用于危重患者监测', '联系售后登记设备序列号', '预约上门升级固件至 4.2.17 以上', '升级后进行血氧模拟器校准'],
      },
    ],
  },
];

export const NOTICES: ServiceNotice[] = [
  {
    id: 'N-2026-1102',
    level: '紧急',
    title: 'EC-120 打印头批次免费检查（SB-2026-014）',
    deviceModel: 'EC-120',
    publishedAt: '2026-11-02',
    body: '2025 年 Q3 批次 EC-120 请尽快登记巡检，详见服务公告 DOC-EC120-SB-031。',
  },
  {
    id: 'N-2026-1018',
    level: '重要',
    title: 'PM-9000 固件 4.2.17 发布',
    deviceModel: 'PM-9000',
    publishedAt: '2026-10-18',
    body: '修复低温环境下血氧读数漂移问题，建议通过售后 U 盘或工程师上门升级。',
  },
  {
    id: 'N-2026-0901',
    level: '常规',
    title: '国庆假期售后值班安排',
    deviceModel: 'ALL',
    publishedAt: '2026-09-01',
    body: '假期期间 400 热线 7×24 小时值守，紧急工单 2 小时响应。',
  },
];

/** 常见故障代码规则（诊断页正常流程使用） */
export const FAULT_RULES: FaultRule[] = [
  {
    code: 'E-PWR-01',
    deviceModel: 'PM-9000',
    symptom: '开机无显示、电源灯不亮',
    severity: '严重',
    likelyCause: '电源适配器或电源模块异常',
    action: '按维修手册 DOC-PM9000-RM-117 第 1 节测量电源轨',
    estimatedMinutes: 40,
  },
  {
    code: 'E-SPO2-07',
    deviceModel: 'PM-9000',
    symptom: '血氧数值波动大或无数值',
    severity: '一般',
    likelyCause: '探头佩戴不当、光路污染或模组老化',
    action: '清洁探头并重新佩戴；仍异常则执行血氧模拟器校准',
    estimatedMinutes: 20,
  },
  {
    code: 'E-OCC-03',
    deviceModel: 'IP-7',
    symptom: '输液泵频繁阻塞报警',
    severity: '严重',
    likelyCause: '管路弯折、针头阻塞或输液器不匹配',
    action: '检查专用输液器安装与管路，参见 DOC-IP7-UM-088',
    estimatedMinutes: 15,
  },
  {
    code: 'E-PRT-12',
    deviceModel: 'EC-120',
    symptom: '心电图打印留白或浓度不均',
    severity: '一般',
    likelyCause: '热敏打印头老化或纸张批次问题',
    action: '对照 SB-2026-014 核查序列号并登记打印头检查',
    estimatedMinutes: 30,
  },
  {
    code: 'E-IMG-05',
    deviceModel: 'DV-300',
    symptom: '超声图像雪花增多',
    severity: '提示',
    likelyCause: '探头线缆接触不良或耦合剂不足',
    action: '重新插拔探头、补充耦合剂并检查线缆外皮',
    estimatedMinutes: 10,
  },
];

/**
 * 刻意构造的畸形文档：sections 缺失。
 * 仅用于「文档渲染异常」可控触发，六个场景行为一致。
 */
export const MALFORMED_DOC = {
  id: 'DOC-FAULT-RENDER',
  title: '【故障演练】结构损坏的文档数据',
  category: '维修手册' as DocCategory,
  deviceModel: 'PM-9000',
  deviceName: '多参数监护仪',
  version: 'fault',
  updatedAt: '2026-12-10',
  pages: 0,
  summary: '该文档缺少 sections 字段，用于触发渲染层异常。',
  // 注意：故意不提供 sections
} as unknown as ServiceDocument;
