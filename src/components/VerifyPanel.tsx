import { useState } from 'react';
import { allPassed, runSelfCheck, type CheckResult } from '../physics/selfcheck';

export default function VerifyPanel() {
  const [results, setResults] = useState<CheckResult[]>(() => runSelfCheck());
  const passed = allPassed(results);
  const passCount = results.filter((r) => r.pass).length;

  return (
    <section className="card" aria-label="核算验证">
      <h2>
        几组容易核算的数据验证
        <span className="tag">左右对称 · 偏重 · 线长不足 · 文件往返</span>
      </h2>
      <div className="verify-summary">
        <span
          className="verify-icon"
          style={{ width: 20, height: 20, background: passed ? 'var(--good)' : 'var(--bad)' }}
          aria-hidden
        >
          {passed ? '✓' : '!'}
        </span>
        <span style={{ color: passed ? 'var(--good)' : 'var(--bad)' }}>
          {passCount}/{results.length} 项核算通过
        </span>
        <button type="button" className="small" style={{ marginLeft: 'auto' }} onClick={() => setResults(runSelfCheck())}>
          重新核算
        </button>
      </div>
      <div className="verify-list">
        {results.map((r) => (
          <div key={r.id} className={`verify-item ${r.pass ? 'pass' : 'fail'}`}>
            <div className="verify-line">
              <span className="verify-icon" aria-hidden>
                {r.pass ? '✓' : '✕'}
              </span>
              <span>{r.name}</span>
            </div>
            <div className="verify-detail">{r.detail}</div>
          </div>
        ))}
      </div>
    </section>
  );
}
