import { useState, type FormEvent } from 'react';
import { SegmentedControl, type SegmentOption } from './components/SegmentedControl';
import './app.css';

type ModeA = 'auto' | 'manual' | 'api' | 'offline';
type ModeB = 'crawler' | 'upload' | 'webhook';

const FIELD_NAME = 'collectionMethod';
const ALL_FIELDS = ['pageName', FIELD_NAME] as const;

interface SubmitResult {
  entries: Array<[string, string]>;
}

function ResultTable({ result }: { result: SubmitResult | null }) {
  if (!result) {
    return <p className="result result--empty">尚未提交。</p>;
  }
  return (
    <div className="result" data-testid="result">
      <div className="result__title">本次提交 FormData 实际拿到的字段：</div>
      <table>
        <thead>
          <tr>
            <th>字段名</th>
            <th>值</th>
          </tr>
        </thead>
        <tbody>
          {ALL_FIELDS.map((field) => {
            const hit = result.entries.find(([key]) => key === field);
            return (
              <tr key={field}>
                <td>
                  <code>{field}</code>
                </td>
                <td>{hit ? <code>{hit[1]}</code> : <em>（无有效值，未随表单提交）</em>}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

/** 站点 A：必选用法，四段，支持禁用单段、移走/放回控件。 */
function SiteFormA() {
  const [apiDisabled, setApiDisabled] = useState(false);
  const [mounted, setMounted] = useState(true);
  const [result, setResult] = useState<SubmitResult | null>(null);

  const options: ReadonlyArray<SegmentOption<ModeA>> = [
    { value: 'auto', label: '自动采集' },
    { value: 'manual', label: '手动填写' },
    { value: 'api', label: '接口对接', disabled: apiDisabled },
    { value: 'offline', label: '离线导入' },
  ];

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    // 走到这里说明浏览器原生约束校验已经通过；
    // 未通过时 submit 事件根本不会触发，浏览器自行弹出校验气泡并定位。
    event.preventDefault();
    // 无有效选择时该字段不会出现在 FormData 中（禁用段与校验代理均不参与提交）。
    const entries = Array.from(
      new FormData(event.currentTarget).entries(),
    ) as Array<[string, string]>;
    setResult({ entries });
  };

  return (
    <form id="form-a" className="card" onSubmit={handleSubmit}>
      <h2>站点 A · 帮助页表单（必选）</h2>
      <p className="card__desc">
        字段名 <code>{FIELD_NAME}</code>，起始值 <code>api</code>，必填、不可清空。
      </p>

      <label className="text-field">
        <span>页面名称</span>
        <input type="text" name="pageName" defaultValue="支付问题排查指引" />
      </label>

      <div className="control-block">
        <span className="field-label" id="sitea-label">
          采集方式
        </span>
        {mounted ? (
          <SegmentedControl<ModeA>
            name={FIELD_NAME}
            options={options}
            defaultValue="api"
            required
            fieldLabel="采集方式"
            aria-labelledby="sitea-label"
          />
        ) : (
          <div className="seg-placeholder" data-testid="seg-a-removed">
            控件已从表单中移走（当前未挂载，FormData 不会包含 {FIELD_NAME}）
          </div>
        )}
      </div>

      <div className="toggles">
        <label>
          <input
            type="checkbox"
            checked={apiDisabled}
            onChange={(e) => setApiDisabled(e.target.checked)}
          />
          禁用「接口对接」这一段（演示已选项变不可用）
        </label>
        <label>
          <input
            type="checkbox"
            checked={!mounted}
            onChange={(e) => setMounted(!e.target.checked)}
          />
          移走分段控件（取消勾选即放回）
        </label>
      </div>

      <div className="actions">
        <button type="submit">提交表单 A</button>
        <button type="reset" className="btn-ghost">
          重置
        </button>
      </div>

      <ResultTable result={result} />
    </form>
  );
}

/** 站点 B：可清空用法，三段，外层 fieldset 可整区禁用，外部标签 + 辅助说明。 */
function SiteFormB() {
  const [regionDisabled, setRegionDisabled] = useState(false);
  const [result, setResult] = useState<SubmitResult | null>(null);

  const options: ReadonlyArray<SegmentOption<ModeB>> = [
    { value: 'crawler', label: '站内爬虫' },
    { value: 'upload', label: '文件上传' },
    { value: 'webhook', label: 'Webhook 推送' },
  ];

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const entries = Array.from(
      new FormData(event.currentTarget).entries(),
    ) as Array<[string, string]>;
    setResult({ entries });
  };

  return (
    <form id="form-b" className="card" onSubmit={handleSubmit}>
      <h2>站点 B · 帮助页表单（可选 + 可清空）</h2>
      <p className="card__desc">
        字段名同样是 <code>{FIELD_NAME}</code>，起始值 <code>upload</code>，非必填、可清空。
      </p>

      <label className="text-field">
        <span>页面名称</span>
        <input type="text" name="pageName" defaultValue="发货流程说明" />
      </label>

      <fieldset className="form-region" disabled={regionDisabled}>
        <legend>可整体禁用的表单区域</legend>

        <div className="control-block">
          {/* 标签和说明都在控件外部，仅通过 aria 关联，控件内部不内置文案 */}
          <span className="field-label" id="siteb-label">
            采集方式（外部标签）
          </span>
          <p className="field-hint" id="siteb-hint">
            辅助说明：本项可选；可通过「清除选择」清空；外层区域禁用后整组不可操作，
            提交时按当前可用状态处理。
          </p>
          <SegmentedControl<ModeB>
            name={FIELD_NAME}
            options={options}
            defaultValue="upload"
            allowClear
            fieldLabel="采集方式"
            aria-labelledby="siteb-label"
            aria-describedby="siteb-hint"
          />
        </div>
      </fieldset>

      <div className="toggles">
        <label>
          <input
            type="checkbox"
            checked={regionDisabled}
            onChange={(e) => setRegionDisabled(e.target.checked)}
          />
          禁用整个 fieldset 区域（整组级联禁用）
        </label>
      </div>

      <div className="actions">
        <button type="submit">提交表单 B</button>
        <button type="reset" className="btn-ghost">
          重置
        </button>
      </div>

      <ResultTable result={result} />
    </form>
  );
}

export default function App() {
  return (
    <main className="page">
      <header className="page__header">
        <h1>采集方式 · 分段控件演示</h1>
        <p>
          同一份 <code>SegmentedControl</code> 给两个站点共用。所有提交、必填校验、重置均为浏览器原生表单行为；
          键盘操作：Tab 进出整组，方向键在段间移动，回车/空格选择，Home/End 跳到首末段。
        </p>
      </header>
      <div className="grid">
        <SiteFormA />
        <SiteFormB />
      </div>
    </main>
  );
}
