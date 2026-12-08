/**
 * 离线生成可辨认的中文语音样例（无需联网）。
 *
 * 依赖 macOS 自带：
 *   say       —— 语音合成（TTS），用 [[slnc N]] 插入 N 毫秒静音，制造可被检测的停顿
 *   afconvert —— 把 AIFF 转成 AAC(m4a, .aac 编码在 m4af 容器内)，浏览器 decodeAudioData 可解
 *
 * 产物：public/audio/*.m4a
 * 每个文件都是运行期才会被请求的「重资源」，首屏不会下载。
 */
import { spawnSync } from 'node:child_process';
import { mkdirSync, existsSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const outDir = join(here, '..', 'public', 'audio');
mkdirSync(outDir, { recursive: true });

// 三段展品讲解，句间插入 700~900ms 静音，保证「找停顿」有稳定可识别目标
const tracks = [
  {
    id: 'bronze',
    voice: 'Tingting',
    rate: 175,
    // 司母戊鼎（后母戊鼎）讲解
    text: [
      '欢迎来到青铜厅。',
      '[[slnc 800]]',
      '您面前的这件青铜器，名叫后母戊鼎，距今已有三千多年。',
      '[[slnc 900]]',
      '它重达八百多公斤，是目前已知最重的古代青铜礼器。',
      '[[slnc 700]]',
      '鼎身的纹饰，记录着商代人对天地与祖先的想象。',
      '[[slnc 850]]',
      '请您放慢脚步，仔细观察鼎耳上的神兽纹样。',
    ].join(''),
  },
  {
    id: 'porcelain',
    // 注：macOS 新版「增强语音」(Sandy/Grandpa 等) 的 say -o 文件输出存在缺陷
    // (生成 11ms 空文件)，传统语音 Tingting/Meijia/Sinji 可正常合成且支持 [[slnc]]。
    // 三个不同口音的声线本身也让样例更易辨认。
    voice: 'Meijia',
    rate: 170,
    // 青花瓷讲解
    text: [
      '现在我们走进瓷器厅。',
      '[[slnc 750]]',
      '这件青花瓷盘，烧制于明代永乐年间。',
      '[[slnc 900]]',
      '盘心绘着一朵盛开的莲花，寓意清净与吉祥。',
      '[[slnc 700]]',
      '青花的蓝色，来自一种叫做苏麻离青的进口钴料。',
      '[[slnc 850]]',
      '光照之下，釉面会泛起淡淡的铁锈斑痕。',
    ].join(''),
  },
  {
    id: 'papercut',
    voice: 'Sinji',
    rate: 165,
    // 粤语口音讲解
    text: [
      '最后嚟到民俗剪纸展区。',
      '[[slnc 800]]',
      '呢张红色剪纸，系出自陕北一位民间艺人嘅手。',
      '[[slnc 900]]',
      '画面上面系一只报晓嘅雄鸡，象征新嘅一日已经到嚟。',
      '[[slnc 700]]',
      '一张纸、一把铰剪，唔使打草稿，一气呵成。',
      '[[slnc 850]]',
      '剪纸贴喺窗上面，就系普通人家最朴素嘅美术馆。',
    ].join(''),
  },
];

function run(cmd, args) {
  const r = spawnSync(cmd, args, { encoding: 'utf8' });
  if (r.status !== 0) {
    throw new Error(`${cmd} ${args.join(' ')} 失败:\n${r.stderr || r.stdout}`);
  }
}

for (const t of tracks) {
  const aiff = join(outDir, `${t.id}.aiff`);
  const m4a = join(outDir, `${t.id}.m4a`);
  console.log(`▶ 合成 ${t.id}（voice=${t.voice}）…`);
  run('say', ['-v', t.voice, '-r', String(t.rate), '-o', aiff, t.text]);
  // AAC 64kbps 单声道，体积小且 decodeAudioData 兼容性好
  run('afconvert', [aiff, m4a, '-f', 'm4af', '-d', 'aac', '-b', '64000', '-c', '1']);
  run('rm', [aiff]);
  const kb = (statSync(m4a).size / 1024).toFixed(1);
  console.log(`  ✓ ${m4a}  (${kb} KiB)`);
}

if (!existsSync(join(outDir, 'bronze.m4a'))) {
  throw new Error('音频生成失败');
}
console.log('全部语音样例生成完成。');
