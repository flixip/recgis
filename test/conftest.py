r'''render 契约测试的公共夹具：栅格全部在 tmp_path 里现造。

契约测的是"参数怎么翻成 titiler 参数"，与影像内容无关，所以不拿 F:\gisdata
里的真 Sentinel——真影像会把测试变成"数据对不对"，还会把二进制塞进仓库。
确实需要真数据时（例如端到端切片），再从 gisdata 上裁一片：削波段、削分辨率，
落 test/ 下且单文件 <10MB。

GDAL_PAM 在这里 import 时就关掉，免得每跑一次在 tmp 旁边留一堆 .aux.xml。
'''
from __future__ import annotations

import json
import os
import sys
from pathlib import Path

import numpy as np
import pytest
import rasterio
from rasterio.enums import Resampling
from rasterio.transform import from_origin

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

os.environ.setdefault("GDAL_PAM_ENABLED", "NO")

_BLOCK = 32


def _tile(values, size):
    """把一串值铺成 (1, h, w)。"""
    total = size[0] * size[1]
    flat = np.resize(np.asarray(values), total)
    return flat.reshape(1, size[0], size[1])


@pytest.fixture
def make_tif(tmp_path):
    '''造一个地理参考齐全的小 GeoTIFF（默认 64×64、32×32 分块、UTM 50N）。

    参数全显式，不猜：波段数、dtype、nodata、色表、概览层都由调用方给。
    '''

    def _make(name="synthetic.tif", *, bands=1, dtype="uint8", size=(64, 64),
              values=None, nodata=None, palette=None, overviews=(),
              crs="EPSG:32650", res=(10, 10), tiled=True):
        path = tmp_path / name
        path.parent.mkdir(parents=True, exist_ok=True)
        profile = {
            "driver": "GTiff", "width": size[1], "height": size[0],
            "count": bands, "dtype": dtype, "crs": crs,
            "transform": from_origin(500_000, 3_500_000, res[0], res[1]),
            "nodata": nodata,
        }
        if tiled:
            profile.update({"tiled": True, "blockxsize": _BLOCK, "blockysize": _BLOCK})
        if bands > 1:
            profile["interleave"] = "pixel"
        if values is None:
            values = np.zeros((bands, size[0], size[1]), dtype=dtype)

        with rasterio.open(path, "w", **profile) as dst:
            dst.write(np.asarray(values, dtype=dtype))
            if palette:
                dst.write_colormap(1, palette)
            if overviews:
                dst.build_overviews(list(overviews), Resampling.nearest)

        assert path.stat().st_size < 8 << 20, "夹具不该造出大文件"
        return path

    return _make


@pytest.fixture
def discrete(make_tif):
    '''1 波段 uint8，0..5 六个值（0 作 nodata）→ 有效离散值 5 个。'''
    return make_tif("discrete.tif", values=_tile(np.arange(6), (64, 64)), nodata=0)


@pytest.fixture
def levels(make_tif):
    '''1 波段 uint8，256 级全铺满——超过 MAX_UNIQUE，应当落连续值。'''
    return make_tif("levels.tif", values=_tile(np.arange(256), (64, 64)))


@pytest.fixture
def floats(make_tif):
    '''1 波段 float32 连续值，p2/p98 一定不相等。'''
    rng = np.random.default_rng(0)
    return make_tif("floats.tif", dtype="float32",
                    values=rng.uniform(0, 100, (1, 64, 64)))


@pytest.fixture
def constant(make_tif):
    '''1 波段 float32 常量：p2 == p98，整份拉伸都得放弃。'''
    return make_tif("constant.tif", dtype="float32",
                    values=np.full((1, 64, 64), 7.5, dtype="float32"))


@pytest.fixture
def rgb3(make_tif):
    '''3 波段 uint8，每波段分布不同，拉伸三段互不相等。'''
    rng = np.random.default_rng(1)
    return make_tif("rgb.tif", bands=3, values=rng.integers(1, 250, (3, 64, 64)))


@pytest.fixture
def paletted(make_tif):
    '''1 波段 uint8 + 文件自带 ColorTable（nodata 0）。'''
    cmap = {v: (v * 40, 0, 0, 255) for v in range(1, 6)}
    return make_tif("paletted.tif", values=_tile(np.arange(6), (64, 64)),
                    nodata=0, palette=cmap)


@pytest.fixture
def two_band(make_tif):
    '''2 波段：渲染档位只有 1 或 3，按 1 号波段给默认。'''
    values = np.stack([
        _tile(np.arange(1, 4), (64, 64))[0],
        _tile(np.arange(1, 5), (64, 64))[0],
    ])
    return make_tif("two.tif", bands=2, values=values)


@pytest.fixture
def with_ovr(make_tif):
    '''带 2/4 两级 nearest 概览——quick_render 的快路径就靠这个。'''
    return make_tif("ovr.tif", values=_tile(np.arange(6), (64, 64)),
                    nodata=0, overviews=(2, 4))


def _polygon(x, y, size=1.0):
    return [[[x, y], [x + size, y], [x + size, y + size], [x, y + size], [x, y]]]


@pytest.fixture
def make_geojson(tmp_path):
    '''造一个 GeoJSON（默认 WGS84、Polygon、带 name 字段）。

    crs 给了就在文件里写老式 "crs" 成员——GDAL 仍认这一套，
    重投影用例靠它造"不是 4326"的源。'''

    def _make(name="vec.geojson", *, count=3, crs="EPSG:4326",
              base=(113.0, 34.0), size=0.6):
        features = [{
            "type": "Feature",
            "id": index,
            "geometry": {"type": "Polygon", "coordinates": _polygon(
                base[0] + index * size, base[1], size)},
            "properties": {"name": f"块{index}", "rank": index},
        } for index in range(count)]
        payload = {"type": "FeatureCollection", "features": features}
        if crs:
            payload["crs"] = {"type": "name", "properties": {"name": crs}}
        path = tmp_path / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(json.dumps(payload, ensure_ascii=False), encoding="utf-8")
        return path

    return _make
