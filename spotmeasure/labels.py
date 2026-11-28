"""拟合标记与结论原因的中文文案，集中管理便于界面与测试复用。"""

from __future__ import annotations

RECOMMENDATION_TEXT = {
    "two_spot": "倾向两颗",
    "one_spot": "倾向一颗",
    "ambiguous": "不确定（一颗/两颗证据冲突）",
    "failed": "拟合失败",
}

REASON_TEXT = {
    # 结论原因
    "two_spot_evidence_sufficient": "F 检验、残差改善、BIC 与自助稳定性均支持两颗",
    "bic_weak_but_otherwise_supported": "BIC 支持偏弱，但 F 检验与稳定性均支持两颗",
    "f_not_significant": "两颗的 F 检验不显著（p≥0.05），增加一颗没有足够统计依据",
    "improvement_small": "两颗相对一颗的残差改善不足 10%",
    "bic_not_support": "BIC 不支持更复杂的两颗模型（复杂度惩罚后无优势）",
    "bootstrap_collapse": "自助重采样中两颗频繁合并为一个位置，难以分辨",
    "bootstrap_center_drift": "自助重采样中心漂移过大（>0.6px 或 >0.5σ）",
    "bootstrap_low_success": "自助重采样失败比例高，解不稳定",
    "two_fit_unstable": "两颗拟合触及搜索边界或雅可比病态",
    "unresolved": "两颗中心间距小于 0.75σ，未达到可分辨尺度",
    "low_amplitude": "其中一颗幅度不足噪声的 2 倍",
    "amplitude_at_bound": "幅度估计贴在搜索边界，可能被截断",
    "sigma_at_bound": "宽度估计贴在搜索边界",
    "one_fit_failed": "单颗模型拟合失败，无法可靠比较",
    "two_fit_failed": "两颗模型拟合失败，仅保留单颗读数",
    "both_failed": "一颗与两颗模型均拟合失败",
}

FLAG_TEXT = {
    "ill_conditioned": "雅可比条件数过大，参数高度相关",
    "bootstrap_low_success": "自助重拟合成功率低",
    "center_at_bound": "中心贴在搜索边界（信息受限）",
    "center_outside_image": "中心位于图像边界之外（贴边光点）",
    "sigma_at_bound": "宽度贴在搜索边界",
    "amplitude_at_bound": "幅度贴在搜索边界",
    "bootstrap_unstable": "自助重采样中心不稳定",
    "collapse": "重采样中两颗频繁合并",
    "saturated_ignored": "已忽略饱和像素",
    "saturated_included": "存在饱和像素但未忽略",
    "insufficient_data": "可用像素不足",
    "fit_failed": "拟合失败",
}


def reason_text(code: str) -> str:
    return REASON_TEXT.get(code, FLAG_TEXT.get(code, code))


def flag_text(code: str) -> str:
    return FLAG_TEXT.get(code, code)
