'''表服务：能发布、能看属性表，但**进不了地图**。

这一层守的是口径，不是功能：
  1. 表发布成服务时没有渲染参数（一个表没有"怎么画"这回事）；
  2. 它被明确挡在地图的 layers 外面——不是漏了，是"表不是地理数据"；
  3. 它的端点只有 state / page，瓦片与 spec 一律 400 并指路。
'''
from __future__ import annotations

import pytest
from fastapi.testclient import TestClient

import minigis.services.gisserver as server

client = TestClient(server.app)


@pytest.fixture
def root(tmp_path):
    folder = tmp_path / "cat"
    folder.mkdir()
    (folder / "各市.csv").write_text(
        "城市,人口,面积\n郑州,1282.3,7567\n洛阳,707.9,15230\n开封,482.4,6266\n",
        encoding="utf-8",
    )
    server.CATALOG.mount(tmp_path)
    yield tmp_path
    if tmp_path.resolve() in server.CATALOG.roots:
        server.CATALOG.unmount(tmp_path)


@pytest.fixture
def services(tmp_path):
    from minigis.catalog import ServiceStore

    original = server.SERVICES
    server.SERVICES = ServiceStore(tmp_path / "state" / "services.json")
    yield server.SERVICES
    server.SERVICES = original


@pytest.fixture
def maps(tmp_path):
    from minigis.catalog import MapStore, ShareStore

    original = server.MAPS, server.SHARES
    server.MAPS = MapStore(tmp_path / "state" / "maps.json")
    server.SHARES = ShareStore(tmp_path / "state" / "shares.json")
    yield server.MAPS
    server.MAPS, server.SHARES = original


def publish(path, **extra):
    response = client.post("/api/services", json={"path": str(path), **extra})
    assert response.status_code == 200, response.text
    return response.json()


def test_publish_table_has_no_render(root, services):
    service = publish(root / "cat" / "各市.csv")
    assert service["kind"] == "table"
    assert service["render"] is None and service["mode"] is None
    assert service["name"] == "各市"


def test_publish_table_refuses_render(root, services):
    response = client.post("/api/services", json={
        "path": str(root / "cat" / "各市.csv"),
        "render": {"mode": "continuous", "bidx": [1]},
    })
    assert response.status_code == 422
    assert "没有渲染参数" in response.json()["detail"]


def test_table_state_and_page(root):
    path = str(root / "cat" / "各市.csv")
    state = client.get("/api/table/state", params={"path": path}).json()
    assert state["rows"] == 3
    assert [column["name"] for column in state["columns"]] == ["城市", "人口", "面积"]
    kinds = {column["name"]: column["kind"] for column in state["columns"]}
    assert kinds["人口"] == "float" and kinds["面积"] == "int"

    page = client.get("/api/table/page", params={"path": path, "offset": 1, "limit": 1}).json()
    assert page["rows"] == [["洛阳", 707.9, 15230]]
    assert page["total"] == 3


def test_table_is_not_a_layer(root, services, maps):
    sid = publish(root / "cat" / "各市.csv")["id"]
    response = client.post("/api/maps", json={"layers": [sid]})
    assert response.status_code == 422
    assert "表不是图层" in response.json()["detail"]


def test_table_service_has_no_tiles_or_spec(root, services):
    sid = publish(root / "cat" / "各市.csv")["id"]
    assert client.get(f"/api/services/{sid}/spec").status_code == 400
    assert client.get(f"/api/services/{sid}/tiles/8/208/101.png").status_code == 400


def test_inspect_points_at_table_state(root):
    response = client.post("/api/catalog/inspect", json={"path": str(root / "cat" / "各市.csv")})
    assert response.status_code == 400
    assert "/api/table/state" in response.json()["detail"]


def test_non_table_is_refused(root):
    response = client.get("/api/table/state", params={"path": str(root / "cat" / "各市.tif")})
    assert response.status_code in (400, 404)
