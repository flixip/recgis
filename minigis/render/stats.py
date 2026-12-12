"""记录侧取数：从 stats 快照里挑 p2/p98 与离散值。

只吃 dict、不读文件——快照是 catalog 给的，这里只负责从里面取值。
"""
from __future__ import annotations

Span = tuple[float, float]

# ============================================================ 记录侧取数（薄）

def snapshot_span(row: dict | None, band: int) -> Span | None:
    for item in (row or {}).get("stats") or []:
        if int(item.get("band") or 0) == band and {"p2", "p98"} <= set(item):
            return (float(item["p2"]), float(item["p98"]))
    return None


def expr_span(row: dict | None) -> Span | None:
    stats = (row or {}).get("stats") or []
    if stats and {"p2", "p98"} <= set(stats[0]):
        return (float(stats[0]["p2"]), float(stats[0]["p98"]))
    return None


def unique_values(row: dict | None, band: int) -> list[int]:
    for item in (row or {}).get("stats") or []:
        if int(item.get("band") or 0) == band:
            return [int(v) for v in (item.get("values") or [])]
    return []



__all__ = [
    'snapshot_span',
    'expr_span',
    'unique_values',
]
