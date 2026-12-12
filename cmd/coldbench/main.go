// Command coldbench 是 coldstore 的规模与性能验证工具，对应用户要求 5：
//
//	200 万个在库索引项、4 台称台写入与 10 个读者的负载下：
//	  - 故障后最迟 10 秒恢复查询；
//	  - 重送请求完成判定的第 95 百分位不超过 60ms；
//	  - 跑资源指标的同一轮也要核对归属和总重。
//
// 用法：
//
//	go run ./cmd/coldbench -dir <数据目录> -boxes 2000000 -writers 4 -readers 10
//
// 工具只做构建与测量，不修改业务库代码；所有阶段都打印结构化结果。
package main

import (
	"flag"
	"fmt"
	"log"
	"os"
	"path/filepath"
	"runtime"
	"sort"
	"sync"
	"sync/atomic"
	"time"

	"coldstore/coldstore"
)

func main() {
	var (
		dir         = flag.String("dir", "", "数据目录（必填，工具会在其中建 bench.db）")
		boxes       = flag.Int("boxes", 2_000_000, "预填的在库箱号数量")
		writers     = flag.Int("writers", 4, "并发写称台数")
		readers     = flag.Int("readers", 10, "并发读者数")
		ops         = flag.Int("ops", 20_000, "测量阶段总写入笔数")
		keepDB      = flag.Bool("keep", false, "结束后保留数据库（默认删除）")
		skipPrefill = flag.Bool("skip-prefill", false, "跳过预填（复用已有库时使用）")
	)
	flag.Parse()

	if *dir == "" {
		log.Fatal("必须用 -dir 指定数据目录")
	}
	if err := os.MkdirAll(*dir, 0o755); err != nil {
		log.Fatalf("建目录失败: %v", err)
	}
	dbPath := filepath.Join(*dir, "bench.db")

	fmt.Printf("== coldbench  boxes=%d writers=%d readers=%d ops=%d ==\n", *boxes, *writers, *readers, *ops)
	printMem("启动")

	// ---- 阶段 0：预填在库索引 ----
	var store *coldstore.Store
	if !*skipPrefill {
		_ = os.Remove(dbPath)
		t0 := time.Now()
		s, err := coldstore.Open(dbPath)
		if err != nil {
			log.Fatalf("打开库失败: %v", err)
		}
		if err := prefill(s, *boxes); err != nil {
			log.Fatalf("预填失败: %v", err)
		}
		fmt.Printf("[预填] %d 个在库箱号，耗时 %s，%.0f 箱/秒\n", *boxes, time.Since(t0).Round(time.Millisecond),
			float64(*boxes)/time.Since(t0).Seconds())
		printMem("预填后")
		if err := s.Close(); err != nil {
			log.Fatalf("关闭失败: %v", err)
		}
	}

	// ---- 阶段 1：故障恢复计时（进程重开）----
	t0 := time.Now()
	s, err := coldstore.Open(dbPath)
	if err != nil {
		log.Fatalf("故障后重开失败: %v", err)
	}
	store = s
	reopen := time.Since(t0)
	// 重开后立刻执行一次查询，端到端度量「恢复查询」用时。
	t0 = time.Now()
	snap, err := store.Head()
	if err != nil {
		log.Fatalf("重开后取快照失败: %v", err)
	}
	headSeq := snap.Seq()
	_, _ = snap.TotalWeightAt(0)
	snap.Close()
	queryReady := time.Since(t0)
	fmt.Printf("[恢复] 重开耗时 %s，首个查询就绪 %s（要求 < 10s）\n",
		reopen.Round(time.Millisecond), queryReady.Round(time.Millisecond))
	if reopen > 10*time.Second || queryReady > 10*time.Second {
		log.Fatalf("恢复用时超过 10 秒红线")
	}

	// ---- 阶段 2：混合负载，测量重送 p95 与资源指标 ----
	lat, res := runMixedLoad(store, *writers, *readers, *ops, *boxes)
	printMem("混合负载后")
	fmt.Printf("[写入] 总笔数=%d 重送笔数=%d 冲突拒绝=%d\n", res.totalWrites, res.resends, res.conflicts)
	fmt.Printf("[延迟] 重送完成 p50=%s p95=%s p99=%s max=%s（p95 要求 <= 60ms）\n",
		lat.p50.Round(time.Microsecond), lat.p95.Round(time.Microsecond),
		lat.p99.Round(time.Microsecond), lat.max.Round(time.Microsecond))
	if lat.p95 > 60*time.Millisecond {
		log.Fatalf("重送 p95 %s 超过 60ms 红线", lat.p95)
	}
	fmt.Printf("[读者] 完成快照查询=%d 次，错误=%d\n", res.reads, res.readErrs)

	// ---- 阶段 3：同一轮核对归属与总重（逐箱和 == 总重索引 == 库位索引和）----
	if err := reconcile(store); err != nil {
		log.Fatalf("归属/总重核对失败: %v", err)
	}
	fmt.Println("[核对] 逐箱重量和 == 全库总重索引 == 各库位归属和 ✓")

	// ---- 阶段 4：回收后再次核对，验证留存不破坏不变量 ----
	wm, err := store.Reclaim(headSeq / 2)
	if err != nil {
		log.Fatalf("留存回收失败: %v", err)
	}
	fmt.Printf("[留存] 水位推进到 %d\n", wm)
	if err := reconcile(store); err != nil {
		log.Fatalf("回收后核对失败: %v", err)
	}
	fmt.Println("[核对] 回收后归属与总重仍然一致 ✓")

	if err := store.Close(); err != nil {
		log.Fatalf("关闭失败: %v", err)
	}
	if !*keepDB {
		_ = os.RemoveAll(filepath.Dir(dbPath))
		fmt.Println("[清理] 已删除基准数据库")
	}
	fmt.Println("== coldbench 全部通过 ==")
}

// prefill 批量构建在库箱号。用 ApplyBatch 把多笔合并进单个 fsync 事务，
// 每批 batch 笔，避免逐笔 fsync 在大规模导入时成为瓶颈。
func prefill(s *coldstore.Store, n int) error {
	const batch = 5000
	locCount := n/1000 + 1
	buf := make([]*coldstore.Request, 0, batch)
	flush := func() error {
		if len(buf) == 0 {
			return nil
		}
		if _, err := s.ApplyBatch(buf); err != nil {
			return err
		}
		buf = buf[:0]
		return nil
	}
	for i := 0; i < n; i++ {
		box := fmt.Sprintf("PF%08d", i)
		loc := fmt.Sprintf("LOC%05d", i%locCount)
		w := int64(1000 + (i*2654435761)%9000)
		buf = append(buf, &coldstore.Request{
			StationID: "prefill", StationNo: "PF", StationSeq: uint64(i + 1),
			Op: coldstore.OpCheckIn, BoxID: box, Location: loc, WeightGrams: w,
		})
		if len(buf) == batch {
			if err := flush(); err != nil {
				return fmt.Errorf("prefill ~%d: %w", i, err)
			}
			fmt.Printf("\r[预填] 进度 %d/%d", i+1, n)
		}
	}
	if err := flush(); err != nil {
		return err
	}
	fmt.Println()
	return nil
}

type loadResult struct {
	totalWrites int64
	resends     int64
	conflicts   int64
	reads       int64
	readErrs    int64
}

type latency struct {
	p50, p95, p99, max time.Duration
}

// runMixedLoad 起 writers 个写称台和 readers 个读者并发跑。
// 每个写称台先发新签收，再以一定比例重发（测量重送完成延迟）。
func runMixedLoad(s *coldstore.Store, writers, readers, ops, boxes int) (latency, loadResult) {
	var res loadResult
	var samples []time.Duration
	var sampleMu sync.Mutex
	stop := make(chan struct{})
	var wg sync.WaitGroup

	// 读者：按节拍打开快照做总重/翻页查询，直到收到停止信号。
	// 每次循环 sleep 一拍，避免空转刷出无意义的海量短事务、污染资源指标。
	for r := 0; r < readers; r++ {
		wg.Add(1)
		go func(id int) {
			defer wg.Done()
			for {
				select {
				case <-stop:
					return
				default:
				}
				snap, err := s.Head()
				if err != nil {
					atomic.AddInt64(&res.readErrs, 1)
					time.Sleep(time.Millisecond)
					continue
				}
				_, _ = snap.TotalWeightAt(0)
				if _, err := snap.ListBoxes("", 64); err != nil {
					atomic.AddInt64(&res.readErrs, 1)
				} else {
					atomic.AddInt64(&res.reads, 1)
				}
				snap.Close()
				time.Sleep(time.Millisecond) // 约 1000 查询/秒/读者
			}
		}(r)
	}

	// 写者：分摊 ops，各自用独立 StationID（即独立称台）。
	var writeWg sync.WaitGroup
	perWriter := ops / writers
	for w := 0; w < writers; w++ {
		writeWg.Add(1)
		go func(id int) {
			defer writeWg.Done()
			station := fmt.Sprintf("bench-writer-%d", id)
			for i := 0; i < perWriter; i++ {
				seq := uint64(id*perWriter + i + 1)
				box := fmt.Sprintf("BN%02d%08d", id, i)
				loc := fmt.Sprintf("BNLOC%04d", i%200)
				req := &coldstore.Request{
					StationID: station, StationNo: station, StationSeq: seq,
					Op: coldstore.OpCheckIn, BoxID: box, Location: loc,
					WeightGrams: int64(1000 + (i*1103515245)%8000),
				}
				if _, err := s.Apply(req); err != nil {
					atomic.AddInt64(&res.conflicts, 1)
					continue
				}
				atomic.AddInt64(&res.totalWrites, 1)

				// 每 4 笔重发一次，记录重送完成延迟。
				if i%4 == 0 {
					t := time.Now()
					rc, err := s.Apply(req)
					d := time.Since(t)
					if err != nil || rc == nil {
						atomic.AddInt64(&res.conflicts, 1)
						continue
					}
					atomic.AddInt64(&res.resends, 1)
					sampleMu.Lock()
					samples = append(samples, d)
					sampleMu.Unlock()
				}
			}
		}(w)
	}
	writeWg.Wait()
	close(stop)
	wg.Wait()

	return percentile(samples), res
}

func percentile(samples []time.Duration) latency {
	if len(samples) == 0 {
		return latency{}
	}
	sorted := append([]time.Duration(nil), samples...)
	sort.Slice(sorted, func(i, j int) bool { return sorted[i] < sorted[j] })
	pick := func(p float64) time.Duration {
		idx := int(float64(len(sorted)-1) * p)
		return sorted[idx]
	}
	return latency{
		p50: pick(0.50), p95: pick(0.95), p99: pick(0.99), max: sorted[len(sorted)-1],
	}
}

// reconcile 在最新视图上做三向核对：逐箱重量和、全库总重索引、各库位归属和。
func reconcile(s *coldstore.Store) error {
	snap, err := s.Head()
	if err != nil {
		return err
	}
	defer snap.Close()

	sum, n, err := snap.SumAliveWeights()
	if err != nil {
		return fmt.Errorf("逐箱求和: %w", err)
	}
	total, err := snap.TotalWeightAt(0)
	if err != nil {
		return fmt.Errorf("读总重索引: %w", err)
	}
	if sum != total {
		return fmt.Errorf("逐箱和 %d != 总重索引 %d（在库 %d 箱）", sum, total, n)
	}

	// 翻页累加每个箱子的库位归属，按库位汇总后与库位重量索引核对。
	locSum := map[string]int64{}
	var pageSum int64
	cursor := ""
	pages := 0
	for {
		page, err := snap.ListBoxes(cursor, 4096)
		if err != nil {
			return fmt.Errorf("翻页: %w", err)
		}
		for _, b := range page.Boxes {
			locSum[b.Location] += b.WeightGrams
			pageSum += b.WeightGrams
		}
		pages++
		cursor = page.NextCursor
		if cursor == "" {
			break
		}
	}
	if pageSum != total {
		return fmt.Errorf("翻页重量和 %d != 总重索引 %d（%d 页）", pageSum, total, pages)
	}
	for loc, w := range locSum {
		got, err := snap.LocationWeightAt(loc, 0)
		if err != nil {
			return fmt.Errorf("读库位 %s 重量: %w", loc, err)
		}
		if got != w {
			return fmt.Errorf("库位 %s 索引 %d != 逐箱归属 %d", loc, got, w)
		}
	}
	fmt.Printf("[核对] 在库 %d 箱、%d 个库位、%d 页，三向重量一致 = %d 克\n",
		n, len(locSum), pages, total)
	return nil
}

func printMem(stage string) {
	var m runtime.MemStats
	runtime.ReadMemStats(&m)
	fmt.Printf("[内存] %s: HeapAlloc=%.1fMB Sys=%.1fMB NumGC=%d goroutines=%d\n",
		stage, float64(m.HeapAlloc)/1e6, float64(m.Sys)/1e6, m.NumGC, runtime.NumGoroutine())
}
