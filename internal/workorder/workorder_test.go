package workorder

import (
	"errors"
	"io"
	"os"
	"path/filepath"
	"testing"
)

func TestRoundTrip(t *testing.T) {
	path := filepath.Join(t.TempDir(), "w.tswo")
	want := []Change{
		{Op: OpInsertStop, RouteID: "r1", StopID: "s1", Position: 0},
		{Op: OpRemoveStop, RouteID: "r1", StopID: "s2", Position: -1},
		{Op: OpMoveStop, RouteID: "r2", StopID: "s3", Position: 7},
		{Op: OpSwapStops, RouteID: "r2", StopID: "s3", StopID2: "s9", Position: -1},
	}
	w, err := Create(path)
	if err != nil {
		t.Fatal(err)
	}
	for _, c := range want {
		if err := w.Append(c); err != nil {
			t.Fatal(err)
		}
	}
	if w.Count() != uint64(len(want)) {
		t.Fatalf("writer count=%d", w.Count())
	}
	if err := w.Close(); err != nil {
		t.Fatal(err)
	}

	r, err := Open(path)
	if err != nil {
		t.Fatal(err)
	}
	defer r.Close()
	if r.Count() != uint64(len(want)) {
		t.Fatalf("reader count=%d", r.Count())
	}
	for i, c := range want {
		got, err := r.Next()
		if err != nil {
			t.Fatalf("change %d: %v", i, err)
		}
		if got != c {
			t.Fatalf("change %d mismatch: got %+v want %+v", i, got, c)
		}
	}
	if _, err := r.Next(); !errors.Is(err, io.EOF) {
		t.Fatalf("expected EOF, got %v", err)
	}
}

func TestTruncatedWorkOrderRejects(t *testing.T) {
	path := filepath.Join(t.TempDir(), "w.tswo")
	w, _ := Create(path)
	for i := 0; i < 10; i++ {
		_ = w.Append(Change{Op: OpMoveStop, RouteID: "r", StopID: "s", Position: 1})
	}
	_ = w.Close()

	// 砍掉尾部一条操作的一部分，读取必须在 EOF/短读处结束而非 panic。
	truncated := filepath.Join(t.TempDir(), "trunc.tswo")
	raw, _ := os.ReadFile(path)
	if err := os.WriteFile(truncated, raw[:len(raw)-3], 0o644); err != nil {
		t.Fatal(err)
	}
	r, err := Open(truncated)
	if err != nil {
		return // 头部阶段报错也可接受
	}
	defer r.Close()
	n := 0
	for {
		_, err := r.Next()
		if err != nil {
			break
		}
		n++
	}
	if n >= 10 {
		t.Fatalf("truncated file yielded all %d records", n)
	}
}
