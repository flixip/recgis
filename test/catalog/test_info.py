'''属性面板的数据面：栅格结构/抽样统计/取值画像，矢量几何构成/属性表。

这里守的几条口径：
  1. 统计是**抽样**——sample_factor / sample_pixels 必须如实报，别让前端当全量
  2. 离散取值画像只给"单波段整数且类别不多"的数据，浮点/连续一律空
  3. 属性表不含几何，分页走驱动层（offset/limit），越界给空页不报错
  4. 点/线/面按 geom_type 分类，数量多到上限就 truncated，不假装数完了
'''
from __future__ import annotations

import json

import pytest

from minigis.catalog import TABLE_MAX, Catalog


@pytest.fixture
def catalog(tmp_path):
    return Catalog(tmp_path)


# ------------------------------------------------------------------ 栅格


def test_raster_info_grid_and_structure(catalog, paletted):
    info = catalog.raster_info(paletted).to_dict()

    assert info["shape"] == [64, 64] and info["bands"] == 1
    assert info["dtypes"] == ["uint8"]
    assert info["crs"] == "EPSG:32650" and info["res_unit"] == "metre"
    assert info["res"] == [10.0, 10.0]
    assert info["driver"] == "GTiff" and info["nodata"] == 0
    assert len(info["bounds"]) == 4
    # 原点 500000,3500000 是 UTM 50N 中央经线 -> 东经 117 度
    assert info["bounds_wgs84"][0] == pytest.approx(117.0, abs=0.3)
    assert info["sample_factor"] >= 1 and info["sample_pixels"] > 0


def test_raster_info_stats_skip_nodata_and_palette_colors(catalog, paletted):
    info = catalog.raster_info(paletted).to_dict()
    stat = info["stats"][0]

    assert (stat["min"], stat["max"]) == (1.0, 5.0)
    assert stat["unique"] == 5
    assert stat["valid_percent"] == pytest.approx(100 * 5 / 6, abs=0.2)
    assert [bucket["value"] for bucket in info["classes"]] == [1, 2, 3, 4, 5]
    assert info["classes"][0]["color"] == "#280000"      # 色板里 1 -> (40,0,0)
    assert sum(bucket["count"] for bucket in info["classes"]) == stat["valid"]
    assert sum(bucket["percent"] for bucket in info["classes"]) == pytest.approx(100, abs=0.2)


def test_raster_info_classes_only_for_discrete(catalog, floats, levels):
    '''浮点没有类别；整数但 256 级也不是"类别"，都不给取值画像。'''
    assert catalog.raster_info(floats).classes == ()
    assert catalog.raster_info(levels).classes == ()


def test_raster_info_float_stats(catalog, floats):
    stat = catalog.raster_info(floats).stats[0]
    assert stat.min is not None and stat.p2 < stat.p98
    assert stat.valid == stat.total                     # 没有 nodata，全有效


def test_raster_info_geographic_uses_degree(catalog, make_tif):
    path = make_tif("geo.tif", crs="EPSG:4326", res=(0.01, 0.01))
    info = catalog.raster_info(path)
    assert info.res_unit == "degree"
    assert info.res == (0.01, 0.01)


def test_raster_info_reports_overviews_and_cog(catalog, with_ovr):
    info = catalog.raster_info(with_ovr)
    assert info.ovrs == (2, 4)
    # 夹具默认分块 + 内嵌概览：按 RasterMeta 口径就是 COG（但没显式 LAYOUT 标记）
    assert info.is_cog is True
    assert info.layout is None


def test_expression_info_counts_the_formula_not_the_source(catalog, make_tif):
    '''表达式服务不落文件：General 页该显示公式那一段，不是源文件那几个波段。'''
    import numpy as np

    # b1 全 10、b2 全 20 -> (b2-b1)/(b2+b1) 恒等于 1/3
    values = np.full((2, 64, 64), 10, dtype="float32")
    values[1] = 20
    path = make_tif("expr.tif", bands=2, dtype="float32", values=values)

    info = catalog.expression_info(path, "(b2-b1)/(b2+b1)")
    assert info.bands == 1 and info.dtypes == ("float64",)
    assert info.band_names == ("(b2-b1)/(b2+b1)",)
    assert info.nodata is None and info.classes == ()
    stat = info.stats[0]
    assert stat.mean == pytest.approx(1 / 3, abs=1e-5)
    assert stat.valid == stat.total == 64 * 64
    # 常数结果：p2/p98 相同，前端拉伸会自己兜一个对称窗口
    assert stat.p2 == pytest.approx(stat.p98)


def test_expression_info_skips_invalid_pixels(catalog, make_tif):
    '''分母为 0 的像元算不出值：不能算进统计（否则 0 会把分布拉偏）。'''
    import numpy as np

    values = np.full((2, 8, 8), 4, dtype="float32")
    values[:, :4] = 0                 # 上半：b1=b2=0 -> 0/0，算不出值
    path = make_tif("expr_bad.tif", bands=2, dtype="float32", values=values)

    stat = catalog.expression_info(path, "(b2-b1)/(b2+b1)").stats[0]
    assert stat.valid == pytest.approx(stat.total / 2, rel=0.03)
    assert stat.mean == pytest.approx(0, abs=1e-6)      # 有效值全是 (4-4)/(4+4)


# ------------------------------------------------------------------ 矢量


def test_vector_info_counts_and_fields(catalog, make_geojson):
    info = catalog.vector_info(make_geojson(count=3)).to_dict()

    assert info["features"] == 3
    assert info["counts"]["polygon"] == 3
    assert info["counts"]["point"] == 0 and info["counts"]["line"] == 0
    assert info["counts"]["truncated"] is False
    assert info["layers"][0]["geometry"] == "Polygon"
    kinds = {field["name"]: field["kind"] for field in info["fields"]}
    assert kinds["name"] == "text" and kinds["rank"] == "number"
    assert info["bounds_wgs84"][0] == pytest.approx(113.0, abs=0.01)


def test_vector_info_mixed_geometry(catalog, tmp_path):
    def feature(geometry, name):
        return {"type": "Feature", "properties": {"name": name}, "geometry": geometry}

    payload = {
        "type": "FeatureCollection",
        "features": [
            feature({"type": "Point", "coordinates": [113.0, 34.0]}, "点1"),
            feature({"type": "Point", "coordinates": [113.1, 34.1]}, "点2"),
            feature({"type": "LineString", "coordinates": [[113.0, 34.0], [113.2, 34.2]]}, "线1"),
            feature({"type": "Polygon",
                     "coordinates": [[[113, 34], [113.1, 34], [113.1, 34.1], [113, 34]]]}, "面1"),
        ],
    }
    path = tmp_path / "mixed.geojson"
    path.write_text(json.dumps(payload), encoding="utf-8")

    counts = catalog.vector_info(path).counts
    assert (counts.point, counts.line, counts.polygon) == (2, 1, 1)
    assert counts.scanned == 4


# ------------------------------------------------------------------ 属性表


def test_attribute_page_pages_without_geometry(catalog, make_geojson):
    page = catalog.vector_table(make_geojson(count=5), offset=1, limit=2).to_dict()

    assert page["total"] == 5 and page["offset"] == 1
    assert [row[0] for row in page["rows"]] == ["块1", "块2"]
    assert len(page["rows"][0]) == 2                     # name + rank，没有 geometry
    assert page["truncated"] is True
    assert [column["name"] for column in page["columns"]] == ["name", "rank"]


def test_attribute_page_past_end_keeps_columns(catalog, make_geojson):
    page = catalog.vector_table(make_geojson(count=2), offset=99, limit=10)
    assert page.rows == ()
    assert page.total == 2
    assert [column.name for column in page.columns] == ["name", "rank"]


def test_attribute_page_clamps_limit(catalog, make_geojson):
    page = catalog.vector_table(make_geojson(count=2), limit=99999)
    assert page.limit == TABLE_MAX

