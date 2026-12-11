"""热加工台多工位工序概率批量计算。

两条计算路径:

* :class:`~thermal.reference.ReferenceEngine` —— 逐工位顺序参考实现(基准);
* :class:`~thermal.batch.BatchEngine` —— 多工位向量化批量引擎, 支持乱序、
  局部重叠、填充/停机、槽位复用与缺历史回填。

两者共用 :class:`~thermal.model.ProcessModel` 的同一组浮点原语, 保证在相同
输入序列上结果一致(概率绝对误差 <= 1e-7)。
"""

from .batch import BatchEngine
from .columnar import ColumnarBatchEngine
from .model import DEFAULT_F, DEFAULT_K, ProcessModel
from .records import Flag, Kind, SegmentRecord, SegmentResult
from .reference import ReferenceEngine, run_reference

__all__ = [
    "BatchEngine",
    "ColumnarBatchEngine",
    "ReferenceEngine",
    "run_reference",
    "ProcessModel",
    "DEFAULT_K",
    "DEFAULT_F",
    "SegmentRecord",
    "SegmentResult",
    "Kind",
    "Flag",
]
