package coldstore

import (
	bolt "go.etcd.io/bbolt"
)

// gcBatch 是单个写事务内的最大变更数。回收拆成多个小事务，
// 每个事务都完整 fsync：进程在任意一点被 kill，重开后从 gcphase 继续，
// 不会出现“整批写到一半”的状态，也不会长时间独占写锁阻塞称台提交。
const gcBatch = 2000

// gcPhase 标记值：按顺序推进，全部完成后删除标记。
const (
	phaseBoxes    = 1 // 删除已结账且不受保护的箱号生命周期
	phaseEvents   = 2 // 旧事件打墓碑
	phaseReceipts = 3 // 旧签收打墓碑（内容保留）
	phaseLocW     = 4 // 压缩库位重量时间线
	phaseTotW     = 5 // 压缩全库总重时间线
	phaseFinalize = 6 // 推进留存水位、清除标记
)

// HeadSeq 返回最新已提交序列号。
func (s *Store) HeadSeq() (uint64, error) {
	var h uint64
	err := s.db.View(func(tx *bolt.Tx) error {
		h = headSeq(tx)
		return nil
	})
	return h, err
}

// Watermark 返回当前留存水位；seq<=水位的时点不再可查。
func (s *Store) Watermark() (uint64, error) {
	var w uint64
	err := s.db.View(func(tx *bolt.Tx) error {
		w = watermark(tx)
		return nil
	})
	return w, err
}

// Protect 把一个历史时点登记为长期保留点。
// 之后的 Reclaim 永远不会回收该时点及之后的数据；同名重复登记返回 ErrAnchorExists。
func (s *Store) Protect(name string, seq uint64) error {
	if err := validateID("保留点名", name); err != nil {
		return err
	}
	return s.writeTx(func(tx *bolt.Tx) error {
		h := headSeq(tx)
		if seq == 0 || seq > h {
			return errf(ErrNotFound, "保留时点 %d 不存在（最新 %d）", seq, h)
		}
		if seq <= watermark(tx) {
			return errf(ErrSnapshotReclaimed, "时点 %d 已被回收，无法再登记保留", seq)
		}
		if tx.Bucket(bkAnchors).Get([]byte(name)) != nil {
			return errf(ErrAnchorExists, "保留点 %s 已存在", name)
		}
		return tx.Bucket(bkAnchors).Put([]byte(name), u64Key(seq))
	})
}

// Unprotect 解除一个保留点（不立即回收数据，下一次 Reclaim 才会越过它）。
func (s *Store) Unprotect(name string) error {
	return s.writeTx(func(tx *bolt.Tx) error {
		if tx.Bucket(bkAnchors).Get([]byte(name)) == nil {
			return errf(ErrNotFound, "保留点 %s 不存在", name)
		}
		return tx.Bucket(bkAnchors).Delete([]byte(name))
	})
}

// minAnchor 返回事务内最小的保留时点序列号；无保留点时返回 0。
func minAnchor(tx *bolt.Tx) uint64 {
	var m uint64
	tx.Bucket(bkAnchors).ForEach(func(_, v []byte) error {
		x := decU64(v)
		if m == 0 || x < m {
			m = x
		}
		return nil
	})
	return m
}

// Reclaim 回收 cutoffSeq（含）以前的早期签收数据。
//
// 保证：
//   - 任何已登记的保留时点 anchor 及之后的数据完整可读，水位最多推进到 anchor-1；
//   - 被回收箱号的原签收仍可按幂等键读回（Reclaimed=true），重发不会重复算重量；
//   - 重量时间线在新水位处压入一条基线值，保留下来的时点查询结果与压缩前逐克一致；
//   - 与确认（Apply）交错进行：每个小事务独立提交，调用方/其他进程随时可以并发提交；
//   - 任意阶段崩溃后重开再次调用即从 gcphase 续跑，已完成的工作天然幂等跳过。
//
// 返回实际推进到的水位。
func (s *Store) Reclaim(cutoffSeq uint64) (uint64, error) {
	var newWater uint64
	err := s.writeTx(func(tx *bolt.Tx) error {
		h := headSeq(tx)
		if cutoffSeq > h {
			return errf(ErrInvalidRequest, "回收截止 %d 晚于最新提交 %d", cutoffSeq, h)
		}
		wm := watermark(tx)
		if cutoffSeq <= wm {
			// 没有新工作；若上一轮崩溃在收尾阶段，顺手把残留标记清掉。
			_ = tx.Bucket(bkMeta).Delete(kGCPhase)
			newWater = wm
			return nil
		}
		m := minAnchor(tx)
		if m != 0 && m <= cutoffSeq {
			// 保留点把可回收边界夹到 m-1。
			cutoffSeq = m - 1
			if cutoffSeq <= wm {
				_ = tx.Bucket(bkMeta).Delete(kGCPhase)
				newWater = wm
				return nil
			}
		}
		newWater = cutoffSeq
		return nil
	})
	if err != nil {
		return 0, err
	}

	// 各阶段独立事务、可断点续跑。起始阶段读上次留下的 gcphase 标记。
	startPhase := phaseBoxes
	if v, err := s.metaValue(kGCPhase); err != nil {
		return 0, err
	} else if v != 0 {
		startPhase = int(v)
	}
	for phase := startPhase; phase <= phaseFinalize; phase++ {
		for {
			done, err := s.runGCPhase(phase, newWater)
			if err != nil {
				return 0, err
			}
			if done {
				break
			}
		}
	}

	// 收尾核对：在库箱号逐箱求和必须与总重索引一致（归属与总重同源不变量）。
	if err := s.verifyTotals(); err != nil {
		return 0, err
	}
	return newWater, nil
}

func (s *Store) runGCPhase(phase int, cutoff uint64) (bool, error) {
	done := true
	err := s.writeTx(func(tx *bolt.Tx) error {
		// 恢复点：标记大于当前阶段说明该阶段已完成（上一轮崩溃在更后面）。
		if v := getMeta(tx, kGCPhase); v != nil && decU64(v) > uint64(phase) {
			done = true
			return nil
		}
		if err := tx.Bucket(bkMeta).Put(kGCPhase, u64Key(uint64(phase))); err != nil {
			return err
		}
		var more bool
		var err error
		switch phase {
		case phaseBoxes:
			more, err = gcBoxes(tx, cutoff)
		case phaseEvents:
			more, err = gcEvents(tx, cutoff)
		case phaseReceipts:
			more, err = gcReceipts(tx, cutoff)
		case phaseLocW:
			more, err = gcLocWeights(tx, cutoff)
		case phaseTotW:
			more, err = gcTotWeights(tx, cutoff)
		case phaseFinalize:
			more, err = gcFinalize(tx, cutoff)
		}
		if err != nil {
			return err
		}
		done = !more
		if done && phase != phaseFinalize {
			// 标记推进到下一阶段；崩溃恢复时据此跳过已完成阶段。
			return tx.Bucket(bkMeta).Put(kGCPhase, u64Key(uint64(phase+1)))
		}
		return nil
	})
	return done, err
}

// phaseBoxes 删除“已结账、出生于 cutoff 前、死亡也早于保护边界”的箱号全部历史版本。
// 已经被删过的箱号重扫时自然跳过，因此重跑幂等。
func gcBoxes(tx *bolt.Tx, cutoff uint64) (more bool, err error) {
	b := tx.Bucket(bkBoxHist)
	c := b.Cursor()
	mutations := 0
	k, _ := c.First()
	for k != nil {
		boxID, _ := splitBoxVerKey(k)
		prefix := prefixOf(boxID)

		// 本前缀第一个键 = 出生版本，最后一个键 = 最新版本。
		firstK, _ := c.Seek(prefix)
		_, birthSeq := splitBoxVerKey(firstK)
		lastK, lastV := c.Seek(append(append([]byte{}, prefix...), 0x01))
		lastK, lastV = c.Prev()
		if lastK == nil || !hasPrefix(lastK, prefix) {
			k, _ = c.Seek(append(append([]byte{}, prefix...), 0x01))
			continue
		}
		last, err := decodeBoxVersion(lastV)
		if err != nil {
			return false, err
		}
		eligible := !last.alive && birthSeq <= cutoff && last.seq <= cutoff

		if eligible {
			dk, _ := c.Seek(prefix)
			for dk != nil && hasPrefix(dk, prefix) {
				if e := b.Delete(dk); e != nil {
					return false, e
				}
				mutations++
				if mutations >= gcBatch {
					return true, nil
				}
				dk, _ = c.Seek(prefix) // 删除后游标失效，重新定位前缀起点
			}
		}
		// 跳到下一个箱号前缀。
		k, _ = c.Seek(append(append([]byte{}, prefix...), 0x01))
	}
	return false, nil
}

// phaseEvents 把 cutoff（含）以前的事件标记为墓碑，事件键保留（序列号不空缺，审计可辨）。
func gcEvents(tx *bolt.Tx, cutoff uint64) (bool, error) {
	b := tx.Bucket(bkEvents)
	c := b.Cursor()
	mutations := 0
	for k, v := c.First(); k != nil && decU64(k) <= cutoff; k, v = c.Next() {
		ev, err := decodeEvent(v)
		if err != nil {
			return false, err
		}
		if ev.Tombstoned {
			continue // 幂等跳过
		}
		ev.Tombstoned = true
		if err := b.Put(k, encodeEvent(ev)); err != nil {
			return false, err
		}
		mutations++
		if mutations >= gcBatch {
			return true, nil
		}
	}
	return false, nil
}

// phaseReceipts 把 cutoff 以前的签收标记为墓碑。回单内容（含指纹）全部保留：
// 重发时仍能读回并确认“这是旧签收、已回收”，绝不会再次入库、多算重量。
func gcReceipts(tx *bolt.Tx, cutoff uint64) (bool, error) {
	b := tx.Bucket(bkDedup)
	c := b.Cursor()
	mutations := 0
	for k, v := c.First(); k != nil; k, v = c.Next() {
		rc, err := decodeReceipt(v)
		if err != nil {
			return false, err
		}
		if rc.Seq > cutoff || rc.Reclaimed {
			continue
		}
		rc.Reclaimed = true
		if err := b.Put(k, encodeReceipt(rc)); err != nil {
			return false, err
		}
		mutations++
		if mutations >= gcBatch {
			return true, nil
		}
	}
	return false, nil
}

// gcLocWeights 压缩每个库位的重量时间线：
// 删除全部 seq<=cutoff 的条目，并在 cutoff 处写入一条基线（取被删条目的最后值），
// 使保留时点上的累计重量查询与压缩前完全相等。
//
// 崩溃安全与多次回收安全：
//   - 先写基线、后删旧键，批次中断重跑不会丢失基线；
//   - 若 cutoff 处已存在一条业务记录（常见于二次回收：上一轮水位之后、本轮
//     cutoff 之前该库位又发生过变动），基线写入会与之键冲突。此时把基线放在
//     严格小于 cutoff 的最后一个业务 seq 上（其值与 cutoff 时刻相同），
//     绝不覆盖业务记录。
func gcLocWeights(tx *bolt.Tx, cutoff uint64) (bool, error) {
	b := tx.Bucket(bkLocWeight)
	c := b.Cursor()
	mutations := 0
	k, _ := c.First()
	for k != nil {
		loc, _ := splitLocWKey(k)
		prefix := prefixOf(loc)

		// 计算前缀内最后一个 seq<=cutoff 的键值，作为基线候选。
		var baseSeq uint64
		var baselineVal []byte
		ek, ev := c.Seek(encU64(append([]byte{}, prefix...), cutoff))
		if ek == nil || !hasPrefix(ek, prefix) {
			ek, ev = c.Seek(prefix)
			if ek != nil && hasPrefix(ek, prefix) {
				ek, ev = c.Prev()
			}
		}
		for ek != nil && hasPrefix(ek, prefix) {
			if _, s := splitLocWKey(ek); s <= cutoff {
				baseSeq, baselineVal = s, append([]byte{}, ev...)
				break
			}
			ek, ev = c.Prev()
		}
		if baselineVal == nil {
			// 该库位在 cutoff 前没有任何记录，跳过。
			k, _ = c.Seek(append(append([]byte{}, prefix...), 0x01))
			continue
		}

		// 落基线：若 baseSeq 处已有记录（业务键或上一轮基线），则无需重复写。
		baseKey := locWKey(loc, baseSeq)
		if b.Get(baseKey) == nil {
			if e := b.Put(baseKey, baselineVal); e != nil {
				return false, e
			}
			mutations++
			if mutations >= gcBatch {
				return true, nil
			}
		}

		// 删除前缀内 seq<=cutoff 的旧键，但保留基线键 baseKey。
		dk, _ := c.Seek(prefix)
		for dk != nil && hasPrefix(dk, prefix) {
			_, s := splitLocWKey(dk)
			if s > cutoff {
				break
			}
			if string(dk) != string(baseKey) {
				if e := b.Delete(dk); e != nil {
					return false, e
				}
				mutations++
				if mutations >= gcBatch {
					return true, nil
				}
				dk, _ = c.Seek(prefix)
				continue
			}
			dk, _ = c.Next()
		}
		// 进入下一个库位前缀。
		k, _ = c.Seek(append(append([]byte{}, prefix...), 0x01))
	}
	return false, nil
}

// gcTotWeights 与库位时间线同理，压缩全库总重时间线并保留基线。
// 基线放在 <=cutoff 的最后一个业务 seq 上（该键本就存在则直接复用），
// 先落基线后删旧键，保证批次中断重跑不丢基线、不覆盖业务记录。
func gcTotWeights(tx *bolt.Tx, cutoff uint64) (bool, error) {
	b := tx.Bucket(bkTotWeight)
	c := b.Cursor()
	mutations := 0

	// 找 <=cutoff 的最后一条作为基线。
	k, v := c.Seek(u64Key(cutoff))
	if k == nil {
		k, v = c.Last()
	}
	for k != nil && decU64(k) > cutoff {
		k, v = c.Prev()
	}
	if k == nil {
		return false, nil
	}
	baseKey := append([]byte{}, k...)
	if b.Get(baseKey) == nil {
		if e := b.Put(baseKey, append([]byte{}, v...)); e != nil {
			return false, e
		}
		mutations++
		if mutations >= gcBatch {
			return true, nil
		}
	}

	// 顺序删除其余旧键，保留基线。
	dk, _ := c.First()
	for dk != nil && decU64(dk) <= cutoff {
		if string(dk) != string(baseKey) {
			if e := b.Delete(dk); e != nil {
				return false, e
			}
			mutations++
			if mutations >= gcBatch {
				return true, nil
			}
		}
		dk, _ = c.Next()
	}
	return false, nil
}

// phaseFinalize 推进留存水位并清除回收标记。
func gcFinalize(tx *bolt.Tx, cutoff uint64) (bool, error) {
	if err := tx.Bucket(bkMeta).Put(kWatermark, u64Key(cutoff)); err != nil {
		return false, err
	}
	return false, tx.Bucket(bkMeta).Delete(kGCPhase)
}

// verifyTotals 在最新视图上交叉核对：在库箱号逐箱之和 == 总重索引；
// 各库位逐箱归属之和 == 库位重量索引。
func (s *Store) verifyTotals() error {
	return s.db.View(func(tx *bolt.Tx) error {
		var byBox, byLoc int64
		locSum := map[string]int64{}
		if err := tx.Bucket(bkBoxCur).ForEach(func(k, v []byte) error {
			bv, err := decodeBoxVersion(v)
			if err != nil {
				return err
			}
			byBox += bv.weight
			locSum[bv.location] += bv.weight
			return nil
		}); err != nil {
			return err
		}
		for _, w := range locSum {
			byLoc += w
		}
		h := headSeq(tx)
		tot, err := totalWeightAt(tx, h)
		if err != nil {
			return err
		}
		if tot != byBox || tot != byLoc {
			return errf(ErrConflict, "回收后核对失败: 总重索引=%d 逐箱和=%d 库位和=%d", tot, byBox, byLoc)
		}
		for loc, w := range locSum {
			got, err := locWeightAt(tx, loc, h)
			if err != nil {
				return err
			}
			if got != w {
				return errf(ErrConflict, "回收后库位 %s 核对失败: 索引=%d 逐箱和=%d", loc, got, w)
			}
		}
		return nil
	})
}
