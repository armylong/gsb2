package docstore

import (
	"fmt"
	"os"
	"path/filepath"
	"testing"
)

func countOpenFDs(t *testing.T) int {
	t.Helper()
	entries, err := os.ReadDir("/dev/fd")
	if err != nil {
		t.Skip("no /dev/fd")
	}
	return len(entries)
}

func TestNoHandleLeakUnderChurn(t *testing.T) {
	db := openTestDB(t, &Options{MaxWALBytes: 64 * 1024, AutoCompact: true, CompactMinBytes: 32 * 1024})
	// warm up
	for i := 0; i < 200; i++ {
		_ = db.Update(func(tx *Tx) error {
			return tx.PutWithTags(fmt.Sprintf("d%04d", i), make([]byte, 128), []string{"a"})
		})
	}
	// let auto compaction settle
	deadline := make(chan struct{})
	go func() { /* drain */ }()
	_ = deadline
	baseline := countOpenFDs(t)
	for round := 0; round < 5; round++ {
		for i := 0; i < 300; i++ {
			_ = db.Update(func(tx *Tx) error {
				return tx.Put(fmt.Sprintf("d%04d", i), []byte("x"))
			})
		}
		if err := db.Compact(); err != nil {
			t.Fatal(err)
		}
		_ = db.View(func(tx *Tx) error { for range tx.All() {}; return nil })
	}
	after := countOpenFDs(t)
	t.Logf("fds baseline=%d after=%d", baseline, after)
	if after > baseline+2 {
		t.Fatalf("fd growth: %d -> %d", baseline, after)
	}
	// directory should contain no tmp files
	entries, _ := os.ReadDir(db.dir)
	for _, e := range entries {
		if filepath.Ext(e.Name()) == ".tmp" {
			t.Fatalf("temp file leaked: %s", e.Name())
		}
	}
}
