'''工程化第二步：地图是文件，索引只是最近打开过谁。

守三件事：
  1. 一张图 = 一个 `*.mapjson`，存在默认空间或用户自己指的目录里；
  2. `maps.json` 只是"最近工程"——文件搬走/删掉，索引跟着失效，而不是替文件作主；
  3. 目录视图能认这个文件（kind=map），点它就能打开；服务预览不落盘、不进最近工程。
'''
from __future__ import annotations

import json

import pytest
from fastapi.testclient import TestClient

import minigis.services.gisserver as server
from minigis.catalog import MAP_SUFFIX, MapError, MapStore, read_map_file

client = TestClient(server.app)


@pytest.fixture
def store(tmp_path):
    """默认空间跟着索引走：tmp/_state/maps.json 旁边那个 workspace。"""
    return MapStore(tmp_path / "_state" / "maps.json")


@pytest.fixture
def registry(tmp_path):
    from minigis.catalog import ShareStore

    maps, shares = server.MAPS, server.SHARES
    server.MAPS = MapStore(tmp_path / "_state" / "maps.json")
    server.SHARES = ShareStore(tmp_path / "_state" / "shares.json")
    yield server.MAPS
    server.MAPS, server.SHARES = maps, shares


# ------------------------------------------------------------------ 文件是真源


def test_create_writes_a_file_into_the_space(store):
    doc = store.create(name="新乡 2026", layers=["s1"], view={"center": [35.0, 113.6], "zoom": 9})

    path = store.space / f"新乡 2026{MAP_SUFFIX}"
    assert path.is_file(), "建一张图就落一份工程文件"
    payload = json.loads(path.read_text(encoding="utf-8"))
    assert payload["format"] == "minigis.map"
    assert payload["id"] == doc.id and payload["layers"][0]["service"] == "s1"
    assert "path" not in payload, "文件里不写自己的路径（搬走之后那句就错了）"
    assert doc.path == path.as_posix()


def test_dimension_is_chosen_at_creation_and_fixed(store):
    solid = store.create(name="三维", dimension="3d")
    assert solid.dimension == "3d"
    assert read_map_file(solid.path).dimension == "3d"
    assert store.create(name="默认").dimension == "2d"

    auto = store.create(dimension="3d")
    assert auto.name == "未命名3维地图" and auto.view.zoom == 2

    with pytest.raises(MapError):
        store.create(name="怪维度", dimension="4d")

    old = store.space / f"老工程{MAP_SUFFIX}"
    old.write_text(json.dumps({
        "format": "minigis.map", "id": "olddim", "name": "老工程",
        "layers": [], "view": {"center": [34.8, 113.9], "zoom": 6}, "basemap": None,
    }, ensure_ascii=False), encoding="utf-8")
    assert read_map_file(old).dimension == "2d"


def test_update_rewrites_the_same_file(store):
    doc = store.create(name="a")
    path = store.space / f"a{MAP_SUFFIX}"

    store.update(doc.id, name="b", view={"center": [30.0, 110.0], "zoom": 5})

    again = read_map_file(path)
    assert again.name == "b" and again.view.zoom == 5
    assert len(list(store.space.glob(f"*{MAP_SUFFIX}"))) == 1, "改名不该多出一个文件"


def test_name_clash_gets_a_suffix_not_an_overwrite(store):
    first = store.create(name="同名")
    second = store.create(name="同名")

    assert first.path != second.path
    assert (store.space / f"同名{MAP_SUFFIX}").is_file()
    assert (store.space / f"同名 v1{MAP_SUFFIX}").is_file()


def test_index_is_only_a_shortcut(store):
    doc = store.create(name="会被搬走")
    (store.space / f"会被搬走{MAP_SUFFIX}").unlink()

    assert store.all() == [], "文件没了，最近工程里就不该还挂着"
    index = json.loads(store.path.read_text(encoding="utf-8"))
    assert index["maps"] == []


def test_open_path_adopts_a_foreign_file(store, tmp_path):
    made = store.create(name="原件", layers=["s1"])
    copy_dir = tmp_path / "别处"
    copy_dir.mkdir()
    copied = copy_dir / "拷贝来的.mapjson"
    copied.write_text((store.space / f"原件{MAP_SUFFIX}").read_text(encoding="utf-8"),
                      encoding="utf-8")

    opened = store.open_path(copied)

    assert opened.id != made.id, "同一个 id 已经在库里了，拷贝要另发一个"
    assert opened.name == "原件" and opened.layers[0].service == "s1"
    assert opened.path == copied.as_posix()
    assert read_map_file(copied).id == opened.id, "认下来的 id 要写回文件，下次打开还是同一张"
    assert {item.id for item in store.all()} == {made.id, opened.id}


def test_open_path_rejects_a_plain_json(store, tmp_path):
    liar = tmp_path / "不是地图.json"
    liar.write_text('{"a": 1}', encoding="utf-8")
    with pytest.raises(MapError):
        store.open_path(liar)


def test_old_double_suffix_is_no_longer_a_map_file(store, tmp_path):
    """`.map.json` 退出历史：它现在只是一份普通 json。

    换后缀的理由就是这个——`.map.json` 的尾巴仍然是 `.json`，任何按 `*.json`
    认人的地方（编辑器、上传白名单、glob、jsonl 扫描）都会先把它当普通 json 抢走一次。
    """
    doc = store.create(name="新写法", layers=["s1"])
    legacy = tmp_path / "老写法.map.json"
    legacy.write_text(open(doc.path, encoding="utf-8").read(), encoding="utf-8")

    with pytest.raises(MapError):
        read_map_file(legacy)
    with pytest.raises(MapError):
        store.open_path(legacy)


def test_delete_removes_the_file(store):
    doc = store.create(name="删我")
    path = store.space / f"删我{MAP_SUFFIX}"

    assert store.delete(doc.id) is True
    assert not path.exists()


def test_old_registry_is_migrated_once(tmp_path):
    """老版本的 maps.json 里躺着整份文档：搬到默认空间，各变成一份工程文件。"""
    state = tmp_path / "_state"
    state.mkdir()
    (state / "maps.json").write_text(json.dumps({
        "version": 1,
        "maps": [{"id": "old1", "name": "老图", "layers": ["s1"],
                  "view": {"center": [34.8, 113.9], "zoom": 6},
                  "basemap": None, "charts": []}],
    }, ensure_ascii=False), encoding="utf-8")

    store = MapStore(state / "maps.json")
    docs = store.all()

    assert [item.id for item in docs] == ["old1"]
    assert (store.space / f"老图{MAP_SUFFIX}").is_file()
    index = json.loads((state / "maps.json").read_text(encoding="utf-8"))
    assert index["version"] == 2
    assert index["maps"] == [{"id": "old1",
                              "path": (store.space / f"老图{MAP_SUFFIX}").as_posix()}]


def test_file_survives_a_restart(store, tmp_path):
    doc = store.create(name="重启也要在", view={"center": [35.2, 113.4], "zoom": 11})

    again = MapStore(store.path).get(doc.id)

    assert again is not None and again.name == "重启也要在" and again.view.zoom == 11


# ------------------------------------------------------------------ HTTP 层


def test_space_endpoint(registry):
    body = client.get("/api/space").json()
    assert body["path"].endswith("workspace")
    assert isinstance(body["mounted"], bool)


def test_dimension_is_immutable_over_http(registry):
    made = client.post("/api/maps", json={"name": "立体", "dimension": "3d"})
    assert made.status_code == 200, made.text
    body = made.json()
    assert body["dimension"] == "3d"
    stored = json.loads(open(body["path"], encoding="utf-8").read())
    assert stored["dimension"] == "3d"

    changed = client.patch(f"/api/maps/{body['id']}", json={"dimension": "2d"})
    assert changed.status_code == 422
    assert "维度" in changed.text

    same = client.patch(f"/api/maps/{body['id']}", json={"name": "立体改名", "dimension": "3d"})
    assert same.status_code == 200, same.text
    assert same.json()["name"] == "立体改名" and same.json()["dimension"] == "3d"

    bad = client.post("/api/maps", json={"name": "怪", "dimension": "4d"})
    assert bad.status_code == 422
    plain = client.post("/api/maps", json={"name": "没写维度"}).json()
    assert plain["dimension"] == "2d"


def test_create_accepts_a_folder(registry, tmp_path):
    folder = tmp_path / "我的工程"
    folder.mkdir()

    made = client.post("/api/maps", json={"name": "放这儿", "folder": folder.as_posix()}).json()

    assert made["path"] == (folder / f"放这儿{MAP_SUFFIX}").as_posix()
    assert (folder / f"放这儿{MAP_SUFFIX}").is_file()


def test_open_endpoint_puts_it_into_recents(registry, tmp_path):
    made = client.post("/api/maps", json={"name": "开我"}).json()
    # 复制一份到别的目录：它没有任何索引条目，属于"库里没有、文件在"
    other = tmp_path / "别处" / "另一份.mapjson"
    other.parent.mkdir()
    other.write_text(open(made["path"], encoding="utf-8").read(), encoding="utf-8")

    again = client.post("/api/maps/open", json={"path": other.as_posix()})
    assert again.status_code == 200, again.text
    body = again.json()
    assert body["id"] != made["id"], "同 id 已被占用，认下来的这份要新发一个"
    assert body["name"] == "开我" and body["path"] == other.as_posix()

    recents = client.get("/api/maps").json()["maps"]
    assert {item["path"] for item in recents} == {made["path"], other.as_posix()}


def test_open_endpoint_needs_a_real_file(registry, tmp_path):
    response = client.post("/api/maps/open", json={"path": (tmp_path / "没有.mapjson").as_posix()})
    assert response.status_code == 404


def test_map_file_is_not_publishable(registry, tmp_path):
    made = client.post("/api/maps", json={"name": "别发布我"}).json()
    response = client.post("/api/services", json={"path": made["path"]})
    assert response.status_code == 422
    assert "工程文件" in response.text


def test_preview_a_single_service(root_factory, registry):
    service = root_factory()
    body = client.get(f"/api/services/{service['id']}/preview").json()

    assert body["preview"] is True
    assert len(body["layers"]) == 1
    assert body["layers"][0]["service"] == service["id"]
    assert body["layers"][0]["tiles"].startswith(f"/api/services/{service['id']}/tiles/")
    assert body["map"]["basemap"] == "amap-img"
    assert body["map"]["dimension"] == "2d"
    assert -85 <= body["map"]["view"]["center"][0] <= 85


@pytest.fixture
def root_factory(tmp_path, make_tif):
    make_tif("cat/a.tif", dtype="float32", values=[[[1] * 64 for _ in range(64)]])
    if tmp_path.resolve() not in server.CATALOG.roots:
        server.CATALOG.mount(tmp_path)

    def publish() -> dict:
        response = client.post("/api/services",
                               json={"path": str(tmp_path / "cat" / "a.tif")})
        assert response.status_code == 200, response.text
        return response.json()

    yield publish
    if tmp_path.resolve() in server.CATALOG.roots:
        server.CATALOG.unmount(tmp_path)