/**
 * 本地假化验读数（无后端）。
 * 所有记录以“基准单位”存储原始读数，切换显示单位时实时换算，
 * 显示精度由单位的 digits 决定；舍入规则见 ./format.ts。
 */

export type GroupId = 'temperature' | 'length';

export interface DisplayUnit {
  code: string;
  name: string;
  symbol: string;
  /** 该单位下默认保留的小数位（显示精度） */
  digits: number;
  /** 基准单位数值 -> 该显示单位数值 */
  fromBase: (base: number) => number;
}

export interface RoundingDemo {
  /** 原始数值（与单位无关的纯数字示例） */
  raw: number;
  /** 保留小数位 */
  digits: number;
  /** 示例说明 */
  note: string;
}

export interface ReadingRecord {
  id: string;
  sample: string;
  item: string;
  /** 原始读数，基准单位 */
  baseValue: number;
  instrument: string;
  measuredAt: string;
  remark?: string;
}

export interface ReadingGroup {
  id: GroupId;
  label: string;
  description: string;
  baseUnitLabel: string;
  units: DisplayUnit[];
  records: ReadingRecord[];
  roundingDemos: RoundingDemo[];
}

const celsiusToFahrenheit = (c: number) => c * (9 / 5) + 32;
const celsiusToKelvin = (c: number) => c + 273.15;

export const READING_GROUPS: ReadingGroup[] = [
  {
    id: 'temperature',
    label: '温度',
    description: '恒温槽 / 培养箱 / 冷链探头的温度校准与巡检读数，基准单位摄氏度 °C。',
    baseUnitLabel: '°C（摄氏度）',
    units: [
      { code: 'c', name: '摄氏度', symbol: '°C', digits: 2, fromBase: (v) => v },
      { code: 'f', name: '华氏度', symbol: '°F', digits: 2, fromBase: celsiusToFahrenheit },
      { code: 'k', name: '开尔文', symbol: 'K', digits: 2, fromBase: celsiusToKelvin },
    ],
    records: [
      {
        id: 'T-2401',
        sample: 'QC-2601-01',
        item: '恒温槽校准点',
        baseValue: 21.5678,
        instrument: '数显恒温槽 HT-03',
        measuredAt: '08:12',
        remark: '与标准铂电阻比对',
      },
      {
        id: 'T-2402',
        sample: 'QC-2601-02',
        item: '培养箱温度',
        baseValue: 36.5678,
        instrument: '培养箱 INC-12',
        measuredAt: '08:40',
      },
      {
        id: 'T-2403',
        sample: 'QC-2601-03',
        item: '冷链冰柜',
        baseValue: -18.246,
        instrument: '低温探头 CLD-07',
        measuredAt: '09:05',
        remark: '门封开启后复测',
      },
      {
        id: 'T-2404',
        sample: 'QC-2601-04',
        item: '高压灭菌锅',
        baseValue: 121.333,
        instrument: '灭菌锅 AUTO-02',
        measuredAt: '09:30',
      },
      {
        id: 'T-2405',
        sample: 'QC-2601-05',
        item: '水浴锅近沸点',
        baseValue: 99.996,
        instrument: '水浴锅 WB-01',
        measuredAt: '10:02',
        remark: '连续进位舍入样例',
      },
      {
        id: 'T-2406',
        sample: 'CRM-MP-01',
        item: '熔点标准物质',
        baseValue: 0.0049,
        instrument: '标准铂电阻 SPRT-1',
        measuredAt: '10:20',
        remark: '0 °C 冰点核查',
      },
    ],
    roundingDemos: [
      { raw: 23.456, digits: 2, note: '第三位 6 进一：23.456 → 23.46' },
      { raw: 36.5678, digits: 2, note: '保留两位小数：36.5678 → 36.57' },
      { raw: 99.996, digits: 2, note: '末位连续进位：99.996 → 100.00' },
      { raw: -18.246, digits: 2, note: '负数按绝对值四舍五入：-18.246 → -18.25' },
      { raw: 0.0049, digits: 2, note: '第三位为 4 舍去：0.0049 → 0.00' },
      { raw: 21.5678, digits: 1, note: '同一读数改一位精度：21.5678 → 21.6' },
    ],
  },
  {
    id: 'length',
    label: '长度',
    description: '量具检定与样品尺寸读数，基准单位毫米 mm；覆盖公制与英制常用单位。',
    baseUnitLabel: 'mm（毫米）',
    units: [
      { code: 'mm', name: '毫米', symbol: 'mm', digits: 2, fromBase: (v) => v },
      { code: 'cm', name: '厘米', symbol: 'cm', digits: 3, fromBase: (v) => v / 10 },
      { code: 'm', name: '米', symbol: 'm', digits: 4, fromBase: (v) => v / 1000 },
      { code: 'in', name: '英寸', symbol: 'in', digits: 4, fromBase: (v) => v / 25.4 },
    ],
    records: [
      {
        id: 'L-1101',
        sample: 'GAGE-BLOCK-12',
        item: '量块检定长度',
        baseValue: 12.3456,
        instrument: '数显卡尺 CAL-01',
        measuredAt: '08:05',
        remark: '分辨率 0.01 mm',
      },
      {
        id: 'L-1102',
        sample: 'TUBE-254',
        item: '管材外径',
        baseValue: 25.4,
        instrument: '千分尺 MIC-03',
        measuredAt: '08:50',
        remark: '恰好 1 英寸（定义值）',
      },
      {
        id: 'L-1103',
        sample: 'SLIDE-750',
        item: '载玻片长度',
        baseValue: 75.02,
        instrument: '影像仪 VMS-02',
        measuredAt: '09:15',
      },
      {
        id: 'L-1104',
        sample: 'CAL-STD-100',
        item: '卡尺校准点',
        baseValue: 100.004,
        instrument: '量块 comparator CMP-1',
        measuredAt: '09:48',
      },
      {
        id: 'L-1105',
        sample: 'FIBER-125',
        item: '光纤包层直径',
        baseValue: 0.125,
        instrument: '激光测径仪 LDM-01',
        measuredAt: '10:10',
        remark: '0.125 mm = 125 μm',
      },
      {
        id: 'L-1106',
        sample: 'PART-1234',
        item: '样件总长',
        baseValue: 1234.56,
        instrument: '龙门影像机 GANTRY-9',
        measuredAt: '10:42',
      },
    ],
    roundingDemos: [
      { raw: 12.3456, digits: 2, note: '卡尺两位小数：12.3456 → 12.35' },
      { raw: 12.3456, digits: 3, note: '千分尺三位小数：12.3456 → 12.346' },
      { raw: 1.23456, digits: 4, note: '米制四位小数：1.23456 → 1.2346' },
      { raw: 25.4, digits: 3, note: '补零体现精度：25.4 → 25.400' },
      { raw: 0.125, digits: 2, note: '半值进位：0.125 → 0.13' },
      { raw: 75.0249, digits: 2, note: '第三位 4 舍去：75.0249 → 75.02' },
    ],
  },
];

export function getGroup(id: GroupId): ReadingGroup {
  return READING_GROUPS.find((g) => g.id === id) ?? READING_GROUPS[0];
}
