'''minigis.catalog：物理文件夹 → 资源视图 → 可入图的栅格/矢量。

先不接前端，只给后端数据类：

  View         目录视图（零打开）：resources + skipped(带原因)
  Resource     一项数据集 + 它的旁车（shapefile 五件套算一个）
  CogState     栅格详情（打开才知道）：有没有概览、概览在哪、是不是 COG
  RasterInfo   栅格属性：网格/结构 + 抽样统计 + 取值画像
  VectorState  矢量详情：坐标系、字段、几层、当前层要素数
  VectorInfo   矢量属性：基本信息 + 点/线/面构成 + 字段表
  AttributePage 属性表一页（不含几何，offset/limit 分页）
  FeaturePage  矢量要素页：只给前 limit 个，truncated 明说不是全量
  Service      服务：真源 + 渲染（或外部 XYZ），入图的唯一入口
  ServiceStore 服务注册表（落 .minigis/services.json）

九个动作全挂在一个门面上：

  catalog.mount(folder)       连接物理目录
  catalog.view()              给视图（scope 掉隐藏/垃圾/孤立旁车，理由写清楚）
  catalog.inspect(tif)        栅格入图前检查：没概览就提示转 COG
  catalog.raster_info(tif)    栅格属性面板：结构 + 抽样统计 + 取值画像
  catalog.convert(tif, mode=…) auto(默认，内部优先)/external(.ovr)/internal(内嵌)/cog(重写)
  catalog.vector(shp)         矢量入图前检查：坐标系、字段、层清单
  catalog.vector_info(shp)    矢量属性面板：基本信息 + 点/线/面构成
  catalog.vector_table(shp)   属性表分页（不含几何）
  catalog.features(shp)       取要素（WGS84 GeoJSON，前 limit 个）
  catalog.delete(tif)         删数据集，连带清掉 .ovr / .aux.xml / 家族成员
'''
from minigis.catalog.catalog import Catalog
from minigis.catalog.cog import FACTORS, MODES, RESAMPLING, check, convert
from minigis.catalog.info import (
    TABLE_LIMIT, TABLE_MAX, attribute_page, raster_brief, raster_info, vector_info,
)
from minigis.catalog.chart import ChartError
from minigis.catalog.chart import data as table_chart
from minigis.catalog.chart import parse_spec as parse_chart_spec
from minigis.catalog.chart import suggest as table_suggest
from minigis.catalog.model import (
    AttributePage, BandStat, ChartData, ChartSeries, ChartSpec, ChartSuggestion,
    ClassBucket, CogState, ColumnSpec, Conversion, ConversionMode, Deletion,
    FeaturePage, FieldSpec, GeometryCount, OverviewSource, RasterInfo,
    ResidenceMode, Resource, ResourceKind, Sidecar, SidecarRole, SkipReason,
    Skipped, TablePage, TableState, VectorInfo, VectorLayer, VectorState, View,
)
from minigis.catalog.maps import (
    CHART_SLOTS, CATALOG_FORMS, Chart, DEFAULT_SLOT, LAYER_FORMS, Layout, MAP_FORMAT,
    MAP_SUFFIX, MAP_DIMENSIONS, MAX_CHARTS, MAX_TABLES, MapDoc, MapError, MapLayer, MapStore, MapView, Share,
    ShareStore, Snapshot,
    UNSET as MAP_UNSET,
    parse_charts as parse_map_charts,
    parse_dimension as parse_map_dimension,
    parse_layers as parse_map_layers, parse_layout as parse_map_layout,
    parse_snapshot as parse_map_snapshot,
    parse_tables as parse_map_tables,
    parse_terrain as parse_map_terrain,
    parse_view as parse_map_view,
    read_map_file, write_map_file,
)
from minigis.catalog.publish import (
    DEFAULT_HOME, MODE_LABEL, UNSET, Service, ServiceError, ServiceStore,
)
from minigis.catalog.scan import Rule, Scanner
from minigis.catalog.table import TableError as TableFileError
from minigis.catalog.table import page as table_page
from minigis.catalog.table import state as table_state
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
    'RasterInfo', 'BandStat', 'ClassBucket', 'VectorInfo', 'FieldSpec',
    'GeometryCount', 'AttributePage',
    'ColumnSpec', 'TableState', 'TablePage',
    'ChartSpec', 'ChartSeries', 'ChartData', 'ChartSuggestion', 'ChartError',
    'parse_chart_spec', 'table_chart', 'table_suggest',
    'TABLE_LIMIT', 'TABLE_MAX', 'attribute_page', 'raster_brief', 'raster_info', 'vector_info',
    'VECTOR_LIMIT', 'VECTOR_MAX', 'vector_check', 'vector_features',
    'table_state', 'table_page', 'TableFileError',
    'Service', 'ServiceStore', 'ServiceError', 'MODE_LABEL', 'DEFAULT_HOME', 'UNSET',
    'MapDoc', 'MapLayer', 'MapView', 'MapStore', 'MapError', 'MAP_UNSET',
    'MAP_SUFFIX', 'MAP_FORMAT', 'MAP_DIMENSIONS', 'read_map_file', 'write_map_file',
    'parse_map_dimension',
    'CHART_SLOTS', 'MAX_CHARTS', 'DEFAULT_SLOT', 'Chart', 'parse_map_charts',
    'MAX_TABLES', 'parse_map_tables', 'parse_map_terrain',
    'Share', 'ShareStore', 'Snapshot', 'parse_map_layers', 'parse_map_view',
    'parse_map_snapshot',
    'Layout', 'LAYER_FORMS', 'CATALOG_FORMS', 'parse_map_layout',
]

