"""渲染契约的值对象：类型别名、Rule/Stretch、四种 Render、取色三件套。

这一层不读文件、不碰 numpy——只回答"这组参数合不合法、要翻成什么参数包"。
载荷解析在 schema.py，默认档（要取数的那个）在 default.py。
"""
from __future__ import annotations

import ast
import json
import re
from dataclasses import dataclass
from typing import Any, ClassVar, Final, Literal, NewType

from minigis.render import nodata
from minigis.render.errors import GeoError
from minigis.render.stats import expr_span, snapshot_span, unique_values
Mode = Literal["rgb", "continuous", "unique", "classes"]
MODES: Final[tuple[Mode, ...]] = ("rgb", "continuous", "unique", "classes")

MAX_CLASSES: Final = 32            # LUT 只有 256 槽，每段至少 8 槽
MAX_TICKS: Final = 33
MAX_UNIQUE: Final = 512            # 逐值色表最多这么多项（8KB 也装不下更多）
MAX_EXPRESSION: Final = 300        # 一条公式的长度上限（防粘贴一整段脚本）

# 表达式只认 b1..bN 引用 + 数字 + 四则 + 括号。numexpr 本身能跑更大的子集
# （比较、where、mod…），但"引擎能跑"不等于"入口该收"——这里先把面收窄，
# 以后要放开哪一类是显式决定，不是默认漏进来。
EXPR_CHARS: Final = re.compile(r"^[bB0-9+\-*/().\s;]*$")
EXPR_WORD: Final = re.compile(r"[A-Za-z_][A-Za-z_0-9]*")
EXPR_BAND: Final = re.compile(r"^[bB](\d+)$")

BandIndex = NewType("BandIndex", int)   # 1-based
Hex = NewType("Hex", str)
Span = tuple[float, float]              # (low, high)，线上写成 "low:high"

RampName = str                          # 取值域随 rio-tiler 版本变，别写死 Literal
# ttserver 里注册的算法名：把 mask_cond 命中的像元挖成透明（见 core/nodata.py）
MASK_ALGORITHM: Final = nodata.ALGORITHM_NAME
CATEGORICAL_RAMPS: Final[frozenset[str]] = frozenset({
    "tab20", "tab20b", "tab20c", "set1", "set2", "set3",
    "paired", "accent", "dark2", "pastel1", "pastel2",
})


def rgba(raw: Any) -> tuple[int, int, int, int] | None:
    """'#rgb' / '#rrggbb' / '#rrggbbaa' -> (r,g,b,a)；解析不了返回 None。"""
    if not isinstance(raw, str):
        return None
    text = raw.strip().lstrip("#")
    if len(text) == 3:
        text = "".join(c * 2 for c in text)
    if len(text) not in (6, 8):
        return None
    try:
        channels = [int(text[i : i + 2], 16) for i in range(0, len(text), 2)]
    except ValueError:
        return None
    return (*channels, 255) if len(channels) == 3 else tuple(channels)  # type: ignore[return-value]


def hex_color(raw: Any) -> str:
    """能解析成 RGBA 才留，否则空串——颜色字段的唯一判据。"""
    text = str(raw or "").strip()[:32]
    return text if rgba(text) else ""


# ============================================================ 校验规则（唯一判据表）

class Rule:
    """所有边界判据只在这里出现一次：要么返回规范化后的值，要么抛 GeoError。

    四个 Render 子类的 __post_init__ 各留一行 Rule.xxx(...)，判据不再散落在各类里。
    """

    @staticmethod
    def limit(items: Any, cap: int, what: str) -> None:
        """数量上限超了就报，绝不静默截断。"""
        if len(items) > cap:
            raise GeoError(f"{what}最多 {cap} 个，收到 {len(items)} 个")

    # ---- 波段
    @staticmethod
    def bands(bands: tuple[BandIndex, ...], expression: str = "") -> tuple[BandIndex, ...]:
        """1 或 3 个波段；带表达式时允许空（读哪些波段由公式里的 bN 决定）。"""
        if not bands:
            if (expression or "").strip():
                return bands
            raise GeoError("波段号不能为空")
        if any(not isinstance(b, int) or b < 1 for b in bands):
            raise GeoError("波段号必须是 1 起的整数")
        if len(bands) not in (1, 3):
            raise GeoError("波段数只能是 1（单波段）或 3（RGB 合成）")
        return bands

    @staticmethod
    def single(bands: tuple[BandIndex, ...], want: int = 1, expression: str = "") -> BandIndex:
        if not bands and (expression or "").strip():
            return BandIndex(1)       # 表达式自己决定读哪些波段，这个号只是签名占位
        if len(bands) != want:
            raise GeoError(f"这个形态需要 {want} 个波段，收到 {len(bands)} 个")
        return bands[0]

    # ---- 表达式（band math：读 tile 之后、上色之前算一步）
    @staticmethod
    def expression(expr: str, bands: tuple[BandIndex, ...]) -> str:
        """公式的语法与越界判据都在这里：一个字符集、一个引用表、一条段数。

        段数就是输出波段数（1 段 = 单波段连续，3 段 = RGB），与渲染档位的
        波段数校验同一条规则——两处各写一半就会出现"能填不能画"。
        """
        text = (expr or "").strip()
        if not text:
            return ""
        if len(text) > MAX_EXPRESSION:
            raise GeoError(f"表达式最长 {MAX_EXPRESSION} 字符")
        if not EXPR_CHARS.match(text):
            raise GeoError("表达式只允许波段引用 b1…、数字、+ - * / ( ) 和空格")
        segments = [part.strip() for part in text.split(";")]
        if any(not part for part in segments):
            raise GeoError("表达式里有空段：三段用分号分隔，如 b4/b3;b3/b2;b2/b1")
        if len(segments) not in (1, 3):
            raise GeoError("表达式是 1 段（单波段）或 3 段（RGB，分号分隔）")
        top = len(bands)
        for part in segments:
            try:
                ast.parse(part, mode="eval")      # 字符集合规不等于能求值：`b1 +` 也要挡
            except SyntaxError as exc:
                raise GeoError(f"表达式语法不对：{exc.msg}") from None
            words = EXPR_WORD.findall(part)
            if not words:
                raise GeoError("表达式里没有波段引用（b1 / b2 …）")
            for word in words:
                hit = EXPR_BAND.match(word)
                if hit is None:
                    raise GeoError(f"表达式里的 {word!r} 不是波段引用（只认 b1、b2…）")
                index = int(hit.group(1))
                if index < 1:
                    raise GeoError("波段引用从 b1 起")
                if top and index > top:
                    raise GeoError(f"表达式引用了 b{index}，这份数据只有 {top} 个波段")
        return text

    # ---- 拉伸
    @staticmethod
    def spans(spans: tuple[Span, ...]) -> None:
        for low, high in spans:
            if not high > low:
                raise GeoError("拉伸区间需要 high > low")

    @staticmethod
    def span_of(spans: tuple[Span, ...], index: int, bands: int) -> Span | None:
        """空 = 留给快照；1 段 = 复用到所有波段；N 段 = 必须与波段数等长。"""
        if not spans:
            return None
        if len(spans) == 1:
            return spans[0]
        if len(spans) == bands:
            return spans[index]
        raise GeoError(f"拉伸 {len(spans)} 段与波段数 {bands} 不匹配")

    # ---- 单调
    @staticmethod
    def increasing(values: tuple[float, ...], what: str) -> None:
        if any(b <= a for a, b in zip(values, values[1:])):
            raise GeoError(f"{what}必须严格递增")

    # ---- 分级
    @staticmethod
    def ladder(start: float, steps: tuple[LadderStep, ...]) -> None:
        if len(steps) < 2:
            raise GeoError("分级至少 2 段")
        Rule.limit(steps, MAX_CLASSES, "分级段数")
        if any(a.below >= b.below for a, b in zip(steps, steps[1:])):
            raise GeoError("分级断点必须严格递增")
        if not steps[-1].below > start:
            raise GeoError("分级值域过窄，无法分段")

    @staticmethod
    def breaks(breaks: list[float], colors: list[Any]) -> None:
        """断点数 = 段数 + 1，颜色数 = 段数；两个平行数组必须对得上。"""
        if len(breaks) < 2:
            raise GeoError("分级断点至少 2 个（首尾各一）")
        Rule.limit(breaks, MAX_CLASSES + 1, "分级断点")
        if len(colors) != len(breaks) - 1:
            raise GeoError("分级颜色数量必须等于断点数 - 1")

    @staticmethod
    def ladder_span(spans: tuple[Span, ...], ladder: Ladder) -> None:
        """显式拉伸的端点必须与断点首尾同源，否则图例相对地图平移。"""
        if spans and spans[0] != ladder.span:
            raise GeoError("拉伸端点必须与断点首尾同源，否则图例会相对地图平移")

    # ---- 唯一值
    @staticmethod
    def unique(spans: tuple[Span, ...], entries: tuple[UniqueEntry, ...],
               paint: Paint | None) -> None:
        if spans:
            raise GeoError("唯一值不允许拉伸：一拉伸类别边界就糊成渐变")
        Rule.limit(entries, MAX_UNIQUE, "唯一值")
        if any(e.value < 0 for e in entries):
            raise GeoError("唯一值的键必须是非负整数")
        if paint is None and not entries:
            raise GeoError("唯一值要么给逐值颜色，要么给色带名，两个都没有就没法上色")
        if isinstance(paint, FilePalette) and entries:
            raise GeoError("文件自带色表与逐值颜色只能二选一")


# ============================================================ 基本参数

@dataclass(frozen=True, slots=True)
class Stretch:
    """拉伸：空 = 走快照 p2/p98；1 段 = 复用到所有波段；N 段 = 与波段数等长。"""
    spans: tuple[Span, ...] = ()

    def __post_init__(self) -> None:
        Rule.spans(self.spans)

    def span_for(self, index: int, bands: int) -> Span | None:
        return Rule.span_of(self.spans, index, bands)

    @classmethod
    def parse(cls, raw: str | None) -> "Stretch":
        if not raw:
            return cls()
        spans: list[Span] = []
        for item in str(raw).split(","):
            low, sep, high = item.strip().partition(":")
            if not sep or not low.strip() or not high.strip():
                raise GeoError("rescale 格式应为 low:high，多波段用逗号分隔")
            try:
                spans.append((float(low), float(high)))
            except ValueError:
                # 边界一进来就得是 GeoError：HTTP 层只把它翻成 422，
                # 漏成 ValueError 就是 500——调用方写错了数字却收到"服务器坏了"
                raise GeoError(f"rescale 里 '{item.strip()}' 不是数字") from None
        return cls(tuple(spans))

    def text(self) -> str:
        """config / vgfs query 形状：段内冒号，段间逗号。

        `%g` 只留 6 位有效数字——渲染够用，但 `to_config` -> `parse` 不是
        逐位可逆（浮点 p2/p98 会有 1e-6 量级的漂移），别拿字符串当精确存据。
        """
        return ",".join(f"{low:g}:{high:g}" for low, high in self.spans)

    def params(self) -> list[tuple[str, str]]:
        """titiler 形状：段内逗号、可重复 key。"""
        return [("rescale", f"{low:g},{high:g}") for low, high in self.spans]


@dataclass(frozen=True, slots=True)
class RenderBase:
    """换哪几个波段、怎么拉伸、哪些像元算没数据。形态无关，四态共用。

    `mask` 存的是**规范文本**（`=1,2,3`），不是文件声明的 nodata：
    文件里的 nodata 是数据属性（reader 自己用），这里是渲染时额外要挖掉的一批值。
    只做等值列表：区间（`<=0`）容易把"值合法只是很小"的真数据一起挖掉。

    `expression` 非空时这不是"读哪几个波段"，而是"读到 tile 之后怎么合"：
    波段由公式里的 bN 决定，所以 bands 允许为空；输出恒为 1 段或 3 段。
    """
    bands: tuple[BandIndex, ...]
    stretch: Stretch = Stretch()
    mask: str = ""
    expression: str = ""

    def __post_init__(self) -> None:
        expr = Rule.expression(self.expression, self.bands)
        Rule.bands(self.bands, expr)
        if expr.count(";") == 2 and self.bands and len(self.bands) != 3:
            raise GeoError("三段表达式出 RGB，bands 不能是单波段")

    def single(self, want: int = 1) -> BandIndex:
        return Rule.single(self.bands, want, self.expression)


# ============================================================ 三种着色

@dataclass(frozen=True, slots=True)
class FilePalette:
    """源文件自带 ColorTable：出图时一条色表参数都不传。"""
    MODE: ClassVar[Literal["file"]] = "file"


@dataclass(frozen=True, slots=True)
class RampPaint:
    """按色带给类别分色（服务端现算，色带名不进参数）。"""
    name: RampName


Paint = FilePalette | RampPaint


@dataclass(frozen=True, slots=True)
class UniqueEntry:
    value: int
    color: Hex
    label: str = ""


@dataclass(frozen=True, slots=True)
class LadderStep:
    below: float          # 该段上界（不含）；最后一段的上界含在段内
    color: Hex
    label: str = ""


@dataclass(frozen=True, slots=True)
class Ladder:
    """N 段 = N 个 (上界, 颜色, 标签) + 一个全局下界；左闭右开。

    breaks / palette / rescale 都是属性——一个事实的三种投影，
    "图例三段、地图五段" 这种错位在这里没有落点。
    """
    start: float
    steps: tuple[LadderStep, ...]

    def __post_init__(self) -> None:
        Rule.ladder(self.start, self.steps)

    @property
    def breaks(self) -> tuple[float, ...]:
        return (self.start, *(s.below for s in self.steps))

    @property
    def palette(self) -> tuple[Hex, ...]:
        return tuple(s.color for s in self.steps)

    @property
    def span(self) -> Span:
        return (self.start, self.steps[-1].below)


# ============================================================ 规范态（四态联合）

class Render:
    """四态共用骨架：一个波段组 + 拉伸。三种投影的公共段只在这里写一次，
    每个子类自己实现 to_config / to_query / to_titiler，只补它那点差异。"""

    MODE: ClassVar[Mode]
    QUERY_RESCALE: ClassVar[bool] = True   # classes 的 rescale 由断点推导，query 里不带
    base: RenderBase

    def _expr(self, override: str | None = None) -> str:
        """配方：调用方显式给的优先（草稿预览），否则用渲染自己带着的那条。"""
        raw = self.base.expression if override is None else override
        return (raw or "").strip()

    def _config_head(self) -> dict[str, Any]:
        out: dict[str, Any] = {"mode": self.MODE}
        if self.base.bands:
            out["bidx"] = list(self.base.bands)
        if self._expr():
            out["expression"] = self._expr()
        if self.base.stretch.spans:        # unique 禁拉伸，这里天然不命中
            out["rescale"] = self.base.stretch.text()
        if self.base.mask:
            out["mask_cond"] = self.base.mask
        return out

    def _query_head(self) -> dict[str, str]:
        out: dict[str, str] = {}
        if self.base.bands:
            out["bidx"] = ",".join(str(b) for b in self.base.bands)
        if self._expr():
            out["expression"] = self._expr()
        if self.MODE != "rgb":             # rgb 是老接口的默认档，不带 mode 也认
            out["mode"] = self.MODE
        if self.QUERY_RESCALE and self.base.stretch.spans:
            out["rescale"] = self.base.stretch.text()
        if self.base.mask:                 # 规范条件文本，原样露给看 spec 的人
            out["mask_cond"] = self.base.mask
        return out

    def _titiler_head(self, source: str, row: dict | None,
                      expression: str | None) -> list[tuple[str, str]]:
        expr = self._expr(expression)
        if expr and self.MODE == "unique":
            raise GeoError("表达式输出是连续浮点，唯一值从根上不可用")
        params: list[tuple[str, str]] = [("url", source)]
        # expression 与 bidx 互斥：传了公式，读哪些波段由公式里的 bN 决定
        params += ([("expression", expr)] if expr
                   else [("bidx", str(b)) for b in self.base.bands])
        if row and row.get("nodata") is not None:      # 0 是合法 nodata，别按真值判
            params.append(("nodata", str(row["nodata"])))
        if self.base.mask:
            # 一串值没法用单个 `nodata=` 表达，交给 ttserver 注册的 maskcond 算法
            params += [("algorithm", MASK_ALGORITHM),
                       ("algorithm_params",
                        json.dumps({"cond": self.base.mask}, separators=(",", ":")))]
        else:
            # 没列 nodata 也带上算法：它顺手把 NaN 挖成透明，
            # 否则没声明 nodata 的数据（L2A 就是）满屏黑边
            params += [("algorithm", MASK_ALGORITHM),
                       ("algorithm_params", json.dumps({"cond": ""}, separators=(",", ":")))]
        return params

    @staticmethod
    def _rescale(span: Span | None) -> list[tuple[str, str]]:
        return [("rescale", f"{span[0]:g},{span[1]:g}")] if span else []


@dataclass(frozen=True, slots=True)
class RgbRender(Render):
    MODE: ClassVar[Literal["rgb"]] = "rgb"
    base: RenderBase          # 恰好 3 波段；色表一律不存在

    def __post_init__(self) -> None:
        if self.base.expression and self.base.expression.count(";") != 2:
            raise GeoError("RGB 档的表达式要三段（分号分隔），如 b4/b3;b3/b2;b2/b1")
        self.base.single(want=3)

    def to_config(self) -> dict[str, Any]:
        return self._config_head()

    def to_query(self) -> dict[str, str]:
        return self._query_head()

    def to_titiler(self, *, source: str, row: dict | None = None,
                   expression: str | None = None) -> list[tuple[str, str]]:
        params = self._titiler_head(source, row, expression)
        expr = self._expr(expression)
        bands = self.base.bands or (BandIndex(1), BandIndex(2), BandIndex(3))
        for index, band in enumerate(bands):
            span = (self.base.stretch.span_for(index, 3)
                    or (expr_span(row, index) if expr else snapshot_span(row, band)))
            params += self._rescale(span)
        return params


@dataclass(frozen=True, slots=True)
class ContinuousRender(Render):
    MODE: ClassVar[Literal["continuous"]] = "continuous"
    base: RenderBase          # 恰好 1 波段
    ramp: RampName
    ticks: tuple[float, ...] = ()   # 只喂图例标注，不进 titiler

    def __post_init__(self) -> None:
        if self.base.expression.count(";") == 2:
            raise GeoError("三段表达式出 RGB：换到 RGB 档，别塞进连续值")
        self.base.single()
        Rule.increasing(self.ticks, "刻度")   # 只影响图例标注，仍按 400 口径

    def to_config(self) -> dict[str, Any]:
        out = self._config_head()
        out["colormap"] = self.ramp
        if self.ticks:
            out["ticks"] = list(self.ticks)
        return out

    def to_query(self) -> dict[str, str]:
        return {**self._query_head(), "colormap": self.ramp}

    def to_titiler(self, *, source: str, row: dict | None = None,
                   expression: str | None = None) -> list[tuple[str, str]]:
        params = self._titiler_head(source, row, expression)
        expr = self._expr(expression)
        band = self.base.bands[0] if self.base.bands else BandIndex(1)
        span = (self.base.stretch.span_for(0, 1)
                or (expr_span(row, 0) if expr else snapshot_span(row, band)))
        params += self._rescale(span)
        params.append(("colormap_name", self.ramp))
        return params


@dataclass(frozen=True, slots=True)
class UniqueRender(Render):
    MODE: ClassVar[Literal["unique"]] = "unique"
    base: RenderBase          # 恰好 1 波段；永不带 rescale
    paint: Paint | None = None    # 有 entries 时就不该有 paint：颜色只有一个来源
    entries: tuple[UniqueEntry, ...] = ()
    # 别名（值 -> 图例上写的名字）与上色来源无关：按色带上色也能给值起名，
    # 不该为了加个名字把颜色冻成逐值表。这是"解释"，不是"怎么画"。
    labels: tuple[tuple[int, str], ...] = ()

    def __post_init__(self) -> None:
        if self.base.expression.strip():
            raise GeoError("表达式输出是连续浮点，唯一值从根上不可用")
        self.base.single()
        Rule.unique(self.base.stretch.spans, self.entries, self.paint)

    def aliases(self) -> dict[int, str]:
        """合并两份别名：逐值条目自带的优先，其次是独立的那张表。"""
        merged = dict(self.labels)
        for entry in self.entries:
            if entry.label:
                merged[entry.value] = entry.label
        return {value: text for value, text in merged.items() if text}

    def to_config(self) -> dict[str, Any]:
        out = self._config_head()
        if self.entries:
            out["colors"] = {str(e.value): e.color for e in self.entries}
        elif isinstance(self.paint, RampPaint):
            out["colormap"] = self.paint.name
        else:
            # FilePalette 的参数就是"一条都不传"，光靠 mode/bidx 回读会被当成
            # "没给颜色"→ 兜 tab20，文件色表就悄悄丢了。这个键只做存档，不进 query。
            out["use_file_palette"] = True
        # labels 独立于 colors 落盘：逐值/色带/文件色板三种上色都能带别名
        aliases = self.aliases()
        if aliases:
            out["labels"] = {str(value): text for value, text in aliases.items()}
        return out

    def to_query(self) -> dict[str, str]:
        out = self._query_head()
        if self.entries:
            out["colormap"] = colors_table(self.entries)          # 内联 JSON：非 256 项 = 精确匹配
        elif isinstance(self.paint, RampPaint):
            out["colormap"] = self.paint.name
        return out

    def to_titiler(self, *, source: str, row: dict | None = None,
                   expression: str | None = None) -> list[tuple[str, str]]:
        params = self._titiler_head(source, row, expression)
        if self.entries:
            table = colors_table(self.entries)          # 逐值颜色：与 paint 无关
        elif isinstance(self.paint, RampPaint):
            table = unique_colormap(unique_values(row, self.base.bands[0]), self.paint.name)
        else:
            table = ""                                  # FilePalette：一条都不传
        if table:
            params.append(("colormap", table))
        return params


@dataclass(frozen=True, slots=True)
class ClassesRender(Render):
    MODE: ClassVar[Literal["classes"]] = "classes"
    QUERY_RESCALE: ClassVar[bool] = False     # query 只给 breaks + palette
    base: RenderBase          # 恰好 1 波段
    ladder: Ladder

    def __post_init__(self) -> None:
        self.base.single()
        Rule.ladder_span(self.base.stretch.spans, self.ladder)

    def to_config(self) -> dict[str, Any]:
        out = self._config_head()
        out["breaks"] = list(self.ladder.breaks)
        out["colors"] = list(self.ladder.palette)
        labels = [s.label for s in self.ladder.steps]
        if any(labels):
            out["labels"] = labels
        return out

    def to_query(self) -> dict[str, str]:
        out = self._query_head()
        out["breaks"] = ",".join(f"{b:g}" for b in self.ladder.breaks)
        out["palette"] = ",".join(self.ladder.palette)
        return out

    def to_titiler(self, *, source: str, row: dict | None = None,
                   expression: str | None = None) -> list[tuple[str, str]]:
        params = self._titiler_head(source, row, expression)
        scale, table = classes_lut(self.ladder)
        params += [("rescale", scale), ("colormap", table)]
        return params


type RenderSpec = RgbRender | ContinuousRender | UniqueRender | ClassesRender


# ============================================================ 入口（10 键闭集）
# legend 不在闭集里：图例是渲染的投影（见 legend_kind），它不会反过来改渲染参数。




# ============================================================ 取色三件套

def colors_table(entries: tuple[UniqueEntry, ...]) -> str:
    """逐值颜色 -> titiler 的 JSON 色表（非 256 项 = 精确匹配）。"""
    table = {str(e.value): list(rgba(e.color)[:3]) for e in entries if rgba(e.color)}
    return json.dumps(table, separators=(",", ":")) if table else ""


def unique_rgb(values: list[int], ramp: RampName) -> dict[int, tuple[int, int, int]]:
    """按色带给每个类别分色；分类色带按顺序取不重复色，连续色带按值域采样。

    瓦片和唯一值图例都走这一个函数：各写一遍的话，图上一种紫、图例一种蓝，
    而且没人看得出是哪边错了。返回 {值: (r,g,b)}，键序 = 传入 values 的顺序。
    """
    from rio_tiler.colormap import cmap as rio_cmap   # 局部导入：本模块不装 rio-tiler 也能 import

    if not values:
        return {}
    table = rio_cmap.get(ramp)
    if not table:
        raise GeoError(f"色带不存在：{ramp}")
    colors = [tuple(int(c) for c in table[k][:4]) for k in sorted(table)]
    if ramp in CATEGORICAL_RAMPS:
        picked: list[tuple] = []
        for color in colors:
            if color not in picked:
                picked.append(color)
                if len(picked) == len(values):
                    break
        picked = [picked[i % len(picked)] for i in range(len(values))] if picked else []
    else:
        low, high, last = min(values), max(values), len(colors) - 1
        picked = [colors[0] if high == low else colors[round((v - low) / (high - low) * last)]
                  for v in values]
    return {int(v): tuple(c[:3]) for v, c in zip(values, picked)}


def unique_colormap(values: list[int], ramp: RampName) -> str:
    """{值: 颜色} -> titiler 的 JSON 色表（图例走 unique_rgb，颜色从同一处来）。"""
    rgb = unique_rgb(values, ramp)
    if not rgb:
        return ""
    return json.dumps({str(v): list(c) for v, c in rgb.items()},
                      separators=(",", ":"))


def classes_lut(ladder: Ladder) -> tuple[str, str]:
    """断点 + 每段色 -> (rescale 端点, 256 项 LUT)。两个返回值必须同源。"""
    low, high = ladder.span
    span = high - low
    table: dict[str, list[int]] = {}
    for index in range(256):
        value = low + (index + 0.5) * span / 255.0     # 槽中点，与 floor((v-low)/span*255) 对齐
        step = next((s for s in ladder.steps if value < s.below), ladder.steps[-1])
        table[str(index)] = list(rgba(step.color)[:3])
    return f"{low:g},{high:g}", json.dumps(table, separators=(",", ":"))


__all__ = [
    'Mode',
    'MODES',
    'MAX_CLASSES',
    'MAX_TICKS',
    'MAX_UNIQUE',
    'BandIndex',
    'Hex',
    'Span',
    'RampName',
    'MASK_ALGORITHM',
    'CATEGORICAL_RAMPS',
    'rgba',
    'hex_color',
    'Rule',
    'Stretch',
    'RenderBase',
    'FilePalette',
    'RampPaint',
    'Paint',
    'UniqueEntry',
    'LadderStep',
    'Ladder',
    'Render',
    'RgbRender',
    'ContinuousRender',
    'UniqueRender',
    'ClassesRender',
    'RenderSpec',
    'colors_table',
    'unique_rgb',
    'unique_colormap',
    'classes_lut',
]
