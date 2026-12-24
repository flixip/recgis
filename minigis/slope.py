"""DEM → 坡度 GeoTIFF（度）。

显式转换：输入一份单波段 DEM，输出一份独立的 `*_slope.tif`，不动源。
坡度用 3×3 中心差分（Zevenbergen & Thorne 1987 的做法）：

    dz/dx = (z[r, c+1] - z[r, c-1]) / (2 * dx)
    dz/dy = (z[r+1, c] - z[r-1, c]) / (2 * dy)
    slope = atan(hypot(dz/dx, dz/dy)) 转成度

水平距离按坐标系换算成米：
- 经纬度栅格：纬向每度 111320 m；经向每度乘 cos(纬度)，d x 随行变化；
- 投影栅格：按 CRS 线性单位换算成米（米制通常就是 1）。

无效像元（nodata / 非有限值）及其上下左右邻域写成 nodata；
产物是 float32、平铺 + DEFLATE 压缩的 GeoTIFF，内嵌 2/4/8/16 级概览，
可直接作为栅格发布成服务，也可继续用「转 COG」重排。
"""
from __future__ import annotations

import math
import os
from dataclasses import dataclass
from pathlib import Path
from typing import Any

import numpy as np

NODATA = -9999.0
METERS_PER_DEGREE = 111320.0
OVERVIEW_FACTORS = (2, 4, 8, 16)
LARGE_PIXELS = 50_000_000


class SlopeError(ValueError):
    """输入不是能算坡度的 DEM，或目标路径不可写。"""


class SlopeUnsupported(SlopeError):
    """栅格结构不适合算坡度（多波段 / 无坐标系 / 带旋转 / 太小）。"""


@dataclass(frozen=True, slots=True)
class DemMeta:
    path: str
    width: int
    height: int
    dtype: str
    crs: str
    geographic: bool
    bounds: tuple[float, float, float, float]
    resolution: tuple[float, float]
    elevation_min: float
    elevation_max: float
    valid_ratio: float

    def to_dict(self) -> dict[str, Any]:
        west, south, east, north = self.bounds
        return {
            "width": self.width,
            "height": self.height,
            "crs": self.crs,
            "geographic": self.geographic,
            "bounds": [[south, west], [north, east]],
            "resolution": [self.resolution[0], self.resolution[1]],
            "elevation": {"min": round(self.elevation_min, 2),
                          "max": round(self.elevation_max, 2)},
            "pixels": self.width * self.height,
            "valid_ratio": round(self.valid_ratio, 4),
            "dtype": self.dtype,
        }


def probe_dem(path: str | Path) -> DemMeta:
    """检查一份栅格能不能算坡度；不适合时抛 SlopeError / SlopeUnsupported。"""
    import rasterio
    from rasterio.enums import Resampling

    p = Path(path).expanduser()
    try:
        st = p.stat()
    except OSError as exc:
        raise SlopeError(f"DEM 文件不存在或读不了：{p.name}") from exc

    try:
        ds = rasterio.open(p)
    except Exception as exc:                                  # noqa: BLE001
        raise SlopeUnsupported(f"打不开，不是能读的栅格：{exc}") from exc
    with ds:
        if ds.crs is None:
            raise SlopeUnsupported("DEM 缺少坐标系，不能算坡度")
        transform = ds.transform
        if abs(transform.b) > 1e-12 or abs(transform.d) > 1e-12:
            raise SlopeUnsupported("DEM 带旋转（非北朝上），目前不能算坡度")
        if ds.count != 1:
            raise SlopeUnsupported(f"坡度需要单波段 DEM（当前 {ds.count} 个波段）")
        dtype = np.dtype(ds.dtypes[0])
        if not np.issubdtype(dtype, np.number):
            raise SlopeUnsupported(f"DEM 波段不是数值类型（{ds.dtypes[0]}）")
        if ds.width < 3 or ds.height < 3:
            raise SlopeUnsupported(f"DEM 太小（{ds.width}×{ds.height}），至少 3×3 像元才够算坡度")

        sample = (128, 128)
        try:
            arr = ds.read(1, out_shape=sample, resampling=Resampling.nearest)
            mask = ds.read_masks(1, out_shape=sample, resampling=Resampling.nearest) > 0
        except Exception as exc:                              # noqa: BLE001
            raise SlopeUnsupported(f"采样 DEM 失败：{exc}") from exc
        if np.issubdtype(arr.dtype, np.floating):
            mask &= np.isfinite(arr)
        if ds.nodata is not None and np.isfinite(ds.nodata):
            mask &= arr != ds.nodata
        if not mask.any():
            raise SlopeUnsupported("DEM 里没有有效的高程像元（整幅都是 nodata）")
        values = arr[mask].astype(np.float64)
        low = float(np.min(values))
        high = float(np.max(values))
        if not (math.isfinite(low) and math.isfinite(high)):
            raise SlopeUnsupported("DEM 高程里出现非有限值")

        west, south, east, north = (float(v) for v in ds.bounds)
        if not (east > west and north > south):
            raise SlopeUnsupported("DEM 的地理范围不合法")
        crs = ds.crs.to_string()
        return DemMeta(
            path=str(p.resolve()),
            width=int(ds.width), height=int(ds.height),
            dtype=str(ds.dtypes[0]), crs=crs, geographic=bool(ds.crs.is_geographic),
            bounds=(west, south, east, north),
            resolution=(abs(float(transform.a)), abs(float(transform.e))),
            elevation_min=low, elevation_max=high,
            valid_ratio=float(mask.mean()),
        )


def _linear_factor(crs: Any) -> float:
    """投影坐标系的水平单位换算成米（米制 = 1；英尺等按 CRS 给的比例）。"""
    try:
        factor = float(crs.linear_units_factor[1])
        return factor if math.isfinite(factor) and factor > 0 else 1.0
    except Exception:                                         # noqa: BLE001
        return 1.0


def _slope_degrees(z: np.ndarray, valid: np.ndarray, transform: Any, crs: Any) -> np.ndarray:
    """3×3 中心差分算坡度（度）；无效像元及上下左右邻域按 NaN 返回。"""
    height, width = z.shape
    zp = np.pad(z, 1, mode="edge")
    left = zp[1:-1, :-2]
    right = zp[1:-1, 2:]
    up = zp[:-2, 1:-1]
    down = zp[2:, 1:-1]

    if crs.is_geographic:
        lat = transform.f + (np.arange(height, dtype=np.float64) + 0.5) * transform.e
        cos_lat = np.maximum(np.cos(np.deg2rad(lat)), 1e-6)
        dx = (abs(float(transform.a)) * METERS_PER_DEGREE * cos_lat).astype(np.float32)[:, None]
        dx = np.maximum(dx, np.float32(1e-6))
        dy = max(abs(float(transform.e)) * METERS_PER_DEGREE, 1e-6)
        dzdx = (right - left) / (np.float32(2.0) * dx)
    else:
        factor = _linear_factor(crs)
        dx_m = max(abs(float(transform.a)) * factor, 1e-6)
        dy = max(abs(float(transform.e)) * factor, 1e-6)
        dzdx = (right - left) / np.float32(2.0 * dx_m)

    dzdy = (down - up) / np.float32(2.0 * dy)
    slope = np.degrees(np.arctan(np.hypot(dzdx, dzdy))).astype(np.float32)

    vp = np.pad(valid, 1, mode="edge")
    near = (vp[1:-1, 1:-1] & vp[1:-1, :-2] & vp[1:-1, 2:]
            & vp[:-2, 1:-1] & vp[2:, 1:-1])
    slope[~near] = np.nan
    return slope


def _render_config(p98: float) -> dict[str, Any]:
    """坡度服务默认渲染：turbo 连续色带，0 起、上界取 p98 向上取整到 5°。"""
    high = max(5.0, min(90.0, math.ceil(max(p98, 0.0) / 5.0) * 5.0))
    return {
        "mode": "continuous",
        "bidx": [1],
        "colormap": "turbo",
        "rescale": f"0:{high:g}",
    }


def compute(source: str | Path, target: str | Path, *, overwrite: bool = False,
            report: Any = None) -> dict[str, Any]:
    """从 DEM 算坡度并写出独立 GeoTIFF，返回结果 DTO。"""
    import rasterio
    from rasterio.enums import Resampling

    src = Path(source).expanduser().resolve()
    dst = Path(target).expanduser()
    if src == dst:
        raise SlopeError("目标就是源文件本身：换一个名字，或者换一个目录")
    if dst.exists() and not overwrite:
        raise SlopeError(f"{dst.name} 已存在：勾上「覆盖」才会重写它")

    notify = report or (lambda step, pct: None)
    notify("读取 DEM", 8)
    with rasterio.open(src) as ds:
        meta = probe_dem(src)
        z_raw = ds.read(1)
        valid = ds.read_masks(1) > 0
        nodata = ds.nodata
        if np.issubdtype(z_raw.dtype, np.floating):
            valid &= np.isfinite(z_raw)
        if nodata is not None and math.isfinite(float(nodata)):
            valid &= z_raw != nodata
        z = np.where(valid, z_raw, 0).astype(np.float32, copy=False)
        transform = ds.transform
        crs = ds.crs
        profile = ds.profile.copy()

    notify("计算坡度", 38)
    slope = _slope_degrees(z, valid, transform, crs)
    resolved = np.isfinite(slope)
    if not resolved.any():
        raise SlopeError("整幅都没有能算坡度的有效像元")
    values = slope[resolved]
    p2, p50, p98 = (float(v) for v in np.percentile(values, (2, 50, 98)))
    stats = {
        "min": round(float(values.min()), 3),
        "max": round(float(values.max()), 3),
        "mean": round(float(values.mean()), 3),
        "p2": round(p2, 3),
        "p50": round(p50, 3),
        "p98": round(p98, 3),
        "valid_ratio": round(float(resolved.mean()), 4),
    }
    slope[~resolved] = NODATA

    dst.parent.mkdir(parents=True, exist_ok=True)
    temp = dst.with_name(f".{dst.name}.tmp.tif")
    notify("写入坡度 GeoTIFF", 68)
    profile.update({
        "driver": "GTiff", "width": int(slope.shape[1]), "height": int(slope.shape[0]),
        "count": 1, "dtype": "float32", "crs": crs, "transform": transform,
        "nodata": NODATA, "tiled": True, "blockxsize": 512, "blockysize": 512,
        "compress": "DEFLATE", "predictor": 2, "zlevel": 6,
        "bigtiff": "IF_SAFER", "num_threads": "ALL_CPUS",
    })
    for key in ("photometric", "colorinterp", "interleave"):
        profile.pop(key, None)
    try:
        with rasterio.open(temp, "w", **profile) as out:
            out.write(slope, 1)
            out.set_band_description(1, "Slope (degrees)")
            out.update_tags(
                SLOPE_METHOD="central-difference",
                SLOPE_UNIT="degree",
                SLOPE_SOURCE=src.name,
            )
            notify("建概览", 86)
            out.build_overviews(list(OVERVIEW_FACTORS), Resampling.average)
            out.update_tags(ns="rio_overview", resampling="average")
        os.replace(temp, dst)
    finally:
        if temp.exists():
            try:
                temp.unlink()
            except OSError:
                pass

    notify("完成", 100)
    return {
        "source": src.as_posix(),
        "target": dst.as_posix(),
        "dir": dst.parent.as_posix(),
        "file": dst.name,
        "size": dst.stat().st_size,
        "width": meta.width,
        "height": meta.height,
        "crs": meta.crs,
        "bounds": meta.to_dict()["bounds"],
        "elevation": meta.to_dict()["elevation"],
        "unit": "degree",
        "method": "central-difference",
        "slope": stats,
        "render": _render_config(p98),
    }