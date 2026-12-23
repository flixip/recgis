"""在已发布 GEE 服务上改配置并重新发布：同 id、配置变了才升 rev、失败不伤旧服务。"""
from __future__ import annotations

import pytest
from dataclasses import replace
from fastapi import HTTPException

from minigis.catalog.publish import ServiceError, ServiceStore
from minigis.services.api import gee_api, state


def _config(start: str = "2025-01-01") -> dict:
    return {
        "dataset_id": "COPERNICUS/S2_SR_HARMONIZED",
        "dataset_type": "image_collection",
        "operators": [{"name": "filterDate", "params": {"start": start, "end": "2025-02-01"}}],
        "layers": [{"id": "layer-1", "name": "自动拉伸 1", "kind": "autovisualize"}],
        "bounds": [[34.0, 113.0], [35.0, 114.0]],
    }


def _record(start: str = "2025-01-01", bands: list[str] | None = None) -> dict:
    return {
        "version": 1,
        "fingerprint": f"fp-{start}",
        "frozen_at": 1766500000.0,
        "dataset_id": "COPERNICUS/S2_SR_HARMONIZED",
        "result_type": "Image",
        "info": {"type": "Image", "bands": [{"id": name} for name in (bands or ["B4", "B3", "B2"])]},
        "layers": [{
            "id": "layer-1",
            "name": "自动拉伸 1",
            "kind": "autovisualize",
            "bands": bands or ["B1", "B2", "B3", "B4"],
            "display_bands": ["B1", "B2", "B3"],
            "bounds": [[34.0, 113.0], [35.0, 114.0]],
        }],
    }


def test_update_gee_config_bumps_rev_only_when_config_changes(tmp_path):
    store = ServiceStore(tmp_path / "services.json")
    service = store.create_gee(_config(), name="旧名")

    same = store.update_gee_config(service.id, _config())
    assert same.rev == 1 and same.name == "旧名"

    renamed = store.update_gee_config(service.id, _config(), name="新名")
    assert renamed.rev == 1 and renamed.name == "新名"

    changed = store.update_gee_config(service.id, _config(start="2025-01-15"))
    assert changed.id == service.id
    assert changed.rev == 2
    assert changed.gee["operators"][0]["params"]["start"] == "2025-01-15"

    reloaded = store.get(service.id)
    assert reloaded.rev == 2
    assert reloaded.gee["operators"][0]["params"]["start"] == "2025-01-15"


def test_update_gee_config_rejects_non_gee_service(tmp_path):
    store = ServiceStore(tmp_path / "services.json")
    service = store.create_gee(_config())
    local = replace(service, source="local")
    store._items[service.id] = local
    with pytest.raises(ServiceError):
        store.update_gee_config(service.id, _config())


def test_api_update_keeps_old_service_and_record_when_freeze_fails(tmp_path, monkeypatch):
    store = ServiceStore(tmp_path / "services.json")
    service = store.create_gee(_config(), name="旧名")
    old_record = _record()
    store.update_gee_run(service.id, old_record)
    service = store.get(service.id)
    monkeypatch.setattr(state, "SERVICES", store)
    monkeypatch.setattr(gee_api, "_prepare_gee_config", lambda body: _config(start=body["start"]))

    def fail_freeze(_config, _key):
        raise RuntimeError("remote boom")

    monkeypatch.setattr(gee_api.gee_runtime, "freeze_run", fail_freeze)

    with pytest.raises(HTTPException) as caught:
        gee_api.api_gee_service_update(service.id, {"start": "2025-03-01", "name": "新名"})
    assert caught.value.status_code == 422

    after = store.get(service.id)
    assert after.rev == 1
    assert after.name == "旧名"
    assert after.gee == service.gee
    assert after.gee_run == old_record


def test_api_update_freezes_new_rev_record_with_config(tmp_path, monkeypatch):
    store = ServiceStore(tmp_path / "services.json")
    service = store.create_gee(_config(), name="旧名")
    old_record = _record()
    store.update_gee_run(service.id, old_record)
    service = store.get(service.id)
    monkeypatch.setattr(state, "SERVICES", store)
    monkeypatch.setattr(gee_api, "_prepare_gee_config", lambda body: _config(start=body["start"]))
    warmed: list[tuple[dict, tuple]] = []

    def fake_freeze(config, key):
        warmed.append((config, key))
        return _record(start=config["operators"][0]["params"]["start"])

    monkeypatch.setattr(gee_api.gee_runtime, "freeze_run", fake_freeze)

    result = gee_api.api_gee_service_update(
        service.id, {"start": "2025-03-01", "name": "新名"})

    assert result["id"] == service.id
    assert result["name"] == "新名"
    assert result["rev"] == 2
    assert result["gee"]["operators"][0]["params"]["start"] == "2025-03-01"
    assert result["gee_run"]["result_type"] == "Image"
    assert result["gee_run"]["layer_count"] == 1
    assert len(warmed) == 1
    assert warmed[0][1] == ("service", service.id, 2)
    saved = store.get(service.id)
    assert saved.rev == 2
    assert saved.gee_run["fingerprint"] == "fp-2025-03-01"
    assert saved.gee_run["layers"][0]["bands"] == ["B1", "B2", "B3", "B4"]