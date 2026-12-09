"""statsketch — 流式抽样与草图估计的统计排障实验套件 (仅标准库).

模块:
    rngutil     确定性随机数/哈希工具 (固定种子, 完全可复现)
    statsutil   统计检验原语 (卡方生存函数, 符号检验, 分位数, 内存测量)
    samplers    流式蓄水池抽样: 缺陷版与修复版
    sketches    基数/频率草图: 缺陷版与修复版
    validators  统计不变量自动验收器
    compare     一键对比运行器
"""

MASTER_SEED = 49708
