"""剧本 2：界面偏好——工具条横竖与收起、图层/缩放换角、角队列的横纵两轴。

一条剧本串到底：改工具条形态 → 收起 → 从方块展开 → 把控件搬来搬去 →
角队列怎么排 → 整块开关 → 收回默认。中途每一步的角位和可见性都顺手断言，
因为下一步就建立在上一步的布局上，布局错了后面全是假绿。
"""
from __future__ import annotations

import pytest

from ui_dom import close_prefs, corner_cells, open_prefs, stage_top

pytestmark = pytest.mark.e2e


def test_prefs_dock_and_corner_queue(page, page_errors):
    prefs = open_prefs(page)

    # 四块：工具条、目录（都是 .mgis-pref-block），图层、图例区、缩放（.mgis-pref-row）
    assert prefs.locator(".mgis-pref-block").count() == 2
    assert prefs.locator(".mgis-pref-row").count() == 3
    catalog_block = prefs.locator(".mgis-pref-block").nth(1)
    assert "目录" in catalog_block.inner_text()
    assert catalog_block.get_by_role("button", name="侧栏", exact=True).count() == 1
    assert catalog_block.get_by_role("button", name="停靠", exact=True).count() == 1
    assert catalog_block.get_by_role("switch").count() == 1

    dock_block = prefs.locator(".mgis-pref-block").first
    open_line = dock_block.locator(".mgis-pref-line").nth(0)
    corner_line = dock_block.locator(".mgis-pref-line").nth(1)

    # 竖条：贴左边，左右可点、上下变灰；收起角只剩左半边两个
    open_line.get_by_role("button", name="竖", exact=True).click()
    page.wait_for_timeout(300)
    assert page.locator(".mgis-dock--v-left").count() == 1
    assert not open_line.get_by_role("button", name="左", exact=True).is_disabled()
    assert open_line.get_by_role("button", name="上", exact=True).is_disabled()
    assert corner_line.get_by_role("button", name="右上").is_disabled()
    assert corner_line.get_by_role("button", name="右下").is_disabled()
    assert not corner_line.get_by_role("button", name="左下").is_disabled()

    # 横条：贴下边，上下可点、左右变灰；收起角只剩下面两个
    open_line.get_by_role("button", name="横", exact=True).click()
    page.wait_for_timeout(300)
    assert page.locator(".mgis-dock--h-bottom").count() == 1
    assert not open_line.get_by_role("button", name="下", exact=True).is_disabled()
    assert open_line.get_by_role("button", name="左", exact=True).is_disabled()
    assert corner_line.get_by_role("button", name="左上").is_disabled()
    assert corner_line.get_by_role("button", name="右上").is_disabled()
    assert not corner_line.get_by_role("button", name="右下").is_disabled()

    # 收起：只剩角上一个方块，而且这个方块进了角队列
    dock_block.locator(".mgis-seg").get_by_role("button", name="收起", exact=True).click()
    page.wait_for_timeout(500)
    assert page.locator(".mgis-corner--bl .mgis-cube").count() >= 1
    assert page.locator(".mgis-dock-bar").count() == 0

    close_prefs(page)
    page.locator(".mgis-cube[title='展开工具条']").click()
    page.wait_for_timeout(500)
    assert page.locator(".mgis-dock--h-bottom .mgis-dock-bar").count() == 1, "点方块要原样展开"

    # 图层搬到左上：浮层跟着按钮换角
    prefs = open_prefs(page)
    prefs.locator(".mgis-pref-row").nth(0).get_by_role("button", name="左上").click()
    page.wait_for_timeout(300)
    assert page.locator(".mgis-layer-panel--tl").count() == 1

    # 缩放搬去右下、再搬回左上：斜着挪没有方向感，顺着原来的竖排走
    prefs.locator(".mgis-pref-row").nth(2).get_by_role("button", name="右下").click()
    page.wait_for_timeout(300)
    assert page.locator(".mgis-corner--br .mgis-zoom").count() == 1
    prefs.locator(".mgis-pref-row").nth(2).get_by_role("button", name="左上").click()
    page.wait_for_timeout(350)

    top = stage_top(page)
    cells = corner_cells(page, "tl")
    assert len(cells) == 2
    assert min(item[1] for item in cells) == top + 10, "先入队的图层贴角"
    assert max(item[1] for item in cells) > top + 10, "后来的缩放竖着摞在下面"

    # 关掉贴角的图层：缩放自己补到角上
    prefs.locator(".mgis-pref-row").nth(0).get_by_role("switch").click()
    page.wait_for_timeout(350)
    assert page.locator(".mgis-layer-panel").count() == 0
    zoom_top = page.evaluate(
        "() => Math.round(document.querySelector('.mgis-corner--tl .mgis-zoom')"
        ".getBoundingClientRect().top)")
    assert zoom_top == top + 10, f"补齐后贴角：{zoom_top} vs {top + 10}"
    assert prefs.locator(".mgis-pref-row").nth(0).locator(".mgis-choice.is-off").count() == 1, \
        "关掉后角位变灰"

    # 再打开：图层从右上角来的，按横排接在缩放右边，不再抢角落
    prefs.locator(".mgis-pref-row").nth(0).get_by_role("switch").click()
    page.wait_for_timeout(350)
    cells = corner_cells(page, "tl")
    assert len(cells) == 2
    assert min(item[1] for item in cells) == top + 10
    assert max(item[0] for item in cells) > min(item[0] for item in cells), "横排接在右边"
    assert page.locator(".mgis-corner--tl .mgis-layer-btn").count() == 1

    # 缩放整块关掉：地图上没有 +/−
    prefs.locator(".mgis-pref-row").nth(2).get_by_role("switch").click()
    page.wait_for_timeout(300)
    assert page.locator(".mgis-zoom").count() == 0
    prefs.locator(".mgis-pref-row").nth(2).get_by_role("switch").click()
    page.wait_for_timeout(300)
    assert page.locator(".mgis-zoom").count() == 1

    # 收回默认：图层右上、缩放左上
    prefs.locator(".mgis-pref-row").nth(0).get_by_role("button", name="右上").click()
    prefs.locator(".mgis-pref-row").nth(2).get_by_role("button", name="左上").click()
    page.wait_for_timeout(300)
    assert page.locator(".mgis-layer-panel--tr").count() == 1
    assert page.locator(".mgis-dock--h-bottom").count() == 1

    # 工具条整条开关：关掉地图上连方块都不留，打开还是原来展开的样子
    head = prefs.locator(".mgis-pref-block").first.locator(".mgis-pref-head")
    head.get_by_role("switch").click()
    page.wait_for_timeout(300)
    assert page.locator(".mgis-dock-layer").count() == 0
    head.get_by_role("switch").click()
    page.wait_for_timeout(300)
    assert page.locator(".mgis-dock--h-bottom").count() == 1

    close_prefs(page)
    assert page.locator(".mgis-prefs").count() == 0
    assert not page_errors
