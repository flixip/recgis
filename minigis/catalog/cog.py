'''检查"能不能入图" + 四种转化。

三种基础模式的语义边界（不存在"默认顺手就改原文件"这种事）：

  external  原文件一字不动，旁车 <文件>.ovr        传统做法，很多软件默认这一档
  internal  就地在原文件里加概览（不重写、不压缩）   已有 .ovr 时需 overwrite 才动手
  cog       重写为真正的 COG（平铺 + 压缩 + 内嵌概览）产物默认 <stem>_cog.tif

外加一个默认的 auto：内部优先、尊重现状——

  1. 已有概览且覆盖了要的层级  -> 什么都不做（created=False）
  2. 概览已经内嵌              -> 内部重建，绝不再加外挂
  3. 没有概览（或只有外挂）    -> 外挂 .ovr
  4. 外挂建到一半被告知里面其实有内嵌 -> 回退到内部重建

第 2、4 条不只是偏好，也是 GDAL 的硬约束：已有内嵌概览时 gdaladdo 直接报
"Cannot add external overviews when there are already internal overviews"
（退出码 100）。所以"内部有还要生成"的唯一泄压口是内部；那份外挂就成了
脏旁车，删不删由调用方决定——我们不动别人建的文件。

三种都不动源文件的像元值；重采样默认 nearest——分类数据只能用"投票"，
不能用"平均"，这一条在渲染理论里已经写过。
'''
from __future__ import annotations

import os
import tempfile
from dataclasses import dataclass
from pathlib import Path
from typing import Final

from minigis.core.gdalcmd import gdaladdo_cmd, gdaltranslate_cmd, run
from minigis.core.rasterslv import detect

from minigis.catalog.model import CogState, Conversion, ConversionMode

FACTORS: Final[tuple[int, ...]] = (2, 4, 8, 16, 32)
RESAMPLING: Final[str] = "nearest"
VALID_RESAMPLING: Final[frozenset[str]] = frozenset({
    "nearest", "average", "bilinear", "cubic", "cubicspline", "lanczos", "mode", "gauss", "rms",
})
MODES: Final[tuple[ConversionMode, ...]] = ("auto", "external", "internal", "cog")

# COG 驱动的创建参数（gdal.org/drivers/raster/cog）：这里只放面板上真给用户调的那几条。
# 不给的就是驱动的默认值，别在代码里替它猜一遍。
COMPRESSIONS: Final[tuple[str, ...]] = (
    "DEFLATE", "ZSTD", "LZW", "NONE", "JPEG", "WEBP", "LERC", "LERC_DEFLATE", "LERC_ZSTD", "LZMA",
)
# 只有这三个压缩算法认 predictor；给了别的组合等于白写，所以拼参数时会丢掉。
PREDICTED: Final[frozenset[str]] = frozenset({"DEFLATE", "ZSTD", "LZW"})
PREDICTORS: Final[tuple[str, ...]] = ("NO", "YES", "STANDARD", "FLOATING_POINT")
BIGTIFFS: Final[tuple[str, ...]] = ("IF_SAFER", "YES", "NO", "IF_NEEDED")
# LEVEL 的下限/上限随算法走：DEFLATE 到 9（libdeflate 12），ZSTD 到 22，LZW/NONE 不收。
LEVEL_CAP: Final[dict[str, int]] = {"DEFLATE": 12, "ZSTD": 22, "LZMA": 9,
                                    "LERC_DEFLATE": 12, "LERC_ZSTD": 22}


@dataclass(frozen=True)
class CogOptions:
    '''转 COG 的中间参数：面板上那一排下拉就是这几个字段。

    概览重采样默认 AVERAGE（连续影像缩略图不糊）；分类/离散值要 NEAREST 或 MODE，
    这一条写在校验的警告里，不替用户改默认——默认按数据形态猜会让人以为参数没生效。
    '''
    compress: str = "DEFLATE"
    blocksize: int = 512
    predictor: str = "NO"
    level: int = 0
    overview_resampling: str = "AVERAGE"
    overview_count: int = 0
    num_threads: str = "ALL_CPUS"
    bigtiff: str = "IF_SAFER"

    def creation_options(self) -> tuple[str, ...]:
        '''翻成 `-co KEY=VALUE` 序列；不适用（如 NONE 配 predictor）的直接不写。'''
        out = [f"COMPRESS={self.compress}", f"BLOCKSIZE={self.blocksize}"]
        if self.predictor != "NO" and self.compress in PREDICTED:
            out.append(f"PREDICTOR={self.predictor}")
        if self.level:
            out.append(f"LEVEL={self.level}")
        out.append(f"OVERVIEW_RESAMPLING={self.overview_resampling.upper()}")
        if self.overview_count:
            out.append(f"OVERVIEW_COUNT={self.overview_count}")
        if self.num_threads:
            out.append(f"NUM_THREADS={self.num_threads}")
        out.append(f"BIGTIFF={self.bigtiff}")
        return tuple(out)


def check(path) -> CogState:
    '''这个文件能不能直接入图：有没有概览、概览在哪、是不是 COG。

    "有概览"的判据是 GDAL 能读到的因子（内嵌与外挂都算）。
    概览在哪的判断是启发式：<文件>.ovr 存在就报 external——两者同时存在本身
    就是脏状态（internal 模式的校验会挡住这种混用），所以不在这里替它猜。
    '''
    target = Path(path)
    if not target.exists():
        raise FileNotFoundError(f"文件不存在：{target}")

    meta = detect(target)
    overviews = tuple(meta.ovrs)
    ovr = Path(str(target) + ".ovr")
    if overviews and ovr.exists():
        source = "external"
    elif overviews:
        source = "internal"
    else:
        source = "none"

    # detect() 的 is_cog 是"分块 + 有概览"，但外挂 .ovr 也算"有概览"——那一档必须先剔掉，
    # 否则刚生成 .ovr 的普通 tif 会被误判成 COG（它连内嵌金字塔都没有）。
    is_cog = meta.layout == "COG" or (meta.tiled and source == "internal")

    return CogState(path=target, is_cog=is_cog, overviews=overviews, source=source,
                    shape=tuple(meta.shape), bands=meta.bands_count, driver=meta.driver)


def convert(path, *, mode: ConversionMode = "auto",
            factors: tuple[int, ...] | None = None,
            resampling: str | None = None,
            dest=None, overwrite: bool = False,
            options: CogOptions | None = None,
            on_progress=None) -> Conversion:
    '''把一个栅格转成"有概览"的形态。mode 见模块开头那张表。

    auto 是默认：已经够用就原地不动（created=False），不够用就按"概览现在住哪"
    决定位置——内嵌就继续内嵌，否则外挂。external / internal 是强制指定，
    指定到与现状冲突的一侧会直接报错，而不是偷偷改到另一侧。

    external / internal 都不接受 dest（产物位置由文件本身决定）；
    cog 默认写 <stem>_cog.tif，绝不覆盖源文件。

    options 只对 cog 生效（COG 驱动的创建参数）；on_progress(pct) 把 GDAL 的
    百分比流喂出去，作业面板靠它显示真实进度，不画假的匀速条。
    '''
    if mode not in MODES:
        raise ValueError(f"未知模式 {mode!r}，可选 {'/'.join(MODES)}")
    target_file = Path(path)
    if not target_file.exists():
        raise FileNotFoundError(f"文件不存在：{target_file}")

    factors = tuple(FACTORS if factors is None else factors)
    if not factors:
        raise ValueError("概览因子不能为空")
    resampling = RESAMPLING if resampling is None else resampling
    if resampling not in VALID_RESAMPLING:
        raise ValueError(f"不支持的重采样 {resampling!r}，可选 {sorted(VALID_RESAMPLING)}")

    state = check(target_file)
    auto = mode == "auto"

    if auto:
        # 已经有概览且覆盖了要的层级：不动。概览是算出来的，不是配置项。
        if state.source != "none" and set(factors) <= set(state.overviews):
            return Conversion(source=target_file, target=target_file, mode="auto",
                              factors=state.overviews, resampling=resampling, created=False)
        mode = state.residence      # 内部优先：内嵌就继续内嵌，没有内嵌才外挂

    if mode == "external":
        if dest is not None:
            raise ValueError("external 模式的产物固定是 <文件>.ovr，不接受 dest")
        if state.source == "internal":
            raise ValueError("该文件已有内嵌概览，内部优先：要重建请 mode='internal'；"
                             "GDAL 本身也拒绝在内嵌存在时再加外挂概览")
        ovr = Path(str(target_file) + ".ovr")
        if ovr.exists() and not (overwrite or auto):
            raise FileExistsError(f"{ovr} 已存在；要重建请 overwrite=True")
        try:
            run(gdaladdo_cmd(str(target_file), list(factors), resample=resampling,
                             extra_args=["-ro", "--config", "COMPRESS_OVERVIEW", "DEFLATE"]))
        except RuntimeError as exc:
            # GDAL 自己会说"Cannot add external overviews when there are already
            # internal overviews"——这句话本身就是"里面已经有内嵌"的证明。
            if "Cannot add external overviews" in str(exc):
                if auto:      # 内部优先：外挂加不上，那就回内部重建
                    return convert(target_file, mode="internal", factors=factors,
                                   resampling=resampling, overwrite=True)
                raise ValueError("文件里已有内嵌概览（可能是外挂先建、后来又内嵌），"
                                 "外挂加不上；请用 mode='internal' 重建，或先删掉 .ovr") from None
            raise
        if not ovr.exists():
            raise RuntimeError(f"gdaladdo 没有生成 {ovr}：文件不可写，或该驱动不支持外挂概览")
        return Conversion(source=target_file, target=ovr, mode=mode,
                          factors=factors, resampling=resampling)

    if mode == "internal":
        if dest is not None:
            raise ValueError("internal 模式就地改原文件，不接受 dest")
        ovr = Path(str(target_file) + ".ovr")
        mixed = ovr.exists()
        if mixed and not overwrite:
            raise ValueError(f"{ovr.name} 还在：内嵌与外挂并存是脏状态，"
                             "确需在内部重建请 overwrite=True（我们不会替你删旁车）")
        run(gdaladdo_cmd(str(target_file), list(factors), resample=resampling))
        if not mixed:
            # 有 .ovr 时 GDAL 的概览计数被它遮住，检不出内嵌；那种情况下只能信退出码
            state = check(target_file)
            if state.source != "internal":
                raise RuntimeError("gdaladdo 跑完仍检不出内嵌概览（概览跑到旁车去了？），检查驱动与写权限")
        return Conversion(source=target_file, target=target_file, mode=mode,
                          factors=factors, resampling=resampling)

    # mode == "cog"
    out = Path(dest) if dest is not None else target_file.with_name(f"{target_file.stem}_cog.tif")
    if out == target_file:
        raise ValueError("cog 模式要写新文件；就地替换请用 internal 模式")
    if out.exists() and not overwrite:
        raise FileExistsError(f"{out} 已存在；要覆盖请 overwrite=True")
    out.parent.mkdir(parents=True, exist_ok=True)

    upper = resampling.upper()
    extra = ["-of", "COG"]
    if options is None:
        # 老调用（/api/catalog/convert）：没有参数面板，按分类数据最稳的一套写死
        extra += ["-co", "COMPRESS=DEFLATE", "-co", "BLOCKSIZE=512",
                  "-co", f"RESAMPLING={upper}", "-co", f"OVERVIEW_RESAMPLING={upper}",
                  "-co", "BIGTIFF=IF_SAFER"]
    else:
        # 参数面板给的组合原样交给驱动；概览重采样是面板上那一个选择，
        # 不再额外塞 RESAMPLING（它管的是重投影，这里没有重投影）
        for item in options.creation_options():
            extra += ["-co", item]
    run(gdaltranslate_cmd(str(target_file), str(out), extra_args=extra),
        on_progress=on_progress)
    state = check(out)
    if not (state.is_cog and state.ready):
        raise RuntimeError(f"产物不是 COG 或不达标（is_cog={state.is_cog}, ready={state.ready}, "
                           f"ovrs={state.overviews}）")
    return Conversion(source=target_file, target=out, mode=mode,
                      factors=factors, resampling=resampling)


def convert_in_place(path, *, options: CogOptions | None = None,
                     on_progress=None) -> Conversion:
    """把一份栅格**原地**重写成 COG：先写同目录临时文件，复核通过后替换原路径。

    和 `mode='cog'` 的区别只在落点：后者另写 `<stem>_cog.tif`，绝不覆盖源文件；
    这里是开始页「打开」那一栏的发布前置步骤——服务/地图里引用的还是同一个路径，
    所以必须原地替换。失败时临时文件删掉，原文件一个字节都不动。
    """
    target = Path(path)
    if not target.exists():
        raise FileNotFoundError(f"文件不存在：{target}")
    if not target.is_file():
        raise ValueError(f"不是文件：{target}")

    before = check(target)
    if before.is_cog:
        return Conversion(source=target, target=target, mode="cog",
                          factors=before.overviews or FACTORS,
                          resampling=RESAMPLING, created=False)

    fd, tmp_name = tempfile.mkstemp(prefix=f".{target.stem}.", suffix=".cogtmp.tif",
                                    dir=str(target.parent))
    os.close(fd)
    tmp = Path(tmp_name)
    try:
        extra = ["-of", "COG"]
        if options is None:
            upper = RESAMPLING.upper()
            extra += ["-co", "COMPRESS=DEFLATE", "-co", "BLOCKSIZE=512",
                      "-co", f"OVERVIEW_RESAMPLING={upper}",
                      "-co", "BIGTIFF=IF_SAFER"]
        else:
            for item in options.creation_options():
                extra += ["-co", item]
        run(gdaltranslate_cmd(str(target), str(tmp), extra_args=extra),
            on_progress=on_progress)
        made = check(tmp)
        if not (made.is_cog and made.ready):
            raise RuntimeError(f"产物不是 COG 或不达标（is_cog={made.is_cog}, ready={made.ready}, "
                               f"ovrs={made.overviews}）")
        # 同一目录内替换：POSIX 原子改名；Windows 上目标没被别的进程占着时也可替换
        os.replace(tmp, target)
    except BaseException:
        tmp.unlink(missing_ok=True)
        for suffix in (".ovr", ".aux.xml", ".ovr.aux.xml"):
            Path(str(tmp) + suffix).unlink(missing_ok=True)
        raise

    # 旧的外挂概览和新 COG 的内嵌概览并存会变成脏状态；内嵌概览已经在文件里了
    for suffix in (".ovr", ".ovr.aux.xml"):
        try:
            Path(str(target) + suffix).unlink(missing_ok=True)
        except OSError:
            pass
    return Conversion(source=target, target=target, mode="cog",
                      factors=FACTORS, resampling=RESAMPLING, created=True)
