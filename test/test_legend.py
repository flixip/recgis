'''图例配置：服务自己的展示参数（不是渲染参数）。

重点验三件事：默认值能直接用、补丁式合并不丢别的字段、改图例不碰 rev。
'''
from __future__ import annotations

import json

import pytest

from minigis.catalog import legend
from minigis.catalog.publish import ServiceError, ServiceStore
from minigis.core import render
from minigis.services import gisserver


@pytest.fixture
def store(tmp_path):
    return ServiceStore(tmp_path / "state" / "services.json")


@pytest.fixture
def tif(tmp_path, make_tif):
    return make_tif("a.tif", values=[[[1] * 64 for _ in range(64)]])


def test_default_is_complete():
    default = legend.default_legend()
    assert default == {"visible": True, "title": "", "position": "bottom-left",
                       "direction": "horizontal", "columns": 2, "numbers": True}
    # 每次都是新对象：两个服务不能共享同一个 dict
    assert default is not legend.default_legend()


def test_patch_merges_into_current():
    current = legend.default_legend()
    merged = legend.check_legend({"visible": False}, current)
    assert merged["visible"] is False
    assert merged["position"] == "bottom-left"      # 没给的字段照旧
    assert merged["columns"] == 2                    # 默认两排：一条横带子看不清


def test_unknown_keys_are_dropped():
    merged = legend.check_legend({"title": "  高程  ", "padding": 12, "flow": "row"})
    assert merged["title"] == "高程"                 # 顺手 strip
    assert "padding" not in merged and "flow" not in merged


@pytest.mark.parametrize("patch, word", [
    ({"position": "left"}, "图例位置"),
    ({"direction": "diagonal"}, "图例方向"),
    ({"columns": 0}, "图例列数"),
    ({"columns": 4}, "图例列数"),
    ({"columns": 2.5}, "图例列数"),
    ({"columns": True}, "图例列数"),                # bool 是 int 的子类，得挡掉
    ({"visible": "yes"}, "图例显隐"),
    ({"numbers": 1}, "图例数值"),
    ({"title": "字" * (legend.TITLE_MAX + 1)}, "图例名"),
])
def test_bad_values_are_rejected(patch, word):
    with pytest.raises(legend.LegendError, match=word):
        legend.check_legend(patch)


def test_title_counts_characters_not_utf16():
    assert legend.check_legend({"title": "字" * legend.TITLE_MAX})["title"]
    assert len(legend.check_legend({"title": "黄河" * 30})["title"]) == 60


def test_legend_does_not_bump_rev(store, tif):
    service = store.create(path=tif, render_raw={"mode": "continuous", "bidx": [1]})
    assert service.legend == legend.default_legend()

    changed = store.update(service.id, legend_raw={"title": "高程图例", "visible": False})
    assert changed.rev == 1                          # 图例不影响瓦片缓存
    assert changed.legend["title"] == "高程图例" and changed.legend["visible"] is False

    same = store.update(service.id, legend_raw={"title": "高程图例"})
    assert same == changed                           # 一样的东西不算改


def test_bad_legend_is_service_error(store, tif):
    service = store.create(path=tif)
    with pytest.raises(ServiceError, match="图例位置"):
        store.update(service.id, legend_raw={"position": "middle"})
    assert store.get(service.id).legend == legend.default_legend()


def test_legend_survives_reload(store, tif):
    service = store.create(path=tif, render_raw={"mode": "continuous", "bidx": [1]})
    store.update(service.id, legend_raw={
        "position": "top-right", "columns": 3, "numbers": False, "direction": "vertical"})
    loaded = ServiceStore(store.path).get(service.id)
    assert loaded.legend == {"visible": True, "title": "", "position": "top-right",
                             "direction": "vertical", "columns": 3, "numbers": False}


def test_broken_legend_falls_back_to_default(store, tif):
    service = store.create(path=tif)
    raw = json.loads(store.path.read_text(encoding="utf-8"))
    raw["services"][0]["legend"] = {"position": "somewhere"}
    store.path.write_text(json.dumps(raw), encoding="utf-8")
    loaded = ServiceStore(store.path).get(service.id)
    assert loaded is not None                        # 一个坏键不该把整条服务丢掉
    assert loaded.legend == legend.default_legend()


# ---------------------------------------------------------------- 唯一值别名

def test_alias_rides_along_with_a_ramp():
    """别名是"这份渲染怎么读"，不是"怎么上色"：按色带上色也能带 labels，
    不必为了写个名字把颜色冻成逐值表。"""
    spec = render.parse_render({"mode": "unique", "bidx": [1], "colormap": "tab20",
                                "labels": {"1": "林地", "2": "   "}})
    config = spec.to_config()
    assert config["colormap"] == "tab20"
    assert config["labels"] == {"1": "林地"}          # 空名字不算别名


def test_alias_merges_into_entries():
    spec = render.parse_render({"mode": "unique", "bidx": [1],
                                "colors": {"1": "#112233", "2": "#445566"},
                                "labels": {"2": "水"}})
    config = spec.to_config()
    assert config["colors"] == {"1": "#112233", "2": "#445566"}
    assert config["labels"] == {"2": "水"}
    assert [entry.label for entry in spec.entries] == ["", "水"]


def test_legend_entries_carry_alias(discrete):
    """图例条目自带别名：前端不用再拿 labels 字典去对键；没起名的不带这个键。"""
    spec = render.parse_render({"mode": "unique", "bidx": [1], "colormap": "tab20",
                                "labels": {"3": "林地"}})
    entries = {entry["value"]: entry for entry in gisserver._legend(spec, str(discrete))["entries"]}
    assert entries[3]["label"] == "林地"
    assert "label" not in entries[1]                  # 没起名 = 形状和以前一样
    assert entries[3]["color"].startswith("#")        # 颜色照旧从同一张色带来
