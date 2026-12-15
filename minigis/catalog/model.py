'''catalog 的值对象：全是不可变快照——不持有文件句柄，不缓存像元。

取值粒度分三层，别混：

  View      目录视图：只看文件名与 stat，一个文件都不打开（几万文件也要秒回）
  Resource  视图里的一行：一个数据集 + 它的旁车（shapefile 五件套算一个）
  CogState  单个资源的详情：必须打开文件才知道（波段、概览、是不是 COG）
'''
from __future__ import annotations

from dataclasses import dataclass
from pathlib import Path
from typing import Any, ClassVar, Literal

# table 是第四种资源，但它不是地理数据：没有范围、不进地图的 layers。
# 这条口径在类型层面就分开，不靠"有没有坐标列"来判断（见 catalog.table）。
# map 是第五种：*.map.json 是"一张图"的工程文件，不是数据——能打开、能删，
# 不能发布成服务，也不进任何服务的真源。
ResourceKind = Literal["raster", "vector", "mosaic", "table", "map"]
SidecarRole = Literal["aux", "overview", "world", "projection", "style", "metadata", "part"]
OverviewSource = Literal["internal", "external", "none"]
SkipReason = Literal["hidden", "junk", "sidecar", "unrecognized", "directory"]
ConversionMode = Literal["auto", "external", "internal", "cog"]
ResidenceMode = Literal["external", "internal"]


@dataclass(frozen=True, slots=True)
class Sidecar:
    '''跟着数据集走、但自己不是数据集的文件（.aux.xml / .ovr / .tfw / .prj ...）。'''
    path: Path
    role: SidecarRole

    @property
    def name(self) -> str:
        return self.path.name

    def to_dict(self) -> dict:
        return {"path": self.path.as_posix(), "name": self.name, "role": self.role}


@dataclass(frozen=True, slots=True)
class Resource:
    '''一个可入图的数据集。path 指数据集本体，旁车在 sidecars 里。'''
    path: Path
    kind: ResourceKind
    size: int = 0
    mtime: float = 0.0
    sidecars: tuple[Sidecar, ...] = ()

    @property
    def name(self) -> str:
        return self.path.name

    @property
    def folder(self) -> Path:
        return self.path.parent

    def relative_to(self, root: Path) -> str:
        return self.path.relative_to(Path(root)).as_posix()

    def to_dict(self) -> dict:
        '''前端只认这个形状：路径一律 POSIX 字符串，派生量直接算好给它。'''
        return {"path": self.path.as_posix(), "name": self.name, "kind": self.kind,
                "folder": self.folder.as_posix(), "size": self.size, "mtime": self.mtime,
                "sidecars": [s.to_dict() for s in self.sidecars],
                "has_external_overview": self.has_external_overview}

    @property
    def overview_sidecar(self) -> Sidecar | None:
        return next((s for s in self.sidecars if s.role == "overview"), None)

    @property
    def has_external_overview(self) -> bool:
        return self.overview_sidecar is not None


@dataclass(frozen=True, slots=True)
class Skipped:
    '''被作用域挡掉的东西。reason 必须写清楚，别让调用方猜为什么少了一个文件。'''
    path: Path
    reason: SkipReason

    @property
    def name(self) -> str:
        return self.path.name

    def to_dict(self) -> dict:
        return {"path": self.path.as_posix(), "name": self.name, "reason": self.reason}


@dataclass(frozen=True, slots=True)
class View:
    '''一次扫描的结果：有用的资源 + 被挡掉的东西。'''
    roots: tuple[Path, ...] = ()
    resources: tuple[Resource, ...] = ()
    skipped: tuple[Skipped, ...] = ()

    @property
    def raster(self) -> tuple[Resource, ...]:
        return tuple(r for r in self.resources if r.kind == "raster")

    @property
    def vector(self) -> tuple[Resource, ...]:
        return tuple(r for r in self.resources if r.kind == "vector")

    @property
    def mosaic(self) -> tuple[Resource, ...]:
        return tuple(r for r in self.resources if r.kind == "mosaic")

    @property
    def table(self) -> tuple[Resource, ...]:
        return tuple(r for r in self.resources if r.kind == "table")

    @property
    def map(self) -> tuple[Resource, ...]:
        return tuple(r for r in self.resources if r.kind == "map")

    @property
    def counts(self) -> dict[str, int]:
        return {"raster": len(self.raster), "vector": len(self.vector),
                "mosaic": len(self.mosaic), "table": len(self.table),
                "map": len(self.map),
                "resources": len(self.resources), "skipped": len(self.skipped)}

    def find(self, relative: str | Path) -> Resource | None:
        '''按"相对某个根"的路径找一项；找不到返回 None（不做模糊匹配）。'''
        target = str(Path(relative).as_posix())
        for root in self.roots:
            wanted = Path(root) / relative
            for resource in self.resources:
                if resource.path == wanted:
                    return resource
        for resource in self.resources:
            if resource.name == target:
                return resource
        return None

    def to_dict(self) -> dict:
        '''目录视图的 JSON 形状：四件套，一个不多一个不少。'''
        return {"roots": [r.as_posix() for r in self.roots],
                "resources": [r.to_dict() for r in self.resources],
                "skipped": [s.to_dict() for s in self.skipped],
                "counts": self.counts}


@dataclass(frozen=True, slots=True)
class VectorLayer:
    '''矢量文件里的一层：名字 + 几何类型。shp/geojson 恒为一层，gpkg 可能多层。'''
    name: str
    geometry: str | None = None

    def to_dict(self) -> dict:
        return {"name": self.name, "geometry": self.geometry}


@dataclass(frozen=True, slots=True)
class VectorState:
    '''一个矢量数据集的入图资格：坐标系、字段、几层、当前这层有多少要素。

    与 CogState 对位：栅格问"能不能切片"，矢量问"是什么、多少、画哪层"。
    矢量没有 ready/advice 那套——只要有坐标系就能画，没坐标系直接报错。
    '''
    path: Path
    driver: str | None = None
    crs: str | None = None
    fields: tuple[str, ...] = ()
    layers: tuple[VectorLayer, ...] = ()
    layer: str | None = None
    features: int = 0
    geometry: str | None = None

    @property
    def name(self) -> str:
        return self.path.name

    @property
    def multi_layer(self) -> bool:
        return len(self.layers) > 1

    def to_dict(self) -> dict:
        '''前端拿到的形状：layer 是"实际画的那层"，不是调用方传进来的请求值。'''
        return {"path": self.path.as_posix(), "name": self.name, "driver": self.driver,
                "crs": self.crs, "fields": list(self.fields),
                "layers": [layer.to_dict() for layer in self.layers],
                "layer": self.layer, "features": self.features,
                "geometry": self.geometry, "multi_layer": self.multi_layer}


@dataclass(frozen=True, slots=True)
class FeaturePage:
    '''一次要素读取的结果：只给前 limit 个，truncated 明说"这不是全量"。

    geojson 已经是 WGS84、RFC 7946 形状，前端不许再转坐标系。
    '''
    layer: str | None
    returned: int
    truncated: bool
    geojson: dict

    def to_dict(self) -> dict:
        return {"layer": self.layer, "returned": self.returned,
                "truncated": self.truncated, "geojson": self.geojson}


@dataclass(frozen=True, slots=True)
class CogState:
    '''单个文件的入图资格检查。ready 回答"能不能现在入图"，is_cog 回答"是不是最优形态"。'''
    path: Path
    is_cog: bool
    overviews: tuple[int, ...] = ()
    source: OverviewSource = "none"
    shape: tuple[int, int] = (0, 0)
    bands: int = 1
    driver: str | None = None

    # 长边不超过一个 512 的块：一次读全图也就一两个块，概览省不出什么
    SMALL_EDGE: ClassVar[int] = 512

    @property
    def needs_overviews(self) -> bool:
        return max(self.shape) > self.SMALL_EDGE

    @property
    def residence(self) -> ResidenceMode:
        '''概览该住哪儿：已经内嵌就继续内嵌（尊重数据），否则外挂 .ovr。
        这是"内部优先"的唯一出口，auto 模式照它执行。'''
        return "internal" if self.source == "internal" else "external"

    @property
    def ready(self) -> bool:
        '''有概览（内嵌或旁车）就能入图；小图不靠概览也一次读完，同样算能入图。'''
        return self.source != "none" or not self.needs_overviews

    @property
    def advice(self) -> str | None:
        '''给地图/前端的提示语：入不了图时说下一步，能入图时只说"不是最优"的代价。'''
        if self.source == "none":
            if not self.needs_overviews:
                return None
            return "该文件没有概览层、也不是 COG：加入地图前需用 catalog 生成概览，否则首屏会扫全图"
        if self.source == "external":
            return "有外挂 .ovr 概览，本地读取没问题；但它不是 COG，云端按范围读取仍会整块传输"
        if not self.is_cog:
            return "概览已内嵌，但布局不是 COG（未分块或未压缩），远程切片会明显变慢"
        return None

    def to_dict(self) -> dict:
        '''前端拿到的入图资格：ready / advice 直接算好给它，别让它自己重算一遍。'''
        return {"path": self.path.as_posix(), "ready": self.ready, "is_cog": self.is_cog,
                "source": self.source, "overviews": list(self.overviews),
                "shape": list(self.shape), "bands": self.bands, "driver": self.driver,
                "needs_overviews": self.needs_overviews, "advice": self.advice}


@dataclass(frozen=True, slots=True)
class Deletion:
    '''一次删除的结果：本体 + 跟着一起清掉的旁车（.ovr / .aux.xml / 家族文件）。'''
    path: Path
    removed: tuple[Path, ...] = ()
    freed_bytes: int = 0

    @property
    def sidecars(self) -> tuple[Path, ...]:
        '''本次一起清掉的旁车（不含本体）。'''
        return tuple(p for p in self.removed if p != self.path)

    @property
    def names(self) -> tuple[str, ...]:
        return tuple(p.name for p in self.removed)

    def to_dict(self) -> dict:
        return {"path": self.path.as_posix(),
                "removed": [p.as_posix() for p in self.removed],
                "sidecars": [p.as_posix() for p in self.sidecars],
                "freed_bytes": self.freed_bytes}


@dataclass(frozen=True, slots=True)
class Conversion:
    '''一次转化的结果。internal 就地改原文件，其余两种产出旁文件。

    created=False 表示"查了下，已经有了，不需要动"（auto 模式的常态）。
    '''
    source: Path
    target: Path
    mode: ConversionMode
    factors: tuple[int, ...] = ()
    resampling: str = "nearest"
    created: bool = True

    @property
    def side_by_side(self) -> bool:
        return self.mode != "internal"

    def to_dict(self) -> dict:
        '''前端只关心"生成了没有、落在哪、是不是旁文件"。'''
        return {"source": self.source.as_posix(), "target": self.target.as_posix(),
                "mode": self.mode, "factors": list(self.factors),
                "resampling": self.resampling, "created": self.created,
                "side_by_side": self.side_by_side}


@dataclass(frozen=True, slots=True)
class Mosaic:
    '''一份 .mosjson：不是像素、是索引——哪个瓦片（quadkey）由哪几个 COG 拼。

    `sources` 是参与的文件（按加入顺序，后加入的在重叠区压住先加入的），
    `tiles` 是"有文件的 quadkey 个数"，不是瓦片总数：低缩放一个索引服务一大片。
    产物只写这一份 JSON，源文件一个字节都不动。
    '''
    path: Path
    sources: tuple[Path, ...]
    minzoom: int = 0
    maxzoom: int = 22
    bounds: tuple[float, float, float, float] | None = None   # WGS84
    tiles: int = 0
    created: bool = True

    @property
    def name(self) -> str:
        return self.path.name

    def to_dict(self) -> dict:
        return {"path": self.path.as_posix(), "name": self.name,
                "sources": [p.as_posix() for p in self.sources],
                "count": len(self.sources),
                "minzoom": self.minzoom, "maxzoom": self.maxzoom,
                "bounds": list(self.bounds) if self.bounds else None,
                "tiles": self.tiles, "created": self.created}


# ---------------------------------------------------------------- 属性面板
#
# 与上面三层的分工：CogState 回答"能不能入图"，这里回答"这份数据到底长什么样"。
# 口径对齐 dsh-vrms 的 geo_inspect record：网格/结构（profile）+ 每波段统计（stats，
# 抽样算，明说抽了多大）+ 取值画像（离散栅格的每类像素数与占比）。
# 统计一律基于抽样，不是全库真值——字段里必须带上抽样口径，别让前端当全量用。


@dataclass(frozen=True, slots=True)
class BandStat:
    '''单波段的抽样统计。valid/total 是**抽样层**的像元数，不是全图。'''
    band: int
    min: float | None = None
    max: float | None = None
    mean: float | None = None
    std: float | None = None
    p2: float | None = None
    p50: float | None = None
    p98: float | None = None
    unique: int | None = None
    valid: int = 0
    total: int = 0

    @property
    def valid_percent(self) -> float | None:
        '''有效像元占比（抽样层口径，2 位小数）。'''
        return round(100.0 * self.valid / self.total, 2) if self.total else None

    def to_dict(self) -> dict:
        return {"band": self.band, "min": self.min, "max": self.max,
                "mean": self.mean, "std": self.std, "p2": self.p2,
                "p50": self.p50, "p98": self.p98, "unique": self.unique,
                "valid": self.valid, "total": self.total,
                "valid_percent": self.valid_percent}


@dataclass(frozen=True, slots=True)
class ClassBucket:
    '''离散栅格的一个取值：像素数 + 占比 + 文件色板里的颜色（有就给）。'''
    value: float
    count: int
    percent: float
    color: str | None = None

    def to_dict(self) -> dict:
        return {"value": self.value, "count": self.count,
                "percent": self.percent, "color": self.color}


@dataclass(frozen=True, slots=True)
class RasterInfo:
    '''一份栅格的属性快照：网格 + 结构 + 抽样统计 + 取值画像。

    bounds 是原生坐标（投影域就是米），bounds_wgs84 才是经纬度；两个都给，
    免得前端自己猜该拿哪个去定位。
    '''
    path: Path
    size: int = 0
    mtime: float = 0.0
    shape: tuple[int, int] = (0, 0)
    bands: int = 0
    dtypes: tuple[str, ...] = ()
    crs: str | None = None
    nodata: float | None = None
    res: tuple[float, float] = (0.0, 0.0)
    res_unit: str = "metre"
    driver: str | None = None
    compression: str | None = None
    block_size: tuple[int, int] | None = None
    tiled: bool = False
    layout: str | None = None
    interleave: str | None = None
    palette: bool = False
    ovrs: tuple[int, ...] = ()
    is_cog: bool = False
    band_names: tuple[str | None, ...] = ()
    bounds: tuple[float, float, float, float] | None = None
    bounds_wgs84: tuple[float, float, float, float] | None = None
    sample_factor: int = 1
    sample_pixels: int = 0
    stats: tuple[BandStat, ...] = ()
    classes: tuple[ClassBucket, ...] = ()

    @property
    def name(self) -> str:
        return self.path.name

    def to_dict(self) -> dict:
        return {"path": self.path.as_posix(), "name": self.name,
                "size": self.size, "mtime": self.mtime,
                "shape": list(self.shape), "bands": self.bands,
                "dtypes": list(self.dtypes), "crs": self.crs,
                "nodata": self.nodata, "res": list(self.res),
                "res_unit": self.res_unit, "driver": self.driver,
                "compression": self.compression,
                "block_size": list(self.block_size) if self.block_size else None,
                "tiled": self.tiled, "layout": self.layout,
                "interleave": self.interleave, "palette": self.palette,
                "ovrs": list(self.ovrs), "is_cog": self.is_cog,
                "band_names": list(self.band_names),
                "bounds": list(self.bounds) if self.bounds else None,
                "bounds_wgs84": list(self.bounds_wgs84) if self.bounds_wgs84 else None,
                "sample_factor": self.sample_factor,
                "sample_pixels": self.sample_pixels,
                "stats": [item.to_dict() for item in self.stats],
                "classes": [item.to_dict() for item in self.classes]}


@dataclass(frozen=True, slots=True)
class FieldSpec:
    '''属性表的一列：名字 + 原始 dtype + 归一后的大类（前端只按大类排版）。'''
    name: str
    dtype: str
    kind: Literal["number", "text", "time", "bool"]

    def to_dict(self) -> dict:
        return {"name": self.name, "dtype": self.dtype, "kind": self.kind}


@dataclass(frozen=True, slots=True)
class GeometryCount:
    '''点/线/面各有多少个要素。scanned 是实际读了几何，truncated 明说没数完。'''
    point: int = 0
    line: int = 0
    polygon: int = 0
    other: int = 0
    scanned: int = 0
    truncated: bool = False

    def to_dict(self) -> dict:
        return {"point": self.point, "line": self.line, "polygon": self.polygon,
                "other": self.other, "scanned": self.scanned,
                "truncated": self.truncated}


@dataclass(frozen=True, slots=True)
class VectorInfo:
    '''一份矢量的属性快照：基本信息 + 几何构成。属性表另走 AttributePage 分页。'''
    path: Path
    size: int = 0
    mtime: float = 0.0
    driver: str | None = None
    layer: str | None = None
    layers: tuple[VectorLayer, ...] = ()
    geometry: str | None = None
    crs: str | None = None
    features: int = 0
    fields: tuple[FieldSpec, ...] = ()
    counts: GeometryCount = GeometryCount()
    bounds: tuple[float, float, float, float] | None = None
    bounds_wgs84: tuple[float, float, float, float] | None = None

    @property
    def name(self) -> str:
        return self.path.name

    @property
    def multi_layer(self) -> bool:
        return len(self.layers) > 1

    def to_dict(self) -> dict:
        return {"path": self.path.as_posix(), "name": self.name,
                "size": self.size, "mtime": self.mtime, "driver": self.driver,
                "layer": self.layer,
                "layers": [item.to_dict() for item in self.layers],
                "geometry": self.geometry, "crs": self.crs,
                "features": self.features,
                "fields": [item.to_dict() for item in self.fields],
                "counts": self.counts.to_dict(),
                "bounds": list(self.bounds) if self.bounds else None,
                "bounds_wgs84": list(self.bounds_wgs84) if self.bounds_wgs84 else None,
                "multi_layer": self.multi_layer}


@dataclass(frozen=True, slots=True)
class AttributePage:
    '''属性表的一页：列定义 + 行值（不含几何），total 是这一层的总行数。'''
    layer: str | None
    columns: tuple[FieldSpec, ...] = ()
    rows: tuple[tuple, ...] = ()
    offset: int = 0
    limit: int = 0
    total: int = 0

    @property
    def truncated(self) -> bool:
        return self.offset + len(self.rows) < self.total

    def to_dict(self) -> dict:
        return {"layer": self.layer,
                "columns": [item.to_dict() for item in self.columns],
                "rows": [list(row) for row in self.rows],
                "offset": self.offset, "limit": self.limit,
                "total": self.total, "truncated": self.truncated}


@dataclass(frozen=True, slots=True)
class ColumnSpec:
    '''表的一列：类型 + 抽样摘要。

    kind 只有 int/float/text/datetime/bool 五种，**不猜日期**：
    csv 里的 "2020-01" 到底是日期还是编号只有人知道，硬转成时间轴会画出假图；
    xlsx 自带 datetime 类型，那是文件说的，不是我们猜的。

    unique=None 表示去重个数超过上限（"很多"），不是"零个"。
    '''
    name: str
    kind: Literal["int", "float", "text", "datetime", "bool"] = "text"
    missing: int = 0
    unique: int | None = None
    min: Any = None
    max: Any = None
    mean: float | None = None

    def to_dict(self) -> dict:
        return {"name": self.name, "kind": self.kind, "missing": self.missing,
                "unique": self.unique, "min": self.min, "max": self.max,
                "mean": self.mean}


@dataclass(frozen=True, slots=True)
class TableState:
    '''一张表长什么样：几层、几行几列、每列什么类型。

    没有 geometry / crs / bounds——**表不是地理数据**，
    它永远不进地图的 layers，只作为图表的源（或者属性表本身给人看）。
    摘要走 pandas 全表，不存在"抽样口径"这回事（真正卡住的是文件大小）。
    '''
    path: Path
    format: str = "csv"                 # csv | xlsx
    sheets: tuple[str, ...] = ()        # xlsx 的层；csv 没有层
    sheet: str | None = None
    columns: tuple[ColumnSpec, ...] = ()
    rows: int = 0
    size: int = 0
    mtime: float = 0.0

    @property
    def name(self) -> str:
        return self.path.name

    @property
    def multi_sheet(self) -> bool:
        return len(self.sheets) > 1

    def to_dict(self) -> dict:
        return {"path": self.path.as_posix(), "name": self.name,
                "format": self.format, "sheets": list(self.sheets),
                "sheet": self.sheet, "multi_sheet": self.multi_sheet,
                "columns": [item.to_dict() for item in self.columns],
                "rows": self.rows, "size": self.size, "mtime": self.mtime}


@dataclass(frozen=True, slots=True)
class TablePage:
    '''表的一页。to_dict 与 AttributePage 同形（前端一个表格组件吃两种页）。'''
    sheet: str | None
    columns: tuple[ColumnSpec, ...] = ()
    rows: tuple[tuple, ...] = ()
    offset: int = 0
    limit: int = 0
    total: int = 0

    @property
    def truncated(self) -> bool:
        return self.offset + len(self.rows) < self.total

    def to_dict(self) -> dict:
        return {"sheet": self.sheet,
                "columns": [item.to_dict() for item in self.columns],
                "rows": [list(row) for row in self.rows],
                "offset": self.offset, "limit": self.limit,
                "total": self.total, "truncated": self.truncated}


# ---------------------------------------------------------------- 图表
#
# 表的第三块（general / 属性表 / 可视化）。口径仍然是"表不是地理数据"：
# 图表不是一个图层，它是**文档里的一块面板**——挂在地图旁边，不改变地图。
#
# 一个表可能被画成很多张图，所以图不是表的状态，而是 MapDoc.charts 里的条目：
# {表服务, 维度, 度量, 聚合, 图型, 格位}。这样同一张表可以既画柱状又画饼图，
# 也不用给 TableState 塞一份"当前画法"。

ChartKind = Literal["bar", "hbar", "line", "pie", "doughnut"]
ChartAgg = Literal["sum", "mean", "count", "min", "max"]


@dataclass(frozen=True, slots=True)
class ChartSpec:
    '''"这张表怎么画"：一个维度、一个度量、一种聚合、一种图型。

    count 不需要度量（数行就是），其余四种必须给数值列——所以 measure 可空，
    但只在 agg=count 时合法。series_by 是第二分组（堆叠/多线），可选。
    limit 是"最多画几组"，按值降序截断；不是采样，截了会在数据里说清楚。

    字段叫 series_by 而不是 series，是为了给 ChartData.series（数据本身）让路：
    "按哪列分系列"和"系列数据"是两件事，同名会写出读不懂的 spec。

    aspect 是**宽高比**（宽 / 高），不是像素：展示区的宽度由栏定，作者能决定的
    只有"多高"。所以这里存一个比例，渲染时按容器真实宽度换算出高度——
    换屏幕、换栏宽，图都不会被拉扯成另一张脸。
    '''
    by: str
    measure: str | None = None
    agg: ChartAgg = "sum"
    series_by: str | None = None
    kind: ChartKind = "bar"
    limit: int = 12
    title: str = ""
    aspect: float = 4 / 3

    def to_dict(self) -> dict:
        return {"by": self.by, "measure": self.measure, "agg": self.agg,
                "series_by": self.series_by, "kind": self.kind,
                "limit": self.limit, "title": self.title, "aspect": self.aspect}


@dataclass(frozen=True, slots=True)
class ChartSeries:
    '''一条系列：名字 + 每个类目一个值（顺序与 categories 对齐）。'''
    name: str
    values: tuple[float, ...] = ()

    def to_dict(self) -> dict:
        return {"name": self.name, "values": list(self.values)}


@dataclass(frozen=True, slots=True)
class ChartData:
    '''画一张图需要的全部数字：类目 + 一到多条系列。

    groups 是**聚合后**的组数（截断前），truncated 说明 categories 不是全部；
    rows 是参与聚合的行数，dropped 是被 (by/measure 为空) 丢掉的行数——
    这两个数放在响应里，比在界面上写"数据已清洗"有用得多。
    '''
    by: str
    measure: str | None
    agg: ChartAgg
    series_by: str | None
    kind: ChartKind
    title: str
    categories: tuple[str, ...] = ()
    series: tuple[ChartSeries, ...] = ()
    groups: int = 0
    truncated: bool = False
    rows: int = 0
    dropped: int = 0

    def to_dict(self) -> dict:
        return {"by": self.by, "measure": self.measure, "agg": self.agg,
                "series_by": self.series_by, "kind": self.kind, "title": self.title,
                "categories": list(self.categories),
                "series": [item.to_dict() for item in self.series],
                "groups": self.groups, "truncated": self.truncated,
                "rows": self.rows, "dropped": self.dropped}


@dataclass(frozen=True, slots=True)
class ChartSuggestion:
    '''"这张表能怎么画"：一个能直接用的默认组合，加两份候选列清单。

    建议只给一次，用户改过之后就以文档里的 spec 为准——不追着数据变。
    '''
    by: str | None = None
    measure: str | None = None
    agg: ChartAgg = "sum"
    series_by: str | None = None
    kind: ChartKind = "bar"
    limit: int = 12
    dimensions: tuple[str, ...] = ()
    measures: tuple[str, ...] = ()
    reason: str = ""

    def to_dict(self) -> dict:
        return {"by": self.by, "measure": self.measure, "agg": self.agg,
                "series_by": self.series_by, "kind": self.kind, "limit": self.limit,
                "dimensions": list(self.dimensions),
                "measures": list(self.measures), "reason": self.reason}
