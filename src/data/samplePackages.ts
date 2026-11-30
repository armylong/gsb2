import type { AttachmentFile, InstructionPackage } from '../core/types';

/** 生成一张内联 SVG 小图;参数相同则字符串逐字相同 → 内容哈希相同 */
function svg(label: string, bg: string, accent: string): string {
  const doc = `<svg xmlns="http://www.w3.org/2000/svg" width="240" height="160" viewBox="0 0 240 160">
<rect width="240" height="160" rx="10" fill="${bg}"/>
<rect x="14" y="14" width="212" height="104" rx="8" fill="none" stroke="${accent}" stroke-width="2" stroke-dasharray="6 5"/>
<path d="M30 104 L70 40 L110 104 Z" fill="none" stroke="${accent}" stroke-width="2"/>
<circle cx="170" cy="62" r="22" fill="none" stroke="${accent}" stroke-width="2"/>
<text x="120" y="140" text-anchor="middle" font-family="sans-serif" font-size="15" fill="#1f2937">${label}</text>
</svg>`;
  return `data:image/svg+xml;utf8,${encodeURIComponent(doc)}`;
}

function file(path: string, content: string): AttachmentFile {
  return { path, mime: 'image/svg+xml', content };
}

// ---- 两包共用的同内容附件(逐字相同 → 哈希相同,可共用) ----
const imgBase = svg('底盘折线图', '#dcfce7', '#16a34a');
const imgWall = svg('四面墙展开图', '#fef9c3', '#ca8a04');
const imgRoof = svg('锥形屋顶展开图', '#fee2e2', '#dc2626');
const imgDecal = svg('腰线水贴', '#f3e8ff', '#9333ea');
// A 包 1.0 缺这张图,B 包与修正包都带 —— 同内容卡可跨包借用附件
const imgFlag = svg('旗杆与旗面展开图', '#fef3c7', '#d97706');

/** A 组:尖顶城堡小组 —— 故意带一处缺附件、一处断跳转 */
export const samplePackageA: InstructionPackage = {
  kind: 'instruction-package',
  packageId: 'castle-alpha',
  name: '尖顶城堡讲解包',
  group: '尖顶城堡小组',
  revision: '1.0',
  cards: [
    {
      id: 'base',
      title: '城堡主体拼装',
      version: 'r1',
      cover: 'assets/parts.svg',
      steps: [
        { title: '预折底盘', text: '沿刻痕预折所有舌片,注意不要压断折线。', image: 'assets/base.svg' },
        { title: '围合墙体', text: '四面墙依次咬合,在内侧点少量白胶固定。', image: 'assets/wall.svg' },
        { title: '粘贴屋顶', text: '锥形屋顶沿接缝合拢,压在墙顶舌片上。', image: 'assets/roof.svg' },
      ],
      jumps: ['flag'],
    },
    {
      id: 'flag',
      title: '旗杆与旗面',
      version: 'r1',
      steps: [
        // flag.svg 在本包缺失 —— 单条断掉的附件引用
        { title: '卷制旗杆', text: '用牙签卷紧旗面纸条,末端涂胶封口。', image: 'assets/flag.svg' },
      ],
      // finishing 卡片在本包不存在 —— 单条断掉的跳转
      jumps: ['finishing'],
    },
  ],
  files: [
    // 与 B 包同名但内容不同
    file('assets/parts.svg', svg('零件展开图 · A 组版式', '#dbeafe', '#2563eb')),
    file('assets/base.svg', imgBase),
    file('assets/wall.svg', imgWall),
    file('assets/roof.svg', imgRoof),
    // 本包内没有任何卡片引用它,但 B 包的收尾卡会用到
    file('assets/decal.svg', imgDecal),
  ],
};

/** B 组:圆顶城堡小组 —— 同名卡片有新版本,多出两张卡,附件有同有异 */
export const samplePackageB: InstructionPackage = {
  kind: 'instruction-package',
  packageId: 'castle-beta',
  name: '圆顶城堡讲解包',
  group: '圆顶城堡小组',
  revision: '1.0',
  cards: [
    {
      id: 'base',
      title: '城堡主体拼装',
      version: 'r2',
      cover: 'assets/parts.svg',
      steps: [
        { title: '底盘编号', text: '先给底盘每个舌片编号,返工更容易定位。', image: 'assets/base.svg' },
        { title: '加衬围合', text: '墙体内侧加一层衬纸,再依次咬合围合。', image: 'assets/wall.svg' },
        { title: '檐口屋顶', text: '屋顶先贴檐口条,再压到墙顶舌片上。', image: 'assets/roof.svg' },
      ],
      jumps: ['flag'],
    },
    {
      id: 'flag',
      title: '旗杆与旗面',
      version: 'r1',
      // 与 A 包 flag r1 逐字相同 —— 同一张卡的重复副本
      steps: [
        { title: '卷制旗杆', text: '用牙签卷紧旗面纸条,末端涂胶封口。', image: 'assets/flag.svg' },
      ],
      jumps: ['finishing'],
    },
    {
      id: 'finishing',
      title: '收尾与水贴',
      version: 'r2',
      steps: [
        { title: '贴腰线', text: '水贴泡水 10 秒后滑贴到墙腰位置。', image: 'assets/decal.svg' },
        { title: '整体压平', text: '检查所有尖角,用钝头镊子轻轻压平。' },
      ],
      jumps: [],
    },
    {
      id: 'deco',
      title: '侧墙装饰旗',
      version: 'r1',
      steps: [
        { title: '压弧度', text: '装饰旗沿长边压出轻微弧度。', image: 'assets/deco.svg' },
        { title: '插入侧墙', text: '插入侧墙预留缝,背面折脚固定。' },
      ],
      jumps: [],
    },
  ],
  files: [
    // 同名 assets/parts.svg,内容与 A 包不同
    file('assets/parts.svg', svg('零件展开图 · B 组版式(带编号)', '#ffe4e6', '#e11d48')),
    // 以下四份与 A 包逐字相同
    file('assets/base.svg', imgBase),
    file('assets/wall.svg', imgWall),
    file('assets/roof.svg', imgRoof),
    file('assets/decal.svg', imgDecal),
    // 仅 B 包拥有
    file('assets/deco.svg', svg('装饰旗小图', '#cffafe', '#0891b2')),
    // A 包 1.0 漏掉的图,B 包里有
    file('assets/flag.svg', imgFlag),
  ],
};

/** A 组修正包:补齐 flag.svg 与 finishing 卡;base 保持原样,flag 改版 */
export const samplePackageAFixed: InstructionPackage = {
  kind: 'instruction-package',
  packageId: 'castle-alpha',
  name: '尖顶城堡讲解包',
  group: '尖顶城堡小组',
  revision: '1.1',
  cards: [
    // base r1 与 1.0 完全一致 —— 已确认且内容没变的决定应沿用
    {
      id: 'base',
      title: '城堡主体拼装',
      version: 'r1',
      cover: 'assets/parts.svg',
      steps: [
        { title: '预折底盘', text: '沿刻痕预折所有舌片,注意不要压断折线。', image: 'assets/base.svg' },
        { title: '围合墙体', text: '四面墙依次咬合,在内侧点少量白胶固定。', image: 'assets/wall.svg' },
        { title: '粘贴屋顶', text: '锥形屋顶沿接缝合拢,压在墙顶舌片上。', image: 'assets/roof.svg' },
      ],
      jumps: ['flag'],
    },
    {
      id: 'flag',
      title: '旗杆与旗面',
      version: 'r1.1',
      steps: [
        { title: '卷制旗杆', text: '用牙签卷紧旗面纸条,末端涂胶封口。', image: 'assets/flag.svg' },
        { title: '调整旗面', text: '旗面与旗杆保持 30° 夹角,静置一分钟再松手。' },
      ],
      jumps: ['finishing'],
    },
    {
      id: 'finishing',
      title: '收尾与水贴',
      version: 'r1',
      steps: [
        { title: '贴基础腰线', text: '水贴泡水后滑贴到墙腰,用棉片吸干余水。', image: 'assets/decal.svg' },
      ],
      jumps: [],
    },
  ],
  files: [
    file('assets/parts.svg', svg('零件展开图 · A 组版式', '#dbeafe', '#2563eb')),
    file('assets/base.svg', imgBase),
    file('assets/wall.svg', imgWall),
    file('assets/roof.svg', imgRoof),
    file('assets/decal.svg', imgDecal),
    // 1.0 缺失的附件已补齐(与 B 包同内容)
    file('assets/flag.svg', imgFlag),
  ],
};
