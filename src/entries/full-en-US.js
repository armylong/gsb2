// 全量构建 · 英文入口（唯一区别是 initialLang）
import '../styles.css';
import { createApp } from '../app.js';
import zhCN from '../packs/zh-CN.js';
import enUS from '../packs/en-US.js';
import { createPackSource } from '../lib/pack-source.js';
import * as dateLocales from '../lib/date-locales-full.js';

const packSource = createPackSource({ staticPacks: { 'zh-CN': zhCN, 'en-US': enUS } });

createApp({
  mode: 'full',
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
