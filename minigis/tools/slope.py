"""坡度：单波段 DEM → 独立坡度 GeoTIFF（度），并把默认色带配置一起交出去。

和 Cog 工具同一套三段表单：
- 输入 DEM：校验它是不是单波段、带坐标系、北朝上、有有效高程；
- 输出：目录缺省跟源走，文件名缺省 `<stem>_slope.tif`；同名文件在且没勾覆盖就拦；
- 服务：工具只写 TIF 并给一份渲染建议（turbo 连续色带、0:p98），发布与否仍由
  前端那一下走通用 `/api/services`，工具层不认识服务层。
"""
from __future__ import annotations

from dataclasses import dataclass
from pathlib import Path

from minigis import render, slope
from minigis.tools.base import Check, Params, Tool, _flag, _text


@dataclass
class SlopeParams(Params):
    path: str = ""
    dest_dir: str = ""
    filename: str = ""
    name: str = ""
    overwrite: bool = False

    @classmethod
    def from_form(cls, form):
        form = form if isinstance(form, dict) else {}
        return cls(
            path=_text(form, "path"),
            dest_dir=_text(form, "dest_dir"),
            filename=_text(form, "filename"),
            name=_text(form, "name"),
            overwrite=_flag(form, "overwrite"),
        )

    def source_path(self) -> Path:
        return Path(self.path).expanduser() if self.path else Path()

    def target(self) -> Path | None:
        source = self.source_path()
        if not source.name:
            return None
        folder = Path(self.dest_dir).expanduser() if self.dest_dir else source.parent
        name = self.filename or f"{source.stem}_slope.tif"
        return folder / name

    def service_name(self) -> str:
        return self.name.strip() or f"{self.source_path().stem} 坡度"

    def validate(self) -> Check:
        check = Check()
        source = self.source_path()
        if not self.path:
            check.fail("path", "先选一份 DEM 栅格：可以从侧栏目录里挑，也可以直接写路径")
        elif not source.exists():
            check.fail("path", f"文件不存在：{source.as_posix()}")
        else:
            try:
                meta = slope.probe_dem(source)
            except slope.SlopeError as exc:
                check.fail("path", str(exc))
            else:
                detail = meta.to_dict()
                check.detail.update(detail)
                if meta.width * meta.height > slope.LARGE_PIXELS:
                    check.warn(
                        "path",
                        f"这份 DEM 约 {meta.width * meta.height / 1e8:.2f} 亿像元，"
                        "整幅计算坡度会占用较多内存、耗时较久；建议先用小范围 DEM 试",
                    )

        target = self.target()
        if target is not None:
            if not target.parent.exists():
                check.note("dest_dir", f"目录还不存在：{target.parent.as_posix()}，执行时会新建")
            if self.filename and any(sep in self.filename for sep in ("/", "\\")):
                check.fail("filename", "文件名不能带路径，目录写在上面的「输出目录」里")
            elif target.suffix.lower() not in (".tif", ".tiff"):
                check.fail("filename", "产物要写成 .tif / .tiff")
            if source.name and target.resolve() == source.resolve():
                check.fail("filename", "目标就是源文件本身：换一个名字，或者换一个目录")
            elif target.exists() and not self.overwrite:
                check.fail("overwrite", f"{target.name} 已存在：勾上「覆盖」才会重写它")
            check.detail["target"] = target.as_posix()
            check.detail["service_name"] = self.service_name()
        return check


class SlopeTool(Tool):
    id = "slope"
    title = "坡度"
    brief = "单波段 DEM 算坡度（度）出独立 GeoTIFF；带 turbo 连续色带建议，产物另写一份，不动源。"
    params = SlopeParams

    def run(self, params: SlopeParams, report) -> dict:
        check = params.validate()
        if not check.ok:
            raise ValueError(check.errors[0].message)
        target = params.target()
        if target is None:
            raise ValueError("没有输出路径")
        result = slope.compute(params.path, target, overwrite=params.overwrite, report=report)
        result["name"] = params.service_name()[:120]
        raw = result.get("render")
        if raw:
            result["render"] = render.parse_render(raw, strict=True).to_config()
        return result