import { useState } from 'react';
import { RangeSlider, type RangeScale, type RangeValues } from './components/rangeSlider';
import './components/rangeSlider/rangeSlider.css';
import './app.css';

interface SliderInstance {
  key: string;
  title: string;
  description: string;
  dir: 'ltr' | 'rtl';
  minGap: number;
  scale: RangeScale;
  initial: RangeValues;
  lowLabel: string;
  highLabel: string;
  tickMarks?: number[];
}

/** 两组示例的初始配置；重置时回到这里 */
const BASE_INSTANCES: SliderInstance[] = [
  {
    key: 'temp',
    title: '机器数据 A：温度区间（带负数的整数刻度）',
    description: '量程 -20 ℃ ~ 40 ℃，步长 1 ℃，最小间隔 5 格',
    dir: 'ltr',
    minGap: 5,
    scale: { min: -20, max: 40, step: 1 },
    initial: { low: -8, high: 12 },
    lowLabel: '低温端',
    highLabel: '高温端',
    tickMarks: [0, 20, 40, 60],
  },
  {
    key: 'pressure',
    title: '机器数据 B：压力区间（小数步长）',
    description: '量程 0.0 MPa ~ 1.0 MPa，步长 0.1 MPa，允许两端重合（最小间隔 0 格）',
    dir: 'ltr',
    minGap: 0,
    scale: { min: 0, max: 1, step: 0.1 },
    initial: { low: 0.2, high: 0.7 },
    lowLabel: '低压端',
    highLabel: '高压端',
    tickMarks: [0, 5, 10],
  },
];

export default function App() {
  const [instances, setInstances] = useState(
    BASE_INSTANCES.map((item) => ({ ...item, value: item.initial })),
  );
  const [adjustLogs, setAdjustLogs] = useState<Record<string, string>>({});

  const updateValue = (key: string, next: RangeValues) => {
    setInstances((current) =>
      current.map((item) => (item.key === key ? { ...item, value: next } : item)),
    );
  };

  const resetOne = (key: string) => {
    setInstances((current) =>
      current.map((item) =>
        item.key === key ? { ...item, value: item.initial } : item,
      ),
    );
    setAdjustLogs((current) => {
      const next = { ...current };
      delete next[key];
      return next;
    });
  };

  const resetAll = () => {
    setInstances((current) =>
      current.map((item) => ({ ...item, value: item.initial })),
    );
    setAdjustLogs({});
  };

  // 动态修改 B 的量程/步长，演示旧范围如何被重映射
  const switchPressureScale = () => {
    setInstances((current) =>
      current.map((item) => {
        if (item.key !== 'pressure') return item;
        const isFine = item.scale.step === 0.1;
        return {
          ...item,
          scale: isFine
            ? { min: 0, max: 2, step: 0.25 }
            : { min: 0, max: 1, step: 0.1 },
        };
      }),
    );
  };

  return (
    <main className="page">
      <header className="page-header">
        <h1>双手柄范围滑块 RangeSlider</h1>
        <p className="subtitle">
          React + TypeScript 受控组件，支持键盘、直接填数、整段平移、RTL 镜像与重置
        </p>
        <button type="button" className="ghost-button" onClick={resetAll}>
          同页全部重置
        </button>
      </header>

      <section className="demo-grid">
        {instances.map((item) => (
          <article className="demo-card" key={item.key}>
            <div className="card-head">
              <div>
                <h2>{item.title}</h2>
                <p className="card-desc">{item.description}</p>
              </div>
              <button
                type="button"
                className="ghost-button"
                onClick={() => resetOne(item.key)}
              >
                重置本组
              </button>
            </div>

            {item.key === 'pressure' && (
              <button
                type="button"
                className="outline-button"
                onClick={switchPressureScale}
              >
                切换为 0~2 / 步长 0.25（再点切回）
              </button>
            )}

            {adjustLogs[item.key] && (
              <p className="adjust-note" role="status">
                量程变更后：{adjustLogs[item.key]}
              </p>
            )}

            <RangeSlider
              id={item.key}
              scale={item.scale}
              value={item.value}
              minGap={item.minGap}
              dir={item.dir}
              lowLabel={item.lowLabel}
              highLabel={item.highLabel}
              tickMarks={item.tickMarks}
              onChange={(next) => updateValue(item.key, next)}
              onCommit={(next) => updateValue(item.key, next)}
              onScaleAdjust={(message) =>
                setAdjustLogs((current) => ({ ...current, [item.key]: message }))
              }
            />

            <pre className="value-readout" data-testid={`${item.key}-readout`}>
              {JSON.stringify(
                {
                  low: item.value.low,
                  high: item.value.high,
                  scale: item.scale,
                },
                null,
                2,
              )}
            </pre>
          </article>
        ))}
      </section>

      <RtlSection
        onCommit={(next) =>
          setInstances((current) =>
            current.map((item) =>
              item.key === 'pressure' ? { ...item, value: next } : item,
            ),
          )
        }
        pressure={instances.find((item) => item.key === 'pressure')!}
      />

      <section className="demo-card">
        <h2>交互自查清单</h2>
        <ul className="check-list">
          <li>拖手柄：实时联动；按 Esc 或在浏览器触发 pointercancel 会回到拖动前的值</li>
          <li>点轨道空白处：整段平移，撞到边缘时间隔保持不变</li>
          <li>手柄聚焦后：方向键 ±1 格、PageUp/PageDown ±10 格、Home/End 到两端</li>
          <li>数字框：输入「-」「.」「1.」时保留字面内容，Enter/失焦解析成功才提交</li>
          <li>压力组两个手柄可以重合到同一位置，重合后 Tab 仍能分别聚焦两个手柄</li>
          <li>下方 RTL 组与 LTR 组共用同一份 value，指针/键盘/读出起点终点互为镜像</li>
        </ul>
      </section>
    </main>
  );
}

/** 与 LTR 压力组共享 value 的 RTL 镜像组，用来核对方向自洽 */
function RtlSection({
  pressure,
  onCommit,
}: {
  pressure: SliderInstance & { value: RangeValues };
  onCommit: (next: RangeValues) => void;
}) {
  return (
    <section className="demo-card" dir="rtl">
      <div className="card-head">
        <div>
          <h2>镜像组：同一组压力数据的 RTL 布局</h2>
          <p className="card-desc">
            右缘是起点 0.0、左缘是终点 1.0；与上方 LTR 组双向同步，可互相对照
          </p>
        </div>
      </div>
      <RangeSlider
        id="pressure-rtl"
        dir="rtl"
        scale={pressure.scale}
        value={pressure.value}
        minGap={0}
        lowLabel="低压端"
        highLabel="高压端"
        onChange={onCommit}
        onCommit={onCommit}
      />
    </section>
  );
}
