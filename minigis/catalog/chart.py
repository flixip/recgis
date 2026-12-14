'''图表：表的第三块（general / 属性表 / 可视化）。

一句话口径：**图不是图层，是文档里的一块面板。** 表不进地图，但"表怎么展示"
可以跟着地图走——所以 spec 存在 MapDoc.charts 里，而不是塞进 TableState。

聚合在服务端算，理由和属性表分页一样：一张 50 万行的表，前端拿全量再 groupby
等于把服务端最擅长的事（pandas）搬到浏览器最不擅长的地方（内存 + 主线程）。
这里只回"类目 + 若干系列"——够画柱/条/线/饼，不够干别的。

两个刻意的限制：

  1. **不猜日期**。csv 里的 "2020-01" 是 text 就是 text；xlsx 带的 datetime 才是时间。
     把编号画成时间轴，图会很好看，也会错得很彻底。
  2. **截断要说出来**。只留 limit 组，groups/truncated 两个字段跟着走，
     界面上写"共 37 组，显示前 12 组"，别让人以为这就是全部。

**取哪几组、按什么顺序排，看图的类型**：柱/条/饼回答"哪几个最大"，所以按值降序取
前 N；折线回答"随时间怎么变"，按值降序会把时间轴打断——2020 高、2022 中、2019 低，
连起来是一条不存在的曲线。所以折线按类目顺序排，超出 limit 就首尾均匀抽稀，
仍然是 truncated=True，但顺序是真的。

series_by（第二分组）存在是为了"堆叠柱""多条线"；它的空值归成"（未填）"一组，
而不是丢行——丢行会让总数对不上，归组至少还能解释。
'''
from __future__ import annotations

import math
from typing import Any

import pandas as pd

from minigis.catalog.model import (
    ChartData, ChartSeries, ChartSuggestion, ChartSpec, TableState,
)
from minigis.core import tableslv

AGG = ("sum", "mean", "count", "min", "max")
KINDS = ("bar", "hbar", "line", "pie", "doughnut")

DEFAULT_LIMIT = 12
MAX_LIMIT = 60
MIN_LIMIT = 2
# 维度列的去重数超过这个，画出来就是一根根头发丝：不做 top N 之外的"其他"
LOW_CARDINALITY = 24
MAX_TITLE = 60

# 宽高比的可设范围：太扁（> 3，柱子成一排线）和太竖（< .5，像条幅）都不好看，
# 夹在中间这一段足够表达"高矮"。默认 4:3——16:9 放进 200 宽的展示区只有 110 高，
# 柱子和类目名挤在一起。
DEFAULT_ASPECT = 4 / 3
MIN_ASPECT = 0.5
MAX_ASPECT = 3.0


class ChartError(ValueError):
    """图画不出来：列不在、聚合不认、count 之外没给度量。HTTP 层翻 422。"""


def parse_spec(raw: Any) -> ChartSpec:
    """文档里存的那份 spec 的结构校验。

    这里**不校验列在不在**：文档是活引用，表被改了列名之后图应该画不出来，
    而不是把整张地图读不出来。列的存在性在出数时查（见 check_columns）。
    """
    if raw is None:
        raise ChartError("图表要有 spec：{by, measure, agg, kind}")
    if isinstance(raw, ChartSpec):
        return raw
    if not isinstance(raw, dict):
        raise ChartError("spec 要是 {by, measure, agg, kind, ...}")

    by = str(raw.get("by") or "").strip()
    if not by:
        raise ChartError("图表要有 by（按哪一列分组）")

    agg = str(raw.get("agg") or "sum").strip().lower()
    if agg not in AGG:
        raise ChartError(f"不认识的聚合：{agg}（只有 {'/'.join(AGG)}）")

    kind = str(raw.get("kind") or "bar").strip().lower()
    if kind not in KINDS:
        raise ChartError(f"不认识的图型：{kind}（只有 {'/'.join(KINDS)}）")

    raw_measure = raw.get("measure")
    measure = str(raw_measure).strip() if raw_measure not in (None, "") else None
    if measure is None and agg != "count":
        raise ChartError(f"{agg} 需要一列数值（只有 count 不用度量）")

    raw_series = raw.get("series_by")
    series_by = str(raw_series).strip() if raw_series not in (None, "") else None
    if series_by == by:
        series_by = None                    # 自己跟自己交叉没有意义，静默忽略

    try:
        limit = int(raw.get("limit") or DEFAULT_LIMIT)
    except (TypeError, ValueError) as exc:
        raise ChartError("limit 要是整数") from exc
    limit = max(MIN_LIMIT, min(limit, MAX_LIMIT))

    # aspect 是"宽 / 高"。给错类型就退回默认，不因为一个装饰性字段把整张图读不出来；
    # 但越界要夹住——宽高比写错会把图压成一条线，那比默认更难看。
    try:
        aspect = float(raw.get("aspect") or DEFAULT_ASPECT)
    except (TypeError, ValueError):
        aspect = DEFAULT_ASPECT
    if not math.isfinite(aspect) or aspect <= 0:
        aspect = DEFAULT_ASPECT
    aspect = round(max(MIN_ASPECT, min(aspect, MAX_ASPECT)), 4)

    return ChartSpec(by=by, measure=measure, agg=agg, series_by=series_by,
                     kind=kind, limit=limit,
                     title=str(raw.get("title") or "").strip()[:MAX_TITLE],
                     aspect=aspect)


def check_columns(spec: ChartSpec, state: TableState) -> None:
    """列必须真的在这张表里，度量必须是数值列。

    这一条挡的是"表换了、图还在硬画"：报错里带列名，比画一张空图有用。
    """
    known = {column.name: column for column in state.columns}
    if spec.by not in known:
        raise ChartError(f"这张表没有「{spec.by}」这一列（现有 {'、'.join(known)}）")
    if spec.measure is not None:
        one = known.get(spec.measure)
        if one is None:
            raise ChartError(f"这张表没有「{spec.measure}」这一列")
        if one.kind not in ("int", "float"):
            raise ChartError(f"「{spec.measure}」是{one.kind}列，度量只能是数值列")
    if spec.series_by is not None and spec.series_by not in known:
        raise ChartError(f"这张表没有「{spec.series_by}」这一列")


def suggest(state: TableState) -> ChartSuggestion:
    """给一个能直接画的默认组合。用户改过之后就以 spec 为准，不再追着数据变。"""
    dimensions: list[str] = []
    measures: list[str] = []
    for column in state.columns:
        if column.kind in ("int", "float"):
            measures.append(column.name)
            # 年份、等级这类低基数整数当维度比当度量有用
            if column.kind == "int" and (column.unique or 10 ** 9) <= LOW_CARDINALITY:
                dimensions.append(column.name)
        else:
            dimensions.append(column.name)

    # 优先拿"不是数值"的列当维度：数值列更好用做度量
    by = next((name for name in dimensions if name not in measures), None)
    if by is None and dimensions:
        by = dimensions[0]
    measure = measures[0] if measures else None
    if by is None:
        return ChartSuggestion(reason="这张表没有列")

    column = state.columns[[item.name for item in state.columns].index(by)]
    if measure is None:
        return ChartSuggestion(by=by, measure=None, agg="count", kind="pie",
                               limit=DEFAULT_LIMIT, dimensions=tuple(dimensions),
                               measures=(), reason=f"没有数值列，按「{by}」数行数")
    if column.kind == "datetime":
        return ChartSuggestion(by=by, measure=measure, agg="sum", kind="line",
                               limit=DEFAULT_LIMIT, dimensions=tuple(dimensions),
                               measures=tuple(measures),
                               reason=f"「{by}」是时间列，画折线，值是「{measure}」的合计")
    return ChartSuggestion(by=by, measure=measure, agg="sum", kind="bar",
                           limit=DEFAULT_LIMIT, dimensions=tuple(dimensions),
                           measures=tuple(measures),
                           reason=f"按「{by}」分组，画「{measure}」的合计")


def _label(value: Any) -> str:
    """类目名：数值整数化、时间去掉 T、布尔说人话。"""
    if value is None:
        return "（空）"
    if isinstance(value, bool):
        return "是" if value else "否"
    if isinstance(value, float) and value.is_integer():
        return str(int(value))
    try:
        if pd.isna(value):
            return "（空）"
    except (TypeError, ValueError):
        pass
    iso = getattr(value, "isoformat", None)
    if callable(iso):
        return str(iso()).replace("T", " ")[:16]
    text = str(value)
    return text if len(text) <= 40 else text[:39] + "…"


def _num(value: Any) -> float:
    """进图的值：有限、四位小数、整数不带 .0。"""
    try:
        number = float(value)
    except (TypeError, ValueError):
        return 0.0
    if not math.isfinite(number):
        return 0.0
    if number == int(number) and abs(number) < 1e15:
        return float(int(number))
    return round(number, 4)


def data(state: TableState, spec: ChartSpec, *, sheet: str | None = None) -> ChartData:
    """按 spec 聚合出图：类目 + 一到多条系列。"""
    frame = tableslv.load(state.path, sheet if sheet is not None else state.sheet)[2]
    check_columns(spec, state)

    total = int(len(frame))
    measure = None if spec.agg == "count" else spec.measure

    keep = frame[spec.by].notna()
    if measure is not None:
        keep &= frame[measure].notna()
    work = frame[keep]
    dropped = total - int(len(work))

    if work.empty:
        return ChartData(by=spec.by, measure=measure, agg=spec.agg,
                         series_by=spec.series_by, kind=spec.kind, title=spec.title,
                         categories=(), series=(), groups=0, truncated=False,
                         rows=0, dropped=dropped)

    if spec.series_by is None:
        categories, series = _single(work, spec, measure)
    else:
        categories, series = _crossed(work, spec, measure)

    groups = int(work[spec.by].nunique(dropna=True))
    return ChartData(by=spec.by, measure=measure, agg=spec.agg,
                     series_by=spec.series_by, kind=spec.kind, title=spec.title,
                     categories=categories, series=series, groups=groups,
                     truncated=groups > len(categories),
                     rows=int(len(work)), dropped=dropped)


def _thin(index: pd.Index, count: int) -> pd.Index:
    '''抽稀：保序、首尾都在、间隔均匀。

    折线太长时不能砍尾巴（砍掉的是"最近一段"），也不能按值挑（挑出来的是另一条线），
    只能在类目顺序上均匀取样。取到的点数和 count 一样，两端一定是原来的两端。
    '''
    if len(index) <= count or count < 2:
        return index
    span = len(index) - 1
    picks = sorted({round(step * span / (count - 1)) for step in range(count)})
    return index[picks]


def _arrange(values: pd.Series, spec: ChartSpec) -> pd.Index:
    '''类目顺序：折线按类目排（排不动就抽稀保序），其余按值降序取前 N。'''
    if spec.kind == "line":
        try:
            ordered = values.sort_index().index
        except TypeError:           # 类目里混着数字和文本，排不动：就用分组原序
            ordered = values.index
        return _thin(ordered, spec.limit)
    return values.sort_values(ascending=False).head(spec.limit).index


def _single(work: pd.DataFrame, spec: ChartSpec, measure: str | None):
    grouped = work.groupby(spec.by, sort=False, observed=True)
    values = grouped.size() if measure is None else grouped[measure].agg(spec.agg)
    kept = values.reindex(_arrange(values, spec))
    categories = tuple(_label(key) for key in kept.index)
    # 系列名是"量"，不是标题：标题有 title 字段，混用会让图例和标题重复
    series = (ChartSeries(name=measure or "记录数",
                          values=tuple(_num(item) for item in kept.to_numpy())),)
    return categories, series


def _crossed(work: pd.DataFrame, spec: ChartSpec, measure: str | None):
    second = work[spec.series_by].astype("object").where(
        work[spec.series_by].notna(), "（未填）")
    grid = pd.DataFrame({"by": work[spec.by].to_numpy(), "s": second.to_numpy(),
                         "v": work[measure].to_numpy() if measure else 1})
    func = "size" if measure is None else spec.agg
    pivot = grid.pivot_table(index="by", columns="s", values="v",
                             aggfunc=func, fill_value=0)
    # 交叉表也走同一套口径：柱状按总量取前 N，折线按类目保序（同样不打断时间轴）
    pivot = pivot.loc[_arrange(pivot.sum(axis=1), spec)]

    categories = tuple(_label(key) for key in pivot.index)
    series = tuple(ChartSeries(name=_label(column),
                               values=tuple(_num(item) for item in pivot[column].to_numpy()))
                   for column in pivot.columns)
    return categories, series


__all__ = ['AGG', 'ChartError', 'DEFAULT_LIMIT', 'KINDS', 'LOW_CARDINALITY',
           'MAX_LIMIT', 'check_columns', 'data', 'parse_spec', 'suggest']
