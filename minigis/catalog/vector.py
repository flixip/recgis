'''矢量资源的 catalog 侧：入图资格（VectorState）+ 取一份能直接上地图的要素页。

分工与栅格一致：
    scan.py    零打开，只看文件名
    本模块      真正打开文件（pyogrio 读元信息 / geopandas 读要素），但只读
                "够画一张图"的量——总数照报，多的部分说清没给

要素一律重投影到 EPSG:4326 再出门：Leaflet 只认经纬度，这个转换不该由
前端各自实现一遍（各实现一遍迟早各错一遍）。
'''
from __future__ import annotations

import json
from pathlib import Path

from minigis.catalog.model import FeaturePage, VectorLayer, VectorState
from minigis.core import vectorslv

# 一次最多画多少要素：再多浏览器也画不动，而且传输量比一张图的信息量大得多
VECTOR_LIMIT = 2000
VECTOR_MAX = 20000


def check(path, layer: str | None = None) -> VectorState:
    '''入图资格：坐标系、字段、层清单、当前层要素数。不读任何几何。'''
    target = Path(path)
    found = vectorslv.layers(target)
    if not found:
        raise ValueError(f'没有矢量图层：{target.name}')
    names = [name for name, _geom in found]
    chosen = layer or names[0]
    if chosen not in names:
        raise ValueError(f'没有这一层：{chosen}（现有 {"/".join(names)}）')

    meta = vectorslv.detect(target, layer=chosen)
    return VectorState(
        path=target,
        driver=meta.driver,
        crs=vectorslv.crs_label(meta.crs),
        fields=meta.fields,
        layers=tuple(VectorLayer(name=name, geometry=geom) for name, geom in found),
        layer=chosen,
        features=meta.feature_count,
        geometry=meta.geometry_type or None,
    )


def features(path, layer: str | None = None, limit: int = VECTOR_LIMIT,
             simplify: float | None = None) -> FeaturePage:
    '''读前 limit 个要素 -> WGS84 GeoJSON。truncated=True 表示地图上只画了一部分。'''
    cap = max(1, min(int(limit or VECTOR_LIMIT), VECTOR_MAX))
    gdf, total = vectorslv.view(path, layer=layer, limit=cap, simplify=simplify)
    data = json.loads(gdf.to_json(drop_id=True))
    returned = len(data.get('features') or ())
    return FeaturePage(layer=layer, returned=returned,
                       truncated=total > returned, geojson=data)
