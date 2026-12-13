"""ttserver 侧的自定义算法：出图前的两步——算公式、挖空值。

两件事都在算法里做，而不是靠 titiler 的参数，原因各不相同：

  · `?nodata=` 只覆盖**文件声明的单个 nodata 值**，而"没数据"常常是一串类别码
    （`=1,2,3`），还可能一个都没声明（这批 Sentinel L2A 的空值就是 NaN）；
  · `?expression=` 走 rio-tiler 的 `apply_expression`，它一句 `nan_to_num`
    把分母为 0 算出的 NaN 压成 0——NDVI 的 0 恰好落在色带中间，图上就是
    一大片黄绿"假数据"。自己算才能把 NaN 留成掩膜。

算法是 titiler 的 post-process，在渲染（拉伸/色表）之前改 mask，
所以 PNG 的 alpha 天然跟着走，不用碰出图那一层。

注册：ttserver 里 `TilerFactory(process_dependency=ALGORITHMS.dependency)`，
render 层再通过 `?algorithm=bandmath&algorithm_params={"formula":"...","cond":"=0"}` 调它。
`maskcond` 是最初只有挖空值时的名字，留着给旧调用方。
`bidx` 由调用方按 `indexes(formula)` 的顺序传，所以 array 的第 i 个波段就是 b<indexes[i]>。
"""
from __future__ import annotations

import numpy as np
from rio_tiler.models import ImageData
from titiler.core.algorithm import Algorithms
from titiler.core.algorithm import algorithms as available_algorithms
from titiler.core.algorithm.base import BaseAlgorithm

from minigis.render import expression as engine
from minigis.render import nodata

MATH_ALGORITHM = "bandmath"


def _clean(array, img: ImageData, cond: str) -> ImageData:
    """把"画不出来"的像元并进 mask：既有掩膜 + NaN/±inf + 用户列的空值。"""
    raw = np.ma.getdata(array)
    invalid = np.ma.getmaskarray(array)

    # NaN / inf 本来就没法画：不挖的话 rescale 会把它压成 0，图上就是一块黑/一片假色
    empty = ~np.isfinite(raw)
    empty = empty if empty.ndim == 2 else empty.any(axis=0)
    mask = invalid | empty[None, :, :]

    if cond.strip():
        mask = mask | nodata.matches(raw, cond)[None, :, :]

    return ImageData(
        np.ma.array(raw, mask=mask),
        assets=img.assets,
        crs=img.crs,
        bounds=img.bounds,
        band_descriptions=img.band_descriptions,
        cutline_mask=img.cutline_mask,
    )


class BandMath(BaseAlgorithm):
    """先按公式算一步 band math（NaN 留成掩膜），再把列出来的值挖成透明。"""

    title: str = "Band math then mask"
    description: str = "按公式算波段（如 NDVI）；列出的值算 nodata，NaN 永远算没数据"

    formula: str = ""
    cond: str = ""

    def __call__(self, img: ImageData) -> ImageData:
        array = img.array
        if self.formula.strip():
            # 求值器与抽样/发布完全同一份（engine.evaluate），不会出现
            # "面板上按 A 算、图上按 B 算"
            array = engine.evaluate(array, self.formula)
        return _clean(array, img, self.cond)


class MaskCondition(BaseAlgorithm):
    """老名字：只挖空值（含 NaN）。保留给直接拼 `?algorithm=maskcond` 的调用方。"""

    title: str = "Mask by nodata values"
    description: str = "把列出来的值当作 nodata（=0 / =1,2,3）；NaN 永远算没数据"

    cond: str = ""

    def __call__(self, img: ImageData) -> ImageData:
        return _clean(img.array, img, self.cond)


ALGORITHMS: Algorithms = available_algorithms.register(
    {MATH_ALGORITHM: BandMath, nodata.ALGORITHM_NAME: MaskCondition},
    overwrite=True)
