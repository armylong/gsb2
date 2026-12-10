/**
 * 六个生产构建对照场景的唯一事实源。
 * 构建脚本据此生成各场景 .env 并依次调用 Vite；审计器 / 看板 / 堆栈校验器据此定位产物与预期规则。
 *
 * 注意：05 中的密钥均为明确标注的伪造训练值（sk-med-live-...），不对应任何真实系统。
 */

export type ScenarioId =
  | '01-public-map'
  | '02-inline-map'
  | '03-header-map'
  | '04-dep-residual'
  | '05-env-leak'
  | '06-compliant';

export type ServerProfile = 'static' | 'source-map-header' | 'strict';
export type SourcemapMode = true | 'inline' | 'hidden' | false;

export interface TriggerExpectation {
  kind: 'diagnose' | 'render' | 'async';
  messageCode: string;
  /** 原始 TS 文件（相对仓库根） */
  sourceFile: string;
  /** 源码中唯一标记注释，校验器据此定位期望行 */
  marker: string;
}

export interface ScenarioMeta {
  id: ScenarioId;
  order: number;
  title: string;
  incident: string;
  /** 场景目录（相对仓库根） */
  dir: string;
  /** 构建产物目录（相对仓库根） */
  distDir: string;
  configPath: string;
  /** 本地巡检服务器端口 */
  port: number;
  serverProfile: ServerProfile;
  sourcemap: SourcemapMode;
  /** 生成到场景目录的 .env 内容（构建前由 build-all 写入） */
  env: Record<string, string>;
  /** 审计器预期命中的规则 id 前缀/集合（用于覆盖矩阵与自检） */
  expectedRuleIds: string[];
  /** 该场景整体审计预期状态 */
  expectedStatus: 'fail' | 'pass';
  triggers: TriggerExpectation[];
  /** 合规版内部映射目录（仅 06） */
  internalMapDir?: string;
}

const BASE_ENV: Record<string, string> = {
  VITE_MED_API_BASE: '/api',
};

export const SCENARIOS: ScenarioMeta[] = [
  {
    id: '01-public-map',
    order: 1,
    title: '公开映射暴露',
    incident: '发版时把 index.js.map 与 JS 一起放进了公开静态目录，任何人可下载完整源码映射。',
    dir: 'scenarios/01-public-map',
    distDir: 'dist/scenarios/01-public-map',
    configPath: 'scenarios/01-public-map/vite.config.ts',
    port: 4101,
    serverProfile: 'static',
    sourcemap: true,
    env: { ...BASE_ENV, VITE_SCENARIO_NOTE: 'public-external-sourcemap' },
    expectedRuleIds: [
      'SM_MAP_FILE_PUBLIC',
      'SM_REFERENCE_COMMENT',
      'SM_SOURCES_CONTENT',
      'SM_SOURCE_TREE_EXPOSED',
      'NET_MAP_FETCHED',
    ],
    expectedStatus: 'fail',
    triggers: [
      { kind: 'diagnose', messageCode: 'MED-DIAG-001', sourceFile: 'src/features/diagnosis/diagnose.ts', marker: '@audit-expect: diagnose-throw' },
      { kind: 'render', messageCode: 'MED-RENDER-002', sourceFile: 'src/features/docs/doc-renderer.ts', marker: '@audit-expect: render-throw' },
      { kind: 'async', messageCode: 'MED-ASYNC-002', sourceFile: 'src/features/diagnosis/report-loader.ts', marker: '@audit-expect: async-report-throw' },
    ],
  },
  {
    id: '02-inline-map',
    order: 2,
    title: '内联编码映射暴露',
    incident: '为了“方便调试”把 sourcemap 设为 inline，完整 TS 源码以 base64 编码内联进脚本末尾。',
    dir: 'scenarios/02-inline-map',
    distDir: 'dist/scenarios/02-inline-map',
    configPath: 'scenarios/02-inline-map/vite.config.ts',
    port: 4102,
    serverProfile: 'static',
    sourcemap: 'inline',
    env: { ...BASE_ENV, VITE_SCENARIO_NOTE: 'inline-base64-sourcemap' },
    expectedRuleIds: ['SM_INLINE_DATA_URI', 'SM_SOURCES_CONTENT', 'SM_SOURCE_TREE_EXPOSED', 'NET_BODY_LEAK'],
    expectedStatus: 'fail',
    triggers: [
      { kind: 'diagnose', messageCode: 'MED-DIAG-001', sourceFile: 'src/features/diagnosis/diagnose.ts', marker: '@audit-expect: diagnose-throw' },
      { kind: 'render', messageCode: 'MED-RENDER-002', sourceFile: 'src/features/docs/doc-renderer.ts', marker: '@audit-expect: render-throw' },
      { kind: 'async', messageCode: 'MED-ASYNC-002', sourceFile: 'src/features/diagnosis/report-loader.ts', marker: '@audit-expect: async-report-throw' },
    ],
  },
  {
    id: '03-header-map',
    order: 3,
    title: '响应头隐式指向映射',
    incident: '构建插件剥掉了 JS 里的 sourceMappingURL 注释，以为无迹可寻；但静态服务器仍通过 SourceMap 响应头指向可下载的 .map。',
    dir: 'scenarios/03-header-map',
    distDir: 'dist/scenarios/03-header-map',
    configPath: 'scenarios/03-header-map/vite.config.ts',
    port: 4103,
    serverProfile: 'source-map-header',
    sourcemap: true,
    env: { ...BASE_ENV, VITE_SCENARIO_NOTE: 'http-header-sourcemap' },
    expectedRuleIds: [
      'SM_MAP_FILE_PUBLIC',
      'NET_SOURCE_MAP_HEADER',
      'NET_MAP_FETCHED',
      'SM_SOURCES_CONTENT',
      'SM_SOURCE_TREE_EXPOSED',
    ],
    expectedStatus: 'fail',
    triggers: [
      { kind: 'diagnose', messageCode: 'MED-DIAG-001', sourceFile: 'src/features/diagnosis/diagnose.ts', marker: '@audit-expect: diagnose-throw' },
      { kind: 'render', messageCode: 'MED-RENDER-002', sourceFile: 'src/features/docs/doc-renderer.ts', marker: '@audit-expect: render-throw' },
      { kind: 'async', messageCode: 'MED-ASYNC-002', sourceFile: 'src/features/diagnosis/report-loader.ts', marker: '@audit-expect: async-report-throw' },
    ],
  },
  {
    id: '04-dep-residual',
    order: 4,
    title: '依赖残留与本机路径泄漏',
    incident: '旧版第三方组件 @med/legacy-widget 的 dist（含 .map）被整体拷入静态包 assets/vendor，map.sources 暴露构建机 /Users/... 绝对路径。',
    dir: 'scenarios/04-dep-residual',
    distDir: 'dist/scenarios/04-dep-residual',
    configPath: 'scenarios/04-dep-residual/vite.config.ts',
    port: 4104,
    serverProfile: 'static',
    sourcemap: false,
    env: { ...BASE_ENV, VITE_SCENARIO_NOTE: 'vendor-map-absolute-paths' },
    expectedRuleIds: ['SM_DEPENDENCY_MAP_RESIDUAL', 'SM_ABSOLUTE_PATH', 'SM_MAP_FILE_PUBLIC', 'SM_SOURCES_CONTENT'],
    expectedStatus: 'fail',
    triggers: [
      { kind: 'diagnose', messageCode: 'MED-DIAG-001', sourceFile: 'src/features/diagnosis/diagnose.ts', marker: '@audit-expect: diagnose-throw' },
      { kind: 'render', messageCode: 'MED-RENDER-002', sourceFile: 'src/features/docs/doc-renderer.ts', marker: '@audit-expect: render-throw' },
      { kind: 'async', messageCode: 'MED-ASYNC-002', sourceFile: 'src/features/diagnosis/report-loader.ts', marker: '@audit-expect: async-report-throw' },
    ],
  },
  {
    id: '05-env-leak',
    order: 5,
    title: '敏感环境变量误打包',
    incident: '把内部 API Key、签名密钥、令牌与云 AccessKey 以 VITE_ 前缀写进生产 .env，Vite 静态替换后明文进入前端 JS 包。',
    dir: 'scenarios/05-env-leak',
    distDir: 'dist/scenarios/05-env-leak',
    configPath: 'scenarios/05-env-leak/vite.config.ts',
    port: 4105,
    serverProfile: 'static',
    sourcemap: false,
    env: {
      // 与其他场景一致指向本地巡检服务器的 mock API，保证三个可控触发在所有版本行为一致、全程离线
      VITE_MED_API_BASE: '/api',
      // ↓↓↓ 以下全部为伪造的训练密钥，仅用于验证审计规则，不对应任何真实凭据 ↓↓↓
      VITE_MED_API_KEY: 'sk-med-live-9f8e7d6c5b4a3f2e1d0c9b8a7',
      VITE_MED_SIGNING_SECRET: 'medsec_live_4f3a2b1c9d8e7f6051423a6b',
      VITE_LEGACY_INTERNAL_TOKEN: 'tok_internal_0123456789abcdef0123',
      VITE_CLOUD_ACCESS_KEY_ID: 'AKIA7Q2X9K4MNP3RSTUV',
      VITE_SCENARIO_NOTE: 'secret-env-bundled',
    },
    expectedRuleIds: ['SECRET_BUNDLED', 'ROOTCAUSE_ENV_VITE_SECRET'],
    expectedStatus: 'fail',
    triggers: [
      { kind: 'diagnose', messageCode: 'MED-DIAG-001', sourceFile: 'src/features/diagnosis/diagnose.ts', marker: '@audit-expect: diagnose-throw' },
      { kind: 'render', messageCode: 'MED-RENDER-002', sourceFile: 'src/features/docs/doc-renderer.ts', marker: '@audit-expect: render-throw' },
      { kind: 'async', messageCode: 'MED-ASYNC-002', sourceFile: 'src/features/diagnosis/report-loader.ts', marker: '@audit-expect: async-report-throw' },
    ],
  },
  {
    id: '06-compliant',
    order: 6,
    title: '严格隔离的生产合规版',
    incident: '合规基线：hidden sourcemap 仅构建期生成，postbuild 将 .map 移出发布目录到 internal-maps 离线保管；浏览器产物零映射引用、零源码片段、零密钥。',
    dir: 'scenarios/06-compliant',
    distDir: 'dist/scenarios/06-compliant',
    configPath: 'scenarios/06-compliant/vite.config.ts',
    port: 4106,
    serverProfile: 'strict',
    sourcemap: 'hidden',
    env: { ...BASE_ENV, VITE_SCENARIO_NOTE: 'compliant-hidden-map-offline' },
    expectedRuleIds: ['COMPLIANT_CLEAN'],
    expectedStatus: 'pass',
    internalMapDir: 'internal-maps/06-compliant',
    triggers: [
      { kind: 'diagnose', messageCode: 'MED-DIAG-001', sourceFile: 'src/features/diagnosis/diagnose.ts', marker: '@audit-expect: diagnose-throw' },
      { kind: 'render', messageCode: 'MED-RENDER-002', sourceFile: 'src/features/docs/doc-renderer.ts', marker: '@audit-expect: render-throw' },
      { kind: 'async', messageCode: 'MED-ASYNC-002', sourceFile: 'src/features/diagnosis/report-loader.ts', marker: '@audit-expect: async-report-throw' },
    ],
  },
];

export function getScenario(id: string): ScenarioMeta {
  const found = SCENARIOS.find((s) => s.id === id);
  if (!found) throw new Error(`未知场景: ${id}，可选: ${SCENARIOS.map((s) => s.id).join(', ')}`);
  return found;
}
