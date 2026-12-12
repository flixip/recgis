'''色带名 → 颜色的解析：图例和预览都靠它，不能在前端再维护一份色带表。

viridis 这类名字只是 rio-tiler 表里的键；瓦片按那张表上色，图例也必须是同一张表，
否则"图上紫黄、图例蓝白"就是两套事实。
'''
from __future__ import annotations

from minigis.services.gisserver import _ramp_colors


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
