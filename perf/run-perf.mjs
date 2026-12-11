#!/usr/bin/env node
// 性能与端到端套件入口：真实本机 Chrome + CDP 4 倍 CPU 降速。
// 结果写入 perf-results/（已 gitignore，本地可复查）。
import { spawnSync } from 'node:child_process';

const result = spawnSync(
  'npx',
  ['playwright', 'test', '--config=playwright.config.ts'],
  { stdio: 'inherit', shell: process.platform === 'win32' }
);
process.exit(result.status ?? 1);
