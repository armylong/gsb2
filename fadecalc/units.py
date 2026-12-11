"""单位登记与换算。

所有强度统一换算到 W/m2，所有剂量（失色边界）统一换算到 J/m2。
换算均为线性：canonical = value * factor。未登记的单位可通过
{"name": ..., "to_si": <factor>} 的形式在输入中显式给出换算因子，
保证同一实验换用任何已登记单位都得到同一结论。
"""

INTENSITY_TO_SI = {
    "W/m2": 1.0,
    "mW/m2": 1e-3,
    "uW/m2": 1e-6,
    "kW/m2": 1e3,
    "W/cm2": 1e4,
    "mW/cm2": 1e-2,
}

DOSE_TO_SI = {
    "J/m2": 1.0,
    "mJ/m2": 1e-3,
    "kJ/m2": 1e3,
    "MJ/m2": 1e6,
    "GJ/m2": 1e9,
    "J/cm2": 1e4,
    "mJ/cm2": 1e-2,
    "kJ/cm2": 1e7,
    "Wh/m2": 3600.0,
    "kWh/m2": 3.6e6,
    "Wh/cm2": 3.6e4,
}


def _factor(spec, table, kind):
    """spec 可以是已登记单位名字符串，或 {"name":..., "to_si":...}。"""
    if isinstance(spec, str):
        if spec not in table:
            raise ValueError(
                f"未登记的{kind}单位 {spec!r}；"
                f"已登记：{sorted(table)}，或改用 {{'name':..., 'to_si': 因子}} 显式给出换算因子"
            )
        return table[spec]
    if isinstance(spec, dict):
        f = float(spec["to_si"])
        if not f > 0:
            raise ValueError(f"{kind}单位换算因子必须为正，得到 {f}")
        return f
    raise ValueError(f"无法识别的{kind}单位说明：{spec!r}")


def intensity_factor(spec):
    """返回该强度单位到 W/m2 的线性换算因子。"""
    return _factor(spec, INTENSITY_TO_SI, "强度")


def dose_factor(spec):
    """返回该剂量单位到 J/m2 的线性换算因子。"""
    return _factor(spec, DOSE_TO_SI, "剂量")
