import {
  analyze,
  checkWord,
  encode,
  extractData,
  flipWord,
  layout,
  orderedBits,
  PARITY_GROUPS,
  VERDICT_META,
  type Bit,
  type SchemeId,
} from '../lib/hamming';

/* ============ 打印用基础元件 ============ */

function PrintBitRow({
  scheme,
  word,
  highlight,
  mark,
  blankValues,
}: {
  scheme: SchemeId;
  word: Bit[];
  highlight?: number[];
  mark?: Map<number, string>;
  blankValues?: boolean;
}) {
  return (
    <div className="p-bitrow">
      {layout(scheme).map((p) => {
        const cls = ['p-bit', `p-role-${p.role}`];
        if (highlight?.includes(p.pos)) cls.push('p-covered');
        if (mark?.has(p.pos)) cls.push(`p-mark-${mark.get(p.pos)}`);
        if (blankValues) cls.push('p-bit-blank');
        return (
          <span key={p.pos} className={cls.join(' ')}>
            <span className="p-bit-pos">{p.pos}</span>
            <span className="p-bit-val">{blankValues ? '' : word[p.pos]}</span>
            <span className="p-bit-label">{p.label}</span>
          </span>
        );
      })}
    </div>
  );
}

function PrintCheckLines({ scheme, received }: { scheme: SchemeId; received: Bit[] }) {
  const checks = checkWord(received, scheme);
  return (
    <table className="p-table">
      <thead>
        <tr>
          <th>检查</th>
          <th>参与的位（位置）</th>
          <th>异或算式</th>
          <th>结果</th>
        </tr>
      </thead>
      <tbody>
        {checks.map((c) => (
          <tr key={c.parityPos}>
            <td>{c.label}</td>
            <td>{c.covered.join('、')}</td>
            <td>
              {c.covered.map((p) => received[p]).join(' ⊕ ')} = {c.syndrome}
            </td>
            <td>{c.pass ? '通过' : '没过'}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

/* ============ 练习单（无答案） ============ */

interface Exercise {
  data: Bit[];
  flips: number[];
  scheme: SchemeId;
  ask: string;
}

const EXERCISES: Exercise[] = [
  { data: [1, 0, 1, 1], flips: [], scheme: 'hamming74', ask: '不翻转，验证全部检查通过并读出数据。' },
  { data: [1, 0, 1, 1], flips: [5], scheme: 'hamming74', ask: '抄写时位置 5 翻了一位：写出三次检查结果与症候，定位并修正。' },
  { data: [0, 1, 1, 0], flips: [2], scheme: 'hamming74', ask: '校验位 P2 自己翻了：症候应指向哪个位置？' },
  { data: [1, 0, 1, 1], flips: [3, 5], scheme: 'hamming74', ask: '翻两位 3、5：症候指向哪里？为什么这个指向是错的？' },
  { data: [1, 0, 1, 1], flips: [8], scheme: 'secded84', ask: '总校验位 P0 自己变了：分组检查和总检查各是什么结果？如何定位？' },
  { data: [1, 0, 1, 1], flips: [3, 5], scheme: 'secded84', ask: '同样翻两位 3、5：P0 给出了什么 (7,4) 给不出的信息？' },
];

export function PracticeSheet() {
  return (
    <div className="print-page">
      <h1>汉明码课堂练习单</h1>
      <p className="p-sub">
        规则：位置 1、2、4 是分组校验位 P1/P2/P4（偶校验）；位置 3、5、6、7 依次放数据 D1–D4；
        汉明 (8,4) 再加位置 8 的总校验位 P0，覆盖全部 8 位。
      </p>
      {EXERCISES.map((ex, i) => {
        const encoded = encode(ex.scheme, ex.data);
        const received = flipWord(encoded, ex.flips);
        return (
          <section key={i} className="p-exercise">
            <h2>
              练习 {i + 1}（{ex.scheme === 'secded84' ? '汉明 8,4' : '汉明 7,4'}）
            </h2>
            <p>输入数据 D1–D4 = {ex.data.join(' ')}，任务：{ex.ask}</p>
            <p>（1）在空位上排出完整码字：</p>
            <PrintBitRow scheme={ex.scheme} word={new Array(9).fill(0) as Bit[]} blankValues />
            <p>（2）抄写后收到的码字（翻转位置：{ex.flips.length ? ex.flips.join('、') : '无'}）：</p>
            <PrintBitRow scheme={ex.scheme} word={received} />
            <p>（3）逐项检查并填空：</p>
            <table className="p-table p-blank">
              <thead>
                <tr>
                  <th>检查</th>
                  <th>参与的位</th>
                  <th>算式与结果</th>
                  <th>通过 / 没过</th>
                </tr>
              </thead>
              <tbody>
                <tr>
                  <td>P1</td>
                  <td>{PARITY_GROUPS[1].join('、')}</td>
                  <td>&nbsp;</td>
                  <td>&nbsp;</td>
                </tr>
                <tr>
                  <td>P2</td>
                  <td>{PARITY_GROUPS[2].join('、')}</td>
                  <td>&nbsp;</td>
                  <td>&nbsp;</td>
                </tr>
                <tr>
                  <td>P4</td>
                  <td>{PARITY_GROUPS[4].join('、')}</td>
                  <td>&nbsp;</td>
                  <td>&nbsp;</td>
                </tr>
                {ex.scheme === 'secded84' && (
                  <tr>
                    <td>P0</td>
                    <td>1、2、3、4、5、6、7、8</td>
                    <td>&nbsp;</td>
                    <td>&nbsp;</td>
                  </tr>
                )}
              </tbody>
            </table>
            <p className="p-blank-lines">
              症候指向位置：______　　结论（无错 / 可修正 / 能发现无法定位 / 超出保证）：______
              <br />
              最终读出的数据 D1–D4：______
            </p>
          </section>
        );
      })}
    </div>
  );
}

/* ============ 参考页（完整推导，含每步参与的位） ============ */

function WorkedCase({
  title,
  scheme,
  data,
  flips,
}: {
  title: string;
  scheme: SchemeId;
  data: Bit[];
  flips: number[];
}) {
  const encoded = encode(scheme, data);
  const received = flipWord(encoded, flips);
  const result = analyze(scheme, data, flips);
  const meta = VERDICT_META[result.kind];
  const mark = new Map<number, string>();
  for (const p of flips) mark.set(p, 'flip');
  if (result.correctAt !== null) mark.set(result.correctAt, 'correct');

  return (
    <section className="p-case">
      <h2>
        {title}
        <span className={`p-tag p-tone-${meta.tone}`}>{meta.title}</span>
      </h2>
      <p>
        输入数据 D1–D4 = <strong>{data.join(' ')}</strong>，翻转位置：
        {flips.length ? flips.join('、') : '无'}
      </p>
      <p>① 编码（校验位 = 同组其余位的异或，保证每组偶数个 1）：</p>
      <PrintBitRow scheme={scheme} word={encoded} />
      <p>② 抄写后收到的码字（红框为实际翻转位）：</p>
      <PrintBitRow scheme={scheme} word={received} mark={mark} />
      <p>③ 逐项重算（每步参与的位与异或过程）：</p>
      <PrintCheckLines scheme={scheme} received={received} />
      <p>
        ④ 分组症候 = 没过的检查编号相加 → 位置 <strong>{result.syndromePos}</strong>
        {result.overallPass !== null && (
          <>
            ；总校验 P0：<strong>{result.overallPass ? '通过' : '没过'}</strong>
          </>
        )}
      </p>
      <ol className="p-reasoning">
        {result.reasoning.map((line, i) => (
          <li key={i}>{line}</li>
        ))}
      </ol>
      <p>
        ⑤ 读出：
        {result.readData ? (
          <>
            数据位（位置 3、5、6、7）= <strong>{result.readData.join(' ')}</strong>
            ，与原输入{result.readData.join('') === data.join('') ? '一致 ✓' : '不一致 ✗'}
          </>
        ) : (
          <strong>拒绝读取，请求重发。</strong>
        )}
      </p>
    </section>
  );
}

export function ReferencePage() {
  const data: Bit[] = [1, 0, 1, 1];
  const encoded7 = encode('hamming74', data);

  return (
    <div className="print-page">
      <h1>汉明码参考页（含每步参与的位）</h1>

      <section className="p-case">
        <h2>0. 位置表与分组覆盖</h2>
        <table className="p-table">
          <thead>
            <tr>
              <th>校验位</th>
              <th>覆盖的位置</th>
              <th>取值规则（偶校验）</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <td>P1（位置 1）</td>
              <td>{PARITY_GROUPS[1].join('、')}</td>
              <td>P1 = b3 ⊕ b5 ⊕ b7</td>
            </tr>
            <tr>
              <td>P2（位置 2）</td>
              <td>{PARITY_GROUPS[2].join('、')}</td>
              <td>P2 = b3 ⊕ b6 ⊕ b7</td>
            </tr>
            <tr>
              <td>P4（位置 4）</td>
              <td>{PARITY_GROUPS[4].join('、')}</td>
              <td>P4 = b5 ⊕ b6 ⊕ b7</td>
            </tr>
            <tr>
              <td>P0（位置 8，仅 8,4）</td>
              <td>1、2、3、4、5、6、7、8</td>
              <td>P0 = b1 ⊕ … ⊕ b7</td>
            </tr>
          </tbody>
        </table>
        <p>
          以数据 {data.join(' ')} 为例，(7,4) 码字 ={' '}
          <strong>{orderedBits(encoded7, 'hamming74').join(' ')}</strong>
          ，数据位在位置 3、5、6、7，即 D1–D4 = {extractData(encoded7).join(' ')}。
        </p>
      </section>

      <WorkedCase title="1. 无错原样抄写" scheme="hamming74" data={data} flips={[]} />
      <WorkedCase title="2. 一位错：数据位 5 翻转（可定位、可修正）" scheme="hamming74" data={data} flips={[5]} />
      <WorkedCase title="3. 一位错：校验位 2 自己翻转" scheme="hamming74" data={data} flips={[2]} />
      <WorkedCase
        title="4. 两位错碰巧指向另一个位置：翻 3 和 5，症候却指向 6"
        scheme="hamming74"
        data={data}
        flips={[3, 5]}
      />
      <WorkedCase
        title="5. 同样翻 3 和 5，加上总校验位后（SECDED 拦住误修正）"
        scheme="secded84"
        data={data}
        flips={[3, 5]}
      />
      <WorkedCase
        title="6. 总校验位 P0 自身变掉：分组检查全过、只有 P0 没过"
        scheme="secded84"
        data={data}
        flips={[8]}
      />
    </div>
  );
}
