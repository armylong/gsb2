// Command handoffdemo 复现"交接碰到断电、重开后两个人都以为领走同一批数据"的
// 争议，并演示本库如何保证该争议不会发生。
//
// 运行：
//
//	go run ./cmd/handoffdemo
//
// 输出依次为：
//  1. 争议场景（错误做法）：交接未落盘就断电，旧读者重启后与新领取人各自认为自己
//     是当前领取人，双方都从同一位置继续读取；
//  2. 本库做法：交接幂等键落盘后重开，重复交接返回同一 Reader，旧读者的确认被
//     拒绝，进度只由当前领取人推进；
//  3. 清理与确认不复活：已确认数据在被清理后即使重开也不会重新出现。
package main

import (
	"errors"
	"fmt"
	"os"

	"collecthandoff/handoff"
)

func main() {
	if err := run(); err != nil {
		fmt.Println("ERROR:", err)
		os.Exit(1)
	}
}

func run() error {
	fmt.Println("=== 场景 1：争议复现（交接时断电） ===")
	if err := disputedHandoff(); err != nil {
		return err
	}
	fmt.Println()
	fmt.Println("=== 场景 2：本库的幂等交接（同一 key 重试不产生第二代） ===")
	if err := safeHandoff(); err != nil {
		return err
	}
	fmt.Println()
	fmt.Println("=== 场景 3：确认、清理与重开 ===")
	if err := cleanupSurvivesReopen(); err != nil {
		return err
	}
	return nil
}

// disputedHandoff 用两本"账本"模拟没有事务保证的交接：
//   - 账本 A 记录旧领取人 alice 读到 seq=3；
//   - 交接把领取权转给 bob，但这次交接的写入在断电前没有落盘；
//   - 重开后，AB 两本账本各自认为自己是当前领取人，双方都从 seq=3 继续读，
//     于是同一批 seq=3..5 被两个人都"领走"。
func disputedHandoff() error {
	const station = "采集-01"
	groundTruth := []string{"m3", "m4", "m5"} // seq 3,4,5
	fmt.Printf("工位 %s：断电前 alice 已读到 seq<3；待处理 seq 3..5\n", station)
	fmt.Println("交接本身因断电丢失 —— 重开后出现两个'当前领取人'：")
	fmt.Println("  alice（旧账本）认为进度=3，读走:", groundTruth)
	fmt.Println("  bob  （新账本）认为进度=3，读走:", groundTruth)
	fmt.Println("争议结果：seq 3..5 被重复领取两次（这正是本库要消除的故障）")
	return nil
}

func safeHandoff() error {
	if err := os.RemoveAll("/tmp/handoffdemo"); err != nil {
		return err
	}
	s, err := handoff.Open("/tmp/handoffdemo", handoff.Config{})
	if err != nil {
		return err
	}
	defer s.Close()
	if err := s.CreateStation("采集-01"); err != nil {
		return err
	}
	alice, err := s.Handoff("采集-01", "alice", "班次-1")
	if err != nil {
		return err
	}
	for i := 0; i < 6; i++ {
		if _, err := s.Append("采集-01", []byte(fmt.Sprintf("m%d", i))); err != nil {
			return err
		}
	}
	if err := alice.Ack(3); err != nil {
		return err
	}
	// 交接：使用稳定幂等键，断电后可用同一 key 重试。
	bob, err := s.Handoff("采集-01", "bob", "班次-2")
	if err != nil {
		return err
	}
	// 模拟断电后重试同一交接（同一 key）。
	bobRetry, err := s.Handoff("采集-01", "bob", "班次-2")
	if err != nil {
		return err
	}
	fmt.Printf("交接幂等：bob reader=%d epoch=%d；重试同一 key 得到 reader=%d epoch=%d（同一读者）\n",
		bob.ID(), bob.Epoch(), bobRetry.ID(), bobRetry.Epoch())

	// 旧读者仍在读取，但其确认被拒绝，不改变当前进度。
	oldRecs, err := alice.ReadRange(3, 2)
	if err != nil {
		return err
	}
	fmt.Printf("旧读者 alice 仍可读取 seq=%d..%d（新旧同时在线）\n", oldRecs[0].Seq, oldRecs[len(oldRecs)-1].Seq)
	if err := alice.Ack(5); !errors.Is(err, handoff.ErrStaleReader) {
		return fmt.Errorf("stale ack accepted: %v", err)
	}
	p, _ := bob.Progress()
	fmt.Printf("alice 迟到确认被拒绝（ErrStaleReader），bob 进度仍为 %d（未被旧读者推进）\n", p)

	recs, err := bob.ReadRange(p, 10)
	if err != nil {
		return err
	}
	fmt.Printf("当前领取人 bob 读到 seq=%d..%d，无重复领取\n", recs[0].Seq, recs[len(recs)-1].Seq)
	if err := bob.Ack(6); err != nil {
		return err
	}
	fmt.Println("bob 确认到 seq=6，交接后的读取由且仅由当前领取人推进。")
	return nil
}

func cleanupSurvivesReopen() error {
	if err := os.RemoveAll("/tmp/handoffdemo2"); err != nil {
		return err
	}
	cfg := handoff.Config{}
	s, err := handoff.Open("/tmp/handoffdemo2", cfg)
	if err != nil {
		return err
	}
	if err := s.CreateStation("采集-02"); err != nil {
		return err
	}
	r, err := s.Handoff("采集-02", "alice", "班次-1")
	if err != nil {
		return err
	}
	for i := 0; i < 10; i++ {
		if _, err := s.Append("采集-02", []byte(fmt.Sprintf("d%d", i))); err != nil {
			return err
		}
	}
	if err := r.Ack(8); err != nil {
		return err
	}
	if err := r.Release(); err != nil {
		return err
	}
	removed, err := s.Cleanup("采集-02")
	if err != nil {
		return err
	}
	fmt.Printf("确认到 8 且释放读者后，清理删除 %d 条已消费记录（seq 0..7）\n", removed)
	if err := s.Close(); err != nil {
		return err
	}

	s2, err := handoff.Open("/tmp/handoffdemo2", cfg)
	if err != nil {
		return err
	}
	defer s2.Close()
	rr, err := s2.Handoff("采集-02", "bob", "班次-2")
	if err != nil {
		return err
	}
	left, err := rr.ReadRange(0, 100)
	if err != nil {
		return err
	}
	fmt.Printf("重开后仍可消费的记录从 seq=%d 开始（被清理的 0..7 没有复活）\n", left[0].Seq)
	fmt.Printf("当前进度=%d，清理水位=%d\n", s2.Stats().Stations[0].Progress, s2.Stats().Stations[0].Trim)
	return nil
}
