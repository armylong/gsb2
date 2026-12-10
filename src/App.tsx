import { useEffect, useMemo, useRef, useState } from 'react';
import { sanitizeCss, MAX_INPUT, type SanitizeResult } from './skin/sanitizer';
import { PRESETS, BENIGN_PRESETS, HOSTILE_PRESETS, type Preset } from './skin/presets';
import { PreviewPanel } from './components/PreviewPanel';
import { ReceiverPanel } from './components/ReceiverPanel';
import { FindingsPanel } from './components/FindingsPanel';
import { ExfilLab } from './components/ExfilLab';

const DEFAULT_CSS = BENIGN_PRESETS[0].css;

export function App() {
  const [cssText, setCssText] = useState(DEFAULT_CSS);
  const [activePreset, setActivePreset] = useState<string | null>(BENIGN_PRESETS[0].id);
  const [receiverKey, setReceiverKey] = useState(0);
  const [showAudit, setShowAudit] = useState(false);
  const [rev, setRev] = useState(0);
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  const result = useMemo<SanitizeResult>(() => sanitizeCss(cssText), [cssText]);
  const hostile = result.findings.filter((f) => f.severity === 'critical' || f.severity === 'high');

  const selectPreset = (preset: Preset) => {
    setCssText(preset.css);
    setActivePreset(preset.id);
  };

  // Every CSS edit / apply re-navigates the preview frames, which read their
  // content from sessionStorage (written by PreviewPanel) on load.
  useEffect(() => {
    setRev((r) => r + 1);
  }, [cssText]);

  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    const len = cssText.length;
    el.style.height = 'auto';
    el.style.height = `${Math.min(420, Math.max(190, el.scrollHeight))}px`;
    void len;
  }, [cssText]);

  return (
    <div className="app">
      <header className="app-head">
        <div className="app-title">
          <h1>租户皮肤安全预览</h1>
          <p>
            本地闭环 · CSS 安全解析净化 + 作用域隔离 · 不依赖第三方净化库
          </p>
        </div>
        <nav className="app-meta" aria-label="运行环境">
          <span className="badge">本地闭环</span>
          <span className="badge">零外联</span>
          <span className="badge" data-testid="preset-count">{PRESETS.length} 个演示用例</span>
        </nav>
      </header>

      <main className="app-main">
        <section className="editor" aria-label="皮肤 CSS 编辑区">
          <div className="editor-head">
            <h2>租户自定义 CSS</h2>
            <span className="char-count" data-testid="char-count">
              {cssText.length} / {MAX_INPUT} 字节
            </span>
          </div>
          <textarea
            ref={textareaRef}
            data-testid="css-input"
            className="css-input"
            spellCheck={false}
            value={cssText}
            onChange={(e) => {
              setCssText(e.target.value);
              setActivePreset(null);
            }}
            aria-label="租户自定义 CSS 输入"
          />
          <div className="editor-actions">
            <button
              type="button"
              className="button-primary"
              data-testid="apply"
              onClick={() => {
                setRev((r) => r + 1);
                setReceiverKey((k) => k + 1);
              }}
            >
              重新应用并刷新接收端
            </button>
            <button
              type="button"
              className="button-secondary"
              data-testid="reset"
              onClick={() => {
                setCssText(DEFAULT_CSS);
                setActivePreset(BENIGN_PRESETS[0].id);
              }}
            >
              恢复默认皮肤
            </button>
            <button
              type="button"
              className="button-ghost"
              data-testid="toggle-audit"
              onClick={() => setShowAudit((v) => !v)}
            >
              {showAudit ? '隐藏审计详情' : '查看审计详情'}
            </button>
          </div>

          <div className="preset-block">
            <h3>合法外观用例</h3>
            <div className="preset-list" data-testid="benign-presets">
              {BENIGN_PRESETS.map((p) => (
                <button
                  key={p.id}
                  type="button"
                  className={`preset preset-benign ${activePreset === p.id ? 'active' : ''}`}
                  data-testid={`preset-${p.id}`}
                  onClick={() => selectPreset(p)}
                >
                  <span className="preset-name">{p.name}</span>
                  <span className="preset-badge badge-benign">{p.badge}</span>
                  <span className="preset-threat">{p.threat}</span>
                </button>
              ))}
            </div>

            <h3>恶意样式用例 <span className="count">{HOSTILE_PRESETS.length}</span></h3>
            <div className="preset-list" data-testid="hostile-presets">
              {HOSTILE_PRESETS.map((p) => (
                <button
                  key={p.id}
                  type="button"
                  className={`preset preset-hostile ${activePreset === p.id ? 'active' : ''}`}
                  data-testid={`preset-${p.id}`}
                  onClick={() => selectPreset(p)}
                >
                  <span className="preset-name">{p.name}</span>
                  <span className="preset-badge badge-hostile">{p.badge}</span>
                  <span className="preset-threat">{p.threat}</span>
                </button>
              ))}
            </div>
          </div>
        </section>

        <section className="stage" aria-label="双模式对比预览">
          <div className="stage-head">
            <h2>真实浏览器渲染 · 双模式对照</h2>
            <p>
              左: 安全模式 (净化 + 作用域隔离 + CSP)。右: 未设防 (原始 CSS 直插)。
              两边的输入框都放有演示敏感值, 但只是页面内的惰性字符串。
            </p>
          </div>
          <div className="stage-grid">
            <PreviewPanel mode="safe" css={cssText} result={result} rev={rev} />
            <PreviewPanel mode="unsafe" css={cssText} result={result} rev={rev} />
          </div>

          <ExfilLab onRefreshReceiver={() => setReceiverKey((k) => k + 1)} />

          <div className="summary" data-testid="summary">
            <div className="summary-item">
              <span className="summary-num" data-testid="summary-accepted">
                {result.stats.declarationsAccepted}
              </span>
              <span>条声明放行</span>
            </div>
            <div className="summary-item summary-rejected">
              <span className="summary-num" data-testid="summary-rejected">
                {result.stats.declarationsRejected}
              </span>
              <span>条声明拒绝</span>
            </div>
            <div className="summary-item">
              <span className="summary-num" data-testid="summary-rules">
                {result.stats.rulesAccepted}
              </span>
              <span>条规则生效</span>
            </div>
            <div className="summary-item summary-rejected">
              <span className="summary-num" data-testid="summary-findings">
                {result.findings.length}
              </span>
              <span>项安全发现</span>
            </div>
          </div>
          {hostile.length > 0 ? (
            <p className="summary-alert" data-testid="summary-alert">
              拦截到 {hostile.length} 项高危/严重样式输入; 安全面板不会产生任何外部请求。
            </p>
          ) : (
            <p className="summary-ok" data-testid="summary-ok">
              当前输入通过全部净化规则, 未发现越界或外联构造。
            </p>
          )}

          <FindingsPanel result={result} expanded={showAudit} />
        </section>

        <section className="side" aria-label="接收端与策略">
          <ReceiverPanel refreshKey={receiverKey} />
          <PolicyPanel />
        </section>
      </main>
    </div>
  );
}

function PolicyPanel() {
  return (
    <section className="policy" aria-label="安全策略说明">
      <h3>放行与拦截概览</h3>
      <div className="policy-grid">
        <div>
          <h4 className="policy-allow">放行 (仅外观)</h4>
          <ul>
            <li>配色: 颜色关键字 / #hex / rgb / hsl / hwb</li>
            <li>圆角、边框、阴影、字体、字号、行高、字距</li>
            <li>间距、尺寸、opacity、文本装饰、display</li>
            <li>响应式: 宽度 / 高度 / 方向 / 配色偏好查询</li>
            <li>选择器: 类 / id / 放行元素 / 状态伪类 / ::before、::after</li>
          </ul>
        </div>
        <div>
          <h4 className="policy-block">拦截 (全部整条丢弃)</h4>
          <ul>
            <li>属性选择器、通配符、兄弟组合器、html/body/:root</li>
            <li>url() / image-set / @import / @font-face / 其它 @ 规则</li>
            <li>定位、层级、transform、clip-path、filter、混合模式</li>
            <li>负值逃逸、!important、all 重置、自定义属性、var()/attr()</li>
            <li>反斜杠转义、注释拆词、大小写伪装、控制字符、畸形括号</li>
          </ul>
        </div>
      </div>
      <p className="policy-foot">
        净化后的输出还会再做一次独立自检: 若含 url()、@import、属性选择器、定位、转义或全局选择器,
        整份输出直接作废 (fail closed)。
      </p>
      <p className="policy-foot">
        预览在独立沙箱 iframe 中渲染, 并附加 <code>default-src 'none'</code> CSP;
        即便净化出现遗漏, 外联请求也会被浏览器拒绝。
      </p>
    </section>
  );
}
