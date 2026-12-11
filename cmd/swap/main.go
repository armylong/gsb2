// Command swap is a small multi-process calibration swap client used to
// reproduce requirement 1 from a shell:
//
//	for p in 0 1 2 3 4 5; do
//	  go run ./cmd/swap -dir ./data -worker $p -swaps 5 &
//	done; wait
package main

import (
	"flag"
	"fmt"
	"os"

	filterreg "filterreg"
)

func main() {
	dir := flag.String("dir", "./data", "registry directory")
	batch := flag.String("batch", "mp-batch-71138", "batch id")
	camera := flag.String("camera", "cam-mp", "camera id")
	worker := flag.String("worker", "0", "committer/process label")
	swaps := flag.Int("swaps", 1, "number of swaps performed by this process")
	flag.Parse()

	db, err := filterreg.Open(*dir, filterreg.Options{})
	if err != nil {
		fmt.Fprintf(os.Stderr, "open: %v\n", err)
		os.Exit(1)
	}
	defer db.Close()

	for j := 0; j < *swaps; j++ {
		r, err := db.ReplaceCalibration(filterreg.CalSwap{
			Batch:     filterreg.BatchID(*batch),
			Camera:    filterreg.CameraID(*camera),
			Committer: "process-" + *worker,
			Cal: filterreg.CalInput{
				Payload: []byte(fmt.Sprintf("cli-cal-%s-%d", *worker, j)),
				Params:  map[string]string{"worker": *worker, "j": fmt.Sprint(j)},
			},
		})
		if err != nil {
			fmt.Fprintf(os.Stderr, "swap worker=%s j=%d: %v\n", *worker, j, err)
			os.Exit(2)
		}
		fmt.Printf("worker=%s j=%d seq=%d cal=%d head=true hash=%s\n", *worker, j, r.Seq, r.CalID, r.Hash[:12])
	}
}
