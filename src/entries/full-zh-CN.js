// 全量构建 · 中文入口
import '../styles.css';
import { createApp } from '../app.js';
import zhCN from '../packs/zh-CN.js';
import enUS from '../packs/en-US.js';
import { createPackSource } from '../lib/pack-source.js';
import * as dateLocales from '../lib/date-locales-full.js';

const packSource = createPackSource({ staticPacks: { 'zh-CN': zhCN, 'en-US': enUS } });

createApp({
  mode: 'full',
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
