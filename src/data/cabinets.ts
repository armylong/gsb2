/**
 * 两只虚构样柜的数据。
 * 几何只是示意形状；规则描述「谁挡住谁、什么状态算让出通道」。
 */
import type { CabinetDef } from '../engine/types'

/**
 * 样柜 A：老松立柜
 * 主角是「中横档」：
 * - 正面抽：两扇柜门都得让开（打开或取走二选一），两根前立柱、下层板都要先取
 * - 左侧抽：只被左侧板挡住 —— 换个拆法，卡点只剩左边这一块
 */
export const cabinetA: CabinetDef = {
  id: 'cabinet-a',
  name: '老松立柜（虚构）',
  description: '双开门立柜，练习重点：同一根中横档，正面抽不出、左侧抽只挡一块板。',
  views: {
    front: { viewBox: '0 0 400 380', width: 400, height: 380 },
    side: { viewBox: '0 0 220 380', width: 220, height: 380 },
  },
  parts: [
    {
      id: 'a-back',
      name: '背板',
      kind: 'panel',
      views: {
        front: { shape: { x: 56, y: 44, w: 288, h: 292 }, labelX: 200, labelY: 60 },
        side: { shape: { x: 182, y: 44, w: 10, h: 292 } },
      },
      removalRoutes: [
        {
          id: 'a-back-r1',
          label: '向后抽出',
          view: 'side',
          conditionGroups: [
            [{ partId: 'a-top', anyOf: ['removed'], label: '顶板已取出' }],
          ],
        },
      ],
      installRoutes: [
        {
          id: 'a-back-i1',
          label: '从后方装回',
          view: 'side',
          conditionGroups: [
            [{ partId: 'a-top', anyOf: ['removed', 'installed', 'open'], label: '背板先于顶板归位' }],
          ],
        },
      ],
    },
    {
      id: 'a-left-side',
      name: '左侧板',
      kind: 'panel',
      views: {
        front: { shape: { x: 30, y: 40, w: 26, h: 300 }, labelX: 18, labelY: 190 },
        side: { shape: { x: 30, y: 40, w: 152, h: 300 }, labelX: 100, labelY: 200 },
      },
      removalRoutes: [
        {
          id: 'a-left-r1',
          label: '向左侧移走（外螺丝固定，内部件不影响）',
          view: 'side',
          conditionGroups: [
            [{ partId: 'a-stile-l', anyOf: ['removed'], label: '左前立柱已取出（立柱压住侧板前口）' }],
          ],
        },
      ],
      installRoutes: [
        {
          id: 'a-left-i1',
          label: '从左侧装回',
          view: 'side',
          conditionGroups: [
            [{ partId: 'a-stile-l', anyOf: ['removed'], label: '左前立柱尚未装回' }],
          ],
        },
      ],
    },
    {
      id: 'a-right-side',
      name: '右侧板',
      kind: 'panel',
      views: {
        front: { shape: { x: 344, y: 40, w: 26, h: 300 }, labelX: 382, labelY: 190 },
      },
      removalRoutes: [
        {
          id: 'a-right-r1',
          label: '向右侧移走',
          view: 'side',
          conditionGroups: [
            [{ partId: 'a-stile-r', anyOf: ['removed'], label: '右前立柱已取出' }],
          ],
        },
      ],
      installRoutes: [
        {
          id: 'a-right-i1',
          label: '从右侧装回',
          view: 'side',
          conditionGroups: [
            [{ partId: 'a-stile-r', anyOf: ['removed'], label: '右前立柱尚未装回' }],
          ],
        },
      ],
    },
    {
      id: 'a-top',
      name: '顶板',
      kind: 'panel',
      views: {
        front: { shape: { x: 30, y: 20, w: 340, h: 24 }, labelX: 200, labelY: 16 },
        side: { shape: { x: 30, y: 20, w: 152, h: 24 } },
      },
      removalRoutes: [
        { id: 'a-top-r1', label: '向上抬起', view: 'side', conditionGroups: [] },
      ],
      installRoutes: [
        { id: 'a-top-i1', label: '自上而下装回', view: 'side', conditionGroups: [] },
      ],
    },
    {
      id: 'a-bottom',
      name: '底板',
      kind: 'panel',
      views: {
        front: { shape: { x: 30, y: 336, w: 340, h: 24 }, labelX: 200, labelY: 368 },
        side: { shape: { x: 30, y: 336, w: 152, h: 24 } },
      },
      removalRoutes: [
        { id: 'a-bottom-r1', label: '向下落出', view: 'side', conditionGroups: [] },
      ],
      installRoutes: [
        { id: 'a-bottom-i1', label: '自下而上装回', view: 'side', conditionGroups: [] },
      ],
    },
    {
      id: 'a-stile-l',
      name: '左前立柱',
      kind: 'stile',
      views: {
        front: { shape: { x: 56, y: 44, w: 18, h: 292 }, labelX: 50, labelY: 120 },
        side: { shape: { x: 30, y: 44, w: 10, h: 292 } },
      },
      removalRoutes: [
        {
          id: 'a-stile-l-r1',
          label: '正面取走',
          view: 'front',
          conditionGroups: [
            [{ partId: 'a-door-l', anyOf: ['open', 'removed'], label: '左柜门打开或取走' }],
          ],
        },
      ],
      installRoutes: [
        {
          id: 'a-stile-l-i1',
          label: '正面装回',
          view: 'front',
          conditionGroups: [
            [{ partId: 'a-door-l', anyOf: ['open', 'removed'], label: '左柜门处于打开或已取走' }],
          ],
        },
      ],
    },
    {
      id: 'a-stile-r',
      name: '右前立柱',
      kind: 'stile',
      views: {
        front: { shape: { x: 326, y: 44, w: 18, h: 292 }, labelX: 350, labelY: 120 },
      },
      removalRoutes: [
        {
          id: 'a-stile-r-r1',
          label: '正面取走',
          view: 'front',
          conditionGroups: [
            [{ partId: 'a-door-r', anyOf: ['open', 'removed'], label: '右柜门打开或取走' }],
          ],
        },
      ],
      installRoutes: [
        {
          id: 'a-stile-r-i1',
          label: '正面装回',
          view: 'front',
          conditionGroups: [
            [{ partId: 'a-door-r', anyOf: ['open', 'removed'], label: '右柜门处于打开或已取走' }],
          ],
        },
      ],
    },
    {
      id: 'a-rail',
      name: '中横档',
      kind: 'rail',
      views: {
        front: { shape: { x: 74, y: 168, w: 252, h: 22 }, labelX: 200, labelY: 162 },
        side: { shape: { x: 40, y: 168, w: 132, h: 22 }, labelX: 106, labelY: 162 },
      },
      removalRoutes: [
        {
          id: 'a-rail-front',
          label: '正面水平抽出',
          view: 'front',
          conditionGroups: [
            [{ partId: 'a-door-l', anyOf: ['open', 'removed'], label: '左柜门打开或取走（二选一）' }],
            [{ partId: 'a-door-r', anyOf: ['open', 'removed'], label: '右柜门打开或取走（二选一）' }],
            [{ partId: 'a-stile-l', anyOf: ['removed'], label: '左前立柱已取出' }],
            [{ partId: 'a-stile-r', anyOf: ['removed'], label: '右前立柱已取出' }],
          ],
        },
        {
          id: 'a-rail-left',
          label: '向左侧抽出',
          view: 'side',
          conditionGroups: [
            [{ partId: 'a-left-side', anyOf: ['removed'], label: '左侧板已取走' }],
          ],
        },
        {
          id: 'a-rail-right',
          label: '向右侧抽出',
          view: 'side',
          conditionGroups: [
            [{ partId: 'a-right-side', anyOf: ['removed'], label: '右侧板已取走' }],
          ],
        },
      ],
      installRoutes: [
        {
          id: 'a-rail-ifront',
          label: '正面水平装回',
          view: 'front',
          conditionGroups: [
            [{ partId: 'a-door-l', anyOf: ['open', 'removed'], label: '左柜门打开或取走（二选一）' }],
            [{ partId: 'a-door-r', anyOf: ['open', 'removed'], label: '右柜门打开或取走（二选一）' }],
            [{ partId: 'a-stile-l', anyOf: ['removed'], label: '左前立柱尚未装回' }],
            [{ partId: 'a-stile-r', anyOf: ['removed'], label: '右前立柱尚未装回' }],
          ],
        },
        {
          id: 'a-rail-ileft',
          label: '从左侧装回',
          view: 'side',
          conditionGroups: [
            [{ partId: 'a-left-side', anyOf: ['removed'], label: '左侧板尚未装回' }],
          ],
        },
      ],
      // 横档归位后会挡住层板的装回槽口 → 重装提前预警
      installBlocks: ['a-shelf'],
    },
    {
      id: 'a-shelf',
      name: '下层板',
      kind: 'shelf',
      views: {
        front: { shape: { x: 74, y: 250, w: 252, h: 14 }, labelX: 200, labelY: 276 },
        side: { shape: { x: 40, y: 250, w: 132, h: 14 } },
      },
      removalRoutes: [
        {
          id: 'a-shelf-r1',
          label: '正面抽出（槽口被横档压住，须先取横档）',
          view: 'front',
          conditionGroups: [
            [{ partId: 'a-rail', anyOf: ['removed'], label: '中横档已取出（压住层板槽口）' }],
          ],
        },
      ],
      installRoutes: [
        {
          id: 'a-shelf-i1',
          label: '正面装回（必须先于横档）',
          view: 'front',
          conditionGroups: [
            [{ partId: 'a-rail', anyOf: ['removed'], label: '中横档尚未装回（否则槽口被挡）' }],
          ],
        },
      ],
    },
    {
      id: 'a-door-l',
      name: '左柜门',
      kind: 'door',
      openable: true,
      views: {
        front: {
          shape: { x: 58, y: 46, w: 138, h: 288, rx: 4 },
          openShape: { x: -78, y: 46, w: 138, h: 288, rx: 4 },
          labelX: 126, labelY: 200,
        },
        side: { shape: { x: 26, y: 46, w: 8, h: 288 } },
      },
      removalRoutes: [
        { id: 'a-door-l-r1', label: '抬离合页取走', view: 'front', conditionGroups: [] },
      ],
      installRoutes: [
        { id: 'a-door-l-i1', label: '挂回合页', view: 'front', conditionGroups: [] },
      ],
    },
    {
      id: 'a-door-r',
      name: '右柜门',
      kind: 'door',
      openable: true,
      views: {
        front: {
          shape: { x: 204, y: 46, w: 138, h: 288, rx: 4 },
          openShape: { x: 440, y: 46, w: 138, h: 288, rx: 4 },
          labelX: 274, labelY: 200,
        },
      },
      removalRoutes: [
        { id: 'a-door-r-r1', label: '抬离合页取走', view: 'front', conditionGroups: [] },
      ],
      installRoutes: [
        { id: 'a-door-r-i1', label: '挂回合页', view: 'front', conditionGroups: [] },
      ],
    },
  ],
}

/**
 * 样柜 B：壁挂吊柜（虚构）
 * 练习重点：上翻活动盖「打开」就让出通道，不必整件取走；
 * 但抽屉盒是硬条件——盖打开了也还是得先把抽屉拿出来。
 */
export const cabinetB: CabinetDef = {
  id: 'cabinet-b',
  name: '壁挂吊柜（虚构）',
  description: '上翻门吊柜，练习重点：活动盖打开即让通道，硬条件与二选一条件并存。',
  views: {
    front: { viewBox: '0 0 400 340', width: 400, height: 340 },
    side: { viewBox: '0 0 220 340', width: 220, height: 340 },
  },
  parts: [
    {
      id: 'b-back',
      name: '背板',
      kind: 'panel',
      views: {
        front: { shape: { x: 54, y: 64, w: 292, h: 252 } },
        side: { shape: { x: 172, y: 44, w: 10, h: 272 } },
      },
      removalRoutes: [
        { id: 'b-back-r1', label: '向后取出', view: 'side', conditionGroups: [] },
      ],
      installRoutes: [
        { id: 'b-back-i1', label: '从后方装回', view: 'side', conditionGroups: [] },
      ],
    },
    {
      id: 'b-left-side',
      name: '左侧板',
      kind: 'panel',
      views: {
        front: { shape: { x: 30, y: 40, w: 24, h: 280 }, labelX: 16, labelY: 180 },
        side: { shape: { x: 30, y: 40, w: 142, h: 280 }, labelX: 100, labelY: 190 },
      },
      removalRoutes: [
        { id: 'b-left-r1', label: '向左侧移走（外螺丝固定）', view: 'side', conditionGroups: [] },
      ],
      installRoutes: [
        { id: 'b-left-i1', label: '从左侧装回', view: 'side', conditionGroups: [] },
      ],
    },
    {
      id: 'b-right-side',
      name: '右侧板',
      kind: 'panel',
      views: {
        front: { shape: { x: 346, y: 40, w: 24, h: 280 }, labelX: 384, labelY: 180 },
      },
      removalRoutes: [
        { id: 'b-right-r1', label: '向右侧移走', view: 'side', conditionGroups: [] },
      ],
      installRoutes: [
        { id: 'b-right-i1', label: '从右侧装回', view: 'side', conditionGroups: [] },
      ],
    },
    {
      id: 'b-top',
      name: '顶板',
      kind: 'panel',
      views: {
        front: { shape: { x: 30, y: 20, w: 340, h: 22 }, labelX: 200, labelY: 16 },
        side: { shape: { x: 30, y: 20, w: 142, h: 22 } },
      },
      removalRoutes: [
        { id: 'b-top-r1', label: '向上抬起', view: 'side', conditionGroups: [] },
      ],
      installRoutes: [
        { id: 'b-top-i1', label: '自上而下装回', view: 'side', conditionGroups: [] },
      ],
    },
    {
      id: 'b-bottom',
      name: '底板',
      kind: 'panel',
      views: {
        front: { shape: { x: 30, y: 298, w: 340, h: 22 }, labelX: 200, labelY: 332 },
        side: { shape: { x: 30, y: 298, w: 142, h: 22 } },
      },
      removalRoutes: [
        { id: 'b-bottom-r1', label: '向下落出', view: 'side', conditionGroups: [] },
      ],
      installRoutes: [
        { id: 'b-bottom-i1', label: '自下而上装回', view: 'side', conditionGroups: [] },
      ],
    },
    {
      id: 'b-flap',
      name: '上翻活动盖',
      kind: 'flap',
      openable: true,
      views: {
        front: {
          shape: { x: 54, y: 44, w: 292, h: 20, rx: 4 },
          openShape: { x: 54, y: 4, w: 292, h: 14, rx: 4 },
          labelX: 200, labelY: 40,
        },
        side: {
          shape: { x: 30, y: 44, w: 142, h: 12 },
          openShape: { x: 30, y: 14, w: 142, h: 10 },
        },
      },
      removalRoutes: [
        { id: 'b-flap-r1', label: '连铰链一起取走', view: 'front', conditionGroups: [] },
      ],
      installRoutes: [
        { id: 'b-flap-i1', label: '铰链装回', view: 'front', conditionGroups: [] },
      ],
    },
    {
      id: 'b-rail',
      name: '内横档',
      kind: 'rail',
      views: {
        front: { shape: { x: 70, y: 150, w: 260, h: 18 }, labelX: 200, labelY: 144 },
        side: { shape: { x: 40, y: 150, w: 122, h: 18 }, labelX: 100, labelY: 144 },
      },
      removalRoutes: [
        {
          id: 'b-rail-front',
          label: '正面抽出',
          view: 'front',
          conditionGroups: [
            // 二选一：打开就够，不必整件取走
            [{ partId: 'b-flap', anyOf: ['open', 'removed'], label: '上翻盖打开或取走（打开即可）' }],
            // 硬条件：盖打开了也不能省
            [{ partId: 'b-drawer', anyOf: ['removed'], label: '抽屉盒已取出' }],
          ],
        },
        {
          id: 'b-rail-left',
          label: '向左侧抽出',
          view: 'side',
          conditionGroups: [
            [{ partId: 'b-left-side', anyOf: ['removed'], label: '左侧板已取走' }],
          ],
        },
        {
          id: 'b-rail-right',
          label: '向右侧抽出',
          view: 'side',
          conditionGroups: [
            [{ partId: 'b-right-side', anyOf: ['removed'], label: '右侧板已取走' }],
          ],
        },
      ],
      installRoutes: [
        {
          id: 'b-rail-ifront',
          label: '正面装回',
          view: 'front',
          conditionGroups: [
            [{ partId: 'b-flap', anyOf: ['open', 'removed'], label: '上翻盖打开或取走（打开即可）' }],
          ],
        },
        {
          id: 'b-rail-ileft',
          label: '从左侧装回',
          view: 'side',
          conditionGroups: [
            [{ partId: 'b-left-side', anyOf: ['removed'], label: '左侧板尚未装回' }],
          ],
        },
      ],
      installBlocks: ['b-drawer'],
    },
    {
      id: 'b-drawer',
      name: '抽屉盒',
      kind: 'shelf',
      views: {
        front: { shape: { x: 70, y: 210, w: 260, h: 70, rx: 3 }, labelX: 200, labelY: 250 },
        side: { shape: { x: 40, y: 210, w: 122, h: 70, rx: 3 } },
      },
      removalRoutes: [
        {
          id: 'b-drawer-r1',
          label: '正面拉出',
          view: 'front',
          conditionGroups: [
            [{ partId: 'b-flap', anyOf: ['open', 'removed'], label: '上翻盖打开或取走（打开即可）' }],
          ],
        },
      ],
      installRoutes: [
        {
          id: 'b-drawer-i1',
          label: '正面推回（须先于内横档）',
          view: 'front',
          conditionGroups: [
            [{ partId: 'b-flap', anyOf: ['open', 'removed'], label: '上翻盖打开或取走' }],
            [{ partId: 'b-rail', anyOf: ['removed'], label: '内横档尚未装回' }],
          ],
        },
      ],
    },
  ],
}

export const cabinets: CabinetDef[] = [cabinetA, cabinetB]
