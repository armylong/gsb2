'use strict';

// Deterministic generator for the large-manifest acceptance run.
//
// Produces a manifest with:
//   * F fixtures across S scenarios (default 500,000 / 1,000)
//   * dense alias cross-references (every alias points at another alias or a
//     fixture, chains several deep, with forward references mixed in)
//   * long multi-line notes on a fraction of fixtures
//   * a controlled tail of deliberate failures: missing refs, cycles and
//     duplicate ids spread over scenarios, each scenario independently
//     checkable.
//
// Everything derives from a seeded LCG so the exact bytes are reproducible.

const fs = require('fs');
const path = require('path');

function lcg(seed) {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 0x100000000;
  };
}

const ID_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz0123456789';
const CN = ['东', '西', '南', '北', '前', '后', '左', '右', '中', '上', '下', '主', '侧', '顶', '地'];

function makeId(n) {
  let x = n;
  let out = '';
  do {
    out += ID_ALPHABET[x % ID_ALPHABET.length];
    x = Math.floor(x / ID_ALPHABET.length);
  } while (x > 0);
  return 'L' + out;
}

function generate(options = {}) {
  const fixtures = options.fixtures || 500000;
  const scenarios = options.scenarios || 1000;
  const seed = options.seed || 20261211;
  const noteEvery = options.noteEvery || 97; // ~1% of fixtures get a long note
  const aliasesPerFixture = options.aliasesPerFixture || 0.4;
  const forwardRatio = options.forwardRatio || 0.35;
  const failureScenarios = options.failureScenarios || 8;
  const rand = lcg(seed);

  const perScenario = Math.ceil(fixtures / scenarios);
  const out = [];
  const line = (s) => out.push(s);

  let fixtureCounter = 0;
  let aliasCounter = 0;
  const globalNames = [];

  for (let s = 0; s < scenarios; s++) {
    const broken = s >= scenarios - failureScenarios;
    const kind = broken ? s % failureScenarios : -1;
    line(`# 场景 ${s}`);
    line(`scenario ${CN[s % CN.length]}台${s}`);
    const count = s === scenarios - 1 ? fixtures - fixtureCounter : perScenario;

    const ids = [];
    for (let k = 0; k < count; k++) {
      const id = makeId(fixtureCounter++);
      ids.push(id);
      globalNames.push(id);
    }

    // Fixtures. A fraction of broken scenarios gets duplicate ids.
    for (let k = 0; k < count; k++) {
      let id = ids[k];
      if (kind === 5 && k === Math.floor(count / 2)) id = ids[0]; // duplicate
      const x = ((k * 13) % 1000) / 10;
      const y = ((k * 29) % 700) / 10;
      const ch = 1 + (k % 512);
      const ax = +(((x + 2) % 50).toFixed(1));
      const ay = +(((y + 1) % 40).toFixed(1));
      let l = `fixture ${id} pos=${x},${y} aim=${ax},${ay} ch=${ch}`;
      if (k > 0 && k % noteEvery === 0) {
        l += ' note:';
        line(l);
        const lines = 3 + (k % 7);
        for (let q = 0; q < lines; q++) {
          line(`  第${q + 1}行说明 灯 ${id} 位置 ${x}/${y}，需核对色温与吊装角度 中文多字节字符`);
        }
        line('endnote');
      } else if (k % 11 === 0) {
        line(l + ` note: 短说明 ${id} 前区`);
      } else {
        line(l);
      }
    }

    // Aliases: chain to an earlier alias or to a fixture, sometimes forward.
    const aliasCount = Math.floor(count * aliasesPerFixture);
    for (let a = 0; a < aliasCount; a++) {
      const name = `别名${aliasCounter++}`;
      let target;
      const r = rand();
      if (a > 8 && r < 0.5) {
        // Alias -> a previously declared alias (no self/forward alias loops
        // here; deliberate cycles live in the failure scenarios).
        target = `别名${aliasCounter - 2 - (a % 4)}`;
      } else if (r < forwardRatio) {
        // forward reference within the same section (declared later)
        const fwdIndex = Math.min(count - 1, a + 1 + (a % 50));
        target = ids[fwdIndex];
      } else {
        target = ids[a % ids.length];
      }
      if (kind === 1 && a === aliasCount - 1) target = '未定义目标';       // missing ref
      if (kind === 2 && a >= aliasCount - 3) {
        // a small 3-cycle among the last aliases
        const base = aliasCounter - (aliasCount - a);
        target = `别名${aliasCounter - 3 + ((a + 1) % 3)}`;                  // cycle
      }
      if (kind === 3 && a === 0) target = name;                            // self cycle
      line(`ref ${name} -> ${target}`);
    }

    if (kind === 4) {
      line('ref 坏引用 -> 不存在的灯');
    }
    if (kind === 6) {
      line('fixture 重复灯位 pos=1,1');
      line('fixture 重复灯位 pos=2,2'); // duplicate inside section
    }
    line('end');
  }

  // One scenario left unclosed at EOF to exercise the incomplete path.
  line('scenario 未收尾台');
  line('fixture TAIL pos=0,0');
  line('ref 尾巴 -> TAIL');

  const text = out.join('\n') + '\n';
  return { text, fixtures, scenarios: scenarios + 1, seed };
}

function main(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--fixtures') args.fixtures = Number(argv[++i]);
    else if (a === '--scenarios') args.scenarios = Number(argv[++i]);
    else if (a === '--seed') args.seed = Number(argv[++i]);
    else if (a === '--out') args.out = argv[++i];
  }
  const g = generate(args);
  const target = args.out || path.join('tmp', 'large-manifest.txt');
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, g.text);
  const size = Buffer.byteLength(g.text, 'utf8');
  process.stdout.write(JSON.stringify({
    out: target, bytes: size, mib: +(size / 1048576).toFixed(1), fixtures: g.fixtures, scenarios: g.scenarios, seed: g.seed,
  }) + '\n');
}

if (require.main === module) main(process.argv.slice(2));
module.exports = { generate };
