import { parseCallNumber } from '../model/callNumber';
import { CallNumberView, SegmentLegend } from './CallNumberView';

interface Pair {
  left: string;
  right: string;
  point: string;
}

/** 只差一个数字、但按位数读就会摆反的标签并排对比 */
const CONFUSION_PAIRS: Pair[] = [
  {
    left: 'F 27 .2',
    right: 'F 27 .19',
    point: '细分号按数值比：2 < 19，所以 .2 在左、.19 在右；只看位数会反。',
  },
  {
    left: 'H 31 .2',
    right: 'H 31 .20',
    point: '同样是数值比较：.2 = 2，.20 = 20，差一个数字但顺序不能按“2 开头”就近摆。',
  },
  {
    left: 'F 99',
    right: 'F 100 .1',
    point: '整数区也是比数值：99 < 100，三位数不一定在两位数后面出错。',
  },
];

const RULES: { title: string; body: string }[] = [
  { title: '字母类目', body: '单个大写字母开头，按字母序：F < H < K。类目不同先比类目。' },
  { title: '整数区', body: '紧跟字母的整数，按数值大小比，不按位数、不逐字符：F 9 < F 27 < F 99 < F 100。' },
  {
    title: '逐位细分号',
    body: '以“.”分段，可有可无、可多段；逐段按数值比，缺位视为最小。例：.2 < .19；.19 < .19 .3。',
  },
  {
    title: '册号',
    body: '以“/”引导，可缺省。标签上没写册号（缺省）排在所有明确册号之前；缺省 ≠ 第 1 册，二者是两个不同位置。',
  },
];

export function RulePanel() {
  return (
    <div className="panel rule-panel">
      <h2>短编号规则速查</h2>
      <ul className="rule-list">
        {RULES.map((r) => (
          <li key={r.title}>
            <strong>{r.title}</strong>
            <span>{r.body}</span>
          </li>
        ))}
      </ul>

      <SegmentLegend />

      <h3>容易看反的并排标签</h3>
      <div className="pair-grid">
        {CONFUSION_PAIRS.map((p) => {
          const left = parseCallNumber(p.left)!;
          const right = parseCallNumber(p.right)!;
          return (
            <figure className="pair-card" key={p.left}>
              <div className="pair-labels">
                <div className="pair-side">
                  <span className="pair-order">左（小）</span>
                  <CallNumberView call={left} />
                </div>
                <span className="pair-arrow" aria-hidden>
                  →
                </span>
                <div className="pair-side">
                  <span className="pair-order">右（大）</span>
                  <CallNumberView call={right} />
                </div>
              </div>
              <figcaption>{p.point}</figcaption>
            </figure>
          );
        })}
      </div>
    </div>
  );
}
