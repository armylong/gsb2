"""单文件 CUE 表解析与校验。

支持的 CUE 形态 (单文件整卷 WAV):

    FILE "album.wav" WAVE
      TRACK 01 AUDIO
        TITLE "..."
        INDEX 00 00:00:00      # 可选: 前导起点 (pregap start)
        INDEX 01 00:02:00      # 正式起点
      TRACK 02 AUDIO
        ...

设计要点
--------
* 时间戳 ``MM:SS:FF`` 按 CUE 规范以 75 fps 换算成帧号 (依赖实际采样率)。
* 解析阶段保留每个条目所在的 *源码行号*, 报错时能指出具体位置。
* 解析与校验分开: :class:`CueParseError` 是语法层错误;
  顺序错误、越界等语义层错误由 :func:`validate` 返回 :class:`CueIssue` 列表,
  GUI 可以逐条列出而不是只报第一个。
* 只认 INDEX 00 / 01。其它 INDEX 号会被记录为 issue (位置说明清楚),
  不会静默吞掉。
"""

from __future__ import annotations

from dataclasses import dataclass, field
from pathlib import Path

CUE_FPS = 75  # CUE 规范: 时间戳第 3 段是 1/75 秒的扇区号


@dataclass
class CueIndex:
    """一个 INDEX 条目。"""

    number: int           # INDEX 号, 0=前导起点, 1=正式起点
    frame: int            # 换算到 WAV 里的采样帧位置
    timestamp: str        # 原始时间戳文本, 用于界面回显
    line: int             # 在 .cue 文件中的行号 (1 起)


@dataclass
class CueTrack:
    """一首曲目。"""

    number: int                       # TRACK 号 (CUE 里写的号, 通常 1..N)
    line: int                         # TRACK 行号
    title: str = ""
    indexes: dict[int, CueIndex] = field(default_factory=dict)

    @property
    def start_index(self) -> CueIndex | None:
        """INDEX 01, 正式起点。"""
        return self.indexes.get(1)

    @property
    def pregap_index(self) -> CueIndex | None:
        """INDEX 00, 前导起点; 没有前导时为 None。"""
        return self.indexes.get(0)


@dataclass
class CueSheet:
    """解析后的整卷分轨表。"""

    file_name: str
    file_line: int | None
    tracks: list[CueTrack]
    title: str = ""
    performer: str = ""
    path: Path | None = None

    def start_frames(self) -> list[int]:
        """所有正式起点 (INDEX 01) 的帧号, 按表上顺序。"""
        return [t.start_index.frame for t in self.tracks if t.start_index]


@dataclass
class CueIssue:
    """一条语义/结构问题, 带具体位置。"""

    line: int | None
    where: str          # 人类可读的位置描述, 如 "TRACK 02 / INDEX 01"
    message: str

    def __str__(self) -> str:
        loc = f"第 {self.line} 行" if self.line else "表外"
        return f"[{loc}] {self.where}: {self.message}"


class CueParseError(ValueError):
    """CUE 语法无法继续解析, 带行号。"""

    def __init__(self, line: int, message: str):
        super().__init__(f"第 {line} 行: {message}")
        self.line = line
        self.message = message


def frame_to_timestamp(frame: int, sample_rate: int) -> str:
    """采样帧号反算最接近的 CUE 时间戳 ``MM:SS:FF`` (界面回显用)。"""
    sector = int(round(frame / sample_rate * CUE_FPS))
    minutes, rest = divmod(sector, 60 * CUE_FPS)
    seconds, frac = divmod(rest, CUE_FPS)
    return f"{minutes:02d}:{seconds:02d}:{frac:02d}"


def timestamp_to_frame(ts: str, sample_rate: int) -> int:
    """``MM:SS:FF`` (75fps) 或 ``MM:SS:FFFFFFFF`` 风格时间戳转采样帧号。

    接受 3 段 (分:秒:扇区) 标准 CUE 写法; 扇区按四舍五入落到最近采样帧。
    """
    parts = ts.strip().split(":")
    if len(parts) != 3:
        raise ValueError(f"时间戳应为 MM:SS:FF 三段, 实际为 {ts!r}")
    try:
        minutes, seconds, fraction = (int(p) for p in parts)
    except ValueError as exc:
        raise ValueError(f"时间戳含非数字字段: {ts!r}") from exc
    if minutes < 0 or seconds < 0 or fraction < 0:
        raise ValueError(f"时间戳出现负数: {ts!r}")
    if seconds >= 60 or fraction >= CUE_FPS:
        raise ValueError(
            f"时间戳越界 (秒<60、扇区<75): {ts!r} "
            f"(秒={seconds}, 扇区={fraction})"
        )
    total_seconds = minutes * 60 + seconds + fraction / CUE_FPS
    # 标准做法 round half to even, 避免系统性偏半帧
    return int(round(total_seconds * sample_rate))


def _strip_quotes(token: str) -> str:
    token = token.strip()
    if len(token) >= 2 and token[0] == '"' and token[-1] == '"':
        return token[1:-1]
    return token


def parse_cue(text: str, sample_rate: int, path: Path | None = None) -> CueSheet:
    """把 CUE 文本解析成 :class:`CueSheet`。

    只做语法解析和时间戳换算; 顺序/越界类问题交给 :func:`validate`。
    ``sample_rate`` 必须与 WAV 实际采样率一致 (由调用方先读 WAV 头再传入)。
    """
    file_name = ""
    file_line: int | None = None
    tracks: list[CueTrack] = []
    title = ""
    performer = ""
    current: CueTrack | None = None
    # FILE 之后是否至少有一个 TRACK, 用来判断孤立指令
    seen_file = False

    for lineno, raw in enumerate(text.splitlines(), start=1):
        line = raw.strip()
        if not line or line.startswith("//"):
            continue
        # 简单词法: 引号内保留空格
        tokens = _tokenize(line)
        cmd = tokens[0].upper()

        if cmd == "TITLE":
            value = _rest_quoted(line, "TITLE")
            if current is not None:
                current.title = value
            else:
                title = value
        elif cmd == "PERFORMER":
            value = _rest_quoted(line, "PERFORMER")
            if current is None:
                performer = value
        elif cmd == "FILE":
            value = _first_quoted(line, "FILE")
            if not value:
                raise CueParseError(lineno, "FILE 缺少文件名")
            if seen_file:
                raise CueParseError(
                    lineno, "出现第二个 FILE, 本工具只支持单文件 CUE"
                )
            file_name = value
            file_line = lineno
            seen_file = True
        elif cmd == "TRACK":
            if len(tokens) < 3:
                raise CueParseError(lineno, "TRACK 缺少编号或类型")
            try:
                number = int(tokens[1])
            except ValueError as exc:
                raise CueParseError(
                    lineno, f"TRACK 编号不是整数: {tokens[1]!r}"
                ) from exc
            current = CueTrack(number=number, line=lineno)
            tracks.append(current)
        elif cmd == "INDEX":
            if current is None:
                raise CueParseError(lineno, "INDEX 出现在任何 TRACK 之外")
            if len(tokens) < 3:
                raise CueParseError(lineno, "INDEX 缺少编号或时间戳")
            try:
                idx_number = int(tokens[1])
            except ValueError as exc:
                raise CueParseError(
                    lineno, f"INDEX 编号不是整数: {tokens[1]!r}"
                ) from exc
            ts = tokens[2]
            try:
                frame = timestamp_to_frame(ts, sample_rate)
            except ValueError as exc:
                raise CueParseError(lineno, str(exc)) from exc
            current.indexes[idx_number] = CueIndex(
                number=idx_number, frame=frame, timestamp=ts, line=lineno
            )
        elif cmd in ("REM", "CATALOG", "ISRC", "FLAGS", "PREGAP", "POSTGAP"):
            # REM 注释整行跳过; PREGAP/POSTGAP 是相对时长写法, 本工具要求
            # 用绝对 INDEX 00, 遇到时明确提示而不是默默忽略。
            if cmd in ("PREGAP", "POSTGAP"):
                raise CueParseError(
                    lineno,
                    f"不支持 {cmd} 相对时长写法, 请改用绝对时间的 "
                    "INDEX 00 / INDEX 01",
                )
            continue
        else:
            # 未知指令: 宽松跳过 (不同刻录软件方言很多), 不致命
            continue

    if not file_name:
        raise CueParseError(0, "CUE 中没有 FILE 指令")
    if not tracks:
        raise CueParseError(0, "CUE 中没有任何 TRACK")

    return CueSheet(
        file_name=file_name,
        file_line=file_line,
        tracks=tracks,
        title=title,
        performer=performer,
        path=path,
    )


def validate(sheet: CueSheet, total_frames: int) -> list[CueIssue]:
    """对解析结果做语义校验, 返回全部问题 (空列表 = 通过)。

    检查项:
      1. 每首必须有 INDEX 01;
      2. 只允许 INDEX 00 / 01, 其它编号点名;
      3. INDEX 00 必须严格早于同轨 INDEX 01;
      4. 所有时间点落在 [0, total_frames] 内 (== total_frames 允许, 是空轨);
      5. 正式起点严格递增; 前导起点不得早于上一轨正式起点;
      6. 前导区间不得与上一轨自己的前导区间交叉 (INDEX 00 序列不回退)。
    """
    issues: list[CueIssue] = []
    prev_start: int | None = None
    prev_pregap: int | None = None

    for trk in sheet.tracks:
        label = f"TRACK {trk.number:02d}"
        si = trk.start_index
        if si is None:
            issues.append(CueIssue(trk.line, label, "缺少 INDEX 01 正式起点"))
            continue

        # 非 00/01 的 INDEX
        for num, idx in trk.indexes.items():
            if num not in (0, 1):
                issues.append(
                    CueIssue(
                        idx.line,
                        f"{label} / INDEX {num:02d}",
                        "只支持 INDEX 00(前导) 与 INDEX 01(正式起点),"
                        " 该条目不会被使用",
                    )
                )

        # 越界检查 (每个 index 单独报, 指出具体时间戳)
        for num, idx in trk.indexes.items():
            if idx.frame < 0 or idx.frame > total_frames:
                issues.append(
                    CueIssue(
                        idx.line,
                        f"{label} / INDEX {num:02d} ({idx.timestamp})",
                        f"指向帧 {idx.frame}, 超出 WAV 范围 "
                        f"[0, {total_frames}]",
                    )
                )

        # 同轨 00 与 01 的关系
        pi = trk.pregap_index
        if pi is not None and pi.frame >= si.frame:
            issues.append(
                CueIssue(
                    pi.line,
                    f"{label} / INDEX 00 ({pi.timestamp})",
                    f"前导起点 {pi.frame} 不早于本轨正式起点 "
                    f"{si.frame} ({si.timestamp})",
                )
            )

        # 正式起点顺序
        if prev_start is not None and si.frame <= prev_start:
            issues.append(
                CueIssue(
                    si.line,
                    f"{label} / INDEX 01 ({si.timestamp})",
                    f"正式起点 {si.frame} 没有晚于上一轨正式起点 "
                    f"{prev_start}, 分轨表顺序错误",
                )
            )

        # 前导起点不能早于上一轨正式起点 (否则吞掉上一首歌)
        if pi is not None and prev_start is not None and pi.frame < prev_start:
            issues.append(
                CueIssue(
                    pi.line,
                    f"{label} / INDEX 00 ({pi.timestamp})",
                    f"前导起点 {pi.frame} 早于上一轨正式起点 "
                    f"{prev_start}, 前导区间与上一轨冲突",
                )
            )
        # 前导序列本身也不能回退
        if pi is not None and prev_pregap is not None and pi.frame < prev_pregap:
            issues.append(
                CueIssue(
                    pi.line,
                    f"{label} / INDEX 00 ({pi.timestamp})",
                    f"前导起点 {pi.frame} 早于更前面的前导起点 "
                    f"{prev_pregap}, 顺序回退",
                )
            )

        prev_start = si.frame
        if pi is not None:
            prev_pregap = pi.frame

    return issues


def load_cue(path: str | Path, sample_rate: int) -> CueSheet:
    """从文件读取并解析 (不校验, 校验另调 :func:`validate`)。"""
    p = Path(path)
    # CUE 文件编码历史上很乱, utf-8 失败退回 gbk, 都失败用 replace
    try:
        text = p.read_text(encoding="utf-8")
    except UnicodeDecodeError:
        text = p.read_text(encoding="gbk", errors="replace")
    return parse_cue(text, sample_rate, path=p)


def _tokenize(line: str) -> list[str]:
    tokens: list[str] = []
    buf = ""
    in_quote = False
    for ch in line:
        if ch == '"':
            in_quote = not in_quote
            buf += ch
        elif ch.isspace() and not in_quote:
            if buf:
                tokens.append(buf)
                buf = ""
        else:
            buf += ch
    if buf:
        tokens.append(buf)
    return tokens


def _rest_quoted(line: str, cmd: str) -> str:
    rest = line[len(cmd):].strip()
    return _strip_quotes(rest)


def _first_quoted(line: str, cmd: str) -> str:
    rest = line[len(cmd):].strip()
    # FILE "a b.wav" WAVE -> 取第一个引号串, 没引号则取第一词
    if rest.startswith('"'):
        end = rest.find('"', 1)
        if end > 0:
            return rest[1:end]
    return rest.split()[0] if rest.split() else ""
