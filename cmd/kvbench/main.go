// kvbench 是存储引擎的本地压测与冒烟工具，仅依赖标准库与本仓库 kv 包。
//
// 用法：
//
//	go run ./cmd/kvbench -dir ./benchdata -goroutines 100000 -ops 2000000 -write 0.2
//
// 它会：
//  1. 在 dir 下打开（或创建）数据库；
//  2. 启动 -goroutines 个并发 worker，按 -write 比例混合执行只读/读写事务；
//  3. 打印吞吐、延迟、冲突率、内存占用与磁盘统计；
//  4. 结束后重新打开数据库做一次持久化抽查。
package main

import (
	"flag"
	"fmt"
	"log"
	"runtime"
	"sync"
	"sync/atomic"
	"time"

	"kvstore/kv"
)

func main() {
	dir := flag.String("dir", "./benchdata", "数据目录")
	goroutines := flag.Int("goroutines", 1000, "并发 worker（goroutine）数")
	ops := flag.Int("ops", 1000000, "总操作数")
	keyspace := flag.Int("keyspace", 100000, "键空间大小")
	writeRatio := flag.Float64("write", 0.2, "写事务比例 (0~1)")
	syncWAL := flag.Bool("sync", true, "提交是否 fsync（false 用于剥离磁盘同步成本）")
	seed := flag.Int("seed", 10000, "预置键数量")
	flag.Parse()

	opt := kv.DefaultOptions()
	opt.SyncWAL = *syncWAL
	db, err := kv.Open(*dir, opt)
	if err != nil {
		log.Fatalf("open: %v", err)
	}

	log.Printf("预置 %d 个键 ...", *seed)
	for i := 0; i < *seed; i++ {
		key := []byte(fmt.Sprintf("bench-%08d", i))
		if err := db.Update(func(txn *kv.Txn) error {
			return txn.Put(key, []byte("initial-payload"))
		}); err != nil {
			log.Fatalf("seed put: %v", err)
		}
	}

	var (
		reads     atomic.Uint64
		writes    atomic.Uint64
		conflicts atomic.Uint64
		writeTry  atomic.Uint64
		latSum    atomic.Uint64 // 微秒累计
		latMax    atomic.Uint64
	)

	var counter atomic.Int64
	var wg sync.WaitGroup
	start := time.Now()

	for g := 0; g < *goroutines; g++ {
		wg.Add(1)
		go func(g int) {
			defer wg.Done()
			// 用 goroutine 局部步进 + 原子领取任务，避免所有 worker 抢同一把计数锁。
			local := int64(g)
			for {
				idx := counter.Add(1)
				if idx > int64(*ops) {
					return
				}
				local++
				key := []byte(fmt.Sprintf("bench-%08d", int(local)%*keyspace))
				t0 := time.Now()
				isWrite := (uint64(local)*2654435761)%100 < uint64(*writeRatio*100)
				if isWrite {
					writeTry.Add(1)
					err := db.Update(func(txn *kv.Txn) error {
						return txn.Put(key, []byte(fmt.Sprintf("v%d", local)))
					})
					if err != nil {
						if err == kv.ErrConflict {
							conflicts.Add(1)
						} else {
							log.Printf("write err: %v", err)
							return
						}
					} else {
						writes.Add(1)
					}
				} else {
					err := db.View(func(txn *kv.Txn) error {
						_, _, e := txn.Get(key)
						return e
					})
					if err != nil {
						log.Printf("read err: %v", err)
						return
					}
					reads.Add(1)
				}
				us := uint64(time.Since(t0).Microseconds()) + 1
				latSum.Add(us)
				for {
					old := latMax.Load()
					if us <= old || latMax.CompareAndSwap(old, us) {
						break
					}
				}
			}
		}(g)
	}
	wg.Wait()
	elapsed := time.Since(start)

	var ms runtime.MemStats
	runtime.ReadMemStats(&ms)
	st := db.Stats()

	total := reads.Load() + writes.Load()
	fmt.Println("==================== kvbench 结果 ====================")
	fmt.Printf("并发 goroutine : %d\n", *goroutines)
	fmt.Printf("总操作数       : %d (读 %d / 写 %d)\n", total, reads.Load(), writes.Load())
	fmt.Printf("耗时           : %v\n", elapsed.Round(time.Millisecond))
	fmt.Printf("吞吐           : %.0f ops/s\n", float64(total)/elapsed.Seconds())
	if total > 0 {
		fmt.Printf("平均延迟       : %.2f µs, 最大 %d µs\n", float64(latSum.Load())/float64(total), latMax.Load())
	}
	fmt.Printf("写冲突         : %d / 尝试 %d (%.3f%%)\n", conflicts.Load(), writeTry.Load(), pct(conflicts.Load(), writeTry.Load()))
	fmt.Printf("提交事务       : %d, 压缩次数 : %d\n", st.Commits, st.Compactions)
	fmt.Printf("键/版本        : %d / %d, GC 回收版本 : %d\n", st.Keys, st.Versions, st.VersionsFreed)
	fmt.Printf("磁盘占用       : %d bytes\n", st.SegmentBytes)
	fmt.Printf("堆内存         : %d MiB, 系统分配 : %d MiB, goroutine : %d\n",
		ms.HeapAlloc/1024/1024, ms.Sys/1024/1024, runtime.NumGoroutine())

	// 持久化抽查：关闭后重新打开，确认已提交数据仍在。
	if err := db.Close(); err != nil {
		log.Fatalf("close: %v", err)
	}
	db2, err := kv.Open(*dir, opt)
	if err != nil {
		log.Fatalf("reopen: %v", err)
	}
	defer db2.Close()
	checks := 100
	ok := 0
	for i := 0; i < checks; i++ {
		key := []byte(fmt.Sprintf("bench-%08d", i))
		err := db2.View(func(txn *kv.Txn) error {
			if _, found, e := txn.Get(key); e != nil {
				return e
			} else if found {
				ok++
			}
			return nil
		})
		if err != nil {
			log.Fatalf("reopen verify: %v", err)
		}
	}
	fmt.Printf("重开持久化抽查 : %d/%d 键可读\n", ok, checks)
}

func pct(part, whole uint64) float64 {
	if whole == 0 {
		return 0
	}
	return float64(part) / float64(whole) * 100
}
