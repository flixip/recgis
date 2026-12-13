"""nodata 值的小语法：规范化、拒绝写得含糊的、以及命中判断。

这一层不碰文件也不碰 titiler：只保证"一句话 -> 一个规范文本 -> 一个 bool 数组"
这条链是唯一的，gisserver 存的、ttserver 算的都来自这里。
只有等值列表（`=1,2,3`）——区间容易把真数据一起挖掉，不做。
"""
from __future__ import annotations

import numpy as np
import pytest

from minigis.render import nodata


class TestParse:
    @pytest.mark.parametrize("raw, want", [
        ("=1,2,3,4", "=1,2,3,4"),
        (" = 1, 2，3", "=1,2,3"),        # 空格 + 半角/全角逗号
        ("==1,2", "=1,2"),               # 多写一个等号也认
        ("=1.0", "=1"),                  # %g：1.0 收成 1
        ("=0", "=0"),
        ("", ""),
        (None, ""),
    ])
    def test_canonical(self, raw, want):
        assert nodata.parse(raw) == want

    @pytest.mark.parametrize("raw", ["0", "abc", "=x", "<=0", ">=9999", "!=3", "="])
    def test_rejects(self, raw):
        with pytest.raises(nodata.CondError):
            nodata.parse(raw)


class TestMatches:
    def test_single(self):
        values = np.array([[0, 1, 5], [0, 10, 0]])
        assert nodata.matches(values, "=0").tolist() == [[True, False, False],
                                                         [True, False, True]]

    def test_list(self):
        values = np.array([[1, 2, 3, 9]])
        assert nodata.matches(values, "=1,3").tolist() == [[True, False, True, False]]

    def test_multi_band_needs_all(self):
        # 三个波段里只有第一个命中：不算没数据（否则会把合法的 0 值挖掉）
        values = np.zeros((3, 1, 2))
        values[0, 0, 0] = 0
        values[1:, 0, 0] = 7
        values[:, 0, 1] = 0
        assert nodata.matches(values, "=0").tolist() == [[False, True]]

    def test_empty_cond_masks_nothing(self):
        values = np.zeros((1, 2, 2))
        assert not nodata.matches(values, "").any()

    def test_float_values(self):
        values = np.array([[0.5, 0.25, 99.0]])
        assert nodata.matches(values, "=0.25").tolist() == [[False, True, False]]


class TestMaskCondition:
    """ttserver 侧算法：命中列表的值挖掉，NaN / inf 无条件挖掉。"""

    @staticmethod
    def _image(array: np.ndarray):
        from rio_tiler.models import ImageData
        return ImageData(np.ma.array(array), bounds=(-180, -90, 180, 90), crs="epsg:4326")

    def test_nan_is_empty_even_without_cond(self):
        """L2A 那种"没声明 nodata、空的地方是 NaN"：不填条件也得透明，否则一片黑。"""
        from minigis.render.titiler import MaskCondition

        array = np.ones((3, 2, 2), dtype="float64")
        array[:, 0, 0] = np.nan
        out = MaskCondition(cond="")(self._image(array))
        mask = np.ma.getmaskarray(out.array)
        assert mask[:, 0, 0].all() and not mask[:, 1, 1].any()

    def test_cond_value_is_masked(self):
        from minigis.render.titiler import MaskCondition

        array = np.ones((1, 2, 2), dtype="float64")
        array[0, 1, 0] = 0
        out = MaskCondition(cond="=0")(self._image(array))
        mask = np.ma.getmaskarray(out.array)
        assert mask[0, 1, 0] and not mask[0, 0, 0]

    def test_inf_is_empty_too(self):
        from minigis.render.titiler import MaskCondition

        array = np.ones((1, 1, 2), dtype="float64")
        array[0, 0, 1] = np.inf
        out = MaskCondition(cond="")(self._image(array))
        assert np.ma.getmaskarray(out.array)[0, 0, 1]
