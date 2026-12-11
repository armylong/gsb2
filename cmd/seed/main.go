// seed 建立初始线路与站点，作为后续工单重放的基线。
//
// 用法：
//
//	seed -db ./data -routes 64 -stops-per-route 64 -stop-pool 4096
package main

import (
	"flag"
	"fmt"
	"os"

	ts "transitstore"
)

func main() {
	dbDir := flag.String("db", "./data", "库目录")
	routes := flag.Int("routes", 64, "线路数量")
	stopsPerRoute := flag.Int("stops-per-route", 64, "每条线路初始站序数")
	stopPool := flag.Int("stop-pool", 4096, "站点池大小")
	cacheMB := flag.Int("cache-mb", 32, "块缓存上限（MiB）")
	flag.Parse()

	if *stopsPerRoute > *stopPool {
		fmt.Fprintln(os.Stderr, "stops-per-route cannot exceed stop-pool")
		os.Exit(2)
	}
	db, err := ts.Open(*dbDir, ts.Options{CacheBytes: *cacheMB * 1024 * 1024})
	if err != nil {
		fmt.Fprintln(os.Stderr, "open:", err)
		os.Exit(1)
	}
	defer db.Close()
	if db.Head() != 0 {
		fmt.Printf("db already seeded at head=%d, skipping\n", db.Head())
		return
	}

	ed, err := db.EditHead()
	if err != nil {
		fmt.Fprintln(os.Stderr, "edit:", err)
		os.Exit(1)
	}
	cs := ts.NewChangeSet()
	for s := 0; s < *stopPool; s++ {
		id := fmt.Sprintf("stop-%05d", s)
		if err := cs.UpsertStop(ts.Stop{ID: id, Name: "站 " + id}); err != nil {
			fmt.Fprintln(os.Stderr, "upsert stop:", err)
			os.Exit(1)
		}
	}
	for r := 0; r < *routes; r++ {
		rid := fmt.Sprintf("route-%04d", r)
		ids := make([]string, *stopsPerRoute)
		for k := range ids {
			ids[k] = fmt.Sprintf("stop-%05d", (r*7+k*13)%*stopPool)
		}
		if err := cs.UpsertRoute(ts.Route{ID: rid, Name: rid, StopIDs: ids}); err != nil {
			fmt.Fprintln(os.Stderr, "upsert route:", err)
			os.Exit(1)
		}
	}
	rc, err := ed.Commit(cs)
	if err != nil {
		fmt.Fprintln(os.Stderr, "commit:", err)
		os.Exit(1)
	}
	fmt.Printf("seeded rev=%d stops=%d routes=%d\n", rc.Revision, *stopPool, *routes)
}
