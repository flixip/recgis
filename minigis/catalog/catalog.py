'''Catalog：连接物理文件夹，给视图，转 COG，读矢量要素。

它不缓存文件内容、不持有句柄、不认识前端——视图是"零打开"的纯文件名推断，
详情（CogState / VectorState）与转化才真正打开文件。
'''
from __future__ import annotations

from itertools import chain
from pathlib import Path
from typing import ClassVar

from minigis.catalog.chart import data as chart_data
from minigis.catalog.chart import parse_spec as chart_spec
from minigis.catalog.chart import suggest as chart_suggest
from minigis.catalog.cog import FACTORS, MODES, RESAMPLING, check, convert, convert_in_place
from minigis.catalog.info import (
    TABLE_LIMIT, TABLE_MAX, attribute_page, expression_info, raster_info, vector_info,
)
from minigis.catalog.model import (
    AttributePage, ChartData, ChartSuggestion, CogState, Conversion, ConversionMode,
    Deletion, FeaturePage, RasterInfo, Resource, TablePage, TableState, VectorInfo,
    VectorState, View,
)
from minigis.catalog.mosaic import MosaicError as mosaic_error
from minigis.catalog.mosaic import info as mosaic_info
from minigis.catalog.mosaic import inspect as mosaic_inspect
from minigis.catalog.mosaic import state as mosaic_state
from minigis.catalog.scan import Rule, Scanner
from minigis.catalog.table import TABLE_LIMIT as TABLE_PAGE_LIMIT
from minigis.catalog.table import page as table_page
from minigis.catalog.table import state as table_state
from minigis.catalog.vector import VECTOR_LIMIT
from minigis.catalog.vector import check as vector_check
from minigis.catalog.vector import features as vector_features


class Catalog:
    '''一个 catalog = 一组挂载目录 + 八个能力（视图 / 栅格检查+属性 / 矢量检查+属性+要素 /
    属性表 / 转化 / 删除）。'''

    FACTORS: ClassVar[tuple[int, ...]] = FACTORS
    RESAMPLING: ClassVar[str] = RESAMPLING
    MODES: ClassVar[tuple[ConversionMode, ...]] = MODES
    RULE: ClassVar[type[Rule]] = Rule
    VECTOR_LIMIT: ClassVar[int] = VECTOR_LIMIT
    TABLE_LIMIT: ClassVar[int] = TABLE_LIMIT
    TABLE_MAX: ClassVar[int] = TABLE_MAX

    def __init__(self, *roots):
        self._roots: list[Path] = []
        for root in roots:
            self.mount(root)

    @property
    def roots(self) -> tuple[Path, ...]:
        return tuple(self._roots)

    # -------------------------------------------------------------- 挂载

    def mount(self, root) -> Path:
        '''把一个物理目录接进来。路径存在性当场校验，不等到扫描才报错。'''
        path = Path(root).expanduser().resolve()
        if not path.exists():
            raise FileNotFoundError(f"目录不存在：{path}")
        if not path.is_dir():
            raise NotADirectoryError(f"不是目录：{path}")
        if path not in self._roots:
            self._roots.append(path)
        return path

    def unmount(self, root) -> None:
        path = Path(root).expanduser().resolve()
        if path not in self._roots:
            raise KeyError(f"{path} 不在 catalog 里")
        self._roots.remove(path)

    # -------------------------------------------------------------- 视图

    def view(self, root=None, *, recursive: bool = True) -> View:
        '''给一份资源视图。root=None 表示把已挂载的目录合并成一份。'''
        scanner = Scanner(recursive=recursive, rule=self.RULE)
        if root is not None:
            path = Path(root).expanduser().resolve()
            if path not in self._roots:
                raise KeyError(f"{path} 未挂载；先 mount 再 view")
            return scanner.scan(path)

        views = [scanner.scan(path) for path in self._roots]
        return View(
            roots=tuple(self._roots),
            resources=tuple(chain.from_iterable(v.resources for v in views)),
            skipped=tuple(chain.from_iterable(v.skipped for v in views)),
        )

    def resource(self, path) -> Resource | None:
        '''按绝对路径或"相对某个根"的路径找一项（复用视图推出的一行）。'''
        target = Path(path).expanduser()
        if target.is_absolute():
            for resource in self.view().resources:
                if resource.path == target:
                    return resource
            return None
        return self.view().find(target)

    # -------------------------------------------------------------- 检查 / 转化

    def inspect(self, path) -> CogState:
        '''能不能入图：有概览就给过，没有就给出下一步（见 CogState.advice）。'''
        if Path(path).suffix.lower() in Rule.MOSAIC:
            return mosaic_inspect(path)
        return check(path)

    def raster_info(self, path) -> RasterInfo:
        '''栅格属性：网格/结构 + 每波段抽样统计 + 取值画像。
        统计是抽样（最粗概览/降采样），sample_factor 与 sample_pixels 说明口径。
        镶嵌（.mosjson）没有自己的像元，借第一块源的结构与统计。'''
        if Path(path).suffix.lower() in Rule.MOSAIC:
            return mosaic_info(path)
        return raster_info(path)

    def expression_info(self, path, expression: str) -> RasterInfo:
        '''表达式服务的属性：波数与统计按公式结果算（源文件只是它借的底）。
        .mosjson 也一样：先换成首源，再套公式。'''
        target = Path(path)
        if target.suffix.lower() in Rule.MOSAIC:
            made = mosaic_state(target)
            if not made.sources:
                raise mosaic_error(f'{target.name} 里一块源都没有')
            return expression_info(made.sources[0], expression)
        return expression_info(target, expression)

    def vector_info(self, path, layer: str | None = None) -> VectorInfo:
        '''矢量属性：基本信息 + 点/线/面构成 + 字段表（不读属性行）。'''
        return vector_info(path, layer)

    def vector_table(self, path, *, layer: str | None = None,
                     offset: int = 0, limit: int = TABLE_LIMIT) -> AttributePage:
        '''属性表一页：不含几何，offset/limit 分页，上限 TABLE_MAX。'''
        return attribute_page(path, layer, offset=offset, limit=limit)

    def vector(self, path, layer: str | None = None) -> VectorState:
        '''矢量能不能入图：坐标系、字段、层清单、当前层要素数（不读几何）。'''
        return vector_check(path, layer)

    def features(self, path, *, layer: str | None = None,
                 limit: int = VECTOR_LIMIT,
                 simplify: float | None = None) -> FeaturePage:
        '''取前 limit 个要素，统一到 WGS84；给的是不是全量看 truncated。'''
        return vector_features(path, layer=layer, limit=limit, simplify=simplify)

    # -------------------------------------------------------------- 表（不是地理数据）

    def table(self, path, sheet: str | None = None) -> TableState:
        '''表的结构与列摘要：类型、缺失、唯一值数、范围。没有坐标系，也没有范围。'''
        return table_state(path, sheet)

    def table_page(self, path, *, sheet: str | None = None,
                   offset: int = 0, limit: int = TABLE_PAGE_LIMIT) -> TablePage:
        '''表的一页：offset/limit 分页，列定义跟第一页同一份。'''
        return table_page(path, sheet=sheet, offset=offset, limit=limit)

    def table_suggest(self, path, sheet: str | None = None) -> ChartSuggestion:
        '''这张表能怎么画：一个默认组合 + 维度/度量候选。'''
        return chart_suggest(self.table(path, sheet))

    def table_chart(self, path, spec, *, sheet: str | None = None) -> ChartData:
        '''按 spec 聚合出一张图的数据。聚合在服务端算，前端只画。'''
        state = self.table(path, sheet)
        return chart_data(state, chart_spec(spec), sheet=state.sheet)

    def convert(self, path, *, mode: ConversionMode = "auto",
                factors: tuple[int, ...] | None = None,
                resampling: str | None = None,
                dest=None, overwrite: bool = False) -> Conversion:
        '''生成概览 / 重写 COG。默认 auto：内部优先、已够用就不动。'''
        return convert(path, mode=mode, factors=factors, resampling=resampling,
                       dest=dest, overwrite=overwrite)

    def convert_in_place(self, path, *, on_progress=None) -> Conversion:
        '''原地替换成 COG：先写同目录临时文件，复核通过后替换原路径（开始页发布前置）。'''
        return convert_in_place(path, on_progress=on_progress)

    # -------------------------------------------------------------- 删除

    def delete(self, path, *, keep_sidecars: bool = False) -> Deletion:
        '''删一个数据集，顺手把它名下的旁车一起清掉。

        旁车 = .ovr（外挂概览）/ .aux.xml / .tfw 之类 + shapefile 家族其余成员。
        数据集一删，这些东西就全成了指不到本体的孤儿，留着是负担不是资产。
        keep_sidecars=True 只删本体，剩下的旁车会让视图报 Skipped("sidecar")。
        '''
        target = Path(path).expanduser().resolve()
        if not target.exists():
            raise FileNotFoundError(f"文件不存在：{target}")
        if target.is_dir():
            raise IsADirectoryError(f"这是目录：{target}")
        if not any(target.is_relative_to(root) for root in self._roots):
            raise ValueError(f"{target} 不在任何已挂载目录里，catalog 不碰它")
        if self.RULE.sidecar_of(target.name) is not None:
            raise ValueError(f"{target.name} 是旁车、不是数据集本体；删本体才能连带清旁车")
        if self.RULE.kind_of(target.name) is None:
            raise ValueError(f"{target.name} 不在白名单里，catalog 不删不认识的文件")

        companions = () if keep_sidecars else self.RULE.companions(target)
        freed = sum(item.stat().st_size for item in (target, *companions))
        for item in (target, *companions):
            item.unlink(missing_ok=True)
        return Deletion(path=target, removed=(target, *companions), freed_bytes=freed)
