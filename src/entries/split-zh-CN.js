// 按语言构建 · 中文入口
// 只静态带 zh-CN 语言包与 zh-CN 日期语言；en-US 走动态 import，切换时才请求。
import '../styles.css';
import { createApp } from '../app.js';
import zhCN from '../packs/zh-CN.js';
import zhCNLocale from 'date-fns/locale/zh-CN';
import { createPackSource } from '../lib/pack-source.js';
import { createSplitDateLocales } from '../lib/date-locales-split.js';

const packSource = createPackSource({
  staticPacks: { 'zh-CN': zhCN },
  dynamicPacks: {
    'en-US': () => import('../packs/en-US.js'),
  },
});

const dateLocales = createSplitDateLocales({
  ownLang: 'zh-CN',
  ownLocale: zhCNLocale,
  dynamic: { 'en-US': () => import('date-fns/locale/en-US') },
});

createApp({
  mode: 'split',
  initialLang: 'zh-CN',
  packSource,
  dateLocales,
  entries: [
    { mode: 'full', lang: 'zh-CN', url: '/full/zh-CN/' },
    { mode: 'full', lang: 'en-US', url: '/full/en-US/' },
    { mode: 'split', lang: 'zh-CN', url: '/split/zh-CN/' },
    { mode: 'split', lang: 'en-US', url: '/split/en-US/' },
  ],
}).start();
