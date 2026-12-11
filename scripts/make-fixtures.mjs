#!/usr/bin/env node
/**
 * 固定规模档案夹具生成器（零依赖，Node 内置 zlib/crypto/fs）。
 *
 * 产出：
 *   public/archives/index.json
 *   public/archives/<id>/manifest.json          （中文正文 + 表元数据）
 *   public/archives/<id>/tables/<tableId>.png    （每张固定 2600×1800 确定性光栅表）
 *   bench/results/fixture-scale.json             （规模/字节/sha256 证据）
 *
 * 同一种子 + 同一脚本重复运行产物逐字节一致，供真实浏览器基准做固定规模测量。
 */
import zlib from 'node:zlib';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, '..');
const PUBLIC_ARCHIVES = path.join(REPO_ROOT, 'public', 'archives');
const BENCH_RESULTS = path.join(REPO_ROOT, 'bench', 'results');

const IMAGE_W = 2600;
const IMAGE_H = 1800;

/* ------------------------------------------------------------ 5x7 点阵字体 */

const FONT = {
  A: ['01110', '10001', '10001', '11111', '10001', '10001', '10001'],
  B: ['11110', '10001', '10001', '11110', '10001', '10001', '11110'],
  C: ['01111', '10000', '10000', '10000', '10000', '10000', '01111'],
  D: ['11110', '10001', '10001', '10001', '10001', '10001', '11110'],
  E: ['11111', '10000', '10000', '11110', '10000', '10000', '11111'],
  F: ['11111', '10000', '10000', '11110', '10000', '10000', '10000'],
  G: ['01111', '10000', '10000', '10111', '10001', '10001', '01111'],
  H: ['10001', '10001', '10001', '11111', '10001', '10001', '10001'],
  I: ['11111', '00100', '00100', '00100', '00100', '00100', '11111'],
  J: ['00111', '00010', '00010', '00010', '10010', '10010', '01100'],
  K: ['10001', '10010', '10100', '11000', '10100', '10010', '10001'],
  L: ['10000', '10000', '10000', '10000', '10000', '10000', '11111'],
  M: ['10001', '11011', '10101', '10101', '10001', '10001', '10001'],
  N: ['10001', '11001', '10101', '10011', '10001', '10001', '10001'],
  O: ['01110', '10001', '10001', '10001', '10001', '10001', '01110'],
  P: ['11110', '10001', '10001', '11110', '10000', '10000', '10000'],
  Q: ['01110', '10001', '10001', '10001', '10101', '10010', '01101'],
  R: ['11110', '10001', '10001', '11110', '10100', '10010', '10001'],
  S: ['01111', '10000', '10000', '01110', '00001', '00001', '11110'],
  T: ['11111', '00100', '00100', '00100', '00100', '00100', '00100'],
  U: ['10001', '10001', '10001', '10001', '10001', '10001', '01110'],
  V: ['10001', '10001', '10001', '10001', '10001', '01010', '00100'],
  W: ['10001', '10001', '10001', '10101', '10101', '11011', '10001'],
  X: ['10001', '10001', '01010', '00100', '01010', '10001', '10001'],
  Y: ['10001', '10001', '01010', '00100', '00100', '00100', '00100'],
  Z: ['11111', '00001', '00010', '00100', '01000', '10000', '11111'],
  0: ['01110', '10001', '10011', '10101', '11001', '10001', '01110'],
  1: ['00100', '01100', '00100', '00100', '00100', '00100', '01110'],
  2: ['01110', '10001', '00001', '00010', '00100', '01000', '11111'],
  3: ['11110', '00001', '00001', '01110', '00001', '00001', '11110'],
  4: ['00010', '00110', '01010', '10010', '11111', '00010', '00010'],
  5: ['11111', '10000', '11110', '00001', '00001', '10001', '01110'],
  6: ['00110', '01000', '10000', '11110', '10001', '10001', '01110'],
  7: ['11111', '00001', '00010', '00100', '01000', '01000', '01000'],
  8: ['01110', '10001', '10001', '01110', '10001', '10001', '01110'],
  9: ['01110', '10001', '10001', '01111', '00001', '00010', '01100'],
  ' ': ['00000', '00000', '00000', '00000', '00000', '00000', '00000'],
  '.': ['00000', '00000', '00000', '00000', '00000', '01100', '01100'],
  ',': ['00000', '00000', '00000', '00000', '01100', '01100', '01000'],
  '-': ['00000', '00000', '00000', '11111', '00000', '00000', '00000'],
  '/': ['00001', '00010', '00010', '00100', '01000', '01000', '10000'],
  ':': ['00000', '01100', '01100', '00000', '01100', '01100', '00000'],
  '(': ['00010', '00100', '01000', '01000', '01000', '00100', '00010'],
  ')': ['01000', '00100', '00010', '00010', '00010', '00100', '01000'],
  '%': ['11001', '11010', '00100', '00100', '01000', '01011', '10011'],
  '#': ['01010', '01010', '11111', '01010', '11111', '01010', '01010'],
  _: ['00000', '00000', '00000', '00000', '00000', '00000', '11111'],
  '?': ['01110', '10001', '00001', '00010', '00100', '00000', '00100'],
  '+': ['00000', '00100', '00100', '11111', '00100', '00100', '00000'],
  '=': ['00000', '00000', '11111', '00000', '11111', '00000', '00000'],
  '×': ['00000', '10001', '01010', '00100', '01010', '10001', '00000'],
};

/* ------------------------------------------------------------ PNG 编码 */

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buffer) {
  let c = 0xffffffff;
  for (let i = 0; i < buffer.length; i++) c = CRC_TABLE[(c ^ buffer[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length, 0);
  const typeBuffer = Buffer.from(type, 'ascii');
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([typeBuffer, data])), 0);
  return Buffer.concat([length, typeBuffer, data, crc]);
}

function encodePngRgb(width, height, pixels) {
  const stride = width * 3 + 1;
  const raw = Buffer.alloc(height * stride);
  for (let y = 0; y < height; y++) {
    raw[y * stride] = 0; // filter: none
    pixels.copy(raw, y * stride + 1, y * width * 3, (y + 1) * width * 3);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr.writeUInt8(8, 8); // bit depth
  ihdr.writeUInt8(2, 9); // color type RGB
  ihdr.writeUInt8(0, 10);
  ihdr.writeUInt8(0, 11);
  ihdr.writeUInt8(0, 12);
  const idat = zlib.deflateSync(raw, { level: 6 });
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', idat),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

/* ------------------------------------------------------------ 画布与绘制 */

class Canvas {
  constructor(width, height) {
    this.w = width;
    this.h = height;
    this.buf = Buffer.alloc(width * height * 3, 255);
  }

  rect(x, y, w, h, [r, g, b]) {
    const x0 = Math.max(0, Math.round(x));
    const y0 = Math.max(0, Math.round(y));
    const x1 = Math.min(this.w, Math.round(x + w));
    const y1 = Math.min(this.h, Math.round(y + h));
    if (x1 <= x0 || y1 <= y0) return;
    for (let yy = y0; yy < y1; yy++) {
      let i = (yy * this.w + x0) * 3;
      for (let xx = x0; xx < x1; xx++) {
        this.buf[i] = r;
        this.buf[i + 1] = g;
        this.buf[i + 2] = b;
        i += 3;
      }
    }
  }

  textWidth(text, scale) {
    return text.length * 6 * scale - scale;
  }

  drawText(text, x, y, scale, color) {
    let cx = Math.round(x);
    const cy = Math.round(y);
    for (const rawChar of String(text).toUpperCase()) {
      const glyph = FONT[rawChar] ?? FONT['?'];
      for (let row = 0; row < 7; row++) {
        const line = glyph[row];
        for (let col = 0; col < 5; col++) {
          if (line[col] === '1') {
            this.rect(cx + col * scale, cy + row * scale, scale, scale, color);
          }
        }
      }
      cx += 6 * scale;
    }
  }
}

function mulberry32(seed) {
  let a = seed >>> 0;
  return function next() {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function hashCode(text) {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

const clamp = (v, min, max) => Math.min(max, Math.max(min, v));

/* ------------------------------------------------------------ 表格图像 */

function renderTableImage(table, archive) {
  const cv = new Canvas(IMAGE_W, IMAGE_H);
  const ink = [24, 39, 66];
  const headBg = [20, 46, 78];
  const headText = [232, 242, 255];
  const grid = [178, 195, 218];
  const rowAlt = [243, 247, 251];
  const muted = [104, 119, 145];
  const accent = archive.accentRgb;

  const M = 62;

  // 顶部题注行
  cv.drawText(`${archive.code}  ${table.codeAscii}`, M, 22, 3, ink);
  const tag = 'HIGH-PRECISION DATA TABLE';
  cv.drawText(tag, IMAGE_W - M - cv.textWidth(tag, 2), 28, 2, muted);

  // 外框
  cv.rect(M, M, IMAGE_W - 2 * M, 5, ink);
  cv.rect(M, IMAGE_H - M - 5, IMAGE_W - 2 * M, 5, ink);
  cv.rect(M, M, 5, IMAGE_H - 2 * M, ink);
  cv.rect(IMAGE_W - M - 5, M, 5, IMAGE_H - 2 * M, ink);

  const x0 = M + 5;
  const y0 = M + 5;
  const innerW = IMAGE_W - 2 * M - 10;
  const headH = 168;

  // 表头带 + 强调色分隔条
  cv.rect(x0, y0, innerW, headH, headBg);
  cv.rect(x0, y0 + headH, innerW, 7, accent);

  const dataTop = y0 + headH + 7;
  const dataBottom = IMAGE_H - M - 5;
  const rowH = (dataBottom - dataTop) / table.rows;
  const colW = innerW / table.columns;

  // 隔行底色
  for (let r = 0; r < table.rows; r += 2) {
    cv.rect(x0, dataTop + r * rowH, innerW, rowH, rowAlt);
  }

  // 网格线（先底后线）
  for (let r = 0; r <= table.rows; r++) {
    cv.rect(x0, Math.round(dataTop + r * rowH), innerW, 2, grid);
  }
  for (let c = 0; c <= table.columns; c++) {
    cv.rect(Math.round(x0 + c * colW), y0, 2, dataBottom - y0, grid);
  }

  // 表头文字（按最长标签自适应字号）
  const labels = table.headers;
  const maxLabelLen = Math.max(...labels.map((s) => s.length));
  const headScale = clamp(Math.floor((colW - 20) / (6 * maxLabelLen)), 2, 6);
  labels.forEach((label, c) => {
    const width = cv.textWidth(label, headScale);
    cv.drawText(label, x0 + c * colW + (colW - width) / 2, y0 + (headH - 7 * headScale) / 2, headScale, headText);
  });

  // 数据单元格（确定性伪数据）
  const rng = mulberry32(hashCode(table.id + archive.id));
  const cellScale = rowH >= 42 ? 3 : 2;
  const cellH = 7 * cellScale;
  for (let r = 0; r < table.rows; r++) {
    for (let c = 0; c < table.columns; c++) {
      const value = table.cell(c, r, rng);
      const tx = x0 + c * colW + 12;
      const ty = dataTop + r * rowH + (rowH - cellH) / 2;
      cv.drawText(value, tx, ty, cellScale, ink);
    }
  }

  // 页脚固定规格说明
  const footer = `${archive.code} / ${table.codeAscii} / ${table.columns} COLS x ${table.rows} ROWS / FIXED SCALE ${IMAGE_W}x${IMAGE_H}`;
  cv.drawText(footer, M + 8, IMAGE_H - 44, 2, muted);

  return encodePngRgb(IMAGE_W, IMAGE_H, cv.buf);
}

/* ------------------------------------------------------------ 档案内容定义 */

const P = (text) => ({ kind: 'paragraph', text });
const H2 = (text) => ({ kind: 'heading', level: 2, text });
const H3 = (text) => ({ kind: 'heading', level: 3, text });
const LIST = (items, ordered = false) => ({ kind: 'list', ordered, items });
const NOTE = (label, text) => ({ kind: 'note', label, text });
const QUOTE = (text) => ({ kind: 'quote', text });

const num = (rng, min, max, digits = 2) => (min + rng() * (max - min)).toFixed(digits);
const pad2 = (n) => String(n).padStart(2, '0');

function paramsCell(prefix, units) {
  return (c, r, rng) => {
    if (c === 0) return pad2(r + 1);
    if (c === 1) return `${prefix}-${pad2((r % 12) + 1)}`;
    if (c === 2) return num(rng, 0.01, 9.99, 3);
    if (c === 3) return num(rng, 10, 9999, rng() > 0.7 ? 0 : 1);
    if (c === 4) return num(rng, 0.001, 0.5, 3);
    return units[c - 5] ?? 'OK';
  };
}

const archives = [
  {
    id: 'manual-cnc-milling',
    title: 'PX-400 数控立式铣床操作与维护手册',
    subtitle: '现场审查用离线档案 · 操作、维护与高精度检验表汇编',
    code: 'GSB-M-50212-A',
    version: '3.2',
    issuer: '华辰精密装备有限公司',
    updatedAt: '2026-03-18',
    accentRgb: [29, 78, 216],
    tables: [
      {
        id: 'cnc-t1',
        code: '表 A-1',
        codeAscii: 'TABLE A-1',
        title: '主要技术参数',
        caption:
          '本表汇总 PX-400 数控立式铣床的行程、主轴、进给与精度参数。审查时请以出厂铭牌与本表核对；高精度原图可在本页放大后逐行读取。',
        columns: 6,
        rows: 34,
        headers: ['NO.', 'ITEM', 'MIN', 'TYP', 'MAX', 'UNIT'],
        cell: paramsCell('AX', ['MM', 'R/MIN', 'MM/MIN', 'UM', 'KW', 'KG']),
      },
      {
        id: 'cnc-t2',
        code: '表 A-2',
        codeAscii: 'TABLE A-2',
        title: '常见报警代码与处置',
        caption:
          '列出控制系统常见报警代码、可能原因与现场处置步骤。临时故障代码需先记录再复位；反复出现的报警应停机检查并填写维修记录。',
        columns: 5,
        rows: 42,
        headers: ['CODE', 'ALARM', 'CAUSE', 'ACTION', 'LEVEL'],
        cell: (c, r, rng) => {
          if (c === 0) return `E${100 + r}`;
          if (c === 1) return ['SPD', 'AXS', 'LUB', 'ENC', 'PWR'][r % 5] + `-${pad2((r % 20) + 1)}`;
          if (c === 2) return ['LOST', 'OVER', 'LOW', 'OPEN', 'DRIFT'][r % 5];
          if (c === 3) return ['RESET', 'CHECK', 'CAL', 'REPL', 'CALL'][r % 5];
          return ['A', 'B', 'C'][Math.floor(rng() * 3)];
        },
      },
      {
        id: 'cnc-t3',
        code: '表 A-3',
        codeAscii: 'TABLE A-3',
        title: '几何精度检验记录',
        caption:
          '几何精度检验按 GB/T 相应标准执行，每项至少取三个测量位置。表中 D1–D3 为三次实测偏差，AVG 为均值，RESULT 给出合格判定。',
        columns: 9,
        rows: 28,
        headers: ['NO.', 'ITEM', 'TOL', 'D1', 'D2', 'D3', 'AVG', 'RESULT', 'UNIT'],
        cell: (c, r, rng) => {
          if (c === 0) return pad2(r + 1);
          if (c === 1) return ['X-AX', 'Y-AX', 'Z-AX', 'SP', 'TAB'][r % 5] + `-${pad2((r % 9) + 1)}`;
          if (c === 2) return num(rng, 0.01, 0.08, 3);
          if (c >= 3 && c <= 5) return num(rng, -0.05, 0.09, 3);
          if (c === 6) return num(rng, 0.0, 0.07, 3);
          if (c === 7) return rng() > 0.12 ? 'PASS' : 'FAIL';
          return 'UM';
        },
      },
      {
        id: 'cnc-t4',
        code: '表 A-4',
        codeAscii: 'TABLE A-4',
        title: '保养周期与紧固件扭矩',
        caption:
          '保养项目按运行小时或日历周期先到为准；扭矩值为 dry 状态下的标准拧紧力矩，使用润滑螺纹时应按工艺文件折算。',
        columns: 7,
        rows: 36,
        headers: ['NO.', 'ITEM', 'PERIOD', 'TORQUE', 'QTY', 'TOOL', 'NOTE'],
        cell: (c, r, rng) => {
          if (c === 0) return pad2(r + 1);
          if (c === 1) return ['BOLT', 'NUT', 'RAIL', 'SCREW', 'COUPL'][r % 5] + `-${pad2((r % 14) + 1)}`;
          if (c === 2) return ['500H', '1000H', '2000H', '3M', '6M', '12M'][r % 6];
          if (c === 3) return num(rng, 5, 420, 0) + 'NM';
          if (c === 4) return String(1 + Math.floor(rng() * 12));
          if (c === 5) return ['T25', 'T30', 'M8', 'M10', 'M12'][r % 5];
          return ['CHK', 'OIL', 'NEW', 'GAP'][r % 4];
        },
      },
    ],
    pages: [
      { id: 'cover', kind: 'cover', title: '封面' },
      { id: 'toc', kind: 'toc', title: '目录' },
      {
        id: 'p-safety',
        kind: 'text',
        title: '第一章　安全须知与适用范围',
        blocks: [
          H2('1.1 适用范围'),
          P('本手册适用于 PX-400 系列数控立式铣床的安装确认、日常操作、预防性维护与精度检验。手册中的参数、周期与扭矩数据对应出厂版本 V3.2；现场加装备件或控制系统升级后，应以随机更新页为准。'),
          P('档案预览台中的正文与高精度表拆分为两类资源：普通文字在打开档案后即可阅读；表 A-1 至表 A-4 的高精度原图仅在翻到对应表页时才开始获取，关闭档案或切走表页会立即中止尚未完成的下载。'),
          H2('1.2 人身安全'),
          LIST([
            '开机前确认防护门、急停按钮与联锁开关功能正常，严禁短接安全联锁运行。',
            '主轴运转时不得打开防护门测量、清理或调整工件；测量几何精度必须在静止状态下进行。',
            '清理切屑使用专用钩子与毛刷，禁止用压缩空气直接吹向皮肤或电气柜。',
            '电气柜检修必须执行停电、验电、挂牌上锁流程，电容放电时间不少于五分钟。',
          ]),
          NOTE('审查提示', '并排比对两份手册时，左右两栏的缩放比例、滚动位置和页码彼此独立；在左栏放大表 A-2 不会改变右栏的显示比例。'),
          QUOTE('“先确认状态，再动手操作；先停止下载，再关闭档案。”—— 现场审查通用原则'),
        ],
      },
      {
        id: 'p-panel',
        kind: 'text',
        title: '第二章　操作面板与指示灯',
        blocks: [
          H2('2.1 面板分区'),
          P('操作面板自上而下分为状态指示区、程序编辑区、手动操作区与进给倍率区。状态指示区的三色灯分别表示运行（绿）、待机（黄）与报警（红），报警时应先读取屏幕报警号，再对照本手册表 A-2 处置。'),
          H3('2.1.1 常用按键'),
          LIST([
            '循环启动：绿色带箭头按键，仅在报警复位、程序选择与防护关闭条件满足时有效。',
            '进给保持：暂停当前程序，主轴与进给按程序设定减速停止，恢复时从断点继续。',
            '手轮/点动：用于对刀与近距离移动，倍率档位 ×1、×10、×100 对应每格 0.001、0.01、0.1 mm。',
            '急停：红色蘑菇头，拍下后切断伺服动力；恢复时需顺时针旋出并重新复位。',
          ], true),
          H2('2.2 开机与回零'),
          P('按“总电源 → 控制电源 → 伺服上电”的顺序开机，等待控制系统完成自检（约 40 秒）。自检通过后执行各轴回零，回零过程中注意观察是否有异常声响或坐标漂移。'),
          NOTE('慢网络说明', '在网络较慢或资源临时失败的环境里，表页会显示下载进度与自动重试；重试按 0.3 秒、0.6 秒、1.2 秒退避，最多尝试四次，关闭窗格会取消等待中的重试。'),
        ],
      },
      { id: 'p-t1', kind: 'table', title: '第三章　主要技术参数（表 A-1）', tableId: 'cnc-t1' },
      {
        id: 'p-setup',
        kind: 'text',
        title: '第四章　工件装夹与对刀流程',
        blocks: [
          H2('4.1 装夹原则'),
          P('工件装夹应保证定位基准可靠、夹紧力作用点位于支撑正上方，并为刀具路径留出足够空间。使用平口钳时，工件高出钳口的高度应满足加工深度并留有 2 mm 以上安全余量。'),
          LIST([
            '装夹前清理工作台、钳口与定位面，切屑与毛刺是造成尺寸偏差的常见原因。',
            '较长工件采用“一夹一顶”或双压板方案，压板螺栓尽量靠近工件。',
            '粗加工与精加工之间建议重新校核夹紧力矩，防止应力释放导致位移。',
          ]),
          H2('4.2 对刀步骤'),
          P('采用寻边器与 Z 轴设定器分别建立 G54 坐标系的 X、Y、Z 零点。对刀完成后应录入刀补表，并以单段试切 0.2 mm 的方式验证坐标方向与补偿值。'),
          NOTE('位置保持', '调整浏览器窗口大小或通过浏览器历史在“并排审查”与“单份直达”之间往返后，预览台会按归一化位置恢复你正在看的页码、比例与滚动位置，不需要重新翻页。'),
        ],
      },
      {
        id: 'p-maintain',
        kind: 'text',
        title: '第五章　日常维护与润滑',
        blocks: [
          H2('5.1 每日点检'),
          P('每日开机前检查润滑油位、冷却液浓度与气压表读数；加工结束后清理切屑、擦拭导轨并在导轨面涂抹少量导轨油。点检结果应记录在设备运行日志中。'),
          H2('5.2 润滑系统'),
          P('自动润滑泵按设定间隔向各导轨副与丝杠供脂/供油，油路分配器的指示销应周期性动作。若某一润滑点长期不出油，应依次检查油位、管路堵塞与分配器动作，具体周期与扭矩见本章表 A-4。'),
          LIST([
            '导轨油推荐黏度等级 ISO VG68，不得与其他牌号混用。',
            '冷却水箱每三个月清理一次，冷却液浓度维持在 6%–10%。',
            '气源压力保持在 0.5–0.7 MPa，每日排放过滤器积水。',
          ]),
        ],
      },
      { id: 'p-t2', kind: 'table', title: '第六章　报警代码与处置（表 A-2）', tableId: 'cnc-t2' },
      {
        id: 'p-lube',
        kind: 'text',
        title: '第七章　润滑周期与保养项目',
        blocks: [
          H2('7.1 周期定义'),
          P('保养周期同时按运行小时与日历时间管理，以先到者为准。两班制生产时，500 小时项目约每 3–4 周触发一次；长期停机超过一个月时，应在启用前执行一次 1000 小时级别保养。'),
          LIST([
            '500 小时：检查油位、清理过滤器、检查皮带张紧与护罩密封。',
            '1000 小时：更换润滑脂、检查丝杠反向间隙、校验刀库定位。',
            '2000 小时：更换冷却液、检查主轴轴承温升与电机碳刷（如适用）。',
            '12 个月：全面精度检验（表 A-3）、紧固件扭矩复核（表 A-4）与电气柜除尘。',
          ], true),
          NOTE('隔离原则', '一份档案的表格下载失败或被关闭，不会影响另一份档案的重试与加载；每个窗格持有独立的请求控制器与状态仓库。'),
        ],
      },
      {
        id: 'p-geometry',
        kind: 'text',
        title: '第八章　几何精度检验方法',
        blocks: [
          H2('8.1 检验环境'),
          P('几何精度检验应在恒温车间（20±2 ℃）进行，机床开机预热不少于 30 分钟，检验前完成各轴往复运动以使导轨温度均匀。量具包括百分表、大理石平尺、方规、水平仪与激光干涉仪。'),
          H2('8.2 数据记录'),
          P('每项检验在行程的两端与中间三个位置测量，每个位置重复三次。记录时保留原始读数，不得只填写合格结论；完整记录格式见表 A-3，偏差单位为微米。'),
          QUOTE('精度数据的价值在于可追溯：原始读数、量具编号、环境温度与检验人缺一不可。'),
        ],
      },
      { id: 'p-t3', kind: 'table', title: '第九章　几何精度检验记录（表 A-3）', tableId: 'cnc-t3' },
      {
        id: 'p-electrical',
        kind: 'text',
        title: '第十章　电气系统与接地',
        blocks: [
          H2('10.1 供电与接地'),
          P('机床要求三相五线制 380 V±10%、50 Hz 供电，保护接地电阻不大于 4 Ω。接地端子应独立引至车间接地网，不得利用水管或桥架作为接地通路。'),
          LIST([
            '电气柜保持密封，柜内温度超过 40 ℃ 时检查空调或风扇。',
            '伺服驱动器与主轴变频器的散热片每半年除尘一次。',
            '更换任何板卡前断开总电源并佩戴防静电手环。',
            '电缆拖链内电缆每季度检查磨损与固定情况。',
          ]),
          H2('10.2 后备电池'),
          P('系统参数与绝对编码器位置由锂电池保持，电池电压低报警出现后应在一周内更换；更换时保持控制系统上电，避免丢失零点数据。'),
        ],
      },
      { id: 'p-t4', kind: 'table', title: '第十一章　保养周期与扭矩（表 A-4）', tableId: 'cnc-t4' },
      {
        id: 'p-accept',
        kind: 'text',
        title: '第十二章　验收、交付与培训',
        blocks: [
          H2('12.1 验收文件'),
          P('交付时应提供出厂检验报告、几何精度检验记录、合格证、装箱单、电气原理图与本手册。用户应按合同约定的验收大纲完成空载、负载与精度三阶段验收。'),
          H2('12.2 培训要求'),
          LIST([
            '操作培训不少于 16 学时，覆盖面板操作、程序编辑、对刀与安全。',
            '维护培训不少于 8 学时，覆盖润滑、报警处置与易损件更换。',
            '培训后进行实操考核，合格人员名单由设备管理部门存档。',
          ], true),
        ],
      },
      {
        id: 'p-glossary',
        kind: 'text',
        title: '附录 A　术语与缩略语',
        blocks: [
          H2('A.1 术语'),
          LIST([
            'G54：工件坐标系之一，通过对刀确定工件原点在机床坐标系中的位置。',
            '反向间隙：坐标轴反向运动时，因传动副间隙造成的指令与实际位移之差。',
            '刀补：刀具长度与半径补偿，使程序按工件轮廓编写而无需考虑刀具尺寸。',
            'MTBF：平均无故障工作时间，衡量设备可靠性的统计指标。',
          ]),
        ],
      },
      {
        id: 'p-revision',
        kind: 'text',
        title: '附录 B　修订记录与联系方式',
        blocks: [
          H2('B.1 修订记录'),
          LIST([
            'V3.0（2025-06）：重写安全章节，更新报警代码表。',
            'V3.1（2025-11）：补充几何精度三位置测量说明。',
            'V3.2（2026-03）：统一表 A-1 至 A-4 固定规格，新增离线预览台配套说明。',
          ]),
          H2('B.2 服务联系'),
          P('售后服务热线：400-000-5021（工作日 8:30–17:30）；备件邮箱：service@example.invalid。本档案为离线审查夹具，文中联系方式均为占位信息。'),
          NOTE('说明', '本手册及其高精度表图片由审查环境的固定夹具脚本生成，用于性能与状态隔离验证，不对应真实设备。'),
        ],
      },
    ],
  },

  {
    id: 'manual-spectrum-analyzer',
    title: 'RT-120 便携式频谱分析仪检定规程',
    subtitle: '计量审查用离线档案 · 检定条件、记录表格与不确定度评定',
    code: 'GSB-M-50212-B',
    version: '2.1',
    issuer: '中电计量技术研究院',
    updatedAt: '2026-01-09',
    accentRgb: [180, 83, 9],
    tables: [
      {
        id: 'sa-t1',
        code: '表 B-1',
        codeAscii: 'TABLE B-1',
        title: '主要技术指标与允许误差',
        caption:
          '规定 RT-120 频谱分析仪频率范围、分辨率带宽、电平测量范围与最大允许误差。检定前应确认仪器预热时间与参考电平设置满足本表要求。',
        columns: 8,
        rows: 30,
        headers: ['NO.', 'ITEM', 'RANGE', 'TOL', 'UNIT', 'COND', 'CLASS', 'NOTE'],
        cell: (c, r, rng) => {
          if (c === 0) return pad2(r + 1);
          if (c === 1) return ['FREQ', 'RBW', 'LEVEL', 'DANL', 'SPAN'][r % 5] + `-${pad2((r % 8) + 1)}`;
          if (c === 2) return ['9K-3G', '1HZ-3M', '-130-20', '100HZ', '0-3G'][r % 5];
          if (c === 3) return num(rng, 0.05, 2.5, 2);
          if (c === 4) return ['HZ', 'DB', 'DBM', 'DBM/HZ', 'MHZ'][r % 5];
          if (c === 5) return ['23C', 'WARM', '50OHM', 'AUTO'][r % 4];
          if (c === 6) return ['1', '2', 'A', 'B'][r % 4];
          return rng() > 0.5 ? 'REF' : 'CHK';
        },
      },
      {
        id: 'sa-t2',
        code: '表 B-2',
        codeAscii: 'TABLE B-2',
        title: '频率准确度检定记录',
        caption:
          '使用频率标准源输出标准频率，在六个频点各测量三次。记录示值、标准值与修正值，示值误差不得超过表 B-1 给出的允许限。',
        columns: 10,
        rows: 40,
        headers: ['NO.', 'FSET', 'STD', 'M1', 'M2', 'M3', 'MEAN', 'ERR', 'LIMIT', 'JUDGE'],
        cell: (c, r, rng) => {
          if (c === 0) return pad2(r + 1);
          if (c === 1) return [ '10M', '100M', '500M', '1G', '2G', '3G'][r % 6];
          if (c === 2) return num(rng, 9.999, 3000.0, 4);
          if (c >= 3 && c <= 5) return num(rng, 9.998, 3000.001, 4);
          if (c === 6) return num(rng, 9.999, 3000.0, 4);
          if (c === 7) return num(rng, -0.8, 0.8, 3);
          if (c === 8) return '±1.0';
          return rng() > 0.1 ? 'PASS' : 'FAIL';
        },
      },
      {
        id: 'sa-t3',
        code: '表 B-3',
        codeAscii: 'TABLE B-3',
        title: '电平线性度测试数据',
        caption:
          '在 1 GHz 频点以 10 dB 步进改变标准源输出电平，记录分析仪读数。高精度原图包含全部 44 个测试点的网格数据，可放大核对小数点后两位。',
        columns: 12,
        rows: 44,
        headers: ['NO.', 'SET', 'M1', 'M2', 'M3', 'MEAN', 'DELTA', 'LIN', 'ATT', 'RBW', 'TEMP', 'JUDGE'],
        cell: (c, r, rng) => {
          if (c === 0) return pad2(r + 1);
          if (c === 1) return String(-20 - (r % 11) * 10);
          if (c >= 2 && c <= 4) return num(rng, -119, 19, 2);
          if (c === 5) return num(rng, -119, 19, 2);
          if (c === 6) return num(rng, -0.3, 0.3, 2);
          if (c === 7) return num(rng, 0.0, 0.9, 3);
          if (c === 8) return ['0', '10', '20'][r % 3];
          if (c === 9) return ['1K', '10K', '100K'][r % 3];
          if (c === 10) return num(rng, 20.5, 24.5, 1) + 'C';
          return rng() > 0.08 ? 'PASS' : 'FAIL';
        },
      },
      {
        id: 'sa-t4',
        code: '表 B-4',
        codeAscii: 'TABLE B-4',
        title: '检定项目与周期汇总',
        caption:
          '汇总首次检定、后续检定与使用中检查的项目、方法依据与建议周期。频谱分析仪的检定周期一般不超过一年，高负荷使用场景建议半年。',
        columns: 7,
        rows: 26,
        headers: ['NO.', 'ITEM', 'FIRST', 'PERIOD', 'METHOD', 'STD', 'RECORD'],
        cell: (c, r, rng) => {
          if (c === 0) return pad2(r + 1);
          if (c === 1) return ['FREQ', 'LEVEL', 'LIN', 'SFDR', 'RBW', 'SWEEP'][r % 6] + `-${pad2((r % 6) + 1)}`;
          if (c === 2) return rng() > 0.3 ? 'YES' : 'NO';
          if (c === 3) return ['6M', '12M', '24M'][r % 3];
          if (c === 4) return ['G1', 'G2', 'G3'][r % 3];
          if (c === 5) return ['JJF', 'GB/T', 'CAL'][r % 3];
          return `R-${pad2(r + 1)}`;
        },
      },
    ],
    pages: [
      { id: 'cover', kind: 'cover', title: '封面' },
      { id: 'toc', kind: 'toc', title: '目录' },
      {
        id: 'p-scope',
        kind: 'text',
        title: '第一章　适用范围与检定条件',
        blocks: [
          H2('1.1 适用范围'),
          P('本规程适用于 RT-120 型便携式频谱分析仪的首次检定、后续检定与使用中检查，频率覆盖范围 9 kHz–3 GHz。同类指标的其他型号可参照执行，但允许误差与配套标准器应以对应技术说明书为准。'),
          P('本次离线审查同时打开本规程与《PX-400 数控铣床操作与维护手册》并排核对。两份档案的阅读状态完全隔离：在任一栏调整比例、拖动位置或跳转页码，都不会写入另一栏的控制器。'),
          H2('1.2 环境条件'),
          LIST([
            '环境温度：(23 ± 5) ℃，检定过程中温度波动不超过 2 ℃/h。',
            '相对湿度：≤ 75%，无凝露。',
            '供电电源：220 V ± 10%，50 Hz，接地可靠。',
            '周围无强电磁干扰、无强烈振动与腐蚀性气体。',
          ]),
          NOTE('资源边界', '规程正文（含全部条款文字）随档案清单一次性可用；表 B-1 至 B-4 的高精度原图属于按需资源，只有翻到对应表页且该窗格处于查看状态时才会请求。'),
        ],
      },
      {
        id: 'p-standards',
        kind: 'text',
        title: '第二章　计量标准器与配套设备',
        blocks: [
          H2('2.1 标准器配置'),
          P('检定频率准确度应使用频率标准源（准确度优于被检仪器允许误差的 1/3）；电平检定使用经过校准的射频信号源与功率计；必要时配置同轴衰减器、隔离器与匹配负载。'),
          LIST([
            '频率标准源：10 MHz 基准，年漂移 ≤ 5×10⁻⁹。',
            '射频信号源：9 kHz–3 GHz，电平准确度 ≤ 0.3 dB。',
            '功率计与探头：覆盖 10 MHz–3 GHz，校准证书在有效期内。',
            '配套电缆与适配器：使用前检查驻波与接头磨损。',
          ], true),
          H2('2.2 设备状态确认'),
          P('所有计量标准器应具有有效校准/检定证书；开机后按仪器说明书预热，频谱分析仪预热时间不少于 30 分钟，信号源不少于 20 分钟。'),
        ],
      },
      { id: 'p-t1', kind: 'table', title: '第三章　技术指标与允许误差（表 B-1）', tableId: 'sa-t1' },
      {
        id: 'p-visual',
        kind: 'text',
        title: '第四章　外观与工作正常性检查',
        blocks: [
          H2('4.1 外观检查'),
          LIST([
            '仪器铭牌、型号、编号与制造厂标识清晰完整。',
            '旋钮、按键、连接器无松动、缺损；显示屏无明显坏点与裂纹。',
            '附件（电源线、天线、校准件）齐全且在有效期内。',
          ]),
          H2('4.2 工作正常性'),
          P('开机后自检全部通过，面板按键与旋钮响应正常；输入 100 MHz、−20 dBm 单频信号，屏幕应出现清晰谱线，读数与信号源设置在允许范围内。'),
          NOTE('失败处理', '若高精度表图片因临时网络故障加载失败，页面会自动重试并在表格框内显示原因；连续失败后出现“重新加载本表”按钮，重试与关闭操作均不会影响并排的另一份档案。'),
        ],
      },
      {
        id: 'p-freq',
        kind: 'text',
        title: '第五章　频率响应检定方法',
        blocks: [
          H2('5.1 频点选择'),
          P('在频段内选取不少于六个检定点：低频端、中间频率、上限频率以及用户常用频率。每个检定点设置参考电平、分辨率带宽与扫宽，记录三次测量值。'),
          H2('5.2 数据处理'),
          P('频率示值误差按 Δf = f示 − f标 计算，并换算为相对误差 Δf/f标。三次测量的平均值作为该点示值，全部数据记入表 B-2；当任一频点超差时，应增加测点并判断是系统性偏差还是通道故障。'),
          QUOTE('频率检定的关键是基准溯源：标准源的校准不确定度应纳入最终不确定度评定。'),
        ],
      },
      { id: 'p-t2', kind: 'table', title: '第六章　频率准确度记录（表 B-2）', tableId: 'sa-t2' },
      {
        id: 'p-level',
        kind: 'text',
        title: '第七章　电平测量与线性度',
        blocks: [
          H2('7.1 电平准确度'),
          P('在 1 GHz 频点，信号源输出 −100 dBm 至 +10 dBm 范围的标准电平，以 10 dB 步进；频谱仪参考电平设置为高于被测电平 10 dB 以上，衰减器置自动或固定一致档位。'),
          H2('7.2 线性度'),
          P('电平线性度用相邻步进的读数差与理论步进（10 dB）之差评价。测试数据共 11 个电平点、每点三次读数，完整 44 行记录见页内表 B-3 的高精度原图。'),
          LIST([
            '测量前执行自校准或使用内置校准信号。',
            '更换电平档位后等待读数稳定再记录。',
            '电缆损耗应按校准值修正，修正记录一并归档。',
          ]),
        ],
      },
      { id: 'p-t3', kind: 'table', title: '第八章　电平线性度测试数据（表 B-3）', tableId: 'sa-t3' },
      {
        id: 'p-spurious',
        kind: 'text',
        title: '第九章　杂散响应与屏蔽检查',
        blocks: [
          H2('9.1 杂散响应'),
          P('在无信号输入与接入标准信号两种状态下全频段扫描，记录仪器自身产生的杂散谱线频率与幅度。内部杂散幅度应低于技术指标规定的显示平均噪声电平加允许余量。'),
          H2('9.2 屏蔽与接地'),
          P('检查输入端口屏蔽连续性与机壳接地；在强干扰环境下可比较靠近与远离干扰源时的底噪变化，确认仪器外壳与电缆屏蔽层接地良好。'),
        ],
      },
      { id: 'p-t4', kind: 'table', title: '第十章　检定项目与周期（表 B-4）', tableId: 'sa-t4' },
      {
        id: 'p-result',
        kind: 'text',
        title: '第十一章　检定结果处理与周期',
        blocks: [
          H2('11.1 结果判定'),
          P('所有检定项目均符合表 B-1 要求时，判定合格并出具检定证书；任一关键项目超差判定不合格，出具检定结果通知书并注明不合格项。经调试或维修后的仪器应重新进行全项目检定。'),
          H2('11.2 检定周期'),
          LIST([
            '一般使用场景检定周期不超过 12 个月。',
            '高频使用、移动携带或环境恶劣场景建议 6 个月。',
            '期间出现跌落、维修或软件升级后应进行使用中检查。',
          ], true),
          NOTE('历史返回', '在单份直达页面点击浏览器后退回到并排审查时，两栏会恢复离开前各自的页码、比例与滚动位置；窗口尺寸变化后按归一化比例复位，表格占位框始终保留固定宽高比。'),
        ],
      },
      {
        id: 'p-uncertainty',
        kind: 'text',
        title: '附录 B　不确定度评定要点',
        blocks: [
          H2('B.1 频率测量'),
          P('频率准确度测量的不确定度主要来自频率标准源准确度、仪器分辨率与重复性。按 A 类评定重复性分量，按 B 类评定标准器与分辨力分量，合成后取扩展不确定度（k=2）。'),
          H2('B.2 电平测量'),
          P('电平测量不确定度包括信号源电平准确度、电缆损耗校准、频谱仪线性度与读数重复性；线性度分量可直接取自表 B-3 的最大偏差。'),
        ],
      },
      {
        id: 'p-records',
        kind: 'text',
        title: '附录 C　原始记录格式说明',
        blocks: [
          P('原始记录应包含：仪器名称、型号、编号、送检单位、检定日期、环境条件、标准器信息、全部实测数据、计算过程、判定结论与检定/核验人员签名。'),
          LIST([
            '记录不得随意涂改；更改处应杠改并签名注明日期。',
            '电子记录应导出为不可修改格式并备份。',
            '高精度表截图或打印件应与原始数据表一同归档。',
          ]),
        ],
      },
      {
        id: 'p-revision',
        kind: 'text',
        title: '附录 D　修订记录',
        blocks: [
          LIST([
            'V1.0（2024-05）：首次发布。',
            'V2.0（2025-08）：增加电平线性度 44 点记录要求。',
            'V2.1（2026-01）：固定表 B-1 至 B-4 图像规格，配套离线预览台验证。',
          ]),
          NOTE('说明', '本规程为任务验证用虚构夹具，计量条款为示例性内容，不构成真实检定依据。'),
        ],
      },
    ],
  },
];

/* ------------------------------------------------------------ 生成主流程 */

function ensureDir(dir) {
  fs.mkdirSync(dir, { recursive: true });
}

function writeJson(file, value) {
  fs.writeFileSync(file, JSON.stringify(value, null, 2) + '\n', 'utf8');
}

function main() {
  ensureDir(PUBLIC_ARCHIVES);
  ensureDir(BENCH_RESULTS);

  const scaleEvidence = {
    generatedAt: 'fixed-fixture（确定性生成，无时间戳写入产物）',
    imageWidth: IMAGE_W,
    imageHeight: IMAGE_H,
    imageFormat: 'image/png (RGB, 8-bit, filter 0, zlib level 6)',
    archives: [],
    totalTableCount: 0,
    totalTableBytes: 0,
  };

  const indexEntries = [];

  for (const archive of archives) {
    const archiveDir = path.join(PUBLIC_ARCHIVES, archive.id);
    const tableDir = path.join(archiveDir, 'tables');
    ensureDir(tableDir);

    const manifestTables = {};
    const evidenceTables = [];

    for (const table of archive.tables) {
      const png = renderTableImage(table, archive);
      const fileName = `${table.id}.png`;
      const filePath = path.join(tableDir, fileName);
      fs.writeFileSync(filePath, png);
      const sha256 = crypto.createHash('sha256').update(png).digest('hex');

      manifestTables[table.id] = {
        id: table.id,
        code: table.code,
        title: table.title,
        caption: table.caption,
        src: `tables/${fileName}`,
        width: IMAGE_W,
        height: IMAGE_H,
        columns: table.columns,
        rows: table.rows,
        bytes: png.length,
        sha256,
      };

      evidenceTables.push({
        id: table.id,
        code: table.code,
        file: `archives/${archive.id}/tables/${fileName}`,
        columns: table.columns,
        rows: table.rows,
        width: IMAGE_W,
        height: IMAGE_H,
        bytes: png.length,
        sha256,
      });
      scaleEvidence.totalTableCount += 1;
      scaleEvidence.totalTableBytes += png.length;
    }

    const manifest = {
      id: archive.id,
      title: archive.title,
      subtitle: archive.subtitle,
      code: archive.code,
      version: archive.version,
      issuer: archive.issuer,
      updatedAt: archive.updatedAt,
      language: 'zh-CN',
      pageWidth: 820,
      pageHeight: 1160,
      pages: archive.pages.map((page, index) => ({ ...page, index })).map(({ index, ...page }) => page),
      tables: manifestTables,
    };

    writeJson(path.join(archiveDir, 'manifest.json'), manifest);
    indexEntries.push({
      id: archive.id,
      title: archive.title,
      code: archive.code,
      manifest: `archives/${archive.id}/manifest.json`,
    });

    scaleEvidence.archives.push({
      id: archive.id,
      title: archive.title,
      code: archive.code,
      pageCount: archive.pages.length,
      tableCount: archive.tables.length,
      tablePageIndexes: archive.pages
        .map((p, i) => (p.kind === 'table' ? i : -1))
        .filter((i) => i >= 0),
      tables: evidenceTables,
      tableBytes: evidenceTables.reduce((sum, t) => sum + t.bytes, 0),
    });

    console.log(
      `[fixtures] ${archive.code} ${archive.id}: ${archive.pages.length} pages, ` +
        `${archive.tables.length} tables`,
    );
    for (const t of evidenceTables) {
      console.log(
        `           - ${t.code} ${t.id}.png ${t.width}x${t.height} ` +
          `${t.columns}x${t.rows} ${(t.bytes / 1024).toFixed(1)} KB ${t.sha256.slice(0, 12)}`,
      );
    }
  }

  const index = {
    archives: indexEntries,
    defaults: { left: archives[0].id, right: archives[1].id },
    fixture: {
      imageWidth: IMAGE_W,
      imageHeight: IMAGE_H,
      tablesPerArchive: archives[0].tables.length,
      archives: archives.length,
    },
  };
  writeJson(path.join(PUBLIC_ARCHIVES, 'index.json'), index);
  writeJson(path.join(BENCH_RESULTS, 'fixture-scale.json'), scaleEvidence);

  console.log(
    `[fixtures] done: ${scaleEvidence.totalTableCount} PNG tables, ` +
      `total ${(scaleEvidence.totalTableBytes / 1024 / 1024).toFixed(2)} MB`,
  );
}

main();
