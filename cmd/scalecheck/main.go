// Command scalecheck seeds a 3,000,000-frame association store and measures
// reopen recovery and steady-state resident memory in a separate process phase.
//
//	go run ./cmd/scalecheck -phase seed   -dir /tmp/frscale
//	go run ./cmd/scalecheck -phase reopen -dir /tmp/frscale
package main

import (
	"encoding/json"
	"flag"
	"fmt"
	"os"

	filterreg "filterreg"
)

func main() {
	phase := flag.String("phase", "seed", "seed or reopen")
	dir := flag.String("dir", "./scale-data", "registry directory")
	frames := flag.Int("frames", 3_000_000, "total raw frame associations")
	cameras := flag.Int("cameras", 8, "cameras per batch")
	batches := flag.Int("batches", 300, "scan batches")
	flag.Parse()

	switch *phase {
	case "seed":
		state, dur, err := filterreg.SeedScale(filterreg.ScaleSeedOptions{
			Dir: *dir, Frames: *frames, Cameras: *cameras, Batches: *batches,
		})
		if err != nil {
			fmt.Fprintf(os.Stderr, "seed failed: %v\n", err)
			os.Exit(1)
		}
		out, _ := json.MarshalIndent(map[string]any{
			"state":         state,
			"seed_duration": dur.String(),
			"seed_seconds":  dur.Seconds(),
		}, "", "  ")
		fmt.Println(string(out))
	case "reopen":
		res, state, err := filterreg.RunScaleReopen(*dir)
		if err != nil {
			fmt.Fprintf(os.Stderr, "reopen failed: %v\n", err)
			os.Exit(1)
		}
		out, _ := json.MarshalIndent(map[string]any{
			"result":       res,
			"state":        state,
			"rss_mib":      float64(res.RSSBytes) / (1 << 20),
			"open_seconds": res.OpenDuration.Seconds(),
		}, "", "  ")
		fmt.Println(string(out))
		if res.OpenDuration > 10_000_000_000 {
			fmt.Fprintln(os.Stderr, "FAIL: reopen exceeded 10s")
			os.Exit(2)
		}
		if res.RSSBytes > 144<<20 {
			fmt.Fprintln(os.Stderr, "FAIL: RSS exceeded 144 MiB")
			os.Exit(3)
		}
	case "verify":
		rep, err := filterreg.VerifyScaleStore(*dir)
		if err != nil {
			fmt.Fprintf(os.Stderr, "verify failed: %v\n", err)
			os.Exit(1)
		}
		out, _ := json.MarshalIndent(rep, "", "  ")
		fmt.Println(string(out))
		if len(rep.Problems) != 0 {
			os.Exit(4)
		}
	default:
		fmt.Fprintf(os.Stderr, "unknown phase %q\n", *phase)
		os.Exit(1)
	}
}
