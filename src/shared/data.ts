/**
 * 本地演示数据集：农贸批发摊位 / 电子价签。
 * 备注字段刻意覆盖中文、全角符号与半角特殊字符（< > & " ' 等），
 * 用于验证加固后「含特殊符号的合法备注 100% 无损」。
 */
import type { Stall, TagView } from './types';

export const STALLS: Stall[] = [
  {
    id: 'S001',
    name: '绿源蔬菜摊',
    category: '蔬菜',
    product: '上海青（青菜）',
    price: 2.5,
    unit: '元/斤',
    origin: '山东寿光 · 凌晨直采',
    note: '今日特价：青菜 ¥2.50/斤；买满 30 元送小葱 1 把（限 18:00 前）。备注：A&B 档分开装，介意“菜叶发黄”者慎拍；认证标识 <放心菜>。',
    slogan: '清晨带露 · 当日直供',
  },
  {
    id: 'S002',
    name: '山田果蔬行',
    category: '蔬菜',
    product: '番茄（西红柿）',
    price: 4.8,
    unit: '元/斤',
    origin: '云南元谋 · 大棚基地',
    note: '沙瓤番茄，生吃酸甜；挑“带白霜、蒂部新鲜”的。提示：净重 ≥ 2.5kg 起批，破损包赔 <鲜达> 渠道。',
    slogan: '沙瓤自然熟 · 酸甜有味道',
  },
  {
    id: 'S003',
    name: '黑土猪肉档',
    category: '肉禽',
    product: '土猪五花肉',
    price: 28.0,
    unit: '元/斤',
    origin: '黑龙江绥化 · 冷鲜分割',
    note: '冷链 0–4℃ 配送；分层五花肉适合红烧/扣肉。合法特殊符号测试：价格区间 25~32 元/斤，含 & 与 "双引号"、\'单引号\'。',
    slogan: '黑土慢养 · 冷鲜不冷冻',
  },
  {
    id: 'S004',
    name: '周记牛羊肉',
    category: '肉禽',
    product: '内蒙古羊腿肉',
    price: 56.0,
    unit: '元/斤',
    origin: '内蒙古锡林郭勒',
    note: '整腿分割，可代切薄片；预订需提前 2 小时。备注含括号（清真屠宰）与斜杠：草饲/谷饲可选。',
    slogan: '草原散养 · 鲜香不膻',
  },
  {
    id: 'S005',
    name: '海港水产铺',
    category: '水产',
    product: '基围虾（活鲜）',
    price: 42.0,
    unit: '元/斤',
    origin: '广东湛江 · 活虾车到店',
    note: '活虾充氧打包，到家可核对活力；死亡超 10% 按比例退款。注意：海鲜过敏者请绕行！',
    slogan: '活蹦乱跳 · 码头直供',
  },
  {
    id: 'S006',
    name: '清江鱼摊',
    category: '水产',
    product: '草鱼（现杀）',
    price: 12.8,
    unit: '元/斤',
    origin: '湖北洪湖 · 清水养殖',
    note: '可代杀、去鳞、片鱼；鱼刺提示：老人儿童建议选鱼腹段。计价含加工费 1 元/条。',
    slogan: '清水活鱼 · 现杀现称',
  },
  {
    id: 'S007',
    name: '岭南鲜果栈',
    category: '水果',
    product: '桂味荔枝',
    price: 18.8,
    unit: '元/斤',
    origin: '广东增城 · 果园直发',
    note: '桂味小核、带桂花香气；冷链泡沫箱+冰袋。合法备注：规格 5 斤/箱，坏果率 > 5% 包赔（含 <特级> 标记）。',
    slogan: '一日色变 · 两日香变',
  },
  {
    id: 'S008',
    name: '新疆瓜果王',
    category: '水果',
    product: '西州蜜哈密瓜',
    price: 6.5,
    unit: '元/斤',
    origin: '新疆吐鲁番 · 光照 16 小时',
    note: '单果 3–4 斤，糖度 16°+；切开即食，冷藏更佳。团购 10 个以上享 9 折。',
    slogan: '日照充足 · 甜到心头',
  },
  {
    id: 'S009',
    name: '金穗粮油店',
    category: '粮油',
    product: '五常大米（稻花香）',
    price: 7.9,
    unit: '元/斤',
    origin: '黑龙江五常 · 当年新米',
    note: '真空包装 10 斤/袋；煮饭米水比 1:1.2，焖 10 分钟更糯。批次号可追溯。',
    slogan: '一餐五常米 · 浑忘酒肉香',
  },
  {
    id: 'S010',
    name: '田园蛋奶站',
    category: '蛋奶',
    product: '散养土鸡蛋',
    price: 0.9,
    unit: '元/枚',
    origin: '浙江安吉 · 林下散养',
    note: '30 枚/托盘；蛋黄橙红、蛋清浓稠。易碎品，请轻拿轻放；破损 1 枚补 1 枚。',
    slogan: '林下跑山鸡 · 蛋香更浓郁',
  },
  {
    id: 'S011',
    name: '豆制品作坊',
    category: '豆制品',
    product: '卤水老豆腐',
    price: 3.5,
    unit: '元/块',
    origin: '本地作坊 · 当日现做',
    note: '每日 6:00 出炉，售完即止；可做麻婆豆腐/煎豆腐。含特殊符号备注测试：火候「嫩/老」可选，电话 138-****-0000。',
    slogan: '当日卤水 · 豆香纯正',
  },
  {
    id: 'S012',
    name: '便民调味摊',
    category: '调味',
    product: '手工石磨芝麻酱',
    price: 15.0,
    unit: '元/瓶',
    origin: '河南驻马店 · 石磨工艺',
    note: '280g/瓶，拌面/火锅蘸料皆宜；开封后冷藏，30 天内食用。配料：芝麻、少许盐（无添加）。',
    slogan: '石磨慢研 · 醇香细腻',
  },
];

export const CATEGORIES: string[] = ['全部', ...Array.from(new Set(STALLS.map((s) => s.category)))];

export function stallById(id: string): Stall | undefined {
  return STALLS.find((s) => s.id === id);
}

/** 由摊位档案生成初始价签工作视图（深拷贝，避免污染种子数据） */
export function initialTag(stall: Stall): TagView {
  return {
    stallId: stall.id,
    product: stall.product,
    price: stall.price,
    unit: stall.unit,
    origin: stall.origin,
    note: stall.note,
    slogan: stall.slogan,
    updatedAt: Date.now(),
  };
}

export function initialTags(): Record<string, TagView> {
  const map: Record<string, TagView> = {};
  for (const s of STALLS) map[s.id] = initialTag(s);
  return map;
}
