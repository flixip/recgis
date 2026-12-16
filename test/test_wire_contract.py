"""前后端字段契约守卫：types.ts 与 catalog 的 to_dict 字段必须对齐。"""
from __future__ import annotations

import importlib.util
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]


def _load_checker():
    path = ROOT / "scripts" / "check_contract.py"
    spec = importlib.util.spec_from_file_location("check_contract", path)
    module = importlib.util.module_from_spec(spec)
    assert spec.loader is not None
    spec.loader.exec_module(module)
    return module


def test_wire_contract_matches_typescript_interfaces():
    checker = _load_checker()
    problems = checker.check()
    assert problems == [], "\n".join(problems)