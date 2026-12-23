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
    assert view["counts"] == {"raster": 3, "vector": 0, "mosaic": 0, "table": 0, "map": 0,
                              "resources": 3, "skipped": 1}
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


def test_inplace_cog_job_replaces_source(root):
    import time

    path = str(root / "cat" / "big.tif")
    before = client.post("/api/catalog/inspect", json={"path": path}).json()
    assert before["is_cog"] is False

    response = client.post("/api/catalog/cog", json={"path": path})
    assert response.status_code == 200
    job = response.json()["job"]
    assert job["tool"] == "cog_inplace"
    for _ in range(200):
        job = client.get(f"/api/tools/jobs/{job['id']}").json()["job"]
        if job["state"] in ("done", "error"):
            break
        time.sleep(0.05)
    assert job["state"] == "done", job["error"]
    assert job["percent"] == 100 and job["result"]["in_place"] is True
    after = client.post("/api/catalog/inspect", json={"path": path}).json()
    assert after["is_cog"] is True and after["ready"] is True

    # 已经是 COG 再提交：直接 422，不白跑一遍
    again = client.post("/api/catalog/cog", json={"path": path})
    assert again.status_code == 422
    assert "已经是 COG" in again.json()["detail"]


def test_missing_path_is_404(root):
    response = client.post("/api/catalog/inspect",
                           json={"path": str(root / "cat" / "nope.tif")})
    assert response.status_code == 404


def test_bad_body_is_422():
    assert client.post("/api/catalog/delete", json={}).status_code == 422
    assert client.post("/api/catalog/mount", json={"path": "  "}).status_code == 422


def test_index_and_assets():
    """前端产物存在就托管它；不存在也不许 500（旧单页兜底或明确缺产物）。"""
    response = client.get("/")
    assert response.status_code == 200
    assert response.headers["content-type"].startswith("text/html")

    assert client.get("/assets/nope.js").status_code == 404
    assert client.get("/assets/..%2F..%2Fetc").status_code in (404, 422)


def test_legend_exports_file_palette(make_tif):
    """FilePalette 的图例颜色在文件里，服务端要导出来，前端不许自己去读 tif。"""
    palette = {
        0: (0, 0, 0, 0),        # alpha=0：不给
        1: (214, 47, 39, 255),
        2: (26, 152, 80, 255),
    }
    grid = [[1 if (row + col) % 2 else 2 for col in range(64)] for row in range(64)]
    path = make_tif("pal/one.tif", values=[grid], palette=palette)
    spec = client.get("/api/spec", params={"path": str(path)}).json()
    assert spec["render_helper"] == "recommend"
    assert spec["legend"]["kind"] == "entries"
    assert spec["legend"]["entries"] == [
        {"value": 1, "color": "#d62f27"},
        {"value": 2, "color": "#1a9850"},
    ]


def test_browse_root_lists_drives_or_slash():
    listing = client.get("/api/catalog/browse").json()
    assert listing["path"] is None and listing["parent"] is None
    assert listing["entries"], "根至少要给一个可进的入口"
    assert {e["type"] for e in listing["entries"]} == {"dir"}


def test_browse_lists_subdirs_and_parent(root):
    top = client.get("/api/catalog/browse", params={"path": str(root)}).json()
    assert top["path"] == root.as_posix()
    assert top["parent"] == root.parent.as_posix()
    assert [e["name"] for e in top["entries"]] == ["cat"]

    inside = client.get("/api/catalog/browse", params={"path": str(root / "cat")}).json()
    assert inside["path"] == (root / "cat").as_posix()
    assert inside["parent"] == root.as_posix()
    assert [e["name"] for e in inside["entries"]] == ["sub"]
    assert inside["files"] == 3                     # a.tif / big.tif / notes.txt
    assert root.resolve().as_posix() in inside["roots"]
    assert inside["truncated"] is False


def test_browse_flags_mounted_root(root):
    listing = client.get("/api/catalog/browse", params={"path": str(root / "cat")}).json()
    assert all(e["mounted"] is False for e in listing["entries"])   # 子目录没被挂载过
    assert root.resolve().as_posix() in listing["roots"]


def test_browse_lists_data_files(root):
    """files=true：白名单里的栅格/矢量也列出来（选数据集用），目录仍排在前面。"""
    listing = client.get("/api/catalog/browse",
                         params={"path": str(root / "cat"), "files": "true"}).json()
    names = [e["name"] for e in listing["entries"]]
    assert names.index("sub") < names.index("a.tif"), "目录在前、文件在后"
    assert "notes.txt" not in names, "白名单之外的文件不列"

    tif = next(e for e in listing["entries"] if e["name"] == "a.tif")
    assert tif["type"] == "file" and tif["kind"] == "raster" and tif["size"] > 0

    # 不带 files 就是老行为：只有目录，选文件夹的路径不受影响
    plain = client.get("/api/catalog/browse", params={"path": str(root / "cat")}).json()
    assert [e["type"] for e in plain["entries"]] == ["dir"]


def test_browse_missing_dir_is_404(tmp_path):
    response = client.get("/api/catalog/browse", params={"path": str(tmp_path / "nope")})
    assert response.status_code == 404


def test_browse_file_is_400(tmp_path):
    target = tmp_path / "one.txt"
    target.write_text("x", encoding="utf-8")
    response = client.get("/api/catalog/browse", params={"path": str(target)})
    assert response.status_code == 400


def test_vector_state_endpoint(root, make_geojson):
    """面板选中：只要状态，不要几何——返回里不许出现 geojson。"""
    path = make_geojson("cat/zones.geojson", count=4)
    data = client.get("/api/vector/state", params={"path": str(path)}).json()
    assert data["features"] == 4 and data["geometry"] == "Polygon"
    assert "geojson" not in data


def test_vector_endpoint_returns_wgs84_page(root, make_geojson):
    path = make_geojson("cat/zones.geojson", count=4)
    data = client.get("/api/vector", params={"path": str(path), "limit": 2}).json()

    assert data["state"]["features"] == 4
    assert data["features"]["returned"] == 2 and data["features"]["truncated"] is True
    feature = data["features"]["geojson"]["features"][0]
    assert feature["properties"]["name"] == "块0"
    lon, lat = feature["geometry"]["coordinates"][0][0]
    assert -180 <= lon <= 180 and -90 <= lat <= 90


def test_vector_rejects_raster(root):
    path = root / "cat" / "a.tif"
    response = client.get("/api/vector", params={"path": str(path)})
    assert response.status_code == 400
    assert "不是矢量" in response.json()["detail"]


def test_inspect_rejects_vector(root, make_geojson):
    path = make_geojson("cat/zones.geojson", count=1)
    response = client.post("/api/catalog/inspect", json={"path": str(path)})
    assert response.status_code == 400
    assert "/api/vector/state" in response.json()["detail"]


# ------------------------------------------------------------------ 属性面板


def test_raster_info_endpoint(root):
    data = client.get("/api/raster/info",
                      params={"path": str(root / "cat" / "a.tif")}).json()
    assert data["shape"] == [64, 64] and data["bands"] == 1
    assert data["stats"][0]["min"] == 1.0
    assert data["sample_pixels"] > 0 and data["res_unit"] == "metre"


def test_vector_info_endpoint(root, make_geojson):
    path = make_geojson("cat/zones.geojson", count=4)
    data = client.get("/api/vector/info", params={"path": str(path)}).json()
    assert data["features"] == 4
    assert data["counts"]["polygon"] == 4
    assert {"name", "rank"} <= {field["name"] for field in data["fields"]}


def test_vector_table_endpoint_pages(root, make_geojson):
    path = make_geojson("cat/zones.geojson", count=4)
    data = client.get("/api/vector/table",
                      params={"path": str(path), "offset": 1, "limit": 2}).json()
    assert data["total"] == 4 and data["offset"] == 1
    assert [row[0] for row in data["rows"]] == ["块1", "块2"]
    assert data["truncated"] is True


def test_info_endpoints_reject_wrong_kind(root, make_geojson):
    vector = make_geojson("cat/zones.geojson", count=1)
    raster = root / "cat" / "a.tif"

    as_raster = client.get("/api/raster/info", params={"path": str(vector)})
    assert as_raster.status_code == 400 and "不是栅格" in as_raster.json()["detail"]

    as_vector = client.get("/api/vector/info", params={"path": str(raster)})
    assert as_vector.status_code == 400 and "不是矢量" in as_vector.json()["detail"]

    table = client.get("/api/vector/table", params={"path": str(raster)})
    assert table.status_code == 400


def test_raster_info_missing_file_is_404(tmp_path):
    response = client.get("/api/raster/info", params={"path": str(tmp_path / "nope.tif")})
    assert response.status_code == 404


# ------------------------------------------------------------------ 服务层


@pytest.fixture
def services(tmp_path):
    """服务注册表是模块级单例，测试里换成临时文件，别写进仓库的 .minigis/。"""
    from minigis.catalog import ServiceStore

    original = server.SERVICES
    server.SERVICES = ServiceStore(tmp_path / "state" / "services.json")
    yield server.SERVICES
    server.SERVICES = original


def test_publish_local_service(root, services):
    path = str(root / "cat" / "a.tif")          # 64×64，没有概览也算 ready
    service = client.post("/api/services", json={"path": path}).json()
    assert service["source"] == "local" and service["rev"] == 1
    # 发布时就把推荐档算成具体值：服务没有"到时候再说"的渲染
    assert service["render"] and service["mode"]
    assert service["stale"] is False
    assert service["name"] == "a"          # 名字不带渲染，模式另算

    listed = client.get("/api/services", params={"path": path}).json()
    assert [s["id"] for s in listed["services"]] == [service["id"]]


def test_publish_refuses_unready_and_accepts_vector(root, services, make_geojson):
    big = client.post("/api/services", json={"path": str(root / "cat" / "big.tif")})
    assert big.status_code == 422 and "概览" in big.json()["detail"]

    # 矢量也能发布成服务（只是没有渲染参数），否则矢量根本上不了图
    vector = client.post("/api/services",
                         json={"path": str(make_geojson("cat/one.geojson", count=1))})
    assert vector.status_code == 200 and vector.json()["kind"] == "vector"
    assert client.get(f"/api/services/{vector.json()['id']}/spec").status_code == 400
    assert client.patch(f"/api/services/{vector.json()['id']}",
                        json={"render": {"mode": "continuous", "bidx": [1]}}).status_code == 422

    missing = client.post("/api/services", json={})
    assert missing.status_code == 422


def test_vector_style_patch_is_stored_and_projected(root, services, make_geojson):
    sid = client.post(
        "/api/services", json={"path": str(make_geojson("cat/style.geojson", count=1))},
    ).json()["id"]
    style = {
        "point": {"shape": "diamond", "size": 12, "color": "#17a06d", "fill": "#ffd43b",
                  "opacity": 0.9},
        "line": {"color": "#e8590c", "width": 4, "dash": "dotted", "opacity": 0.85},
        "polygon": {"color": "#7048e8", "fill": "#a5d8ff", "width": 1.5, "opacity": 1,
                    "fillOpacity": 0.35},
    }
    patched = client.patch(f"/api/services/{sid}", json={"vector_style": style})
    assert patched.status_code == 200
    body = patched.json()
    assert body["rev"] == 1 and body["vector_style"]["point"]["shape"] == "diamond"
    assert body["vector_style"]["line"]["dash"] == "dotted"

    preview = client.get(f"/api/services/{sid}/preview").json()
    assert preview["layers"][0]["vector_style"] == body["vector_style"]

    bad = client.patch(f"/api/services/{sid}", json={"vector_style": {
        **style, "line": {**style["line"], "width": 999},
    }})
    assert bad.status_code == 422 and "线宽" in bad.json()["detail"]

    raster = client.post("/api/services", json={"path": str(root / "cat" / "a.tif")}).json()
    refused = client.patch(f"/api/services/{raster['id']}", json={"vector_style": style})
    assert refused.status_code == 422 and "只有矢量服务" in refused.json()["detail"]


def test_patch_bumps_rev_and_guards_bands(root, services):
    path = str(root / "cat" / "a.tif")
    sid = client.post("/api/services", json={"path": path}).json()["id"]

    too_many = client.patch(f"/api/services/{sid}", json={"render": {"mode": "continuous", "bidx": [5]}})
    assert too_many.status_code == 422 and "1 个波段" in too_many.json()["detail"]

    changed = client.patch(f"/api/services/{sid}",
                           json={"render": {"mode": "continuous", "bidx": [1],
                                            "colormap": "magma", "rescale": "1:10"}}).json()
    assert changed["rev"] == 2 and changed["mode"] == "continuous"

    renamed = client.patch(f"/api/services/{sid}", json={"name": "秋天"}).json()
    assert renamed["rev"] == 2 and renamed["name"] == "秋天"     # 改名不动 rev


def test_external_service_is_read_only(services):
    created = client.post("/api/services",
                          json={"url": "https://tiles.example.com/{z}/{x}/{y}.png"})
    assert created.status_code == 200
    service = created.json()
    assert service["source"] == "external" and service["path"] is None

    # 外部服务：没有瓦片代理、没有 spec、不能改渲染
    assert client.get(f"/api/services/{service['id']}/tiles/1/1/1.png").status_code == 400
    assert client.get(f"/api/services/{service['id']}/spec").status_code == 400
    assert client.patch(f"/api/services/{service['id']}",
                        json={"render": {"mode": "continuous"}}).status_code == 422

    bad = client.post("/api/services", json={"url": "https://tiles.example.com/{z}/{x}.png"})
    assert bad.status_code == 422 and "{y}" in bad.json()["detail"]


def test_service_spec_uses_its_own_render(root, services):
    path = str(root / "cat" / "a.tif")
    sid = client.post("/api/services", json={
        "path": path,
        "render": {"mode": "continuous", "bidx": [1], "colormap": "viridis", "rescale": "1:10"},
    }).json()["id"]

    spec = client.get(f"/api/services/{sid}/spec").json()
    assert spec["render_helper"] == "none"
    assert spec["config"]["colormap"] == "viridis" and spec["config"]["rescale"] == "1:10"
    assert spec["legend"]["kind"] == "ramp"
    assert spec["service"]["id"] == sid


def test_deleting_source_cascades_services(root, services, make_tif):
    path = str(root / "cat" / "a.tif")
    kept = make_tif("cat/keep.tif", size=(32, 32), tiled=True)
    keep = client.post("/api/services", json={"path": str(kept)}).json()["id"]
    doomed = client.post("/api/services", json={"path": path}).json()["id"]

    gone = client.post("/api/catalog/delete", json={"path": path}).json()
    assert gone["services_removed"] == [doomed]
    assert client.get(f"/api/services/{doomed}/spec").status_code == 404
    assert client.get(f"/api/services/{keep}/spec").status_code == 200


def test_stale_service_is_listed_but_404s(services, tmp_path, make_tif):
    path = make_tif("gone.tif", size=(32, 32), tiled=True)
    sid = client.post("/api/services", json={"path": str(path)}).json()["id"]
    path.unlink()

    listed = client.get("/api/services").json()["services"]
    assert [s["stale"] for s in listed if s["id"] == sid] == [True]
    assert client.get(f"/api/services/{sid}/spec").status_code == 404




