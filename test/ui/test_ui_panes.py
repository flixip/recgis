"""剧本：窗格化的工作台——目录默认钉右边、图层可以停靠到左边，窗格之间留一道缝。

这一版把"目录/图层"从"点按钮才出现的浮层"改成"常驻的一列"，所以要盯住三件事：
列在不在对的边上、地图有没有跟着让位（不是被盖住）、以及关掉之后还回不回得来。
"""
from __future__ import annotations

import pytest

from ui_dom import open_prefs, pref_block

pytestmark = pytest.mark.e2e


def test_catalog_pane_right_and_layer_pane_left(page, page_errors):
    stage = page.locator(".mgis-stage").bounding_box()

    # 目录默认是右边一整列：在地图右侧，而且中间留着那道缝
    cat = page.locator(".mgis-pane--cat")
    assert cat.count() == 1
    cat_box = cat.bounding_box()
    assert cat_box["x"] > stage["x"] + stage["width"] / 2, "目录钉在右边"
    assert cat_box["x"] - (stage["x"] + stage["width"]) >= 4, "地图和目录之间要留缝"
    assert cat.locator(".mgis-side-tab").count() == 2, "窗格里还是同一份目录（两栏）"

    # 两条展示区默认都不开
    assert page.locator(".mgis-showcase.is-closed").count() == 2

    # 关掉目录窗格：整列让出来，地图变宽，角上也不要冒出个把手（那一列本身就是入口）
    stage_before = page.locator(".mgis-stage").bounding_box()
    cat.locator("button[title='关闭目录']").click()
    page.wait_for_timeout(350)
    assert page.locator(".mgis-pane--cat").count() == 0
    assert page.locator(".mgis-catalog-btn").count() == 0
    assert page.locator(".mgis-stage").bounding_box()["width"] > stage_before["width"]

    # 从「数据 → 目录」再叫回来
    page.locator(".mgis-ribbon-tabs").get_by_role("button", name="数据", exact=True).click()
    page.locator(".mgis-rbtn").filter(has_text="目录").click()
    page.wait_for_timeout(350)
    assert page.locator(".mgis-pane--cat").count() == 1

    # 图层切成左边窗格：两列各在一边，地图夹在中间
    page.locator(".mgis-ribbon-tabs").get_by_role("button", name="视图", exact=True).click()
    page.locator(".mgis-rseg-btn").filter(has_text="靠左").click()
    page.wait_for_timeout(400)
    assert page.locator(".mgis-pane").count() == 2
    layer_box = page.locator(".mgis-pane--left").bounding_box()
    stage_now = page.locator(".mgis-stage").bounding_box()
    assert layer_box["x"] < stage_now["x"], "图层窗格在左边"
    assert stage_now["x"] - (layer_box["x"] + layer_box["width"]) >= 4, "左边也留缝"

    # 切回浮层：窗格让位，角上那个图层方块回来
    page.locator(".mgis-rseg-btn").filter(has_text="浮层").click()
    page.wait_for_timeout(400)
    assert page.locator(".mgis-pane").count() == 1, "只剩目录那一列"
    assert page.locator(".mgis-layer-btn").count() == 1

    assert not page_errors


def test_prefs_offers_pane_forms(page, page_errors):
    prefs = open_prefs(page)
    cat_block = pref_block(page, "目录")
    for name in ("窗格", "侧栏", "停靠", "展示区"):
        assert cat_block.get_by_role("button", name=name, exact=True).count() == 1
    # 窗格形态下才有"停靠左/右"
    assert cat_block.get_by_role("button", name="右侧", exact=True).count() == 1
    assert prefs.locator(".mgis-prefs").count() == 1
    assert not page_errors