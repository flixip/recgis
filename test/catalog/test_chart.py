'''图表：表的第三块，聚合在服务端算。

测四件容易错的事：
  1. 建议：文本列当维度、数值列当度量；没有数值列就数行数；时间列画折线
  2. 聚合：按值降序、limit 截断要说出来（groups / truncated）
  3. 交叉：series_by 的第二分组，空值归"（未填）"而不是丢行
  4. 校验：列不在、度量不是数值，都报错，不画一张空图糊过去
'''
from __future__ import annotations

import pytest

from minigis.catalog import ChartError, chart
from minigis.catalog import Catalog


@pytest.fixture
def sales_csv(tmp_path):
    path = tmp_path / "销量.csv"
    path.write_text(
        "城市,品类,销量,单价,年份\n"
        "郑州,水果,10,5.5,2019\n"
        "郑州,蔬菜,20,3,2019\n"
        "洛阳,水果,30,5.5,2019\n"
        "开封,蔬菜,5,,2020\n"
        ",水果,99,1,2020\n"          # 城市为空：归不进任何组，算 dropped
        "开封,水果,,2,2020\n",        # 销量为空：不参与度量聚合，算 dropped
        encoding="utf-8",
    )
    return path


def _state(catalog, path):
    return catalog.table(path)


def test_suggest_prefers_text_dimension_and_number_measure(tmp_path, sales_csv):
    made = Catalog(tmp_path).table_suggest(sales_csv)
    assert made.by == "城市"
    assert made.measure == "销量"
    assert made.agg == "sum" and made.kind == "bar"
    assert "城市" in made.dimensions and "销量" in made.measures


def test_suggest_without_numbers_counts_rows(tmp_path):
    path = tmp_path / "名单.csv"
    path.write_text("城市,备注\n郑州,a\n洛阳,b\n", encoding="utf-8")
    made = Catalog(tmp_path).table_suggest(path)
    assert made.agg == "count" and made.measure is None
    assert made.kind == "pie"


def test_suggest_uses_line_for_datetime(tmp_path):
    openpyxl = pytest.importorskip("openpyxl")
    book = openpyxl.Workbook()
    sheet = book.active
    sheet.append(["日期", "值"])
    sheet.append([__import__("datetime").datetime(2020, 1, 1), 3])
    sheet.append([__import__("datetime").datetime(2020, 2, 1), 4])
    path = tmp_path / "时序.xlsx"
    book.save(path)
    made = Catalog(tmp_path).table_suggest(path)
    assert made.by == "日期" and made.kind == "line"


def test_single_series_sorted_and_truncated(tmp_path, sales_csv):
    made = Catalog(tmp_path).table_chart(sales_csv, {
        "by": "品类", "measure": "销量", "agg": "sum", "limit": 2})
    assert made.categories == ("水果", "蔬菜")
    assert made.series[0].values == (139.0, 25.0)
    assert made.groups == 2 and made.truncated is False


def test_truncation_is_declared(tmp_path, sales_csv):
    made = Catalog(tmp_path).table_chart(sales_csv, {
        "by": "城市", "measure": "销量", "agg": "sum", "limit": 2})
    assert len(made.categories) == 2
    assert made.groups == 3 and made.truncated is True


def test_count_does_not_need_measure(tmp_path, sales_csv):
    made = Catalog(tmp_path).table_chart(sales_csv, {"by": "品类", "agg": "count"})
    assert made.measure is None
    assert dict(zip(made.categories, made.series[0].values)) == {"水果": 4, "蔬菜": 2}


def test_mean_and_max_go_through_the_same_door(tmp_path, sales_csv):
    mean = Catalog(tmp_path).table_chart(sales_csv, {
        "by": "品类", "measure": "单价", "agg": "mean"})
    top = Catalog(tmp_path).table_chart(sales_csv, {
        "by": "品类", "measure": "单价", "agg": "max"})
    assert dict(zip(mean.categories, mean.series[0].values))["水果"] == 3.5
    assert dict(zip(top.categories, top.series[0].values))["水果"] == 5.5


def test_series_by_fills_blank_group_instead_of_dropping(tmp_path):
    path = tmp_path / "两维.csv"
    path.write_text(
        "城市,渠道,额\n郑州,线上,10\n郑州,,4\n洛阳,线上,6\n", encoding="utf-8")
    made = Catalog(tmp_path).table_chart(path, {
        "by": "城市", "measure": "额", "agg": "sum", "series_by": "渠道"})
    names = [item.name for item in made.series]
    assert "（未填）" in names
    blank = made.series[names.index("（未填）")]
    assert blank.values[made.categories.index("郑州")] == 4


def test_dropped_counts_rows_that_cannot_be_grouped(tmp_path, sales_csv):
    made = Catalog(tmp_path).table_chart(sales_csv, {
        "by": "城市", "measure": "销量", "agg": "sum"})
    assert made.rows == 4             # 有城市、有销量
    assert made.dropped == 2          # 一行城市空、一行销量空


def test_unknown_column_is_an_error(tmp_path, sales_csv):
    with pytest.raises(ChartError, match="没有「不存在」这一列"):
        Catalog(tmp_path).table_chart(sales_csv, {"by": "不存在", "agg": "count"})


def test_measure_must_be_numeric(tmp_path, sales_csv):
    with pytest.raises(ChartError, match="度量只能是数值列"):
        Catalog(tmp_path).table_chart(sales_csv, {"by": "城市", "measure": "品类"})


def test_parse_spec_rejects_nonsense():
    with pytest.raises(ChartError, match="by"):
        chart.parse_spec({"by": ""})
    with pytest.raises(ChartError, match="不认识的聚合"):
        chart.parse_spec({"by": "城市", "measure": "销量", "agg": "median"})
    with pytest.raises(ChartError, match="不认识的图型"):
        chart.parse_spec({"by": "城市", "measure": "销量", "kind": "radar"})
    with pytest.raises(ChartError, match="需要一列数值"):
        chart.parse_spec({"by": "城市", "agg": "sum"})


def test_parse_spec_accepts_doughnut():
    # 环形就是饼换了内半径，走的仍是同一套聚合；图型名录里必须有它，
    # 否则前端下拉能选、后端一存就报"不认识的图型"
    assert "doughnut" in chart.KINDS
    made = chart.parse_spec({"by": "城市", "measure": "销量", "kind": "doughnut"})
    assert made.kind == "doughnut"
    assert made.to_dict()["kind"] == "doughnut"


def test_parse_spec_clamps_limit_and_keeps_title():
    made = chart.parse_spec({"by": "城市", "measure": "销量", "limit": 999, "title": "各市销量"})
    assert made.limit == chart.MAX_LIMIT
    assert made.title == "各市销量"


def test_parse_spec_takes_aspect_and_clamps_it():
    """宽高比是"装饰"字段：给错类型退回默认，越界夹住——但不能因为它把图读不出来。"""
    assert chart.parse_spec({"by": "城市", "measure": "销量"}).aspect == pytest.approx(chart.DEFAULT_ASPECT, abs=1e-3)
    assert chart.parse_spec({"by": "城市", "measure": "销量", "aspect": 16 / 9}).aspect == pytest.approx(16 / 9, abs=1e-3)
    # 写错类型 / 写成 0 / 写成 50 都不该让整张图报错
    assert chart.parse_spec({"by": "城市", "measure": "销量", "aspect": "扁"}).aspect == pytest.approx(chart.DEFAULT_ASPECT, abs=1e-3)
    assert chart.parse_spec({"by": "城市", "measure": "销量", "aspect": 0}).aspect == pytest.approx(chart.DEFAULT_ASPECT, abs=1e-3)
    assert chart.parse_spec({"by": "城市", "measure": "销量", "aspect": 50}).aspect == chart.MAX_ASPECT
    assert chart.parse_spec({"by": "城市", "measure": "销量", "aspect": 0.01}).aspect == chart.MIN_ASPECT
    # 存进文档再读出来，这个数要跟着走
    assert chart.parse_spec({"by": "城市", "measure": "销量", "aspect": 1}).to_dict()["aspect"] == 1.0
