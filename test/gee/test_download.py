"""GEE 影像下载：作业生命周期、参数整理与 API 校验（不触网，用假 runner 测）。"""
from __future__ import annotations

import threading

import pytest
from fastapi import HTTPException

from minigis.catalog.catalog import Catalog
from minigis.catalog.publish import ServiceStore
from minigis.gee import download as gee_download
from minigis.services.api import gee_api, state


def _config() -> dict:
    return {
        "dataset_id": "COPERNICUS/S2_SR_HARMONIZED",
        "dataset_type": "image_collection",
        "operators": [],
        "layers": [{
            "id": "layer-1", "name": "自动拉伸 1", "kind": "autovisualize",
            "bounds": [[31.5, 111.4], [32.6, 112.2]],
        }],
        "bounds": [[31.3, 110.3], [36.4, 116.7]],
    }


def _run_record(bands: list[str] | None = None) -> dict:
    all_bands = bands or ["B1", "B2", "B3", "B4"]
    return {
        "version": 1,
        "fingerprint": "fp-test",
        "frozen_at": 1766500000.0,
        "dataset_id": "COPERNICUS/S2_SR_HARMONIZED",
        "result_type": "Image",
        "info": {"type": "Image", "bands": [{"id": name} for name in all_bands]},
        "layers": [{
            "id": "layer-1",
            "name": "自动拉伸 1",
            "kind": "autovisualize",
            "bands": all_bands,
            "display_bands": all_bands[:3],
            "bounds": [[31.5, 111.4], [32.6, 112.2]],
        }],
    }


def test_download_manager_success_progress_and_unique_name(tmp_path):
    work = tmp_path / "workspace"
    work.mkdir()

    seen_available: list[list[str]] = []

    def runner(job, on_event):
        seen_available.append(list(job.available_bands))
        on_event(0, 2)
        job.temp_path.write_bytes(b"fake-geotiff")
        on_event(1, 2)
        on_event(2, 2)

    manager = gee_download.DownloadManager(runner=runner)
    first = manager.start(
        service_id="s1", service_name="S2", layer_id="layer-1", layer_name="自动拉伸 1",
        config=_config(), root=work, scale=50, crs="EPSG:4326",
        bands=["B4", "B3", "B2", "B4"],
        available_bands=["B1", "B2", "B3", "B4"],
    )
    manager.wait_idle()
    assert seen_available[0] == ["B1", "B2", "B3", "B4"]
    done = manager.current()
    assert done["id"] == first["id"]
    assert done["bands"] == ["B4", "B3", "B2"]
    assert done["status"] == "done"
    assert done["progress"] == 100
    assert (done["tiles_done"], done["tiles_total"]) == (2, 2)
    assert done["bytes"] == len(b"fake-geotiff")
    assert done["filename"] == "S2_自动拉伸 1.tif"
    assert (work / done["filename"]).read_bytes() == b"fake-geotiff"
    assert not (work / f".gee-download-{first['id']}.tif").exists()
    assert manager.active() is None

    # 同名再下载一次 -> 自动加 _2，不覆盖旧文件
    manager.start(
        service_id="s1", service_name="S2", layer_id="layer-1", layer_name="自动拉伸 1",
        config=_config(), root=work,
    )
    manager.wait_idle()
    assert manager.current()["filename"] == "S2_自动拉伸 1_2.tif"
    assert manager.current()["bands"] == []
    assert (work / "S2_自动拉伸 1.tif").exists()


def test_download_manager_rejects_concurrent_job(tmp_path):
    work = tmp_path / "workspace"
    work.mkdir()
    gate = threading.Event()

    def runner(job, on_event):
        job.temp_path.write_bytes(b"tif")
        gate.wait(5)

    manager = gee_download.DownloadManager(runner=runner)
    manager.start(
        service_id="s1", service_name="S2", layer_id="layer-1", layer_name="图层",
        config=_config(), root=work,
    )
    with pytest.raises(gee_download.DownloadBusyError):
        manager.start(
            service_id="s1", service_name="S2", layer_id="layer-1", layer_name="图层",
            config=_config(), root=work,
        )
    gate.set()
    manager.wait_idle()
    assert manager.current()["status"] == "done"


def test_download_manager_error_cleans_partial_file(tmp_path):
    work = tmp_path / "workspace"
    work.mkdir()

    def runner(job, on_event):
        on_event(0, 3)
        job.temp_path.write_bytes(b"partial")
        on_event(1, 3)
        raise RuntimeError("network boom")

    manager = gee_download.DownloadManager(runner=runner)
    first = manager.start(
        service_id="s1", service_name="S2", layer_id="layer-1", layer_name="图层",
        config=_config(), root=work,
    )
    manager.wait_idle()
    job = manager.current()
    assert job["status"] == "error"
    assert "network boom" in job["error"]
    assert job["path"].endswith(".tif")
    assert not (work / f".gee-download-{first['id']}.tif").exists()
    assert not (work / job["filename"]).exists()
    assert manager.active() is None


def test_download_param_normalization():
    assert gee_download.normalize_filename("  a/b:c?.tiff ", "x") == "a_b_c_.tif"
    assert gee_download.normalize_filename("", "服务_图层") == "服务_图层.tif"
    assert gee_download.normalize_scale(None) == 100.0
    assert gee_download.normalize_scale("50") == 50.0
    with pytest.raises(gee_download.DownloadError):
        gee_download.normalize_scale(0)
    with pytest.raises(gee_download.DownloadError):
        gee_download.normalize_scale("abc")
    assert gee_download.normalize_crs("") == "EPSG:4326"
    assert gee_download.normalize_crs(" EPSG:32649 ") == "EPSG:32649"
    with pytest.raises(gee_download.DownloadError):
        gee_download.normalize_crs("EPSG:4326\nbad")
    assert gee_download.normalize_bands(None) == []
    assert gee_download.normalize_bands("") == []
    assert gee_download.normalize_bands("B4, B3  B2,B4") == ["B4", "B3", "B2"]
    assert gee_download.normalize_bands([" B8 ", "", "B8", "B4"]) == ["B8", "B4"]
    with pytest.raises(gee_download.DownloadError):
        gee_download.normalize_bands({"bands": ["B4"]})


def test_api_download_start_and_current(tmp_path, monkeypatch):
    work = tmp_path / "workspace"
    work.mkdir()
    store = ServiceStore(tmp_path / "services.json")
    service = store.create_gee(_config(), name="S2")
    store.update_gee_run(service.id, _run_record())
    service = store.get(service.id)
    catalog = Catalog(work)
    monkeypatch.setattr(state, "SERVICES", store)
    monkeypatch.setattr(state, "CATALOG", catalog)
    monkeypatch.setattr(gee_api.gee_session, "require_ee", lambda: None)

    seen: list[tuple[list[str], list[str]]] = []

    def runner(job, on_event):
        seen.append((list(job.bands), list(job.available_bands)))
        on_event(0, 1)
        job.temp_path.write_bytes(b"tif-bytes")
        on_event(1, 1)

    manager = gee_download.DownloadManager(runner=runner)
    monkeypatch.setattr(gee_download, "MANAGER", manager)

    started = gee_api.api_gee_download_start({
        "service_id": service.id, "scale": 30, "crs": "EPSG:32649", "filename": "自定义",
        "bands": ["B4", "B3", "B2"],
    })
    manager.wait_idle()
    assert seen == [(["B4", "B3", "B2"], ["B1", "B2", "B3", "B4"])]
    current = gee_api.api_gee_download_current()["job"]
    assert current["id"] == started["id"]
    assert current["status"] == "done"
    assert current["scale"] == 30.0
    assert current["crs"] == "EPSG:32649"
    assert current["bands"] == ["B4", "B3", "B2"]
    assert current["filename"] == "自定义.tif"
    assert (work / "自定义.tif").read_bytes() == b"tif-bytes"


def test_api_download_validation_errors(tmp_path, monkeypatch):
    work = tmp_path / "workspace"
    work.mkdir()
    store = ServiceStore(tmp_path / "services.json")
    service = store.create_gee(_config(), name="S2")
    store.update_gee_run(service.id, _run_record())
    no_layer = store.create_gee({"dataset_id": "X/Y", "layers": []}, name="NoLayer")
    monkeypatch.setattr(state, "SERVICES", store)
    monkeypatch.setattr(state, "CATALOG", Catalog(work))
    monkeypatch.setattr(gee_api.gee_session, "require_ee", lambda: None)
    monkeypatch.setattr(gee_download, "MANAGER", gee_download.DownloadManager(runner=lambda j, cb: None))

    with pytest.raises(HTTPException) as caught:
        gee_api.api_gee_download_start({"service_id": "missing"})
    assert caught.value.status_code == 404

    with pytest.raises(HTTPException) as caught:
        gee_api.api_gee_download_start({"service_id": no_layer.id})
    assert caught.value.status_code == 422

    with pytest.raises(HTTPException) as caught:
        gee_api.api_gee_download_start({"service_id": service.id, "scale": -1})
    assert caught.value.status_code == 422

    with pytest.raises(HTTPException) as caught:
        gee_api.api_gee_download_start({"service_id": service.id, "layer_id": "nope"})
    assert caught.value.status_code == 422

    with pytest.raises(HTTPException) as caught:
        gee_api.api_gee_download_start({"service_id": service.id, "bands": "x" * 121})
    assert caught.value.status_code == 422


def test_api_layer_bands_reuses_frozen_record_without_gee(tmp_path, monkeypatch):
    store = ServiceStore(tmp_path / "services.json")
    service = store.create_gee(_config(), name="S2")
    store.update_gee_run(service.id, _run_record(["B1", "B2", "B3", "B4"]))
    monkeypatch.setattr(state, "SERVICES", store)

    def no_gee():
        raise AssertionError("冻结记录存在时不该再初始化 / 调用 GEE")

    monkeypatch.setattr(gee_api.gee_session, "require_ee", no_gee)

    result = gee_api.api_gee_layer_bands(service.id, "layer-1")
    assert result["bands"] == ["B1", "B2", "B3", "B4"]
    assert result["display_bands"] == ["B1", "B2", "B3"]

    with pytest.raises(HTTPException) as caught:
        gee_api.api_gee_layer_bands(service.id, "nope")
    assert caught.value.status_code == 404


def test_api_layer_bands_freezes_legacy_service_once(tmp_path, monkeypatch):
    store = ServiceStore(tmp_path / "services.json")
    service = store.create_gee(_config(), name="S2")
    monkeypatch.setattr(state, "SERVICES", store)
    monkeypatch.setattr(gee_api.gee_session, "require_ee", lambda: None)
    calls: list[tuple[dict, tuple]] = []

    def fake_freeze(config, key, **kwargs):
        calls.append((config, key))
        return _run_record(["B1", "B2", "B3", "B4"])

    monkeypatch.setattr(gee_api.gee_runtime, "freeze_run", fake_freeze)
    result = gee_api.api_gee_layer_bands(service.id, "layer-1")
    assert result["bands"] == ["B1", "B2", "B3", "B4"]
    assert calls == [(_config(), ("service", service.id, service.rev))]
    assert store.get(service.id).gee_run["layers"][0]["bands"] == ["B1", "B2", "B3", "B4"]

    # 第二次直接读冻结记录，不再补跑
    gee_api.api_gee_layer_bands(service.id, "layer-1")
    assert len(calls) == 1