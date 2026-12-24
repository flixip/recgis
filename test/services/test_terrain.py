"""DEM → .mgterrain → 地形服务 → quantized-mesh 瓦片 / 地图绑定 / 分享快照。"""
from __future__ import annotations

import gzip
from pathlib import Path

import numpy as np
import pytest
import rasterio
from fastapi.testclient import TestClient
from rasterio.transform import from_origin

import minigis.services.gisserver as server
from minigis import terrain

client = TestClient(server.app)

WEST, NORTH = 113.0, 34.8
RES = 0.001
SIZE = 256


def _write_dem(path: Path, *, bands: int = 1, crs: str = "EPSG:4326",
               nodata: float | None = -9999.0, flat: bool = False) -> Path:
    yy, xx = np.mgrid[0:SIZE, 0:SIZE]
    height = 100.0 + 30.0 * np.sin(xx / 20.0) + 40.0 * np.cos(yy / 25.0)
    if flat:
        height = np.full((SIZE, SIZE), 180.0)
    data = np.stack([height.astype(np.float32) for _ in range(bands)])
    if nodata is not None:
        data[:, :8, :8] = nodata
    profile = {
        "driver": "GTiff", "width": SIZE, "height": SIZE, "count": bands,
        "dtype": "float32", "crs": crs,
        "transform": from_origin(WEST, NORTH, RES, RES),
    }
    if nodata is not None:
        profile["nodata"] = nodata
    with rasterio.open(path, "w", **profile) as dst:
        dst.write(data)
    return path


@pytest.fixture(autouse=True)
def isolated_terrain_cache(tmp_path, monkeypatch):
    monkeypatch.setenv("MINIGIS_TERRAIN_CACHE", str(tmp_path / "terrain-cache"))
    terrain.clear_memory_cache()


@pytest.fixture
def dem(tmp_path):
    return _write_dem(tmp_path / "dem.tif")


def _publish(path: Path) -> dict:
    response = client.post("/api/services", json={"path": str(path)})
    assert response.status_code == 200, response.text
    return response.json()


def _convert(service_id: str, name: str | None = None, *, expect: int = 200) -> dict:
    body: dict = {"service": service_id}
    if name:
        body["name"] = name
    response = client.post("/api/terrain/convert", json=body)
    assert response.status_code == expect, response.text
    return response.json()


def _conv(dem: Path, tmp_path: Path) -> terrain.TerrainMeta:
    return terrain.convert_dem(dem, tmp_path / "out.mgterrain")


def _dem_tile(meta: terrain.TerrainMeta) -> tuple[int, int, int]:
    """找一块落在 DEM 内部、z=meta.maxzoom 的瓦片。"""
    z = meta.maxzoom
    lon = (meta.west + meta.east) / 2
    lat = (meta.south + meta.north) / 2
    x = int((lon + 180.0) / 360.0 * (1 << (z + 1)))
    y = int((lat + 90.0) / 180.0 * (1 << z))
    return z, x, y


# ------------------------------------------------------------------ 核心模块


def test_probe_dem_and_convert_file(dem, tmp_path):
    raw = terrain.probe_dem(dem)
    assert raw.maxzoom >= terrain.MIN_ZOOM_LIMIT
    assert raw.min_h > 0 and raw.max_h > raw.min_h
    assert 0.9 < raw.valid_ratio < 1.0
    info = raw.to_dict()
    assert info["supported"] is True
    assert info["bounds"][0] == pytest.approx([raw.south, raw.west])
    assert info["bounds"][1] == pytest.approx([raw.north, raw.east])

    target = tmp_path / "dem.mgterrain"
    meta = terrain.convert_dem(dem, target)
    assert target.exists() and terrain.is_terrain_file(target)
    assert meta.path == str(target.resolve())
    assert meta.maxzoom == raw.maxzoom
    assert meta.min_h == pytest.approx(raw.min_h, abs=0.05)
    assert meta.max_h == pytest.approx(raw.max_h, abs=0.05)
    assert 0.9 < meta.valid_ratio < 1.0
    assert terrain.probe(target).path == meta.path

    doc = terrain.layer_json(meta, rev=3, name="测试地形")
    assert doc["format"] == "quantized-mesh-1.0"
    assert doc["scheme"] == "tms" and doc["projection"] == "EPSG:4326"
    assert doc["extensions"] == ["octvertexnormals"]
    assert doc["maxzoom"] == meta.maxzoom
    assert len(doc["available"]) == meta.maxzoom + 1
    assert all(doc["available"]), "每一级至少有一块带数据的瓦片"
    # Cesium 1.148 按对象属性读取区间，数组形式会让 availability 为空
    first = doc["available"][0][0]
    assert set(first) == {"startX", "startY", "endX", "endY"}
    assert first["startX"] <= first["endX"] and first["startY"] <= first["endY"]
    assert doc["tiles"] == [f"{{z}}/{{x}}/{{y}}.terrain?rev=3&m={meta.stamp}"]


def test_probe_rejects_unsupported_rasters(tmp_path):
    projected = _write_dem(tmp_path / "utm.tif", crs="EPSG:32650")
    with pytest.raises(terrain.TerrainUnsupported, match="EPSG:4326"):
        terrain.probe_dem(projected)
    rgb = _write_dem(tmp_path / "rgb.tif", bands=3, nodata=None)
    with pytest.raises(terrain.TerrainUnsupported, match="单波段"):
        terrain.probe_dem(rgb)


def test_tile_gzip_is_cached_quantized_mesh(dem, tmp_path):
    meta = _conv(dem, tmp_path)
    z, x, y = _dem_tile(meta)
    packed = terrain.tile_gzip(meta, z, x, y, sid="dem")
    assert packed is not None
    raw = gzip.decompress(packed)
    assert len(raw) > 500
    assert packed == terrain.tile_gzip(meta, z, x, y, sid="dem")
    # 预算之外的缩放级 / 没有有效 DEM 的瓦片直接 None
    assert terrain.tile_gzip(meta, meta.maxzoom + 1, x, y) is None
    assert terrain.tile_gzip(meta, 0, 0, 0) is None      # 西半球根瓦片覆盖不到这份 DEM
    # 粗缩放级采样点可能落不进 1° DEM，但范围相交的父瓦片必须存在（贴椭球面的平面网格）
    root = terrain.tile_gzip(meta, 0, 1, 0, sid="dem")
    assert root is not None and len(gzip.decompress(root)) > 100


def test_flat_dem_still_encodes(tmp_path):
    flat = _write_dem(tmp_path / "flat.tif", nodata=None, flat=True)
    meta = _conv(flat, tmp_path)
    z, x, y = _dem_tile(meta)
    packed = terrain.tile_gzip(meta, z, x, y, sid="flat")
    assert packed is not None and len(gzip.decompress(packed)) > 200


def test_converted_terrain_is_self_contained(dem, tmp_path):
    meta = _conv(dem, tmp_path)
    z, x, y = _dem_tile(meta)
    dem.unlink()
    still = terrain.probe(meta.path)
    assert still.maxzoom == meta.maxzoom
    assert terrain.tile_gzip(still, z, x, y, sid="self") is not None


# ------------------------------------------------------------------ HTTP 接口


def test_http_convert_and_terrain_service(dem):
    raw_service = _publish(dem)
    meta = terrain.probe_dem(dem)
    z, x, y = _dem_tile(meta)

    cand = client.get("/api/terrain/candidates")
    assert cand.status_code == 200
    item = next(c for c in cand.json()["candidates"] if c["service"] == raw_service["id"])
    assert item["supported"] is True and item["maxzoom"] == meta.maxzoom

    # DEM 栅格本身不再是地形：没有 terrain/meta，也不给 layer.json / 瓦片
    assert client.get(f"/api/services/{raw_service['id']}/terrain/meta").status_code == 404
    assert client.get(f"/api/services/{raw_service['id']}/terrain/layer.json").status_code == 422
    assert client.get(f"/api/services/{raw_service['id']}/terrain/{z}/{x}/{y}.terrain").status_code == 422

    converted = _convert(raw_service["id"], "河南测试地形")
    service = converted["service"]
    sid = service["id"]
    assert service["kind"] == "terrain" and service["source"] == "local"
    assert service["name"] == "河南测试地形"
    assert service["path"].endswith(terrain.TERRAIN_SUFFIX)
    assert converted["file"].endswith(terrain.TERRAIN_SUFFIX)
    assert converted["terrain"]["supported"] is True and converted["terrain"]["maxzoom"] == meta.maxzoom
    assert Path(service["path"]).exists()

    # 转换出来的地形服务仍在候选列表里也只作为普通 raster 之外的对象：不再当 DEM 候选
    cand2 = client.get("/api/terrain/candidates").json()["candidates"]
    assert all(c["service"] != sid for c in cand2)

    layer = client.get(f"/api/services/{sid}/terrain/layer.json")
    assert layer.status_code == 200, layer.text
    body = layer.json()
    assert body["format"] == "quantized-mesh-1.0"
    assert f"rev={service['rev']}" in body["tiles"][0]

    tile = client.get(f"/api/services/{sid}/terrain/{z}/{x}/{y}.terrain")
    assert tile.status_code == 200, tile.text
    assert tile.headers["content-encoding"] == "gzip"
    assert "quantized-mesh" in tile.headers["content-type"]
    assert len(tile.content) > 500      # httpx 收到 Content-Encoding 已自动解压

    missing = client.get(f"/api/services/{sid}/terrain/{z}/{x}/{meta.maxzoom + 5}.terrain")
    assert missing.status_code == 404

    # 地形服务不能再当二维服务预览
    assert client.get(f"/api/services/{sid}/preview").status_code == 422

    # 同一个 DEM 再转一次会生成独立服务与独立文件，不覆盖旧地形
    again = _convert(raw_service["id"])["service"]
    assert again["id"] != sid
    assert again["name"].endswith("地形")
    assert again["path"] != service["path"]


def test_generic_service_publish_accepts_mgterrain(dem, tmp_path):
    """DEM 转地形工具跑完后前端走通用 POST /api/services 发布 .mgterrain。"""
    target = tmp_path / "generic_terrain.mgterrain"
    terrain.convert_dem(dem, target)
    service = _publish(target)
    assert service["kind"] == "terrain" and service["source"] == "local"
    assert service["path"].endswith(".mgterrain")
    meta = terrain.probe(target)
    z, x, y = _dem_tile(meta)
    assert client.get(f"/api/services/{service['id']}/terrain/{z}/{x}/{y}.terrain").status_code == 200

    bad = tmp_path / "broken.mgterrain"
    bad.write_bytes(b"not a terrain file")
    response = client.post("/api/services", json={"path": str(bad)})
    assert response.status_code == 422
    assert "地形文件" in response.json()["detail"]

    with_render = client.post("/api/services", json={"path": str(target), "render": {"mode": "rgb"}})
    assert with_render.status_code == 422
    assert "地形服务没有渲染参数" in with_render.json()["detail"]


def test_http_convert_rejects_non_dem(dem, tmp_path):
    rgb = _publish(_write_dem(tmp_path / "rgb.tif", bands=3, nodata=None))
    response = client.post("/api/terrain/convert", json={"service": rgb["id"]})
    assert response.status_code == 422
    assert "单波段" in response.json()["detail"]

    # 已有地形服务不能再次转换
    good = _publish(dem)
    terrain_service = _convert(good["id"])["service"]
    again = client.post("/api/terrain/convert", json={"service": terrain_service["id"]})
    assert again.status_code == 422


def test_http_rejects_non_terrain_service_layers(dem):
    rgb = _publish(_write_dem(dem.parent / "rgb2.tif", bands=3, nodata=None))
    response = client.get(f"/api/services/{rgb['id']}/terrain/layer.json")
    assert response.status_code == 422


def test_map_terrain_binding_share_and_live(dem):
    dem_service = _publish(dem)
    terrain_service = _convert(dem_service["id"], "河南地形")["service"]
    sid = terrain_service["id"]
    meta = terrain.probe(terrain_service["path"])
    z, x, y = _dem_tile(meta)

    # 地形服务不能当叠加图层
    bad_layer = client.post("/api/maps", json={
        "name": "地形当图层", "dimension": "3d", "layers": [sid], "terrain": sid,
    })
    assert bad_layer.status_code == 422

    made = client.post("/api/maps", json={
        "name": "河南地形", "dimension": "3d", "layers": [], "terrain": sid,
    })
    assert made.status_code == 200, made.text
    doc = made.json()
    mid = doc["id"]
    assert doc["terrain"] == sid
    assert doc["layers"] == []

    # 工程文件里也落盘了 terrain
    stored = Path(doc["path"]).read_text(encoding="utf-8")
    assert '"terrain": "' + sid + '"' in stored

    live = client.get(f"/api/maps/{mid}/view").json()
    assert live["map"]["terrain"] == f"/api/services/{sid}/terrain"

    token = client.post(f"/api/maps/{mid}/share").json()["token"]
    shared = client.get(f"/api/share/{token}").json()
    assert shared["map"]["terrain"] == f"/api/share/{token}/terrain/{sid}"

    share_layer = client.get(f"/api/share/{token}/terrain/{sid}/layer.json")
    assert share_layer.status_code == 200
    share_tiles = share_layer.json()["tiles"][0]
    assert share_tiles.startswith("{z}/{x}/{y}.terrain")
    share_tile = client.get(f"/api/share/{token}/terrain/{sid}/{z}/{x}/{y}.terrain")
    assert share_tile.status_code == 200
    assert len(share_tile.content) > 500

    # 快照冻结：之后把地图上的地形去掉，旧分享仍保留；重新分享后不再有地形
    cleared = client.patch(f"/api/maps/{mid}", json={"terrain": None})
    assert cleared.status_code == 200 and cleared.json()["terrain"] is None
    still = client.get(f"/api/share/{token}").json()
    assert still["map"]["terrain"] is not None
    client.post(f"/api/maps/{mid}/share")
    refreshed = client.get(f"/api/share/{token}").json()
    assert refreshed["map"]["terrain"] is None


def test_map_terrain_binding_rejects_dem_raster(dem):
    dem_service = _publish(dem)
    response = client.post("/api/maps", json={
        "name": "假地形", "dimension": "3d", "layers": [], "terrain": dem_service["id"],
    })
    assert response.status_code == 422
    assert "DEM 转地形" in response.json()["detail"]


def test_map_terrain_2d_rejected(dem):
    terrain_service = _convert(_publish(dem)["id"])["service"]
    response = client.post("/api/maps", json={
        "name": "二维地形", "dimension": "2d", "layers": [], "terrain": terrain_service["id"],
    })
    assert response.status_code == 422


def test_map_terrain_unknown_service_rejected():
    response = client.post("/api/maps", json={
        "name": "无服务", "dimension": "3d", "layers": [], "terrain": "nope",
    })
    assert response.status_code == 422
    assert "没有这个服务" in response.json()["detail"]