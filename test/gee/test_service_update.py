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


def test_api_update_keeps_old_service_when_warm_fails(tmp_path, monkeypatch):
    store = ServiceStore(tmp_path / "services.json")
    service = store.create_gee(_config(), name="旧名")
    monkeypatch.setattr(state, "SERVICES", store)
    monkeypatch.setattr(gee_api, "_prepare_gee_config", lambda body: _config(start=body["start"]))

    def fail_warm(_config, _key):
        raise RuntimeError("remote boom")

    monkeypatch.setattr(gee_api.gee_runtime, "warm", fail_warm)

    with pytest.raises(HTTPException) as caught:
        gee_api.api_gee_service_update(service.id, {"start": "2025-03-01", "name": "新名"})
    assert caught.value.status_code == 422

    after = store.get(service.id)
    assert after.rev == 1
    assert after.name == "旧名"
    assert after.gee == service.gee


def test_api_update_warms_new_rev_then_replaces_config(tmp_path, monkeypatch):
    store = ServiceStore(tmp_path / "services.json")
    service = store.create_gee(_config(), name="旧名")
    monkeypatch.setattr(state, "SERVICES", store)
    monkeypatch.setattr(gee_api, "_prepare_gee_config", lambda body: _config(start=body["start"]))
    warmed: list[tuple[dict, tuple]] = []

    def fake_warm(config, key):
        warmed.append((config, key))

    monkeypatch.setattr(gee_api.gee_runtime, "warm", fake_warm)

    result = gee_api.api_gee_service_update(
        service.id, {"start": "2025-03-01", "name": "新名"})

    assert result["id"] == service.id
    assert result["name"] == "新名"
    assert result["rev"] == 2
    assert result["gee"]["operators"][0]["params"]["start"] == "2025-03-01"
    assert len(warmed) == 1
    assert warmed[0][1] == ("service", service.id, 2)