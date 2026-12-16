"""转 COG：把任意栅格重排成云优化布局（平铺 + 压缩 + 内嵌概览）。

面板上的三段就是参数的三段：

  输入   一个路径。可以直接写，也可以从侧栏"连接文件夹"那份清单里挑——
         下拉只是快捷方式，工具本身不要求先挂载（发布服务同理）。
  中间   压缩、块大小、预测器、概览重采样、概览层数、线程。默认值是连续影像
         的常用组合；分类/离散值要把重采样换成 nearest 或 mode，否则颜色会串，
         这一条在校验里给黄字，不替用户改默认。
  输出   目录默认源所在目录，文件名默认 `<stem>_cog.tif`；同名文件在且没勾
         "覆盖"就是 error，按钮直接灰掉。

为什么"已经是 COG"只是警告不是错误：参数（压缩/块大小）可能就是要换的，
拦下来反而没有退路；警告把话说清楚，让用户自己决定值不值得再排一遍。
"""
from __future__ import annotations

from dataclasses import dataclass
from pathlib import Path

from minigis.catalog import cog
from minigis.catalog.scan import Rule
from minigis.core.rasterslv import detect

from minigis.tools.base import Check, Params, Tool, _flag, _number, _text

# 面板上的下拉就是这几个常量，端点不另开一份
COMPRESSIONS = cog.COMPRESSIONS
PREDICTORS = cog.PREDICTORS
RESAMPLINGS = ("AVERAGE", "NEAREST", "MODE", "BILINEAR", "CUBIC", "CUBICSPLINE", "LANCZOS")
# 概览层数 0 = 由驱动按尺寸自己定（现状），给 1–8 让"我要更小的缩略图"可调
OVERVIEW_COUNTS = (0, 3, 4, 5, 6, 7, 8)
# 块大小：GDAL 要求 16 的倍数；128 以下全是碎片，2048 以上单块吃内存
BLOCKSIZES = (256, 512, 1024, 2048)


@dataclass
class CogParams(Params):
    source: str = ""
    dest_dir: str = ""
    filename: str = ""
    compress: str = "DEFLATE"
    blocksize: int = 512
    predictor: str = "NO"
    level: int = 0
    overview_resampling: str = "AVERAGE"
    overview_count: int = 0
    num_threads: str = "ALL_CPUS"
    overwrite: bool = False

    @classmethod
    def from_form(cls, form):
        form = form if isinstance(form, dict) else {}
        return cls(
            source=_text(form, "source"),
            dest_dir=_text(form, "dest_dir"),
            filename=_text(form, "filename"),
            compress=(_text(form, "compress", "DEFLATE") or "DEFLATE").upper(),
            blocksize=_number(form, "blocksize", 512),
            predictor=(_text(form, "predictor", "NO") or "NO").upper(),
            level=_number(form, "level", 0),
            overview_resampling=(_text(form, "overview_resampling", "AVERAGE") or "AVERAGE").upper(),
            overview_count=_number(form, "overview_count", 0),
            num_threads=_text(form, "num_threads", "ALL_CPUS") or "ALL_CPUS",
            overwrite=_flag(form, "overwrite"),
        )

    # ---------------------------------------------------------------- 路径

    def source_path(self) -> Path:
        return Path(self.source).expanduser() if self.source else Path()

    def target(self) -> Path | None:
        """产物路径：目录缺省跟源走，文件名缺省 `<stem>_cog.tif`。"""
        source = self.source_path()
        if not source.name:
            return None
        folder = Path(self.dest_dir).expanduser() if self.dest_dir else source.parent
        name = self.filename or f"{source.stem}_cog.tif"
        return folder / name

    def options(self) -> cog.CogOptions:
        return cog.CogOptions(
            compress=self.compress, blocksize=self.blocksize, predictor=self.predictor,
            level=self.level, overview_resampling=self.overview_resampling,
            overview_count=self.overview_count, num_threads=self.num_threads,
        )

    # ---------------------------------------------------------------- 校验

    def validate(self) -> Check:
        check = Check()
        source = self.source_path()
        meta = None

        if not self.source:
            check.fail("source", "先选一个栅格文件：可以从侧栏目录里挑，也可以直接写路径")
        elif not source.exists():
            check.fail("source", f"文件不存在：{source.as_posix()}")
        else:
            try:
                meta = detect(source)                  # 打不开就不是栅格（或权限/格式问题）
            except Exception as exc:                   # noqa: BLE001 - GDAL 的原文最有用
                check.fail("source", f"打不开，不是能读的栅格：{exc}")
            else:
                check.detail.update({
                    "shape": list(meta.shape), "bands": meta.bands_count,
                    "dtypes": meta.dtypes, "driver": meta.driver,
                    "crs": meta.crs, "layout": meta.layout,
                })

        if meta is not None:
            before = cog.check(source)
            if before.is_cog:
                check.warn("source",
                           "它已经是 COG：再转只会按新参数重排一遍（压缩/分块会变），像元值不动")
            if meta.palette and self.overview_resampling not in ("NEAREST", "MODE"):
                check.warn("overview_resampling",
                           "源带调色板：概览要用 NEAREST 或 MODE，否则颜色会串到别的类")

        folder = self.target()
        if folder is not None:
            if not folder.parent.exists():
                check.warn("dest_dir", f"目录还不存在：{folder.parent.as_posix()}，执行时会新建")
            if self.filename and any(sep in self.filename for sep in ("/", "\\")):
                check.fail("filename", "文件名不能带路径，目录写在上面的「输出目录」里")
            elif folder.suffix.lower() not in (".tif", ".tiff"):
                check.fail("filename", "产物要写成 .tif / .tiff")
            if source.name and folder == source:
                check.fail("filename", "目标就是源文件本身：换一个名字，或者换一个目录")
            elif folder.exists() and not source.samefile(folder) and not self.overwrite:
                check.fail("overwrite", f"{folder.name} 已存在：勾上「覆盖」才会重写它")

        if self.blocksize <= 0 or self.blocksize % 16:
            check.fail("blocksize", "块大小必须是 16 的倍数（GDAL 的硬约束）")
        elif not 128 <= self.blocksize <= 4096:
            check.warn("blocksize", "块大小通常在 256–1024：太小是碎片，太大单块吃内存")

        if self.compress not in COMPRESSIONS:
            check.fail("compress", f"不认识的压缩 {self.compress}，可选 {'/'.join(COMPRESSIONS)}")
        cap = cog.LEVEL_CAP.get(self.compress, 0)
        if self.level:
            if not cap:
                check.warn("level", f"{self.compress} 不认 LEVEL，这个值会被忽略")
            elif not 1 <= self.level <= cap:
                check.fail("level", f"{self.compress} 的 LEVEL 是 1–{cap}")

        if self.predictor not in PREDICTORS:
            check.fail("predictor", f"预测器只有 {'/'.join(PREDICTORS)}")
        elif self.predictor != "NO" and self.compress not in cog.PREDICTED:
            check.warn("predictor", f"只有 {'/'.join(sorted(cog.PREDICTED))} 认预测器，这个组合会忽略它")

        if self.overview_resampling not in RESAMPLINGS:
            check.fail("overview_resampling", f"概览重采样可选 {'/'.join(RESAMPLINGS)}")
        if self.overview_count and not 1 <= self.overview_count <= 12:
            check.fail("overview_count", "概览层数填 0（自动）或 1–12")

        if self.target() is not None:
            check.detail["target"] = self.target().as_posix()
        return check


class CogTool(Tool):
    id = "cog"
    title = "转 COG"
    brief = "重排成云优化布局：平铺 + 压缩 + 内嵌概览；产物另写一份，不动源。"
    params = CogParams

    def run(self, params: CogParams, report) -> dict:
        check = params.validate()
        if not check.ok:                            # 两次请求之间文件可能被删/改名
            raise ValueError(check.errors[0].message)

        source = params.source_path()
        target = params.target()
        assert target is not None
        report("检查源", 3)
        before = cog.check(source)

        report("重排为 COG", 8)

        def progress(pct: int) -> None:
            report("重排为 COG", 8 + int(pct * 0.82))

        made = cog.convert(str(source), mode="cog", dest=str(target),
                           overwrite=params.overwrite, options=params.options(),
                           on_progress=progress)
        report("复核产物", 92)
        meta = detect(made.target)
        return {
            "source": source.as_posix(),
            "target": Path(made.target).as_posix(),
            "dir": Path(made.target).parent.as_posix(),
            "name": Path(made.target).name,
            "created": made.created,
            "was_cog": before.is_cog,
            "size": Path(made.target).stat().st_size,
            "shape": list(meta.shape), "bands": meta.bands_count,
            "dtypes": meta.dtypes, "overviews": meta.ovrs,
            "compress": params.compress, "blocksize": params.blocksize,
            "is_cog": bool(meta.is_cog),
        }


@dataclass
class CogInplaceParams(Params):
    """原地转 COG 只认一个源路径：没有输出参数，落点就是源文件本身。"""
    source: str = ""

    @classmethod
    def from_form(cls, form):
        form = form if isinstance(form, dict) else {}
        return cls(source=_text(form, "source"))

    def validate(self) -> Check:
        check = Check()
        source = Path(self.source).expanduser() if self.source else Path()
        if not self.source:
            check.fail("source", "先选一个栅格文件")
        elif not source.exists():
            check.fail("source", f"文件不存在：{source.as_posix()}")
        elif Rule.kind_of(source.name) != "raster":
            check.fail("source", "只有栅格文件能原地转为 COG")
        else:
            try:
                state = cog.check(source)
            except Exception as exc:                   # noqa: BLE001 - GDAL 原文最有用
                check.fail("source", f"打不开，不是能读的栅格：{exc}")
            else:
                if state.is_cog:
                    check.fail("source", "它已经是 COG，不需要再转")
        return check


class CogInplaceTool(Tool):
    """开始页「打开」里发布前的原地转换：写同目录临时文件，复核后替换源路径。"""
    id = "cog_inplace"
    title = "原地转 COG"
    brief = "把栅格原地替换成 COG，服务与地图引用的路径不变。"
    params = CogInplaceParams

    def run(self, params: CogInplaceParams, report) -> dict:
        check = params.validate()
        if not check.ok:
            raise ValueError(check.errors[0].message)
        source = Path(params.source).expanduser()
        report("检查源文件", 3)

        def progress(pct: int) -> None:
            report("原地重写为 COG", 5 + int(pct * 0.86))

        made = cog.convert_in_place(source, on_progress=progress)
        report("复核 COG 产物", 95)
        meta = detect(source)
        return {
            "path": source.as_posix(),
            "name": source.name,
            "created": made.created,
            "in_place": True,
            "is_cog": bool(meta.is_cog),
            "size": source.stat().st_size,
        }


__all__ = ['BLOCKSIZES', 'COMPRESSIONS', 'CogInplaceParams', 'CogInplaceTool',
           'CogParams', 'CogTool', 'OVERVIEW_COUNTS', 'PREDICTORS', 'RESAMPLINGS']
