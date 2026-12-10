package inslog

// interval 表示暂存文件中一段已收到的字节范围 [Start, End)。
// JSON 标签不可省略：未导出的结构体字段默认不会被编码。
type interval struct {
	Start int64 `json:"start"`
	End   int64 `json:"end"`
}

// mergeInterval 把 [s,e) 并入已排序、互不相交的区间表，返回新区间表。
// 区间数仅由传输碎片程度决定；同一字节的重复投递不会使区间表增长。
func mergeInterval(list []interval, s, e int64) []interval {
	if e <= s {
		return list
	}
	out := make([]interval, 0, len(list)+1)
	i := 0
	// 完全位于新区间之前、且不相交的部分原样保留。
	for i < len(list) && list[i].End < s {
		out = append(out, list[i])
		i++
	}
	// 合并所有与 [s,e) 相交或相邻的区间。
	for i < len(list) && list[i].Start <= e {
		if list[i].Start < s {
			s = list[i].Start
		}
		if list[i].End > e {
			e = list[i].End
		}
		i++
	}
	out = append(out, interval{Start: s, End: e})
	// 剩余部分。
	for i < len(list) {
		out = append(out, list[i])
		i++
	}
	return out
}

// covers 判断已排序区间表是否完整覆盖 [s,e)。
func covers(list []interval, s, e int64) bool {
	cur := s
	for _, iv := range list {
		if iv.Start > cur {
			return false
		}
		if iv.End >= e {
			return true
		}
		if iv.End > cur {
			cur = iv.End
		}
	}
	return cur >= e
}

// contiguous 返回从 0 开始的连续前缀长度。区间表始终保持绝对坐标，
// 已提交前缀不裁剪：merge 会自然合并相邻区间，表规模只取决于缺口数量。
func contiguous(list []interval) int64 {
	cur := int64(0)
	for _, iv := range list {
		if iv.Start > cur {
			break
		}
		cur = iv.End
	}
	return cur
}

// gaps 返回已排序区间表在 [lo,hi) 内尚未覆盖的子区间。
func gaps(list []interval, lo, hi int64) [][2]int64 {
	var out [][2]int64
	cur := lo
	for _, iv := range list {
		if iv.End <= cur {
			continue
		}
		if iv.Start >= hi {
			break
		}
		if iv.Start > cur {
			end := iv.Start
			if end > hi {
				end = hi
			}
			out = append(out, [2]int64{cur, end})
		}
		cur = iv.End
		if cur >= hi {
			break
		}
	}
	if cur < hi {
		out = append(out, [2]int64{cur, hi})
	}
	return out
}
