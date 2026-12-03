import type { PartDef } from './types';

/**
 * 图形部件库。
 * - aurora.* / meridian.* 是两套套装各自的几何，同名图标形状不同
 * - shared.* 是跨套装复用的小图形
 * 所有 path 都在 0 0 24 24 视图盒内，只描述形状，不含颜色与 id
 */
export const partRegistry: Record<string, PartDef> = {
  // ---------- 共享小图形：可被任意套装的任意图标引用 ----------
  'shared.sparkle': {
    id: 'shared.sparkle',
    setId: 'shared',
    d: 'M12 2 C12.9 6.8 17.2 11.1 22 12 C17.2 12.9 12.9 17.2 12 22 C11.1 17.2 6.8 12.9 2 12 C6.8 11.1 11.1 6.8 12 2 Z',
    note: '四角星闪光，可叠加在任何款式上',
  },
  'shared.dot': {
    id: 'shared.dot',
    setId: 'shared',
    d: 'M12 7.5 a4.5 4.5 0 1 0 0 9 a4.5 4.5 0 1 0 0 -9 Z',
    note: '圆点，可做装饰或状态点',
  },
  'shared.heart-mini': {
    id: 'shared.heart-mini',
    setId: 'shared',
    d: 'M12 20.5 C7 16.6 3.5 13.7 3.5 9.8 C3.5 7.2 5.5 5.2 8 5.2 C9.6 5.2 11.1 6 12 7.5 C12.9 6 14.4 5.2 16 5.2 C18.5 5.2 20.5 7.2 20.5 9.8 C20.5 13.7 17 16.6 12 20.5 Z',
    note: '迷你爱心，徽章上的标记，也可独立成款',
  },

  // ---------- Aurora 套装：圆润曲线 ----------
  'aurora.house-body': {
    id: 'aurora.house-body',
    setId: 'aurora',
    d: 'M3 11.2 L12 3.6 L21 11.2 V19.4 C21 20.3 20.3 21 19.4 21 H4.6 C3.7 21 3 20.3 3 19.4 Z',
    note: '圆角房屋主体',
  },
  'aurora.house-door': {
    id: 'aurora.house-door',
    setId: 'aurora',
    d: 'M9.6 21 V14.4 C9.6 13.1 10.7 12 12 12 C13.3 12 14.4 13.1 14.4 14.4 V21 Z',
    note: '房门镂空',
  },
  'aurora.bell-body': {
    id: 'aurora.bell-body',
    setId: 'aurora',
    d: 'M12 3 C8.7 3 6 5.7 6 9 V13.2 L4.2 16.4 C3.8 17.1 4.3 18 5.1 18 H18.9 C19.7 18 20.2 17.1 19.8 16.4 L18 13.2 V9 C18 5.7 15.3 3 12 3 Z',
    note: '圆润铃身',
  },
  'aurora.bell-clapper': {
    id: 'aurora.bell-clapper',
    setId: 'aurora',
    d: 'M12 18.4 a2.4 2.4 0 1 0 0 4.8 a2.4 2.4 0 1 0 0 -4.8 Z',
    note: '铃锤镂空',
  },
  'aurora.heart-body': {
    id: 'aurora.heart-body',
    setId: 'aurora',
    d: 'M12 21 C6.6 16.9 2.8 13.8 2.8 9.4 C2.8 6.4 5.1 4 8 4 C9.7 4 11.3 4.9 12 6.3 C12.7 4.9 14.3 4 16 4 C18.9 4 21.2 6.4 21.2 9.4 C21.2 13.8 17.4 16.9 12 21 Z',
    note: '饱满圆润爱心',
  },
  'aurora.heart-inner': {
    id: 'aurora.heart-inner',
    setId: 'aurora',
    d: 'M12 17 C8.9 14.6 6.6 12.7 6.6 10.2 C6.6 8.6 7.9 7.4 9.4 7.4 C10.4 7.4 11.4 8 12 9 C12.6 8 13.6 7.4 14.6 7.4 C16.1 7.4 17.4 8.6 17.4 10.2 C17.4 12.7 15.1 14.6 12 17 Z',
    note: '爱心内镂空',
  },
  'aurora.star-body': {
    id: 'aurora.star-body',
    setId: 'aurora',
    d: 'M12 2.5 L14.5 8.4 L20.8 8.9 L16.1 13 L17.6 19.2 L12 15.8 L6.4 19.2 L7.9 13 L3.2 8.9 L9.5 8.4 Z',
    note: '圆角五角星',
  },
  'aurora.star-inner': {
    id: 'aurora.star-inner',
    setId: 'aurora',
    d: 'M12 8.6 L13.1 11.1 L15.8 11.3 L13.7 13.1 L14.4 15.7 L12 14.3 L9.6 15.7 L10.3 13.1 L8.2 11.3 L10.9 11.1 Z',
    note: '星形内镂空',
  },
  'aurora.user-head': {
    id: 'aurora.user-head',
    setId: 'aurora',
    d: 'M12 3 a4.5 4.5 0 1 0 0 9 a4.5 4.5 0 1 0 0 -9 Z',
    note: '圆形头部',
  },
  'aurora.user-body': {
    id: 'aurora.user-body',
    setId: 'aurora',
    d: 'M4.5 21 C4.5 16.8 7.9 14 12 14 C16.1 14 19.5 16.8 19.5 21 Z',
    note: '圆润肩膀',
  },
  'aurora.gift-box': {
    id: 'aurora.gift-box',
    setId: 'aurora',
    d: 'M4 10.5 H20 V19.5 C20 20.3 19.3 21 18.5 21 H5.5 C4.7 21 4 20.3 4 19.5 Z M4 8.5 C4 7.4 4.9 6.5 6 6.5 H18 C19.1 6.5 20 7.4 20 8.5 V10.5 H4 Z',
    note: '礼盒盒身（含盒盖）',
  },
  'aurora.gift-ribbon': {
    id: 'aurora.gift-ribbon',
    setId: 'aurora',
    d: 'M11 6.5 H13 V21 H11 Z M12 6.5 C10.5 4.2 8 3.4 6.8 4.6 C5.6 5.8 7 8 12 6.5 Z M12 6.5 C13.5 4.2 16 3.4 17.2 4.6 C18.4 5.8 17 8 12 6.5 Z',
    note: '丝带与蝴蝶结',
  },
  'aurora.shield-body': {
    id: 'aurora.shield-body',
    setId: 'aurora',
    d: 'M12 2.5 L19.5 5.5 V11.5 C19.5 16 16.3 19.8 12 21.5 C7.7 19.8 4.5 16 4.5 11.5 V5.5 Z',
    note: '圆润徽章盾',
  },
  'aurora.shield-check-cut': {
    id: 'aurora.shield-check-cut',
    setId: 'aurora',
    d: 'M9.8 15.8 L6.9 12.9 L8.3 11.5 L9.8 13 L15.7 7.1 L17.1 8.5 Z',
    note: '对勾镂空',
  },

  // ---------- Meridian 套装：棱角几何 ----------
  'meridian.house-body': {
    id: 'meridian.house-body',
    setId: 'meridian',
    d: 'M2.5 11 L12 2.5 L21.5 11 V20.5 H14.2 V14 H9.8 V20.5 H2.5 Z',
    note: '直角房屋主体',
  },
  'meridian.house-window': {
    id: 'meridian.house-window',
    setId: 'meridian',
    d: 'M15.8 12.5 H19.2 V15.9 H15.8 Z',
    note: '方窗镂空',
  },
  'meridian.bell-body': {
    id: 'meridian.bell-body',
    setId: 'meridian',
    d: 'M12 2.8 L18 8.2 V13 L20.5 17.5 H3.5 L6 13 V8.2 Z',
    note: '梯形棱线铃身',
  },
  'meridian.bell-clapper': {
    id: 'meridian.bell-clapper',
    setId: 'meridian',
    d: 'M10 19 H14 V20.2 C14 21.2 13.2 22 12 22 C10.8 22 10 21.2 10 20.2 Z',
    note: '方形铃锤镂空',
  },
  'meridian.heart-body': {
    id: 'meridian.heart-body',
    setId: 'meridian',
    d: 'M12 21 L2.8 11.2 L2.8 6.8 L6.8 2.8 L12 7.2 L17.2 2.8 L21.2 6.8 L21.2 11.2 Z',
    note: '几何折线爱心',
  },
  'meridian.heart-inner': {
    id: 'meridian.heart-inner',
    setId: 'meridian',
    d: 'M12 16.8 L6.6 11.4 L6.6 8 L9 5.8 L12 8.6 L15 5.8 L17.4 8 L17.4 11.4 Z',
    note: '几何爱心内镂空',
  },
  'meridian.star-body': {
    id: 'meridian.star-body',
    setId: 'meridian',
    d: 'M12 2 L14.8 9.2 L22 12 L14.8 14.8 L12 22 L9.2 14.8 L2 12 L9.2 9.2 Z',
    note: '尖锐四角星',
  },
  'meridian.star-inner': {
    id: 'meridian.star-inner',
    setId: 'meridian',
    d: 'M12 8.2 L13.3 10.7 L15.8 12 L13.3 13.3 L12 15.8 L10.7 13.3 L8.2 12 L10.7 10.7 Z',
    note: '菱形内镂空',
  },
  'meridian.user-head': {
    id: 'meridian.user-head',
    setId: 'meridian',
    d: 'M12 2.5 L17 7.5 V16.5 L12 21.5 L7 16.5 V7.5 Z',
    note: '六边形头部',
  },
  'meridian.user-body': {
    id: 'meridian.user-body',
    setId: 'meridian',
    d: 'M4 21 V18 L8 13.5 H16 L20 18 V21 Z',
    note: '梯形肩膀',
  },
  'meridian.rocket-body': {
    id: 'meridian.rocket-body',
    setId: 'meridian',
    d: 'M12 2 C14.8 4.5 16 8.3 16 12 V16 H8 V12 C8 8.3 9.2 4.5 12 2 Z',
    note: '箭身',
  },
  'meridian.rocket-window': {
    id: 'meridian.rocket-window',
    setId: 'meridian',
    d: 'M12 7.5 a2.5 2.5 0 1 0 0 5 a2.5 2.5 0 1 0 0 -5 Z',
    note: '舷窗镂空',
  },
  'meridian.rocket-fin': {
    id: 'meridian.rocket-fin',
    setId: 'meridian',
    d: 'M8 13 L3.5 16.5 V20 L8 18.5 Z M16 13 L20.5 16.5 V20 L16 18.5 Z',
    note: '左右尾翼',
  },
  'meridian.rocket-flame': {
    id: 'meridian.rocket-flame',
    setId: 'meridian',
    d: 'M10 16 H14 L13 20 L12 22 L11 20 Z',
    note: '喷焰',
  },
};

export function getPart(partId: string): PartDef | undefined {
  return partRegistry[partId];
}
