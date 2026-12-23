"""GEE 会话状态机：初始化成功/失败、过期任务忽略、失效与前置条件（不加载 ee）。"""
from __future__ import annotations

import os

import pytest

from minigis.gee import credentials as credentials_mod
from minigis.gee import session


class FakeEE:
    __version__ = "9.9.9"


@pytest.fixture(autouse=True)
def isolated_session(monkeypatch):
    monkeypatch.setattr(session, "_EE", None)
    monkeypatch.setattr(session, "_JOB_SEQ", 0)
    monkeypatch.setattr(session, "_STATE", {
        "state": "idle",
        "message": "",
        "detail": None,
        "project": None,
        "started_at": None,
        "finished_at": None,
        "initialized_at": None,
        "ee_version": None,
    })
    yield


def _set_state(**values):
    with session._LOCK:
        session._STATE.update(values)


def test_snapshot_idle_shape_and_require_ee_messages():
    snap = session.snapshot()
    assert snap["state"] == "idle"
    assert snap["elapsed_ms"] == 0
    assert snap["has_session"] is False
    assert session.get_ee() is None
    with pytest.raises(session.GeeSessionError, match="尚未初始化"):
        session.require_ee()

    _set_state(state="initializing")
    with pytest.raises(session.GeeSessionError, match="正在初始化"):
        session.require_ee()

    _set_state(state="error", detail="boom")
    with pytest.raises(session.GeeSessionError, match="初始化失败：boom"):
        session.require_ee()


def test_run_initialize_success_then_require_returns_ee(monkeypatch):
    fake = FakeEE()
    monkeypatch.setattr(session, "initialize_ee", lambda project: (fake, "9.9.9"))
    _set_state(state="initializing", project="p1", started_at=100.0, job_seq=1)
    session._run_initialize(1, "p1")

    snap = session.snapshot()
    assert snap["state"] == "ready"
    assert snap["has_session"] is True
    assert snap["ee_version"] == "9.9.9"
    assert snap["project"] == "p1"
    assert snap["initialized_at"] is not None
    assert session.get_ee() is fake
    assert session.require_ee() is fake


def test_run_initialize_failure_masks_token_and_clears_session(monkeypatch):
    def fail(project):
        raise RuntimeError("access_token=abcd1234 " + "x" * 700)

    monkeypatch.setattr(session, "initialize_ee", fail)
    _set_state(state="initializing", project="p1", started_at=100.0, job_seq=2)
    session._run_initialize(2, "p1")

    snap = session.snapshot()
    assert snap["state"] == "error"
    assert snap["has_session"] is False
    assert "access_token=***" in snap["detail"]
    assert "abcd1234" not in snap["detail"]
    assert len(snap["detail"]) <= 600
    assert session.get_ee() is None


def test_run_initialize_ignores_stale_job(monkeypatch):
    fake = FakeEE()
    monkeypatch.setattr(session, "initialize_ee", lambda project: (fake, "1.0"))
    _set_state(state="initializing", project="new", job_seq=5)
    session._run_initialize(4, "old")
    assert session.snapshot()["state"] == "initializing"
    assert session.get_ee() is None


def test_invalidate_resets_state_and_reports_whether_active():
    _set_state(state="ready", message="ok", ee_version="1.0")
    first = session.invalidate()
    assert first["state"] == "idle"
    assert first["message"] == "凭据或项目已更新，需要重新初始化 GEE 会话"
    assert first["has_session"] is False

    second = session.invalidate("custom reason")
    assert second["state"] == "idle"
    assert second["message"] == ""


def test_resolve_project_requires_credentials_and_project(monkeypatch):
    monkeypatch.setattr(
        credentials_mod, "check_credentials",
        lambda: {"status": "missing", "project": None},
    )
    with pytest.raises(session.GeeSessionError, match="可用的 GEE 凭据"):
        session._resolve_project()

    monkeypatch.setattr(
        credentials_mod, "check_credentials",
        lambda: {"status": "ok", "project": None},
    )
    with pytest.raises(session.GeeSessionError, match="项目 ID"):
        session._resolve_project()

    monkeypatch.setattr(
        credentials_mod, "check_credentials",
        lambda: {"status": "ok", "project": "projects/my-proj"},
    )
    assert session._resolve_project() == "my-proj"


def test_start_initialize_short_circuits_when_initializing_or_ready(monkeypatch):
    monkeypatch.setattr(session, "_resolve_project", lambda: "my-proj")
    _set_state(state="initializing", job_seq=3)
    before = session.snapshot()
    same = session.start_initialize()
    assert same == before

    _set_state(state="ready", project="my-proj", job_seq=3)
    session._EE = FakeEE()
    same_ready = session.start_initialize(force=False)
    assert same_ready["state"] == "ready"


def test_temporary_proxy_env_sets_and_restores(monkeypatch):
    for key in ("HTTP_PROXY", "HTTPS_PROXY", "http_proxy", "https_proxy"):
        monkeypatch.delenv(key, raising=False)
    monkeypatch.setenv("HTTP_PROXY", "http://old:1")
    with session._temporary_proxy_env("http://127.0.0.1:7890"):
        assert os.environ["HTTP_PROXY"] == "http://127.0.0.1:7890"
        assert os.environ["HTTPS_PROXY"] == "http://127.0.0.1:7890"
    assert os.environ["HTTP_PROXY"] == "http://old:1"
    assert "HTTPS_PROXY" not in os.environ


def test_clean_detail_collapses_whitespace_and_truncates():
    assert session._clean_detail(RuntimeError(" a  b \n c ")) == "a b c"
    assert session._clean_detail(RuntimeError("")) == "RuntimeError"
    assert len(session._clean_detail(RuntimeError("y" * 1000))) == 600