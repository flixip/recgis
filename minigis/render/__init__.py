"""minigis.render：渲染口径层。

换 GDAL/rasterio 时要改的是 core/；换渲染引擎（titiler → 自研出图）时要改的是这里。
两个理由不同，所以不放在同一个包里。

  spec      值对象与四种 Render（含 to_titiler）
  schema    RenderInput → RenderSpec 的解析与键闭集
  stats     从 stats 快照里取 p2/p98、离散值
  default   RenderCapability / RenderHelper（默认档）
  classify  分级断点（等间距 / 分位数 / 自然间断）
  nodata    哪些像元算没数据（等值列表 → 掩膜）
  legend    图例形态（由渲染形态决定）
"""
from minigis.render import classify, nodata
from minigis.render.errors import GeoError
from minigis.render.spec import *
from minigis.render.spec import __all__ as _spec_all
from minigis.render.schema import (
    CONFIG_KEYS, MODE_KEYS, QUERY_KEYS, RenderInput, parse_render,
)
from minigis.render.stats import expr_span, snapshot_span, unique_values
from minigis.render.default import QuickProbe, RenderCapability, RenderHelper
from minigis.render.legend import legend_kind
from minigis.render.present import (
    legend_payload, palette_entries, ramp_colors, ramp_entries, ramp_list,
)

__all__ = [
    'classify', 'nodata', 'GeoError',
    *[n for n in _spec_all if not n.startswith('_')],
    'CONFIG_KEYS', 'MODE_KEYS', 'QUERY_KEYS', 'RenderInput', 'parse_render',
    'expr_span', 'snapshot_span', 'unique_values',
    'RenderCapability', 'RenderHelper', 'QuickProbe', 'legend_kind',
    'legend_payload', 'palette_entries', 'ramp_colors', 'ramp_entries', 'ramp_list',
]
