import * as THREE from 'three';
import type { SlabConfig } from './physics';

/**
 * 渲染策略（与 src/physics.ts 严格同一公式）
 * ----------------------------------------
 * - 地板只画明暗格，不做任何衰减。
 * - 每块样板以「背面 + 乘法混合」绘制一次：盒体是凸体，每个被覆盖像素
 *   恰好命中一个背面片段；片段着色器沿相机光线解析求交本盒，得到该光线
 *   在本材料内的完整长度 L，输出 exp(-σL)。
 * - 混合方式 dst' = dst × src（ZERO, SRC_COLOR），多片相乘顺序无关，
 *   眼点在盒内时 t0 截到 0，长度自然从眼点起算。
 * - 碰不到任何材料的像素只经过地板，保留底板原样。
 */

const SLAB_BODY = /* glsl */ `
  uniform mat4 uInvMatrix;
  uniform vec3 uHalf;
  uniform vec3 uSigma;
  varying vec3 vWorldPos;

  bool slabInterval(vec3 ro, vec3 rd, float tFloor, out float tA, out float tB) {
    vec3 lo = (uInvMatrix * vec4(ro, 1.0)).xyz;
    vec3 ld = mat3(uInvMatrix) * rd;
    float t0 = -1e9;
    float t1 = 1e9;
    for (int a = 0; a < 3; a++) {
      float o = a == 0 ? lo.x : (a == 1 ? lo.y : lo.z);
      float d = a == 0 ? ld.x : (a == 1 ? ld.y : ld.z);
      float h = a == 0 ? uHalf.x : (a == 1 ? uHalf.y : uHalf.z);
      if (abs(d) < 1e-9) {
        if (o < -h || o > h) return false;
        continue;
      }
      float ta = (-h - o) / d;
      float tb = (h - o) / d;
      if (ta > tb) { float tt = ta; ta = tb; tb = tt; }
      t0 = max(t0, ta);
      t1 = min(t1, tb);
      if (t0 > t1) return false;
    }
    if (t1 <= 0.0) return false;
    tA = max(t0, 0.0);
    tB = min(t1, tFloor);
    return tB > tA;
  }
`;

export function createSlabMaterial(slab: SlabConfig): THREE.ShaderMaterial {
  const mat = new THREE.ShaderMaterial({
    side: THREE.BackSide,
    transparent: true,
    depthWrite: false,
    blending: THREE.CustomBlending,
    blendEquation: THREE.AddEquation,
    blendSrc: THREE.ZeroFactor, // out = src*0 + dst*src  ⇒  dst × src
    blendDst: THREE.SrcColorFactor,
    blendSrcAlpha: THREE.ZeroFactor,
    blendDstAlpha: THREE.OneFactor,
    uniforms: {
      uInvMatrix: { value: new THREE.Matrix4() },
      uHalf: { value: new THREE.Vector3() },
      uSigma: { value: slab.sigma },
    },
    vertexShader: /* glsl */ `
      varying vec3 vWorldPos;
      void main() {
        vec4 wp = modelMatrix * vec4(position, 1.0);
        vWorldPos = wp.xyz;
        gl_Position = projectionMatrix * viewMatrix * wp;
      }
    `,
    fragmentShader: /* glsl */ `
      precision highp float;
      ${SLAB_BODY}
      void main() {
        vec3 ro = cameraPosition;
        vec3 rd = normalize(vWorldPos - cameraPosition);
        float tFloor = rd.y < -1e-6 ? (-ro.y / rd.y) : 1e9;
        float tA, tB;
        if (!slabInterval(ro, rd, tFloor, tA, tB)) {
          // 理论上背面片段必相交，保险起见按无衰减处理
          gl_FragColor = vec4(1.0);
          return;
        }
        float L = tB - tA;
        vec3 T = exp(-uSigma * L);
        gl_FragColor = vec4(T, 1.0);
      }
    `,
  });
  mat.name = `slab-body-${slab.id}`;
  return mat;
}

/** 每帧把样板的世界逆矩阵与半尺寸同步给着色器 */
export function updateSlabMaterial(mat: THREE.ShaderMaterial, slab: SlabConfig): void {
  slab.anchor.updateMatrixWorld(true);
  (mat.uniforms.uInvMatrix.value as THREE.Matrix4)
    .copy(slab.anchor.matrixWorld)
    .invert();
  (mat.uniforms.uHalf.value as THREE.Vector3).set(
    slab.width / 2,
    slab.thickness / 2,
    slab.depth / 2,
  );
  mat.uniforms.uSigma.value = slab.sigma;
}

export function createFloorMaterial(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: {},
    vertexShader: /* glsl */ `
      varying vec3 vWorldPos;
      void main() {
        vec4 wp = modelMatrix * vec4(position, 1.0);
        vWorldPos = wp.xyz;
        gl_Position = projectionMatrix * viewMatrix * wp;
      }
    `,
    fragmentShader: /* glsl */ `
      precision highp float;
      varying vec3 vWorldPos;

      void main() {
        // 世界坐标 1 单位一格的明暗棋盘（线性光输出），fwidth 做边缘抗锯齿；
        // sRGB 编码统一由线性离屏缓冲之后的后处理完成。
        vec2 g = vWorldPos.xz;
        vec2 grid = floor(g);
        vec2 f = fract(g);
        vec2 ew = fwidth(g);
        vec2 d = min(f, 1.0 - f);
        float edge = smoothstep(0.0, ew.x * 1.6, d.x) * smoothstep(0.0, ew.y * 1.6, d.y);
        bool dark = mod(grid.x + grid.y, 2.0) != 0.0;
        vec3 lightC = vec3(0.82, 0.83, 0.85);
        vec3 darkC = vec3(0.32, 0.33, 0.35);
        vec3 base = mix(darkC, lightC, edge);
        if (dark) base = mix(lightC, darkC, edge);
        gl_FragColor = vec4(clamp(base, 0.0, 1.0), 1.0);
      }
    `,
  });
}
