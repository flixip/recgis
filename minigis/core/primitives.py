'''最底层共享原语：值域判据 + 栅格落盘 + 形态归一（as_* 系）+ 共享类型。

准入标准（三条都要满足，否则别往这里塞）：
    1. 无领域状态——纯值操作或纯 IO 原语，不持有 src/gdf；
    2. 至少两个模块要用（不是"可能有用"）；
    3. 绝不 import rasterslv / vectorslv——本模块在最底层，反向即环。

依赖方向：rasterslv / vectorslv 都可以 import 本模块，
本模块除第三方库外谁都不 import。

    from minigis.core.primitives import (
        nodata_mask, write_raster, as_src, as_window, as_bounds,
        window_bounds, Resampling, to_rasterio_resampling,
    )
'''
from contextlib import contextmanager
from enum import Enum

import numpy as np


class Resampling(Enum):
    '''重采样方法（自研枚举，不外泄 rasterio 类型）：值即 GDAL 名。
    rasterio 的 read 只认自家枚举，映射收敛在 to_rasterio_resampling
    一处——rasterio 改名/换形只动那里。'''
    nearest = 'nearest'
    bilinear = 'bilinear'
    cubic = 'cubic'
    cubicspline = 'cubicspline'
    lanczos = 'lanczos'
    average = 'average'
    mode = 'mode'
    min = 'min'
    max = 'max'
    med = 'med'
    sum = 'sum'
    rms = 'rms'

    def to_rasterio(self):
        return to_rasterio_resampling(self)


def to_rasterio_resampling(resampling):
    ''''nearest' | Resampling（自研）| rasterio 枚举 -> rasterio 的
    Resampling（read 只认它）。未知字符串在这里报错，别让 KeyError 裸奔。'''
    from rasterio.enums import Resampling as Rio
    if isinstance(resampling, Rio):
        return resampling
    if isinstance(resampling, Resampling):
        return Rio[resampling.value]
    try:
        return Rio[str(resampling)]
    except KeyError:
        raise ValueError(
            f'未知重采样方法: {resampling!r}，'
            f'可选: {[e.value for e in Resampling]}') from None


@contextmanager
def as_src(path=None, src=None, mode='r', **open_options):
    '''"拿一个栅格句柄"全库唯一实现（scan / 各统计入口共用）：
    path / src 二选一（都给优先 src，避免又开一个句柄造成冲突）——
    给 src 直接用、不开关句柄（生命周期归调用方，mode/open_options
    被忽略）；给 path 自己按 mode open、用完即关（mode: 'r' 缺省只读，
    'r+' 就地更新等；open_options 透传 GDAL 打开选项，如 COG 就地
    更新要的 IGNORE_COG_LAYOUT_BREAK='YES'），省得每个入口重写一遍
    open 纪律。'''
    if src is not None:
        yield src
        return
    if path is None:
        raise ValueError('path 与 src 至少给一个')
    import rasterio
    with rasterio.open(path, mode=mode, **open_options) as opened:
        yield opened


def as_window(win):
    '''窗口载荷 -> rasterio.Window：Window（鸭子：有 col_off 即认）
    原样返回，(t, l, h, w) 像元四元组构造，None 给 None。'''
    if win is None or hasattr(win, 'col_off'):
        return win
    top, left, height, width = win
    from rasterio.windows import Window
    return Window(col_off=left, row_off=top, width=width, height=height)


def as_bounds(b):
    '''任意"外框"形态 -> (minx, miny, maxx, maxy) 四元组：
    四元组（含 rasterio BoundingBox——left/bottom/right/top 恰好同序）
    原样归一；谁有 .bounds 属性就用谁（shapely 几何，鸭子）。'''
    if isinstance(b, (tuple, list)) and len(b) == 4:
        return tuple(float(v) for v in b)
    bounds = getattr(b, 'bounds', None)
    if bounds is not None:
        return tuple(float(v) for v in bounds)
    raise TypeError(f'无法识别的外框形态: {type(b).__name__}')


def window_bounds(win, transform):
    '''像元窗口（四元组/Window，as_window 归一）+ transform ->
    (left, bottom, right, top) 地理四元组——GeoWindows 产出、矢量预筛、
    QGIS 显示共用这一个换算点。'''
    from rasterio.windows import bounds as _bounds
    return _bounds(as_window(win), transform)



def valid_nodata(
    block: np.ndarray, 
    nodata: float = None,
    mask: np.ndarray = None
    ) -> np.ndarray:
    '''返回一维有效值：float 图先按具体 nodata 剔、再一律剔 NaN；
    整型图只按 nodata 剔（不会有 NaN）。nodata 本身是 NaN 时视为
    "以 NaN 作 nodata"，不额外剔值。

    mask: 可选的外部有效掩膜（True=有效，形状同 block）——Alpha /
    内部掩膜这类"文件自己声明的有效范围"由调用方读出后并进来，
    与 nodata 判据仍只在本模块定义。'''
    if mask is None:
        if block.dtype.kind == 'f':
            if (nodata is not None 
            and not (isinstance(nodata, float) and np.isnan(nodata))
            ):
                block = block[block != nodata]
            block = block[~np.isnan(block)]
        else:
            if nodata is not None:
                block = block[block != nodata]
        return block
    return block[nodata_mask(block, nodata, mask=mask)]


def nodata_mask(
    arr: np.ndarray, 
    nodata: float = None,
    mask: np.ndarray = None
    ) -> np.ndarray:
    '''有效像元掩码（True=有效），保留原形状，语义与 valid_nodata 一致：
    float 图一律剔 NaN（±inf 视为有效），给了具体 nodata 值再剔等于该值
    的像元；整型图只按 nodata 剔，nodata=None 时全 True。
    mask: 可选的外部有效掩膜（True=有效，形状同 arr），与 nodata 判据取交。
    nodata 判据只在这里定义（全库唯一）——读取、统计、矢量化共用。'''
    if arr.dtype.kind == 'f':
        valid = ~np.isnan(arr)
        if (nodata is not None 
        and not (isinstance(nodata, float) and np.isnan(nodata))
        ):
            valid &= arr != nodata
    elif nodata is None:
        valid = np.ones(arr.shape, dtype=bool)
    else:
        valid = arr != nodata
    if mask is not None:
        valid &= np.asarray(mask, dtype=bool)
    return valid


def write_raster(
    path, arr, transform=None, crs=None, nodata=None, **kw
    ):
    '''ndarray -> GeoTIFF（arr 支持 (H,W) 单波段或 (C,H,W) 多波段）。

    默认落盘约定（house）：DEFLATE 无损 + TILED=YES + BIGTIFF=IF_SAFER
    ——与 COG 转换时的 -co 对齐；kw 可覆盖任何创建选项
    （如 compress='lzw'、tiled=False）。transform/crs/nodata 给了才写入。
    返回 path。'''
    import rasterio
    w_arr = arr if arr.ndim == 3 else arr[None]
    count, height, width = w_arr.shape
    opts = dict(driver='GTiff', height=height, width=width, count=count,
                dtype=str(w_arr.dtype), compress='deflate', tiled=True,
                BIGTIFF='IF_SAFER')
    if transform is not None:
        opts['transform'] = transform
    if crs is not None:
        opts['crs'] = crs
    if nodata is not None:
        opts['nodata'] = nodata
    opts.update(kw)
    with rasterio.open(path, 'w', **opts) as dst:
        dst.write(w_arr)
    return path
