"""图例形态：由渲染形态唯一决定（"图例即契约"的可执行版本）。"""
from __future__ import annotations

from typing import Literal

from minigis.render.errors import GeoError
from minigis.render.spec import (
    ClassesRender, ContinuousRender, RenderSpec, RgbRender, UniqueRender,
)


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



__all__ = ['legend_kind']
