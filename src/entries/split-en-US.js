// 按语言构建 · 英文入口
// 只静态带 en-US 语言包与 en-US 日期语言；zh-CN 走动态 import。
// zh-CN 仍需可达：它是默认回退语言，但在这里作为动态来源存在。
import '../styles.css';
import { createApp } from '../app.js';
import enUS from '../packs/en-US.js';
import enUSLocale from 'date-fns/locale/en-US';
import { createPackSource } from '../lib/pack-source.js';
import { createSplitDateLocales } from '../lib/date-locales-split.js';

const packSource = createPackSource({
  staticPacks: { 'en-US': enUS },
  dynamicPacks: {
    'zh-CN': () => import('../packs/zh-CN.js'),
  },
});

const dateLocales = createSplitDateLocales({
  ownLang: 'en-US',
  ownLocale: enUSLocale,
  dynamic: { 'zh-CN': () => import('date-fns/locale/zh-CN') },
});

createApp({
  mode: 'split',
  initialLang: 'en-US',
  packSource,
  dateLocales,
  entries: [
    { mode: 'full', lang: 'zh-CN', url: '/full/zh-CN/' },
    { mode: 'full', lang: 'en-US', url: '/full/en-US/' },
    { mode: 'split', lang: 'zh-CN', url: '/split/zh-CN/' },
    { mode: 'split', lang: 'en-US', url: '/split/en-US/' },
  ],
}).start();
