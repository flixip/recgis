'''地图与分享：只读投影的口径 + 越权边界。

这一层守三件事：
  1. 地图只存服务 id——投影时现查服务表，删了服务就是"失效层"，不是"图坏了"；
  2. 分享 token 的作用域是一组引用——拿着它读不到别的服务；
  3. 分享命名空间下没有写接口（不是 403，是"根本没有这个动作"）。
'''
from __future__ import annotations

import json

import pytest
from fastapi.testclient import TestClient

import minigis.services.gisserver as server

client = TestClient(server.app)


@pytest.fixture
def root(tmp_path, make_tif):
    make_tif("cat/a.tif", dtype="float32", values=[[[1] * 64 for _ in range(64)]])
    make_tif("cat/b.tif", dtype="float32", values=[[[2] * 64 for _ in range(64)]])
    server.CATALOG.mount(tmp_path)
    yield tmp_path
    if tmp_path.resolve() in server.CATALOG.roots:
        server.CATALOG.unmount(tmp_path)


@pytest.fixture
def registry(tmp_path):
    """MapStore / ShareStore 是模块级单例：换成临时文件，别写进仓库的 .minigis/。"""
    from minigis.catalog import MapStore, ShareStore

    maps, shares = server.MAPS, server.SHARES
    server.MAPS = MapStore(tmp_path / "state" / "maps.json")
    server.SHARES = ShareStore(tmp_path / "state" / "shares.json")
    yield server.MAPS, server.SHARES
    server.MAPS, server.SHARES = maps, shares


def publish(path, **extra):
    response = client.post("/api/services", json={"path": str(path), **extra})
    assert response.status_code == 200, response.text
    return response.json()


# ------------------------------------------------------------------ 存储层


def test_store_survives_reload_and_skips_bad_rows(tmp_path):
    from minigis.catalog import MapStore

    store = MapStore(tmp_path / "maps.json")
    made = store.create(name="一", layers=["s1"], view={"center": [35.0, 113.0], "zoom": 9})

    again = MapStore(tmp_path / "maps.json").get(made.id)
    assert again is not None and again.name == "一"
    assert again.layers[0].service == "s1" and again.view.zoom == 9

    raw = json.loads((tmp_path / "maps.json").read_text(encoding="utf-8"))
    raw["maps"].append({"id": "bad", "layers": "不是数组"})
    (tmp_path / "maps.json").write_text(json.dumps(raw, ensure_ascii=False), encoding="utf-8")
    assert [item.id for item in MapStore(tmp_path / "maps.json").all()] == [made.id]


def _old_doc(tmp_path):
    """手写一条没有 layout 的老记录：读回来按默认排版（float / sidebar）。"""
    from minigis.catalog import MapStore

    path = tmp_path / "old.json"
    payload = {"version": 1, "maps": [
        {"id": "old1", "name": "老图", "layers": [],
         "view": {"center": [34.8, 113.9], "zoom": 6}, "basemap": None, "charts": []}]}
    path.write_text(json.dumps(payload, ensure_ascii=False), encoding="utf-8")
    return MapStore(path).get("old1")


def test_layout_is_stored_and_forgiving(tmp_path):
    """布局是"这张图长什么样"：存得住、老文档缺省有默认、认不出来的值回默认（不报错）。"""
    from minigis.catalog import MapStore

    store = MapStore(tmp_path / "maps.json")
    made = store.create(layout={"layers": "showcase", "catalog": "dock"})
    assert made.layout.to_dict() == {"layers": "showcase", "catalog": "dock"}

    again = MapStore(tmp_path / "maps.json").get(made.id)
    assert again is not None and again.layout.layers == "showcase"

    old = _old_doc(tmp_path)
    assert old is not None
    assert old.layout.to_dict() == {"layers": "float", "catalog": "sidebar"}

    odd = store.create(layout={"layers": "悬浮", "catalog": 3})
    assert odd.layout.to_dict() == {"layers": "float", "catalog": "sidebar"}


def test_view_and_opacity_are_checked(tmp_path):
    from minigis.catalog import MapError, MapStore

    store = MapStore(tmp_path / "maps.json")
    with pytest.raises(MapError):
        store.create(view={"center": [120, 113]})          # 纬度超出墨卡托能画的范围
    with pytest.raises(MapError):
        store.create(layers=[{"service": "s1", "opacity": "x"}])
    clamped = store.create(layers=[{"service": "s1", "opacity": 5}])
    assert clamped.layers[0].opacity == 1.0                 # 越界夹住，不报错


def test_layer_dedup_keeps_first_position(tmp_path):
    from minigis.catalog import MapStore

    made = MapStore(tmp_path / "maps.json").create(layers=[
        {"service": "a"}, {"service": "b"}, {"service": "a", "visible": False},
    ])
    assert [item.service for item in made.layers] == ["a", "b"]
    assert made.layers[0].visible is False                  # 参数用后者，位置用首次


# ------------------------------------------------------------------ 地图 API


def test_map_roundtrip_and_layer_order(root, registry):
    a = publish(root / "cat" / "a.tif")
    b = publish(root / "cat" / "b.tif")

    made = client.post("/api/maps", json={
        "name": "两张",
        "layers": [a["id"], {"service": b["id"], "visible": False, "opacity": 0.5}],
        "view": {"center": [35.3, 113.7], "zoom": 11},
        "basemap": "amap-img",
    }).json()
    assert [layer["service"] for layer in made["layers"]] == [a["id"], b["id"]]
    assert made["layers"][1]["visible"] is False
    assert made["layers"][1]["opacity"] == 0.5
    assert made["view"] == {"center": [35.3, 113.7], "zoom": 11}
    assert made["basemap"] == "amap-img"

    flipped = client.patch(f"/api/maps/{made['id']}", json={
        "name": "改名", "layers": [b["id"], a["id"]],
    }).json()
    assert [layer["service"] for layer in flipped["layers"]] == [b["id"], a["id"]]
    assert flipped["name"] == "改名"
    assert flipped["basemap"] == "amap-img"        # 没传的字段不动


def test_share_carries_publisher_layout(root, registry):
    """分享页没有自己的排版口令：投影里带的就是发布者当初排的那一版。"""
    mid = client.post("/api/maps", json={
        "name": "排版", "layout": {"layers": "showcase", "catalog": "showcase"}}).json()["id"]
    token = client.post(f"/api/maps/{mid}/share").json()["token"]

    view = client.get(f"/api/share/{token}").json()
    assert view["map"]["layout"] == {"layers": "showcase", "catalog": "showcase"}

    plain = client.post("/api/maps", json={"name": "没设排版"}).json()
    plain_token = client.post(f"/api/maps/{plain['id']}/share").json()["token"]
    plain_view = client.get(f"/api/share/{plain_token}").json()
    assert plain_view["map"]["layout"] == {"layers": "float", "catalog": "sidebar"}


def test_map_refuses_unknown_service(root, registry):
    response = client.post("/api/maps", json={"layers": ["nope"]})
    assert response.status_code == 422
    assert "没有这个服务" in response.json()["detail"]


def test_map_name_does_not_overwrite(root, registry):
    first = client.post("/api/maps", json={"name": "同一张"}).json()
    second = client.post("/api/maps", json={"name": "同一张"}).json()
    assert second["name"] == "同一张 v1" and second["id"] != first["id"]


# ------------------------------------------------------------------ 分享投影


def test_share_projection_only_contains_referenced_services(root, registry):
    a = publish(root / "cat" / "a.tif")
    b = publish(root / "cat" / "b.tif")
    mid = client.post("/api/maps", json={"layers": [a["id"]], "basemap": None}).json()["id"]

    share = client.post(f"/api/maps/{mid}/share").json()
    token = share["token"]
    assert share["url"].endswith(f"/s/{token}")

    view = client.get(f"/api/share/{token}").json()
    assert [layer["service"] for layer in view["layers"]] == [a["id"]]
    assert b["id"] not in {layer["service"] for layer in view["layers"]}
    layer = view["layers"][0]
    assert layer["tiles"].startswith(f"/api/share/{token}/tiles/{a['id']}/")
    assert layer["tiles"].endswith("?rev=1")
    assert layer["name"] == a["name"] and layer["legend"]
    # 只读页要画色标：与工作台同一份 legend_payload，不是前端自己按 colormap 猜
    assert layer["legend_spec"]["kind"]
    assert layer["source"] == "local" and layer["features"] is None
    assert view["map"]["basemap"] is None
    assert view["missing"] == 0
    assert view["allow"] == {"toggle": True, "opacity": True}


def test_share_is_readonly_and_scoped(root, registry):
    a = publish(root / "cat" / "a.tif")
    b = publish(root / "cat" / "b.tif")
    mid = client.post("/api/maps", json={"layers": [a["id"]]}).json()["id"]
    token = client.post(f"/api/maps/{mid}/share").json()["token"]

    denied = client.get(f"/api/share/{token}/tiles/{b['id']}/0/0/0.png")
    assert denied.status_code == 404
    assert "不在这张图" in denied.json()["detail"]

    # 分享命名空间没有写接口：不是 403，是"根本没有这个动作"
    assert client.post(f"/api/share/{token}", json={}).status_code in (404, 405)
    assert client.delete(f"/api/share/{token}").status_code in (404, 405)


def test_share_marks_missing_layers(root, registry):
    a = publish(root / "cat" / "a.tif")
    mid = client.post("/api/maps", json={"layers": [a["id"]]}).json()["id"]
    token = client.post(f"/api/maps/{mid}/share").json()["token"]

    assert client.delete(f"/api/services/{a['id']}").status_code == 200
    view = client.get(f"/api/share/{token}").json()
    assert view["layers"] == [] and view["missing"] == 1


def test_share_token_is_stable_and_revocable(root, registry):
    mid = client.post("/api/maps", json={"name": "图"}).json()["id"]
    first = client.post(f"/api/maps/{mid}/share").json()["token"]
    assert client.post(f"/api/maps/{mid}/share").json()["token"] == first

    assert client.delete(f"/api/shares/{first}").status_code == 200
    assert client.get(f"/api/share/{first}").status_code == 404
    assert client.post(f"/api/maps/{mid}/share").json()["token"] != first


def test_deleting_map_drops_its_share(root, registry):
    mid = client.post("/api/maps", json={"name": "临时"}).json()["id"]
    token = client.post(f"/api/maps/{mid}/share").json()["token"]

    gone = client.delete(f"/api/maps/{mid}").json()
    assert gone["deleted"] is True and gone["shares"] == [token]
    assert client.get(f"/api/share/{token}").status_code == 404
