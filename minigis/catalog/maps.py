'''地图（视图）与分享：把"会话里的一张图"变成可引用的对象。

为什么是第四类对象：catalog 是数据、service 是"数据 + 渲染"、layer 只是前端内存。
分享需要三样前端没有持久化形式的东西——图上有哪些层、看哪里、挂哪张底图。

一条硬规则：**地图只存服务 id，不复制渲染。**
服务是唯一真相（改渲染 = bump rev，瓦片 URL 跟着变）；地图若复制一份 render，
就出现第二个真相：服务改了色带，这张图还是旧的，且没人能解释为什么。

**分享是快照，不是活引用。** 挂出去的那一下把"这张图此刻长什么样"整份拍下来
（层、相机、底图、图表与它们的数据、排版、每层的画法），存进那条 token 里；
此后工作区怎么改都不再影响它，观看者看到的就是发布者拍的那一刻。
这不是浪费：活引用时"我看到的这一版"没有事实地位——制图人挪一张图、删一个服务，
别人正在讲的这张图就悄悄变了，谁也说不清是哪一版。要更新就重拍（同一个 token），
要撤就删 token，快照跟着没了。

一条硬规则仍不变：**地图只存服务 id，不复制渲染。** 快照里那份 render 是
"此刻的画法"，是观看用的；它不回流、不成为服务的第二个真相。

分享 token 的作用域是**一组引用**，不是"只读账号"：它能读的集合在快照那一刻固定，
之后新发布的服务不会自动进来。写接口在分享命名空间下根本不存在（404，不是 403）——
只读不能靠前端藏按钮。

**地图的落盘形式是文件，不是注册表。** 一张图 = 一个 `*.mapjson`（层引用 + 相机 +
底图 + 图 + 排版），放在默认空间或用户自己连的任何一个文件夹里；任何能看见这个文件的
目录视图都能打开它。`maps.json` 只剩"最近打开过哪几个文件"这条索引——它是快捷方式，
不是真源：文件被人拷走、改名、删掉，索引跟着失效，而不是反过来替文件作主。
这条顺序决定了几个看起来别扭的规矩：`delete` 会删文件本身（删的是一张图，不是一个收藏）、
`open(path)` 以文件里的内容为准（含 id），索引只记 id → 路径。
'''
from __future__ import annotations

import json
import os
import threading
import time
import uuid
from dataclasses import dataclass, field, replace
from pathlib import Path
from typing import Any, Final

# 不 import publish：catalog/__init__ 会先装 maps 再装 publish，那时 publish 里
# `from minigis.catalog import legend` 会踩到半初始化的包。这里只复制两样小东西。
UNSET: Any = object()
_HOME: Final = Path(__file__).resolve().parents[2] / ".minigis"

# 工程文件的形状：`文件名.mapjson`。单后缀、自成一类——目录视图按后缀认人，
# 而".json"太泛（配置、导出、别人家的数据都可能是）：`.map.json` 这种双后缀看着
# 分得清，实际上任何"*.json"的判据（编辑器、上传白名单、glob、jsonl 扫描）
# 都会先把它当普通 json 抢走一次。后缀独占，就没这个先后之争。
MAP_SUFFIX: Final = ".mapjson"
MAP_FORMAT: Final = "minigis.map"
MAP_VERSION: Final = 1
# 没连文件夹时也能干活的地方：默认空间。地图文件默认落这儿，它同时被当成一个
# 普通的 catalog 根挂上，所以"默认空间里的文件"和"连进来的文件夹里的文件"没有两套待遇。
SPACE_NAME: Final = "workspace"

MAX_NAME: Final = 120
MAX_LAYERS: Final = 64
MAX_TABLES: Final = 32
MAX_CHARTS: Final = 8
# 地图维度在创建时选定，之后跟着工程文件走，不在项目内切换
MAP_DIMENSIONS: Final = ("2d", "3d")
DEFAULT_DIMENSION: Final = "2d"
MIN_ZOOM: Final = 0
MAX_ZOOM: Final = 22
# 图摆在哪儿：左右两条展示区（showcase），或者像图例那样浮在地图角上。
# 这里不写死像素位置——位置是前端的事，文档只记"挂在哪一侧"。
CHART_SLOTS: Final = ("left", "right", "dock")
DEFAULT_SLOT: Final = "left"
# Web 墨卡托在 ±85.05 之外画不出来：宁可在这里拒，也别让前端 fit 到一个空屏
MAX_LAT: Final = 85.05

TOKEN_LEN: Final = 8
# 与前端 MapCanvas 的初始视野一致：新建地图不带视野时，出来的就是"一打开看到的那屏"
DEFAULT_CENTER: Final = (34.8, 113.9)
DEFAULT_ZOOM: Final = 6
# 3D 新图默认看整颗地球；2D 的 zoom 6 放到三维里只剩球面一屏
DEFAULT_ZOOM_3D: Final = 2


class MapError(ValueError):
    """地图/分享的参数问题：HTTP 层翻 422，别让它变成 500。"""


def _opacity(raw: Any) -> float:
    try:
        value = float(raw)
    except (TypeError, ValueError) as exc:
        raise MapError("opacity 要是 0~1 的数") from exc
    return round(min(1.0, max(0.0, value)), 3)


@dataclass(frozen=True, slots=True)
class MapLayer:
    service: str                  # 服务 id
    visible: bool = True
    opacity: float = 1.0
    # 这一层在这张图上出不出图例。None = 继承服务默认（service.legend.visible），
    # 老文档没有这个字段就是这个意思；True/False = 作者在这张图上单独开/关过，
    # 只归这张图，不改服务的图例配置
    legend_visible: bool | None = None
    # GEE 一个服务可以有多个输出图层（多个 visualize/autovisualize），图上每一层
    # 用 sublayer 指向服务 gee.layers 里的 id；本地/外部服务没有这个字段
    sublayer: str | None = None

    def to_dict(self) -> dict[str, Any]:
        out: dict[str, Any] = {
            "service": self.service, "visible": self.visible, "opacity": self.opacity,
        }
        # 缺省不写：老文档 / 没单独开关过的层保持原样，不凭空多一个字段
        if self.legend_visible is not None:
            out["legend_visible"] = self.legend_visible
        if self.sublayer is not None:
            out["sublayer"] = self.sublayer
        return out


@dataclass(frozen=True, slots=True)
class MapView:
    """相机：center 是 (纬度, 经度)，与 Leaflet 的 [lat, lng] 同序。"""
    center: tuple[float, float] = DEFAULT_CENTER
    zoom: int = DEFAULT_ZOOM

    def to_dict(self) -> dict[str, Any]:
        return {"center": [self.center[0], self.center[1]], "zoom": self.zoom}


# 布局偏好：图层管理器是"浮块"还是"排进右列"，目录控件是整列/浮块/进展示区。
# 这不是"屏幕偏好"而是"这张图长什么样"——观看者翻到的就是发布者当初排的那一版。
# 取值与前端 prefs 里那两套枚举同名（不含各形态的细节，细节仍归前端）。
LAYER_FORMS: Final = ("float", "showcase")
CATALOG_FORMS: Final = ("sidebar", "dock", "showcase")
DEFAULT_LAYER_FORM: Final = "float"
DEFAULT_CATALOG_FORM: Final = "sidebar"


@dataclass(frozen=True, slots=True)
class Layout:
    layers: str = DEFAULT_LAYER_FORM
    catalog: str = DEFAULT_CATALOG_FORM
    # 分享页上摆什么（观众那一屏）。**只认这几个键**，值照原样存：
    # {"zoom": {"on": true, "corner": "tl"}, "layers": {"on": true, "corner": "tr"},
    #  "catalog": {"on": true, "corner": "tr"}, "legend": {"on": true, "corner": "bl"},
    #  "chart": {"on": true, "corner": "br"}, "attributor": {"on": true, "corner": "br"},
    #  "boardLeft": {"on": true}, "boardRight": {"on": true}}
    # 这里不解释角位含义——那是前端的枚举，后端只负责别弄丢
    share: dict[str, Any] = field(default_factory=dict)

    def to_dict(self) -> dict[str, Any]:
        return {"layers": self.layers, "catalog": self.catalog, "share": dict(self.share)}


#: 分享页的缺省摆法：分享页上一切皆控件——六件贴角的（缩放左上、图层/目录右上、
#: 图例左下、图表/署名右下），两条展示区（左右各一列，只放图）默认都开着。
#: 键分两型：贴角控件有 corner（tl/tr/bl/br），展示区只有 on
DEFAULT_SHARE: Final = {
    "zoom": {"on": True, "corner": "tl"},
    "layers": {"on": True, "corner": "tr"},
    "catalog": {"on": True, "corner": "tr"},
    "legend": {"on": True, "corner": "bl"},
    "chart": {"on": True, "corner": "br"},
    "attributor": {"on": True, "corner": "br"},
    "boardLeft": {"on": True},
    "boardRight": {"on": True},
}
SHARE_WIDGETS: Final = ("zoom", "layers", "catalog", "legend", "chart", "attributor")
SHARE_COLUMNS: Final = ("boardLeft", "boardRight")
SHARE_CORNERS: Final = ("tl", "tr", "bl", "br")


def _share(raw: Any) -> dict[str, Any]:
    """分享页那一小段：贴角控件（on + corner）与展示区（on）各认几个键，其余丢掉；缺的补缺省。

    on 缺省跟 DEFAULT_SHARE 走；corner 不认识的回缺省——一个字母写错不把整张图读坏。
    老文档里 layers/catalog 记的是 side（left/right，窗格贴边）：读的时候折成角位
    （left → 左上、right → 右上），存回去就是新形状。
    """
    out: dict[str, Any] = {}
    src = raw if isinstance(raw, dict) else {}
    for name in SHARE_WIDGETS:
        spec = src.get(name)
        spec = spec if isinstance(spec, dict) else {}
        on = spec.get("on")
        corner = str(spec.get("corner") or "").strip().lower()
        if corner not in SHARE_CORNERS:
            side = str(spec.get("side") or "").strip().lower()
            if side == "left":
                corner = "tl"
            elif side == "right":
                corner = "tr"
        out[name] = {
            "on": DEFAULT_SHARE[name]["on"] if on is None else bool(on),
            "corner": corner if corner in SHARE_CORNERS else DEFAULT_SHARE[name]["corner"],
        }
    for name in SHARE_COLUMNS:
        spec = src.get(name)
        spec = spec if isinstance(spec, dict) else {}
        on = spec.get("on")
        out[name] = {"on": DEFAULT_SHARE[name]["on"] if on is None else bool(on)}
    return out


def parse_dimension(raw: Any, *, strict: bool = False) -> str:
    """地图维度：2d（Leaflet）或 3d（Cesium）。老文档缺省按 2d；
    写入口传 strict=True，非法值直接拒绝，不悄悄落成 2d。"""
    if raw is None:
        return DEFAULT_DIMENSION
    text = str(raw).strip().lower()
    if not text:
        return DEFAULT_DIMENSION
    if text not in MAP_DIMENSIONS:
        if strict:
            raise MapError("dimension 只能是 2d 或 3d")
        return DEFAULT_DIMENSION
    return text


def parse_terrain(raw: Any) -> str | None:
    """三维地图绑定的地形服务 id；null / 空 = 不启用地形。"""
    if raw is None:
        return None
    if isinstance(raw, dict):
        raw = raw.get("service")
    if raw is None:
        return None
    if not isinstance(raw, str):
        raise MapError("terrain 要是服务 id 或 null")
    text = raw.strip()
    if not text:
        return None
    if len(text) > 64:
        raise MapError("terrain 的服务 id 太长")
    return text


def parse_layout(raw: Any) -> Layout:
    """布局只做"认不认识"，不因为一个装饰性字段把整张图读不出来：不认识就回默认。"""
    if isinstance(raw, Layout):
        return raw
    if not isinstance(raw, dict):
        return Layout()
    layers = str(raw.get("layers") or "").strip().lower()
    catalog = str(raw.get("catalog") or "").strip().lower()
    return Layout(
        layers=layers if layers in LAYER_FORMS else DEFAULT_LAYER_FORM,
        catalog=catalog if catalog in CATALOG_FORMS else DEFAULT_CATALOG_FORM,
        share=_share(raw.get("share")),
    )


@dataclass(frozen=True, slots=True)
class Chart:
    """文档里的一块图表面板：引用一个表服务 + 一份画法 + 摆在大屏哪个角。

    spec 存成 dict 而不是 ChartSpec：maps 只负责"这张图引用谁"，不懂列的意思。
    列的存在性、量纲这些留给出数时查（表改了列，图给错误，别把文档搞坏）。
    """
    id: str
    service: str
    spec: dict[str, Any]
    slot: str = DEFAULT_SLOT

    def to_dict(self) -> dict[str, Any]:
        return {"id": self.id, "service": self.service,
                "spec": self.spec, "slot": self.slot}


def parse_tables(raw: Any) -> tuple[str, ...]:
    """挂在这张图上的表（表服务 id）。**表不进 layers**：它没有范围、画不成一层，
    归"图上数据"另外管——看属性、给图表出数。所以独立成一列，顺序 = 挂上来的先后。"""
    if raw is None:
        return ()
    if not isinstance(raw, (list, tuple)):
        raise MapError("tables 要是数组")
    out: list[str] = []
    for item in raw:
        if isinstance(item, str):
            sid = item.strip()
        elif isinstance(item, dict):
            sid = str(item.get("service") or "").strip()
        else:
            raise MapError("每一张表要么是服务 id，要么是 {service}")
        if not sid:
            raise MapError("每张表都要有 service（表服务 id）")
        if sid not in out:
            out.append(sid)
    if len(out) > MAX_TABLES:
        raise MapError(f"一张地图最多挂 {MAX_TABLES} 张表")
    return tuple(out)


def parse_charts(raw: Any) -> tuple[Chart, ...]:
    """图表面板数组：id 缺了就发一个（前端新建时不必自己编 id）。"""
    if raw is None:
        return ()
    if not isinstance(raw, (list, tuple)):
        raise MapError("charts 要是数组")
    if len(raw) > MAX_CHARTS:
        raise MapError(f"一张地图最多挂 {MAX_CHARTS} 张图")

    out: list[Chart] = []
    seen: set[str] = set()
    for item in raw:
        if isinstance(item, Chart):
            made = item
        elif isinstance(item, dict):
            service = str(item.get("service") or "").strip()
            if not service:
                raise MapError("每张图都要有 service（表服务 id）")
            spec = item.get("spec")
            if not isinstance(spec, dict) or not str(spec.get("by") or "").strip():
                raise MapError("每张图都要有 spec.by（按哪一列分组）")
            # 老文档里的 spec 没有 aspect：补一个默认，别让前端每处都判空。
            # 具体夹紧在 chart.parse_spec 里，这里只保证字段在场。
            spec = {**spec, "aspect": spec.get("aspect", 4 / 3)}
            slot = str(item.get("slot") or DEFAULT_SLOT).strip()
            made = Chart(id=str(item.get("id") or uuid.uuid4().hex[:8]),
                         service=service, spec=dict(spec),
                         slot=slot if slot in CHART_SLOTS else DEFAULT_SLOT)
        else:
            raise MapError("每一张图要是 {service, spec, slot}")
        if made.id in seen:
            raise MapError(f"图的 id 重复了：{made.id}")
        seen.add(made.id)
        out.append(made)
    return tuple(out)


@dataclass(frozen=True, slots=True)
class MapDoc:
    id: str
    name: str
    layers: tuple[MapLayer, ...]
    view: MapView
    basemap: str | None
    # 创建时选定的地图维度：2d / 3d，之后只读（不在项目内切换）
    dimension: str = DEFAULT_DIMENSION
    # 三维地图绑定的地形服务（本地单波段 DEM）；None = 不启用椭球默认地形
    terrain: str | None = None
    # 这张图上挂着的那几张底图（0..8 张）：底图也是一份只读服务，
    # 所以它跟图层一样是"挂在这张图上的一组引用"，`basemap` 只是其中"正在显示的那一张"。
    # None = 旧文档没记过这个字段，交给前端按默认两张开局
    basemaps: tuple[str, ...] | None = None
    # 挂在图上的表（表服务 id）：不进图层、画不成一层，只看属性 / 给图表出数
    tables: tuple[str, ...] = ()
    charts: tuple[Chart, ...] = ()
    layout: Layout = field(default_factory=Layout)
    created_at: float = 0.0
    updated_at: float = 0.0
    # 这份文档住在哪个 .mapjson 里（最近工程的索引反过来记一遍，所以这里只是
    # "读出来时是从哪儿读的"，不参与文档本身的内容比较）
    path: str | None = None

    def to_dict(self) -> dict[str, Any]:
        return {"id": self.id, "name": self.name,
                "layers": [layer.to_dict() for layer in self.layers],
                "tables": list(self.tables),
                "charts": [chart.to_dict() for chart in self.charts],
                "view": self.view.to_dict(), "basemap": self.basemap,
                "dimension": self.dimension,
                "terrain": self.terrain,
                "basemaps": list(self.basemaps) if self.basemaps is not None else None,
                "layout": self.layout.to_dict(),
                "created_at": self.created_at, "updated_at": self.updated_at,
                "path": self.path}


def parse_layers(raw: Any) -> tuple[MapLayer, ...]:
    """层数组：顺序 = 叠放顺序（0 在最下）。同一服务同一子图层出现两次时保留首次的位置，参数用后者。"""
    if raw is None:
        return ()
    if not isinstance(raw, (list, tuple)):
        raise MapError("layers 要是数组")
    if len(raw) > MAX_LAYERS:
        raise MapError(f"一张地图最多 {MAX_LAYERS} 层")

    order: list[tuple[str, str | None]] = []
    by_key: dict[tuple[str, str | None], MapLayer] = {}
    for item in raw:
        if isinstance(item, MapLayer):          # 已解析过的（create/update 内部会再过一遍）
            key = (item.service, item.sublayer)
            if key not in by_key:
                order.append(key)
            by_key[key] = item
            continue
        sublayer: str | None = None
        if isinstance(item, str):
            sid, visible, opacity, legend_visible = item.strip(), True, 1.0, None
        elif isinstance(item, dict):
            sid = str(item.get("service") or "").strip()
            visible = bool(item.get("visible", True))
            opacity = _opacity(item.get("opacity", 1.0))
            raw_legend = item.get("legend_visible")
            if raw_legend is None:
                legend_visible = None
            elif isinstance(raw_legend, bool):
                legend_visible = raw_legend
            else:
                raise MapError("legend_visible 要是 true / false")
            raw_sublayer = item.get("sublayer")
            if raw_sublayer is not None:
                if not isinstance(raw_sublayer, str):
                    raise MapError("sublayer 要是字符串")
                sublayer = raw_sublayer.strip() or None
        else:
            raise MapError("每一层要么是服务 id，要么是 {service, visible, opacity}")
        if not sid:
            raise MapError("每一层都要有 service（服务 id）")
        key = (sid, sublayer)
        if key not in by_key:
            order.append(key)
        by_key[key] = MapLayer(sid, visible, opacity, legend_visible, sublayer)
    return tuple(by_key[key] for key in order)


def parse_view(raw: Any) -> MapView:
    if raw is None:
        return MapView()
    if not isinstance(raw, dict):
        raise MapError("view 要是 {center: [纬度, 经度], zoom: 数字}")
    center = raw.get("center", list(DEFAULT_CENTER))
    if not isinstance(center, (list, tuple)) or len(center) != 2:
        raise MapError("view.center 要是 [纬度, 经度]")
    try:
        lat, lng = float(center[0]), float(center[1])
    except (TypeError, ValueError) as exc:
        raise MapError("view.center 里要是数字") from exc
    if not (-MAX_LAT <= lat <= MAX_LAT and -180.0 <= lng <= 180.0):
        raise MapError(f"view.center 超出范围（纬度 ±{MAX_LAT}，经度 ±180）")
    try:
        zoom = int(raw.get("zoom", MapView.zoom))
    except (TypeError, ValueError) as exc:
        raise MapError("view.zoom 要是整数") from exc
    if not (MIN_ZOOM <= zoom <= MAX_ZOOM):
        raise MapError(f"view.zoom 要在 {MIN_ZOOM}~{MAX_ZOOM}")
    return MapView((round(lat, 6), round(lng, 6)), zoom)


def _basemap(raw: Any) -> str | None:
    if raw is None:
        return None
    text = str(raw).strip()
    if not text:
        return None
    if len(text) > 64:
        raise MapError("basemap 的 id 太长")
    return text


def _basemaps(raw: Any) -> tuple[str, ...] | None:
    """挂在这张图上的底图 id 表。None = 没记过（旧文档），不是"一张都没有"。
    没有这一层区分，"撤掉两张"和"老文件"就分不开，前端会把撤空的图又塞回两张。"""
    if raw is None:
        return None
    if not isinstance(raw, (list, tuple)):
        raise MapError("basemaps 要是数组")
    out: list[str] = []
    for item in raw:
        text = _basemap(item)
        if text is not None and text not in out:
            out.append(text)
    if len(out) > 8:
        raise MapError("一张图最多挂 8 张底图")
    return tuple(out)


def _home() -> Path:
    return Path(os.environ.get("MINIGIS_HOME") or _HOME)


def _safe_stem(name: str) -> str:
    """文件名用：去掉路径分隔符和 Windows 不认的字符，再兜一个空名。"""
    cleaned = "".join(ch for ch in str(name) if ch not in '\\/:*?"<>|' and ord(ch) >= 32)
    cleaned = cleaned.strip().strip(".").strip()
    return cleaned[:60] or "未命名地图"


def _doc_from_row(row: dict[str, Any], path: Path | None = None) -> MapDoc:
    """一行（文件内容或老索引里的整份文档）→ MapDoc。坏字段就抛，让调用方跳过。"""
    rid = str(row.get("id") or "").strip()
    fallback_name = Path(path).name[: -len(MAP_SUFFIX)] if path is not None else ""
    return MapDoc(
        id=rid or uuid.uuid4().hex[:10],
        name=str(row.get("name") or fallback_name or "未命名地图")[:MAX_NAME],
        layers=parse_layers(row.get("layers")),
        view=parse_view(row.get("view")),
        basemap=_basemap(row.get("basemap")),
        dimension=parse_dimension(row.get("dimension")),
        terrain=parse_terrain(row.get("terrain")),
        basemaps=_basemaps(row.get("basemaps")),
        tables=parse_tables(row.get("tables")),
        charts=parse_charts(row.get("charts")),
        layout=parse_layout(row.get("layout")),
        created_at=float(row.get("created_at") or 0),
        updated_at=float(row.get("updated_at") or 0),
        path=Path(path).as_posix() if path is not None else (row.get("path") or None),
    )


def read_map_file(path: str | Path) -> MapDoc:
    """读一个 .mapjson。认 format 字段，但不认"必须是我写的"——老版本的文件没有
    format 也照读（那时候它就是裸文档），别因为少一行元信息打不开自己的图。"""
    target = Path(path).expanduser()
    if not target.name.lower().endswith(MAP_SUFFIX):
        raise MapError(f"不是工程文件（要 *{MAP_SUFFIX}）：{target.name}")
    try:
        raw = json.loads(target.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError) as exc:
        raise MapError(f"读不了这个工程文件：{target.name}") from exc
    if not isinstance(raw, dict):
        raise MapError(f"工程文件的内容不是一个对象：{target.name}")
    if str(raw.get("format") or MAP_FORMAT) != MAP_FORMAT:
        raise MapError(f"这不是 minigis 工程文件：{target.name}")
    return _doc_from_row(raw, target)


def write_map_file(doc: MapDoc, path: str | Path) -> Path:
    """原子写一份工程文件：临时文件 + os.replace，中途崩了不留半个 JSON。"""
    target = Path(path).expanduser()
    if not target.name.lower().endswith(MAP_SUFFIX):
        target = target.with_name(target.name + MAP_SUFFIX)
    target.parent.mkdir(parents=True, exist_ok=True)
    payload = {"format": MAP_FORMAT, "version": MAP_VERSION, **doc.to_dict()}
    payload.pop("path", None)
    tmp = target.with_name(target.name + ".tmp")
    tmp.write_text(json.dumps(payload, ensure_ascii=False, indent=1), encoding="utf-8")
    os.replace(tmp, target)
    return target


class MapStore:
    """最近工程索引 + 工程文件读写。

    - **文件是真源**：`maps.json` 里每条只记 `{id, path}`，读文档一律回文件里取；
    - **索引是可丢的**：文件不在了，这一行就划掉（图是真的没了，快捷方式留着只会骗人）；
    - **打开别人的文件**：`open_path()` 认文件里的 id；同一个 id 已被别的路径占了就发新的，
      免得两张同名拷贝互相顶掉最近记录。
    """

    def __init__(self, path: str | Path | None = None, space: str | Path | None = None) -> None:
        home = _home()
        self._path = Path(path) if path else home / "maps.json"
        # 默认空间跟着索引走：显式给了路径就用它旁边那个 workspace，测试才不会被写进仓库
        self._space = Path(space) if space else (
            self._path.parent / SPACE_NAME if path else home / SPACE_NAME)
        self._lock = threading.RLock()
        self._index: dict[str, Path] | None = None

    @property
    def path(self) -> Path:
        return self._path

    @property
    def space(self) -> Path:
        """默认空间：没连文件夹时，文件与地图都落这儿。"""
        return self._space

    def ensure_space(self) -> Path:
        self._space.mkdir(parents=True, exist_ok=True)
        return self._space

    # ------------------------------------------------------------ 索引

    def _ensure(self) -> dict[str, Path]:
        with self._lock:
            if self._index is not None:
                return self._index
            index: dict[str, Path] = {}
            legacy: list[dict[str, Any]] = []
            payload: dict[str, Any] = {}
            if self._path.exists():
                try:
                    raw = json.loads(self._path.read_text(encoding="utf-8"))
                    payload = raw if isinstance(raw, dict) else {}
                except (OSError, json.JSONDecodeError):
                    payload = {}
            for row in payload.get("maps", []) if isinstance(payload.get("maps"), list) else []:
                if not isinstance(row, dict):
                    continue
                rid = str(row.get("id") or "").strip()
                raw_path = row.get("path")
                if isinstance(raw_path, str) and raw_path.strip():
                    if rid:
                        index[rid] = Path(raw_path).expanduser()
                    continue
                legacy.append(row)               # 老格式：整份文档躺在索引里

            self._index = index
            if legacy:
                # 一次性搬家：老索引里的图落到默认空间，各变成一份工程文件。
                # 这一步只做一次——搬完索引里就只剩 {id, path} 了。
                self.ensure_space()
                for row in legacy:
                    try:
                        doc = _doc_from_row(row)
                    except (KeyError, TypeError, ValueError):
                        continue                  # 坏行跳过，别拖垮整张表
                    stored = write_map_file(doc, self._unique_path(doc.name))
                    index[doc.id] = stored
                self._save_index()
            return index

    def _save_index(self) -> None:
        assert self._index is not None
        self._path.parent.mkdir(parents=True, exist_ok=True)
        payload = {"version": 2,
                   "maps": [{"id": rid, "path": path.as_posix()}
                            for rid, path in self._index.items()]}
        tmp = self._path.with_suffix(".json.tmp")
        tmp.write_text(json.dumps(payload, ensure_ascii=False, indent=1), encoding="utf-8")
        os.replace(tmp, self._path)

    def _unique_path(self, name: str, folder: Path | None = None) -> Path:
        """在某个文件夹里给这张图找个不撞的文件名：``名.mapjson`` / ``名 v1.mapjson``。

        不给 folder 就是默认空间；给了也不覆盖人家的同名文件（可能根本不是我们的图）。
        """
        if folder is None:
            self.ensure_space()
            folder = self._space
        base = _safe_stem(name)
        taken = {path.resolve() for path in (self._index or {}).values()}
        candidate = folder / f"{base}{MAP_SUFFIX}"
        index = 1
        while candidate.exists() or candidate.resolve() in taken:
            candidate = folder / f"{base} v{index}{MAP_SUFFIX}"
            index += 1
        return candidate

    def _read(self, rid: str, index: dict[str, Path]) -> MapDoc | None:
        path = index.get(rid)
        if path is None:
            return None
        try:
            doc = read_map_file(path)
        except (MapError, OSError, ValueError):
            return None
        return doc if doc.id == rid else replace(doc, id=rid)

    # ------------------------------------------------------------ 读

    def all(self) -> list[MapDoc]:
        with self._lock:
            index = self._ensure()
            docs: list[MapDoc] = []
            gone: list[str] = []
            for rid in list(index):
                doc = self._read(rid, index)
                if doc is None:
                    gone.append(rid)
                    continue
                docs.append(doc)
            if gone:
                for rid in gone:
                    index.pop(rid, None)
                self._save_index()
            return sorted(docs, key=lambda item: (item.created_at, item.id))

    def get(self, mid: str) -> MapDoc | None:
        with self._lock:
            index = self._ensure()
            doc = self._read(mid, index)
            if doc is None and mid in index:
                index.pop(mid, None)              # 文件没了：索引跟着清
                self._save_index()
            return doc

    # ------------------------------------------------------------ 写

    @staticmethod
    def _free_name(taken: set[str], base: str) -> str:
        if base not in taken:
            return base
        index = 1
        while f"{base} v{index}" in taken:
            index += 1
        return f"{base} v{index}"

    def _names(self, index: dict[str, Path]) -> set[str]:
        names: set[str] = set()
        for rid in index:
            doc = self._read(rid, index)
            if doc is not None:
                names.add(doc.name)
        return names

    def create(self, *, name: str | None = None, layers: Any = None,
               view: Any = None, basemap: Any = None, basemaps: Any = UNSET,
               dimension: Any = DEFAULT_DIMENSION, terrain: Any = None,
               tables: Any = None, charts: Any = None, layout: Any = None,
               path: str | Path | None = None) -> MapDoc:
        with self._lock:
            index = self._ensure()
            now = time.time()
            dim = parse_dimension(dimension, strict=True)
            text = (name or "").strip()[:MAX_NAME] or ("未命名3维地图" if dim == "3d" else "未命名地图")
            if view is None and dim == "3d":
                view = {"center": list(DEFAULT_CENTER), "zoom": DEFAULT_ZOOM_3D}
            made = MapDoc(
                id=uuid.uuid4().hex[:10],
                name=self._free_name(self._names(index), text),
                layers=parse_layers(layers),
                view=parse_view(view),
                basemap=_basemap(basemap),
                dimension=dim,
                terrain=parse_terrain(terrain),
                basemaps=_basemaps(basemaps) if basemaps is not UNSET else None,
                tables=parse_tables(tables),
                charts=parse_charts(charts),
                layout=parse_layout(layout),
                created_at=now, updated_at=now,
            )
            if path is not None:
                target = Path(path).expanduser()
                if target.is_dir():
                    # 给的是一个文件夹：文件名按图名起，落在那个文件夹里
                    target = self._unique_path(made.name, folder=target)
                elif not target.name.lower().endswith(MAP_SUFFIX):
                    target = target.with_name(target.name + MAP_SUFFIX)
            else:
                target = self._unique_path(made.name)
            made = replace(made, path=target.as_posix())
            stored = write_map_file(made, target)
            index[made.id] = stored
            self._save_index()
            return replace(made, path=stored.as_posix())

    def update(self, mid: str, *, name: Any = UNSET, layers: Any = UNSET,
               view: Any = UNSET, basemap: Any = UNSET, basemaps: Any = UNSET,
               terrain: Any = UNSET,
               tables: Any = UNSET, charts: Any = UNSET, layout: Any = UNSET) -> MapDoc:
        with self._lock:
            index = self._ensure()
            doc = self._read(mid, index)
            if doc is None:
                raise KeyError(mid)
            changed = doc
            if name is not UNSET and name is not None:
                text = str(name).strip()[:MAX_NAME]
                if text:
                    changed = replace(changed, name=text)
            if layers is not UNSET:
                changed = replace(changed, layers=parse_layers(layers))
            if tables is not UNSET:
                changed = replace(changed, tables=parse_tables(tables))
            if charts is not UNSET:
                changed = replace(changed, charts=parse_charts(charts))
            if view is not UNSET:
                changed = replace(changed, view=parse_view(view))
            if basemap is not UNSET:
                changed = replace(changed, basemap=_basemap(basemap))
            if terrain is not UNSET:
                changed = replace(changed, terrain=parse_terrain(terrain))
            if basemaps is not UNSET:
                changed = replace(changed, basemaps=_basemaps(basemaps))
            if layout is not UNSET:
                changed = replace(changed, layout=parse_layout(layout))
            if changed == doc:
                return doc
            changed = replace(changed, updated_at=time.time())
            stored = write_map_file(changed, index[mid])
            changed = replace(changed, path=stored.as_posix())
            index[mid] = stored
            self._save_index()
            return changed

    def open_path(self, path: str | Path) -> MapDoc:
        """打开一个工程文件 = 认下它。文件内容为准，索引只更新这条快捷方式。"""
        target = Path(path).expanduser()
        if not target.is_file():
            raise FileNotFoundError(f"文件不在了：{target}")
        doc = read_map_file(target)
        with self._lock:
            index = self._ensure()
            resolved = target.resolve()
            known = next((rid for rid, item in index.items()
                          if item.resolve() == resolved), None)
            rid = known or (doc.id if doc.id not in index else uuid.uuid4().hex[:10])
            if rid != doc.id:
                doc = replace(doc, id=rid)
                write_map_file(doc, target)       # 把认下来的 id 写回去，下次打开还是同一张
            doc = replace(doc, path=target.as_posix())
            index[doc.id] = target
            self._save_index()
            return doc

    def delete(self, mid: str) -> bool:
        """删一张图 = 删它的工程文件。索引条目跟着走，不留下指向空处的快捷方式。"""
        with self._lock:
            index = self._ensure()
            path = index.pop(mid, None)
            if path is None:
                return False
            try:
                path.unlink(missing_ok=True)
            except OSError:
                pass                              # 文件被占用/只读：索引先撤，别卡住界面
            self._save_index()
            return True


@dataclass(frozen=True, slots=True)
class Snapshot:
    """一份冻住的只读投影：拍的那一刻是什么样，之后就一直是什么样。

    为什么要有它：分享还是活引用时，制图人在工作区挪一张图、换个底图、删个服务，
    观看者那屏跟着变——两条线互相干扰，"我看到的就是他给我的那一版"没有事实地位。
    分成"一张文档"和"一份快照"两个概念之后：文档归工作区，快照归链接，
    **撤销分享 = 删快照**，而工作区里那张图还在。

    sources 是服务端自己用的冻结件（真源路径 + 那一刻的渲染 + rev），不进只读页：
    观看者要知道"画成什么样"，不需要知道"文件在哪"。
    """

    map: dict[str, Any]
    layers: tuple[dict[str, Any], ...] = ()
    charts: tuple[dict[str, Any], ...] = ()
    missing: int = 0
    sources: dict[str, dict[str, Any]] = field(default_factory=dict)
    took_at: float = 0.0

    def view(self) -> dict[str, Any]:
        """给观看者的那一份：有"画成什么样"，没有"文件在哪"。"""
        return {"map": self.map, "layers": list(self.layers),
                "charts": list(self.charts), "missing": self.missing,
                "took_at": self.took_at}

    def to_dict(self) -> dict[str, Any]:
        return {**self.view(), "sources": self.sources}


def _num(raw: Any, default: float = 0.0) -> float:
    try:
        return float(raw)
    except (TypeError, ValueError):
        return default


def parse_snapshot(raw: Any) -> Snapshot | None:
    """快照要么读全，要么当没有（回落到"读的时候再拍一份"，不炸整条链接）。

    这里不判内容对不对：快照是已经拍完的成品，读的时候不该再解释一遍渲染参数。
    """
    if isinstance(raw, Snapshot):
        return raw
    if not isinstance(raw, dict) or not isinstance(raw.get("map"), dict):
        return None
    layers = raw.get("layers")
    charts = raw.get("charts")
    sources = raw.get("sources")
    return Snapshot(
        map=dict(raw["map"]),
        layers=tuple(item for item in layers if isinstance(item, dict))
        if isinstance(layers, list) else (),
        charts=tuple(item for item in charts if isinstance(item, dict))
        if isinstance(charts, list) else (),
        missing=int(_num(raw.get("missing"))),
        sources={str(key): value for key, value in sources.items()
                 if isinstance(value, dict)} if isinstance(sources, dict) else {},
        took_at=_num(raw.get("took_at")),
    )


@dataclass(frozen=True, slots=True)
class Share:
    token: str
    map_id: str
    created_at: float = 0.0
    snapshot: Snapshot | None = None

    def to_dict(self) -> dict[str, Any]:
        return {"token": self.token, "map_id": self.map_id,
                "created_at": self.created_at,
                "snapshot": self.snapshot.to_dict() if self.snapshot else None}


class ShareStore:
    """分享 token 表：一张地图一个 token（重复 share 用同一个，撤销后重新生成）。

    不做"一个地图多个链接"：多链接意味着多个有效期、多套权限，而现在的语义只有
    "这张图能被看"。要换链接就撤销再建——旧链接立刻失效，这比"同时有三个活链接、
    不知道谁在用什么"更好解释。

    快照就住在这条记录里：撤销一条 token，它那份快照跟着没了，没有第二处要清。
    """

    def __init__(self, path: str | Path | None = None) -> None:
        home = Path(os.environ.get("MINIGIS_HOME") or _HOME)
        self._path = Path(path) if path else home / "shares.json"
        self._lock = threading.RLock()
        self._items: dict[str, Share] | None = None

    @property
    def path(self) -> Path:
        return self._path

    def _load(self) -> dict[str, Share]:
        if self._items is not None:
            return self._items
        items: dict[str, Share] = {}
        if self._path.exists():
            try:
                raw = json.loads(self._path.read_text(encoding="utf-8"))
            except (OSError, json.JSONDecodeError):
                raw = {}
            for row in raw.get("shares", []) if isinstance(raw, dict) else []:
                try:
                    items[str(row["token"])] = Share(
                        token=str(row["token"]), map_id=str(row["map_id"]),
                        created_at=float(row.get("created_at") or 0),
                        snapshot=parse_snapshot(row.get("snapshot")))
                except (KeyError, TypeError, ValueError):
                    continue
        self._items = items
        return items

    def _save(self, items: dict[str, Share]) -> None:
        self._path.parent.mkdir(parents=True, exist_ok=True)
        payload = {"version": 1, "shares": [item.to_dict() for item in items.values()]}
        tmp = self._path.with_suffix(".json.tmp")
        tmp.write_text(json.dumps(payload, ensure_ascii=False, indent=1), encoding="utf-8")
        os.replace(tmp, self._path)

    def all(self) -> list[Share]:
        with self._lock:
            return sorted(self._load().values(), key=lambda item: item.created_at)

    def get(self, token: str) -> Share | None:
        with self._lock:
            return self._load().get(token)

    def for_map(self, map_id: str) -> Share | None:
        with self._lock:
            return next((item for item in self._load().values()
                         if item.map_id == map_id), None)

    def create(self, map_id: str) -> Share:
        """要一条链接（不带快照）：先拿 token，瓦片地址里要拼它，快照得之后再拍。"""
        with self._lock:
            items = self._load()
            existing = next((item for item in items.values() if item.map_id == map_id), None)
            if existing is not None:
                return existing
            token = uuid.uuid4().hex[:TOKEN_LEN]
            while token in items:
                token = uuid.uuid4().hex[:TOKEN_LEN]
            made = Share(token=token, map_id=map_id, created_at=time.time())
            items[token] = made
            self._save(items)
            return made

    def freeze(self, token: str, snapshot: Snapshot) -> Share | None:
        """把快照拍进这条链接。重复调用 = 用工作区当前这一版重拍，token 不变。"""
        with self._lock:
            items = self._load()
            share = items.get(token)
            if share is None:
                return None
            made = replace(share, snapshot=snapshot)
            items[token] = made
            self._save(items)
            return made

    def delete(self, token: str) -> bool:
        with self._lock:
            items = self._load()
            if items.pop(token, None) is None:
                return False
            self._save(items)
            return True

    def delete_by_map(self, map_id: str) -> list[str]:
        with self._lock:
            items = self._load()
            doomed = [token for token, item in items.items() if item.map_id == map_id]
            for token in doomed:
                items.pop(token)
            if doomed:
                self._save(items)
            return doomed


__all__ = [
    'CHART_SLOTS', 'Chart', 'DEFAULT_SLOT', 'MAX_CHARTS', 'MAX_LAYERS', 'MAX_LAT',
    'MAX_NAME', 'MAX_ZOOM', 'MIN_ZOOM',
    'MapDoc', 'MapError', 'MapLayer', 'MapStore', 'MapView', 'UNSET',
    'Share', 'ShareStore', 'Snapshot', 'parse_charts', 'parse_layers', 'parse_snapshot',
    'parse_view',
]


