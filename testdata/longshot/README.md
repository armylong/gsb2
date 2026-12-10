# 可重现长拍摄输入（已验证档）

`longshot-manifest.json` 是 `scripts/longshot.sh` 默认参数实际生成并通过端到端
校验的那组长拍摄输入的清单（含每张照片的字节数与 SHA-256、注解、seed、时间戳）。

重新生成完全相同的一组输入（需要约 3.2 GiB 磁盘）：

```bash
go run ./cmd/genlong \
  --out /path/to/longshot-input \
  --seed 20261211 --count 25 --photo-size 128MiB \
  --shoot LONG-SHOOT-20261211-3GB \
  --created-at 2026-12-11T00:00:00Z
```

生成后 `manifest.json` 应与本目录 `longshot-manifest.json` 逐字节一致（生成器确定性
由 `internal/genlong/gen_test.go::TestGenerateDeterministic` 守护）。

规模：25 张 × 128 MiB = 3,355,443,200 字节（3.125 GiB，超过 3 GiB）。
该档在真实输入上的中间三张预览内存实测与完整剧情证据见
`../../docs/VERIFICATION.md` 与 `../../docs/evidence/`。

磁盘紧张时可把工作目录指到其他卷：

```bash
PSQ_WORK=/Volumes/<盘>/psq-longshot bash scripts/longshot.sh
```
