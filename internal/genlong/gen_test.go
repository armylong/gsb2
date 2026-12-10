package genlong

import (
	"crypto/sha256"
	"encoding/hex"
	"os"
	"path/filepath"
	"testing"
)

func TestGenerateDeterministic(t *testing.T) {
	dir1 := t.TempDir()
	dir2 := t.TempDir()
	opts := func(out string) Options {
		return Options{OutDir: out, ShootID: "DET-SHOOT", CreatedAt: "2026-12-11T00:00:00Z",
			Seed: 42, Count: 4, PhotoSize: 4096}
	}
	m1, err := Generate(opts(dir1))
	if err != nil {
		t.Fatal(err)
	}
	m2, err := Generate(opts(dir2))
	if err != nil {
		t.Fatal(err)
	}
	if m1.TotalBytes != 4*4096 {
		t.Fatalf("total=%d", m1.TotalBytes)
	}
	if m1.ShootID != m2.ShootID || m1.Photos[0].SHA256 != m2.Photos[0].SHA256 {
		t.Fatal("manifest identity differs across runs")
	}
	// Every generated file must be byte-identical across runs.
	for _, p := range m1.Photos {
		b1, err := os.ReadFile(filepath.Join(dir1, p.File))
		if err != nil {
			t.Fatal(err)
		}
		b2, err := os.ReadFile(filepath.Join(dir2, p.File))
		if err != nil {
			t.Fatal(err)
		}
		if len(b1) != 4096 || len(b2) != 4096 {
			t.Fatalf("photo size wrong: %d %d", len(b1), len(b2))
		}
		h1 := sha256.Sum256(b1)
		h2 := sha256.Sum256(b2)
		if hex.EncodeToString(h1[:]) != p.SHA256 || h1 != h2 {
			t.Fatalf("photo %s not reproducible / hash mismatch", p.File)
		}
	}
	mb1, _ := os.ReadFile(filepath.Join(dir1, "manifest.json"))
	mb2, _ := os.ReadFile(filepath.Join(dir2, "manifest.json"))
	if string(mb1) != string(mb2) {
		t.Fatal("manifest.json bytes differ across identical runs")
	}
}

func TestParseSize(t *testing.T) {
	cases := map[string]int64{
		"130MiB": 130 << 20,
		"3GiB":   3 << 30,
		"1MB":    1_000_000,
		"1024":   1024,
	}
	for in, want := range cases {
		got, err := ParseSize(in)
		if err != nil || got != want {
			t.Fatalf("ParseSize(%q)=%d,%v want %d", in, got, err, want)
		}
	}
	if _, err := ParseSize("nope"); err == nil {
		t.Fatal("bad size should error")
	}
}
