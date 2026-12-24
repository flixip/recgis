'''服务层：真源 -> 可入图的服务。

catalog 是数据真源，只有属性、没有渲染。渲染参数属于**服务**：
  一个真源可以发布多个服务（不同波段组合 / 色带 / 分级），每个服务带一份渲染；
  一个服务最多占地图上的一个图层，但"服务存在"和"已加入图层"是两件事——
  服务落盘（这里），图层是会话状态（前端）。

服务有三种来源，字段互斥：
  local      catalog 里的文件 + 渲染参数；属性从真源继承，渲染可改（改 = bump rev）
  external   用户粘进来的 XYZ 模板；没有真源、没有属性、不可改渲染，只读
  gee        GEE 数据集 ID + 算子链；没有本地真源，图层由进程内 GEE 运行时按需解析

URL 是服务的派生物，不是它的身份：`/api/services/{id}/tiles/...?rev=N`。
渲染一改 rev 就加一，URL 跟着变，浏览器缓存自然失效；id 永远不变。
'''
from __future__ import annotations

import copy
import json
import os
import threading
import time
import uuid
from dataclasses import dataclass, field, replace
from pathlib import Path
from typing import Any, Literal

from minigis.catalog import legend
from minigis.catalog import vector_style as vector_style_mod
from minigis.catalog.scan import Rule
from minigis import render

Source = Literal["local", "external", "gee"]

# 默认落在仓库根的 .minigis/ 下：服务是工作区状态，不该往数据目录里写旁车
# （数据目录要保持干净，GDAL 的 PAM 也已经关掉了）。
DEFAULT_HOME = Path(__file__).resolve().parents[2] / ".minigis"

MODE_LABEL = {"rgb": "RGB", "continuous": "连续", "unique": "唯一值", "classes": "分级"}

XYZ_SLOTS = ("{z}", "{x}", "{y}")

_UNSET: Any = object()
# 对外也暴露一下：PATCH 语义要区分"没传这个字段"和"传了 null"（null = 回到推荐档）
UNSET = _UNSET


class ServiceError(ValueError):
    """服务层的参数问题：HTTP 层翻成 422，别让它变成 500。"""


@dataclass(frozen=True, slots=True)
class Service:
    id: str
    name: str
    source: Source
    kind: str = "raster"                  # raster | vector | mosaic | table | terrain
    path: Path | None = None          # local 才有
    url: str | None = None            # external 才有（含 {z}/{x}/{y} 的模板）
    render: dict[str, Any] | None = None   # local 栅格才有；None = 服务端推荐档
    # gee 才有：{dataset_id, dataset_type, operators, layers, bounds}
    gee: dict[str, Any] | None = None
    # gee 才有：发布/重新发布时冻结的一次运行记录（完整 getInfo + 各层波段/范围）
    gee_run: dict[str, Any] | None = None
    legend: dict[str, Any] = field(default_factory=legend.default_legend)
    # 矢量服务的点/线/面符号化；None = 还没保存过，前端按图层默认样式画
    vector_style: dict[str, Any] | None = None
    rev: int = 1
    created_at: float = 0.0
    updated_at: float = 0.0

    @property
    def mode(self) -> str | None:
        return (self.render or {}).get("mode")

    @property
    def stale(self) -> bool:
        """真源不见了。失效是常态（文件被挪走/删掉），这里只标出来，不拦任何东西。"""
        return self.path is not None and not self.path.exists()

    def to_dict(self) -> dict[str, Any]:
        run_layers = ([layer for layer in (self.gee_run.get("layers") or [])
                       if isinstance(layer, dict)]
                      if isinstance(self.gee_run, dict) else [])
        return {"id": self.id, "name": self.name, "source": self.source, "kind": self.kind,
                "path": self.path.as_posix() if self.path else None,
                "url": self.url, "render": self.render, "mode": self.mode,
                "gee": self.gee,
                "gee_run": ({"frozen_at": float(self.gee_run.get("frozen_at") or 0),
                             "result_type": self.gee_run.get("result_type"),
                             "layer_count": len(run_layers),
                             "bounds_sources": {
                                 str(layer.get("id") or ""): str(
                                     layer.get("bounds_source") or "unknown")
                                 for layer in run_layers}}
                            if isinstance(self.gee_run, dict) else None),
                "legend": self.legend,
                "vector_style": copy.deepcopy(self.vector_style),
                "rev": self.rev, "created_at": self.created_at,
                "updated_at": self.updated_at, "stale": self.stale}


def _default_name(path: Path | None, url: str | None, mode: str | None = None) -> str:
    """默认名只取"这是哪份数据"，不带渲染——名字是人的标签，渲染是服务的属性，

    把"·分级"写进名字，改一次渲染名字就打脸了（模式由前端单独显示）。
    """
    if path is not None:
        return path.stem
    try:
        host = url.split("//", 1)[-1].split("/", 1)[0] if url else ""
    except ValueError:
        host = ""
    return host or "外部服务"


def _canonical_render(raw: Any) -> dict[str, Any] | None:
    """把调用方给的东西折成规范 config；不合法的在这里就报，别存进文件。"""
    if raw is _UNSET or raw is None:
        return None
    return render.parse_render(raw, shape="config", strict=True).to_config()


def _safe_legend(raw: Any) -> dict[str, Any]:
    """读盘时的图例：坏配置退回默认，不因为一个键写错就把整个服务丢掉。"""
    try:
        return legend.check_legend(raw)
    except legend.LegendError:
        return legend.default_legend()


def _safe_vector_style(raw: Any) -> dict[str, Any] | None:
    """读盘时的矢量符号化：没有或坏了就退回 None（按图层默认样式画）。"""
    if raw is None:
        return None
    try:
        return vector_style_mod.check_vector_style(raw)
    except vector_style_mod.VectorStyleError:
        return None


class ServiceStore:
    """服务注册表：一个 JSON 文件，进程内一把锁。

    写入是"临时文件 + os.replace"，中途崩了也不会留下半个 JSON。
    不做自动重扫：服务失效时 to_dict 里带 stale，由前端决定怎么显示。
    """

    def __init__(self, path: str | Path | None = None) -> None:
        home = Path(os.environ.get("MINIGIS_HOME") or DEFAULT_HOME)
        self._path = Path(path) if path else home / "services.json"
        self._lock = threading.RLock()
        self._items: dict[str, Service] | None = None

    # -------------------------------------------------------------- 读
    @property
    def path(self) -> Path:
        return self._path

    def _load(self) -> dict[str, Service]:
        if self._items is not None:
            return self._items
        items: dict[str, Service] = {}
        if self._path.exists():
            try:
                raw = json.loads(self._path.read_text(encoding="utf-8"))
            except (OSError, json.JSONDecodeError):
                raw = {}
            for row in raw.get("services", []) if isinstance(raw, dict) else []:
                try:
                    items[row["id"]] = Service(
                        id=str(row["id"]),
                        name=str(row.get("name") or row["id"]),
                        source=row.get("source", "local"),
                        kind=row.get("kind", "raster"),
                        path=Path(row["path"]) if row.get("path") else None,
                        url=row.get("url"),
                        render=row.get("render"),
                        gee=row.get("gee") if isinstance(row.get("gee"), dict) else None,
                        gee_run=(row.get("gee_run")
                                 if isinstance(row.get("gee_run"), dict) else None),
                        legend=_safe_legend(row.get("legend")),
                        vector_style=_safe_vector_style(row.get("vector_style")),
                        rev=int(row.get("rev") or 1),
                        created_at=float(row.get("created_at") or 0),
                        updated_at=float(row.get("updated_at") or 0),
                    )
                except (KeyError, TypeError, ValueError):
                    continue          # 坏行跳掉：一个服务坏了不该拖垮整张表
        self._items = items
        return items

    def _save(self, items: dict[str, Service]) -> None:
        self._path.parent.mkdir(parents=True, exist_ok=True)
        # stale 是读的时候现算的，不落盘（否则文件里躺着"上次看起来还好"的假状态）；
        # gee_run 对外只给摘要，但落盘必须存完整运行记录（getInfo + 各层波段/范围）。
        payload = {"version": 1,
                   "services": [{
                       **{k: v for k, v in s.to_dict().items()
                          if k not in ("stale", "gee_run")},
                       "gee_run": s.gee_run,
                   } for s in items.values()]}
        tmp = self._path.with_suffix(".json.tmp")
        tmp.write_text(json.dumps(payload, ensure_ascii=False, indent=1), encoding="utf-8")
        os.replace(tmp, self._path)

    def all(self) -> list[Service]:
        with self._lock:
            return sorted(self._load().values(), key=lambda s: (s.created_at, s.id))

    def get(self, sid: str) -> Service | None:
        with self._lock:
            return self._load().get(sid)

    def snapshot_dir(self) -> Path:
        """GEE 矢量资产快照目录：跟着服务库走，不放进用户目录树。"""
        return self._path.parent / "gee-assets"

    def terrain_dir(self) -> Path:
        """DEM 转地形生成的地形文件存放目录：跟着服务库走，不往用户数据目录写旁车。"""
        return self._path.parent / "terrain"

    def by_url(self, url: str) -> Service | None:
        """外部服务按 URL 去重：同一个模板没必要有两个服务。"""
        with self._lock:
            return next((s for s in self._load().values()
                         if s.source == "external" and s.url == url), None)

    # -------------------------------------------------------------- 写
    def _free_name(self, items: dict[str, Service], base: str) -> str:
        """同名不覆盖：第二条开始挂 v1、v2……

        服务本来就是"同一份源可以有多个"，渲染档不同就是两个服务；
        名字撞了直接盖掉旧的会让人丢东西，所以只改名不动别人。
        """
        taken = {s.name for s in items.values()}
        if base not in taken:
            return base
        index = 1
        while f"{base} v{index}" in taken:
            index += 1
        return f"{base} v{index}"

    def create(self, *, path: str | Path | None = None, url: str | None = None,
               render_raw: Any = _UNSET, name: str | None = None,
               kind: str | None = None) -> Service:
        """kind 只在"这份文件不在目录白名单里、但它确实是一种源"时显式传。

        现在只有镶嵌（.mosjson）：它不是像素文件，目录树里不该出现，
        但发布成服务后和一份栅格是同一种东西——所以由调用方声明它的身份。
        """
        if (path is None) == (url is None):
            raise ServiceError("path 和 url 只能给一个：前者是本地发布，后者是外部服务")
        with self._lock:
            items = self._load()
            now = time.time()
            if url is not None:
                text = str(url).strip()
                missing = [slot for slot in XYZ_SLOTS if slot not in text]
                if missing:
                    raise ServiceError(f"XYZ 模板缺 {', '.join(missing)}；Leaflet 只做字符串替换")
                if self.by_url(text) is not None:
                    raise ServiceError("这个 URL 已经是一个服务了")
                service = Service(id=uuid.uuid4().hex[:10],
                                  name=self._free_name(items, name or _default_name(None, text, None)),
                                  source="external", url=text,
                                  created_at=now, updated_at=now)
            else:
                target = Path(path).expanduser()
                kind = kind or Rule.kind_of(target.name)
                if kind not in ("raster", "vector", "mosaic", "table", "terrain"):
                    raise ServiceError(f"不认识的数据类型：{target.name}")
                if kind == "terrain" and not target.name.lower().endswith(".mgterrain"):
                    raise ServiceError("地形服务只接受 .mgterrain 地形文件")
                config = _canonical_render(render_raw)
                base_name = name or _default_name(target, None, (config or {}).get("mode"))
                service = Service(id=uuid.uuid4().hex[:10],
                                  name=self._free_name(items, base_name), kind=kind,
                                  source="local", path=target, render=config,
                                  created_at=now, updated_at=now)
            items[service.id] = service
            self._save(items)
            return service

    def create_gee(self, config: dict[str, Any], *, name: str | None = None,
                   kind: str = "raster", path: str | Path | None = None) -> Service:
        """GEE 只读服务：配置由 minigis.gee.operators 校验规范化后传进来。

        栅格影像服务没有本地真源；矢量资产服务额外带一份冻结到本地的 GeoJSON 快照
        ``path``（不在目录树里，由服务持有），与 ``gee`` 里的算子链 / 范围 / 输出图层一起
        让断网后的入图与分享仍能复用。源矢量文件之后被删改也不影响服务。
        """
        dataset_id = str(config.get("dataset_id") or "").strip()
        if not dataset_id:
            raise ServiceError("GEE 服务缺少 dataset_id")
        with self._lock:
            items = self._load()
            now = time.time()
            raw_name = str(name or "").strip()
            base_name = raw_name or dataset_id.split("/")[-1] or dataset_id
            service = Service(id=uuid.uuid4().hex[:10],
                              name=self._free_name(items, base_name[:120]),
                              source="gee", kind=kind or "raster",
                              path=Path(path) if path is not None else None,
                              gee=copy.deepcopy(config),
                              created_at=now, updated_at=now)
            items[service.id] = service
            self._save(items)
            return service

    def update(self, sid: str, *, render_raw: Any = _UNSET, name: Any = _UNSET,
               legend_raw: Any = _UNSET, vector_style_raw: Any = _UNSET) -> Service:
        with self._lock:
            items = self._load()
            service = items.get(sid)
            if service is None:
                raise KeyError(sid)
            if service.source == "external" and render_raw is not _UNSET:
                raise ServiceError("外部服务没有渲染参数可改（URL 就是它的全部事实）")
            if service.source == "gee" and render_raw is not _UNSET:
                raise ServiceError("GEE 服务的渲染由算子链决定，没有可改的渲染参数")
            if service.kind == "terrain" and render_raw is not _UNSET:
                raise ServiceError("地形服务没有可改的渲染参数（只用于三维地形）")
            if vector_style_raw is not _UNSET and service.kind != "vector":
                raise ServiceError("只有矢量服务有符号化样式（点 / 线 / 面）")

            changed = service
            if name is not _UNSET and name is not None:
                text = str(name).strip()
                if text:
                    changed = replace(changed, name=text[:120])
            if render_raw is not _UNSET:
                config = _canonical_render(render_raw)
                if config != changed.render:
                    # rev 只跟渲染走：改名不该让浏览器缓存全部失效
                    changed = replace(changed, render=config, rev=changed.rev + 1)
            if legend_raw is not _UNSET:
                # 图例不影响瓦片：改图例不升 rev，图片缓存一个字节都不用动
                try:
                    config_legend = legend.check_legend(legend_raw, changed.legend)
                except legend.LegendError as exc:
                    raise ServiceError(str(exc)) from exc
                if config_legend != changed.legend:
                    changed = replace(changed, legend=config_legend)
            if vector_style_raw is not _UNSET:
                # 符号化和图例一样是展示参数，不动矢量瓦片缓存，不升 rev
                style = None
                if vector_style_raw is not None:
                    try:
                        style = vector_style_mod.check_vector_style(vector_style_raw)
                    except vector_style_mod.VectorStyleError as exc:
                        raise ServiceError(str(exc)) from exc
                if style != changed.vector_style:
                    changed = replace(changed, vector_style=style)
            if changed == service:
                return service
            changed = replace(changed, updated_at=time.time())
            items[sid] = changed
            self._save(items)
            return changed

    def update_gee_run(self, sid: str, run_record: dict[str, Any]) -> Service | None:
        """写入 / 更新 GEE 冻结运行记录；记录跟着当前 rev，不单独升 rev。"""
        with self._lock:
            items = self._load()
            service = items.get(sid)
            if service is None or service.source != "gee" or not isinstance(service.gee, dict):
                return service
            updated = replace(service, gee_run=copy.deepcopy(run_record),
                              updated_at=time.time())
            items[sid] = updated
            self._save(items)
            return updated

    def update_gee_config(self, sid: str, config: dict[str, Any], *,
                          name: Any = _UNSET, run_record: Any = _UNSET) -> Service:
        """在已发布 GEE 服务上替换算子链配置（改条件后重新发布）。

        只有配置真的变了才升 rev：瓦片与缓存都按 rev 失效，避免地图继续拿旧 mapid；
        仅改名不动 rev，也不让浏览器图片缓存全废。配置相同且没改名时原样返回。
        run_record 与新配置一起原子替换，失败时旧服务的旧记录保持不动。
        """
        dataset_id = str(config.get("dataset_id") or "").strip()
        if not dataset_id:
            raise ServiceError("GEE 服务缺少 dataset_id")
        with self._lock:
            items = self._load()
            service = items.get(sid)
            if service is None:
                raise KeyError(sid)
            if service.source != "gee" or not isinstance(service.gee, dict):
                raise ServiceError("这个服务不是 GEE 服务")
            changed = service
            if name is not _UNSET and name is not None:
                text = str(name).strip()
                if text:
                    changed = replace(changed, name=text[:120])
            new_gee = copy.deepcopy(config)
            new_run = (copy.deepcopy(run_record) if run_record is not _UNSET
                       else changed.gee_run)
            if new_gee != changed.gee:
                changed = replace(changed, gee=new_gee, rev=changed.rev + 1,
                                  gee_run=new_run)
            elif run_record is not _UNSET and new_run != changed.gee_run:
                changed = replace(changed, gee_run=new_run)
            if changed == service:
                return service
            changed = replace(changed, updated_at=time.time())
            items[sid] = changed
            self._save(items)
            return changed

    def update_gee_layer_bounds(
        self, sid: str, bounds_by_layer: dict[str, list[list[float]]],
    ) -> Service | None:
        """写回 GEE 各出图层影像自身的范围；只是元数据修正，不升 rev（瓦片未变）。"""
        with self._lock:
            items = self._load()
            service = items.get(sid)
            if service is None or service.source != "gee" or not isinstance(service.gee, dict):
                return service
            gee = copy.deepcopy(service.gee)
            run = (copy.deepcopy(service.gee_run)
                   if isinstance(service.gee_run, dict) else None)
            changed = False
            for layer in gee.get("layers") or []:
                if not isinstance(layer, dict):
                    continue
                layer_id = str(layer.get("id") or "")
                bounds = bounds_by_layer.get(layer_id)
                if bounds and (layer.get("bounds") != bounds
                               or layer.get("bounds_source") != "image"):
                    layer["bounds"] = bounds
                    layer["bounds_source"] = "image"
                    changed = True
                if run is not None and bounds:
                    for run_layer in run.get("layers") or []:
                        if (isinstance(run_layer, dict)
                                and str(run_layer.get("id") or "") == layer_id
                                and (run_layer.get("bounds") != bounds
                                     or run_layer.get("bounds_source") != "image"
                                     or run_layer.get("bounds_error") is not None)):
                            run_layer["bounds"] = bounds
                            run_layer["bounds_source"] = "image"
                            run_layer["bounds_error"] = None
                            changed = True
            if not changed:
                return service
            updated = replace(service, gee=gee, gee_run=run, updated_at=time.time())
            items[sid] = updated
            self._save(items)
            return updated

    def delete(self, sid: str) -> bool:
        with self._lock:
            items = self._load()
            removed = items.pop(sid, None)
            if removed is None:
                return False
            self._save(items)
        # 矢量资产服务自带的本地 GeoJSON 快照只在 .minigis/gee-assets/ 里，删服务时一并清理
        try:
            if (removed.source == "gee" and removed.kind == "vector"
                    and removed.path):
                snapshot = Path(removed.path).expanduser().resolve()
                snapshot_dir = (self._path.parent / "gee-assets").resolve()
                if snapshot.parent == snapshot_dir and snapshot.is_file():
                    snapshot.unlink()
        except OSError:
            pass
        return True

    def delete_by_path(self, path: str | Path) -> list[str]:
        """真源被删时级联删服务（前端删除走这条）。手动挪文件不管，让它们 stale。"""
        target = Path(path).expanduser()
        with self._lock:
            items = self._load()
            doomed = [sid for sid, s in items.items()
                      if s.source == "local" and s.path is not None and s.path == target]
            for sid in doomed:
                items.pop(sid)
            if doomed:
                self._save(items)
            return doomed
