"""GEE 发布冻结运行记录：发布/重发布时生成，查看 getInfo 与下载波段直接复用。"""
from __future__ import annotations

from fastapi import HTTPException

from minigis.catalog.publish import ServiceStore
from minigis.gee import service_runtime as rt
from minigis.services.api import gee_api, state


def _config() -> dict:
    return {
        "dataset_id": "COPERNICUS/S2_SR_HARMONIZED",
        "dataset_type": "image_collection",
        "operators": [
            {"name": "filterDate", "params": {"start": "2025-01-01", "end": "2025-02-01"}},
            {"name": "first"},
        ],
        "layers": [{
            "id": "layer-1", "name": "自动拉伸 1", "kind": "autovisualize",
            "bounds": [[31.5, 111.4], [32.6, 112.2]],
        }],
        "bounds": [[31.3, 110.3], [36.4, 116.7]],
    }


def _record(bands: list[str] | None = None, bounds=None) -> dict:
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
            "bounds": bounds or [[31.5, 111.4], [32.6, 112.2]],
            "bounds_source": "layer",
            "bounds_error": None,
        }],
    }


class _FakeImage:
    def __init__(self, bands: list[str]):
        self._bands = bands

    def bandNames(self):
        return self

    def getInfo(self):
        return list(self._bands)


class _FakeObj:
    def __init__(self, info: dict):
        self._info = info

    def getInfo(self):
        return self._info


def test_freeze_run_captures_info_layers_bands_and_bounds(monkeypatch):
    config = _config()
    layer = config["layers"][0]
    fake_image = _FakeImage(["B1", "B2", "B3", "B4", "B8A"])
    info = {"type": "Image", "bands": [{"id": name} for name in fake_image._bands]}
    monkeypatch.setattr(rt, "compile_chain", lambda ee, cfg: (
        _FakeObj(info), [{"layer": layer, "image": fake_image}]))
    monkeypatch.setattr(rt, "_ee", lambda: object())
    mapid_calls: list[tuple] = []

    def fake_mapid(ee, cfg, outputs, layer_id, cache_key):
        mapid_calls.append((layer_id, cache_key))
        return "https://tiles/{z}/{x}/{y}"

    monkeypatch.setattr(rt, "_mapid_for_outputs", fake_mapid)

    record = rt.freeze_run(config, ("service", "s1", 3))

    assert record["version"] == 1
    assert record["fingerprint"] == rt.config_fingerprint(config)
    assert record["dataset_id"] == config["dataset_id"]
    assert record["result_type"] == "Image"
    assert record["info"] == info
    assert record["frozen_at"] > 0
    assert record["layers"] == [{
        "id": "layer-1",
        "name": "自动拉伸 1",
        "kind": "autovisualize",
        "bands": ["B1", "B2", "B3", "B4", "B8A"],
        "display_bands": ["B1", "B2", "B3"],
        "bounds": [[31.5, 111.4], [32.6, 112.2]],
        "bounds_source": "layer",
        "bounds_error": None,
    }]
    assert mapid_calls == [("layer-1", ("service", "s1", 3))]


def test_freeze_run_without_outputs_only_freezes_getinfo(monkeypatch):
    config = {
        "dataset_id": "COPERNICUS/S2_SR_HARMONIZED",
        "dataset_type": "image_collection",
        "operators": [{"name": "first"}],
        "layers": [],
        "bounds": None,
    }
    info = {"type": "Image", "bands": []}
    monkeypatch.setattr(rt, "compile_chain", lambda ee, cfg: (_FakeObj(info), []))
    monkeypatch.setattr(rt, "_ee", lambda: object())
    monkeypatch.setattr(rt, "_mapid_for_outputs",
                        lambda *args, **kwargs: (_ for _ in ()).throw(AssertionError()))

    record = rt.freeze_run(config, ("service", "s1", 1))

    assert record["info"] == info
    assert record["layers"] == []
    assert record["result_type"] == "Image"


def test_api_create_freezes_and_persists_full_record(tmp_path, monkeypatch):
    store = ServiceStore(tmp_path / "services.json")
    monkeypatch.setattr(state, "SERVICES", store)
    monkeypatch.setattr(gee_api, "_prepare_gee_config", lambda body: _config())
    calls: list[tuple[dict, tuple]] = []

    def fake_freeze(config, key):
        calls.append((config, key))
        return _record()

    monkeypatch.setattr(gee_api.gee_runtime, "freeze_run", fake_freeze)

    result = gee_api.api_gee_service_create({"name": "S2"})

    assert calls and calls[0][1][0:2] == ("service", result["id"])
    assert result["gee_run"]["result_type"] == "Image"
    assert result["gee_run"]["layer_count"] == 1
    assert result["gee_run"]["bounds_sources"] == {"layer-1": "layer"}
    assert "info" not in result["gee_run"]  # API 服务 DTO 只给摘要，不把对象树塞进地图文档

    reloaded = ServiceStore(tmp_path / "services.json").get(result["id"])
    assert reloaded.gee_run["info"] == _record()["info"]
    assert reloaded.gee_run["layers"][0]["bands"] == ["B1", "B2", "B3", "B4"]


def test_api_create_deletes_service_when_freeze_fails(tmp_path, monkeypatch):
    store = ServiceStore(tmp_path / "services.json")
    monkeypatch.setattr(state, "SERVICES", store)
    monkeypatch.setattr(gee_api, "_prepare_gee_config", lambda body: _config())

    def fail_freeze(_config, _key):
        raise RuntimeError("getInfo boom")

    monkeypatch.setattr(gee_api.gee_runtime, "freeze_run", fail_freeze)
    try:
        gee_api.api_gee_service_create({"name": "S2"})
        raise AssertionError("应该失败")
    except HTTPException as exc:
        assert exc.status_code == 422
        assert "getInfo boom" in exc.detail
    assert store.all() == []


def test_api_info_reuses_frozen_record_without_calling_gee(tmp_path, monkeypatch):
    store = ServiceStore(tmp_path / "services.json")
    service = store.create_gee(_config(), name="S2")
    record = _record()
    store.update_gee_run(service.id, record)
    monkeypatch.setattr(state, "SERVICES", store)

    def no_gee():
        raise AssertionError("冻结记录存在时查看 getInfo 不该再调 GEE")

    monkeypatch.setattr(gee_api.gee_session, "require_ee", no_gee)
    monkeypatch.setattr(gee_api.gee_runtime, "freeze_run",
                        lambda *args, **kwargs: (_ for _ in ()).throw(AssertionError()))

    result = gee_api.api_gee_service_info(service.id)

    assert result["info"] == record["info"]
    assert result["result_type"] == "Image"
    assert result["dataset_id"] == record["dataset_id"]
    assert result["service"]["gee_run"]["frozen_at"] == record["frozen_at"]
    assert store.get(service.id).gee_run == record


def test_api_info_freezes_legacy_service_once_and_then_is_offline(tmp_path, monkeypatch):
    store = ServiceStore(tmp_path / "services.json")
    service = store.create_gee(_config(), name="S2")
    monkeypatch.setattr(state, "SERVICES", store)
    monkeypatch.setattr(gee_api.gee_session, "require_ee", lambda: None)
    calls: list[tuple[dict, tuple, dict]] = []

    def fake_freeze(config, key, **kwargs):
        calls.append((config, key, kwargs))
        return _record()

    monkeypatch.setattr(gee_api.gee_runtime, "freeze_run", fake_freeze)
    first = gee_api.api_gee_service_info(service.id)
    assert first["info"] == _record()["info"]
    assert calls == [(_config(), ("service", service.id, service.rev),
                      {"warm_mapid": False})]

    # 冻结后即使 GEE 会话不可用，也能直接看运行记录
    monkeypatch.setattr(gee_api.gee_session, "require_ee",
                        lambda: (_ for _ in ()).throw(AssertionError()))
    second = gee_api.api_gee_service_info(service.id)
    assert second["info"] == _record()["info"]
    assert len(calls) == 1


def test_update_layer_bounds_syncs_frozen_record(tmp_path):
    store = ServiceStore(tmp_path / "services.json")
    service = store.create_gee(_config(), name="S2")
    legacy = _record()
    legacy["layers"][0].update({
        "bounds": [[1.0, 1.0], [2.0, 2.0]],
        "bounds_source": "aoi",
        "bounds_error": "footprint unavailable",
    })
    store.update_gee_run(service.id, legacy)
    new_bounds = [[31.7, 111.8], [32.3, 112.0]]

    updated = store.update_gee_layer_bounds(service.id, {"layer-1": new_bounds})

    assert updated.rev == service.rev
    assert updated.gee["layers"][0]["bounds"] == new_bounds
    assert updated.gee["layers"][0]["bounds_source"] == "image"
    assert updated.gee_run["layers"][0]["bounds"] == new_bounds
    assert updated.gee_run["layers"][0]["bounds_source"] == "image"
    assert updated.gee_run["layers"][0]["bounds_error"] is None
    assert updated.to_dict()["gee_run"]["bounds_sources"] == {"layer-1": "image"}
    reloaded = ServiceStore(tmp_path / "services.json").get(service.id)
    assert reloaded.gee_run["layers"][0]["bounds"] == new_bounds


def test_service_summary_marks_legacy_bounds_source_unknown(tmp_path):
    store = ServiceStore(tmp_path / "services.json")
    service = store.create_gee(_config(), name="S2")
    legacy = _record()
    legacy["layers"][0].pop("bounds_source")
    store.update_gee_run(service.id, legacy)

    summary = store.get(service.id).to_dict()["gee_run"]

    assert summary["bounds_sources"] == {"layer-1": "unknown"}