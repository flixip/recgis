'''地图与分享：快照的口径 + 越权边界。

这一层守四件事：
  1. 地图只存服务 id——地图本身不复制渲染；
  2. 分享是**快照**：挂出去那一下拍定，此后工作区怎么改都不动它，
     要更新就重拍（同一个 token），要撤就删 token（快照跟着没）；
  3. 分享 token 的作用域是一组引用——拿着它读不到快照之外的服务；
  4. 分享命名空间下没有写接口（不是 403，是"根本没有这个动作"）。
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
    stored = made.layout.to_dict()
    assert stored["layers"] == "showcase" and stored["catalog"] == "dock"
    assert stored["share"]["zoom"]["corner"] == "tl"          # 分享排版缺省补齐

    again = MapStore(tmp_path / "maps.json").get(made.id)
    assert again is not None and again.layout.layers == "showcase"

    old = _old_doc(tmp_path)
    assert old is not None
    old_layout = old.layout.to_dict()
    assert old_layout["layers"] == "float" and old_layout["catalog"] == "sidebar"

    odd = store.create(layout={"layers": "悬浮", "catalog": 3})
    odd_layout = odd.layout.to_dict()
    assert odd_layout["layers"] == "float" and odd_layout["catalog"] == "sidebar"


def test_view_and_opacity_are_checked(tmp_path):
    from minigis.catalog import MapError, MapStore

    store = MapStore(tmp_path / "maps.json")
    with pytest.raises(MapError):
        store.create(view={"center": [120, 113]})          # 纬度超出墨卡托能画的范围
    with pytest.raises(MapError):
        store.create(layers=[{"service": "s1", "opacity": "x"}])
    clamped = store.create(layers=[{"service": "s1", "opacity": 5}])
    assert clamped.layers[0].opacity == 1.0                 # 越界夹住，不报错


def test_dimension_travels_with_live_view_and_share_snapshot(registry):
    mid = client.post("/api/maps", json={"name": "立体", "dimension": "3d"}).json()["id"]
    live = client.get(f"/api/maps/{mid}/view").json()
    assert live["map"]["dimension"] == "3d"
    token = client.post(f"/api/maps/{mid}/share").json()["token"]
    shared = client.get(f"/api/share/{token}").json()
    assert shared["map"]["dimension"] == "3d"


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
    assert view["map"]["layout"]["layers"] == "showcase"
    assert view["map"]["layout"]["catalog"] == "showcase"

    plain = client.post("/api/maps", json={"name": "没设排版"}).json()
    plain_token = client.post(f"/api/maps/{plain['id']}/share").json()["token"]
    plain_view = client.get(f"/api/share/{plain_token}").json()
    assert plain_view["map"]["layout"]["layers"] == "float"
    assert plain_view["map"]["layout"]["catalog"] == "sidebar"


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
    """拍的时候就已经失效的层：算 missing，不进快照（那一刻就画不出来，冻也没用）。"""
    a = publish(root / "cat" / "a.tif")
    mid = client.post("/api/maps", json={"layers": [a["id"]]}).json()["id"]
    assert client.delete(f"/api/services/{a['id']}").status_code == 200
    token = client.post(f"/api/maps/{mid}/share").json()["token"]

    view = client.get(f"/api/share/{token}").json()
    assert view["layers"] == [] and view["missing"] == 1


def test_share_freezes_and_survives_workspace_edits(root, registry):
    """快照拍完就独立：工作区加层、换底图、挪相机，观看者那屏一点没变。"""
    a = publish(root / "cat" / "a.tif")
    b = publish(root / "cat" / "b.tif")
    mid = client.post("/api/maps", json={
        "name": "冻结", "layers": [a["id"]], "basemap": None,
        "view": {"center": [34.0, 113.0], "zoom": 8},
    }).json()["id"]
    token = client.post(f"/api/maps/{mid}/share").json()["token"]

    client.patch(f"/api/maps/{mid}", json={
        "layers": [a["id"], b["id"]], "basemap": "amap-img",
        "view": {"center": [35.0, 114.0], "zoom": 11},
    })

    view = client.get(f"/api/share/{token}").json()
    assert [layer["service"] for layer in view["layers"]] == [a["id"]]
    assert view["map"]["basemap"] is None
    assert view["map"]["view"] == {"center": [34.0, 113.0], "zoom": 8}
    assert view["took_at"] > 0


def test_republishing_refreshes_the_same_token(root, registry):
    """重拍：token 不变（链接不漂移），内容换成工作区当前这一版。"""
    a = publish(root / "cat" / "a.tif")
    b = publish(root / "cat" / "b.tif")
    mid = client.post("/api/maps", json={"layers": [a["id"]]}).json()["id"]
    first = client.post(f"/api/maps/{mid}/share").json()["token"]

    client.patch(f"/api/maps/{mid}", json={"layers": [a["id"], b["id"]]})
    again = client.post(f"/api/maps/{mid}/share").json()["token"]
    assert again == first
    assert [layer["service"] for layer in client.get(f"/api/share/{first}").json()["layers"]] \
        == [a["id"], b["id"]]


def test_share_tile_cache_follows_render_rev(root, registry, monkeypatch):
    """重拍换了色带：分享瓦片缓存键必须跟着 rev 走，不能还发上一版渲染的瓦片。"""
    from fastapi import Response
    from minigis.services.api import tiles_api

    seen = []

    def fake_tile_response(key, url):
        seen.append(key)
        return Response(content=b"png", media_type="image/png")

    monkeypatch.setattr(tiles_api, "_tile_response", fake_tile_response)
    a = publish(root / "cat" / "a.tif")
    mid = client.post("/api/maps", json={"layers": [a["id"]]}).json()["id"]
    token = client.post(f"/api/maps/{mid}/share").json()["token"]
    assert client.get(f"/api/share/{token}/tiles/{a['id']}/0/0/0.png").status_code == 200

    patched = client.patch(f"/api/services/{a['id']}", json={
        "render": {"mode": "continuous", "bidx": [1], "colormap": "viridis", "rescale": "1:2"},
    })
    assert patched.status_code == 200, patched.text
    assert client.post(f"/api/maps/{mid}/share").json()["token"] == token
    assert client.get(f"/api/share/{token}/tiles/{a['id']}/0/0/0.png").status_code == 200

    assert len(seen) == 2 and seen[0] != seen[1]
    assert seen[0][0] == "share" and seen[0][2] == 1
    assert seen[1][0] == "share" and seen[1][2] == 2


def test_snapshot_keeps_what_was_deleted_from_the_workspace(root, registry):
    """删服务是工作区里的事：快照里那层还站着，连真源路径与那份画法都还留着。"""
    a = publish(root / "cat" / "a.tif")
    mid = client.post("/api/maps", json={"layers": [a["id"]]}).json()["id"]
    token = client.post(f"/api/maps/{mid}/share").json()["token"]

    assert client.delete(f"/api/services/{a['id']}").status_code == 200
    view = client.get(f"/api/share/{token}").json()
    assert [layer["service"] for layer in view["layers"]] == [a["id"]]
    assert view["missing"] == 0

    frozen = server.SHARES.get(token).snapshot.sources[a["id"]]
    assert frozen["kind"] == "raster" and frozen["path"].endswith("a.tif")
    assert isinstance(frozen["render"], dict)          # 那一刻的画法，不是"到时候再说"


def test_chart_data_is_frozen_with_the_snapshot(root, registry):
    """图的数据也是快照的一部分：表改了、图从文档里撤了，观看者那张图都不变。"""
    sheet = root / "cat" / "cities.csv"
    sheet.write_text("城市,人口\n郑州,100\n洛阳,80\n", encoding="utf-8")
    table = publish(sheet)

    mid = client.post("/api/maps", json={"charts": [{
        "id": "c1", "service": table["id"], "slot": "left",
        "spec": {"by": "城市", "measure": "人口", "agg": "sum", "kind": "bar"},
    }]}).json()["id"]
    token = client.post(f"/api/maps/{mid}/share").json()["token"]

    sheet.write_text("城市,人口\n郑州,900\n洛阳,800\n", encoding="utf-8")
    client.patch(f"/api/maps/{mid}", json={"charts": []})

    view = client.get(f"/api/share/{token}").json()
    assert len(view["charts"]) == 1
    assert view["charts"][0]["data"]["series"][0]["values"] == [100, 80]


def test_revoke_deletes_the_snapshot_with_the_token(root, registry):
    """撤销分享 = 删 token：快照住在里面，一起没，没有第二处要清。"""
    a = publish(root / "cat" / "a.tif")
    mid = client.post("/api/maps", json={"layers": [a["id"]]}).json()["id"]
    token = client.post(f"/api/maps/{mid}/share").json()["token"]
    assert server.SHARES.get(token).snapshot is not None

    gone = client.delete(f"/api/shares/{token}").json()
    assert gone == {"deleted": True, "token": token, "map_id": mid, "snapshot": True}
    assert server.SHARES.get(token) is None
    assert client.get(f"/api/share/{token}").status_code == 404
    # 图还在工作区，重新挂出来是一条新链接（新快照）
    fresh = client.post(f"/api/maps/{mid}/share").json()["token"]
    assert fresh != token


def test_old_share_record_is_snapshotted_on_first_read(root, registry):
    """这个能力之前挂出去的老 token：第一次被读到就补拍一份，从此也冻住。"""
    a = publish(root / "cat" / "a.tif")
    mid = client.post("/api/maps", json={"layers": [a["id"]]}).json()["id"]

    path = registry[1].path
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps({"version": 1, "shares": [
        {"token": "oldtoken", "map_id": mid, "created_at": 1.0}]}, ensure_ascii=False),
        encoding="utf-8")
    from minigis.catalog import ShareStore

    server.SHARES = ShareStore(path)                # 重新读盘，别用内存里那一份

    view = client.get("/api/share/oldtoken").json()
    assert [layer["service"] for layer in view["layers"]] == [a["id"]]
    # 补拍之后落盘了：换一个 store 实例读回来，快照也在
    assert ShareStore(path).get("oldtoken").snapshot is not None


def test_snapshot_parser_is_forgiving():
    """快照要么读全、要么当没有：一条坏记录不该让整条链接变成 500。"""
    from minigis.catalog import parse_map_snapshot

    assert parse_map_snapshot(None) is None
    assert parse_map_snapshot({"layers": []}) is None           # 没有 map 就不算快照
    made = parse_map_snapshot({"map": {"id": "x"}, "layers": [1, {"service": "s"}],
                               "missing": "不是数", "took_at": "昨天"})
    assert made is not None and [item["service"] for item in made.layers] == ["s"]
    assert made.missing == 0 and made.took_at == 0.0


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


def test_layer_legend_visible_overrides_service_default(root, registry):
    """图例显隐按层存：层上单独开/关过听层的，没写过继承服务默认；投影仍只有 legend.visible 一个口径。"""
    from minigis.catalog import MapError, MapStore

    a = publish(root / "cat" / "a.tif")
    b = publish(root / "cat" / "b.tif")
    assert a["legend"]["visible"] is False          # 新服务默认不出图例

    made = client.post("/api/maps", json={"layers": [
        {"service": a["id"], "legend_visible": True},
        {"service": b["id"], "legend_visible": False},
    ]}).json()
    assert made["layers"][0]["legend_visible"] is True
    assert made["layers"][1]["legend_visible"] is False

    token = client.post(f"/api/maps/{made['id']}/share").json()["token"]
    view = client.get(f"/api/share/{token}").json()
    assert view["layers"][0]["legend"]["visible"] is True
    assert view["layers"][1]["legend"]["visible"] is False

    # 没写 legend_visible 的层：照旧继承服务配置（a 服务默认 false）
    inherited = client.post("/api/maps", json={"layers": [a["id"]]}).json()
    assert "legend_visible" not in inherited["layers"][0]
    again = client.post(f"/api/maps/{inherited['id']}/share").json()["token"]
    assert client.get(f"/api/share/{again}").json()["layers"][0]["legend"]["visible"] is False

    # 不认的值直接 422，不悄悄当真
    bad = client.post("/api/maps", json={"layers": [{"service": a["id"], "legend_visible": "yes"}]})
    assert bad.status_code == 422
    store = MapStore(root / "state" / "maps2.json")
    with pytest.raises(MapError):
        store.create(layers=[{"service": "s1", "legend_visible": 1}])


def test_patch_tolerates_old_chart_when_its_table_was_deleted(root, registry):
    """和 _check_tables 同口径：文档里已有的图画不出来也照存；新加的图仍必须能画。"""
    sheet = root / "cat" / "cities.csv"
    sheet.write_text("城市,人口\n郑州,100\n洛阳,80\n", encoding="utf-8")
    table = publish(sheet)

    mid = client.post("/api/maps", json={"charts": [{
        "id": "c1", "service": table["id"], "slot": "left",
        "spec": {"by": "城市", "measure": "人口", "agg": "sum", "kind": "bar"},
    }]}).json()["id"]
    assert client.delete(f"/api/services/{table['id']}").status_code == 200

    kept = client.patch(f"/api/maps/{mid}", json={
        "name": "改个名", "charts": [{
            "id": "c1", "service": table["id"], "slot": "left",
            "spec": {"by": "城市", "measure": "人口", "agg": "sum", "kind": "bar"},
        }],
    })
    assert kept.status_code == 200, kept.text
    assert kept.json()["name"] == "改个名"
    assert [chart["id"] for chart in kept.json()["charts"]] == ["c1"]

    fresh = client.patch(f"/api/maps/{mid}", json={"charts": [{
        "id": "c2", "service": table["id"], "slot": "right",
        "spec": {"by": "城市", "measure": "人口", "agg": "sum", "kind": "bar"},
    }]})
    assert fresh.status_code == 422
