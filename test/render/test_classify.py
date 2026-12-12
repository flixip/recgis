'''分级方法：断点从抽样像元里算，不靠前端猜。'''
from __future__ import annotations

import numpy as np
import pytest

from minigis.render import classify


def ramp(n: int = 2000, low: float = 0.0, high: float = 100.0) -> np.ndarray:
    return np.linspace(low, high, n)


def test_equal_is_evenly_spaced():
    out = classify.breaks(ramp(), method='equal', classes=5)
    assert len(out) == 6
    assert out[0] == 0 and out[-1] == 100
    assert [round(v) for v in out] == [0, 20, 40, 60, 80, 100]


def test_quantile_splits_into_equal_mass():
    out = classify.breaks(ramp(), method='quantile', classes=4)
    assert len(out) == 5
    # 均匀数据上分位数就是等间距
    assert out == pytest.approx([0, 25, 50, 75, 100], rel=1e-6)


def test_jenks_puts_the_break_between_two_clusters():
    # 两簇各自有点宽度（真实影像不会只有两个孤立值），断点要落在两簇之间的空档里
    low = np.linspace(1.8, 2.2, 500)
    high = np.linspace(39.8, 40.2, 500)
    out = classify.breaks(np.concatenate([low, high]), method='jenks', classes=2)
    assert out[0] == pytest.approx(1.8) and out[-1] == pytest.approx(40.2)
    # 断点贴在第一簇的上沿（jenks 的上界就是类内最大值），落在两簇之间的空档里
    assert 2.2 <= out[1] < 39.8


def test_breaks_are_strictly_increasing_and_cover_the_range():
    values = np.concatenate([ramp(500, 0, 10), ramp(500, 90, 100)])
    for method in classify.METHODS:
        out = classify.breaks(values, method=method, classes=6)
        assert out[0] == 0 and out[-1] == 100
        assert all(b > a for a, b in zip(out, out[1:]))


def test_duplicate_values_collapse_to_fewer_classes():
    values = np.array([0, 0, 0, 1, 1, 2, 2, 2, 2] * 20, dtype=float)
    out = classify.breaks(values, method='quantile', classes=6)
    assert len(out) - 1 <= 3                    # 只有三个不同值，别硬造六段


def test_constant_band_is_rejected():
    with pytest.raises(classify.ClassifyError, match='常数'):
        classify.breaks(np.full(100, 7.0), method='jenks', classes=5)


def test_too_few_samples_is_rejected():
    with pytest.raises(classify.ClassifyError, match='样本'):
        classify.breaks(np.array([1.0, 2.0]), method='equal', classes=5)


def test_unknown_method_is_rejected():
    with pytest.raises(classify.ClassifyError, match='不认识'):
        classify.breaks(ramp(), method='kmeans', classes=5)
