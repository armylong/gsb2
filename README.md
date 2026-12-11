# 舞美灯位清单解析器（slm）

一个流式的 Node 现场布局文本解析器：从连续输入（文件或任意切分的字节块）中
产出场景、灯位、引用关系与具体诊断。面向数十万级灯位记录与长说明，额外内存
控制在 128 MB 以内。

## 输入格式

```
# 注释行（整行 # 开头）

scenario 主舞台
fixture P1 pos=0,0 aim=1,2 ch=11
fixture P2 pos=12,4 ch=12 note: 前区面光
ref 面光 -> P1
ref L1 -> P2
ref L2 -> L1
fixture P3 note:
  第三排支架
  需要复核高度
endnote
ref 支架 -> P3
end

scenario 侧舞台
fixture S1 pos=3,1
ref 侧光 -> S1
end
```

- `scenario <名称>` 开始一个场景，`end` 结束。未收尾的场景在文件结束处报错。
- `fixture <灯位ID> [字段...]`：`pos=`、`aim=`（`x,y` 或 `x,y,z`）、`ch=`、
  `note:`（行内说明或下一行起的多行块，`endnote` 结束）。
- `ref <别名> [->|=>] <目标>`：目标可以是灯位 ID 或另一个别名。
- 名称中可用反斜杠转义空格：`A\ B`。
- 行尾 `#` 之后为注释；空行忽略；支持 UTF-8 BOM 与 CRLF。

## 语义与保证

1. **引用前向**：同一场景段内，别名可引用后文才出现的灯位或别名；解析结束标识
   `end` 时统一结算。
2. **别名追踪**：`resolve()` 沿声明链返回最终灯位；有环或缺目标时返回带位置
   的失败信息。
3. **完整性**：只有「已收尾且所有引用都解析成功」的场景进入可执行列表；它在读到
   `end` 的瞬间即可见（流式回调 `onScenarioComplete`）。未完整场景不会出现在可执行
   列表，但各场景的诊断仍可独立核对。
4. **只追加、不回改**：一个场景完成后指纹即冻结；后续输入只可能补旧引用，绝不
   修改已完成场景的内容。同名的重复场景段会报错且其内容被忽略，不会并入先出现者。
5. **具体位置**：缺引用、成环、重名都给出 `场景:行:列`（列按 Unicode 码点计），
   并携带相关的前置位置或规范化环路路径。
6. **分块一致**：整份导入与任意切分的分块导入结果完全一致，包括在多字节字符中间
   切开的情形。

## 快速开始

```js
const { parse } = require('./src/index');

const index = parse(`
scenario 主舞台
fixture P1 pos=0,0
ref 面光 -> P1
end`);

console.log(index.completeScenarios);        // [{ name, fingerprint, ... }]
console.log(index.scenario('主舞台').fixtures); // 灯位列表
console.log(index.resolve('面光').fixture);    // 'P1'
console.log(index.report());                  // [{ location, code, message }, ...]
```

流式用法：

```js
const { LayoutIndex, LayoutParser } = require('./src/index');
const index = new LayoutIndex(new LayoutParser({
  onScenarioComplete: (s) => console.log('可执行:', s.name, s.fingerprint),
}));
index.feed(chunk1); index.feed(chunk2); /* ...任意切分... */ index.finish();
```

## 诊断码

| 码 | 含义 |
| --- | --- |
| `E_UNKNOWN_KIND` | 未知行首或未知字段 |
| `E_MALFORMED` | 结构不完整（缺名称、场景外指令等） |
| `E_SCOPE_REDEFINED` | 场景名重复声明（报出首个位置） |
| `E_DUP_FIXTURE` / `E_DUP_ALIAS` | 灯位/别名重复声明（报出双方位置） |
| `E_ALIAS_COLLIDES` | 别名与灯位 ID 重名 |
| `E_DUP_FIELD` | 同一灯位字段重复 |
| `E_VALUE` | 字段取值非法 |
| `E_MISSING_REF` | 引用目标未定义 |
| `E_CYCLE` | 别名成环（给出 `a -> b -> ... -> a`） |
| `E_UNCLOSED_SCENARIO` | 场景缺 `end` |
| `E_UNTERMINATED_NOTE` | 说明块缺 `endnote` |

## 命令行

```
node bin/slm.js --check 清单.txt        # 有未完整场景则 exit 1
node bin/slm.js --json 清单.txt         # 完整 JSON
node bin/slm.js --stats 清单.txt        # 内存统计
node bin/slm.js --chunk 1 清单.txt      # 按 1 字节切块导入（验证一致性）
```

## 大清单与核验

```bash
node bench/generate.js --fixtures 500000 --scenarios 1000 \
  --out tmp/large-manifest.txt          # 生成可复现清单（seed 固定）
node --expose-gc bench/bench.js tmp/large-manifest.txt   # 计时与内存
```

生成器固定种子的线性同余序列，输出 500,000 灯位、约 200,000 引用、五万余条
多行说明，并在末尾布置缺引用、成环、重名、未收尾等失败场景。`bench.js` 报告
分块数、耗时、吞吐量、峰值/常驻额外内存、诊断计数与清单 SHA-256，便于复现。

参见 [docs/benchmark.md](docs/benchmark.md) 获取实测数字。

## 内存设计

- 记录表存放在**分段定长**的 TypedArray 中（每个字段一列），而非每条记录一个
  JS 对象；分块追加、永不复制扩容。
- 所有名称（灯位 ID、别名、目标）以**规范化字节**存放在同一个分段字节 arena，
  每个名称只存一份；哈希表直接对原始字节比对。
- 说明只保留 64 位签名（默认不保留原文），且用稀疏映射，不给每条灯位增加列。
- 诊断按场景归属，每个场景有独立的位置与环形路径。

## 测试

```bash
npm test
```

覆盖：结构解析、前向引用、别名链/环、完整性时序、重复与缺引用定位、BOM/CRLF、
逐字节切分与随机切分的一致性、大链与长环的栈安全。
