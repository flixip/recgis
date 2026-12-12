'''矢量入图：状态（不读几何）+ 要素页（转 WGS84、限流）。

测三件容易出错的事：
  1. 属性字段与要素总数报得准（面板靠它说"18 个要素"）
  2. 要素出门一定是 4326——地图只认经纬度，重投影漏一次就飞到海里
  3. limit 是"驱动层裁剪"，不是读完再切：返回数 ≤ limit，truncated 说清楚
'''
from __future__ import annotations

import pytest

from minigis.catalog import Catalog
from minigis.catalog import VECTOR_LIMIT
from minigis.core import vectorslv


@pytest.fixture
def catalog(tmp_path):
    return Catalog(tmp_path)


def test_state_reports_layers_and_fields(catalog, make_geojson):
    path = make_geojson(count=3)
    state = catalog.vector(path).to_dict()

    assert state["features"] == 3
    assert state["geometry"] == "Polygon"
    assert state["crs"] == "EPSG:4326"
    assert state["multi_layer"] is False
    assert [layer["name"] for layer in state["layers"]]
    assert {"name", "rank"} <= set(state["fields"])
    assert state["path"].endswith("vec.geojson") and "\\" not in state["path"]


def test_features_are_wgs84(catalog, make_geojson):
    '''源是 3857，出门必须是经纬度——不然地图上会落到几内亚湾。'''
    path = make_geojson(count=2, crs="EPSG:3857", base=(12_580_000, 4_020_000))
    page = catalog.features(path, limit=10)
    coords = page.geojson["features"][0]["geometry"]["coordinates"][0][0]

    assert -180 <= coords[0] <= 180 and -90 <= coords[1] <= 90
    assert coords[0] == pytest.approx(113.0, abs=0.05)
    assert page.returned == 2 and page.truncated is False


def test_limit_cuts_and_says_so(catalog, make_geojson):
    path = make_geojson(count=5)
    page = catalog.features(path, limit=2)

    assert page.returned == 2 and page.truncated is True
    assert len(page.geojson["features"]) == 2


def test_default_limit_is_finite(catalog, make_geojson):
    '''默认档必须有限：一个 10 万要素的 shp 不该一次全塞给浏览器。'''
    assert 0 < VECTOR_LIMIT <= 20000


def test_missing_crs_is_rejected(tmp_path, make_geojson):
    '''GeoJSON 缺 crs 默认按 4326（RFC 7946 就这么定的），所以这个坑只出在
    shapefile：没有 .prj 就是真没坐标系，画上去只能落在 (0,0)。'''
    import geopandas as gpd

    source = make_geojson(count=1)
    target = tmp_path / "nocrs.shp"
    gpd.read_file(source).to_file(target)
    (tmp_path / "nocrs.prj").unlink()

    with pytest.raises(ValueError, match="没有坐标系"):
        Catalog(tmp_path).features(target, limit=10)


def test_unknown_layer_is_rejected(catalog, make_geojson):
    path = make_geojson(count=1)
    with pytest.raises(ValueError, match="没有这一层"):
        catalog.vector(path, layer="并不存在")


def test_properties_survive(catalog, make_geojson):
    path = make_geojson(count=2)
    props = catalog.features(path, limit=2).geojson["features"][0]["properties"]
    assert props["name"] == "块0" and props["rank"] == 0


def test_geojson_has_no_id_noise(catalog, make_geojson):
    '''to_json(drop_id=True)：属性里已经有业务主键，别再塞一个 "0"。'''
    feature = catalog.features(make_geojson(count=1), limit=1).geojson["features"][0]
    assert "id" not in feature


def test_layers_helper_skips_nothing(make_geojson):
    found = vectorslv.layers(make_geojson(name="one.geojson", count=1))
    assert len(found) == 1 and found[0][1] == "Polygon"
