# 离线批次目录（Go）

一个面向书库的离线目录存储：批次建档、批次间编码互换、删除、按编码查找，
以及按旧版本或当前版本连续翻页。核心是 copy-on-write B+tree + 多版本根 +
原子超级块发布，单写多读。

```
catalog/            引擎（B+tree、页缓存、版本、提交、整理、游标翻页）
cmd/catalogctl/     行式 JSON 控制台（脚本化对照用）
cmd/cataloggen/     确定性 100 万条数据生成器
docs/复现与基准.md   复现步骤与判定
docs/results/       已跑出的基准与不变量结果
```

运行：

```sh
go test ./catalog -count=1            # 全量测试
go test ./catalog -count=1 -race      # 竞态检测
go run ./cmd/cataloggen -dir /tmp/cat-1m -records 1000000
```

设计要点与取舍、崩溃恢复语义、内存预算验证见 `docs/复现与基准.md`，
包级设计说明见 `catalog/doc.go`。
