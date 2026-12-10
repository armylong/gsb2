/** 当前构建场景的展示元信息（注入的 __SCENARIO_ID__ 来自各 vite.config.ts） */

export interface ScenarioUiMeta {
  id: string;
  title: string;
  profile: string;
  leakSummary: string;
  compliant: boolean;
}

const SCENARIO_UI: Record<string, ScenarioUiMeta> = {
  '01-public-map': {
    id: '01-public-map',
    title: '场景 01 · 公开映射暴露',
    profile: 'sourcemap: true，.map 与 JS 同目录发布',
    leakSummary: '产物目录中可直接下载 .map，sourceMappingURL 公开引用，map 含原始 src 目录与 sourcesContent。',
    compliant: false,
  },
  '02-inline-map': {
    id: '02-inline-map',
    title: '场景 02 · 内联编码映射暴露',
    profile: "sourcemap: 'inline'，映射以 base64 data URI 内联",
    leakSummary: '完整源码以 base64 编码形式内联在脚本末尾，解码即可还原全部 TS 源码。',
    compliant: false,
  },
  '03-header-map': {
    id: '03-header-map',
    title: '场景 03 · 响应头隐式指向映射',
    profile: 'JS 中已剥除引用注释，但响应头 SourceMap/X-SourceMap 指向 .map',
    leakSummary: '脚本内无映射引用，然而 HTTP 响应头隐式告知映射地址，真实流量审计可揪出。',
    compliant: false,
  },
  '04-dep-residual': {
    id: '04-dep-residual',
    title: '场景 04 · 依赖残留与本机路径泄漏',
    profile: '第三方遗留包 source map 残留在 assets/vendor，sources 含本机绝对路径',
    leakSummary: '残留依赖映射暴露 /Users/... 构建机绝对路径与第三方原始源码。',
    compliant: false,
  },
  '05-env-leak': {
    id: '05-env-leak',
    title: '场景 05 · 敏感环境变量误打包',
    profile: '密钥以 VITE_ 前缀写入 .env，被静态替换进前端 JS',
    leakSummary: 'API Key / 签名密钥 / 内部令牌 / 云 AccessKey 明文存在于静态包中。',
    compliant: false,
  },
  '06-compliant': {
    id: '06-compliant',
    title: '场景 06 · 严格隔离的生产合规版',
    profile: "sourcemap: 'hidden'，构建后 .map 移出发布目录、离线单独保管",
    leakSummary: '浏览器侧无任何映射引用、源码片段或密钥；内部映射仅离线用于堆栈还原。',
    compliant: true,
  },
};

export function currentScenarioMeta(): ScenarioUiMeta {
  const id = typeof __SCENARIO_ID__ === 'string' ? __SCENARIO_ID__ : 'unknown';
  return (
    SCENARIO_UI[id] ?? {
      id,
      title: typeof __SCENARIO_TITLE__ === 'string' ? __SCENARIO_TITLE__ : id,
      profile: '未知构建配置',
      leakSummary: '',
      compliant: false,
    }
  );
}
