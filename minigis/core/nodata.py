"""nodata 条件：一句"哪些像元算没数据"，写成可校验的小语法。

为什么不是 titiler 的 `nodata=` 参数：那个只认**一个值**（覆盖文件声明的 nodata），
而实际数据里"没数据"常常是一片区间（`<=0`）或一串类别码（`=1,2,3`）。
所以这里把它编译成一个小算法，在 titiler 里当 post-process 跑：
满足条件的像元把 mask 关掉，输出 PNG 就是透明的。

语法（大小写、空格都不敏感）：
    <= 0        <=0
    >= 9999
    < 0.5
    = 0         单个值
    = 1,2,3,4   一串值（逐值匹配）

投影两处：gisserver 存规范文本（`<=0` / `=1,2,3`），ttserver 拿它去算 mask。
两边都从这里 parse，别各写一份判据。
"""
from __future__ import annotations

import re
from typing import Final

# 只认这些比较：'>=' 要排在 '>' 前面，否则 '>=1' 会被切成 '>' + '=1'
OPS: Final[tuple[str, ...]] = ("<=", ">=", "!=", "=", "<", ">")

PATTERN = re.compile(r"^\s*(<=|>=|!=|=|<|>)\s*(.+)$")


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
    """宽松进、规范出：`' <= 0 '` -> `'<=0'`，空串 -> `''`（= 不加条件）。"""
    text = str(raw or "").strip()
    if not text:
        return ""
    matched = PATTERN.match(text)
    if not matched:
        raise CondError("条件要从比较符开头，例如 <=0、>=9999、=1,2,3")
    op, rest = matched.groups()
    parts = [item for item in re.split(r"[,，\s]+", rest.strip()) if item]
    if not parts:
        raise CondError("比较符后面没有值")
    if op != "=" and len(parts) > 1:
        raise CondError(f"'{op}' 只接一个值；要列多个值请用 '='")
    numbers = [_number(item) for item in parts]
    # 规范文本用 %g：0.5 还是 0.5，1.0 收成 1，和 rescale 一个口径
    return op + ",".join(f"{value:g}" for value in numbers)


def matches(values, cond: str):
    """values 是 (h, w) 或 (bands, h, w) 的数值数组；返回同 (h,w) 的 bool，True = 命中。

    多波段按"所有波段都命中"算（与 GDAL 的 nodata 语义一致：不是有一个波段像
    没数据就整像素透明，那会把合法的 0 值区域挖掉）。
    """
    import numpy as np

    text = parse(cond)
    if not text:
        return np.zeros(np.asarray(values).shape[-2:], dtype=bool)
    matched = PATTERN.match(text)
    assert matched is not None                      # parse 已经保证格式
    op, rest = matched.groups()
    numbers = [float(item) for item in rest.split(",")]
    array = np.asarray(values)

    if op == "=":
        if len(numbers) == 1:
            hit = array == numbers[0]
        else:
            hit = np.isin(array, numbers)
    elif op == "<":
        hit = array < numbers[0]
    elif op == "<=":
        hit = array <= numbers[0]
    elif op == ">":
        hit = array > numbers[0]
    elif op == ">=":
        hit = array >= numbers[0]
    else:                                            # !=
        hit = array != numbers[0]

    if array.ndim == 3:
        return hit.all(axis=0)
    return hit
