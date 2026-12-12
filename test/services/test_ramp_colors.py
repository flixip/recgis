'''色带名 → 颜色的解析：图例和预览都靠它，不能在前端再维护一份色带表。

viridis 这类名字只是 rio-tiler 表里的键；瓦片按那张表上色，图例也必须是同一张表，
否则"图上紫黄、图例蓝白"就是两套事实。
'''
from __future__ import annotations

import pytest
from fastapi import HTTPException

from minigis.render.present import ramp_colors as _ramp_colors, ramp_list as _ramp_list
from minigis.services.gisserver import api_ramps


def test_resolves_named_ramp_to_five_stops():
    colors = _ramp_colors("viridis")
    assert len(colors) == 5
    assert all(color.startswith("#") and len(color) == 7 for color in colors)
    # viridis 两头是深紫与黄，别拿远程兜底色板糊过去
    assert colors[0] == "#440154"
    assert colors[-1] == "#fde724"


def test_unknown_or_missing_name_gives_nothing():
    assert _ramp_colors("not-a-ramp") == []
    assert _ramp_colors(None) == []


def test_ramp_list_covers_the_whole_table_with_stops():
    '''下拉要画色条：清单得是 rio-tiler 的全表，每项都带色标。'''
    ramps = _ramp_list(steps=8)
    names = [item["name"] for item in ramps]
    assert len(names) > 100
    assert names == sorted(names)
    for key in ("viridis", "gray", "tab20"):
        assert key in names
    assert all(len(item["colors"]) == 8 for item in ramps)
    assert all(color.startswith("#") for item in ramps for color in item["colors"])


def test_single_ramp_by_name_for_classes():
    '''分级按段数取色：只要一条，别把 211 项都拉回来。'''
    one = api_ramps(steps=5, name="viridis")
    assert [item["name"] for item in one["ramps"]] == ["viridis"]
    assert len(one["ramps"][0]["colors"]) == 5

    with pytest.raises(HTTPException) as excinfo:
        api_ramps(name="not-a-ramp")
    assert excinfo.value.status_code == 422
