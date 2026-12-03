import type { IconSet } from './types';

/**
 * 两套程序自带图标：
 * - aurora（晨曦）：圆润曲线，暖色调色板
 * - meridian（子午线）：棱角几何，冷色调色板
 * 两套都含 home / bell / heart / star / user 同名图标，但引用的 part 完全不同；
 * 另有组合款（gift / badge / rocket）引用 shared.* 共享小图形。
 */
export const iconSets: Record<'aurora' | 'meridian', IconSet> = {
  aurora: {
    id: 'aurora',
    label: 'Aurora 晨曦套',
    description: '圆润曲线 · 暖色渐变',
    palette: {
      primary: { light: '#c2410c', dark: '#fdba74' },
      secondary: { light: '#0e7490', dark: '#67e8f9' },
      muted: { light: '#78716c', dark: '#a8a29e' },
    },
    icons: [
      {
        name: 'home',
        setId: 'aurora',
        label: '首页',
        layers: [
          { id: 'body', partId: 'aurora.house-body', fill: { kind: 'gradient', gradientId: 'g-home' }, note: '圆角房屋主体' },
          { id: 'door', partId: 'aurora.house-door', fill: { kind: 'role', role: 'primary' }, cutout: true, note: '房门镂空' },
        ],
        gradients: [{ id: 'g-home', fromRole: 'primary', toRole: 'secondary', angle: 45 }],
        cutoutLayerIds: ['door'],
        note: '房屋 + 房门镂空',
      },
      {
        name: 'bell',
        setId: 'aurora',
        label: '通知',
        layers: [
          { id: 'body', partId: 'aurora.bell-body', fill: { kind: 'gradient', gradientId: 'g-bell' }, note: '圆润铃身' },
          { id: 'clapper', partId: 'aurora.bell-clapper', fill: { kind: 'role', role: 'primary' }, cutout: true, note: '铃锤镂空' },
        ],
        gradients: [{ id: 'g-bell', fromRole: 'secondary', toRole: 'primary', angle: 60 }],
        cutoutLayerIds: ['clapper'],
        note: '铃铛 + 铃锤镂空',
      },
      {
        name: 'heart',
        setId: 'aurora',
        label: '收藏',
        layers: [
          { id: 'body', partId: 'aurora.heart-body', fill: { kind: 'gradient', gradientId: 'g-heart' }, note: '饱满爱心' },
          { id: 'inner', partId: 'aurora.heart-inner', fill: { kind: 'role', role: 'primary' }, cutout: true, note: '爱心内镂空' },
        ],
        gradients: [{ id: 'g-heart', fromRole: 'primary', toRole: 'secondary', angle: 135 }],
        cutoutLayerIds: ['inner'],
        note: '爱心 + 内镂空',
      },
      {
        name: 'star',
        setId: 'aurora',
        label: '评分',
        layers: [
          { id: 'body', partId: 'aurora.star-body', fill: { kind: 'gradient', gradientId: 'g-star' }, note: '圆角五角星' },
          { id: 'inner', partId: 'aurora.star-inner', fill: { kind: 'role', role: 'primary' }, cutout: true, note: '星形内镂空' },
        ],
        gradients: [{ id: 'g-star', fromRole: 'secondary', toRole: 'primary', angle: 90 }],
        cutoutLayerIds: ['inner'],
        note: '五角星 + 内镂空',
      },
      {
        name: 'user',
        setId: 'aurora',
        label: '账户',
        layers: [
          { id: 'head', partId: 'aurora.user-head', fill: { kind: 'gradient', gradientId: 'g-user' }, note: '圆形头部' },
          { id: 'body', partId: 'aurora.user-body', fill: { kind: 'role', role: 'muted' }, note: '圆润肩膀（实色）' },
        ],
        gradients: [{ id: 'g-user', fromRole: 'primary', toRole: 'secondary', angle: 100 }],
        cutoutLayerIds: [],
        note: '头部渐变 + 肩膀实色，无镂空',
      },
      {
        name: 'gift',
        setId: 'aurora',
        label: '礼盒',
        layers: [
          { id: 'box', partId: 'aurora.gift-box', fill: { kind: 'gradient', gradientId: 'g-gift' }, note: '礼盒盒身' },
          { id: 'ribbon', partId: 'aurora.gift-ribbon', fill: { kind: 'role', role: 'secondary' }, note: '丝带（实色部件）' },
          { id: 'sparkle', partId: 'shared.sparkle', fill: { kind: 'role', role: 'primary' }, note: '共享小图形：四角星闪光' },
        ],
        gradients: [{ id: 'g-gift', fromRole: 'primary', toRole: 'secondary', angle: 50 }],
        cutoutLayerIds: [],
        note: '组合款：盒身 + 丝带 + shared.sparkle 共享小图形',
      },
      {
        name: 'badge',
        setId: 'aurora',
        label: '徽章',
        layers: [
          { id: 'shield', partId: 'aurora.shield-body', fill: { kind: 'gradient', gradientId: 'g-badge' }, note: '徽章盾' },
          { id: 'check', partId: 'aurora.shield-check-cut', fill: { kind: 'role', role: 'primary' }, cutout: true, note: '对勾镂空' },
          { id: 'heart', partId: 'shared.heart-mini', fill: { kind: 'role', role: 'secondary' }, note: '共享小图形：迷你爱心' },
        ],
        gradients: [{ id: 'g-badge', fromRole: 'secondary', toRole: 'primary', angle: 120 }],
        cutoutLayerIds: ['check'],
        note: '组合款：盾 + 对勾镂空 + shared.heart-mini 共享小图形',
      },
    ],
  },

  meridian: {
    id: 'meridian',
    label: 'Meridian 子午线套',
    description: '棱角几何 · 冷色渐变',
    palette: {
      primary: { light: '#1d4ed8', dark: '#93c5fd' },
      secondary: { light: '#0f766e', dark: '#5eead4' },
      muted: { light: '#64748b', dark: '#94a3b8' },
    },
    icons: [
      {
        name: 'home',
        setId: 'meridian',
        label: '首页',
        layers: [
          { id: 'body', partId: 'meridian.house-body', fill: { kind: 'gradient', gradientId: 'g-home' }, note: '直角房屋主体' },
          { id: 'window', partId: 'meridian.house-window', fill: { kind: 'role', role: 'primary' }, cutout: true, note: '方窗镂空' },
        ],
        gradients: [{ id: 'g-home', fromRole: 'primary', toRole: 'secondary', angle: 30 }],
        cutoutLayerIds: ['window'],
        note: '直角房屋 + 方窗镂空，与 Aurora 同名不同形',
      },
      {
        name: 'bell',
        setId: 'meridian',
        label: '通知',
        layers: [
          { id: 'body', partId: 'meridian.bell-body', fill: { kind: 'gradient', gradientId: 'g-bell' }, note: '梯形铃身' },
          { id: 'clapper', partId: 'meridian.bell-clapper', fill: { kind: 'role', role: 'primary' }, cutout: true, note: '方铃锤镂空' },
        ],
        gradients: [{ id: 'g-bell', fromRole: 'secondary', toRole: 'primary', angle: 70 }],
        cutoutLayerIds: ['clapper'],
        note: '梯形铃铛 + 方形镂空',
      },
      {
        name: 'heart',
        setId: 'meridian',
        label: '收藏',
        layers: [
          { id: 'body', partId: 'meridian.heart-body', fill: { kind: 'gradient', gradientId: 'g-heart' }, note: '折线爱心' },
          { id: 'inner', partId: 'meridian.heart-inner', fill: { kind: 'role', role: 'primary' }, cutout: true, note: '几何内镂空' },
        ],
        gradients: [{ id: 'g-heart', fromRole: 'primary', toRole: 'secondary', angle: 140 }],
        cutoutLayerIds: ['inner'],
        note: '几何爱心 + 内镂空',
      },
      {
        name: 'star',
        setId: 'meridian',
        label: '评分',
        layers: [
          { id: 'body', partId: 'meridian.star-body', fill: { kind: 'gradient', gradientId: 'g-star' }, note: '尖锐四角星' },
          { id: 'inner', partId: 'meridian.star-inner', fill: { kind: 'role', role: 'primary' }, cutout: true, note: '菱形镂空' },
        ],
        gradients: [{ id: 'g-star', fromRole: 'secondary', toRole: 'primary', angle: 85 }],
        cutoutLayerIds: ['inner'],
        note: '四角星 + 菱形镂空',
      },
      {
        name: 'user',
        setId: 'meridian',
        label: '账户',
        layers: [
          { id: 'head', partId: 'meridian.user-head', fill: { kind: 'gradient', gradientId: 'g-user' }, note: '六边形头部' },
          { id: 'body', partId: 'meridian.user-body', fill: { kind: 'role', role: 'muted' }, note: '梯形肩膀（实色）' },
        ],
        gradients: [{ id: 'g-user', fromRole: 'primary', toRole: 'secondary', angle: 110 }],
        cutoutLayerIds: [],
        note: '六边形头部 + 梯形肩膀',
      },
      {
        name: 'rocket',
        setId: 'meridian',
        label: '发射',
        layers: [
          { id: 'body', partId: 'meridian.rocket-body', fill: { kind: 'gradient', gradientId: 'g-rocket' }, note: '箭身' },
          { id: 'window', partId: 'meridian.rocket-window', fill: { kind: 'role', role: 'primary' }, cutout: true, note: '舷窗镂空' },
          { id: 'fin', partId: 'meridian.rocket-fin', fill: { kind: 'role', role: 'secondary' }, note: '尾翼（实色部件）' },
          { id: 'flame', partId: 'meridian.rocket-flame', fill: { kind: 'role', role: 'primary' }, note: '喷焰' },
          { id: 'sparkle', partId: 'shared.sparkle', fill: { kind: 'role', role: 'muted' }, note: '共享小图形：四角星闪光' },
        ],
        gradients: [{ id: 'g-rocket', fromRole: 'primary', toRole: 'secondary', angle: 25 }],
        cutoutLayerIds: ['window'],
        note: '组合款：箭身 + 舷窗镂空 + 尾翼喷焰 + shared.sparkle',
      },
      {
        name: 'spark',
        setId: 'meridian',
        label: '灵感',
        layers: [
          { id: 'sparkle', partId: 'shared.sparkle', fill: { kind: 'gradient', gradientId: 'g-spark' }, note: '共享小图形独立成款' },
          { id: 'dot', partId: 'shared.dot', fill: { kind: 'role', role: 'secondary' }, note: '共享小图形：圆点' },
        ],
        gradients: [{ id: 'g-spark', fromRole: 'secondary', toRole: 'primary', angle: 0 }],
        cutoutLayerIds: [],
        note: '整枚由两个 shared.* 小图形组成，小图形也用于 gift/rocket',
      },
    ],
  },
};

export const setList = [iconSets.aurora, iconSets.meridian];

export function getIconDef(setId: 'aurora' | 'meridian', iconName: string) {
  return iconSets[setId].icons.find((i) => i.name === iconName);
}

/** 两套中都存在的内部名（用于同名对照行） */
export const sharedIconNames = ['home', 'bell', 'heart', 'star', 'user'];
