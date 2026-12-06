/**
 * 课堂预置样例：城市、虚构日期、成套练习。
 * 全部为教学用固定数据，不联网、不取本机时区。
 */

import type { GnomonKind } from './geometry';

export interface CityPreset {
  id: string;
  name: string;
  lat: number;
  note: string;
}

export const CITIES: CityPreset[] = [
  { id: 'mohe', name: '漠河', lat: 52.97, note: '中国最北县城' },
  { id: 'beijing', name: '北京', lat: 39.9, note: '华北中纬度' },
  { id: 'shanghai', name: '上海', lat: 31.23, note: '长江口' },
  { id: 'guangzhou', name: '广州', lat: 23.13, note: '北回归线附近' },
  { id: 'singapore', name: '新加坡', lat: 1.35, note: '赤道旁' },
  { id: 'tromso', name: '特罗姆瑟', lat: 69.65, note: '北极圈内，冬有极夜' },
  { id: 'sydney', name: '悉尼', lat: -33.87, note: '南半球中纬度' },
  { id: 'ushuaia', name: '乌斯怀亚', lat: -54.8, note: '南美最南城市' },
];

export interface DatePreset {
  id: string;
  name: string;
  iso: string;
  note: string;
}

export const DATES: DatePreset[] = [
  { id: 'vernal', name: '春分', iso: '2026-03-21', note: '昼夜平分' },
  { id: 'summer', name: '夏至', iso: '2026-06-21', note: '北半球正午太阳最高' },
  { id: 'autumnal', name: '秋分', iso: '2026-09-23', note: '昼夜平分' },
  { id: 'winter', name: '冬至', iso: '2026-12-22', note: '北半球正午太阳最低' },
  { id: 'feb', name: '虚构日 2 月 10 日', iso: '2026-02-10', note: '冬末练习日' },
];

export type ExerciseId =
  | 'polar-basic'
  | 'vertical-summer'
  | 'southern-mirror'
  | 'polar-night'
  | 'legacy-move'
  | 'off-board';

export interface ExercisePreset {
  id: ExerciseId;
  title: string;
  description: string;
  cityId: string;
  /** 新位置纬度（旧板练习使用，其它等同城市纬度） */
  latOverride?: number;
  dateId: string;
  gnomon: GnomonKind;
  gnomonLength: number;
  boardSize: number;
  boardRotation: number;
  offsetMinutes: number;
  legacy?: {
    oldLat: number;
    rotation: number;
  };
}

export const EXERCISES: ExercisePreset[] = [
  {
    id: 'polar-basic',
    title: '练习一 · 北京春分极轴晷',
    description: '经典水平日晷：晷针指北极，核对正午影线朝北、上下午刻线对称。',
    cityId: 'beijing',
    dateId: 'vernal',
    gnomon: 'polar',
    gnomonLength: 40,
    boardSize: 120,
    boardRotation: 0,
    offsetMinutes: 15,
  },
  {
    id: 'vertical-summer',
    title: '练习二 · 广州夏至垂直针',
    description: '垂直底板的直针，观察夏至前后正午影长很短、日出日落影线斜长。',
    cityId: 'guangzhou',
    dateId: 'summer',
    gnomon: 'vertical',
    gnomonLength: 30,
    boardSize: 120,
    boardRotation: 0,
    offsetMinutes: -30,
  },
  {
    id: 'southern-mirror',
    title: '练习三 · 悉尼冬至（南半球镜像）',
    description: '同一天太阳在南天运行，正午影子朝南，整板刻线相对北半球镜像。',
    cityId: 'sydney',
    dateId: 'winter',
    gnomon: 'polar',
    gnomonLength: 40,
    boardSize: 120,
    boardRotation: 0,
    offsetMinutes: 60,
  },
  {
    id: 'polar-night',
    title: '练习四 · 特罗姆瑟冬至极夜',
    description: '太阳全天不出地平线，没有任何有效落影——体会高纬度冬季的日晷失效。',
    cityId: 'tromso',
    dateId: 'winter',
    gnomon: 'polar',
    gnomonLength: 40,
    boardSize: 120,
    boardRotation: 0,
    offsetMinutes: 0,
  },
  {
    id: 'legacy-move',
    title: '练习五 · 旧板从北京搬到上海',
    description: '按 39.9° 刻好的旧板拿到 31.23° 使用，转动板面试对齐正午，观察整点偏差。',
    cityId: 'shanghai',
    latOverride: 31.23,
    dateId: 'autumnal',
    gnomon: 'polar',
    gnomonLength: 40,
    boardSize: 120,
    boardRotation: 0,
    offsetMinutes: 10,
    legacy: { oldLat: 39.9, rotation: 0 },
  },
  {
    id: 'off-board',
    title: '练习六 · 漠河冬末小板出界',
    description: '太阳高度低、影子长，日出日落前后影尖冲出板面，沿板边读出界方向。',
    cityId: 'mohe',
    dateId: 'feb',
    gnomon: 'vertical',
    gnomonLength: 35,
    boardSize: 100,
    boardRotation: 12,
    offsetMinutes: 20,
  },
];
