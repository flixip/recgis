"""GEE 凭证：连通性检查、通用路径发现与浏览器 OAuth 获取。

只依赖 Python 标准库，不在这里 import `ee` / `google.auth`：
- 开始页进入 GEE 凭证页时不能因为 GEE 重依赖拖慢启动；
- 授权流程对齐官方 earthengine-api 的 localhost + PKCE 流程，写出的凭据文件
  与 `earthengine authenticate` / `ee.Authenticate()` 兼容：
  `~/.config/earthengine/credentials`（Windows 即
  `%USERPROFILE%\\.config\\earthengine\\credentials`）。

安全边界：输出给前端的 DTO 只包含遮蔽后的 ID、项目、scope 名、文件元信息与
布尔标记；refresh_token / client_secret / private_key 永不出现在响应或日志里。
"""
from __future__ import annotations

import atexit
import base64
import hashlib
import http.server
import json
import os
import re
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
import webbrowser
from pathlib import Path
from typing import Any

# 官方 earthengine-api（python/ee/oauth.py）的公开桌面客户端常量与端点。
# 复制常量而不是 import ee：conda 里 import ee 会连带 google.api_core 做一次
# 很慢的 importlib.metadata 扫描；授权入口需要即点即用。
EE_API_URL = "https://earthengine.googleapis.com/"
CLIENT_ID = "517222506229-vsmmajv00ul0bs7p89v5m89qs8eb9359.apps.googleusercontent.com"
CLIENT_SECRET = "RUP0RZ6e0pPhDzsqIJ7KlNd1"
SCOPES = [
    "https://www.googleapis.com/auth/earthengine",
    "https://www.googleapis.com/auth/cloud-platform",
    "https://www.googleapis.com/auth/drive",
    "https://www.googleapis.com/auth/devstorage.full_control",
]
AUTH_URI = "https://accounts.google.com/o/oauth2/auth"
TOKEN_URI = "https://oauth2.googleapis.com/token"

CONNECT_TIMEOUT = 6.0
AUTH_TIMEOUT = 300.0
USER_AGENT = "recgis/1.0 (GEE credential check)"


# ------------------------------------------------------------------ 代理

def _normalize_proxy(value: str | None) -> tuple[str, str] | None:
    """把代理字符串规范成 (带 scheme 的 URL, 展示用 host:port)，去掉可能的账号密码。"""
    if not value:
        return None
    value = value.strip()
    if not value:
        return None
    if "://" not in value:
        value = "http://" + value
    try:
        parts = urllib.parse.urlsplit(value)
        host = parts.hostname
        if not host:
            return None
        try:
            port = parts.port
        except ValueError:
            port = None
        scheme = parts.scheme or "http"
        host_text = f"[{host}]" if ":" in host else host
        netloc = f"{host_text}:{port}" if port else host_text
        display = netloc
        auth = ""
        if parts.username is not None:
            auth = urllib.parse.quote(parts.username, safe="")
            if parts.password is not None:
                auth += ":" + urllib.parse.quote(parts.password, safe="")
            auth += "@"
        url = f"{scheme}://{auth}{netloc}"
        return url, display
    except ValueError:
        return None


def _windows_system_proxy() -> tuple[str, str] | None:
    """读取 Windows 当前用户的系统代理（Clash / 系统代理设置）。非 Windows 返回 None。"""
    if os.name != "nt":
        return None
    try:
        import winreg

        with winreg.OpenKey(
            winreg.HKEY_CURRENT_USER,
            r"Software\Microsoft\Windows\CurrentVersion\Internet Settings",
        ) as key:
            enabled, _ = winreg.QueryValueEx(key, "ProxyEnable")
            if not enabled:
                return None
            server, _ = winreg.QueryValueEx(key, "ProxyServer")
    except OSError:
        return None
    raw = str(server or "").strip()
    if not raw:
        return None
    if "=" in raw:
        entries = {
            part.split("=", 1)[0].strip().lower(): part.split("=", 1)[1].strip()
            for part in raw.split(";")
            if "=" in part
        }
        raw = entries.get("https") or entries.get("http") or ""
    return _normalize_proxy(raw)


def resolve_proxy() -> tuple[str | None, str | None, str]:
    """返回 (代理 URL, 展示标签, 来源)。只认标准代理环境变量与 Windows 系统代理。"""
    env = os.environ
    for names in (
        ("HTTPS_PROXY", "https_proxy", "ALL_PROXY", "all_proxy"),
        ("HTTP_PROXY", "http_proxy"),
    ):
        for name in names:
            normalized = _normalize_proxy(env.get(name))
            if normalized:
                return normalized[0], normalized[1], "env"
    system = _windows_system_proxy()
    if system:
        return system[0], system[1], "system"
    return None, None, "none"


def _opener(proxy_url: str | None) -> urllib.request.OpenerDirector:
    # 传空字典是故意的：禁掉 urllib 自己从环境变量里捡到的非标准 *_PROXY 变量。
    proxies = {"http": proxy_url, "https": proxy_url} if proxy_url else {}
    return urllib.request.build_opener(urllib.request.ProxyHandler(proxies))


def _net_error(exc: BaseException) -> str:
    reason = getattr(exc, "reason", exc)
    text = f"{type(reason).__name__}: {reason}".strip()
    return text[:160]


# --------------------------------------------------------------- 连通性

def _probe_ee(proxy_url: str | None, timeout: float) -> dict[str, Any]:
    request = urllib.request.Request(
        EE_API_URL,
        method="GET",
        headers={"User-Agent": USER_AGENT},
    )
    try:
        with _opener(proxy_url).open(request, timeout=timeout) as response:
            status = int(getattr(response, "status", 0) or 0)
        return {"reachable": True, "status": status, "error": None}
    except urllib.error.HTTPError as exc:
        status = int(exc.code)
        try:
            exc.close()
        except Exception:  # noqa: BLE001
            pass
        return {"reachable": True, "status": status, "error": None}
    except Exception as exc:  # noqa: BLE001
        return {"reachable": False, "status": None, "error": _net_error(exc)}


def check_connectivity(timeout: float = CONNECT_TIMEOUT) -> dict[str, Any]:
    """检查 Google Earth Engine API 端点是否可连通。

    任何 HTTP 响应（含根路径的 404/403）都说明链路可达；5xx 标成不可用。
    真正请求放在 daemon 线程里，总等待时间有上限——Windows 无代理时 DNS
    可能卡很久，不能让开始页一直转圈。
    """
    proxy_url, proxy_label, proxy_source = resolve_proxy()
    holder: dict[str, Any] = {}
    done = threading.Event()
    started = time.perf_counter()

    def worker() -> None:
        holder.update(_probe_ee(proxy_url, timeout))
        done.set()

    threading.Thread(target=worker, name="recgis-gee-probe", daemon=True).start()
    completed = done.wait(timeout + 0.4)
    latency_ms = max(0, int(round((time.perf_counter() - started) * 1000)))

    if not completed:
        result = {
            "reachable": False,
            "status": None,
            "error": f"连接超时（{timeout:g} 秒）",
        }
    else:
        result = holder
    status = result.get("status")
    reachable = bool(result.get("reachable"))
    ok = reachable and status is not None and 0 < int(status) < 500
    return {
        "ok": ok,
        "reachable": reachable,
        "status": status,
        "latency_ms": latency_ms,
        "endpoint": EE_API_URL,
        "proxy": proxy_label,
        "proxy_source": proxy_source if proxy_label else "none",
        "error": result.get("error") if not ok else None,
        "checked_at": int(time.time()),
    }


# --------------------------------------------------------------- 凭据文件

def _ee_config_path() -> Path:
    """Earth Engine 配置文件路径：EE_CONFIG_FILE 优先，否则官方默认路径。"""
    env = os.environ.get("EE_CONFIG_FILE", "").strip()
    if env:
        return Path(os.path.expanduser(env))
    return Path.home() / ".config" / "earthengine" / "credentials"


def _candidate_credential_paths() -> list[tuple[str, str, Path]]:
    """按 ee.Initialize 的优先级列出要检查的通用凭据路径。"""
    home = Path.home()
    out: list[tuple[str, str, Path]] = []
    seen: set[str] = set()

    def add(source: str, label: str, path: Path) -> None:
        key = os.path.normcase(os.path.abspath(str(path)))
        if key in seen:
            return
        seen.add(key)
        out.append((source, label, Path(os.path.expanduser(str(path)))))

    ee_config = os.environ.get("EE_CONFIG_FILE", "").strip()
    if ee_config:
        add("earthengine", "Earth Engine 凭据（EE_CONFIG_FILE）", Path(ee_config))
    add("earthengine", "Earth Engine 用户凭证", home / ".config" / "earthengine" / "credentials")

    adc_env = os.environ.get("GOOGLE_APPLICATION_CREDENTIALS", "").strip()
    if adc_env:
        add("google_application_credentials", "应用默认凭证（GOOGLE_APPLICATION_CREDENTIALS）", Path(adc_env))

    cloudsdk = os.environ.get("CLOUDSDK_CONFIG", "").strip()
    if cloudsdk:
        add("gcloud_adc", "gcloud 应用默认凭证",
            Path(cloudsdk) / "application_default_credentials.json")
    elif os.name == "nt":
        appdata = os.environ.get("APPDATA", "").strip()
        base = Path(appdata) / "gcloud" if appdata else home / "AppData" / "Roaming" / "gcloud"
        add("gcloud_adc", "gcloud 应用默认凭证", base / "application_default_credentials.json")
    else:
        add("gcloud_adc", "gcloud 应用默认凭证",
            home / ".config" / "gcloud" / "application_default_credentials.json")
    return out


def _mask_value(value: Any, head: int = 4, tail: int = 4) -> str | None:
    if not isinstance(value, str) or not value:
        return None
    if len(value) <= head + tail + 2:
        return value[:2] + "…" + value[-2:] if len(value) > 4 else "…"
    return f"{value[:head]}…{value[-tail:]}"


def _mask_client_id(value: Any) -> str | None:
    if not isinstance(value, str) or not value:
        return None
    suffix = ".apps.googleusercontent.com"
    if value.endswith(suffix):
        stem = value[:-len(suffix)]
        return f"{stem[:12]}…{suffix}" if len(stem) > 12 else f"{stem[:4]}…{suffix}"
    return _mask_value(value, 6, 4)


def _mask_email(value: Any) -> str | None:
    if not isinstance(value, str) or not value:
        return None
    if "@" not in value:
        return _mask_value(value)
    local, domain = value.split("@", 1)
    return f"{local[:2]}***@{domain}" if len(local) > 2 else f"{local[:1]}***@{domain}"


def _scope_name(scope: Any) -> str | None:
    if not isinstance(scope, str) or not scope.strip():
        return None
    scope = scope.strip()
    prefix = "https://www.googleapis.com/auth/"
    return scope[len(prefix):] if scope.startswith(prefix) else scope


def _file_project_info(data: dict[str, Any] | None) -> tuple[str | None, str | None]:
    if data:
        for key, label in (
            ("project", "凭据文件 · project"),
            ("quota_project_id", "凭据文件 · quota_project_id"),
            ("project_id", "凭据文件 · project_id"),
        ):
            value = data.get(key)
            if isinstance(value, str) and value.strip():
                return value.strip(), label
    return None, None


def _env_project_info() -> tuple[str | None, str | None]:
    for name in ("GEE_PROJ_ID", "GEE_PROJECT", "GOOGLE_CLOUD_PROJECT"):
        value = os.environ.get(name, "").strip()
        if value:
            return value, f"环境变量 {name}"
    return None, None


def _read_json_object(path: Path) -> tuple[dict[str, Any] | None, str | None]:
    try:
        raw = path.read_text(encoding="utf-8")
    except OSError as exc:
        return None, f"读不了文件：{exc.strerror or type(exc).__name__}"
    except UnicodeDecodeError:
        return None, "文件不是 UTF-8 文本"
    try:
        parsed = json.loads(raw)
    except json.JSONDecodeError:
        return None, "不是有效的 JSON 文件"
    if not isinstance(parsed, dict):
        return None, "凭据文件不是 JSON 对象"
    return parsed, None


def _read_config_project(path: Path) -> str | None:
    """只读 Earth Engine 配置文件里手填 / set_project 保存的 project。"""
    if not path.is_file():
        return None
    data, error = _read_json_object(path)
    if error or data is None:
        return None
    value = data.get("project")
    return value.strip() if isinstance(value, str) and value.strip() else None


def normalize_project_id(value: Any) -> str:
    """规范化并校验用户手填的项目 ID / 项目编号。

    允许直接粘贴 `projects/xxx` 资源前缀；不强制 GCP 的 6–30 位规则，
    因为项目编号（纯数字）和较新的项目 ID 都可能出现，只拦明显的非法输入。
    """
    text = value.strip() if isinstance(value, str) else ""
    if text.startswith("projects/"):
        text = text[len("projects/"):].strip()
    if not text:
        raise ValueError("请填写项目 ID")
    if len(text) > 128:
        raise ValueError("项目 ID 太长了（最多 128 个字符）")
    if any(ch.isspace() for ch in text):
        raise ValueError("项目 ID 不能包含空白字符")
    if not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9._:-]*", text):
        raise ValueError("项目 ID 只能包含字母、数字、连字符、下划线、点和冒号")
    return text


def set_project(project: Any) -> dict[str, Any]:
    """把项目 ID 写入 Earth Engine 配置文件的 project 字段（等价于 earthengine set_project）。

    保留配置文件里已有的其他字段（refresh_token / scopes 等）；若文件存在但
    不是有效 JSON 对象则拒绝覆盖，避免破坏现有令牌。
    """
    value = normalize_project_id(project)
    path = _ee_config_path()
    data: dict[str, Any] = {}
    if path.exists():
        try:
            raw = path.read_text(encoding="utf-8")
        except OSError as exc:
            raise ValueError(f"读不了 Earth Engine 配置文件：{exc.strerror or type(exc).__name__}") from exc
        try:
            loaded = json.loads(raw)
        except json.JSONDecodeError as exc:
            raise ValueError("现有 Earth Engine 配置文件不是有效 JSON，未写入项目 ID") from exc
        if not isinstance(loaded, dict):
            raise ValueError("现有 Earth Engine 配置文件不是 JSON 对象，未写入项目 ID")
        data = loaded
    previous = data.get("project")
    data["project"] = value
    try:
        _write_private_json(path, data)
    except OSError as exc:
        raise ValueError(f"保存项目 ID 失败：{exc.strerror or type(exc).__name__}") from exc
    if previous != value:
        from . import session as gee_session
        gee_session.invalidate("项目 ID 已更新，需要重新初始化 GEE 会话")
    return check_credentials()


def _empty_credentials(
    checked: list[str],
    project: str | None,
    project_source: str | None,
) -> dict[str, Any]:
    return {
        "found": False,
        "status": "missing",
        "source": None,
        "source_label": None,
        "path": None,
        "updated_at": 0,
        "kind": None,
        "project": project,
        "project_source": project_source,
        "client_id_masked": None,
        "client_id_note": None,
        "client_email_masked": None,
        "has_refresh_token": False,
        "has_private_key": False,
        "scope_names": [],
        "error": None,
        "checked_paths": checked,
        "checked_online": False,
    }


def _summarize_credentials(
    source: str,
    label: str,
    path: Path,
    raw: str,
    mtime: float,
    project: str | None,
    project_source: str | None,
) -> dict[str, Any]:
    result: dict[str, Any] = {
        "found": True,
        "status": "unreadable",
        "source": source,
        "source_label": label,
        "path": str(path),
        "updated_at": int(mtime),
        "kind": None,
        "project": project,
        "project_source": project_source,
        "client_id_masked": None,
        "client_id_note": None,
        "client_email_masked": None,
        "has_refresh_token": False,
        "has_private_key": False,
        "scope_names": [],
        "error": None,
        "checked_paths": [],
        "checked_online": False,
    }
    try:
        data = json.loads(raw)
    except json.JSONDecodeError:
        result["error"] = "不是有效的 JSON 文件"
        return result
    if not isinstance(data, dict):
        result["error"] = "凭据文件不是 JSON 对象"
        return result

    kind = data.get("type")
    if not isinstance(kind, str) or not kind.strip():
        if data.get("refresh_token"):
            kind = "authorized_user"
        elif data.get("private_key"):
            kind = "service_account"

    has_refresh = isinstance(data.get("refresh_token"), str) and bool(data.get("refresh_token"))
    has_private = isinstance(data.get("private_key"), str) and bool(data.get("private_key"))
    client_email = data.get("client_email")
    scopes_raw = data.get("scopes")
    scope_names = []
    if isinstance(scopes_raw, list):
        scope_names = [name for name in (_scope_name(item) for item in scopes_raw) if name]

    file_project, file_project_source = _file_project_info(data)
    if file_project:
        project, project_source = file_project, file_project_source

    result.update({
        "kind": kind,
        "project": project,
        "project_source": project_source,
        "client_id_masked": _mask_client_id(data.get("client_id")),
        "client_email_masked": _mask_email(client_email),
        "has_refresh_token": has_refresh,
        "has_private_key": has_private,
        "scope_names": scope_names,
    })
    if source == "earthengine" and not data.get("client_id"):
        result["client_id_note"] = "使用 Earth Engine 默认客户端（凭据文件未记录 client_id）"

    if kind == "service_account":
        if has_private and isinstance(client_email, str) and client_email.strip():
            result["status"] = "ok"
        else:
            result["status"] = "incomplete"
            result["error"] = "服务账号凭证缺少 client_email 或 private_key"
    elif kind in ("external_account", "impersonated_service_account", "gdch_service_account"):
        result["status"] = "ok"
    elif has_refresh:
        result["status"] = "ok"
    else:
        result["status"] = "incomplete"
        result["error"] = "缺少 refresh_token，无法用于用户授权"
    return result


def check_credentials() -> dict[str, Any]:
    """按通用路径查找 GEE 凭据，只做本地读取与结构摘要，不联网刷新令牌。"""
    candidates = _candidate_credential_paths()
    checked = [str(path) for _, _, path in candidates]
    config_path = _ee_config_path()
    config_key = os.path.normcase(os.path.abspath(str(config_path)))
    config_project = _read_config_project(config_path)
    if config_project:
        project, project_source = config_project, "Earth Engine 配置 · project"
    else:
        project, project_source = _env_project_info()

    for source, label, path in candidates:
        try:
            if not path.is_file():
                continue
            raw = path.read_text(encoding="utf-8")
            stat = path.stat()
        except OSError as exc:
            result = _summarize_credentials(
                source, label, path, "", 0, project, project_source)
            result["status"] = "unreadable"
            result["error"] = f"读不了凭据文件：{exc.strerror or type(exc).__name__}"
            result["checked_paths"] = checked
            return result
        candidate_key = os.path.normcase(os.path.abspath(str(path)))
        # 配置文件里只有 project（手动保存的项目或官方 set_project 的结果）时，
        # 不算找到凭据；记住项目 ID 后继续找 ADC / gcloud 等其他通用凭据。
        if candidate_key == config_key:
            try:
                parsed = json.loads(raw)
            except json.JSONDecodeError:
                parsed = None
            if isinstance(parsed, dict) and set(parsed.keys()) <= {"project"}:
                continue
        result = _summarize_credentials(
            source, label, path, raw, stat.st_mtime, project, project_source)
        # 用户在 Earth Engine 配置里手填的项目，优先于 ADC 文件里的 quota_project_id
        if config_project and candidate_key != config_key:
            result["project"] = config_project
            result["project_source"] = "Earth Engine 配置 · project"
        result["checked_paths"] = checked
        return result

    return _empty_credentials(checked, project, project_source)


# ----------------------------------------------------------- 浏览器 OAuth

def _b64url(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode("ascii")


def _open_browser(url: str) -> bool:
    try:
        browser = webbrowser.get()
        name = getattr(browser, "name", "")
        if name in {"elinks", "links", "lynx", "w3m", "www-browser"}:
            return False
        return bool(webbrowser.open_new(url))
    except Exception:  # noqa: BLE001
        return False


def _write_private_json(path: Path, payload: dict[str, Any]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    if path.exists():
        path.unlink()
    data = json.dumps(payload).encode("utf-8")
    fd = os.open(str(path), os.O_WRONLY | os.O_CREAT, 0o600)
    with os.fdopen(fd, "wb") as handle:
        handle.write(data)


def _exchange_code(code: str, verifier: str, redirect_uri: str) -> str:
    form = urllib.parse.urlencode({
        "code": code,
        "client_id": CLIENT_ID,
        "client_secret": CLIENT_SECRET,
        "redirect_uri": redirect_uri,
        "grant_type": "authorization_code",
        "code_verifier": verifier,
    }).encode("utf-8")
    request = urllib.request.Request(
        TOKEN_URI,
        data=form,
        method="POST",
        headers={
            "Content-Type": "application/x-www-form-urlencoded",
            "User-Agent": USER_AGENT,
        },
    )
    proxy_url, _, _ = resolve_proxy()
    try:
        with _opener(proxy_url).open(request, timeout=20) as response:
            body = response.read().decode("utf-8", errors="replace")
    except urllib.error.HTTPError as exc:
        detail = ""
        try:
            raw = exc.read().decode("utf-8", errors="replace")
            parsed = json.loads(raw)
            if isinstance(parsed, dict):
                detail = str(parsed.get("error_description") or parsed.get("error") or "")
        except Exception:  # noqa: BLE001
            detail = ""
        raise RuntimeError(
            "Google 拒绝了令牌请求" + (f"：{detail[:180]}" if detail else f"（HTTP {exc.code}）")
        ) from exc
    except Exception as exc:  # noqa: BLE001
        raise RuntimeError(f"连接 Google 换取令牌失败：{_net_error(exc)}") from exc

    try:
        parsed = json.loads(body)
    except json.JSONDecodeError as exc:
        raise RuntimeError("Google 返回了无法解析的令牌响应") from exc
    token = parsed.get("refresh_token") if isinstance(parsed, dict) else None
    if not isinstance(token, str) or not token:
        raise RuntimeError(
            "Google 没有返回 refresh_token。若之前授权过，请先在 Google 账号里撤销 "
            "Earth Engine Authenticator 的访问权限后重试。"
        )
    return token


class _AuthSession:
    def __init__(self, seq: int, force: bool):
        self.seq = seq
        self.force = force
        self.cancel = threading.Event()
        self.state = "running"
        self.message = "正在启动凭证获取…"
        self.detail: str | None = None
        self.auth_url: str | None = None
        self.started_at = time.time()
        self.finished_at: float | None = None
        self.server: http.server.HTTPServer | None = None

    def snapshot(self) -> dict[str, Any]:
        end = self.finished_at or time.time()
        return {
            "state": self.state,
            "message": self.message,
            "detail": self.detail,
            "auth_url": self.auth_url,
            "started_at": int(self.started_at),
            "elapsed_ms": max(0, int((end - self.started_at) * 1000)),
            "force": self.force,
        }


_AUTH_LOCK = threading.Lock()
_AUTH_SEQ = 0
_AUTH_SESSION: _AuthSession | None = None


def _idle_snapshot() -> dict[str, Any]:
    return {
        "state": "idle",
        "message": "",
        "detail": None,
        "auth_url": None,
        "started_at": None,
        "elapsed_ms": 0,
        "force": False,
    }


def _update_session(session: _AuthSession, *, state: str | None = None,
                    message: str | None = None, detail: Any = ...,
                    auth_url: str | None = None) -> None:
    with _AUTH_LOCK:
        if _AUTH_SESSION is not session:
            return
        if session.cancel.is_set() and state not in (None, "cancelled"):
            return
        if state is not None:
            session.state = state
            if state in ("done", "error", "cancelled"):
                session.finished_at = time.time()
        if message is not None:
            session.message = message
        if detail is not ...:
            session.detail = detail
        if auth_url is not None:
            session.auth_url = auth_url


def _callback_page(title: str, message: str) -> bytes:
    html = f"""<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><title>{title}</title>
<style>
body{{margin:0;min-height:100vh;display:grid;place-items:center;background:#1b1f27;color:#d8dde6;
font:15px/1.7 "Segoe UI","Microsoft YaHei",sans-serif}}
main{{max-width:520px;padding:28px 32px;border:1px solid #38404d;border-radius:6px;background:#242a34}}
h1{{margin:0 0 10px;font-size:20px}}p{{margin:0;color:#aeb8c7}}
</style></head><body><main><h1>{title}</h1><p>{message}</p></main></body></html>"""
    return html.encode("utf-8")


def _run_auth(session: _AuthSession) -> None:
    server: http.server.HTTPServer | None = None
    try:
        code_holder: dict[str, str] = {}
        callback = threading.Event()

        class Handler(http.server.BaseHTTPRequestHandler):
            def _reply(self, status: int, title: str, message: str) -> None:
                body = _callback_page(title, message)
                self.send_response(status)
                self.send_header("Content-Type", "text/html; charset=utf-8")
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)

            def do_GET(self) -> None:  # noqa: N802
                parsed = urllib.parse.urlsplit(self.path)
                if parsed.path == "/favicon.ico":
                    self.send_response(204)
                    self.end_headers()
                    return
                query = urllib.parse.parse_qs(parsed.query)
                if "error" in query:
                    code_holder["error"] = query.get("error", ["authorization_failed"])[0]
                    code_holder["error_description"] = query.get("error_description", [""])[0]
                    self._reply(400, "授权未完成", "Google 返回了错误，可以关闭此页面回到 recgis 重试。")
                    callback.set()
                    return
                if "code" in query and query["code"]:
                    code_holder["code"] = query["code"][0]
                    self._reply(200, "授权成功", "已收到 Google Earth Engine 授权，请关闭此页面回到 recgis。")
                    callback.set()
                    return
                self._reply(404, "Not Found", "这里没有可处理的授权回调。")

            def log_message(self, *_: Any) -> None:
                pass

        server = http.server.ThreadingHTTPServer(("localhost", 0), Handler)
        server.daemon_threads = True
        with _AUTH_LOCK:
            session.server = server
        port = server.server_address[1]
        redirect_uri = f"http://localhost:{port}"
        threading.Thread(
            target=server.serve_forever,
            kwargs={"poll_interval": 0.1},
            name="recgis-gee-auth-server",
            daemon=True,
        ).start()

        verifier = _b64url(os.urandom(32))
        challenge = _b64url(hashlib.sha256(verifier.encode("ascii")).digest())
        auth_url = AUTH_URI + "?" + urllib.parse.urlencode({
            "client_id": CLIENT_ID,
            "scope": " ".join(SCOPES),
            "redirect_uri": redirect_uri,
            "response_type": "code",
            "code_challenge": challenge,
            "code_challenge_method": "S256",
        })
        _update_session(session, auth_url=auth_url, message="正在打开浏览器授权页面…")
        opened = _open_browser(auth_url)
        _update_session(
            session,
            message="请在浏览器中完成 Google 账号授权，授权成功后会自动保存凭证。",
            detail=None if opened else "未能自动打开浏览器，请点击「打开授权页面」。",
        )

        deadline = time.monotonic() + AUTH_TIMEOUT
        while not callback.wait(0.2):
            if session.cancel.is_set():
                return
            if time.monotonic() >= deadline:
                _update_session(
                    session, state="error", message="授权超时",
                    detail=f"浏览器授权在 {int(AUTH_TIMEOUT // 60)} 分钟内未完成，请重试。",
                )
                return
        if session.cancel.is_set():
            return
        if code_holder.get("error"):
            detail = code_holder.get("error_description") or code_holder["error"]
            _update_session(session, state="error", message="Google 授权未完成", detail=detail[:240])
            return

        _update_session(session, message="已收到授权回调，正在换取凭证…")
        token = _exchange_code(code_holder["code"], verifier, redirect_uri)
        if session.cancel.is_set():
            return
        target = _ee_config_path()
        payload: dict[str, Any] = {
            "redirect_uri": redirect_uri,
            "refresh_token": token,
            "scopes": SCOPES,
        }
        # 授权前手填过项目 ID（或旧 credential 里原本有 project）时保留，别让授权覆盖掉
        existing_project = _read_config_project(target)
        if existing_project:
            payload["project"] = existing_project
        _write_private_json(target, payload)
        from . import session as gee_session
        gee_session.invalidate("GEE 凭据已更新，需要重新初始化 GEE 会话")
        _update_session(session, state="done", message="凭证获取成功，已保存到本机。", detail=None)
    except Exception as exc:  # noqa: BLE001
        if not session.cancel.is_set():
            detail = "".join(str(exc).splitlines()).strip()[:300] or type(exc).__name__
            _update_session(session, state="error", message="凭证获取失败", detail=detail)
    finally:
        if server is not None:
            try:
                server.shutdown()
                server.server_close()
            except Exception:  # noqa: BLE001
                pass
            with _AUTH_LOCK:
                if _AUTH_SESSION is session:
                    session.server = None


def start_auth(force: bool = False) -> dict[str, Any]:
    global _AUTH_SEQ, _AUTH_SESSION
    with _AUTH_LOCK:
        if _AUTH_SESSION is not None and _AUTH_SESSION.state == "running":
            return _AUTH_SESSION.snapshot()
        _AUTH_SEQ += 1
        session = _AuthSession(_AUTH_SEQ, force)
        _AUTH_SESSION = session
        threading.Thread(
            target=_run_auth,
            args=(session,),
            name=f"recgis-gee-auth-{session.seq}",
            daemon=True,
        ).start()
        return session.snapshot()


def auth_status() -> dict[str, Any]:
    with _AUTH_LOCK:
        if _AUTH_SESSION is None:
            return _idle_snapshot()
        return _AUTH_SESSION.snapshot()


def cancel_auth() -> dict[str, Any]:
    with _AUTH_LOCK:
        session = _AUTH_SESSION
        if session is None:
            return _idle_snapshot()
        if session.state == "running":
            session.cancel.set()
            session.state = "cancelled"
            session.message = "已取消凭证获取"
            session.detail = None
            session.finished_at = time.time()
        return session.snapshot()


def _shutdown_auth() -> None:
    with _AUTH_LOCK:
        session = _AUTH_SESSION
        server = session.server if session is not None else None
        if session is not None and session.state == "running":
            session.cancel.set()
            session.state = "cancelled"
            session.finished_at = time.time()
    if server is not None:
        try:
            server.shutdown()
            server.server_close()
        except Exception:  # noqa: BLE001
            pass


atexit.register(_shutdown_auth)