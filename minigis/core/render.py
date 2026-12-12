"""渲染契约：一份定义，三种投影。

    输入（宽松、可判）            规范态（严格、非法组合不存在）        下游（参数包）
    RenderInput(10 键)   --parse-->   RenderSpec(4 态联合)   --方法-->  config / query / titiler

三条硬规矩：
  1. 按 mode 分派，不靠"色表长什么样"猜意图；
  2. 三种形态（rgb/continuous/unique/classes）字段互斥，切换时必须整份替换；
  3. 派生量一律不存（breaks/palette/rescale 都是 Ladder 的属性）。
"""

from __future__ import annotations

import json
from dataclasses import dataclass
from typing import Any, ClassVar, Final, Literal, NewType, TypedDict

from minigis.core import nodata

# ============================================================ 基础量

class GeoError(Exception):
    """占位：换成仓库里的 vgfs.errors / vrms.packages.errors。"""

Mode = Literal["rgb", "continuous", "unique", "classes"]
MODES: Final[tuple[Mode, ...]] = ("rgb", "continuous", "unique", "classes")

MAX_CLASSES: Final = 32            # LUT 只有 256 槽，每段至少 8 槽
MAX_TICKS: Final = 33
MAX_UNIQUE: Final = 512            # 逐值色表最多这么多项（8KB 也装不下更多）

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
    def bands(bands: tuple[BandIndex, ...]) -> tuple[BandIndex, ...]:
        if any(not isinstance(b, int) or b < 1 for b in bands):
            raise GeoError("波段号必须是 1 起的整数")
        if len(bands) not in (1, 3):
            raise GeoError("波段数只能是 1（单波段）或 3（RGB 合成）")
        return bands

    @staticmethod
    def single(bands: tuple[BandIndex, ...], want: int = 1) -> BandIndex:
        if len(bands) != want:
            raise GeoError(f"这个形态需要 {want} 个波段，收到 {len(bands)} 个")
        return bands[0]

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
    """
    bands: tuple[BandIndex, ...]
    stretch: Stretch = Stretch()
    mask: str = ""

    def __post_init__(self) -> None:
        Rule.bands(self.bands)

    def single(self, want: int = 1) -> BandIndex:
        return Rule.single(self.bands, want)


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

    def _config_head(self) -> dict[str, Any]:
        out: dict[str, Any] = {"mode": self.MODE, "bidx": list(self.base.bands)}
        if self.base.stretch.spans:        # unique 禁拉伸，这里天然不命中
            out["rescale"] = self.base.stretch.text()
        if self.base.mask:
            out["mask_cond"] = self.base.mask
        return out

    def _query_head(self) -> dict[str, str]:
        out: dict[str, str] = {"bidx": ",".join(str(b) for b in self.base.bands)}
        if self.MODE != "rgb":             # rgb 是老接口的默认档，不带 mode 也认
            out["mode"] = self.MODE
        if self.QUERY_RESCALE and self.base.stretch.spans:
            out["rescale"] = self.base.stretch.text()
        if self.base.mask:                 # 规范条件文本，原样露给看 spec 的人
            out["mask_cond"] = self.base.mask
        return out

    def _titiler_head(self, source: str, row: dict | None,
                      expression: str | None) -> list[tuple[str, str]]:
        expr = (expression or "").strip()
        if expr and self.MODE == "unique":
            raise GeoError("表达式输出是连续浮点，唯一值从根上不可用")
        params: list[tuple[str, str]] = [("url", source)]
        params += ([("expression", expr)] if expr
                   else [("bidx", str(b)) for b in self.base.bands])
        if row and row.get("nodata") is not None:      # 0 是合法 nodata，别按真值判
            params.append(("nodata", str(row["nodata"])))
        if self.base.mask:
            # 一串值没法用单个 `nodata=` 表达，交给 ttserver 注册的 maskcond 算法
            params += [("algorithm", MASK_ALGORITHM),
                       ("algorithm_params",
                        json.dumps({"cond": self.base.mask}, separators=(",", ":")))]
        return params

    @staticmethod
    def _rescale(span: Span | None) -> list[tuple[str, str]]:
        return [("rescale", f"{span[0]:g},{span[1]:g}")] if span else []


@dataclass(frozen=True, slots=True)
class RgbRender(Render):
    MODE: ClassVar[Literal["rgb"]] = "rgb"
    base: RenderBase          # 恰好 3 波段；色表一律不存在

    def __post_init__(self) -> None:
        self.base.single(want=3)

    def to_config(self) -> dict[str, Any]:
        return self._config_head()

    def to_query(self) -> dict[str, str]:
        return self._query_head()

    def to_titiler(self, *, source: str, row: dict | None = None,
                   expression: str | None = None) -> list[tuple[str, str]]:
        params = self._titiler_head(source, row, expression)
        for index, band in enumerate(self.base.bands):
            params += self._rescale(self.base.stretch.span_for(index, 3) or snapshot_span(row, band))
        return params


@dataclass(frozen=True, slots=True)
class ContinuousRender(Render):
    MODE: ClassVar[Literal["continuous"]] = "continuous"
    base: RenderBase          # 恰好 1 波段
    ramp: RampName
    ticks: tuple[float, ...] = ()   # 只喂图例标注，不进 titiler

    def __post_init__(self) -> None:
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
        band = self.base.bands[0]
        span = (self.base.stretch.span_for(0, 1)
                or (expr_span(row) if (expression or "").strip() else snapshot_span(row, band)))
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

class RenderInput(TypedDict, total=False):
    """`render` 载荷的全部合法键。多一个都不认。"""
    mode: str
    bidx: list[int]
    rescale: str
    colormap: str                               # 色带名 或 {值:[r,g,b]} JSON
    colors: dict[str, str] | list[str]          # unique: 对象 / classes: 数组
    labels: dict[str, str] | list[str]
    breaks: list[float]
    palette: list[str]                          # 仅 query 形状（类比的 colors）
    ticks: list[float]
    use_file_palette: bool                      # unique 专用：颜色取自源文件色表
    mask_cond: str                              # nodata 值列表：'=0' / '=1,2,3'


MODE_KEYS: Final[dict[Mode, frozenset[str]]] = {
    "rgb":        frozenset({"mode", "bidx", "rescale", "mask_cond"}),
    "continuous": frozenset({"mode", "bidx", "rescale", "colormap", "ticks", "mask_cond"}),
    "unique":     frozenset({"mode", "bidx", "colors", "labels", "colormap",
                             "use_file_palette", "mask_cond"}),
    "classes":    frozenset({"mode", "bidx", "rescale", "breaks", "colors", "labels", "mask_cond"}),
}
CONFIG_KEYS: Final[frozenset[str]] = frozenset(RenderInput.__annotations__) - {"palette"}
QUERY_KEYS: Final[frozenset[str]] = frozenset({"mode", "bidx", "rescale", "colormap", "breaks", "palette"})


def _nums(raw: Any, cap: int, what: str) -> list[float]:
    """数值数组：超上限就报，不截断（截断=E 少了几段还照样出图）。"""
    if not isinstance(raw, list) or not raw:
        return []
    Rule.limit(raw, cap, what)
    try:
        return [float(v) for v in raw]
    except (TypeError, ValueError):
        raise GeoError(f"{what}里有转不成数字的项") from None


def _pos_ints(raw: Any) -> tuple[BandIndex, ...]:
    items = raw if isinstance(raw, list) else str(raw or "").split(",")
    out: list[BandIndex] = []
    for item in items:
        if str(item).strip() == "":
            continue
        try:
            value = int(str(item).strip())
        except ValueError:
            raise GeoError("bidx 需要逗号分隔的波段号") from None
        if value < 1:
            raise GeoError("bidx 必须 1 起")
        out.append(BandIndex(value))
    return tuple(out)


def _aliases(raw: Any) -> dict[int, str]:
    """唯一值别名（值 -> 图例上的名字）：一张独立于"怎么上色"的表。

    空串 = 没起名，图例照旧写值；文字按图例格子的余量截到 60 字。
    """
    if not isinstance(raw, dict):
        return {}
    out: dict[int, str] = {}
    for key, value in raw.items():
        text = str(value or "").strip()
        if not text:
            continue
        try:
            out[int(key)] = text[:60]
        except (TypeError, ValueError):
            continue
    return out


def _ladder(raw: dict) -> Ladder:
    """存储形状（breaks + colors + labels 三个平行数组）折成阶梯。"""
    breaks = _nums(raw.get("breaks"), MAX_CLASSES + 1, "分级断点")
    colors = raw.get("colors")
    if not isinstance(colors, list):
        raise GeoError("分级颜色必须是数组")
    Rule.breaks(breaks, colors)
    palette = [hex_color(c) for c in colors]
    if not all(palette):
        raise GeoError("分级颜色需要 #rrggbb")
    labels = raw.get("labels") if isinstance(raw.get("labels"), list) else []
    texts = [str(v or "")[:60] for v in labels[: len(palette)]]
    texts += [""] * (len(palette) - len(texts))
    return Ladder(
        start=breaks[0],
        steps=tuple(LadderStep(below=e, color=Hex(c), label=t)
                    for e, c, t in zip(breaks[1:], palette, texts)),
    )


def parse_render(raw: Any, *, shape: Literal["config", "query"] = "config",
                 strict: bool | None = None) -> RenderSpec:
    """入口唯一分派。

    strict=None -> config 宽容（丢弃越界键）、query 严格（400）。
    "丢弃"和"400"的区别不是风格，是调用方是不是我们自己的代码。
    """
    if not isinstance(raw, dict) or not raw:
        raise GeoError("render 必须是一个 JSON 对象")
    strict = (shape == "query") if strict is None else strict
    allowed = CONFIG_KEYS if shape == "config" else QUERY_KEYS

    unknown = set(raw) - allowed
    if unknown:
        if strict:
            raise GeoError(f"不认识的渲染字段：{sorted(unknown)}")
    else:
        unknown = set()
    data = {k: v for k, v in raw.items() if k in allowed}

    mode = str(data.get("mode") or "")
    if mode not in MODES:
        # legacy：老配置没有 mode，按"有什么字段"一次性归一，之后不再有"空形态"
        if "breaks" in data:
            mode = "classes"
        elif isinstance(data.get("colors"), dict):
            mode = "unique"
        elif len(_pos_ints(data.get("bidx") or [])) == 3:
            mode = "rgb"
        else:
            mode = "continuous"

    extra = (set(data) - {"mode"}) - MODE_KEYS[mode]
    if extra and strict:
        raise GeoError(f"{mode} 不接受这些字段：{sorted(extra)}")
    for key in extra:
        data.pop(key, None)

    bands = _pos_ints(data.get("bidx") or []) or (BandIndex(1),)
    try:
        mask = nodata.parse(data.get("mask_cond"))
    except nodata.CondError as exc:            # 契约层只认 GeoError
        raise GeoError(f"nodata 值不合法：{exc}") from None
    base = RenderBase(bands=bands, stretch=Stretch.parse(data.get("rescale")), mask=mask)

    if mode == "rgb":
        return RgbRender(base=base)

    if mode == "continuous":
        return ContinuousRender(
            base=base,
            ramp=str(data.get("colormap") or "gray"),
            ticks=tuple(_nums(data.get("ticks"), MAX_TICKS, "刻度")),
        )

    if mode == "unique":
        colors = data.get("colors")
        aliases = _aliases(data.get("labels"))
        entries: tuple[UniqueEntry, ...] = ()
        paint: Paint | None = None
        if data.get("use_file_palette"):
            if colors or data.get("colormap"):
                raise GeoError("use_file_palette 与 colors/colormap 只能二选一")
            paint = FilePalette()
        elif isinstance(colors, dict):
            Rule.limit(colors, MAX_UNIQUE, "唯一值")
            entries = tuple(
                UniqueEntry(value=int(k), color=Hex(hex_color(v)),
                            label=str(aliases.get(int(k), ""))[:120])
                for k, v in colors.items()
                if str(k).lstrip("-").isdigit() and hex_color(v)
            )
            if not entries:                 # 键或色全无效：退回色带，别把"全丢"当成功
                paint = RampPaint(name=str(data.get("colormap") or "tab20"))
        else:
            paint = RampPaint(name=str(data.get("colormap") or "tab20"))
        return UniqueRender(base=base, paint=paint, entries=entries,
                            labels=tuple(sorted(aliases.items())))

    # classes：query 形状是 palette，config 形状是 colors
    if shape == "query":
        data = {**data, "colors": data.get("palette") or []}
    return ClassesRender(base=base, ladder=_ladder(data))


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


# ============================================================ 记录侧取数（薄）

def snapshot_span(row: dict | None, band: int) -> Span | None:
    for item in (row or {}).get("stats") or []:
        if int(item.get("band") or 0) == band and {"p2", "p98"} <= set(item):
            return (float(item["p2"]), float(item["p98"]))
    return None


def expr_span(row: dict | None) -> Span | None:
    stats = (row or {}).get("stats") or []
    if stats and {"p2", "p98"} <= set(stats[0]):
        return (float(stats[0]["p2"]), float(stats[0]["p98"]))
    return None


def unique_values(row: dict | None, band: int) -> list[int]:
    for item in (row or {}).get("stats") or []:
        if int(item.get("band") or 0) == band:
            return [int(v) for v in (item.get("values") or [])]
    return []


# ============================================================ 能力与图例形态

@dataclass(frozen=True, slots=True)
class RenderCapability:
    """这一层能选哪几档、默认哪一档——同一条规则不再前后端各写一半。"""
    bands: int
    has_file_palette: bool
    discrete: tuple[int, ...] | None      # None = 浮点/基数超限，唯一值不可用

    @property
    def modes(self) -> tuple[Mode, ...]:
        if self.bands >= 3:
            base: tuple[Mode, ...] = ("rgb", "continuous", "classes")
            return base + (("unique",) if self.discrete else ())
        return tuple(m for m in ("unique", "continuous", "classes")
                     if m != "unique" or self.discrete)

    @property
    def default(self) -> Mode:
        if self.bands < 3 and (self.has_file_palette or (self.discrete and len(self.discrete) > 1)):
            return "unique"
        return "rgb" if self.bands >= 3 else "continuous"


# ============================================================ 快速渲染（用户什么都不填）

class RenderHelper:
    '''默认档：用户什么都不填时走这条。阈值与配色全挂在类属性上，改默认档只改这里。

    职责就两段，彼此不依赖：
      recommend()    纯决策：波段数 / 离散程度 / 有没有自带色表 -> 一份 RenderSpec
      quick_render() 取数：最粗 ovr 上的 p2/p98 与离散值个数——本模块唯一的 I/O

    和 RenderCapability 的分工：Capability 说"这份数据能选哪几档"，
    RenderHelper 说"没人选的时候默认给哪一档"。
    '''

    MAX_UNIQUE: ClassVar[int] = 32                          # 离散值 <= 它就推唯一值
    RGB_BANDS: ClassVar[tuple[BandIndex, ...]] = (1, 2, 3)  # BGR 顺序 / 4 波段得调用方覆盖
    RAMP: ClassVar[RampName] = 'gray'
    CATEGORICAL: ClassVar[RampName] = 'tab20'
    PCT: ClassVar[tuple[float, float]] = (2, 98)

    @classmethod
    def recommend(cls, *, bands: int, discrete: int | None = None,
                  spans: tuple[Span, ...] = (),
                  has_file_palette: bool = False) -> RenderSpec:
        '''把"几波段 / 离散值几个 / p2p98 拉伸 / 有没有自带色表"折成默认可用的
        RenderSpec。不读文件、不碰 numpy——规则全在这里。

        · 3 波段及以上 -> RGB 合成（取 RGB_BANDS）
        · 单波段 + 文件自带色表 -> 唯一值（一条色表参数都不传）
        · 单波段 + 离散值 <= MAX_UNIQUE -> 唯一值（按 CATEGORICAL 分色）
        · 其余 -> 连续值（RAMP + p2p98）
        · **不推分级**：断点怎么选涉及业务口径，属高级操作，留给用户显式选。
        '''
        if bands >= 3:
            stretch = Stretch(spans) if len(spans) in (0, 1, 3) else Stretch()
            return RgbRender(base=RenderBase(bands=cls.RGB_BANDS, stretch=stretch))

        single = RenderBase(bands=(BandIndex(1),))
        if has_file_palette:
            return UniqueRender(base=single, paint=FilePalette())
        if discrete is not None and discrete <= cls.MAX_UNIQUE:
            return UniqueRender(base=single, paint=RampPaint(name=cls.CATEGORICAL))
        return ContinuousRender(base=RenderBase(bands=(BandIndex(1),),
                                                stretch=Stretch(spans[:1])),
                                ramp=cls.RAMP)

    @classmethod
    def quick_render(cls, path=None, src=None,
                     *, pct: tuple[float, float] | None = None) -> RenderSpec:
        '''给一个文件，直接给出一份能立刻出图的 RenderSpec。

        只取两件事——拉伸范围、离散程度——且都从**最粗的概览层**上算
        （`rasterslv.sample` 的 decimated read），规则交给 recommend。
        实测（159M 像元、ovr 到 32）：只读 ~40 万像元，端到端 0.1s 量级；
        同一个文件让 GDAL 现算全图直方图要 0.71s 且吃满整幅。

        没有概览层的文件仍能跑，只是 GDAL 得扫基态才能降采样——那时它就不是
        "快速"档了，先 gdaladdo 更划算。

        两波段图按 1 号波段给单波段默认（渲染档位只有 1 或 3，凑不出合成立）。'''
        import numpy as np                        # 局部导入：契约层不背 numpy 依赖
        from minigis.core.primitives import nodata_mask
        from minigis.core.rasterslv import detect, sample

        low_pct, high_pct = cls.PCT if pct is None else pct
        meta = detect(path, src)
        take = min(meta.bands_count, 3)
        arr, _factor = sample(path, src, bidx=tuple(range(1, take + 1)))

        spans: list[Span] = []
        discrete: int | None = None
        for index, row in enumerate(arr):
            values = row[nodata_mask(row, meta.nodata)]
            if not values.size:
                continue
            low, high = (float(v) for v in np.percentile(values, (low_pct, high_pct)))
            spans.append((low, high))
            if index == 0 and np.issubdtype(values.dtype, np.integer):
                discrete = int(np.unique(values).size)
        if any(low >= high for low, high in spans):
            spans = []                        # 任一常量波段：整份拉伸都不给，走快照

        return cls.recommend(bands=meta.bands_count, discrete=discrete,
                             spans=tuple(spans), has_file_palette=meta.palette)


def legend_kind(spec: RenderSpec) -> Literal["ramp", "blocks", "entries"]:
    """图例形态由渲染形态唯一决定（"图例即契约"的可执行版本）。"""
    match spec:
        case ContinuousRender():
            return "ramp"
        case ClassesRender():
            return "blocks"
        case UniqueRender():
            return "entries"
        case RgbRender():
            raise GeoError("RGB 合成不出分类图例")

