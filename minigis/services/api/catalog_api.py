"""catalog 与服务：目录树/挂载/检查/转换/删除、镶嵌、服务发布与修改。"""
from __future__ import annotations

import os
import string
from pathlib import Path
from typing import Any

from fastapi import APIRouter, Body, HTTPException

from minigis.catalog import UNSET
from . import state
from .common import (
    BROWSE_LIMIT, HIDDEN_DIRS,
    _auto, _bands_ok, _catalog_failure, _mosaic_first, _need_path,
    _need_publishable, _need_service,
)

router = APIRouter()


@router.get("/api/catalog")
def api_catalog() -> dict[str, Any]:
    """面板启动先打这一枪：有哪些根、各有多少资源。"""
    return {"roots": [r.as_posix() for r in state.CATALOG.roots],
            "counts": state.CATALOG.view().counts}


@router.get("/api/catalog/browse")
def api_catalog_browse(path: str | None = None, files: bool = False) -> dict[str, Any]:
    """目录树。选文件夹和选文件共用这一条。

    没给 path 就是"此电脑"：Windows 列盘符，其它系统列 `/`。
    给了 path 必须存在且是目录。`files=false` 只列子目录（选文件夹），
    `files=true` 把白名单里的栅格/矢量也列出来（选数据集）——判据仍是
    Rule.kind_of 那一条，不在这里另立一套后缀表。
    """
    roots = [r.as_posix() for r in state.CATALOG.roots]

    if not path:
        if os.name == "nt":
            entries = [{"name": f"{ch}:", "path": f"{ch}:/", "type": "dir", "mounted": False}
                       for ch in string.ascii_uppercase if Path(f"{ch}:\\").exists()]
        else:
            entries = [{"name": "/", "path": "/", "type": "dir", "mounted": False}]
        return {"path": None, "parent": None, "entries": entries, "roots": roots,
                "files": 0, "truncated": False}

    target = Path(path).expanduser()
    if not target.exists():
        raise HTTPException(404, f"目录不存在：{target}")
    if not target.is_dir():
        raise HTTPException(400, f"不是目录：{target}")

    entries: list[dict[str, Any]] = []
    data: list[dict[str, Any]] = []
    file_count = 0
    truncated = False
    try:
        for child in sorted(target.iterdir(), key=lambda item: item.name.lower()):
            if child.is_dir():
                if child.name.startswith(".") or child.name.lower() in HIDDEN_DIRS:
                    continue
                if len(entries) >= BROWSE_LIMIT:
                    truncated = True
                    continue
                entries.append({"name": child.name, "path": child.as_posix(),
                                "type": "dir", "mounted": child.as_posix() in roots})
            elif child.is_file():
                file_count += 1
                kind = state.CATALOG.RULE.kind_of(child.name) if files else None
                if kind is not None and len(data) < BROWSE_LIMIT:
                    data.append({"name": child.name, "path": child.as_posix(),
                                 "type": "file", "kind": kind,
                                 "size": child.stat().st_size})
    except PermissionError as exc:
        raise HTTPException(403, f"没有权限读这个目录：{target}（{exc.strerror}）") from exc

    parent = target.parent.as_posix()
    if parent == target.as_posix():
        parent = None
    return {"path": target.as_posix(), "parent": parent,
            "entries": entries + data,
            "roots": roots, "files": file_count, "truncated": truncated}


@router.get("/api/catalog/view")
def api_catalog_view(root: str | None = None) -> dict[str, Any]:
    try:
        return state.CATALOG.view(root).to_dict()
    except Exception as exc:                       # noqa: BLE001 — 统一映射，见 _catalog_failure
        raise _catalog_failure(exc) from exc


@router.post("/api/catalog/mount")
def api_catalog_mount(body: dict[str, Any] = Body(...)) -> dict[str, Any]:
    try:
        state.CATALOG.mount(_need_path(body))
    except Exception as exc:                       # noqa: BLE001
        raise _catalog_failure(exc) from exc
    return {"roots": [r.as_posix() for r in state.CATALOG.roots]}


@router.post("/api/catalog/unmount")
def api_catalog_unmount(body: dict[str, Any] = Body(...)) -> dict[str, Any]:
    try:
        state.CATALOG.unmount(_need_path(body))
    except Exception as exc:                       # noqa: BLE001
        raise _catalog_failure(exc) from exc
    return {"roots": [r.as_posix() for r in state.CATALOG.roots]}


@router.post("/api/catalog/inspect")
def api_catalog_inspect(body: dict[str, Any] = Body(...)) -> dict[str, Any]:
    path = _need_path(body)
    kind = state.CATALOG.RULE.kind_of(Path(path).name)
    if kind == "vector":
        raise HTTPException(400, "矢量不走 inspect（概览那套只对栅格有意义），看 /api/vector/state")
    if kind == "table":
        raise HTTPException(400, "表不走 inspect（没有概览这回事），看 /api/table/state")
    try:
        return state.CATALOG.inspect(path).to_dict()
    except Exception as exc:                       # noqa: BLE001
        raise _catalog_failure(exc) from exc


@router.post("/api/catalog/convert")
def api_catalog_convert(body: dict[str, Any] = Body(...)) -> dict[str, Any]:
    """生成概览 / 转 COG。可能真要跑几秒（9MB 双线性也就 5s），所以是同步 def，让 FastAPI 丢线程池。"""
    factors = body.get("factors")
    if factors is not None:
        if not isinstance(factors, list) or not all(isinstance(f, int) for f in factors):
            raise HTTPException(422, "factors 必须是整数数组，如 [2, 4, 8]")
        factors = tuple(factors)
    resampling = body.get("resampling")
    if resampling is not None and not isinstance(resampling, str):
        raise HTTPException(422, "resampling 必须是字符串")
    dest = body.get("dest")
    if dest is not None and not isinstance(dest, str):
        raise HTTPException(422, "dest 必须是字符串")
    try:
        result = state.CATALOG.convert(_need_path(body), mode=body.get("mode", "auto"),
                                 factors=factors, resampling=resampling,
                                 dest=dest, overwrite=bool(body.get("overwrite", False)))
    except Exception as exc:                       # noqa: BLE001
        raise _catalog_failure(exc) from exc
    return result.to_dict()


@router.post("/api/catalog/cog")
def api_catalog_cog(body: dict[str, Any] = Body(...)) -> dict[str, Any]:
    """开始页「打开」发布前的原地转 COG：异步跑，前端轮询 /api/tools/jobs/{id} 看进度。"""
    from minigis import tools

    path = _need_path(body)
    tool = tools.INPLACE_COG
    form = {"source": path}
    check = tool.check(form)
    if not check.ok:
        raise HTTPException(422, check.errors[0].message)
    return {"job": tools.JOBS.submit(tool, tool.params.from_form(form))}


@router.post("/api/catalog/delete")
def api_catalog_delete(body: dict[str, Any] = Body(...)) -> dict[str, Any]:
    path = _need_path(body)
    try:
        result = state.CATALOG.delete(path, keep_sidecars=bool(body.get("keep_sidecars", False)))
    except Exception as exc:                       # noqa: BLE001
        raise _catalog_failure(exc) from exc
    # 真源没了，指向它的服务就是失效的；走前端的删除顺手级联清掉
    return result.to_dict() | {"services_removed": state.SERVICES.delete_by_path(path)}


@router.post("/api/mosaic")
def api_mosaic(body: dict[str, Any] = Body(...)) -> dict[str, Any]:
    """镶嵌：一组 COG -> 一份 .mosjson，并当场发布成服务（服务是入图的唯一入口）。

    产物不是像素，是"哪个瓦片找哪几个文件"的索引；渲染参数从第一块继承
    （源文件的波段数在 build 里已经校验过一致），所以发布后它就是一份栅格服务。
    """
    from minigis.catalog import mosaic as mosaic_index

    paths = body.get("paths")
    if not isinstance(paths, list) or not all(isinstance(p, str) and p.strip() for p in paths):
        raise HTTPException(422, "paths 必须是文件路径数组（至少两个 COG）")
    dest = body.get("dest")
    if dest is not None and not isinstance(dest, str):
        raise HTTPException(422, "dest 必须是字符串")
    try:
        made = mosaic_index.build(paths, dest=dest or None,
                                  overwrite=bool(body.get("overwrite", False)))
    except mosaic_index.MosaicError as exc:
        raise HTTPException(422, str(exc)) from exc

    first = made.sources[0].as_posix()
    service = state.SERVICES.create(path=made.path, kind="mosaic",
                              render_raw=_auto(first).to_config(),
                              name=body.get("name") or made.path.stem)
    return {"mosaic": made.to_dict(), "service": service.to_dict()}



@router.get("/api/services")
def api_services(path: str | None = None) -> dict[str, Any]:
    """服务列表。stale=True 表示真源已经不在了（服务还留着，点开才 404）。

    旧版 GEE 服务没有 layers[].bounds：会话已就绪时顺手补算并写回，
    后续前端取景就贴各输出影像自身范围。
    """
    items = state.SERVICES.all()
    if path:
        target = Path(path).expanduser()
        items = [s for s in items if s.path is not None and s.path == target]
    items = [_backfill_gee_bounds(service) for service in items]
    return {"services": [s.to_dict() for s in items],
            "home": state.SERVICES.path.parent.as_posix()}


def _backfill_gee_bounds(service):
    if service.source != "gee" or not isinstance(service.gee, dict):
        return service
    if service.kind == "vector":
        return service  # 矢量资产的范围发布时已从快照算好，不重新走影像算子链
    from minigis.gee import service_runtime as gee_runtime  # noqa: PLC0415
    from minigis.gee import session as gee_session  # noqa: PLC0415
    if gee_session.get_ee() is None or not gee_runtime.layers_missing_bounds(service.gee):
        return service
    try:
        bounds = gee_runtime.resolve_layer_bounds(service.gee)
        return state.SERVICES.update_gee_layer_bounds(service.id, bounds) or service
    except Exception:  # noqa: BLE001
        return service


@router.post("/api/services")
def api_service_create(body: dict[str, Any] = Body(...)) -> dict[str, Any]:
    path = body.get("path")
    url = body.get("url")
    has_path = isinstance(path, str) and path.strip()
    has_url = isinstance(url, str) and url.strip()
    if not has_path and not has_url:
        raise HTTPException(422, "path 或 url 必填：前者从目录发布，后者粘 XYZ 模板")
    if has_path:
        kind = _need_publishable(path)
        if kind == "raster":
            render_raw = body.get("render")
            _bands_ok(Path(path).expanduser(), render_raw)
            # 服务的渲染必须是**具体值**，不能是"到时候再说"：没给就现在算推荐档存下来。
            # 否则 render=None 会让 mode/rev/图例三处都变成"看情况"，服务就不再是自洽的身份。
            if not render_raw:
                render_raw = _auto(str(Path(path).expanduser())).to_config()
        elif kind == "mosaic":
            first, _count = _mosaic_first(Path(path).expanduser())
            render_raw = body.get("render")
            if render_raw:
                _bands_ok(first, render_raw)
            else:
                render_raw = _auto(str(first)).to_config()
        elif kind == "table":
            if body.get("render"):
                raise HTTPException(422, "表服务没有渲染参数（表格不上地图，只当属性表与图表的源）")
            render_raw = None
        elif kind == "terrain":
            if body.get("render"):
                raise HTTPException(422, "地形服务没有渲染参数（只用于三维地形）")
            render_raw = None
        elif body.get("render"):
            raise HTTPException(422, "矢量服务没有栅格渲染参数（点/线的符号样式走 vector_style）")
        else:
            render_raw = body.get("render")
    else:
        render_raw = body.get("render")
    service = state.SERVICES.create(path=path if has_path else None,
                              url=url if has_url else None,
                              render_raw=render_raw,
                              kind=kind if has_path else None,
                              name=(body.get("name") or None))
    return service.to_dict()


@router.patch("/api/services/{sid}")
def api_service_update(sid: str, body: dict[str, Any] = Body(...)) -> dict[str, Any]:
    service = _need_service(sid)
    render_raw = UNSET
    if "render" in body and service.source == "external":
        raise HTTPException(422, "外部服务没有渲染参数可改（URL 就是它的全部事实）")
    if "render" in body and service.source == "local":
        if service.kind not in ("raster", "mosaic"):
            raise HTTPException(422, "这个服务没有栅格渲染参数（矢量符号样式走 vector_style）")
        raw = body.get("render")
        if raw is None:
            # 传 null = 回到推荐档：也是当场算成具体值，不存"回头看"的空档
            if service.path is None:
                raise HTTPException(422, "这个服务没有真源，算不出推荐渲染")
            source = _mosaic_first(service.path)[0] if service.kind == "mosaic" else service.path
            raw = _auto(str(source)).to_config()
        source = _mosaic_first(service.path)[0] if (service.kind == "mosaic" and service.path) else service.path
        if source is not None:
            _bands_ok(source, raw)
        render_raw = raw
    vector_style_raw = UNSET
    if "vector_style" in body:
        if service.kind != "vector":
            raise HTTPException(422, "只有矢量服务能保存符号化样式（点 / 线 / 面）")
        vector_style_raw = body.get("vector_style")
    try:
        changed = state.SERVICES.update(
            sid,
            render_raw=render_raw,
            name=body["name"] if "name" in body else UNSET,
            legend_raw=body["legend"] if "legend" in body else UNSET,
            vector_style_raw=vector_style_raw,
        )
    except KeyError:
        raise HTTPException(404, "服务不存在（可能已被删除）") from None
    return changed.to_dict()


@router.delete("/api/services/{sid}")
def api_service_delete(sid: str) -> dict[str, Any]:
    if not state.SERVICES.delete(sid):
        raise HTTPException(404, "服务不存在（可能已被删除）")
    return {"deleted": True, "id": sid}


