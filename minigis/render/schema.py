"""载荷解析：宽松的 10 键 RenderInput → 严格 RenderSpec。

按 mode 分派、字段互斥、派生量不存——三条规矩在 parse 里落成代码，
界面和 HTTP 都只从这一个口子进来。
"""
from __future__ import annotations

from typing import Any, Final, Literal, TypedDict

from minigis.render import nodata
from minigis.render.errors import GeoError
from minigis.render.spec import (
    BandIndex, ClassesRender, ContinuousRender, FilePalette, Hex,
    Ladder, LadderStep, MAX_CLASSES, MAX_TICKS, MAX_UNIQUE, MODES, Mode, Paint, RampPaint, RenderBase, RenderSpec, RgbRender, Rule, Stretch, UniqueEntry,
    UniqueRender, hex_color,
)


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
    expression: str                             # band math：读 tile 之后、上色之前算一步


MODE_KEYS: Final[dict[Mode, frozenset[str]]] = {
    "rgb":        frozenset({"mode", "bidx", "rescale", "mask_cond", "expression"}),
    "continuous": frozenset({"mode", "bidx", "rescale", "colormap", "ticks", "mask_cond", "expression"}),
    "unique":     frozenset({"mode", "bidx", "colors", "labels", "colormap",
                             "use_file_palette", "mask_cond"}),
    "classes":    frozenset({"mode", "bidx", "rescale", "breaks", "colors", "labels",
                             "mask_cond", "expression"}),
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
    expression = str(data.get("expression") or "").strip()
    if expression and not data.get("bidx"):
        bands = ()                              # 读哪些波段由公式里的 bN 决定
    base = RenderBase(bands=bands, stretch=Stretch.parse(data.get("rescale")),
                      mask=mask, expression=expression)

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



__all__ = [
    'RenderInput',
    'MODE_KEYS',
    'CONFIG_KEYS',
    'QUERY_KEYS',
    'parse_render',
]
