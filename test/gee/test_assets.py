"""GEE 项目资产：列表分页、矢量资产 getInfo 快照发布、栅格资产只读服务发布。"""
from __future__ import annotations

import json
from pathlib import Path

import pytest
from fastapi import HTTPException

from minigis.catalog import Catalog
from minigis.catalog.publish import ServiceStore
from minigis.gee import assets as gee_assets
from minigis.gee import service_runtime as gee_runtime
from minigis.services.api import gee_api, state, tiles_api

PROJECT = "demo-project"
ROOT = f"projects/{PROJECT}/assets"


class _Info:
    def __init__(self, value):
        self.value = value

    def getInfo(self):
        return self.value


class _BoundsGeom:
    def __init__(self, bbox):
        self.bbox = bbox

    def bounds(self):
        west, south, east, north = self.bbox
        poly = {"type": "Polygon", "coordinates": [[
            [west, south], [east, south], [east, north], [west, north], [west, south],
        ]]}
        return _Info(poly)


class _FakeFC:
    def __init__(self, asset_id, features, bbox):
        self.asset_id = asset_id
        self.features = features
        self.bbox = bbox

    def size(self):
        return _Info(len(self.features))

    def getInfo(self):
        return {
            "type": "FeatureCollection",
            "id": self.asset_id,
            "columns": {"name": "String"},
            "properties": {"name": "Gulou"},
            "features": self.features,
        }

    def geometry(self):
        return _BoundsGeom(self.bbox)


class _FakeData:
    def __init__(self, assets=None, meta=None, pages=None):
        self.assets = assets or []
        self.meta = meta or {}
        self.pages = pages
        self.list_calls: list[dict] = []
        self.get_calls: list[str] = []

    def listAssets(self, params):
        self.list_calls.append(dict(params))
        if self.pages is not None:
            return self.pages.get(params.get("pageToken") or "", {"assets": []})
        return {"assets": self.assets}

    def getAsset(self, asset_id):
        self.get_calls.append(asset_id)
        if asset_id not in self.meta:
            raise RuntimeError("not found")
        return dict(self.meta[asset_id])


class _FakeEe:
    def __init__(self, data=None, fcs=None):
        self.data = data or _FakeData()
        self.fcs = fcs or {}

    def FeatureCollection(self, asset_id):
        return self.fcs[asset_id]


def _patch_gee(monkeypatch, fake_ee):
    monkeypatch.setattr(gee_assets.gee_session, "require_ee", lambda: fake_ee)
    monkeypatch.setattr(gee_assets.gee_credentials, "check_credentials",
                        lambda: {"project": PROJECT})


def _feature(name="鼓楼区"):
    return {
        "type": "Feature",
        "id": "1",
        "geometry": {"type": "Polygon", "coordinates": [[
            [114.245, 34.678], [114.363, 34.678],
            [114.363, 34.801], [114.245, 34.801], [114.245, 34.678],
        ]]},
        "properties": {"name": name},
    }


def test_list_project_assets_paginates_and_sorts_folders_first(monkeypatch):
    data = _FakeData(pages={
        "": {
            "assets": [
                {"id": f"{ROOT}/dem", "name": "dem", "type": "IMAGE"},
                {"id": f"{ROOT}/gulou", "name": "gulou", "type": "TABLE"},
                {"id": f"{ROOT}/sub", "name": "sub", "type": "FOLDER"},
            ],
            "nextPageToken": "p2",
        },
        "p2": {"assets": [
            {"id": f"{ROOT}/s2", "name": "s2", "type": "IMAGE_COLLECTION"},
        ]},
    })
    fake = _FakeEe(data=data)
    _patch_gee(monkeypatch, fake)

    result = gee_assets.list_project_assets()

    assert result["project"] == PROJECT
    assert result["root"] == ROOT
    assert result["parent"] == ROOT
    assert result["truncated"] is False
    assert [a["name"] for a in result["assets"]] == ["sub", "dem", "gulou", "s2"]
    assert result["assets"][0]["is_folder"] is True
    assert result["assets"][1]["kind"] == "image"
    assert result["assets"][2]["kind"] == "table"
    assert result["assets"][3]["kind"] == "image_collection"
    assert data.list_calls == [
        {"parent": ROOT},
        {"parent": ROOT, "pageToken": "p2"},
    ]
    # 列表阶段不逐项 getAsset，避免 15 项串行等 12 秒
    assert data.get_calls == []


def test_list_project_assets_rejects_foreign_parent(monkeypatch):
    _patch_gee(monkeypatch, _FakeEe())
    with pytest.raises(gee_assets.GeeAssetError):
        gee_assets.list_project_assets("projects/other/assets")


def test_snapshot_vector_asset_freezes_geojson_and_record(tmp_path, monkeypatch):
    aid = f"{ROOT}/gulou"
    fc = _FakeFC(aid, [_feature()], (114.245, 34.678, 114.363, 34.801))
    data = _FakeData(meta={aid: {"type": "TABLE", "updateTime": "2026-12-01T00:00:00Z"}})
    _patch_gee(monkeypatch, _FakeEe(data=data, fcs={aid: fc}))

    snap = gee_assets.snapshot_vector_asset(aid, tmp_path / "gee-assets")

    path = Path(snap["snapshot_path"])
    assert path.is_file()
    saved = json.loads(path.read_text(encoding="utf-8"))
    assert saved["type"] == "FeatureCollection"
    assert saved["features"][0]["properties"]["name"] == "鼓楼区"
    config = snap["config"]
    assert config["dataset_type"] == "table"
    assert config["dataset_id"] == aid
    assert config["operators"] == []
    assert config["layers"][0]["kind"] == "vector"
    assert config["layers"][0]["bounds"] == [[34.678, 114.245], [34.801, 114.363]]
    assert config["asset"]["type"] == "TABLE"
    record = snap["record"]
    assert record["result_type"] == "FeatureCollection"
    assert record["info"]["features"] == [_feature()]
    assert record["layers"][0]["bands"] == []
    assert record["snapshot"]["feature_count"] == 1
    assert record["snapshot"]["total_features"] == 1
    assert record["snapshot"]["truncated"] is False
    assert record["fingerprint"] == gee_runtime.config_fingerprint(config)


def test_api_publish_vector_asset_creates_snapshot_service_and_features(tmp_path, monkeypatch):
    work = tmp_path / "workspace"
    work.mkdir()
    aid = f"{ROOT}/gulou"
    fc = _FakeFC(aid, [_feature()], (114.245, 34.678, 114.363, 34.801))
    data = _FakeData(meta={aid: {"type": "TABLE"}})
    _patch_gee(monkeypatch, _FakeEe(data=data, fcs={aid: fc}))
    store = ServiceStore(tmp_path / "services.json")
    monkeypatch.setattr(state, "SERVICES", store)
    monkeypatch.setattr(state, "CATALOG", Catalog(work))

    dto = gee_api.api_gee_asset_publish({"asset_id": aid})

    assert dto["source"] == "gee"
    assert dto["kind"] == "vector"
    assert dto["name"] == "gulou"
    assert dto["gee"]["layers"][0]["name"] == "gulou"
    assert dto["gee_run"]["result_type"] == "FeatureCollection"
    assert dto["gee_run"]["layer_count"] == 1
    assert "info" not in dto["gee_run"]
    service = store.get(dto["id"])
    assert service is not None and service.path is not None
    snapshot_path = Path(service.path)
    assert snapshot_path.is_file()
    assert snapshot_path.parent == (tmp_path / "gee-assets").resolve()

    # 矢量入图取要素直接读本地快照，不依赖当前 GEE 会话
    monkeypatch.setattr(gee_assets.gee_session, "require_ee",
                        lambda: (_ for _ in ()).throw(AssertionError("不该联网")))
    page = tiles_api.api_service_features(service.id)
    assert page["geojson"]["features"][0]["properties"]["name"] == "鼓楼区"

    # 实时投影与分享快照都认这种 source=gee + kind=vector 的本地快照服务
    from minigis.catalog.maps import MapLayer  # noqa: PLC0415
    from minigis.services.api import maps_api  # noqa: PLC0415
    frozen = maps_api._frozen_tiles(service, None)
    assert frozen["kind"] == "vector"
    assert Path(frozen["path"]) == Path(service.path).resolve()
    projected = maps_api._project_layer(
        service, MapLayer(service.id, True, 1.0, None, "layer-1"),
        tiles=None, features=f"/api/services/{service.id}/features")
    assert projected["name"] == "gulou"
    assert projected["kind"] == "vector"
    assert projected["bounds"] == [[34.678, 114.245], [34.801, 114.363]]
    assert projected["features"] == f"/api/services/{service.id}/features"
    assert projected["tiles"] is None

    # 矢量服务不走影像下载，也不能当成 GEE 影像算子链重发布
    with pytest.raises(HTTPException) as caught:
        gee_api.api_gee_download_start({"service_id": service.id})
    assert caught.value.status_code == 422
    with pytest.raises(HTTPException) as caught:
        gee_api.api_gee_service_update(service.id, {"dataset_id": "X/Y", "dataset_type": "image", "operators": []})
    assert caught.value.status_code == 400

    # 删服务连带清理快照
    assert store.delete(service.id) is True
    assert not snapshot_path.exists()


def test_vector_asset_share_snapshot_reads_local_snapshot(tmp_path, monkeypatch):
    from fastapi.testclient import TestClient

    import minigis.services.gisserver as server
    from minigis.catalog import MapStore, ShareStore

    work = tmp_path / "workspace"
    work.mkdir()
    aid = f"{ROOT}/gulou"
    fc = _FakeFC(aid, [_feature()], (114.245, 34.678, 114.363, 34.801))
    data = _FakeData(meta={aid: {"type": "TABLE"}})
    _patch_gee(monkeypatch, _FakeEe(data=data, fcs={aid: fc}))
    store = ServiceStore(tmp_path / "services.json")
    monkeypatch.setattr(state, "SERVICES", store)
    monkeypatch.setattr(state, "CATALOG", Catalog(work))
    monkeypatch.setattr(state, "MAPS", MapStore(tmp_path / "state" / "maps.json"))
    monkeypatch.setattr(state, "SHARES", ShareStore(tmp_path / "state" / "shares.json"))
    dto = gee_api.api_gee_asset_publish({"asset_id": aid})
    sid = dto["id"]

    # 分享/刷新时不依赖 GEE：把当前会话直接断掉
    monkeypatch.setattr(gee_assets.gee_session, "require_ee",
                        lambda: (_ for _ in ()).throw(AssertionError("不该联网")))
    client = TestClient(server.app)
    made = client.post("/api/maps", json={
        "name": "矢量快照分享",
        "layers": [{"service": sid, "sublayer": "layer-1"}],
    })
    assert made.status_code == 200, made.text
    token = client.post(f"/api/maps/{made.json()['id']}/share").json()["token"]
    shared = client.get(f"/api/share/{token}").json()
    assert shared["missing"] == 0
    layer = shared["layers"][0]
    assert layer["name"] == "gulou"
    assert layer["kind"] == "vector"
    assert layer["source"] == "gee"
    assert layer["tiles"] is None
    assert layer["features"] == f"/api/share/{token}/features/{sid}"
    assert layer["bounds"] == [[34.678, 114.245], [34.801, 114.363]]
    feats = client.get(f"/api/share/{token}/features/{sid}")
    assert feats.status_code == 200, feats.text
    assert feats.json()["geojson"]["features"][0]["properties"]["name"] == "鼓楼区"


def test_api_publish_image_asset_creates_raster_service_and_freezes_record(tmp_path, monkeypatch):
    aid = f"{ROOT}/recgis_upload_test_dem"
    data = _FakeData(meta={aid: {"type": "IMAGE"}})
    fake_ee = _FakeEe(data=data)
    _patch_gee(monkeypatch, fake_ee)
    monkeypatch.setattr(gee_assets.gee_runtime, "with_layer_bounds", lambda config: config)
    store = ServiceStore(tmp_path / "services.json")
    monkeypatch.setattr(state, "SERVICES", store)

    frozen: list[dict] = []

    def fake_freeze(config, cache_key):
        frozen.append({"config": config, "cache_key": cache_key})
        return {
            "version": 1,
            "fingerprint": georuntime_fingerprint(config),
            "frozen_at": 1.0,
            "dataset_id": config["dataset_id"],
            "result_type": "Image",
            "info": {"type": "Image", "bands": [{"id": "elevation"}]},
            "layers": [{
                "id": "layer-1", "name": "recgis_upload_test_dem",
                "kind": "autovisualize", "bands": ["elevation"],
                "display_bands": ["elevation"], "bounds": [[34.65, 114.2], [34.85, 114.42]],
            }],
        }

    monkeypatch.setattr(gee_api.gee_runtime, "freeze_run", fake_freeze)

    dto = gee_api.api_gee_asset_publish({"asset_id": aid})

    assert dto["source"] == "gee"
    assert dto["kind"] == "raster"
    assert dto["name"] == "recgis_upload_test_dem"
    assert dto["gee"]["dataset_type"] == "image"
    assert dto["gee"]["dataset_id"] == aid
    assert dto["gee"]["operators"][0]["name"] == "autovisualize"
    assert dto["gee"]["operators"][0]["params"]["name"] == "recgis_upload_test_dem"
    assert dto["gee"]["asset"]["type"] == "IMAGE"
    assert dto["gee_run"]["result_type"] == "Image"
    assert len(frozen) == 1
    service = store.get(dto["id"])
    assert service.gee_run["result_type"] == "Image"
    assert frozen[0]["cache_key"] == ("service", dto["id"], 1)


def georuntime_fingerprint(config):
    return gee_runtime.config_fingerprint(config)


def test_api_publish_rejects_collection_and_folder(monkeypatch, tmp_path):
    aid_col = f"{ROOT}/s2_collection"
    aid_dir = f"{ROOT}/sub"
    data = _FakeData(meta={
        aid_col: {"type": "IMAGE_COLLECTION"},
        aid_dir: {"type": "FOLDER"},
    })
    _patch_gee(monkeypatch, _FakeEe(data=data))
    monkeypatch.setattr(state, "SERVICES", ServiceStore(tmp_path / "services.json"))

    with pytest.raises(HTTPException) as caught:
        gee_api.api_gee_asset_publish({"asset_id": aid_col})
    assert caught.value.status_code == 422
    assert "影像集合" in caught.value.detail

    with pytest.raises(HTTPException) as caught:
        gee_api.api_gee_asset_publish({"asset_id": aid_dir})
    assert caught.value.status_code == 422
    assert "文件夹" in caught.value.detail

    with pytest.raises(HTTPException) as caught:
        gee_api.api_gee_asset_publish({"asset_id": "projects/other/assets/x"})
    assert caught.value.status_code == 422