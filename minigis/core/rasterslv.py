from dataclasses import dataclass, replace
import json

from rasterio.features import shapes

import numpy as np

from minigis.core.gdalcmd import gdalinfo_cmd, gdalwarp_cmd, run
from minigis.core.primitives import (
    as_src, as_window, nodata_mask, to_rasterio_resampling, write_raster,
)


M_PER_DEG = 111_320.0        # 1 度 ≈ 111.32 km（地球周长/360 近似），地理域换米用


def _percent(n, total):
    '''GDAL 口径有效占比：四舍五入到 2 位小数的百分比；total 空/0 给
    None（调用方没给分母就不造数）。'''
    return float('%.2f' % (100.0 * n / total)) if total else None


@dataclass
class RasterStats:
    '''单波段统计指标（全库唯一定义）：stats()/from_gdal 读回、as_gdal_format
    写盘共用同一形态，杜绝口径分叉。

    字段与 GDAL STATISTICS_* 对位：min/max/mean/std 为总体口径
    （std=ddof=0，实测与 GDAL GetStatistics 逐值一致）；n 是精确有效
    像元计数（GDAL 只持久化百分比、不持久化计数，n 是 ours 独有）；
    valid_percent 为 GDAL 口径（四舍五入到 2 位小数、有损，别反推 n）。
    '''
    min: float | None = None
    max: float | None = None
    mean: float | None = None
    std: float | None = None
    n: int = 0
    valid_percent: float | None = None

    @classmethod
    def of_valid(cls, valid, total=None):
        '''一维有效值（先过 primitives.valid_nodata）-> RasterStats。
        total 是"有效值所在数据的像元总数"（单波段即 h*w），给了才补
        valid_percent——分母永远相对所读的那层数据。'''
        if valid.size == 0:
            return cls(valid_percent=_percent(0, total))
        v = valid.astype(np.float64, copy=False)
        return cls(min=float(v.min()), max=float(v.max()),
                   mean=float(v.mean()), std=float(v.std()),
                   n=int(v.size), valid_percent=_percent(v.size, total))

    @classmethod
    def from_gdal(cls, st, valid_percent=None):
        '''rasterio 的 Statistics（GDAL GetStatistics 产物）-> RasterStats。'''
        return cls(min=st.min, max=st.max, mean=st.mean, std=st.std,
                   valid_percent=valid_percent)

    def with_total(self, total):
        '''按 total（数据像元总数）补 valid_percent 的副本——流式累积
        （BaseSt）不知道分母，扫完再补。'''
        return replace(self, valid_percent=_percent(self.n, total))

    def as_gdal_format(self):
        '''-> GDAL 规范的波段元数据 {键: 字符串}（gdal_edit -mo 直接吃的形态）。
        数值写 repr(float)（双精度最短往返、解析回来一模一样；GDAL 自己
        只写 14 位有效数字会截断）；VALID_PERCENT 按 GDAL 存法
        '%g' % round(pct, 2)——实测 '50'/'33.33'/'12.5'，不是 '50.00'。'''
        out = {}
        for key, val in (
            ('STATISTICS_MINIMUM', self.min),
            ('STATISTICS_MAXIMUM', self.max),
            ('STATISTICS_MEAN', self.mean),
            ('STATISTICS_STDDEV', self.std)
        ):
            if val is not None:
                out[key] = repr(float(val))
        if self.valid_percent is not None:
            out['STATISTICS_VALID_PERCENT'] = (
                '%g' % round(self.valid_percent, 2)
            )
        return out

    def as_dict(self):
        '''-> 纯 dict（JSON 友好，键与字段同名）。'''
        return {'min': self.min, 'max': self.max, 'mean': self.mean,
                'std': self.std, 'n': self.n,
                'valid_percent': self.valid_percent}

    def __bool__(self):
        '''空统计（全 nodata 波段）视为 False；min=0.0 也是有效统计。'''
        return self.min is not None


def _bands_of(count, bidx):
    '''bidx 归一：None -> 全部波段；int -> 单波段；序列 -> 该子集（保序）。'''
    if bidx is None:
        return list(range(1, count + 1))
    if isinstance(bidx, int):
        return [bidx]
    return [int(b) for b in bidx]


def stats(path=None, src=None, bidx=None, approx=False):
    '''GDAL 原生统计的薄封装，**一次覆盖多个波段**：`s.stats(indexes=...)`
    内部就是 GDAL GetStatistics 一把算完多波段，我们只把结果摊成
    `{band: RasterStats}`（与老 mygis 的 `Direct.stats` 同形同语义）。

    bidx: None = 全部波段；int = 单波段；序列 = 指定子集（按给的顺序）。
    valid_percent 取自波段元数据 STATISTICS_VALID_PERCENT（GDAL 存的那份），
    没存就是 None——不自己算百分比，n 也不给（GDAL 不持久化计数）。

    **语义是"已有统计优先"**：文件里存着 STATISTICS_*（或 PAM/.aux.xml）就
    直接读回、**不重算**；要刷新得先清掉统计（`gdal_edit -unsetstats`）再算。
    approx=True 只是"没有统计时怎么算"的选项，救不了已存的旧值。
    副作用：GDAL_PAM 打开时现算的结果会落 .aux.xml（要干净就设
    GDAL_PAM_ENABLED=NO）。'''
    with as_src(path, src) as s:
        bands = _bands_of(s.count, bidx)
        results = s.stats(indexes=bands, approx=approx)
        out = {}
        for b, st in zip(bands, results):
            pct = s.tags(b).get('STATISTICS_VALID_PERCENT')
            out[b] = RasterStats.from_gdal(
                st, valid_percent=float(pct) if pct else None)
        return out


def sample(path=None, src=None, bidx=None, factor=None):
    '''降采样读一份像元：**默认直接吃最粗的概览层**（用户不指定时最快）。

    factor=None -> 用 `ovrs` 里最大的那个（如 32 → 只读 1/1024 的像元）；
    没有概览层时退到"长边约 512 像元"，那时 GDAL 仍要扫基态波段才能降采样，
    慢但结果一致；要精确最小代价请先 gdaladdo。
    返回 (arr, factor)：arr 形状 (len(bidxs), h', w')，factor 是实际用的倍数。
    bidx 语义同 stats：None 全部 / int 单波段 / 序列 子集。'''
    with as_src(path, src) as s:
        h, w = s.shape
        bands = _bands_of(s.count, bidx)
        if factor is None:
            ovrs = s.overviews(1) or []
            factor = max(ovrs) if ovrs else max(1, min(h, w) // 512)
        shape = (max(1, h // factor), max(1, w // factor))
        arr = s.read(bands, out_shape=(len(bands), *shape))
    return arr, factor


def histogram_ovr(path=None, src=None, bidx=None, factor=8, bins=256,
                  value_range=None):
    '''从**概览层**抽样算直方图——不碰全分辨率像元。

    两步都交给别人：decimated read 由 GDAL 自动挑最接近 factor 的概览层，
    分箱由 `np.histogram` 做。这里只负责接上，并守住 nodata 判据。

    与 histogram() 的差别：那个是 GDAL 现算全图、256 桶订死、边界
    -0.5..255.5；这个是抽样近似，桶边界默认取**样本**实际值域。要和全图
    直方图对齐（前端切数据源时图不能跳），把 value_range 传成全图的
    (min, max)——例如 `value_range=(h["min"], h["max"])`。返回里多给
    'sampled'（参与分箱的像元数）。

    **前提：概览必须是 nearest 生成的**（类别栅格尤其）。average 概览会把
    类别值平均掉——159M 像元 11 类的实测：average 概览下占比偏差 48 个
    百分点（直方图彻底变形）；nearest 概览下 factor=4/8/16/32 的占比最大
    偏差只有 0.01/0.02/0.08/0.16pp，factor=32 时只读了 79,720 个像元。
    连续影像用 average 概览无妨，那时的"平均"恰好就是想要的。

    没有概览层直接报错，不悄悄退回全图读。'''
    with as_src(path, src) as s:
        if not s.overviews(1):
            raise ValueError('文件没有概览层（ovr），无法抽样：先 gdaladdo -r nearest')
        h, w = s.shape
        shape = (max(1, h // factor), max(1, w // factor))
        out = {}
        for b in _bands_of(s.count, bidx):
            arr = s.read(b, out_shape=shape)
            v = arr[nodata_mask(arr, s.nodata)]
            if v.size:
                counts, edges = np.histogram(v, bins=bins, range=value_range)
            else:      # 抽样层全 nodata：给零桶，别抛，图上就是一条平线
                counts = np.zeros(bins, dtype=np.int64)
                edges = np.zeros(bins + 1)
            out[b] = {'count': int(bins), 'min': float(edges[0]),
                      'max': float(edges[-1]), 'buckets': counts.tolist(),
                      'sampled': int(v.size)}
        return out


def histogram(path, bidx=None):
    '''直方图也只走 GDAL 原装：`gdalinfo -hist -json` 一个进程就把**所有
    波段**算完，这里摊成 `{band: {"count", "min", "max", "buckets"}}`
    （字段名与 GDAL 输出一致）。bidx 同 stats：None 全部 / int 单波段 /
    序列 子集。

    桶数由 GDAL 定死 256（就是 `count`），这里不提供 bins 参数——要别的
    分箱口径属于业务决定，不在封装层发明。注意 min/max 是**桶边界**
    （8bit 图为 -0.5..255.5），buckets 之和 = 参与统计的像元数（nodata 不计）。
    gdalinfo 只吃文件路径，持有已打开 src 的调用方自己传 src.name。'''
    info = json.loads(run(gdalinfo_cmd(path, hist=True, json=True), mode='quiet'))
    total = len(info['bands'])
    bands = _bands_of(total, bidx)
    if any(b < 1 or b > total for b in bands):
        raise ValueError(f'bidx 越界：文件只有 {total} 个波段，收到 {bands}')
    out = {}
    for b in bands:
        hist = info['bands'][b - 1].get('histogram') or {}
        out[b] = {
            'count': hist.get('count'),
            'min': hist.get('min'),
            'max': hist.get('max'),
            'buckets': hist.get('buckets') or [],
        }
    return out


@dataclass
class RasterMeta:
    '''图像元数据（纯值快照，不感知 src，由 detect 供给）'''
    shape:tuple[int,int]            # (H, W)
    bands_count:int
    crs:int|None                    # EPSG 代码（如 32650）；CRS 无 EPSG 编码时记 None
    dtypes:list
    nodata:float|None
    ovrs:list                       # 金字塔 overview factors（bidx=1）
    tags:dict
    is_geographic:bool
    res:tuple[float,float]          # (x, y)
    bounds:tuple                    # (left, bottom, right, top) 地理外接框
    transform:object = None         # 仿射对象（保真定位；别从 res/bounds 反推）
    driver:str|None = None          # GDAL driver 名（GTiff 等；None=未知）
    compress:str|None = None        # 压缩名（deflate/lzw/...；GTiff 之外 None）
    blocksize:tuple|None = None     # 内部瓦片 (h, w)（波段1；非分块图 = 整幅)
    descriptions:list|None = None   # 各波段描述（未命名项为 None）
    interleave:str|None = None      # IMAGE_STRUCTURE INTERLEAVE（BAND/PIXEL）
    layout:str|None = None          # IMAGE_STRUCTURE LAYOUT（COG 等）
    tiled:bool = False              # 是否内部分块
    palette:bool = False            # 波段1是否带调色板（ColorMap）
    crs_string:str|None = None      # 无 EPSG 时的 CRS 字符串（WKT 等）

    def get_pixel_size(self):
        '''像素大小 (x, y)，米制：投影坐标系 res 本身即米直接用，
        地理坐标系（度）乘 M_PER_DEG 近似换算。'''
        if self.is_geographic:
            return (self.res[0] * M_PER_DEG, self.res[1] * M_PER_DEG)
        return self.res

    @property
    def is_cog(self):
        '''是否 COG 布局：显式 LAYOUT=COG，或"内部瓦片 + 内嵌金字塔"。
        只看布局元数据，不读像元。'''
        return self.layout == 'COG' or (self.tiled and bool(self.ovrs))

    def get_tags(self):
        return self.tags

    def __repr__(self):
        return (f'RasterMeta(shape:{self.shape}, bands_count:{self.bands_count}, '
                f'crs:epsg-{self.crs}, dtypes:{self.dtypes}, nodata:{self.nodata}, '
                f'ovrs:{self.ovrs}, tags:{self.tags}, '
                f'is_geographic:{self.is_geographic}, res:{self.res})')

def detect(path=None, src=None) -> RasterMeta:
    '''文件元数据 -> RasterMeta 纯值快照。
    path / src: as_src 纪律二选一（都给优先 src，不重复开关句柄）。'''
    with as_src(path, src) as s:
        crs = s.crs
        structure = s.tags(ns='IMAGE_STRUCTURE') or {}
        try:
            palette = bool(len(s.colormap(1)))
        except (ValueError, IndexError):
            palette = False
        return RasterMeta(
            shape=tuple(s.shape),
            bands_count=s.count,
            crs=crs.to_epsg() if crs is not None else None,
            dtypes=list(s.dtypes),
            nodata=s.nodata,
            ovrs=list(s.overviews(1)),    # GDAL 金字塔按波段存，源级 factors 以 1 号波段为准
            tags=dict(s.tags()),
            is_geographic=crs.is_geographic if crs is not None else False,
            res=tuple(s.res),
            bounds=tuple(s.bounds),
            transform=s.transform,
            driver=s.driver,
            compress=s.profile.get('compress'),
            blocksize=tuple(s.block_shapes[0]),
            descriptions=list(s.descriptions),
            interleave=structure.get('INTERLEAVE'),
            layout=(structure.get('LAYOUT') or '').upper() or None,
            tiled=bool(s.profile.get('tiled')),
            palette=palette,
            crs_string=crs.to_string() if crs is not None else None,
        )
    

def scan(path=None, callback=None, _iter=None, src=None):
    '''纯驱动循环：_iter 产出窗口载荷（形状由参数包定：四元组，或
    GeWindows 的 (像元窗, 地理box) 对），callback(src, win, acc) 自持
    状态往 acc 累积——驱动对窗口载荷形状无感知，callback 自行解包。

    path / src 至少给一个，二者都退化成同一个 src 句柄：
        只给 path  内部 open，扫完即关（生命周期自持）
        只给 src   直接用，不开关句柄（生命周期归调用方，可嵌套复用）
        都给了     优先 src（避免又开一个句柄造成冲突/张冠李戴）'''
    acc = {}
    with as_src(path, src) as s:
        for win in _iter:
            callback(s, win, acc)
    return acc


def _output_transform(src, window, arr):
    '''窗口（可能带 out_shape 重采样）-> 输出图的 transform。

    不重采样时就是 ``window_transform``；给了 ``out_shape`` 时按输出
    行列数缩放像元大小——地理范围仍等于原窗口，否则写出来的 GeoTIFF
    会把 2×2 的内容标成 10m（实际是 5m），下游按地理读会错位。
    '''
    if window is None:
        base, base_h, base_w = src.transform, float(src.height), float(src.width)
    else:
        base = src.window_transform(window)
        base_h, base_w = float(window.height), float(window.width)
    out_h, out_w = float(arr.shape[-2]), float(arr.shape[-1])
    if (out_h, out_w) == (base_h, base_w):
        return base
    from affine import Affine
    return base @ Affine.scale(base_w / out_w, base_h / out_h)


def extract(src, win, bid=None, out=None, masked=False,
            out_shape=None, resampling=None, **kw):
    '''窗口提取 -> (bands, h, w) ndarray。src 是已打开的 dataset——
    scan 回调的 src 直接透传（配 Windows 多窗批量提取）；影像/掩码用
    同一 win 各提取一次，同网格源天然坐标框匹配。
    win: (t, l, h, w) 像元域四元组；bid: None 全波段 (C,h,w)，int -> (h,w)。
    masked: True 时返回 MaskedArray（声明 nodata / Alpha / 内部掩膜都生效），
            调用方再用 primitives.nodata_mask(..., mask=~mask) 统一判据；
            与 out 落盘互斥（掩膜无法直接写进普通 GeoTIFF）。
    out_shape: (h, w) 或 (bands, h, w)，按目标网格尺寸重采样——影像用
            bilinear、类别掩码用 nearest（默认即 nearest）。这是"统一到
            网格像元基准"的唯一入口，别在业务层手写 src.read。
    resampling: 自研 Resampling / 字符串 / rasterio 枚举，归一在
            primitives.to_rasterio_resampling（未知值在这里报错）。
    out 给了写 GeoTIFF（DEFLATE）：不重采样时 window_transform 平移；
    重采样时按输出尺寸缩放 transform，crs/nodata 沿源；kw 转传写参数。
    win 四元组或 Window（as_window 归一）。'''
    if masked and out is not None:
        raise ValueError('masked=True 与 out 落盘互斥：掩膜需要调用方自行处理')
    window = as_window(win)
    read_kw = {}
    if out_shape is not None:
        shape = tuple(int(v) for v in out_shape)
        if len(shape) not in (2, 3) or any(v <= 0 for v in shape):
            raise ValueError(
                f'out_shape 必须是 (h, w) 或 (bands, h, w) 的正整数元组: {out_shape}')
        read_kw['out_shape'] = shape
    if resampling is not None:
        read_kw['resampling'] = to_rasterio_resampling(resampling)
    arr = src.read(indexes=bid, window=window, masked=masked, **read_kw)
    if out is not None:
        write_raster(out, arr, transform=_output_transform(src, window, arr),
                     crs=src.crs, nodata=src.nodata, **kw)
    return arr


def to_vector(
        src, win=None, bid=1, out=None, 
        value_col='value',
        connectivity=4, simplify=None, **kw
    ):
    '''栅格 → 矢量（polygonize 等值连通区溶解；官方工具 gdal_polygonize.py，
    rasterio 侧 = rasterio.features.shapes——注意不是 gdal_rasterize，
    那是矢转栅的烧制工具）。
    语义上只对类别/掩码栅格有意义：等值连通区 -> 多边形，值进 value_col；
    连续影像值几乎不重复，等值区退化成单像元逐格爆炸——连续数据先
    重分类/阈值化再转。
    src:   已打开 dataset（中间步骤形态，scan 回调透传；一次性动作由
           调用方 with 打开包裹）
    win:   (t, l, h, w) 像元域窗口，None 全幅；bid 波段号默认 1
    nodata/NaN 像元不参与溶解；simplify 给像元单位容差磨阶梯边
    （溶解产物阶梯边误差天然 <=1 像元）。
    out 给了写盘（gpkg 自动 promote_to_multi）；返回 gdf。'''
    import geopandas as gpd
    from shapely.geometry import shape as shp_shape

    window = as_window(win)
    arr = src.read(indexes=bid, window=window)
    if arr.ndim == 3:
        arr = arr[0]
    transform = (
        src.transform if window is None else 
        src.window_transform(window)
    )
    
    valid = nodata_mask(arr, src.nodata)
    
    # shapes 产出的值是浮点——整型栅格按 dtype 转回 int，类别值才保得住整型
    cast = int if np.issubdtype(arr.dtype, np.integer) else (lambda v: v)
    rows = [
        (shp_shape(g), cast(v)) for g, v in shapes(
        arr, mask=valid, transform=transform, connectivity=connectivity
    )]
    
    if not rows:
        return gpd.GeoDataFrame({value_col: []}, geometry=[], crs=src.crs)
    
    gdf = gpd.GeoDataFrame(
        {value_col: [v for _, v in rows]},
        geometry=[g for g, _ in rows], 
        crs=src.crs
    )
    
    if simplify:
        gdf['geometry'] = gdf.geometry.simplify(simplify,
                                                preserve_topology=False)
    if out is not None:
        if out.lower().endswith('.gpkg'):
            kw.setdefault('promote_to_multi', True)
        gdf.to_file(out, **kw)
    return gdf