"""DEM 转地形：单波段 EPSG:4326 DEM → 自包含 `.mgterrain` 地形文件。

和另外三个算子共用同一套工具契约：check 决定按钮灰不灰（不是 DEM / 非经纬度 /
多波段当场红字），run 在工人线程里写地形文件并按阶段报进度；发布成 terrain 服务
仍交给上层（前端拿到产物路径再走通用 `/api/services` 发布），工具层不认识服务层。

像元数超过 5000 万不拦，只给黄字：整幅转换会把整张 DEM 读成 float32 再压缩，
大范围数据会吃数 GB 内存、耗时较久，提醒先拿小范围 DEM 试。
"""
from __future__ import annotations

from dataclasses import dataclass
from pathlib import Path

from minigis import terrain
from minigis.tools.base import Check, Params, Tool, _text

# 超过这个像元数给黄字提醒（不阻断）：整幅读入 + 压缩的内存/耗时都会明显上来
LARGE_PIXELS = 50_000_000


@dataclass
class TerrainParams(Params):
    path: str = ""
    name: str = ""

    @classmethod
    def from_form(cls, form):
        form = form if isinstance(form, dict) else {}
        return cls(path=_text(form, "path"), name=_text(form, "name"))

    def validate(self) -> Check:
        check = Check()
        if not self.path:
            check.fail("path", "先选一份 DEM 栅格：可以从侧栏目录里挑，也可以直接写路径")
            return check

        source = Path(self.path).expanduser()
        if not source.exists():
            check.fail("path", f"文件不存在：{source.as_posix()}")
            return check
        try:
            meta = terrain.probe_dem(source)
        except terrain.TerrainError as exc:
            check.fail("path", str(exc))
            return check

        detail = meta.to_dict()
        pixels = meta.width * meta.height
        detail["pixels"] = pixels
        check.detail.update(detail)
        if pixels > LARGE_PIXELS:
            check.warn(
                "path",
                f"这份 DEM 约 {pixels / 1e8:.2f} 亿像元，整幅转换会占用数 GB 内存、耗时较久；"
                "建议先用小范围 DEM 试",
            )
        return check


class TerrainTool(Tool):
    id = "terrain"
    title = "DEM 转地形"
    brief = "单波段 EPSG:4326 DEM 转成自包含 .mgterrain 地形文件；产物另写一份，不动源，也不自动入图。"
    params = TerrainParams

    def run(self, params: TerrainParams, report) -> dict:
        check = params.validate()
        if not check.ok:
            raise ValueError(check.errors[0].message)

        source = Path(params.path).expanduser().resolve()
        base_name = params.name.strip() or f"{source.stem} 地形"
        folder = terrain.output_dir()
        target = terrain.output_path(folder, base_name)

        report("读取 DEM", 10)
        meta = terrain.convert_dem(source, target)
        report("写入地形文件", 96)

        return {
            "source": source.as_posix(),
            "target": target.as_posix(),
            "dir": target.parent.as_posix(),
            "file": target.name,
            "name": base_name[:120],
            "size": target.stat().st_size,
            **meta.to_dict(),
        }