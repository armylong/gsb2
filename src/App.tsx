import { useState } from 'react';
import { EncodeStep } from './components/EncodeStep';
import { CopyStep } from './components/CopyStep';
import { CheckStep } from './components/CheckStep';
import { ReadStep } from './components/ReadStep';
import { PracticeSheet, ReferencePage } from './components/PrintPages';
import { layout, type Bit, type SchemeId } from './lib/hamming';

const STEPS = [
  { id: 1, name: '编码', desc: '4 位数据排进 7/8 个位置' },
  { id: 2, name: '抄写', desc: '选 1–2 位翻转并确认' },
  { id: 3, name: '检查', desc: '逐项重算奇偶、定位' },
  { id: 4, name: '读取', desc: '修正或拒绝，前后对照' },
] as const;

type PrintMode = null | 'practice' | 'reference';

export default function App() {
  const [scheme, setScheme] = useState<SchemeId>('hamming74');
  const [data, setData] = useState<Bit[]>([1, 0, 1, 1]);
  const [flipped, setFlipped] = useState<number[]>([]);
  const [confirmed, setConfirmed] = useState(false);
  const [step, setStep] = useState(1);
  const [printMode, setPrintMode] = useState<PrintMode>(null);

  // 任何输入层面的修改都让抄写确认失效；若已经走到后面的步骤，退回第 2 步重新确认
  const invalidate = () => {
    setConfirmed(false);
    setStep((s) => (s >= 3 ? 2 : s));
  };

  const handleDataChange = (next: Bit[]) => {
    setData(next);
    invalidate();
  };

  const handleSchemeChange = (next: SchemeId) => {
    const nextPositions = new Set(layout(next).map((p) => p.pos));
    setScheme(next);
    setFlipped((prev) => prev.filter((p) => nextPositions.has(p)));
    invalidate();
  };

  const toggleFlip = (pos: number) => {
    invalidate();
    setFlipped((prev) => (prev.includes(pos) ? prev.filter((p) => p !== pos) : [...prev, pos]));
  };

  const goStep = (target: number) => {
    // 第 3、4 步要求先在第 2 步确认
    if (target >= 3 && !confirmed) {
      setStep(2);
      return;
    }
    setStep(Math.min(4, Math.max(1, target)));
  };

  const doPrint = (mode: Exclude<PrintMode, null>) => {
    setPrintMode(mode);
    // 等打印 DOM 渲染完再唤起打印对话框
    setTimeout(() => window.print(), 50);
  };

  return (
    <div className="app-shell">
      <header className="app-header">
        <h1>校验位怎么帮人找到一位错</h1>
        <p className="subtitle">
          4 位数据的汉明码课堂演示 · 偶校验 · 位置从 1 编号，校验位坐在 1、2、4
          {scheme === 'secded84' ? '、8' : ''} 这些 2 的幂次位置上
        </p>

        <div className="scheme-switch" role="tablist" aria-label="选择校验方案">
          <button
            type="button"
            role="tab"
            aria-selected={scheme === 'hamming74'}
            className={scheme === 'hamming74' ? 'scheme-on' : ''}
            onClick={() => handleSchemeChange('hamming74')}
          >
            方案 A：汉明 (7,4)
            <small>三个分组校验位，保证纠正一位错</small>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={scheme === 'secded84'}
            className={scheme === 'secded84' ? 'scheme-on' : ''}
            onClick={() => handleSchemeChange('secded84')}
          >
            方案 B：汉明 (8,4) = (7,4) + 总校验位
            <small>SECDED：纠一位错、发现两位错</small>
          </button>
        </div>

        <div className="print-actions">
          <button type="button" className="ghost-btn" onClick={() => doPrint('practice')}>
            打印练习单
          </button>
          <button type="button" className="ghost-btn" onClick={() => doPrint('reference')}>
            打印参考页
          </button>
          {printMode && (
            <button type="button" className="ghost-btn" onClick={() => setPrintMode(null)}>
              关闭打印视图
            </button>
          )}
        </div>
      </header>

      {printMode ? (
        printMode === 'practice' ? (
          <PracticeSheet />
        ) : (
          <ReferencePage />
        )
      ) : (
        <main className="wizard">
          <nav className="stepper" aria-label="演示步骤">
            {STEPS.map((s) => {
              const locked = s.id >= 3 && !confirmed;
              return (
                <button
                  key={s.id}
                  type="button"
                  className={`step-tab ${step === s.id ? 'step-tab-on' : ''} ${locked ? 'step-tab-locked' : ''}`}
                  onClick={() => goStep(s.id)}
                  aria-current={step === s.id ? 'step' : undefined}
                >
                  <span className="step-num">{s.id}</span>
                  <span className="step-name">{s.name}</span>
                  <small>{locked ? '先在第 2 步确认' : s.desc}</small>
                </button>
              );
            })}
          </nav>

          <div className="step-content">
            {step === 1 && <EncodeStep scheme={scheme} data={data} onDataChange={handleDataChange} />}
            {step === 2 && (
              <CopyStep
                scheme={scheme}
                data={data}
                flipped={flipped}
                confirmed={confirmed}
                onFlipToggle={toggleFlip}
                onConfirm={() => setConfirmed(true)}
              />
            )}
            {step === 3 && <CheckStep scheme={scheme} data={data} flipped={flipped} />}
            {step === 4 && <ReadStep scheme={scheme} data={data} flipped={flipped} />}
          </div>

          <div className="nav-buttons">
            <button type="button" className="ghost-btn" disabled={step === 1} onClick={() => goStep(step - 1)}>
              ← 上一步
            </button>
            <span className="nav-hint">
              {step < 2 && '下一步去模拟抄写；随时可以回到这里改数据，后面的结果会整体刷新。'}
              {step === 2 && !confirmed && '先选择翻转位并确认，检查与读取两步才会解锁。'}
              {step === 2 && confirmed && '已确认，可以进入检查；改任意一位会自动取消确认并刷新结论。'}
              {step >= 3 && '可随时切回上一步改一位，本页结论按最新选择实时重算。'}
            </span>
            <button
              type="button"
              className="primary-btn"
              disabled={step === 4 || (step === 2 && !confirmed)}
              onClick={() => goStep(step + 1)}
            >
              下一步 →
            </button>
          </div>
        </main>
      )}

      <footer className="app-footer">
        同一组错误位可在两套方案间直接切换对比 · 所有结论由固定的偶校验规则实时算出，无预设答案
      </footer>
    </div>
  );
}
