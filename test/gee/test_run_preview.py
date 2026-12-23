"""GEE 发布前「运行」：不落盘、每次重新求值，有出图层给缩略图，无出图层给 getInfo。"""
from __future__ import annotations

import base64

import pytest

from minigis.gee import operators as ops
from minigis.gee import service_runtime as rt


def _polygon():
    return {
        "type": "Polygon",
        "coordinates": [[[113.6, 34.6], [114.1, 34.6], [114.1, 34.95], [113.6, 34.95], [113.6, 34.6]]],
    }


class _FakeResponse:
    status_code = 200
    content = b"\x89PNG\r\n\x1a\nfake-thumb"
    headers = {"content-type": "image/png"}


class _FakeHttp:
    def __init__(self):
        self.calls: list[tuple[str, float | None]] = []

    def get(self, url: str, timeout: float | None = None):
        self.calls.append((url, timeout))
        return _FakeResponse()


class _FakeBounds:
    def getInfo(self):
        return {
            "type": "Polygon",
            "coordinates": [[
                [113.7, 34.7], [113.9, 34.7], [113.9, 34.8], [113.7, 34.8], [113.7, 34.7],
            ]],
        }


class _FakeGeometry:
    def bounds(self):
        return _FakeBounds()


class _FakeImage:
    def __init__(self, dataset_id: str):
        self.dataset_id = dataset_id
        self.thumb_params: list[dict] = []
        self.info = {"type": "Image", "id": dataset_id, "bands": [{"id": "elevation"}]}

    def clip(self, _geometry):
        return self

    def select(self, _bands):
        return self

    def geometry(self):
        return _FakeGeometry()

    def getThumbURL(self, params: dict) -> str:
        self.thumb_params.append(dict(params))
        return f"https://thumb.test/{self.dataset_id}"

    def getInfo(self):
        return self.info


class _FakeEe:
    def __init__(self):
        self.images: list[_FakeImage] = []

    def Image(self, dataset_id: str):
        image = _FakeImage(dataset_id)
        self.images.append(image)
        return image

    def Geometry(self, snapshot):
        return snapshot


def _patch_runtime(monkeypatch):
    fake_ee = _FakeEe()
    fake_http = _FakeHttp()
    monkeypatch.setattr(rt, "_ee", lambda: fake_ee)
    monkeypatch.setattr(rt, "_http_session", lambda: fake_http)
    return fake_ee, fake_http


def test_run_preview_reevaluates_every_call_and_returns_png_data_url(monkeypatch):
    fake_ee, fake_http = _patch_runtime(monkeypatch)
    config = ops.validate_service_config("USGS/SRTMGL1_003", "image", [
        {"name": "clip", "params": {"mode": "custom", "geometry": _polygon()}},
        {"name": "visualize", "params": {
            "name": "高程", "bands": "elevation", "min": "0", "max": "3000",
        }},
    ])

    first = rt.run_preview(config)
    second = rt.run_preview(config)

    assert first["dataset_id"] == "USGS/SRTMGL1_003"
    assert first["result_type"] == "Image"
    assert first["info"] is None
    layer = first["layers"][0]
    assert layer["id"] == "layer-1"
    assert layer["name"] == "高程"
    assert layer["kind"] == "visualize"
    assert layer["bands"] == ["elevation"]
    assert layer["bounds_source"] == "image"
    assert layer["bounds_error"] is None
    assert layer["preview"].startswith("data:image/png;base64,")
    assert base64.b64decode(layer["preview"].split(",", 1)[1]) == _FakeResponse.content

    # 两次运行各自重新构造 ee 对象并请求缩略图（模拟 GEE 惰性求值）
    assert len(fake_ee.images) == 2
    assert len(fake_http.calls) == 2
    assert fake_http.calls[0][0] == "https://thumb.test/USGS/SRTMGL1_003"
    params = fake_ee.images[0].thumb_params[0]
    assert params["dimensions"] == 420
    assert params["format"] == "png"
    # 预览用影像自身 footprint，不用 clip/filterBounds 的 AOI 大框（113.6..114.1）
    assert params["region"] == [113.7, 34.7, 113.9, 34.8]
    assert params["bands"] == ["elevation"]
    assert params["min"] == 0.0 and params["max"] == 3000.0
    assert second["layers"][0]["preview"] == layer["preview"]


def test_run_preview_falls_back_to_aoi_with_source_and_reason(monkeypatch):
    fake_ee, _fake_http = _patch_runtime(monkeypatch)

    def boom(self):
        raise RuntimeError("footprint unavailable")

    monkeypatch.setattr(_FakeImage, "geometry", boom)
    config = ops.validate_service_config("USGS/SRTMGL1_003", "image", [
        {"name": "clip", "params": {"mode": "custom", "geometry": _polygon()}},
        {"name": "visualize", "params": {"name": "高程", "bands": "elevation"}},
    ])

    result = rt.run_preview(config)

    layer = result["layers"][0]
    assert layer["bounds_source"] == "aoi"
    assert "footprint unavailable" in layer["bounds_error"]
    params = fake_ee.images[0].thumb_params[0]
    assert params["region"] == [113.6, 34.6, 114.1, 34.95]


def test_run_preview_without_layers_returns_final_info(monkeypatch):
    fake_ee, fake_http = _patch_runtime(monkeypatch)
    config = ops.validate_service_config("USGS/SRTMGL1_003", "image", [
        {"name": "select", "params": {"bands": "elevation"}},
    ])

    result = rt.run_preview(config)

    assert result["result_type"] == "Image"
    assert result["layers"] == []
    assert result["info"] == {
        "type": "Image",
        "id": "USGS/SRTMGL1_003",
        "bands": [{"id": "elevation"}],
    }
    assert len(fake_ee.images) == 1
    assert fake_http.calls == []


def test_run_preview_reports_layer_name_when_thumbnail_fails(monkeypatch):
    fake_ee, _fake_http = _patch_runtime(monkeypatch)

    def boom(self, _params):
        raise RuntimeError("bad band")

    monkeypatch.setattr(_FakeImage, "getThumbURL", boom)
    config = ops.validate_service_config("USGS/SRTMGL1_003", "image", [
        {"name": "visualize", "params": {"name": "高程", "bands": "nope"}},
    ])
    with pytest.raises(rt.GeeRuntimeError, match="生成图层「高程」预览失败：bad band"):
        rt.run_preview(config)