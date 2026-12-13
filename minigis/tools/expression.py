"""波段表达式：读瓦片之后、上色之前算一步 band math（NDVI、比值、三段合成）。

产物是**渲染参数**，不是新文件：源不动，公式挂在渲染上，服务发布时它跟着走。

校验按"能不能算出来"的顺序排：

  1. 语法与字符集（Rule.expression，与渲染层同一处判）——只认 b1…、数字、+ - * / 与括号；
  2. 引用越界：公式里的 bN 超过这份数据的波段数（单波段影像写 b4 是最常见的一种）；
  3. 分母可能为 0：含 `/` 时黄字提醒（水体/阴影的 NIR+Red 恰好是 0，结果会是透明的洞）；
  4. 结果全无效：试算时所有抽样像元都算不出有限值（多半是分母整体为 0）。

波段清单（序号、描述、dtype）放在 detail 里，面板拿来当"点一下插进公式"的按钮，
省得用户猜 Sentinel 的 b4 是红还是近红外。
"""
from __future__ import annotations

import json
import urllib.parse
from dataclasses import dataclass
from pathlib import Path

from minigis import render
from minigis.core.rasterslv import detect
from minigis.render import expression as engine

from minigis.tools.base import Check, Params, Tool, _text

# 面板上的色带候选：只放适合连续值的几条，挑色不在这里做全量
RAMPS = ("rdylgn", "spectral", "viridis", "magma", "terrain", "gray")
DEFAULT_FORMULA = "(b4-b3)/(b4+b3)"


@dataclass
class ExpressionParams(Params):
    path: str = ""
    formula: str = DEFAULT_FORMULA
    ramp: str = "rdylgn"

    @classmethod
    def from_form(cls, form):
        form = form if isinstance(form, dict) else {}
        return cls(
            path=_text(form, "path"),
            formula=_text(form, "formula", DEFAULT_FORMULA) or DEFAULT_FORMULA,
            ramp=(_text(form, "ramp", "rdylgn") or "rdylgn").lower(),
        )

    @property
    def segments(self) -> int:
        return 3 if self.formula.count(";") == 2 else 1

    def validate(self) -> Check:
        check = Check()
        target = Path(self.path).expanduser() if self.path else Path()
        bands = 0
        if not self.path:
            check.fail("path", "先选一份栅格：可以从侧栏目录里挑，也可以直接写路径")
        elif not target.exists():
            check.fail("path", f"文件不存在：{target.as_posix()}")
        else:
            try:
                meta = detect(target)
            except Exception as exc:                   # noqa: BLE001
                check.fail("path", f"打不开，不是能读的栅格：{exc}")
            else:
                bands = meta.bands_count
                check.detail.update({
                    "shape": list(meta.shape), "bands": bands, "dtypes": meta.dtypes,
                    "driver": meta.driver, "crs": meta.crs,
                    "names": list(meta.descriptions or []),
                })

        formula = self.formula.strip()
        if not formula:
            check.fail("formula", "公式是空的：如 (b4-b3)/(b4+b3)")
        else:
            try:
                render.Rule.expression(formula, ())   # 语法与字符集
            except render.GeoError as exc:
                check.fail("formula", str(exc))
            else:
                used = engine.indexes(formula)
                if bands and used and max(used) > bands:
                    over = [f"b{index}" for index in used if index > bands]
                    if bands == 1:
                        check.fail("formula", f"公式用了 {'、'.join(over)}，这份数据只有 1 个波段："
                                              "单波段影像做不了 NDVI 这类指数，先换一份多波段数据")
                    else:
                        check.fail("formula", f"公式用了 {'、'.join(over)}，这份数据只有 {bands} 个波段")
                check.detail["indexes"] = list(used)
                if "/" in formula:
                    check.warn("formula", "含除法：分母为 0 的像元算不出来（水体/阴影会出现透明的洞）")

        if self.ramp not in RAMPS:
            check.fail("ramp", f"色带可选 {'/'.join(RAMPS)}")
        return check


class ExpressionTool(Tool):
    id = "expression"
    title = "波段表达式"
    brief = "一条公式（NDVI、比值、三段合成）出单波段连续值；拉伸按公式自己的 p2/p98 定。"
    params = ExpressionParams

    def run(self, params: ExpressionParams, report) -> dict:
        check = params.validate()
        if not check.ok:
            raise ValueError(check.errors[0].message)

        path = str(Path(params.path).expanduser())
        formula = params.formula.strip()

        report("读抽样", 12)
        spans = engine.spans(path, formula)
        if not spans or all(item is None for item in spans):
            raise ValueError("公式在所有抽样像元上都没有有效值：分母整体为 0（水体/阴影），"
                             "或引用的波段本来全是 nodata")

        report("按公式定拉伸", 62)
        raw: dict = {"mode": "rgb" if params.segments == 3 else "continuous",
                     "expression": formula}
        if params.segments == 1:
            raw["colormap"] = params.ramp
        raw["rescale"] = ",".join(
            f"{(item or (0.0, 1.0))[0]:g}:{(item or (0.0, 1.0))[1]:g}" for item in spans)
        spec = render.parse_render(raw, strict=True)
        config = spec.to_config()

        report("出预览", 82)
        preview = "/api/preview?path=" + urllib.parse.quote(path) \
                  + "&render=" + urllib.parse.quote(json.dumps(config, ensure_ascii=False))
        meta = detect(path)
        return {
            "path": path, "formula": formula, "bands": meta.bands_count,
            "indexes": list(engine.indexes(formula)),
            "span": [list(item) if item else None for item in spans],
            "render_helper": "none",
            "config": config, "query": spec.to_query(),
            "legend": render.legend_payload(spec, path),
            "preview": preview,
        }


__all__ = ['DEFAULT_FORMULA', 'ExpressionParams', 'ExpressionTool', 'RAMPS']
