# rpack 验收报告（由 scripts/acceptance.py 生成）

- 生成时间: 2026-12-11 06:30:12
- 环境: Apple clang version 21.0.0 (clang-2100.4.1.1) | python 3.12.14 | arm64
- 二进制: `/Users/zhangzelong/works/gsb2/tasks/50128/repo/build/rpack`

## 功能与对抗验收 (`--quick`)

| 检查项 | 结果 | 细节 |
| --- | --- | --- |
| pack 清单打包成功 | ✅ PASS |  |
| list --json 可解析 | ✅ PASS | description_encoding":0,"description_bytes":0,"extra_bytes":0,"blob_ref":5,"size":2345,"sha256":"c5dba0730f2a9172ff9a4ee478c49541100e6c1e8f7308446c8e833a8682c41 |
| 目录计数 5 报告/6 版本/12 附件 | ✅ PASS | {'report_count': 5, 'version_count': 6, 'attachment_count': 12} |
| 内容去重为 6 个 Blob(同内容/空内容合并) | ✅ PASS | 6 |
| 逻辑字节=源附件总量且去重后显著更小 | ✅ PASS | logical=1534813 distinct=733579 |
| export-all 成功(干净包) | ✅ PASS | {"ok":true,"package":"/Users/zhangzelong/works/gsb2/tasks/50128/repo/tmp/acceptance/quick/base.rpack","out_dir":"/Users/zhangzelong/works/gsb2/tasks/50128/repo/ |
| catalog.json 已写出 | ✅ PASS |  |
| 全量导出 12 条逻辑记录字节归属全部与源一致 | ✅ PASS |  |
| 特殊附件名被安全转义且未逃出导出目录 | ✅ PASS | escaped=[] files=['_version.json', '_.._escape.png', 'a_b_c.png'] |
| UTF-8 可选说明随附件导出 | ✅ PASS |  |
| 改名0后 R-UV/v1 紫外图字节归属(旧版) | ✅ PASS | got=2f6abf8cb57a want=2f6abf8cb57a |
| 改名0后 R-UV/v2 紫外图字节归属(新版) | ✅ PASS | got=42524ffa35eb want=42524ffa35eb |
| 改名0后旧版 GBK 说明原始字节+编码标签保留 | ✅ PASS | raw=b'\xd7\xcf\xcd\xe2\xb9\xe2\xc6\xd7\xbe\xc9\xb0\xe6\xcb\xb5\xc3\xf7' enc=1 |
| 改名0轮后整包校验通过 | ✅ PASS |  |
| 改名1后 R-UV/v1 紫外图字节归属(旧版) | ✅ PASS | got=2f6abf8cb57a want=2f6abf8cb57a |
| 改名1后 R-UV/v2 紫外图字节归属(新版) | ✅ PASS | got=42524ffa35eb want=42524ffa35eb |
| 改名1后旧版 GBK 说明原始字节+编码标签保留 | ✅ PASS | raw=b'\xd7\xcf\xcd\xe2\xb9\xe2\xc6\xd7\xbe\xc9\xb0\xe6\xcb\xb5\xc3\xf7' enc=1 |
| 改名1轮后整包校验通过 | ✅ PASS |  |
| 改名2后 R-UV/v1 紫外图字节归属(旧版) | ✅ PASS | got=2f6abf8cb57a want=2f6abf8cb57a |
| 改名2后 R-UV/v2 紫外图字节归属(新版) | ✅ PASS | got=42524ffa35eb want=42524ffa35eb |
| 改名2后旧版 GBK 说明原始字节+编码标签保留 | ✅ PASS | raw=b'\xd7\xcf\xcd\xe2\xb9\xe2\xc6\xd7\xbe\xc9\xb0\xe6\xcb\xb5\xc3\xf7' enc=1 |
| 改名2轮后整包校验通过 | ✅ PASS |  |
| 改名3后 R-UV/v1 紫外图字节归属(旧版) | ✅ PASS | got=2f6abf8cb57a want=2f6abf8cb57a |
| 改名3后 R-UV/v2 紫外图字节归属(新版) | ✅ PASS | got=42524ffa35eb want=42524ffa35eb |
| 改名3后旧版 GBK 说明原始字节+编码标签保留 | ✅ PASS | raw=b'\xd7\xcf\xcd\xe2\xb9\xe2\xc6\xd7\xbe\xc9\xb0\xe6\xcb\xb5\xc3\xf7' enc=1 |
| 改名3轮后整包校验通过 | ✅ PASS |  |
| 改名4后 R-UV/v1 紫外图字节归属(旧版) | ✅ PASS | got=2f6abf8cb57a want=2f6abf8cb57a |
| 改名4后 R-UV/v2 紫外图字节归属(新版) | ✅ PASS | got=42524ffa35eb want=42524ffa35eb |
| 改名4后旧版 GBK 说明原始字节+编码标签保留 | ✅ PASS | raw=b'\xd7\xcf\xcd\xe2\xb9\xe2\xc6\xd7\xbe\xc9\xb0\xe6\xcb\xb5\xc3\xf7' enc=1 |
| 改名4轮后整包校验通过 | ✅ PASS |  |
| 改名生效且报告 id/计数不变 | ✅ PASS | {'R-UV': '紫外报告-c4', 'R-DIAG': '说明图复用报告', 'R-OTHER': '跨报告同名', 'R-EMPTY': '空报告-c4', 'R-WEIRD': '怪文件名报告'} |
| 损坏包 verify 退出码 2 且 JSON 标记 ok=false | ✅ PASS | rc=2 |
| 损坏 1 个共享 Blob 且精确指出 3 条受影响记录 | ✅ PASS | scope=[('R-DIAG', 'v1', '说明图.svg'), ('R-UV', 'v1', '说明图.svg'), ('R-UV', 'v2', '说明图.svg')] |
| 受影响版本导出退出码 2(不静默成功) | ✅ PASS |  |
| 同版本未损坏的新紫外图与空附件仍正确导出 | ✅ PASS | {'紫外图.png': '42524ffa35eb02486b9ea2c7e958a36093b8fc3ea063cfd0bb2cf6d0fe8f7f0f', '说明图.svg': None, '空附件.txt': 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca49 |
| 导出失败清单点名坏附件并给出全部跨报告受影响范围 | ✅ PASS | failed={'说明图.svg'} scope=[('R-DIAG', 'v1', '说明图.svg'), ('R-UV', 'v1', '说明图.svg'), ('R-UV', 'v2', '说明图.svg')] |
| 无关报告 R-OTHER 在损坏后仍可完整导出且字节正确 | ✅ PASS |  |
| 直接依赖损坏 Blob 的 R-DIAG 导出明确失败(码 2) | ✅ PASS |  |
| 垃圾文件 -> bad_magic 退出码 3 | ✅ PASS | {"ok":false,"error":{"code":"bad_magic","message":"[bad_magic] 文件头魔数不是 RPAKPAC1，不是 rpack 报告附件包"}}  |
| 截断到 0 字节给出明确索引/头失败(rc=3) | ✅ PASS | rc=3 code=header_truncated |
| 截断到 32 字节给出明确索引/头失败(rc=3) | ✅ PASS | rc=3 code=header_truncated |
| 截断到 63 字节给出明确索引/头失败(rc=3) | ✅ PASS | rc=3 code=header_truncated |
| 截断到 64 字节给出明确索引/头失败(rc=3) | ✅ PASS | rc=3 code=index_truncated |
| 截断到 100 字节给出明确索引/头失败(rc=3) | ✅ PASS | rc=3 code=index_truncated |
| 截断到 734003 字节给出明确索引/头失败(rc=3) | ✅ PASS | rc=3 code=index_truncated |
| 截断到 734007 字节给出明确索引/头失败(rc=3) | ✅ PASS | rc=3 code=index_truncated |
| 截断到 735111 字节给出明确索引/头失败(rc=3) | ✅ PASS | rc=3 code=index_truncated |
| 索引区翻字节 -> index_crc 退出码 3 | ✅ PASS | {"ok":false,"error":{"code":"index_crc","message":"[index_crc] 索引 CRC32 不匹配: 头部记录 3102574105, 实际计算 906452561 (索引可能已损坏或被截断改写)"}}  |
| 魔数破坏 -> bad_magic | ✅ PASS |  |
| quick 读取峰值 RSS 远低于 96MiB | ✅ PASS | 1835008 |

耗时 0.26s，全部通过: **True**

## 2GiB 规模门禁 (`--full`)

| 指标 | 实测 | 要求 | 结论 |
| --- | --- | --- | --- |
| 参考附件逻辑总量 | 2.0 GiB (2147483456 B) | ≈ 2 GiB | ✅ |
| 同内容字节占比 | 80.0% | ≈ 80% | ✅ |
| 生成包大小 | 413.7 MiB (比例 0.202) | ≤ 原总量 40% | ✅ |
| 去重后物理内容 | 411.3 MiB / 8028 Blob | 内容寻址只存一份 | ✅ |
| info 进程峰值 RSS | 9.4 MiB | ≤ 96 MiB | ✅ |
| verify 峰值 RSS(time -l) | 11.5 MiB | ≤ 96 MiB | ✅ |
| 64MiB 大图导出 RSS(time -l) | 10.5 MiB | ≤ 96 MiB | ✅ |
| 打包耗时 | 23.1s | 可接受(慢读写可忍) | ✅ |
| 大图版本导出耗时 | 0.4s | 流式 | ✅ |

### 规模阶段检查项

| 检查项 | 结果 | 细节 |
| --- | --- | --- |
| 2GiB 规模打包成功 | ✅ PASS |  |
| 生成包大小 <= 原附件总量 40% | ✅ PASS | pkg=413.7 MiB ratio=0.202 (上限 0.40) |
| info 统计可读且逻辑字节与构造一致 | ✅ PASS | info=0 |
| info 进程峰值 RSS <= 96MiB | ✅ PASS | 9.4 MiB |
| 2GiB 包全量校验通过(8028 Blob) | ✅ PASS | rc=0 damaged=0 |
| verify 流式遍历峰值 RSS <= 96MiB(time -l 独立测量) | ✅ PASS | 11.453125 MiB |
| 含 64MiB 紫外大图的指定版本导出成功 | ✅ PASS | {"ok":true,"package":"/Users/zhangzelong/works/gsb2/tasks/50128/repo/tmp/acceptance/full/full.rpack","out_dir":"/Users/zhangzelong/works/gsb2/tasks/50128/repo/t |
| 大图导出峰值 RSS <= 96MiB(time -l) | ✅ PASS | 10.5 MiB |
| 64MiB 大图版本导出字节与构造真值一致 | ✅ PASS |  |
| 随机 16 个版本(约 64 条记录)导出字节全部一致 | ✅ PASS |  |
| 规模损坏: 仅 1 个 Blob 受损 | ✅ PASS | rc=2 |
| 规模损坏: 受影响记录数与共享引用数精确相等 | ✅ PASS | actual=1000 expected=1000 |
| 规模损坏下无关版本仍可导出 | ✅ PASS | R000/v01 |
| 规模损坏下受影响版本明确失败(rc=2)且作用域覆盖全部引用 | ✅ PASS | rc=2 scope=1000 |

Full 耗时 42.28s，全部通过: **True**

## 复现方式

```bash
make test            # C++ 单元/对抗测试(372 断言)
make asan            # ASan+UBSan 下跑同一套测试
python3 scripts/acceptance.py --quick   # 秒级端到端
python3 scripts/acceptance.py --full    # 2GiB 规模门禁(数分钟)
```
