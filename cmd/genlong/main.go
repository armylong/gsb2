// Command genlong writes a reproducible long-shoot input set (manifest plus
// deterministic raw photos) used by scripts/longshot.sh and the memory
// budget verification.
package main

import (
	"flag"
	"fmt"
	"os"

	"photoseries/internal/genlong"
)

func main() {
	out := flag.String("out", "tmp/longshot-input", "output directory")
	shoot := flag.String("shoot", genlong.DefaultShootID, "shoot id")
	seed := flag.Int64("seed", genlong.DefaultSeed, "deterministic seed")
	count := flag.Int("count", genlong.DefaultCount, "number of photos")
	sizeStr := flag.String("photo-size", fmt.Sprintf("%dMiB", genlong.DefaultPhotoSize>>20),
		"bytes per photo, e.g. 130MiB, 2GiB, 5000000")
	createdAt := flag.String("created-at", genlong.DefaultCreatedAt, "fixed creation timestamp (RFC3339)")
	flag.Parse()

	size, err := genlong.ParseSize(*sizeStr)
	if err != nil {
		fmt.Fprintf(os.Stderr, "bad --photo-size: %v\n", err)
		os.Exit(1)
	}
	m, err := genlong.Generate(genlong.Options{
		OutDir: *out, ShootID: *shoot, CreatedAt: *createdAt,
		Seed: *seed, Count: *count, PhotoSize: size,
	})
	if err != nil {
		fmt.Fprintf(os.Stderr, "genlong failed: %v\n", err)
		os.Exit(1)
	}
	fmt.Printf("generated %d photos, %d total bytes (%.2f GiB) under %s\n",
		len(m.Photos), m.TotalBytes, float64(m.TotalBytes)/(1<<30), *out)
	fmt.Printf("manifest: %s\n", *out+"/manifest.json")
}
