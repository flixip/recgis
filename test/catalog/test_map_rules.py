"""catalog.map_rules：层/表/图的引用校验（不经过 HTTP，直接测规则）。"""
from __future__ import annotations

from types import SimpleNamespace

import pytest

from minigis.catalog import MapError, MapLayer
from minigis.catalog import map_rules


def _service(kind: str, name: str = "svc", *, stale: bool = False, path: str | None = "/tmp/x",
             source: str = "local", gee: dict | None = None):
    return SimpleNamespace(kind=kind, name=name, stale=stale, source=source, gee=gee,
                           path=SimpleNamespace(as_posix=lambda: path) if path else None)


def _doc(**kw):
    base = {"layers": [], "tables": [], "charts": []}
    base.update(kw)
    return SimpleNamespace(**base)


def test_check_new_layers_accepts_live_and_rejects_missing_or_table():
    services = {"r": _service("raster"), "t": _service("table", "cities")}
    get = services.get
    map_rules.check_new_layers(None, [MapLayer(service="r")], get)
    with pytest.raises(MapError, match="没有这个服务"):
        map_rules.check_new_layers(None, [MapLayer(service="gone")], get)
    with pytest.raises(MapError, match="表不是图层"):
        map_rules.check_new_layers(None, [MapLayer(service="t")], get)


def test_check_new_layers_keeps_existing_layer_even_if_service_died():
    doc = _doc(layers=[MapLayer(service="gone")])
    map_rules.check_new_layers(doc, [MapLayer(service="gone")], {}.get)   # 不重查旧层


def test_check_new_layers_gee_needs_valid_sublayer():
    gee = _service("raster", "gee", source="gee",
                   gee={"layers": [{"id": "layer-1"}, {"id": "layer-2"}]})
    info_only = _service("raster", "gee-info", source="gee", gee={"layers": []})
    get = {"g": gee, "i": info_only}.get
    map_rules.check_new_layers(None, [MapLayer(service="g", sublayer="layer-2")], get)
    with pytest.raises(MapError, match="只返回 getInfo"):
        map_rules.check_new_layers(None, [MapLayer(service="i")], get)
    with pytest.raises(MapError, match="输出图层"):
        map_rules.check_new_layers(None, [MapLayer(service="g")], get)
    with pytest.raises(MapError, match="没有输出图层"):
        map_rules.check_new_layers(None, [MapLayer(service="g", sublayer="layer-9")], get)
    with pytest.raises(MapError, match="只有 GEE 服务支持子图层"):
        map_rules.check_new_layers(None, [MapLayer(service="r", sublayer="x")],
                                   {"r": _service("raster")}.get)


def test_chart_table_path_rules():
    ok = _service("table", path="/data/cities.csv")
    get = {"t": ok, "r": _service("raster"), "stale": _service("table", "s", stale=True),
           "nopath": _service("table", "n", path=None)}.get
    chart = SimpleNamespace(service="t")
    assert map_rules.chart_table_path(chart, get) == "/data/cities.csv"
    with pytest.raises(MapError, match="没有这个服务"):
        map_rules.chart_table_path(SimpleNamespace(service="missing"), get)
    with pytest.raises(MapError, match="图只能挂在表服务上"):
        map_rules.chart_table_path(SimpleNamespace(service="r"), get)
    with pytest.raises(MapError, match="真源不在了"):
        map_rules.chart_table_path(SimpleNamespace(service="stale"), get)
    with pytest.raises(MapError, match="真源不在了"):
        map_rules.chart_table_path(SimpleNamespace(service="nopath"), get)


def test_check_tables_checks_only_new_and_requires_table():
    services = {"t": _service("table"), "r": _service("raster")}
    doc = _doc(tables=["gone"])                      # 旧引用不重查
    map_rules.check_tables(["gone", "t"], doc, services.get)
    with pytest.raises(MapError, match="没有这个服务"):
        map_rules.check_tables(["missing"], None, services.get)
    with pytest.raises(MapError, match="只有表服务"):
        map_rules.check_tables(["r"], None, services.get)


def test_check_charts_draws_new_tolerates_old_and_wraps_draw_error():
    table = _service("table", path="/d/a.csv")
    get = {"t": table}.get
    drawn: list[tuple[str, object]] = []
    spec = {"x": "a"}
    new = SimpleNamespace(id="c1", service="t", spec=spec)
    old = SimpleNamespace(id="c0", service="t", spec=spec)

    map_rules.check_charts([new], None, get, lambda p, s: drawn.append((p, s)))
    assert drawn and drawn[0][0] == "/d/a.csv"

    # 文档里已有的 id 不重查（哪怕其表服务已经被删）
    doc_charts = [SimpleNamespace(id="c0", service="t", spec=spec)]
    map_rules.check_charts([old], SimpleNamespace(charts=doc_charts), get,
                           lambda p, s: (_ for _ in ()).throw(AssertionError("不该重算")))

    def boom(p, s):
        raise RuntimeError("列不存在")

    with pytest.raises(MapError, match="这张图画不出来：列不存在"):
        map_rules.check_charts([new], None, get, boom)