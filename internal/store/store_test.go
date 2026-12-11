package store_test

import (
	"os"
	"path/filepath"
	"strings"
	"testing"

	"colcheck/internal/parse"
	"colcheck/internal/store"
)

// TestSpoolMigrationAndCleanup 强制阈值为 0，确认节点迁移到磁盘后
// 仍可完整顺序回读，且 Close 删除全部临时文件。
func TestSpoolMigrationAndCleanup(t *testing.T) {
	dir := t.TempDir()
	store.SetMemThreshold(0)
	t.Cleanup(func() { store.SetMemThreshold(40000) })

	st := store.New(dir)
	pos := parse.Pos{Roll: 7, Line: 3, Offset: 99, Col: 2}
	st.AppendBegin(parse.KindFlip, 3, pos)
	for i := 0; i < 200; i++ {
		st.AppendRow("右", []parse.Segment{
			{Name: "蓝", Width: int64(10 + i)},
			{Name: "红", Width: int64(90 - i)},
		}, pos)
	}
	st.AppendEnd(201, 0, 200, 600, parse.KindFlip, 3, pos)

	if st.Len() != 202 {
		t.Fatalf("节点数错误: %d", st.Len())
	}
	// 顺序回读全部织行，校验窗口缓存的跨行连续性。
	rows := 0
	for id := int64(1); id <= 200; id++ {
		n, err := st.Get(id)
		if err != nil {
			t.Fatalf("Get(%d): %v", id, err)
		}
		if n.Dir != "右" || len(n.Segs) != 2 || n.Segs[0].Name != "蓝" {
			t.Fatalf("节点 %d 回读错误: %+v", id, n)
		}
		if n.Pos.Roll != 7 || n.Pos.Line != 3 || n.Pos.Offset != 99 || n.Pos.Col != 2 {
			t.Fatalf("节点 %d 位置回读错误: %+v", id, n.Pos)
		}
		rows++
	}
	if rows != 200 {
		t.Fatalf("回读织行数 %d", rows)
	}
	begin, err := st.Get(0)
	if err != nil || begin.EndID != 201 || begin.IsEnd {
		t.Fatalf("Begin 回填错误: %+v err=%v", begin, err)
	}
	end, err := st.Get(201)
	if err != nil || !end.IsEnd || end.BeginID != 0 || end.RowCount != 600 {
		t.Fatalf("End 回读错误: %+v err=%v", end, err)
	}

	entries, _ := os.ReadDir(dir)
	before := len(entries)
	if before == 0 {
		t.Fatalf("阈值0 应产生临时文件")
	}
	if err := st.Close(); err != nil {
		t.Fatalf("Close: %v", err)
	}
	entries, _ = os.ReadDir(dir)
	for _, e := range entries {
		if strings.HasPrefix(e.Name(), "colcheck-") {
			t.Fatalf("临时文件未清理: %s", filepath.Join(dir, e.Name()))
		}
	}
}
