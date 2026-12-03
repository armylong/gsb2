import { useEffect, useMemo, useRef, useState } from 'react';
import { Icon, partRegistry, tamperSvg, verifyStandaloneSvg } from '../icons';
import type { IconInstance, VerifyReport } from '../icons';

interface ReopenPanelProps {
  instances: IconInstance[];
  removedPartIds: ReadonlySet<string>;
  lastExportedSvg: string | null;
}

export function ReopenPanel({ instances, removedPartIds, lastExportedSvg }: ReopenPanelProps) {
  const [svgText, setSvgText] = useState<string | null>(lastExportedSvg);
  const [report, setReport] = useState<VerifyReport | null>(null);
  const [tamperPart, setTamperPart] = useState('shared.sparkle');
  const fileRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    setSvgText(lastExportedSvg);
  }, [lastExportedSvg]);

  useEffect(() => {
    if (svgText) setReport(verifyStandaloneSvg(svgText));
    else setReport(null);
  }, [svgText]);

  const liveByUid = useMemo(() => new Map(instances.map((i) => [i.uid, i])), [instances]);
  const partOptions = useMemo(() => Object.values(partRegistry).map((p) => p.id).sort(), []);

  const onFile = async (file: File) => {
    setSvgText(await file.text());
  };

  const levelClass = (level: string) =>
    level === 'ok' ? 'level-ok' : level === 'mismatch' ? 'level-mismatch' : 'level-broken';
  const levelText = (level: string) =>
    level === 'ok' ? '一致' : level === 'mismatch' ? '外观不一致' : '引用失效';

  return (
    <section className="reopen-panel" aria-labelledby="reopen-heading">
      <h3 id="reopen-heading">重新打开样稿 · 并排复检</h3>
      <p className="panel-desc">
        左侧是样稿文件里实际保存的 SVG（脱离原网页也能渲染），右侧是当前部件库按同一份清单重新解析的结果。
        任何图形引用失效或外观偏差都会逐条指出。
      </p>

      <div className="reopen-controls">
        <input
          ref={fileRef}
          type="file"
          accept="image/svg+xml,.svg"
          style={{ display: 'none' }}
          onChange={(e) => {
            const f = e.target.files?.[0];
            if (f) onFile(f);
            e.target.value = '';
          }}
        />
        <button type="button" className="btn" onClick={() => fileRef.current?.click()}>
          选择 SVG 样稿文件…
        </button>
        <button type="button" className="btn" disabled={!lastExportedSvg} onClick={() => setSvgText(lastExportedSvg)}>
          复检最近一次导出
        </button>

        <div className="tamper-line" role="group" aria-label="缺料与篡改模拟">
          <label className="mini-control">
            指定部件
            <select value={tamperPart} onChange={(e) => setTamperPart(e.target.value)} aria-label="选择要模拟删除的部件">
              {partOptions.map((id) => (
                <option key={id} value={id}>{id}</option>
              ))}
            </select>
          </label>
          <button
            type="button"
            className="btn btn-warn"
            disabled={!svgText}
            onClick={() => svgText && setSvgText(tamperSvg(svgText, tamperPart))}
          >
            从样稿中删掉该部件（模拟缺料）
          </button>
          <span className="hint-text">
            部件库侧的缺料开关在页面底部；不依赖该部件的图标照常出样。
          </span>
        </div>
      </div>

      {report && (
        <>
          <div className="report-summary" aria-live="polite">
            {report.fileLevelErrors.length > 0 && (
              <ul className="file-errors">
                {report.fileLevelErrors.map((err, i) => (
                  <li key={i} className="level-broken">⚠ {err}</li>
                ))}
              </ul>
            )}
            <p>
              共复检 <strong>{report.reports.length}</strong> 枚：
              <span className="level-ok"> {report.reports.filter((r) => r.level === 'ok').length} 一致</span>，
              <span className="level-mismatch"> {report.reports.filter((r) => r.level === 'mismatch').length} 外观不一致</span>，
              <span className="level-broken"> {report.reports.filter((r) => r.level === 'broken').length} 引用失效</span>
              {report.theme && <em> · 导出时主题：{report.theme === 'light' ? '浅色' : '深色'}</em>}
            </p>
          </div>

          <ul className="compare-list">
            {report.reports.map((r) => {
              const live = liveByUid.get(r.uid);
              return (
                <li key={r.uid} className={`compare-card ${levelClass(r.level)}`}>
                  <header className="compare-head">
                    <code>{r.setId}/{r.iconName}</code>
                    <span className={`compare-level ${levelClass(r.level)}`}>{levelText(r.level)}</span>
                    <em className="compare-uid">#{r.uid.slice(-4)}</em>
                  </header>
                  <div className="compare-stage">
                    <figure>
                      <figcaption>样稿文件（独立 SVG）</figcaption>
                      <div
                        className="svg-mount"
                        // 来自本地文件读取/自身导出的受信任 SVG 字符串；DOMParser 已先解析过一轮
                        dangerouslySetInnerHTML={{ __html: new XMLSerializer().serializeToString(r.node) }}
                      />
                    </figure>
                    <figure>
                      <figcaption>当前部件库重绘</figcaption>
                      <div className="svg-mount">
                        {live ? (
                          <Icon
                            setId={live.setId}
                            iconName={live.iconName}
                            size={Math.min(live.size, 56)}
                            overrides={live.overrides}
                            removedPartIds={removedPartIds}
                            label={`${r.iconName} 当前重绘`}
                          />
                        ) : (
                          <span className="hint-text">该实例已不在校样台（清单仍可独立复检）</span>
                        )}
                      </div>
                    </figure>
                  </div>
                  <p className="compare-summary">{r.summary}</p>
                  {r.issues.length > 0 && (
                    <ul className="issue-list">
                      {r.issues.map((iss, i) => (
                        <li key={i} className={levelClass(iss.level)}>
                          <code>{iss.partId}</code>
                          <span>layer “{iss.layerId}”：{iss.message}</span>
                        </li>
                      ))}
                    </ul>
                  )}
                </li>
              );
            })}
          </ul>
        </>
      )}
      {!report && <p className="empty-hint">导出一份样稿或选择本地 SVG 文件后开始复检。</p>}
    </section>
  );
}
