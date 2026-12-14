'''表：catalog 的第四种资源，但它不是地理数据。

测四件容易错的事：
  1. 列类型推断：数字就是数字，日期字符串**不许**被猜成时间
  2. 摘要：缺失、唯一值个数、数值范围（全量，不是抽样）
  3. 分页：offset/limit 与 total 对得上，越界给空页而不是报错
  4. 口径：表没有 geometry / crs / bounds，它进不了地图的 layers
'''
from __future__ import annotations

import pytest

from minigis.catalog import Catalog


@pytest.fixture
def table_csv(tmp_path):
    path = tmp_path / "各市.csv"
    path.write_text(
        "城市,人口,面积,人均GDP,备注\n"
        "郑州,1282.3,7567,108000,\n"
        "洛阳,707.9,15230,84000,副中心\n"
        "开封,482.4,6266,,空着\n",
        encoding="utf-8",
    )
    return path


def test_state_reports_columns_and_kinds(table_csv):
    made = Catalog(table_csv.parent).table(table_csv).to_dict()

    assert made["format"] == "csv"
    assert made["rows"] == 3
    assert [column["name"] for column in made["columns"]] == [
        "城市", "人口", "面积", "人均GDP", "备注"]
    kinds = {column["name"]: column["kind"] for column in made["columns"]}
    assert kinds["城市"] == "text"
    assert kinds["人口"] == "float"
    assert kinds["面积"] == "int"           # 整列都是整数，就该是 int
    assert kinds["备注"] == "text"


def test_state_does_not_invent_geography(table_csv):
    '''没有 geometry / crs / bounds：表不是地理数据，这条要在字段上守住。'''
    made = Catalog(table_csv.parent).table(table_csv).to_dict()
    assert not {"geometry", "crs", "bounds", "features"} & set(made)


def test_summary_counts_missing_and_range(table_csv):
    made = Catalog(table_csv.parent).table(table_csv).to_dict()
    columns = {column["name"]: column for column in made["columns"]}

    assert columns["人均GDP"]["missing"] == 1
    assert columns["人均GDP"]["min"] == 84000
    assert columns["人均GDP"]["max"] == 108000
    assert columns["人均GDP"]["mean"] == pytest.approx(96000)
    assert columns["备注"]["unique"] == 2      # dropna：空值不算一个取值


def test_page_walks_without_error(table_csv):
    catalog = Catalog(table_csv.parent)
    first = catalog.table_page(table_csv, offset=0, limit=2).to_dict()
    second = catalog.table_page(table_csv, offset=2, limit=2).to_dict()
    beyond = catalog.table_page(table_csv, offset=99, limit=2).to_dict()

    assert first["total"] == 3 and len(first["rows"]) == 2
    assert first["rows"][0][0] == "郑州"
    assert second["rows"][0][0] == "开封"
    assert beyond["rows"] == [] and beyond["total"] == 3


def test_limit_is_capped(table_csv):
    page = Catalog(table_csv.parent).table_page(table_csv, limit=99999)
    assert page.limit <= Catalog.TABLE_MAX


def test_date_strings_stay_text(tmp_path):
    '''"2020-01" 是日期还是编号，只有人知道；硬转成时间轴会画出假图。'''
    path = tmp_path / "periods.csv"
    path.write_text("期间,值\n2020-01,3\n2020-02,4\n", encoding="utf-8")
    made = Catalog(tmp_path).table(path).to_dict()
    assert made["columns"][0]["kind"] == "text"


def test_xlsx_multi_sheet(tmp_path):
    openpyxl = pytest.importorskip("openpyxl")
    book = openpyxl.Workbook()
    first = book.active
    first.title = "汇总"
    first.append(["城市", "人口"])
    first.append(["郑州", 1282])
    second = book.create_sheet("明细")
    second.append(["城市", "人口", "年份"])
    second.append(["郑州", 1200, 2019])
    target = tmp_path / "两个层.xlsx"
    book.save(target)

    catalog = Catalog(tmp_path)
    made = catalog.table(target).to_dict()
    assert made["sheets"] == ["汇总", "明细"] or made["sheets"] == ("汇总", "明细")
    assert made["multi_sheet"] is True
    assert made["sheet"] == "汇总" and made["rows"] == 1

    second_page = catalog.table_page(target, sheet="明细").to_dict()
    assert second_page["sheet"] == "明细"
    assert [column["name"] for column in second_page["columns"]] == ["城市", "人口", "年份"]


def test_unknown_sheet_is_rejected(tmp_path):
    openpyxl = pytest.importorskip("openpyxl")
    book = openpyxl.Workbook()
    book.active.append(["a"])
    target = tmp_path / "一层.xlsx"
    book.save(target)

    with pytest.raises(ValueError, match="没有这个 sheet"):
        Catalog(tmp_path).table(target, sheet="不存在")


def test_gbk_csv_falls_back(tmp_path):
    '''国内的表一半是 GBK 存的：读成乱码等于没读。'''
    path = tmp_path / "老表.csv"
    path.write_text("城市,人口\n郑州,1282\n", encoding="gb18030")
    made = Catalog(tmp_path).table(path).to_dict()
    assert made["columns"][0]["name"] == "城市"


def test_semicolon_csv_is_split(tmp_path):
    '''分号分隔的表按逗号读会变成一整列，后面出图全错——分隔符要自己认。'''
    path = tmp_path / "分号.csv"
    path.write_text("城市;人口\n郑州;1282\n洛阳;707\n", encoding="utf-8")
    made = Catalog(tmp_path).table(path).to_dict()
    assert [column["name"] for column in made["columns"]] == ["城市", "人口"]
    assert made["columns"][1]["kind"] == "int"


def test_tab_csv_is_split(tmp_path):
    '''从 Excel 里复制出来的通常是制表符。'''
    path = tmp_path / "制表.csv"
    path.write_text("城市\t人口\n郑州\t1282\n", encoding="utf-8")
    made = Catalog(tmp_path).table(path).to_dict()
    assert [column["name"] for column in made["columns"]] == ["城市", "人口"]


def test_quoted_comma_does_not_switch_delimiter(tmp_path):
    '''字段里带逗号（加引号）不能把一张 csv 误判成分号表。'''
    path = tmp_path / "带引号.csv"
    path.write_text('名称,备注\n"Smith, J",甲\n"Lee, K",乙\n', encoding="utf-8")
    made = Catalog(tmp_path).table(path).to_dict()
    assert [column["name"] for column in made["columns"]] == ["名称", "备注"]
    assert made["rows"] == 2


def test_leading_zero_codes_stay_text(tmp_path):
    '''010000 是行政区代码，不是一万；推断成数字就是把前导零吃掉。'''
    path = tmp_path / "代码.csv"
    path.write_text("代码,人口\n010000,1282\n020000,707\n", encoding="utf-8")
    made = Catalog(tmp_path).table(path).to_dict()
    columns = {column["name"]: column for column in made["columns"]}
    assert columns["代码"]["kind"] == "text"
    assert columns["人口"]["kind"] == "int"       # 只钉住那一列，别连带把数值列也变文本


def test_empty_csv_says_so(tmp_path):
    path = tmp_path / "空.csv"
    path.write_text("", encoding="utf-8")
    with pytest.raises(ValueError, match="空的"):
        Catalog(tmp_path).table(path)


def test_blank_column_names_are_filled(tmp_path):
    path = tmp_path / "空列名.csv"
    path.write_text("城市,,值\n郑州,1,2\n", encoding="utf-8")
    made = Catalog(tmp_path).table(path).to_dict()
    names = [column["name"] for column in made["columns"]]
    assert names[0] == "城市" and names[1] == "列2" and names[2] == "值"


def test_view_counts_tables(tmp_path, table_csv):
    view = Catalog(tmp_path).view().to_dict()
    assert view["counts"]["table"] == 1
    assert [item["kind"] for item in view["resources"]] == ["table"]
