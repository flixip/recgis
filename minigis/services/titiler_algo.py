"""ttserver 侧的自定义算法：把满足 nodata 条件的像元挖成透明。

为什么用算法而不是 `?nodata=` 参数：那个参数只覆盖**文件声明的单个 nodata 值**，
而"没数据"在这类数据里常常是一片区间（`<=0`）或一串类别码（`=1,2,3`）。
算法是 titiler 的 post-process，在渲染（拉伸/色表）之前改 mask，
所以 PNG 的 alpha 天然跟着走，不用碰出图那一层。

注册：ttserver 里 `TilerFactory(supported_algorithm=ALGORITHMS)`，
render 层再通过 `?algorithm=maskcond&algorithm_params={"cond":"<=0"}` 调它。
条件语法与规范化在 `minigis/core/nodata.py`——两边共用一份判据。
"""
from __future__ import annotations

import numpy as np
from rio_tiler.models import ImageData
from titiler.core.algorithm import Algorithms
from titiler.core.algorithm import algorithms as available_algorithms
from titiler.core.algorithm.base import BaseAlgorithm

from minigis.core import nodata


class MaskCondition(BaseAlgorithm):
    """命中条件的像元置为无效（透明）。"""

    title: str = "Mask by nodata condition"
    description: str = "把满足条件的像元当作 nodata：<=0 / >=9999 / =1,2,3"

    cond: str = ""

    def __call__(self, img: ImageData) -> ImageData:
        if not self.cond.strip():
            return img

        # ImageData 内部是 masked array：mask=True 表示"无效"
        raw = np.ma.getdata(img.array)
        invalid = np.ma.getmaskarray(img.array)
        hit = nodata.matches(raw, self.cond)          # (h, w)
        mask = invalid | hit[None, :, :]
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
