// 三种程序生成表面的元数据与渲染参数。
// 本模块是纯数据，体积很小，会随主入口加载；
// 真正的 WebGL 渲染器 / 着色器 / 纹理生成在 src/stage/ 下，由打开试片时动态 import。

export type MaterialId = 'glaze' | 'brush' | 'matte';

/** 基准固定预览使用的光源角度（度），与卡片视觉、重置按钮保持一致 */
export const DEFAULT_LIGHT = { az: 26, el: 20, intensity: 1 } as const;

export interface SpecItem {
  label: string;
  value: string;
}

export interface MaterialRenderParams {
  /** 着色器材质分支 */
  mode: 'glaze' | 'brush' | 'matte';
  /** 基础反照率倍率（sRGB 0..1，纹理本身已带颜色） */
  baseColor: [number, number, number];
  /** 基础粗糙度，粗糙度贴图提供 ± 变化 */
  roughness: number;
  metallic: number;
  /** 各向异性强度 0..1（仅拉丝金属） */
  anisotropy: number;
  /** 法线贴图扰动强度 */
  normalStrength: number;
  /** 直接光镜面高光能量倍率（宽各向异性光带适当收束，避免核心截断丢纹理） */
  specularScale: number;
  /** 清漆层强度 0..1（仅釉瓷） */
  clearcoat: number;
  clearcoatRoughness: number;
  /** 程序化纹理边长 */
  textureSize: number;
  /** 随机种子，保证每次生成的表面一致（固定预览可复现） */
  seed: number;
  /** 拉丝纹理方向（切线轴） */
  brushAxis: 'x' | 'y';
}

export interface MaterialDef {
  id: MaterialId;
  index: string;
  name: string;
  english: string;
  tagline: string;
  description: string;
  specs: SpecItem[];
  notes: string[];
  render: MaterialRenderParams;
}

export const MATERIAL_ORDER: MaterialId[] = ['glaze', 'brush', 'matte'];

export const MATERIALS: Record<MaterialId, MaterialDef> = {
  glaze: {
    id: 'glaze',
    index: '01',
    name: '高光釉瓷',
    english: 'Glazed Ceramic · Clear Coat',
    tagline: '温润釉面 · 紧实高光',
    description:
      '象牙白胎体覆盖一层低粗糙度透明釉，主光在表面收成紧实的高光点，边缘带菲涅耳亮边。',
    specs: [
      { label: '粗糙度', value: '0.16' },
      { label: '金属度', value: '0.00' },
      { label: '清漆', value: '1.00' },
    ],
    notes: [
      '把光源拖到左上方，釉面会出现一个边界清晰的主高光，这是低粗糙度 + 清漆层的典型表现。',
      '继续压低仰角让光掠射，边缘的菲涅耳反射明显增强，釉面像覆了一层玻璃。',
      '高光周围只有极轻微的噪声起伏，说明釉面微观平整；固定预览图记录的是 26°/20° 基准角度。',
    ],
    render: {
      mode: 'glaze',
      baseColor: [1.0, 0.985, 0.95],
      roughness: 0.16,
      metallic: 0.0,
      anisotropy: 0.0,
      normalStrength: 0.4,
      specularScale: 1.0,
      clearcoat: 1.0,
      clearcoatRoughness: 0.07,
      textureSize: 256,
      seed: 1101,
      brushAxis: 'x',
    },
  },
  brush: {
    id: 'brush',
    index: '02',
    name: '拉丝金属',
    english: 'Brushed Aluminum · Anisotropic',
    tagline: '同向槽纹 · 光带拖尾',
    description:
      '沿单一方向研磨出的细密槽纹把高光拉成一条沿纹理走向的光带，转动光源时拖尾方向随之变化。',
    specs: [
      { label: '粗糙度', value: '0.32' },
      { label: '金属度', value: '1.00' },
      { label: '各向异性', value: '0.85' },
    ],
    notes: [
      '金属没有漫反射，看到的颜色几乎全是环境与光源的反射；拖动光源时高光会沿拉丝方向拉成光带。',
      '把方位角转到与拉丝方向接近平行，光带最长最亮；转到垂直方向，高光收缩成斑。',
      '右侧参数里的各向异性 GGX 分布让两个切线方向的粗糙度不同，这正是拉丝表面与普通金属的区别。',
    ],
    render: {
      mode: 'brush',
      baseColor: [0.96, 0.98, 1.0],
      roughness: 0.32,
      metallic: 1.0,
      anisotropy: 0.85,
      normalStrength: 0.65,
      specularScale: 0.55,
      clearcoat: 0.0,
      clearcoatRoughness: 0.2,
      textureSize: 512,
      seed: 2302,
      brushAxis: 'x',
    },
  },
  matte: {
    id: 'matte',
    index: '03',
    name: '磨砂微水泥',
    english: 'Matte Mineral · Rough Diffuse',
    tagline: '粗细骨料 · 柔和漫反射',
    description:
      '水泥基料混入粗细骨料，噪声凹凸打散光线，高光宽而柔和，明暗过渡平缓，最适合观察漫反射层次。',
    specs: [
      { label: '粗糙度', value: '0.86' },
      { label: '金属度', value: '0.00' },
      { label: '凹凸强度', value: '强' },
    ],
    notes: [
      '高粗糙度让镜面反射被打散成一片柔和亮区，拖动光源时明暗边界缓慢移动，没有刺眼高光。',
      '纹理里的粗细骨料与法线凹凸在侧光下最明显：把仰角压低，颗粒的明暗起伏会被拉长。',
      '这类表面的曝光宽容度最高，适合作为讲解漫反射与环境光填充的基准试片。',
    ],
    render: {
      mode: 'matte',
      baseColor: [0.92, 0.90, 0.86],
      roughness: 0.86,
      metallic: 0.0,
      anisotropy: 0.0,
      normalStrength: 1.6,
      specularScale: 1.0,
      clearcoat: 0.0,
      clearcoatRoughness: 0.5,
      textureSize: 512,
      seed: 3703,
      brushAxis: 'x',
    },
  },
};

export function isMaterialId(value: string | null | undefined): value is MaterialId {
  return value === 'glaze' || value === 'brush' || value === 'matte';
}
