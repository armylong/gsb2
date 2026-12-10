# streampull

C++17 流式 XML/HTML 片段解析与路径抽取库。面向几十 MB 级文档的边传输边解析场景：
任意位置切分输入、内存占用有界、无第三方依赖。

## 特性

- **真正的增量状态机**：按任意字节边界喂入分片（包括正好切开标签名、属性值、
  实体编码或 `-->` / `]]>` / `?>` 闭合定界符），归并后的事件流与整段喂入完全一致。
- **完整词法处理**
  - 元素起止、属性集合（含 HTML 无引号值、布尔属性、单/双引号嵌套）
  - 文本、注释、CDATA（CDATA 内部文本原样输出，实体不解码）
  - 处理指令 `<?…?>`、声明 `<!DOCTYPE …>`（内部子集按括号深度跳过）
  - 命名实体（246 个 HTML/XML 实体，二分查找）与十进制/十六进制数值实体，
    输出为合法 UTF-8；非法码位与代理区替换为 U+FFFD
- **双模式**：XML 严格模式（标签必须匹配、属性必须加引号、注释禁含 `--`、
  未知实体报错）；HTML 宽松模式（void 元素自动闭合、标签名小写归一、
  错配自动收口、游离 `&`/`<` 当文本）。
- **有界资源**（全部可配，超限即结构化报错）：保留缓冲、嵌套深度、单元素属性数、
  属性值长度、token 长度、实体总数、解码输出总量、抽取子树大小。
  DOCTYPE 内部实体不展开，从根上消除 billion-laughs 类实体膨胀攻击。
- **精确报错**：错误码 + 全局字节偏移 + 行列（1 起，按字节计），且报错位置
  与分片方式无关。
- **路径抽取**：`/a/b/c` 形式的元素路径（支持 `*` 通配段），命中路径才构建
  子树 DOM；未命中区域每事件仅一次整数比较，几乎零开销。支持回调流式消费，
  不在内存中堆积结果。

## 快速上手

```cpp
#include "streampull/parser.hpp"
#include "streampull/extractor.hpp"
using namespace streampull;

PathExtractor extractor;
std::string err;
extractor.addPath("/catalog/book/title", err);

StreamingParser parser(extractor);          // 默认 XML 严格模式
while (auto chunk = networkRead())          // 任意大小，哪怕 1 字节
    if (!parser.feed(chunk)) break;         // 出错，见 parser.error()
parser.finish();

for (auto& node : extractor.takeResults())
    process(serialize(*node));              // 还原为 XML 文本
```

直接用 SAX 接口：

```cpp
class MyHandler : public ParseHandler {
    void onStartElement(std::string_view name,
                        const std::vector<Attribute>& attrs) override;
    void onText(std::string_view text) override;   // 可能分多次回调，需自行拼接
    void onCData(std::string_view raw) override;   // 原样，不解实体
    /* onEndElement / onComment / onProcessingInstruction / onDeclaration */
};
MyHandler h;
StreamingParser p(h, Limits{.maxDepth = 32}, /*htmlMode=*/false);
```

## 分片透明性的实现原理

解析器只维护一个保留缓冲与一个状态机。每次 `feed()` 后：

1. 能完整解析的 token 立即消费并以 `string_view` 零拷贝回调；
2. 任何尚未闭合的 token（名字读到一半、实体等 `;`、注释等 `-->`、
   多字节 UTF-8 尾部不完整……）整体留在缓冲前部，状态机停在对应状态；
3. 下一片拼入后从同一状态继续，因此 token 的归属与切点无关。

大段文本/注释/CDATA 按块吐出（仅为闭合定界符保留至多 2~3 字节尾巴），
内存不随文档体积增长；只有标签名、属性值、PI/声明体这类小 token 有界累积。

## 构建与测试

```sh
cmake -S . -B build
cmake --build build
ctest --test-dir build

# 带 AddressSanitizer + UBSan
cmake -S . -B build-asan -DSTREAMPULL_SANITIZE=ON
cmake --build build-asan
./build-asan/tests/streampull_tests

# 压力测试（参数 = 文档大小 MB，默认 40）
./build/tests/stress_test 40
```

测试覆盖：实体/CDATA/注释/PI/属性的全部切分位置（1..N 字节逐档 + 随机切分
200 轮事件等价性）、各类限制触发、错误码与行列位置、路径抽取与序列化往返、
大文档内存有界性、2000 组畸形输入模糊测试、实体膨胀防御。

## 目录

```
include/streampull/   公共头：parser.hpp / extractor.hpp / entities.hpp
src/                  状态机、抽取器、实体表（entities.cpp 由工具生成）
tools/gen_entities.py 实体表生成器
tests/                单元测试 + 压力/模糊测试
```

## 已知边界

- 不支持 DTD 内部实体展开与校验（DOCTYPE 体整体跳过并上报事件）；
- 路径语言只含元素名与 `*`，不含谓词、属性轴、`//` 后代轴；
- 命名空间不做特殊处理，前缀视为名字的一部分。
