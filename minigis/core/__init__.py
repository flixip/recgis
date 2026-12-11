'''minigis.core：栅格 / 矢量读写 + GDAL 运行层的统一出口。

这一层只做封装：统计取 GDAL 原生（rasterslv.stats），窗口读写走 rasterio，
子进程走 gdalcmd。自己发明的分析引擎（Stream / fromOvr / pixel_area 那套）
不在这个包里。

detect / scan 栅格与矢量各有一份，这里按域改名导出（raster_detect /
vector_detect），避免同名互相覆盖。
'''
from minigis.core import gdalcmd, primitives, rasterslv, vectorslv, render
from minigis.core.gdalcmd import (
    GDALADDO, GDALBUILDVRT, GDALEDIT, GDALINFO, GDALTRANSLATE, GDALWARP,
    gdal_edit_cmd, gdaladdo_cmd, gdalbuildvrt_cmd, gdalinfo_cmd,
    gdaltranslate_cmd, gdalwarp_cmd, run,
)
from minigis.core.primitives import (
    Resampling, as_bounds, as_src, as_window, nodata_mask,
    to_rasterio_resampling, valid_nodata, window_bounds, write_raster,
)
from minigis.core.rasterslv import (
    M_PER_DEG, RasterMeta, RasterStats, extract, histogram, histogram_ovr,
    stats, to_vector,
)
from minigis.core.rasterslv import detect as raster_detect
from minigis.core.rasterslv import scan as raster_scan
from minigis.core.vectorslv import (
    VectorMeta, crs_label, fix_all_monsters, layers, save, scan_features,
    to_raster, view,
)
from minigis.core.vectorslv import detect as vector_detect
from minigis.core.vectorslv import scan as vector_scan
from minigis.core.render import (
    RenderCapability, RenderHelper, RenderSpec, parse_render,
)

__all__ = [
    'gdalcmd', 'primitives', 'rasterslv', 'vectorslv', 'render',
    'GDALADDO', 'GDALBUILDVRT', 'GDALEDIT', 'GDALINFO', 'GDALTRANSLATE',
    'GDALWARP', 'gdal_edit_cmd', 'gdaladdo_cmd', 'gdalbuildvrt_cmd',
    'gdalinfo_cmd', 'gdaltranslate_cmd', 'gdalwarp_cmd', 'run',
    'Resampling', 'as_bounds', 'as_src', 'as_window', 'nodata_mask',
    'to_rasterio_resampling', 'valid_nodata', 'window_bounds', 'write_raster',
    'M_PER_DEG', 'RasterMeta', 'RasterStats', 'extract', 'histogram',
    'histogram_ovr', 'stats', 'to_vector',
    'raster_detect', 'raster_scan',
    'VectorMeta', 'crs_label', 'fix_all_monsters', 'layers', 'save',
    'scan_features', 'to_raster', 'view',
    'vector_detect', 'vector_scan',
    'RenderCapability', 'RenderHelper', 'RenderSpec', 'parse_render',
]
