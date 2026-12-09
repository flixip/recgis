'''gisserver 的 catalog 端点：口径全在 minigis.catalog，这里只验 HTTP 行为。

服务是模块级单例，所以每个用例自己 mount / unmount，别指望前一个用例的目录还在。
'''
from __future__ import annotations

import pytest
from fastapi.testclient import TestClient

import minigis.services.gisserver as server

client = TestClient(server.app)


@pytest.fixture
def root(tmp_path, make_tif):
    make_tif("cat/a.tif", values=[[[1] * 64 for _ in range(64)]], nodata=0)
    make_tif("cat/sub/b.tif", tiled=False, dtype="float32")
    make_tif("cat/big.tif", size=(1024, 1024), tiled=False)   # 大图才需要概览
    (tmp_path / "cat" / "notes.txt").write_text("hi", encoding="utf-8")
    server.CATALOG.mount(tmp_path)
    yield tmp_path
    if tmp_path.resolve() in server.CATALOG.roots:
        server.CATALOG.unmount(tmp_path)


def test_mount_and_view(root):
    mounted = client.post("/api/catalog/mount", json={"path": str(root)}).json()
    assert str(root.resolve()).replace("\\", "/") in mounted["roots"]

    view = client.get("/api/catalog/view").json()
    assert view["counts"] == {"raster": 3, "vector": 0, "resources": 3, "skipped": 1}
    assert {r["name"] for r in view["resources"]} == {"a.tif", "b.tif", "big.tif"}
    assert view["skipped"][0]["reason"] == "unrecognized"


def test_view_unmounted_root_is_404(tmp_path):
    response = client.get("/api/catalog/view", params={"root": str(tmp_path / "nope")})
    assert response.status_code == 404
    assert "未挂载" in response.json()["detail"]


def test_inspect_reports_not_ready(root):
    dto = client.post("/api/catalog/inspect",
                      json={"path": str(root / "cat" / "big.tif")}).json()
    assert dto["ready"] is False and dto["source"] == "none"
    assert "概览" in dto["advice"]


def test_convert_then_delete_roundtrip(root):
    path = str(root / "cat" / "a.tif")
    conv = client.post("/api/catalog/convert", json={"path": path}).json()
    assert conv["mode"] == "external" and conv["created"] is True
    assert (root / "cat" / "a.tif.ovr").exists()

    state = client.post("/api/catalog/inspect", json={"path": path}).json()
    assert state["ready"] is True and state["source"] == "external"

    gone = client.post("/api/catalog/delete", json={"path": path}).json()
    assert gone["removed"][0].endswith("a.tif")
    assert len(gone["sidecars"]) == 1                      # .ovr 跟着走了
    assert not (root / "cat" / "a.tif.ovr").exists()


def test_convert_conflict_is_409(root):
    path = str(root / "cat" / "a.tif")
    client.post("/api/catalog/convert", json={"path": path})
    response = client.post("/api/catalog/convert", json={"path": path, "mode": "external"})
    assert response.status_code == 409


def test_convert_guard_is_422(root):
    path = str(root / "cat" / "a.tif")
    response = client.post("/api/catalog/convert",
                           json={"path": path, "mode": "teleport"})
    assert response.status_code == 422
    assert "未知模式" in response.json()["detail"]

    response = client.post("/api/catalog/convert", json={"path": path, "factors": "2,4"})
    assert response.status_code == 422


def test_missing_path_is_404(root):
    response = client.post("/api/catalog/inspect",
                           json={"path": str(root / "cat" / "nope.tif")})
    assert response.status_code == 404


def test_bad_body_is_422():
    assert client.post("/api/catalog/delete", json={}).status_code == 422
    assert client.post("/api/catalog/mount", json={"path": "  "}).status_code == 422
