'''Catalog：连接物理文件夹，给视图，转 COG，读矢量要素。

它不缓存文件内容、不持有句柄、不认识前端——视图是"零打开"的纯文件名推断，
详情（CogState / VectorState）与转化才真正打开文件。
'''
from __future__ import annotations

from itertools import chain
from pathlib import Path
from typing import ClassVar

from minigis.catalog.cog import FACTORS, MODES, RESAMPLING, check, convert
from minigis.catalog.model import (
    CogState, Conversion, ConversionMode, Deletion, FeaturePage, Resource,
    VectorState, View,
)
from minigis.catalog.scan import Rule, Scanner
from minigis.catalog.vector import VECTOR_LIMIT
from minigis.catalog.vector import check as vector_check
from minigis.catalog.vector import features as vector_features


class Catalog:
    '''一个 catalog = 一组挂载目录 + 五个能力（视图 / 栅格检查 / 矢量检查+要素 / 转化 / 删除）。'''

    FACTORS: ClassVar[tuple[int, ...]] = FACTORS
    RESAMPLING: ClassVar[str] = RESAMPLING
    MODES: ClassVar[tuple[ConversionMode, ...]] = MODES
    RULE: ClassVar[type[Rule]] = Rule
    VECTOR_LIMIT: ClassVar[int] = VECTOR_LIMIT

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
        return check(path)

    def vector(self, path, layer: str | None = None) -> VectorState:
        '''矢量能不能入图：坐标系、字段、层清单、当前层要素数（不读几何）。'''
        return vector_check(path, layer)

    def features(self, path, *, layer: str | None = None,
                 limit: int = VECTOR_LIMIT,
                 simplify: float | None = None) -> FeaturePage:
        '''取前 limit 个要素，统一到 WGS84；给的是不是全量看 truncated。'''
        return vector_features(path, layer=layer, limit=limit, simplify=simplify)

    def convert(self, path, *, mode: ConversionMode = "auto",
                factors: tuple[int, ...] | None = None,
                resampling: str | None = None,
                dest=None, overwrite: bool = False) -> Conversion:
        '''生成概览 / 重写 COG。默认 auto：内部优先、已够用就不动。'''
        return convert(path, mode=mode, factors=factors, resampling=resampling,
                       dest=dest, overwrite=overwrite)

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
