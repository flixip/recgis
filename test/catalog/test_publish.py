'''服务层：注册表本身的行为（不经过 HTTP）。

重点验四件事：渲染参数被折成规范 config、rev 只跟渲染走、
外部服务只认 XYZ 模板且不可改渲染、落盘后能读回来。
'''
from __future__ import annotations

import json

import pytest

from minigis.catalog.publish import ServiceError, ServiceStore
from minigis.render import GeoError


@pytest.fixture
def store(tmp_path):
    return ServiceStore(tmp_path / "state" / "services.json")


@pytest.fixture
def tif(tmp_path, make_tif):
    return make_tif("a.tif", values=[[[1] * 64 for _ in range(64)]])


def test_local_service_canonicalizes_render(store, tif):
    service = store.create(path=tif, render_raw={
        "mode": "continuous", "bidx": [1], "colormap": "viridis", "rescale": "1:10"})
    assert service.source == "local"
    assert service.render["mode"] == "continuous"
    assert service.render["colormap"] == "viridis"
    assert service.render["rescale"] == "1:10"
    assert service.rev == 1
    assert service.name == "a"          # 名字只认数据，不带渲染
    assert service.stale is False


def test_no_render_stays_null_at_store_level(store, tif):
    """存储层允许 render=None（"到时候按推荐"），但 gisserver 发布时会当场算成具体值。

    这一层不做推荐计算：读栅格是 gisserver/渲染层的事，store 只管存。
    """
    service = store.create(path=tif)
    assert service.render is None and service.mode is None
    assert service.name == "a"


def test_bad_render_is_rejected_before_persist(store, tif):
    with pytest.raises(GeoError):
        store.create(path=tif, render_raw={"mode": "classes", "bidx": [1], "breaks": [0, 1]})
    assert store.all() == []          # 报错的那份没写进文件


def test_rev_follows_render_only(store, tif):
    service = store.create(path=tif, render_raw={"mode": "continuous", "bidx": [1]})
    same = store.update(service.id, render_raw={"mode": "continuous", "bidx": [1]})
    assert same.rev == 1              # 一样的参数不算改

    bumped = store.update(service.id, render_raw={"mode": "continuous", "bidx": [1], "colormap": "magma"})
    assert bumped.rev == 2 and bumped.render["colormap"] == "magma"

    renamed = store.update(service.id, name="换个名字")
    assert renamed.rev == 2 and renamed.name == "换个名字"


def test_external_needs_xyz_and_is_read_only(store):
    with pytest.raises(ServiceError, match="\\{y\\}"):
        store.create(url="https://x/{z}/{x}.png")

    service = store.create(url="https://tiles.example.com/{z}/{x}/{y}.png")
    assert service.source == "external" and service.path is None
    assert service.name == "tiles.example.com"

    with pytest.raises(ServiceError, match="外部服务"):
        store.update(service.id, render_raw={"mode": "continuous", "bidx": [1]})

    with pytest.raises(ServiceError, match="已经是一个服务"):
        store.create(url="https://tiles.example.com/{z}/{x}/{y}.png")


def test_same_name_lands_beside_instead_of_overwriting(store, tif):
    """同一份源可以有多个服务（图文不同就是两件东西）：撞名只挂 v1、v2，不顶掉旧的。"""
    first = store.create(path=tif, render_raw={"mode": "continuous", "bidx": [1]})
    second = store.create(path=tif, render_raw={"mode": "continuous", "bidx": [1],
                                                "colormap": "magma"})
    third = store.create(path=tif, render_raw={"mode": "continuous", "bidx": [1],
                                               "colormap": "viridis"})
    assert (first.name, second.name, third.name) == ("a", "a v1", "a v2")
    assert len(store.all()) == 3


def test_named_service_keeps_the_name_you_gave(store, tif):
    service = store.create(path=tif, name="新乡 假彩色", render_raw={"mode": "continuous", "bidx": [1]})
    assert service.name == "新乡 假彩色"
    again = store.create(path=tif, name="新乡 假彩色")
    assert again.name == "新乡 假彩色 v1"


def test_survives_reload(store, tif):
    service = store.create(path=tif, render_raw={"mode": "unique", "bidx": [1],
                                                "use_file_palette": True})
    again = ServiceStore(store.path)
    loaded = again.get(service.id)
    assert loaded is not None
    assert loaded.render == service.render and loaded.rev == 1
    assert loaded.path == service.path
    assert not store.path.with_suffix(".json.tmp").exists()


def test_delete_by_path_cascades_local_only(store, tif, make_tif):
    local = store.create(path=tif, render_raw={"mode": "continuous", "bidx": [1]})
    other = store.create(path=make_tif("b.tif", size=(32, 32), tiled=True))
    external = store.create(url="https://x.example/{z}/{x}/{y}.png")

    assert store.delete_by_path(tif) == [local.id]
    assert store.get(local.id) is None
    assert store.get(other.id) is not None
    assert store.get(external.id) is not None


def test_stale_when_source_gone(store, tif):
    service = store.create(path=tif)
    tif.unlink()
    assert store.get(service.id).stale is True


VECTOR_STYLE = {
    "point": {"shape": "square", "size": 10, "color": "#E8590C", "fill": "#FFD43B", "opacity": 0.8},
    "line": {"color": "#7048E8", "width": 3.5, "dash": "dashed", "opacity": 0.9,
             "raised3d": True},
    "polygon": {"color": "#0C8599", "fill": "#A5D8FF", "width": 2, "opacity": 1,
                "fillOpacity": 0.3},
}


def test_vector_style_persists_without_bumping_rev(store, tmp_path):
    path = tmp_path / "parcels.geojson"
    path.write_text('{"type":"FeatureCollection","features":[]}', encoding="utf-8")
    service = store.create(path=path)
    assert service.kind == "vector" and service.vector_style is None

    updated = store.update(service.id, vector_style_raw=VECTOR_STYLE)
    assert updated.rev == service.rev == 1          # 符号化不影响瓦片缓存
    assert updated.vector_style["point"]["shape"] == "square"
    assert updated.vector_style["point"]["color"] == "#e8590c"   # 颜色归一成小写
    assert updated.vector_style["line"]["width"] == 3.5
    assert updated.vector_style["line"]["raised3d"] is True

    reloaded = ServiceStore(store.path).get(service.id)
    assert reloaded is not None and reloaded.vector_style == updated.vector_style

    cleared = store.update(service.id, vector_style_raw=None)
    assert cleared.vector_style is None and cleared.rev == 1


def test_vector_style_rejects_bad_values_and_non_vector_services(store, tif, tmp_path):
    path = tmp_path / "parcels.geojson"
    path.write_text('{"type":"FeatureCollection","features":[]}', encoding="utf-8")
    vector = store.create(path=path)

    bad = json.loads(json.dumps(VECTOR_STYLE))
    bad["point"]["size"] = 99
    with pytest.raises(ServiceError, match="点大小"):
        store.update(vector.id, vector_style_raw=bad)
    assert store.get(vector.id).vector_style is None   # 报错的那份没写进文件

    raster = store.create(path=tif, render_raw={"mode": "continuous", "bidx": [1]})
    with pytest.raises(ServiceError, match="只有矢量服务"):
        store.update(raster.id, vector_style_raw=VECTOR_STYLE)


def test_vector_style_raised3d_defaults_false_and_requires_bool(store, tmp_path):
    path = tmp_path / "lines.geojson"
    path.write_text('{"type":"FeatureCollection","features":[]}', encoding="utf-8")
    vector = store.create(path=path)

    legacy = json.loads(json.dumps(VECTOR_STYLE))
    legacy["line"].pop("raised3d", None)
    saved = store.update(vector.id, vector_style_raw=legacy)
    assert saved.vector_style["line"]["raised3d"] is False

    bad = json.loads(json.dumps(VECTOR_STYLE))
    bad["line"]["raised3d"] = "yes"
    with pytest.raises(ServiceError, match="3D 突起线"):
        store.update(vector.id, vector_style_raw=bad)


def test_broken_row_does_not_kill_the_table(store, tif):
    service = store.create(path=tif)
    raw = json.loads(store.path.read_text(encoding="utf-8"))
    raw["services"].append({"name": "half written"})
    store.path.write_text(json.dumps(raw), encoding="utf-8")
    assert [s.id for s in ServiceStore(store.path).all()] == [service.id]

