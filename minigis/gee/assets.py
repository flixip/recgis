"""GEE 项目资产：浏览当前项目下的 Assets，并把矢量 / 栅格资产直接发布成服务。

- 列表只用 ``ee.data.listAssets``（一次分页），不逐项 ``getAsset``（每项约 0.8s）。
- 矢量 TABLE 资产：发布时把 GeoJSON 快照（getInfo；超过 2000 要素走 computeFeatures 分页）
  冻结到本地 ``gee-assets/<id>.geojson``，服务按本地矢量服务入图 / 分享，断网也能复用。
- 栅格 IMAGE 资产：直接交给现有只读 GEE 影像服务，默认带一个 ``autovisualize`` 出图层，
  发布时同样冻结运行记录，下载与 getInfo 复用。
- IMAGE_COLLECTION 资产不在这里零配置发布，回发布服务面板里配置筛选算子。
"""
from __future__ import annotations

import hashlib
import json
import time
from pathlib import Path
from typing import Any

from minigis.catalog.vector import VECTOR_MAX

from . import credentials as gee_credentials
from . import operators as gee_operators
from . import service_runtime as gee_runtime
from . import session as gee_session


class GeeAssetError(ValueError):
    """资产参数 / 类型问题（422）。"""


_ASSET_TYPES = {
    "FOLDER": "folder",
    "TABLE": "table",
    "IMAGE": "image",
    "IMAGE_COLLECTION": "image_collection",
    "FEATURE_COLLECTION": "table",
}

_DIRECT_GETINFO_MAX = 2000
_LIST_PAGE_SIZE = 1000
_LIST_MAX = 5000


def _require_project() -> tuple[Any, str]:
    """要求 GEE 会话就绪且有项目 ID，返回 (ee, project)。"""
    try:
        ee = gee_session.require_ee()
    except gee_session.GeeSessionError as exc:
        raise gee_session.GeeSessionError(str(exc)) from exc
    report = gee_credentials.check_credentials()
    project = str(report.get("project") or "").strip()
    if not project:
        raise GeeAssetError("还没有配置 GEE 项目 ID，请先到开始页的「GEE 凭证」填写项目 ID")
    return ee, project


def project_root(project: str) -> str:
    return f"projects/{project}/assets"


def _asset_kind(raw_type: Any) -> str:
    return _ASSET_TYPES.get(str(raw_type or "").upper(), "other")


def _asset_item(raw: dict[str, Any]) -> dict[str, Any] | None:
    asset_id = str(raw.get("id") or "").strip()
    if not asset_id:
        return None
    raw_type = str(raw.get("type") or "").upper()
    short = asset_id.rsplit("/", 1)[-1]
    raw_name = str(raw.get("displayName") or "").strip()
    if not raw_name:
        listed = str(raw.get("name") or "").strip()
        # listAssets 的 name 往往是完整资产路径，界面标题用最后一段短名
        raw_name = listed if listed and "/" not in listed else short
    name = raw_name
    kind = _asset_kind(raw_type)
    return {
        "id": asset_id,
        "name": name,
        "type": raw_type or "UNKNOWN",
        "kind": kind,
        "is_folder": kind == "folder",
        "update_time": raw.get("updateTime"),
        "size_bytes": raw.get("sizeBytes"),
    }


def list_project_assets(parent: str | None = None) -> dict[str, Any]:
    """列出当前 GEE 项目 assets 目录；parent 缺省为项目资产根。"""
    ee, project = _require_project()
    root = project_root(project)
    target = str(parent or "").strip() or root
    if target != root and not target.startswith(root + "/"):
        raise GeeAssetError("只能查看当前 GEE 项目下的资产")
    assets: list[dict[str, Any]] = []
    token: str | None = None
    truncated = False
    try:
        while True:
            params: dict[str, Any] = {"parent": target}
            if token:
                params["pageToken"] = token
            page = ee.data.listAssets(params) or {}
            for raw in page.get("assets") or []:
                if isinstance(raw, dict):
                    item = _asset_item(raw)
                    if item is not None:
                        assets.append(item)
            token = page.get("nextPageToken") or page.get("next_page_token")
            if not token or len(assets) >= _LIST_MAX:
                truncated = bool(token)
                break
    except Exception as exc:  # noqa: BLE001
        raise gee_operators.GeeRuntimeError(
            f"列出 GEE 资产失败：{gee_runtime.clean_error(exc)}") from exc
    assets.sort(key=lambda a: (not a["is_folder"], a["name"].lower(), a["id"]))
    return {
        "project": project,
        "root": root,
        "parent": target,
        "assets": assets,
        "truncated": truncated,
    }


def _normalize_asset_id(asset_id: Any, project: str) -> str:
    raw = str(asset_id or "").strip()
    if not raw:
        raise GeeAssetError("缺少资产 ID")
    root = project_root(project)
    if raw == root:
        return root
    if not raw.startswith(root + "/"):
        raise GeeAssetError("只能发布当前 GEE 项目下的资产")
    return raw


def inspect_asset(asset_id: str) -> tuple[dict[str, Any], str]:
    """发布前检查资产元数据与归属；返回 (metadata, short_name)。"""
    ee, project = _require_project()
    aid = _normalize_asset_id(asset_id, project)
    try:
        meta = ee.data.getAsset(aid) or {}
    except Exception as exc:  # noqa: BLE001
        raise gee_operators.GeeRuntimeError(
            f"读取 GEE 资产失败：{gee_runtime.clean_error(exc)}") from exc
    raw_type = str(meta.get("type") or "").upper()
    if not raw_type:
        raise GeeAssetError("GEE 资产不存在或没有类型信息")
    short = aid.rsplit("/", 1)[-1]
    return {
        "id": aid,
        "type": raw_type,
        "kind": _asset_kind(raw_type),
        "update_time": meta.get("updateTime"),
        "size_bytes": meta.get("sizeBytes"),
        "short_name": short,
    }, project


def _compute_features_paged(ee: Any, fc: Any, total: int) -> tuple[list[dict[str, Any]], bool]:
    """大表用 computeFeatures 分页抓要素，最多抓 VECTOR_MAX 条。"""
    features: list[dict[str, Any]] = []
    token: str | None = None
    target = min(VECTOR_MAX, max(0, int(total)))
    while len(features) < target:
        params: dict[str, Any] = {
            "expression": fc,
            "pageSize": min(1000, target - len(features)),
        }
        if token:
            params["pageToken"] = token
        page = ee.data.computeFeatures(params) or {}
        batch = [f for f in (page.get("features") or []) if isinstance(f, dict)]
        if not batch:
            break
        features.extend(batch)
        token = page.get("next_page_token") or page.get("nextPageToken")
        if not token:
            break
    truncated = len(features) < int(total) or bool(token)
    return features, truncated


def snapshot_vector_asset(asset_id: str, snapshot_dir: Path) -> dict[str, Any]:
    """取矢量资产的 GeoJSON/getInfo 并冻结成本地快照，返回配置与运行记录草稿。

    只写快照文件；创建服务 / 写回运行记录由 API 层在拿到 Service 后完成。
    """
    meta, _project = inspect_asset(asset_id)
    if meta["type"] != "TABLE":
        raise GeeAssetError("只有矢量（TABLE）资产可以生成矢量快照")
    ee = gee_session.require_ee()
    aid = meta["id"]
    short = meta["short_name"]
    try:
        fc = ee.FeatureCollection(aid)
        size_info = fc.size().getInfo()
        total = int(size_info) if size_info is not None else 0
    except Exception as exc:  # noqa: BLE001
        raise gee_operators.GeeRuntimeError(
            f"读取矢量资产大小失败：{gee_runtime.clean_error(exc)}") from exc
    try:
        if total <= _DIRECT_GETINFO_MAX:
            info = fc.getInfo() or {}
            features = [f for f in (info.get("features") or []) if isinstance(f, dict)]
            truncated = False
        else:
            head = fc.limit(1).getInfo() or {}
            features, truncated = _compute_features_paged(ee, fc, total)
            info = {
                "type": "FeatureCollection",
                "id": aid,
                "columns": head.get("columns") or {},
                "properties": head.get("properties") or {},
                "version": head.get("version"),
                "features": features,
            }
    except Exception as exc:  # noqa: BLE001
        raise gee_operators.GeeRuntimeError(
            f"读取矢量资产 getInfo 失败：{gee_runtime.clean_error(exc)}") from exc
    bounds: list[list[float]] | None = None
    try:
        bounds = gee_operators.geojson_bounds(fc.geometry().bounds().getInfo())
    except Exception:  # noqa: BLE001
        bounds = None
    if not bounds:
        bounds = gee_operators.geojson_bounds({"type": "FeatureCollection", "features": features})

    snapshot_dir.mkdir(parents=True, exist_ok=True)
    stamp = f"{aid}:{time.time_ns()}".encode()
    digest = hashlib.sha1(stamp).hexdigest()[:12]
    snapshot_path = snapshot_dir / f"{short}-{digest}.geojson"
    geojson = {
        "type": "FeatureCollection",
        "name": short,
        "features": features,
    }
    snapshot_path.write_text(json.dumps(geojson, ensure_ascii=False), encoding="utf-8")

    layer = {
        "id": "layer-1",
        "name": short,
        "kind": "vector",
        "bounds": bounds,
    }
    config: dict[str, Any] = {
        "dataset_type": "table",
        "dataset_id": aid,
        "operators": [],
        "layers": [layer],
        "bounds": bounds,
        "asset": {
            "id": aid,
            "type": "TABLE",
            "update_time": meta.get("update_time"),
            "size_bytes": meta.get("size_bytes"),
        },
    }
    record: dict[str, Any] = {
        "fingerprint": gee_runtime.config_fingerprint(config),
        "frozen_at": time.time(),
        "result_type": "FeatureCollection",
        "info": info,
        "layers": [{
            "id": "layer-1",
            "name": short,
            "kind": "vector",
            "bands": [],
            "display_bands": [],
            "bounds": bounds,
        }],
        "snapshot": {
            "path": str(snapshot_path),
            "feature_count": len(features),
            "total_features": total,
            "truncated": truncated,
        },
    }
    return {"config": config, "record": record, "snapshot_path": snapshot_path}


def image_asset_config(asset_id: str, name: str | None = None) -> tuple[dict[str, Any], str]:
    """栅格 IMAGE 资产：按只读 GEE 单景影像服务配置，默认一个 autovisualize 出图层。"""
    meta, _project = inspect_asset(asset_id)
    if meta["type"] != "IMAGE":
        raise GeeAssetError("只有单景影像（IMAGE）资产可以直接发布为影像服务")
    aid = meta["id"]
    short = meta["short_name"]
    display = (str(name or "").strip() or short)[:120]
    operators = [{"name": "autovisualize", "params": {"name": display}}]
    try:
        config = gee_operators.validate_service_config(aid, "image", operators)
    except gee_operators.GeeConfigError as exc:
        raise GeeAssetError(str(exc)) from exc
    try:
        config = gee_runtime.with_layer_bounds(config)
    except Exception:  # noqa: BLE001
        pass  # 补范围失败不拦发布；freeze_run 里还会再兜一次范围
    config["asset"] = {
        "id": aid,
        "type": "IMAGE",
        "update_time": meta.get("update_time"),
        "size_bytes": meta.get("size_bytes"),
    }
    return config, display