'''渲染口径的前端形状：图例内容、色带清单、色标采样。

不是 HTTP 路由的事——这里的每一份 dict 都在回答"这份渲染怎么讲给人看"，
所以换渲染引擎（titiler → 自研出图）时这些形状要跟着变，归 render 层。
gisserver 只负责把参数校验后调过来。

三条同源纪律：
  · 图例的条目颜色必须来自 `unique_rgb`，不许和瓦片各算一套；
  · 文件自带色板只报"抽样里真出现的值"，不摊开 256 个槽位；
  · 色带只给名字，颜色在这里解析成色标——前端不另抄一份色带表。
'''
from __future__ import annotations

from typing import Any

from minigis.render.errors import GeoError
from minigis.render.legend import legend_kind
from minigis.render.spec import MAX_UNIQUE, RenderSpec, unique_rgb

# ============================================================ 文件自带色板 -> 条目

def palette_entries(path: str) -> list[dict[str, Any]]:
    '''文件自带色板 -> 图例条目：只报"图上真出现的值"，最多 32 条。

    色板表本身永远是 256 项（rasterio 会补齐），直接摊开会把没用的槽位也画出来；
    所以按抽样里实际出现的值给。抽样会漏极稀疏的类别，图例按"看到的"给，
    不按"理论上有的"给。像元取自 `snapshot()`，和属性面板是同一份抽样。
    '''
    from minigis.catalog.info import snapshot
    from minigis.core.rasterslv import detect

    meta = detect(path)
    if not meta.palette:
        return []
    snap = snapshot(path)
    table = snap.palette()             # {值: '#rrggbb'}，全透明槽位已经跳过
    if not table:
        return []
    try:
        used = {int(value) for value in snap.valid(1)}
    except (OSError, ValueError):
        used = set(table)

    entries: list[dict[str, Any]] = []
    for value in sorted(used):
        color = table.get(value)
        if color is None:
            continue
        entries.append({"value": value, "color": color})
        if len(entries) >= 32:
            break
    return entries


# ============================================================ 唯一值 + 色带 -> 条目

def ramp_entries(path: str, ramp: str | None) -> list[dict[str, Any]]:
    '''唯一值 + 按色带上色 -> 图例条目，颜色从 `unique_rgb` 来。

    瓦片着色走的就是这条规则（见 UniqueRender.to_titiler）：图例要是不从同一处取色，
    就成了"图上按 tab20、图例按默认十色"两套事实。宁可这里多算一遍，
    也不要让两边各写一份取色规则。
    '''
    if not ramp:
        return []
    from minigis.catalog.info import snapshot

    snap = snapshot(path)
    values = [int(value) for value in snap.valid(1)]
    if not values:
        return []
    seen = sorted(set(values))
    if len(seen) > MAX_UNIQUE:
        return []                       # 值多到不能逐条列，交给连续档去画
    try:
        rgb = unique_rgb(seen, ramp)
    except GeoError:
        return []                       # 色带名不认识：图例空着，瓦片那边会自己报错
    return [{"value": value, "color": f"#{rgb[value][0]:02x}{rgb[value][1]:02x}{rgb[value][2]:02x}"}
            for value in seen[:32]]


# ============================================================ 色带 -> 色标

def ramp_colors(name: str | None, steps: int = 5) -> list[str]:
    '''把色带名解析成几个色标：图例画的是渐变条，前端不该自己维护一份色带表。

    `colormap` 只是一个名字（viridis/gray/…），颜色在 rio-tiler 的表里；这里按等距
    抽几档带下去，前端用它画图例和预览，和瓦片真正上色的是同一张表。
    '''
    if not name:
        return []
    try:
        from rio_tiler.colormap import cmap
    except ImportError:
        return []
    try:
        table = cmap.get(name)
    except Exception:      # 名字不认识时 rio-tiler 抛的是 InvalidColorMapName，不是 KeyError
        return []
    if not table:
        return []
    keys = sorted(table)
    if len(keys) == 1:
        picks = keys * steps
    else:
        picks = [keys[round(index * (len(keys) - 1) / (steps - 1))] for index in range(steps)]
    return [f"#{rgba[0]:02x}{rgba[1]:02x}{rgba[2]:02x}" for rgba in (table[k] for k in picks)]


def ramp_list(steps: int = 8) -> list[dict[str, Any]]:
    '''全部色带 + 几个色标：前端列下拉时要画色条，不能让前端另抄一份色带表。'''
    try:
        from rio_tiler.colormap import cmap
    except ImportError:
        return []
    ramps = []
    for name in sorted(cmap.list()):
        colors = ramp_colors(name, steps)
        if colors:
            ramps.append({"name": name, "colors": colors})
    return ramps


# ============================================================ 图例内容

def legend_payload(spec: RenderSpec, path: str) -> dict[str, Any]:
    '''一份 RenderSpec -> 图例要的全部材料（形态 + 色带/条目/别名）。

    形态由 `legend_kind` 决定（渲染形态的唯一真相）；条目颜色按上面的同源纪律取。
    '''
    try:
        kind = legend_kind(spec)
    except GeoError:
        return {"kind": "none"}
    cfg = spec.to_config()
    keep = ("colormap", "colors", "labels", "breaks", "palette", "rescale")
    legend = {"kind": kind, **{k: cfg[k] for k in keep if k in cfg}}
    if kind == "ramp" and "colors" not in cfg:
        # 连续色带只存了名字（viridis…）：把颜色解析出来带下去，图例和预览才画得对
        colors = ramp_colors(cfg.get("colormap"))
        if colors:
            legend["colors"] = colors
    if kind == "entries" and isinstance(cfg.get("colors"), dict):
        # 逐值指定：config 里是 {值: 色}，图例要的是按值排好的数组——
        # 让前端只认 entries 一种形状，别让它自己去拆 colors。
        pairs: list[tuple[int, str]] = []
        for key, color in (cfg["colors"] or {}).items():
            try:
                pairs.append((int(key), str(color)))
            except (TypeError, ValueError):
                continue
        if pairs:
            legend["entries"] = [{"value": value, "color": color}
                                 for value, color in sorted(pairs)]
    if kind == "entries" and "colors" not in cfg:
        if cfg.get("use_file_palette"):
            # 色板在文件里：图例得从元数据导出，前端不许自己去读 tif
            entries = palette_entries(path)
        else:
            # 唯一值 + 按色带上色：条目颜色和瓦片一样从 unique_rgb 来
            entries = ramp_entries(path, cfg.get("colormap"))
        if entries:
            legend["entries"] = entries
    if legend.get("entries"):
        # 起了名的才带 label 这个键（DTO 向后兼容：没别名时形状和以前一模一样）。
        # 值 -> 名字跟着渲染一起下来，前端不用再拿 labels 字典去对键。
        aliases = cfg.get("labels") if isinstance(cfg.get("labels"), dict) else {}
        legend["entries"] = [
            {**entry, **({"label": str(aliases[str(entry["value"])])}
                         if aliases.get(str(entry["value"])) else {})}
            for entry in legend["entries"]
        ]
    return legend


__all__ = [
    'legend_payload',
    'palette_entries',
    'ramp_colors',
    'ramp_entries',
    'ramp_list',
]
