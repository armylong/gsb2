#!/usr/bin/env python3
"""
零第三方依赖的 C++ 扩展构建脚本（无需 setuptools / pip 安装）。

用法：
    python3 build_ext.py            # 发布构建（-O3）
    python3 build_ext.py --stress   # 内存安全构建（ASan + UBSan）

产物：matching_engine/_fastengine<扩展后缀>.so，import 时自动加载。
"""

import os
import subprocess
import sys
import sysconfig

ROOT = os.path.dirname(os.path.abspath(__file__))
SRC = os.path.join(ROOT, "matching_engine", "cpp", "_binding.cpp")
OUT_DIR = os.path.join(ROOT, "matching_engine")
EXT_SUFFIX = sysconfig.get_config_var("EXT_SUFFIX") or ".so"
OUT = os.path.join(OUT_DIR, "_fastengine" + EXT_SUFFIX)


def main():
    stress = "--stress" in sys.argv
    include = sysconfig.get_paths()["include"]
    platinclude = sysconfig.get_paths().get("platinclude", include)

    cmd = [
        os.environ.get("CXX", "clang++"),
        "-std=c++17",
    ]
    if stress:
        cmd += ["-O1", "-g"]
    else:
        cmd.append("-O3")
    cmd += [
        "-fvisibility=hidden",
        # PyVarObject_HEAD_INIT 宏与 C++ 指定初始化器混用，属 CPython 惯用法
        "-Wno-c99-designator",
        "-I" + include,
        "-I" + platinclude,
        "-I" + os.path.join(ROOT, "matching_engine", "cpp"),
        SRC,
        "-o", OUT,
        "-shared",
    ]
    if stress:
        cmd += ["-fsanitize=address,undefined", "-fno-omit-frame-pointer"]
    else:
        cmd.append("-DNDEBUG")

    # macOS 上 distutils 风格的扩展需要这些链接参数
    if sys.platform == "darwin":
        cmd += ["-undefined", "dynamic_lookup"]
        minver = sysconfig.get_config_var("MACOSX_DEPLOYMENT_TARGET")
        if minver:
            cmd += ["-mmacosx-version-min=" + minver]
    else:
        cmd += ["-fPIC"]

    cflags = sysconfig.get_config_var("CFLAGS") or ""
    # 仅借用解释器的 ABI 宏，避免发行版自带 -W 选项干扰 clang
    for token in cflags.split():
        if token.startswith(("-D", "-arch")):
            cmd.append(token)

    print(" ".join(cmd))
    subprocess.check_call(cmd)
    print("built:", os.path.relpath(OUT, ROOT))

    if stress:
        stress_src = os.path.join(
            ROOT, "tests", "cpp", "stress_test.cpp")
        stress_bin = os.path.join(ROOT, "tests", "cpp", "stress")
        cmd2 = [
            os.environ.get("CXX", "clang++"),
            "-std=c++17", "-O1", "-g",
            "-fsanitize=address,undefined", "-fno-omit-frame-pointer",
            "-I" + os.path.join(ROOT, "matching_engine", "cpp"),
            stress_src, "-o", stress_bin,
        ]
        print(" ".join(cmd2))
        subprocess.check_call(cmd2)
        print("built:", os.path.relpath(stress_bin, ROOT))


if __name__ == "__main__":
    main()
