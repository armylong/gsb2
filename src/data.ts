import type { AssetRef, Theme } from './types'

/**
 * 所有配图都是内联 SVG，通过 mock 网络按 id 下发，不依赖任何外网地址。
 * id 全局唯一：两个主题共用一张图时，引用的是同一个 id。
 */
export const ASSET_URL_PREFIX = '/mock-assets'

interface RegisteredAsset {
  id: string
  label: string
  svg: string
}

function buildSvg(opts: { title: string; subtitle: string; accent: string; glyph: string }): string {
  const { title, subtitle, accent, glyph } = opts
  return `<svg xmlns="http://www.w3.org/2000/svg" width="480" height="320" viewBox="0 0 480 320">
  <rect width="480" height="320" fill="#f4f6fb"/>
  <rect x="24" y="24" width="432" height="272" rx="16" fill="#ffffff" stroke="${accent}" stroke-width="3"/>
  <circle cx="240" cy="132" r="62" fill="${accent}" opacity="0.16"/>
  <text x="240" y="152" font-size="56" text-anchor="middle" fill="${accent}" font-family="sans-serif">${glyph}</text>
  <text x="240" y="244" font-size="26" font-weight="700" text-anchor="middle" fill="#1f2937" font-family="sans-serif">${title}</text>
  <text x="240" y="276" font-size="16" text-anchor="middle" fill="#6b7280" font-family="sans-serif">${subtitle}</text>
</svg>`
}

export const ASSET_REGISTRY: Record<string, RegisteredAsset> = {
  'aqua-panel': {
    id: 'aqua-panel',
    label: 'AquaPro 操作面板示意',
    svg: buildSvg({ title: 'AquaPro 操作面板', subtitle: '电源 / 程序旋钮 / 启动暂停', accent: '#2563eb', glyph: '⏻' }),
  },
  'aqua-drawer': {
    id: 'aqua-drawer',
    label: 'AquaPro 洗涤剂抽屉',
    svg: buildSvg({ title: '洗涤剂抽屉', subtitle: 'Ⅰ 预洗 · Ⅱ 主洗 · 柔顺剂', accent: '#0891b2', glyph: '🧴' }),
  },
  'aqua-drawer-detail': {
    id: 'aqua-drawer-detail',
    label: '抽屉刻度特写（v2 新增）',
    svg: buildSvg({ title: '洗衣液刻度特写', subtitle: '20ml / 40ml / 60ml 三档刻度', accent: '#7c3aed', glyph: '💧' }),
  },
  'turbo-door': {
    id: 'turbo-door',
    label: 'TurboDry 舱门示意',
    svg: buildSvg({ title: 'TurboDry 舱门', subtitle: '按压弹开，装至八分满', accent: '#d97706', glyph: '🚪' }),
  },
  'turbo-lint': {
    id: 'turbo-lint',
    label: 'TurboDry 绒毛滤网',
    svg: buildSvg({ title: '绒毛滤网位置', subtitle: '门圈下方抽出，每次用完清理', accent: '#dc2626', glyph: '🧹' }),
  },
  'turbo-pump': {
    id: 'turbo-pump',
    label: '热泵低温档配图（v2 新增，演示中默认缺失）',
    svg: buildSvg({ title: '热泵低温档', subtitle: '低温护衣，耗时更长', accent: '#059669', glyph: '❄️' }),
  },
  'shared-safety': {
    id: 'shared-safety',
    label: '共用图：安全须知',
    svg: buildSvg({ title: '安全须知', subtitle: '两台机器通用，两个主题共用此图', accent: '#475569', glyph: '⚠️' }),
  },
  'shared-filter': {
    id: 'shared-filter',
    label: '共用图：滤网维护周期',
    svg: buildSvg({ title: '滤网维护周期', subtitle: '建议每两周深度冲洗一次', accent: '#0d9488', glyph: '🗓️' }),
  },
}

function ref(id: string): AssetRef {
  const a = ASSET_REGISTRY[id]
  return {
    id,
    url: `${ASSET_URL_PREFIX}/${id}.svg`,
    declaredSize: new Blob([a.svg]).size,
    label: a.label,
  }
}

export const THEMES: Theme[] = [
  {
    id: 'aqua-pro',
    machine: 'AquaPro X1 波轮洗衣机',
    topic: '日常洗涤操作',
    summary: '开机选程序、投放洗剂、运行注意事项，适合第一次使用的同学。',
    versions: [
      {
        themeId: 'aqua-pro',
        version: 1,
        publishedAt: '2026-11-02',
        releaseNote: '初版说明，四张卡片。',
        cards: [
          {
            id: 'c-start',
            title: '开机与选择程序',
            paragraphs: [
              '按下面板左上角电源键，旋转程序旋钮到「标准洗」。',
              '默认水位为中档，衣物较少时可按「水位」键调低一档。',
            ],
            imageIds: ['aqua-panel'],
          },
          {
            id: 'c-add',
            title: '投放洗涤剂与柔顺剂',
            paragraphs: [
              '拉出左上角抽屉：Ⅱ 格放洗涤剂，带花瓣标的格子放柔顺剂，均不要超过 MAX 线。',
              '洗衣粉与洗衣液用量不同，拿不准时先看抽屉内侧的刻度说明。',
            ],
            imageIds: ['aqua-drawer'],
          },
          {
            id: 'c-run',
            title: '运行中的注意事项',
            paragraphs: [
              '启动后门锁灯会亮起，运行中不要强行拉门。',
              '需要添衣时按「启动/暂停」，等门锁灯熄灭再开门。',
            ],
          },
          {
            id: 'c-safety',
            title: '安全须知',
            paragraphs: ['不要洗涤沾有汽油、酒精的衣物，脱水时若震动剧烈请按暂停重新摆放衣物。'],
            imageIds: ['shared-safety'],
          },
        ],
        assets: ['aqua-panel', 'aqua-drawer', 'shared-safety'].map(ref),
      },
      {
        themeId: 'aqua-pro',
        version: 2,
        publishedAt: '2026-11-20',
        releaseNote: '把「投放洗涤剂与柔顺剂」一张卡拆成「洗衣粉」「洗衣液」两张，新增抽屉刻度特写图。',
        cards: [
          {
            id: 'c-start',
            title: '开机与选择程序',
            paragraphs: [
              '按下面板左上角电源键，旋转程序旋钮到「标准洗」或新增的「快洗 15 分钟」。',
              '默认水位为中档，衣物较少时可按「水位」键调低一档。',
            ],
            imageIds: ['aqua-panel'],
          },
          {
            id: 'c-add-powder',
            title: '投放洗衣粉',
            paragraphs: ['拉出抽屉，将洗衣粉倒入 Ⅱ 格，平铺一格底即可，厚衣物最多加到刻度 2/3 处。'],
            imageIds: ['aqua-drawer'],
            splitFrom: 'c-add',
          },
          {
            id: 'c-add-liquid',
            title: '投放洗衣液与柔顺剂',
            paragraphs: [
              '洗衣液参考抽屉特写中的刻度：半桶衣物约 20ml，满桶约 40ml。',
              '柔顺剂倒入花瓣格，不要超过 MAX 线，过量会残留在衣物上。',
            ],
            imageIds: ['aqua-drawer', 'aqua-drawer-detail'],
            splitFrom: 'c-add',
          },
          {
            id: 'c-run',
            title: '运行中的注意事项',
            paragraphs: [
              '启动后门锁灯会亮起，运行中不要强行拉门。',
              '需要添衣时按「启动/暂停」，等门锁灯熄灭再开门；快洗程序运行后无法添衣。',
            ],
          },
          {
            id: 'c-safety',
            title: '安全须知',
            paragraphs: ['不要洗涤沾有汽油、酒精的衣物，脱水时若震动剧烈请按暂停重新摆放衣物。'],
            imageIds: ['shared-safety'],
          },
        ],
        assets: ['aqua-panel', 'aqua-drawer', 'aqua-drawer-detail', 'shared-safety'].map(ref),
      },
    ],
  },
  {
    id: 'turbo-dry',
    machine: 'TurboDry T3 滚筒烘干机',
    topic: '烘干与滤网维护',
    summary: '装载、程序选择、绒毛滤网清理，含两台机器通用的滤网维护周期图。',
    versions: [
      {
        themeId: 'turbo-dry',
        version: 1,
        publishedAt: '2026-10-18',
        releaseNote: '初版说明，四张卡片。',
        cards: [
          {
            id: 't-door',
            title: '开门与装载',
            paragraphs: ['按压舱门中部弹开门，松散装入衣物，最多到滚筒八分满，被褥类单独烘。'],
            imageIds: ['turbo-door'],
          },
          {
            id: 't-lint',
            title: '清理绒毛滤网',
            paragraphs: [
              '每次烘干结束后，抽出门圈下方的滤网，揭掉绒毛层再装回。',
              '每两周按维护周期图做一次深度冲洗，晾干后再装。',
            ],
            imageIds: ['turbo-lint', 'shared-filter'],
          },
          {
            id: 't-program',
            title: '烘干程序选择',
            paragraphs: ['棉麻用「智能烘干」，化纤用「低温烘」，想立刻穿可选「即穿」档。'],
          },
          {
            id: 't-safety',
            title: '安全须知',
            paragraphs: ['沾油的衣物不要烘干，滤网未装回时机器不会启动。'],
            imageIds: ['shared-safety'],
          },
        ],
        assets: ['turbo-door', 'turbo-lint', 'shared-filter', 'shared-safety'].map(ref),
      },
      {
        themeId: 'turbo-dry',
        version: 2,
        publishedAt: '2026-11-25',
        releaseNote: '程序表新增热泵低温档，配图 turbo-pump 在演示服务器上默认缺失，修复前无法完整离线。',
        cards: [
          {
            id: 't-door',
            title: '开门与装载',
            paragraphs: [
              '按压舱门中部弹开门，松散装入衣物，最多到滚筒八分满，被褥类单独烘。',
              '新增重量提示：单次建议不超过 8kg，过重会明显延长烘干时间。',
            ],
            imageIds: ['turbo-door'],
          },
          {
            id: 't-lint',
            title: '清理绒毛滤网',
            paragraphs: [
              '每次烘干结束后，抽出门圈下方的滤网，揭掉绒毛层再装回。',
              '每两周按维护周期图做一次深度冲洗，晾干后再装。',
            ],
            imageIds: ['turbo-lint', 'shared-filter'],
          },
          {
            id: 't-program',
            title: '烘干程序选择（含热泵低温档）',
            paragraphs: [
              '棉麻用「智能烘干」，化纤用「低温烘」，想立刻穿可选「即穿」档。',
              '新增热泵低温档：温度更低、护衣更好，适合羊毛混纺，耗时约增加 40%。',
            ],
            imageIds: ['turbo-pump'],
          },
          {
            id: 't-safety',
            title: '安全须知',
            paragraphs: ['沾油的衣物不要烘干，滤网未装回时机器不会启动。'],
            imageIds: ['shared-safety'],
          },
        ],
        assets: ['turbo-door', 'turbo-lint', 'shared-filter', 'shared-safety', 'turbo-pump'].map(ref),
      },
    ],
  },
]

export function getTheme(id: string): Theme | undefined {
  return THEMES.find((t) => t.id === id)
}

export function getVersion(themeId: string, version: number) {
  return getTheme(themeId)?.versions.find((v) => v.version === version)
}

/** 演示台控制：哪些配图在「服务器」上缺失（返回 500） */
export const DEFAULT_BROKEN_ASSETS = ['turbo-pump']
