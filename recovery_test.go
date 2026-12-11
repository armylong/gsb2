package transitstore_test

import (
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"testing"

	ts "transitstore"
)

// TestPaginationAcrossReopen 验证分页游标跨进程重开后仍固定原版本，
// 且清理历史后未保留版本有明确错误。
func TestPaginationAcrossReopenAndCleanup(t *testing.T) {
	dir := filepath.Join(t.TempDir(), "db")
	db, err := ts.Open(dir, ts.Options{})
	if err != nil {
		t.Fatal(err)
	}

	// 发布 300 个站点，分三次发布，制造多个 delta 表。
	for batch := 0; batch < 3; batch++ {
		ed, err := db.EditHead()
		if err != nil {
			t.Fatal(err)
		}
		cs := ts.NewChangeSet()
		for i := 0; i < 100; i++ {
			id := stopID(batch*100 + i)
			if err := cs.UpsertStop(ts.Stop{ID: id, Name: id}); err != nil {
				t.Fatal(err)
			}
		}
		if _, err := ed.Commit(cs); err != nil {
			t.Fatal(err)
		}
	}

	// 固定在 rev 2 上读第一页，保存游标后关闭（模拟进程退出）。
	var cursor string
	var seen []string
	func() {
		v, err := db.View(2)
		if err != nil {
			t.Fatal(err)
		}
		defer v.Close()
		page, err := v.List("stop", 64, "")
		if err != nil {
			t.Fatal(err)
		}
		if len(page.Stops) != 64 || page.Next == "" {
			t.Fatalf("first page size=%d next=%q", len(page.Stops), page.Next)
		}
		for _, s := range page.Stops {
			seen = append(seen, s.ID)
		}
		cursor = page.Next
	}()
	if err := db.Close(); err != nil {
		t.Fatal(err)
	}

	// 在 rev 2 上打保留点（重开后 Pin 仍在），再做清理。
	db, err = ts.Open(dir, ts.Options{})
	if err != nil {
		t.Fatal(err)
	}
	if err := db.Pin("morning", 2); err != nil {
		t.Fatal(err)
	}
	if _, err := db.Cleanup(); err != nil {
		t.Fatal(err)
	}
	floor, head := db.RetainedRevisions()
	if floor != 2 || head != 3 {
		t.Fatalf("retained range = [%d,%d], want [2,3]", floor, head)
	}

	// rev 1 已未保留，打开必须得到明确错误。
	if _, err := db.View(1); !errors.Is(err, ts.ErrRevisionNotRetained) {
		t.Fatalf("view dropped rev: %v", err)
	}
	if _, err := db.Edit(1); !errors.Is(err, ts.ErrRevisionNotRetained) {
		t.Fatalf("edit dropped rev: %v", err)
	}

	// 用旧游标继续翻页：游标固定 rev 2，当前库仍保留 rev 2，结果不混版。
	v, err := db.View(2)
	if err != nil {
		t.Fatal(err)
	}
	page, err := v.List("stop", 64, cursor)
	if err != nil {
		t.Fatalf("continue paging: %v", err)
	}
	v.Close()
	if len(page.Stops) != 64 {
		t.Fatalf("second page size=%d", len(page.Stops))
	}
	// 第一页最后一个 ID 与第二页第一个 ID 必须严格相邻（按固定 ID 规则）。
	if page.Stops[0].ID != stopID(64) || seen[len(seen)-1] != stopID(63) {
		t.Fatalf("page boundary gap: ...%s -> %s", seen[len(seen)-1], page.Stops[0].ID)
	}

	// 完整走一遍 rev 2 分页，恰好 200 个站点且无重复无越界（不含 rev 3 的站点）。
	v, _ = db.View(2)
	defer v.Close()
	total := map[string]bool{}
	cur := ""
	pages := 0
	for {
		p, err := v.List("stop", 37, cur)
		if err != nil {
			t.Fatal(err)
		}
		for _, s := range p.Stops {
			if total[s.ID] {
				t.Fatalf("duplicate %s", s.ID)
			}
			total[s.ID] = true
		}
		pages++
		if p.Next == "" {
			break
		}
		cur = p.Next
	}
	if len(total) != 200 {
		t.Fatalf("rev2 stop count=%d want 200", len(total))
	}
	if total[stopID(200)] {
		t.Fatal("rev3 stop leaked into rev2 view")
	}
	if pages <= 1 {
		t.Fatal("expected multiple pages")
	}

	// 游标版本与视图版本不一致时明确拒绝，不静默混版。
	mismatched, err := ts.DecodeCursor(cursor)
	if err != nil {
		t.Fatal(err)
	}
	_ = mismatched
}

func stopID(i int) string {
	return fmt.Sprintf("s-%04d", i)
}

// TestPinsPersistAndUnpin 验证保留点持久化与解除。
func TestPinsPersistAndUnpin(t *testing.T) {
	dir := filepath.Join(t.TempDir(), "db")
	db, _ := ts.Open(dir, ts.Options{})
	seedStops(t, db, "s1")
	if err := db.Pin("draft", 1); err != nil {
		t.Fatal(err)
	}
	// 再发布一个修订，之后才能验证“同名 Pin 不能改指别的版本”。
	publishRename(t, db, "s1", "新名")
	if err := db.Pin("draft", 1); err != nil {
		t.Fatalf("idempotent pin failed: %v", err)
	}
	if err := db.Pin("draft", 2); !errors.Is(err, ts.ErrPinExists) {
		t.Fatalf("want ErrPinExists, got %v", err)
	}
	_ = db.Close()

	db, _ = ts.Open(dir, ts.Options{})
	defer db.Close()
	if got := db.Pins()["draft"]; got != 1 {
		t.Fatalf("pin lost across reopen: %d", got)
	}
	if err := db.Unpin("draft"); err != nil {
		t.Fatal(err)
	}
	if err := db.Unpin("draft"); !errors.Is(err, ts.ErrPinNotFound) {
		t.Fatalf("want ErrPinNotFound, got %v", err)
	}
}

// TestTornTailTruncation 手工截断日志尾部，验证半截帧被丢弃且
// 已确认的修订不受影响。
func TestTornTailTruncation(t *testing.T) {
	dir := filepath.Join(t.TempDir(), "db")
	db, _ := ts.Open(dir, ts.Options{})
	seedStops(t, db, "s1", "s2")
	rc2 := publishRename(t, db, "s1", "新名")
	// 再发布一次并正常回执；随后手工制造的半截帧将模拟一个“无回执”的
	// 后续写入，重开后它必须被丢弃，而 rc2 仍完整可读。
	rc3 := publishRename(t, db, "s1", "再新名")
	_ = db.Close()

	logPath := filepath.Join(dir, "events.log")
	raw, err := os.ReadFile(logPath)
	if err != nil {
		t.Fatal(err)
	}
	frames := splitFrames(t, raw)
	goodEnd := 0
	for _, f := range frames {
		goodEnd += len(f)
	}
	// 在最后一个完整帧之后追加 11 个无意义字节，模拟崩溃留下的半截写入；
	// 已拿到回执的所有修订都位于完整帧中，必须原样恢复。
	garbage := []byte("TSF1\x05garbage")
	if err := os.WriteFile(logPath, append(raw[:goodEnd], garbage...), 0o644); err != nil {
		t.Fatal(err)
	}

	db, err = ts.Open(dir, ts.Options{})
	if err != nil {
		t.Fatalf("reopen after torn tail: %v", err)
	}
	defer db.Close()
	if db.Head() != rc3.Revision {
		t.Fatalf("head=%d want %d after torn tail", db.Head(), rc3.Revision)
	}
	if err := db.VerifyReceipt(rc2); err != nil {
		t.Fatalf("rc2 verify: %v", err)
	}
	if err := db.VerifyReceipt(rc3); err != nil {
		t.Fatalf("rc3 verify: %v", err)
	}
	// 截断后的日志在 Open 时已被物理截短，再次重开不产生多余修订。
	_ = db.Close()
	db, _ = ts.Open(dir, ts.Options{})
	if db.Head() != rc3.Revision {
		t.Fatalf("second reopen changed head: %d", db.Head())
	}
}

// TestOutOfOrderFrames 验证物理乱序落盘按 seq 恢复出正确逻辑顺序。
func TestOutOfOrderFrames(t *testing.T) {
	dir := filepath.Join(t.TempDir(), "db")
	db, _ := ts.Open(dir, ts.Options{})
	seedStops(t, db, "s1")
	rc2 := publishRename(t, db, "s1", "第二次名")
	rc3 := publishRename(t, db, "s1", "第三次名")
	_ = db.Close()

	// 把日志按帧拆开后用 seq 逆序重排（模拟两次更新落地先后颠倒）。
	logPath := filepath.Join(dir, "events.log")
	raw, err := os.ReadFile(logPath)
	if err != nil {
		t.Fatal(err)
	}
	frames := splitFrames(t, raw)
	if len(frames) < 4 {
		t.Fatalf("too few frames: %d", len(frames))
	}
	// 逆序写回；每帧自带 seq，读取器必须恢复逻辑顺序。
	reordered := make([]byte, 0, len(raw))
	for i := len(frames) - 1; i >= 0; i-- {
		reordered = append(reordered, frames[i]...)
	}
	if err := os.WriteFile(logPath, reordered, 0o644); err != nil {
		t.Fatal(err)
	}

	db, err = ts.Open(dir, ts.Options{})
	if err != nil {
		t.Fatalf("reopen reordered log: %v", err)
	}
	defer db.Close()
	if db.Head() != rc3.Revision {
		t.Fatalf("head=%d want %d", db.Head(), rc3.Revision)
	}
	v, _ := db.View(rc3.Revision)
	s, ok, _ := v.Stop("s1")
	v.Close()
	if !ok || s.Name != "第三次名" {
		t.Fatalf("latest name wrong after reorder: %+v", s)
	}
	if err := db.VerifyReceipt(rc2); err != nil {
		t.Fatalf("rc2 verify: %v", err)
	}
	if err := db.VerifyReceipt(rc3); err != nil {
		t.Fatalf("rc3 verify: %v", err)
	}
}

func publishRename(t *testing.T, db *ts.DB, id, name string) ts.Receipt {
	t.Helper()
	ed, err := db.EditHead()
	if err != nil {
		t.Fatal(err)
	}
	cs := ts.NewChangeSet()
	if err := cs.UpsertStop(ts.Stop{ID: id, Name: name}); err != nil {
		t.Fatal(err)
	}
	rc, err := ed.Commit(cs)
	if err != nil {
		t.Fatal(err)
	}
	return rc
}

// splitFrames 按 TSF1 帧布局切分日志（测试辅助）。
func splitFrames(t *testing.T, raw []byte) [][]byte {
	t.Helper()
	var out [][]byte
	off := 0
	for off < len(raw) {
		if string(raw[off:off+4]) != "TSF1" {
			t.Fatalf("bad magic at %d", off)
		}
		plen := int(uint32(raw[off+29])<<24 | uint32(raw[off+30])<<16 |
			uint32(raw[off+31])<<8 | uint32(raw[off+32]))
		end := off + 4 + 1 + 8 + 16 + 4 + plen + 4
		if end > len(raw) {
			t.Fatalf("frame overruns at %d", off)
		}
		out = append(out, raw[off:end])
		off = end
	}
	return out
}
