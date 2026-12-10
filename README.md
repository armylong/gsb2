# psq —— 本地实验照片序列格式（Go）

一个纯标准库实现的**本地照片序列容器格式 + 库 + 命令行工具**。它解决的核心问题是：
一批实验拍摄还没结束、工程师先看了其中几张；等设备把缺失文件补齐后，**已经能看的照片编号和内容必须原样不动**；遇到半张照片、重发同一张、带未来说明字段的输入时，进程不能崩，且坏数据要能定位到“哪次拍摄、哪个文件的哪个字节范围”，同一进程还要能继续打开下一份健康文件。

- 模块名：`photoseries`，Go 1.23+，**零第三方依赖**
- 容器扩展名：`.psq`（Photo Sequence），小端二进制、分块帧 + 每块 CRC-32 + 每照片 SHA-256
- 关键不变量：记录只有在 `RecordEnd` 完整到达并校验通过后才可见；序号是记录内显式字段，归档只追加、不改写已有记录

## 快速开始

```bash
go build -o tmp/bin/psq ./cmd/psq

# 1) 生成一组小型对抗样例（半张/坏CRC/未知字段/坏魔数/重发/坏文件后的健康文件）
go run ./cmd/genfixtures --out testdata/cases

# 2) 扫描整个样例目录：逐文件报告拍摄ID、记录、带字节范围的诊断，坏文件不中断
./tmp/bin/psq scan --dir testdata/cases        # 加 --json 输出机器可读报告

# 3) 从设备清单摄入一批照片（也可以用 --dir 直接吃 00001.jpg 这类编号文件）
./tmp/bin/psq ingest --archive shoot.psq --manifest input/manifest.json --json
./tmp/bin/psq ingest --archive shoot.psq --dir captures/ --seqs 1-6

# 4) 浏览 / 查某一张 / 导出原始字节
./tmp/bin/psq list   --archive shoot.psq
./tmp/bin/psq list   --archive shoot.psq --json
./tmp/bin/psq get    --archive shoot.psq --seq 7 --out 000007.bin
./tmp/bin/psq get    --collection ./cases --shoot SHOOT-A-001 --seq 2 --stdout > a2.photo
./tmp/bin/psq export --archive shoot.psq --out out/            # 按序号升序，文件名确定性
./tmp/bin/psq export --archive shoot.psq --out early/ --seqs 1-6

# 5) 中间三张的有界内存预览（流式，1 MiB 缓冲，报告子进程峰值 RSS）
./tmp/bin/psq preview --archive long.psq --middle 3 --out preview/ --json

# 6) 全量结构 + 哈希校验
./tmp/bin/psq verify --archive shoot.psq --json
```

`psq scan` / `verify` / `ingest` 在发现结构错误但仍处理完所有输入时返回退出码 `2`（用法错误 `1`，成功 `0`），便于脚本判断；**退出码 2 不代表中途放弃**。

## 五条要求是怎么落地的

1. **保存单张和成批、查某次拍摄的一张、顺序浏览、导出原始字节**
   - 库：`psq.Store.Add`（单张）、`psq.IngestManifest` / `psq.IngestDirectory`（成批）；
     `psq.Archive.Records/RecordBySeq/ExportTo/ExportDir`；跨拍摄目录用 `psq.Collection.Photo/ExportPhoto(shootID, seq)`。
   - CLI：`add`、`ingest`、`list`、`get`、`export`、`get --collection --shoot`。
   - 导出的是**未经转码的原始 payload**，导出时逐块验 CRC、逐记录验 SHA-256。

2. **边接收边看的编号 == 补齐后整包编号；多次导出顺序与结果相同**
   - 编号来自记录里显式保存的 `Seq`（设备序号/清单序号/文件名前缀），读取时一律按 `(Seq, Offset)` 排序；
   - 归档是只追加结构，早期记录的偏移和字节永不改变（测试断言偏移不变、导出哈希不变）；
   - 导出文件名 `%06d-<photo_id><ext>` 与 `export-manifest.json` 全部确定性编码（无时间戳/随机数），同选择两次导出 `diff -r` 一致；
   - `internal/psq/psq_test.go::TestStagedReceivingStableNumberingAndExport` 在**同一个不断增长的归档**上模拟“先看 1-3 → 补齐 4-6 → 重发”，完整断言该不变量。

3. **半张、重发、未知说明区分处理；完整照片不因后续问题丢失**
   - 半张（截断帧/缺 `RecordEnd`）：扫描器产出 `truncated_record` 诊断，带拍摄 ID、序号、PhotoID 与 `[start,end)` 范围，该记录不占编号，之前已提交记录照常列出/导出；
   - 重发：摄入前按 `PhotoID` / `Seq` / payload `SHA-256` 三级去重，返回 `duplicate` + 原因（`photo_id|seq|content`），不追加、不改旧记录；同身份不同字节返回 `ErrConflict` 并作为单条失败记录；扫描已存在文件时还会报 `duplicate_record` 警告；
   - 未知说明：注解是开放的字符串 KV，已知键（caption/camera/…）与未知键（如 `实验条件`、`x-future-tag`）都原样保存在记录里，未知键另出 `unknown_annotation` 信息诊断；格式层面的未知块类型在 CRC 有效时跳过并报 `unknown_block_type`，前向兼容。

4. **无效数据定位到拍摄/文件范围，同进程继续打开下一份健康文件**
   - 所有诊断都是结构化 `Diagnostic{code,severity,file,shoot_id,record_seq,photo_id,offset_start,offset_end,message}`；
   - `psq.ScanDirectory` / `psq.ScanPaths` 逐文件扫描、永不因单文件损坏中断；`psq.Collection` 在同一进程里打开目录，坏文件进诊断，健康拍摄仍可查询导出；
   - 自带 `testdata/cases/` 七份确定性样例（由 `cmd/genfixtures` 生成）：`02-half-photo.psq`（半张）、`03-bad-crc.psq`（坏 CRC，邻接记录存活）、`04-unknown-fields.psq`、`05-bad-magic.psq`、`07-resend.psq`，以及夹在坏文件之间的 `06-next-healthy.psq`。
   - 扫描器对任意字节输入不 panic：2000 组固定随机畸形用例 + `FuzzScan`（曾连续跑 136 万次执行无崩溃）。

5. **>3 GB 拍摄的中间三张预览 ≤ 96 MB；交付可重现长拍摄输入**
   - 格式带偏移索引：`OpenArchive` 只建元数据索引，预览用 `Record.StartOffset/EndOffset` 经 `io.SectionReader` 随机定位，payload 以固定 **1 MiB 可复用缓冲**流式拷贝/校验，绝不整图读入；
   - `psq preview --json` 输出 `peak_rss_bytes`（`getrusage` 高水位，Darwin 按字节、Linux 按 KiB 换算）；
   - 自动化回归 `TestLongShootPreviewMemoryBudget`：构造逻辑 **3.13 GiB 的稀疏 PSQ**（200×16 MiB，洞区为零且 CRC/哈希合法），`go build` 出真实 `cmd/psq` 子进程预览中间三张，断言峰值 RSS ≤ 96 MiB（本机实测约 **13 MiB**）；
   - 可重现长拍摄输入生成器 `cmd/genlong`（库 `internal/genlong`）：固定 seed/数量/单张大小，确定性 xorshift 图案 + 每张 64 KiB 种子图案，同参数两次生成的文件与 `manifest.json` 逐字节相同（有测试）。默认档 **25 张 × 128 MiB = 3200 MiB（3.125 GiB）**；
   - 端到端脚本 `scripts/longshot.sh` 跑完整剧情并校验全部数字与内存预算（可用 `PSQ_WORK` 指到空间充足的盘）。

## 目录结构

```
cmd/psq/main.go          命令行（new/add/ingest/list/get/export/preview/scan/verify）
cmd/genlong/main.go      可重现长拍摄输入生成器
cmd/genfixtures/main.go  对抗样例生成器（写 testdata/cases）
internal/psq/            格式与引擎：wire.go 帧/TLV/注解，scan.go 状态机/诊断/目录扫描/
                         流式抽取，writer.go 追加编码，store.go 归档与去重，
                         collection.go 跨拍摄集合，ingest.go 清单/目录摄入，rusage_*.go
internal/genlong/         确定性长输入生成逻辑 + 复现测试
scripts/longshot.sh       >3GiB 端到端 + 96MiB 校验（证据脚本）
scripts/verify.sh         gofmt + vet + go test + 重生成样例 + longshot
docs/FORMAT.md           线格式规范
testdata/cases/           提交的小型对抗样例（可由 genfixtures 重建）
```

## 验证

```bash
make test        # 全部单元测试（含 3.13GiB 稀疏档内存预算子进程测试，约 5 秒）
make fuzz        # FuzzScan 30s
make fixtures    # 重建 testdata/cases
make longshot    # 真实 3.125GiB 长拍摄端到端（建议 PSQ_WORK 指到空闲盘）
bash scripts/verify.sh          # 快速自查：fmt/vet/test/样例重建
RUN_LONG=1 bash scripts/verify.sh   # 额外跑 3GB 长拍端到端
```

本次交付的实际运行证据见 `docs/VERIFICATION.md`（含真实长拍 13.3 MiB RSS、
136 万次 fuzz、race 与全部测试结果）。

## 库用法摘要

```go
st, _ := psq.CreateStore("shoot.psq", "SHOOT-001", time.Now().UTC(), "")
defer st.Close()
out, err := st.Add(psq.PhotoInput{Reader: strings.NewReader(raw)}, psq.AddOptions{
    Seq: 1, PhotoID: "IMG_0001", ContentType: "image/jpeg",
    Annotations: []psq.KV{{Key: "实验条件", Value: "..."}}, // 未知键也保留
})
// out.Status == "added" | "duplicate"（Reason: photo_id|seq|content）

a, _ := psq.OpenArchive("shoot.psq")
defer a.Close()
rep, _ := a.PreviewMiddle(3, "./preview") // 有界内存；rep 含选中序号/字节数/哈希
```

## 设计取舍

- **不做图像解码/缩略图**：题目要求导出原始字节，照片 payload 对格式完全不透明（实验仪器原始帧、JPEG、PNG 都可以）；“预览”定义为按索引定位中间三张并以有界缓冲流式取出/校验，内存上界由帧块大小固定保证。
- **每记录提交点是 RecordEnd**：因此写入中途崩溃只留下一条扫描器可见的“半张”诊断，不会出现占用编号的半成品。
- **只追加 + 显式序号**：不做原地修改、不做压缩重写，换来“已可见编号永不漂移”和崩溃可恢复；归档末尾的截断记录可在文件补齐后被重新完整摄入为新文件/新归档。
