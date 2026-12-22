"""GEE 凭证入口：网络检查、凭据发现与浏览器授权。"""
from __future__ import annotations

from typing import Any

from fastapi import APIRouter, Body, HTTPException

from minigis.gee import credentials as gee
from minigis.gee import session as gee_session

router = APIRouter()


@router.get("/api/gee/connectivity")
def api_gee_connectivity() -> dict[str, Any]:
    """检查 Google Earth Engine 端点连通性（会走标准代理环境变量或 Windows 系统代理）。"""
    return gee.check_connectivity()


@router.get("/api/gee/credentials")
def api_gee_credentials() -> dict[str, Any]:
    """按通用路径查找 GEE 凭据，只返回遮蔽后的摘要。"""
    return gee.check_credentials()


@router.get("/api/gee/auth")
def api_gee_auth_status() -> dict[str, Any]:
    return gee.auth_status()


@router.post("/api/gee/project")
def api_gee_set_project(body: dict[str, Any] = Body(...)) -> dict[str, Any]:
    """手动保存 GEE 项目 ID（写入 Earth Engine 配置文件的 project 字段）。"""
    try:
        return gee.set_project(body.get("project"))
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@router.post("/api/gee/auth/start")
def api_gee_auth_start(body: dict[str, Any] | None = Body(default=None)) -> dict[str, Any]:
    force = bool((body or {}).get("force"))
    return gee.start_auth(force=force)


@router.post("/api/gee/auth/cancel")
def api_gee_auth_cancel() -> dict[str, Any]:
    return gee.cancel_auth()


@router.get("/api/gee/session")
def api_gee_session_status() -> dict[str, Any]:
    """当前进程里保留的 GEE 会话状态（未初始化 / 初始化中 / 已就绪 / 失败）。"""
    return gee_session.snapshot()


@router.post("/api/gee/session/init")
def api_gee_session_init(body: dict[str, Any] | None = Body(default=None)) -> dict[str, Any]:
    """手动异步初始化 GEE 会话：延迟导入 ee 并执行 ee.Initialize(project=...)。"""
    force = bool((body or {}).get("force"))
    try:
        return gee_session.start_initialize(force=force)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc