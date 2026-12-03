/**
 * 命令面板的开关控制。open/close/toggle 都走全局 store，
 * 这样头部按钮、页面内演示卡片、全局快捷键、命令动作可以共用同一条通道。
 */
import { store } from './store';

export function openPalette(initialQuery = ''): void {
  store.set({ paletteOpen: true, paletteQuery: initialQuery });
}

export function closePalette(): void {
  store.set({ paletteOpen: false, paletteQuery: '' });
}

export function togglePalette(): void {
  if (store.getState().paletteOpen) closePalette();
  else openPalette();
}
