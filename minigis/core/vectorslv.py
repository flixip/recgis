from dataclasses import dataclass
import os

import geopandas as gpd
import numpy as np
import pyogrio

from minigis.core.primitives import as_bounds, write_raster


def _batches(total, size=1000):
    '''(skip, n) 批窗口，n 收尾截断不越界。只服务本模块——原来
    iterkit.Batches 那层参数包不再需要，它不是"别人的能力"。'''
    for skip in range(0, total, size):
        yield skip, min(size, total - skip)


@dataclass
class VectorMeta:
    '''矢量元数据快照（纯值，不感知源，由 detect 供给）'''
    path:str
    crs:str|None
    geometry_type:str
    feature_count:int
    fields:tuple
    dtypes:tuple
    bounds:tuple        # (minx, miny, maxx, maxy)
    driver:str|None = None

    def __repr__(self):
        return (
            f'VectorMeta(path:{self.path}, crs:{self.crs}, '
            f'geometry_type:{self.geometry_type}, '
            f'feature_count:{self.feature_count}, '
            f'fields:{self.fields}, dtypes:{self.dtypes}, '
            f'bounds:{self.bounds}, driver:{self.driver})'
            )


def detect(path, layer=None):
    '''从路径 文件检测元数据 -> VectorMeta 纯值快照。
    pyogrio.read_info 一次元信息采样，一个几何都不碰。'''
    info = pyogrio.read_info(path, layer=layer)
    return VectorMeta(
        path=path,
        crs=info['crs'],
        geometry_type=info['geometry_type'],
        feature_count=int(info['features']),
        fields=tuple(info['fields']),
        dtypes=tuple(str(d) for d in info['dtypes']),
        bounds=tuple(info['total_bounds']),
        driver=info.get('driver'),
    )


def layers(path):
    '''文件里有几层：((层名, 几何类型), ...)。
    shp/geojson 恒为一层，gpkg 可能多层——多层时"画哪一层"必须由调用方说清楚，
    所以这里只报有什么，不替它选。'''
    return tuple((str(name), str(geom)) for name, geom in pyogrio.list_layers(path))


def crs_label(raw):
    '''crs 归一成 "EPSG:32650" 这种可读标签；pyproj 认不出来就原样截断。
    前端要的是"什么坐标系"，不是一整段 WKT。'''
    if not raw:
        return None
    try:
        from pyproj import CRS
        return CRS.from_user_input(raw).to_string()
    except Exception:
        text = str(raw).strip()
        return text[:64] or None


def view(path, layer=None, limit=None, simplify=None):
    '''读前 limit 个要素 -> (gdf, total)，gdf 已统一到 EPSG:4326。

    地图（Leaflet / RFC 7946）只认经纬度，重投影在这里一次做完，调用方不许
    自己再转。数量裁剪走驱动层（rows -> max_features），不读完整份再切；
    total 是这层的真实总数，调用方据此判断"给的是不是全量"。

    simplify 是抽稀容差（度），给小数时才是抽稀——0 和 None 都表示原样。
    没有 crs 的数据直接报错：没有坐标系就没法落到地图上，别画到 (0,0)。'''
    info = pyogrio.read_info(path, layer=layer)
    total = int(info['features'])
    gdf = gpd.read_file(path, layer=layer, rows=limit)
    if gdf.crs is None:
        raise ValueError('这份数据没有坐标系（缺 .prj / crs），没法定位到地图上')
    if gdf.crs.to_epsg() != 4326:
        gdf = gdf.to_crs(4326)
    if simplify:
        gdf = gdf.copy()                       # 就地改会污染调用方手里那份
        gdf.geometry = gdf.geometry.simplify(simplify, preserve_topology=True)
    return gdf, total


# 几何类型 -> 属性面板的三分类（点/线/面），其余归"其它"（几何集合等）
GEOMETRY_CLASSES = {
    'Point': 'point', 'MultiPoint': 'point',
    'LineString': 'line', 'MultiLineString': 'line',
    'Polygon': 'polygon', 'MultiPolygon': 'polygon',
}


def geometry_counts(path, layer=None, limit=None):
    '''数点/线/面：只读几何列（columns=[]），不读属性。

    要素多到 limit 就停，truncated 明说"只数了前 N 个"——属性面板宁可
    承认没数完，也不给一个看着像真值的近似数。
    '''
    frame = pyogrio.read_dataframe(path, layer=layer, read_geometry=True,
                                   columns=[], max_features=limit)
    total = int(pyogrio.read_info(path, layer=layer)['features'])
    counts = {'point': 0, 'line': 0, 'polygon': 0, 'other': 0}
    for name, n in frame.geom_type.value_counts().items():
        counts[GEOMETRY_CLASSES.get(str(name), 'other')] += int(n)
    counts['scanned'] = int(len(frame))
    counts['truncated'] = total > len(frame)
    return counts


def table(path, layer=None, offset=0, limit=50):
    '''属性表分页 -> (DataFrame, total)。不读几何，offset/limit 下推到驱动层。

    skip_features 是 GDAL 的随机定位，不读前 offset 行的内容；total 取自
    read_info，是这一层的真实行数（不是这一页的行数）。
    '''
    total = int(pyogrio.read_info(path, layer=layer)['features'])
    frame = pyogrio.read_dataframe(path, layer=layer, skip_features=offset,
                                   max_features=limit, read_geometry=False)
    return frame, total


def scan(path, callback, _iter):
    '''文件流式扫描（raster scan 的矢量对位）：_iter 产出 (skip, n) 批
    窗口，逐批读盘喂 callback(批gdf, (skip, n), acc)，acc 形状由
    callback 定，驱动对迭代器无感知。
    每批独立 read_file（skip 走 GDAL 随机定位 O(1)，重开成本可忽略）——
    这是矢量与栅格 scan 的天然不对称，不必强行持句柄。'''
    acc = {}
    for (skip, n) in _iter:
        callback(gpd.read_file(path, skip_features=skip, max_features=n),
                 (skip, n), acc)
    return acc


def scan_features(gdf, callback, batch_size=1000):
    '''内存 gdf 分批扫描（gdf 不强行懒加载的内存侧入口）：iloc 切片
    零拷贝，callback 契约与 scan 完全一致。'''
    acc = {}
    for skip, n in _batches(len(gdf), batch_size):
        callback(gdf.iloc[skip:skip + n], (skip, n), acc)
    return acc


def fix_monsters(gdf, res=10.0, max_vertices=100_000):
    '''批内抽稀（就地修改）：顶点超限的要素按像元粒度 simplify +
    make_valid，返回处理个数。怪物不抽稀 overlay/裁剪算得极慢
    （GEOS C 层），像元粒度抽稀是唯一可行解。
    res/max_vertices 缺省对齐管线约定（10m / 10 万顶点）；
    传入视图切片时调用方先 gdf.copy()（就地改写防污染源）。'''
    bad = gdf.geometry.count_coordinates() > max_vertices
    if not bad.any():
        return 0
    gdf.loc[bad, 'geometry'] = (gdf.loc[bad, 'geometry']
                                .simplify(res, preserve_topology=False)
                                .make_valid())
    return int(bad.sum())


def fix_all_monsters(
        path, out=None, 
        res=10.0, 
        max_vertices=100_000,
        batch=20_000
    ):
    '''全表流式修复（scan + 回调组合的样板）：逐批 读盘 → 批内抽稀
    （就地）→ 追加写 GPKG，内存占用 = 一批，无全表驻留。
    修好的批只在回调里活一瞬——scan 现读现修现写即弃，
    原始文件全程只读不动，信息无损。
    out 缺省 <源名>_fixed.gpkg；返回 (out, 修复个数)。'''
    root, _ = os.path.splitext(path)
    out = out or root + '_fixed.gpkg'
    first = True

    def cb(gdf, win, acc):
        nonlocal first
        acc['fixed'] = acc.get('fixed', 0) + fix_monsters(
            gdf, res=res, max_vertices=max_vertices
        )
        gdf.to_file(out, mode='w' if first else 'a',
            driver='GPKG', promote_to_multi=True
        )
        first = False

    total = detect(path).feature_count
    acc = scan(path, cb, _batches(total, batch))
    return out, acc['fixed']


def save(gdf, path, **kw):
    '''gdf 写盘（后缀定格式 .gpkg/.geojson/...）。
    gpkg 自动 promote_to_multi 统一图层几何类型，避免混合
    Polygon/MultiPolygon 的图层不规范警告。'''
    if path.lower().endswith('.gpkg'):
        kw.setdefault('promote_to_multi', True)
    gdf.to_file(path, **kw)
    return path


def to_raster(
    gdf, out=None, res=10.0, 
    value_col=None, nodata=0,
    dtype='uint8',
    like=None, region=None
    ):
    '''矢量 → 单波段栅格 canvas（纯烧零抽稀：调用方先 fix_monsters，
    并保证无无效自交几何——even-odd 填充才可预期）。

    画布网格三档，优先级 like > region > 自动推导：
        like    鸭子参考对象——只认 .transform 和 .shape=(H,W) 两个属性
                （rasterio 的 src 与 detect() 的 RasterMeta 都天然满足），
                直接对齐到它的网格，忽略 gdf 外框与 res
        region  地理外框，按 res 推 transform+尺寸；as_bounds 鸭子归一——
                四元组 / rasterio BoundingBox / shapely 几何都收
        都没给  gdf.total_bounds + res 自动推导（原行为，隐式）
    像元中心判定（all_touched=False 全局统一规则）。out 给了写 GTiff
    （DEFLATE），返回 (H, W) ndarray。
    value_col: 烧哪一列的值；None 就全烧 1（当掩膜）。

    注意：显式网格（like/region）下超出画布的矢量由 rasterize**静默裁剪**
    ——不报错不警告（原生行为），需要完备覆盖就自己保证画布够大。'''
    from rasterio.features import rasterize
    from rasterio.transform import from_origin

    if like is not None:
        transform = like.transform
        H, W = (int(v) for v in like.shape)
    elif region is not None:
        xmin, ymin, xmax, ymax = as_bounds(region)
        W = max(1, int(np.ceil((xmax - xmin) / res)))
        H = max(1, int(np.ceil((ymax - ymin) / res)))
        transform = from_origin(xmin, ymax, res, res)
    else:
        xmin, ymin, xmax, ymax = gdf.total_bounds
        W = max(1, int(np.ceil((xmax - xmin) / res)))
        H = max(1, int(np.ceil((ymax - ymin) / res)))
        transform = from_origin(xmin, ymax, res, res)
    vals = [1] * len(gdf) if value_col is None else gdf[value_col].tolist()
    canvas = rasterize(
        zip(gdf.geometry, vals), out_shape=(H, W),
        transform=transform, fill=nodata, dtype=dtype
    )
    if out is not None:
        write_raster(out, canvas, transform=transform, crs=gdf.crs,
                     nodata=nodata)
    return canvas
