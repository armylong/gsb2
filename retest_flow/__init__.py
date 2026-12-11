"""工单复测流程的本地小训练框架。

模块划分
--------
- schema:      分块数据契约（二进制 .rtfl / JSONL），流式读写
- journal:     SQLite 台账：暂存、确认、消费序号、阶段状态、更新日志
- model:       小型 MLP，具名参数组，确定性初始化，冻结校验和
- stages:      阶段策略（各组冻结/训练）与阶段状态机
- checkpoint:  检查点原子读写（npz + sha256）
- diagnostics: 事件日志与 reconcile 审计
- trainer:     单/多进程同构的小批 SGD 训练循环，崩溃可接续
- cli:         命令行入口
"""

__version__ = "1.0.0"
