'''分级断点：等间距 / 分位数 / 自然间断。

为什么放在后端：断点得从像元分布算，前端只有 p2/p50/p98 这几个汇总值，
拿它插值出来的"自然间断"是假的。这里统一用 `sample()` 的抽样值算，
和瓦片着色读的是同一幅数据的同一批像元。

三种方法的取舍：
  equal     等间距——最容易读，但数据偏态时一头挤成一片、一头空着；
  quantile  分位数——每段像元数一样多，适合"看排名"，但段宽忽大忽小；
  jenks     自然间断——类内方差最小，也就是 ArcGIS 那个默认的"自然间断点分级"。
            Fisher-Jenks 是 O(k·n²)，三十万像元跑不动，所以先等距抽到
            JENKS_SAMPLE 个再算；抽样保持单调，断点位置和全量基本一致。
'''
from __future__ import annotations

from typing import Any, Iterable

import numpy as np

METHODS: tuple[str, ...] = ('equal', 'quantile', 'jenks')
METHOD_LABEL: dict[str, str] = {
    'jenks': '自然间断',
    'equal': '等间距',
    'quantile': '分位数',
}

MIN_CLASSES = 2
MAX_CLASSES = 12          # 再多颜色也分不清；render 那边上限 32，这里只收窄 UI 侧
JENKS_SAMPLE = 2000       # 抽样上限；纯 numpy DP 在这个量级几十毫秒能算完


class ClassifyError(ValueError):
    '''分不出级：值域是常数、样本太少、方法不认识。HTTP 层翻成 422。'''


def _clean(values: Iterable[Any]) -> np.ndarray:
    arr = np.asarray(values, dtype='float64').ravel()
    return arr[np.isfinite(arr)]


def _dedupe(breaks: list[float]) -> list[float]:
    out: list[float] = []
    for value in breaks:
        value = float(value)
        if not out or value > out[-1]:
            out.append(value)
    return out


def _jenks_bins(values: np.ndarray, k: int) -> list[float]:
    """Fisher-Jenks：最小化每段类内平方和，返回 k 个上界（最后一个是最大值）。

    用前缀和 + 向量化 DP，不依赖 mapclassify/numba——桌面安装包不该为了
    一个分级算法拖进 scipy/sklearn/matplotlib 一大串重依赖。
    """
    x = np.sort(np.asarray(values, dtype='float64'))
    n = x.size
    if n <= k:
        return [float(value) for value in x]
    prefix = np.concatenate(([0.0], np.cumsum(x)))
    prefix2 = np.concatenate(([0.0], np.cumsum(x * x)))
    inf = np.inf
    dp = np.full((k + 1, n + 1), inf, dtype='float64')
    back = np.zeros((k + 1, n + 1), dtype=int)
    dp[0, 0] = 0.0
    for cls in range(1, k + 1):
        for end in range(cls, n + 1):
            starts = np.arange(cls - 1, end)
            total = prefix[end] - prefix[starts]
            total2 = prefix2[end] - prefix2[starts]
            count = end - starts
            cost = total2 - total * total / count
            values_ = dp[cls - 1, starts] + cost
            best = int(np.argmin(values_))
            dp[cls, end] = values_[best]
            back[cls, end] = int(starts[best])
    cuts: list[int] = []
    end = n
    for cls in range(k, 0, -1):
        start = int(back[cls, end])
        cuts.append(start)
        end = start
    cuts.reverse()
    return [float(x[start - 1]) for start in cuts[1:]] + [float(x[-1])]


def breaks(values: Iterable[Any], *, method: str = 'jenks',
           classes: int = 5) -> list[float]:
    '''-> k+1 个严格递增的断点，首尾就是数据的 min / max。

    分位数遇到重复值、自然间断遇到窄簇，都会产出重复断点；这里去重后返回，
    段数可能少于 k——调用方按 `len(breaks) - 1` 去配色，不要假设一定等于 k。
    '''
    if method not in METHODS:
        raise ClassifyError(f'不认识的分类方法：{method}；可选 {" / ".join(METHODS)}')
    k = int(classes)
    if k < MIN_CLASSES or k > MAX_CLASSES:
        raise ClassifyError(f'分级段数要在 {MIN_CLASSES}–{MAX_CLASSES} 之间')

    arr = _clean(values)
    if arr.size < k:
        raise ClassifyError(f'样本只有 {arr.size} 个，分不出 {k} 段')
    low, high = float(arr.min()), float(arr.max())
    if not high > low:
        raise ClassifyError('这一波段是常数，分不出级')

    if method == 'equal':
        raw = np.linspace(low, high, k + 1)
    elif method == 'quantile':
        raw = np.quantile(arr, np.linspace(0.0, 1.0, k + 1))
    else:
        stride = max(1, arr.size // JENKS_SAMPLE)
        sample = arr[::stride]
        bins = _jenks_bins(sample, k)
        raw = np.concatenate([[sample.min()], np.asarray(bins, dtype='float64')])

    out = _dedupe([float(value) for value in raw])
    if len(out) < 2:
        raise ClassifyError('断点全挤在一起，这份数据分不了级')
    # 端点必须覆盖全值域：分级渲染的 rescale 由断点推导，差一点图例就和地图错位
    out[0], out[-1] = low, high
    return out
