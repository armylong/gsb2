import type { Rubbing, Site, SourceInfo, SourceId } from './types'

/**
 * 本文件全部为虚构数据：人名、地名、编号、题记文字均为演示而编造，
 * 不对应任何真实藏品或出土地。
 */

export const SOURCES: Record<SourceId, SourceInfo> = {
  jia: { id: 'jia', name: '甲阁石刻馆', short: '甲阁' },
  yi: { id: 'yi', name: '乙斋拓本库', short: '乙斋' },
  bing: { id: 'bing', name: '丙院考古组', short: '丙院' },
}

/** 出土地：含三组同名地点，靠所属道/州区分 */
export const SITES: Site[] = [
  { id: 'site-longmen-hd', name: '龙门镇', region: '河东道·蒲州', note: '同名地点之一，以北朝龛像闻名（虚构）' },
  { id: 'site-longmen-jn', name: '龙门镇', region: '剑南道·益州', note: '与河东道龙门镇同名，唐代驿路题记较多（虚构）' },
  { id: 'site-shixia-hb', name: '石峡村', region: '河北道·易州', note: '同名地点之一（虚构）' },
  { id: 'site-shixia-ln', name: '石峡村', region: '岭南道·潮州', note: '与河北道石峡村同名（虚构）' },
  { id: 'site-baima-dj', name: '白马寺', region: '东京·洛阳县', note: '同名地点之一（虚构）' },
  { id: 'site-baima-xj', name: '白马寺', region: '西京·长安县', note: '与东京白马寺同名（虚构）' },
  { id: 'site-yunju', name: '云居山', region: '江南西道·洪州' },
  { id: 'site-qinglong', name: '青龙洞', region: '山南东道·襄州' },
]

export const ERA_ORDER = ['东汉', '北魏', '隋', '唐', '北宋', '元', '明', '清']

export const RUBBINGS: Rubbing[] = [
  {
    id: 'R-0001',
    era: '北魏',
    siteId: 'site-longmen-hd',
    relation: 'single',
    versions: [
      {
        source: 'jia',
        catalogNo: 'JX-0101',
        title: '龙门造像记',
        inscriptions: [{ text: '永平二年四月十五日比丘慧成为亡父造石像一区' }],
        note: '登记条目仅录标题，题字据拓片全文补录。',
      },
    ],
  },
  {
    id: 'R-0002',
    era: '唐',
    siteId: 'site-longmen-jn',
    relation: 'single',
    versions: [
      {
        source: 'jia',
        catalogNo: 'JX-0102',
        title: '龙门龛题记',
        inscriptions: [{ text: '开元九年岁次辛酉三月庚辰朔八日题记' }],
      },
    ],
  },
  {
    id: 'R-0003',
    era: '北魏',
    siteId: 'site-longmen-hd',
    relation: 'single',
    // 缺字命中示例：登记标题只有半句，题字含 □ 缺字
    versions: [
      {
        source: 'yi',
        catalogNo: 'YC-2031',
        title: '凤□三年造像',
        inscriptions: [{ text: '凤□三年四月八日清信士女为七世父母敬造弥勒像一躯' }],
        note: '原登记只抄了半句题字，年号第二字漫漶，以 □ 占位。',
      },
    ],
  },
  {
    id: 'R-0004',
    era: '隋',
    siteId: 'site-shixia-hb',
    relation: 'single',
    // 两种读法示例
    versions: [
      {
        source: 'jia',
        catalogNo: 'JX-0104',
        title: '龙潜岩题记',
        inscriptions: [
          {
            text: '开皇六年龙潜□□记',
            altText: '开皇六年龙潜岩题记',
            altNote: '「岩题」二字石花侵蚀，今拓作□□；据旧拓本或释「岩题」。',
          },
        ],
      },
    ],
  },
  {
    id: 'R-0005',
    era: '唐',
    siteId: 'site-shixia-ln',
    relation: 'single',
    versions: [
      {
        source: 'bing',
        catalogNo: 'BC-3005',
        title: '石桥铭',
        inscriptions: [{ text: '元和十四年潮州刺史□氏立石于石桥之南' }],
        note: '登记标题只剩三字。',
      },
    ],
  },
  {
    id: 'R-0006',
    era: '东汉',
    siteId: 'site-baima-dj',
    relation: 'single',
    versions: [
      {
        source: 'yi',
        catalogNo: 'YC-2036',
        title: '谒者陵残碑',
        inscriptions: [{ text: '熹平四年□月甲子谒者□□陵立' }],
      },
    ],
  },
  {
    id: 'R-0007',
    era: '北魏',
    siteId: 'site-yunju',
    relation: 'single',
    // 两种读法示例：搜「太」或「道生」时走异读命中
    versions: [
      {
        source: 'jia',
        catalogNo: 'JX-0107',
        title: '张道生供养龛',
        inscriptions: [
          {
            text: '大石□□主张□生供养',
            altText: '太□□□主张道生供养',
            altNote: '首字「大／太」、施主名第三字诸家释读不一，详情中分别标注命中读法。',
          },
        ],
      },
    ],
  },
  {
    id: 'R-0008',
    era: '唐',
    siteId: 'site-baima-xj',
    relation: 'single',
    versions: [
      {
        source: 'bing',
        catalogNo: 'BC-3008',
        title: '废寺钟题记',
        inscriptions: [{ text: '会昌五年废寺□钟僧众徙东都题记' }],
      },
    ],
  },
  {
    id: 'R-0009',
    era: '北宋',
    siteId: 'site-qinglong',
    relation: 'single',
    versions: [
      {
        source: 'yi',
        catalogNo: 'YC-2039',
        title: '洞主施财记',
        inscriptions: [{ text: '元符二年庚辰正月洞主李某施财重妆圣像' }],
      },
    ],
  },
  {
    id: 'R-0010',
    era: '唐',
    siteId: 'site-yunju',
    // 确认同件：两个来源各有编号，列表合并为一行，可切换来源版字段
    relation: 'merged',
    note: '两版尺寸、书迹、行款一致，考订为同一经幢，合并展示。',
    versions: [
      {
        source: 'jia',
        catalogNo: 'JX-0110',
        title: '云居寺经幢',
        inscriptions: [{ text: '大和三年八月辛亥建幢于寺门之东' }],
      },
      {
        source: 'yi',
        catalogNo: 'YC-2040',
        title: '云居山经幢题记',
        inscriptions: [{ text: '大和三年八月辛亥建幢于寺门之东' }],
        note: '乙斋只录了半句题名，编号与甲阁不同。',
      },
    ],
  },
  {
    id: 'R-0011',
    era: '元',
    siteId: 'site-qinglong',
    // 未确认配对（上）：与 R-0012 可能是同件，结果里各自保留
    relation: 'uncertain',
    note: '与丙院 BC-3012 疑为同件，字口不合，暂不合并。',
    versions: [
      {
        source: 'jia',
        catalogNo: 'JX-0117',
        title: '青龙洞造像',
        inscriptions: [{ text: '至正七年丁亥冬妆塑记' }],
      },
    ],
  },
  {
    id: 'R-0012',
    era: '元',
    siteId: 'site-qinglong',
    // 未确认配对（下）
    relation: 'uncertain',
    note: '与甲阁 JX-0117 疑为同件，缺字较多，待访原石比对。',
    versions: [
      {
        source: 'bing',
        catalogNo: 'BC-3012',
        title: '妆塑残碑',
        inscriptions: [{ text: '至正七年冬□□妆塑' }],
      },
    ],
  },
  {
    id: 'R-0013',
    era: '明',
    siteId: 'site-longmen-hd',
    relation: 'single',
    versions: [
      {
        source: 'jia',
        catalogNo: 'JX-0113',
        title: '重修龙王庙碑',
        inscriptions: [{ text: '嘉靖二十一年岁次壬寅重修龙王庙碑' }],
      },
    ],
  },
  {
    id: 'R-0014',
    era: '清',
    siteId: 'site-shixia-hb',
    relation: 'single',
    versions: [
      {
        source: 'yi',
        catalogNo: 'YC-2044',
        title: '重修石峡关记',
        inscriptions: [{ text: '乾隆三十六年岁次辛卯重修石峡关记' }],
      },
    ],
  },
  {
    id: 'R-0015',
    era: '唐',
    siteId: 'site-baima-dj',
    relation: 'single',
    versions: [
      {
        source: 'jia',
        catalogNo: 'JX-0115',
        title: '太子造像记',
        inscriptions: [{ text: '麟德二年皇太子造像一铺并二菩萨' }],
      },
    ],
  },
  {
    id: 'R-0016',
    era: '北魏',
    siteId: 'site-shixia-hb',
    relation: 'single',
    versions: [
      {
        source: 'bing',
        catalogNo: 'BC-3016',
        title: '九躯造像记',
        inscriptions: [
          {
            text: '正光五年□月造像九躯',
            altText: '正光五年五月造像九躯',
            altNote: '月份字残，旧账补「五」字，仍两存。',
          },
        ],
      },
    ],
  },
  {
    id: 'R-0017',
    era: '隋',
    siteId: 'site-baima-xj',
    relation: 'single',
    versions: [
      {
        source: 'jia',
        catalogNo: 'JX-0118',
        title: '舍利塔下铭',
        inscriptions: [{ text: '仁寿二年正月十五日舍利塔下铭' }],
      },
    ],
  },
  {
    id: 'R-0018',
    era: '北宋',
    siteId: 'site-yunju',
    relation: 'single',
    versions: [
      {
        source: 'bing',
        catalogNo: 'BC-3018',
        title: '铸钟题记',
        inscriptions: [{ text: '治平四年铸钟一口永镇山门' }],
      },
    ],
  },
  {
    id: 'R-0019',
    era: '明',
    siteId: 'site-qinglong',
    relation: 'single',
    versions: [
      {
        source: 'jia',
        catalogNo: 'JX-0119',
        title: '洞前修路记',
        inscriptions: [{ text: '万历十年秋洞前修路记' }],
      },
    ],
  },
  {
    id: 'R-0020',
    era: '清',
    siteId: 'site-longmen-jn',
    relation: 'single',
    versions: [
      {
        source: 'yi',
        catalogNo: 'YC-2050',
        title: '渡口义田碑',
        inscriptions: [{ text: '嘉庆十八年渡口义田碑村民公立' }],
      },
    ],
  },
  {
    id: 'R-0021',
    era: '唐',
    siteId: 'site-shixia-ln',
    relation: 'single',
    versions: [
      {
        source: 'jia',
        catalogNo: 'JX-0121',
        title: '贡道题记',
        inscriptions: [{ text: '天宝七载南海郡贡荔枝道题记' }],
      },
    ],
  },
  {
    id: 'R-0022',
    era: '东汉',
    siteId: 'site-yunju',
    relation: 'single',
    versions: [
      {
        source: 'yi',
        catalogNo: 'YC-2052',
        title: '孝子阙残字',
        inscriptions: [
          {
            text: '建宁三年孝子□□阙',
            altText: '建宁三年孝子董公阙',
            altNote: '缺字或据旧藏剪裱本补「董公」二字，未敢遽定。',
          },
        ],
      },
    ],
  },
  {
    id: 'R-0023',
    era: '元',
    siteId: 'site-baima-dj',
    relation: 'single',
    versions: [
      {
        source: 'bing',
        catalogNo: 'BC-3023',
        title: '寺产碑',
        inscriptions: [{ text: '延祐六年寺产碑常住置田三段' }],
      },
    ],
  },
  {
    id: 'R-0024',
    era: '清',
    siteId: 'site-baima-xj',
    relation: 'single',
    versions: [
      {
        source: 'jia',
        catalogNo: 'JX-0124',
        title: '学堂改建碑',
        inscriptions: [{ text: '光绪二十九年学堂改建碑' }],
      },
    ],
  },
]
