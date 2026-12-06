// ============================================================
// 数据模型与内置虚构数据
// 注意:本页面所有板件、夹具、台面数据均为教学用虚构数据。
// ============================================================

export interface Vec {
  x: number;
  y: number;
}

/** 角编号:BL=左下 BR=右下 TR=右上 TL=左上(在各自所在坐标系内看) */
export type CornerId = 'BL' | 'BR' | 'TR' | 'TL';

export const CORNER_LABEL: Record<CornerId, string> = {
  BL: '左下角',
  BR: '右下角',
  TR: '右上角',
  TL: '左上角',
};

export const CORNERS: CornerId[] = ['BL', 'BR', 'TR', 'TL'];

/** 孔:坐标为板件固有坐标(见 BOARD 注释) */
export interface Hole {
  id: string;
  x: number;
  y: number;
  dia: number;
}

/** 练习板:固有坐标原点为板自身左下角(按出厂方向看),X 沿长边,Y 沿短边 */
export interface Board {
  name: string;
  width: number; // X 方向尺寸 mm
  height: number; // Y 方向尺寸 mm
  holes: Hole[];
}

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface NamedRect extends Rect {
  id: string;
  name: string;
}

/** 夹具:挡块(不可放板)与压条(板可放下但其下孔不可操作),台面坐标 */
export interface Fixture {
  stops: NamedRect[];
  clamps: NamedRect[];
}

/** 台面:固定原点与方向,原点=台面左下角,X 向右,Y 向上 */
export interface Table {
  width: number;
  height: number;
}

/**
 * 摆法:一块板在台面上怎么放。
 * - datum   基准角:板上用来记孔位的那个角(孔位读数都相对它沿板边量取)
 * - anchor  定位角:基准角被放到台面的哪个角
 * - rotation 旋转:板绕基准角逆时针转 90° 的次数(0..3)
 * - offsetX/offsetY 基准角相对定位角向台面内的偏移 mm
 */
export interface Placement {
  datum: CornerId;
  anchor: CornerId;
  rotation: 0 | 1 | 2 | 3;
  offsetX: number;
  offsetY: number;
}

// ---------------- 内置虚构数据 ----------------

export const TABLE: Table = { width: 600, height: 400 };

export const BOARD: Board = {
  name: '练习板 LX-301(虚构)',
  width: 300,
  height: 180,
  holes: [
    { id: 'A', x: 40, y: 30, dia: 10 },
    { id: 'B', x: 260, y: 45, dia: 10 },
    { id: 'C', x: 55, y: 150, dia: 8 },
    { id: 'D', x: 190, y: 120, dia: 8 },
    { id: 'E', x: 130, y: 90, dia: 12 },
  ],
};

export const FIXTURE: Fixture = {
  stops: [
    { id: 'S1', name: '挡块S1', x: 0, y: 340, w: 110, h: 60 },
    { id: 'S2', name: '挡块S2', x: 470, y: 0, w: 130, h: 35 },
  ],
  clamps: [
    { id: 'C1', name: '压条C1(纵向)', x: 150, y: 50, w: 28, h: 300 },
    { id: 'C2', name: '压条C2(横向)', x: 330, y: 210, w: 220, h: 24 },
  ],
};

export const DEFAULT_PLACEMENT: Placement = {
  datum: 'BL',
  anchor: 'BL',
  rotation: 0,
  offsetX: 30,
  offsetY: 30,
};
