import type { Doc } from './types';

/**
 * 两套假培训稿。故意埋入几类问题，便于演示检查能力：
 * - 字号与提纲层级不一致（正文看着像章/小节，提纲里归属相反）
 * - 跳层级、同名标题、缺失正文
 * - 折叠区（附录）与侧栏各自带标题
 */
export const DOCS: Doc[] = [
  {
    id: 'onboarding',
    title: '假稿一 · 新员工入职培训',
    blocks: [
      { id: 'a-p0', kind: 'paragraph', region: 'main', text: '本讲稿用于两周的新员工入职培训，覆盖团队节奏、工具使用与考核安排。' },
      { id: 'a-h1', kind: 'heading', region: 'main', text: '培训目标', fontSize: 24, outlineLevel: 1 },
      { id: 'a-p1', kind: 'paragraph', region: 'main', text: '帮助新员工在两周内熟悉团队节奏与基本工具，结业时能独立完成一轮值班。' },
      { id: 'a-h2', kind: 'heading', region: 'main', text: '课程安排', fontSize: 24, outlineLevel: 1 },
      { id: 'a-p2', kind: 'paragraph', region: 'main', text: '共五个半天，前两天为集中讲授，后三天为分组演练。' },
      { id: 'a-h3', kind: 'heading', region: 'main', text: '第一天：破冰与认识', fontSize: 18, outlineLevel: 2 },
      { id: 'a-p3', kind: 'paragraph', region: 'main', text: '自我介绍、团队地图、导师配对。' },
      { id: 'a-h4', kind: 'heading', region: 'main', text: '签到与考勤', fontSize: 13, outlineLevel: 3 },
      { id: 'a-p4', kind: 'paragraph', region: 'main', text: '每天上午九点前完成线上签到，迟到两次需补交说明。' },
      // 字号像一章，层级却是三级：正文看着唬人，提纲里钻进了小节
      { id: 'a-h5', kind: 'heading', region: 'main', text: '考核说明', fontSize: 26, outlineLevel: 3 },
      { id: 'a-p5', kind: 'paragraph', region: 'main', text: '考核包含笔试与情景演练两部分，各占五十分。' },
      // 字号像小标题，层级却是一级：正文不起眼，提纲里跑成了一章
      { id: 'a-h6', kind: 'heading', region: 'main', text: '结业仪式', fontSize: 14, outlineLevel: 1 },
      { id: 'a-p6', kind: 'paragraph', region: 'main', text: '颁发证书并合影，合影用于内网新闻稿。' },
      { id: 'a-h7', kind: 'heading', region: 'main', text: '注意事项', fontSize: 18, outlineLevel: 2 },
      { id: 'a-p7', kind: 'paragraph', region: 'main', text: '请提前十分钟到场，手机调至静音。' },
      { id: 'a-h8', kind: 'heading', region: 'main', text: '分组演练', fontSize: 18, outlineLevel: 1 },
      { id: 'a-p8', kind: 'paragraph', region: 'main', text: '三人一组轮换角色：客户、客服、观察员。' },
      // 跳层级：上一级是 H1，这里直接 H3
      { id: 'a-h9', kind: 'heading', region: 'main', text: '话术细节', fontSize: 16, outlineLevel: 3 },
      { id: 'a-p9', kind: 'paragraph', region: 'main', text: '先复述客户问题，再给出方案，最后确认客户是否接受。' },
      // 同名标题（第二次出现）
      { id: 'a-h10', kind: 'heading', region: 'main', text: '注意事项', fontSize: 16, outlineLevel: 2 },
      { id: 'a-p10', kind: 'paragraph', region: 'main', text: '演练全程录音，仅用于内部复盘，不对外传播。' },
      // 缺失正文：后面紧跟折叠区，没有段落
      { id: 'a-h11', kind: 'heading', region: 'main', text: '作业提交', fontSize: 18, outlineLevel: 2 },
      {
        id: 'a-c1',
        kind: 'collapse',
        region: 'main',
        title: '附录：常见问答',
        hint: '默认折叠，展开后可看到 3 个小节；提纲只在大纲展开时列出它们。',
        children: [
          { id: 'a-c1-h1', kind: 'heading', region: 'main', text: '请假政策', fontSize: 16, outlineLevel: 2 },
          { id: 'a-c1-p1', kind: 'paragraph', region: 'main', text: '培训期间请假需提前一天在系统内申请，由导师审批。' },
          { id: 'a-c1-h2', kind: 'heading', region: 'main', text: '报销流程', fontSize: 16, outlineLevel: 2 },
          { id: 'a-c1-p2', kind: 'paragraph', region: 'main', text: '交通与住宿费用在结业后一周内提交报销单。' },
          // 折叠区里缺失正文的小节
          { id: 'a-c1-h3', kind: 'heading', region: 'main', text: '资料下载', fontSize: 16, outlineLevel: 2 },
        ],
      },
      // 侧栏
      { id: 'a-s1', kind: 'heading', region: 'sidebar', text: '讲师简介', fontSize: 20, outlineLevel: 1 },
      { id: 'a-sp1', kind: 'paragraph', region: 'sidebar', text: '主讲：王老师，十年客服团队管理经验。' },
      { id: 'a-s2', kind: 'heading', region: 'sidebar', text: '联系方式', fontSize: 16, outlineLevel: 2 },
      { id: 'a-sp2', kind: 'paragraph', region: 'sidebar', text: '培训群：企业微信「2026 春招入职群」。' },
      // 侧栏里的跳层级：H2 之后直接 H4
      { id: 'a-s3', kind: 'heading', region: 'sidebar', text: '助教排班', fontSize: 14, outlineLevel: 4 },
      { id: 'a-sp3', kind: 'paragraph', region: 'sidebar', text: '助教按周轮换，排班表见群公告。' },
    ],
  },
  {
    id: 'cs-script',
    title: '假稿二 · 客服话术培训',
    blocks: [
      { id: 'b-p0', kind: 'paragraph', region: 'main', text: '本讲稿面向一线客服，目标是统一开场、安抚与升级的话术口径。' },
      { id: 'b-h1', kind: 'heading', region: 'main', text: '培训背景', fontSize: 24, outlineLevel: 1 },
      { id: 'b-p1', kind: 'paragraph', region: 'main', text: '上一季度投诉率上升 12%，主要集中在响应速度与口径不一致。' },
      { id: 'b-h2', kind: 'heading', region: 'main', text: '开场白', fontSize: 18, outlineLevel: 2 },
      { id: 'b-p2', kind: 'paragraph', region: 'main', text: '统一使用「您好，我是客服 XX，很高兴为您服务」。' },
      { id: 'b-h3', kind: 'heading', region: 'main', text: '倾听与复述', fontSize: 18, outlineLevel: 2 },
      { id: 'b-p3', kind: 'paragraph', region: 'main', text: '客户陈述时不打断，结束后用一句话复述核心诉求。' },
      // 大字号小节：看着像一章，提纲里属于「倾听与复述」之下
      { id: 'b-h4', kind: 'heading', region: 'main', text: '情绪安抚', fontSize: 22, outlineLevel: 3 },
      { id: 'b-p4', kind: 'paragraph', region: 'main', text: '先共情再解释，避免在客户情绪激动时讲流程。' },
      // 同名标题
      { id: 'b-h5', kind: 'heading', region: 'main', text: '开场白', fontSize: 18, outlineLevel: 2 },
      { id: 'b-p5', kind: 'paragraph', region: 'main', text: '电话渠道与在线渠道的开场白略有差异，注意区分。' },
      { id: 'b-h6', kind: 'heading', region: 'main', text: '投诉升级流程', fontSize: 18, outlineLevel: 1 },
      // 跳层级：H1 之后直接 H3
      { id: 'b-h7', kind: 'heading', region: 'main', text: '工单填写', fontSize: 15, outlineLevel: 3 },
      { id: 'b-p7', kind: 'paragraph', region: 'main', text: '升级工单必须填写客户原话、已尝试方案与期望结果。' },
      // 缺失正文
      { id: 'b-h8', kind: 'heading', region: 'main', text: '收尾确认', fontSize: 18, outlineLevel: 2 },
      {
        id: 'b-c1',
        kind: 'collapse',
        region: 'main',
        title: '附录：禁用语清单',
        hint: '默认折叠，展开后可看到 2 个小节。',
        children: [
          { id: 'b-c1-h1', kind: 'heading', region: 'main', text: '绝对化用语', fontSize: 16, outlineLevel: 2 },
          { id: 'b-c1-p1', kind: 'paragraph', region: 'main', text: '避免「绝对没问题」「肯定不会出错」等表述。' },
          { id: 'b-c1-h2', kind: 'heading', region: 'main', text: '推卸类用语', fontSize: 16, outlineLevel: 2 },
          { id: 'b-c1-p2', kind: 'paragraph', region: 'main', text: '避免「这不是我们负责的」「您找别人吧」。' },
        ],
      },
      { id: 'b-s1', kind: 'heading', region: 'sidebar', text: '考核标准', fontSize: 20, outlineLevel: 1 },
      { id: 'b-sp1', kind: 'paragraph', region: 'sidebar', text: '情景演练 60 分及格，录音抽检每月一次。' },
    ],
  },
];
