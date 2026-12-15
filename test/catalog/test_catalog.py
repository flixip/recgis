r'''catalog：目录视图的作用域 + 入图资格检查 + 三种转化。

数据全部由 make_tif 现造（64×64），转化跑在 tmp_path 里，只碰 gdaladdo /
gdal_translate，不动仓库里的真影像。真影像上的三种转化另外手工验过一次
（9MB、10799×14792，external 2.4s / internal 2.0s / cog 5.3s）。
'''
from __future__ import annotations

import json

import pytest

import minigis.catalog as C


@pytest.fixture
def data(tmp_path, make_tif):
    '''一个有"该要的/不该要的/旁车/家族"的脏目录。'''
    root = tmp_path / "data"
    make_tif("data/a.tif", values=[[[1] * 64 for _ in range(64)]], nodata=0)
    make_tif("data/b.tif", tiled=False, dtype="float32",
             values=[[[0.5] * 64 for _ in range(64)]])
    make_tif("data/sub/nested.tif")
    (root / "a.tif.aux.xml").write_text("<PAMDataset/>", encoding="utf-8")
    for part in ("roads.shp", "roads.shx", "roads.dbf"):
        (root / part).write_bytes(b"")
    (root / "roads.prj").write_text('PROJCS["x"]', encoding="utf-8")
    (root / "vector.geojson").write_text('{"type":"FeatureCollection"}', encoding="utf-8")
    (root / "orphan.dbf").write_bytes(b"")            # 没有 .shp 的家族残片
    (root / "loose.aux.xml").write_text("<PAMDataset/>", encoding="utf-8")
    (root / ".hidden.tif").write_bytes(b"")
    (root / "thumbs.db").write_bytes(b"")
    (root / "notes.txt").write_text("hello", encoding="utf-8")
    (root / "node_modules").mkdir()
    (root / "node_modules" / "junk.tif").write_bytes(b"")
    return root


class TestMount:
    def test_mount_validates_immediately(self, tmp_path, data):
        cat = C.Catalog()
        assert cat.mount(data) == data.resolve()
        with pytest.raises(FileNotFoundError):
            cat.mount(tmp_path / "nope")
        with pytest.raises(NotADirectoryError):
            cat.mount(data / "a.tif")

    def test_mount_is_idempotent(self, data):
        cat = C.Catalog(data, data)
        assert len(cat.roots) == 1

    def test_view_on_unmounted_root_rejected(self, tmp_path, data):
        cat = C.Catalog(data)
        with pytest.raises(KeyError):
            cat.view(tmp_path)

    def test_unmount(self, data):
        cat = C.Catalog(data)
        cat.unmount(data)
        assert cat.roots == ()


class TestView:
    def test_scope_keeps_only_useful(self, data):
        view = C.Catalog(data).view()
        names = {r.name for r in view.resources}
        assert names == {"a.tif", "b.tif", "nested.tif", "roads.shp", "vector.geojson"}
        assert view.counts == {"raster": 3, "vector": 2, "mosaic": 0, "table": 0, "map": 0,
                              "resources": 5, "skipped": 6}

    def test_skip_reasons_are_explicit(self, data):
        view = C.Catalog(data).view()
        reasons = {(s.name, s.reason) for s in view.skipped}
        assert (".hidden.tif", "hidden") in reasons            # 前导点
        assert ("thumbs.db", "junk") in reasons
        assert ("notes.txt", "unrecognized") in reasons
        assert ("node_modules", "directory") in reasons
        assert ("loose.aux.xml", "sidecar") in reasons        # 孤立旁车
        assert ("orphan.dbf", "sidecar") in reasons           # 无 .shp 的家族残片

    def test_shapefile_family_is_one_resource(self, data):
        view = C.Catalog(data).view()
        roads = view.find("roads.shp")
        assert roads is not None and roads.kind == "vector"
        roles = {s.name: s.role for s in roads.sidecars}
        assert roles == {"roads.shx": "part", "roads.dbf": "part", "roads.prj": "projection"}

    def test_raster_sidecar_attaches_to_owner(self, data):
        view = C.Catalog(data).view()
        a = view.find("a.tif")
        assert [s.name for s in a.sidecars] == ["a.tif.aux.xml"]
        assert not a.has_external_overview

    def test_recursive_switch(self, data):
        assert C.Catalog(data).view(recursive=False).find("sub/nested.tif") is None
        assert C.Catalog(data).view().find("sub/nested.tif") is not None

    def test_view_merges_mounted_roots(self, tmp_path, data):
        other = tmp_path / "other"
        other.mkdir()
        (other / "extra.geojson").write_text("{}", encoding="utf-8")
        view = C.Catalog(data, other).view()
        assert {r.name for r in view.resources} >= {"a.tif", "extra.geojson"}
        assert view.roots == (data.resolve(), other.resolve())

    def test_resource_lookup(self, data):
        cat = C.Catalog(data)
        assert cat.resource(data / "a.tif") is not None
        assert cat.resource("a.tif").kind == "raster"
        assert cat.resource("missing.tif") is None

    def test_map_suffix_is_its_own_kind(self, tmp_path):
        '''工程文件按后缀单列一类；`.map.json` 这种双后缀不算——它只是一份 json。'''
        root = tmp_path / "maps"
        root.mkdir()
        (root / "一张图.mapjson").write_text('{"format":"minigis.map"}', encoding="utf-8")
        (root / "老写法.map.json").write_text("{}", encoding="utf-8")

        view = C.Catalog(root).view()
        kinds = {r.name: r.kind for r in view.resources}

        assert kinds["一张图.mapjson"] == "map"
        assert "老写法.map.json" not in kinds, "*.json 不认，何况它的真后缀就是 .json"


class TestInspect:
    def test_small_plain_tif_is_ready_anyway(self, data):
        state = C.Catalog(data).inspect(data / "a.tif")
        assert (state.ready, state.source, state.overviews, state.is_cog) == (True, "none", (), False)
        assert not state.needs_overviews
        assert state.advice is None          # 64×64 一次读完，不该吵着要概览

    def test_big_plain_tif_is_not_ready(self, make_tif):
        big = make_tif("big/plain.tif", size=(1024, 1024), tiled=False)
        state = C.Catalog().inspect(big)
        assert (state.ready, state.source, state.is_cog) == (False, "none", False)
        assert "加入地图前需用 catalog 生成概览" in state.advice

    def test_builtin_cog_is_ready(self, make_tif):
        cog = make_tif("ready/cog.tif", overviews=(2, 4))
        state = C.Catalog().inspect(cog)
        assert (state.ready, state.source, state.is_cog) == (True, "internal", True)
        assert state.advice is None

    def test_missing_file(self, data):
        with pytest.raises(FileNotFoundError):
            C.Catalog(data).inspect(data / "nope.tif")


class TestConvertExternal:
    def test_writes_ovr_and_becomes_ready(self, data):
        cat = C.Catalog(data)
        result = cat.convert(data / "a.tif", mode="external")
        assert result.side_by_side and result.target.name == "a.tif.ovr"
        assert result.target.exists()
        state = cat.inspect(data / "a.tif")
        assert (state.ready, state.source, state.is_cog) == (True, "external", False)
        assert "不是 COG" in state.advice
        assert cat.view().find("a.tif").has_external_overview   # 视图自身跟着更新

    def test_refuses_dest(self, data):
        with pytest.raises(ValueError, match="不接受 dest"):
            C.Catalog(data).convert(data / "a.tif", mode="external", dest=data / "x.ovr")

    def test_refuses_existing_ovr_unless_overwrite(self, data):
        cat = C.Catalog(data)
        cat.convert(data / "a.tif", mode="external")
        with pytest.raises(FileExistsError):
            cat.convert(data / "a.tif", mode="external")
        cat.convert(data / "a.tif", mode="external", overwrite=True)


class TestConvertInternal:
    def test_embeds_overviews_in_place(self, data):
        cat = C.Catalog(data)
        result = cat.convert(data / "b.tif", mode="internal")
        assert not result.side_by_side and result.target == data / "b.tif"
        assert not (data / "b.tif.ovr").exists()
        state = cat.inspect(data / "b.tif")
        assert state.source == "internal" and state.ready
        assert state.is_cog is False                     # 条纹布局，内嵌概览也还不算 COG
        assert "未分块" in state.advice

    def test_refuses_mixed_with_external(self, data):
        cat = C.Catalog(data)
        cat.convert(data / "a.tif", mode="external")
        with pytest.raises(ValueError, match="内嵌与外挂并存"):
            cat.convert(data / "a.tif", mode="internal")


class TestConvertAuto:
    '''默认模式：内部优先、够用就不动。'''

    def test_plain_tif_goes_external(self, data):
        result = C.Catalog(data).convert(data / "a.tif")
        assert (result.mode, result.created) == ("external", True)
        assert (data / "a.tif.ovr").exists()

    def test_internal_stays_internal(self, data):
        cat = C.Catalog(data)
        cat.convert(data / "b.tif", mode="internal", factors=(2,))   # 层级不够
        result = cat.convert(data / "b.tif")            # 已有内嵌 -> 继续内嵌
        assert (result.mode, result.created) == ("internal", True)
        assert result.factors == C.FACTORS
        assert not (data / "b.tif.ovr").exists()        # 绝不另起一份外挂

    def test_internal_noop_when_covered(self, data):
        cat = C.Catalog(data)
        cat.convert(data / "b.tif", mode="internal")
        result = cat.convert(data / "b.tif")
        assert result.created is False and result.target == data / "b.tif"

    def test_noop_when_factors_covered(self, data):
        cat = C.Catalog(data)
        cat.convert(data / "a.tif", mode="external")
        before = (data / "a.tif.ovr").stat().st_mtime_ns
        result = cat.convert(data / "a.tif")
        assert result.created is False
        assert result.target == data / "a.tif"
        assert result.factors == C.FACTORS
        assert (data / "a.tif.ovr").stat().st_mtime_ns == before

    def test_extra_factor_forces_rebuild(self, data):
        cat = C.Catalog(data)
        cat.convert(data / "a.tif", mode="external", factors=(2,))
        result = cat.convert(data / "a.tif", factors=(2, 4))   # 要的层级没被覆盖
        assert (result.mode, result.created) == ("external", True)
        assert set(cat.inspect(data / "a.tif").overviews) >= {2, 4}


class TestMixedOverviews:
    '''外挂先建、后来又内嵌：GDAL 认内嵌为主，拒绝再挂外挂。'''

    @pytest.fixture
    def mixed(self, data):
        from minigis.core.gdalcmd import gdaladdo_cmd, run
        target = data / "b.tif"
        run(gdaladdo_cmd(str(target), [2], extra_args=["-ro"]))
        run(gdaladdo_cmd(str(target), [2, 4]))
        return target

    def test_check_reports_external_because_ovr_wins(self, data, mixed):
        # .ovr 存在时看不出里面还有内嵌金字塔，所以 source 只能报 external
        assert C.Catalog(data).inspect(mixed).source == "external"

    def test_external_refuses_with_readable_message(self, data, mixed):
        with pytest.raises(ValueError, match="内嵌概览"):
            C.Catalog(data).convert(mixed, mode="external", overwrite=True)

    def test_auto_regenerates_internal_and_gdal_keeps_ovr(self, data, mixed):
        result = C.Catalog(data).convert(mixed)
        assert (result.mode, result.created) == ("internal", True)
        assert (data / "b.tif.ovr").exists()   # 脏旁车还在，删不删由调用方决定


class TestDelete:
    '''删数据集时，它名下的旁车必须跟着走，否则只会剩一堆孤儿。'''

    def test_raster_takes_its_junk_with_it(self, data):
        cat = C.Catalog(data)
        cat.convert(data / "a.tif", mode="external")               # 外挂 .ovr
        (data / "a.tif.tfw").write_text("1\n0\n0\n-1\n0\n0\n", encoding="utf-8")
        (data / "a.tif.ovr.aux.xml").write_text("<PAMDataset/>", encoding="utf-8")

        result = cat.delete(data / "a.tif")
        assert set(result.names) == {
            "a.tif", "a.tif.aux.xml", "a.tif.tfw", "a.tif.ovr", "a.tif.ovr.aux.xml"}
        assert not any(p.exists() for p in result.removed)
        assert result.freed_bytes > 0
        assert len(result.sidecars) == 4
        assert (data / "b.tif").exists()                          # 邻居一个不动
        assert cat.view().find("a.tif") is None

    def test_shapefile_family_dies_together(self, data):
        cat = C.Catalog(data)
        result = cat.delete(data / "roads.shp")
        assert {p.suffix for p in result.removed} == {".shp", ".shx", ".dbf", ".prj"}
        view = cat.view()
        assert view.find("roads.shp") is None
        assert view.find("vector.geojson") is not None

    def test_keep_sidecars_leaves_orphans(self, data):
        cat = C.Catalog(data)
        result = cat.delete(data / "a.tif", keep_sidecars=True)
        assert result.names == ("a.tif",)
        assert (data / "a.tif.aux.xml").exists()
        reasons = {s.name: s.reason for s in cat.view().skipped}
        assert reasons["a.tif.aux.xml"] == "sidecar"              # 视图如实说明它是孤儿

    def test_refusals(self, data, tmp_path):
        cat = C.Catalog(data)
        with pytest.raises(FileNotFoundError):
            cat.delete(data / "nope.tif")
        with pytest.raises(IsADirectoryError):
            cat.delete(data / "sub")
        with pytest.raises(ValueError, match="旁车"):
            cat.delete(data / "a.tif.aux.xml")
        with pytest.raises(ValueError, match="白名单"):
            cat.delete(data / "notes.txt")

        outside = tmp_path / "outside"
        outside.mkdir()
        (outside / "x.tif").write_bytes(b"")
        with pytest.raises(ValueError, match="挂载"):
            cat.delete(outside / "x.tif")


class TestDto:
    '''这些键就是前端契约；改名等于改接口，测试在这里卡住。'''

    def test_view_shape(self, data):
        dto = C.Catalog(data).view().to_dict()
        assert set(dto) == {"roots", "resources", "skipped", "counts"}
        assert set(dto["resources"][0]) == {
            "path", "name", "kind", "folder", "size", "mtime", "sidecars",
            "has_external_overview"}
        assert set(dto["skipped"][0]) == {"path", "name", "reason"}
        assert dto["counts"] == {"raster": 3, "vector": 2, "mosaic": 0, "table": 0, "map": 0,
                                 "resources": 5, "skipped": 6}
        json.dumps(dto)                                  # 必须能进 JSON
        assert "\\" not in dto["resources"][0]["path"]     # 一律 POSIX 形状

    def test_cogstate_shape(self, make_tif):
        big = make_tif("dto/plain.tif", size=(1024, 1024), tiled=False)
        dto = C.Catalog().inspect(big).to_dict()
        assert set(dto) == {
            "path", "ready", "is_cog", "source", "overviews", "shape", "bands",
            "driver", "needs_overviews", "advice"}
        assert (dto["ready"], dto["needs_overviews"], dto["source"]) == (False, True, "none")
        assert "概览" in dto["advice"]
        assert dto["shape"] == [1024, 1024]
        json.dumps(dto)

    def test_conversion_and_deletion_shape(self, data):
        cat = C.Catalog(data)
        conv = cat.convert(data / "a.tif").to_dict()
        assert set(conv) == {"source", "target", "mode", "factors", "resampling",
                             "created", "side_by_side"}
        assert (conv["mode"], conv["created"], conv["side_by_side"]) == ("external", True, True)

        deletion = cat.delete(data / "a.tif").to_dict()
        assert set(deletion) == {"path", "removed", "sidecars", "freed_bytes"}
        assert deletion["removed"][0].endswith("a.tif")
        assert deletion["sidecars"] == deletion["removed"][1:]
        assert deletion["freed_bytes"] > 0
        json.dumps(deletion)


class TestConvertCog:
    def test_rewrites_to_real_cog(self, tmp_path, make_tif):
        '''1MB 条纹原图（大过 512 块），转化后必须真出概览。'''
        big = make_tif("big/big.tif", size=(1024, 1024), tiled=False)
        cat = C.Catalog()
        result = cat.convert(big, mode="cog")
        assert result.target == tmp_path / "big" / "big_cog.tif" and result.side_by_side
        state = cat.inspect(result.target)
        assert (state.is_cog, state.ready, state.source) == (True, True, "internal")
        assert state.overviews and state.advice is None
        assert big.exists()                              # 源文件一律不动

    def test_tiny_raster_needs_no_overviews(self, data):
        '''64×64 的 COG 出不了概览，但那不叫"不能入图"。'''
        cat = C.Catalog(data)
        result = cat.convert(data / "b.tif", mode="cog")
        state = cat.inspect(result.target)
        assert state.is_cog and state.ready and state.advice is None
        assert not state.needs_overviews

    def test_dest_must_differ_from_source(self, data):
        with pytest.raises(ValueError, match="就地替换请用 internal"):
            C.Catalog(data).convert(data / "b.tif", mode="cog", dest=data / "b.tif")

    def test_refuses_existing_dest(self, data, tmp_path):
        cat = C.Catalog(data)
        out = tmp_path / "out.tif"
        out.write_bytes(b"")
        with pytest.raises(FileExistsError):
            cat.convert(data / "b.tif", mode="cog", dest=out)
        cat.convert(data / "b.tif", mode="cog", dest=out, overwrite=True)


class TestArguments:
    def test_unknown_mode(self, data):
        with pytest.raises(ValueError, match="未知模式"):
            C.Catalog(data).convert(data / "a.tif", mode="jpeg2000")

    def test_unknown_resampling(self, data):
        with pytest.raises(ValueError, match="不支持的重采样"):
            C.Catalog(data).convert(data / "a.tif", mode="external", resampling="nearest2")

    def test_missing_source(self, data):
        with pytest.raises(FileNotFoundError):
            C.Catalog(data).convert(data / "nope.tif")

    def test_empty_factors(self, data):
        with pytest.raises(ValueError, match="概览因子"):
            C.Catalog(data).convert(data / "a.tif", mode="external", factors=())

