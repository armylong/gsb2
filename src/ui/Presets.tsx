import type { LabController } from '../hooks/useLab.js';

interface Props {
  lab: LabController;
}

/** 自带练习：用实体 code 驱动，和真人按键走完全一样的路径 */
export function Presets({ lab }: Props) {
  const run = (steps: Array<[string, boolean] | 'backspace'>) => {
    steps.forEach((step, i) => {
      window.setTimeout(() => {
        if (step === 'backspace') lab.pressBackspace();
        else lab.pressKey(step[0], step[1]);
      }, i * 220);
    });
  };

  const presets: { name: string; desc: string; run: () => void }[] = [
    {
      name: '练习 1 · 重音取消',
      desc: '尖重音 → 退格取消 → 再正常打 a；波浪重音 → 退格取消。正文不应出现残留重音。',
      run: () =>
        run([
          ['Quote', false], // acute 等待
          'backspace', // 取消
          ['KeyA', false], // 普通 a
          ['Backquote', false], // tilde 等待
          'backspace', // 取消
          ['KeyN', false], // 普通 n
        ]),
    },
    {
      name: '练习 2 · 连续换挡',
      desc: '连续使用 Shift：换挡字母、换挡重音键，以及换挡状态下的组合（~ + N → Ñ）。',
      run: () =>
        run([
          ['KeyA', true], // A
          ['KeyB', true], // B
          ['Semicolon', true], // 布局 A：Semicolon 换挡 = acute 重音，进入等待
          ['KeyE', false], // é
          ['Backquote', false], // tilde 等待
          ['KeyN', true], // 换挡组合 Ñ
        ]),
    },
    {
      name: '练习 3 · 三种重音结局',
      desc: '同一种尖重音的三种下场：组合成功（´+a→á）、空格成单独符号（´）、无组合按原序输出（´s）。',
      run: () =>
        run([
          ['Quote', false],
          ['KeyA', false], // á
          ['Space', false],
          ['Quote', false],
          ['Space', false], // ´
          ['Quote', false],
          ['KeyS', false], // ´s
        ]),
    },
    {
      name: '练习 4 · 选区替换与撤销',
      desc: '打出 cat 后请手动选中 “at”，再打 ´+o 替换成 có，然后点撤销，被替换的字和选区会一起回来。',
      run: () => run([['KeyC', false], ['KeyA', false], ['KeyT', false]]),
    },
  ];

  return (
    <section className="panel">
      <div className="panel-head">
        <h2>自带练习</h2>
      </div>
      <div className="preset-grid">
        {presets.map((p) => (
          <button type="button" className="preset-card" key={p.name} onClick={p.run}>
            <span className="preset-name">{p.name}</span>
            <span className="preset-desc">{p.desc}</span>
          </button>
        ))}
      </div>
      <p className="save-hint">
        也可以直接在练习框里用系统中文输入法打字，或从别处粘贴文本——这两类输入走旁路，不触发虚拟重音规则。
      </p>
    </section>
  );
}
