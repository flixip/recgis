"""ttserver 侧的自定义算法：把列出来的 nodata 值挖成透明。

为什么用算法而不是 `?nodata=` 参数：那个参数只覆盖**文件声明的单个 nodata 值**，
而"没数据"常常是一串类别码（`=1,2,3`）。算法是 titiler 的 post-process，
在渲染（拉伸/色表）之前改 mask，所以 PNG 的 alpha 天然跟着走，不用碰出图那一层。

注册：ttserver 里 `TilerFactory(process_dependency=ALGORITHMS.dependency)`，
render 层再通过 `?algorithm=maskcond&algorithm_params={"cond":"=1,2,3"}` 调它。
语法与规范化在 `minigis/render/nodata.py`——两边共用一份判据。
"""
from __future__ import annotations

import numpy as np
from rio_tiler.models import ImageData
from titiler.core.algorithm import Algorithms
from titiler.core.algorithm import algorithms as available_algorithms
from titiler.core.algorithm.base import BaseAlgorithm

from minigis.render import nodata


class MaskCondition(BaseAlgorithm):
    """值命中列表的像元置为无效（透明）；NaN / ±inf 无条件挖掉。"""

    title: str = "Mask by nodata values"
    description: str = "把列出来的值当作 nodata（=0 / =1,2,3）；NaN 永远算没数据"

    cond: str = ""

    def __call__(self, img: ImageData) -> ImageData:
        # ImageData 内部是 masked array：mask=True 表示"无效"
        raw = np.ma.getdata(img.array)
        invalid = np.ma.getmaskarray(img.array)

        # NaN / inf 本来就没法画：不挖的话 rescale 会把它压成 0，图上就是一块黑。
        # 这批数据（Sentinel L2A）的"空"就是 NaN，文件里又没声明 nodata，
        # 所以必须在这里无条件兜住，不能等用户去猜该填哪个值。
        empty = ~np.isfinite(raw)
        empty = empty if empty.ndim == 2 else empty.any(axis=0)
        mask = invalid | empty[None, :, :]

        if self.cond.strip():
            mask = mask | nodata.matches(raw, self.cond)[None, :, :]

        return ImageData(
            np.ma.array(raw, mask=mask),
            assets=img.assets,
            crs=img.crs,
            bounds=img.bounds,
            band_descriptions=img.band_descriptions,
            cutline_mask=img.cutline_mask,
        )


ALGORITHMS: Algorithms = available_algorithms.register(
    {nodata.ALGORITHM_NAME: MaskCondition}, overwrite=True)
