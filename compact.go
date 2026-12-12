package milllog

import (
	"os"
)

// Compact 执行一次月末合并（压缩）。
//
// 安全边界（对应需求第 3 条）：
//   - 压缩下界 = 所有注册班组连续确认高水位的最小值。任何班组还需要的
//     段（离线班组也算）都不会被删；
//   - 合并段 ID 在写锁内原子预留（同步推进 nextID），因此与并发段滚动
//     绝不会取到同一个 ID，最终 rename 的目标名不可能覆盖任何活段；
//   - 合并在锁外做文件 I/O，其他班组可持续写入、阅览、确认；
//   - 合并结果以预留 ID 的临时名写出，清单原子发布之后才切换；被在途
//     迭代器引用的旧段等读者退出后由后台回收；
//   - 任何阶段崩溃都安全：临时文件在下次 Open 时被当作孤儿清理，
//     旧段和旧清单仍然完整可用。
//
// 返回 true 表示本次确实发生了合并。
func (l *Log) Compact() (bool, error) {
	l.compactMu.Lock()
	defer l.compactMu.Unlock()

	// 1) 写锁内：选受害段，并原子预留合并段 ID。
	//    预留与 nextID 推进在同一把写锁里完成，保证随后锁外合并期间，
	//    任何并发滚动分配到的 ID 都与 newID 不同，rename 不会撞名。
	l.lock.Lock()
	if l.closed {
		l.lock.Unlock()
		return false, ErrClosed
	}
	floor := l.groups.minWatermark()

	var victims []*Segment
	for _, s := range l.segments {
		_, _, mx, size, active := s.snapshotState()
		if active || size == 0 {
			continue
		}
		if mx <= floor {
			victims = append(victims, s)
		}
	}
	if len(victims) == 0 {
		l.lock.Unlock()
		return false, nil
	}
	// 在写锁内独占预留合并段 ID 并立即推进 nextID：并发滚动只会拿到
	// 更大的 ID，因此合并段 rename 的目标名绝不可能撞上活动段。
	newID := l.nextID
	l.nextID = newID + 1
	victimSet := make(map[uint64]bool, len(victims))
	for _, s := range victims {
		victimSet[s.id] = true
	}
	l.lock.Unlock()

	// 2) 锁外把受害段顺序合并为全新临时段，再 rename 到预留 ID。
	//    该 ID 已被独占，磁盘上不存在同名活段，rename 不会覆盖任何数据。
	merged, err := l.mergeToNewSegment(victims, newID)
	if err != nil {
		return false, err
	}

	// 3) 加写锁切换：用合并段替换受害段，发布原子清单。
	l.lock.Lock()
	// 防御性复检：受害段是否仍在段列表（compactMu 已串行化压缩，正常恒真）。
	firstVictimPos := -1
	for i, s := range l.segments {
		if victimSet[s.id] {
			firstVictimPos = i
			break
		}
	}
	if firstVictimPos < 0 {
		// 不应发生：合并段用的是独占预留 ID，删除它不会触及任何活段。
		l.lock.Unlock()
		merged.waitReaders()
		_ = merged.removeFiles()
		_ = merged.Close()
		return false, nil
	}
	var newSegments []*Segment
	newSegments = append(newSegments, l.segments[:firstVictimPos]...)
	newSegments = append(newSegments, merged)
	for _, s := range l.segments[firstVictimPos:] {
		if !victimSet[s.id] {
			newSegments = append(newSegments, s)
		}
	}
	l.segments = newSegments
	if err := l.persistManifest(); err != nil {
		l.lock.Unlock()
		return false, err
	}
	l.lock.Unlock()

	// 4) 旧段已从清单除名。异步等待在途读者退出后再删文件：
	//    长期打开的迭代器可能一直持有读引用，回收绝不能阻塞压缩和
	//    正常服务。删除是幂等的；即使进程先退出，下次 Open 的
	//    cleanupOrphans 也会按清单清掉这些孤儿文件。
	l.reapers.Add(1)
	go func(victims []*Segment) {
		defer l.reapers.Done()
		for _, s := range victims {
			s.waitReaders()
			_ = s.removeFiles()
			_ = s.Close()
		}
		_ = syncDir(l.dir)
	}(victims)
	return true, nil
}

// mergeToNewSegment 在不持有 l 锁的情况下流式合并给定密封段。
// 新段先以 .merge 临时名写出，完成后原子改名为预留 ID 的正式段名再打开。
// 调用期间每个受害段通过迭代器持有读引用，不会被并发压缩删除。
func (l *Log) mergeToNewSegment(victims []*Segment, id uint64) (*Segment, error) {
	logPath, idxPath := segmentPaths(l.dir, id)
	tmpLog := logPath + ".merge"
	tmpIdx := idxPath + ".merge"
	_ = os.Remove(tmpLog)
	_ = os.Remove(tmpIdx)

	lf, err := os.OpenFile(tmpLog, os.O_RDWR|os.O_CREATE|os.O_EXCL, 0o644)
	if err != nil {
		return nil, err
	}
	xf, err := os.OpenFile(tmpIdx, os.O_RDWR|os.O_CREATE|os.O_EXCL, 0o644)
	if err != nil {
		lf.Close()
		os.Remove(tmpLog)
		return nil, err
	}

	builder := &Segment{
		dir:         l.dir,
		id:          id,
		logPath:     logPath,
		idxPath:     idxPath,
		logFile:     lf,
		idxFile:     xf,
		sealed:      true,
		doSync:      !l.opt.DisableSync,
		lastIndexAt: -1,
	}

	var its []*segmentIterator
	cleanup := func() {
		for _, it := range its {
			it.close()
		}
	}
	abort := func(err error) (*Segment, error) {
		cleanup()
		_ = builder.Close()
		_ = os.Remove(tmpLog)
		_ = os.Remove(tmpIdx)
		return nil, err
	}

	var outOff int64
	var firstSeq, lastSeq uint64
	have := false
	for _, seg := range victims {
		// iterateSegment 会 hold 读引用；close 时释放。
		it, err := l.iterateSegment(seg, 0)
		if err != nil {
			return abort(err)
		}
		its = append(its, it)
		for {
			b, ok := it.next()
			if !ok {
				break
			}
			frame, err := encodeBatch(encodedBatch{
				Seq:       b.Seq,
				RecvOrder: b.RecvOrder,
				EventAt:   b.EventAt,
				DedupKey:  b.DedupKey,
				Records:   b.Records,
			})
			if err != nil {
				return abort(err)
			}
			var lenBuf [lenPrefixSize]byte
			putU32(lenBuf[:], uint32(len(frame)))
			if _, err := lf.WriteAt(lenBuf[:], outOff); err != nil {
				return abort(err)
			}
			if _, err := lf.WriteAt(frame, outOff+lenPrefixSize); err != nil {
				return abort(err)
			}
			if !have || outOff-builder.lastIndexAt >= l.opt.IndexInterval {
				if err := builder.appendIndexLocked(indexEntry{Seq: b.Seq, Offset: outOff}); err != nil {
					return abort(err)
				}
				builder.lastIndexAt = outOff
				if !have {
					firstSeq = b.Seq
				}
			}
			lastSeq = b.Seq
			have = true
			outOff += int64(lenPrefixSize) + int64(len(frame))
		}
	}
	cleanup()
	if !have {
		return abort(errFrameShort)
	}
	if err := syncFile(lf); err != nil {
		return abort(err)
	}
	builder.size = outOff
	builder.minSeq = firstSeq
	builder.maxSeq = lastSeq
	if err := builder.Close(); err != nil {
		return nil, err
	}
	// 原子改名发布。id 已在写锁内独占预留，正式名此前不可能被任何
	// 活动段占用，因此 rename 不会覆盖活段数据。
	if err := os.Rename(tmpLog, logPath); err != nil {
		return nil, err
	}
	if err := os.Rename(tmpIdx, idxPath); err != nil {
		return nil, err
	}
	if err := syncDir(l.dir); err != nil {
		return nil, err
	}
	// 以正式文件名重新打开为密封段，交给日志管理。
	seg, err := openSegment(l.dir, id, false, l.opt.IndexInterval, !l.opt.DisableSync)
	if err != nil {
		return nil, err
	}
	return seg, nil
}

// autoCompact 在写入后由后台 goroutine 触发；压缩失败不影响正常读写。
// 容量为 1 的令牌保证任意时刻最多只有一个后台压缩，避免 goroutine 失控。
// 注意：调用方（Append）已在独立 goroutine 中调用本方法，这里只做
// 令牌限流，不再二次包装 goroutine。
func (l *Log) autoCompact() {
	select {
	case l.compactRunning <- struct{}{}:
	default:
		return // 已有压缩在跑
	}
	defer func() { <-l.compactRunning }()
	_, _ = l.Compact()
}

func putU32(b []byte, v uint32) {
	b[0] = byte(v >> 24)
	b[1] = byte(v >> 16)
	b[2] = byte(v >> 8)
	b[3] = byte(v)
}
