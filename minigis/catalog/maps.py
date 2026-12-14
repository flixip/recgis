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

MAX_NAME: Final = 120
MAX_LAYERS: Final = 64
MAX_CHARTS: Final = 8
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

    def to_dict(self) -> dict[str, Any]:
        return {"service": self.service, "visible": self.visible, "opacity": self.opacity}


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

    def to_dict(self) -> dict[str, Any]:
        return {"layers": self.layers, "catalog": self.catalog}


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
    charts: tuple[Chart, ...] = ()
    layout: Layout = field(default_factory=Layout)
    created_at: float = 0.0
    updated_at: float = 0.0

    def to_dict(self) -> dict[str, Any]:
        return {"id": self.id, "name": self.name,
                "layers": [layer.to_dict() for layer in self.layers],
                "charts": [chart.to_dict() for chart in self.charts],
                "view": self.view.to_dict(), "basemap": self.basemap,
                "layout": self.layout.to_dict(),
                "created_at": self.created_at, "updated_at": self.updated_at}


def parse_layers(raw: Any) -> tuple[MapLayer, ...]:
    """层数组：顺序 = 叠放顺序（0 在最下）。同一服务出现两次时保留首次的位置，参数用后者。"""
    if raw is None:
        return ()
    if not isinstance(raw, (list, tuple)):
        raise MapError("layers 要是数组")
    if len(raw) > MAX_LAYERS:
        raise MapError(f"一张地图最多 {MAX_LAYERS} 层")

    order: list[str] = []
    by_service: dict[str, MapLayer] = {}
    for item in raw:
        if isinstance(item, MapLayer):          # 已解析过的（create/update 内部会再过一遍）
            if item.service not in by_service:
                order.append(item.service)
            by_service[item.service] = item
            continue
        if isinstance(item, str):
            sid, visible, opacity = item.strip(), True, 1.0
        elif isinstance(item, dict):
            sid = str(item.get("service") or "").strip()
            visible = bool(item.get("visible", True))
            opacity = _opacity(item.get("opacity", 1.0))
        else:
            raise MapError("每一层要么是服务 id，要么是 {service, visible, opacity}")
        if not sid:
            raise MapError("每一层都要有 service（服务 id）")
        if sid not in by_service:
            order.append(sid)
        by_service[sid] = MapLayer(sid, visible, opacity)
    return tuple(by_service[sid] for sid in order)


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


class MapStore:
    """地图注册表：一个 JSON 文件，进程内一把锁。

    与 ServiceStore 同一套落盘：临时文件 + os.replace，中途崩了不留半个 JSON；
    坏行跳过——一张图坏了不该拖垮整张表。
    """

    def __init__(self, path: str | Path | None = None) -> None:
        home = Path(os.environ.get("MINIGIS_HOME") or _HOME)
        self._path = Path(path) if path else home / "maps.json"
        self._lock = threading.RLock()
        self._items: dict[str, MapDoc] | None = None

    @property
    def path(self) -> Path:
        return self._path

    def _load(self) -> dict[str, MapDoc]:
        if self._items is not None:
            return self._items
        items: dict[str, MapDoc] = {}
        if self._path.exists():
            try:
                raw = json.loads(self._path.read_text(encoding="utf-8"))
            except (OSError, json.JSONDecodeError):
                raw = {}
            for row in raw.get("maps", []) if isinstance(raw, dict) else []:
                try:
                    items[str(row["id"])] = MapDoc(
                        id=str(row["id"]),
                        name=str(row.get("name") or row["id"]),
                        layers=parse_layers(row.get("layers")),
                        view=parse_view(row.get("view")),
                        basemap=_basemap(row.get("basemap")),
                        charts=parse_charts(row.get("charts")),
                        layout=parse_layout(row.get("layout")),
                        created_at=float(row.get("created_at") or 0),
                        updated_at=float(row.get("updated_at") or 0),
                    )
                except (KeyError, TypeError, ValueError):
                    continue
        self._items = items
        return items

    def _save(self, items: dict[str, MapDoc]) -> None:
        self._path.parent.mkdir(parents=True, exist_ok=True)
        payload = {"version": 1, "maps": [item.to_dict() for item in items.values()]}
        tmp = self._path.with_suffix(".json.tmp")
        tmp.write_text(json.dumps(payload, ensure_ascii=False, indent=1), encoding="utf-8")
        os.replace(tmp, self._path)

    def all(self) -> list[MapDoc]:
        with self._lock:
            return sorted(self._load().values(), key=lambda item: (item.created_at, item.id))

    def get(self, mid: str) -> MapDoc | None:
        with self._lock:
            return self._load().get(mid)

    @staticmethod
    def _free_name(taken: set[str], base: str) -> str:
        if base not in taken:
            return base
        index = 1
        while f"{base} v{index}" in taken:
            index += 1
        return f"{base} v{index}"

    def create(self, *, name: str | None = None, layers: Any = None,
               view: Any = None, basemap: Any = None,
               charts: Any = None, layout: Any = None) -> MapDoc:
        with self._lock:
            items = self._load()
            now = time.time()
            text = (name or "").strip()[:MAX_NAME] or "未命名地图"
            made = MapDoc(
                id=uuid.uuid4().hex[:10],
                name=self._free_name({item.name for item in items.values()}, text),
                layers=parse_layers(layers),
                view=parse_view(view),
                basemap=_basemap(basemap),
                charts=parse_charts(charts),
                layout=parse_layout(layout),
                created_at=now, updated_at=now,
            )
            items[made.id] = made
            self._save(items)
            return made

    def update(self, mid: str, *, name: Any = UNSET, layers: Any = UNSET,
               view: Any = UNSET, basemap: Any = UNSET,
               charts: Any = UNSET, layout: Any = UNSET) -> MapDoc:
        with self._lock:
            items = self._load()
            doc = items.get(mid)
            if doc is None:
                raise KeyError(mid)
            changed = doc
            if name is not UNSET and name is not None:
                text = str(name).strip()[:MAX_NAME]
                if text:
                    changed = replace(changed, name=text)
            if layers is not UNSET:
                changed = replace(changed, layers=parse_layers(layers))
            if charts is not UNSET:
                changed = replace(changed, charts=parse_charts(charts))
            if view is not UNSET:
                changed = replace(changed, view=parse_view(view))
            if basemap is not UNSET:
                changed = replace(changed, basemap=_basemap(basemap))
            if layout is not UNSET:
                changed = replace(changed, layout=parse_layout(layout))
            if changed == doc:
                return doc
            changed = replace(changed, updated_at=time.time())
            items[mid] = changed
            self._save(items)
            return changed

    def delete(self, mid: str) -> bool:
        with self._lock:
            items = self._load()
            if items.pop(mid, None) is None:
                return False
            self._save(items)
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


