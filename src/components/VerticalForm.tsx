// 竖式网格：批注行（借位后的当前值）、被减数行、减数行、答案行、列序号行
import { toDigitChar } from '../lib/base';
import { View } from '../lib/steps';
import { Worksheet } from '../lib/worksheet';

export type Mode = 'demo' | 'practice';

interface Props {
  ws: Worksheet;
  view: View;
  mode: Mode;
  workCol: number | null; // 当前正在算的列
  selTarget: number | null; // 练习模式下已选中的“要借位的列”
  showZeros: boolean; // 是否显示补齐的前导零
  answerInput: string;
  onAnswerInput: (s: string) => void;
  onAnswerSubmit: () => void;
  onCellClick: (col: number) => void;
}

export function VerticalForm(props: Props) {
  const { ws, view, mode, workCol, selTarget, showZeros } = props;
  const cols = Array.from({ length: ws.len }, (_, i) => i);

  return (
    <div className="vform-wrap">
      <div
        className="vform"
        style={{ gridTemplateColumns: `2.4rem repeat(${ws.len}, 3rem)` }}
      >
        {/* 批注行：借位后各列的当前值（>= 进位制时用十进制数表示） */}
        <div className="corner" />
        {cols.map((col) => (
          <div key={`ann-${col}`} className="cell ann">
            {view.changed[col] ? String(view.topNow[col]) : ''}
          </div>
        ))}

        {/* 被减数行（原数字，被借位改动过的加删除线） */}
        <div className="corner" />
        {cols.map((col) => {
          const cls = ['cell', 'digit'];
          if (view.changed[col]) cls.push('struck');
          if (col === workCol && view.answer[col] === null) cls.push('active');
          if (selTarget === col) cls.push('selected');
          if (mode === 'practice') cls.push('clickable');
          return (
            <div
              key={`top-${col}`}
              className={cls.join(' ')}
              onClick={() => props.onCellClick(col)}
            >
              {col < ws.topPad && !showZeros ? '' : toDigitChar(ws.top[col])}
            </div>
          );
        })}

        {/* 减数行 */}
        <div className="corner op">−</div>
        {cols.map((col) => (
          <div key={`bot-${col}`} className="cell digit bot">
            {col < ws.botPad && !showZeros ? '' : toDigitChar(ws.bot[col])}
          </div>
        ))}

        {/* 答案行 */}
        <div className="corner sign">{ws.negative ? '−' : ''}</div>
        {cols.map((col) => {
          const v = view.answer[col];
          if (v !== null) {
            return (
              <div key={`ans-${col}`} className="cell digit ans">
                {toDigitChar(v)}
              </div>
            );
          }
          if (mode === 'practice' && col === workCol) {
            return (
              <div key={`ans-${col}`} className="cell">
                <input
                  className="ansinput"
                  value={props.answerInput}
                  autoFocus
                  onChange={(e) => props.onAnswerInput(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') props.onAnswerSubmit();
                  }}
                />
              </div>
            );
          }
          return <div key={`ans-${col}`} className="cell digit ans pending" />;
        })}

        {/* 列序号（从右数） */}
        <div className="corner" />
        {cols.map((col) => (
          <div key={`pos-${col}`} className="cell pos">
            {ws.len - col}
          </div>
        ))}
      </div>
      <p className="legend">
        蓝色小字 = 借位后这一列当前的值（≥ 进位制时用十进制表示）；灰色删除线 = 原来的数字；最下面一行是列序号（从右数）。
      </p>
    </div>
  );
}
