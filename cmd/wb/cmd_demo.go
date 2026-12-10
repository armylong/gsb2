package main

import (
	"bytes"
	"fmt"
	"os"
	"path/filepath"
	"sync"

	"weighbatch/internal/exportx"
	"weighbatch/internal/model"
	"weighbatch/internal/store"
)

type demoChecks struct {
	failures []string
}

func (d *demoChecks) check(cond bool, okMsg, failMsg string) {
	if cond {
		fmt.Printf("  ✅ %s\n", okMsg)
	} else {
		fmt.Printf("  ❌ %s\n", failMsg)
		d.failures = append(d.failures, failMsg)
	}
}

func cmdDemo(args []string) error {
	fs := newFlagSet("demo")
	dataDir, _ := commonFlags(fs)
	if err := parseArgs(fs, args); err != nil {
		return err
	}
	// demo 是沙盒演示: 重建专用目录, 保证可重复。
	if err := os.RemoveAll(*dataDir); err != nil {
		return err
	}
	if err := os.MkdirAll(*dataDir, 0o755); err != nil {
		return err
	}
	fmt.Println("=== 称量批次记录工具 · 端到端场景演示 ===")
	fmt.Printf("数据目录(全新): %s\n\n", *dataDir)

	st, err := store.Open(store.Options{Dir: *dataDir})
	if err != nil {
		return err
	}
	defer st.Close()
	dc := &demoChecks{}

	// 1. 建批次 + 普通读数 ---------------------------------------------------
	fmt.Println("[1] 建立批次并保存普通读数")
	b, created, err := st.CreateBatch(store.CreateBatchInput{ID: "B-DEMO-01", Name: "合金样品批次", Unit: "g"})
	if err != nil {
		return err
	}
	dc.check(created && b.Status == model.StatusCollecting, "批次 B-DEMO-01 创建成功(收集中)", "批次创建失败")
	normal := []struct {
		sample string
		value  float64
	}{
		{"S-A", 10.002}, {"S-B", 20.015}, {"S-C", 30.008},
	}
	for _, r := range normal {
		if _, err := st.AddReading(store.AddReadingInput{BatchID: "B-DEMO-01", ReadingInput: store.ReadingInput{
			SampleID: r.sample, Value: r.value, Operator: "张工",
		}}); err != nil {
			return err
		}
	}
	rows, total, _ := st.PreviewReadings("B-DEMO-01", 200, 0)
	dc.check(total == 3 && len(rows) == 3, "预览 200 行窗口返回全部 3 条普通读数", "普通读数保存/预览异常")

	// 2. 首次封存 V1 + 重试幂等 ----------------------------------------------
	fmt.Println("\n[2] 封存 V1, 并模拟超时重试(同 key / 裸重试)")
	res1, err := st.SealBatch("B-DEMO-01", "demo-seal-1")
	if err != nil {
		return err
	}
	v1 := res1.Manifest
	dc.check(!res1.Reused && v1.Header.Version == 1, "首次封存得到版号 V0001", "首次封存版号错误")
	res1RetryKey, err := st.SealBatch("B-DEMO-01", "demo-seal-1")
	if err != nil {
		return err
	}
	res1RetryBare, err := st.SealBatch("B-DEMO-01", "")
	if err != nil {
		return err
	}
	vers, _ := st.Versions("B-DEMO-01")
	dc.check(res1RetryKey.Reused && res1RetryKey.Manifest.Header.Version == 1,
		"同 seal_key 重试命中 V0001, 不新增版号", "同 key 重试错误地递增了版号")
	dc.check(res1RetryBare.Reused && res1RetryBare.Manifest.Header.Version == 1 && len(vers) == 1,
		"裸重试(响应丢失后重跑 seal)仍返回 V0001, 版本列表只有 1 个版号", "裸重试导致版号额外递增")

	// 3. 导出 V1 并校验三段同版号 --------------------------------------------
	fmt.Println("\n[3] 按版号导出 V1(头部/明细/汇总)并校验")
	expDir := filepath.Join(*dataDir, "exports")
	v1File := filepath.Join(expDir, "B-DEMO-01_v1.json")
	if err := exportManifestFile(st, "B-DEMO-01", 1, v1File); err != nil {
		return err
	}
	if err := exportx.WriteBundleDir(filepath.Join(expDir, "B-DEMO-01_v1_bundle"), v1); err != nil {
		return err
	}
	v1Verify := verifyFile(v1File)
	dc.check(v1Verify != nil && v1Verify.OK && v1Verify.Version == 1,
		"V1 导出校验通过: 头部=明细=汇总=版号 1, 摘要一致", "V1 导出一致性校验失败")
	dc.check(len(v1.Details) == 3 && sampleValue(v1, "S-B") == 20.015,
		"V1 明细每样品一行, S-B 原始值 20.015 已冻结", "V1 明细内容错误")

	// 4. 返工 + 复测(同一蓄品重新称重, 含多次复测取最新) -----------------------
	fmt.Println("\n[4] 返工: 旧版 V1 保持可读, 返工期间重新称重")
	rw, err := st.StartRework("B-DEMO-01", store.ReworkInput{FromVersion: 1, Reason: "S-B 偏差超限"})
	if err != nil {
		return err
	}
	dc.check(rw.Status == model.StatusRework && rw.CycleID == "RW-1", "批次进入返工周期 RW-1(基于 V0001)", "返工开启失败")
	retests := []struct {
		sample string
		value  float64
	}{
		{"S-B", 20.480},
		{"S-B", 20.512}, // 同一返工轮第二次复测, 最新一条生效
		{"S-A", 10.010},
	}
	for _, r := range retests {
		if _, err := st.AddRetest("B-DEMO-01", store.ReadingInput{SampleID: r.sample, Value: r.value, Operator: "李工"}); err != nil {
			return err
		}
	}
	// 返工期尝试普通封存? 不, 直接再封存。
	res2, err := st.SealBatch("B-DEMO-01", "demo-seal-2")
	if err != nil {
		return err
	}
	v2 := res2.Manifest
	dc.check(!res2.Reused && v2.Header.Version == 2, "返工后再封存得到 V0002", "再封存版号错误")
	dc.check(len(v2.Details) == 3, "V2 最终版同一样品恰好出现一次(3 个样品 = 3 行)", "V2 样品去重失败")
	dc.check(sampleValue(v2, "S-A") == 10.010, "V2 中 S-A 采用返工复测值 10.010(归属 RW-1)", "S-A 复测值未生效")
	dc.check(sampleValue(v2, "S-B") == 20.512, "V2 中 S-B 采用最新复测值 20.512(而非 20.480/20.015)", "S-B 最新复测未生效")
	dc.check(sampleValue(v2, "S-C") == 30.008 && v2.Details[2].Effective.OriginVersion == 1,
		"V2 中未返工的 S-C 沿用 V1 原始读数并标注归属 V0001", "S-C 沿用与归属错误")
	sbItem := findItem(v2, "S-B")
	chainOK := sbItem != nil &&
		len(sbItem.Chain) == 3 &&
		sbItem.Chain[0].Value == 20.015 &&
		sbItem.Chain[1].Value == 20.480 &&
		sbItem.Chain[2].Value == 20.512 &&
		sbItem.Effective.ReadingID == sbItem.Chain[2].ReadingID
	dc.check(chainOK,
		"S-B 称量链保留 3 条(原始 20.015 + 复测 20.480 + 复测 20.512), 有效行为最新复测 "+sbItem.Effective.ReadingID,
		"S-B 称量链不完整")
	dc.check(containsText(sbItem.Effective.Description, "RW-1") && containsText(sbItem.Effective.Description, "R-"),
		"有效行归属说明包含周期与称量 ID: "+sbItem.Effective.Description, "归属说明缺失")

	// 旧版仍完整可读且内容不变 ------------------------------------------------
	v1Again, err := st.Manifest("B-DEMO-01", 1)
	if err != nil {
		return err
	}
	dc.check(sampleValue(v1Again, "S-B") == 20.015 && len(v1Again.Details) == 3 && v1Again.Header.Version == 1,
		"返工/再封存后 V1 仍可完整读取且内容不变(S-B=20.015)", "旧版被返工污染")
	v2File := filepath.Join(expDir, "B-DEMO-01_v2.json")
	if err := exportManifestFile(st, "B-DEMO-01", 2, v2File); err != nil {
		return err
	}
	v2Verify := verifyFile(v2File)
	dc.check(v2Verify != nil && v2Verify.OK && v2Verify.Version == 2, "V2 导出三段同版号校验通过", "V2 导出校验失败")
	if err := exportx.WriteBundleDir(filepath.Join(expDir, "B-DEMO-01_v2_bundle"), v2); err != nil {
		return err
	}

	// 5. 下载旧清单的同时持续写入 ---------------------------------------------
	fmt.Println("\n[5] 并发: 持续写入返工复测的同时, 反复导出旧版 V1")
	concurrencyOK := runConcurrentExportDemo(st)
	dc.check(concurrencyOK, "100 份旧版 V1 导出在并发写入下全部头/明细/汇总同版号且摘要正确", "并发导出出现串版")

	// 6. 崩溃恢复场景(库内可演示部分: Verify + 恢复报告) -----------------------
	fmt.Println("\n[6] 恢复与完整性")
	vr, err := st.Verify()
	if err != nil {
		return err
	}
	dc.check(vr.OK && vr.SealedVersions == 4,
		"Verify 通过(主批次 V1/V2 + 并发批次 V1/V2 共 4 个已确认版, 每版样品无重复)",
		fmt.Sprintf("完整性检查失败(OK=%v, 版数=%d, issues=%v)", vr.OK, vr.SealedVersions, vr.Issues))
	fmt.Printf("  恢复报告: WAL 事件 %d, 截断撕裂 %d 字节, 隔离孤儿清单 %d, 未确认意图 %d\n",
		st.Recovery.WALRecords, st.Recovery.TornBytes, len(st.Recovery.QuarantinedManifests), len(st.Recovery.PendingSeals))

	fmt.Println("\n=== 演示结果 ===")
	if len(dc.failures) == 0 {
		fmt.Println("🎉 全部场景断言通过。")
		fmt.Printf("导出物目录: %s\n", expDir)
		return nil
	}
	for _, f := range dc.failures {
		fmt.Printf("未通过: %s\n", f)
	}
	return fmt.Errorf("demo 有 %d 项断言失败", len(dc.failures))
}

// runConcurrentExportDemo 建第二个批次, 封 V1 后开返工并持续写入;
// 多个导出协程反复把不可变的 V1 清单序列化并校验。
func runConcurrentExportDemo(st *store.Store) bool {
	const batch = "B-CONC"
	if _, _, err := st.CreateBatch(store.CreateBatchInput{ID: batch, Name: "并发一致性批次", Unit: "g"}); err != nil {
		fmt.Println("  ❌ 并发批次创建失败:", err)
		return false
	}
	for i := 0; i < 5; i++ {
		if _, err := st.AddReading(store.AddReadingInput{BatchID: batch, ReadingInput: store.ReadingInput{
			SampleID: fmt.Sprintf("C-%d", i), Value: float64(100 + i), Operator: "conc",
		}}); err != nil {
			fmt.Println("  ❌ 并发批次初始读数失败:", err)
			return false
		}
	}
	if _, err := st.SealBatch(batch, "conc-seal-1"); err != nil {
		fmt.Println("  ❌ 并发批次封存失败:", err)
		return false
	}
	if _, err := st.StartRework(batch, store.ReworkInput{Reason: "并发写入中返工"}); err != nil {
		fmt.Println("  ❌ 并发批次返工失败:", err)
		return false
	}

	var wg sync.WaitGroup
	ok := true
	var mu sync.Mutex
	// 写入者: 持续追加复测(同一批样品反复称重)。
	wg.Add(1)
	go func() {
		defer wg.Done()
		for i := 0; i < 200; i++ {
			if _, err := st.AddRetest(batch, store.ReadingInput{
				SampleID: fmt.Sprintf("C-%d", i%5), Value: float64(200 + i%50), Operator: "writer",
			}); err != nil {
				mu.Lock()
				ok = false
				mu.Unlock()
				return
			}
		}
	}()
	// 导出者: 4 个协程各导出 25 次旧版 V1。
	for g := 0; g < 4; g++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for i := 0; i < 25; i++ {
				m, err := st.Manifest(batch, 1)
				if err != nil {
					mu.Lock()
					ok = false
					mu.Unlock()
					return
				}
				var buf bytes.Buffer
				if err := exportx.WriteJSON(m, &buf); err != nil {
					mu.Lock()
					ok = false
					mu.Unlock()
					return
				}
				res, err := exportx.VerifyBundle(bytes.NewReader(buf.Bytes()))
				if err != nil || !res.OK || res.Version != 1 || res.BatchID != batch || res.ItemCount != 5 {
					mu.Lock()
					ok = false
					mu.Unlock()
					return
				}
			}
		}()
	}
	wg.Wait()

	// 并发写入结束后再封 V2, 验证最终版每样品一次。
	if ok {
		res, err := st.SealBatch(batch, "conc-seal-2")
		if err != nil {
			fmt.Println("  ❌ 并发批次再封存失败:", err)
			return false
		}
		if len(res.Manifest.Details) != 5 {
			return false
		}
	}
	fmt.Printf("  并发阶段写入 200 条复测 + 100 份 V1 导出校验, 结果: %v\n", ok)
	return ok
}

func exportManifestFile(st *store.Store, batch string, version int, path string) error {
	m, err := st.Manifest(batch, version)
	if err != nil {
		return err
	}
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		return err
	}
	f, err := os.Create(path)
	if err != nil {
		return err
	}
	defer f.Close()
	return exportx.WriteJSON(m, f)
}

func verifyFile(path string) *exportx.VerifyResult {
	f, err := os.Open(path)
	if err != nil {
		return nil
	}
	defer f.Close()
	res, err := exportx.VerifyBundle(f)
	if err != nil {
		return nil
	}
	return res
}

func sampleValue(m *model.Manifest, sample string) float64 {
	for _, it := range m.Details {
		if it.SampleID == sample {
			return it.Value
		}
	}
	return -1e9
}

func findItem(m *model.Manifest, sample string) *model.VersionItem {
	for i := range m.Details {
		if m.Details[i].SampleID == sample {
			return &m.Details[i]
		}
	}
	return nil
}

func containsText(s, sub string) bool {
	return bytes.Contains([]byte(s), []byte(sub))
}
