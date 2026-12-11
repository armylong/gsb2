# gsb2 — 剧场装台单本地库

`rigging` 是一个纯标准库的 Go 嵌入式库，管理剧场吊点(rigging point)按
舞台区 + 使用时段的认领、签收与撤销，替代原来的纸质装台单流程。

## 用法

```go
s, err := rigging.Open("/var/lib/rigging", nil) // 打开或新建
defer s.Close()

// 一次申请占两三个吊点: 要么同时确认, 要么全部留在原状态
rcpt, _ := s.Apply("装台单-2026-0117", []rigging.Position{
    {Zone: "主舞台", Point: "吊点-12", Start: loadIn, End: strike},
    {Zone: "主舞台", Point: "吊点-13", Start: loadIn, End: strike},
})
// rcpt.Status: Confirmed / Rejected(冲突原因在 rcpt.Reason)

// 换场: 指定撤销哪一张已确认申请; 重复撤销是安全的
s.Cancel("装台单-2026-0117")

// 原申请重送 / 事后翻旧账: 旧回执永远查得到
old, _ := s.Query("装台单-2026-0117")

// 上一班留下的查阅版本: 翻到最后一页也不会混进现班的内容
sn := s.Snapshot()
defer sn.Close()
page, next, _ := sn.ListBookings("主舞台", "", 50)

// 清理历史: 合并回执段、做检查点、截断日志; 随时可调用, 崩溃安全
s.Cleanup()
```

## 设计要点(对应需求)

1. **原子多位置申请** — 所有提交在单个互斥锁下串行化，先全量冲突检查再
   一次性落位；时段为半开区间 `[Start, End)`，边界紧邻不算冲突。
2. **按单号撤销** — `Cancel(reqID)` 只释放该单仍持有的吊点；重复撤销返回
   同一张旧回执，绝不动后来补上的占用。回执按 `(reqID, seq)` 多版本保存，
   撤销只是追加新版本，旧回执永远可查。
3. **一致全序 + 快照** — 每张回执带单调递增的 `seq`，最终占用与全部回执
   可排成一条一致顺序(有测试按 seq 重放比对)。`Snapshot` 固定在某个 seq
   上读，版本 GC 会为打开着的快照保留它需要的旧版本。
4. **断电安全** — 每笔提交先写 WAL 并 fsync 才发回执；WAL 按 CRC 分帧，
   重开时截断撕坏的尾部；申请按单号幂等，结果未明的原单重送不多占。
   清理采用"新文件 fsync → manifest 原子改名 → 删旧文件"的顺序，清理
   途中崩溃只会留下会被下次启动清掉的孤儿文件。
5. **内存有界** — 回执 memtable 超过 32MB 即冲刷为有序段文件；段查询走
   页脚稀疏索引 + pread，合并用定长缓冲流式进行。测试(`go test -run
   TestMemoryBoundWithHugeHistory`)在 >1GB 历史下验证额外堆内存 < 96MB，
   且打开着的旧快照在清理后仍可翻阅。

## 测试

```sh
go test ./rigging/            # 正确性 + 崩溃恢复(约几秒)
go test ./rigging/ -short     # 跳过 1GB 大历史测试
go test ./rigging/ -run TestMemoryBoundWithHugeHistory -timeout 20m
```

覆盖：边界紧邻、各种部分重叠、多台区并行、同点争用唯一赢家、按 seq
重放的一致性、断电/WAL 撕尾/清理中崩溃、清理后旧快照与旧回执可查、
1GB 历史下的内存上界。
