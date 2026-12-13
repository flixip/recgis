"""镶嵌：一组 COG -> 一份 .mosjson（按 quadkey 的虚拟栅格）。

它和"转 COG"的差别在于 **产物不是像素**：.mosjson 只记"哪个瓦片该找哪几个文件"，
所以校验的重点全在"这堆文件能不能被当成同一张大图"：

  · 至少两块；都在同一个文件夹（索引就写在那儿）；
  · 每块都是 COG（不是 COG 的话，按范围读会整块传输，拼起来比逐个发布还慢）；
  · 波段数、坐标系一致（不一致的会被 GDAL 跳过，与其事后少一块不如现在拦）；
  · dtype 不一致、分辨率不一致、范围重叠 —— 不拦，但要黄字说清楚会发生什么
    （GDAL 会统一到较高精度；分辨率不同接缝会糊；重叠区后面压前面）。

"是不是 COG"在这里是 error 而不是警告：镶嵌吃不下非 COG，这不是偏好问题。
真正"已经是 COG"的提醒落在转 COG 那个工具上。
"""
from __future__ import annotations

from dataclasses import dataclass, field
from pathlib import Path

from minigis.catalog import mosaic as index
from minigis.catalog import cog as cog_io
from minigis.core.rasterslv import detect

from minigis.tools.base import Check, Params, Tool, _flag, _number, _picks, _text

# 源太多时索引会很大（每块几十个键），这一段只提醒，不拦
SOURCE_SOFT_CAP = 200
# 分辨率相差超过这个比例就提醒接缝会糊
RES_TOLERANCE = 0.01


@dataclass
class MosaicParams(Params):
    paths: list[str] = field(default_factory=list)
    dest: str = ""
    name: str = ""
    maxzoom: int = index.MAXZOOM
    overwrite: bool = False

    @classmethod
    def from_form(cls, form):
        form = form if isinstance(form, dict) else {}
        return cls(
            paths=_picks(form, "paths"),
            dest=_text(form, "dest"),
            name=_text(form, "name"),
            maxzoom=_number(form, "maxzoom", index.MAXZOOM),
            overwrite=_flag(form, "overwrite"),
        )

    def sources(self) -> list[Path]:
        seen: list[Path] = []
        for item in self.paths:
            path = Path(item).expanduser()
            if path not in seen:
                seen.append(path)
        return seen

    def target(self) -> Path | None:
        sources = self.sources()
        if not sources:
            return None
        if self.dest:
            return Path(self.dest).expanduser()
        first = sources[0].parent
        return first / f"{first.name or 'mosaic'}.mosjson"

    def validate(self) -> Check:
        check = Check()
        sources = self.sources()
        if len(sources) < index.MIN_SOURCES:
            check.fail("paths", f"至少两块 COG 才拼得起来，现在 {len(sources)} 块")
            return check
        if len(sources) != len(self.paths):
            check.warn("paths", "清单里有重复的源，已经按第一次出现的位置去重")

        missing = [path.name for path in sources if not path.exists()]
        if missing:
            check.fail("paths", f"文件不存在：{', '.join(missing)}")
            return check

        metas, bands, crs, dtypes, res = {}, {}, {}, {}, {}
        for path in sources:
            try:
                meta = detect(path)
            except Exception as exc:                   # noqa: BLE001
                check.fail("paths", f"{path.name} 打不开：{exc}")
                continue
            state = cog_io.check(path)
            metas[path] = (meta, state)
            bands[path.name] = state.bands
            crs[path.name] = meta.crs_string or str(meta.crs)
            dtypes[path.name] = meta.dtypes[0] if meta.dtypes else "?"
            res[path.name] = meta.get_pixel_size()[0]

        not_cog = [path.name for path in sources
                   if path in metas and not metas[path][1].is_cog]
        if not_cog:
            check.fail("paths", "还不是 COG：" + "、".join(not_cog[:4])
                       + ("…" if len(not_cog) > 4 else "")
                       + "；先用「转 COG」把它们重排一遍（镶嵌只按范围读 COG）")

        folders = {path.parent for path in sources}
        if len(folders) > 1:
            check.fail("paths", "源要在同一个文件夹里：索引写在那儿，跨目录拼不出来（"
                       + " / ".join(sorted(folder.name or folder.drive for folder in folders)) + "）")

        if len(set(bands.values())) > 1:
            pairs = "、".join(f"{name}×{count}" for name, count in sorted(bands.items()))
            check.fail("paths", f"波段数不一致：{pairs}；拼一张虚拟栅格先统一波段")
        if len(set(crs.values())) > 1:
            pairs = "、".join(f"{name}:{code}" for name, code in sorted(crs.items()))
            check.fail("paths", f"坐标系不一致：{pairs}；先重投影到同一个 CRS")
        if len(set(dtypes.values())) > 1:
            pairs = "、".join(f"{name}:{code}" for name, code in sorted(dtypes.items()))
            check.warn("paths", f"dtype 不一致（{pairs}）：会按较高精度统一，内存也按那个算")
        if len(set(round(value, 6) for value in res.values())) > 1:
            low, high = min(res.values()), max(res.values())
            if high > low * (1 + RES_TOLERANCE):
                check.warn("paths", f"分辨率不一致（{low:.3g}–{high:.3g} 米/像素）："
                                    "取瓦片按各自分辨率读，接缝处会糊")

        overlap = _overlaps(metas)
        if overlap:
            check.warn("paths", f"{overlap} 对源有重叠：后加入的会盖住先加入的")

        target = self.target()
        if target is not None:
            if target.suffix.lower() != ".mosjson":
                check.fail("dest", "产物要写成 .mosjson")
            elif target.exists() and not self.overwrite:
                check.fail("overwrite", f"{target.name} 已存在：勾上「覆盖」才会重做")
            elif not target.parent.exists():
                check.warn("dest", f"目录还不存在：{target.parent.as_posix()}，执行时会新建")
            check.detail["target"] = target.as_posix()
        if self.name and not self.name.strip():
            check.fail("name", "服务名是空的：留空就用索引文件名")

        if len(sources) > SOURCE_SOFT_CAP:
            check.warn("paths", f"{len(sources)} 块源：索引文件会比较大（每块都要登记 quadkey）")
        check.detail.update({"count": len(sources), "bands": bands, "crs": crs,
                             "overlap_pairs": overlap})
        return check


def _overlaps(metas: dict) -> int:
    """有几对源在空间上重叠（同一 CRS 下比矩形；跨 CRS 已经在上面拦掉了）。"""
    items = [(path, meta.bounds) for path, (meta, _state) in metas.items()]
    pairs = 0
    for i, (_a, box_a) in enumerate(items):
        for _b, box_b in items[i + 1:]:
            if (min(box_a[2], box_b[2]) > max(box_a[0], box_b[0])
                    and min(box_a[3], box_b[3]) > max(box_a[1], box_b[1])):
                pairs += 1
    return pairs


class MosaicTool(Tool):
    id = "mosaic"
    title = "镶嵌"
    brief = "多块 COG 拼一张虚拟栅格：产出 .mosjson 索引，取瓦片时只读相交的那几块。"
    params = MosaicParams

    def run(self, params: MosaicParams, report) -> dict:
        check = params.validate()
        if not check.ok:
            raise ValueError(check.errors[0].message)

        report("校验源", 6)
        target = params.target()
        assert target is not None

        report("建 quadkey 索引", 25)
        made = index.build([str(path) for path in params.sources()],
                           dest=str(target), maxzoom=params.maxzoom,
                           overwrite=params.overwrite)
        report("写索引", 92)
        return {
            "mosaic": made.to_dict(),
            "path": made.path.as_posix(),
            "name": params.name or made.path.stem,
            "count": len(made.sources),
            "tiles": made.tiles,
            "minzoom": made.minzoom,
            "maxzoom": made.maxzoom,
            "bounds": list(made.bounds) if made.bounds else None,
        }


__all__ = ['MosaicParams', 'MosaicTool', 'SOURCE_SOFT_CAP']
