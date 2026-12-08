/**
 * 生成 src/manual/handbook-data.ts —— 一份确定性的“内部单位换算手册”假数据。
 *
 * 为什么用生成器：手册体量要足够大，才能在发布包 / 浏览器开销上
 * 看出“一处静态 import 写法把整本手册拖进首包”的差异。
 * 生成结果（约 680 条规则、十余个量纲）提交在仓库里，构建不依赖本脚本；
 * 改完数据结构后可 `npm run gen:manual` 重新生成。
 *
 * 用法：node scripts/generate-handbook.mjs
 */
import { writeFile, mkdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const outFile = path.join(root, 'src', 'manual', 'handbook-data.ts');

const q = (s) => JSON.stringify(String(s));

/** 把数字格式化为尽量短但可复算的字符串（最多 10 位有效数字，去掉多余 0）。 */
function num(n) {
  if (n === 0) return '0';
  const abs = Math.abs(n);
  if (abs >= 1e9 || abs < 1e-6) return n.toExponential(6).replace(/\.?0+e/, 'e');
  return String(Number(n.toPrecision(10)));
}

/** 示例数值：按规则序号轮换，保证每条规则都有可复算的代入样例。 */
const SAMPLES = [1, 10, 25, 12.5, 100, 0.5, 37.7, 250];
function fmtExample(n) {
  if (!Number.isFinite(n)) return '—';
  return num(Number(n.toPrecision(6)));
}

const TIPS = [
  '换算结果仅作复核参考，仪器原始读数与基准单位记录不得改写。',
  '跨单位复核时先确认量纲，温度类存在零点偏移，不能只乘系数。',
  '显示舍入统一使用四舍五入并补零，避免不同工位小数位不一致。',
  '英制单位注意区分美制与英制口径，本手册体积/压力已标注口径。',
  '若换算结果与仪器内置换算偏差超过末位 1 个字，以检定证书修正值为准。',
  '记录时同时保留原始单位与换算后单位，便于追溯。',
  '系数为定义值的条目（如 1 in = 25.4 mm）属于精确换算，不引入测量误差。',
  '大批量换算建议在读数页切换单位现场核对，不要手工链式连乘。',
  '压力类单位常见绝对压力/表压差异，手册系数均按同一基准定义。',
  '角度类弧度制常用于程序计算，纸质记录仍建议使用度分秒。',
  '能量类卡路里区分热化学卡与国际蒸汽表卡，本手册采用热化学卡 4.184 J。',
  '速度类“节”为航海单位，1 kn = 1 海里/小时 = 0.514444 m/s。',
];

const CHECK_NOTES = [
  '复核时建议反向换算一次，正反结果应在显示精度内一致。',
  '该系数用于读数系统的单位显示，不改变原始采集值。',
  '本条规则与《实验室量值溯源管理规定》附录 B 的单位表一致。',
  '新员工上岗前需能口头复算本条，班组换算手册季度核对一次。',
  '若班组临时使用纸质手册，以本电子版规则编号为准。',
  '涉及检定/校准的读数，换算后仍按原仪器精度报告。',
];

const SECTION_NOTES = {
  temperature: [
    '温度换算必须处理零点偏移：摄氏度与华氏度之间是线性仿射关系，不是单纯倍数。',
    '开尔文是热力学温度基准单位，0 K 为绝对零度；摄氏度与开尔文只差常数 273.15。',
    '兰氏度（°R）是英制绝对温度，与华氏度相差 459.67，与开尔文成 9/5 倍关系。',
    '化验室温通常记录 °C，冷链与灭菌场景注意低温/高温段的舍入方向。',
    '温度读数的精度由探头分辨率决定，换算后不要盲目增加小数位。',
  ],
  length: [
    '长度类全部为线性换算，先折到基准毫米再折到目标单位即可。',
    '英寸、英尺、码、英里与毫米的关系均来自国际码定义（1 in = 25.4 mm 精确）。',
    '微米、纳米常用于粒度/光纤/镀层厚度，注意 1 mm = 1000 μm = 1e6 nm。',
    'mil（密耳）= 千分之一英寸，PCB 与涂层行业常用，1 mil = 0.0254 mm。',
    '卡尺/千分尺读数先按仪器分辨率取位，再做单位换算。',
  ],
  mass: [
    '质量基准单位取克（g）；实验室天平常用 mg 与 μg，贸易与投料常用 kg、t。',
    '磅（lb）与盎司（oz）为国际磅定义：1 lb = 453.59237 g 精确。',
    '格令（gr）用于微量试剂与弹药/珠宝场景，1 gr ≈ 64.79891 mg。',
    '克拉（ct）用于宝石与小剂量标准物质，1 ct = 0.2 g。',
    '注意“重量”在口语中常指质量；天平称量结果按质量单位记录。',
  ],
  volume: [
    '体积基准单位取毫升（mL），1 mL = 1 cm³；升与立方米按 1000 进制。',
    '美制液量盎司/品脱/夸脱/加仑与英制不同，本手册一律采用美制（US customary）。',
    '1 美制加仑 = 3.785411784 L；1 美制液量盎司 ≈ 29.5735 mL。',
    '微量移液常用 μL，1 μL = 0.001 mL = 1 mm³。',
    '容量器皿（容量瓶、移液管）的标称体积以 20 °C 为标准温度。',
  ],
  pressure: [
    '压力基准单位取帕斯卡（Pa）；工程上常用 kPa、MPa、bar。',
    '1 bar = 100000 Pa；1 atm = 101325 Pa（标准大气压定义值）。',
    'psi 为磅力每平方英寸，1 psi ≈ 6894.757 Pa；mmHg 常用于血压与真空度。',
    'mmHg 系数取标准重力下汞柱定义 133.322387415 Pa。',
    '灭菌锅、气瓶读数注意表压与绝对压力的区分，换算系数本身不做压力基准修正。',
  ],
  time: [
    '时间基准单位为秒（s）；min、h、d 为 60/60/24 进制。',
    '年（a）按 365 天的实验室常用口径给出，涉及日历年度时另行按日历核算。',
    '反应时长、恒温保持时间建议同时记录 s 与 min，避免跨班组误解。',
    '毫秒级计时用于动力学与仪器响应测试，注意计时仪器的分辨率。',
  ],
  area: [
    '面积是长度的二次量纲，换算系数为长度系数的平方，不能直接套用长度系数。',
    '1 ha（公顷）= 10000 m²；1 km² = 1e6 m²。',
    '英制面积中 1 in² = 645.16 mm²，1 ft² = 92903.04 mm²。',
    '英亩（ac）用于场地与培养面积，1 ac ≈ 4046.856 m²。',
    '涂布面积、比表面积计算时先统一长度单位再平方。',
  ],
  energy: [
    '能量基准单位为焦耳（J）；1 kWh = 3.6 MJ，是电能计量的常用桥接。',
    '热化学卡路里 1 cal = 4.184 J；营养标签的“大卡”通常是 kcal。',
    '电子伏特（eV）用于光谱与微观能量，1 eV = 1.602176634e-19 J（定义值）。',
    '功率 × 时间得到能量，核对设备能耗时注意 W 与 Wh 的区别。',
  ],
  power: [
    '功率基准单位为瓦特（W = J/s）；kW、MW 为千/百万瓦。',
    '米制马力（PS）= 735.49875 W；英制马力（hp）≈ 745.6999 W，二者不同。',
    'BTU/h 为暖通与灭菌设备常见功率单位，1 BTU/h ≈ 0.293071 W。',
    '设备铭牌功率换算时保留铭牌有效数字，不要过度取位。',
  ],
  force: [
    '力基准单位为牛顿（N = kg·m/s²）。',
    '千克力（kgf）是工程习惯单位，1 kgf = 9.80665 N（标准重力加速度定义）。',
    '磅力（lbf）与达因（dyn）分别来自英制与厘米克秒制，1 lbf ≈ 4.44822 N。',
    '拉伸/挤压试验读数换算时注意传感器标定单位。',
  ],
  speed: [
    '速度基准单位为 m/s；实验室线速度常用 mm/s 与 m/s。',
    'km/h 与 m/s 的换算系数为 1/3.6。',
    '节（kn）是航海/流体单位，1 kn = 0.514444444 m/s。',
    'ft/s 与 mph 为英制速度，1 mph = 0.44704 m/s（精确）。',
  ],
  angle: [
    '角度基准单位为弧度（rad），但纸质记录与仪器面板多用度（°）。',
    '1° = π/180 rad；1 _grad（ gon）= π/200 rad，直角为 100 grad。',
    '角分（′）与角秒（″）为六十进制：1° = 60′ = 3600″。',
    '旋光、折射等光学读数注意度与弧度的场合差异。',
  ],
  frequency: [
    '频率基准单位为赫兹（Hz = 1/s）；kHz/MHz/GHz 为千/百万/十亿赫兹。',
    '转速 rpm 为每分钟转数，1 rpm = 1/60 Hz。',
    'rad/s 是角频率单位，与频率的关系为 ω = 2πf，1 rad/s ≈ 0.159155 Hz。',
    '振荡培养箱、离心机转速建议同时标注 rpm 与对应的 r/s。',
  ],
  density: [
    '密度基准单位为 kg/m³；液体常用 g/cm³（与 g/mL 等值）。',
    '1 g/cm³ = 1000 kg/m³。',
    '英制密度 lb/ft³ 与 oz/in³ 多用于材料与涂层数据。',
    '密度受温度影响，换算与报告时注明测量温度。',
  ],
  amount: [
    '物质的量基准单位为摩尔（mol）；试剂配制常用 mmol 与 μmol。',
    '1 kmol = 1000 mol，1 mmol = 1e-3 mol，1 μmol = 1e-6 mol。',
    '摩尔是 SI 基本单位，换算为纯十进倍数关系。',
    '配制摩尔浓度时还需结合体积单位（见体积类）与溶质摩尔质量。',
  ],
};

const DIMENSIONS = [
  {
    key: 'temperature',
    title: '温度换算',
    intro: '温度是带零点的仿射量：除开尔文/兰氏度等绝对温标外，换算式包含加减常数，不能使用单一系数。本手册列出四种常用温标的全部两两换算规则。',
    kind: 'temperature',
    units: [
      { code: 'C', name: '摄氏度', symbol: '°C' },
      { code: 'F', name: '华氏度', symbol: '°F' },
      { code: 'K', name: '开尔文', symbol: 'K' },
      { code: 'R', name: '兰氏度', symbol: '°R' },
    ],
    // 手写仿射公式（from -> to）
    formulas: {
      'C>F': '°F = °C × 9/5 + 32',
      'C>K': 'K = °C + 273.15',
      'C>R': '°R = °C × 9/5 + 491.67',
      'F>C': '°C = (°F − 32) × 5/9',
      'F>K': 'K = (°F − 32) × 5/9 + 273.15',
      'F>R': '°R = °F + 459.67',
      'K>C': '°C = K − 273.15',
      'K>F': '°F = (K − 273.15) × 9/5 + 32',
      'K>R': '°R = K × 9/5',
      'R>C': '°C = (°R − 491.67) × 5/9',
      'R>F': '°F = °R − 459.67',
      'R>K': 'K = °R × 5/9',
    },
    // 生成示例时用的换算函数（仅生成期使用）
    convert: {
      C: (v, to) => ({ C: v, F: (v * 9) / 5 + 32, K: v + 273.15, R: (v * 9) / 5 + 491.67 })[to],
      F: (v, to) => {
        const c = ((v - 32) * 5) / 9;
        return { C: c, F: v, K: c + 273.15, R: v + 459.67 }[to];
      },
      K: (v, to) => {
        const c = v - 273.15;
        return { C: c, F: (c * 9) / 5 + 32, K: v, R: v * (9 / 5) }[to];
      },
      R: (v, to) => {
        const c = ((v - 491.67) * 5) / 9;
        return { C: c, F: v - 459.67, K: (v * 5) / 9, R: v }[to];
      },
    },
    samples: [21.5678, 36.5, -18.246, 121.333, 99.996, 0.0049, 25, 4],
  },
  {
    key: 'length',
    title: '长度换算',
    intro: '长度是最基础的线性量纲，全部规则都可写成“目标单位 = 原始读数 × (源单位基准系数 / 目标单位基准系数)”。本类覆盖公制、英制与微观长度单位。',
    kind: 'linear',
    base: { code: 'mm', name: '毫米', symbol: 'mm' },
    units: [
      { code: 'nm', name: '纳米', symbol: 'nm', factor: 1e-6, note: '1 nm = 1e-6 mm，常用于波长与纳米材料。' },
      { code: 'um', name: '微米', symbol: 'μm', factor: 0.001, note: '1 μm = 0.001 mm，光纤与镀层常用。' },
      { code: 'mm', name: '毫米', symbol: 'mm', factor: 1, note: '本类基准单位，卡尺与千分尺常用。' },
      { code: 'cm', name: '厘米', symbol: 'cm', factor: 10, note: '1 cm = 10 mm。' },
      { code: 'dm', name: '分米', symbol: 'dm', factor: 100, note: '1 dm = 10 cm = 100 mm。' },
      { code: 'm', name: '米', symbol: 'm', factor: 1000, note: 'SI 长度基本单位，1 m = 1000 mm。' },
      { code: 'km', name: '千米', symbol: 'km', factor: 1e6, note: '1 km = 1000 m。' },
      { code: 'mil', name: '密耳', symbol: 'mil', factor: 0.0254, note: '1 mil = 0.001 in = 0.0254 mm，精确定义。' },
      { code: 'in', name: '英寸', symbol: 'in', factor: 25.4, note: '国际码定义：1 in = 25.4 mm，精确值。' },
      { code: 'ft', name: '英尺', symbol: 'ft', factor: 304.8, note: '1 ft = 12 in = 304.8 mm，精确值。' },
      { code: 'yd', name: '码', symbol: 'yd', factor: 914.4, note: '1 yd = 3 ft = 914.4 mm，精确值。' },
      { code: 'mi', name: '英里', symbol: 'mi', factor: 1609344, note: '1 mi = 1760 yd = 1609.344 m，精确值。' },
    ],
    samples: SAMPLES,
  },
  {
    key: 'mass',
    title: '质量换算',
    intro: '质量类以克为基准，覆盖实验室天平常用的微克/毫克、投料用千克/吨，以及英制磅/盎司和特殊的格令、克拉。除特殊单位外均为十进制或国际磅定义系数。',
    kind: 'linear',
    base: { code: 'g', name: '克', symbol: 'g' },
    units: [
      { code: 'ug', name: '微克', symbol: 'μg', factor: 1e-6, note: '1 μg = 1e-6 g。' },
      { code: 'mg', name: '毫克', symbol: 'mg', factor: 0.001, note: '1 mg = 0.001 g，分析天平常用。' },
      { code: 'g', name: '克', symbol: 'g', factor: 1, note: '本类基准单位。' },
      { code: 'kg', name: '千克', symbol: 'kg', factor: 1000, note: 'SI 质量基本单位（千克），1 kg = 1000 g。' },
      { code: 't', name: '吨', symbol: 't', factor: 1e6, note: '公制吨，1 t = 1000 kg = 1e6 g。' },
      { code: 'ct', name: '克拉', symbol: 'ct', factor: 0.2, note: '珠宝与标准物质用，1 ct = 0.2 g。' },
      { code: 'gr', name: '格令', symbol: 'gr', factor: 0.06479891, note: '1 gr = 64.79891 mg。' },
      { code: 'oz', name: '盎司', symbol: 'oz', factor: 28.349523125, note: '国际常衡盎司，1 oz = 28.349523125 g。' },
      { code: 'lb', name: '磅', symbol: 'lb', factor: 453.59237, note: '国际磅定义，1 lb = 0.45359237 kg，精确值。' },
    ],
    samples: [1, 5, 10, 25, 100, 0.25, 12.5, 250],
  },
  {
    key: 'volume',
    title: '体积换算',
    intro: '体积类以毫升为基准，1 mL = 1 cm³。英制体积统一采用美制口径，避免与英制加仑/液量盎司混淆。',
    kind: 'linear',
    base: { code: 'mL', name: '毫升', symbol: 'mL' },
    units: [
      { code: 'uL', name: '微升', symbol: 'μL', factor: 0.001, note: '1 μL = 0.001 mL，微量移液器单位。' },
      { code: 'mL', name: '毫升', symbol: 'mL', factor: 1, note: '本类基准单位，1 mL = 1 cm³。' },
      { code: 'L', name: '升', symbol: 'L', factor: 1000, note: '1 L = 1000 mL。' },
      { code: 'kL', name: '千升', symbol: 'kL', factor: 1e6, note: '1 kL = 1000 L = 1 m³。' },
      { code: 'm3', name: '立方米', symbol: 'm³', factor: 1e6, note: 'SI 体积单位，1 m³ = 1000 L。' },
      { code: 'floz', name: '美制液量盎司', symbol: 'fl oz', factor: 29.5735295625, note: '美制，1 fl oz = 29.5735295625 mL。' },
      { code: 'cup', name: '美制杯', symbol: 'cup', factor: 236.5882365, note: '1 US cup = 8 fl oz = 236.5882365 mL。' },
      { code: 'pt', name: '美制品脱', symbol: 'pt', factor: 473.176473, note: '1 US pt = 16 fl oz ≈ 473.176 mL。' },
      { code: 'qt', name: '美制夸脱', symbol: 'qt', factor: 946.352946, note: '1 US qt = 2 pt ≈ 946.353 mL。' },
      { code: 'gal', name: '美制加仑', symbol: 'gal', factor: 3785.411784, note: '1 US gal = 4 qt = 3.785411784 L。' },
    ],
    samples: [1, 10, 25, 100, 0.5, 12.5, 500, 3.785],
  },
  {
    key: 'pressure',
    title: '压力换算',
    intro: '压力类以帕斯卡为基准，覆盖实验室常用的 Pa/kPa/MPa、工程 bar、标准大气压 atm、英制 psi 与血压/真空常用的 mmHg。',
    kind: 'linear',
    base: { code: 'Pa', name: '帕斯卡', symbol: 'Pa' },
    units: [
      { code: 'Pa', name: '帕斯卡', symbol: 'Pa', factor: 1, note: 'SI 压力单位，1 Pa = 1 N/m²。' },
      { code: 'hPa', name: '百帕', symbol: 'hPa', factor: 100, note: '气象常用，1 hPa = 100 Pa = 1 mbar。' },
      { code: 'kPa', name: '千帕', symbol: 'kPa', factor: 1000, note: '1 kPa = 1000 Pa。' },
      { code: 'MPa', name: '兆帕', symbol: 'MPa', factor: 1e6, note: '1 MPa = 1000 kPa。' },
      { code: 'bar', name: '巴', symbol: 'bar', factor: 100000, note: '1 bar = 100000 Pa = 0.1 MPa。' },
      { code: 'atm', name: '标准大气压', symbol: 'atm', factor: 101325, note: '标准大气压定义值 101325 Pa。' },
      { code: 'psi', name: '磅力每平方英寸', symbol: 'psi', factor: 6894.757293168, note: '1 psi ≈ 6894.757 Pa。' },
      { code: 'mmHg', name: '毫米汞柱', symbol: 'mmHg', factor: 133.322387415, note: '标准重力下汞柱，1 mmHg ≈ 133.322 Pa。' },
    ],
    samples: [1, 100, 25, 0.5, 12.5, 101.325, 30, 760],
  },
  {
    key: 'time',
    title: '时间换算',
    intro: '时间类以秒为基准，毫秒为千分之一秒；分、时、日、周为六十/二十四/七进制；年按实验室常用 365 天口径。',
    kind: 'linear',
    base: { code: 's', name: '秒', symbol: 's' },
    units: [
      { code: 'ms', name: '毫秒', symbol: 'ms', factor: 0.001, note: '1 ms = 0.001 s。' },
      { code: 's', name: '秒', symbol: 's', factor: 1, note: 'SI 时间基本单位。' },
      { code: 'min', name: '分钟', symbol: 'min', factor: 60, note: '1 min = 60 s。' },
      { code: 'h', name: '小时', symbol: 'h', factor: 3600, note: '1 h = 60 min = 3600 s。' },
      { code: 'd', name: '天', symbol: 'd', factor: 86400, note: '1 d = 24 h = 86400 s。' },
      { code: 'week', name: '周', symbol: '周', factor: 604800, note: '1 周 = 7 d。' },
      { code: 'a', name: '年（365天）', symbol: 'a', factor: 31536000, note: '按 365 天计的实验室常用口径。' },
    ],
    samples: [1, 30, 45, 0.5, 12.5, 100, 24, 7],
  },
  {
    key: 'area',
    title: '面积换算',
    intro: '面积是长度的二次量纲。换算时务必使用长度系数的平方；本类列出公制面积单位与常用英制面积单位。',
    kind: 'linear',
    base: { code: 'mm2', name: '平方毫米', symbol: 'mm²' },
    units: [
      { code: 'mm2', name: '平方毫米', symbol: 'mm²', factor: 1, note: '本类基准单位。' },
      { code: 'cm2', name: '平方厘米', symbol: 'cm²', factor: 100, note: '1 cm² = 100 mm²。' },
      { code: 'm2', name: '平方米', symbol: 'm²', factor: 1e6, note: 'SI 面积单位，1 m² = 1e6 mm²。' },
      { code: 'ha', name: '公顷', symbol: 'ha', factor: 1e10, note: '1 ha = 10000 m²。' },
      { code: 'km2', name: '平方千米', symbol: 'km²', factor: 1e12, note: '1 km² = 1e6 m²。' },
      { code: 'in2', name: '平方英寸', symbol: 'in²', factor: 645.16, note: '1 in² = 645.16 mm²（25.4²）。' },
      { code: 'ft2', name: '平方英尺', symbol: 'ft²', factor: 92903.04, note: '1 ft² = 92903.04 mm²（304.8²）。' },
      { code: 'ac', name: '英亩', symbol: 'ac', factor: 40468564.224, note: '1 ac = 4046.8564224 m²。' },
    ],
    samples: [1, 100, 25, 0.5, 12.5, 1000, 1, 0.25],
  },
  {
    key: 'energy',
    title: '能量与功换算',
    intro: '能量类以焦耳为基准，覆盖热学卡、电能千瓦时与微观电子伏特。注意卡路里采用热化学卡 4.184 J 口径。',
    kind: 'linear',
    base: { code: 'J', name: '焦耳', symbol: 'J' },
    units: [
      { code: 'J', name: '焦耳', symbol: 'J', factor: 1, note: 'SI 能量单位，1 J = 1 N·m。' },
      { code: 'kJ', name: '千焦', symbol: 'kJ', factor: 1000, note: '1 kJ = 1000 J。' },
      { code: 'MJ', name: '兆焦', symbol: 'MJ', factor: 1e6, note: '1 MJ = 1000 kJ。' },
      { code: 'cal', name: '热化学卡路里', symbol: 'cal', factor: 4.184, note: '1 cal = 4.184 J（热化学卡）。' },
      { code: 'kcal', name: '千卡（大卡）', symbol: 'kcal', factor: 4184, note: '1 kcal = 4184 J，营养标签常用。' },
      { code: 'Wh', name: '瓦时', symbol: 'Wh', factor: 3600, note: '1 Wh = 3600 J。' },
      { code: 'kWh', name: '千瓦时（度）', symbol: 'kWh', factor: 3.6e6, note: '1 kWh = 3.6 MJ，电能结算单位。' },
      { code: 'eV', name: '电子伏特', symbol: 'eV', factor: 1.602176634e-19, note: '1 eV = 1.602176634×10⁻¹⁹ J，定义值。' },
    ],
    samples: [1, 1000, 25, 0.5, 12.5, 4184, 1, 3.6e6],
  },
  {
    key: 'power',
    title: '功率换算',
    intro: '功率类以瓦特为基准，覆盖 SI 倍率、两种马力口径与暖通常用的 BTU/h。米制马力与英制马力数值不同，切勿混用。',
    kind: 'linear',
    base: { code: 'W', name: '瓦特', symbol: 'W' },
    units: [
      { code: 'mW', name: '毫瓦', symbol: 'mW', factor: 0.001, note: '1 mW = 0.001 W。' },
      { code: 'W', name: '瓦特', symbol: 'W', factor: 1, note: 'SI 功率单位，1 W = 1 J/s。' },
      { code: 'kW', name: '千瓦', symbol: 'kW', factor: 1000, note: '1 kW = 1000 W。' },
      { code: 'MW', name: '兆瓦', symbol: 'MW', factor: 1e6, note: '1 MW = 1000 kW。' },
      { code: 'ps', name: '米制马力', symbol: 'PS', factor: 735.49875, note: '1 PS = 75 kgf·m/s = 735.49875 W。' },
      { code: 'hp', name: '英制马力', symbol: 'hp', factor: 745.699871582, note: '1 hp = 550 ft·lbf/s ≈ 745.7 W。' },
      { code: 'btuh', name: '英热单位每小时', symbol: 'BTU/h', factor: 0.29307107, note: '1 BTU/h ≈ 0.293071 W。' },
    ],
    samples: [1, 100, 25, 0.5, 12.5, 735.5, 1000, 1],
  },
  {
    key: 'force',
    title: '力换算',
    intro: '力类以牛顿为基准，覆盖 SI 倍率、工程习惯的千克力、英制磅力与 CGS 制达因。千克力依赖标准重力加速度。',
    kind: 'linear',
    base: { code: 'N', name: '牛顿', symbol: 'N' },
    units: [
      { code: 'dyn', name: '达因', symbol: 'dyn', factor: 1e-5, note: 'CGS 制，1 dyn = 1e-5 N。' },
      { code: 'mN', name: '毫牛', symbol: 'mN', factor: 0.001, note: '1 mN = 0.001 N。' },
      { code: 'N', name: '牛顿', symbol: 'N', factor: 1, note: 'SI 力单位，1 N = 1 kg·m/s²。' },
      { code: 'kN', name: '千牛', symbol: 'kN', factor: 1000, note: '1 kN = 1000 N，力学试验常用。' },
      { code: 'kgf', name: '千克力', symbol: 'kgf', factor: 9.80665, note: '1 kgf = 9.80665 N（标准重力）。' },
      { code: 'lbf', name: '磅力', symbol: 'lbf', factor: 4.4482216152605, note: '1 lbf ≈ 4.44822 N。' },
    ],
    samples: [1, 10, 25, 0.5, 12.5, 9.80665, 1000, 4.448],
  },
  {
    key: 'speed',
    title: '速度换算',
    intro: '速度类以米每秒为基准，覆盖实验室线速度、交通常用 km/h、英制 ft/s 与 mph，以及航海单位节。',
    kind: 'linear',
    base: { code: 'mps', name: '米每秒', symbol: 'm/s' },
    units: [
      { code: 'mms', name: '毫米每秒', symbol: 'mm/s', factor: 0.001, note: '1 mm/s = 0.001 m/s，工装线速度常用。' },
      { code: 'mps', name: '米每秒', symbol: 'm/s', factor: 1, note: 'SI 速度单位。' },
      { code: 'kmh', name: '千米每小时', symbol: 'km/h', factor: 1 / 3.6, note: '1 km/h = 1/3.6 m/s ≈ 0.277778 m/s。' },
      { code: 'fts', name: '英尺每秒', symbol: 'ft/s', factor: 0.3048, note: '1 ft/s = 0.3048 m，精确。' },
      { code: 'mph', name: '英里每小时', symbol: 'mph', factor: 0.44704, note: '1 mph = 0.44704 m/s，精确。' },
      { code: 'kn', name: '节', symbol: 'kn', factor: 0.514444444444, note: '1 kn = 1 海里/小时 = 0.514444 m/s。' },
    ],
    samples: [1, 3.6, 25, 0.5, 12.5, 100, 60, 20],
  },
  {
    key: 'angle',
    title: '角度换算',
    intro: '角度类以弧度为基准，同时给出度、梯度与六十进制角分/角秒。光学与旋光测量中两种口径都常见。',
    kind: 'linear',
    base: { code: 'rad', name: '弧度', symbol: 'rad' },
    units: [
      { code: 'deg', name: '度', symbol: '°', factor: Math.PI / 180, note: '1° = π/180 rad ≈ 0.0174533 rad。' },
      { code: 'rad', name: '弧度', symbol: 'rad', factor: 1, note: 'SI 角度单位。' },
      { code: 'grad', name: '梯度（ gon）', symbol: 'grad', factor: Math.PI / 200, note: '直角 = 100 grad，1 grad = π/200 rad。' },
      { code: 'amin', name: '角分', symbol: '′', factor: Math.PI / 10800, note: '1′ = 1/60° = π/10800 rad。' },
      { code: 'asec', name: '角秒', symbol: '″', factor: Math.PI / 648000, note: '1″ = 1/3600° = π/648000 rad。' },
    ],
    samples: [1, 90, 25, 0.5, 12.5, 180, 30, 60],
  },
  {
    key: 'frequency',
    title: '频率与转速换算',
    intro: '频率类以赫兹为基准，覆盖 SI 倍率、离心机/摇床常用 rpm，以及角频率 rad/s。注意 rpm 与 Hz 的六十进制关系。',
    kind: 'linear',
    base: { code: 'Hz', name: '赫兹', symbol: 'Hz' },
    units: [
      { code: 'Hz', name: '赫兹', symbol: 'Hz', factor: 1, note: '1 Hz = 1 次/秒。' },
      { code: 'kHz', name: '千赫', symbol: 'kHz', factor: 1000, note: '1 kHz = 1000 Hz。' },
      { code: 'MHz', name: '兆赫', symbol: 'MHz', factor: 1e6, note: '1 MHz = 1e6 Hz。' },
      { code: 'GHz', name: '吉赫', symbol: 'GHz', factor: 1e9, note: '1 GHz = 1e9 Hz。' },
      { code: 'rpm', name: '转每分', symbol: 'rpm', factor: 1 / 60, note: '1 rpm = 1/60 Hz。' },
      { code: 'rads', name: '弧度每秒', symbol: 'rad/s', factor: 1 / (2 * Math.PI), note: '角频率 ω：1 rad/s ≈ 0.159155 Hz。' },
    ],
    samples: [1, 60, 25, 0.5, 12.5, 1000, 300, 1],
  },
  {
    key: 'density',
    title: '密度换算',
    intro: '密度类以 kg/m³ 为基准，液体常用 g/cm³（与 g/mL 等值），材料数据常用英制 lb/ft³ 与 oz/in³。密度随温度变化，报告需注明温度。',
    kind: 'linear',
    base: { code: 'kgm3', name: '千克每立方米', symbol: 'kg/m³' },
    units: [
      { code: 'kgm3', name: '千克每立方米', symbol: 'kg/m³', factor: 1, note: '本类基准单位。' },
      { code: 'gcm3', name: '克每立方厘米', symbol: 'g/cm³', factor: 1000, note: '1 g/cm³ = 1000 kg/m³。' },
      { code: 'gmL', name: '克每毫升', symbol: 'g/mL', factor: 1000, note: '1 g/mL = 1 g/cm³ = 1000 kg/m³。' },
      { code: 'lbft3', name: '磅每立方英尺', symbol: 'lb/ft³', factor: 16.018463374, note: '1 lb/ft³ ≈ 16.0185 kg/m³。' },
      { code: 'ozin3', name: '盎司每立方英寸', symbol: 'oz/in³', factor: 1729.994044, note: '1 oz/in³ ≈ 1729.99 kg/m³。' },
    ],
    samples: [1000, 1, 25, 0.5, 12.5, 998.2, 62.4, 0.0361],
  },
  {
    key: 'amount',
    title: '物质的量换算',
    intro: '物质的量是 SI 基本量，基准单位为摩尔（mol），实验室试剂配制大量使用 mmol 与 μmol，全部为纯十进倍数关系。',
    kind: 'linear',
    base: { code: 'mol', name: '摩尔', symbol: 'mol' },
    units: [
      { code: 'umol', name: '微摩尔', symbol: 'μmol', factor: 1e-6, note: '1 μmol = 1e-6 mol。' },
      { code: 'mmol', name: '毫摩尔', symbol: 'mmol', factor: 0.001, note: '1 mmol = 0.001 mol。' },
      { code: 'mol', name: '摩尔', symbol: 'mol', factor: 1, note: 'SI 物质的量基本单位。' },
      { code: 'kmol', name: '千摩尔', symbol: 'kmol', factor: 1000, note: '1 kmol = 1000 mol。' },
    ],
    samples: [1, 0.001, 25, 0.5, 12.5, 100, 10, 0.01],
  },
];

function buildRules(dim, dimIndex) {
  const rules = [];
  const units = dim.units;
  let ruleSeq = 0;
  for (let i = 0; i < units.length; i++) {
    for (let j = 0; j < units.length; j++) {
      if (i === j) continue;
      const from = units[i];
      const to = units[j];
      ruleSeq += 1;
      const ruleIndex = rules.length + 1;
      let ratio = null;
      let formula;
      let exampleOut;
      if (dim.kind === 'temperature') {
        const key = `${from.code}>${to.code}`;
        formula = dim.formulas[key];
        const sample = dim.samples[(ruleSeq - 1) % dim.samples.length];
        exampleOut = dim.convert[from.code](sample, to.code);
        ratio = null;
      } else {
        ratio = Number((from.factor / to.factor).toPrecision(12));
        formula = `${to.symbol} = ${from.symbol} × ${num(ratio)}`;
        const sample = dim.samples[(ruleSeq - 1) % dim.samples.length];
        exampleOut = (sample * from.factor) / to.factor;
      }
      const sample = dim.kind === 'temperature' ? dim.samples[(ruleSeq - 1) % dim.samples.length] : dim.samples[(ruleSeq - 1) % dim.samples.length];
      const tip = TIPS[(ruleIndex + dimIndex) % TIPS.length];
      const check = CHECK_NOTES[(ruleIndex * 3 + dimIndex) % CHECK_NOTES.length];
      const defNote = to.note ? `目标单位说明：${to.note}` : '';
      const description =
        `${from.name}（${from.symbol}）换算为${to.name}（${to.symbol}）时，换算规则为「${formula}」。` +
        `${defNote}${check}` +
        `本规则属于《内部化验换算手册》${dim.title}章节，编号 HB-${dim.key.toUpperCase()}-${String(ruleIndex).padStart(3, '0')}，班组可在换算手册面板中按单位或关键词检索。`;
      rules.push({
        id: `HB-${dim.key}-${from.code}-to-${to.code}`,
        categoryKey: dim.key,
        category: dim.title,
        fromCode: from.code,
        fromName: from.name,
        fromSymbol: from.symbol,
        toCode: to.code,
        toName: to.name,
        toSymbol: to.symbol,
        ratio,
        formula,
        example: `代入示例：${num(sample)} ${from.symbol} = ${fmtExample(exampleOut)} ${to.symbol}`,
        description,
        tip: `复核提示：${tip}`,
        clause: `HB-2026 §${dimIndex + 1}.${String(ruleIndex).padStart(3, '0')}`,
        digits: 6,
      });
    }
  }
  return rules;
}

const sections = DIMENSIONS.map((dim, i) => ({
  key: dim.key,
  title: dim.title,
  intro: dim.intro,
  notes: SECTION_NOTES[dim.key] ?? [],
  rules: buildRules(dim, i),
}));

const totalRules = sections.reduce((n, s) => n + s.rules.length, 0);

const header = `/* eslint-disable */
// ================================================================
// 本文件由 scripts/generate-handbook.mjs 自动生成，请勿手工编辑。
// 生成时间（UTC）：${new Date().toISOString()}
// 内容：内部单位换算手册演示假数据，共 ${sections.length} 个量纲章节、${totalRules} 条规则。
// 用途：对比“动态 import 按需加载”与“静态 import 整册进首包”两种依赖写法。
// ================================================================

// 测量打点：精确包裹本数据模块（700 条规则字面量）的求值耗时。
// 优化版它在首次打开手册的 chunk 求值时发生；对照版它随首屏入口在首屏发生。
try { performance.mark('handbook-data:eval-start'); } catch { /* noop */ }

export interface ManualRule {
  id: string;
  categoryKey: string;
  category: string;
  fromCode: string;
  fromName: string;
  fromSymbol: string;
  toCode: string;
  toName: string;
  toSymbol: string;
  /** 线性换算系数：1 个 from 单位 = ratio 个 to 单位；温度仿射类为 null（见 formula）。 */
  ratio: number | null;
  formula: string;
  example: string;
  description: string;
  tip: string;
  clause: string;
  digits: number;
}

export interface ManualSection {
  key: string;
  title: string;
  intro: string;
  notes: string[];
  rules: ManualRule[];
}

export const MANUAL_VERSION = 'HB-LAB-2026.12';
export const MANUAL_GENERATED_AT = ${q(new Date().toISOString().slice(0, 10))};
export const MANUAL_TOTAL_RULES = ${totalRules};
export const MANUAL_SECTIONS: ManualSection[] = ${JSON.stringify(sections, null, 2)};
`;

const footer = `
try {
  performance.mark('handbook-data:eval-end');
  performance.measure('handbook-data-eval', 'handbook-data:eval-start', 'handbook-data:eval-end');
} catch {
  /* Performance API 不可用时忽略 */
}
`;

await mkdir(path.dirname(outFile), { recursive: true });
await writeFile(outFile, header + footer, 'utf8');
const bytes = Buffer.byteLength(header + footer, 'utf8');
console.log(`generated ${path.relative(root, outFile)}`);
console.log(`sections=${sections.length} rules=${totalRules} bytes=${bytes} (${(bytes / 1024).toFixed(1)} KiB)`);
for (const s of sections) console.log(`  - ${s.title}: ${s.rules.length} rules`);
