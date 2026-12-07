// 虚构的器材说明数据。每台器材有若干版"读数定义"正文，模拟服务按版本发放。
export interface EquipmentMeta {
  id: string;
  name: string;
  summary: string;
}

export const EQUIPMENTS: EquipmentMeta[] = [
  { id: 'caliper', name: '游标卡尺', summary: '长度类量具，主尺与游标配合读数' },
  { id: 'oscilloscope', name: '示波器', summary: '观察电信号的波形、幅值与周期' },
  { id: 'multimeter', name: '万用表', summary: '电压、电流、电阻的常规测量' },
  { id: 'soldering', name: '恒温焊台', summary: '焊接温度设定、显示与回温' },
  { id: 'soundmeter', name: '分贝计', summary: '声压级测量与频率加权' },
];

export const EQUIPMENT_NAMES: Record<string, string> = Object.fromEntries(
  EQUIPMENTS.map((e) => [e.id, e.name]),
);

interface BodyFixture {
  note: string;
  body: string;
}

// 每台器材前三版的正文（虚构，仅用于课堂演示）
const BODIES: Record<string, Record<number, BodyFixture>> = {
  caliper: {
    1: {
      note: '初版',
      body: '读数 = 主尺整毫米数 + 游标对齐格数 × 0.05mm。先读游标零线左侧主尺上的整毫米数，再找游标上与主尺刻线对齐的那一格。',
    },
    2: {
      note: '补充估读约定',
      body: '读数 = 主尺整毫米数 + 游标对齐格数 × 0.05mm。本器材为直读式，不向分度值以下估读；若两格看似都对齐，取中间格。',
    },
    3: {
      note: '新增零差修正',
      body: '读数 = 主尺整毫米数 + 游标对齐格数 × 0.05mm − 零差。测量前先合拢量爪记录零差：正零差要减去，负零差要加回。',
    },
  },
  oscilloscope: {
    1: {
      note: '初版',
      body: '幅值读数 = 波形峰峰格数 × VOLT/DIV 档位。周期读数 = 一个周期所占格数 × TIME/DIV 档位。',
    },
    2: {
      note: '补充探头倍率',
      body: '幅值读数 = 峰峰格数 × VOLT/DIV × 探头衰减比（×10 探头要乘 10）。周期读数 = 周期格数 × TIME/DIV。',
    },
    3: {
      note: '改用自动测量为准',
      body: '以屏幕 MEASURE 区的自动测量值为准；手动数格仅作交叉验证。使用 ×10 探头时先在通道菜单里把衰减比设为 10X。',
    },
  },
  multimeter: {
    1: {
      note: '初版',
      body: '读数即显示屏数值，注意右侧单位指示灯（mV/V、kΩ 等）。超量程时显示 "OL"，应换大档再测。',
    },
    2: {
      note: '补充相对测量',
      body: '读数即显示屏数值与单位。按 REL 键后以当前值为零点显示差值，适合扣除表笔电阻；再按一次退出。',
    },
    3: {
      note: '修正电流档插孔提醒',
      body: '读数即显示屏数值与单位。测电流前确认红表笔在 mA 或 10A 插孔，测完立即插回 VΩ 孔，避免下次测电压时烧保险。',
    },
  },
  soldering: {
    1: {
      note: '初版',
      body: '读数即数码管显示温度（℃）。按 ▲▼ 调整设定值，3 秒无操作后自动保存。',
    },
    2: {
      note: '区分设定与实测',
      body: '显示分设定值与实测值：按 SET 切换查看。实测值稳定前的读数不作为焊接依据。',
    },
    3: {
      note: '新增回温说明',
      body: '显示分设定值与实测值。连续焊接时实测值短暂下探属正常回温，待其回到设定值 ±10℃ 内再继续作业。',
    },
  },
  soundmeter: {
    1: {
      note: '初版',
      body: '读数即屏幕声压级（dB）。默认 A 加权、慢档（SLOW），适用于稳态噪声。',
    },
    2: {
      note: '补充加权选择',
      body: '读数即屏幕声压级（dB），注意左上角加权标识：A 加权用于常规环境，C 加权用于低频突出的场合。',
    },
    3: {
      note: '新增保持功能',
      body: '读数即屏幕声压级（dB）与加权标识。按 MAX HOLD 后显示测量期间的最大值，再次按键解除保持。',
    },
  },
};

export interface DocVersion {
  version: number;
  note: string;
  body: string;
}

// 取某一版正文；超过第三版时生成"修订稿"，保证"改了版"和乱序演示可以反复进行
export function bodyFor(id: string, version: number): DocVersion {
  const fixture = BODIES[id]?.[version];
  if (fixture) return { version, ...fixture };
  return {
    version,
    note: `第 ${version} 次修订`,
    body: `（v${version} 自动修订稿）${EQUIPMENT_NAMES[id] ?? id}读数定义在第 ${
      version - 1
    } 版基础上更新了术语与示例，请以本版为准。`,
  };
}
