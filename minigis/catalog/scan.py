r'''目录扫描：把一堆文件名折成"有用的资源 + 被作用域挡掉的东西"。

判据只有白名单 + 旁车归并，**一个文件都不打开**——视图必须扛得住几万个文件。
要打开才能知道的东西（波段、概览、是不是 COG）交给 catalog.inspect。
'''
from __future__ import annotations

import os
from pathlib import Path
from typing import ClassVar

from minigis.catalog.model import (
    Resource, ResourceKind, Sidecar, SidecarRole, Skipped, View,
)


class Rule:
    '''作用域判据：认哪些、归并哪些、扔哪些。全是类属性，改一处全局生效。'''

    RASTER: ClassVar[frozenset[str]] = frozenset(
        {".tif", ".tiff", ".img", ".vrt", ".jp2", ".asc", ".nc"})
    VECTOR: ClassVar[frozenset[str]] = frozenset(
        {".shp", ".geojson", ".gpkg", ".kml", ".gml", ".fgb", ".mif"})
    # 镶嵌描述：不是像素，是"哪个瓦片找哪几个文件"的索引（见 catalog.mosaic）。
    # 它和栅格一样能入图，但属性、发布门槛、删除都走各自的分支，所以单列一个 kind。
    MOSAIC: ClassVar[frozenset[str]] = frozenset({".mosjson"})
    # 表：不是地理数据，永远不进地图；能发布成服务，只作为属性表与图表的源。
    # .xls（老二进制格式）不认：pandas 读它要 xlrd，为一个过时格式多带一个依赖不值。
    TABLE: ClassVar[frozenset[str]] = frozenset({".csv", ".xlsx", ".xlsm"})
    # 工程文件：一张图的文档（层引用 + 相机 + 底图 + 图 + 排版）。它不是数据，
    # 也不是表——点它等于"打开这张图"，所以从名字上就单列一类。
    # 后缀是独占的一个词，不是 ".json" 的变体：`.map.json` 那种写法看着分得清，
    # 实际上任何 "*.json" 的判据都会先把它当普通 json 抢走一次，先比也不干净。
    MAP_SUFFIX: ClassVar[str] = ".mapjson"

    # shapefile 是一个家族：.shp 是本体，其余是旁车（.prj 单独给 projection）
    SHAPEFILE: ClassVar[dict[str, SidecarRole]] = {
        ".shp": "part", ".shx": "part", ".dbf": "part", ".cpg": "part",
        ".sbn": "part", ".sbx": "part", ".qix": "part", ".prj": "projection",
    }

    # 长后缀在前：.ovr.aux.xml 必须先于 .aux.xml 命中，否则 base 会被截成 "x.tif.ovr"
    SIDECAR: ClassVar[tuple[tuple[str, SidecarRole], ...]] = (
        (".ovr.aux.xml", "aux"),
        (".aux.xml", "aux"),
        (".ovr", "overview"),
        (".tfw", "world"), (".jgw", "world"), (".pgw", "world"),
        (".bpw", "world"), (".wld", "world"),
        (".qmd", "style"),
        (".xml", "metadata"),
    )

    JUNK_NAMES: ClassVar[frozenset[str]] = frozenset({"thumbs.db", "desktop.ini", ".ds_store"})
    JUNK_SUFFIX: ClassVar[frozenset[str]] = frozenset(
        {".tmp", ".part", ".log", ".lock", ".swp", ".crdownload"})
    IGNORED_DIRS: ClassVar[frozenset[str]] = frozenset({"__pycache__", "node_modules"})

    @classmethod
    def kind_of(cls, name: str) -> ResourceKind | None:
        lowered = name.lower()
        if lowered.endswith(cls.MAP_SUFFIX) and len(lowered) > len(cls.MAP_SUFFIX):
            return "map"
        suffix = Path(name).suffix.lower()
        if suffix in cls.RASTER:
            return "raster"
        if suffix in cls.VECTOR:
            return "vector"
        if suffix in cls.MOSAIC:
            return "mosaic"
        if suffix in cls.TABLE:
            return "table"
        return None

    @classmethod
    def sidecar_of(cls, name: str) -> tuple[str, SidecarRole] | None:
        '''旁车 -> (它属于哪个文件名, 角色)。不是旁车返回 None。'''
        lowered = name.lower()
        for suffix, role in cls.SIDECAR:
            if lowered.endswith(suffix) and len(name) > len(suffix):
                return name[: -len(suffix)], role
        return None

    @classmethod
    def is_junk(cls, name: str) -> bool:
        lowered = name.lower()
        return lowered in cls.JUNK_NAMES or Path(name).suffix.lower() in cls.JUNK_SUFFIX

    @classmethod
    def companions(cls, path) -> tuple[Path, ...]:
        '''磁盘上**确实存在**的、属于这个数据集的旁车（含 .ovr 这种"外部同名垃圾"）。

        这就是删除时要一起清掉的那批：数据集删了、旁车留着只会变成孤儿，
        下次还得靠 Skipped("sidecar") 去解释它们为什么在那儿。
        '''
        target = Path(path)
        found: list[Path] = []
        if target.suffix.lower() == ".shp":
            # shapefile 是家族：同 stem 的其余成员全算自己的
            found += [other for other in sorted(target.parent.glob(f"{target.stem}.*"))
                      if other != target and other.suffix.lower() in cls.SHAPEFILE]
        found += [p for suffix, _role in cls.SIDECAR
                  if (p := Path(str(target) + suffix)).exists()]
        return tuple(found)


class Scanner:
    '''一趟扫描：目录作用域 + 文件作用域 + 旁车归并。'''

    def __init__(self, *, recursive: bool = True, rule: type[Rule] = Rule):
        self.recursive = recursive
        self.rule = rule

    def scan(self, root) -> View:
        folder = Path(root)
        if not folder.exists():
            raise FileNotFoundError(f"目录不存在：{folder}")
        if not folder.is_dir():
            raise NotADirectoryError(f"不是目录：{folder}")

        resources: list[Resource] = []
        skipped: list[Skipped] = []
        for dirpath, dirnames, filenames in os.walk(folder):
            here = Path(dirpath)
            kept: list[str] = []
            for name in sorted(dirnames):
                if name.startswith(".") or name in self.rule.IGNORED_DIRS:
                    skipped.append(Skipped(here / name, "directory"))
                else:
                    kept.append(name)
            dirnames[:] = kept if self.recursive else []
            self._scan_folder(here, sorted(filenames), resources, skipped)

        resources.sort(key=lambda item: item.path.as_posix())
        skipped.sort(key=lambda item: item.path.as_posix())
        return View(roots=(folder,), resources=tuple(resources), skipped=tuple(skipped))

    # -------------------------------------------------------------- 单个目录

    def _scan_folder(self, folder: Path, names: list[str],
                     resources: list[Resource], skipped: list[Skipped]) -> None:
        candidates: dict[str, tuple[Path, ResourceKind]] = {}
        families: dict[str, dict[str, Path]] = {}
        sidecars: list[tuple[Path, str, SidecarRole]] = []

        for name in names:
            path = folder / name
            if name.startswith("."):
                skipped.append(Skipped(path, "hidden"))
                continue
            if self.rule.is_junk(name):
                skipped.append(Skipped(path, "junk"))
                continue

            suffix = path.suffix.lower()
            if suffix in self.rule.SHAPEFILE:
                families.setdefault(path.stem, {})[suffix] = path
                continue

            found = self.rule.sidecar_of(name)
            if found is not None:
                sidecars.append((path, *found))
                continue

            kind = self.rule.kind_of(name)
            if kind is None:
                skipped.append(Skipped(path, "unrecognized"))
                continue
            candidates[name] = (path, kind)

        # shapefile 家族：没有 .shp 的家族不算数据集，整族按旁车跳过
        for stem, parts in sorted(families.items()):
            main = parts.get(".shp")
            if main is None:
                for path in parts.values():
                    skipped.append(Skipped(path, "sidecar"))
                continue
            extras = tuple(Sidecar(path, self.rule.SHAPEFILE[suffix])
                           for suffix, path in sorted(parts.items()) if suffix != ".shp")
            resources.append(self._resource(main, "vector", extras))

        by_stem = {Path(name).stem: name for name in candidates}

        attached: dict[str, list[Sidecar]] = {name: [] for name in candidates}
        for path, base, role in sidecars:
            owner = base if base in attached else by_stem.get(base)
            if owner is None:
                skipped.append(Skipped(path, "sidecar"))    # 孤立的旁车，指不到本体
                continue
            attached[owner].append(Sidecar(path, role))

        for name in sorted(candidates):
            path, kind = candidates[name]
            resources.append(self._resource(path, kind, tuple(attached[name])))

    @staticmethod
    def _resource(path: Path, kind: ResourceKind, sidecars: tuple[Sidecar, ...]) -> Resource:
        try:
            stat = path.stat()
            size, mtime = stat.st_size, stat.st_mtime
        except OSError:
            size, mtime = 0, 0.0
        return Resource(path=path, kind=kind, size=size, mtime=mtime, sidecars=sidecars)
