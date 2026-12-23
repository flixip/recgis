"""GEE 数据集索引：目录记录归一化、本地索引读写/快照与离线检索（不触网）。"""
from __future__ import annotations

import json

import pytest

from minigis.gee import dataset_index


@pytest.fixture(autouse=True)
def isolated_index(tmp_path, monkeypatch):
    monkeypatch.setenv("MINIGIS_HOME", str(tmp_path))
    with dataset_index._LOCK:
        dataset_index._DOWNLOAD.update({
            "running": False, "started_at": None, "finished_at": None,
            "error": None, "job_seq": 0,
        })
    with dataset_index._CACHE_LOCK:
        dataset_index._CACHE.update({"key": None, "meta": None, "datasets": None, "docs": None})
    yield tmp_path


def _payload() -> dict:
    return {
        "schema": dataset_index.SCHEMA_VERSION,
        "updated_at": 1766500000,
        "sources": [{"id": "ee", "label": "官方目录", "count": 3}],
        "counts": {"total": 3, "ee": 3},
        "datasets": [
            dataset_index._normalize_record({
                "id": "COPERNICUS/S2_SR_HARMONIZED",
                "title": "Sentinel-2 MSI Level-2A",
                "provider": "ESA",
                "type": "image_collection",
                "tags": "sentinel, imagery, optical, imagery",
            }, "ee"),
            dataset_index._normalize_record({
                "id": "USGS/SRTMGL1_003",
                "title": "SRTM Digital Elevation 30m",
                "provider": "USGS",
                "type": "image",
                "tags": ["elevation", "dem"],
            }, "ee"),
            dataset_index._normalize_record({
                "id": "FAO/GHG/1/DROSA_A","title": "Livestock table",
                "provider": "FAO", "type": "table",
            }, "ee"),
        ],
    }


def test_normalize_record_filters_types_and_fills_defaults():
    assert dataset_index._normalize_record("not-a-dict", "ee") is None
    assert dataset_index._normalize_record({"title": "no id", "type": "image"}, "ee") is None
    assert dataset_index._normalize_record(
        {"id": "X/Y", "type": "folder"}, "ee") is None

    record = dataset_index._normalize_record({
        "id": "COPERNICUS/S2_SR_HARMONIZED",
        "title": "  Sentinel-2   MSI ",
        "type": "image_collection",
        "tags": "sentinel, Imagery, sentinel",
    }, "ee")
    assert record is not None
    assert record["id"] == "COPERNICUS/S2_SR_HARMONIZED"
    assert record["title"] == "Sentinel-2 MSI"
    assert record["provider"] == "未知提供方"
    assert record["tags"] == ["sentinel", "Imagery"]
    assert record["snippet"] == "ee.ImageCollection('COPERNICUS/S2_SR_HARMONIZED')"
    assert record["thumbnail_url"].endswith("COPERNICUS_S2_SR_HARMONIZED_sample.png")
    assert record["asset_url"].endswith("COPERNICUS_S2_SR_HARMONIZED")

    table = dataset_index._normalize_record(
        {"id": "A/B", "type": "feature_collection"}, "community")
    assert table is not None
    assert table["type"] == "table"
    assert table["thumbnail_url"] is None
    assert table["asset_url"] is None


def test_snapshot_missing_then_ready_then_corrupt():
    missing = dataset_index.snapshot()
    assert missing["state"] == "missing"
    assert missing["present"] is False
    assert missing["count"] == 0

    path = dataset_index._write_payload(_payload())
    ready = dataset_index.snapshot()
    assert ready["state"] == "ready"
    assert ready["present"] is True
    assert ready["count"] == 3
    assert ready["updated_at"] == 1766500000
    assert ready["size_bytes"] == path.stat().st_size
    assert ready["schema_version"] == dataset_index.SCHEMA_VERSION
    assert ready["recommendations"] == [dict(item) for item in dataset_index.RECOMMENDED]

    path.write_text("{broken", encoding="utf-8")
    corrupted = dataset_index.snapshot()
    assert corrupted["state"] == "error"
    assert corrupted["present"] is False
    assert "损坏" in (corrupted["detail"] or "")


def test_snapshot_rejects_wrong_schema_version():
    payload = _payload()
    payload["schema"] = dataset_index.SCHEMA_VERSION + 1
    path = dataset_index._write_payload(payload)
    state = dataset_index.snapshot()
    assert state["state"] == "error"
    assert "版本不兼容" in (state["detail"] or "")
    assert state["path"] == str(path)


def test_search_chinese_synonym_ranking_and_type_filter():
    dataset_index._write_payload(_payload())
    result = dataset_index.search("影像")
    assert result["total"] >= 1
    assert result["returned"] == len(result["results"])
    assert result["results"][0]["id"] == "COPERNICUS/S2_SR_HARMONIZED"
    assert result["results"][0]["match_reasons"]
    assert result["total_indexed"] == 3

    dem = dataset_index.search("高程", dataset_type="image")
    assert [item["id"] for item in dem["results"]] == ["USGS/SRTMGL1_003"]

    table = dataset_index.search("livestock", dataset_type="feature_collection")
    assert [item["id"] for item in table["results"]] == ["FAO/GHG/1/DROSA_A"]


def test_search_validation_and_missing_or_broken_index():
    with pytest.raises(ValueError, match="请输入"):
        dataset_index.search("   ")
    with pytest.raises(dataset_index.DatasetIndexMissingError, match="还没有"):
        dataset_index.search("影像")
    dataset_index._index_path().parent.mkdir(parents=True, exist_ok=True)
    dataset_index._index_path().write_text("[]", encoding="utf-8")
    with pytest.raises(dataset_index.DatasetIndexError, match="损坏"):
        dataset_index.search("影像")
    with pytest.raises(ValueError, match="未知"):
        dataset_index.search("影像", dataset_type="unknown-type")


def test_search_limit_is_clamped_and_blank_records_skipped():
    dataset_index._write_payload(_payload())
    result = dataset_index.search("sentinel", limit=0)
    assert result["returned"] == 1
    result = dataset_index.search("sentinel", limit=999)
    assert result["returned"] == 1
    assert json.dumps(result, ensure_ascii=False)
    assert dataset_index._query_terms("Sentinel-2 影像")[1] == "sentinel-2 影像"