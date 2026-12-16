"""静态页与健康检查：首页、地图页、分享页、构建产物。"""
from __future__ import annotations

from typing import Any

from fastapi import APIRouter, HTTPException
from fastapi.responses import FileResponse

from . import state
from .common import DEMO, DIST, TITILER

router = APIRouter()


@router.get("/healthz")
def healthz() -> dict[str, Any]:
    return {"ok": True, "titiler": TITILER, "demo": str(DEMO),
            "roots": [r.as_posix() for r in state.CATALOG.roots]}


@router.get("/")
def index() -> FileResponse:
    """`/` 是**开始页**，不是工作台：先选一张图（或看一个服务），再进地图页。

    工作台从 `/map/{id}` 进——一张图一个地址，刷新、回退、贴给别人都用得上。
    两页是同一份产物里的两个入口（start.html / index.html），服务端只做转发。
    """
    return _page("start.html", "开始页")


@router.get("/map")
@router.get("/map/{mid}")
def map_page(mid: str | None = None) -> FileResponse:
    """工作台：`/map/{id}`。id 由前端自己从 pathname 里取，服务端不注入。"""
    return _page("index.html", "工作台")


@router.get("/icon.png")
def icon() -> FileResponse:
    """网页 favicon 与开始页/工作台品牌图标。"""
    target = DIST / "icon.png"
    if not target.is_file():
        raise HTTPException(404, "unknown asset")
    return FileResponse(target, media_type="image/png")


@router.get("/assets/{name}")
def asset(name: str) -> FileResponse:
    """Vite 产物的静态托管。名字里不许有路径分隔符，杜绝 ../ 穿越。"""
    if not name or "/" in name or "\\" in name:
        raise HTTPException(404, "unknown asset")
    target = DIST / "assets" / name
    if not target.is_file():
        raise HTTPException(404, "unknown asset")
    return FileResponse(target)


@router.get("/cesium/{path:path}")
def cesium_asset(path: str) -> FileResponse:
    """Cesium 预构建包（构建时由 Vite 插件原样拷进 dist/cesium）。

    Workers / Assets / Widgets 都走这个目录；仍用 resolve().relative_to 挡住 ../。
    """
    root = (DIST / "cesium").resolve()
    target = (root / path).resolve()
    try:
        target.relative_to(root)
    except ValueError:
        raise HTTPException(404, "unknown asset")
    if not target.is_file():
        raise HTTPException(404, "unknown asset")
    media_type = "application/wasm" if target.suffix.lower() == ".wasm" else None
    return FileResponse(target, media_type=media_type)


def _page(name: str, what: str) -> FileResponse:
    built = DIST / name
    if not built.exists():
        raise HTTPException(500, f"缺{what}产物：先 `pnpm -C frontend build`（期望 {built}）")
    return FileResponse(built, media_type="text/html")


@router.get("/s/{token}")
def share_page(token: str) -> FileResponse:
    """只读页的正式入口：/s/<token> 出的还是 share.html。

    前端从 pathname 里自己取 token（见 src/share/main.tsx），服务端不往 HTML 里注东西——
    一份产物、一个入口，链接长短不随 token 变。
    """
    return _share_html()


@router.get("/share.html")
def share_page_plain() -> FileResponse:
    """直通：手敲 share.html?token=... 也能看（排查用，不是对外入口）"""
    return _share_html()


def _share_html() -> FileResponse:
    built = DIST / "share.html"
    if not built.exists():
        raise HTTPException(500, f"缺分享页产物：先 `pnpm -C frontend build`（期望 {built}）")
    return FileResponse(built, media_type="text/html")
