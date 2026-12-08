// 全部 GLSL ES 3.00（WebGL2）。材质着色器实现：
//  - 程序化反照率 / 法线 / 粗糙度贴图
//  - GGX 直接光（普通 + 各向异性）
//  - 釉瓷清漆层（独立 GGX  lob + 环境反射）
//  - 解析影棚环境（固定柔光箱），让金属有可反射的内容
//  - ACES 色调映射 + gamma 输出

export const MATERIAL_VERT = `#version 300 es
layout(location = 0) in vec3 aPosition;
layout(location = 1) in vec3 aNormal;
layout(location = 2) in vec2 aUv;
layout(location = 3) in vec3 aTangent;

uniform mat4 uViewProj;
uniform mat4 uModel;

out vec3 vWorldPos;
out vec3 vNormalW;
out vec3 vTangentW;
out vec2 vUv;

void main() {
  vec4 worldPos = uModel * vec4(aPosition, 1.0);
  vWorldPos = worldPos.xyz;
  vNormalW = normalize(mat3(uModel) * aNormal);
  vTangentW = normalize(mat3(uModel) * aTangent);
  vUv = aUv;
  gl_Position = uViewProj * worldPos;
}`;

export const MATERIAL_FRAG = `#version 300 es
precision highp float;

in vec3 vWorldPos;
in vec3 vNormalW;
in vec3 vTangentW;
in vec2 vUv;
out vec4 outColor;

uniform sampler2D uAlbedoTex;
uniform sampler2D uNormalTex;
uniform sampler2D uRoughTex;

uniform vec3 uBaseColor;
uniform float uRoughness;
uniform float uMetallic;
uniform float uAnisotropy;
uniform float uNormalStrength;
uniform float uSpecularScale;
uniform float uClearcoat;
uniform float uClearcoatRoughness;

uniform vec3 uCamPos;
uniform vec3 uLightPos;
uniform vec3 uLightColor;
uniform float uLightIntensity;
uniform float uExposure;

const float PI = 3.14159265359;

vec3 acesFilm(vec3 x) {
  const float a = 2.51;
  const float b = 0.03;
  const float c = 2.43;
  const float d = 0.59;
  const float e = 0.14;
  return clamp((x * (a * x + b)) / (x * (c * x + d) + e), 0.0, 1.0);
}

float ggxDistribution(float NoH, float alpha) {
  float a2 = alpha * alpha;
  float d = NoH * NoH * (a2 - 1.0) + 1.0;
  return a2 / (PI * d * d + 1e-7);
}

float smithSchlick(float NoV, float NoL, float roughness) {
  float k = (roughness + 1.0) * (roughness + 1.0) / 8.0;
  float gv = NoV / (NoV * (1.0 - k) + k);
  float gl = NoL / (NoL * (1.0 - k) + k);
  return gv * gl;
}

vec3 schlickFresnel(float cosTheta, vec3 f0) {
  return f0 + (1.0 - f0) * pow(clamp(1.0 - cosTheta, 0.0, 1.0), 5.0);
}

// 固定影棚环境：深色渐变 + 三块解析柔光箱（偏向相机一侧，正面试片能反射到）
vec3 studioEnvironment(vec3 d) {
  float y = clamp(d.y * 0.5 + 0.5, 0.0, 1.0);
  vec3 col = mix(vec3(0.012, 0.015, 0.022), vec3(0.15, 0.165, 0.205), pow(y, 1.25));

  vec3 keyBox = normalize(vec3(-0.38, 0.42, 0.82));
  col += vec3(1.0, 0.96, 0.90) * pow(max(dot(d, keyBox), 0.0), 18.0) * 2.0;

  vec3 fillBox = normalize(vec3(0.75, 0.18, 0.64));
  col += vec3(0.72, 0.82, 1.0) * pow(max(dot(d, fillBox), 0.0), 14.0) * 0.9;

  vec3 rimStrip = normalize(vec3(0.12, 0.55, -0.88));
  col += vec3(0.80, 0.88, 1.0) * pow(max(dot(d, rimStrip), 0.0), 42.0) * 1.7;

  col += vec3(0.09, 0.10, 0.125) * pow(1.0 - abs(d.y), 6.0) * 0.55;
  return col;
}

void main() {
  vec3 Ngeom = normalize(vNormalW);
  vec3 T = normalize(vTangentW - Ngeom * dot(Ngeom, vTangentW));
  vec3 B = cross(Ngeom, T);

  // 切线空间法线贴图扰动
  vec3 nMap = texture(uNormalTex, vUv).xyz * 2.0 - 1.0;
  nMap.xy *= uNormalStrength;
  vec3 N = normalize(mat3(T, B, Ngeom) * nMap);

  vec3 albedoTex = texture(uAlbedoTex, vUv).rgb;
  vec3 albedo = uBaseColor * pow(albedoTex, vec3(2.2));
  float roughMask = texture(uRoughTex, vUv).r;
  float roughness = clamp(uRoughness + (roughMask - 0.5) * 0.24, 0.045, 1.0);
  float metallic = uMetallic;
  float aniso = uAnisotropy;

  vec3 V = normalize(uCamPos - vWorldPos);
  // 点光源：灯位就是场景里的光球，距离衰减让拖拽时高光/明暗在试片上位置移动
  vec3 toLight = uLightPos - vWorldPos;
  float lightDistance = max(length(toLight), 1e-4);
  vec3 L = toLight / lightDistance;
  float attenuation = 1.0 / (1.0 + 0.085 * lightDistance * lightDistance);
  vec3 H = normalize(V + L);

  float NoL = max(dot(N, L), 0.0);
  float NoV = max(dot(N, V), 1e-4);
  float NoH = max(dot(N, H), 0.0);
  float VoH = max(dot(V, H), 0.0);

  vec3 f0 = mix(vec3(0.04), albedo, metallic);
  vec3 radiance = uLightColor * uLightIntensity * attenuation;

  // ---- 直接光镜面：拉丝材质走各向异性 GGX ----
  float D;
  float G;
  if (aniso > 0.02) {
    float alpha = roughness * roughness;
    float ax = max(0.0015, alpha * (1.0 + aniso * 2.2));
    float ay = max(0.0015, alpha * (1.0 - aniso * 0.70));
    float Th = dot(T, H);
    float Bh = dot(B, H);
    float denom = (Th * Th) / (ax * ax) + (Bh * Bh) / (ay * ay) + NoH * NoH;
    D = 1.0 / (PI * ax * ay * denom * denom + 1e-7);

    float tv = dot(T, V);
    float bv = dot(B, V);
    float tl = dot(T, L);
    float bl = dot(B, L);
    float g1v = 2.0 * NoV / max(NoV + sqrt(ax * ax * tv * tv + ay * ay * bv * bv + NoV * NoV), 1e-5);
    float g1l = 2.0 * NoL / max(NoL + sqrt(ax * ax * tl * tl + ay * ay * bl * bl + NoL * NoL), 1e-5);
    G = g1v * g1l;
  } else {
    float alpha = roughness * roughness;
    D = ggxDistribution(NoH, alpha);
    G = smithSchlick(NoV, NoL, roughness);
  }
  vec3 F = schlickFresnel(VoH, f0);
  vec3 directSpecular = (D * G * F) / max(4.0 * NoV * NoL, 1e-4) * NoL * radiance * uSpecularScale;

  // ---- 直接光漫反射（金属无漫反射）----
  vec3 directDiffuse = albedo * (1.0 - metallic) / PI * NoL * radiance;

  // ---- 清漆层：独立的光滑 GGX 高光 + 环境反射 ----
  vec3 clearcoat = vec3(0.0);
  if (uClearcoat > 0.01) {
    float cr = max(0.02, uClearcoatRoughness);
    float ccAlpha = cr * cr;
    float Dc = ggxDistribution(NoH, ccAlpha);
    float Gc = smithSchlick(NoV, NoL, cr);
    vec3 Fc = vec3(0.04) + vec3(0.96) * pow(1.0 - VoH, 5.0);
    clearcoat += (Dc * Gc * Fc) / max(4.0 * NoV * NoL, 1e-4) * NoL * radiance * uClearcoat;

    vec3 Rc = reflect(-V, N);
    float Fcc = 0.04 + 0.96 * pow(1.0 - NoV, 5.0);
    clearcoat += studioEnvironment(Rc) * Fcc * uClearcoat * mix(1.0, 0.65, cr);
  }

  // ---- 环境反射（粗糙度越高，反射越接近漫射环境）----
  vec3 R = reflect(-V, N);
  vec3 envSharp = studioEnvironment(R);
  vec3 envBroad = studioEnvironment(N);
  vec3 envReflection = mix(envSharp, envBroad, clamp(roughness * 1.15, 0.0, 1.0));
  vec3 envF = schlickFresnel(NoV, f0);
  vec3 envSpecular = envReflection * envF * mix(1.0, 0.5, roughness);
  vec3 envDiffuse = albedo * (1.0 - metallic) * envBroad * 0.5;

  vec3 color = directDiffuse + directSpecular + clearcoat + envSpecular + envDiffuse;
  // 极低的环境底，保证任何光源角度下试片轮廓可读
  color += albedo * (1.0 - metallic) * 0.02;

  color = acesFilm(color * uExposure);
  color = pow(color, vec3(1.0 / 2.2));
  outColor = vec4(color, 1.0);
}`;

export const BG_VERT = `#version 300 es
layout(location = 0) in vec3 aPosition;
out vec2 vUv;
void main() {
  vUv = aPosition.xy * 0.5 + 0.5;
  gl_Position = vec4(aPosition.xy, 0.9999, 1.0);
}`;

export const BG_FRAG = `#version 300 es
precision highp float;
in vec2 vUv;
out vec4 outColor;
uniform vec2 uResolution;
void main() {
  vec2 p = vUv - vec2(0.5, 0.52);
  p.x *= uResolution.x / max(uResolution.y, 1.0);
  float r = length(p);
  vec3 inner = vec3(0.155, 0.170, 0.208);
  vec3 outer = vec3(0.045, 0.050, 0.064);
  vec3 col = mix(inner, outer, smoothstep(0.12, 0.98, r));
  col += vec3(0.09, 0.10, 0.135) * exp(-r * r * 3.0);
  float dither = fract(sin(dot(gl_FragCoord.xy, vec2(12.9898, 78.233))) * 43758.5453);
  col += (dither - 0.5) / 255.0;
  outColor = vec4(col, 1.0);
}`;

export const SHADOW_VERT = `#version 300 es
layout(location = 0) in vec3 aPosition;
layout(location = 2) in vec2 aUv;
uniform mat4 uViewProj;
uniform mat4 uModel;
out vec2 vUv;
void main() {
  vUv = aUv;
  gl_Position = uViewProj * uModel * vec4(aPosition, 1.0);
}`;

export const SHADOW_FRAG = `#version 300 es
precision highp float;
in vec2 vUv;
out vec4 outColor;
uniform sampler2D uShadowTex;
uniform float uOpacity;
void main() {
  float a = texture(uShadowTex, vUv).a * uOpacity;
  outColor = vec4(0.01, 0.012, 0.018, a);
}`;

export const ORB_VERT = `#version 300 es
layout(location = 0) in vec3 aPosition;
layout(location = 1) in vec3 aNormal;
uniform mat4 uViewProj;
uniform mat4 uModel;
out vec3 vNormalW;
out vec3 vWorldPos;
void main() {
  vec4 wp = uModel * vec4(aPosition, 1.0);
  vWorldPos = wp.xyz;
  vNormalW = normalize(mat3(uModel) * aNormal);
  gl_Position = uViewProj * wp;
}`;

export const ORB_FRAG = `#version 300 es
precision highp float;
in vec3 vNormalW;
in vec3 vWorldPos;
out vec4 outColor;
uniform vec3 uCamPos;
uniform vec3 uColor;
uniform float uIntensity;
vec3 acesFilm(vec3 x) {
  const float a = 2.51; const float b = 0.03; const float c = 2.43; const float d = 0.59; const float e = 0.14;
  return clamp((x * (a * x + b)) / (x * (c * x + d) + e), 0.0, 1.0);
}
void main() {
  vec3 V = normalize(uCamPos - vWorldPos);
  float facing = max(dot(normalize(vNormalW), V), 0.0);
  vec3 col = uColor * uIntensity * (0.75 + 0.55 * facing);
  col = acesFilm(col);
  col = pow(col, vec3(1.0 / 2.2));
  outColor = vec4(col, 1.0);
}`;

export const GLOW_SPRITE_VERT = `#version 300 es
layout(location = 0) in vec3 aPosition;
layout(location = 2) in vec2 aUv;
uniform mat4 uViewProj;
uniform mat4 uModel;
out vec2 vUv;
void main() {
  vUv = aUv;
  gl_Position = uViewProj * uModel * vec4(aPosition, 1.0);
}`;

export const GLOW_SPRITE_FRAG = `#version 300 es
precision highp float;
in vec2 vUv;
out vec4 outColor;
uniform vec3 uColor;
uniform float uStrength;
void main() {
  // 径向柔光：宽光晕 + 紧核心，加法混合下形成光源辉光而不是圆环
  vec2 p = vUv * 2.0 - 1.0;
  float d = clamp(length(p), 0.0, 1.0);
  float halo = pow(1.0 - d, 2.6);
  float core = pow(1.0 - d, 9.0);
  float intensity = halo * 0.75 + core * 1.5;
  outColor = vec4(uColor * intensity * uStrength, 1.0);
}`;
