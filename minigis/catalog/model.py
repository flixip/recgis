'''catalog 的值对象：全是不可变快照——不持有文件句柄，不缓存像元。

取值粒度分三层，别混：

  View      目录视图：只看文件名与 stat，一个文件都不打开（几万文件也要秒回）
  Resource  视图里的一行：一个数据集 + 它的旁车（shapefile 五件套算一个）
  CogState  单个资源的详情：必须打开文件才知道（波段、概览、是不是 COG）
'''
from __future__ import annotations

from dataclasses import dataclass
from pathlib import Path
from typing import ClassVar, Literal

ResourceKind = Literal["raster", "vector"]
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
    def counts(self) -> dict[str, int]:
        return {"raster": len(self.raster), "vector": len(self.vector),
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
