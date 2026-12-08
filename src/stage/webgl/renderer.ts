// CouponRenderer：一个试片会话对应一个 WebGL2 上下文与一组 GL 资源。
// 资源构建被抽成 buildResources()，因此 webglcontextrestored 后可以整体重建。

import type { MaterialDef } from '../../data/materials';
import { DEFAULT_LIGHT } from '../../data/materials';
import { registry } from '../../debug/registry';
import {
  createCouponMesh,
  createFullscreenTriangle,
  createQuadMesh,
  createSphereMesh,
  type MeshData,
} from './geometry';
import {
  mat4Compose,
  mat4LookAt,
  mat4Multiply,
  mat4Perspective,
  normalize3,
  type Mat4,
} from './math';
import {
  BG_FRAG,
  BG_VERT,
  GLOW_SPRITE_FRAG,
  GLOW_SPRITE_VERT,
  MATERIAL_FRAG,
  MATERIAL_VERT,
  ORB_FRAG,
  ORB_VERT,
  SHADOW_FRAG,
  SHADOW_VERT,
} from './shaders';
import type { SurfaceTextures, TextureImage } from './noise';

interface GpuMesh {
  vao: WebGLVertexArrayObject;
  count: number;
}

interface ProgramInfo {
  program: WebGLProgram;
  uniforms: Record<string, WebGLUniformLocation | null>;
}

function compileShader(gl: WebGL2RenderingContext, type: number, source: string): WebGLShader {
  const shader = gl.createShader(type);
  if (!shader) throw new Error('createShader failed');
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    const log = gl.getShaderInfoLog(shader) ?? 'unknown shader compile error';
    gl.deleteShader(shader);
    throw new Error(`Shader compile failed: ${log}`);
  }
  return shader;
}

function createProgram(
  gl: WebGL2RenderingContext,
  vsSource: string,
  fsSource: string,
  uniformNames: string[],
): ProgramInfo {
  const program = gl.createProgram();
  if (!program) throw new Error('createProgram failed');
  const vs = compileShader(gl, gl.VERTEX_SHADER, vsSource);
  const fs = compileShader(gl, gl.FRAGMENT_SHADER, fsSource);
  gl.attachShader(program, vs);
  gl.attachShader(program, fs);
  gl.linkProgram(program);
  gl.deleteShader(vs);
  gl.deleteShader(fs);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    const log = gl.getProgramInfoLog(program) ?? 'unknown link error';
    gl.deleteProgram(program);
    throw new Error(`Program link failed: ${log}`);
  }
  const uniforms: Record<string, WebGLUniformLocation | null> = {};
  for (const name of uniformNames) uniforms[name] = gl.getUniformLocation(program, name);
  return { program, uniforms };
}

function createGpuMesh(gl: WebGL2RenderingContext, data: MeshData): GpuMesh {
  const vao = gl.createVertexArray();
  if (!vao) throw new Error('createVertexArray failed');
  gl.bindVertexArray(vao);

  const attach = (location: number, array: Float32Array, size: number): void => {
    const buffer = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    gl.bufferData(gl.ARRAY_BUFFER, array, gl.STATIC_DRAW);
    gl.enableVertexAttribArray(location);
    gl.vertexAttribPointer(location, size, gl.FLOAT, false, 0, 0);
  };
  attach(0, data.positions, 3);
  attach(1, data.normals, 3);
  attach(2, data.uvs, 2);
  attach(3, data.tangents, 3);

  const indexBuffer = gl.createBuffer();
  gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, indexBuffer);
  gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, data.indices, gl.STATIC_DRAW);

  gl.bindVertexArray(null);
  return { vao, count: data.indices.length };
}

function uploadTexture(gl: WebGL2RenderingContext, image: TextureImage): WebGLTexture {
  const texture = gl.createTexture();
  if (!texture) throw new Error('createTexture failed');
  gl.bindTexture(gl.TEXTURE_2D, texture);
  gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
  gl.texImage2D(
    gl.TEXTURE_2D, 0, gl.RGBA8,
    image.width, image.height, 0,
    gl.RGBA, gl.UNSIGNED_BYTE, image.rgba,
  );
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.REPEAT);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.REPEAT);
  gl.generateMipmap(gl.TEXTURE_2D);
  return texture;
}

function createShadowTexture(gl: WebGL2RenderingContext): WebGLTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 128;
  canvas.height = 128;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('2d context for shadow texture unavailable');
  const gradient = ctx.createRadialGradient(64, 64, 4, 64, 64, 62);
  gradient.addColorStop(0, 'rgba(0,0,0,0.9)');
  gradient.addColorStop(0.55, 'rgba(0,0,0,0.42)');
  gradient.addColorStop(1, 'rgba(0,0,0,0)');
  ctx.fillStyle = gradient;
  ctx.fillRect(0, 0, 128, 128);

  const texture = gl.createTexture();
  if (!texture) throw new Error('createTexture failed');
  gl.bindTexture(gl.TEXTURE_2D, texture);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, canvas);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  return texture;
}

const CAMERA_EYE: [number, number, number] = [0, 0.3, 5.3];
const CAMERA_TARGET: [number, number, number] = [0, -0.08, 0];
const CAMERA_FOV = (40 * Math.PI) / 180;
const LIGHT_RADIUS = 2.7;
const LIGHT_COLOR: [number, number, number] = [1.0, 0.94, 0.86];

export class CouponRenderer {
  readonly canvas: HTMLCanvasElement;
  readonly gl: WebGL2RenderingContext;

  light: { az: number; el: number; intensity: number } = { ...DEFAULT_LIGHT };
  lost = false;
  private disposed = false;
  /** 上下文丢失后 getExtension 会返回 null，丢失/恢复扩展必须在创建上下文时缓存 */
  private readonly loseExt: WEBGL_lose_context | null;

  private readonly def: MaterialDef;
  private readonly textureData: SurfaceTextures;

  private materialProgram!: ProgramInfo;
  private bgProgram!: ProgramInfo;
  private shadowProgram!: ProgramInfo;
  private orbProgram!: ProgramInfo;
  private glowProgram!: ProgramInfo;

  private couponMesh!: GpuMesh;
  private sphereMesh!: GpuMesh;
  private quadMesh!: GpuMesh;
  private bgMesh!: GpuMesh;

  private albedoTex!: WebGLTexture;
  private normalTex!: WebGLTexture;
  private roughTex!: WebGLTexture;
  private shadowTex!: WebGLTexture;

  private viewProj: Mat4 = mat4IdentitySafe();
  private orbPos: [number, number, number] = [0, 1.0, 2.4];

  constructor(canvas: HTMLCanvasElement, def: MaterialDef, textures: SurfaceTextures) {
    this.canvas = canvas;
    this.def = def;
    this.textureData = textures;

    const gl = canvas.getContext('webgl2', {
      antialias: true,
      alpha: false,
      preserveDrawingBuffer: true,
      powerPreference: 'high-performance',
    });
    if (!gl) throw new Error('当前浏览器未提供 WebGL2 上下文');
    this.gl = gl;

    const debugInfo = gl.getExtension('WEBGL_debug_renderer_info');
    const rendererName = debugInfo
      ? String(gl.getParameter(debugInfo.UNMASKED_RENDERER_WEBGL))
      : String(gl.getParameter(gl.RENDERER));
    registry.noteContextCreated(rendererName || 'WebGL2', 'WebGL2 ES 3.00');
    this.loseExt = gl.getExtension('WEBGL_lose_context') as WEBGL_lose_context | null;

    this.updateLightVectors();
    this.viewProj = this.computeViewProj(1);
    this.buildResources();
  }

  /** 首次构建与 webglcontextrestored 后重建共用 */
  buildResources(): void {
    const gl = this.gl;
    this.materialProgram = createProgram(gl, MATERIAL_VERT, MATERIAL_FRAG, [
      'uViewProj', 'uModel', 'uAlbedoTex', 'uNormalTex', 'uRoughTex',
      'uBaseColor', 'uRoughness', 'uMetallic', 'uAnisotropy', 'uNormalStrength',
      'uSpecularScale', 'uClearcoat', 'uClearcoatRoughness', 'uCamPos', 'uLightPos',
      'uLightColor', 'uLightIntensity', 'uExposure',
    ]);
    this.bgProgram = createProgram(gl, BG_VERT, BG_FRAG, ['uResolution']);
    this.shadowProgram = createProgram(gl, SHADOW_VERT, SHADOW_FRAG, ['uViewProj', 'uModel', 'uShadowTex', 'uOpacity']);
    this.orbProgram = createProgram(gl, ORB_VERT, ORB_FRAG, ['uViewProj', 'uModel', 'uCamPos', 'uColor', 'uIntensity']);
    this.glowProgram = createProgram(gl, GLOW_SPRITE_VERT, GLOW_SPRITE_FRAG, ['uViewProj', 'uModel', 'uColor', 'uStrength']);

    this.couponMesh = createGpuMesh(gl, createCouponMesh());
    this.sphereMesh = createGpuMesh(gl, createSphereMesh(1, 36, 22));
    this.quadMesh = createGpuMesh(gl, createQuadMesh());
    this.bgMesh = createGpuMesh(gl, createFullscreenTriangle());

    this.albedoTex = uploadTexture(gl, this.textureData.albedo);
    this.normalTex = uploadTexture(gl, this.textureData.normal);
    this.roughTex = uploadTexture(gl, this.textureData.roughness);
    this.shadowTex = createShadowTexture(gl);

    gl.disable(gl.CULL_FACE);
    gl.enable(gl.DEPTH_TEST);
    gl.depthFunc(gl.LEQUAL);
  }

  setLost(value: boolean): void {
    this.lost = value;
  }

  /** 测试/诊断用：模拟浏览器绘制环境丢失 */
  simulateContextLoss(): boolean {
    if (!this.loseExt) return false;
    this.loseExt.loseContext();
    return true;
  }

  /** 测试/诊断用：从模拟丢失中恢复（真实 GPU 恢复时浏览器会直接派发 restored） */
  simulateContextRestore(): boolean {
    if (!this.loseExt) return false;
    this.loseExt.restoreContext();
    return true;
  }

  setLight(azDeg: number, elDeg: number, intensity: number): void {
    this.light.az = ((azDeg % 360) + 360) % 360;
    this.light.el = Math.max(-15, Math.min(85, elDeg));
    this.light.intensity = Math.max(0.2, Math.min(2.5, intensity));
    this.updateLightVectors();
  }

  private updateLightVectors(): void {
    const az = (this.light.az * Math.PI) / 180;
    const el = (this.light.el * Math.PI) / 180;
    const ce = Math.cos(el);
    const dir = normalize3([Math.sin(az) * ce, Math.sin(el), Math.cos(az) * ce]);
    this.orbPos = [dir[0] * LIGHT_RADIUS, dir[1] * LIGHT_RADIUS, dir[2] * LIGHT_RADIUS];
  }

  private computeViewProj(aspect: number): Mat4 {
    const projection = mat4Perspective(CAMERA_FOV, aspect, 0.1, 100);
    const view = mat4LookAt(CAMERA_EYE, CAMERA_TARGET, [0, 1, 0]);
    return mat4Multiply(projection, view);
  }

  /** 依据 CSS 尺寸 × DPR 调整绘图缓冲；返回是否发生变化 */
  resizeIfNeeded(): boolean {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const cssW = this.canvas.clientWidth || this.canvas.parentElement?.clientWidth || 1;
    const cssH = this.canvas.clientHeight || this.canvas.parentElement?.clientHeight || 1;
    const w = Math.max(1, Math.round(cssW * dpr));
    const h = Math.max(1, Math.round(cssH * dpr));
    if (this.canvas.width !== w || this.canvas.height !== h) {
      this.canvas.width = w;
      this.canvas.height = h;
      this.viewProj = this.computeViewProj(w / h);
      return true;
    }
    return false;
  }

  renderFrame(): void {
    if (this.lost || this.disposed) return;
    this.resizeIfNeeded();
    const gl = this.gl;
    const w = this.canvas.width;
    const h = this.canvas.height;

    gl.viewport(0, 0, w, h);
    gl.clearColor(0.043, 0.047, 0.060, 1);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);

    // 1) 背景渐变
    gl.disable(gl.DEPTH_TEST);
    gl.depthMask(false);
    gl.disable(gl.BLEND);
    gl.useProgram(this.bgProgram.program);
    gl.uniform2f(this.bgProgram.uniforms.uResolution, w, h);
    gl.bindVertexArray(this.bgMesh.vao);
    gl.drawElements(gl.TRIANGLES, this.bgMesh.count, gl.UNSIGNED_INT, 0);

    // 2) 地面柔和阴影贴片
    gl.enable(gl.DEPTH_TEST);
    gl.depthMask(false);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
    gl.useProgram(this.shadowProgram.program);
    gl.uniformMatrix4fv(this.shadowProgram.uniforms.uViewProj, false, this.viewProj);
    const shadowModel = mat4Compose([0, -1.12, 0.12], -Math.PI / 2, [1.95, 0.92, 1]);
    gl.uniformMatrix4fv(this.shadowProgram.uniforms.uModel, false, shadowModel);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.shadowTex);
    gl.uniform1i(this.shadowProgram.uniforms.uShadowTex, 0);
    gl.uniform1f(this.shadowProgram.uniforms.uOpacity, 0.55);
    gl.bindVertexArray(this.quadMesh.vao);
    gl.drawElements(gl.TRIANGLES, this.quadMesh.count, gl.UNSIGNED_INT, 0);

    // 3) 材质试片
    gl.depthMask(true);
    gl.disable(gl.BLEND);
    gl.useProgram(this.materialProgram.program);
    const u = this.materialProgram.uniforms;
    const p = this.def.render;
    gl.uniformMatrix4fv(u.uViewProj, false, this.viewProj);
    const couponModel = mat4Compose([0, 0.02, 0], -0.1, [1, 1, 1]);
    gl.uniformMatrix4fv(u.uModel, false, couponModel);

    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.albedoTex);
    gl.uniform1i(u.uAlbedoTex, 0);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, this.normalTex);
    gl.uniform1i(u.uNormalTex, 1);
    gl.activeTexture(gl.TEXTURE2);
    gl.bindTexture(gl.TEXTURE_2D, this.roughTex);
    gl.uniform1i(u.uRoughTex, 2);

    gl.uniform3f(u.uBaseColor, p.baseColor[0], p.baseColor[1], p.baseColor[2]);
    gl.uniform1f(u.uRoughness, p.roughness);
    gl.uniform1f(u.uMetallic, p.metallic);
    gl.uniform1f(u.uAnisotropy, p.anisotropy);
    gl.uniform1f(u.uNormalStrength, p.normalStrength);
    gl.uniform1f(u.uSpecularScale, p.specularScale);
    gl.uniform1f(u.uClearcoat, p.clearcoat);
    gl.uniform1f(u.uClearcoatRoughness, p.clearcoatRoughness);
    gl.uniform3f(u.uCamPos, CAMERA_EYE[0], CAMERA_EYE[1], CAMERA_EYE[2]);
    gl.uniform3f(u.uLightPos, this.orbPos[0], this.orbPos[1], this.orbPos[2]);
    gl.uniform3f(u.uLightColor, LIGHT_COLOR[0], LIGHT_COLOR[1], LIGHT_COLOR[2]);
    gl.uniform1f(u.uLightIntensity, 5.0 * this.light.intensity);
    gl.uniform1f(u.uExposure, 0.95);

    gl.bindVertexArray(this.couponMesh.vao);
    gl.drawElements(gl.TRIANGLES, this.couponMesh.count, gl.UNSIGNED_INT, 0);

    // 4) 光源辉光：径向渐变精灵（加法混合）
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE);
    gl.depthMask(false);
    gl.useProgram(this.glowProgram.program);
    const gu = this.glowProgram.uniforms;
    gl.uniformMatrix4fv(gu.uViewProj, false, this.viewProj);
    const glowModel = mat4Compose(this.orbPos, 0, [0.62, 0.62, 1]);
    gl.uniformMatrix4fv(gu.uModel, false, glowModel);
    gl.uniform3f(gu.uColor, 1.0, 0.72, 0.42);
    gl.uniform1f(gu.uStrength, 0.95);
    gl.bindVertexArray(this.quadMesh.vao);
    gl.drawElements(gl.TRIANGLES, this.quadMesh.count, gl.UNSIGNED_INT, 0);

    // 5) 光源核心球（不透明）
    gl.disable(gl.BLEND);
    gl.depthMask(true);
    gl.useProgram(this.orbProgram.program);
    const ou = this.orbProgram.uniforms;
    gl.uniformMatrix4fv(ou.uViewProj, false, this.viewProj);
    const orbModel = mat4Compose(this.orbPos, 0, [0.06, 0.06, 0.06]);
    gl.uniformMatrix4fv(ou.uModel, false, orbModel);
    gl.uniform3f(ou.uCamPos, CAMERA_EYE[0], CAMERA_EYE[1], CAMERA_EYE[2]);
    gl.uniform3f(ou.uColor, 1.0, 0.93, 0.80);
    gl.uniform1f(ou.uIntensity, 2.2);
    gl.bindVertexArray(this.sphereMesh.vao);
    gl.drawElements(gl.TRIANGLES, this.sphereMesh.count, gl.UNSIGNED_INT, 0);

    gl.bindVertexArray(null);
  }

  /** 读取画面中心 64×64 的哈希与平均亮度，用于真实浏览器核对拖动确实改变了画面 */
  readPixelHash(): { hash: number; meanLuminance: number } | null {
    if (this.lost || this.disposed) return null;
    const gl = this.gl;
    const size = 64;
    const x0 = Math.max(0, Math.floor(this.canvas.width / 2 - size / 2));
    const y0 = Math.max(0, Math.floor(this.canvas.height / 2 - size / 2));
    const buffer = new Uint8Array(size * size * 4);
    try {
      gl.readPixels(x0, y0, size, size, gl.RGBA, gl.UNSIGNED_BYTE, buffer);
    } catch {
      return null;
    }
    let hash = 2166136261;
    let luminanceSum = 0;
    for (let i = 0; i < buffer.length; i += 4) {
      const r = buffer[i];
      const g = buffer[i + 1];
      const b = buffer[i + 2];
      luminanceSum += 0.2126 * r + 0.7152 * g + 0.0722 * b;
      hash ^= r;
      hash = Math.imul(hash, 16777619);
      hash ^= g;
      hash = Math.imul(hash, 16777619);
      hash ^= b;
      hash = Math.imul(hash, 16777619);
    }
    return { hash: hash >>> 0, meanLuminance: luminanceSum / (size * size) };
  }

  private disposeResources(): void {
    const gl = this.gl;
    const safeDelete = (fn: () => void): void => {
      try {
        fn();
      } catch {
        /* 上下文已丢失时删除可能抛错，忽略 */
      }
    };
    safeDelete(() => {
      gl.deleteTexture(this.albedoTex);
      gl.deleteTexture(this.normalTex);
      gl.deleteTexture(this.roughTex);
      gl.deleteTexture(this.shadowTex);
    });
    safeDelete(() => {
      gl.deleteProgram(this.materialProgram.program);
      gl.deleteProgram(this.bgProgram.program);
      gl.deleteProgram(this.shadowProgram.program);
      gl.deleteProgram(this.orbProgram.program);
      gl.deleteProgram(this.glowProgram.program);
    });
    safeDelete(() => {
      gl.deleteVertexArray(this.couponMesh.vao);
      gl.deleteVertexArray(this.sphereMesh.vao);
      gl.deleteVertexArray(this.quadMesh.vao);
      gl.deleteVertexArray(this.bgMesh.vao);
    });
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.disposeResources();
    try {
      this.loseExt?.loseContext();
    } catch {
      /* 忽略 */
    }
    registry.noteContextDisposed();
  }
}

// 避免在文件顶部引入 mat4Identity 造成多余循环，这里给一个单位阵初值
function mat4IdentitySafe(): Mat4 {
  const m = new Float32Array(16);
  m[0] = m[5] = m[10] = m[15] = 1;
  return m;
}
