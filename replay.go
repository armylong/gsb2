package transitstore

import (
	"errors"
	"fmt"
	"io"

	"transitstore/internal/workorder"
)

// ReplayOptions 控制工单重放行为。
type ReplayOptions struct {
	// BatchSize 是每次发布打包的站序变更数。
	BatchSize int
	// PinEvery 每发布多少次做一次命名保留（"replay-N"）并触发清理；
	// <=0 表示只在结束时清理一次。
	PinEvery int
	// OnPublish 在每次成功发布后回调，供外部生成报表；回调看到的
	// Receipt 与库内状态严格同版。
	OnPublish func(rc Receipt)
}

// ReplayReport 汇总一次重放的结果。
type ReplayReport struct {
	Operations uint64
	Publishes  uint64
	StartRev   uint64
	EndRev     uint64
	FinalFloor uint64
}

// ReplayWorkOrder 从头部版本顺序重放工单。每条变更作用在指定线路的
// 当前站序上；每 BatchSize 条打包成一次发布。发布之间按 PinEvery
// 建立保留点并清理未保留历史，保证外部报表始终落在仍保留的版本上。
func (db *DB) ReplayWorkOrder(woPath string, opts ReplayOptions) (ReplayReport, error) {
	if opts.BatchSize <= 0 {
		opts.BatchSize = 1024
	}
	r, err := workorder.Open(woPath)
	if err != nil {
		return ReplayReport{}, err
	}
	defer r.Close()

	report := ReplayReport{StartRev: db.Head()}
	var batch []workorder.Change
	publishesSincePin := 0
	pinSeq := 0
	prevPin := "" // 上一个滚动锚点，建立新锚点后释放，避免保留集无限膨胀。

	// rotateRetention 在当前 head 建立新锚点、释放旧锚点并清理，
	// 使可读下界随发布持续前移，而外部报表始终落在仍保留的版本上。
	rotateRetention := func() error {
		pinSeq++
		name := fmt.Sprintf("replay-%d", pinSeq)
		head := db.Head()
		if err := db.Pin(name, head); err != nil {
			return err
		}
		if prevPin != "" {
			if err := db.Unpin(prevPin); err != nil {
				return err
			}
		}
		if _, err := db.Cleanup(); err != nil {
			return err
		}
		prevPin = name
		return nil
	}

	flush := func() error {
		if len(batch) == 0 {
			return nil
		}
		changed, err := db.applyBatch(batch, opts.OnPublish)
		if err != nil {
			return err
		}
		batch = batch[:0]
		if !changed {
			// 整批都被容错规则跳过：不产生发布，也不算错误。
			return nil
		}
		report.Publishes++
		publishesSincePin++
		if opts.PinEvery > 0 && publishesSincePin >= opts.PinEvery {
			if err := rotateRetention(); err != nil {
				return err
			}
			publishesSincePin = 0
		}
		return nil
	}

	for {
		c, err := r.Next()
		if errors.Is(err, io.EOF) {
			break
		}
		if err != nil {
			return report, err
		}
		batch = append(batch, c)
		report.Operations++
		if len(batch) >= opts.BatchSize {
			if err := flush(); err != nil {
				return report, err
			}
		}
	}
	if err := flush(); err != nil {
		return report, err
	}
	// 收尾：把锚点滚动到最终版本并清理，确保未保留历史不残留。
	if db.Head() > 0 {
		if err := rotateRetention(); err != nil {
			return report, err
		}
	}
	report.EndRev = db.Head()
	report.FinalFloor, _ = db.RetainedRevisions()
	return report, nil
}

// applyBatch 把一批工单变更转成一个 ChangeSet 并发布。返回 changed=false
// 表示整批都被容错规则跳过、没有产生任何发布。
// 每条变更先读取目标线路的当前站序（登记 OCC 读集），在内存中变换后
// 连同受影响站点一起写回；发布仍走标准 OCC 与引用完整性校验。
func (db *DB) applyBatch(changes []workorder.Change, onPublish func(Receipt)) (bool, error) {
	ed, err := db.EditHead()
	if err != nil {
		return false, err
	}
	// 按线路聚合，一条线路在一个批次里只产生一次 Upsert。
	type routeState struct {
		name    string
		stops   []string
		touched bool
	}
	routes := make(map[string]*routeState)
	ensureRoute := func(id string) (*routeState, error) {
		if rs, ok := routes[id]; ok {
			return rs, nil
		}
		r, ok, err := ed.ReadRoute(id)
		if err != nil {
			return nil, err
		}
		rs := &routeState{}
		if ok {
			rs.name = r.Name
			rs.stops = append([]string(nil), r.StopIDs...)
		} else {
			return nil, fmt.Errorf("%w: work order targets unknown route %q",
				ErrInvalidChange, id)
		}
		routes[id] = rs
		return rs, nil
	}

	cs := NewChangeSet()
	for _, c := range changes {
		rs, err := ensureRoute(c.RouteID)
		if err != nil {
			return false, err
		}
		switch c.Op {
		case workorder.OpInsertStop:
			// 已在站序中则跳过，避免 UpsertRoute 的重复站序校验失败。
			if indexOf(rs.stops, c.StopID) >= 0 {
				continue
			}
			pos := clampPos(c.Position, len(rs.stops))
			rs.stops = insertAt(rs.stops, pos, c.StopID)
		case workorder.OpRemoveStop:
			// 不在站序中是确定性的空操作；保留至少一个站，避免空线路。
			if len(rs.stops) <= 1 || indexOf(rs.stops, c.StopID) < 0 {
				continue
			}
			rs.stops = removeFirst(rs.stops, c.StopID)
		case workorder.OpMoveStop:
			// 不在站序中时退化为插入；存在时先移除再落位。
			if indexOf(rs.stops, c.StopID) < 0 {
				pos := clampPos(c.Position, len(rs.stops))
				rs.stops = insertAt(rs.stops, pos, c.StopID)
			} else {
				rs.stops = removeFirst(rs.stops, c.StopID)
				pos := clampPos(c.Position, len(rs.stops))
				rs.stops = insertAt(rs.stops, pos, c.StopID)
			}
		case workorder.OpSwapStops:
			// 自交换是确定性空操作；任一站点不在站序中则跳过。
			if c.StopID == c.StopID2 ||
				indexOf(rs.stops, c.StopID) < 0 || indexOf(rs.stops, c.StopID2) < 0 {
				continue
			}
			if err := swapStops(rs.stops, c.StopID, c.StopID2); err != nil {
				return false, err
			}
		default:
			return false, fmt.Errorf("%w: unknown work-order op %d", ErrInvalidChange, c.Op)
		}
		rs.touched = true
	}
	anyTouched := false
	for id, rs := range routes {
		if !rs.touched {
			continue
		}
		anyTouched = true
		if err := cs.UpsertRoute(Route{ID: id, Name: rs.name, StopIDs: rs.stops}); err != nil {
			return false, err
		}
	}
	if !anyTouched {
		return false, nil
	}
	rc, err := ed.Commit(cs)
	if err != nil {
		return false, err
	}
	if onPublish != nil {
		onPublish(rc)
	}
	return true, nil
}

// clampPos 把工单里的位置归一化到合法插入区间 [0, n]。
// -1 以及其他负值表示追加到末尾；超过长度同样夹到末尾。
func clampPos(p int32, n int) int {
	pos := int(p)
	if pos < 0 {
		return n
	}
	if pos > n {
		return n
	}
	return pos
}

func indexOf(stops []string, id string) int {
	for i, s := range stops {
		if s == id {
			return i
		}
	}
	return -1
}

func insertAt(stops []string, pos int, id string) []string {
	stops = append(stops, "")
	copy(stops[pos+1:], stops[pos:])
	stops[pos] = id
	return stops
}

func removeFirst(stops []string, id string) []string {
	for i, s := range stops {
		if s == id {
			return append(stops[:i], stops[i+1:]...)
		}
	}
	return stops
}

func swapStops(stops []string, a, b string) error {
	if a == b {
		return nil
	}
	ia, ib := -1, -1
	for i, s := range stops {
		if s == a {
			ia = i
		}
		if s == b {
			ib = i
		}
	}
	if ia < 0 || ib < 0 {
		return fmt.Errorf("%w: swap missing stop %q or %q", ErrInvalidChange, a, b)
	}
	stops[ia], stops[ib] = stops[ib], stops[ia]
	return nil
}
