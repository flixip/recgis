"""渲染参数、图例、分级、色带、表达式与范围：给编辑态与属性面板用的纯计算接口。"""
from __future__ import annotations

import json
import urllib.parse
from pathlib import Path
from typing import Any

from fastapi import APIRouter, Body, HTTPException, Query

from minigis import render
from minigis.catalog import raster_brief
from minigis.core.rasterslv import detect
from .common import (
    DEMO, _bands_ok, _need_path, _need_raster, _need_raster_like,
    _raster_source, _spec, _titiler_url, _wgs84_bounds,
)

router = APIRouter()


@router.get("/api/classify")
def api_classify(path: str | None = None, band: int = 1,
                 method: str = "jenks", classes: int = 5) -> dict[str, Any]:
    """分级断点：等间距 / 分位数 / 自然间断，从抽样像元里算。

    前端只有 p2/p50/p98 几个汇总值，插不出真的自然间断；断点必须回到像元上算。
    像元取自 `snapshot()`：和属性面板、图例同一份抽样，换方法/段数不再重读一遍。
    """
    from minigis.catalog.info import snapshot
    from minigis.render import classify

    target = path or str(DEMO)
    snap = snapshot(target)
    if band < 1 or band > snap.bands:
        raise HTTPException(422, f"波段 {band} 不存在（这份数据只有 {snap.bands} 个）")
    values = snap.valid(band)
    try:
        breaks = classify.breaks(values, method=method, classes=classes)
    except classify.ClassifyError as exc:
        raise HTTPException(422, str(exc)) from exc
    return {"path": target, "band": band, "method": method,
            "classes": len(breaks) - 1, "breaks": breaks,
            "sampled": int(values.size)}


@router.get("/api/classify/methods")
def api_classify_methods() -> dict[str, Any]:
    from minigis.render import classify

    return {"methods": [{"id": key, "label": classify.METHOD_LABEL[key]}
                        for key in classify.METHODS],
            "min": classify.MIN_CLASSES, "max": classify.MAX_CLASSES}


@router.get("/api/ramps")
def api_ramps(steps: int = 8, name: str | None = None) -> dict[str, Any]:
    """色带清单：名字 + 几个色标。前端拿它画下拉里的色条，不自己维护色带表。

    `name` 给了就只算这一条（分级要按段数取色，别为 5 个色拉回 211 项）。
    """
    steps = max(3, min(256, steps))
    if name:
        colors = render.ramp_colors(name, steps)
        if not colors:
            raise HTTPException(422, f"色带不存在：{name}")
        return {"ramps": [{"name": name, "colors": colors}], "steps": steps}
    return {"ramps": render.ramp_list(steps), "steps": steps}


@router.get("/api/spec")
def api_spec(path: str | None = None,
             render_raw: str | None = Query(None, alias="render")) -> dict[str, Any]:
    path = path or str(DEMO)
    source = _raster_source(path)
    spec, helper = _spec(source, render_raw)
    return {"path": path, "render_helper": helper,
            "config": spec.to_config(), "query": spec.to_query(),
            "legend": render.legend_payload(spec, source), "meta": raster_brief(source)}


@router.get("/api/legend")
def api_legend(path: str | None = None,
               render_raw: str | None = Query(None, alias="render")) -> dict[str, Any]:
    """按一份**没保存的** render 算图例内容：表单草稿态的预览走这里。

    前端自己按色带给唯一值分色是错的（要和瓦片同一套规则），所以草稿也回来问一次。
    像元走 snapshot，问多少次都不重读文件。
    """
    path = path or str(DEMO)
    _need_raster_like(path)
    source = _raster_source(path)
    spec, helper = _spec(source, render_raw)
    return {"path": path, "render_helper": helper,
            "config": spec.to_config(), "legend": render.legend_payload(spec, source)}


@router.get("/api/quick")
def api_quick(path: str | None = None) -> dict[str, Any]:
    return api_spec(path, None)


@router.post("/api/expression")
def api_expression(body: dict[str, Any] = Body(...)) -> dict[str, Any]:
    """波段表达式：一条公式 -> 一份能直接出图的连续值渲染参数。

    产出的是**渲染参数**（与工具条上的签名一致），不是新文件：读 tile 之后、
    上色之前算一步 band math，源不动。拉伸端点按公式自己的 p2/p98 定——
    借某个波段的跨度去拉 NDVI（-1..1）会整幅压成一片灰，这是这条端点存在的理由。
    """
    path = _need_path(body)
    _need_raster(path)
    formula = body.get("formula")
    if not isinstance(formula, str) or not formula.strip():
        raise HTTPException(422, "formula 必填（如 (b4-b3)/(b4+b3)）")
    ramp = body.get("ramp") or "gray"
    if not isinstance(ramp, str):
        raise HTTPException(422, "ramp 必须是色带名")

    # 段数就是输出波段数：一段连续值、三段 RGB。档位跟着公式走，
    # 不让"公式是 NDVI 三段、档位是连续值"这种半对半错的组合流到出图那一步。
    mode = "rgb" if formula.count(";") == 2 else "continuous"
    raw: dict[str, Any] = {"mode": mode, "expression": formula}
    if mode == "continuous":
        raw["colormap"] = ramp
    _bands_ok(Path(path), raw)                          # 语法 + 引用不越界
    spec = render.parse_render(raw, strict=True)
    spans = [item or (0.0, 1.0)
             for item in render.expression.spans(path, spec.base.expression)]
    if spans:
        raw["rescale"] = ",".join(f"{low:g}:{high:g}" for low, high in spans)
        spec = render.parse_render(raw, strict=True)
    config = spec.to_config()
    return {
        "path": path, "formula": spec.base.expression,
        "bands": detect(path).bands_count,
        "span": [list(item) if item else None for item in spans],
        "render_helper": "none",
        "config": config, "query": spec.to_query(),
        "legend": render.legend_payload(spec, path),
        "preview": "/api/preview?path=" + urllib.parse.quote(path)
                   + "&render=" + urllib.parse.quote(json.dumps(config, ensure_ascii=False)),
    }


@router.get("/api/url")
def api_url(path: str | None = None,
            render_raw: str | None = Query(None, alias="render")) -> dict[str, Any]:
    path = path or str(DEMO)
    spec, helper = _spec(path, render_raw)
    url = _titiler_url(path, spec, "/tiles/WebMercatorQuad/{z}/{x}/{y}.png")
    return {"render_helper": helper, "titiler_url": url}


@router.get("/api/bounds")
def api_bounds(path: str | None = None) -> dict[str, Any]:
    """数据在 WGS84 下的范围，前端用它把视野摆到数据上。

    镶嵌（.mosjson）不是像素文件、rasterio 打不开，但索引里就写着 bounds；
    没有这一支前端 fit 会失败、停在很低层级，那一屏瓦片全落在扇出最大的一档。
    """
    west, south, east, north = _wgs84_bounds(path or str(DEMO))
    return {"bounds": [[south, west], [north, east]]}

