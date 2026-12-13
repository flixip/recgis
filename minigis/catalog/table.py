'''表：catalog 的第四种资源，但它**不是地理数据**。

这条口径要在类型层面就守住，不能靠"有没有坐标列"来判断：

    栅格/矢量/镶嵌 = 能上地图的东西（有范围、有瓦片或要素）
    表             = 一组记录，永远不进地图的 layers

一旦允许"有经纬度就算地理"，属性表会慢慢长回 GeoJSON，图表也会被绑到图层上，
想保住"表就是数据"这件事就晚了。表服务只回答两件事：

    state  这张表长什么样：几行几列、每列什么类型、缺多少、取值什么范围
    page   属性表的一页（offset/limit）

读盘与类型推断全在 core.tableslv（pandas），这里只管"这些数字在界面上是什么意思"。
摘要走 pandas 全表，不是抽样——真正会卡住的是文件大小，那件事在读盘那层就拦了。
'''
from __future__ import annotations

from collections import OrderedDict
from dataclasses import dataclass
from pathlib import Path
from typing import Any

import pandas as pd

from minigis.catalog.info import TABLE_LIMIT, TABLE_MAX
from minigis.catalog.model import ColumnSpec, TablePage, TableState
from minigis.core import tableslv
from minigis.core.tableslv import TableError

# 去重个数超过这个就不数了：一列 5 万个唯一值的"饼图"没有意义，前端也别画
UNIQUE_MAX = 1000

# 表详情按 (路径, mtime, 大小, sheet) 缓存：翻页不该每页都重算一遍 nunique
_CACHE: OrderedDict[tuple[str, float, int, str | None], TableState] = OrderedDict()
_CACHE_MAX = 8


def clear_tables() -> None:
    _CACHE.clear()
    tableslv.clear_tables()


def _kind(dtype) -> str:
    '''pandas dtype -> 界面上说得清的五个词。

    不猜日期：pandas 把 "2020-01" 这类字符串留在 object 里，那就是 text。
    xlsx 自己带 datetime64，那是文件说的，不是我们猜的。
    '''
    if pd.api.types.is_bool_dtype(dtype):
        return "bool"
    if pd.api.types.is_integer_dtype(dtype):
        return "int"
    if pd.api.types.is_float_dtype(dtype):
        return "float"
    if pd.api.types.is_datetime64_any_dtype(dtype):
        return "datetime"
    return "text"


def _plain(value: Any) -> Any:
    '''numpy / pandas 的标量 -> 能直接进 JSON 的样子。'''
    if value is None:
        return None
    try:
        if pd.isna(value):
            return None
    except (TypeError, ValueError):          # 数组之类，不走这条路
        pass
    if isinstance(value, bool):
        return value
    if isinstance(value, int):
        return value
    if isinstance(value, float):
        return value
    iso = getattr(value, "isoformat", None)
    if callable(iso):
        return iso()
    item = getattr(value, "item", None)      # numpy 标量
    if callable(item):
        try:
            return item()
        except (TypeError, ValueError):
            pass
    return value if isinstance(value, str) else str(value)


@dataclass(frozen=True, slots=True)
class _Column:
    '''算一列摘要时的中间形状：pandas dtype 说 int 的那一列，可能因为 NaN 是 float64。'''
    kind: str
    missing: int
    unique: int | None
    low: Any = None
    high: Any = None
    mean: float | None = None


def _column(series: pd.Series) -> _Column:
    kind = _kind(series.dtype)
    missing = int(series.isna().sum())
    filled = series.dropna()

    unique: int | None = None
    if not filled.empty:
        counted = int(filled.nunique())
        unique = counted if counted <= UNIQUE_MAX else None

    low = high = mean = None
    if kind in ("int", "float") and not filled.empty:
        low, high = _plain(filled.min()), _plain(filled.max())
        mean = round(float(filled.mean()), 6)
    elif kind == "datetime" and not filled.empty:
        low, high = _plain(filled.min()), _plain(filled.max())

    return _Column(kind=kind, missing=missing, unique=unique,
                   low=low, high=high, mean=mean)


def _state_uncached(path: Path, sheet: str | None) -> TableState:
    meta = tableslv.detect(path, sheet)
    _sheets, _chosen, frame = tableslv.load(path, sheet)
    columns = []
    for index, name in enumerate(meta.columns):
        made = _column(frame.iloc[:, index])
        columns.append(ColumnSpec(name=name, kind=made.kind, missing=made.missing,
                                  unique=made.unique, min=made.low,
                                  max=made.high, mean=made.mean))
    stat = meta.path.stat()
    return TableState(path=meta.path, format=meta.format, sheets=meta.sheets,
                      sheet=meta.sheet, columns=tuple(columns),
                      rows=meta.rows, size=stat.st_size, mtime=stat.st_mtime)


def state(path, sheet: str | None = None, *, refresh: bool = False) -> TableState:
    '''这张表长什么样：列类型、缺失、唯一值数、数值范围。'''
    target = Path(path).expanduser()
    try:
        stat = target.stat()
    except OSError as exc:
        raise FileNotFoundError(f"文件不存在：{target}") from exc
    key = (target.as_posix(), stat.st_mtime, stat.st_size, sheet)
    if not refresh:
        hit = _CACHE.get(key)
        if hit is not None:
            _CACHE.move_to_end(key)
            return hit
    made = _state_uncached(target, sheet)
    _CACHE[key] = made
    while len(_CACHE) > _CACHE_MAX:
        _CACHE.popitem(last=False)
    return made


def page(path, *, sheet: str | None = None,
         offset: int = 0, limit: int = TABLE_LIMIT) -> TablePage:
    '''属性表的一页。列定义来自缓存的详情，行是现读的（表可能在被别人改）。'''
    made = state(path, sheet)
    start = max(0, int(offset or 0))
    size = max(1, min(int(limit or TABLE_LIMIT), TABLE_MAX))
    rows = tableslv.rows(made.path, sheet=made.sheet, offset=start, limit=size)
    return TablePage(sheet=made.sheet,
                     columns=made.columns,
                     rows=tuple(tuple(_plain(value) for value in row) for row in rows),
                     offset=start, limit=size, total=made.rows)


__all__ = ['TABLE_LIMIT', 'TABLE_MAX', 'TableError', 'UNIQUE_MAX',
           'clear_tables', 'page', 'state']
