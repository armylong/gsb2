import { describe, expect, it } from 'vitest';
import {
  asinD,
  daylight,
  norm180,
  solarDeclination,
  sunAltitude,
  sunAzimuth,
  sunVector,
} from './astronomy';
import {
  boardExit,
  compareLegacyDial,
  computeShadow,
  gnomonDirection,
  polarHourLines,
  shadowTrack,
  type BoardSpec,
  type Gnomon,
} from './geometry';
import {
  addDays,
  clockToSolar,
  dayOfYear,
  parseIsoDate,
  solarToClock,
} from './time';

const POLAR: Gnomon = { kind: 'polar', length: 60 };
const VERTICAL: Gnomon = { kind: 'vertical', length: 50 };
const BOARD: BoardSpec = { size: 200, rotation: 0 };

describe('太阳赤纬与昼夜', () => {
  it('春分秋分赤纬接近 0，二至接近 ±23.45°', () => {
    const spring = solarDeclination(dayOfYear(parseIsoDate('2026-03-21')));
    const autumn = solarDeclination(dayOfYear(parseIsoDate('2026-09-23')));
    const summer = solarDeclination(dayOfYear(parseIsoDate('2026-06-21')));
    const winter = solarDeclination(dayOfYear(parseIsoDate('2026-12-22')));
    expect(Math.abs(spring)).toBeLessThan(1);
    expect(Math.abs(autumn)).toBeLessThan(1);
    expect(summer).toBeGreaterThan(23);
    expect(winter).toBeLessThan(-23);
  });

  it('春分日全球昼夜各 12 小时（日出时角 90°）', () => {
    const decl = solarDeclination(dayOfYear(parseIsoDate('2026-03-21')));
    for (const lat of [0, 39.9, -33.87, 69.65]) {
      const info = daylight(lat, decl);
      expect(info.kind).toBe('normal');
      // 简化赤纬残差在高纬被 tanφ 放大，整体容差 2°
      expect(Math.abs(info.riseHourAngle! - 90)).toBeLessThan(2);
    }
    // 中低纬不受 tanφ 放大影响，更贴近 90°
    expect(daylight(39.9, decl).riseHourAngle!).toBeGreaterThan(89);
  });

  it('特罗姆瑟冬至极夜、夏至极昼', () => {
    const winter = daylight(69.65, solarDeclination(dayOfYear(parseIsoDate('2026-12-22'))));
    const summer = daylight(69.65, solarDeclination(dayOfYear(parseIsoDate('2026-06-21'))));
    expect(winter.kind).toBe('polar-night');
    expect(summer.kind).toBe('polar-day');
  });

  it('春分正午太阳高度 = 90° − 纬度，方位正南（北半球）', () => {
    const decl = solarDeclination(dayOfYear(parseIsoDate('2026-03-21')));
    expect(Math.abs(sunAltitude(39.9, decl, 0) - 50.1)).toBeLessThan(1);
    expect(sunAzimuth(39.9, decl, 0)).toBeCloseTo(180, 0.5);
  });

  it('太阳单位向量模长为 1，下午方位偏西', () => {
    const v = sunVector(31.23, 10, 45);
    expect(Math.hypot(v.x, v.y, v.z)).toBeCloseTo(1, 10);
    const az = sunAzimuth(31.23, 10, 45);
    expect(az).toBeGreaterThan(180);
    expect(az).toBeLessThan(360);
  });
});

describe('晷针与影尖', () => {
  const decl = 0; // 春分

  it('极轴针指向天极：高度 = 纬度、方位正北', () => {
    const d = gnomonDirection('polar', 39.9);
    expect(asinD(d.z)).toBeCloseTo(39.9, 1e-9);
    expect(d.y).toBeGreaterThan(0);
    expect(Math.abs(d.x)).toBeLessThan(1e-12);
  });

  it('南半球极轴针指南天极', () => {
    const d = gnomonDirection('polar', -33.87);
    expect(d.y).toBeLessThan(0);
    expect(asinD(d.z)).toBeCloseTo(33.87, 1e-9);
  });

  it('春分正午极轴针影子落在正北子午线', () => {
    const r = computeShadow(39.9, decl, 0, POLAR, BOARD);
    expect(r.status).toBe('on-board');
    expect(r.point!.y).toBeGreaterThan(0);
    expect(Math.abs(r.point!.x)).toBeLessThan(1e-9);
  });

  it('垂直针正午影长 = 针高 / tan(太阳高度)', () => {
    const lat = 39.9;
    const r = computeShadow(lat, decl, 0, VERTICAL, BOARD);
    const alt = 50.1;
    const expected = 50 / Math.tan(alt * (Math.PI / 180));
    expect(r.shadowLength).toBeCloseTo(expected, 1e-6);
  });

  it('太阳在地平线下返回 below-horizon 且无影尖', () => {
    const r = computeShadow(39.9, decl, 100, POLAR, BOARD);
    expect(r.status).toBe('below-horizon');
    expect(r.point).toBeNull();
  });

  it('南半球正午影子朝南（板坐标 y 为负）', () => {
    const r = computeShadow(-33.87, decl, 0, POLAR, BOARD);
    expect(r.point!.y).toBeLessThan(0);
  });

  it('板旋转后影尖按相反方向变换进板坐标', () => {
    const straight = computeShadow(39.9, decl, 0, POLAR, BOARD);
    const rotated = computeShadow(39.9, decl, 0, POLAR, { ...BOARD, rotation: 90 });
    // 世界中朝北的影线，板顺时针转 90° 后落在板的西侧
    expect(rotated.point!.x).toBeCloseTo(-straight.point!.y, 1e-9);
    expect(Math.abs(rotated.point!.y)).toBeLessThan(1e-9);
  });

  it('出界点给出板边交点与方向', () => {
    // 低纬度 + 较低太阳高度 + 长针，保证太阳在地平线上而影尖冲出小板
    const r = computeShadow(20, -10, 60, { kind: 'vertical', length: 80 }, {
      size: 100,
      rotation: 0,
    });
    expect(r.status).toBe('off-board');
    const exit = boardExit(r.point!, 100);
    expect(Math.max(Math.abs(exit.exit.x), Math.abs(exit.exit.y))).toBeCloseTo(50, 1e-9);
    expect(['N', 'S', 'E', 'W']).toContain(exit.edge);
  });
});

describe('刻线与白天轨迹', () => {
  it('正午刻线沿子午线，6/18 时刻线在东西向（角保留连续形式 -90/+90）', () => {
    const lines = polarHourLines(39.9, 200);
    const noon = lines.find((l) => l.hour === 12)!;
    const six = lines.find((l) => l.hour === 6)!;
    const eighteen = lines.find((l) => l.hour === 18)!;
    expect(noon.boardAzimuth).toBeCloseTo(0, 1e-9);
    expect(six.boardAzimuth).toBeCloseTo(-90, 1e-9);
    expect(eighteen.boardAzimuth).toBeCloseTo(90, 1e-9);
    // 几何落点仍应在西向 / 东向
    expect(six.outer.x).toBeLessThan(0);
    expect(eighteen.outer.x).toBeGreaterThan(0);
  });

  it('南半球刻线镜像：正午线朝南', () => {
    const lines = polarHourLines(-33.87, 200);
    expect(lines.find((l) => l.hour === 12)!.boardAzimuth).toBeCloseTo(180, 1e-9);
  });

  it('春分轨迹从日出到日落，正午影长最短且关于正午对称', () => {
    const track = shadowTrack(39.9, 0, POLAR, BOARD, 30);
    expect(track.length).toBeGreaterThan(20);
    const am = track.find((p) => p.solarMinuteOfDay === 9 * 60)!;
    const pm = track.find((p) => p.solarMinuteOfDay === 15 * 60)!;
    expect(am.shadowLength).toBeCloseTo(pm.shadowLength!, 1e-6);
    const noon = track.find((p) => p.solarMinuteOfDay === 12 * 60)!;
    expect(noon.shadowLength).toBeLessThan(am.shadowLength!);
  });

  it('极夜轨迹为空', () => {
    const decl = solarDeclination(dayOfYear(parseIsoDate('2026-12-22')));
    expect(shadowTrack(69.65, decl, POLAR, BOARD)).toEqual([]);
  });
});

describe('旧板换纬度对比', () => {
  const decl = 0;

  it('同纬度、不转动时所有整点偏差为 0', () => {
    const cmp = compareLegacyDial(39.9, 39.9, decl, 0, POLAR, BOARD);
    expect(cmp.deviations.every((d) => d.deviationMin === 0)).toBe(true);
  });

  it('整体转动产生系统性偏差：影子与刻线方位差等于转角', () => {
    const cmp = compareLegacyDial(39.9, 39.9, decl, 10, POLAR, BOARD);
    for (const d of cmp.deviations) {
      expect(d.deviationMin).not.toBeNull();
      // 板顺时针转 10°，影子在板坐标内相对刻线逆时针偏 10° => 读数偏慢
      expect(d.deviationMin).toBeLessThan(0);
    }
    const noon = cmp.deviations.find((d) => d.hour === 12)!;
    // ΔH = ΔA / sin|φ|；实现内先做方位归一化再各自取整，允许 1 分钟舍入差
    const expected = Math.round((-10 / Math.sin(39.9 * (Math.PI / 180))) * 4);
    expect(Math.abs(noon.deviationMin! - expected)).toBeLessThanOrEqual(1);
    expect(noon.deviationMin).toBeLessThan(-55);
  });

  it('搬到更低纬度，正午仍对齐但上下午出现偏差', () => {
    const cmp = compareLegacyDial(39.9, 31.23, decl, 0, POLAR, BOARD);
    const noon = cmp.deviations.find((d) => d.hour === 12)!;
    expect(noon.deviationMin).toBe(0);
    const morning = cmp.deviations.find((d) => d.hour === 9)!;
    expect(morning.deviationMin).not.toBe(0);
  });
});

describe('时间换算与日期进位', () => {
  const date = parseIsoDate('2026-03-21');

  it('钟面 = 太阳时 + 偏移，正午示例', () => {
    const { solar, hourAngle } = clockToSolar(date, 12 * 60 + 15, 15);
    expect(solar.hour).toBe(12);
    expect(solar.minute).toBe(0);
    expect(hourAngle).toBeCloseTo(0, 1e-9);
  });

  it('负偏移跨到后一天，日期跟随变化', () => {
    const { solar } = clockToSolar(date, 23 * 60 + 30, -60);
    expect(solar.day).toBe(22);
    expect(solar.hour).toBe(0);
    expect(solar.minute).toBe(30);
  });

  it('正偏移跨到前一天', () => {
    const { solar } = clockToSolar(date, 30, 60);
    expect(solar.day).toBe(20);
    expect(solar.hour).toBe(23);
    expect(solar.minute).toBe(30);
  });

  it('太阳时反推钟面互为逆运算', () => {
    const back = solarToClock(date, 10 * 60, 25);
    const again = clockToSolar(date, back.minuteOfDay, 25);
    expect(again.solar.hour).toBe(10);
    expect(again.solar.minute).toBe(0);
  });

  it('日期加减与年积日', () => {
    expect(dayOfYear(parseIsoDate('2026-01-01'))).toBe(1);
    expect(addDays(date, 10).day).toBe(31);
    expect(addDays(date, -21).day).toBe(28);
  });

  it('角度归一化工具', () => {
    expect(norm180(190)).toBe(-170);
    expect(norm180(-190)).toBe(170);
  });
});
