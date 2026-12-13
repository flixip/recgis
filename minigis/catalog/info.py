'''属性面板的数据面：这份数据到底长什么样（不是"能不能入图"）。

分工：
    cog.py     栅格能不能切片（概览、COG）
    vector.py  矢量能不能画（坐标系、要素页）
    本模块      属性：网格/结构、抽样统计、取值画像；矢量的几何构成与属性表

统计口径**一律是抽样**：栅格走最粗概览（没有概览就长边约 512 的降采样读），
返回里带 sample_factor / sample_pixels，前端必须把这句说给用户听——抽样值
不能当全量真值用（连续影像的 mean/std 尤其）。
'''
from __future__ import annotations

import math
from collections import OrderedDict
from pathlib import Path
from typing import Any

import numpy as np

from minigis.catalog.model import (
    AttributePage, BandStat, ClassBucket, FieldSpec, GeometryCount, RasterInfo,
    VectorInfo,
)
from minigis.catalog.vector import check as vector_check
from minigis.core import vectorslv
from minigis.core.primitives import nodata_mask
from minigis.core.rasterslv import detect, sample

# 属性表一页多少行：面板只有 372px 宽，再多也看不过来
TABLE_LIMIT = 50
TABLE_MAX = 500
# 离散取值超过这个数就不画"取值画像"（连续影像本来也没有类别可言）
CLASS_MAX = 64
# 数点线面最多扫多少要素：与 VECTOR_MAX 同口径，超了就说没数完
GEOMETRY_SCAN_MAX = 20000


def _bounds_wgs84(crs, bounds):
    '''原生 bounds -> (west, south, east, north)。没有坐标系就 None，不猜。'''
    if crs is None or bounds is None:
        return None
    from rasterio.crs import CRS as RioCRS
    from rasterio.warp import transform_bounds

    west, south, east, north = transform_bounds(
        RioCRS.from_user_input(crs), RioCRS.from_epsg(4326), *bounds, densify_pts=21)
    return (west, south, east, north)


def _palette_colors(path):
    '''文件自带色板 -> {值: '#rrggbb'}；全透明槽位跳过（和 /api/spec 的图例同规矩）。'''
    import rasterio

    try:
        with rasterio.open(path) as src:
            table = src.colormap(1)
    except (OSError, ValueError, IndexError):
        return {}
    colors = {}
    for value, rgba in table.items():
        if len(rgba) > 3 and rgba[3] == 0:
            continue
        colors[int(value)] = f'#{rgba[0]:02x}{rgba[1]:02x}{rgba[2]:02x}'
    return colors


# ------------------------------------------------------------------ 抽样快照
# 采样是这份数据里最贵的一步（非 COG 要扫全图）。属性面板、图例、分级断点、
# 兜底拉伸都要"数据里有哪些值"，以前各采各的：同一次打开面板能采三四遍，
# 采完就丢。这里留一份，键带 mtime+size，文件被换掉自然失效。

SNAPSHOT_MAX = 8            # 只留最近几份：每份可能是几十 MB 的抽样数组


class Snapshot:
    '''一份降采样像元 + 由它派生的东西（有效值、唯一值、文件色板）。'''

    __slots__ = ('path', 'mtime', 'size', 'meta', 'factor', 'arrays',
                 '_palette', '_valid')

    def __init__(self, path: Path, mtime: float, size: int, meta, factor: int,
                 arrays: tuple[np.ndarray, ...]) -> None:
        self.path = path
        self.mtime = mtime
        self.size = size
        self.meta = meta
        self.factor = factor
        self.arrays = arrays
        self._palette: dict[int, str] | None = None
        self._valid: dict[int, np.ndarray] = {}

    @property
    def bands(self) -> int:
        return int(self.meta.bands_count)

    @property
    def pixels(self) -> int:
        return int(sum(item.size for item in self.arrays))

    def plane(self, band: int = 1) -> np.ndarray:
        if not 1 <= band <= len(self.arrays):
            raise IndexError(f'波段 {band} 不存在（这份数据只有 {len(self.arrays)} 个）')
        return self.arrays[band - 1]

    def valid(self, band: int = 1) -> np.ndarray:
        '''这条波段去掉 nodata 之后的像元（缓存：同一份快照反复问是常态）。'''
        hit = self._valid.get(band)
        if hit is None:
            plane = self.plane(band)
            hit = plane[nodata_mask(plane, self.meta.nodata)]
            self._valid[band] = hit
        return hit

    def counts(self, band: int = 1) -> tuple[np.ndarray, np.ndarray]:
        '''整数波段 -> (值, 计数)；浮点波段没有类别可言，给空。'''
        values = self.valid(band)
        if not values.size or not np.issubdtype(values.dtype, np.integer):
            return np.empty(0, dtype=values.dtype), np.empty(0, dtype=np.int64)
        return np.unique(values, return_counts=True)

    def palette(self) -> dict[int, str]:
        '''文件自带色板（惰性：没色板的文件根本不 open 第二次）。'''
        if self._palette is None:
            self._palette = _palette_colors(self.path) if self.meta.palette else {}
        return self._palette


_SNAPSHOTS: OrderedDict[str, Snapshot] = OrderedDict()


def snapshot(path) -> Snapshot:
    '''取这份文件的抽样快照：命中缓存就不再读像元。'''
    target = Path(path)
    stat = target.stat()
    key = str(target)
    hit = _SNAPSHOTS.get(key)
    if hit is not None and hit.mtime == stat.st_mtime and hit.size == stat.st_size:
        _SNAPSHOTS.move_to_end(key)
        return hit

    meta = detect(target)
    arr, factor = sample(target)
    snap = Snapshot(target, stat.st_mtime, stat.st_size, meta, int(factor),
                    tuple(arr[index] for index in range(arr.shape[0])))
    _SNAPSHOTS[key] = snap
    _SNAPSHOTS.move_to_end(key)
    while len(_SNAPSHOTS) > SNAPSHOT_MAX:
        _SNAPSHOTS.popitem(last=False)
    return snap


def clear_snapshots() -> None:
    '''测试与"我刚覆盖了文件"的场景用；正常路径靠 mtime+size 自己失效。'''
    _SNAPSHOTS.clear()


def _classes(snap: Snapshot) -> tuple[ClassBucket, ...]:
    '''离散栅格的取值画像：只对单波段整数且类别不多的数据做，其余返回空。'''
    meta = snap.meta
    if meta.bands_count != 1 or not np.issubdtype(snap.plane(1).dtype, np.integer):
        return ()
    values = snap.valid(1)
    if not values.size:
        return ()
    uniques, counts = np.unique(values, return_counts=True)
    if uniques.size > CLASS_MAX:
        return ()
    colors = snap.palette()
    total = int(values.size)
    return tuple(
        ClassBucket(value=int(value), count=int(count),
                    percent=round(100.0 * int(count) / total, 2),
                    color=colors.get(int(value)))
        for value, count in zip(uniques, counts)
    )


def raster_info(path) -> RasterInfo:
    '''栅格属性快照：网格 + 结构 + 每波段抽样统计 + 取值画像。

    统计从 `snapshot()` 取（采样一次、缓存住），不再每次进来重读像元。
    '''
    snap = snapshot(path)
    target, meta = snap.path, snap.meta
    stat = target.stat()

    stats: list[BandStat] = []
    for index in range(1, snap.bands + 1):
        plane = snap.plane(index)
        total = int(plane.size)
        values = snap.valid(index)
        if not values.size:
            stats.append(BandStat(band=index, total=total))
            continue
        numbers = values.astype(np.float64, copy=False)
        p2, p50, p98 = (float(item) for item in np.percentile(numbers, (2, 50, 98)))
        stats.append(BandStat(
            band=index,
            min=float(numbers.min()), max=float(numbers.max()),
            mean=float(numbers.mean()), std=float(numbers.std()),
            p2=p2, p50=p50, p98=p98,
            unique=int(np.unique(values).size),
            valid=int(numbers.size), total=total,
        ))

    names = list(meta.descriptions or [])
    names += [None] * (meta.bands_count - len(names))

    return RasterInfo(
        path=target, size=stat.st_size, mtime=stat.st_mtime,
        shape=meta.shape, bands=meta.bands_count,
        dtypes=tuple(str(item) for item in meta.dtypes),
        crs=f'EPSG:{meta.crs}' if meta.crs else (meta.crs_string or None),
        nodata=meta.nodata, res=meta.res,
        res_unit='degree' if meta.is_geographic else 'metre',
        driver=meta.driver, compression=meta.compress,
        block_size=meta.blocksize, tiled=meta.tiled, layout=meta.layout,
        interleave=meta.interleave, palette=meta.palette,
        ovrs=tuple(meta.ovrs), is_cog=meta.is_cog,
        band_names=tuple(names[:meta.bands_count]),
        bounds=meta.bounds,
        bounds_wgs84=_bounds_wgs84(meta.crs, meta.bounds),
        sample_factor=int(snap.factor),
        sample_pixels=int(snap.pixels),
        stats=tuple(stats),
        classes=_classes(snap),
    )


def expression_info(path, expression: str) -> RasterInfo:
    '''表达式服务的属性：统计按公式结果算，而不是源文件那几波段。

    服务不落文件，用户能看到的"数据"就是公式算出来的那一段（三段公式就是三段）；
    网格、结构、路径照抄源文件，波数与统计换成公式自己的。
    抽样、求值器、掩膜口径都和出图那条链一致（render.expression.evaluate）。
    '''
    from dataclasses import replace

    from minigis.render import GeoError
    from minigis.render import expression as engine
    from minigis.render.spec import Rule

    Rule.expression(expression, ())
    base = raster_info(path)
    snap = snapshot(path)
    used = engine.indexes(expression)
    missing = [band for band in used if band > snap.bands]
    if missing:
        raise GeoError(f"公式用了 b{missing[0]}，这份数据只有 {snap.bands} 个波段")

    stack = np.stack([snap.plane(band) for band in used]).astype(np.float64)
    mask = np.zeros(stack.shape, dtype=bool)
    if snap.meta.nodata is not None:
        mask |= stack == snap.meta.nodata
    values = engine.evaluate(np.ma.array(stack, mask=mask), expression)

    total = int(values.shape[1] * values.shape[2])
    stats: list[BandStat] = []
    for index in range(values.shape[0]):
        numbers = values[index].compressed()
        if not numbers.size:
            stats.append(BandStat(band=index + 1, total=total))
            continue
        p2, p50, p98 = (float(item) for item in np.percentile(numbers, (2, 50, 98)))
        stats.append(BandStat(
            band=index + 1,
            min=float(numbers.min()), max=float(numbers.max()),
            mean=float(numbers.mean()), std=float(numbers.std()),
            p2=p2, p50=p50, p98=p98,
            unique=int(np.unique(numbers).size),
            valid=int(numbers.size), total=total,
        ))

    names = tuple(block.strip() or None for block in expression.split(';'))
    count = int(values.shape[0])
    return replace(
        base, bands=count, dtypes=('float64',) * count, nodata=None, palette=False,
        band_names=names[:count], stats=tuple(stats), classes=(),
        sample_pixels=total,          # 公式只有一段：别把源文件的波段倍数报出去
    )


def kind_of(dtype) -> str:
    '''pandas dtype -> 前端排版用的大类（number / text / time / bool）。'''
    text = str(dtype).lower()
    if text.startswith(('int', 'uint', 'float', 'decimal')):
        return 'number'
    if text.startswith(('datetime', 'date', 'time')):
        return 'time'
    if text.startswith('bool'):
        return 'bool'
    return 'text'


def _jsonable(value):
    '''DataFrame 里的值 -> JSON 可写的值：NaN 变 None，numpy 标量拆箱，时间转 ISO。'''
    if value is None:
        return None
    if isinstance(value, (np.integer,)):
        return int(value)
    if isinstance(value, (float, np.floating)):
        number = float(value)
        return None if math.isnan(number) else number
    if isinstance(value, (bool, np.bool_)):
        return bool(value)
    if isinstance(value, (bytes, bytearray)):
        return value.decode('utf-8', 'replace')
    if hasattr(value, 'isoformat'):        # Timestamp / date / datetime
        return value.isoformat()
    if isinstance(value, (str, int)):
        return value
    return str(value)


def vector_info(path, layer: str | None = None) -> VectorInfo:
    '''矢量属性快照：基本信息 + 几何构成（点/线/面各几个）。'''
    state = vector_check(path, layer)
    meta = vectorslv.detect(state.path, layer=state.layer)
    counts = vectorslv.geometry_counts(state.path, layer=state.layer,
                                       limit=GEOMETRY_SCAN_MAX)
    stat = state.path.stat()
    fields = tuple(
        FieldSpec(name=str(name), dtype=str(dtype), kind=kind_of(dtype))
        for name, dtype in zip(meta.fields, meta.dtypes)
    )
    return VectorInfo(
        path=state.path, size=stat.st_size, mtime=stat.st_mtime,
        driver=state.driver, layer=state.layer, layers=state.layers,
        geometry=state.geometry, crs=state.crs, features=state.features,
        fields=fields,
        counts=GeometryCount(
            point=int(counts['point']), line=int(counts['line']),
            polygon=int(counts['polygon']), other=int(counts['other']),
            scanned=int(counts['scanned']), truncated=bool(counts['truncated']),
        ),
        bounds=meta.bounds,
        bounds_wgs84=_bounds_wgs84(meta.crs, meta.bounds),
    )


def attribute_page(path, layer: str | None = None,
                   offset: int = 0, limit: int = TABLE_LIMIT) -> AttributePage:
    '''属性表的一页。offset 越界给空页（不报错），limit 夹到 TABLE_MAX。'''
    state = vector_check(path, layer)
    start = max(0, int(offset or 0))
    size = max(1, min(int(limit or TABLE_LIMIT), TABLE_MAX))
    frame, total = vectorslv.table(state.path, layer=state.layer,
                                   offset=start, limit=size)

    if len(frame.columns):
        columns = tuple(FieldSpec(str(name), str(dtype), kind_of(dtype))
                        for name, dtype in frame.dtypes.items())
    else:                                   # 越界翻页：列定义还得给，否则表头消失
        meta = vectorslv.detect(state.path, layer=state.layer)
        columns = tuple(FieldSpec(str(name), str(dtype), kind_of(dtype))
                        for name, dtype in zip(meta.fields, meta.dtypes))

    rows = tuple(tuple(_jsonable(value) for value in row)
                 for row in frame.itertuples(index=False, name=None))
    return AttributePage(layer=state.layer, columns=columns, rows=rows,
                         offset=start, limit=size, total=total)



def raster_brief(path: str) -> dict[str, Any]:
    '''栅格的一句话简介：入图前给界面看的，不做抽样也不开统计。

    和 `raster_info` 的分工：那边是属性面板（结构 + 抽样统计 + 取值画像），
    这边只回答"这是几波段、什么类型、多大、什么坐标系、带不带色表"——
    渲染面板的抬头、图例的旁注用这一份。
    '''
    meta = detect(path)
    return {"bands": meta.bands_count, "dtype": "/".join(meta.dtypes),
            "shape": list(meta.shape), "epsg": meta.crs, "nodata": meta.nodata,
            "palette": meta.palette, "ovrs": list(meta.ovrs), "is_cog": meta.is_cog}
