package handoff

import (
	"bytes"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"sync"
	"testing"
	"time"
)

func openTest(t *testing.T, dir string, cfg Config) *Store {
	t.Helper()
	if cfg.CommitInterval == 0 {
		cfg.CommitInterval = 2 * time.Millisecond
	}
	s, err := Open(dir, cfg)
	if err != nil {
		t.Fatalf("Open: %v", err)
	}
	t.Cleanup(func() { _ = s.Close() })
	return s
}

func mustHandoff(t *testing.T, s *Store, station, owner, key string) *Reader {
	t.Helper()
	r, err := s.Handoff(station, owner, key)
	if err != nil {
		t.Fatalf("Handoff(%q,%q,%q): %v", station, owner, key, err)
	}
	return r
}

func mustAppend(t *testing.T, s *Store, station, data string) uint64 {
	t.Helper()
	seq, err := s.Append(station, []byte(data))
	if err != nil {
		t.Fatalf("Append: %v", err)
	}
	return seq
}

func TestAppendReadAck(t *testing.T) {
	dir := t.TempDir()
	s := openTest(t, dir, Config{})
	if err := s.CreateStation("S1"); err != nil {
		t.Fatal(err)
	}
	r := mustHandoff(t, s, "S1", "alice", "k1")
	if got := mustAppend(t, s, "S1", "a"); got != 0 {
		t.Fatalf("first seq = %d, want 0", got)
	}
	mustAppend(t, s, "S1", "b")
	mustAppend(t, s, "S1", "c")

	recs, err := r.ReadRange(0, 10)
	if err != nil {
		t.Fatal(err)
	}
	if len(recs) != 3 || string(recs[0].Data) != "a" || string(recs[2].Data) != "c" {
		t.Fatalf("read got %+v", recs)
	}
	if err := r.Ack(2); err != nil {
		t.Fatal(err)
	}
	p, _ := r.Progress()
	if p != 2 {
		t.Fatalf("progress = %d", p)
	}
	recs, err = r.Next(10)
	if err != nil {
		t.Fatal(err)
	}
	if len(recs) != 1 || string(recs[0].Data) != "c" {
		t.Fatalf("next got %+v", recs)
	}
}

// 交接争议：旧读者与新读者同时在线，旧读者的确认不得推进当前进度。
func TestStaleReaderCannotAdvanceProgress(t *testing.T) {
	dir := t.TempDir()
	s := openTest(t, dir, Config{})
	if err := s.CreateStation("S1"); err != nil {
		t.Fatal(err)
	}
	old := mustHandoff(t, s, "S1", "alice", "k1")
	for i := 0; i < 5; i++ {
		mustAppend(t, s, "S1", fmt.Sprintf("item-%d", i))
	}
	if err := old.Ack(2); err != nil {
		t.Fatal(err)
	}
	newR := mustHandoff(t, s, "S1", "bob", "k2")

	// 交接后新读者从当前进度 2 起算。
	p, err := newR.Progress()
	if err != nil {
		t.Fatal(err)
	}
	if p != 2 {
		t.Fatalf("new reader progress = %d, want 2", p)
	}

	// 旧读者仍可读（新旧同时在线）。
	recs, err := old.ReadRange(2, 3)
	if err != nil {
		t.Fatalf("stale reader should still read: %v", err)
	}
	if len(recs) != 3 {
		t.Fatalf("stale read got %d", len(recs))
	}

	// 旧读者迟到确认：被拒绝，且不改变当前进度。
	if err := old.Ack(5); !errors.Is(err, ErrStaleReader) {
		t.Fatalf("stale ack err = %v, want ErrStaleReader", err)
	}
	p, _ = newR.Progress()
	if p != 2 {
		t.Fatalf("progress advanced by stale ack: %d", p)
	}
	if err := newR.Ack(5); err != nil {
		t.Fatal(err)
	}
	p, _ = newR.Progress()
	if p != 5 {
		t.Fatalf("current progress = %d, want 5", p)
	}
}

// 重复交接（同一幂等键）返回同一读者，且磁盘上只有一段交接记录。
func TestHandoffIdempotent(t *testing.T) {
	dir := t.TempDir()
	s := openTest(t, dir, Config{})
	if err := s.CreateStation("S1"); err != nil {
		t.Fatal(err)
	}
	r1 := mustHandoff(t, s, "S1", "alice", "handoff-1")
	r2 := mustHandoff(t, s, "S1", "alice", "handoff-1")
	if r1.id != r2.id || r1.epoch != r2.epoch {
		t.Fatalf("duplicate handoff gave different readers: %+v vs %+v", r1, r2)
	}
	st := s.Stats().Stations[0]
	if st.Epoch != 1 {
		t.Fatalf("epoch = %d, want 1 (no second handoff)", st.Epoch)
	}
}

// 清理只删所有未释放读者都已确认的前缀；仍可消费的项不消失。
func TestCleanupKeepsConsumableItems(t *testing.T) {
	dir := t.TempDir()
	s := openTest(t, dir, Config{})
	if err := s.CreateStation("S1"); err != nil {
		t.Fatal(err)
	}
	alice := mustHandoff(t, s, "S1", "alice", "k1")
	for i := 0; i < 10; i++ {
		mustAppend(t, s, "S1", fmt.Sprintf("%d", i))
	}
	if err := alice.Ack(3); err != nil {
		t.Fatal(err)
	}
	// 交接后 alice 过期但仍未释放；它的进度 3 参与清理水位。
	bob := mustHandoff(t, s, "S1", "bob", "k2")
	if err := bob.Ack(8); err != nil {
		t.Fatal(err)
	}
	removed, err := s.Cleanup("S1")
	if err != nil {
		t.Fatal(err)
	}
	if removed != 3 {
		t.Fatalf("cleanup removed %d, want 3 (blocked by stale alice progress 3)", removed)
	}
	// 仍可消费的项没有消失：bob 能读到 3..9。
	recs, err := bob.ReadRange(3, 20)
	if err != nil {
		t.Fatal(err)
	}
	if len(recs) != 7 || recs[0].Seq != 3 {
		t.Fatalf("consumable items disappeared: %+v", recs)
	}
	// 释放旧读者后即可清理到 8。
	if err := alice.Release(); err != nil {
		t.Fatal(err)
	}
	removed, err = s.Cleanup("S1")
	if err != nil {
		t.Fatal(err)
	}
	if removed != 5 {
		t.Fatalf("cleanup removed %d, want 5", removed)
	}
	recs, err = bob.ReadRange(0, 10)
	if err != nil {
		t.Fatal(err)
	}
	if len(recs) != 2 || recs[0].Seq != 8 {
		t.Fatalf("after cleanup next records: %+v", recs)
	}
}

// 重开后：已确认写入、进度、清理水位与幂等交接都保持；已确认数据不复活。
func TestReopenRestoresState(t *testing.T) {
	dir := t.TempDir()
	s, err := Open(dir, Config{CommitInterval: 2 * time.Millisecond})
	if err != nil {
		t.Fatal(err)
	}
	if err := s.CreateStation("S1"); err != nil {
		t.Fatal(err)
	}
	r := mustHandoff(t, s, "S1", "alice", "k1")
	for i := 0; i < 20; i++ {
		mustAppend(t, s, "S1", fmt.Sprintf("v%d", i))
	}
	if err := r.Ack(10); err != nil {
		t.Fatal(err)
	}
	if err := r.Release(); err != nil {
		t.Fatal(err)
	}
	if _, err := s.Cleanup("S1"); err != nil {
		t.Fatal(err)
	}
	if err := s.Close(); err != nil {
		t.Fatal(err)
	}

	s2, err := Open(dir, Config{CommitInterval: 2 * time.Millisecond})
	if err != nil {
		t.Fatal(err)
	}
	defer s2.Close()
	st := s2.Stats().Stations[0]
	if st.Progress != 10 || st.Trim != 10 {
		t.Fatalf("restored progress=%d trim=%d", st.Progress, st.Trim)
	}
	// 已确认（被清理）的数据不能复活：读取必须从 seq 10 开始。
	rr, err := s2.Handoff("S1", "carol", "k2")
	if err != nil {
		t.Fatal(err)
	}
	recs, err := rr.ReadRange(0, 100)
	if err != nil {
		t.Fatal(err)
	}
	if len(recs) != 10 || recs[0].Seq != 10 {
		t.Fatalf("revived trimmed data or wrong range: %+v", recs)
	}
	// 幂等键在重开后仍然有效：重复交接不产生第二代。
	r2, err := s2.Handoff("S1", "carol", "k2")
	if err != nil {
		t.Fatal(err)
	}
	if r2.id != rr.id || r2.epoch != rr.epoch {
		t.Fatalf("handoff key lost after reopen: %+v vs %+v", rr, r2)
	}
	if st := s2.Stats().Stations[0]; st.Epoch != 2 {
		t.Fatalf("epoch after reopen = %d, want 2", st.Epoch)
	}
}

// 恢复时的 WAL 尾部残片被截断，已确认写入完整保留。
func TestReopenTruncatesTailFragment(t *testing.T) {
	dir := t.TempDir()
	s, err := Open(dir, Config{CommitInterval: 2 * time.Millisecond})
	if err != nil {
		t.Fatal(err)
	}
	if err := s.CreateStation("S1"); err != nil {
		t.Fatal(err)
	}
	r := mustHandoff(t, s, "S1", "alice", "k1")
	mustAppend(t, s, "S1", "keep-1")
	mustAppend(t, s, "S1", "keep-2")
	if err := r.Ack(1); err != nil {
		t.Fatal(err)
	}
	if err := s.Close(); err != nil {
		t.Fatal(err)
	}
	// 在 WAL 末尾追加一段未接上的记录残片（模拟断电时写到一半）。
	walf := filepath.Join(dir, walName)
	f, err := os.OpenFile(walf, os.O_WRONLY|os.O_APPEND, 0o600)
	if err != nil {
		t.Fatal(err)
	}
	f.Write(encodeRecord(walMagic, record{txn: 999, kind: recGenesis, payload: encGenesis("GHOST")})[:12])
	f.Close()

	s2, err := Open(dir, Config{CommitInterval: 2 * time.Millisecond})
	if err != nil {
		t.Fatalf("reopen with tail fragment: %v", err)
	}
	defer s2.Close()
	if _, ok := s2.Stats().Stations[0].Name, true; !ok {
		t.Fatal("no station")
	}
	recs, err := s2.Handoff("S1", "bob", "k2")
	if err != nil {
		t.Fatal(err)
	}
	got, err := recs.ReadRange(0, 10)
	if err != nil {
		t.Fatal(err)
	}
	if len(got) != 2 || string(got[0].Data) != "keep-1" {
		t.Fatalf("acknowledged writes lost: %+v", got)
	}
	if st := s2.Stats().Stations[0]; st.Progress != 1 {
		t.Fatalf("progress = %d, want 1", st.Progress)
	}
	// 幽灵工位不应出现。
	for _, st := range s2.Stats().Stations {
		if st.Name == "GHOST" {
			t.Fatal("tail fragment was applied")
		}
	}
}

// 并发：四工位同时写入与确认，交接穿插进行，最终状态自洽。
func TestConcurrentFourStations(t *testing.T) {
	dir := t.TempDir()
	s := openTest(t, dir, Config{CommitInterval: 5 * time.Millisecond})
	stations := []string{"W1", "W2", "W3", "W4"}
	for _, name := range stations {
		if err := s.CreateStation(name); err != nil {
			t.Fatal(err)
		}
	}
	const perStation = 2000
	var wg sync.WaitGroup
	for si, st := range stations {
		wg.Add(1)
		go func(si int, st string) {
			defer wg.Done()
			r := mustHandoff(t, s, st, fmt.Sprintf("owner-%d", si), fmt.Sprintf("boot-%d", si))
			const batch = 100
			for i := 0; i < perStation; i += batch {
				datas := make([][]byte, batch)
				for k := range datas {
					datas[k] = bytes.Repeat([]byte{byte(si)}, 32)
				}
				if _, err := s.AppendBatch(st, datas); err != nil {
					t.Errorf("append %s: %v", st, err)
					return
				}
				// 每批确认一次，模拟持续的读取与确认。
				if err := r.Ack(uint64(i + batch)); err != nil {
					t.Errorf("ack %s: %v", st, err)
					return
				}
			}
		}(si, st)
	}
	wg.Wait()
	for _, st := range stations {
		sn := s.Stats()
		var found *StationStats
		for i := range sn.Stations {
			if sn.Stations[i].Name == st {
				found = &sn.Stations[i]
			}
		}
		if found == nil || found.Progress != perStation || found.NextSeq != perStation {
			t.Fatalf("station %s: %+v", st, found)
		}
	}
}
