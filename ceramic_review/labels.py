"""标签词表与语义归一化。

所有统计计算只使用归一化后的 0/1 码：

* 检台判断 ``decision``：0 = 合格（放行），1 = 退回（判色差）。
* 人工真值 ``truth``：0 = 正常（无色差），1 = 真色差。

输入里的中文/英文/数字写法都能映射到同一语义码。颜色名、检台名始终作为
不透明字符串透传：重命名（甚至整体替换成另一套名字）不会改变任何数值结果，
只会改变输出里显示的标签。
"""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any, Mapping

# 检台逐片判断的常见写法 -> 0/1。键统一小写、去空白。
DEFAULT_DECISION_ALIASES: dict[str, int] = {
    # 合格侧（0）
    "合格": 0,
    "通过": 0,
    "正常": 0,
    "放行": 0,
    "ok": 0,
    "okay": 0,
    "pass": 0,
    "passed": 0,
    "accept": 0,
    "accepted": 0,
    "good": 0,
    "0": 0,
    "false": 0,
    "no": 0,
    "n": 0,
    # 退回侧（1）
    "退回": 1,
    "退货": 1,
    "不合格": 1,
    "拒收": 1,
    "判退": 1,
    "差评": 1,
    "reject": 1,
    "rejected": 1,
    "fail": 1,
    "failed": 1,
    "ng": 1,
    "bad": 1,
    "1": 1,
    "true": 1,
    "yes": 1,
    "y": 1,
}

# 人工确认结果（真值）的常见写法 -> 0/1。
DEFAULT_TRUTH_ALIASES: dict[str, int] = {
    # 正常 / 无色差（0）
    "正常": 0,
    "合格": 0,
    "无色差": 0,
    "无": 0,
    "无色差": 0,
    "良品": 0,
    "ok": 0,
    "good": 0,
    "negative": 0,
    "neg": 0,
    "0": 0,
    "false": 0,
    "no": 0,
    # 真色差（1）
    "色差": 1,
    "真色差": 1,
    "真实色差": 1,
    "有色差": 1,
    "色差缺陷": 1,
    "缺陷": 1,
    "不良": 1,
    "不合格": 1,
    "defect": 1,
    "defective": 1,
    "positive": 1,
    "pos": 1,
    "1": 1,
    "true": 1,
    "yes": 1,
}

# 抽查类别（抽样层）的写法 -> 内部码。
CLASS_DISPUTED = "disputed"
CLASS_ORDINARY = "ordinary"

CLASS_ALIASES: dict[str, str] = {
    "争议": CLASS_DISPUTED,
    "有争议": CLASS_DISPUTED,
    "争议样片": CLASS_DISPUTED,
    "disputed": CLASS_DISPUTED,
    "disagree": CLASS_DISPUTED,
    "disagreement": CLASS_DISPUTED,
    "mixed": CLASS_DISPUTED,
    "普通": CLASS_ORDINARY,
    "普通样片": CLASS_ORDINARY,
    "常规": CLASS_ORDINARY,
    "ordinary": CLASS_ORDINARY,
    "normal": CLASS_ORDINARY,
    "routine": CLASS_ORDINARY,
    "unanimous": CLASS_ORDINARY,
}

DECISION_WORDS = ("合格", "退回")
TRUTH_WORDS = ("正常", "色差")


class LabelError(ValueError):
    """输入标签无法映射到合法的 0/1 语义。"""


def _canon_key(token: Any) -> str:
    if token is None:
        return ""
    if isinstance(token, str):
        return token.strip().lower()
    return str(token).strip().lower()


@dataclass(frozen=True)
class LabelVocab:
    """两套词表：检台判断与人工真值分开，避免“退回”和“色差”语义混淆。"""

    decision_aliases: Mapping[str, int] = field(
        default_factory=lambda: dict(DEFAULT_DECISION_ALIASES)
    )
    truth_aliases: Mapping[str, int] = field(
        default_factory=lambda: dict(DEFAULT_TRUTH_ALIASES)
    )
    decision_words: tuple[str, str] = DECISION_WORDS
    truth_words: tuple[str, str] = TRUTH_WORDS

    @classmethod
    def default(cls) -> "LabelVocab":
        return cls()

    def _code(self, token: Any, aliases: Mapping[str, int], what: str) -> int:
        if isinstance(token, bool):
            return int(token)
        if isinstance(token, int):
            if token in (0, 1):
                return token
            raise LabelError(f"{what} 标签只允许 0/1，收到 {token!r}")
        if isinstance(token, float):
            if token == 0.0 or token == 1.0:
                return int(token)
            raise LabelError(f"{what} 标签只允许 0/1，收到 {token!r}")
        # 百万片宽表里绝大多数单元格就是 "0"/"1"，走零分配快路径
        if isinstance(token, str):
            stripped = token.strip()
            if stripped == "0":
                return 0
            if stripped == "1":
                return 1
        key = _canon_key(token)
        if key in aliases:
            return int(aliases[key])
        # 兜底：纯数字字符串
        try:
            value = float(key)
        except ValueError:
            raise LabelError(
                f"无法识别的{what}标签 {token!r}；可在标签配置中补充别名，"
                f"或使用 {self.decision_words if what == '检台判断' else self.truth_words} / 0 / 1"
            ) from None
        if value in (0.0, 1.0):
            return int(value)
        raise LabelError(f"{what} 标签只允许 0/1，收到 {token!r}")

    def decision_code(self, token: Any) -> int:
        return self._code(token, self.decision_aliases, "检台判断")

    def truth_code(self, token: Any) -> int:
        return self._code(token, self.truth_aliases, "人工真值")

    def class_code(self, token: Any) -> str | None:
        """把抽查类别写法归一为 ``disputed`` / ``ordinary``；空值返回 None。"""
        if token is None:
            return None
        if isinstance(token, str) and not token.strip():
            return None
        key = _canon_key(token)
        if key in CLASS_ALIASES:
            return CLASS_ALIASES[key]
        # 允许直接写内部码
        if key in (CLASS_DISPUTED, CLASS_ORDINARY):
            return key
        raise LabelError(f"无法识别的抽查类别 {token!r}（应为 争议/disputed 或 普通/ordinary）")

    def decision_word(self, code: int) -> str:
        return self.decision_words[int(code)]

    def truth_word(self, code: int) -> str:
        return self.truth_words[int(code)]
