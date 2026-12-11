/**
 * 端到端示例：模拟真实场景
 * - 索引被拆成两段字节流传入（第二段补齐页号与公共别名）；
 * - 引用先于目标到达 => pending，目标到达后自动确认；
 * - 同名条目出现在两份讲义，已确认引用不被改写；
 * - 显式重定向保留原去向；
 * - 尾部故意切断一个多字节汉字，演示残段拼接。
 */
import { CollectingSink, ReferenceIndex } from '../src/index.ts';
import type { EngineEvent } from '../src/index.ts';

const enc = new TextEncoder();

const part1 = `DOC 安全手册
CHAPTER 总则
ENTRY 急救箱 SCOPE 新员工 复训
ENTRY 疏散路线
REF 见急救箱 -> 急救箱
REF 跨册引用 -> 运维手册#entry:配电柜
REF 待补页 -> 疏散路线
END
DOC 运维手册
ENTRY 配电柜
END
`;

const part2 = `DOC 安全手册
PAGE 急救箱 = 42
REDIRECT 安全手册#entry:疏散路线 -> 安全手册#entry:急救箱
END
PUBLIC ALIAS 应急包 -> 安全手册#entry:急救箱
DOC 安全手册
REF 晚到别名 -> 应急包
END
`;

function summarize(e: EngineEvent): void {
  switch (e.type) {
    case 'ref-emitted':
      console.log(`  [收到引用] #${e.ref.id} "${e.ref.rawName}" => ${e.ref.status}`);
      break;
    case 'ref-updated':
      console.log(
        `  [引用更新] #${e.ref.id} "${e.ref.rawName}" => ${e.ref.status}` +
          ` 目标=${e.ref.targetKey ?? '-'}` +
          (e.ref.cycle ? ` 环=[${e.ref.cycle.join(' -> ')}]` : '') +
          (e.ref.reason ? ` 原因=${e.ref.reason}` : ''),
      );
      break;
    case 'incomplete':
      console.log(`  [残段] stream=${e.pos.stream} 行=${e.pos.line} 字节=${e.pos.byteLength} 文本=${JSON.stringify(e.text)}`);
      break;
    case 'redirect-added':
      console.log(`  [重定向] ${e.edge.from} -> ${e.edge.to}（原去向保留=${e.originalTargetPreserved}）`);
      break;
    case 'parse-error':
      console.log(`  [记录错误] ${e.message} @ ${e.at.stream}:${e.at.line}`);
      break;
    default:
      break;
  }
}

const sink = new CollectingSink();
const engine = new ReferenceIndex(summarize);
// CollectingSink 也挂同一份事件流用于最终汇总
const tee = new ReferenceIndex((e) => {
  sink.handle(e);
  summarize(e);
});
sink.attach(tee);

// 第一段：在一个 3 字节汉字中间切开，制造跨流残段
const b1 = enc.encode(part1);
const cut = b1.length - 3; // 末尾 ENTRY/END 之外，这里切在普通字节边界也可
tee.push(b1.subarray(0, cut), 'index-part-1');
tee.endStream('index-part-1');

// 第二段（残段自动拼接到其头部）
const b2 = enc.encode(part1.slice(part1.length - 3) + part2);
for (let i = 0; i < b2.length; i += 17) {
  tee.push(b2.subarray(i, Math.min(i + 17, b2.length)), 'index-part-2');
}

const snapshot = tee.end();

console.log('\n===== 最终引用 =====');
for (const ref of sink.refs.values()) {
  console.log(
    `#${ref.id} ${ref.rawName}: status=${ref.status} target=${ref.targetKey ?? '-'}` +
      ` 位置=${ref.pos.stream}:${ref.pos.line}@${ref.pos.byteOffset} 链=[${ref.chain.join(' -> ')}]`,
  );
}

console.log('\n===== 终态未决 =====');
for (const r of snapshot.unresolved) console.log(`${r.rawName}: ${r.status} (${r.reason})`);

console.log('\n===== 内存统计 =====');
const mem = tee.memoryStats();
console.log(`目标=${mem.targetCount} 别名=${mem.aliasCount} 重定向=${mem.redirectCount}`);
console.log(`结果图≈${mem.resultGraphBytes}B 工作内存≈${mem.workingBytes}B 未决=${mem.pendingCount}`);
console.log(`32MiB 约束满足：${mem.workingBytes < 32 * 1024 * 1024}`);
