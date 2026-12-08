import path from 'node:path';

export const LANGS = ['zh-CN', 'en-US'];

export function langRoot(distDir, lang) {
  return path.join(distDir, lang);
}
