import type { Doc } from './types';

// 内置样例:重复标题、跨文档环状引用、失效引用(文档未载入 / 章号不存在 / 标题不存在)
export const SAMPLE_DOCS: Doc[] = [
  {
    id: 'install-guide',
    title: '安装指南',
    chapters: [
      {
        id: 'ig-c1',
        num: '1',
        title: '概述',
        paras: [
          { id: 'ig-p1', text: '本指南覆盖产品的安装与卸载。开始之前建议先读 [[start/1|快速上手的准备清单]]。' },
          { id: 'ig-p2', text: '如果已经在使用旧版本,请直接看 [[install-guide/3|卸载与升级]]。' },
        ],
      },
      {
        id: 'ig-c2',
        num: '2',
        title: '安装',
        paras: [
          { id: 'ig-p3', text: '下载安装包后双击运行,按向导完成 [[install-guide/2#ig-p4|目录选择]]。' },
          { id: 'ig-p4', text: '安装目录默认在用户目录下,磁盘要求见 [[faq/2.1|计费与配额说明]]。' },
          { id: 'ig-p5', text: '装完后如何验证?参见 [[安装|安装章节]] 的通用说明(此标题有重名,用于演示歧义)。' },
        ],
      },
      {
        id: 'ig-c3',
        num: '3',
        title: '卸载与升级',
        paras: [
          { id: 'ig-p6', text: '卸载不会删除配置。升级前请确认 [[start/3|下一步]] 中的环境要求。' },
          { id: 'ig-p7', text: '遗留问题排查见 [[install-guide/9.9|附录:故障码]](此章号不存在,用于演示失效引用)。' },
        ],
      },
    ],
  },
  {
    id: 'start',
    title: '快速上手',
    chapters: [
      {
        id: 'st-c1',
        num: '1',
        title: '准备',
        paras: [
          { id: 'st-p1', text: '准备一个可用账号,并确认客户端已 [[install-guide/2|安装]] 完成。' },
          { id: 'st-p2', text: '网络代理的注意事项见 [[start/2#st-p4|代理配置段]]。' },
        ],
      },
      {
        id: 'st-c2',
        num: '2',
        title: '安装',
        paras: [
          { id: 'st-p3', text: '本章标题与《安装指南》第 2 章重名,引用时请认准 [[install-guide/2|《安装指南》2 安装]]。' },
          { id: 'st-p4', text: '代理配置:在公司网络下先设代理,再执行 [[start/1#st-p1|准备]] 中的账号检查。' },
        ],
      },
      {
        id: 'st-c3',
        num: '3',
        title: '下一步',
        paras: [
          { id: 'st-p5', text: '常见报错先查 [[faq/1|常见问题]],查不到再提工单。' },
          { id: 'st-p6', text: '进阶配置见 [[handbook/4.2|管理员手册]](该文档未随包载入,用于演示「目标文档未载入」)。' },
          { id: 'st-p7', text: '术语表见 [[术语表]](没有以此为标题的章节,用于演示标题缺失)。' },
        ],
      },
    ],
  },
  {
    id: 'faq',
    title: '常见问题',
    chapters: [
      {
        id: 'fq-c1',
        num: '1',
        title: '账号与登录',
        paras: [
          { id: 'fq-p1', text: '登录失败先确认 [[start/1#st-p1|账号准备]] 已完成。' },
          { id: 'fq-p2', text: '客户端装不上请回到 [[install-guide/2#ig-p3|安装步骤]] 核对。(与安装指南、快速上手构成跨文档环状引用)' },
        ],
      },
      {
        id: 'fq-c2',
        num: '2',
        title: '计费',
        paras: [
          { id: 'fq-p3', text: '配额与磁盘占用相关,见 [[install-guide/2#ig-p4|安装目录]] 的说明。' },
        ],
      },
      {
        id: 'fq-c3',
        num: '2.1',
        title: '计费与配额说明',
        paras: [
          { id: 'fq-p4', text: '配额超限会阻塞安装,请先清理空间,再回到 [[install-guide/2|安装]]。' },
        ],
      },
    ],
  },
];

// 初始载入的文档;faq 故意不载入,用于演示「补载后就地重查」
export const INITIAL_DOC_IDS = ['install-guide', 'start'];
