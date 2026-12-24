r'''tools：四个算子的校验语义 + 作业表。

校验是面板上"能不能点"的那一层，所以测试盯的是**文案里最关键的一句**：
填错了要说清是哪个字段、为什么、怎么改。真跑（gdal_translate / .mosjson）各留
一条，证明 run 与校验吃的是同一份 Params，而不是两套参数。

数据全部 make_tif 现造（64×64），几秒钟跑完；真影像上的转化另有人工验收。
'''
from __future__ import annotations

import time
from dataclasses import dataclass
from pathlib import Path

import numpy as np
import pytest

from minigis import tools
from minigis.catalog import cog as cog_io
from minigis.catalog import mosaic as mosaic_index
from minigis.catalog.scan import Rule
from minigis.tools import CogParams, ExpressionParams, MosaicParams, SlopeParams, TerrainParams
from minigis.tools.base import Job, Jobs, Params, Tool


def _cog(make_tif, name="a.tif", **kwargs):
    """造一份小图并转成 COG：镶嵌与"已经是 COG"的用例都要它。"""
    source = make_tif(name, **kwargs)
    return cog_io.convert(source, mode="cog").target


def _fields(check, level):
    return {item.field for item in check.__getattribute__(f"{level}s")}


def _messages(check, level):
    return " / ".join(item.message for item in check.__getattribute__(f"{level}s"))


class TestCogParams:
    def test_empty_source_blocks(self):
        check = CogParams.from_form({}).validate()
        assert not check.ok
        assert "source" in _fields(check, "error")

    def test_missing_file_blocks(self, tmp_path):
        check = CogParams.from_form({"source": str(tmp_path / "nope.tif")}).validate()
        assert not check.ok
        assert "文件不存在" in _messages(check, "error")

    def test_target_defaults_beside_source(self, make_tif):
        source = make_tif("raw.tif")
        params = CogParams.from_form({"source": str(source)})
        assert params.target() == source.with_name("raw_cog.tif")

    def test_already_cog_is_warning_not_error(self, make_tif):
        made = _cog(make_tif, "done.tif")
        check = CogParams.from_form({"source": str(made)}).validate()
        assert check.ok, "已经是 COG 不该拦：参数（压缩/块大小）可能就是要换的"
        assert "已经是 COG" in _messages(check, "warning")

    def test_existing_target_blocks_until_overwrite(self, make_tif):
        source = make_tif("raw.tif")
        taken = source.with_name("raw_cog.tif")
        taken.write_bytes(b"")
        params = CogParams.from_form({"source": str(source), "overwrite": False})
        check = params.validate()
        assert not check.ok
        assert "overwrite" in _fields(check, "error")
        again = CogParams.from_form({"source": str(source), "overwrite": True}).validate()
        assert again.ok

    def test_blocksize_must_be_multiple_of_16(self, make_tif):
        source = make_tif("raw.tif")
        check = CogParams.from_form({"source": str(source), "blocksize": 513}).validate()
        assert "blocksize" in _fields(check, "error")

    def test_filename_cannot_carry_path(self, make_tif):
        source = make_tif("raw.tif")
        check = CogParams.from_form({"source": str(source), "filename": "sub/x.tif"}).validate()
        assert "filename" in _fields(check, "error")

    def test_palette_needs_nearest(self, make_tif):
        source = make_tif("pal.tif", palette={1: (1, 2, 3, 255)})
        check = CogParams.from_form({"source": str(source)}).validate()
        assert "overview_resampling" in _fields(check, "warning")

    def test_run_writes_a_cog(self, make_tif):
        source = make_tif("raw.tif")
        params = CogParams.from_form({"source": str(source), "compress": "ZSTD"})
        steps: list[str] = []
        result = tools.get("cog").run(params, lambda step, pct: steps.append(step))
        assert result["target"].endswith("raw_cog.tif")
        # 64×64 比一块还小，驱动不会建概览（OVERVIEWS=AUTO 的最小层级要 512 像素），
        # 所以这里只认"布局是 COG"，概览交给真影像那条用例
        assert result["is_cog"] and result["size"] > 0
        assert result["compress"] == "ZSTD"
        assert "重排为 COG" in steps


class TestCogInplace:
    """开始页发布前置：原地替换成 COG，路径不变、失败不动原文件。"""

    def test_already_cog_blocks(self, make_tif):
        made = _cog(make_tif, "done.tif")
        check = tools.INPLACE_COG.check({"source": str(made)})
        assert not check.ok
        assert "已经是 COG" in _messages(check, "error")

    def test_non_raster_blocks(self, tmp_path):
        note = tmp_path / "note.txt"
        note.write_text("hi", encoding="utf-8")
        check = tools.INPLACE_COG.check({"source": str(note)})
        assert not check.ok
        assert "只有栅格" in _messages(check, "error")

    def test_replaces_same_path_and_clears_old_ovr(self, make_tif):
        source = make_tif("raw.tif")
        # 先建一份外挂 .ovr：原地转完后旧旁车必须清掉，否则内嵌/外挂并存是脏状态
        cog_io.convert(source, mode="external")
        assert source.with_name("raw.tif.ovr").exists()
        assert cog_io.check(source).is_cog is False

        params = tools.INPLACE_COG.params.from_form({"source": str(source)})
        result = tools.INPLACE_COG.run(params, lambda step, pct: None)
        assert result["in_place"] is True and result["created"] is True
        assert result["path"] == source.as_posix()
        assert source.exists() and not source.with_name("raw.tif.ovr").exists()
        state = cog_io.check(source)
        assert state.is_cog is True and state.source == "internal"
        # 再来一次是 no-op：不重写、不报错
        again = cog_io.convert_in_place(source)
        assert again.created is False


class TestMosaicParams:
    def test_two_sources_minimum(self, make_tif):
        one = _cog(make_tif, "one.tif")
        check = MosaicParams.from_form({"paths": [str(one)]}).validate()
        assert "paths" in _fields(check, "error")
        assert "至少两块" in _messages(check, "error")

    def test_non_cog_is_error(self, make_tif):
        one = _cog(make_tif, "one.tif")
        plain = make_tif("plain2.tif")
        check = MosaicParams.from_form({"paths": [str(one), str(plain)]}).validate()
        assert not check.ok
        assert "还不是 COG" in _messages(check, "error")

    def test_cross_folder_blocks(self, make_tif, tmp_path):
        one = _cog(make_tif, "one.tif")
        other = _cog(make_tif, "sub/two.tif")
        check = MosaicParams.from_form({"paths": [str(one), str(other)]}).validate()
        assert "同一个文件夹" in _messages(check, "error")

    def test_band_mismatch_blocks(self, make_tif):
        one = _cog(make_tif, "one.tif")
        rgb = _cog(make_tif, "two.tif", bands=3)
        check = MosaicParams.from_form({"paths": [str(one), str(rgb)]}).validate()
        assert "波段数不一致" in _messages(check, "error")

    def test_dtype_difference_warns(self, make_tif):
        one = _cog(make_tif, "one.tif")
        other = _cog(make_tif, "two.tif", dtype="float32")
        check = MosaicParams.from_form({"paths": [str(one), str(other)]}).validate()
        assert check.ok
        assert "dtype 不一致" in _messages(check, "warning")

    def test_overlap_warns(self, make_tif):
        # 同一 transform 的两块：bounds 完全重合，一定会被认成"有重叠"
        one = _cog(make_tif, "one.tif")
        other = _cog(make_tif, "two.tif")
        check = MosaicParams.from_form({"paths": [str(one), str(other)]}).validate()
        assert check.ok
        assert "重叠" in _messages(check, "warning")

    def test_existing_target_blocks(self, make_tif):
        one = _cog(make_tif, "one.tif")
        other = _cog(make_tif, "two.tif")
        dest = one.parent / "bundle.mosjson"
        dest.write_text("{}", encoding="utf-8")
        check = MosaicParams.from_form(
            {"paths": [str(one), str(other)], "dest": str(dest)}).validate()
        assert "overwrite" in _fields(check, "error")

    def test_run_builds_index(self, make_tif):
        one = _cog(make_tif, "one.tif")
        other = _cog(make_tif, "two.tif")
        params = MosaicParams.from_form({"paths": [str(one), str(other)]})
        result = tools.get("mosaic").run(params, lambda step, pct: None)
        assert result["count"] == 2
        assert result["path"].endswith(".mosjson")
        assert result["tiles"] >= 1

    def test_index_is_a_resource(self, make_tif):
        """产物落地就是 catalog 里的一种资源：扫描认它，inspect/info 借首源说结构。

        索引没有自己的像元，但"能不能入图"和"长什么样"这两个问题都得答得出来，
        否则生成完只能靠再发布一次服务才用得上它。
        """
        from pathlib import Path

        one = _cog(make_tif, "one.tif")
        other = _cog(make_tif, "two.tif")
        params = MosaicParams.from_form({"paths": [str(one), str(other)]})
        made = Path(tools.get("mosaic").run(params, lambda step, pct: None)["path"])

        assert Rule.kind_of(made.name) == "mosaic"
        state = mosaic_index.inspect(made)
        assert state.is_cog and state.ready
        assert state.bands == 1                        # 小图单波段
        assert state.driver == "MosaicJSON"

        info = mosaic_index.info(made)
        assert info.driver == "MosaicJSON"
        assert info.size == made.stat().st_size        # 说索引自己的体积，不是源的
        assert info.bounds_wgs84 is not None           # 并集范围能拿去定位


class TestExpressionParams:
    def test_single_band_ndvi_says_why(self, make_tif):
        source = make_tif("one.tif")
        check = ExpressionParams.from_form({"path": str(source)}).validate()
        assert not check.ok
        assert "单波段" in _messages(check, "error")

    def test_syntax_error_blocks(self, make_tif):
        source = make_tif("rgb.tif", bands=3)
        check = ExpressionParams.from_form(
            {"path": str(source), "formula": "b1 +"}).validate()
        assert "formula" in _fields(check, "error")

    def test_index_out_of_range_blocks(self, make_tif):
        source = make_tif("rgb.tif", bands=3)
        check = ExpressionParams.from_form(
            {"path": str(source), "formula": "b4/b3"}).validate()
        assert "只有 3 个波段" in _messages(check, "error")

    def test_division_warns(self, make_tif):
        source = make_tif("rgb.tif", bands=3)
        check = ExpressionParams.from_form(
            {"path": str(source), "formula": "(b2-b1)/(b2+b1)"}).validate()
        assert check.ok
        assert "分母为 0" in _messages(check, "warning")

    def test_run_returns_render_config(self, make_tif):
        # 全零的影像会让分母整体为 0（NDVI 无处可算），所以这里铺一点起伏
        values = np.random.default_rng(2).integers(1, 250, (3, 64, 64))
        source = make_tif("rgb.tif", bands=3, values=values)
        params = ExpressionParams.from_form(
            {"path": str(source), "formula": "(b2-b1)/(b2+b1)"})
        result = tools.get("expression").run(params, lambda step, pct: None)
        assert result["config"]["expression"] == "(b2-b1)/(b2+b1)"
        assert result["config"].get("rescale")
        assert result["preview"].startswith("/api/preview?")
        assert result["span"][0] is not None


class TestTerrainParams:
    """DEM 转地形：和另外三个算子吃同一套 Params/Check/Job 契约。"""

    def _dem(self, tmp_path, name="dem.tif", crs="EPSG:4326", bands=1):
        import rasterio
        from rasterio.transform import from_origin

        path = tmp_path / name
        values = np.full((bands, 32, 32), 100.0, dtype=np.float32)
        with rasterio.open(
            path, "w", driver="GTiff", width=32, height=32, count=bands,
            dtype="float32", crs=crs, transform=from_origin(113.0, 34.8, 0.001, 0.001),
        ) as dst:
            dst.write(values)
        return path

    def test_empty_path_blocks(self):
        check = TerrainParams.from_form({}).validate()
        assert not check.ok
        assert "path" in _fields(check, "error")

    def test_missing_file_blocks(self, tmp_path):
        check = TerrainParams.from_form({"path": str(tmp_path / "nope.tif")}).validate()
        assert not check.ok
        assert "文件不存在" in _messages(check, "error")

    def test_non_wgs84_blocks(self, tmp_path):
        check = TerrainParams.from_form({"path": str(self._dem(tmp_path, crs="EPSG:32650"))}).validate()
        assert not check.ok
        assert "EPSG:4326" in _messages(check, "error")

    def test_multi_band_blocks(self, tmp_path):
        check = TerrainParams.from_form({"path": str(self._dem(tmp_path, bands=3))}).validate()
        assert not check.ok
        assert "单波段" in _messages(check, "error")

    def test_dem_detail_shows_meta(self, tmp_path):
        dem = self._dem(tmp_path)
        check = TerrainParams.from_form({"path": str(dem)}).validate()
        assert check.ok
        assert check.detail["width"] == 32 and check.detail["height"] == 32
        assert check.detail["bounds"][0] == [pytest.approx(34.768), pytest.approx(113.0)]
        assert check.detail["elevation"] == {"min": 100.0, "max": 100.0}

    def test_run_writes_mgterrain(self, tmp_path, monkeypatch):
        from minigis import terrain

        monkeypatch.setenv("MINIGIS_HOME", str(tmp_path / "home"))
        terrain.clear_memory_cache()
        dem = self._dem(tmp_path)
        params = TerrainParams.from_form({"path": str(dem), "name": "测试地形"})
        steps: list[str] = []
        result = tools.get("terrain").run(params, lambda step, pct: steps.append(step))
        target = Path(result["target"])
        assert target.exists() and target.suffix == ".mgterrain"
        assert target.parent == tmp_path / "home" / "terrain"
        assert result["name"] == "测试地形"
        assert result["width"] == 32 and result["height"] == 32
        assert result["size"] == target.stat().st_size
        assert result["bounds"][0] == [pytest.approx(34.768), pytest.approx(113.0)]
        assert "读取 DEM" in steps and "写入地形文件" in steps
        assert terrain.probe(target).maxzoom == result["maxzoom"]


class TestSlopeParams:
    """坡度：DEM → 独立坡度 GeoTIFF；校验 + 算得对 + 默认色带。"""

    def _dem(self, tmp_path, name="dem.tif", crs="EPSG:4326", bands=1,
             values=None, nodata=None):
        import rasterio
        from rasterio.transform import from_origin

        path = tmp_path / name
        height, width = 32, 32
        data = values if values is not None else np.tile(
            (np.arange(width, dtype=np.float32) * 10.0), (height, 1))
        if bands > 1:
            data = np.stack([data] * bands)
        else:
            data = data[None, :, :]
        with rasterio.open(
            path, "w", driver="GTiff", width=width, height=height, count=bands,
            dtype="float32", crs=crs, transform=from_origin(113.0, 34.8, 0.001, 0.001),
            nodata=nodata,
        ) as dst:
            dst.write(data)
        return path

    def test_empty_path_blocks(self):
        check = SlopeParams.from_form({}).validate()
        assert not check.ok
        assert "path" in _fields(check, "error")

    def test_missing_file_blocks(self, tmp_path):
        check = SlopeParams.from_form({"path": str(tmp_path / "nope.tif")}).validate()
        assert not check.ok
        assert "文件不存在" in _messages(check, "error")

    def test_multi_band_blocks(self, tmp_path):
        check = SlopeParams.from_form(
            {"path": str(self._dem(tmp_path, bands=3))}).validate()
        assert not check.ok
        assert "单波段" in _messages(check, "error")

    def test_no_crs_blocks(self, tmp_path):
        check = SlopeParams.from_form({"path": str(self._dem(tmp_path, crs=None))}).validate()
        assert not check.ok
        assert "坐标系" in _messages(check, "error")

    def test_projected_crs_is_accepted(self, tmp_path):
        check = SlopeParams.from_form(
            {"path": str(self._dem(tmp_path, crs="EPSG:32650"))}).validate()
        assert check.ok, _messages(check, "error")
        assert check.detail["crs"] == "EPSG:32650"

    def test_target_defaults_beside_source(self, tmp_path):
        dem = self._dem(tmp_path)
        params = SlopeParams.from_form({"path": str(dem)})
        assert params.target() == dem.with_name("dem_slope.tif")

    def test_existing_target_blocks_until_overwrite(self, tmp_path):
        dem = self._dem(tmp_path)
        taken = dem.with_name("dem_slope.tif")
        taken.write_bytes(b"")
        params = SlopeParams.from_form({"path": str(dem), "overwrite": False})
        check = params.validate()
        assert not check.ok
        assert "overwrite" in _fields(check, "error")
        again = SlopeParams.from_form({"path": str(dem), "overwrite": True}).validate()
        assert again.ok

    def test_filename_cannot_carry_path(self, tmp_path):
        dem = self._dem(tmp_path)
        check = SlopeParams.from_form(
            {"path": str(dem), "filename": "sub/x.tif"}).validate()
        assert "filename" in _fields(check, "error")

    def test_run_writes_slope_geotiff(self, tmp_path):
        import rasterio

        dem = self._dem(tmp_path)
        params = SlopeParams.from_form({"path": str(dem), "name": "测试坡度"})
        steps: list[str] = []
        result = tools.get("slope").run(params, lambda step, pct: steps.append(step))
        target = Path(result["target"])
        assert target.exists() and target.name == "dem_slope.tif"
        assert result["name"] == "测试坡度"
        assert result["width"] == 32 and result["height"] == 32
        assert result["size"] == target.stat().st_size
        assert "计算坡度" in steps and "写入坡度 GeoTIFF" in steps
        assert result["render"]["colormap"] == "turbo"
        assert result["render"]["rescale"] == "0:10"
        with rasterio.open(target) as ds:
            assert ds.count == 1 and ds.dtypes[0] == "float32"
            assert ds.nodata == -9999.0
            assert ds.crs.to_epsg() == 4326
            band = ds.read(1)
        # 平面：每列 +10 m；中心像元的坡度 = atan(10 / 经向米距)
        lat = 34.8 - (16 + 0.5) * 0.001
        dx = 0.001 * 111320.0 * np.cos(np.deg2rad(lat))
        expected = float(np.degrees(np.arctan(10.0 / dx)))
        assert band[16, 16] == pytest.approx(expected, rel=2e-3)
        assert 0 <= band[16, 16] <= 90

    def test_nodata_neighbors_become_nodata(self, tmp_path):
        import rasterio

        values = np.tile(np.arange(32, dtype=np.float32) * 10.0, (32, 1))
        values[:, 10] = -9999.0
        dem = self._dem(tmp_path, name="holes.tif", values=values, nodata=-9999.0)
        params = SlopeParams.from_form({"path": str(dem)})
        tools.get("slope").run(params, lambda step, pct: None)
        with rasterio.open(dem.with_name("holes_slope.tif")) as ds:
            band = ds.read(1)
        assert band[16, 9] == -9999.0 and band[16, 10] == -9999.0 and band[16, 11] == -9999.0
        assert band[16, 12] > 0


class TestJobs:
    def test_submit_poll_done(self):
        @dataclass
        class Echo(Params):
            text: str = ""

        class EchoTool(Tool):
            id = "echo"
            title = "回声"
            brief = "测试用"
            params = Echo

            def run(self, params, report):
                report("说一句", 40)
                time.sleep(0.01)
                return {"text": params.text}

        jobs = Jobs(workers=1, keep=4)
        created = jobs.submit(EchoTool(), Echo(text="hi"))
        assert created["state"] in ("queued", "running")
        deadline = time.time() + 5
        job = jobs.get(created["id"])
        assert job is not None
        while job.state not in ("done", "error") and time.time() < deadline:
            time.sleep(0.02)
            job = jobs.get(created["id"])
        assert job.state == "done"
        assert job.to_dict()["result"] == {"text": "hi"}
        assert job.to_dict()["percent"] == 100

    def test_failure_keeps_message(self):
        class Boom(Params):
            pass

        class BoomTool(Tool):
            id = "boom"
            title = "炸"
            brief = "测试用"
            params = Boom

            def run(self, params, report):
                raise RuntimeError("磁盘满了")

        jobs = Jobs(workers=1, keep=4)
        created = jobs.submit(BoomTool(), Boom())
        deadline = time.time() + 5
        job = jobs.get(created["id"])
        while job.state not in ("done", "error") and time.time() < deadline:
            time.sleep(0.02)
            job = jobs.get(created["id"])
        assert job.state == "error"
        assert "磁盘满了" in job.error

    def test_registry_lists_tools(self):
        ids = [item["id"] for item in tools.catalog()]
        assert ids == ["cog", "mosaic", "expression", "terrain", "slope"]
        assert all(item.get("brief") for item in tools.catalog())
        assert isinstance(tools.JOBS, Jobs)
        assert isinstance(Job, type)
