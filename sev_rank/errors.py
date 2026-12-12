"""sev_rank 的异常类型。"""


class SevRankError(Exception):
    """本程序所有可预期错误的基类。"""

    exit_code = 1


class DataError(SevRankError):
    """数据文件缺失、schema 不符、ID 对不上或校验失败。"""

    exit_code = 3


class RunStateError(SevRankError):
    """运行目录状态不满足恢复 / 核对条件（记录链断裂、配置不一致等）。"""

    exit_code = 4


class WorkerFailed(SevRankError):
    """并行工作进程中途退出（崩溃 / 被杀死 / 故障注入）。

    发生在某一轮的聚合提交之前，因此该轮没有任何已提交更新，
    用 ``train --resume`` 重跑该轮即可，不会重复已完成的更新。
    """

    exit_code = 2
