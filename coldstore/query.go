package coldstore

import (
	bolt "go.etcd.io/bbolt"
)

// Snapshot 是库在某一个序列号上的一致性只读视图。
//
// bbolt 的读事务在整个生命周期内看到的都是打开那一刻的 B+Tree 根页，
// 写事务照常提交也不会改动它。因此一次整理翻页过程中，箱子列表、
// 各库位重量与全库总重永远来自同一份数据；分页之间不会出现“总数变了”。
// 用完必须调用 Close 归还读事务（defer 即可）。
type Snapshot struct {
	tx   *bolt.Tx
	seq  uint64 // 视图序列号（head 或调用方指定的历史时点）
	wm   uint64 // 打开时的留存水位
	head bool   // 是否为最新视图
}

// Head 打开最新视图。
func (s *Store) Head() (*Snapshot, error) {
	tx, err := s.db.Begin(false)
	if err != nil {
		return nil, err
	}
	return &Snapshot{
		tx:   tx,
		seq:  headSeq(tx),
		wm:   watermark(tx),
		head: true,
	}, nil
}

// ViewAt 打开指定签收时点（序列号）的历史视图。
// atSeq 必须晚于留存水位且不晚于当前 head；已被回收的时点返回 ErrSnapshotReclaimed。
func (s *Store) ViewAt(atSeq uint64) (*Snapshot, error) {
	tx, err := s.db.Begin(false)
	if err != nil {
		return nil, err
	}
	h := headSeq(tx)
	wm := watermark(tx)
	if atSeq > h {
		_ = tx.Rollback()
		return nil, errf(ErrNotFound, "时点 %d 尚未发生（当前最新 %d）", atSeq, h)
	}
	if atSeq <= wm {
		_ = tx.Rollback()
		return nil, errf(ErrSnapshotReclaimed, "时点 %d 已被留存回收（水位 %d）", atSeq, wm)
	}
	return &Snapshot{tx: tx, seq: atSeq, wm: wm}, nil
}

// Close 归还读事务。
func (sn *Snapshot) Close() error { return sn.tx.Rollback() }

// Seq 视图对应的签收序列号。
func (sn *Snapshot) Seq() uint64 { return sn.seq }

// Watermark 视图打开时的留存水位。
func (sn *Snapshot) Watermark() uint64 { return sn.wm }

// checkPoint 校验历史时点未被回收（head 视图始终合法）。
func (sn *Snapshot) checkPoint(atSeq uint64) error {
	if atSeq > sn.seq {
		return errf(ErrNotFound, "时点 %d 晚于本视图序列号 %d", atSeq, sn.seq)
	}
	if !sn.head && atSeq <= sn.wm {
		return ErrSnapshotReclaimed
	}
	return nil
}

// BoxAt 查询箱号在指定时点的状态（atSeq=0 表示本视图序列号）。
// 已结账离库的箱号返回 Alive=false；时点上尚不存在返回 ErrNotFound。
func (sn *Snapshot) BoxAt(boxID string, atSeq uint64) (*Box, error) {
	if atSeq == 0 {
		atSeq = sn.seq
	}
	if err := sn.checkPoint(atSeq); err != nil {
		return nil, err
	}
	bv, err := boxAt(sn.tx, boxID, atSeq)
	if err != nil {
		return nil, err
	}
	if bv == nil {
		return nil, errf(ErrNotFound, "箱号 %s 在时点 %d 不存在", boxID, atSeq)
	}
	return &Box{
		ID:           boxID,
		Alive:        bv.alive,
		WeightGrams:  bv.weight,
		Location:     bv.location,
		SinceSeq:     bv.seq,
		TimeUnixNano: bv.ts,
	}, nil
}

// LocationWeightAt 查某库位在指定时点的总重量（克，atSeq=0 表示本视图序列号）。
func (sn *Snapshot) LocationWeightAt(location string, atSeq uint64) (int64, error) {
	if atSeq == 0 {
		atSeq = sn.seq
	}
	if err := sn.checkPoint(atSeq); err != nil {
		return 0, err
	}
	return locWeightAt(sn.tx, location, atSeq)
}

// TotalWeightAt 查全库在指定时点的总重量（克）。
func (sn *Snapshot) TotalWeightAt(atSeq uint64) (int64, error) {
	if atSeq == 0 {
		atSeq = sn.seq
	}
	if err := sn.checkPoint(atSeq); err != nil {
		return 0, err
	}
	return totalWeightAt(sn.tx, atSeq)
}

// EventAt 读某笔提交事件（审计/对账用）。被回收的事件仍可读到，Tombstoned=true。
func (sn *Snapshot) EventAt(seq uint64) (*Event, error) {
	if seq == 0 || seq > sn.seq {
		return nil, errf(ErrNotFound, "事件 %d 不存在", seq)
	}
	v := sn.tx.Bucket(bkEvents).Get(u64Key(seq))
	if v == nil {
		return nil, errf(ErrNotFound, "事件 %d 不存在", seq)
	}
	return decodeEvent(v)
}

// Receipt 按幂等键读回原签收内容。已回收的签收同样可读（Reclaimed=true），
// 这是“回单丢失再重送”能确认新旧签收、且不会多算一次重量的依据。
func (sn *Snapshot) Receipt(stationID string, stationSeq uint64) (*Receipt, error) {
	v := sn.tx.Bucket(bkDedup).Get(dedupKey(stationID, stationSeq))
	if v == nil {
		return nil, errf(ErrNotFound, "称台 %s 流水 %d 无签收记录", stationID, stationSeq)
	}
	return decodeReceipt(v)
}

// BoxPage 是一次翻页的结果。
type BoxPage struct {
	Boxes       []Box
	NextCursor  string // 下一页起始游标；为空表示没有更多
	AtSeq       uint64 // 本页所属视图时点
	ScannedKeys int    // 历史视图下为解析本页扫描过的版本键数（可观测用）
}

// ListBoxes 按箱号字典序翻页列出视图时点上“在库”的箱子。
//
// cursor 为上一页返回的 NextCursor（首页传 ""），limit 为页大小（<=0 时取 100）。
// 所有页都在同一个 Snapshot 内读取，整理期间提交的新数据不会串进本次翻页。
func (sn *Snapshot) ListBoxes(cursor string, limit int) (*BoxPage, error) {
	if limit <= 0 {
		limit = 100
	}
	page := &BoxPage{AtSeq: sn.seq}

	if sn.head {
		// 最新视图：boxcur 里恰好是当前在库箱号，直接顺序翻页。
		c := sn.tx.Bucket(bkBoxCur).Cursor()
		k, v := c.First()
		if cursor != "" {
			k, v = c.Seek([]byte(cursor))
		}
		for k != nil && len(page.Boxes) < limit {
			boxID := string(k)
			bv, err := decodeBoxVersion(v)
			if err != nil {
				return nil, err
			}
			page.Boxes = append(page.Boxes, Box{
				ID: boxID, Alive: true, WeightGrams: bv.weight,
				Location: bv.location, SinceSeq: bv.seq, TimeUnixNano: bv.ts,
			})
			k, v = c.Next()
		}
		if k != nil {
			page.NextCursor = string(k)
		}
		return page, nil
	}

	// 历史视图：在 boxhist 上按箱号前缀逐个解析时点状态，跳过当时不在库的箱号。
	c := sn.tx.Bucket(bkBoxHist).Cursor()
	var k []byte
	if cursor != "" {
		k, _ = c.Seek(prefixOf(cursor))
	} else {
		k, _ = c.First()
	}
	for k != nil {
		boxID, _ := splitBoxVerKey(k)
		prefix := prefixOf(boxID)
		page.ScannedKeys++
		// 解析该箱号在视图时点的状态。
		bv, err := boxAt(sn.tx, boxID, sn.seq)
		if err != nil {
			return nil, err
		}
		if bv != nil && bv.alive {
			page.Boxes = append(page.Boxes, Box{
				ID: boxID, Alive: true, WeightGrams: bv.weight,
				Location: bv.location, SinceSeq: bv.seq, TimeUnixNano: bv.ts,
			})
		}
		// 越过整个前缀，进入下一个箱号。
		k, _ = c.Seek(append(append([]byte{}, prefix...), 0x01))
		if len(page.Boxes) >= limit {
			if k != nil {
				id, _ := splitBoxVerKey(k)
				page.NextCursor = id
			}
			return page, nil
		}
	}
	return page, nil
}

// CountAlive 统计视图时点上在库箱号数。历史视图按箱号前缀逐个解析。
func (sn *Snapshot) CountAlive() (int, error) {
	if sn.head {
		return sn.tx.Bucket(bkBoxCur).Stats().KeyN, nil
	}
	n := 0
	c := sn.tx.Bucket(bkBoxHist).Cursor()
	k, _ := c.First()
	for k != nil {
		boxID, _ := splitBoxVerKey(k)
		prefix := prefixOf(boxID)
		bv, err := boxAt(sn.tx, boxID, sn.seq)
		if err != nil {
			return 0, err
		}
		if bv != nil && bv.alive {
			n++
		}
		k, _ = c.Seek(append(append([]byte{}, prefix...), 0x01))
	}
	return n, nil
}

// SumAliveWeights 直接把视图时点在库箱子的重量逐箱相加，
// 用于和 TotalWeightAt 的累计索引交叉核对（归属与总重必须一致）。
func (sn *Snapshot) SumAliveWeights() (int64, int, error) {
	if sn.head {
		var sum int64
		n := 0
		err := sn.tx.Bucket(bkBoxCur).ForEach(func(_, v []byte) error {
			bv, err := decodeBoxVersion(v)
			if err != nil {
				return err
			}
			sum += bv.weight
			n++
			return nil
		})
		return sum, n, err
	}
	var sum int64
	n := 0
	c := sn.tx.Bucket(bkBoxHist).Cursor()
	k, _ := c.First()
	for k != nil {
		boxID, _ := splitBoxVerKey(k)
		prefix := prefixOf(boxID)
		bv, err := boxAt(sn.tx, boxID, sn.seq)
		if err != nil {
			return 0, 0, err
		}
		if bv != nil && bv.alive {
			sum += bv.weight
			n++
		}
		k, _ = c.Seek(append(append([]byte{}, prefix...), 0x01))
	}
	return sum, n, nil
}

// Anchor 是一个被长期保留的历史时点。
type Anchor struct {
	Name string
	Seq  uint64
}

// ListAnchors 列出全部保留时点。
func (sn *Snapshot) ListAnchors() ([]Anchor, error) {
	out := make([]Anchor, 0)
	err := sn.tx.Bucket(bkAnchors).ForEach(func(k, v []byte) error {
		cp := make([]byte, len(k))
		copy(cp, k)
		out = append(out, Anchor{Name: string(cp), Seq: decU64(v)})
		return nil
	})
	return out, err
}
