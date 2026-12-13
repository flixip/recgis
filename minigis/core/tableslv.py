r'''表格的读取层：pandas 一把梭。

项目里已经有 geopandas，pandas 是铁定在的（geopandas 依赖它），所以就别手写
csv.reader + openpyxl 那一套了：类型推断、编码、NaN、Excel 的多 sheet，pandas
全都已经处理好，手写一遍只会写出"看着像但不完全一样"的第五种语义。

这一层只回答"文件里有什么"：

    load   读成 DataFrame（按 路径+mtime+大小+sheet 缓存，翻页不重复读盘）
    detect 结构：格式、层、列名、行数
    page   第 offset 条数据行起取 limit 条

**不认识地理**：这里没有几何、没有坐标系、没有范围。表就是表，
能不能画到地图上不是这一层回答的（答案是不能，见 catalog.table 的说明）。
'''
from __future__ import annotations

from collections import OrderedDict
from dataclasses import dataclass
from pathlib import Path

import pandas as pd

FORMATS = {".csv": "csv", ".xlsx": "xlsx", ".xlsm": "xlsx"}

# 再大的表先裁一刀：pandas 读进来占的内存是文件的几倍，
# 与其让进程被 OOM 杀掉，不如在这里说清"太大了，先筛一下"。
MAX_BYTES = 200 * 1024 * 1024

# 缓存几张表：翻页、切 sheet、看摘要都是同一份 DataFrame
_CACHE: OrderedDict[tuple[str, float, int, str | None], tuple[tuple[str, ...], str | None, pd.DataFrame]] = OrderedDict()
_CACHE_MAX = 4


class TableError(ValueError):
    """表读不动：格式不认、文件太大、没有这个 sheet。HTTP 层翻 422。"""


@dataclass(frozen=True, slots=True)
class TableMeta:
    '''一张表的结构：谁、什么格式、几层、多少列、多少行。'''
    path: Path
    format: str                 # csv | xlsx
    sheets: tuple[str, ...]     # xlsx 的 sheet 名；csv 没有层，给空
    sheet: str | None
    columns: tuple[str, ...]
    rows: int                   # 数据行数（不含表头）；pandas 数的是精确值


def format_of(path: str | Path) -> str | None:
    '''认不认这个后缀；不认返回 None。'''
    return FORMATS.get(Path(path).suffix.lower())


def clear_tables() -> None:
    _CACHE.clear()


def _clean_names(names) -> tuple[str, ...]:
    '''pandas 给空列名的是 "Unnamed: 0"，照用会很难看；换成"列1"。'''
    out: list[str] = []
    for index, raw in enumerate(names, start=1):
        name = str(raw).strip()
        if name.lower().startswith("unnamed:"):
            name = f"列{index}"
        out.append(name or f"列{index}")
    return tuple(out)


def _read_one(path: Path, fmt: str, sheet: str | None):
    if fmt == "csv":
        # UTF-8（含 BOM）优先，gb18030 兜底：gb18030 几乎能"解码成功"任何字节，
        # 反过来试会把 UTF-8 的中文解成乱码而不报错。
        for encoding in ("utf-8-sig", "gb18030"):
            try:
                return (), None, pd.read_csv(path, encoding=encoding)
            except UnicodeDecodeError:
                continue
        return (), None, pd.read_csv(path, encoding="utf-8", encoding_errors="replace")

    try:
        book = pd.ExcelFile(path)
    except Exception as exc:                    # noqa: BLE001 —— zip / 加密 / 损坏都归这类
        raise TableError(f"打不开这个 xlsx：{path.name}（{exc}）") from exc
    names = tuple(book.sheet_names)
    if not names:
        raise TableError("这个工作簿里一个 sheet 都没有")
    chosen = sheet or names[0]
    if chosen not in names:
        raise TableError(f"没有这个 sheet：{chosen}（现有 {'/'.join(names)}）")
    try:
        return names, chosen, book.parse(chosen)
    finally:
        book.close()


def load(path: str | Path, sheet: str | None = None, *, refresh: bool = False):
    '''读成 (sheets, sheet, DataFrame)。缓存键含 mtime 与大小：文件一改就重读。'''
    target = Path(path).expanduser()
    fmt = format_of(target)
    if fmt is None:
        raise TableError(f"不是表格文件：{target.name}（认 .csv / .xlsx）")
    try:
        stat = target.stat()
    except OSError as exc:
        raise FileNotFoundError(f"文件不存在：{target}") from exc
    if stat.st_size > MAX_BYTES:
        raise TableError(f"表太大了（{stat.st_size / 1048576:.0f} MB，上限 {MAX_BYTES // 1048576} MB），先筛一下再发")

    key = (target.as_posix(), stat.st_mtime, stat.st_size, sheet)
    if not refresh:
        hit = _CACHE.get(key)
        if hit is not None:
            _CACHE.move_to_end(key)
            return hit
    made = _read_one(target, fmt, sheet)
    # 列名在这里就洗干净：state / page / chart 三处都按列名取列，
    # 留一个 "Unnamed: 0" 在 DataFrame 里，界面上叫"列1"、聚合时又找不到，就是自找麻烦
    made = (made[0], made[1], _named(made[2]))
    _CACHE[key] = made
    while len(_CACHE) > _CACHE_MAX:
        _CACHE.popitem(last=False)
    return made


def _named(frame):
    '''列名清洗（幂等：已经是"列1"的再洗一遍不变）。'''
    names = _clean_names(frame.columns)
    if tuple(frame.columns) != names:
        frame.columns = list(names)
    return frame


def detect(path: str | Path, sheet: str | None = None) -> TableMeta:
    '''结构：格式、层、列名、行数。行数是 len(df)——精确值，不估算。'''
    sheets, chosen, frame = load(path, sheet)
    return TableMeta(path=Path(path).expanduser(),
                     format=format_of(path) or "csv",
                     sheets=sheets, sheet=chosen,
                     columns=_clean_names(frame.columns),
                     rows=int(len(frame)))


def rows(path: str | Path, *, sheet: str | None = None,
         offset: int = 0, limit: int = 50) -> tuple[tuple, ...]:
    '''从第 offset 条数据行起取 limit 条。越界给空元组，不报错。'''
    _sheets, _chosen, frame = load(path, sheet)
    start = max(0, int(offset or 0))
    size = max(0, int(limit or 0))
    if size == 0 or start >= len(frame):
        return ()
    part = frame.iloc[start:start + size]
    return tuple(tuple(record) for record in part.itertuples(index=False, name=None))
