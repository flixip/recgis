"""GEE 凭证入口：网络检查、凭据发现与浏览器授权。"""
from __future__ import annotations

import copy
from pathlib import Path
from typing import Any

from fastapi import APIRouter, Body, HTTPException

from minigis.catalog.publish import ServiceError
from minigis.catalog.vector import VECTOR_MAX
from minigis.gee import assets as gee_assets
from minigis.gee import credentials as gee
from minigis.gee import dataset_index
from minigis.gee import download as gee_download
from minigis.gee import operators as gee_operators
from minigis.gee import service_runtime as gee_runtime
from minigis.gee import session as gee_session
from . import state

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


@router.get("/api/gee/dataset-index")
def api_gee_dataset_index_status() -> dict[str, Any]:
    """本地 GEE 数据集索引状态（自动检查是否存在，不联网）。"""
    return dataset_index.snapshot()


@router.post("/api/gee/dataset-index/download")
def api_gee_dataset_index_download() -> dict[str, Any]:
    """手动下载 / 更新 GEE 数据集索引（后台线程执行，状态靠 GET 轮询）。"""
    return dataset_index.start_download()


@router.get("/api/gee/dataset-index/search")
def api_gee_dataset_index_search(q: str = "", limit: int = 20,
                                 type: str | None = None) -> dict[str, Any]:
    """在本地 GEE 数据集索引里做离线相关性检索。"""
    try:
        return dataset_index.search(q, limit=limit, dataset_type=type)
    except dataset_index.DatasetIndexMissingError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


# ------------------------------------------------------------ GEE 只读影像服务

def _enrich_geometries(operators: Any) -> Any:
    """把算子里的 vector_service_id 冻结成几何快照。

    优先用请求里已经带的 geometry（测试/脚本可以直接传 GeoJSON）；否则按服务 id
    读当前矢量服务的要素并转成 GeoJSON。这样服务配置不依赖工作台会话，也不要求
    前端把整份矢量塞进请求体。
    """
    if not isinstance(operators, list):
        return operators
    out: list[Any] = []
    for raw in operators:
        if not isinstance(raw, dict):
            out.append(raw)
            continue
        name = raw.get("name")
        params = raw.get("params")
        if not isinstance(params, dict):
            out.append(raw)
            continue
        geometry = params.get("geometry")
        has_geometry = isinstance(geometry, dict)
        needs_vector = name == "filterBounds" or (
            name == "clip" and params.get("mode") != "same")
        if has_geometry or not needs_vector or not params.get("vector_service_id"):
            out.append(raw)
            continue
        service = state.SERVICES.get(str(params["vector_service_id"]))
        if service is None or service.kind != "vector" or service.path is None or service.stale:
            raise HTTPException(422, "所选矢量图层不可用（服务不存在或真源不在了）")
        try:
            page = state.CATALOG.features(Path(str(service.path)), limit=VECTOR_MAX)
        except Exception as exc:  # noqa: BLE001
            raise HTTPException(422, f"读取矢量范围失败：{exc}") from exc
        new_params = copy.deepcopy(params)
        new_params["geometry"] = page.geojson
        new_params.setdefault("vector_name", service.name)
        out.append({**raw, "params": new_params})
    return out




# ------------------------------------------------------------ GEE 项目资产（Assets）

@router.get("/api/gee/assets")
def api_gee_assets(parent: str | None = None) -> dict[str, Any]:
    """列出当前 GEE 项目资产目录（一次 listAssets 分页，不逐项查元数据）。"""
    try:
        return gee_assets.list_project_assets(parent)
    except gee_session.GeeSessionError as exc:
        raise HTTPException(409, str(exc)) from exc
    except (gee_assets.GeeAssetError, gee_operators.GeeConfigError) as exc:
        raise HTTPException(422, str(exc)) from exc
    except gee_operators.GeeRuntimeError as exc:
        raise HTTPException(422, gee_runtime.clean_error(exc)) from exc
    except Exception as exc:  # noqa: BLE001
        raise HTTPException(502, f"列出 GEE 资产失败：{gee_runtime.clean_error(exc)}") from exc


@router.post("/api/gee/assets/publish")
def api_gee_asset_publish(body: dict[str, Any] = Body(...)) -> dict[str, Any]:
    """把当前 GEE 项目下的资产直接发布成服务。

    - TABLE（矢量）：发布时取 GeoJSON / getInfo 冻结成本地快照，服务 kind=vector；
    - IMAGE（栅格）：发布为只读 GEE 影像服务，默认带一个 autovisualize 出图层；
    - FOLDER / IMAGE_COLLECTION：不在这里零配置发布，提示走对应入口。
    """
    asset_id = str(body.get("asset_id") or "").strip()
    if not asset_id:
        raise HTTPException(422, "缺少资产 ID")
    name = _service_name(body)
    try:
        meta, _project = gee_assets.inspect_asset(asset_id)
    except gee_session.GeeSessionError as exc:
        raise HTTPException(409, str(exc)) from exc
    except (gee_assets.GeeAssetError, gee_operators.GeeConfigError) as exc:
        raise HTTPException(422, str(exc)) from exc
    except gee_operators.GeeRuntimeError as exc:
        raise HTTPException(422, gee_runtime.clean_error(exc)) from exc
    except Exception as exc:  # noqa: BLE001
        raise HTTPException(422, f"读取 GEE 资产失败：{gee_runtime.clean_error(exc)}") from exc

    kind = meta["type"]
    if kind == "FOLDER":
        raise HTTPException(422, "文件夹不能发布为服务，请展开后选择里面的资产")
    if kind == "IMAGE_COLLECTION":
        raise HTTPException(
            422, "影像集合资产请在「发布服务」里先配置时间范围与空间范围等筛选算子后再发布")

    snapshot: dict[str, Any] | None = None
    service: Any = None
    try:
        if kind == "TABLE":
            snapshot = gee_assets.snapshot_vector_asset(
                asset_id, state.SERVICES.snapshot_dir())
            service = state.SERVICES.create_gee(
                snapshot["config"], name=name, kind="vector",
                path=snapshot["snapshot_path"])
            saved = state.SERVICES.update_gee_run(service.id, snapshot["record"])
            if saved is not None:
                service = saved
        elif kind == "IMAGE":
            config, display = gee_assets.image_asset_config(asset_id, name=name)
            service = state.SERVICES.create_gee(config, name=name or display)
            record = gee_runtime.freeze_run(config, ("service", service.id, service.rev))
            saved = state.SERVICES.update_gee_run(service.id, record)
            if saved is not None:
                service = saved
        else:
            raise HTTPException(422, f"暂不支持发布这种类型的资产（{kind}）")
    except HTTPException:
        if service is not None:
            state.SERVICES.delete(service.id)
        elif snapshot is not None:
            _unlink_snapshot(snapshot.get("snapshot_path"))
        raise
    except Exception as exc:  # noqa: BLE001
        if service is not None:
            state.SERVICES.delete(service.id)
        elif snapshot is not None:
            _unlink_snapshot(snapshot.get("snapshot_path"))
        if isinstance(exc, gee_session.GeeSessionError):
            raise HTTPException(409, str(exc)) from exc
        if isinstance(exc, gee_assets.GeeAssetError):
            raise HTTPException(422, str(exc)) from exc
        detail = gee_runtime.clean_error(exc)
        raise HTTPException(422, f"发布资产失败：{detail}") from exc
    return service.to_dict()


def _unlink_snapshot(path: Any) -> None:
    try:
        if path:
            Path(str(path)).unlink(missing_ok=True)
    except OSError:
        pass


@router.post("/api/gee/run")
def api_gee_run(body: dict[str, Any] = Body(...)) -> dict[str, Any]:
    """发布前按当前数据源 + 算子链运行一次，返回图层预览或 getInfo 结果。

    不创建服务、不落盘；GEE 惰性求值，每次请求都重新编译并求值，允许反复运行。
    """
    try:
        operators = _enrich_geometries(body.get("operators"))
        config = gee_operators.validate_service_config(
            body.get("dataset_id"), body.get("dataset_type"), operators)
    except gee_operators.GeeConfigError as exc:
        raise HTTPException(422, str(exc)) from exc
    except HTTPException:
        raise
    try:
        gee_session.require_ee()
    except gee_session.GeeSessionError as exc:
        raise HTTPException(409, str(exc)) from exc
    try:
        return gee_runtime.run_preview(config)
    except gee_session.GeeSessionError as exc:
        raise HTTPException(409, str(exc)) from exc
    except gee_operators.GeeRuntimeError as exc:
        raise HTTPException(422, gee_runtime.clean_error(exc)) from exc
    except Exception as exc:  # noqa: BLE001
        raise HTTPException(422, f"GEE 运行失败：{gee_runtime.clean_error(exc)}") from exc


def _prepare_gee_config(body: dict[str, Any]) -> dict[str, Any]:
    """校验 GEE 服务配置并补齐输出影像范围：发布与重新发布共用同一条校验路。"""
    try:
        operators = _enrich_geometries(body.get("operators"))
        config = gee_operators.validate_service_config(
            body.get("dataset_id"), body.get("dataset_type"), operators)
    except gee_operators.GeeConfigError as exc:
        raise HTTPException(422, str(exc)) from exc
    except HTTPException:
        raise
    try:
        gee_session.require_ee()
    except gee_session.GeeSessionError as exc:
        raise HTTPException(409, str(exc)) from exc
    try:
        # 取景用每个输出影像自己的 footprint，不拿 filterBounds 的 AOI 兜全场
        config = gee_runtime.with_layer_bounds(config)
    except Exception:  # noqa: BLE001
        pass  # 补范围失败不该拦住发布；前端/地图会退回配置里的 AOI 范围
    return config


def _service_name(body: dict[str, Any]) -> str | None:
    raw_name = body.get("name")
    return raw_name.strip() if isinstance(raw_name, str) and raw_name.strip() else None


def _record_from_service(service: Any) -> dict[str, Any] | None:
    record = getattr(service, "gee_run", None)
    if (isinstance(record, dict) and isinstance(record.get("layers"), list)
            and "info" in record):
        return record
    return None


def _ensure_gee_record(service: Any) -> dict[str, Any]:
    """取服务的冻结运行记录；旧服务尚未冻结时补跑一次并写回服务。"""
    record = _record_from_service(service)
    if record is not None:
        return record
    if service.kind == "vector":
        raise gee_operators.GeeRuntimeError("矢量资产服务缺少冻结的运行记录，请从资产面板重新发布")
    gee_session.require_ee()
    # 旧服务补冻结只需要 getInfo / 波段 / 范围，不重跑耗时的 mapid 预热
    record = gee_runtime.freeze_run(
        service.gee, ("service", service.id, service.rev), warm_mapid=False)
    updated = state.SERVICES.update_gee_run(service.id, record)
    if updated is not None and isinstance(updated.gee_run, dict):
        return updated.gee_run
    return record


def _record_layer(record: dict[str, Any], layer_id: str) -> dict[str, Any] | None:
    for item in record.get("layers") or []:
        if isinstance(item, dict) and str(item.get("id") or "") == layer_id:
            return item
    return None


@router.post("/api/gee/services")
def api_gee_service_create(body: dict[str, Any] = Body(...)) -> dict[str, Any]:
    """用 GEE 数据集 ID + 算子链发布一个只读影像服务。

    本地类型校验之后还会把出图层链的 mapid（或 getInfo 的轻量探查）跑一次：
    数据集不存在、波段写错、日期空结果这类问题直接以 422 返回，不留下坏服务。
    """
    config = _prepare_gee_config(body)
    service = state.SERVICES.create_gee(config, name=_service_name(body))
    cache_key = ("service", service.id, service.rev)
    try:
        # 发布即运行一次并冻结运行记录；失败不留坏服务
        record = gee_runtime.freeze_run(config, cache_key)
        saved = state.SERVICES.update_gee_run(service.id, record)
        if saved is not None:
            service = saved
    except Exception as exc:  # noqa: BLE001
        state.SERVICES.delete(service.id)
        if isinstance(exc, gee_session.GeeSessionError):
            raise HTTPException(409, str(exc)) from exc
        detail = gee_runtime.clean_error(exc)
        raise HTTPException(422, f"GEE 校验失败：{detail}") from exc
    return service.to_dict()


@router.put("/api/gee/services/{sid}")
def api_gee_service_update(sid: str, body: dict[str, Any] = Body(...)) -> dict[str, Any]:
    """在已发布 GEE 服务上改数据源/算子链并重新发布（同 id，不新建服务）。

    先按新配置校验并远程预热：失败直接 422，旧服务与旧瓦片保持可用；
    成功才替换配置并升 rev，让地图按新 rev 换掉旧 mapid 与缓存。
    """
    service = state.SERVICES.get(sid)
    if service is None:
        raise HTTPException(404, "服务不存在")
    if service.source != "gee" or not isinstance(service.gee, dict):
        raise HTTPException(400, "这个服务不是 GEE 服务")
    if service.kind == "vector":
        raise HTTPException(400, "矢量资产服务不支持改算子链重新发布，请从资产面板重新发布")
    config = _prepare_gee_config(body)
    cache_rev = service.rev + (1 if config != service.gee else 0)
    try:
        # 重新发布也重新运行一次并冻结新记录；失败时旧服务 + 旧记录都不动
        record = gee_runtime.freeze_run(config, ("service", service.id, cache_rev))
    except Exception as exc:  # noqa: BLE001
        if isinstance(exc, gee_session.GeeSessionError):
            raise HTTPException(409, str(exc)) from exc
        detail = gee_runtime.clean_error(exc)
        raise HTTPException(422, f"GEE 校验失败：{detail}") from exc
    try:
        updated = state.SERVICES.update_gee_config(
            sid, config, name=_service_name(body), run_record=record)
    except KeyError:
        raise HTTPException(404, "服务不存在") from None
    except ServiceError as exc:
        raise HTTPException(400, str(exc)) from exc
    return updated.to_dict()


@router.get("/api/services/{sid}/info")
def api_gee_service_info(sid: str) -> dict[str, Any]:
    """GEE 服务最终 ee 对象的 getInfo() 结果（前端按 eerepr 契约画对象树）。"""
    service = state.SERVICES.get(sid)
    if service is None:
        raise HTTPException(404, "服务不存在")
    if service.source != "gee" or not isinstance(service.gee, dict):
        raise HTTPException(400, "这个服务不是 GEE 服务")
    try:
        # 直接复用发布时冻结的运行记录；只有旧服务缺记录时才补跑一次
        record = _ensure_gee_record(service)
    except gee_session.GeeSessionError as exc:
        raise HTTPException(409, str(exc)) from exc
    except gee_operators.GeeRuntimeError as exc:
        raise HTTPException(502, gee_runtime.clean_error(exc)) from exc
    except Exception as exc:  # noqa: BLE001
        raise HTTPException(502, f"GEE getInfo 失败：{gee_runtime.clean_error(exc)}") from exc
    fresh = state.SERVICES.get(sid) or service
    return {
        "service": fresh.to_dict(),
        "dataset_id": record.get("dataset_id") or service.gee.get("dataset_id"),
        "result_type": record.get("result_type") or gee_runtime.final_type_of(service.gee),
        "info": record.get("info"),
    }


@router.get("/api/gee/services/{sid}/layers/{layer_id}/bands")
def api_gee_layer_bands(sid: str, layer_id: str) -> dict[str, Any]:
    """输出图层对应多波段源影像的波段清单：下载弹窗默认全选，可再勾选子集。"""
    service = state.SERVICES.get(sid)
    if service is None:
        raise HTTPException(404, "服务不存在")
    if service.source != "gee" or not isinstance(service.gee, dict):
        raise HTTPException(400, "这个服务不是 GEE 服务")
    if service.kind == "vector":
        raise HTTPException(422, "矢量资产服务没有多波段影像，不能下载 GeoTIFF")
    layers = [layer for layer in (service.gee.get("layers") or []) if isinstance(layer, dict)]
    if not any(str(layer.get("id") or "") == layer_id for layer in layers):
        raise HTTPException(404, "输出图层不存在")
    try:
        # 波段清单同样直接读发布时冻结的运行记录，不再重新编译算子链
        record = _ensure_gee_record(service)
    except gee_session.GeeSessionError as exc:
        raise HTTPException(409, str(exc)) from exc
    except gee_operators.GeeRuntimeError as exc:
        raise HTTPException(422, gee_runtime.clean_error(exc)) from exc
    except Exception as exc:  # noqa: BLE001
        raise HTTPException(422, f"GEE 读取波段失败：{gee_runtime.clean_error(exc)}") from exc
    entry = _record_layer(record, layer_id)
    if entry is None or not isinstance(entry.get("bands"), list):
        raise HTTPException(422, "运行记录里没有这个图层的波段信息，请重新发布服务")
    display = entry.get("display_bands")
    if not isinstance(display, list):
        configured = layer.get("bands")
        bands = [str(name) for name in entry["bands"]]
        display = ([str(name) for name in configured]
                   if isinstance(configured, list) and configured else bands[:3])
    return {
        "layer_id": layer_id,
        "bands": [str(name) for name in entry["bands"]],
        "display_bands": [str(name) for name in display],
    }


@router.get("/api/gee/downloads/current")
def api_gee_download_current() -> dict[str, Any]:
    """当前 / 最近一次 GEE 影像下载作业；前端轮询这个接口推进度。"""
    return {"job": gee_download.MANAGER.current()}


@router.post("/api/gee/downloads")
def api_gee_download_start(body: dict[str, Any] = Body(...)) -> dict[str, Any]:
    """从一个已发布的 GEE 服务输出图层下载 GeoTIFF 到目录（后台线程 + 进度轮询）。"""
    sid = str(body.get("service_id") or "").strip()
    if not sid:
        raise HTTPException(422, "先选择一个已发布的 GEE 服务")
    service = state.SERVICES.get(sid)
    if service is None:
        raise HTTPException(404, "服务不存在")
    if service.source != "gee" or not isinstance(service.gee, dict):
        raise HTTPException(400, "这个服务不是 GEE 服务")
    if service.kind == "vector":
        raise HTTPException(422, "矢量资产服务不是影像，不能下载 GeoTIFF")
    layers = [layer for layer in (service.gee.get("layers") or []) if isinstance(layer, dict)]
    if not layers:
        raise HTTPException(422, "这个服务没有输出图层，无法下载影像（发布时需要出图层算子）")

    want_layer = str(body.get("layer_id") or "").strip()
    layer = next(
        (item for item in layers if str(item.get("id") or "") == want_layer), None)
    if layer is None:
        if want_layer:
            raise HTTPException(422, "所选输出图层不在这个服务里")
        layer = layers[0]
    layer_id = str(layer.get("id") or "")
    layer_name = str(layer.get("name") or layer_id or "图层")

    try:
        # 参数先校验一遍，避免作业排进去之后才失败
        gee_download.normalize_scale(body.get("scale"))
        gee_download.normalize_crs(body.get("crs"))
        gee_download.normalize_bands(body.get("bands"))
    except gee_download.DownloadError as exc:
        raise HTTPException(422, str(exc)) from exc

    roots = list(getattr(state.CATALOG, "roots", []) or [])
    if not roots:
        raise HTTPException(409, "目录里还没有挂载文件夹，先把一个文件夹接入目录再下载")
    root = Path(str(roots[0]))

    try:
        # 复用发布时冻结的运行记录：波段清单与取景范围都以记录为准
        record = _ensure_gee_record(service)
        record_layer = _record_layer(record, layer_id) or {}
        bounds = (record_layer.get("bounds") or layer.get("bounds")
                  or service.gee.get("bounds"))
        gee_download.region_from_bounds(bounds)
        raw_bands = record_layer.get("bands")
        available_bands = ([str(name) for name in raw_bands]
                           if isinstance(raw_bands, list) else [])
        gee_session.require_ee()
    except gee_download.DownloadError as exc:
        raise HTTPException(422, str(exc)) from exc
    except gee_session.GeeSessionError as exc:
        raise HTTPException(409, str(exc)) from exc
    except gee_operators.GeeRuntimeError as exc:
        raise HTTPException(422, gee_runtime.clean_error(exc)) from exc
    except Exception as exc:  # noqa: BLE001
        raise HTTPException(422, f"准备下载失败：{gee_runtime.clean_error(exc)}") from exc

    try:
        return gee_download.MANAGER.start(
            service_id=service.id,
            service_name=service.name,
            layer_id=layer_id,
            layer_name=layer_name,
            config=service.gee,
            root=root,
            scale=body.get("scale"),
            crs=body.get("crs"),
            filename=body.get("filename"),
            bands=body.get("bands"),
            available_bands=available_bands,
        )
    except gee_download.DownloadBusyError as exc:
        raise HTTPException(409, str(exc)) from exc
    except gee_download.DownloadError as exc:
        raise HTTPException(422, str(exc)) from exc