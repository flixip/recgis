"""GEE 数据集索引：本地缓存、手动下载与离线检索。

索引来源与 geemap 相同（两份 GitHub 公开目录 JSON），但不在后端 import geemap：
- 只在用户手动点「下载 / 更新」时联网；
- 下载后原子写入 ``<MINIGIS_HOME>/gee/datasets.json``；
- 检索完全离线，支持字段加权、多词、短语与中文意图词扩展。
"""
from __future__ import annotations

import json
import os
import re
import threading
import time
import urllib.error
import urllib.request
from pathlib import Path
from typing import Any

from . import credentials as credentials_mod

DEFAULT_HOME = Path(__file__).resolve().parents[2] / ".minigis"
SCHEMA_VERSION = 1
FETCH_TIMEOUT = 30.0
MAX_RESPONSE_BYTES = 12 * 1024 * 1024
USER_AGENT = "recgis/1.0 (GEE dataset index)"

SOURCES: tuple[dict[str, str], ...] = (
    {
        "id": "ee",
        "label": "Earth Engine 官方目录",
        "url": "https://raw.githubusercontent.com/samapriya/Earth-Engine-Datasets-List/master/gee_catalog.json",
    },
    {
        "id": "community",
        "label": "社区目录（awesome-gee-community-datasets）",
        "url": "https://raw.githubusercontent.com/samapriya/awesome-gee-community-datasets/master/community_datasets.json",
    },
)

# 目录里这些类型不能直接作为影像/矢量数据用，索引阶段直接过滤；
# feature_collection 与 table 在 GEE 里都是 FeatureCollection，统一成 table。
ALLOWED_TYPES = ("image_collection", "image", "table")
TYPE_ALIASES = {"feature_collection": "table"}

# 我们自己的推荐检索预设：搜索框为空时作为快捷入口展示。
RECOMMENDED: tuple[dict[str, str], ...] = (
    {"id": "sentinel2", "label": "Sentinel-2 影像", "query": "Sentinel-2"},
    {"id": "landsat", "label": "Landsat 影像", "query": "Landsat"},
    {"id": "srtm", "label": "高程 DEM", "query": "SRTM elevation"},
    {"id": "worldcover", "label": "土地覆盖", "query": "WorldCover land cover"},
    {"id": "modis_lst", "label": "地表温度", "query": "MODIS LST"},
    {"id": "viirs_night", "label": "夜间灯光", "query": "VIIRS nighttime lights"},
    {"id": "chirps", "label": "降水", "query": "CHIRPS precipitation"},
    {"id": "era5", "label": "ERA5 气候", "query": "ERA5"},
    {"id": "worldpop", "label": "人口分布", "query": "WorldPop population"},
    {"id": "jrc_water", "label": "地表水体", "query": "JRC surface water"},
)

# 中文检索词 → 英文目录关键词；只做扩展打分，不要求全部命中。
SYNONYMS: dict[str, tuple[str, ...]] = {
    "高程": ("elevation", "dem", "srtm", "altitude", "topography"),
    "地形": ("elevation", "dem", "topography", "terrain", "srtm"),
    "海拔": ("elevation", "dem", "srtm", "altitude"),
    "影像": ("imagery", "satellite", "landsat", "sentinel", "modis", "optical"),
    "卫星": ("satellite", "landsat", "sentinel", "modis"),
    "真彩色": ("true color", "rgb", "surface reflectance"),
    "多光谱": ("multispectral", "surface reflectance", "landsat", "sentinel"),
    "土地覆盖": ("landcover", "land cover", "land use", "worldcover", "nlcd"),
    "土地利用": ("land use", "landcover", "land cover"),
    "覆盖分类": ("landcover", "land cover", "classification"),
    "夜间灯光": ("nighttime lights", "night lights", "viirs", "dnb"),
    "夜光": ("nighttime lights", "night lights", "viirs", "dnb"),
    "地表温度": ("land surface temperature", "lst", "modis", "temperature"),
    "温度": ("temperature", "lst", "era5"),
    "降水": ("precipitation", "rainfall", "chirps", "era5"),
    "降雨": ("precipitation", "rainfall", "chirps"),
    "人口": ("population", "worldpop", "human"),
    "水体": ("water", "surface water", "jrc", "hydro"),
    "水域": ("water", "surface water"),
    "气候": ("climate", "era5", "temperature", "precipitation", "weather"),
    "气象": ("weather", "climate", "era5", "precipitation", "temperature"),
    "云量": ("cloud", "cloud cover"),
    "植被": ("vegetation", "ndvi", "modis", "landsat"),
    "植被指数": ("ndvi", "evi", "vegetation"),
    "森林": ("forest", "tree", "treecover", "landcover"),
    "树冠": ("tree cover", "canopy", "treecover"),
    "不透水面": ("impervious", "built-up", "urban", "landcover"),
    "建成区": ("built-up", "urban", "impervious"),
    "洪水": ("flood", "inundation", "water"),
    "火灾": ("fire", "burned", "burn"),
    "土壤": ("soil", "soilgrids"),
    "地质": ("geology", "geological"),
    "海洋": ("ocean", "sea", "marine"),
    "海岸": ("coast", "shoreline", "coastal"),
    "行政区": ("admin", "boundary", "administrative"),
    "边界": ("boundary", "border", "admin"),
    "气象再分析": ("era5", "reanalysis", "climate"),
}

FIELD_WEIGHTS: tuple[tuple[str, float], ...] = (
    ("id", 4.2),
    ("title", 3.6),
    ("tags", 3.0),
    ("thematic", 1.6),
    ("provider", 1.0),
)
FIELD_LABELS = {
    "id": "ID",
    "title": "标题",
    "tags": "标签",
    "thematic": "主题",
    "provider": "提供方",
}
TYPE_PRIORITY = {"image_collection": 3, "image": 2, "table": 1}
TOKEN_RE = re.compile(r"[a-z0-9]+")


class DatasetIndexError(ValueError):
    """数据集索引相关错误。"""


class DatasetIndexMissingError(DatasetIndexError):
    """本地还没有可用的数据集索引。"""


_LOCK = threading.Lock()
_DOWNLOAD: dict[str, Any] = {
    "running": False,
    "started_at": None,
    "finished_at": None,
    "error": None,
    "job_seq": 0,
}

_CACHE_LOCK = threading.Lock()
_CACHE: dict[str, Any] = {
    "key": None,
    "meta": None,
    "datasets": None,
    "docs": None,
}


def _home() -> Path:
    raw = os.environ.get("MINIGIS_HOME", "").strip()
    return Path(raw).expanduser() if raw else DEFAULT_HOME


def _index_path() -> Path:
    return _home() / "gee" / "datasets.json"


def _clean_error(exc: BaseException) -> str:
    text = " ".join(str(exc).split()) or type(exc).__name__
    text = re.sub(r"(?i)(https?://)[^/\s@]+@", r"\1***@", text)
    return text[:400]


def _ee_snippet(dataset_id: str, dataset_type: str) -> str:
    if dataset_type == "image":
        return f"ee.Image('{dataset_id}')"
    if dataset_type == "image_collection":
        return f"ee.ImageCollection('{dataset_id}')"
    if dataset_type == "table":
        return f"ee.FeatureCollection('{dataset_id}')"
    return dataset_id


def _clean_text(value: Any) -> str | None:
    if value is None:
        return None
    text = " ".join(str(value).split())
    return text or None


def _clean_tags(value: Any) -> list[str]:
    if isinstance(value, list):
        parts = value
    elif isinstance(value, str):
        parts = value.split(",")
    else:
        parts = []
    out: list[str] = []
    seen: set[str] = set()
    for part in parts:
        text = " ".join(str(part).split())
        if not text:
            continue
        key = text.lower()
        if key not in seen:
            seen.add(key)
            out.append(text)
    return out


def _normalize_record(raw: Any, source_id: str) -> dict[str, Any] | None:
    if not isinstance(raw, dict):
        return None
    dataset_id = _clean_text(raw.get("id"))
    if not dataset_id:
        return None
    raw_type = (_clean_text(raw.get("type")) or "").lower()
    dataset_type = TYPE_ALIASES.get(raw_type, raw_type)
    if dataset_type not in ALLOWED_TYPES:
        return None
    title = _clean_text(raw.get("title")) or dataset_id
    provider = _clean_text(raw.get("provider")) or "未知提供方"
    tags = _clean_tags(raw.get("tags"))
    thumbnail = _clean_text(raw.get("thumbnail_url") or raw.get("thumbnail"))
    asset_url = _clean_text(raw.get("asset_url"))
    docs_url = _clean_text(raw.get("docs"))
    sample_code = _clean_text(raw.get("sample_code"))
    if not thumbnail and source_id == "ee":
        thumbnail = (
            "https://mw1.google.com/ges/dd/images/"
            f"{dataset_id.replace('/', '_')}_sample.png"
        )
    if not asset_url and source_id == "ee":
        asset_url = (
            "https://developers.google.com/earth-engine/datasets/catalog/"
            f"{dataset_id.replace('/', '_')}"
        )
    return {
        "id": dataset_id,
        "title": title,
        "provider": provider,
        "source": source_id,
        "type": dataset_type,
        "tags": tags,
        "start_date": _clean_text(raw.get("start_date")),
        "end_date": _clean_text(raw.get("end_date")),
        "thumbnail_url": thumbnail,
        "asset_url": asset_url,
        "docs_url": docs_url,
        "sample_code": sample_code,
        "license": _clean_text(raw.get("license")),
        "thematic_group": _clean_text(raw.get("thematic_group")),
        "snippet": _ee_snippet(dataset_id, dataset_type),
    }


def _fetch_json(url: str) -> Any:
    proxy_url, _, _ = credentials_mod.resolve_proxy()
    proxies = {"http": proxy_url, "https": proxy_url} if proxy_url else {}
    opener = urllib.request.build_opener(urllib.request.ProxyHandler(proxies))
    request = urllib.request.Request(
        url,
        headers={"User-Agent": USER_AGENT, "Accept": "application/json"},
    )
    with opener.open(request, timeout=FETCH_TIMEOUT) as response:
        raw = response.read(MAX_RESPONSE_BYTES + 1)
    if len(raw) > MAX_RESPONSE_BYTES:
        raise ValueError(f"目录响应超过 {MAX_RESPONSE_BYTES // (1024 * 1024)} MB 上限")
    return json.loads(raw.decode("utf-8"))


def _build_payload() -> dict[str, Any]:
    datasets: list[dict[str, Any]] = []
    sources: list[dict[str, Any]] = []
    fetched_at = int(time.time())
    seen_ids: set[str] = set()
    for source in SOURCES:
        raw = _fetch_json(source["url"])
        if not isinstance(raw, list):
            raise ValueError(f"{source['label']} 返回的不是 JSON 数组")
        kept: list[dict[str, Any]] = []
        for item in raw:
            record = _normalize_record(item, source["id"])
            if not record:
                continue
            if record["id"] in seen_ids:
                continue
            seen_ids.add(record["id"])
            kept.append(record)
        datasets.extend(kept)
        sources.append({
            "id": source["id"],
            "label": source["label"],
            "url": source["url"],
            "raw_count": len(raw),
            "count": len(kept),
            "fetched_at": fetched_at,
        })
    if not datasets:
        raise ValueError("下载到的目录为空")
    return {
        "schema": SCHEMA_VERSION,
        "updated_at": fetched_at,
        "sources": sources,
        "counts": {
            "total": len(datasets),
            **{item["id"]: item["count"] for item in sources},
        },
        "datasets": datasets,
    }


def _write_payload(payload: dict[str, Any]) -> Path:
    path = _index_path()
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_name(f"{path.name}.{os.getpid()}.{threading.get_ident()}.tmp")
    try:
        tmp.write_text(
            json.dumps(payload, ensure_ascii=False, separators=(",", ":")),
            encoding="utf-8",
        )
        os.replace(tmp, path)
    finally:
        try:
            if tmp.exists():
                tmp.unlink()
        except OSError:
            pass
    with _CACHE_LOCK:
        _CACHE.update({"key": None, "meta": None, "datasets": None, "docs": None})
    return path


def _build_docs(datasets: list[dict[str, Any]]) -> list[dict[str, Any]]:
    docs: list[dict[str, Any]] = []
    for record in datasets:
        tags_text = ", ".join(record.get("tags") or [])
        fields = {
            "id": str(record.get("id") or "").lower(),
            "title": str(record.get("title") or "").lower(),
            "tags": tags_text.lower(),
            "provider": str(record.get("provider") or "").lower(),
            "thematic": str(record.get("thematic_group") or "").lower(),
        }
        tokens = {name: frozenset(TOKEN_RE.findall(text)) for name, text in fields.items()}
        docs.append({"fields": fields, "tokens": tokens})
    return docs


def _read_index() -> tuple[dict[str, Any] | None, list[dict[str, Any]] | None,
                           list[dict[str, Any]] | None, str | None]:
    """读取本地索引。返回 (meta, datasets, docs, load_error)。

    文件不存在时四项都是 None；文件损坏/结构不对时 load_error 有说明。
    """
    path = _index_path()
    try:
        stat = path.stat()
    except FileNotFoundError:
        with _CACHE_LOCK:
            _CACHE.update({"key": None, "meta": None, "datasets": None, "docs": None})
        return None, None, None, None
    except OSError as exc:
        return None, None, None, f"读不到本地索引文件：{_clean_error(exc)}"
    key = (str(path), stat.st_mtime_ns, stat.st_size)
    with _CACHE_LOCK:
        if _CACHE.get("key") == key:
            return _CACHE["meta"], _CACHE["datasets"], _CACHE["docs"], None
    try:
        payload = json.loads(path.read_text(encoding="utf-8"))
        if not isinstance(payload, dict):
            raise ValueError("索引根节点不是对象")
        if payload.get("schema") != SCHEMA_VERSION:
            raise ValueError(f"索引版本不兼容（需要 {SCHEMA_VERSION}）")
        datasets = payload.get("datasets")
        if not isinstance(datasets, list) or not datasets:
            raise ValueError("索引里没有数据集")
        meta = {
            "schema_version": SCHEMA_VERSION,
            "updated_at": payload.get("updated_at"),
            "sources": payload.get("sources") or [],
            "counts": payload.get("counts") or {},
            "count": len(datasets),
        }
        docs = _build_docs(datasets)
    except Exception as exc:  # noqa: BLE001
        return None, None, None, f"本地索引文件损坏或版本不兼容：{_clean_error(exc)}"
    with _CACHE_LOCK:
        _CACHE.update({"key": key, "meta": meta, "datasets": datasets, "docs": docs})
    return meta, datasets, docs, None


def _run_download(seq: int) -> None:
    try:
        payload = _build_payload()
        _write_payload(payload)
        error = None
    except Exception as exc:  # noqa: BLE001
        error = _clean_error(exc)
    with _LOCK:
        if _DOWNLOAD["job_seq"] != seq:
            return
        _DOWNLOAD["running"] = False
        _DOWNLOAD["finished_at"] = time.time()
        _DOWNLOAD["error"] = error


def snapshot() -> dict[str, Any]:
    """当前本地索引与下载状态（给页面轮询 / 状态展示用）。"""
    with _LOCK:
        dl = dict(_DOWNLOAD)
    meta, datasets, _, load_error = _read_index()
    path = _index_path()
    try:
        size_bytes = path.stat().st_size
    except OSError:
        size_bytes = 0
    present = datasets is not None

    if dl["running"]:
        state = "downloading"
        message = "正在下载 GEE 数据集索引…"
        detail = None
    elif present:
        state = "ready"
        message = "GEE 数据集索引已就绪"
        detail = dl["error"]
    elif load_error:
        state = "error"
        message = "GEE 数据集索引不可用"
        detail = load_error
    elif dl["error"]:
        state = "error"
        message = "GEE 数据集索引下载失败"
        detail = dl["error"]
    else:
        state = "missing"
        message = "本地还没有 GEE 数据集索引"
        detail = None

    started = dl["started_at"]
    finished = dl["finished_at"]
    elapsed_ms = 0
    if started is not None:
        end = finished if finished is not None and not dl["running"] else time.time()
        elapsed_ms = max(0, int((end - started) * 1000))

    return {
        "state": state,
        "message": message,
        "detail": detail,
        "present": present,
        "downloading": bool(dl["running"]),
        "count": meta["count"] if meta else 0,
        "updated_at": meta["updated_at"] if meta else None,
        "size_bytes": size_bytes if present else 0,
        "schema_version": meta["schema_version"] if meta else None,
        "path": str(path),
        "sources": meta["sources"] if meta else [],
        "started_at": int(started) if started is not None else None,
        "elapsed_ms": elapsed_ms,
        "recommendations": [dict(item) for item in RECOMMENDED],
    }


def start_download() -> dict[str, Any]:
    """异步下载 / 更新索引；已有下载在跑时直接返回当前状态。"""
    with _LOCK:
        if _DOWNLOAD["running"]:
            already = True
        else:
            already = False
            _DOWNLOAD["job_seq"] += 1
            _DOWNLOAD["running"] = True
            _DOWNLOAD["started_at"] = time.time()
            _DOWNLOAD["finished_at"] = None
            _DOWNLOAD["error"] = None
            seq = _DOWNLOAD["job_seq"]
    if not already:
        threading.Thread(
            target=_run_download,
            args=(seq,),
            name="recgis-gee-dataset-index",
            daemon=True,
        ).start()
    return snapshot()


def _query_terms(query: str) -> tuple[dict[str, float], str]:
    phrase = " ".join(query.strip().lower().split())
    terms: dict[str, float] = {}

    def add(term: str, weight: float) -> None:
        term = " ".join(term.strip().lower().split())
        if not term:
            return
        if term not in terms or terms[term] < weight:
            terms[term] = weight

    for token in TOKEN_RE.findall(phrase):
        if len(token) == 1:
            # 单个数字（如 Sentinel-2 的 2）给低权重，避免匹配满屏
            if token.isdigit():
                add(token, 0.2)
            continue
        add(token, 1.0)
    for key in sorted(SYNONYMS, key=len, reverse=True):
        if len(key) >= 2 and key in phrase:
            for expansion in SYNONYMS[key]:
                add(expansion, 0.68)
    return terms, phrase


def _score_doc(record: dict[str, Any], doc: dict[str, Any],
               terms: dict[str, float], phrase: str) -> tuple[float, list[str]]:
    score = 0.0
    matched_terms: set[str] = set()
    hits: list[tuple[float, str]] = []
    for term, query_weight in terms.items():
        for field, field_weight in FIELD_WEIGHTS:
            text = doc["fields"][field]
            if not text:
                continue
            if term in doc["tokens"][field]:
                weight = field_weight * 1.25 * query_weight
            elif term in text:
                weight = field_weight * 0.72 * query_weight
            else:
                continue
            score += weight
            matched_terms.add(term)
            hits.append((weight, f"{FIELD_LABELS[field]} · {term}"))
    if not matched_terms:
        return 0.0, []

    if len(phrase) >= 3:
        if phrase in doc["fields"]["title"]:
            score += 8.0
        if phrase in doc["fields"]["id"]:
            score += 6.0
        if phrase in doc["fields"]["tags"]:
            score += 5.0
    score += 1.1 * len(matched_terms)

    # 合并同类理由，最多留四条最有力的
    hits.sort(key=lambda item: item[0], reverse=True)
    reasons: list[str] = []
    for _, label in hits:
        if label not in reasons:
            reasons.append(label)
        if len(reasons) >= 4:
            break
    return score, reasons


def search(query: str, limit: int = 20, dataset_type: str | None = None) -> dict[str, Any]:
    """在本地索引里做离线相关性检索。"""
    text = " ".join((query or "").split())
    if not text:
        raise ValueError("请输入检索关键词")
    if dataset_type is not None:
        dataset_type = str(dataset_type).strip().lower()
        dataset_type = TYPE_ALIASES.get(dataset_type, dataset_type)
        if dataset_type not in ALLOWED_TYPES:
            raise ValueError("未知的数据集类型过滤条件")
    try:
        limit = int(limit)
    except (TypeError, ValueError):
        limit = 20
    limit = max(1, min(limit, 50))

    meta, datasets, docs, load_error = _read_index()
    if datasets is None or docs is None or meta is None:
        if load_error:
            raise DatasetIndexError(load_error)
        raise DatasetIndexMissingError(
            "本地还没有 GEE 数据集索引，请先回到开始页的「GEE 凭证」里下载数据集索引。"
        )

    terms, phrase = _query_terms(text)
    scored: list[tuple[float, int, dict[str, Any], list[str]]] = []
    for index, (record, doc) in enumerate(zip(datasets, docs)):
        if dataset_type and record.get("type") != dataset_type:
            continue
        score, reasons = _score_doc(record, doc, terms, phrase)
        if score <= 0:
            continue
        priority = TYPE_PRIORITY.get(str(record.get("type")), 0)
        scored.append((score, priority, record, reasons))
    scored.sort(key=lambda item: (-item[0], -item[1], str(item[2].get("title", "")).lower()))

    results: list[dict[str, Any]] = []
    for score, _, record, reasons in scored[:limit]:
        item = dict(record)
        item["score"] = round(score, 2)
        item["match_reasons"] = reasons
        results.append(item)
    return {
        "query": text,
        "total": len(scored),
        "returned": len(results),
        "total_indexed": len(datasets),
        "updated_at": meta.get("updated_at"),
        "results": results,
    }