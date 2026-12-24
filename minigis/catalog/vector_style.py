'''矢量符号化样式：服务级持久化的点/线/面样式，供地图图层、分享页与详情弹窗共用。

以前样式只挂在画布图层上（刷新就没了），现在它跟服务的图例一样属于服务：保存后
以后入图、分享快照与只读页都按这一套画。这里只做校验和归一化，不掺渲染逻辑。
'''
from __future__ import annotations

import math
import re
from typing import Any

POINT_SHAPES = ("circle", "square", "triangle", "diamond")
LINE_DASHES = ("solid", "dashed", "dotted")
_HEX = re.compile(r"^#[0-9a-fA-F]{6}$")


class VectorStyleError(ValueError):
    """矢量符号化参数不合法：API 层翻成 422。"""


def _section(raw: dict[str, Any], name: str, label: str) -> dict[str, Any]:
    value = raw.get(name)
    if not isinstance(value, dict):
        raise VectorStyleError(f"矢量符号化缺少 {label}（{name}）")
    return value


def _color(value: Any, label: str) -> str:
    if not isinstance(value, str) or not _HEX.match(value.strip()):
        raise VectorStyleError(f"{label}必须是 #rrggbb 颜色")
    return value.strip().lower()


def _number(value: Any, label: str, lo: float, hi: float) -> float:
    if isinstance(value, bool) or not isinstance(value, (int, float)) or not math.isfinite(value):
        raise VectorStyleError(f"{label}必须是数字")
    number = float(value)
    if number < lo or number > hi:
        raise VectorStyleError(f"{label}要在 {lo:g}–{hi:g} 之间")
    return round(number, 4)


def _choice(value: Any, label: str, allowed: tuple[str, ...]) -> str:
    if value not in allowed:
        raise VectorStyleError(f"{label}不认识（可选 {' / '.join(allowed)}）")
    return str(value)


def _flag(value: Any, label: str) -> bool:
    """可选开关：旧样式没存这个字段时按关闭算，存了就必须是真正的布尔值。"""
    if value is None:
        return False
    if not isinstance(value, bool):
        raise VectorStyleError(f"{label}必须是 true / false")
    return value


def check_vector_style(raw: Any) -> dict[str, Any]:
    """把提交上来的符号化折成规范结构；缺字段、越界、乱颜色都在这里报。"""
    if not isinstance(raw, dict):
        raise VectorStyleError("矢量符号化必须是一个对象（point / line / polygon）")

    point = _section(raw, "point", "点样式")
    line = _section(raw, "line", "线样式")
    polygon = _section(raw, "polygon", "面样式")

    return {
        "point": {
            "shape": _choice(point.get("shape"), "点形状", POINT_SHAPES),
            "size": _number(point.get("size"), "点大小", 4, 20),
            "color": _color(point.get("color"), "点描边色"),
            "fill": _color(point.get("fill"), "点填充色"),
            "opacity": _number(point.get("opacity"), "点不透明度", 0, 1),
        },
        "line": {
            "color": _color(line.get("color"), "线颜色"),
            "width": _number(line.get("width"), "线宽", 1, 10),
            "dash": _choice(line.get("dash"), "线型", LINE_DASHES),
            "opacity": _number(line.get("opacity"), "线不透明度", 0, 1),
            "raised3d": _flag(line.get("raised3d"), "3D 突起线"),
        },
        "polygon": {
            "color": _color(polygon.get("color"), "面描边色"),
            "fill": _color(polygon.get("fill"), "面填充色"),
            "width": _number(polygon.get("width"), "面边宽", 0, 8),
            "opacity": _number(polygon.get("opacity"), "面不透明度", 0, 1),
            "fillOpacity": _number(polygon.get("fillOpacity"), "面填充度", 0, 1),
        },
    }