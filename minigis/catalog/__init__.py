'''minigis.catalog：物理文件夹 → 资源视图 → 可入图的栅格/矢量。

先不接前端，只给后端数据类：

  View         目录视图（零打开）：resources + skipped(带原因)
  Resource     一项数据集 + 它的旁车（shapefile 五件套算一个）
  CogState     栅格详情（打开才知道）：有没有概览、概览在哪、是不是 COG
  VectorState  矢量详情：坐标系、字段、几层、当前层要素数
  FeaturePage  矢量要素页：只给前 limit 个，truncated 明说不是全量

六个动作全挂在一个门面上：

  catalog.mount(folder)       连接物理目录
  catalog.view()              给视图（scope 掉隐藏/垃圾/孤立旁车，理由写清楚）
  catalog.inspect(tif)        栅格入图前检查：没概览就提示转 COG
  catalog.convert(tif, mode=…) auto(默认，内部优先)/external(.ovr)/internal(内嵌)/cog(重写)
  catalog.vector(shp)         矢量入图前检查：坐标系、字段、层清单
  catalog.features(shp)       取要素（WGS84 GeoJSON，前 limit 个）
  catalog.delete(tif)         删数据集，连带清掉 .ovr / .aux.xml / 家族成员
'''
from minigis.catalog.catalog import Catalog
from minigis.catalog.cog import FACTORS, MODES, RESAMPLING, check, convert
from minigis.catalog.model import (
    CogState, Conversion, ConversionMode, Deletion, FeaturePage, OverviewSource,
    ResidenceMode, Resource, ResourceKind, Sidecar, SidecarRole, SkipReason,
    Skipped, VectorLayer, VectorState, View,
)
from minigis.catalog.scan import Rule, Scanner
from minigis.catalog.vector import VECTOR_LIMIT, VECTOR_MAX
from minigis.catalog.vector import check as vector_check
from minigis.catalog.vector import features as vector_features

__all__ = [
    'Catalog',
    'FACTORS', 'MODES', 'RESAMPLING', 'check', 'convert',
    'CogState', 'Conversion', 'ConversionMode', 'Deletion', 'FeaturePage',
    'OverviewSource', 'ResidenceMode', 'Resource', 'ResourceKind', 'Sidecar',
    'SidecarRole', 'SkipReason', 'Skipped', 'VectorLayer', 'VectorState', 'View',
    'Rule', 'Scanner',
    'VECTOR_LIMIT', 'VECTOR_MAX', 'vector_check', 'vector_features',
]
