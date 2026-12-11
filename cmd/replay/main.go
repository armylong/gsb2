// replay 打开本地库并重放一个工单文件，定期建立保留点并清理历史。
//
// 用法：
//
//	replay -db ./data -ticket ticket.tswo -batch 2048 -pin-every 16
package main

import (
	"flag"
	"fmt"
	"os"

	ts "transitstore"
)

func main() {
	dbDir := flag.String("db", "./data", "库目录")
	ticket := flag.String("ticket", "ticket.tswo", "工单文件")
	batch := flag.Int("batch", 2048, "每次发布的变更数")
	pinEvery := flag.Int("pin-every", 16, "每多少次发布保留并清理一次")
	cacheMB := flag.Int("cache-mb", 32, "块缓存上限（MiB）")
	flag.Parse()

	db, err := ts.Open(*dbDir, ts.Options{CacheBytes: *cacheMB * 1024 * 1024})
	if err != nil {
		fmt.Fprintln(os.Stderr, "open:", err)
		os.Exit(1)
	}
	defer db.Close()

	var last ts.Receipt
	report, err := db.ReplayWorkOrder(*ticket, ts.ReplayOptions{
		BatchSize: *batch,
		PinEvery:  *pinEvery,
		OnPublish: func(rc ts.Receipt) { last = rc },
	})
	if err != nil {
		fmt.Fprintln(os.Stderr, "replay:", err)
		os.Exit(1)
	}
	if err := db.VerifyReceipt(last); err != nil {
		fmt.Fprintln(os.Stderr, "verify last receipt:", err)
		os.Exit(1)
	}
	fmt.Printf("operations=%d publishes=%d revs=[%d..%d] floor=%d head=%d\n",
		report.Operations, report.Publishes,
		report.StartRev, report.EndRev, report.FinalFloor, db.Head())
}
