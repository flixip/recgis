"""DEM → 自包含 .mgterrain 地形文件 → quantized-mesh-1.0 地形瓦片（Cesium 原生地形）。

DEM 是数据源，地形是显式转换出来的产物：`convert_dem()` 把单波段 EPSG:4326 DEM
校验后写成自包含的 `.mgterrain` 文件（JSON 头 + 压缩 float32 高程格网），发布为
独立地形服务；瓦片按需由地形文件重采样到 129×129 顶点网格 → pymartini 三角化 →
quantized-mesh-encoder 编码。只生成 Cesium 真正请求的瓦片，不预生成整省高缩放瓦片；
生成结果既进内存 LRU，也落磁盘缓存（同一地形文件 + 同版本重复打开不再重算）。

两条必须守住的几何约定：
- quantized-mesh 的瓦片 y 是 TMS（0 在南），与 Cesium 请求参数一致；
- 网格顶点落在瓦片四条边上（半像元外扩采样），相邻瓦片共享边取到同一坐标的
  同一双线性插值结果；再叠加 Cesium 自己的裙边，拼缝处不会裂开。
"""
from __future__ import annotations

import gzip
import io
import json
import math
import os
import re
import struct
import threading
import uuid
import zlib
from collections import OrderedDict
from dataclasses import dataclass, replace
from functools import lru_cache
from pathlib import Path
from typing import Any

import numpy as np

# Cesium quantized-mesh 的顶点网格：grid_size - 1 必须是 2 的幂。
# 129 网格在 z10（约 20km 宽）相邻顶点间距约 150m，对 30m DEM 的立体地形足够；
# 257 网格会把每块瓦片顶到 6 万顶点 / 12 万三角形，CPU 浏览器渲染明显发沉。
GRID = 129
# 浏览器端 DEM 原生分辨率 30m 时约到 z11；更粗/更细的 DEM 自动升降，留上下限兜底
MIN_ZOOM_LIMIT = 6
MAX_ZOOM_LIMIT = 15
DEFAULT_MAX_ERROR = 3.0  # 三角化简允许的高程误差（米）
# z>=11 时网格已经很密（z12 约 38m 一个顶点），放宽到 8m 能把瓦片体积 / 三角形数减半，肉眼几乎不变
HIGH_ZOOM_MAX_ERROR = 8.0
MEM_CACHE_BYTES = 64 << 20
CACHE_VERSION = 4
TERRAIN_SUFFIX = ".mgterrain"
TERRAIN_MAGIC = b"MGTERRAIN1\n"
TERRAIN_VERSION = 1

_HOME = Path(__file__).resolve().parents[1] / ".minigis"


class TerrainError(ValueError):
    """DEM 地形相关的参数/能力问题：HTTP 层翻 422 或 503。"""


class TerrainUnsupported(TerrainError):
    """这份栅格不适合当地形（多波段 / 非经纬度 / 没有有效高程）。"""


class TerrainUnavailable(TerrainError):
    """后端缺少地形生成依赖（pymartini / quantized-mesh-encoder）。"""


@dataclass(frozen=True, slots=True)
class TerrainMeta:
    """一份 DEM 的静态信息。字段全部是内置类型，可 JSON 序列化、可做 lru 键。"""

    path: str
    mtime_ns: int
    size: int
    west: float
    south: float
    east: float
    north: float
    width: int
    height: int
    res_x: float
    res_y: float
    min_h: float
    max_h: float
    maxzoom: int
    valid_ratio: float

    @property
    def stamp(self) -> str:
        return f"{self.mtime_ns:x}-{self.size:x}"

    @property
    def bounds(self) -> tuple[float, float, float, float]:
        return (self.west, self.south, self.east, self.north)

    def to_dict(self) -> dict[str, Any]:
        return {
            "supported": True,
            "bounds": [[self.south, self.west], [self.north, self.east]],
            "elevation": {"min": round(self.min_h, 2), "max": round(self.max_h, 2)},
            "width": self.width,
            "height": self.height,
            "resolution": [round(self.res_x, 8), round(self.res_y, 8)],
            "maxzoom": self.maxzoom,
            "valid_ratio": round(self.valid_ratio, 4),
            "stamp": self.stamp,
        }


def cache_root() -> Path:
    """地形瓦片磁盘缓存目录；测试用 MINIGIS_TERRAIN_CACHE 指到 tmp。"""
    override = os.environ.get("MINIGIS_TERRAIN_CACHE")
    if override:
        return Path(override)
    home = os.environ.get("MINIGIS_HOME") or _HOME
    return Path(home).expanduser() / "terrain-cache"


def output_dir() -> Path:
    """DEM 转地形工具默认落盘目录：跟服务库同一个 `.minigis/terrain`。

    工具层不认识服务层，只负责把 `.mgterrain` 写到这里；发布成地形服务交给上层。
    """
    home = os.environ.get("MINIGIS_HOME") or _HOME
    return Path(home).expanduser() / "terrain"


def safe_name(name: str) -> str:
    """服务名/文件名共用的安全词干：去掉路径分隔符与空白，限长 40。"""
    return re.sub(r'[\\/:*?"<>|\s]+', "_", name).strip("._")[:40] or "terrain"


def output_path(directory: str | Path, base_name: str) -> Path:
    """给一次转换挑一个不覆盖旧文件的 `.mgterrain` 目标路径。"""
    folder = Path(directory)
    safe = safe_name(base_name)
    target = folder / f"{safe}{TERRAIN_SUFFIX}"
    if target.exists():
        target = folder / f"{safe}-{uuid.uuid4().hex[:6]}{TERRAIN_SUFFIX}"
    return target


def tile_bounds(z: int, x: int, y: int) -> tuple[float, float, float, float]:
    """TMS 瓦片（y=0 在南）的经纬度范围 (west, south, east, north)。"""
    nx = 1 << (z + 1)
    ny = 1 << z
    span_x = 360.0 / nx
    span_y = 180.0 / ny
    west = -180.0 + x * span_x
    south = -90.0 + y * span_y
    return west, south, west + span_x, south + span_y


def _maxzoom_for_res(res_x: float, res_y: float) -> int:
    """按 DEM 原始分辨率选择最大缩放级（瓦片顶点间距接近原始分辨率就停）。"""
    res_deg = max(res_x, res_y)
    spacing_base = 180.0 / (GRID - 1)
    ratio = spacing_base / (res_deg * 0.75)
    zoom = int(math.floor(math.log2(max(ratio, 1.0))))
    return max(MIN_ZOOM_LIMIT, min(MAX_ZOOM_LIMIT, zoom))


def _probe_dem_cached(path: str, mtime_ns: int, size: int) -> TerrainMeta:
    import rasterio
    from rasterio.enums import Resampling

    try:
        ds = rasterio.open(path)
    except Exception as exc:                                  # noqa: BLE001
        raise TerrainUnsupported(f"读不了这个 DEM：{exc}") from exc
    with ds:
        crs = ds.crs
        if crs is None:
            raise TerrainUnsupported("DEM 缺少坐标系，不能转地形")
        epsg = None
        try:
            epsg = crs.to_epsg()
        except Exception:                                     # noqa: BLE001
            epsg = None
        wgs84 = epsg == 4326 or (crs.is_geographic and "WGS 84" in crs.to_string())
        if not wgs84:
            raise TerrainUnsupported(
                f"DEM 转地形目前只支持 EPSG:4326 经纬度 DEM（当前是 {crs.to_string()}）")
        if ds.count != 1:
            raise TerrainUnsupported(f"DEM 需要单波段栅格（当前 {ds.count} 个波段）")
        dtype = np.dtype(ds.dtypes[0])
        if not np.issubdtype(dtype, np.number):
            raise TerrainUnsupported(f"DEM 波段不是数值类型（{ds.dtypes[0]}）")

        sample = (128, 128)
        try:
            arr = ds.read(1, out_shape=sample, resampling=Resampling.nearest)
            mask = ds.read_masks(1, out_shape=sample, resampling=Resampling.nearest) > 0
        except Exception as exc:                              # noqa: BLE001
            raise TerrainUnsupported(f"采样 DEM 失败：{exc}") from exc
        if np.issubdtype(arr.dtype, np.floating):
            mask &= np.isfinite(arr)
        if ds.nodata is not None:
            mask &= arr != ds.nodata
        if not mask.any():
            raise TerrainUnsupported("DEM 里没有有效的高程像元（整幅都是 nodata）")

        values = arr[mask].astype(np.float64)
        min_h = float(np.min(values))
        max_h = float(np.max(values))
        if not (math.isfinite(min_h) and math.isfinite(max_h)):
            raise TerrainUnsupported("DEM 高程里出现非有限值")

        west, south, east, north = (float(v) for v in ds.bounds)
        if not (east > west and north > south):
            raise TerrainUnsupported("DEM 的地理范围不合法")
        res_x = abs(float(ds.transform.a)) or 1.0 / 3600.0
        res_y = abs(float(ds.transform.e)) or res_x

        return TerrainMeta(
            path=path, mtime_ns=int(mtime_ns), size=int(size),
            west=west, south=south, east=east, north=north,
            width=int(ds.width), height=int(ds.height),
            res_x=res_x, res_y=res_y, min_h=min_h, max_h=max_h,
            maxzoom=_maxzoom_for_res(res_x, res_y), valid_ratio=float(mask.mean()),
        )


@lru_cache(maxsize=32)
def _probe_dem_for(path: str, mtime_ns: int, size: int) -> TerrainMeta:
    return _probe_dem_cached(path, mtime_ns, size)


def is_terrain_file(path: str | Path) -> bool:
    return str(path).lower().endswith(TERRAIN_SUFFIX)


def _read_header(path: str) -> dict[str, Any]:
    """只读 .mgterrain 的 JSON 头，不解压高程格网。"""
    try:
        with open(path, "rb") as fh:
            if fh.read(len(TERRAIN_MAGIC)) != TERRAIN_MAGIC:
                raise TerrainUnsupported("不是 recgis 地形文件（缺少 .mgterrain 文件头）")
            raw_len = fh.read(4)
            if len(raw_len) != 4:
                raise TerrainUnsupported("地形文件不完整（缺少头部长度）")
            header_len = struct.unpack("<I", raw_len)[0]
            raw = fh.read(header_len)
        header = json.loads(raw.decode("utf-8"))
        if not isinstance(header, dict) or header.get("version") != TERRAIN_VERSION:
            raise TerrainUnsupported("地形文件版本不受支持，请重新用 DEM 转地形生成")
        return header
    except TerrainUnsupported:
        raise
    except Exception as exc:                                  # noqa: BLE001
        raise TerrainUnsupported(f"读不了这个地形文件：{exc}") from exc


@lru_cache(maxsize=32)
def _probe_terrain_cached(path: str, mtime_ns: int, size: int) -> TerrainMeta:
    header = _read_header(path)
    try:
        west, south, east, north = (float(v) for v in header["bounds"])
        return TerrainMeta(
            path=path, mtime_ns=int(mtime_ns), size=int(size),
            west=west, south=south, east=east, north=north,
            width=int(header["width"]), height=int(header["height"]),
            res_x=float(header["res_x"]), res_y=float(header["res_y"]),
            min_h=float(header["min_h"]), max_h=float(header["max_h"]),
            maxzoom=int(header["maxzoom"]),
            valid_ratio=float(header.get("valid_ratio") or 1.0),
        )
    except (KeyError, TypeError, ValueError) as exc:
        raise TerrainUnsupported(f"地形文件头缺少必要字段：{exc}") from exc


@lru_cache(maxsize=2)
def _container_cached(path: str, mtime_ns: int, size: int) -> tuple[dict[str, Any], np.ndarray]:
    """把 .mgterrain 读成 float32 高程格网（无效像元为 NaN）；按文件 stat 缓存少量。"""
    header = _read_header(path)
    try:
        with open(path, "rb") as fh:
            fh.read(len(TERRAIN_MAGIC))
            header_len = struct.unpack("<I", fh.read(4))[0]
            fh.read(header_len)
            blob = fh.read()
        raw = zlib.decompress(blob)
        height, width = int(header["height"]), int(header["width"])
        if len(raw) != height * width * 4:
            raise ValueError("高程格网长度与文件头不一致")
        data = np.frombuffer(raw, dtype="<f4").reshape(height, width)
        return header, data
    except TerrainUnsupported:
        raise
    except Exception as exc:                                  # noqa: BLE001
        raise TerrainUnsupported(f"读不了这个地形文件：{exc}") from exc


def _probe_terrain_for(path: str, mtime_ns: int, size: int) -> TerrainMeta:
    return _probe_terrain_cached(path, mtime_ns, size)


def probe_dem(path: str | Path) -> TerrainMeta:
    """检查一份 DEM 栅格能不能转地形；不适合时抛 TerrainUnsupported / TerrainError。"""
    p = Path(path).expanduser().resolve()
    try:
        st = p.stat()
    except OSError as exc:
        raise TerrainError(f"DEM 文件不存在或读不了：{p.name}") from exc
    return _probe_dem_for(str(p), st.st_mtime_ns, st.st_size)


def probe(path: str | Path) -> TerrainMeta:
    """检查地形文件或 DEM；.mgterrain 读文件头，其余按 DEM 栅格探测。"""
    p = Path(path).expanduser().resolve()
    try:
        st = p.stat()
    except OSError as exc:
        raise TerrainError(f"文件不存在或读不了：{p.name}") from exc
    if is_terrain_file(p):
        return _probe_terrain_for(str(p), st.st_mtime_ns, st.st_size)
    return _probe_dem_for(str(p), st.st_mtime_ns, st.st_size)


def _availability_from_mask(mask: np.ndarray, meta: TerrainMeta) -> tuple[tuple[tuple[int, int, int, int], ...], ...]:
    """由粗抽样有效掩膜算出每级 TMS 可用瓦片区间（按行合并连续 x）。"""
    size_y, size_x = mask.shape
    rows, cols = np.nonzero(mask)
    if len(rows) == 0:
        return tuple(() for _ in range(meta.maxzoom + 1))
    lons = meta.west + (cols + 0.5) / size_x * (meta.east - meta.west)
    lats = meta.north - (rows + 0.5) / size_y * (meta.north - meta.south)

    levels: list[tuple[tuple[int, int, int, int], ...]] = []
    for z in range(meta.maxzoom + 1):
        nx = 1 << (z + 1)
        ny = 1 << z
        tx = np.clip(((lons + 180.0) / 360.0 * nx).astype(np.int64), 0, nx - 1)
        ty = np.clip(((lats + 90.0) / 180.0 * ny).astype(np.int64), 0, ny - 1)
        keys = np.unique(ty * nx + tx)          # 先按 ty 再按 tx 排好
        ranges: list[tuple[int, int, int, int]] = []
        cur_y: int | None = None
        start_x = prev_x = 0
        for key in keys.tolist():
            row_y, col_x = divmod(key, nx)
            if cur_y is None or row_y != cur_y or col_x != prev_x + 1:
                if cur_y is not None:
                    ranges.append((start_x, cur_y, prev_x, cur_y))
                start_x = col_x
                cur_y = row_y
            prev_x = col_x
        if cur_y is not None:
            ranges.append((start_x, cur_y, prev_x, cur_y))
        levels.append(tuple(ranges))
    return tuple(levels)


def _sample_mask(mask: np.ndarray, size: int = 256) -> np.ndarray:
    h, w = mask.shape
    if h == 0 or w == 0:
        return np.zeros((0, 0), dtype=bool)
    rows = np.clip(((np.arange(size) + 0.5) * h / size).astype(np.int64), 0, h - 1)
    cols = np.clip(((np.arange(size) + 0.5) * w / size).astype(np.int64), 0, w - 1)
    return mask[np.ix_(rows, cols)]


def _parse_available(raw: Any, maxzoom: int) -> tuple[tuple[tuple[int, int, int, int], ...], ...]:
    levels: list[tuple[tuple[int, int, int, int], ...]] = []
    rows = raw if isinstance(raw, list) else []
    for z in range(maxzoom + 1):
        level = rows[z] if z < len(rows) and isinstance(rows[z], list) else []
        parsed: list[tuple[int, int, int, int]] = []
        for item in level:
            if isinstance(item, (list, tuple)) and len(item) == 4:
                parsed.append((int(item[0]), int(item[1]), int(item[2]), int(item[3])))
        levels.append(tuple(parsed))
    return tuple(levels)


@lru_cache(maxsize=16)
def availability(meta: TerrainMeta) -> tuple[tuple[tuple[int, int, int, int], ...], ...]:
    """每级缩放有哪些 TMS 瓦片有有效高程（合并成 [startX, startY, endX, endY] 区间）。

    .mgterrain 在转换时已把可用区间写进文件头，这里直接读回来；
    旧 DEM 栅格（仅测试/兼容路径）才现场粗抽样计算。
    """
    if is_terrain_file(meta.path):
        try:
            header = _read_header(meta.path)
        except TerrainUnsupported:
            return tuple(() for _ in range(meta.maxzoom + 1))
        return _parse_available(header.get("available"), meta.maxzoom)

    import rasterio
    from rasterio.enums import Resampling

    size = 256
    with rasterio.open(meta.path) as ds:
        arr = ds.read(1, out_shape=(size, size), resampling=Resampling.nearest)
        mask = ds.read_masks(1, out_shape=(size, size), resampling=Resampling.nearest) > 0
        if np.issubdtype(arr.dtype, np.floating):
            mask &= np.isfinite(arr)
        if ds.nodata is not None:
            mask &= arr != ds.nodata
    return _availability_from_mask(mask, meta)


def convert_dem(source: str | Path, target: str | Path) -> TerrainMeta:
    """把单波段 EPSG:4326 DEM 转成自包含 `.mgterrain` 地形文件（JSON 头 + 压缩格网）。

    直读整幅 DEM 并转成 float32（无效像元写 NaN），统计真实高程范围与有效掩膜，
    把可用瓦片区间一并冻结进文件头；之后即使原 DEM 被挪走/删掉，地形服务仍可用。
    """
    import rasterio

    src = Path(source).expanduser().resolve()
    meta = probe_dem(src)
    try:
        with rasterio.open(src) as ds:
            arr = ds.read(1)
            mask = ds.read_masks(1) > 0
            nodata = ds.nodata
    except Exception as exc:                                  # noqa: BLE001
        raise TerrainUnsupported(f"读取 DEM 失败：{exc}") from exc
    if np.issubdtype(arr.dtype, np.floating):
        mask &= np.isfinite(arr)
    if nodata is not None:
        mask &= arr != nodata
    if not mask.any():
        raise TerrainUnsupported("DEM 里没有有效的高程像元（整幅都是 nodata）")

    values = arr[mask].astype(np.float64)
    min_h = float(np.min(values))
    max_h = float(np.max(values))
    if not (math.isfinite(min_h) and math.isfinite(max_h)):
        raise TerrainUnsupported("DEM 高程里出现非有限值")
    data = arr.astype(np.float32, copy=True)
    data[~mask] = np.nan

    exact = replace(meta, min_h=min_h, max_h=max_h, valid_ratio=float(mask.mean()))
    levels = _availability_from_mask(_sample_mask(mask, 256), exact)
    header = {
        "format": "recgis-terrain",
        "version": TERRAIN_VERSION,
        "bounds": [exact.west, exact.south, exact.east, exact.north],
        "width": exact.width,
        "height": exact.height,
        "res_x": exact.res_x,
        "res_y": exact.res_y,
        "min_h": min_h,
        "max_h": max_h,
        "maxzoom": exact.maxzoom,
        "valid_ratio": exact.valid_ratio,
        "available": [[list(item) for item in level] for level in levels],
        "source": src.name,
    }
    payload = json.dumps(header, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    blob = zlib.compress(np.ascontiguousarray(data).tobytes(order="C"), level=6)

    dst = Path(target).expanduser().resolve()
    dst.parent.mkdir(parents=True, exist_ok=True)
    tmp = dst.with_name(dst.name + f".{os.getpid()}.{threading.get_ident()}.tmp")
    try:
        with open(tmp, "wb") as fh:
            fh.write(TERRAIN_MAGIC)
            fh.write(struct.pack("<I", len(payload)))
            fh.write(payload)
            fh.write(blob)
        os.replace(tmp, dst)
    except OSError as exc:
        try:
            tmp.unlink(missing_ok=True)
        except OSError:
            pass
        raise TerrainError(f"写入地形文件失败：{exc}") from exc
    return probe(dst)


def layer_json(meta: TerrainMeta, *, rev: int = 0, name: str = "") -> dict[str, Any]:
    """CesiumTerrainProvider.fromUrl 读的 layer.json（瓦片地址相对 layer.json 所在目录）。"""
    levels = availability(meta)
    return {
        "tilejson": "3.0.0",
        "name": name or Path(meta.path).stem,
        "description": "recgis DEM terrain (quantized-mesh-1.0)",
        "version": "1.0.0",
        "format": "quantized-mesh-1.0",
        "scheme": "tms",
        "projection": "EPSG:4326",
        "bounds": [meta.west, meta.south, meta.east, meta.north],
        "minzoom": 0,
        "maxzoom": meta.maxzoom,
        "tiles": [f"{{z}}/{{x}}/{{y}}.terrain?rev={int(rev)}&m={meta.stamp}"],
        "extensions": ["octvertexnormals"],
        # Cesium 1.148 的 TerrainProviderBuilder 按 range.startX/startY/endX/endY
        # 读取可用瓦片区间；用 [sx, sy, ex, ey] 数组会让 availability 解析为空，
        # provider 认为没有任何瓦片可用，于是根本不发瓦片请求。
        "available": [
            [
                {"startX": sx, "startY": sy, "endX": ex, "endY": ey}
                for sx, sy, ex, ey in level
            ]
            for level in levels
        ],
    }


def _read_grid_packed(meta: TerrainMeta, bounds: tuple[float, float, float, float]) -> np.ndarray | None:
    """从 .mgterrain 文件头 + 压缩格网直接双线性采样成 GRID×GRID 高程网格。

    网格采样点落在瓦片四条边上（与旧 GDAL 窗口读法同一坐标约定），相邻瓦片共享边同高；
    无效像元（NaN）和范围外一律填 0m，空洞不参与起伏、也不会出现深坑或假高原。
    """
    west, south, east, north = bounds
    if (east <= meta.west or west >= meta.east
            or north <= meta.south or south >= meta.north):
        return None
    try:
        _header, data = _container_cached(meta.path, meta.mtime_ns, meta.size)
    except TerrainUnsupported as exc:
        raise TerrainError(str(exc)) from exc
    height, width = data.shape
    g = GRID
    lons = np.linspace(west, east, g, dtype=np.float64)
    lats = np.linspace(north, south, g, dtype=np.float64)
    fx = (lons - meta.west) / meta.res_x - 0.5
    fy = (meta.north - lats) / meta.res_y - 0.5
    inside_x = (fx >= 0.0) & (fx <= width - 1)
    inside_y = (fy >= 0.0) & (fy <= height - 1)
    if not inside_x.any() or not inside_y.any():
        return None

    x0 = np.floor(fx).astype(np.int64)
    y0 = np.floor(fy).astype(np.int64)
    wx = np.clip(fx - x0, 0.0, 1.0)
    wy = np.clip(fy - y0, 0.0, 1.0)
    x0c = np.clip(x0, 0, width - 1)
    x1c = np.clip(x0 + 1, 0, width - 1)
    y0c = np.clip(y0, 0, height - 1)
    y1c = np.clip(y0 + 1, 0, height - 1)

    valid_src = np.isfinite(data)
    filled = data if bool(valid_src.all()) else np.where(valid_src, data, 0.0).astype(np.float32)
    nearest_x = np.clip(np.floor(fx + 0.5).astype(np.int64), 0, width - 1)
    nearest_y = np.clip(np.floor(fy + 0.5).astype(np.int64), 0, height - 1)
    valid = valid_src[np.ix_(nearest_y, nearest_x)] & inside_y[:, None] & inside_x[None, :]

    v00 = filled[np.ix_(y0c, x0c)]
    v01 = filled[np.ix_(y0c, x1c)]
    v10 = filled[np.ix_(y1c, x0c)]
    v11 = filled[np.ix_(y1c, x1c)]
    wx_row = wx[None, :]
    wy_col = wy[:, None]
    sampled = ((v00 * (1.0 - wx_row) + v01 * wx_row) * (1.0 - wy_col)
               + (v10 * (1.0 - wx_row) + v11 * wx_row) * wy_col)
    if not valid.any():
        return None
    return np.ascontiguousarray(np.where(valid, sampled, 0.0), dtype=np.float32)


def _read_grid(meta: TerrainMeta, bounds: tuple[float, float, float, float]) -> np.ndarray | None:
    if is_terrain_file(meta.path):
        return _read_grid_packed(meta, bounds)
    return _read_grid_dem(meta, bounds)


def _read_grid_dem(meta: TerrainMeta, bounds: tuple[float, float, float, float]) -> np.ndarray | None:
    """把瓦片范围重采样成 GRID×GRID 高程网格（当前 129×129）；nodata/范围外填 0m（不参与三角化的空洞）。

    窗口外扩半像元，让 GRID 个采样点正好落在瓦片四条边上（相邻瓦片共享边同高）。
    直接窗口读走 GDAL 概览（几十毫秒）；nodata 用 nearest 掩膜 + 合法高程范围双重拦截，
    避免双线性把 nodata 哨兵值（如 -32768）混进有效高程。
    """
    import rasterio
    from rasterio.enums import Resampling
    from rasterio.windows import from_bounds

    west, south, east, north = bounds
    if (east <= meta.west or west >= meta.east
            or north <= meta.south or south >= meta.north):
        return None
    g = GRID
    dx = (east - west) / (g - 1)
    dy = (north - south) / (g - 1)
    with rasterio.open(meta.path) as ds:
        dtype = np.dtype(ds.dtypes[0])
        fill = ds.nodata if ds.nodata is not None else (
            np.iinfo(dtype).min if np.issubdtype(dtype, np.integer) else -1e30)
        window = from_bounds(west - dx / 2, south - dy / 2,
                             east + dx / 2, north + dy / 2, ds.transform)
        try:
            arr = ds.read(1, window=window, out_shape=(g, g),
                          resampling=Resampling.bilinear, boundless=True, fill_value=fill)
            near = ds.read(1, window=window, out_shape=(g, g),
                           resampling=Resampling.nearest, boundless=True, fill_value=fill)
        except Exception as exc:                              # noqa: BLE001
            raise TerrainError(f"读取 DEM 窗口失败：{exc}") from exc

        data = arr.astype(np.float32)
        valid = near != fill
        if ds.nodata is not None:
            valid &= near != ds.nodata
        margin = max(1.0, (meta.max_h - meta.min_h) * 1e-3)
        valid &= np.isfinite(data) & (data >= meta.min_h - margin) & (data <= meta.max_h + margin)
        if not valid.any():
            return None
        # 省界/数据边界之外填 0m：地形在有效范围内起伏，范围外贴着椭球面，
        # 不会出现 -32768 的深坑，也不会留下整块方形的假高原。
        return np.ascontiguousarray(np.where(valid, data, 0.0), dtype=np.float32)


def _martini():
    try:
        from pymartini import Martini
    except ImportError as exc:
        raise TerrainUnavailable(
            "缺少地形生成依赖 pymartini（pip install pymartini quantized-mesh-encoder）") from exc
    local = getattr(_martini, "_local", None)
    if local is None:
        local = threading.local()
        _martini._local = local                              # type: ignore[attr-defined]
    instance = getattr(local, "instance", None)
    if instance is None:
        instance = Martini(GRID)
        local.instance = instance
    return instance


def build_tile(meta: TerrainMeta, z: int, x: int, y: int,
               *, max_error: float = DEFAULT_MAX_ERROR) -> bytes | None:
    """生成一块未压缩的 quantized-mesh-1.0 字节；范围外/全 nodata 返回 None。"""
    if z < 0 or z > meta.maxzoom:
        return None
    bounds = tile_bounds(z, x, y)
    west, south, east, north = bounds
    # 粗缩放级的一块瓦片覆盖范围很大（z0 是 360°×180°），129×129 采样点可能
    # 一个都没落进 DEM，但瓦片范围与数据范围相交：这时给一块贴椭球面的平面网格，
    # 让父瓦片存在、Cesium 才能继续细分到有真实高程的子瓦片，而不是在根节点 404。
    if (east <= meta.west or west >= meta.east
            or north <= meta.south or south >= meta.north):
        return None
    data = _read_grid(meta, bounds)
    if data is None:
        data = np.zeros((GRID, GRID), dtype=np.float32)

    try:
        from pymartini import rescale_positions
        from quantized_mesh_encoder import WGS84, VertexNormalsExtension, encode
    except ImportError as exc:
        raise TerrainUnavailable(
            "缺少地形生成依赖（pip install pymartini quantized-mesh-encoder）") from exc
    martini = _martini()
    tile = martini.create_tile(data)
    vertices, triangles = tile.get_mesh(max_error)
    if len(triangles) == 0:
        return None
    positions = rescale_positions(vertices, data, bounds=(west, south, east, north), flip_y=True)
    positions = np.asarray(positions, dtype=np.float32)
    indices = np.asarray(triangles, dtype=np.uint32)

    # 保证从上看是逆时针（法线朝外）；翻转编码器/引擎任何一边都不至于背面剔除
    tri_xy = positions[:, :2][indices]
    area = ((tri_xy[:, 1, 0] - tri_xy[:, 0, 0]) * (tri_xy[:, 2, 1] - tri_xy[:, 0, 1])
            - (tri_xy[:, 2, 0] - tri_xy[:, 0, 0]) * (tri_xy[:, 1, 1] - tri_xy[:, 0, 1]))
    negative = area < 0
    if negative.any():
        indices = indices.copy()
        indices[negative] = indices[negative][:, [0, 2, 1]]

    ext = VertexNormalsExtension(indices=indices, positions=positions, ellipsoid=WGS84)
    buf = io.BytesIO()
    encode(buf, positions, indices, bounds=(west, south, east, north), extensions=(ext,))
    return buf.getvalue()


# ---------------------------------------------------------------- 瓦片缓存（内存 + 磁盘）

_MEM: "OrderedDict[tuple[Any, ...], bytes]" = OrderedDict()
_MEM_BYTES = 0
_MEM_LOCK = threading.Lock()
_KEY_LOCKS: dict[tuple[Any, ...], threading.Lock] = {}
_KEY_LOCKS_GUARD = threading.Lock()


def clear_memory_cache() -> None:
    global _MEM_BYTES
    with _MEM_LOCK:
        _MEM.clear()
        _MEM_BYTES = 0
    _container_cached.cache_clear()


def _mem_get(key: tuple[Any, ...]) -> bytes | None:
    global _MEM_BYTES
    with _MEM_LOCK:
        value = _MEM.get(key)
        if value is not None:
            _MEM.move_to_end(key)
        return value


def _mem_put(key: tuple[Any, ...], value: bytes) -> None:
    global _MEM_BYTES
    with _MEM_LOCK:
        if key in _MEM:
            _MEM_BYTES -= len(_MEM.pop(key))
        _MEM[key] = value
        _MEM_BYTES += len(value)
        while _MEM_BYTES > MEM_CACHE_BYTES and _MEM:
            _, dropped = _MEM.popitem(last=False)
            _MEM_BYTES -= len(dropped)


def _key_lock(key: tuple[Any, ...]) -> threading.Lock:
    with _KEY_LOCKS_GUARD:
        lock = _KEY_LOCKS.get(key)
        if lock is None:
            lock = threading.Lock()
            _KEY_LOCKS[key] = lock
        return lock


def _disk_path(meta: TerrainMeta, sid: str | None, z: int, x: int, y: int) -> Path:
    safe = "".join(ch if ch.isalnum() or ch in "-_" else "_" for ch in (sid or "dem"))[:48] or "dem"
    return (cache_root() / "terrain" / safe
            / f"v{CACHE_VERSION}-{meta.stamp}" / str(z) / f"{x}_{y}.terrain.gz")


def tile_gzip(meta: TerrainMeta, z: int, x: int, y: int, *,
              sid: str | None = None) -> bytes | None:
    """取一块 gzip 压缩后的 quantized-mesh 字节；没有数据返回 None。"""
    if z < 0 or z > meta.maxzoom:
        return None
    key = ("terrain", meta.path, meta.stamp, z, x, y)
    hit = _mem_get(key)
    if hit is not None:
        return hit

    path = _disk_path(meta, sid, z, x, y)
    with _key_lock(key):
        hit = _mem_get(key)
        if hit is not None:
            return hit
        try:
            cached = path.read_bytes()
        except OSError:
            cached = None
        if cached is not None:
            _mem_put(key, cached)
            return cached

        raw = build_tile(meta, z, x, y,
                         max_error=HIGH_ZOOM_MAX_ERROR if z >= 11 else DEFAULT_MAX_ERROR)
        if raw is None:
            return None
        packed = gzip.compress(raw, compresslevel=6)
        try:
            path.parent.mkdir(parents=True, exist_ok=True)
            tmp = path.with_name(path.name + f".{os.getpid()}.{threading.get_ident()}.tmp")
            tmp.write_bytes(packed)
            os.replace(tmp, path)
        except OSError:
            pass                                      # 磁盘缓存写失败不影响出瓦片
        _mem_put(key, packed)
        return packed