// Command relib drives the revision store from the command line, mirroring the
// book repair room workflow: multi-key confirmations, aborts, named reading
// snapshots with jump bookmarks, recovery inspection and garbage collection.
package main

import (
	"errors"
	"flag"
	"fmt"
	"os"
	"path/filepath"

	relib "relib"
	"relib/internal/codes"
)

func main() {
	if len(os.Args) < 2 {
		usage()
		os.Exit(2)
	}
	cmd := os.Args[1]
	fs := flag.NewFlagSet(cmd, flag.ExitOnError)
	dir := fs.String("dir", "relib-data", "store directory")
	if err := fs.Parse(os.Args[2:]); err != nil {
		os.Exit(2)
	}

	var err error
	switch cmd {
	case "demo":
		err = runDemo(*dir)
	case "info":
		err = runInfo(*dir)
	default:
		usage()
		os.Exit(2)
	}
	if err != nil {
		fmt.Fprintf(os.Stderr, "relib: %v\n", err)
		os.Exit(1)
	}
}

func usage() {
	fmt.Fprint(os.Stderr, `usage: relib <command> [-dir DIR] [args...]

commands:
  demo   run the end-to-end repair-room scenario and print each step
  info   open the store and print recovery report + stats
`)
}

func openStore(dir string) (*relib.Store, relib.RecoveryReport, error) {
	return relib.Open(dir, relib.Options{SyncCommit: true})
}

func locFlag(book uint64, vol, page, slot uint32, kind byte) relib.Location {
	return relib.Location{BookID: book, VolumeID: vol, Page: page, Slot: slot, Kind: kind}
}

func runDemo(dir string) error {
	if err := os.MkdirAll(filepath.Dir(filepath.Join(dir, "x")), 0o755); err != nil {
		return err
	}
	s, rep, err := openStore(dir)
	if err != nil {
		return err
	}
	fmt.Printf("打开库 %s\n", dir)
	if rep.TornTail != nil {
		fmt.Printf("  恢复发现破损尾部: %v\n", rep.TornTail)
	} else {
		fmt.Printf("  恢复边界可信: 已确认事务=%d 应用版本=%d 丢弃事务=%d 可信seq=%d\n",
			rep.CommittedTxns, rep.AppliedVersions, rep.DiscardedTxns, rep.TrustedSeq)
	}
	defer s.Close()

	// --- Requirement 1: one confirmation, multiple positions ---------------
	tx, err := s.Begin(7)
	must(err)
	must(s.Put(tx, relib.Revision{Loc: locFlag(1, 1, 10, 0, codes.KindText), Text: "卷一第十页 文字校订", Revision: 1}))
	must(s.Put(tx, relib.Revision{Loc: locFlag(1, 1, 10, 1, codes.KindDamage), Text: "纸边缺损 标注", Note: "页脚缺角", Revision: 1}))
	must(s.Put(tx, relib.Revision{Loc: locFlag(1, 1, 11, 0, codes.KindText), Text: "次页文字", Revision: 1}))
	seq, err := s.Commit(tx)
	must(err)
	fmt.Printf("1) 修复员7 一次确认三处修订 -> seq=%d\n", seq)

	// Two overlapping repairers, explainable order + attributed cancel.
	txA, _ := s.Begin(11)
	txB, _ := s.Begin(12)
	hot := locFlag(1, 1, 10, 0, codes.KindText)
	must(s.Put(txA, relib.Revision{Loc: hot, Text: "修复员11 的二次校订", Revision: 2}))
	must(s.Put(txB, relib.Revision{Loc: hot, Text: "修复员12 的重叠校订", Revision: 2}))
	seqA, err := s.Commit(txA)
	must(err)
	fmt.Printf("2) 重叠改动: 修复员11 先确认 seq=%d\n", seqA)
	if _, err := s.Commit(txB); err != nil {
		fmt.Printf("   修复员12 收到可解释冲突并归属取消: %v\n", err)
	}
	// A half-way cancel leaves nothing behind.
	txC, _ := s.Begin(13)
	must(s.Put(txC, relib.Revision{Loc: locFlag(1, 1, 12, 0, codes.KindDamage), Text: "半路取消的标记"}))
	must(s.Abort(txC, "repairer-cancelled-midway"))
	fmt.Println("   修复员13 半路取消，其标记从不外显")

	// --- Requirement 2: named reading snapshots + jump ----------------------
	jump := locFlag(1, 1, 10, 0, codes.KindText)
	snap, err := s.SaveSnapshot("读者-甲", jump)
	must(err)
	reader, err := s.OpenReader("读者-甲")
	must(err)
	fmt.Printf("3) 保存读版本 读者-甲 seq=%d 书签=书1/册1/页10\n", snap.Seq)

	// Newer committed content must not leak into the open reader.
	commit(s, 1, relib.Revision{Loc: hot, Text: "读者打开之后的新校订", Revision: 3})
	old, err := reader.Get(hot)
	must(err)
	fresh, err := s.Get(hot)
	must(err)
	fmt.Printf("   老读者看到 %q，最新视图看到 %q（待确认/后确认内容不串读）\n", old.Text, fresh.Text)
	must(reader.Close())

	// --- Requirement 4: GC while long-open readers exist --------------------
	must(s.Flush())
	// Open a second long reader to pin an older view, then add more versions.
	pinned, err := s.OpenReader("读者-甲")
	must(err)
	for i := 4; i <= 6; i++ {
		commit(s, 1, relib.Revision{Loc: hot, Text: fmt.Sprintf("持续更正 #%d", i), Revision: uint64(i)})
	}
	must(s.Flush())
	wm := s.GCWatermark()
	gc, err := s.CollectGarbage()
	must(err)
	fmt.Printf("4) 长开读者把 GC 水位 pin 在 seq=%d；本轮回收旧版本=%d 字节=%d\n",
		wm, gc.VersionsRemoved, gc.BytesReclaimed)
	still, err := pinned.Get(hot)
	must(err)
	fmt.Printf("   长开读者仍读到其视图值 %q；GC 台账记录旧版本失效位置\n", still.Text)
	for _, e := range s.GCHistory() {
		fmt.Printf("   GC事件#%d 水位=%d 回收版本=%d\n", e.ID, e.Watermark, e.VersionsRemoved)
	}
	must(pinned.Close())

	fmt.Println("5) 数据在 WAL(CRC帧)+清单+SSTable 中持久化；重开由 info 命令验证可信边界")
	return nil
}

func runInfo(dir string) error {
	s, rep, err := relib.Open(dir, relib.Options{})
	if err != nil {
		return err
	}
	defer s.Close()
	fmt.Printf("目录: %s\n", dir)
	fmt.Printf("恢复: 已确认事务=%d 应用版本=%d 丢弃=%d 可信seq=%d\n",
		rep.CommittedTxns, rep.AppliedVersions, rep.DiscardedTxns, rep.TrustedSeq)
	if rep.TornTail != nil {
		fmt.Printf("破损尾部: %v\n", rep.TornTail)
	}
	st := s.Stats()
	fmt.Printf("统计: SST=%d 内存表条目=%d 缓存字节=%d 在读读者=%d 活跃事务=%d 下一个seq=%d\n",
		st.Tables, st.MemtableEntries, st.CacheBytes, st.OpenReaders, st.ActiveTxns, st.NextSeq)
	fmt.Printf("快照: %d 个; GC台账: %d 条\n", len(s.ListSnapshots()), len(s.GCHistory()))
	return nil
}

func commit(s *relib.Store, author uint64, revs ...relib.Revision) uint64 {
	tx, err := s.Begin(author)
	must(err)
	for _, r := range revs {
		must(s.Put(tx, r))
	}
	seq, err := s.Commit(tx)
	must(err)
	return seq
}

func must(err error) {
	if err != nil && !errors.Is(err, relib.ErrNoSuchEntry) {
		panic(err)
	}
}
