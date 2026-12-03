import { useEffect, useState } from 'react';
import type { NamedVersion, Variant } from '../types';
import { LAYOUTS, fitProof } from '../layout';
import { MedalSvg } from './MedalSvg';
import { SEGMENT_KEYS, SEGMENT_LABEL } from '../types';

interface PrintPageProps {
  version: NamedVersion;
  onClose: () => void;
}

/**
 * 留存页：标明版式（常规边/窄边）与版本名，打印两种章面并逐段列出容量校验。
 * 用打印专用的 @media print 样式，只保留 #print-root 内容。
 */
export function PrintPage({ version, onClose }: PrintPageProps) {
  const [ready, setReady] = useState(false);

  useEffect(() => {
    setReady(true);
  }, []);

  const variants: Variant[] = ['standard', 'narrow'];

  return (
    <div className="print-shell">
      <div className="print-toolbar no-print">
        <strong>打印预览：{version.name}</strong>
        <div className="btn-row">
          <button type="button" className="btn btn-primary" onClick={() => window.print()} disabled={!ready}>
            打印 / 另存 PDF
          </button>
          <button type="button" className="btn btn-ghost" onClick={onClose}>
            返回
          </button>
        </div>
      </div>

      <div id="print-root">
        <header className="print-head">
          <h1>活动纪念章刻字留存页</h1>
          <table className="print-meta">
            <tbody>
              <tr>
                <th>版本名</th>
                <td>{version.name}</td>
                <th>版本编号</th>
                <td>{version.id}</td>
              </tr>
              <tr>
                <th>创建时间</th>
                <td>{new Date(version.createdAt).toLocaleString('zh-CN')}</td>
                <th>最后修改</th>
                <td>{new Date(version.updatedAt).toLocaleString('zh-CN')}</td>
              </tr>
              <tr>
                <th>版式</th>
                <td colSpan={3}>
                  同页附两种章面：{LAYOUTS.standard.label}（外圈半径 {LAYOUTS.standard.ringRadius}
                  ）与{LAYOUTS.narrow.label}（外圈半径 {LAYOUTS.narrow.ringRadius}，容量更小）
                </td>
              </tr>
            </tbody>
          </table>
        </header>

        {variants.map((variant) => {
          const fit = fitProof(version.proof, variant);
          const allFit = SEGMENT_KEYS.every((k) => fit[k].fits);
          return (
            <section key={variant} className="print-section">
              <h2>
                {LAYOUTS[variant].label}版式
                <span className={allFit ? 'print-ok' : 'print-bad'}>
                  {allFit ? '全部放得下' : '存在放不下的段，见下表'}
                </span>
              </h2>
              <div className="print-body">
                <MedalSvg proof={version.proof} variant={variant} size={280} forPrint />
                <table className="print-check">
                  <thead>
                    <tr>
                      <th>位置</th>
                      <th>文字（↵ 表示断行）</th>
                      <th>字数</th>
                      <th>断行</th>
                      <th>校验</th>
                    </tr>
                  </thead>
                  <tbody>
                    {SEGMENT_KEYS.map((key) => {
                      const f = fit[key];
                      const limit = LAYOUTS[variant].segments[key];
                      return (
                        <tr key={key}>
                          <td>{SEGMENT_LABEL[key]}</td>
                          <td className="print-text">
                            {version.proof[key].text.length === 0
                              ? '（该段为空）'
                              : version.proof[key].text.replace(/\n/g, ' ↵ ')}
                          </td>
                          <td>
                            {f.charCount}/{limit.maxChars}
                          </td>
                          <td>
                            {f.lineCount}/{limit.maxLines}
                          </td>
                          <td className={f.fits ? 'print-ok' : 'print-bad'}>
                            {f.fits
                              ? '通过'
                              : [
                                  f.charsOverflow && '超字数',
                                  f.linesOverflow && '超断行',
                                  f.lineWidthOverflow && '单行过长',
                                ]
                                  .filter(Boolean)
                                  .join('、')}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </section>
          );
        })}

        <footer className="print-foot">
          本页由纪念章刻字校样台生成，版式与版本名如上；红色标记表示该版式下文字放不下。
        </footer>
      </div>
    </div>
  );
}
