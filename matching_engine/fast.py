"""
C++ 加速撮合回放引擎的 Python 包装层。

对外接口与 reference.ReferenceEngine 完全同构（process/run/reset/
get_book/get_orders/result），内部委托编译产物 _fastengine 扩展，
输出的 tuple 结构与参考引擎逐字段一致，可直接用 == 比对。

两种喂数方式：
- run(events)：逐事件 tuple/list，通用、零准备成本；
- run_columns(cols)：6 个等长整型序列（推荐 array('q')，走 buffer
  零拷贝），参数扫描热路径的最高吞吐入口。
"""

from array import array

from . import events as _E  # noqa: F401  (重导出常量，方便单一入口使用)

try:
    from . import _fastengine  # 构建产物：matching_engine/_fastengine*.so
except ImportError:  # pragma: no cover - 构建失败时给出明确指引
    _fastengine = None


def events_to_columns(events):
    """把 (et,id,side,type,price,qty) 事件流拆成 6 个 array('q') 列。

    array('q') 是连续的原生 int64 缓冲，run_columns 可经 buffer 协议
    零拷贝读取；同一组订单流做多次参数扫描时只需拆分一次。
    """
    cols = [array('q'), array('q'), array('q'),
            array('q'), array('q'), array('q')]
    for ev in events:
        for k in range(6):
            cols[k].append(int(ev[k]))
    return tuple(cols)


class FastEngine:
    def __init__(self, record_snapshots=False):
        if _fastengine is None:
            raise ImportError(
                "_fastengine 扩展尚未构建，请先运行: python build_ext.py")
        self.record_snapshots = bool(record_snapshots)
        self._core = _fastengine.FastEngineCore(self.record_snapshots)
        self._cached = None

    def reset(self):
        self._core.reset()
        self._cached = None

    def process(self, event):
        # 单条入口仅为接口对称；性能敏感场景请用 run / run_columns
        self._core.run([event])
        self._cached = None

    def run(self, events):
        self._core.run(events)
        self._cached = None
        return self.result()

    def run_columns(self, columns):
        """列式批量回放。columns 为 (et,id,side,type,price,qty) 六列。"""
        self._core.run_columns(columns)
        self._cached = None
        return self.result()

    def result(self):
        if self._cached is None:
            self._cached = self._core.result()
        return self._cached

    @property
    def trades(self):
        return self.result()["trades"]

    @property
    def rejects(self):
        return self.result()["rejects"]

    @property
    def snapshots(self):
        return self.result()["snapshots"]

    def get_book(self):
        return self._core.get_book()

    def get_orders(self):
        return self._core.get_orders()
