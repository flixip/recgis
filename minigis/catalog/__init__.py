'''minigis.catalog：物理文件夹 → 资源视图 → 可入图的 COG。

先不接前端，只给后端数据类：

  View      目录视图（零打开）：resources + skipped(带原因)
  Resource  一项数据集 + 它的旁车（shapefile 五件套算一个）
  CogState  单文件详情（打开才知道）：有没有概览、概览在哪、是不是 COG

三个动作全挂在一个门面上：

  catalog.mount(folder)       连接物理目录
  catalog.view()              给视图（scope 掉隐藏/垃圾/孤立旁车，理由写清楚）
  catalog.inspect(tif)        入图前检查：没概览就提示转 COG
  catalog.convert(tif, mode=…) auto(默认，内部优先) / external(.ovr) / internal(内嵌) / cog(重写)
  catalog.delete(tif)         删数据集，连带清掉 .ovr / .aux.xml / 家族成员
'''
from minigis.catalog.catalog import Catalog
from minigis.catalog.cog import FACTORS, MODES, RESAMPLING, check, convert
from minigis.catalog.model import (
    CogState, Conversion, ConversionMode, Deletion, OverviewSource, ResidenceMode,
    Resource, ResourceKind, Sidecar, SidecarRole, SkipReason, Skipped, View,
)
from minigis.catalog.scan import Rule, Scanner

__all__ = [
    'Catalog',
    'FACTORS', 'MODES', 'RESAMPLING', 'check', 'convert',
    'CogState', 'Conversion', 'ConversionMode', 'Deletion', 'OverviewSource',
    'ResidenceMode', 'Resource', 'ResourceKind', 'Sidecar', 'SidecarRole',
    'SkipReason', 'Skipped', 'View', 'Rule', 'Scanner',
]
