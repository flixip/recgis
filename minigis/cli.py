"""mgis：minigis 的命令行。

**动词先行。** 第一词就是动作，`mgis publish -f a.tif`、`mgis map create 概览 --layer a`
、`mgis share`——不靠两个短选项的顺序凑语义（`-f x -p` 和 `-p -f x` 会变成两件事）。

**一次成型优先。** `map create` 一条命令把整张图描述完（层、相机、底图、图、排版），
`map add` / `map rm` 是"边看边改"那一档。给 agent 和脚本用的入口必须是前者：
它们本来就知道要什么，不该为了凑一张图跑五轮往返、中间还留四个中间态。

**CLI 是 HTTP 客户端，不是第二套实现。** 发布、镶嵌、表达式、地图、分享全都
转成一次请求打到在跑的那个 gisserver 上，规则仍只在服务端判断一次。这样面板
能过的参数 CLI 就能过，CLI 报的错和面板上的红字是同一句话。

**给 agent 的三个约定：**
  · 每个命令都能 `--json`，成功 `{ok: true, data}`、失败 `{ok: false, code, message, hint}`；
  · 退出码固定：0 成功 / 1 参数错 / 2 服务不可达 / 3 服务端或作业拒绝 / 4 冲突；
  · `mgis caps` 自描述——这台机器上有哪些工具、每个工具能填哪些字段。
"""
from __future__ import annotations

import argparse
import json
import os
import subprocess
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path
from typing import Any, Callable

HERE = Path(__file__).resolve().parents[1]        # 仓库根：serve 要调 run/ 下的启停脚本
STATE = Path.home() / ".minigis" / "cli.json"     # 只记"当前在哪张图上"，不记业务数据

OK, USAGE, UNREACHABLE, REJECTED, CONFLICT = 0, 1, 2, 3, 4

HINT_DOWN = "服务没起？先跑 `mgis serve start`，或用 --base 指到在跑的那台"
HINT_CAPS = "看能做什么：`mgis caps`"

VECTOR_EXT = {".shp", ".geojson", ".json", ".gpkg", ".kml", ".gml"}


class CliError(Exception):
    """一次可预期的失败：有退出码、有一句人话、最好还有下一步建议。

    `status` 是上游的 HTTP 码（连不上就是 0）：退出码只分"用法错了 / 被拒了 / 连不上"，
    但有些动作要按 404 单独处理——比如删一批 id，中间有一条本来就没有，不该中断。
    """

    def __init__(self, code: int, message: str, hint: str = "", status: int = 0) -> None:
        super().__init__(message)
        self.code = code
        self.message = message
        self.hint = hint
        self.status = status


# ------------------------------------------------------------------ 传输


def base_url(args: argparse.Namespace) -> str:
    return (getattr(args, "base", None) or os.environ.get("MINIGIS_BASE")
            or "http://127.0.0.1:8001").rstrip("/")


def call(method: str, path: str, payload: Any = None, *,
         base: str, timeout: float = 60.0) -> Any:
    """一次 JSON 往返。错误按"连不上"和"服务端说不"分开，CLI 的退出码就靠这个分。"""
    url = base + path
    data = None if payload is None else json.dumps(payload).encode("utf-8")
    headers = {"content-type": "application/json"} if data is not None else {}
    request = urllib.request.Request(url, data=data, method=method, headers=headers)
    try:
        with urllib.request.urlopen(request, timeout=timeout) as response:
            body = response.read()
            return json.loads(body) if body else {}
    except urllib.error.HTTPError as exc:
        raw = exc.read().decode("utf-8", "replace")
        try:
            detail = json.loads(raw).get("detail", raw)
        except json.JSONDecodeError:
            detail = raw
        if isinstance(detail, list):                  # FastAPI 的 422 是一串定位信息
            detail = "; ".join(str(item.get("msg", item)) for item in detail)
        code = CONFLICT if exc.code == 409 else REJECTED
        raise CliError(code, f"{method} {path} 被拒（HTTP {exc.code}）：{detail}",
                       status=exc.code) from exc
    except urllib.error.URLError as exc:
        raise CliError(UNREACHABLE, f"连不上 minigis（{url}）：{exc.reason}", HINT_DOWN) from exc
    except TimeoutError as exc:
        raise CliError(UNREACHABLE, f"{url} 超时（{timeout:.0f}s 没回话）", HINT_DOWN) from exc


def probe(url: str, timeout: float = 2.0) -> bool:
    try:
        with urllib.request.urlopen(url, timeout=timeout) as response:
            return 200 <= response.status < 500
    except (urllib.error.URLError, TimeoutError):
        return False


# ------------------------------------------------------------------ 输出


def emit(args: argparse.Namespace, data: Any, human: str | Callable[[], str]) -> int:
    if args.json:
        print(json.dumps({"ok": True, "data": data}, ensure_ascii=False, indent=2))
    else:
        print(human() if callable(human) else human)
    return OK


def fail(args: argparse.Namespace, err: CliError) -> int:
    if getattr(args, "json", False):
        print(json.dumps({"ok": False, "code": err.code, "message": err.message,
                          "hint": err.hint}, ensure_ascii=False, indent=2))
    else:
        print(f"✗ {err.message}", file=sys.stderr)
        if err.hint:
            print(f"  {err.hint}", file=sys.stderr)
    return err.code


def _width(text: Any) -> int:
    """终端里一个汉字占两格：不算这个，表头是中文的那一列就会短半截。"""
    return sum(2 if ord(char) > 0x2E80 else 1 for char in str(text))


def _pad(text: Any, width: int) -> str:
    raw = str(text)
    return raw + " " * max(0, width - _width(raw))


def table(headers: list[str], rows: list[list[Any]]) -> str:
    width = [_width(item) for item in headers]
    for row in rows:
        for index, cell in enumerate(row):
            width[index] = max(width[index], _width(cell))
    out = ["  ".join(_pad(cell, width[index]) for index, cell in enumerate(headers)).rstrip(),
           "  ".join("-" * item for item in width)]
    out.extend("  ".join(_pad(cell, width[index]) for index, cell in enumerate(row)).rstrip()
               for row in rows)
    return "\n".join(out)


# ------------------------------------------------------------------ 当前图


def state() -> dict[str, Any]:
    try:
        return json.loads(STATE.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError):
        return {}


def remember(**change: Any) -> None:
    data = state() | change
    STATE.parent.mkdir(parents=True, exist_ok=True)
    STATE.write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding="utf-8")


def current_map(args: argparse.Namespace, base: str) -> str:
    """`--map` > 上次用的那张 > 唯一的那张。

    agent 的典型路子是 `map new` → 一串 `map add` → `share`，全程只提一次图；
    但显式给了 `--map` 就一定要用它，别让"上次"盖过用户说的话。
    """
    picked = getattr(args, "map", None) or state().get("map")
    if picked:
        return picked
    maps = call("GET", "/api/maps", base=base).get("maps", [])
    if len(maps) == 1:
        remember(map=maps[0]["id"])
        return maps[0]["id"]
    if not maps:
        raise CliError(REJECTED, "还没有任何地图", "先 `mgis map new -n 名字`")
    raise CliError(REJECTED, f"有 {len(maps)} 张地图，不知道用哪张",
                   "用 --map <id> 指定，或先 `mgis map use <id>`")


# ------------------------------------------------------------------ 命令


def cmd_status(args: argparse.Namespace) -> int:
    base = base_url(args)
    tiles = base.replace(":8001", ":8000")
    up = probe(base + "/api/catalog", timeout=3)
    tiles_up = probe(tiles.rstrip("/") + "/healthz", timeout=2)
    services: list[dict[str, Any]] = []
    if up:
        services = call("GET", "/api/services", base=base, timeout=10).get("services", [])
    data = {"gis": up, "tiles": tiles_up, "base": base,
            "services": len(services), "maps": None, "tools": None}
    if up:
        data["maps"] = len(call("GET", "/api/maps", base=base, timeout=10).get("maps", []))
        data["tools"] = len(call("GET", "/api/tools", base=base, timeout=10).get("tools", []))
    return emit(args, data, lambda: "\n".join([
        f"{'✓' if up else '✗'} gis    {base}",
        f"{'✓' if tiles_up else '✗'} tiles  {tiles}",
        (f"  服务 {data['services']} 个 · 地图 {data['maps']} 张 · 工具 {data['tools']} 个"
         if up else "  （gis 没起，服务/地图数读不到）"),
    ]))


def cmd_caps(args: argparse.Namespace) -> int:
    base = base_url(args)
    tools = call("GET", "/api/tools", base=base).get("tools", [])
    catalog = call("GET", "/api/catalog", base=base)
    data = {"tools": tools, "roots": catalog.get("roots", []), "counts": catalog.get("counts", {}),
            "endpoints": ["/api/services", "/api/maps", "/api/share/{token}", "/api/tools"]}

    def human() -> str:
        lines = [f"已挂目录：{', '.join(data['roots']) or '（无）'}"]
        lines.append("")
        lines.append("工具：")
        for tool in tools:
            fields = " ".join(f"{item['name']}{'*' if item['required'] else ''}"
                              for item in tool.get("fields", []))
            lines.append(f"  {tool['id']:<12} {tool['title']}  —  {tool['brief']}")
            if fields:
                lines.append(f"  {'':<12} 参数：{fields}")
        lines.append("")
        lines.append("动词：status · caps · ls · publish · unpublish · info · map · share · unshare · tool · serve")
        return "\n".join(lines)

    return emit(args, data, human)


def cmd_ls(args: argparse.Namespace) -> int:
    base = base_url(args)
    services = call("GET", "/api/services", base=base).get("services", [])
    rows = [[item["id"], item["name"], item["kind"], item.get("mode") or "-",
             item["rev"], "是" if item.get("stale") else ""] for item in services]
    return emit(args, {"services": services},
                lambda: table(["id", "名字", "类型", "mode", "rev", "失效"], rows)
                if rows else "还没有服务。`mgis publish -f <文件>`")


def cmd_publish(args: argparse.Namespace) -> int:
    base = base_url(args)
    files = [str(item) for item in args.file]
    render = None
    if args.render:
        try:
            render = json.loads(Path(args.render).read_text(encoding="utf-8"))
        except (OSError, json.JSONDecodeError) as exc:
            raise CliError(USAGE, f"读不了 render 文件：{exc}") from exc
    if args.mosaic or len(files) > 1:
        payload: dict[str, Any] = {"paths": files, "overwrite": args.overwrite}
        if args.name:
            payload["name"] = args.name
        result = call("POST", "/api/mosaic", payload, base=base, timeout=600)
        service = result["service"]
        mosaic = result["mosaic"]
        return emit(args, result, lambda: f"✓ 镶嵌 {mosaic.get('sources', '?')} 块 → 服务 {service['id']}"
                                          f"「{service['name']}」（{service['kind']}）")
    result = call("POST", "/api/services",
                  {"path": files[0], "render": render, "name": args.name},
                  base=base, timeout=120)
    return emit(args, result, lambda: f"✓ 发布 → 服务 {result['id']}「{result['name']}」"
                                      f"（{result['kind']} · {result.get('mode') or '-'}）")


def cmd_info(args: argparse.Namespace) -> int:
    base = base_url(args)
    path = args.file[0]
    suffix = Path(path).suffix.lower()
    if suffix in VECTOR_EXT:
        data = call("GET", "/api/vector/info?path=" + urllib.parse.quote(path), base=base, timeout=120)
        return emit(args, data, lambda: "\n".join(
            f"{key}: {value}" for key, value in data.items() if not isinstance(value, (dict, list))))
    query = "/api/raster/info?path=" + urllib.parse.quote(path)
    if args.expression:
        query += "&expression=" + urllib.parse.quote(args.expression)
    data = call("GET", query, base=base, timeout=180)
    return emit(args, data, lambda: "\n".join([
        f"尺寸   {data.get('width')}×{data.get('height')} · {data.get('count')} 波段 · {data.get('dtype')}",
        f"范围   {data.get('bounds')}",
        f"统计   {data.get('stats')}",
    ]))


# ------------------------------------------------------------------ 一张图的写法
#
# `map create` 一次就把整张图描述完：层、相机、底图、图、排版。分五条命令凑一张图
# 是给"边改边看"用的，一次成型是给"我知道要什么"用的——脚本和 agent 都属于后者。
#
# 这几个形态名与 minigis.catalog.maps 的 LAYER_FORMS / CATALOG_FORMS 同名。
# CLI 不 import 那个包：它是 HTTP 客户端，不该为了三个字符串把 rasterio 拖进来。
LAYER_FORMS = ("float", "showcase")
CATALOG_FORMS = ("sidebar", "dock", "showcase")


def _layers_arg(values: list[str] | None, *, opacity: float, hidden: bool) -> list[dict[str, Any]]:
    """一层一条，也能一格塞好几条：`--layer a,b:0.5,c:hidden`。

    `:0.5` 是这一层的不透明度（0–1），`:hidden` 是加进去但先不显示；没写的沿用
    `--opacity` / `--hidden`。一把过和逐层点名都走这一条路，不另设一套语法。
    """
    out: list[dict[str, Any]] = []
    for chunk in values or []:
        for piece in chunk.split(","):
            raw = piece.strip()
            if not raw:
                continue
            sid, _, tail = raw.partition(":")
            sid, tail = sid.strip(), tail.strip().lower()
            if not sid:
                raise CliError(USAGE, f"--layer 缺服务 id：{raw}", "看服务：`mgis ls`")
            entry: dict[str, Any] = {"service": sid, "visible": not hidden, "opacity": opacity}
            if tail == "hidden":
                entry["visible"] = False
            elif tail:
                try:
                    entry["opacity"] = float(tail)
                except ValueError as exc:
                    raise CliError(USAGE, f"--layer 的透明度不是数：{raw}",
                                   "写法：`sid`、`sid:0.5`、`sid:hidden`") from exc
            out.append(entry)
    return out


def _view_arg(text: str) -> dict[str, Any]:
    """`纬度,经度,层级`——与 Leaflet 的 [lat, lng] 同序，也就是文档里那份 view。"""
    parts = [piece.strip() for piece in text.split(",")]
    if len(parts) != 3:
        raise CliError(USAGE, f"--view 要 `纬度,经度,层级`：{text}", "例：--view 34.8,113.9,7")
    try:
        lat, lng, zoom = float(parts[0]), float(parts[1]), int(float(parts[2]))
    except ValueError as exc:
        raise CliError(USAGE, f"--view 里有非数字：{text}", "例：--view 34.8,113.9,7") from exc
    return {"center": [lat, lng], "zoom": zoom}


def _layout_arg(text: str) -> dict[str, str]:
    """`图层形态` 或 `图层形态,目录形态`：观看者看到的就是这一版排法。"""
    parts = [piece.strip().lower() for piece in text.split(",") if piece.strip()]
    if not 1 <= len(parts) <= 2:
        raise CliError(USAGE, f"--layout 要 `图层形态[,目录形态]`：{text}",
                       "图层 float|showcase；目录 sidebar|dock|showcase")
    if parts[0] not in LAYER_FORMS:
        raise CliError(USAGE, f"没有这个图层形态：{parts[0]}", "可用：" + " / ".join(LAYER_FORMS))
    out = {"layers": parts[0]}
    if len(parts) == 2:
        if parts[1] not in CATALOG_FORMS:
            raise CliError(USAGE, f"没有这个目录形态：{parts[1]}",
                           "可用：" + " / ".join(CATALOG_FORMS))
        out["catalog"] = parts[1]
    return out


def _chart_arg(values: list[str] | None) -> list[dict[str, Any]]:
    """一张图：内联 JSON 或 `@图.json`，字段与 /api/maps 的 charts[] 一模一样。

    CLI 不发明第二套画法语法——就是面板上那一份 `{service, spec, slot}`。
    一次给八张就别挤成八行参数：`@charts.json` 里放一个数组。
    """
    out: list[dict[str, Any]] = []
    for text in values or []:
        raw = text.strip()
        if raw.startswith("@"):
            path = Path(raw[1:])
            try:
                raw = path.read_text(encoding="utf-8")
            except OSError as exc:
                raise CliError(USAGE, f"读不了图表文件 {path}：{exc}") from exc
        try:
            data = json.loads(raw)
        except json.JSONDecodeError as exc:
            raise CliError(USAGE, f"--chart 不是合法 JSON：{exc}",
                           '内联：--chart \'{"service": "…", "spec": {"by": "城市"}}\'，或 @文件.json') from exc
        for item in (data if isinstance(data, list) else [data]):
            if not isinstance(item, dict):
                raise CliError(USAGE, "--chart 里每张图要是对象（service + spec）")
            out.append(item)
    return out


def cmd_map(args: argparse.Namespace) -> int:
    base = base_url(args)
    action = args.action

    if action == "new":
        doc = call("POST", "/api/maps", {"name": args.name or "未命名地图"}, base=base)
        remember(map=doc["id"])
        return emit(args, doc, lambda: f"✓ 建图 {doc['id']}「{doc['name']}」（现在是当前图）")

    if action == "create":
        body: dict[str, Any] = {
            "name": args.name or "未命名地图",
            "layers": _layers_arg(args.layer, opacity=args.opacity, hidden=args.hidden),
        }
        if args.view:
            body["view"] = _view_arg(args.view)
        if args.basemap is not None:
            base_id = args.basemap.strip()
            body["basemap"] = None if base_id.lower() in ("", "none", "无") else base_id
        charts = _chart_arg(args.chart)
        if charts:
            body["charts"] = charts
        if args.layout:
            body["layout"] = _layout_arg(args.layout)
        doc = call("POST", "/api/maps", body, base=base)
        remember(map=doc["id"])
        return emit(args, doc, lambda: "\n".join([
            f"✓ 建图 {doc['id']}「{doc['name']}」"
            f" · {len(doc['layers'])} 层 · {len(doc.get('charts') or [])} 图"
            f" · 底图 {doc.get('basemap') or '无'}（现在是当前图）",
            "  挂出去：`mgis share`",
        ]))

    if action == "use":
        if not args.service:
            raise CliError(USAGE, "use 要给地图 id", "先 `mgis map show` 看有哪些，或 `mgis map new`")
        doc = call("GET", f"/api/maps/{urllib.parse.quote(args.service[0])}", base=base)
        remember(map=doc["id"])
        return emit(args, doc, lambda: f"✓ 当前图 → {doc['id']}「{doc['name']}」")

    mid = current_map(args, base)

    if action == "show":
        doc = call("GET", f"/api/maps/{urllib.parse.quote(mid)}", base=base)

        def human() -> str:
            shares = doc.get("shares") or []
            meta = (f"{doc['id']}「{doc['name']}」  中心 {doc['view']['center']} z{doc['view']['zoom']}"
                    f"  底图 {doc.get('basemap') or '无'}"
                    f"  分享 {', '.join(shares) or '（未挂出）'}")
            rows = [[index, item["service"], "是" if item["visible"] else "否",
                     f"{round(item['opacity'] * 100)}%"] for index, item in enumerate(doc["layers"])]
            body = table(["#", "服务", "显示", "透明度"], rows) if rows else "（空图）"
            return meta + "\n\n" + body

        return emit(args, doc, human)

    if action == "add":
        if not args.service:
            raise CliError(USAGE, "add 要给服务 id", "看服务：`mgis ls`；发布：`mgis publish -f <文件>`")
        doc = call("GET", f"/api/maps/{urllib.parse.quote(mid)}", base=base)
        layers = list(doc["layers"])
        for sid in args.service:
            entry = {"service": sid, "visible": not args.hidden, "opacity": args.opacity}
            layers = [item for item in layers if item["service"] != sid] + [entry]
        changed = call("PATCH", f"/api/maps/{urllib.parse.quote(mid)}", {"layers": layers}, base=base)
        return emit(args, changed, lambda: f"✓ 图 {mid} 现有 {len(changed['layers'])} 层"
                                           f"（最后加的是 {', '.join(args.service)}，在最上面）")

    if action == "rm":
        doc = call("GET", f"/api/maps/{urllib.parse.quote(mid)}", base=base)
        keep = [item for item in doc["layers"] if item["service"] not in set(args.service)]
        changed = call("PATCH", f"/api/maps/{urllib.parse.quote(mid)}", {"layers": keep}, base=base)
        dropped = len(doc["layers"]) - len(changed["layers"])
        return emit(args, changed, lambda: f"✓ 移出 {dropped} 层，剩 {len(changed['layers'])} 层")

    raise CliError(USAGE, f"不认识的 map 动作：{action}", "可用：new · create · use · add · rm · show")


def cmd_share(args: argparse.Namespace) -> int:
    base = base_url(args)
    mid = current_map(args, base)
    result = call("POST", f"/api/maps/{urllib.parse.quote(mid)}/share", {}, base=base)
    url = result["url"]
    if args.public:
        url = args.public.rstrip("/") + "/s/" + result["token"]
    data = {**result, "url": url}
    return emit(args, data, lambda: "\n".join([
        f"✓ 已挂出：{url}",
        "  （这一版已拍成快照，之后工作区再改也不动它；重跑一次 = 按当前这版重拍）",
        f"  撤销：`mgis unshare --token {result['token']}`",
    ]))


def cmd_unshare(args: argparse.Namespace) -> int:
    """撤分享：删的是那条 token，快照住在里面，一起没。

    `--token` 直接指一条；不给就从当前图上找——一张图最多一条，多于一条让用户挑，
    不替他猜（撤错的那一条没法撤销撤销）。
    """
    base = base_url(args)
    token = (args.token or "").strip()
    if not token:
        mid = current_map(args, base)
        doc = call("GET", f"/api/maps/{urllib.parse.quote(mid)}", base=base)
        tokens = doc.get("shares") or []
        if not tokens:
            raise CliError(REJECTED, f"图 {mid} 没挂出去（没有分享链接）",
                           "挂出去：`mgis share`")
        if len(tokens) > 1:
            raise CliError(USAGE, f"图 {mid} 有 {len(tokens)} 条分享链接",
                           "用 --token 指定撤哪条，先 `mgis map show` 看")
        token = tokens[0]
    gone = call("DELETE", f"/api/shares/{urllib.parse.quote(token)}", base=base)
    return emit(args, gone, lambda: "\n".join([
        f"✓ 已撤销 {token}（链接立刻失效，那份快照也删了）",
        f"  图 {gone.get('map_id', '?')} 本身还在工作区，要再挂一条：`mgis share`",
    ]))


def cmd_unpublish(args: argparse.Namespace) -> int:
    """把服务从注册表里摘掉（`publish` 的反面）。

    只动服务，不动数据：文件还在盘上，`.minigis` 里那条登记没了。图里引用过它的层
    会变成"真源不在"，所以先把图打开看一眼再删——这里不替你检查引用，只在售后提示。
    """
    base = base_url(args)
    ids = [str(item).strip() for item in (args.service or []) if str(item).strip()]
    if not ids and args.stale:
        services = call("GET", "/api/services", base=base).get("services", [])
        ids = [item["id"] for item in services if item.get("stale")]
        if not ids:
            return emit(args, {"deleted": [], "missing": []}, lambda: "没有失效的服务（真源都还在）")
    if not ids:
        raise CliError(USAGE, "要给服务 id", "看服务：`mgis ls`；也可以 `--stale` 一次清掉失效的")
    done, missing = [], []
    for sid in ids:
        try:
            call("DELETE", f"/api/services/{urllib.parse.quote(sid)}", base=base)
        except CliError as err:
            if err.status == 404:
                missing.append(sid)
                continue
            raise
        done.append(sid)
    data = {"deleted": done, "missing": missing}
    return emit(args, data, lambda: "\n".join(
        [f"✓ 删掉 {len(done)} 个服务：{', '.join(done)}" if done else "（没删到任何服务）"]
        + ([f"  跳过 {len(missing)} 个（本来就没有）：{', '.join(missing)}"] if missing else [])
        + ["  数据文件没动；引用过它的图层会显示“真源不在”。"]))


def cmd_tool(args: argparse.Namespace) -> int:
    base = base_url(args)
    try:
        form = json.loads(args.params) if args.params else {}
    except json.JSONDecodeError as exc:
        raise CliError(USAGE, f"-p 不是合法 JSON：{exc}") from exc
    if not isinstance(form, dict):
        raise CliError(USAGE, "-p 要给一个 JSON 对象", HINT_CAPS)

    checked = call("POST", f"/api/tools/{urllib.parse.quote(args.tool)}/check", form,
                   base=base, timeout=120)
    if not checked.get("ok"):
        lines = [f"✗ {args.tool} 的参数不满足："]
        lines += [f"  {item['field']}: {item['message']}" for item in checked.get("errors", [])]
        print("\n".join(lines), file=sys.stderr if not args.json else sys.stdout)
        if args.json:
            print(json.dumps({"ok": False, "code": USAGE, "message": "参数校验未通过",
                              "issues": checked}, ensure_ascii=False, indent=2))
        return USAGE

    started = call("POST", f"/api/tools/{urllib.parse.quote(args.tool)}/run", form,
                   base=base, timeout=60).get("job", {})
    job_id = started.get("id")
    if args.no_wait:
        return emit(args, started, lambda: f"… 作业 {job_id} 已提交（--no-wait，不在这里等）")

    deadline = time.time() + args.timeout
    job = started
    last = ""
    while time.time() < deadline:
        job = call("GET", f"/api/tools/jobs/{urllib.parse.quote(job_id)}", base=base).get("job", job)
        if job.get("state") in ("done", "error"):
            break
        line = f"{job.get('step', '')} {job.get('percent', 0)}%"
        if line != last and not args.json:
            sys.stderr.write(f"\r  {line}   ")
            sys.stderr.flush()
            last = line
        time.sleep(0.8)

    if not args.json:
        sys.stderr.write("\r" + " " * 40 + "\r")
    if job.get("state") != "done":
        message = job.get("error") or f"作业 {job_id} 在 {args.timeout}s 内没跑完"
        raise CliError(REJECTED, message, "再看一眼：`mgis tool` 随时可重跑；(--timeout 可放宽)")
    return emit(args, job, lambda: "✓ " + json.dumps(job.get("result"), ensure_ascii=False)[:400])


def cmd_serve(args: argparse.Namespace) -> int:
    script = HERE / "run" / "ctl.ps1"
    if not script.is_file():
        raise CliError(UNREACHABLE, f"找不到启停脚本：{script}", "这大概是另一个版本的仓库")
    if os.name != "nt":
        raise CliError(USAGE, "启停脚本是 PowerShell 的，Windows 之外请自己起 uvicorn",
                       "gisserver: `python -m minigis.services.gisserver`")
    command = ["pwsh", "-NoProfile", "-ExecutionPolicy", "Bypass", "-File", str(script),
               args.action, args.target]
    done = subprocess.run(command, capture_output=True, text=True, encoding="utf-8",
                          errors="replace", check=False)
    text = (done.stdout or "") + (done.stderr or "")
    if done.returncode != 0:
        raise CliError(REJECTED, f"ctl.ps1 {args.action} 失败：{text.strip()[-600:]}")
    return emit(args, {"action": args.action, "target": args.target, "output": text.strip()},
                lambda: text.strip() or f"✓ {args.action} {args.target}")


# ------------------------------------------------------------------ 装配


def build() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="mgis", description="minigis 的命令行：发布、建图、分享、跑工具。")
    parser.add_argument("--base", help="gisserver 地址（默认 http://127.0.0.1:8001）")
    parser.add_argument("--json", action="store_true", help="输出机读 JSON（成功/失败同形）")
    sub = parser.add_subparsers(dest="verb", required=True)

    def add(name: str, func: Callable[[argparse.Namespace], int], help_text: str,
            **kwargs: Any) -> argparse.ArgumentParser:
        item = sub.add_parser(name, help=help_text, **kwargs)
        item.set_defaults(run=func)
        # 全局开关在动词前后都得能用：`mgis --json ls` 和 `mgis ls --json` 是同一件事。
        # SUPPRESS = 没给就别往 namespace 里写，父级那份不会被空值盖掉。
        item.add_argument("--base", default=argparse.SUPPRESS, help=argparse.SUPPRESS)
        item.add_argument("--json", action="store_true", default=argparse.SUPPRESS,
                          help=argparse.SUPPRESS)
        return item

    add("status", cmd_status, "两个端口、健康、服务/地图/工具数")
    add("caps", cmd_caps, "能力清单：工具与字段、已挂目录")

    item = add("ls", cmd_ls, "服务列表")
    item.add_argument("-a", "--all", action="store_true", help="（保留）")

    item = add("publish", cmd_publish, "把文件发布成服务（多个或 --mosaic 走镶嵌）")
    item.add_argument("-f", "--file", action="append", required=True, metavar="PATH",
                      help="文件路径，可给多次")
    item.add_argument("-n", "--name", help="服务名（同名自动挂 v1，不覆盖）")
    item.add_argument("-r", "--render", metavar="JSON文件", help="渲染参数（JSON 文件）")
    item.add_argument("--mosaic", action="store_true", help="当镶嵌处理（多块 COG → .mosjson）")
    item.add_argument("--overwrite", action="store_true", help="覆盖同名产物")

    item = add("info", cmd_info, "看一个文件的属性（栅格/矢量自动认）")
    item.add_argument("-f", "--file", nargs=1, required=True, metavar="PATH")
    item.add_argument("-e", "--expression", help="栅格：按一条公式看结果（如 (b4-b3)/(b4+b3)）")

    item = add("unpublish", cmd_unpublish, "删服务（摘掉登记，不动文件）")
    item.add_argument("service", nargs="*", help="服务 id，可给多个")
    item.add_argument("--stale", action="store_true", help="一次删掉所有失效的（真源不在了）")

    item = add("map", cmd_map, "建图 / 一次成型 / 切图 / 加层 / 移层 / 看图")
    item.add_argument("action", choices=["new", "create", "use", "add", "rm", "show"])
    item.add_argument("service", nargs="*", help="add/rm 用：服务 id；use 用：地图 id")
    item.add_argument("-n", "--name", help="new/create 用：地图名")
    item.add_argument("--map", help="操作哪张图（默认上次用的那张）")
    item.add_argument("--opacity", type=float, default=1.0, help="add/create 用：0–1，默认 1")
    item.add_argument("--hidden", action="store_true", help="add/create 用：加进去但先不显示")
    item.add_argument("--layer", action="append", metavar="SID[:透明度|:hidden]",
                      help="create 用：一层一条，可逗号连写（a,b:0.5,c:hidden）")
    item.add_argument("--view", metavar="纬度,经度,层级", help="create 用：相机，如 34.8,113.9,7")
    item.add_argument("--basemap", metavar="ID", help="create 用：底图 id，none = 无底图")
    item.add_argument("--chart", action="append", metavar="JSON|@文件",
                      help="create 用：一张图（对象或数组），可给多次")
    item.add_argument("--layout", metavar="图层形态[,目录形态]",
                      help="create 用：float|showcase[,sidebar|dock|showcase]")

    item = add("share", cmd_share, "把当前图挂成只读链接（顺带拍一份快照）")
    item.add_argument("--map", help="哪张图（默认上次用的那张）")
    item.add_argument("--public", metavar="URL", help="对外地址（反代/端口映射时用）")

    item = add("unshare", cmd_unshare, "撤销分享链接（连带删掉那份快照）")
    item.add_argument("--map", help="哪张图（默认上次用的那张）")
    item.add_argument("--token", help="撤哪条链接（不给就从当前图上找）")

    item = add("tool", cmd_tool, "跑一个工具（cog / mosaic / expression）")
    item.add_argument("tool", help="工具 id，见 `mgis caps`")
    item.add_argument("-p", "--params", metavar="JSON", help="入参与面板字段完全一致")
    item.add_argument("--no-wait", action="store_true", help="只提交，不在这里等结果")
    item.add_argument("--timeout", type=float, default=600.0, help="等多久（秒），默认 600")

    item = add("serve", cmd_serve, "启停本地服务（包 run/ctl.ps1）")
    item.add_argument("action", choices=["start", "stop", "restart", "status", "logs"])
    item.add_argument("target", nargs="?", default="all", choices=["all", "tiles", "gis"])

    return parser


def main(argv: list[str] | None = None) -> int:
    args = build().parse_args(argv)
    try:
        return int(args.run(args))
    except CliError as err:
        return fail(args, err)
    except KeyboardInterrupt:
        return REJECTED
