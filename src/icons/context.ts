import { createContext, useContext } from 'react';
import type { Theme } from './types';

export interface IconRenderSettings {
  /**
   * true（默认）：每个 Icon 实例用 React useId 生成独立命名空间，
   *   gradient / mask 的 id 互不影响。
   * false：所有实例共用写死的命名空间，复现传统内联 SVG 的 id 冲突——
   *   一枚的镂空/渐变会被同页先出现的另一枚劫持。
   */
  isolated: boolean;
}

export const IconSettingsContext = createContext<IconRenderSettings>({ isolated: true });
export const ThemeContext = createContext<Theme>('light');

export function useIconSettings(): IconRenderSettings {
  return useContext(IconSettingsContext);
}

export function useIconTheme(): Theme {
  return useContext(ThemeContext);
}

/** React useId 含冒号，在 SVG id / url() 选择器里不合法，统一替换 */
export function sanitizeId(raw: string): string {
  return raw.replace(/[^a-zA-Z0-9_-]/g, '_');
}
