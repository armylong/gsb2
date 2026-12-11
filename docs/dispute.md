# 交接争议：输入与结果

本文档是需求第 5 条"能复现交接争议的输入和结果"的可复现记录。运行
`go run ./cmd/handoffdemo` 得到与下文一致的结果。

## 输入

| 字段 | 值 |
|---|---|
| 工位 | `采集-01` |
| 断电前领取人 | `alice` |
| 断电前已确认进度 | `seq=3`（即已确认 `seq 0,1,2`） |
| 待处理采集项 | `seq 3,4,5`，内容 `m3,m4,m5` |
| 交接请求 | 把工位交给 `bob`，幂等键 `班次-2` |
| 故障 | 交接写入在断电前未落盘 |
| 恢复动作 | 重启后用同一幂等键 `班次-2` 再次交接 |

## 结果 A：无事务保证（争议成立）

如果交接用"内存里改一下、随后异步写盘"的方式实现，断电后交接丢失，重启时：

1. 旧账本认为领取人是 `alice`，进度 `3`，于是继续读 `m3,m4,m5`；
2. 新账本（重试的交接）认为领取人是 `bob`，进度也是 `3`，于是也读 `m3,m4,m5`。

```
alice（旧账本）认为进度=3，读走: [m3 m4 m5]
bob  （新账本）认为进度=3，读走: [m3 m4 m5]
争议结果：seq 3..5 被重复领取两次
```

## 结果 B：本库（争议被消除）

```
交接幂等：bob reader=2 epoch=2；重试同一 key 得到 reader=2 epoch=2（同一读者）
旧读者 alice 仍可读取 seq=3..4（新旧同时在线）
alice 迟到确认被拒绝（ErrStaleReader），bob 进度仍为 3（未被旧读者推进）
当前领取人 bob 读到 seq=3..5，无重复领取
bob 确认到 seq=6，交接后的读取由且仅由当前领取人推进。
```

关键保证：

- **幂等交接**：`Handoff` 记录带幂等键，且在任何成功返回前落盘；重试用同一 key
  命中 `key -> readerID`，返回同一 Reader 与同一 epoch，磁盘上不会出现第二段交接
  记录；重放时按 `epoch >= newEpoch` 跳过重复记录。
- **过期读者**：`alice` 依旧能读，但 `Ack` 返回 `ErrStaleReader`，不改变 `bob`
  的进度。
- **进度不回退**：交接把新读者进度初始化为工位当前进度，任何确认都只能令其前进。

## 再验证"已确认数据不复活"

场景 3 输入：同一工位写 10 条，领取人确认到 `seq=8`、释放读者、执行清理，然后
关闭并重新打开。

```
确认到 8 且释放读者后，清理删除 8 条已消费记录（seq 0..7）
重开后仍可消费的记录从 seq=8 开始（被清理的 0..7 没有复活）
当前进度=8，清理水位=8
```

## 对应的自动化测试

| 场景 | 测试 |
|---|---|
| 过期读者不能推进进度 | `TestStaleReaderCannotAdvanceProgress` |
| 重复交接返回同一读者 | `TestHandoffIdempotent` |
| 清理不删可消费项 | `TestCleanupKeepsConsumableItems` |
| 重开恢复进度与幂等键 | `TestReopenRestoresState` |
| 尾部残片截断 | `TestReopenTruncatesTailFragment` |
| 快照/WAL 交叠不重复应用 | `TestSnapshotWALOverlapDoesNotDoubleApply` |
| 批事务在尾部残缺时整体不生效 | `TestBatchAtomicityOnTailTruncation` |
| 快照/WAL 损坏报错而非静默丢数据 | `TestCorruptSnapshotFailsOpen`、`TestCorruptWALFailsOpen` |
