"""minigis.render：渲染口径层。

换 GDAL/rasterio 时要改的是 core/；换渲染引擎（titiler → 自研出图）时要改的是这里。
两个理由不同，所以不放在同一个包里。

  spec      值对象与四种 Render（含 to_titiler）
  schema    RenderInput → RenderSpec 的解析与键闭集
  stats     从 stats 快照里取 p2/p98、离散值
  expression 表达式（band math）的求值与拉伸端点
  default   RenderCapability / RenderHelper（默认档）
  classify  分级断点（等间距 / 分位数 / 自然间断）
  nodata    哪些像元算没数据（等值列表 → 掩膜）
  legend    图例形态（由渲染形态决定）
  present   给前端的形状：图例内容 / 色带清单 / 色标
  titiler   引擎侧适配：注册 maskcond 算法（唯一 import titiler 的文件）

`titiler` 故意不在下面再导出：它要 titiler + rio-tiler 的重依赖，只有 ttserver
进程需要；`import minigis.render` 不该把引擎拖进来。
"""
from minigis.render import classify, expression, nodata
from minigis.render.errors import GeoError
from minigis.render.spec import *  # noqa: F403  ← 32 个值对象逐个列没意义，见 __all__ 收口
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
    'classify', 'expression', 'nodata', 'GeoError',
    *[n for n in _spec_all if not n.startswith('_')],
    'CONFIG_KEYS', 'MODE_KEYS', 'QUERY_KEYS', 'RenderInput', 'parse_render',
    'expr_span', 'snapshot_span', 'unique_values',
    'RenderCapability', 'RenderHelper', 'QuickProbe', 'legend_kind',
    'legend_payload', 'palette_entries', 'ramp_colors', 'ramp_entries', 'ramp_list',
]
