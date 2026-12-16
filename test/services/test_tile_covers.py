"""`_tile_covers` 与 rio-tiler 的 tile_exists 同口径：换投影的边界瓦片不能被误判。"""
from __future__ import annotations

from pathlib import Path

from rio_tiler.io import Reader

from minigis.services.api.common import _tile_covers

COG = Path(__file__).resolve().parents[2] / "test_data" / "2019_autumn.cog.tif"


def test_boundary_tile_outside_utm_dataset_is_blank():
    # 9/419/203 在 WGS84 包围盒里擦到数据南缘，但在 EPSG:32650 原生坐标里还差约 49m
    assert _tile_covers(9, 419, 203, str(COG)) is False
    assert _tile_covers(9, 419, 202, str(COG)) is True


def test_tile_covers_matches_rio_tiler_tile_exists_around_edges():
    """边界附近逐块对照：预判必须和真正出图时的 tile_exists 完全一致。"""
    with Reader(str(COG)) as src:
        for z, xs, ys in (
            (8, range(208, 213), range(100, 104)),
            (9, range(417, 422), range(201, 205)),
            (10, range(836, 841), range(403, 407)),
        ):
            for x in xs:
                for y in ys:
                    assert _tile_covers(z, x, y, str(COG)) is src.tile_exists(x, y, z), (z, x, y)