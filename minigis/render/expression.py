"""表达式的引擎侧：在一份抽样上把公式算一遍，拿它的拉伸端点。

语法与越界在 `render.spec.Rule.expression` 判（入口一处），这里只管"怎么算"：

  · 求值器与 ttserver 一致：rio-tiler 的分块（`get_expression_blocks`）+ numexpr；
  · 抽样与属性面板一致：`rasterslv` 那套"最粗概览/长边 512"的降采样；
  · 掩膜自己保：引擎那边 `ImageData.apply_expression` 会把 NaN 压成 0，
    拿来算 p2/p98 会把大片无效区算进分布（NDVI 的 0 恰好还是"中间值"，
    看不出错）。这里按输入掩膜合并，无效像元不参与分位数。
"""
from __future__ import annotations

from typing import Final

import numpy as np

PCT: Final[tuple[float, float]] = (2.0, 98.0)


def indexes(expression: str) -> tuple[int, ...]:
    """公式引用了哪几个波段（1 起的号，按出现顺序去重排序）。"""
    from rio_tiler.expression import parse_expression

    return tuple(int(b) for b in parse_expression(expression))


def evaluate(data: np.ndarray, expression: str) -> np.ma.MaskedArray:
    """(bands, h, w) 像元 -> 公式结果 (out_bands, h, w)，带掩膜。

    data 必须是 MaskedArray 或已把无效值填成 NaN 的数组；返回的掩膜 =
    输入任一无效 或 结果非有限值。语义与引擎一致（同一 numexpr、同一分块）。
    """
    import numexpr
    from rio_tiler.expression import get_expression_blocks

    names = [f"b{i}" for i in indexes(expression)]
    raw = np.ma.filled(np.ma.asarray(data).astype("float64"), np.nan)
    if raw.shape[0] != len(names):
        raise ValueError(f"公式引用 {len(names)} 个波段，送进来 {raw.shape[0]} 个")
    local = {name: raw[index] for index, name in enumerate(names)}
    blocks = get_expression_blocks(expression)
    out = np.stack([numexpr.evaluate(block, local_dict=local) for block in blocks])
    invalid = np.ma.getmaskarray(np.ma.asarray(data)).any(axis=0)[None, :, :]
    invalid = invalid | ~np.isfinite(out)
    return np.ma.array(out, mask=invalid)


def spans(path: str, expression: str, *, pct: tuple[float, float] = PCT):
    """公式每一段结果的 (p2, p98)；某段样本全无效时那一段是 None。

    按段给：三段表达式是 RGB，三个通道的分布互不相干（NDVI/RVI/... 不是同一个量纲），
    拿一个窗口压三段，等于把其中两段硬塞进别人的色域。
    """
    from minigis.core.primitives import as_src

    used = indexes(expression)
    with as_src(path) as src:
        height, width = src.shape
        ovrs = src.overviews(1) or []
        factor = max(ovrs) if ovrs else max(1, min(height, width) // 512)
        shape = (max(1, height // factor), max(1, width // factor))
        data = src.read(used, out_shape=(len(used), *shape), masked=True)

    values = evaluate(data, expression)
    out: list[tuple[float, float] | None] = []
    for index in range(values.shape[0]):
        valid = values[index].compressed()
        if not valid.size:
            out.append(None)
            continue
        low, high = (float(v) for v in np.percentile(valid, pct))
        if not high > low:      # 常量结果（如整幅同值）：给一段对称窗口，别让出图全糊
            low, high = low - 0.5, high + 0.5
        out.append((low, high))
    return out


def span(path: str, expression: str, *, pct: tuple[float, float] = PCT):
    """第一段的 (p2, p98)：连续值档要的就是它；三段档用 `spans()`。"""
    first = spans(path, expression, pct=pct)
    return first[0] if first else None


__all__ = ['evaluate', 'indexes', 'span', 'spans']
