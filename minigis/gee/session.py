"""GEE 运行会话：延迟导入 ee 并执行 ee.Initialize(project=...)。

设计约束：
- 主服务启动、开始页凭据检查都不 import ee；只有用户手动点「初始化 GEE 会话」
  才在后台线程里延迟导入 ee，避免 GEE 重依赖拖慢普通 GIS 使用；
- 初始化成功后 ee 的会话保留在当前后端进程内，后续 GEE 工具必须通过
  require_ee() 取用，未初始化时直接报错；
- 项目 ID 或授权凭据更新时调用 invalidate()，让旧会话失效、等用户重新初始化；
- 仅这里延迟导入，且不把 ee 写进任何模块级 import。
"""
from __future__ import annotations

import contextlib
import importlib.metadata
import os
import re
import threading
import time
from typing import Any, Iterator

from . import credentials as credentials_mod


class GeeSessionError(ValueError):
    """GEE 会话前置条件不满足（无凭据 / 无项目 / 尚未初始化）。"""


_LOCK = threading.Lock()
_EE: Any = None
_JOB_SEQ = 0
_STATE: dict[str, Any] = {
    "state": "idle",  # idle | initializing | ready | error
    "message": "",
    "detail": None,
    "project": None,
    "started_at": None,
    "finished_at": None,
    "initialized_at": None,
    "ee_version": None,
}


def _import_ee() -> Any:
    """延迟导入 ee。

    conda 环境里有 500+ 个 dist-info 时，google.api_core 导入期会调用
    importlib.metadata.packages_distributions() 逐个 stat 所有包的文件清单，
    冷启动能卡两分钟以上。它这里只用于拼 Python 版本警告里的包名，临时返回
    空映射即可，完成后立刻还原原函数。
    """
    original = importlib.metadata.packages_distributions

    def _quick_packages_distributions() -> dict[str, list[str]]:
        return {}

    importlib.metadata.packages_distributions = _quick_packages_distributions
    try:
        import ee  # noqa: PLC0415  # 延迟导入：只有手动初始化会话时才加载
    finally:
        importlib.metadata.packages_distributions = original
    return ee


@contextlib.contextmanager
def _temporary_proxy_env(proxy_url: str | None) -> Iterator[None]:
    """初始化期间让 google.auth 内部的临时 requests 也走同一条代理。

    ee 的 Cloud API 请求后续会使用我们配置好的 requests.Session；但
    ee.Initialize 校验持久化凭证时 google.auth 会临时新建一个 requests 请求，
    只认环境变量，不读 Windows 系统代理。这里只在初始化期间临时补上标准代理
    环境变量，结束后恢复，不把整台服务的网络都改道。
    """
    if not proxy_url:
        yield
        return
    keys = ("HTTP_PROXY", "HTTPS_PROXY", "http_proxy", "https_proxy")
    previous = {key: os.environ.get(key) for key in keys}
    for key in keys:
        os.environ[key] = proxy_url
    try:
        yield
    finally:
        for key, value in previous.items():
            if value is None:
                os.environ.pop(key, None)
            else:
                os.environ[key] = value


def _configure_ee_transport(ee: Any) -> None:
    """给 ee 的 requests.Session 固定代理，不依赖 requests 的环境变量探测。"""
    import requests  # noqa: PLC0415

    from ee import data as ee_data  # noqa: PLC0415

    proxy_url, _, _ = credentials_mod.resolve_proxy()
    session = requests.Session()
    session.trust_env = False
    if proxy_url:
        session.proxies.update({"http": proxy_url, "https": proxy_url})
    ee_data._get_state().requests_session = session


def initialize_ee(project: str) -> tuple[Any, str | None]:
    """延迟导入 ee 并执行 `ee.Initialize(project=...)`，返回 (ee 模块, 版本号)。

    成功后 ee 的全局会话留在当前进程内；失败时异常向上抛给调用方。
    """
    normalized = credentials_mod.normalize_project_id(project)
    ee = _import_ee()
    _configure_ee_transport(ee)
    proxy_url, _, _ = credentials_mod.resolve_proxy()
    with _temporary_proxy_env(proxy_url):
        ee.Initialize(project=normalized)
    version = getattr(ee, "__version__", None)
    return ee, str(version) if version else None


def _clean_detail(exc: BaseException) -> str:
    text = " ".join(str(exc).split()) or type(exc).__name__
    # 异常文本里万一带出令牌值，统一遮蔽
    text = re.sub(r"(?i)(access_token|refresh_token|authorization)\s*[=:]\s*\S+",
                  r"\1=***", text)
    return text[:600]


def _snapshot_locked() -> dict[str, Any]:
    started = _STATE["started_at"]
    finished = _STATE["finished_at"]
    elapsed = 0
    if started is not None:
        end = finished if finished is not None else time.time()
        elapsed = max(0, int((end - started) * 1000))
    return {
        "state": _STATE["state"],
        "message": _STATE["message"],
        "detail": _STATE["detail"],
        "project": _STATE["project"],
        "started_at": int(started) if started is not None else None,
        "elapsed_ms": elapsed,
        "initialized_at": _STATE["initialized_at"],
        "ee_version": _STATE["ee_version"],
        "has_session": _EE is not None,
    }


def snapshot() -> dict[str, Any]:
    with _LOCK:
        return _snapshot_locked()


def get_ee() -> Any | None:
    """已初始化时返回 ee 模块；未初始化返回 None（不抛异常）。"""
    with _LOCK:
        if _STATE["state"] == "ready" and _EE is not None:
            return _EE
        return None


def require_ee() -> Any:
    """工具调用入口：必须已初始化，否则抛 GeeSessionError。"""
    with _LOCK:
        if _STATE["state"] == "ready" and _EE is not None:
            return _EE
        state = _STATE["state"]
        if state == "initializing":
            raise GeeSessionError("GEE 会话正在初始化，请稍候再使用 GEE 工具。")
        if state == "error":
            detail = _STATE["detail"] or "未知错误"
            raise GeeSessionError(f"GEE 会话初始化失败：{detail}")
    raise GeeSessionError("GEE 会话尚未初始化，请先在「GEE 凭证」页初始化会话。")


def _resolve_project() -> str:
    cred = credentials_mod.check_credentials()
    if cred.get("status") != "ok":
        raise GeeSessionError("还没有找到可用的 GEE 凭据，请先完成凭证获取。")
    project = cred.get("project")
    if not project:
        raise GeeSessionError("还没有设置 GEE 项目 ID，请先在「项目」里填写并保存。")
    return credentials_mod.normalize_project_id(project)


def _run_initialize(seq: int, project: str) -> None:
    global _EE
    try:
        ee, version = initialize_ee(project)
    except Exception as exc:  # noqa: BLE001
        with _LOCK:
            if _STATE["job_seq"] != seq:
                return
            _EE = None
            _STATE.update(
                state="error",
                message="GEE 会话初始化失败",
                detail=_clean_detail(exc),
                finished_at=time.time(),
            )
        return
    with _LOCK:
        if _STATE["job_seq"] != seq:
            return
        _EE = ee
        _STATE.update(
            state="ready",
            message="GEE 会话已初始化",
            detail=None,
            finished_at=time.time(),
            initialized_at=int(time.time()),
            ee_version=version,
        )


def start_initialize(force: bool = False) -> dict[str, Any]:
    """手动启动异步初始化。已在初始化中直接返回当前状态；已就绪且非 force 不重复。"""
    global _JOB_SEQ, _STATE, _EE
    project = _resolve_project()
    with _LOCK:
        if _STATE["state"] == "initializing":
            return _snapshot_locked()
        if _STATE["state"] == "ready" and not force:
            return _snapshot_locked()
        _JOB_SEQ += 1
        seq = _JOB_SEQ
        _EE = None
        _STATE = {
            "state": "initializing",
            "message": "正在后台延迟导入 ee 并初始化 GEE 会话…",
            "detail": None,
            "project": project,
            "started_at": time.time(),
            "finished_at": None,
            "initialized_at": None,
            "ee_version": None,
            "job_seq": seq,
        }
        threading.Thread(
            target=_run_initialize,
            args=(seq, project),
            name=f"recgis-gee-init-{seq}",
            daemon=True,
        ).start()
        return _snapshot_locked()


def invalidate(reason: str = "凭据或项目已更新，需要重新初始化 GEE 会话") -> dict[str, Any]:
    """凭据或项目变化时丢弃旧会话；进行中的旧初始化结果也会被忽略。"""
    global _JOB_SEQ, _STATE, _EE
    with _LOCK:
        was_active = _STATE["state"] != "idle"
        _JOB_SEQ += 1
        _EE = None
        _STATE = {
            "state": "idle",
            "message": reason if was_active else "",
            "detail": None,
            "project": None,
            "started_at": None,
            "finished_at": None,
            "initialized_at": None,
            "ee_version": None,
            "job_seq": _JOB_SEQ,
        }
        return _snapshot_locked()