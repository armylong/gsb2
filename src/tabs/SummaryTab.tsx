import { Attempt, divH, fmtH, micById } from '../model';
import MicrometerView from '../MicrometerView';
import Breakdown from '../Breakdown';

interface Props {
  attempts: Attempt[];
  toggleIncluded: (id: string) => void;
  removeAttempt: (id: string) => void;
  clearAttempts: () => void;
}

/** 练习小结：老师勾选若干次测量组成一页小结，刷新后仍可逐条回看 */
export default function SummaryTab({ attempts, toggleIncluded, removeAttempt, clearAttempts }: Props) {
  const sorted = [...attempts].sort((a, b) => b.ts - a.ts);
  const included = sorted.filter((a) => a.included);

  const verdict = (a: Attempt) =>
    a.sSleeveH === a.cSleeveH && a.sThimble === a.cThimble && a.sFinalH === a.cFinalH;

  return (
    <section>
      <div className="row">
        <h2>练习小结（{included.length} 次测量）</h2>
        {attempts.length > 0 && (
          <button
            className="link"
            onClick={() => { if (window.confirm('清空全部测量记录？')) clearAttempts(); }}
          >
            清空记录
          </button>
        )}
      </div>

      {included.length === 0 && <p className="hint">还没有收入小结的测量。在下方列表勾选要留下的测量。</p>}

      {included.map((a, i) => {
        const spec = micById(a.micId);
        const rotation = Math.round(a.posH / divH(spec)) + a.zr;
        return (
          <div key={a.id} className="panel summary-card">
            <h3>
              第 {i + 1} 次：{a.sampleLabel}（{spec.name}，零点 {a.zr} 格）
              <span className={verdict(a) ? 'ok' : 'bad'}> {verdict(a) ? '✓ 全对' : '✗ 有错'}</span>
            </h3>
            <MicrometerView spec={spec} posH={a.posH} rotation={rotation} showSample />
            <Breakdown spec={spec} posH={a.posH} zr={a.zr} trueH={a.trueH} />
            <table>
              <thead>
                <tr><th>步骤</th><th>学生答案</th><th>正确值</th><th>判断</th></tr>
              </thead>
              <tbody>
                <tr>
                  <td>固定尺</td>
                  <td>{fmtH(a.sSleeveH)} mm</td>
                  <td>{fmtH(a.cSleeveH)} mm</td>
                  <td className={a.sSleeveH === a.cSleeveH ? 'ok' : 'bad'}>
                    {a.sSleeveH === a.cSleeveH ? '✓' : '✗'}
                  </td>
                </tr>
                <tr>
                  <td>转筒</td>
                  <td>{a.sThimble} 格</td>
                  <td>{a.cThimble} 格</td>
                  <td className={a.sThimble === a.cThimble ? 'ok' : 'bad'}>
                    {a.sThimble === a.cThimble ? '✓' : '✗'}
                  </td>
                </tr>
                <tr>
                  <td>修正后最终读数</td>
                  <td>{fmtH(a.sFinalH)} mm</td>
                  <td>{fmtH(a.cFinalH)} mm</td>
                  <td className={a.sFinalH === a.cFinalH ? 'ok' : 'bad'}>
                    {a.sFinalH === a.cFinalH ? '✓' : '✗'}
                  </td>
                </tr>
              </tbody>
            </table>
            <p className="hint">
              {new Date(a.ts).toLocaleString()} · 校零编号 #{a.zeroSessionId}（判断按当时零点，不随后续校零改变）
            </p>
          </div>
        );
      })}

      <h2>全部测量记录（{sorted.length}）</h2>
      {sorted.length === 0 && <p className="hint">还没有测量记录，去「测量样品」做一题。</p>}
      {sorted.length > 0 && (
        <table>
          <thead>
            <tr>
              <th>收入小结</th><th>时间</th><th>样品</th><th>用尺</th><th>零点（格）</th>
              <th>固定尺</th><th>转筒</th><th>最终</th><th></th>
            </tr>
          </thead>
          <tbody>
            {sorted.map((a) => (
              <tr key={a.id}>
                <td>
                  <input type="checkbox" checked={a.included} onChange={() => toggleIncluded(a.id)} />
                </td>
                <td>{new Date(a.ts).toLocaleString()}</td>
                <td>{a.sampleLabel}</td>
                <td>{micById(a.micId).name}</td>
                <td>{a.zr}</td>
                <td className={a.sSleeveH === a.cSleeveH ? 'ok' : 'bad'}>{fmtH(a.sSleeveH)}</td>
                <td className={a.sThimble === a.cThimble ? 'ok' : 'bad'}>{a.sThimble} 格</td>
                <td className={a.sFinalH === a.cFinalH ? 'ok' : 'bad'}>{fmtH(a.sFinalH)}</td>
                <td>
                  <button className="link" onClick={() => removeAttempt(a.id)}>删除</button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </section>
  );
}
