import type { Registry } from '../split/SplitView';
import { usePaneState, usePaneStateValue } from './PaneStateContext';

/* ---------- 示意图：可点选的 SVG ---------- */

const SHAPES = [
  { id: 'A', label: '矩形 A', desc: '主体框架，承载其余构件。' },
  { id: 'B', label: '圆形 B', desc: '旋转关节，连接框架与臂杆。' },
  { id: 'C', label: '三角 C', desc: '支撑加强件，抵抗侧向载荷。' },
  { id: 'D', label: '菱形 D', desc: '配重块，用于整体质心调节。' },
];

function DiagramContent() {
  const [state, setState] = usePaneState<{ selected: string }>('diagram', { selected: 'A' });
  const sel = state.selected;
  const fill = (id: string) => (sel === id ? '#f0a35e' : '#7ea6c9');
  const pick = (id: string) => setState({ selected: id });
  return (
    <div className="diagram">
      <svg viewBox="0 0 400 300" role="img" aria-label="示意图">
        <rect
          x="30" y="40" width="150" height="100" rx="6"
          fill={fill('A')} stroke="#33475b" strokeWidth="2"
          onClick={() => pick('A')} style={{ cursor: 'pointer' }}
        />
        <circle
          cx="280" cy="90" r="48"
          fill={fill('B')} stroke="#33475b" strokeWidth="2"
          onClick={() => pick('B')} style={{ cursor: 'pointer' }}
        />
        <polygon
          points="60,240 140,240 100,160"
          fill={fill('C')} stroke="#33475b" strokeWidth="2"
          onClick={() => pick('C')} style={{ cursor: 'pointer' }}
        />
        <polygon
          points="280,170 330,220 280,270 230,220"
          fill={fill('D')} stroke="#33475b" strokeWidth="2"
          onClick={() => pick('D')} style={{ cursor: 'pointer' }}
        />
        <text x="105" y="95" textAnchor="middle" fontSize="14">A</text>
        <text x="280" y="95" textAnchor="middle" fontSize="14">B</text>
        <text x="100" y="225" textAnchor="middle" fontSize="14">C</text>
        <text x="280" y="225" textAnchor="middle" fontSize="14">D</text>
      </svg>
      <p className="diagram-caption">
        当前选中：<strong>{SHAPES.find((s) => s.id === sel)?.label}</strong>（点击图形切换，选中项跟格子走）
      </p>
    </div>
  );
}

/* ---------- 说明：长文本，滚动位置需要保持 ---------- */

function DocsContent() {
  const selected = usePaneStateValue<{ selected: string }>('diagram', { selected: 'A' }).selected;
  const shape = SHAPES.find((s) => s.id === selected)!;
  return (
    <article className="docs">
      <h3>装配说明</h3>
      <p>
        本页与左侧/旁边的示意图对照阅读。示意图中当前选中的是
        <strong>「{shape.label}」</strong>：{shape.desc}
      </p>
      {Array.from({ length: 14 }, (_, i) => (
        <p key={i}>
          {i + 1}. 第 {i + 1} 步：对照示意图确认构件位置后再进行操作。本段为占位说明文字，
          用来把说明格撑出可滚动的长度，便于验证「换位、折叠重开、窄屏切换之后，
          说明格的滚动位置仍然保持在原处」这一条要求。
        </p>
      ))}
    </article>
  );
}

/* ---------- 参数表 ---------- */

function ParamsContent() {
  const [state, setState] = usePaneState<{ row: number }>('params', { row: 3 });
  return (
    <table className="params">
      <thead>
        <tr><th>参数</th><th>数值</th><th>单位</th></tr>
      </thead>
      <tbody>
        {Array.from({ length: 30 }, (_, i) => (
          <tr
            key={i}
            className={state.row === i ? 'selected' : ''}
            onClick={() => setState({ row: i })}
          >
            <td>参数 {String(i + 1).padStart(2, '0')}</td>
            <td>{(i * 1.7 + 2).toFixed(2)}</td>
            <td>{i % 3 === 0 ? 'mm' : i % 3 === 1 ? 'N' : '°'}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

/* ---------- 日志 ---------- */

function LogContent() {
  return (
    <ol className="log">
      {Array.from({ length: 60 }, (_, i) => (
        <li key={i}>
          <code>{`08:${String(Math.floor(i / 6)).padStart(2, '0')}:${String((i * 10) % 60).padStart(2, '0')}`}</code>
          {' '}巡检 {i + 1} 号测点，读数 {(Math.sin(i) * 50 + 50).toFixed(1)}，状态正常。
        </li>
      ))}
    </ol>
  );
}

/* ---------- 备注：输入内容跟格子走 ---------- */

function NotesContent() {
  const [state, setState] = usePaneState<{ text: string }>('notes', { text: '' });
  return (
    <textarea
      className="notes"
      placeholder="在这里写备注……（换位、折叠重开后内容仍在）"
      value={state.text}
      onChange={(e) => setState({ text: e.target.value })}
    />
  );
}

export const REGISTRY: Registry = {
  docs: { title: '说明', min: { w: 180, h: 120 }, render: () => <DocsContent /> },
  diagram: { title: '示意图', min: { w: 220, h: 160 }, render: () => <DiagramContent /> },
  params: { title: '参数', min: { w: 200, h: 120 }, render: () => <ParamsContent /> },
  log: { title: '日志', min: { w: 200, h: 100 }, render: () => <LogContent /> },
  notes: { title: '备注', min: { w: 160, h: 100 }, render: () => <NotesContent /> },
};
