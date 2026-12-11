# harborlevel — 港池水位记录流接收解析器

面向多水位站共用一条记录流的流式解析器。核心目标：**水尺被更换或站点
停电换设备后，站号不变但零点会变——解析器必须把"设备身份 / 水尺纪元 /
零点确认"区分开，杜绝缺行后沿用别的水尺零点、把曲线抹平滑的问题。**

## 它保证什么

1. **记录表达完整**：站号、设备单元、水尺、时间、读数、设备更换、零点
   确认、自由文本维护说明。维护说明可任意换行、可包含长得像记录边界的
   字样，帧定界只认长度前缀与 CRC。
2. **分段无关的确定性**：多站交错、任意字节分段传输，完整记录的原文、
   字节范围、站号、水位与本地时间解释完全一致。同站号的不同设备各自
   独立，读数永不互相补齐。
3. **零点确认前只给原读数**：`level` 在该水尺零点确认前为 `null`，只
   输出可独立核对的原始读数。晚到的维护说明永远不改状态；确认只影响
   之后的输出，不回填历史。
4. **缺损有位置、不扩散**：截断、CRC 错、不可能的更换、身份冲突等都
   产出带字节范围的错误事件；之前的有效读数保留，之后能确认的站点继续
   输出，解析不因单帧错误中止。
5. **有界内存**：不缓存历史记录，内存只随"设备数 × 每设备水尺纪元数"
   增长，与记录总量无关；大维护说明按块流过、只算 CRC。

## 目录

```
hbl/                 解析库（无第三方依赖）
  framing.go         字节流读取、帧定界、CRC、重同步
  record.go          字段/时间/定点十进制、错误类型
  parser.go          流式 Parser 与事件结构
  dispatch.go        设备/水尺/零点状态机
  writer.go          帧写入器（含大 NOTE 流式写）
  raw.go             按字节范围回读原文、Drain
cmd/hblrecv          接收端：流 -> JSON Lines
cmd/hbldemo          演示流生成器（复现缺行/换尺/晚到确认/坏更换）
docs/PROTOCOL.md     HBL/1 帧协议与状态机规范
```

## 快速开始

```sh
# 演示流直接进接收端
go run ./cmd/hbldemo | go run ./cmd/hblrecv

# 退出码：0=无错误；3=流中有缺损帧（已全部带位置上报，数据未丢）；1/2=致命/用法错误
```

输出示例（节选）：

```json
{"kind":"READING","from":0,"to":119,"station":"S1","unit":"U1","gauge":"G1",
 "time":"2026-12-12T00:00:00+08:00","reading":"3.00","level_valid":false,"provisional":true}
{"kind":"ERROR","from":1001,"to":1098,"error_code":"GAUGE_MISMATCH",
 "error_msg":"通告旧尺 G9 与当前水尺 G1 不符"}
{"kind":"READING",...,"unit":"U4","gauge":"G2","reading":"2.95","level":"3.30","level_valid":true}
```

注意最后两条：旧设备 `U1` 的迟到读数始终 `level_valid:false`，不会被新
设备 `U4` 的零点污染；`U4` 的读数只有在其水尺零点确认后才出现 `level`。

## 作为库使用

```go
p := hbl.NewParser(r) // r 可以是网络连接、管道、文件，逐字节到达即可
for {
    ev, err := p.Next()
    if err == io.EOF { break }
    if err != nil { /* 致命错误 */ }
    switch ev.Kind {
    case hbl.EventReading:
        if ev.LevelValid { /* ev.Level 已含确认零点 */ }
        // ev.Range 是该帧在输入流中的精确字节范围，ev.Raw 是帧原文
    case hbl.EventError:
        // ev.Err.Code + ev.Err.Range 定位缺损，解析会继续
    }
}
```

大维护说明默认不整体进入事件内存；需要原文时把输入同时落盘，再用
`hbl.RawFrame(file, ev.Range)` 按范围回读。

## 关键设计

| 机制 | 作用 |
|------|------|
| `station / unit / gauge` 三层标识 | 站号是位置，unit 是设备身份，gauge 是水尺纪元；换机不换站号也能区分 |
| 长度前缀 + CRC32 定界 | 维护说明中的伪造边界、换行不会误切帧；截断/篡改可定位 |
| 零点确认作为唯一权威事件 | 只有 DATUM_CONFIRM 能改变水位解释，且只向后生效 |
| 临时水尺纪元 + 追认 | 读数先于更换通告到达时先标记 provisional，不臆造零点 |
| 退役水尺编号不可复用 | 防止零点归属混淆（DUP_EPOCH） |
| 定点十进制 | 读数/零点/水位保留十进制原文，整数运算避免浮点误差 |
| 有界缓冲 + 分块流式 | 三千站、80MB 流、16MB 说明下额外内存远低于 32MB |

详见 [docs/PROTOCOL.md](docs/PROTOCOL.md)。

## 测试

```sh
go test ./...                 # 单元 + 语义 + 边界
go test -race ./...           # 竞态（含管道流式场景）
go test -run TestStress ./... # 三千站 / 80MB / 16MB NOTE 压力与内存
```
