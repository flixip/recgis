"""GEE 算子元数据生成物守卫：后端算子注册表变了，前端生成文件必须同步。"""
from __future__ import annotations

import importlib.util
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]


def _load_sync():
    path = ROOT / "scripts" / "sync_gee_metadata.py"
    spec = importlib.util.spec_from_file_location("sync_gee_metadata", path)
    module = importlib.util.module_from_spec(spec)
    assert spec.loader is not None
    spec.loader.exec_module(module)
    return module


def test_frontend_gee_operator_metadata_is_in_sync():
    sync = _load_sync()
    expected = sync.render()
    actual = sync.TARGET.read_text(encoding="utf-8")
    assert actual == expected, "运行 python scripts/sync_gee_metadata.py 更新前端生成文件"