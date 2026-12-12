"""nodata 值：一句"哪些像元算没数据"，只认等值列表。

为什么不用 titiler 的 `nodata=` 参数：那个只认**一个值**（覆盖文件声明的 nodata），
而"没数据"常常是一串类别码（`=1,2,3`）。所以这里把它编译成一个算法，在 titiler 里
当 post-process 跑：值命中的像元把 mask 关掉，输出 PNG 就是透明的。

为什么不做区间（`<=0`）：区间看着方便，但和"值合法、只是恰好很小"的像元纠缠在一起，
一不小心就把真数据挖掉；等值列表是能一眼核对的东西，也够覆盖类别码这种主场景。

语法（空格、半角/全角逗号都不敏感，多写一个 `=` 也认）：
    = 0
    = 1,2,3,4
    == 1, 2，3

投影两处：gisserver 存规范文本（`=1,2,3`），ttserver 拿它去算 mask。
两边都从这里 parse，别各写一份判据。
"""
from __future__ import annotations

import re
from typing import Final

# 规范文本以它开头；解析时 `==` 也收
OP: Final[str] = "="

PATTERN = re.compile(r"^\s*==?\s*(.+)$")


class CondError(ValueError):
    """条件写错了。gisserver 翻 422，ttserver 不接这个字符串。"""


# ttserver 里注册的算法名；render 层拼 `?algorithm=maskcond` 时用它
ALGORITHM_NAME: Final[str] = "maskcond"


def _number(text: str) -> float:
    try:
        return float(text)
    except ValueError:
        raise CondError(f"'{text.strip()}' 不是数字") from None


def parse(raw: object) -> str:
    """宽松进、规范出：`' = 1, 2 '` -> `'=1,2'`，空串 -> `''`（= 不加条件）。"""
    text = str(raw or "").strip()
    if not text:
        return ""
    matched = PATTERN.match(text)
    if not matched:
        raise CondError("只支持等值列表，写成 =1,2,3；要挖区间请在发布前把数据里的值处理掉")
    parts = [item for item in re.split(r"[,，\s]+", matched.group(1).strip()) if item]
    if not parts:
        raise CondError("'=' 后面没有值")
    numbers = [_number(item) for item in parts]
    # 规范文本用 %g：0.5 还是 0.5，1.0 收成 1，和 rescale 一个口径
    return OP + ",".join(f"{value:g}" for value in numbers)


def values_of(cond: str) -> list[float]:
    """规范文本 -> 数值列表（给 matches 用；别的模块要读值也走这里）。"""
    text = parse(cond)
    if not text:
        return []
    return [float(item) for item in text[1:].split(",")]


def matches(values, cond: str):
    """values 是 (h, w) 或 (bands, h, w) 的数值数组；返回同 (h,w) 的 bool，True = 命中。

    多波段按"所有波段都命中"算（与 GDAL 的 nodata 语义一致：不是有一个波段像
    没数据就整像素透明，那会把合法的 0 值区域挖掉）。
    """
    import numpy as np

    numbers = values_of(cond)
    array = np.asarray(values)
    if not numbers:
        return np.zeros(array.shape[-2:], dtype=bool)
    hit = array == numbers[0] if len(numbers) == 1 else np.isin(array, numbers)
    if array.ndim == 3:
        return hit.all(axis=0)
    return hit
