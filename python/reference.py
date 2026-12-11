"""reference.py — 纯 Python 精确参考实现（慢，仅用于校验 native 结果）。

与 native 完全独立的算法：对每个查询，把窗内所有相关矩形的边做坐标压缩，
逐单元格判定最上层盖片归属并加权求和。只适用于小规模测试。
"""


class RefBoard:
    def __init__(self, width, height):
        self.W = int(width)
        self.H = int(height)
        self.versions = [{}]  # version -> {id: (x0,y0,x1,y1,z)}，已裁剪、非空

    def commit(self, updates, parent=None):
        if parent is None:
            parent = len(self.versions) - 1
        cur = dict(self.versions[parent])
        for u in updates:
            if u[1] is None:
                cur.pop(u[0], None)
                continue
            uid, x0, y0, x1, y1, z = u
            x0 = max(x0, 0); y0 = max(y0, 0)
            x1 = min(x1, self.W); y1 = min(y1, self.H)
            if x0 >= x1 or y0 >= y1:
                cur.pop(uid, None)
            else:
                cur[uid] = (x0, y0, x1, y1, z)
        self.versions.append(cur)
        return len(self.versions) - 1

    def query(self, queries):
        return [self._one(q) for q in queries]

    def _one(self, q):
        ver, wx0, wy0, wx1, wy1, qid = q
        sheets = self.versions[ver]
        x0 = max(wx0, 0); y0 = max(wy0, 0)
        x1 = min(wx1, self.W); y1 = min(wy1, self.H)
        if x0 >= x1 or y0 >= y1:
            return (0, 0, 0)
        # 窗内相关矩形
        rects = []
        for uid, (rx0, ry0, rx1, ry1, z) in sheets.items():
            if rx0 < x1 and x0 < rx1 and ry0 < y1 and y0 < ry1:
                rects.append((max(rx0, x0), max(ry0, y0), min(rx1, x1), min(ry1, y1), z, uid))
        xs = sorted({x0, x1} | {r[0] for r in rects} | {r[2] for r in rects})
        ys = sorted({y0, y1} | {r[1] for r in rects} | {r[3] for r in rects})
        visible = covered = 0
        for i in range(len(xs) - 1):
            for j in range(len(ys) - 1):
                xa, xb = xs[i], xs[i + 1]
                ya, yb = ys[j], ys[j + 1]
                if xa >= xb or ya >= yb:
                    continue
                best = None  # (z, id) 最大者最上
                for rx0, ry0, rx1, ry1, z, uid in rects:
                    if rx0 <= xa and xb <= rx1 and ry0 <= ya and yb <= ry1:
                        key = (z, uid)
                        if best is None or key > best:
                            best = key
                if best is None:
                    continue
                area = (xb - xa) * (yb - ya)
                covered += area
                if best[1] == qid:
                    visible += area
        return (visible, covered, (x1 - x0) * (y1 - y0) - covered)
