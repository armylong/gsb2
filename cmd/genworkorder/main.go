// genworkorder 生成包含大量站序变更的可重放工单文件。
//
// 用法：
//
//	genworkorder -out ticket.tswo -changes 800000 -routes 64 -stops 4096 -seed 1
package main

import (
	"flag"
	"fmt"
	"math/rand"
	"os"

	"transitstore/internal/workorder"
)

func main() {
	out := flag.String("out", "ticket.tswo", "工单输出路径")
	changes := flag.Int("changes", 800000, "站序变更条数")
	routes := flag.Int("routes", 64, "线路数量")
	stops := flag.Int("stops", 4096, "站点池大小")
	seed := flag.Int64("seed", 1, "随机种子（同种子产出确定工单）")
	flag.Parse()

	w, err := workorder.Create(*out)
	if err != nil {
		fmt.Fprintln(os.Stderr, "create:", err)
		os.Exit(1)
	}
	rng := rand.New(rand.NewSource(*seed))

	for i := 0; i < *changes; i++ {
		routeID := fmt.Sprintf("route-%04d", rng.Intn(*routes))
		op := workorder.Op(1 + rng.Intn(int(workorder.OpSwapStops)))
		c := workorder.Change{Op: op, RouteID: routeID}
		switch op {
		case workorder.OpInsertStop:
			c.StopID = fmt.Sprintf("stop-%05d", rng.Intn(*stops))
			c.Position = int32(rng.Intn(64))
		case workorder.OpRemoveStop, workorder.OpMoveStop:
			c.StopID = fmt.Sprintf("stop-%05d", rng.Intn(*stops))
			c.Position = int32(rng.Intn(64))
		case workorder.OpSwapStops:
			c.StopID = fmt.Sprintf("stop-%05d", rng.Intn(*stops))
			c.StopID2 = fmt.Sprintf("stop-%05d", rng.Intn(*stops))
		}
		if err := w.Append(c); err != nil {
			fmt.Fprintln(os.Stderr, "append:", err)
			os.Exit(1)
		}
	}
	if err := w.Close(); err != nil {
		fmt.Fprintln(os.Stderr, "close:", err)
		os.Exit(1)
	}
	fi, _ := os.Stat(*out)
	fmt.Printf("wrote %d changes (%d bytes) to %s\n", *changes, fi.Size(), *out)
}
