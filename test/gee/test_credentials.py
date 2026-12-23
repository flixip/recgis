"""GEE 凭证：项目 ID 规范化、遮蔽摘要、凭据发现与项目保存（纯本地，不触网）。"""
from __future__ import annotations

import json

import pytest

from minigis.gee import credentials


@pytest.fixture
def isolated_credentials(tmp_path, monkeypatch):
    """把凭据发现会读的路径全部指到临时目录，避免碰到本机真实凭据。"""
    home = tmp_path / "home"
    home.mkdir()
    config = tmp_path / "ee" / "credentials"
    for name in (
        "HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY",
        "http_proxy", "https_proxy", "all_proxy",
        "GEE_PROJ_ID", "GEE_PROJECT", "GOOGLE_CLOUD_PROJECT",
        "GOOGLE_APPLICATION_CREDENTIALS", "CLOUDSDK_CONFIG",
    ):
        monkeypatch.delenv(name, raising=False)
    monkeypatch.setenv("HOME", str(home))
    monkeypatch.setenv("USERPROFILE", str(home))
    monkeypatch.setenv("APPDATA", str(tmp_path / "appdata"))
    monkeypatch.setenv("EE_CONFIG_FILE", str(config))
    return {"home": home, "config": config, "tmp": tmp_path}


def _write_json(path, payload):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(payload), encoding="utf-8")


def test_normalize_project_id_accepts_prefix_and_rejects_bad_values():
    assert credentials.normalize_project_id("  projects/my-project-123  ") == "my-project-123"
    assert credentials.normalize_project_id("123456789012") == "123456789012"
    with pytest.raises(ValueError, match="请填写"):
        credentials.normalize_project_id("projects/")
    with pytest.raises(ValueError, match="空白"):
        credentials.normalize_project_id("my project")
    with pytest.raises(ValueError, match="只能包含"):
        credentials.normalize_project_id("-bad-id")
    with pytest.raises(ValueError, match="太长"):
        credentials.normalize_project_id("a" * 129)


def test_mask_helpers_never_leak_full_secret():
    masked_id = credentials._mask_client_id("1234567890abcdef.apps.googleusercontent.com")
    assert masked_id == "1234567890ab….apps.googleusercontent.com"
    assert credentials._mask_email("alice@example.com") == "al***@example.com"
    assert credentials._mask_email("a@example.com") == "a***@example.com"
    assert credentials._mask_value("short") == "sh…rt"
    assert credentials._mask_value("abcd") == "…"
    assert credentials._mask_value("abcdefghijklmnop") == "abcd…mnop"
    assert credentials._scope_name("https://www.googleapis.com/auth/earthengine") == "earthengine"
    assert credentials._scope_name("  custom-scope ") == "custom-scope"


def test_summarize_credentials_authorized_user_masks_secrets():
    raw = json.dumps({
        "client_id": "1234567890abcdef.apps.googleusercontent.com",
        "client_secret": "TOP-SECRET-CLIENT",
        "refresh_token": "SUPER-SECRET-REFRESH",
        "scopes": ["https://www.googleapis.com/auth/earthengine", "scope-x"],
        "quota_project_id": "adc-project",
    })
    result = credentials._summarize_credentials(
        "gcloud_adc", "ADC", credentials.Path("C:/tmp/creds.json"), raw, 100.9,
        "env-project", "环境变量 GEE_PROJ_ID",
    )
    assert result["status"] == "ok"
    assert result["kind"] == "authorized_user"
    assert result["has_refresh_token"] is True
    assert result["project"] == "adc-project"
    assert result["project_source"] == "凭据文件 · quota_project_id"
    assert result["scope_names"] == ["earthengine", "scope-x"]
    text = json.dumps(result, ensure_ascii=False)
    assert "SUPER-SECRET-REFRESH" not in text
    assert "TOP-SECRET-CLIENT" not in text


def test_summarize_credentials_service_account_and_incomplete():
    service = json.dumps({
        "type": "service_account", "private_key": "-----KEY-----",
        "client_email": "robot@proj.iam.gserviceaccount.com",
    })
    result = credentials._summarize_credentials(
        "google_application_credentials", "ADC", credentials.Path("C:/tmp/sa.json"),
        service, 0, None, None,
    )
    assert result["status"] == "ok"
    assert result["has_private_key"] is True
    assert result["client_email_masked"] == "ro***@proj.iam.gserviceaccount.com"

    incomplete = credentials._summarize_credentials(
        "earthengine", "EE", credentials.Path("C:/tmp/ee.json"), "{}", 0, None, None,
    )
    assert incomplete["status"] == "incomplete"
    assert incomplete["error"] == "缺少 refresh_token，无法用于用户授权"
    assert incomplete["client_id_note"] == "使用 Earth Engine 默认客户端（凭据文件未记录 client_id）"

    broken = credentials._summarize_credentials(
        "earthengine", "EE", credentials.Path("C:/tmp/ee.json"), "not-json", 0, None, None,
    )
    assert broken["status"] == "unreadable"
    assert broken["error"] == "不是有效的 JSON 文件"


def test_check_credentials_prefers_config_project_over_adc(isolated_credentials, monkeypatch):
    _write_json(isolated_credentials["config"], {"project": "ee-config-project"})
    adc = isolated_credentials["tmp"] / "adc.json"
    _write_json(adc, {
        "refresh_token": "refresh",
        "quota_project_id": "adc-project",
    })
    monkeypatch.setenv("GOOGLE_APPLICATION_CREDENTIALS", str(adc))
    result = credentials.check_credentials()
    assert result["status"] == "ok"
    assert result["source"] == "google_application_credentials"
    assert result["project"] == "ee-config-project"
    assert result["project_source"] == "Earth Engine 配置 · project"
    assert str(adc) in result["checked_paths"]
    assert str(isolated_credentials["config"]) in result["checked_paths"]


def test_check_credentials_config_only_project_is_not_credentials(isolated_credentials):
    _write_json(isolated_credentials["config"], {"project": "only-project"})
    result = credentials.check_credentials()
    assert result["found"] is False
    assert result["status"] == "missing"
    assert result["project"] == "only-project"
    assert result["project_source"] == "Earth Engine 配置 · project"


def test_set_project_preserves_existing_fields_and_rejects_broken_json(
    isolated_credentials, monkeypatch,
):
    config = isolated_credentials["config"]
    _write_json(config, {"refresh_token": "keep-me", "scopes": ["s"]})
    calls: list[str] = []
    from minigis.gee import session as gee_session
    monkeypatch.setattr(gee_session, "invalidate", lambda reason="": calls.append(reason))
    result = credentials.set_project("projects/new-project")
    assert result["project"] == "new-project"
    saved = json.loads(config.read_text(encoding="utf-8"))
    assert saved == {
        "refresh_token": "keep-me", "scopes": ["s"], "project": "new-project",
    }
    assert calls == ["项目 ID 已更新，需要重新初始化 GEE 会话"]

    config.write_text("not-json", encoding="utf-8")
    with pytest.raises(ValueError, match="不是有效 JSON"):
        credentials.set_project("another-project")
    assert config.read_text(encoding="utf-8") == "not-json"


def test_resolve_proxy_prefers_https_env_and_hides_credentials(monkeypatch):
    for name in (
        "HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY",
        "http_proxy", "https_proxy", "all_proxy",
    ):
        monkeypatch.delenv(name, raising=False)
    monkeypatch.setattr(credentials, "_windows_system_proxy", lambda: None)
    monkeypatch.setenv("HTTP_PROXY", "127.0.0.1:7890")
    assert credentials.resolve_proxy() == ("http://127.0.0.1:7890", "127.0.0.1:7890", "env")
    monkeypatch.setenv("HTTPS_PROXY", "http://user:pass@proxy.local:443")
    url, label, source = credentials.resolve_proxy()
    assert url == "http://user:pass@proxy.local:443"
    assert label == "proxy.local:443"
    assert source == "env"
    monkeypatch.setattr(credentials, "_windows_system_proxy", lambda: ("http://sys:1", "sys:1"))
    monkeypatch.delenv("HTTPS_PROXY")
    monkeypatch.delenv("HTTP_PROXY")
    assert credentials.resolve_proxy() == ("http://sys:1", "sys:1", "system")


def test_auth_session_snapshot_and_idle_snapshot():
    assert credentials._idle_snapshot()["state"] == "idle"
    session = credentials._AuthSession(3, True)
    snap = session.snapshot()
    assert snap["state"] == "running"
    assert snap["force"] is True
    assert snap["elapsed_ms"] >= 0
    assert set(snap) == {
        "state", "message", "detail", "auth_url", "started_at", "elapsed_ms", "force",
    }